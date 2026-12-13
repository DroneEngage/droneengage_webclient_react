/**
 * TASK-P5-05 — the endurance/timing estimator (Phase-5 decision V6).
 *
 * One simple documented model (see ESTIMATES.md): a mission's compiled
 * FC items are walked from their segment start; every item contributes
 * distance and time under three clocks —
 *
 *   nominal  what the plan does when every gate releases at once
 *            (holds cost 0) and the supervisor handles the mission end;
 *   worst    every gate/branch/end hold burns its full timeout, then the
 *            end contingency (the way home) fires;
 *   min      legs at the airframe's max_mps, holds/dwells skipped — the
 *            earliest physically possible arrival (TIM-002).
 *
 * Two energy figures ride the same walk: `cost_*_s` counts seconds of
 * endurance spent, with hold/dwell time multiplied by the airframe's
 * `hover_factor` (a copter hovering burns faster than cruising). The
 * END rules compare cost against `endurance_s * (1 - reserve_pct)`;
 * the TIM rules compare wall-clock times.
 *
 * Position model: horizontal legs are haversine legs between item
 * positions (lat/lng 0 = "current position", no displacement). Vertical
 * deltas cost |dAlt| / climb_mps (up) or sink_mps (down), added to the
 * horizontal time; altitude frames are compared as bare numbers
 * (documented assumption). `set.speed` DO items change the in-force leg
 * speed; rtl legs always run at cruise. An `arrive_at` gate's timed leg
 * (manifest row leg_m/leg_speed) is P4A-02 data the estimator does not
 * recompute — TIM-003 reads the row.
 *
 * Sensor missions and templates have no FC items — they never fly and
 * produce a null estimate. Pure module — no DOM, no network, no clock;
 * the input is never mutated.
 */

import { compileOperation } from '../compile';
import { fn_dist, fn_bearing } from '../geo/geoCore';
import {
    MAV_CMD_NAV_LOITER_TIME,
    MAV_CMD_NAV_LOITER_TURNS,
    MAV_CMD_NAV_LOITER_UNLIM,
    MAV_CMD_NAV_RETURN_TO_LAUNCH,
    MAV_CMD_NAV_LAND,
    MAV_CMD_NAV_TAKEOFF,
    MAV_CMD_NAV_WAYPOINT,
    MAV_CMD_NAV_DELAY,
    MAV_CMD_DO_CHANGE_SPEED,
    MAV_FRAME_GLOBAL_RELATIVE_ALT,
} from '../mavConst';
import type {
    AirframeOverride, ManifestRow, MissionSegment, Operation, Package, Pos,
    VehicleClass,
} from '../types';
import type { Airframe, VerifyCtx, WindModel } from './types';

/* ------------------------------------------------------------------ *
 *  Airframe profiles (defaults — ESTIMATES.md)                         *
 * ------------------------------------------------------------------ */

/** P5-05 — per-class defaults when no override applies (ESTIMATES.md). */
export const AIRFRAME_DEFAULTS: Record<VehicleClass, Airframe> = {
    copter: {
        cls: 'copter', cruise_mps: 5, climb_mps: 2.5, sink_mps: 1.5,
        max_mps: 12, endurance_s: 1200, reserve_pct: 0.25, hover_factor: 1.1,
    },
    plane: {
        cls: 'plane', cruise_mps: 16, climb_mps: 3, sink_mps: 2,
        max_mps: 25, endurance_s: 3600, reserve_pct: 0.25, hover_factor: 1.0,
    },
    rover: {
        cls: 'rover', cruise_mps: 2, climb_mps: 0, sink_mps: 0,
        max_mps: 4, endurance_s: 7200, reserve_pct: 0.25, hover_factor: 1.0,
    },
    /** a static unit has no FC and no airframe — kept for map completeness. */
    static: {
        cls: 'static', cruise_mps: 0, climb_mps: 0, sink_mps: 0,
        max_mps: 0, endurance_s: 0, reserve_pct: 0, hover_factor: 1.0,
    },
};

/** A fresh copy of the class defaults (the table itself stays immutable). */
export function fn_defaultAirframe(p_cls: VehicleClass): Airframe {
    return { ...AIRFRAME_DEFAULTS[p_cls] };
}

