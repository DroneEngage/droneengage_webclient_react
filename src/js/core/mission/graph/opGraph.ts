/**
 * TASK-SG-01 — opGraph: the STATIC operation graph (de.opgraph/1).
 *
 * fn_opGraph(op, packagesByRole, ctx) projects a de.operation/2 document
 * onto a pure topology — no coordinates, no layout. It is the "possible
 * paths" half of the Mission Story Graph (Phase SG): built once from the
 * op document plus the compiled per-role packages, saved keyed by
 * op_hash so a viewer can draw the plan without the op loaded.
 *
 *   nodes — 'role/mission[/step]' ids ('@op' and '@phase:<id>' are the
 *           only exceptions, '@' cannot collide with doc identifiers):
 *     role      one per declared role (+ mission-library-only roles)
 *     phase     one per op.phases entry, `missions` lists membership
 *     mission   trigger/priority/end/approval/sensor/template, `phase`
 *               (first claiming phase) and `seq` = the compiled segment
 *               range when a package is supplied
 *     nav       consecutive plain nav steps grouped into ONE node —
 *               `steps` lists the member ids, `seq` spans them
 *     set / do  a set or do step (breaks a nav run)
 *     gate      waits (event/all_of/any_of terms with doc paths),
 *               timeout, on_timeout, blocking, operator flag
 *     emit      the produced event
 *     branch    if_event + then/else (+ else_taken: only an 'else'
 *               on_timeout actually reaches it)
 *     approval  a step carrying an approval-gated action
 *     generator a `pattern` step (compile-time expansion — its expanded
 *               manifest rows keep the parent step id) or a template
 *               mission's `gen` body (id '<role>/<mid>/gen' — runtime
 *               'gen:*' manifest/journal steps resolve to it)
 *   Every step-level node carries `step` + `seq` = [from,to] over the
 *   compiled manifest rows (row.seq ?? row.at_seq — the same numbers the
 *   1087 plan reply reports as `s` and journals join by `st`), so a
 *   mission/step/seq observation maps straight onto a node id.
 *
 *   edges — seq (mission entry + step order), trigger (emit -> consumer:
 *           trigger/gate/branch, cross-role, with event + liveness +
 *           the consumer's doc ref), phase (emit -> phase enter_on),
 *           end (emit -> op end rule), branch (then/else exits),
 *           preempt (higher-priority mission -> lower, same role),
 *           contingency (step -> its mission on a non-continue timeout)
 *
 *   events  — every referenced event name -> liveness (fixed-point
 *             result, 'dead' when nothing can produce it) + non-emit
 *             producer labels (op.start, module adverts, GCS fire)
 *   cycles  — LIV-003 deadlock findings passed in via ctx.findings
 *
 * Pure module — no DOM, no network, no clock; the input is never
 * mutated and the same input yields canonical-JSON-equal output
 * (fn_canonicalJson), so a stored de.opgraph row is stable across
 * rebuilds.
 */

import { PHASE1_EVENT_NAMES } from '../capabilities.stub';
import { fn_registryEntry, fn_registryEventNames, type CapRegistry } from '../capRegistry';
import type { UnitCapabilities } from '../capTypes';
import { fn_missionIsSensor } from '../validate';
import { fn_canonicalJson } from '../canonicalJson';
import { fn_runOpHash } from '../runOpHash';
import type { Finding, VerifyCtx } from '../verify/types';
import {
    fn_eventGraph, fn_eventLiveness, type EventStrength,
} from '../verify/eventGraph';
import {
    OP_EVENT_NAMES, SYS_EVENT_PAYLOADS,
    type AllocSpec, type Approval, type BranchStep, type CondTerm, type DoStep,
    type EmitStep, type GateStep, type Mission, type NavStep, type OperationEnd,
    type Operation, type Package, type PatternStep, type PerceiveStep, type Role, type RoleCount,
    type SetStep, type Step, type StepAction, type TimeGate,
} from '../types';

/* ------------------------------------------------------------------ *
 *  de.opgraph/1 — the persisted shape                                  *
 * ------------------------------------------------------------------ */

export const OPGRAPH_SCHEMA = 'de.opgraph/1';
/** graph generator version — bump when the node/edge vocabulary changes. */
export const OPGRAPH_GEN = 1;

