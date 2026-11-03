/**
 * MP-0298 (AIM-A2b) — place-reference validator rules.
 *
 *   valid — a fully-bound places op (all five kinds, '@name' on step
 *       pos/area/path/center + fence.place + gen.params geo + op.area
 *       + allocate.region/clip, DE-0001) validates clean.
 *   E_PLACE_UNKNOWN — a ref with no declaration, on the expected path.
 *   E_PLACE_TYPE — a declared kind the slot does not accept (polygon
 *       used as a point).
 *   E_PLACE_UNBOUND — a declared place with no confirmed geometry
 *       (placeholder set / geometry absent): a WARNING (D-0016) — the
 *       declarations-only op is the normal authored state, so it must
 *       still load; the resolve pass refuses unbound refs as ERRORS
 *       at compile and the D4a PLC-001 verifier error blocks deploy.
 *   E_PLACE_REF — a malformed '@' literal; a fence carrying both
 *       shape and place.
 *   E_PLACE_DECL — a malformed declaration (bad type/hint/geometry).
 *   assumptions — {id, text} shape, duplicates.
 */

import { validateOperation, ValidationResult } from '../validate';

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
};
/* eslint-enable no-unused-vars */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function clone(v: any): any {
    return JSON.parse(JSON.stringify(v));
}

function expectErrCode(res: ValidationResult, code: string, path?: string): void {
    expect(res.ok).toBe(false);
    const hit = res.errors.find((e) => e.message.includes(code)
        && (path === undefined || e.path === path));
    expect(hit !== undefined).toBeTruthy();
}

/** D-0016 — an unbound-ref finding is a warning; validation stays ok. */
function expectWarnCode(res: ValidationResult, code: string, path?: string): void {
    expect(res.ok).toBe(true);
    const hit = res.warnings.find((w) => w.message.includes(code)
        && (path === undefined || w.path === path));
    expect(hit !== undefined).toBeTruthy();
}

/* ------------------------------------------------------------------ *
 *  Fixtures                                                           *
 * ------------------------------------------------------------------ */

