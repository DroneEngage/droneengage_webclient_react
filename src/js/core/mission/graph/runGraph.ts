/**
 * TASK-SG-06 — runGraph: the RUNTIME story graph (de.rungraph/1).
 *
 * Where opGraph.ts is the static "possible paths" half of the Mission
 * Story Graph, this module is the "what actually happened" half: the
 * observed run folded into a causal graph.
 *
 *   nodes — 'unit/mission#activation[/step]' (a re-activation is #2,
 *           never an overwrite), plus the runtime-only kinds that have
 *           no static counterpart: an event envelope ('emit'), a
 *           cond/fact/time_at release cause ('cause'), an allocation
 *           round ('alloc'), a sector takeover ('takeover'), a
 *           world-model target lifecycle ('wm'), an operator action
 *           ('operator'), an approval episode ('approval'), a
 *           separation episode ('sep'), a fault mark ('fault'), and
 *           the GREY placeholder '?' — a producer/consumer the
 *           observed stream proves existed but never reported
 *           (observed: false, `candidates` from the OpGraph trigger
 *           edges, '?' when no graph is known).
 *   edges — 'fired' (event name + envelope id + from -> to; a gate
 *           release binds its exact cause via the journal's id=/src=
 *           tokens) and 'switch' (mission -> mission on the same unit,
 *           `cause` = the firing node's id / 'seq' / '?').
 *   Gate semantics — all_of: one fired edge per term (the releasing
 *           term carries released: true); any_of: the first arrival is
 *           the cause, later in-window arrivals carry late: true;
 *           cond/fact/time_at/arrive_at: one 'cause' node of that
 *           kind, no envelope.
 *
 * PARTIAL BY DESIGN: every node and edge carries seen_by[] — the
 * parties whose journal/status reported the fact. A release whose
 * emitter was not observed binds a grey placeholder instead of
 * dropping the edge, so a truncated collection still tells a
 * connected story.
 *
 * The build is append-only and incremental: CRunGraphBuilder consumes
 * a live RunState (the 1087/1090 feed, flush by flush) or a merged
 * ReplayModel once; fn_runGraphAt(graph, cursor) is the t <= cursor
 * view. Deterministic order for equal t_ms: emit-before-release (a
 * release at the same instant always sees the emit that caused it),
 * then fleet order (unit id), then the journal index. Envelope-keyed
 * nodes upgrade
 * grey -> observed in place when a late journal arrives, so the
 * canonical form does not depend on ingest order.
 *
 * Pure module — no DOM, no timers, no sockets.
 */

import { fn_canonicalJson } from '../canonicalJson';
import type { OpConsumerRef, OpGraph, OpNode } from './opGraph';
import type {
    RunHistoryEntry, RunEventMark, RunState, RunUnit,
} from '../run/runStore';
import type { ReplayModel } from '../replay/merge';

/* ------------------------------------------------------------------ *
 *  de.rungraph/1 — the shape                                          *
 * ------------------------------------------------------------------ */

export const RUNGRAPH_SCHEMA = 'de.rungraph/1';
/** graph generator version — bump when the node/edge vocabulary changes. */
export const RUNGRAPH_GEN = 1;

export type RunNodeState = 'active' | 'done' | 'faulted' | 'preempted' | 'timeout';

export type RunNodeKind =
    | 'mission'      // unit/mission#act — one activation of a mission
    | 'step'         // unit/mission#act/step — a step that waited/fired
    | 'emit'         // an event envelope (observed or grey placeholder)
    | 'cause'        // a cond/fact/time_at release cause (no envelope)
    | 'alloc'        // an allocation round (~alloc/<aid>)
    | 'takeover'     // a sector takeover
    | 'wm'           // a world-model target lifecycle
    | 'operator'     // a GCS operator action
    | 'approval'     // an approval episode
    | 'sep'          // a separation episode with one peer
    | 'fault'        // a fault/error mark
    | '?';           // grey placeholder — proven, never observed

export interface RunGraphNode {
    id: string;                      // 'unit/mission#act[/step]' | env/<id> | ~…
    kind: RunNodeKind;
    /** owning party; '' for fleet-level nodes, '?' for grey placeholders. */
    unit: string;
    /** the unit's role at observation ('' unknown). */
    role: string;
    /** the static OpGraph node this maps to (null = no static match). */
    tmpl: string | null;
    t_open: number;                  // fleet ms the span opened / the mark
    t_close: number | null;          // null while the span is open
    state: RunNodeState;
    /** false = GREY placeholder (proven by a consumer, never seen). */
    observed: boolean;
    /** parties whose journal/status reported this node. */
    seen_by: string[];
    /** activation number (mission/step nodes). */
    act?: number;
    mission?: string;
    step?: string;
    /** emit nodes: the event name / envelope id. */
    event?: string;
    env?: string;
    /** relayed copies collapsed here (emit nodes). */
    relayed?: number;
    /** cause nodes: 'cond' | 'fact' | 'time_at'. */
    cause_kind?: 'cond' | 'fact' | 'time_at';
    /** grey nodes: candidate emitters/consumers from the OpGraph. */
    candidates?: string[];
    /** operator/approval/wm/fault: the journal's own words. */
    label?: string;
    /** approval/wm outcome ('ok' | 'denied' | 'timeout' | wm state). */
    outcome?: string;
}

export interface RunGraphEdge {
    kind: 'fired' | 'switch';
    from: string;
    to: string;
    t_ms: number;
    seen_by: string[];
    /** fired edges: the event carried + the envelope id when known. */
    event?: string;
    env?: string;
    /** switch edges: the firing node's id / 'seq' / '?'. */
    cause?: string;
    /** all_of edges: the satisfied term's index inside gate.all_of. */
    term?: number;
    /** the firing that released the gate (all_of marks it). */
    released?: boolean;
    /** any_of: an arrival after the cause, before the close. */
    late?: boolean;
}

export interface RunGraph {
    schema: typeof RUNGRAPH_SCHEMA;
    gen: number;
    run: string;
    /** merged extent in fleet ms (null when empty). */
    t0: number | null;
    t1: number | null;
    nodes: Record<string, RunGraphNode>;
    edges: RunGraphEdge[];
    /** node ids with no static OpGraph match (empty without a graph). */
    divergence: string[];
    /** observed message deliveries (edges stay causal-only) — an
     *  addressed send (env.tgt) or a proven reception (a consumer's
     *  EVENT_IN-style sighting binding the envelope). Optional:
     *  pre-delivery snapshots/fixtures carry none. */
    deliveries?: RunDelivery[];
}

/** one observed delivery between parties. */
export interface RunDelivery {
    t_ms: number;
    /** emitting party ('?' when unknown). */
    src: string;
    /** receiver party — '@fleet' for broadcast envelopes. */
    dst: string;
    event: string;
    /** the envelope id when known. */
    env?: string;
    /** 'addressed' = env.tgt send; 'received' = consumer latched it. */
    via: 'addressed' | 'received';
}

/* ------------------------------------------------------------------ *
 *  Static lookups (the optional OpGraph)                              *
 * ------------------------------------------------------------------ */

interface OpLookup {
    nodes: Map<string, OpNode>;
    /** event name -> sorted candidate producer node ids. */
    producers: Map<string, string[]>;
    /** event name -> sorted consumer node ids. */
    consumers: Map<string, string[]>;
    /** role|event -> emit nodes (for emit tmpl resolution). */
    emits: Map<string, OpNode[]>;
    /** role/mid mission node -> its trigger ('event' only). */
    triggers: Map<string, string>;
}

function fn_opLookup(p_op: OpGraph | null | undefined): OpLookup {
    const lk: OpLookup = {
        nodes: new Map(), producers: new Map(), consumers: new Map(),
        emits: new Map(), triggers: new Map(),
    };
    if (p_op === null || p_op === undefined) return lk;
    for (const n of p_op.nodes) {
        lk.nodes.set(n.id, n);
        if (n.kind === 'emit' && typeof n.event === 'string' &&
            typeof n.role === 'string') {
            const key = `${n.role}|${n.event}`;
            let arr = lk.emits.get(key);
            if (arr === undefined) { arr = []; lk.emits.set(key, arr); }
            arr.push(n);
        }
        if (n.kind === 'mission' && typeof n.role === 'string' &&
            typeof n.mission === 'string' &&
            n.trigger?.type === 'event' && typeof n.trigger.event === 'string') {
            lk.triggers.set(`${n.role}/${n.mission}`, n.trigger.event);
        }
    }
    const addUnique = (m: Map<string, string[]>, k: string, v: string): void => {
        let arr = m.get(k);
        if (arr === undefined) { arr = []; m.set(k, arr); }
        if (arr.indexOf(v) < 0) arr.push(v);
    };
    for (const e of p_op.edges) {
        if (typeof e.event !== 'string' || e.event === '') continue;
        if (e.kind === 'trigger' || e.kind === 'phase' || e.kind === 'end') {
            addUnique(lk.producers, e.event, e.from);
            addUnique(lk.consumers, e.event, e.to);
        }
    }
    for (const arr of lk.producers.values()) arr.sort();
    for (const arr of lk.consumers.values()) arr.sort();
    return lk;
}

/* ------------------------------------------------------------------ *
 *  Observations — the normalized stream the builder consumes          *
 * ------------------------------------------------------------------ */

/** emit sightings sort before everything else at equal t, closes last —
 *  "emit-before-release" holds across units, not just inside a journal. */
const OBS_EMIT = 0;
const OBS_LINE = 1;
const OBS_CLOSE = 2;

interface GraphObs {
    t_ms: number;
    unit: string;
    /** position inside its own journal/feed (deterministic tie-break). */
    index: number;
    rank: number;
    /** a unit-history entry (unit = the journal writer). */
    entry?: RunHistoryEntry;
    /** a run-level event mark (unit = the envelope src). */
    mark?: RunEventMark;
    /** a replay-only observation (OPERATOR action text). */
    replay?: { text: string };
}

