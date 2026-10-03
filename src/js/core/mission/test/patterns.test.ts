/**
 * TASK-P4B-03A — `pattern` step: expansion vectors, validator errors,
 * camera-trigger items, manifest step/sub rows and the convex-survey
 * conformance against the P4B-03 lawnmower generator.
 *
 * `__fixtures__/pattern_vectors.json` pins one expanded mission per case
 * (every step the pattern produced, plus the expansion notes). The cases
 * are TS-only (`ts_only` in the fixture) — the C++ twin keeps the convex
 * lawnmower and does not implement patterns.
 *
 * Regenerate deliberately — never automatically:
 *
 *     UPDATE_PATTERNS=1 CI=true npm test -- --watchAll=false patterns
 */

import vectors from './__fixtures__/pattern_vectors.json';
import geoVectors from './__fixtures__/geo_vectors.json';
import { validateOperation } from '../validate';
import { compileOperation } from '../compile';
import { fn_expandPatterns } from '../patterns/expandPatterns';
import type { Operation, Step } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest is installed.
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare function require(id: string): { writeFileSync(path: string, data: string): void };
declare const process: { env: Record<string, string | undefined> };
declare const __dirname: string;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toBeTruthy(): void;
    toContain(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void; toBeTruthy(): void };
};
/* eslint-enable no-unused-vars */

const UPDATE_PATTERNS = process.env.UPDATE_PATTERNS === '1';

/* ------------------------------------------------------------------ *
 *  Shared shapes                                                      *
 * ------------------------------------------------------------------ */

// ~222 x 193 m convex rectangle (dlat .002, dlng .002 at lat 30).
const SQ200: [number, number][] = [[30, 31], [30.002, 31], [30.002, 31.002], [30, 31.002]];
// ~222 x 96 m L: the SW quadrant of SQ200 plus its SE leg.
const LSHAPE: [number, number][] = [[30, 31], [30.002, 31], [30.002, 31.001],
    [30.001, 31.001], [30.001, 31.002], [30, 31.002]];
// ~222 x 193 m U open to the north: two cells.
const USHAPE: [number, number][] = [[30, 31], [30.002, 31], [30.002, 31.002],
    [30.0018, 31.002], [30.0018, 31.0005], [30.0002, 31.0005], [30.0002, 31.002], [30, 31.002]];
// rectangle with a notch cut into its west (start) side.
const NOTCH: [number, number][] = [[30, 31], [30.002, 31], [30.002, 31.002],
    [30, 31.002], [30, 31.0015], [30.0008, 31.0015], [30.0008, 31.0005], [30, 31.0005]];
// ~667 x 482 m — spacing 2 gives ~241 lanes = 482 items (> 400 cap).
const WIDE: [number, number][] = [[30, 31], [30.006, 31], [30.006, 31.005], [30, 31.005]];
// hourglass — self-intersecting (validator error).
const BOWTIE: [number, number][] = [[30, 31], [30.002, 31.002], [30.002, 31], [30, 31.002]];

const FOOTPRINT = { hfov_deg: 73, vfov_deg: 53, side_overlap: 0.7, front_overlap: 0.8 };

/** the mission body shared by every vector: one optional wp, one pattern. */
interface PatternCase {
    name: string;
    /** positioned wp before the pattern (the `from`); absent = none. */
    from?: [number, number];
    /** pattern fields minus `id` (`pattern` included). */
    pattern: Record<string, unknown>;
    /** pattern step id (default 'pat'). */
    id?: string;
    /** expected expanded steps of the whole mission (success cases). */
    expect?: Step[];
    /** expansion notes (info/warn), in order (success cases). */
    notes?: string[];
    /** expected validator/expansion error messages, in order. */
    errors?: string[];
}

