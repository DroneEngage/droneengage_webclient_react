/**
 * TASK-P6-02 — flowLayout: the pure layout model the Flow (swimlane)
 * tab renders (README O3 — deterministic layout, no diagram library).
 *
 * fn_flowLayout(op, opts) projects a validated de.operation/2 document
 * plus the P5-02 event graph onto a lane grid:
 *   - lanes = columns per role (op.roles order, static-vehicle roles
 *     moved last; the view marks them with the SU-05 mast badge)
 *   - rows = phases (P4A-02 display order) plus an 'unphased' row for
 *     missions no phase claims
 *   - a mission block carries name/trigger/priority/end/approval plus
 *     its waited events as input ports and its emitted events as output
 *     ports
 *   - arrows go from an emit port to each consumer port (mission
 *     trigger/gate/branch ports, phase enter_on docks, the end rule),
 *     coloured by the fixed-point liveness; events named by a LIV-003
 *     finding are flagged as cycle members
 *
 * Editing helpers are pure too: fn_flowRemoveConsumer / fn_flowGateInsert
 * / fn_flowNewMission compute the opStore actions a wiring gesture maps
 * to — the view dispatches them, the model never holds document state.
 *
 * Pure module — no DOM, no network, no clock; the input is never
 * mutated and the same input yields the same layout.
 */

import { PHASE1_EVENT_NAMES } from '../capabilities.stub';
import { fn_missionIsSensor } from '../validate';
import type { Finding, VerifyCtx } from '../verify/types';
import {
    fn_eventGraph, fn_eventLiveness, type EventGraph, type EventStrength,
} from '../verify/eventGraph';
import {
    OP_EVENT_NAMES, SYS_EVENT_PAYLOADS,
    type Approval, type CondTerm, type Mission, type Operation, type Role, type RoleCount,
} from '../types';

/* ------------------------------------------------------------------ *
 *  Types                                                              *
 * ------------------------------------------------------------------ */

export type FlowBlockKind = 'flight' | 'sensor' | 'template';

export type FlowTriggerType = 'op.start' | 'manual' | 'event';

/** One waited event's consumer detail — where the term lives in the doc. */
export interface FlowConsumerRef {
    kind: 'trigger' | 'gate' | 'branch';
    /** doc path of the term ('missions.r.m.steps[2].gate.all_of[0]'). */
    path: string;
    /** display label ('sdr_scout.rf_watch@hear'). */
    label: string;
    stepIndex?: number;
    stepId?: string;
    /** gate only — which form key holds the term. */
    gateKey?: 'event' | 'all_of' | 'any_of';
    /** index inside an all_of/any_of list. */
    termIndex?: number;
}

/** One event port on a mission block (in = waited, out = emitted). */
export interface FlowPort {
    /** stable id — also the DOM data-port-id the SVG overlay measures. */
    id: string;
    event: string;
    dir: 'in' | 'out';
    /** in ports: every term of this mission waiting on the event. */
    consumers: FlowConsumerRef[];
    /** out ports: the emitting step ids (step order). */
    steps: string[];
    /** non-emit producer labels ('op.start', "module event 'sdr.signal'", 'GCS fire (1086)'). */
    sources: string[];
    /** liveness strength of the event; 'dead' = can never be produced. */
    liveness: EventStrength | 'dead';
}

export interface FlowBlock {
    role: string;
    mission: string;
    /** doc path 'missions.<role>.<id>'. */
    path: string;
    kind: FlowBlockKind;
    triggerType: FlowTriggerType;
    triggerEvent?: string;
    triggerWhen?: string;
    triggerOncePer?: string;
    priority: number;
    end?: string;
    /** P4B-01 template fields — approval is template-only per the validator. */
    approval?: Approval;
    hasAllocate: boolean;
    steps: number;
    /** activation strength; undefined = never activated. */
    activation: EventStrength | undefined;
    inPorts: FlowPort[];
    outPorts: FlowPort[];
}

export interface FlowCell {
    /** phase id, or null in the unphased row. */
    phase: string | null;
    blocks: FlowBlock[];
}

