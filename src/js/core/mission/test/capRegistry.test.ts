/**
 * TASK-P3-04 — registry-driven validation/compilation.
 *
 * The injected CapRegistry replaces the hard-wired Phase-1 stub:
 *   - fn_registryFromStub   — wraps PHASE1_ACTIONS (untyped params)
 *   - fn_registryFromUnitCaps — the unit's merged 1089 view: real adverts
 *     plus bridge-only stub entries for telemetry/comm/swarm/p2p
 *   - fn_checkParams        — action `with` against the advert schema
 *                             (types, limits, enum, required, defaults)
 *
 * The validator/compiler emit the same diagnostics as Phase 1 when the
 * stub is used, and typed/path-addressed errors against a unit registry.
 */

import {
    fn_registryFromStub, fn_registryFromUnitCaps, fn_checkParams,
} from '../capRegistry';
import { validateOperation } from '../validate';
import { compileOperation } from '../compile';
import { PHASE1_ACTIONS, PHASE1_NAMESPACES } from '../capabilities.stub';
import { fn_verifyOperation } from '../verify/index';
import type { CapAction, UnitCapabilities } from '../capTypes';
import type { Finding } from '../verify/types';
import minimalOp from './__golden__/minimal.op.json';

/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare function expect(actual: unknown): any;
/* eslint-enable no-unused-vars */

/** A camera advert as the P3-01 example module publishes it. */
function fn_unitCaps(p_extra?: Partial<UnitCapabilities>): UnitCapabilities {
    return {
        caps: {
            camera: {
                ch: 'h1', module: 'cap_camera', ver: '1.0',
                advert: {
                    schema: 'de.cap/1', ns: 'camera', module: 'cap_camera', ver: '1.0',
                    actions: {
                        capture: {
                            params: {
                                count: { type: 'int', min: 1, max: 100 },
                                interval_ms: { type: 'int', min: 0, default: 0 },
                                mode: { type: 'enum', values: ['jpg', 'raw'], optional: true },
                            },
                        },
                        stream: { params: { on: { type: 'bool' } } },
                    },
                    events: {
                        captured: {
                            payload: {
                                file: { type: 'string' },
                                pos: { type: 'geo', optional: true },
                            },
                        },
                    },
                },
            },
            telemetry: { src: 'bridge', actions: ['pause', 'resume'] },
            comm: { src: 'bridge', actions: ['set'] },
            swarm: { src: 'bridge', actions: ['make', 'follow'] },
            p2p: { src: 'bridge', actions: ['pause_telemetry', 'resume_telemetry', 'make_swarm'] },
        },
        state: { camera: { mode: 'idle' } },
        t: 1,
        ...p_extra,
    } as UnitCapabilities;
}

/** minimal op + one nav action row ({on, do, with?}). */
function fn_opWithAction(p_action: Record<string, unknown>, p_extra?: Record<string, unknown>): Record<string, unknown> {
    const op = JSON.parse(JSON.stringify(minimalOp));
    delete op._test;
    op.missions.solo.main.steps[1].actions = [p_action];
    Object.assign(op, p_extra ?? {});
    return op;
}

describe('capRegistry — stub', () => {
    it('wraps PHASE1_ACTIONS with untyped hint params', () => {
        const reg = fn_registryFromStub();
        expect(reg.source).toBe('stub');
        expect(reg.namespaces()).toEqual(PHASE1_NAMESPACES);
        for (const name of Object.keys(PHASE1_ACTIONS)) {
            expect(reg.action(name)).not.toBeUndefined();
        }
        const capture = reg.action('camera.capture');
        expect(capture?.params).toBeUndefined();
        const say = reg.action('sound.say');
        expect(say?.params?.text?.type).toBeUndefined();
        expect(reg.action('bogus.act')).toBeUndefined();
        expect(reg.event('camera.captured')).toBeUndefined();
    });
});