const CASES: PatternCase[] = [
    // ---- survey: convex ------------------------------------------------
    { name: 'survey: square, no from -> corner option 0 + PAT-START-DEFAULT',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50 } },
    { name: 'survey: square, from west',
        from: [30.001, 30.998],
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50 } },
    { name: 'survey: square, explicit heading 90',
        from: [30, 31],
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, heading: 90 } },
    { name: 'survey: square, heading 45',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, heading: 45 } },
    { name: 'survey: square, heading 180',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, heading: 180 } },
    { name: 'survey: forced start corner option 1',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, start: 1 } },
    { name: 'survey: overshoot 20 extends every lane end',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, overshoot: 20 } },
    { name: 'survey: inset 10 shortens every lane end',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, inset: 10 } },
    { name: 'survey: overshoot 20 + inset 5',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, overshoot: 20, inset: 5 } },
    { name: 'survey: footprint derives the spacing (rel frame -> PAT-FOOTPRINT-REL)',
        pattern: { pattern: 'survey', area: SQ200, alt: 60, footprint: FOOTPRINT } },
    { name: 'survey: footprint on terrain frame -> no PAT-FOOTPRINT-REL',
        pattern: { pattern: 'survey', area: SQ200, alt: 60, frame: 'terrain', footprint: FOOTPRINT } },
    { name: 'survey: cam_trigger auto -> per-lane DO_SET_CAM_TRIGG_DIST',
        pattern: { pattern: 'survey', area: SQ200, alt: 60, frame: 'terrain',
            footprint: FOOTPRINT, cam_trigger: 'auto' } },
    { name: 'survey: cam_trigger explicit dist',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, cam_trigger: { dist_m: 12 } } },
    { name: 'survey: speed emits one set.speed before the lanes',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, speed: 6 } },
    { name: 'survey: lane_actions anchor to the geometric _a/_b ends',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50,
            lane_actions: {
                start: [{ on: 'reached', do: 'camera.record', with: { on: 1 } }],
                end: [{ on: 'reached', do: 'camera.record', with: { on: 0 } }],
            } } },
    { name: 'survey: pattern actions anchor to the first/last expanded item',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50,
            actions: [{ on: 'start', do: 'camera.capture' }, { on: 'reached', do: 'payload.release' }] } },
    { name: 'survey: every lane dropped -> empty expansion warning',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, accept_radius: 500 } },
    { name: 'survey: more than 400 expanded items is an error',
        pattern: { pattern: 'survey', area: WIDE, spacing: 2, alt: 50 } },

    // ---- survey: concave (TS-only cell decomposition) -------------------
    { name: 'survey: L-shape flies as cells',
        pattern: { pattern: 'survey', area: LSHAPE, spacing: 40, alt: 50 } },
    { name: 'survey: U-shape flies as cells',
        pattern: { pattern: 'survey', area: USHAPE, spacing: 40, alt: 50 } },
    { name: 'survey: notch on the start side',
        from: [30.001, 30.998],
        pattern: { pattern: 'survey', area: NOTCH, spacing: 40, alt: 50 } },
    { name: 'survey: self-intersecting area is a validator error',
        pattern: { pattern: 'survey', area: BOWTIE, spacing: 40, alt: 50 } },

    // ---- corridor -------------------------------------------------------
    { name: 'corridor: straight path, 3 offset lanes',
        pattern: { pattern: 'corridor', path: [[30, 31], [30, 31.002]], width: 60, spacing: 30, alt: 50 } },
    { name: 'corridor: 45-degree turn',
        pattern: { pattern: 'corridor',
            path: [[30, 31], [30.002, 31.002], [30.002, 31.004]],
            width: 40, spacing: 20, alt: 50 } },
    { name: 'corridor: 120-degree turn',
        pattern: { pattern: 'corridor',
            path: [[30, 31], [30.002, 31.001], [30.0025, 31.0003]],
            width: 30, spacing: 15, alt: 50 } },
    { name: 'corridor: too-sharp turn folds the inside lane (PAT-CORRIDOR-TURN)',
        pattern: { pattern: 'corridor',
            path: [[30, 31], [30.002, 31], [30.0005, 30.9995]],
            width: 80, spacing: 40, alt: 50 } },
    { name: 'corridor: cam_trigger arms per lane',
        pattern: { pattern: 'corridor', path: [[30, 31], [30, 31.002]], width: 40, spacing: 20,
            alt: 60, cam_trigger: { dist_m: 8 } } },
    { name: 'corridor: from picks the nearest lane end',
        from: [30.001, 30.999],
        pattern: { pattern: 'corridor', path: [[30, 31], [30, 31.002]], width: 60, spacing: 30, alt: 50 } },
    { name: 'corridor: overshoot stretches every lane',
        pattern: { pattern: 'corridor', path: [[30, 31], [30, 31.002]], width: 40, spacing: 20,
            alt: 50, overshoot: 15 } },

    // ---- orbit / expanding_square ----------------------------------------
    { name: 'orbit: entry wp + loiter turns',
        pattern: { pattern: 'orbit', center: [30, 31], r: 100, turns: 3, alt: 60 } },
    { name: 'orbit: cam_trigger wraps the whole pattern',
        pattern: { pattern: 'orbit', center: [30, 31], r: 100, turns: 2, alt: 60,
            cam_trigger: { dist_m: 5 } } },
    { name: 'expanding_square: step 50 max_r 120',
        pattern: { pattern: 'expanding_square', center: [30, 31], step: 50, max_r: 120, alt: 40 } },
    { name: 'expanding_square: heading 90',
        pattern: { pattern: 'expanding_square', center: [30, 31], step: 50, max_r: 80, alt: 40, heading: 90 } },

    // ---- validator errors -------------------------------------------------
    { name: 'pattern: spacing and footprint together is an error',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40, alt: 50, footprint: FOOTPRINT } },
    { name: 'pattern: neither spacing nor footprint on survey is an error',
        pattern: { pattern: 'survey', area: SQ200, alt: 50 } },
    { name: "pattern: cam_trigger 'auto' without vfov_deg is an error",
        pattern: { pattern: 'survey', area: SQ200, alt: 50,
            footprint: { hfov_deg: 73, side_overlap: 0.7, front_overlap: 0.8 }, cam_trigger: 'auto' } },
    { name: "pattern: cam_trigger 'auto' without front_overlap is an error",
        pattern: { pattern: 'survey', area: SQ200, alt: 50,
            footprint: { hfov_deg: 73, vfov_deg: 53, side_overlap: 0.7 }, cam_trigger: 'auto' } },
    { name: 'pattern: missing alt is an error',
        pattern: { pattern: 'survey', area: SQ200, spacing: 40 } },
];

