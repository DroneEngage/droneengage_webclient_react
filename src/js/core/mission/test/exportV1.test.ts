/**
 * TASK-07 — exportV1.test.ts
 *
 * Lossy-but-loud v2 -> de_plan v1 export: supported steps flatten to codec
 * items (fn_encodeDEMissionV1 owns the wire format), every dropped semantic
 * warns, out-of-range v1.<int> events are errors, and
 * export(import(plan)) reproduces the golden wire bytes.
 */
import { fn_exportPlanV1 } from '../exportV1';
import { fn_importPlanV1 } from '../importV1';
import { fn_planHash } from '../../../plan/js_plan_hash.js';
import { fn_encodeDEMissionV1, fn_decodeDEMissionV1 } from '../../../plan/js_plan_de_v1_codec.js';
import fixtureA from '../../../plan/test/__fixtures__/de_v1_A_legacy.json';
import type { Mission, Operation } from '../types';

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

/* eslint-disable @typescript-eslint/no-explicit-any -- test op builders */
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

const itemsB = [
    fn_item({ missionType: 22, lat: 30.0, lng: 31.0, alt: 10 }),
    fn_item({ lat: 30.1, lng: 31.1, moduleCmds: [{ ac: 'telemetry', a: 'pause' }] }),
    fn_item({ lat: 30.2, lng: 31.2, eventWaitRequired: true, eventWait: 5, moduleCmds: [{ ac: 'swarm', a: 'make' }] }),
    fn_item({ lat: 30.3, lng: 31.3, eventFireRequired: true, eventFire: 6, moduleCmds: [{ ac: 'telemetry', a: 'resume' }] }),
];

function fn_plan(items: unknown[]): unknown {
    return { fileType: 'de_plan', version: 1, de_mission: fn_encodeDEMissionV1(items as never) };
}

/** minimal valid op: role solo, mission library <missions>. */
function opWith(missions: Record<string, unknown>, extra?: Record<string, unknown>): unknown {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 't',
        roles: { solo: { count: 1, requires: ['telemetry'] } },
        events: { 'ev.one': {} },
        missions: { solo: missions },
        ...(extra ?? {}),
    };
}

const BIND = { role: 'solo', vehicle: 'copter' as const };

interface DeMission { mav_waypoints: unknown[]; modules: unknown[]; event_scope?: string }
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('fn_exportPlanV1 — golden round trip', () => {
    it('export(import(fixtureA)) reproduces the decodable wire bytes', () => {
        const op = fn_importPlanV1(fixtureA).operation as Operation;
        const res = fn_exportPlanV1(op, BIND);
        expect(res.errors).toEqual([]);
        expect(res.plan).not.toBeUndefined();
        // the DE marker module row is unrepresentable — the honest
        // expectation is the codec-normalized form of the source file.
        // Legacy {ac:'p2p'} cmds are renamed on import, so normalize the
        // expected module rows the same way before re-encoding.
        const RENAME: Record<string, [string, string]> = {
            'p2p.pause_telemetry': ['telemetry', 'pause'],
            'p2p.resume_telemetry': ['telemetry', 'resume'],
            'p2p.make_swarm': ['swarm', 'make'],
        };
        const items = fn_decodeDEMissionV1(fixtureA.de_mission).items;
        for (const item of items) {
            for (const c of (item.moduleCmds ?? []) as Record<string, unknown>[]) {
                const r = RENAME[`${c.ac}.${c.a}`];
                if (r !== undefined) { c.ac = r[0]; c.a = r[1]; }
            }
        }
        const norm = fn_encodeDEMissionV1(items) as DeMission;
        const out = res.plan?.de_mission as DeMission;
        expect(out.mav_waypoints).toEqual(norm.mav_waypoints);
        expect(out.modules).toEqual(norm.modules);
    });

    it('export(import(itemsB)) reproduces mav_waypoints, modules and ls links', () => {
        const doc = fn_plan(itemsB);
        const op = fn_importPlanV1(doc).operation as Operation;
        const res = fn_exportPlanV1(op, BIND);
        expect(res.errors).toEqual([]);
        const expected = fn_encodeDEMissionV1(itemsB as never) as DeMission;
        const out = res.plan?.de_mission as DeMission;
        expect(out.mav_waypoints).toEqual(expected.mav_waypoints);
        expect(out.modules).toEqual(expected.modules);
    });

    it('import -> export -> import preserves waits, fires and cmds', () => {
        const doc = fn_plan(itemsB);
        const op1 = fn_importPlanV1(doc).operation as Operation;
        const plan = fn_exportPlanV1(op1, BIND).plan;
        const op2 = fn_importPlanV1(plan).operation as Operation;
        const s1 = (op1.missions?.solo?.main as Mission).steps;
        const s2 = (op2.missions?.solo?.main as Mission).steps;
        expect(s2).toEqual(s1);
    });

    it('moduleTrigger reached round-trips through actions[].on', () => {
        const doc = fn_plan([fn_item({
            moduleCmds: [{ ac: 'telemetry', a: 'pause' }],
            moduleTrigger: 'reached',
        })]);
        const op = fn_importPlanV1(doc).operation as Operation;
        const res = fn_exportPlanV1(op, BIND);
        const out = res.plan?.de_mission as DeMission;
        expect(out.modules).toEqual([
            { c: [{ ac: 'telemetry', a: 'pause' }], ls: '1', tr: 'reached' },
        ]);
    });

    it('exported plan decodes under fn_decodeDEMissionV1 and hashes correctly', () => {
        const doc = fn_plan(itemsB);
        const op = fn_importPlanV1(doc).operation as Operation;
        const plan = fn_exportPlanV1(op, BIND).plan;
        const decoded = fn_decodeDEMissionV1(plan?.de_mission) as { items: unknown[]; warnings: string[] };
        expect(decoded.warnings).toEqual([]);
        expect(decoded.items.length).toBe(4);
        const rest = Object.assign({}, plan);
        delete rest.plan_hash;
        expect(plan?.plan_hash).toBe(fn_planHash(rest));
    });
});

