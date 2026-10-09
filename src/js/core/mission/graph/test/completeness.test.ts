/**
 * TASK-SG-11 — completeness tests.
 *
 * The acceptance item: a live run whose feed cut mid-run leaves GREY
 * placeholders (a release whose emitter was never observed, a switch
 * whose cause event never arrived); merging the missing unit's journal
 * turns its placeholder into an observed node with the correct
 * envelope id while untouched placeholders stay grey.
 * fn_runGraphCompleteness then counts 'N of M resolved' against the
 * live baseline and attributes the remaining greys to the unit whose
 * journal is missing.
 */

import { CRunStore } from '../../run/runStore';
import type { SupervisorStatusPayload } from '../../../protocol/messages';
import { fn_mergeReplay, type ReplayJournalSource } from '../../replay/merge';
import {
    fn_runGraph, fn_runGraphReplay, RUNGRAPH_SCHEMA, type RunGraph,
} from '../runGraph';
import { OPGRAPH_SCHEMA, type OpGraph } from '../opGraph';
import {
    RUNGRAPH_KIND, fn_rungraphMissionId, fn_runGraphFromRow,
    fn_runGraphCompleteness, fn_runGraphGaps, fn_gapUnits,
} from '../completeness';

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

/* ------------------------------------------------------------------ *
 *  Fixture: scout emits drop.ready into searcher's gate g1; fixer's   *
 *  ev.hi triggers searcher's track mission.                            *
 * ------------------------------------------------------------------ */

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
            id: 'fixer/fix', kind: 'mission', role: 'fixer',
            mission: 'fix', trigger: { type: 'manual' },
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

function fn_sv(p_unit: string, p_role: string,
    p_over: Partial<SupervisorStatusPayload>): SupervisorStatusPayload {
    return {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: p_role, run: RUN,
        ...p_over,
    };
}

/**
 * The live feed with s1's link cut mid-run: s3's 1087 proves the
 * release (rel block cites id=e9 src=s1) but the 1090 envelope never
 * arrived, and the serve -> track switch's cause event (ev.hi) was
 * never seen either — both stay grey placeholders.
 */
function fn_liveCut(): CRunStore {
    const s = new CRunStore();
    s.fn_noteStatus('s1', fn_sv('s1', 'scout', { st: 'READY' }), T0, T0);
    s.fn_noteStatus('s2', fn_sv('s2', 'fixer', { st: 'READY' }), T0, T0);
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', { st: 'READY' }), T0, T0);
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
        st: 'RUNNING', mis: 'serve', mst: 'ACTIVE', step: 'w', seq: 1,
    }), T0 + 400, T0 + 400);
    s.fn_noteStatus('s1', fn_sv('s1', 'scout', {
        st: 'RUNNING', mis: 'drop', mst: 'ACTIVE', step: 'w1', seq: 1,
    }), T0 + 500, T0 + 500);
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
        st: 'RUNNING', mis: 'serve', mst: 'ACTIVE', step: 'g1', seq: 2,
        wait: { step: 'g1', event: 'drop.ready', since: 0 },
    }), T0 + 600, T0 + 600);
    // s1's emit is never observed — the release still cites it
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
        st: 'RUNNING', mis: 'serve', mst: 'ACTIVE', step: 'w', seq: 3,
        rel: { st: 'g1', by: 'drop.ready', id: 'e9', src: 's1', t: T0 + 800 },
    }), T0 + 800, T0 + 800);
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
        st: 'RUNNING', mis: 'track', mst: 'ACTIVE', step: 'w', seq: 1,
    }), T0 + 1000, T0 + 1000);
    s.fn_noteStatus('s1', fn_sv('s1', 'scout', { st: 'COMPLETED' }), T0 + 3000, T0 + 3000);
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', { st: 'COMPLETED' }), T0 + 3000, T0 + 3000);
    return s;
}

/** s3's 1088 page — proves both placeholders. */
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

