/**
 * SU-01 — compileSensor.test.ts
 *
 * Sensor missions compile to supervisor step lists — never to FC items or
 * manifest rows — and flip the package schema to de.package/2.1. Covers the
 * SensorMissionSegment shape (steps, claims, on_exit, end_state,
 * repeat_min_s), cross-lane branch targets, the static binding, requires
 * merging and the empty FC tables of a static package.
 */
import { compileOperation, CompileResult, RoleBinding } from '../compile';
import type { SensorMissionSegment, SensorStep } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toBeUndefined(): void;
    toContain(expected: unknown): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void; toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

/**
 * The README example verbatim: an SDR mast that scans, waits for a signal,
 * reports and repeats. Compiled for a static binding it produces no FC
 * tables at all.
 */
const SDR_MAST_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'rf_watch',
    roles: { sdr_mast: { count: 1, vehicle: 'static', requires: ['sdr'] } },
    events: {
        'phone.signal': { payload: { pos: 'geo', rssi_dbm: 'number' } },
        'sdr.signal': {},
    },
    missions: {
        sdr_mast: {
            watch_rf: {
                trigger: 'op.start',
                steps: [
                    {
                        id: 'scan', do: 'sdr.scan',
                        with: { f_start: 868000000, f_end: 870000000 },
                        on_error: 'end',
                    },
                    { id: 'listen', gate: { event: 'sdr.signal' }, timeout: 600, on_timeout: 'end' },
                    { id: 'report', emit: 'phone.signal', payload_from: 'listen' },
                ],
                on_exit: [{ do: 'sdr.stop' }],
                end: 'repeat',
                repeat_min_s: 30,
            },
        },
    },
};

/** One role 'r' with a caller-supplied mission library. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opLib(missions: Record<string, unknown>, extra?: Record<string, unknown>): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 't',
        roles: { r: { count: 1 } },
        events: {
            'ev.one': {},
            'rf.hit': { payload: { pos: 'geo' } },
            'rf.found': {},
        },
        missions: { r: missions },
        ...(extra ?? {}),
    };
}

function compile(op: unknown, binding: RoleBinding): CompileResult {
    return compileOperation(op, binding);
}

/** narrow a package mission entry to its sensor shape (typing aid). */
function sensorEntry(res: CompileResult, mid: string): SensorMissionSegment | undefined {
    const m = res.package?.missions[mid];
    return (m !== undefined && 'sensor' in m) ? m : undefined;
}

/** A trivial manual sensor mission used by the lane/binding tests. */
const SENSOR_MISSION = {
    trigger: 'manual',
    steps: [{ id: 'a', do: 'camera.capture' }],
    end: 'hold',
};

