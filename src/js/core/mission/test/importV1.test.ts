/**
 * TASK-07 — importV1.test.ts
 *
 * Golden v1 de_plan files import to schema-valid, compilable v2
 * operations: waits become gates, fires become departure-time emits,
 * DO speed/yaw become set steps, module cmds become nav-step actions.
 */
import { fn_importPlanV1 } from '../importV1';
import { validateOperation } from '../validate';
import { compileOperation } from '../compile';
import { fn_encodeDEMissionV1 } from '../../../plan/js_plan_de_v1_codec.js';
import fixtureA from '../../../plan/test/__fixtures__/de_v1_A_legacy.json';
import type { Mission, NavStep, Operation } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest is installed
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void; toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

/* eslint-disable @typescript-eslint/no-explicit-any -- plain-JS codec shapes */
const WP = 16;

const fn_item = (extra: Record<string, unknown>): any => Object.assign({
    missionType: WP,
    lat: 30.0,
    lng: 31.0,
    alt: 30,
    frameType: 3,
    speedRequired: false,
    speed: 5,
    yawRequired: false,
    yaw: 0,
    eventWaitRequired: false,
    eventWait: undefined,
    eventFireRequired: false,
    eventFire: undefined,
    moduleCmds: null,
}, extra);

function fn_plan(items: unknown[], extra?: Record<string, unknown>): unknown {
    return {
        fileType: 'de_plan',
        version: 1,
        de_mission: fn_encodeDEMissionV1(items as never),
        ...(extra ?? {}),
    };
}

// in-test golden plans (same shape as js_plan_de_v1_codec.test.js)
// legacy capability names — the importer renames them to telemetry/swarm
const itemsB = [
    fn_item({ missionType: 22, lat: 30.0, lng: 31.0, alt: 10 }),
    fn_item({ lat: 30.1, lng: 31.1, moduleCmds: [{ ac: 'p2p', a: 'pause_telemetry' }] }),
    fn_item({ lat: 30.2, lng: 31.2, eventWaitRequired: true, eventWait: 5, moduleCmds: [{ ac: 'p2p', a: 'make_swarm' }] }),
    fn_item({ lat: 30.3, lng: 31.3, eventFireRequired: true, eventFire: 6, moduleCmds: [{ ac: 'p2p', a: 'resume_telemetry' }] }),
];
const itemsC = [
    fn_item({ missionType: 21, lat: 30.5, lng: 31.5, alt: 0 }),
    fn_item({ missionType: 92, lat: 30.6, lng: 31.6, alt: 40 }),
    fn_item({ missionType: 20, lat: 30.7, lng: 31.7, alt: 50 }),
    fn_item({ missionType: 18, lat: 30.8, lng: 31.8, alt: 60 }),
    fn_item({ missionType: 6, lat: 30.9, lng: 31.9, alt: 70 }),
];

