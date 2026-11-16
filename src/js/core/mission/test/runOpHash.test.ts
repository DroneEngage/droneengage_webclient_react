/**
 * MP-0437 (D10) — ONE run-time operation identity.
 *
 * Before the fix the package op_hash was the hash of the resolved doc
 * while every other caller hashed the authored doc — two identities.
 * For an op that declares places or inputs the two always differed:
 * false mismatch banners, missing overlays, skipped archives, failed
 * wizard restores.
 *
 *   fn_runOpHash(op, inputs) equals the op_hash compileOperation puts
 *       into the package — for ops with places, inputs, both, neither;
 *   the bound values decide the identity — a different binding is a
 *       different run (different hash), the defaults reproduce the
 *       authored-default package;
 *   a doc that cannot resolve (unbound input) has no run identity —
 *       the helper throws and the caller's try/catch gives "not this
 *       run's op".
 */

import { fn_runOpHash } from '../runOpHash';
import { fn_opHash } from '../packageHash';
import { fn_resolveInputs } from '../inputs/resolve';
import { compileOperation, type RoleBinding } from '../compile';
import type { Operation } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toThrow(): void;
    not: { toBe(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function clone(v: any): any {
    return JSON.parse(JSON.stringify(v));
}

const PAD_POS: [number, number, number] = [30.0444, 31.2357, 30];
const YARD_PTS: [number, number][] = [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]];

/** an op with a place ref, an input ref, and inline geometry — every
 *  flavour of authoring machinery in one doc. */
function fn_mixedOp(p_inputDecl?: Record<string, unknown>): Operation {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'home_guard',
        places: {
            home_pad: { type: 'point', hint: 'home', pos: PAD_POS },
        },
        inputs: {
            strobe: p_inputDecl ?? {
                kind: 'gpio.output',
                role: 'drone',
                why: 'warn.flash — strobe pin on the bound unit',
                default: 'strobe_light',
            },
        },
        roles: {
            drone: { count: 1, vehicle: 'copter', requires: ['camera', 'gpio'] },
        },
        missions: {
            drone: {
                respond: {
                    trigger: 'op.start',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        { id: 'w1', nav: 'wp', pos: '@home_pad' },
                        { id: 's1', pattern: 'survey', area: YARD_PTS, spacing: 20, alt: 30 },
                    ],
                    end: 'rtl',
                },
                warn: {
                    trigger: 'manual',
                    steps: [
                        { id: 'flash', do: 'gpio.write', with: { pin: '$input.strobe', value: 1 } },
                    ],
                    on_exit: [
                        { do: 'gpio.write', with: { pin: '$input.strobe', value: 0 } },
                    ],
                    end: 'hold',
                },
            },
        },
    } as unknown as Operation;
}

/** the no-machinery flavour — no places, no inputs. */
function fn_plainOp(): Operation {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'home_guard',
        roles: {
            drone: { count: 1, vehicle: 'copter', requires: ['camera'] },
        },
        missions: {
            drone: {
                respond: {
                    trigger: 'op.start',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        { id: 'w1', nav: 'wp', pos: PAD_POS },
                    ],
                    end: 'rtl',
                },
            },
        },
    } as unknown as Operation;
}

const BINDING: RoleBinding = { role: 'drone', vehicle: 'copter' };

/** what js_opDeploy.fn_compileAll does: inputs first, then compile. */
function fn_deployPackageOpHash(p_op: Operation, p_inputs?: Record<string, unknown>): string {
    const resolved = fn_resolveInputs(p_op, p_inputs);
    expect(resolved.ok).toBeTruthy();
    const c = compileOperation(resolved.op!, BINDING);
    expect(c.ok).toBeTruthy();
    return c.package!.op_hash;
}

describe('fn_runOpHash — one run identity (MP-0437)', () => {

    it('equals the package op_hash for an op with places AND inputs (defaults)', () => {
        const op = fn_mixedOp();
        const pkgHash = fn_deployPackageOpHash(op);
        expect(fn_runOpHash(clone(op))).toBe(pkgHash);
    });

    it('equals the package op_hash for an op with places AND inputs (bound values)', () => {
        const op = fn_mixedOp();
        const inputs = { strobe: 'aux_light' };
        const pkgHash = fn_deployPackageOpHash(op, inputs);
        expect(fn_runOpHash(clone(op), inputs)).toBe(pkgHash);
    });

    it('the authored-doc hash differs — the defect every caller used to have', () => {
        const op = fn_mixedOp();
        // fn_opHash on the raw authored doc keeps places/inputs — a
        // different document, a different identity. This is what the
        // watchers, archives and restores compared before the fix.
        expect(fn_opHash(clone(op))).not.toBe(fn_deployPackageOpHash(op));
    });

    it('a different bound value is a different run identity', () => {
        const op = fn_mixedOp();
        expect(fn_runOpHash(clone(op), { strobe: 'aux_light' }))
            .not.toBe(fn_runOpHash(clone(op)));
    });

    it('equals the package op_hash for a plain op — identity unchanged', () => {
        const op = fn_plainOp();
        const pkgHash = fn_deployPackageOpHash(op);
        expect(fn_runOpHash(clone(op))).toBe(pkgHash);
        // no machinery: the authored doc IS the run doc
        expect(fn_opHash(clone(op))).toBe(pkgHash);
    });

    it('an unbound input has no run identity — the helper throws', () => {
        const op = fn_mixedOp({ kind: 'gpio.output', role: 'drone', why: 'the strobe' });
        expect(() => fn_runOpHash(op)).toThrow();
    });
});
