/**
 * TASK-P5-04 — geometry rules: the static shape of the plan.
 *
 *   GEO-000  info     terrain not checked — no DEM provider (ctx.dem)
 *   GEO-001  error    a positioned item outside op.area, inside a
 *                     keep-outside fence or outside a keep-inside fence
 *   GEO-002  error    a leg (sampled every 20 m) leaves the area / a
 *                     keep-inside fence, or crosses a keep-outside fence
 *   GEO-003  error/warning  AGL = alt_rel + home_elev - terrain along
 *                     items and legs (sampled every 30 m):
 *                     < min_agl_m (default 10) -> error, < 2x -> warning
 *   GEO-004  warning  two roles' static paths within min_hsep_m (20)
 *                     while their altitude bands are within min_vsep_m (5)
 *   GEO-005  error    (package level) role_layer / reserved_layers outside
 *                     alt_layers.count or duplicated — defence in depth:
 *                     the op-level cases are always validator errors first
 *   GEO-006  warning  a hold/loiter radius larger than the distance to the
 *                     nearest fence/area edge — the loiter may cross it
 *   GEO-007  info     static role: position unknown at plan time —
 *                     baselocation is checked at deploy
 *   GEO-LAYERS warning  the P4B-07 pure check, registered here
 *
 * Position model (authored doc): a nav wp/loiter/guided pos, a takeoff/
 * land pos, and gate/branch hold positions are the "positioned items".
 * A gate/branch without pos holds at the previous positioned item — its
 * radius is still checked. `rtl` makes the position unknown (home), so
 * no leg is drawn across it. `land` without pos keeps the current one.
 * Pattern steps are expanded through the compiler's own expansion, so
 * their lanes are checked like authored waypoints; template geometry is
 * generated at runtime — P5-06 checks it with the same functions. Sensor
 * missions contribute no items.
 *
 * Frames: 'rel' alts are metres above home; 'abs' is AMSL; 'terrain'
 * items fly the FC's own terrain database — not verifiable against our
 * DEM, so they are skipped (same spirit as GEO-LAYERS).
 *
 * Fences: `ctx.fences ?? op.fences` (P4A-12 OpFence). A fence applies to
 * a role when `roles` is absent or names it; static roles never carry a
 * fence manager. `max_dist_m` (polygon/line, default 0) is the allowed
 * margin past the edge: a keep-inside point may be that far out, a
 * keep-outside point must keep that far away.
 *
 * Every rule is written behind a "field present?" check (Phase-5 README):
 * no area and no fences -> GEO-001/002/006 have nothing to check; no
 * alt_layers/layer claims -> GEO-005 has nothing; no dem -> GEO-000
 * says terrain was not checked (never a guess, decision O3).
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import {
    fn_dist, fn_polyToEnu, fn_project, fn_containsXySimple,
    fn_segmentsCrossXy, type LatLng, type Xy,
} from '../geo/geoCore';
import { fn_expandPatternStep, fn_stepPos } from '../patterns/expandPatterns';
import { fn_resolvePlaces } from '../places/resolve';
import { fn_verifyGeoLayers } from './geoLayers';
import { fn_registerRule } from './registry';
import type {
    BranchStep, GateStep, Mission, NavStep, OpFence, Operation, Package, PatternStep,
} from '../types';
import type { VerifyCtx } from './types';

/* ------------------------------------------------------------------ *
 *  Rule ids                                                           *
 * ------------------------------------------------------------------ */

export const GEO_NO_DEM_RULE = 'GEO-000';
export const GEO_ITEM_RULE = 'GEO-001';
export const GEO_LEG_RULE = 'GEO-002';
export const GEO_TERRAIN_RULE = 'GEO-003';
export const GEO_PROXIMITY_RULE = 'GEO-004';
export const GEO_LAYER_CLAIM_RULE = 'GEO-005';
export const GEO_LOITER_RULE = 'GEO-006';
export const GEO_STATIC_RULE = 'GEO-007';
export const GEO_LAYERS_RULE = 'GEO-LAYERS';

/** GEO-002 leg sampling step, metres. */
const LEG_SAMPLE_M = 20;
/** GEO-003 leg sampling step, metres. */
const AGL_SAMPLE_M = 30;
/** GEO-003 params.min_agl_m default. */
const MIN_AGL_M_DEFAULT = 10;
/** GEO-004 params.min_hsep_m / min_vsep_m defaults (P4B-07). */
const MIN_HSEP_M_DEFAULT = 20;
const MIN_VSEP_M_DEFAULT = 5;

function fn_isNum(p_v: unknown): p_v is number {
    return typeof p_v === 'number' && Number.isFinite(p_v);
}

/** a positive-number op param with a spec default when absent/invalid. */
function fn_param(p_op: Operation, p_key: string, p_dflt: number): number {
    const v = p_op.params?.[p_key];
    return (fn_isNum(v) && v > 0) ? v : p_dflt;
}

/* ------------------------------------------------------------------ *
 *  Positioned-item extraction (shared by every rule + P5-06)          *
 * ------------------------------------------------------------------ */

export type GeoFrame = 'rel' | 'abs' | 'terrain';

/** One positioned item of a mission's static path. */
export interface GeoItem {
    /** lat/lng of the item. */
    pos: LatLng;
    /** altitude in `frame`, undefined when the item carries none. */
    alt?: number;
    /** the altitude frame the alt lives in. */
    frame: GeoFrame;
    /** doc path of the step (missions.<role>.<mid>.steps[i]). */
    path: string;
    /** step id. */
    step: string;
    /** which step kind produced it. */
    kind: 'nav' | 'gate' | 'branch';
    /** loiter/hold radius when the step declares one (GEO-006). */
    radius?: number;
    /** the position before this item is unknown (an rtl flew home) —
     *  no leg is drawn to it. */
    breakBefore: boolean;
    /** the item is meant to reach the ground (a land item) — GEO-003
     *  skips it and the legs that end on it (AGL 0 there is intended). */
    ground?: boolean;
    /** the item was expanded from a `pattern` step — `path` is that step
     *  (it has no `pos`/`radius` of its own to point a finding at). */
    expanded?: boolean;
}