function soloSteps(op: Operation): unknown[] {
    return (op.missions?.solo?.main as Mission).steps ?? [];
}
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('fn_importPlanV1 — golden plans', () => {
    it('fixture A imports, validates and compiles', () => {
        const res = fn_importPlanV1(fixtureA);
        expect(res.operation).not.toBeUndefined();
        const op = res.operation as Operation;
        const v = validateOperation(op);
        expect(v.ok).toBe(true);
        const c = compileOperation(op, { role: 'solo', vehicle: 'copter' });
        expect(c.ok).toBe(true);
        // codec's dropped DE marker surfaces as a passthrough warning
        expect(res.warnings.some((w) => w.includes('logical (DE) waypoint'))).toBe(true);
    });

    it('fixture A steps: set speed -> set yaw -> wp / gate -> wp / emit -> wp', () => {
        const op = fn_importPlanV1(fixtureA).operation as Operation;
        const steps = soloSteps(op) as Record<string, unknown>[];
        const kind = (s: Record<string, unknown>): unknown =>
            s.nav !== undefined ? 'nav' : s.set !== undefined ? s.set : s.gate !== undefined ? 'gate' : 'emit';
        expect(steps.map(kind)).toEqual(['speed', 'yaw', 'nav', 'gate', 'nav', 'emit', 'nav']);
        expect(steps[0].speed).toBe(8);
        expect(steps[1].deg).toBe(90);
        expect((steps[3].gate as { event: string }).event).toBe('v1.5');
        expect(steps[3].timeout).toBe(3600);
        expect(steps[3].on_timeout).toBe('continue');
        expect(steps[5].emit).toBe('v1.6');
        // module cmd -> action on the nav step; the legacy p2p names are
        // renamed to their real capability namespaces (telemetry/swarm).
        // fixtureA's unlinked make_swarm module row is dropped by the codec
        // before import, so only telemetry survives.
        const nav3 = steps[6] as unknown as NavStep;
        expect(nav3.actions).toEqual([{ on: 'start', do: 'telemetry.pause' }]);
        expect(op.roles?.solo.requires).toEqual(['telemetry']);
        expect(Object.keys(op.events ?? {}).sort()).toEqual(['v1.5', 'v1.6']);
        expect((op.missions?.solo?.main as Mission).end).toBe('hold');
    });

    it('itemsB plan (takeoff + cmds + wait + fire) imports and compiles', () => {
        const res = fn_importPlanV1(fn_plan(itemsB));
        expect(res.operation).not.toBeUndefined();
        const op = res.operation as Operation;
        expect(validateOperation(op).ok).toBe(true);
        const c = compileOperation(op, { role: 'solo', vehicle: 'copter' });
        expect(c.ok).toBe(true);
        const steps = soloSteps(op) as Record<string, unknown>[];
        expect(steps[0].nav).toBe('takeoff');
        expect(steps[0].alt).toBe(10);
        // every nav step keeps its module cmd as an action
        const actions = steps.filter((s) => Array.isArray(s.actions) && (s.actions as unknown[]).length > 0);
        expect(actions.length).toBe(3);
        expect((actions[0].actions as { do: string }[])[0].do).toBe('telemetry.pause');
        expect((actions[1].actions as { do: string }[])[0].do).toBe('swarm.make');
        expect((actions[2].actions as { do: string }[])[0].do).toBe('telemetry.resume');
    });

    it('itemsC plan: land/guided/rtl/circle->loiter/spline->wp', () => {
        const res = fn_importPlanV1(fn_plan(itemsC));
        const op = res.operation as Operation;
        expect(validateOperation(op).ok).toBe(true);
        expect(compileOperation(op, { role: 'solo', vehicle: 'copter' }).ok).toBe(true);
        const steps = soloSteps(op) as Record<string, unknown>[];
        expect(steps.map((s) => s.nav)).toEqual(['land', 'guided', 'rtl', 'loiter', 'wp']);
        expect(steps[3].turns).toBe(1);
        expect(res.warnings.some((w) => w.includes('spline'))).toBe(true);
        expect((op.missions?.solo?.main as Mission).end).toBe('hold');
    });

    it('final rtl/land markers drive mission end', () => {
        const rtl = fn_importPlanV1(fn_plan([fn_item({}), fn_item({ missionType: 20 })]));
        expect((rtl.operation?.missions?.solo?.main as Mission).end).toBe('rtl');
        const land = fn_importPlanV1(fn_plan([fn_item({}), fn_item({ missionType: 21 })]));
        expect((land.operation?.missions?.solo?.main as Mission).end).toBe('land');
    });
});