export interface FlowLane {
    role: string;
    count?: RoleCount;
    vehicle?: string;
    requires: string[];
    start?: string;
    layer?: number;
    /** vehicle 'static' — a mast/fixed unit: sensor palette only (SU-05). */
    isStatic: boolean;
    /** bound unit party ids (deploy draft binding; [] when unknown). */
    bound: string[];
    collapsed: boolean;
    /** blocks hidden by the search filter on this lane. */
    hiddenBySearch: number;
    /** one cell per layout row, same order. */
    cells: FlowCell[];
}

export interface FlowRow {
    /** phase id, or null for the unphased row. */
    phase: string | null;
    enter_on?: string;
    collapsed: boolean;
}

export interface FlowArrow {
    id: string;
    event: string;
    /** output port id of the emit step. */
    fromPort: string;
    fromRole: string;
    fromMission: string;
    fromStep: string;
    /** input port id, or an op-level dock id (fn_flowPortPhase/fn_flowPortEnd). */
    toPort: string;
    toKind: 'trigger' | 'gate' | 'branch' | 'enter_on' | 'end';
    toRole?: string;
    toMission?: string;
    /** display label of the consumer ('searcher.hit.trigger'). */
    toLabel: string;
    /** consumer doc path — where a click lands the selection. */
    path: string;
    /** present only for mission consumers — the detail delete needs. */
    consumer?: FlowConsumerRef;
    /** 'dead' when the event can never be produced (LIV-001 space). */
    liveness: EventStrength | 'dead';
    /** the event sits on a LIV-003 deadlock cycle. */
    inCycle: boolean;
    cycleMsg?: string;
}

export interface FlowLayout {
    rows: FlowRow[];
    lanes: FlowLane[];
    arrows: FlowArrow[];
    /** sorted event vocabulary for the trigger/enter_on pickers. */
    eventNames: string[];
    /** LIV-003 cycles seen in the findings: {events, msg}. */
    cycles: { events: string[]; msg: string }[];
}

export interface FlowLayoutOpts {
    /** verify context — binding + registries feed module producers. */
    ctx?: VerifyCtx;
    /** deploy draft binding (role -> [party]) for the header chips. */
    binding?: Record<string, string[]>;
    /** verifier findings (LIV-003 marks arrows in a deadlock cycle). */
    findings?: Finding[];
    collapsedRoles?: ReadonlySet<string>;
    /** phase ids; '' collapses the unphased row. */
    collapsedPhases?: ReadonlySet<string>;
    /** case-insensitive substring filter over mission ids and event names. */
    search?: string;
}

/* ------------------------------------------------------------------ *
 *  Port ids                                                           *
 * ------------------------------------------------------------------ */

export function fn_flowPortIn(p_role: string, p_mission: string, p_event: string): string {
    return `in:${p_role}.${p_mission}:${p_event}`;
}

export function fn_flowPortOut(p_role: string, p_mission: string, p_event: string): string {
    return `out:${p_role}.${p_mission}:${p_event}`;
}

/** dock port on a phase row header — enter_on consumers land here. */
export function fn_flowPortPhase(p_phase: string, p_event: string): string {
    return `op:enter_on:${p_phase}:${p_event}`;
}

/** dock port in the Operation panel — end.on consumers land here. */
export function fn_flowPortEnd(p_event: string): string {
    return `op:end:${p_event}`;
}

/* ------------------------------------------------------------------ *
 *  Small helpers                                                      *
 * ------------------------------------------------------------------ */

/** 'op.start' | 'manual' | 'event' + the event name — same rule as opStore. */
function fn_triggerOf(p_trigger: Mission['trigger']): { type: FlowTriggerType; event?: string; ref?: { when?: string; once_per?: string } } {
    if (p_trigger === 'op.start') return { type: 'op.start' };
    if (p_trigger === undefined || p_trigger === null || p_trigger === 'manual') return { type: 'manual' };
    if (typeof p_trigger === 'object') {
        const ev = p_trigger.event;
        if (ev === 'op.start') return { type: 'op.start' };
        return { type: 'event', event: typeof ev === 'string' ? ev : '', ref: p_trigger };
    }
    return { type: 'event', event: p_trigger };
}

interface PortBuild {
    inOrder: string[];
    ins: Map<string, FlowPort>;
    outOrder: string[];
    outs: Map<string, FlowPort>;
    /** consumer doc path -> the ref delete/highlight needs. */
    byPath: Map<string, FlowConsumerRef>;
}