describe('sensor mission package shape', () => {
    it('the README SDR-mast example compiles for a static binding', () => {
        const res = compile(SDR_MAST_OP, { role: 'sdr_mast', vehicle: 'static' });
        expect(res.errors).toEqual([]);
        const pkg = res.package;
        expect(pkg?.schema).toBe('de.package/2.1');
        expect(pkg?.fc_items).toEqual([]);
        expect(pkg?.manifest).toEqual([]);
        expect(pkg?.requires).toEqual(['sdr']);
        // both declared events are used -> carried in the package
        expect(pkg?.events).toEqual({
            'phone.signal': { payload: { pos: 'geo', rssi_dbm: 'number' } },
            'sdr.signal': {},
        });
        const m = sensorEntry(res, 'watch_rf');
        expect(m).toEqual({
            trigger: { type: 'op.start' },
            priority: 0,
            sensor: true,
            end_state: 'repeat',
            repeat_min_s: 30,
            claims: ['sdr'],
            on_exit: [{ do: 'sdr.stop' }],
            steps: [
                {
                    id: 'scan', k: 'do', do: 'sdr.scan',
                    with: { f_start: 868000000, f_end: 870000000 },
                    timeout: 10, on_error: 'end',
                },
                { id: 'listen', k: 'gate', event: 'sdr.signal', timeout: 600, on_timeout: 'end' },
                { id: 'report', k: 'emit', event: 'phone.signal', payload_from: 'listen' },
            ],
        });
    });

    it('do steps keep explicit timeout/on_error; end hold drops repeat_min_s', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 'a', do: 'camera.capture', timeout: 25, on_error: 'continue' },
                    { id: 'b', do: 'gpio.write', with: { pin: 4, value: 1 } },
                ],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        const m = sensorEntry(res, 'm1');
        expect(m?.end_state).toBe('hold');
        expect(m !== undefined && 'repeat_min_s' in m).toBe(false);
        expect(m?.steps).toEqual([
            { id: 'a', k: 'do', do: 'camera.capture', timeout: 25, on_error: 'continue' },
            { id: 'b', k: 'do', do: 'gpio.write', with: { pin: 4, value: 1 }, timeout: 10, on_error: 'end' },
        ]);
        expect(m?.claims).toEqual(['camera', 'gpio']);
    });

    it('claims are the sorted unique namespaces of do steps and on_exit', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 'a', do: 'sdr.scan' },
                    { id: 'b', do: 'sdr.stop' },
                    { id: 'c', do: 'camera.capture' },
                ],
                on_exit: [{ do: 'gpio.write', with: { pin: 4, value: 0 } }, { do: 'camera.record', with: { on: false } }],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect(sensorEntry(res, 'm1')?.claims).toEqual(['camera', 'gpio', 'sdr']);
        expect(sensorEntry(res, 'm1')?.on_exit).toEqual([
            { do: 'gpio.write', with: { pin: 4, value: 0 } },
            { do: 'camera.record', with: { on: false } },
        ]);
    });

    it('sensor namespaces join requires alongside the role list', () => {
        const op = opLib({
            m1: {
                trigger: 'op.start',
                steps: [{ id: 'a', do: 'sdr.scan' }],
                end: 'hold',
            },
        });
        op.roles.r.requires = ['telemetry'];
        const res = compile(op, { role: 'r', vehicle: 'copter' });
        expect(res.package?.requires).toEqual(['telemetry', 'sdr']);
    });

    it('a sensor branch keeps mission names in then/else; else defaults to standby', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 'b', branch: { if_event: 'rf.hit', then: 'm2' }, timeout: 60, on_timeout: 'else' },
                ],
                end: 'hold',
            },
            m2: {
                trigger: 'manual',
                steps: [{ id: 'e', emit: 'rf.found' }],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        const steps = sensorEntry(res, 'm1')?.steps as SensorStep[];
        expect(steps).toEqual([
            { id: 'b', k: 'branch', event: 'rf.hit', timeout: 60, then: 'm2', else: 'standby' },
        ]);
        // an explicit else is kept verbatim
        const res2 = compile(opLib({
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 'b', branch: { if_event: 'rf.hit', then: 'm2', else: 'm2' }, timeout: 60, on_timeout: 'else' },
                ],
                end: 'hold',
            },
            m2: {
                trigger: 'manual',
                steps: [{ id: 'e', emit: 'rf.found' }],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect((sensorEntry(res2, 'm1')?.steps as SensorStep[])[0]).toEqual(
            { id: 'b', k: 'branch', event: 'rf.hit', timeout: 60, then: 'm2', else: 'm2' });
    });

    it('emit carries literal payload and payload_from verbatim', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 'g', gate: { event: 'rf.hit' }, timeout: 30, on_timeout: 'end' },
                    { id: 'e', emit: 'rf.found', payload: { conf: 1 }, payload_from: 'g' },
                ],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        expect((sensorEntry(res, 'm1')?.steps as SensorStep[])[1]).toEqual(
            { id: 'e', k: 'emit', event: 'rf.found', payload: { conf: 1 }, payload_from: 'g' });
    });
});

describe('perceive steps (MP-0215)', () => {
    const PERCEIVE_MISSION = {
        trigger: 'manual',
        steps: [
            { id: 'watch', perceive: { classes: ['person'], min_conf: 0.6 } },
        ],
        end: 'hold',
    };

    it('perceive {classes, min_conf} compiles to a k-perceive step and bumps the package schema to 2.5', () => {
        const res = compile(opLib({ m1: PERCEIVE_MISSION }), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        expect(res.package?.schema).toBe('de.package/2.5');
        const m = sensorEntry(res, 'm1');
        expect(m?.steps).toEqual([
            { id: 'watch', k: 'perceive', classes: ['person'], min_conf: 0.6,
              timeout: 10, on_error: 'end' },
        ]);
        expect(m?.claims).toEqual(['perceive']);
        expect(res.package?.requires).toEqual(['perceive']);
    });

    it('cam pin and step timeout/on_error ride along', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual',
                steps: [
                    { id: 'w', perceive: { classes: ['person', 'car'], min_conf: 0.5, cam: 'front' },
                      timeout: 20, on_error: 'continue' },
                ],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        expect((sensorEntry(res, 'm1')?.steps as SensorStep[])[0]).toEqual(
            { id: 'w', k: 'perceive', classes: ['person', 'car'], min_conf: 0.5,
              cam: 'front', timeout: 20, on_error: 'continue' });
    });

    it('a sensor mission without perceive stays on de.package/2.1', () => {
        const res = compile(opLib({ m1: SENSOR_MISSION }), { role: 'r', vehicle: 'copter' });
        expect(res.package?.schema).toBe('de.package/2.1');
    });

    it('perceive claims merge with do claims; requires picks up the perceive namespace', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual',
                steps: [
                    { id: 'w', perceive: { classes: ['person'], min_conf: 0.6 } },
                    { id: 's', do: 'sdr.scan' },
                ],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect(sensorEntry(res, 'm1')?.claims).toEqual(['perceive', 'sdr']);
        expect(res.package?.requires).toEqual(['perceive', 'sdr']);
    });

    it('an unknown key inside perceive is rejected, not warned', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual',
                steps: [
                    { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, min_conff: 0.7 } },
                ],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect(res.errors.some((e) => e.path.endsWith('.perceive.min_conff'))).toBe(true);
        expect(res.package).toBeUndefined();
    });
});

