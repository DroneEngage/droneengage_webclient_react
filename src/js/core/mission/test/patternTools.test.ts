/**
 * TASK-P6-03B — the pattern tools' pure side: the insert gate, the
 * drawn-shape → authored-step mapping, the geometry edit patches, the
 * lane model the map draws, "convert to waypoints", and the explode
 * round-trip against compile (fc_items equal except dropped camera
 * triggers / renamed manifest rows).
 *
 * The map/panel shells are Leaflet/React; what Jest can pin is the
 * pure model they all share — workspace/patternProjection.
 */

import { validateOperation, fn_missionIsSensor } from '../validate';
import { compileOperation } from '../compile';
import { js_opStore } from '../workspace/opStore';
import {
    fn_patternGate, fn_patternNewId, fn_patternStepFor, fn_patternSelected,
    fn_patternVertices, fn_patternVertexPatch, fn_patternInsertVertex,
    fn_patternDeleteVertex, fn_patternCenterPatch, fn_patternRadiusPatch,
    fn_patternHeadingPatch, fn_patternDraw, fn_patternSummary,
    fn_patternExplodeOp, fn_patternGeom, PATTERN_KINDS,
} from '../workspace/patternProjection';
import type { Operation, PatternStep, Step } from '../types';
import surveyConvexOp from './__golden__/pattern_survey_convex.op.json';
import surveyConcaveOp from './__golden__/pattern_survey_concave_terrain.op.json';
import corridorTriggOp from './__golden__/pattern_corridor_camtrigg.op.json';
import orbitOp from './__golden__/pattern_orbit.op.json';

// jest injects describe/it/expect at runtime; no @types/jest is installed.
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare function beforeEach(fn: () => void): void;
declare const console: { info(...a: unknown[]): void };
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeTruthy(): void;
    toContain(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    not: {
        toBe(expected: unknown): void; toBeNull(): void; toBeUndefined(): void;
        toBeTruthy(): void; toContain(expected: unknown): void;
    };
};
/* eslint-enable no-unused-vars */

const SQ200: [number, number][] = [[30, 31], [30.002, 31], [30.002, 31.002], [30, 31.002]];
const USHAPE: [number, number][] = [[30, 31], [30.002, 31], [30.002, 31.002],
    [30.0018, 31.002], [30.0018, 31.0005], [30.0002, 31.0005], [30.0002, 31.002], [30, 31.002]];
const FOOTPRINT = { hfov_deg: 73, vfov_deg: 53, side_overlap: 0.7, front_overlap: 0.8 };

function fn_makeOp(steps: unknown[], role = 'solo', mid = 'main'): Operation {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'pattools_test',
        roles: { [role]: { count: 1 } },
        missions: {
            [role]: { [mid]: { trigger: 'op.start', end: 'hold', steps } },
        },
    } as unknown as Operation;
}

const BINDING = { role: 'solo', vehicle: 'copter' } as const;

/** golden doc minus the fixture-only keys (golden.test.ts convention). */
function fn_opDoc(p_op: unknown): Operation {
    const doc = Object.assign({}, p_op) as Record<string, unknown>;
    delete doc._test;
    delete doc._note;
    return doc as unknown as Operation;
}

/** index of a mission's first pattern step (-1 when none). */
function fn_patIndex(p_op: Operation, p_mid = 'main'): number {
    const steps = p_op.missions?.solo?.[p_mid]?.steps ?? [];
    return steps.findIndex((s) => s !== null && typeof s === 'object' && 'pattern' in s);
}

/**
 * Narrowing guard that fails the test by throwing (jest/no-conditional-
 * expect forbids an expect() inside the `if (x === null) return` idiom).
 */
function fn_must<T>(p_value: T | null, p_label: string): T {
    if (p_value === null) throw new Error(`expected ${p_label} to be non-null`);
    return p_value;
}

/* ------------------------------------------------------------------ *
 *  The insert gate + step ids + drawn-shape → authored step            *
 * ------------------------------------------------------------------ */