describe('fn_exportPlanV1 — lossy warnings', () => {
    it('non-v1 emit, rtl-timeout gate, second mission and branch all warn', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] },
                    { id: 's2', emit: 'ev.one' },
                    { id: 's3', gate: { event: 'v1.5' }, timeout: 3600, on_timeout: 'rtl' },
                    { id: 's4', nav: 'wp', pos: [30.2, 31.2, 30] },
                ],
            },
            m2: {
                trigger: 'manual', end: 'hold',
                steps: [
                    { id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] },
                    { id: 's2', branch: { if_event: 'ev.one', then: 'm1' }, timeout: 60, on_timeout: 'rtl' },
                ],
            },
        });
        const res = fn_exportPlanV1(op, BIND);
        expect(res.plan).not.toBeUndefined();
        expect(res.warnings.some((w) => w.includes("emit 'ev.one'"))).toBe(true);
        expect(res.warnings.some((w) => w.includes("on_timeout 'rtl'"))).toBe(true);
        expect(res.warnings.some((w) => w.includes("mission 'm2' dropped"))).toBe(true);
        // branch lives in m2 which is dropped — its own warning too
        expect(res.warnings.some((w) => w.includes('v1 supports one mission'))).toBe(true);
    });

    it('a branch in the exported mission warns and drops', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] },
                    { id: 's2', branch: { if_event: 'v1.3', then: 'm1' }, timeout: 60, on_timeout: 'rtl' },
                ],
            },
        });
        const res = fn_exportPlanV1(op, BIND);
        expect(res.plan).not.toBeUndefined();
        expect(res.warnings.some((w) => w.includes("branch step 's2' dropped"))).toBe(true);
    });

    it('out-of-range v1.<int> events are errors, not warnings', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] },
                    { id: 's2', emit: 'v1.300' },
                    { id: 's3', nav: 'wp', pos: [30.2, 31.2, 30] },
                ],
            },
        });
        const res = fn_exportPlanV1(op, BIND);
        expect(res.plan).toBeUndefined();
        expect(res.errors.some((e) => e.includes('v1.300'))).toBe(true);
    });

    it('gate timeout!=3600, gate pos and adjacent ambiguities warn (first wins)', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] },
                    { id: 's2', gate: { event: 'v1.5' }, timeout: 30, on_timeout: 'continue', pos: [30.0, 31.0] },
                    { id: 's3', gate: { event: 'v1.7' }, timeout: 3600, on_timeout: 'continue' },
                    { id: 's4', emit: 'v1.3' },
                    { id: 's5', emit: 'v1.4' },
                    { id: 's6', nav: 'wp', pos: [30.2, 31.2, 30] },
                ],
            },
        });
        const res = fn_exportPlanV1(op, BIND);
        expect(res.errors).toEqual([]);
        expect(res.warnings.some((w) => w.includes('timeout 30'))).toBe(true);
        expect(res.warnings.some((w) => w.includes('pos/radius'))).toBe(true);
        expect(res.warnings.some((w) => w.includes("'s3'") && w.includes('already applies'))).toBe(true);
        expect(res.warnings.some((w) => w.includes("'s5'") && w.includes('already applies'))).toBe(true);
        const out = res.plan?.de_mission as DeMission;
        // the first gate won: servo15 carries 5, not 7
        const servos = (out.mav_waypoints as { c: number; mv: number[] }[]).filter((it) => it.c === 183);
        expect(servos[0].mv[1]).toBe(5);
        // one wait + one fire servo total
        expect(servos.length).toBe(2);
    });

    it('handlers, phases, foreign roles and trailing directives warn', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] },
                    { id: 's2', emit: 'v1.9' },
                ],
            },
        }, { handlers: { comm_lost: 'rtl' }, phases: [{ id: 'p1', missions: ['m1'] }] });
        (op as { roles: Record<string, unknown> }).roles.backup = { count: 1 };
        const res = fn_exportPlanV1(op, BIND);
        expect(res.warnings.some((w) => w.includes('handlers dropped'))).toBe(true);
        expect(res.warnings.some((w) => w.includes('phases dropped'))).toBe(true);
        expect(res.warnings.some((w) => w.includes("role 'backup' dropped"))).toBe(true);
        expect(res.warnings.some((w) => w.includes("'s2'") && w.includes('no following nav'))).toBe(true);
    });

    it('mission selection: single non-op.start mission exports; invalid op errors', () => {
        const single = opWith({
            only: { trigger: 'manual', end: 'hold', steps: [{ id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] }] },
        });
        const res = fn_exportPlanV1(single, BIND);
        expect(res.plan).not.toBeUndefined();
        const bad = fn_exportPlanV1({ fileType: 'de_operation', schema: 'de.operation/2' }, BIND);
        expect(bad.plan).toBeUndefined();
        expect(bad.errors.length > 0).toBe(true);
    });
});

