/**
 * TASK-03 — compile.test.ts
 *
 * Golden assertions for the nav emitters, set-step placement, the end
 * block per vehicle class, manifest coverage invariants, and the loud
 * "requires TASK-0X" failures for gate/branch/actions. Also the mavConst
 * cross-check against the generated bundle and the v1-codec comparison
 * (TASK-03 verification section).
 */
import { compileOperation, CompileResult } from '../compile';
import { fn_registryFromUnitCaps } from '../capRegistry';
import type { UnitCapabilities } from '../capTypes';
import * as M from '../mavConst';
import { mavlink20 } from '../../../js_mavlink_v2.js';
import * as js_andruavMessages from '../../../protocol/messages/js_andruavMessages.js';
import { fn_encodeDEMissionV1 } from '../../../plan/js_plan_de_v1_codec.js';
import type { MissionSegment } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

/** one role r (copter), one mission m1 — steps filled per test. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opWith(steps: unknown[], extra?: Record<string, unknown>): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 't',
        roles: { r: { count: 1 } },
        events: { 'ev.one': {}, 'search.done': { payload: { conf: 'number' } } },
        missions: {
            r: {
                m1: {
                    trigger: 'op.start',
                    steps,
                    end: 'hold',
                    ...(extra ?? {}),
                },
            },
        },
    };
}

function compile(op: unknown, vehicle: 'copter' | 'plane' | 'rover' = 'copter'): CompileResult {
    return compileOperation(op, { role: 'r', vehicle });
}

/* ------------------------------------------------------------------ *
 *  mavConst vs the generated bundle                                    *
 * ------------------------------------------------------------------ */

describe('mavConst cross-check (R9)', () => {
    it('every constant equals the generated mavlink20 value', () => {
        const pairs: [number, number][] = [
            [M.MAV_CMD_NAV_WAYPOINT, mavlink20.MAV_CMD_NAV_WAYPOINT],
            [M.MAV_CMD_NAV_LOITER_UNLIM, mavlink20.MAV_CMD_NAV_LOITER_UNLIM],
            [M.MAV_CMD_NAV_LOITER_TURNS, mavlink20.MAV_CMD_NAV_LOITER_TURNS],
            [M.MAV_CMD_NAV_LOITER_TIME, mavlink20.MAV_CMD_NAV_LOITER_TIME],
            [M.MAV_CMD_NAV_RETURN_TO_LAUNCH, mavlink20.MAV_CMD_NAV_RETURN_TO_LAUNCH],
            [M.MAV_CMD_NAV_LAND, mavlink20.MAV_CMD_NAV_LAND],
            [M.MAV_CMD_NAV_TAKEOFF, mavlink20.MAV_CMD_NAV_TAKEOFF],
            [M.MAV_CMD_NAV_GUIDED_ENABLE, mavlink20.MAV_CMD_NAV_GUIDED_ENABLE],
            [M.MAV_CMD_NAV_DELAY, mavlink20.MAV_CMD_NAV_DELAY],
            [M.MAV_CMD_CONDITION_YAW, mavlink20.MAV_CMD_CONDITION_YAW],
            [M.MAV_CMD_DO_CHANGE_SPEED, mavlink20.MAV_CMD_DO_CHANGE_SPEED],
            [M.MAV_FRAME_GLOBAL, mavlink20.MAV_FRAME_GLOBAL],
            [M.MAV_FRAME_MISSION, mavlink20.MAV_FRAME_MISSION],
            [M.MAV_FRAME_GLOBAL_RELATIVE_ALT, mavlink20.MAV_FRAME_GLOBAL_RELATIVE_ALT],
            [M.MAV_FRAME_GLOBAL_TERRAIN_ALT, mavlink20.MAV_FRAME_GLOBAL_TERRAIN_ALT],
        ];
        for (const [ours, theirs] of pairs) {
            expect(ours).toBe(theirs);
        }
    });
});

/* ------------------------------------------------------------------ *
 *  Reference seq-table: takeoff -> wp -> rtl, end:"hold"               *
 * ------------------------------------------------------------------ */

