/**
 * MP-0299 (AIM-A2c) — the resolve pass.
 *
 *   an op using '@name' + a bound site compiles to the SAME package
 *       hash as the inline-geometry equivalent;
 *   refs substitute in every slot (step pos, pattern area/path/center,
 *       fence place, gen params) and the machinery (places/assumptions)
 *       is stripped;
 *   unknown / wrong-kind / unbound (placeholder) refs refuse;
 *   a bound_hash mismatch warns (moved place);
 *   an op without places passes through untouched.
 *
 * DE-0001 — op.area and allocate.region/clip:
 *   a '@name' polygon place may serve the operation boundary and the
 *       allocation specs; refs resolve to the plain points array and
 *       the compiled packages are byte-identical to the inline-polygon
 *       equivalent (same package hash + op_hash);
 *   wrong-kind / unknown / unbound refs refuse with the TASK-88 codes.
 */

import { fn_resolvePlaces } from '../places/resolve';
import { compileOperation, type RoleBinding } from '../compile';
import { fn_packageHash } from '../packageHash';
import { fn_placeBoundHash } from '../places/places';
import type { Operation } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toContain(needle: unknown): void;
    toBeUndefined(): void;
};
/* eslint-enable no-unused-vars */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function clone(v: any): any {
    return JSON.parse(JSON.stringify(v));
}

const PAD_POS: [number, number, number] = [30.0444, 31.2357, 30];
const YARD_PTS: [number, number][] = [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]];
const ROUTE_PTS: [number, number][] = [[30.0, 31.2], [30.01, 31.21]];
const LINE_PTS: [number, number][] = [[30.0, 31.19], [30.02, 31.19]];
const LOT_CENTER: [number, number] = [30.03, 31.24];

const VALID_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'home_guard',
    places: {
        home_pad:     { type: 'point',    hint: 'home',     pos: PAD_POS },
        yard:         { type: 'polygon',  hint: 'patrol',   points: YARD_PTS },
        fence_line:   { type: 'polyline', hint: 'keep_out', points: LINE_PTS },
        patrol_route: { type: 'route',    hint: 'patrol',   points: ROUTE_PTS },
        neighbor_lot: { type: 'circle',   hint: 'keep_out',
                        center: LOT_CENTER, radius_m: 25 },
    },
    roles: {
        drone: { count: 1, vehicle: 'copter', requires: ['camera'] },
    },
    missions: {
        drone: {
            respond: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: '@home_pad' },
                    { id: 'o1', pattern: 'orbit', center: '@home_pad', r: 20, turns: 2, alt: 30 },
                    { id: 'p1', pattern: 'corridor', path: '@patrol_route', width: 8, spacing: 20, alt: 30 },
                    { id: 's1', pattern: 'survey', area: '@yard', spacing: 20, alt: 30 },
                    { id: 'g1', gate: { event: 'op.start' }, timeout: 60, on_timeout: 'rtl', pos: '@home_pad' },
                ],
                end: 'rtl',
            },
        },
    },
    fences: [
        { id: 'f1', place: '@fence_line', keep: 'inside', hard: false },
        { id: 'f2', place: '@neighbor_lot', keep: 'outside', hard: true },
    ],
    assumptions: [
        { id: 'a1', text: 'the yard polygon bounds the whole patrol area' },
    ],
};

/** The same op written with inline geometry — the resolution target. */
const INLINE_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'home_guard',
    roles: {
        drone: { count: 1, vehicle: 'copter', requires: ['camera'] },
    },
    missions: {
        drone: {
            respond: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: PAD_POS },
                    { id: 'o1', pattern: 'orbit', center: [30.0444, 31.2357], r: 20, turns: 2, alt: 30 },
                    { id: 'p1', pattern: 'corridor', path: ROUTE_PTS, width: 8, spacing: 20, alt: 30 },
                    { id: 's1', pattern: 'survey', area: YARD_PTS, spacing: 20, alt: 30 },
                    { id: 'g1', gate: { event: 'op.start' }, timeout: 60, on_timeout: 'rtl', pos: PAD_POS },
                ],
                end: 'rtl',
            },
        },
    },
    fences: [
        { id: 'f1', shape: 'line', points: LINE_PTS, keep: 'inside', hard: false },
        { id: 'f2', shape: 'circle', center: LOT_CENTER, radius_m: 25, keep: 'outside', hard: true },
    ],
};

