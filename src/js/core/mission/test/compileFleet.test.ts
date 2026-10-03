/**
 * TASK-P4A-02 — compileFleet.test.ts
 *
 * Fleet/package additions: `op_hash` on every package, `fleet` metadata
 * (roles/phases/end/event_ttl), the de.package/2.2 selection rule (iff
 * `fleet` is present), the `fleet:true` compiler option, condition-gate
 * normalization into `cond` (manifest gate.hold rows AND sensor gate
 * steps), and the arrive_at leg_m/leg_speed computation.
 */
import { compileOperation, CompileResult } from '../compile';
import { fn_opHash } from '../packageHash';
import type { ManifestRow, Package, SensorMissionSegment } from '../types';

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
    toBeGreaterThan(expected: number): void;
    toBeCloseTo(expected: number, digits?: number): void;
    toContain(expected: unknown): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void; toBeUndefined(): void };
    stringContaining(needle: string): void;
};
/* eslint-enable no-unused-vars */

/** A legacy Phase-2 shape: one role, one flight mission, plain steps. */
const LEGACY_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'legacy',
    roles: { r: { count: 1 } },
    events: { 'ev.one': {} },
    missions: {
        r: {
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 10 },
                    { id: 'w', nav: 'wp', pos: [30, 31, 50] },
                ],
                end: 'hold',
            },
        },
    },
};

/** Multi-role fleet op: a barrier gate over two roles. */
const FLEET_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'fleet_t',
    roles: {
        r: { count: { min: 1, max: 3 } },
        aux: { count: 2 },
    },
    events: { 'ev.one': {}, 'ev.two': { ttl_s: 60 } },
    missions: {
        r: {
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 10 },
                    { id: 'w', nav: 'wp', pos: [30, 31, 50] },
                    {
                        id: 'g',
                        gate: { all_of: [{ event: 'ev.two', from: 'aux', n: 'all' }, 'ev.one'] },
                        timeout: 600,
                        on_timeout: 'rtl',
                    },
                    { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] },
                ],
                end: 'hold',
            },
        },
        aux: {
            stage: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 10 },
                    { id: 'w', nav: 'wp', pos: [30.2, 31.2, 50] },
                    { id: 'e', emit: 'ev.two' },
                ],
                end: 'hold',
            },
        },
    },
    phases: [{ id: 'go', missions: ['m1'], enter_on: 'ev.one' }],
    end: { on: 'ev.two', then: { r: 'rtl', aux: 'land' } },
};

function compile(op: unknown, role = 'r', vehicle: 'copter' | 'plane' | 'rover' | 'static' = 'copter',
    opts?: { fleet?: boolean }): CompileResult {
    return compileOperation(op, { role, vehicle }, opts);
}

function holdRow(res: CompileResult): ManifestRow | undefined {
    return res.package?.manifest.find((r) => r.kind === 'gate.hold');
}

/* ------------------------------------------------------------------ *
 *  op_hash                                                             *
 * ------------------------------------------------------------------ */

describe('P4A-02 op_hash', () => {
    it('is present on every package and equals fn_opHash of the op', () => {
        const res = compile(LEGACY_OP);
        expect(res.ok).toBe(true);
        expect(res.package?.op_hash).toBe(fn_opHash(LEGACY_OP));
        expect(res.package?.op_hash).toContain('sha256:');
    });

    it('is stable across compiles and differs when the op changes', () => {
        const a = compile(LEGACY_OP);
        const b = compile(JSON.parse(JSON.stringify(LEGACY_OP)));
        expect(a.package?.op_hash).toBe(b.package?.op_hash);
        const other = JSON.parse(JSON.stringify(LEGACY_OP));
        other.comment = 'a different doc -> a different op_hash';
        const c = compile(other);
        expect(c.package?.op_hash).not.toBe(a.package?.op_hash);
    });

    it('participates in the package hash (hash changes with the op)', () => {
        const a = compile(LEGACY_OP);
        const other = JSON.parse(JSON.stringify(LEGACY_OP));
        other.comment = 'same fc_items, different op';
        const c = compile(other);
        // identical fc_items/manifest, but op_hash differs -> hash differs
        expect(a.package?.fc_items).toEqual(c.package?.fc_items);
        expect(a.package?.hash).not.toBe(c.package?.hash);
    });
});

/* ------------------------------------------------------------------ *
 *  fleet metadata + de.package/2.2                                     *
 * ------------------------------------------------------------------ */

