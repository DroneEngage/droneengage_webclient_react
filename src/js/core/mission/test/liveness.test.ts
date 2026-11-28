/**
 * TASK-P5-02 — liveness.test.ts
 *
 * Unit tests for the operation event graph (verify/eventGraph.ts) and
 * the seven liveness rules (verify/liveness.ts):
 *   - fixed-point strengths: internal chains, module/v1 external,
 *     operator-only, transitive weakening through operator gates,
 *   - blocking vs 'continue' gates,
 *   - two- and three-role deadlock cycles and their rendered path,
 *   - a deadlock broken by a 'continue' timeout,
 *   - missing producers (LIV-001), operator-only + the gate.operator
 *     downgrade (LIV-002), unreachable missions/steps (LIV-004/005),
 *     impossible from:n terms and dead enter_on/end.on (LIV-006),
 *     unused declarations (LIV-007),
 *   - the SAR and sensor goldens stay free of LIV errors.
 */

import { fn_verifyOperation } from '../verify/index';
import {
    fn_eventGraph, fn_eventLiveness, fn_liveEventStrengths, fn_roleVehicles,
} from '../verify/eventGraph';
import type { Operation } from '../types';
import type { Finding } from '../verify/types';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// (see tsconfig "types": [] and compile.test.ts).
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
function fn_rule(p_op: Operation, p_rule: string): Finding[] {
    return fn_verifyOperation(p_op).filter((f) => f.rule === p_rule);
}
function fn_liv(p_op: Operation): Finding[] {
    return fn_verifyOperation(p_op).filter((f) => f.rule.startsWith('LIV-'));
}
function fn_livErrors(p_op: Operation): Finding[] {
    return fn_liv(p_op).filter((f) => f.sev === 'error');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fn_op = (o: Record<string, unknown>): Operation => ({
    fileType: 'de_operation', schema: 'de.operation/2', ...o,
} as any);

const NAV_T = { id: 't', nav: 'takeoff', alt: 30 };
const NAV_W = { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] };
const NAV_R = { id: 'r', nav: 'rtl' };

/* ------------------------------------------------------------------ */

describe('eventGraph — nodes, edges, stable ids', () => {
    it('builds event/mission/step nodes and produces/waits/activates edges', () => {
        const op = fn_op({
            op: 'g', roles: { r: { count: 1 } },
            events: { 'a.one': {}, 'b.two': {} },
            missions: {
                r: {
                    m1: { trigger: 'op.start', end: 'hold', steps: [NAV_T, { id: 'e', emit: 'a.one' }] },
                    m2: {
                        trigger: 'op.start', end: 'hold',
                        steps: [NAV_T, { id: 'g1', gate: { event: 'a.one' }, timeout: 60, on_timeout: 'rtl' }, { id: 'x', emit: 'b.two' }],
                    },
                },
            },
        });
        const g = fn_eventGraph(op);
        expect(g.nodes.has('e:a.one')).toBe(true);
        expect(g.nodes.has('e:b.two')).toBe(true);
        expect(g.nodes.has('m:r.m1')).toBe(true);
        expect(g.nodes.has('s:r.m2.g1')).toBe(true);
        // a.one: emit producer in m1 + the declared operator producer
        const p = (g.producers.get('a.one') ?? []).map((x) => x.kind);
        expect(p).toContain('emit');
        expect(p).toContain('operator');
        // waits edge from the gate step to the event
        expect(g.edges.some((e) => e.kind === 'waits' && e.from === 's:r.m2.g1' && e.to === 'e:a.one')).toBe(true);
        // produces edge from the emit step
        expect(g.edges.some((e) => e.kind === 'produces' && e.from === 's:r.m1.e' && e.to === 'e:a.one')).toBe(true);
        // activation edge op.start -> mission
        expect(g.edges.some((e) => e.kind === 'activates' && e.from === 'e:op.start' && e.to === 'm:r.m1')).toBe(true);
        // the emit behind a blocking gate carries the gate's clause
        const be = (g.producers.get('b.two') ?? []).find((x) => x.kind === 'emit');
        expect(be !== undefined).toBe(true);
        expect(be !== undefined && be.clauses.length === 1).toBe(true);
    });
});

