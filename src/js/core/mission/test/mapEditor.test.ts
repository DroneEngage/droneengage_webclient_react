/**
 * TASK-P6-03 — the workspace map editor: pure projection, the map→store
 * action path, and the anchor preview's determinism + alloc conformance.
 *
 * No Leaflet here — the impure layer (plan/js_op_map_editor.js) is a
 * thin diff loop over fn_mapMissions/fn_mapArea/fn_mapFences and every
 * edit gesture lands as one opStore action (updateStep/addStep/
 * deleteStep/setArea/setFence). These tests exercise exactly that path:
 * projection in, gesture helper, dispatch, projection out — plus the
 * anchor preview (fn_anchorPreview) running the same instantiate +
 * allocate pipeline the vehicles and P5-06 checks run.
 */

import { ClssOpStore } from '../workspace/opStore';
import {
    fn_mapMissions, fn_mapArea, fn_mapFences, fn_mapLayerLegend,
    fn_mapStaticRoles, fn_mapFindings, fn_mapDragPatch, fn_mapInsertIndex,
    fn_mapNewWpStep, fn_mapNewFenceId, fn_mapAnchorDefault, fn_mastFootprint,
    fn_placeGeoms, fn_stepPlaceResolved,
} from '../workspace/mapProjection';
import { fn_patternDraw } from '../workspace/patternProjection';
import { fn_anchorPreview, fn_anchorDrawHash } from '../workspace/anchorPreview';
import { compileOperation } from '../compile';
import { fn_verifyOperation } from '../verify/index';
import type { Operation, Mission, Package } from '../types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    toBeDefined(): void;
    toBeUndefined(): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    toHaveLength(expected: number): void;
    toContain(expected: unknown): void;
    toBeCloseTo(expected: number, digits?: number): void;
    not: {
        toBe(expected: unknown): void;
        toBeNull(): void;
        toBeUndefined(): void;
        toEqual(expected: unknown): void;
    };
};
/* eslint-enable no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any -- fixtures mutate loosely-typed docs */

/** ~445×212 m convex op area (the alloc fixture's RECT). */
const RECT = [[30, 31], [30.004, 31], [30.004, 31.002], [30, 31.002]];

const OP_MAP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'map_editor_test',
    area: RECT,
    alt_layers: { base: 40, step: 6, count: 8 },
    events: { 'detect.phone': { target: 'phone', payload: { pos: 'geo' } } },
    roles: {
        searcher: { count: 3, vehicle: 'copter' },
        mast: { count: 1, vehicle: 'static', requires: ['camera'] },
    },
    fences: [
        { id: 'no_fly', shape: 'polygon', keep: 'inside', hard: true,
            points: [[30.001, 31.0005], [30.0015, 31.0005], [30.0015, 31.001]] },
    ],
    missions: {
        searcher: {
            main: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: [30.001, 31.0008, 40] },
                    { id: 'w2', nav: 'wp', pos: [30.002, 31.0008, 40] },
                    {
                        id: 'g', gate: { event: 'detect.phone' },
                        timeout: 45, on_timeout: 'rtl', pos: [30.0025, 31.001],
                    },
                    { id: 'r', nav: 'rtl' },
                ],
                end: 'hold',
            },
            scan: {
                trigger: 'manual',
                steps: [{ id: 'w', nav: 'wp', pos: [30.0015, 31.0015, 40] }],
                end: 'hold',
            },
        },
    },
} as unknown as Operation;

function fn_newStore() {
    const store = new ClssOpStore();
    store.fn_dispatch({ type: 'load', op: OP_MAP, file: { name: 'map.deop' } });
    return store;
}

/** the store's op, loosened for test assertions. */
function fn_opOf(p_store: ClssOpStore): any {
    return p_store.fn_getSnapshot().op;
}

/* ------------------------------------------------------------------ *
 *  Projection                                                         *
 * ------------------------------------------------------------------ */