/** s1's 1088 page — the missing journal that resolves env/e9. */
const J_S1: ReplayJournalSource = {
    unit: 's1', name: 'Scout 1', role: 'scout',
    lines: [
        `${T0} READY - - RUN boot`,
        `${T0 + 500} RUNNING drop 1 ACTIVATE activating mission drop`,
        `${T0 + 700} RUNNING drop 1 EMIT emit drop.ready id=e9`,
        `${T0 + 3000} COMPLETED - - RUN done`,
    ],
};

const fn_greys = (g: RunGraph): string[] =>
    Object.keys(g.nodes).filter((id) => g.nodes[id].observed === false).sort();

/* ------------------------------------------------ the acceptance -- */

describe('SG-11 — merged journals resolve live placeholders', () => {
    test('live graph has greys; merging the missing unit\'s journal ' +
        'observes its env node while untouched placeholders stay grey', () => {
        const live = fn_runGraph(fn_liveCut().fn_run(RUN)!, OPG);
        expect(fn_greys(live)).toEqual([TRACK_GREY, 'env/e9'].sort());
        expect(live.nodes['env/e9'].candidates).toEqual(['scout/drop/e1']);

        // merged without s1's journal: the same placeholders persist
        const partial = fn_runGraphReplay(
            fn_mergeReplay([J_S3], RUN, 'sar'), OPG);
        expect(partial.nodes['env/e9'].observed).toBe(false);
        expect(partial.nodes[TRACK_GREY].observed).toBe(false);

        // s1's journal lands: env/e9 becomes s1's observed emit
        const merged = fn_runGraphReplay(
            fn_mergeReplay([J_S3, J_S1], RUN, 'sar'), OPG);
        const node = merged.nodes['env/e9'];
        expect(node).toBeDefined();
        expect(node.observed).toBe(true);
        expect(node.unit).toBe('s1');
        expect(node.env).toBe('e9');
        expect(node.event).toBe('drop.ready');
        // the release still binds it
        expect(merged.edges.some((e) => e.kind === 'fired' &&
            e.from === 'env/e9' && e.to === 's3/serve#1/g1')).toBe(true);
        // untouched placeholder — the fixer's ev.hi never arrived
        expect(merged.nodes[TRACK_GREY].observed).toBe(false);
        expect(merged.nodes[TRACK_GREY].candidates).toEqual(['fixer/fix/e5']);
    });

    test('an incremental builder resolves the grey in place when the ' +
        'journal arrives late', () => {
        const b1 = fn_runGraphReplay(fn_mergeReplay([J_S3], RUN, 'sar'), OPG);
        expect(b1.nodes['env/e9'].observed).toBe(false);
        // same envelope id once the second journal is folded in — the
        // node upgrades, no duplicate
        const b2 = fn_runGraphReplay(
            fn_mergeReplay([J_S3, J_S1], RUN, 'sar'), OPG);
        expect(Object.keys(b2.nodes).filter((id) => id.indexOf('e9') >= 0))
            .toEqual(['env/e9']);
        expect(b2.nodes['env/e9'].observed).toBe(true);
    });
});

/* ------------------------------------------------- completeness --- */

