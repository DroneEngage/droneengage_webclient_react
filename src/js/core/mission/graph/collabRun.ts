/**
 * TASK-CS-05 — collabRun: join the runtime story graph (de.rungraph/1)
 * to the static collaboration graph (de.collab/1) for the run/replay
 * collaboration diagram.
 *
 * fn_collabTimes answers "when did each planned message actually
 * arrive": a fired RunGraph edge binds a CollabMessage when the
 * consumer node's tmpl is the message's op_to, the event name matches,
 * and the emitter node's tmpl is the message's op_from (null op_from =
 * the plan's non-emit producers — op.start, world-model, GCS, v1).
 * A delivery proven only by a GREY '?' emitter keeps the message at
 * null time — the run knows *that* it arrived, not *who* sent it — and
 * the observation lands in `extra` instead. Mission activations with a
 * manual trigger bind the 'start' self-messages; mission->mission
 * 'switch' edges bind the branch-taken arrows. A 'received' sighting
 * no fired edge covers (passive //listen arrivals, trigger-driven
 * reactions) binds the still-unformed planned message on its
 * role->role route — or mints an observed 'o<N>' arrow on the
 * returned `graph` when the plan expresses none.
 *
 * Everything the run saw that the plan cannot express — takeovers,
 * operator actions, allocation rounds, wm lifecycles, approvals,
 * separation/fault marks, unmatched deliveries — lands in `extra`
 * (the run panel lists them; the plan never invented them).
 *
 * fn_collabFromRun builds a CollabGraph-shaped view from the run alone
 * (no OpGraph): actors are the observed units grouped by role, the
 * messages are the fired edges merged with the recorded deliveries
 * (addressed sends + proven receptions) numbered in received order —
 * broadcast envelopes draw to the '@fleet' actor and grey '?' producers
 * draw as the '@unknown' actor.
 *
 * fn_planTimes prices each message against a PredictedTimeline — the
 * run view deltas it against the run's first fleet stamp to badge
 * every fired arrow 'Ns late / early'.
 *
 * Pure module — no DOM, no timers, no sockets.
 */

import {
    COLLAB_ACTOR_OP, COLLAB_ACTOR_OPERATOR, COLLAB_ACTOR_WM,
    COLLAB_ACTOR_UNKNOWN, COLLAB_SCHEMA, COLLAB_GEN,
    type CollabGraph, type CollabActor, type CollabMessage,
} from './collab';
import { fn_runResponses, type RunGraph, type RunGraphNode } from './runGraph';
import type { PredictedTimeline } from './predict';

/* ------------------------------------------------------------------ *
 *  Result shape                                                       *
 * ------------------------------------------------------------------ */

/** one observed run fact the static CollabGraph cannot express. */
export interface CollabRunExtra {
    kind: 'fired' | 'switch' | 'takeover' | 'operator' | 'alloc' |
          'wm' | 'approval' | 'sep' | 'fault';
    t_ms: number;
    /** emitting party; '' for fleet-level / '?' grey producers. */
    unit: string;
    role: string;
    /** fired extras: the event carried. */
    event?: string;
    /** fired extras: the consumer's role (route display). */
    to?: string;
    /** true when the emitter was a grey '?' placeholder. */
    inferred?: boolean;
    /** grey '?' candidates (the plan's possible emitters). */
    candidates?: string[];
    /** run node id the fact hangs on (lane flash / selection). */
    node?: string;
    label: string;
}

export interface CollabRunTimes {
    /** message id -> observed fleet ms (null = not seen / grey only). */
    times: Record<string, number | null>;
    /** role -> observed unit ids (unit chips under role actors). */
    units: Record<string, string[]>;
    /** message id -> the firing unit's party_id (arrow highlight). */
    firedBy: Record<string, string>;
    /** observed facts with no static match (see CollabRunExtra). */
    extra: CollabRunExtra[];
    /** set only when proven receptions needed arrows the plan lacks —
     *  the plan's graph plus the observed 'o<N>' messages/actors. */
    graph?: CollabGraph;
}

/** the observed-only view fn_collabFromRun builds (no plan loaded). */
export interface CollabRunObserved {
    graph: CollabGraph;
    times: Record<string, number>;
    units: Record<string, string[]>;
    /** message id -> the emitting unit's party_id (lane flash). */
    firedBy: Record<string, string>;
    extra: CollabRunExtra[];
}

