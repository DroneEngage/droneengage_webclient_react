/**
 * TASK-P4F-06 — js_opDeploy launch grants: the impure authorize/revoke
 * path against the real store.
 *
 * Pins the spec's send rules:
 *   - authorize goes out bound to unit/run/envelope + journals an
 *     OPERATOR line
 *   - the resend loop runs every 3 s, at most 3 sends, then reports
 *     'no answer' (pending.exhausted)
 *   - a matching {a:"grant"} reply stops the loop (authorize resolves
 *     on valid|rejected; revoke on void|used|rejected)
 *   - a grant reply about ANOTHER grant id does not stop the loop
 *   - the persisted session blob never carries grant state
 */

import { js_opDeploy } from '../js_opDeploy.js';
import { CDeploySession } from '../../core/mission/deploy/deploySession';
import { js_gcsJournal } from '../../fleet/js_gcsJournal.js';
import * as js_session from '../../state/session.js';
import { AndruavClientFacade } from '../../protocol/server_comm/js_andruav_facade.js';

// NOTE: jest.fn(impl) inside a factory ignores impl here — every value
// is set through mockReturnValue in beforeEach
jest.mock('../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
}));
jest.mock('../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
    },
}));

const RUN = 'run-launch-1';
const ENVELOPE_HASH = 'sha256:env_test';

/** a compiled de.package carrying a launch envelope (fn_roleLaunchJson
 *  parses the stored pkg string — compile is not under test here). */
const PKG = JSON.stringify({
    schema: 'de.package/2.3',
    launch: {
        envelope: {
            sources: ['gcs'], missions: ['scan'],
            area: [[30.0, 31.0], [30.01, 31.0], [30.01, 31.01]],
            max_alt_m: 120, max_range_m: 500, max_flight_s: 600,
            min_bat: 60, valid_for_s: 7200, max_launches: 2, speed_mps: 5,
        },
        envelope_hash: ENVELOPE_HASH,
    },
});

function fn_session(p_unitExtra) {
    return new CDeploySession({
        op: 'test-op', opHash: 'oh_test', run: RUN,
        binding: { scout: ['u1'] },
        packages: {
            scout: { pkg: PKG, hash: 'sha256:pkg_test', vehicleClass: 'copter', missions: [] },
        },
        units: [{
            party: 'u1', role: 'scout', phase: 'ready',
            armed: true, needsArm: false,
            siteAutoLaunch: true, launchEnvelopeHash: ENVELOPE_HASH,
            ...(p_unitExtra ?? {}),
        }],
    });
}

/** the last authorize/revoke payload sent to a party. */
function fn_sentMsg(p_index) {
    const calls = AndruavClientFacade.API_sendOpControl.mock.calls;
    return calls[calls.length - 1 - (p_index ?? 0)][1];
}

beforeEach(() => {
    jest.useFakeTimers();
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: () => null,
        fn_getUnitsSorted: () => [],
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_opDeploy.m_session = fn_session();
    js_gcsJournal.fn_clear();
});

afterEach(() => {
    js_opDeploy.fn_grantClearAll();
    js_opDeploy.m_session = null;
    jest.useRealTimers();
    AndruavClientFacade.API_sendOpControl.mockClear();
});

describe('P4F-06 authorize — send + journal', () => {
    test('mints a grant bound to unit/run/envelope and journals the line', () => {
        const res = js_opDeploy.fn_authorizeLaunch('u1', { validForS: 3600 });
        expect(res.ok).toBe(true);
        const msg = fn_sentMsg();
        expect(msg.a).toBe('authorize');
        expect(msg.run).toBe(RUN);
        expect(msg.grant.party).toBe('u1');
        expect(msg.grant.role).toBe('scout');
        expect(msg.grant.envelope_hash).toBe(ENVELOPE_HASH);
        expect(msg.grant.valid_for_s).toBe(3600);
        expect(msg.grant.max_launches).toBe(2);
        expect(msg.grant.gcs).toBe('gcs_test');
        const lines = js_gcsJournal.fn_lines(RUN) ?? [];
        expect(lines.some((l) => l.includes('OPERATOR authorize launch u1'))).toBe(true);
    });

    test('defaults validity to the envelope cap; a larger pick throws', () => {
        const res = js_opDeploy.fn_authorizeLaunch('u1', {});
        expect(res.ok).toBe(true);
        expect(fn_sentMsg().grant.valid_for_s).toBe(7200);
        const bad = js_opDeploy.fn_authorizeLaunch('u1', { validForS: 99999 });
        expect(bad.ok).toBe(false);
    });

    test('a unit without a launch role cannot be authorized', () => {
        const res = js_opDeploy.fn_authorizeLaunch('ghost', {});
        expect(res.ok).toBe(false);
    });
});

