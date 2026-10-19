/**
 * TASK-CS-05 — collabRun tests.
 *
 * Covers the plan join the run/replay collaboration diagram rides on:
 * fired RunGraph edges bind CollabGraph messages by their OpGraph refs
 * (consumer tmpl = op_to, emit tmpl = op_from, event for the dock), a
 * delivery proven only by a grey '?' emitter keeps the message at null
 * time and lands as an inferred extra, runtime-only nodes (takeover,
 * operator, alloc) land in extra, fn_collabFromRun renders the run
 * alone (actors by role, fired edges numbered in received order, grey
 * producers as '@unknown'), the cursor view hides events past the cut
 * (live never renders beyond now), and a frozen cursor buffers events
 * that a jump-to-now then shows already formed (pause/resume).
 */

import { CRunStore } from '../../run/runStore';
import type { SupervisorStatusPayload } from '../../../protocol/messages';
import { fn_mergeReplay } from '../../replay/merge';
import {
    fn_runGraph, fn_runGraphReplay, fn_runGraphAt, type RunGraph,
} from '../runGraph';
import { fn_collabGraph, COLLAB_ACTOR_UNKNOWN } from '../collab';
import {
    fn_collabTimes, fn_collabFromRun, fn_collabDeltas,
} from '../collabRun';
import { OPGRAPH_SCHEMA, type OpGraph } from '../opGraph';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => any;
/* eslint-enable no-unused-vars */

const T0 = 1_791_000_000_000;
const RUN = 'run-cs05';

/* the same static graph shape runGraph.test.ts uses — one emit into a
 * gate dock, a manual mission, an event-triggered mission. */
const OPG: OpGraph = {
    schema: OPGRAPH_SCHEMA, gen: 1, op: 'sar', op_hash: 'sha256:test',
    nodes: [
        { id: '@op', kind: 'op' },
        { id: 'scout', kind: 'role', role: 'scout' },
        { id: 'searcher', kind: 'role', role: 'searcher' },
        {
            id: 'scout/drop', kind: 'mission', role: 'scout',
            mission: 'drop', trigger: { type: 'manual' },
        },
        {
            id: 'scout/drop/e1', kind: 'emit', role: 'scout',
            mission: 'drop', step: 'e1', event: 'drop.ready', seq: [1, 1],
        },
        {
            id: 'searcher/serve', kind: 'mission', role: 'searcher',
            mission: 'serve', trigger: { type: 'manual' },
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
            id: 'searcher/track', kind: 'mission', role: 'searcher',
            mission: 'track', trigger: { type: 'event', event: 'ev.hi' },
        },
    ],
    edges: [
        {
            kind: 'trigger', from: 'scout/drop/e1', to: 'searcher/serve/g1',
            event: 'drop.ready',
            consumer: {
                kind: 'gate', path: 'missions.searcher.serve.steps[0].gate.event',
                label: 'searcher.serve@g1', event: 'drop.ready',
                role: 'searcher', mission: 'serve', step: 'g1', step_index: 0,
                gate_key: 'event',
            },
        },
    ],
    events: {}, cycles: [],
};

function fn_sv(p_unit: string, p_role: string,
    p_over: Partial<SupervisorStatusPayload>): SupervisorStatusPayload {
    return {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: p_role, run: RUN,
        ...p_over,
    };
}

/** s1 emits drop.ready (env e9); s3's g1 releases on it. */
function fn_live(): CRunStore {
    const s = new CRunStore();
    s.fn_noteStatus('s1', fn_sv('s1', 'scout', { st: 'READY' }), T0, T0);
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', { st: 'READY' }), T0, T0);
    s.fn_noteStatus('s1', fn_sv('s1', 'scout', {
        st: 'RUNNING', mis: 'drop', mst: 'ACTIVE', step: 'w1', seq: 1,
    }), T0 + 500, T0 + 500);
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
        st: 'RUNNING', mis: 'serve', mst: 'ACTIVE', step: 'g1', seq: 1,
        wait: { step: 'g1', event: 'drop.ready', since: 0 },
    }), T0 + 600, T0 + 600);
    s.fn_noteEvent({
        senderID: 's1', receivedAt: T0 + 700,
        entry: { v: 1, src: 's1', run: RUN, n: 'drop.ready', id: 'e9', t: T0 + 700 },
    });
    s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
        st: 'RUNNING', mis: 'serve', mst: 'ACTIVE', step: 'w', seq: 2,
        rel: { st: 'g1', by: 'drop.ready', id: 'e9', src: 's1', t: T0 + 800 },
    }), T0 + 800, T0 + 800);
    return s;
}

