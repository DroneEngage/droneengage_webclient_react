/**
 * TASK-P6-08 — report.ts tests: the debrief HTML carries the run
 * header, the per-unit summary, anomalies, pins, targets and the
 * per-unit history — escaped and stamped in elapsed + absolute time.
 */
import { fn_mergeReplay } from '../merge';
import { fn_buildReport } from '../report';
import { fn_opGraph } from '../../graph/opGraph';
import { fn_collabGraph } from '../../graph/collab';
import type { Operation } from '../../types';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toContain(expected: unknown): void;
    toMatch(expected: RegExp): void;
    not: { toContain(expected: unknown): void };
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');

const U1 = [
    '1000000 READY - - RUN boot',
    '1000100 RUNNING scan - CLOCK tq=2 err_ms=20 fleet_minus_unix_ms=500',
    '1000200 RUNNING scan 1 PHASE CLIMB',
    '1000300 RUNNING scan 2 FAULT nav rejected <bad> step',
    '1000400 RUNNING scan 3 EMIT camera.captured pos=25.1,55.2 file=img1.jpg',
    '1000500 COMPLETED - - OP_END done',
];

const GCS = [
    '2000000 - - - CLOCK tq=2 err_ms=10 fleet_minus_unix_ms=-998000',
    '2000200 - - - OPERATOR approve uav1 activate',
    '2000300 - - - EVENT_IN detection pos=25.15,55.25 tid=t7',
];

function fn_model() {
    return fn_mergeReplay([
        { unit: 'uav1', lines: U1, name: 'Alpha', role: 'scout' },
        { unit: 'gcs', lines: GCS, name: 'GCS', role: 'gcs' },
    ], 'run9', 'sar-op');
}

describe('debrief report', () => {
    test('header carries op, run and the fleet-time window', () => {
        const html = fn_buildReport(fn_model(), { generated_ms: 3000000 });
        expect(html).toContain('Operation debrief — sar-op');
        expect(html).toContain('run9');
        expect(html).toContain(new Date(3000000).toISOString());
        // extent is fleet-stamped: unix 1000000 + offset 500
        expect(html).toContain(new Date(1000500).toISOString());
    });

    test('unit summary lists role, clock quality, faults and span', () => {
        const html = fn_buildReport(fn_model());
        expect(html).toContain('Alpha');
        expect(html).toContain('scout');
        expect(html).toContain('tq 2');
        expect(html).toContain('<td>1</td>');   // one FAULT in uav1's journal
        // the gcs journal is fleet-stamped (offset present)
        expect(html).not.toContain('UNSYNCED');
    });

    test('anomalies and pins and operator actions render escaped', () => {
        const html = fn_buildReport(fn_model());
        expect(html).toContain('FAULT');
        expect(html).toContain('nav rejected &lt;bad&gt; step');
        expect(html).not.toContain('<bad>');
        expect(html).toContain('img1.jpg');
        expect(html).toContain('camera.captured');
        expect(html).toContain('approve uav1 activate');
        expect(html).toContain('t7');
    });

    test('phases and per-unit history render', () => {
        const html = fn_buildReport(fn_model());
        expect(html).toContain('CLIMB');
        expect(html).toMatch(/<h3>Alpha <small>\(uav1\)<\/small><\/h3>/);
        // OP_END closes the run — the ended flag lands in the summary
        expect(html).toContain('<td>yes</td>');
    });

    test('an empty-ish model still produces a document', () => {
        const html = fn_buildReport(fn_mergeReplay([], 'r', ''));
        expect(html).toContain('Operation debrief');
        expect(html).toContain('<td>—</td>');
        expect(html).toContain('<p>none</p>');
    });

    test('the Story section carries beats and a fenced mermaid block', () => {
        const html = fn_buildReport(fn_model());
        expect(html).toContain('<h2>Story</h2>');
        expect(html).toContain('## Story');
        expect(html).toContain('```mermaid');
        expect(html).toContain('flowchart LR');
        expect(html).toContain('classDef observed');
        expect(html).toContain('classDef placeholder');
        expect(html).toContain('classDef faulted');
        // uav1's scan activation and the GCS operator line become beats
        expect(html).toContain('uav1 mission scan#1');
        expect(html).toContain('gcs operator');
    });

    test('CS-06: the Collaboration section carries the svg snapshot and the planned/actual/delta table', () => {
        const op = JSON.parse(FS.readFileSync(PATH.join(
            __dirname, '..', '..', 'test', '__golden__',
            'op_sar_forest.op.json'), 'utf8')) as Operation;
        const collab = fn_collabGraph(fn_opGraph(op));
        const times: Record<string, number | null> = {};
        const plan: Record<string, number | null> = {};
        collab.messages.forEach((m, i) => {
            plan[m.id] = (i + 1) * 5000;
            times[m.id] = 1000000 + (i + 1) * 6000;   // 1 s late each
        });
        const html = fn_buildReport(fn_model(), {
            collab,
            collab_times: times,
            collab_plan: plan,
            collab_t0_ms: 1000000,
            collab_svg: '<svg viewBox="0 0 10 10"><style>.x{}</style></svg>',
        });
        expect(html).toContain('<h2>Collaboration</h2>');
        expect(html).toContain('<svg viewBox="0 0 10 10">');
        expect(html).toContain('<th>planned</th>');
        expect(html).toContain('<th>actual</th>');
        // every observed message is exactly one second late
        expect(html).toContain('+1 s');
        // the numbered Dewey + the route land in the table
        expect(html).toContain('&rarr;');
        // no collab opts -> no section at all
        expect(fn_buildReport(fn_model()))
            .not.toContain('<h2>Collaboration</h2>');
    });

    test('the Story mermaid is deterministic for the fixture', () => {
        // the <pre> block is HTML-escaped — decode before checking
        const unesc = (s: string): string => s
            .replace(/&quot;/g, '"').replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        const mermaid = (html: string): string =>
            unesc((/```mermaid\n([\s\S]*?)\n```/.exec(html) as RegExpExecArray)[1]);
        const a = fn_buildReport(fn_model(), { generated_ms: 3000000 });
        const b = fn_buildReport(fn_model(), { generated_ms: 3000000 });
        expect(mermaid(a)).toBe(mermaid(b));
        // every emitted line is a recognizable flowchart construct
        for (const l of mermaid(a).split('\n')) {
            const ok = l === '' ||
                l === 'flowchart LR' ||
                /^ {4}classDef /.test(l) ||
                /^ {4}[A-Za-z_][A-Za-z0-9_]*\[".*"\]$/.test(l) ||
                /^ {4}[A-Za-z_][A-Za-z0-9_]* -->(?:\|[^|]*\|)? [A-Za-z_][A-Za-z0-9_]*$/.test(l) ||
                /^ {4}class [A-Za-z0-9_,]+ (?:observed|placeholder|faulted)$/.test(l);
            if (!ok) throw new Error(`not a flowchart line: ${l}`);
        }
    });
});