/** Walk one mission: waited events -> in ports, emit steps -> out ports. */
function fn_missionPorts(p_role: string, p_mid: string, p_m: Mission): PortBuild {
    const mPath = `missions.${p_role}.${p_mid}`;
    const b: PortBuild = {
        inOrder: [], ins: new Map(), outOrder: [], outs: new Map(), byPath: new Map(),
    };
    const addIn = (p_event: string, p_c: FlowConsumerRef): void => {
        let port = b.ins.get(p_event);
        if (port === undefined) {
            port = {
                id: fn_flowPortIn(p_role, p_mid, p_event), event: p_event,
                dir: 'in', consumers: [], steps: [], sources: [], liveness: 'dead',
            };
            b.ins.set(p_event, port);
            b.inOrder.push(p_event);
        }
        port.consumers.push(p_c);
        b.byPath.set(p_c.path, p_c);
    };
    const addOut = (p_event: string, p_stepId: string): void => {
        let port = b.outs.get(p_event);
        if (port === undefined) {
            port = {
                id: fn_flowPortOut(p_role, p_mid, p_event), event: p_event,
                dir: 'out', consumers: [], steps: [], sources: [], liveness: 'dead',
            };
            b.outs.set(p_event, port);
            b.outOrder.push(p_event);
        }
        port.steps.push(p_stepId);
    };

    const trig = fn_triggerOf(p_m.trigger);
    if (trig.type === 'event' && typeof trig.event === 'string' && trig.event !== '') {
        addIn(trig.event, {
            kind: 'trigger', path: `${mPath}.trigger`, label: `${p_role}.${p_mid}.trigger`,
        });
    }

    const steps = Array.isArray(p_m.steps) ? p_m.steps : [];
    for (let i = 0; i < steps.length; ++i) {
        const s = steps[i];
        if (s === null || typeof s !== 'object') continue;
        const sPath = `${mPath}.steps[${i}]`;
        const label = `${p_role}.${p_mid}@${s.id}`;
        if ((s as { gate?: unknown }).gate !== undefined) {
            const g = (s as { gate: { event?: unknown; all_of?: CondTerm[]; any_of?: CondTerm[] } }).gate;
            if (typeof g.event === 'string') {
                addIn(g.event, {
                    kind: 'gate', path: `${sPath}.gate.event`, label,
                    stepIndex: i, stepId: s.id, gateKey: 'event',
                });
            }
            for (const key of ['all_of', 'any_of'] as const) {
                const terms = Array.isArray(g[key]) ? (g[key] as CondTerm[]) : [];
                for (let j = 0; j < terms.length; ++j) {
                    const t = terms[j];
                    const ev = typeof t === 'string' ? t : t?.event;
                    if (typeof ev !== 'string' || ev === '') continue;
                    addIn(ev, {
                        kind: 'gate', path: `${sPath}.gate.${key}[${j}]`, label,
                        stepIndex: i, stepId: s.id, gateKey: key, termIndex: j,
                    });
                }
            }
        } else if ((s as { branch?: unknown }).branch !== undefined) {
            const br = (s as { branch: { if_event?: unknown } }).branch;
            if (typeof br.if_event === 'string' && br.if_event !== '') {
                addIn(br.if_event, {
                    kind: 'branch', path: `${sPath}.branch.if_event`, label,
                    stepIndex: i, stepId: s.id,
                });
            }
        } else if ((s as { emit?: unknown }).emit !== undefined) {
            const ev = (s as { emit: unknown }).emit;
            if (typeof ev === 'string' && ev !== '') addOut(ev, s.id);
        }
    }
    return b;
}

/** phases[].missions membership -> the first phase claiming each mission id. */
function fn_phaseOf(p_op: Operation): Map<string, string> {
    const map = new Map<string, string>();
    for (const ph of p_op.phases ?? []) {
        if (ph === null) continue;
        for (const m of ph.missions ?? []) {
            if (!map.has(m)) map.set(m, ph.id);
        }
    }
    return map;
}

