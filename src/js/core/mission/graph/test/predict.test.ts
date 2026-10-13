/**
 * TASK-CS-02 — predict.test.ts
 *
 * Pure-model tests for graph/predict.ts — the de.predict/1 timeline the
 * storyboard plays against:
 *   - purity/determinism (canonical-JSON equal, input never mutated),
 *   - a two-role gate: release at max(nominal arrival, producer emit),
 *     both orderings, plus the timeout -> on_timeout truncation,
 *   - op_sar_forest: one lane per role (count kept as the multiplier),
 *     deliver waits on the assumed sys.target_state, payload.dropped
 *     rides after the approval-gated payload.release, t_end after it,
 *   - an assumption override shifts the downstream chain by exactly the
 *     delta and leaves upstream spans untouched,
 *   - every span/mark node ref resolves to a real OpGraph node and every
 *     shipped library template predicts without throwing.
 */

import { compileOperation } from '../../compile';
import { fn_canonicalJson } from '../../canonicalJson';
import { fn_opGraph, type OpGraph } from '../opGraph';
import {
    fn_predictJson, fn_predictTimeline, PREDICT_APPROVAL_S,
    type PredictedTimeline,
} from '../predict';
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

const PREDICT = (p_op: Operation, assumptions?: Record<string, number>): PredictedTimeline => {
    const pkgs = fn_packages(p_op);
    return fn_predictTimeline(p_op, pkgs, fn_opGraph(p_op, pkgs), {}, assumptions);
};

const fn_span = (t: PredictedTimeline, node: string) =>
    t.spans.find((s) => s.node === node);
const fn_mark = (t: PredictedTimeline, node: string) =>
    t.marks.find((m) => m.node === node);
const fn_assumed = (t: PredictedTimeline, key: string) =>
    t.assumed.find((a) => a.key === key);

/* ------------------------------------------------------------------ */

describe('predict — purity and determinism', () => {
    test('does not mutate the op/graph and is canonical-JSON deterministic', () => {
        const op = SAR();
        const pkgs = fn_packages(op);
        const g = fn_opGraph(op, pkgs);
        const before = fn_canonicalJson({ op, g });
        const a = fn_predictJson(fn_predictTimeline(op, pkgs, g, {}));
        expect(fn_canonicalJson({ op, g })).toBe(before);
        const b = fn_predictJson(fn_predictTimeline(
            SAR(), fn_packages(SAR()), fn_opGraph(SAR(), fn_packages(SAR())), {}));
        expect(a).toBe(b);
    });

    test('carries the schema, gen and op identity', () => {
        const op = SAR();
        const t = PREDICT(op);
        expect(t.schema).toBe('de.predict/1');
        expect(t.op).toBe(op.op);
        expect(t.op_hash).not.toBe('');
    });
});

