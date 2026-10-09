/**
 * TASK-SG-08 — overlay: fold the RUNTIME story graph (de.rungraph/1)
 * onto the STATIC op graph (de.opgraph/1) so the Flow tab can paint
 * what the run actually did over the plan's "possible paths".
 *
 *   nodes — every OpGraph node gets an OverlayNode: the runtime
 *           instances grouped by `tmpl` (mission activations, steps,
 *           emits) with per-state counts ('3 active, 1 done, 1
 *           faulted'), `reached` (zero instances -> dim) and `current`
 *           (at least one active -> pulsing). `fired_in` counts the
 *           release edges landing on the node's instances per event.
 *   fired — static trigger/phase/end edges that the run proved:
 *           a runtime 'fired' edge counts when its endpoints' `tmpl`
 *           resolve to the static edge's from/to and the event name
 *           matches. The value is the firing count.
 *   taken — static branch/preempt/contingency edges the run took:
 *           a branch exit counts when the target mission was switched
 *           to on a unit that reached the branch step; a preempt edge
 *           counts when the lower-priority activation closed
 *           'preempted' into the higher one; a contingency counts once
 *           per step instance that closed 'timeout'. Edges absent from
 *           the map were never taken (the view darkens them).
 *   divergence — run.divergence decorated for the side strip (the
 *           runtime nodes with no static match — takeover lanes,
 *           unplanned missions).
 *
 * The optional cursor parameter applies fn_runGraphAt first, so
 * scrubbing the replay cursor backwards un-paints deterministically.
 *
 * Pure module — no DOM, no timers, no sockets; the inputs are never
 * mutated and the same inputs yield the same overlay.
 */

import type { OpGraph } from './opGraph';
import {
    fn_runGraphAt,
    type RunGraph, type RunNodeKind, type RunNodeState,
} from './runGraph';

/* ------------------------------------------------------------------ *
 *  The overlay shape                                                  *
 * ------------------------------------------------------------------ */

export interface OverlayCounts {
    active: number;
    done: number;
    faulted: number;
    preempted: number;
    timeout: number;
}

export interface OverlayNode {
    /** the static OpGraph node id this entry paints. */
    id: string;
    /** at least one runtime instance observed — false = dim. */
    reached: boolean;
    /** at least one instance still active — the pulsing paint. */
    current: boolean;
    counts: OverlayCounts;
    /** runtime node ids mapped here, in (t_open, id) order. */
    instances: string[];
    /** event name -> fired edges landing on this node's instances. */
    fired_in: Record<string, number>;
}

export interface OverlayDivergence {
    id: string;
    kind: RunNodeKind;
    unit: string;
    label: string;
    state: RunNodeState;
    t_open: number;
}

export interface RunOverlay {
    /** every OpGraph node id -> its run overlay (absent when no graph). */
    nodes: Record<string, OverlayNode>;
    /** fn_overlayEdgeKey(from, to, event) -> firing count (>0 only). */
    fired: Record<string, number>;
    /** fn_overlayEdgeKey(from, to, via) -> times taken (>0 only). */
    taken: Record<string, number>;
    /** runtime nodes with no static match, run.divergence order. */
    divergence: OverlayDivergence[];
}

/**
 * The static edge key both maps share: `from|to|tag` — the event name
 * for trigger/phase/end edges, `via` for branch/contingency, '' for
 * preempt edges.
 */
export function fn_overlayEdgeKey(p_from: string, p_to: string,
    p_tag: string): string {
    return `${p_from}|${p_to}|${p_tag}`;
}

function fn_zeroCounts(): OverlayCounts {
    return { active: 0, done: 0, faulted: 0, preempted: 0, timeout: 0 };
}

/**
 * The static graph painted with a run. `p_t_ms` is the replay cursor
 * (fleet ms): when given, the graph is first projected through
 * fn_runGraphAt so rewinding the cursor un-paints nodes and edges.
 */