describe('reference seq table', () => {
    const res = compile(opWith([
        { id: 't', nav: 'takeoff', alt: 10, pos: [30, 31] },
        { id: 'w', nav: 'wp', pos: [30.1, 31.2, 60] },
        { id: 'r', nav: 'rtl' },
    ]));

    it('compiles to the exact fc_items array', () => {
        expect(res.ok).toBe(true);
        expect(res.package?.fc_items).toEqual([
            { c: M.MAV_CMD_NAV_TAKEOFF, ft: 3, mv: [0, 0, 0, 0, 30, 31, 10] },
            { c: M.MAV_CMD_NAV_WAYPOINT, ft: 3, mv: [0, 5, 0, 0, 30.1, 31.2, 60] },
            { c: M.MAV_CMD_NAV_RETURN_TO_LAUNCH, ft: 2, mv: [0, 0, 0, 0, 0, 0, 0] },
            // end block: hold(backstop) + contingency + unbounded guard.
            // After rtl the vehicle is at home: hold at the current position
            // (lat/lng 0) at the last known alt — never back at the last wp.
            { c: M.MAV_CMD_NAV_LOITER_TIME, ft: 3, mv: [300, 0, 0, 0, 0, 0, 60] },
            { c: M.MAV_CMD_NAV_RETURN_TO_LAUNCH, ft: 2, mv: [0, 0, 0, 0, 0, 0, 0] },
            { c: M.MAV_CMD_NAV_LOITER_UNLIM, ft: 3, mv: [0, 0, 0, 0, 0, 0, 60] },
        ]);
    });

    it('emits the exact manifest table', () => {
        expect(res.package?.manifest).toEqual([
            { seq: 1, mission: 'm1', step: 't', kind: 'nav.takeoff' },
            { seq: 2, mission: 'm1', step: 'w', kind: 'nav.wp' },
            { seq: 3, mission: 'm1', step: 'r', kind: 'nav.rtl' },
            { seq: 4, mission: 'm1', step: 'end', kind: 'end.hold' },
            { seq: 5, mission: 'm1', step: 'end', kind: 'end.contingency' },
            { seq: 6, mission: 'm1', step: 'end', kind: 'end.guard' },
        ]);
    });

    it('records the segment table', () => {
        expect(res.package?.missions.m1).toEqual({
            trigger: { type: 'op.start' },
            priority: 0,
            segment: { start: 1, end: 6 },
            end_state: 'hold',
            end_backstop: { timeout: 300, then: 'rtl' },
        });
    });
});

/* ------------------------------------------------------------------ *
 *  Every nav kind                                                      *
 * ------------------------------------------------------------------ */

describe('nav kinds', () => {
    it('loiter time / turns / unlim emit the right commands', () => {
        const res = compile(opWith([
            { id: 'l1', nav: 'loiter', pos: [30, 31, 50], time: 30 },
            { id: 'l2', nav: 'loiter', pos: [30, 31, 50], turns: 3, radius: 40 },
            { id: 'l3', nav: 'loiter', pos: [30, 31, 50], unlim: true },
        ]));
        expect(res.package?.fc_items.slice(0, 3)).toEqual([
            { c: M.MAV_CMD_NAV_LOITER_TIME, ft: 3, mv: [30, 0, 0, 0, 30, 31, 50] },
            { c: M.MAV_CMD_NAV_LOITER_TURNS, ft: 3, mv: [3, 0, 40, 0, 30, 31, 50] },
            { c: M.MAV_CMD_NAV_LOITER_UNLIM, ft: 3, mv: [0, 0, 0, 0, 30, 31, 50] },
        ]);
        expect(res.package?.manifest.slice(0, 3).map((r) => r.kind)).toEqual(['nav.loiter', 'nav.loiter', 'nav.loiter']);
    });

    it('land uses its pos (or current position) with alt 0', () => {
        const res = compile(opWith([
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
            { id: 'd', nav: 'land', pos: [30.2, 31.3] },
        ]));
        expect(res.package?.fc_items[1]).toEqual({ c: M.MAV_CMD_NAV_LAND, ft: 3, mv: [0, 0, 0, 0, 30.2, 31.3, 0] });
    });

    it('guided emits WAYPOINT + GUIDED_ENABLE pair', () => {
        const res = compile(opWith([{ id: 'g', nav: 'guided', pos: [30, 31, 50] }]));
        expect(res.package?.fc_items.slice(0, 2)).toEqual([
            { c: M.MAV_CMD_NAV_WAYPOINT, ft: 3, mv: [0, 5, 0, 0, 30, 31, 50] },
            { c: M.MAV_CMD_NAV_GUIDED_ENABLE, ft: 2, mv: [1, 0, 0, 0, 0, 0, 0] },
        ]);
        expect(res.package?.manifest.slice(0, 2).map((r) => r.kind)).toEqual(['nav.guided', 'nav.guided_flag']);
    });

    it('maps frame rel/abs/terrain to 3/0/10', () => {
        const res = compile(opWith([
            { id: 'a', nav: 'wp', pos: [30, 31, 50], frame: 'abs' },
            { id: 'b', nav: 'wp', pos: [30, 31, 50], frame: 'terrain' },
            { id: 'c', nav: 'wp', pos: [30, 31, 50] },
        ]));
        expect(res.package?.fc_items.slice(0, 3).map((i) => i.ft)).toEqual([0, 10, 3]);
    });
});

