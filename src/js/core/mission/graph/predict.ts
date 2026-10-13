/**
 * TASK-CS-02 — predict: the PREDICTED fleet timeline (de.predict/1).
 *
 * fn_predictTimeline(op, packagesByRole, opGraph, ctx, assumptions?)
 * schedules the operation on fn_estimateMission's clocks (ESTIMATES.md —
 * same model and words as TIM-001): nominal arrival times per mission
 * step, a worst band on the same gates, and the event-driven
 * propagation across roles that turns the OpGraph into "who fires
 * what, when":
 *
 *   - an op.start mission activates at t = 0;
 *   - an event-triggered mission activates at its producer's emit time
 *     (+ the approval delay when the mission needs operator approval);
 *   - a gate releases at max(its nominal arrival, the producer's emit
 *     time) — all_of takes the max over its terms, any_of the min;
 *     timeout caps the hold and a non-'continue' on_timeout truncates
 *     the mission there;
 *   - a preempt edge ends the lower-priority mission's span when the
 *     higher-priority one activates;
 *   - the op ends at the first end-rule event time.
 *
 * Events no emit produces (sys.*, module adverts, GCS fire, operator
 * approvals) cannot be predicted — each gets an ASSUMPTION fired at the
 * earliest moment a consumer is waiting (a trigger/phase/end dock waits
 * from t = 0, a gate/branch dock from its step arrival; approvals get
 * the 10 s default). 'sys.phase_entered' is derived from the phase
 * entries and 'sys.op_end' from the end rule rather than assumed.
 * Overrides ride in through `assumptions` = { event -> t_s | {delay_s} }.
 *
 * Sensor and template missions never fly — no FC items, no estimate;
 * their lane spans run from activation to op end. Emits and gates
 * inside them are not step-timed (the gate's wait-start still counts
 * as "the earliest moment a consumer is waiting" = activation).
 *
 * Pure module — no DOM, no network, no clock; the input is never
 * mutated and the same input yields canonical-JSON-equal output.
 */

import { fn_canonicalJson } from '../canonicalJson';
import { fn_missionIsSensor } from '../validate';
import type { Operation, Package, VehicleClass } from '../types';
import type { VerifyCtx } from '../verify/types';
import {
    fn_airframeFor, fn_estimateMission, fn_rolePackage, fn_roleVehicle,
    type MissionEstimate,
} from '../verify/estimate';
import {
    OPGRAPH_OP_NODE, type OpGraph, type OpNode,
} from './opGraph';

/* ------------------------------------------------------------------ *
 *  de.predict/1 — the shape                                           *
 * ------------------------------------------------------------------ */

export const PREDICT_SCHEMA = 'de.predict/1';
/** predictor version — bump when the span/mark vocabulary changes. */
export const PREDICT_GEN = 1;

/** the default operator-approval wait (s) — CS review 2026-10-13. */
export const PREDICT_APPROVAL_S = 10;

/** dual clock — nominal and worst (the estimate's t_nom_s / t_worst_s). */
interface Times {
    nom: number;
    worst: number;
}

export type PredictSpanKind =
    | 'mission' | 'nav' | 'gate-hold' | 'dwell' | 'action' | 'branch';

export interface PredictSpan {
    role: string;
    mission?: string;
    /** step id (nav groups: the group's first step id). */
    step?: string;
    /** the OpGraph node this span draws from. */
    node: string;
    kind: PredictSpanKind;
    /** nominal window [t0_s, t1_s] — t1 null = open-ended. */
    t0_s: number;
    t1_s: number | null;
    /** the worst-clock window when the span flies. */
    w0_s?: number;
    w1_s?: number | null;
    /** set when a higher-priority mission cut this span short. */
    preempted_by?: string;
}

export interface PredictMark {
    /** emit node id the mark keys on. */
    node: string;
    event: string;
    role: string;
    mission: string;
    t_s: number;
    w_s?: number;
}

export interface PredictAssumption {
    /** the event name, or 'manual:<mission node id>' for a manual start. */
    key: string;
    event?: string;
    /** the time in force (the override when given, else the default). */
    t_s: number;
    /** the computed default — the earliest moment a consumer waits. */
    default_s: number;
    overridden: boolean;
    why: string;
}

