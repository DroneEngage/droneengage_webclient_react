/**
 * TASK-P5-03 — sensor-lane rules (P5-S3): the 4B/SU static checks the
 * compiler warns about, raised at op level with mission names.
 *
 *   SEN-001  warning a role's flight actions and sensor do steps share
 *                    a namespace (flight overrides claims — the
 *                    compiler's warn re-raised).
 *   SEN-002  warning more than four sensor missions of one role can be
 *                    active at once (P5-02 liveness; lower-priority
 *                    same-claim missions and suspended missions are not
 *                    counted).
 *   SEN-003  warning a repeat mission whose gate timeout is shorter
 *                    than repeat_min_s (default 5) spins (re-arms
 *                    instantly).
 *   SEN-004  info    a sensor mission starts a capability with a
 *                    matching stop but has no such stop in on_exit
 *                    (sdr.scan without sdr.stop, visual_tracker/camera
 *                    without their stop) — a step-level stop is skipped
 *                    on pre-emption.
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import { fn_eventGraph, fn_eventLiveness, type EventGraph } from './eventGraph';
import { fn_missionIsSensor } from '../validate';
import { fn_registerRule } from './registry';
import type {
    Mission, Operation, Step,
} from '../types';

/* ------------------------------------------------------------------ *
 *  Rule ids                                                           *
 * ------------------------------------------------------------------ */

export const SEN_CONTEND_RULE = 'SEN-001';
export const SEN_ACTIVE_RULE = 'SEN-002';
export const SEN_REPEAT_RULE = 'SEN-003';
export const SEN_STOP_RULE = 'SEN-004';

/** schema default of Mission.repeat_min_s (seconds). */
const REPEAT_MIN_S_DEFAULT = 5;

/** action prefixes that hold a resource open until a matching stop. */
const STOP_PAIRS: Record<string, string> = {
    'sdr.scan': 'sdr.stop',
    'visual_tracker.start': 'visual_tracker.stop',
    'camera.record': 'camera.stop',
};

/* ------------------------------------------------------------------ *
 *  Helpers                                                            *
 * ------------------------------------------------------------------ */

/** authored namespaces of a mission's flight-side actions. */
function fn_missionActionNamespaces(p_m: Mission): Set<string> {
    const ns = new Set<string>();
    const add = (doId: unknown): void => {
        if (typeof doId === 'string' && /^[a-z]/.test(doId) && doId.includes('.')) {
            ns.add(doId.split('.')[0]);
        }
    };
    for (const s of p_m.steps ?? []) {
        if ('nav' in s) (s.actions ?? []).forEach((a) => add(a?.do));
        else if ('pattern' in s) {
            (s.actions ?? []).forEach((a) => add(a?.do));
            (s.lane_actions?.start ?? []).forEach((a) => add(a?.do));
            (s.lane_actions?.end ?? []).forEach((a) => add(a?.do));
        }
    }
    (p_m.each_point?.actions ?? []).forEach((a) => add(a?.do));
    return ns;
}

/** namespaces a sensor mission claims = first token of each do/on_exit. */
function fn_missionClaims(p_m: Mission): Set<string> {
    const ns = new Set<string>();
    (p_m.steps ?? []).forEach((s) => {
        if ('do' in s) ns.add(s.do.split('.')[0]);
    });
    (p_m.on_exit ?? []).forEach((x) => ns.add(x.do.split('.')[0]));
    return ns;
}

/** every do-id of a sensor mission (steps + on_exit). */
function fn_missionDoIds(p_m: Mission): string[] {
    const ids: string[] = [];
    (p_m.steps ?? []).forEach((s) => { if ('do' in s) ids.push(s.do); });
    (p_m.on_exit ?? []).forEach((x) => ids.push(x.do));
    return ids;
}

/**
 * Indices of a largest subset of missions no two of which share a claimed
 * namespace (exact branch-and-bound; a role carries a handful of sensor
 * missions). Ties keep the lexicographically first index set.
 */
function fn_maxCompatible(p_list: { ns: Set<string> }[]): number[] {
    const n = p_list.length;
    const clash = (i: number, j: number): boolean =>
        [...p_list[i].ns].some((x) => p_list[j].ns.has(x));
    let best: number[] = [];
    const pick: number[] = [];
    const walk = (i: number): void => {
        if (pick.length + (n - i) <= best.length) return;   // cannot beat best
        if (i === n) {
            best = pick.slice();
            return;
        }
        if (pick.every((j) => !clash(i, j))) {
            pick.push(i);
            walk(i + 1);
            pick.pop();
        }
        walk(i + 1);
    };
    walk(0);
    return best;
}

/** the graph node id of a (role, mission-id) pair — undefined when absent. */
function fn_missionNode(p_graph: EventGraph, p_role: string, p_mid: string): string | undefined {
    for (const [node, mi] of p_graph.missions) {
        if (mi.role === p_role && mi.id === p_mid) return node;
    }
    return undefined;
}