/** node id of the operation root (edge target for the op end rule). */
export const OPGRAPH_OP_NODE = '@op';
/** node id prefix for phases. */
export const OPGRAPH_PHASE_PREFIX = '@phase:';
/** step id of the generator node of a template mission. */
export const OPGRAPH_GEN_STEP = 'gen';

export type OpNodeKind =
    | 'op' | 'role' | 'phase' | 'mission'
    | 'nav' | 'set' | 'do' | 'gate' | 'emit' | 'branch' | 'approval' | 'generator';

export type OpEdgeKind =
    | 'seq' | 'trigger' | 'branch' | 'preempt' | 'contingency' | 'phase' | 'end';

/** normalized mission trigger — 'op.start' | 'manual' | 'event'. */
export interface OpTrigger {
    type: 'op.start' | 'manual' | 'event';
    event?: string;
    when?: string;
    once_per?: string;
}

/**
 * One waited event term — where the wait lives in the document. `label`
 * is the cycle-path label ('searcher.stage@g2', 'scout.lead.trigger').
 */
export interface OpConsumerRef {
    kind: 'trigger' | 'gate' | 'branch';
    /** doc path of the term ('missions.r.m.steps[2].gate.all_of[0]'). */
    path: string;
    label: string;
    /** the waited event. */
    event: string;
    role?: string;
    mission?: string;
    step?: string;
    step_index?: number;
    /** gate only — which form key holds the term. */
    gate_key?: 'event' | 'all_of' | 'any_of';
    /** index inside an all_of/any_of list. */
    term_index?: number;
    /** cond-term restriction: producer must be in this role. */
    from?: string;
    /** distinct producer vehicles of `from` required ('all' = every bound). */
    n?: number | 'all';
    /** sticky events only — a fact older than this does not release. */
    max_age_s?: number;
}

export interface OpNode {
    id: string;
    kind: OpNodeKind;
    role?: string;
    /** role node fields */
    count?: RoleCount;
    vehicle?: string;
    requires?: string[];
    start?: string;
    layer?: number;
    is_static?: boolean;
    /** phase node fields */
    phase?: string | null;
    enter_on?: string;
    missions?: string[];
    /** mission node fields */
    mission?: string;
    path?: string;
    sensor?: boolean;
    template?: boolean;
    allocate?: AllocSpec;
    trigger?: OpTrigger;
    trigger_wait?: OpConsumerRef;
    priority?: number;
    end?: string;
    approval?: Approval;
    activation?: EventStrength;
    steps?: number;
    /** step-level node fields */
    step?: string;
    /** op node only — the operation end rule. */
    end_rule?: OperationEnd;
    /** nav group: member step ids in order. */
    group?: string[];
    step_index?: number;
    /** [from,to] over the compiled package manifest rows (s). */
    seq?: [number, number];
    /** sorted unique manifest kinds of the covered rows (k). */
    kinds?: string[];
    /** gate fields */
    waits?: OpConsumerRef[];
    timeout?: number;
    on_timeout?: string;
    blocking?: boolean;
    operator?: boolean;
    time_at?: TimeGate;
    arrive_at?: TimeGate;
    /** emit field */
    event?: string;
    /** branch fields */
    if_event?: string;
    then?: string;
    else?: string;
    else_taken?: boolean;
    /** approval fields — the gated actions on the step. */
    actions?: StepAction[];
    /** do/set node fields — the capability action / set kind. */
    do?: string;
    set?: string;
    /** generator fields */
    gen?: { type: string; src: 'pattern' | 'template'; params?: Record<string, unknown> };
    /** template generator: each_point action ids gated by an approval. */
    gated_actions?: string[];
    /** pattern generator: the geometric tags of its expanded items. */
    subs?: string[];
}

export interface OpEdge {
    kind: OpEdgeKind;
    /** source node id. */
    from: string;
    /** target node id. */
    to: string;
    /** trigger/phase/end edges: the event carried. */
    event?: string;
    /** fixed-point liveness of the event; 'dead' = never produced. */
    liveness?: EventStrength | 'dead';
    /** branch: 'then' | 'else'; contingency: the on_timeout value. */
    via?: string;
    /** trigger edges: the consumer's doc ref. */
    consumer?: OpConsumerRef;
    /** consumer endpoint: doc path + display label (all event edges). */
    path?: string;
    label?: string;
    /** the event sits on a LIV-003 deadlock cycle. */
    cycle?: boolean;
    cycle_msg?: string;
}