describe('capRegistry — unit', () => {
    it('resolves a renamed action by its deprecated_alias', () => {
        const caps = {
            caps: { camera: { ch: 'x', module: 'm', ver: '1', advert: {
                schema: 'de.cap/1', ns: 'camera', module: 'm', ver: '1',
                actions: { capture: { deprecated_alias: 'take_photo', params: { count: { type: 'int', default: 1 } } } },
            } } },
            state: {},
        } as unknown as UnitCapabilities;
        const reg = fn_registryFromUnitCaps(caps, 'cam1');
        expect(reg.action('camera.take_photo')).toBe(reg.action('camera.capture'));
        expect(reg.action('camera.nope')).toBeUndefined();
    });

    it('exposes advert actions, events and bridge namespaces', () => {
        const reg = fn_registryFromUnitCaps(fn_unitCaps(), 'cam1');
        expect(reg.source).toBe('unit');
        expect(reg.unit).toBe('cam1');
        const ns = reg.namespaces();
        for (const n of ['camera', 'telemetry', 'comm', 'swarm', 'p2p']) {
            expect(ns.has(n)).toBe(true);
        }
        expect(reg.action('camera.capture')?.params?.count?.max).toBe(100);
        expect(reg.action('camera.stream')?.params?.on?.type).toBe('bool');
        expect(reg.event('camera.captured')?.payload?.file?.type).toBe('string');
        // bridge actions resolve with src:'bridge' and untyped hints
        const pause = reg.action('telemetry.pause');
        expect(pause?.src).toBe('bridge');
        expect(reg.action('comm.set')?.params?.ws?.type).toBeUndefined();
        expect(reg.action('p2p.make_swarm')?.src).toBe('bridge');
        expect(reg.action('swarm.follow')?.src).toBe('bridge');
    });

    it('adds bridge namespaces even when the report lacks them', () => {
        const caps = fn_unitCaps();
        for (const ns of ['telemetry', 'comm', 'swarm', 'p2p']) {
            delete (caps.caps as Record<string, unknown>)[ns];
        }
        const reg = fn_registryFromUnitCaps(caps);
        for (const n of ['telemetry', 'comm', 'swarm', 'p2p']) {
            expect(reg.namespaces().has(n)).toBe(true);
        }
        expect(reg.action('telemetry.pause')?.src).toBe('bridge');
        expect(reg.action('p2p.make_swarm')?.src).toBe('bridge');
    });

    it('a unit advert wins over a bridge namespace', () => {
        const caps = fn_unitCaps();
        (caps.caps as Record<string, unknown>).telemetry = {
            ch: 'h2', module: 'cap_tel', ver: '2.0',
            advert: {
                schema: 'de.cap/1', ns: 'telemetry', module: 'cap_tel', ver: '2.0',
                actions: { rate: { params: { hz: { type: 'int', min: 1 } } } },
            },
        };
        const reg = fn_registryFromUnitCaps(caps);
        expect(reg.action('telemetry.rate')?.params?.hz?.min).toBe(1);
        // bridge stub names no longer resolve for the advertised namespace
        expect(reg.action('telemetry.pause')).toBeUndefined();
    });
});

