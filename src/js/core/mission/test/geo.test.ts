/**
 * TASK-P4B-03 — geo core + generator conformance suite.
 *
 * `__fixtures__/geo_vectors.json` is the contract shared with the C++
 * twin (de_comm src/de_mission_supervisor/geo/): identical calls must
 * produce identical output — lat/lng rounded to 1e-7 deg, metres to
 * 0.01. Each case is either a core `call` (named function + args) or a
 * `gen` (generator name + params); `expect` holds the exact result and
 * `error` the exact thrown message.
 *
 * Regenerate the expected values deliberately — never automatically:
 *
 *     UPDATE_GEO=1 CI=true npm test -- --watchAll=false geo
 */

import vectors from './__fixtures__/geo_vectors.json';
import {
    fn_project,
    fn_toEnu,
    fn_toLla,
    fn_dist,
    fn_bearing,
    fn_offset,
    fn_areaM2,
    fn_centroid,
    fn_contains,
    fn_clipConvex,
    fn_squareAround,
    fn_circlePoly,
    fn_footprintSpacing,
    fn_isConvex,
    LatLng,
} from '../geo/geoCore';
import { fn_generate, GenParams } from '../geo/generators';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and worldModel.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare function require(id: string): { writeFileSync(path: string, data: string): void };
declare const process: { env: Record<string, string | undefined> };
declare const __dirname: string;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeCloseTo(expected: number, digits?: number): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeUndefined(): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

const UPDATE_GEO = process.env.UPDATE_GEO === '1';

interface GeoCase {
    name: string;
    call?: string;
    args?: Record<string, unknown>;
    gen?: string;
    params?: GenParams;
}

/* ------------------------------------------------------------------ *
 *  Shared inputs                                                      *
 * ------------------------------------------------------------------ */

// ~222 x 193 m rectangle (dlat .002, dlng .002 at lat 30); longest edges
// are the N-S ones (index 1), so the default heading is 0 deg.
const SQ200: LatLng[] = [[30, 31], [30.002, 31], [30.002, 31.002], [30, 31.002]];
// ~334 x 193 m rectangle for sector splits.
const RECT: LatLng[] = [[30, 31], [30.003, 31], [30.003, 31.002], [30, 31.002]];
const TRI: LatLng[] = [[30, 31], [30.002, 31], [30, 31.002]];
const CONCAVE: LatLng[] = [[30, 31], [30.002, 31], [30.002, 31.001],
    [30.001, 31.001], [30.001, 31.002], [30, 31.002]];
const DEGEN: LatLng[] = [[30, 31], [30.001, 31.0005], [30.002, 31.001]];
const BIG: LatLng[] = [[30, 31], [30.2, 31], [30.2, 31.2], [30, 31.2]];
// ~445 x 482 m — spacing 2 gives 223 lanes = 446 items (> 400).
const WIDE: LatLng[] = [[30, 31], [30.005, 31], [30.005, 31.004], [30, 31.004]];

/* ------------------------------------------------------------------ *
 *  Vector cases                                                       *
 * ------------------------------------------------------------------ */