/* ------------------------------------------------------------------ *
 *  Shared helpers                                                     *
 * ------------------------------------------------------------------ */

/** role -> sorted unit ids over every run node that reports both. */
function fn_unitsByRole(p_run: RunGraph): Record<string, string[]> {
    const out = new Map<string, Set<string>>();
    for (const n of Object.values(p_run.nodes)) {
        if (n.unit === '' || n.unit === '?' || n.role === '') continue;
        let s = out.get(n.role);
        if (s === undefined) { s = new Set(); out.set(n.role, s); }
        s.add(n.unit);
    }
    const res: Record<string, string[]> = {};
    for (const [r, s] of out) res[r] = [...s].sort();
    return res;
}

const EXTRA_KINDS = new Set([
    'takeover', 'operator', 'alloc', 'wm', 'approval', 'sep', 'fault',
]);

/** runtime-only nodes -> extra entries (sorted by time). */
function fn_extraNodes(p_run: RunGraph): CollabRunExtra[] {
    const out: CollabRunExtra[] = [];
    for (const n of Object.values(p_run.nodes)) {
        if (!EXTRA_KINDS.has(n.kind)) continue;
        out.push({
            kind: n.kind as CollabRunExtra['kind'],
            t_ms: n.t_open, unit: n.unit, role: n.role,
            node: n.id,
            label: n.label ?? n.event ?? n.kind,
        });
    }
    out.sort((a, b) => a.t_ms - b.t_ms);
    return out;
}

/* ------------------------------------------------------------------ *
 *  fn_collabTimes — the plan join                                      *
 * ------------------------------------------------------------------ */

