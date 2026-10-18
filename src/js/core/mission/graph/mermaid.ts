/**
 * TASK-SG-09 — mermaid.ts: render the story graphs as Mermaid
 * flowcharts so a debrief/report markdown block renders on
 * GitHub/wiki (the ```mermaid fenced form).
 *
 *   fn_opGraphMermaid(opGraph)          — the static plan: every
 *         de.opgraph/1 node/edge; emit nodes whose event is 'dead'
 *         class 'placeholder', LIV-003 cycle members class 'faulted',
 *         the rest class 'observed'.
 *   fn_runGraphMermaid(opGraph?, run)   — the run as observed:
 *         grey placeholders (observed:false) class 'placeholder',
 *         faulted/timeout nodes class 'faulted', the rest class
 *         'observed'. When an OpGraph is supplied, static nodes no run
 *         node resolved to (tmpl) are appended as placeholders — the
 *         planned-but-never-observed set.
 *   fn_collabMermaid(collab, times?)    — TASK-CS-06: the de.collab/1
 *         communication view as 'flowchart LR' — actor nodes, one
 *         numbered edge per message ('2.1 target.found'); unreported
 *         producers ('@unknown', '@module:<ns>') class 'placeholder',
 *         actors every message of which is dead/cycle class 'faulted'.
 *         p_times (message id -> ms, e.g. fn_collabTimes or
 *         fn_planTimes) appends '+Ns' to the label when numeric.
 *
 * Mermaid-safe output: node ids are sanitized to [A-Za-z0-9_], every
 * label is double-quoted, edge labels are stripped to a conservative
 * charset. Output is deterministic — node ids sort, edges keep the
 * graph's own (already deterministic) order, class rows group sorted.
 *
 * Pure module — no DOM, no timers, no sockets.
 */

import {
    OPGRAPH_OP_NODE, type OpEdge, type OpGraph, type OpNode,
} from './opGraph';
import type { RunGraph, RunGraphNode } from './runGraph';
import { COLLAB_ACTOR_UNKNOWN, type CollabGraph } from './collab';

/** the three classes every story-graph diagram defines. */
const MERMAID_CLASS_DEFS: readonly string[] = [
    'classDef observed fill:#e8f5e9,stroke:#2e7d32,color:#1b1b1b',
    'classDef placeholder fill:#ffffff,stroke:#9e9e9e,stroke-dasharray:4 4,color:#616161',
    'classDef faulted fill:#fdecea,stroke:#c62828,color:#b71c1c',
];

/** original id -> a Mermaid-safe id; collisions suffix _2, _3, …
 *  (input ids sort first so the mapping is input-order independent). */
function fn_mermaidIds(p_ids: readonly string[]): Map<string, string> {
    const out = new Map<string, string>();
    const used = new Set<string>();
    for (const id of [...p_ids].sort()) {
        let base = id.replace(/[^A-Za-z0-9_]/g, '_');
        if (base === '' || /^[0-9]/.test(base)) base = `n_${base}`;
        let cand = base;
        for (let i = 2; used.has(cand); ++i) cand = `${base}_${i}`;
        used.add(cand);
        out.set(id, cand);
    }
    return out;
}

