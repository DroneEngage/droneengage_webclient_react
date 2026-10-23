/**
 * TASK-P5-03 — verify/safety.ts, verify/capability.ts and
 * verify/sensor.ts unit tests, plus the task's acceptance cases:
 * the SAR reference op reports no errors (only expected warnings) and
 * the compiled Phase-1/SU goldens verify clean at package level.
 */

import {
    fn_verifyOperation, fn_verifyPackage, fn_registeredRules,
} from '../verify/index';
import { fn_registryFromUnitCaps } from '../capRegistry';
import { fn_packageHash } from '../packageHash';
import type { UnitCapabilities } from '../capTypes';
import type { Operation, Package } from '../types';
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

const RULE = (f: Finding[], id: string): Finding[] => f.filter((x) => x.rule === id);
const ERRS = (f: Finding[]): Finding[] => f.filter((x) => x.sev === 'error');

function fn_loadGolden(p_name: string): Package {
    return JSON.parse(FS.readFileSync(
        PATH.join(__dirname, '__golden__', p_name), 'utf8')) as Package;
}

/* ------------------------------------------------------------------ *
 *  Builders                                                           *
 * ------------------------------------------------------------------ */

/** a minimal validating copter op; p_over merges top-level keys. */
function fn_op(p_over: Record<string, unknown>): Operation {
    const op: Record<string, unknown> = {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'p503_test',
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: {
            solo: {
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

/** a minimal compilable package; p_over merges top-level keys. */
function fn_pkg(p_over: Record<string, unknown>): Package {
    const pkg: Record<string, unknown> = {
        schema: 'de.package/2',
        op: 'p503_pkg', op_hash: 'sha256:x', role: 'solo',
        vehicle: { type: 'copter' }, requires: [],
        fc_items: [
            { c: 22, ft: 3, mv: [0, 0, 0, 0, 0, 0, 30] },
            { c: 20, ft: 2, mv: [0, 0, 0, 0, 0, 0, 0] },
            { c: 16, ft: 3, mv: [0, 5, 0, 0, 30, 31, 50] },
            { c: 17, ft: 3, mv: [0, 0, 0, 0, 0, 0, 50] },
        ],
        missions: {
            main: {
                trigger: { type: 'op.start' }, priority: 0,
                segment: { start: 1, end: 4 },
                end_state: 'hold',
                end_backstop: { timeout: 300, then: 'rtl' },
            },
        },
        manifest: [
            { seq: 1, mission: 'main', step: 't', kind: 'nav.takeoff' },
            { seq: 2, mission: 'main', step: 'r', kind: 'nav.rtl' },
            { seq: 3, mission: 'main', step: 'w', kind: 'nav.wp' },
            { seq: 4, mission: 'main', step: 'end', kind: 'end.guard' },
        ],
        events: {}, handlers: {},
    };
    for (const [k, v] of Object.entries(p_over)) pkg[k] = v;
    return pkg as unknown as Package;
}

/** re-hash a mutated package so only the probed rule fires. */
function fn_rehash(p_pkg: Package): Package {
    const p = JSON.parse(JSON.stringify(p_pkg)) as Package & { hash?: string };
    p.hash = fn_packageHash(p);
    return p;
}

/**
 * Two bound units (the task's fixture set):
 *   u_cam   — camera + payload (owned by de_mavlink, the fc_gripper)
 *   u_nosdr — camera only (no sdr, no payload)
 */
function fn_unitCaps(p_caps: Record<string, unknown>): UnitCapabilities {
    const caps: Record<string, unknown> = {};
    for (const [ns, advert] of Object.entries(p_caps)) {
        caps[ns] = {
            ch: 'h', module: (advert as { module: string }).module, ver: '1.0',
            advert: { schema: 'de.cap/1', ns, ...(advert as object) },
        };
    }
    return { caps: caps as UnitCapabilities['caps'], state: {}, t: 0 };
}

const U_CAM = fn_registryFromUnitCaps(fn_unitCaps({
    camera: { module: 'de_camera', actions: { capture: { params: { count: { type: 'int', optional: true } } } }, events: { captured: {} } },
    sdr: { module: 'de_sdr', actions: { scan: {}, stop: {} }, events: { signal: {} } },
    payload: { module: 'de_mavlink', actions: { release: {} } },
}));
const U_NOSDR = fn_registryFromUnitCaps(fn_unitCaps({
    camera: { module: 'de_camera', actions: { capture: {} } },
}));

/**
 * PF-02 — the REAL gpio advert shape (gpioBuildAdvert): per-pin actions
 * and per-pin state keys, NO `events` map, plus `resources` (key ->
 * class) and `event_patterns` (`*.<verb>` facts + commands) describing
 * the dynamic gpio.<pin>.<verb> surface.
 */
const U_GPIO = fn_registryFromUnitCaps(fn_unitCaps({
    gpio: {
        module: 'de_rpi_gpio',
        actions: {
            write: { params: { pin: { type: ['string', 'int'] }, value: { type: 'int', min: 0 } } },
            read: { params: { pin: { type: ['string', 'int'] } } },
            // TASK-PF-01: per-pin actions scope their claim to the pin;
            // 'torch' exercises alias resolution onto the led key
            led: { params: { on: { type: 'bool' } }, claim: 'action', deprecated_alias: 'torch' },
            flash: { params: { on: { type: 'bool' } }, claim: 'action' },
            servo: { params: { v: { type: 'number', min: 0, max: 1 } }, claim: 'action' },
            door: { params: { on: { type: 'bool' } }, claim: 'action' },
            winch: { params: { v: { type: 'number' } }, claim: 'action' },
        },
        state: { led: {}, flash: {}, btn: {}, btn_low: {}, servo: {} },
        resources: { led: 'out', flash: 'out', btn: 'in', btn_low: 'in', servo: 'pwm' },
        event_patterns: {
            '*.went_on': {
                kind: 'fact',
                payload: { v: { type: 'int' }, src: { type: 'string' } },
            },
            '*.went_off': {
                kind: 'fact',
                payload: { v: { type: 'int' }, src: { type: 'string' } },
            },
            '*.changed': {
                kind: 'fact', res: ['pwm'],
                payload: { v: { type: 'int' }, src: { type: 'string' } },
            },
            '*.on': { kind: 'command', res: ['out', 'pwm'] },
            '*.off': { kind: 'command', res: ['out', 'pwm'] },
            '*.toggle': { kind: 'command', res: ['out'] },
            '*.pulse': {
                kind: 'command', res: ['out'],
                payload: { ms: { type: 'int', optional: true, min: 1, max: 4000 } },
            },
            '*.set': {
                kind: 'command', res: ['pwm'],
                payload: { v: { type: 'number', min: 0, max: 1 } },
            },
        },
    },
}));

/* ------------------------------------------------------------------ *
 *  Package-level SAF rules (defence in depth)                          *
 * ------------------------------------------------------------------ */

describe('TASK-P5-03 package safety rules', () => {

    test('SAF-001: a hold row without on_timeout errors; so does a sensor step timeout <= 0', () => {
        const base = fn_loadGolden('gate_copter_hold.pkg.json');
        const bad = JSON.parse(JSON.stringify(base)) as Package;
        (bad.manifest as Array<Record<string, unknown>>)[2].timeout = 0;
        delete (bad.manifest as Array<Record<string, unknown>>)[2].on_timeout;
        const f = RULE(fn_verifyPackage(bad), 'SAF-001');
        expect(ERRS(f)).toHaveLength(2);
        // a sensor do step with timeout 0
        const mast = fn_loadGolden('sensor_sdr_mast.pkg.json');
        const bad2 = JSON.parse(JSON.stringify(mast)) as Package;
        (bad2.missions.watch_rf as { steps: { timeout: number }[] }).steps[0].timeout = 0;
        expect(ERRS(RULE(fn_verifyPackage(bad2), 'SAF-001')).length).toBeGreaterThan(0);
        // the unmutated goldens stay clean
        expect(RULE(fn_verifyPackage(base), 'SAF-001')).toHaveLength(0);
    });

    test('SAF-002: a reordered end row errors', () => {
        const base = fn_loadGolden('minimal.pkg.json');
        const bad = JSON.parse(JSON.stringify(base)) as Package;
        (bad.manifest as Array<{ kind: string }>)[4].kind = 'gate.contingency';
        expect(ERRS(RULE(fn_verifyPackage(bad), 'SAF-002')).length).toBeGreaterThan(0);
        expect(RULE(fn_verifyPackage(base), 'SAF-002')).toHaveLength(0);
    });

    test('SAF-003: a resume target that lands on a *.hold row errors', () => {
        const base = fn_loadGolden('gate_copter_hold.pkg.json');
        const bad = JSON.parse(JSON.stringify(base)) as Package;
        (bad.manifest as Array<Record<string, unknown>>)[2].release = 3;   // its own gate.hold
        expect(ERRS(RULE(fn_verifyPackage(bad), 'SAF-003')).length).toBeGreaterThan(0);
        // a target on the end.hold park is legal (branch 'standby')
        const parked = JSON.parse(JSON.stringify(base)) as Package;
        (parked.manifest as Array<Record<string, unknown>>)[2].release = 6;
        const ok = fn_rehash(parked);
        expect(RULE(fn_verifyPackage(ok), 'SAF-003')).toHaveLength(0);
    });

    test('SAF-003: back-to-back gates may release onto the next hold; any other hold target errors', () => {
        // gate.hold seq 3 releases to seq 5 — the next gate's hold, past its own contingency
        const base = fn_loadGolden('op_time_on_target.pkg.json');
        expect(RULE(fn_verifyPackage(base), 'SAF-003')).toHaveLength(0);
        // releasing backwards onto the earlier gate's hold is never the forward step
        const back = JSON.parse(JSON.stringify(base)) as Package;
        (back.manifest as Array<Record<string, unknown>>)[4].release = 3;
        expect(ERRS(RULE(fn_verifyPackage(fn_rehash(back)), 'SAF-003')).length).toBeGreaterThan(0);
    });

    test('SAF-004: a tampered hash and a wrong schema tag both error', () => {
        const base = fn_loadGolden('minimal.pkg.json');
        const badHash = JSON.parse(JSON.stringify(base)) as Package & { hash: string };
        badHash.hash = 'sha256:0'.padEnd(7 + 64, '0');
        expect(ERRS(RULE(fn_verifyPackage(badHash), 'SAF-004')).length).toBeGreaterThan(0);
        const badSchema = fn_rehash(JSON.parse(JSON.stringify(base)) as Package);
        badSchema.schema = 'de.package/2.1' as Package['schema'];
        const f = RULE(fn_verifyPackage(badSchema), 'SAF-004');
        expect(ERRS(f).some((x) => x.msg.includes('schema'))).toBe(true);
        // the golden itself verifies clean
        expect(RULE(fn_verifyPackage(base), 'SAF-004')).toHaveLength(0);
    });

    test('SAF-005: a static package carrying FC content errors', () => {
        const base = fn_loadGolden('sensor_sdr_mast.pkg.json');
        expect(base.vehicle.type).toBe('static');
        const bad = JSON.parse(JSON.stringify(base)) as Package;
        bad.fc_items = [{ c: 22, ft: 3, mv: [0, 0, 0, 0, 0, 0, 30] }];
        expect(ERRS(RULE(fn_verifyPackage(bad), 'SAF-005')).length).toBeGreaterThan(0);
        expect(RULE(fn_verifyPackage(base), 'SAF-005')).toHaveLength(0);
    });

    test('SAF-021: payload.* inside a compiled sensor mission errors', () => {
        const base = fn_loadGolden('sensor_sdr_mast.pkg.json');
        const bad = JSON.parse(JSON.stringify(base)) as Package;
        (bad.missions.watch_rf as { steps: { do: string }[] }).steps[0].do = 'payload.release';
        expect(ERRS(RULE(fn_verifyPackage(bad), 'SAF-021')).length).toBeGreaterThan(0);
        expect(RULE(fn_verifyPackage(base), 'SAF-021')).toHaveLength(0);
    });
});

/* ------------------------------------------------------------------ *
 *  Operation-level SAF rules                                           *
 * ------------------------------------------------------------------ */

describe('TASK-P5-03 operation safety rules', () => {

    const WITH_PAYLOAD_AUTO = {
        missions: {
            solo: {
                main: {
                    trigger: 'op.start', end: 'rtl',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50],
                          actions: [{ on: 'reached', do: 'payload.release', approval: 'auto' }] },
                        { id: 'r', nav: 'rtl' },
                    ],
                },
            },
        },
    };

    test('SAF-020: an auto-approved physical action errors; allow_auto_physical downgrades it', () => {
        const errs = ERRS(RULE(fn_verifyOperation(fn_op(WITH_PAYLOAD_AUTO)), 'SAF-020'));
        expect(errs).toHaveLength(1);
        // the opt-out flag downgrades to warnings and warns about itself
        const allowed = RULE(fn_verifyOperation(
            fn_op({ ...WITH_PAYLOAD_AUTO, params: { allow_auto_physical: true } })), 'SAF-020');
        expect(ERRS(allowed)).toHaveLength(0);
        expect(allowed.every((f) => f.sev === 'warning')).toBe(true);
        expect(allowed.some((f) => f.path === 'params.allow_auto_physical')).toBe(true);
    });

    test('SAF-020: a physical action with no approval is gated as operator on the vehicle and errors', () => {
        const omitted = JSON.parse(JSON.stringify(WITH_PAYLOAD_AUTO));
        delete omitted.missions.solo.main.steps[1].actions[0].approval;
        const errs = ERRS(RULE(fn_verifyOperation(fn_op(omitted)), 'SAF-020'));
        expect(errs).toHaveLength(1);
        expect(errs[0].path).toBe('missions.solo.main.steps[1].actions[0]');
        // an approval-gated release on a hold anchor stays clean
        const gated = JSON.parse(JSON.stringify(omitted));
        gated.missions.solo.main.steps[1] = { id: 'w', nav: 'loiter', pos: [30.1, 31.1, 50], time: 30,
            actions: [{ on: 'reached', do: 'payload.release', approval: 'operator' }] };
        expect(RULE(fn_verifyOperation(fn_op(gated)), 'SAF-020')).toHaveLength(0);
    });

    test('SAF-020: a ground-start role template activated with approval auto errors', () => {
        const op = fn_op({
            roles: { ambulance: { count: 1, vehicle: 'copter', start: 'ground' } },
            missions: {
                ambulance: {
                    fly_out: {
                        trigger: 'manual', end: 'rtl', approval: 'auto',
                        gen: { type: 'transit', params: { to: [30.1, 31.1], alt: 50 } },
                    },
                },
            },
        });
        expect(ERRS(RULE(fn_verifyOperation(op), 'SAF-020')).length).toBeGreaterThan(0);
    });

    test('SAF-022: a flying role reports each missing handler; geofence is info without fences', () => {
        const f = RULE(fn_verifyOperation(fn_op({})), 'SAF-022');
        expect(f).toHaveLength(3);
        expect(f.filter((x) => x.sev === 'warning')).toHaveLength(2);
        const geo = f.find((x) => x.path === 'handlers.geofence');
        expect(geo?.sev).toBe('info');
        // with a declared fence the geofence finding is a warning
        const fenced = fn_op({
            fences: [{
                id: 'box', shape: 'polygon', keep: 'inside', hard: true,
                points: [[30, 31], [30, 31.05], [30.05, 31.05], [30.05, 31]],
            }],
        });
        const f2 = RULE(fn_verifyOperation(fenced), 'SAF-022')
            .find((x) => x.path === 'handlers.geofence');
        expect(f2?.sev).toBe('warning');
    });

    test('SAF-022: a static-only role library reports nothing', () => {
        const op = fn_op({
            roles: { mast: { count: 1, vehicle: 'static' } },
            missions: {
                mast: {
                    listen: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'd', do: 'sdr.scan', timeout: 10 }],
                    },
                },
            },
        });
        expect(RULE(fn_verifyOperation(op), 'SAF-022')).toHaveLength(0);
    });

    test('SAF-024: a plane backstop that lands anywhere or holds > 600 s warns; a copter is fine', () => {
        const op = fn_op({
            roles: { w: { count: 1, vehicle: 'plane' } },
            missions: {
                w: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        end_backstop: { timeout: 700, then: 'land' },
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 60 },
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 80] },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        expect(RULE(fn_verifyOperation(op), 'SAF-024')).toHaveLength(2);
        const copter = fn_op({
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        end_backstop: { timeout: 700, then: 'land' },
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        expect(RULE(fn_verifyOperation(copter), 'SAF-024')).toHaveLength(0);
    });

    test('SAF-025: a guided step without limits warns once', () => {
        const op = fn_op({
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'g', nav: 'guided', pos: [30.1, 31.1, 50] },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const f = RULE(fn_verifyOperation(op), 'SAF-025');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('warning');
    });
});

/* ------------------------------------------------------------------ *
 *  CAP rules                                                           *
 * ------------------------------------------------------------------ */

describe('TASK-P5-03 capability rules', () => {

    const OP_SDR = {
        roles: { eye: { count: 1, vehicle: 'copter', requires: ['sdr'] } },
        missions: {
            eye: {
                main: {
                    trigger: 'op.start', end: 'rtl',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50],
                          actions: [{ on: 'reached', do: 'sdr.scan' }] },
                        { id: 'r', nav: 'rtl' },
                    ],
                },
            },
        },
    };

    test('CAP-001: a missing requires/action is per bound unit; an unbound role gets the stub info', () => {
        const ctx = {
            binding: { eye: ['u_cam', 'u_nosdr'] },
            registries: { u_cam: U_CAM, u_nosdr: U_NOSDR },
        };
        const f = RULE(fn_verifyOperation(fn_op(OP_SDR), ctx), 'CAP-001');
        const errs = ERRS(f);
        // u_cam serves sdr; u_nosdr fails requires + action
        expect(errs.every((x) => x.msg.includes('u_nosdr'))).toBe(true);
        expect(errs.length).toBeGreaterThan(0);
        // unbound -> one info, no error
        const unbound = RULE(fn_verifyOperation(fn_op(OP_SDR), {
            binding: { eye: [] }, registries: {},
        }), 'CAP-001');
        expect(ERRS(unbound)).toHaveLength(0);
        expect(unbound.some((x) => x.sev === 'info' && x.msg.includes('stub'))).toBe(true);
    });

    test('CAP-001 runs without any binding (the editor) — the stub check, never "not checked"', () => {
        const f = RULE(fn_verifyOperation(fn_op(OP_SDR)), 'CAP-001');
        expect(f.some((x) => x.data?.skipped === true)).toBe(false);
        expect(f.some((x) => x.sev === 'info' && x.msg.includes('stub'))).toBe(true);
    });

    test('CAP-001: a bound unit that never reported capabilities is a warning, not a silent pass', () => {
        // no unit reported -> ctx carries no registries at all (the deploy ctx)
        const none = RULE(fn_verifyOperation(fn_op(OP_SDR), { binding: { eye: ['u_x'] } }), 'CAP-001');
        expect(none).toHaveLength(1);
        expect(none[0].sev).toBe('warning');
        expect(none[0].msg).toContain('u_x');
        // one reported, one did not
        const mixed = RULE(fn_verifyOperation(fn_op(OP_SDR), {
            binding: { eye: ['u_cam', 'u_x'] }, registries: { u_cam: U_CAM },
        }), 'CAP-001');
        expect(mixed.filter((x) => x.sev === 'warning')).toHaveLength(1);
        expect(ERRS(mixed)).toHaveLength(0);
    });

    test('CAP-001: a module event the unit does not advertise errors', () => {
        const op = fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['camera'] } },
            events: { 'sdr.signal': {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50],
                              actions: [{ on: 'reached', do: 'camera.capture' }] },
                            { id: 'g', gate: { event: 'sdr.signal' }, timeout: 60, on_timeout: 'rtl' },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const ctx = {
            binding: { eye: ['u_cam'] },
            registries: { u_cam: U_CAM },
        };
        // u_cam advertises sdr.signal -> no CAP-001 error
        expect(ERRS(RULE(fn_verifyOperation(op, ctx), 'CAP-001'))).toHaveLength(0);
        const ctx2 = {
            binding: { eye: ['u_nosdr'] },
            registries: { u_nosdr: U_NOSDR },
        };
        const f = ERRS(RULE(fn_verifyOperation(op, ctx2), 'CAP-001'));
        expect(f.some((x) => x.msg.includes('sdr.signal'))).toBe(true);
    });

    test('CAP-001/PF-03: a gpio.<pin>.<verb> wait on a real advert is not an error', () => {
        // the module cannot advertise the dynamic names (advert event
        // keys are dot-less) — the pin is a resource, CAP-006 owns the key
        const op = fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            events: { 'gpio.led.went_on': {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'g', gate: { event: 'gpio.led.went_on' }, timeout: 60, on_timeout: 'rtl' },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u_gpio'] }, registries: { u_gpio: U_GPIO } };
        expect(ERRS(RULE(fn_verifyOperation(op, ctx), 'CAP-001'))).toHaveLength(0);
    });

    test('CAP-001/PF-03: an event another mission of the op emits is not a module event', () => {
        const op = fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['camera'] } },
            events: { 'person.candidate': {} },
            missions: {
                eye: {
                    spot: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'e', emit: 'person.candidate' }],
                    },
                    react: {
                        trigger: 'person.candidate', end: 'hold',
                        steps: [{ id: 'd', do: 'camera.capture', timeout: 10 }],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u_cam'] }, registries: { u_cam: U_CAM } };
        expect(ERRS(RULE(fn_verifyOperation(op, ctx), 'CAP-001'))).toHaveLength(0);
    });

    test('CAP-006: a misspelled pin key warns once per unit, with a suggestion', () => {
        const op = fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            events: { 'gpio.ledd.went_on': {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'g', gate: { event: 'gpio.ledd.went_on' }, timeout: 60, on_timeout: 'rtl' },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const f = RULE(fn_verifyOperation(op, {
            binding: { eye: ['u_gpio'] }, registries: { u_gpio: U_GPIO },
        }), 'CAP-006');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('warning');
        expect(f[0].data?.key).toBe('ledd');
        expect(f[0].msg).toContain("did you mean 'led'");
        // a warning never blocks the deploy gate (the ack flow owns it)
        expect(ERRS(f)).toHaveLength(0);
    });

    test('CAP-006: an emitted gpio.<pin>.<verb> command checks the pin key too', () => {
        const mk = (pin: string): Operation => fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            events: { [`gpio.${pin}.on`]: {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'e', emit: `gpio.${pin}.on` }],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u_gpio'] }, registries: { u_gpio: U_GPIO } };
        // a known pin is silent
        expect(RULE(fn_verifyOperation(mk('led'), ctx), 'CAP-006')).toHaveLength(0);
        // an unknown pin warns
        const f = RULE(fn_verifyOperation(mk('nope'), ctx), 'CAP-006');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('warning');
        expect(f[0].data?.key).toBe('nope');
    });

    test('CAP-006: no check without an advert for the namespace', () => {
        // u_cam has no gpio at all — CAP-001's requires leg owns that
        const op = fn_op({
            roles: { eye: { count: 1, vehicle: 'copter' } },
            events: { 'gpio.led.went_on': {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 'g', gate: { event: 'gpio.led.went_on' }, timeout: 5, on_timeout: 'continue' },
                        ],
                    },
                },
            },
        });
        const f = RULE(fn_verifyOperation(op, {
            binding: { eye: ['u_cam'] }, registries: { u_cam: U_CAM },
        }), 'CAP-006');
        expect(f).toHaveLength(0);
    });

    test('CAP-006: an advert resources map wins over the gpio fallback', () => {
        const uRes = fn_registryFromUnitCaps(fn_unitCaps({
            gpio: {
                module: 'de_rpi_gpio',
                resources: { bay0: 'out' },
                actions: { write: {}, read: {}, led: {} },
                state: { led: {} },
            },
        }));
        const mk = (name: string): Operation => fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            events: { [name]: {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 'g', gate: { event: name }, timeout: 5, on_timeout: 'continue' },
                        ],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u1'] }, registries: { u1: uRes } };
        // declared resources win: bay0 is a resource even though the
        // fallback sets (state/actions) do not list it
        expect(RULE(fn_verifyOperation(mk('gpio.bay0.went_on'), ctx), 'CAP-006'))
            .toHaveLength(0);
        // ...and 'led' is NOT a resource when `resources` is present
        const f = RULE(fn_verifyOperation(mk('gpio.led.went_on'), ctx), 'CAP-006');
        expect(f).toHaveLength(1);
        expect(f[0].data?.key).toBe('led');
    });

    test('CAP-006: a non-gpio namespace without resources is not checked', () => {
        const op = fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['sdr'] } },
            events: { 'sdr.foo.bar': {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 'g', gate: { event: 'sdr.foo.bar' }, timeout: 5, on_timeout: 'continue' },
                        ],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u_cam'] }, registries: { u_cam: U_CAM } };
        expect(RULE(fn_verifyOperation(op, ctx), 'CAP-006')).toHaveLength(0);
        // ...and CAP-001 stays silent too (the pattern leg owns it)
        expect(ERRS(RULE(fn_verifyOperation(op, ctx), 'CAP-001'))).toHaveLength(0);
    });

    test('CAP-001/PF-02: a fact pattern resolves the name; an unknown verb still errors', () => {
        const mk = (name: string): Operation => fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            events: { [name]: {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'g', gate: { event: name }, timeout: 60, on_timeout: 'rtl' },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u_gpio'] }, registries: { u_gpio: U_GPIO } };
        // gpio.led.went_on resolves through the *.went_on fact pattern
        expect(ERRS(RULE(fn_verifyOperation(mk('gpio.led.went_on'), ctx), 'CAP-001'))).toHaveLength(0);
        // *.changed is pwm-only — btn (class 'in') never emits it
        const cf = ERRS(RULE(fn_verifyOperation(mk('gpio.btn.changed'), ctx), 'CAP-001'));
        expect(cf).toHaveLength(1);
        // gpio.led.went_onn matches no pattern — the unknown-verb error
        const f = ERRS(RULE(fn_verifyOperation(mk('gpio.led.went_onn'), ctx), 'CAP-001'));
        expect(f).toHaveLength(1);
        expect(f[0].msg).toContain('went_onn');
    });

    test('CAP-006/PF-02: an emitted command on the wrong resource class warns', () => {
        const mk = (pin: string): Operation => fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            events: { [`gpio.${pin}.on`]: {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'e', emit: `gpio.${pin}.on` }],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u_gpio'] }, registries: { u_gpio: U_GPIO } };
        // 'out' pin: *.on allows it — silent
        expect(RULE(fn_verifyOperation(mk('led'), ctx), 'CAP-006')).toHaveLength(0);
        // 'in' pin: the class leg warns
        const f = RULE(fn_verifyOperation(mk('btn'), ctx), 'CAP-006');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('warning');
        expect(f[0].msg).toContain("class 'in'");
        // and it is never an error (the deploy gate is an ack, not a block)
        expect(ERRS(f)).toHaveLength(0);
    });

    test('CAP-007/PF-02: a wait on a command-shaped name warns; a fact wait is silent', () => {
        const mk = (name: string): Operation => fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            events: { [name]: {} },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'g', gate: { event: name }, timeout: 60, on_timeout: 'rtl' },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u_gpio'] }, registries: { u_gpio: U_GPIO } };
        const f = RULE(fn_verifyOperation(mk('gpio.led.on'), ctx), 'CAP-007');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('warning');
        expect(f[0].msg).toContain('command');
        // the fact twin exists -> the suggestion names it
        expect(f[0].msg).toContain('gpio.led.went_on');
        // a waited-on fact pattern stays silent on every rule
        expect(RULE(fn_verifyOperation(mk('gpio.led.went_on'), ctx), 'CAP-007')).toHaveLength(0);
        // CAP-001 does not double-report the command-shaped name
        expect(ERRS(RULE(fn_verifyOperation(mk('gpio.led.on'), ctx), 'CAP-001'))).toHaveLength(0);
    });

    test('CAP-002: params that violate the unit advert error', () => {
        const op = fn_op({
            roles: { eye: { count: 1, vehicle: 'copter', requires: ['camera'] } },
            missions: {
                eye: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50],
                              actions: [{ on: 'reached', do: 'camera.capture', with: { count: 'two' } }] },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        const ctx = { binding: { eye: ['u_cam'] }, registries: { u_cam: U_CAM } };
        expect(ERRS(RULE(fn_verifyOperation(op, ctx), 'CAP-002')).length).toBeGreaterThan(0);
    });

    test('CAP-003: payload.* with no owner errors; an owner is named as info', () => {
        const op = fn_op({
            roles: { drop: { count: 1, vehicle: 'copter' } },
            missions: {
                drop: {
                    main: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'w', nav: 'loiter', pos: [30.1, 31.1, 50], time: 60,
                              actions: [{ on: 'reached', do: 'payload.release', approval: 'operator' }] },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
            },
        });
        // u_cam owns payload via de_mavlink -> info naming the module
        const ok = RULE(fn_verifyOperation(op, {
            binding: { drop: ['u_cam'] }, registries: { u_cam: U_CAM },
        }), 'CAP-003');
        expect(ERRS(ok)).toHaveLength(0);
        expect(ok[0]?.sev).toBe('info');
        expect(ok[0]?.msg).toContain('de_mavlink');
        // u_nosdr has no payload module -> error
        const bad = ERRS(RULE(fn_verifyOperation(op, {
            binding: { drop: ['u_nosdr'] }, registries: { u_nosdr: U_NOSDR },
        }), 'CAP-003'));
        expect(bad.length).toBeGreaterThan(0);
    });

    test('CAP-004: a class mismatch and a static unit on a flight role both error', () => {
        const ctx = {
            binding: { solo: ['u1'] },
            fleet: { u1: { cls: 'plane' } },
        };
        expect(ERRS(RULE(fn_verifyOperation(fn_op({}), ctx as never), 'CAP-004'))
            .length).toBeGreaterThan(0);
        // SU-01: a static unit may only hold sensor missions
        const staticCtx = {
            binding: { solo: ['u1'] },
            fleet: { u1: { cls: 'static' } },
        };
        const f = ERRS(RULE(fn_verifyOperation(fn_op({}), staticCtx as never), 'CAP-004'));
        expect(f.some((x) => x.msg.includes('static'))).toBe(true);
    });

    test('CAP-005: a deprecated alias warns once', () => {
        const uAlias = fn_registryFromUnitCaps(fn_unitCaps({
            sdr: { module: 'de_sdr', actions: { tune: { deprecated_alias: 'scan' } } },
        }));
        const op = fn_op({
            roles: { ear: { count: 1, vehicle: 'copter', requires: ['sdr'] } },
            missions: {
                ear: {
                    listen: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'd', do: 'sdr.scan', timeout: 10 }],
                    },
                },
            },
        });
        const f = RULE(fn_verifyOperation(op, {
            binding: { ear: ['u1'] }, registries: { u1: uAlias },
        }), 'CAP-005');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('warning');
        expect(f[0].msg).toContain('sdr.tune');
    });
});

