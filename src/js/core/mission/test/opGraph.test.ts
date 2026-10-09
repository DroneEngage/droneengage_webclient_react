/**
 * TASK-SG-01 — opGraph.test.ts
 *
 * Pure-model tests for graph/opGraph.ts — the static operation graph
 * (de.opgraph/1) that Phase SG persists keyed by op_hash:
 *   - schema/gen/op/op_hash fields,
 *   - node coverage: op, roles, phases, missions, nav groups, set/do,
 *     gates, emits, branches, approvals, generators (pattern + template),
 *   - edge coverage: seq, trigger (with consumer refs + liveness),
 *     branch then/else (else only when on_timeout 'else'), preempt,
 *     contingency, phase enter_on, op end,
 *   - event liveness + LIV-003 cycle marks,
 *   - the package join: step/mission nodes carry manifest seq ranges,
 *   - determinism (canonical-JSON equal), input purity,
 *   - op_sar_forest: cross-role emission edges + generator nodes + the
 *     serialized graph stays under 64 KB.
 */

import { compileOperation } from '../compile';
import { fn_canonicalJson } from '../canonicalJson';
import { fn_opHash } from '../packageHash';
import { fn_verifyOperation } from '../verify/index';
import {
    fn_opGraph, fn_opGraphJson, fn_opNodeMission, fn_opNodeStep,
    OPGRAPH_GEN, OPGRAPH_OP_NODE, OPGRAPH_PHASE_PREFIX, OPGRAPH_SCHEMA,
    type OpEdge, type OpNode,
} from '../graph/opGraph';
import type { Operation, Package } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// (see tsconfig "types": [] and liveness.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => any;
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');
const GOLDEN_DIR = PATH.join(__dirname, '__golden__');
const FIXTURE_DIR = PATH.join(__dirname, '__fixtures__', 'verify');