describe('P4A-02 fleet metadata and schema version', () => {
    it('a legacy single-role package carries no fleet and stays de.package/2', () => {
        const res = compile(LEGACY_OP);
        expect(res.ok).toBe(true);
        expect(res.package?.fleet).toBeUndefined();
        expect(res.package?.schema).toBe('de.package/2');
    });

    it('a single-role sensor package stays de.package/2.1 with no fleet', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.missions.r.watch = {
            trigger: 'manual',
            steps: [{ id: 'g', gate: { event: 'ev.one' }, timeout: 5, on_timeout: 'continue' }],
            end: 'hold',
        };
        const res = compile(op);
        expect(res.ok).toBe(true);
        expect(res.package?.schema).toBe('de.package/2.1');
        expect(res.package?.fleet).toBeUndefined();
    });

    it('a multi-role op carries fleet -> de.package/2.2', () => {
        const res = compile(FLEET_OP);
        expect(res.ok).toBe(true);
        const pkg = res.package as Package;
        expect(pkg.schema).toBe('de.package/2.2');
        expect(pkg.fleet).toEqual({
            roles: { r: { count: { min: 1, max: 3 } }, aux: { count: 2 } },
            phases: [{ id: 'go', enter_on: 'ev.one' }],
            end: { on: ['ev.two'], then: { r: 'rtl', aux: 'land' } },
            event_ttl: { 'ev.one': 300, 'ev.two': 60 },
        });
    });

    it('a single-role op using a Phase 4A feature carries fleet -> 2.2', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.missions.r.m1.steps.push({
            id: 'g', gate: { time_at: { after_start_s: 300 } }, timeout: 7200, on_timeout: 'rtl',
        });
        const res = compile(op);
        expect(res.ok).toBe(true);
        expect(res.package?.schema).toBe('de.package/2.2');
        expect(res.package?.fleet?.roles).toEqual({ r: { count: 1 } });
        expect(res.package?.fleet?.phases).toEqual([]);
        expect(res.package?.fleet?.end).toBeUndefined();
    });

    it('the fleet:true option forces fleet on a legacy op (P4A-09)', () => {
        const res = compile(LEGACY_OP, 'r', 'copter', { fleet: true });
        expect(res.ok).toBe(true);
        expect(res.package?.schema).toBe('de.package/2.2');
        expect(res.package?.fleet?.roles).toEqual({ r: { count: 1 } });
    });

    it('peer_lost and handlers pass through to the package', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.handlers = { peer_lost: 'hold_gates' };
        const res = compile(op);
        expect(res.ok).toBe(true);
        expect(res.package?.handlers).toEqual({ peer_lost: 'hold_gates' });
    });
});

/* ------------------------------------------------------------------ *
 *  condition gates -> gate.hold cond                                   *
 * ------------------------------------------------------------------ */

describe('P4A-02 condition gate compilation', () => {
    it('all_of normalizes to cond; event terms collect into pkg.events', () => {
        const res = compile(FLEET_OP);
        expect(res.ok).toBe(true);
        expect(holdRow(res)).toEqual({
            seq: 3, mission: 'm1', step: 'g', kind: 'gate.hold',
            cond: { all_of: [{ event: 'ev.two', from: 'aux', n: 'all' }, 'ev.one'] },
            timeout: 600, on_timeout: 'rtl', release: 5,
        });
        // the condition's declared events flow into the package event set
        expect(res.package?.events).toEqual({
            'ev.one': {},
            'ev.two': { ttl_s: 60 },
        });
    });

    it('the simple {event} form keeps event (Phase 2 P2-06 shape)', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.missions.r.m1.steps.push(
            { id: 'g', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'continue' },
            { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] },
        );
        const res = compile(op);
        expect(res.ok).toBe(true);
        expect(holdRow(res)).toEqual({
            seq: 3, mission: 'm1', step: 'g', kind: 'gate.hold',
            event: 'ev.one', timeout: 60, on_timeout: 'continue', release: 4,
        });
    });

    it('time_at normalizes to cond.time_at (relative and absolute)', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.missions.r.m1.steps.push(
            { id: 'g', gate: { time_at: { after_start_s: 300 } }, timeout: 7200, on_timeout: 'rtl' },
            { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] },
        );
        const res = compile(op);
        expect(res.ok).toBe(true);
        expect(holdRow(res)?.cond).toEqual({ time_at: { after_start_s: 300 } });
    });

    it('arrive_at writes leg_m (gate -> next nav) and leg_speed (last set speed)', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.missions.r.m1.steps.push(
            { id: 's', set: 'speed', speed: 12 },
            { id: 'g', gate: { arrive_at: { at_ms: 1727431260000 } }, timeout: 3600, on_timeout: 'continue' },
            { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] },
        );
        const res = compile(op);
        expect(res.ok).toBe(true);
        const row = holdRow(res);
        expect(row?.cond).toEqual({ arrive_at: { at_ms: 1727431260000 } });
        // gate holds at the w waypoint [30,31]; leg to [30.1,31.1] ~14.2 km
        expect(row?.leg_m as number).toBeGreaterThan(14000);
        expect(row?.leg_speed).toBe(12);
    });

    it('arrive_at leg_speed takes a set speed between the gate and its target nav', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.missions.r.m1.steps.push(
            { id: 's1', set: 'speed', speed: 8 },
            { id: 'g', gate: { arrive_at: { after_start_s: 600 } }, timeout: 7200, on_timeout: 'continue' },
            { id: 's2', set: 'speed', speed: 20 },
            { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] },
        );
        const res = compile(op);
        expect(res.ok).toBe(true);
        expect(holdRow(res)?.leg_speed).toBe(20);
    });

    it('a sys.* fleet event reference alone makes the package fleet (2.2)', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.missions.r.m1.steps.push(
            { id: 'g', gate: { event: 'sys.target_new' }, timeout: 600, on_timeout: 'rtl' },
            { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] },
        );
        const res = compile(op);
        expect(res.ok).toBe(true);
        expect(res.package?.schema).toBe('de.package/2.2');
        expect(res.package?.fleet).toBeDefined();
    });

    it('arrive_at leg_speed is null without a preceding set speed', () => {
        const op = JSON.parse(JSON.stringify(LEGACY_OP));
        op.missions.r.m1.steps.push(
            { id: 'g', gate: { arrive_at: { after_start_s: 600 } }, timeout: 7200, on_timeout: 'continue' },
            { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] },
        );
        const res = compile(op);
        expect(res.ok).toBe(true);
        expect(holdRow(res)?.leg_speed).toBe(null);
    });
});

