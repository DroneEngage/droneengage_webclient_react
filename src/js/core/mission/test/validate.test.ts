/**
 * TASK-01 — validate.test.ts
 *
 * One valid kitchen-sink operation, one failure case per validator rule
 * (each asserted on its exact `path`), and a schema-enum-sourcing test
 * proving the validator's closed enums are the ones in
 * operation.v2.schema.json $defs (R8).
 */
import { validateOperation, ValidationResult } from '../validate';
import schema from '../operation.v2.schema.json';
import {
    RESERVED_MISSION_TARGET, MANUAL_TRIGGER, RESERVED_STEP_ID,
    NavKind, SetKind, FrameKind, ActionOn, GateOnTimeout, BranchOnTimeout,
    MissionEnd, BackstopThen, VehicleType, HandlerKey, HandlerAction, PayloadType,
    PeerLostAction, EndThenAction, OnBusy,
} from '../types';

// jest injects describe/it/expect at runtime. No @types/jest is installed and
// importing @jest/globals would drag in the hoisted @types/node (incompatible
// with typescript@4.9 — see "types": [] in tsconfig), so the globals this file
// uses are declared here.
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeDefined(): void;
    toBeGreaterThan(expected: number): void;
};
/* eslint-enable no-unused-vars */

/* ------------------------------------------------------------------ *
 *  Fixtures                                                            *
 * ------------------------------------------------------------------ */

const KITCHEN_SINK = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'sar_forest',
    comment: 'kitchen sink — every step kind, every rule satisfied',
    params: { alt_scan: 60 },
    roles: {
        cam_scout: { count: { min: 1, max: 2 }, vehicle: 'copter', requires: ['camera'] },
        sdr_scout: { count: 1 },
    },
    events: {
        'person.candidate': { payload: { pos: 'geo', conf: 'number' } },
        'x.ready': {},
        'search.done': { payload: { conf: 'number' } },
    },
    missions: {
        cam_scout: {
            wide_search: {
                trigger: 'op.start',
                priority: 10,
                params: { alt: 60 },
                steps: [
                    { id: 't', nav: 'takeoff', alt: 40 },
                    { id: 's1', set: 'speed', speed: 8 },
                    { id: 'y1', set: 'yaw', deg: 90, rate: 0 },
                    {
                        id: 'w1', nav: 'wp', pos: [30.1, 31.2, 60], frame: 'rel', accept_radius: 5,
                        actions: [{ on: 'reached', do: 'camera.capture', with: { mode: 'still' } }],
                    },
                    { id: 'l1', nav: 'loiter', pos: [30.1, 31.3, 60], time: 30 },
                    { id: 'g1', gate: { event: 'x.ready' }, timeout: 120, on_timeout: 'rtl', pos: [30.1, 31.4, 60] },
                    { id: 'e1', emit: 'search.done', payload: { conf: 0.9 } },
                    {
                        id: 'b1',
                        branch: { if_event: 'person.candidate', then: 'orbit_track', else: 'standby' },
                        timeout: 60, on_timeout: 'else',
                    },
                ],
                end: 'hold',
                end_backstop: { timeout: 300, then: 'rtl' },
            },
            orbit_track: {
                trigger: { event: 'person.candidate' },
                steps: [
                    { id: 'g', nav: 'guided', pos: [30.1, 31.2, 60] },
                    { id: 'l', nav: 'loiter', pos: [30.1, 31.2, 60], unlim: true },
                ],
                end: 'hold',
            },
        },
        sdr_scout: {
            wide_search_rf: {
                trigger: 'manual',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: [30.2, 31.3, 50] },
                    { id: 'e1', emit: 'v1.42' },
                ],
                end: 'land',
            },
        },
    },
    phases: [{ id: 'search', missions: ['wide_search', 'wide_search_rf'] }],
    handlers: { comm_lost: 'continue', battery_low: 'rtl', geofence: 'land' },
};

/** Minimal op used by the per-rule failure cases. */
const TINY = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 't',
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
            m2: {
                trigger: 'manual',
                steps: [{ id: 'r', nav: 'rtl' }],
                end: 'rtl',
            },
        },
    },
};

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function clone(v: unknown): any {
    return JSON.parse(JSON.stringify(v));
}

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function m1(op: any): any {
    return op.missions.r.m1;
}

function expectErrAt(res: ValidationResult, path: string): void {
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.path === path)).toBe(true);
}

function expectWarnAt(res: ValidationResult, path: string): void {
    expect(res.warnings.some((w) => w.path === path)).toBe(true);
}

/* ------------------------------------------------------------------ *
 *  Valid documents                                                     *
 * ------------------------------------------------------------------ */

/** Mirrors the schema sketch in PHASE-1-schema-and-compiler.md verbatim. */
const PHASE1_SKETCH = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'sar_forest',
    roles: { cam_scout: { count: 1, requires: ['camera'] } },
    events: {
        'person.candidate': { payload: { pos: 'geo', conf: 'number' } },
        'x.ready': {},
        'search.done': {},
    },
    missions: {
        cam_scout: {
            wide_search: {
                trigger: 'op.start',
                priority: 10,
                steps: [
                    { id: 't', nav: 'takeoff', alt: 40 },
                    { id: 'w1', nav: 'wp', pos: [30.1, 31.2, 60], actions: [{ on: 'reached', do: 'camera.capture' }] },
                    { id: 'g1', gate: { event: 'x.ready' }, timeout: 120, on_timeout: 'rtl' },
                    { id: 'e1', emit: 'search.done' },
                ],
                end: 'hold',
            },
        },
    },
    handlers: { comm_lost: 'continue', battery_low: 'rtl' },
};

describe('valid documents', () => {
    it('accepts the PHASE-1 schema sketch', () => {
        const res = validateOperation(clone(PHASE1_SKETCH));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('accepts the kitchen-sink operation', () => {
        const res = validateOperation(clone(KITCHEN_SINK));
        expect(res.errors).toEqual([]);
        expect(res.warnings).toEqual([]);
        expect(res.ok).toBe(true);
        expect(res.operation).toBeDefined();
    });

    it('accepts an empty operation (roles and missions omitted together)', () => {
        const res = validateOperation({ fileType: 'de_operation', schema: 'de.operation/2', op: 'empty' });
        expect(res.ok).toBe(true);
    });

    it('accepts roles without missions', () => {
        const res = validateOperation({
            fileType: 'de_operation', schema: 'de.operation/2', op: 'r',
            roles: { solo: { count: 2, vehicle: 'plane' } },
        });
        expect(res.ok).toBe(true);
    });

    it('accepts manual / op.start / declared / v1.<int> triggers', () => {
        for (const trig of ['manual', 'op.start', 'ev.one', 'v1.7', { event: 'ev.one' }]) {
            const op = clone(TINY);
            m1(op).trigger = trig;
            const res = validateOperation(op);
            expect(res.errors).toEqual([]);
        }
    });

    it('accepts a self-branch as a warning, not an error', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'b', branch: { if_event: 'ev.one', then: 'm1', else: 'standby' }, timeout: 10, on_timeout: 'else' });
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'missions.r.m1.steps[2].branch.then');
    });

    // DE-0056 — mission colour: lowercase #rrggbb or absent
    it('accepts a valid #rrggbb colour, and no colour', () => {
        const op = clone(TINY);
        m1(op).color = '#a1b2c3';
        expect(validateOperation(op).errors).toEqual([]);
        expect(validateOperation(clone(TINY)).errors).toEqual([]);
    });

    it('rejects a colour that is not lowercase #rrggbb', () => {
        for (const bad of ['red', '#fff', '#FFFFFF', '#12345g', '#aabbccd', 7, {}, null]) {
            const op = clone(TINY);
            m1(op).color = bad;
            expectErrAt(validateOperation(op), 'missions.r.m1.color');
        }
    });
});

/* ------------------------------------------------------------------ *
 *  Envelope / document level                                           *
 * ------------------------------------------------------------------ */

describe('envelope', () => {
    it('rejects a non-object document', () => {
        const res = validateOperation('nope');
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === '')).toBe(true);
    });

    it('rejects a wrong fileType', () => {
        const op = clone(TINY);
        op.fileType = 'de_plan';
        expectErrAt(validateOperation(op), 'fileType');
    });

    it('rejects a wrong schema literal', () => {
        const op = clone(TINY);
        op.schema = 'de.operation/1';
        expectErrAt(validateOperation(op), 'schema');
    });

    it('rejects a missing/bad op id', () => {
        const op = clone(TINY);
        op.op = 'Bad Name';
        expectErrAt(validateOperation(op), 'op');
    });

    // eslint-disable-next-line no-template-curly-in-string -- the literal is the point of the test
    it('rejects ${...} expressions anywhere (rule 10)', () => {
        const op = clone(TINY);
        // eslint-disable-next-line no-template-curly-in-string -- the literal is the point of the test
        m1(op).params = { alt: '${alt_scan}' };
        expectErrAt(validateOperation(op), 'missions.r.m1.params.alt');
    });

    it('warns, not errors, on unknown keys (rule 12)', () => {
        const op = clone(TINY);
        op.future_field = true;
        m1(op).another_future = 1;
        const res = validateOperation(op);
        expect(res.ok).toBe(true);
        expectWarnAt(res, 'future_field');
        expectWarnAt(res, 'missions.r.m1.another_future');
    });
});

/* ------------------------------------------------------------------ *
 *  Roles / events / handlers / phases                                  *
 * ------------------------------------------------------------------ */

describe('roles, events, handlers, phases', () => {
    it('rejects count {min,max} with min > max (rule 11)', () => {
        const op = clone(TINY);
        op.roles.r.count = { min: 3, max: 1 };
        expectErrAt(validateOperation(op), 'roles.r.count');
    });

    it('rejects missions for an undeclared role (rule 13)', () => {
        const op = clone(TINY);
        op.missions.ghost = clone(op.missions.r);
        expectErrAt(validateOperation(op), 'missions.ghost');
    });

    it('rejects an event name that does not match the dotted pattern', () => {
        const op = clone(TINY);
        op.events['BadName'] = {};
        expectErrAt(validateOperation(op), 'events.BadName');
    });

    it('rejects an unknown payload type in an event declaration', () => {
        const op = clone(TINY);
        op.events['ev.one'] = { payload: { conf: 'float' } };
        expectErrAt(validateOperation(op), 'events.ev.one.payload.conf');
    });

    it('rejects an unknown handler key (rule 9)', () => {
        const op = clone(TINY);
        op.handlers = { comm_lst: 'rtl' };
        expectErrAt(validateOperation(op), 'handlers.comm_lst');
    });

    it('rejects an unknown handler action (rule 9)', () => {
        const op = clone(TINY);
        op.handlers = { comm_lost: 'hover' };
        expectErrAt(validateOperation(op), 'handlers.comm_lost');
    });

    it('warns when a phase references an unknown mission id', () => {
        const op = clone(TINY);
        op.phases = [{ id: 'p1', missions: ['m1', 'nowhere'] }];
        const res = validateOperation(op);
        expect(res.ok).toBe(true);
        expectWarnAt(res, 'phases[0].missions');
    });
});