describe('fn_runGraphCompleteness', () => {
    test('counts resolved vs the live baseline and attributes the ' +
        'remaining greys to the missing journal', () => {
        const live = fn_runGraph(fn_liveCut().fn_run(RUN)!, OPG);
        const merged = fn_runGraphReplay(
            fn_mergeReplay([J_S3, J_S1], RUN, 'sar'), OPG);
        const comp = fn_runGraphCompleteness(merged, {
            live, roster: ROSTER, missing: ['s2'],
        });
        expect(comp.resolved).toBe(1);          // env/e9
        expect(comp.remaining).toBe(1);         // ?emit/ev.hi/…
        expect(comp.total).toBe(2);
        expect(comp.gaps.length).toBe(1);
        expect(comp.gaps[0].node).toBe(TRACK_GREY);
        expect(comp.gaps[0].event).toBe('ev.hi');
        expect(comp.gaps[0].units).toEqual(['s2']);
        expect(comp.gaps[0].missing).toEqual(['s2']);
    });

    test('a partial merge attributes env/e9 to the scout\'s missing ' +
        'journal', () => {
        const partial = fn_runGraphReplay(
            fn_mergeReplay([J_S3], RUN, 'sar'), OPG);
        const gaps = fn_runGraphGaps(partial, ROSTER, ['s1', 's2']);
        const by_id = new Map(gaps.map((g) => [g.node, g]));
        expect(by_id.get('env/e9')!.units).toEqual(['s1']);
        expect(by_id.get('env/e9')!.missing).toEqual(['s1']);
        expect(by_id.get(TRACK_GREY)!.units).toEqual(['s2']);
    });

    test('with no live baseline resolved is 0 and remaining counts the ' +
        'open greys', () => {
        const partial = fn_runGraphReplay(
            fn_mergeReplay([J_S3], RUN, 'sar'), OPG);
        const comp = fn_runGraphCompleteness(partial, {
            roster: ROSTER, missing: ['s1', 's2'],
        });
        expect(comp.resolved).toBe(0);
        expect(comp.remaining).toBe(2);
        expect(comp.total).toBe(2);
    });

    test('a fully-observed graph reports no gaps', () => {
        const merged = fn_runGraphReplay(fn_mergeReplay([
            J_S1,
            {
                unit: 's3', role: 'searcher',
                lines: [
                    `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                    `${T0 + 600} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
                    `${T0 + 800} RUNNING serve 3 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
                ],
            },
        ], RUN, 'sar'), OPG);
        const comp = fn_runGraphCompleteness(merged, { roster: ROSTER });
        expect(comp.remaining).toBe(0);
        expect(comp.gaps.length).toBe(0);
    });

    test('?consume/<party>/… ids attribute to the named unit without a ' +
        'roster', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([{
            unit: 's1', role: 'scout',
            lines: [
                `${T0} RUNNING drop 1 ACTIVATE activating mission drop`,
                `${T0 + 100} RUNNING drop 1 EMIT emit drop.ready id=e9`,
                `${T0 + 200} RUNNING drop 1 UNDELIVERED UNDELIVERED run-sg11:s2:5`,
            ],
        }], RUN, 'sar'), OPG);
        const grey = Object.values(g.nodes).find((n) => n.observed === false);
        expect(grey).toBeDefined();
        expect(fn_gapUnits(grey!, [])).toEqual(['s2']);
    });
});

/* --------------------------------------------------- row helpers --- */

describe('de_rungraph rows', () => {
    test('missionId is deterministic per variant (live kept its SG-09 ' +
        'id, merged carries the suffix)', () => {
        expect(fn_rungraphMissionId(RUN, 'live')).toBe(`sg-rungraph-${RUN}`);
        expect(fn_rungraphMissionId(RUN, 'merged'))
            .toBe(`sg-rungraph-${RUN}-merged`);
    });

    test('fn_runGraphFromRow validates the stored doc and lifts meta', () => {
        const g = fn_runGraphReplay(
            fn_mergeReplay([J_S3], RUN, 'sar'), OPG);
        const parsed = fn_runGraphFromRow({
            data: g,
            meta: {
                run: RUN, op_hash: 'sha256:test', variant: 'merged',
                sources: ['s3'], missing: ['s1', 's2'],
            },
        });
        expect(parsed).not.toBeNull();
        expect(parsed!.graph.run).toBe(RUN);
        expect(parsed!.meta.variant).toBe('merged');
        expect(parsed!.meta.missing).toEqual(['s1', 's2']);
        expect(fn_runGraphFromRow({ data: { hello: 1 } })).toBeNull();
        expect(fn_runGraphFromRow(null)).toBeNull();
        expect(fn_runGraphFromRow({ data: { schema: RUNGRAPH_SCHEMA } }))
            .toBeNull();
        expect(RUNGRAPH_KIND).toBe('de_rungraph');
    });
});