describe('TASK-P6-03B pattern tools — gate + drawn step', () => {
    it('PATTERN_KINDS names the four supported types', () => {
        expect(PATTERN_KINDS)
            .toEqual(['survey', 'corridor', 'orbit', 'expanding_square']);
    });

    it('the gate refuses without an op / selection / on the wrong mission kinds', () => {
        expect(fn_patternGate(null)).toEqual({ ok: false, reason: 'noop' });
        const op = fn_makeOp([]);
        expect(fn_patternGate(op, {})).toEqual({ ok: false, reason: 'nomission' });
        // static role
        const stat = fn_makeOp([]) as unknown as Record<string, unknown>;
        (stat.roles as Record<string, unknown>).solo = { count: 1, vehicle: 'static' };
        expect(fn_patternGate(stat as unknown as Operation,
            { role: 'solo', mission: 'main' })).toEqual({ ok: false, reason: 'static' });
        // template mission (gen) refuses
        const tpl = fn_makeOp([]) as unknown as Record<string, unknown>;
        ((tpl.missions as Record<string, Record<string, Record<string, unknown>>>)
            .solo.main).gen = { type: 'lawnmower' };
        expect(fn_patternGate(tpl as unknown as Operation,
            { role: 'solo', mission: 'main' })).toEqual({ ok: false, reason: 'template' });
        // sensor mission (the validator's own predicate) refuses
        const sensor = fn_makeOp([
            { id: 's1', watch: { target: 'uav', on_event: 'v1' } },
        ]);
        expect(fn_missionIsSensor(sensor.missions?.solo?.main ?? {})).toBe(true);
        expect(fn_patternGate(sensor,
            { role: 'solo', mission: 'main' })).toEqual({ ok: false, reason: 'sensor' });
    });

    it('inserts after the selected step, else at the mission end', () => {
        const op = fn_makeOp([
            { id: 't', nav: 'takeoff' },
            { id: 'w0', nav: 'wp', pos: [30, 31, 50] },
            { id: 'r', nav: 'rtl' },
        ]);
        expect(fn_patternGate(op, { role: 'solo', mission: 'main', step: 'w0' }))
            .toEqual({ ok: true, role: 'solo', mission: 'main', index: 2 });
        expect(fn_patternGate(op, { role: 'solo', mission: 'main' }))
            .toEqual({ ok: true, role: 'solo', mission: 'main', index: 3 });
    });

    it('first-free ids count up per kind inside the mission', () => {
        const op = fn_makeOp([
            { id: 'survey_1', pattern: 'survey', area: SQ200, spacing: 40, alt: 50 },
            { id: 'survey_3', pattern: 'survey', area: SQ200, spacing: 40, alt: 50 },
        ]);
        const mission = op.missions?.solo?.main;
        expect(fn_patternNewId(mission, 'survey')).toBe('survey_2');
        expect(fn_patternNewId(mission, 'orbit')).toBe('orbit_1');
    });

    it('a finished draw becomes the authored step for every kind', () => {
        const mission = fn_makeOp([]).missions?.solo?.main;
        const survey = fn_patternStepFor('survey',
            { type: 'polygon', points: SQ200 }, mission);
        expect(survey?.pattern).toBe('survey');
        expect(survey?.id).toBe('survey_1');
        expect(survey?.area?.length).toBe(4);
        expect(survey?.spacing).toBe(40);
        const corr = fn_patternStepFor('corridor',
            { type: 'line', points: [[30, 31], [30, 31.002]] }, mission);
        expect(corr?.path?.length).toBe(2);
        expect(corr?.width).toBe(40);
        const orb = fn_patternStepFor('orbit',
            { type: 'circle', center: [30, 31], radius: 120 }, mission);
        expect(orb?.r).toBe(120);
        expect(orb?.turns).toBe(2);
        const sq = fn_patternStepFor('expanding_square',
            { type: 'circle', center: [30, 31], radius: 150 }, mission);
        expect(sq?.max_r).toBe(150);
        expect(sq?.step).toBe(50);
        // defaults: camera values only land on lane kinds
        const cam = fn_patternStepFor('survey',
            { type: 'polygon', points: SQ200 }, mission,
            { footprint: FOOTPRINT, cam_trigger: 'auto' });
        expect(cam?.footprint).toEqual(FOOTPRINT);
        expect(cam?.spacing).toBeUndefined();
        expect(cam?.cam_trigger).toBe('auto');
    });

    it('a drawn polygon inserts as a step that validates (draw → insert)', () => {
        // the map layer's gesture: shape -> step -> addStep into the gate slot
        const op = fn_makeOp([
            { id: 't', nav: 'takeoff', alt: 30 },
            { id: 'w0', nav: 'wp', pos: [30, 31, 50] },
        ]);
        const gate = fn_patternGate(op, { role: 'solo', mission: 'main', step: 'w0' });
        expect(gate.ok).toBe(true);
        const step = fn_patternStepFor('survey',
            { type: 'polygon', points: SQ200 }, op.missions?.solo?.main);
        expect(step).not.toBeNull();
        if (step === null || gate.ok !== true) return;
        const steps = [...(op.missions?.solo?.main.steps ?? [])];
        steps.splice(gate.index, 0, step as Step);
        const next = fn_makeOp(steps);
        const v = validateOperation(next);
        expect(v.ok).toBe(true);
        const found = v.operation?.missions?.solo?.main.steps?.[2];
        expect((found as PatternStep).pattern).toBe('survey');
    });
});