/* ------------------------------------------------------------------ *
 *  set steps                                                           *
 * ------------------------------------------------------------------ */

describe('set steps (DO items)', () => {
    it('are emitted after the NEXT positioned nav item, in step order', () => {
        const res = compile(opWith([
            { id: 't', nav: 'takeoff', alt: 10 },
            { id: 's1', set: 'speed', speed: 8 },
            { id: 'y1', set: 'yaw', deg: 90, rate: 0 },
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
        ]));
        // takeoff(seq1) wp(seq2) then the two buffered DO items in step order
        expect(res.package?.fc_items.slice(1, 4).map((i) => i.c)).toEqual([
            M.MAV_CMD_NAV_WAYPOINT, M.MAV_CMD_DO_CHANGE_SPEED, M.MAV_CMD_CONDITION_YAW,
        ]);
        expect(res.package?.manifest.slice(1, 4).map((r) => [r.kind, r.step])).toEqual([
            ['nav.wp', 'w'], ['set.speed', 's1'], ['set.yaw', 'y1'],
        ]);
        expect(res.package?.fc_items[2].mv).toEqual([1, 8, -1, 0, 0, 0, 0]);
        expect(res.package?.fc_items[3].mv).toEqual([90, 0, 0, 0, 0, 0, 0]);
    });

    it('segment.start is always a NAV item (never a DO item)', () => {
        const res = compile(opWith([
            { id: 's', set: 'speed', speed: 8 },
            { id: 't', nav: 'takeoff', alt: 10 },
        ]));
        // validator requires a later positioned nav — takeoff fills it; the
        // DO lands at seq 2, so the segment still starts on a NAV item.
        const start = (res.package?.missions.m1 as MissionSegment).segment.start;
        expect(start).toBe(1);
        expect(res.package?.fc_items[(start ?? 1) - 1].c).toBe(M.MAV_CMD_NAV_TAKEOFF);
    });
});

/* ------------------------------------------------------------------ *
 *  Emit anchoring                                                      *
 * ------------------------------------------------------------------ */

