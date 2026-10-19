/**
 * TASK-CS-01 — collab: the COLLABORATION view of an op (de.collab/1).
 *
 * fn_collabGraph(opGraph) folds the static de.opgraph/1 topology into the
 * "who tells whom" story a UML communication diagram draws: actors are
 * the roles (with count + a module icon hint) plus the synthetic external
 * parties the plan listens to — '@op' (op.start, phase/end derivations),
 * '@operator' (manual starts, approvals, GCS 1086 fire), '@wm' (world
 * model detections), '@module:<ns>' (module-advert events), '@v1'
 * (legacy unit) and '@unknown' for a consumed event nothing produces.
 *
 *   messages — one per (producer, consumer) delivery plus the self
 *           messages a step performs on its own role:
 *     start    a mission activation — op.start, an event trigger, a
 *              manual start, or a branch then/else exit (branch is kind
 *              'branch' on the same role)
 *     release  an event arriving at a gate wait term (event/all_of/any_of)
 *     branch   the if_event arriving at a branch step, and then/else
 *              activations of the target mission
 *     phase    an event firing a phase's enter_on (-> '@op')
 *     end      an event satisfying the op end rule (-> '@op')
 *     action   a do/set/approval step's own work ('payload.release')
 *     fanout   a generator step's fan-out ('lawnmower', 'deliver')
 *
 *   Every message carries its OpGraph refs (edge index + from/to node
 *   ids) so the run view can join RunGraph.tmpl; consumer refs, gate
 *   timeout/on_timeout, the approval flag and the event liveness ride
 *   along for the tooltip/liveness styling.
 *
 *   num — the UML Dewey number. The causal parent of a message is the
 *   activation that produced it: depth 1 = the given inputs (op.start
 *   and the external events), depth n+1 = caused by a depth-n arrival —
 *   blocking gates on the path inside the producing mission add their
 *   releases as AND requirements (any_of terms are OR alternatives).
 *   Siblings at the same depth share the depth number with .1/.2/…
 *   suffixes; a message whose cause chain never reaches a root (dead
 *   event, LIV-003 cycle) is kept but numbered '—' and flagged dead.
 *
 * Pure module — no DOM, no network, no clock; the input is never
 * mutated and the same input yields canonical-JSON-equal output.
 */

import { fn_canonicalJson } from '../canonicalJson';
import type { EventStrength } from '../verify/eventGraph';
import type { Approval, RoleCount } from '../types';
import {
    OPGRAPH_OP_NODE,
    type OpConsumerRef, type OpGraph, type OpNode,
} from './opGraph';

/* ------------------------------------------------------------------ *
 *  de.collab/1 — the persisted shape                                  *
 * ------------------------------------------------------------------ */

export const COLLAB_SCHEMA = 'de.collab/1';
/** graph generator version — bump when the message vocabulary changes. */
export const COLLAB_GEN = 1;

/** actor ids of the synthetic external parties. */
export const COLLAB_ACTOR_OP = '@op';
export const COLLAB_ACTOR_OPERATOR = '@operator';
export const COLLAB_ACTOR_WM = '@wm';
export const COLLAB_ACTOR_V1 = '@v1';
/** producer actor for a consumed event nothing in the plan can make. */
export const COLLAB_ACTOR_UNKNOWN = '@unknown';

export type CollabKind =
    | 'start' | 'release' | 'branch' | 'phase' | 'end' | 'action' | 'fanout'
    // run views only: a receiver -> source link (it acted on that event)
    | 'response';

export type CollabLiveness = EventStrength | 'dead';

export interface CollabActor {
    id: string;
    kind: 'role' | 'external';
    /** display name. */
    name: string;
    /** role actors only. */
    count?: RoleCount;
    vehicle?: string;
    requires?: string[];
    /** icon hint — camera/sdr/payload/relay/op/operator/world/module/unit/?. */
    icon?: string;
}

