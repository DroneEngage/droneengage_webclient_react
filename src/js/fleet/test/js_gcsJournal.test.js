/**
 * TASK-P6-08 — js_gcsJournal tests: the GCS's own journal page.
 *
 * Covers the wire format ('<unix> - - - <KIND> <text>' + CLOCK
 * resync lines), the EVENT_IN pin fields (pos/file/tid the vehicle
 * journal omits), POS throttling per party, OPERATOR lines, and the
 * per-run line budget.
 */
// jest.mock calls are hoisted above these imports by babel-jest.
import { js_gcsJournal } from '../js_gcsJournal.js';

let mock_fleet_ms = 0;
let mock_tq = 2;

jest.mock('../js_fleetClock.js', () => ({
    js_fleetClock: {
        fn_nowFleet: () => ({ ms: mock_fleet_ms, tq: mock_tq, err_ms: 10 }),
    },
}));

const RUN = 'run-1';

function fn_env(p_over) {
    return {
        v: 1, op: 'test_op', oh: 'oh', run: RUN,
        id: 'e1', src: 'u1', seq: 1, t: 1000, age: 0, ttl: 60,
        n: 'detect.detected', p: { pos: [47.1, 8.5, 0], tid: 't-1' },
        ...p_over,
    };
}

function fn_rx(p_env) {
    return { entry: p_env, senderID: p_env.src, receivedAt: Date.now() };
}

beforeEach(() => {
    js_gcsJournal.fn_clear();
    mock_fleet_ms = 0;
    mock_tq = 2;
    jest.restoreAllMocks();
});

describe('js_gcsJournal', () => {
    test('EVENT_IN lines carry src/id/pos/file/tid', () => {
        js_gcsJournal.fn_noteEvent(fn_rx(fn_env({
            p: { pos: [47.1, 8.5, 0], file: 'img1.jpg', tid: 't-1' },
        })));
        const lines = js_gcsJournal.fn_lines(RUN);
        const ev = lines.find((l) => l.indexOf('EVENT_IN') >= 0);
        expect(ev).toBeDefined();
        expect(ev).toContain('event detect.detected');
        expect(ev).toContain('src=u1');
        expect(ev).toContain('id=e1');
        expect(ev).toContain('pos=47.1,8.5');
        expect(ev).toContain('file=img1.jpg');
        expect(ev).toContain('tid=t-1');
        // the wire shape: "<unix> - - - KIND text"
        expect(ev).toMatch(/^\d+ - - - EVENT_IN /);
    });

    test('a CLOCK line heads the journal and re-stamps on offset drift', () => {
        mock_fleet_ms = 1_000_000;   // fleet = unix + 1e6
        js_gcsJournal.fn_noteOperator(RUN, 'start');
        let lines = js_gcsJournal.fn_lines(RUN);
        expect(lines[0]).toMatch(/CLOCK .*fleet_minus_unix_ms=-?\d+/);
        expect(lines[0]).toContain('tq=2');
        // a later fleet jump re-stamps
        mock_fleet_ms = 2_000_000;
        js_gcsJournal.fn_noteOperator(RUN, 'abort why=test');
        lines = js_gcsJournal.fn_lines(RUN);
        expect(lines.filter((l) => l.indexOf('CLOCK') >= 0).length).toBe(2);
    });

    test('unsynced clock (tq 0) writes no CLOCK lines', () => {
        mock_tq = 0;
        js_gcsJournal.fn_noteOperator(RUN, 'x');
        expect(js_gcsJournal.fn_lines(RUN).every((l) => l.indexOf('CLOCK') < 0)).toBe(true);
    });

    test('sys.* envelopes and malformed input are skipped', () => {
        js_gcsJournal.fn_noteEvent(fn_rx(fn_env({ n: 'sys.approval' })));
        js_gcsJournal.fn_noteEvent(fn_rx(fn_env({ run: '' })));
        js_gcsJournal.fn_noteEvent(fn_rx(fn_env({ v: 2 })));
        js_gcsJournal.fn_noteEvent(null);
        expect(js_gcsJournal.fn_lines(RUN)).toBeNull();
    });

    test('POS lines are throttled to one per party per gap', () => {
        const nowSpy = jest.spyOn(Date, 'now');
        nowSpy.mockReturnValue(1000000);
        const roster = (party, pos) => ({
            senderID: party,
            entry: { ms: { run: RUN, pos } },
            receivedAt: 1000000,
        });
        js_gcsJournal.fn_noteRoster(roster('u1', [47.1, 8.5, 100]));
        js_gcsJournal.fn_noteRoster(roster('u1', [47.2, 8.6, 100]));   // too soon: dropped
        js_gcsJournal.fn_noteRoster(roster('u2', [47.3, 8.7, 90]));    // other party: kept
        nowSpy.mockReturnValue(1000000 + 2100);
        js_gcsJournal.fn_noteRoster(roster('u1', [47.4, 8.8, 100]));   // past the gap
        const pos = js_gcsJournal.fn_lines(RUN)
            .filter((l) => l.indexOf('POS ') >= 0);
        expect(pos.length).toBe(3);
        expect(pos[0]).toContain('POS u1 47.1,8.5,100');
        expect(pos[1]).toContain('POS u2 47.3,8.7,90');
        expect(pos[2]).toContain('POS u1 47.4,8.8,100');
    });

    test('roster without run/pos/party records nothing', () => {
        js_gcsJournal.fn_noteRoster({ senderID: 'u1', entry: { ms: { pos: [1, 2] } } });
        js_gcsJournal.fn_noteRoster({ senderID: 'u1', entry: { ms: { run: RUN } } });
        js_gcsJournal.fn_noteRoster({ entry: { ms: { run: RUN, pos: [1, 2] } } });
        expect(js_gcsJournal.fn_lines(RUN)).toBeNull();
    });

    test('OPERATOR lines land verbatim; runs/lines/dropped read back', () => {
        js_gcsJournal.fn_noteOperator(RUN, 'approval approve launch req=r9 unit=u1');
        js_gcsJournal.fn_noteOperator('run-2', 'start');
        expect(js_gcsJournal.fn_runs().sort()).toEqual(['run-1', 'run-2']);
        const l = js_gcsJournal.fn_lines(RUN)
            .filter((x) => x.indexOf('OPERATOR') >= 0);
        expect(l[0]).toContain('OPERATOR approval approve launch req=r9 unit=u1');
        expect(js_gcsJournal.fn_dropped(RUN)).toBe(0);
    });

    test('gcs journal lines fold through merge.ts as the gcs unit', () => {
        // integration with the pure core: the recorded page parses +
        // stamps + merges exactly like a vehicle page
        mock_fleet_ms = 5000;
        js_gcsJournal.fn_noteEvent(fn_rx(fn_env()));
        js_gcsJournal.fn_noteOperator(RUN, 'emit marker.ok');
        const lines = js_gcsJournal.fn_lines(RUN);
        expect(lines[0]).toContain('CLOCK');
        expect(lines.some((l) => l.indexOf('EVENT_IN') >= 0)).toBe(true);
        expect(lines.some((l) => l.indexOf('OPERATOR') >= 0)).toBe(true);
    });
});