function fn_loadGolden(p_name: string): Operation {
    return JSON.parse(FS.readFileSync(PATH.join(GOLDEN_DIR, p_name), 'utf8')) as Operation;
}
function fn_loadFixture(p_name: string): Operation {
    return JSON.parse(FS.readFileSync(PATH.join(FIXTURE_DIR, p_name), 'utf8')) as Operation;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fn_op = (o: Record<string, unknown>): Operation => ({
    fileType: 'de_operation', schema: 'de.operation/2', ...o,
} as any);

const SAR = (): Operation => fn_loadGolden('op_sar_forest.op.json');

/** compile every role of <op> into role -> Package. */
function fn_packages(p_op: Operation): Record<string, Package> {
    const out: Record<string, Package> = {};
    for (const role of Object.keys(p_op.roles ?? {})) {
        const c_vehicle = p_op.roles![role].vehicle ?? 'copter';
        const c = compileOperation(p_op, {
            role, vehicle: c_vehicle === 'any' ? 'copter' : c_vehicle,
        });
        expect(c.ok).toBe(true);
        if (c.package !== undefined) out[role] = c.package;
    }
    return out;
}

const fn_node = (p_nodes: OpNode[], p_id: string): OpNode | undefined =>
    p_nodes.find((n) => n.id === p_id);

const fn_edges = (p_edges: OpEdge[], p_kind: OpEdge['kind']): OpEdge[] =>
    p_edges.filter((e) => e.kind === p_kind);

/* ------------------------------------------------------------------ */

describe('opGraph — shape', () => {
    it('carries the schema, generator version, op id and op_hash', () => {
        const op = SAR();
        const g = fn_opGraph(op);
        expect(g.schema).toBe(OPGRAPH_SCHEMA);
        expect(g.gen).toBe(OPGRAPH_GEN);
        expect(g.op).toBe(op.op);
        expect(g.op_hash).toBe(fn_opHash(op));
        expect(fn_node(g.nodes, OPGRAPH_OP_NODE)?.kind).toBe('op');
    });

    it('role + phase nodes: one per declared role, phases keep enter_on + membership', () => {
        const g = fn_opGraph(SAR());
        for (const r of ['cam_scout', 'sdr_scout', 'searcher', 'ambulance']) {
            expect(fn_node(g.nodes, r)?.kind).toBe('role');
        }
        const ph = g.nodes.filter((n) => n.kind === 'phase');
        expect(ph.map((n) => n.id)).toEqual([
            '@phase:search', '@phase:localize', '@phase:deliver', '@phase:recover',
        ]);
        expect(fn_node(g.nodes, '@phase:localize')?.enter_on).toBe('sys.target_new');
        expect(fn_node(g.nodes, '@phase:search')?.missions)
            .toEqual(['wide_search', 'wide_search_rf', 'rf_watch', 'hold_home']);
    });

    it('mission nodes carry trigger/priority/end/approval/sensor/template metadata', () => {
        const g = fn_opGraph(SAR());
        const deliver = fn_node(g.nodes, fn_opNodeMission('ambulance', 'deliver'));
        expect(deliver?.kind).toBe('mission');
        expect(deliver?.trigger).toEqual({
            type: 'event', event: 'sys.target_state',
            when: "${target.st == 'confirmed' && target.cls == 'person'}", once_per: 'target',
        });
        expect(deliver?.priority).toBe(10);
        expect(deliver?.end).toBe('rtl');
        expect(deliver?.approval).toBe('operator');
        expect(deliver?.template).toBe(true);
        expect(deliver?.phase).toBe('deliver');
        const rf = fn_node(g.nodes, fn_opNodeMission('sdr_scout', 'rf_watch'));
        expect(rf?.trigger).toEqual({ type: 'event', event: 'sys.phase_entered' });
        expect(rf?.trigger_wait?.path).toBe('missions.sdr_scout.rf_watch.trigger');
    });
});

describe('opGraph — purity and determinism', () => {
    it('does not mutate the input and is canonical-JSON deterministic', () => {
        const op = SAR();
        const before = fn_canonicalJson(op);
        const a = fn_opGraphJson(fn_opGraph(op, fn_packages(op)));
        expect(fn_canonicalJson(op)).toBe(before);
        const b = fn_opGraphJson(fn_opGraph(SAR(), fn_packages(SAR())));
        expect(a).toBe(b);
    });
});

describe('opGraph — step nodes', () => {
    it('groups consecutive plain nav steps into one nav node', () => {
        const g = fn_opGraph(fn_loadGolden('op_reference.op.json'));
        const nav = fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 'w1'));
        expect(nav?.kind).toBe('nav');
        expect(nav?.group).toEqual(['w1', 'w2', 'w3']);
        // w2/w3 do not get their own nodes
        expect(fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 'w2'))).toBeUndefined();
        // a set step breaks the run and becomes its own node
        expect(fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 's'))?.kind).toBe('set');
        expect(fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 't'))?.kind).toBe('nav');
    });

    it('nav steps carrying a gated action become approval nodes', () => {
        const op = fn_op({
            op: 'appr', roles: { r: { count: 1 } },
            missions: {
                r: {
                    m: {
                        trigger: 'op.start',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            {
                                id: 'w', nav: 'wp', pos: [30.1, 31.1, 50],
                                actions: [{ on: 'reached', do: 'payload.release', approval: 'operator' }],
                            },
                        ],
                        end: 'hold',
                    },
                },
            },
        });
        const g = fn_opGraph(op);
        const n = fn_node(g.nodes, fn_opNodeStep('r', 'm', 'w'));
        expect(n?.kind).toBe('approval');
        expect(n?.actions).toEqual([{ on: 'reached', do: 'payload.release', approval: 'operator' }]);
        // 't' still gets a nav node of its own
        expect(fn_node(g.nodes, fn_opNodeStep('r', 'm', 't'))?.kind).toBe('nav');
    });

    it('gate nodes carry waited terms, timeout, on_timeout and the blocking flag', () => {
        const g = fn_opGraph(fn_loadGolden('sticky_fact.op.json'));
        const g2 = fn_node(g.nodes, fn_opNodeStep('scout', 'search', 'g2'));
        expect(g2?.kind).toBe('gate');
        expect(g2?.on_timeout).toBe('rtl');
        expect(g2?.blocking).toBe(true);
        expect(g2?.waits?.length).toBe(2);
        const t0 = g2?.waits?.[0];
        expect(t0?.kind).toBe('gate');
        expect(t0?.event).toBe('see.person');
        expect(t0?.from).toBe('scout');
        expect(t0?.n).toBe(1);
        expect(t0?.max_age_s).toBe(900);
        expect(t0?.gate_key).toBe('all_of');
        expect(t0?.term_index).toBe(0);
        expect(t0?.path).toBe('missions.scout.search.steps[3].gate.all_of[0]');
        expect(g2?.waits?.[1]?.event).toBe('go.now');
    });

    it('branch nodes carry if_event + then/else; else_taken only on a timeout else', () => {
        const g = fn_opGraph(fn_loadGolden('op_reference.op.json'));
        const b = fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 'b'));
        expect(b?.kind).toBe('branch');
        expect(b?.if_event).toBe('person.candidate');
        expect(b?.then).toBe('orbit_track');
        expect(b?.else).toBe('standby');
        expect(b?.else_taken).toBe(true);
        expect(b?.waits?.[0]?.kind).toBe('branch');
        expect(b?.waits?.[0]?.path).toBe('missions.cam_scout.wide_search.steps[6].branch.if_event');
    });

    it('generator nodes cover pattern steps and template gen bodies', () => {
        const g = fn_opGraph(SAR());
        const pat = fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 'survey'));
        expect(pat?.kind).toBe('generator');
        expect(pat?.gen).toEqual({ type: 'survey', src: 'pattern' });
        const gen = fn_node(g.nodes, fn_opNodeStep('ambulance', 'deliver', 'gen'));
        expect(gen?.kind).toBe('generator');
        expect(gen?.gen?.src).toBe('template');
        expect(gen?.gen?.type).toBe('deliver');
        expect(gen?.gated_actions).toEqual(['payload.release']);
        expect(fn_node(g.nodes, fn_opNodeStep('searcher', 'sector_scan', 'gen'))?.gen?.type)
            .toBe('lawnmower');
    });
});