export interface CollabMessage {
    id: string;
    /** Dewey number — '1', '2.1', or '—' for dead/unreachable. */
    num: string;
    /** sender/receiver actor ids. */
    from: string;
    to: string;
    kind: CollabKind;
    /** the event this delivery carries (absent on action/fanout/manual). */
    event?: string;
    /** short story text ('start wide_search', 'release wait_release'). */
    label: string;
    /** OpGraph refs — null when the side is an external party. */
    op_from: string | null;
    op_to: string | null;
    /** index into OpGraph.edges for emit-delivered / branch-edge messages. */
    edge: number | null;
    /** the consumer doc ref (trigger/gate/branch deliveries). */
    consumer?: OpConsumerRef;
    /** non-emit producer label ('world-model detection', 'GCS fire (1086)'). */
    producer?: string;
    /** gate/branch consumer fields. */
    timeout?: number;
    on_timeout?: string;
    /** approval gate on the delivery/action ('operator' …). */
    approval?: Approval;
    liveness: CollabLiveness;
    /** the event sits on a LIV-003 deadlock cycle. */
    cycle?: boolean;
    cycle_msg?: string;
    /** causal depth the number was minted at (null when '—'). */
    depth: number | null;
    /** dead event or unreachable cause chain. */
    dead: boolean;
    /** observed-only graphs: sends collapsed into this arrow
     *  (absent / 1 = a single delivery). */
    count?: number;
}

export interface CollabFinding {
    kind: 'dead' | 'cycle';
    event?: string;
    events?: string[];
    msg: string;
}

export interface CollabGraph {
    schema: typeof COLLAB_SCHEMA;
    gen: number;
    op: string;
    op_hash: string;
    actors: CollabActor[];
    messages: CollabMessage[];
    findings: CollabFinding[];
}

/* ------------------------------------------------------------------ *
 *  Producer/consumer plumbing                                          *
 * ------------------------------------------------------------------ */

/** strength lattice — 'dead' below 'operator' (same order as eventGraph). */
const STRENGTH: Record<CollabLiveness, number> = {
    internal: 0, external: 1, operator: 2, dead: 3,
};

const fn_weakest = (a: CollabLiveness, b: CollabLiveness): CollabLiveness =>
    STRENGTH[a] >= STRENGTH[b] ? a : b;
const fn_strongest = (a: CollabLiveness, b: CollabLiveness): CollabLiveness =>
    STRENGTH[a] <= STRENGTH[b] ? a : b;

/** one waited-event dock on the graph (trigger/gate/branch/phase/end). */
interface Dock {
    event: string;
    kind: 'trigger' | 'gate' | 'branch' | 'enter_on' | 'end';
    /** the consumer's OpGraph node id. */
    node: string;
    role?: string;
    ref?: OpConsumerRef;
}

interface Draft {
    from: string;
    to: string;
    kind: CollabKind;
    event?: string;
    label: string;
    op_from: string | null;
    op_to: string | null;
    edge: number | null;
    consumer?: OpConsumerRef;
    producer?: string;
    timeout?: number;
    on_timeout?: string;
    approval?: Approval;
    cycle?: boolean;
    cycle_msg?: string;
    /** delivery of an event nothing produces — never numbered. */
    doomed: boolean;
    /**
     * Causal AND requirements — each inner list is OR alternatives.
     * An empty outer list = a root cause (depth 1); an empty inner list
     * = an impossible requirement (the producer exists but the cause it
     * needs never happens — e.g. sys.phase_entered with no phases).
     */
    reqs: Draft[][];
    /** liveness override for event-free messages. */
    live_base?: CollabLiveness;
    depth: number | null;
    num: string;
}

/** external-party icon for a module namespace / known label. */
function fn_extIcon(p_id: string): string {
    if (p_id === COLLAB_ACTOR_OP) return 'op';
    if (p_id === COLLAB_ACTOR_OPERATOR) return 'operator';
    if (p_id === COLLAB_ACTOR_WM) return 'world';
    if (p_id === COLLAB_ACTOR_V1) return 'unit';
    if (p_id === COLLAB_ACTOR_UNKNOWN) return 'unknown';
    if (p_id.startsWith('@module:')) return fn_moduleIcon(p_id.slice(8));
    return 'module';
}