/** the doc path a finding about `key` ('pos' | 'radius') of an item attaches to. */
export function fn_itemPath(p_item: GeoItem, p_key: 'pos' | 'radius'): string {
    return p_item.expanded === true ? p_item.path : `${p_item.path}.${p_key}`;
}

/**
 * The ordered positioned items of one mission. `p_path` is the mission's
 * doc path (missions.<role>.<mid>); step paths are derived from the
 * steps[] index, matching validate.ts/compile.ts diagnostics.
 *
 * `expandPatterns: true` (the verifier) expands each `pattern` step
 * through the compiler's own fn_expandPatternStep, so the lanes the
 * vehicle flies are checked; without it a pattern contributes no items
 * (the map draws patterns itself).
 */
export function fn_missionItems(p_m: Mission, p_path: string,
    p_opts?: { expandPatterns?: boolean }): GeoItem[] {
    const out: GeoItem[] = [];
    if (!Array.isArray(p_m.steps)) return out;
    /** pos[2] — the Pos union has no element 2 on the 2-el form. */
    const alt3 = (pos: unknown): number | undefined =>
        (Array.isArray(pos) && pos.length === 3 && fn_isNum((pos as number[])[2]))
            ? (pos as number[])[2] : undefined;
    let lastPos: LatLng | undefined;
    let lastAlt: number | undefined;
    let lastFrame: GeoFrame = 'rel';
    let broken = false;
    // the pattern start corner follows the compiler: last positioned NAV step
    let lastNavPos: LatLng | null = null;

    const pushNav = (nav: NavStep, spath: string, expanded: boolean): void => {
        const pos = nav.pos;
        const at: LatLng | undefined = (Array.isArray(pos) && pos.length >= 2)
            ? [pos[0], pos[1]] : undefined;
        const base = { path: spath, step: nav.id, kind: 'nav' as const,
            ...(expanded ? { expanded: true } : {}) };
        switch (nav.nav) {
            case 'takeoff':
                if (at !== undefined) {
                    out.push({
                        ...base, pos: at, alt: fn_isNum(nav.alt) ? nav.alt : undefined,
                        frame: 'rel', breakBefore: broken,
                    });
                    lastPos = at;
                    lastAlt = fn_isNum(nav.alt) ? nav.alt : undefined;
                    lastFrame = 'rel';
                    broken = false;
                } else {
                    broken = true;   // takeoff at FC home — position unknown
                }
                break;
            case 'wp':
            case 'loiter':
            case 'guided':
                if (at !== undefined) {
                    const frame: GeoFrame = (nav.frame === 'abs' || nav.frame === 'terrain')
                        ? nav.frame : 'rel';
                    out.push({
                        ...base, pos: at, alt: alt3(pos), frame,
                        radius: nav.nav === 'loiter' && fn_isNum(nav.radius)
                            ? nav.radius : undefined,
                        breakBefore: broken,
                    });
                    lastPos = at;
                    lastAlt = alt3(pos);
                    lastFrame = frame;
                    broken = false;
                }
                break;
            case 'land':
                if (at !== undefined) {
                    // lands on the ground: alt 0 relative unless pos carries one
                    const alt = alt3(pos) ?? 0;
                    out.push({
                        ...base, pos: at, alt, frame: 'rel', breakBefore: broken,
                        ground: true,
                    });
                    lastPos = at;
                    lastAlt = alt;
                    lastFrame = 'rel';
                    broken = false;
                }
                // land without pos lands at the current position — no new item
                break;
            case 'rtl':
                broken = true;   // goes home — the next item's origin is unknown
                break;
            default:
                break;
        }
        const np = fn_stepPos(nav);
        if (np !== null) lastNavPos = np;
    };

    for (let i = 0; i < p_m.steps.length; ++i) {
        const step = p_m.steps[i];
        const spath = `${p_path}.steps[${i}]`;
        if (step === null || typeof step !== 'object') continue;
        if ('nav' in step) {
            pushNav(step as NavStep, spath, false);
            continue;
        }
        if ('pattern' in step) {
            let expandedOk = false;
            if (p_opts?.expandPatterns === true) {
                try {
                    const sub = fn_expandPatternStep(step as PatternStep, lastNavPos, spath, []);
                    for (const s of sub) {
                        if ('nav' in s) pushNav(s as NavStep, spath, true);
                    }
                    expandedOk = true;
                } catch (e) {
                    // the compiler reports the expansion overflow itself
                }
                // an unexpanded pattern still moves the vehicle: never
                // check a straight leg across it
                if (!expandedOk) broken = true;
            }
            continue;
        }
        if ('gate' in step || 'branch' in step) {
            const hold = step as GateStep | BranchStep;
            const pos = hold.pos;
            const at: LatLng | undefined = (Array.isArray(pos) && pos.length >= 2)
                ? [pos[0], pos[1]] : lastPos;
            if (at !== undefined) {
                const ownAlt = alt3(pos);
                // an explicit 3-el hold pos is relative (same reading as
                // GEO-LAYERS); a 2-el one inherits altitude AND frame
                out.push({
                    pos: at,
                    alt: ownAlt !== undefined ? ownAlt : lastAlt,
                    frame: ownAlt !== undefined ? 'rel' : lastFrame,
                    path: spath, step: step.id,
                    kind: 'gate' in step ? 'gate' : 'branch',
                    radius: fn_isNum(hold.radius) ? hold.radius : undefined,
                    breakBefore: broken,
                });
                lastPos = at;
                lastAlt = ownAlt !== undefined ? ownAlt : lastAlt;
                if (ownAlt !== undefined) lastFrame = 'rel';
                broken = false;
            }
        }
        // set/emit/do steps carry no static position
    }
    return out;
}

