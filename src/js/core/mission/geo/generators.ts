/**
 * TASK-P4B-03 — mission generators: parameter sets -> generated items.
 *
 * Closed generator list (unknown type -> error): lawnmower,
 * expanding_square, orbit, transit, deliver, sector_split,
 * footprint_spacing. Pure functions on plain data — the same code runs in
 * the browser (GCS preview) and in Jest, and the C++ twin in de_comm must
 * produce identical output, so every position leaves rounded to 1e-7 deg
 * and every metre value to 0.01 (see geoCore.ts).
 *
 * Limits: at most GEO_MAX_ITEMS generated items per call (error above);
 * regions up to GEO_MAX_REGION_M across; lanes shorter than 2*accept are
 * dropped and reported in `warnings`.
 *
 * Lawnmower lane ids are GEOMETRIC: lane k is the k-th lane counted from
 * the polygon's reference edge (the longest edge, ties -> lowest vertex
 * index). The lanes are laid out centred across the polygon; the counting
 * side is the v-extreme nearest the reference edge midpoint — with the
 * default heading (the reference edge direction itself) that edge is a
 * boundary edge and lane0 sits right next to it. The flying order is
 * independent: the start corner + first-lane direction are the one of 4
 * options (v ascending/descending x first lane u-low/u-high end) closest
 * to `from`, ties -> lowest option index; `from` absent -> option 0.
 * Tags: lane<k>_a is the u-min end, lane<k>_b the u-max end.
 */

import {
    type LatLng,
    type Xy,
    fn_clipXy,
    fn_clipHalfPlaneUv,
    fn_footprintSpacing,
    fn_isConvex,
    fn_laneIntervals,
    fn_longestEdge,
    fn_polyToEnu,
    fn_project,
    fn_rotateToUv,
    fn_areaM2Xy,
    fn_centroidXy,
    fn_roundM,
    fn_uvToEnu,
} from './geoCore';

export type GenKind = 'takeoff' | 'wp' | 'loiter_turns' | 'loiter_time' | 'land';

/** one generated mission item; pos 'here' = the vehicle position when it runs. */
export interface GenItem {
    k: GenKind;
    pos: LatLng | 'here';
    alt: number;
    p?: { turns?: number; radius?: number; time?: number; accept?: number };
    tag: string;
}

/** one sector produced by sector_split. */
export interface GenSector {
    index: number;
    area_m2: number;
    centroid: LatLng;
    poly: LatLng[];
}

export type GenParams = Record<string, unknown>;

export interface GenResult {
    items: GenItem[];
    sectors: GenSector[];
    /** footprint_spacing result (null otherwise). */
    value: number | null;
    /** the method actually used by sector_split (grid may fall back). */
    method: 'strips' | 'grid' | null;
    note: string | null;
    warnings: string[];
}

export const GEO_MAX_ITEMS = 400;
export const GEO_MAX_REGION_M = 20000;
export const GEO_MIN_SPACING_M = 2;
export const GEO_DEFAULT_ACCEPT_M = 5;

/* ------------------------------------------------------------------ *
 *  P4B-01 — parameter contracts                                       *
 *                                                                     *
 *  The structural shape of each generator's params, so the validator  *
 *  can check a template's gen.params statically (required keys,       *
 *  literal-value shapes, unknown keys) without evaluating `${…}`      *
 *  expressions. This table is the single source of truth — the        *
 *  readers above must stay in sync with it.                           *
 * ------------------------------------------------------------------ */

export type GenParamShape = 'num' | 'pos' | 'poly' | 'str' | 'numlist';

export interface GenParamSpec {
    /** required parameter when true (absent = optional). */
    req?: boolean;
    shape: GenParamShape;
}