describe('emit anchoring', () => {
    it('anchors to the preceding nav seq with on:"reached"', () => {
        const res = compile(opWith([
            { id: 't', nav: 'takeoff', alt: 10 },
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
            { id: 'e', emit: 'search.done', payload: { conf: 0.9 } },
        ]));
        expect(res.ok).toBe(true);
        const emitRow = res.package?.manifest.find((r) => r.kind === 'emit');
        expect(emitRow).toEqual({
            at_seq: 2, on: 'reached', mission: 'm1', step: 'e',
            kind: 'emit', event: 'search.done', payload: { conf: 0.9 },
        });
        // declared events this role uses pass through
        expect(res.package?.events).toEqual({ 'search.done': { payload: { conf: 'number' } } });
    });

    it('emit-only mission is a sensor mission (SU-01) — no FC items', () => {
        const res = compile(opWith([{ id: 'e', emit: 'search.done' }]));
        expect(res.ok).toBe(true);
        expect(res.package?.schema).toBe('de.package/2.1');
        expect(res.package?.fc_items).toEqual([]);
        expect(res.package?.manifest).toEqual([]);
        const m = res.package?.missions.m1;
        expect(m !== undefined && 'sensor' in m && m.sensor === true).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  End block per vehicle class                                         *
 * ------------------------------------------------------------------ */

describe('end block', () => {
    const steps = [{ id: 'w', nav: 'wp', pos: [30, 31, 50] }];

    it('copter: LOITER_TIME + contingency + LOITER_UNLIM', () => {
        const res = compile(opWith(steps), 'copter');
        expect(res.package?.fc_items.slice(1).map((i) => i.c)).toEqual([
            M.MAV_CMD_NAV_LOITER_TIME, M.MAV_CMD_NAV_RETURN_TO_LAUNCH, M.MAV_CMD_NAV_LOITER_UNLIM,
        ]);
        expect(res.package?.fc_items[1].mv[0]).toBe(300);
    });

    it('plane: same, with loiter radius param slot', () => {
        const res = compile(opWith(steps), 'plane');
        expect(res.package?.fc_items[1].c).toBe(M.MAV_CMD_NAV_LOITER_TIME);
    });

    it('rover: NAV_DELAY + contingency + NAV_DELAY(86400)', () => {
        const res = compile(opWith(steps), 'rover');
        expect(res.package?.fc_items.slice(1)).toEqual([
            { c: M.MAV_CMD_NAV_DELAY, ft: 2, mv: [300, 0, 0, 0, 0, 0, 0] },
            { c: M.MAV_CMD_NAV_RETURN_TO_LAUNCH, ft: 2, mv: [0, 0, 0, 0, 0, 0, 0] },
            { c: M.MAV_CMD_NAV_DELAY, ft: 2, mv: [86400, 0, 0, 0, 0, 0, 0] },
        ]);
    });

    it('end_backstop.then:"land" makes the contingency a LAND at last pos', () => {
        const res = compile(opWith(steps, { end_backstop: { timeout: 60, then: 'land' } }));
        expect(res.package?.fc_items[2]).toEqual({ c: M.MAV_CMD_NAV_LAND, ft: 3, mv: [0, 0, 0, 0, 30, 31, 0] });
        expect(res.package?.missions.m1.end_state).toBe('hold');
    });

    it('end policy appears only in MissionSegment.end_state, never as an item', () => {
        const res = compile(opWith(steps, { end: 'rtl' }));
        expect(res.package?.missions.m1.end_state).toBe('rtl');
        // still hold+contingency+guard — the FC layout doesn't change
        expect(res.package?.fc_items.slice(1).map((i) => i.c)).toEqual([
            M.MAV_CMD_NAV_LOITER_TIME, M.MAV_CMD_NAV_RETURN_TO_LAUNCH, M.MAV_CMD_NAV_LOITER_UNLIM,
        ]);
    });
});

/* ------------------------------------------------------------------ *
 *  Loud failures                                                       *
 * ------------------------------------------------------------------ */

describe('unsupported / error cases', () => {
    it('gate steps compile since TASK-04 (covered by compileGates.test.ts)', () => {
        const res = compile(opWith([
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
            { id: 'g', gate: { event: 'ev.one' }, timeout: 10, on_timeout: 'rtl' },
        ]));
        expect(res.ok).toBe(true);
    });

    it('branch steps compile since TASK-06 (covered by compileSegments.test.ts)', () => {
        const res = compile(opWith([
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
            { id: 'b', branch: { if_event: 'ev.one', then: 'm1' }, timeout: 10, on_timeout: 'rtl' },
        ]));
        expect(res.ok).toBe(true);
        expect(res.package?.manifest.some((r) => r.kind === 'branch.hold')).toBe(true);
    });

    it('actions compile since TASK-05 (covered by compileActions.test.ts)', () => {
        const res = compile(opWith([
            { id: 'w', nav: 'wp', pos: [30, 31, 50], actions: [{ on: 'reached', do: 'camera.capture' }] },
        ]));
        expect(res.ok).toBe(true);
    });

    it('unknown role -> error', () => {
        const res = compileOperation(opWith([{ id: 'w', nav: 'wp', pos: [30, 31, 50] }]), { role: 'ghost', vehicle: 'copter' });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'roles.ghost')).toBe(true);
    });

    it('vehicle-class mismatch -> error', () => {
        const op = opWith([{ id: 'w', nav: 'wp', pos: [30, 31, 50] }]);
        op.roles.r.vehicle = 'plane';
        const res = compile(op, 'copter');
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'roles.r.vehicle')).toBe(true);
    });

    it('rover takeoff -> error', () => {
        const res = compile(opWith([{ id: 't', nav: 'takeoff', alt: 10 }]), 'rover');
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.r.m1.steps[0].nav' && e.message.includes('rover'))).toBe(true);
    });

    it('invalid op -> validation errors propagate, no package', () => {
        const res = compile({ fileType: 'de_operation', schema: 'de.operation/2', op: 'Bad' });
        expect(res.ok).toBe(false);
        expect(res.package).toBe(undefined);
        expect(res.errors.some((e) => e.path === 'op')).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  Manifest invariants                                                 *
 * ------------------------------------------------------------------ */

describe('manifest invariants', () => {
    it('one seq row per fc_item; no at_seq points at a DO item', () => {
        const res = compile(opWith([
            { id: 't', nav: 'takeoff', alt: 10 },
            { id: 's', set: 'speed', speed: 8 },
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
            { id: 'e', emit: 'search.done' },
        ]));
        const pkg = res.package;
        expect(pkg?.manifest.filter((r) => r.seq !== undefined).length).toBe(pkg?.fc_items.length);
        const doAnchored = (pkg?.manifest ?? []).filter((row) => row.at_seq !== undefined
            && (pkg?.fc_items[row.at_seq - 1]?.c ?? 0) >= M.MAV_CMD_NAV_LAST);
        expect(doAnchored).toEqual([]);
    });
});

/* ------------------------------------------------------------------ *
 *  v1 codec comparison (TASK-03 verification)                          *
 * ------------------------------------------------------------------ */

describe('vs fn_encodeDEMissionV1', () => {
    it('same command ids and coordinates for takeoff -> wp -> wp -> wp', () => {
        const markers = [
            { missionType: mavlink20.MAV_CMD_NAV_TAKEOFF, lat: 30, lng: 31, alt: 10, frameType: 3 },
            { missionType: mavlink20.MAV_CMD_NAV_WAYPOINT, lat: 30.01, lng: 31.01, alt: 50, frameType: 3 },
            { missionType: mavlink20.MAV_CMD_NAV_WAYPOINT, lat: 30.02, lng: 31.02, alt: 50, frameType: 3 },
            { missionType: mavlink20.MAV_CMD_NAV_WAYPOINT, lat: 30.03, lng: 31.03, alt: 50, frameType: 3 },
        ].map((m) => ({
            ...m, speedRequired: false, yawRequired: false,
            eventWaitRequired: false, eventFireRequired: false,
            moduleCmds: null, moduleTrigger: undefined,
        }));
        const v1 = fn_encodeDEMissionV1(markers).mav_waypoints;

        const res = compile(opWith([
            { id: 't', nav: 'takeoff', alt: 10, pos: [30, 31] },
            { id: 'w1', nav: 'wp', pos: [30.01, 31.01, 50] },
            { id: 'w2', nav: 'wp', pos: [30.02, 31.02, 50] },
            { id: 'w3', nav: 'wp', pos: [30.03, 31.03, 50] },
        ]));
        const v2 = res.package?.fc_items ?? [];

        // v1 emits a duplicate WAYPOINT after TAKEOFF; v2 deliberately does
        // not (the end block provides the hold). Skip v1[1] to align.
        const v1_aligned = [v1[0], ...v1.slice(2)];
        expect(v1_aligned.length).toBe(4);
        for (let i = 0; i < 4; ++i) {
            expect(v2[i].c).toBe(v1_aligned[i].c);
            expect(v2[i].mv[4]).toBe(v1_aligned[i].mv[4]);
            expect(v2[i].mv[5]).toBe(v1_aligned[i].mv[5]);
            expect(v2[i].mv[6]).toBe(v1_aligned[i].mv[6]);
        }
        // the remaining v2 items are the end block — covered by the
        // reference seq-table test above.
    });
});

/* ------------------------------------------------------------------ *
 *  Review fixes (2026-09-27): frames, rtl/land holds, radius, emit on  *
 * ------------------------------------------------------------------ */

describe('end-hold position and frame', () => {
    const endItems = (res: CompileResult) => (res.package?.fc_items ?? []).slice(-3);

    it('keeps the abs (MSL) frame — never re-labels an MSL alt as relative', () => {
        const res = compile(opWith([
            { id: 't', nav: 'takeoff', alt: 20 },
            { id: 'w', nav: 'wp', pos: [30, 31, 550], frame: 'abs' },
        ]));
        const [hold, , guard] = endItems(res);
        expect(hold.ft).toBe(0);
        expect(guard.ft).toBe(0);
        expect(hold.mv[6]).toBe(550);
    });

    it('after rtl holds at the current position (0,0) with the last known alt, not the last wp', () => {
        const res = compile(opWith([
            { id: 't', nav: 'takeoff', alt: 20 },
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
            { id: 'r', nav: 'rtl' },
        ]), 'plane');
        const [hold] = endItems(res);
        expect(res.ok).toBe(true);
        expect([hold.mv[4], hold.mv[5], hold.mv[6]]).toEqual([0, 0, 50]);
    });

    it('plane: rtl with no known altitude is a compile error (would loiter at 0 m)', () => {
        const res = compile(opWith([{ id: 'r', nav: 'rtl' }]), 'plane');
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.r.m1')).toBe(true);
    });

    it('copter: rtl-only mission compiles with a warning', () => {
        const res = compile(opWith([{ id: 'r', nav: 'rtl' }]));
        expect(res.ok).toBe(true);
        expect(res.warnings.some((w) => w.path === 'missions.r.m1')).toBe(true);
    });

    it('after a positionless land holds at the current position on the ground', () => {
        const res = compile(opWith([
            { id: 't', nav: 'takeoff', alt: 20 },
            { id: 'w', nav: 'wp', pos: [30, 31, 50] },
            { id: 'l', nav: 'land' },
        ]));
        const [hold] = endItems(res);
        expect([hold.mv[4], hold.mv[5], hold.mv[6]]).toEqual([0, 0, 0]);
    });
});

describe('loiter radius and emit anchoring on never-reached items', () => {
    it('passes radius to p3 of loiter time / turns / unlim', () => {
        for (const v of [{ time: 20 }, { turns: 2 }, { unlim: true }]) {
            const res = compile(opWith([{ id: 'l', nav: 'loiter', pos: [30, 31, 50], radius: 80, ...v }]), 'plane');
            expect(res.package?.fc_items[0].mv[2]).toBe(80);
        }
    });

    it('an emit after rtl or loiter-unlim anchors with on:"start"', () => {
        for (const last of [{ id: 'r', nav: 'rtl' }, { id: 'u', nav: 'loiter', pos: [30, 31, 50], unlim: true }]) {
            const res = compile(opWith([
                { id: 'w', nav: 'wp', pos: [30, 31, 50] },
                last,
                { id: 'e', emit: 'ev.one' },
            ]));
            const row = res.package?.manifest.find((r) => r.kind === 'emit');
            expect(row?.on).toBe('start');
            expect(row?.at_seq).toBe(2);
        }
    });
});

/* ------------------------------------------------------------------ *
 *  P4A-12 — operation fences                                           *
 * ------------------------------------------------------------------ */

describe('operation fences (P4A-12)', () => {
    const FENCES = [
        { id: 'zone', shape: 'polygon', keep: 'inside', hard: true,
            points: [[30, 31], [30, 31.5], [30.5, 31.5]], max_dist_m: 250 },
        { id: 'tower', shape: 'circle', keep: 'outside', hard: false,
            center: [30.2, 31.2], radius_m: 150 },
        { id: 'river', shape: 'line', keep: 'outside', hard: true,
            points: [[29.9, 31], [30.9, 31]] },
    ];

    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    function fencedOp(fences: unknown[]): any {
        const op = opWith([{ id: 't', nav: 'takeoff', alt: 10 }, { id: 'w', nav: 'wp', pos: [30, 31, 50] }]);
        op.fences = fences;
        return op;
    }

    it('emits the v1 wire form verbatim — n/a/o/r/t/c plus "0".."c-1" {a,g}', () => {
        const res = compile(fencedOp(FENCES));
        expect(res.ok).toBe(true);
        expect(res.package?.fences).toEqual([
            { n: 'zone', a: 1, o: 0, r: 250, t: 2, c: 3,
                '0': { a: 30, g: 31 }, '1': { a: 30, g: 31.5 }, '2': { a: 30.5, g: 31.5 } },
            { n: 'tower', a: 0, o: 1, r: 150, t: 3, c: 1,
                '0': { a: 30.2, g: 31.2 } },
            { n: 'river', a: 1, o: 1, r: 0, t: 1, c: 2,
                '0': { a: 29.9, g: 31 }, '1': { a: 30.9, g: 31 } },
        ]);
    });

    it('the t values are the protocol FENCETYPE_* constants', () => {
        const res = compile(fencedOp(FENCES));
        const fences = res.package?.fences ?? [];
        expect(fences[0].t).toBe(js_andruavMessages.FENCETYPE_PolygonFence);
        expect(fences[1].t).toBe(js_andruavMessages.FENCETYPE_CylindersFence);
        expect(fences[2].t).toBe(js_andruavMessages.FENCETYPE_LinearFence);
    });

    it('a package carries only the fences naming its role or no roles', () => {
        const op = fencedOp([
            { id: 'all', shape: 'line', keep: 'inside', hard: false, points: [[30, 31], [30.5, 31]] },
            { id: 'aux_only', shape: 'circle', keep: 'outside', hard: true, center: [30, 31], radius_m: 100, roles: ['aux'] },
            { id: 'r_only', shape: 'circle', keep: 'inside', hard: true, center: [30, 31], radius_m: 100, roles: ['r'] },
        ]);
        op.roles.aux = { count: 1 };
        op.missions.aux = {
            m2: { trigger: 'manual', steps: [{ id: 'w', nav: 'wp', pos: [30, 32, 50] }], end: 'hold' },
        };
        const rRes = compileOperation(op, { role: 'r', vehicle: 'copter' });
        expect(rRes.package?.fences?.map((f) => f.n)).toEqual(['all', 'r_only']);
        const auxRes = compileOperation(op, { role: 'aux', vehicle: 'copter' });
        expect(auxRes.package?.fences?.map((f) => f.n)).toEqual(['all', 'aux_only']);
    });

    it('a static binding gets no fences (no fence manager)', () => {
        // an emit-only mission is a sensor mission — legal on a static unit
        const op = opWith([{ id: 'e', emit: 'ev.one' }]);
        op.roles.r.vehicle = 'static';
        op.fences = FENCES;
        const res = compileOperation(op, { role: 'r', vehicle: 'static' });
        expect(res.ok).toBe(true);
        expect(res.package?.fences).toBe(undefined);
    });

    it('the package hash covers fences — changing a fence changes the hash', () => {
        const a = compile(fencedOp(FENCES));
        const b = compile(fencedOp(FENCES.map((f, i) => (i === 0 ? { ...f, max_dist_m: 300 } : f))));
        expect(a.ok && b.ok).toBe(true);
        expect(a.package?.hash).not.toBe(b.package?.hash);
    });

    it('an op without fences emits no fences key (byte-identical packages)', () => {
        const res = compile(opWith([{ id: 'w', nav: 'wp', pos: [30, 31, 50] }]));
        expect(res.ok).toBe(true);
        expect(res.package !== undefined && 'fences' in res.package).toBe(false);
    });
});


/* ------------------------------------------------------------------ *
 *  MP-0139 — heterogeneous fleet: a bound unit's registry is scoped   *
 *  to the role being compiled, not applied to every role in the op    *
 * ------------------------------------------------------------------ */

/** minimal 1089 view: {ns: advert-shape} -> UnitCapabilities. */
function fn_caps(p_caps: Record<string, unknown>): UnitCapabilities {
    const caps: Record<string, unknown> = {};
    for (const [ns, advert] of Object.entries(p_caps)) {
        caps[ns] = {
            ch: 'h', module: (advert as { module: string }).module, ver: '1.0',
            advert: { schema: 'de.cap/1', ns, ...(advert as object) },
        };
    }
    return { caps: caps as UnitCapabilities['caps'], state: {}, t: 0 };
}

const NAV_STEPS = [
    { id: 't', nav: 'takeoff', alt: 30 },
    { id: 'w', nav: 'wp', pos: [30, 31, 50] },
    { id: 'r', nav: 'rtl' },
];

/** two-role op: cam (visual_tracker) + sdr (sdr), the sar_forest shape. */
function fn_fleetOp(): Record<string, unknown> {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'fleet',
        roles: {
            cam: { count: 1, vehicle: 'copter', requires: ['visual_tracker'] },
            sdr: { count: 1, vehicle: 'copter', requires: ['sdr'] },
        },
        missions: {
            cam: { m: { trigger: 'op.start', steps: NAV_STEPS, end: 'hold' } },
            sdr: {
                m: {
                    trigger: 'op.start', end: 'hold',
                    steps: [
                        ...NAV_STEPS,
                        // a capability action only the sdr unit serves
                        { id: 's', nav: 'wp', pos: [30, 31.01, 50], actions: [{ on: 'reached', do: 'sdr.scan' }] },
                    ],
                },
            },
        },
    };
}

// scout1-like: camera + a cam-scoped tracker namespace (MP-0214), no sdr
const U_SCOUT = fn_registryFromUnitCaps(fn_caps({
    camera: { module: 'de_camera', actions: { capture: {} } },
    visual_tracker_dev_video1: { module: 'de_tracker', actions: { track: {} } },
}), 'scout1');
// sdr1-like: sdr only, no camera/tracker
const U_SDR = fn_registryFromUnitCaps(fn_caps({
    sdr: { module: 'de_sdr', actions: { scan: {}, stop: {} } },
}), 'sdr1');

describe('heterogeneous fleet compile (MP-0139)', () => {
    it('the cam role compiles against its own unit — other roles check the stub', () => {
        const res = compileOperation(fn_fleetOp(), { role: 'cam', vehicle: 'copter' },
            { fleet: true, registry: U_SCOUT });
        expect(res.errors.filter((e) => e.path.startsWith('roles.sdr'))).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('the sdr role compiles against its own unit — cam role checks the stub', () => {
        const res = compileOperation(fn_fleetOp(), { role: 'sdr', vehicle: 'copter' },
            { fleet: true, registry: U_SDR });
        expect(res.errors.filter((e) => e.path.startsWith('roles.cam'))).toEqual([]);
        expect(res.errors.filter((e) => e.path.includes('actions'))).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('the compiled role is still checked against ITS unit — a real miss still fails', () => {
        const res = compileOperation(fn_fleetOp(), { role: 'cam', vehicle: 'copter' },
            { fleet: true, registry: U_SDR });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'roles.cam.requires[0]'
            && e.message.includes('visual_tracker') && e.message.includes('sdr1'))).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  MP-0499 — on_busy busy-lane trigger policy                          *
 * ------------------------------------------------------------------ */

describe('on_busy (MP-0499)', () => {
    const NAV_STEPS = [
        { id: 't', nav: 'takeoff', alt: 30 },
        { id: 'r', nav: 'rtl' },
    ];

    it('a drop/replace mission compiles to a package mission with the same on_busy', () => {
        for (const v of ['drop', 'replace']) {
            const res = compile(opWith(NAV_STEPS, { on_busy: v }));
            expect(res.errors).toEqual([]);
            expect((res.package?.missions.m1 as MissionSegment).on_busy).toBe(v);
        }
    });

    it('no on_busy, or on_busy queue, compiles to a package mission with no on_busy field', () => {
        for (const extra of [{}, { on_busy: 'queue' }]) {
            const res = compile(opWith(NAV_STEPS, extra));
            expect(res.errors).toEqual([]);
            const c_pkg = res.package?.missions.m1 as MissionSegment;
            expect(c_pkg.on_busy).toBe(undefined);
            expect('on_busy' in c_pkg).toBe(false);
        }
    });
});