/**
 * Resolve the airframe for one (role, bound unit): class defaults <-
 * `op.params.airframe.<role>` overrides <- `ctx.airframes[unit]` (the
 * bound unit's own profile — the GCS may fill `max_mps` from the unit's
 * `spd`, P4A-10). `p_cls` is the compiled vehicle class.
 */
export function fn_airframeFor(p_op: Operation, p_role: string, p_unit: string | undefined,
    p_cls: VehicleClass, p_ctx: VerifyCtx):
    { af: Airframe; source: string; kind: 'unit' | 'op' | 'class' } {
    const unitAf = p_unit !== undefined ? p_ctx.airframes?.[p_unit] : undefined;
    const base = fn_defaultAirframe(unitAf?.cls ?? p_cls);
    const airKey = p_op.params?.airframe;
    const opAf: AirframeOverride | undefined =
        (airKey !== null && typeof airKey === 'object' && !Array.isArray(airKey))
            ? (airKey as Record<string, AirframeOverride>)[p_role] : undefined;
    const merged: Airframe = { ...base, ...(opAf ?? {}), ...(unitAf ?? {}) };
    if (p_cls !== 'static') merged.cls = unitAf?.cls ?? p_cls;
    const kind = unitAf !== undefined ? 'unit'
        : opAf !== undefined ? 'op' : 'class';
    const source = kind === 'unit' ? `unit ${p_unit} profile`
        : kind === 'op' ? 'op.params.airframe override'
        : `${p_cls} defaults`;
    return { af: merged, source, kind };
}

/**
 * The vehicle class a role compiles/flys as: the declared constraint
 * first, then the first bound unit's fleet class, then 'copter' with an
 * assumption. Returns 'static' for static roles (no airframe, never
 * estimated).
 */
export function fn_roleVehicle(p_op: Operation, p_role: string, p_ctx: VerifyCtx): VehicleClass {
    const decl = p_op.roles?.[p_role]?.vehicle;
    if (decl !== undefined && decl !== 'any') return decl;
    const unit = p_ctx.binding?.[p_role]?.[0];
    if (unit !== undefined) {
        const cls = p_ctx.fleet?.[unit]?.cls;
        if (cls !== undefined) return cls;
    }
    return 'copter';
}

/**
 * Compile one role's library for estimation. Returns the package, or
 * null when the compile fails (the op already passed the validator, so
 * a failure here means the role cannot be flown — the caller emits one
 * info, never a guess).
 */
export function fn_rolePackage(p_op: Operation, p_role: string, p_cls: VehicleClass): Package | null {
    const r = compileOperation(p_op, { role: p_role, vehicle: p_cls });
    return (r.ok === true && r.package !== undefined) ? r.package : null;
}

/* ------------------------------------------------------------------ *
 *  The walk                                                           *
 * ------------------------------------------------------------------ */

/** Plane/copter loiter radius fallback when the item carries 0 (= FC default). */
export const LOITER_DEFAULT_RADIUS_M = 60;

export interface EstimateOpts {
    /**
     * home position for rtl legs and the contingency; absent -> those legs
     * are 0 + an assumption. Only lat/lng are read: a reported home alt is
     * AMSL (MAVLink HOME_POSITION) and never a relative start altitude.
     */
    home?: Pos;
    /**
     * where the vehicle starts the segment; a 3rd element is the RELATIVE
     * altitude there. Default: on the ground at home (alt 0).
     */
    startPos?: Pos;
    /** speed already in force at segment start (default: airframe cruise). */
    startSpeed_mps?: number;
    /** first seq to walk (fn_estimateRemaining); default = segment.start. */
    fromSeq?: number;
    /**
     * MP-0507 — wind condition (VerifyCtx.wind); absent = still air and
     * every figure is identical to before. See ESTIMATES.md "Wind".
     */
    wind?: WindModel;
}

/** One walked FC item's contribution. */
export interface EstimateLeg {
    seq: number;
    /** manifest kind ('nav.wp', 'gate.hold', 'end.contingency', …). */
    kind: string;
    step: string;
    /** horizontal metres this leg adds. */
    dist_m: number;
    /** wall-clock seconds on each clock. */
    t_nom_s: number;
    t_worst_s: number;
    t_min_s: number;
    /** endurance-seconds consumed (hold/dwell x hover_factor). */
    cost_nom_s: number;
    cost_worst_s: number;
    /** cumulative nominal arrival after this item. */
    cum_nom_s: number;
    /** [lat,lng,alt] after the leg, when known. */
    pos?: [number, number, number];
}

