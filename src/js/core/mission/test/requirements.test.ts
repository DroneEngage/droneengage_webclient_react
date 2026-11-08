/**
 * MP-0330 (MR-A2) — fn_deriveRequirements: the de.requirements/1 sheet.
 *
 * home_guard is the worked example: rover_scout must yield {camera,
 * perceive} and drone_guard {camera, gpio, sound}, each with
 * because-steps pointing at the steps that need them in
 * operation.json. Every scenario fixture under llm_guide/scenarios
 * must derive without throwing.
 */

import {
    fn_deriveRequirements,
    type RequirementsSheet, type ReqCapability,
} from '../requirements/requirements';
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
    toBeNull(): void;
    toContain(needle: unknown): void;
    toBeGreaterThan(n: number): void;
    toHaveLength(n: number): void;
    not: { toContain(needle: unknown): void; toBe(expected: unknown): void; toBeNull(): void };
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');

function fn_scenarioDir(p_name: string): string {
    return PATH.join(__dirname, '..', 'llm_guide', 'scenarios', p_name);
}

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function fn_loadOp(p_name: string): any {
    return JSON.parse(FS.readFileSync(
        PATH.join(fn_scenarioDir(p_name), 'operation.json'), 'utf8'));
}

const SCENARIOS = ['home_guard', 'search_rescue', 'parcel_run', 'site_patrol'];

function fn_capOf(sheet: RequirementsSheet, role: string, ns: string): ReqCapability | undefined {
    return sheet.roles[role]?.capabilities.find((c) => c.ns === ns);
}

function fn_capNs(sheet: RequirementsSheet, role: string): string[] {
    return (sheet.roles[role]?.capabilities ?? []).map((c) => c.ns).sort();
}

describe('fn_deriveRequirements — home_guard', () => {
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    const OP: any = fn_loadOp('home_guard');
    const sheet = fn_deriveRequirements(OP as Operation);

    it('produces the de.requirements/1 envelope', () => {
        expect(sheet.fileType).toBe('de_requirements');
        expect(sheet.schema).toBe('de.requirements/1');
        expect(sheet.op).toBe('home_guard');
        expect(sheet.op_schema).toBe('de.operation/2');
    });

    it('rover_scout needs {camera, perceive}', () => {
        expect(fn_capNs(sheet, 'rover_scout')).toEqual(['camera', 'perceive']);
        const role = sheet.roles['rover_scout'];
        expect(role.vehicle).toBe('rover');
        expect(role.count).toEqual({ min: 1, max: 1 });
        expect(role.start).toBe('air');
    });

    it('drone_guard needs {camera, gpio, sound} + the launch envelope', () => {
        expect(fn_capNs(sheet, 'drone_guard')).toEqual(['camera', 'gpio', 'sound']);
        const role = sheet.roles['drone_guard'];
        expect(role.vehicle).toBe('copter');
        expect(role.start).toBe('ground');
        expect(role.auto_launch).toBe(true);
        expect(role.launch?.max_alt_m).toBe(60);
        expect(role.limits.min_bat).toBe(60);
        expect(role.limits.max_alt_m).toBe(60);
    });

    it('because-steps match operation.json', () => {
        const perceive = fn_capOf(sheet, 'rover_scout', 'perceive');
        expect(perceive?.declared).toBe(true);
        expect(perceive?.detail.actions).toEqual(['perceive.configure']);
        expect(perceive?.detail.classes).toEqual(['person']);
        expect(perceive?.because.some(
            (b) => b.mission === 'watch' && b.step === 'det')).toBe(true);

        const gpio = fn_capOf(sheet, 'drone_guard', 'gpio');
        expect(gpio?.declared).toBe(true);
        expect(gpio?.detail.actions).toEqual(['gpio.write']);
        expect(gpio?.detail.resources).toEqual(['strobe_light']);
        expect(gpio?.because.some(
            (b) => b.mission === 'warn' && b.step === 'flash')).toBe(true);
        expect(gpio?.because.some(
            (b) => b.mission === 'warn' && b.step === undefined)).toBe(true);   // on_exit

        const sound = fn_capOf(sheet, 'drone_guard', 'sound');
        expect(sound?.because.some(
            (b) => b.mission === 'warn' && b.step === 'say')).toBe(true);

        // camera is declared-but-unused on both roles (REQ-002 feeds)
        for (const role of ['rover_scout', 'drone_guard']) {
            const cam = fn_capOf(sheet, role, 'camera');
            expect(cam?.declared).toBe(true);
            expect(cam?.detail.actions).toBeUndefined();
            expect(cam?.because).toEqual([{ what: 'declared in role.requires' }]);
        }
    });

    it('op-emitted / sys / target events produce no capabilities', () => {
        // guard.on_patrol + alert.intruder are emit-step products;
        // detect.detected carries target (world model); sys.* is system
        for (const role of Object.values(sheet.roles)) {
            for (const cap of role.capabilities) {
                expect(['guard', 'alert', 'detect', 'sys']).not.toContain(cap.ns);
            }
        }
    });

    it('lists the places to draw — names/kinds/hints, never coordinates', () => {
        expect(Object.keys(sheet.places).sort()).toEqual(
            ['home_pad', 'patrol_route', 'yard', 'yard_gate']);
        expect(sheet.places['yard'].type).toBe('polygon');
        expect(sheet.places['home_pad'].hint).toBe('pad');
        expect(sheet.places['yard'].because.some((b) => b.what === 'op.area')).toBe(true);
        expect(sheet.places['yard'].because.some(
            (b) => b.what === 'fence yard_bounds')).toBe(true);
        expect(sheet.places['patrol_route'].because.some(
            (b) => b.mission === 'patrol' && b.step === 'lap')).toBe(true);
        expect(sheet.places['home_pad'].because.some(
            (b) => b.mission === 'return_home' && b.step === 'land_pad')).toBe(true);
        // no coordinate leaks anywhere in the sheet
        expect(JSON.stringify(sheet.places)).not.toContain('lat');
    });

    it('lists the operator duties', () => {
        const kinds = sheet.operator_duties.map((d) => d.kind);
        expect(kinds).toContain('approve_activation');   // follow_intruder
        expect(kinds).toContain('approve_launch');       // drone_guard auto_launch
        expect(kinds).toContain('start_mission');        // return_home manual
        expect(kinds).toContain('fire_event');           // alert.all_clear unproduced
        expect(sheet.operator_duties.filter(
            (d) => d.kind === 'ack_assumption')).toHaveLength(3);
        const fire = sheet.operator_duties.find((d) => d.kind === 'fire_event');
        expect(fire?.event).toBe('alert.all_clear');
    });

    it('limits are null while places are unbound (honest, not guessed)', () => {
        // home_guard has '@name' refs with no geometry — the estimate
        // cannot compile, so endurance/range report null
        expect(sheet.roles['drone_guard'].limits.endurance_s).toBeNull();
        expect(sheet.roles['drone_guard'].limits.range_m).toBeNull();
    });

    it('reserves inputs (empty until MR-B)', () => {
        expect(sheet.inputs).toEqual([]);
    });

    it('mirrors declared op.inputs into sheet.inputs (MP-0335/DE-0015)', () => {
        // the input-version home_guard: '$input.strobe' where the pin sat
        const c_op = JSON.parse(JSON.stringify(OP));
        c_op.missions.drone_guard.warn.steps[0].with.pin = '$input.strobe';
        c_op.missions.drone_guard.warn.on_exit[0].with.pin = '$input.strobe';
        c_op.inputs = {
            strobe: {
                kind: 'gpio.output', role: 'drone_guard',
                why: 'warn.flash — strobe pin on the bound unit',
                default: 'strobe_light',
            },
        };
        const c_sheet = fn_deriveRequirements(c_op as Operation);
        expect(c_sheet.inputs).toEqual([
            { name: 'strobe', kind: 'gpio.output', role: 'drone_guard',
                why: 'warn.flash — strobe pin on the bound unit' },
        ]);
    });
});

