/**
 * TASK-05 — compileActions.test.ts
 *
 * Golden assertions for the emit-anchor table, step-action manifest rows,
 * trigger normalization, the Phase-1 capability stub checks, and the
 * one-op.start / navigable-steps rules.
 */
import { compileOperation, CompileResult } from '../compile';
import * as M from '../mavConst';
import type { ManifestRow } from '../types';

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

/** one role r (all stub namespaces required — no warnings), mission m1. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opWith(steps: unknown[], extra?: Record<string, unknown>): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 't',
        roles: {
            r: {
                count: 1,
                requires: ['camera', 'visual_tracker', 'sdr', 'gpio', 'payload', 'sound'],
            },
        },
        events: { 'ev.one': {}, 'search.done': {} },
        missions: {
            r: {
                m1: { trigger: 'op.start', steps, end: 'hold', ...(extra ?? {}) },
            },
        },
    };
}

/** custom mission library under role r. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opLib(missions: Record<string, unknown>, requires?: string[]): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 't',
        roles: { r: { count: 1, ...(requires === undefined ? {} : { requires }) } },
        events: { 'ev.one': {}, 'search.done': {} },
        missions: { r: missions },
    };
}

function compile(op: unknown, vehicle: 'copter' | 'plane' | 'rover' = 'copter'): CompileResult {
    return compileOperation(op, { role: 'r', vehicle });
}

function emitRow(res: CompileResult): ManifestRow | undefined {
    return res.package?.manifest.find((r) => r.kind === 'emit');
}

const WP = (id: string, lat: number, lng: number, alt: number) =>
    ({ id, nav: 'wp', pos: [lat, lng, alt] });

/* ------------------------------------------------------------------ *
 *  Emit anchor table — one case per row                                *
 * ------------------------------------------------------------------ */