export const GEN_PARAMS: Record<string, Record<string, GenParamSpec>> = {
    lawnmower: {
        area: { req: true, shape: 'poly' },
        spacing: { req: true, shape: 'num' },
        alt: { req: true, shape: 'num' },
        from: { shape: 'pos' },
        heading: { shape: 'num' },
        accept: { shape: 'num' },
        skip_lanes: { shape: 'numlist' },
    },
    expanding_square: {
        center: { req: true, shape: 'pos' },
        step: { req: true, shape: 'num' },
        max_r: { req: true, shape: 'num' },
        alt: { req: true, shape: 'num' },
        heading: { req: true, shape: 'num' },
    },
    orbit: {
        center: { req: true, shape: 'pos' },
        r: { req: true, shape: 'num' },
        turns: { req: true, shape: 'num' },
        alt: { req: true, shape: 'num' },
    },
    transit: {
        to: { req: true, shape: 'pos' },
        alt: { req: true, shape: 'num' },
    },
    deliver: {
        to: { req: true, shape: 'pos' },
        transit_alt: { req: true, shape: 'num' },
        drop_alt: { req: true, shape: 'num' },
        hover_s: { req: true, shape: 'num' },
    },
    sector_split: {
        region: { req: true, shape: 'poly' },
        k: { req: true, shape: 'num' },
        method: { req: true, shape: 'str' },
        clip: { shape: 'poly' },
    },
    footprint_spacing: {
        alt: { req: true, shape: 'num' },
        hfov_deg: { req: true, shape: 'num' },
        overlap: { req: true, shape: 'num' },
    },
};

/**
 * Generators that produce helper results instead of a route — they are
 * not legal as a template `gen` body (sector_split feeds the allocator,
 * footprint_spacing is an expression function).
 */
export const GEN_NO_ROUTE: ReadonlySet<string> = new Set(['sector_split', 'footprint_spacing']);

/**
 * Generators whose route contains a `loiter_time` hold item — the only
 * anchor an approval-gated each_point action may use (P4B-09; 'deliver'
 * emits its `drop_hold` loiter_time).
 */
export const GEN_HAS_HOLD: ReadonlySet<string> = new Set(['deliver']);

/** fixed-iteration equal-area cut search (40 iters, ~1e-3 m^2 tolerance). */
const STRIP_ITERATIONS = 40;

/* ------------------------------------------------------------------ *
 *  Parameter readers — every error names the generator and the field  *
 * ------------------------------------------------------------------ */

function fn_reqNum(p_gen: string, p_params: GenParams, p_key: string): number {
    const v = p_params[p_key];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`${p_gen}: ${p_key} must be a number`);
    }
    return v;
}

function fn_optNum(p_gen: string, p_params: GenParams, p_key: string): number | undefined {
    const v = p_params[p_key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`${p_gen}: ${p_key} must be a number`);
    }
    return v;
}

function fn_isPos(v: unknown): v is LatLng {
    return Array.isArray(v) && v.length === 2
        && typeof v[0] === 'number' && Number.isFinite(v[0])
        && typeof v[1] === 'number' && Number.isFinite(v[1]);
}

function fn_reqPos(p_gen: string, p_params: GenParams, p_key: string): LatLng {
    const v = p_params[p_key];
    if (!fn_isPos(v)) throw new Error(`${p_gen}: ${p_key} must be a [lat, lng]`);
    return [v[0], v[1]];
}

function fn_optPos(p_gen: string, p_params: GenParams, p_key: string): LatLng | undefined {
    const v = p_params[p_key];
    if (v === undefined || v === null) return undefined;
    if (!fn_isPos(v)) throw new Error(`${p_gen}: ${p_key} must be a [lat, lng]`);
    return [v[0], v[1]];
}

function fn_isPoly(v: unknown): v is LatLng[] {
    return Array.isArray(v) && v.length >= 1 && v.every(fn_isPos);
}

function fn_reqPoly(p_gen: string, p_params: GenParams, p_key: string): LatLng[] {
    const v = p_params[p_key];
    if (!fn_isPoly(v) || v.length < 3) {
        throw new Error(`${p_gen}: ${p_key} must be a polygon of >= 3 [lat, lng] points`);
    }
    return v.map((p) => [p[0], p[1]] as LatLng);
}

function fn_optPoly(p_gen: string, p_params: GenParams, p_key: string): LatLng[] | undefined {
    const v = p_params[p_key];
    if (v === undefined || v === null) return undefined;
    if (!fn_isPoly(v) || v.length < 3) {
        throw new Error(`${p_gen}: ${p_key} must be a polygon of >= 3 [lat, lng] points`);
    }
    return v.map((p) => [p[0], p[1]] as LatLng);
}

function fn_numList(p_gen: string, p_params: GenParams, p_key: string): number[] {
    const v = p_params[p_key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        throw new Error(`${p_gen}: ${p_key} must be a list of numbers`);
    }
    return v as number[];
}

