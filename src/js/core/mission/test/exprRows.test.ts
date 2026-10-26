/**
 * MP-0349 (WHEN-2) — the condition rows model and the rows → '${…}'
 * serializer. Every produced string must parse as DE-EXPR.
 */

import {
    fn_numLit, fn_rowProblem, fn_rowsToExpr, fn_groupProblems, fn_exprToRows,
    type CondGroup, type CondRow,
} from '../expr/exprRows';
import { fn_parseExpr } from '../expr/expr';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    toContain(needle: unknown): void;
};
/* eslint-enable no-unused-vars */
/* eslint-disable no-template-curly-in-string -- intentional '${…}' literals */

function fn_all(p_rows: CondRow[], p_groups: CondGroup[] = []): CondGroup {
    return { match: 'all', rows: p_rows, groups: p_groups };
}

/** serialize and assert the result parses (the wrapper stripped). */
function fn_expr(p_g: CondGroup): string {
    const s = fn_rowsToExpr(p_g);
    if (s !== '') expect(fn_parseExpr(s.slice(2, -1)).ok).toBe(true);
    return s;
}

describe('exprRows — fn_rowsToExpr', () => {
    it("a one-item 'is one of' row is written as ==", () => {
        expect(fn_expr(fn_all([
            { field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['person'] } },
        ]))).toBe("${target.cls == 'person'}");
    });

    it('two items become in(…), joined with && to a number row', () => {
        expect(fn_expr(fn_all([
            { field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['person', 'phone'] } },
            { field: 'target.conf', op: 'ge', value: { kind: 'num', v: 0.6 } },
        ]))).toBe("${in(target.cls, ['person', 'phone']) && target.conf >= 0.6}");
    });

    it('a sub-group of 2+ rows is wrapped in parentheses', () => {
        expect(fn_expr(fn_all(
            [{ field: 'target.st', op: 'eq', value: { kind: 'str', v: 'confirmed' } }],
            [{ match: 'any', groups: [], rows: [
                { field: 'self.bat', op: 'ge', value: { kind: 'num', v: 40 } },
                { field: 'self.role', op: 'eq', value: { kind: 'str', v: 'reserve' } },
            ] }],
        ))).toBe("${target.st == 'confirmed' && (self.bat >= 40 || self.role == 'reserve')}");
    });

    it('a one-row sub-group is inlined; an empty one is skipped', () => {
        expect(fn_expr(fn_all(
            [{ field: 'target.st', op: 'eq', value: { kind: 'str', v: 'confirmed' } }],
            [{ match: 'any', groups: [], rows: [{ field: 'event.p.ok', op: 'eq', value: { kind: 'bool', v: true } }] },
                { match: 'any', groups: [], rows: [] }],
        ))).toBe("${target.st == 'confirmed' && event.p.ok == true}");
    });

    it('a path value is written as the bare field', () => {
        expect(fn_expr(fn_all([
            { field: 'target.conf', op: 'ge', value: { kind: 'path', v: 'op.params.min_conf' } },
        ]))).toBe('${target.conf >= op.params.min_conf}');
    });

    it("an empty top group means 'no condition'", () => {
        expect(fn_rowsToExpr(fn_all([]))).toBe('');
        expect(fn_rowsToExpr(fn_all([], [{ match: 'any', rows: [], groups: [] }]))).toBe('');
    });

    it('negative and tiny numbers still parse', () => {
        expect(fn_expr(fn_all([
            { field: 'self.bat', op: 'gt', value: { kind: 'num', v: -1 } },
            { field: 'target.conf', op: 'gt', value: { kind: 'num', v: 1e-7 } },
        ]))).toBe('${self.bat > -1 && target.conf > 0.0000001}');
    });
});

describe('exprRows — fn_numLit', () => {
    it('plain decimal text, no exponent', () => {
        expect(fn_numLit(0.5)).toBe('0.5');
        expect(fn_numLit(40)).toBe('40');
        expect(fn_numLit(1e-7)).toBe('0.0000001');
        expect(fn_numLit(-3)).toBe('-3');
        expect(fn_numLit(-0)).toBe('0');
    });
});