/**
 * DE-0078 — the contiguous track runs of one item list: a `breakBefore`
 * item starts a new run, and a run of a single vertex is dropped (a lone
 * point paints no segment — the map shows its mark instead, and a
 * 1-vertex polyline crashes leaflet-pm's snap scan). Shared by the leg
 * checks below, the map projection and the map editor's drag preview so
 * the rules cannot drift apart.
 */
export function fn_itemRuns<T extends { breakBefore: boolean }>(p_items: T[]): T[][] {
    const runs: T[][] = [];
    let run: T[] = [];
    for (const it of p_items) {
        if (it.breakBefore === true && run.length > 0) {
            if (run.length > 1) runs.push(run);
            run = [];
        }
        run.push(it);
    }
    if (run.length > 1) runs.push(run);
    return runs;
}

/** role -> its missions' item tracks (empty track missions are dropped). */
export interface RoleTrack {
    role: string;
    mission: string;
    path: string;
    items: GeoItem[];
}

export function fn_opTracks(p_op: Operation): RoleTrack[] {
    const out: RoleTrack[] = [];
    for (const [role, lib] of Object.entries(p_op.missions ?? {})) {
        for (const [mid, m] of Object.entries(lib ?? {})) {
            if (m === null || typeof m !== 'object' || m.gen !== undefined) continue;
            const items = fn_missionItems(m, `missions.${role}.${mid}`, { expandPatterns: true });
            if (items.length > 0) out.push({ role, mission: mid, path: `missions.${role}.${mid}`, items });
        }
    }
    return out;
}

/** the role flies (vehicle other than 'static'; undeclared counts as flying). */
function fn_roleFlies(p_op: Operation, p_role: string): boolean {
    return p_op.roles?.[p_role]?.vehicle !== 'static';
}

/* ------------------------------------------------------------------ *
 *  Sampling + planar distance helpers (local ENU via geoCore)         *
 * ------------------------------------------------------------------ */

/** sample the straight leg a->b every p_stepM metres; returns [0,1] params + points. */
export function fn_sampleLeg(p_a: LatLng, p_b: LatLng, p_stepM: number): { t: number; p: LatLng }[] {
    const d = fn_dist(p_a, p_b);
    const n = Math.max(1, Math.ceil(d / p_stepM));
    const out: { t: number; p: LatLng }[] = [];
    for (let i = 0; i <= n; ++i) {
        const t = i / n;
        out.push({ t, p: [p_a[0] + (p_b[0] - p_a[0]) * t, p_a[1] + (p_b[1] - p_a[1]) * t] });
    }
    return out;
}

/** point-to-segment distance in ENU metres. */
export function fn_ptSegDistXy(p_p: Xy, p_a: Xy, p_b: Xy): number {
    const dx = p_b[0] - p_a[0];
    const dy = p_b[1] - p_a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-18) return Math.hypot(p_p[0] - p_a[0], p_p[1] - p_a[1]);
    const t = Math.max(0, Math.min(1,
        ((p_p[0] - p_a[0]) * dx + (p_p[1] - p_a[1]) * dy) / len2));
    return Math.hypot(p_p[0] - (p_a[0] + dx * t), p_p[1] - (p_a[1] + dy * t));
}

/** segment-to-segment min distance in ENU metres (0 when they cross). */
export function fn_segSegDistXy(p_a: Xy, p_b: Xy, p_c: Xy, p_d: Xy): number {
    if (fn_segmentsCrossXy(p_a, p_b, p_c, p_d)) return 0;
    return Math.min(
        fn_ptSegDistXy(p_a, p_c, p_d),
        fn_ptSegDistXy(p_b, p_c, p_d),
        fn_ptSegDistXy(p_c, p_a, p_b),
        fn_ptSegDistXy(p_d, p_a, p_b));
}

/** min distance from a point to a closed ring's edges (ENU). */
function fn_ringEdgeDistXy(p_pts: Xy[], p_p: Xy): number {
    let best = Infinity;
    for (let i = 0; i < p_pts.length; ++i) {
        const d = fn_ptSegDistXy(p_p, p_pts[i], p_pts[(i + 1) % p_pts.length]);
        if (d < best) best = d;
    }
    return best;
}

/** min distance from a point to an open polyline's segments (ENU). */
function fn_lineDistXy(p_pts: Xy[], p_p: Xy): number {
    let best = Infinity;
    for (let i = 0; i + 1 < p_pts.length; ++i) {
        const d = fn_ptSegDistXy(p_p, p_pts[i], p_pts[i + 1]);
        if (d < best) best = d;
    }
    return best;
}

/* ------------------------------------------------------------------ *
 *  Fence evaluation                                                   *
 * ------------------------------------------------------------------ */

/** the fences applying to one role (ctx overrides op.fences; absent roles = all). */
function fn_roleFences(p_op: Operation, p_ctx: VerifyCtx, p_role: string): OpFence[] {
    const all = p_ctx.fences ?? p_op.fences ?? [];
    return all.filter((f) => f !== null && typeof f === 'object'
        && (f.roles === undefined || f.roles.includes(p_role)));
}

/**
 * Does point p satisfy fence f? null = the fence is geometrically
 * unusable (the validator owns malformed fences; never crash on one).
 */
