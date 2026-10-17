/**
 * runTimelineExport tests — the static .svg builder mirrors the lane
 * layout (bars, sensor sub-row, marks, labels, edges) and the Mermaid
 * gantt source carries one section per lane with tasks + milestones.
 */

import {
    fn_runTimelineSvg, fn_runTimelineMermaid, fn_tlRowH,
    TL_ROW_H, TL_SUBROW_H, TL_ROW_GAP,
} from '../runTimelineExport';
import { RunTimelineRow } from '../runView';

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
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void;
        toContain(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

const ROWS: RunTimelineRow[] = [
    {
        party_id: 'u1', name: 'uav1', role: 'searcher',
        peer_state: 'alive', engine_state: 'RUNNING',
        bars: [
            { kind: 'mission', label: 'wide_search', t0: 1000, t1: 5000, color: '#ff9800' },
            { kind: 'pause', label: 'pilot:loiter', t0: 2000, t1: 3000, color: '#8a6dbb' },
            { kind: 'mission', label: 'rtb', t0: 6000, t1: null, open: true, color: '#e53935' },
        ],
        sensor_bars: [
            { kind: 'sensor', label: 'sdr sweep', t0: 1500, t1: 4500, color: '#63e6be' },
        ],
        marks: [
            { t: 2200, clock: 'fleet', kind: 'event', text: 'drop.ready' },
            { t: 2500, clock: 'fleet', kind: 'fault', text: 'low battery' },
            { t: 2600, clock: 'fleet', kind: 'step', text: 'w3' },
        ],
    },
    {
        party_id: 'u2', name: 'sdr1', role: 'sdr_mast',
        peer_state: 'lost', engine_state: 'READY',
        bars: [
            { kind: 'mission', label: 'orbit', t0: 1200, t1: 8000, color: '#00bcd4' },
        ],
        sensor_bars: [],
        marks: [],
    },
];

describe('fn_runTimelineSvg', () => {
    test('emits a standalone svg: lanes, bars, marks, gridlines', () => {
        const s = fn_runTimelineSvg(ROWS,
            { t0: 0, t1: 10000, t_end: 10000, axis_t0: 1000 });
        expect(s.startsWith('<svg')).toBe(true);
        expect(s.endsWith('</svg>')).toBe(true);
        expect(s).toContain('xmlns="http://www.w3.org/2000/svg"');
        // lanes + lane chrome
        expect(s).toContain('uav1');
        expect(s).toContain('searcher');
        // bars carry their mission colours + a tooltip label
        expect(s).toContain('fill="#ff9800"');
        expect(s).toContain('>wide_search</title>');
        expect(s).toContain('>rtb (open)</title>');
        expect(s).toContain('fill="#e53935"');
        // the open span's '>' cap
        expect(s).toContain('(open)');
        // sensor sub-row + mark fills
        expect(s).toContain('sensor sdr sweep');
        expect(s).toContain('fill="#4dabf7"');   // event mark
        expect(s).toContain('fill="#ff5252"');   // fault mark
        // the lost peer's lane is outlined
        expect(s).toContain('stroke="#e03131"');
    });

    test('carries the supplied story labels and causal edges', () => {
        const labels = new Map<string, { x0: number; x1: number; text: string }[]>();
        labels.set('u1', [{ x0: 200, x1: 400, text: 'beat one' }]);
        const s = fn_runTimelineSvg(ROWS, {
            t0: 0, t1: 10000, t_end: 10000,
            labels,
            edges: [
                { x1: 300, y1: 50, x2: 500, y2: 90, title: 'gate -> w' },
                { kind: 'marker', x1: 420, y1: 70, title: 'switch' },
            ],
        });
        expect(s).toContain('beat one');
        expect(s).toContain('gate -&gt; w');
        expect(s).toContain('fill="#d6336c"');   // switch diamond
    });

    test('escapes markup in labels', () => {
        const rows: RunTimelineRow[] = [{
            ...ROWS[0], marks: [{ t: 1, clock: 'fleet', kind: 'event', text: 'a<b' }],
        }];
        const s = fn_runTimelineSvg(rows, { t0: 0, t1: 10000, t_end: 10000 });
        expect(s).toContain('a&lt;b');
        expect(s).not.toContain('a<b');
    });
});

describe('fn_runTimelineMermaid', () => {
    test('one gantt section per lane; open->active, pause->crit, marks->milestones', () => {
        const s = fn_runTimelineMermaid(ROWS, { t_end: 10000, title: 'run ab12' });
        expect(s.startsWith('gantt')).toBe(true);
        expect(s).toContain('dateFormat x');
        expect(s).toContain('section uav1 (searcher)');
        expect(s).toContain('section sdr1 (sdr_mast)');
        // closed mission -> done, open -> active at t_end, pause -> crit
        expect(s).toContain('wide_search :done, t1, 1000, 5000');
        expect(s).toContain('rtb :active, t3, 6000, 10000');
        expect(s).toContain('pilot loiter :crit,');
        // event + fault milestones; 'step' marks are not milestones
        expect(s).toContain('event drop.ready :milestone,');
        expect(s).toContain('fault low battery :milestone,');
        expect(s).not.toContain('w3 :milestone');
        // no ':' survives inside names (mermaid would split on it)
        expect(s).not.toContain('pilot:loiter');
    });
});

describe('fn_tlRowH', () => {
    test('nav pitch + sensor sub-row + gap', () => {
        expect(fn_tlRowH(ROWS[0])).toBe(TL_ROW_H + TL_SUBROW_H + TL_ROW_GAP);
        expect(fn_tlRowH(ROWS[1])).toBe(TL_ROW_H + TL_ROW_GAP);
    });
});