export interface PredictLane {
    role: string;
    /** the declared count kept as a multiplier (max when a range). */
    count: number;
    vehicle?: string;
}

export interface PredictedTimeline {
    schema: typeof PREDICT_SCHEMA;
    gen: number;
    op: string;
    op_hash: string;
    t_end_nom_s: number | null;
    t_end_worst_s: number | null;
    lanes: PredictLane[];
    spans: PredictSpan[];
    marks: PredictMark[];
    assumed: PredictAssumption[];
}

/** assumption overrides — absolute t_s, or {delay_s} past the wait-start. */
export type PredictAssumptions = Record<string, number | { delay_s?: number; t_s?: number }>;

/* ------------------------------------------------------------------ *
 *  Docks and producers (same enumeration the collab graph uses)       *
 * ------------------------------------------------------------------ */

interface Dock {
    event: string;
    kind: 'trigger' | 'gate' | 'branch' | 'enter_on' | 'end';
    node: string;
    role?: string;
    mission?: string;
    step?: string;
    /** gate only — which form key holds the term. */
    gate_key?: 'event' | 'all_of' | 'any_of';
}

/** mission node id a step-level node belongs to ('r/m/s' -> 'r/m'). */
function fn_missionOf(p_node: string): string {
    const i = p_node.lastIndexOf('/');
    return i < 0 ? p_node : p_node.slice(0, i);
}

/** role count as a lane multiplier — max when {min,max}. */
function fn_countMax(p_count: OpNode['count']): number {
    if (typeof p_count === 'number') return p_count;
    if (p_count !== null && typeof p_count === 'object') return p_count.max;
    return 1;
}

/* ------------------------------------------------------------------ *
 *  The schedule                                                        *
 * ------------------------------------------------------------------ */

interface RoleRun {
    role: string;
    cls: VehicleClass;
    pkg: Package | null;
    /** mission id -> its estimate (flight missions only). */
    est: Map<string, MissionEstimate>;
}

interface MissionRun {
    node: OpNode;
    /** mission/node span record (step spans arrive each round). */
    act: Times | null;
    /** step node id -> nominal arrival (act + est arrival + holds). */
    arrivals: Map<string, Times>;
    /** step node id -> its span's close time (release/next arrival). */
    closes: Map<string, Times>;
    /** emit node id -> emit time. */
    emits: Map<string, Times>;
    /** set when a gate timeout truncates the mission. */
    truncated: Times | null;
    end: Times | null;
}

const fn_t = (p_nom: number, p_worst: number): Times => ({ nom: p_nom, worst: p_worst });
const fn_minT = (a: Times | undefined, b: Times): Times =>
    a === undefined || b.nom < a.nom ? b : a;
const fn_maxT = (a: Times, b: Times): Times =>
    b.nom > a.nom ? b : a;

/**
 * Build the predicted timeline. `p_packages` is role -> compiled package
 * (compileOperation output); a missing role compiles lazily via
 * fn_rolePackage. `p_ctx` feeds airframe/binding/home overrides (the
 * VerifyCtx the verifier already computes).
 */