export function fn_fencePointOk(p_f: OpFence, p_p: LatLng): boolean | null {
    const margin = fn_isNum(p_f.max_dist_m) ? p_f.max_dist_m : 0;
    if (p_f.shape === 'circle') {
        if (!Array.isArray(p_f.center) || !fn_isNum(p_f.radius_m)) return null;
        const d = fn_dist(p_f.center as LatLng, p_p);
        return p_f.keep === 'inside' ? d <= (p_f.radius_m as number) : d >= (p_f.radius_m as number);
    }
    if (!Array.isArray(p_f.points)) return null;
    const ring = p_f.points as LatLng[];
    if (p_f.shape === 'polygon') {
        if (ring.length < 3) return null;
        const proj = fn_project(p_p);
        const pts = ring.map(proj.toEnu);
        const inside = fn_containsXySimple(pts, [0, 0]);
        const edgeD = fn_ringEdgeDistXy(pts, [0, 0]);
        return p_f.keep === 'inside'
            ? (inside || edgeD <= margin)
            : (!inside && edgeD >= margin);
    }
    if (p_f.shape === 'line') {
        if (ring.length < 2) return null;
        const proj = fn_project(p_p);
        const pts = ring.map(proj.toEnu);
        return fn_lineDistXy(pts, [0, 0]) >= margin;
    }
    return null;
}

/**
 * Does the straight leg a->b satisfy fence f? Sampled every p_stepM
 * metres plus segment-level checks: a keep-outside polygon catches an
 * edge crossing (a sample interval could straddle a thin wedge), a
 * keep-outside circle uses the analytic segment distance, and a line
 * fence is a wall — crossing its polyline is the violation.
 */
export function fn_fenceSegOk(p_f: OpFence, p_a: LatLng, p_b: LatLng, p_stepM = LEG_SAMPLE_M): boolean | null {
    const margin = fn_isNum(p_f.max_dist_m) ? p_f.max_dist_m : 0;
    if (p_f.shape === 'circle') {
        if (!Array.isArray(p_f.center) || !fn_isNum(p_f.radius_m)) return null;
        if (p_f.keep === 'outside') {
            const proj = fn_project(p_f.center as LatLng);
            const d = fn_ptSegDistXy([0, 0], proj.toEnu(p_a), proj.toEnu(p_b));
            return d >= (p_f.radius_m as number);
        }
        return fn_sampleLeg(p_a, p_b, p_stepM)
            .every((s) => fn_dist(p_f.center as LatLng, s.p) <= (p_f.radius_m as number));
    }
    if (!Array.isArray(p_f.points)) return null;
    const ring = p_f.points as LatLng[];
    const mid: LatLng = [(p_a[0] + p_b[0]) / 2, (p_a[1] + p_b[1]) / 2];
    const proj = fn_project(mid);
    const a = proj.toEnu(p_a);
    const b = proj.toEnu(p_b);
    if (p_f.shape === 'line') {
        if (ring.length < 2) return null;
        const pts = ring.map(proj.toEnu);
        for (let i = 0; i + 1 < pts.length; ++i) {
            if (fn_segmentsCrossXy(a, b, pts[i], pts[i + 1])) return false;
        }
        // a parallel run hugging the wall still has to keep the margin —
        // measured along the whole leg, not only at its end points
        for (let i = 0; i + 1 < pts.length; ++i) {
            if (fn_segSegDistXy(a, b, pts[i], pts[i + 1]) < margin) return false;
        }
        return true;
    }
    if (p_f.shape === 'polygon') {
        if (ring.length < 3) return null;
        const pts = ring.map(proj.toEnu);
        if (p_f.keep === 'outside') {
            for (let i = 0; i < pts.length; ++i) {
                if (fn_segmentsCrossXy(a, b, pts[i], pts[(i + 1) % pts.length])) return false;
            }
            return fn_sampleLeg(p_a, p_b, p_stepM).every((s) => {
                const p = proj.toEnu(s.p);
                return !fn_containsXySimple(pts, p) && fn_ringEdgeDistXy(pts, p) >= margin;
            });
        }
        return fn_sampleLeg(p_a, p_b, p_stepM).every((s) => {
            const p = proj.toEnu(s.p);
            return fn_containsXySimple(pts, p) || fn_ringEdgeDistXy(pts, p) <= margin;
        });
    }
    return null;
}

/** distance from a point to a fence's boundary (the edge GEO-006 measures). */
function fn_fenceEdgeDist(p_f: OpFence, p_p: LatLng): number | null {
    if (p_f.shape === 'circle') {
        if (!Array.isArray(p_f.center) || !fn_isNum(p_f.radius_m)) return null;
        return Math.abs(fn_dist(p_f.center as LatLng, p_p) - (p_f.radius_m as number));
    }
    if (!Array.isArray(p_f.points)) return null;
    const ring = p_f.points as LatLng[];
    const proj = fn_project(p_p);
    const pts = ring.map(proj.toEnu);
    if (p_f.shape === 'polygon' && ring.length >= 3) return fn_ringEdgeDistXy(pts, [0, 0]);
    if (p_f.shape === 'line' && ring.length >= 2) return fn_lineDistXy(pts, [0, 0]);
    return null;
}

/* ------------------------------------------------------------------ *
 *  D1 (MP-0428) — the rules see the place-resolved doc                *
 * ------------------------------------------------------------------ */

/**
 * A step position given as '@name' has no coordinates in the authored
 * doc, so every check below skipped it — a far keep-inside fence saw
 * nothing. The rules run on the compiler's own place-resolved copy
 * (fn_resolvePlaces); step indices are unchanged, so every finding path
 * still points at the authored step that carries the ref. Refs that do
 * not resolve stay strings and are skipped exactly like a missing pos —
 * the validator/PLC findings own them. One resolution per validated
 * document (WeakMap) keeps the rules on a single copy.
 */