const VALID_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'home_guard',
    places: {
        // 3-element pos — wp/loiter/guided need alt through the ref
        home_pad:     { type: 'point',    hint: 'home',     pos: [30.0444, 31.2357, 30] },
        yard:         { type: 'polygon',  hint: 'patrol',
                        points: [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]] },
        fence_line:   { type: 'polyline', hint: 'keep_out',
                        points: [[30.0, 31.19], [30.02, 31.19]] },
        patrol_route: { type: 'route',    hint: 'patrol',
                        points: [[30.0, 31.2], [30.01, 31.21]] },
        neighbor_lot: { type: 'circle',   hint: 'keep_out',
                        center: [30.03, 31.24], radius_m: 25 },
    },
    // DE-0001 — op.area may be a '@name' polygon place
    area: '@yard',
    roles: {
        rover: { count: 1, vehicle: 'rover', requires: ['camera'] },
        drone: { count: 1, vehicle: 'copter', requires: ['camera'] },
    },
    missions: {
        rover: {
            patrol: {
                trigger: 'op.start',
                steps: [
                    { id: 's1', pattern: 'survey', area: '@yard', spacing: 20, alt: 30 },
                    { id: 'p1', pattern: 'corridor', path: '@patrol_route', width: 8, spacing: 20, alt: 30 },
                ],
                end: 'hold',
            },
        },
        drone: {
            respond: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: '@home_pad' },
                    { id: 'o1', pattern: 'orbit', center: '@home_pad', r: 20, turns: 2, alt: 30 },
                    { id: 'g1', gate: { event: 'op.start' }, timeout: 60, on_timeout: 'rtl', pos: '@home_pad' },
                ],
                end: 'rtl',
            },
            // DE-0001 — an allocated template with '@name' region/clip
            scan: {
                trigger: 'op.start',
                priority: 30,
                allocate: {
                    policy: 'partition',
                    split: 'strips',
                    region: '@yard',
                    clip: '@yard',
                    max_n: 3,
                    bid_window_s: 5,
                },
                gen: { type: 'lawnmower',
                       // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                       params: { area: '${alloc.sector}', spacing: 20, alt: 30 } },
                end: 'hold',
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

/* ------------------------------------------------------------------ */

describe('MP-0298 place-reference validation', () => {

    it('a fully-bound places op validates clean', () => {
        const res = validateOperation(clone(VALID_OP));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('gen.params pos/poly fields accept @name', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond = {
            gen: {
                type: 'orbit',
                params: { center: '@home_pad', r: 20, turns: 2, alt: 30 },
            },
            trigger: 'op.start',
        };
        const res = validateOperation(op);
        expect(res.errors.filter((e) => e.path.includes('gen.params'))).toEqual([]);
    });

    it('E_PLACE_UNKNOWN — ref with no declaration, at the ref path', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond.steps[1].pos = '@nowhere';
        expectErrCode(validateOperation(op), 'E_PLACE_UNKNOWN',
            'missions.drone.respond.steps[1].pos');
    });

    it('E_PLACE_UNKNOWN — an undeclared fence place', () => {
        const op = clone(VALID_OP);
        op.fences[0].place = '@ghost_fence';
        expectErrCode(validateOperation(op), 'E_PLACE_UNKNOWN', 'fences[0].place');
    });

    it('E_PLACE_TYPE — a polygon used where a point is required', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond.steps[1].pos = '@yard';
        expectErrCode(validateOperation(op), 'E_PLACE_TYPE',
            'missions.drone.respond.steps[1].pos');
    });

    it('E_PLACE_TYPE — a point used as a survey area', () => {
        const op = clone(VALID_OP);
        op.missions.rover.patrol.steps[0].area = '@home_pad';
        expectErrCode(validateOperation(op), 'E_PLACE_TYPE',
            'missions.rover.patrol.steps[0].area');
    });

    it('E_PLACE_TYPE — a point place cannot be a fence', () => {
        const op = clone(VALID_OP);
        op.fences[0].place = '@home_pad';
        expectErrCode(validateOperation(op), 'E_PLACE_TYPE', 'fences[0].place');
    });

    it('E_PLACE_UNBOUND — a placeholder place referenced by a step warns (D-0016)', () => {
        const op = clone(VALID_OP);
        // placeholder:true + provisional geometry — still unbound
        op.places.drone_pad = { type: 'point', placeholder: true, pos: [30.0, 31.2, 30] };
        op.missions.drone.respond.steps[1].pos = '@drone_pad';
        expectWarnCode(validateOperation(op), 'E_PLACE_UNBOUND',
            'missions.drone.respond.steps[1].pos');
    });

    it('E_PLACE_UNBOUND — a declaration with no geometry at all warns (D-0016)', () => {
        const op = clone(VALID_OP);
        op.places.landing_zone = { type: 'polygon' };
        op.missions.rover.patrol.steps[0].area = '@landing_zone';
        expectWarnCode(validateOperation(op), 'E_PLACE_UNBOUND',
            'missions.rover.patrol.steps[0].area');
    });

    it('E_PLACE_REF — a malformed @ literal', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond.steps[1].pos = '@BAD-NAME';
        expectErrCode(validateOperation(op), 'E_PLACE_REF',
            'missions.drone.respond.steps[1].pos');
    });

    it('E_PLACE_REF — a fence carrying both shape and place', () => {
        const op = clone(VALID_OP);
        op.fences[0].shape = 'line';
        op.fences[0].points = [[30.0, 31.19], [30.02, 31.19]];
        expectErrCode(validateOperation(op), 'E_PLACE_REF', 'fences[0].shape');
    });

    it('E_PLACE_DECL — a bad place type', () => {
        const op = clone(VALID_OP);
        op.places.weird = { type: 'blob' };
        expectErrCode(validateOperation(op), 'E_PLACE_DECL', 'places.weird.type');
    });

    it('E_PLACE_DECL — a bad hint', () => {
        const op = clone(VALID_OP);
        op.places.home_pad.hint = 'anywhere';
        expectErrCode(validateOperation(op), 'E_PLACE_DECL', 'places.home_pad.hint');
    });

    it('E_PLACE_DECL — a polygon with too few points', () => {
        const op = clone(VALID_OP);
        op.places.yard.points = [[30.0, 31.2], [30.01, 31.2]];
        // the declaration is now unbound too — the survey ref reports both
        expectErrCode(validateOperation(op), 'E_PLACE_DECL', 'places.yard.points');
    });

    it('a point place without alt still fails wp needs-alt through the ref', () => {
        const op = clone(VALID_OP);
        op.places.home_pad.pos = [30.0444, 31.2357];
        const res = validateOperation(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.drone.respond.steps[1].pos'
            && e.message.includes('no alt'))).toBeTruthy();
    });

    it('an unreferenced unbound declaration stays silent', () => {
        const op = clone(VALID_OP);
        op.places.spare_pad = { type: 'point' };
        const res = validateOperation(op);
        expect(res.errors.filter((e) => e.path.startsWith('places.spare_pad'))).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('assumptions: malformed entries error, valid list stays clean', () => {
        const op = clone(VALID_OP);
        op.assumptions.push({ id: 'a1', text: 'dup id' });
        op.assumptions.push({ id: 'b1' });
        const res = validateOperation(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'assumptions[1].id')).toBeTruthy();
        expect(res.errors.some((e) => e.path === 'assumptions[2].text')).toBeTruthy();
    });

    it('gen.params @name gets the same rules (unknown → E_PLACE_UNKNOWN)', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond = {
            gen: { type: 'orbit', params: { center: '@ghost', r: 20, turns: 2, alt: 30 } },
            trigger: 'op.start',
        };
        expectErrCode(validateOperation(op), 'E_PLACE_UNKNOWN',
            'missions.drone.respond.gen.params.center');
    });

    /* ---------------- DE-0001 — op.area + allocate.region/clip ----- */

    it('DE-0001 — a point place cannot be op.area (E_PLACE_TYPE)', () => {
        const op = clone(VALID_OP);
        op.area = '@home_pad';
        expectErrCode(validateOperation(op), 'E_PLACE_TYPE', 'area');
    });

    it('DE-0001 — an unknown op.area ref (E_PLACE_UNKNOWN)', () => {
        const op = clone(VALID_OP);
        op.area = '@ghost';
        expectErrCode(validateOperation(op), 'E_PLACE_UNKNOWN', 'area');
    });

    it('DE-0001 — an unbound op.area ref warns (E_PLACE_UNBOUND, D-0016)', () => {
        const op = clone(VALID_OP);
        op.places.spare_zone = { type: 'polygon' };
        op.area = '@spare_zone';
        expectWarnCode(validateOperation(op), 'E_PLACE_UNBOUND', 'area');
    });

    it('DE-0001 — op.area rejects a concave place polygon like an inline one', () => {
        const op = clone(VALID_OP);
        // bow-tie: non-convex self-intersecting quad
        op.places.bowtie = { type: 'polygon',
            points: [[30.0, 31.2], [30.01, 31.21], [30.0, 31.21], [30.01, 31.2]] };
        op.area = '@bowtie';
        const res = validateOperation(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'area'
            && e.message.includes('convex'))).toBeTruthy();
    });

    it('DE-0001 — a point place cannot be allocate.region (E_PLACE_TYPE)', () => {
        const op = clone(VALID_OP);
        op.missions.drone.scan.allocate.region = '@home_pad';
        expectErrCode(validateOperation(op), 'E_PLACE_TYPE',
            'missions.drone.scan.allocate.region');
    });

    it('DE-0001 — an unknown allocate.clip ref (E_PLACE_UNKNOWN)', () => {
        const op = clone(VALID_OP);
        op.missions.drone.scan.allocate.clip = '@ghost';
        expectErrCode(validateOperation(op), 'E_PLACE_UNKNOWN',
            'missions.drone.scan.allocate.clip');
    });

    it('DE-0001 — an unbound allocate.region ref warns (E_PLACE_UNBOUND, D-0016)', () => {
        const op = clone(VALID_OP);
        op.places.spare_zone = { type: 'polygon' };
        op.missions.drone.scan.allocate.region = '@spare_zone';
        expectWarnCode(validateOperation(op), 'E_PLACE_UNBOUND',
            'missions.drone.scan.allocate.region');
    });

    it('DE-0001 — a malformed @ literal on allocate.region (E_PLACE_REF)', () => {
        const op = clone(VALID_OP);
        op.missions.drone.scan.allocate.region = '@BAD-NAME';
        expectErrCode(validateOperation(op), 'E_PLACE_REF',
            'missions.drone.scan.allocate.region');
    });

    it('DE-0001 — inline polygons on region/clip validate clean', () => {
        const op = clone(VALID_OP);
        op.missions.drone.scan.allocate.region = [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]];
        op.missions.drone.scan.allocate.clip = [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]];
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('DE-0001 — a short inline region is not a polygon', () => {
        const op = clone(VALID_OP);
        op.missions.drone.scan.allocate.region = [[30.0, 31.2], [30.01, 31.2]];
        const res = validateOperation(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.drone.scan.allocate.region'
            && e.message.includes('inline polygon'))).toBeTruthy();
    });
});

