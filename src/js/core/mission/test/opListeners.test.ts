/**
 * MP-0415 — fn_opListeners / fn_opListenerSelfTrigger: who waits on an
 * emitted signal (triggers, gates, branches across roles and both
 * mission kinds), and the sensor-gate self-trigger trap.
 */
import { fn_opListeners, fn_opListenerSelfTrigger } from '../graph/opListeners';

/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toHaveLength(expected: number): void;
    toMatchObject(expected: unknown): void;
    toBeUndefined(): void;
    not: { toBe(expected: unknown): void; toBeNull(): void };
};
/* eslint-enable no-unused-vars */

const OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 't',
    roles: {
        scout: { count: 1, vehicle: 'copter' },
        mast: { count: 1, vehicle: 'static' },
    },
    events: { 'area.ss': {}, 'person.candidate': {}, 'area.scan_done': {} },
    missions: {
        scout: {
            fly: { trigger: 'op.start', end: 'hold', steps: [
                { id: 'to', nav: 'takeoff', alt: 20 },
                { id: 'w1', nav: 'wp', pos: [30, 31, 40] },
                { id: 'e1', emit: 'area.ss' },
                { id: 'e2', emit: 'area.scan_done' },
                { id: 'e3', emit: 'person.candidate' },
            ] },
            chase: { trigger: { event: 'person.candidate' }, end: 'hold', steps: [
                { id: 'w', nav: 'wp', pos: [30, 31, 40] },
            ] },
        },
        mast: {
            watch: { trigger: { event: 'area.ss' }, end: 'hold', steps: [
                { id: 'g', gate: { event: 'area.ss' }, timeout: 10, on_timeout: 'end' },
                { id: 'b', branch: { if_event: 'person.candidate', then: [], else: [] } },
                { id: 'e', emit: 'x.y' },
            ] },
        },
    },
} as never;

describe('fn_opListeners (MP-0415)', () => {
    const c_listeners = fn_opListeners(OP);

    test('a trigger and a gate in a sensor mission listen to the signal', () => {
        const c_l = c_listeners['area.ss'] ?? [];
        expect(c_l).toHaveLength(2);
        const c_gate = c_l.find((l) => l.kind === 'gate');
        expect(c_gate).toMatchObject({ role: 'mast', mission: 'watch', step: 'g' });
        const c_trig = c_l.find((l) => l.kind === 'trigger');
        expect(c_trig).toMatchObject({ role: 'mast', mission: 'watch' });
    });

    test('a flight-mission trigger and a branch are listeners too', () => {
        const c_l = c_listeners['person.candidate'] ?? [];
        const kinds = c_l.map((l) => l.kind).sort();
        expect(kinds).toEqual(['branch', 'trigger']);
        expect(c_l.find((l) => l.kind === 'trigger')).toMatchObject({ role: 'scout', mission: 'chase' });
        expect(c_l.find((l) => l.kind === 'branch')).toMatchObject({ role: 'mast', mission: 'watch', step: 'b' });
    });

    test('an unheard signal has no listeners', () => {
        expect(c_listeners['area.scan_done']).toBeUndefined();
    });

    test('a sensor gate waiting on its own trigger event is flagged', () => {
        const c_gate = (c_listeners['area.ss'] ?? []).find((l) => l.kind === 'gate');
        expect(fn_opListenerSelfTrigger(OP, c_gate!, 'area.ss')).toBe(true);
        // a different event is not a trap
        expect(fn_opListenerSelfTrigger(OP, c_gate!, 'person.candidate')).toBe(false);
        const c_branch = (c_listeners['person.candidate'] ?? []).find((l) => l.kind === 'branch');
        expect(fn_opListenerSelfTrigger(OP, c_branch!, 'person.candidate')).toBe(false);
    });
});