const RE_EMIT_TEXT = /^(?:emit|relay|event)\s+(\S+)/;
const RE_TRIGGER_TEXT = /^trigger\s+(\S+)/;
const RE_PREEMPT_TEXT = /^preempted\b/;
const RE_PREEMPT_EV = /\(([^)\s]+)/;
const RE_SEP_HIT = /(\S+)\s+h=([\d.]+)\s+v=([\d.]+)/g;
const RE_UNDELIVERED = /^UNDELIVERED\s+\S*?:(\S+?)(?::\d+)?$/;
const RE_SENSOR_GATE = /gate\s+(\S+)\s+released by\s+(\S+)|branch\s+(\S+)\s*->\s*\S+\s*\(([^)]+)\)/;
const RE_SENSOR_BY = /\bby\s+([^\s)]+)/;
const RE_GEN = /^GEN\s+(\S+)\s+(\d+)\s+items/;
const RE_GEN_STEP = /^GEN_STEP\s+(\S+):(\d+)\s+(\S+)/;

function fn_kvToken(p_text: string, p_key: string): string | null {
    const m = new RegExp('(?:^|\\s)' + p_key + '=([^\\s)]+)').exec(p_text);
    return m !== null ? m[1] : null;
}

/**
 * 'cond…' | 'fact…' | 'time_at…' | 'arrive_at…' -> a cause-node kind;
 * anything else is an event name.
 */
function fn_causeKind(p_by: string): 'cond' | 'fact' | 'time_at' | null {
    if (/^cond\b/.test(p_by) || p_by === 'cond') return 'cond';
    if (/^fact\b/.test(p_by)) return 'fact';
    if (/^(?:time_at|arrive_at)\b/.test(p_by)) return 'time_at';
    return null;
}

/** one world-model fusion on a unit: target tid <- fact event/src. */
interface WmFusion {
    t_ms: number;
    tid: string;
    upd: boolean;
    event: string;
    src: string;
}

const RE_FACT_NEW = /^FACT_NEW\s+(\S+)\s+src=(\S+)\s+id=(\S+)/;
const RE_WM_FUSE = /^(WM_NEW|WM_UPDATE)\s+(\S+)/;

interface PendingCause {
    event: string;
    env: string;
    src: string;
    t_ms: number;
    preempt: boolean;
}

/** per-unit fold state — the live cursor the graph is built over. */
interface GraphUnitCtx {
    unit: string;
    role: string;
    name: string;
    /** absolute count of history entries consumed (incl. dropped). */
    seen: number;
    /** P4A-04: sv.seen sighting keys already folded (the run store
     *  keeps the accumulated log - each 1087 carries only a delta). */
    seen_evs: Set<string>;
    cur_act: string | null;      // nav-lane activation node id
    cur_mission: string | null;
    cur_seq: number | null;
    /** mission -> open activation node (nav + sensor lanes). */
    open_act: Map<string, string>;
    act_n: Map<string, number>;
    /** `${actId}|${step}` -> open step node. */
    open_step: Map<string, string>;
    pending: PendingCause[];
    sensors: Set<string>;
    appr_open: string[];
    appr_n: number;
    sep_open: Map<string, string>;
    sep_n: Map<string, number>;
    fault_n: number;
    op_n: number;
    /** GEN provenance: instance key / 'aid:index' -> template mission. */
    gen_inst: Map<string, string>;
}

/* ------------------------------------------------------------------ *
 *  The builder                                                        *
 * ------------------------------------------------------------------ */

/**
 * Incremental, append-only RunGraph builder. `fn_noteRun` consumes the
 * run's new history/event entries since the last call (the impure
 * wrapper's 200 ms flush); `fn_noteModel` folds a ReplayModel once.
 * `fn_graph` materializes the current graph; `fn_view` is the cursor.
 */
export class CRunGraphBuilder {

    private m_op: OpLookup;
    private m_run = '';
    private m_units = new Map<string, GraphUnitCtx>();
    private m_nodes = new Map<string, RunGraphNode>();
    private m_edges: RunGraphEdge[] = [];
    private m_edge_keys = new Map<string, RunGraphEdge>();
    private m_deliveries: RunDelivery[] = [];
    private m_delivery_keys = new Set<string>();
    private m_events_seen = 0;
    private m_t0: number | null = null;
    private m_t1 = 0;
    /** bumps on every mutation (node/edge/delivery/seen_by) — a view
     *  memo can detect a graph that changed without new input rows
     *  (e.g. a deferred 'seen' sighting finally binding its envelope). */
    private m_ver = 0;
    /** envelope id -> emit node id (grey placeholders share the key and
     *  upgrade in place when the emit's journal arrives). */
    private m_env = new Map<string, string>();
    /** 'src|name|t' -> emit node id (id-less envelopes). */
    private m_emit_key = new Map<string, string>();
    /** event name -> emit node ids in creation order. */
    private m_by_event = new Map<string, string[]>();
    private m_models: ReplayModel[] = [];
    /** unit -> its world-model fusions in journal order: the fact
     *  (event + emitter) behind each WM_NEW/WM_UPDATE, so a local
     *  sys.target_* trigger binds the remote emit that caused it. */
    private m_wm_fused = new Map<string, WmFusion[]>();
    /** live 'seen' fusion rows already recorded. */
    private m_wm_live = new Set<string>();

    constructor(p_op?: OpGraph | null) {
        this.m_op = fn_opLookup(p_op);
    }

    /* -------------------------------------------- inputs ---------- */

    /** consume whatever a RunState gained since the last call. */
    fn_noteRun(p_run: RunState): void {
        if (p_run === null || p_run === undefined) return;
        if (this.m_run === '') this.m_run = p_run.run_id;
        const obs: GraphObs[] = [];
        const events_base = p_run.events_dropped;
        const events_start = Math.max(0, Math.max(this.m_events_seen, events_base)
            - events_base);
        // envelopes this flush will register — 'seen' sightings may test
        // against both the registered ids and this batch's marks
        const batch_env = new Set<string>();
        const batch_names = new Set<string>();
        for (let i = events_start; i < p_run.events.length; ++i) {
            const m = p_run.events[i];
            if (m.id !== '') batch_env.add(m.id);
            if (m.name !== '') batch_names.add(m.name);
        }
        for (const unit of p_run.units.values()) {
            const ctx = this.fn_unitCtx(unit.party_id, unit);
            const base = unit.history_dropped;
            const start = ctx.seen - base;
            for (let i = Math.max(0, start); i < unit.history.length; ++i) {
                const e = unit.history[i];
                obs.push({
                    t_ms: e.t_ms, unit: unit.party_id, index: base + i,
                    rank: this.fn_entryRank(e), entry: e,
                });
            }
            ctx.seen = base + unit.history.length;
            // P4A-04: the 1087 'seen' list is the live feed's reception
            // proof — each entry's eid binds the exact emit envelope.
            const sv_seen = unit.status.seen;
            this.fn_liveFusions(unit.party_id, sv_seen,
                unit.status.status_fleet_ms ?? 0);
            for (let i = 0; i < sv_seen.length; ++i) {
                const se = sv_seen[i];
                const key = (se.eid !== undefined && se.eid !== '')
                    ? se.eid
                    : `${se.n}|${se.src}|${se.t}`;
                if (ctx.seen_evs.has(key)) continue;
                // a sighting consumed before its emit mark lands can
                // never bind — hold it for the next flush instead
                const known = (se.eid !== undefined && se.eid !== '')
                    ? (this.m_env.has(se.eid) || batch_env.has(se.eid))
                    : (this.m_by_event.has(se.n ?? '') ||
                       batch_names.has(se.n ?? ''));
                if (!known) continue;
                ctx.seen_evs.add(key);
                const t_ms = (typeof se.t === 'number' && se.t > 0)
                    ? se.t
                    : ((typeof se.at === 'number' && se.at > 0)
                        ? se.at : (unit.status.status_fleet_ms ?? 0));
                obs.push({
                    t_ms, unit: unit.party_id,
                    index: base + unit.history.length + i,
                    rank: OBS_EMIT,
                    entry: {
                        t_ms, clock: 'fleet', kind: 'event',
                        text: `event ${se.n} seen (from ${se.src})`,
                        event: se.n,
                        cause_id: (se.eid !== undefined && se.eid !== '')
                            ? se.eid : undefined,
                        cause_src: (se.src !== undefined && se.src !== '')
                            ? se.src : undefined,
                    },
                });
            }
        }
        for (let i = events_start; i < p_run.events.length; ++i) {
            const m = p_run.events[i];
            obs.push({
                t_ms: m.t_ms, unit: m.src, index: events_base + i,
                rank: OBS_EMIT, mark: m,
            });
        }
        this.m_events_seen = events_base + p_run.events.length;
        this.fn_process(obs);
    }