describe('capRegistry — pattern events (PF-02)', () => {
    /** the PF-02 gpio advert shape: resources + event_patterns, no `events`. */
    const fn_gpioCaps = (): UnitCapabilities => ({
        caps: {
            gpio: {
                ch: 'g1', module: 'de_rpi_gpio', ver: '1.4.1',
                advert: {
                    schema: 'de.cap/1', ns: 'gpio', module: 'de_rpi_gpio', ver: '1.4.1',
                    actions: {
                        write: { params: { pin: { type: ['string', 'int'] }, value: { type: 'int' } } },
                        led: { params: { on: { type: 'bool' } } },
                    },
                    state: { led: {}, btn: {}, servo: {} },
                    resources: { led: 'out', btn: 'in', servo: 'pwm' },
                    event_patterns: {
                        '*.went_on': { kind: 'fact', payload: { v: { type: 'int' } } },
                        '*.went_off': { kind: 'fact', payload: { v: { type: 'int' } } },
                        '*.changed': { kind: 'fact', res: ['pwm'], payload: { v: { type: 'int' } } },
                        '*.on': { kind: 'command', res: ['out', 'pwm'] },
                        '*.pulse': {
                            kind: 'command', res: ['out'],
                            payload: { ms: { type: 'int', optional: true } },
                        },
                    },
                },
            },
        },
        state: {}, t: 1,
    } as UnitCapabilities);

    it('resolves a fact through event() and a command through command()', () => {
        const reg = fn_registryFromUnitCaps(fn_gpioCaps(), 'u1');
        expect(reg.event('gpio.led.went_on')?.payload?.v?.type).toBe('int');
        expect(reg.event('gpio.led.on')).toBeUndefined();          // not a fact
        expect(reg.command?.('gpio.led.on')?.kind).toBe('command');
        expect(reg.command?.('gpio.led.pulse')?.payload?.ms?.type).toBe('int');
        expect(reg.command?.('gpio.led.went_on')).toBeUndefined(); // not a command
        // unknown verbs resolve neither way
        expect(reg.event('gpio.led.went_onn')).toBeUndefined();
        expect(reg.command?.('gpio.led.went_onn')).toBeUndefined();
    });

    it('enforces the pattern res class whitelist against the resources map', () => {
        const reg = fn_registryFromUnitCaps(fn_gpioCaps(), 'u1');
        // *.changed is pwm-only: servo resolves, led/btn do not
        expect(reg.event('gpio.servo.changed')).not.toBeUndefined();
        expect(reg.event('gpio.led.changed')).toBeUndefined();
        expect(reg.event('gpio.btn.changed')).toBeUndefined();
        // *.on is out|pwm: an input pin cannot take the command
        expect(reg.command?.('gpio.btn.on')).toBeUndefined();
        // a key absent from resources resolves nothing at all
        expect(reg.event('gpio.ghost.went_on')).toBeUndefined();
    });

    it('exposes the advert resources map and keeps exact events winning', () => {
        const caps = fn_gpioCaps();
        const advert = (caps.caps.gpio as unknown as { advert: Record<string, unknown> }).advert;
        advert.events = { booted: { payload: { ok: { type: 'bool' } } } };
        const reg = fn_registryFromUnitCaps(caps, 'u1');
        expect(reg.resources?.('gpio')).toEqual({ led: 'out', btn: 'in', servo: 'pwm' });
        expect(reg.resources?.('camera')).toBeUndefined();
        expect(reg.event('gpio.booted')?.payload?.ok?.type).toBe('bool');
    });

    it('a pre-PF-02 advert (no patterns/resources) keeps PF-03 behaviour', () => {
        const caps = fn_gpioCaps();
        const advert = (caps.caps.gpio as unknown as { advert: Record<string, unknown> }).advert;
        delete advert.event_patterns;
        delete advert.resources;
        const reg = fn_registryFromUnitCaps(caps, 'u1');
        expect(reg.event('gpio.led.went_on')).toBeUndefined();
        expect(reg.command?.('gpio.led.on')).toBeUndefined();
        expect(reg.resources?.('gpio')).toBeUndefined();
    });
});