describe('predict — the gate release rule', () => {
    /** A emits 'go' after a climb; B gates on it. */
    const fn_gateOp = (aFirst: boolean, timeout?: number, on_timeout?: string,
        ev: string = 'go.now'): Operation => fn_op({
        op: 'gate_order',
        roles: { a: { count: 1, vehicle: 'copter' }, b: { count: 1, vehicle: 'copter' } },
        events: { 'go.now': {}, 'ack.now': {}, [ev]: {} },
        missions: {
            a: {
                m: {
                    trigger: 'op.start',
                    steps: aFirst
                        ? [{ id: 'e', emit: ev }]
                        : [
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                            { id: 'e', emit: ev },
                        ],
                    end: 'hold',
                },
            },
            b: {
                m: {
                    trigger: 'op.start',
                    steps: [
                        ...(aFirst
                            ? [{ id: 'w', nav: 'wp', pos: [30.2, 31.2, 50] }]
                            : []),
                        {
                            id: 'g',
                            gate: { event: ev },
                            timeout: timeout ?? 600,
                            on_timeout: on_timeout ?? 'continue',
                        },
                        { id: 'e', emit: 'ack.now' },
                    ],
                    end: 'hold',
                },
            },
        },
    });

    test('producer later than arrival — the gate holds until the emit', () => {
        const t = PREDICT(fn_gateOp(false));            // A climbs, then emits
        const emitGo = fn_mark(t, 'a/m/e') as { t_s: number };
        const gate = fn_span(t, 'b/m/g');
        const emitAck = fn_mark(t, 'b/m/e');
        expect(emitGo.t_s).toBeGreaterThan(0);
        expect(gate?.t0_s).toBe(0);                     // gate is B's first step
        expect(gate?.t1_s).toBe(emitGo.t_s);            // release = the emit time
        expect(emitAck?.t_s).toBe(emitGo.t_s);          // the emit follows the release
    });

    test('arrival later than the producer — no hold', () => {
        const t = PREDICT(fn_gateOp(true));             // A emits at once
        const emitGo = fn_mark(t, 'a/m/e') as { t_s: number };
        const gate = fn_span(t, 'b/m/g');
        expect(emitGo.t_s).toBe(0);
        expect(gate?.t0_s).toBeGreaterThan(0);          // B climbed first
        expect(gate?.t1_s).toBe(gate?.t0_s);            // release = arrival
    });

    test('a dead event ends the mission at arrival + timeout', () => {
        // 'never.e' is undeclared — nothing emits it and no source may
        // produce it, so the gate can only leave through its timeout.
        // (The op fails the validator, so no packages are compiled —
        // predict resolves them lazily to none.)
        const op = fn_op({
            op: 'gate_timeout',
            roles: { b: { count: 1, vehicle: 'copter' } },
            missions: {
                b: {
                    m: {
                        trigger: 'op.start',
                        steps: [
                            { id: 'g', gate: { event: 'never.e' }, timeout: 30, on_timeout: 'end' },
                            { id: 'e', emit: 'ack.now' },
                        ],
                        end: 'hold',
                    },
                },
            },
        });
        const tk = fn_predictTimeline(op, {}, fn_opGraph(op), {});
        const mspan = fn_span(tk, 'b/m');
        expect(mspan?.t1_s).toBe(30);                   // truncated at the timeout
        expect(fn_mark(tk, 'b/m/e')).toBeUndefined();   // the emit never fires
    });

    test('all_of waits for the last term, any_of releases on the first', () => {
        // one op.start mission per role: a emits e1 then climbs + emits
        // e2; b holds an all_of gate, c an any_of gate
        const op = fn_op({
            op: 'gate_terms',
            roles: {
                a: { count: 1, vehicle: 'copter' },
                b: { count: 1, vehicle: 'copter' },
                c: { count: 1, vehicle: 'copter' },
            },
            events: { 't.e1': {}, 't.e2': {}, 't.done_all': {}, 't.done_any': {} },
            missions: {
                a: {
                    m: {
                        trigger: 'op.start',
                        steps: [
                            { id: 'e1', emit: 't.e1' },
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                            { id: 'e2', emit: 't.e2' },
                        ],
                        end: 'hold',
                    },
                },
                b: {
                    all: {
                        trigger: 'op.start',
                        steps: [
                            {
                                id: 'g',
                                gate: { all_of: ['t.e1', 't.e2'] },
                                timeout: 600, on_timeout: 'continue',
                            },
                            { id: 'e', emit: 't.done_all' },
                        ],
                        end: 'hold',
                    },
                },
                c: {
                    any: {
                        trigger: 'op.start',
                        steps: [
                            {
                                id: 'g',
                                gate: { any_of: ['t.e1', 't.e2'] },
                                timeout: 600, on_timeout: 'continue',
                            },
                            { id: 'e', emit: 't.done_any' },
                        ],
                        end: 'hold',
                    },
                },
            },
        });
        const t = PREDICT(op);
        const e1 = fn_mark(t, 'a/m/e1') as { t_s: number };
        const e2 = fn_mark(t, 'a/m/e2') as { t_s: number };
        expect(e1.t_s).toBe(0);
        expect(e2.t_s).toBeGreaterThan(0);
        expect(fn_span(t, 'b/all/g')?.t1_s).toBe(e2.t_s);   // the late term
        expect(fn_span(t, 'c/any/g')?.t1_s).toBe(0);        // the early term
    });
});