/* ------------------------------------------------------------------ *
 *  Missions                                                            *
 * ------------------------------------------------------------------ */

describe('missions', () => {
    it('rejects an undeclared trigger event (rule 5)', () => {
        const op = clone(TINY);
        m1(op).trigger = 'ghost.event';
        expectErrAt(validateOperation(op), 'missions.r.m1.trigger');
    });

    it('rejects a missing end', () => {
        const op = clone(TINY);
        delete m1(op).end;
        expectErrAt(validateOperation(op), 'missions.r.m1.end');
    });

    it('rejects end_backstop.then outside rtl|land (rule 14)', () => {
        const op = clone(TINY);
        m1(op).end_backstop = { timeout: 60, then: 'hold' };
        expectErrAt(validateOperation(op), 'missions.r.m1.end_backstop.then');
    });

    it('rejects end_backstop.timeout <= 0 (rule 14)', () => {
        const op = clone(TINY);
        m1(op).end_backstop = { timeout: 0, then: 'rtl' };
        expectErrAt(validateOperation(op), 'missions.r.m1.end_backstop.timeout');
    });

    it('rejects an empty steps array', () => {
        const op = clone(TINY);
        m1(op).steps = [];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps');
    });

    it('accepts every on_busy enum value and rejects a non-enum (MP-0499)', () => {
        for (const v of ['queue', 'drop', 'replace']) {
            const op = clone(TINY);
            m1(op).on_busy = v;
            expect(validateOperation(op).errors).toEqual([]);
        }
        const op = clone(TINY);
        m1(op).on_busy = 'retry';
        expectErrAt(validateOperation(op), 'missions.r.m1.on_busy');
    });
});

/* ------------------------------------------------------------------ *
 *  Steps                                                               *
 * ------------------------------------------------------------------ */

describe('steps', () => {
    it('rejects a duplicate step id (rule 1)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'w', nav: 'wp', pos: [30, 32, 50] });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].id');
    });

    it('rejects a step id that does not match the id pattern (rule 1)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'W2', nav: 'wp', pos: [30, 32, 50] });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].id');
    });

    it('rejects a step with two discriminator keys (rule 6)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'x', nav: 'rtl', emit: 'ev.one' });
        const res = validateOperation(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.r.m1.steps[2]')).toBe(true);
    });

    it('rejects an unknown nav kind (rule 6)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'x', nav: 'orbit', pos: [30, 32, 50] });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].nav');
    });

    it('rejects an unknown set kind (rule 6)', () => {
        const op = clone(TINY);
        m1(op).steps.splice(1, 0, { id: 'x', set: 'throttle', speed: 5 });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].set');
    });

    it('rejects a set step with no following positioned nav step (rule 6)', () => {
        const op = clone(TINY);
        m1(op).steps = [
            { id: 't', nav: 'takeoff', alt: 10 },
            { id: 's', set: 'speed', speed: 8 },
            { id: 'r', nav: 'rtl' },
        ];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].set');
    });

    it('rejects takeoff without alt', () => {
        const op = clone(TINY);
        m1(op).steps = [{ id: 't', nav: 'takeoff' }];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[0].alt');
    });

    it('rejects wp without pos', () => {
        const op = clone(TINY);
        m1(op).steps = [{ id: 'w', nav: 'wp' }];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[0].pos');
    });

    it('rejects loiter without exactly one of time|turns|unlim', () => {
        const op = clone(TINY);
        m1(op).steps = [{ id: 'l', nav: 'loiter', pos: [30, 31] }];
        const res = validateOperation(op);
        expect(res.errors.some((e) => e.path === 'missions.r.m1.steps[0]')).toBe(true);
    });

    it('rejects out-of-range pos (rule 7)', () => {
        const op = clone(TINY);
        m1(op).steps[1].pos = [95, 31, 50];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].pos[0]');
    });
});

/* ------------------------------------------------------------------ *
 *  Gates / emits / branches / actions                                  *
 * ------------------------------------------------------------------ */

describe('gate, emit, branch, actions', () => {
    it('rejects a gate without timeout (rule 2)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'g', gate: { event: 'ev.one' }, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].timeout');
    });

    it('rejects a gate without on_timeout (rule 2)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'g', gate: { event: 'ev.one' }, timeout: 30 });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].on_timeout');
    });

    it('rejects a gate on an undeclared, unreserved event (rule 2)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'g', gate: { event: 'ghost.event' }, timeout: 30, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.event');
    });

    it('rejects emit of an undeclared event (rule 3)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'e', emit: 'ghost.event' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].emit');
    });

    it('rejects a branch target outside the role library (rule 4)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'b', branch: { if_event: 'ev.one', then: 'nowhere' }, timeout: 10, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].branch.then');
    });

    it('rejects on_timeout "else" without an else target (rule 4)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'b', branch: { if_event: 'ev.one', then: 'm2' }, timeout: 10, on_timeout: 'else' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].on_timeout');
    });

    it('rejects a branch that is not the last step (rule 4)', () => {
        const op = clone(TINY);
        m1(op).steps = [
            { id: 'b', branch: { if_event: 'ev.one', then: 'm2' }, timeout: 10, on_timeout: 'rtl' },
            { id: 'w', nav: 'wp', pos: [30, 32, 50] },
        ];
        const res = validateOperation(op);
        expect(res.errors.some((e) => e.path === 'missions.r.m1.steps[0]')).toBe(true);
    });

    it('rejects an undeclared branch.if_event (rule 4)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'b', branch: { if_event: 'ghost.event', then: 'm2' }, timeout: 10, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].branch.if_event');
    });

    it('rejects actions on non-nav steps (rule 15)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'e', emit: 'ev.one', actions: [{ on: 'start', do: 'a.b' }] });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].actions');
    });

    it('rejects an unknown actions[].on value (rule 8)', () => {
        const op = clone(TINY);
        m1(op).steps[1].actions = [{ on: 'end', do: 'a.b' }];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].actions[0].on');
    });

    it('rejects a malformed actions[].do id (rule 8)', () => {
        const op = clone(TINY);
        m1(op).steps[1].actions = [{ on: 'reached', do: 'camera' }];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].actions[0].do');
    });

    it('rejects on:"reached" on rtl (rule 15)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'r', nav: 'rtl', actions: [{ on: 'reached', do: 'a.b' }] });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].actions[0].on');
    });

    it('rejects on:"reached" on an unlim loiter (rule 15)', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'l', nav: 'loiter', pos: [30, 32], unlim: true, actions: [{ on: 'reached', do: 'a.b' }] });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].actions[0].on');
    });
});

/* ------------------------------------------------------------------ *
 *  Schema-enum sourcing (R8)                                           *
 * ------------------------------------------------------------------ */

describe('schema enum sourcing', () => {
    const defs = (schema as { $defs: Record<string, { enum?: string[]; pattern?: string }> }).$defs;

    it('every $defs enum the validator uses is non-empty', () => {
        const needed = [
            'navKind', 'setKind', 'frameKind', 'actionOn', 'gateOnTimeout',
            'branchOnTimeout', 'missionEnd', 'backstopThen', 'vehicleType',
            'handlerKey', 'handlerAction', 'payloadType',
        ];
        for (const name of needed) {
            expect(Array.isArray(defs[name].enum)).toBe(true);
            expect((defs[name].enum as string[]).length).toBeGreaterThan(0);
        }
        for (const name of ['stepId', 'eventName', 'v1EventName', 'reservedEventName']) {
            expect(typeof defs[name].pattern).toBe('string');
        }
    });

    it('the validator accepts every navKind enum value and rejects a non-enum', () => {
        for (const kind of defs.navKind.enum as string[]) {
            const op = clone(TINY);
            m1(op).steps = [{ id: 'x', nav: kind, pos: [30, 31, 50], alt: 10, time: 5 }];
            const res = validateOperation(op);
            expect(res.errors.filter((e) => e.path.endsWith('.nav'))).toEqual([]);
        }
        const op = clone(TINY);
        m1(op).steps = [{ id: 'x', nav: 'not_a_kind' }];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[0].nav');
    });

    it('the validator accepts every gateOnTimeout / branchOnTimeout / missionEnd enum value', () => {
        for (const v of defs.gateOnTimeout.enum as string[]) {
            const op = clone(TINY);
            // flight mission (a nav step supplies the hold position):
            // every value passes but 'end', which is sensor-mission only
            m1(op).steps = [
                { id: 't', nav: 'takeoff', alt: 10 },
                { id: 'g', gate: { event: 'ev.one' }, timeout: 5, on_timeout: v },
            ];
            const res = validateOperation(op);
            const errs = res.errors.filter((e) => e.path.endsWith('.on_timeout'));
            expect(errs.length).toBe(v === 'end' ? 1 : 0);
        }
        for (const v of defs.branchOnTimeout.enum as string[]) {
            const op = clone(TINY);
            const branch: Record<string, unknown> = { if_event: 'ev.one', then: 'm2' };
            if (v === 'else') branch.else = 'm2';
            m1(op).steps = [
                { id: 't', nav: 'takeoff', alt: 10 },
                { id: 'b', branch, timeout: 5, on_timeout: v },
            ];
            const res = validateOperation(op);
            expect(res.errors.filter((e) => e.path.endsWith('.on_timeout'))).toEqual([]);
        }
        for (const v of defs.missionEnd.enum as string[]) {
            const op = clone(TINY);
            m1(op).end = v;
            const res = validateOperation(op);
            // 'repeat' is sensor-mission only; TINY.m1 is a flight mission
            const errs = res.errors.filter((e) => e.path === 'missions.r.m1.end');
            expect(errs.length).toBe(v === 'repeat' ? 1 : 0);
        }
    });
});

