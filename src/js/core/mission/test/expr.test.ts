/**
 * P4B-02 DE-EXPR/1 conformance + safety tests.
 *
 * The vectors in __fixtures__/expr_vectors.json are the contract shared
 * with the C++ twin (de_comm src/de_mission_supervisor/expr/de_expr):
 * the same src + ctx must produce the identical value — or the identical
 * error code — in both languages. The geo cases exercise the real
 * P4B-03 geo builtins (exprGeo.ts -> geoCore.ts GEO_FUNCTIONS).
 */
import vectors from './__fixtures__/expr_vectors.json';
import {
    fn_parseExpr, fn_evalExpr, fn_exprRoots, fn_isExpr,
    EXPR_MAX_NODES, EXPR_MAX_DEPTH, type ExprAst,
} from '../expr/expr';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and worldModel.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void, timeout?: number): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toMatchObject(expected: unknown): void;
    toBeLessThan(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    toBeGreaterThan(expected: number): void;
};
/* eslint-enable no-unused-vars */

interface VectorCase {
    name: string;
    src: string;
    ctx?: Record<string, unknown>;
    expect?: unknown;
    error?: string;
    roots?: string[];
    geo?: boolean;
    skip?: string;
}

const CASES = (vectors as unknown as { cases: VectorCase[] }).cases;

function fn_runCase(c: VectorCase): void {
    const parsed = fn_parseExpr(c.src);
    if (c.error !== undefined) {
        // the case pins an error: either the parse fails with the code,
        // or the parse succeeds and the eval fails with it
        const r = parsed.ok ? fn_evalExpr(parsed.ast, c.ctx ?? {}) : parsed;
        expect(r.ok).toBe(false);
        expect(r.ok ? '' : r.error).toBe(c.error);
        return;
    }
    expect(parsed.ok).toBe(true);
    const r = parsed.ok ? fn_evalExpr(parsed.ast, c.ctx ?? {}) : null;
    expect(r === null ? false : r.ok).toBe(true);
    expect(r !== null && r.ok ? r.value : '__eval_error__').toEqual(c.expect);
    const roots = parsed.ok ? fn_exprRoots(parsed.ast) : [];
    expect(roots).toEqual(c.roots ?? roots);        // skipped when unpinned
}

describe('P4B-02 DE-EXPR/1 — conformance vectors', () => {
    let geoCases = 0;
    for (const c of CASES) {
        if (c.skip !== undefined) continue;
        if (c.geo === true) ++geoCases;
        // eslint-disable-next-line jest/valid-title -- dynamic vector names
        test(c.name, () => {
            fn_runCase(c);
        });
    }
    test('geo builtins are covered by the vectors (P4B-03)', () => {
        expect(geoCases).toBeGreaterThan(0);
    });
});

describe('P4B-02 DE-EXPR/1 — fn_isExpr surface form', () => {
    test('${...} strings only', () => {            // eslint-disable-line no-template-curly-in-string -- intentional literal
        /* eslint-disable no-template-curly-in-string -- intentional literals */
        expect(fn_isExpr('${1 + 2}')).toBe(true);
        expect(fn_isExpr('${}')).toBe(true);
        expect(fn_isExpr('${a}b}')).toBe(true);         // .* is greedy
        expect(fn_isExpr('x${1}')).toBe(false);
        expect(fn_isExpr('${1')).toBe(false);
        expect(fn_isExpr('${a}\n')).toBe(false);
        expect(fn_isExpr('')).toBe(false);
        expect(fn_isExpr(42)).toBe(false);
        expect(fn_isExpr(null)).toBe(false);
        expect(fn_isExpr(['${1}'])).toBe(false);
        /* eslint-enable no-template-curly-in-string */
    });
});

describe('P4B-03 DE-EXPR/1 — geo builtins (real layer)', () => {
    test('geo builtins evaluate args then call the geo core', () => {
        const p = fn_parseExpr('dist([31, 35], [31, 35.1])');
        expect(p.ok).toBe(true);
        const r = p.ok ? fn_evalExpr(p.ast, {}) : p;
        expect(r).toMatchObject({ ok: true, value: 9531.28 });
    });
    test('geo arity is checked after argument evaluation', () => {
        const p = fn_parseExpr('dist(a)');
        expect(p.ok).toBe(true);
        const r = p.ok ? fn_evalExpr(p.ast, {}) : p;
        expect(r).toMatchObject({ ok: false, error: 'arity' });
    });
});

describe('P4B-02 DE-EXPR/1 — fn_exprRoots', () => {
    test('roots are the sorted unique bare identifiers', () => {
        const p = fn_parseExpr('dist(event.a, self.pos) + other_thing');
        expect(p.ok).toBe(true);
        expect(p.ok ? fn_exprRoots(p.ast) : [])
            .toEqual(['event', 'other_thing', 'self']);
    });
    test('member keys and call names are not roots', () => {
        const p = fn_parseExpr('min(a.b, max(c.d, 1)) + e');
        expect(p.ok).toBe(true);
        expect(p.ok ? fn_exprRoots(p.ast) : []).toEqual(['a', 'c', 'e']);
    });
});

