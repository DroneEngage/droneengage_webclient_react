/**
 * SU-01 — vehicleClass.test.ts
 *
 * AndruavUnit.m_VehicleType -> v2 vehicle class. GIMBAL(15) is a static
 * unit (no FC, sensor missions only); UNKNOWN(0)/GCS(999)/unmapped values
 * resolve to `vehicle: undefined` plus a warn — never a silent 'copter'.
 */
import { fn_classFromAndruav } from '../vehicleClass';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    not: { toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

describe('fn_classFromAndruav', () => {
    it('maps the flyable classes unchanged', () => {
        for (const v of [1, 2, 5]) expect(fn_classFromAndruav(v).vehicle).toBe('copter');   // TRI QUAD HELI
        for (const v of [3, 16]) expect(fn_classFromAndruav(v).vehicle).toBe('plane');    // PLANE VTOL
        for (const v of [4, 6]) expect(fn_classFromAndruav(v).vehicle).toBe('rover');     // ROVER BOAT
    });

    it('GIMBAL(15) maps to static — a fixed unit with no FC', () => {
        const res = fn_classFromAndruav(15);
        expect(res.vehicle).toBe('static');
        expect(res.warn).toBeUndefined();
    });

    it('UNKNOWN(0) maps to nothing — the caller reports, never assumes copter', () => {
        const res = fn_classFromAndruav(0);
        expect(res.vehicle).toBeUndefined();
        expect(res.warn).not.toBeUndefined();
    });

    it('GCS(999) and other unmapped values warn and map to nothing', () => {
        for (const v of [999, 42]) {
            const res = fn_classFromAndruav(v);
            expect(res.vehicle).toBeUndefined();
            expect(res.warn).not.toBeUndefined();
        }
    });

    it('non-numeric input warns and maps to nothing', () => {
        for (const v of [undefined, null, 'quad', NaN]) {
            const res = fn_classFromAndruav(v);
            expect(res.vehicle).toBeUndefined();
            expect(res.warn).not.toBeUndefined();
        }
    });
});