describe('fn_liveEventStrengths — the least fixed point', () => {
    it('marks op.start and internal emit chains internal, operator-only events operator', () => {
        const op = fn_op({
            op: 's', roles: { r: { count: 1 } },
            events: { 'a.one': {}, 'b.two': {}, 'op.only': {} },
            missions: {
                r: {
                    m1: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            NAV_T,
                            { id: 'e1', emit: 'a.one' },
                            { id: 'g1', gate: { event: 'a.one' }, timeout: 60, on_timeout: 'rtl' },
                            { id: 'e2', emit: 'b.two' },
                        ],
                    },
                    m2: { trigger: 'op.start', end: 'hold', steps: [NAV_T, { id: 'g2', gate: { event: 'op.only' }, timeout: 60, on_timeout: 'rtl' }] },
                },
            },
        });
        const s = fn_liveEventStrengths(fn_eventGraph(op));
        expect(s.get('op.start')).toBe('internal');
        expect(s.get('a.one')).toBe('internal');
        expect(s.get('b.two')).toBe('internal');
        expect(s.get('op.only')).toBe('operator');
    });

    it('weakens transitively: an emit behind an operator-only gate is operator, not internal', () => {
        const op = fn_op({
            op: 'w', roles: { r: { count: 1 } },
            events: { 'go.now': {}, 'after.gate': {} },
            missions: {
                r: {
                    m: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            NAV_T,
                            { id: 'g', gate: { event: 'go.now' }, timeout: 60, on_timeout: 'hold' },
                            { id: 'e', emit: 'after.gate' },
                        ],
                    },
                },
            },
        });
        const s = fn_liveEventStrengths(fn_eventGraph(op));
        expect(s.get('go.now')).toBe('operator');
        expect(s.get('after.gate')).toBe('operator');
    });

    it('marks module events external and a v1.<int> name external', () => {
        const op = fn_op({
            op: 'x', roles: { mast: { count: 1, vehicle: 'static', requires: ['sdr'] }, r: { count: 1 } },
            events: { 'sdr.signal': {} },
            missions: {
                mast: {
                    scan: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 'd', do: 'sdr.scan' }],
                    },
                },
                r: {
                    m: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            NAV_T,
                            { id: 'g', gate: { any_of: ['sdr.signal', 'v1.7'] }, timeout: 60, on_timeout: 'rtl' },
                        ],
                    },
                },
            },
        });
        const s = fn_liveEventStrengths(fn_eventGraph(op));
        expect(s.get('sdr.signal')).toBe('external');
        expect(s.get('v1.7')).toBe('external');
    });

    /* WC-0070 — a stub PATTERN event (phone.sms_go.received resolves
     * through phone.*.received) is module-produced too: an SMS-triggered
     * mission is live 'external', not a GCS-fire-only LIV-002 warning. */
    it('marks a stub-pattern module event external and keeps an sms trigger off LIV-002', () => {
        const op = fn_op({
            op: 'x', roles: { handset: { count: 1, vehicle: 'static', requires: ['phone'] } },
            events: {
                'phone.sms_go.received': { persist: 'run', payload: { contact: 'string', age_s: 'number' } },
            },
            missions: {
                handset: {
                    snap: {
                        trigger: { event: 'phone.sms_go.received' }, end: 'hold',
                        steps: [{ id: 't', do: 'phone.torch', with: { on: true } }],
                    },
                },
            },
        });
        const s = fn_liveEventStrengths(fn_eventGraph(op));
        expect(s.get('phone.sms_go.received')).toBe('external');
        expect(fn_rule(op, 'LIV-002')).toEqual([]);
    });

    it('derives sys.op_end from a live end.on and leaves it dead on a self-loop', () => {
        const live = fn_liveEventStrengths(fn_eventGraph(fn_loadFixture('LIV-004.good.op.json')));
        expect(live.get('sys.op_end')).toBe('internal');
        const dead = fn_liveEventStrengths(fn_eventGraph(fn_loadFixture('LIV-004.bad.op.json')));
        expect(dead.has('sys.op_end')).toBe(false);
    });
});