describe('P6-03 — mapProjection draws the op document', () => {
    test('missions project tracks + marks; selection draws last and editable', () => {
        const groups = fn_mapMissions(OP_MAP, { role: 'searcher', mission: 'main' });
        expect(groups.length).toBe(2);
        const main: any = groups.find((g) => g.mission === 'main');
        const scan: any = groups.find((g) => g.mission === 'scan');
        expect(main.selected).toBe(true);
        expect(scan.selected).toBe(false);
        // the selected mission paints last (on top)
        expect(groups[groups.length - 1].mission).toBe('main');
        // marks: w1/w2 nav + the gate hold; takeoff carries no pos, while
        // rtl draws read-only at the first positioned nav item (home proxy)
        const navMarks = main.marks.filter((m: any) => m.kind === 'nav');
        const holds = main.marks.filter((m: any) => m.kind === 'gate');
        expect(navMarks.length).toBe(3);
        const rtl = navMarks.find((m: any) => m.navKind === 'rtl');
        expect(rtl.pos).toEqual([30.001, 31.0008]);
        expect(rtl.ownPos).toBe(false);
        // MP-0537 review fix — with a home place, rtl draws at home, not
        // at the first waypoint (an air-started mission can be far away)
        const withHome = {
            ...OP_MAP,
            places: { ...((OP_MAP as any).places ?? {}), home: { hint: 'home', pos: [30.2, 31.2] } },
        } as unknown as Operation;
        const mainHome: any = fn_mapMissions(withHome, { role: 'searcher', mission: 'main' })
            .find((g) => g.mission === 'main');
        const rtlHome = mainHome.marks.find((m: any) => m.kind === 'nav' && m.navKind === 'rtl');
        expect(rtlHome.pos).toEqual([30.2, 31.2]);
        expect(rtlHome.ownPos).toBe(false);
        expect(holds.length).toBe(1);
        expect(holds[0].holdLabel).toContain('45s');
        expect(holds[0].holdLabel).toContain('rtl');
        expect(main.tracks.length).toBeGreaterThanOrEqual(1);
        // a track is a line — 'scan' has one positioned step, so it
        // paints no track (the mark covers it); a 1-vertex polyline
        // crashes leaflet-pm's snap scan and kills every draw
        expect(scan.tracks).toHaveLength(0);
        expect(scan.marks).toHaveLength(1);
        // sensor/template distinction — 'scan' is a flight mission here
        expect(scan.kind).toBe('flight');
    });

    test('area, fences, layer legend, static roles, anchor default', () => {
        expect(fn_mapArea(OP_MAP)).toEqual(RECT);
        expect(fn_mapFences(OP_MAP)).toHaveLength(1);
        const legend: any = fn_mapLayerLegend(OP_MAP);
        expect(legend).not.toBeNull();
        expect(legend.count).toBe(8);
        expect(legend.rows[1].alt).toBe(46);
        expect(fn_mapStaticRoles(OP_MAP)).toEqual(['mast']);
        const anchor: any = fn_mapAnchorDefault(OP_MAP);
        expect(anchor).not.toBeNull();
        expect(anchor[0]).toBeCloseTo(30.002, 4);
        expect(anchor[1]).toBeCloseTo(31.001, 4);
    });

    test('GEO/DYN findings with a position become clickable marks', () => {
        const findings: any[] = fn_mapFindings([
            { rule: 'GEO-012', sev: 'error', msg: 'step outside area',
                path: 'missions.searcher.main.steps[1]',
                where: { role: 'searcher', mission: 'main', step: 'w1' } },
            { rule: 'DYN-001', sev: 'warning', msg: 'fence breach',
                path: 'missions.searcher.main',
                data: { anchor: [30.0011, 31.0009] } },
            { rule: 'VER-001', sev: 'info', msg: 'no position', path: 'op' },
        ], OP_MAP);
        expect(findings).toHaveLength(2);
        expect(findings[0].pos).toEqual([30.001, 31.0008]);
        expect(findings[0].where.step).toBe('w1');
        expect(findings[1].pos).toEqual([30.0011, 31.0009]);
    });

    test('the mast footprint projects and the horizon guard drops level rays', () => {
        const fp: any = fn_mastFootprint({
            pos: [30.002, 31.001], heightM: 10, pitchDeg: 30,
            yawDeg: 0, hfovDeg: 60, vfovDeg: 30,
        });
        expect(fp).not.toBeNull();
        expect(fp.length).toBe(4);
        // a camera at/above the horizon bounds nothing
        expect(fn_mastFootprint({
            pos: [30.002, 31.001], heightM: 10, pitchDeg: -5,
            yawDeg: 0, hfovDeg: 60,
        })).toBeNull();
        expect(fn_mastFootprint({
            pos: [30.002, 31.001], heightM: 0, pitchDeg: 30,
            yawDeg: 0, hfovDeg: 60,
        })).toBeNull();
    });
});

