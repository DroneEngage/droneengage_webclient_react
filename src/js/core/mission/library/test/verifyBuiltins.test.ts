/**
 * WC-0079 — every shipped library template must verify clean with its
 * default parameter values once the endurance rules have a fleet to
 * estimate. The binding here is the smallest role-filling default fleet:
 * role.count minima, each unit's class from its role, and homes at the
 * template's first authored position. No airframe override is passed, so
 * the class defaults in verify/estimate.ts are the endurance model.
 */

import { fn_builtinTemplates } from '../builtins';
import { fn_insertMissionTemplate, fn_newOperationFromTemplate } from '../library';
import { fn_verifyOperation } from '../../verify/index';
import type { VerifyCtx } from '../../verify/types';
import type { Operation, Pos, RoleCount, VehicleClass } from '../../types';

// jest injects describe/test/expect at runtime; no @types/jest (tsconfig
// "types": [] — see mission/test/library.test.ts).
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toEqual(expected: unknown): void;
    toBe(expected: unknown): void;
};

function fn_countMin(p_count: RoleCount | undefined): number {
    if (typeof p_count === 'number') return p_count;
    if (p_count !== undefined && typeof p_count.min === 'number') return p_count.min;
    return 1;
}

/** first authored [lat,lng(,alt)] in a document walk; null when the template is fully generated. */
function fn_firstGeo(p_value: unknown): Pos | null {
    if (Array.isArray(p_value)) {
        if ((p_value.length === 2 || p_value.length === 3)
            && typeof p_value[0] === 'number' && typeof p_value[1] === 'number'
            && Math.abs(p_value[0]) <= 90 && Math.abs(p_value[1]) <= 180) {
            return p_value as Pos;
        }
        for (const c_item of p_value) {
            const c_found = fn_firstGeo(c_item);
            if (c_found !== null) return c_found;
        }
        return null;
    }
    if (typeof p_value === 'object' && p_value !== null) {
        for (const c_item of Object.values(p_value)) {
            const c_found = fn_firstGeo(c_item);
            if (c_found !== null) return c_found;
        }
    }
    return null;
}

/** the default fleet the library test verifies against. */
function fn_defaultVerifyCtx(p_op: Operation): VerifyCtx {
    const c_binding: Record<string, string[]> = {};
    const c_fleet: NonNullable<VerifyCtx['fleet']> = {};
    const c_home = fn_firstGeo(p_op) ?? [0, 0];
    for (const [c_roleName, c_role] of Object.entries(p_op.roles ?? {})) {
        const c_count = fn_countMin(c_role.count);
        const c_cls: VehicleClass = (c_role.vehicle === 'copter' || c_role.vehicle === 'plane'
            || c_role.vehicle === 'rover' || c_role.vehicle === 'static')
            ? c_role.vehicle : 'copter';
        c_binding[c_roleName] = [];
        for (let c_i = 1; c_i <= c_count; ++c_i) {
            const c_unit = `${c_roleName}_${c_i}`;
            c_binding[c_roleName].push(c_unit);
            c_fleet[c_unit] = { cls: c_cls, home: [...c_home] as Pos };
        }
    }
    return { binding: c_binding, fleet: c_fleet };
}

describe('built-in library templates — endurance gate', () => {
    for (const c_builtin of fn_builtinTemplates()) {
        test(`${c_builtin.tpl.id} has no blocking finding with default bindings`, () => {
            const c_result = c_builtin.tpl.kind === 'mission'
                ? fn_insertMissionTemplate(null, c_builtin.tpl, undefined, { skipVerify: true })
                : fn_newOperationFromTemplate(c_builtin.tpl, undefined, { skipVerify: true });
            expect(c_result.errors).toEqual([]);
            expect(c_result.ok).toBe(true);
            const c_findings = fn_verifyOperation(c_result.op!, fn_defaultVerifyCtx(c_result.op!));
            expect(c_findings.filter((f) => f.sev === 'error')).toEqual([]);
        });
    }
});
