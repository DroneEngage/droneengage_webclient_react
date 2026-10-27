/**
 * MP-0353 (WHEN-6) — fn_exprHint: the friendly correction shown under
 * the Expression tab's input when fn_parseExpr rejects the typed text.
 * One case per hint rule, in the order fn_exprHint checks them.
 */

import { fn_parseExpr } from '../expr/expr';
import { fn_exprHint } from '../expr/exprHints';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toContain(needle: unknown): void;
};
/* eslint-enable no-unused-vars */
/* eslint-disable no-template-curly-in-string -- intentional '${…}' literals */

/** parse p_inner (must fail) and hand the result to fn_exprHint. */
function fn_hint(p_inner: string): string {
    const c_parsed = fn_parseExpr(p_inner);
    if (c_parsed.ok === true) throw new Error(`expected a parse error for: ${p_inner}`);
    return fn_exprHint(p_inner, c_parsed);
}

describe('exprHints — fn_exprHint', () => {
    it("a lone '=' points at ==", () => {
        expect(fn_hint("target.cls = 'person'")).toBe('use == to compare, not =');
    });

    it('a double quote points at single quotes', () => {
        expect(fn_hint('target.cls == "person"')).toBe("use single quotes 'like this'");
    });

    it("the words ' and ' / ' or ' point at && / ||", () => {
        expect(fn_hint("target.st == 'confirmed' and self.bat > 40")).toBe('use && / ||');
        expect(fn_hint("target.st == 'confirmed' or self.bat > 40")).toBe('use && / ||');
    });

    it("a number starting with '.' wants a leading 0", () => {
        expect(fn_hint('target.conf > .6')).toBe('write 0.6, not .6');
    });

    it('an exponent wants the number written in full', () => {
        expect(fn_hint('self.bat > 1e3')).toBe('write the number in full');
    });

    it("'event.<payload>' points at 'event.p.<payload>'", () => {
        expect(fn_hint('event.cls ==')).toBe('payload fields are event.p.cls');
        // the envelope members stay legal — no payload hint for them
        expect(fn_exprHint('event.src ==', { error: 'syntax', path: 'src:12' }))
            .toBe('check the syntax near position 12');
    });

    it('anything else falls back to the error position', () => {
        expect(fn_hint('self.bat >=')).toBe('check the syntax near position 11');
    });

    it("'!=', '<=' and '>=' are not mistaken for a lone '='", () => {
        expect(fn_hint('target.cls !=')).toBe('check the syntax near position 13');
        expect(fn_hint('self.bat <=')).toBe('check the syntax near position 11');
    });
});