/* ------------------------------------------------------------------ *
 *  Geometry edit patches (what each map gesture dispatches)            *
 * ------------------------------------------------------------------ */

describe('TASK-P6-03B pattern tools — geometry patches', () => {
    const survey: PatternStep = {
        id: 'survey_1', pattern: 'survey', area: SQ200, spacing: 40, alt: 50,
    };
    const corr: PatternStep = {
        id: 'corr_1', pattern: 'corridor',
        path: [[30, 31], [30, 31.002]], width: 40, spacing: 20, alt: 50,
    };
    const orb: PatternStep = {
        id: 'orb_1', pattern: 'orbit', center: [30, 31], r: 100, turns: 2, alt: 60,
    };
    const sq: PatternStep = {
        id: 'sq_1', pattern: 'expanding_square', center: [30, 31], step: 50, max_r: 120, alt: 40,
    };

    it('vertex drag / midpoint insert / delete (with the min-vertex guard)', () => {
        const move = fn_patternVertexPatch(survey, 0, [30.5, 31.5]);
        expect(move).toEqual({ area: [[30.5, 31.5], ...SQ200.slice(1)] });
        const ins = fn_patternInsertVertex(corr, 0, [30, 31.001]);
        expect((ins?.path as number[][]).length).toBe(3);
        const del = fn_patternDeleteVertex(survey, 0);
        expect((del?.area as number[][]).length).toBe(3);
        // a triangle cannot lose a vertex; a 2-point corridor cannot either
        const tri: PatternStep = { ...survey, area: SQ200.slice(0, 3) };
        expect(fn_patternDeleteVertex(tri, 0)).toBeNull();
        expect(fn_patternDeleteVertex(corr, 0)).toBeNull();
        // a center-driven kind has no vertex patches
        expect(fn_patternVertexPatch(orb, 0, [30, 31])).toBeNull();
    });

    it('fn_patternVertices returns the draggable anchors (none for centre kinds)', () => {
        expect(fn_patternVertices(survey).length).toBe(4);
        expect(fn_patternVertices(corr).length).toBe(2);
        expect(fn_patternVertices(orb)).toEqual([]);
        expect(fn_patternVertices(sq)).toEqual([]);
    });

    it('center / radius / heading handles produce their patches', () => {
        expect(fn_patternCenterPatch(orb, [30.1, 31.1]))
            .toEqual({ center: [30.1, 31.1] });
        // a handle dragged 200 m east of the centre resizes the radius
        const east = fn_patternRadiusPatch(orb, [30, 31.002116]);
        expect(east?.r).toBeGreaterThan(190);
        expect(east?.r).toBeLessThan(220);
        const sqR = fn_patternRadiusPatch(sq, [30, 31.001058]);
        expect(sqR?.max_r).toBeGreaterThan(90);
        // the rotate handle north of the anchor => heading 0
        const h0 = fn_patternHeadingPatch(survey, [30.002, 31]);
        expect(h0).not.toBeNull();
        // the rotate handle is a survey / expanding_square surface
        expect(fn_patternHeadingPatch(corr, [30, 31])).toBeNull();
    });
});

