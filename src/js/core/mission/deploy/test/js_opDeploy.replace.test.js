/**
 * MP-0497 — js_opDeploy.fn_replaceUnit: the run-view "Replace unit"
 * action. PREPARE (role package + running run id + the swapped bind map)
 * goes to the new unit first; only its 'ready' fans {a:"rebind"} out to
 * every other bound unit; only when the rebind round settles (all acked
 * or the 10 s bound) does the late-join START (start_in_ms 0) go out;
 * the session commits the swap on 'started'. A PREPARE fail stops the
 * chain with no rebind and no ABORT; a rebind refusal is part-applied —
 * the run view keeps the refused list.
 *
 * The fake facade records every 1094 send; the fake unit list feeds the
 * real binding/fit/compile path. No browser APIs beyond jsdom storage.
 */
import { js_operation } from '../../../../plan/js_operation.js';
import { js_opDeploy } from '../../../../plan/js_opDeploy.js';
import { js_opStore } from '../../workspace/opStore';
import * as js_session from '../../../../state/session.js';
import { AndruavClientFacade } from '../../../../protocol/server_comm/js_andruav_facade.js';
import { CDeploySession } from '../deploySession';

jest.mock('../../../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
    fn_getAndruavFacade: jest.fn(),
}));
jest.mock('../../../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
    },
}));
jest.mock('../../../../protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: {
        fn_do_canControl: jest.fn(),
        m_username: 'tester',
    },
}));
jest.mock('../../../../fleet/js_gcsJournal.js', () => ({
    js_gcsJournal: { fn_noteOperator: jest.fn() },
}));

const OP_PLAIN = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'replace_plain',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            main: {
                trigger: 'op.start', end: 'rtl',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    { id: 'r', nav: 'rtl' },
                ],
            },
        },
    },
};

const RUN = 'run-replace';

/** every 1094 send, in order: {to, a, msg} */
const SENT = [];
let UNITS = {};

const fn_unit = (p_party, p_type) => ({
    getPartyID: () => p_party,
    m_unitName: `unit-${p_party}`,
    m_IsGCS: false,
    m_IsShutdown: false,
    m_VehicleType: p_type ?? 2,          // 2 = Andruav QUAD -> 'copter'
    m_isArmed: true,
    m_Supervisor: { st: 'RUNNING', op: 'replace_plain', run: RUN },
    m_Capabilities: null,
    m_Geo_Tags: {},
    m_Power: {},
});

/** a live, fully-started deploy session over binding {solo:[u1,u2,u5]} —
 *  u1 is the unit being replaced. */
function fn_session() {
    return new CDeploySession({
        op: 'replace_plain', opHash: 'oh1', run: RUN,
        binding: { solo: ['u1', 'u2', 'u5'] },
        packages: {
            solo: {
                role: 'solo', vehicleClass: 'copter',
                pkg: 'PKG', hash: 'sha256:pkg',
                missions: [{ id: 'main', isSensor: false, isStart: true }],
                startMission: 'main',
                errors: [], warnings: [], ok: true,
            },
        },
        units: ['u1', 'u2', 'u5'].map((p) => ({
            party: p, role: 'solo', phase: 'started', armed: true, needsArm: false,
        })),
    });
}

function fn_reply(p_party, p_entry) {
    js_opDeploy.fn_noteReply({ unit: UNITS[p_party], senderID: p_party, entry: p_entry });
}

const fn_sends = (p_a) => SENT.filter((s) => s.a === p_a);

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    SENT.length = 0;
    // u1/u2/u5 are bound and running the op; u3 is a free copter;
    // u4 is a plane (wrong class); u6 is a copter without a supervisor
    UNITS = {
        u1: fn_unit('u1'), u2: fn_unit('u2'), u5: fn_unit('u5'),
        // u3 is free: supervisor up but engine idle (not RUNNING/PAUSED)
        u3: { ...fn_unit('u3'), m_Supervisor: { st: 'IDLE' } },
        u4: fn_unit('u4', 3),
        u6: { ...fn_unit('u6'), m_Supervisor: null },
    };
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_session.fn_getAndruavFacade.mockReturnValue({});
    AndruavClientFacade.API_sendOpControl.mockImplementation((p_party, p_msg) => {
        SENT.push({ to: p_party, a: p_msg?.a, msg: p_msg });
    });
    AndruavClientFacade.API_saveMission.mockImplementation(() => {});
    js_opDeploy.m_session = fn_session();
    js_opDeploy.m_fleetStart = null;
    js_opDeploy.m_replace = null;
    js_opDeploy.m_compile = null;
    js_opDeploy.m_startAborted = true;   // the original START round is over
    js_operation.m_operation = OP_PLAIN;
    js_opStore.fn_dispatch({ type: 'load', op: OP_PLAIN });
});

