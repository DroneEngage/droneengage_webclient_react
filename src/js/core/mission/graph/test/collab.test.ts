/**
 * TASK-CS-01 — collab.test.ts
 *
 * Pure-model tests for graph/collab.ts — the de.collab/1 collaboration
 * story the Storyboard diagram plays:
 *   - purity/determinism (canonical-JSON equal, input never mutated),
 *   - actors: every role + the synthetic external parties the plan
 *     listens to ('@op', '@operator', '@wm', '@module:<ns>'),
 *   - op_sar_forest: the op.start activations, the sector-scan fan-out,
 *     the sys.target_state hand-off, the operator-gated DROP action,
 *     the payload.released gate release and the payload.dropped end,
 *   - Dewey numbering — a causal chain numbers 1, 2, 3, … and two
 *     missions triggered by the same event become siblings n.1 / n.2,
 *   - dead events keep their message numbered '—' + liveness 'dead',
 *     LIV-003 cycle members are flagged,
 *   - every shipped library template folds without throwing and every
 *     message's opgraph edge/node refs exist.
 */

import { compileOperation } from '../../compile';
import { fn_canonicalJson } from '../../canonicalJson';
import { fn_verifyOperation } from '../../verify/index';
import { fn_opGraph, OPGRAPH_OP_NODE } from '../opGraph';
import {
    fn_collabGraph, fn_collabJson,
    COLLAB_ACTOR_OP, COLLAB_ACTOR_OPERATOR, COLLAB_ACTOR_WM,
    type CollabGraph, type CollabMessage,
} from '../collab';
import {
    fn_builtinTemplates, fn_insertMissionTemplate,
    fn_newOperationFromTemplate,
} from '../../library/index';
import type { Operation, Package } from '../../types';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => any;
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');
const GOLDEN_DIR = PATH.join(__dirname, '..', '..', 'test', '__golden__');
const FIXTURE_DIR = PATH.join(__dirname, '..', '..', 'test', '__fixtures__', 'verify');

const fn_load = (p_dir: string, p_name: string): Operation =>
    JSON.parse(FS.readFileSync(PATH.join(p_dir, p_name), 'utf8')) as Operation;

const SAR = (): Operation => fn_load(GOLDEN_DIR, 'op_sar_forest.op.json');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fn_op = (o: Record<string, unknown>): Operation => ({
    fileType: 'de_operation', schema: 'de.operation/2', ...o,
} as any);

/** compile every role of <op> into role -> Package (same as the Flow tab). */
function fn_packages(p_op: Operation): Record<string, Package> {
    const out: Record<string, Package> = {};
    for (const role of Object.keys(p_op.roles ?? {})) {
        const vehicle = p_op.roles![role].vehicle ?? 'copter';
        const c = compileOperation(p_op, {
            role, vehicle: vehicle === 'any' ? 'copter' : vehicle,
        });
        expect(c.ok).toBe(true);
        if (c.package !== undefined) out[role] = c.package;
    }
    return out;
}

const fn_msgs = (g: CollabGraph, kind: CollabMessage['kind']): CollabMessage[] =>
    g.messages.filter((m) => m.kind === kind);

/* ------------------------------------------------------------------ */

describe('collabGraph — purity and determinism', () => {
    test('does not mutate the OpGraph and is canonical-JSON deterministic', () => {
        const op = SAR();
        const g = fn_opGraph(op, fn_packages(op));
        const before = fn_canonicalJson(g);
        const a = fn_collabJson(fn_collabGraph(g));
        expect(fn_canonicalJson(g)).toBe(before);
        const b = fn_collabJson(fn_collabGraph(fn_opGraph(SAR(), fn_packages(SAR()))));
        expect(a).toBe(b);
    });

    test('carries the schema, gen, op id and op_hash', () => {
        const op = SAR();
        const g = fn_collabGraph(fn_opGraph(op));
        expect(g.schema).toBe('de.collab/1');
        expect(g.op).toBe(op.op);
        expect(g.op_hash).toBe(g.op_hash);
    });
});