export function fn_predictTimeline(p_op: Operation,
    p_packages?: Record<string, Package>, p_graph?: OpGraph,
    p_ctx?: VerifyCtx, p_assumptions?: PredictAssumptions): PredictedTimeline {

    const ctx = p_ctx ?? {};
    const graph = p_graph;
    const nodes = graph?.nodes ?? [];
    const c_nodes = new Map<string, OpNode>();
    for (const n of nodes) c_nodes.set(n.id, n);

    /* ---- per-role packages + estimates (fn_roleTimings' shape) -------- */

    const c_roles: RoleRun[] = [];
    for (const n of nodes) {
        if (n.kind !== 'role' || n.role === undefined) continue;
        const cls = fn_roleVehicle(p_op, n.role, ctx);
        const unit = ctx.binding?.[n.role]?.[0];
        const { af } = fn_airframeFor(p_op, n.role, unit, cls, ctx);
        const pkg = p_packages?.[n.role]
            ?? (cls === 'static' ? null : fn_rolePackage(p_op, n.role, cls));
        const est = new Map<string, MissionEstimate>();
        if (pkg !== null) {
            const home = unit !== undefined ? ctx.fleet?.[unit]?.home : undefined;
            for (const [mid, m] of Object.entries(p_op.missions?.[n.role] ?? {})) {
                if (m === null || typeof m !== 'object') continue;
                if (fn_missionIsSensor(m)) continue;
                const e = fn_estimateMission(pkg, mid, af, { home });
                if (e !== null) est.set(mid, e);
            }
        }
        c_roles.push({ role: n.role, cls, pkg, est });
    }
    const c_byRole = new Map<string, RoleRun>(c_roles.map((r) => [r.role, r]));

    /* ---- mission nodes + docks ----------------------------------------- */

    const c_missions: OpNode[] = [];
    const c_stepsOf = new Map<string, OpNode[]>();
    const c_docks: Dock[] = [];
    /** event -> emit node ids. */
    const c_emitters = new Map<string, string[]>();
    /** event -> it has non-emit producer sources. */
    const c_external = new Set<string>();
    const c_events = graph?.events ?? {};

    for (const n of nodes) {
        if (n.kind === 'mission') {
            c_missions.push(n);
            const trig = n.trigger;
            if (trig?.type === 'op.start') {
                c_docks.push({
                    event: 'op.start', kind: 'trigger', node: n.id,
                    role: n.role, mission: n.mission,
                });
            } else if (trig?.type === 'event' && typeof trig.event === 'string'
                && trig.event !== '') {
                c_docks.push({
                    event: trig.event, kind: 'trigger', node: n.id,
                    role: n.role, mission: n.mission,
                });
            }
            continue;
        }
        if (n.kind === 'emit' && typeof n.event === 'string') {
            const a = c_emitters.get(n.event);
            if (a === undefined) c_emitters.set(n.event, [n.id]); else a.push(n.id);
        }
        if (n.kind === 'gate') {
            for (const w of n.waits ?? []) {
                c_docks.push({
                    event: w.event, kind: 'gate', node: n.id,
                    role: n.role, mission: n.mission, step: n.step,
                    gate_key: w.gate_key,
                });
            }
        } else if (n.kind === 'branch' && typeof n.if_event === 'string'
            && n.if_event !== '') {
            c_docks.push({
                event: n.if_event, kind: 'branch', node: n.id,
                role: n.role, mission: n.mission, step: n.step,
            });
        } else if (n.kind === 'phase' && typeof n.enter_on === 'string') {
            c_docks.push({ event: n.enter_on, kind: 'enter_on', node: n.id });
        }
        // step-level children of a mission (doc order by step_index)
        if (n.mission !== undefined && n.role !== undefined) {
            const a = c_stepsOf.get(`${n.role}/${n.mission}`);
            if (a === undefined) c_stepsOf.set(`${n.role}/${n.mission}`, [n]); else a.push(n);
        }
    }
    const c_end = c_nodes.get(OPGRAPH_OP_NODE)?.end_rule;
    if (c_end !== undefined) {
        for (const ev of typeof c_end.on === 'string' ? [c_end.on] : (c_end.on ?? [])) {
            c_docks.push({ event: ev, kind: 'end', node: OPGRAPH_OP_NODE });
        }
    }
    for (const [ev, e] of Object.entries(c_events)) {
        if (e.sources.length > 0) c_external.add(ev);
    }

    /* ---- assumption bookkeeping ----------------------------------------- */

    const c_assumed = new Map<string, PredictAssumption>();
    const fn_override = (key: string): number | { delay_s?: number; t_s?: number } | undefined =>
        p_assumptions?.[key];

    /* ---- the fixpoint ----------------------------------------------------- */

    const c_act = new Map<string, Times>();
    const c_eventT = new Map<string, Times>();
    const c_runs = new Map<string, MissionRun>();

    /** the first manifest-covered step id of a (possibly grouped) node. */
    const firstStep = (n: OpNode): string | undefined =>
        n.kind === 'nav' ? (n.group ?? [n.step ?? ''])[0] : n.step;

    /**
     * One mission's schedule under the current event times. Arrival of a
     * step = activation + its first manifest row's StepTime + the holds
     * of blocking gates before it. A gate release = max(arrival,
     * produce time) capped by the timeout; a non-continue timeout
     * truncates the mission. Returns false while its activation is not
     * known.
     */
    const fn_schedule = (n: OpNode): boolean => {
        const act = c_act.get(n.id);
        if (act === undefined || act === null) return false;
        const role = n.role ?? '';
        const mid = n.mission ?? '';
        const est = c_byRole.get(role)?.est.get(mid);
        const run: MissionRun = {
            node: n, act, arrivals: new Map(), closes: new Map(),
            emits: new Map(), truncated: null, end: null,
        };
        const steps = (c_stepsOf.get(n.id) ?? [])
            .slice()
            .sort((a, b) => (a.step_index ?? Number.MAX_SAFE_INTEGER)
                - (b.step_index ?? Number.MAX_SAFE_INTEGER));
        let holds = fn_t(0, 0);
        let closed: Times | null = null;
        for (const s of steps) {
            const st = est?.steps[firstStep(s) ?? ''];
            const baseNom = act.nom + (st?.t_nom_s ?? 0) + holds.nom;
            const baseWorst = act.worst + (st?.t_worst_s ?? 0) + holds.worst;
            const arrival = fn_t(baseNom, baseWorst);
            if (s.kind === 'gate') {
                /* release = max(arrival, produce) capped at arrival+timeout */
                const allOf: Times[] = [];
                const anyOf: Times[] = [];
                for (const w of s.waits ?? []) {
                    const t = c_eventT.get(w.event);
                    if (t === undefined) {
                        if (w.gate_key === 'any_of') continue;
                        allOf.push(fn_t(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY));
                        continue;
                    }
                    if (w.gate_key === 'any_of') anyOf.push(t); else allOf.push(t);
                }
                // time_at/arrive_at: release at act + after_start_s
                const after = s.time_at?.after_start_s ?? s.arrive_at?.after_start_s;
                if (after !== undefined) {
                    allOf.push(fn_t(act.nom + after, act.worst + after));
                }
                if (s.operator === true && allOf.length === 0 && anyOf.length === 0) {
                    allOf.push(fn_t(arrival.nom + PREDICT_APPROVAL_S,
                        arrival.worst + PREDICT_APPROVAL_S));
                }
                let produce: Times | null = null;
                if (allOf.length > 0) {
                    produce = allOf.reduce(fn_maxT);
                } else if (anyOf.length > 0) {
                    produce = anyOf.reduce((a, b) => (a.nom <= b.nom ? a : b));
                }
                const cap = s.timeout !== undefined
                    ? fn_t(arrival.nom + s.timeout, arrival.worst + s.timeout) : null;
                let release: Times;
                let timedOut = false;
                if (produce === null) {
                    release = arrival;                       // a pure wait — nothing holds
                } else if (!Number.isFinite(produce.nom)) {
                    timedOut = cap !== null;                 // dead producer — only the timeout frees it
                    release = cap ?? fn_t(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
                } else if (cap !== null
                    && (produce.nom > cap.nom || produce.worst > cap.worst)) {
                    timedOut = true;
                    release = cap;
                } else {
                    release = fn_maxT(arrival, produce);
                }
                run.arrivals.set(s.id, arrival);
                run.closes.set(s.id, release);
                if (!Number.isFinite(release.nom)) {
                    run.truncated = arrival;
                    run.end = null;                          // held forever — open span
                    c_runs.set(n.id, run);
                    return true;
                }
                if (timedOut && s.on_timeout !== 'continue'
                    && s.on_timeout !== 'else') {
                    run.truncated = release;
                    closed = release;
                    break;
                }
                // the gate holds the sequence until released or the
                // backstop fires — 'blocking' only decides whether the
                // timeout abandons the mission (handled above)
                holds = fn_t(holds.nom + Math.max(0, release.nom - arrival.nom),
                    holds.worst + Math.max(0, release.worst - arrival.worst));
                continue;
            }
            if (s.kind === 'branch') {
                const wt = c_eventT.get(s.if_event ?? '');
                const cap = s.timeout !== undefined
                    ? fn_t(arrival.nom + s.timeout, arrival.worst + s.timeout) : null;
                const fire = wt === undefined || wt.nom === Number.POSITIVE_INFINITY
                    ? cap : (cap !== null && wt.nom > cap.nom ? cap
                        : fn_maxT(arrival, wt));
                run.arrivals.set(s.id, arrival);
                run.closes.set(s.id, fire ?? arrival);
                if (fire !== null && Number.isFinite(fire.nom)) {
                    holds = fn_t(holds.nom + Math.max(0, fire.nom - arrival.nom),
                        holds.worst + Math.max(0, fire.worst - arrival.worst));
                } else if (fire === null) {
                    run.truncated = arrival;
                    closed = arrival;
                    break;
                }
                continue;
            }
            run.arrivals.set(s.id, arrival);
            if (s.kind === 'emit') {
                run.emits.set(s.id, arrival);
                run.closes.set(s.id, arrival);
            } else {
                run.closes.set(s.id, arrival);  // filled to the next arrival below
            }
        }
        if (closed === null) {
            const tNom = act.nom + (est?.t_nom_s ?? 0) + holds.nom;
            const tWorst = act.worst + (est?.t_worst_s ?? 0) + holds.worst;
            run.end = fn_t(tNom, tWorst);
        } else {
            run.end = closed;
        }
        c_runs.set(n.id, run);
        return true;
    };

    /**
     * The earliest moment a consumer of `ev` starts waiting — triggers,
     * phase docks and the end rule wait from t = 0; a gate or branch
     * waits from its step's arrival under the current schedule (or the
     * mission's activation when the step is not timed).
     */
    const fn_waitStart = (ev: string): Times => {
        let best: Times | undefined;
        for (const d of c_docks) {
            if (d.event !== ev) continue;
            let t: Times | undefined;
            if (d.kind === 'gate' || d.kind === 'branch') {
                const run = c_runs.get(fn_missionOf(d.node));
                t = run?.arrivals.get(d.node) ?? run?.act ?? undefined;
            } else {
                t = fn_t(0, 0);
            }
            if (t !== undefined) best = fn_minT(best, t);
        }
        return best ?? fn_t(0, 0);
    };

    const c_roundAssumed = new Set<string>();
    /** an assumed event's in-force time: the override else the default. */
    const fn_assumedT = (key: string, def: Times, why: string): Times => {
        c_roundAssumed.add(key);
        const o = fn_override(key);
        let t = def;
        let overridden = false;
        if (o !== undefined) {
            overridden = true;
            if (typeof o === 'number') t = fn_t(o, o);
            else if (o.t_s !== undefined) t = fn_t(o.t_s, o.t_s);
            else if (o.delay_s !== undefined) {
                t = fn_t(def.nom + o.delay_s, def.worst + o.delay_s);
            }
        }
        const prev = c_assumed.get(key);
        if (prev === undefined) {
            const a: PredictAssumption = {
                key, t_s: t.nom, default_s: def.nom, overridden, why,
            };
            if (!key.startsWith('manual:')) a.event = key;
            c_assumed.set(key, a);
        } else {
            prev.t_s = t.nom;
            prev.default_s = def.nom;
            prev.overridden = overridden;
        }
        return t;
    };

    const MAX_ROUNDS = 64;
    for (let round = 0; round < MAX_ROUNDS; ++round) {
        const before = fn_canonicalJson({
            a: [...c_act.entries()], e: [...c_eventT.entries()],
        });

        /* activations -------------------------------------------------- */
        for (const n of c_missions) {
            const trig = n.trigger;
            const approval = (n.approval !== undefined && n.approval !== 'auto')
                ? PREDICT_APPROVAL_S : 0;
            let act: Times | undefined;
            if (trig?.type === 'op.start') {
                act = fn_t(approval, approval);
            } else if (trig?.type === 'event' && typeof trig.event === 'string') {
                const et = c_eventT.get(trig.event);
                if (et !== undefined && Number.isFinite(et.nom)) {
                    act = fn_t(et.nom + approval, et.worst + approval);
                }
            } else {
                // manual start — an operator action: an assumption at 0
                act = fn_assumedT(`manual:${n.id}`, fn_t(0, 0),
                    'manual start — the operator fires it');
            }
            // branch then/else activations compete with the trigger
            for (const e of graph?.edges ?? []) {
                if (e.kind !== 'branch' || e.to !== n.id) continue;
                const b = c_nodes.get(e.from);
                const run = b !== undefined ? c_runs.get(fn_missionOf(e.from)) : undefined;
                const at = run?.closes.get(e.from);
                if (at !== undefined && Number.isFinite(at.nom)) {
                    act = act === undefined ? at : fn_minT(act, at);
                }
            }
            if (act !== undefined) c_act.set(n.id, act);
        }

        /* schedules ---------------------------------------------------- */
        for (const n of c_missions) fn_schedule(n);

        /* event times --------------------------------------------------- */
        const c_next = new Map<string, Times>();
        const eventNames = new Set<string>([
            ...Object.keys(c_events),
            ...c_docks.map((d) => d.event),
        ]);
        for (const ev of eventNames) {
            if (ev === 'op.start') {
                c_next.set(ev, fn_t(0, 0));   // the gun, not an assumption
                continue;
            }
            let t: Times | undefined;
            for (const emitNode of c_emitters.get(ev) ?? []) {
                const run = c_runs.get(fn_missionOf(emitNode));
                const et = run?.emits.get(emitNode);
                if (et !== undefined) t = fn_minT(t, et);
            }
            if (c_external.has(ev) && t === undefined) {
                /* no in-plan emit resolved — an external source may still
                 * fire it (sys.*, module adverts, GCS fire, approvals):
                 * assume it at the earliest moment a consumer waits. */
                let def = fn_waitStart(ev);
                if (ev === 'sys.phase_entered') {
                    // derived: the earliest phase entry, not a guess
                    let ph: Times | undefined;
                    for (const d of c_docks) {
                        if (d.kind !== 'enter_on') continue;
                        const et = c_next.get(d.event) ?? c_eventT.get(d.event);
                        if (et !== undefined) ph = fn_minT(ph, et);
                    }
                    if (ph !== undefined) def = ph;
                    else continue;
                } else if (ev === 'sys.op_end') {
                    let en: Times | undefined;
                    for (const d of c_docks) {
                        if (d.kind !== 'end') continue;
                        const et = c_next.get(d.event) ?? c_eventT.get(d.event);
                        if (et !== undefined) en = fn_minT(en, et);
                    }
                    if (en !== undefined) def = en;
                    else continue;
                } else if (ev === 'sys.approval') {
                    def = fn_t(def.nom + PREDICT_APPROVAL_S, def.worst + PREDICT_APPROVAL_S);
                } else {
                    /* a planned action can bound the guess from below:
                     * 'payload.released' cannot precede the (approval-
                     * gated) 'payload.release' that causes it — strip the
                     * event's 'd'/'ed' suffix and match a do/gated action. */
                    const seg = ev.split('.').pop() ?? '';
                    const bases = new Set<string>();
                    if (seg.endsWith('d') && seg.length > 1) bases.add(seg.slice(0, -1));
                    if (seg.endsWith('ed') && seg.length > 2) bases.add(seg.slice(0, -2));
                    if (bases.size > 0) {
                        let cause: Times | undefined;
                        for (const run of c_runs.values()) {
                            for (const [sid, arr] of run.arrivals) {
                                const sn = c_nodes.get(sid);
                                if (sn === undefined) continue;
                                const acts: { name: string; gated: boolean }[] = [];
                                if (sn.do !== undefined) {
                                    acts.push({ name: sn.do, gated: false });
                                }
                                for (const a of sn.actions ?? []) {
                                    acts.push({
                                        name: a.do,
                                        gated: a.approval !== undefined && a.approval !== 'auto',
                                    });
                                }
                                for (const a of sn.gated_actions ?? []) {
                                    acts.push({ name: a, gated: true });
                                }
                                for (const a of acts) {
                                    const ab = a.name.split('.').pop() ?? '';
                                    if (!bases.has(ab)) continue;
                                    const t = fn_t(
                                        arr.nom + (a.gated ? PREDICT_APPROVAL_S : 0),
                                        arr.worst + (a.gated ? PREDICT_APPROVAL_S : 0));
                                    cause = fn_minT(cause, t);
                                }
                            }
                        }
                        if (cause !== undefined) def = fn_maxT(def, cause);
                    }
                }
                const at = fn_assumedT(ev, def,
                    `${ev} has no in-plan producer — assumed at the earliest wait`);
                t = fn_minT(t, at);
            }
            if (t !== undefined) c_next.set(ev, t);
        }
        c_eventT.clear();
        for (const [k, v] of c_next) c_eventT.set(k, v);
        // drop assumptions whose events resolved to an emit this round
        for (const k of [...c_assumed.keys()]) {
            if (!c_roundAssumed.has(k)) c_assumed.delete(k);
        }
        c_roundAssumed.clear();

        const after = fn_canonicalJson({
            a: [...c_act.entries()], e: [...c_eventT.entries()],
        });
        if (before === after) break;
    }

    /* ---- op end + preempt caps ------------------------------------------ */

    let t_end: Times | null = null;
    for (const d of c_docks) {
        if (d.kind !== 'end') continue;
        const t = c_eventT.get(d.event);
        if (t !== undefined && Number.isFinite(t.nom)) {
            t_end = t_end === null ? t : fn_minT(t_end, t);
        }
    }

    // a preempt edge ends the lower-priority mission when the higher
    // fires — the FC lane only: sensor missions run their own cursor
    const c_preempt = new Map<string, { t: Times; by: string }>();
    for (const e of graph?.edges ?? []) {
        if (e.kind !== 'preempt') continue;
        const tn = c_nodes.get(e.to);
        const m = p_op.missions?.[tn?.role ?? '']?.[tn?.mission ?? ''];
        if (m === null || m === undefined) continue;
        if (fn_missionIsSensor(m)) continue;
        const at = c_act.get(e.from);
        if (at === undefined) continue;
        const prev = c_preempt.get(e.to);
        if (prev === undefined || at.nom < prev.t.nom) {
            c_preempt.set(e.to, { t: at, by: e.from });
        }
    }

    /* ---- output ---------------------------------------------------------- */

    const lanes: PredictLane[] = c_roles.map((r) => {
        const rn = c_nodes.get(r.role);
        const lane: PredictLane = {
            role: r.role,
            count: fn_countMax(rn?.count),
        };
        if (rn?.vehicle !== undefined) lane.vehicle = rn.vehicle;
        return lane;
    });

    const spans: PredictSpan[] = [];
    const marks: PredictMark[] = [];

    const capT1 = (t1: number | null, caps: (number | undefined)[]): number | null => {
        let out = t1;
        for (const c of caps) {
            if (c === undefined) continue;
            if (out === null || c < out) out = c;
        }
        return out;
    };

    for (const n of c_missions) {
        const run = c_runs.get(n.id);
        const act = run?.act;
        const pre = c_preempt.get(n.id);
        const mEnd = n.end ?? '';
        // sensor/template missions never fly — their lane runs to op end
        const noEst = c_byRole.get(n.role ?? '')?.est.get(n.mission ?? '') === undefined;
        const openEnd = noEst || mEnd === 'hold' || mEnd === 'repeat' || mEnd === 'standby';
        let t1 = run?.end?.nom ?? null;
        let w1 = run?.end?.worst ?? null;
        if (openEnd) {
            // the mission holds until preempted or the op ends
            t1 = t_end !== null ? Math.max(t1 ?? 0, t_end.nom) : t1;
            w1 = t_end !== null ? Math.max(w1 ?? 0, t_end.worst) : w1;
        }
        if (act !== undefined && act !== null) {
            const span: PredictSpan = {
                role: n.role ?? '', node: n.id,
                kind: 'mission',
                t0_s: act.nom, t1_s: capT1(t1, [pre?.t.nom, t_end?.nom]),
            };
            if (n.mission !== undefined) span.mission = n.mission;
            if (pre !== undefined && (t1 === null || pre.t.nom < t1)) {
                const bm = c_nodes.get(pre.by)?.mission;
                if (bm !== undefined) span.preempted_by = bm;
            }
            if (run !== undefined) {
                span.w0_s = act.worst;
                span.w1_s = capT1(w1, [pre?.t.worst, t_end?.worst]);
            }
            spans.push(span);
        }

        if (run === undefined) continue;
        const ordered = [...run.arrivals.keys()].sort((a, b) => {
            const na = c_nodes.get(a);
            const nb = c_nodes.get(b);
            return (na?.step_index ?? Number.MAX_SAFE_INTEGER)
                - (nb?.step_index ?? Number.MAX_SAFE_INTEGER);
        });
        for (let i = 0; i < ordered.length; ++i) {
            const sid = ordered[i];
            const sn = c_nodes.get(sid);
            if (sn === undefined) continue;
            const arr = run.arrivals.get(sid) as Times;
            let kind: PredictSpanKind = 'nav';
            if (sn.kind === 'gate') kind = 'gate-hold';
            else if (sn.kind === 'branch') kind = 'branch';
            else if (sn.kind === 'do' || sn.kind === 'set' || sn.kind === 'approval') kind = 'action';
            else if (sn.kind === 'generator') kind = 'dwell';
            else if (sn.kind === 'emit') {
                const et = run.emits.get(sid);
                if (et !== undefined && Number.isFinite(et.nom)) {
                    marks.push({
                        node: sid, event: sn.event ?? '', role: n.role ?? '',
                        mission: n.mission ?? '', t_s: et.nom, w_s: et.worst,
                    });
                }
                continue;
            }
            // a step spans to its close (gate release) or the next arrival
            let close = run.closes.get(sid);
            const nxt = ordered[i + 1];
            if (sn.kind !== 'gate' && sn.kind !== 'branch' && nxt !== undefined) {
                const nt = run.arrivals.get(nxt);
                if (nt !== undefined) close = nt;
            }
            const sp: PredictSpan = {
                role: n.role ?? '', node: sid,
                kind,
                t0_s: arr.nom,
                t1_s: close === undefined ? null
                    : (Number.isFinite(close.nom) ? Math.max(close.nom, arr.nom) : null),
            };
            if (n.mission !== undefined) sp.mission = n.mission;
            const fs = firstStep(sn);
            if (fs !== undefined && fs !== '') sp.step = fs;
            if (close !== undefined && Number.isFinite(close.worst)) {
                sp.w0_s = arr.worst;
                sp.w1_s = Math.max(close.worst, arr.worst);
            }
            spans.push(sp);
        }
        // generator nodes with gated actions carry the approval wait
        for (const s of c_stepsOf.get(n.id) ?? []) {
            if (s.kind !== 'generator' || (s.gated_actions ?? []).length === 0) continue;
            const arr = run.arrivals.get(s.id) ?? run.act;
            if (arr === undefined || arr === null) continue;
            spans.push({
                role: n.role ?? '', mission: n.mission, step: s.step, node: s.id,
                kind: 'action',
                t0_s: arr.nom,
                t1_s: arr.nom + PREDICT_APPROVAL_S,
                w0_s: arr.worst,
                w1_s: arr.worst + PREDICT_APPROVAL_S,
            });
        }
    }

    // sort: lanes order, then time, then node id for determinism
    const laneOrder = new Map<string, number>(lanes.map((l, i) => [l.role, i]));
    spans.sort((a, b) =>
        (laneOrder.get(a.role) ?? 0) - (laneOrder.get(b.role) ?? 0)
        || (a.t0_s - b.t0_s)
        || (a.node < b.node ? -1 : a.node > b.node ? 1 : 0));
    marks.sort((a, b) => (a.t_s - b.t_s) || (a.node < b.node ? -1 : 1));

    const assumed = [...c_assumed.values()]
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    if (t_end === null) {
        // no reachable end event — the lanes' own worst end
        let mx = -1;
        for (const s of spans) {
            if (s.kind !== 'mission') continue;
            if (s.t1_s !== null && s.t1_s > mx) mx = s.t1_s;
        }
        t_end = mx >= 0 ? fn_t(mx, mx) : null;
    }

    return {
        schema: PREDICT_SCHEMA, gen: PREDICT_GEN,
        op: p_op.op, op_hash: graph?.op_hash ?? '',
        t_end_nom_s: t_end?.nom ?? null,
        t_end_worst_s: t_end?.worst ?? null,
        lanes, spans, marks, assumed,
    };
}

/** canonical-JSON string of the predicted timeline. */
export function fn_predictJson(p_t: PredictedTimeline): string {
    return fn_canonicalJson(p_t);
}