describe('fn_checkParams', () => {
    const act = (params: CapAction['params']): CapAction => ({ params });

    it('accepts any `with` when the advert declares no params', () => {
        const r = fn_checkParams({}, { anything: [1, 2] });
        expect(r.errors).toEqual([]);
        expect(r.filled).toEqual({ anything: [1, 2] });
    });

    it('rejects unknown params and non-object `with`', () => {
        const r = fn_checkParams(act({ a: { type: 'int' } }), { a: 1, bogus: 2 });
        expect(r.errors).toEqual([{ path: 'bogus', message: 'unknown param' }]);
        const r2 = fn_checkParams(act({ a: { type: 'int' } }), 42);
        expect(r2.errors).toEqual([
            { path: 'with', message: 'expected an object' },
            { path: 'a', message: 'missing required param' },
        ]);
    });

    it('requires non-optional params and fills defaults', () => {
        const a = act({
            must: { type: 'string' },
            opt: { type: 'int', optional: true },
            dflt: { type: 'number', default: 2.5 },
        });
        const r = fn_checkParams(a, {});
        expect(r.errors).toEqual([{ path: 'must', message: 'missing required param' }]);
        expect(r.filled).toEqual({ dflt: 2.5 });
        const r2 = fn_checkParams(a, { must: 'x' });
        expect(r2.errors).toEqual([]);
        expect(r2.filled).toEqual({ must: 'x', dflt: 2.5 });
    });

    it('checks each scalar type', () => {
        const a = act({
            b: { type: 'bool' }, i: { type: 'int' }, n: { type: 'number' },
            s: { type: 'string' }, g: { type: 'geo' },
            arr: { type: 'array' }, o: { type: 'object' },
        });
        expect(fn_checkParams(a, {
            b: true, i: 3, n: 1.5, s: 'x', g: [1, 2, 3], arr: [1], o: {},
        }).errors).toEqual([]);
        const bad = fn_checkParams(a, {
            b: 1, i: 1.5, n: 'x', s: 7, g: [1, 2], arr: {}, o: [],
        }).errors;
        const paths = bad.map((e) => e.path);
        expect(paths).toEqual(['b', 'i', 'n', 's', 'g', 'arr', 'o']);
    });

    it('enforces min/max and enum values', () => {
        const a = act({
            count: { type: 'int', min: 1, max: 100 },
            mode: { type: 'enum', values: ['jpg', 'raw'] },
        });
        const r = fn_checkParams(a, { count: 500, mode: 'png' });
        expect(r.errors).toEqual([
            { path: 'count', message: 'must be ≤ 100' },
            { path: 'mode', message: 'not one of the allowed values' },
        ]);
        expect(fn_checkParams(a, { count: 0 }).errors[0].message).toBe('must be ≥ 1');
    });

    it('accepts any member of a type list (union)', () => {
        const a = act({ pin: { type: ['string', 'int'] } });
        expect(fn_checkParams(a, { pin: 'GPIO17' }).errors).toEqual([]);
        expect(fn_checkParams(a, { pin: 17 }).errors).toEqual([]);
        expect(fn_checkParams(a, { pin: true }).errors).toEqual([
            { path: 'pin', message: 'expected string|int' },
        ]);
    });

    it('applies min/max to the union member the value matched', () => {
        const a = act({ pin: { type: ['string', 'int'], min: 0, max: 40 } });
        expect(fn_checkParams(a, { pin: 'drop_servo' }).errors).toEqual([]);
        expect(fn_checkParams(a, { pin: 7 }).errors).toEqual([]);
        expect(fn_checkParams(a, { pin: 99 }).errors).toEqual([{ path: 'pin', message: 'must be ≤ 40' }]);
    });

    it('checks array items and object fields recursively', () => {
        const a = act({
            path: { type: 'array', items: { type: 'int' } },
            area: { type: 'object', fields: { center: { type: 'geo' }, r: { type: 'number' } } },
        });
        const bad = fn_checkParams(a, { path: [1, 'x'], area: { center: [1, 2, 3] } }).errors;
        expect(bad).toEqual([
            { path: 'path[1]', message: 'expected int' },
            { path: 'area.r', message: 'missing required field' },
        ]);
    });
});

describe('validateOperation — registry injection', () => {
    const reg = () => fn_registryFromUnitCaps(fn_unitCaps(), 'cam1');

    it('accepts an advertised action and checks `with` at the exact path', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 500 } });
        const v = validateOperation(op, { registry: reg() });
        expect(v.errors).toEqual([
            { path: 'missions.solo.main.steps[1].actions[0].with.count', message: 'must be ≤ 100' },
        ]);
        const ok = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 3 } });
        const v2 = validateOperation(ok, { registry: reg() });
        expect(v2.errors).toEqual([]);
    });

    it('fills nothing into the operation — defaults are a compiler concern', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 3 } });
        const v = validateOperation(op, { registry: reg() });
        expect(v.ok).toBe(true);
        const step = (v.operation as any).missions.solo.main.steps[1];
        expect(step.actions[0].with).toEqual({ count: 3 });
    });

    it('reports unknown actions/namespaces against the unit name', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'laser.zap' });
        const v = validateOperation(op, { registry: reg() });
        expect(v.errors).toEqual([
            { path: 'missions.solo.main.steps[1].actions[0].do', message: "unknown action 'laser.zap' on unit cam1" },
        ]);
        const op2 = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 3 } },
            { roles: { solo: { count: 1, vehicle: 'copter', requires: ['laser'] } } });
        const v2 = validateOperation(op2, { registry: reg() });
        expect(v2.errors).toEqual([
            { path: 'roles.solo.requires[0]', message: "unknown capability namespace 'laser' on unit cam1" },
        ]);
    });

    it('bridge actions validate untyped against a unit registry', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'telemetry.pause' });
        const v = validateOperation(op, { registry: reg() });
        expect(v.ok).toBe(true);
        const op2 = fn_opWithAction({ on: 'reached', do: 'comm.set', with: { ws: true } });
        expect(validateOperation(op2, { registry: reg() }).ok).toBe(true);
    });

    it('warns when a declared event payload shape differs from the advert', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 3 } }, {
            roles: { solo: { count: 1, vehicle: 'copter', requires: ['camera'] } },
            events: {
                'camera.captured': { payload: { file: 'number', extra: 'string' } },
            },
        });
        const v = validateOperation(op, { registry: reg() });
        expect(v.ok).toBe(true);
        expect(v.warnings).toEqual([
            { path: 'events.camera.captured.payload.file', message: "declared 'number' but the 'camera.captured' advert says 'string'" },
            { path: 'events.camera.captured.payload.extra', message: "field is not in the advertised 'camera.captured' event payload" },
        ]);
    });

    it('is unchanged without a registry (Phase 1 stub)', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 500 } });
        const v = validateOperation(op);
        expect(v.ok).toBe(true);   // untyped stub — no max check
        const op2 = fn_opWithAction({ on: 'reached', do: 'laser.zap' });
        const v2 = validateOperation(op2);
        expect(v2.errors).toEqual([
            { path: 'missions.solo.main.steps[1].actions[0].do', message: "unknown action 'laser.zap' (Phase 1 stub)" },
        ]);
    });
});

