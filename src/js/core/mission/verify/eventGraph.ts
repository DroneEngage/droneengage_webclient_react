/**
 * TASK-P5-02 — the operation event graph: who can produce each event,
 * who waits for it, and what must happen first.
 *
 * fn_eventGraph(op, ctx?) builds the graph the liveness rules (and the
 * Phase-6 flow editor, P6-02) work on:
 *   - nodes: events 'e:<name>', missions 'm:<role>.<id>', steps
 *     's:<role>.<id>.<step>', plus 'ph:<id>' and 'end' for phase
 *     enter_on / the op end rule — stable ids derived from the doc.
 *   - edges: 'produces' (emit step -> event), 'waits' (consumer ->
 *     event), 'activates' (trigger event / branch step -> mission).
 *
 * Producer kinds (spec table):
 *   'emit'     an emit step — 'internal', conditional on its mission
 *              reaching that step (activation + blocking gates).
 *   'start'    op.start — always, 'internal'.
 *   'system'   derived sys.* events — sys.phase_entered (a live
 *              enter_on), sys.op_end (a live end.on), sys.target_* (a
 *              live target-declared event), sys.alloc.* (an allocated
 *              template exists), sys.peer_lost/peer_back (a fleet —
 *              'external': a fault, never guaranteed),
 *              sys.approval (a gated action/template exists), op.complete.
 *   'module'   a declared event a bound unit's registry advertises
 *              (ctx.registries) or the stub knows (capabilities.stub.ts
 *              PHASE1_EVENTS) — 'external': live, but not guaranteed.
 *   'operator' every declared event — a GCS 1086 fire can produce it.
 *   'v1'       v1.<int> names — 'external' (v1 units may fire them).
 *
 * Consumers (spec table): gate event/cond terms, branch if_event,
 * mission triggers (`when` roots ignored), phase enter_on, end.on and
 * P4B serves declarations. `from`/`n` cond-term restrictions ride the
 * consumer/term objects so the rules can check per-role producer counts.
 *
 * fn_eventLiveness(graph) computes the spec's least fixed point —
 *   live = {op.start} ∪ external ∪ operator-marked
 * iterated through emit-producer dependencies (mission activation plus
 * every blocking gate before the emit) — and marks each live event with
 * its strength: 'internal' when a producer chain uses internal/start
 * events only, else 'external', else 'operator'. The same pass computes
 * per-mission activation strength and per-step reachability.
 * fn_liveEventStrengths(graph) is the P5-03 / P5-05 contract: the
 * event-name -> strength map.
 *
 * Pure module — no DOM, no network, no clock; the input is never
 * mutated and the same input yields the same graph.
 */

import { PHASE1_EVENT_NAMES } from '../capabilities.stub';
import { fn_registryEntry, fn_registryFromStub } from '../capRegistry';
import { fn_missionIsSensor } from '../validate';
import type { VerifyCtx } from './types';
import type {
    BranchStep, CondTerm, DoStep, EmitStep, GateSpec, GateStep, Mission,
    NavStep, Operation, PatternStep, PerceiveStep, SetStep, Step,
} from '../types';

/* ------------------------------------------------------------------ *
 *  Public types                                                        *
 * ------------------------------------------------------------------ */

/**
 * How an event can come to exist — strength lattice for the fixed point:
 * internal > external > operator. 'internal' is guaranteed by the plan
 * itself (op.start chains, emits, system derivations), 'external' comes
 * from the world (module adverts, v1 units), 'operator' needs a human
 * (a GCS 1086 fire or a manual activation).
 */
export type EventStrength = 'internal' | 'external' | 'operator';

export type EventProducerKind = 'emit' | 'start' | 'system' | 'module' | 'operator' | 'v1';

export type EventConsumerKind = 'gate' | 'branch' | 'trigger' | 'enter_on' | 'end' | 'serve';

export type EventNodeKind = 'event' | 'mission' | 'step' | 'phase' | 'end';

export type EventEdgeKind = 'produces' | 'waits' | 'activates';

/** A graph node — stable id derived from the document. */
export interface EventGraphNode {
    id: string;
    kind: EventNodeKind;
    /** display label ('staging.ready', 'searcher.stage', 'searcher.stage@g2'). */
    label: string;
    role?: string;
    mission?: string;
    /** doc path the node was declared at. */
    path?: string;
}

