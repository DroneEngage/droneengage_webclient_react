/**
 * MP-0504 — js_opDeploy.fn_quickFly: one confirmed PREPARE → arm → START
 * for the single eligible unit, with every failure stopping the chain.
 *
 * The fake facade records the wire order; the fake unit list feeds the
 * real binding/fit/verifier path. No browser APIs beyond jsdom storage.
 */
import { js_operation } from '../../../../plan/js_operation.js';
import { js_opVerify } from '../../../../plan/js_opVerify.js';
import { js_opDeploy } from '../../../../plan/js_opDeploy.js';
import { js_opStore } from '../../workspace/opStore';
import * as js_session from '../../../../state/session.js';
import { js_andruavAuth } from '../../../../protocol/auth/js_andruav_auth.js';
import { js_gcsJournal } from '../../../../fleet/js_gcsJournal.js';
import { AndruavClientFacade } from '../../../../protocol/server_comm/js_andruav_facade.js';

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
    op: 'quick_plain',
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

const ORDER = [];
let UNITS = {};
let m_facade = null;

const fn_unit = (p_party, p_armed) => ({
    getPartyID: () => p_party,
    m_unitName: `unit-${p_party}`,
    m_IsGCS: false,
    m_IsShutdown: false,
    m_VehicleType: 2,
    m_isArmed: p_armed === true,
    m_Supervisor: null,
    m_Capabilities: null,
    m_Geo_Tags: {},
    m_Power: {},
});

function fn_loadOp() {
    js_operation.m_operation = OP_PLAIN;
    js_opStore.fn_dispatch({ type: 'load', op: OP_PLAIN });
}

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    ORDER.length = 0;
    UNITS = { u1: fn_unit('u1', false) };
    m_facade = { API_do_Arm: jest.fn(() => ORDER.push('arm')) };
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_session.fn_getAndruavFacade.mockReturnValue(m_facade);
    js_andruavAuth.fn_do_canControl.mockImplementation(() => true);
    AndruavClientFacade.API_sendOpControl.mockImplementation((p_party, p_msg) => {
        ORDER.push(`send:${p_msg?.a ?? 'op'}`);
    });
    AndruavClientFacade.API_saveMission.mockImplementation(() => ORDER.push('save'));
    js_gcsJournal.fn_noteOperator.mockClear();
    js_opVerify.m_findings = [];
    js_opVerify.m_deployFindings = [];
    js_opVerify.m_ack = new Set();
    js_opVerify.m_dyn = null;
    js_opVerify.m_dynRunning = false;
    js_opVerify.m_wind = null;
    js_opDeploy.m_session = null;
    js_opDeploy.m_fleetStart = null;
    js_opDeploy.m_quickFly = null;
    js_opDeploy.m_quickFlyPick = null;
    js_opDeploy.m_compile = null;
    fn_loadOp();
});

afterEach(() => {
    js_opDeploy.m_session = null;
    js_opDeploy.m_fleetStart = null;
    js_opDeploy.fn_reset();
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
    jest.restoreAllMocks();
});

describe('MP-0504 — js_opDeploy.fn_quickFly', () => {
    test('eligible unit: one PREPARE, arm after READY, then one START, in order', () => {
        const c_preview = js_opDeploy.fn_quickFlyPreview('u1');
        expect(c_preview.plan.eligible).toBe(true);
        expect(c_preview.errors).toEqual([]);

        const c_res = js_opDeploy.fn_quickFly('u1', c_preview.warnings);
        expect(c_res.ok).toBe(true);
        expect(ORDER).toEqual(['send:prepare']);
        expect(js_opDeploy.fn_deploy().binding).toEqual({ solo: ['u1'] });

        const c_run = js_opDeploy.fn_runId();
        js_opDeploy.fn_noteReply({ unit: UNITS.u1, senderID: 'u1',
            entry: { a: 'ready', run: c_run } });
        expect(ORDER).toEqual(['send:prepare', 'arm']);
        expect(m_facade.API_do_Arm).toHaveBeenCalledWith(UNITS.u1, true, false);
        expect(js_opDeploy.fn_quickFlyState().phase).toBe('arm');

        UNITS.u1.m_isArmed = true;
        js_opDeploy.fn_driveFleetStart();
        expect(ORDER).toEqual(['send:prepare', 'arm', 'send:start']);
        expect(js_opDeploy.fn_quickFlyState().phase).toBe('start');

        js_opDeploy.fn_noteReply({ unit: UNITS.u1, senderID: 'u1',
            entry: { a: 'started', run: c_run } });
        expect(js_opDeploy.fn_deploy().step).toBe('run');
        expect(js_opDeploy.fn_quickFlyState().phase).toBe('run');
    });

    test('a verifier error stops before PREPARE and journals one line', () => {
        jest.spyOn(js_opVerify, 'fn_deployVerdict').mockReturnValue({
            ok: false,
            errors: [{ path: 'missions.solo.main', message: 'VER-001: boom' }],
        });
        const c_res = js_opDeploy.fn_quickFly('u1', []);
        expect(c_res.ok).toBe(false);
        expect(ORDER).toEqual([]);
        expect(js_opDeploy.fn_quickFlyState().phase).toBe('failed');
        expect(js_opDeploy.fn_quickFlyState().reason).toContain('VER-001');
        expect(js_gcsJournal.fn_noteOperator).toHaveBeenCalledTimes(1);
    });

    test('NOT_READY stops the chain: no arm, no START, reason in state', () => {
        const c_warnings = js_opDeploy.fn_quickFlyPreview('u1').warnings;
        expect(js_opDeploy.fn_quickFly('u1', c_warnings).ok).toBe(true);
        const c_run = js_opDeploy.fn_runId();
        js_opDeploy.fn_noteReply({ unit: UNITS.u1, senderID: 'u1',
            entry: { a: 'fail', run: c_run, why: 'NOT_READY' } });

        expect(ORDER).toEqual(['send:prepare']);
        expect(m_facade.API_do_Arm).not.toHaveBeenCalled();
        expect(js_opDeploy.fn_quickFlyState().phase).toBe('failed');
        expect(js_opDeploy.fn_quickFlyState().reason).toContain('NOT_READY');
        expect(js_gcsJournal.fn_noteOperator).toHaveBeenCalledWith(expect.any(String),
            expect.stringContaining('quick fly u1 solo: PREPARE failed: NOT_READY'));
    });

    test('no READY before the timeout stops the chain with the timeout reason', () => {
        const c_warnings = js_opDeploy.fn_quickFlyPreview('u1').warnings;
        expect(js_opDeploy.fn_quickFly('u1', c_warnings).ok).toBe(true);
        js_opDeploy.m_session.fn_unit('u1').sentAt = Date.now() - 70000;
        js_opDeploy.fn_tick();

        expect(ORDER).toEqual(['send:prepare']);
        expect(m_facade.API_do_Arm).not.toHaveBeenCalled();
        expect(js_opDeploy.fn_quickFlyState().phase).toBe('failed');
        expect(js_opDeploy.fn_quickFlyState().reason).toBe('no READY before timeout');
        expect(js_gcsJournal.fn_noteOperator).toHaveBeenCalledWith(expect.any(String),
            expect.stringContaining('quick fly u1 solo: no READY before timeout'));
    });
});