/* ------------------------------------------------------------------ *
 *  Review fixes (2026-09-27)                                           *
 * ------------------------------------------------------------------ */

describe('reserved names and namespaces', () => {
    it('accepts declaring v1.<int> events (the TASK-07 importer does)', () => {
        const op = clone(TINY);
        op.events['v1.5'] = {};
        m1(op).steps.push({ id: 'e', emit: 'v1.5' });
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.warnings).toEqual([]);
    });

    it('rejects declaring op.* / sys.* / non-integer v1.* events', () => {
        for (const name of ['op.start', 'op.complete', 'sys.reboot', 'v1.abc']) {
            const op = clone(TINY);
            op.events[name] = {};
            expectErrAt(validateOperation(op), `events.${name}`);
        }
    });

    it('rejects emitting op.start even when a plan tries to declare it', () => {
        const op = clone(TINY);
        op.events['op.start'] = {};
        m1(op).steps.push({ id: 'e', emit: 'op.start' });
        const res = validateOperation(op);
        expectErrAt(res, 'events.op.start');
        expectErrAt(res, 'missions.r.m1.steps[2].emit');
    });

    it('rejects a mission named standby (reserved branch target)', () => {
        const op = clone(TINY);
        op.missions.r.standby = clone(m1(op));
        expectErrAt(validateOperation(op), 'missions.r.standby');
    });

    it('rejects step id "end" (reserved for end-block manifest rows)', () => {
        const op = clone(TINY);
        m1(op).steps[1].id = 'end';
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].id');
    });
});

describe('positions, radius and params', () => {
    it('rejects wp / loiter / guided pos without alt', () => {
        for (const extra of [{ nav: 'wp' }, { nav: 'loiter', time: 5 }, { nav: 'guided' }]) {
            const op = clone(TINY);
            m1(op).steps[1] = { id: 'x', pos: [30, 31], ...extra };
            expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].pos');
        }
    });

    it('accepts land and takeoff pos without alt', () => {
        const op = clone(TINY);
        m1(op).steps = [
            { id: 't', nav: 'takeoff', alt: 10, pos: [30, 31] },
            { id: 'l', nav: 'land', pos: [30, 31] },
        ];
        expect(validateOperation(op).errors).toEqual([]);
    });

    it('accepts radius on loiter / gate / branch and rejects radius <= 0', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'l', nav: 'loiter', pos: [30, 32, 50], turns: 2, radius: 30 });
        m1(op).steps.push({ id: 'g', gate: { event: 'ev.one' }, timeout: 5, on_timeout: 'rtl', radius: 40 });
        const ok = validateOperation(op);
        expect(ok.errors).toEqual([]);
        expect(ok.warnings).toEqual([]);
        m1(op).steps[2].radius = 0;
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].radius');
    });

    it('rejects a gate or branch with no position (first step, or right after rtl)', () => {
        const first = clone(TINY);
        // a leading gate in a FLIGHT mission — no positioned nav before it
        m1(first).steps = [
            { id: 'g', gate: { event: 'ev.one' }, timeout: 5, on_timeout: 'rtl' },
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
        ];
        expectErrAt(validateOperation(first), 'missions.r.m1.steps[0].pos');

        const afterRtl = clone(TINY);
        m1(afterRtl).steps.push({ id: 'r', nav: 'rtl' });
        m1(afterRtl).steps.push({ id: 'b', branch: { if_event: 'ev.one', then: 'm2' }, timeout: 5, on_timeout: 'rtl' });
        expectErrAt(validateOperation(afterRtl), 'missions.r.m1.steps[3].pos');
    });

    it('accepts a positionless gate after a positioned nav or a gate with its own pos', () => {
        const op = clone(TINY);
        m1(op).steps = [
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 5, on_timeout: 'rtl', pos: [30, 31, 20] },
            { id: 'g2', gate: { event: 'ev.one' }, timeout: 5, on_timeout: 'continue' },
            { id: 't', nav: 'takeoff', alt: 10 },
            { id: 'g3', gate: { event: 'ev.one' }, timeout: 5, on_timeout: 'rtl' },
        ];
        expect(validateOperation(op).errors).toEqual([]);
    });

    it('rejects non-literal params values', () => {
        const op = clone(TINY);
        op.params = { a: { nested: 1 } };
        m1(op).params = { b: [1, 2] };
        const res = validateOperation(op);
        expectErrAt(res, 'params.a');
        expectErrAt(res, 'missions.r.m1.params.b');
    });
});

describe('MP-0522 — op.params.surfaces named polygons', () => {
    const LAND = [[30, 31], [30, 31.001], [30.001, 31.001], [30.001, 31]];

    it('accepts a named polygon surface', () => {
        const op = clone(TINY);
        op.params = { surfaces: { island_land: LAND } };
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        // TINY has no gen mission — params never reach a package, so
        // the surfaces warning fires
        expectWarnAt(res, 'params.surfaces');
    });

    it('rejects a surfaces value that is not an object', () => {
        const op = clone(TINY);
        op.params = { surfaces: LAND };
        expectErrAt(validateOperation(op), 'params.surfaces');
    });

    it('rejects a malformed surface name', () => {
        const op = clone(TINY);
        op.params = { surfaces: { 'bad name': LAND } };
        expectErrAt(validateOperation(op), 'params.surfaces.bad name');
    });

    it('rejects a polygon with fewer than 3 points', () => {
        const op = clone(TINY);
        op.params = { surfaces: { s: [[30, 31], [30, 31.001]] } };
        expectErrAt(validateOperation(op), 'params.surfaces.s');
    });

    it('rejects a polygon with a malformed point', () => {
        const op = clone(TINY);
        op.params = { surfaces: { s: [[30, 31], [30, 31.001], [30.001, 200]] } };
        expectErrAt(validateOperation(op), 'params.surfaces.s[2]');
    });

    it('rejects a concave polygon — surface_contains uses a convex-ring test', () => {
        const op = clone(TINY);
        // dart/arrowhead ring — concave at the inner vertex
        op.params = { surfaces: { s: [[30, 31], [30, 31.004], [30.002, 31.002], [30.004, 31.004], [30.004, 31]] } };
        expectErrAt(validateOperation(op), 'params.surfaces.s');
    });

    it('rejects a polygon over 20 km across', () => {
        const op = clone(TINY);
        op.params = { surfaces: { s: [[30, 31], [30, 31.2], [30.2, 31.2], [30.2, 31]] } };
        expectErrAt(validateOperation(op), 'params.surfaces.s');
    });

    it('keeps surfaces op-level — a mission params object still rejects it', () => {
        const op = clone(TINY);
        m1(op).params = { surfaces: { s: LAND } };
        expectErrAt(validateOperation(op), 'missions.r.m1.params.surfaces');
    });
});

describe('types.ts stays in sync with the schema', () => {
    // Each list is typed with the types.ts union: a value missing from the
    // union fails `npm run typecheck`; a value missing from the list fails
    // the equality below. Together they pin types.ts to the schema enums.
    const defs = (schema as { $defs: Record<string, { enum?: string[]; const?: string }> }).$defs;
    const same = (list: string[], def: string) =>
        expect([...list].sort()).toEqual([...(defs[def].enum as string[])].sort());

    it('unions match $defs enums', () => {
        const nav: NavKind[] = ['takeoff', 'wp', 'loiter', 'land', 'rtl', 'guided'];
        const set: SetKind[] = ['speed', 'yaw'];
        const frame: FrameKind[] = ['rel', 'abs', 'terrain'];
        const on: ActionOn[] = ['start', 'reached'];
        const gate: GateOnTimeout[] = ['rtl', 'land', 'continue', 'hold', 'end'];
        const branch: BranchOnTimeout[] = ['else', 'rtl', 'land'];
        const end: MissionEnd[] = ['hold', 'rtl', 'land', 'repeat'];
        const backstop: BackstopThen[] = ['rtl', 'land'];
        const vehicle: VehicleType[] = ['copter', 'plane', 'rover', 'any', 'static'];
        const hkey: HandlerKey[] = ['comm_lost', 'battery_low', 'geofence', 'peer_lost'];
        const hact: HandlerAction[] = ['continue', 'rtl', 'land'];
        const pact: PeerLostAction[] = ['continue', 'hold_gates', 'rtl', 'land'];
        const eact: EndThenAction[] = ['rtl', 'land', 'hold'];
        const payload: PayloadType[] = ['geo', 'number', 'string', 'boolean'];
        const onBusy: OnBusy[] = ['queue', 'drop', 'replace'];
        same(nav, 'navKind'); same(set, 'setKind'); same(frame, 'frameKind');
        same(on, 'actionOn'); same(gate, 'gateOnTimeout'); same(branch, 'branchOnTimeout');
        same(end, 'missionEnd'); same(backstop, 'backstopThen'); same(vehicle, 'vehicleType');
        same(hkey, 'handlerKey'); same(hact, 'handlerAction'); same(pact, 'peerLostAction');
        same(eact, 'endThenAction'); same(payload, 'payloadType'); same(onBusy, 'onBusy');
    });

    it('reserved constants match $defs consts', () => {
        expect(RESERVED_MISSION_TARGET).toBe(defs.reservedMissionTarget.const);
        expect(MANUAL_TRIGGER).toBe(defs.manualTrigger.const);
        expect(RESERVED_STEP_ID).toBe(defs.reservedStepId.const);
    });
});

/* ------------------------------------------------------------------ *
 *  SU-01 — sensor missions and the 'static' vehicle class              *
 * ------------------------------------------------------------------ */