function fn_reqStr(p_gen: string, p_params: GenParams, p_key: string): string {
    const v = p_params[p_key];
    if (typeof v !== 'string') throw new Error(`${p_gen}: ${p_key} must be a string`);
    return v;
}

function fn_emptyResult(): GenResult {
    return { items: [], sectors: [], value: null, method: null, note: null, warnings: [] };
}

/** max pairwise distance of an ENU ring (region size limit). Exported for
 *  the validator's op-area span check (P4B-01). */
export function fn_spanM(p_pts: Xy[]): number {
    let span = 0;
    for (let i = 0; i < p_pts.length; ++i) {
        for (let j = i + 1; j < p_pts.length; ++j) {
            const d = Math.hypot(p_pts[i][0] - p_pts[j][0], p_pts[i][1] - p_pts[j][1]);
            if (d > span) span = d;
        }
    }
    return span;
}

const DEG = Math.PI / 180;

function fn_normHeading(p_deg: number): number {
    return ((p_deg % 360) + 360) % 360;
}

/* ------------------------------------------------------------------ *
 *  lawnmower                                                          *
 * ------------------------------------------------------------------ */

interface Lane {
    /** geometric id: k-th lane counted from the reference-edge side. */
    id: number;
    /** lane line offset (v coordinate of the lane). */
    v: number;
    /** clip interval along the lane, u_min..u_max. */
    u1: number;
    u2: number;
}

function fn_genLawnmower(p_params: GenParams): GenResult {
    const G = 'lawnmower';
    const area = fn_reqPoly(G, p_params, 'area');
    const spacing = fn_reqNum(G, p_params, 'spacing');
    const alt = fn_reqNum(G, p_params, 'alt');
    const from = fn_optPos(G, p_params, 'from');
    const heading = fn_optNum(G, p_params, 'heading');
    const accept = fn_optNum(G, p_params, 'accept') ?? GEO_DEFAULT_ACCEPT_M;
    const skip = fn_numList(G, p_params, 'skip_lanes');

    if (!fn_isConvex(area)) {
        throw new Error('lawnmower: area must be a convex polygon');
    }
    if (!(spacing >= GEO_MIN_SPACING_M)) {
        throw new Error('lawnmower: spacing must be >= 2');
    }
    if (!(accept > 0)) {
        throw new Error('lawnmower: accept must be > 0');
    }
    const { proj, pts } = fn_polyToEnu(area);
    if (fn_spanM(pts) > GEO_MAX_REGION_M) {
        throw new Error('lawnmower: region larger than 20 km');
    }

    const edge = fn_longestEdge(pts);
    const headingDeg = heading === undefined ? edge.dirDeg : fn_normHeading(heading);
    const { uv, uHat, vHat } = fn_rotateToUv(pts, headingDeg);
    const refV = edge.mid[0] * vHat[0] + edge.mid[1] * vHat[1];

    let vMin = Infinity;
    let vMax = -Infinity;
    for (const p of uv) {
        if (p[1] < vMin) vMin = p[1];
        if (p[1] > vMax) vMax = p[1];
    }
    const span = vMax - vMin;
    const laneCount = Math.max(1, Math.ceil(span / spacing - 1e-9));
    const v0 = vMin + (span - (laneCount - 1) * spacing) / 2;
    const idsFromLow = refV <= (vMin + vMax) / 2;

    const lanes: Lane[] = [];
    const warnings: string[] = [];
    for (let j = 0; j < laneCount; ++j) {
        const v = v0 + j * spacing;
        const id = idsFromLow ? j : laneCount - 1 - j;
        const intervals = fn_laneIntervals(uv, v);
        if (intervals.length === 0) continue;
        const u1 = intervals[0][0];
        const u2 = intervals[0][1];
        if (u2 - u1 < 2 * accept) {
            warnings.push(`lane${id} dropped: shorter than 2*accept`);
            continue;
        }
        lanes.push({ id, v, u1, u2 });
    }

    // lanes are v-ascending; geometric ids are fixed before skip_lanes
    const flyLanes = lanes.filter((l) => !skip.includes(l.id));
    const res = fn_emptyResult();
    res.warnings = warnings;
    if (flyLanes.length === 0) return res;

    // 4 start options: bit1 = start on the high-v side, bit0 = first lane
    // flown from its u-max ('b') end. Closest to `from` wins, ties -> lowest.
    const fromXy = from === undefined ? null : proj.toEnu(from);
    let best = 0;
    let bestD = Infinity;
    for (let opt = 0; opt < 4; ++opt) {
        const firstLane = (opt & 2) !== 0 ? flyLanes[flyLanes.length - 1] : flyLanes[0];
        const startU = (opt & 1) !== 0 ? firstLane.u2 : firstLane.u1;
        const startXy = fn_uvToEnu([startU, firstLane.v], uHat, vHat);
        const d = fromXy === null ? 0 : Math.hypot(startXy[0] - fromXy[0], startXy[1] - fromXy[1]);
        if (d < bestD) {
            bestD = d;
            best = opt;
        }
    }
    const ordered = (best & 2) !== 0 ? [...flyLanes].reverse() : flyLanes;
    let aFirst = (best & 1) === 0;

    const uvToLla = (u: number, v: number): LatLng => proj.toLla(fn_uvToEnu([u, v], uHat, vHat));
    const laneEnd = (lane: Lane, end: 'a' | 'b'): GenItem => ({
        k: 'wp',
        pos: uvToLla(end === 'a' ? lane.u1 : lane.u2, lane.v),
        alt: fn_roundM(alt),
        p: { accept: fn_roundM(accept) },
        tag: `lane${lane.id}_${end}`,
    });
    for (const lane of ordered) {
        res.items.push(laneEnd(lane, aFirst ? 'a' : 'b'));
        res.items.push(laneEnd(lane, aFirst ? 'b' : 'a'));
        aFirst = !aFirst;
    }
    if (res.items.length > GEO_MAX_ITEMS) {
        throw new Error('lawnmower: more than 400 items');
    }
    return res;
}