describe('opGraph — edges', () => {
    it('seq edges chain mission -> first step node -> ... in doc order', () => {
        const g = fn_opGraph(fn_loadGolden('op_reference.op.json'));
        const seq = fn_edges(g.edges, 'seq')
            .filter((e) => e.from.startsWith('cam_scout/wide_search') || e.to.startsWith('cam_scout/wide_search'));
        expect(seq.map((e) => `${e.from}->${e.to}`)).toEqual([
            'cam_scout/wide_search->cam_scout/wide_search/t',
            'cam_scout/wide_search/t->cam_scout/wide_search/s',
            'cam_scout/wide_search/s->cam_scout/wide_search/w1',
            'cam_scout/wide_search/w1->cam_scout/wide_search/e',
            'cam_scout/wide_search/e->cam_scout/wide_search/b',
        ]);
    });

    it('trigger edges: emit -> consumer with event + liveness + doc ref', () => {
        const op = fn_loadFixture('LIV-003.bad.op.json');
        const g = fn_opGraph(op);
        const e1 = fn_edges(g.edges, 'trigger')
            .find((e) => e.event === 'staging.ready' && e.from === 'searcher/stage/e3');
        expect(e1?.to).toBe('scout/lead/g1');
        // 'staging.ready' is declared -> the operator 1086 fire keeps it 'operator'
        expect(e1?.liveness).toBe('operator');
        expect(e1?.consumer?.kind).toBe('gate');
        expect(e1?.consumer?.path).toBe('missions.scout.lead.steps[1].gate.event');
        expect(e1?.consumer?.event).toBe('staging.ready');
        const e2 = fn_edges(g.edges, 'trigger')
            .find((e) => e.event === 'staging.go' && e.from === 'scout/lead/e5');
        expect(e2?.to).toBe('searcher/stage/g2');
    });

    it('branch edges land on then/else targets — else only when on_timeout else', () => {
        const g = fn_opGraph(fn_loadGolden('op_reference.op.json'));
        const br = fn_edges(g.edges, 'branch')
            .filter((e) => e.from === 'cam_scout/wide_search/b');
        // else 'standby' is not a mission -> a single then edge
        expect(br).toHaveLength(1);
        expect(br[0].via).toBe('then');
        expect(br[0].to).toBe('cam_scout/orbit_track');

        const op = fn_op({
            op: 'br', roles: { r: { count: 1 } },
            missions: {
                r: {
                    a: {
                        trigger: 'op.start',
                        steps: [{
                            id: 'b',
                            branch: { if_event: 'ev', then: 'x', else: 'y' },
                            timeout: 10, on_timeout: 'else',
                        }],
                        end: 'hold',
                    },
                    x: { trigger: 'manual', steps: [{ id: 'w', nav: 'rtl' }], end: 'rtl' },
                    y: { trigger: 'manual', steps: [{ id: 'w', nav: 'rtl' }], end: 'rtl' },
                },
            },
        });
        const br2 = fn_edges(fn_opGraph(op).edges, 'branch')
            .filter((e) => e.from === 'r/a/b');
        expect(br2.map((e) => `${e.via}:${e.to}`).sort()).toEqual(['else:r/y', 'then:r/x']);
    });

    it('contingency edges on non-continue timeouts; none on continue/else', () => {
        const g = fn_opGraph(fn_loadGolden('gate_copter_hold.op.json'));
        const c = fn_edges(g.edges, 'contingency');
        expect(c).toHaveLength(1);
        expect(c[0].from).toBe('solo/main/g');
        expect(c[0].to).toBe('solo/main');
        expect(c[0].via).toBe('hold');
        // 'continue' never yields a contingency edge
        const g2 = fn_opGraph(fn_loadGolden('gate_copter_continue.op.json'));
        expect(fn_edges(g2.edges, 'contingency')).toHaveLength(0);
    });

    it('preempt edges run higher-priority -> lower within a role', () => {
        const g = fn_opGraph(fn_loadGolden('triggers.op.json'));
        const pre = fn_edges(g.edges, 'preempt');
        expect(pre.map((e) => `${e.from}->${e.to}`).sort()).toEqual([
            'solo/alert->solo/manual_m',
            'solo/main->solo/alert',
            'solo/main->solo/manual_m',
        ]);
    });

    it('phase enter_on + end edges: emit -> @phase dock / @op', () => {
        const g = fn_opGraph(SAR());
        const ph = fn_edges(g.edges, 'phase')
            .filter((e) => e.event === 'payload.dropped');
        expect(ph).toHaveLength(1);
        expect(ph[0].from).toBe('ambulance/report_drop/report');
        expect(ph[0].to).toBe(`${OPGRAPH_PHASE_PREFIX}recover`);
        const end = fn_edges(g.edges, 'end').filter((e) => e.event === 'payload.dropped');
        expect(end).toHaveLength(1);
        expect(end[0].to).toBe(OPGRAPH_OP_NODE);
    });
});