/* ------------------------------------------------------------------ *
 *  SEN rules                                                           *
 * ------------------------------------------------------------------ */

describe('TASK-P5-03 sensor-lane rules', () => {

    test('SEN-001: a namespace shared by flight actions and a sensor mission warns', () => {
        const op = fn_op({
            roles: { watch: { count: 1, vehicle: 'copter', requires: ['sdr'] } },
            missions: {
                watch: {
                    fly: {
                        trigger: 'op.start', end: 'rtl',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50],
                              actions: [{ on: 'reached', do: 'sdr.scan' }] },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                    listen: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'd', do: 'sdr.scan', timeout: 10 }],
                    },
                },
            },
        });
        const f = RULE(fn_verifyOperation(op), 'SEN-001');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('warning');
        expect(f[0].data?.namespace).toBe('sdr');
    });

    test('SEN-002: more than four co-active sensor missions warn; preemption and dead triggers do not count', () => {
        const mk = (entries: [string, string, number?][]): Record<string, unknown> => {
            const lib: Record<string, unknown> = {};
            for (const [mid, doId, pri] of entries) {
                lib[mid] = {
                    trigger: 'op.start', end: 'hold',
                    ...(pri !== undefined ? { priority: pri } : {}),
                    steps: [{ id: 'd', do: doId, timeout: 10 }],
                };
            }
            return lib;
        };
        // five distinct claims -> all five can be active
        const five = fn_op({
            roles: { u: { count: 1, vehicle: 'copter',
                requires: ['sdr', 'camera', 'sound', 'gpio', 'visual_tracker'] } },
            missions: {
                u: mk([
                    ['s1', 'sdr.scan'], ['s2', 'camera.capture'], ['s3', 'sound.say'],
                    ['s4', 'gpio.write'], ['s5', 'visual_tracker.start'],
                ]),
            },
        });
        const f = RULE(fn_verifyOperation(five), 'SEN-002');
        expect(f).toHaveLength(1);
        expect((f[0].data?.missions as string[]).length).toBe(5);
        // five missions on ONE claim: only the highest priority holds it
        const contested = fn_op({
            roles: { u: { count: 1, vehicle: 'copter', requires: ['sdr'] } },
            missions: {
                u: mk([
                    ['s1', 'sdr.scan', 1], ['s2', 'sdr.scan', 2], ['s3', 'sdr.scan', 3],
                    ['s4', 'sdr.scan', 4], ['s5', 'sdr.scan', 5],
                ]),
            },
        });
        expect(RULE(fn_verifyOperation(contested), 'SEN-002')).toHaveLength(0);
        // a trigger on a never-emitted event is still live at 'operator'
        // strength (a GCS fire can release it) — those missions count
        const operatorLive = fn_op({
            roles: { u: { count: 1, vehicle: 'copter',
                requires: ['sdr', 'camera', 'sound', 'gpio', 'visual_tracker'] } },
            events: { 'x.never': {} },
            missions: {
                u: {
                    ...Object.fromEntries(
                        [['s1', 'sdr.scan'], ['s2', 'camera.capture'], ['s3', 'sound.say'],
                         ['s4', 'gpio.write'], ['s5', 'visual_tracker.start']]
                            .map(([mid, doId]) => [mid, {
                                trigger: 'x.never', end: 'hold',
                                steps: [{ id: 'd', do: doId, timeout: 10 }],
                            }])),
                },
            },
        });
        expect(RULE(fn_verifyOperation(operatorLive), 'SEN-002')).toHaveLength(1);
    });

    test('SEN-002 honours PF-01 per-resource claim keys', () => {
        // per-pin do ids (gpio.led) are advert-known but not Phase-1-stub
        // known, so the VER-000 gate would refuse the op — the rule is run
        // directly, the same seam verify_wrap patches for gpio ops
        const rule = fn_registeredRules().find((r) => r.id === 'SEN-002');
        expect(rule !== undefined).toBe(true);
        const sen002 = (op: unknown, ctx: Record<string, unknown> = {}): Finding[] => {
            const out: Finding[] = [];
            rule?.run(op as Operation, ctx as never, (f) => out.push({ ...f, rule: 'SEN-002' }));
            return out;
        };
        const ctx = { binding: { u: ['u_gpio'] }, registries: { u_gpio: U_GPIO } };
        const mk = (entries: [string, string][]): Record<string, unknown> => {
            const lib: Record<string, unknown> = {};
            for (const [mid, doId] of entries) {
                lib[mid] = { trigger: 'op.start', end: 'hold',
                    steps: [{ id: 'd', do: doId, timeout: 10 }] };
            }
            return lib;
        };
        // five missions on five different flagged pins — all five CAN run
        const five = {
            roles: { u: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            missions: {
                u: mk([
                    ['s1', 'gpio.led'], ['s2', 'gpio.flash'], ['s3', 'gpio.servo'],
                    ['s4', 'gpio.door'], ['s5', 'gpio.winch'],
                ]),
            },
        };
        const f = sen002(five, ctx);
        expect(f).toHaveLength(1);
        expect((f[0].data?.missions as string[]).length).toBe(5);
        // no registry -> namespace fallback, the five share 'gpio' -> silent
        expect(sen002(five)).toHaveLength(0);
        // five missions on the SAME pin -> only one holds gpio.led
        const same = {
            roles: { u: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            missions: {
                u: mk([
                    ['s1', 'gpio.led'], ['s2', 'gpio.led'], ['s3', 'gpio.led'],
                    ['s4', 'gpio.led'], ['s5', 'gpio.led'],
                ]),
            },
        };
        expect(sen002(same, ctx)).toHaveLength(0);
        // the led alias resolves to the same key: torch counts as led,
        // leaving only four distinct pins co-active
        const alias = {
            roles: { u: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            missions: {
                u: mk([
                    ['s1', 'gpio.led'], ['s2', 'gpio.torch'], ['s3', 'gpio.flash'],
                    ['s4', 'gpio.servo'], ['s5', 'gpio.door'],
                ]),
            },
        };
        expect(sen002(alias, ctx)).toHaveLength(0);
        // gpio.write is namespace-wide: it clashes with every pin, so the
        // largest set stays the five pins and 'write' is excluded
        const mixed = {
            roles: { u: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
            missions: {
                u: mk([
                    ['s1', 'gpio.led'], ['s2', 'gpio.flash'], ['s3', 'gpio.servo'],
                    ['s4', 'gpio.door'], ['s5', 'gpio.winch'], ['s6', 'gpio.write'],
                ]),
            },
        };
        const fm = sen002(mixed, ctx);
        expect(fm).toHaveLength(1);
        expect(fm[0].data?.missions).toEqual(['s1', 's2', 's3', 's4', 's5']);
    });

    test('SEN-003: a repeat gate timeout under repeat_min_s warns', () => {
        const op = fn_op({
            roles: { u: { count: 1, vehicle: 'static', requires: ['sdr'] } },
            events: { 'sdr.signal': {} },
            missions: {
                u: {
                    rep: {
                        trigger: 'op.start', end: 'repeat', repeat_min_s: 60,
                        steps: [
                            { id: 'd', do: 'sdr.scan', timeout: 10 },
                            { id: 'g', gate: { event: 'sdr.signal' }, timeout: 30, on_timeout: 'continue' },
                        ],
                    },
                },
            },
        });
        expect(RULE(fn_verifyOperation(op), 'SEN-003')).toHaveLength(1);
    });

    test('SEN-004: an unstopped resource-start is info; a stopped one is silent', () => {
        const op = fn_op({
            roles: { u: { count: 1, vehicle: 'static', requires: ['sdr'] } },
            missions: {
                u: {
                    scan: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'd', do: 'sdr.scan', timeout: 10 }],
                    },
                },
            },
        });
        const f = RULE(fn_verifyOperation(op), 'SEN-004');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('info');
        const stopped = fn_op({
            roles: { u: { count: 1, vehicle: 'static', requires: ['sdr'] } },
            missions: {
                u: {
                    scan: {
                        trigger: 'op.start', end: 'hold',
                        on_exit: [{ do: 'sdr.stop' }],
                        steps: [{ id: 'd', do: 'sdr.scan', timeout: 10 }],
                    },
                },
            },
        });
        expect(RULE(fn_verifyOperation(stopped), 'SEN-004')).toHaveLength(0);
    });

    test('SEN-002 counts the largest co-active set, not a greedy one', () => {
        // a(sdr+camera) outranks b(sdr) and c(camera); greedy kept a and
        // dropped b and c (4 active) — but b, c, d, e, f can all run (5)
        const step = (doIds: string[]) => doIds.map((d, i) => ({ id: `d${i}`, do: d, timeout: 10 }));
        const op = fn_op({
            roles: { u: { count: 1, vehicle: 'copter',
                requires: ['sdr', 'camera', 'sound', 'gpio', 'visual_tracker'] } },
            missions: { u: {
                a: { trigger: 'op.start', end: 'hold', priority: 10, steps: step(['sdr.scan', 'camera.capture']) },
                b: { trigger: 'op.start', end: 'hold', steps: step(['sdr.scan']) },
                c: { trigger: 'op.start', end: 'hold', steps: step(['camera.capture']) },
                d: { trigger: 'op.start', end: 'hold', steps: step(['sound.say']) },
                e: { trigger: 'op.start', end: 'hold', steps: step(['gpio.write']) },
                f: { trigger: 'op.start', end: 'hold', steps: step(['visual_tracker.start']) },
            } },
        });
        const f = RULE(fn_verifyOperation(op), 'SEN-002');
        expect(f).toHaveLength(1);
        expect(f[0].data?.missions).toEqual(['b', 'c', 'd', 'e', 'f']);
    });

    test('SEN-003 applies the default repeat_min_s (5 s) when it is left out', () => {
        const op = fn_op({
            roles: { u: { count: 1, vehicle: 'static', requires: ['sdr'] } },
            events: { 'sdr.signal': {} },
            missions: { u: { rep: {
                trigger: 'op.start', end: 'repeat',
                steps: [
                    { id: 'd', do: 'sdr.scan', timeout: 10 },
                    { id: 'g', gate: { event: 'sdr.signal' }, timeout: 2, on_timeout: 'continue' },
                ],
            } } },
        });
        const f = RULE(fn_verifyOperation(op), 'SEN-003');
        expect(f).toHaveLength(1);
        expect(f[0].msg).toContain('(default)');
    });

    test('SEN-004: a stop among the steps does not count — only on_exit runs on pre-emption', () => {
        const op = fn_op({
            roles: { u: { count: 1, vehicle: 'static', requires: ['sdr'] } },
            missions: { u: { scan: {
                trigger: 'op.start', end: 'hold',
                steps: [{ id: 'd', do: 'sdr.scan', timeout: 10 }, { id: 's', do: 'sdr.stop', timeout: 10 }],
            } } },
        });
        expect(RULE(fn_verifyOperation(op), 'SEN-004')).toHaveLength(1);
    });
});