/** a block survives the search filter (mission id, role or a port event matches). */
function fn_blockMatches(p_b: FlowBlock, p_search: string): boolean {
    if (p_search === '') return true;
    const q = p_search.toLowerCase();
    if (p_b.mission.toLowerCase().includes(q) || p_b.role.toLowerCase().includes(q)) return true;
    for (const p of p_b.inPorts) if (p.event.toLowerCase().includes(q)) return true;
    for (const p of p_b.outPorts) if (p.event.toLowerCase().includes(q)) return true;
    return false;
}

/* ------------------------------------------------------------------ *
 *  The layout                                                         *
 * ------------------------------------------------------------------ */

/**
 * Project the operation onto the lane grid. The P5-02 graph is built
 * with opts.ctx (binding + registries); opts.findings supplies the
 * LIV-003 cycle marks; collapsed sets + search hide content before
 * arrows are computed, so a hidden endpoint yields no arrow.
 */
export function fn_flowLayout(p_op: Operation, p_opts?: FlowLayoutOpts): FlowLayout {
    const opts = p_opts ?? {};
    const g: EventGraph = fn_eventGraph(p_op, opts.ctx);
    const live = fn_eventLiveness(g);
    const c_collRoles = opts.collapsedRoles ?? new Set<string>();
    const c_collPhases = opts.collapsedPhases ?? new Set<string>();
    const c_search = (opts.search ?? '').trim();
    const c_phaseOf = fn_phaseOf(p_op);
    const c_binding = opts.binding ?? {};

    // LIV-003 marks: event name -> the finding's rendered cycle path
    const c_cycleMsg = new Map<string, string>();
    const c_cycles: { events: string[]; msg: string }[] = [];
    for (const f of opts.findings ?? []) {
        if (f.rule !== 'LIV-003') continue;
        const evs = Array.isArray(f.data?.events) ? ((f.data?.events) as unknown[]).filter(
            (e): e is string => typeof e === 'string') : [];
        c_cycles.push({ events: evs, msg: f.msg });
        for (const ev of evs) if (!c_cycleMsg.has(ev)) c_cycleMsg.set(ev, f.msg);
    }

    const sources = (p_event: string): string[] => {
        const out: string[] = [];
        for (const p of g.producers.get(p_event) ?? []) {
            if (p.kind === 'emit') continue;
            if (!out.includes(p.label)) out.push(p.label);
        }
        return out;
    };
    const strength = (p_event: string): EventStrength | 'dead' => live.events.get(p_event) ?? 'dead';

    /* ---- rows: unphased first, then phases in display order ---------- */

    const rows: FlowRow[] = [{ phase: null, collapsed: c_collPhases.has('') }];
    for (const ph of p_op.phases ?? []) {
        if (ph === null) continue;
        rows.push({
            phase: ph.id,
            enter_on: typeof ph.enter_on === 'string' ? ph.enter_on : undefined,
            collapsed: c_collPhases.has(ph.id),
        });
    }
    const c_rowIndex = new Map<string | null, number>();
    rows.forEach((r, i) => c_rowIndex.set(r.phase, i));

    /* ---- lanes: roles order, static-vehicle roles last ---------------- */

    const c_roles = p_op.roles ?? {};
    const c_libs = p_op.missions ?? {};
    const c_roleNames = Object.keys(c_roles);
    for (const r of Object.keys(c_libs)) {
        if (!c_roleNames.includes(r)) c_roleNames.push(r);
    }
    const c_isStatic = (r: string): boolean => c_roles[r]?.vehicle === 'static';
    const c_laneOrder = [
        ...c_roleNames.filter((r) => !c_isStatic(r)),
        ...c_roleNames.filter(c_isStatic),
    ];

    const c_consByPath = new Map<string, Map<string, FlowConsumerRef>>();
    const c_visible = new Set<string>();
    const lanes: FlowLane[] = [];

    for (const role of c_laneOrder) {
        const c_def: Role | undefined = c_roles[role];
        const c_lib = c_libs[role] ?? {};
        const c_collapsed = c_collRoles.has(role);
        const lane: FlowLane = {
            role,
            count: c_def?.count,
            vehicle: c_def?.vehicle,
            requires: Array.isArray(c_def?.requires) ? [...c_def.requires] : [],
            start: c_def?.start,
            layer: c_def?.layer,
            isStatic: c_isStatic(role),
            bound: Array.isArray(c_binding[role]) ? [...c_binding[role]] : [],
            collapsed: c_collapsed,
            hiddenBySearch: 0,
            cells: rows.map((r) => ({ phase: r.phase, blocks: [] })),
        };

        const c_ids = Object.keys(c_lib);
        const c_sorted = [...c_ids].sort((a, b) => {
            const ma = c_lib[a];
            const mb = c_lib[b];
            const pa = (ma !== null && typeof ma.priority === 'number') ? ma.priority : 0;
            const pb = (mb !== null && typeof mb.priority === 'number') ? mb.priority : 0;
            return (pb - pa) || (c_ids.indexOf(a) - c_ids.indexOf(b));
        });

        for (const mid of c_sorted) {
            const m = c_lib[mid];
            if (m === null || typeof m !== 'object') continue;
            const trig = fn_triggerOf(m.trigger);
            const c_build = fn_missionPorts(role, mid, m);
            for (const ev of c_build.inOrder) {
                const port = c_build.ins.get(ev) as FlowPort;
                port.sources = sources(ev);
                port.liveness = strength(ev);
            }
            for (const ev of c_build.outOrder) {
                const port = c_build.outs.get(ev) as FlowPort;
                port.liveness = strength(ev);
            }
            const block: FlowBlock = {
                role, mission: mid,
                path: `missions.${role}.${mid}`,
                kind: m.gen !== undefined ? 'template'
                    : (fn_missionIsSensor(m) ? 'sensor' : 'flight'),
                triggerType: trig.type,
                triggerEvent: trig.event,
                triggerWhen: trig.ref?.when,
                triggerOncePer: trig.ref?.once_per,
                priority: typeof m.priority === 'number' ? m.priority : 0,
                end: m.end,
                approval: m.approval,
                hasAllocate: m.allocate !== undefined,
                steps: Array.isArray(m.steps) ? m.steps.length : 0,
                activation: live.missions.get(`m:${role}.${mid}`),
                inPorts: c_build.inOrder.map((ev) => c_build.ins.get(ev) as FlowPort),
                outPorts: c_build.outOrder.map((ev) => c_build.outs.get(ev) as FlowPort),
            };
            const c_row = c_rowIndex.get(c_phaseOf.get(mid) ?? null) ?? 0;
            const c_shown = !c_collapsed && rows[c_row].collapsed !== true
                && fn_blockMatches(block, c_search);
            if (!fn_blockMatches(block, c_search)) lane.hiddenBySearch += 1;
            if (c_shown === true) {
                lane.cells[c_row].blocks.push(block);
                c_visible.add(`${role}.${mid}`);
            }
            c_consByPath.set(`${role}.${mid}`, c_build.byPath);
        }
        lanes.push(lane);
    }

    /* ---- arrows: emit port -> each consumer port ---------------------- */

    const arrows: FlowArrow[] = [];
    for (const ev of [...g.events].sort()) {
        const producers = (g.producers.get(ev) ?? []).filter((p) => p.kind === 'emit');
        if (producers.length === 0) continue;
        const c_liveness = strength(ev);
        const c_cycle = c_cycleMsg.has(ev);
        for (const p of producers) {
            const c_fromMission = (p.mission ?? '').slice(`m:${p.role}.`.length);
            const c_fromStep = (p.step ?? '').split('.').pop() ?? '';
            if (!c_visible.has(`${p.role}.${c_fromMission}`)) continue;
            const c_fromPort = fn_flowPortOut(p.role ?? '', c_fromMission, ev);
            for (const c of g.consumers.get(ev) ?? []) {
                if (c.kind === 'serve') continue;
                let c_toPort = '';
                let c_consumer: FlowConsumerRef | undefined;
                if (c.kind === 'enter_on') {
                    const c_phase = c.node.slice(3);
                    const c_row = c_rowIndex.get(c_phase);
                    if (c_row === undefined || rows[c_row].collapsed === true) continue;
                    c_toPort = fn_flowPortPhase(c_phase, ev);
                } else if (c.kind === 'end') {
                    c_toPort = fn_flowPortEnd(ev);
                } else {
                    const c_role = c.role ?? '';
                    const c_mission = c.mission ?? '';
                    if (!c_visible.has(`${c_role}.${c_mission}`)) continue;
                    c_toPort = fn_flowPortIn(c_role, c_mission, ev);
                    c_consumer = c_consByPath.get(`${c_role}.${c_mission}`)?.get(c.path);
                }
                arrows.push({
                    id: `${c_fromPort}->${c_toPort}@${c.path}`,
                    event: ev,
                    fromPort: c_fromPort,
                    fromRole: p.role ?? '', fromMission: c_fromMission, fromStep: c_fromStep,
                    toPort: c_toPort, toKind: c.kind,
                    toRole: c.role, toMission: c.mission,
                    toLabel: c.label, path: c.path,
                    consumer: c_consumer,
                    liveness: c_liveness,
                    inCycle: c_cycle,
                    cycleMsg: c_cycle ? c_cycleMsg.get(ev) : undefined,
                });
            }
        }
    }

    return {
        rows, lanes, arrows, cycles: c_cycles,
        eventNames: fn_flowEventNames(p_op, g),
    };
}