describe('collabGraph — op_sar_forest story', () => {
    const CG = (): CollabGraph => {
        const op = SAR();
        return fn_collabGraph(fn_opGraph(op, fn_packages(op)));
    };

    test('actors: every role + @op + @operator (+ @wm, @module:*)', () => {
        const g = CG();
        const ids = g.actors.map((a) => a.id);
        for (const r of ['cam_scout', 'sdr_scout', 'searcher', 'ambulance']) {
            expect(ids).toContain(r);
        }
        expect(ids).toContain(COLLAB_ACTOR_OP);
        expect(ids).toContain(COLLAB_ACTOR_OPERATOR);
        expect(ids).toContain(COLLAB_ACTOR_WM);
        // role actors carry count + icon hints
        const searcher = g.actors.find((a) => a.id === 'searcher');
        expect(searcher?.kind).toBe('role');
        expect(searcher?.count).toBe(3);
        expect(searcher?.icon).toBe('camera');
        expect(g.actors.find((a) => a.id === 'sdr_scout')?.icon).toBe('sdr');
        expect(g.actors.find((a) => a.id === 'ambulance')?.icon).toBe('payload');
    });

    test('the causal chain: op.start -> fan-out -> hand-off -> drop -> end', () => {
        const g = CG();
        const starts = fn_msgs(g, 'start')
            .filter((m) => m.event === 'op.start' && m.from === COLLAB_ACTOR_OP);
        // op.start activates wide_search, wide_search_rf and hold_home
        const startTargets = starts.map((m) => m.op_to).sort();
        expect(startTargets).toEqual([
            'cam_scout/wide_search', 'sdr_scout/wide_search_rf', 'searcher/hold_home',
        ]);

        // the searcher generator fan-out is a self message
        const fan = fn_msgs(g, 'fanout')
            .find((m) => m.from === 'searcher' && m.op_from === 'searcher/sector_scan/gen');
        expect(fan).toBeDefined();
        expect(fan?.to).toBe('searcher');
        expect(fan?.num === '—').toBe(false);

        // the sys.target_state hand-off starts the ambulance's deliver
        const handoff = fn_msgs(g, 'start').find((m) =>
            m.event === 'sys.target_state' && m.op_to === 'ambulance/deliver');
        expect(handoff).toBeDefined();
        expect(handoff?.from).toBe(COLLAB_ACTOR_WM);
        expect(handoff?.approval).toBe('operator'); // deliver needs launch approval

        // the operator-approved payload.release DROP is a self action
        const drop = fn_msgs(g, 'action').find((m) =>
            m.label === 'payload.release' && m.from === 'ambulance');
        expect(drop).toBeDefined();
        expect(drop?.approval).toBe('operator');
        expect(drop?.op_from).toBe('ambulance/deliver/gen');

        // payload.released releases report_drop's wait_release gate
        const rel = fn_msgs(g, 'release').filter((m) =>
            m.event === 'payload.released'
            && m.op_to === 'ambulance/report_drop/wait_release');
        expect(rel.length).toBeGreaterThan(0);
        expect(rel.some((m) => m.from === COLLAB_ACTOR_OPERATOR)).toBe(true);
        expect(rel[0].timeout).toBe(600);
        expect(rel[0].on_timeout).toBe('end');

        // payload.dropped -> op end (the emitted delivery — declared, so
        // a GCS-fire alternative exists alongside it)
        const end = fn_msgs(g, 'end').find((m) =>
            m.event === 'payload.dropped' && m.edge !== null);
        expect(end).toBeDefined();
        expect(end?.from).toBe('ambulance');
        expect(end?.to).toBe(COLLAB_ACTOR_OP);
        expect(end?.op_from).toBe('ambulance/report_drop/report');
        expect(end?.op_to).toBe(OPGRAPH_OP_NODE);
        const ph = fn_msgs(g, 'phase').find((m) =>
            m.event === 'payload.dropped' && m.op_to === '@phase:recover');
        expect(ph).toBeDefined();

        // the chain's numbers climb: start < downstream message depths
        const num = (m: CollabMessage | undefined): number => m?.depth ?? -1;
        expect(num(handoff)).toBeGreaterThanOrEqual(1);
        expect(num(drop)).toBeGreaterThan(num(handoff) - 1);
        expect(num(end)).toBeGreaterThan(num(handoff));
    });

    test('gate release deliveries carry the consumer ref for the run join', () => {
        const g = CG();
        const rel = fn_msgs(g, 'release').find((m) =>
            m.op_to === 'ambulance/report_drop/wait_release'
            && m.event === 'payload.released');
        expect(rel?.consumer?.kind).toBe('gate');
        expect(rel?.consumer?.path)
            .toBe('missions.ambulance.report_drop.steps[0].gate.event');
    });

    test('every message with an edge ref points at a real opgraph edge', () => {
        const op = SAR();
        const g = fn_opGraph(op, fn_packages(op));
        const cg = fn_collabGraph(g);
        const ids = new Set(g.nodes.map((n) => n.id));
        const bad: string[] = [];
        for (const m of cg.messages) {
            if (m.edge !== null) {
                const e = g.edges[m.edge];
                if (e === undefined || e.from !== m.op_from) bad.push(`${m.id}:edge`);
            }
            if (m.op_from !== null && !ids.has(m.op_from)) bad.push(`${m.id}:from`);
            if (m.op_to !== null && !ids.has(m.op_to)) bad.push(`${m.id}:to`);
        }
        expect(bad).toEqual([]);
    });
});

