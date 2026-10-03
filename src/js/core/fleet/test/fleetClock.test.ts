/**
 * P4A-07 / CLOCK.md T2-T4 — fleetClock.test.ts
 *
 * TypeScript twin of de_comm's test_ev_fleet.cpp clock cases: the same
 * scenario vectors drive CEvFleetClock with a manually advanced monotonic
 * clock. Keep the numbers identical on both sides.
 */

import { CEvFleetClock, EV_CLOCK_COARSE_ERR_MS } from '../fleetClock';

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
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

describe('P4A-07 fleet clock (shared vectors with test_ev_fleet.cpp)', () => {

    // connect push: coarse sync, tq 2, offset = ts - rx
    test('clock connect push', () => {
        const c = new CEvFleetClock();
        expect(c.tq(0)).toBe(0);
        c.onConnectPush(1000000, 1000);          // server says t=1e6 at rx 1000
        expect(c.synced()).toBe(true);
        expect(c.tq(1000)).toBe(2);
        expect(c.nowFleet(2000)).toBe(1000000 + 1000);
        expect(c.errMs(1000)).toBe(EV_CLOCK_COARSE_ERR_MS);
    });

    // a 3-ping burst keeps the smallest round trip (bid groups them)
    test('clock min-rtt burst', () => {
        const c = new CEvFleetClock();
        c.onConnectPush(1000000, 1000);
        // burst 7: rtts 60, 20, 40 - the middle sample wins
        expect(c.onPong(2000, 2060, 1001030, 7)).toBe(true);   // rtt 60
        expect(c.onPong(2100, 2120, 1001020, 7)).toBe(true);   // rtt 20 -> adopt
        expect(c.onPong(2200, 2240, 1001040, 7)).toBe(false);  // rtt 40 - worse
        // adopted: offset = ts - (tx + rtt/2) = 1001020 - 2110
        expect(c.offset()).toBe(1001020 - (2100 + 10));
        expect(c.errMs(2120)).toBe(10);
    });

    // a lone ping (bid 0) is its own burst - every sample is a candidate
    test('clock lone pings', () => {
        const c = new CEvFleetClock();
        expect(c.onPong(100, 120, 5010, 0)).toBe(true);    // rtt 20
        expect(c.offset()).toBe(5010 - 110);
        expect(c.onPong(200, 300, 5250, 0)).toBe(true);    // rtt 100 - still under the spike gate
    });

    // while freshly synced, a far-worse rtt is a spike and is rejected
    test('clock spike rejection', () => {
        const c = new CEvFleetClock();
        c.onConnectPush(1000000, 0);
        expect(c.onPong(1000, 1020, 1001010, 1)).toBe(true);   // rtt 20 -> err 10
        expect(c.onPong(2000, 2500, 1002250, 2)).toBe(false);  // rtt 500 spike
        expect(c.errMs(2500)).toBe(10);                      // old sync kept
        expect(c.offset()).toBe(1001010 - 1010);
    });

    // tq ladder: 2 within 10 min of the last sync, 1 (holdover) past it
    test('clock tq transitions', () => {
        const c = new CEvFleetClock();
        expect(c.tq(0)).toBe(0);
        c.onConnectPush(1000000, 0);
        expect(c.tq(0)).toBe(2);
        expect(c.tq(599999)).toBe(2);
        expect(c.tq(600001)).toBe(1);                        // holdover
        // in holdover a fresh sample re-syncs (no spike gate there)
        expect(c.onPong(700000, 700100, 2000000 + 100, 9)).toBe(true);
        expect(c.tq(700100)).toBe(2);
    });

    // err grows at 50 ppm while in holdover
    test('clock holdover drift', () => {
        const c = new CEvFleetClock();
        c.onConnectPush(1000000, 0);
        c.onPong(1000, 1020, 1001010, 1);                      // err 10
        expect(c.errMs(1020)).toBe(10);
        // 200000 ms into holdover: +50 ppm = +10 ms
        const t = 1020 + 600001 + 200000;
        expect(c.tq(t)).toBe(1);
        expect(c.errMs(t)).toBe(10 + Math.trunc((t - 1020) / 20000));   // 50ppm = 1/20000
    });

    // a clock never synced reports tq 0 and callers write t=0
    test('clock never synced', () => {
        const c = new CEvFleetClock();
        expect(c.tq(12345)).toBe(0);
        expect(c.synced()).toBe(false);
    });

    // in-burst samples interleaved with a lone ping still pick the burst min
    test('clock burst interleave', () => {
        const c = new CEvFleetClock();
        c.onConnectPush(1000000, 0);
        c.onPong(1000, 1010, 1001005, 1);                       // ref rtt 10
        expect(c.onPong(2000, 2080, 1002040, 5)).toBe(true);    // burst 5 rtt 80
        expect(c.onPong(2100, 2110, 1002110, 0)).toBe(true);    // lone rtt 10 -> adopt, err 5
        expect(c.onPong(2200, 2240, 1002220, 5)).toBe(true);    // burst 5 rtt 40 -> adopt, err 20
        expect(c.errMs(2240)).toBe(20);
    });

    // an absurd rtt is always rejected
    test('clock sanity', () => {
        const c = new CEvFleetClock();
        expect(c.onPong(2000, 1000, 5000000, 0)).toBe(false);   // negative rtt
        expect(c.onPong(0, 400000, 5000000, 0)).toBe(false);    // rtt over the sane bound
        expect(c.synced()).toBe(false);
    });
});