const BINDING: RoleBinding = { role: 'drone', vehicle: 'copter' };

describe('MP-0299 resolve pass', () => {

    it('substitutes every slot and strips the machinery', () => {
        const res = fn_resolvePlaces(clone(VALID_OP) as Operation);
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
        const op = res.op as unknown as Record<string, never>;
        expect(op.places).toBeUndefined();
        expect(op.assumptions).toBeUndefined();
        const steps = (op.missions as never as { drone: { respond: { steps: never[] } } })
            .drone.respond.steps as Record<string, unknown>[];
        expect(steps[1].pos).toEqual(PAD_POS);                     // nav pos keeps alt
        expect(steps[2].center).toEqual([30.0444, 31.2357]);       // pattern center → [lat,lng]
        expect(steps[3].path).toEqual(ROUTE_PTS);                  // corridor path
        expect(steps[4].area).toEqual(YARD_PTS);                   // survey area
        expect(steps[5].pos).toEqual(PAD_POS);                     // gate pos
        const fences = op.fences as unknown as Record<string, unknown>[];
        expect(fences[0].place).toBeUndefined();
        expect(fences[0].shape).toBe('line');
        expect(fences[0].points).toEqual(LINE_PTS);
        expect(fences[0].keep).toBe('inside');
        expect(fences[1].shape).toBe('circle');
        expect(fences[1].center).toEqual(LOT_CENTER);
        expect(fences[1].radius_m).toBe(25);
        expect(fences[1].hard).toBe(true);
    });

    it('compiles to the same package hash as the inline equivalent', () => {
        const c_ref = compileOperation(clone(VALID_OP), BINDING);
        const c_inl = compileOperation(clone(INLINE_OP), BINDING);
        expect(c_ref.ok).toBe(true);
        expect(c_inl.ok).toBe(true);
        expect(fn_packageHash(c_ref.package!)).toBe(fn_packageHash(c_inl.package!));
        expect(c_ref.package!.op_hash).toBe(c_inl.package!.op_hash);
    });

    it('gen.params pos/poly refs resolve', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond = {
            gen: {
                type: 'orbit',
                params: { center: '@home_pad', r: 20, turns: 2, alt: 30 },
            },
            trigger: 'op.start',
        };
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(true);
        const gen = (res.op!.missions!.drone!.respond as unknown as
            { gen: { params: Record<string, unknown> } }).gen;
        expect(gen.params.center).toEqual([30.0444, 31.2357]);
    });

    it('refuses an undeclared name (E_PLACE_UNKNOWN)', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond.steps[1].pos = '@nowhere';
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.message.includes('E_PLACE_UNKNOWN')
            && e.path === 'missions.drone.respond.steps[1].pos')).toBeTruthy();
    });

    it('refuses a wrong-kind ref (E_PLACE_TYPE)', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond.steps[1].pos = '@yard';
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.message.includes('E_PLACE_TYPE'))).toBeTruthy();
    });

    it('refuses an unbound place (placeholder) — E_PLACE_UNBOUND', () => {
        const op = clone(VALID_OP);
        op.places.home_pad = { type: 'point', placeholder: true };
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.message.includes('E_PLACE_UNBOUND'))).toBeTruthy();
    });

    it('refuses a point place on a fence (E_PLACE_TYPE)', () => {
        const op = clone(VALID_OP);
        op.fences[0].place = '@home_pad';
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'fences[0].place'
            && e.message.includes('E_PLACE_TYPE'))).toBeTruthy();
    });

    it('warns when the geometry no longer matches bound_hash (moved place)', () => {
        const op = clone(VALID_OP);
        // the correct hash, then a stale one
        op.places.home_pad.bound_hash = fn_placeBoundHash({ type: 'point', pos: PAD_POS });
        let res = fn_resolvePlaces(op);
        expect(res.warnings.filter((w) => w.message.includes('moved'))).toEqual([]);
        op.places.home_pad.bound_hash = 'sha256:stale';
        res = fn_resolvePlaces(op);
        expect(res.ok).toBe(true);
        expect(res.warnings.some((w) => w.path === 'places.home_pad'
            && w.message.includes('moved'))).toBeTruthy();
    });

    it('an op without places passes through unchanged', () => {
        const op = clone(INLINE_OP);
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(true);
        expect(res.op).toBe(op);   // untouched — same object
    });
});