describe('LIV-001 — missing producers', () => {
    it('flags each wait on an event with no producer', () => {
        const findings = fn_rule(fn_loadFixture('LIV-001.bad.op.json'), 'LIV-001');
        expect(findings.length >= 1).toBe(true);
        expect(findings[0].sev).toBe('error');
        expect(findings[0].path).toBe('missions.solo.main.steps[1].gate.event');
    });
});

describe('LIV-002 — operator-only events and gate.operator', () => {
    it('warns when only a manual GCS fire can produce the waited event', () => {
        const findings = fn_rule(fn_loadFixture('LIV-002.bad.op.json'), 'LIV-002');
        expect(findings.length >= 1).toBe(true);
        expect(findings[0].sev).toBe('warning');
        expect(findings[0].msg.includes('go.now')).toBe(true);
    });
    it("downgrades to info on a gate marked operator: true", () => {
        const op = fn_op({
            op: 'o', roles: { r: { count: 1 } },
            events: { 'go.now': {} },
            missions: {
                r: {
                    m: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            NAV_T,
                            { id: 'g', gate: { event: 'go.now', operator: true }, timeout: 60, on_timeout: 'hold' },
                            NAV_W, NAV_R,
                        ],
                    },
                },
            },
        });
        const findings = fn_rule(op, 'LIV-002');
        expect(findings.length).toBe(1);
        expect(findings[0].sev).toBe('info');
    });
});

describe('LIV-003 — deadlock cycles', () => {
    it('reports the seeded two-role deadlock with its cycle path', () => {
        const findings = fn_rule(fn_loadFixture('LIV-003.bad.op.json'), 'LIV-003');
        expect(findings.length).toBe(1);
        const msg = findings[0].msg;
        expect(msg.includes('searcher.stage@g2 waits staging.go')).toBe(true);
        expect(msg.includes('scout.lead@e5 after gate g1 waits staging.ready')).toBe(true);
        expect(msg.includes('searcher.stage@e3 after gate g2 waits staging.go')).toBe(true);
        expect(findings[0].sev).toBe('error');
    });
    it('reports a three-role deadlock chain', () => {
        const mk = (waitEv: string, emitEv: string) => ({
            trigger: 'op.start', end: 'hold',
            steps: [
                NAV_T,
                { id: 'g', gate: { event: waitEv }, timeout: 60, on_timeout: 'rtl' },
                { id: 'e', emit: emitEv },
            ],
        });
        const op = fn_op({
            op: 'd3',
            roles: { a: { count: 1 }, b: { count: 1 }, c: { count: 1 } },
            events: { 'ev.a': {}, 'ev.b': {}, 'ev.c': {} },
            missions: {
                a: { m: mk('ev.c', 'ev.a') },
                b: { m: mk('ev.a', 'ev.b') },
                c: { m: mk('ev.b', 'ev.c') },
            },
        });
        const findings = fn_rule(op, 'LIV-003');
        expect(findings.length).toBe(1);
        const msg = findings[0].msg;
        // the cycle mentions every event exactly once per hop
        expect(msg.includes('ev.a')).toBe(true);
        expect(msg.includes('ev.b')).toBe(true);
        expect(msg.includes('ev.c')).toBe(true);
    });
    it("a 'continue' gate breaks the deadlock", () => {
        const bad = fn_loadFixture('LIV-003.bad.op.json') as unknown as {
            missions: Record<string, Record<string, { steps: { on_timeout?: string }[] }>>;
        };
        // flip the searcher gate's timeout to 'continue' — the vehicle
        // moves on at timeout, so nothing circularly blocks
        bad.missions.searcher.stage.steps[1].on_timeout = 'continue';
        const findings = fn_rule(bad as unknown as Operation, 'LIV-003');
        expect(findings.length).toBe(0);
    });
    it('no cycle when a producer precedes its own gate', () => {
        const findings = fn_rule(fn_loadFixture('LIV-003.good.op.json'), 'LIV-003');
        expect(findings.length).toBe(0);
    });
    it('reports a self-dependent emit (the sticky_fact golden gates on the event it later emits)', () => {
        // 'target.found' is emitted at step e1 only after gate g1 waits on
        // the same event — a 1-node cycle the operator has to break.
        const findings = fn_rule(fn_loadGolden('sticky_fact.op.json'), 'LIV-003');
        expect(findings.length).toBe(1);
        expect(findings[0].msg.includes('target.found')).toBe(true);
        expect(findings[0].msg.includes('scout.search@e1')).toBe(true);
    });
});

