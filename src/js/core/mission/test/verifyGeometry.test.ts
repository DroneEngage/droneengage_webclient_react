/**
 * TASK-P5-04 — verify/geometry.ts unit tests.
 *
 * The positioned-item extraction (fn_missionItems), the fence point/leg
 * evaluators, and the GEO rules driven through fn_verifyOperation /
 * fn_verifyPackage — including the acceptance case: a waypoint behind a
 * synthetic 60 m hill at 40 m rel is reported with its AGL, and the SAR
 * reference op passes with the GEO-000 info when no DEM is provided.
 */

import {
    fn_verifyOperation, fn_verifyPackage, fn_deployVerdict,
} from '../verify/index';
import {
    fn_missionItems, fn_sampleLeg, fn_ptSegDistXy, fn_segSegDistXy,
    fn_fencePointOk, fn_fenceSegOk,
} from '../verify/geometry';
import { DemGrid, DemConst, DemNone } from '../verify/dem';
import type {
    Mission, OpFence, Operation, Package,
} from '../types';
import type { Finding } from '../verify/types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts). fs/path come in
// through require for the same reason.
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeCloseTo(expected: number, precision?: number): void;
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    not: {
        toBe(expected: unknown): void;
        toBeNull(): void;
        toBeUndefined(): void;
        toContain(expected: unknown): void;
    };
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');

/* ------------------------------------------------------------------ *
 *  Builders                                                           *
 * ------------------------------------------------------------------ */

function fn_op(p_over: Record<string, unknown>): Operation {
    const op: Record<string, unknown> = {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'geo_test',
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: {
            solo: {
                main: {
                    trigger: 'op.start',
                    end: 'hold',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 40 },
                        { id: 'w', nav: 'wp', pos: [30.05, 31.05, 60] },
                    ],
                },
            },
        },
    };
    for (const [k, v] of Object.entries(p_over)) op[k] = v;
    return op as unknown as Operation;
}

const SAR_OP: Operation = JSON.parse(FS.readFileSync(
    PATH.join(__dirname, '__golden__', 'op_sar_full.op.json'), 'utf8')) as Operation;

/** the 60 m hill DemGrid of the GEO-003 fixtures (origin + 100 m posts). */
function fn_hillDem(): DemGrid {
    return new DemGrid({
        origin: [30, 31], step_m: 100,
        data: [[0, 0, 0], [0, 60, 0], [0, 0, 0]],
    });
}

const RULE = (f: Finding[], id: string): Finding[] => f.filter((x) => x.rule === id);

/* ------------------------------------------------------------------ *
 *  fn_missionItems                                                    *
 * ------------------------------------------------------------------ */

describe('TASK-P5-04 fn_missionItems', () => {
    test('nav/gate/branch positions resolve, rtl breaks the chain, land is ground', () => {
        const mission = {
            trigger: 'op.start', end: 'hold',
            steps: [
                { id: 't', nav: 'takeoff', alt: 40, pos: [30.0, 31.0] },
                { id: 'w', nav: 'wp', pos: [30.01, 31.01, 60] },
                { id: 'g', gate: { event: 'go' }, timeout: 60, on_timeout: 'continue', radius: 50 },
                { id: 'r', nav: 'rtl' },
                { id: 'x', nav: 'wp', pos: [30.02, 31.02, 60] },
                { id: 'l', nav: 'land', pos: [30.02, 31.02] },
            ],
        } as unknown as Mission;
        const items = fn_missionItems(mission, 'missions.solo.main');
        expect(items).toHaveLength(5);
        // takeoff: rel frame, its own alt
        expect(items[0].alt).toBe(40);
        expect(items[0].frame).toBe('rel');
        // gate without pos holds at the previous item and keeps alt+frame
        expect(items[2].pos).toEqual([30.01, 31.01]);
        expect(items[2].alt).toBe(60);
        expect(items[2].radius).toBe(50);
        expect(items[2].kind).toBe('gate');
        // rtl breaks: the wp after it carries breakBefore
        expect(items[3].breakBefore).toBe(true);
        // land lands on the ground
        expect(items[4].ground).toBe(true);
        expect(items[4].alt).toBe(0);
    });

    test('a 3-el gate pos is its own rel altitude; abs wp keeps its frame', () => {
        const mission = {
            trigger: 'op.start', end: 'hold',
            steps: [
                { id: 'w', nav: 'wp', pos: [30.01, 31.01, 60], frame: 'abs' },
                { id: 'g', gate: { event: 'go' }, timeout: 60, on_timeout: 'continue',
                  pos: [30.02, 31.02, 80] },
            ],
        } as unknown as Mission;
        const items = fn_missionItems(mission, 'missions.solo.main');
        expect(items[0].frame).toBe('abs');
        expect(items[1].frame).toBe('rel');
        expect(items[1].alt).toBe(80);
    });
});