export function fn_collabTimes(p_collab: CollabGraph,
    p_run: RunGraph): CollabRunTimes {
    const times: Record<string, number | null> = {};
    const firedBy: Record<string, string> = {};
    for (const m of p_collab.messages) times[m.id] = null;

    const nodes = p_run.nodes;

    /* message lookup — keyed on (consumer op node, event, producer op
     * node); a dock can mint several messages on one key (same emit
     * delivering into two waits of one gate), so each key queues its
     * ids and a fired edge consumes the next unused one. */
    const byKey = new Map<string, CollabMessage[]>();
    for (const m of p_collab.messages) {
        if (m.op_to === null) continue;
        const key = `${m.op_to}|${m.event ?? ''}|${m.op_from ?? ''}`;
        const q = byKey.get(key);
        if (q === undefined) byKey.set(key, [m]); else q.push(m);
    }
    const used = new Set<string>();
    const take = (p_to: string, p_ev: string,
        p_from: string | null): CollabMessage | null => {
        const q = byKey.get(`${p_to}|${p_ev}|${p_from ?? ''}`);
        if (q === undefined) return null;
        for (const m of q) {
            if (used.has(m.id) !== true) { used.add(m.id); return m; }
        }
        return null;
    };

    const extra = fn_extraNodes(p_run);

    for (const e of p_run.edges) {
        const fromN: RunGraphNode | undefined = nodes[e.from];
        const toN: RunGraphNode | undefined = nodes[e.to];
        const ev = e.event ?? '';

        if (e.kind === 'switch') {
            // mission -> mission: the branch-taken arrow (op_to is the
            // target mission node; the 'then'/'else' label the plan
            // minted stays on the message).
            if (toN === undefined || toN.tmpl === null) continue;
            const m = p_collab.messages.find((c) => c.kind === 'branch' &&
                c.op_to === toN.tmpl && c.op_from !== null &&
                used.has(c.id) !== true) ?? null;
            if (m !== null) {
                used.add(m.id);
                times[m.id] = e.t_ms;
                if (toN.unit !== '') firedBy[m.id] = toN.unit;
            }
            continue;
        }

        // 'fired' — an event delivery into a consumer dock.
        if (toN === undefined || toN.tmpl === null) {
            if (toN !== undefined) {
                extra.push({
                    kind: 'fired', t_ms: e.t_ms,
                    unit: fromN?.unit ?? '', role: fromN?.role ?? '',
                    event: ev !== '' ? ev : undefined,
                    to: toN.role, node: e.to,
                    inferred: fromN !== undefined && fromN.observed === false,
                    label: ev !== '' ? ev : 'event',
                });
            }
            continue;
        }

        const grey = fromN === undefined || fromN.observed === false;
        let m: CollabMessage | null = null;
        if (grey === true) {
            // a '?' emitter: only the plan's non-emit producers can
            // claim it, and even then the message keeps null time —
            // the run saw the delivery, not the sender.
            m = take(toN.tmpl, ev, null);
        } else if (fromN.tmpl !== null) {
            m = take(toN.tmpl, ev, fromN.tmpl);
        } else {
            // an observed emit with no static producer — world-model,
            // GCS fire, v1 relay: the plan's external messages.
            m = take(toN.tmpl, ev, null);
        }

        if (m !== null) {
            if (grey === true) {
                extra.push({
                    kind: 'fired', t_ms: e.t_ms,
                    unit: '?', role: '', event: ev !== '' ? ev : undefined,
                    to: toN.role, node: e.from,
                    inferred: true, candidates: fromN?.candidates,
                    label: ev !== '' ? ev : 'event',
                });
            } else {
                times[m.id] = e.t_ms;
                if (fromN !== undefined && fromN.unit !== '') {
                    firedBy[m.id] = fromN.unit;
                }
            }
        } else {
            extra.push({
                kind: 'fired', t_ms: e.t_ms,
                unit: fromN?.unit ?? '', role: fromN?.role ?? '',
                event: ev !== '' ? ev : undefined,
                to: toN.role, node: e.from,
                inferred: grey,
                candidates: grey === true ? fromN?.candidates : undefined,
                label: ev !== '' ? ev : 'event',
            });
        }
    }

    /* 'start' self-messages — a mission activation is its own proof. */
    for (const n of Object.values(nodes)) {
        if (n.kind !== 'mission' || n.tmpl === null || n.observed !== true) {
            continue;
        }
        const m = take(n.tmpl, '', null);
        if (m !== null) {
            times[m.id] = n.t_open;
            if (n.unit !== '') firedBy[m.id] = n.unit;
        }
    }

    /* sends the plan never expressed — addressed deliveries and proven
     * receptions no fired edge covers (passive //listen arrivals,
     * broadcast chatter, sys.* protocol traffic). */
    const units = fn_unitsByRole(p_run);
    const roleOf = fn_roleOfUnit(units);
    const covered = new Set<string>();
    for (const e of p_run.edges) {
        if (e.kind !== 'fired' || e.env === undefined || e.env === '') {
            continue;
        }
        covered.add(e.env);
        covered.add(`${e.env}|${nodes[e.to]?.unit ?? ''}`);
    }
    /* a broadcast send is subsumed once a concrete receiver is
     * proven — by a fired edge above or a 'received' sighting. */
    const received = new Set<string>();
    for (const d of p_run.deliveries ?? []) {
        if (d.via === 'received' && d.env !== undefined && d.env !== '') {
            received.add(d.env);
        }
    }

    /* proven receptions draw the line to their receiver even when no
     * gate fired: a still-unformed planned message on the same
     * (from-role -> to-role, event) route binds the arrival — the
     * latch feeds every queued consumer on that route — and what the
     * plan never expressed mints an observed 'o<N>' message appended
     * to the returned graph. */
    const actorFor = (p_unit: string): string => {
        if (p_unit === '' || p_unit === '?') return COLLAB_ACTOR_UNKNOWN;
        if (p_unit === 'self') return COLLAB_ACTOR_WM;
        if (roleOf.has(p_unit) === true) return roleOf.get(p_unit) ?? '';
        return `unit:${p_unit}`;
    };
    const deliveries = (p_run.deliveries ?? [])
        .map((d, i) => ({ d, i }))
        .sort((a, b) => a.d.t_ms - b.d.t_ms || a.i - b.i);
    const drawn = new Set<number>();   // delivery indexes already drawn
    const obs: { t_ms: number; ord: number; from: string; to: string;
        event: string; firedBy: string }[] = [];
    for (const { d, i } of deliveries) {
        if (d.via !== 'received' || d.dst === '@fleet') continue;
        if (d.env !== undefined && d.env !== '' &&
            covered.has(`${d.env}|${d.dst}`) === true) continue;
        drawn.add(i);
        const from = actorFor(d.src);
        const to = actorFor(d.dst);
        let matched = false;
        for (const m of p_collab.messages) {
            if (m.event === undefined || m.event !== d.event ||
                m.to !== to || m.from !== from) continue;
            matched = true;
            if (used.has(m.id) !== true && times[m.id] === null) {
                used.add(m.id);
                times[m.id] = d.t_ms;
                if (d.src !== '' && d.src !== '?') {
                    firedBy[m.id] = d.src;
                }
            }
        }
        if (matched !== true) {
            obs.push({
                t_ms: d.t_ms, ord: i, from, to, event: d.event,
                firedBy: (d.src !== '?' && d.src !== '') ? d.src : '',
            });
        }
    }
    /* receiver -> source links: a unit that acted on another unit's
     * event draws back to that event's source role. */
    const responses = fn_collabResponses(p_run, actorFor);
    let c_graph: CollabGraph | null = null;
    if (obs.length > 0 || responses.length > 0) {
        const actors = new Map(p_collab.actors.map((a) => [a.id, a]));
        const ensureActor = (p_id: string): void => {
            if (actors.has(p_id) === true) return;
            actors.set(p_id, p_id.startsWith('@')
                ? { id: p_id, kind: 'external',
                    name: p_id === COLLAB_ACTOR_UNKNOWN ? '?'
                        : p_id.slice(1),
                    icon: C_OBS_EXT_ICONS[p_id] ?? 'unknown' }
                : { id: p_id, kind: 'role',
                    name: p_id.startsWith('unit:')
                        ? p_id.slice(5) : p_id,
                    icon: 'unit' });
        };
        let maxNum = 0;
        for (const m of p_collab.messages) {
            const v = parseInt(m.num, 10);
            if (Number.isNaN(v) !== true && v > maxNum) maxNum = v;
        }
        /* one arrow per (from, to, event) — repeats collapse into a
         * count, the arrow's time its latest latch. */
        const grouped = new Map<string,
            { ord: number; t0: number; t1: number; n: number;
              from: string; to: string; event: string;
              firedBy: string }>();
        for (const d of obs) {
            const key = `${d.from}|${d.to}|${d.event}`;
            const g = grouped.get(key);
            if (g === undefined) {
                grouped.set(key, { ...d, t0: d.t_ms, t1: d.t_ms, n: 1 });
            } else {
                g.n += 1;
                if (d.t_ms >= g.t1) {
                    g.t1 = d.t_ms;
                    if (d.firedBy !== '') g.firedBy = d.firedBy;
                }
            }
        }
        const minted: CollabMessage[] = [];
        [...grouped.values()].sort((a, b) => a.t0 - b.t0 || a.ord - b.ord)
            .forEach((d, i) => {
                const num = ++maxNum;
                const id = `o${num}`;
                ensureActor(d.from);
                ensureActor(d.to);
                minted.push({
                    id, num: String(num), from: d.from, to: d.to,
                    kind: 'release',
                    event: d.event !== '' ? d.event : undefined,
                    label: d.event !== '' ? d.event : 'event',
                    op_from: null, op_to: null, edge: null,
                    liveness: 'internal', depth: num, dead: false,
                    count: d.n > 1 ? d.n : undefined,
                });
                times[id] = d.t1;
                if (d.firedBy !== '') firedBy[id] = d.firedBy;
            });
        for (const r of responses) {
            const num = ++maxNum;
            const id = `o${num}`;
            ensureActor(r.from);
            ensureActor(r.to);
            minted.push(fn_responseMsg(id, num, r));
            times[id] = r.t1;
            firedBy[id] = r.unit;
        }
        c_graph = {
            ...p_collab,
            actors: [...actors.values()],
            messages: [...p_collab.messages, ...minted],
        };
    }

    for (const { d, i } of deliveries) {
        if (drawn.has(i) === true) continue;
        if (d.env !== undefined && d.env !== '' &&
            (covered.has(`${d.env}|${d.dst}`) === true ||
             (d.dst === '@fleet' &&
              (covered.has(d.env) === true ||
               received.has(d.env) === true)))) {
            continue;
        }
        extra.push({
            kind: 'fired', t_ms: d.t_ms,
            unit: d.src === '?' ? '' : d.src,
            role: roleOf.get(d.src) ?? '',
            event: d.event !== '' ? d.event : undefined,
            to: d.dst === '@fleet' ? '@fleet'
                : (roleOf.get(d.dst) ?? d.dst),
            label: d.event !== '' ? d.event : 'event',
        });
    }

    extra.sort((a, b) => a.t_ms - b.t_ms);
    return { times, units, firedBy, extra,
        ...(c_graph !== null ? { graph: c_graph } : {}) };
}