/* ------------------------------------------------------------------ *
 *  Map gestures → store actions                                       *
 * ------------------------------------------------------------------ */

describe('P6-03 — map gestures dispatch one store action each', () => {
    test('a marker drag is updateStep — validated, undoable', () => {
        const store = fn_newStore();
        const before = (fn_mapMissions(fn_opOf(store),
            { role: 'searcher', mission: 'main' })
            .find((g) => g.mission === 'main') as any).marks.find((m: any) => m.id === 'w2');
        const patch = fn_mapDragPatch(
            fn_opOf(store).missions.searcher.main.steps[2],
            [30.003, 31.0015]);
        const res = store.fn_dispatch({
            type: 'updateStep', role: 'searcher', mission: 'main',
            index: 2, patch,
        });
        expect(res.ok).toBe(true);
        const after = fn_opOf(store).missions.searcher.main.steps[2];
        expect(after.pos).toEqual([30.003, 31.0015, 40]);   // arity kept
        expect(before.pos).toEqual([30.002, 31.0008]);
        // the projection reads the store — the mark moved
        const moved = (fn_mapMissions(fn_opOf(store),
            { role: 'searcher', mission: 'main' })
            .find((g) => g.mission === 'main') as any).marks.find((m: any) => m.id === 'w2');
        expect(moved.pos).toEqual([30.003, 31.0015]);
        store.fn_dispatch({ type: 'undo' });
        expect(fn_opOf(store).missions.searcher.main.steps[2].pos)
            .toEqual([30.002, 31.0008, 40]);
    });

    test('updateStep patch deletes keys on undefined and renames ids', () => {
        const store = fn_newStore();
        store.fn_dispatch({
            type: 'updateStep', role: 'searcher', mission: 'main',
            index: 0, patch: { accept_radius: 25 },
        });
        expect(fn_opOf(store).missions.searcher.main.steps[0].accept_radius).toBe(25);
        store.fn_dispatch({
            type: 'updateStep', role: 'searcher', mission: 'main',
            index: 0, patch: { accept_radius: undefined },
        });
        expect(fn_opOf(store).missions.searcher.main.steps[0].accept_radius)
            .toBeUndefined();
        const bad = store.fn_dispatch({
            type: 'updateStep', role: 'searcher', mission: 'main',
            index: 0, patch: { id: 'w1' },          // collision
        });
        expect(bad.ok).toBe(false);
    });

    test('context-menu add/insert/delete land through addStep/deleteStep', () => {
        const store = fn_newStore();
        const draw: any = fn_mapMissions(fn_opOf(store),
            { role: 'searcher', mission: 'main' })
            .find((g) => g.mission === 'main');
        // a click beside the w1→w2 leg inserts between them
        const idx = fn_mapInsertIndex(draw, [30.0015, 31.0009]);
        const step = fn_mapNewWpStep(
            fn_opOf(store).missions.searcher.main, [30.0015, 31.0009]);
        expect((step as any).pos).toEqual([30.0015, 31.0009, 40]);   // alt inherited
        const res = store.fn_dispatch({
            type: 'addStep', role: 'searcher', mission: 'main',
            index: idx, step,
        });
        expect(res.ok).toBe(true);
        const steps = fn_opOf(store).missions.searcher.main.steps;
        expect(steps[idx].id).toBe(step.id);
        expect(steps.length).toBe(6);
        const del = store.fn_dispatch({
            type: 'deleteStep', role: 'searcher', mission: 'main', index: idx,
        });
        expect(del.ok).toBe(true);
        expect(fn_opOf(store).missions.searcher.main.steps.length).toBe(5);
    });

    test('setArea accepts convex, refuses concave (validator verdict verbatim)', () => {
        const store = fn_newStore();
        const convex: any = [[30, 31], [30.002, 31], [30.002, 31.002], [30, 31.002]];
        expect(store.fn_dispatch({ type: 'setArea', area: convex }).ok).toBe(true);
        const concave: any = [[30, 31], [30.002, 31], [30.001, 31.001], [30.002, 31.002], [30, 31.002]];
        const res = store.fn_dispatch({ type: 'setArea', area: concave });
        expect(res.ok).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);
        // the refused edit left the document untouched
        expect(fn_opOf(store).area).toEqual(convex);
        expect(store.fn_dispatch({ type: 'setArea', area: null }).ok).toBe(true);
        expect(fn_opOf(store).area).toBeUndefined();
    });

    test('setFence adds and removes fences', () => {
        const store = fn_newStore();
        const id = fn_mapNewFenceId(fn_opOf(store));
        const res = store.fn_dispatch({
            type: 'setFence',
            fence: {
                id, shape: 'circle', keep: 'outside', hard: false,
                center: [30.002, 31.001], radius_m: 30,
            },
        });
        expect(res.ok).toBe(true);
        expect(fn_mapFences(fn_opOf(store))).toHaveLength(2);
        expect(store.fn_dispatch({ type: 'setFence', fence: null, previousId: id }).ok).toBe(true);
        expect(fn_mapFences(fn_opOf(store))).toHaveLength(1);
    });
});