const G_RESOLVED = new WeakMap<Operation, Operation>();
function fn_geoDoc(p_input: unknown): Operation {
    const op = p_input as Operation;
    if (op.places === undefined || op.places === null
        || Object.keys(op.places).length === 0) return op;
    const cached = G_RESOLVED.get(op);
    if (cached !== undefined) return cached;
    const resolved = fn_resolvePlaces(op).op ?? op;
    G_RESOLVED.set(op, resolved);
    return resolved;
}


/* ------------------------------------------------------------------ *
 *  The rules                                                          *
 * ------------------------------------------------------------------ */

/** GEO-001 — positioned items vs op.area and the applicable fences. */
fn_registerRule({
    id: GEO_ITEM_RULE,
    title: 'positioned item inside area and fences',
    level: 'op',
    run(input, ctx, emit) {
        const op = fn_geoDoc(input);
        const area = (Array.isArray(op.area) && op.area.length >= 3)
            ? fn_polyToEnu(op.area as LatLng[]) : null;
        const hasFences = (ctx.fences ?? op.fences ?? []).length > 0;
        if (area === null && !hasFences) return;   // nothing declared to check
        for (const track of fn_opTracks(op)) {
            if (!fn_roleFlies(op, track.role)) continue;
            const fences = fn_roleFences(op, ctx, track.role);
            for (const item of track.items) {
                if (area !== null && !fn_containsXySimple(area.pts, area.proj.toEnu(item.pos))) {
                    emit({
                        sev: 'error', path: fn_itemPath(item, 'pos'),
                        where: { role: track.role, mission: track.mission, step: item.step },
                        msg: `${item.kind} '${item.step}' is outside op.area`,
                    });
                }
                for (const f of fences) {
                    const ok = fn_fencePointOk(f, item.pos);
                    if (ok === null || ok) continue;
                    emit({
                        sev: 'error', path: fn_itemPath(item, 'pos'),
                        where: { role: track.role, mission: track.mission, step: item.step },
                        msg: `${item.kind} '${item.step}' violates ${f.keep === 'inside'
                            ? 'keep-inside' : 'keep-outside'} fence '${f.id}'`,
                    });
                }
            }
        }
    },
});

/** GEO-002 — legs between consecutive positioned items, sampled 20 m. */
fn_registerRule({
    id: GEO_LEG_RULE,
    title: 'legs stay inside area / fences',
    level: 'op',
    run(input, ctx, emit) {
        const op = fn_geoDoc(input);
        const area = (Array.isArray(op.area) && op.area.length >= 3)
            ? fn_polyToEnu(op.area as LatLng[]) : null;
        const hasFences = (ctx.fences ?? op.fences ?? []).length > 0;
        if (area === null && !hasFences) return;
        for (const track of fn_opTracks(op)) {
            if (!fn_roleFlies(op, track.role)) continue;
            const fences = fn_roleFences(op, ctx, track.role);
            for (const run of fn_itemRuns(track.items)) {
                for (let i = 0; i + 1 < run.length; ++i) {
                    const a = run[i];
                    const b = run[i + 1];
                    if (area !== null) {
                        const bad = fn_sampleLeg(a.pos, b.pos, LEG_SAMPLE_M)
                            .some((s) => !fn_containsXySimple(area.pts, area.proj.toEnu(s.p)));
                        if (bad) {
                            emit({
                                sev: 'error', path: fn_itemPath(a, 'pos'),
                                where: { role: track.role, mission: track.mission, step: a.step },
                                related: [fn_itemPath(b, 'pos')],
                                msg: `leg '${a.step}' -> '${b.step}' leaves op.area`,
                            });
                        }
                    }
                    for (const f of fences) {
                        const ok = fn_fenceSegOk(f, a.pos, b.pos);
                        if (ok === null || ok) continue;
                        emit({
                            sev: 'error', path: fn_itemPath(a, 'pos'),
                            where: { role: track.role, mission: track.mission, step: a.step },
                            related: [fn_itemPath(b, 'pos')],
                            msg: `leg '${a.step}' -> '${b.step}' crosses ${f.keep === 'inside'
                                ? 'keep-inside' : 'keep-outside'} fence '${f.id}'`,
                        });
                    }
                }
            }
        }
    },
});

