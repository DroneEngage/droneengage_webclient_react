/**
 * MP-0297 (AIM-A2a) — places model tests.
 *
 *   schema — the new $defs exist (place, placeKind, placeHint, placeRef,
 *       assumption) and every new enum is non-empty (enum-sourcing
 *       discipline, R8); the '@name' acceptance points are wired
 *       (step pos/area/path/center anyOf placeRef, fence.place; DE-0001
 *       adds op.area and allocate.region/clip).
 *   fixture — one op declaring all five place kinds, referencing them
 *       with the A1 '@name' syntax, carrying a placeholder place and
 *       the assumptions list — fits the TS model at typecheck time and
 *       the schema-imported model at runtime.
 *   regression — operations without places still validate.
 *
 * Note: validateOperation is NOT expected to accept the '@name'
 * fixture yet — the reference rules are AIM-A2b (MP-0298). This file
 * only asserts the schema-level model (import + types), per MP-0297.
 */

import schema from '../operation.v2.schema.json';
import type {
    Operation, OpAssumption, OpFence, Place, PlaceRef, PosField, PointsField,
} from '../types';
import { validateOperation } from '../validate';
import {
    PLACE_REF_RE, fn_isPlaceRef, fn_placeRefName, fn_placeGeometry,
    PLACE_KIND_FEEDS,
} from '../places/places';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts). `require` is declared for JSON.
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeDefined(): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeGreaterThan(n: number): void;
    toBeGreaterThanOrEqual(n: number): void;
    toContain(needle: unknown): void;
};
/* eslint-enable no-unused-vars */

/* ------------------------------------------------------------------ *
 *  Fixtures — a typed Operation proves the TS model accepts the A1     *
 *  syntax at compile time (tsc is part of the acceptance gate).        *
 * ------------------------------------------------------------------ */

/**
 * The declaration parts are explicitly typed — proving the TS model
 * carries the A1 representation. The '@name'-bearing steps stay a plain
 * literal (the schema accepts them; the resolved-view step types stay
 * numeric — A2b/A2c widen through PosField/PointsField).
 */
const PLACES: Record<string, Place> = {
    home_pad:      { type: 'point',    hint: 'home',
                     pos: [30.0444, 31.2357] },
    yard:          { type: 'polygon',  hint: 'patrol',
                     points: [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]] },
    fence_line:    { type: 'polyline', hint: 'keep_out',
                     points: [[30.0, 31.19], [30.02, 31.19]] },
    patrol_route:  { type: 'route',    hint: 'patrol',
                     points: [[30.0, 31.2], [30.01, 31.21]] },
    neighbor_lot:  { type: 'circle',   hint: 'keep_out',
                     center: [30.03, 31.24], radius_m: 25 },
    drone_pad:     { type: 'point',    hint: 'pad',
                     placeholder: true,
                     pos: [30.0, 31.2] },
};

const ASSUMPTIONS: OpAssumption[] = [
    { id: 'a1', text: 'the yard polygon bounds the whole patrol area' },
    { id: 'a2', text: 'one drone and one rover are available at the site' },
];

const FENCES: OpFence[] = [
    { id: 'f1', place: '@fence_line', keep: 'inside', hard: false },
    { id: 'f2', place: '@neighbor_lot', keep: 'outside', hard: true },
];

const PLACES_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'home_guard',
    places: PLACES,
    assumptions: ASSUMPTIONS,
    roles: {
        rover: { count: 1, vehicle: 'rover', requires: ['camera', 'perceive'] },
        drone: { count: 1, vehicle: 'copter', requires: ['camera', 'sound', 'gpio'] },
    },
    missions: {
        rover: {
            patrol: {
                trigger: 'op.start',
                steps: [
                    { id: 'p1', pattern: 'corridor', path: '@patrol_route', width: 8, alt: 30 },
                    { id: 's1', pattern: 'survey', area: '@yard', spacing: 20, alt: 30 },
                ],
            },
        },
        drone: {
            respond: {
                trigger: { event: 'person.candidate' },
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: '@drone_pad', alt: 30 },
                    { id: 'o1', pattern: 'orbit', center: '@home_pad', r: 20, alt: 30 },
                ],
            },
        },
    },
    events: {
        'person.candidate': { payload: { pos: 'geo' } },
    },
    fences: FENCES,
};

/** Every '@name' literal the fixture uses, with its declaring field. */
const FIXTURE_REFS: [string, string][] = [
    ['@patrol_route', 'path'],
    ['@yard', 'area'],
    ['@drone_pad', 'pos'],
    ['@home_pad', 'center'],
    ['@fence_line', 'fence'],
    ['@neighbor_lot', 'fence'],
];

const NO_PLACES_OP: Operation = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'plain_wp',
    roles: { uav: { count: 1, vehicle: 'copter' } },
    missions: {
        uav: {
            fly: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: [30.1, 31.2, 30] },
                    { id: 'l', nav: 'land' },
                ],
                end: 'land',
            },
        },
    },
};

/* ------------------------------------------------------------------ */

type SchemaDefs = Record<string, { enum?: string[]; pattern?: string; properties?: Record<string, unknown> }>;

