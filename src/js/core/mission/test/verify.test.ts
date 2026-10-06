/**
 * TASK-P5-01 — verifier engine semantics: the VER-000 validator gate,
 * VER-001 crash isolation, `needs` -> info, deterministic ordering, and
 * the ack key. Rules registered here live in this file's module
 * instance only — jest gives every test file a fresh registry, so the
 * fixture suite (verify.fixtures.test.ts) never sees them.
 */

import {
    fn_verifyOperation, fn_verifyPackage, fn_registerRule, fn_ackKey,
    fn_sortFindings, VER_GATE_RULE, VER_CRASH_RULE,
} from '../verify/index';
import type { Finding } from '../verify/types';
import type { Operation, Package } from '../types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toContain(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toHaveLength(expected: number): void;
    toThrow(expected?: unknown): void;
    not: { toBe(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

const VALID_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'engine_test',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            main: {
                trigger: 'op.start',
                end: 'hold',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    { id: 'r', nav: 'rtl' },
                ],
            },
        },
    },
} as unknown as Operation;

describe('verifier engine', () => {
    test('VER-000: validator errors yield exactly one gate error and nothing else', () => {
        const bad = { ...VALID_OP, schema: 'de.operation/WRONG' } as unknown as Operation;
        const findings = fn_verifyOperation(bad);
        expect(findings).toHaveLength(1);
        expect(findings[0].rule).toBe(VER_GATE_RULE);
        expect(findings[0].sev).toBe('error');
        expect(findings[0].msg).toBe('fix validation errors first');
    });

    test('VER-001: a crashing rule becomes an error finding, siblings still run', () => {
        fn_registerRule({
            id: 'TST-CRASH', title: 'throws', level: 'op',
            run() { throw new Error('boom'); },
        });
        fn_registerRule({
            id: 'TST-OK', title: 'emits an info', level: 'op',
            run(input, ctx, emit) { emit({ sev: 'info', msg: 'fine', path: '' }); },
        });
        const findings = fn_verifyOperation(VALID_OP);
        const crash = findings.filter((f) => f.rule === VER_CRASH_RULE);
        expect(crash).toHaveLength(1);
        expect(crash[0].sev).toBe('error');
        expect(crash[0].msg).toContain('rule TST-CRASH crashed: boom');
        expect(findings.some((f) => f.rule === 'TST-OK' && f.msg === 'fine')).toBe(true);
    });

    test('needs: a missing ctx key -> one info per rule, rule skipped', () => {
        let ran = false;
        fn_registerRule({
            id: 'TST-NEEDS', title: 'wants a DEM', level: 'op', needs: ['dem'],
            run() { ran = true; },
        });
        const findings = fn_verifyOperation(VALID_OP);
        const note = findings.filter((f) => f.rule === 'TST-NEEDS');
        expect(note).toHaveLength(1);
        expect(note[0].sev).toBe('info');
        expect(note[0].msg).toBe('not checked — no terrain (DEM) provider configured');
        expect(ran).toBe(false);
    });

    test('needs: all keys present -> the rule runs', () => {
        let ran = false;
        fn_registerRule({
            id: 'TST-NEEDS2', title: 'wants dem + now', level: 'op', needs: ['dem', 'now'],
            run() { ran = true; },
        });
        const dem = { elevation: () => 0, source: 'test' };
        fn_verifyOperation(VALID_OP, { dem, now: 1000 });
        expect(ran).toBe(true);
    });

    test('emit stamps the rule id — a rule cannot file under another id', () => {
        fn_registerRule({
            id: 'TST-STAMP', title: 'stamps', level: 'op',
            run(input, ctx, emit) {
                emit({ sev: 'warning', msg: 'mine', path: 'x' });
            },
        });
        const findings = fn_verifyOperation(VALID_OP);
        const f = findings.find((x) => x.msg === 'mine');
        expect(f !== undefined ? f.rule : '').toBe('TST-STAMP');
    });

    test('ordering: sev, then rule, path, msg — deterministic across runs', () => {
        fn_registerRule({
            id: 'TST-ORD', title: 'order', level: 'op',
            run(input, ctx, emit) {
                emit({ sev: 'info', msg: 'b', path: 'p2' });
                emit({ sev: 'warning', msg: 'a', path: 'p2' });
                emit({ sev: 'error', msg: 'z', path: 'p9' });
                emit({ sev: 'error', msg: 'a', path: 'p1' });
            },
        });
        const a = fn_verifyOperation(VALID_OP);
        const b = fn_verifyOperation(VALID_OP);
        expect(a).toEqual(b);
        const mine = a.filter((f) => f.rule === 'TST-ORD');
        expect(mine.map((f) => `${f.sev}:${f.path}:${f.msg}`)).toEqual([
            'error:p1:a', 'error:p9:z', 'warning:p2:a', 'info:p2:b',
        ]);
    });

    test('fn_ackKey is <rule>@<path>#<msg fingerprint>', () => {
        const key = fn_ackKey({ rule: 'SAF-010', sev: 'warning', msg: 'm', path: 'missions.solo.m1.priority' });
        expect(key.startsWith('SAF-010@missions.solo.m1.priority#')).toBe(true);
        expect(key.length).toBe('SAF-010@missions.solo.m1.priority#'.length + 8);
        // two warnings on one path (two units) get distinct keys; a changed
        // warning never reuses the old ack
        const a = { rule: 'END-002', sev: 'warning' as const, path: 'missions.r', msg: 'unit u1: ~1000 s' };
        expect(fn_ackKey(a)).not.toBe(fn_ackKey({ ...a, msg: 'unit u2: ~1000 s' }));
        expect(fn_ackKey(a)).not.toBe(fn_ackKey({ ...a, msg: 'unit u1: ~1400 s' }));
        expect(fn_ackKey(a)).toBe(fn_ackKey({ ...a }));
    });

    test('fn_sortFindings sorts in place', () => {
        const list: Finding[] = [
            { rule: 'B', sev: 'info', msg: 'x', path: '' },
            { rule: 'A', sev: 'error', msg: 'x', path: '' },
        ];
        fn_sortFindings(list);
        expect(list.map((f) => f.rule)).toEqual(['A', 'B']);
    });

    test('package level: package rules run on fn_verifyPackage, op rules do not', () => {
        let pkgRan = false;
        let opRan = 0;
        fn_registerRule({
            id: 'TST-PKG', title: 'package rule', level: 'package',
            run() { pkgRan = true; },
        });
        fn_registerRule({
            id: 'TST-OPONLY', title: 'op rule', level: 'op',
            run() { opRan += 1; },
        });
        fn_verifyPackage({ schema: 'de.package/2' } as unknown as Package);
        expect(pkgRan).toBe(true);
        expect(opRan).toBe(0);
    });

    test('duplicate rule ids are rejected at registration', () => {
        expect(() => fn_registerRule({ id: 'VER-010', title: 'dup', level: 'op', run() {} }))
            .toThrow("duplicate rule id 'VER-010'");
    });
});