/* ------------------------------------------------------------------ *
 *  Acceptance — reference ops and compiled goldens                     *
 * ------------------------------------------------------------------ */

describe('TASK-P5-03 acceptance', () => {

    test('the SAR reference op reports no errors (only the expected warnings/info)', () => {
        const sar = JSON.parse(FS.readFileSync(
            PATH.join(__dirname, '__golden__', 'op_sar_full.op.json'), 'utf8')) as Operation;
        const findings = fn_verifyOperation(sar);
        expect(ERRS(findings)).toHaveLength(0);
        // the expected warning set, locked per the task's acceptance list:
        // GEO-LAYERS (8 layers < 9 worst case), LIV-002 x2 (manual-fire
        // 'payload.dropped' serve + 'detect.person' trigger), SAF-022 x2
        // (the flying roles have no battery_low/comm_lost handlers),
        // REQ-002 x2 (spotter declares 'camera'/'visual_tracker' but its
        // only mission is a gen orbit — MP-0331)
        expect(findings.filter((f) => f.sev === 'warning')
            .map((f) => f.rule).sort())
            .toEqual(['GEO-LAYERS', 'LIV-002', 'LIV-002',
                'REQ-002', 'REQ-002', 'SAF-022', 'SAF-022']);
    });

    test('the compiled Phase-1/SU goldens report no package errors', () => {
        for (const name of [
            'minimal.pkg.json', 'gate_copter_hold.pkg.json', 'branch.pkg.json',
            'sensor_sdr_mast.pkg.json', 'hybrid_sector_with_rf.pkg.json',
        ]) {
            const findings = fn_verifyPackage(fn_loadGolden(name));
            expect(ERRS(findings)).toHaveLength(0);
        }
    });
});
