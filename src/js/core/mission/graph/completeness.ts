/**
 * TASK-SG-11 — completeness.ts: how complete a RunGraph is.
 *
 * A RunGraph is partial by design: every node/edge a consumer journal
 * proved but no journal ever reported stays a GREY placeholder
 * (observed: false). Once the journals are collected and merged, the
 * question the debrief answers is "how much of the live run did the
 * collection recover?" — the count of live placeholders the merged
 * graph resolved, and for the greys still open, which unit's missing
 * journal would have carried them.
 *
 *   resolved  — nodes grey in the live snapshot that are observed (or
 *               gone) in the merged graph; 0 when no live baseline is
 *               supplied.
 *   remaining — nodes still grey in the shown graph.
 *   total     — resolved + remaining (placeholders proven across both
 *               views).
 *
 * Attribution: '?consume/<party>/<t>' encodes its party in the id;
 * emit placeholders carry `candidates` (OpGraph producer/consumer ids
 * 'role/…'), mapped to units through the collection roster
 * (unit -> role). A gap with no match is 'unattributable'.
 *
 * The de_rungraph row helpers (kind, deterministic missionId, row
 * validation) live here too so both the live write and the replay
 * preference share one vocabulary.
 *
 * Pure module — no DOM, no timers, no sockets.
 */

import {
    RUNGRAPH_SCHEMA, type RunGraph, type RunGraphNode,
} from './runGraph';

/* ------------------------------------------------------------------ *
 *  de_rungraph rows                                                   *
 * ------------------------------------------------------------------ */

/** the storage kind both variants of a run's graph snapshot use. */
export const RUNGRAPH_KIND = 'de_rungraph';

export type RunGraphVariant = 'live' | 'merged';

export interface RunGraphRowMeta {
    run?: string;
    op_hash?: string;
    variant?: string;
    sources?: string[];
    missing?: string[];
}

/**
 * The deterministic row id a variant is stored under — 'live' wrote
 * 'sg-rungraph-<run>' first (SG-09), so the merged variant carries the
 * '-merged' suffix; a rewrite upserts, never duplicates.
 */
export function fn_rungraphMissionId(p_run: string,
    p_variant: RunGraphVariant | string): string {
    return `sg-rungraph-${p_run}` +
        `${p_variant === 'merged' ? '-merged' : ''}`;
}

/** one preferred-snapshot result (a loaded row or a session write). */
export interface RunGraphSnapshot {
    variant: string;
    graph: RunGraph;
    sources: string[];
    missing: string[];
}

/** a loaded de_rungraph row -> {graph, meta}; null on garbage. */
export function fn_runGraphFromRow(
    p_row: { data?: unknown; meta?: unknown } | null | undefined):
    { graph: RunGraph; meta: RunGraphRowMeta } | null {
    const doc = p_row?.data;
    if (doc === null || typeof doc !== 'object') return null;
    const g = doc as RunGraph;
    if (g.schema !== RUNGRAPH_SCHEMA ||
        g.nodes === null || typeof g.nodes !== 'object' ||
        !Array.isArray(g.edges)) {
        return null;
    }
    const meta = (p_row?.meta !== null && typeof p_row?.meta === 'object')
        ? p_row.meta as RunGraphRowMeta
        : {};
    return { graph: g, meta };
}

/* ------------------------------------------------------------------ *
 *  Gap attribution + the completeness count                           *
 * ------------------------------------------------------------------ */

export interface RunGraphGap {
    /** the grey placeholder's node id. */
    node: string;
    /** the event the placeholder stood in for ('' when unknown). */
    event: string;
    /** candidate OpGraph producer/consumer ids. */
    candidates: string[];
    /** units whose journal should have carried the observation;
     *  empty when unattributable. */
    units: string[];
    /** the subset of `units` whose journal is missing. */
    missing: string[];
}

export interface RunGraphCompleteness {
    /** live placeholders the shown graph resolved (0 without a live
     *  baseline). */
    resolved: number;
    /** resolved + remaining — placeholders proven across both views. */
    total: number;
    /** nodes still grey in the shown graph. */
    remaining: number;
    /** the remaining greys, node-id sorted. */
    gaps: RunGraphGap[];
}

/** '?consume/<party>/<t>' encodes the unit that never reported. */
const RE_CONSUME_ID = /^\?consume\/([^/]+)\//;

/**
 * The units whose journal would have observed a grey node: the
 * '?consume' id's party, else every roster unit whose role (or id)
 * matches a candidate's 'role/…' head.
 */
export function fn_gapUnits(p_node: RunGraphNode,
    p_roster: readonly { unit: string; role: string }[]): string[] {
    const consume = RE_CONSUME_ID.exec(p_node.id);
    if (consume !== null) return [consume[1]];
    const out = new Set<string>();
    for (const cand of p_node.candidates ?? []) {
        const head = cand.split('/')[0] ?? '';
        if (head === '' || head === '?' || head === '@op') continue;
        for (const u of p_roster) {
            if (u.role === head || u.unit === head) out.add(u.unit);
        }
    }
    return [...out].sort();
}

/** the graph's still-grey placeholders, attributed against the roster
 *  and the missing-journal list. */
export function fn_runGraphGaps(p_graph: RunGraph,
    p_roster?: readonly { unit: string; role: string }[],
    p_missing?: readonly string[]): RunGraphGap[] {
    const roster = p_roster ?? [];
    const missing = new Set(p_missing ?? []);
    const gaps: RunGraphGap[] = [];
    for (const n of Object.values(p_graph.nodes)) {
        if (n.observed !== false) continue;
        const units = fn_gapUnits(n, roster);
        gaps.push({
            node: n.id,
            event: n.event ?? '',
            candidates: [...(n.candidates ?? [])],
            units,
            missing: units.filter((u) => missing.has(u)),
        });
    }
    gaps.sort((a, b) =>
        (a.node < b.node) ? -1 : (a.node > b.node ? 1 : 0));
    return gaps;
}

/**
 * 'N of M placeholders resolved': diff the shown graph against the
 * live snapshot when one is supplied (a grey that is now observed —
 * or that did not persist — counts resolved); the greys still open
 * are attributed to the units whose journals are missing.
 */
export function fn_runGraphCompleteness(p_graph: RunGraph, p_opts?: {
    live?: RunGraph | null;
    roster?: readonly { unit: string; role: string }[];
    missing?: readonly string[];
}): RunGraphCompleteness {
    const gaps = fn_runGraphGaps(p_graph, p_opts?.roster, p_opts?.missing);
    let resolved = 0;
    const live = p_opts?.live;
    if (live !== null && live !== undefined) {
        for (const n of Object.values(live.nodes)) {
            if (n.observed !== false) continue;
            const now = p_graph.nodes[n.id];
            if (now === undefined || now.observed !== false) ++resolved;
        }
    }
    return {
        resolved,
        total: resolved + gaps.length,
        remaining: gaps.length,
        gaps,
    };
}