/** requires/module namespace -> icon hint. */
function fn_moduleIcon(p_ns: string): string {
    switch (p_ns) {
        case 'camera':
        case 'visual_tracker':
        case 'ir_camera':
            return 'camera';
        case 'sdr':
            return 'sdr';
        case 'payload':
        case 'winch':
            return 'payload';
        case 'relay':
            return 'relay';
        default:
            return 'module';
    }
}

/** role icon hint: first recognizable entry in requires. */
function fn_roleIcon(p_requires: string[] | undefined): string | undefined {
    for (const r of p_requires ?? []) {
        const icon = fn_moduleIcon(r);
        if (icon !== 'module') return icon;
    }
    return undefined;
}

/** display name of a synthetic actor. */
function fn_extName(p_id: string): string {
    switch (p_id) {
        case COLLAB_ACTOR_OP: return 'Operation';
        case COLLAB_ACTOR_OPERATOR: return 'Operator';
        case COLLAB_ACTOR_WM: return 'World model';
        case COLLAB_ACTOR_V1: return 'v1 unit';
        case COLLAB_ACTOR_UNKNOWN: return '?';
        default:
            return p_id.startsWith('@module:') ? p_id.slice(8) : p_id;
    }
}

/**
 * Actor id for a non-emit producer label (the OpGraph `events[].sources`
 * strings come straight from verify/eventGraph's producer labels).
 */
function fn_sourceActor(p_label: string): string {
    switch (p_label) {
        case 'op.start':
        case 'operation complete':
        case "a phase's enter_on":
        case 'the end rule':
        case 'allocated template':
            return COLLAB_ACTOR_OP;
        case 'world-model detection':
        case 'fleet presence':
            return COLLAB_ACTOR_WM;
        case 'approval grant':
        case 'GCS fire (1086)':
            return COLLAB_ACTOR_OPERATOR;
        case 'v1 unit':
            return COLLAB_ACTOR_V1;
        default:
            break;
    }
    const m = /^module event '(.+)'$/.exec(p_label);
    if (m !== null) return `@module:${m[1].split('.')[0]}`;
    return `@ext:${p_label.replace(/[^a-z0-9_.-]+/gi, '_')}`;
}

/**
 * Causes an external-source delivery waits on. 'sys.phase_entered' is
 * derived from a phase actually entering, 'sys.op_end'/'operation
 * complete' from the end rule firing — everything else is a given input.
 */
function fn_sourceReqs(p_label: string, p_msgs: Draft[]): Draft[][] {
    if (p_label === "a phase's enter_on") {
        return [p_msgs.filter((d) => d.kind === 'phase' && !d.doomed)];
    }
    if (p_label === 'the end rule' || p_label === 'operation complete') {
        return [p_msgs.filter((d) => d.kind === 'end' && !d.doomed)];
    }
    return [];
}

/* ------------------------------------------------------------------ *
 *  The graph                                                           *
 * ------------------------------------------------------------------ */

/**
 * Fold an OpGraph into the collaboration story. Deterministic, pure;
 * the OpGraph input is never mutated.
 */