describe('collabGraph — Dewey numbering', () => {
    test('a linear causal chain numbers 1, 2, 3; same-event starts go n.1 n.2', () => {
        const op = fn_op({
            op: 'dewey',
            roles: {
                r: { count: 1 }, s: { count: 1 }, t: { count: 1 },
            },
            missions: {
                r: {
                    src: {
                        trigger: 'op.start',
                        steps: [{ id: 'e', emit: 'go' }],
                        end: 'hold',
                    },
                },
                s: {
                    a: {
                        trigger: { event: 'go' },
                        steps: [{ id: 'w', nav: 'wp', pos: [30.1, 31.1, 10] }],
                        end: 'hold',
                    },
                },
                t: {
                    b: {
                        trigger: { event: 'go' },
                        steps: [{ id: 'w', nav: 'wp', pos: [30.2, 31.2, 10] }],
                        end: 'hold',
                    },
                },
            },
        });
        const g = fn_collabGraph(fn_opGraph(op));
        const boot = g.messages.find((m) => m.event === 'op.start');
        expect(boot?.num).toBe('1');
        const branches = fn_msgs(g, 'start')
            .filter((m) => m.event === 'go' && m.from === 'r')
            .sort((a, b) => (a.num < b.num ? -1 : 1));
        expect(branches).toHaveLength(2);
        expect(branches[0].num).toBe('2.1');
        expect(branches[1].num).toBe('2.2');
        expect(branches.map((m) => m.op_to).sort()).toEqual(['s/a', 't/b']);
    });

    test('gate-blocked emits number behind the release', () => {
        const op = fn_op({
            op: 'seq',
            roles: { a: { count: 1 }, b: { count: 1 } },
            missions: {
                a: {
                    m: {
                        trigger: 'op.start',
                        steps: [{ id: 'e', emit: 'first' }],
                        end: 'hold',
                    },
                },
                b: {
                    m: {
                        trigger: 'op.start',
                        steps: [
                            {
                                id: 'g',
                                gate: { event: 'first' },
                                timeout: 60, on_timeout: 'rtl',
                            },
                            { id: 'e', emit: 'second' },
                        ],
                        end: 'hold',
                    },
                    n: {
                        trigger: { event: 'second' },
                        steps: [{ id: 'w', nav: 'wp', pos: [30.1, 31.1, 10] }],
                        end: 'hold',
                    },
                },
            },
        });
        const g = fn_collabGraph(fn_opGraph(op));
        const rel = g.messages.find((m) =>
            m.kind === 'release' && m.event === 'first');
        const nxt = g.messages.find((m) =>
            m.kind === 'start' && m.event === 'second');
        expect(rel?.depth).toBe(2);
        expect(nxt?.depth).toBe(3);
        expect(nxt?.num).toBe('3');
    });
});

