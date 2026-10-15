/**
 * TASK-P6-08 — replay merge core tests.
 *
 * Covers the acceptance machinery: CLOCK-stamped fleet conversion
 * (nearest preceding offset, first-offset for pre-CLOCK lines, unsynced
 * fallback), deterministic merge order (t, unit, index), the journal
 * -> history fold (state/mission/step sequence, gate opens retrofitted
 * from close lines, sensor slots, approvals, SEP, pause/resume,
 * PHASE/OP_END), the fn_frameAt projection, pin extraction, the
 * WM_* target timeline, and a single-vehicle Phase-2-style replay
 * (no CLOCK lines at all).
 */
import {
    fn_stampJournal, fn_foldUnit, fn_mergeReplay, fn_replayRun, fn_frameAt,
    type ReplayJournalSource,
} from '../merge';
import { fn_historyMatchesJournal } from '../../run/runView';
import { CRunStore } from '../../run/runStore';
import type { SupervisorStatusPayload } from '../../../protocol/messages';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    not: {
        toBe(expected: unknown): void;
        toBeNull(): void;
        toBeUndefined(): void;
        toContain(expected: unknown): void;
        toEqual(expected: unknown): void;
    };
};
/* eslint-enable no-unused-vars */

const T0 = 1_791_000_000_000;

/* ---------------------------------------------------------- stamping */

describe('fn_stampJournal', () => {
    test('CLOCK offset applies to following lines; a second CLOCK replaces it', () => {
        const r = fn_stampJournal('u1', [
            `${T0} READY - - RUN boot`,
            `${T0 + 1000} RUNNING - - CLOCK CLOCK tq=2 err_ms=50 fleet_minus_unix_ms=100 gps_ms=1`,
            `${T0 + 2000} RUNNING m 1 EMIT emit e1`,
            `${T0 + 3000} RUNNING - - CLOCK CLOCK tq=2 err_ms=60 fleet_minus_unix_ms=500`,
            `${T0 + 4000} RUNNING m 1 EMIT emit e2`,
        ]);
        expect(r.clock.synced).toBe(true);
        expect(r.clock.tq_max).toBe(2);
        // line 0 precedes the first CLOCK -> the first offset applies
        expect(r.stamped[0].t_ms).toBe(T0 + 100);
        expect(r.stamped[2].t_ms).toBe(T0 + 2100);
        expect(r.stamped[4].t_ms).toBe(T0 + 4500);
        expect(r.stamped[0].clock).toBe('fleet');
    });

    test('no CLOCK lines -> unsynced, unix_ms stamped as-is', () => {
        const r = fn_stampJournal('u1', [
            `${T0} RUNNING m 1 EMIT emit e1`,
            `${T0 + 500} RUNNING m 2 EMIT emit e2`,
        ]);
        expect(r.clock.synced).toBe(false);
        expect(r.stamped[0].t_ms).toBe(T0);
        expect(r.stamped[0].clock).toBe('local');
        expect(r.stamped[1].t_ms).toBe(T0 + 500);
    });

    test('unparseable lines are skipped', () => {
        const r = fn_stampJournal('u1', [
            'garbage line',
            `${T0} RUNNING m 1 EMIT emit e1`,
        ]);
        expect(r.stamped.length).toBe(1);
    });
});

/* ------------------------------------------------------------- fold */