export function fn_collabGraph(p_graph: OpGraph): CollabGraph {
    const c_nodes = new Map<string, OpNode>();
    for (const n of p_graph.nodes) c_nodes.set(n.id, n);

    const c_cycleMsg = new Map<string, string>();
    for (const c of p_graph.cycles ?? []) {
        for (const ev of c.events) {
            if (!c_cycleMsg.has(ev)) c_cycleMsg.set(ev, c.msg);
        }
    }

    const c_events = p_graph.events ?? {};
    const liveOf = (ev: string): CollabLiveness => c_events[ev]?.liveness ?? 'dead';

    /* ---- index the emit-side edges (event -> consumer dock) ---------- */

    // 'trigger' edges carry consumer refs; phase/end dock by event+node.
    const c_edgeByPath = new Map<string, number[]>();
    const c_edgePhase = new Map<string, number[]>();
    const c_edgeEnd = new Map<string, number[]>();
    p_graph.edges.forEach((e, i) => {
        if (typeof e.event !== 'string' || e.event === '') return;
        if (e.kind === 'phase') {
            const k = `${e.event}|${e.to}`;
            const a = c_edgePhase.get(k); if (a === undefined) c_edgePhase.set(k, [i]); else a.push(i);
        } else if (e.kind === 'end') {
            const a = c_edgeEnd.get(e.event); if (a === undefined) c_edgeEnd.set(e.event, [i]); else a.push(i);
        } else if (e.kind === 'trigger' && e.consumer !== undefined) {
            const k = `${e.event}|${e.consumer.path}`;
            const a = c_edgeByPath.get(k); if (a === undefined) c_edgeByPath.set(k, [i]); else a.push(i);
        }
    });

    /* ---- the message list -------------------------------------------- */

    const msgs: Draft[] = [];
    const push = (d: Omit<Draft, 'reqs' | 'depth' | 'num' | 'doomed'>
        & { reqs?: Draft[][]; doomed?: boolean }): Draft => {
        const m: Draft = { reqs: [], depth: null, num: '—', doomed: false, ...d };
        msgs.push(m);
        return m;
    };

    /** actor id for a consumer dock — phases/end dock on the op. */
    const dockActor = (c: Dock): string =>
        (c.kind === 'enter_on' || c.kind === 'end') ? COLLAB_ACTOR_OP
            : (c.role ?? COLLAB_ACTOR_UNKNOWN);

    const dockKind = (c: Dock): CollabKind =>
        c.kind === 'trigger' ? 'start'
            : c.kind === 'gate' ? 'release'
            : c.kind === 'branch' ? 'branch'
            : c.kind === 'enter_on' ? 'phase' : 'end';

    const c_docks: Dock[] = [];

    /* collect docks + self messages from nodes, in document order */
    for (const n of p_graph.nodes) {
        if (n.kind === 'mission' && typeof n.role === 'string'
            && typeof n.mission === 'string') {
            const trig = n.trigger;
            if (trig !== undefined && trig.type === 'op.start') {
                c_docks.push({ event: 'op.start', kind: 'trigger', node: n.id, role: n.role });
            } else if (trig !== undefined && trig.type === 'event'
                && typeof trig.event === 'string' && trig.event !== '') {
                c_docks.push({
                    event: trig.event, kind: 'trigger', node: n.id,
                    role: n.role, ref: n.trigger_wait,
                });
            } else {
                // manual / no trigger — the operator starts it
                push({
                    from: COLLAB_ACTOR_OPERATOR, to: n.role, kind: 'start',
                    label: `start ${n.mission}`,
                    op_from: null, op_to: n.id, edge: null,
                    approval: n.approval !== undefined && n.approval !== 'auto'
                        ? n.approval : undefined,
                    live_base: 'operator',
                });
            }
        } else if (n.kind === 'gate') {
            for (const w of n.waits ?? []) {
                c_docks.push({
                    event: w.event, kind: 'gate', node: n.id, role: n.role, ref: w,
                });
            }
        } else if (n.kind === 'branch') {
            if (typeof n.if_event === 'string' && n.if_event !== '') {
                c_docks.push({
                    event: n.if_event, kind: 'branch', node: n.id,
                    role: n.role, ref: (n.waits ?? [])[0],
                });
            }
        } else if (n.kind === 'phase' && typeof n.enter_on === 'string') {
            c_docks.push({ event: n.enter_on, kind: 'enter_on', node: n.id });
        }
    }

    // the op end rule docks on '@op' — one consumer per listed event
    const c_end = c_nodes.get(OPGRAPH_OP_NODE)?.end_rule;
    if (c_end !== undefined) {
        for (const ev of typeof c_end.on === 'string' ? [c_end.on] : (c_end.on ?? [])) {
            c_docks.push({ event: ev, kind: 'end', node: OPGRAPH_OP_NODE });
        }
    }

    /* delivery messages — one per (producer, dock) */
    for (const c of c_docks) {
        const ev = c.event;
        const node = c_nodes.get(c.node);
        const toActor = dockActor(c);
        const kind = dockKind(c);
        const cmn = {
            event: ev, consumer: c.ref,
            approval: c.kind === 'trigger' && node?.approval !== undefined
                && node.approval !== 'auto' ? node.approval
                : c.kind === 'gate' && node?.operator === true ? 'operator' as Approval
                : undefined,
            timeout: c.kind === 'gate' || c.kind === 'branch' ? node?.timeout : undefined,
            on_timeout: c.kind === 'gate' || c.kind === 'branch' ? node?.on_timeout : undefined,
            cycle: c_cycleMsg.has(ev) || undefined,
            cycle_msg: c_cycleMsg.get(ev),
        };
        const label = c.kind === 'trigger' ? `start ${node?.mission ?? ''}`
            : c.kind === 'gate' ? `release ${node?.step ?? ''}`
            : c.kind === 'branch' ? `decide ${node?.then ?? ''}/${node?.else ?? 'standby'}`
            : c.kind === 'enter_on' ? `enter ${node?.phase ?? ''}`
            : 'OP_END';

        // emit-side edges for this dock
        const edgeIdx = c.kind === 'enter_on'
            ? (c_edgePhase.get(`${ev}|${c.node}`) ?? [])
            : c.kind === 'end' ? (c_edgeEnd.get(ev) ?? [])
            : (c.ref !== undefined ? (c_edgeByPath.get(`${ev}|${c.ref.path}`) ?? []) : []);
        for (const i of edgeIdx) {
            const e = p_graph.edges[i];
            const from = c_nodes.get(e.from)?.role ?? '';
            push({
                from, to: toActor, kind, label,
                op_from: e.from, op_to: c.node, edge: i,
                live_base: e.liveness ?? liveOf(ev),
                ...cmn,
            });
        }

        // non-emit producer sources for the same dock
        const sources = ev === 'op.start' ? ['op.start'] : (c_events[ev]?.sources ?? []);
        for (const s of sources) {
            push({
                from: fn_sourceActor(s), to: toActor, kind, label,
                op_from: null, op_to: c.node, edge: null,
                producer: s,
                live_base: liveOf(ev),
                ...cmn,
            });
        }

        // a consumed event nobody produces — the dead link
        if (edgeIdx.length === 0 && sources.length === 0) {
            push({
                from: COLLAB_ACTOR_UNKNOWN, to: toActor, kind, label,
                op_from: null, op_to: c.node, edge: null,
                live_base: 'dead', doomed: true,
                ...cmn,
            });
        }
    }

    /* branch then/else activations — self arrows to the target mission */
    p_graph.edges.forEach((e, i) => {
        if (e.kind !== 'branch') return;
        const b = c_nodes.get(e.from);
        const target = c_nodes.get(e.to);
        if (b === undefined || target === undefined) return;
        push({
            from: b.role ?? '', to: target.role ?? b.role ?? '', kind: 'branch',
            event: b.if_event, label: `${e.via} -> ${target.mission ?? e.to}`,
            op_from: e.from, op_to: e.to, edge: i,
            timeout: b.timeout, on_timeout: b.on_timeout,
            live_base: 'internal',
        });
    });

    /* self messages — actions + generator fan-out */
    for (const n of p_graph.nodes) {
        const role = n.role ?? '';
        if (n.kind === 'do') {
            push({
                from: role, to: role, kind: 'action',
                label: n.do ?? 'action',
                op_from: n.id, op_to: n.id, edge: null,
                live_base: 'internal',
            });
        } else if (n.kind === 'set') {
            push({
                from: role, to: role, kind: 'action',
                label: `set ${n.set ?? ''}`,
                op_from: n.id, op_to: n.id, edge: null,
                live_base: 'internal',
            });
        } else if (n.kind === 'approval') {
            for (const a of n.actions ?? []) {
                push({
                    from: role, to: role, kind: 'action',
                    label: a.do,
                    op_from: n.id, op_to: n.id, edge: null,
                    approval: a.approval !== undefined && a.approval !== 'auto'
                        ? a.approval : undefined,
                    live_base: 'internal',
                });
            }
        } else if (n.kind === 'generator') {
            push({
                from: role, to: role, kind: 'fanout',
                label: `${n.gen?.type ?? 'gen'} fan-out`,
                op_from: n.id, op_to: n.id, edge: null,
                live_base: 'internal',
            });
            for (const g of n.gated_actions ?? []) {
                push({
                    from: role, to: role, kind: 'action',
                    label: g,
                    op_from: n.id, op_to: n.id, edge: null,
                    approval: 'operator',
                    live_base: 'internal',
                });
            }
        }
    }

    /* ---- causal requirements ------------------------------------------ */

    /** activation messages of a mission node = deliveries landing on it. */
    const c_act = new Map<string, Draft[]>();
    for (const m of msgs) {
        if (m.op_to === null) continue;
        if (m.kind !== 'start' && m.kind !== 'branch') continue;
        const a = c_act.get(m.op_to);
        if (a === undefined) c_act.set(m.op_to, [m]); else a.push(m);
    }

    /**
     * Deliveries into a mission's blocking gates — step-ordered req
     * groups: each 'event'/all_of term is its own AND group, every
     * any_of term merges into one OR group (the first arrival frees it).
     */
    const c_gateReqs = (p_mission: string, p_before: number): Draft[][] => {
        const reqs: Draft[][] = [];
        for (const n of p_graph.nodes) {
            if (n.kind !== 'gate' || n.role === undefined) continue;
            const nm = `${n.role}/${n.mission}`;
            if (nm !== p_mission) continue;
            if (n.blocking !== true) continue;
            const idx = n.step_index ?? Number.MAX_SAFE_INTEGER;
            if (idx >= p_before) continue;
            const anyOf: Draft[] = [];
            for (const w of n.waits ?? []) {
                const got = msgs.filter((m) =>
                    m.consumer !== undefined && m.consumer.path === w.path);
                if (w.gate_key === 'any_of') anyOf.push(...got);
                else reqs.push(got);
            }
            if (anyOf.length > 0) reqs.push(anyOf);
        }
        return reqs;
    };

    /** mission node id a step-level node belongs to ('r/m/s' -> 'r/m'). */
    const missionOf = (p_node: string): string => {
        const i = p_node.lastIndexOf('/');
        return i < 0 ? p_node : p_node.slice(0, i);
    };

    for (const m of msgs) {
        if (m.reqs.length > 0 || m.doomed) continue;
        if (m.producer !== undefined) {
            m.reqs = fn_sourceReqs(m.producer, msgs);
            continue;
        }
        if (m.op_from === null) {
            // manual start / the doomed dead link — a root or never
            continue;
        }
        if (m.edge !== null && p_graph.edges[m.edge]?.kind === 'branch') {
            // a then/else activation — 'then' waits for the if_event
            // delivery into the branch step; 'else' fires on timeout,
            // so reaching the branch inside an active mission is enough.
            const e = p_graph.edges[m.edge];
            if (e.via === 'then') {
                m.reqs = [msgs.filter((d) => d.op_to === e.from && !d.doomed)];
            } else {
                m.reqs = [c_act.get(missionOf(e.from)) ?? []];
            }
            continue;
        }
        // produced inside a mission — activation + blocking gates before it
        const mission = missionOf(m.op_from);
        const node = c_nodes.get(m.op_from);
        const idx = node?.step_index ?? Number.MAX_SAFE_INTEGER;
        const reqs: Draft[][] = [];
        reqs.push(c_act.get(mission) ?? []);
        reqs.push(...c_gateReqs(mission, idx));
        m.reqs = reqs;
    }

    /* ---- least fixpoint over depths ------------------------------------ */

    for (let changed = true; changed;) {
        changed = false;
        for (const m of msgs) {
            if (m.doomed || m.depth !== null) continue;
            if (m.reqs.length === 0) { m.depth = 1; changed = true; continue; }
            let maxMin = -1;
            let ok = true;
            for (const g of m.reqs) {
                let min = Number.MAX_SAFE_INTEGER;
                for (const d of g) {
                    if (d.depth !== null && d.depth < min) min = d.depth;
                }
                if (min === Number.MAX_SAFE_INTEGER) { ok = false; break; }
                if (min > maxMin) maxMin = min;
            }
            if (ok) { m.depth = 1 + maxMin; changed = true; }
        }
    }

    /* ---- numbers: depth cohort, .i suffix on siblings ------------------- */

    const c_order = (m: Draft): string =>
        `${m.from}|${m.event ?? ''}|${m.to}|${m.kind}|${m.op_from ?? ''}|` +
        `${m.op_to ?? ''}|${m.consumer?.path ?? ''}|${m.label}`;

    const byDepth = new Map<number, Draft[]>();
    for (const m of msgs) {
        if (m.depth === null) continue;
        const a = byDepth.get(m.depth);
        if (a === undefined) byDepth.set(m.depth, [m]); else a.push(m);
    }
    const sorted: Draft[] = [];
    for (const d of [...byDepth.keys()].sort((a, b) => a - b)) {
        const grp = (byDepth.get(d) ?? []).sort((a, b) =>
            c_order(a) < c_order(b) ? -1 : c_order(a) > c_order(b) ? 1 : 0);
        grp.forEach((m, i) => { m.num = grp.length === 1 ? `${d}` : `${d}.${i + 1}`; });
        sorted.push(...grp);
    }
    // dead/unreachable last, in the same canonical order
    const dead = msgs.filter((m) => m.depth === null)
        .sort((a, b) => (c_order(a) < c_order(b) ? -1 : 1));
    sorted.push(...dead);

    /* ---- liveness for self/derived messages ---------------------------- */

    const c_liveMemo = new Map<Draft, CollabLiveness>();
    const c_liveBusy = new Set<Draft>();
    const fn_msgLiveness = (m: Draft): CollabLiveness => {
        const memo = c_liveMemo.get(m);
        if (memo !== undefined) return memo;
        // LIV-003 cycle: a member reached while it is being computed —
        // the cyclic path contributes nothing live.
        if (c_liveBusy.has(m)) return 'dead';
        let out: CollabLiveness;
        // a real delivery carries its own liveness (edge / event /
        // producer kind); self + branch-activation messages inherit
        // the weakest of their resolved requirements — across AND
        // groups the weakest term, inside an OR group the strongest
        // resolved alternative.
        if (m.doomed) out = 'dead';
        else if (m.producer !== undefined
            || (m.edge !== null && m.kind !== 'branch')) {
            out = m.live_base ?? 'internal';
        } else {
            c_liveBusy.add(m);
            out = m.live_base ?? 'internal';
            let saw = false;
            for (const g of m.reqs) {
                let best: CollabLiveness | undefined;
                for (const d of g) {
                    if (d.depth === null) continue;
                    const l = fn_msgLiveness(d);
                    best = best === undefined ? l : fn_strongest(best, l);
                }
                if (best !== undefined) { out = fn_weakest(out, best); saw = true; }
            }
            if (!saw && m.reqs.length > 0) out = 'dead';
            c_liveBusy.delete(m);
        }
        c_liveMemo.set(m, out);
        return out;
    };

    /* ---- actors -------------------------------------------------------- */

    const actors: CollabActor[] = [];
    const c_extSeen = new Map<string, CollabActor>();
    const extActor = (id: string): CollabActor => {
        let a = c_extSeen.get(id);
        if (a === undefined) {
            a = { id, kind: 'external', name: fn_extName(id), icon: fn_extIcon(id) };
            c_extSeen.set(id, a);
        }
        return a;
    };

    const usedExt: string[] = [];
    const markExt = (id: string): void => {
        if (id === '') return;
        extActor(id);
        if (!usedExt.includes(id)) usedExt.push(id);
    };

    for (const m of sorted) {
        if (c_nodes.get(m.from)?.kind !== 'role') markExt(m.from);
        if (c_nodes.get(m.to)?.kind !== 'role') markExt(m.to);
    }
    for (const n of p_graph.nodes) {
        if (n.kind !== 'role' || n.role === undefined) continue;
        actors.push({
            id: n.id, kind: 'role', name: n.role,
            count: n.count, vehicle: n.vehicle,
            requires: n.requires !== undefined ? [...n.requires] : undefined,
            icon: fn_roleIcon(n.requires),
        });
    }
    const EXT_ORDER = [
        COLLAB_ACTOR_OP, COLLAB_ACTOR_OPERATOR, COLLAB_ACTOR_WM,
    ];
    usedExt.sort((a, b) => {
        const ra = EXT_ORDER.indexOf(a);
        const rb = EXT_ORDER.indexOf(b);
        const ka = ra < 0 ? (a.startsWith('@module:') ? 10 : a === COLLAB_ACTOR_UNKNOWN ? 30 : 20) : ra;
        const kb = rb < 0 ? (b.startsWith('@module:') ? 10 : b === COLLAB_ACTOR_UNKNOWN ? 30 : 20) : rb;
        return ka !== kb ? ka - kb : (a < b ? -1 : a > b ? 1 : 0);
    });
    for (const id of usedExt) actors.push(c_extSeen.get(id) as CollabActor);

    /* ---- findings ------------------------------------------------------- */

    const findings: CollabFinding[] = [];
    for (const ev of Object.keys(c_events).sort()) {
        if (c_events[ev]?.liveness !== 'dead') continue;
        const consumers = msgs.filter((m) => m.event === ev && m.op_to !== null);
        if (consumers.length === 0) continue;
        findings.push({
            kind: 'dead', event: ev,
            msg: `event '${ev}' has no producer — its ${consumers.length} wait(s) can never release`,
        });
    }
    for (const c of p_graph.cycles ?? []) {
        findings.push({ kind: 'cycle', events: [...c.events], msg: c.msg });
    }

    /* ---- emit ----------------------------------------------------------- */

    const messages: CollabMessage[] = sorted.map((m, i) => {
        const out: CollabMessage = {
            id: `m${i + 1}`,
            num: m.num,
            from: m.from, to: m.to, kind: m.kind,
            label: m.label,
            op_from: m.op_from, op_to: m.op_to, edge: m.edge,
            liveness: fn_msgLiveness(m),
            depth: m.depth,
            dead: m.depth === null,
        };
        if (m.event !== undefined) out.event = m.event;
        if (m.consumer !== undefined) out.consumer = m.consumer;
        if (m.producer !== undefined) out.producer = m.producer;
        if (m.timeout !== undefined) out.timeout = m.timeout;
        if (m.on_timeout !== undefined) out.on_timeout = m.on_timeout;
        if (m.approval !== undefined) out.approval = m.approval;
        if (m.cycle === true) out.cycle = true;
        if (m.cycle_msg !== undefined) out.cycle_msg = m.cycle_msg;
        return out;
    });

    return {
        schema: COLLAB_SCHEMA, gen: COLLAB_GEN,
        op: p_graph.op, op_hash: p_graph.op_hash,
        actors, messages, findings,
    };
}

/** canonical-JSON string of the collaboration graph. */
export function fn_collabJson(p_graph: CollabGraph): string {
    return fn_canonicalJson(p_graph);
}