/* ------------------------------------------------------------------ *
 *  The lane model the map draws + the summary numbers                  *
 * ------------------------------------------------------------------ */

describe('TASK-P6-03B pattern tools — lane model + summary', () => {
    it('a convex survey produces numbered lanes + transits + the S item', () => {
        const op = fn_makeOp([
            { id: 'w0', nav: 'wp', pos: [30.001, 30.998, 50] },
            { id: 'survey_a', pattern: 'survey', area: SQ200, spacing: 40, alt: 50 },
        ]);
        const draw = fn_patternDraw(op, 'solo', 'main', 1);
        expect(draw).not.toBeNull();
        if (draw === null) return;
        expect(draw.laneCount).toBeGreaterThan(3);
        expect(draw.transits.length).toBe(draw.laneCount - 1);
        for (const l of draw.lanes) {
            expect(l.pts.length).toBe(2);
            expect(l.m).toBeGreaterThan(100);
        }
        // cells of a convex square: exactly one
        expect(draw.cellCount).toBe(1);
        // the "S" marker is the first expanded nav item
        expect(draw.items[0].tag).toContain('lane');
        const s = fn_patternSummary(draw, draw.step.speed);
        expect(s.lanes).toBe(draw.laneCount);
        expect(s.items).toBe(draw.itemCount);
        expect(s.items).toBeLessThanOrEqual(s.limit);
        expect(s.photos).toBeNull();      // no camera trigger
        expect(s.etaS).toBeNull();        // no authored speed
    });

    it('a concave survey decomposes into numbered cells', () => {
        const op = fn_makeOp([
            { id: 'pat', pattern: 'survey', area: USHAPE, spacing: 40, alt: 50 },
        ]);
        const draw = fn_patternDraw(op, 'solo', 'main', 0);
        expect(draw).not.toBeNull();
        if (draw === null) return;
        expect(draw.cellCount).toBe(2);
        expect(draw.cells.map((c) => c.index)).toEqual([0, 1]);
        expect(draw.laneCount).toBeGreaterThan(2);
    });

    it('a camera-mode survey resolves spacing/trigger/photos', () => {
        const op = fn_makeOp([
            { id: 'pat', pattern: 'survey', area: SQ200, alt: 60, frame: 'terrain',
                footprint: FOOTPRINT, cam_trigger: 'auto' },
        ]);
        const draw = fn_must(fn_patternDraw(op, 'solo', 'main', 0), 'draw');
        // 2*60*tan(73/2)*(1-0.7) ~= 31.9 m spacing; trigg dist 11.97 m
        expect(draw.spacingM).toBeGreaterThan(25);
        expect(draw.triggDistM).toBe(11.97);
        const s = fn_patternSummary(draw, 10);
        expect(s.photos).toBe(Math.floor(draw.laneM / 11.97));
        expect(s.etaS).toBe(draw.totalM / 10);
    });

    it('an orbit draws one lane spanning every item', () => {
        const op = fn_makeOp([
            { id: 'orb', pattern: 'orbit', center: [30, 31], r: 100, turns: 3, alt: 60 },
        ]);
        const draw = fn_must(fn_patternDraw(op, 'solo', 'main', 0), 'draw');
        expect(draw.laneCount).toBe(1);
        expect(draw.items.length).toBe(2);   // entry wp + orbit loiter
    });

    it('fn_patternSelected resolves the shared selection to the index', () => {
        const op = fn_makeOp([
            { id: 'w0', nav: 'wp', pos: [30, 31, 50] },
            { id: 'pat', pattern: 'orbit', center: [30, 31], r: 100, alt: 60 },
        ]);
        const sel = fn_patternSelected(op, { role: 'solo', mission: 'main', step: 'pat' });
        expect(sel?.role).toBe('solo');
        expect(sel?.mission).toBe('main');
        expect(sel?.index).toBe(1);
        expect(sel?.step.id).toBe('pat');
        expect(fn_patternSelected(op, { role: 'solo', mission: 'main', step: 'w0' })).toBeNull();
        expect(fn_patternSelected(op, { role: 'solo', mission: 'main' })).toBeNull();
        // a center-driven kind counts its one authored handle
        const geom = fn_patternGeom(sel?.step as PatternStep);
        expect(geom.vertices).toBe(1);
    });
});