/** Arrival estimate at a mission step (its first manifest row). */
export interface StepTime {
    /** seq the arrival is measured at. */
    seq: number;
    /** nominal wall-clock arrival. */
    t_nom_s: number;
    /** earliest possible arrival (max_mps legs, no dwell). */
    t_min_s: number;
    /** worst wall-clock arrival. */
    t_worst_s: number;
}

export interface MissionEstimate {
    mission: string;
    /** horizontal metres over the segment (nominal path). */
    dist_m: number;
    /** nominal wall-clock seconds in the segment (no contingency). */
    t_nom_s: number;
    /** worst wall-clock seconds, including the end contingency's way home. */
    t_worst_s: number;
    /** endurance-seconds consumed, nominal. */
    cost_nom_s: number;
    /** endurance-seconds consumed, worst (includes ret_cost_s). */
    cost_worst_s: number;
    legs: EstimateLeg[];
    /** step id -> arrival estimate (nav/gate/branch/emit/action rows). */
    steps: Record<string, StepTime>;
    /** first positioned item's [lat,lng] — transfer-leg anchor; absent when none. */
    entry?: [number, number];
    /** farthest visited point from home — the worst-case way home starts here. */
    farthest?: { pos: [number, number, number]; dist_m: number };
    /** the end contingency's way home (counted inside t_worst_s/cost_worst_s). */
    ret_m: number;
    ret_s: number;
    ret_cost_s: number;
    /**
     * MP-0507 — true when the wind left at least one leg with no
     * headway (END-005 reports it; the leg's time was counted at a
     * token 0.1 m/s so the estimate stays finite).
     */
    wind_blocked: boolean;
    /** V6 — everything this estimate assumed. */
    assumptions: string[];
}

/** The position tracker state — [lat,lng] when known, altitude scalar. */
interface WalkPos {
    pos: [number, number] | null;
    alt: number;
    /** alt frame is 'rel' (comparable); non-rel items still update it (assumption). */
    havePos: boolean;
}

/**
 * MP-0507 — ground speed along one leg under wind (ESTIMATES.md
 * "Wind"). `p_legBearingDeg` is the direction of travel (fn_bearing,
 * degrees clockwise from north); pass undefined for the worst case —
 * no wind direction given, the whole wind sits on the nose. Returns
 * the along-track ground speed in m/s, or null when the wind leaves
 * no headway (END-005 reports the leg; callers count a token 0.1 m/s
 * so the estimate stays finite).
 */
export function fn_windGroundMps(p_airMps: number, p_legBearingDeg: number | undefined,
    p_wind: WindModel | undefined): number | null {
    const w = p_wind?.speed_mps;
    if (w === undefined || !(w > 0) || !(p_airMps > 0)) return p_airMps;
    if (p_legBearingDeg === undefined
        || p_wind?.from_deg === undefined || !isFinite(p_wind.from_deg)) {
        // no direction — worst case: the full wind as a headwind
        const g = p_airMps - w;
        return g > 0 ? g : null;
    }
    // wind triangle: ground velocity = air velocity + wind; |air| = p_airMps.
    // the wind blows FROM from_deg, i.e. TOWARD from_deg + 180.
    const toDeg = (p_wind.from_deg + 180) % 360;
    const rel = (toDeg - p_legBearingDeg) * Math.PI / 180;
    const wAlong = w * Math.cos(rel);
    const wCross = w * Math.sin(rel);
    const disc = p_airMps * p_airMps - wCross * wCross;
    if (disc < 0) return null;
    const g = wAlong + Math.sqrt(disc);
    return g > 0 ? g : null;
}

/**
 * Way home at cruise + sink descent: the shared RTL-from-a-point figure
 * (end contingency legs and END-002/003's farthest-point RTL).
 * MP-0507 — `p_wind` (VerifyCtx.wind) turns the cruise leg into its
 * wind-triangle ground speed; `wind_blocked` reports a leg with no
 * headway (counted at a token 0.1 m/s).
 */