describe('opGraph — events and liveness', () => {
    it('every referenced event has liveness + non-emit producer sources', () => {
        const g = fn_opGraph(SAR());
        // emitted but behind an external-strength trigger chain
        expect(g.events['payload.dropped'].liveness).toBe('external');
        // declared, never emitted -> module/operator producers only
        expect(g.events['payload.released'].liveness).toBe('external');
        expect(g.events['payload.released'].sources).toContain('GCS fire (1086)');
        // an emit on an op.start mission is internally live
        expect(fn_opGraph(fn_loadGolden('emits_actions.op.json'))
            .events['go.mark'].liveness).toBe('internal');
        // sys.target_* come from the world-model detection producer
        expect(g.events['sys.target_new'].sources).toContain('world-model detection');
        // a name nobody produces is dead
        const dead = fn_opGraph(fn_op({
            op: 'd', roles: { r: { count: 1 } },
            missions: {
                r: {
                    m: {
                        trigger: 'op.start',
                        steps: [{ id: 'g', gate: { event: 'no.such' }, timeout: 1, on_timeout: 'continue' }],
                        end: 'hold',
                    },
                },
            },
        }));
        expect(dead.events['no.such'].liveness).toBe('dead');
    });

    it('LIV-003 findings land on graph.cycles and mark the cycle edges', () => {
        const op = fn_loadFixture('LIV-003.bad.op.json');
        const findings = fn_verifyOperation(op);
        const liv = findings.filter((f) => f.rule === 'LIV-003');
        expect(liv.length).toBeGreaterThan(0);
        const g = fn_opGraph(op, undefined, { findings });
        expect(g.cycles.length).toBeGreaterThan(0);
        const c_cycleEvents = new Set(g.cycles.flatMap((c) => c.events));
        const c_marked = g.edges.filter(
            (e) => e.kind === 'trigger' && c_cycleEvents.has(e.event ?? ''));
        expect(c_marked.length).toBeGreaterThan(0);
        for (const e of c_marked) {
            expect(e.cycle).toBe(true);
            expect(typeof e.cycle_msg).toBe('string');
        }
        // the staging.* events are the cycle members
        expect(c_cycleEvents.has('staging.go')).toBe(true);
        expect(c_cycleEvents.has('staging.ready')).toBe(true);
    });
});

