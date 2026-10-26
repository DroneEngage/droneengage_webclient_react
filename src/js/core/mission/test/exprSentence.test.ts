/**
 * MP-0351 (WHEN-4) — fn_rowsToSentence: a condition in plain English.
 */

import { fn_whenFields } from '../expr/exprCatalog';
import { fn_rowsToSentence } from '../expr/exprSentence';
import type { Operation } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => { toBe(expected: unknown): void };
/* eslint-enable no-unused-vars */

const OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'sar_sentence',
    params: { min_conf: 0.6 },
    roles: { drone: { count: 2 }, reserve: { count: 1 } },
    events: { person_seen: { target: 'person', payload: { pos: 'geo' } } },
} as unknown as Operation;

const FIELDS = fn_whenFields(OP, 'sys.target_state');

describe('exprSentence — fn_rowsToSentence', () => {
    it('reads a group with a sub-group', () => {
        expect(fn_rowsToSentence({
            match: 'all',
            rows: [
                { field: 'target.st', op: 'eq', value: { kind: 'str', v: 'confirmed' } },
                { field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['person'] } },
            ],
            groups: [{ match: 'any', groups: [], rows: [
                { field: 'self.bat', op: 'ge', value: { kind: 'num', v: 40 } },
                { field: 'self.role', op: 'eq', value: { kind: 'str', v: 'reserve' } },
            ] }],
        }, FIELDS)).toBe("Starts when the find's state is confirmed, and the find's class is person, "
            + "and (this drone's battery is at least 40%, or this drone's role is reserve).");
    });

    it("joins an 'any' group with 'or' and lists several values", () => {
        expect(fn_rowsToSentence({
            match: 'any', groups: [],
            rows: [
                { field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['person', 'phone', 'backpack'] } },
                { field: 'target.unc_m', op: 'lt', value: { kind: 'num', v: 50 } },
            ],
        }, FIELDS)).toBe("Starts when the find's class is person, phone or backpack, "
            + "or the find's position uncertainty is below 50 m.");
    });

    it('an empty group always starts', () => {
        expect(fn_rowsToSentence({ match: 'all', rows: [], groups: [] }, FIELDS))
            .toBe('Always starts (no condition).');
    });

    it('a field value reads as its label', () => {
        expect(fn_rowsToSentence({
            match: 'all', groups: [],
            rows: [{ field: 'target.conf', op: 'ge', value: { kind: 'path', v: 'op.params.min_conf' } }],
        }, FIELDS)).toBe("Starts when the find's confidence is at least the operation's min_conf.");
    });
});