    /** fold a merged replay model once (journal-side build). */
    fn_noteModel(p_model: ReplayModel): void {
        if (p_model === null || p_model === undefined) return;
        if (this.m_models.indexOf(p_model) >= 0) return;
        this.m_models.push(p_model);
        if (this.m_run === '') this.m_run = p_model.run;

        /* GEN/GEN_STEP provenance first — the generated lanes' static
         * targets are known before the fold entries that use them. */
        for (const e of p_model.stream) {
            // de_comm journals GEN/GEN_STEP as their own kind or as a
            // NOTE whose text opens with the tag
            if (e.line.kind !== 'GEN' && e.line.kind !== 'GEN_STEP' &&
                /^GEN(?:_STEP)?\s/.test(e.line.text) !== true) continue;
            const ctx = this.fn_unitCtx(e.unit, null);
            const gm = RE_GEN.exec(e.line.text);
            if (gm !== null) {
                const inst = fn_kvToken(e.line.text, 'inst');
                const aid = fn_kvToken(e.line.text, 'aid');
                if (inst !== null) ctx.gen_inst.set(inst, gm[1]);
                if (aid !== null) ctx.gen_inst.set(`${aid}:*`, gm[1]);
                continue;
            }
            const gs = RE_GEN_STEP.exec(e.line.text);
            if (gs !== null) ctx.gen_inst.set(`${gs[1]}:${gs[2]}`, gs[3]);
        }

        this.fn_wmFusions(p_model);

        const obs: GraphObs[] = [];
        for (const fold of p_model.units) {
            const ctx = this.fn_unitCtx(fold.unit, null);
            ctx.name = fold.name;
            if (fold.role !== '') ctx.role = fold.role;
            for (let i = ctx.seen; i < fold.history.length; ++i) {
                const e = fold.history[i];
                obs.push({
                    t_ms: e.t_ms, unit: fold.unit, index: i,
                    rank: this.fn_entryRank(e), entry: e,
                });
            }
            ctx.seen = fold.history.length;
        }
        for (let i = 0; i < p_model.events.length; ++i) {
            const m = p_model.events[i];
            obs.push({
                t_ms: m.t_ms, unit: m.src, index: i, rank: OBS_EMIT, mark: m,
            });
        }
        for (const a of p_model.operator_actions) {
            obs.push({
                t_ms: a.t_ms, unit: a.unit, index: 0, rank: OBS_LINE,
                replay: { text: a.text },
            });
        }
        this.fn_process(obs);
        this.fn_wmTargets(p_model);
    }

    /* --------------------------------------------- output --------- */

    /** the mutation count — unchanged between two calls means the
     *  materialized graph is still current. */
    fn_ver(): number {
        return this.m_ver;
    }