export function fn_homeLeg(p_af: Airframe, p_from: [number, number], p_alt: number,
    p_home: Pos, p_wind?: WindModel): { dist_m: number; t_s: number; wind_blocked?: boolean } {
    const dist = fn_dist([p_from[0], p_from[1]], [p_home[0], p_home[1]]);
    const sink = p_af.sink_mps > 0 ? p_af.sink_mps : 1;
    let g = Math.max(0.1, p_af.cruise_mps);
    let blocked = false;
    if (p_wind !== undefined && p_wind.speed_mps > 0) {
        const gw = fn_windGroundMps(g, fn_bearing([p_from[0], p_from[1]], [p_home[0], p_home[1]]), p_wind);
        if (gw === null) {
            blocked = true;
            g = 0.1;
        } else {
            g = gw;
        }
    }
    return { dist_m: dist, t_s: dist / g + p_alt / sink, ...(blocked ? { wind_blocked: true } : {}) };
}

/** manifest rows by seq (1-based) + anchored (at_seq) rows of a segment. */
function fn_rows(pkg: Package, seg: MissionSegment): {
    bySeq: Map<number, ManifestRow>;
    anchored: ManifestRow[];
} {
    const bySeq = new Map<number, ManifestRow>();
    const anchored: ManifestRow[] = [];
    for (const r of pkg.manifest) {
        if (r.seq !== undefined && r.seq >= seg.segment.start && r.seq <= seg.segment.end) {
            bySeq.set(r.seq, r);
        } else if (r.at_seq !== undefined && r.at_seq >= seg.segment.start && r.at_seq <= seg.segment.end) {
            anchored.push(r);
        }
    }
    return { bySeq, anchored };
}

/**
 * Walk a mission's compiled FC items and produce the three-clock
 * estimate. Returns null when the mission has no segment (sensor
 * missions and P4B templates never fly).
 */