const CASES: GeoCase[] = [
    // ---- projection -------------------------------------------------
    { name: 'to_enu: point east of ref', call: 'to_enu',
        args: { p: [30, 31.001], ref: [30, 31] } },
    { name: 'to_enu: NE point at lat 60', call: 'to_enu',
        args: { p: [60.001, 30.001], ref: [60, 30] } },
    { name: 'to_lla: inverse of to_enu input', call: 'to_lla',
        args: { x: 96.31, y: 111.19, ref: [30, 31] } },
    { name: 'roundtrip: enu->lla returns the input', call: 'roundtrip',
        args: { p: [30.000777, 31.001234], ref: [30, 31] } },
    { name: 'roundtrip: far within region', call: 'roundtrip',
        args: { p: [30.089, 30.912], ref: [30, 31] } },

    // ---- spherical helpers ------------------------------------------
    { name: 'dist: 1 deg of latitude', call: 'dist',
        args: { a: [30, 31], b: [31, 31] } },
    { name: 'dist: identical points', call: 'dist',
        args: { a: [30.123456, 31.654321], b: [30.123456, 31.654321] } },
    { name: 'dist: NE diagonal', call: 'dist',
        args: { a: [30, 31], b: [30.001, 31.001] } },
    { name: 'bearing: due north', call: 'bearing',
        args: { a: [30, 31], b: [31, 31] } },
    { name: 'bearing: due east', call: 'bearing',
        args: { a: [30, 31], b: [30, 32] } },
    { name: 'bearing: south-west', call: 'bearing',
        args: { a: [30, 31], b: [29.999, 30.999] } },
    { name: 'offset: 100 m north', call: 'offset',
        args: { p: [30, 31], brg: 0, d: 100 } },
    { name: 'offset: 100 m at 45 deg', call: 'offset',
        args: { p: [30, 31], brg: 45, d: 100 } },
    { name: 'offset: zero distance', call: 'offset',
        args: { p: [30.5, 31.25], brg: 270, d: 0 } },
    { name: 'offset: across the antimeridian', call: 'offset',
        args: { p: [10, 179.9999], brg: 90, d: 100 } },

    // ---- polygon utilities ------------------------------------------
    { name: 'area_m2: rectangle', call: 'area_m2', args: { poly: SQ200 } },
    { name: 'area_m2: triangle', call: 'area_m2', args: { poly: TRI } },
    { name: 'area_m2: fewer than 3 points is 0', call: 'area_m2',
        args: { poly: [[30, 31], [30.001, 31]] } },
    { name: 'centroid: square', call: 'centroid', args: { poly: SQ200 } },
    { name: 'centroid: triangle', call: 'centroid', args: { poly: TRI } },
    { name: 'contains: centre point', call: 'contains',
        args: { poly: SQ200, p: [30.001, 31.001] } },
    { name: 'contains: outside point', call: 'contains',
        args: { poly: SQ200, p: [30.003, 31.001] } },
    { name: 'contains: edge point is inside', call: 'contains',
        args: { poly: SQ200, p: [30, 31.001] } },
    { name: 'clip_convex: overlapping squares', call: 'clip_convex',
        args: {
            a: [[30, 31], [30.002, 31], [30.002, 31.002], [30, 31.002]],
            b: [[30.001, 31.001], [30.003, 31.001], [30.003, 31.003], [30.001, 31.003]],
        } },
    { name: 'clip_convex: clip inside subject', call: 'clip_convex',
        args: {
            a: SQ200,
            b: [[30.0005, 31.0005], [30.0015, 31.0005], [30.0015, 31.0015], [30.0005, 31.0015]],
        } },
    { name: 'clip_convex: disjoint rings -> empty', call: 'clip_convex',
        args: {
            a: SQ200,
            b: [[30.01, 31], [30.012, 31], [30.012, 31.002], [30.01, 31.002]],
        } },
    { name: 'square_around: 100 m square', call: 'square_around',
        args: { p: [30, 31], side: 100 } },
    { name: 'circle_poly: 8-gon r 50 m', call: 'circle_poly',
        args: { p: [30, 31], r: 50, n: 8 } },
    { name: 'circle_poly: 4-gon r 100 m', call: 'circle_poly',
        args: { p: [30, 31], r: 100, n: 4 } },
    { name: 'is_convex: square', call: 'is_convex', args: { poly: SQ200 } },
    { name: 'is_convex: L-shape', call: 'is_convex', args: { poly: CONCAVE } },

    // ---- footprint_spacing -------------------------------------------
    { name: 'footprint_spacing: alt 80 hfov 60 ov 0.5', call: 'footprint_spacing',
        args: { alt: 80, hfov: 60, ov: 0.5 } },
    { name: 'footprint_spacing: overlap 0', call: 'footprint_spacing',
        args: { alt: 100, hfov: 90, ov: 0 } },
    { name: 'footprint_spacing: overlap 0.9', call: 'footprint_spacing',
        args: { alt: 50, hfov: 40, ov: 0.9 } },
    { name: 'footprint_spacing: overlap out of range', call: 'footprint_spacing',
        args: { alt: 50, hfov: 40, ov: 0.95 } },
];

