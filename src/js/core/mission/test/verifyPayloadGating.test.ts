/**
 * TASK-EV-PAY — payload-bay gating on the op surface.
 *
 * The payload namespace has no command events and no ungated release:
 * every physical effect is a `do` action that passes the approval gate.
 * These tests pin the three rules a per-bay action (payload.<bay>) must
 * obey, identical to the frozen payload.release:
 *
 *   1. a payload.* do step can never live in a sensor mission — the
 *      lane has no hold anchor for the approval wait (validate.ts);
 *   2. approval 'auto' (or an omitted approval, which IS auto) on a
 *      payload.* action is a SAF-020 error;
 *   3. a deliver template's each_point payload action resolves the
 *      template's activation approval to 'operator' at compile time,
 *      and keeps its own action-level approval on the instantiated row.
 */

import { validateOperation } from '../validate';
import { compileOperation } from '../compile';
import { fn_verifyOperation } from '../verify/index';
import { fn_registryFromStub, fn_registryFromUnitCaps } from '../capRegistry';
import type { UnitCapabilities } from '../capTypes';
import type { Operation } from '../types';
import type { Finding } from '../verify/types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and verifySafety.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
};
declare function require(id: string): any;
/* eslint-enable no-unused-vars */

// the mutable module object fn_verifyOperation's VER-000 gate calls
// through (same seam the sim harness uses in
// scenarios/support/verify_wrap.js)
const VALIDATE_MODULE = require('../validate');

const RULE = (f: Finding[], id: string): Finding[] => f.filter((x) => x.rule === id);
const ERRS = (f: Finding[]): Finding[] => f.filter((x) => x.sev === 'error');

/** a unit that advertises the two-bay payload surface (TASK-EV-PAY). */
const U_TWO_BAY = fn_registryFromUnitCaps({
    caps: {
        payload: {
            ch: 'c1', module: 'stub_payload', ver: '0.1.0',
            advert: {
                schema: 'de.cap/1', ns: 'payload', module: 'stub_payload',
                ver: '0.1.0',
                actions: {
                    release: {
                        timeout_s: 5,
                        params: {
                            bay: {
                                type: 'enum', values: ['left', 'right'],
                                optional: true, default: 'left',
                            },
                        },
                    },
                    left: { timeout_s: 5 },
                    right: { timeout_s: 5 },
                },
                events: {
                    released: {},
                    'left.released': {},
                    'right.released': {},
                },
                state: { armed_pin: { type: 'string' } },
            },
        },
    },
    state: {}, t: 0,
} as UnitCapabilities);

/** a minimal copter op; p_over merges top-level keys. */
function fn_op(p_over: Record<string, unknown>): Operation {
    const op: Record<string, unknown> = {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'ev_pay_test',
        roles: { amb: { count: 1, vehicle: 'copter', requires: ['payload'] } },
        missions: {
            amb: {
                main: {
                    trigger: 'op.start', end: 'rtl',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                        { id: 'r', nav: 'rtl' },
                    ],
                },
            },
        },
    };
    for (const [k, v] of Object.entries(p_over)) op[k] = v;
    return op as unknown as Operation;
}

/** a 'deliver' template with the given each_point actions. */
function fn_dropTemplate(p_actions: unknown[]): Record<string, unknown> {
    return {
        trigger: 'manual', end: 'rtl',
        gen: {
            type: 'deliver',
            params: {
                to: [30.1, 31.2], transit_alt: 40, drop_alt: 15,
                hover_s: 150,
            },
        },
        each_point: { actions: p_actions },
    };
}

/**
 * fn_verifyOperation's VER-000 gate re-validates the op against the
 * Phase-1 stub registry, which knows only frozen names — a
 * unit-advertised per-bay action (payload.<bay>) fails validation
 * there and the gate swallows every rule finding. The deploy path and
 * the sim harness (scenarios/support/verify_wrap.js) run the same
 * verifier behind a unit-aware composite registry installed through
 * the validateOperation module seam; do exactly that for one call.
 */
function fn_verifyWithTwoBayUnit(p_op: Operation): Finding[] {
    const stub = fn_registryFromStub();
    const composite = {
        source: 'stub',
        namespaces: () => new Set([...U_TWO_BAY.namespaces(), ...stub.namespaces()]),
        action: (n: string) => U_TWO_BAY.action(n) ?? stub.action(n),
        event: (n: string) => U_TWO_BAY.event(n) ?? stub.event(n),
        actions: () => [...new Set([...U_TWO_BAY.actions(), ...stub.actions()])].sort(),
    };
    const orig = VALIDATE_MODULE.validateOperation;
    VALIDATE_MODULE.validateOperation = (doc: unknown,
        opts?: { registry?: unknown }) => orig(doc,
        (opts !== undefined && opts.registry !== undefined)
            ? opts
            : { ...(opts as object ?? {}), registry: composite });
    try {
        return fn_verifyOperation(p_op);
    } finally {
        VALIDATE_MODULE.validateOperation = orig;
    }
}