export interface EventGraphEdge {
    kind: EventEdgeKind;
    /** source node id. */
    from: string;
    /** target node id. */
    to: string;
    /** where the edge comes from: 'emit'|'gate'|'branch'|'trigger'|'enter_on'|'end'|'serve'|'then'|'else'|'system'. */
    via: string;
}

/** One consumer of an event — a wait the plan expresses. */
export interface EventConsumer {
    kind: EventConsumerKind;
    /** node id of the waiting entity (step / mission / phase / 'end'). */
    node: string;
    /** doc path a finding attaches to. */
    path: string;
    /** cycle-path label — 'searcher.stage@g2', 'scout.lead.trigger', 'end.on'. */
    label: string;
    role?: string;
    mission?: string;
    step?: string;
    /** cond-term restriction: the producer must be in this role. */
    from?: string;
    /** distinct producer vehicles of `from` required ('all' = every bound). */
    n?: number | 'all';
    /** gate marked `operator: true` — a declared operator checkpoint (LIV-002 -> info). */
    operatorGate?: boolean;
}

/** One term of a release clause — an event a producer/condition needs. */
export interface EventTerm {
    event: string;
    /** cond-term role restriction. */
    from?: string;
    n?: number | 'all';
    /** the consumer that contributed this term (gate terms only). */
    consumer?: EventConsumer;
}

/** One way an event can be produced. */
export interface EventProducer {
    kind: EventProducerKind;
    /** display label ('scout.lead@e5', "module event 'sdr.signal'", 'GCS fire (1086)'). */
    label: string;
    /** base strength when all clauses hold — emit/start/system are 'internal'. */
    base: EventStrength;
    /** release clauses — each needs >= 1 viable term (system producers use one anyOf clause). */
    clauses: EventTerm[][];
    /** emit only: producing step node id, its mission node, step index and role. */
    step?: string;
    mission?: string;
    stepIndex?: number;
    role?: string;
    /** module only: roles whose units can produce the event (from-terms count them). */
    roles: string[];
}

/** One way a mission can be activated. */
export interface ActivationPath {
    /** 'trigger' = the mission's own trigger; 'then'/'else' = a branch exit in another mission. */
    kind: 'trigger' | 'then' | 'else';
    /** the event this path needs live (event triggers and then-branches). */
    event?: string;
    /** fixed strength for event-free triggers: 'internal' (op.start) / 'operator' (manual). */
    base?: EventStrength;
    /** branch source: the mission node + step index/id holding the branch. */
    fromMission?: string;
    stepIndex?: number;
    stepId?: string;
    /** display label ('trigger', 'branch b1'). */
    label: string;
}

export interface StepInfo {
    node: string;
    id: string;
    index: number;
    path: string;
    kind: 'nav' | 'set' | 'gate' | 'emit' | 'branch' | 'do' | 'pattern';
    /** gate only — the timeout does not move on (rtl|land|hold|end). */
    blocking: boolean;
    /** gate only — `gate.operator: true` checkpoint flag. */
    operatorGate: boolean;
    /** gate only — release clauses; each needs >= 1 viable term. */
    clauses: EventTerm[][];
    /** emit only — the produced event name. */
    emit?: string;
    /** branch only. */
    ifEvent?: string;
    then?: string;
    elseT?: string;
}

export interface MissionInfo {
    node: string;
    role: string;
    id: string;
    path: string;
    sensor: boolean;
    /** a `gen` template — no steps; the trigger follows the same rules. */
    template: boolean;
    /** normalized trigger name: 'op.start' | 'manual' | event name ('' when malformed). */
    trigger: string;
    activation: ActivationPath[];
    steps: StepInfo[];
}

export interface EventGraph {
    nodes: Map<string, EventGraphNode>;
    edges: EventGraphEdge[];
    /** event name -> producers; a name with NO entry has no producer at all. */
    producers: Map<string, EventProducer[]>;
    /** event name -> consumers. */
    consumers: Map<string, EventConsumer[]>;
    /** mission node id -> mission info. */
    missions: Map<string, MissionInfo>;
    /** every event name the op references. */
    events: Set<string>;
    declared: Set<string>;
    /** role -> max bound count (the int count, or count.max of {min,max}). */
    roleMax: Map<string, number>;
    /** role -> min bound count. */
    roleMin: Map<string, number>;
    /** role -> units actually bound (ctx.binding) — absent when the role is unbound. */
    roleBound: Map<string, number>;
}