/** the release observed, the emit never seen — the '?' path. */
function fn_grey(): RunGraph {
    return fn_runGraphReplay(fn_mergeReplay([{
        unit: 's3', name: 'Searcher 3', role: 'searcher',
        lines: [
            `${T0} READY - - RUN boot`,
            `${T0 + 600} RUNNING serve 1 GATE_OPEN g1 waiting drop.ready`,
            `${T0 + 800} RUNNING serve 2 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
        ],
    }], RUN, 'sar'), OPG);
}

const COLLAB = fn_collabGraph(OPG);

const fn_delivery = (event: string) =>
    COLLAB.messages.find((m) => m.event === event &&
        m.op_to === 'searcher/serve/g1' && m.op_from === 'scout/drop/e1');

/* --------------------------------------------------------- join ---- */

describe('collabRun — the plan join', () => {
    test('a fired edge maps to its collab message at the release time', () => {
        const g = fn_runGraph(fn_live().fn_run(RUN)!, OPG);
        const j = fn_collabTimes(COLLAB, g);
        const m = fn_delivery('drop.ready');
        expect(m).toBeDefined();
        const edge = g.edges.find((e) => e.kind === 'fired');
        expect(edge).toBeDefined();
        expect(j.times[m!.id]).toBe(edge!.t_ms);
        expect(j.firedBy[m!.id]).toBe('s1');
        // role -> unit chips
        expect(j.units.scout).toEqual(['s1']);
        expect(j.units.searcher).toEqual(['s3']);
    });

    test('a manual mission activation binds the start message', () => {
        const g = fn_runGraph(fn_live().fn_run(RUN)!, OPG);
        const j = fn_collabTimes(COLLAB, g);
        const m = COLLAB.messages.find((c) => c.kind === 'start' &&
            c.op_to === 'scout/drop');
        expect(m).toBeDefined();
        expect(j.times[m!.id]).toBe(T0 + 500);
        expect(j.firedBy[m!.id]).toBe('s1');
    });

    test('a grey "?" emitter keeps the message at null time and lands ' +
        'as an inferred extra with candidates', () => {
        const g = fn_grey();
        expect(g.nodes['env/e9'].observed).toBe(false);
        const j = fn_collabTimes(COLLAB, g);
        const m = fn_delivery('drop.ready');
        expect(m).toBeDefined();
        expect(j.times[m!.id]).toBe(null);
        const x = j.extra.find((e) => e.kind === 'fired' &&
            e.event === 'drop.ready');
        expect(x).toBeDefined();
        expect(x!.inferred).toBe(true);
        expect(x!.candidates).toEqual(['scout/drop/e1']);
        expect(x!.t_ms).toBe(T0 + 800);
    });

    test('takeover / operator / alloc nodes land in extra', () => {
        const s = fn_live();
        s.fn_noteEvent({
            senderID: 's3', receivedAt: T0 + 900,
            entry: {
                v: 1, src: 's3', run: RUN, n: 'sys.alloc.takeover',
                id: '', t: T0 + 900, p: '{"aid":"a7"}',
            },
        });
        s.fn_noteOp(RUN, 'abort wide_search', T0 + 950, 'fleet');
        const g = fn_runGraph(s.fn_run(RUN)!, OPG);
        const j = fn_collabTimes(COLLAB, g);
        expect(j.extra.some((e) => e.kind === 'takeover')).toBe(true);
        expect(j.extra.some((e) => e.kind === 'operator' &&
            e.label === 'abort wide_search')).toBe(true);
    });

    test('a proven reception binds the planned delivery arrow even ' +
        'without a gate release', () => {
        // s3 latches s1's drop.ready (EVENT_IN sighting) but no gate
        // ever fired on it — the plan's arrow still gets a time.
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', name: 'S1', role: 'scout',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 500} RUNNING drop 1 EMIT emit drop.ready id=e9`,
                ],
            },
            {
                unit: 's3', name: 'S3', role: 'searcher',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 800} RUNNING serve 1 ` +
                        'EVENT_IN event drop.ready id=e9 src=s1',
                ],
            },
        ], RUN, 'sar'), OPG);
        const d = (g.deliveries ?? []).find((x) => x.via === 'received');
        expect(d).toBeDefined();
        const j = fn_collabTimes(COLLAB, g);
        const m = fn_delivery('drop.ready')!;
        expect(j.times[m.id]).toBe(T0 + 800);
        expect(j.firedBy[m.id]).toBe('s1');
        // bound to the planned arrow — nothing synthetic, no extra
        expect(j.graph).toBeUndefined();
        expect(j.extra.some((e) => e.event === 'drop.ready'))
            .toBe(false);
    });

    test('a reception the plan never expressed mints an observed ' +
        'arrow on the returned graph', () => {
        // s3 emits mystery.ping; s1 latches it — no consumer in OPG.
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's3', name: 'S3', role: 'searcher',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 500} RUNNING ghost 1 ` +
                        'EMIT emit mystery.ping id=z1',
                ],
            },
            {
                unit: 's1', name: 'S1', role: 'scout',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 800} RUNNING drop 1 ` +
                        'EVENT_IN event mystery.ping id=z1 src=s3',
                ],
            },
        ], RUN, 'sar'), OPG);
        const j = fn_collabTimes(COLLAB, g);
        const m = j.graph?.messages.find(
            (c) => c.event === 'mystery.ping');
        expect(m).toBeDefined();
        expect(m!.from).toBe('searcher');
        expect(m!.to).toBe('scout');
        expect(j.times[m!.id]).toBe(T0 + 800);
        expect(j.firedBy[m!.id]).toBe('s3');
        // the drawn arrow is not duplicated as an extra row
        expect(j.extra.some((e) => e.event === 'mystery.ping'))
            .toBe(false);
    });

    test('an addressed send with no proven receiver stays an extra — ' +
        'no arrow is minted', () => {
        const s = fn_live();
        s.fn_noteEvent({
            senderID: 's1', receivedAt: T0 + 850,
            entry: {
                v: 1, src: 's1', run: RUN, n: 'ev.free',
                id: 'e11', t: T0 + 850,
            },
        });
        const g = fn_runGraph(s.fn_run(RUN)!, OPG);
        const j = fn_collabTimes(COLLAB, g);
        // the only minted arrow is s3's response to drop.ready
        expect(j.graph!.messages.filter((m) => m.id.startsWith('o'))
            .map((m) => [m.kind, m.event])).toEqual([['response', 'drop.ready']]);
        expect(j.extra.some((e) => e.event === 'ev.free' &&
            e.to === '@fleet')).toBe(true);
    });

    test('a delivery into an unplanned consumer is an extra, not a ' +
        'matched message', () => {
        const s = fn_live();
        // s3 runs 'ghost' — a mission the plan never heard of — and its
        // gate releases on mystery.ping
        s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
            st: 'RUNNING', mis: 'ghost', mst: 'ACTIVE', step: 'gx', seq: 3,
            wait: { step: 'gx', event: 'mystery.ping', since: 0 },
        }), T0 + 830, T0 + 830);
        s.fn_noteEvent({
            senderID: 's1', receivedAt: T0 + 850,
            entry: { v: 1, src: 's1', run: RUN, n: 'mystery.ping', id: 'zz', t: T0 + 850 },
        });
        s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
            st: 'RUNNING', mis: 'ghost', mst: 'ACTIVE', step: 'w', seq: 4,
            rel: { st: 'gx', by: 'mystery.ping', id: 'zz', src: 's1', t: T0 + 860 },
        }), T0 + 860, T0 + 860);
        const g = fn_runGraph(s.fn_run(RUN)!, OPG);
        const j = fn_collabTimes(COLLAB, g);
        const x = j.extra.filter((e) => e.event === 'mystery.ping');
        expect(x.length >= 1).toBe(true);
        expect(x[0].to).toBe('searcher');
        // and no static message claimed it
        const m = fn_delivery('drop.ready');
        expect(j.times[m!.id]).toBe(T0 + 800);
    });
});

/* ------------------------------------------------- observed only -- */

describe('collabRun — observed-only (no plan)', () => {
    test('fn_collabFromRun numbers fired edges in received order and ' +
        'groups actors by role', () => {
        const g = fn_runGraph(fn_live().fn_run(RUN)!, null);
        const o = fn_collabFromRun(g);
        // the fired edge + the receiver's response back to its source
        expect(o.graph.messages.length).toBe(2);
        expect(o.graph.messages[0].num).toBe('1');
        expect(o.graph.messages[0].from).toBe('scout');
        expect(o.graph.messages[0].to).toBe('searcher');
        expect(o.graph.messages[0].event).toBe('drop.ready');
        expect(o.times[o.graph.messages[0].id]).toBe(T0 + 800);
        expect(o.units.scout).toEqual(['s1']);
        expect(o.units.searcher).toEqual(['s3']);
        const r = o.graph.messages[1];
        expect(r.kind).toBe('response');
        expect(r.from).toBe('searcher');
        expect(r.to).toBe('scout');
        expect(r.event).toBe('drop.ready');
        expect(o.firedBy[r.id]).toBe('s3');
        const roles = o.graph.actors.filter((a) => a.kind === 'role')
            .map((a) => a.id);
        expect(roles).toContain('scout');
        expect(roles).toContain('searcher');
    });

    test('a grey producer renders as "@unknown"', () => {
        const g = fn_grey();
        const o = fn_collabFromRun(g);
        const m = o.graph.messages.find((c) => c.event === 'drop.ready');
        expect(m).toBeDefined();
        expect(m!.from).toBe(COLLAB_ACTOR_UNKNOWN);
        expect(o.graph.actors.some((a) => a.id === COLLAB_ACTOR_UNKNOWN))
            .toBe(true);
    });

    test('a broadcast emit with no proven receiver draws an @fleet ' +
        'arrow; a released broadcast stays a single arrow', () => {
        const s = fn_live();
        s.fn_noteEvent({
            senderID: 's1', receivedAt: T0 + 850,
            entry: {
                v: 1, src: 's1', run: RUN, n: 'ev.free',
                id: 'e11', t: T0 + 850,
            },
        });
        const g = fn_runGraph(s.fn_run(RUN)!, null);
        const o = fn_collabFromRun(g);
        expect(o.graph.messages.filter((c) => c.kind !== 'response').length)
            .toBe(2);
        const m = o.graph.messages.find((c) => c.event === 'ev.free');
        expect(m).toBeDefined();
        expect(m!.from).toBe('scout');
        expect(m!.to).toBe('@fleet');
        expect(o.graph.actors.some((a) => a.id === '@fleet')).toBe(true);
        // drop.ready's broadcast send is subsumed by its proven release
        expect(o.graph.messages.filter((c) => c.event === 'drop.ready' &&
            c.kind !== 'response').length).toBe(1);
    });

    test('an addressed emit draws a direct arrow to the target role',
        () => {
            const s = fn_live();
            s.fn_noteEvent({
                senderID: 's1', receivedAt: T0 + 850,
                entry: {
                    v: 1, src: 's1', run: RUN, n: 'ev.direct',
                    id: 'e12', t: T0 + 850, tgt: 's3',
                },
            });
            const g = fn_runGraph(s.fn_run(RUN)!, null);
            const o = fn_collabFromRun(g);
            const m = o.graph.messages.find((c) => c.event === 'ev.direct');
            expect(m).toBeDefined();
            expect(m!.from).toBe('scout');
            expect(m!.to).toBe('searcher');
            expect(o.firedBy[m!.id]).toBe('s1');
        });

    test('repeated sends of one event collapse into a single counted ' +
        'arrow timed at the latest send', () => {
        const s = fn_live();
        for (let i = 0; i < 3; ++i) {
            s.fn_noteEvent({
                senderID: 's1', receivedAt: T0 + 850 + i * 1000,
                entry: {
                    v: 1, src: 's1', run: RUN, n: 'sdr.signal',
                    id: `es${i}`, t: T0 + 850 + i * 1000,
                },
            });
        }
        const g = fn_runGraph(s.fn_run(RUN)!, null);
        const o = fn_collabFromRun(g);
        const hits = o.graph.messages.filter(
            (c) => c.event === 'sdr.signal');
        expect(hits.length).toBe(1);
        expect(hits[0].count).toBe(3);
        expect(hits[0].to).toBe('@fleet');
        expect(o.times[hits[0].id]).toBe(T0 + 2850);
        // the cursor view counts only sends it has reached
        const cut = fn_collabFromRun(fn_runGraphAt(g, T0 + 1850));
        const early = cut.graph.messages.find(
            (c) => c.event === 'sdr.signal');
        expect(early).toBeDefined();
        expect(early!.count).toBe(2);
        expect(cut.times[early!.id]).toBe(T0 + 1850);
    });

    test('a replay EVENT_IN sighting draws the proven receiver arrow ' +
        'and subsumes the broadcast send', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', name: 'S1', role: 'scout',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 500} RUNNING drop 1 EMIT emit drop.ready id=e9`,
                ],
            },
            {
                unit: 's3', name: 'S3', role: 'searcher',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 800} RUNNING serve 1 ` +
                        'EVENT_IN event drop.ready id=e9 src=s1',
                ],
            },
        ], RUN, 'sar'), null);
        const d = (g.deliveries ?? []).find((x) => x.env === 'e9' &&
            x.via === 'received');
        expect(d).toBeDefined();
        expect(d!.src).toBe('s1');
        expect(d!.dst).toBe('s3');
        const o = fn_collabFromRun(g);
        const m = o.graph.messages.find((c) => c.event === 'drop.ready');
        expect(m).toBeDefined();
        expect(m!.from).toBe('scout');
        expect(m!.to).toBe('searcher');
        expect(o.graph.messages.filter((c) => c.to === '@fleet').length)
            .toBe(0);
    });

    test('a replay EVENT_IN "(from X)" sighting (no src= token) also ' +
        'draws the proven receiver arrow', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's1', name: 'S1', role: 'scout',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 500} RUNNING drop 1 EMIT emit drop.ready id=e9`,
                ],
            },
            {
                unit: 's3', name: 'S3', role: 'searcher',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 800} RUNNING serve 1 ` +
                        'EVENT_IN event drop.ready latched (from s1)',
                ],
            },
        ], RUN, 'sar'), null);
        const d = (g.deliveries ?? []).find((x) => x.via === 'received');
        expect(d).toBeDefined();
        expect(d!.src).toBe('s1');
        expect(d!.dst).toBe('s3');
        const o = fn_collabFromRun(g);
        const m = o.graph.messages.find((c) => c.event === 'drop.ready' &&
            c.to === 'searcher');
        expect(m).toBeDefined();
        expect(m!.from).toBe('scout');
    });

    test('a "(from self)" EVENT_IN — the unit\'s own world-model — ' +
        'draws from @wm, not a bogus unit:self actor', () => {
        const g = fn_runGraphReplay(fn_mergeReplay([
            {
                unit: 's3', name: 'S3', role: 'searcher',
                lines: [
                    `${T0} READY - - RUN boot`,
                    `${T0 + 800} RUNNING orbit 1 ` +
                        'EVENT_IN event sys.target_new latched (from self)',
                    `${T0 + 800} RUNNING orbit 1 ` +
                        'TRIGGER sys.target_new -> mission orbit src=self',
                ],
            },
        ], RUN, 'sar'), null);
        const o = fn_collabFromRun(g);
        const m = o.graph.messages.find((c) => c.event === 'sys.target_new' &&
            c.to === 'searcher');
        expect(m).toBeDefined();
        expect(m!.from).toBe('@wm');
        expect(o.graph.actors.some((a) => a.id === 'unit:self'))
            .toBe(false);
    });
});

/* ------------------------------------------------------ cursor ----- */

describe('collabRun — cursor + pause', () => {
    test('the cursor view hides deliveries past the cut (live never ' +
        'renders beyond now)', () => {
        const s = fn_live();
        // a second event after the cut
        s.fn_noteEvent({
            senderID: 's1', receivedAt: T0 + 5000,
            entry: { v: 1, src: 's1', run: RUN, n: 'ev.hi', id: 'e10', t: T0 + 5000 },
        });
        s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
            st: 'RUNNING', mis: 'track', mst: 'ACTIVE', step: 'w', seq: 4,
            rel: { st: '', by: 'ev.hi', id: 'e10', src: 's1', t: T0 + 5100 },
        }), T0 + 5100, T0 + 5100);
        const full = fn_runGraph(s.fn_run(RUN)!, OPG);
        const cut = fn_runGraphAt(full, T0 + 1000);
        const j = fn_collabTimes(COLLAB, cut);
        const early = fn_delivery('drop.ready');
        const late = COLLAB.messages.find((m) => m.event === 'ev.hi' &&
            m.op_to === 'searcher/track');
        expect(early).toBeDefined();
        expect(late).toBeDefined();
        expect(j.times[early!.id]).toBe(T0 + 800);
        expect(j.times[late!.id]).toBe(null);
    });

    test('a frozen cursor buffers events; the jump-to-now shows them ' +
        'already formed (pause/resume)', () => {
        const s = fn_live();
        s.fn_noteEvent({
            senderID: 's1', receivedAt: T0 + 5000,
            entry: { v: 1, src: 's1', run: RUN, n: 'ev.hi', id: 'e10', t: T0 + 5000 },
        });
        s.fn_noteStatus('s3', fn_sv('s3', 'searcher', {
            st: 'RUNNING', mis: 'track', mst: 'ACTIVE', step: 'w', seq: 4,
            rel: { st: '', by: 'ev.hi', id: 'e10', src: 's1', t: T0 + 5100 },
        }), T0 + 5100, T0 + 5100);
        const full = fn_runGraph(s.fn_run(RUN)!, OPG);
        // paused at T0+1000 — buffered events stay hidden
        const paused = fn_collabTimes(COLLAB, fn_runGraphAt(full, T0 + 1000));
        const evHi = COLLAB.messages.find((m) => m.event === 'ev.hi' &&
            m.op_to === 'searcher/track');
        expect(evHi).toBeDefined();
        expect(paused.times[evHi!.id]).toBe(null);
        // resume = the cursor jumps to now; the buffered delivery is
        // already formed (no animation past the frozen point)
        const resumed = fn_collabTimes(COLLAB, full);
        expect(resumed.times[evHi!.id]).toBe(T0 + 5100);
    });
});

/* ------------------------------------------------------ deltas ----- */

describe('collabRun — plan deltas', () => {
    test('observed minus (T0 + plan ms); null when either side is ' +
        'missing', () => {
        const g = fn_runGraph(fn_live().fn_run(RUN)!, OPG);
        const j = fn_collabTimes(COLLAB, g);
        const m = fn_delivery('drop.ready')!;
        const plan = { [m.id]: 200 };
        const d = fn_collabDeltas(j.times, plan, T0);
        expect(d[m.id]).toBe((T0 + 800) - (T0 + 200));
        const none = fn_collabDeltas(j.times, plan, null);
        expect(none[m.id]).toBe(null);
    });
});