describe('track steps (MP-0217)', () => {
    // a target event declares its class so track.target can resolve it
    const TRACK_OP_EXTRA = {
        events: {
            'ev.one': {},
            'rf.hit': { payload: { pos: 'geo' } },
            'rf.found': {},
            'detect.person': { target: 'person', payload: { pos: 'geo', conf: 'number' } },
        },
    };
    const TRACK_TARGET_MISSION = {
        trigger: 'manual',
        steps: [
            { id: 'lock', track: { target: 'person' } },
        ],
        end: 'hold',
    };

    it('track {target} compiles to a k-track step, claims visual_tracker and bumps the schema to 2.6', () => {
        const res = compile(opLib({ m1: TRACK_TARGET_MISSION }, TRACK_OP_EXTRA), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        expect(res.package?.schema).toBe('de.package/2.6');
        const m = sensorEntry(res, 'm1');
        expect(m?.steps).toEqual([
            { id: 'lock', k: 'track', target: 'person', timeout: 10, on_error: 'end' },
        ]);
        expect(m?.claims).toEqual(['visual_tracker']);
        expect(res.package?.requires).toEqual(['visual_tracker']);
    });

    it('track {trk} and track {cls} compile; timeout/on_error ride along', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual',
                steps: [
                    { id: 'a', track: { trk: 7 }, timeout: 20, on_error: 'continue' },
                    { id: 'b', track: { cls: 'person' } },
                ],
                end: 'hold',
            },
        }, TRACK_OP_EXTRA), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        expect(sensorEntry(res, 'm1')?.steps).toEqual([
            { id: 'a', k: 'track', trk: 7, timeout: 20, on_error: 'continue' },
            { id: 'b', k: 'track', cls: 'person', timeout: 10, on_error: 'end' },
        ]);
        expect(res.package?.schema).toBe('de.package/2.6');
    });

    it('an unknown target class is rejected', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual',
                steps: [
                    { id: 'lock', track: { target: 'sasquatch' } },
                ],
                end: 'hold',
            },
        }, TRACK_OP_EXTRA), { role: 'r', vehicle: 'copter' });
        expect(res.errors.some((e) => e.path.endsWith('.track.target') && e.message.includes('sasquatch'))).toBe(true);
        expect(res.package).toBeUndefined();
    });

    it('a track step needs exactly one selector', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual',
                steps: [
                    { id: 'a', track: { trk: 7, cls: 'person' } },
                    { id: 'b', track: {} },
                ],
                end: 'hold',
            },
        }, TRACK_OP_EXTRA), { role: 'r', vehicle: 'copter' });
        expect(res.errors.filter((e) => e.path.endsWith('.track') && e.message.includes('exactly one')).length).toBe(2);
        expect(res.package).toBeUndefined();
    });

    it('a track step in a flight mission is rejected (sensor only)', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual',
                steps: [
                    { id: 'n', nav: 'takeoff' },
                    { id: 'l', track: { trk: 7 } },
                ],
                end: 'hold',
            },
        }, TRACK_OP_EXTRA), { role: 'r', vehicle: 'copter' });
        expect(res.errors.some((e) => e.message.includes('sensor missions only'))).toBe(true);
        expect(res.package).toBeUndefined();
    });
});