/** The fixed-point result. */
export interface EventLiveness {
    /** event name -> live strength; absent = the event can never occur. */
    events: Map<string, EventStrength>;
    /** mission node -> activation strength; absent = never activated. */
    missions: Map<string, EventStrength>;
    /** mission node -> per-step reach strength (arrival at that step). */
    reach: Map<string, (EventStrength | undefined)[]>;
}

/* ------------------------------------------------------------------ *
 *  Graph construction                                                  *
 * ------------------------------------------------------------------ */

const RE_V1_EVENT = /^v1\.[0-9]+$/;

/** gate timeouts that block the mission without a release (per spec). */
const BLOCKING_TIMEOUTS: ReadonlySet<string> = new Set(['rtl', 'land', 'hold', 'end']);

const STRENGTH_ORDER: Record<EventStrength, number> = { internal: 3, external: 2, operator: 1 };

function fn_stepKind(s: Step): StepInfo['kind'] {
    if ((s as GateStep).gate !== undefined) return 'gate';
    if ((s as EmitStep).emit !== undefined) return 'emit';
    if ((s as BranchStep).branch !== undefined) return 'branch';
    if ((s as SetStep).set !== undefined) return 'set';
    if ((s as DoStep).do !== undefined) return 'do';
    // MP-0215 — a perceive step dispatches like a do
    if ((s as PerceiveStep).perceive !== undefined) return 'do';
    if ((s as PatternStep).pattern !== undefined) return 'pattern';
    return 'nav';
}

interface PendingBranch {
    role: string;
    srcMission: string;
    srcIdx: number;
    ifEvent: string;
    then?: string;
    elseT?: string;
    /** the else exit is taken only on an 'else' timeout — rtl/land never reach it. */
    elseTaken: boolean;
    stepId: string;
}

/**
 * Build the event graph of a VALIDATED operation (the verifier re-runs
 * the validator first — fn_verifyOperation's VER-000 gate). `ctx`
 * supplies the optional world knowledge the producer table reads:
 * ctx.binding + ctx.registries for module-advert producers.
 */