/* ------------------------------------------------------------------ *
 *  sampling + planar helpers                                          *
 * ------------------------------------------------------------------ */

describe('TASK-P5-04 geometry helpers', () => {
    test('fn_sampleLeg covers endpoints and honours the step', () => {
        const s = fn_sampleLeg([30, 31], [30.01, 31], 20);   // ~1112 m leg
        expect(s[0].p).toEqual([30, 31]);
        expect(s[s.length - 1].p).toEqual([30.01, 31]);
        expect(s.length).toBeGreaterThan(50);
        expect(s[s.length - 1].t).toBe(1);
    });

    test('fn_segSegDistXy: 0 on crossing, min distance otherwise', () => {
        expect(fn_segSegDistXy([0, 0], [10, 0], [5, -5], [5, 5])).toBe(0);
        expect(fn_segSegDistXy([0, 0], [10, 0], [0, 5], [10, 5])).toBeCloseTo(5, 6);
        expect(fn_ptSegDistXy([5, 5], [0, 0], [10, 0])).toBeCloseTo(5, 6);
    });
});

/* ------------------------------------------------------------------ *
 *  fence evaluators                                                   *
 * ------------------------------------------------------------------ */

describe('TASK-P5-04 fence evaluators', () => {
    const polyIn: OpFence = {
        id: 'box', shape: 'polygon', keep: 'inside', hard: true,
        points: [[30, 31], [30, 31.02], [30.02, 31.02], [30.02, 31]],
    };
    const polyOut: OpFence = { ...polyIn, id: 'nox', keep: 'outside', max_dist_m: 50 };
    const circleIn: OpFence = {
        id: 'c', shape: 'circle', keep: 'inside', hard: true,
        center: [30.01, 31.01], radius_m: 500,
    };
    const circleOut: OpFence = { ...circleIn, id: 'co', keep: 'outside' };
    const wall: OpFence = {
        id: 'w', shape: 'line', keep: 'outside', hard: true,
        points: [[30, 31.05], [30.1, 31.05]],
    };

    test('points vs polygon/circle/line fences', () => {
        expect(fn_fencePointOk(polyIn, [30.01, 31.01])).toBe(true);
        expect(fn_fencePointOk(polyIn, [30.05, 31.05])).toBe(false);
        // keep-outside with a 50 m margin: inside fails, > 50 m out is ok
        expect(fn_fencePointOk(polyOut, [30.01, 31.01])).toBe(false);
        expect(fn_fencePointOk(polyOut, [30.05, 31.05])).toBe(true);
        expect(fn_fencePointOk(polyOut, [30.0202, 31.01])).toBe(false); // ~22 m past edge
        expect(fn_fencePointOk(circleIn, [30.01, 31.01])).toBe(true);
        expect(fn_fencePointOk(circleIn, [30.02, 31.01])).toBe(false);
        expect(fn_fencePointOk(circleOut, [30.02, 31.01])).toBe(true);
        // a line fence with margin 0: only the crossing matters
        expect(fn_fencePointOk(wall, [30.05, 31.05])).toBe(true);
    });

    test('legs vs fences', () => {
        // a leg inside the keep-inside box stays inside
        expect(fn_fenceSegOk(polyIn, [30.005, 31.005], [30.015, 31.015])).toBe(true);
        // a leg that leaves the box fails
        expect(fn_fenceSegOk(polyIn, [30.005, 31.005], [30.05, 31.05])).toBe(false);
        // a leg through the keep-outside circle fails (analytic distance)
        expect(fn_fenceSegOk(circleOut, [30.01, 31.0], [30.01, 31.02])).toBe(false);
        // a leg outside it is fine
        expect(fn_fenceSegOk(circleOut, [30.03, 31.0], [30.03, 31.02])).toBe(true);
        // a leg crossing the wall line fails even with margin 0
        expect(fn_fenceSegOk(wall, [30.05, 31.04], [30.05, 31.06])).toBe(false);
        // a leg running alongside it is fine
        expect(fn_fenceSegOk(wall, [30.05, 31.06], [30.06, 31.06])).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  the rules through the engine                                       *
 * ------------------------------------------------------------------ */

describe('line fence margin along the whole leg', () => {
    // a 55 m wall stub, 30 m margin
    const stub: OpFence = {
        id: 'stub', shape: 'line', keep: 'outside', hard: true, max_dist_m: 30,
        points: [[30.0, 31.0], [30.0005, 31.0]],
    };
    test('a leg passing ~22 m past the wall end breaks the margin though its end points are ~1 km away', () => {
        expect(fn_fenceSegOk(stub, [30.0007, 30.99], [30.0007, 31.01])).toBe(false);
    });
    test('the same leg ~165 m out keeps it', () => {
        expect(fn_fenceSegOk(stub, [30.002, 30.99], [30.002, 31.01])).toBe(true);
    });
});

describe('TASK-P5-04 GEO rules', () => {

    test('GEO-000/GEO-003: no DEM -> the single info, never a guess', () => {
        const findings = fn_verifyOperation(fn_op({}));
        expect(RULE(findings, 'GEO-000')).toHaveLength(1);
        expect(RULE(findings, 'GEO-003')).toHaveLength(0);
    });

    test('a wired DemConst silences GEO-000; DemNone covers nothing (info, no guess)', () => {
        const op = fn_op({});
        const flat = fn_verifyOperation(op, { dem: new DemConst(0) });
        expect(RULE(flat, 'GEO-000')).toHaveLength(0);
        expect(RULE(flat, 'GEO-003')).toHaveLength(0);
        const none = fn_verifyOperation(op, { dem: new DemNone() });
        expect(RULE(none, 'GEO-000')).toHaveLength(0);   // provider wired, no coverage
        expect(RULE(none, 'GEO-003').some((f) => f.sev === 'info')).toBe(true);
        expect(RULE(none, 'GEO-003').some((f) => f.sev === 'error')).toBe(false);
    });

    test('GEO-003 acceptance: a wp behind a 60 m hill at 40 m rel reports its AGL', () => {
        const op = fn_op({
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'land',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 40, pos: [30.0, 31.0] },
                            { id: 'w', nav: 'wp', pos: [30.0009, 31.001, 40] },
                            { id: 'l', nav: 'land', pos: [30.0, 31.0] },
                        ],
                    },
                },
            },
        });
        const findings = fn_verifyOperation(op, {
            dem: fn_hillDem(),
            binding: { solo: ['u1'] },
            fleet: { u1: { cls: 'copter', home: [30.0, 31.0] } },
        });
        const errs = RULE(findings, 'GEO-003').filter((f) => f.sev === 'error');
        expect(errs.length).toBeGreaterThan(0);
        // the item finding at the hilltop waypoint reports AGL ~ -18 m
        const item = errs.find((f) => f.where?.step === 'w');
        expect(item !== undefined).toBe(true);
        expect(item?.data?.agl_m).toBeLessThan(0);
        expect(item?.msg).toContain('AGL');
        // clearing the hill at 90 m rel produces no GEO-003 findings
        const ok = JSON.parse(JSON.stringify(op)) as Operation;
        const steps = (ok.missions as any).solo.main.steps;
        steps[1].pos = [30.0009, 31.001, 90];
        const clear = fn_verifyOperation(ok, { dem: fn_hillDem() });
        expect(RULE(clear, 'GEO-003')).toHaveLength(0);
    });

    test('GEO-003 without a unit home assumes the lowest terrain under the role, capped at warning', () => {
        const op = fn_op({
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 40, pos: [30.0, 31.0] },
                            { id: 'w', nav: 'wp', pos: [30.0009, 31.001, 40] },
                        ],
                    },
                },
            },
        });
        const findings = fn_verifyOperation(op, { dem: fn_hillDem() });
        const f = RULE(findings, 'GEO-003');
        expect(f.length).toBeGreaterThan(0);
        expect(f.every((x) => x.sev !== 'error')).toBe(true);
        expect(f[0].assumptions?.join(' ')).toContain('lowest terrain');
    });

    test('GEO-003: a FIRST waypoint on the hill is still caught (no first-item home)', () => {
        // the hilltop wp is the role's first positioned item — the old
        // "home = terrain at first item" read it as AGL 40 and passed
        const op = fn_op({
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 40 },
                            { id: 'w', nav: 'wp', pos: [30.0009, 31.001, 40] },
                            { id: 'v', nav: 'wp', pos: [30.0, 31.0, 40] },
                        ],
                    },
                },
            },
        });
        const f = RULE(fn_verifyOperation(op, { dem: fn_hillDem() }), 'GEO-003');
        const hill = f.find((x) => x.where?.step === 'w' && x.data?.agl_m !== undefined);
        expect(hill !== undefined).toBe(true);
        expect(hill?.data?.agl_m).toBeLessThan(0);
        // a known unit home keeps the full error severity
        const known = RULE(fn_verifyOperation(op, {
            dem: fn_hillDem(), binding: { solo: ['u1'] },
            fleet: { u1: { cls: 'copter', home: [30.0, 31.0] } },
        }), 'GEO-003');
        expect(known.some((x) => x.sev === 'error' && x.where?.step === 'w')).toBe(true);
    });

    test('GEO-001/002: survey pattern lanes are checked against the fences', () => {
        const op = fn_op({
            fences: [{ id: 'nofly', shape: 'circle', center: [30.005, 31.005], radius_m: 100,
                keep: 'outside', hard: true }],
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'w0', nav: 'wp', pos: [30.0, 31.0, 30] },
                            { id: 's', pattern: 'survey', alt: 30, spacing: 40,
                              area: [[30.001, 31.001], [30.001, 31.009], [30.009, 31.009], [30.009, 31.001]] },
                            { id: 'w1', nav: 'wp', pos: [30.0, 30.9995, 30] },
                        ],
                    },
                },
            },
        });
        const legs = RULE(fn_verifyOperation(op), 'GEO-002');
        expect(legs.length).toBeGreaterThan(0);
        expect(legs.every((x) => x.path === 'missions.solo.main.steps[2]')).toBe(true);
        // the map's default extraction is unchanged: a pattern adds no items
        const items = fn_missionItems((op.missions as any).solo.main, 'missions.solo.main');
        expect(items.map((i) => i.step)).toEqual(['w0', 'w1']);
    });

    test('GEO-004: a vertically separated closest crossing does not hide a same-altitude close pass', () => {
        const op = fn_op({
            roles: { a: { count: 1, vehicle: 'copter' }, b: { count: 1, vehicle: 'copter' } },
            missions: {
                a: { m: { trigger: 'op.start', end: 'rtl', steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: [30.000, 31.000, 30] },
                    { id: 'w2', nav: 'wp', pos: [30.010, 31.000, 30] },
                    { id: 'w3', nav: 'wp', pos: [30.010, 31.010, 80] },
                    { id: 'w4', nav: 'wp', pos: [30.000, 31.010, 80] }] } },
                b: { m: { trigger: 'op.start', end: 'rtl', steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: [30.005, 30.995, 80] },
                    { id: 'w2', nav: 'wp', pos: [30.005, 31.005, 80] },
                    { id: 'w3', nav: 'wp', pos: [30.0001, 31.0101, 80] }] } },
            },
        });
        const f = RULE(fn_verifyOperation(op), 'GEO-004');
        expect(f).toHaveLength(1);
        expect(f[0].data?.band_a).toEqual([80, 80]);
    });

    test('GEO-003 uncovered terrain is an info, never a guess', () => {
        const op = fn_op({
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 40, pos: [30.0, 31.0] },
                            { id: 'w', nav: 'wp', pos: [29.995, 31.0, 40] },  // south, off the grid
                        ],
                    },
                },
            },
        });
        const findings = fn_verifyOperation(op, { dem: fn_hillDem() });
        const infos = RULE(findings, 'GEO-003').filter((f) => f.sev === 'info');
        expect(infos.length).toBeGreaterThan(0);
        expect(RULE(findings, 'GEO-003').filter((f) => f.sev === 'error')).toHaveLength(0);
    });

    test('GEO-001/002: items and legs vs area and fences', () => {
        const fence: OpFence = {
            id: 'nox', shape: 'circle', keep: 'outside', hard: true,
            center: [30.05, 31.05], radius_m: 100,
        };
        const op = fn_op({
            area: [[30.04, 31.04], [30.06, 31.04], [30.06, 31.06], [30.04, 31.06]],
            fences: [fence],
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 40 },
                            { id: 'w', nav: 'wp', pos: [30.05, 31.05, 60] },   // inside the circle
                            { id: 'x', nav: 'wp', pos: [30.08, 31.08, 60] },   // outside the area
                        ],
                    },
                },
            },
        });
        const findings = fn_verifyOperation(op);
        const g1 = RULE(findings, 'GEO-001').map((f) => f.where?.step).sort();
        expect(g1).toEqual(['w', 'x']);
        const g2 = RULE(findings, 'GEO-002');
        expect(g2.length).toBeGreaterThan(0);
    });

    test('GEO-004: parallel legs of two roles within hsep + vsep warn once', () => {
        const mk = (alt: number, lat: number): Record<string, unknown> => ({
            main: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 40 },
                    { id: 'w1', nav: 'wp', pos: [lat, 31.03, alt] },
                    { id: 'w2', nav: 'wp', pos: [lat, 31.06, alt] },
                ],
            },
        });
        const op = fn_op({
            roles: { a: { count: 1 }, b: { count: 1 } },
            missions: { a: mk(50, 30.05), b: mk(50, 30.0501) },
        });
        const findings = fn_verifyOperation(op);
        const g4 = RULE(findings, 'GEO-004');
        expect(g4).toHaveLength(1);
        expect(g4[0].sev).toBe('warning');
        // vertical separation clears it
        const ok = fn_op({
            roles: { a: { count: 1 }, b: { count: 1 } },
            missions: { a: mk(50, 30.05), b: mk(80, 30.0501) },
        });
        expect(RULE(fn_verifyOperation(ok), 'GEO-004')).toHaveLength(0);
    });

    test('GEO-005: package-level layer claims re-checked', () => {
        const pkg = {
            schema: 'de.package/2.3', op: 'x', op_hash: 'sha256:x', role: 'a',
            vehicle: { type: 'copter' }, requires: [], fc_items: [],
            missions: {}, manifest: [], events: {}, handlers: {},
            alt_layers: { base: 40, step: 10, count: 2 },
            role_layer: 3, reserved_layers: [0, 0],
        } as unknown as Package;
        const findings = fn_verifyPackage(pkg);
        const g5 = RULE(findings, 'GEO-005');
        expect(g5.length).toBeGreaterThan(1);   // out-of-range + duplicate
        expect(g5.every((f) => f.sev === 'error')).toBe(true);
    });

    test('GEO-006: a loiter radius bigger than the fence-edge distance warns', () => {
        const op = fn_op({
            fences: [{
                id: 'box', shape: 'polygon', keep: 'inside', hard: true,
                points: [[30.0, 31.0], [30.0, 31.02], [30.02, 31.02], [30.02, 31.0]],
            }],
            roles: { solo: { count: 1, vehicle: 'plane' } },
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 40 },
                            { id: 'l', nav: 'loiter', pos: [30.0196, 31.01, 60], time: 60, radius: 100 },
                        ],
                    },
                },
            },
        });
        const findings = fn_verifyOperation(op);
        expect(RULE(findings, 'GEO-006')).toHaveLength(1);
        expect(RULE(findings, 'GEO-006')[0].sev).toBe('warning');
    });

    test('GEO-007: a static role produces the deferred info', () => {
        const op = fn_op({
            roles: {
                mast: { count: 1, vehicle: 'static' },
                solo: { count: 1, vehicle: 'copter' },
            },
            events: { 'x.done': {} },
            missions: {
                mast: {
                    listen: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 's', do: 'sdr.scan', with: { f: 1 } },
                            { id: 'e', emit: 'x.done' },
                        ],
                    },
                },
                solo: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'w', nav: 'wp', pos: [30.05, 31.05, 60] }],
                    },
                },
            },
        });
        const findings = fn_verifyOperation(op);
        const g7 = RULE(findings, 'GEO-007');
        expect(g7).toHaveLength(1);
        expect(g7[0].sev).toBe('info');
        expect(g7[0].where?.role).toBe('mast');
    });

    test('GEO-LAYERS: the P4B-07 check is registered and warns', () => {
        const op = fn_op({
            area: [[30.04, 31.04], [30.06, 31.04], [30.06, 31.06], [30.04, 31.06]],
            alt_layers: { base: 50, step: 10, count: 3 },
            roles: {
                ambulance: { count: 1, layer: 0 },
                search: { count: 3 },
            },
            events: { 'target.found': { payload: { pos: 'geo' } } },
            missions: {
                search: {
                    scan: {
                        trigger: 'target.found',
                        allocate: {
                            policy: 'partition', split: 'strips',
                            region: 'op.area', max_n: 3, bid_window_s: 5,
                        },
                        gen: {
                            type: 'lawnmower',
                            params: {
                                area: [[30.04, 31.04], [30.05, 31.04], [30.05, 31.05]],
                                spacing: 40, alt: 60,
                            },
                        },
                        end: 'hold',
                    },
                },
            },
        });
        const gl = RULE(fn_verifyOperation(op), 'GEO-LAYERS');
        expect(gl).toHaveLength(1);
        expect(gl[0].sev).toBe('warning');
        expect(gl[0].msg).toContain('3 < 4');
    });

    test('SAR reference op: GEO-000 info, no GEO errors (no DEM wired)', () => {
        const findings = fn_verifyOperation(SAR_OP);
        const geo = findings.filter((f) => f.rule.startsWith('GEO'));
        expect(RULE(geo, 'GEO-000')).toHaveLength(1);
        expect(geo.filter((f) => f.sev === 'error')).toHaveLength(0);
        // the static 'sdr' role defers to deploy; the worst-case layer
        // count warns (3 reserved + max_n 6 > count 8)
        expect(RULE(geo, 'GEO-007')).toHaveLength(1);
        expect(RULE(geo, 'GEO-LAYERS')).toHaveLength(1);
    });
});


