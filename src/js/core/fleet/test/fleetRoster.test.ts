/**
 * P4A-07 — fleetRoster.test.ts
 *
 * GCS-side roster store tests (CFleetRoster in observe-only form; the
 * vehicle-side transitions live in de_comm's test_ev_fleet.cpp). A manually
 * advanced clock drives the stale/lost display thresholds.
 */

import { CFleetRoster, fn_fleetPeerState,
         FLEET_ROSTER_STALE_MS, FLEET_ROSTER_LOST_MS } from '../fleetRoster';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    toBeNull(): void;
    toBeUndefined(): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

function rosterMs(src: string, run = 'run-1', oh = 'oh-1', role = 'scout') {
    return { v: 1, op: 'op1', oh, run, src, role, st: 'RUNNING', bat: 80, tq: 2, terr: 5 };
}

describe('P4A-07 fleet roster store', () => {

    test('note stores a valid roster keyed by run', () => {
        const r = new CFleetRoster();
        expect(r.fn_note(rosterMs('u2'), 'u2', 1000)).toBe(true);
        expect(r.fn_size()).toBe(1);
        const rows = r.fn_entries({ run_id: 'run-1' }, 1100);
        expect(rows.length).toBe(1);
        expect(rows[0].party_id).toBe('u2');
        expect(rows[0].battery_pct).toBe(80);
        expect(rows[0].state).toBe('alive');
        expect(rows[0].age_ms).toBe(100);
    });

    test('rejects malformed or forged entries', () => {
        const r = new CFleetRoster();
        expect(r.fn_note(null, 'u2', 0)).toBe(false);
        expect(r.fn_note('x', 'u2', 0)).toBe(false);
        expect(r.fn_note({ oh: 'oh-1', run: 'run-1', src: 'u2' }, 'u2', 0)).toBe(false);    // no v
        expect(r.fn_note({ v: 1, oh: 'oh-1', run: 'run-1' }, 'u2', 0)).toBe(false);        // no src
        expect(r.fn_note(rosterMs('u2'), 'u3', 0)).toBe(false);                            // sd mismatch
        expect(r.fn_note({ v: 1, oh: 'oh-1', src: 'u2' }, 'u2', 0)).toBe(false);           // no run
        expect(r.fn_note({ v: 1, run: 'run-1', src: 'u2' }, 'u2', 0)).toBe(false);         // no oh
        expect(r.fn_size()).toBe(0);
    });

    test('out-of-order replays do not roll an entry back', () => {
        const r = new CFleetRoster();
        expect(r.fn_note(rosterMs('u2'), 'u2', 5000)).toBe(true);
        const older = rosterMs('u2');
        older.st = 'READY';
        expect(r.fn_note(older, 'u2', 4000)).toBe(false);      // rx older than stored
        expect(r.fn_entries({ run_id: 'run-1' }, 5000)[0].supervisor_state).toBe('RUNNING');
    });

    test('age computes stale then lost', () => {
        const r = new CFleetRoster();
        r.fn_note(rosterMs('u2'), 'u2', 0);
        expect(r.fn_entries({ run_id: 'run-1' }, FLEET_ROSTER_STALE_MS - 1)[0].state).toBe('alive');
        expect(r.fn_entries({ run_id: 'run-1' }, FLEET_ROSTER_STALE_MS + 1)[0].state).toBe('stale');
        expect(r.fn_entries({ run_id: 'run-1' }, FLEET_ROSTER_LOST_MS + 1)[0].state).toBe('lost');
        // a fresh note revives the row (peer back)
        r.fn_note(rosterMs('u2'), 'u2', FLEET_ROSTER_LOST_MS + 1);
        expect(r.fn_entries({ run_id: 'run-1' }, FLEET_ROSTER_LOST_MS + 2)[0].state).toBe('alive');
    });

    test('runs stay separate; op filter folds them with latest-rx wins', () => {
        const r = new CFleetRoster();
        r.fn_note(rosterMs('u2', 'run-a'), 'u2', 0);
        r.fn_note(rosterMs('u3', 'run-b'), 'u3', 0);
        expect(r.fn_entries({ run_id: 'run-a' }, 0).length).toBe(1);
        expect(r.fn_entries({ run_id: 'run-b' }, 0).length).toBe(1);

        // READY-window view: same unit in two runs keeps the newest entry
        const newer = rosterMs('u2', 'run-b');
        newer.st = 'READY';
        r.fn_note(newer, 'u2', 100);
        const rows = r.fn_entries({ operation_name: 'op1' }, 200);
        expect(rows.length).toBe(2);
        expect(rows.find((e) => e.party_id === 'u2')?.supervisor_state).toBe('READY');
    });

    test('op filter ignores other operations', () => {
        const r = new CFleetRoster();
        r.fn_note(rosterMs('u2'), 'u2', 0);
        const other = rosterMs('u9');
        other.op = 'op2';
        r.fn_note(other, 'u9', 0);
        const rows = r.fn_entries({ operation_name: 'op1' }, 0);
        expect(rows.length).toBe(1);
        expect(rows[0].party_id).toBe('u2');
    });

    test('prune drops long-lost entries and empty runs', () => {
        const r = new CFleetRoster();
        r.fn_note(rosterMs('u2'), 'u2', 0);
        // a later note far in the future prunes u2's run
        r.fn_note(rosterMs('u7', 'run-9'), 'u7', 200000);
        expect(r.fn_entries({ run_id: 'run-1' }, 200000).length).toBe(0);
        expect(r.fn_size()).toBe(1);
    });

    test('SU-06: ms.pa lands as pos_age_s; absent parses null', () => {
        const r = new CFleetRoster();
        r.fn_note({ ...rosterMs('u2'), pa: 7 }, 'u2', 1000);
        r.fn_note(rosterMs('u3'), 'u3', 1000);
        const rows = r.fn_entries({ run_id: 'run-1' }, 1100);
        expect(rows.find((e) => e.party_id === 'u2')?.pos_age_s).toBe(7);
        expect(rows.find((e) => e.party_id === 'u3')?.pos_age_s).toBeNull();
    });

    test('SU-06: a stale pa never marks the unit static', () => {
        const r = new CFleetRoster();
        r.fn_note({ ...rosterMs('u2'), pa: 12 }, 'u2', 1000);
        r.fn_note({ ...rosterMs('u3'), stc: true }, 'u3', 1000);
        const rows = r.fn_entries({ run_id: 'run-1' }, 1100);
        expect(rows.find((e) => e.party_id === 'u2')?.is_static).toBe(undefined);
        expect(rows.find((e) => e.party_id === 'u3')?.is_static).toBe(true);
    });

    test('SU-06: pa clears back to null on the next fresh roster', () => {
        const r = new CFleetRoster();
        r.fn_note({ ...rosterMs('u2'), pa: 9 }, 'u2', 1000);
        r.fn_note(rosterMs('u2'), 'u2', 2000);            // recovery: no pa
        expect(r.fn_entries({ run_id: 'run-1' }, 2100)[0].pos_age_s).toBeNull();
    });

    test('fn_fleetPeerState follows the sender rate (hz)', () => {
        // 1 Hz sender: stale after 3 s, lost after the 15 s floor
        expect(fn_fleetPeerState(0, 3001, 1)).toBe('stale');
        expect(fn_fleetPeerState(0, 15001, 1)).toBe('lost');
        // default 0.2 Hz: 15 s / 30 s
        expect(fn_fleetPeerState(0, 14000)).toBe('alive');
        expect(fn_fleetPeerState(0, 15001)).toBe('stale');
        expect(fn_fleetPeerState(0, 30001)).toBe('lost');
    });

    test('fn_fleetPeerState edges', () => {
        expect(fn_fleetPeerState(0, FLEET_ROSTER_STALE_MS)).toBe('alive');
        expect(fn_fleetPeerState(0, FLEET_ROSTER_STALE_MS + 1)).toBe('stale');
        expect(fn_fleetPeerState(0, FLEET_ROSTER_LOST_MS)).toBe('stale');
        expect(fn_fleetPeerState(0, FLEET_ROSTER_LOST_MS + 1)).toBe('lost');
    });
});