describe('MP-0404 — a nav step linked to a point at altitude 0', () => {

    it('wp @point at altitude 0 errors, naming the place and telling to set its altitude', () => {
        const op = clone(VALID_OP);
        op.places.home_pad.pos = [30.0444, 31.2357, 0];
        const res = validateOperation(op);
        expect(res.ok).toBe(false);
        const hit = res.errors.find((e) => e.path === 'missions.drone.respond.steps[1].pos');
        expect(hit !== undefined).toBeTruthy();
        expect(hit?.message.includes('@home_pad')).toBeTruthy();
        expect(hit?.message.includes('altitude')).toBeTruthy();
        // the orbit centre and gate pos on the same point stay valid at 0
        expect(res.errors.filter((e) => e.path.endsWith('.center'))).toEqual([]);
        expect(res.errors.filter((e) => e.path.endsWith('steps[3].pos'))).toEqual([]);
    });

    it('loiter and guided linked to a point at altitude 0 error the same way', () => {
        for (const nav of ['loiter', 'guided']) {
            const op = clone(VALID_OP);
            op.places.home_pad.pos = [30.0444, 31.2357, 0];
            op.missions.drone.respond.steps[1] = nav === 'loiter'
                ? { id: 'w1', nav, pos: '@home_pad', time: 30 }
                : { id: 'w1', nav, pos: '@home_pad' };
            const res = validateOperation(op);
            expect(res.ok).toBe(false);
            expect(res.errors.some((e) => e.path === 'missions.drone.respond.steps[1].pos'
                && e.message.includes('@home_pad'))).toBeTruthy();
        }
    });

    it('the same step linked to a point at altitude 30 passes', () => {
        // home_pad keeps its […, 30] pos — VALID_OP already proves the
        // pass; assert explicitly that no pos finding is raised
        const res = validateOperation(clone(VALID_OP));
        expect(res.errors.filter((e) => e.path === 'missions.drone.respond.steps[1].pos')).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('an expanding_square centre linked to a point at altitude 0 still passes', () => {
        const op = clone(VALID_OP);
        op.places.home_pad.pos = [30.0444, 31.2357, 0];
        // the wp step trips its own rule — drop it so only the pattern
        // centre link remains (orbit + expanding_square both allowed)
        op.missions.drone.respond.steps = op.missions.drone.respond.steps
            .filter((s: { id?: string }) => s.id !== 'w1');
        op.missions.drone.respond.steps.push(
            { id: 'e1', pattern: 'expanding_square', center: '@home_pad', step: 50, max_r: 400, alt: 30 });
        const res = validateOperation(op);
        expect(res.errors.filter((e) => e.path.endsWith('.center'))).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('a ground point NOT linked by a nav step stays valid at 0', () => {
        const op = clone(VALID_OP);
        op.missions.drone.respond.steps = op.missions.drone.respond.steps
            .filter((s: { id?: string }) => s.id !== 'w1');
        op.places.spare_pt = { type: 'point', pos: [30.001, 31.2, 0] };
        op.places.home_pad.pos = [30.0444, 31.2357, 0];
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });
});

describe('MP-0405 — the home hint on a non-point place warns, never errors', () => {

    it('a polygon place with hint home warns and the op still loads', () => {
        const op = clone(VALID_OP);
        op.places.yard.hint = 'home';
        const res = validateOperation(op);
        expect(res.ok).toBe(true);
        expect(res.errors).toEqual([]);
        const hit = res.warnings.find((w) => w.path === 'places.yard.hint');
        expect(hit !== undefined).toBeTruthy();
        expect(hit?.message.includes('home')).toBeTruthy();
    });

    it('a circle or line with hint home warns the same way', () => {
        const op = clone(VALID_OP);
        op.places.neighbor_lot.hint = 'home';
        op.places.patrol_route.hint = 'home';
        const res = validateOperation(op);
        expect(res.ok).toBe(true);
        expect(res.warnings.some((w) => w.path === 'places.neighbor_lot.hint')).toBeTruthy();
        expect(res.warnings.some((w) => w.path === 'places.patrol_route.hint')).toBeTruthy();
    });

    it('a point place with hint home stays silent', () => {
        const res = validateOperation(clone(VALID_OP));
        expect(res.warnings.filter((w) => w.path.endsWith('.hint'))).toEqual([]);
    });
});
