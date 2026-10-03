/**
 * P4F-03 — fact coverage: per-source merged `fq` ranges (pure).
 *
 * cover[src] = the disjoint fq ranges of the sticky facts a node holds.
 * The canonical text is "src:lo-hi,lo-hi;src2:..." (sources sorted, ranges
 * merged and sorted; a singleton range is written "n"); the roster "fx"
 * digest is the first 16 hex of SHA-256 over that text — every node that
 * holds the same facts produces the same digest whatever the arrival
 * order. "have" maps (sys.facts.req) round-trip through the same range
 * form: {"<src>": [[lo,hi], ...]}.
 *
 * C++ twin: droneengage_communication
 *   src/de_mission_supervisor/bus/ev_cover.{hpp,cpp}
 * Both are pinned by the shared conformance vectors
 *   src/js/core/mission/test/__fixtures__/fact_cover_vectors.json
 * (synced to de_comm src/test/fixtures/ by sync_fixtures.sh).
 *
 * No DOM, no globals — the callers feed it plain data.
 */

import { fn_sha256Hex } from './sha256';

/** one inclusive fq range */
export interface EvRange {
    lo: number;
    hi: number;
}

/** src -> sorted disjoint ranges */
export type EvCoverMap = Record<string, EvRange[]>;


/**
 * Record that (src, fq) is held; true when it was new. Ranges stay sorted
 * by lo and disjoint — overlapping and directly adjacent entries merge.
 */
export function fn_coverAdd(p_map: EvCoverMap, p_src: string, p_fq: number): boolean {
    if (p_src === '' || p_fq < 1) return false;
    let v = p_map[p_src];
    if (v === undefined) { v = []; p_map[p_src] = v; }
    // v[i] is the first range that could cover or touch fq
    let i = 0;
    while (i < v.length && v[i].hi < p_fq - 1) ++i;
    if (i < v.length && v[i].lo <= p_fq && p_fq <= v[i].hi)
        return false;                           // already covered
    if (i < v.length && v[i].hi === p_fq - 1) {
        // left-adjacent: extend it, and bridge a right-adjacent range
        v[i].hi = p_fq;
        if (i + 1 < v.length && v[i + 1].lo === p_fq + 1) {
            v[i].hi = v[i + 1].hi;
            v.splice(i + 1, 1);
        }
    } else if (i < v.length && v[i].lo === p_fq + 1) {
        v[i].lo = p_fq;                         // right-adjacent
    } else {
        v.splice(i, 0, { lo: p_fq, hi: p_fq });
    }
    return true;
}


export function fn_coverContains(p_map: EvCoverMap, p_src: string, p_fq: number): boolean {
    const v = p_map[p_src];
    if (v === undefined) return false;
    for (const r of v) {
        if (p_fq < r.lo) return false;          // ranges are sorted
        if (p_fq <= r.hi) return true;
    }
    return false;
}


/** the facts held across all sources (roster "fn") */
export function fn_coverCount(p_map: EvCoverMap): number {
    let n = 0;
    for (const v of Object.values(p_map))
        for (const r of v) n += r.hi - r.lo + 1;
    return n;
}


/** canonical "src:lo-hi,lo-hi;src2:..." text (digest input) */
export function fn_coverEncode(p_map: EvCoverMap): string {
    const parts: string[] = [];
    for (const src of Object.keys(p_map).sort()) {
        const v = p_map[src];
        if (v.length === 0) continue;
        const rs = v.map((r) => r.hi === r.lo ? `${r.lo}` : `${r.lo}-${r.hi}`);
        parts.push(`${src}:${rs.join(',')}`);
    }
    return parts.join(';');
}


/** 16-hex digest over encode() — the roster "fx" value */
export function fn_coverDigest(p_map: EvCoverMap): string {
    return fn_sha256Hex(fn_coverEncode(p_map)).slice(0, 16);
}


/** {"<src>": [[lo,hi], ...]} — the sys.facts.req "have" payload */
export function fn_coverHave(p_map: EvCoverMap): Record<string, [number, number][]> {
    const have: Record<string, [number, number][]> = {};
    for (const src of Object.keys(p_map).sort()) {
        const v = p_map[src];
        if (v.length === 0) continue;
        have[src] = v.map((r) => [r.lo, r.hi]);
    }
    return have;
}


/**
 * The fq values of `src` held in `p_map` that `p_have` lacks (fq order) —
 * the responder's send list for one source.
 */
export function fn_coverMissing(
    p_map: EvCoverMap, p_src: string, p_have: EvRange[] | undefined): number[] {
    const out: number[] = [];
    const v = p_map[p_src];
    if (v === undefined) return out;
    const hv = p_have ?? [];
    let h = 0;
    for (const r of v) {
        for (let fq = r.lo; fq <= r.hi; ++fq) {
            while (h < hv.length && hv[h].hi < fq) ++h;
            if (h < hv.length && fq >= hv[h].lo && fq <= hv[h].hi)
                continue;                       // the requester has it
            out.push(fq);
        }
    }
    return out;
}


/** parse a "have" object; null on a malformed entry */
export function fn_coverParseHave(p_have: unknown): EvCoverMap | null {
    if (p_have === null || typeof p_have !== 'object' || Array.isArray(p_have))
        return null;
    const out: EvCoverMap = {};
    for (const [src, ranges] of Object.entries(p_have as Record<string, unknown>)) {
        if (!Array.isArray(ranges)) return null;
        const list: EvRange[] = [];
        let prev = 0;
        for (const jr of ranges) {
            if (!Array.isArray(jr) || jr.length !== 2 ||
                typeof jr[0] !== 'number' || typeof jr[1] !== 'number') return null;
            const lo = Math.trunc(jr[0]);
            const hi = Math.trunc(jr[1]);
            if (lo < 1 || hi < lo || lo <= prev) return null;
            prev = hi;
            list.push({ lo, hi });
        }
        if (list.length > 0) out[src] = list;
    }
    return out;
}