afterEach(() => {
    js_opDeploy.m_session = null;
    js_opDeploy.m_fleetStart = null;
    js_opDeploy.m_replace = null;
    js_opDeploy.fn_reset();
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
    jest.restoreAllMocks();
});

describe('MP-0497 — js_opDeploy.fn_replaceCandidates', () => {
    test('free same-class supervised units only — bound, wrong-class and supervisor-less units are out', () => {
        const c_cands = js_opDeploy.fn_replaceCandidates('u1');
        expect(c_cands.map((c) => c.party)).toEqual(['u3']);
    });
});

describe('MP-0497 — fn_replaceUnit wire order', () => {
    test('PREPARE -> rebind fan-out -> late-join START -> session commit', () => {
        const c_res = js_opDeploy.fn_replaceUnit('u1', 'u3');
        expect(c_res.ok).toBe(true);

        // 1. PREPARE to the new unit only, carrying the run id, the role
        //    package and the swapped fleet bind map (u1 out, u3 in)
        const c_prepare = SENT.filter((s) => s.a === 'prepare');
        expect(c_prepare.length).toBe(1);
        expect(c_prepare[0].to).toBe('u3');
        expect(c_prepare[0].msg.run).toBe(RUN);
        expect(c_prepare[0].msg.pkg).toBe('PKG');
        expect(c_prepare[0].msg.bind).toEqual({ u3: 'solo', u2: 'solo', u5: 'solo' });
        expect(SENT.some((s) => s.a === 'rebind' || s.a === 'start' || s.a === 'abort')).toBe(false);
        expect(js_opDeploy.fn_replaceState().phase).toBe('prepare');

        // 2. 'ready' -> {a:"rebind"} to every other bound unit (u2, u5 —
        //    never the replaced u1, never the new u3)
        fn_reply('u3', { a: 'ready', run: RUN, hash: 'sha256:pkg' });
        const c_rebinds = fn_sends('rebind');
        expect(c_rebinds.length).toBe(2);
        expect(c_rebinds.map((s) => s.to).sort()).toEqual(['u2', 'u5']);
        for (const s of c_rebinds) {
            expect(s.msg).toEqual({ a: 'rebind', run: RUN, role: 'solo', from: 'u1', to: 'u3' });
        }
        expect(fn_sends('start').length).toBe(0);
        expect(js_opDeploy.fn_replaceState().phase).toBe('rebind');

        // 3. all acked -> the late-join START (start_in_ms 0 = NOW) to u3
        fn_reply('u2', { a: 'rebound', run: RUN, role: 'solo', from: 'u1', to: 'u3' });
        expect(fn_sends('start').length).toBe(0);           // u5 still pending
        fn_reply('u5', { a: 'rebound', run: RUN, role: 'solo', from: 'u1', to: 'u3' });
        const c_starts = fn_sends('start');
        expect(c_starts.length).toBe(1);
        expect(c_starts[0].to).toBe('u3');
        expect(c_starts[0].msg.a).toBe('start');
        expect(c_starts[0].msg.run).toBe(RUN);
        expect(c_starts[0].msg.start_in_ms).toBe(0);
        expect(c_starts[0].msg.start).toEqual({ solo: 'main' });
        expect(js_opDeploy.fn_replaceState().phase).toBe('start');

        // 4. 'started' -> the session commits: u1's row becomes u3's,
        //    the binding swaps, the deploy slice follows
        fn_reply('u3', { a: 'started', run: RUN });
        const c_sess = js_opDeploy.fn_session();
        expect(c_sess.fn_unit('u1')).toBeUndefined();
        expect(c_sess.fn_unit('u3')?.phase).toBe('started');
        expect(c_sess.fn_data().binding).toEqual({ solo: ['u3', 'u2', 'u5'] });
        expect(js_opDeploy.fn_deploy().binding).toEqual({ solo: ['u3', 'u2', 'u5'] });
        expect(js_opDeploy.fn_replaceState().phase).toBe('done');
        expect(js_opDeploy.fn_replaceState().refused).toEqual([]);
        // never an ABORT anywhere in the flow
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
    });

    test('PREPARE fail -> no rebind, no START, no ABORT; the reason lands in state', () => {
        expect(js_opDeploy.fn_replaceUnit('u1', 'u3').ok).toBe(true);
        fn_reply('u3', { a: 'fail', run: RUN, why: 'BAD_PACKAGE' });

        expect(fn_sends('rebind').length).toBe(0);
        expect(fn_sends('start').length).toBe(0);
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
        expect(js_opDeploy.fn_replaceState().phase).toBe('failed');
        expect(js_opDeploy.fn_replaceState().reason).toContain('BAD_PACKAGE');
        // the session is untouched — u1 still holds the role
        expect(js_opDeploy.fn_session().fn_data().binding).toEqual({ solo: ['u1', 'u2', 'u5'] });
        expect(js_opDeploy.fn_session().fn_unit('u1')?.phase).toBe('started');
    });

    test('a rebind refusal is part-applied: START still goes out, the refused list stays', () => {
        expect(js_opDeploy.fn_replaceUnit('u1', 'u3').ok).toBe(true);
        fn_reply('u3', { a: 'ready', run: RUN, hash: 'sha256:pkg' });

        // u2 refuses; u5 acks -> the round settles and START proceeds
        fn_reply('u2', { a: 'fail', run: RUN, why: 'hash mismatch' });
        expect(fn_sends('start').length).toBe(0);           // u5 still pending
        fn_reply('u5', { a: 'rebound', run: RUN, role: 'solo', from: 'u1', to: 'u3' });
        expect(fn_sends('start').length).toBe(1);

        fn_reply('u3', { a: 'started', run: RUN });
        const c_state = js_opDeploy.fn_replaceState();
        expect(c_state.phase).toBe('done');
        expect(c_state.refused).toEqual(['u2']);
        expect(c_state.rebound).toEqual(['u5']);
        // the run view keeps the part-applied record for the badges
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
    });

    test('a silent rebind times out at 10 s: the START still goes out (never an ABORT)', () => {
        expect(js_opDeploy.fn_replaceUnit('u1', 'u3').ok).toBe(true);
        fn_reply('u3', { a: 'ready', run: RUN, hash: 'sha256:pkg' });
        expect(fn_sends('rebind').length).toBe(2);

        // age the rebind past the bound and tick
        js_opDeploy.m_replace.rebindSentAt = Date.now() - 11000;
        js_opDeploy.m_replace.resent = true;               // the 5 s resend already fired
        js_opDeploy.fn_tick();
        const c_starts = fn_sends('start');
        expect(c_starts.length).toBe(1);
        expect(c_starts[0].to).toBe('u3');
        expect(c_starts[0].msg.start_in_ms).toBe(0);
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
        expect(js_opDeploy.fn_replaceState().phase).toBe('start');
    });

    test('a START fail fails the replace without committing the swap', () => {
        expect(js_opDeploy.fn_replaceUnit('u1', 'u3').ok).toBe(true);
        fn_reply('u3', { a: 'ready', run: RUN, hash: 'sha256:pkg' });
        fn_reply('u2', { a: 'rebound', run: RUN, role: 'solo', from: 'u1', to: 'u3' });
        fn_reply('u5', { a: 'rebound', run: RUN, role: 'solo', from: 'u1', to: 'u3' });
        expect(fn_sends('start').length).toBe(1);

        fn_reply('u3', { a: 'fail', run: RUN, why: 'engine busy' });
        expect(js_opDeploy.fn_replaceState().phase).toBe('failed');
        expect(js_opDeploy.fn_replaceState().reason).toContain('engine busy');
        // no commit: the binding still names u1
        expect(js_opDeploy.fn_session().fn_data().binding).toEqual({ solo: ['u1', 'u2', 'u5'] });
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
    });

    test('a second replace is refused while one is in flight', () => {
        expect(js_opDeploy.fn_replaceUnit('u1', 'u3').ok).toBe(true);
        const c_res = js_opDeploy.fn_replaceUnit('u2', 'u3');
        expect(c_res.ok).toBe(false);
        expect(c_res.error).toContain('already in progress');
    });
});