/* ------------------------------------------------------------------ *
 *  Anchor preview — determinism + alloc conformance                    *
 * ------------------------------------------------------------------ */

/** the fixture-shape allocate op: searcher.sector_scan on RECT. */
function fn_tplOp(): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'map_preview_test',
        area: RECT,
        alt_layers: { base: 40, step: 6, count: 8 },
        events: {
            'detect.phone': {
                target: 'phone',
                payload: { pos: 'geo', unc_m: 'number', conf: 'number' },
            },
        },
        roles: { searcher: { count: 3, vehicle: 'copter' } },
        missions: {
            searcher: {
                sector_scan: {
                    trigger: { event: 'sys.target_new', once_per: 'target' },
                    priority: 30,
                    allocate: {
                        policy: 'partition', split: 'strips',
                        region: 'op.area', clip: 'op.area',
                        max_n: 3, bid_window_s: 5,
                    },
                    gen: {
                        type: 'lawnmower',
                        params: { area: '${alloc.sector}', spacing: 20, alt: '${alloc.layer_alt}' },
                    },
                    approval: 'auto',
                    end: 'hold',
                },
            },
        },
    };
}

/** the 'three strips' fixture bids as preview bidders. */
const FIXTURE_BIDS = [
    { party: 'u_a', pos: [30.0005, 30.9995, 0], bat: 80, cur_prio: 0, idle: true },
    { party: 'u_b', pos: [30.002, 31.0005, 0], bat: 80, cur_prio: 0, idle: true },
    { party: 'u_c', pos: [30.0035, 31.0005, 0], bat: 80, cur_prio: 0, idle: true },
];

const EXPECT_SECTORS = [
    { index: 0, party: 'u_a', layer: 0, layer_alt: 40,
        poly: [[30, 31.0006667], [30, 31], [30.004, 31], [30.004, 31.0006667]] },
    { index: 1, party: 'u_c', layer: 1, layer_alt: 46,
        poly: [[30, 31.0013333], [30, 31.0006667], [30.004, 31.0006667], [30.004, 31.0013333]] },
    { index: 2, party: 'u_b', layer: 2, layer_alt: 52,
        poly: [[30, 31.0013333], [30.004, 31.0013333], [30.004, 31.002], [30, 31.002]] },
];