/** GEO-003 — terrain clearance along items and legs (needs a DEM). */
fn_registerRule({
    id: GEO_TERRAIN_RULE,
    title: 'AGL vs DEM terrain (min_agl_m)',
    level: 'op',
    run(input, ctx, emit) {
        const op = fn_geoDoc(input);
        const dem = ctx.dem;
        if (dem === undefined) return;   // GEO-000 reports "terrain not checked"
        const minAgl = fn_param(op, 'min_agl_m', MIN_AGL_M_DEFAULT);

        const tracks = fn_opTracks(op);
        /**
         * One home elevation per role, shared by all its missions:
         *   known  — the LOWEST DEM elevation among the bound units' homes
         *            (the worst-case launch point of the fleet);
         *   assumed — no unit home: the lowest terrain under the role's
         *            positioned items. Terrain under the first item is NOT
         *            the launch point — a first waypoint on a hill would
         *            always read AGL = its relative alt. Assumed homes cap
         *            the finding at warning (an estimate never blocks).
         */
        const roleHome = new Map<string, { elev: number; assumed: boolean; note: string } | null>();
        const fn_roleHome = (role: string): { elev: number; assumed: boolean; note: string } | null => {
            if (roleHome.has(role)) return roleHome.get(role) ?? null;
            let best: { elev: number; assumed: boolean; note: string } | null = null;
            for (const uid of (ctx.binding?.[role] ?? []).slice().sort()) {
                const home = ctx.fleet?.[uid]?.home;
                if (!Array.isArray(home) || home.length < 2 ||
                    !fn_isNum(home[0]) || !fn_isNum(home[1])) continue;
                const e = dem.elevation(home[0], home[1]);
                if (e !== null && (best === null || e < best.elev)) {
                    best = { elev: e, assumed: false,
                        note: `home_elev ${e.toFixed(1)} m from unit '${uid}' home — the lowest bound home (source: ${dem.source})` };
                }
            }
            if (best === null) {
                for (const t of tracks) {
                    if (t.role !== role) continue;
                    for (const it of t.items) {
                        const e = dem.elevation(it.pos[0], it.pos[1]);
                        if (e !== null && (best === null || e < best.elev)) {
                            best = { elev: e, assumed: true,
                                note: `home_elev unknown — assumed ${e.toFixed(1)} m = the lowest terrain under ` +
                                      `role '${role}' items (at '${it.step}'), the worst-case launch point; ` +
                                      `findings capped at warning (source: ${dem.source})` };
                        }
                    }
                }
            }
            roleHome.set(role, best);
            return best;
        };

        for (const track of tracks) {
            if (!fn_roleFlies(op, track.role)) continue;
            const home = fn_roleHome(track.role);
            if (home === null) {
                emit({
                    sev: 'info', path: track.path,
                    where: { role: track.role, mission: track.mission },
                    msg: `terrain not checked for '${track.mission}' — no DEM coverage ` +
                         `at the unit home or under the role's items (source: ${dem.source})`,
                });
                continue;
            }
            const homeElev = home.elev;
            const assumptions: string[] = [home.note];

            /** alt in AMSL when computable ('terrain' frame -> undefined). */
            const altAmsl = (item: GeoItem): number | undefined => {
                if (!fn_isNum(item.alt) || item.frame === 'terrain') return undefined;
                return item.frame === 'abs' ? item.alt : (item.alt as number) + (homeElev as number);
            };

            let uncovered = 0;
            let firstUncovered: LatLng | null = null;
            const aglAt = (pos: LatLng, amsl: number): number | null => {
                const terr = dem.elevation(pos[0], pos[1]);
                if (terr === null) {
                    ++uncovered;
                    if (firstUncovered === null) firstUncovered = pos;
                    return null;
                }
                return amsl - terr;
            };
            const report = (sev: 'error' | 'warning', agl: number, path: string,
                step: string, extra: { leg?: string; related?: string[] }): void => {
                emit({
                    sev: home.assumed ? 'warning' : sev, path,
                    where: { role: track.role, mission: track.mission, step },
                    related: extra.related,
                    msg: `AGL ${agl.toFixed(1)} m < ${sev === 'error' ? '' : '2x '}min_agl_m ` +
                         `${minAgl} m${extra.leg ? ` on leg ${extra.leg}` : ` at '${step}'`}`,
                    data: { agl_m: Number(agl.toFixed(2)), min_agl_m: minAgl },
                    assumptions: assumptions.length > 0 ? assumptions : undefined,
                });
            };

            for (const item of track.items) {
                if (item.ground === true) continue;   // a land item intends AGL 0
                const amsl = altAmsl(item);
                if (amsl === undefined) continue;
                const agl = aglAt(item.pos, amsl);
                if (agl === null) continue;
                if (agl < minAgl) report('error', agl, fn_itemPath(item, 'pos'), item.step, {});
                else if (agl < 2 * minAgl) report('warning', agl, fn_itemPath(item, 'pos'), item.step, {});
            }
            for (const run of fn_itemRuns(track.items)) {
                for (let i = 0; i + 1 < run.length; ++i) {
                    const a = run[i];
                    const b = run[i + 1];
                    // a descent that ends on a land item is meant to reach
                    // the ground — the approach profile is not modelled
                    if (b.ground === true) continue;
                    const aAmsl = altAmsl(a);
                    const bAmsl = altAmsl(b);
                    if (aAmsl === undefined || bAmsl === undefined) continue;
                    let min: { agl: number; p: LatLng } | null = null;
                    for (const s of fn_sampleLeg(a.pos, b.pos, AGL_SAMPLE_M)) {
                        const agl = aglAt(s.p, aAmsl + (bAmsl - aAmsl) * s.t);
                        if (agl !== null && (min === null || agl < min.agl)) {
                            min = { agl, p: s.p };
                        }
                    }
                    if (min === null) continue;
                    const leg = `'${a.step}' -> '${b.step}'`;
                    if (min.agl < minAgl) {
                        report('error', min.agl, fn_itemPath(a, 'pos'), a.step,
                            { leg, related: [fn_itemPath(b, 'pos')] });
                    } else if (min.agl < 2 * minAgl) {
                        report('warning', min.agl, fn_itemPath(a, 'pos'), a.step,
                            { leg, related: [fn_itemPath(b, 'pos')] });
                    }
                }
            }
            if (uncovered > 0) {
                emit({
                    sev: 'info', path: track.path,
                    where: { role: track.role, mission: track.mission },
                    msg: `terrain unknown at ${uncovered} point(s) — no DEM coverage ` +
                         `(source: ${dem.source}); AGL not checked there`,
                    data: { uncovered, first: firstUncovered },
                });
            }
        }
    },
});