describe('opGraph — compiled package join', () => {
    it('step nodes carry manifest seq ranges; mission nodes carry the segment', () => {
        const op = SAR();
        const pkgs = fn_packages(op);
        const g = fn_opGraph(op, pkgs);
        // mission segment == package missions[mid].segment
        const ws = fn_node(g.nodes, fn_opNodeMission('cam_scout', 'wide_search'));
        const seg = pkgs.cam_scout.missions.wide_search;
        expect('segment' in seg).toBe(true);
        const c_seg = 'segment' in seg ? seg.segment : { start: -1, end: -1 };
        expect(ws?.seq).toEqual([c_seg.start, c_seg.end]);
        // takeoff nav node covers its manifest row(s)
        const t = fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 'takeoff'));
        expect(t?.seq).toBeDefined();
        const rows = pkgs.cam_scout.manifest.filter(
            (r) => r.mission === 'wide_search' && r.step === 'takeoff');
        const seqs = rows.map((r) => r.seq ?? r.at_seq).filter((s): s is number => s !== undefined);
        expect(t?.seq).toEqual([Math.min(...seqs), Math.max(...seqs)]);
        // the pattern step's expanded rows keep the parent step id — kinds/subs join
        const pat = fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 'survey'));
        expect(pat?.seq).toBeDefined();
        expect((pat?.kinds ?? []).length).toBeGreaterThan(0);
        expect((pat?.subs ?? []).length).toBeGreaterThan(0);
        // the emit step's anchored rows anchor at_seq to a nav seq
        const em = fn_node(g.nodes, fn_opNodeStep('ambulance', 'report_drop', 'report'));
        expect(em?.seq?.[0]).toBe(em?.seq?.[1]);
    });

    it('nav groups span the manifest rows of every member step', () => {
        const op = fn_loadGolden('op_reference.op.json');
        const pkgs = fn_packages(op);
        const g = fn_opGraph(op, pkgs);
        const nav = fn_node(g.nodes, fn_opNodeStep('cam_scout', 'wide_search', 'w1'));
        const rows = pkgs.cam_scout.manifest.filter(
            (r) => r.mission === 'wide_search' && ['w1', 'w2', 'w3'].includes(r.step));
        const seqs = rows.map((r) => r.seq ?? r.at_seq).filter((s): s is number => s !== undefined);
        expect(nav?.seq).toEqual([Math.min(...seqs), Math.max(...seqs)]);
    });
});

describe('opGraph — op_sar_forest (the spec fixture)', () => {
    it('emission edges + generator nodes + serialized size under 64 KB', () => {
        const op = SAR();
        const g = fn_opGraph(op, fn_packages(op));
        // the only emit in the doc fans out cross-cutting: to the op end
        // rule and the recover phase dock
        const emits = fn_edges(g.edges, 'end').concat(fn_edges(g.edges, 'phase'))
            .filter((e) => e.from === 'ambulance/report_drop/report');
        expect(emits.map((e) => e.to).sort()).toEqual(['@op', '@phase:recover']);
        // generator nodes exist for each template mission + the survey pattern
        const gens = g.nodes.filter((n) => n.kind === 'generator')
            .map((n) => `${n.id}:${n.gen?.type}`).sort();
        expect(gens).toEqual([
            'ambulance/deliver/gen:deliver',
            'cam_scout/orbit_track/gen:orbit',
            'cam_scout/wide_search/survey:survey',
            'searcher/sector_scan/gen:lawnmower',
        ]);
        expect(fn_opGraphJson(g).length).toBeLessThan(64 * 1024);
    });
});
