/**
 * P4A-09 — deploySession.test.ts
 *
 * The PREPARE -> READY/FAIL -> START session: send stamps, replies
 * (ready/fail/started/status incl. wrong-run filtering), the 60 s timeout,
 * the START gate (armed vs S12-exempt units) and the wire-message shapes.
 */
import {
    CDeploySession, fn_prepareMsg, fn_startMsg, fn_abortMsg, fn_statusMsg,
    fn_authorizeMsg, fn_revokeLaunchMsg, fn_buildGrant, fn_sanitizeSession,
    fn_rebindMsg,
    CLaunchGrantError,
    DEPLOY_PREPARE_TIMEOUT_MS, DEPLOY_START_IN_MS,
    type DeploySessionData,
} from '../deploySession';
import type { PkgLaunch } from '../../types';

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

/* ------------------------------------------------------------------ *
 *  P4F-04 — launch grants: builders, reducer folds, wire shapes       *
 * ------------------------------------------------------------------ */

const LAUNCH_PKG: { launch: PkgLaunch } = {
    launch: {
        envelope: {
            sources: ['gcs'], missions: ['deliver_med'],
            area: [[-35.36, 149.16], [-35.36, 149.17], [-35.37, 149.17]],
            max_alt_m: 80, max_range_m: 3000, max_flight_s: 900,
            min_bat: 70, valid_for_s: 14400, max_launches: 2, speed_mps: 5,
        },
        envelope_hash: 'sha256:env1',
    },
};

function threw(fn: () => unknown): CLaunchGrantError | undefined {
    try { fn(); } catch (e) {
        return e instanceof CLaunchGrantError ? e : undefined;
    }
    return undefined;
}

describe('P4F-04 launch grants — builder', () => {
    it('mints a grant bound to unit/role/envelope with bounds', () => {
        const g = fn_buildGrant(LAUNCH_PKG, 'amb', 'U1', 'run-1',
            { by: 'op@site', gcs: 'G1', id: 'gid-1' });
        expect(g).toEqual({
            id: 'gid-1', role: 'amb', party: 'U1',
            envelope_hash: 'sha256:env1',
            valid_for_s: 14400, max_launches: 2,
            by: 'op@site', gcs: 'G1',
        });
    });

    it('a package without launch rejects', () => {
        expect(threw(() => fn_buildGrant({}, 'amb', 'U1', 'run-1',
            { by: 'op', gcs: 'G1' }))?.code).toBe('no_envelope');
    });

    it('bounds above the envelope reject', () => {
        expect(threw(() => fn_buildGrant(LAUNCH_PKG, 'amb', 'U1', 'run-1',
            { validForS: 20000, by: 'op', gcs: 'G1' }))?.code).toBe('bounds');
        expect(threw(() => fn_buildGrant(LAUNCH_PKG, 'amb', 'U1', 'run-1',
            { maxLaunches: 3, by: 'op', gcs: 'G1' }))?.code).toBe('bounds');
        // at the bound is fine
        const g = fn_buildGrant(LAUNCH_PKG, 'amb', 'U1', 'run-1',
            { validForS: 14400, maxLaunches: 2, by: 'op', gcs: 'G1' });
        expect(g.valid_for_s).toBe(14400);
    });

    it('a minted id looks like a uuid when crypto is available', () => {
        const g = fn_buildGrant(LAUNCH_PKG, 'amb', 'U1', 'run-1', { by: 'op', gcs: 'G1' });
        expect(typeof g.id).toBe('string');
        expect(g.id.length > 0).toBe(true);
    });
});

describe('P4F-04 launch grants — wire shapes', () => {
    it('authorize carries the frozen grant object', () => {
        const g = fn_buildGrant(LAUNCH_PKG, 'amb', 'U1', 'run-1',
            { by: 'op@site', gcs: 'G1', id: 'gid-1', validForS: 100, maxLaunches: 1 });
        expect(fn_authorizeMsg({ run: 'run-1', grant: g })).toEqual({
            a: 'authorize', run: 'run-1',
            grant: {
                id: 'gid-1', role: 'amb', party: 'U1',
                envelope_hash: 'sha256:env1', valid_for_s: 100,
                max_launches: 1, by: 'op@site', gcs: 'G1',
            },
        });
    });

    it('revoke_launch carries run + grant id', () => {
        expect(fn_revokeLaunchMsg({ run: 'run-1', grantId: 'gid-1' }))
            .toEqual({ a: 'revoke_launch', run: 'run-1', grant: 'gid-1' });
    });
});