/** GEO-004 — two roles' static paths within hsep while bands within vsep. */
fn_registerRule({
    id: GEO_PROXIMITY_RULE,
    title: 'static flight paths of different roles too close',
    level: 'op',
    run(input, ctx, emit) {
        const op = fn_geoDoc(input);
        const hsep = fn_param(op, 'min_hsep_m', MIN_HSEP_M_DEFAULT);
        const vsep = fn_param(op, 'min_vsep_m', MIN_VSEP_M_DEFAULT);

        interface Leg {
            track: RoleTrack;
            a: GeoItem;
            b: GeoItem;
        }
        const legsByRole = new Map<string, Leg[]>();
        for (const track of fn_opTracks(op)) {
            if (!fn_roleFlies(op, track.role)) continue;
            const legs = legsByRole.get(track.role) ?? [];
            for (const run of fn_itemRuns(track.items)) {
                for (let i = 0; i + 1 < run.length; ++i) {
                    legs.push({ track, a: run[i], b: run[i + 1] });
                }
            }
            legsByRole.set(track.role, legs);
        }
        const roles = [...legsByRole.keys()].sort();
        const enuOf = (leg: Leg): { a: Xy; b: Xy; mid: LatLng } => {
            const mid: LatLng = [(leg.a.pos[0] + leg.b.pos[0]) / 2, (leg.a.pos[1] + leg.b.pos[1]) / 2];
            const proj = fn_project(mid);
            return { a: proj.toEnu(leg.a.pos), b: proj.toEnu(leg.b.pos), mid };
        };
        /** rel-frame alt at param t on a leg (both endpoints must carry one). */
        const relAlt = (leg: Leg, t: number): number | undefined => {
            if (!fn_isNum(leg.a.alt) || !fn_isNum(leg.b.alt) ||
                leg.a.frame !== 'rel' || leg.b.frame !== 'rel') return undefined;
            return (leg.a.alt as number) + ((leg.b.alt as number) - (leg.a.alt as number)) * t;
        };
        /** min..max rel alt over the part of `leg` within hsep of `other`. */
        const band = (leg: Leg, other: Leg): [number, number] | null => {
            const e = enuOf(leg);
            const proj = fn_project(e.mid);
            const oa = proj.toEnu(other.a.pos);
            const ob = proj.toEnu(other.b.pos);
            const len = fn_dist(leg.a.pos, leg.b.pos);
            const n = Math.max(8, Math.ceil(len / Math.max(1, hsep / 2)));
            let lo = Infinity;
            let hi = -Infinity;
            for (let i = 0; i <= n; ++i) {
                const t = i / n;
                const alt = relAlt(leg, t);
                if (alt === undefined) return null;
                const p: Xy = [e.a[0] + (e.b[0] - e.a[0]) * t, e.a[1] + (e.b[1] - e.a[1]) * t];
                if (fn_ptSegDistXy(p, oa, ob) < hsep) {
                    if (alt < lo) lo = alt;
                    if (alt > hi) hi = alt;
                }
            }
            return lo === Infinity ? null : [lo, hi];
        };

        for (let i = 0; i < roles.length; ++i) {
            for (let j = i + 1; j < roles.length; ++j) {
                // every horizontally close pair is a candidate — the
                // closest one may be vertically separated while another
                // close pass is not; report the closest UNSEPARATED pair
                let best: { d: number; la: Leg; lb: Leg; bandA: [number, number]; bandB: [number, number] } | null = null;
                for (const la of legsByRole.get(roles[i]) as Leg[]) {
                    const ea = enuOf(la);
                    const proj = fn_project(ea.mid);
                    for (const lb of legsByRole.get(roles[j]) as Leg[]) {
                        const d = fn_segSegDistXy(ea.a, ea.b,
                            proj.toEnu(lb.a.pos), proj.toEnu(lb.b.pos));
                        if (d >= hsep || (best !== null && d >= best.d)) continue;
                        const bA = band(la, lb);
                        const bB = band(lb, la);
                        // unverifiable bands (abs/terrain frames) never warn —
                        // same "cannot be compared" reading as GEO-LAYERS
                        if (bA === null || bB === null) continue;
                        if (bA[0] - bB[1] >= vsep || bB[0] - bA[1] >= vsep) continue;
                        best = { d, la, lb, bandA: bA, bandB: bB };
                    }
                }
                if (best === null) continue;
                const { bandA, bandB } = best;
                emit({
                    sev: 'warning', path: best.la.track.path,
                    where: { role: roles[i], mission: best.la.track.mission, step: best.la.a.step },
                    related: [best.lb.track.path],
                    msg: `static paths of '${roles[i]}' and '${roles[j]}' come within ` +
                         `${best.d.toFixed(1)} m (< min_hsep_m ${hsep}) with altitude bands ` +
                         `[${bandA[0].toFixed(0)}..${bandA[1].toFixed(0)}] / ` +
                         `[${bandB[0].toFixed(0)}..${bandB[1].toFixed(0)}] within min_vsep_m ${vsep} — ` +
                         `closest legs '${best.la.a.step}'->'${best.la.b.step}' and ` +
                         `'${best.lb.a.step}'->'${best.lb.b.step}'`,
                    data: {
                        h_m: Number(best.d.toFixed(2)), hsep_m: hsep, vsep_m: vsep,
                        band_a: bandA, band_b: bandB, other_role: roles[j],
                    },
                });
            }
        }
    },
});