/* ------------------------------------------------------------------ *
 *  Explode: rename + strip + lane-action preservation + undo           *
 * ------------------------------------------------------------------ */

describe('TASK-P6-03B pattern tools — explode', () => {
    beforeEach(() => {
        js_opStore.fn_dispatch({ type: 'reset' });
    });

    it('renames expanded steps <id>_<tag>, strips parent/tag, keeps actions', () => {
        const op = fn_makeOp([
            { id: 'w0', nav: 'wp', pos: [30.001, 30.998, 50] },
            { id: 'pat', pattern: 'survey', area: SQ200, spacing: 100, alt: 50,
                lane_actions: {
                    start: [{ on: 'reached', do: 'camera.record', with: { on: 1 } }],
                    end: [{ on: 'reached', do: 'camera.record', with: { on: 0 } }],
                } },
            { id: 'r', nav: 'rtl' },
        ]);
        const res = fn_patternExplodeOp(op, 'solo', 'main', 1);
        expect(res).not.toBeNull();
        if (res === null) return;
        expect(res.droppedTrigg).toBe(0);
        const steps = res.op.missions?.solo?.main.steps ?? [];
        // pattern gone; w0/r kept their slots
        expect(steps[0].id).toBe('w0');
        expect(steps[steps.length - 1].id).toBe('r');
        for (const s of steps) {
            const rec = s as unknown as Record<string, unknown>;
            expect('parent' in rec).toBe(false);
            expect('tag' in rec).toBe(false);
            expect('pattern' in rec).toBe(false);
        }
        // lane actions live on the renamed _a/_b endpoints
        const a = steps.find((s) => s.id === 'pat_lane0_a') as Record<string, unknown> | undefined;
        const b = steps.find((s) => s.id === 'pat_lane0_b') as Record<string, unknown> | undefined;
        expect(a?.actions).toEqual([{ on: 'reached', do: 'camera.record', with: { on: 1 } }]);
        expect(b?.actions).toEqual([{ on: 'reached', do: 'camera.record', with: { on: 0 } }]);
        // the exploded op validates (no internal-only steps leak out)
        expect(validateOperation(res.op).ok).toBe(true);
    });

    it('camera triggers are dropped (and counted) — they cannot be authored', () => {
        const op = fn_opDoc(corridorTriggOp);
        const i = fn_patIndex(op);
        const res = fn_must(fn_patternExplodeOp(op, 'solo', 'main', i), 'res');
        expect(res.droppedTrigg).toBeGreaterThan(0);
        expect(validateOperation(res.op).ok).toBe(true);
    });

    it('undo restores the authored pattern', () => {
        const op = fn_opDoc(surveyConvexOp);
        const i = fn_patIndex(op);
        js_opStore.fn_dispatch({ type: 'load', op });
        const res = fn_must(fn_patternExplodeOp(op, 'solo', 'main', i), 'res');
        const c = js_opStore.fn_dispatch({ type: 'commit', op: res.op });
        expect(c.ok).toBe(true);
        const mid = js_opStore.fn_getSnapshot().op?.missions?.solo?.main;
        expect(fn_patIndex(js_opStore.fn_getSnapshot().op as Operation)).toBe(-1);
        const u = js_opStore.fn_dispatch({ type: 'undo' });
        expect(u.ok).toBe(true);
        const back = js_opStore.fn_getSnapshot().op as Operation;
        expect(back).toEqual(op);
        expect(fn_patIndex(back)).toBe(i);
        expect(mid).not.toBeUndefined();
    });
});

