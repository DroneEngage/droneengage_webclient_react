/**
 * P4A-09 — deploySession.test.ts
 *
 * The PREPARE -> READY/FAIL -> START session: send stamps, replies
 * (ready/fail/started/status incl. wrong-run filtering), the 60 s timeout,
 * the START gate (armed vs S12-exempt units) and the wire-message shapes.
 */
import {
    CDeploySession, fn_prepareMsg, fn_startMsg, fn_abortMsg, fn_statusMsg,
    DEPLOY_PREPARE_TIMEOUT_MS, DEPLOY_START_IN_MS,
    type DeploySessionData,
} from '../deploySession';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toContain(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

function mkSession(units: Array<{ party: string; role: string; needsArm?: boolean; armed?: boolean }>): CDeploySession {
    const data: DeploySessionData = {
        op: 'rescue', opHash: 'oh1', run: 'run-1',
        binding: {},
        packages: {},
        units: units.map((u) => ({
            party: u.party, role: u.role, phase: 'pending',
            armed: u.armed === true, needsArm: u.needsArm !== false,
        })),
    };
    return new CDeploySession(data);
}

describe('PREPARE phase', () => {
    it('sent -> ready on a matching {a:"ready"}; keeps the hash', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }]);
        s.fn_markSent('U1', 1000);
        expect(s.fn_unit('U1')?.phase).toBe('sent');
        expect(s.fn_prepareSettled()).toBe(false);
        s.fn_noteReply('U1', { a: 'ready', run: 'run-1', hash: 'sha256:aa' });
        expect(s.fn_unit('U1')?.phase).toBe('ready');
        expect(s.fn_unit('U1')?.hash).toBe('sha256:aa');
        expect(s.fn_prepareSettled()).toBe(true);
    });

    it('fail replies carry why; foreign run ids are ignored', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }]);
        s.fn_markSent('U1', 0);
        expect(s.fn_noteReply('U1', { a: 'fail', run: 'run-2', why: 'old' })).toBe(false);
        expect(s.fn_unit('U1')?.phase).toBe('sent');
        s.fn_noteReply('U1', { a: 'fail', run: 'run-1', why: 'bad package' });
        expect(s.fn_unit('U1')?.phase).toBe('fail');
        expect(s.fn_unit('U1')?.why).toBe('bad package');
    });

    it('a sent unit silent for 60 s fails with "no answer"', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }, { party: 'U2', role: 'r' }]);
        s.fn_markSent('U1', 1000);
        s.fn_markSent('U2', 1000);
        s.fn_noteReply('U2', { a: 'ready', run: 'run-1' });
        const flipped = s.fn_tickTimeouts(1000 + DEPLOY_PREPARE_TIMEOUT_MS + 1);
        expect(flipped).toEqual(['U1']);
        expect(s.fn_unit('U1')?.why).toBe('no answer');
        expect(s.fn_unit('U2')?.phase).toBe('ready');
    });

    it('replies from unknown parties and malformed payloads are ignored', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }]);
        expect(s.fn_noteReply('NOPE', { a: 'ready', run: 'run-1' })).toBe(false);
        expect(s.fn_noteReply('U1', {})).toBe(false);
        expect(s.fn_noteReply('U1', { a: 'bogus', run: 'run-1' })).toBe(false);
    });
});

describe('START gate', () => {
    it('every unit must be ready and armed (unless exempt)', () => {
        const s = mkSession([
            { party: 'U1', role: 'r', armed: true },
            { party: 'U2', role: 'r', armed: false },
            { party: 'S1', role: 's', needsArm: false },
        ]);
        for (const p of ['U1', 'U2', 'S1']) {
            s.fn_markSent(p, 0);
            s.fn_noteReply(p, { a: 'ready', run: 'run-1' });
        }
        expect(s.fn_canStart()).toBe(false);          // U2 disarmed
        const blockers = s.fn_startBlockers();
        expect(blockers.some((b) => b.indexOf('U2') >= 0 && b.indexOf('not armed') >= 0)).toBe(true);
        s.fn_noteArmed('U2', true);
        expect(s.fn_canStart()).toBe(true);
    });

    it('a failed unit blocks START regardless of arming', () => {
        const s = mkSession([{ party: 'U1', role: 'r', armed: true }]);
        s.fn_markSent('U1', 0);
        s.fn_noteReply('U1', { a: 'fail', run: 'run-1', why: 'wrong role' });
        expect(s.fn_canStart()).toBe(false);
    });

    it('P6-05 — a stale arm report does not count as armed', () => {
        const s = mkSession([{ party: 'U1', role: 'r', armed: true }]);
        s.fn_markSent('U1', 0);
        s.fn_noteReply('U1', { a: 'ready', run: 'run-1' });
        expect(s.fn_canStart()).toBe(true);
        // the roster arm flag aged past the freshness window
        s.fn_noteArmed('U1', true, true);
        expect(s.fn_unit('U1')?.armed).toBe(false);
        expect(s.fn_unit('U1')?.armedStale).toBe(true);
        expect(s.fn_canStart()).toBe(false);
        // a fresh report clears it
        s.fn_noteArmed('U1', true, false);
        expect(s.fn_canStart()).toBe(true);
    });
});