/** GEO-005 — (package level) layer claims vs alt_layers, defence in depth. */
fn_registerRule({
    id: GEO_LAYER_CLAIM_RULE,
    title: 'reserved altitude layers inside alt_layers.count',
    level: 'package',
    run(input, ctx, emit) {
        const pkg = input as Package;
        const count = pkg.alt_layers?.count;
        const layersDeclared = Number.isInteger(count) && (count as number) >= 1;
        // range checks apply to role_layer AND reserved_layers; the
        // duplicate check runs inside reserved_layers only — role_layer
        // is the bound role's own claim and legitimately appears there
        const claims: { name: string; value: unknown; path: string; dup: boolean }[] = [];
        if (pkg.role_layer !== undefined) {
            claims.push({ name: 'role_layer', value: pkg.role_layer, path: 'role_layer', dup: false });
        }
        if (Array.isArray(pkg.reserved_layers)) {
            pkg.reserved_layers.forEach((v, i) => {
                claims.push({ name: `reserved_layers[${i}]`, value: v, path: `reserved_layers[${i}]`, dup: true });
            });
        }
        const seen = new Set<number>();
        const claimPath = new Map<number, string>();
        for (const c of claims) {
            if (!Number.isInteger(c.value) || (c.value as number) < 0) {
                emit({
                    sev: 'error', path: c.path,
                    msg: `${c.name} ${JSON.stringify(c.value)} is not an integer >= 0`,
                });
                continue;
            }
            const v = c.value as number;
            if (!layersDeclared) {
                emit({
                    sev: 'error', path: c.path,
                    msg: `${c.name} ${v} claimed but the package declares no alt_layers`,
                });
                continue;
            }
            if (v >= (count as number)) {
                emit({
                    sev: 'error', path: c.path,
                    msg: `${c.name} ${v} out of range — alt_layers declares ` +
                         `${count} layers (0..${(count as number) - 1})`,
                });
                continue;
            }
            if (!c.dup) continue;
            if (seen.has(v)) {
                emit({
                    sev: 'error', path: c.path,
                    related: [claimPath.get(v) as string],
                    msg: `reserved layer ${v} is claimed by two roles ` +
                         `(also ${claimPath.get(v)})`,
                });
                continue;
            }
            seen.add(v);
            claimPath.set(v, c.path);
        }
    },
});

/** GEO-006 — hold/loiter radius vs the nearest fence/area edge. */
fn_registerRule({
    id: GEO_LOITER_RULE,
    title: 'hold radius smaller than the fence-edge distance',
    level: 'op',
    run(input, ctx, emit) {
        const op = fn_geoDoc(input);
        const hasFences = (ctx.fences ?? op.fences ?? []).length > 0;
        const hasArea = Array.isArray(op.area) && op.area.length >= 3;
        if (!hasFences && !hasArea) return;
        for (const track of fn_opTracks(op)) {
            if (!fn_roleFlies(op, track.role)) continue;
            const fences = fn_roleFences(op, ctx, track.role);
            let areaPts: { proj: ReturnType<typeof fn_project>; pts: Xy[] } | null = null;
            for (const item of track.items) {
                if (!fn_isNum(item.radius) || item.radius <= 0) continue;
                let nearest: { d: number; what: string } | null = null;
                for (const f of fences) {
                    const d = fn_fenceEdgeDist(f, item.pos);
                    if (d !== null && (nearest === null || d < nearest.d)) {
                        nearest = { d, what: `fence '${f.id}'` };
                    }
                }
                if (hasArea) {
                    if (areaPts === null) {
                        const pa = fn_polyToEnu(op.area as LatLng[]);
                        areaPts = { proj: pa.proj, pts: pa.pts };
                    }
                    const p = areaPts.proj.toEnu(item.pos);
                    const d = fn_ringEdgeDistXy(areaPts.pts, p);
                    if (nearest === null || d < nearest.d) {
                        nearest = { d, what: 'op.area edge' };
                    }
                }
                if (nearest !== null && (item.radius as number) > nearest.d) {
                    emit({
                        sev: 'warning', path: fn_itemPath(item, 'radius'),
                        where: { role: track.role, mission: track.mission, step: item.step },
                        msg: `hold radius ${item.radius} m > distance ${nearest.d.toFixed(1)} m ` +
                             `to the nearest edge (${nearest.what}) — the loiter may cross it`,
                        data: { radius_m: item.radius, edge_m: Number(nearest.d.toFixed(2)) },
                    });
                }
            }
        }
    },
});

/** GEO-007 — static roles: plan-time position unknown, checked at deploy. */
fn_registerRule({
    id: GEO_STATIC_RULE,
    title: 'static unit position unknown at plan time',
    level: 'op',
    run(input, ctx, emit) {
        const op = fn_geoDoc(input);
        for (const [name, role] of Object.entries(op.roles ?? {})) {
            if (role === null || typeof role !== 'object' || role.vehicle !== 'static') continue;
            emit({
                sev: 'info', path: `roles.${name}`,
                where: { role: name },
                msg: `static role '${name}': position unknown at plan time — ` +
                     `not checked here; its baselocation is checked at deploy ` +
                     `when the bound unit reports it`,
            });
        }
    },
});

/** GEO-LAYERS — the P4B-07 pure check, registered (not re-implemented). */
fn_registerRule({
    id: GEO_LAYERS_RULE,
    title: 'enough altitude layers for the worst case',
    level: 'op',
    run(input, ctx, emit) {
        for (const f of fn_verifyGeoLayers(input)) {
            emit({ sev: f.severity, path: f.path, msg: f.message });
        }
    },
});

/** GEO-000 — the single "terrain not checked" info when no DEM is wired. */
fn_registerRule({
    id: GEO_NO_DEM_RULE,
    title: 'terrain check coverage',
    level: 'op',
    run(input, ctx, emit) {
        if (ctx.dem !== undefined) return;
        const op = fn_geoDoc(input);
        // only meaningful when something could fly — an all-static op
        // has no terrain to clear
        const flies = Object.values(op.roles ?? {}).some(
            (r) => r === null || typeof r !== 'object' || r.vehicle !== 'static');
        if (!flies && fn_opTracks(op).length === 0) return;
        emit({
            sev: 'info', path: '',
            msg: 'terrain not checked — no DEM provider (GEO-003 skipped); ' +
                 'configure local SRTM tiles for a terrain check',
        });
    },
});