/** one receiver -> source arrow (repeat reactions collapse). */
interface CollabResponse {
    from: string;      // the reacting actor
    to: string;        // the source actor
    event: string;     // the source event
    trigger: string;
    unit: string;      // the reacting party (arrow highlight)
    t0: number;
    t1: number;
    n: number;
}

function fn_collabResponses(p_run: RunGraph,
    p_actor: (p_unit: string) => string): CollabResponse[] {
    const grouped = new Map<string, CollabResponse>();
    for (const r of fn_runResponses(p_run)) {
        const from = p_actor(r.dst);
        const to = p_actor(r.src);
        if (from === to) continue;
        const key = `${from}|${to}|${r.event}`;
        const g = grouped.get(key);
        if (g === undefined) {
            grouped.set(key, { from, to, event: r.event, trigger: r.trigger,
                unit: r.dst, t0: r.t_rx, t1: r.t_rx, n: 1 });
        } else {
            g.n += 1;
            if (r.t_rx >= g.t1) { g.t1 = r.t_rx; g.unit = r.dst; }
        }
    }
    return [...grouped.values()].sort((a, b) => a.t0 - b.t0);
}

function fn_responseMsg(p_id: string, p_num: number,
    p_r: CollabResponse): CollabMessage {
    return {
        id: p_id, num: String(p_num), from: p_r.from, to: p_r.to,
        kind: 'response', event: p_r.event,
        label: `responded to ${p_r.event}` +
            (p_r.trigger !== p_r.event ? ` (${p_r.trigger})` : ''),
        op_from: null, op_to: null, edge: null,
        liveness: 'internal', depth: p_num, dead: false,
        count: p_r.n > 1 ? p_r.n : undefined,
    };
}