    /** the materialized graph (deterministic edge/node ordering). */
    fn_graph(): RunGraph {
        const nodes: Record<string, RunGraphNode> = {};
        for (const [id, n] of this.m_nodes) nodes[id] = this.fn_nodeOut(n);
        const edges = this.m_edges.map(
            (e) => ({ ...e, seen_by: [...e.seen_by] }));
        edges.sort((a, b) =>
            (a.t_ms - b.t_ms) ||
            (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) ||
            (a.to < b.to ? -1 : a.to > b.to ? 1 : 0) ||
            (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
            ((a.term ?? -1) - (b.term ?? -1)));
        const divergence: string[] = [];
        for (const n of this.m_nodes.values()) {
            if (n.tmpl === null && n.observed === true &&
                (n.kind === 'mission' || n.kind === 'step' || n.kind === 'emit')) {
                divergence.push(n.id);
            }
        }
        divergence.sort();
        const deliveries = [...this.m_deliveries].sort((a, b) =>
            (a.t_ms - b.t_ms) ||
            (a.src < b.src ? -1 : a.src > b.src ? 1 : 0) ||
            (a.dst < b.dst ? -1 : a.dst > b.dst ? 1 : 0));
        return {
            schema: RUNGRAPH_SCHEMA, gen: RUNGRAPH_GEN, run: this.m_run,
            t0: this.m_t0, t1: this.m_t0 === null ? null : this.m_t1,
            nodes, edges, divergence, deliveries,
        };
    }

    /* ------------------------------------------------ internals --- */

    private fn_nodeOut(p_n: RunGraphNode): RunGraphNode {
        return { ...p_n, seen_by: [...p_n.seen_by] };
    }

    private fn_unitCtx(p_unit: string, p_ref: RunUnit | null): GraphUnitCtx {
        let ctx = this.m_units.get(p_unit);
        if (ctx === undefined) {
            ctx = {
                unit: p_unit, role: '', name: p_unit, seen: 0,
                seen_evs: new Set(),
                cur_act: null, cur_mission: null, cur_seq: null,
                open_act: new Map(), act_n: new Map(), open_step: new Map(),
                pending: [], sensors: new Set(), appr_open: [], appr_n: 0,
                sep_open: new Map(), sep_n: new Map(), fault_n: 0, op_n: 0,
                gen_inst: new Map(),
            };
            this.m_units.set(p_unit, ctx);
        }
        if (p_ref !== null) {
            const role = p_ref.status.role ?? p_ref.roster?.role ?? '';
            if (role !== '') ctx.role = role;
            if (p_ref.name !== '') ctx.name = p_ref.name;
        }
        return ctx;
    }

    /** journal kinds that close a span sort last at equal t. */
    private fn_entryRank(p_e: RunHistoryEntry): number {
        if (p_e.kind === 'event' && RE_EMIT_TEXT.test(p_e.text)) {
            return OBS_EMIT;
        }
        if ((p_e.kind === 'gate' && p_e.gate !== 'open') ||
            p_e.kind === 'mission') {
            return OBS_CLOSE;
        }
        return OBS_LINE;
    }

    /** the deterministic stream order: t, emit-before-release rank,
     *  marks before journal sightings (a receiver's own mark carries
     *  the envelope's src as unit and would otherwise sort after the
     *  receiver's 'event … latched' entry — leaving it unbound), then
     *  fleet order (unit id), then the journal index. */
    private fn_process(p_obs: GraphObs[]): void {
        p_obs.sort((a, b) =>
            (a.t_ms - b.t_ms) ||
            (a.rank - b.rank) ||
            (((a.mark !== undefined) ? 0 : 1) -
             ((b.mark !== undefined) ? 0 : 1)) ||
            (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0) ||
            (a.index - b.index));
        for (const o of p_obs) {
            if (this.m_t0 === null) this.m_t0 = o.t_ms;
            if (o.t_ms < this.m_t0) this.m_t0 = o.t_ms;
            if (o.t_ms > this.m_t1) this.m_t1 = o.t_ms;
            if (o.mark !== undefined) this.fn_mark(o);
            else if (o.replay !== undefined) this.fn_replayObs(o);
            else if (o.entry !== undefined) this.fn_entry(o);
        }
    }

    private fn_seen(p_n: { seen_by: string[] }, p_unit: string): void {
        if (p_n.seen_by.indexOf(p_unit) < 0) {
            p_n.seen_by.push(p_unit);
            p_n.seen_by.sort();
            this.m_ver++;
        }
    }

    private fn_node(p_id: string, p_init: RunGraphNode): RunGraphNode {
        let n = this.m_nodes.get(p_id);
        if (n === undefined) {
            n = p_init;
            this.m_nodes.set(p_id, n);
            this.m_ver++;
        }
        return n;
    }

    private fn_edge(p_e: RunGraphEdge, p_seen: string): void {
        const key = `${p_e.kind}|${p_e.from}|${p_e.to}|${p_e.event ?? ''}|` +
            `${p_e.env ?? ''}|${p_e.term ?? ''}|${p_e.late === true ? 'L' : ''}`;
        const prev = this.m_edge_keys.get(key);
        if (prev !== undefined) {
            this.fn_seen(prev, p_seen);
            return;
        }
        p_e.seen_by = [p_seen];
        this.m_edge_keys.set(key, p_e);
        this.m_edges.push(p_e);
        this.m_ver++;
    }

    /** a delivery is recorded once per (envelope, receiver). */
    private fn_delivery(p_d: RunDelivery): void {
        const key = `${p_d.env ??
            `${p_d.src}|${p_d.event}|${p_d.t_ms}`}|${p_d.dst}`;
        if (this.m_delivery_keys.has(key)) return;
        this.m_delivery_keys.add(key);
        this.m_deliveries.push(p_d);
        this.m_ver++;
    }

    /* ------------------------------------------- event marks ------ */

    private fn_mark(p_o: GraphObs): void {
        const m = p_o.mark as RunEventMark;
        const name = m.name;
        if (name === 'operator') {
            const ctx = this.fn_unitCtx(m.src, null);
            const n = ++ctx.op_n;
            this.fn_node(`${m.src}/~op:${n}`, {
                id: `${m.src}/~op:${n}`, kind: 'operator', unit: m.src,
                role: '', tmpl: null, t_open: m.t_ms, t_close: m.t_ms,
                state: 'done', observed: true, seen_by: [m.src],
                label: m.summary,
            });
            return;
        }
        if (name.indexOf('takeover') >= 0 || name === 'sys.alloc.takeover') {
            const n = this.fn_allocSeq(m);
            const id = `~takeover/${n}`;
            const node = this.fn_node(id, {
                id, kind: 'takeover', unit: '', role: '', tmpl: null,
                t_open: m.t_ms, t_close: m.t_ms,
                state: 'done', observed: true, seen_by: [],
                label: name,
            });
            this.fn_seen(node, m.src);
            return;
        }
        // every addressed/broadcast envelope is a delivery the collab
        // view can draw — record it even when nothing releases it
        this.fn_delivery({
            t_ms: m.t_ms, src: m.src,
            dst: m.tgt !== '' ? m.tgt : '@fleet',
            event: name,
            env: m.id !== '' ? m.id : undefined,
            via: 'addressed',
        });
        if (name.indexOf('sys.alloc.') === 0) {
            this.fn_alloc(m, name);
            return;
        }
        // an event envelope — one node per envelope, relayed copies fold in
        const ctx = this.fn_unitCtx(m.src, null);
        let id: string;
        if (m.id !== '') {
            id = `env/${m.id}`;
        } else {
            const key = `${m.src}|${name}|${m.t_ms}`;
            const prev = this.m_emit_key.get(key);
            id = prev ?? `emit/${m.src}/${name}/${m.t_ms}`;
            if (prev === undefined) this.m_emit_key.set(key, id);
        }
        // one node per envelope: an id-carrying observation (the GCS
        // journal's EVENT_IN, a 1090 relay) folds onto the id-less node
        // the sender's own EMIT already minted — same unit + event, the
        // latest at-or-before this observation — instead of minting a
        // second node for the same envelope
        if (m.id !== '' && this.m_env.has(m.id) !== true) {
            const fold = this.fn_emitFold(m.src, name, m.t_ms);
            if (fold !== null) {
                fold.env = m.id;
                if (fold.tmpl === null) {
                    fold.tmpl = this.fn_emitTmpl(ctx, name);
                    this.m_ver++;
                }
                this.fn_seen(fold, m.src);
                if (m.relayed === true) {
                    fold.relayed = (fold.relayed ?? 0) + 1;
                    this.m_ver++;
                }
                this.m_env.set(m.id, fold.id);
                this.m_ver++;
                return;
            }
        }
        const node = this.fn_node(id, {
            id, kind: 'emit', unit: m.src, role: ctx.role, tmpl: null,
            t_open: m.t_ms, t_close: m.t_ms,
            state: 'done', observed: true, seen_by: [],
            event: name, env: m.id !== '' ? m.id : undefined,
        });
        if (node.observed === false) {
            // a grey placeholder upgrades in place: the emit's journal
            // arrived after a consumer already proved the envelope
            node.observed = true;
            node.unit = m.src;
            node.role = ctx.role;
            node.event = name;
            node.t_open = m.t_ms;
            node.t_close = m.t_ms;
            node.candidates = undefined;
            node.tmpl = this.fn_emitTmpl(ctx, name);
            this.m_ver++;
        } else if (node.tmpl === null) {
            node.tmpl = this.fn_emitTmpl(ctx, name);
            this.m_ver++;
        }
        this.fn_seen(node, m.src);
        if (m.relayed === true) {
            node.relayed = (node.relayed ?? 0) + 1;
            this.m_ver++;
        }
        if (m.id !== '' && this.m_env.has(m.id) !== true) {
            this.m_env.set(m.id, id);
            this.m_ver++;
        }
        let arr = this.m_by_event.get(name);
        if (arr === undefined) { arr = []; this.m_by_event.set(name, arr); }
        if (arr.indexOf(id) < 0) arr.push(id);
    }

    /**
     * The id-less observed emit node an id-carrying observation of the
     * same (unit, event) folds onto: the latest one at-or-before the
     * observation's instant (a receipt can only follow its emission).
     * Null when the sender's own emission was never observed id-less.
     */
    private fn_emitFold(p_unit: string, p_event: string,
        p_t_ms: number): RunGraphNode | null {
        let best: RunGraphNode | null = null;
        for (const id of this.m_by_event.get(p_event) ?? []) {
            const n = this.m_nodes.get(id);
            if (n === undefined || n.observed !== true) continue;
            if (n.kind !== 'emit' || n.unit !== p_unit) continue;
            if (n.env !== undefined || n.t_open > p_t_ms) continue;
            if (best === null || n.t_open >= best.t_open) best = n;
        }
        return best;
    }

    /** a counter shared by alloc/takeover nodes (deterministic, append-only). */
    private fn_allocSeq(p_m: RunEventMark): string {
        let aid = '';
        try {
            const p = JSON.parse(p_m.summary) as { aid?: string };
            if (typeof p.aid === 'string') aid = p.aid;
        } catch { aid = ''; }
        if (aid !== '') return aid;
        return `${p_m.src}/${p_m.t_ms}`;
    }

    private fn_alloc(p_m: RunEventMark, p_name: string): void {
        const aid = this.fn_allocSeq(p_m);
        const id = `~alloc/${aid}`;
        const node = this.fn_node(id, {
            id, kind: 'alloc', unit: '', role: '', tmpl: null,
            t_open: p_m.t_ms, t_close: null,
            state: 'active', observed: true, seen_by: [],
            label: aid,
        });
        this.fn_seen(node, p_m.src);
        node.label = p_name;
        if (p_name === 'sys.alloc.assign' && node.state === 'active') {
            node.state = 'done';
            node.t_close = p_m.t_ms;
        }
    }

    /* ------------------------------------------- replay extras ---- */

    /** OPERATOR journal lines — a replay-only observation kind. */
    private fn_replayObs(p_o: GraphObs): void {
        const a = p_o.replay as { text: string };
        const ctx = this.fn_unitCtx(p_o.unit, null);
        const n = ++ctx.op_n;
        const takeover = /takeover|took over/.test(a.text);
        const id = takeover
            ? `${p_o.unit}/~takeover:${n}`
            : `${p_o.unit}/~op:${n}`;
        this.fn_node(id, {
            id, kind: takeover ? 'takeover' : 'operator', unit: p_o.unit,
            role: '', tmpl: null, t_open: p_o.t_ms, t_close: p_o.t_ms,
            state: 'done', observed: true, seen_by: [p_o.unit],
            label: a.text,
        });
    }

    /** per unit: which fact (event + emitter) each WM_NEW/WM_UPDATE
     *  fused — the journal's FACT_NEW names it, its short id prefixes
     *  the target tid (a target's tid is its founding envelope id). */
    private fn_wmFusions(p_model: ReplayModel): void {
        const facts = new Map<string, Map<string, { event: string; src: string }>>();
        for (const e of p_model.stream) {
            const text = e.line.text;
            const fm = RE_FACT_NEW.exec(text);
            if (fm !== null) {
                let f = facts.get(e.unit);
                if (f === undefined) { f = new Map(); facts.set(e.unit, f); }
                f.set(fm[3], { event: fm[1], src: fm[2] });
                continue;
            }
            const wm = RE_WM_FUSE.exec(text);
            if (wm === null) continue;
            const f = facts.get(e.unit);
            let fact: { event: string; src: string } | undefined;
            if (f !== undefined) {
                for (const [sid, v] of f) {
                    if (wm[2].indexOf(sid) === 0) fact = v;
                }
            }
            let arr = this.m_wm_fused.get(e.unit);
            if (arr === undefined) { arr = []; this.m_wm_fused.set(e.unit, arr); }
            arr.push({
                t_ms: e.t_ms, tid: wm[2], upd: wm[1] === 'WM_UPDATE',
                event: fact?.event ?? '', src: fact?.src ?? '',
            });
        }
    }

    /**
     * The live twin of fn_wmFusions: a unit's 1087 'seen' log carries
     * its own sys.target_new/update latches (src 'self') whose payload
     * tid is the founding envelope id — the remote fact the world model
     * fused. Timed at the unit's latch of that fact when the log has
     * it (fleet clock), else the row's own fleet stamp / the status.
     */
    private fn_liveFusions(p_unit: string,
        p_seen: readonly { n?: string; src?: string; t?: number;
            eid?: string; p?: unknown }[], p_status_ms: number): void {
        for (const se of p_seen) {
            const upd = se.n === 'sys.target_update';
            if (se.n !== 'sys.target_new' && upd === false) continue;
            if (se.src !== undefined && se.src !== '' && se.src !== 'self' &&
                se.src !== p_unit) continue;
            const pl = (se.p !== null && typeof se.p === 'object')
                ? se.p as { tid?: unknown } : null;
            const tid = typeof pl?.tid === 'string' ? pl.tid : '';
            if (tid === '') continue;
            const key = `${p_unit}|${se.n}|${tid}|${se.t ?? ''}`;
            if (this.m_wm_live.has(key)) continue;
            this.m_wm_live.add(key);
            const fact = p_seen.find((x) => x.eid === tid);
            const t_ms = (typeof fact?.t === 'number' && fact.t > 0) ? fact.t
                : ((typeof se.t === 'number' && se.t > 0) ? se.t : p_status_ms);
            let arr = this.m_wm_fused.get(p_unit);
            if (arr === undefined) { arr = []; this.m_wm_fused.set(p_unit, arr); }
            arr.push({ t_ms, tid, upd, event: fact?.n ?? '',
                src: fact?.src ?? '' });
            arr.sort((a, b) => a.t_ms - b.t_ms);
        }
    }

    /**
     * A local sys.target_new/update cause ('src=self') names no
     * envelope: map it to the fact the unit's world model fused just
     * before — the latest matching WM_NEW/WM_UPDATE — so the fired
     * edge starts at the remote emitter (sdr1's sdr.signal) rather
     * than a 'self' stub. null when no fusion is known.
     */
    private fn_wmCause(p_ctx: GraphUnitCtx, p_event: string,
        p_src: string, p_t_ms: number): PendingCause | null {
        const upd = p_event === 'sys.target_update';
        if (p_event !== 'sys.target_new' && upd === false) return null;
        if (p_src !== '' && p_src !== 'self' && p_src !== p_ctx.unit) return null;
        let best: WmFusion | null = null;
        for (const w of this.m_wm_fused.get(p_ctx.unit) ?? []) {
            if (w.t_ms > p_t_ms) break;
            if (w.upd === upd && w.tid !== '') best = w;
        }
        if (best === null) return null;
        return { event: best.event, env: best.tid, src: best.src,
            t_ms: best.t_ms, preempt: false };
    }

    /** world-model target lifecycles (the replay model carries the
     *  per-statement timeline a live store never sees). */
    private fn_wmTargets(p_model: ReplayModel): void {
        for (const t of p_model.targets.values()) {
            let t0: number | null = null;
            let t1 = 0;
            for (const s of t.states) {
                if (t0 === null || s.t_ms < t0) t0 = s.t_ms;
                if (s.t_ms > t1) t1 = s.t_ms;
            }
            for (const p of t.positions) {
                if (t0 === null || p.t_ms < t0) t0 = p.t_ms;
                if (p.t_ms > t1) t1 = p.t_ms;
            }
            if (t0 === null) continue;
            const last = t.states[t.states.length - 1];
            const terminal = last !== undefined &&
                (last.st === 'served' || last.st === 'dismissed');
            const id = `~wm/${t.tid}`;
            const node = this.fn_node(id, {
                id, kind: 'wm', unit: '', role: '', tmpl: null,
                t_open: t0, t_close: terminal ? t1 : null,
                state: terminal ? 'done' : 'active',
                observed: true, seen_by: [],
                label: `${t.tid}${t.cls !== '' ? ` ${t.cls}` : ''}`,
                outcome: last?.st,
            });
            for (const s of t.states) if (s.by !== '') this.fn_seen(node, s.by);
            if (this.m_t0 === null || t0 < this.m_t0) this.m_t0 = t0;
            if (t1 > this.m_t1) this.m_t1 = t1;
        }
    }

    /* ------------------------------------------- history entries -- */

    private fn_entry(p_o: GraphObs): void {
        const e = p_o.entry as RunHistoryEntry;
        const ctx = this.fn_unitCtx(p_o.unit, null);
        switch (e.kind) {
            case 'mission':
                this.fn_mission(ctx, e);
                break;
            case 'step':
                if (typeof e.seq === 'number') ctx.cur_seq = e.seq;
                break;
            case 'gate':
                this.fn_gate(ctx, e);
                break;
            case 'sensor':
                this.fn_sensor(ctx, e);
                break;
            case 'sep':
                this.fn_sep(ctx, e);
                break;
            case 'approval':
                this.fn_approval(ctx, e);
                break;
            case 'fault':
                this.fn_fault(ctx, e);
                break;
            case 'event':
                this.fn_histEvent(ctx, e);
                break;
            default:
                break;   // state/step/pause carry no node of their own
        }
    }

    /* ---- activations + mission switches --------------------------- */

    private fn_actOpen(p_ctx: GraphUnitCtx, p_mission: string,
        p_t_ms: number): RunGraphNode {
        const open = p_ctx.open_act.get(p_mission);
        if (open !== undefined) {
            const n = this.m_nodes.get(open) as RunGraphNode;
            return n;
        }
        const k = (p_ctx.act_n.get(p_mission) ?? 0) + 1;
        p_ctx.act_n.set(p_mission, k);
        const id = `${p_ctx.unit}/${p_mission}#${k}`;
        const node = this.fn_node(id, {
            id, kind: 'mission', unit: p_ctx.unit, role: p_ctx.role,
            tmpl: this.fn_missionTmpl(p_ctx, p_mission),
            t_open: p_t_ms, t_close: null,
            state: 'active', observed: true, seen_by: [p_ctx.unit],
            act: k, mission: p_mission, label: p_mission,
        });
        p_ctx.open_act.set(p_mission, id);
        return node;
    }

    private fn_actClose(p_ctx: GraphUnitCtx, p_id: string,
        p_state: RunNodeState, p_t_ms: number): void {
        const n = this.m_nodes.get(p_id);
        if (n === undefined || n.state !== 'active') return;
        n.state = p_state;
        n.t_close = p_t_ms;
        if (n.mission !== undefined) p_ctx.open_act.delete(n.mission);
        // open steps die with their activation
        for (const [key, sid] of p_ctx.open_step) {
            if (key.indexOf(`${p_id}|`) !== 0) continue;
            const s = this.m_nodes.get(sid);
            if (s !== undefined && s.state === 'active') {
                s.state = p_state === 'done' ? 'preempted' : p_state;
                s.t_close = p_t_ms;
            }
            p_ctx.open_step.delete(key);
        }
    }

    private fn_mission(p_ctx: GraphUnitCtx, p_e: RunHistoryEntry): void {
        const mid = typeof p_e.mission === 'string' ? p_e.mission : null;
        if (mid === p_ctx.cur_mission) return;
        const prev_id = p_ctx.cur_act;
        const pending = p_ctx.pending;
        p_ctx.pending = [];

        if (mid === null) {
            if (prev_id !== null) {
                this.fn_actClose(p_ctx, prev_id, 'done', p_e.t_ms);
            }
            p_ctx.cur_act = null;
            p_ctx.cur_mission = null;
            p_ctx.cur_seq = null;
            return;
        }

        const node = this.fn_actOpen(p_ctx, mid, p_e.t_ms);
        const switched = prev_id !== null && prev_id !== node.id;
        const cause = this.fn_switchCause(p_ctx, node, pending, p_e.t_ms);
        p_ctx.cur_act = node.id;
        p_ctx.cur_mission = mid;
        p_ctx.cur_seq = null;

        if (switched === false) return;

        // mission -> mission on the same unit: the switch edge + its cause
        const preempted = pending.some((p) => p.preempt);
        this.fn_actClose(p_ctx, prev_id as string,
            preempted ? 'preempted' : 'done', p_e.t_ms);
        const edge: RunGraphEdge = {
            kind: 'switch', from: prev_id as string, to: node.id,
            t_ms: p_e.t_ms, seen_by: [], cause: cause.cause,
        };
        if (cause.event !== '') edge.event = cause.event;
        if (cause.env !== '') edge.env = cause.env;
        this.fn_edge(edge, p_ctx.unit);
    }

    /**
     * The cause of a mission activation: an explicit trigger/preempt
     * journal entry when one rides ahead of the switch, else the latest
     * observed emit of the mission's static trigger event, else — when
     * a cause was expected — a grey placeholder.
     */
    private fn_switchCause(p_ctx: GraphUnitCtx, p_to: RunGraphNode,
        p_pending: PendingCause[], p_t_ms: number):
        { cause: string; event: string; env: string } {
        const pending = p_pending[p_pending.length - 1];
        if (pending !== undefined) {
            const wm = pending.env === ''
                ? this.fn_wmCause(p_ctx, pending.event, pending.src, p_t_ms)
                : null;
            const fact = wm !== null ? this.fn_emitFor(p_ctx, wm, p_t_ms) : null;
            if (wm !== null && fact !== null) {
                this.fn_fired(fact, p_to.id, pending.event, wm.env,
                    p_t_ms, p_ctx.unit);
                return { cause: fact, event: pending.event, env: wm.env };
            }
            const to = this.fn_emitFor(p_ctx, pending, p_t_ms);
            if (to !== null) {
                this.fn_fired(to, p_to.id, pending.event, pending.env,
                    p_t_ms, p_ctx.unit);
                return { cause: to, event: pending.event, env: pending.env };
            }
            const grey = this.fn_greyEmitter(p_ctx.unit, pending.event,
                pending.env, p_t_ms);
            this.fn_fired(grey, p_to.id, pending.event, pending.env,
                p_t_ms, p_ctx.unit);
            return { cause: grey, event: pending.event, env: pending.env };
        }
        // no journal-side cause — a statically event-triggered mission
        // still resolves against the observed envelopes
        // a generated instance ('orbit_found|0') answers to its
        // template's trigger
        const mis = p_to.mission ?? '';
        const base = mis.replace(/\|\d+$/, '');
        let trig = this.m_op.triggers.get(`${p_ctx.role}/${mis}`) ??
            this.m_op.triggers.get(`${p_ctx.role}/${base}`);
        // no plan in hand (live view without the op loaded): a template
        // instance is target-driven - bind the world model's fusion
        if (trig === undefined && base !== mis &&
            this.fn_wmCause(p_ctx, 'sys.target_new', '', p_t_ms) !== null) {
            trig = 'sys.target_new';
        }
        if (trig !== undefined) {
            const wm = this.fn_wmCause(p_ctx, trig, '', p_t_ms);
            const fact = wm !== null ? this.fn_emitFor(p_ctx, wm, p_t_ms) : null;
            if (wm !== null && fact !== null) {
                this.fn_fired(fact, p_to.id, trig, wm.env, p_t_ms, p_ctx.unit);
                return { cause: fact, event: trig, env: wm.env };
            }
            const to = this.fn_emitByName(trig, p_t_ms);
            if (to !== null) {
                const env = this.m_nodes.get(to)?.env ?? '';
                this.fn_fired(to, p_to.id, trig, env, p_t_ms, p_ctx.unit);
                return { cause: to, event: trig, env };
            }
            if (this.m_op.nodes.size > 0) {
                const grey = this.fn_greyEmitter(p_ctx.unit, trig, '', p_t_ms);
                this.fn_fired(grey, p_to.id, trig, '', p_t_ms, p_ctx.unit);
                return { cause: grey, event: trig, env: '' };
            }
            return { cause: '?', event: trig, env: '' };
        }
        return { cause: 'seq', event: '', env: '' };
    }

    /* ---- gates ---------------------------------------------------- */

    private fn_gate(p_ctx: GraphUnitCtx, p_e: RunHistoryEntry): void {
        if (p_e.gate === 'open') {
            this.fn_stepNode(p_ctx, p_e.mission ?? p_ctx.cur_mission,
                p_e.step ?? '', p_e.t_ms);
            return;
        }
        const step = p_e.step ?? '';
        const node = this.fn_stepNode(p_ctx, p_e.mission ?? p_ctx.cur_mission,
            step, p_e.t_ms);
        if (p_e.gate === 'timeout') {
            node.state = 'timeout';
            node.t_close = p_e.t_ms;
            this.fn_stepDrop(p_ctx, node);
            return;
        }
        this.fn_release(p_ctx, node, p_e);
        node.state = 'done';
        node.t_close = p_e.t_ms;
        this.fn_stepDrop(p_ctx, node);
    }

    private fn_stepDrop(p_ctx: GraphUnitCtx, p_node: RunGraphNode): void {
        for (const [key, sid] of p_ctx.open_step) {
            if (sid === p_node.id) { p_ctx.open_step.delete(key); return; }
        }
    }

    /** the 'unit/mission#act/step' node (implicitly opens the activation). */
    private fn_stepNode(p_ctx: GraphUnitCtx, p_mission: string | null,
        p_step: string, p_t_ms: number): RunGraphNode {
        const mid = p_mission ?? p_ctx.cur_mission ?? '?';
        const act = this.fn_actOpen(p_ctx, mid, p_t_ms);
        const key = `${act.id}|${p_step}`;
        const open = p_ctx.open_step.get(key);
        if (open !== undefined) return this.m_nodes.get(open) as RunGraphNode;
        const id = `${act.id}/${p_step}`;
        const node = this.fn_node(id, {
            id, kind: 'step', unit: p_ctx.unit, role: p_ctx.role,
            tmpl: this.fn_stepTmpl(p_ctx, act, p_step),
            t_open: p_t_ms, t_close: null,
            state: 'active', observed: true, seen_by: [p_ctx.unit],
            act: act.act, mission: mid, step: p_step, label: p_step,
        });
        p_ctx.open_step.set(key, id);
        return node;
    }

    /** a release: bind the cause, then close the gate node. */
    private fn_release(p_ctx: GraphUnitCtx, p_node: RunGraphNode,
        p_e: RunHistoryEntry): void {
        const waits = this.fn_gateWaits(p_node);
        const by = (p_e.event !== undefined && p_e.event !== '')
            ? p_e.event : (waits[0]?.event ?? '');
        const kind = fn_causeKind(by);
        if (kind !== null) {
            const cn = this.fn_causeNode(p_ctx, kind, by, p_e.t_ms);
            this.fn_fired(cn.id, p_node.id, by, '', p_e.t_ms, p_ctx.unit);
            return;
        }
        const all_of = waits.filter((w) => w.gate_key === 'all_of');
        const any_of = waits.filter((w) => w.gate_key === 'any_of');
        if (all_of.length > 0) {
            this.fn_releaseAllOf(p_ctx, p_node, p_e, all_of, by);
            return;
        }
        if (any_of.length > 0) {
            this.fn_releaseAnyOf(p_ctx, p_node, p_e, any_of, by);
            return;
        }
        // single-term (or uninstrumented) release
        const to = this.fn_emitFor(p_ctx, {
            event: by, env: p_e.cause_id ?? '', src: p_e.cause_src ?? '',
            t_ms: p_e.t_ms, preempt: false,
        }, p_e.t_ms);
        if (to !== null) {
            this.fn_fired(to, p_node.id, by, p_e.cause_id ?? '',
                p_e.t_ms, p_ctx.unit, { released: true });
            return;
        }
        const grey = this.fn_greyEmitter(p_ctx.unit, by, p_e.cause_id ?? '',
            p_e.t_ms);
        this.fn_fired(grey, p_node.id, by, p_e.cause_id ?? '',
            p_e.t_ms, p_ctx.unit, { released: true });
    }

    /** all_of: one fired edge per term; the releasing term is marked. */
    private fn_releaseAllOf(p_ctx: GraphUnitCtx, p_node: RunGraphNode,
        p_e: RunHistoryEntry, p_terms: OpConsumerRef[], p_by: string): void {
        const cause_env = p_e.cause_id ?? '';
        const cause_src = p_e.cause_src ?? '';
        const terms = [...p_terms].sort(
            (a, b) => (a.term_index ?? 0) - (b.term_index ?? 0));
        for (const term of terms) {
            // the term whose event the journal names is the releasing one
            const is_cause = term.event === p_by;
            const from = this.fn_termEmit(p_ctx, term, is_cause ? {
                event: p_by, env: cause_env, src: cause_src,
                t_ms: p_e.t_ms, preempt: false,
            } : null, p_e.t_ms);
            const opts: { term?: number; released?: boolean } = {
                term: term.term_index,
            };
            if (is_cause) opts.released = true;
            if (from !== null) {
                this.fn_fired(from, p_node.id, term.event,
                    is_cause ? cause_env : (this.m_nodes.get(from)?.env ?? ''),
                    p_e.t_ms, p_ctx.unit, opts);
            } else {
                const grey = this.fn_greyEmitter(p_ctx.unit, term.event,
                    is_cause ? cause_env : '', p_e.t_ms);
                this.fn_fired(grey, p_node.id, term.event,
                    is_cause ? cause_env : '', p_e.t_ms, p_ctx.unit, opts);
            }
        }
    }

    /** any_of: the first arrival is the cause; later in-window arrivals
     *  of any waited event are flagged late. */
    private fn_releaseAnyOf(p_ctx: GraphUnitCtx, p_node: RunGraphNode,
        p_e: RunHistoryEntry, p_terms: OpConsumerRef[], p_by: string): void {
        const cause = this.fn_emitFor(p_ctx, {
            event: p_by, env: p_e.cause_id ?? '', src: p_e.cause_src ?? '',
            t_ms: p_e.t_ms, preempt: false,
        }, p_e.t_ms);
        const cause_id = cause ?? this.fn_greyEmitter(p_ctx.unit, p_by,
            p_e.cause_id ?? '', p_e.t_ms);
        this.fn_fired(cause_id, p_node.id, p_by, p_e.cause_id ?? '',
            p_e.t_ms, p_ctx.unit, { released: true });
        const events = new Set(p_terms.map((t) => t.event));
        for (const ev of events) {
            for (const id of this.m_by_event.get(ev) ?? []) {
                if (id === cause_id) continue;
                const n = this.m_nodes.get(id);
                if (n === undefined || n.observed === false) continue;
                if (n.t_open <= (cause !== null
                    ? (this.m_nodes.get(cause)?.t_open ?? p_e.t_ms)
                    : p_e.t_ms)) continue;
                if (n.t_open > p_e.t_ms) continue;
                this.fn_fired(id, p_node.id, ev, n.env ?? '',
                    p_e.t_ms, p_ctx.unit, { late: true });
            }
        }
    }

    /** the waited terms of a gate/branch node (null-safe). */
    private fn_gateWaits(p_node: RunGraphNode): OpConsumerRef[] {
        if (p_node.tmpl === null) return [];
        const op = this.m_op.nodes.get(p_node.tmpl);
        return op?.waits ?? [];
    }

    /* ---- emit lookup ---------------------------------------------- */

    /** resolve a named/envelope cause to an observed emit node. */
    private fn_emitFor(p_ctx: GraphUnitCtx, p_c: PendingCause,
        p_t_ms: number): string | null {
        if (p_c.env !== '') {
            const id = this.m_env.get(p_c.env);
            if (id !== undefined) return id;
        }
        let best: string | null = null;
        for (const id of this.m_by_event.get(p_c.event) ?? []) {
            const n = this.m_nodes.get(id);
            if (n === undefined || n.observed === false) continue;
            if (n.t_open > p_t_ms) continue;
            if (p_c.src !== '' && n.unit !== p_c.src) {
                // a src-qualified cause only binds its own emitter
                continue;
            }
            if (best === null ||
                n.t_open >= (this.m_nodes.get(best)?.t_open ?? 0)) {
                best = id;
            }
        }
        return best;
    }

    private fn_emitByName(p_event: string, p_t_ms: number): string | null {
        let best: string | null = null;
        for (const id of this.m_by_event.get(p_event) ?? []) {
            const n = this.m_nodes.get(id);
            if (n === undefined || n.observed === false) continue;
            if (n.t_open > p_t_ms) continue;
            if (best === null ||
                n.t_open >= (this.m_nodes.get(best)?.t_open ?? 0)) {
                best = id;
            }
        }
        return best;
    }

    /** an all_of term's firing: the release's own cause when it names
     *  this term, else the latest in-window emit of the term's event. */
    private fn_termEmit(p_ctx: GraphUnitCtx, p_term: OpConsumerRef,
        p_cause: PendingCause | null, p_t_ms: number): string | null {
        if (p_cause !== null) {
            const id = this.fn_emitFor(p_ctx, p_cause, p_t_ms);
            if (id !== null) return id;
        }
        let best: string | null = null;
        for (const id of this.m_by_event.get(p_term.event) ?? []) {
            const n = this.m_nodes.get(id);
            if (n === undefined || n.observed === false) continue;
            if (n.t_open > p_t_ms) continue;
            if (typeof p_term.from === 'string' && p_term.from !== '' &&
                n.role !== p_term.from) continue;
            if (best === null ||
                n.t_open >= (this.m_nodes.get(best)?.t_open ?? 0)) {
                best = id;
            }
        }
        return best;
    }

    /** the GREY producer a release binds when no emit was observed. */
    private fn_greyEmitter(p_unit: string, p_event: string, p_env: string,
        p_t_ms: number): string {
        const candidates = this.m_op.producers.get(p_event) ?? ['?'];
        let id: string;
        if (p_env !== '') {
            id = `env/${p_env}`;
        } else if (p_event !== '') {
            id = `?emit/${p_event}/${p_t_ms}`;
        } else {
            id = `?emit/?/${p_t_ms}`;
        }
        const node = this.fn_node(id, {
            id, kind: p_env !== '' ? 'emit' : '?', unit: '?',
            role: '', tmpl: null, t_open: p_t_ms, t_close: p_t_ms,
            state: 'done', observed: false, seen_by: [],
            event: p_event !== '' ? p_event : undefined,
            env: p_env !== '' ? p_env : undefined,
            candidates: [...candidates],
        });
        this.fn_seen(node, p_unit);
        if (p_env !== '') this.m_env.set(p_env, id);
        if (p_event !== '') {
            let arr = this.m_by_event.get(p_event);
            if (arr === undefined) { arr = []; this.m_by_event.set(p_event, arr); }
            if (arr.indexOf(id) < 0) arr.push(id);
        }
        return id;
    }

    /** cond/fact/time_at cause node — shared by identity of the token. */
    private fn_causeNode(p_ctx: GraphUnitCtx,
        p_kind: 'cond' | 'fact' | 'time_at', p_token: string,
        p_t_ms: number): RunGraphNode {
        const id = `${p_ctx.unit}/~cause:${p_kind}:${p_token !== '' ? p_token : p_kind}`;
        const node = this.fn_node(id, {
            id, kind: 'cause', unit: p_ctx.unit, role: p_ctx.role,
            tmpl: null, t_open: p_t_ms, t_close: p_t_ms,
            state: 'done', observed: true, seen_by: [],
            cause_kind: p_kind, label: p_token,
        });
        this.fn_seen(node, p_ctx.unit);
        return node;
    }

    private fn_fired(p_from: string, p_to: string, p_event: string,
        p_env: string, p_t_ms: number, p_seen: string,
        p_opts?: { term?: number; released?: boolean; late?: boolean }): void {
        const e: RunGraphEdge = {
            kind: 'fired', from: p_from, to: p_to, t_ms: p_t_ms, seen_by: [],
        };
        if (p_event !== '') e.event = p_event;
        if (p_env !== '') e.env = p_env;
        if (p_opts?.term !== undefined) e.term = p_opts.term;
        if (p_opts?.released === true) e.released = true;
        if (p_opts?.late === true) e.late = true;
        this.fn_edge(e, p_seen);
        // the fired edge also proves the emit: record the consumer's
        // sighting on the producer node
        const n = this.m_nodes.get(p_from);
        if (n !== undefined) this.fn_seen(n, p_seen);
    }

    /* ---- sensor lane ---------------------------------------------- */

    private fn_sensor(p_ctx: GraphUnitCtx, p_e: RunHistoryEntry): void {
        const slots = (p_e.sensors ?? []).map((sl) => sl.m);
        const now = new Set(slots);
        // closed slots
        for (const m of [...p_ctx.sensors]) {
            if (now.has(m)) continue;
            p_ctx.sensors.delete(m);
            const id = p_ctx.open_act.get(m);
            if (id !== undefined) this.fn_actClose(p_ctx, id, 'done', p_e.t_ms);
        }
        // opened slots — an activation with its journal-side cause
        for (const m of slots) {
            if (p_ctx.sensors.has(m)) continue;
            p_ctx.sensors.add(m);
            const node = this.fn_actOpen(p_ctx, m, p_e.t_ms);
            const cause_env = p_e.cause_id ?? '';
            const cause_src = p_e.cause_src ?? '';
            const bm = RE_SENSOR_BY.exec(p_e.text);
            const cause_ev = bm !== null ? bm[1] : '';
            if (cause_env !== '' || cause_ev !== '') {
                const to = this.fn_emitFor(p_ctx, {
                    event: cause_ev, env: cause_env, src: cause_src,
                    t_ms: p_e.t_ms, preempt: false,
                }, p_e.t_ms);
                const from = to ?? this.fn_greyEmitter(p_ctx.unit, cause_ev,
                    cause_env, p_e.t_ms);
                this.fn_fired(from, node.id, cause_ev, cause_env,
                    p_e.t_ms, p_ctx.unit);
            }
        }
        // a gate/branch release riding the sensor lane — the journal's
        // 'S: <mission> ...' prefix names the slot it belongs to
        const sm = RE_SENSOR_GATE.exec(p_e.text);
        if (sm !== null) {
            const step = sm[1] ?? sm[3] ?? '';
            const cause = sm[2] ?? sm[4] ?? '';
            const mid = /^sensor\s+(\S+)/.exec(p_e.text)?.[1] ??
                slots[0] ?? null;
            const node = this.fn_stepNode(p_ctx, mid, step, p_e.t_ms);
            this.fn_release(p_ctx, node, {
                ...p_e, event: cause, step,
            });
            node.state = 'done';
            node.t_close = p_e.t_ms;
            this.fn_stepDrop(p_ctx, node);
        }
    }

    /* ---- sep / fault / approval ------------------------------------ */

    private fn_sep(p_ctx: GraphUnitCtx, p_e: RunHistoryEntry): void {
        RE_SEP_HIT.lastIndex = 0;
        const hits = new Set<string>();
        let hm = RE_SEP_HIT.exec(p_e.text);
        while (hm !== null) {
            hits.add(hm[1]);
            hm = RE_SEP_HIT.exec(p_e.text);
        }
        for (const party of [...p_ctx.sep_open.keys()]) {
            if (hits.has(party)) continue;
            const id = p_ctx.sep_open.get(party) as string;
            const n = this.m_nodes.get(id);
            if (n !== undefined && n.state === 'active') {
                n.state = 'done';
                n.t_close = p_e.t_ms;
            }
            p_ctx.sep_open.delete(party);
        }
        for (const party of hits) {
            if (p_ctx.sep_open.has(party)) continue;
            const k = (p_ctx.sep_n.get(party) ?? 0) + 1;
            p_ctx.sep_n.set(party, k);
            const id = `${p_ctx.unit}/~sep:${party}${k > 1 ? `#${k}` : ''}`;
            this.fn_node(id, {
                id, kind: 'sep', unit: p_ctx.unit, role: p_ctx.role,
                tmpl: null, t_open: p_e.t_ms, t_close: null,
                state: 'active', observed: true, seen_by: [p_ctx.unit],
                label: party,
            });
            p_ctx.sep_open.set(party, id);
        }
    }

    private fn_fault(p_ctx: GraphUnitCtx, p_e: RunHistoryEntry): void {
        if (p_e.state === 'FAULT') {
            if (p_ctx.cur_act !== null) {
                this.fn_actClose(p_ctx, p_ctx.cur_act, 'faulted', p_e.t_ms);
            }
        }
        // an undelivered envelope is also proof of an unobserved
        // consumer — the emit's edge lands on a grey placeholder
        if (RE_UNDELIVERED.test(p_e.text)) {
            const party = RE_UNDELIVERED.exec(p_e.text)?.[1] ?? '?';
            this.fn_undelivered(p_ctx, party, p_e.t_ms);
        }
        const n = ++p_ctx.fault_n;
        const id = `${p_ctx.unit}/~fault:${n}`;
        this.fn_node(id, {
            id, kind: 'fault', unit: p_ctx.unit, role: p_ctx.role,
            tmpl: null, t_open: p_e.t_ms, t_close: p_e.t_ms,
            state: 'faulted', observed: true, seen_by: [p_ctx.unit],
            label: p_e.text,
        });
    }

    private fn_approval(p_ctx: GraphUnitCtx, p_e: RunHistoryEntry): void {
        const ev = p_e.event ?? '';
        if (ev === 'ok' || ev === 'denied' || ev === 'timeout') {
            const id = p_ctx.appr_open.pop();
            if (id !== undefined) {
                const n = this.m_nodes.get(id);
                if (n !== undefined && n.state === 'active') {
                    n.state = ev === 'timeout' ? 'timeout' : 'done';
                    n.t_close = p_e.t_ms;
                    n.outcome = ev;
                }
            }
            return;
        }
        const n = ++p_ctx.appr_n;
        const id = `${p_ctx.unit}/~appr:${n}`;
        this.fn_node(id, {
            id, kind: 'approval', unit: p_ctx.unit, role: p_ctx.role,
            tmpl: null, t_open: p_e.t_ms, t_close: null,
            state: 'active', observed: true, seen_by: [p_ctx.unit],
            label: p_e.text, mission: p_e.mission,
        });
        p_ctx.appr_open.push(id);
    }

    /* ---- event entries (the unit's own journal sightings) ---------- */

    private fn_histEvent(p_ctx: GraphUnitCtx, p_e: RunHistoryEntry): void {
        const text = p_e.text;
        const tm = RE_TRIGGER_TEXT.exec(text);
        if (tm !== null) {
            p_ctx.pending.push({
                event: tm[1], env: p_e.cause_id ?? '',
                src: p_e.cause_src ?? '', t_ms: p_e.t_ms, preempt: false,
            });
            this.fn_sighting(p_ctx, p_e);
            return;
        }
        if (RE_PREEMPT_TEXT.test(text)) {
            const ev = RE_PREEMPT_EV.exec(text)?.[1] ?? '';
            p_ctx.pending.push({
                event: ev, env: p_e.cause_id ?? '',
                src: p_e.cause_src ?? '', t_ms: p_e.t_ms, preempt: true,
            });
            this.fn_sighting(p_ctx, p_e);
            return;
        }
        this.fn_sighting(p_ctx, p_e);
    }

    /** an emit/relayed/inbound envelope sighting — seen_by bookkeeping. */
    private fn_sighting(p_ctx: GraphUnitCtx, p_e: RunHistoryEntry): void {
        const name = p_e.event ?? RE_EMIT_TEXT.exec(p_e.text)?.[1] ??
            (/^(\S+)/.exec(p_e.text)?.[1] ?? '');
        if (p_e.cause_id !== undefined && p_e.cause_id !== '') {
            const id = this.m_env.get(p_e.cause_id);
            if (id !== undefined) {
                const n = this.m_nodes.get(id) as RunGraphNode;
                this.fn_seen(n, p_ctx.unit);
                if (n.unit !== p_ctx.unit) {
                    this.fn_delivery({
                        t_ms: p_e.t_ms, src: n.unit, dst: p_ctx.unit,
                        event: n.event ?? name, env: p_e.cause_id,
                        via: 'received',
                    });
                }
                return;
            }
        }
        if (name === '') return;
        // the emitter's own 'emit <n>' line is its sighting (same
        // instant); an inbound sighting binds the LATEST same-name emit
        // of its cause src at-or-before the latch — a latch can only
        // follow its emission, and the receiver's journal line is
        // stamped at its own latch instant, not the emit's
        let own: RunGraphNode | null = null;
        let inb: RunGraphNode | null = null;
        for (const id of this.m_by_event.get(name) ?? []) {
            const n = this.m_nodes.get(id);
            if (n === undefined) continue;
            if (n.unit === p_ctx.unit && n.t_open === p_e.t_ms) {
                own = n;
                continue;
            }
            const src_ok =
                (p_e.cause_src !== undefined && n.unit === p_e.cause_src) ||
                (p_e.cause_src === undefined && p_e.cause_id !== undefined &&
                 n.t_open === p_e.t_ms);
            if (src_ok !== true || n.t_open > p_e.t_ms) continue;
            if (inb === null || n.t_open >= inb.t_open) inb = n;
        }
        if (own !== null) {
            this.fn_seen(own, p_ctx.unit);
        } else if (inb !== null) {
            this.fn_seen(inb, p_ctx.unit);
            this.fn_delivery({
                t_ms: p_e.t_ms, src: inb.unit, dst: p_ctx.unit,
                event: inb.event ?? name, env: inb.env,
                via: 'received',
            });
        }
    }

    /** an emit whose delivery failed — the consumer stays grey. */
    private fn_undelivered(p_ctx: GraphUnitCtx, p_party: string,
        p_t_ms: number): void {
        // bind the newest observed emit — its consumers never reported.
        // When the plan knows the failed party's role, prefer the
        // newest emit of an event that role consumes; 'UNDELIVERED'
        // names only the receiver, never the envelope, so a wrong
        // newest-emit would draw a false causal arrow.
        const role = this.fn_unitCtx(p_party, null).role;
        const consumes = (p_ev: string): boolean => {
            if (this.m_op.nodes.size === 0 || role === '') return false;
            for (const cid of this.m_op.consumers.get(p_ev) ?? []) {
                if (this.m_op.nodes.get(cid)?.role === role) return true;
            }
            return false;
        };
        let best: string | null = null;
        let best_consumed: string | null = null;
        for (const n of this.m_nodes.values()) {
            if (n.kind !== 'emit' || n.observed === false) continue;
            if (n.t_open > p_t_ms) continue;
            if (best === null ||
                n.t_open >= (this.m_nodes.get(best)?.t_open ?? 0)) {
                best = n.id;
            }
            if (consumes(n.event ?? '') === true &&
                (best_consumed === null || n.t_open >=
                    (this.m_nodes.get(best_consumed)?.t_open ?? 0))) {
                best_consumed = n.id;
            }
        }
        const emit_id = best_consumed ?? best;
        if (emit_id === null) return;
        const emit = this.m_nodes.get(emit_id) as RunGraphNode;
        const consumers = this.m_op.consumers.get(emit.event ?? '') ?? ['?'];
        const id = `?consume/${p_party}/${p_t_ms}`;
        const grey = this.fn_node(id, {
            id, kind: '?', unit: '?', role: '', tmpl: null,
            t_open: p_t_ms, t_close: p_t_ms,
            state: 'done', observed: false, seen_by: [],
            candidates: [...consumers],
        });
        this.fn_seen(grey, p_ctx.unit);
        this.fn_fired(emit.id, id, emit.event ?? '', emit.env ?? '',
            p_t_ms, p_ctx.unit);
    }

    /* ---- static resolution (tmpl) ----------------------------------- */

    /** mission activation -> 'role/mid' (GEN provenance -> the template). */
    private fn_missionTmpl(p_ctx: GraphUnitCtx, p_mission: string): string | null {
        const role = p_ctx.role;
        if (role === '') return null;
        const direct = `${role}/${p_mission}`;
        const n = this.m_op.nodes.get(direct);
        if (n !== undefined && n.kind === 'mission') return direct;
        const tmpl = p_ctx.gen_inst.get(p_mission) ??
            p_ctx.gen_inst.get(`${p_mission.split(':')[0]}:*`);
        if (tmpl !== undefined) {
            const t = `${role}/${tmpl}`;
            if (this.m_op.nodes.has(t)) return t;
        }
        return null;
    }

    /** a generated step resolves to the template's generator node. */
    private fn_stepTmpl(p_ctx: GraphUnitCtx, p_act: RunGraphNode,
        p_step: string): string | null {
        const role = p_ctx.role;
        if (role === '' || p_act.mission === undefined) return null;
        const direct = `${role}/${p_act.mission}/${p_step}`;
        if (this.m_op.nodes.has(direct)) return direct;
        if (p_step.indexOf('gen:') === 0 && p_act.tmpl !== null) {
            const gen = `${p_act.tmpl}/gen`;
            if (this.m_op.nodes.has(gen)) return gen;
        }
        return null;
    }

    /** an emit -> the OpGraph emit node its (role, event, seq) resolves to. */
    private fn_emitTmpl(p_ctx: GraphUnitCtx, p_event: string): string | null {
        const role = p_ctx.role;
        if (role === '') return null;
        const cands = this.m_op.emits.get(`${role}|${p_event}`) ?? [];
        const cur_mission = p_ctx.cur_mission;
        const cur_seq = p_ctx.cur_seq;
        let fallback: string | null = null;
        for (const n of cands) {
            if (fallback === null) fallback = n.id;
            if (n.mission !== cur_mission || cur_mission === null) continue;
            if (cur_seq !== null && n.seq !== undefined &&
                (cur_seq < n.seq[0] || cur_seq > n.seq[1])) continue;
            return n.id;
        }
        return fallback;
    }
}

/* ------------------------------------------------------------------ *
 *  Functional API                                                     *
 * ------------------------------------------------------------------ */

/** one-shot: a live RunState (or a fn_replayRun projection) -> RunGraph. */
export function fn_runGraph(p_run: RunState, p_op?: OpGraph | null): RunGraph {
    const b = new CRunGraphBuilder(p_op);
    b.fn_noteRun(p_run);
    return b.fn_graph();
}

/** one-shot: a merged ReplayModel -> RunGraph (the journal side). */
export function fn_runGraphReplay(p_model: ReplayModel,
    p_op?: OpGraph | null): RunGraph {
    const b = new CRunGraphBuilder(p_op);
    b.fn_noteModel(p_model);
    return b.fn_graph();
}

/**
 * The append-only cursor view: nodes opened at-or-before `p_t_ms`,
 * spans still open there, edges the cursor has reached.
 */
/**
 * One cross-unit reaction: `dst` latched `src`'s event and acted on it
 * (a 'fired' edge whose emitter and consumer sit on different units).
 * The timeline and the collaboration diagram draw it as a link from
 * the receiver back to the event's source.
 */
export interface RunResponse {
    /** the event's source party / the reacting party. */
    src: string;
    dst: string;
    /** the source event (the emit's name, e.g. 'sdr.signal'). */
    event: string;
    /** the consumer-side trigger it released (e.g. 'sys.target_new'). */
    trigger: string;
    /** emit node / consumer node ids. */
    from: string;
    to: string;
    /** fleet ms: the emit, the receiver's latch, the reaction. */
    t_emit: number;
    t_rx: number;
    t_act: number;
}

/** the graph's cross-unit reactions, in reaction order. */
export function fn_runResponses(p_graph: RunGraph): RunResponse[] {
    const out: RunResponse[] = [];
    for (const e of p_graph.edges) {
        if (e.kind !== 'fired') continue;
        // a late any_of arrival / non-releasing all_of term did not
        // cause the reaction - it stays an inferred (dashed) arrow
        if (e.late === true || (e.term !== undefined && e.released !== true)) {
            continue;
        }
        const f = p_graph.nodes[e.from];
        const t = p_graph.nodes[e.to];
        if (f === undefined || t === undefined) continue;
        if (f.observed === false || t.observed === false) continue;
        const src = f.unit;
        const dst = t.unit;
        if (src === '' || src === '?' || src === 'self' ||
            dst === '' || dst === '?' || dst === src) continue;
        const event = f.event ?? e.event ?? '';
        // the receiver's latch of that envelope — the latest reception
        // between the emit and the reaction; without a recorded latch
        // the bus delivers at the emit (ms), not at the reaction (which
        // may wait on an approval)
        let t_rx = f.t_open;
        let best = -1;
        for (const d of p_graph.deliveries ?? []) {
            if (d.via !== 'received' || d.src !== src || d.dst !== dst) continue;
            if (d.event !== event || d.t_ms < f.t_open || d.t_ms > e.t_ms) continue;
            if (d.t_ms > best) { best = d.t_ms; t_rx = d.t_ms; }
        }
        out.push({
            src, dst, event, trigger: e.event ?? event,
            from: e.from, to: e.to,
            t_emit: f.t_open, t_rx, t_act: e.t_ms,
        });
    }
    out.sort((a, b) => a.t_act - b.t_act);
    return out;
}

export function fn_runGraphAt(p_graph: RunGraph, p_t_ms: number): RunGraph {
    const nodes: Record<string, RunGraphNode> = {};
    for (const [id, n] of Object.entries(p_graph.nodes)) {
        if (n.t_open > p_t_ms) continue;
        const copy = { ...n, seen_by: [...n.seen_by] };
        if (n.t_close === null || n.t_close > p_t_ms) {
            copy.t_close = null;
            copy.state = 'active';
        }
        nodes[id] = copy;
    }
    const edges = p_graph.edges.filter((e) =>
        e.t_ms <= p_t_ms &&
        nodes[e.from] !== undefined && nodes[e.to] !== undefined);
    const divergence = p_graph.divergence.filter(
        (id) => nodes[id] !== undefined);
    return {
        schema: p_graph.schema, gen: p_graph.gen, run: p_graph.run,
        t0: p_graph.t0, t1: p_graph.t1,
        nodes, edges, divergence,
        deliveries: (p_graph.deliveries ?? [])
            .filter((d) => d.t_ms <= p_t_ms),
    };
}

/** a deep copy with seen_by stripped — the LIVE==REPLAY comparison
 *  surface (which observer saw a fact may differ; the facts may not). */
export function fn_runGraphStrip(p_graph: RunGraph): RunGraph {
    const nodes: Record<string, RunGraphNode> = {};
    for (const [id, n] of Object.entries(p_graph.nodes)) {
        nodes[id] = { ...n, seen_by: [] };
    }
    return {
        ...p_graph,
        nodes,
        edges: p_graph.edges.map((e) => ({ ...e, seen_by: [] })),
    };
}

/** canonical-JSON string of the graph — the persisted/compared form. */
export function fn_runGraphJson(p_graph: RunGraph): string {
    return fn_canonicalJson(p_graph);
}
