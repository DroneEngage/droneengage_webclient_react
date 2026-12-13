/**
 * TASK-P5-05 — the endurance rules (P5-S5): can each bound unit afford
 * the flight it is asked to do, nominal and worst case?
 *
 * Per (role, bound unit) the rule compiles the role's package, resolves
 * its airframe (class defaults <- op.params.airframe.<role> <-
 * ctx.airframes[unit]) and walks every reachable flight mission with
 * fn_estimateMission (verify/estimate.ts — formulas in ESTIMATES.md):
 *
 *   nominal plan = the missions P5-02 marks activated at 'internal'
 *                  strength (op.start plus the main-path event chain),
 *                  each flown once;
 *   worst case   = nominal + every other activatable flight mission of
 *                  the role once — each preemption adds that mission's
 *                  own worst cost (without its way home) plus the
 *                  transfer leg from the farthest point visited so far —
 *                  then the RTL home from the farthest point of all.
 *
 *   END-001  error    nominal cost > available
 *   END-002  warning  worst-case cost > available
 *   END-003  warning  the battery_low handler threshold (de_comm
 *                     sv_battery_low_pct, default 25, overridable by
 *                     op.params.battery_low_pct) is below the reserve
 *                     needed to RTL from the farthest point at cruise
 *   END-004  info     the estimates table per role/unit
 *   END-005  error    MP-0507 — ctx.wind leaves a planned leg with no
 *                     headway (wind >= the leg's airspeed head-on, or
 *                     no real wind-triangle solution)
 *
 * `available = endurance_s * (1 - reserve_pct)`, optionally x the unit's
 * current battery (ctx.fleet[unit].battery_pct — the Phase-6 live use).
 * needs: ['fleet'] — homes anchor rtl/farthest-point legs; without a
 * fleet the framework emits the standard "not checked" info.
 *
 * Sensor missions never fly (no FC items); templates carry no compiled
 * body — P5-06 estimates their worst generated mission instead and a
 * note is recorded here. Every finding lists its assumptions (V6).
 *
 * Pure module — no DOM, no network, no clock; findings through `emit`.
 */

import {
    fn_eventGraph, fn_eventLiveness,
    type EventGraph, type EventLiveness, type EventStrength,
} from './eventGraph';
import { fn_registerRule } from './registry';
import {
    fn_airframeFor, fn_estimateMission, fn_homeLeg, fn_rolePackage, fn_roleVehicle,
    fn_windGroundMps,
    type MissionEstimate,
} from './estimate';
import { fn_dist, fn_bearing } from '../geo/geoCore';
import { fn_missionIsSensor } from '../validate';
import type { Mission, Operation, Pos } from '../types';
import type { Airframe, VerifyCtx, WindModel } from './types';

export const END_NOMINAL_RULE = 'END-001';
export const END_WORST_RULE = 'END-002';
export const END_RESERVE_RULE = 'END-003';
export const END_TABLE_RULE = 'END-004';
export const END_WIND_RULE = 'END-005';

/** de_comm default for sv_battery_low_pct (PROTOCOL.md) — op.params.battery_low_pct overrides. */
export const BATTERY_LOW_DEFAULT_PCT = 25;

/** One (role, bound unit) endurance budget — the END rules' shared work item. */
export interface RolePlan {
    role: string;
    /** bound unit id; undefined = role-level estimate (no binding yet). */
    unit?: string;
    cls: string;
    af: Airframe;
    /** where `af` came from — 'unit' profile, 'op' override or 'class' default (MP-0506). */
    af_kind: 'unit' | 'op' | 'class';
    /** false when the role could not be compiled/estimated — `note` says why. */
    ok: boolean;
    note?: string;
    dist_m: number;
    t_nom_s: number;
    t_worst_s: number;
    cost_nom_s: number;
    cost_worst_s: number;
    available_s: number;
    /** seconds to RTL home from the farthest point at cruise (+ sink). */
    ret_farthest_s: number;
    /** metres to that farthest point. */
    ret_farthest_m: number;
    nominalMissions: string[];
    extraMissions: string[];
    estimates: MissionEstimate[];
    assumptions: string[];
    /**
     * MP-0507 — true when the ctx wind left at least one planned leg
     * (mission leg, transfer leg or way home) with no headway — END-005.
     */
    wind_blocked: boolean;
}

