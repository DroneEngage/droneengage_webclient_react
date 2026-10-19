/**
 * TASK-P6-06 — CRunStore tests: ordering, history bound, dirty-drain
 * coalescing bookkeeping, decoder glue shape.
 */
import { CRunStore, RUN_HISTORY_MAX_PER_UNIT, RUN_TRAIL_MAX } from '../runStore';
import { fn_cardRows } from '../runView';
import type { SupervisorStatusPayload, RosterPayload } from '../../../protocol/messages';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    toContain(expected: unknown): void;
    not: { toBe(expected: unknown): void; toBeNull(): void };
};
/* eslint-enable no-unused-vars */

const PARTY = 'uav_1';
const RUN = 'run-aaaa';

function fn_status(p: Partial<SupervisorStatusPayload>): SupervisorStatusPayload {
    return {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: 'scout', run: RUN,
        mis: 'search', mst: 'ACTIVE', step: 'w1', seq: 1,
        ...p,
    };
}

function fn_roster(p: Partial<RosterPayload>): { senderID: string; entry: RosterPayload; receivedAt: number } {
    return {
        senderID: PARTY,
        receivedAt: 1000,
        entry: {
            v: 1, op: 'sar', oh: '0123456789abcdef', run: RUN, src: PARTY,
            role: 'scout', st: 'RUNNING', bat: 80,
            pos: [30.0, 31.0, 50], tq: 2, t: 5_000_000,
            ...p,
        },
    };
}