export function fn_eventGraph(p_op: Operation, p_ctx?: VerifyCtx): EventGraph {
    const ctx = p_ctx ?? {};
    const nodes = new Map<string, EventGraphNode>();
    const edges: EventGraphEdge[] = [];
    const producers = new Map<string, EventProducer[]>();
    const consumers = new Map<string, EventConsumer[]>();
    const missions = new Map<string, MissionInfo>();
    const events = new Set<string>();
    const pendingBranches: PendingBranch[] = [];

    const declared = new Set<string>(Object.keys(p_op.events ?? {}));
    const roles = p_op.roles ?? {};
    const roleMax = new Map<string, number>();
    const roleMin = new Map<string, number>();
    for (const [r, role] of Object.entries(roles)) {
        const c = role.count;
        if (typeof c === 'number') {
            roleMax.set(r, c);
            roleMin.set(r, c);
        } else if (c !== null && typeof c === 'object') {
            roleMax.set(r, c.max);
            roleMin.set(r, c.min);
        }
    }

    function fn_eventNode(name: string): string {
        const id = `e:${name}`;
        if (!nodes.has(id)) nodes.set(id, { id, kind: 'event', label: name });
        events.add(name);
        return id;
    }

    function fn_addProducer(name: string, p: EventProducer): void {
        fn_eventNode(name);
        const list = producers.get(name) ?? [];
        list.push(p);
        producers.set(name, list);
    }

    function fn_addConsumer(name: string, c: EventConsumer): void {
        fn_eventNode(name);
        const list = consumers.get(name) ?? [];
        list.push(c);
        consumers.set(name, list);
        if (c.node !== `e:${name}`) {
            edges.push({ kind: 'waits', from: c.node, to: `e:${name}`, via: c.kind });
        }
    }

    /* ---- derived inputs the system producers need -------------------- */

    const enterOnEvents: string[] = [];
    for (const ph of p_op.phases ?? []) {
        if (typeof ph.enter_on === 'string') enterOnEvents.push(ph.enter_on);
    }
    const endOnEvents: string[] = [];
    if (p_op.end !== undefined) {
        const on = p_op.end.on;
        for (const e of Array.isArray(on) ? on : [on]) {
            if (typeof e === 'string') endOnEvents.push(e);
        }
    }
    const targetDeclared = Object.entries(p_op.events ?? {})
        .filter(([, d]) => d.target !== undefined)
        .map(([n]) => n);
    const hasAllocate = Object.values(p_op.missions ?? {}).some((lib) =>
        Object.values(lib ?? {}).some((m) => m.allocate !== undefined));
    const requiresOf = (r: string): string[] =>
        (Array.isArray(roles[r]?.requires) ? roles[r].requires : []) as string[];
    const approvalGated = (a: { approval?: unknown }): boolean =>
        a.approval !== undefined && a.approval !== 'auto';
    const hasApproval = Object.values(p_op.missions ?? {}).some((lib) =>
        Object.values(lib ?? {}).some((m) =>
            (m.approval !== undefined && m.approval !== 'auto')
            || (m.each_point?.actions ?? []).some(approvalGated)
            || (m.steps ?? []).some((s) => (s as NavStep).nav !== undefined
                && ((s as NavStep).actions ?? []).some(approvalGated))));
    // sys.peer_lost/peer_back need a fleet — >= 2 bound vehicles (or >= 2
    // declared roles when nothing is bound yet).
    const hasPeers = ctx.binding !== undefined
        ? Object.values(ctx.binding).reduce((a, u) => a + (Array.isArray(u) ? u.length : 0), 0) >= 2
        : Object.keys(roles).length >= 2 || [...roleMax.values()].some((mx) => mx >= 2);

    /* WC-0070 — the stub's pattern surface counts as an advert too:
     * `phone.sms_go.received` resolves through `phone.*.received` but is
     * not in PHASE1_EVENT_NAMES, so without it a trigger on an sms fact
     * reads "no producer" (LIV-002). Built once — the registry maps are
     * static. */
    const c_stubReg = fn_registryFromStub();

    /**
     * Module-event role attribution: a declared <ns>.<ev> event counts as
     * externally produced when the stub knows it or a bound unit's
     * registry advertises it. Returns the producing roles (from-terms
     * count them); null when nothing advertises it.
     */
    function fn_moduleRoles(name: string): string[] | null {
        const ns = name.split('.')[0];
        const out = new Set<string>();
        let advertised = PHASE1_EVENT_NAMES.has(name)
            || c_stubReg.event(name) !== undefined;
        if (advertised) {
            for (const r of Object.keys(roles)) {
                if (requiresOf(r).includes(ns)) out.add(r);
            }
        }
        for (const [unit, rawReg] of Object.entries(ctx.registries ?? {})) {
            // entries may be serialized 1089 views — normalize before use
            const reg = fn_registryEntry(rawReg, unit);
            if (reg?.event(name) === undefined) continue;
            advertised = true;
            const bound = Object.keys(ctx.binding ?? {})
                .filter((r) => (ctx.binding?.[r] ?? []).includes(unit));
            const attr = bound.length > 0 ? bound
                : Object.keys(roles).filter((r) => requiresOf(r).includes(ns));
            for (const r of attr) out.add(r);
        }
        return advertised ? [...out].sort() : null;
    }

    /** A gate spec -> release clauses; registers one consumer per event term. */
    function fn_gateClauses(g: GateSpec, role: string, mid: string, stepId: string,
        sNode: string, sPath: string, operatorGate: boolean): EventTerm[][] {
        const clauses: EventTerm[][] = [];
        const mkTerm = (t: CondTerm, cpath: string): EventTerm => {
            const name = typeof t === 'string' ? t : t.event;
            const from = typeof t === 'string' ? undefined : t.from;
            const n = typeof t === 'string' ? undefined : t.n;
            const consumer: EventConsumer = {
                kind: 'gate', node: sNode, path: cpath,
                label: `${role}.${mid}@${stepId}`,
                role, mission: mid, step: stepId, from, n, operatorGate,
            };
            fn_addConsumer(name, consumer);
            return { event: name, from, n, consumer };
        };
        if (typeof g.event === 'string') {
            clauses.push([mkTerm(g.event, `${sPath}.gate.event`)]);
        }
        if (Array.isArray(g.all_of)) {
            for (const t of g.all_of.map((x, j) => mkTerm(x, `${sPath}.gate.all_of[${j}]`))) {
                clauses.push([t]);   // every term individually required
            }
        }
        if (Array.isArray(g.any_of)) {
            const terms = g.any_of.map((x, j) => mkTerm(x, `${sPath}.gate.any_of[${j}]`));
            if (terms.length > 0) clauses.push(terms);
        }
        return clauses;
    }

    /* ---- missions ----------------------------------------------------- */

    for (const [role, lib] of Object.entries(p_op.missions ?? {})) {
        for (const [mid, m] of Object.entries(lib ?? {}) as [string, Mission][]) {
            const mNode = `m:${role}.${mid}`;
            const mPath = `missions.${role}.${mid}`;
            nodes.set(mNode, {
                id: mNode, kind: 'mission', label: `${role}.${mid}`, role, mission: mid, path: mPath,
            });
            const trig = typeof m.trigger === 'string' ? m.trigger
                : (m.trigger !== null && typeof m.trigger === 'object' && typeof m.trigger.event === 'string'
                    ? m.trigger.event : '');
            const mi: MissionInfo = {
                node: mNode, role, id: mid, path: mPath,
                sensor: fn_missionIsSensor(m),
                template: m.gen !== undefined,
                trigger: trig, activation: [], steps: [],
            };
            missions.set(mNode, mi);
            if (trig === 'op.start') {
                mi.activation.push({ kind: 'trigger', base: 'internal', label: 'trigger op.start' });
                fn_addConsumer('op.start', {
                    kind: 'trigger', node: mNode, path: `${mPath}.trigger`,
                    label: `${role}.${mid}.trigger`, role, mission: mid,
                });
                edges.push({ kind: 'activates', from: 'e:op.start', to: mNode, via: 'trigger' });
            } else if (trig === 'manual') {
                mi.activation.push({ kind: 'trigger', base: 'operator', label: 'trigger manual' });
            } else if (trig !== '') {
                fn_addConsumer(trig, {
                    kind: 'trigger', node: mNode, path: `${mPath}.trigger`,
                    label: `${role}.${mid}.trigger`, role, mission: mid,
                });
                mi.activation.push({ kind: 'trigger', event: trig, label: `trigger ${trig}` });
                edges.push({ kind: 'activates', from: `e:${trig}`, to: mNode, via: 'trigger' });
            }

            // steps — blocking gates accumulate into every later emit's deps
            const blockedClauses: EventTerm[][] = [];
            const steps = Array.isArray(m.steps) ? m.steps : [];
            for (let i = 0; i < steps.length; ++i) {
                const s = steps[i];
                const kind = fn_stepKind(s);
                const sNode = `s:${role}.${mid}.${s.id}`;
                const sPath = `${mPath}.steps[${i}]`;
                nodes.set(sNode, {
                    id: sNode, kind: 'step', label: `${role}.${mid}@${s.id}`,
                    role, mission: mid, path: sPath,
                });
                const si: StepInfo = {
                    node: sNode, id: s.id, index: i, path: sPath, kind,
                    blocking: false, operatorGate: false, clauses: [],
                };
                mi.steps.push(si);
                if (kind === 'gate') {
                    const gs = s as GateStep;
                    si.blocking = BLOCKING_TIMEOUTS.has(gs.on_timeout);
                    si.operatorGate = gs.gate.operator === true;
                    si.clauses = fn_gateClauses(gs.gate, role, mid, s.id, sNode, sPath, si.operatorGate);
                    if (si.blocking) blockedClauses.push(...si.clauses);
                } else if (kind === 'emit') {
                    const ev = (s as EmitStep).emit;
                    fn_addProducer(ev, {
                        kind: 'emit', label: `${role}.${mid}@${s.id}`, base: 'internal',
                        step: sNode, mission: mNode, stepIndex: i, role,
                        roles: [], clauses: blockedClauses.slice(),
                    });
                    edges.push({ kind: 'produces', from: sNode, to: `e:${ev}`, via: 'emit' });
                } else if (kind === 'branch') {
                    const bs = (s as BranchStep).branch;
                    si.ifEvent = bs.if_event;
                    si.then = bs.then;
                    si.elseT = bs.else;
                    fn_addConsumer(bs.if_event, {
                        kind: 'branch', node: sNode, path: `${sPath}.branch.if_event`,
                        label: `${role}.${mid}@${s.id}`, role, mission: mid, step: s.id,
                    });
                    pendingBranches.push({
                        role, srcMission: mNode, srcIdx: i,
                        ifEvent: bs.if_event, then: bs.then, elseT: bs.else, stepId: s.id,
                        elseTaken: (s as BranchStep).on_timeout === 'else',
                    });
                    if (bs.then !== 'standby') {
                        edges.push({ kind: 'activates', from: sNode, to: `m:${role}.${bs.then}`, via: 'then' });
                    }
                    if (typeof bs.else === 'string' && bs.else !== 'standby') {
                        edges.push({ kind: 'activates', from: sNode, to: `m:${role}.${bs.else}`, via: 'else' });
                    }
                }
            }
        }
    }

    // branch exits are activation paths of their target missions
    for (const b of pendingBranches) {
        if (typeof b.then === 'string' && b.then !== 'standby') {
            const tNode = `m:${b.role}.${b.then}`;
            if (missions.has(tNode)) {
                (missions.get(tNode) as MissionInfo).activation.push({
                    kind: 'then', event: b.ifEvent, fromMission: b.srcMission,
                    stepIndex: b.srcIdx, stepId: b.stepId, label: `branch ${b.stepId}`,
                });
            }
        }
        if (b.elseTaken && typeof b.elseT === 'string' && b.elseT !== 'standby') {
            const tNode = `m:${b.role}.${b.elseT}`;
            if (missions.has(tNode)) {
                (missions.get(tNode) as MissionInfo).activation.push({
                    kind: 'else', fromMission: b.srcMission,
                    stepIndex: b.srcIdx, stepId: b.stepId, label: `branch ${b.stepId}`,
                });
            }
        }
    }

    /* ---- phases, the op end rule, serves declarations ----------------- */

    (p_op.phases ?? []).forEach((ph, i) => {
        const phNode = `ph:${ph.id}`;
        nodes.set(phNode, { id: phNode, kind: 'phase', label: `phase ${ph.id}`, path: `phases[${i}]` });
        if (typeof ph.enter_on === 'string') {
            fn_addConsumer(ph.enter_on, {
                kind: 'enter_on', node: phNode, path: `phases[${i}].enter_on`,
                label: `phases[${i}].enter_on`,
            });
        }
    });
    if (p_op.end !== undefined) {
        const eNode = 'end';
        nodes.set(eNode, { id: eNode, kind: 'end', label: 'operation end', path: 'end' });
        const on = p_op.end.on;
        endOnEvents.forEach((name, i) => {
            const pth = Array.isArray(on) ? `end.on[${i}]` : 'end.on';
            fn_addConsumer(name, {
                kind: 'end', node: eNode, path: pth, label: 'end.on',
            });
        });
    }
    // P4B-08 — an event that serves a target class is consumed by the
    // serve-marking machinery: it is never "declared but unused" (LIV-007).
    for (const [name, d] of Object.entries(p_op.events ?? {})) {
        if (d.serves !== undefined) {
            fn_addConsumer(name, {
                kind: 'serve', node: `e:${name}`, path: `events.${name}.serves`,
                label: `events.${name}.serves`,
            });
        }
    }

    /* ---- unconditional producers for every referenced name ------------
     * Emits were registered during the step walk; this pass adds the
     * producers that need no doc position, in a deterministic order —
     * an event left with no producer at all is what LIV-001 reports.   */

    const anyOfClause = (names: string[]): EventTerm[][] =>
        [names.map((e) => ({ event: e }))];

    for (const name of [...events].sort()) {
        const list = producers.get(name) ?? [];
        producers.set(name, list);
        if (name === 'op.start') {
            list.push({ kind: 'start', label: 'op.start', base: 'internal', roles: [], clauses: [] });
        } else if (name === 'op.complete') {
            list.push({ kind: 'system', label: 'operation complete', base: 'internal', roles: [], clauses: [] });
        } else if (name === 'sys.peer_lost' || name === 'sys.peer_back') {
            if (hasPeers) {
                // a peer is lost only on a fault — live, never guaranteed
                list.push({ kind: 'system', label: 'fleet presence', base: 'external', roles: [], clauses: [] });
            }
        } else if (name === 'sys.phase_entered') {
            if (enterOnEvents.length > 0) {
                list.push({ kind: 'system', label: "a phase's enter_on", base: 'internal', roles: [], clauses: anyOfClause(enterOnEvents) });
            }
        } else if (name === 'sys.op_end') {
            if (endOnEvents.length > 0) {
                list.push({ kind: 'system', label: 'the end rule', base: 'internal', roles: [], clauses: anyOfClause(endOnEvents) });
            }
        } else if (name.startsWith('sys.target_')) {
            if (targetDeclared.length > 0) {
                list.push({ kind: 'system', label: 'world-model detection', base: 'internal', roles: [], clauses: anyOfClause(targetDeclared) });
            }
        } else if (name.startsWith('sys.alloc.')) {
            if (hasAllocate) {
                list.push({ kind: 'system', label: 'allocated template', base: 'internal', roles: [], clauses: [] });
            }
        } else if (name === 'sys.approval') {
            if (hasApproval) {
                list.push({ kind: 'system', label: 'approval grant', base: 'operator', roles: [], clauses: [] });
            }
        }
        if (RE_V1_EVENT.test(name)) {
            list.push({ kind: 'v1', label: 'v1 unit', base: 'external', roles: [], clauses: [] });
        }
        if (declared.has(name)) {
            const mroles = fn_moduleRoles(name);
            if (mroles !== null) {
                list.push({
                    kind: 'module', label: `module event '${name}'`, base: 'external',
                    roles: mroles, clauses: [],
                });
            }
            list.push({ kind: 'operator', label: 'GCS fire (1086)', base: 'operator', roles: [], clauses: [] });
        }
        if (list.length === 0) producers.delete(name);   // no producer at all
    }

    const roleBound = new Map<string, number>();
    for (const [r, units] of Object.entries(ctx.binding ?? {})) {
        if (Array.isArray(units) && units.length > 0) roleBound.set(r, units.length);
    }
    return {
        nodes, edges, producers, consumers, missions, events, declared, roleMax, roleMin, roleBound,
    };
}