describe('exprRows — fn_rowProblem / fn_groupProblems', () => {
    it("a quote in a value can't be written", () => {
        expect(fn_rowProblem({ field: 'target.cls', op: 'eq', value: { kind: 'str', v: "survivor's phone" } }))
            .toBe("text can't contain '");
        expect(fn_rowProblem({ field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['person', "it's"] } }))
            .toBe("text can't contain '");
    });

    it('an empty list, NaN, a missing field and op/value mismatch are reported', () => {
        expect(fn_rowProblem({ field: 'target.cls', op: 'in', value: { kind: 'strs', v: [] } }))
            .toBe('pick at least one value');
        expect(fn_rowProblem({ field: 'self.bat', op: 'ge', value: { kind: 'num', v: NaN } }))
            .toBe('enter a number, like 40');
        expect(fn_rowProblem({ field: '', op: 'eq', value: { kind: 'str', v: 'person' } }))
            .toBe('pick a field');
        expect(fn_rowProblem({ field: 'target.cls', op: 'eq', value: { kind: 'strs', v: ['person'] } }))
            .toBe('internal: op/value mismatch');
        expect(fn_rowProblem({ field: 'target.cls', op: 'eq', value: { kind: 'str', v: 'person' } })).toBeNull();
    });

    it('problems carry a row path and the 512-byte limit is checked', () => {
        const c_long = 'x'.repeat(600);
        const c_problems = fn_groupProblems(fn_all(
            [{ field: 'target.cls', op: 'eq', value: { kind: 'str', v: c_long } }],
            [{ match: 'any', groups: [], rows: [{ field: 'self.bat', op: 'ge', value: { kind: 'num', v: NaN } }] }],
        ));
        expect(c_problems.map((p) => p.path)).toEqual(['g0.0', '']);
        expect(c_problems[1].message).toContain('/512 bytes');
    });
});

describe('exprRows — fn_exprToRows (MP-0350)', () => {
    it("returns null for what the builder can't show", () => {
        expect(fn_exprToRows('${dist(target.pos, self.pos) < 50}')).toBeNull();
        expect(fn_exprToRows("${self.bat > 40 || (target.st == 'confirmed' && (self.bat > 20 || self.role == 'reserve'))}"))
            .toBeNull();
        expect(fn_exprToRows('${target.cls ==}')).toBeNull();
        expect(fn_exprToRows('target.cls')).toBeNull();
    });

    it('reads a sub-group as one row plus one group of two rows', () => {
        expect(fn_exprToRows("${target.st == 'confirmed' && (self.bat >= 40 || self.role == 'reserve')}")).toEqual({
            match: 'all',
            rows: [{ field: 'target.st', op: 'eq', value: { kind: 'str', v: 'confirmed' } }],
            groups: [{ match: 'any', groups: [], rows: [
                { field: 'self.bat', op: 'ge', value: { kind: 'num', v: 40 } },
                { field: 'self.role', op: 'eq', value: { kind: 'str', v: 'reserve' } },
            ] }],
        });
    });

    it('mirrors a literal on the left', () => {
        expect(fn_exprToRows('${0.6 <= target.conf}')).toEqual({
            match: 'all', groups: [],
            rows: [{ field: 'target.conf', op: 'ge', value: { kind: 'num', v: 0.6 } }],
        });
    });

    it("keeps == 'x' as eq, reads in(), negatives and field values", () => {
        expect(fn_exprToRows("${in(target.cls, ['person', 'phone']) || self.bat > -1 || target.conf >= op.params.min_conf}"))
            .toEqual({ match: 'any', groups: [], rows: [
                { field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['person', 'phone'] } },
                { field: 'self.bat', op: 'gt', value: { kind: 'num', v: -1 } },
                { field: 'target.conf', op: 'ge', value: { kind: 'path', v: 'op.params.min_conf' } },
            ] });
        expect(fn_exprToRows("${target.cls == 'person'}")?.rows[0].op).toBe('eq');
    });

    it('never throws on junk', () => {
        for (const s of ['', '${', '${}', 'a'.repeat(600), '${' + 'a'.repeat(600) + '}']) {
            expect(fn_exprToRows(s)).toBeNull();
        }
    });
});