describe('CRunStore — status intake + history', () => {
    test('creates the run + unit, records state/mission/step changes in order', () => {
        const s = new CRunStore();
        expect(s.fn_noteStatus(PARTY, fn_status({ st: 'READY', mis: undefined, mst: undefined }), 1000, 5_000_000)).toBe(true);
        expect(s.fn_noteStatus(PARTY, fn_status({ st: 'RUNNING' }), 1100, 5_000_100)).toBe(true);
        expect(s.fn_noteStatus(PARTY, fn_status({ step: 'w2', seq: 2 }), 1200, 5_000_200)).toBe(true);
        const u = s.fn_unit(RUN, PARTY)!;
        expect(u.status.state).toBe('RUNNING');
        expect(u.history.map((e) => e.kind)).toEqual([
            'state', 'step',              // READY note (mis stays null)
            'state', 'mission',           // RUNNING + 'search' lands
            'step',                       // w2
        ]);
        // fleet stamps land on the entries when the clock is synced
        expect(u.history.every((e) => e.clock === 'fleet')).toBe(true);
        expect(u.history[0].t_ms).toBe(5_000_000);
        // MP-0265: sv.hold decodes; absent -> false
        expect(u.status.hold).toBe(false);
        s.fn_noteStatus(PARTY, fn_status({ st: 'PAUSED', pause: 'operator', hold: true }), 1300, 5_000_300);
        expect(u.status.hold).toBe(true);
        // MP-0268: sv.aerr decodes as an object; absent -> null
        expect(u.status.action_error).toBeNull();
        s.fn_noteStatus(PARTY, fn_status({
            aerr: { a: 'resume', text: 'resume refused: DE-Pilot is active', by: 'gcs-1', t: 1700000000 },
        }), 1400, 5_000_400);
        expect(u.status.action_error).toEqual(
            { a: 'resume', text: 'resume refused: DE-Pilot is active', by: 'gcs-1', t: 1700000000 });
        s.fn_noteStatus(PARTY, fn_status({ st: 'RUNNING' }), 1500, 5_000_500);
        expect(u.status.action_error).toBeNull();
    });

    test('tq 0 stamps fall back to local rx and are marked "local"', () => {
        const s = new CRunStore();
        s.fn_noteStatus(PARTY, fn_status({ st: 'READY' }), 1000, null);
        const u = s.fn_unit(RUN, PARTY)!;
        expect(u.history[0].clock).toBe('local');
        expect(u.history[0].t_ms).toBe(1000);
    });

    test('identical status notes append no history', () => {
        const s = new CRunStore();
        s.fn_noteStatus(PARTY, fn_status({}), 1000, 5_000_000);
        s.fn_noteStatus(PARTY, fn_status({}), 1100, 5_000_100);
        const u = s.fn_unit(RUN, PARTY)!;
        const n = u.history.length;
        s.fn_noteStatus(PARTY, fn_status({}), 1200, 5_000_200);
        expect(u.history.length).toBe(n);
    });

    test('gate wait opens + releases a span entry pair', () => {
        const s = new CRunStore();
        s.fn_noteStatus(PARTY, fn_status({}), 1000, 5_000_000);
        s.fn_noteStatus(PARTY, fn_status({ wait: { step: 'g', event: 'drop.ready', since: 2 } }), 1100, 5_000_100);
        s.fn_noteStatus(PARTY, fn_status({}), 1500, 5_000_500);
        const kinds = s.fn_unit(RUN, PARTY)!.history
            .filter((e) => e.kind === 'gate').map((e) => e.gate);
        expect(kinds).toEqual(['open', 'release']);
    });

    test('SG-05: a 1087 release block (rel) lands the exact cause on the entry', () => {
        const s = new CRunStore();
        s.fn_noteStatus(PARTY, fn_status({}), 1000, 5_000_000);
        s.fn_noteStatus(PARTY, fn_status({ wait: { step: 'g', event: 'drop.ready', since: 2 } }), 1100, 5_000_100);
        s.fn_noteStatus(PARTY, fn_status({
            rel: { st: 'g', by: 'drop.ready', id: 'env-9', src: 'uav_2', t: 5_000_400 },
        }), 1500, 5_000_500);
        const u = s.fn_unit(RUN, PARTY)!;
        const rel = u.history.filter((e) => e.kind === 'gate' && e.gate === 'release');
        expect(rel.length).toBe(1);
        expect(rel[0].cause_id).toBe('env-9');
        expect(rel[0].cause_src).toBe('uav_2');
        expect(rel[0].text).toBe('gate g released by drop.ready');
        expect(u.status.release).not.toBeNull();
        expect(u.status.release!.id).toBe('env-9');
        // a rel naming a different step than the closed hold falls back
        s.fn_noteStatus(PARTY, fn_status({ wait: { step: 'h', event: 'ev.x', since: 0 } }), 1600, 5_000_600);
        s.fn_noteStatus(PARTY, fn_status({
            rel: { st: 'zz', by: 'other.ev', id: 'e0', src: 'uav_9', t: 5_000_700 },
        }), 1700, 5_000_700);
        const last = u.history[u.history.length - 1];
        expect(last.kind).toBe('gate');
        expect(last.gate).toBe('release');
        expect(last.cause_id).toBe(undefined);
        // the fallback still names the step whose hold closed — the
        // graph binds the release to the real open step node instead
        // of minting an anonymous one
        expect(last.step).toBe('h');
        expect(last.text).toBe('gate h released');
    });

    test('pause + fault + approvals + sep land as entries', () => {
        const s = new CRunStore();
        s.fn_noteStatus(PARTY, fn_status({}), 1000, 5_000_000);
        s.fn_noteStatus(PARTY, fn_status({ pause: 'pilot:loiter' }), 1100, 5_000_100);
        s.fn_noteStatus(PARTY, fn_status({ err: 'gps loss', st: 'FAULT' }), 1200, 5_000_200);
        s.fn_noteStatus(PARTY, fn_status({
            approvals: [{ req: 'r1', kind: 'activate', mission: 'search', summary: 'activate search', t_req: 0, left_s: 90, timeout_s: 120, policy: 'operator' }],
            sep: [{ party: 'uav_2', h: 12, v: 3 }],
        }), 1300, 5_000_300);
        const h = s.fn_unit(RUN, PARTY)!.history;
        const kinds = h.map((e) => e.kind);
        expect(kinds).toContain('pause');
        expect(kinds).toContain('fault');
        expect(kinds).toContain('approval');
        expect(kinds).toContain('sep');
        // summary already leads with the kind — no 'activate activate'
        const appr = h.find((e) => e.kind === 'approval');
        expect(appr?.text).toBe('approval activate search');
    });

    test('history stays bounded at RUN_HISTORY_MAX_PER_UNIT', () => {
        const s = new CRunStore();
        s.fn_noteStatus(PARTY, fn_status({}), 0, 5_000_000);
        const n = RUN_HISTORY_MAX_PER_UNIT + 50;
        for (let i = 0; i < n; ++i) {
            s.fn_noteStatus(PARTY, fn_status({ step: 'w' + (i % 2), seq: i }), 1000 + i, 5_000_000 + i);
        }
        const u = s.fn_unit(RUN, PARTY)!;
        expect(u.history.length).toBe(RUN_HISTORY_MAX_PER_UNIT);
        expect(u.history_dropped).toBeGreaterThan(0);
        // the kept entries are the newest ones
        expect(u.history[u.history.length - 1].t_ms).toBe(5_000_000 + n - 1);
    });

    test('history entries keep receive order (t_ms non-decreasing per feed)', () => {
        const s = new CRunStore();
        for (let i = 0; i < 20; ++i) {
            s.fn_noteStatus(PARTY, fn_status({ step: 'w' + i }), i * 100, 5_000_000 + i * 100);
        }
        const h = s.fn_unit(RUN, PARTY)!.history;
        for (let i = 1; i < h.length; ++i) {
            expect(h[i].t_ms).toBeGreaterThanOrEqual(h[i - 1].t_ms);
        }
    });
});

