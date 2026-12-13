/**
 * TASK-P5-05 — estimator tests: hand-computed goldens for
 * fn_estimateMission (nav_all copter, gate_copter_rtl copter, gate_plane
 * plane), the role-level nominal/worst math, and the SAR-op findings
 * snapshot (acceptance: the SAR estimates live in a snapshot).
 *
 * Expected distances use the same fn_dist the estimator calls — the
 * assertions pin the WALK (leg accounting, speeds, dwell x hover_factor,
 * hold timeouts, the way home), not the geo library.
 */

import {
    AIRFRAME_DEFAULTS, fn_airframeFor, fn_estimateMission, fn_estimateRemaining,
    fn_roleVehicle,
} from '../verify/estimate';
import { fn_rolePlans } from '../verify/endurance';
import { fn_verifyOperation } from '../verify/index';
import { fn_dist } from '../geo/geoCore';
import type { Operation, Package } from '../types';
import type { VerifyCtx } from '../verify/types';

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
    toBeCloseTo(expected: number, digits?: number): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    toMatchSnapshot(): void;
    not: { toBe(expected: unknown): void; toBeNull(): void; toBeUndefined(): void };
};
declare function require(id: string): any;
/* eslint-enable no-unused-vars */

const NAV_ALL_PKG = require('./__golden__/nav_all.pkg.json') as Package;
const GATE_COPTER_PKG = require('./__golden__/gate_copter_rtl.pkg.json') as Package;
const GATE_PLANE_PKG = require('./__golden__/gate_plane.pkg.json') as Package;
const SAR_OP = require('./__golden__/op_sar_full.op.json') as Operation;

const COPTER = AIRFRAME_DEFAULTS.copter;
const PLANE = AIRFRAME_DEFAULTS.plane;
const HOME: [number, number, number] = [30.0, 31.0, 0];

describe('fn_estimateMission — nav_all (copter)', () => {
    const est = fn_estimateMission(NAV_ALL_PKG, 'main', COPTER,
        { home: HOME, startPos: HOME });
    if (est === null) throw new Error('nav_all main must estimate');

    const d1 = fn_dist([30.0, 31.0], [30.1, 31.1]);
    // each 0.01/0.01 hop sits at a slightly different latitude — compute them all
    const hops = [
        fn_dist([30.1, 31.1], [30.11, 31.11]),    // loiter_time
        fn_dist([30.11, 31.11], [30.12, 31.12]),  // loiter_turns
        fn_dist([30.12, 31.12], [30.13, 31.13]),  // loiter_unlim
        fn_dist([30.13, 31.13], [30.14, 31.14]),  // guided
        fn_dist([30.14, 31.14], [30.15, 31.15]),  // land
    ];
    const dHome = fn_dist([30.15, 31.15], [30.0, 31.0]);
    const circ = 2 * Math.PI * 40 * 2;            // turns=2 r=40

    test('dist_m = waypoint legs + the loiter circle + the way home', () => {
        // d1 (wp1) + the 5 hops + circ + dHome (authored rtl)
        expect(est.dist_m).toBeCloseTo(
            d1 + hops.reduce((a, b) => a + b, 0) + circ + dHome, 3);
    });

    test('t_nom_s: climb + legs at the in-force speed + dwells + rtl home', () => {
        const nom =
            30 / COPTER.climb_mps +                 // takeoff climb
            (d1 / 5 + 20 / COPTER.climb_mps) +      // wp1 leg + climb (speed not set yet)
            (hops[0] / 8 + 5 / COPTER.climb_mps) +  // loiter_time leg
            30 +                                    // loiter_time dwell
            (hops[1] / 8 + 5 / COPTER.climb_mps) +  // loiter_turns leg
            circ / 8 +                              // turns dwell
            (hops[2] / 8 + 5 / COPTER.climb_mps) +  // loiter_unlim leg (no dwell)
            (hops[3] / 8 + 5 / COPTER.climb_mps) +  // guided leg
            (hops[4] / 8 + 70 / COPTER.sink_mps) +  // land leg + descent
            dHome / 5;                              // rtl home at cruise
        expect(est.t_nom_s).toBeCloseTo(nom, 3);
    });

    test('cost/t_worst: dwell x hover_factor + the 300 s end backstop', () => {
        const dwellExtra = (30 + circ / 8) * (COPTER.hover_factor - 1);
        expect(est.cost_nom_s).toBeCloseTo(est.t_nom_s + dwellExtra, 3);
        expect(est.t_worst_s).toBeCloseTo(est.t_nom_s + 300 + est.ret_s, 3);
        expect(est.cost_worst_s).toBeCloseTo(
            est.cost_nom_s + 300 * COPTER.hover_factor + est.ret_cost_s, 3);
    });

    test('way home from the end position: the vehicle RTLs home first', () => {
        // authored nav.rtl already took it home — the end contingency is 0
        expect(est.ret_m).toBe(0);
        expect(est.ret_s).toBe(0);
    });
});