export interface OpGraphEvent {
    liveness: EventStrength | 'dead';
    /** non-emit producer labels in declaration order. */
    sources: string[];
}

export interface OpGraph {
    schema: typeof OPGRAPH_SCHEMA;
    /** generator version (OPGRAPH_GEN). */
    gen: number;
    op: string;
    op_hash: string;
    nodes: OpNode[];
    edges: OpEdge[];
    /** every referenced event name -> liveness + non-emit sources. */
    events: Record<string, OpGraphEvent>;
    /** LIV-003 cycles: {events, msg} straight from ctx.findings. */
    cycles: { events: string[]; msg: string }[];
}

/** verify context plus the findings the cycles read (LIV-003). */
export interface OpGraphCtx extends VerifyCtx {
    findings?: Finding[];
    /**
     * MP-0437/D10 — the deploy's bound input values; the graph's
     * op_hash resolves the run identity with them so it matches the
     * hash the compiled packages carry.
     */
    inputs?: Record<string, unknown>;
}

/** node id of mission <mid> on <role>. */
export function fn_opNodeMission(p_role: string, p_mission: string): string {
    return `${p_role}/${p_mission}`;
}

/** node id of step <step> of mission <mid> on <role>. */
export function fn_opNodeStep(p_role: string, p_mission: string, p_step: string): string {
    return `${p_role}/${p_mission}/${p_step}`;
}

/* ------------------------------------------------------------------ *
 *  Small helpers                                                      *
 * ------------------------------------------------------------------ */

/** 'op.start' | 'manual' | 'event' + the event name — same rule as opStore. */
export function fn_opTrigger(p_trigger: Mission['trigger']): OpTrigger {
    if (p_trigger === 'op.start') return { type: 'op.start' };
    if (p_trigger === undefined || p_trigger === null || p_trigger === 'manual') {
        return { type: 'manual' };
    }
    if (typeof p_trigger === 'object') {
        const ev = p_trigger.event;
        if (ev === 'op.start') return { type: 'op.start' };
        const t: OpTrigger = { type: 'event', event: typeof ev === 'string' ? ev : '' };
        if (p_trigger.when !== undefined) t.when = p_trigger.when;
        if (p_trigger.once_per !== undefined) t.once_per = p_trigger.once_per;
        return t;
    }
    return { type: 'event', event: p_trigger };
}

/** step kind for the graph — mirrors verify/eventGraph.fn_stepKind. */
function fn_stepKind(s: Step): 'nav' | 'set' | 'gate' | 'emit' | 'branch' | 'do' | 'pattern' {
    if ((s as GateStep).gate !== undefined) return 'gate';
    if ((s as EmitStep).emit !== undefined) return 'emit';
    if ((s as BranchStep).branch !== undefined) return 'branch';
    if ((s as SetStep).set !== undefined) return 'set';
    if ((s as DoStep).do !== undefined) return 'do';
    // MP-0215 — a perceive step dispatches perceive.configure like a do
    if ((s as PerceiveStep).perceive !== undefined) return 'do';
    if ((s as PatternStep).pattern !== undefined) return 'pattern';
    return 'nav';
}

/** a StepAction carrying an operator approval (default 'auto'). */
function fn_gatedAction(a: StepAction): boolean {
    return a.approval !== undefined && a.approval !== 'auto';
}

interface SeqAcc {
    from: number;
    to: number;
    kinds: Set<string>;
    subs: Set<string>;
}

/**
 * mission/step -> seq range over the package manifest rows. A row's
 * position is row.seq ?? row.at_seq (an anchored emit/action reports
 * the seq of the FC item that triggers it — the same `s` a 1087 plan
 * reply and a journal row carry).
 */