/* ------------------------------------------------------------------ *
 * DE-0001 — op.area + allocate.region/clip                             *
 * ------------------------------------------------------------------ */

const ZONE_PTS: [number, number][] = [
    [30.04, 31.04], [30.052, 31.04], [30.052, 31.052], [30.04, 31.052],
];

/** an allocated template op referencing a polygon place on every
 * DE-0001 slot: op.area + allocate.region + allocate.clip. */
const ALLOC_REF_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'zone_scan',
    places: {
        search_zone: { type: 'polygon', hint: 'search', points: ZONE_PTS },
    },
    area: '@search_zone',
    alt_layers: { base: 40, step: 6, count: 8 },
    events: {
        'detect.phone': {
            target: 'phone',
            payload: { pos: 'geo', unc_m: 'number', conf: 'number' },
        },
    },
    roles: {
        searcher: { count: 3, vehicle: 'copter', requires: ['camera'], layer: 1 },
    },
    missions: {
        searcher: {
            sector_scan: {
                trigger: {
                    event: 'sys.target_new',
                    // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                    when: "${target.cls == 'phone'}",
                    once_per: 'target',
                },
                priority: 30,
                // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                precheck: ['${self.bat >= 40}'],
                allocate: {
                    policy: 'partition',
                    split: 'strips',
                    region: '@search_zone',
                    clip: '@search_zone',
                    max_n: 6,
                    bid_window_s: 5,
                },
                gen: {
                    type: 'lawnmower',
                    params: {
                        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                        area: '${alloc.sector}',
                        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                        spacing: '${footprint_spacing(alloc.layer_alt, 62.2, 0.3)}',
                        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                        alt: '${alloc.layer_alt}',
                    },
                },
                approval: 'auto',
                end: 'hold',
                end_backstop: { timeout: 120, then: 'rtl' },
            },
        },
    },
};

/** the same op written with inline polygons — the byte-identity target. */
const ALLOC_INLINE_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'zone_scan',
    area: ZONE_PTS,
    alt_layers: { base: 40, step: 6, count: 8 },
    events: {
        'detect.phone': {
            target: 'phone',
            payload: { pos: 'geo', unc_m: 'number', conf: 'number' },
        },
    },
    roles: {
        searcher: { count: 3, vehicle: 'copter', requires: ['camera'], layer: 1 },
    },
    missions: {
        searcher: {
            sector_scan: {
                trigger: {
                    event: 'sys.target_new',
                    // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                    when: "${target.cls == 'phone'}",
                    once_per: 'target',
                },
                priority: 30,
                // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                precheck: ['${self.bat >= 40}'],
                allocate: {
                    policy: 'partition',
                    split: 'strips',
                    region: ZONE_PTS,
                    clip: ZONE_PTS,
                    max_n: 6,
                    bid_window_s: 5,
                },
                gen: {
                    type: 'lawnmower',
                    params: {
                        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                        area: '${alloc.sector}',
                        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                        spacing: '${footprint_spacing(alloc.layer_alt, 62.2, 0.3)}',
                        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                        alt: '${alloc.layer_alt}',
                    },
                },
                approval: 'auto',
                end: 'hold',
                end_backstop: { timeout: 120, then: 'rtl' },
            },
        },
    },
};