describe('P6-03 — anchor preview runs the shared pipeline', () => {
    test('identical inputs produce identical drawn-geometry hashes', () => {
        const compiled = compileOperation(fn_tplOp(),
            { role: 'searcher', vehicle: 'copter' });
        expect(compiled.errors).toEqual([]);
        const pkg = compiled.package as Package;
        const input = {
            pkg, mission: 'sector_scan', anchor: [30.002, 31.001],
            cls: 'phone', unc_m: 0, n: 3, bidders: FIXTURE_BIDS,
        };
        const a = fn_anchorPreview(input as any);
        const b = fn_anchorPreview(input as any);
        expect(a.ok).toBe(true);
        expect(b.ok).toBe(true);
        expect(a.hash).toBe(b.hash);
        expect(a.hash).toBe(fn_anchorDrawHash(a));
        expect(a.sectors.map((s) => s.hash)).toEqual(b.sectors.map((s) => s.hash));
        expect(a.items_total).toBeGreaterThan(0);
        expect(a.route_m).toBeGreaterThan(0);
    });

    test('n=3 strips draws exactly the alloc fixture sectors', () => {
        const compiled = compileOperation(fn_tplOp(),
            { role: 'searcher', vehicle: 'copter' });
        expect(compiled.errors).toEqual([]);
        const pkg = compiled.package as Package;
        const res = fn_anchorPreview({
            pkg, mission: 'sector_scan', anchor: [30.002, 31.001],
            cls: 'phone', unc_m: 0, n: 3, bidders: FIXTURE_BIDS,
        } as any);
        expect(res.ok).toBe(true);
        expect(res.region).toEqual(RECT);
        expect(res.sectors.map((s) => ({
            index: s.index, party: s.party, layer: s.layer,
            layer_alt: s.layer_alt, poly: s.poly,
        }))).toEqual(EXPECT_SECTORS);
        // every sector instantiated through the vehicle pipeline
        for (const s of res.sectors) {
            expect(s.error).toBeUndefined();
            expect(s.items.length).toBeGreaterThan(0);
            expect(s.hash).toBeDefined();
        }
    });

    test('uncertainty widens nothing on a literal region; bad inputs fail verbatim', () => {
        const compiled = compileOperation(fn_tplOp(),
            { role: 'searcher', vehicle: 'copter' });
        expect(compiled.errors).toEqual([]);
        const pkg = compiled.package as Package;
        const res = fn_anchorPreview({
            pkg, mission: 'sector_scan', anchor: [30.002, 31.001],
            cls: 'phone', unc_m: 50, n: 3, bidders: FIXTURE_BIDS,
        } as any);
        expect(res.ok).toBe(true);
        expect(res.unc_m).toBe(50);
        const bad = fn_anchorPreview({
            pkg, mission: 'no_such', anchor: [30.002, 31.001], n: 1,
        } as any);
        expect(bad.ok).toBe(false);
        expect(bad.error).toContain('no_such');
    });
});

/* ------------------------------------------------------------------ *
 *  A map-edited mission compiles                                      *
 * ------------------------------------------------------------------ */

describe('P6-03 — a map-edited mission compiles to the expected package', () => {
    test('updateStep flows into compileOperation output', () => {
        const store = fn_newStore();
        const res = store.fn_dispatch({
            type: 'updateStep', role: 'searcher', mission: 'main',
            index: 1, patch: { pos: [30.0012, 31.0007, 40] },
        });
        expect(res.ok).toBe(true);
        const compiled = compileOperation(fn_opOf(store),
            { role: 'searcher', vehicle: 'copter' });
        expect(compiled.errors).toEqual([]);
        const text = JSON.stringify(compiled.package);
        expect(text).toContain('30.0012');
        expect(text).toContain('31.0007');
    });
});

