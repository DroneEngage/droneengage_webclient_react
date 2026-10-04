/**
 * TASK-P4B-04 — template-instantiation conformance suite.
 *
 * `__fixtures__/inst_vectors.json` is the contract shared with the C++
 * twin (de_comm src/de_mission_supervisor/inst/): the same template +
 * ctx must produce the same dynamic segment — FC items, manifest rows
 * and the canonical-JSON SHA-256 — byte for byte. Each case's `expect`
 * is one of:
 *
 *   {items, rows, hash, once_key?, warnings?}   — a generated segment
 *   {skip, index?, once_key?, error?}           — when / once / precheck / approval
 *   {error}                                     — EXPR_ERR <code> <path> / GEN_ERR <msg>
 *
 * Regenerate the expected values deliberately — never automatically:
 *
 *     UPDATE_INST=1 CI=true npm test -- --watchAll=false instantiate
 */

import vectors from './__fixtures__/inst_vectors.json';
import {
    fn_buildInstCtx,
    fn_instantiate,
    fn_onceKey,
    type InstResult,
} from '../instantiate';
import { fn_canonicalJson } from '../canonicalJson';
import { fn_sha256Hex } from '../sha256';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare function require(id: string): { writeFileSync(path: string, data: string): void };
declare const process: { env: Record<string, string | undefined> };
declare const __dirname: string;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    not: { toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

const UPDATE_INST = process.env.UPDATE_INST === '1';

interface InstCase {
    name: string;
    mission: string;
    used_once?: string[];
    template: any;
    ctx: {
        event?: Record<string, unknown> | null;
        target?: Record<string, unknown> | null;
        self?: Record<string, unknown> | null;
        op?: Record<string, unknown> | null;
    };
    expect?: Record<string, unknown>;
}

/** map an InstResult to the fixture's `expect` shape. */
function fn_expectOf(r: InstResult): Record<string, unknown> {
    if (r.ok === true) {
        const out: Record<string, unknown> = { items: r.items, rows: r.rows, hash: r.hash };
        if (r.once_key !== null) out.once_key = r.once_key;
        if (r.warnings.length > 0) out.warnings = r.warnings;
        if (r.near_at_climb.length > 0) out.near_at_climb = r.near_at_climb;
        return out;
    }
    if ('skip' in r) {
        const out: Record<string, unknown> = { skip: r.skip };
        if (r.index !== undefined) out.index = r.index;
        if (r.once_key !== undefined) out.once_key = r.once_key;
        if (r.error !== undefined) out.error = r.error;
        return out;
    }
    return { error: r.error };
}

function fn_run(c: InstCase): Record<string, unknown> {
    const ctx = fn_buildInstCtx(c.ctx ?? {});
    return fn_expectOf(fn_instantiate(c.mission, c.template, ctx, c.used_once ?? []));
}

const FIXTURE = (vectors as unknown) as { v: number; cases: InstCase[] };

if (UPDATE_INST) {
    const out = JSON.parse(JSON.stringify(vectors));
    for (let i = 0; i < out.cases.length; ++i) {
        out.cases[i].expect = fn_run(out.cases[i]);
    }
    require('fs').writeFileSync(
        `${__dirname}/__fixtures__/inst_vectors.json`,
        `${JSON.stringify(out, null, 2)}\n`,
    );
}

describe('TASK-P4B-04 instantiate — conformance vectors', () => {
    for (const c of FIXTURE.cases) {
        // eslint-disable-next-line jest/valid-title -- dynamic vector names
        test(c.name, () => {
            expect(fn_run(c)).toEqual(c.expect);
        });
    }

    test('hash is the canonical-JSON SHA-256 of items', () => {
        const c = FIXTURE.cases[0];
        const r = fn_instantiate(c.mission, c.template, fn_buildInstCtx(c.ctx ?? {}), []);
        expect(r.ok).toBe(true);
        if (r.ok !== true) return;
        expect(r.hash).toBe('sha256:' + fn_sha256Hex(fn_canonicalJson(r.items)));
        expect(r.hash).toBe((c.expect as Record<string, unknown>).hash);
    });

    test('context builder resolves the target from event.p.tid / event.tgt', () => {
        const targets = [{ tid: 't7', cls: 'fire' }];
        const byPayload = fn_buildInstCtx({
            event: { id: 'e1', n: 'sys.target_new', p: { tid: 't7' } }, targets,
        });
        expect(byPayload.target).toEqual({ tid: 't7', cls: 'fire' });
        const byTgt = fn_buildInstCtx({
            event: { id: 'e2', n: 'sys.target_new', tgt: 't7' }, targets,
        });
        expect(byTgt.target).toEqual({ tid: 't7', cls: 'fire' });
        const missing = fn_buildInstCtx({
            event: { id: 'e3', n: 'sys.target_new', tgt: 'zz' }, targets,
        });
        expect(missing.target).toBe(null);
        // an explicit target always wins
        const direct = fn_buildInstCtx({
            event: { id: 'e4', p: { tid: 'zz' } }, targets, target: { tid: 'xx' },
        });
        expect(direct.target).toEqual({ tid: 'xx' });
    });

    test('once_per key forms', () => {
        const c = FIXTURE.cases[0];
        const ctx = fn_buildInstCtx(c.ctx ?? {});
        const t = c.template;
        const targetKey = fn_onceKey(c.mission, t, ctx);
        expect(targetKey).toBe('orbit_track|target|d1');
        const eventTpl = { ...t, trigger: { ...t.trigger, once_per: 'event' } };
        expect(fn_onceKey(c.mission, eventTpl, ctx)).toBe('orbit_track|event|e1');
        const runTpl = { ...t, trigger: { ...t.trigger, once_per: 'run' } };
        expect(fn_onceKey(c.mission, runTpl, ctx)).toBe('orbit_track|run');
        const noneTpl = { ...t, trigger: { type: 'event', event: 'x' } };
        expect(fn_onceKey(c.mission, noneTpl, ctx)).toBe(null);
        // a manual trigger never carries once_per
        const manualTpl = { ...t, trigger: { type: 'manual' } };
        expect(fn_onceKey(c.mission, manualTpl, ctx)).toBe(null);
    });
});