/**
 * The event vocabulary for the pickers: declared + system + op + the
 * module adverts the stub knows + names already referenced (v1.<n>).
 */
export function fn_flowEventNames(p_op: Operation, p_graph?: EventGraph): string[] {
    const g = p_graph ?? fn_eventGraph(p_op);
    const names = new Set<string>();
    for (const n of Object.keys(p_op.events ?? {})) names.add(n);
    for (const n of Object.keys(SYS_EVENT_PAYLOADS)) names.add(n);
    for (const n of OP_EVENT_NAMES) names.add(n);
    for (const n of PHASE1_EVENT_NAMES) names.add(n);
    for (const n of g.events) names.add(n);
    return [...names].sort();
}

/* ------------------------------------------------------------------ *
 *  Editing helpers — pure; the view dispatches the returned edits       *
 * ------------------------------------------------------------------ */

/**
 * One Flow-tab edit — mapped onto store actions by the view:
 *   updateMission -> {type:'updateMission'}
 *   patchStep     -> js_operation.fn_updateStep (a commit action)
 *   deleteStep    -> {type:'deleteStep'}
 *   addStep       -> {type:'addStep'}
 */
export type FlowEdit =
    | { kind: 'updateMission'; role: string; mission: string; changes: Record<string, unknown> }
    | { kind: 'patchStep'; role: string; mission: string; stepIndex: number; patch: Record<string, unknown> }
    | { kind: 'deleteStep'; role: string; mission: string; stepIndex: number }
    | { kind: 'addStep'; role: string; mission: string; step: Record<string, unknown>; index?: number };

