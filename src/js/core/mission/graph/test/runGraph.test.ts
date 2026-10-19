/**
 * TASK-SG-06 — runGraph tests.
 *
 * Covers the acceptance machinery: LIVE == REPLAY (a run fed through
 * the live 1087/1090 store and rebuilt from the same run's journals
 * produce canonical-JSON-equal graphs modulo seen_by), fired edges
 * bound by envelope id, GREY placeholders for unobserved emitters/
 * consumers/switch causes, gate semantics (all_of -> one edge per
 * term, any_of -> cause + late arrivals, cond/fact/time_at cause
 * nodes), tmpl resolution + divergence, re-activation (#2, never an
 * overwrite), append-only incremental builds, the cursor view and
 * the runtime-only node kinds.
 */

import { CRunStore } from '../../run/runStore';
import type { SupervisorStatusPayload } from '../../../protocol/messages';
import { fn_mergeReplay, type ReplayJournalSource } from '../../replay/merge';
import {
    CRunGraphBuilder, fn_runGraph, fn_runGraphReplay, fn_runGraphAt,
    fn_runGraphStrip, fn_runGraphJson, RUNGRAPH_SCHEMA, fn_runResponses,
    type RunGraph, type RunGraphEdge,
} from '../runGraph';
import { OPGRAPH_SCHEMA, type OpGraph } from '../opGraph';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => any;
/* eslint-enable no-unused-vars */

const T0 = 1_791_000_000_000;
const RUN = 'run-sg06';

/* ------------------------------------------------------------------ *
 *  A small static graph: scout emits drop.ready into the searcher's   *
 *  gates; fixer emits pos.fix; a third mission triggers on ev.hi.     *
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
            id: 'fixer/fix/e2', kind: 'emit', role: 'fixer',
            mission: 'fix', step: 'e2', event: 'pos.fix', seq: [1, 1],
        },
        {
            id: 'scout/drop/e3', kind: 'emit', role: 'scout',
            mission: 'drop', step: 'e3', event: 'ev.a', seq: [2, 2],
        },
        {
            id: 'scout/drop/e4', kind: 'emit', role: 'scout',
            mission: 'drop', step: 'e4', event: 'ev.b', seq: [3, 3],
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
        {
            id: 'searcher/serve/g2', kind: 'gate', role: 'searcher',
            mission: 'serve', step: 'g2',
            waits: [
                {
                    kind: 'gate',
                    path: 'missions.searcher.serve.steps[1].gate.all_of[0]',
                    label: 'searcher.serve@g2', event: 'drop.ready',
                    role: 'searcher', mission: 'serve', step: 'g2',
                    step_index: 1, gate_key: 'all_of', term_index: 0,
                },
                {
                    kind: 'gate',
                    path: 'missions.searcher.serve.steps[1].gate.all_of[1]',
                    label: 'searcher.serve@g2', event: 'pos.fix',
                    role: 'searcher', mission: 'serve', step: 'g2',
                    step_index: 1, gate_key: 'all_of', term_index: 1,
                },
            ],
        },
        {
            id: 'searcher/serve/g3', kind: 'gate', role: 'searcher',
            mission: 'serve', step: 'g3',
            waits: [
                {
                    kind: 'gate',
                    path: 'missions.searcher.serve.steps[2].gate.any_of[0]',
                    label: 'searcher.serve@g3', event: 'ev.a',
                    role: 'searcher', mission: 'serve', step: 'g3',
                    step_index: 2, gate_key: 'any_of', term_index: 0,
                },
                {
                    kind: 'gate',
                    path: 'missions.searcher.serve.steps[2].gate.any_of[1]',
                    label: 'searcher.serve@g3', event: 'ev.b',
                    role: 'searcher', mission: 'serve', step: 'g3',
                    step_index: 2, gate_key: 'any_of', term_index: 1,
                },
            ],
        },
    ],
    edges: [
        {
            kind: 'trigger', from: 'scout/drop/e1', to: 'searcher/serve/g1',
            event: 'drop.ready',
        },
        {
            kind: 'trigger', from: 'scout/drop/e1', to: 'searcher/serve/g2',
            event: 'drop.ready',
        },
        {
            kind: 'trigger', from: 'fixer/fix/e2', to: 'searcher/serve/g2',
            event: 'pos.fix',
        },
        {
            kind: 'trigger', from: 'scout/drop/e3', to: 'searcher/serve/g3',
            event: 'ev.a',
        },
        {
            kind: 'trigger', from: 'scout/drop/e4', to: 'searcher/serve/g3',
            event: 'ev.b',
        },
        {
            kind: 'trigger', from: 'fixer/fix/e5', to: 'searcher/track',
            event: 'ev.hi',
        },
    ],
    events: {}, cycles: [],
};

/* ------------------------------------------------------------------ *
 *  The same run, once as a live 1087/1090 feed and once as journals.  *
 * ------------------------------------------------------------------ */