describe('emit anchor table', () => {
    it('positioned nav: anchors to its primary seq with on:"reached"', () => {
        const res = compile(opWith([
            { id: 'l', nav: 'loiter', pos: [30, 31, 50], time: 20 },
            { id: 'e', emit: 'search.done' },
        ]));
        expect(res.ok).toBe(true);
        expect(emitRow(res)).toEqual({
            at_seq: 1, on: 'reached', mission: 'm1', step: 'e',
            kind: 'emit', event: 'search.done',
        });
    });

    it('loiter unlim / rtl: anchors to that seq with on:"start"', () => {
        for (const last of [{ id: 'u', nav: 'loiter', pos: [30, 31, 50], unlim: true }, { id: 'r', nav: 'rtl' }]) {
            const res = compile(opWith([
                WP('w', 30, 31, 50),
                last,
                { id: 'e', emit: 'ev.one' },
            ]));
            expect(emitRow(res)?.at_seq).toBe(2);
            expect(emitRow(res)?.on).toBe('start');
        }
    });

    it('gate: anchors to the gate release seq with on:"start" — never the contingency', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            { id: 'e', emit: 'search.done' },
            WP('w2', 30.5, 31.5, 60),
        ]));
        expect(res.ok).toBe(true);
        // wp=1, gate.hold=2, gate.contingency(RTL)=3, wp2=4 — release=4
        const row = emitRow(res);
        expect(row?.at_seq).toBe(4);
        expect(row?.on).toBe('start');
        expect(row?.at_seq).not.toBe(2);
        expect(row?.at_seq).not.toBe(3);
        // and it agrees with the gate's own release pointer
        const hold = res.package?.manifest.find((r) => r.kind === 'gate.hold');
        expect(row?.at_seq).toBe(hold?.release);
    });

    it('gate as last step: emit anchors to the end.hold seq (release)', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            { id: 'e', emit: 'search.done' },
        ]));
        const endHold = res.package?.manifest.find((r) => r.kind === 'end.hold');
        expect(emitRow(res)?.at_seq).toBe(endHold?.seq);
        expect(emitRow(res)?.on).toBe('start');
    });

    it('emit between two gates anchors to the second gate\'s first seq', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g1', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            { id: 'e', emit: 'search.done' },
            { id: 'g2', gate: { event: 'ev.one' }, timeout: 30, on_timeout: 'continue' },
            WP('w2', 30.5, 31.5, 60),
        ]));
        expect(res.ok).toBe(true);
        // g1.hold=2, contingency=3, g2.hold=4 — emit fires when g2's hold starts
        expect(emitRow(res)?.at_seq).toBe(4);
        expect(emitRow(res)?.on).toBe('start');
    });

    it('set: emit skips back to the nav step before the set', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 's', set: 'speed', speed: 8 },
            { id: 'e', emit: 'search.done' },
            WP('w2', 30.5, 31.5, 60),
        ]));
        expect(res.ok).toBe(true);
        // w1=1, w2=2, set.speed lands at 3 — the emit still anchors to w1
        expect(emitRow(res)?.at_seq).toBe(1);
        expect(emitRow(res)?.on).toBe('reached');
    });

    it('emit as first step: anchors to the mission\'s first NAV item, on:"start"', () => {
        const res = compile(opWith([
            { id: 'e', emit: 'search.done' },
            WP('w', 30, 31, 50),
        ]));
        expect(res.ok).toBe(true);
        const row = emitRow(res);
        expect(row?.at_seq).toBe(1);
        expect(row?.on).toBe('start');
        // the anchor is the wp's own seq — a NAV item
        expect(res.package?.fc_items[(row?.at_seq ?? 0) - 1].c).toBe(M.MAV_CMD_NAV_WAYPOINT);
    });

    it('emit after branch: unreachable — rejected (validator + compile guard)', () => {
        const res = compile(opWith([
            WP('w', 30, 31, 50),
            { id: 'b', branch: { if_event: 'ev.one', then: 'm1' }, timeout: 10, on_timeout: 'rtl' },
            { id: 'e', emit: 'search.done' },
        ]));
        expect(res.ok).toBe(false);
        // the validator rejects anything after a branch (must be last);
        // compileActions carries the same check as a belt for TASK-06.
        expect(res.errors.some((e) => e.message.includes('unreachable')
            || e.message.includes('last step'))).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  Step actions                                                        *
 * ------------------------------------------------------------------ */

describe('nav step actions', () => {
    it('start vs reached rows anchor to the step\'s primary seq, payload verbatim', () => {
        const res = compile(opWith([
            WP('w', 30, 31, 50),
            {
                id: 'w2', nav: 'wp', pos: [30.5, 31.5, 60],
                actions: [
                    { on: 'start', do: 'camera.record', with: { on: 1 } },
                    { on: 'reached', do: 'camera.capture' },
                ],
            },
        ]));
        expect(res.ok).toBe(true);
        const rows = res.package?.manifest.filter((r) => r.kind === 'action') ?? [];
        expect(rows).toEqual([
            { at_seq: 2, on: 'start', mission: 'm1', step: 'w2', kind: 'action', do: 'camera.record', with: { on: 1 } },
            { at_seq: 2, on: 'reached', mission: 'm1', step: 'w2', kind: 'action', do: 'camera.capture' },
        ]);
    });

    it('multi-item nav (guided): action anchors to the FIRST item, not guided_flag', () => {
        const res = compile(opWith([
            {
                id: 'g', nav: 'guided', pos: [30, 31, 50],
                actions: [{ on: 'start', do: 'visual_tracker.track', with: { target: 'p1' } }],
            },
        ]));
        expect(res.ok).toBe(true);
        const row = res.package?.manifest.find((r) => r.kind === 'action');
        expect(row?.at_seq).toBe(1);
        // seq 1 is the WAYPOINT, seq 2 the GUIDED_ENABLE flag
        expect(res.package?.fc_items[0].c).toBe(M.MAV_CMD_NAV_WAYPOINT);
    });

    it('actions emit no fc_items — at_seq rows only', () => {
        const res = compile(opWith([
            WP('w', 30, 31, 50),
            { id: 'w2', nav: 'wp', pos: [30.5, 31.5, 60], actions: [{ on: 'reached', do: 'payload.release' }] },
        ]));
        // 2 nav items + 3 end-block items; the action adds no item
        expect(res.package?.fc_items.length).toBe(5);
        expect(res.package?.manifest.filter((r) => r.seq !== undefined).length).toBe(5);
    });

    it('every at_seq row points at a NAV item', () => {
        const res = compile(opWith([
            WP('w1', 30, 31, 50),
            { id: 'g', gate: { event: 'ev.one' }, timeout: 60, on_timeout: 'rtl' },
            { id: 'e', emit: 'search.done' },
            { id: 'w2', nav: 'wp', pos: [30.5, 31.5, 60], actions: [{ on: 'reached', do: 'camera.capture' }] },
        ]));
        expect(res.ok).toBe(true);
        const anchored = (res.package?.manifest ?? []).filter((r) => r.at_seq !== undefined);
        expect(anchored.length).toBe(2);
        const bad = anchored.filter((row) =>
            (res.package?.fc_items[(row.at_seq ?? 0) - 1]?.c ?? M.MAV_CMD_NAV_LAST) >= M.MAV_CMD_NAV_LAST);
        expect(bad).toEqual([]);
    });

    it('reached on rtl / loiter-unlim: error', () => {
        for (const nav of [
            { id: 'r', nav: 'rtl' },
            { id: 'u', nav: 'loiter', pos: [30, 31, 50], unlim: true },
        ]) {
            const res = compile(opWith([
                WP('w', 30, 31, 50),
                { ...nav, actions: [{ on: 'reached', do: 'camera.capture' }] },
            ]));
            expect(res.ok).toBe(false);
            expect(res.errors.some((e) => e.path.endsWith('.actions[0].on') && e.message.includes('never reliable'))).toBe(true);
        }
    });

    it('unknown do: validator error "unknown action (Phase 1 stub)"', () => {
        const res = compile(opWith([
            { id: 'w', nav: 'wp', pos: [30, 31, 50], actions: [{ on: 'reached', do: 'lidar.scan' }] },
        ]));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.r.m1.steps[0].actions[0].do'
            && e.message.includes("unknown action 'lidar.scan' (Phase 1 stub)"))).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  Capability stub — requires checks                                   *
 * ------------------------------------------------------------------ */

describe('capability stub / requires', () => {
    it('unknown namespace in role.requires: error', () => {
        const res = compile(opLib({
            m1: { trigger: 'manual', steps: [WP('w', 30, 31, 50)], end: 'hold' },
        }, ['camera', 'lidar']));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'roles.r.requires[1]'
            && e.message.includes("unknown capability namespace 'lidar' (Phase 1 stub)"))).toBe(true);
    });

    it('action whose namespace the role does not require: warning, still compiles', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 50], actions: [{ on: 'reached', do: 'sdr.scan' }] }],
            },
        }, ['camera']));
        expect(res.ok).toBe(true);
        expect(res.warnings.some((w) => w.path === 'missions.r.m1.steps[0].actions[0].do'
            && w.message.includes('sdr'))).toBe(true);
    });

    it('role with no requires at all: same warning', () => {
        const res = compile(opLib({
            m1: {
                trigger: 'manual', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 50], actions: [{ on: 'reached', do: 'camera.capture' }] }],
            },
        }));
        expect(res.ok).toBe(true);
        expect(res.warnings.some((w) => w.path.includes('actions[0].do'))).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  Triggers                                                            *
 * ------------------------------------------------------------------ */

