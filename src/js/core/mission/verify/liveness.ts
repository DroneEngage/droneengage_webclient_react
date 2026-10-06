/**
 * TASK-P5-02 — the liveness rules (P5-S2): does the plan deadlock, or
 * does part of it simply never run?
 *
 * Every rule works on the same artifacts from verify/eventGraph.ts:
 * fn_eventGraph(op, ctx) builds who-produces / who-waits / activates,
 * fn_eventLiveness(graph) computes the least fixed point of
 *   live = {op.start} ∪ external ∪ operator-marked
 * through producer dependencies, mission activation and step reach —
 * each live event carries a strength: 'internal' | 'external' |
 * 'operator'. An event absent from the fixed point can never occur.
 *
 *   LIV-001 (error)   a consumer waits for an event with NO producer
 *                     at all — typo, undeclared module event, removed
 *                     mission.
 *   LIV-002 (warning) only a manual GCS fire can produce the event —
 *                     info on a gate marked `operator: true` (a declared
 *                     operator checkpoint), and info when a plan producer
 *                     exists behind an operator action (manual mission,
 *                     approval).
 *   LIV-003 (error)   a deadlock cycle among consumed, non-live events
 *                     whose producers need each other — Tarjan SCC over
 *                     the producer-dependency graph, reported as a
 *                     '<waiter> waits <ev> <- <producer> after gate <g>
 *                     waits <ev> <- …' cycle path.
 *   LIV-004 (warning) a mission can never be activated (not op.start,
 *                     trigger never live, not a branch target);
 *                     'manual'-only missions -> info.
 *   LIV-005 (warning) steps behind a blocking gate whose condition can
 *                     never be satisfied are dead code.
 *   LIV-006 (warning) end.on / enter_on wait for events nothing in the
 *                     plan produces (only a GCS fire), or a {from: role,
 *                     n} term needs more producer vehicles than the role
 *                     can muster.
 *   LIV-007 (info)    a declared event is never consumed (target/serves
 *                     declarations and v1.<n> names are exempt).
 *
 * Pure module — findings through `emit` only, deterministic order.
 */

import {
    fn_eventGraph, fn_eventLiveness, fn_eventTermViable, fn_roleVehicles,
    type EventConsumer, type EventGraph, type EventLiveness, type EventProducer, type EventStrength,
    type EventTerm,
} from './eventGraph';
import { fn_registerRule } from './registry';
import type { Operation } from '../types';

export const LIV_NO_PRODUCER_RULE = 'LIV-001';
export const LIV_OPERATOR_ONLY_RULE = 'LIV-002';
export const LIV_DEADLOCK_RULE = 'LIV-003';
export const LIV_UNREACHABLE_MISSION_RULE = 'LIV-004';
export const LIV_DEAD_CODE_RULE = 'LIV-005';
export const LIV_IMPOSSIBLE_COND_RULE = 'LIV-006';
export const LIV_UNUSED_EVENT_RULE = 'LIV-007';

const RE_V1_EVENT = /^v1\.[0-9]+$/;

/** strengths the plan itself can reach without a human. */
const AUTO_LIVE: ReadonlySet<EventStrength> = new Set(['internal', 'external']);

const fn_where = (c: EventConsumer): { role?: string; mission?: string; step?: string } => ({
    role: c.role, mission: c.mission, step: c.step,
});

function fn_build(op: Operation, ctx: Parameters<typeof fn_eventGraph>[1]): {
    g: EventGraph;
    l: EventLiveness;
} {
    const g = fn_eventGraph(op, ctx);
    return { g, l: fn_eventLiveness(g) };
}

/**
 * A producer the PLAN reaches for an operator-strength event: an emit
 * whose step is reachable (behind a manual mission / approval) or an
 * operator-based system producer (approval grant). undefined = only a
 * GCS fire (1086) can produce it.
 */
function fn_planProducer(g: EventGraph, l: EventLiveness, name: string): EventProducer | undefined {
    return (g.producers.get(name) ?? []).find((p) =>
        (p.kind === 'emit' && p.mission !== undefined
            && l.reach.get(p.mission)?.[p.stepIndex as number] !== undefined)
        || (p.kind === 'system' && p.base === 'operator'));
}