// generator cases appended procedurally keeps the k = 1..7 sweeps tidy
const GEN_CASES: GeoCase[] = [
    // ---- lawnmower ---------------------------------------------------
    { name: 'lawnmower: square, default heading, from west', gen: 'lawnmower',
        params: { area: SQ200, spacing: 40, alt: 50, from: [30.001, 30.998] } },
    { name: 'lawnmower: square, no from', gen: 'lawnmower',
        params: { area: SQ200, spacing: 40, alt: 50 } },
    { name: 'lawnmower: explicit heading 90', gen: 'lawnmower',
        params: { area: SQ200, spacing: 40, alt: 50, heading: 90, from: [30, 31] } },
    { name: 'lawnmower: skip_lanes', gen: 'lawnmower',
        params: { area: SQ200, spacing: 40, alt: 50, from: [30.001, 30.998], skip_lanes: [1, 3] } },
    { name: 'lawnmower: skip ids beyond the lane count are ignored', gen: 'lawnmower',
        params: { area: SQ200, spacing: 40, alt: 50, skip_lanes: [9, 42] } },
    { name: 'lawnmower: custom accept is stored on items', gen: 'lawnmower',
        params: { area: SQ200, spacing: 40, alt: 50, accept: 60 } },
    { name: 'lawnmower: triangle drops the short apex lanes', gen: 'lawnmower',
        params: { area: TRI, spacing: 30, alt: 50, accept: 40 } },
    { name: 'lawnmower: all lanes dropped -> empty items', gen: 'lawnmower',
        params: { area: SQ200, spacing: 40, alt: 50, accept: 500 } },
    { name: 'lawnmower: more than 400 items is an error', gen: 'lawnmower',
        params: { area: WIDE, spacing: 2, alt: 50 } },
    { name: 'lawnmower: non-convex area is an error', gen: 'lawnmower',
        params: { area: CONCAVE, spacing: 40, alt: 50 } },
    { name: 'lawnmower: spacing below 2 is an error', gen: 'lawnmower',
        params: { area: SQ200, spacing: 1.5, alt: 50 } },
    { name: 'lawnmower: region larger than 20 km is an error', gen: 'lawnmower',
        params: { area: BIG, spacing: 40, alt: 50 } },
    { name: 'lawnmower: missing area is an error', gen: 'lawnmower',
        params: { spacing: 40, alt: 50 } },

    // ---- expanding_square ---------------------------------------------
    { name: 'expanding_square: step 50 max_r 120', gen: 'expanding_square',
        params: { center: [30, 31], step: 50, max_r: 120, alt: 40, heading: 0 } },
    { name: 'expanding_square: heading 90, max_r below one step', gen: 'expanding_square',
        params: { center: [30, 31], step: 50, max_r: 10, alt: 40, heading: 90 } },

    // ---- orbit / transit / deliver -------------------------------------
    { name: 'orbit: r 100 turns 3', gen: 'orbit',
        params: { center: [30, 31], r: 100, turns: 3, alt: 60 } },
    { name: 'orbit: r 50 turns 20 at lat 45', gen: 'orbit',
        params: { center: [45, 32], r: 50, turns: 20, alt: 80 } },
    { name: 'orbit: turns 0 is an error', gen: 'orbit',
        params: { center: [30, 31], r: 100, turns: 0, alt: 60 } },
    { name: 'orbit: turns 21 is an error', gen: 'orbit',
        params: { center: [30, 31], r: 100, turns: 21, alt: 60 } },
    { name: 'transit: to a point', gen: 'transit',
        params: { to: [30.01, 31.01], alt: 70 } },
    { name: 'deliver: transit, drop, hold, climb', gen: 'deliver',
        params: { to: [30.01, 31.01], transit_alt: 70, drop_alt: 15, hover_s: 20 } },

    // ---- sector_split misc ---------------------------------------------
    { name: 'sector_split: clip keeps the overlap', gen: 'sector_split',
        params: {
            region: SQ200, k: 2, method: 'strips',
            clip: [[30.001, 30.999], [30.004, 30.999], [30.004, 31.004], [30.001, 31.004]],
        } },
    { name: 'sector_split: disjoint clip is an error', gen: 'sector_split',
        params: {
            region: SQ200, k: 2, method: 'strips',
            clip: [[30.01, 31], [30.012, 31], [30.012, 31.002], [30.01, 31.002]],
        } },
    { name: 'sector_split: zero-area region is an error', gen: 'sector_split',
        params: { region: DEGEN, k: 3, method: 'strips' } },
    { name: 'sector_split: non-convex region is an error', gen: 'sector_split',
        params: { region: CONCAVE, k: 3, method: 'strips' } },
    { name: 'sector_split: non-convex clip is an error', gen: 'sector_split',
        params: { region: SQ200, k: 3, method: 'strips', clip: CONCAVE } },
    { name: 'sector_split: k = 0 is an error', gen: 'sector_split',
        params: { region: RECT, k: 0, method: 'strips' } },
    { name: 'sector_split: bad method is an error', gen: 'sector_split',
        params: { region: RECT, k: 3, method: 'hexagons' } },
    { name: 'sector_split: region larger than 20 km is an error', gen: 'sector_split',
        params: { region: BIG, k: 2, method: 'strips' } },
    { name: 'sector_split: k larger than the span still splits', gen: 'sector_split',
        params: { region: SQ200, k: 9, method: 'strips' } },

    // ---- closed list / footprint ---------------------------------------
    { name: 'generate: unknown type is an error', gen: 'survey_grid',
        params: {} },
    { name: 'generate: footprint_spacing value', gen: 'footprint_spacing',
        params: { alt: 80, hfov_deg: 60, overlap: 0.5 } },
    { name: 'generate: footprint_spacing overlap error', gen: 'footprint_spacing',
        params: { alt: 80, hfov_deg: 60, overlap: 1.5 } },
];