/** true when the authored mission produces FC items (not a sensor lane, not a template). */
function fn_isFlightMission(p_m: Mission): boolean {
    return p_m.gen === undefined && !fn_missionIsSensor(p_m);
}

/**
 * Build the (role, unit) endurance plans for an op. Roles appear in
 * document order; units in binding order; a role that cannot be
 * estimated still yields a plan with ok:false + note (END-004 reports
 * it — the END-001..003 checks simply have nothing to compare).
 */
export function fn_rolePlans(p_op: Operation, p_ctx: VerifyCtx): RolePlan[] {
    const plans: RolePlan[] = [];
    const g = fn_eventGraph(p_op, p_ctx);
    const l = fn_eventLiveness(g);
    const wind = p_ctx.wind;
    const windOn = wind !== undefined && wind.speed_mps > 0;
    const windNote = !windOn ? null
        : wind.from_deg !== undefined
            ? `wind ${wind.speed_mps} m/s from ${Math.round(wind.from_deg)}° — leg times use the wind triangle`
            : `wind ${wind.speed_mps} m/s, no direction — worst case: full headwind on every leg`;
    const airNote = (unitAf: boolean, src: string): string =>
        `airframe: ${src}${unitAf ? ' (ctx.airframes)' : ''}`;

    for (const [role, lib] of Object.entries(p_op.missions ?? {})) {
        const cls = fn_roleVehicle(p_op, role, p_ctx);
        if (cls === 'static') continue;   // static roles have no airframe
        const flightMids = Object.keys(lib ?? {})
            .filter((mid) => fn_isFlightMission((lib as Record<string, Mission>)[mid]))
            .sort();
        const templateMids = Object.keys(lib ?? {})
            .filter((mid) => (lib as Record<string, Mission>)[mid].gen !== undefined)
            .sort();
        if (flightMids.length === 0 && templateMids.length === 0) continue;
        const pkg = fn_rolePackage(p_op, role, cls);
        const units = p_ctx.binding?.[role];
        const targets: (string | undefined)[] =
            (units !== undefined && units.length > 0) ? [...units] : [undefined];
        for (const unit of targets) {
            const { af, source, kind } = fn_airframeFor(p_op, role, unit, cls, p_ctx);
            const assumptions: string[] = [
                airNote(unit !== undefined && p_ctx.airframes?.[unit] !== undefined, source),
                'cruise legs at the in-force set speed (else cruise); holds/dwells x hover_factor',
            ];
            if (windNote !== null) assumptions.push(windNote);
            if (pkg === null) {
                plans.push({
                    role, unit, cls, af, af_kind: kind, ok: false,
                    note: `role '${role}' could not be compiled for estimation`,
                    dist_m: 0, t_nom_s: 0, t_worst_s: 0, cost_nom_s: 0, cost_worst_s: 0,
                    available_s: 0, ret_farthest_s: 0, ret_farthest_m: 0,
                    nominalMissions: [], extraMissions: [], estimates: [], assumptions,
                    wind_blocked: false,
                });
                continue;
            }
            const home: Pos | undefined = unit !== undefined ? p_ctx.fleet?.[unit]?.home : undefined;
            if (home === undefined) {
                assumptions.push('no home for this unit — rtl/transfer/farthest legs count 0');
            }
            const nominal: string[] = [];
            const extra: string[] = [];
            const est = new Map<string, MissionEstimate | null>();
            const fn_est = (mid: string): MissionEstimate | null => {
                if (!est.has(mid)) est.set(mid, fn_estimateMission(pkg, mid, af, { home, wind }));
                return est.get(mid) ?? null;
            };
            // the then/else exits of one branch never both run: only the
            // dearest alternative of each branch is nominal, the rest join
            // the worst case like any other activatable mission
            const altPick = new Map<string, string>();
            for (const mid of flightMids) {
                const act = l.missions.get(`m:${role}.${mid}`);
                if (act === 'internal') {
                    const key = fn_branchAltKey(g, l, `m:${role}.${mid}`);
                    if (key === null) {
                        nominal.push(mid);
                        continue;
                    }
                    const cur = altPick.get(key);
                    const cost = (m: string): number => fn_est(m)?.cost_nom_s ?? -1;
                    if (cur === undefined) {
                        altPick.set(key, mid);
                    } else if (cost(mid) > cost(cur)) {
                        altPick.set(key, mid);
                        extra.push(cur);
                    } else {
                        extra.push(mid);
                    }
                } else if (act !== undefined) {
                    extra.push(mid);
                }
            }
            nominal.push(...altPick.values());
            nominal.sort();
            extra.sort();
            if (altPick.size > 0) {
                assumptions.push('branch then/else alternatives: only the dearest one per branch counts as nominal');
            }
            let endLegs = false;
            let windBlocked = false;
            const estimates: MissionEstimate[] = [];
            let dist_m = 0;
            let t_nom = 0;
            let t_worst = 0;
            let costNom = 0;
            let costWorst = 0;
            let farPos: [number, number, number] | undefined;
            let farDist = 0;
            const noteFar = (e: MissionEstimate): void => {
                if (e.farthest !== undefined && e.farthest.dist_m > farDist) {
                    farDist = e.farthest.dist_m;
                    farPos = e.farthest.pos;
                }
            };
            for (const mid of nominal) {
                const e = fn_est(mid);
                if (e === null) continue;
                estimates.push(e);
                if (e.wind_blocked) windBlocked = true;
                dist_m += e.dist_m;
                t_nom += e.t_nom_s;
                t_worst += e.t_worst_s - e.ret_s;
                costNom += e.cost_nom_s;
                costWorst += e.cost_worst_s - e.ret_cost_s;
                // the supervisor's own mission end (end: rtl | land) is
                // flown in the nominal plan too — not only on a backstop
                const endR = fn_missionEndS(e, (lib as Record<string, Mission>)[mid].end, af, home, wind);
                if (endR.s > 0) endLegs = true;
                if (endR.wind_blocked) windBlocked = true;
                t_nom += endR.s;
                costNom += endR.s;
                noteFar(e);
            }
            if (endLegs) {
                assumptions.push("nominal includes each mission's end: rtl at cruise from its last point (land: descent)");
            }
            for (const mid of extra) {
                const e = fn_est(mid);
                if (e === null) continue;
                estimates.push(e);
                if (e.wind_blocked) windBlocked = true;
                // the transfer leg: from the farthest point visited so far
                // to the preempting mission's first item, at cruise
                let tLeg = 0;
                let dLeg = 0;
                if (e.entry !== undefined) {
                    const from = farPos ?? (home !== undefined
                        ? [home[0], home[1], 0]
                        : undefined);
                    if (from !== undefined) {
                        dLeg = fn_dist([from[0], from[1]], [e.entry[0], e.entry[1]]);
                        const gLeg = windOn
                            ? fn_windGroundMps(Math.max(0.1, af.cruise_mps),
                                fn_bearing([from[0], from[1]], [e.entry[0], e.entry[1]]), wind)
                            : Math.max(0.1, af.cruise_mps);
                        if (gLeg === null) {
                            windBlocked = true;
                            tLeg = dLeg / 0.1;
                        } else {
                            tLeg = dLeg / gLeg;
                        }
                    }
                }
                dist_m += e.dist_m + dLeg;
                t_worst += tLeg + (e.t_worst_s - e.ret_s);
                costWorst += tLeg + (e.cost_worst_s - e.ret_cost_s);
                noteFar(e);
            }
            // + the RTL home from the farthest point of all, at cruise
            let retM = 0;
            let retS = 0;
            if (home !== undefined && farPos !== undefined) {
                const h = fn_homeLeg(af, [farPos[0], farPos[1]], farPos[2], home, wind);
                retM = h.dist_m;
                retS = h.t_s;
                if (h.wind_blocked === true) windBlocked = true;
            }
            t_worst += retS;
            costWorst += retS;
            if (templateMids.length > 0) {
                assumptions.push(`template mission(s) [${templateMids.join(', ')}] not estimated — P5-06 checks the worst generated body`);
            }
            let available = af.endurance_s * (1 - af.reserve_pct);
            const bat = unit !== undefined ? p_ctx.fleet?.[unit]?.battery_pct : undefined;
            if (bat !== undefined) {
                available *= Math.min(100, Math.max(0, bat)) / 100;
                assumptions.push(`unit battery ${bat}% scales available`);
            }
            plans.push({
                role, unit, cls, af, af_kind: kind, ok: true,
                dist_m, t_nom_s: t_nom, t_worst_s: t_worst,
                cost_nom_s: costNom, cost_worst_s: costWorst,
                available_s: available,
                ret_farthest_s: retS, ret_farthest_m: retM,
                nominalMissions: nominal, extraMissions: extra,
                estimates, assumptions, wind_blocked: windBlocked,
            });
        }
    }
    return plans;
}