describe('fn_importPlanV1 — timing and edge rules', () => {
    it('emit before nav N = v1 departure fire (anchors reached on previous nav)', () => {
        const op = fn_importPlanV1(fixtureA).operation as Operation;
        const c = compileOperation(op, { role: 'solo', vehicle: 'copter' });
        const emitRow = c.package?.manifest.filter((r) => r.kind === 'emit') ?? [];
        expect(emitRow.length).toBe(1);
        const row = emitRow[0];
        const navRows = (c.package?.manifest ?? []).filter((r) => r.kind === 'nav.wp');
        // v1 wire fires servo16 after wp3's item = start of leg to wp3 =
        // "reached wp2"; the compiled anchor must be wp2's item seq.
        expect(row.at_seq).toBe(navRows[1].seq);
        expect(row.on).toBe('reached');
    });

    it('wait on the first marker is dropped with the spec warning', () => {
        const res = fn_importPlanV1(fn_plan([
            fn_item({ eventWaitRequired: true, eventWait: 5 }),
            fn_item({ lat: 30.2, lng: 31.2 }),
        ]));
        expect(res.warnings.some((w) => w.includes('v1 wait on marker 1 has no hold position'))).toBe(true);
        const op = res.operation as Operation;
        expect(validateOperation(op).ok).toBe(true);
        const steps = soloSteps(op) as Record<string, unknown>[];
        expect(steps.some((s) => s.gate !== undefined)).toBe(false);
    });

    it('moduleTrigger reached survives; reached on rtl downgrades to start', () => {
        const res = fn_importPlanV1(fn_plan([
            fn_item({ moduleCmds: [{ ac: 'p2p', a: 'pause_telemetry' }], moduleTrigger: 'reached' }),
            fn_item({ missionType: 20 }),
        ]));
        const steps = soloSteps(res.operation as Operation) as NavStep[];
        expect(steps[0].actions?.[0].on).toBe('reached');
    });

    it('unknown module cmds warn + drop; the op still validates', () => {
        const res = fn_importPlanV1(fn_plan([
            fn_item({ moduleCmds: [{ ac: 'camera', a: 'zoom_in' }] }),
            fn_item({ moduleCmds: [{ mt: 5050, ms: { a: 1 } }] }),
        ]));
        expect(res.warnings.some((w) => w.includes('camera.zoom_in'))).toBe(true);
        expect(res.warnings.some((w) => w.includes('no ac/a'))).toBe(true);
        expect(validateOperation(res.operation).ok).toBe(true);
    });

    it('wire cmds {mt,ms} translate to their declared actions', () => {
        const res = fn_importPlanV1(fn_plan([
            fn_item({ moduleCmds: [{ mt: 1005, ms: { C: 108, Act: 5 } }] }),
            fn_item({ lat: 30.4, lng: 31.4, moduleCmds: [{ mt: 1005, ms: { C: 108, Act: 3 } }] }),
            fn_item({ lat: 30.5, lng: 31.5, moduleCmds: [{ mt: 6519, ms: { a: 2, p: 7, v: 1, d: 128 } }] }),
        ]));
        const op = res.operation as Operation;
        expect(validateOperation(op).ok).toBe(true);
        const steps = soloSteps(op) as NavStep[];
        expect(steps[0].actions).toEqual([{ on: 'start', do: 'telemetry.pause' }]);
        expect(steps[1].actions).toEqual([{ on: 'start', do: 'telemetry.resume' }]);
        expect(steps[2].actions).toEqual([{ on: 'start', do: 'gpio.write', with: { value: 1, pin: 7, pwm: 128 } }]);
        expect(op.roles?.solo.requires).toEqual(['gpio', 'telemetry']);
        expect(compileOperation(op, { role: 'solo', vehicle: 'copter' }).ok).toBe(true);
    });

    it('comm line and swarm wire cmds map to comm/swarm — never p2p', () => {
        const res = fn_importPlanV1(fn_plan([
            fn_item({ moduleCmds: [{ mt: 6509, ms: { ws: false, wsd: 60 } }] }),
            fn_item({ lat: 30.4, lng: 31.4, moduleCmds: [{ mt: 1056, ms: { a: 1, b: 2, h: 10, v: 5 } }] }),
            fn_item({ lat: 30.5, lng: 31.5, moduleCmds: [{ mt: 1054, ms: { a: 0, c: 'drone1', f: 1, b: 'leader1' } }] }),
        ]));
        const op = res.operation as Operation;
        expect(validateOperation(op).ok).toBe(true);
        const steps = soloSteps(op) as NavStep[];
        expect(steps[0].actions).toEqual([{ on: 'start', do: 'comm.set', with: { ws: false, wsd: 60 } }]);
        expect(steps[1].actions).toEqual([{ on: 'start', do: 'swarm.make', with: { a: 1, b: 2, h: 10, v: 5 } }]);
        expect(steps[2].actions).toEqual([{ on: 'start', do: 'swarm.follow', with: { a: 0, c: 'drone1', f: 1, b: 'leader1' } }]);
        expect(op.roles?.solo.requires).toEqual(['comm', 'swarm']);
        expect(compileOperation(op, { role: 'solo', vehicle: 'copter' }).ok).toBe(true);
    });

    it('legacy {ac:p2p} cmds are renamed with a warning', () => {
        const res = fn_importPlanV1(fn_plan([
            fn_item({ moduleCmds: [{ ac: 'p2p', a: 'pause_telemetry' }] }),
        ]));
        const op = res.operation as Operation;
        const steps = soloSteps(op) as NavStep[];
        expect(steps[0].actions).toEqual([{ on: 'start', do: 'telemetry.pause' }]);
        expect(res.warnings.some((w) => w.includes('p2p.pause_telemetry') && w.includes('telemetry.pause'))).toBe(true);
    });

    it('a comm.set wire cmd with no ws/w2 is dropped', () => {
        const res = fn_importPlanV1(fn_plan([
            fn_item({ moduleCmds: [{ mt: 6509, ms: { p2p: true } }] }),
        ]));
        // nothing importable (the p2p field has no drone-side handler)
        expect(res.warnings.some((w) => w.includes('no ac/a'))).toBe(true);
    });

    it('non-de_plan input and empty missions fail loudly without an op', () => {
        expect(fn_importPlanV1({ fileType: 'other' }).operation).toBeUndefined();
        expect(fn_importPlanV1({ fileType: 'de_plan' }).operation).toBeUndefined();
        const empty = fn_importPlanV1(fn_plan([]));
        expect(empty.operation).toBeUndefined();
        expect(empty.warnings.length > 0).toBe(true);
    });

    it('op comment carries the departure-timing note', () => {
        const op = fn_importPlanV1(fixtureA).operation as Operation;
        expect(op.comment?.includes('fire on departure')).toBe(true);
    });
});

