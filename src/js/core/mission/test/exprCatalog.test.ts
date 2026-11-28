/**
 * MP-0348 (WHEN-1) — fn_whenFields / fn_whenRoots: the field catalog of
 * a `when` condition per trigger event.
 */

import { fn_whenFields, fn_whenRoots, type ExprField } from '../expr/exprCatalog';
import type { Operation } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeUndefined(): void;
    toContain(needle: unknown): void;
    not: { toContain(needle: unknown): void };
};
/* eslint-enable no-unused-vars */

/** a tiny SAR operation: one drone searching for a person, a phone detection. */
function fn_op(): Operation {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'sar_catalog',
        params: { min_conf: 0.6, team: 'red', night: false, airframe: { drone: { cruise_mps: 8 } } },
        roles: { drone: { count: 1 }, rover: { count: 1 } },
        events: {
            person_seen: { target: 'person', payload: { pos: 'geo' } },
            phone_seen: { target: 'phone', payload: { pos: 'geo', rssi: 'number' } },
            kit_dropped: { payload: { at: 'geo', ok: 'boolean' } },
        },
    } as unknown as Operation;
}

function fn_paths(p_list: ExprField[]): string[] {
    return p_list.map((f) => f.path);
}

describe('exprCatalog — fn_whenFields', () => {
    it('sys.target_new lists target fields first, the payload under event.p, never event.<field>', () => {
        const c_list = fn_whenFields(fn_op(), 'sys.target_new');
        const c_paths = fn_paths(c_list);
        expect(c_paths[0]).toBe('target.cls');
        expect(c_paths).toContain('event.p.cls');
        expect(c_paths).toContain('self.bat');
        expect(c_paths.some((p) => p.startsWith('event.cls'))).toBe(false);
        expect(c_list.find((f) => f.path === 'event.p.pos')?.type).toBe('geo');
        expect(c_list.find((f) => f.path === 'self.bat')?.desc).toContain('-1 on a static unit');
    });

    it('a declared detection offers its class as a target.cls value', () => {
        const c_cls = fn_whenFields(fn_op(), 'person_seen').find((f) => f.path === 'target.cls');
        expect(c_cls?.values).toContain('person');
        expect(c_cls?.values).toContain('phone');
    });

    it('a non-target event has no target.* fields', () => {
        const c_paths = fn_paths(fn_whenFields(fn_op(), 'sys.peer_lost'));
        expect(c_paths.some((p) => p.startsWith('target.'))).toBe(false);
        expect(c_paths).toContain('event.p.party');
        const c_kit = fn_whenFields(fn_op(), 'kit_dropped');
        expect(fn_paths(c_kit).some((p) => p.startsWith('target.'))).toBe(false);
        expect(c_kit.find((f) => f.path === 'event.p.ok')?.type).toBe('boolean');
    });

    it('scalar op params are listed, object params are not', () => {
        const c_list = fn_whenFields(fn_op(), 'sys.peer_lost');
        const c_paths = fn_paths(c_list);
        expect(c_list.find((f) => f.path === 'op.params.min_conf')?.type).toBe('number');
        expect(c_list.find((f) => f.path === 'op.params.team')?.type).toBe('string');
        expect(c_list.find((f) => f.path === 'op.params.night')?.type).toBe('boolean');
        expect(c_paths).not.toContain('op.params.airframe');
    });

    /* WC-0070 — an event declared without a payload (the Flow tab's
     * trigger auto-declare writes {}) keeps the stub's advertised
     * payload: phone.sms_go.received still offers contact + age_s. */
    it('a declared-but-empty event falls back to the stub advert payload', () => {
        const c_op = { ...fn_op(), events: { 'phone.sms_go.received': {} } } as unknown as Operation;
        const c_paths = fn_paths(fn_whenFields(c_op, 'phone.sms_go.received'));
        expect(c_paths).toContain('event.p.contact');
        expect(c_paths).toContain('event.p.age_s');
        const c_contact = fn_whenFields(c_op, 'phone.sms_go.received')
            .find((f) => f.path === 'event.p.contact');
        expect(c_contact?.type).toBe('string');
    });

    it('a declared payload wins over the stub advert payload', () => {
        const c_op = {
            ...fn_op(),
            events: { 'phone.sms_go.received': { payload: { note: 'string' } } },
        } as unknown as Operation;
        const c_paths = fn_paths(fn_whenFields(c_op, 'phone.sms_go.received'));
        expect(c_paths).toContain('event.p.note');
        expect(c_paths).not.toContain('event.p.contact');
    });

    it('self.role values are the role names; no event fields without a trigger', () => {
        const c_list = fn_whenFields(fn_op(), '');
        expect(c_list.find((f) => f.path === 'self.role')?.values).toEqual(['drone', 'rover']);
        expect(fn_paths(c_list).some((p) => p.startsWith('event.') || p.startsWith('target.'))).toBe(false);
    });
});

describe('exprCatalog — fn_whenRoots', () => {
    it('sys.peer_lost roots are event, op, self', () => {
        expect(fn_whenRoots(fn_whenFields(fn_op(), 'sys.peer_lost'))).toEqual(['event', 'op', 'self']);
    });

    it('a target trigger adds target; self and op are always present', () => {
        expect(fn_whenRoots(fn_whenFields(fn_op(), 'phone_seen'))).toEqual(['event', 'op', 'self', 'target']);
        expect(fn_whenRoots([])).toEqual(['op', 'self']);
    });
});
