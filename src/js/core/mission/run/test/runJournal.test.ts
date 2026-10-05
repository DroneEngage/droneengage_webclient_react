/**
 * TASK-P6-06 — runView journal helpers: the 1088 line parser, the
 * fleet-ms alignment, and the history-vs-journal ordering comparator
 * (acceptance check).
 *
 * Journal wire format (1088 `lines[]`): "<unix_ms> <st> <mis|-> <seq|->
 * <KIND> <text>"; CLOCK lines carry `fleet_minus_unix_ms` so the page
 * can be stamped into the fleet-time domain. A synthetic P4B-10-style
 * scenario drives the comparator — the same transitions land in the
 * live history and in the journal page, and the orders must agree.
 */
import {
    fn_parseJournalLine, fn_journalFleetMs, fn_journalSemantics,
    fn_historyMatchesJournal,
} from '../runView';
import { CRunStore } from '../runStore';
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
    toBeGreaterThan(expected: number): void;
    not: { toBe(expected: unknown): void; toBeNull(): void };
};
/* eslint-enable no-unused-vars */

const RUN = 'sar-a';
const PARTY = 'uav_scout';
const T0 = 5_000_000;

describe('fn_parseJournalLine', () => {
    test('parses the "<unix_ms> <st> <mis> <seq> <KIND> <text>" shape', () => {
        const l = fn_parseJournalLine('5000500 RUNNING search 3 ACTIVATE wide_search');
        expect(l).not.toBeNull();
        expect(l!.unix_ms).toBe(5000500);
        expect(l!.engine_state).toBe('RUNNING');
        expect(l!.mission).toBe('search');
        expect(l!.seq).toBe(3);
        expect(l!.kind).toBe('ACTIVATE');
        expect(l!.text).toBe('wide_search');
    });

    test("'-' placeholders decode to null mission/seq", () => {
        const l = fn_parseJournalLine('5000000 READY - - RUN boot')!;
        expect(l.mission).toBeNull();
        expect(l.seq).toBeNull();
        expect(l.kind).toBe('RUN');
    });

    test('a CLOCK line carries the fleet-minus-unix offset', () => {
        const l = fn_parseJournalLine('5000000 - - - CLOCK fleet_minus_unix_ms=2000 origin=pub')!;
        expect(l.kind).toBe('CLOCK');
        expect(l.fleet_minus_unix_ms).toBe(2000);
    });

    test('free-form lines parse as NOTE; junk returns null', () => {
        expect(fn_parseJournalLine('5000000 - - - NOTE hello world')!.kind).toBe('NOTE');
        expect(fn_parseJournalLine('PROGRESS mission=search units=1/3')).toBeNull();
        expect(fn_parseJournalLine('')).toBeNull();
    });
});

describe('fn_journalFleetMs', () => {
    test('lines get unix+offset; a CLOCK line shifts the offset onward', () => {
        const out = fn_journalFleetMs([
            '5000000 - - - CLOCK fleet_minus_unix_ms=2000 origin=pub',
            '5000500 RUNNING search 1 EMIT drop.ready',
            '5000600 RUNNING search 1 STEP_END s1',
        ], 0);
        expect(out.length).toBe(3);
        expect(out[1].t_ms).toBe(5002500);   // unix 5000500 + 2000
        expect(out[2].t_ms).toBe(5002600);
    });

    test('the default offset applies before the first CLOCK line', () => {
        const out = fn_journalFleetMs([
            '5000000 RUNNING search 1 ACTIVATE m',
        ], 1234);
        expect(out[0].t_ms).toBe(5001234);
    });
});

/**
 * The P4B-10 SAR-scenario-A ordering fixture: a scout runs 'search',
 * an event lands, a gate opens + releases, a pause hits, the step
 * advances — all under one fleet clock. The journal page the unit's
 * 1088 download would carry is written alongside.
 */
function fn_scenarioA() {
    const s = new CRunStore();
    const st = (over: Partial<SupervisorStatusPayload>, off: number) =>
        s.fn_noteStatus(PARTY, {
            eng: 'v2', st: 'RUNNING', op: 'sar', role: 'scout', run: RUN,
            mis: 'search', mst: 'ACTIVE', step: 's1', seq: 1, ...over,
        }, T0 + off, T0 + off);
    st({ st: 'READY', mis: undefined, mst: undefined }, 0);          // state + step
    st({}, 500);                                                     // RUNNING + 'search'
    s.fn_noteEvent({                                                 // the scout emits
        senderID: PARTY, receivedAt: T0 + 700,
        entry: { v: 1, src: PARTY, run: RUN, n: 'drop.ready', id: 'e7', t: T0 + 700 },
    });
    st({ wait: { step: 'g', event: 'sweep.done', since: 0 } }, 800); // gate opens
    st({}, 1600);                                                    // gate releases
    st({ pause: 'pilot:loiter' }, 2000);                             // pause
    st({ step: 's2', seq: 2 }, 3000);                                // step advances
    const journal = [
        `${T0} READY - - RUN boot`,                                  // 'state|'
        `${T0 + 500} RUNNING search - RUN active`,                   // 'state|search'
        `${T0 + 500} RUNNING search - ACTIVATE search`,              // 'mission|search'
        `${T0 + 700} RUNNING search 1 EMIT drop.ready`,              // 'event|search'
        `${T0 + 800} RUNNING search 1 GATE_OPEN g waiting sweep.done`,
        `${T0 + 1600} RUNNING search 1 GATE_RELEASE g`,              // 'gate|search'
        `${T0 + 2000} PAUSED search 1 PAUSE pilot:loiter`,           // 'pause|search'
        `${T0 + 3000} RUNNING search 2 STEP_END s1`,                 // not matched (no history kind)
    ];
    return { s, journal };
}

describe('fn_historyMatchesJournal', () => {
    test('the live history order matches the journal order (P4B-10-like)', () => {
        const { s, journal } = fn_scenarioA();
        expect(fn_historyMatchesJournal(s.fn_unit(RUN, PARTY)!.history, journal)).toBeNull();
    });

    test('a reordered journal page is flagged at the offending entry', () => {
        const { s, journal } = fn_scenarioA();
        const j = [...journal];
        [j[3], j[5]] = [j[5], j[3]];   // EMIT trades places with GATE_RELEASE
        const mism = fn_historyMatchesJournal(s.fn_unit(RUN, PARTY)!.history, j);
        expect(mism).not.toBeNull();
        expect(mism!.h_index).toBe(5);   // the gate-open history entry
    });

    test('fn_journalSemantics only keeps kinds the journal records', () => {
        const sem = fn_journalSemantics([
            `${T0} RUNNING m 1 ACTIVATE m`,
            `${T0} RUNNING m 1 STEP_END s1`,
            `${T0} RUNNING m 1 PAUSE p`,
        ]);
        expect(sem.map((x) => x.kind)).toEqual(['mission', 'pause']);
    });
});