describe('fn_estimateMission — gate_copter_rtl (copter)', () => {
    const est = fn_estimateMission(GATE_COPTER_PKG, 'main', COPTER,
        { home: HOME, startPos: HOME });
    if (est === null) throw new Error('main must estimate');

    const d1 = fn_dist([30.0, 31.0], [30.1, 31.1]);
    const d2 = fn_dist([30.1, 31.1], [30.2, 31.2]);
    const dHome = fn_dist([30.2, 31.2], [30.0, 31.0]);

    test('nominal: takeoff + two legs + the authored rtl', () => {
        const nom = 30 / COPTER.climb_mps
            + (d1 / 5 + 20 / COPTER.climb_mps)
            + d2 / 5
            + (dHome / 5 + 50 / COPTER.sink_mps);
        expect(est.t_nom_s).toBeCloseTo(nom, 3);
    });

    test('worst adds the 90 s gate timeout + 300 s backstop (x hover_factor)', () => {
        expect(est.t_worst_s).toBeCloseTo(est.t_nom_s + 90 + 300 + est.ret_s, 3);
        expect(est.cost_worst_s).toBeCloseTo(
            est.cost_nom_s + (90 + 300) * COPTER.hover_factor + est.ret_cost_s, 3);
    });

    test('step times: gate arrival is the wp1 arrival', () => {
        const t = est.steps.g;
        expect(t).toBeDefined();
        expect(t.t_nom_s).toBeCloseTo(30 / COPTER.climb_mps + d1 / 5 + 20 / COPTER.climb_mps, 3);
        expect(t.t_min_s).toBeCloseTo(30 / COPTER.climb_mps + d1 / 12 + 20 / COPTER.climb_mps, 3);
    });
});

describe('fn_estimateMission — gate_plane (plane)', () => {
    const est = fn_estimateMission(GATE_PLANE_PKG, 'main', PLANE,
        { home: HOME, startPos: HOME });
    if (est === null) throw new Error('main must estimate');

    const d1 = fn_dist([30.0, 31.0], [30.1, 31.1]);
    const d2 = fn_dist([30.1, 31.1], [30.2, 31.2]);
    const dHome = fn_dist([30.2, 31.2], [30.0, 31.0]);

    test('nominal at plane cruise 16 m/s; worst adds holds + the way home', () => {
        const nom = 80 / PLANE.climb_mps + d1 / 16 + d2 / 16;
        expect(est.t_nom_s).toBeCloseTo(nom, 3);
        const ret = dHome / 16 + 80 / PLANE.sink_mps;
        expect(est.ret_s).toBeCloseTo(ret, 3);
        expect(est.t_worst_s).toBeCloseTo(nom + 60 + 300 + ret, 3);
    });
});

describe('fn_estimateRemaining — Phase 6 hook', () => {
    test('a mid-segment cursor counts only the remaining work', () => {
        const whole = fn_estimateMission(GATE_COPTER_PKG, 'main', COPTER,
            { home: HOME, startPos: HOME });
        const d2 = fn_dist([30.1, 31.1], [30.2, 31.2]);
        const dHome = fn_dist([30.2, 31.2], [30.0, 31.0]);
        const rem = fn_estimateRemaining(GATE_COPTER_PKG,
            { mission: 'main', seq: 5, pos: [30.1, 31.1, 50], speed_mps: 5 },
            COPTER, { home: HOME });
        if (whole === null || rem === null) throw new Error('estimates must exist');
        // from seq 5: the w2 leg + the authored rtl only
        expect(rem.t_nom_s).toBeCloseTo(d2 / 5 + (dHome / 5 + 50 / COPTER.sink_mps), 3);
        expect(rem.t_nom_s).toBeGreaterThan(0);
        expect(rem.t_nom_s < whole.t_nom_s).toBe(true);
    });
});

