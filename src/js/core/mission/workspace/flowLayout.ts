/**
 * TASK-P6-02 — flowLayout: the pure layout model the Flow (swimlane)
 * tab renders (README O3 — deterministic layout, no diagram library).
 *
 * TASK-SG-01 — the SEMANTIC half moved into the static op graph:
 * fn_flowLayout(op, opts) builds fn_opGraph(op) and lays the graph out
 * onto the lane grid — this file now owns only presentation: lane/row
 * order, collapse + search visibility, port ids and geometry-free
 * projection. The graph carries the topology (waits, emits, liveness,
 * cycles, activation) this file used to re-derive.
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

import { fn_missionIsSensor } from '../validate';
import type { CapRegistry } from '../capRegistry';
import type { UnitCapabilities } from '../capTypes';
import type { Finding, VerifyCtx } from '../verify/types';
import type { EventStrength } from '../verify/eventGraph';
import {
    fn_opEventNames, fn_opGraph, OPGRAPH_PHASE_PREFIX,
    type OpEdge, type OpGraph, type OpNode,
} from '../graph/opGraph';
import {
    type Approval, type CondTerm, type Operation, type RoleCount,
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
    /** every block of the lane regardless of collapse/search visibility. */
    allBlocks: FlowBlock[];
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
    /**
     * WC-0070 — extra unit registries (party -> live CapRegistry or a
     * serialized 1089 view) for the pickers' eventNames: concrete
     * "<ns>.<key>.<verb>" names like phone.sms_go.received live only in
     * a unit advert. Merged over ctx.registries — bound or not, an
     * advertised name is pickable.
     */
    eventRegistries?: Record<string, CapRegistry | UnitCapabilities>;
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

/** graph consumer ref -> the Flow port/arrow ref (camelCase view fields). */
function fn_flowConsumer(p_ref: NonNullable<OpEdge['consumer']>): FlowConsumerRef {
    const ref: FlowConsumerRef = {
        kind: p_ref.kind, path: p_ref.path, label: p_ref.label,
    };
    if (p_ref.step_index !== undefined) ref.stepIndex = p_ref.step_index;
    if (p_ref.step !== undefined) ref.stepId = p_ref.step;
    if (p_ref.gate_key !== undefined) ref.gateKey = p_ref.gate_key;
    if (p_ref.term_index !== undefined) ref.termIndex = p_ref.term_index;
    return ref;
}

