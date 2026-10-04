/**
 * TASK-P4B-05 — the pure allocation assignment step.
 *
 * Given the bid set a coordinator (GCS or vehicle) has collected for one
 * allocation instance plus the template's evaluated `allocate` fields, it
 * produces the deterministic `sys.alloc.assign` body every participant
 * must agree on:
 *
 *   1. bids are sorted by party id ascending (the input order never
 *      matters);
 *   2. up to `n = min(max_n, bids)` bidders are selected, ranked by
 *        idle first, then lower current priority, then higher battery,
 *        then party id ascending;
 *   3. the effective region (region ∩ clip) is split into n sectors by
 *      the existing `sector_split` generator;
 *   4. pair cost = bidder position to the nearest sector corner in
 *      centi-metres (fn_dist is already rounded to 0.01 m);
 *   5. a Hungarian/Munkres pass picks the minimum-cost matching;
 *   6. remaining ties resolve deterministically towards lower sector
 *      index for lower party ids (each matrix cell carries a tiny
 *      secondary term -(i+1)(j+1), so among equal-cost matchings the
 *      party-sorted bidder rows pair with the ascending sector order);
 *   7. P4B-07 — when alt_layers.count is declared, sector j takes the
 *      j-th FREE layer: 0..count-1 minus the role-reserved layers
 *      (`reserved`) minus every bidder's `al_used` (the layers it sees
 *      in use by other alive vehicles). Fewer free layers than n
 *      shrinks the assignment (`layer_limit` in the output; the caller
 *      journals ALLOC_LAYER_LIMIT). Without alt_layers.count the
 *      sector index stays the layer index (base + j * step).
 *
 * The C++ twin (de_comm src/de_mission_supervisor/alloc/alloc_assign.cpp)
 * implements the identical algorithm; alloc_vectors.json pins both.
 *
 * The module is pure: no session/DOM imports, no timers — the vehicle
 * state machine and the GCS coordinator supply bids and timers.
 */

import { fn_clipConvex, fn_dist, LatLng } from '../geo/geoCore';
import { fn_generate } from '../geo/generators';
import { fn_canonicalJson } from '../canonicalJson';
import { fn_sha256Hex } from '../sha256';

/** one bid row of sys.alloc.bid (aid/t live on the envelope/entry, not here). */
export interface AllocBid {
    /** bidder party id — wire `party`. */
    party: string;
    /** bidder position [lat,lng] or [lat,lng,alt]; null/absent = unknown — wire `pos`. */
    pos: unknown;
    /** battery percent; null or < 0 = unknown — wire `bat`. */
    bat: unknown;
    /** priority of the bidder's active mission (0 when idle) — wire `cur_prio`. */
    cur_prio: unknown;
    /** true when the bidder has no active mission — wire `idle`. */
    idle: unknown;
    /** P4B-07 — altitude-layer indexes the bidder sees in use by other
     *  alive vehicles (their roster `al`); absent = none seen — wire `al_used`. */
    al_used?: unknown;
}

/** the evaluated `allocate` block the assignment runs on. */
export interface AllocInput {
    bids: AllocBid[];
    /** evaluated allocate.region (convex polygon, lat/lng ring). */
    region: LatLng[];
    /** optional evaluated allocate.clip. */
    clip?: LatLng[] | null;
    /** allocate.split — 'strips' | 'grid'. */
    split: string;
    /** allocate.max_n. */
    max_n: number;
    /** package alt_layers {base, step, count?} — `count` (P4B-07) turns
     *  the free-layer filter on; without it sector index j stays layer j. */
    alt_layers?: { base?: unknown; step?: unknown; count?: unknown } | null;
    /** P4B-07 — role-reserved layer indexes (the op roles' `layer`
     *  fields); allocation never assigns one — wire `reserved`. */
    reserved?: unknown;
}

/** one sector entry of the emitted assign payload. */
export interface AllocSectorRow {
    index: number;
    poly: LatLng[];
    party: string;
    layer: number;
    layer_alt: number;
}

/** the deterministic part of sys.alloc.assign (aid/prec/coord are envelope fields). */
export interface AllocAssignment {
    /** selected parties, party-id ascending (the cost-matrix row order). */
    bidset: string[];
    /** sha256-16 of canonicalJson({bidset, region, sectors}). */
    bidset_hash: string;
    /** the effective split region (region ∩ clip) in lat/lng. */
    region: LatLng[];
    sectors: AllocSectorRow[];
    /** P4B-07 — present when the free-layer count shrank the assignment
     *  below the wanted n (the caller journals ALLOC_LAYER_LIMIT). */
    layer_limit?: { wanted: number; free: number };
}

export interface AllocResult {
    ok: boolean;
    error?: string;
    assign?: AllocAssignment;
}