describe('mission triggers', () => {
    it('normalizes op.start / manual / event into the Trigger union', () => {
        const res = compile(opLib({
            auto: { trigger: 'op.start', steps: [WP('w', 30, 31, 50)], end: 'hold' },
            by_hand: { trigger: 'manual', steps: [WP('w', 30, 31, 50)], end: 'hold' },
            on_ev: { trigger: { event: 'ev.one' }, steps: [WP('w', 30, 31, 50)], end: 'hold' },
        }));
        expect(res.ok).toBe(true);
        expect(res.package?.missions.auto.trigger).toEqual({ type: 'op.start' });
        expect(res.package?.missions.by_hand.trigger).toEqual({ type: 'manual' });
        expect(res.package?.missions.on_ev.trigger).toEqual({ type: 'event', event: 'ev.one' });
    });

    it('two op.start missions in one role: compile error', () => {
        const res = compile(opLib({
            a: { trigger: 'op.start', steps: [WP('w', 30, 31, 50)], end: 'hold' },
            b: { trigger: 'op.start', steps: [WP('w', 30, 31, 50)], end: 'hold' },
        }));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.r'
            && e.message.includes('only one op.start mission per role'))).toBe(true);
    });

    it('manual-only library is legal', () => {
        const res = compile(opLib({
            a: { trigger: 'manual', steps: [WP('w', 30, 31, 50)], end: 'hold' },
            b: { trigger: { event: 'ev.one' }, steps: [WP('w', 30, 31, 50)], end: 'hold' },
        }));
        expect(res.ok).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  Misc: v1 events, navigable steps                                    *
 * ------------------------------------------------------------------ */

describe('v1 events and navigable steps', () => {
    it('emit v1.<int> passes without a declaration', () => {
        const res = compile(opWith([
            WP('w', 30, 31, 50),
            { id: 'e', emit: 'v1.5', payload: { on: 1 } },
        ]));
        expect(res.ok).toBe(true);
        expect(emitRow(res)?.event).toBe('v1.5');
        // v1 events are not "declared" — nothing lands in package.events
        expect(res.package?.events).toEqual({});
    });

    it('v1.<int> trigger normalizes to an event trigger', () => {
        const res = compile(opLib({
            m1: { trigger: 'v1.5', steps: [WP('w', 30, 31, 50)], end: 'hold' },
        }));
        expect(res.ok).toBe(true);
        expect(res.package?.missions.m1.trigger).toEqual({ type: 'event', event: 'v1.5' });
    });

    it('emit-only mission is a sensor mission (SU-01) — de.package/2.1, no FC items', () => {
        const res = compile(opWith([{ id: 'e', emit: 'search.done' }]));
        expect(res.ok).toBe(true);
        expect(res.package?.schema).toBe('de.package/2.1');
        expect(res.package?.fc_items).toEqual([]);
        const m = res.package?.missions.m1;
        expect(m !== undefined && 'sensor' in m && m.sensor === true).toBe(true);
    });
});