/* ------------------------------------------------------------------ *
 *  The least fixed point                                               *
 * ------------------------------------------------------------------ */

const RANK = STRENGTH_ORDER;

function fn_weakest(a: EventStrength, b: EventStrength): EventStrength {
    return RANK[a] <= RANK[b] ? a : b;
}

/**
 * Vehicles of `role` that can produce `name` under the current
 * fixed-point state: a viable emit (or an attributed module advert)
 * means every vehicle of the role produces it — `n` counts distinct
 * vehicles, not missions. The fleet counted is the units actually bound
 * (ctx.binding), else the role's MINIMUM count — the smallest fleet the
 * op lets the operator deploy, never the hoped-for maximum. Exported
 * for the LIV-006 role/count checks.
 */
export function fn_roleFleet(g: EventGraph, role: string): number {
    return g.roleBound.get(role) ?? g.roleMin.get(role) ?? 0;
}

export function fn_roleVehicles(g: EventGraph, l: EventLiveness, name: string, role: string): number {
    let count = 0;
    for (const p of g.producers.get(name) ?? []) {
        if (p.kind === 'emit' && p.role === role) {
            const r = l.reach.get(p.mission as string);
            if (r !== undefined && r[p.stepIndex as number] !== undefined) {
                count = Math.max(count, fn_roleFleet(g, role));
            }
        } else if (p.kind === 'module' && p.roles.includes(role)) {
            count = Math.max(count, fn_roleFleet(g, role));
        }
    }
    return count;
}