/* ------------------------------------------------------------------ *
 *  The harness: authored steps -> validate -> expand -> record        *
 * ------------------------------------------------------------------ */

function fn_makeOp(steps: unknown[]): Operation {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'pat_test',
        roles: { solo: { count: 1 } },
        missions: {
            solo: { main: { trigger: 'op.start', end: 'hold', steps } },
        },
    } as unknown as Operation;
}

function fn_caseSteps(c: PatternCase): Record<string, unknown>[] {
    const steps: Record<string, unknown>[] = [];
    if (c.from !== undefined) {
        steps.push({ id: 'w0', nav: 'wp', pos: [c.from[0], c.from[1], 50] });
    }
    steps.push({ id: c.id ?? 'pat', ...c.pattern });
    return steps;
}

/**
 * The recorded outcome of a case: either the expanded mission steps plus
 * the expansion notes, or the validation/expansion error messages.
 */
function fn_run(c: PatternCase): { expect?: Step[]; notes?: string[]; errors?: string[] } {
    const op = fn_makeOp(fn_caseSteps(c));
    const v = validateOperation(op);
    if (!v.ok || v.operation === undefined) {
        return { errors: v.errors.map((e) => `${e.path}: ${e.message}`) };
    }
    const expanded = fn_expandPatterns(v.operation);
    const errors = expanded.notes.filter((n) => n.level === 'error');
    if (errors.length > 0) {
        return { errors: errors.map((n) => `${n.path}: ${n.message}`) };
    }
    const mission = expanded.op.missions?.solo?.main;
    const notes = expanded.notes.map((n) => `${n.path}: ${n.message}`);
    const out: { expect?: Step[]; notes?: string[] } = { expect: mission?.steps ?? [] };
    if (notes.length > 0) out.notes = notes;
    return out;
}

/* ------------------------------------------------------------------ *
 *  Vector cases — regenerated only with UPDATE_PATTERNS=1             *
 * ------------------------------------------------------------------ */

const GENERATED: PatternCase[] = CASES.map((c) => {
    const entry: PatternCase = { name: c.name, pattern: c.pattern };
    if (c.from !== undefined) entry.from = c.from;
    if (c.id !== undefined) entry.id = c.id;
    return { ...entry, ...fn_run(c) };
});

