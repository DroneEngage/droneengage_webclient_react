/**
 * TASK-SG-08 — overlay tests.
 *
 * Covers the acceptance machinery: the overlay is pure (an OpGraph +
 * a RunGraph in, a deterministic paint model out); per-static-node
 * instance counts per state ('2 active, 2 done, 1 faulted'), reached/
 * current flags, fired trigger edges with the firing count, taken
 * branch/preempt/contingency exits, the divergence list, and the
 * cursor view — scrubbing backwards must un-paint nodes and edges
 * (fn_runOverlay applies fn_runGraphAt internally).
 */

import { fn_mergeReplay, type ReplayJournalSource } from '../../replay/merge';
import { fn_runGraphReplay, fn_runGraphAt } from '../runGraph';
import { OPGRAPH_SCHEMA, type OpGraph } from '../opGraph';
import {
    fn_runOverlay, fn_overlayEdgeKey, type OverlayCounts,
} from '../overlay';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => any;
/* eslint-enable no-unused-vars */

const T0 = 1_791_000_000_000;
const RUN = 'run-sg08';

/* ------------------------------------------------------------------ *
 *  A small static graph: a scout emit releasing searcher gates, a      *
 *  branch with then/else exits, a preempt pair and a contingency.      *
 * ------------------------------------------------------------------ */

const OPG: OpGraph = {
    schema: OPGRAPH_SCHEMA, gen: 1, op: 'sar', op_hash: 'sha256:ov',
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
            mission: 'drop', step: 'e1', event: 'drop.ready',
        },
        {
            id: 'fixer/fix', kind: 'mission', role: 'fixer',
            mission: 'fix', trigger: { type: 'manual' },
        },
        {
            id: 'fixer/fix/e5', kind: 'emit', role: 'fixer',
            mission: 'fix', step: 'e5', event: 'ev.hi',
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
            id: 'searcher/scan', kind: 'mission', role: 'searcher',
            mission: 'scan', trigger: { type: 'manual' },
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
        {
            id: 'searcher/scan/b1', kind: 'branch', role: 'searcher',
            mission: 'scan', step: 'b1', if_event: 'ev.x', then: 'serve',
            else: 'track',
            waits: [{
                kind: 'branch', path: 'missions.searcher.scan.steps[1].branch.if_event',
                label: 'searcher.scan@b1', event: 'ev.x',
                role: 'searcher', mission: 'scan', step: 'b1', step_index: 1,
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
        {
            kind: 'branch', from: 'searcher/scan/b1', to: 'searcher/serve',
            via: 'then',
        },
        {
            kind: 'branch', from: 'searcher/scan/b1', to: 'searcher/track',
            via: 'else',
        },
        { kind: 'preempt', from: 'searcher/track', to: 'searcher/serve' },
        {
            kind: 'contingency', from: 'searcher/serve/g1',
            to: 'searcher/serve', via: 'rtl',
        },
    ],
    events: {}, cycles: [],
};

const K_DROP_G1 = fn_overlayEdgeKey('scout/drop/e1', 'searcher/serve/g1', 'drop.ready');

/* ------------------------------------------------------------------ *
 *  The fleet run: five searchers on 'serve' (two release g1, one       *
 *  finishes quietly, one faults, one times the gate out), one scout    *
 *  emitting drop.ready once.                                           *
 * ------------------------------------------------------------------ */

function fn_srcs(): ReplayJournalSource[] {
    return [
        {
            unit: 's1', name: 'Scout 1', role: 'scout',
            lines: [
                `${T0} RUNNING drop 1 ACTIVATE activating mission drop`,
                `${T0 + 700} RUNNING drop 1 EMIT emit drop.ready id=e9`,
                `${T0 + 3000} COMPLETED - - RUN done`,
            ],
        },
        {
            unit: 's3', name: 'Searcher 3', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 100} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
                `${T0 + 800} RUNNING serve 3 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
            ],
        },
        {
            unit: 's7', name: 'Searcher 7', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 100} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
                `${T0 + 800} RUNNING serve 3 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
            ],
        },
        {
            unit: 's4', name: 'Searcher 4', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 3000} COMPLETED - - RUN done`,
            ],
        },
        {
            unit: 's5', name: 'Searcher 5', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 2000} FAULT - - FAULT gps loss`,
            ],
        },
        {
            unit: 's6', name: 'Searcher 6', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 100} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
                `${T0 + 900} RUNNING serve 3 GATE_TIMEOUT gate g1 timed out`,
                `${T0 + 3000} COMPLETED - - RUN done`,
            ],
        },
    ];
}