function fn_sv(p_unit: string, p_role: string,
    p_over: Partial<SupervisorStatusPayload>): SupervisorStatusPayload {
    return {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: p_role, run: RUN,
        ...p_over,
    };
}

/** the live feed: s1 drops drop.ready, s3's gate g1 releases on it. */
function fn_live(): CRunStore {
    const s = new CRunStore();
    s.fn_noteStatus('s1', fn_sv('s1', 'scout', { st: 'READY' }), T0, T0);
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
    s.fn_noteEvent({
        senderID: 's1', receivedAt: T0 + 700,
        entry: { v: 1, src: 's1', run: RUN, n: 'drop.ready', id: 'e9', t: T0 + 700 },
    });
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
        st: 'RUNNING', mis: 'serve', mst: 'ACTIVE', step: 'w', seq: 3,
        rel: { st: 'g1', by: 'drop.ready', id: 'e9', src: 's1', t: T0 + 800 },
        // P4A-04: the 1087 event log proves the envelope latched here —
        // the live graph's 'received' delivery (the journal's EVENT_IN)
        seen: [{ n: 'drop.ready', src: 's1', t: T0 + 700, eid: 'e9' }],
    }), T0 + 800, T0 + 800);
    s.fn_noteStatus('s1', fn_sv('s1', 'scout', { st: 'COMPLETED' }), T0 + 3000, T0 + 3000);
    // the 1087 'seen' list is cumulative — later statuses re-report it
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
        st: 'COMPLETED',
        seen: [{ n: 'drop.ready', src: 's1', t: T0 + 700, eid: 'e9' }],
    }), T0 + 3000, T0 + 3000);
    return s;
}

/** the same run as 1088 journal pages. */
function fn_journals(): ReplayJournalSource[] {
    return [
        {
            unit: 's1', name: 'Scout 1', role: 'scout',
            lines: [
                `${T0} READY - - RUN boot`,
                `${T0 + 500} RUNNING drop 1 ACTIVATE activating mission drop`,
                `${T0 + 700} RUNNING drop 1 EMIT emit drop.ready id=e9`,
                `${T0 + 3000} COMPLETED - - RUN done`,
            ],
        },
        {
            unit: 's3', name: 'Searcher 3', role: 'searcher',
            lines: [
                `${T0} READY - - RUN boot`,
                `${T0 + 400} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 600} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
                `${T0 + 700} RUNNING serve 2 EVENT_IN event drop.ready latched id=e9 (from s1)`,
                `${T0 + 800} RUNNING serve 3 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
                `${T0 + 3000} COMPLETED - - RUN done`,
            ],
        },
    ];
}

const fn_fired = (g: RunGraph): RunGraphEdge[] =>
    g.edges.filter((e) => e.kind === 'fired');

const fn_greys = (g: RunGraph): string[] =>
    Object.values(g.nodes).filter((n) => n.observed === false).map((n) => n.id);

/* ------------------------------------------------ LIVE == REPLAY -- */

describe('runGraph — LIVE == REPLAY', () => {
    test('the live 1087/1090 feed and the run\'s journals produce ' +
        'canonical-JSON-equal graphs (modulo seen_by)', () => {
        const live = fn_runGraph(fn_live().fn_run(RUN)!, OPG);
        const model = fn_mergeReplay(fn_journals(), RUN, 'sar');
        const replay = fn_runGraphReplay(model, OPG);
        expect(fn_runGraphJson(fn_runGraphStrip(replay)))
            .toBe(fn_runGraphJson(fn_runGraphStrip(live)));
    });

    test('fired edge s1 -> s3 carries the envelope id, no grey node', () => {
        const g = fn_runGraph(fn_live().fn_run(RUN)!, OPG);
        const fired = fn_fired(g);
        expect(fired.length).toBe(1);
        expect(fired[0].from).toBe('env/e9');
        expect(fired[0].to).toBe('s3/serve#1/g1');
        expect(fired[0].event).toBe('drop.ready');
        expect(fired[0].env).toBe('e9');
        expect(fired[0].released).toBe(true);
        expect(fn_greys(g).length).toBe(0);
        // activation + step nodes in the 'unit/mission#act[/step]' shape
        const ids = Object.keys(g.nodes).sort();
        expect(ids).toEqual([
            'env/e9', 's1/drop#1', 's3/serve#1', 's3/serve#1/g1',
        ]);
        expect(g.nodes['s1/drop#1'].state).toBe('done');
        expect(g.nodes['s3/serve#1/g1'].state).toBe('done');
        expect(g.schema).toBe(RUNGRAPH_SCHEMA);
    });

    test('a 1087 seen sighting binds the emit envelope as a received ' +
        'delivery (the live feed\'s reception proof)', () => {
        const g = fn_runGraph(fn_live().fn_run(RUN)!, OPG);
        const d = (g.deliveries ?? []).find(
            (x) => x.via === 'received' && x.dst === 's3');
        expect(d).toBeDefined();
        expect(d!.src).toBe('s1');
        expect(d!.event).toBe('drop.ready');
        expect(d!.env).toBe('e9');
        expect(d!.t_ms).toBe(T0 + 700);
        expect(g.nodes['env/e9'].seen_by).toContain('s3');
    });
});