/* ------------------------------------------------------------------ *
 *  Explode ⇄ compile round-trip — fc_items identical except manifest   *
 *  step/sub (ids are renamed) and the dropped camera triggers.         *
 * ------------------------------------------------------------------ */

function fn_compileItems(p_op: Operation): { c: number; ft: number; mv: number[] }[] {
    const res = compileOperation(p_op, BINDING);
    expect(res.errors).toEqual([]);
    return (res.package?.fc_items ?? []) as { c: number; ft: number; mv: number[] }[];
}

/** items minus DO_SET_CAM_TRIGG_DIST (c 206 — the internal cam_trigg sets). */
function fn_noTrigg(items: { c: number; ft: number; mv: number[] }[]): unknown[] {
    return items.filter((i) => i.c !== 206);
}

describe('TASK-P6-03B pattern tools — explode round-trip compile', () => {
    it('convex survey + orbit: exploded compiles to identical fc_items', () => {
        for (const golden of [surveyConvexOp, orbitOp]) {
            const op = fn_opDoc(golden);
            const i = fn_patIndex(op);
            const res = fn_must(fn_patternExplodeOp(op, 'solo', 'main', i), 'res');
            expect(res.droppedTrigg).toBe(0);
            const authored = fn_compileItems(op);
            const exploded = fn_compileItems(res.op);
            expect(exploded).toEqual(authored);
        }
    });

    it('concave terrain + corridor trigger: items equal minus dropped 206s', () => {
        for (const golden of [surveyConcaveOp, corridorTriggOp]) {
            const op = fn_opDoc(golden);
            const i = fn_patIndex(op);
            const res = fn_must(fn_patternExplodeOp(op, 'solo', 'main', i), 'res');
            expect(res.droppedTrigg).toBeGreaterThan(0);
            const authored = fn_compileItems(op);
            const exploded = fn_compileItems(res.op);
            // every authored non-trigger item is reproduced verbatim
            expect(exploded).toEqual(fn_noTrigg(authored));
        }
    });
});

/* ------------------------------------------------------------------ *
 *  Live regeneration performance (~300 items → ~50 ms target)          *
 * ------------------------------------------------------------------ */

describe('TASK-P6-03B pattern tools — regeneration performance', () => {
    it('a ~300-item survey expands + projects well under the redraw budget', () => {
        // ~445 x 333 m rectangle, spacing 2 -> ~166 lanes (~330 items)
        const area: [number, number][] = [
            [30, 31], [30.004, 31], [30.004, 31.003], [30, 31.003]];
        const op = fn_makeOp([
            { id: 'pat', pattern: 'survey', area, spacing: 2, alt: 50 },
        ]);
        const t0 = Date.now();
        const draw = fn_must(fn_patternDraw(op, 'solo', 'main', 0), 'draw');
        const ms = Date.now() - t0;
        console.info(`[patternTools perf] ${draw.itemCount} items, ` +
            `${draw.laneCount} lanes — expand+draw in ${ms} ms`);
        expect(draw.itemCount).toBeGreaterThanOrEqual(250);
        expect(draw.itemCount).toBeLessThanOrEqual(400);
        // spec target ~50 ms on a mid-range laptop; a generous bound
        // keeps slow CI runners honest without flaking.
        expect(ms).toBeLessThan(250);
    });
});