/* ------------------------------------------------------------------ *
 *  fn_collabFromRun — the observed-only view (no plan)                 *
 * ------------------------------------------------------------------ */

const C_OBS_EXT_ICONS: Record<string, string> = {
    [COLLAB_ACTOR_OP]: 'op', [COLLAB_ACTOR_OPERATOR]: 'operator',
    [COLLAB_ACTOR_WM]: 'world', [COLLAB_ACTOR_UNKNOWN]: 'unknown',
    '@fleet': 'world',
};

/** unit -> its observed role ('' when the unit never reported one). */
function fn_roleOfUnit(p_units: Record<string, string[]>):
    Map<string, string> {
    const out = new Map<string, string>();
    for (const [role, ids] of Object.entries(p_units)) {
        for (const u of ids) out.set(u, role);
    }
    return out;
}

export function fn_collabFromRun(p_run: RunGraph): CollabRunObserved {
    const nodes = p_run.nodes;
    const units = fn_unitsByRole(p_run);
    const roleOf = fn_roleOfUnit(units);
    const actors = new Map<string, CollabActor>();
    const actorOf = (n: RunGraphNode | undefined): string => {
        if (n === undefined) return COLLAB_ACTOR_UNKNOWN;
        if (n.observed === false || n.kind === '?') return COLLAB_ACTOR_UNKNOWN;
        if (n.role !== '') return n.role;
        // journal 'self' = the unit's own world-model (sys.* locals)
        if (n.unit === 'self') return COLLAB_ACTOR_WM;
        if (n.unit !== '' && n.unit !== '?') return `unit:${n.unit}`;
        return COLLAB_ACTOR_UNKNOWN;
    };
    /** delivery party -> actor: the role it occupies, a 'unit:' actor
     *  when role-less, '@fleet' for broadcast, '@unknown' for '?'. */
    const actorForUnit = (p_unit: string): string => {
        if (p_unit === '' || p_unit === '?') return COLLAB_ACTOR_UNKNOWN;
        if (p_unit === 'self') return COLLAB_ACTOR_WM;
        if (roleOf.has(p_unit) === true) return roleOf.get(p_unit) ?? '';
        if (units[p_unit] !== undefined) return p_unit;
        return `unit:${p_unit}`;
    };
    const ensure = (p_id: string, p_n?: RunGraphNode): void => {
        if (actors.has(p_id)) return;
        if (p_id.startsWith('unit:')) {
            actors.set(p_id, {
                id: p_id, kind: 'role', name: p_id.slice(5),
                count: 1, icon: 'unit',
            });
        } else if (p_id.startsWith('@')) {
            actors.set(p_id, {
                id: p_id, kind: 'external', name: p_id === COLLAB_ACTOR_UNKNOWN
                    ? '?' : p_id.slice(1),
                icon: C_OBS_EXT_ICONS[p_id] ?? 'unknown',
            });
        } else {
            actors.set(p_id, {
                id: p_id, kind: 'role', name: p_id,
                vehicle: p_n?.role, icon: 'unit',
            });
        }
    };

    const messages: CollabMessage[] = [];
    const times: Record<string, number> = {};
    const firedBy: Record<string, string> = {};
    const fired = p_run.edges
        .map((e, i) => ({ e, i }))
        .filter((x) => x.e.kind === 'fired')
        .sort((a, b) => a.e.t_ms - b.e.t_ms || a.i - b.i);

    /* message drafts — fired edges plus the recorded deliveries
     * (addressed sends, proven receptions) no fired edge covers. */
    const drafts: { t_ms: number; ord: number; from: string; to: string;
        event: string; firedBy: string }[] = [];
    /** 'env|party' deliveries a fired edge already represents. */
    const covered = new Set<string>();
    /** broadcast envelopes: they draw sender -> '@fleet', and a unit
     *  that acted on one draws its receiver -> source response link. */
    const bcast = new Set<string>();
    for (const d of p_run.deliveries ?? []) {
        if (d.dst !== '@fleet') continue;
        // journal sightings carry no envelope id: (source, event) then
        if (d.env !== undefined && d.env !== '') bcast.add(d.env);
        bcast.add(`${d.src}|${d.event}`);
    }
    const isBcast = (p_env: string | undefined, p_src: string,
        p_event: string): boolean =>
        (p_env !== undefined && p_env !== '' && bcast.has(p_env) === true) ||
        bcast.has(`${p_src}|${p_event}`) === true;
    for (const { e, i } of fired) {
        const fromN = nodes[e.from];
        const toN = nodes[e.to];
        if (fromN !== undefined && toN !== undefined &&
            fromN.unit !== toN.unit &&
            isBcast(e.env, fromN.unit, fromN.event ?? e.event ?? '') === true) {
            continue;
        }
        const from = actorOf(fromN);
        const to = actorOf(toN);
        ensure(from, fromN);
        ensure(to, toN);
        drafts.push({
            t_ms: e.t_ms, ord: i, from, to, event: e.event ?? '',
            firedBy: (fromN !== undefined && fromN.unit !== '' &&
                fromN.unit !== '?') ? fromN.unit : '',
        });
        if (e.env !== undefined && e.env !== '') {
            covered.add(e.env);
            covered.add(`${e.env}|${toN?.unit ?? ''}`);
        }
    }
    /* a broadcast send stays on '@fleet' — its receptions draw no
     * arrow of their own (a reaction is the response link below). */
    for (const d of p_run.deliveries ?? []) {
        if (d.env !== undefined && d.env !== '' &&
            (covered.has(`${d.env}|${d.dst}`) === true ||
             (d.dst !== '@fleet' && bcast.has(d.env) === true))) {
            continue;
        }
        if (d.dst !== '@fleet' && d.src !== d.dst &&
            isBcast(d.env, d.src, d.event) === true) {
            continue;
        }
        const from = actorForUnit(d.src);
        const to = d.dst === '@fleet' ? '@fleet' : actorForUnit(d.dst);
        ensure(from);
        ensure(to);
        drafts.push({
            t_ms: d.t_ms, ord: fired.length + drafts.length,
            from, to, event: d.event,
            firedBy: (d.src !== '?' && d.src !== '') ? d.src : '',
        });
    }
    drafts.sort((a, b) => a.t_ms - b.t_ms || a.ord - b.ord);
    /* one arrow per (from, to, event) — repeated sends collapse into a
     * count on a single arrow instead of a stack of parallel curves;
     * the arrow's time is its latest occurrence. */
    const grouped = new Map<string,
        { ord: number; t0: number; t1: number; n: number;
          from: string; to: string; event: string; firedBy: string }>();
    for (const d of drafts) {
        const key = `${d.from}|${d.to}|${d.event}`;
        const g = grouped.get(key);
        if (g === undefined) {
            grouped.set(key, { ...d, t0: d.t_ms, t1: d.t_ms, n: 1 });
        } else {
            g.n += 1;
            if (d.t_ms >= g.t1) {
                g.t1 = d.t_ms;
                if (d.firedBy !== '') g.firedBy = d.firedBy;
            }
        }
    }
    const lanes = [...grouped.values()].sort(
        (a, b) => a.t0 - b.t0 || a.ord - b.ord);
    lanes.forEach((d, i) => {
        const num = i + 1;
        const id = `r${num}`;
        messages.push({
            id, num: String(num), from: d.from, to: d.to, kind: 'release',
            event: d.event !== '' ? d.event : undefined,
            label: d.event !== '' ? d.event : 'event',
            op_from: null, op_to: null, edge: null,
            liveness: 'internal', depth: num, dead: false,
            count: d.n > 1 ? d.n : undefined,
        });
        times[id] = d.t1;
        if (d.firedBy !== '') firedBy[id] = d.firedBy;
    });

    /* receiver -> source links (see fn_collabTimes) */
    let num = lanes.length;
    for (const r of fn_collabResponses(p_run, actorForUnit)) {
        const id = `r${++num}`;
        ensure(r.from);
        ensure(r.to);
        messages.push(fn_responseMsg(id, num, r));
        times[id] = r.t1;
        firedBy[id] = r.unit;
    }

    /* observed units that never sent a fired edge still get an actor —
     * the units-by-role panel needs them. */
    for (const role of Object.keys(units)) ensure(role);

    return {
        graph: {
            schema: COLLAB_SCHEMA, gen: COLLAB_GEN,
            op: '', op_hash: '',
            actors: [...actors.values()],
            messages, findings: [],
        },
        times, units, firedBy,
        extra: fn_extraNodes(p_run),
    };
}