const COUNTS_ZERO: OverlayCounts = {
    active: 0, done: 0, faulted: 0, preempted: 0, timeout: 0,
};

/* --------------------------------------------------- per-node paint */

describe('runOverlay — per-node counts', () => {
    test('every static node is listed; instances group by tmpl with ' +
        'per-state counts and reached/current flags', () => {
        const run = fn_runGraphReplay(fn_mergeReplay(fn_srcs(), RUN, 'sar'), OPG);
        const ov = fn_runOverlay(OPG, run);
        // every static node gets an entry, including ones never reached
        expect(Object.keys(ov.nodes).sort())
            .toEqual(OPG.nodes.map((n) => n.id).sort());
        expect(ov.nodes['searcher/serve'].counts).toEqual({
            ...COUNTS_ZERO, active: 2, done: 2, faulted: 1,
        });
        expect(ov.nodes['searcher/serve'].reached).toBe(true);
        expect(ov.nodes['searcher/serve'].current).toBe(true);   // s3 + s7
        expect(ov.nodes['searcher/serve'].instances).toEqual([
            's3/serve#1', 's4/serve#1', 's5/serve#1', 's6/serve#1',
            's7/serve#1',
        ]);
        expect(ov.nodes['searcher/serve/g1'].counts).toEqual({
            ...COUNTS_ZERO, done: 2, timeout: 1,
        });
        expect(ov.nodes['scout/drop'].counts.done).toBe(1);
        expect(ov.nodes['scout/drop/e1'].counts.done).toBe(1);
        // never reached -> dim
        expect(ov.nodes['searcher/track'].reached).toBe(false);
        expect(ov.nodes['searcher/track'].current).toBe(false);
        expect(ov.nodes['searcher/track'].counts).toEqual(COUNTS_ZERO);
        expect(ov.nodes['searcher/track'].instances).toEqual([]);
    });

    test('a node with no live instance left is reached but not current', () => {
        const run = fn_runGraphReplay(fn_mergeReplay(fn_srcs(), RUN, 'sar'), OPG);
        const ov = fn_runOverlay(OPG, run);
        expect(ov.nodes['scout/drop'].reached).toBe(true);
        expect(ov.nodes['scout/drop'].current).toBe(false);
    });
});

/* ------------------------------------------------------ fired edges */

describe('runOverlay — fired trigger edges', () => {
    test('a static trigger edge the run proved carries the firing ' +
        'count; unfired edges stay absent', () => {
        const run = fn_runGraphReplay(fn_mergeReplay(fn_srcs(), RUN, 'sar'), OPG);
        const ov = fn_runOverlay(OPG, run);
        // one envelope released two searcher gates -> two firings
        expect(ov.fired[K_DROP_G1]).toBe(2);
        // ev.hi never emitted -> the trigger edge to 'track' never fired
        expect(ov.fired[fn_overlayEdgeKey('fixer/fix/e5', 'searcher/track', 'ev.hi')])
            .toBeUndefined();
        // fired_in — the consumer side of the same count, per event
        expect(ov.nodes['searcher/serve/g1'].fired_in).toEqual({ 'drop.ready': 2 });
        expect(ov.nodes['searcher/track'].fired_in).toEqual({});
    });

    test('a release bound to a grey emitter does not count as a fired ' +
        'static edge (the producer tmpl is unproven)', () => {
        const srcs = fn_srcs();
        // s1's EMIT line never reaches the collection
        srcs[0].lines = srcs[0].lines.filter((l) => l.indexOf('EMIT') < 0);
        const run = fn_runGraphReplay(fn_mergeReplay(srcs, RUN, 'sar'), OPG);
        const ov = fn_runOverlay(OPG, run);
        // env/e9 stays grey (tmpl null) -> no static-edge credit,
        // but the consumer still saw the releases land
        expect(ov.fired[K_DROP_G1]).toBeUndefined();
        expect(ov.nodes['searcher/serve/g1'].fired_in['drop.ready']).toBe(2);
        expect(ov.nodes['scout/drop/e1'].reached).toBe(false);
    });
});