if (UPDATE_PATTERNS) {
    require('fs').writeFileSync(
        `${__dirname}/__fixtures__/pattern_vectors.json`,
        `${JSON.stringify({
            v: 1,
            ts_only: true,
            comment: 'TASK-P4B-03A pattern expansion vectors. `pattern` is the authored step body; `expect` the expanded mission steps, `notes` the info/warn findings, `errors` the validator/expansion errors. TS only — the C++ twin stays convex-only and has no pattern steps.',
            cases: GENERATED,
        }, null, 2)}\n`,
    );
}

const FIXTURE = (vectors as unknown) as { v: number; cases: PatternCase[] };
const EFFECTIVE = UPDATE_PATTERNS ? GENERATED : FIXTURE.cases;

describe('TASK-P4B-03A patterns — expansion vectors', () => {
    it('the fixture covers every authored case', () => {
        expect(EFFECTIVE.length).toBe(CASES.length);
    });
    for (let i = 0; i < CASES.length; ++i) {
        const c = CASES[i];
        // eslint-disable-next-line jest/valid-title -- dynamic vector names
        it(c.name, () => {
            const fc = EFFECTIVE[i];
            expect(fc).not.toBeUndefined();
            expect(fc.name).toBe(c.name);
            const r = fn_run(c);
            const actual: Record<string, unknown> = {};
            if (r.expect !== undefined) actual.expect = r.expect;
            if (r.notes !== undefined) actual.notes = r.notes;
            if (r.errors !== undefined) actual.errors = r.errors;
            const wanted: Record<string, unknown> = {};
            if (fc.expect !== undefined) wanted.expect = fc.expect;
            if (fc.notes !== undefined) wanted.notes = fc.notes;
            if (fc.errors !== undefined) wanted.errors = fc.errors;
            expect(actual).toEqual(wanted);
        });
    }
});

/* ------------------------------------------------------------------ *
 *  Convex conformance: the pattern survey IS the P4B-03 lawnmower      *
 * ------------------------------------------------------------------ */

interface GeoVectorCase {
    name: string;
    gen?: string;
    params?: Record<string, unknown>;
    expect?: { items?: { pos: [number, number]; tag: string }[] };
    error?: string;
}

const GEO_CASES = (geoVectors as unknown) as { cases: GeoVectorCase[] };

describe('TASK-P4B-03A patterns — convex lawnmower conformance', () => {
    const lmCases = GEO_CASES.cases.filter(
        // skip_lanes has no pattern expression (it changes the serpentine
        // order itself) — only the all-lane vectors are comparable.
        (c) => c.gen === 'lawnmower' && c.expect !== undefined && c.expect.items !== undefined
            && ((c.params?.skip_lanes as number[] | undefined) ?? []).length === 0);
    it('the fixture holds convex lawnmower vectors to check', () => {
        expect(lmCases.length).toBeGreaterThan(0);
    });
    for (const c of lmCases) {
        // eslint-disable-next-line jest/valid-title -- dynamic vector names
        it(`${c.name} expands to the same points`, () => {
            const p = c.params ?? {};
            const kept = (c.expect?.items ?? []).map((i) => ({ pos: i.pos, tag: i.tag }));
            const patternStep: Record<string, unknown> = {
                id: 'pat', pattern: 'survey', area: p.area, spacing: p.spacing,
                alt: p.alt ?? 50,
            };
            if (p.heading !== undefined) patternStep.heading = p.heading;
            if (p.accept !== undefined) patternStep.accept_radius = p.accept;
            const steps: Record<string, unknown>[] = [];
            if (p.from !== undefined) {
                const from = p.from as number[];
                steps.push({ id: 'w0', nav: 'wp', pos: [from[0], from[1], p.alt ?? 50] });
            }
            steps.push(patternStep);
            const v = validateOperation(fn_makeOp(steps));
            expect(v.ok).toBe(true);
            const expanded = fn_expandPatterns(v.operation as Operation);
            const produced = (expanded.op.missions?.solo?.main.steps ?? [])
                .filter((s) => 'parent' in s && s.parent === 'pat' && 'nav' in s)
                .map((s) => {
                    const n = s as { pos?: [number, number, number?]; tag?: string };
                    return { pos: [n.pos?.[0], n.pos?.[1]], tag: n.tag };
                });
            expect(produced).toEqual(kept);
        });
    }
});

/* ------------------------------------------------------------------ *
 *  Compile-level checks: DO items, manifest step/sub, ordering        *
 * ------------------------------------------------------------------ */

