/**
 * MP-0354 (WHEN-7) — WHEN_PRESETS: SAR shortcuts for the condition
 * dialog. Every preset must serialise to parseable DE-EXPR text, and a
 * preset is only offered when the trigger exposes all its fields.
 */

import { fn_parseExpr } from '../expr/expr';
import { fn_rowsToExpr } from '../expr/exprRows';
import { fn_whenFields } from '../expr/exprCatalog';
import { WHEN_PRESETS, fn_presetFields, fn_presetFits } from '../expr/exprPresets';
import type { Operation } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toContain(needle: unknown): void;
};
/* eslint-enable no-unused-vars */
/* eslint-disable no-template-curly-in-string -- intentional '${…}' literals */

const OP: Operation = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 'sar_presets',
    params: { min_conf: 0.6 },
    roles: { drone: { count: 2 }, mast: { count: 1, vehicle: 'static' } },
    events: { person_seen: { target: 'person', payload: { pos: 'geo' } } },
} as unknown as Operation;

const fn_preset = (p_id: string) => {
    const c_p = WHEN_PRESETS.find((p) => p.id === p_id);
    if (c_p === undefined) throw new Error(`missing preset: ${p_id}`);
    return c_p;
};

describe('exprPresets — WHEN_PRESETS', () => {
    it("every preset serialises to a parseable '${…}'", () => {
        for (const p of WHEN_PRESETS) {
            const c_src = fn_rowsToExpr(p.group);
            expect(c_src.startsWith('${')).toBe(true);
            expect(fn_parseExpr(c_src.slice(2, -1)).ok).toBe(true);
        }
    });

    it("'A confirmed person' writes the two-row condition", () => {
        expect(fn_rowsToExpr(fn_preset('confirmed_person').group))
            .toBe("${target.cls == 'person' && target.st == 'confirmed'}");
    });

    it('a one-value list serialises as ==', () => {
        expect(fn_rowsToExpr(fn_preset('person_found').group))
            .toBe("${target.cls == 'person'}");
    });

    it('fn_presetFields lists the fields a preset reads', () => {
        expect(fn_presetFields(fn_preset('confirmed_person')))
            .toEqual(['target.cls', 'target.st']);
    });

    it('every preset fits a target-bearing trigger', () => {
        const c_fields = fn_whenFields(OP, 'sys.target_new');
        for (const p of WHEN_PRESETS) expect(fn_presetFits(p, c_fields)).toBe(true);
    });

    it('target presets hide on a trigger without a target', () => {
        const c_fields = fn_whenFields(OP, 'doorbell');
        const c_fits = WHEN_PRESETS.filter((p) => fn_presetFits(p, c_fields)).map((p) => p.id);
        expect(c_fits).toEqual(['min_bat']);
    });
});