/* ------------------------------------------------------------------ *
 *  expanding_square                                                   *
 * ------------------------------------------------------------------ */

function fn_genExpandingSquare(p_params: GenParams): GenResult {
    const G = 'expanding_square';
    const center = fn_reqPos(G, p_params, 'center');
    const step = fn_reqNum(G, p_params, 'step');
    const maxR = fn_reqNum(G, p_params, 'max_r');
    const alt = fn_reqNum(G, p_params, 'alt');
    const heading = fn_reqNum(G, p_params, 'heading');

    if (!(step > 0)) throw new Error('expanding_square: step must be > 0');
    if (!(maxR >= 0)) throw new Error('expanding_square: max_r must be >= 0');

    const proj = fn_project(center);
    const h0 = fn_normHeading(heading);
    const res = fn_emptyResult();
    let x = 0;
    let y = 0;
    // legs 1,1,2,2,3,3.. x step, turning +90 deg each leg; the waypoint that
    // first exceeds max_r is emitted, then the pattern stops
    for (let i = 0; ; ++i) {
        const len = (Math.floor(i / 2) + 1) * step;
        const dir = (h0 + 90 * (i % 4)) * DEG;
        x += len * Math.sin(dir);
        y += len * Math.cos(dir);
        const r = Math.hypot(x, y);
        res.items.push({ k: 'wp', pos: proj.toLla([x, y]), alt: fn_roundM(alt), tag: `leg${i + 1}` });
        if (r > maxR) break;
        if (res.items.length >= GEO_MAX_ITEMS) {
            throw new Error('expanding_square: more than 400 items');
        }
    }
    return res;
}

/* ------------------------------------------------------------------ *
 *  orbit / transit / deliver                                          *
 * ------------------------------------------------------------------ */

function fn_genOrbit(p_params: GenParams): GenResult {
    const G = 'orbit';
    const center = fn_reqPos(G, p_params, 'center');
    const r = fn_reqNum(G, p_params, 'r');
    const turns = fn_reqNum(G, p_params, 'turns');
    const alt = fn_reqNum(G, p_params, 'alt');

    if (!(r > 0)) throw new Error('orbit: r must be > 0');
    if (!Number.isInteger(turns) || turns < 1 || turns > 20) {
        throw new Error('orbit: turns must be an integer in 1..20');
    }

    const res = fn_emptyResult();
    const proj = fn_project(center);
    // entry = the point on the circle due north of the centre (no `from`
    // param, so the entry point is fixed geometrically)
    res.items = [
        { k: 'wp', pos: proj.toLla([0, r]), alt: fn_roundM(alt), tag: 'entry' },
        { k: 'loiter_turns', pos: center, alt: fn_roundM(alt), p: { turns, radius: fn_roundM(r) }, tag: 'orbit' },
    ];
    return res;
}

