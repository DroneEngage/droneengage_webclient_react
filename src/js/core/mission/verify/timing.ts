/**
 * TASK-P5-05 — the timing rules (P5-S5): can the plan's waits and
 * dead-reckoned times actually be met?
 *
 * Every check uses fn_estimateMission's three clocks (ESTIMATES.md):
 * nominal arrival, earliest possible arrival (legs at max_mps, dwells
 * skipped) and the gate.hold row's own `leg_m`/`leg_speed` (P4A-02).
 * Absolute times exist only for missions triggered by `op.start` — a
 * triggered mission's activation time is unknown, so those missions are
 * skipped (relative estimates only, per spec).
 *
 *   TIM-001  warning  a barrier term {event, from: R} on role Q: R's
 *                     FIRST nominal emit minus Q's nominal gate arrival
 *                     exceeds the gate timeout (all_of: per term; any_of:
 *                     only when even the earliest known term is late) —
 *                     "barrier may time out (≈ X s late)"
 *   TIM-002  error/   time_at|arrive_at after_start_s earlier than the
 *              warning  earliest possible gate arrival (max_mps) — the
 *                     gate can never hold; warning when earlier than
 *                     the nominal arrival
 *   TIM-003  error    arrive_at: leg_m / (T − nominal gate arrival)
 *                     exceeds the airframe's max_mps
 *   TIM-004  warning  time_at whose gate timeout < T − nominal arrival —
 *                     the backstop fires before the condition can
 *
 * `at_ms` gates are skipped: absolute fleet time needs the run's wall
 * clock (ctx.now is the check time, not the run start) — documented in
 * ESTIMATES.md. Sensor missions are out of scope: they do not fly.
 *
 * Pure module — no DOM, no network, no clock; findings through `emit`.
 */

import { fn_registerRule } from './registry';
import {
    fn_airframeFor, fn_estimateMission, fn_rolePackage, fn_roleVehicle,
    type MissionEstimate,
} from './estimate';
import { fn_missionIsSensor } from '../validate';
import type {
    CondTerm, GateStep, Mission, Operation, Package, VehicleClass,
} from '../types';
import type { Airframe, VerifyCtx } from './types';

export const TIM_BARRIER_RULE = 'TIM-001';
export const TIM_NEVER_HOLD_RULE = 'TIM-002';
export const TIM_ARRIVE_SPEED_RULE = 'TIM-003';
export const TIM_BACKSTOP_RULE = 'TIM-004';

/** one role's compiled estimates — the shared work of every TIM rule. */
interface RoleTiming {
    role: string;
    cls: VehicleClass;
    af: Airframe;
    pkg: Package | null;
    /** mission id -> its estimate (flight missions only). */
    est: Map<string, MissionEstimate>;
}

/** normalized trigger name — 'op.start' | 'manual' | event name. */
function fn_triggerName(p_m: Mission): string {
    const t = p_m.trigger;
    return typeof t === 'string' ? t : (t !== null && typeof t === 'object' ? t.event : '');
}

/** flight missions triggered by op.start (absolute times known), in doc order. */
function fn_startMissions(p_op: Operation, p_role: string): [string, Mission][] {
    const out: [string, Mission][] = [];
    for (const [mid, m] of Object.entries(p_op.missions?.[p_role] ?? {})) {
        if (m.gen !== undefined || fn_missionIsSensor(m)) continue;
        if (fn_triggerName(m) !== 'op.start') continue;
        out.push([mid, m]);
    }
    return out;
}

/**
 * Per role: its compiled package + per-mission estimates (only for
 * op.start-triggered flight missions — the only ones with absolute
 * times). Roles with no flight missions / a failed compile get an empty
 * map; the rules then have nothing to check.
 */
function fn_roleTimings(p_op: Operation, p_ctx: VerifyCtx): RoleTiming[] {
    const out: RoleTiming[] = [];
    for (const role of Object.keys(p_op.missions ?? {})) {
        const cls = fn_roleVehicle(p_op, role, p_ctx);
        if (cls === 'static') continue;
        const unit = p_ctx.binding?.[role]?.[0];
        const { af } = fn_airframeFor(p_op, role, unit, cls, p_ctx);
        const pkg = fn_rolePackage(p_op, role, cls);
        const est = new Map<string, MissionEstimate>();
        if (pkg !== null) {
            const home = unit !== undefined ? p_ctx.fleet?.[unit]?.home : undefined;
            for (const [mid] of fn_startMissions(p_op, role)) {
                const e = fn_estimateMission(pkg, mid, af, { home });
                if (e !== null) est.set(mid, e);
            }
        }
        out.push({ role, cls, af, pkg, est });
    }
    return out;
}

/** gate steps of a mission, with their authored index (path) — skips non-gate steps. */
function fn_gates(p_m: Mission): { step: GateStep; index: number }[] {
    const out: { step: GateStep; index: number }[] = [];
    (p_m.steps ?? []).forEach((s, i) => {
        if ((s as GateStep).gate !== undefined) out.push({ step: s as GateStep, index: i });
    });
    return out;
}

