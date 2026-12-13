/**
 * MP-0503 — quickFly.test.ts
 *
 * The one-drone quick path: fn_quickFly eligibility (exactly one
 * fitting role, min <= 1, every fit reason passing) and fn_quickFlyNext
 * (bind -> verify -> prepare -> arm -> start -> run, first closed gate
 * wins, verify never skipped).
 */
import { fn_quickFly, fn_quickFlyNext, fn_quickFlyInitial } from '../quickFly';
import type { Operation } from '../../types';
import type { DeployVehicle, QuickFlyGates, QuickFlyState } from '../deployTypes';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toContain(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void; toContain(e: unknown): void };
};
/* eslint-enable no-unused-vars */

/* eslint-disable @typescript-eslint/no-explicit-any */

const NAV_MISSION = { trigger: 'op.start', steps: [{ nav: { takeoff: { alt: 10 } } }], end: 'hold' };
const SENSOR_MISSION = { trigger: 'manual', steps: [{ do: 'camera.snap' }], end: 'hold' };

function mkOp(roles: Record<string, unknown>, missions: Record<string, unknown>): any {
    return {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'rescue',
        roles, events: {}, missions,
    };
}

function mkV(party: string, over: Partial<DeployVehicle> = {}): DeployVehicle {
    return {
        party, name: party, online: true, isStatic: false,
        vehicleClass: 'copter', caps: {}, armed: false,
        ...over,
    };
}

const GATES = (over: Partial<QuickFlyGates> = {}): QuickFlyGates => ({
    bound: false, verifyOk: false, ready: false, armed: false, started: false, ...over,
});

const AT = (step: QuickFlyState['step']): QuickFlyState => ({ step });

describe('fn_quickFly - eligible', () => {
    it('one copter role and one fitting copter -> eligible with the binding and start mission', () => {
        const op = mkOp(
            { cop: { count: 1, vehicle: 'copter' } },
            { cop: { launch: NAV_MISSION, orbit: SENSOR_MISSION } },
        ) as Operation;
        const plan = fn_quickFly(op, [mkV('U1')], 'U1');
        expect(plan.eligible).toBe(true);
        expect(plan.reasons).toEqual([]);
        expect(plan.binding).toEqual({ cop: ['U1'] });
        expect(plan.role).toBe('cop');
        expect(plan.startMission).toBe('launch');   // the op.start mission
    });

    it('a single any-role operation still picks the op.start mission', () => {
        const op = mkOp(
            { solo: { count: 1, vehicle: 'any' } },
            { solo: { scan: SENSOR_MISSION, go: NAV_MISSION } },
        ) as Operation;
        const plan = fn_quickFly(op, [mkV('U1')], 'U1');
        expect(plan.eligible).toBe(true);
        expect(plan.startMission).toBe('go');
    });

    it('two roles where the unit fits exactly one -> eligible for that role', () => {
        const op = mkOp(
            { cop: { count: 1, vehicle: 'copter' },
              spot: { count: 1, vehicle: 'static' } },
            { cop: { m: NAV_MISSION }, spot: { m: SENSOR_MISSION } },
        ) as Operation;
        const vehicles = [
            mkV('U1'),
            mkV('S1', { isStatic: true, vehicleClass: 'static' }),
        ];
        expect(fn_quickFly(op, vehicles, 'U1').binding).toEqual({ cop: ['U1'] });
        const s = fn_quickFly(op, vehicles, 'S1');
        expect(s.eligible).toBe(true);
        expect(s.binding).toEqual({ spot: ['S1'] });
    });
});

