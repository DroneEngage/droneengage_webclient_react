/**
 * TASK-VG-03 — verify/gate.ts unit tests: the ONE pure deploy verdict
 * both send paths (wizard PREPARE, legacy 1085 upload) share.
 *
 * Covers the four residuals from the B6 review:
 *   R1  a crashed DYN rule (VER-001 with data.rule 'DYN-*') survives the
 *       worker-output filter — it was dropped before and the gate saw a
 *       clean run;
 *   R2  an 8-anchor editor run never satisfies the deploy gate (P5-06:
 *       N = 20 at deploy), and a run still in progress blocks;
 *   R3  a failed worker run says "failed", not "have not run";
 *   R4  errors / un-acked warnings / the package re-check are one pure
 *       verdict, not three copies.
 */

import {
    fn_verifyOperation, fn_ackKey,
    fn_dynSig, fn_dynRunFromWorker, fn_dynRunFailed, fn_mergeDynamic,
    fn_packageFindings, fn_deployVerdict,
    VER_DYN_PENDING_RULE, DEPLOY_ANCHORS,
} from '../verify/index';
import { compileOperation } from '../compile';
import { fn_packageWire } from '../packageHash';
import type { Operation, Package } from '../types';
import type { Finding } from '../verify/types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and verify.fixtures.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    not: {
        toBe(expected: unknown): void;
        toBeNull(): void;
        toBeUndefined(): void;
        toContain(expected: unknown): void;
    };
};
declare function require(id: string): any;
/* eslint-enable no-unused-vars */

const OP_TEMPLATE = require('./__fixtures__/verify/DYN-005.good.op.json') as Operation;

const OP_PLAIN = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'gate_plain',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            main: {
                trigger: 'op.start', end: 'rtl',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    { id: 'r', nav: 'rtl' },
                ],
            },
        },
    },
} as unknown as Operation;

const BINDING = { scout: ['u1', 'u2', 'u3'] };
const SIG = fn_dynSig(OP_TEMPLATE, BINDING);
const LIVE = fn_verifyOperation(OP_TEMPLATE, { binding: BINDING });

const fn_isPending = (f: Finding): boolean => f.rule === VER_DYN_PENDING_RULE;

describe('gate.fn_dynSig — the run identity', () => {
    test('binding party order does not change the signature', () => {
        expect(fn_dynSig(OP_TEMPLATE, { scout: ['u3', 'u1', 'u2'] })).toBe(SIG);
        expect(fn_dynSig(OP_TEMPLATE, { scout: ['u1', 'u2'] })).not.toBe(SIG);
        expect(fn_dynSig(OP_TEMPLATE, undefined)).not.toBe(SIG);
    });
});

describe('gate.fn_dynRunFromWorker — what a run keeps (R1)', () => {
    test('DYN-* rows and VER-001 crashes attributed to a DYN rule survive', () => {
        const c_run = fn_dynRunFromWorker(SIG, DEPLOY_ANCHORS, [
            { rule: 'DYN-003', sev: 'error', path: 'missions.scout.scan', msg: 'generated point outside op.area' },
            { rule: 'VER-001', sev: 'error', path: '', msg: 'rule DYN-003 crashed: boom', data: { rule: 'DYN-003' } },
            { rule: 'VER-001', sev: 'error', path: '', msg: 'rule SAF-022 crashed: boom', data: { rule: 'SAF-022' } },
            { rule: 'LIV-002', sev: 'warning', path: 'missions.scout.scan', msg: 'not a template finding' },
            'not a finding',
        ]);
        expect(c_run.anchors).toBe(DEPLOY_ANCHORS);
        expect(c_run.findings).toHaveLength(2);
        expect(c_run.findings.some((f: Finding) => f.rule === 'VER-001'
            && f.data?.rule === 'DYN-003')).toBe(true);
    });

    test('a crash row reaches the deploy merge as an error', () => {
        const c_run = fn_dynRunFromWorker(SIG, DEPLOY_ANCHORS, [
            { rule: 'VER-001', sev: 'error', path: '', msg: 'rule DYN-003 crashed: boom', data: { rule: 'DYN-003' } },
        ]);
        const c_merged = fn_mergeDynamic(LIVE, OP_TEMPLATE, SIG, c_run,
            { running: false, minAnchors: DEPLOY_ANCHORS });
        expect(c_merged.some((f) => f.rule === 'VER-001')).toBe(true);
        // the live "DYN not checked" infos are gone — the run replaced them
        expect(c_merged.some((f) => f.rule.startsWith('DYN-')
            && f.data?.skipped === true)).toBe(false);
        expect(c_merged.some(fn_isPending)).toBe(false);
    });
});