/** 'role/mission[/step]' node id -> its parts. */
function fn_nodeParts(p_id: string): { role: string; mission?: string; step?: string } {
    const parts = p_id.split('/');
    return { role: parts[0] ?? '', mission: parts[1], step: parts[2] };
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
 * Project the operation onto the lane grid. The semantics come from
 * fn_opGraph (trigger/wait/emit topology + liveness + LIV-003 marks);
 * this file adds presentation only: lane order, rows, collapse/search
 * visibility, port geometry ids. A hidden endpoint yields no arrow.
 */
export function fn_flowLayout(p_op: Operation, p_opts?: FlowLayoutOpts): FlowLayout {
    const opts = p_opts ?? {};
    const graph = fn_opGraph(p_op, undefined, { ...opts.ctx, findings: opts.findings });
    const c_collRoles = opts.collapsedRoles ?? new Set<string>();
    const c_collPhases = opts.collapsedPhases ?? new Set<string>();
    const c_search = (opts.search ?? '').trim();
    const c_binding = opts.binding ?? {};

    const c_roleNodes = new Map<string, OpNode>();
    const c_missionsByRole = new Map<string, OpNode[]>();
    const c_stepNodesByMission = new Map<string, OpNode[]>();
    const c_phaseNodes: OpNode[] = [];
    for (const n of graph.nodes) {
        if (n.kind === 'role' && n.role !== undefined) c_roleNodes.set(n.role, n);
        else if (n.kind === 'phase') c_phaseNodes.push(n);
        else if (n.kind === 'mission' && n.role !== undefined && n.mission !== undefined) {
            const list = c_missionsByRole.get(n.role) ?? [];
            list.push(n);
            c_missionsByRole.set(n.role, list);
        } else if (n.mission !== undefined && n.role !== undefined) {
            const key = `${n.role}/${n.mission}`;
            const list = c_stepNodesByMission.get(key) ?? [];
            list.push(n);
            c_stepNodesByMission.set(key, list);
        }
    }

    /* ---- rows: unphased first, then phases in display order ---------- */

    const rows: FlowRow[] = [{ phase: null, collapsed: c_collPhases.has('') }];
    for (const ph of c_phaseNodes) {
        rows.push({
            phase: ph.phase ?? null,
            enter_on: ph.enter_on,
            collapsed: c_collPhases.has(ph.phase ?? ''),
        });
    }
    const c_rowIndex = new Map<string | null, number>();
    rows.forEach((r, i) => c_rowIndex.set(r.phase, i));

    /* ---- lanes: roles order, static-vehicle roles last ---------------- */

    const c_laneOrder = [
        ...[...c_roleNodes.values()].filter((n) => n.is_static !== true).map((n) => n.role as string),
        ...[...c_roleNodes.values()].filter((n) => n.is_static === true).map((n) => n.role as string),
    ];

    const c_visible = new Set<string>();
    const lanes: FlowLane[] = [];

    for (const role of c_laneOrder) {
        const c_def = c_roleNodes.get(role);
        const c_collapsed = c_collRoles.has(role);
        const lane: FlowLane = {
            role,
            count: c_def?.count,
            vehicle: c_def?.vehicle,
            requires: c_def?.requires !== undefined ? [...c_def.requires] : [],
            start: c_def?.start,
            layer: c_def?.layer,
            isStatic: c_def?.is_static === true,
            bound: Array.isArray(c_binding[role]) ? [...c_binding[role]] : [],
            collapsed: c_collapsed,
            hiddenBySearch: 0,
            cells: rows.map((r) => ({ phase: r.phase, blocks: [] })),
            allBlocks: [],
        };

        const c_mnodes = c_missionsByRole.get(role) ?? [];
        const c_sorted = c_mnodes
            .map((n, i) => ({ n, i }))
            .sort((a, b) => ((b.n.priority ?? 0) - (a.n.priority ?? 0)) || (a.i - b.i))
            .map((e) => e.n);

        for (const mn of c_sorted) {
            const mid = mn.mission as string;
            const trig = mn.trigger;
            // in ports: the trigger wait first, then step waits in doc order
            const c_ins = new Map<string, FlowPort>();
            const c_inOrder: string[] = [];
            const c_outs = new Map<string, FlowPort>();
            const c_outOrder: string[] = [];
            const addIn = (p_event: string, p_c: FlowConsumerRef): void => {
                let port = c_ins.get(p_event);
                if (port === undefined) {
                    port = {
                        id: fn_flowPortIn(role, mid, p_event), event: p_event,
                        dir: 'in', consumers: [], steps: [], sources: [], liveness: 'dead',
                    };
                    c_ins.set(p_event, port);
                    c_inOrder.push(p_event);
                }
                port.consumers.push(p_c);
            };
            const addOut = (p_event: string, p_stepId: string): void => {
                let port = c_outs.get(p_event);
                if (port === undefined) {
                    port = {
                        id: fn_flowPortOut(role, mid, p_event), event: p_event,
                        dir: 'out', consumers: [], steps: [], sources: [], liveness: 'dead',
                    };
                    c_outs.set(p_event, port);
                    c_outOrder.push(p_event);
                }
                port.steps.push(p_stepId);
            };
            if (trig?.type === 'event' && trig.event !== undefined && trig.event !== ''
                && mn.trigger_wait !== undefined) {
                addIn(trig.event, fn_flowConsumer(mn.trigger_wait));
            }
            for (const sn of c_stepNodesByMission.get(`${role}/${mid}`) ?? []) {
                if (sn.kind === 'emit' && typeof sn.event === 'string' && sn.event !== '') {
                    addOut(sn.event, sn.step ?? '');
                } else {
                    for (const w of sn.waits ?? []) addIn(w.event, fn_flowConsumer(w));
                }
            }
            for (const ev of c_inOrder) {
                const port = c_ins.get(ev) as FlowPort;
                const info = graph.events[ev];
                port.sources = info?.sources ?? [];
                port.liveness = info?.liveness ?? 'dead';
            }
            for (const ev of c_outOrder) {
                const port = c_outs.get(ev) as FlowPort;
                port.liveness = graph.events[ev]?.liveness ?? 'dead';
            }
            const block: FlowBlock = {
                role, mission: mid,
                path: mn.path ?? `missions.${role}.${mid}`,
                kind: mn.template === true ? 'template'
                    : (mn.sensor === true ? 'sensor' : 'flight'),
                triggerType: trig?.type ?? 'manual',
                triggerEvent: trig?.event,
                triggerWhen: trig?.when,
                triggerOncePer: trig?.once_per,
                priority: mn.priority ?? 0,
                end: mn.end,
                approval: mn.approval,
                hasAllocate: mn.allocate !== undefined,
                steps: mn.steps ?? 0,
                activation: mn.activation,
                inPorts: c_inOrder.map((ev) => c_ins.get(ev) as FlowPort),
                outPorts: c_outOrder.map((ev) => c_outs.get(ev) as FlowPort),
            };
            const c_row = c_rowIndex.get(mn.phase ?? null) ?? 0;
            const c_match = fn_blockMatches(block, c_search);
            const c_shown = !c_collapsed && rows[c_row].collapsed !== true && c_match;
            lane.allBlocks.push(block);
            if (!c_match) lane.hiddenBySearch += 1;
            if (c_shown === true) {
                lane.cells[c_row].blocks.push(block);
                c_visible.add(`${role}.${mid}`);
            }
        }
        lanes.push(lane);
    }

    /* ---- arrows: emit port -> each consumer port (graph edges) -------- */

    const arrows: FlowArrow[] = [];
    for (const e of graph.edges) {
        if (e.kind !== 'trigger' && e.kind !== 'phase' && e.kind !== 'end') continue;
        const ev = e.event ?? '';
        const from = fn_nodeParts(e.from);
        if (!c_visible.has(`${from.role}.${from.mission}`)) continue;
        const c_fromPort = fn_flowPortOut(from.role, from.mission ?? '', ev);
        let c_toPort = '';
        let c_toKind: FlowArrow['toKind'];
        if (e.kind === 'phase') {
            const c_phase = e.to.slice(OPGRAPH_PHASE_PREFIX.length);
            const c_row = c_rowIndex.get(c_phase);
            if (c_row === undefined || rows[c_row].collapsed === true) continue;
            c_toPort = fn_flowPortPhase(c_phase, ev);
            c_toKind = 'enter_on';
        } else if (e.kind === 'end') {
            c_toPort = fn_flowPortEnd(ev);
            c_toKind = 'end';
        } else {
            const c_role = e.consumer?.role ?? '';
            const c_mission = e.consumer?.mission ?? '';
            if (!c_visible.has(`${c_role}.${c_mission}`)) continue;
            c_toPort = fn_flowPortIn(c_role, c_mission, ev);
            c_toKind = e.consumer?.kind ?? 'trigger';
        }
        arrows.push({
            id: `${c_fromPort}->${c_toPort}@${e.path ?? ''}`,
            event: ev,
            fromPort: c_fromPort,
            fromRole: from.role, fromMission: from.mission ?? '', fromStep: from.step ?? '',
            toPort: c_toPort, toKind: c_toKind,
            toRole: e.consumer?.role, toMission: e.consumer?.mission,
            toLabel: e.label ?? '', path: e.path ?? '',
            consumer: e.consumer !== undefined ? fn_flowConsumer(e.consumer) : undefined,
            liveness: e.liveness ?? 'dead',
            inCycle: e.cycle === true,
            cycleMsg: e.cycle_msg,
        });
    }

    return {
        rows, lanes, arrows, cycles: graph.cycles,
        eventNames: fn_flowEventNames(p_op, graph,
            { ...(opts.ctx?.registries ?? {}), ...(opts.eventRegistries ?? {}) }),
    };
}

/**
 * The event vocabulary for the pickers: declared + system + op + the
 * module adverts the stub knows + names already referenced (v1.<n>) +
 * the concrete "<ns>.<key>.<verb>" names `p_registries` units advertise.
 */
export function fn_flowEventNames(p_op: Operation, p_graph?: OpGraph,
    p_registries?: Record<string, CapRegistry | UnitCapabilities>): string[] {
    return fn_opEventNames(p_op, p_graph ?? fn_opGraph(p_op), p_registries);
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