function fn_transitItems(p_to: LatLng, p_alt: number): GenItem[] {
    return [
        { k: 'wp', pos: 'here', alt: fn_roundM(p_alt), tag: 'climb_first' },
        { k: 'wp', pos: p_to, alt: fn_roundM(p_alt), tag: 'dest' },
    ];
}

function fn_genTransit(p_params: GenParams): GenResult {
    const to = fn_reqPos('transit', p_params, 'to');
    const alt = fn_reqNum('transit', p_params, 'alt');
    const res = fn_emptyResult();
    res.items = fn_transitItems(to, alt);
    return res;
}

function fn_genDeliver(p_params: GenParams): GenResult {
    const G = 'deliver';
    const to = fn_reqPos(G, p_params, 'to');
    const transitAlt = fn_reqNum(G, p_params, 'transit_alt');
    const dropAlt = fn_reqNum(G, p_params, 'drop_alt');
    const hoverS = fn_reqNum(G, p_params, 'hover_s');

    const res = fn_emptyResult();
    res.items = [
        ...fn_transitItems(to, transitAlt),
        { k: 'wp', pos: to, alt: fn_roundM(dropAlt), tag: 'drop' },
        { k: 'loiter_time', pos: to, alt: fn_roundM(dropAlt), p: { time: fn_roundM(hoverS) }, tag: 'drop_hold' },
        { k: 'wp', pos: to, alt: fn_roundM(transitAlt), tag: 'climb' },
    ];
    return res;
}

/* ------------------------------------------------------------------ *
 *  sector_split                                                       *
 * ------------------------------------------------------------------ */

function fn_uvBounds(p_polyUv: Xy[], p_axis: 0 | 1): [number, number] {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of p_polyUv) {
        if (p[p_axis] < lo) lo = p[p_axis];
        if (p[p_axis] > hi) hi = p[p_axis];
    }
    return [lo, hi];
}

/**
 * p_bands-1 cut offsets splitting a UV ring into p_bands bands of equal
 * area along p_axis. Each cut is found by an independent fixed 40-iteration
 * binary search on [lo, hi] for area(axis <= cut) = i·total/bands — no
 * early exit, so both twins walk the identical search path.
 */