const ALLOC_BINDING: RoleBinding = { role: 'searcher', vehicle: 'copter' };

describe('DE-0001 resolve — op.area + allocate region/clip', () => {

    it('resolves op.area and allocate.region/clip to plain polygons', () => {
        const res = fn_resolvePlaces(clone(ALLOC_REF_OP) as Operation);
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
        const op = res.op as unknown as Record<string, never>;
        expect(op.places).toBeUndefined();
        expect(op.area).toEqual(ZONE_PTS);
        const alloc = (op.missions as never as {
            searcher: { sector_scan: { allocate: Record<string, unknown> } };
        }).searcher.sector_scan.allocate;
        expect(alloc.region).toEqual(ZONE_PTS);
        expect(alloc.clip).toEqual(ZONE_PTS);
    });

    it('compiles byte-identical to the inline-polygon op', () => {
        const c_ref = compileOperation(clone(ALLOC_REF_OP), ALLOC_BINDING);
        const c_inl = compileOperation(clone(ALLOC_INLINE_OP), ALLOC_BINDING);
        expect(c_ref.errors).toEqual([]);
        expect(c_inl.errors).toEqual([]);
        expect(c_ref.ok).toBe(true);
        expect(c_inl.ok).toBe(true);
        expect(fn_packageHash(c_ref.package!)).toBe(fn_packageHash(c_inl.package!));
        expect(c_ref.package!.op_hash).toBe(c_inl.package!.op_hash);
    });

    it('refuses a non-polygon place on op.area (E_PLACE_TYPE)', () => {
        const op = clone(ALLOC_REF_OP);
        op.places.pad = { type: 'point', pos: [30.04, 31.04] };
        op.area = '@pad';
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'area'
            && e.message.includes('E_PLACE_TYPE'))).toBeTruthy();
    });

    it('refuses an unknown allocate.region ref (E_PLACE_UNKNOWN)', () => {
        const op = clone(ALLOC_REF_OP);
        op.missions.searcher.sector_scan.allocate.region = '@ghost';
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) =>
            e.path === 'missions.searcher.sector_scan.allocate.region'
            && e.message.includes('E_PLACE_UNKNOWN'))).toBeTruthy();
    });

    it('refuses a wrong-kind allocate.region ref (E_PLACE_TYPE)', () => {
        const op = clone(ALLOC_REF_OP);
        op.places.pad = { type: 'point', pos: [30.04, 31.04] };
        op.missions.searcher.sector_scan.allocate.region = '@pad';
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) =>
            e.path === 'missions.searcher.sector_scan.allocate.region'
            && e.message.includes('E_PLACE_TYPE'))).toBeTruthy();
    });

    it('refuses an unbound allocate.clip ref (E_PLACE_UNBOUND)', () => {
        const op = clone(ALLOC_REF_OP);
        op.places.spare_zone = { type: 'polygon' };   // no geometry yet
        op.missions.searcher.sector_scan.allocate.clip = '@spare_zone';
        const res = fn_resolvePlaces(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) =>
            e.path === 'missions.searcher.sector_scan.allocate.clip'
            && e.message.includes('E_PLACE_UNBOUND'))).toBeTruthy();
    });
});

describe("MP-0406 — 'route' is the legacy alias of 'polyline'", () => {

    it('a route place validates, resolves and compiles to the same doc as its polyline twin', () => {
        const routeOp = clone(VALID_OP);
        const lineOp = clone(VALID_OP);
        lineOp.places.patrol_route = { ...lineOp.places.patrol_route, type: 'polyline' };
        const r = fn_resolvePlaces(routeOp);
        const l = fn_resolvePlaces(lineOp);
        expect(r.errors).toEqual([]);
        expect(l.errors).toEqual([]);
        expect(r.op).toEqual(l.op);
    });
});