export function fn_estimateMission(p_pkg: Package, p_mission: string, p_af: Airframe,
    p_opts?: EstimateOpts): MissionEstimate | null {
    const seg = p_pkg.missions[p_mission];
    if (seg === undefined || !('segment' in seg)) return null;
    const opts = p_opts ?? {};
    const assumptions: string[] = [];
    const wind = opts.wind;
    const windOn = wind !== undefined && wind.speed_mps > 0;
    if (windOn) {
        assumptions.push(wind.from_deg !== undefined
            ? `wind ${wind.speed_mps} m/s from ${Math.round(wind.from_deg)}° — legs fly the wind triangle`
            : `wind ${wind.speed_mps} m/s, no direction — worst case: full headwind on every leg`);
    }
    let windBlocked = false;
    /** MP-0507 — ground speed for a leg of `d` metres; 0.1 m/s when unflyable. */
    const groundMps = (v: number, from: [number, number] | null,
        to: [number, number] | null, d: number): number => {
        if (!windOn || d <= 0 || from === null || to === null) return v;
        const g = fn_windGroundMps(v, fn_bearing(from, to), wind);
        if (g === null) {
            windBlocked = true;
            return 0.1;
        }
        return g;
    };
    const { bySeq, anchored } = fn_rows(p_pkg, seg);

    const home = opts.home;
    if (home === undefined) {
        assumptions.push('no home position — rtl/contingency legs count 0 distance');
    }
    const start = opts.startPos;
    const cur: WalkPos = {
        pos: start !== undefined ? [start[0], start[1]]
            : (home !== undefined ? [home[0], home[1]] : null),
        alt: start !== undefined && start.length === 3 ? (start as [number, number, number])[2] : 0,
        havePos: start !== undefined || home !== undefined,
    };
    if (!cur.havePos) {
        assumptions.push('start position unknown — the first leg counts 0 distance');
    }

    let speed = opts.startSpeed_mps ?? p_af.cruise_mps;
    if (speed <= 0) speed = p_af.cruise_mps > 0 ? p_af.cruise_mps : 1;
    const cruise = p_af.cruise_mps > 0 ? p_af.cruise_mps : 1;
    const maxSpd = p_af.max_mps > 0 ? p_af.max_mps : cruise;

    const legs: EstimateLeg[] = [];
    const steps: Record<string, StepTime> = {};
    const seqEnd: Map<number, { nom: number; min: number; worst: number }> = new Map();
    let cumNom = 0;
    let cumWorst = 0;
    let cumMin = 0;
    let distTotal = 0;
    let costNom = 0;
    let costWorst = 0;
    let ret_m = 0;
    let ret_s = 0;
    let ret_cost = 0;
    let entry: [number, number] | undefined;
    let farthest: { pos: [number, number, number]; dist_m: number } | undefined;
    let unlimNoted = false;
    let radiusNoted = false;
    let frameNoted = false;

    const noteFarthest = (p: [number, number], alt: number): void => {
        if (home === undefined) return;
        const d = fn_dist([p[0], p[1]], [home[0], home[1]]);
        if (farthest === undefined || d > farthest.dist_m) farthest = { pos: [p[0], p[1], alt], dist_m: d };
    };

    /** add a leg: horizontal leg to `to` (when positioned) + vertical delta. */
    const legTo = (seq: number, kind: string, step: string, to: [number, number] | null,
        alt: number | undefined, ft: number): void => {
        let d = 0;
        if (to !== null && cur.pos !== null) d = fn_dist([cur.pos[0], cur.pos[1]], [to[0], to[1]]);
        let tVert = 0;
        if (alt !== undefined) {
            const dAlt = alt - cur.alt;
            const rate = dAlt >= 0 ? p_af.climb_mps : p_af.sink_mps;
            tVert = rate > 0 ? Math.abs(dAlt) / rate : 0;
            if (ft !== MAV_FRAME_GLOBAL_RELATIVE_ALT && !frameNoted && alt !== cur.alt) {
                frameNoted = true;
                assumptions.push('non-rel altitude frames compared as bare metres (no home/DEM datum)');
            }
        }
        const tNom = d / groundMps(speed, cur.pos, to, d) + tVert;
        const tMin = d / groundMps(maxSpd, cur.pos, to, d) + tVert;
        cumNom += tNom;
        cumMin += tMin;
        cumWorst += tNom;
        costNom += tNom;
        costWorst += tNom;
        distTotal += d;
        if (to !== null) {
            cur.pos = [to[0], to[1]];
            cur.havePos = true;
            if (entry === undefined) entry = [to[0], to[1]];
            noteFarthest(cur.pos, alt ?? cur.alt);
        }
        if (alt !== undefined) cur.alt = alt;
        legs.push({
            seq, kind, step, dist_m: d, t_nom_s: tNom, t_worst_s: tNom, t_min_s: tMin,
            cost_nom_s: tNom, cost_worst_s: tNom, cum_nom_s: cumNom,
            pos: to !== null ? [to[0], to[1], cur.alt] : undefined,
        });
        seqEnd.set(seq, { nom: cumNom, min: cumMin, worst: cumWorst });
    };

    /** a hold/dwell: nominal `nom` s, worst `worst` s; cost x hover_factor. */
    const dwell = (seq: number, kind: string, step: string, nom: number, worst: number): void => {
        cumNom += nom;
        cumWorst += worst;
        costNom += nom * p_af.hover_factor;
        costWorst += worst * p_af.hover_factor;
        legs.push({
            seq, kind, step, dist_m: 0, t_nom_s: nom, t_worst_s: worst, t_min_s: 0,
            cost_nom_s: nom * p_af.hover_factor, cost_worst_s: worst * p_af.hover_factor,
            cum_nom_s: cumNom,
            pos: cur.pos !== null ? [cur.pos[0], cur.pos[1], cur.alt] : undefined,
        });
        seqEnd.set(seq, { nom: cumNom, min: cumMin, worst: cumWorst });
    };

    /** a marker item that costs nothing. */
    const mark = (seq: number, kind: string, step: string): void => {
        legs.push({
            seq, kind, step, dist_m: 0, t_nom_s: 0, t_worst_s: 0, t_min_s: 0,
            cost_nom_s: 0, cost_worst_s: 0, cum_nom_s: cumNom,
            pos: cur.pos !== null ? [cur.pos[0], cur.pos[1], cur.alt] : undefined,
        });
        seqEnd.set(seq, { nom: cumNom, min: cumMin, worst: cumWorst });
    };

    /** RTL to home at cruise + sink descent; counted in the given clocks. */
    const rtlHome = (seq: number, kind: string, step: string,
        clocks: { nom: boolean; min: boolean }): void => {
        let t = 0;
        let d = 0;
        if (home !== undefined && cur.pos !== null) {
            const h = fn_homeLeg(p_af, cur.pos, cur.alt, home, wind);
            d = h.dist_m;
            t = h.t_s;
            if (h.wind_blocked === true) windBlocked = true;
        }
        const tMin = d / groundMps(maxSpd, cur.pos,
            home !== undefined ? [home[0], home[1]] as [number, number] : null, d)
            + (p_af.sink_mps > 0 ? cur.alt / p_af.sink_mps : 0);
        if (clocks.nom) cumNom += t;
        if (clocks.min) cumMin += tMin;
        cumWorst += t;
        if (clocks.nom) costNom += t;
        costWorst += t;
        distTotal += d;
        if (home !== undefined) {
            cur.pos = [home[0], home[1]];
            cur.havePos = true;
        }
        cur.alt = 0;
        legs.push({
            seq, kind, step, dist_m: d,
            t_nom_s: clocks.nom ? t : 0, t_worst_s: t, t_min_s: clocks.min ? tMin : 0,
            cost_nom_s: clocks.nom ? t : 0, cost_worst_s: t, cum_nom_s: cumNom,
            pos: home !== undefined ? [home[0], home[1], 0] : undefined,
        });
        seqEnd.set(seq, { nom: cumNom, min: cumMin, worst: cumWorst });
    };

    /** a land item: optional leg, then descent to 0 at sink. */
    const landAt = (seq: number, kind: string, step: string, to: [number, number] | null): void => {
        let d = 0;
        if (to !== null && cur.pos !== null) d = fn_dist([cur.pos[0], cur.pos[1]], [to[0], to[1]]);
        const tVert = p_af.sink_mps > 0 ? cur.alt / p_af.sink_mps : 0;
        const tNom = d / groundMps(speed, cur.pos, to, d) + tVert;
        const tMin = d / groundMps(maxSpd, cur.pos, to, d) + tVert;
        cumNom += tNom;
        cumMin += tMin;
        cumWorst += tNom;
        costNom += tNom;
        costWorst += tNom;
        distTotal += d;
        if (to !== null) {
            cur.pos = [to[0], to[1]];
            cur.havePos = true;
            if (entry === undefined) entry = [to[0], to[1]];
            noteFarthest(cur.pos, cur.alt);
        }
        cur.alt = 0;
        legs.push({
            seq, kind, step, dist_m: d, t_nom_s: tNom, t_worst_s: tNom, t_min_s: tMin,
            cost_nom_s: tNom, cost_worst_s: tNom, cum_nom_s: cumNom,
            pos: cur.pos !== null ? [cur.pos[0], cur.pos[1], 0] : undefined,
        });
        seqEnd.set(seq, { nom: cumNom, min: cumMin, worst: cumWorst });
    };

    const fromSeq = Math.max(opts.fromSeq ?? seg.segment.start, seg.segment.start);
    for (let seq = fromSeq; seq <= seg.segment.end; ++seq) {
        const item = p_pkg.fc_items[seq - 1];
        if (item === undefined) continue;
        const row = bySeq.get(seq);
        const kind = row?.kind ?? 'unknown';
        const step = row?.step ?? '';
        const lat = item.mv[4];
        const lng = item.mv[5];
        const alt = item.mv[6];
        const to: [number, number] | null = (lat !== 0 || lng !== 0) ? [lat, lng] : null;

        switch (kind) {
            case 'nav.takeoff':
            case 'nav.wp':
            case 'nav.guided':
            case 'gate.approach':
            case 'branch.approach':
                legTo(seq, kind, step, to, alt, item.ft);
                break;
            case 'nav.land':
                landAt(seq, kind, step, to);
                break;
            case 'nav.rtl':
                // an authored rtl flies home in every scenario
                rtlHome(seq, kind, step, { nom: true, min: true });
                break;
            case 'nav.loiter': {
                // the leg to the loiter point, then the dwell
                legTo(seq, kind, step, to, alt, item.ft);
                if (item.c === MAV_CMD_NAV_LOITER_TIME) {
                    const t = item.mv[0];
                    const l = legs.pop() as EstimateLeg;
                    l.t_nom_s += t;
                    l.t_worst_s += t;
                    l.cost_nom_s += t * p_af.hover_factor;
                    l.cost_worst_s += t * p_af.hover_factor;
                    l.cum_nom_s = cumNom + t;
                    legs.push(l);
                    cumNom += t;
                    cumWorst += t;
                    costNom += t * p_af.hover_factor;
                    costWorst += t * p_af.hover_factor;
                } else if (item.c === MAV_CMD_NAV_LOITER_TURNS) {
                    const r = item.mv[2] > 0 ? item.mv[2] : LOITER_DEFAULT_RADIUS_M;
                    if (item.mv[2] <= 0 && !radiusNoted) {
                        radiusNoted = true;
                        assumptions.push(`loiter radius 0 = FC default, assumed ${LOITER_DEFAULT_RADIUS_M} m`);
                    }
                    const circ = 2 * Math.PI * r * item.mv[0];
                    const t = circ / speed;
                    const l = legs.pop() as EstimateLeg;
                    l.dist_m += circ;
                    l.t_nom_s += t;
                    l.t_worst_s += t;
                    l.t_min_s += circ / maxSpd;
                    l.cost_nom_s += t * p_af.hover_factor;
                    l.cost_worst_s += t * p_af.hover_factor;
                    l.cum_nom_s = cumNom + t;
                    legs.push(l);
                    cumNom += t;
                    cumMin += circ / maxSpd;
                    cumWorst += t;
                    costNom += t * p_af.hover_factor;
                    costWorst += t * p_af.hover_factor;
                    distTotal += circ;
                } else if (item.c === MAV_CMD_NAV_LOITER_UNLIM && !unlimNoted) {
                    unlimNoted = true;
                    assumptions.push('unbounded loiter — dwell time unknown, counted 0 (a preemption ends it)');
                }
                seqEnd.set(seq, { nom: cumNom, min: cumMin, worst: cumWorst });
                break;
            }
            case 'gate.hold':
            case 'branch.hold':
                // the hold item's pos equals the gate pos (approach leg
                // already counted); any residual displacement is added
                if (to !== null) {
                    legTo(seq, kind, step, to, undefined, item.ft);
                }
                dwell(seq, kind, step, 0, typeof row?.timeout === 'number' ? row.timeout : 0);
                break;
            case 'end.hold': {
                // the FC backstop: nominal 0 (the supervisor handles the
                // mission end), worst = the item's own timeout
                let t = 0;
                if (item.c === MAV_CMD_NAV_LOITER_TIME || item.c === MAV_CMD_NAV_DELAY) {
                    t = item.mv[0];
                } else if (item.c === MAV_CMD_NAV_LOITER_UNLIM) {
                    if (!unlimNoted) {
                        unlimNoted = true;
                        assumptions.push('unbounded end hold — worst case unbounded, counted 0');
                    }
                }
                dwell(seq, kind, step, 0, t);
                break;
            }
            case 'end.contingency':
                // "the contingency" — the way home, worst case only
                if (item.c === MAV_CMD_NAV_RETURN_TO_LAUNCH) {
                    rtlHome(seq, kind, step, { nom: false, min: false });
                    const leg = legs[legs.length - 1];
                    ret_m = leg.dist_m;
                    ret_s = leg.t_worst_s;
                    ret_cost = leg.cost_worst_s;
                } else if (item.c === MAV_CMD_NAV_LAND) {
                    const tVert = p_af.sink_mps > 0 ? cur.alt / p_af.sink_mps : 0;
                    cumWorst += tVert;
                    costWorst += tVert;
                    ret_m = 0;
                    ret_s = tVert;
                    ret_cost = tVert;
                    legs.push({
                        seq, kind, step, dist_m: 0, t_nom_s: 0, t_worst_s: tVert, t_min_s: 0,
                        cost_nom_s: 0, cost_worst_s: tVert, cum_nom_s: cumNom,
                        pos: cur.pos !== null ? [cur.pos[0], cur.pos[1], 0] : undefined,
                    });
                    cur.alt = 0;
                    seqEnd.set(seq, { nom: cumNom, min: cumMin, worst: cumWorst });
                } else {
                    mark(seq, kind, step);
                }
                break;
            case 'gate.contingency':
            case 'branch.contingency':
                // a mid-plan timeout abandons the segment — the way home
                // is bounded once at role level (RTL from the farthest point)
                mark(seq, kind, step);
                break;
            case 'end.guard':
            case 'nav.guided_flag':
            case 'set.yaw':
            case 'set.cam_trigg':
                mark(seq, kind, step);
                break;
            case 'set.speed': {
                if (item.c === MAV_CMD_DO_CHANGE_SPEED && item.mv[1] > 0) speed = item.mv[1];
                mark(seq, kind, step);
                break;
            }
            default:
                // unknown item kind — count the leg only when it is a
                // positioned NAV command
                if (item.c === MAV_CMD_NAV_WAYPOINT || item.c === MAV_CMD_NAV_TAKEOFF) {
                    legTo(seq, kind, step, to, alt, item.ft);
                } else {
                    mark(seq, kind, step);
                }
        }
    }

    /* anchored (at_seq) rows -> step arrival times */
    for (const r of anchored) {
        const at = r.at_seq as number;
        const end = seqEnd.get(at);
        if (end === undefined) continue;
        // 'start' arrival = before every contribution of that seq — a
        // seq can push several legs (e.g. gate.hold: leg + dwell)
        let dNom = 0;
        let dMin = 0;
        let dWorst = 0;
        for (const l of legs) {
            if (l.seq !== at) continue;
            dNom += l.t_nom_s;
            dMin += l.t_min_s;
            dWorst += l.t_worst_s;
        }
        const startNom = end.nom - dNom;
        const startMin = end.min - dMin;
        const startWorst = end.worst - dWorst;
        const tNom = r.on === 'start' ? startNom : end.nom;
        const tMin = r.on === 'start' ? startMin : end.min;
        const tWorst = r.on === 'start' ? startWorst : end.worst;
        const prev = steps[r.step];
        if (prev === undefined || tNom < prev.t_nom_s) {
            steps[r.step] = { seq: at, t_nom_s: tNom, t_min_s: tMin, t_worst_s: tWorst };
        }
    }
    /* positioned step arrivals: first seq row of each step */
    for (const leg of legs) {
        if (leg.step === '') continue;
        const end = seqEnd.get(leg.seq);
        if (end === undefined) continue;
        const prev = steps[leg.step];
        if (prev === undefined || leg.seq < prev.seq) {
            steps[leg.step] = { seq: leg.seq, t_nom_s: end.nom, t_min_s: end.min, t_worst_s: end.worst };
        }
    }

    return {
        mission: p_mission,
        dist_m: distTotal,
        t_nom_s: cumNom,
        t_worst_s: cumWorst,
        cost_nom_s: costNom,
        cost_worst_s: costWorst,
        legs,
        steps,
        entry,
        farthest,
        ret_m,
        ret_s,
        ret_cost_s: ret_cost,
        wind_blocked: windBlocked,
        assumptions,
    };
}