describe('compileOperation — registry injection', () => {
    const reg = () => fn_registryFromUnitCaps(fn_unitCaps(), 'cam1');
    const binding = { role: 'solo', vehicle: 'copter' as const };

    it('writes advert defaults into the manifest row `with`', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 3 } });
        const r = compileOperation(op, binding, { registry: reg() });
        expect(r.ok).toBe(true);
        expect(r.registry_source).toBe('unit');
        expect(r.registry_unit).toBe('cam1');
        const row = (r.package as any).manifest.find((m: any) => m.kind === 'action');
        expect(row.do).toBe('camera.capture');
        expect(row.with).toEqual({ count: 3, interval_ms: 0 });
    });

    it('fails compile on advert violations and carries registry_source', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 500 } });
        const r = compileOperation(op, binding, { registry: reg() });
        expect(r.ok).toBe(false);
        expect(r.registry_source).toBe('unit');
        expect(r.errors.some((e) => e.path.endsWith('with.count'))).toBe(true);
    });

    it('compiles bridge actions untyped', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'swarm.make', with: { a: 1, b: 2, h: 10, v: 5 } });
        const r = compileOperation(op, binding, { registry: reg() });
        expect(r.ok).toBe(true);
        const row = (r.package as any).manifest.find((m: any) => m.kind === 'action');
        expect(row.with).toEqual({ a: 1, b: 2, h: 10, v: 5 });
    });

    it('keeps Phase 1 output without a registry', () => {
        const op = fn_opWithAction({ on: 'reached', do: 'camera.capture', with: { count: 500 } });
        const r = compileOperation(op, binding);
        expect(r.ok).toBe(true);
        expect(r.registry_source).toBe('stub');
        const row = (r.package as any).manifest.find((m: any) => m.kind === 'action');
        expect(row.with).toEqual({ count: 500 });   // no defaults, no checks
    });
});

/* ------------------------------------------------------------------ *
 *  AN-0122 — the phone namespace                                      *
 * ------------------------------------------------------------------ */

