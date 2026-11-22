/**
 * MP-0335 (MR-B3) — deploy input bindings: the bind-step picker model.
 *
 *   fn_inputBindState fills each declared input's picker from the bound
 *       unit's advertised resources (default pre-selected);
 *   fn_checkInputBindings is the deploy gate — an unbound (or
 *       off-candidates) input is an error;
 *   fn_deployResolveInputs substitutes the chosen value so the compiled
 *       package carries the literal resource key.
 */

import {
    fn_checkInputBindings, fn_deployInputs, fn_deployResolveInputs,
    fn_inputBindState, fn_sanitizeInputValues,
} from '../inputBindings';
import { compileOperation } from '../../compile';
import type { Operation } from '../../types';
import type { DeployVehicle } from '../deployTypes';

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
    toHaveLength(n: number): void;
};
/* eslint-enable no-unused-vars */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function clone(v: any): any {
    return JSON.parse(JSON.stringify(v));
}

const OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'home_guard',
    roles: {
        drone_guard: { count: 1, vehicle: 'copter', requires: ['gpio'] },
    },
    inputs: {
        strobe: {
            kind: 'gpio.output',
            role: 'drone_guard',
            why: 'warn.flash — strobe pin on the bound unit',
            default: 'strobe_light',
        },
    },
    missions: {
        drone_guard: {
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

const VEHICLE: DeployVehicle = {
    party: 'guard1',
    name: 'guard unit',
    online: true,
    vehicleClass: 'copter',
    isStatic: false,
    armed: true,
    caps: {
        gpio: {
            ch: 'h', module: 'de_rpi_gpio', ver: '1.0',
            advert: {
                schema: 'de.cap/1', ns: 'gpio', module: 'de_rpi_gpio', ver: '1.0',
                resources: { strobe_light: 'output', aux_light: 'output', btn: 'input' },
            },
        },
    } as any,
};

const BINDING = { drone_guard: ['guard1'] };

describe('fn_inputBindState — the picker model', () => {
    it('fills candidates from the bound unit and pre-selects the default', () => {
        const states = fn_inputBindState(OP, BINDING, undefined, [VEHICLE]);
        expect(states).toHaveLength(1);
        const s = states[0];
        expect(s.party).toBe('guard1');
        expect(s.candidates).toEqual(['aux_light', 'strobe_light']);
        expect(s.value).toBe('strobe_light');
        expect(s.bound).toBeTruthy();
        expect(s.invalid).toBeFalsy();
    });

    it('no candidates until a unit is bound; an unbound input is not bound', () => {
        const none = fn_inputBindState(OP, {}, undefined, [VEHICLE]);
        expect(none[0].party).toBeUndefined();
        const noDefault = clone(OP);
        delete noDefault.inputs.strobe.default;
        const s = fn_inputBindState(noDefault, BINDING, undefined, [VEHICLE])[0];
        expect(s.bound).toBeFalsy();
    });

    it('a picked value outside the candidates is invalid', () => {
        const s = fn_inputBindState(OP, BINDING, { strobe: 'nosuch' }, [VEHICLE])[0];
        expect(s.invalid).toBeTruthy();
    });
});

describe('fn_checkInputBindings — the deploy gate', () => {
    it('clean when every input resolves (pick or default)', () => {
        expect(fn_checkInputBindings(OP, BINDING, undefined, [VEHICLE])).toHaveLength(0);
        expect(fn_checkInputBindings(OP, BINDING, { strobe: 'aux_light' }, [VEHICLE])).toHaveLength(0);
    });

    it('an unbound input (no pick, no default) is an error', () => {
        const op = clone(OP);
        delete op.inputs.strobe.default;
        const errs = fn_checkInputBindings(op, BINDING, undefined, [VEHICLE]);
        expect(errs).toHaveLength(1);
        expect(errs[0].path).toBe('inputs.strobe');
        expect(errs[0].message).toContain('unbound');
    });

    it('an off-candidates pick is an error', () => {
        const errs = fn_checkInputBindings(OP, BINDING, { strobe: 'nosuch' }, [VEHICLE]);
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toContain('aux_light');
    });
});

/**
 * MP-0419 (D-0031) — an op whose `do` slot is an output-role ref. The
 * bound unit's advert carries the action `flash` with one param
 * `speed`; the row's `with` adds `bogus` to fail E_INPUT_PARAM.
 */
const OP_ACTION = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'out_guard',
    roles: {
        drone_guard: { count: 1, vehicle: 'copter', requires: ['gpio'] },
    },
    inputs: {
        act: {
            kind: '*.output',
            role: 'drone_guard',
            why: 'output action on the bound unit',
        },
    },
    missions: {
        drone_guard: {
            warn: {
                trigger: 'manual',
                steps: [
                    { id: 'flash', do: '$input.act', with: { speed: 4, bogus: 1 } },
                ],
                end: 'hold',
            },
        },
    },
} as unknown as Operation;

const VEHICLE_ACTION: DeployVehicle = {
    party: 'guard1',
    name: 'guard unit',
    online: true,
    vehicleClass: 'copter',
    isStatic: false,
    armed: true,
    caps: {
        gpio: {
            ch: 'h', module: 'de_rpi_gpio', ver: '1.0',
            advert: {
                schema: 'de.cap/1', ns: 'gpio', module: 'de_rpi_gpio', ver: '1.0',
                resources: { flash: 'output' },
                actions: {
                    flash: { params: { speed: { type: 'int' } } },
                },
            },
        },
    } as any,
};

describe('fn_checkInputBindings — E_INPUT_PARAM (MP-0419 / MP-0474)', () => {
    it('a with param the action does not advertise fails on the ".with" path', () => {
        const errs = fn_checkInputBindings(OP_ACTION, BINDING, { act: 'gpio.flash' }, [VEHICLE_ACTION]);
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toContain('E_INPUT_PARAM');
        expect(errs[0].message).toContain('bogus');
        expect(errs[0].path).toBe('missions.drone_guard.warn.steps[0].with');
    });
});

describe('fn_deployResolveInputs — the chosen value reaches the package', () => {
    it('the picked pin compiles into the package', () => {
        const r = fn_deployResolveInputs(OP, BINDING, { strobe: 'aux_light' }, [VEHICLE]);
        expect(r.ok).toBeTruthy();
        expect(r.op!.inputs).toBeUndefined();
        const warn = r.op!.missions!.drone_guard.warn as any;
        expect(warn.steps[0].with.pin).toBe('aux_light');
        const c = compileOperation(r.op, { role: 'drone_guard', vehicle: 'copter' });
        expect(c.ok).toBeTruthy();
        const steps = (c.package!.missions!.warn as any).steps;
        expect(steps[0].with.pin).toBe('aux_light');
    });

    it('an unbound input refuses resolve (E_INPUT_UNBOUND)', () => {
        const op = clone(OP);
        delete op.inputs.strobe.default;
        const r = fn_deployResolveInputs(op, BINDING, undefined, [VEHICLE]);
        expect(r.ok).toBeFalsy();
        expect(r.errors.map((e) => e.message).join(' ')).toContain('E_INPUT_UNBOUND');
    });
});

describe('fn_sanitizeInputValues — persisted record', () => {
    it('keeps non-empty strings only', () => {
        expect(fn_sanitizeInputValues({ a: 'x', b: 3, c: '', d: 'y' })).toEqual({ a: 'x', d: 'y' });
        expect(fn_sanitizeInputValues(null)).toEqual({});
        expect(fn_sanitizeInputValues('s')).toEqual({});
    });
});

describe('fn_deployInputs — declaration order', () => {
    it('lists the declared inputs', () => {
        expect(fn_deployInputs(OP).map((i) => i.name)).toEqual(['strobe']);
        expect(fn_deployInputs(clone(OP) && { ...clone(OP), inputs: undefined })).toEqual([]);
    });
});