/* ------------------------------------------------------------------ *
 *  MP-0307 (D-0017) — '@name' places resolve on the draw path         *
 * ------------------------------------------------------------------ */

const OP_PLACES = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'places_draw_test',
    places: {
        pad: { type: 'point', hint: 'home', pos: [30.001, 31.0005, 40] },
        yard: {
            type: 'polygon',
            points: [[30.001, 31.001], [30.002, 31.001], [30.002, 31.002], [30.001, 31.002]],
        },
        ring: { type: 'circle', center: [30.003, 31.003], radius_m: 60 },
        gap: { type: 'point' },                                    // unbound
        prov: { type: 'point', placeholder: true, pos: [30.001, 31.0006] },
    },
    area: '@yard',
    fences: [
        { id: 'fx', place: '@ring', keep: 'outside', hard: false },
        {
            id: 'fy', shape: 'polygon', keep: 'inside', hard: true,
            points: [[30.005, 31.005], [30.006, 31.005], [30.0055, 31.006]],
        },
    ],
    missions: {
        searcher: {
            main: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: '@pad' },
                    { id: 'w2', nav: 'wp', pos: [30.002, 31.0008, 40] },
                    { id: 'w3', nav: 'wp', pos: '@pad' },
                    { id: 'sv', pattern: 'survey', area: '@yard', alt: 40, spacing: 30 },
                    { id: 'wGap', nav: 'wp', pos: '@gap' },
                    { id: 'wProv', nav: 'wp', pos: '@prov' },
                    { id: 'r', nav: 'rtl' },
                ],
                end: 'hold',
            },
        },
    },
} as unknown as Operation;