/* ------------------------------------------------------------------ *
 *  Remaining work (Phase 6 live battery, P6-06)                        *
 * ------------------------------------------------------------------ */

/** Where the vehicle is in the plan — the "from here on" cursor. */
export interface RemainingState {
    /** mission id inside the package. */
    mission: string;
    /** next FC seq to fly (1-based); <= segment.start counts the whole mission. */
    seq: number;
    /** current position (default: opts.home / first item). */
    pos?: Pos;
    /** speed currently in force (default: airframe cruise). */
    speed_mps?: number;
}

/**
 * Remaining work from a live cursor: the same walk as fn_estimateMission
 * but starting at `state.seq`/`state.pos`. Phase 6 feeds the live seq
 * and battery (`available = endurance_s * (1 - reserve_pct) * battery`)
 * for the vehicle card's "endurance vs remaining work".
 */
export function fn_estimateRemaining(p_pkg: Package, p_state: RemainingState, p_af: Airframe,
    p_opts?: EstimateOpts): MissionEstimate | null {
    return fn_estimateMission(p_pkg, p_state.mission, p_af, {
        home: p_opts?.home,
        startPos: p_state.pos ?? p_opts?.startPos,
        startSpeed_mps: p_state.speed_mps ?? p_opts?.startSpeed_mps,
        fromSeq: Math.max(1, p_state.seq),
        wind: p_opts?.wind,
    });
}
