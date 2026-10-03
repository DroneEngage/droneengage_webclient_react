/**
 * TASK-02 — canonicalJson.test.ts
 *
 * The canonical form is the cross-language contract: every value serializes
 * to exactly one byte sequence. These tests pin the sorting, escaping and
 * number rules; packageHash.test.ts pins the hashing.
 */
import { fn_canonicalJson } from '../canonicalJson';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toThrow(expected?: unknown): void;
};
/* eslint-enable no-unused-vars */

describe('fn_canonicalJson', () => {
    it('sorts object keys recursively (UTF-16 code unit order)', () => {
        const v = { b: { z: 1, a: 2 }, a: [3], A: 0 };
        // 'A' (0x41) sorts before 'a' (0x61), 'a' before 'b'
        expect(fn_canonicalJson(v)).toBe('{"A":0,"a":[3],"b":{"a":2,"z":1}}');
    });

    it('emits no whitespace', () => {
        expect(fn_canonicalJson({ a: [1, 2], b: { c: 'd' } })).toBe('{"a":[1,2],"b":{"c":"d"}}');
    });

    it('escapes strings like JSON.stringify; non-ASCII stays raw', () => {
        expect(fn_canonicalJson('a"b\\c\n')).toBe('"a\\"b\\\\c\\n"');
        expect(fn_canonicalJson('tab\tctrl\x01')).toBe('"tab\\tctrl\\u0001"');
        expect(fn_canonicalJson('بحث 🔍')).toBe('"بحث 🔍"');
    });

    it('formats numbers per Number.prototype.toString', () => {
        const table: [number, string][] = [
            [30.1, '30.1'],
            [40, '40'],
            [0, '0'],
            [-0, '0'],                     // -0 normalizes to "0"
            [0.000001, '0.000001'],
            [1e-7, '1e-7'],
            [-4.5e-7, '-4.5e-7'],
            [1e21, '1e+21'],
            [5e-324, '5e-324'],            // Number.MIN_VALUE
            [1.7976931348623157e308, '1.7976931348623157e+308'],
        ];
        for (const [n, s] of table) {
            expect(fn_canonicalJson(n)).toBe(s);
        }
    });

    it('emits literals', () => {
        expect(fn_canonicalJson(null)).toBe('null');
        expect(fn_canonicalJson(true)).toBe('true');
        expect(fn_canonicalJson(false)).toBe('false');
    });

    it('throws on non-finite numbers', () => {
        expect(() => fn_canonicalJson(NaN)).toThrow();
        expect(() => fn_canonicalJson(Infinity)).toThrow();
        expect(() => fn_canonicalJson({ a: -Infinity })).toThrow();
    });

    it('throws on non-JSON values rather than dropping them', () => {
        expect(() => fn_canonicalJson(undefined)).toThrow();
        expect(() => fn_canonicalJson({ a: undefined })).toThrow();
        expect(() => fn_canonicalJson(() => 1)).toThrow();
        // eslint-disable-next-line no-undef -- BigInt is ES2020; eslint env predates it
        expect(() => fn_canonicalJson(BigInt(5))).toThrow();
    });

    it('canonicalizes to the same string regardless of insertion order', () => {
        const a = { x: 1, y: { p: 2, q: [3, { r: 4, s: 5 }] } };
        const b = { y: { q: [3, { s: 5, r: 4 }], p: 2 }, x: 1 };
        expect(fn_canonicalJson(a)).toBe(fn_canonicalJson(b));
    });
});