function fn_seqIndex(p_packages?: Record<string, Package>): Map<string, SeqAcc> {
    const acc = new Map<string, SeqAcc>();
    for (const pkg of Object.values(p_packages ?? {})) {
        for (const row of pkg?.manifest ?? []) {
            if (row === null || typeof row !== 'object') continue;
            const seq = row.seq ?? row.at_seq;
            if (typeof seq !== 'number' || typeof row.mission !== 'string'
                || typeof row.step !== 'string') continue;
            const key = `${pkg.role}/${row.mission}/${row.step}`;
            let a = acc.get(key);
            if (a === undefined) {
                a = { from: seq, to: seq, kinds: new Set(), subs: new Set() };
                acc.set(key, a);
            }
            if (seq < a.from) a.from = seq;
            if (seq > a.to) a.to = seq;
            if (typeof row.kind === 'string') a.kinds.add(row.kind);
            const sub = row.sub;
            if (typeof sub === 'string') a.subs.add(sub);
        }
    }
    return acc;
}

/* ------------------------------------------------------------------ *
 *  The graph                                                          *
 * ------------------------------------------------------------------ */

/**
 * Build the static op graph. `p_packages` is role -> compiled package
 * (compileOperation output); omit it for the topology-only form (no seq
 * ranges). `p_ctx` rides into fn_eventGraph (binding/registries feed
 * module producers) and carries verifier findings for the LIV-003
 * cycle marks.
 */