function fn_equalAreaCuts(p_polyUv: Xy[], p_axis: 0 | 1, p_bands: number): number[] {
    const total = fn_areaM2Xy(p_polyUv);
    const [lo0, hi0] = fn_uvBounds(p_polyUv, p_axis);
    const cuts: number[] = [];
    for (let i = 1; i < p_bands; ++i) {
        const target = (total * i) / p_bands;
        let lo = lo0;
        let hi = hi0;
        for (let it = 0; it < STRIP_ITERATIONS; ++it) {
            const mid = (lo + hi) / 2;
            const a = fn_areaM2Xy(fn_clipHalfPlaneUv(p_polyUv, p_axis, mid, true));
            if (a < target) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        cuts.push((lo + hi) / 2);
    }
    return cuts;
}

/** split a UV ring into bands between the sorted cuts on p_axis. */
function fn_bandsUv(p_polyUv: Xy[], p_axis: 0 | 1, p_cuts: number[]): Xy[][] {
    const out: Xy[][] = [];
    for (let i = 0; i <= p_cuts.length; ++i) {
        let band = p_polyUv;
        if (i < p_cuts.length) {
            band = fn_clipHalfPlaneUv(band, p_axis, p_cuts[i], true);
        }
        if (i > 0) {
            band = fn_clipHalfPlaneUv(band, p_axis, p_cuts[i - 1], false);
        }
        out.push(band);
    }
    return out;
}

interface SectorUv {
    polyUv: Xy[];
    cU: number;
    cV: number;
    /** band index along the split axis (v-ascending by construction). */
    o1: number;
    /** cell index inside its band (u-ascending; 0 for strips). */
    o2: number;
}

function fn_genSectorSplit(p_params: GenParams): GenResult {
    const G = 'sector_split';
    const region = fn_reqPoly(G, p_params, 'region');
    const k = fn_reqNum(G, p_params, 'k');
    const method = fn_reqStr(G, p_params, 'method');
    const clip = fn_optPoly(G, p_params, 'clip');

    if (!fn_isConvex(region)) {
        throw new Error('sector_split: region must be a convex polygon');
    }
    if (method !== 'strips' && method !== 'grid') {
        throw new Error("sector_split: method must be 'strips' or 'grid'");
    }
    if (!Number.isInteger(k) || k < 1 || k > GEO_MAX_ITEMS) {
        throw new Error('sector_split: k must be an integer in 1..400');
    }
    const { proj, pts } = fn_polyToEnu(region);
    if (fn_spanM(pts) > GEO_MAX_REGION_M) {
        throw new Error('sector_split: region larger than 20 km');
    }

    let poly = pts;
    if (clip !== undefined) {
        if (!fn_isConvex(clip)) {
            throw new Error('sector_split: clip must be a convex polygon');
        }
        poly = fn_clipXy(pts, clip.map(proj.toEnu));
        if (poly.length < 3) {
            throw new Error('sector_split: empty region/clip intersection');
        }
    }
    if (!(fn_areaM2Xy(poly) > 0)) {
        throw new Error('sector_split: region has zero area');
    }

    // the split frame: u along the longest edge, v across it
    const edge = fn_longestEdge(poly);
    const { uv, uHat, vHat } = fn_rotateToUv(poly, edge.dirDeg);

    let methodEff: 'strips' | 'grid' = method;
    let note: string | null = null;
    let rows = 1;
    let cols = k;
    if (method === 'grid' && k > 1) {
        rows = Math.floor(Math.sqrt(k));
        while (rows > 1 && k % rows !== 0) --rows;
        cols = k / rows;
        if (rows === 1) {
            methodEff = 'strips';
            note = 'k is prime -> strips';
        }
    }

    const cellsUv: SectorUv[] = [];
    if (methodEff === 'strips') {
        let row = 0;
        for (const band of fn_bandsUv(uv, 1, fn_equalAreaCuts(uv, 1, k))) {
            const c = fn_centroidXy(band);
            cellsUv.push({ polyUv: band, cU: c[0], cV: c[1], o1: row, o2: 0 });
            ++row;
        }
    } else {
        let row = 0;
        for (const band of fn_bandsUv(uv, 1, fn_equalAreaCuts(uv, 1, rows))) {
            let col = 0;
            for (const cell of fn_bandsUv(band, 0, fn_equalAreaCuts(band, 0, cols))) {
                const c = fn_centroidXy(cell);
                cellsUv.push({ polyUv: cell, cU: c[0], cV: c[1], o1: row, o2: col });
                ++col;
            }
            ++row;
        }
    }

    // sectors ordered by the centroid projected on the split axis (v)
    // ascending: band v-ranges are disjoint and ascending by construction,
    // so (o1, o2) is that order without float-tie fragility in grid rows
    cellsUv.sort((a, b) => (a.o1 - b.o1) || (a.o2 - b.o2));

    const res = fn_emptyResult();
    res.method = methodEff;
    res.note = note;
    const uvToLla = (p: Xy): LatLng => proj.toLla(fn_uvToEnu(p, uHat, vHat));
    res.sectors = cellsUv.map((cell, index) => ({
        index,
        area_m2: fn_roundM(fn_areaM2Xy(cell.polyUv)),
        centroid: uvToLla([cell.cU, cell.cV]),
        poly: cell.polyUv.map(uvToLla),
    }));
    return res;
}

/* ------------------------------------------------------------------ *
 *  dispatch                                                           *
 * ------------------------------------------------------------------ */

/**
 * Run a generator by name. Throws Error on unknown types, bad parameters
 * and violated limits — every error message is stable for conformance.
 */
export function fn_generate(p_type: string, p_params: GenParams): GenResult {
    switch (p_type) {
        case 'lawnmower': return fn_genLawnmower(p_params);
        case 'expanding_square': return fn_genExpandingSquare(p_params);
        case 'orbit': return fn_genOrbit(p_params);
        case 'transit': return fn_genTransit(p_params);
        case 'deliver': return fn_genDeliver(p_params);
        case 'sector_split': return fn_genSectorSplit(p_params);
        case 'footprint_spacing': {
            const res = fn_emptyResult();
            res.value = fn_footprintSpacing(
                fn_reqNum('footprint_spacing', p_params, 'alt'),
                fn_reqNum('footprint_spacing', p_params, 'hfov_deg'),
                fn_reqNum('footprint_spacing', p_params, 'overlap'),
            );
            return res;
        }
        default:
            throw new Error(`unknown generator '${p_type}'`);
    }
}
