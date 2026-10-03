import { fn_planHash } from '../js_plan_hash.js';

describe('fn_planHash', () => {
    test('returns 8 lowercase hex chars, deterministic', () => {
        const plan = { fileType: 'de_plan', version: 1 };

        expect(fn_planHash(plan)).toBe('e2554fc1');
        expect(fn_planHash(plan)).toBe(fn_planHash(plan));
        expect(fn_planHash(plan)).toMatch(/^[0-9a-f]{8}$/);
    });

    test('plan_hash field is excluded from the hash', () => {
        const plan = { fileType: 'de_plan', version: 1 };
        const stamped = Object.assign({}, plan, { plan_hash: 'deadbeef' });

        expect(fn_planHash(stamped)).toBe(fn_planHash(plan));
    });

    test('different plans produce different hashes', () => {
        expect(fn_planHash({ a: 1, b: 'x' })).toBe('2375b4fd');
        expect(fn_planHash({ a: 2, b: 'x' })).not.toBe('2375b4fd');
    });
});