describe('places model (MP-0297)', () => {

    it('schema exposes the new $defs with non-empty enums', () => {
        const defs = (schema as unknown as { $defs: SchemaDefs }).$defs;
        for (const name of ['place', 'placeKind', 'placeHint', 'placeRef', 'assumption']) {
            expect(defs[name]).toBeDefined();
        }
        // enum-sourcing discipline: every new enum is non-empty
        for (const name of ['placeKind', 'placeHint']) {
            expect(Array.isArray(defs[name].enum)).toBeTruthy();
            expect((defs[name].enum as string[]).length).toBeGreaterThan(0);
        }
        expect(defs.placeKind.enum).toEqual(
            ['point', 'polygon', 'polyline', 'route', 'circle']);
        expect(defs.placeHint.enum).toEqual(
            ['home', 'pad', 'keep_out', 'patrol', 'search', 'staging']);
        expect(defs.placeRef.pattern).toBe(PLACE_REF_RE.source);
    });

    it('schema wires the @name acceptance points (MVP scope)', () => {
        const step = (schema as any).$defs.step.properties;
        for (const f of ['pos', 'area', 'path', 'center']) {
            const alts = step[f].anyOf ?? [step[f]];
            expect(alts.some((a: any) => a.$ref === '#/$defs/placeRef')).toBeTruthy();
        }
        expect((schema as any).$defs.fence.properties.place).toBeDefined();
        // DE-0001 — op.area and allocate.region/clip accept place refs
        const root = (schema as any).properties;
        expect(JSON.stringify(root.area).includes('placeRef')).toBe(true);
        const alloc = (schema as any).$defs.allocSpec.properties;
        for (const f of ['region', 'clip']) {
            const alts = alloc[f].anyOf ?? [alloc[f]];
            expect(alts.some((a: any) => a.$ref === '#/$defs/placeRef')).toBeTruthy();
        }
        // role.launch.area stays deferred
        expect(JSON.stringify((schema as any).$defs.roleLaunch.properties.area)
            .includes('placeRef')).toBe(false);
    });

    it('schema exposes the root places + assumptions maps', () => {
        const root = (schema as any).properties;
        expect(root.places.additionalProperties.$ref).toBe('#/$defs/place');
        expect(root.assumptions.items.$ref).toBe('#/$defs/assumption');
    });

    it('authoring slot types accept @name (PosField/PointsField)', () => {
        const pos: PosField = '@drone_pad';
        const pts: PointsField = '@patrol_route';
        const ref: PlaceRef = '@home_pad';
        expect(fn_isPlaceRef(pos)).toBeTruthy();
        expect(fn_isPlaceRef(pts)).toBeTruthy();
        expect(fn_isPlaceRef(ref)).toBeTruthy();
        // and inline coordinates still fit the same slots
        const inlinePos: PosField = [30.0, 31.2, 30];
        const inlinePts: PointsField = [[30.0, 31.2], [30.01, 31.2]];
        expect(fn_isPlaceRef(inlinePos)).toBeFalsy();
        expect(fn_isPlaceRef(inlinePts)).toBeFalsy();
    });

    it('fixture declares one place of each kind with extractable geometry', () => {
        const kinds = new Set(Object.values(PLACES).map((p) => p.type));
        expect(kinds.size).toBe(5);
        for (const [name, place] of Object.entries(PLACES)) {
            const geo = fn_placeGeometry(place);
            // every fixture place carries complete (possibly provisional) geometry
            expect(geo).toBeTruthy();
            expect(geo?.type).toBe(place.type);
            expect(PLACE_KIND_FEEDS[place.type].length).toBeGreaterThan(0);
            expect(name).toBeDefined();
        }
    });

    it('every @name in the fixture matches placeRef and names a declared place', () => {
        for (const [ref] of FIXTURE_REFS) {
            expect(fn_isPlaceRef(ref)).toBeTruthy();
            expect(PLACE_REF_RE.test(ref)).toBeTruthy();
            const decl = PLACES[fn_placeRefName(ref)];
            expect(decl).toBeDefined();
        }
        // and the fixture doc really carries them (not just the refs table)
        const steps = Object.values(PLACES_OP.missions)
            .flatMap((byRole) => Object.values(byRole))
            .flatMap((m) => m.steps);
        const pos = steps.find((s) => (s as { pos?: unknown }).pos === '@drone_pad');
        expect(fn_isPlaceRef(pos ? (pos as { pos?: unknown }).pos : null)).toBeTruthy();
        const fence = FENCES.find((f) => f.place === '@fence_line');
        expect(fn_isPlaceRef(fence?.place)).toBeTruthy();
    });

    it('placeholder and assumptions representations are carried', () => {
        const ph = PLACES.drone_pad;
        expect(ph.placeholder).toBe(true);
        // provisional geometry is present and extractable (renders/drag/round-trip)
        expect(fn_placeGeometry(ph)).toBeTruthy();
        expect(ASSUMPTIONS.length).toBe(2);
        for (const a of ASSUMPTIONS) {
            expect(typeof a.id).toBe('string');
            expect(typeof a.text).toBe('string');
        }
    });

    it('places-bearing op round-trips through JSON unchanged', () => {
        expect(JSON.parse(JSON.stringify(PLACES_OP))).toEqual(PLACES_OP);
    });

    it('operations without places still validate (regression)', () => {
        const v = validateOperation(NO_PLACES_OP);
        expect(v.ok).toBe(true);
    });
});
