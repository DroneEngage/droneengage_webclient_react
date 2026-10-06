/**
 * TASK-P5-06 — dynamic template checks: sampler determinism, the SAR
 * reference op end-to-end, the ctx.dynamic.mock seams and the
 * counterexample shape every finding carries.
 */

import { fn_verifyOperation } from '../verify/index';
import {
    fn_dynAnchors, fn_dynReport, fn_dynSeed, fn_pinnedCls,
} from '../verify/dynamic';
import type { Operation } from '../types';
import type { VerifyCtx } from '../verify/types';

/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => any;
declare function require(id: string): any;
declare const __dirname: string;
declare const process: { hrtime: { bigint(): bigint } };
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');

const SAR: Operation = JSON.parse(FS.readFileSync(
    PATH.join(__dirname, '__golden__', 'op_sar_full.op.json'), 'utf8'));

const CTX: VerifyCtx = { dynamic: { anchors: 8 }, seed: 42 };

function fn_findings(p_op: Operation, p_ctx: VerifyCtx, p_rule?: string) {
    const out = fn_verifyOperation(p_op, p_ctx);
    return p_rule === undefined ? out : out.filter((f) => f.rule === p_rule);
}

describe('P5-06 sampler', () => {
    test('seed comes from ctx.seed or the op hash prefix', () => {
        expect(fn_dynSeed(SAR, { seed: 42 })).toBe(42);
        const a = fn_dynSeed(SAR, {});
        const b = fn_dynSeed(SAR, {});
        expect(a).toBe(b);
    });

    test('anchors are deterministic, ordered and inside/outside as specced', () => {
        const area = SAR.area as [number, number][];
        const r1 = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
        const r2 = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
        const a1 = fn_dynAnchors(area, 8, r1);
        const a2 = fn_dynAnchors(area, 8, r2);
        expect(JSON.stringify(a1)).toBe(JSON.stringify(a2));
        // 4 vertices + 4 midpoints + 4 outside + centroid + 8 uniform
        expect(a1.length).toBe(4 + 4 + 4 + 1 + 8);
    });

    test('fn_pinnedCls reads target.cls == "…" pins', () => {
        expect(fn_pinnedCls("${target.cls == 'phone'}")).toBe('phone');
        expect(fn_pinnedCls("${target.cls == 'person' && target.st == 'confirmed'}")).toBe('person');
        expect(fn_pinnedCls('${target.conf > 0.5}')).toBe(null);
        expect(fn_pinnedCls(undefined)).toBe(null);
    });

    test('the report is deterministic and cached per (op, ctx)', () => {
        const ctx: VerifyCtx = { dynamic: { anchors: 4 }, seed: 1 };
        const r1 = fn_dynReport(SAR, ctx);
        const r2 = fn_dynReport(SAR, ctx);
        expect(r1).toBe(r2);
        expect(r1.samples).toBeGreaterThan(0);
        expect(r1.instantiations).toBeGreaterThan(0);
        const r3 = fn_dynReport(SAR, { dynamic: { anchors: 4 }, seed: 1 });
        expect(JSON.stringify(r3.seeds)).toBe(JSON.stringify(r1.seeds));
    });
});

describe('P5-06 rules on the SAR reference op', () => {
    test('produces no DYN errors; warnings only where the spec intends', () => {
        const dyn = fn_findings(SAR, CTX).filter((f) => f.rule.startsWith('DYN-'));
        const errors = dyn.filter((f) => f.sev === 'error');
        expect(JSON.stringify(errors, null, 1)).toBe('[]');
        // legit spec-level warnings on the reference op: max_n 6 > the 5
        // free layers (DYN-005), the unc-400 region outlasts a copter
        // (DYN-006) and deliver_med's st=='confirmed' gate never sees a
        // confirmed target in the sampled worlds (DYN-007).
        const rules = [...new Set(dyn.map((f) => f.rule))].sort();
        expect(rules).toEqual(['DYN-005', 'DYN-006', 'DYN-007']);
    });

    test('finishes the small grid quickly', () => {
        const ctx: VerifyCtx = { dynamic: { anchors: 8 }, seed: 1 };
        const t0 = process.hrtime.bigint();
        fn_dynReport(SAR, ctx);
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        expect(ms).toBeLessThan(5000);
    });
});

