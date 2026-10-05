/**
 * TASK-P6-05 — deployWizard.test.ts
 *
 * The wizard step machine: Next gates per step, Back/Goto clamping,
 * PREPARE/START/run transitions, abort bookkeeping, the persisted-record
 * sanitizer (reload path) and the order-insensitive binding compare.
 */
import {
    fn_deployWizardInitial, fn_deployNextStep, fn_deployCanNext,
    fn_deployBack, fn_deployGoto, fn_deployStepIndex,
    fn_deployPrepared, fn_deployStarted, fn_deployAllStarted,
    fn_deployAbort, fn_deployRestore, fn_deploySanitizeBinding,
    fn_deployBindingEqual, DEPLOY_STEPS,
    type DeployWizardState, type DeployWizardGates,
} from '../deployWizard';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeGreaterThan(expected: number): void;
    not: { toBe(expected: unknown): void; toBeNull(): void; toEqual(e: unknown): void };
};
/* eslint-enable no-unused-vars */

const GATES = (over: Partial<DeployWizardGates> = {}): DeployWizardGates => ({
    bindingOk: false, verifyOk: false, allReady: false, allStarted: false, ...over,
});

describe('step order + gates', () => {
    it('bind -> verify needs bindingOk', () => {
        const s = fn_deployWizardInitial();
        expect(fn_deployNextStep(s, GATES())).toBeNull();
        expect(fn_deployNextStep(s, GATES({ bindingOk: true }))).toBe('verify');
        expect(fn_deployCanNext(s, GATES({ bindingOk: true }))).toBe(true);
    });

    it('verify -> prepare needs verifyOk', () => {
        const s: DeployWizardState = { ...fn_deployWizardInitial(), step: 'verify' };
        expect(fn_deployNextStep(s, GATES({ bindingOk: true }))).toBeNull();
        expect(fn_deployNextStep(s, GATES({ verifyOk: true }))).toBe('prepare');
    });

    it('prepare -> start needs allReady; start -> run needs allStarted', () => {
        const p: DeployWizardState = { ...fn_deployWizardInitial(), step: 'prepare', run: 'r1' };
        expect(fn_deployNextStep(p, GATES({ verifyOk: true }))).toBeNull();
        expect(fn_deployNextStep(p, GATES({ allReady: true }))).toBe('start');
        const s: DeployWizardState = { ...p, step: 'start' };
        expect(fn_deployNextStep(s, GATES({ allReady: true }))).toBeNull();
        expect(fn_deployNextStep(s, GATES({ allStarted: true }))).toBe('run');
    });

    it('run has no Next; unknown steps gate nothing', () => {
        const r: DeployWizardState = { ...fn_deployWizardInitial(), step: 'run', run: 'r1' };
        expect(fn_deployNextStep(r, GATES({ bindingOk: true, verifyOk: true, allReady: true, allStarted: true }))).toBeNull();
        const bogus = { ...fn_deployWizardInitial(), step: 'bogus' as never };
        expect(fn_deployNextStep(bogus, GATES({ bindingOk: true }))).toBeNull();
    });
});

describe('back / goto', () => {
    it('back walks one step and never leaves bind', () => {
        const s: DeployWizardState = { ...fn_deployWizardInitial(), step: 'prepare', run: 'r1' };
        expect(fn_deployBack(s).step).toBe('verify');
        expect(fn_deployBack(fn_deployWizardInitial()).step).toBe('bind');
    });

    it('back keeps the run bookkeeping', () => {
        const s: DeployWizardState = { step: 'start', opHash: 'oh', run: 'r1', tStart: 99 };
        const back = fn_deployBack(s);
        expect(back.step).toBe('prepare');
        expect(back.run).toBe('r1');
        expect(back.tStart).toBe(99);
    });

    it('goto may only land at the current step or earlier', () => {
        const s: DeployWizardState = { ...fn_deployWizardInitial(), step: 'start', run: 'r1' };
        expect(fn_deployGoto(s, 'bind').step).toBe('bind');
        expect(fn_deployGoto(s, 'run').step).toBe('start');   // forward is clamped
        expect(fn_deployGoto(fn_deployWizardInitial(), 'prepare').step).toBe('bind');
        expect(fn_deployGoto(s, 'bogus' as never).step).toBe('start');
    });
});

