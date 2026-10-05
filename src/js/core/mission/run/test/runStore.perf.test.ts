/**
 * TASK-P6-06 — run-store ingest performance check.
 *
 * The spec budget: the live-view state work stays under 150 ms of main-
 * thread time per wall-clock second on a mid-range laptop with a
 * 10-unit / 50-target run. This test drives a dense simulated second —
 * 10 units × roster + status beats + 1090 events + a full 50-target
 * refresh — and measures the ingest cost. It is a floor measurement:
 * React's per-update render work rides on top and is covered by the
 * coalescing + snapshot budget the singleton enforces.
 *
 * The number is printed so a real-machine run can be compared; the
 * assertion uses a wide margin (300 ms) because CI hardware varies.
 */
import { CRunStore } from '../runStore';
import { fn_runBanner, fn_cardRows, fn_timelineRows } from '../runView';
import type { SupervisorStatusPayload } from '../../../protocol/messages';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => { toBeLessThan(expected: number): void };
/* eslint-enable no-unused-vars */

const RUN = 'run-perf';
const UNITS = 10;
const TARGETS = 50;

function fn_status(p_seq: number): SupervisorStatusPayload {
    return {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: 'scout', run: RUN,
        mis: 'search', mst: 'ACTIVE', step: 'w' + (p_seq % 4), seq: p_seq,
        sensors: [{ m: 'sweep', step: 'leg', st: 'RUNNING', left_s: 60 }],
    };
}

describe('run-store ingest perf (10 units / 50 targets)', () => {
    test('one dense simulated second stays under budget', () => {
        const s = new CRunStore();
        const t0 = 5_000_000;
        // warm-up pass so JIT/alloc noise doesn't dominate the measure
        for (let i = 0; i < UNITS; ++i) {
            s.fn_noteStatus('uav_' + i, fn_status(1), 0, t0);
        }

        const start = Date.now();
        // ~5 beats per unit = a status note every 200 ms per unit,
        // plus a roster beat and a 1090 event each.
        for (let beat = 0; beat < 5; ++beat) {
            for (let i = 0; i < UNITS; ++i) {
                const t = t0 + beat * 200 + 1;
                s.fn_noteStatus('uav_' + i, fn_status(beat + 2), t, t);
                s.fn_noteRoster({
                    senderID: 'uav_' + i, receivedAt: t,
                    entry: {
                        v: 1, op: 'sar', oh: '0123456789abcdef', run: RUN, src: 'uav_' + i,
                        role: 'scout', st: 'RUNNING', bat: 80 - beat,
                        pos: [30 + i * 0.001 + beat * 0.0001, 31, 50],
                        tq: 2, t,
                    },
                }, t);
                s.fn_noteEvent({
                    senderID: 'uav_' + i, receivedAt: t,
                    entry: { v: 1, src: 'uav_' + i, run: RUN, n: 'beat', id: 'b' + beat + '_' + i, t },
                });
            }
        }
        s.fn_noteTargets(RUN, Array.from({ length: TARGETS }, (_, i) => ({
            tid: 't' + i, cls: 'fire', st: 'confirmed',
            pos: [30 + i * 0.001, 31], unc_m: 15, conf: 0.9,
        }) as any), 1);
        const c_ingest_ms = Date.now() - start;

        const run = s.fn_run(RUN)!;
        const t1 = Date.now();
        // the view projections once per second (the React tick)
        for (let i = 0; i < 20; ++i) {
            fn_runBanner(run, t0 + 5000);
            fn_cardRows(run, t0 + 5000);
            fn_timelineRows(run, t0 + 5000, t0, t0 + 60_000, t0 + 5000);
        }
        const c_view_ms = (Date.now() - t1) / 20;

        // eslint-disable-next-line no-console
        console.log(`[perf] ingest 1s×10units = ${c_ingest_ms} ms; view projections = ${c_view_ms.toFixed(1)} ms/frame`);
        expect(c_ingest_ms + c_view_ms).toBeLessThan(300);
    });
});