/* ------------------------------------------------------------------ *
 *  sensor gate steps gain cond (SU-02 keeps `event`)                   *
 * ------------------------------------------------------------------ */

describe('P4A-02 sensor condition gates', () => {
    function sensorOp(gate: Record<string, unknown>): unknown {
        return {
            fileType: 'de_operation',
            schema: 'de.operation/2',
            op: 'sense_t',
            roles: { r: { count: 1 } },
            events: { 'ev.one': {}, 'ev.two': {} },
            missions: {
                r: {
                    watch: {
                        trigger: 'op.start',
                        steps: [{ id: 'g', gate, timeout: 5, on_timeout: 'continue' }],
                        end: 'hold',
                    },
                },
            },
        };
    }

    it('a simple sensor gate keeps event; a condition gate gets cond', () => {
        const simple = compile(sensorOp({ event: 'ev.one' }));
        expect(simple.ok).toBe(true);
        const sm = (simple.package as Package).missions.watch as SensorMissionSegment;
        expect(sm.steps[0]).toEqual({ id: 'g', k: 'gate', event: 'ev.one', timeout: 5, on_timeout: 'continue' });

        const cond = compile(sensorOp({ any_of: ['ev.one', { event: 'ev.two', from: 'r', n: 1 }] }));
        expect(cond.ok).toBe(true);
        const cm = (cond.package as Package).missions.watch as SensorMissionSegment;
        expect(cm.steps[0]).toEqual({
            id: 'g', k: 'gate',
            cond: { any_of: ['ev.one', { event: 'ev.two', from: 'r', n: 1 }] },
            timeout: 5, on_timeout: 'continue',
        });
        // the package is single-role but uses a Phase 4A feature -> 2.2
        expect(cond.package?.schema).toBe('de.package/2.2');
        // the condition's declared events join the package event set
        expect(cond.package?.events).toEqual({ 'ev.one': {}, 'ev.two': {} });
    });
});
/* ------------------------------------------------------------------ *
 *  P4A-08 — event_targets + world_model ride the fleet block           *
 * ------------------------------------------------------------------ */

describe('P4A-08 fleet event_targets / world_model', () => {
    function detectOp(): unknown {
        return {
            fileType: 'de_operation',
            schema: 'de.operation/2',
            op: 'detect_t',
            roles: { spotter: { count: 1 }, striker: { count: 1 } },
            world_model: { merge_min_m: 40, min_unc_m: 5 },
            events: {
                'detect.hit': { target: 'veh', payload: { pos: 'geo', conf: 'number' } },
                'ev.ping': {},
            },
            missions: {
                spotter: {
                    scan: {
                        trigger: 'op.start',
                        steps: [{ id: 'e', emit: 'detect.hit' }],
                        end: 'hold',
                    },
                },
                striker: {
                    hit: {
                        trigger: 'op.start',
                        steps: [{ id: 't', nav: 'takeoff', alt: 10 },
                                { id: 'w', nav: 'wp', pos: [30, 31, 50] }],
                        end: 'hold',
                    },
                },
            },
        };
    }

    it('every target decl lands in fleet.event_targets on every role, not pkg.events', () => {
        // the striker never references detect.hit - it must still learn
        // its class to fuse the spotter's detections
        const res = compile(detectOp(), 'striker');
        expect(res.ok).toBe(true);
        expect(res.package?.schema).toBe('de.package/2.2');
        expect(res.package?.fleet?.event_targets).toEqual({ 'detect.hit': 'veh' });
        expect(res.package?.fleet?.wm_merge_min_m).toBe(40);
        expect(res.package?.fleet?.wm_min_unc_m).toBe(5);
        expect(res.package?.events['detect.hit']).toBeUndefined();

        const spot = compile(detectOp(), 'spotter');
        expect(spot.package?.fleet?.event_targets).toEqual({ 'detect.hit': 'veh' });
        expect(spot.package?.events['detect.hit']).toBeDefined();
    });

    it('no world_model -> no wm keys; no targets -> no event_targets', () => {
        const res = compile(FLEET_OP);
        expect(res.ok).toBe(true);
        expect(res.package?.fleet?.event_targets).toBeUndefined();
        expect(res.package?.fleet?.wm_merge_min_m).toBeUndefined();
        expect(res.package?.fleet?.wm_min_unc_m).toBeUndefined();
    });
});