/* -------------------------------------------- taken exits (darken) -- */

describe('runOverlay — taken exits', () => {
    test('a branch exit the run took counts; the untaken exit stays ' +
        'absent (darkened)', () => {
        const run = fn_runGraphReplay(fn_mergeReplay([{
            unit: 's3', role: 'searcher',
            lines: [
                `${T0} RUNNING scan 1 ACTIVATE activating mission scan`,
                `${T0 + 100} RUNNING scan 5 BRANCH branch b1 -> serve (ev.x)`,
                `${T0 + 200} RUNNING serve 1 ACTIVATE activating mission serve`,
            ],
        }], RUN, 'sar'), OPG);
        const ov = fn_runOverlay(OPG, run);
        expect(ov.nodes['searcher/scan/b1'].reached).toBe(true);
        expect(ov.taken[fn_overlayEdgeKey('searcher/scan/b1', 'searcher/serve', 'then')])
            .toBe(1);
        expect(ov.taken[fn_overlayEdgeKey('searcher/scan/b1', 'searcher/track', 'else')])
            .toBeUndefined();
    });

    test('a preemption paints the static preempt edge', () => {
        const run = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's2', role: 'fixer',
                lines: [
                    `${T0 + 400} RUNNING fix 1 EMIT emit ev.hi id=eh7`,
                ],
            },
            {
                unit: 's3', role: 'searcher',
                lines: [
                    `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                    `${T0 + 500} RUNNING serve 6 PREEMPT preempted serve resume_seq=0 by track (ev.hi id=eh7 src=s2)`,
                    `${T0 + 600} RUNNING track 1 ACTIVATE activating mission track`,
                ],
            },
        ], RUN, 'sar'), OPG);
        const ov = fn_runOverlay(OPG, run);
        expect(ov.taken[fn_overlayEdgeKey('searcher/track', 'searcher/serve', '')])
            .toBe(1);
        expect(ov.nodes['searcher/serve'].counts.preempted).toBe(1);
        expect(ov.nodes['searcher/track'].reached).toBe(true);
        // the preemption also fired the static trigger edge
        expect(ov.fired[fn_overlayEdgeKey('fixer/fix/e5', 'searcher/track', 'ev.hi')])
            .toBe(1);
    });

    test('a gate timeout counts on the contingency edge', () => {
        const run = fn_runGraphReplay(fn_mergeReplay(fn_srcs(), RUN, 'sar'), OPG);
        const ov = fn_runOverlay(OPG, run);
        expect(ov.taken[fn_overlayEdgeKey('searcher/serve/g1', 'searcher/serve', 'rtl')])
            .toBe(1);
    });
});

/* ------------------------------------------------------ divergence -- */

describe('runOverlay — divergence', () => {
    test('runtime nodes with no static match list in the side-strip ' +
        'shape, in run.divergence order', () => {
        const run = fn_runGraphReplay(fn_mergeReplay([{
            unit: 's3', role: 'searcher',
            lines: [
                `${T0} RUNNING ghost 1 ACTIVATE activating mission ghost`,
                `${T0 + 100} RUNNING ghost 2 GATE_OPEN gz waiting x`,
                `${T0 + 200} RUNNING ghost 3 GATE_RELEASE gate gz released by x`,
            ],
        }], RUN, 'sar'), OPG);
        const ov = fn_runOverlay(OPG, run);
        expect(ov.divergence.map((d) => d.id))
            .toEqual(['s3/ghost#1', 's3/ghost#1/gz']);
        expect(ov.divergence[0].kind).toBe('mission');
        expect(ov.divergence[0].unit).toBe('s3');
        expect(ov.divergence[0].state).toBe('active');
        expect(ov.divergence[1].kind).toBe('step');
        // a fully-matched run has an empty strip
        const clean = fn_runOverlay(OPG,
            fn_runGraphReplay(fn_mergeReplay(fn_srcs(), RUN, 'sar'), OPG));
        expect(clean.divergence).toEqual([]);
    });
});

/* ------------------------------------------------------ the cursor -- */

describe('runOverlay — cursor view', () => {
    test('scrubbing backwards un-paints nodes, edges and taken exits', () => {
        const run = fn_runGraphReplay(fn_mergeReplay(fn_srcs(), RUN, 'sar'), OPG);
        const K_CONT = fn_overlayEdgeKey('searcher/serve/g1', 'searcher/serve', 'rtl');

        // inside the hold: gates open on three units, releases not yet
        const early = fn_runOverlay(OPG, run, T0 + 750);
        expect(early.nodes['searcher/serve/g1'].counts.active).toBe(3);
        expect(early.nodes['searcher/serve/g1'].current).toBe(true);
        expect(early.nodes['scout/drop/e1'].reached).toBe(true);
        expect(early.fired[K_DROP_G1]).toBeUndefined();
        expect(early.taken[K_CONT]).toBeUndefined();

        // after the two releases, before s6's timeout
        const mid = fn_runOverlay(OPG, run, T0 + 800);
        expect(mid.nodes['searcher/serve/g1'].counts.done).toBe(2);
        expect(mid.nodes['searcher/serve/g1'].counts.active).toBe(1);
        expect(mid.fired[K_DROP_G1]).toBe(2);
        expect(mid.taken[K_CONT]).toBeUndefined();

        // past the timeout: the contingency paints too
        const late = fn_runOverlay(OPG, run, T0 + 950);
        expect(late.nodes['searcher/serve/g1'].counts.timeout).toBe(1);
        expect(late.taken[K_CONT]).toBe(1);

        // rewind before the emit: the emit node un-paints, the gate
        // instances are back to 'active', the fired edges are gone
        const back = fn_runOverlay(OPG, run, T0 + 650);
        expect(back.nodes['scout/drop/e1'].reached).toBe(false);
        expect(back.nodes['searcher/serve/g1'].counts.active).toBe(3);
        expect(back.nodes['searcher/serve/g1'].counts.done).toBe(0);
        expect(back.fired[K_DROP_G1]).toBeUndefined();
        expect(back.taken[K_CONT]).toBeUndefined();

        // before anything: nothing reached, no divergence entries yet
        const empty = fn_runOverlay(OPG, run, T0 - 1);
        expect(empty.nodes['searcher/serve'].reached).toBe(false);
        expect(empty.nodes['searcher/serve'].current).toBe(false);
        expect(empty.divergence).toEqual([]);

        // at the extent the cursor view equals the full overlay
        expect(fn_runOverlay(OPG, run, T0 + 3000)).toEqual(fn_runOverlay(OPG, run));
    });

    test('fn_runOverlay applies fn_runGraphAt — the same projection ' +
        'the timeline cursor uses', () => {
        const run = fn_runGraphReplay(fn_mergeReplay(fn_srcs(), RUN, 'sar'), OPG);
        const direct = fn_runOverlay(OPG, fn_runGraphAt(run, T0 + 650));
        const via = fn_runOverlay(OPG, run, T0 + 650);
        expect(via).toEqual(direct);
    });
});

/* --------------------------------------------------------- nullness - */

describe('runOverlay — null inputs', () => {
    test('no graph and/or no run yields an empty-but-valid overlay', () => {
        expect(fn_runOverlay(null, null)).toEqual({
            nodes: {}, fired: {}, taken: {}, divergence: [],
        });
        const ov = fn_runOverlay(OPG, null);
        expect(Object.keys(ov.nodes).sort())
            .toEqual(OPG.nodes.map((n) => n.id).sort());
        expect(ov.nodes['searcher/serve'].reached).toBe(false);
        expect(ov.fired).toEqual({});
        const ghost = fn_runGraphReplay(fn_mergeReplay([{
            unit: 's3', role: 'searcher',
            lines: [
                `${T0} RUNNING ghost 1 ACTIVATE activating mission ghost`,
            ],
        }], RUN, 'sar'), OPG);
        const no_op = fn_runOverlay(null, ghost);
        expect(no_op.nodes).toEqual({});
        expect(no_op.fired).toEqual({});
        // divergence still lists — the strip works without a plan too
        expect(no_op.divergence.map((d) => d.id)).toEqual(['s3/ghost#1']);
    });
});