export function fn_runOverlay(p_op: OpGraph | null | undefined,
    p_run: RunGraph | null | undefined, p_t_ms?: number): RunOverlay {
    const run = (p_run !== null && p_run !== undefined
        && typeof p_t_ms === 'number')
        ? fn_runGraphAt(p_run, p_t_ms)
        : (p_run ?? null);

    /* ---- nodes: group the runtime instances by tmpl ----------------- */

    const nodes: Record<string, OverlayNode> = {};
    if (p_op !== null && p_op !== undefined) {
        for (const n of p_op.nodes) {
            nodes[n.id] = {
                id: n.id, reached: false, current: false,
                counts: fn_zeroCounts(), instances: [], fired_in: {},
            };
        }
    }
    if (run !== null) {
        const by_tmpl = new Map<string, string[]>();
        for (const rn of Object.values(run.nodes)) {
            // unobserved grey placeholders prove nothing reached
            if (rn.tmpl === null || rn.observed !== true) continue;
            const slot = nodes[rn.tmpl];
            if (slot === undefined) {
                // a tmpl naming a node this OpGraph lacks — the run was
                // built against another plan; count it as divergence
                continue;
            }
            slot.counts[rn.state] += 1;
            let arr = by_tmpl.get(rn.tmpl);
            if (arr === undefined) { arr = []; by_tmpl.set(rn.tmpl, arr); }
            arr.push(rn.id);
        }
        for (const [tmpl, ids] of by_tmpl) {
            ids.sort((a, b) => {
                const na = run.nodes[a];
                const nb = run.nodes[b];
                return ((na?.t_open ?? 0) - (nb?.t_open ?? 0))
                    || (a < b ? -1 : a > b ? 1 : 0);
            });
            const slot = nodes[tmpl];
            slot.instances = ids;
            slot.reached = ids.length > 0;
            slot.current = slot.counts.active > 0;
        }
        // fired_in: release edges landing on a mapped instance
        for (const e of run.edges) {
            if (e.kind !== 'fired') continue;
            const to = run.nodes[e.to];
            if (to === undefined || to.tmpl === null) continue;
            const slot = nodes[to.tmpl];
            if (slot === undefined) continue;
            const ev = e.event ?? '';
            slot.fired_in[ev] = (slot.fired_in[ev] ?? 0) + 1;
        }
    }

    /* ---- edges: static trigger edges that actually fired ------------- */

    const fired: Record<string, number> = {};
    if (p_op !== null && p_op !== undefined && run !== null) {
        const c_static = new Set<string>();
        for (const e of p_op.edges) {
            if (e.kind !== 'trigger' && e.kind !== 'phase'
                && e.kind !== 'end') continue;
            c_static.add(fn_overlayEdgeKey(e.from, e.to, e.event ?? ''));
        }
        for (const e of run.edges) {
            if (e.kind !== 'fired') continue;
            const from = run.nodes[e.from];
            const to = run.nodes[e.to];
            if (from === undefined || to === undefined) continue;
            if (from.tmpl === null || to.tmpl === null) continue;
            const key = fn_overlayEdgeKey(from.tmpl, to.tmpl, e.event ?? '');
            if (c_static.has(key)) fired[key] = (fired[key] ?? 0) + 1;
        }
    }

    /* ---- edges: branch exits / preemptions / contingencies taken ---- */

    const taken: Record<string, number> = {};
    if (p_op !== null && p_op !== undefined && run !== null) {
        /** unit -> the static nodes it reached. */
        const unit_reached = new Map<string, Set<string>>();
        for (const rn of Object.values(run.nodes)) {
            if (rn.tmpl === null || rn.observed !== true) continue;
            if (rn.unit === '' || rn.unit === '?') continue;
            let s = unit_reached.get(rn.unit);
            if (s === undefined) { s = new Set(); unit_reached.set(rn.unit, s); }
            s.add(rn.tmpl);
        }
        const switches = run.edges.filter((e) => e.kind === 'switch');
        for (const e of p_op.edges) {
            let n = 0;
            if (e.kind === 'branch') {
                // the exit counts once per switch into the target on a
                // unit whose journal reached the branch step
                for (const s of switches) {
                    const to = run.nodes[s.to];
                    if (to === undefined || to.tmpl !== e.to) continue;
                    if (unit_reached.get(to.unit)?.has(e.from) === true) {
                        n += 1;
                    }
                }
            } else if (e.kind === 'preempt') {
                // 'a preempts b': a switch from a b-activation that
                // closed preempted into an a-activation
                for (const s of switches) {
                    const from = run.nodes[s.from];
                    const to = run.nodes[s.to];
                    if (from === undefined || to === undefined) continue;
                    if (from.tmpl === e.to && to.tmpl === e.from
                        && from.state === 'preempted') {
                        n += 1;
                    }
                }
            } else if (e.kind === 'contingency') {
                for (const rn of Object.values(run.nodes)) {
                    if (rn.tmpl === e.from && rn.state === 'timeout') n += 1;
                }
            } else {
                continue;
            }
            if (n > 0) taken[fn_overlayEdgeKey(e.from, e.to, e.via ?? '')] = n;
        }
    }

    /* ---- divergence: runtime nodes with no static match ------------- */

    const divergence: OverlayDivergence[] = [];
    if (run !== null) {
        for (const id of run.divergence) {
            const n = run.nodes[id];
            divergence.push({
                id,
                kind: n?.kind ?? '?',
                unit: n?.unit ?? '',
                label: n?.label ?? n?.event ?? '',
                state: n?.state ?? 'done',
                t_open: n?.t_open ?? 0,
            });
        }
    }

    return { nodes, fired, taken, divergence };
}