/**
 * Delete an arrow = remove the consumer's wait term. A trigger wait goes
 * back to 'manual'; a branch step loses its meaning (deleted); a gate
 * term is spliced out — the whole gate step goes when it was the only
 * condition (a gate needs exactly one form).
 */
export function fn_flowRemoveConsumer(p_op: Operation, p_c: FlowConsumerRef,
    p_role: string, p_mission: string): FlowEdit[] {
    if (p_c.kind === 'trigger') {
        return [{
            kind: 'updateMission', role: p_role, mission: p_mission,
            changes: { trigger: 'manual' },
        }];
    }
    const c_steps = p_op.missions?.[p_role]?.[p_mission]?.steps;
    const c_idx = p_c.stepIndex;
    if (!Array.isArray(c_steps) || c_idx === undefined || c_steps[c_idx] === undefined) return [];
    if (p_c.kind === 'branch') {
        return [{ kind: 'deleteStep', role: p_role, mission: p_mission, stepIndex: c_idx }];
    }
    // gate term — rebuild the gate object without it
    const c_gate = { ...((c_steps[c_idx] as { gate?: Record<string, unknown> }).gate ?? {}) };
    if (p_c.gateKey === 'event') {
        delete c_gate.event;
    } else if ((p_c.gateKey === 'all_of' || p_c.gateKey === 'any_of')
        && p_c.termIndex !== undefined && Array.isArray(c_gate[p_c.gateKey])) {
        const c_terms = [...(c_gate[p_c.gateKey] as CondTerm[])];
        c_terms.splice(p_c.termIndex, 1);
        if (c_terms.length > 0) c_gate[p_c.gateKey] = c_terms;
        else delete c_gate[p_c.gateKey];
    }
    const c_forms = ['event', 'all_of', 'any_of', 'time_at', 'arrive_at']
        .filter((k) => c_gate[k] !== undefined);
    if (c_forms.length === 0) {
        return [{ kind: 'deleteStep', role: p_role, mission: p_mission, stepIndex: c_idx }];
    }
    return [{
        kind: 'patchStep', role: p_role, mission: p_mission, stepIndex: c_idx,
        patch: { gate: c_gate },
    }];
}