describe('P4F-04 launch grants — reducer', () => {
    it('ready folds site_auto_launch + launch.envelope_hash', () => {
        const s = mkSession([{ party: 'U1', role: 'amb' }]);
        s.fn_noteReply('U1', {
            a: 'ready', run: 'run-1', hash: 'sha256:pkg',
            site_auto_launch: true,
            launch: { has_envelope: true, envelope_hash: 'sha256:env1' },
        });
        const u = s.fn_unit('U1');
        expect(u?.siteAutoLaunch).toBe(true);
        expect(u?.launchEnvelopeHash).toBe('sha256:env1');
    });

    it('ready without launch fields leaves them undefined', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }]);
        s.fn_noteReply('U1', { a: 'ready', run: 'run-1' });
        const u = s.fn_unit('U1');
        expect(u?.siteAutoLaunch).toBeUndefined();
        expect(u?.launchEnvelopeHash).toBeUndefined();
    });

    it('grant replies fold every st with id/why/left_s/uses_left', () => {
        const s = mkSession([{ party: 'U1', role: 'amb' }]);
        s.fn_noteReply('U1', { a: 'grant', run: 'run-1', grant: 'g1', st: 'valid', left_s: 14400, uses_left: 2 });
        expect(s.fn_unit('U1')?.grant).toEqual({ id: 'g1', st: 'valid', why: undefined, leftS: 14400, usesLeft: 2 });
        s.fn_noteReply('U1', { a: 'grant', run: 'run-1', grant: 'g1', st: 'used', uses_left: 1 });
        expect(s.fn_unit('U1')?.grant?.st).toBe('used');
        s.fn_noteReply('U1', { a: 'grant', run: 'run-1', grant: 'g1', st: 'rejected', why: 'envelope mismatch' });
        expect(s.fn_unit('U1')?.grant?.why).toBe('envelope mismatch');
        s.fn_noteReply('U1', { a: 'grant', run: 'run-1', grant: 'g1', st: 'void', why: 'revoked' });
        expect(s.fn_unit('U1')?.grant?.st).toBe('void');
    });

    it('a foreign-run grant is ignored; an unknown st is ignored', () => {
        const s = mkSession([{ party: 'U1', role: 'amb' }]);
        expect(s.fn_noteReply('U1', { a: 'grant', run: 'run-2', grant: 'g1', st: 'valid' })).toBe(false);
        expect(s.fn_noteReply('U1', { a: 'grant', run: 'run-1', grant: 'g1', st: 'bogus' })).toBe(false);
        expect(s.fn_unit('U1')?.grant).toBeUndefined();
    });

    it('status.launch folds into the grant state and none clears it', () => {
        const s = mkSession([{ party: 'U1', role: 'amb' }]);
        s.fn_noteReply('U1', {
            a: 'status', run: 'run-1', st: 'READY',
            launch: { grant: 'valid', id: 'g7', left_s: 1000, uses_left: 1 },
        });
        expect(s.fn_unit('U1')?.grant).toEqual({ id: 'g7', st: 'valid', why: undefined, leftS: 1000, usesLeft: 1 });
        s.fn_noteReply('U1', { a: 'status', run: 'run-1', st: 'READY', launch: { grant: 'none' } });
        expect(s.fn_unit('U1')?.grant).toBeUndefined();
    });
});

describe('D4/DE-0193 — failsafe warn fold', () => {
    it('a ready reply with fs and no warn clears the old warn list', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }]);
        s.fn_noteReply('U1', { a: 'ready', run: 'run-1', fs: { gcs: 1 }, warn: ['old'] });
        expect(s.fn_unit('U1')?.fsWarn).toEqual(['old']);
        s.fn_noteReply('U1', { a: 'ready', run: 'run-1', fs: { gcs: 0 } });
        expect(s.fn_unit('U1')?.fs?.gcs).toBe(0);
        expect(s.fn_unit('U1')?.fsWarn).toBeUndefined();
    });

    it('status.launch with fs and no warn clears the old warn list', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }]);
        s.fn_noteReply('U1', {
            a: 'status', run: 'run-1', st: 'READY',
            launch: { fs: { gcs: 1 }, warn: ['stale'] },
        });
        expect(s.fn_unit('U1')?.fsWarn).toEqual(['stale']);
        // the next report has fs but no warn - the old list must not linger
        s.fn_noteReply('U1', {
            a: 'status', run: 'run-1', st: 'READY',
            launch: { fs: { gcs: 1 } },
        });
        expect(s.fn_unit('U1')?.fs?.gcs).toBe(1);
        expect(s.fn_unit('U1')?.fsWarn).toBeUndefined();
    });

    it('a launch block without fs or warn leaves the warn list alone', () => {
        const s = mkSession([{ party: 'U1', role: 'r' }]);
        s.fn_noteReply('U1', {
            a: 'status', run: 'run-1', st: 'READY',
            launch: { fs: { gcs: 1 }, warn: ['keep'] },
        });
        s.fn_noteReply('U1', {
            a: 'status', run: 'run-1', st: 'READY',
            launch: { grant: 'none' },
        });
        expect(s.fn_unit('U1')?.fsWarn).toEqual(['keep']);
    });
});