/**
 * Seconds the supervisor's mission end costs after the segment: 'rtl' =
 * home at cruise from the end-hold point (+ sink), 'land' = the descent,
 * 'hold'/'repeat' = 0 (the backstop is the worst case's business).
 * MP-0507 — `p_wind` (VerifyCtx.wind) applies to the rtl leg;
 * `wind_blocked` reports a home leg with no headway.
 */
export function fn_missionEndS(p_e: MissionEstimate, p_end: Mission['end'], p_af: Airframe,
    p_home: Pos | undefined, p_wind?: WindModel): { s: number; wind_blocked: boolean } {
    const at = p_e.legs.find((x) => x.kind === 'end.hold')?.pos;
    if (at === undefined) return { s: 0, wind_blocked: false };
    const sink = p_af.sink_mps > 0 ? p_af.sink_mps : 1;
    if (p_end === 'land') return { s: at[2] / sink, wind_blocked: false };
    if (p_end === 'rtl' && p_home !== undefined) {
        const h = fn_homeLeg(p_af, [at[0], at[1]], at[2], p_home, p_wind);
        return { s: h.t_s, wind_blocked: h.wind_blocked === true };
    }
    return { s: 0, wind_blocked: false };
}

const STRENGTH_RANK: Record<EventStrength, number> = { internal: 3, external: 2, operator: 1 };