describe('LIV-004 / LIV-005 — unreachable missions and dead steps', () => {
    it('warns on a mission whose trigger can never fire', () => {
        const findings = fn_rule(fn_loadFixture('LIV-004.bad.op.json'), 'LIV-004');
        expect(findings.length).toBe(1);
        expect(findings[0].sev).toBe('warning');
        expect(findings[0].path).toBe('missions.solo.cleaner.trigger');
        expect(findings[0].where !== undefined && findings[0].where.mission === 'cleaner').toBe(true);
    });
    it('reports dead steps behind an unsatisfiable blocking gate', () => {
        const findings = fn_rule(fn_loadFixture('LIV-005.bad.op.json'), 'LIV-005');
        expect(findings.length).toBe(1);
        expect(findings[0].data !== undefined && findings[0].data.deadSteps === 2).toBe(true);
    });
    it("a 'continue' gate leaves no dead code even when the event never comes", () => {
        const op = fn_op({
            op: 'c', roles: { r: { count: 1 } },
            events: { 'ghost.ev': {} },
            missions: {
                r: {
                    m: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            NAV_T,
                            { id: 'g', gate: { event: 'ghost.ev' }, timeout: 60, on_timeout: 'continue' },
                            NAV_W, NAV_R,
                        ],
                    },
                },
            },
        });
        // 'ghost.ev' is declared but operator-only — the gate times out
        // and the mission moves on: reachable, not dead
        const findings = fn_rule(op, 'LIV-005');
        expect(findings.length).toBe(0);
    });
});

describe('LIV-006 — impossible conditions', () => {
    it('flags a dead enter_on and a from:n term with too few producers', () => {
        const findings = fn_rule(fn_loadFixture('LIV-006.bad.op.json'), 'LIV-006');
        expect(findings.length >= 2).toBe(true);
        const paths = findings.map((f) => f.path);
        expect(paths.some((p) => p === 'phases[0].enter_on')).toBe(true);
        expect(paths.some((p) => p.includes('all_of'))).toBe(true);
        const term = findings.find((f) => f.data !== undefined && f.data.event === 'staging.ready');
        expect(term !== undefined).toBe(true);
        expect(term !== undefined && term.data !== undefined && term.data.available === 0).toBe(true);
    });
    it('counts module-attributed roles in a from term', () => {
        const op = fn_op({
            op: 'mv', roles: { mast: { count: 2, vehicle: 'static', requires: ['sdr'] }, r: { count: 1 } },
            events: { 'sdr.signal': {} },
            missions: {
                mast: { scan: { trigger: 'op.start', end: 'hold', steps: [{ id: 'd', do: 'sdr.scan' }] } },
                r: {
                    m: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            NAV_T,
                            { id: 'g', gate: { all_of: [{ event: 'sdr.signal', from: 'mast', n: 2 }] }, timeout: 60, on_timeout: 'rtl' },
                            NAV_W,
                        ],
                    },
                },
            },
        });
        const g = fn_eventGraph(op);
        const l = fn_eventLiveness(g);
        expect(fn_roleVehicles(g, l, 'sdr.signal', 'mast')).toBe(2);
        expect(fn_rule(op, 'LIV-006').length).toBe(0);
    });
});

describe('LIV-007 — unused declarations', () => {
    it('reports a declared event nobody waits on', () => {
        const findings = fn_rule(fn_loadFixture('LIV-007.bad.op.json'), 'LIV-007');
        expect(findings.length).toBe(1);
        expect(findings[0].sev).toBe('info');
        expect(findings[0].path).toBe('events.never.used');
    });
});