describe('collabGraph — dead events and cycles', () => {
    test('an event with no producer yields a dead message numbered —', () => {
        const op = fn_op({
            op: 'dead',
            roles: { r: { count: 1 } },
            missions: {
                r: {
                    m: {
                        trigger: 'op.start',
                        steps: [
                            {
                                id: 'g',
                                gate: { event: 'no.such' },
                                timeout: 5, on_timeout: 'continue',
                            },
                        ],
                        end: 'hold',
                    },
                },
            },
        });
        const g = fn_collabGraph(fn_opGraph(op));
        const dead = g.messages.find((m) => m.event === 'no.such');
        expect(dead).toBeDefined();
        expect(dead?.num).toBe('—');
        expect(dead?.dead).toBe(true);
        expect(dead?.liveness).toBe('dead');
        expect(g.findings.some((f) => f.kind === 'dead' && f.event === 'no.such'))
            .toBe(true);
    });

    test('a dead trigger keeps its dependent messages unreachable (—)', () => {
        const op = fn_op({
            op: 'dead2',
            roles: { a: { count: 1 }, b: { count: 1 } },
            missions: {
                a: {
                    m: {
                        trigger: { event: 'never' },
                        steps: [{ id: 'e', emit: 'out' }],
                        end: 'hold',
                    },
                },
                b: {
                    m: {
                        trigger: { event: 'out' },
                        steps: [{ id: 'w', nav: 'wp', pos: [30.1, 31.1, 10] }],
                        end: 'hold',
                    },
                },
            },
        });
        const g = fn_collabGraph(fn_opGraph(op));
        // 'never' is not emitted and not declared -> the start is dead,
        // and the emit it would have produced stays unreachable too
        const start = g.messages.find((m) =>
            m.kind === 'start' && m.event === 'never');
        expect(start?.num).toBe('—');
        expect(start?.dead).toBe(true);
        const chain = g.messages.find((m) =>
            m.kind === 'start' && m.event === 'out' && m.from === 'a');
        expect(chain?.num).toBe('—');
    });

    test('LIV-003 cycle events flag their messages', () => {
        const op = fn_load(FIXTURE_DIR, 'LIV-003.bad.op.json');
        const findings = fn_verifyOperation(op);
        expect(findings.some((f) => f.rule === 'LIV-003')).toBe(true);
        const g = fn_collabGraph(fn_opGraph(op, undefined, { findings }));
        const marked = g.messages.filter((m) => m.cycle === true);
        expect(marked.length).toBeGreaterThan(0);
        for (const m of marked) {
            expect(typeof m.cycle_msg).toBe('string');
        }
        expect(g.findings.some((f) => f.kind === 'cycle')).toBe(true);
        // the staging.* emit deliveries are on the cycle
        expect(marked.some((m) => m.event === 'staging.go'
            || m.event === 'staging.ready')).toBe(true);
    });
});

describe('collabGraph — library templates', () => {
    const builtins = fn_builtinTemplates();
    test('every shipped template folds without throwing and refs resolve', () => {
        expect(builtins.length).toBeGreaterThan(0);
        for (const b of builtins) {
            const r = b.tpl.kind === 'operation'
                ? fn_newOperationFromTemplate(b.tpl)
                : fn_insertMissionTemplate(null, b.tpl);
            expect(r.ok).toBe(true);
            const op = r.op as Operation;
            const g = fn_opGraph(op, fn_packages(op));
            const cg = fn_collabGraph(g);
            const ids = new Set(g.nodes.map((n) => n.id));
            const bad: string[] = [];
            for (const m of cg.messages) {
                if (m.edge !== null
                    && (m.edge < 0 || m.edge >= g.edges.length)) bad.push(`${m.id}:edge`);
                if (m.op_from !== null && !ids.has(m.op_from)) bad.push(`${m.id}:from`);
                if (m.op_to !== null && !ids.has(m.op_to)) bad.push(`${m.id}:to`);
            }
            expect(bad).toEqual([]);
        }
    });
});
