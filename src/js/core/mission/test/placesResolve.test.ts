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
