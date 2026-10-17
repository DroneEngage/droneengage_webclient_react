/**
 * P4A-11 — fleetOpStatus.test.ts
 *
 * The phase banner / end-state vote: strict majority over the alive peers'
 * roster "ph"/"oend" plus the viewed unit's own 1087 report. Divergence is
 * a no-majority vote or a viewed unit that disagrees with it.
 */

import { fn_fleetOpStatus } from '../fleetOpStatus';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

const peer = (party_id: string, phase_id?: string, operation_ended?: boolean) => ({ party_id, phase_id, operation_ended });

describe('P4A-11 fleet op status vote', () => {

    test('majority phase wins; the viewed unit agrees -> no warning', () => {
        const s = fn_fleetOpStatus(
            [peer('u1', 'localize'), peer('u2', 'localize'), peer('u3', 'search')],
            { party_id: 'u1', phase_id: 'localize' });
        expect(s.phase).toBe('localize');
        expect(s.diverged).toBe(false);
        expect(s.ended).toBe(false);
    });

    test('the viewed unit differs from the majority -> diverged', () => {
        const s = fn_fleetOpStatus(
            [peer('u1', 'localize'), peer('u2', 'localize'), peer('u3', 'localize')],
            { party_id: 'u9', phase_id: 'search' });
        expect(s.phase).toBe('localize');
        expect(s.diverged).toBe(true);
    });

    test('split vote (no majority) -> diverged, no phase shown', () => {
        const s = fn_fleetOpStatus(
            [peer('u1', 'localize'), peer('u2', 'deliver')],
            { party_id: 'u9', phase_id: 'search' });
        expect(s.phase).toBe(null);
        expect(s.diverged).toBe(true);
    });

    test('the viewed unit counts once even when it is in the roster', () => {
        // u1's roster row already says 'localize'; sv.ph is the same vote,
        // not a second one - u1/u2 split 1:1 -> no majority
        const s = fn_fleetOpStatus(
            [peer('u1', 'localize'), peer('u2', 'search')],
            { party_id: 'u1', phase_id: 'localize' });
        expect(s.phase).toBe(null);
        expect(s.diverged).toBe(true);
    });

    test('a unanimous "no phase" is not a divergence', () => {
        const s = fn_fleetOpStatus(
            [peer('u1'), peer('u2')],
            { party_id: 'u1' });
        expect(s.phase).toBe(null);
        expect(s.diverged).toBe(false);
    });

    test('no viewed unit (the run banner): a majority phase is not a divergence', () => {
        // fn_runBanner calls with p_self null - '' must not read as a
        // disagreeing self vote
        const s = fn_fleetOpStatus(
            [peer('u1', 'deliver'), peer('u2', 'deliver')], null);
        expect(s.phase).toBe('deliver');
        expect(s.diverged).toBe(false);
    });

    test('viewed unit alone reports its own phase', () => {
        const s = fn_fleetOpStatus([], { party_id: 'u1', phase_id: 'localize' });
        expect(s.phase).toBe('localize');
        expect(s.diverged).toBe(false);
    });

    test('empty vote -> nothing to show, no warning', () => {
        const s = fn_fleetOpStatus([], { party_id: 'u1' });
        expect(s.phase).toBe(null);
        expect(s.diverged).toBe(false);
        expect(s.ended).toBe(false);
    });

    test('sv.oend alone ends the operation', () => {
        const s = fn_fleetOpStatus(
            [peer('u2', 'search'), peer('u3', 'search')],
            { party_id: 'u1', phase_id: 'search', operation_ended: true });
        expect(s.ended).toBe(true);
    });

    test('majority of peers reporting oend ends the operation', () => {
        const s = fn_fleetOpStatus(
            [peer('u1', 's', true), peer('u2', 's', true), peer('u3', 's')],
            { party_id: 'u9', phase_id: 's' });
        expect(s.ended).toBe(true);
    });

    test('a minority of ended peers is not the end', () => {
        const s = fn_fleetOpStatus(
            [peer('u1', 's', true), peer('u2', 's'), peer('u3', 's')],
            { party_id: 'u9', phase_id: 's' });
        expect(s.ended).toBe(false);
    });
});