/** the {event, from, n} terms of a gate's all_of/any_of (simple {event} has no role bound). */
function fn_fromTerms(p_g: GateStep): { term: { event: string; from: string; n?: number | 'all' }; path: string }[] {
    const out: { term: { event: string; from: string; n?: number | 'all' }; path: string }[] = [];
    const collect = (list: CondTerm[] | undefined, key: string): void => {
        (list ?? []).forEach((t, j) => {
            if (typeof t !== 'string' && t.from !== undefined) {
                out.push({ term: { event: t.event, from: t.from, n: t.n }, path: `gate.${key}[${j}]` });
            }
        });
    };
    collect(p_g.gate.all_of, 'all_of');
    collect(p_g.gate.any_of, 'any_of');
    return out;
}

const fn_round = (v: number): number => Math.round(v);

const ASSUME_TIMING = [
    'times are estimates — legs at the in-force set speed, holds released at once (nominal)',
    'only op.start missions have absolute times; triggered missions are skipped',
];

/* ------------------------------------------------------------------ *
 *  TIM-001 — a barrier that can out-wait its own timeout               *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: TIM_BARRIER_RULE,
    title: 'barrier may release after its own timeout',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const timings = fn_roleTimings(op, ctx);
        const byRole = new Map<string, RoleTiming>(timings.map((t) => [t.role, t]));
        /**
         * When a {event, from: R} term holds: the producing role's FIRST
         * nominal emit of the event (every vehicle of R flies the same
         * plan, so n vehicles emit together). undefined = not knowable
         * (no op.start producer — a triggered mission has no absolute time).
         */
        const fn_termTime = (event: string, from: string): number | undefined => {
            const prod = byRole.get(from);
            if (prod === undefined) return undefined;
            let first: number | undefined;
            for (const [pmid, pm] of fn_startMissions(op, from)) {
                const pest = prod.est.get(pmid);
                if (pest === undefined) continue;
                for (const ps of pm.steps ?? []) {
                    if (!('emit' in ps) || ps.emit !== event) continue;
                    const pt = pest.steps[ps.id]?.t_nom_s;
                    if (pt !== undefined && (first === undefined || pt < first)) first = pt;
                }
            }
            return first;
        };
        for (const t of timings) {
            for (const [mid, m] of fn_startMissions(op, t.role)) {
                const est = t.est.get(mid);
                if (est === undefined) continue;
                for (const { step, index } of fn_gates(m)) {
                    const arr = est.steps[step.id]?.t_nom_s;
                    if (arr === undefined) continue;
                    const report = (term: { event: string; from: string }, path: string, at: number,
                        alt: number): void => {
                        const late = at - arr - step.timeout;
                        emit({
                            sev: 'warning',
                            path: `missions.${t.role}.${mid}.steps[${index}].timeout`,
                            where: { role: t.role, mission: mid, step: step.id },
                            related: [`missions.${t.role}.${mid}.steps[${index}].${path}`],
                            data: {
                                event: term.event, from: term.from,
                                producer_arrival_s: fn_round(at),
                                gate_arrival_s: fn_round(arr),
                                timeout_s: step.timeout, late_s: fn_round(late),
                                ...(alt > 1 ? { any_of_terms: alt } : {}),
                            },
                            assumptions: ASSUME_TIMING,
                            msg: `barrier '${step.id}' on ${t.role}.${mid} waits for '${term.event}' ` +
                                 `from '${term.from}'${alt > 1 ? ` (earliest of ${alt} any_of terms)` : ''}: ` +
                                 `first producer emit ~${fn_round(at)} s vs gate arrival ~${fn_round(arr)} s — ` +
                                 `may time out (≈ ${fn_round(late)} s late vs timeout ${step.timeout} s)`,
                        });
                    };
                    // all_of: every term must hold — each late term is a finding
                    for (const { term, path } of fn_fromTerms(step).filter((x) => x.path.startsWith('gate.all_of'))) {
                        const at = fn_termTime(term.event, term.from);
                        if (at !== undefined && at - arr - step.timeout > 0) report(term, path, at, 1);
                    }
                    // any_of: the earliest term releases — late only when EVERY
                    // term's time is known and even the earliest is late
                    const anyOf = step.gate.any_of ?? [];
                    if (anyOf.length > 0) {
                        let best: { term: { event: string; from: string }; path: string; at: number } | null = null;
                        let known = true;
                        anyOf.forEach((x, j) => {
                            if (typeof x === 'string' || x.from === undefined) {
                                known = false;
                                return;
                            }
                            const at = fn_termTime(x.event, x.from);
                            if (at === undefined) {
                                known = false;
                                return;
                            }
                            if (best === null || at < best.at) {
                                best = { term: { event: x.event, from: x.from }, path: `gate.any_of[${j}]`, at };
                            }
                        });
                        const b = best as { term: { event: string; from: string }; path: string; at: number } | null;
                        if (known && b !== null && b.at - arr - step.timeout > 0) {
                            report(b.term, b.path, b.at, anyOf.length);
                        }
                    }
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  TIM-002 — a time gate set before anyone can reach it                *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: TIM_NEVER_HOLD_RULE,
    title: 'time_at/arrive_at earlier than the earliest possible arrival',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const t of fn_roleTimings(op, ctx)) {
            for (const [mid, m] of fn_startMissions(op, t.role)) {
                const est = t.est.get(mid);
                if (est === undefined) continue;
                for (const { step, index } of fn_gates(m)) {
                    const after = step.gate.time_at?.after_start_s
                        ?? step.gate.arrive_at?.after_start_s;
                    if (after === undefined) continue;
                    const arr = est.steps[step.id];
                    if (arr === undefined) continue;
                    const kind = step.gate.time_at !== undefined ? 'time_at' : 'arrive_at';
                    if (after < arr.t_min_s) {
                        emit({
                            sev: 'error',
                            path: `missions.${t.role}.${mid}.steps[${index}].gate.${kind}`,
                            where: { role: t.role, mission: mid, step: step.id },
                            data: {
                                after_start_s: after,
                                earliest_arrival_s: fn_round(arr.t_min_s),
                                max_mps: t.af.max_mps,
                            },
                            assumptions: ASSUME_TIMING,
                            msg: `${kind} after_start_s ${after} is before the earliest possible ` +
                                 `arrival at gate '${step.id}' (~${fn_round(arr.t_min_s)} s ` +
                                 `at ${t.af.max_mps} m/s) — it can never hold`,
                        });
                    } else if (after < arr.t_nom_s) {
                        emit({
                            sev: 'warning',
                            path: `missions.${t.role}.${mid}.steps[${index}].gate.${kind}`,
                            where: { role: t.role, mission: mid, step: step.id },
                            data: {
                                after_start_s: after,
                                nominal_arrival_s: fn_round(arr.t_nom_s),
                            },
                            assumptions: ASSUME_TIMING,
                            msg: `${kind} after_start_s ${after} is before the nominal arrival at ` +
                                 `gate '${step.id}' (~${fn_round(arr.t_nom_s)} s) — it likely never holds`,
                        });
                    }
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  TIM-003 — an arrive_at the airframe cannot fly fast enough          *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: TIM_ARRIVE_SPEED_RULE,
    title: 'arrive_at leg needs more than max_mps',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const t of fn_roleTimings(op, ctx)) {
            if (t.pkg === null) continue;
            for (const [mid, m] of fn_startMissions(op, t.role)) {
                const est = t.est.get(mid);
                if (est === undefined) continue;
                for (const { step, index } of fn_gates(m)) {
                    const T = step.gate.arrive_at?.after_start_s;
                    if (T === undefined) continue;
                    const row = t.pkg.manifest.find(
                        (r) => r.mission === mid && r.step === step.id && r.kind === 'gate.hold');
                    if (row?.leg_m === undefined) continue;
                    const arr = est.steps[step.id];
                    if (arr === undefined) continue;
                    const rem = T - arr.t_nom_s;
                    const req = rem > 0 ? (row.leg_m as number) / rem : Number.POSITIVE_INFINITY;
                    if (req <= t.af.max_mps) continue;
                    emit({
                        sev: 'error',
                        path: `missions.${t.role}.${mid}.steps[${index}].gate.arrive_at`,
                        where: { role: t.role, mission: mid, step: step.id },
                        data: {
                            after_start_s: T, leg_m: fn_round(row.leg_m as number),
                            gate_arrival_s: fn_round(arr.t_nom_s),
                            required_mps: Math.round(req * 10) / 10, max_mps: t.af.max_mps,
                        },
                        assumptions: ASSUME_TIMING,
                        msg: `arrive_at T=${T} s on gate '${step.id}': ` +
                             `~${fn_round(row.leg_m as number)} m left with ` +
                             `~${fn_round(Math.max(0, rem))} s after nominal gate arrival — ` +
                             `needs ~${Math.round(req * 10) / 10} m/s > max ${t.af.max_mps} m/s`,
                    });
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  TIM-004 — the backstop fires before the time condition              *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: TIM_BACKSTOP_RULE,
    title: 'time_at gate whose timeout fires before the condition can',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const t of fn_roleTimings(op, ctx)) {
            for (const [mid, m] of fn_startMissions(op, t.role)) {
                const est = t.est.get(mid);
                if (est === undefined) continue;
                for (const { step, index } of fn_gates(m)) {
                    const T = step.gate.time_at?.after_start_s;
                    if (T === undefined) continue;
                    const arr = est.steps[step.id];
                    if (arr === undefined) continue;
                    const wait = T - arr.t_nom_s;
                    if (step.timeout >= wait) continue;
                    emit({
                        sev: 'warning',
                        path: `missions.${t.role}.${mid}.steps[${index}].timeout`,
                        where: { role: t.role, mission: mid, step: step.id },
                        data: {
                            after_start_s: T, timeout_s: step.timeout,
                            nominal_arrival_s: fn_round(arr.t_nom_s),
                            wait_s: fn_round(wait),
                        },
                        assumptions: ASSUME_TIMING,
                        msg: `gate '${step.id}' releases at T=${T} s but its timeout ` +
                             `${step.timeout} s < the ~${fn_round(wait)} s nominal wait — ` +
                             'the backstop fires first',
                    });
                }
            }
        }
    },
});