describe('transitions', () => {
    it('prepared records run + opHash and lands on prepare', () => {
        const s = fn_deployPrepared(
            { ...fn_deployWizardInitial(), step: 'verify' }, 'run-1', 'sha256:oh');
        expect(s).toEqual({ step: 'prepare', opHash: 'sha256:oh', run: 'run-1', tStart: 0 });
    });

    it('started records tStart; allStarted lands on run exactly once', () => {
        const s = fn_deployStarted(
            { ...fn_deployWizardInitial(), step: 'start', run: 'r1' }, 1234);
        expect(s.tStart).toBe(1234);
        const r = fn_deployAllStarted(s);
        expect(r.step).toBe('run');
        expect(fn_deployAllStarted(r)).toBe(r);   // identity — no new object
    });

    it('abort clears the run state and reports whether a run must be aborted', () => {
        const live: DeployWizardState = { step: 'start', opHash: 'oh', run: 'r1', tStart: 5 };
        const a = fn_deployAbort(live);
        expect(a.abortRun).toBe(true);
        expect(a.run).toBe('r1');
        expect(a.state).toEqual({ step: 'bind', opHash: '', run: '', tStart: 0 });
        const draft = fn_deployAbort(fn_deployWizardInitial());
        expect(draft.abortRun).toBe(false);
    });
});

describe('restore (reload path)', () => {
    it('garbage in -> initial state out', () => {
        expect(fn_deployRestore(null)).toEqual(fn_deployWizardInitial());
        expect(fn_deployRestore('junk')).toEqual(fn_deployWizardInitial());
        expect(fn_deployRestore({ step: 'zzz' })).toEqual(fn_deployWizardInitial());
    });

    it('a prepare-or-later step without a run clamps back to bind', () => {
        const s = fn_deployRestore({ step: 'prepare', run: '', opHash: 'oh' });
        expect(s.step).toBe('bind');
        expect(s.opHash).toBe('oh');
    });

    it('a live run record restores verbatim (status replies re-mark the matrix)', () => {
        const s = fn_deployRestore({ step: 'start', run: 'r1', opHash: 'oh', tStart: 42 });
        expect(s).toEqual({ step: 'start', run: 'r1', opHash: 'oh', tStart: 42 });
        expect(fn_deployRestore({ step: 'run', run: 'r1' }).step).toBe('run');
    });

    it('sanitizeBinding drops malformed entries, dupes and empty lists', () => {
        expect(fn_deploySanitizeBinding('x')).toEqual({});
        expect(fn_deploySanitizeBinding({ r: 'not-an-array', s: [1, 'U1', 'U1', ''], t: [] }))
            .toEqual({ s: ['U1'] });
    });

    it('binding equality is order-insensitive and ignores empty roles', () => {
        expect(fn_deployBindingEqual({ a: ['U1', 'U2'] }, { a: ['U2', 'U1'] })).toBe(true);
        expect(fn_deployBindingEqual({ a: ['U1'] }, { a: ['U1'], b: [] })).toBe(true);
        expect(fn_deployBindingEqual({ a: ['U1'] }, { a: ['U2'] })).toBe(false);
        expect(fn_deployBindingEqual(undefined, {})).toBe(true);
    });

    it('the exported step order is bind..run', () => {
        expect([...DEPLOY_STEPS]).toEqual(['bind', 'verify', 'prepare', 'start', 'run']);
        expect(fn_deployStepIndex('verify')).toBe(1);
        expect(fn_deployStepIndex('bogus')).toBe(-1);
    });
});