describe('P4F-06 authorize — the resend loop', () => {
    test('resends every 3 s, at most 3 sends, then reports no answer', () => {
        js_opDeploy.fn_authorizeLaunch('u1', {});
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(3000);
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(3000);
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalledTimes(3);
        // the budget is spent — no fourth send, pending reports exhausted
        jest.advanceTimersByTime(9000);
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalledTimes(3);
        const p = js_opDeploy.fn_launchPending('u1');
        expect(p.exhausted).toBe(true);
        expect(p.sends).toBe(3);
    });

    test('a matching grant reply stops the loop', () => {
        js_opDeploy.fn_authorizeLaunch('u1', {});
        const grantId = fn_sentMsg().grant.id;
        jest.advanceTimersByTime(3000);   // second send
        js_opDeploy.fn_noteReply({ senderID: 'u1',
            entry: { a: 'grant', run: RUN, grant: grantId, st: 'valid', left_s: 7200 } });
        expect(js_opDeploy.fn_launchPending('u1')).toBeNull();
        jest.advanceTimersByTime(30000);
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalledTimes(2);
        // the session folded the grant
        expect(js_opDeploy.m_session.fn_unit('u1').grant.st).toBe('valid');
    });

    test('a reply about another grant id keeps the loop alive', () => {
        js_opDeploy.fn_authorizeLaunch('u1', {});
        js_opDeploy.fn_noteReply({ senderID: 'u1',
            entry: { a: 'grant', run: RUN, grant: 'stale-grant', st: 'valid' } });
        expect(js_opDeploy.fn_launchPending('u1')).not.toBeNull();
        jest.advanceTimersByTime(3000);
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalledTimes(2);
    });

    test('a rejected reply also resolves the loop', () => {
        js_opDeploy.fn_authorizeLaunch('u1', {});
        const grantId = fn_sentMsg().grant.id;
        js_opDeploy.fn_noteReply({ senderID: 'u1',
            entry: { a: 'grant', run: RUN, grant: grantId, st: 'rejected', why: 'denied' } });
        expect(js_opDeploy.fn_launchPending('u1')).toBeNull();
    });
});

describe('P4F-06 revoke — resends until void', () => {
    test('sends revoke_launch and stops on the void reply', () => {
        // a live grant in the session (as if a valid reply folded earlier)
        js_opDeploy.m_session.fn_unit('u1').grant = { id: 'g-live', st: 'valid' };
        const res = js_opDeploy.fn_revokeLaunch('u1');
        expect(res.ok).toBe(true);
        const msg = fn_sentMsg();
        expect(msg.a).toBe('revoke_launch');
        expect(msg.run).toBe(RUN);
        expect(msg.grant).toBe('g-live');
        jest.advanceTimersByTime(3000);
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalledTimes(2);
        js_opDeploy.fn_noteReply({ senderID: 'u1',
            entry: { a: 'grant', run: RUN, grant: 'g-live', st: 'void', why: 'revoked' } });
        expect(js_opDeploy.fn_launchPending('u1')).toBeNull();
        const lines = js_gcsJournal.fn_lines(RUN) ?? [];
        expect(lines.some((l) => l.includes('OPERATOR revoke launch u1'))).toBe(true);
    });

    test('revoke without a grant reports an error', () => {
        const res = js_opDeploy.fn_revokeLaunch('u1');
        expect(res.ok).toBe(false);
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });
});

describe('P4F-06 — the never-persisted grant', () => {
    test('the localStorage session blob carries no grant state', () => {
        js_opDeploy.m_session.fn_unit('u1').grant = { id: 'g1', st: 'valid' };
        js_opDeploy.fn_persist();
        const raw = window.localStorage.getItem('de_op_deploy_v1');
        expect(raw).not.toBeNull();
        const data = JSON.parse(raw);
        expect(data.session.units[0].grant).toBeUndefined();
        // the live session still holds the fold
        expect(js_opDeploy.m_session.fn_unit('u1').grant.st).toBe('valid');
    });
});