describe('airframe resolution', () => {
    test('defaults, op.params.airframe override, ctx.airframes unit profile', () => {
        const op = {
            params: { airframe: { solo: { endurance_s: 600, cruise_mps: 7 } } },
            roles: { solo: { count: 1, vehicle: 'copter' } },
        } as unknown as Operation;
        const ctx: VerifyCtx = {
            airframes: { u1: { ...AIRFRAME_DEFAULTS.copter, max_mps: 9 } },
        };
        const a = fn_airframeFor(op, 'solo', 'u1', 'copter', ctx);
        // ctx unit profile wins on every field it carries
        expect(a.af.max_mps).toBe(9);
        // op.params override fills what the unit profile leaves — no:
        // the unit profile is complete, so it wins wholesale over params
        expect(a.af.endurance_s).toBe(AIRFRAME_DEFAULTS.copter.endurance_s);
        const b = fn_airframeFor(op, 'solo', undefined, 'copter', {});
        expect(b.af.endurance_s).toBe(600);      // op.params override
        expect(b.af.cruise_mps).toBe(7);
        expect(b.af.max_mps).toBe(AIRFRAME_DEFAULTS.copter.max_mps);  // class default
        const c = fn_airframeFor(op, 'other', undefined, 'plane', {});
        expect(c.af.cruise_mps).toBe(PLANE.cruise_mps);               // class default
    });

    test('fn_roleVehicle: declared < fleet cls < copter assumption', () => {
        const op = { roles: { r: { count: 1, vehicle: 'plane' } } } as unknown as Operation;
        expect(fn_roleVehicle(op, 'r', {})).toBe('plane');
        const anyOp = { roles: { r: { count: 1, vehicle: 'any' } } } as unknown as Operation;
        expect(fn_roleVehicle(anyOp, 'r',
            { binding: { r: ['u'] }, fleet: { u: { cls: 'rover' } } })).toBe('rover');
        expect(fn_roleVehicle(anyOp, 'r', {})).toBe('copter');
    });
});

describe('fn_rolePlans — nominal vs worst on a real op', () => {
    test('a triggered extra mission enters the worst case with a transfer + one RTL', () => {
        const op = {
            fileType: 'de_operation', schema: 'de.operation/2', op: 'preempt_test',
            roles: { solo: { count: 1, vehicle: 'copter' } },
            events: { 'alert.fire': {} },
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', pos: [30.0, 31.0], alt: 30 },
                            { id: 'w', nav: 'wp', pos: [30.001, 31.0, 50] },
                        ],
                    },
                    dash: {
                        trigger: 'alert.fire', end: 'hold',
                        steps: [
                            { id: 'w', nav: 'wp', pos: [30.01, 31.0, 50] },
                        ],
                    },
                },
            },
        } as unknown as Operation;
        const ctx: VerifyCtx = {
            binding: { solo: ['u1'] },
            fleet: { u1: { cls: 'copter', home: [30.0, 31.0, 0] } },
        };
        const plans = fn_rolePlans(op, ctx);
        expect(plans.length).toBe(1);
        const p = plans[0];
        expect(p.ok).toBe(true);
        expect(p.nominalMissions).toEqual(['main']);
        expect(p.extraMissions).toEqual(['dash']);
        expect(p.cost_worst_s > p.cost_nom_s).toBe(true);
        // farthest point is the dash wp — one RTL from there
        expect(p.ret_farthest_m).toBeCloseTo(fn_dist([30.01, 31.0], [30.0, 31.0]), 3);
        expect(p.available_s).toBeCloseTo(1200 * 0.75, 6);
    });
});

describe('SAR op — estimates snapshot', () => {
    test('END/TIM findings for op_sar_full are stable', () => {
        const ctx: VerifyCtx = {
            binding: {
                sdr: ['mast'], searcher: ['s1', 's2', 's3'],
                spotter: ['p1'], ambulance: ['a1'],
            },
            fleet: {
                mast: { cls: 'static', home: [30.04, 31.04, 0] },
                s1: { cls: 'copter', home: [30.04, 31.04, 0] },
                s2: { cls: 'copter', home: [30.04, 31.04, 0] },
                s3: { cls: 'copter', home: [30.04, 31.04, 0] },
                p1: { cls: 'copter', home: [30.04, 31.04, 0] },
                a1: { cls: 'copter', home: [30.04, 31.04, 0] },
            },
        };
        const findings = fn_verifyOperation(SAR_OP, ctx)
            .filter((f) => f.rule.startsWith('END-') || f.rule.startsWith('TIM-'));
        expect(findings).toMatchSnapshot();
    });
});