/* ------------------------------------------------------------------ *
 *  deterministic constants (must match the C++ twin)                  *
 * ------------------------------------------------------------------ */

/** cost of a bidder without a usable position: 1e7 m in centi-metres. */
const C_POSLESS_COST_CM = 1e9;
/** secondary tie-break weight: (i+1)*(j+1) <= n*n << C_TIE_DIVISOR. */
const C_TIE_DIVISOR = 1e6;
/** bidset_hash = first 16 hex chars of the sha256. */
const C_HASH_LEN = 16;

function fn_num(p_v: unknown, p_fallback: number): number {
    return (typeof p_v === 'number' && Number.isFinite(p_v)) ? p_v : p_fallback;
}

/** bidder rank for the selection pass — lower tuple wins. */
function fn_bidRankKey(p_bid: AllocBid): [number, number, number, string] {
    const idle = p_bid.idle === true ? 0 : 1;
    const prio = fn_num(p_bid.cur_prio, 0);
    // higher battery wins -> negate so ascending order is better
    const bat = -fn_num(p_bid.bat, -1);
    const party = typeof p_bid.party === 'string' ? p_bid.party : '';
    return [idle, prio, bat, party];
}

function fn_partyCmp(p_a: string, p_b: string): number {
    return p_a < p_b ? -1 : p_a > p_b ? 1 : 0;
}

/** bidder position -> LatLng or null (pos may be [lat,lng] or [lat,lng,alt]). */
function fn_bidPos(p_bid: AllocBid): LatLng | null {
    const pos = p_bid.pos;
    if (!Array.isArray(pos) || pos.length < 2) return null;
    if (typeof pos[0] !== 'number' || typeof pos[1] !== 'number') return null;
    return [pos[0], pos[1]];
}

/** one layer-index list member: a valid index is an integer in 0..count-1. */
function fn_layerIndex(p_v: unknown, p_count: number): number {
    return (typeof p_v === 'number' && Number.isInteger(p_v) && p_v >= 0 && p_v < p_count)
        ? p_v : -1;
}

/**
 * P4B-07 — the ascending free-layer list: 0..count-1 minus the reserved
 * layers minus every layer any bid reports in use (`al_used` — the layers
 * the bidder sees on other alive vehicles, so every coordinator works on
 * the same snapshot). `bids` is the full party-sorted set — a layer is
 * excluded even when its holder never made the selection cut.
 */
function fn_freeLayers(p_count: number, p_reserved: unknown, p_bids: AllocBid[]): number[] {
    const taken = new Set<number>();
    if (Array.isArray(p_reserved)) {
        for (const v of p_reserved) {
            const i = fn_layerIndex(v, p_count);
            if (i >= 0) taken.add(i);
        }
    }
    for (const bid of p_bids) {
        if (!Array.isArray(bid.al_used)) continue;
        for (const v of bid.al_used) {
            const i = fn_layerIndex(v, p_count);
            if (i >= 0) taken.add(i);
        }
    }
    const free: number[] = [];
    for (let i = 0; i < p_count; ++i) {
        if (!taken.has(i)) free.push(i);
    }
    return free;
}

/**
 * Hungarian (Munkres) minimum-cost matching on a square n x n integer
 * matrix. Returns sigma[i] = column assigned to row i. The classic
 * potentials implementation — deterministic because every comparison is
 * strict and all arithmetic is exact integer math.
 */
function fn_munkres(p_cost: number[][]): number[] {
    const n = p_cost.length;
    // 1-indexed potentials/matching (u rows, v cols, p col->row, way)
    const u = new Array<number>(n + 1).fill(0);
    const v = new Array<number>(n + 1).fill(0);
    const p = new Array<number>(n + 1).fill(0);
    const way = new Array<number>(n + 1).fill(0);
    for (let i = 1; i <= n; ++i) {
        p[0] = i;
        let j0 = 0;
        const minv = new Array<number>(n + 1).fill(Infinity);
        const used = new Array<boolean>(n + 1).fill(false);
        do {
            used[j0] = true;
            const i0 = p[j0];
            let delta = Infinity;
            let j1 = 0;
            for (let j = 1; j <= n; ++j) {
                if (used[j]) continue;
                const cur = p_cost[i0 - 1][j - 1] - u[i0] - v[j];
                if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
                if (minv[j] < delta) { delta = minv[j]; j1 = j; }
            }
            for (let j = 0; j <= n; ++j) {
                if (used[j]) { u[p[j]] += delta; v[j] -= delta; }
                else minv[j] -= delta;
            }
            j0 = j1;
        } while (p[j0] !== 0);
        do {
            const j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
        } while (j0 !== 0);
    }
    const sigma = new Array<number>(n).fill(0);
    for (let j = 1; j <= n; ++j) if (p[j] !== 0) sigma[p[j] - 1] = j - 1;
    return sigma;
}