/* ------------------------------------------------------------------ *
 *  SEN-001 — flight/sensor namespace contention                        *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: SEN_CONTEND_RULE,
    title: 'flight and sensor missions claim the same namespace',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            const flightNs = new Map<string, string>();   // ns -> flight mission
            const sensor: [string, Mission][] = [];
            for (const [mid, m] of Object.entries(lib ?? {})) {
                if (fn_missionIsSensor(m as Mission)) {
                    sensor.push([mid, m as Mission]);
                } else {
                    for (const ns of fn_missionActionNamespaces(m as Mission)) {
                        if (!flightNs.has(ns)) flightNs.set(ns, mid);
                    }
                }
            }
            for (const [mid, m] of sensor) {
                for (const ns of fn_missionClaims(m)) {
                    const fm = flightNs.get(ns);
                    if (fm === undefined) continue;
                    emit({
                        sev: 'warning',
                        path: `missions.${role}.${mid}`,
                        where: { role, mission: mid },
                        related: [`missions.${role}.${fm}`],
                        data: { namespace: ns },
                        msg: `sensor mission '${mid}' claims '${ns}' while flight ` +
                             `mission '${fm}' uses ${ns}.* — the flight action wins ` +
                             'the claim at runtime',
                    });
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  SEN-002 — >4 sensor missions can be active for one role             *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: SEN_ACTIVE_RULE,
    title: 'more than four sensor missions can be active for a role',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const graph = fn_eventGraph(op);
        const live = fn_eventLiveness(graph);
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            const candidates = Object.entries(lib ?? {})
                .filter(([, m]) => fn_missionIsSensor(m as Mission))
                // can the activation trigger ever fire? a mission absent
                // from the fixed point never activates — it (and any
                // suspended lane) does not count
                .filter(([mid]) => {
                    const node = fn_missionNode(graph, role, mid);
                    return node !== undefined && live.missions.has(node);
                });
            if (candidates.length <= 4) continue;
            // same-claim pairs cannot both hold the lane (the higher
            // priority suspends the other) — the most missions that CAN
            // run together is the maximum set with no shared claim
            const claims = candidates.map(([mid, m]) => ({
                mid, ns: fn_missionClaims(m as Mission),
            }));
            const active = new Set(fn_maxCompatible(claims).map((i) => claims[i].mid));
            if (active.size <= 4) continue;
            emit({
                sev: 'warning', path: `missions.${role}`,
                where: { role },
                data: { missions: [...active].sort(), max: active.size },
                msg: `role '${role}' can have ${active.size} sensor missions ` +
                     `active at once (${[...active].sort().join(', ')}) — the ` +
                     'sensor lane multiplexes at most four',
            });
        }
    },
});

/* ------------------------------------------------------------------ *
 *  SEN-003 — repeat mission whose gate timeout < repeat_min_s spins    *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: SEN_REPEAT_RULE,
    title: 'repeat mission gate timeout shorter than repeat_min_s',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            for (const [mid, m] of Object.entries(lib ?? {})) {
                if (!fn_missionIsSensor(m as Mission)) continue;
                if (m.end !== 'repeat') continue;
                // the schema default applies when the author leaves it out
                const minS = typeof m.repeat_min_s === 'number' ? m.repeat_min_s : REPEAT_MIN_S_DEFAULT;
                (m.steps ?? []).forEach((s: Step, i: number) => {
                    if (!('gate' in s) || typeof s.timeout !== 'number') return;
                    if (s.timeout >= minS) return;
                    emit({
                        sev: 'warning',
                        path: `missions.${role}.${mid}.steps[${i}].timeout`,
                        where: { role, mission: mid, step: s.id },
                        data: { timeout_s: s.timeout, repeat_min_s: minS },
                        msg: `repeat mission '${mid}' gate '${s.id}' times out at ` +
                             `${s.timeout} s < repeat_min_s ${minS}` +
                             (typeof m.repeat_min_s === 'number' ? '' : ' (default)') + ' — ' +
                             'the loop re-arms before the minimum repeat period',
                    });
                });
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  SEN-004 — sensor mission opens a resource but never stops it        *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: SEN_STOP_RULE,
    title: 'sensor mission starts a capability without a stop on_exit',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            for (const [mid, m] of Object.entries(lib ?? {})) {
                if (!fn_missionIsSensor(m as Mission)) continue;
                const ids = fn_missionDoIds(m as Mission);
                // only on_exit runs when the pass is pre-empted or ends
                // early — a stop placed among the steps is skipped then
                const onExit = (m.on_exit ?? []).map((x) => x.do);
                for (const [start, stop] of Object.entries(STOP_PAIRS)) {
                    if (!ids.includes(start)) continue;
                    if (onExit.includes(stop)) continue;
                    const path = `missions.${role}.${mid}`;
                    emit({
                        sev: 'info', path,
                        where: { role, mission: mid },
                        data: { start, stop },
                        msg: `sensor mission '${mid}' runs '${start}' without '${stop}' ` +
                             `in on_exit — an on_exit stop keeps the resource ` +
                             'from leaking when the mission ends or is pre-empted',
                    });
                }
            }
        }
    },
});