describe('assumptions are printed (V6)', () => {
    test('every END/TIM finding carries assumptions', () => {
        const ctx: VerifyCtx = {
            binding: { solo: ['u1'] },
            fleet: { u1: { cls: 'copter', home: [30.0, 31.0, 0] } },
        };
        const bad = require('./__fixtures__/verify/END-002.bad.op.json') as Operation;
        const findings = fn_verifyOperation(bad, ctx)
            .filter((f) => f.rule.startsWith('END-'));
        expect(findings.length).toBeGreaterThan(0);
        for (const f of findings) {
            expect(Array.isArray(f.assumptions) && f.assumptions.length > 0).toBe(true);
        }
    });
});

describe('review fixes — home datum, branch alternatives, mission end, TIM-001', () => {
    const T = { id: 't', nav: 'takeoff', alt: 30 };
    const fn_op = (o: Record<string, unknown>): Operation =>
        ({ fileType: 'de_operation', schema: 'de.operation/2', op: 'est_fix', ...o } as unknown as Operation);

    test('a reported AMSL home altitude never becomes the start altitude', () => {
        const flat = fn_estimateMission(NAV_ALL_PKG, 'main', COPTER, { home: [30.0, 31.0] });
        const amsl = fn_estimateMission(NAV_ALL_PKG, 'main', COPTER, { home: [30.0, 31.0, 300] });
        expect(amsl?.t_nom_s).toBeCloseTo(flat?.t_nom_s as number, 6);
        expect(amsl?.cost_worst_s).toBeCloseTo(flat?.cost_worst_s as number, 6);
    });

    const BRANCH_OP = fn_op({
        roles: { a: { count: 1, vehicle: 'copter' } },
        events: { 'op1.found': {} },
        missions: { a: {
            main: { trigger: 'op.start', end: 'hold', steps: [T,
                { id: 'w', nav: 'wp', pos: [30.001, 31.0, 30] },
                { id: 'b', branch: { if_event: 'op1.found', then: 'near', else: 'far' },
                  timeout: 30, on_timeout: 'else' }] },
            near: { trigger: 'manual', end: 'hold', steps: [{ id: 'w', nav: 'wp', pos: [30.002, 31.0, 30] }] },
            far: { trigger: 'manual', end: 'hold', steps: [{ id: 'w', nav: 'wp', pos: [30.02, 31.0, 30] }] },
        } },
    });
    const CTX: VerifyCtx = { binding: { a: ['u1'] }, fleet: { u1: { cls: 'copter', home: [30.0, 31.0] } } };

    test('only the dearest then/else alternative of a branch is nominal', () => {
        // op1.found is only GCS-fired, so 'near' (then) is operator-strength
        // and 'far' (else, the timeout path) is internal — make both internal
        // by giving the event a plan producer before the branch
        const op = JSON.parse(JSON.stringify(BRANCH_OP));
        op.missions.a.main.steps.splice(2, 0, { id: 'e', emit: 'op1.found' });
        const [p] = fn_rolePlans(op, CTX);
        expect(p.nominalMissions).toEqual(['far', 'main']);
        expect(p.extraMissions).toEqual(['near']);
        expect(p.assumptions.join(' ')).toContain('dearest one per branch');
    });

    test("a mission's end: rtl is flown in the nominal plan", () => {
        const fn_cost = (p_end: string): number => {
            const op = fn_op({
                roles: { a: { count: 1, vehicle: 'copter' } },
                missions: { a: { main: { trigger: 'op.start', end: p_end, steps: [T,
                    { id: 'w', nav: 'wp', pos: [30.01, 31.0, 30] }] } } },
            });
            return fn_rolePlans(op, CTX)[0].cost_nom_s;
        };
        // ~1.1 km out at 5 m/s + 20 s sink from 30 m
        const leg = fn_dist([30.01, 31.0], [30.0, 31.0]) / COPTER.cruise_mps + 30 / COPTER.sink_mps;
        expect(fn_cost('rtl') - fn_cost('hold')).toBeCloseTo(leg, 3);
        expect(fn_cost('land') - fn_cost('hold')).toBeCloseTo(30 / COPTER.sink_mps, 3);
    });

    /** a gate on role q waiting for 'op1.go' from producer roles. */
    const fn_barrier = (p_gate: Record<string, unknown>): Operation => fn_op({
        roles: { q: { count: 1, vehicle: 'copter' }, early: { count: 1, vehicle: 'copter' },
            late: { count: 1, vehicle: 'copter' } },
        events: { 'op1.go': {} },
        missions: {
            q: { m: { trigger: 'op.start', end: 'hold', steps: [T,
                { id: 'g', gate: p_gate, timeout: 30, on_timeout: 'rtl' }] } },
            early: { m: { trigger: 'op.start', end: 'hold', steps: [T,
                { id: 'e1', emit: 'op1.go' },
                { id: 'w', nav: 'wp', pos: [30.03, 31.0, 30] },
                { id: 'e2', emit: 'op1.go' }] } },
            late: { m: { trigger: 'op.start', end: 'hold', steps: [T,
                { id: 'w', nav: 'wp', pos: [30.03, 31.0, 30] },
                { id: 'e', emit: 'op1.go' }] } },
        },
    });
    const HOMES: VerifyCtx = {
        binding: { q: ['uq'], early: ['ue'], late: ['ul'] },
        fleet: {
            uq: { cls: 'copter', home: [30.0, 31.0] },
            ue: { cls: 'copter', home: [30.0, 31.0] },
            ul: { cls: 'copter', home: [30.0, 31.0] },
        },
    };
    const TIM = (op: Operation) => {
        const f = fn_verifyOperation(op, HOMES);
        expect(f.some((x) => x.rule === 'VER-000')).toBe(false);
        return f.filter((x) => x.rule === 'TIM-001');
    };

    test('TIM-001: the first emit releases a barrier, not the latest', () => {
        // 'early' emits at take-off AND again ~3.3 km later — the first emit counts
        expect(TIM(fn_barrier({ all_of: [{ event: 'op1.go', from: 'early', n: 1 }] }))).toHaveLength(0);
        expect(TIM(fn_barrier({ all_of: [{ event: 'op1.go', from: 'late', n: 1 }] }))).toHaveLength(1);
    });

    test('TIM-001: an any_of barrier is late only when even its earliest term is', () => {
        expect(TIM(fn_barrier({ any_of: [{ event: 'op1.go', from: 'late', n: 1 },
            { event: 'op1.go', from: 'early', n: 1 }] }))).toHaveLength(0);
        expect(TIM(fn_barrier({ any_of: [{ event: 'op1.go', from: 'late', n: 1 }] }))).toHaveLength(1);
    });
});

