/**
 * TASK-SG-11 — report completeness tests.
 *
 * The debrief's Story section states how complete the run graph is:
 * 'N of M placeholders resolved' diffed against the live snapshot
 * (run_graph/live_graph options — merged > live > journal rebuild),
 * and the remaining grey nodes listed with which unit's journal is
 * missing.
 */

import { fn_mergeReplay, type ReplayJournalSource } from '../merge';
import { fn_buildReport } from '../report';
import {
    fn_runGraphReplay, RUNGRAPH_SCHEMA, type RunGraph,
} from '../../graph/runGraph';
import { OPGRAPH_SCHEMA, type OpGraph } from '../../graph/opGraph';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => any;
/* eslint-enable no-unused-vars */

const T0 = 1_791_000_000_000;
const RUN = 'run-sg11';
const TRACK_GREY = `?emit/ev.hi/${T0 + 1000}`;

const OPG: OpGraph = {
    schema: OPGRAPH_SCHEMA, gen: 1, op: 'sar', op_hash: 'sha256:test',
    nodes: [
        { id: '@op', kind: 'op' },
        { id: 'scout', kind: 'role', role: 'scout' },
        { id: 'searcher', kind: 'role', role: 'searcher' },
        { id: 'fixer', kind: 'role', role: 'fixer' },
        {
            id: 'scout/drop', kind: 'mission', role: 'scout',
            mission: 'drop', trigger: { type: 'manual' },
        },
        {
            id: 'scout/drop/e1', kind: 'emit', role: 'scout',
            mission: 'drop', step: 'e1', event: 'drop.ready', seq: [1, 1],
        },
        {
            id: 'fixer/fix/e5', kind: 'emit', role: 'fixer',
            mission: 'fix', step: 'e5', event: 'ev.hi', seq: [1, 1],
        },
        {
            id: 'searcher/serve', kind: 'mission', role: 'searcher',
            mission: 'serve', trigger: { type: 'manual' },
        },
        {
            id: 'searcher/track', kind: 'mission', role: 'searcher',
            mission: 'track', trigger: { type: 'event', event: 'ev.hi' },
        },
        {
            id: 'searcher/serve/g1', kind: 'gate', role: 'searcher',
            mission: 'serve', step: 'g1',
            waits: [{
                kind: 'gate', path: 'missions.searcher.serve.steps[0].gate.event',
                label: 'searcher.serve@g1', event: 'drop.ready',
                role: 'searcher', mission: 'serve', step: 'g1', step_index: 0,
                gate_key: 'event',
            }],
        },
    ],
    edges: [
        {
            kind: 'trigger', from: 'scout/drop/e1', to: 'searcher/serve/g1',
            event: 'drop.ready',
        },
        {
            kind: 'trigger', from: 'fixer/fix/e5', to: 'searcher/track',
            event: 'ev.hi',
        },
    ],
    events: {}, cycles: [],
};

const ROSTER = [
    { unit: 's1', role: 'scout' },
    { unit: 's2', role: 'fixer' },
    { unit: 's3', role: 'searcher' },
];

const J_S3: ReplayJournalSource = {
    unit: 's3', name: 'Searcher 3', role: 'searcher',
    lines: [
        `${T0} READY - - RUN boot`,
        `${T0 + 400} RUNNING serve 1 ACTIVATE activating mission serve`,
        `${T0 + 600} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
        `${T0 + 800} RUNNING serve 3 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
        `${T0 + 1000} RUNNING track 1 ACTIVATE activating mission track`,
        `${T0 + 3000} COMPLETED - - RUN done`,
    ],
};

const J_S1: ReplayJournalSource = {
    unit: 's1', name: 'Scout 1', role: 'scout',
    lines: [
        `${T0} READY - - RUN boot`,
        `${T0 + 500} RUNNING drop 1 ACTIVATE activating mission drop`,
        `${T0 + 700} RUNNING drop 1 EMIT emit drop.ready id=e9`,
        `${T0 + 3000} COMPLETED - - RUN done`,
    ],
};

/** what the live feed saw with s1's link cut: its emit is grey. */
function fn_liveLike(): RunGraph {
    const partial = fn_runGraphReplay(
        fn_mergeReplay([J_S3], RUN, 'sar'), OPG);
    const nodes: RunGraph['nodes'] = {};
    for (const [id, n] of Object.entries(partial.nodes)) {
        nodes[id] = { ...n };
    }
    return {
        schema: RUNGRAPH_SCHEMA, gen: 1, run: RUN,
        t0: partial.t0, t1: partial.t1, nodes,
        edges: [], divergence: [],
    };
}

describe('debrief completeness', () => {
    test('the Story section counts resolved vs the live snapshot and ' +
        'names the missing journal', () => {
        const model = fn_mergeReplay([J_S3, J_S1], RUN, 'sar');
        const html = fn_buildReport(model, {
            generated_ms: T0 + 5000,
            op_graph: OPG,
            run_graph: fn_runGraphReplay(model, OPG),
            live_graph: fn_liveLike(),
            roster: ROSTER,
            missing: ['s2'],
        });
        expect(html).toContain('Completeness: 1 of 2 placeholders resolved');
        // the remaining grey is the fixer's ev.hi — s2's journal is missing
        expect(html).toContain(TRACK_GREY);
        expect(html).toContain('awaiting journal of s2');
        // env/e9 is resolved — not listed among the gaps
        expect(html).not.toContain('- env/e9');
    });

    test('a preferred snapshot is the Story graph when supplied ' +
        '(merged > live > rebuild)', () => {
        const model = fn_mergeReplay([J_S3, J_S1], RUN, 'sar');
        // a live snapshot that never saw s1's emit renders its greys
        const html = fn_buildReport(model, {
            op_graph: OPG,
            run_graph: fn_liveLike(),
            roster: ROSTER,
        });
        expect(html).toContain('Completeness: 0 of 2 placeholders resolved');
        expect(html).toContain('env/e9');
    });

    test('the rebuilt fallback counts the open greys without a ' +
        'baseline', () => {
        const model = fn_mergeReplay([J_S3], RUN, 'sar');
        const html = fn_buildReport(model, {
            op_graph: OPG, roster: ROSTER, missing: ['s1', 's2'],
        });
        expect(html).toContain('Completeness: 0 of 2 placeholders resolved');
        expect(html).toContain('awaiting journal of s1');
    });

    test('a fully-observed graph reads "no placeholders"', () => {
        const model = fn_mergeReplay([
            J_S1,
            {
                unit: 's3', role: 'searcher',
                lines: [
                    `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                    `${T0 + 600} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
                    `${T0 + 800} RUNNING serve 3 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
                ],
            },
        ], RUN, 'sar');
        const html = fn_buildReport(model, { op_graph: OPG });
        expect(html).toContain('Completeness: fully observed — no placeholders');
    });

    test('with no static graph an unattributable grey says so', () => {
        const model = fn_mergeReplay([J_S3], RUN, 'sar');
        const html = fn_buildReport(model, { missing: ['s1'] });
        expect(html).toContain('unattributable');
    });
});
