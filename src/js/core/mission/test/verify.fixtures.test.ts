/**
 * TASK-P5-01 — fixture harness for the verifier (Phase-5 global rule 2).
 *
 * Auto-discovers `test/__fixtures__/verify/<RULE>.{bad,good}.{op,pkg}.json`
 * pairs:
 *   <RULE>.bad.op.json    fn_verifyOperation MUST return >= 1 finding of <RULE>
 *   <RULE>.good.op.json   fn_verifyOperation MUST return 0 findings of <RULE>
 *   <RULE>.bad.pkg.json   same through fn_verifyPackage (package-level rules)
 *   <RULE>.good.pkg.json
 *   <RULE>.ctx.json       optional VerifyCtx sidecar (JSON-able keys only:
 *                         binding, fleet, fences, now, seed — plus a `dem`
 *                         spec decoded by fn_demFromSpec, TASK-P5-04, and
 *                         the P5-06 `dynamic` sampler opts)
 *   <RULE>.<bad|good>.ctx.json
 *                         same shape, wins over <RULE>.ctx.json for that
 *                         kind only (P5-06: the mock seams 'overlap' /
 *                         'nondet' must reach the bad fixture but not the
 *                         good one)
 *
 * …and the reverse: every registered rule MUST have a pair matching its
 * `level` — a rule without its fixture pair fails this suite.
 *
 * Fixtures are read through fs because jest runs in Node; the verify/
 * core itself stays pure (no fs).
 */

import {
    fn_verifyOperation, fn_verifyPackage, fn_registeredRules,
} from '../verify/index';
import { fn_demFromSpec } from '../verify/dem';
import type { Operation, Package } from '../types';
import type { VerifyCtx } from '../verify/types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts). fs/path come in
// through require for the same reason.
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void; toBeNull(): void };
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');
const FIXTURE_DIR = PATH.join(__dirname, '__fixtures__', 'verify');

interface FixturePair {
    rule: string;
    level: 'op' | 'package';
}

function fn_fixtureExists(p_rule: string, p_kind: 'bad' | 'good', p_level: string): boolean {
    return FS.existsSync(PATH.join(FIXTURE_DIR, `${p_rule}.${p_kind}.${p_level}.json`));
}

function fn_loadJson(p_name: string): unknown {
    return JSON.parse(FS.readFileSync(PATH.join(FIXTURE_DIR, p_name), 'utf8'));
}

function fn_loadCtx(p_rule: string, p_kind: 'bad' | 'good'): VerifyCtx {
    const c_kind = PATH.join(FIXTURE_DIR, `${p_rule}.${p_kind}.ctx.json`);
    const c_file = FS.existsSync(c_kind)
        ? c_kind
        : PATH.join(FIXTURE_DIR, `${p_rule}.ctx.json`);
    if (!FS.existsSync(c_file)) return {};
    const ctx = JSON.parse(FS.readFileSync(c_file, 'utf8')) as VerifyCtx;
    // TASK-P5-04 — a ctx.dem spec ({type:'none'|'const'|'grid', …}) decodes
    // to a DemProvider; 'hgt' needs a host tile loader and stays test-side
    if (ctx.dem !== undefined) ctx.dem = fn_demFromSpec(ctx.dem);
    return ctx;
}

/** <RULE>.bad.<level>.json pairs present in the fixture dir. */
function fn_discoverPairs(): FixturePair[] {
    const out: FixturePair[] = [];
    const seen = new Set<string>();
    for (const name of FS.readdirSync(FIXTURE_DIR) as string[]) {
        const m = /^(.*)\.bad\.(op|pkg)\.json$/.exec(name);
        if (m === null) continue;
        const key = `${m[1]}:${m[2]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ rule: m[1], level: m[2] as 'op' | 'package' });
    }
    return out;
}

function fn_verifyFixture(p_pair: FixturePair, p_kind: 'bad' | 'good') {
    const doc = fn_loadJson(`${p_pair.rule}.${p_kind}.${p_pair.level}.json`);
    const ctx = fn_loadCtx(p_pair.rule, p_kind);
    return (p_pair.level === 'op')
        ? fn_verifyOperation(doc as Operation, ctx)
        : fn_verifyPackage(doc as Package, ctx);
}

describe('verify fixtures — every pair behaves', () => {
    const c_pairs = fn_discoverPairs();

    test('at least one fixture pair exists', () => {
        expect(c_pairs.length).toBeGreaterThan(0);
    });

    for (const pair of c_pairs) {
        test(`${pair.rule}: .good.${pair.level}.json exists beside .bad`, () => {
            expect(fn_fixtureExists(pair.rule, 'good', pair.level)).toBe(true);
        });
        test(`${pair.rule}: bad produces >= 1 ${pair.rule} finding`, () => {
            const findings = fn_verifyFixture(pair, 'bad');
            expect(findings.filter((f) => f.rule === pair.rule).length).toBeGreaterThan(0);
        });
        test(`${pair.rule}: good produces no ${pair.rule} finding`, () => {
            const findings = fn_verifyFixture(pair, 'good');
            expect(findings.filter((f) => f.rule === pair.rule).length).toBe(0);
        });
    }
});

describe('verify fixtures — every registered rule has a pair', () => {
    for (const rule of fn_registeredRules()) {
        const c_level = (rule.level === 'package') ? 'pkg' : 'op';
        test(`${rule.id} (${rule.level}) has a ${c_level} fixture pair`, () => {
            expect(fn_fixtureExists(rule.id, 'bad', c_level)).toBe(true);
            expect(fn_fixtureExists(rule.id, 'good', c_level)).toBe(true);
        });
    }
});
