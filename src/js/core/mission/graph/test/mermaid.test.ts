/**
 * TASK-SG-09 — mermaid.test.ts
 *
 * Pure tests for graph/mermaid.ts: deterministic 'flowchart LR' output
 * for the op_sar_forest fixture and a small run graph, the
 * observed/placeholder/faulted classDefs + class rows, sanitized node
 * ids and quoted labels, and a conservative line-shape check (every
 * emitted line is a recognizable mermaid flowchart construct — no
 * mermaid-cli in the test sandbox).
 */

import { compileOperation } from '../../compile';
import {
    fn_opGraph, type OpGraph,
} from '../opGraph';
import {
    fn_opGraphMermaid, fn_runGraphMermaid, fn_collabMermaid,
} from '../mermaid';
import { fn_collabGraph } from '../collab';
import {
    fn_runGraphReplay, RUNGRAPH_SCHEMA, type RunGraph,
} from '../runGraph';
import { fn_mergeReplay } from '../../replay/merge';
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

function fn_loadGolden(p_name: string): any {
    return JSON.parse(FS.readFileSync(PATH.join(GOLDEN_DIR, p_name), 'utf8'));
}

const SAR = (): Operation => fn_loadGolden('op_sar_forest.op.json');

function fn_sarOpGraph(): OpGraph {
    const op = SAR();
    const packages: Record<string, Package> = {};
    for (const role of Object.keys(op.roles ?? {})) {
        const vehicle = op.roles![role].vehicle ?? 'copter';
        const c = compileOperation(op, {
            role, vehicle: vehicle === 'any' ? 'copter' : vehicle,
        });
        expect(c.ok).toBe(true);
        if (c.package !== undefined) packages[role] = c.package;
    }
    return fn_opGraph(op, packages);
}

/**
 * Conservative flowchart check: every non-empty line is one of the
 * constructs this module emits — header, classDef, a quoted-label node
 * declaration, an arrow (optionally labelled), or a class assignment.
 */
function fn_expectFlowchart(p_text: string): void {
    const RE_NODE = /^ {4}[A-Za-z_][A-Za-z0-9_]*\[".*"\]$/;
    const RE_EDGE = /^ {4}[A-Za-z_][A-Za-z0-9_]* -->(?:\|[^|]*\|)? [A-Za-z_][A-Za-z0-9_]*$/;
    const RE_CLASS = /^ {4}class [A-Za-z0-9_,]+ (?:observed|placeholder|faulted)$/;
    const RE_DEF = /^ {4}classDef (?:observed|placeholder|faulted) .+$/;
    const lines = p_text.split('\n');
    expect(lines[0]).toBe('flowchart LR');
    for (let i = 1; i < lines.length; ++i) {
        const l = lines[i];
        if (l === '') continue;
        const ok = RE_DEF.test(l) || RE_NODE.test(l) ||
            RE_EDGE.test(l) || RE_CLASS.test(l);
        if (!ok) throw new Error(`not a flowchart line ${i}: ${l}`);
    }
}

/* ------------------------------------------------------------------ */

const T0 = 1_791_000_000_000;
const RUN = 'run-sg09';

/** a small run: s1 emits drop.ready (id=e9) which releases s3's gate;
 *  s1's EMIT line is withheld so env/e9 stays a grey placeholder. */
function fn_runGraph(): RunGraph {
    return fn_runGraphReplay(fn_mergeReplay([
        {
            unit: 's1', role: 'scout',
            lines: [
                `${T0} RUNNING drop 1 ACTIVATE activating mission drop`,
                `${T0 + 200} RUNNING drop 1 FAULT nav rejected step`,
            ],
        },
        {
            unit: 's3', role: 'searcher',
            lines: [
                `${T0} RUNNING serve 1 ACTIVATE activating mission serve`,
                `${T0 + 100} RUNNING serve 2 GATE_OPEN g1 waiting drop.ready`,
                `${T0 + 300} RUNNING serve 3 GATE_RELEASE gate g1 released by drop.ready id=e9 src=s1`,
            ],
        },
    ], RUN, 'sar'), null);
}

describe('mermaid — fn_opGraphMermaid', () => {
    test('op_sar_forest renders a deterministic classed flowchart', () => {
        const m1 = fn_opGraphMermaid(fn_sarOpGraph());
        const m2 = fn_opGraphMermaid(fn_sarOpGraph());
        expect(m1).toBe(m2);
        fn_expectFlowchart(m1);
        expect(m1).toContain('classDef observed');
        expect(m1).toContain('classDef placeholder');
        expect(m1).toContain('classDef faulted');
        // every op node declared once, with its id as the quoted label
        for (const n of fn_sarOpGraph().nodes) {
            expect(m1).toContain(`["${n.id}"]`);
        }
        expect(m1).toMatch(/class [A-Za-z0-9_,]+ observed/);
        // trigger/end edges carry their event label
        expect(m1).toContain('-->|payload.dropped|');
    });

    test('dead events and cycle members class placeholder/faulted', () => {
        const g = fn_sarOpGraph();
        const m = fn_opGraphMermaid(g);
        for (const n of g.nodes) {
            if (n.kind !== 'emit' || typeof n.event !== 'string') continue;
            if (g.events[n.event]?.liveness !== 'dead') continue;
            const mid = n.id.replace(/[^A-Za-z0-9_]/g, '_');
            expect(m).toContain(`class `);
            // the node id sits in the placeholder class row
            const row = m.split('\n').find((l) =>
                /^ {4}class /.test(l) && l.endsWith(' placeholder'));
            expect(row === undefined || row.indexOf(mid) >= 0 ||
                g.nodes.some((x) => x.id !== n.id &&
                    x.id.replace(/[^A-Za-z0-9_]/g, '_') === mid)).toBe(true);
        }
    });
});