describe('TASK-EV-PAY payload bay gating', () => {

    test('payload.<bay> in a sensor mission is a validation error', () => {
        const op = fn_op({
            roles: { mast: { count: 1, vehicle: 'static' } },
            missions: {
                mast: {
                    watch: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            {
                                id: 'drop', do: 'payload.left',
                                timeout: 10, on_error: 'end',
                            },
                        ],
                    },
                },
            },
        });
        const res = validateOperation(op);
        expect(res.ok).toBe(false);
        const hit = res.errors.filter((e) =>
            e.path === 'missions.mast.watch.steps[0].do'
            && e.message.includes('not allowed in a sensor mission'));
        expect(hit).toHaveLength(1);
    });

    test('payload.<bay> with approval auto is a SAF-020 error; gated is clean', () => {
        const auto = fn_op({
            missions: {
                amb: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            {
                                id: 'w', nav: 'wp', pos: [30.1, 31.1, 50],
                                actions: [
                                    {
                                        on: 'reached', do: 'payload.left',
                                        approval: 'auto',
                                    },
                                ],
                            },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const errs = ERRS(RULE(fn_verifyWithTwoBayUnit(auto), 'SAF-020'));
        expect(errs).toHaveLength(1);
        expect(errs[0].path)
            .toBe('missions.amb.main.steps[1].actions[0].approval');

        // approval:'operator' on a hold anchor (loiter with time) gates it
        const gated = fn_op({
            missions: {
                amb: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            {
                                id: 'h', nav: 'loiter',
                                pos: [30.1, 31.1, 50], time: 150,
                                actions: [
                                    {
                                        on: 'start', do: 'payload.left',
                                        approval: 'operator',
                                    },
                                ],
                            },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        expect(RULE(fn_verifyWithTwoBayUnit(gated), 'SAF-020')).toHaveLength(0);
    });

    test('a payload.* action with approval auto inside each_point is a SAF-020 error', () => {
        const op = fn_op({
            missions: {
                amb: { drop: fn_dropTemplate([
                    { on: 'start', do: 'payload.left', approval: 'auto' },
                ]) },
            },
        });
        const errs = ERRS(RULE(fn_verifyWithTwoBayUnit(op), 'SAF-020'));
        expect(errs).toHaveLength(1);
        expect(errs[0].path)
            .toBe('missions.amb.drop.each_point.actions[0].approval');
    });

    test('MP-0519: each_point precheck compiles verbatim and bumps de.package/2.7', () => {
        const op = fn_op({
            missions: {
                amb: { drop: fn_dropTemplate([
                    {
                        on: 'start', do: 'payload.left',
                        approval: 'operator',
                        precheck: ['${self.bat >= 30}', '${op.params.drop_enabled == true}'],
                    },
                ]) },
            },
            params: { drop_enabled: true },
        });
        const res = compileOperation(op,
            { role: 'amb', vehicle: 'copter' }, { registry: U_TWO_BAY });
        expect(res.ok).toBe(true);
        expect(res.package?.schema).toBe('de.package/2.7');
        expect(res.package?.templates?.drop?.each_point.actions[0].precheck)
            .toEqual(['${self.bat >= 30}', '${op.params.drop_enabled == true}']);

        const noPrecheck = fn_op({
            missions: { amb: { drop: fn_dropTemplate([
                { on: 'start', do: 'payload.left', approval: 'operator' },
            ]) } },
        });
        const control = compileOperation(noPrecheck,
            { role: 'amb', vehicle: 'copter' }, { registry: U_TWO_BAY });
        expect(control.ok).toBe(true);
        expect(control.package?.schema).toBe('de.package/2.3');
    });

    test('MP-0519: static actions and malformed action prechecks are validation errors', () => {
        const staticOp = fn_op({
            missions: {
                amb: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            {
                                id: 'h', nav: 'loiter', pos: [30.1, 31.1, 50], time: 150,
                                actions: [{
                                    on: 'start', do: 'payload.left', approval: 'operator',
                                    precheck: ['${self.bat >= 30}'],
                                }],
                            },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const staticRes = validateOperation(staticOp);
        expect(staticRes.ok).toBe(false);
        expect(staticRes.errors.filter((e) =>
            e.path === 'missions.amb.main.steps[1].actions[0].precheck'
            && e.message.includes('template each_point actions only'))).toHaveLength(1);

        const bad = fn_op({
            missions: { amb: { drop: fn_dropTemplate([
                {
                    on: 'start', do: 'payload.left', approval: 'operator',
                    precheck: ['battery ${self.bat}'],
                },
            ]) } },
        });
        const badRes = validateOperation(bad);
        expect(badRes.ok).toBe(false);
        expect(badRes.errors.filter((e) =>
            e.path === 'missions.amb.drop.each_point.actions[0].precheck[0]'
            && e.message.includes('whole'))).toHaveLength(1);

        const allocRoot = fn_op({
            missions: { amb: { drop: fn_dropTemplate([
                {
                    on: 'start', do: 'payload.left', approval: 'operator',
                    precheck: ['${alloc.index >= 0}'],
                },
            ]) } },
        });
        const allocRes = validateOperation(allocRoot);
        expect(allocRes.ok).toBe(false);
        expect(allocRes.errors.filter((e) =>
            e.path === 'missions.amb.drop.each_point.actions[0].precheck[0]'
            && e.message.includes("root 'alloc' is not available"))).toHaveLength(1);
    });

    test('each_point payload.<bay> defaults the template activation approval to operator', () => {
        const withPayload = fn_op({
            missions: {
                amb: { drop: fn_dropTemplate([
                    {
                        on: 'start', do: 'payload.left',
                        approval: 'operator',
                    },
                ]) },
            },
        });
        const res = compileOperation(withPayload,
            { role: 'amb', vehicle: 'copter' }, { registry: U_TWO_BAY });
        expect(res.ok).toBe(true);
        const tpl = res.package?.templates?.drop;
        expect(tpl?.approval).toBe('operator');
        expect(tpl?.each_point.actions[0].do).toBe('payload.left');
        expect(tpl?.each_point.actions[0].approval).toBe('operator');

        // control: the same template with no payload action stays 'auto'
        const noPayload = fn_op({
            missions: { amb: { drop: fn_dropTemplate([]) } },
        });
        const res2 = compileOperation(noPayload,
            { role: 'amb', vehicle: 'copter' }, { registry: U_TWO_BAY });
        expect(res2.ok).toBe(true);
        expect(res2.package?.templates?.drop?.approval).toBe('auto');
    });
});