describe('P6-05 — start-incomplete detection (L1)', () => {
    it('a fail while a sibling is starting breaks the round', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }, { party: 'U2', role: 'r' }]);
        s.fn_markStarting('U1');
        s.fn_markStarting('U2');
        s.fn_noteStartSent(1000);
        expect(s.fn_startBroken(2000)).toBe(false);
        s.fn_noteReply('U1', { a: 'started', run: 'run-1' });
        s.fn_noteReply('U2', { a: 'fail', run: 'run-1', why: 'refused' });
        expect(s.fn_startBroken(2000)).toBe(true);
    });

    it('a unit still starting past the deadline breaks the round', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }, { party: 'U2', role: 'r' }]);
        s.fn_markStarting('U1');
        s.fn_markStarting('U2');
        s.fn_noteStartSent(1000);
        s.fn_noteReply('U1', { a: 'started', run: 'run-1' });
        // deadline = START send + start_in 5 s + 10 s grace = 1000 + 15000
        expect(s.fn_startBroken(1000 + DEPLOY_START_IN_MS + 9000)).toBe(false);
        expect(s.fn_startBroken(1000 + DEPLOY_START_IN_MS + 11000)).toBe(true);
    });

    it('no starting units -> nothing to break', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }]);
        expect(s.fn_startBroken(1e9)).toBe(false);
        s.fn_markStarting('U1');
        s.fn_noteStartSent(0);
        s.fn_noteReply('U1', { a: 'started', run: 'run-1' });
        expect(s.fn_startBroken(1e9)).toBe(false);
    });
});

describe('started + status restore', () => {
    it('markStarting + started replies; allStarted only when all did', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }, { party: 'U2', role: 'r' }]);
        s.fn_markStarting('U1');
        s.fn_markStarting('U2');
        s.fn_noteReply('U1', { a: 'started', run: 'run-1' });
        expect(s.fn_allStarted()).toBe(false);
        s.fn_noteReply('U2', { a: 'started', run: 'run-1' });
        expect(s.fn_allStarted()).toBe(true);
    });

    it('a status reply restores READY for our run and resets foreign runs', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }, { party: 'U2', role: 'r' }]);
        s.fn_noteReply('U1', { a: 'status', run: 'run-1', st: 'READY', hash: 'sha256:bb' });
        expect(s.fn_unit('U1')?.phase).toBe('ready');
        s.fn_noteReply('U2', { a: 'status', run: 'run-2', st: 'READY' });
        expect(s.fn_unit('U2')?.phase).toBe('pending');
    });

    it('RUNNING restores as started; NO_PACKAGE restores as pending', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }, { party: 'U2', role: 'r' }]);
        s.fn_noteReply('U1', { a: 'status', run: 'run-1', st: 'RUNNING' });
        expect(s.fn_unit('U1')?.phase).toBe('started');
        s.fn_noteReply('U2', { a: 'status', run: '', st: 'NO_PACKAGE' });
        expect(s.fn_unit('U2')?.phase).toBe('pending');
    });
});

describe('wire messages', () => {
    it('prepare carries op/oh/run/bind/pkg/hash', () => {
        const m = fn_prepareMsg({ op: 'rescue', opHash: 'oh', run: 'run-1',
            bind: { U1: 'r', U2: 's' }, pkg: '{}', hash: 'sha256:cc' });
        expect(m).toEqual({ a: 'prepare', op: 'rescue', oh: 'oh', run: 'run-1',
            bind: { U1: 'r', U2: 's' }, pkg: '{}', hash: 'sha256:cc' });
    });

    it('start carries run + t_start + start_in_ms + per-role missions', () => {
        const m = fn_startMsg({ run: 'run-1', tStart: 1234, start: { r: 'm2' } });
        expect(m).toEqual({ a: 'start', run: 'run-1', t_start: 1234,
            start_in_ms: 5000, start: { r: 'm2' } });
        const m2 = fn_startMsg({ run: 'run-1', startInMs: 9000 });
        expect(m2).toEqual({ a: 'start', run: 'run-1', start_in_ms: 9000 });
    });

    it('abort and status', () => {
        expect(fn_abortMsg({ run: 'run-1', why: 'test' }))
            .toEqual({ a: 'abort', run: 'run-1', why: 'test' });
        expect(fn_statusMsg({ run: 'run-1' }))
            .toEqual({ a: 'status', run: 'run-1' });
    });
});
