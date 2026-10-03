/**
 * P4F-03 fact-coverage conformance + merge tests.
 *
 * The vectors in __fixtures__/fact_cover_vectors.json are the contract
 * shared with the C++ twin (de_comm src/de_mission_supervisor/bus/
 * ev_cover): identical (src, fq) sets must produce the identical
 * canonical text, "have" object and 16-hex digest — whatever the arrival
 * order.
 */
import vectors from './__fixtures__/fact_cover_vectors.json';
import {
    fn_coverAdd, fn_coverContains, fn_coverCount, fn_coverEncode,
    fn_coverDigest, fn_coverHave, fn_coverMissing, fn_coverParseHave,
    EvCoverMap,
} from '../factCover';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and fleetRoster.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    not: { toBeNull(): void };
};
/* eslint-enable no-unused-vars */

interface CoverCase {
    name: string;
    adds: [string, number][];
    /** [src, lo, hi]: add every fq in the range (the 20 000-id case) */
    fill: [string, number, number][];
    expect: { encode: string; count: number; digest: string;
              have: Record<string, [number, number][]> };
}

interface MissingCase {
    name: string;
    adds: [string, number][];
    src: string;
    have: Record<string, [number, number][]>;
    expect: number[];
}

const VECTORS = (vectors as unknown) as { cases: CoverCase[];
    missing_cases: MissingCase[] };


function fn_build(p_c: { adds: [string, number][]; fill?: [string, number, number][] }): EvCoverMap {
    const m: EvCoverMap = {};
    for (const [src, fq] of p_c.adds) fn_coverAdd(m, src, fq);
    for (const [src, lo, hi] of p_c.fill ?? [])
        for (let fq = lo; fq <= hi; ++fq) fn_coverAdd(m, src, fq);
    return m;
}


describe('fact_cover: shared conformance vectors', () => {
    for (const c of VECTORS.cases) {
        test(c.name, () => {
            const m = fn_build(c);
            expect(fn_coverEncode(m)).toBe(c.expect.encode);
            expect(fn_coverCount(m)).toBe(c.expect.count);
            expect(fn_coverDigest(m)).toBe(c.expect.digest);
            expect(fn_coverHave(m)).toEqual(c.expect.have);
        });
    }
    for (const c of VECTORS.missing_cases) {
        // eslint-disable-next-line jest/valid-title -- dynamic vector names
        test(`missing: ${c.name}`, () => {
            const m = fn_build(c);
            const have = fn_coverParseHave(c.have);
            expect(have).not.toBeNull();
            expect(fn_coverMissing(m, c.src, have![c.src])).toEqual(c.expect);
        });
    }
});

describe('fact_cover: merge and membership', () => {
    test('a covered fq is not added twice; holes report false', () => {
        const m = fn_build({ adds: [['u1', 1], ['u1', 3]] });
        expect(fn_coverAdd(m, 'u1', 1)).toBe(false);
        expect(fn_coverAdd(m, 'u1', 2)).toBe(true);
        expect(fn_coverAdd(m, 'u1', 2)).toBe(false);
        expect(fn_coverEncode(m)).toBe('u1:1-3');
        expect(fn_coverContains(m, 'u1', 2)).toBe(true);
        expect(fn_coverContains(m, 'u1', 4)).toBe(false);
        expect(fn_coverContains(m, 'u9', 1)).toBe(false);
    });
    test('fq 0 / empty src are refused', () => {
        const m: EvCoverMap = {};
        expect(fn_coverAdd(m, 'u1', 0)).toBe(false);
        expect(fn_coverAdd(m, '', 1)).toBe(false);
        expect(fn_coverEncode(m)).toBe('');
    });
});

describe('fact_cover: have parse', () => {
    test('malformed payloads refuse', () => {
        expect(fn_coverParseHave([])).toBeNull();
        expect(fn_coverParseHave(null)).toBeNull();
        expect(fn_coverParseHave({ u1: [[3, 1]] })).toBeNull();         // hi < lo
        expect(fn_coverParseHave({ u1: [[1, 2], [2, 4]] })).toBeNull(); // overlap
        expect(fn_coverParseHave({ u1: [[0, 2]] })).toBeNull();         // lo < 1
        expect(fn_coverParseHave({ u1: 'x' })).toBeNull();
        expect(fn_coverParseHave({ u1: [] })).toEqual({});              // empty ok
    });
    test('a valid have round-trips through encode', () => {
        const have = fn_coverParseHave({ u1: [[1, 5], [8, 9]], u2: [[7, 7]] });
        expect(have).not.toBeNull();
        expect(fn_coverEncode(have!)).toBe('u1:1-5,8-9;u2:7');
    });
});