describe('goldens — no LIV errors', () => {
    // sticky_fact.op.json is intentionally NOT here: its only producer
    // of 'target.found' sits behind a gate that waits on the same event —
    // a correct LIV-003 self-loop (asserted above).
    const clean = ['op_sar_full.op.json', 'op_reference.op.json', 'op_phases_end.op.json',
        'op_barrier_3roles.op.json', 'branch.op.json',
        'sensor_sdr_mast.op.json', 'sensor_camera_watch.op.json', 'hybrid_sector_with_rf.op.json',
        'minimal.op.json'];
    for (const name of clean) {
        it(`${name} has no LIV error`, () => {
            const errors = fn_livErrors(fn_loadGolden(name));
            expect(errors.length).toBe(0);
        });
    }
});

describe('branch else / any_of deadlock regressions', () => {
    const fn_branchOp = (p_onTimeout: string): Operation => fn_op({
        op: 'liv_else',
        roles: { a: { count: 1, vehicle: 'copter' } },
        events: { 'op1.found': {}, 'op1.done': {} },
        end: { on: 'op1.done', then: { '*': 'rtl' } },
        missions: { a: {
            main: { trigger: 'op.start', end: 'rtl', steps: [NAV_T, NAV_W,
                { id: 'b', branch: { if_event: 'op1.found', then: 'track', else: 'rescue' },
                  timeout: 30, on_timeout: p_onTimeout }] },
            track: { trigger: 'manual', end: 'rtl', steps: [NAV_W] },
            rescue: { trigger: 'manual', end: 'rtl', steps: [NAV_W, { id: 'e', emit: 'op1.done' }] },
        } },
    });

    it('a flight branch with on_timeout rtl never reaches its else target', () => {
        const l = fn_eventLiveness(fn_eventGraph(fn_branchOp('rtl')));
        expect(l.missions.get('m:a.rescue')).toBe('operator');
        expect(l.events.get('op1.done')).toBe('operator');
        // the op can now be seen to end only on a manual fire
        expect(fn_rule(fn_branchOp('rtl'), 'LIV-002').some((f) => f.path === 'end.on')).toBe(true);
    });

    it("on_timeout 'else' still activates the else target automatically", () => {
        const l = fn_eventLiveness(fn_eventGraph(fn_branchOp('else')));
        expect(l.missions.get('m:a.rescue')).toBe('internal');
    });

    it('an any_of gate released by an auto-live alternative is not a deadlock', () => {
        const op = fn_op({
            op: 'liv_anyof',
            roles: { a: { count: 1, vehicle: 'copter' }, b: { count: 1, vehicle: 'copter' } },
            events: { 'op1.ready': {}, 'op1.alpha': {}, 'op1.beta': {} },
            missions: {
                a: { m: { trigger: 'manual', end: 'rtl', steps: [NAV_T,
                    { id: 'g', gate: { any_of: ['op1.ready', 'op1.beta'] }, timeout: 60, on_timeout: 'rtl' },
                    { id: 'e', emit: 'op1.alpha' }] } },
                b: { m: { trigger: 'op.start', end: 'rtl', steps: [NAV_T,
                    { id: 'r', emit: 'op1.ready' },
                    { id: 'g', gate: { event: 'op1.alpha' }, timeout: 60, on_timeout: 'rtl' },
                    { id: 'e', emit: 'op1.beta' }] } },
            },
        });
        expect(fn_rule(op, 'LIV-003')).toHaveLength(0);
        // without the auto-live alternative the cycle is real
        const dead = JSON.parse(JSON.stringify(op));
        dead.missions.a.m.steps[1].gate = { any_of: ['op1.beta'] };
        expect(fn_rule(dead, 'LIV-003')).toHaveLength(1);
    });
});