describe('fn_foldUnit', () => {
    test('state/mission/seq headers reconstruct the supervisor cursor', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} READY - - RUN boot`,
            `${T0 + 100} RUNNING search - ACTIVATE activating mission search`,
            `${T0 + 500} RUNNING search 3 EMIT emit drop.ready`,
            `${T0 + 900} RUNNING search 5 EMIT emit found.it`,
            `${T0 + 950} COMPLETED - - RUN run x completed`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        // state sequence equals the journal's own state column
        const states = f.frames.map((fr) => fr.s.state);
        expect(states).toEqual(['READY', 'RUNNING', 'RUNNING', 'RUNNING', 'COMPLETED']);
        // history: state change + mission change + seq steps
        const missions = f.history.filter((h) => h.kind === 'mission');
        expect(missions.length).toBeGreaterThanOrEqual(2);   // search on, then off
        expect(missions[0].mission).toBe('search');
        const steps = f.history.filter((h) => h.kind === 'step');
        expect(steps.map((s) => s.seq)).toEqual([3, 5]);
    });

    test('gate release retrofits an open at seq-park time', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 2 NOTE row advanced`,
            `${T0 + 100} RUNNING m 3 NOTE parked at hold`,
            `${T0 + 200} RUNNING m 3 NOTE still parked`,
            `${T0 + 800} RUNNING m 3 GATE_RELEASE gate g1 released by drop.ready`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        const gates = f.history.filter((h) => h.kind === 'gate');
        const open = gates.find((g) => g.gate === 'open');
        const rel = gates.find((g) => g.gate === 'release');
        expect(open).toBeDefined();
        expect(rel).toBeDefined();
        expect(open!.t_ms).toBe(T0 + 100);    // seq first parked at 3
        expect(rel!.t_ms).toBe(T0 + 800);
        // the frame during the hold reports the wait
        const mid = fn_frameAt(f, T0 + 500);
        expect(mid).not.toBeNull();
        const w = mid!.s.wait;
        expect(w).not.toBeNull();
        expect(w!.step).toBe('g1');
        expect(w!.event).toBe('drop.ready');
        // after release the wait is gone
        const w_gone = fn_frameAt(f, T0 + 900)!.s.wait;
        expect(w_gone).toBeNull();
    });

    test('SG-05: release lines carry the cause envelope id/src; old lines still parse', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 3 NOTE parked`,
            `${T0 + 100} RUNNING m 3 GATE_RELEASE gate g1 released by drop.ready id=env-drop-9 src=uav_2`,
            `${T0 + 200} RUNNING m 4 NOTE parked`,
            `${T0 + 300} RUNNING m 4 GATE_RELEASE gate g2 released by drop.ready`,
            `${T0 + 400} RUNNING m 5 BRANCH branch b1 -> mission track (found.it) id=env-f-1 src=uav_9`,
            `${T0 + 500} RUNNING m 6 PREEMPT preempted m resume_seq=2 by hi (ev.hi id=env-hi-7 src=uav_4)`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        const gates = f.history.filter((h) => h.kind === 'gate' && h.gate === 'release');
        // new format: the exact firing envelope rides the entry
        expect(gates[0].cause_id).toBe('env-drop-9');
        expect(gates[0].cause_src).toBe('uav_2');
        expect(gates[0].event).toBe('drop.ready');   // tokens stripped off the cause
        expect(gates[0].text).toBe('gate g1 released by drop.ready');
        // the old format keeps parsing with the cause fields undefined
        expect(gates[1].cause_id).toBeUndefined();
        expect(gates[1].cause_src).toBeUndefined();
        expect(gates[1].event).toBe('drop.ready');
        // a branch line carries the cause the same way
        const br = gates.find((g) => g.step === 'b1');
        expect(br!.cause_id).toBe('env-f-1');
        expect(br!.cause_src).toBe('uav_9');
        // the folded status mirrors the 1087 'rel' block (newest release)
        const fr = fn_frameAt(f, T0 + 450)!.s.release;
        expect(fr).not.toBeNull();
        expect(fr!.st).toBe('b1');
        expect(fr!.by).toContain('found.it');
        expect(fr!.id).toBe('env-f-1');
        // a preempt line lands as an event entry naming the winner's envelope
        const pre = f.history.filter((h) => h.cause_id === 'env-hi-7');
        expect(pre.length).toBe(1);
        expect(pre[0].cause_src).toBe('uav_4');
    });

    test('SG-05: sensor-lane releases carry the cause envelope too', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 1 NOTE S: sig activated (act 1, by ev.k id=env-t-1 src=uav_3)`,
            `${T0 + 100} RUNNING m 1 GATE_RELEASE S: sig gate g released by ev.x id=env-s-2 src=uav_7`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        const sens = f.history.filter((h) => h.kind === 'sensor');
        expect(sens[0].cause_id).toBe('env-t-1');
        expect(sens[0].cause_src).toBe('uav_3');
        expect(sens[1].cause_id).toBe('env-s-2');
        expect(sens[1].cause_src).toBe('uav_7');
        const rel = fn_frameAt(f, T0 + 200)!.s.release;
        expect(rel!.by).toBe('ev.x');
        expect(rel!.id).toBe('env-s-2');
    });

    test('gate timeout + branch close the hold too', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 4 NOTE parked`,
            `${T0 + 300} RUNNING m 4 GATE_TIMEOUT gate g2 timed out -> continue`,
            `${T0 + 400} RUNNING m 5 BRANCH branch b1 -> mission other (found.it)`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        const gates = f.history.filter((h) => h.kind === 'gate');
        expect(gates.some((g) => g.gate === 'timeout')).toBe(true);
        expect(gates.some((g) => g.gate === 'release')).toBe(true);
    });

    test('sensor lane: S: lines open/update/close slots', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 1 NOTE S: sig activated (act 1, by ping)`,
            `${T0 + 100} RUNNING m 1 NOTE S: sig gate g waits ev (30 s)`,
            `${T0 + 200} RUNNING m 1 GATE_RELEASE S: sig gate g released by ev`,
            `${T0 + 300} RUNNING m 1 NOTE S: sig pass 1 done`,
            `${T0 + 400} RUNNING m 1 NOTE S: sig pass done - next in 60 s`,
            `${T0 + 500} RUNNING m 1 NOTE S: sig slot freed`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        const at = (t: number) => fn_frameAt(f, t)!.s.sensors;
        expect(fn_frameAt(f, T0 - 1)).toBeNull();      // before the journal
        expect(at(T0)).toEqual([{ m: 'sig', st: 'RUNNING' }]);
        expect(at(T0 + 150)).toEqual([{ m: 'sig', st: 'RUNNING' }]);
        expect(at(T0 + 450)).toEqual([{ m: 'sig', st: 'WAIT_REPEAT' }]);
        expect(at(T0 + 600).length).toBe(0);
        const sens = f.history.filter((h) => h.kind === 'sensor');
        expect(sens.length).toBe(6);
        expect(sens[sens.length - 1].sensors).toEqual([]);
    });

    test('sensor "run stopped"/"op ended" clear every slot', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 1 NOTE S: a activated (act 1, by x)`,
            `${T0 + 10} RUNNING m 1 NOTE S: b activated (act 1, by y)`,
            `${T0 + 20} RUNNING m 1 NOTE S: run stopped (op end) - 2 sensor slot(s) ending`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        expect(fn_frameAt(f, T0 + 30)!.s.sensors).toEqual([]);
    });

    test('approvals: REQ opens, OK/DENIED/TIMEOUT resolve by req id', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 1 APPROVAL_REQ APPROVAL_REQ launch main req=r1`,
            `${T0 + 100} RUNNING m 1 APPROVAL_REQ APPROVAL_REQ activate survey req=r2`,
            `${T0 + 200} RUNNING m 1 APPROVAL_OK APPROVAL_OK r1 by gcs`,
            `${T0 + 300} RUNNING m 1 APPROVAL_TIMEOUT APPROVAL_TIMEOUT r2`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        expect(fn_frameAt(f, T0 + 50)!.s.approvals.length).toBe(1);
        expect(fn_frameAt(f, T0 + 150)!.s.approvals.length).toBe(2);
        expect(fn_frameAt(f, T0 + 250)!.s.approvals.map((a) => a.req)).toEqual(['r2']);
        expect(fn_frameAt(f, T0 + 350)!.s.approvals.length).toBe(0);
        const marks = f.history.filter((h) => h.kind === 'approval');
        expect(marks.length).toBe(4);
        expect(marks.map((mk) => mk.event))
            .toEqual(['launch', 'activate', 'ok', 'timeout']);
    });

    test('SEP_ALERT keeps the newest hit per peer', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 1 SEP_ALERT SEP_ALERT copter2 h=19.9 v=0.0`,
            `${T0 + 100} RUNNING m 1 SEP_ALERT SEP_ALERT copter2 h=10.0 v=2.4`,
            `${T0 + 200} RUNNING m 1 SEP_ALERT SEP_ALERT copter3 h=5.0 v=1.0`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        const sep = fn_frameAt(f, T0 + 250)!.s.sep;
        expect(sep.length).toBe(2);
        expect(sep.find((x) => x.party === 'copter2')!.h).toBe(10.0);
    });

    test('PAUSE/RESUME and PHASE/OP_END fold into status', () => {
        const { stamped, clock } = fn_stampJournal('u1', [
            `${T0} RUNNING m 1 PHASE PHASE search`,
            `${T0 + 100} PAUSED m 1 PAUSE paused (pilot:loiter)`,
            `${T0 + 500} RUNNING m 1 RESUME resumed (was pilot:loiter)`,
            `${T0 + 900} RUNNING m 1 OP_END OP_END payload.dropped -> rtl`,
        ]);
        const f = fn_foldUnit('u1', stamped, clock);
        expect(fn_frameAt(f, T0 + 50)!.s.phase_id).toBe('search');
        expect(fn_frameAt(f, T0 + 200)!.s.pause).toBe('pilot:loiter');
        expect(fn_frameAt(f, T0 + 600)!.s.pause).toBeNull();
        expect(fn_frameAt(f, T0 + 950)!.s.operation_ended).toBe(true);
    });

    test('POS lines collect samples keyed by the named party', () => {
        const { stamped, clock } = fn_stampJournal('gcs', [
            `${T0} - - - POS copter1 47.1,8.5,120`,
            `${T0 + 100} - - - POS copter1 47.2,8.6,125`,
        ]);
        const f = fn_foldUnit('gcs', stamped, clock);
        expect(f.pos_samples.length).toBe(2);
        expect(f.pos_samples[0].party).toBe('copter1');
        expect(f.pos_samples[0].pos).toEqual([47.1, 8.5, 120]);
        // a self-sampling journal keeps its own trail directly
        expect(f.trail.length).toBe(0);
    });

    test('unsynced unit carries the warning', () => {
        const { stamped, clock } = fn_stampJournal('u1', [`${T0} RUNNING m 1 NOTE x`]);
        const f = fn_foldUnit('u1', stamped, clock);
        expect(f.clock.synced).toBe(false);
        expect(f.warnings).toContain('clock: unsynced');
    });
});

/* ------------------------------------------------------------ merge */

describe('fn_mergeReplay', () => {
    test('merged stream orders by (t_ms, unit, index)', () => {
        const sources: ReplayJournalSource[] = [
            {
                unit: 'b', lines: [
                    `${T0 + 100} RUNNING m 1 EMIT emit b1`,
                    `${T0 + 300} RUNNING m 1 EMIT emit b2`,
                ],
            },
            {
                unit: 'a', lines: [
                    `${T0 + 100} RUNNING m 1 EMIT emit a1`,   // same t -> unit order
                    `${T0 + 200} RUNNING m 1 EMIT emit a2`,
                    `${T0 + 200} RUNNING m 1 EMIT emit a2b`,  // same t+unit -> index
                ],
            },
        ];
        const m = fn_mergeReplay(sources, 'run1', 'op1');
        expect(m.stream.map((e) => `${e.unit}:${e.index}`))
            .toEqual(['a:0', 'b:0', 'a:1', 'a:2', 'b:1']);
        expect(m.extent).not.toBeNull();
        expect(m.extent!.t0).toBe(T0 + 100);
        expect(m.extent!.t1).toBe(T0 + 300);
        expect(m.units.map((u) => u.unit)).toEqual(['a', 'b']);
    });

    test('EMIT/EVENT_IN lines become merged event marks with src', () => {
        const m = fn_mergeReplay([{
            unit: 'u1',
            lines: [
                `${T0} RUNNING m 1 EMIT emit drop.ready`,
                `${T0 + 10} RUNNING m 1 EVENT_IN event phone.signal latched (from copter2)`,
            ],
        }]);
        expect(m.events.map((e) => e.name)).toEqual(['drop.ready', 'phone.signal']);
        expect(m.events[1].src).toBe('copter2');
    });

    test('pos/file payload lines become photo/detection pins', () => {
        const m = fn_mergeReplay([{
            unit: 'gcs',
            lines: [
                `${T0} - - - EVENT_IN event camera.captured src=c1 id=e9 pos=47.1,8.5 file=img_01.jpg tid=t-1`,
                `${T0 + 10} - - - EVENT_IN event detect.detected src=c2 id=e10 pos=47.2,8.6 tid=t-1`,
            ],
        }], 'r', 'o');
        expect(m.pins.length).toBe(2);
        expect(m.pins[0].kind).toBe('photo');
        expect(m.pins[0].file).toBe('img_01.jpg');
        expect(m.pins[0].tid).toBe('t-1');
        expect(m.pins[1].kind).toBe('detection');
        expect(m.pins[1].pos).toEqual([47.2, 8.6]);
    });

    test('WM_NEW/WM_UPDATE/WM_STATE rebuild the target timeline', () => {
        const m = fn_mergeReplay([{
            unit: 'u1',
            lines: [
                `${T0} RUNNING m 1 WM_NEW WM_NEW t-1 cls=vehicle pos=47.1,8.5`,
                `${T0 + 100} RUNNING m 1 WM_UPDATE WM_UPDATE t-1 pos=47.2,8.6 n=2`,
                `${T0 + 200} RUNNING m 1 WM_STATE WM_STATE t-1 confirmed by operator`,
                `${T0 + 300} RUNNING m 1 WM_STATE WM_STATE t-1 served by serves`,
            ],
        }]);
        const t = m.targets.get('t-1');
        expect(t).toBeDefined();
        expect(t!.cls).toBe('vehicle');
        expect(t!.members).toBe(2);
        expect(t!.positions.length).toBe(2);
        expect(t!.states.map((s) => s.st)).toEqual(['confirmed', 'served']);
    });

    test('anomalies collect FAULT/UNDELIVERED/SEP_ALERT/WM_DIVERGE', () => {
        const m = fn_mergeReplay([{
            unit: 'u1',
            lines: [
                `${T0} RUNNING m 1 FAULT FAULT: fc link lost`,
                `${T0 + 10} RUNNING m 1 UNDELIVERED UNDELIVERED run1:c2:5`,
                `${T0 + 20} RUNNING m 1 SEP_ALERT SEP_ALERT c2 h=5 v=1`,
                `${T0 + 30} RUNNING m 1 WM_DIVERGE WM_DIVERGE c3`,
            ],
        }]);
        expect(m.anomalies.map((a) => a.kind))
            .toEqual(['FAULT', 'UNDELIVERED', 'SEP_ALERT', 'WM_DIVERGE']);
    });

    test('OPERATOR lines + unsynced warnings land in the model', () => {
        const m = fn_mergeReplay([{
            unit: 'gcs',
            lines: [
                `${T0} - - - OPERATOR approve req r1 for u1`,
            ],
        }]);
        expect(m.operator_actions.length).toBe(1);
        expect(m.operator_actions[0].text).toContain('approve');
        expect(m.warnings.some((w) => w.indexOf('unsynced') >= 0)).toBe(true);
    });
});

/* -------------------------------------------- replay-run projection */

describe('fn_replayRun', () => {
    const srcs: ReplayJournalSource[] = [
        {
            unit: 'copter1', name: 'Copter 1', role: 'scout',
            lines: [
                `${T0} READY - - RUN run started`,
                `${T0 + 100} RUNNING search - ACTIVATE activating mission search`,
                `${T0 + 500} RUNNING search 3 EMIT emit drop.ready`,
                `${T0 + 800} RUNNING search 3 GATE_RELEASE gate g released by drop.ready`,
                `${T0 + 900} RUNNING search 4 OP_END OP_END x -> rtl`,
            ],
        },
        {
            unit: 'gcs',
            lines: [
                `${T0 + 50} - - - POS copter1 47.1,8.5,100`,
                `${T0 + 550} - - - POS copter1 47.2,8.6,110`,
            ],
        },
    ];

    test('projected state at t matches the journal cursor at t', () => {
        const m = fn_mergeReplay(srcs, 'run1', 'sar');
        const r0 = fn_replayRun(m, T0 + 50);
        const u0 = r0.units.get('copter1');
        expect(u0).toBeDefined();
        expect(u0!.status.state).toBe('READY');
        expect(u0!.status.mission_id).toBeNull();
        const r1 = fn_replayRun(m, T0 + 600);
        const u1 = r1.units.get('copter1')!;
        expect(u1.status.state).toBe('RUNNING');
        expect(u1.status.mission_id).toBe('search');
        expect(u1.status.seq).toBe(3);
        const w1 = u1.status.wait;
        expect(w1).not.toBeNull();                      // inside the hold
        const r2 = fn_replayRun(m, T0 + 950);
        const u2 = r2.units.get('copter1')!;
        expect(u2.status.seq).toBe(4);
        expect(u2.status.wait === null).toBe(true);
        expect(u2.status.operation_ended).toBe(true);
    });

    // MP-0268: a REFUSED journal line projects into sv.aerr; an engine
    // state change retires it (mirrors the live store's clear rule)
    test('REFUSED lines project sv.aerr; a state change clears it', () => {
        const m = fn_mergeReplay([{
            unit: 'copter1',
            lines: [
                `${T0} RUNNING m 3 NOTE note`,
                `${T0 + 100} RUNNING m 3 REFUSED REFUSED pause: pause rejected: engine is RUNNING by gcs-1`,
                `${T0 + 200} PAUSED m 3 PAUSE paused (operator)`,
            ],
        }], 'run1', 'sar');
        const r1 = fn_replayRun(m, T0 + 150);
        expect(r1.units.get('copter1')!.status.action_error).toEqual({
            a: 'pause', text: 'pause rejected: engine is RUNNING',
            by: 'gcs-1', t: Math.floor((T0 + 100) / 1000),
        });
        const r2 = fn_replayRun(m, T0 + 250);
        expect(r2.units.get('copter1')!.status.state).toBe('PAUSED');
        expect(r2.units.get('copter1')!.status.action_error).toBeNull();
    });

    test('POS lines project into the named unit\'s trail cut at t', () => {
        const m = fn_mergeReplay(srcs, 'run1', 'sar');
        const g0 = fn_replayRun(m, T0 + 200).units.get('copter1')!;
        expect(g0.trail.length).toBe(1);
        const g1 = fn_replayRun(m, T0 + 999).units.get('copter1')!;
        expect(g1.trail.length).toBe(2);
        expect(g1.roster!.position).toEqual([47.2, 8.6, 110]);
    });

    test('targets project at t (states + positions <= t)', () => {
        const m = fn_mergeReplay([{
            unit: 'u1',
            lines: [
                `${T0} RUNNING m 1 WM_NEW WM_NEW t-1 cls=vehicle pos=47.1,8.5`,
                `${T0 + 100} RUNNING m 1 WM_STATE WM_STATE t-1 confirmed by auto`,
                `${T0 + 200} RUNNING m 1 WM_UPDATE WM_UPDATE t-1 pos=47.9,8.9 n=3`,
            ],
        }]);
        const early = fn_replayRun(m, T0 + 50).targets;
        expect(early.length).toBe(1);
        expect(early[0].st).toBe('candidate');
        expect(early[0].pos).toEqual([47.1, 8.5]);
        const late = fn_replayRun(m, T0 + 250).targets;
        expect(late[0].st).toBe('confirmed');
        expect(late[0].pos).toEqual([47.9, 8.9]);
    });
});

/* -------------------- equivalence with the live run store --------- */

describe('replay fold vs live CRunStore (P4B-10-like scenario)', () => {
    const RUN = 'sar-a';
    const PARTY = 'uav_scout';

    // the same transitions, once as 1087 status updates into the live
    // store and once as the 1088 journal page the unit would emit
    function fn_live() {
        const s = new CRunStore();
        const st = (over: Partial<SupervisorStatusPayload>, off: number) =>
            s.fn_noteStatus(PARTY, {
                eng: 'v2', st: 'RUNNING', op: 'sar', role: 'scout', run: RUN,
                mis: 'search', mst: 'ACTIVE', step: 's1', seq: 1, ...over,
            }, T0 + off, T0 + off);
        st({ st: 'READY', mis: undefined, mst: undefined }, 0);
        st({}, 500);
        s.fn_noteEvent({
            senderID: PARTY, receivedAt: T0 + 700,
            entry: { v: 1, src: PARTY, run: RUN, n: 'drop.ready', id: 'e7', t: T0 + 700 },
        });
        st({ wait: { step: 'g', event: 'sweep.done', since: 0 } }, 800);
        st({}, 1600);
        st({ step: 's2', seq: 2 }, 3000);
        st({ st: 'COMPLETED', mis: undefined, mst: undefined }, 3100);
        return s;
    }
    // the journal page for the same run; JOURNAL_CORE ends before the
    // terminal line — fn_historyMatchesJournal maps every 'state|' entry
    // to the FIRST journal state line, so a trailing 'COMPLETED - -' is
    // a known false-positive of the comparator (the live history trips
    // it identically)
    const JOURNAL_CORE = [
        `${T0} READY - - RUN boot`,
        `${T0 + 500} RUNNING search - RUN active`,
        `${T0 + 500} RUNNING search - ACTIVATE search`,
        `${T0 + 700} RUNNING search 1 EMIT drop.ready`,
        `${T0 + 800} RUNNING search 1 GATE_OPEN g waiting sweep.done`,
        `${T0 + 1600} RUNNING search 1 GATE_RELEASE g`,
        `${T0 + 3000} RUNNING search 2 STEP_END s1`,
    ];
    const JOURNAL = [...JOURNAL_CORE, `${T0 + 3100} COMPLETED - - RUN done`];

    test('the folded history passes the journal ordering check', () => {
        const { stamped, clock } = fn_stampJournal(PARTY, JOURNAL_CORE);
        const f = fn_foldUnit(PARTY, stamped, clock);
        expect(fn_historyMatchesJournal(f.history, JOURNAL_CORE)).toBeNull();
    });

    test('folded history mirrors the live history sequence', () => {
        const live = fn_live().fn_unit(RUN, PARTY)!.history;
        const { stamped, clock } = fn_stampJournal(PARTY, JOURNAL);
        const f = fn_foldUnit(PARTY, stamped, clock);
        // every journal-marked transition appears in both, in order.
        // 'step' is left out: the live store tracks step_id (including
        // pre-mission steps) while the journal's seq column only exists
        // once a mission is active — granularity, not disagreement.
        for (const k of ['state', 'mission', 'gate', 'event']) {
            const lv = live.filter((e) => e.kind === k)
                .map((e) => `${e.mission ?? ''}|${e.seq ?? ''}`);
            const fd = f.history.filter((e) => e.kind === k)
                .map((e) => `${e.mission ?? ''}|${e.seq ?? ''}`);
            expect(fd).toEqual(lv);
        }
    });
});

/* ------------------------------------ single-vehicle Phase-2 replay */

describe('single-vehicle Phase-2 journal (no CLOCK, no fleet sync)', () => {
    test('a Phase-2-style journal replays end-to-end', () => {
        // pre-4A journals have no CLOCK lines — unix stamps only
        const m = fn_mergeReplay([{
            unit: 'uav1', name: 'UAV 1', role: 'solo',
            lines: [
                `${T0} RUNNING survey - ACTIVATE activating mission survey`,
                `${T0 + 2000} RUNNING survey 1 EMIT emit wp.reached`,
                `${T0 + 4000} RUNNING survey 2 NOTE advanced`,
                `${T0 + 5000} RUNNING survey 2 NOTE mission survey done`,
                `${T0 + 5100} COMPLETED - - RUN run r1 completed`,
            ],
        }], 'r1', 'op1');
        expect(m.warnings.some((w) => w.indexOf('unsynced') >= 0)).toBe(true);
        const r = fn_replayRun(m, T0 + 3000);
        const u = r.units.get('uav1')!;
        expect(u.status.state).toBe('RUNNING');
        expect(u.status.mission_id).toBe('survey');
        expect(u.status.seq).toBe(1);   // seq 2 starts at T0+4000
        expect(u.history.every((h) => h.clock === 'local')).toBe(true);
        const end = fn_replayRun(m, T0 + 5200).units.get('uav1')!;
        expect(end.status.state).toBe('COMPLETED');
    });
});