/**
 * Run the deterministic assignment. Returns {ok:false, error} for bad
 * input (same message text the C++ twin / the generator produce) —
 * callers treat that as "cannot coordinate", not as a crash.
 */
export function fn_allocAssign(p_in: AllocInput): AllocResult {
    try {
        const bids = (Array.isArray(p_in.bids) ? p_in.bids.slice() : [])
            .filter((b) => b !== null && typeof b === 'object' && typeof b.party === 'string' && b.party !== '');
        if (bids.length === 0) return { ok: false, error: 'alloc: no bids' };
        bids.sort((a, b) => fn_partyCmp(a.party, b.party));

        const maxN = p_in.max_n;
        if (!Number.isInteger(maxN) || (maxN as number) < 1) {
            return { ok: false, error: 'alloc: max_n must be a positive integer' };
        }
        if (p_in.split !== 'strips' && p_in.split !== 'grid') {
            return { ok: false, error: "alloc: split must be 'strips' or 'grid'" };
        }
        // P4B-07: with a declared layer count, only the free layers may
        // be handed out — n shrinks to the free count and the caller
        // journals the reduction (layer_limit below)
        const count = (p_in.alt_layers !== null && p_in.alt_layers !== undefined
            && Number.isInteger(p_in.alt_layers.count) && (p_in.alt_layers.count as number) > 0)
            ? p_in.alt_layers.count as number : 0;
        const free = (count > 0) ? fn_freeLayers(count, p_in.reserved, bids) : null;
        const wanted = Math.min(maxN as number, bids.length);
        const n = (free !== null) ? Math.min(wanted, free.length) : wanted;
        if (n < 1) return { ok: false, error: 'alloc: no free altitude layers' };

        // 1) select the n best bidders, then restore party order for the
        //    cost-matrix rows (the bidset order is part of the contract)
        const ranked = bids.slice()
            .sort((a, b) => {
                const ka = fn_bidRankKey(a);
                const kb = fn_bidRankKey(b);
                return (ka[0] - kb[0]) || (ka[1] - kb[1]) || (ka[2] - kb[2])
                    || fn_partyCmp(ka[3], kb[3]);
            })
            .slice(0, n)
            .sort((a, b) => fn_partyCmp(a.party, b.party));
        const bidset = ranked.map((b) => b.party);

        // 2) split the effective region (the generator validates region,
        //    clip and k and throws its stable messages)
        const gen = fn_generate('sector_split', {
            region: p_in.region,
            k: n,
            method: p_in.split,
            clip: (p_in.clip === null) ? undefined : p_in.clip,
        });
        const region: LatLng[] = (p_in.clip === undefined || p_in.clip === null)
            ? p_in.region.slice()
            : fn_clipConvex(p_in.region, p_in.clip);

        // 3) cost matrix: packed = cost_cm * C_TIE_DIVISOR - (i+1)(j+1)
        const cost: number[][] = ranked.map((bid) => {
            const pos = fn_bidPos(bid);
            return gen.sectors.map((sector) => {
                let cm = C_POSLESS_COST_CM;
                if (pos !== null) {
                    cm = C_POSLESS_COST_CM;
                    for (const vertex of sector.poly) {
                        const dCm = Math.round(fn_dist(pos, vertex) * 100);
                        if (dCm < cm) cm = dCm;
                    }
                }
                return cm;
            });
        });
        for (let i = 0; i < n; ++i) {
            for (let j = 0; j < n; ++j) {
                cost[i][j] = cost[i][j] * C_TIE_DIVISOR - (i + 1) * (j + 1);
            }
        }

        // 4) minimum-cost matching -> sector j gets bidder sigma^-1(j)
        const sigma = fn_munkres(cost);
        const base = fn_num(p_in.alt_layers?.base, 0);
        const step = fn_num(p_in.alt_layers?.step, 0);
        const sectors: AllocSectorRow[] = gen.sectors.map((sector, j) => {
            const i = sigma.indexOf(j);
            const layer = (free !== null) ? free[j] : j;
            return {
                index: j,
                poly: sector.poly,
                party: ranked[i].party,
                layer,
                layer_alt: base + layer * step,
            };
        });

        const assign: AllocAssignment = {
            bidset,
            bidset_hash: fn_sha256Hex(fn_canonicalJson({ bidset, region, sectors })).substr(0, C_HASH_LEN),
            region,
            sectors,
        };
        if (free !== null && n < wanted) {
            assign.layer_limit = { wanted, free: free.length };
        }
        return { ok: true, assign };
    } catch (e) {
        return { ok: false, error: (e instanceof Error) ? e.message : String(e) };
    }
}