for (let k = 1; k <= 7; ++k) {
    GEN_CASES.push({ name: `sector_split: strips k=${k}`, gen: 'sector_split',
        params: { region: RECT, k, method: 'strips' } });
}
for (let k = 1; k <= 7; ++k) {
    GEN_CASES.push({ name: `sector_split: grid k=${k}`, gen: 'sector_split',
        params: { region: RECT, k, method: 'grid' } });
}

const ALL_CASES = [...CASES, ...GEN_CASES];

/* ------------------------------------------------------------------ *
 *  Dispatch                                                           *
 * ------------------------------------------------------------------ */

function fn_run(c: GeoCase): { result?: unknown; error?: string } {
    try {
        if (c.gen !== undefined) {
            return { result: fn_generate(c.gen, c.params ?? {}) };
        }
        const a = (c.args ?? {}) as Record<string, any>;
        switch (c.call) {
            case 'to_enu': return { result: fn_toEnu(a.p, a.ref) };
            case 'to_lla': return { result: fn_toLla(a.x, a.y, a.ref) };
            case 'roundtrip': {
                const proj = fn_project(a.ref);
                return { result: proj.toLla(proj.toEnu(a.p)) };
            }
            case 'dist': return { result: fn_dist(a.a, a.b) };
            case 'bearing': return { result: fn_bearing(a.a, a.b) };
            case 'offset': return { result: fn_offset(a.p, a.brg, a.d) };
            case 'area_m2': return { result: fn_areaM2(a.poly) };
            case 'centroid': return { result: fn_centroid(a.poly) };
            case 'contains': return { result: fn_contains(a.poly, a.p) };
            case 'clip_convex': return { result: fn_clipConvex(a.a, a.b) };
            case 'square_around': return { result: fn_squareAround(a.p, a.side) };
            case 'circle_poly': return { result: fn_circlePoly(a.p, a.r, a.n) };
            case 'is_convex': return { result: fn_isConvex(a.poly) };
            case 'footprint_spacing': return { result: fn_footprintSpacing(a.alt, a.hfov, a.ov) };
            default: return { error: `test dispatch: unknown call '${c.call}'` };
        }
    } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
    }
}