/* ------------------------------------------------- grey producers - */

describe('runGraph — partial observation', () => {
    test('a release whose emitter was never observed binds a grey ' +
        'placeholder labelled by the OpGraph trigger edge', () => {
        const srcs = fn_journals();
        // s1's emit never reaches the collection — neither its own EMIT
        // nor the receiver's EVENT_IN sighting (both observe it)
        srcs[0].lines = srcs[0].lines.filter((l) => l.indexOf('EMIT') < 0);
        srcs[1].lines = srcs[1].lines.filter((l) => l.indexOf('EVENT_IN') < 0);
        const g = fn_runGraphReplay(fn_mergeReplay(srcs, RUN, 'sar'), OPG);
        const node = g.nodes['env/e9'];
        expect(node).toBeDefined();
        expect(node.observed).toBe(false);
        expect(node.candidates).toEqual(['scout/drop/e1']);
        const fired = fn_fired(g);
        expect(fired.length).toBe(1);
        expect(fired[0].from).toBe('env/e9');
        expect(fired[0].to).toBe('s3/serve#1/g1');
        expect(fired[0].env).toBe('e9');
    });

    test('with no OpGraph the grey placeholder reports \'?\'', () => {
        const srcs = fn_journals();
        srcs[0].lines = srcs[0].lines.filter((l) => l.indexOf('EMIT') < 0);
        srcs[1].lines = srcs[1].lines.filter((l) => l.indexOf('EVENT_IN') < 0);
        const g = fn_runGraphReplay(fn_mergeReplay(srcs, RUN, 'sar'), null);
        expect(g.nodes['env/e9'].observed).toBe(false);
        expect(g.nodes['env/e9'].candidates).toEqual(['?']);
    });

    test('a mission switch with an expected-but-unseen cause goes grey', () => {
        // searcher switches serve -> track; track triggers on ev.hi which
        // was never emitted in this collection
        const g = fn_runGraphReplay(fn_mergeReplay([{
            unit: 's3', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 500} RUNNING track 1 ACTIVATE activating mission track`,
            ],
        }], RUN, 'sar'), OPG);
        const sw = g.edges.find((e) => e.kind === 'switch');
        expect(sw).toBeDefined();
        expect(sw!.from).toBe('s3/serve#1');
        expect(sw!.to).toBe('s3/track#1');
        const grey = g.nodes[sw!.cause ?? ''];
        expect(grey).toBeDefined();
        expect(grey.observed).toBe(false);
        expect(grey.candidates).toEqual(['fixer/fix/e5']);
        expect(g.nodes['s3/serve#1'].state).toBe('done');
    });

    test('a preempted switch closes the loser preempted and binds the ' +
        'winner\'s envelope', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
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
        expect(g.nodes['s3/serve#1'].state).toBe('preempted');
        const sw = g.edges.find((e) => e.kind === 'switch');
        expect(sw!.cause).toBe('env/eh7');
        expect(sw!.env).toBe('eh7');
        expect(fn_fired(g).some((e) => e.from === 'env/eh7' &&
            e.to === 's3/track#1')).toBe(true);
    });

    test('an emit whose delivery was undelivered gains a grey consumer', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', role: 'scout',
                lines: [
                    `${T0} RUNNING drop 1 ACTIVATE activating mission drop`,
                    `${T0 + 100} RUNNING drop 1 EMIT emit drop.ready id=e9`,
                    `${T0 + 200} RUNNING drop 1 UNDELIVERED UNDELIVERED run-sg06:s3:5`,
                ],
            },
        ], RUN, 'sar'), OPG);
        const grey = Object.values(g.nodes).find((n) => n.observed === false);
        expect(grey).toBeDefined();
        expect(grey!.candidates).toContain('searcher/serve/g1');
        expect(fn_fired(g).some((e) => e.from === 'env/e9' &&
            e.to === grey!.id)).toBe(true);
    });
});

/* --------------------------------------------------- gate semantics */

describe('runGraph — gate semantics', () => {
    test('all_of with two events produces one fired edge per term', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', role: 'scout',
                lines: [
                    `${T0 + 500} RUNNING drop 1 EMIT emit drop.ready id=e1`,
                ],
            },
            {
                unit: 's2', role: 'fixer',
                lines: [
                    `${T0 + 600} RUNNING fix 1 EMIT emit pos.fix id=e2`,
                ],
            },
            {
                unit: 's3', role: 'searcher',
                lines: [
                    `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                    `${T0 + 300} RUNNING serve 2 GATE_OPEN g2 waiting drop.ready`,
                    `${T0 + 800} RUNNING serve 3 GATE_RELEASE gate g2 released by pos.fix id=e2 src=s2`,
                ],
            },
        ], RUN, 'sar'), OPG);
        const fired = fn_fired(g).filter((e) => e.to === 's3/serve#1/g2');
        expect(fired.length).toBe(2);
        const by_term = [...fired].sort((a, b) => (a.term ?? 0) - (b.term ?? 0));
        expect(by_term[0].from).toBe('env/e1');
        expect(by_term[0].event).toBe('drop.ready');
        expect(by_term[0].term).toBe(0);
        expect(by_term[1].from).toBe('env/e2');
        expect(by_term[1].term).toBe(1);
        expect(by_term[1].released).toBe(true);   // the releasing term
    });

    test('any_of: first arrival is the cause, the later one is late', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', role: 'scout',
                lines: [
                    `${T0 + 500} RUNNING drop 2 EMIT emit ev.a id=ea`,
                    `${T0 + 550} RUNNING drop 3 EMIT emit ev.b id=eb`,
                ],
            },
            {
                unit: 's3', role: 'searcher',
                lines: [
                    `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                    `${T0 + 300} RUNNING serve 2 GATE_OPEN g3 waiting ev.a`,
                    `${T0 + 800} RUNNING serve 3 GATE_RELEASE gate g3 released by ev.a id=ea src=s1`,
                ],
            },
        ], RUN, 'sar'), OPG);
        const fired = fn_fired(g).filter((e) => e.to === 's3/serve#1/g3');
        expect(fired.length).toBe(2);
        const cause = fired.find((e) => e.released === true);
        const late = fired.find((e) => e.late === true);
        expect(cause!.from).toBe('env/ea');
        expect(late!.from).toBe('env/eb');
    });

    test('cond / fact / time_at releases land on cause nodes, no envelope', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([{
            unit: 's3', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 100} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
                `${T0 + 200} RUNNING serve 2 GATE_RELEASE gate g1 released by cond(bat>20)`,
                `${T0 + 300} RUNNING serve 3 GATE_OPEN g1 waiting drop.ready`,
                `${T0 + 400} RUNNING serve 3 GATE_RELEASE gate g1 released by fact:target.locked`,
                `${T0 + 500} RUNNING serve 4 GATE_OPEN g1 waiting drop.ready`,
                `${T0 + 600} RUNNING serve 4 GATE_RELEASE gate g1 released by time_at`,
            ],
        }], RUN, 'sar'), OPG);
        const causes = Object.values(g.nodes).filter((n) => n.kind === 'cause');
        expect(causes.map((c) => c.cause_kind).sort())
            .toEqual(['cond', 'fact', 'time_at']);
        for (const c of causes) {
            expect(c.observed).toBe(true);
            expect(c.env).toBeUndefined();
            expect(fn_fired(g).some((e) => e.from === c.id)).toBe(true);
        }
    });
});

/* ---------------------------------------------- tmpl + divergence -- */

describe('runGraph — tmpl resolution + divergence', () => {
    test('every non-null tmpl resolves to an OpGraph node; runtime ' +
        'nodes with no static match land in divergence', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', role: 'scout',
                lines: [
                    `${T0} RUNNING drop 1 ACTIVATE activating mission drop`,
                    `${T0 + 100} RUNNING drop 1 EMIT emit drop.ready id=e9`,
                ],
            },
            {
                unit: 's3', role: 'searcher',
                lines: [
                    `${T0} RUNNING ghost 1 ACTIVATE activating mission ghost`,
                    `${T0 + 100} RUNNING ghost 2 GATE_OPEN gz waiting x`,
                    `${T0 + 200} RUNNING ghost 3 GATE_RELEASE gate gz released by x`,
                ],
            },
        ], RUN, 'sar'), OPG);
        const opIds = new Set(OPG.nodes.map((n) => n.id));
        const tmpls = Object.values(g.nodes)
            .map((n) => n.tmpl)
            .filter((t): t is string => t !== null);
        expect(tmpls.length).toBeGreaterThan(0);
        expect(tmpls.every((t) => opIds.has(t))).toBe(true);
        expect(g.nodes['s1/drop#1'].tmpl).toBe('scout/drop');
        expect(g.nodes['env/e9'].tmpl).toBe('scout/drop/e1');
        // 'ghost' has no static counterpart -> divergence
        expect(g.nodes['s3/ghost#1'].tmpl).toBeNull();
        expect(g.divergence).toContain('s3/ghost#1');
        expect(g.divergence).toContain('s3/ghost#1/gz');
        expect(g.divergence).not.toContain('s1/drop#1');
    });
});

/* ------------------------------------------------- re-activation --- */

describe('runGraph — re-activation + append-only', () => {
    test('a re-activated mission produces #2, never an overwrite', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([{
            unit: 's3', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 500} RUNNING - - NOTE serve done`,
                `${T0 + 900} RUNNING serve 1 ACTIVATE activating mission serve`,
            ],
        }], RUN, 'sar'), OPG);
        expect(g.nodes['s3/serve#1']).toBeDefined();
        expect(g.nodes['s3/serve#2']).toBeDefined();
        expect(g.nodes['s3/serve#1'].state).toBe('done');
        expect(g.nodes['s3/serve#2'].state).toBe('active');
        expect(g.nodes['s3/serve#2'].act).toBe(2);
    });

    test('incremental builds only ever append', () => {
        const s = fn_live();
        const b = new CRunGraphBuilder(OPG);
        const run = s.fn_run(RUN)!;
        b.fn_noteRun(run);
        const g1 = b.fn_graph();
        b.fn_noteRun(run);           // nothing new — nothing changes
        const g2 = b.fn_graph();
        expect(fn_runGraphJson(g2)).toBe(fn_runGraphJson(g1));
        const ids1 = Object.keys(g1.nodes);
        // a later flush with fresh traffic only grows the graph
        s.fn_noteStatus('s1', fn_sv('s1', 'scout', {
            st: 'RUNNING', mis: 'drop', mst: 'ACTIVE', step: 'w1', seq: 1,
        }), T0 + 4000, T0 + 4000);
        b.fn_noteRun(run);
        const g3 = b.fn_graph();
        for (const id of ids1) {
            expect(g3.nodes[id]).toBeDefined();
            expect(g3.nodes[id].state).toBe(g1.nodes[id].state);
        }
        expect(g3.nodes['s1/drop#2']).toBeDefined();
    });

    test('a release processed before its emit converges on the same ' +
        'envelope node (grey upgrades in place)', () => {
        // s3's journal carries the release; s1's EMIT arrives "late" —
        // the env/e9 node must end up observed, one node only
        const b = new CRunGraphBuilder(OPG);
        b.fn_noteModel(fn_mergeReplay([{
            unit: 's3', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 100} RUNNING serve 1 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
            ],
        }], RUN, 'sar'));
        const g1 = b.fn_graph();
        expect(g1.nodes['env/e9'].observed).toBe(false);
        b.fn_noteModel(fn_mergeReplay([{
            unit: 's1', role: 'scout',
            lines: [
                `${T0 + 50} RUNNING drop 1 EMIT emit drop.ready id=e9`,
            ],
        }], RUN, 'sar'));
        const g2 = b.fn_graph();
        expect(g2.nodes['env/e9'].observed).toBe(true);
        expect(g2.nodes['env/e9'].unit).toBe('s1');
        expect(Object.keys(g2.nodes).filter(
            (id) => id.indexOf('e9') >= 0)).toEqual(['env/e9']);
    });
});