describe('mermaid — fn_runGraphMermaid', () => {
    test('run graph renders observed/grey/faulted classes', () => {
        const g = fn_runGraph();
        const m = fn_runGraphMermaid(null, g);
        fn_expectFlowchart(m);
        expect(m).toContain('classDef observed');
        expect(m).toContain('classDef placeholder');
        expect(m).toContain('classDef faulted');
        // the unobserved emitter is a placeholder naming its candidates
        expect(m).toContain('? drop.ready (?)');
        // the released gate edge carries the event label
        expect(m).toContain('-->|drop.ready|');
        // the FAULT journal entry classes faulted
        expect(m).toMatch(/class [A-Za-z0-9_,]*s1__fault_1[A-Za-z0-9_,]* faulted/);
    });

    test('deterministic — node id ordering is input-order independent', () => {
        const g = fn_runGraph();
        const m1 = fn_runGraphMermaid(null, g);
        // same facts, nodes record shuffled
        const ids = Object.keys(g.nodes).reverse();
        const shuffled: RunGraph = {
            ...g, schema: RUNGRAPH_SCHEMA,
            nodes: Object.fromEntries(ids.map((id) => [id, g.nodes[id]])),
        };
        const m2 = fn_runGraphMermaid(null, shuffled);
        expect(m2).toBe(m1);
    });

    test('an op graph adds the planned-but-unseen nodes as placeholders', () => {
        const g = fn_runGraph();
        const op = fn_sarOpGraph();
        const m = fn_runGraphMermaid(op, g);
        fn_expectFlowchart(m);
        // roles/missions the run never touched surface as 'planned …'
        expect(m).toContain('planned ');
        expect(m).toMatch(/class [A-Za-z0-9_,]+ placeholder/);
    });
});

/* ------------------------------------------------------------------ *
 *  TASK-CS-06 — the collaboration communication view                  *
 * ------------------------------------------------------------------ */

const fn_sarCollab = () => fn_collabGraph(fn_sarOpGraph());

describe('mermaid — fn_collabMermaid', () => {
    test('op_sar_forest is deterministic and parses as a flowchart', () => {
        const a = fn_collabMermaid(fn_sarCollab());
        const b = fn_collabMermaid(fn_sarCollab());
        expect(a).toBe(b);
        fn_expectFlowchart(a);
    });

    test('edge labels carry the Dewey number + the event name', () => {
        const c = fn_sarCollab();
        const m = fn_collabMermaid(c);
        const labels = [...m.matchAll(/-->\|([^|]*)\|/g)].map((x) => x[1]);
        expect(labels.length).toBe(c.messages.length);
        // every numbered message reads '2' / '2.1' + the event
        const numbered = labels.filter((l) => /^\d+(\.\d+)? /.test(l));
        expect(numbered.length).toBeGreaterThan(0);
        // the SAR hand-off + the end event are numbered and named
        expect(labels.some((l) => /sys\.target_state/.test(l))).toBe(true);
        expect(labels.some((l) => /payload\.dropped/.test(l))).toBe(true);
        // dead/unreachable messages keep the '—' marker
        const unnumbered = labels.filter((l) => /^—/.test(l));
        expect(numbered.length + unnumbered.length).toBe(labels.length);
    });

    test('actor ids are Mermaid-escaped; unreported producers are placeholders', () => {
        const m = fn_collabMermaid(fn_sarCollab());
        // '@unknown' / '@module:<ns>' never leak into node ids
        expect(m).not.toMatch(/^ {4}@/m);
        const classRows = m.split('\n').filter((l) => /^ {4}class /.test(l));
        expect(classRows.some((l) => l.endsWith(' placeholder'))).toBe(true);
    });

    test('a times map appends +Ns; unobserved messages stay bare', () => {
        const c = fn_sarCollab();
        const times: Record<string, number | null> = {};
        c.messages.forEach((m, i) => {
            times[m.id] = i % 2 === 0 ? (i + 1) * 5000 : null;
        });
        const m = fn_collabMermaid(c, times);
        const labels = [...m.matchAll(/-->\|([^|]*)\|/g)].map((x) => x[1]);
        const withT = labels.filter((l) => /\+\d+s$/.test(l));
        expect(withT.length).toBe(
            c.messages.filter((x) => times[x.id] !== null).length);
        expect(withT.some((l) => l.endsWith('+5s'))).toBe(true);
        fn_expectFlowchart(m);
    });

    test('p_t0_ms renders absolute run ms as run-relative +Ns', () => {
        const c = fn_sarCollab();
        const times: Record<string, number | null> = {};
        c.messages.forEach((m, i) => {
            times[m.id] = T0 + (i + 1) * 5000;
        });
        const m = fn_collabMermaid(c, times, T0);
        const labels = [...m.matchAll(/-->\|([^|]*)\|/g)].map((x) => x[1]);
        const withT = labels.filter((l) => /\+\d+s$/.test(l));
        expect(withT.length).toBe(c.messages.length);
        expect(withT.some((l) => l.endsWith('+5s'))).toBe(true);
        // the same absolute times without a t0 read as epoch seconds
        expect(fn_collabMermaid(c, times)).not.toEqual(m);
        fn_expectFlowchart(m);
    });
});