describe('P4B-02 DE-EXPR/1 — fuzz: 10 000 random strings never throw', () => {
    test('parse/eval always return a result and stay under the limits', () => {
        // deterministic LCG — same corpus every run
        const SEED = 123456789;
        let seed = SEED;
        const rnd = (): number => {
            seed = (seed * 1103515245 + 12345) >>> 0;
            return (seed >>> 8) / 16777216;
        };
        const ALPH = "abcminez0123456789'\"()[]{},.+-*/%<>=!&|_${} \t\n";
        const ctx = { a: [1, 2, 3], b: { x: 5, y: 's' }, c: 'hi',
                      d: true, e: null, event: { p: { x: 2 } } };
        let parsed = 0, evaluated = 0, rejected = 0, threw = 0;
        const slow: string[] = [];
        let badSrc: string | null = null;
        let badIdx = -1;
        const SLOW_MS = 5;
        // A single sample over SLOW_MS is almost always scheduler
        // preemption, not the evaluator — this test once flaked only
        // while the host was saturated by other jobs (A2.5). Re-measure
        // the same input and keep the best time: scheduling jitter
        // disappears on retry, a genuinely slow input stays slow.
        const remeasure = (again: () => void, first: number): number => {
            let best = first;
            for (let k = 0; k < 5 && best > SLOW_MS; ++k) {
                const t = performance.now();
                again();
                const dt = performance.now() - t;
                if (dt < best) best = dt;
            }
            return best;
        };
        const countNodes = (n: ExprAst): number => {
            let k = 1;
            if (n.a !== undefined) for (const c of n.a) k += countNodes(c);
            return k;
        };
        const maxDepth = (n: ExprAst): number => {
            let d = 0;
            if (n.a !== undefined) for (const c of n.a) d = Math.max(d, maxDepth(c));
            return d + 1;
        };
        for (let i = 0; i < 10000; ++i) {
            const len = rnd() < 0.85
                ? Math.floor(rnd() * 80)
                : Math.floor(rnd() * 620);      // ~15% probe the length cap
            let src = '';
            for (let j = 0; j < len; ++j) {
                src += ALPH[Math.floor(rnd() * ALPH.length)];
            }
            let okShape = true;
            try {
                const t0 = performance.now();
                const p = fn_parseExpr(src);
                let tParse = performance.now() - t0;
                if (tParse > SLOW_MS) {
                    tParse = remeasure(() => { fn_parseExpr(src); }, tParse);
                    if (tParse > SLOW_MS) {
                        slow.push(`parse i=${i} seed=${SEED} ` +
                            `${tParse.toFixed(1)}ms ${JSON.stringify(src)}`);
                    }
                }
                if (p.ok) {
                    ++parsed;
                    okShape = countNodes(p.ast) <= EXPR_MAX_NODES &&
                              maxDepth(p.ast) <= EXPR_MAX_DEPTH;
                    const t1 = performance.now();
                    const r = fn_evalExpr(p.ast, ctx);
                    let tEval = performance.now() - t1;
                    if (tEval > SLOW_MS) {
                        tEval = remeasure(
                            () => { fn_evalExpr(p.ast, ctx); }, tEval);
                        if (tEval > SLOW_MS) {
                            slow.push(`eval i=${i} seed=${SEED} ` +
                                `${tEval.toFixed(1)}ms ${JSON.stringify(src)}`);
                        }
                    }
                    ++evaluated;
                    // an eval error is {ok:false, error, path:'src:<n>'}
                    okShape = okShape && (r.ok ||
                        (typeof r.error === 'string' && r.path.startsWith('src:')));
                } else {
                    ++rejected;
                    okShape = typeof p.error === 'string' &&
                              p.path.startsWith('src:');
                }
            } catch {
                ++threw;
            }
            if (!okShape && badSrc === null) { badSrc = src; badIdx = i; }
        }
        // the messages carry seed + index so a future flake is diagnosable
        expect(badSrc === null ? null : `i=${badIdx} seed=${SEED} ` +
            JSON.stringify(badSrc)).toBe(null);  // every result had the right shape
        expect(threw).toBe(0);
        expect(parsed + rejected).toBe(10000);  // every parse returned a result
        expect(evaluated).toBe(parsed);         // every ast evaluated a result
        // DE-EXPR/1: <= 1 ms per evaluation on a laptop; any input still
        // over the bar after re-measurement is a real slowdown, listed
        // here with its corpus index and source
        expect(slow).toEqual([]);
    }, 120000);
});