/** A minimal valid sensor mission: an SDR mast that scans, waits, reports. */
const SENSOR_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'rf_watch',
    roles: { sdr_mast: { count: 1, vehicle: 'static', requires: ['sdr'] } },
    events: { 'phone.signal': { payload: { pos: 'geo' } }, 'sdr.signal': {} },
    missions: {
        sdr_mast: {
            watch_rf: {
                trigger: 'op.start',
                steps: [
                    { id: 'scan', do: 'sdr.scan', with: { f_start: 868000000, f_end: 870000000 }, on_error: 'end' },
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

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function watch(op: any): any {
    return op.missions.sdr_mast.watch_rf;
}

describe('sensor missions (SU-01)', () => {
    it('a full sensor mission validates clean', () => {
        const res = validateOperation(clone(SENSOR_OP));
        expect(res.errors).toEqual([]);
        expect(res.warnings).toEqual([]);
    });

    it('rule 1 — a do step in a flight mission is an error', () => {
        const op = clone(TINY);
        m1(op).steps.push({ id: 'd', do: 'sdr.scan' });
        const res = validateOperation(op);
        expectErrAt(res, 'missions.r.m1.steps[2]');
        expect(res.errors.some((e) => e.path === 'missions.r.m1.steps[2]'
            && e.message.includes('do steps are for sensor missions'))).toBe(true);
    });

    it('rule 1 — on_exit / repeat_min_s / end repeat / payload_from in a flight mission are errors', () => {
        const op = clone(TINY);
        m1(op).on_exit = [{ do: 'sdr.stop' }];
        m1(op).repeat_min_s = 10;
        m1(op).end = 'repeat';
        m1(op).steps.push({ id: 'e', emit: 'ev.one', payload_from: 'trigger' });
        const res = validateOperation(op);
        expectErrAt(res, 'missions.r.m1.on_exit');
        expectErrAt(res, 'missions.r.m1.repeat_min_s');
        expectErrAt(res, 'missions.r.m1.end');
        expectErrAt(res, 'missions.r.m1.steps[2].payload_from');
    });

    it('rule 1 — a flight gate on_timeout end is an error', () => {
        const op = clone(TINY);
        m1(op).steps = [
            { id: 't', nav: 'takeoff', alt: 10 },
            { id: 'g', gate: { event: 'ev.one' }, timeout: 5, on_timeout: 'end' },
        ];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].on_timeout');
    });

    it('rule 2 — sensor gate on_timeout is continue|end; rtl/land/hold are errors', () => {
        for (const v of ['continue', 'end']) {
            const op = clone(SENSOR_OP);
            watch(op).steps[1].on_timeout = v;
            const res = validateOperation(op);
            expect(res.errors.filter((e) => e.path.endsWith('.on_timeout'))).toEqual([]);
        }
        for (const v of ['rtl', 'land', 'hold']) {
            const op = clone(SENSOR_OP);
            watch(op).steps[1].on_timeout = v;
            expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.steps[1].on_timeout');
        }
    });

    it('rule 2 — sensor branch on_timeout must be else', () => {
        const op = clone(SENSOR_OP);
        watch(op).steps = [
            { id: 'g', gate: { event: 'sdr.signal' }, timeout: 5, on_timeout: 'continue' },
            { id: 'b', branch: { if_event: 'sdr.signal', then: 'watch_rf', else: 'standby' }, timeout: 5, on_timeout: 'else' },
        ];
        watch(op).end = 'hold';
        const ok = validateOperation(op);
        expect(ok.errors).toEqual([]);
        watch(op).steps[1].on_timeout = 'rtl';
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.steps[1].on_timeout');
    });

    it('rule 2 — sensor end is hold|repeat; rtl/land and end_backstop are errors', () => {
        const op = clone(SENSOR_OP);
        watch(op).end = 'rtl';
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.end');
        watch(op).end = 'land';
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.end');
        watch(op).end = 'hold';
        watch(op).end_backstop = { timeout: 30, then: 'rtl' };
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.end_backstop');
    });

    it('rule 3 — payload_from <id> must name an earlier gate or branch', () => {
        // pointing at the later step id 'report'-style forward reference
        const fwd = clone(SENSOR_OP);
        watch(fwd).steps = [
            { id: 'e', emit: 'phone.signal', payload_from: 'listen' },
            { id: 'listen', gate: { event: 'sdr.signal' }, timeout: 5, on_timeout: 'continue' },
        ];
        watch(fwd).end = 'hold';
        expectErrAt(validateOperation(fwd), 'missions.sdr_mast.watch_rf.steps[0].payload_from');
        // pointing at a do step (not a gate/branch)
        const notGate = clone(SENSOR_OP);
        watch(notGate).steps[2].payload_from = 'scan';
        expectErrAt(validateOperation(notGate), 'missions.sdr_mast.watch_rf.steps[2].payload_from');
        // a non-string value
        const bad = clone(SENSOR_OP);
        watch(bad).steps[2].payload_from = 7;
        expectErrAt(validateOperation(bad), 'missions.sdr_mast.watch_rf.steps[2].payload_from');
    });

    it('rule 3 — payload_from trigger needs an event trigger or a branch target', () => {
        // manual trigger, no branch targets this mission -> error
        const op = clone(SENSOR_OP);
        watch(op).trigger = 'manual';
        watch(op).steps[2].payload_from = 'trigger';
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.steps[2].payload_from');
        // event trigger -> clean
        const ev = clone(SENSOR_OP);
        watch(ev).trigger = 'sdr.signal';
        watch(ev).steps[2].payload_from = 'trigger';
        expect(validateOperation(ev).errors).toEqual([]);
        // manual trigger but another mission branches into it -> warning, not error
        const br = clone(SENSOR_OP);
        watch(br).trigger = 'manual';
        watch(br).steps[2].payload_from = 'trigger';
        br.missions.sdr_mast.other = {
            trigger: 'op.start',
            steps: [{ id: 'b', branch: { if_event: 'sdr.signal', then: 'watch_rf', else: 'standby' }, timeout: 5, on_timeout: 'else' }],
            end: 'hold',
        };
        const res = validateOperation(br);
        expect(res.errors.filter((e) => e.path.endsWith('.payload_from'))).toEqual([]);
        expectWarnAt(res, 'missions.sdr_mast.watch_rf.steps[2].payload_from');
    });

    it('rule 4 — end repeat needs at least one gate or branch', () => {
        const op = clone(SENSOR_OP);
        watch(op).steps = [{ id: 'scan', do: 'sdr.scan' }];
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.end');
        watch(op).steps.push({ id: 'g', gate: { event: 'sdr.signal' }, timeout: 5, on_timeout: 'continue' });
        const res = validateOperation(op);
        expect(res.errors.filter((e) => e.path === 'missions.sdr_mast.watch_rf.end')).toEqual([]);
    });

    it('rule 5 — do names are checked against the capability registry', () => {
        const op = clone(SENSOR_OP);
        watch(op).steps[0].do = 'nope.nothing';
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.steps[0].do');
        watch(op).steps[0].do = 'sdr.scan';
        watch(op).steps[0].with = 42;
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.steps[0].with');
    });

    it('rule 5 — do timeout must be > 0 and on_error is continue|end', () => {
        const op = clone(SENSOR_OP);
        watch(op).steps[0].timeout = 0;
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.steps[0].timeout');
        watch(op).steps[0].timeout = 5;
        watch(op).steps[0].on_error = 'retry';
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.steps[0].on_error');
        watch(op).steps[0].on_error = 'continue';
        const res = validateOperation(op);
        expect(res.errors.filter((e) => e.path.startsWith('missions.sdr_mast.watch_rf.steps[0]'))).toEqual([]);
    });

    it('rule 5 — on_exit entries are checked like do steps', () => {
        const op = clone(SENSOR_OP);
        watch(op).on_exit = [{ do: 'nope.nothing' }];
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.on_exit[0].do');
        watch(op).on_exit = 'sdr.stop';
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.on_exit');
    });

    it('rule 4 — repeat_min_s must be >= 1', () => {
        const op = clone(SENSOR_OP);
        watch(op).repeat_min_s = 0;
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.repeat_min_s');
        watch(op).repeat_min_s = 1;
        const res = validateOperation(op);
        expect(res.errors.filter((e) => e.path === 'missions.sdr_mast.watch_rf.repeat_min_s')).toEqual([]);
    });

    it('rule 6 — a namespace used by flight actions and sensor do warns', () => {
        const op = clone(SENSOR_OP);
        delete op.roles.sdr_mast.vehicle;   // same role now also flies
        watch(op).end = 'hold';
        op.missions.sdr_mast.sector = {
            trigger: 'op.start',
            steps: [
                { id: 't', nav: 'takeoff', alt: 10 },
                { id: 'w', nav: 'wp', pos: [30, 31, 50], actions: [{ on: 'reached', do: 'sdr.scan' }] },
            ],
            end: 'hold',
        };
        const res = validateOperation(op);
        expect(res.warnings.some((w) => w.path === 'missions.sdr_mast'
            && w.message.includes("namespace 'sdr' used by flight and sensor missions"))).toBe(true);
    });

    it('rule 6 — no overlap, no claims warning', () => {
        const op = clone(SENSOR_OP);
        watch(op).end = 'hold';
        op.missions.sdr_mast.sector = {
            trigger: 'op.start',
            steps: [
                { id: 't', nav: 'takeoff', alt: 10 },
                { id: 'w', nav: 'wp', pos: [30, 31, 50], actions: [{ on: 'reached', do: 'camera.capture' }] },
            ],
            end: 'hold',
        };
        const res = validateOperation(op);
        expect(res.warnings.some((w) => w.message.includes('used by flight and sensor missions'))).toBe(false);
    });

    it('sensor step kind recognition: do counts toward the exactly-one-kind check', () => {
        const op = clone(SENSOR_OP);
        watch(op).steps[0].emit = 'phone.signal';   // do + emit on one step
        const res = validateOperation(op);
        expect(res.errors.some((e) => e.path === 'missions.sdr_mast.watch_rf.steps[0]'
            && e.message.includes('exactly one of'))).toBe(true);
    });

    it('branch targets resolve across lanes (sensor -> sensor)', () => {
        const op = clone(SENSOR_OP);
        op.missions.sdr_mast.detail = {
            trigger: 'manual',
            steps: [{ id: 'e', emit: 'phone.signal' }],
            end: 'hold',
        };
        watch(op).steps = [
            { id: 'b', branch: { if_event: 'sdr.signal', then: 'detail', else: 'standby' }, timeout: 5, on_timeout: 'else' },
        ];
        watch(op).end = 'hold';
        expect(validateOperation(op).errors).toEqual([]);
    });
});

/* ------------------------------------------------------------------ *
 *  P4A-02 — condition gates, event ttl/target, phases, end, peer_lost  *
 * ------------------------------------------------------------------ */

/**
 * A multi-role op: role 'r' flies m1 (the step under test is appended),
 * 'aux' has two bound vehicles, 'mast' is a static sensor-only role.
 */
const FLEET_TINY = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'fleet_t',
    roles: {
        r: { count: { min: 1, max: 3 } },
        aux: { count: 2 },
        mast: { count: 1, vehicle: 'static' },
    },
    events: { 'ev.one': {}, 'ev.two': {}, 'ev.three': {} },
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
        mast: {
            watch: {
                trigger: 'manual',
                steps: [{ id: 'g', gate: { event: 'ev.two' }, timeout: 5, on_timeout: 'continue' }],
                end: 'hold',
            },
        },
    },
};

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function fstep(op: any): any {
    return op.missions.r.m1.steps;
}

describe('P4A-02 condition gates', () => {
    it('accepts all_of/any_of event terms incl. per-role counts and a static from', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({
            id: 'g',
            gate: {
                all_of: [
                    { event: 'ev.one', from: 'aux', n: 'all' },
                    { event: 'ev.two', from: 'mast', n: 1 },
                    'ev.three',
                ],
            },
            timeout: 60,
            on_timeout: 'rtl',
        });
        fstep(op).push({ id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] });
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('rejects an empty all_of/any_of list', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({ id: 'g', gate: { all_of: [] }, timeout: 60, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.all_of');
        const op2 = clone(FLEET_TINY);
        fstep(op2).push({ id: 'g', gate: { any_of: [] }, timeout: 60, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op2), 'missions.r.m1.steps[2].gate.any_of');
    });

    it('rejects a nested condition list', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({
            id: 'g',
            gate: { all_of: [{ event: 'ev.one', all_of: ['ev.two'] }] },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.all_of[0].all_of');
    });

    it('rejects an unknown role in from', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({
            id: 'g',
            gate: { all_of: [{ event: 'ev.one', from: 'ghost', n: 1 }] },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.all_of[0].from');
    });

    it('rejects n above the role max count', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({
            id: 'g',
            gate: { all_of: [{ event: 'ev.one', from: 'aux', n: 3 }] },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.all_of[0].n');
        // the declared max counts, not min: r allows {min:1,max:3} -> n:3 ok
        const ok = clone(FLEET_TINY);
        fstep(ok).push({
            id: 'g',
            gate: { all_of: [{ event: 'ev.one', from: 'r', n: 3 }] },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expect(validateOperation(ok).errors).toEqual([]);
    });

    it('rejects n without from, from without n, and bad n', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({
            id: 'g',
            gate: { any_of: [{ event: 'ev.one', n: 2 }] },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.any_of[0].n');
        const op2 = clone(FLEET_TINY);
        fstep(op2).push({
            id: 'g',
            gate: { any_of: [{ event: 'ev.one', from: 'aux' }] },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op2), 'missions.r.m1.steps[2].gate.any_of[0].n');
        const op3 = clone(FLEET_TINY);
        fstep(op3).push({
            id: 'g',
            gate: { any_of: [{ event: 'ev.one', from: 'aux', n: 0 }] },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op3), 'missions.r.m1.steps[2].gate.any_of[0].n');
    });

    it('rejects a gate carrying two condition forms', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({
            id: 'g',
            gate: { event: 'ev.one', any_of: ['ev.two'] },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate');
    });

    it('accepts time_at after_start_s and at_ms', () => {
        for (const tg of [{ after_start_s: 300 }, { at_ms: 1727431200000 }]) {
            const op = clone(FLEET_TINY);
            fstep(op).push({ id: 'g', gate: { time_at: tg }, timeout: 7200, on_timeout: 'rtl' });
            const res = validateOperation(op);
            expect(res.errors).toEqual([]);
        }
    });

    it('rejects time_at without exactly one of after_start_s/at_ms', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({
            id: 'g',
            gate: { time_at: { after_start_s: 300, at_ms: 1727431200000 } },
            timeout: 60,
            on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.time_at');
        const op2 = clone(FLEET_TINY);
        fstep(op2).push({ id: 'g', gate: { time_at: {} }, timeout: 60, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op2), 'missions.r.m1.steps[2].gate.time_at');
    });

    it('rejects invalid at_ms / after_start_s', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({ id: 'g', gate: { time_at: { at_ms: -5 } }, timeout: 60, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.time_at.at_ms');
        const op2 = clone(FLEET_TINY);
        fstep(op2).push({ id: 'g', gate: { arrive_at: { after_start_s: 0 } }, timeout: 60, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op2), 'missions.r.m1.steps[2].gate.arrive_at.after_start_s');
    });

    it('warns when timeout is smaller than after_start_s (the backstop fires first)', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({ id: 'g', gate: { time_at: { after_start_s: 300 } }, timeout: 60, on_timeout: 'rtl' });
        const res = validateOperation(op);
        expectWarnAt(res, 'missions.r.m1.steps[2].timeout');
    });

    it('arrive_at is an error in a sensor mission (no next nav item)', () => {
        const op = clone(SENSOR_OP);
        watch(op).steps.splice(1, 0, {
            id: 'g', gate: { arrive_at: { after_start_s: 60 } }, timeout: 120, on_timeout: 'continue',
        });
        expectErrAt(validateOperation(op), 'missions.sdr_mast.watch_rf.steps[1].gate.arrive_at');
    });

    it('arrive_at rejects a gate/branch before its target nav item', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push(
            { id: 'g', gate: { arrive_at: { after_start_s: 600 } }, timeout: 7200, on_timeout: 'rtl' },
            { id: 'g2', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] },
        );
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.arrive_at');
    });

    it('arrive_at needs a following positioned nav item', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({ id: 'g', gate: { arrive_at: { after_start_s: 600 } }, timeout: 7200, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.arrive_at');
        fstep(op).push({ id: 'w2', nav: 'wp', pos: [30.1, 31.1, 50] });
        expect(validateOperation(op).errors).toEqual([]);
    });

    it('accepts known sys.* in gates and warns on an unknown one', () => {
        const op = clone(FLEET_TINY);
        fstep(op).push({ id: 'g', gate: { event: 'sys.peer_lost' }, timeout: 60, on_timeout: 'rtl' });
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.warnings.filter((w) => w.path === 'missions.r.m1.steps[2].gate.event')).toEqual([]);
        const op2 = clone(FLEET_TINY);
        fstep(op2).push({ id: 'g', gate: { event: 'sys.peer_loast' }, timeout: 60, on_timeout: 'rtl' });
        const res2 = validateOperation(op2);
        expect(res2.errors).toEqual([]);
        expectWarnAt(res2, 'missions.r.m1.steps[2].gate.event');
    });

    it('still rejects declaring or emitting sys.* events', () => {
        const op = clone(FLEET_TINY);
        op.events['sys.bogus'] = {};
        expectErrAt(validateOperation(op), 'events.sys.bogus');
        const op2 = clone(FLEET_TINY);
        fstep(op2).push({ id: 'e', emit: 'sys.peer_lost' });
        expectErrAt(validateOperation(op2), 'missions.r.m1.steps[2].emit');
    });
});

describe('P4A-02 event ttl_s / target', () => {
    it('accepts ttl_s in range and a detection target with pos geo', () => {
        const op = clone(FLEET_TINY);
        op.events['det.vehicle'] = {
            payload: { pos: 'geo', unc_m: 'number', conf: 'number' },
            target: 'vehicle',
            ttl_s: 120,
        };
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
    });

    it('rejects ttl_s outside 1..86400 or non-integer', () => {
        for (const v of [0, 86401, 1.5]) {
            const op = clone(FLEET_TINY);
            op.events['ev.one'] = { ttl_s: v };
            expectErrAt(validateOperation(op), 'events.ev.one.ttl_s');
        }
    });

    it('rejects a bad target class name and a target without pos geo', () => {
        const op = clone(FLEET_TINY);
        op.events['det.vehicle'] = { payload: { pos: 'geo' }, target: 'Bad-Name' };
        expectErrAt(validateOperation(op), 'events.det.vehicle.target');
        const op2 = clone(FLEET_TINY);
        op2.events['det.vehicle'] = { payload: { conf: 'number' }, target: 'vehicle' };
        expectErrAt(validateOperation(op2), 'events.det.vehicle.payload.pos');
        const op3 = clone(FLEET_TINY);
        op3.events['det.vehicle'] = { target: 'vehicle' };
        expectErrAt(validateOperation(op3), 'events.det.vehicle.payload.pos');
    });

    it('B4-02 — accepts a non-empty distinct classes list on a target', () => {
        const op = clone(FLEET_TINY);
        op.events['det.person'] = {
            payload: { pos: 'geo', conf: 'number' },
            target: 'person',
            classes: ['human', 'pedestrian'],
        };
        expect(validateOperation(op).errors).toEqual([]);
    });

    it('B4-02 — rejects classes without a target', () => {
        const op = clone(FLEET_TINY);
        op.events['ev.one'] = { classes: ['human'] };
        expectErrAt(validateOperation(op), 'events.ev.one.classes');
    });

    it('B4-02 — rejects an empty classes array', () => {
        const op = clone(FLEET_TINY);
        op.events['det.person'] = {
            payload: { pos: 'geo' }, target: 'person', classes: [],
        };
        expectErrAt(validateOperation(op), 'events.det.person.classes');
    });

    it('B4-02 — rejects duplicate, non-string and >64-char entries', () => {
        const op = clone(FLEET_TINY);
        op.events['det.person'] = {
            payload: { pos: 'geo' }, target: 'person',
            classes: ['human', 'human'],
        };
        expectErrAt(validateOperation(op), 'events.det.person.classes');
        const op2 = clone(FLEET_TINY);
        op2.events['det.person'] = {
            payload: { pos: 'geo' }, target: 'person',
            classes: ['human', 42],
        };
        expectErrAt(validateOperation(op2), 'events.det.person.classes');
        const op3 = clone(FLEET_TINY);
        op3.events['det.person'] = {
            payload: { pos: 'geo' }, target: 'person',
            classes: [`x${'a'.repeat(64)}`],
        };
        expectErrAt(validateOperation(op3), 'events.det.person.classes');
    });
});

describe('P4A-02 phases, end and peer_lost', () => {
    it('accepts enter_on a declared or reserved event; rejects undeclared', () => {
        const op = clone(FLEET_TINY);
        op.phases = [
            { id: 'stage', missions: ['m1'] },
            { id: 'go', missions: ['watch'], enter_on: 'ev.one' },
        ];
        expect(validateOperation(op).errors).toEqual([]);
        op.phases[1].enter_on = 'sys.phase_entered';
        expect(validateOperation(op).errors).toEqual([]);
        op.phases[1].enter_on = 'ghost.event';
        expectErrAt(validateOperation(op), 'phases[1].enter_on');
    });

    it('accepts the end rule (list on, * then) and validates roles/actions', () => {
        const op = clone(FLEET_TINY);
        op.end = { on: ['ev.one', 'sys.op_end'], then: { r: 'rtl', '*': 'hold' } };
        expect(validateOperation(op).errors).toEqual([]);
        const op2 = clone(FLEET_TINY);
        op2.end = { on: 'ev.one', then: { ghost: 'rtl' } };
        expectErrAt(validateOperation(op2), 'end.then.ghost');
        const op3 = clone(FLEET_TINY);
        op3.end = { on: 'ev.one', then: { r: 'park' } };
        expectErrAt(validateOperation(op3), 'end.then.r');
        const op4 = clone(FLEET_TINY);
        op4.end = { on: [], then: { r: 'hold' } };
        expectErrAt(validateOperation(op4), 'end.on');
        const op5 = clone(FLEET_TINY);
        op5.end = { on: 'ghost.event', then: { r: 'hold' } };
        expectErrAt(validateOperation(op5), 'end.on');
    });

    it('a sensor-only role may only be told to hold at op end', () => {
        const op = clone(FLEET_TINY);
        op.end = { on: 'ev.one', then: { mast: 'hold', r: 'rtl', aux: 'hold' } };
        expect(validateOperation(op).errors).toEqual([]);
        op.end.then.mast = 'rtl';
        expectErrAt(validateOperation(op), 'end.then.mast');
    });

    it("'*' may not give a non-hold end action to an unlisted sensor-only role", () => {
        const op = clone(FLEET_TINY);
        op.end = { on: 'ev.one', then: { '*': 'rtl' } };
        expectErrAt(validateOperation(op), 'end.then.*');
        op.end.then = { mast: 'hold', aux: 'hold', '*': 'rtl' };
        expect(validateOperation(op).errors).toEqual([]);
    });

    it('warns when end.then leaves a role without an end action', () => {
        const op = clone(FLEET_TINY);
        op.end = { on: 'ev.one', then: { r: 'rtl' } };
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.warnings.some((w) => w.path === 'end.then')).toBe(true);
    });

    it('accepts peer_lost incl. hold_gates; hold_gates on other handlers is an error', () => {
        const op = clone(FLEET_TINY);
        op.handlers = { peer_lost: 'hold_gates', comm_lost: 'continue' };
        expect(validateOperation(op).errors).toEqual([]);
        const op2 = clone(FLEET_TINY);
        op2.handlers = { comm_lost: 'hold_gates' };
        expectErrAt(validateOperation(op2), 'handlers.comm_lost');
        const op3 = clone(FLEET_TINY);
        op3.handlers = { peer_lost: 'hover' };
        expectErrAt(validateOperation(op3), 'handlers.peer_lost');
    });
});

/* ------------------------------------------------------------------ *
 *  P4A-12 — operation fences                                           *
 * ------------------------------------------------------------------ */

const FENCE_POLY = { id: 'zone', shape: 'polygon', keep: 'inside', hard: true, points: [[30, 31], [30, 31.5], [30.5, 31.5]], max_dist_m: 250 };
const FENCE_CIRC = { id: 'tower', shape: 'circle', keep: 'outside', hard: false, center: [30.2, 31.2], radius_m: 150 };
const FENCE_LINE = { id: 'river', shape: 'line', keep: 'outside', hard: true, points: [[29.9, 31], [30.9, 31]] };

describe('P4A-12 operation fences', () => {
    it('accepts all three shapes plus a role-scoped fence', () => {
        const op = clone(FLEET_TINY);
        op.fences = [FENCE_POLY, FENCE_CIRC, FENCE_LINE,
            { id: 'lane', shape: 'line', keep: 'inside', hard: true, points: [[30, 31], [30.5, 31]], roles: ['r', 'aux'] }];
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.warnings).toEqual([]);
    });

    it('rejects a non-array fences and a non-object fence', () => {
        const op = clone(FLEET_TINY);
        op.fences = FENCE_POLY;
        expectErrAt(validateOperation(op), 'fences');
        const op2 = clone(FLEET_TINY);
        op2.fences = ['zone'];
        expectErrAt(validateOperation(op2), 'fences[0]');
    });

    it('rejects a bad id and a duplicate id', () => {
        const op = clone(FLEET_TINY);
        op.fences = [{ ...FENCE_POLY, id: 'Bad Id' }];
        expectErrAt(validateOperation(op), 'fences[0].id');
        const op2 = clone(FLEET_TINY);
        op2.fences = [FENCE_POLY, { ...FENCE_CIRC, id: 'zone' }];
        expectErrAt(validateOperation(op2), 'fences[1].id');
    });

    it('rejects an unknown shape / keep and a missing hard', () => {
        const op = clone(FLEET_TINY);
        op.fences = [{ ...FENCE_POLY, shape: 'box' }];
        expectErrAt(validateOperation(op), 'fences[0].shape');
        const op2 = clone(FLEET_TINY);
        op2.fences = [{ ...FENCE_POLY, keep: 'around' }];
        expectErrAt(validateOperation(op2), 'fences[0].keep');
        const op3 = clone(FLEET_TINY);
        op3.fences = [{ id: 'zone', shape: 'polygon', keep: 'inside', points: FENCE_POLY.points }];
        expectErrAt(validateOperation(op3), 'fences[0].hard');
    });

    it('rejects a polygon under 3 points and a line under 2', () => {
        const op = clone(FLEET_TINY);
        op.fences = [{ ...FENCE_POLY, points: [[30, 31], [30.5, 31.5]] }];
        expectErrAt(validateOperation(op), 'fences[0].points');
        const op2 = clone(FLEET_TINY);
        op2.fences = [{ ...FENCE_LINE, points: [[30, 31]] }];
        expectErrAt(validateOperation(op2), 'fences[0].points');
        const op3 = clone(FLEET_TINY);
        op3.fences = [{ id: 'zone', shape: 'polygon', keep: 'inside', hard: true }];
        expectErrAt(validateOperation(op3), 'fences[0].points');
    });

    it('rejects a circle without center or with radius_m <= 0', () => {
        const op = clone(FLEET_TINY);
        op.fences = [{ id: 'tower', shape: 'circle', keep: 'outside', hard: true, radius_m: 150 }];
        expectErrAt(validateOperation(op), 'fences[0].center');
        const op2 = clone(FLEET_TINY);
        op2.fences = [{ ...FENCE_CIRC, radius_m: 0 }];
        expectErrAt(validateOperation(op2), 'fences[0].radius_m');
        const op3 = clone(FLEET_TINY);
        op3.fences = [{ id: 'tower', shape: 'circle', keep: 'outside', hard: true, center: [30.2, 31.2] }];
        expectErrAt(validateOperation(op3), 'fences[0].radius_m');
    });

    it('rejects a malformed fence point and a negative max_dist_m', () => {
        const op = clone(FLEET_TINY);
        op.fences = [{ ...FENCE_POLY, points: [[30, 31, 50], [30, 31.5], [30.5, 31.5]] }];
        expectErrAt(validateOperation(op), 'fences[0].points[0]');
        const op2 = clone(FLEET_TINY);
        op2.fences = [{ ...FENCE_POLY, points: [[95, 31], [30, 31.5], [30.5, 31.5]] }];
        expectErrAt(validateOperation(op2), 'fences[0].points[0][0]');
        const op3 = clone(FLEET_TINY);
        op3.fences = [{ ...FENCE_POLY, max_dist_m: -5 }];
        expectErrAt(validateOperation(op3), 'fences[0].max_dist_m');
    });

    it('rejects an undeclared role in roles', () => {
        const op = clone(FLEET_TINY);
        op.fences = [{ ...FENCE_LINE, roles: ['r', 'ghost'] }];
        expectErrAt(validateOperation(op), 'fences[0].roles[1]');
        const op2 = clone(FLEET_TINY);
        op2.fences = [{ ...FENCE_LINE, roles: [] }];
        expectErrAt(validateOperation(op2), 'fences[0].roles');
        const op3 = clone(FLEET_TINY);
        op3.fences = [{ ...FENCE_LINE, roles: 'r' }];
        expectErrAt(validateOperation(op3), 'fences[0].roles');
    });

    it('warns (not errors) when roles covers only static roles', () => {
        const op = clone(FLEET_TINY);
        op.fences = [{ ...FENCE_LINE, roles: ['mast'] }];
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'fences[0].roles');
        // mixed static + flying stays clean
        const op2 = clone(FLEET_TINY);
        op2.fences = [{ ...FENCE_LINE, roles: ['mast', 'r'] }];
        const res2 = validateOperation(op2);
        expect(res2.warnings.filter((w) => w.path === 'fences[0].roles')).toEqual([]);
    });

    it('warns on geometry keys that do not match the shape', () => {
        const op = clone(FLEET_TINY);
        op.fences = [{ ...FENCE_CIRC, points: [[30, 31]] }];
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'fences[0].points');
        const op2 = clone(FLEET_TINY);
        op2.fences = [{ ...FENCE_POLY, center: [30, 31], bogus: 1 }];
        const res2 = validateOperation(op2);
        expectWarnAt(res2, 'fences[0].center');
        expectWarnAt(res2, 'fences[0].bogus');
    });
});

/* ------------------------------------------------------------------ *
 *  P4F-01 — sticky facts: persist, max_age_s, sticky emit in a loop    *
 * ------------------------------------------------------------------ */

/** op with one sticky event ('fact.hit'), one detection, one signal. */
const STICKY_TINY = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'sticky_t',
    roles: { r: { count: 2 } },
    events: {
        'fact.hit': { persist: 'run', payload: { pos: 'geo', conf: 'number' } },
        'see.person': { target: 'person', payload: { pos: 'geo' } },
        'go.now': { ttl_s: 60 },
    },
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

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function sstep(op: any): any {
    return op.missions.r.m1.steps;
}

function expectErrCode(res: ValidationResult, code: string): void {
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.message.includes(code))).toBe(true);
}

describe('P4F-01 sticky facts — event declarations', () => {
    it('accepts persist:run, an implicit fact via target, and a ttl signal', () => {
        const res = validateOperation(clone(STICKY_TINY));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('E_STICKY_TTL: persist:run forbids ttl_s', () => {
        const op = clone(STICKY_TINY);
        op.events['fact.hit'].ttl_s = 60;
        expectErrCode(validateOperation(op), 'E_STICKY_TTL');
    });

    it('E_STICKY_TARGET_TTL: a detection may not be persist:ttl', () => {
        const op = clone(STICKY_TINY);
        op.events['see.person'].persist = 'ttl';
        expectErrCode(validateOperation(op), 'E_STICKY_TARGET_TTL');
    });

    it('ttl_s on a detection is a warning, not an error (it is ignored)', () => {
        const op = clone(STICKY_TINY);
        op.events['see.person'].ttl_s = 120;
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'events.see.person.ttl_s');
    });

    it('rejects an unknown persist value', () => {
        const op = clone(STICKY_TINY);
        op.events['fact.hit'].persist = 'forever';
        expectErrAt(validateOperation(op), 'events.fact.hit.persist');
    });

    it('E_STICKY_PAYLOAD: a fact must declare its payload', () => {
        const op = clone(STICKY_TINY);
        delete op.events['fact.hit'].payload;
        expectErrCode(validateOperation(op), 'E_STICKY_PAYLOAD');
    });

    it('E_STICKY_PAYLOAD: the declared payload estimate is bounded at 2 KB', () => {
        const op = clone(STICKY_TINY);
        const big: Record<string, string> = {};
        for (let i = 0; i < 20; ++i) big['field_' + i] = 'string';
        op.events['fact.hit'].payload = big;
        expectErrCode(validateOperation(op), 'E_STICKY_PAYLOAD');
    });

    it('E_STICKY_COUNT: at most 64 sticky names per operation', () => {
        const op = clone(STICKY_TINY);
        for (let i = 0; i < 63; ++i) {
            op.events['fact.f' + i] = { persist: 'run', payload: { n: 'number' } };
        }
        // 63 new + fact.hit + see.person = 65 facts
        expectErrCode(validateOperation(op), 'E_STICKY_COUNT');
    });
});

describe('P4F-01 sticky facts — max_age_s', () => {
    it('accepts max_age_s on a sticky gate event, a cond term, and a branch', () => {
        const op = clone(STICKY_TINY);
        sstep(op).push({ id: 'g', gate: { event: 'fact.hit', max_age_s: 600 }, timeout: 60, on_timeout: 'rtl' });
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        const op2 = clone(STICKY_TINY);
        sstep(op2).push({
            id: 'g',
            gate: { all_of: [{ event: 'see.person', from: 'r', n: 1, max_age_s: 900 }] },
            timeout: 60, on_timeout: 'rtl',
        });
        expect(validateOperation(op2).errors).toEqual([]);
        const op3 = clone(STICKY_TINY);
        sstep(op3).push({
            id: 'b',
            branch: { if_event: 'fact.hit', then: 'm1', else: 'standby', max_age_s: 300 },
            timeout: 60, on_timeout: 'else',
        });
        const res3 = validateOperation(op3);
        // the self-branch is a warning, not an error
        expect(res3.errors).toEqual([]);
    });

    it('E_MAXAGE_NOT_STICKY: on a ttl event, a reserved event, an undeclared event', () => {
        const op = clone(STICKY_TINY);
        sstep(op).push({ id: 'g', gate: { event: 'go.now', max_age_s: 60 }, timeout: 60, on_timeout: 'rtl' });
        expectErrCode(validateOperation(op), 'E_MAXAGE_NOT_STICKY');
        const op2 = clone(STICKY_TINY);
        sstep(op2).push({ id: 'g', gate: { event: 'op.start', max_age_s: 60 }, timeout: 60, on_timeout: 'rtl' });
        expectErrCode(validateOperation(op2), 'E_MAXAGE_NOT_STICKY');
        const op3 = clone(STICKY_TINY);
        sstep(op3).push({
            id: 'g',
            gate: { all_of: [{ event: 'go.now', max_age_s: 60 }, 'fact.hit'] },
            timeout: 60, on_timeout: 'rtl',
        });
        expectErrCode(validateOperation(op3), 'E_MAXAGE_NOT_STICKY');
        const op4 = clone(STICKY_TINY);
        sstep(op4).push({
            id: 'b',
            branch: { if_event: 'go.now', then: 'm1', max_age_s: 60 },
            timeout: 60, on_timeout: 'rtl',
        });
        expectErrCode(validateOperation(op4), 'E_MAXAGE_NOT_STICKY');
    });

    it('rejects a non-integer / out-of-range max_age_s', () => {
        const op = clone(STICKY_TINY);
        sstep(op).push({ id: 'g', gate: { event: 'fact.hit', max_age_s: 1.5 }, timeout: 60, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.max_age_s');
        const op2 = clone(STICKY_TINY);
        sstep(op2).push({ id: 'g', gate: { event: 'fact.hit', max_age_s: 0 }, timeout: 60, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op2), 'missions.r.m1.steps[2].gate.max_age_s');
        const op3 = clone(STICKY_TINY);
        sstep(op3).push({ id: 'g', gate: { event: 'fact.hit', max_age_s: 86401 }, timeout: 60, on_timeout: 'rtl' });
        expectErrAt(validateOperation(op3), 'missions.r.m1.steps[2].gate.max_age_s');
    });

    it('rejects gate-level max_age_s on the all_of/any_of/time forms', () => {
        const op = clone(STICKY_TINY);
        sstep(op).push({
            id: 'g',
            gate: { all_of: ['fact.hit'], max_age_s: 60 },
            timeout: 60, on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[2].gate.max_age_s');
        const op2 = clone(STICKY_TINY);
        sstep(op2).push({
            id: 'g',
            gate: { time_at: { after_start_s: 30 }, max_age_s: 60 },
            timeout: 60, on_timeout: 'rtl',
        });
        expectErrAt(validateOperation(op2), 'missions.r.m1.steps[2].gate.max_age_s');
    });
});

describe('P4F-01 sticky facts — emit inside a repeating mission', () => {
    it('W_STICKY_LOOP: warns on a sticky emit in an end:repeat sensor mission', () => {
        const op = clone(STICKY_TINY);
        op.missions.r.scan = {
            trigger: 'manual',
            steps: [
                { id: 'g', gate: { event: 'go.now' }, timeout: 5, on_timeout: 'continue' },
                { id: 'e', emit: 'fact.hit', payload: { pos: [30, 31, 50], conf: 0.9 } },
            ],
            end: 'repeat',
        };
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.warnings.some((w) => w.path === 'missions.r.scan.steps[1].emit'
            && w.message.includes('W_STICKY_LOOP'))).toBe(true);
    });

    it('W_STICKY_LOOP: warns on a sticky emit inside a branch cycle', () => {
        const op = clone(STICKY_TINY);
        // m1 branches back to itself (a loop), and emits a fact first
        sstep(op).push({ id: 'e', emit: 'fact.hit', payload: { pos: [30, 31, 50] } });
        sstep(op).push({
            id: 'b',
            branch: { if_event: 'go.now', then: 'm1', else: 'standby' },
            timeout: 10, on_timeout: 'else',
        });
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.warnings.some((w) => w.path === 'missions.r.m1.steps[2].emit'
            && w.message.includes('W_STICKY_LOOP'))).toBe(true);
    });

    it('no warning for a sticky emit in a mission that cannot repeat', () => {
        const op = clone(STICKY_TINY);
        sstep(op).push({ id: 'e', emit: 'fact.hit', payload: { pos: [30, 31, 50] } });
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expect(res.warnings.some((w) => w.message.includes('W_STICKY_LOOP'))).toBe(false);
    });
});

/* ------------------------------------------------------------------ *
 *  P4B-09 — approvals: launch never auto, gated actions on holds,     *
 *  deliver hover_s >= approval_timeout_s                              *
 * ------------------------------------------------------------------ */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opGroundRole(approval: unknown, hover_s: number, timeout_s?: number): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'g',
        params: timeout_s === undefined ? { approval_timeout_s: 120 } : { approval_timeout_s: timeout_s },
        roles: { amb: { count: 1, vehicle: 'copter', start: 'ground', auto_launch: true } },
        missions: {
            amb: {
                deliver_med: {
                    trigger: 'manual',
                    gen: { type: 'deliver', params: { to: [30, 31], transit_alt: 60, drop_alt: 8, hover_s } },
                    each_point: { actions: [{ on: 'reached', do: 'payload.release', approval: 'operator' }] },
                    approval,
                    end: 'hold',
                },
            },
        },
    };
}

describe('P4B-09 approvals', () => {
    it('launch can never be auto: a ground-start auto_launch role rejects approval:auto templates', () => {
        const res = validateOperation(opGroundRole('auto', 150));
        expectErrAt(res, 'missions.amb.deliver_med.approval');
    });

    it('accepts a ground-start auto_launch role with operator approval', () => {
        const res = validateOperation(opGroundRole('operator', 150));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('auto_launch without start:ground is an error', () => {
        const op = clone(TINY);
        op.roles.r.auto_launch = true;
        expectErrAt(validateOperation(op), 'roles.r.auto_launch');
    });

    it('an approval-gated step action on a non-hold nav step is rejected', () => {
        const op = clone(TINY);
        m1(op).steps[1].actions = [{ on: 'reached', do: 'camera.capture', approval: 'operator' }];
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].actions[0].approval');
    });

    it('an approval-gated step action on a turns/unlim loiter is rejected', () => {
        const op = clone(TINY);
        m1(op).steps[1] = {
            id: 'w', nav: 'loiter', pos: [30, 31, 50], turns: 3,
            actions: [{ on: 'reached', do: 'camera.capture', approval: { auto_with_veto: 30 } }],
        };
        expectErrAt(validateOperation(op), 'missions.r.m1.steps[1].actions[0].approval');
    });

    it('an approval-gated step action on a timed loiter is accepted', () => {
        const op = clone(TINY);
        m1(op).steps[1] = {
            id: 'w', nav: 'loiter', pos: [30, 31, 50], time: 130,
            actions: [{ on: 'reached', do: 'camera.capture', approval: 'operator' }],
        };
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
    });

    it('an approval-gated each_point action on a hold-less generator is rejected', () => {
        const op = clone(TINY);
        m1(op).gen = { type: 'orbit', params: { center: [30, 31], r: 100, turns: 4, alt: 50 } };
        m1(op).each_point = { actions: [{ on: 'reached', do: 'camera.capture', approval: 'operator' }] };
        expectErrAt(validateOperation(op), 'missions.r.m1.each_point.actions[0].approval');
    });

    it('deliver hover_s below approval_timeout_s is rejected', () => {
        const res = validateOperation(opGroundRole('operator', 60));
        expectErrAt(res, 'missions.amb.deliver_med.gen.params.hover_s');
    });

    it('deliver hover_s is compared against the declared approval_timeout_s', () => {
        // 100 >= default 120? no - below the default -> error
        expectErrAt(validateOperation(opGroundRole('operator', 100)), 'missions.amb.deliver_med.gen.params.hover_s');
        // the same 100 against a declared 90 s timeout passes
        const res = validateOperation(opGroundRole('operator', 100, 90));
        expect(res.errors).toEqual([]);
    });
});

/* ------------------------------------------------------------------ *
 *  MP-0518 — automatic ground launch: approval 'auto' compiles only    *
 *  under the params.allow_auto_physical signed-plan opt-in            *
 * ------------------------------------------------------------------ */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opAutoLaunchRole(precheck?: unknown): any {
    const op = opGroundRole('auto', 150);
    op.params.allow_auto_physical = true;
    op.missions.amb.deliver_med.precheck = precheck ?? ['${self.bat >= 50}'];
    return op;
}

describe('MP-0518 automatic ground launch', () => {
    it('approval:auto compiles on a ground-start auto_launch role when the op opts in', () => {
        const res = validateOperation(opAutoLaunchRole());
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('approval:auto without the opt-in is still an error', () => {
        const op = opGroundRole('auto', 150);
        op.missions.amb.deliver_med.precheck = ['${self.bat >= 50}'];
        expectErrAt(validateOperation(op), 'missions.amb.deliver_med.approval');
    });

    it('an auto-launch template with no prechecks warns', () => {
        const res = validateOperation(opAutoLaunchRole([]));
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'missions.amb.deliver_med.precheck');
    });

    it('a launch.missions template may be auto when the op opts in', () => {
        const op = opLaunchRole();
        op.params.allow_auto_physical = true;
        op.missions.amb.deliver_med.approval = 'auto';
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
    });
});

/* ------------------------------------------------------------------ *
 *  P4F-04 — the role launch envelope (unattended launch grant)        *
 * ------------------------------------------------------------------ */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opLaunchRole(): any {
    // a valid launch op: geofence 'rtl', op area, layers, an 'operator'
    // template in launch.missions and a plain flight mission to reuse.
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'lg',
        params: { launch_min_bat: 60, approval_timeout_s: 90 },
        area: [
            [-35.357872, 149.15973],
            [-35.357872, 149.170744],
            [-35.368652, 149.170744],
            [-35.368652, 149.15973],
        ],
        alt_layers: { base: 40, step: 6, count: 4 },
        roles: {
            searcher: { count: 1, vehicle: 'copter' },
            amb: {
                count: 1, vehicle: 'copter', start: 'ground', auto_launch: true, layer: 1,
                launch: {
                    sources: ['gcs', 'searcher'],
                    missions: ['deliver_med'],
                    area: 'op.area',
                    max_alt_m: 80, max_range_m: 3000, max_flight_s: 900,
                    min_bat: 70, valid_for_s: 14400, max_launches: 1,
                },
            },
        },
        missions: {
            searcher: {
                hold_home: {
                    trigger: 'op.start',
                    steps: [{ id: 't', nav: 'takeoff', alt: 46 }],
                    end: 'hold',
                },
            },
            amb: {
                deliver_med: {
                    trigger: 'manual',
                    gen: { type: 'deliver', params: { to: [30, 31], transit_alt: 60, drop_alt: 8, hover_s: 150 } },
                    each_point: { actions: [{ on: 'reached', do: 'payload.release', approval: 'operator' }] },
                    approval: 'operator',
                    end: 'hold',
                },
            },
        },
        handlers: { geofence: 'rtl' },
    };
}

describe('P4F-04 role launch envelope', () => {
    it('accepts a valid launch role', () => {
        const res = validateOperation(opLaunchRole());
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('launch is an object', () => {
        const op = opLaunchRole();
        op.roles.amb.launch = 'everything';
        expectErrAt(validateOperation(op), 'roles.amb.launch');
    });

    it('launch requires start:ground + auto_launch:true', () => {
        const op = opLaunchRole();
        op.roles.amb.auto_launch = false;
        expectErrAt(validateOperation(op), 'roles.amb.launch');
        const op2 = opLaunchRole();
        op2.roles.amb.start = 'air';
        expectErrAt(validateOperation(op2), 'roles.amb.launch');
    });

    it('a static role may not declare launch', () => {
        const op = opLaunchRole();
        op.roles.amb.vehicle = 'static';
        expectErrAt(validateOperation(op), 'roles.amb.launch');
    });

    it('an unknown launch key is a forward-compat warning', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.future_field = 1;
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'roles.amb.launch.future_field');
    });

    it('sources must be a non-empty array', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.sources = [];
        expectErrAt(validateOperation(op), 'roles.amb.launch.sources');
    });

    it('each source is a role of this op, gcs or self', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.sources = ['gcs', 'bogus_role'];
        expectErrAt(validateOperation(op), 'roles.amb.launch.sources[1]');
    });

    it('a role listing itself as a source warns', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.sources = ['gcs', 'amb'];
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'roles.amb.launch.sources[1]');
    });

    it('missions must be a non-empty array', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.missions = [];
        expectErrAt(validateOperation(op), 'roles.amb.launch.missions');
    });

    it('each launch mission must be a mission of this role', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.missions = ['bogus'];
        expectErrAt(validateOperation(op), 'roles.amb.launch.missions[0]');
    });

    it('a sensor mission cannot launch', () => {
        const op = opLaunchRole();
        op.missions.amb.watch_sdr = {
            trigger: 'manual',
            steps: [{ id: 's', do: 'sdr.scan', with: { f_start: 1, f_end: 2 } }],
            end: 'hold',
        };
        op.roles.amb.launch.missions = ['watch_sdr'];
        expectErrAt(validateOperation(op), 'roles.amb.launch.missions[0]');
    });

    it('a launch mission approval can never be auto', () => {
        const op = opLaunchRole();
        op.missions.amb.deliver_med.approval = 'auto';
        expectErrAt(validateOperation(op), 'roles.amb.launch.missions[0].approval');
    });

    it('auto_with_veto is accepted on a launch.missions template', () => {
        const op = opLaunchRole();
        op.missions.amb.deliver_med.approval = { auto_with_veto: 30 };
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
    });

    it('auto_with_veto stays rejected on a ground-role template NOT in launch.missions', () => {
        const op = opLaunchRole();
        op.missions.amb.side_trip = {
            trigger: 'manual',
            gen: { type: 'orbit', params: { center: [30, 31], r: 100, turns: 4, alt: 50 } },
            approval: { auto_with_veto: 30 },
            end: 'hold',
        };
        expectErrAt(validateOperation(op), 'missions.amb.side_trip.approval');
    });

    it('launch.area op.area needs a declared op area', () => {
        const op = opLaunchRole();
        delete op.area;
        expectErrAt(validateOperation(op), 'roles.amb.launch.area');
    });

    it('launch.area must be convex', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.area = [
            [-35.358, 149.160], [-35.366, 149.160], [-35.362, 149.163],
            [-35.366, 149.170], [-35.358, 149.170],
        ];
        expectErrAt(validateOperation(op), 'roles.amb.launch.area');
    });

    it('launch.area needs 3..200 points', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.area = [[-35.36, 149.16], [-35.37, 149.17]];
        expectErrAt(validateOperation(op), 'roles.amb.launch.area');
    });

    it('launch.area outside op.area warns', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.area = [
            [-35.30, 149.10], [-35.30, 149.11], [-35.31, 149.11], [-35.31, 149.10],
        ];
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'roles.amb.launch.area');
    });

    it('the role layer altitude must fit under max_alt_m', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.max_alt_m = 44;   // layer 1 = 40 + 1*6 = 46
        expectErrAt(validateOperation(op), 'roles.amb.launch.max_alt_m');
    });

    it('numeric ranges are enforced', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.max_alt_m = 600;
        expectErrAt(validateOperation(op), 'roles.amb.launch.max_alt_m');
        const op2 = opLaunchRole();
        op2.roles.amb.launch.max_range_m = 10;
        expectErrAt(validateOperation(op2), 'roles.amb.launch.max_range_m');
        const op3 = opLaunchRole();
        op3.roles.amb.launch.max_flight_s = 30;
        expectErrAt(validateOperation(op3), 'roles.amb.launch.max_flight_s');
        const op4 = opLaunchRole();
        op4.roles.amb.launch.valid_for_s = 90000;
        expectErrAt(validateOperation(op4), 'roles.amb.launch.valid_for_s');
        const op5 = opLaunchRole();
        op5.roles.amb.launch.max_launches = 4;
        expectErrAt(validateOperation(op5), 'roles.amb.launch.max_launches');
    });

    it('required numerics must be present', () => {
        const op = opLaunchRole();
        delete op.roles.amb.launch.max_alt_m;
        expectErrAt(validateOperation(op), 'roles.amb.launch.max_alt_m');
    });

    it('min_bat below params.launch_min_bat warns', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.min_bat = 50;    // < launch_min_bat 60
        const res = validateOperation(op);
        expect(res.errors).toEqual([]);
        expectWarnAt(res, 'roles.amb.launch.min_bat');
    });

    it('min_bat out of range is an error', () => {
        const op = opLaunchRole();
        op.roles.amb.launch.min_bat = 10;
        expectErrAt(validateOperation(op), 'roles.amb.launch.min_bat');
    });

    it('a launch role needs handlers.geofence rtl or land (D6)', () => {
        const op = opLaunchRole();
        delete op.handlers.geofence;
        expectErrAt(validateOperation(op), 'roles.amb.launch');
        const op2 = opLaunchRole();
        op2.handlers.geofence = 'continue';
        expectErrAt(validateOperation(op2), 'roles.amb.launch');
    });
});
