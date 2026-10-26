/**
 * MP-0350 (WHEN-3) — every `when` shipped in the golden ops and the
 * library templates opens in the builder (fn_exprToRows is not null)
 * and saves back to the same AST (source offsets p / depth d ignored).
 */

import { fn_exprToRows, fn_rowsToExpr } from '../expr/exprRows';
import { fn_parseExpr } from '../expr/expr';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(n: number): void;
    not: { toBeNull(): void };
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');

/** every string value of a key named 'when', anywhere in the JSON. */
function fn_collectWhens(p_node: unknown, p_out: string[]): void {
    if (Array.isArray(p_node)) {
        for (const it of p_node) fn_collectWhens(it, p_out);
    } else if (p_node !== null && typeof p_node === 'object') {
        for (const [k, v] of Object.entries(p_node as Record<string, unknown>)) {
            if (k === 'when' && typeof v === 'string') p_out.push(v);
            else fn_collectWhens(v, p_out);
        }
    }
}

function fn_whensIn(p_dir: string, p_suffix: string): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (const f of FS.readdirSync(p_dir).filter((n: string) => n.endsWith(p_suffix)).sort()) {
        const c_list: string[] = [];
        fn_collectWhens(JSON.parse(FS.readFileSync(PATH.join(p_dir, f), 'utf8')), c_list);
        for (const w of c_list) out.push([f, w]);
    }
    return out;
}

/** the AST of '${…}' without source offsets (p) and depths (d). */
function fn_astOf(p_src: string): unknown {
    const c_parsed = fn_parseExpr(p_src.slice(2, -1));
    if (!c_parsed.ok) return { error: c_parsed.error };
    return JSON.parse(JSON.stringify(c_parsed.ast, (k, v) => ((k === 'p' || k === 'd') ? undefined : v)));
}

const WHENS = [
    ...fn_whensIn(PATH.join(__dirname, '__golden__'), '.op.json'),
    ...fn_whensIn(PATH.join(__dirname, '..', 'library'), '.template.json'),
];

describe('exprRows — golden and library round-trip', () => {
    it('finds the shipped conditions', () => {
        expect(WHENS.length).toBeGreaterThan(5);
    });

    for (const [file, w] of WHENS) {
        it(`${file}: ${w}`, () => {
            const c_rows = fn_exprToRows(w);
            expect(c_rows).not.toBeNull();
            if (c_rows === null) return;
            expect(fn_astOf(fn_rowsToExpr(c_rows))).toEqual(fn_astOf(w));
        });
    }
});
