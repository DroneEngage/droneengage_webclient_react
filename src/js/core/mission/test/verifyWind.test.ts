/**
 * MP-0507 — wind in the endurance estimates: fn_windGroundMps goldens,
 * the mission walk under head/tail/cross wind, the no-direction
 * worst case, and the END-005 rule. With no wind in the context every
 * figure is identical to before (the P5-05 goldens still pass).
 */

import {
    AIRFRAME_DEFAULTS, fn_estimateMission, fn_rolePackage, fn_windGroundMps,
} from '../verify/estimate';
import { fn_rolePlans } from '../verify/endurance';
import { fn_verifyOperation } from '../verify/index';
import { fn_bearing, fn_dist, fn_offset } from '../geo/geoCore';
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
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeCloseTo(expected: number, digits?: number): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    not: { toBe(expected: unknown): void; toBeNull(): void; toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

const COPTER = AIRFRAME_DEFAULTS.copter;
const HOME: [number, number, number] = [30.0, 31.0, 0];

const fn_op = (o: Record<string, unknown>): Operation =>
    ({ fileType: 'de_operation', schema: 'de.operation/2', op: 'wind_test', ...o } as unknown as Operation);

/** a copter op: takeoff at home + the given wp legs (bearing, metres). */
const fn_windOp = (p_legs: number[]): { op: Operation; pkg: Package } => {
    const steps: Record<string, unknown>[] = [
        { id: 't', nav: 'takeoff', alt: 30 },
    ];
    p_legs.forEach((b, i) => {
        const p = fn_offset([HOME[0], HOME[1]], b, 1000);
        steps.push({ id: `w${i}`, nav: 'wp', pos: [p[0], p[1], 30] });
    });
    const op = fn_op({
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: { solo: { main: { trigger: 'op.start', end: 'hold', steps } } },
    });
    const pkg = fn_rolePackage(op, 'solo', 'copter');
    if (pkg === null) throw new Error('wind_test must compile');
    return { op, pkg };
};

/** the single horizontal leg of the estimate (the wp leg; takeoff has d=0). */
const fn_wpLeg = (pkg: Package, wind: { speed_mps: number; from_deg?: number } | undefined) => {
    const est = fn_estimateMission(pkg, 'main', COPTER, { home: HOME, wind });
    if (est === null) throw new Error('main must estimate');
    const leg = est.legs.find((l) => l.dist_m > 0);
    if (leg === undefined) throw new Error('a positioned leg must exist');
    return { est, leg };
};

describe('fn_windGroundMps — the wind triangle', () => {
    test('a 1000 m leg at 5 m/s cruise: 3 m/s headwind -> 2 m/s, tailwind -> 8 m/s', () => {
        // headwind: wind FROM the direction of travel blows against it
        expect(fn_windGroundMps(5, 90, { speed_mps: 3, from_deg: 90 })).toBeCloseTo(2, 6);
        // tailwind: wind FROM 270 blows toward 90 — with the leg
        expect(fn_windGroundMps(5, 90, { speed_mps: 3, from_deg: 270 })).toBeCloseTo(8, 6);
        // 1000 m / 2 m/s = 500 s headwind, 1000 m / 8 m/s = 125 s tailwind
        expect(1000 / (fn_windGroundMps(5, 90, { speed_mps: 3, from_deg: 90 }) as number)).toBeCloseTo(500, 3);
        expect(1000 / (fn_windGroundMps(5, 90, { speed_mps: 3, from_deg: 270 }) as number)).toBeCloseTo(125, 3);
    });

    test('crosswind crabs: g = sqrt(v^2 - w^2) along track', () => {
        // wind FROM 0 (north) on an east (90 deg) leg = pure crosswind
        expect(fn_windGroundMps(5, 90, { speed_mps: 3, from_deg: 0 })).toBeCloseTo(4, 6);
    });

    test('no wind / zero wind returns the airspeed unchanged', () => {
        expect(fn_windGroundMps(5, 90, undefined)).toBe(5);
        expect(fn_windGroundMps(5, 90, { speed_mps: 0 })).toBe(5);
        expect(fn_windGroundMps(5, 90, { speed_mps: -1 })).toBe(5);
    });

    test('no direction = full headwind; wind >= airspeed = no headway', () => {
        expect(fn_windGroundMps(5, undefined, { speed_mps: 3 })).toBeCloseTo(2, 6);
        expect(fn_windGroundMps(5, 90, { speed_mps: 3 })).toBeCloseTo(2, 6); // from_deg absent
        expect(fn_windGroundMps(5, undefined, { speed_mps: 5 })).toBeNull();
        expect(fn_windGroundMps(5, undefined, { speed_mps: 8 })).toBeNull();
        // directed: a tailwind stronger than the airspeed still flies
        expect(fn_windGroundMps(5, 90, { speed_mps: 8, from_deg: 270 })).not.toBeNull();
    });
});

describe('fn_estimateMission — wind on the walk', () => {
    test('headwind and tailwind scale the leg time (d ~ 1000 m)', () => {
        const { pkg } = fn_windOp([90]);
        const d = fn_dist([HOME[0], HOME[1]], fn_offset([HOME[0], HOME[1]], 90, 1000));
        expect(d).toBeGreaterThan(990);
        expect(d).toBeLessThan(1010);
        const brg = fn_bearing([HOME[0], HOME[1]], fn_offset([HOME[0], HOME[1]], 90, 1000));

        const head = fn_wpLeg(pkg, { speed_mps: 3, from_deg: brg });
        expect(head.leg.t_nom_s).toBeCloseTo(d / (COPTER.cruise_mps - 3), 3);
        expect(head.leg.t_nom_s).toBeGreaterThan(450);   // ~500 s at ~1000 m
        expect(head.leg.t_nom_s).toBeLessThan(550);
        expect(head.est.wind_blocked).toBe(false);

        const tail = fn_wpLeg(pkg, { speed_mps: 3, from_deg: (brg + 180) % 360 });
        expect(tail.leg.t_nom_s).toBeCloseTo(d / (COPTER.cruise_mps + 3), 3);
        expect(tail.leg.t_nom_s).toBeGreaterThan(100);   // ~125 s at ~1000 m
        expect(tail.leg.t_nom_s).toBeLessThan(150);
    });

    test('no direction: every leg takes a full headwind', () => {
        // two legs on different bearings — east and north
        const { pkg } = fn_windOp([90, 0]);
        const est = fn_estimateMission(pkg, 'main', COPTER,
            { home: HOME, wind: { speed_mps: 3 } });
        if (est === null) throw new Error('main must estimate');
        const legs = est.legs.filter((l) => l.dist_m > 0);
        // two wp legs + the end contingency's way home (worst clock only)
        const wpLegs = legs.filter((l) => l.kind !== 'end.contingency');
        const homeLegs = legs.filter((l) => l.kind === 'end.contingency');
        expect(wpLegs.length).toBe(2);
        expect(homeLegs.length).toBe(1);
        for (const l of wpLegs) {
            // g = cruise - wind on EVERY bearing — the worst case
            expect(l.t_nom_s).toBeCloseTo(l.dist_m / (COPTER.cruise_mps - 3), 3);
        }
        const c = homeLegs[0];
        expect(c.t_nom_s).toBe(0);
        expect(c.t_worst_s).toBeCloseTo(
            c.dist_m / (COPTER.cruise_mps - 3) + 30 / COPTER.sink_mps, 3);
        expect(est.assumptions.join(' ')).toContain('full headwind');
    });

    test('wind >= cruise with no direction blocks the leg (END-005 input)', () => {
        const { pkg } = fn_windOp([90]);
        const { est } = fn_wpLeg(pkg, { speed_mps: COPTER.cruise_mps });
        expect(est.wind_blocked).toBe(true);
        const { est: okEst } = fn_wpLeg(pkg, { speed_mps: COPTER.cruise_mps - 0.5 });
        expect(okEst.wind_blocked).toBe(false);
    });

    test('no wind: wind_blocked false and times identical to no opts', () => {
        const { pkg } = fn_windOp([90]);
        const a = fn_estimateMission(pkg, 'main', COPTER, { home: HOME });
        const b = fn_estimateMission(pkg, 'main', COPTER, { home: HOME, wind: { speed_mps: 0 } });
        if (a === null || b === null) throw new Error('main must estimate');
        expect(b.t_nom_s).toBeCloseTo(a.t_nom_s, 6);
        expect(b.wind_blocked).toBe(false);
    });
});

describe('END-005 — wind leaves a leg with no headway', () => {
    const CTX = (wind?: { speed_mps: number; from_deg?: number }): VerifyCtx => ({
        binding: { solo: ['u1'] },
        fleet: { u1: { cls: 'copter', home: [30.0, 31.0, 0] } },
        ...(wind !== undefined ? { wind } : {}),
    });

    test('wind >= cruise gives one END-005 error for the role and unit', () => {
        const { op } = fn_windOp([90]);
        const findings = fn_verifyOperation(op, CTX({ speed_mps: 5 }));
        const end5 = findings.filter((f) => f.rule === 'END-005');
        expect(end5).toHaveLength(1);
        expect(end5[0].sev).toBe('error');
        expect(end5[0].where?.role).toBe('solo');
        expect(end5[0].data?.unit).toBe('u1');
        expect(end5[0].assumptions?.join(' ')).toContain('wind');
    });

    test('a flyable wind gives no END-005; no wind gives none either', () => {
        const { op } = fn_windOp([90]);
        expect(fn_verifyOperation(op, CTX({ speed_mps: 3 })).filter((f) => f.rule === 'END-005'))
            .toHaveLength(0);
        expect(fn_verifyOperation(op, CTX()).filter((f) => f.rule === 'END-005'))
            .toHaveLength(0);
    });

    test('END findings use the wind times and name the wind', () => {
        const { op } = fn_windOp([90]);
        const [p] = fn_rolePlans(op, CTX({ speed_mps: 3 }));
        expect(p.ok).toBe(true);
        expect(p.wind_blocked).toBe(false);
        expect(p.assumptions.join(' ')).toContain('wind 3 m/s');
        // 3 m/s worst-case headwind on a ~1 km leg: ~d/2 vs ~d/5 still air
        expect(p.cost_nom_s).toBeGreaterThan(0);
    });
});