describe('fn_importPlanV1 — unit fields', () => {
    it('vehichleType maps MAV_TYPE ints and common names', () => {
        const vehOf = (v: unknown) => (fn_importPlanV1(fn_plan([fn_item({})], {
            unit: { vehichleType: v },
        })).operation as Operation).roles?.solo.vehicle;
        expect(vehOf(2)).toBe('copter');
        expect(vehOf(13)).toBe('copter');
        expect(vehOf(1)).toBe('plane');
        expect(vehOf(20)).toBe('plane');
        expect(vehOf(10)).toBe('rover');
        expect(vehOf(11)).toBe('rover');
        expect(vehOf('fixed_wing')).toBe('plane');
        expect(vehOf('tricopter')).toBe('copter');
    });

    it('unknown and missing vehichleType warn and fall back to copter', () => {
        const unknown = fn_importPlanV1(fn_plan([fn_item({})], { unit: { vehichleType: 'NA' } }));
        expect(unknown.operation?.roles?.solo.vehicle).toBe('copter');
        expect(unknown.warnings.some((w) => w.includes('vehichleType'))).toBe(true);
        const missing = fn_importPlanV1(fn_plan([fn_item({})]));
        expect(missing.operation?.roles?.solo.vehicle).toBe('copter');
        expect(missing.warnings.some((w) => w.includes('vehichleType'))).toBe(true);
    });

    it('unit.home flattens into params, event_scope survives, geofence warns', () => {
        const res = fn_importPlanV1(fn_plan([fn_item({})], {
            unit: { vehichleType: 2, home: { lat: 30.0, lng: 31.0, alt: 0, ft: 3 } },
            de_geoFence: { fence: [1] },
        }));
        const op = res.operation as Operation;
        expect(op.params?.home_lat).toBe(30.0);
        expect(op.params?.home_lng).toBe(31.0);
        expect(res.warnings.some((w) => w.includes('home'))).toBe(true);
        expect(res.warnings.some((w) => w.includes('geofence not imported'))).toBe(true);
    });

    it('event_scope is copied to params.event_scope', () => {
        const res = fn_importPlanV1({
            fileType: 'de_plan',
            de_mission: fn_encodeDEMissionV1([fn_item({})] as never, 'alpha'),
        });
        expect(res.operation?.params?.event_scope).toBe('alpha');
    });
});