describe('LIV-002 upstream-operator / LIV-006 fleet size regressions', () => {
    it('an event emitted by a manual mission is info, not a GCS-fire-only warning', () => {
        const op = fn_op({
            op: 'liv_manual',
            roles: { a: { count: 1, vehicle: 'copter' }, b: { count: 1, vehicle: 'copter' } },
            events: { 'op1.go': {}, 'op1.never': {} },
            missions: {
                a: { m: { trigger: 'manual', end: 'rtl', steps: [NAV_T, { id: 'e', emit: 'op1.go' }] } },
                b: { m: { trigger: 'op.start', end: 'rtl', steps: [NAV_T,
                    { id: 'g', gate: { event: 'op1.go' }, timeout: 60, on_timeout: 'rtl' },
                    { id: 'h', gate: { event: 'op1.never' }, timeout: 60, on_timeout: 'rtl' }] } },
            },
        });
        const f = fn_rule(op, 'LIV-002');
        const go = f.find((x) => x.path === 'missions.b.m.steps[1].gate.event');
        expect(go?.sev).toBe('info');
        expect(go?.msg).toContain('a.m@e');
        // a declared event nothing in the plan emits stays a warning
        const never = f.find((x) => x.path === 'missions.b.m.steps[2].gate.event');
        expect(never?.sev).toBe('warning');
    });

    const fn_quorum = (): Operation => fn_op({
        op: 'liv_quorum',
        roles: { s: { count: { min: 1, max: 3 }, vehicle: 'copter' }, l: { count: 1, vehicle: 'copter' } },
        events: { 'op1.ready': {} },
        missions: {
            s: { m: { trigger: 'op.start', end: 'rtl', steps: [NAV_T, { id: 'e', emit: 'op1.ready' }] } },
            l: { m: { trigger: 'op.start', end: 'rtl', steps: [NAV_T,
                { id: 'g', gate: { all_of: [{ event: 'op1.ready', from: 's', n: 2 }] },
                  timeout: 60, on_timeout: 'rtl' }, NAV_W] } },
        },
    });

    it('a from:n quorum counts the role minimum, not its maximum', () => {
        const f = fn_rule(fn_quorum(), 'LIV-006');
        expect(f).toHaveLength(1);
        expect(f[0].msg).toContain("minimum count");
    });

    it('a from:n quorum counts the units actually bound when there is a binding', () => {
        const three = fn_verifyOperation(fn_quorum(), { binding: { s: ['u1', 'u2', 'u3'], l: ['u4'] } })
            .filter((x) => x.rule === 'LIV-006');
        expect(three).toHaveLength(0);
        const one = fn_verifyOperation(fn_quorum(), { binding: { s: ['u1'], l: ['u4'] } })
            .filter((x) => x.rule === 'LIV-006');
        expect(one).toHaveLength(1);
        expect(one[0].msg).toContain('bound units');
    });
});

describe('low-item regressions — peer events, LIV-006 end/enter_on', () => {
    it('sys.peer_lost is live but never guaranteed (external)', () => {
        const op = fn_op({
            op: 'liv_peer',
            roles: { a: { count: 2, vehicle: 'copter' } },
            missions: { a: { m: { trigger: 'op.start', end: 'rtl', steps: [NAV_T,
                { id: 'g', gate: { event: 'sys.peer_lost' }, timeout: 60, on_timeout: 'continue' }] } } },
        });
        expect(fn_liveEventStrengths(fn_eventGraph(op)).get('sys.peer_lost')).toBe('external');
    });

    it('an end.on that only a GCS fire can satisfy is LIV-006, not a LIV-002 duplicate', () => {
        const op = fn_op({
            op: 'liv_end',
            roles: { a: { count: 1, vehicle: 'copter' } },
            events: { 'op1.done': {} },
            end: { on: 'op1.done', then: { '*': 'rtl' } },
            missions: { a: { m: { trigger: 'op.start', end: 'rtl', steps: [NAV_T, NAV_W] } } },
        });
        const l6 = fn_rule(op, 'LIV-006');
        expect(l6).toHaveLength(1);
        expect(l6[0].path).toBe('end.on');
        expect(l6[0].sev).toBe('warning');
        expect(fn_rule(op, 'LIV-002').some((f) => f.path === 'end.on')).toBe(false);
        // once the plan emits it, the end rule is satisfiable — no LIV-006
        const ok = JSON.parse(JSON.stringify(op));
        ok.missions.a.m.steps.push({ id: 'e', emit: 'op1.done' });
        expect(fn_rule(ok, 'LIV-006')).toHaveLength(0);
    });
});
