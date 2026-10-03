/**
 * TASK-04 — compileGates.test.ts
 *
 * Golden assertions for the gate encoding: approach + timed hold +
 * contingency + `release` backfill, per vehicle class and per
 * on_timeout policy. The corner-cut rule ("the item before a gate hold
 * is a NAV item at the gate position") is asserted structurally.
 */
import { compileOperation, CompileResult } from '../compile';
import * as M from '../mavConst';
import type { FcItem, ManifestRow } from '../types';

/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opWith(steps: unknown[]): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 't',
        roles: { r: { count: 1 } },
        events: { 'ev.one': {} },
        missions: {
            r: {
                m1: { trigger: 'op.start', steps, end: 'hold' },
            },
        },
    };
}

function compile(op: unknown, vehicle: 'copter' | 'plane' | 'rover' = 'copter'): CompileResult {
    return compileOperation(op, { role: 'r', vehicle });
}

function rowFor(res: CompileResult, kind: string): ManifestRow | undefined {
    return res.package?.manifest.find((r) => r.kind === kind);
}

const WP = (id: string, lat: number, lng: number, alt: number) =>
    ({ id, nav: 'wp', pos: [lat, lng, alt] });

/* ------------------------------------------------------------------ *
 *  Basic encoding — gate inherits the previous nav pos                *
 * ------------------------------------------------------------------ */

describe('gate compilation', () => {
    it('no pos: no approach, hold at the previous nav pos, rtl contingency', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            WP('w2', 30.5, 31.5, 60),
        ]));
        expect(res.ok).toBe(true);
        // wp, hold(LOITER_TIME), RTL, wp, then the end block
        expect(res.package?.fc_items.slice(0, 4)).toEqual([
            { c: M.MAV_CMD_NAV_WAYPOINT, ft: 3, mv: [0, 5, 0, 0, 30, 31, 50] },
            { c: M.MAV_CMD_NAV_LOITER_TIME, ft: 3, mv: [60, 0, 0, 0, 30, 31, 50] },
            { c: M.MAV_CMD_NAV_RETURN_TO_LAUNCH, ft: 2, mv: [0, 0, 0, 0, 0, 0, 0] },
            { c: M.MAV_CMD_NAV_WAYPOINT, ft: 3, mv: [0, 5, 0, 0, 30.5, 31.5, 60] },
        ]);
        expect(rowFor(res, 'gate.hold')).toEqual({
            seq: 2, mission: 'm1', step: 'g1', kind: 'gate.hold',
            event: 'ev.one', timeout: 60, on_timeout: 'rtl', release: 4,
        });
    });

    it('explicit different pos: emits a gate.approach waypoint first', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl', pos: [30.2, 31.2, 60] },
            WP('w2', 30.5, 31.5, 60),
        ]));
        expect(res.package?.fc_items.slice(0, 5).map((i) => i.c)).toEqual([
            M.MAV_CMD_NAV_WAYPOINT, M.MAV_CMD_NAV_WAYPOINT, M.MAV_CMD_NAV_LOITER_TIME,
            M.MAV_CMD_NAV_RETURN_TO_LAUNCH, M.MAV_CMD_NAV_WAYPOINT,
        ]);
        expect(res.package?.fc_items[1].mv.slice(4)).toEqual([30.2, 31.2, 60]);
        expect(rowFor(res, 'gate.approach')?.seq).toBe(2);
        const hold = rowFor(res, 'gate.hold');
        expect(hold?.seq).toBe(3);
        expect(hold?.release).toBe(5);
    });

    it('explicit pos equal to the previous nav pos: no approach', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl', pos: [30, 31, 50] },
        ]));
        expect(rowFor(res, 'gate.approach')).toBe(undefined);
    });

    it('pos [lat,lng] inherits the previous altitude — same spot, no approach', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl', pos: [30, 31] },
        ]));
        expect(rowFor(res, 'gate.approach')).toBe(undefined);
        const holdSeq = rowFor(res, 'gate.hold')?.seq ?? 0;
        expect(res.package?.fc_items[holdSeq - 1]?.mv[6]).toBe(50);
    });
});

/* ------------------------------------------------------------------ *
 *  on_timeout per vehicle class                                        *
 * ------------------------------------------------------------------ */