describe('gate.fn_mergeDynamic — deploy versus display merge (R2/R3)', () => {
    test('an 8-anchor clean run shows findings live but fails the deploy merge', () => {
        const c_run = fn_dynRunFromWorker(SIG, 8, []);
        const c_display = fn_mergeDynamic(LIVE, OP_TEMPLATE, SIG, c_run,
            { running: false, minAnchors: 1 });
        const c_deploy = fn_mergeDynamic(LIVE, OP_TEMPLATE, SIG, c_run,
            { running: false, minAnchors: DEPLOY_ANCHORS });
        expect(c_display.some(fn_isPending)).toBe(false);
        const c_pending = c_deploy.filter(fn_isPending);
        expect(c_pending).toHaveLength(1);
        expect(c_pending[0].sev).toBe('error');
        expect(c_pending[0].msg).toContain('8 sample anchors');
        expect(c_pending[0].msg).toContain(`${DEPLOY_ANCHORS}`);
    });

    test('a run in progress reports "running", even over a matching run', () => {
        const c_run = fn_dynRunFromWorker(SIG, DEPLOY_ANCHORS, []);
        for (const c_stored of [null, c_run]) {
            const c_merged = fn_mergeDynamic(LIVE, OP_TEMPLATE, SIG, c_stored,
                { running: true, minAnchors: DEPLOY_ANCHORS });
            const c_pending = c_merged.filter(fn_isPending);
            expect(c_pending).toHaveLength(1);
            expect(c_pending[0].msg).toContain('running');
        }
    });

    test('a failed run says "failed", not "have not run"', () => {
        const c_run = fn_dynRunFailed(SIG, DEPLOY_ANCHORS, 'worker exploded');
        const c_merged = fn_mergeDynamic(LIVE, OP_TEMPLATE, SIG, c_run,
            { running: false, minAnchors: DEPLOY_ANCHORS });
        const c_pending = c_merged.filter(fn_isPending);
        expect(c_pending).toHaveLength(1);
        expect(c_pending[0].msg).toContain('template checks failed: worker exploded');
        expect(c_pending[0].msg).not.toContain('have not run');
    });

    test('no run and a stale run both say "have not run"', () => {
        const c_run = fn_dynRunFromWorker('other-sig', DEPLOY_ANCHORS, []);
        for (const c_stored of [null, c_run]) {
            const c_merged = fn_mergeDynamic(LIVE, OP_TEMPLATE, SIG, c_stored,
                { running: false, minAnchors: DEPLOY_ANCHORS });
            const c_pending = c_merged.filter(fn_isPending);
            expect(c_pending).toHaveLength(1);
            expect(c_pending[0].msg).toContain('have not run');
        }
    });

    test('a matching full run merges its findings and no pending row', () => {
        const c_dyn: Finding = {
            rule: 'DYN-003', sev: 'error', path: 'missions.scout.scan',
            msg: 'generated point outside op.area',
        };
        const c_run = fn_dynRunFromWorker(SIG, DEPLOY_ANCHORS, [c_dyn]);
        const c_merged = fn_mergeDynamic(LIVE, OP_TEMPLATE, SIG, c_run,
            { running: false, minAnchors: DEPLOY_ANCHORS });
        expect(c_merged.some((f) => f.rule === 'DYN-003')).toBe(true);
        expect(c_merged.some(fn_isPending)).toBe(false);
    });

    test('a non-template op is left alone', () => {
        const c_live = fn_verifyOperation(OP_PLAIN, {});
        for (const c_opts of [
            { running: false, minAnchors: DEPLOY_ANCHORS },
            { running: true, minAnchors: 1 },
        ]) {
            const c_merged = fn_mergeDynamic(c_live, OP_PLAIN, 'sig', null, c_opts);
            expect(c_merged.some(fn_isPending)).toBe(false);
        }
    });

    test('the single VER-000 gate row is returned unchanged', () => {
        const c_broken = { fileType: 'de_operation' } as unknown as Operation;
        const c_live = fn_verifyOperation(c_broken, {});
        expect(c_live).toHaveLength(1);
        expect(c_live[0].rule).toBe('VER-000');
        const c_merged = fn_mergeDynamic(c_live, c_broken, 'sig', null,
            { running: false, minAnchors: DEPLOY_ANCHORS });
        expect(c_merged).toEqual(c_live);
    });
});

describe('gate.fn_deployVerdict — the single verdict (R4)', () => {
    test('errors list the findings verbatim as "<rule>: <msg>"', () => {
        const c_f: Finding = {
            rule: VER_DYN_PENDING_RULE, sev: 'error', path: '',
            msg: 'template checks have not run',
        };
        const c_v = fn_deployVerdict([c_f], new Set());
        expect(c_v.ok).toBe(false);
        expect(c_v.errors).toEqual([
            { path: '', message: `${VER_DYN_PENDING_RULE}: template checks have not run` },
        ]);
    });

    test('a warning blocks until its ack key is present', () => {
        const c_w: Finding = {
            rule: 'DYN-005', sev: 'warning', path: 'missions.scout.scan',
            msg: 'fewer free layers than n',
        };
        const c_blocked = fn_deployVerdict([c_w], new Set());
        expect(c_blocked.ok).toBe(false);
        expect(c_blocked.errors[0].message).toContain('DYN-005 needs acknowledgement');
        expect(fn_deployVerdict([c_w], new Set([fn_ackKey(c_w)])).ok).toBe(true);
    });

    test('a tampered wire hash fails with roles.<role>.package prefix', () => {
        const c_res = compileOperation(OP_PLAIN, { role: 'solo', vehicle: 'copter' }, { fleet: true });
        expect(c_res.ok).toBe(true);
        const c_wire = fn_packageWire(c_res.package as Package);
        expect(fn_packageFindings(c_wire)).toHaveLength(0);
        const c_v = fn_deployVerdict([], new Set(), {
            solo: { ...c_wire, hash: `sha256:${'0'.repeat(64)}` },
        });
        expect(c_v.ok).toBe(false);
        expect(c_v.errors.some((e) => e.path.startsWith('roles.solo.package')
            && e.message.indexOf('SAF-004') === 0)).toBe(true);
    });

    test('a clean op with clean wires passes', () => {
        const c_res = compileOperation(OP_PLAIN, { role: 'solo', vehicle: 'copter' }, { fleet: true });
        const c_wire = fn_packageWire(c_res.package as Package);
        const c_v = fn_deployVerdict([], new Set(), { solo: c_wire });
        expect(c_v.ok).toBe(true);
        expect(c_v.errors).toHaveLength(0);
    });
});