describe('MP-0307 — named places draw through the projection', () => {
    test('linked steps draw at the bound place and carry the ref tag', () => {
        const groups = fn_mapMissions(OP_PLACES, { role: 'searcher', mission: 'main' });
        const main: any = groups.find((g) => g.mission === 'main');
        const linked = main.marks.filter((m: any) => m.place === '@pad');
        // w1 + w3 both sit on the pad — the shared-place case
        expect(linked).toHaveLength(2);
        for (const m of linked) {
            expect(m.pos[0]).toBeCloseTo(30.001, 6);
            expect(m.pos[1]).toBeCloseTo(31.0005, 6);
            // linked marks are not draggable (the place moves them)
            expect(m.ownPos).toBe(false);
        }
        // the unlinked wp keeps its own pos
        const w2 = main.marks.find((m: any) => m.id === 'w2');
        expect(w2.ownPos).toBe(true);
        expect(w2.place).toBeUndefined();
        // the survey outline drew from the place's polygon, tagged
        const sv = main.patterns.find((p: any) => p.id === 'sv');
        expect(sv.place).toBe('@yard');
        expect(sv.outline.type).toBe('polygon');
        expect(sv.outline.points).toHaveLength(4);
        // unbound/placeholder refs draw nothing
        expect(main.marks.find((m: any) => m.id === 'wGap')).toBeUndefined();
        expect(main.marks.find((m: any) => m.id === 'wProv')).toBeUndefined();
    });

    test('moving the place moves every linked mark', () => {
        const moved = {
            ...OP_PLACES,
            places: {
                ...OP_PLACES.places,
                pad: { type: 'point', hint: 'home', pos: [30.009, 31.009, 40] },
            },
        } as unknown as Operation;
        const groups = fn_mapMissions(moved, { role: 'searcher', mission: 'main' });
        const linked = groups.find((g) => g.mission === 'main')
            ?.marks.filter((m) => m.place === '@pad');
        expect(linked).toHaveLength(2);
        for (const m of linked!) {
            expect(m.pos[0]).toBeCloseTo(30.009, 6);
            expect(m.pos[1]).toBeCloseTo(31.009, 6);
        }
    });

    test('op.area and place-backed fences resolve to their bound geometry', () => {
        expect(fn_mapArea(OP_PLACES))
            .toEqual((OP_PLACES.places as any).yard.points);
        const fences = fn_mapFences(OP_PLACES);
        const fx: any = fences.find((f) => f.id === 'fx');
        // the place supplies the drawn geometry; `place` stays so the
        // editor keeps the layer read-only and labels the link
        expect(fx.shape).toBe('circle');
        expect(fx.center).toEqual([30.003, 31.003]);
        expect(fx.radius_m).toBe(60);
        expect(fx.place).toBe('@ring');
        const fy: any = fences.find((f) => f.id === 'fy');
        expect(fy.place).toBeUndefined();
        expect(fy.shape).toBe('polygon');
    });

    test('a linked pattern expands lanes through the resolved geometry', () => {
        const draw: any = fn_patternDraw(OP_PLACES, 'searcher', 'main', 4);
        expect(draw).not.toBeNull();
        expect(draw.lanes.length).toBeGreaterThan(0);
        // the drawn step stays the AUTHORED one — the ref is intact
        expect(draw.step.area).toBe('@yard');
        // every lane point sits inside the yard polygon
        for (const lane of draw.lanes) {
            for (const p of lane.pts) {
                expect(p[0]).toBeGreaterThanOrEqual(30.001);
                expect(p[0]).toBeLessThanOrEqual(30.002);
            }
        }
    });

    test('fn_stepPlaceResolved yields identical inline geometry for unlink', () => {
        const geoms = fn_placeGeoms(OP_PLACES);
        const s: any = { id: 'w', nav: 'wp', pos: '@pad' };
        const r: any = fn_stepPlaceResolved(s, geoms);
        expect(r.pos).toEqual([30.001, 31.0005, 40]);
        // the authored step is untouched — the ref survives
        expect(s.pos).toBe('@pad');
        // a pattern's polygon/link slots resolve too
        const pat: any = { id: 'p', pattern: 'survey', area: '@yard', alt: 40 };
        const pr: any = fn_stepPlaceResolved(pat, geoms);
        expect(pr.area).toEqual((OP_PLACES.places as any).yard.points);
        // unbound/wrong-kind refs pass through untouched
        const bad: any = { id: 'b', nav: 'wp', pos: '@ring' };
        expect((fn_stepPlaceResolved(bad, geoms) as any).pos).toBe('@ring');
        const unb: any = { id: 'u', nav: 'wp', pos: '@gap' };
        expect((fn_stepPlaceResolved(unb, geoms) as any).pos).toBe('@gap');
    });
});

/* ------------------------------------------------------------------ *
 *  MP-0537 — the staging example                                       *
 * ------------------------------------------------------------------ */

describe('MP-0537 — the staging example verifies', () => {
    test('mission stage is Hover at WP1; missions 1 to 3 start on events', () => {
        const fn_body = (p_id: string, p_lat: number): Mission => ({
            trigger: { event: `stage.${p_id}` },
            end: 'rtl',
            steps: [{ id: 'w', nav: 'wp', pos: [p_lat, 31.001, 50] }],
        } as unknown as Mission);
        const op = {
            fileType: 'de_operation',
            schema: 'de.operation/2',
            op: 'mp0537_stage',
            events: {
                'stage.go': {}, 'stage.one': {}, 'stage.two': {}, 'stage.three': {},
            },
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: {
                solo: {
                    stage: {
                        trigger: 'op.start',
                        end: 'hold',
                        steps: [
                            { id: 'wp1', nav: 'wp', pos: [30.001, 31.001, 50] },
                            {
                                id: 'hold_wp1',
                                gate: { event: 'stage.go' },
                                timeout: 3600,
                                on_timeout: 'hold',
                            },
                        ],
                    },
                    m1: fn_body('one', 30.0015),
                    m2: fn_body('two', 30.002),
                    m3: fn_body('three', 30.0025),
                },
            },
        } as unknown as Operation;
        const findings: any[] = fn_verifyOperation(op);
        const errors = findings.filter((f) => f.sev === 'error');
        expect(errors).toEqual([]);
    });
});