/**
 * The branch a mission is an exclusive alternative of: its internal
 * activation comes ONLY through then/else exits of one branch step (no
 * internal trigger, no second branch). null = not an alternative.
 */
export function fn_branchAltKey(p_g: EventGraph, p_l: EventLiveness, p_node: string): string | null {
    const mi = p_g.missions.get(p_node);
    if (mi === undefined) return null;
    let key: string | null = null;
    for (const ap of mi.activation) {
        let st: EventStrength | undefined;
        if (ap.kind === 'trigger') {
            st = ap.event !== undefined ? p_l.events.get(ap.event) : ap.base;
            if (st === 'internal') return null;
            continue;
        }
        st = p_l.reach.get(ap.fromMission as string)?.[ap.stepIndex as number];
        if (st !== undefined && ap.kind === 'then' && ap.event !== undefined) {
            const es = p_l.events.get(ap.event);
            st = es === undefined ? undefined
                : (STRENGTH_RANK[es] < STRENGTH_RANK[st] ? es : st);
        }
        if (st !== 'internal') continue;
        const k = `${ap.fromMission}#${ap.stepIndex}`;
        if (key !== null && key !== k) return null;
        key = k;
    }
    return key;
}

const fn_round = (v: number): number => Math.round(v);

/** MP-0506 — the END-004 source label per airframe kind. */
const AF_KIND_LABEL: Record<RolePlan['af_kind'], string> = {
    unit: 'unit profile',
    op: 'operation override',
    class: 'class default',
};