const BINDING = { role: 'solo', vehicle: 'copter' } as const;

describe('TASK-P4B-03A patterns — compile', () => {
    it('a survey compiles to wp + per-lane DO_SET_CAM_TRIGG_DIST (206) items', () => {
        const res = compileOperation(fn_makeOp([
            { id: 'w0', nav: 'wp', pos: [30.001, 30.998, 50] },
            { id: 'pat', pattern: 'survey', area: SQ200, alt: 60,
                frame: 'terrain', footprint: FOOTPRINT, cam_trigger: 'auto' },
        ]), BINDING);
        expect(res.errors).toEqual([]);
        const pkg = res.package;
        expect(pkg).not.toBeUndefined();
        if (pkg === undefined) return;
        // the trigger distance: 2*60*tan(53/2)*(1-0.8) = 11.97
        const trigg = pkg.fc_items.filter((i) => i.c === 206);
        expect(trigg.length).toBeGreaterThanOrEqual(2);
        // on/off alternate: on items carry [dist,0,1,0,0,0,0], off all-zero
        expect(trigg[0].mv).toEqual([11.97, 0, 1, 0, 0, 0, 0]);
        expect(trigg[1].mv).toEqual([0, 0, 0, 0, 0, 0, 0]);
        // manifest: every expanded row keeps step='pat' + its sub tag
        const rows = pkg.manifest.filter((r) => r.step === 'pat');
        expect(rows.length).toBeGreaterThan(0);
        for (const r of rows) {
            expect(typeof r.sub).toBe('string');
        }
        // the DO rows are set.cam_trigg between the lane's wp rows
        const kinds = rows.map((r) => r.kind);
        expect(kinds).toContain('set.cam_trigg');
        // seq order per lane: wp, DO_on, wp, DO_off
        const laneSeq = rows.filter((r) => r.sub === 'lane0_a' || r.sub === 'lane0_b')
            .map((r) => r.seq ?? -1);
        for (let i = 1; i < laneSeq.length; ++i) {
            expect(laneSeq[i]).toBeGreaterThan(laneSeq[i - 1]);
        }
        // nav.wp rows carry terrain frame (MAV_FRAME_GLOBAL_TERRAIN_ALT = 10)
        for (const r of rows.filter((row) => row.kind === 'nav.wp')) {
            expect(pkg.fc_items[(r.seq ?? 0) - 1].ft).toBe(10);
        }
    });

    it('lane_actions fire at the geometric ends, one action row each', () => {
        const res = compileOperation(fn_makeOp([
            { id: 'w0', nav: 'wp', pos: [30.001, 30.998, 50] },
            { id: 'pat', pattern: 'survey', area: SQ200, spacing: 100, alt: 50,
                lane_actions: {
                    start: [{ on: 'reached', do: 'camera.record', with: { on: 1 } }],
                    end: [{ on: 'reached', do: 'camera.record', with: { on: 0 } }],
                } },
        ]), BINDING);
        expect(res.errors).toEqual([]);
        const pkg = res.package;
        if (pkg === undefined) return;
        const acts = pkg.manifest.filter((r) => r.kind === 'action');
        // one lane -> one start action at _a and one end action at _b
        const starts = acts.filter((r) => r.sub === 'lane0_a');
        const ends = acts.filter((r) => r.sub === 'lane0_b');
        expect(starts.length).toBe(1);
        expect(ends.length).toBe(1);
        expect(starts[0].on).toBe('reached');
        expect(ends[0].on).toBe('reached');
        // the at_seq is the seq of the tagged nav row itself
        const aSeq = pkg.manifest.find((r) => r.sub === 'lane0_a' && r.kind === 'nav.wp')?.seq;
        const bSeq = pkg.manifest.find((r) => r.sub === 'lane0_b' && r.kind === 'nav.wp')?.seq;
        expect(starts[0].at_seq).toBe(aSeq);
        expect(ends[0].at_seq).toBe(bSeq);
    });

    it('an orbit compiles to entry wp + loiter turns', () => {
        const res = compileOperation(fn_makeOp([
            { id: 'pat', pattern: 'orbit', center: [30, 31], r: 100, turns: 3, alt: 60 },
        ]), BINDING);
        expect(res.errors).toEqual([]);
        const pkg = res.package;
        if (pkg === undefined) return;
        const navKinds = pkg.manifest.filter((r) => r.step === 'pat').map((r) => `${r.kind}:${r.sub}`);
        expect(navKinds).toEqual(['nav.wp:entry', 'nav.loiter:orbit']);
        const loiter = pkg.fc_items.find((i) => i.c === 18);
        expect(loiter).not.toBeUndefined();
        expect(loiter?.mv[0]).toBe(3);
        expect(loiter?.mv[2]).toBe(100);
    });
});

