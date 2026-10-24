/**
 * MP-0334 (MR-B2) — op.inputs: validation (INP-*) + the resolve pass.
 *
 *   an op whose `with` params carry '$input.<name>' compiles — after
 *       fn_resolveInputs — to the SAME package hash as the literal
 *       equivalent (the declarations are stripped before op_hash);
 *   an unbound input refuses resolve with E_INPUT_UNBOUND — the
 *       distinct finding that blocks deploy ahead of compile;
 *   unknown / misplaced / malformed refs and bad declarations fail
 *       validation (INP-001..005), a declared-but-unused input warns;
 *   fn_inputCandidates reads the PF-02 advert surface and a value
 *       outside it fails E_INPUT_VALUE;
 *   an op without inputs passes through untouched and compiles
 *       unchanged.
 */

import { fn_resolveInputs } from '../inputs/resolve';
import { fn_inputCandidates } from '../inputs/inputs';
import { compileOperation } from '../compile';
import { validateOperation } from '../validate';
import { fn_packageHash } from '../packageHash';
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
    toBeFalsy(): void;
    toBeUndefined(): void;
    toContain(needle: unknown): void;
    not: { toContain(needle: unknown): void; toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function clone(v: any): any {
    return JSON.parse(JSON.stringify(v));
}

/** the hard-coded equivalent — what the resolved op must equal. */
const LITERAL_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'home_guard',
    roles: {
        drone_guard: { count: 1, vehicle: 'copter', requires: ['gpio', 'sound'] },
    },
    missions: {
        drone_guard: {
            warn: {
                trigger: 'manual',
                steps: [
                    { id: 'flash', do: 'gpio.write', with: { pin: 'strobe_light', value: 1 } },
                    { id: 'say',   do: 'sound.say',  with: { text: 'GET OUT OF AREA' } },
                ],
                on_exit: [
                    { do: 'gpio.write', with: { pin: 'strobe_light', value: 0 } },
                ],
                end: 'hold',
            },
        },
    },
};

/** the input version — '$input.strobe' everywhere 'strobe_light' sat. */
function fn_inputOp(decl?: Record<string, unknown>): Operation {
    const op = clone(LITERAL_OP);
    op.missions.drone_guard.warn.steps[0].with.pin = '$input.strobe';
    op.missions.drone_guard.warn.on_exit[0].with.pin = '$input.strobe';
    op.inputs = {
        strobe: decl ?? {
            kind: 'gpio.output',
            role: 'drone_guard',
            why: 'warn.flash — strobe pin on the bound unit',
            default: 'strobe_light',
        },
    };
    return op;
}

const BINDING = { role: 'drone_guard', vehicle: 'copter' } as const;

function fn_errorTexts(r: { errors: { path: string; message: string }[] }): string {
    return r.errors.map((e) => `${e.path}: ${e.message}`).join('\n');
}

function fn_warnTexts(r: { warnings: { path: string; message: string }[] }): string {
    return r.warnings.map((e) => `${e.path}: ${e.message}`).join('\n');
}

describe('fn_resolveInputs — substitution', () => {
    it('resolves the default and compiles to the literal package hash', () => {
        const resolved = fn_resolveInputs(fn_inputOp());
        expect(resolved.ok).toBeTruthy();
        expect(resolved.op).not.toBeUndefined();
        expect(resolved.op!.inputs).toBeUndefined();
        const warn = resolved.op!.missions!.drone_guard.warn as any;
        expect(warn.steps[0].with.pin).toBe('strobe_light');
        expect(warn.on_exit[0].with.pin).toBe('strobe_light');

        const a = compileOperation(resolved.op, BINDING);
        const b = compileOperation(clone(LITERAL_OP), BINDING);
        expect(a.ok).toBeTruthy();
        expect(b.ok).toBeTruthy();
        expect(fn_packageHash(a.package!)).toBe(fn_packageHash(b.package!));
        expect(a.package!.op_hash).toBe(b.package!.op_hash);
    });

    it('a bound value wins over the authored default', () => {
        const resolved = fn_resolveInputs(fn_inputOp(), { strobe: 'aux_light' });
        expect(resolved.ok).toBeTruthy();
        const warn = resolved.op!.missions!.drone_guard.warn as any;
        expect(warn.steps[0].with.pin).toBe('aux_light');
        expect(warn.on_exit[0].with.pin).toBe('aux_light');
    });

    it('an unbound input refuses with E_INPUT_UNBOUND', () => {
        const op = fn_inputOp({ kind: 'gpio.output', role: 'drone_guard', why: 'the strobe' });
        const resolved = fn_resolveInputs(op);
        expect(resolved.ok).toBeFalsy();
        expect(resolved.op).toBeUndefined();
        expect(fn_errorTexts(resolved)).toContain('E_INPUT_UNBOUND');
    });

    it('a ref to an undeclared input refuses with E_INPUT_UNKNOWN', () => {
        const op = fn_inputOp();
        (op.missions!.drone_guard.warn.steps![0] as any).with.pin = '$input.nosuch';
        const resolved = fn_resolveInputs(op);
        expect(resolved.ok).toBeFalsy();
        expect(fn_errorTexts(resolved)).toContain('E_INPUT_UNKNOWN');
    });

    it('a stray ref outside a with resource param refuses with E_INPUT_SLOT', () => {
        const op = fn_inputOp();
        (op.missions!.drone_guard.warn.steps![1] as any).with.text = '$input.strobe';
        const resolved = fn_resolveInputs(op);
        expect(resolved.ok).toBeFalsy();
        expect(fn_errorTexts(resolved)).toContain('E_INPUT_SLOT');
    });

    it('a chosen value outside the unit candidates refuses with E_INPUT_VALUE', () => {
        const resolved = fn_resolveInputs(fn_inputOp(), {}, {
            candidates: () => ['aux_light'],
        });
        expect(resolved.ok).toBeFalsy();
        expect(fn_errorTexts(resolved)).toContain('E_INPUT_VALUE');
    });

    it('an op without inputs passes through untouched', () => {
        const op = clone(LITERAL_OP);
        const resolved = fn_resolveInputs(op);
        expect(resolved.ok).toBeTruthy();
        expect(resolved.op).toBe(op);
        const c = compileOperation(op, BINDING);
        expect(c.ok).toBeTruthy();
    });
});