/**
 * "Add a gate waiting for <event>": the step a drag-to-wire creates.
 * Flight missions need a positioned step before a position-less gate —
 * the insert lands right after the first positioned nav step (takeoff
 * counts); a trailing branch stays last. Sensor missions append (or sit
 * before a trailing branch — a branch must stay last).
 */
export function fn_flowGateInsert(p_op: Operation, p_role: string, p_mission: string,
    p_event: string, p_timeout: number, p_onTimeout: string): FlowEdit[] {
    const c_m = p_op.missions?.[p_role]?.[p_mission];
    if (c_m === undefined || c_m === null || !Array.isArray(c_m.steps)) return [];
    const c_used = new Set(c_m.steps.map((s) => s?.id));
    let c_n = 1;
    while (c_used.has(`wait_${c_n}`)) c_n += 1;
    const c_step = {
        id: `wait_${c_n}`,
        gate: { event: p_event },
        timeout: p_timeout,
        on_timeout: p_onTimeout,
    };
    const c_steps = c_m.steps;
    const c_sensor = fn_missionIsSensor(c_m);
    const c_lastIsBranch = c_steps.length > 0
        && (c_steps[c_steps.length - 1] as { branch?: unknown })?.branch !== undefined;
    let c_index = c_steps.length;
    if (c_sensor) {
        if (c_lastIsBranch) c_index = c_steps.length - 1;
    } else {
        // after the first positioned nav step (takeoff/wp/guided/loiter/land
        // with pos); 'rtl' clears the known position
        let c_hasPos = false;
        let c_insert = -1;
        for (let i = 0; i < c_steps.length; ++i) {
            const s = c_steps[i] as {
                nav?: string; pos?: unknown; gate?: unknown; branch?: unknown;
            };
            if (s.nav !== undefined) {
                c_hasPos = s.nav === 'takeoff' || s.pos !== undefined;
                if (s.nav === 'rtl' || (s.nav === 'land' && s.pos === undefined)) c_hasPos = false;
            } else if ((s.gate !== undefined || s.branch !== undefined) && s.pos !== undefined) {
                c_hasPos = true;
            }
            if (c_hasPos === true) { c_insert = i + 1; break; }
        }
        if (c_insert >= 0) c_index = c_insert;
        else if (c_lastIsBranch) c_index = c_steps.length - 1;
    }
    return [{ kind: 'addStep', role: p_role, mission: p_mission, step: c_step, index: c_index }];
}

/**
 * "+ mission" palette bodies (the lane's palette picks the kind; static
 * roles get sensor only — enforced by the view). `first` selects the
 * op.start trigger for the lane's first mission.
 */
export function fn_flowNewMission(p_kind: FlowBlockKind, p_first: boolean): Record<string, unknown> {
    const c_trigger = p_first ? 'op.start' : 'manual';
    switch (p_kind) {
        case 'sensor':
            return {
                trigger: c_trigger,
                steps: [{ id: 'wait', gate: { event: 'v1.0' }, timeout: 60, on_timeout: 'end' }],
                end: 'hold',
            };
        case 'template':
            return {
                trigger: { event: 'sys.target_new' },
                gen: { type: 'orbit', params: { center: [30.0, 31.0], r: 150, turns: 6, alt: 80 } },
                end: 'hold',
            };
        default:
            return {
                trigger: c_trigger,
                steps: [
                    { id: 'takeoff', nav: 'takeoff', alt: 40 },
                    { id: 'home', nav: 'rtl' },
                ],
                end: 'rtl',
            };
    }
}