/** a node label — double-quoted in the output, so '"' and '\\' go. */
function fn_nodeLabel(p_s: string): string {
    return p_s.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** an edge label — pipe/quote/bracket chars are not safe in |…|. */
function fn_edgeLabel(p_s: string): string {
    return p_s.replace(/[|"'[\]{}<>]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 'a --> b' / 'a -->|label| b'. */
function fn_arrow(p_from: string, p_to: string, p_label: string): string {
    return p_label !== ''
        ? `${p_from} -->|${p_label}| ${p_to}`
        : `${p_from} --> ${p_to}`;
}

/** group node ids by class -> the trailing 'class …' rows (sorted).
 *  `p_class` maps each original node id to its class name. */
function fn_classRows(p_ids: Map<string, string>,
    p_class: Map<string, string>): string[] {
    const by_class = new Map<string, string[]>();
    for (const id of [...p_ids.keys()].sort()) {
        const cls = p_class.get(id) ?? 'observed';
        let arr = by_class.get(cls);
        if (arr === undefined) { arr = []; by_class.set(cls, arr); }
        arr.push(p_ids.get(id) as string);
    }
    const rows: string[] = [];
    for (const cls of ['observed', 'placeholder', 'faulted']) {
        const arr = by_class.get(cls);
        if (arr !== undefined && arr.length > 0) {
            rows.push(`class ${arr.join(',')} ${cls}`);
        }
    }
    return rows;
}

function fn_compose(p_dir: string, p_decls: readonly string[],
    p_edges: readonly string[], p_classes: readonly string[]): string {
    const lines = [`flowchart ${p_dir}`];
    for (const d of MERMAID_CLASS_DEFS) lines.push(`    ${d}`);
    for (const d of p_decls) lines.push(`    ${d}`);
    for (const e of p_edges) lines.push(`    ${e}`);
    for (const c of p_classes) lines.push(`    ${c}`);
    return lines.join('\n') + '\n';
}

/* ------------------------------------------------------------------ *
 *  The static plan                                                    *
 * ------------------------------------------------------------------ */

/** a de.opgraph/1 -> 'flowchart LR' text. */
export function fn_opGraphMermaid(p_graph: OpGraph): string {
    const c_ids = fn_mermaidIds(p_graph.nodes.map((n) => n.id));

    const c_cycle = new Set<string>();
    for (const e of p_graph.edges) {
        if (e.cycle === true) {
            c_cycle.add(e.from);
            c_cycle.add(e.to);
        }
    }
    const c_class = new Map<string, string>();
    for (const n of p_graph.nodes) {
        if (c_cycle.has(n.id)) {
            c_class.set(n.id, 'faulted');
        } else if (n.kind === 'emit' && typeof n.event === 'string' &&
            p_graph.events[n.event]?.liveness === 'dead') {
            c_class.set(n.id, 'placeholder');
        } else {
            c_class.set(n.id, 'observed');
        }
    }

    const decls = [...c_ids.keys()].sort().map(
        (id) => `${c_ids.get(id)}["${fn_nodeLabel(id)}"]`);

    const edges = p_graph.edges.map((e: OpEdge) => {
        const f = c_ids.get(e.from);
        const t = c_ids.get(e.to);
        if (f === undefined || t === undefined) return null;
        const label = e.kind === 'seq'
            ? ''
            : fn_edgeLabel(e.event ?? e.via ?? e.kind);
        return fn_arrow(f, t, label);
    }).filter((e): e is string => e !== null);

    return fn_compose('LR', decls, edges, fn_classRows(c_ids, c_class));
}

/* ------------------------------------------------------------------ *
 *  The observed run                                                   *
 * ------------------------------------------------------------------ */

/** the run node's display label (grey placeholders name their
 *  candidates, emits name the event + envelope). */
function fn_runNodeLabel(p_n: RunGraphNode): string {
    if (p_n.observed === false) {
        const cands = (p_n.candidates ?? []).join(',');
        const what = p_n.event ?? p_n.id;
        return `? ${what}${cands !== '' ? ` (${cands})` : ''}`;
    }
    if (p_n.kind === 'emit') {
        return `${p_n.event ?? 'event'}${p_n.env !== undefined ? ` (${p_n.env})` : ''}`;
    }
    if (p_n.kind === 'cause' || p_n.kind === 'operator' ||
        p_n.kind === 'approval' || p_n.kind === 'wm' ||
        p_n.kind === 'alloc' || p_n.kind === 'takeover' ||
        p_n.kind === 'sep' || p_n.kind === 'fault') {
        return `${p_n.kind} ${p_n.label ?? p_n.id}`;
    }
    return p_n.id;
}

function fn_runNodeClass(p_n: RunGraphNode): string {
    if (p_n.observed === false) return 'placeholder';
    if (p_n.state === 'faulted' || p_n.state === 'timeout' ||
        p_n.kind === 'fault') return 'faulted';
    return 'observed';
}

/**
 * A de.rungraph/1 -> 'flowchart LR' text. `p_op` is optional: when the
 * static graph is known, nodes no run node resolved to render as
 * placeholder rows after the observed ones (the plan that never ran).
 */
export function fn_runGraphMermaid(p_op: OpGraph | null | undefined,
    p_run: RunGraph): string {
    const nodes = p_run.nodes;
    const idList = Object.keys(nodes);

    /* planned-but-never-observed static nodes join as placeholders */
    const c_planned: OpNode[] = [];
    if (p_op !== null && p_op !== undefined) {
        const c_matched = new Set<string>();
        for (const n of Object.values(nodes)) {
            if (n.tmpl !== null) c_matched.add(n.tmpl);
        }
        for (const n of p_op.nodes) {
            if (n.id === OPGRAPH_OP_NODE) continue;
            if (c_matched.has(n.id)) continue;
            c_planned.push(n);
        }
    }

    const c_ids = fn_mermaidIds(
        [...idList, ...c_planned.map((n) => `~plan/${n.id}`)]);

    const decls = [...c_ids.keys()].sort().map((id) => {
        const n = nodes[id];
        const label = n !== undefined
            ? fn_runNodeLabel(n)
            : `planned ${id.slice('~plan/'.length)}`;
        return `${c_ids.get(id)}["${fn_nodeLabel(label)}"]`;
    });

    const edges = p_run.edges.map((e) => {
        const f = c_ids.get(e.from);
        const t = c_ids.get(e.to);
        if (f === undefined || t === undefined) return null;
        let label: string;
        if (e.kind === 'fired') {
            label = `${e.event ?? 'fired'}${e.late === true ? ' (late)' : ''}`;
        } else {
            const cause = e.event ?? e.cause ?? 'switch';
            label = `switch ${cause}`;
        }
        return fn_arrow(f, t, fn_edgeLabel(label));
    }).filter((e): e is string => e !== null);

    const c_class = new Map<string, string>();
    for (const id of c_ids.keys()) {
        const n = nodes[id];
        c_class.set(id, n === undefined ? 'placeholder' : fn_runNodeClass(n));
    }

    return fn_compose('LR', decls, edges, fn_classRows(c_ids, c_class));
}

/* ------------------------------------------------------------------ *
 *  The collaboration view (TASK-CS-06)                                 *
 * ------------------------------------------------------------------ */

/** actor class: unreported producers grey, fully-dead participants
 *  faulted, everyone else observed. */
function fn_collabActorClass(p_collab: CollabGraph,
    p_actorId: string): string {
    if (p_actorId === COLLAB_ACTOR_UNKNOWN ||
        p_actorId.startsWith('@module:')) return 'placeholder';
    let all = true;
    let any = false;
    for (const m of p_collab.messages) {
        if (m.from !== p_actorId && m.to !== p_actorId) continue;
        any = true;
        if (m.dead !== true && m.cycle !== true) { all = false; break; }
    }
    return (any === true && all === true) ? 'faulted' : 'observed';
}

/**
 * A de.collab/1 -> 'flowchart LR' text: actor nodes in declaration
 * order, one labelled edge per numbered message ('2.1 target.found').
 * `p_times` (message id -> ms, null = unobserved) appends '+Ns' when
 * numeric — plan times and run times both work; `p_t0_ms` is the run
 * origin the '+N' is measured from (absolute fleet ms without it read
 * as billions of seconds).
 */
export function fn_collabMermaid(p_collab: CollabGraph,
    p_times?: Record<string, number | null> | null,
    p_t0_ms?: number | null): string {
    const c_ids = fn_mermaidIds(p_collab.actors.map((a) => a.id));

    const decls = [...c_ids.keys()].sort().map((id) => {
        const a = p_collab.actors.find((x) => x.id === id);
        return `${c_ids.get(id)}["${fn_nodeLabel(a?.name ?? id)}"]`;
    });

    const edges = p_collab.messages.map((m) => {
        const f = c_ids.get(m.from);
        const t = c_ids.get(m.to);
        if (f === undefined || t === undefined) return null;
        const tMs = p_times?.[m.id];
        const when = (typeof tMs === 'number')
            ? ` +${Math.round((tMs - (p_t0_ms ?? 0)) / 1000)}s` : '';
        return fn_arrow(f, t,
            fn_edgeLabel(`${m.num} ${m.event ?? m.label}${when}`));
    }).filter((e): e is string => e !== null);

    const c_class = new Map<string, string>();
    for (const a of p_collab.actors) {
        c_class.set(a.id, fn_collabActorClass(p_collab, a.id));
    }

    return fn_compose('LR', decls, edges, fn_classRows(c_ids, c_class));
}