describe('fn_inputCandidates — the PF-02 advert surface', () => {
    const caps = {
        gpio: {
            ch: 'h', module: 'de_rpi_gpio', ver: '1.0',
            advert: {
                schema: 'de.cap/1', ns: 'gpio', module: 'de_rpi_gpio', ver: '1.0',
                resources: { strobe_light: 'output', aux_light: 'output', btn: 'input' },
            },
        },
        sound: { src: 'bridge', actions: ['say'] },
    };
    it('lists resource keys of the input class under its ns', () => {
        expect(fn_inputCandidates(caps as any, 'gpio.output')).toEqual(['aux_light', 'strobe_light']);
    });
    it('undefined for an unadvertised ns, a bridge ns, or no resources map', () => {
        expect(fn_inputCandidates(caps as any, 'sound.clip')).toBeUndefined();
        expect(fn_inputCandidates(caps as any, 'perceive.channel')).toBeUndefined();
        expect(fn_inputCandidates(undefined, 'gpio.output')).toBeUndefined();
    });
});

describe('validateOperation — INP rules', () => {
    it('accepts a declared, referenced input (no INP findings)', () => {
        const v = validateOperation(fn_inputOp());
        expect(fn_errorTexts(v)).not.toContain('INP-');
        expect(fn_warnTexts(v)).not.toContain('INP-');
        expect(v.ok).toBeTruthy();
    });

    it('INP-001 — a ref names no declared input', () => {
        const op = fn_inputOp();
        delete op.inputs;
        const v = validateOperation(op);
        expect(v.ok).toBeFalsy();
        expect(fn_errorTexts(v)).toContain('INP-001');
    });

    it('INP-002 — a declared input never referenced warns', () => {
        const op = clone(LITERAL_OP) as Operation;
        op.inputs = { strobe: { kind: 'gpio.output', role: 'drone_guard' } };
        const v = validateOperation(op);
        expect(fn_warnTexts(v)).toContain('INP-002');
        expect(fn_errorTexts(v)).not.toContain('INP-');
    });

    it('INP-003 — a ref on a non-resource with key errors', () => {
        const op = fn_inputOp();
        (op.missions!.drone_guard.warn.steps![1] as any).with.text = '$input.strobe';
        const v = validateOperation(op);
        expect(fn_errorTexts(v)).toContain('INP-003');
    });

    it('INP-003 — a ref outside any with param errors', () => {
        const op = fn_inputOp();
        (op.missions!.drone_guard.warn as any).params = { pin: '$input.strobe' };
        const v = validateOperation(op);
        expect(fn_errorTexts(v)).toContain('INP-003');
    });

    it('INP-004 — the marker embedded in a string errors', () => {
        const op = fn_inputOp();
        (op.missions!.drone_guard.warn.steps![0] as any).with.pin = 'pre_$input.strobe';
        const v = validateOperation(op);
        expect(fn_errorTexts(v)).toContain('INP-004');
    });

    it('INP-005 — malformed declarations error', () => {
        const bad = fn_inputOp({ role: 'drone_guard' });   // no kind
        const v1 = validateOperation(bad);
        expect(fn_errorTexts(v1)).toContain('INP-005');

        const wrongRole = fn_inputOp({ kind: 'gpio.output', role: 'ghost' });
        const v2 = validateOperation(wrongRole);
        expect(fn_errorTexts(v2)).toContain('INP-005');

        const dotted = fn_inputOp();
        dotted.inputs!['camera_mast_watch.cam'] = { kind: 'camera.channel', role: 'drone_guard' };
        const v3 = validateOperation(dotted);   // namespaced names are legal
        expect(fn_errorTexts(v3)).not.toContain('INP-005');
    });
});