/**
 * One cond term's satisfiability under a fixed-point state: its event
 * is live (any strength — an operator fire still releases it) AND, when
 * the term pins a role/count, enough vehicles of that role can produce
 * it. Exported for LIV-005/LIV-006.
 */
export function fn_eventTermViable(g: EventGraph, l: EventLiveness, t: EventTerm): boolean {
    if (!l.events.has(t.event)) return false;
    if (t.from === undefined) return true;
    const need = t.n === 'all' ? 1 : (t.n ?? 1);
    return fn_roleVehicles(g, l, t.event, t.from) >= need;
}

/**
 * The spec's least fixed point: live = {op.start} ∪ external ∪
 * operator-marked, iterated until no change. Producers, mission
 * activation and step reachability all live on the same 3-level
 * lattice and only grow, so iteration order cannot change the result.
 */
export function fn_eventLiveness(p_graph: EventGraph): EventLiveness {
    const g = p_graph;
    const l: EventLiveness = {
        events: new Map<string, EventStrength>(),
        missions: new Map<string, EventStrength>(),
        reach: new Map<string, (EventStrength | undefined)[]>(),
    };

    const bump = (m: Map<string, EventStrength>, k: string, v: EventStrength): boolean => {
        const cur = m.get(k);
        if (cur !== undefined && RANK[cur] >= RANK[v]) return false;
        m.set(k, v);
        return true;
    };

    // a cond term holds when its event is live AND the role/count
    // restriction has enough producing vehicles
    const termOk = (t: EventTerm): boolean => fn_eventTermViable(g, l, t);
    // a clause releases on its best viable term (single-term clauses
    // model all_of; multi-term clauses model any_of)
    const clauseStrength = (clause: EventTerm[]): EventStrength | undefined => {
        let best: EventStrength | undefined;
        for (const t of clause) {
            if (!termOk(t)) continue;
            const s = l.events.get(t.event) as EventStrength;
            if (best === undefined || RANK[s] > RANK[best]) best = s;
        }
        return best;
    };

    let changed = true;
    // strengths only rise — the cap is far past the theoretical bound
    for (let guard = 0; changed && guard < 10000; ++guard) {
        changed = false;

        // pass 1 — mission activation: best available path
        for (const [mNode, mi] of g.missions) {
            let best: EventStrength | undefined;
            for (const ap of mi.activation) {
                let s: EventStrength | undefined;
                if (ap.kind === 'trigger') {
                    s = ap.event !== undefined ? l.events.get(ap.event) : ap.base;
                } else {
                    const r = l.reach.get(ap.fromMission as string);
                    s = r !== undefined ? r[ap.stepIndex as number] : undefined;
                    if (s !== undefined && ap.kind === 'then' && ap.event !== undefined) {
                        const es = l.events.get(ap.event);
                        s = es === undefined ? undefined : fn_weakest(s, es);
                    }
                }
                if (s !== undefined && (best === undefined || RANK[s] > RANK[best])) best = s;
            }
            if (best !== undefined) changed = bump(l.missions, mNode, best) || changed;
        }

        // pass 2 — step reachability: activation + every blocking gate
        // before the step must be releasable. A 'continue' gate never
        // blocks; a time_at/arrive_at gate has no event clause at all.
        for (const [mNode, mi] of g.missions) {
            const arr: (EventStrength | undefined)[] = new Array(mi.steps.length);
            let cur = l.missions.get(mNode);
            for (let i = 0; i < mi.steps.length; ++i) {
                arr[i] = cur;
                const si = mi.steps[i];
                if (si.kind === 'gate' && si.blocking && cur !== undefined) {
                    for (const clause of si.clauses) {
                        const c = clauseStrength(clause);
                        if (c === undefined) {
                            cur = undefined;
                            break;
                        }
                        cur = fn_weakest(cur, c);
                    }
                }
            }
            l.reach.set(mNode, arr);
        }

        // pass 3 — event strengths from viable producers
        for (const [name, plist] of g.producers) {
            for (const p of plist) {
                let s: EventStrength | undefined;
                if (p.kind === 'emit') {
                    const r = l.reach.get(p.mission as string);
                    s = r !== undefined ? r[p.stepIndex as number] : undefined;
                } else {
                    s = p.base;
                    for (const clause of p.clauses) {
                        const c = clauseStrength(clause);
                        if (c === undefined) {
                            s = undefined;
                            break;
                        }
                        s = fn_weakest(s, c);
                    }
                }
                if (s !== undefined) changed = bump(l.events, name, s) || changed;
            }
        }
    }

    return l;
}

/**
 * The P5-03 / P5-05 contract — the fixed-point strength of every event
 * that can ever occur: 'internal' | 'external' | 'operator'. Names
 * absent from the map can never be produced.
 */
export function fn_liveEventStrengths(p_graph: EventGraph): Map<string, EventStrength> {
    return fn_eventLiveness(p_graph).events;
}