/* ------------------------------------------------------------------ *
 *  fn_planTimes — predicted ms per message (for delta badges)          *
 * ------------------------------------------------------------------ */

/**
 * Collab message id -> predicted t_s-from-op.start in ms. Emit
 * deliveries key on their emit node's mark; self/branch messages on
 * their node's span; external deliveries on the assumed event (or 0
 * for op.start); what nothing can time stays null.
 */
export function fn_planTimes(p_collab: CollabGraph,
    p_pred: PredictedTimeline): Record<string, number | null> {
    const markByNode = new Map<string, number>();
    for (const mk of p_pred.marks) {
        const prev = markByNode.get(mk.node);
        if (prev === undefined || mk.t_s < prev) markByNode.set(mk.node, mk.t_s);
    }
    const spanT0 = new Map<string, number>();
    const spanT1 = new Map<string, number>();
    for (const s of p_pred.spans) {
        if (!spanT0.has(s.node)) spanT0.set(s.node, s.t0_s);
        if (!spanT1.has(s.node)) spanT1.set(s.node, s.t1_s ?? s.t0_s);
    }
    const assumeByKey = new Map<string, number>();
    for (const a of p_pred.assumed) assumeByKey.set(a.key, a.t_s);

    const out: Record<string, number | null> = {};
    for (const m of p_collab.messages) {
        let t: number | null = null;
        if (m.op_from !== null) {
            if (markByNode.has(m.op_from)) t = markByNode.get(m.op_from) ?? null;
            else if (m.kind === 'branch' && spanT1.has(m.op_from)) {
                t = spanT1.get(m.op_from) ?? null;
            } else if (spanT0.has(m.op_from)) t = spanT0.get(m.op_from) ?? null;
        } else if (m.event === 'op.start') {
            t = 0;
        } else if (m.event !== undefined && assumeByKey.has(m.event)) {
            t = assumeByKey.get(m.event) ?? null;
        } else if (m.op_to !== null && assumeByKey.has(`manual:${m.op_to}`)) {
            t = assumeByKey.get(`manual:${m.op_to}`) ?? null;
        }
        out[m.id] = t === null ? null : Math.round(t * 1000);
    }
    return out;
}

/**
 * Delta per message: observed fleet ms minus (plan ms shifted onto the
 * run's first fleet stamp). Positive = late, negative = early.
 * Null for messages with no observation or no prediction.
 */
export function fn_collabDeltas(p_times: Record<string, number | null>,
    p_plan: Record<string, number | null>,
    p_t0_ms: number | null): Record<string, number | null> {
    const out: Record<string, number | null> = {};
    for (const id of Object.keys(p_times)) {
        const t = p_times[id];
        const p = p_plan[id];
        out[id] = (t !== null && t !== undefined && p !== null &&
            p !== undefined && p_t0_ms !== null)
            ? t - (p_t0_ms + p) : null;
    }
    return out;
}