describe('CRunStore — roster + events + dirty drain', () => {
    test('roster lands the unit + grows the trail; replay rejected', () => {
        const s = new CRunStore();
        expect(s.fn_noteRoster(fn_roster({}), 5_000_000)).toBe(true);
        const u = s.fn_unit(RUN, PARTY)!;
        expect(u.roster!.battery_pct).toBe(80);
        expect(u.trail.length).toBe(1);
        // an older rx stamp is dropped (out-of-order replay)
        expect(s.fn_noteRoster({ ...fn_roster({ bat: 10 }), receivedAt: 500 }, 5_000_000)).toBe(false);
        expect(u.roster!.battery_pct).toBe(80);
    });

    test('a wrong sender/src pairing is dropped', () => {
        const s = new CRunStore();
        const d = fn_roster({});
        expect(s.fn_noteRoster({ ...d, senderID: 'spoof' }, null)).toBe(false);
        expect(s.fn_run(RUN)).toBeNull();
    });

    test('1090 envelopes mark the emitter row + the run event list', () => {
        const s = new CRunStore();
        const env = { v: 1, src: PARTY, run: RUN, n: 'target.found', id: 'e1', t: 5_000_100 };
        expect(s.fn_noteEvent({ senderID: PARTY, entry: env, receivedAt: 100 })).toBe(true);
        const run = s.fn_run(RUN)!;
        expect(run.events.length).toBe(1);
        expect(run.events[0].name).toBe('target.found');
        const h = s.fn_unit(RUN, PARTY)!.history;
        expect(h[h.length - 1].kind).toBe('event');
        expect(h[h.length - 1].event).toBe('target.found');
    });

    test('fn_takeDirty drains once — the <= 5/s flush contract', () => {
        const s = new CRunStore();
        s.fn_noteStatus(PARTY, fn_status({}), 1000, 5_000_000);
        s.fn_noteStatus(PARTY, fn_status({ step: 'w2' }), 1100, 5_000_100);
        expect(s.fn_takeDirty()).toEqual([RUN]);
        expect(s.fn_takeDirty()).toEqual([]);   // nothing new since the flush
    });

    test('the trail stays within the 10-minute window + hard cap', () => {
        const s = new CRunStore();
        const base = 5_000_000;
        // every 4 s for > 10 min of fleet time, moving each beat
        for (let i = 0; i < 200; ++i) {
            const t = base + i * 4000;
            s.fn_noteRoster({
                ...fn_roster({ pos: [30.0 + i * 5e-5, 31.0, 50], t }),
                receivedAt: i * 4000,
            }, t);
        }
        const u = s.fn_unit(RUN, PARTY)!;
        expect(u.trail.length).toBeLessThanOrEqual(RUN_TRAIL_MAX);
        const newest = u.trail[u.trail.length - 1];
        expect(newest.t_ms - u.trail[0].t_ms).toBeLessThanOrEqual(10 * 60 * 1000 + 1);
    });

    test('targets land on the run record', () => {
        const s = new CRunStore();
        s.fn_noteTargets(RUN, [{ tid: 't1', cls: 'fire', st: 'confirmed', pos: [30, 31], unc_m: 10, conf: 0.8 } as any], 1);
        expect(s.fn_run(RUN)!.targets.length).toBe(1);
    });

    test('SU-06: ms.pa lands as pos_age_s; a pa without stc is not static', () => {
        const s = new CRunStore();
        s.fn_noteRoster(fn_roster({ pa: 8 }), 5_000_000);
        const u = s.fn_unit(RUN, PARTY)!;
        expect(u.roster!.pos_age_s).toBe(8);
        expect(u.roster!.is_static).toBe(undefined);
        // fresh fix (no pa) restores null
        s.fn_noteRoster({ ...fn_roster({}), receivedAt: 2000 }, 5_000_000);
        expect(u.roster!.pos_age_s).toBeNull();
    });

    test('SU-06: the card row exposes pos_stale + pos_age_s', () => {
        const s = new CRunStore();
        s.fn_noteRoster(fn_roster({ pa: 11 }), 5_000_000);
        const row = fn_cardRows(s.fn_run(RUN)!, 2000)[0];
        expect(row.pos_stale).toBe(true);
        expect(row.pos_age_s).toBe(11);
        s.fn_noteRoster({ ...fn_roster({}), receivedAt: 2000 }, 5_000_000);
        const row2 = fn_cardRows(s.fn_run(RUN)!, 3000)[0];
        expect(row2.pos_stale).toBe(false);
        expect(row2.pos_age_s).toBeNull();
    });
});

describe('CRunStore — P4A-04 seen delta', () => {
    test('1087 seen deltas accumulate; empty heartbeats and resends keep the log', () => {
        const s = new CRunStore();
        const a = { n: 'sdr.signal', src: 'sdr1', t: 10, eid: 'e1' };
        const b = { n: 'scan.begin', src: 'sdr1', t: 5 };
        s.fn_noteStatus(PARTY, fn_status({ seen: [b] } as any), 1000, 5_000_000);
        s.fn_noteStatus(PARTY, fn_status({ seen: [a] } as any), 1100, 5_000_100);
        s.fn_noteStatus(PARTY, fn_status({}), 1200, 5_000_200);              // heartbeat
        s.fn_noteStatus(PARTY, fn_status({ seen: [b, a] } as any), 1300, 5_000_300); // restore resend
        const u = s.fn_unit(RUN, PARTY)!;
        expect(u.status.seen.map((e) => e.n)).toEqual(['scan.begin', 'sdr.signal']);
    });
});