describe('fn_quickFly - not eligible', () => {
    it('an unknown party is not eligible', () => {
        const op = mkOp({ cop: { count: 1 } }, { cop: { m: NAV_MISSION } }) as Operation;
        const plan = fn_quickFly(op, [mkV('U1')], 'U9');
        expect(plan.eligible).toBe(false);
        expect(plan.reasons.length).toBeGreaterThan(0);
    });

    it('an operation with no roles is not eligible', () => {
        const op = mkOp({}, {}) as Operation;
        const plan = fn_quickFly(op, [mkV('U1')], 'U1');
        expect(plan.eligible).toBe(false);
        expect(plan.reasons[0]).toContain('no roles');
    });

    it('two flying roles the unit fits -> not eligible', () => {
        const op = mkOp(
            { lead: { count: 1, vehicle: 'copter' },
              wing: { count: 1, vehicle: 'copter' } },
            { lead: { m: NAV_MISSION }, wing: { m: NAV_MISSION } },
        ) as Operation;
        const plan = fn_quickFly(op, [mkV('U1')], 'U1');
        expect(plan.eligible).toBe(false);
        expect(plan.binding).toEqual({});
        expect(plan.reasons.some((r) => r.indexOf('exactly one') >= 0)).toBe(true);
    });

    it('a unit of the wrong class -> not eligible with the fit reason', () => {
        const op = mkOp(
            { plane: { count: 1, vehicle: 'plane' } },
            { plane: { m: NAV_MISSION } },
        ) as Operation;
        const plan = fn_quickFly(op, [mkV('U1')], 'U1');   // copter vs plane role
        expect(plan.eligible).toBe(false);
        expect(plan.reasons.some((r) => r.indexOf('plane') >= 0)).toBe(true);
    });

    it('a unit that fails a fit reason (missing caps) -> not eligible', () => {
        const op = mkOp(
            { cam: { count: 1, vehicle: 'any', requires: ['camera'] } },
            { cam: { m: SENSOR_MISSION } },
        ) as Operation;
        const plan = fn_quickFly(op, [mkV('U1', { caps: {} })], 'U1');
        expect(plan.eligible).toBe(false);
        expect(plan.reasons.some((r) => r.indexOf("missing 'camera'") >= 0)).toBe(true);
    });

    it('a role with min 2 -> not eligible', () => {
        const op = mkOp(
            { pair: { count: { min: 2, max: 3 }, vehicle: 'copter' } },
            { pair: { m: NAV_MISSION } },
        ) as Operation;
        const plan = fn_quickFly(op, [mkV('U1'), mkV('U2')], 'U1');
        expect(plan.eligible).toBe(false);
        expect(plan.reasons.some((r) => r.indexOf('at least 2') >= 0)).toBe(true);
    });
});

describe('fn_quickFlyNext', () => {
    it('stops at verify when the verify gate is closed', () => {
        const n = fn_quickFlyNext(AT('bind'), GATES({ bound: true }));
        expect(n.step).toBe('verify');
        expect(n.reason).toBeDefined();
    });

    it('stops at bind when no unit can fly alone', () => {
        const n = fn_quickFlyNext(fn_quickFlyInitial(), GATES());
        expect(n.step).toBe('bind');
        expect(n.reason).toBeDefined();
    });

    it('stops at prepare when the unit is not READY', () => {
        const n = fn_quickFlyNext(AT('verify'),
            GATES({ bound: true, verifyOk: true }));
        expect(n.step).toBe('prepare');
        expect(n.reason).toBeDefined();
    });

    it('stops at arm when the unit is not armed', () => {
        const n = fn_quickFlyNext(AT('prepare'),
            GATES({ bound: true, verifyOk: true, ready: true }));
        expect(n.step).toBe('arm');
        expect(n.reason).toBeDefined();
    });

    it('stops at start when the unit has not started', () => {
        const n = fn_quickFlyNext(AT('arm'),
            GATES({ bound: true, verifyOk: true, ready: true, armed: true }));
        expect(n.step).toBe('start');
        expect(n.reason).toBeDefined();
    });

    it('gives run only after the unit started', () => {
        const all = GATES({ bound: true, verifyOk: true, ready: true, armed: true });
        expect(fn_quickFlyNext(AT('start'), all).step).toBe('start');
        const n = fn_quickFlyNext(AT('start'), { ...all, started: true });
        expect(n.step).toBe('run');
        expect(n.reason).toBeUndefined();
        // a later step never regresses
        expect(fn_quickFlyNext(AT('run'), GATES()).step).toBe('run');
    });
});