export function fn_opGraph(p_op: Operation, p_packages?: Record<string, Package>,
    p_ctx?: OpGraphCtx): OpGraph {
    const ctx = p_ctx ?? {};
    const g = fn_eventGraph(p_op, ctx);
    const live = fn_eventLiveness(g);
    const c_seq = fn_seqIndex(p_packages);

    /* ---- LIV-003 cycle marks (same extraction the Flow tab does) ---- */

    const c_cycleMsg = new Map<string, string>();
    const cycles: { events: string[]; msg: string }[] = [];
    for (const f of ctx.findings ?? []) {
        if (f.rule !== 'LIV-003') continue;
        const evs = Array.isArray(f.data?.events) ? ((f.data?.events) as unknown[]).filter(
            (e): e is string => typeof e === 'string') : [];
        cycles.push({ events: evs, msg: f.msg });
        for (const ev of evs) if (!c_cycleMsg.has(ev)) c_cycleMsg.set(ev, f.msg);
    }

    /* ---- nodes ------------------------------------------------------- */

    const nodes: OpNode[] = [];
    const edges: OpEdge[] = [];
    /** consumer doc path -> ref (trigger edges carry it). */
    const c_refs = new Map<string, OpConsumerRef>();

    const c_end = p_op.end;
    const opNode: OpNode = { id: OPGRAPH_OP_NODE, kind: 'op' };
    if (c_end !== undefined) {
        opNode.end_rule = JSON.parse(JSON.stringify(c_end)) as OperationEnd;
    }
    nodes.push(opNode);

    const c_roles = p_op.roles ?? {};
    const c_libs = p_op.missions ?? {};
    const c_roleNames = Object.keys(c_roles);
    for (const r of Object.keys(c_libs)) {
        if (!c_roleNames.includes(r)) c_roleNames.push(r);
    }
    for (const role of c_roleNames) {
        const def: Role | undefined = c_roles[role];
        const rn: OpNode = { id: role, kind: 'role', role };
        if (def !== undefined && def !== null) {
            if (def.count !== undefined) rn.count = def.count;
            if (def.vehicle !== undefined) rn.vehicle = def.vehicle;
            if (Array.isArray(def.requires)) rn.requires = [...def.requires];
            if (def.start !== undefined) rn.start = def.start;
            if (def.layer !== undefined) rn.layer = def.layer;
        }
        rn.is_static = def?.vehicle === 'static';
        nodes.push(rn);
    }

    const c_phaseOf = new Map<string, string>();
    for (const ph of p_op.phases ?? []) {
        if (ph === null) continue;
        const pn: OpNode = {
            id: `${OPGRAPH_PHASE_PREFIX}${ph.id}`, kind: 'phase', phase: ph.id,
            missions: [...(ph.missions ?? [])],
        };
        if (typeof ph.enter_on === 'string') pn.enter_on = ph.enter_on;
        nodes.push(pn);
        for (const m of ph.missions ?? []) {
            if (!c_phaseOf.has(m)) c_phaseOf.set(m, ph.id);
        }
    }

    for (const role of c_roleNames) {
        const lib = c_libs[role] ?? {};
        for (const [mid, m] of Object.entries(lib)) {
            if (m === null || typeof m !== 'object') continue;
            const mPath = `missions.${role}.${mid}`;
            const mNode = fn_opNodeMission(role, mid);
            const trig = fn_opTrigger(m.trigger);
            const pkg: Package | undefined = p_packages?.[role];
            const seg = (pkg?.missions ?? {})[mid];
            const mn: OpNode = {
                id: mNode, kind: 'mission', role, mission: mid, path: mPath,
                sensor: fn_missionIsSensor(m),
                template: m.gen !== undefined,
                trigger: trig,
                priority: typeof m.priority === 'number' ? m.priority : 0,
                steps: Array.isArray(m.steps) ? m.steps.length : 0,
                phase: c_phaseOf.get(mid) ?? null,
            };
            if (m.allocate !== undefined) mn.allocate = m.allocate;
            if (m.end !== undefined) mn.end = m.end;
            if (m.approval !== undefined) mn.approval = m.approval;
            const act = live.missions.get(`m:${role}.${mid}`);
            if (act !== undefined) mn.activation = act;
            if (seg !== undefined && 'segment' in seg) {
                mn.seq = [seg.segment.start, seg.segment.end];
            }
            if (trig.type === 'event' && typeof trig.event === 'string' && trig.event !== '') {
                const ref: OpConsumerRef = {
                    kind: 'trigger', path: `${mPath}.trigger`, event: trig.event,
                    label: `${role}.${mid}.trigger`, role, mission: mid,
                };
                mn.trigger_wait = ref;
                c_refs.set(ref.path, ref);
            }
            nodes.push(mn);

            if (m.gen !== undefined) {
                const genNode: OpNode = {
                    id: fn_opNodeStep(role, mid, OPGRAPH_GEN_STEP), kind: 'generator',
                    role, mission: mid, path: `${mPath}.gen`,
                    step: OPGRAPH_GEN_STEP,
                    gen: {
                        type: m.gen.type, src: 'template',
                        ...(m.gen.params !== undefined
                            ? { params: JSON.parse(JSON.stringify(m.gen.params)) as Record<string, unknown> }
                            : {}),
                    },
                };
                const gated = (m.each_point?.actions ?? []).filter(fn_gatedAction)
                    .map((a) => a.do);
                if (gated.length > 0) genNode.gated_actions = gated;
                nodes.push(genNode);
                edges.push({ kind: 'seq', from: mNode, to: genNode.id });
            }

            /* -- steps: step-level nodes + seq edges ------------------- */

            const steps = Array.isArray(m.steps) ? m.steps : [];
            /** first node id of the current nav run — consecutive plain navs merge. */
            let navRun: OpNode | null = null;
            let prev: OpNode | null = null;
            const closeNav = (): void => { navRun = null; };
            const pushSeq = (n: OpNode): void => {
                nodes.push(n);
                edges.push({ kind: 'seq', from: prev?.id ?? mNode, to: n.id });
                prev = n;
            };
            const seqOf = (stepId: string): SeqAcc | undefined =>
                c_seq.get(`${role}/${mid}/${stepId}`);
            const applySeq = (n: OpNode, acc: SeqAcc | undefined): void => {
                if (acc === undefined) return;
                n.seq = [acc.from, acc.to];
                if (acc.kinds.size > 0) n.kinds = [...acc.kinds].sort();
                if (acc.subs.size > 0) n.subs = [...acc.subs].sort();
            };

            for (let i = 0; i < steps.length; ++i) {
                const s = steps[i];
                if (s === null || typeof s !== 'object') continue;
                const sPath = `${mPath}.steps[${i}]`;
                const label = `${role}.${mid}@${s.id}`;
                const kind = fn_stepKind(s);
                const approvals = kind === 'nav'
                    ? ((s as NavStep).actions ?? []).filter(fn_gatedAction) : [];

                if (kind === 'nav' && approvals.length === 0) {
                    // a plain nav step joins the open nav run
                    if (navRun !== null) {
                        (navRun.group as string[]).push(s.id);
                        const acc = seqOf(s.id);
                        if (acc !== undefined) {
                            if (navRun.seq === undefined) navRun.seq = [acc.from, acc.to];
                            else {
                                if (acc.from < navRun.seq[0]) navRun.seq[0] = acc.from;
                                if (acc.to > navRun.seq[1]) navRun.seq[1] = acc.to;
                            }
                            for (const k of acc.kinds) {
                                if (navRun.kinds === undefined) navRun.kinds = [];
                                if (!navRun.kinds.includes(k)) navRun.kinds.push(k);
                            }
                            navRun.kinds?.sort();
                        }
                        continue;
                    }
                    const n: OpNode = {
                        id: fn_opNodeStep(role, mid, s.id), kind: 'nav', role, mission: mid,
                        path: sPath, step: s.id, step_index: i, group: [s.id],
                    };
                    applySeq(n, seqOf(s.id));
                    navRun = n;
                    pushSeq(n);
                    continue;
                }
                closeNav();

                if (kind === 'gate') {
                    const gs = s as GateStep;
                    const n: OpNode = {
                        id: fn_opNodeStep(role, mid, s.id), kind: 'gate', role, mission: mid,
                        path: sPath, step: s.id, step_index: i,
                        timeout: gs.timeout, on_timeout: gs.on_timeout,
                    };
                    const waits: OpConsumerRef[] = [];
                    const gate = gs.gate;
                    if (typeof gate.event === 'string') {
                        const ref: OpConsumerRef = {
                            kind: 'gate', event: gate.event, path: `${sPath}.gate.event`,
                            label, role, mission: mid, step: s.id, step_index: i,
                            gate_key: 'event',
                        };
                        if (gate.max_age_s !== undefined) ref.max_age_s = gate.max_age_s;
                        waits.push(ref);
                    }
                    for (const key of ['all_of', 'any_of'] as const) {
                        const terms = Array.isArray(gate[key]) ? (gate[key] as CondTerm[]) : [];
                        for (let j = 0; j < terms.length; ++j) {
                            const t = terms[j];
                            const ev = typeof t === 'string' ? t : t?.event;
                            if (typeof ev !== 'string' || ev === '') continue;
                            const ref: OpConsumerRef = {
                                kind: 'gate', event: ev, path: `${sPath}.gate.${key}[${j}]`,
                                label, role, mission: mid, step: s.id, step_index: i,
                                gate_key: key, term_index: j,
                            };
                            if (typeof t === 'object' && t !== null) {
                                if (t.from !== undefined) ref.from = t.from;
                                if (t.n !== undefined) ref.n = t.n;
                                if (t.max_age_s !== undefined) ref.max_age_s = t.max_age_s;
                            }
                            waits.push(ref);
                        }
                    }
                    if (waits.length > 0) n.waits = waits;
                    for (const w of waits) c_refs.set(w.path, w);
                    if (gate.operator === true) n.operator = true;
                    if (gate.time_at !== undefined) n.time_at = gate.time_at;
                    if (gate.arrive_at !== undefined) n.arrive_at = gate.arrive_at;
                    const mi = g.missions.get(`m:${role}.${mid}`);
                    n.blocking = mi?.steps[i]?.blocking ?? false;
                    applySeq(n, seqOf(s.id));
                    pushSeq(n);
                    if (gs.on_timeout !== 'continue') {
                        edges.push({
                            kind: 'contingency', from: n.id, to: mNode, via: gs.on_timeout,
                        });
                    }
                    continue;
                }

                if (kind === 'branch') {
                    const bs = s as BranchStep;
                    const elseTaken = bs.on_timeout === 'else';
                    const n: OpNode = {
                        id: fn_opNodeStep(role, mid, s.id), kind: 'branch', role, mission: mid,
                        path: sPath, step: s.id, step_index: i,
                        if_event: bs.branch.if_event, then: bs.branch.then,
                        timeout: bs.timeout, on_timeout: bs.on_timeout,
                        else_taken: elseTaken,
                    };
                    if (bs.branch.else !== undefined) n.else = bs.branch.else;
                    if (typeof bs.branch.if_event === 'string' && bs.branch.if_event !== '') {
                        const ref: OpConsumerRef = {
                            kind: 'branch', path: `${sPath}.branch.if_event`,
                            event: bs.branch.if_event,
                            label, role, mission: mid, step: s.id, step_index: i,
                        };
                        n.waits = [ref];
                        c_refs.set(ref.path, ref);
                    }
                    applySeq(n, seqOf(s.id));
                    pushSeq(n);
                    if (typeof bs.branch.then === 'string' && bs.branch.then !== 'standby'
                        && (c_libs[role] ?? {})[bs.branch.then] !== undefined) {
                        edges.push({
                            kind: 'branch', from: n.id,
                            to: fn_opNodeMission(role, bs.branch.then), via: 'then',
                        });
                    }
                    if (elseTaken && typeof bs.branch.else === 'string' && bs.branch.else !== 'standby'
                        && (c_libs[role] ?? {})[bs.branch.else] !== undefined) {
                        edges.push({
                            kind: 'branch', from: n.id, to: fn_opNodeMission(role, bs.branch.else), via: 'else',
                        });
                    }
                    if (bs.on_timeout !== 'else') {
                        edges.push({
                            kind: 'contingency', from: n.id, to: mNode, via: bs.on_timeout,
                        });
                    }
                    continue;
                }

                if (kind === 'emit') {
                    const n: OpNode = {
                        id: fn_opNodeStep(role, mid, s.id), kind: 'emit', role, mission: mid,
                        path: sPath, step: s.id, step_index: i,
                        event: (s as EmitStep).emit,
                    };
                    applySeq(n, seqOf(s.id));
                    pushSeq(n);
                    continue;
                }

                if (kind === 'pattern') {
                    const ps = s as PatternStep;
                    const n: OpNode = {
                        id: fn_opNodeStep(role, mid, s.id), kind: 'generator', role, mission: mid,
                        path: sPath, step: s.id, step_index: i,
                        gen: { type: ps.pattern, src: 'pattern' },
                    };
                    applySeq(n, seqOf(s.id));
                    pushSeq(n);
                    continue;
                }

                if (kind === 'do') {
                    const ps = s as PerceiveStep;
                    const ds = s as DoStep;
                    const n: OpNode = {
                        id: fn_opNodeStep(role, mid, s.id), kind: 'do', role, mission: mid,
                        path: sPath, step: s.id, step_index: i,
                        do: ps.perceive !== undefined ? 'perceive.configure' : ds.do,
                    };
                    applySeq(n, seqOf(s.id));
                    pushSeq(n);
                    continue;
                }

                if (kind === 'set') {
                    const ss = s as SetStep;
                    const n: OpNode = {
                        id: fn_opNodeStep(role, mid, s.id), kind: 'set', role, mission: mid,
                        path: sPath, step: s.id, step_index: i, set: ss.set,
                    };
                    applySeq(n, seqOf(s.id));
                    pushSeq(n);
                    continue;
                }

                // nav step carrying an approval-gated action -> approval node
                const n: OpNode = {
                    id: fn_opNodeStep(role, mid, s.id), kind: 'approval', role, mission: mid,
                    path: sPath, step: s.id, step_index: i,
                    actions: (s as NavStep).actions ?? [],
                };
                applySeq(n, seqOf(s.id));
                pushSeq(n);
            }
        }
    }

    /* ---- preempt edges: higher priority can preempt lower (same role) - */

    for (const role of c_roleNames) {
        const lib = c_libs[role] ?? {};
        const ids = Object.keys(lib).filter((k) => lib[k] !== null && typeof lib[k] === 'object');
        for (const a of ids) {
            const pa = typeof lib[a].priority === 'number' ? (lib[a].priority as number) : 0;
            for (const b of ids) {
                if (a === b) continue;
                const pb = typeof lib[b].priority === 'number' ? (lib[b].priority as number) : 0;
                if (pa > pb) {
                    edges.push({
                        kind: 'preempt',
                        from: fn_opNodeMission(role, a), to: fn_opNodeMission(role, b),
                    });
                }
            }
        }
    }

    /* ---- events + trigger/phase/end edges ----------------------------- */

    const events: Record<string, OpGraphEvent> = {};
    const strength = (ev: string): EventStrength | 'dead' => live.events.get(ev) ?? 'dead';
    for (const ev of g.events) {
        const sources: string[] = [];
        for (const p of g.producers.get(ev) ?? []) {
            if (p.kind === 'emit') continue;
            if (!sources.includes(p.label)) sources.push(p.label);
        }
        events[ev] = { liveness: strength(ev), sources };
    }

    // node id of a consumer: mission / step / phase / op root
    const consumerNode = (kind: string, role: string | undefined,
        mission: string | undefined, step: string | undefined, node: string): string => {
        if (kind === 'enter_on') return OPGRAPH_PHASE_PREFIX + node.slice(3);
        if (kind === 'end') return OPGRAPH_OP_NODE;
        if (kind === 'trigger') return fn_opNodeMission(role ?? '', mission ?? '');
        return fn_opNodeStep(role ?? '', mission ?? '', step ?? '');
    };

    for (const ev of [...g.events].sort()) {
        const producers = (g.producers.get(ev) ?? []).filter((p) => p.kind === 'emit');
        if (producers.length === 0) continue;
        const c_liveness = strength(ev);
        const c_cycle = c_cycleMsg.has(ev);
        for (const p of producers) {
            // p.mission 'm:<role>.<mid>' / p.step 's:<role>.<mid>.<sid>' —
            // prefix-strip keeps ids with dots intact
            const fromMission = (p.mission ?? '').slice(`m:${p.role}.`.length);
            const fromStep = (p.step ?? '').slice(`s:${p.role}.${fromMission}.`.length);
            const fromNode = fn_opNodeStep(p.role ?? '', fromMission, fromStep);
            for (const c of g.consumers.get(ev) ?? []) {
                if (c.kind === 'serve') continue;
                const e: OpEdge = {
                    kind: c.kind === 'enter_on' ? 'phase' : (c.kind === 'end' ? 'end' : 'trigger'),
                    from: fromNode, to: consumerNode(c.kind, c.role, c.mission, c.step, c.node),
                    event: ev, liveness: c_liveness, path: c.path, label: c.label,
                };
                // mission consumers carry the doc ref; phase/end docks need none
                if (c.kind === 'trigger' || c.kind === 'gate' || c.kind === 'branch') {
                    const ref = c_refs.get(c.path);
                    if (ref !== undefined) e.consumer = ref;
                    else {
                        e.consumer = {
                            kind: c.kind, path: c.path, label: c.label, event: ev,
                            role: c.role, mission: c.mission, step: c.step,
                        };
                    }
                }
                if (c_cycle) {
                    e.cycle = true;
                    e.cycle_msg = c_cycleMsg.get(ev);
                }
                edges.push(e);
            }
        }
    }

    return {
        schema: OPGRAPH_SCHEMA, gen: OPGRAPH_GEN,
        // MP-0437/D10 — the run identity; an op that cannot resolve
        // (work in progress, unbound input) carries no run hash —
        // '' can never false-match a package op_hash
        op: p_op.op, op_hash: fn_graphOpHash(p_op, ctx.inputs),
        nodes, edges, events, cycles,
    };
}