describe('P5-06 finding shape + mock seams', () => {
    const BASE: Operation = {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'dyn_probe',
        area: [[30.040, 31.040], [30.052, 31.040], [30.052, 31.052], [30.040, 31.052]],
        alt_layers: { base: 40, step: 6, count: 4 },
        events: { 'detect.phone': { target: 'phone', payload: { pos: 'geo', unc_m: 'number', conf: 'number' } } },
        roles: { scout: { count: 3, vehicle: 'copter' } },
        missions: {
            scout: {
                scan: {
                    trigger: { event: 'detect.phone', when: '${target.conf >= 0.5}' },
                    allocate: {
                        policy: 'partition', split: 'strips',
                        region: '${square_around(target.pos, 300)}',
                        clip: 'op.area', max_n: 3, bid_window_s: 5,
                    },
                    gen: { type: 'lawnmower', params: { area: '${alloc.sector}', spacing: 60, alt: '${alloc.layer_alt}' } },
                    end: 'hold',
                },
            },
        },
    };

    test('counterexample data carries anchor, n, seed, template, sample_index', () => {
        const bad: Operation = JSON.parse(JSON.stringify(BASE));
        (bad.missions as any).scout.scan.precheck = ['${self.bat / 0 > 1}'];
        const fs = fn_findings(bad, CTX, 'DYN-001');
        expect(fs.length).toBeGreaterThan(0);
        const d: any = fs[0].data;
        expect(Array.isArray(d.anchor)).toBe(true);
        expect(typeof d.n).toBe('number');
        expect(typeof d.sample_index).toBe('number');
        expect(d.template).toBe('scout.scan');
        expect(typeof d.seed).toBe('number');
        expect(typeof d.preview).toBe('object');
    });

    test('mock overlap produces DYN-004, mock nondet produces DYN-008', () => {
        const o = fn_findings(BASE, { dynamic: { anchors: 2, mock: 'overlap' }, seed: 5 }, 'DYN-004');
        expect(o.length).toBeGreaterThan(0);
        const n = fn_findings(BASE, { dynamic: { anchors: 2, mock: 'nondet' }, seed: 5 }, 'DYN-008');
        expect(n.length).toBeGreaterThan(0);
    });

    test('a when that is always false produces DYN-007', () => {
        const bad: Operation = JSON.parse(JSON.stringify(BASE));
        (bad.missions as any).scout.scan.trigger = {
            event: 'detect.phone', when: '${target.conf > 0.99}',
        };
        const fs = fn_findings(bad, CTX, 'DYN-007');
        expect(fs.length).toBe(1);
        expect(fs[0].sev).toBe('warning');
    });
});

describe('P5-06 worker protocol', () => {
    test('the worker module answers {op,ctx} with start/samples/done', () => {
        // jsdom: self === window — the worker entry just wires
        // self.onmessage/self.postMessage, so the module is exercised
        // in-place (the .ts require hook is what webpack does for the
        // real Worker chunk)
        const posted: { type: string; findings?: unknown[]; samples?: number }[] = [];
        // eslint-disable-next-line no-restricted-globals -- jsdom: `self` stands in for the worker scope
        const g: any = self as any;
        const oldPost = g.postMessage;
        const oldOn = g.onmessage;
        g.postMessage = (m: any) => { posted.push(m); };
        try {
            require('../verify/dynamic.worker');
            expect(typeof g.onmessage).toBe('function');
            g.onmessage({
                data: {
                    op: SAR,
                    ctx: { dynamic: { anchors: 2 }, seed: 3 },
                },
            });
        } finally {
            g.postMessage = oldPost;
            g.onmessage = oldOn;
        }
        const types = posted.map((m) => m.type);
        expect(types).toEqual(['start', 'samples', 'done']);
        const done = posted[2];
        expect(Array.isArray(done.findings)).toBe(true);
        // the whole rule set ran — DYN rules answered with real findings
        const dyn = (done.findings as { rule: string }[]).filter((f) => f.rule.startsWith('DYN-'));
        expect(dyn.length).toBeGreaterThan(0);
    });
});

describe('P5-06 DYN-003 generated legs', () => {
    const AREA = [[30.04, 31.04], [30.052, 31.04], [30.052, 31.052], [30.04, 31.052]];
    const fn_legOp = (p_radius: number): Operation => ({
        fileType: 'de_operation', schema: 'de.operation/2', op: 'dyn_leg',
        area: AREA,
        roles: { scout: { count: 1, vehicle: 'copter' } },
        // a no-fly disc inside the survey, between two lanes' end points
        fences: [{ id: 'nofly', shape: 'circle', center: [30.046, 31.046], radius_m: p_radius,
            keep: 'outside', hard: true }],
        missions: { scout: { scan: {
            trigger: 'manual', end: 'hold',
            gen: { type: 'lawnmower', params: { area: AREA, spacing: 60, alt: 40 } },
        } } },
    } as unknown as Operation);

    test('a lane whose end points are allowed but which cuts a keep-outside fence errors', () => {
        const f = fn_findings(fn_legOp(40), { dynamic: { anchors: 0 }, seed: 1 }, 'DYN-003');
        expect(f.some((x) => x.sev === 'error' && x.msg.includes('generated leg'))).toBe(true);
    });

    test('a fence the lanes pass between is clean', () => {
        expect(fn_findings(fn_legOp(5), { dynamic: { anchors: 0 }, seed: 1 }, 'DYN-003')).toHaveLength(0);
    });
});