describe('MP-0506 — the bound unit airframe profile drives END', () => {
    /** nominal ~687 s at copter defaults: > 600*0.75, < 1200*0.75. */
    const fn_op = (p_params?: Record<string, unknown>): Operation => ({
        fileType: 'de_operation', schema: 'de.operation/2', op: 'af_unit',
        ...(p_params !== undefined ? { params: p_params } : {}),
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: { solo: { main: {
            trigger: 'op.start', end: 'hold',
            steps: [
                { id: 't', nav: 'takeoff', alt: 30 },
                { id: 'w', nav: 'wp', pos: [30.03, 31.0, 50] },
            ],
        } } },
    } as unknown as Operation);
    const CTX: VerifyCtx = {
        binding: { solo: ['u1'] },
        fleet: { u1: { cls: 'copter', home: [30.0, 31.0, 0] } },
    };
    const fn_end = (op: Operation, ctx: VerifyCtx, rule: string) =>
        fn_verifyOperation(op, ctx).find((f) => f.rule === rule);

    test('a 600 s unit profile flags END-001 where the class default does not', () => {
        const c_unitCtx: VerifyCtx = {
            ...CTX,
            airframes: { u1: { ...AIRFRAME_DEFAULTS.copter, endurance_s: 600 } },
        };
        expect(fn_end(fn_op(), c_unitCtx, 'END-001')).toBeDefined();
        expect(fn_end(fn_op(), CTX, 'END-001')).toBeUndefined();
    });

    test('END-004 names the source for each role and unit', () => {
        const c_unit = fn_end(fn_op(), {
            ...CTX,
            airframes: { u1: { ...AIRFRAME_DEFAULTS.copter, endurance_s: 600 } },
        }, 'END-004');
        expect(c_unit?.data?.airframe_source).toBe('unit profile');
        expect(c_unit?.msg).toContain('unit profile');

        const c_op = fn_end(fn_op({
            airframe: { solo: { endurance_s: 900 } },
        }), CTX, 'END-004');
        expect(c_op?.data?.airframe_source).toBe('operation override');
        expect(c_op?.msg).toContain('operation override');

        const c_cls = fn_end(fn_op(), CTX, 'END-004');
        expect(c_cls?.data?.airframe_source).toBe('class default');
        expect(c_cls?.msg).toContain('class default');

        // a unit profile outranks an operation override
        const c_both = fn_end(fn_op({
            airframe: { solo: { endurance_s: 900 } },
        }), {
            ...CTX,
            airframes: { u1: { ...AIRFRAME_DEFAULTS.copter, endurance_s: 600 } },
        }, 'END-004');
        expect(c_both?.data?.airframe_source).toBe('unit profile');
    });
});