/* ------------------------------------------------------------------ *
 *  MP-0428 (D1) — '@name' positions reach the geometry rules          *
 * ------------------------------------------------------------------ */

describe('MP-0428 D1 — place-referenced positions are checked', () => {

    // a keep-inside circle around [30.05,31.05]; 'pad' is bound far
    // outside it — the authored step carries only the ref
    const fn_placedOp = (): Operation => fn_op({
        places: {
            pad: { type: 'point', hint: 'staging', pos: [30.0, 31.0, 40] },
            gap: { type: 'point' },                       // unbound
        },
        fences: [{
            id: 'keep', shape: 'circle', keep: 'inside', hard: true,
            center: [30.05, 31.05], radius_m: 200,
        }],
        missions: {
            solo: {
                main: {
                    trigger: 'op.start', end: 'hold',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 40, pos: [30.05, 31.05] },
                        { id: 'w', nav: 'wp', pos: '@pad' },
                        { id: 'g', nav: 'wp', pos: '@gap' },
                    ],
                },
            },
        },
    });

    test("a step at '@name' outside a keep-inside fence gives a GEO-001 error", () => {
        const findings = fn_verifyOperation(fn_placedOp());
        const g1 = RULE(findings, 'GEO-001').filter((f) => f.sev === 'error');
        expect(g1.some((f) => f.where?.step === 'w')).toBe(true);
        // the finding path is the authored step's pos, not a resolved copy
        expect(g1.some((f) => f.path === 'missions.solo.main.steps[1].pos')).toBe(true);
    });

    test("the leg to the resolved position crosses the fence (GEO-002)", () => {
        const findings = fn_verifyOperation(fn_placedOp());
        const g2 = RULE(findings, 'GEO-002').filter((f) => f.sev === 'error');
        expect(g2.length).toBeGreaterThan(0);
    });

    test('the deploy gate blocks the operation', () => {
        const findings = fn_verifyOperation(fn_placedOp());
        const verdict = fn_deployVerdict(findings, new Set());
        expect(verdict.ok).toBe(false);
        expect(verdict.errors.some((e) => e.message.startsWith('GEO-001'))).toBe(true);
    });

    test('an unbound place ref stays silent for GEO - PLC owns it', () => {
        const findings = fn_verifyOperation(fn_placedOp());
        const g1 = RULE(findings, 'GEO-001').filter((f) => f.where?.step === 'g');
        expect(g1).toHaveLength(0);
    });
});