/* ------------------------------------------------------------------ *
 *  The suite                                                          *
 * ------------------------------------------------------------------ */

interface FixtureCase extends GeoCase {
    expect?: unknown;
    error?: string;
}

const FIXTURE = (vectors as unknown) as { v: number; cases: FixtureCase[] };

// computed once so UPDATE runs compare against the fresh output, not the
// stale import (same UPDATE_GOLDEN pattern as golden.test.ts)
const GENERATED: FixtureCase[] = ALL_CASES.map((c) => {
    const r = fn_run(c);
    const entry: FixtureCase = { name: c.name };
    if (c.call !== undefined) { entry.call = c.call; entry.args = c.args; }
    if (c.gen !== undefined) { entry.gen = c.gen; entry.params = c.params; }
    if (r.error !== undefined) {
        entry.error = r.error;
    } else {
        entry.expect = r.result;
    }
    return entry;
});

if (UPDATE_GEO) {
    require('fs').writeFileSync(
        `${__dirname}/__fixtures__/geo_vectors.json`,
        `${JSON.stringify({
            v: 1,
            comment: 'TASK-P4B-03 geo core + generator conformance vectors. Expected values are produced by the TS reference (geoCore.ts / generators.ts); the C++ twin in de_comm must agree exactly — lat/lng rounded to 1e-7 deg, metres to 0.01.',
            cases: GENERATED,
        }, null, 2)}\n`,
    );
}

const EFFECTIVE = UPDATE_GEO ? GENERATED : FIXTURE.cases;

describe('TASK-P4B-03 geo — conformance vectors', () => {
    test('the fixture covers every authored case', () => {
        expect(EFFECTIVE.length).toBe(ALL_CASES.length);
    });
    for (let i = 0; i < ALL_CASES.length; ++i) {
        const c = ALL_CASES[i];
        // eslint-disable-next-line jest/valid-title -- dynamic vector names
        test(c.name, () => {
            const fc = EFFECTIVE[i];
            expect(fc).not.toBeUndefined();
            expect(fc.name).toBe(c.name);
            const r = fn_run(c);
            const actual = r.error !== undefined ? { error: r.error } : { expect: r.result };
            const wanted = fc.error !== undefined ? { error: fc.error } : { expect: fc.expect };
            expect(actual).toEqual(wanted);
        });
    }
});

/* ------------------------------------------------------------------ *
 *  Independent hand-checked maths (the vectors pin the reference      *
 *  implementation; these keep it honest)                              *
 * ------------------------------------------------------------------ */