describe('P4F-04 launch grants — never stored', () => {
    it('fn_sanitizeSession strips grant state; the live data keeps it', () => {
        const s = mkSession([{ party: 'U1', role: 'amb' }]);
        s.fn_noteReply('U1', { a: 'grant', run: 'run-1', grant: 'g1', st: 'valid' });
        const sanitized = fn_sanitizeSession(s.fn_data());
        expect(s.fn_unit('U1')?.grant?.st).toBe('valid');          // live untouched
        expect(sanitized.units[0].grant).toBeUndefined();          // persisted clean
        expect(sanitized.units[0].party).toBe('U1');
        expect(sanitized.run).toBe('run-1');
    });
});

describe('MP-0497 unit replace', () => {
    function mkRunSession(): CDeploySession {
        const data: DeploySessionData = {
            op: 'rescue', opHash: 'oh1', run: 'run-1',
            binding: { scout: ['u1', 'u2'], relay: ['u3'] },
            packages: {},
            units: [
                { party: 'u1', role: 'scout', phase: 'started', armed: true, needsArm: false },
                { party: 'u2', role: 'scout', phase: 'started', armed: true, needsArm: false },
                { party: 'u3', role: 'relay', phase: 'started', armed: true, needsArm: false },
            ],
        };
        return new CDeploySession(data);
    }

    it('fn_applyReplace swaps the binding slot and the unit row', () => {
        const s = mkRunSession();
        expect(s.fn_applyReplace('u1', 'u9')).toBe(true);
        expect(s.fn_data().binding).toEqual({ scout: ['u9', 'u2'], relay: ['u3'] });
        expect(s.fn_unit('u1')).toBeUndefined();
        const nu = s.fn_unit('u9');
        expect(nu?.role).toBe('scout');
        expect(nu?.phase).toBe('started');
        expect(s.fn_allStarted()).toBe(true);
    });

    it('fn_applyReplace folds the ready fields but keeps phase started', () => {
        const s = mkRunSession();
        s.fn_applyReplace('u1', 'u9', {
            hash: 'sha256:aa', site_auto_launch: true,
            launch: { has_envelope: true, envelope_hash: 'env1' },
            fs: { gcs: 1 }, warn: ['w1'],
        });
        const nu = s.fn_unit('u9');
        expect(nu?.phase).toBe('started');
        expect(nu?.hash).toBe('sha256:aa');
        expect(nu?.siteAutoLaunch).toBe(true);
        expect(nu?.launchEnvelopeHash).toBe('env1');
        expect(nu?.fs?.gcs).toBe(1);
        expect(nu?.fsWarn).toEqual(['w1']);
    });

    it('fn_applyReplace refuses unknown/duplicate parties', () => {
        const s = mkRunSession();
        expect(s.fn_applyReplace('uX', 'u9')).toBe(false);
        expect(s.fn_applyReplace('u1', 'u2')).toBe(false);   // already bound
        expect(s.fn_applyReplace('u1', 'u3')).toBe(false);   // bound to another role
        expect(s.fn_applyReplace('u1', 'u1')).toBe(false);
        expect(s.fn_data().binding.scout).toEqual(['u1', 'u2']);
    });

    it('fn_rebindMsg is the {a:"rebind"} wire shape', () => {
        expect(fn_rebindMsg({ run: 'run-1', role: 'scout', from: 'u1', to: 'u9' }))
            .toEqual({ a: 'rebind', run: 'run-1', role: 'scout', from: 'u1', to: 'u9' });
    });
});