describe('lanes and the schema switch', () => {
    const flightSteps = [
        { id: 't', nav: 'takeoff', alt: 30 },
        { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
    ];

    it('a hybrid role: flight seqs are unaffected by sensor missions', () => {
        const flightOnly = compile(opLib({
            m1: { trigger: 'op.start', steps: flightSteps, end: 'hold' },
        }), { role: 'r', vehicle: 'copter' });
        const hybrid = compile(opLib({
            m1: { trigger: 'op.start', steps: flightSteps, end: 'hold' },
            watch: SENSOR_MISSION,
        }), { role: 'r', vehicle: 'copter' });
        expect(hybrid.errors).toEqual([]);
        expect(hybrid.package?.schema).toBe('de.package/2.1');
        // fc layout identical — sensor missions skip the walk entirely
        expect(hybrid.package?.fc_items).toEqual(flightOnly.package?.fc_items);
        expect(hybrid.package?.manifest).toEqual(flightOnly.package?.manifest);
        const seg = hybrid.package?.missions.m1;
        const seg0 = flightOnly.package?.missions.m1;
        expect(seg !== undefined && 'segment' in seg && seg0 !== undefined && 'segment' in seg0
            ? [seg.segment, seg.end_state, seg.end_backstop]
            : undefined).toEqual(
            seg0 !== undefined && 'segment' in seg0 ? [seg0.segment, seg0.end_state, seg0.end_backstop] : undefined);
    });

    it('a flight branch into a sensor mission keeps the name, seqs park at end.hold', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'b', branch: { if_event: 'rf.hit', then: 'watch', else: 'standby' }, timeout: 60, on_timeout: 'else' },
                ],
                end: 'hold',
            },
            watch: SENSOR_MISSION,
        }), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        const row = res.package?.manifest.find((r) => r.kind === 'branch.hold');
        // the supervisor activates the sensor mission by name (SU-02); the
        // FC side parks at this mission's end.hold seq.
        expect(row?.then).toBe('watch');
        const m1 = res.package?.missions.m1;
        const endHold = res.package?.manifest.find((r) => r.mission === 'm1' && r.kind === 'end.hold');
        expect(row?.then_seq).toBe(endHold?.seq);
        expect(row?.else_seq).toBe(endHold?.seq);
        expect(m1 !== undefined && 'segment' in m1).toBe(true);
    });

    it('a sensor branch into a flight mission keeps the name (sensor steps carry no seqs)', () => {
        const res = compile(opLib({
            m1: { trigger: 'op.start', steps: flightSteps, end: 'hold' },
            watch: {
                trigger: 'manual',
                steps: [
                    { id: 'b', branch: { if_event: 'rf.hit', then: 'm1', else: 'standby' }, timeout: 30, on_timeout: 'else' },
                ],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'copter' });
        expect(res.errors).toEqual([]);
        const steps = sensorEntry(res, 'watch')?.steps as SensorStep[];
        expect(steps[0]).toEqual(
            { id: 'b', k: 'branch', event: 'rf.hit', timeout: 30, then: 'm1', else: 'standby' });
    });

    it('flight-only operations still produce de.package/2', () => {
        const res = compile(opLib({
            m1: { trigger: 'op.start', steps: flightSteps, end: 'hold' },
        }), { role: 'r', vehicle: 'copter' });
        expect(res.package?.schema).toBe('de.package/2');
    });
});

describe('the static binding', () => {
    it('a flight mission on a static binding is a compile error', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'op.start',
                steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 50] }],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'static' });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.r.m1'
            && e.message === "static unit cannot fly: mission 'm1' has nav/set steps")).toBe(true);
    });

    it('a set step also counts as flight on a static binding', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'op.start',
                steps: [
                    { id: 's', set: 'speed', speed: 5 },
                    { id: 'w', nav: 'wp', pos: [30, 31, 50] },
                ],
                end: 'hold',
            },
        }), { role: 'r', vehicle: 'static' });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.message.includes('static unit cannot fly'))).toBe(true);
    });

    it('a static binding compiles a pure sensor library to empty FC tables', () => {
        const res = compile(opLib({
            watch: SENSOR_MISSION,
        }), { role: 'r', vehicle: 'static' });
        expect(res.errors).toEqual([]);
        expect(res.package?.schema).toBe('de.package/2.1');
        expect(res.package?.vehicle).toEqual({ type: 'static' });
        expect(res.package?.fc_items).toEqual([]);
        expect(res.package?.manifest).toEqual([]);
        expect(sensorEntry(res, 'watch')).not.toBeUndefined();
    });

    it('a static package still hashes like any package', () => {
        const res = compile(SDR_MAST_OP, { role: 'sdr_mast', vehicle: 'static' });
        expect(typeof res.package?.hash).toBe('string');
        expect((res.package?.hash ?? '').length).toBeGreaterThan(0);
    });
});

describe('on_busy on a sensor mission (MP-0499)', () => {
    it('drop/replace ship into the package entry; queue and absent do not', () => {
        for (const v of ['drop', 'replace']) {
            const res = compile(opLib({
                watch: { ...SENSOR_MISSION, on_busy: v },
            }), { role: 'r', vehicle: 'static' });
            expect(res.errors).toEqual([]);
            expect(sensorEntry(res, 'watch')?.on_busy).toBe(v);
        }
        for (const extra of [{}, { on_busy: 'queue' }]) {
            const res = compile(opLib({
                watch: { ...SENSOR_MISSION, ...extra },
            }), { role: 'r', vehicle: 'static' });
            expect(res.errors).toEqual([]);
            expect(sensorEntry(res, 'watch')?.on_busy).toBeUndefined();
        }
    });
});