/* --------------------------------------------------- cursor view --- */

describe('runGraph — cursor view', () => {
    test('fn_runGraphAt is the t <= cursor filter', () => {
        const g = fn_runGraph(fn_live().fn_run(RUN)!, OPG);
        const early = fn_runGraphAt(g, T0 + 500);
        expect(Object.keys(early.nodes).sort())
            .toEqual(['s1/drop#1', 's3/serve#1']);
        expect(early.edges.length).toBe(0);
        // inside the hold: the gate is open, the release is not there yet
        const mid = fn_runGraphAt(g, T0 + 700);
        expect(mid.nodes['env/e9']).toBeDefined();
        expect(mid.nodes['s3/serve#1/g1'].state).toBe('active');
        expect(mid.edges.length).toBe(0);
        const full = fn_runGraphAt(g, T0 + 3000);
        expect(fn_runGraphJson(full)).toBe(fn_runGraphJson(g));
    });
});

/* ------------------------------------------------ runtime-only kinds */

describe('runGraph — runtime-only nodes', () => {
    test('relayed copies collapse into the emit node', () => {
        const s = new CRunStore();
        s.fn_noteStatus('s1', fn_sv('s1', 'scout', { st: 'RUNNING', mis: 'drop' }), T0, T0);
        s.fn_noteEvent({
            senderID: 's1', receivedAt: T0 + 100,
            entry: { v: 1, src: 's1', run: RUN, n: 'drop.ready', id: 'e9', t: T0 + 100 },
        });
        s.fn_noteEvent({
            senderID: 's2', receivedAt: T0 + 120,
            entry: { v: 1, src: 's2', run: RUN, n: 'drop.ready', id: 'e9', t: T0 + 120, rl: 's1' },
        });
        const g = fn_runGraph(s.fn_run(RUN)!, OPG);
        const emit = g.nodes['env/e9'];
        expect(emit).toBeDefined();
        expect(emit.relayed).toBe(1);
        expect(emit.seen_by).toContain('s2');
    });

    test('operator actions, approvals, sep, fault and alloc rounds land ' +
        'as runtime-only nodes', () => {
        const s = new CRunStore();
        s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
            st: 'RUNNING', mis: 'serve', mst: 'ACTIVE',
            approvals: [{
                req: 'r1', kind: 'activate', mission: 'serve',
                summary: 'activate serve', t_req: 0, left_s: 90,
                timeout_s: 120, policy: 'operator',
            }],
            sep: [{ party: 's1', h: 5, v: 1 }],
        }), T0, T0);
        s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
            st: 'RUNNING', mis: 'serve', mst: 'ACTIVE',
            err: 'gps loss',
        }), T0 + 100, T0 + 100);
        s.fn_noteOp(RUN, 'approve req r1 for s3', T0 + 150, 'fleet');
        s.fn_noteEvent({
            senderID: 'gcs', receivedAt: T0 + 200,
            entry: {
                v: 1, src: 'gcs', run: RUN, n: 'sys.alloc.assign',
                id: 'al1', t: T0 + 200,
                p: { aid: 'a-1', prec: 2, sectors: 4 },
            },
        });
        const g = fn_runGraph(s.fn_run(RUN)!, OPG);
        expect(g.nodes['s3/~appr:1']).toBeDefined();
        expect(g.nodes['s3/~appr:1'].state).toBe('active');
        expect(g.nodes['s3/~sep:s1']).toBeDefined();
        expect(g.nodes['s3/~fault:1']).toBeDefined();
        expect(g.nodes['s3/~fault:1'].state).toBe('faulted');
        expect(g.nodes['gcs/~op:1']).toBeDefined();
        expect(g.nodes['~alloc/a-1']).toBeDefined();
        expect(g.nodes['~alloc/a-1'].state).toBe('done');
    });

    test('world-model targets build lifecycle nodes on the replay side', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([{
            unit: 'u1', role: 'scout',
            lines: [
                `${T0} RUNNING m 1 WM_NEW WM_NEW t-1 cls=vehicle pos=47.1,8.5`,
                `${T0 + 100} RUNNING m 1 WM_STATE WM_STATE t-1 confirmed by operator`,
                `${T0 + 200} RUNNING m 1 WM_STATE WM_STATE t-1 served by serves`,
            ],
        }], RUN, 'sar'), OPG);
        const wm = g.nodes['~wm/t-1'];
        expect(wm).toBeDefined();
        expect(wm.kind).toBe('wm');
        expect(wm.state).toBe('done');
        expect(wm.outcome).toBe('served');
        expect(wm.t_close).toBe(T0 + 200);
    });
});