describe('fn_deriveRequirements — every scenario derives', () => {
    for (const name of SCENARIOS) {
        it(`${name} derives without throwing`, () => {
            const op = fn_loadOp(name);
            const sheet = fn_deriveRequirements(op as Operation);
            expect(sheet.schema).toBe('de.requirements/1');
            expect(sheet.op).toBe(op.op);
            // every role of the op appears in the sheet
            for (const roleName of Object.keys(op.roles ?? {})) {
                expect(sheet.roles[roleName]).toBeTruthy();
            }
        });
    }
});

describe('fn_deriveRequirements — used-but-undeclared is the union', () => {
    it('a used namespace not in requires still appears (declared:false)', () => {
        const op = {
            fileType: 'de_operation', schema: 'de.operation/2', op: 'mini',
            roles: { eye: { count: 1, requires: [] } },
            missions: {
                eye: {
                    snap: {
                        trigger: 'op.start',
                        steps: [{ id: 's', do: 'camera.capture', with: {} }],
                        end: 'hold',
                    },
                },
            },
        };
        const sheet = fn_deriveRequirements(op as unknown as Operation);
        const cam = fn_capOf(sheet, 'eye', 'camera');
        expect(cam?.declared).toBe(false);
        expect(cam?.detail.actions).toEqual(['camera.capture']);
        expect(cam?.because.some((b) => b.mission === 'snap' && b.step === 's')).toBe(true);
    });

    it('a waited-on gpio.<pin>.<verb> name derives the gpio resource', () => {
        const op = {
            fileType: 'de_operation', schema: 'de.operation/2', op: 'mini2',
            events: { 'gpio.btn.went_on': {} },
            roles: { eye: { count: 1 } },
            missions: {
                eye: {
                    wait: {
                        trigger: 'op.start',
                        steps: [{
                            id: 'g', gate: { event: 'gpio.btn.went_on' },
                            timeout: 30, on_timeout: 'end',
                        }],
                        end: 'hold',
                    },
                },
            },
        };
        const sheet = fn_deriveRequirements(op as unknown as Operation);
        const gpio = fn_capOf(sheet, 'eye', 'gpio');
        expect(gpio?.detail.events).toEqual(['gpio.btn.went_on']);
        expect(gpio?.detail.resources).toEqual(['btn']);
    });

    it('an unproduced declared event waited on is a fire_event duty', () => {
        const op = {
            fileType: 'de_operation', schema: 'de.operation/2', op: 'mini3',
            events: { 'allies.ready': {} },
            roles: { eye: { count: 1 } },
            missions: {
                eye: {
                    wait: {
                        trigger: 'op.start',
                        steps: [{
                            id: 'g', gate: { event: 'allies.ready' },
                            timeout: 30, on_timeout: 'end',
                        }],
                        end: 'hold',
                    },
                },
            },
        };
        const sheet = fn_deriveRequirements(op as unknown as Operation);
        expect(fn_capNs(sheet, 'eye')).toEqual([]);
        const fire = sheet.operator_duties.find((d) => d.kind === 'fire_event');
        expect(fire?.event).toBe('allies.ready');
        expect(fire?.role).toBe('eye');
    });
});