const fn_label = (p: RolePlan): string =>
    `role '${p.role}'${p.unit !== undefined ? ` unit ${p.unit}` : ''}`;

/* ------------------------------------------------------------------ *
 *  END-001 — nominal flight overruns the battery                       *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: END_NOMINAL_RULE,
    title: 'estimated nominal flight exceeds available endurance',
    level: 'op',
    needs: ['fleet'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const p of fn_rolePlans(op, ctx)) {
            if (!p.ok) continue;
            if (p.cost_nom_s <= p.available_s) continue;
            emit({
                sev: 'error',
                path: `missions.${p.role}`,
                where: { role: p.role },
                data: {
                    unit: p.unit, nominal_s: fn_round(p.cost_nom_s),
                    available_s: fn_round(p.available_s),
                    missions: p.nominalMissions,
                },
                assumptions: p.assumptions,
                msg: `${fn_label(p)}: estimated nominal flight ~${fn_round(p.cost_nom_s)} s exceeds ` +
                     `available ~${fn_round(p.available_s)} s ` +
                     `(endurance ${p.af.endurance_s} s − ${Math.round(p.af.reserve_pct * 100)}% reserve)`,
            });
        }
    },
});

/* ------------------------------------------------------------------ *
 *  END-002 — worst case (preemptions + the way home) overruns          *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: END_WORST_RULE,
    title: 'estimated worst-case flight exceeds available endurance',
    level: 'op',
    needs: ['fleet'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const p of fn_rolePlans(op, ctx)) {
            if (!p.ok) continue;
            if (p.cost_worst_s <= p.available_s) continue;
            emit({
                sev: 'warning',
                path: `missions.${p.role}`,
                where: { role: p.role },
                data: {
                    unit: p.unit, worst_s: fn_round(p.cost_worst_s),
                    nominal_s: fn_round(p.cost_nom_s),
                    available_s: fn_round(p.available_s),
                    nominal: p.nominalMissions, extra: p.extraMissions,
                    rtl_home_s: fn_round(p.ret_farthest_s),
                },
                assumptions: p.assumptions,
                msg: `${fn_label(p)}: estimated worst case ~${fn_round(p.cost_worst_s)} s ` +
                     `(nominal ~${fn_round(p.cost_nom_s)} s + every activatable mission once ` +
                     `+ RTL from the farthest point ~${fn_round(p.ret_farthest_s)} s) exceeds ` +
                     `available ~${fn_round(p.available_s)} s`,
            });
        }
    },
});

/* ------------------------------------------------------------------ *
 *  END-003 — battery_low threshold vs the reserve needed to get home   *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: END_RESERVE_RULE,
    title: 'battery_low threshold below the reserve needed to RTL from the farthest point',
    level: 'op',
    needs: ['fleet'],
    run(input, ctx, emit) {
        const op = input as Operation;
        if (op.handlers?.battery_low === undefined) return;
        const raw = op.params?.battery_low_pct;
        const threshold = (typeof raw === 'number' && isFinite(raw) && raw > 0 && raw < 100)
            ? raw : BATTERY_LOW_DEFAULT_PCT;
        for (const p of fn_rolePlans(op, ctx)) {
            if (!p.ok || p.af.endurance_s <= 0) continue;
            const needed = (p.ret_farthest_s / p.af.endurance_s) * 100;
            if (threshold >= needed) continue;
            emit({
                sev: 'warning',
                path: 'handlers.battery_low',
                where: { role: p.role },
                data: {
                    unit: p.unit, threshold_pct: threshold, needed_pct: Math.round(needed * 10) / 10,
                    farthest_m: fn_round(p.ret_farthest_m), rtl_home_s: fn_round(p.ret_farthest_s),
                },
                assumptions: p.assumptions,
                msg: `${fn_label(p)}: battery_low fires at ${threshold}% but getting home ` +
                     `from the farthest point needs ~${Math.round(needed)}% ` +
                     `(~${fn_round(p.ret_farthest_m)} m at cruise ${p.af.cruise_mps} m/s) — ` +
                     'the handler may trip too late to make it back',
            });
        }
    },
});

/* ------------------------------------------------------------------ *
 *  END-004 — the estimates table                                       *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: END_TABLE_RULE,
    title: 'endurance estimates table per role/unit',
    level: 'op',
    needs: ['fleet'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const p of fn_rolePlans(op, ctx)) {
            if (!p.ok) {
                emit({
                    sev: 'info',
                    path: `missions.${p.role}`,
                    where: { role: p.role },
                    assumptions: p.assumptions,
                    msg: `${fn_label(p)}: ${p.note ?? 'not estimated'}`,
                });
                continue;
            }
            const margin = p.available_s > 0
                ? Math.round(((p.available_s - p.cost_nom_s) / p.available_s) * 100)
                : 0;
            emit({
                sev: 'info',
                path: `missions.${p.role}`,
                where: { role: p.role },
                data: {
                    unit: p.unit, cls: p.cls,
                    dist_m: fn_round(p.dist_m),
                    nominal_s: fn_round(p.cost_nom_s),
                    worst_s: fn_round(p.cost_worst_s),
                    available_s: fn_round(p.available_s),
                    margin_pct: margin,
                    airframe_source: AF_KIND_LABEL[p.af_kind],
                    nominal: p.nominalMissions, extra: p.extraMissions,
                },
                assumptions: p.assumptions,
                msg: `${fn_label(p)}: estimated dist ~${fn_round(p.dist_m)} m, ` +
                     `nominal ~${fn_round(p.cost_nom_s)} s, worst ~${fn_round(p.cost_worst_s)} s, ` +
                     `available ~${fn_round(p.available_s)} s, margin ~${margin}% ` +
                     `— airframe ${AF_KIND_LABEL[p.af_kind]}`,
            });
        }
    },
});

/* ------------------------------------------------------------------ *
 *  END-005 — the wind leaves a planned leg with no headway             *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: END_WIND_RULE,
    title: 'wind makes a planned leg unflyable',
    level: 'op',
    needs: ['fleet'],
    run(input, ctx, emit) {
        const op = input as Operation;
        const wind = ctx.wind;
        if (wind === undefined || !(wind.speed_mps > 0)) return;
        const wTxt = wind.from_deg !== undefined
            ? `${wind.speed_mps} m/s from ${Math.round(wind.from_deg)}°`
            : `${wind.speed_mps} m/s (no direction — full headwind assumed)`;
        for (const p of fn_rolePlans(op, ctx)) {
            if (!p.ok || !p.wind_blocked) continue;
            emit({
                sev: 'error',
                path: `missions.${p.role}`,
                where: { role: p.role },
                data: {
                    unit: p.unit, wind_mps: wind.speed_mps, wind_from_deg: wind.from_deg,
                    cruise_mps: p.af.cruise_mps,
                },
                assumptions: p.assumptions,
                msg: `${fn_label(p)}: wind ${wTxt} leaves a planned leg with no headway ` +
                     `(cruise ${p.af.cruise_mps} m/s) — the vehicle cannot make progress`,
            });
        }
    },
});