describe('TASK-P4B-03 geo — hand-checked maths', () => {
    test('dist: 1 deg of latitude is pi/180 * R', () => {
        // 6371008.8 * pi/180 = 111195.0779.. (this is exactly why the
        // survey tool's 6378137 radius may not be reused)
        expect(fn_dist([30, 31], [31, 31])).toBe(111195.08);
        // and 1 deg of longitude on the equator matches
        expect(fn_dist([0, 31], [0, 32])).toBe(111195.08);
    });

    test('square_around(100) has ~10000 m^2 area and is centred', () => {
        const sq = fn_squareAround([30, 31], 100);
        expect(sq.length).toBe(4);
        expect(Math.abs(fn_areaM2(sq) - 10000)).toBeLessThan(1);
        expect(fn_dist(fn_centroid(sq), [30, 31])).toBeLessThan(0.01);
        expect(fn_contains(sq, [30, 31])).toBe(true);
    });

    test('offset + dist invert: moving 250 m at 120 deg measures 250 m back', () => {
        const q = fn_offset([30, 31], 120, 250);
        expect(fn_dist([30, 31], q)).toBe(250);
        expect(fn_bearing([30, 31], q)).toBeCloseTo(120, 3);
    });

    test('lawnmower on the square makes 5 lanes / 10 items, tagged geometrically', () => {
        const res = fn_generate('lawnmower', { area: SQ200, spacing: 40, alt: 50 });
        expect(res.items.length).toBe(10);
        const tags = res.items.map((i) => i.tag);
        // reference edge = west edge (longest, index 0) -> lane0 is the
        // westernmost lane; option 0 flies v-ascending, 'a' (south) first
        expect(tags.slice(0, 2)).toEqual(['lane0_a', 'lane0_b']);
        expect(tags.slice(8, 10)).toEqual(['lane4_a', 'lane4_b']);
        // every item is a wp inside (or on) the area
        for (const it of res.items) {
            expect(it.k).toBe('wp');
            expect(fn_contains(SQ200, it.pos as LatLng)).toBe(true);
        }
    });

    test('strips split a rectangle into k equal-area bands', () => {
        const res = fn_generate('sector_split', { region: RECT, k: 5, method: 'strips' });
        expect(res.method).toBe('strips');
        expect(res.sectors.length).toBe(5);
        const total = fn_areaM2(RECT);
        for (const s of res.sectors) {
            expect(Math.abs(s.area_m2 - total / 5)).toBeLessThan(0.05);
            expect(fn_contains(RECT, s.centroid)).toBe(true);
            // the centroid must sit inside its own sector ring
            expect(fn_contains(s.poly, s.centroid)).toBe(true);
        }
        const sum = res.sectors.reduce((a, s) => a + s.area_m2, 0);
        expect(Math.abs(sum - total)).toBeLessThan(0.5);
    });

    test('grid k=4 gives 4 cells; k=5 (prime) falls back to strips', () => {
        const g4 = fn_generate('sector_split', { region: RECT, k: 4, method: 'grid' });
        expect(g4.method).toBe('grid');
        expect(g4.sectors.length).toBe(4);
        expect(g4.note).toBe(null);
        const g5 = fn_generate('sector_split', { region: RECT, k: 5, method: 'grid' });
        expect(g5.method).toBe('strips');
        expect(g5.note).toBe('k is prime -> strips');
        expect(g5.sectors.length).toBe(5);
    });

    test('expanding_square emits vertices until the radius exceeds max_r', () => {
        const res = fn_generate('expanding_square',
            { center: [30, 31], step: 50, max_r: 80, alt: 40, heading: 0 });
        expect(res.items.length).toBeGreaterThanOrEqual(5);
        // leg1 ends 50 m north of the centre
        expect(fn_dist([30, 31], res.items[0].pos as LatLng)).toBe(50);
    });

    test('transit climbs at here then goes to the target; deliver appends drop', () => {
        const t = fn_generate('transit', { to: [30.01, 31.01], alt: 70 });
        expect(t.items[0]).toEqual({ k: 'wp', pos: 'here', alt: 70, tag: 'climb_first' });
        expect(t.items[1].tag).toBe('dest');
        const d = fn_generate('deliver',
            { to: [30.01, 31.01], transit_alt: 70, drop_alt: 15, hover_s: 20 });
        expect(d.items.map((i) => i.tag))
            .toEqual(['climb_first', 'dest', 'drop', 'drop_hold', 'climb']);
        expect(d.items[3].k).toBe('loiter_time');
    });
});
