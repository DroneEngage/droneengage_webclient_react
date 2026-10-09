/**
 * TASK-P6-08 — collect.ts: the pure half of journal collection.
 *
 * The de_journal upload/download shapes live here so the impure
 * orchestrator (js/fleet/js_replayCollect.js) stays a thin socket shell
 * and the wire contract is testable:
 *
 *   data = { lines, run, unit, op_hash, pkg_hash }
 *   meta = { op, run, unit, role, t0, t1, lines, clock: tq_max }
 *
 * `de_package` rows (js_opDeploy's per-run archive) double as the unit
 * roster for a run: meta {op, run, role, hash, op_hash} + unitId tell
 * replay who should have a journal even when the live run store is gone
 * (a replay opened days later, or a unit that never produced a 1087).
 *
 * Pure module — no DOM, no timers, no sockets.
 */

import { fn_parseJournalLine } from '../run/runView';

/* ------------------------------------------------------------------ *
 *  Wire shapes                                                        *
 * ------------------------------------------------------------------ */

export const REPLAY_JOURNAL_KIND = 'de_journal';
export const REPLAY_PACKAGE_KIND = 'de_package';
/** TASK-SG-02 — the static op story graph, one row per op_hash. */
export const REPLAY_OPGRAPH_KIND = 'de_opgraph';
/** the GCS's own journal uploads under this synthetic unit id. */
export const REPLAY_GCS_UNIT = 'gcs';

/** one de_journal row's `data` document. */
export interface ReplayJournalDoc {
    lines: string[];
    run: string;
    unit: string;
    op_hash?: string;
    pkg_hash?: string;
    /** GCS-held still-image metadata (task U7) — present on the gcs row. */
    thumbs?: { party: string; ts: number; lat?: number; lng?: number;
        alt?: number; desc?: string }[];
}

/** one de_journal row's `meta` document (the listing filter surface). */
export interface ReplayJournalMeta {
    op: string;
    run: string;
    unit: string;
    role?: string;
    t0?: number;                 // first line's unix_ms
    t1?: number;                 // last line's unix_ms
    lines?: number;
    clock?: number;              // tq_max (CLOCK.md quality), 0 = unsynced
}

/* ------------------------------------------------------------------ *
 *  Upload shaping                                                     *
 * ------------------------------------------------------------------ */

/** "<op> <run short> <unit>" — the row's display name. */
export function fn_journalName(p_op: string, p_run: string, p_unit: string): string {
    const short = (p_run.length > 8) ? p_run.slice(0, 8) : p_run;
    return `${p_op} ${short} ${p_unit}`;
}

/** [first unix_ms, last unix_ms] of a journal page (unparseable lines
 *  skipped); null on an empty journal. */
export function fn_journalExtent(p_lines: readonly string[]): { t0: number; t1: number } | null {
    let t0: number | null = null;
    let t1 = 0;
    for (const raw of p_lines) {
        const line = fn_parseJournalLine(raw);
        if (line === null) continue;
        if (t0 === null) t0 = line.unix_ms;
        t1 = line.unix_ms;
    }
    return t0 === null ? null : { t0, t1 };
}

/** best fleet-clock quality a journal's CLOCK lines claim (0 = unsynced). */
export function fn_journalTq(p_lines: readonly string[]): number {
    let tq = 0;
    for (const raw of p_lines) {
        const line = fn_parseJournalLine(raw);
        if (line === null || line.kind !== 'CLOCK') continue;
        const m = /(?:^|\s)tq=(\d+)/.exec(line.text);
        if (m !== null) tq = Math.max(tq, parseInt(m[1], 10));
    }
    return tq;
}

/** the de_journal `meta` block for one unit's journal upload. */
export function fn_journalMeta(p_meta: {
    op: string; run: string; unit: string; role?: string;
    lines: readonly string[];
}): ReplayJournalMeta {
    const ext = fn_journalExtent(p_meta.lines);
    return {
        op: p_meta.op,
        run: p_meta.run,
        unit: p_meta.unit,
        ...(p_meta.role !== undefined && p_meta.role !== '' ? { role: p_meta.role } : {}),
        ...(ext !== null ? { t0: ext.t0, t1: ext.t1 } : {}),
        lines: p_meta.lines.length,
        clock: fn_journalTq(p_meta.lines),
    };
}

/** the de_journal `data` block for one unit's journal upload. */
export function fn_journalDoc(p_doc: {
    lines: readonly string[]; run: string; unit: string;
    op_hash?: string; pkg_hash?: string;
    thumbs?: ReplayJournalDoc['thumbs'];
}): ReplayJournalDoc {
    return {
        lines: [...p_doc.lines],
        run: p_doc.run,
        unit: p_doc.unit,
        ...(p_doc.op_hash !== undefined && p_doc.op_hash !== '' ? { op_hash: p_doc.op_hash } : {}),
        ...(p_doc.pkg_hash !== undefined && p_doc.pkg_hash !== '' ? { pkg_hash: p_doc.pkg_hash } : {}),
        ...(p_doc.thumbs !== undefined && p_doc.thumbs.length > 0 ? { thumbs: p_doc.thumbs } : {}),
    };
}