/* ----------------------------------------------------- deliveries - */

describe('runGraph — deliveries', () => {
    test('an id-less inbound sighting binds even when the receiver ' +
        'sorts before the envelope src', () => {
        // a1 < s1: at equal t/rank a1's 'event … latched' entry used
        // to process before its own mark (the mark's obs unit is the
        // src, s1), so the node it binds was never there — cam1/sdr1
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', role: 'sdr',
                lines: [
                    `${T0} RUNNING sweep 1 EMIT emit sdr.signal`,
                ],
            },
            {
                unit: 'a1', role: 'cam',
                lines: [
                    `${T0} RUNNING - - EVENT_IN event sdr.signal latched (from s1)`,
                ],
            },
        ], RUN, 'sar'), null);
        const got = (g.deliveries ?? []).filter((d) =>
            d.via === 'received' && d.src === 's1' && d.dst === 'a1' &&
            d.event === 'sdr.signal');
        expect(got.length).toBe(1);
    });

    test('one envelope observed by sender + GCS + receiver journals ' +
        'is ONE emit node (the real vehicle-journal grammar)', () => {
        // the writer emits 'emit <n> (row N)' with no id=, the vehicle
        // EVENT_IN 'latched (from X)' with no id= — only the GCS journal
        // line carries id=. One emission must not fragment into one
        // node per observing journal.
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', role: 'sdr',
                lines: [
                    `${T0} RUNNING sweep 1 EMIT emit sdr.signal (row 3)`,
                ],
            },
            {
                unit: 'gcs',
                lines: [
                    `${T0 + 40} - - - EVENT_IN event sdr.signal src=s1 id=e9`,
                ],
            },
            {
                unit: 'a1', role: 'cam',
                lines: [
                    `${T0 + 150} RUNNING - - EVENT_IN event sdr.signal latched (from s1)`,
                ],
            },
        ], RUN, 'sar'), null);
        const emits = Object.values(g.nodes)
            .filter((n) => n.kind === 'emit' || n.env !== undefined);
        expect(emits.length).toBe(1);
        // the id-carrying observation folded onto the sender's node:
        // it carries the envelope id and the receiver's sighting
        expect(emits[0].env).toBe('e9');
        expect(emits[0].unit).toBe('s1');
        expect(emits[0].seen_by).toContain('a1');
        const got = (g.deliveries ?? []).filter((d) =>
            d.via === 'received' && d.src === 's1' && d.dst === 'a1');
        expect(got.length).toBe(1);
        expect(got[0].env).toBe('e9');
    });

    test('an id-carrying mark after a matching id-less EMIT folds onto ' +
        'it, keeping the sender emit time', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', role: 'scout',
                lines: [
                    `${T0 + 100} RUNNING drop 1 EMIT emit drop.ready (row 1)`,
                ],
            },
            {
                unit: 'gcs',
                lines: [
                    `${T0 + 140} - - - EVENT_IN event drop.ready src=s1 id=e9`,
                ],
            },
        ], RUN, 'sar'), null);
        const emits = Object.values(g.nodes).filter((n) => n.kind === 'emit');
        expect(emits.length).toBe(1);
        expect(emits[0].t_open).toBe(T0 + 100);
        expect(emits[0].env).toBe('e9');
    });

    test('an undelivered report binds the emit the failed party\'s role ' +
        'consumes, not the globally newest one', () => {
        // two emits in flight: ev.x (older, consumed by role 'alpha')
        // and ev.y (newer, consumed by role 'beta') — UNDELIVERED names
        // a1 whose role is alpha, so ev.x is the envelope that failed
        const OPG2: OpGraph = {
            schema: OPGRAPH_SCHEMA, gen: 1, op: 'two', op_hash: 'sha256:t',
            nodes: [
                { id: '@op', kind: 'op' },
                { id: 'scout', kind: 'role', role: 'scout' },
                { id: 'alpha', kind: 'role', role: 'alpha' },
                { id: 'beta', kind: 'role', role: 'beta' },
                { id: 'alpha/am', kind: 'mission', role: 'alpha',
                    mission: 'am', trigger: { type: 'manual' } },
                { id: 'beta/bm', kind: 'mission', role: 'beta',
                    mission: 'bm', trigger: { type: 'manual' } },
                { id: 'scout/sm/ex', kind: 'emit', role: 'scout',
                    mission: 'sm', step: 'ex', event: 'ev.x', seq: [1, 1] },
                { id: 'scout/sm/ey', kind: 'emit', role: 'scout',
                    mission: 'sm', step: 'ey', event: 'ev.y', seq: [2, 2] },
            ],
            edges: [
                { kind: 'trigger', from: 'scout/sm/ex', to: 'alpha/am',
                    event: 'ev.x' },
                { kind: 'trigger', from: 'scout/sm/ey', to: 'beta/bm',
                    event: 'ev.y' },
            ],
            events: {}, cycles: [],
        };
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', role: 'scout',
                lines: [
                    `${T0 + 100} RUNNING sm 1 EMIT emit ev.x id=ex`,
                    `${T0 + 200} RUNNING sm 1 EMIT emit ev.y id=ey`,
                    `${T0 + 300} RUNNING sm 1 UNDELIVERED UNDELIVERED run-x:a1:5`,
                ],
            },
            {
                unit: 'a1', role: 'alpha',
                lines: [
                    `${T0} RUNNING am 1 ACTIVATE activating mission am`,
                ],
            },
        ], RUN, 'two'), OPG2);
        const grey = Object.values(g.nodes).find((n) => n.observed === false);
        expect(grey).toBeDefined();
        expect(fn_fired(g).some((e) => e.from === 'env/ex' &&
            e.to === grey!.id)).toBe(true);
        expect(fn_fired(g).some((e) => e.from === 'env/ey' &&
            e.to === grey!.id)).toBe(false);
    });

    test('a sighting that lands on an otherwise-unchanged 1087 bumps ' +
        'the builder version without new input rows', () => {
        // the view memo keys on history/events counts; a passive
        // receiver latching an already-delivered envelope changes
        // neither — the sighting must still be detectable (fn_ver) or
        // the rendered graph goes stale until an unrelated change lands
        const s = new CRunStore();
        s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
            st: 'RUNNING', mis: 'serve', mst: 'ACTIVE', step: 'g1', seq: 2,
            wait: { step: 'g1', event: 'drop.ready', since: 0 },
        }), T0 + 600, T0 + 600);
        s.fn_noteEvent({
            senderID: 's1', receivedAt: T0 + 700,
            entry: { v: 1, src: 's1', run: RUN, n: 'drop.ready', id: 'e9', t: T0 + 700 },
        });
        const b = new CRunGraphBuilder(null);
        b.fn_noteRun(s.fn_run(RUN)!);
        const v_before = b.fn_ver();
        const rows_before = s.fn_run(RUN)!.events.length +
            [...s.fn_run(RUN)!.units.values()]
                .reduce((n, u) => n + u.history.length, 0);
        // the next 1087 is identical except the 'seen' list grew
        s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
            st: 'RUNNING', mis: 'serve', mst: 'ACTIVE', step: 'g1', seq: 2,
            wait: { step: 'g1', event: 'drop.ready', since: 0 },
            seen: [{ n: 'drop.ready', src: 's1', t: T0 + 700, eid: 'e9' }],
        }), T0 + 900, T0 + 900);
        const rows_after = s.fn_run(RUN)!.events.length +
            [...s.fn_run(RUN)!.units.values()]
                .reduce((n, u) => n + u.history.length, 0);
        expect(rows_after).toBe(rows_before);   // no new rows…
        b.fn_noteRun(s.fn_run(RUN)!);
        expect(b.fn_ver()).toBeGreaterThan(v_before);  // …but a change
        const d = (b.fn_graph().deliveries ?? []).find((x) =>
            x.via === 'received' && x.dst === 's3');
        expect(d).toBeDefined();
        expect(d!.env).toBe('e9');
    });

    test('a local sys.target_new trigger binds the remote fact that ' +
        'founded the target', () => {
        // sdr1 publishes sdr.signal; cam1 fuses it into a target and its
        // orbit template fires on sys.target_new (journal: src=self)
        const ENV = 'e7857288-bc32-4e61-bacb-259fe3094d1e';
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 'sdr1', role: 'sdr_scout',
                lines: [
                    `${T0} RUNNING sweep 4 BUS_OUT BUS_OUT id=${ENV} n=sdr.signal op=sar seq=2`,
                    `${T0} RUNNING sweep 4 NOTE FACT_NEW sdr.signal src=sdr1 id=e7857288`,
                    `${T0} RUNNING sweep 4 EVENT_IN event sdr.signal latched (from sdr1)`,
                ],
            },
            {
                unit: 'cam1', role: 'cam_scout',
                lines: [
                    `${T0 + 3} RUNNING - - BUS_IN BUS_IN id=${ENV} n=sdr.signal run=${RUN} seq=2 src=sdr1`,
                    `${T0 + 3} RUNNING - - NOTE FACT_NEW sdr.signal src=sdr1 id=e7857288`,
                    `${T0 + 3} RUNNING - - EVENT_IN event sdr.signal latched (from sdr1)`,
                    `${T0 + 99} RUNNING - - NOTE WM_NEW ${ENV} cls=phone pos=-35.36,149.16`,
                    `${T0 + 100} RUNNING - - EVENT_IN event sys.target_new latched (from self)`,
                    `${T0 + 2400} RUNNING orbit_found|0 - TRIGGER trigger sys.target_new -> mission orbit_found src=self`,
                    `${T0 + 2400} RUNNING orbit_found|0 - ACTIVATE activating mission orbit_found|0 (activation 1, gen)`,
                ],
            },
        ], RUN, 'sar'), null);
        const e = g.edges.find((x) => x.kind === 'fired' &&
            x.to.indexOf('cam1/orbit_found') === 0);
        expect(e).toBeDefined();
        expect(g.nodes[e!.from].unit).toBe('sdr1');
        expect(g.nodes[e!.from].event).toBe('sdr.signal');
        expect(e!.event).toBe('sys.target_new');
        expect(e!.env).toBe(ENV);
    });

    test('live feed: a template instance launched off a remote fact ' +
        'binds that fact (no plan loaded)', () => {
        // the shape sdr_orbit_viewer sends: sdr1 publishes sdr.signal
        // (1090); cam1's 1087 'seen' latches it and its own
        // sys.target_new (src self, payload tid = the fact's envelope
        // id); later cam1 activates the generated 'orbit_found|0'
        const ENV = 'e7857288-bc32-4e61-bacb-259fe3094d1e';
        const s = new CRunStore();
        s.fn_noteStatus('sdr1', fn_sv('sdr1', 'sdr_scout', {
            st: 'RUNNING', mis: 'sweep', mst: 'ACTIVE', step: 's', seq: 4,
        }), T0, T0);
        s.fn_noteStatus('cam1', fn_sv('cam1', 'cam_scout', { st: 'RUNNING' }),
            T0, T0);
        s.fn_noteEvent({
            senderID: 'sdr1', receivedAt: T0 + 1000,
            entry: { v: 1, src: 'sdr1', run: RUN, n: 'sdr.signal', id: ENV,
                t: T0 + 1000 },
        });
        s.fn_noteStatus('cam1', fn_sv('cam1', 'cam_scout', {
            st: 'RUNNING',
            seen: [
                { n: 'sdr.signal', src: 'sdr1', t: T0 + 1003, eid: ENV },
                { n: 'sys.target_new', src: 'self', t: 0, at: 77,
                    p: { tid: ENV, cls: 'phone' } },
            ],
        } as any), T0 + 1100, T0 + 1100);
        // the launch waited on an approval
        s.fn_noteStatus('cam1', fn_sv('cam1', 'cam_scout', {
            st: 'RUNNING', mis: 'orbit_found|0', mst: 'ACTIVE', step: '', seq: 1,
        }), T0 + 3400, T0 + 3400);
        const g = fn_runGraph(s.fn_run(RUN)!, null);
        const r = fn_runResponses(g);
        expect(r.length).toBe(1);
        expect(r[0].src).toBe('sdr1');
        expect(r[0].dst).toBe('cam1');
        expect(r[0].event).toBe('sdr.signal');
        expect(r[0].t_emit).toBe(T0 + 1000);
        expect(r[0].t_rx).toBe(T0 + 1003);
    });
});