/** the graph's op identity: the run hash, or '' when it cannot resolve. */
function fn_graphOpHash(p_op: Operation, p_inputs?: Record<string, unknown>): string {
    try { return fn_runOpHash(p_op, p_inputs); } catch (e) { return ''; }
}

/** canonical-JSON string of the graph — the stored/persisted form. */
export function fn_opGraphJson(p_graph: OpGraph): string {
    return fn_canonicalJson(p_graph);
}

/**
 * The event vocabulary for pickers: declared + system + op + the module
 * adverts the stub knows + every name the op references. `p_registries`
 * (unit -> a live CapRegistry or a serialized 1089 view) adds the
 * concrete "<ns>.<key>.<verb>" names unit adverts carry — names like
 * phone.sms_go.received no static catalog can list.
 */
export function fn_opEventNames(p_op: Operation, p_graph?: OpGraph,
    p_registries?: Record<string, CapRegistry | UnitCapabilities>): string[] {
    const names = new Set<string>();
    for (const n of Object.keys(p_op.events ?? {})) names.add(n);
    for (const n of Object.keys(SYS_EVENT_PAYLOADS)) names.add(n);
    for (const n of OP_EVENT_NAMES) names.add(n);
    for (const n of PHASE1_EVENT_NAMES) names.add(n);
    for (const n of Object.keys(p_graph?.events ?? {})) names.add(n);
    for (const [unit, raw] of Object.entries(p_registries ?? {})) {
        const reg = fn_registryEntry(raw, unit);
        if (reg === undefined) continue;
        for (const n of fn_registryEventNames(reg)) names.add(n);
    }
    return [...names].sort();
}