describe('on_timeout × vehicle', () => {
    const mk = (on_timeout: string, vehicle: 'copter' | 'plane' | 'rover') => compile(opWith([
        WP('w1', 30, 31, 50),
        { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout },
        WP('w2', 30.5, 31.5, 60),
    ]), vehicle);

    const cont = (res: CompileResult): FcItem | undefined => {
        const row = rowFor(res, 'gate.contingency');
        return row === undefined ? undefined : res.package?.fc_items[row.seq! - 1];
    };

    it('continue: no contingency item, release still points at the next nav', () => {
        const res = mk('continue', 'copter');
        expect(res.ok).toBe(true);
        expect(rowFor(res, 'gate.contingency')).toBe(undefined);
        // wp, hold, wp — the hold's release is the second wp
        expect(res.package?.fc_items[2].c).toBe(M.MAV_CMD_NAV_WAYPOINT);
        expect(rowFor(res, 'gate.hold')?.release).toBe(3);
    });

    it('land: LAND at the gate pos', () => {
        const res = mk('land', 'copter');
        expect(cont(res)).toEqual({ c: M.MAV_CMD_NAV_LAND, ft: 3, mv: [0, 0, 0, 0, 30, 31, 0] });
    });

    it('hold: unbounded LOITER_UNLIM at the gate pos', () => {
        const res = mk('hold', 'copter');
        expect(cont(res)).toEqual({ c: M.MAV_CMD_NAV_LOITER_UNLIM, ft: 3, mv: [0, 0, 0, 0, 30, 31, 50] });
    });

    it('hold on rover: compile error', () => {
        const res = mk('hold', 'rover');
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.r.m1.steps[1].on_timeout')).toBe(true);
    });

    it('rover: hold item is NAV_DELAY, contingency per policy', () => {
        const res = mk('rtl', 'rover');
        expect(res.package?.fc_items[1]).toEqual({ c: M.MAV_CMD_NAV_DELAY, ft: 2, mv: [60, 0, 0, 0, 0, 0, 0] });
        expect(cont(res)).toEqual({ c: M.MAV_CMD_NAV_RETURN_TO_LAUNCH, ft: 2, mv: [0, 0, 0, 0, 0, 0, 0] });
    });

    it('plane: hold keeps the radius param slot', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl', radius: 120 },
        ]), 'plane');
        const holdSeq = rowFor(res, 'gate.hold')?.seq ?? 0;
        expect(res.package?.fc_items[holdSeq - 1]).toEqual(
            { c: M.MAV_CMD_NAV_LOITER_TIME, ft: 3, mv: [60, 0, 120, 0, 30, 31, 50] });
    });
});

/* ------------------------------------------------------------------ *
 *  Edge cases                                                          *
 * ------------------------------------------------------------------ */

describe('edge cases', () => {
    it('gate as last step: release = the end.hold seq', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
        ]));
        const endHold = rowFor(res, 'end.hold');
        expect(rowFor(res, 'gate.hold')?.release).toBe(endHold?.seq);
    });

    it('back-to-back gates: the second needs no approach, first releases to it', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            { id: 'g2', gate: { event: 'ev.one' }, timeout: 30, on_timeout: 'continue' },
            WP('w2', 30.5, 31.5, 60),
        ]));
        const holds = res.package?.manifest.filter((r) => r.kind === 'gate.hold') ?? [];
        expect(holds.map((h) => [h.seq, h.release])).toEqual([[2, 4], [4, 5]]);
        // no approach anywhere — both gates sit at the w1 position
        expect(res.package?.manifest.some((r) => r.kind === 'gate.approach')).toBe(false);
    });

    it('gate with no position anywhere: compile error', () => {
        const res = compile(opWith([
            // a leading gate in a FLIGHT mission: no nav step before it, so
            // the vehicle has no hold position — the validator rejects it
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            WP('w1', 30, 31, 50),
        ]));
        expect(res.ok).toBe(false);
        // the validator rejects this statically
        expect(res.errors.some((e) => e.path === 'missions.r.m1.steps[0].pos')).toBe(true);
    });

    it('gate after rtl: validator rejects a pos-less gate (vehicle has no known pos)', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'r', nav: 'rtl' },
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
        ]));
        expect(res.ok).toBe(false);
    });

    it('release always points at a NAV item', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            { id: 's1', set: 'speed', speed: 8 },
            WP('w2', 30.5, 31.5, 60),
        ]));
        const release = rowFor(res, 'gate.hold')?.release;
        const target = res.package?.fc_items[(typeof release === 'number' ? release : 0) - 1];
        expect(target !== undefined && target.c < M.MAV_CMD_NAV_LAST).toBe(true);
    });

    it('gate event lands in package.events', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
        ]));
        expect(res.package?.events).toEqual({ 'ev.one': {} });
    });
});