/* ------------------------------------------------------------------ *
 *  Listing / load shaping                                             *
 * ------------------------------------------------------------------ */

interface ReplayRow {
    missionId?: string;
    name?: string;
    kind?: string;
    unitId?: string;
    meta?: { [k: string]: unknown };
    data?: unknown;
}

/** does a listing row belong to `p_run`? */
export function fn_rowRun(p_row: ReplayRow): string | null {
    const run = p_row?.meta?.run;
    return (typeof run === 'string' && run !== '') ? run : null;
}

/** listing rows of a kind that belong to `p_run`. */
export function fn_rowsForRun(p_rows: readonly ReplayRow[], p_kind: string,
    p_run: string): ReplayRow[] {
    return p_rows.filter((r) =>
        r !== null && r !== undefined &&
        r.kind === p_kind && fn_rowRun(r) === p_run);
}

/** the distinct runs a journal/package listing covers, newest-op first
 *  by row order. */
export function fn_runsInRows(p_rows: readonly ReplayRow[], p_kind: string): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of p_rows) {
        if (r === null || r === undefined || r.kind !== p_kind) continue;
        const run = fn_rowRun(r);
        if (run !== null && seen.has(run) === false) {
            seen.add(run);
            out.push(run);
        }
    }
    return out;
}

export interface ReplayPackageUnit {
    unit: string;                  // row.unitId — the bound party
    role: string;                  // meta.role
    pkg_hash: string;              // meta.hash
    op: string;
    op_hash: string;
    run: string;
    missionId?: string;
}

/** de_package listing rows -> the run's unit/role roster. One row per
 *  bound unit (js_opDeploy archives per party); later rows win on dup. */
export function fn_unitsFromPackageRows(p_rows: readonly ReplayRow[],
    p_run: string): ReplayPackageUnit[] {
    const by_unit = new Map<string, ReplayPackageUnit>();
    for (const r of p_rows) {
        if (r === null || r === undefined || r.kind !== REPLAY_PACKAGE_KIND) continue;
        if (fn_rowRun(r) !== p_run) continue;
        const meta = r.meta ?? {};
        const unit = (typeof r.unitId === 'string' && r.unitId !== '')
            ? r.unitId
            : (typeof meta.unit === 'string' ? meta.unit : '');
        if (unit === '') continue;
        by_unit.set(unit, {
            unit,
            role: (typeof meta.role === 'string') ? meta.role : '',
            pkg_hash: (typeof meta.hash === 'string') ? meta.hash : '',
            op: (typeof meta.op === 'string') ? meta.op : '',
            op_hash: (typeof meta.op_hash === 'string') ? meta.op_hash : '',
            run: p_run,
            missionId: r.missionId,
        });
    }
    return [...by_unit.values()];
}

/** the de_opgraph listing row for an op_hash, or null — rows are
 *  newest-first, so a duplicate hash reports the freshest graph. The
 *  caller loads the document with the row's missionId. */
/**
 * TASK-SG-02/03 — the deterministic row ids the artifact writes use:
 * one row per op_hash so a reader can load the snapshot (or graph)
 * straight by hash with API_loadMission, no listing needed.
 */
export function fn_opsnapMissionId(p_op_hash: string): string {
    return 'sg-op-' + p_op_hash.replace(/^sha256:/, '');
}

export function fn_opgraphMissionId(p_op_hash: string): string {
    return 'sg-graph-' + p_op_hash.replace(/^sha256:/, '');
}

/** op_hash display short form — 'sha256:abcdef…' -> 'abcdef12'. */
export function fn_shortHash(p_op_hash: string): string {
    return p_op_hash.replace(/^sha256:/, '').slice(0, 8);
}

export function fn_opgraphForHash(p_rows: readonly ReplayRow[],
    p_op_hash: string): ReplayRow | null {
    for (const r of p_rows) {
        if (r === null || r === undefined || r.kind !== REPLAY_OPGRAPH_KIND) continue;
        if (r.meta?.op_hash === p_op_hash) return r;
    }
    return null;
}

/** a journal listing row -> its unit id (meta.unit wins — unitId is the
 *  uploader's party and equals it for vehicle journals; the gcs row is
 *  stored under unit 'gcs'). */
export function fn_journalRowUnit(p_row: ReplayRow): string {
    const mu = p_row?.meta?.unit;
    if (typeof mu === 'string' && mu !== '') return mu;
    return (typeof p_row?.unitId === 'string') ? p_row.unitId : '';
}

/** a loaded de_journal row -> its ReplayJournalDoc (null on garbage). */
export function fn_journalDocFromRow(p_row: { data?: unknown } |
    null | undefined): ReplayJournalDoc | null {
    const d = p_row?.data;
    if (d === null || typeof d !== 'object') return null;
    const doc = d as ReplayJournalDoc;
    if (!Array.isArray(doc.lines) || typeof doc.unit !== 'string') return null;
    return doc;
}