describe('predict — op_sar_forest', () => {
    test('one lane per role, count kept as the multiplier', () => {
        const t = PREDICT(SAR());
        const lanes = new Map(t.lanes.map((l) => [l.role, l]));
        for (const r of ['cam_scout', 'sdr_scout', 'searcher', 'ambulance']) {
            expect(lanes.has(r)).toBe(true);
        }
        expect(lanes.get('searcher')?.count).toBe(3);
        expect(lanes.get('searcher')?.vehicle).toBe('copter');
    });

    test('the chain: op.start -> assumed target -> approved release -> dropped -> end', () => {
        const t = PREDICT(SAR());
        // op.start missions start at t = 0
        for (const node of ['cam_scout/wide_search', 'sdr_scout/wide_search_rf',
            'searcher/hold_home']) {
            expect(fn_span(t, node)?.t0_s).toBe(0);
        }
        // sys.target_state has no in-plan producer -> an assumption
        const st = fn_assumed(t, 'sys.target_state');
        expect(st).toBeDefined();
        expect(st?.t_s).toBe(st?.default_s);
        // deliver rides behind it, plus the launch approval wait
        const deliver = fn_span(t, 'ambulance/deliver');
        expect(deliver?.t0_s).toBe((st?.t_s ?? 0) + PREDICT_APPROVAL_S);
        // the payload.release gated action gets the approval window
        const drop = t.spans.find((s) => s.node === 'ambulance/deliver/gen'
            && s.kind === 'action');
        expect(drop).toBeDefined();
        expect((drop?.t1_s ?? 0) - (drop?.t0_s ?? 0)).toBe(PREDICT_APPROVAL_S);
        // payload.dropped marks after the release+approval window
        const dropped = fn_mark(t, 'ambulance/report_drop/report');
        expect(dropped?.event).toBe('payload.dropped');
        expect(dropped?.t_s).toBeGreaterThanOrEqual(drop?.t1_s ?? 0);
        // the op ends at the mark
        expect(t.t_end_nom_s).toBe(dropped?.t_s);
        // sensor missions span activation -> op end
        const watch = fn_span(t, 'sdr_scout/rf_watch');
        expect(watch?.t1_s).toBe(t.t_end_nom_s);
    });

    test('an assumption override shifts downstream by exactly the delta', () => {
        const base = PREDICT(SAR());
        const moved = PREDICT(SAR(), { 'sys.target_state': 300 });
        const dropB = fn_mark(base, 'ambulance/report_drop/report') as { t_s: number };
        const dropM = fn_mark(moved, 'ambulance/report_drop/report') as { t_s: number };
        expect(dropM.t_s - dropB.t_s).toBe(300);
        const delB = fn_span(base, 'ambulance/deliver') as { t0_s: number };
        const delM = fn_span(moved, 'ambulance/deliver') as { t0_s: number };
        expect(delM.t0_s - delB.t0_s).toBe(300);
        // upstream is untouched
        expect(fn_span(moved, 'cam_scout/wide_search')?.t0_s)
            .toBe(fn_span(base, 'cam_scout/wide_search')?.t0_s);
        expect(fn_assumed(moved, 'sys.target_state')?.overridden).toBe(true);
    });
});

describe('predict — node refs resolve', () => {
    test('every span and mark names a real OpGraph node', () => {
        const check = (op: Operation): string[] => {
            const pkgs = fn_packages(op);
            const g: OpGraph = fn_opGraph(op, pkgs);
            const t = fn_predictTimeline(op, pkgs, g, {});
            const ids = new Set(g.nodes.map((n) => n.id));
            const bad: string[] = [];
            for (const s of t.spans) {
                if (!ids.has(s.node)) bad.push(`span:${s.node}`);
            }
            for (const m of t.marks) {
                if (!ids.has(m.node)) bad.push(`mark:${m.node}`);
            }
            return bad;
        };
        expect(check(SAR())).toEqual([]);
        const builtins = fn_builtinTemplates();
        expect(builtins.length).toBeGreaterThan(0);
        for (const b of builtins) {
            const r = b.tpl.kind === 'operation'
                ? fn_newOperationFromTemplate(b.tpl)
                : fn_insertMissionTemplate(null, b.tpl);
            expect(r.ok).toBe(true);
            const bad = check(r.op as Operation);
            expect(bad).toEqual([]);
        }
    });
});
