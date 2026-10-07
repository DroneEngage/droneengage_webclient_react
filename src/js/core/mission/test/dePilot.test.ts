/**
 * TASK-P4B-11 — fn_dePilotBlocksPlan: a mission hold (DO 5) never
 * blocks the plan gates; every other engaged op does.
 */

import { fn_dePilotBlocksPlan } from '../dePilot';

/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare function expect(actual: unknown): any;
/* eslint-enable no-unused-vars */

const unit = (de: boolean | undefined, dop: number | undefined) =>
    ({ m_de_pilot_enabled: de, m_de_pilot_operation: dop }) as
        { m_de_pilot_enabled: boolean; m_de_pilot_operation: number };

describe('fn_dePilotBlocksPlan', () => {
    it('no unit / disabled -> not blocked', () => {
        expect(fn_dePilotBlocksPlan(null)).toBe(false);
        expect(fn_dePilotBlocksPlan(undefined)).toBe(false);
        expect(fn_dePilotBlocksPlan(unit(false, 0))).toBe(false);
        expect(fn_dePilotBlocksPlan(unit(false, 999))).toBe(false);   // IDLE
    });

    it('operator ops 1-3 block', () => {
        expect(fn_dePilotBlocksPlan(unit(true, 1))).toBe(true);   // change alt
        expect(fn_dePilotBlocksPlan(unit(true, 2))).toBe(true);   // stabilization
        expect(fn_dePilotBlocksPlan(unit(true, 3))).toBe(true);   // tracking
    });

    it('op 4 mission-guided still blocks (DE-Pilot owns GUIDED)', () => {
        expect(fn_dePilotBlocksPlan(unit(true, 4))).toBe(true);
    });

    it('op 5 mission hold does not block - the plan owns the hold', () => {
        expect(fn_dePilotBlocksPlan(unit(true, 5))).toBe(false);
    });

    it('engaged with a missing op field is treated as blocking', () => {
        expect(fn_dePilotBlocksPlan(unit(true, undefined))).toBe(true);
    });
});