describe('fn_exportPlanV1 — sensor missions and the static binding (SU-01)', () => {
    it('a static binding is an error — never degrades to a copter upload', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [{ id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] }],
            },
        });
        const res = fn_exportPlanV1(op, { role: 'solo', vehicle: 'static' });
        expect(res.plan).toBeUndefined();
        expect(res.errors).toEqual(['sensor missions have no v1 form']);
    });

    it('a sensor-only library is an error on any binding', () => {
        const op = opWith({
            watch: {
                trigger: 'manual', end: 'hold',
                steps: [{ id: 'a', do: 'camera.capture' }],
            },
        });
        const res = fn_exportPlanV1(op, BIND);
        expect(res.plan).toBeUndefined();
        expect(res.errors).toEqual(['sensor missions have no v1 form']);
    });

    it('a hybrid library exports its flight mission and warns the sensor one dropped', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [{ id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] }],
            },
            watch: {
                trigger: 'manual', end: 'hold',
                steps: [{ id: 'a', do: 'camera.capture' }],
            },
        });
        const res = fn_exportPlanV1(op, BIND);
        expect(res.plan).not.toBeUndefined();
        expect(res.warnings.some((w) => w.includes("mission 'watch' dropped")
            && w.includes('sensor missions have no v1 form'))).toBe(true);
    });
});

describe('fn_exportPlanV1 — op fences to de_geoFence (P4A-12)', () => {
    it('all op fences land in de_geoFence in v1 wire form (v1 has no roles)', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [{ id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] }],
            },
        }, {
            fences: [
                { id: 'zone', shape: 'polygon', keep: 'outside', hard: true, points: [[1, 2], [3, 4], [5, 6]], roles: ['other'] },
                { id: 'loop', shape: 'circle', keep: 'inside', hard: false, center: [10, 20], radius_m: 50 },
            ],
        });
        (op as { roles: Record<string, unknown> }).roles.other = { count: 1 };
        const res = fn_exportPlanV1(op, BIND);
        expect(res.errors).toEqual([]);
        expect(res.plan?.de_geoFence).toEqual([
            { n: 'zone', a: 1, o: 1, r: 0, t: 2, c: 3, '0': { a: 1, g: 2 }, '1': { a: 3, g: 4 }, '2': { a: 5, g: 6 } },
            { n: 'loop', a: 0, o: 0, r: 50, t: 3, c: 1, '0': { a: 10, g: 20 } },
        ]);
    });

    it('no fences exports an empty de_geoFence', () => {
        const op = opWith({
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [{ id: 's1', nav: 'wp', pos: [30.0, 31.0, 30] }],
            },
        });
        const res = fn_exportPlanV1(op, BIND);
        expect(res.errors).toEqual([]);
        expect(res.plan?.de_geoFence).toEqual([]);
    });
});