/* ------------------------------------------------------------------ *
 *  LIV-001 — waits for an event with no producer at all                *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: LIV_NO_PRODUCER_RULE,
    title: 'waits for an event nothing can produce',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const { g } = fn_build(op, ctx);
        for (const [name, list] of g.consumers) {
            if ((g.producers.get(name) ?? []).length > 0) continue;
            for (const c of list) {
                emit({
                    sev: 'error',
                    path: c.path,
                    where: fn_where(c),
                    msg: `'${name}' is waited on (${c.label}) but nothing can produce it — ` +
                         'typo, undeclared module event or removed mission',
                });
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  LIV-002 — only a manual GCS fire can produce the event              *
 * ------------------------------------------------------------------ */

const LIV002_KIND_MSG: Record<EventConsumer['kind'], string> = {
    gate: 'the gate waits for the operator',
    branch: 'the branch waits for the operator',
    trigger: 'only a manual fire activates the mission',
    enter_on: 'the phase enters only on a manual fire',
    end: 'the op ends only on a manual fire',
    serve: 'the serve marker fires only on a manual fire',
};

fn_registerRule({
    id: LIV_OPERATOR_ONLY_RULE,
    title: 'event is live only through a manual GCS fire',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const { g, l } = fn_build(op, ctx);
        for (const [name, list] of g.consumers) {
            if (l.events.get(name) !== 'operator') continue;
            // a plan producer that is reachable (at operator strength) means
            // the plan DOES produce it — after an operator action upstream
            // (a manual mission, an approval) — not only a GCS fire (spec:
            // LIV-002 is "the only producers are operator")
            const upstream = fn_planProducer(g, l, name);
            for (const c of list) {
                // an end/enter_on only a GCS fire can satisfy is LIV-006's
                if (upstream === undefined && (c.kind === 'end' || c.kind === 'enter_on')) continue;
                if (upstream !== undefined) {
                    emit({
                        sev: 'info',
                        path: c.path,
                        where: fn_where(c),
                        data: { strength: 'operator', producer: upstream.label },
                        msg: `'${name}' is produced by ${upstream.label} only after an operator ` +
                             'action upstream (a manual mission or an approval) — ' +
                             'the plan cannot reach it on its own',
                    });
                    continue;
                }
                emit({
                    sev: c.operatorGate === true ? 'info' : 'warning',
                    path: c.path,
                    where: fn_where(c),
                    data: { strength: 'operator' },
                    msg: `'${name}' can only be produced by a manual GCS fire (1086) — ` +
                         LIV002_KIND_MSG[c.kind],
                });
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  LIV-003 — producer-dependency deadlock cycles (Tarjan SCC)          *
 * ------------------------------------------------------------------ */

/** One edge of the restricted dependency graph: `from`'s emit producer needs `to`. */
interface DepEdge {
    from: string;
    to: string;
    /** producing step label — 'scout.lead@e5'. */
    emitLabel: string;
    /** short waiter label — 'gate g1' / 'trigger' / 'branch b2'. */
    shortWaiter: string;
    /** full waiter label — 'scout.lead@g1' / 'scout.lead.trigger'. */
    fullWaiter: string;
    /** doc path of the waiter. */
    path: string;
    role?: string;
    mission?: string;
    step?: string;
}

/** Tarjan SCC — iterative; nodes/adjacency arrive sorted, output order is deterministic. */
function fn_stronglyConnected(nodes: string[], adj: Map<string, DepEdge[]>): string[][] {
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const sccs: string[][] = [];
    let counter = 0;
    for (const root of nodes) {
        if (index.has(root)) continue;
        const work: [string, number][] = [[root, 0]];
        while (work.length > 0) {
            const top = work[work.length - 1];
            const v = top[0];
            if (top[1] === 0) {
                index.set(v, counter);
                low.set(v, counter);
                ++counter;
                stack.push(v);
                onStack.add(v);
            }
            const outs = adj.get(v) ?? [];
            if (top[1] < outs.length) {
                const w = outs[top[1]].to;
                work[work.length - 1] = [v, top[1] + 1];
                if (!index.has(w)) {
                    work.push([w, 0]);
                } else if (onStack.has(w)) {
                    low.set(v, Math.min(low.get(v) as number, index.get(w) as number));
                }
            } else {
                work.pop();
                if (work.length > 0) {
                    const p = work[work.length - 1][0];
                    low.set(p, Math.min(low.get(p) as number, low.get(v) as number));
                }
                if (low.get(v) === index.get(v)) {
                    const scc: string[] = [];
                    let w = '';
                    do {
                        w = stack.pop() as string;
                        onStack.delete(w);
                        scc.push(w);
                    } while (w !== v);
                    sccs.push(scc);
                }
            }
        }
    }
    return sccs;
}

/**
 * One simple cycle inside an SCC — a closed edge path through `start`
 * (deterministic: DFS in adjacency order, restricted to the SCC).
 */
function fn_cycleEdges(scc: Set<string>, adj: Map<string, DepEdge[]>, start: string): DepEdge[] {
    const visited = new Set<string>([start]);
    const dfs = (v: string, path: DepEdge[]): DepEdge[] | undefined => {
        for (const e of adj.get(v) ?? []) {
            if (!scc.has(e.to)) continue;
            if (e.to === start) return [...path, e];
            if (visited.has(e.to)) continue;
            visited.add(e.to);
            const r = dfs(e.to, [...path, e]);
            if (r !== undefined) return r;
        }
        return undefined;
    };
    return dfs(start, []) ?? [];
}

/** 'searcher.stage@g2 waits staging.go <- scout.lead@e5 after gate g1 waits …'. */
function fn_renderCycle(cycle: DepEdge[]): string {
    const last = cycle[cycle.length - 1];
    const parts = [`${last.fullWaiter} waits ${cycle[0].from}`];
    for (const e of cycle) {
        parts.push(`<- ${e.emitLabel} after ${e.shortWaiter} waits ${e.to}`);
    }
    return parts.join(' ');
}

fn_registerRule({
    id: LIV_DEADLOCK_RULE,
    title: 'deadlock cycle between producer dependencies',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const { g, l } = fn_build(op, ctx);

        // consumed but not auto-live — these events can only appear if a
        // human intervenes, so producer dependencies among them are what
        // can deadlock the plan.
        const restricted = new Set<string>();
        for (const [name, list] of g.consumers) {
            if (list.length === 0) continue;
            const s = l.events.get(name);
            if (s === undefined || !AUTO_LIVE.has(s)) restricted.add(name);
        }

        const autoTerm = (t: EventTerm): boolean => {
            const st = l.events.get(t.event);
            return st !== undefined && AUTO_LIVE.has(st) && fn_eventTermViable(g, l, t);
        };
        const adj = new Map<string, DepEdge[]>();
        const pushEdge = (e: DepEdge): void => {
            const list = adj.get(e.from) ?? [];
            list.push(e);
            adj.set(e.from, list);
        };
        for (const name of [...restricted].sort()) {
            for (const p of g.producers.get(name) ?? []) {
                if (p.kind !== 'emit' || p.mission === undefined) continue;
                // what the emit step's own blocking gates need — a clause
                // with an auto-live viable term (an any_of alternative) is
                // released without a human and never blocks
                for (const clause of p.clauses) {
                    if (clause.some((t) => autoTerm(t))) continue;
                    for (const t of clause) {
                        if (!restricted.has(t.event)) continue;
                        const c = t.consumer;
                        pushEdge({
                            from: name, to: t.event, emitLabel: p.label,
                            shortWaiter: c !== undefined && c.step !== undefined
                                ? `gate ${c.step}` : 'gate',
                            fullWaiter: c?.label ?? p.label,
                            path: c?.path ?? '',
                            role: c?.role, mission: c?.mission, step: c?.step,
                        });
                    }
                }
                // what the producing mission needs to be activated — only
                // when no event-free path (op.start / manual / reachable
                // else-branch) can activate it
                const mi = g.missions.get(p.mission);
                if (mi === undefined) continue;
                const act = l.missions.get(p.mission);
                const eventFree = (act !== undefined && AUTO_LIVE.has(act)) || mi.activation.some((ap) => {
                    if (ap.kind === 'trigger') return ap.event === undefined;
                    if (ap.kind === 'else') {
                        const r = l.reach.get(ap.fromMission as string);
                        return r !== undefined && r[ap.stepIndex as number] !== undefined;
                    }
                    return false;
                });
                if (eventFree) continue;
                for (const ap of mi.activation) {
                    if (ap.event === undefined || !restricted.has(ap.event)) continue;
                    const src = ap.fromMission !== undefined ? g.missions.get(ap.fromMission) : undefined;
                    let path = `${mi.path}.trigger`;
                    if (ap.kind === 'then') {
                        const r = l.reach.get(ap.fromMission as string);
                        // a branch that cannot be reached blocks the path
                        // inside the branch mission, not here — skip it
                        if (r === undefined || r[ap.stepIndex as number] === undefined) continue;
                        path = src?.steps[ap.stepIndex as number]?.path ?? '';
                    }
                    pushEdge({
                        from: name, to: ap.event, emitLabel: p.label,
                        shortWaiter: ap.kind === 'trigger' ? 'trigger' : (ap.stepId !== undefined ? `branch ${ap.stepId}` : 'branch'),
                        fullWaiter: ap.kind === 'trigger'
                            ? `${mi.role}.${mi.id}.trigger`
                            : `${src !== undefined ? `${src.role}.${src.id}` : `${mi.role}.${mi.id}`}@${ap.stepId ?? ''}`,
                        path,
                        role: ap.kind === 'trigger' ? mi.role : src?.role,
                        mission: ap.kind === 'trigger' ? mi.id : src?.id,
                        step: ap.kind === 'trigger' ? undefined : ap.stepId,
                    });
                }
            }
        }

        const sccs = fn_stronglyConnected([...restricted].sort(), adj);
        const cycles = sccs
            .filter((scc) => scc.length > 1
                || (adj.get(scc[0]) ?? []).some((e) => e.to === scc[0]))
            .sort((a, b) => {
                const amin = [...a].sort()[0];
                const bmin = [...b].sort()[0];
                return amin < bmin ? -1 : amin > bmin ? 1 : 0;
            });
        for (const scc of cycles) {
            const inScc = new Set(scc);
            const start = [...scc].sort()[0];
            const cycle = fn_cycleEdges(inScc, adj, start);
            if (cycle.length === 0) continue;
            const closing = cycle[cycle.length - 1];
            emit({
                sev: 'error',
                path: closing.path,
                where: { role: closing.role, mission: closing.mission, step: closing.step },
                data: { events: cycle.map((e) => e.from) },
                related: cycle.map((e) => e.path).filter((p) => p !== ''),
                msg: `deadlock — ${fn_renderCycle(cycle)} — ` +
                     "each side waits for an event the other only produces after its own wait releases; " +
                     "add an independent producer or a 'continue' timeout",
            });
        }
    },
});

/* ------------------------------------------------------------------ *
 *  LIV-004 — a mission that can never be activated                     *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: LIV_UNREACHABLE_MISSION_RULE,
    title: 'mission can never be activated',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const { g, l } = fn_build(op, ctx);
        for (const [mNode, mi] of g.missions) {
            const act = l.missions.get(mNode);
            const branchPath = mi.activation.some((ap) => ap.kind === 'then' || ap.kind === 'else');
            if (act === undefined) {
                emit({
                    sev: 'warning',
                    path: `${mi.path}.trigger`,
                    where: { role: mi.role, mission: mi.id },
                    data: { trigger: mi.trigger },
                    msg: `mission '${mi.role}.${mi.id}' can never be activated — ` +
                         `trigger '${mi.trigger}' never fires` +
                         (branchPath ? ' and no branch reaches it' : ''),
                });
            } else if (mi.trigger === 'manual' && !branchPath) {
                emit({
                    sev: 'info',
                    path: `${mi.path}.trigger`,
                    where: { role: mi.role, mission: mi.id },
                    data: { trigger: mi.trigger },
                    msg: `mission '${mi.role}.${mi.id}' can only be activated manually — ` +
                         'no trigger event or branch targets it',
                });
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  LIV-005 — dead code behind an unsatisfiable blocking gate           *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: LIV_DEAD_CODE_RULE,
    title: 'steps behind an unsatisfiable blocking gate are dead code',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const { g, l } = fn_build(op, ctx);
        for (const [mNode, mi] of g.missions) {
            const reach = l.reach.get(mNode) ?? [];
            for (const si of mi.steps) {
                if (si.kind !== 'gate' || !si.blocking) continue;
                // an unreachable gate's dead steps belong to the earlier
                // blocking gate's finding — report the first dead end only
                if (reach[si.index] === undefined) continue;
                const satisfiable = si.clauses.every((clause) =>
                    clause.some((t) => fn_eventTermViable(g, l, t)));
                if (satisfiable) continue;
                const dead = mi.steps.length - si.index - 1;
                if (dead === 0) continue;
                emit({
                    sev: 'warning',
                    path: si.path,
                    where: { role: mi.role, mission: mi.id, step: si.id },
                    data: { deadSteps: dead },
                    msg: `${dead} step(s) after gate '${si.id}' are unreachable — ` +
                         'its condition can never be satisfied',
                });
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  LIV-006 — impossible end/enter_on and from:n conditions             *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: LIV_IMPOSSIBLE_COND_RULE,
    title: 'end/phase/role-count condition can never be satisfied',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const { g, l } = fn_build(op, ctx);
        for (const [name, list] of g.consumers) {
            const hasProducer = (g.producers.get(name) ?? []).length > 0;
            const live = l.events.get(name);
            // every declared event is GCS-fireable, so "never live" alone
            // almost never happens — the plan-level question is whether
            // anything in the PLAN produces it (LIV-001 owns "no producer")
            const planless = live === undefined
                || (live === 'operator' && fn_planProducer(g, l, name) === undefined);
            for (const c of list) {
                if ((c.kind === 'enter_on' || c.kind === 'end') && hasProducer && planless) {
                    emit({
                        sev: 'warning',
                        path: c.path,
                        where: fn_where(c),
                        data: { event: name, gcs_fire_only: live !== undefined },
                        msg: `'${c.label}' waits for '${name}', which nothing in the plan produces — ` +
                             (c.kind === 'end'
                                 ? 'the operation ends only on a manual GCS fire (1086)'
                                 : 'the phase is entered only on a manual GCS fire (1086)'),
                    });
                }
                if (c.kind === 'gate' && c.from !== undefined) {
                    const need = c.n === 'all' ? 1 : (c.n ?? 1);
                    const have = fn_roleVehicles(g, l, name, c.from);
                    if (have < need) {
                        emit({
                            sev: 'warning',
                            path: c.path,
                            where: fn_where(c),
                            data: { event: name, from: c.from, required: c.n ?? 'all', available: have },
                            msg: `gate term waits for '${name}' from ` +
                                 `${c.n === 'all' ? 'all' : c.n ?? 1} vehicle(s) of role '${c.from}' — ` +
                                 `only ${have} can produce it ` +
                                 `(${g.roleBound.has(c.from) ? 'bound units' : 'the role\'s minimum count'})` +
                                 (live === undefined ? ' (the event itself never fires)' : ''),
                        });
                    }
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  LIV-007 — declared but never consumed                               *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: LIV_UNUSED_EVENT_RULE,
    title: 'declared event is never consumed',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const { g } = fn_build(op, ctx);
        for (const [name, decl] of Object.entries(op.events ?? {})) {
            if ((g.consumers.get(name) ?? []).length > 0) continue;
            // consumed by machinery, not by a wait: world-model targets,
            // serve-marking, and v1.<n> names only fill the GCS event log
            if (decl?.target !== undefined || decl?.serves !== undefined) continue;
            if (RE_V1_EVENT.test(name)) continue;
            emit({
                sev: 'info',
                path: `events.${name}`,
                data: { event: name },
                msg: `event '${name}' is declared but never waited on — ` +
                     'it only fills the GCS event log; drop it or wire it',
            });
        }
    },
});