describe('capRegistry — the phone namespace (AN-0122)', () => {
    /**
     * The andruav_phone advert shape (PhoneProvider.java): 'out'-class
     * resources + per-resource actions, the reserved write/pulse
     * actions, command/fact event_patterns and the health events. This
     * advert deliberately lacks the 'vibrate' resource.
     */
    const fn_phoneCaps = (): UnitCapabilities => ({
        caps: {
            phone: {
                ch: 'p1', module: 'andruav_phone', ver: '1.0.0',
                advert: {
                    schema: 'de.cap/1', ns: 'phone', module: 'andruav_phone', ver: '1.0.0',
                    actions: {
                        screen: {
                            claim: 'action',
                            params: {
                                on: { type: 'bool' },
                                pulse_ms: { type: 'int', min: 1, max: 4000, optional: true },
                            },
                        },
                        torch: {
                            claim: 'action',
                            params: {
                                on: { type: 'bool' },
                                pulse_ms: { type: 'int', min: 1, max: 4000, optional: true },
                            },
                        },
                        write: { params: { pin: { type: ['string', 'int'] }, value: { type: 'bool' } } },
                        pulse: {
                            params: {
                                pin: { type: ['string', 'int'] },
                                length_ms: { type: 'int', min: 1, max: 4000 },
                            },
                        },
                    },
                    resources: { screen: 'out', torch: 'out' },
                    event_patterns: {
                        '*.on':     { kind: 'command', res: ['out'] },
                        '*.off':    { kind: 'command', res: ['out'] },
                        '*.toggle': { kind: 'command', res: ['out'] },
                        '*.pulse':  {
                            kind: 'command', res: ['out'],
                            payload: { ms: { type: 'int', optional: true, min: 1, max: 4000 } },
                        },
                        '*.went_on':  { kind: 'fact', payload: { v: { type: 'int' }, src: { type: 'string' } } },
                        '*.went_off': { kind: 'fact', payload: { v: { type: 'int' }, src: { type: 'string' } } },
                    },
                    events: {
                        battery_low: { payload: { v: { type: 'int' } } },
                        overheat:    { payload: { temp_c: { type: 'number' } } },
                        net_lost:    {},
                        net_back:    {},
                    },
                },
            },
        },
        state: {}, t: 1,
    } as UnitCapabilities);

    /**
     * A static-role sensor op driving the phone surface: a do on
     * phone.screen, an emit of the phone.screen.on command and declared
     * wait events for the fact surface. trigger is swappable per test.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fn_phoneOp = (): any => ({
        fileType: 'de_operation', schema: 'de.operation/2', op: 'phone_test',
        roles: { handset: { count: 1, vehicle: 'static', requires: ['phone'] } },
        events: {
            'phone.screen.on': {},
            'phone.screen.went_on': { payload: { v: 'number', src: 'string' } },
            'phone.battery_low': {},
            'phone.overheat': {},
            'phone.net_lost': {},
            'phone.net_back': {},
        },
        missions: {
            handset: {
                alert: {
                    trigger: 'op.start',
                    steps: [
                        { id: 'flash', do: 'phone.screen', with: { on: true } },
                        { id: 'buzz', emit: 'phone.screen.on' },
                    ],
                    end: 'hold',
                },
            },
        },
    });

    it('the stub resolves the phone action/command/fact surface', () => {
        const stub = fn_registryFromStub();
        for (const act of ['phone.screen', 'phone.torch', 'phone.vibrate',
            'phone.write', 'phone.pulse']) {
            expect(stub.action(act)).not.toBeUndefined();
        }
        expect(stub.namespaces().has('phone')).toBe(true);
        expect(stub.command?.('phone.screen.on')?.kind).toBe('command');
        expect(stub.command?.('phone.torch.pulse')?.payload?.ms?.max).toBe(4000);
        expect(stub.event('phone.screen.went_on')?.payload?.v?.type).toBe('int');
        expect(stub.event('phone.vibrate.went_off')).not.toBeUndefined();
        // a command name is not a fact and a fact name is not a command
        expect(stub.event('phone.screen.on')).toBeUndefined();
        expect(stub.command?.('phone.screen.went_on')).toBeUndefined();
    });

    it('the stub types phone.torch as on-only and phone.strobe as pulse_ms + duty', () => {
        const stub = fn_registryFromStub();
        const torch = stub.action('phone.torch')!;
        expect(Object.keys(torch.params!)).toEqual(['on']);
        expect(fn_checkParams(torch, {}).errors).toEqual([]);
        expect(fn_checkParams(torch, { on: 'x' }).errors).toHaveLength(1);
        expect(fn_checkParams(torch, { on: true, pulse_ms: 40 }).errors[0].message).toBe('unknown param');

        const strobe = stub.action('phone.strobe')!;
        expect(Object.keys(strobe.params!)).toEqual(['pulse_ms', 'duty']);
        expect(fn_checkParams(strobe, { pulse_ms: 200, duty: 25 }).errors).toEqual([]);
        expect(fn_checkParams(strobe, { pulse_ms: 79, duty: 25 }).errors).toHaveLength(1);
        expect(fn_checkParams(strobe, { pulse_ms: 200, duty: 101 }).errors).toHaveLength(1);
    });

    it('the stub answers unit-named actions in keyed namespaces only', () => {
        const stub = fn_registryFromStub();
        expect(stub.action('camera.back')?.src).toBe('unit_keyed');
        expect(stub.action('phone.gadget')?.src).toBe('unit_keyed');
        expect(stub.action('camera.capture')?.src).toBeUndefined();
        expect(stub.action('sound.nope')).toBeUndefined();
        expect(stub.action('camera.back.capture')).toBeUndefined();
        expect(stub.actions()).not.toContain('camera.back');
    });

    it('a do phone.screen {on:true} passes capability validation with no bound unit', () => {
        const v = validateOperation(fn_phoneOp());
        expect(v.errors).toEqual([]);
    });

    it('an emit phone.screen.on + a trigger on phone.screen.went_on pass with no bound unit', () => {
        const op = fn_phoneOp();
        op.missions.handset.alert.trigger = 'phone.screen.went_on';
        const v = validateOperation(op);
        expect(v.errors).toEqual([]);
    });

    it('the phone health facts pass as triggers with no bound unit', () => {
        for (const ev of ['phone.battery_low', 'phone.overheat',
            'phone.net_lost', 'phone.net_back']) {
            const op = fn_phoneOp();
            op.missions.handset.alert.trigger = ev;
            expect(validateOperation(op).errors).toEqual([]);
        }
    });

    it('a bound unit whose phone advert lacks vibrate rejects phone.vibrate', () => {
        const reg = fn_registryFromUnitCaps(fn_phoneCaps(), 'ph1');
        const op = fn_phoneOp();
        op.missions.handset.alert.steps = [
            { id: 'buzz', do: 'phone.vibrate', with: { on: true } },
        ];
        const v = validateOperation(op, { registry: reg });
        expect(v.errors).toEqual([
            { path: 'missions.handset.alert.steps[0].do',
                message: "unknown action 'phone.vibrate' on unit ph1" },
        ]);
        // the resource surface rejects the key too: no vibrate resource
        expect(reg.command?.('phone.vibrate.on')).toBeUndefined();
        expect(reg.event('phone.vibrate.went_on')).toBeUndefined();
        // the advertised resources still resolve both ways
        expect(reg.action('phone.screen')).not.toBeUndefined();
        expect(reg.command?.('phone.screen.on')).not.toBeUndefined();
        expect(reg.event('phone.screen.went_on')).not.toBeUndefined();
        expect(reg.event('phone.battery_low')?.payload?.v?.type).toBe('int');
    });

    it('CAP-001 gates the advert: unbound passes on the stub, a bound unit without phone errors', () => {
        const errs = (f: Finding[]): Finding[] =>
            f.filter((x) => x.sev === 'error' && x.rule === 'CAP-001');
        // no binding — the stub answers for the phone surface
        expect(errs(fn_verifyOperation(fn_phoneOp()))).toEqual([]);
        // a bound unit with no phone advert fails the requires claim
        const bound = fn_verifyOperation(fn_phoneOp(), {
            binding: { handset: ['cam1'] },
            registries: { cam1: fn_unitCaps() },
        });
        expect(errs(bound).some((x) => x.path === 'roles.handset.requires')).toBe(true);
        // a bound unit whose advert owns 'phone' passes
        const phoneBound = fn_verifyOperation(fn_phoneOp(), {
            binding: { handset: ['ph1'] },
            registries: { ph1: fn_phoneCaps() },
        });
        expect(errs(phoneBound)).toEqual([]);
    });
});

/* ------------------------------------------------------------------ *
 *  AN-0129 — the phone sms surface                                     *
 * ------------------------------------------------------------------ */

describe('capRegistry — the phone sms surface (AN-0129)', () => {
    /**
     * The andruav_phone sms surface (PhoneProvider AN-0128): keyword
     * resources sms_<kw> of class 'sms', the *.received fact pattern
     * {contact, age_s} and the rate-limited sms_send {contact, text}
     * action. p_no_sms builds the variant missing the sms_go resource.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fn_smsCaps = (p_no_sms: boolean): UnitCapabilities => ({
        caps: {
            phone: {
                ch: 'p1', module: 'andruav_phone', ver: '1.0.0',
                advert: {
                    schema: 'de.cap/1', ns: 'phone', module: 'andruav_phone', ver: '1.0.0',
                    actions: {
                        sms_send: {
                            params: {
                                contact: { type: 'string' },
                                text: { type: 'string' },
                            },
                        },
                    },
                    resources: p_no_sms ? { screen: 'out' } : { screen: 'out', sms_go: 'sms' },
                    event_patterns: {
                        '*.received': {
                            kind: 'fact', res: ['sms'],
                            payload: {
                                contact: { type: 'string' },
                                age_s: { type: 'int' },
                            },
                        },
                    },
                },
            },
        },
        state: {}, t: 1,
    } as UnitCapabilities);

    /** A static sensor op: the gate waits on the sms_go fact, then emits. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fn_smsOp = (): any => ({
        fileType: 'de_operation', schema: 'de.operation/2', op: 'sms_gate',
        roles: { handset: { count: 1, vehicle: 'static', requires: ['phone'] } },
        events: {
            'phone.sms_go.received': {
                persist: 'run',
                payload: { contact: 'string', age_s: 'number' },
            },
            'phone.probe_done': {},
        },
        missions: {
            handset: {
                wait_go: {
                    trigger: 'op.start',
                    steps: [
                        { id: 'g', gate: { event: 'phone.sms_go.received', max_age_s: 60 },
                          timeout: 300, on_timeout: 'end' },
                        { id: 'e', emit: 'phone.probe_done' },
                    ],
                    end: 'hold',
                },
            },
        },
    });

    it('the stub resolves the sms fact and the sms_send action', () => {
        const stub = fn_registryFromStub();
        const ev = stub.event('phone.sms_go.received');
        expect(ev?.kind).toBe('fact');
        expect(ev?.payload?.contact?.type).toBe('string');
        expect(ev?.payload?.age_s?.type).toBe('int');
        // the stub has no resources map — every keyword resolves here;
        // a bound unit's advert does the strict class check
        expect(stub.event('phone.sms_abort.received')).not.toBeUndefined();
        // a fact name is not a command and an unknown verb resolves nothing
        expect(stub.command?.('phone.sms_go.received')).toBeUndefined();
        expect(stub.event('phone.sms_go.bogus')).toBeUndefined();
        const send = stub.action('phone.sms_send');
        expect(send).not.toBeUndefined();
        expect(Object.keys(send!.params!)).toEqual(['contact', 'text']);
    });

    it('a gate {event: phone.sms_go.received, max_age_s: 60} validates with no bound unit', () => {
        const v = validateOperation(fn_smsOp());
        expect(v.errors).toEqual([]);
        expect(v.warnings).toEqual([]);
    });

    it('phone.sms_send needs contact + text; a missing contact fails', () => {
        const stub = fn_registryFromStub();
        const send = stub.action('phone.sms_send')!;
        expect(fn_checkParams(send, { contact: 'ops', text: 'go home' }).errors).toEqual([]);
        const noContact = fn_checkParams(send, { text: 'go home' }).errors;
        expect(noContact).toEqual([
            { path: 'contact', message: 'missing required param' },
        ]);
        // a do step on the op validates the same way — the typed `with`
        // check runs against a bound unit's advert (the stub stays untyped)
        const reg = fn_registryFromUnitCaps(fn_smsCaps(false), 'ph1');
        const op = fn_smsOp();
        op.missions.handset.wait_go.steps = [
            { id: 's', do: 'phone.sms_send', with: { contact: 'ops', text: 'go home' } },
        ];
        expect(validateOperation(op, { registry: reg }).errors).toEqual([]);
        op.missions.handset.wait_go.steps = [
            { id: 's', do: 'phone.sms_send', with: { text: 'go home' } },
        ];
        expect(validateOperation(op, { registry: reg }).errors
            .some((e: { path: string }) => e.path.endsWith('.with.contact'))).toBe(true);
    });

    it('a bound phone advert without the sms_go resource does not resolve the fact', () => {
        const reg = fn_registryFromUnitCaps(fn_smsCaps(true), 'ph1');
        expect(reg.event('phone.sms_go.received')).toBeUndefined();
        // the advertised resources still resolve; the action checks params
        const withRes = fn_registryFromUnitCaps(fn_smsCaps(false), 'ph1');
        expect(withRes.event('phone.sms_go.received')).not.toBeUndefined();
        expect(fn_checkParams(withRes.action('phone.sms_send')!,
            { contact: 'ops', text: 'hi' }).errors).toEqual([]);
    });
});