/* ------------------------------------------------------------------ *
 *  Validator errors — one asserted path/message each                  *
 * ------------------------------------------------------------------ */

describe('TASK-P4B-03A patterns — validator errors', () => {
    const bad = (pattern: Record<string, unknown>, stepsBefore: Record<string, unknown>[] = []): ReturnType<typeof validateOperation> =>
        validateOperation(fn_makeOp([...stepsBefore, { id: 'pat', ...pattern }]));

    it('an authored set cam_trigg is rejected (internal kind)', () => {
        const v = validateOperation(fn_makeOp([
            { id: 'w0', nav: 'wp', pos: [30, 31, 50] },
            { id: 's1', set: 'cam_trigg', dist_m: 5 },
            { id: 'w1', nav: 'wp', pos: [30.001, 31, 50] },
        ]));
        expect(v.ok).toBe(false);
        expect(v.errors.some((e) => e.path === 'missions.solo.main.steps[1].set' && e.message.includes('cam_trigg'))).toBe(true);
    });

    it('authored parent/tag fields are rejected', () => {
        const v = validateOperation(fn_makeOp([
            { id: 'w0', nav: 'wp', pos: [30, 31, 50], parent: 'x', tag: 'lane0_a' },
        ]));
        expect(v.ok).toBe(false);
        expect(v.errors.some((e) => e.path === 'missions.solo.main.steps[0].parent')).toBe(true);
        expect(v.errors.some((e) => e.path === 'missions.solo.main.steps[0].tag')).toBe(true);
    });

    it('an unknown pattern kind is rejected', () => {
        const v = bad({ pattern: 'hexgrid', alt: 50 });
        expect(v.ok).toBe(false);
        expect(v.errors.some((e) => e.path === 'missions.solo.main.steps[0].pattern')).toBe(true);
    });

    it('a pattern step counts as a flight step (sensor mixing errors)', () => {
        const v = validateOperation(fn_makeOp([
            { id: 'd0', do: 'sdr.scan', with: { f_start: 100, f_end: 200 } },
            { id: 'pat', pattern: 'orbit', center: [30, 31], r: 100, turns: 2, alt: 60 },
        ]));
        // the mission is a flight mission (the pattern makes it so), so
        // the sensor-only `do` step is illegal in it
        expect(v.ok).toBe(false);
    });

    it('lane_actions over 4 entries are rejected', () => {
        const v = bad({ pattern: 'survey', area: SQ200, spacing: 40, alt: 50,
            lane_actions: {
                start: [
                    { on: 'reached', do: 'camera.capture' },
                    { on: 'reached', do: 'camera.capture' },
                    { on: 'reached', do: 'camera.capture' },
                    { on: 'reached', do: 'camera.capture' },
                    { on: 'reached', do: 'camera.capture' },
                ],
            } });
        expect(v.ok).toBe(false);
        expect(v.errors.some((e) => e.path === 'missions.solo.main.steps[0].lane_actions.start')).toBe(true);
    });

    it('lane_actions must fire on reached', () => {
        const v = bad({ pattern: 'survey', area: SQ200, spacing: 40, alt: 50,
            lane_actions: { start: [{ on: 'start', do: 'camera.capture' }] } });
        expect(v.ok).toBe(false);
        expect(v.errors.some((e) => e.path === 'missions.solo.main.steps[0].lane_actions.start[0].on')).toBe(true);
    });

    it('pattern fields on a nav step warn (not silent)', () => {
        const v = validateOperation(fn_makeOp([
            { id: 'w0', nav: 'wp', pos: [30, 31, 50], area: SQ200, cam_trigger: 'auto' },
        ]));
        expect(v.warnings.some((w) => w.path === 'missions.solo.main.steps[0].area')).toBe(true);
        expect(v.warnings.some((w) => w.path === 'missions.solo.main.steps[0].cam_trigger')).toBe(true);
    });
});
