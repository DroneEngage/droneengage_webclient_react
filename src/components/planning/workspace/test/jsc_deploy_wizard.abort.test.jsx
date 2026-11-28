/**
 * MP-0358 — the wizard footer's ABORT vs Cancel deploy.
 *
 * The supervisor's stop is an engine transition, never an FC command, so
 * ABORT is disabled while no bound unit is RUNNING/PAUSED (its tooltip
 * says the FC keeps its mission). The wizard reset it used to carry stays
 * reachable through "Cancel deploy", shown exactly while ABORT is blocked.
 */


/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssDeployWizard } from '../jsc_deploy_wizard.jsx';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';
import * as js_session from '../../../../js/state/session.js';

const PLC001_BAD = require('../../../../js/core/mission/test/__fixtures__/verify/PLC-001.bad.op.json');

jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
        API_supervisorAction: jest.fn(),   // AN-0229 supervisor probe
    },
}));
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: (t, m, cb) => { if (typeof cb === 'function') cb(true); },
}));
jest.mock('../../../../js/plan/js_launchEnvelopeView.js', () => ({}));

const fn_unit = (p_party) => ({
    getPartyID: () => p_party,
    m_unitName: p_party,
    m_IsGCS: false, m_IsShutdown: false,
    m_VehicleType: 2,
    m_isArmed: true,
    m_Supervisor: null, m_Capabilities: null,
    m_Geo_Tags: {}, m_Power: {},
});
const UNITS = { u1: fn_unit('u1') };

const m_roots = [];
function fn_render() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssDeployWizard />); });
    return view;
}

function fn_click(p_el) {
    act(() => { p_el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

/** an op loaded with u1 bound to its role, sitting on the given step. */
function fn_loadBound(p_step) {
    js_operation.m_operation = PLC001_BAD;
    js_opStore.fn_dispatch({ type: 'load', op: PLC001_BAD });
    js_opDeploy.m_session = null;
    js_opDeploy.fn_setDeploy({ step: p_step, binding: { scout: ['u1'] } });
}

const fn_abortBtn = (v) => v.querySelector('[data-role="deploy-abort"]');
const fn_cancelBtn = (v) => v.querySelector('[data-role="deploy-cancel"]');

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    UNITS.u1.m_Supervisor = null;
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
});

afterEach(() => {
    act(() => { while (m_roots.length > 0) m_roots.pop().unmount(); });
    document.body.innerHTML = '';
    js_opDeploy.m_session = null;
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
    jest.restoreAllMocks();
});

describe('MP-0358 — ABORT only while a run can be stopped', () => {

    test.each([null, 'IDLE', 'READY', 'DONE'])('st=%s: ABORT disabled with the FC-keeps-its-mission tip', (p_st) => {
        UNITS.u1.m_Supervisor = (p_st === null) ? null : { st: p_st };
        fn_loadBound('run');
        const view = fn_render();
        expect(fn_abortBtn(view).disabled).toBe(true);
        expect(fn_abortBtn(view).title).toMatch(/FC keeps its mission/);
        expect(fn_abortBtn(view).title).toMatch(/change mode/);
    });

    test.each(['RUNNING', 'PAUSED'])('st=%s: ABORT enabled, no Cancel deploy', (p_st) => {
        UNITS.u1.m_Supervisor = { st: p_st };
        fn_loadBound('run');
        const view = fn_render();
        expect(fn_abortBtn(view).disabled).toBe(false);
        expect(fn_cancelBtn(view)).toBeNull();
    });

    test('blocked ABORT leaves Cancel deploy, which resets the wizard', () => {
        UNITS.u1.m_Supervisor = { st: 'READY' };
        fn_loadBound('run');
        const fn_abort = jest.spyOn(js_opDeploy, 'fn_abortWizard');
        const view = fn_render();
        expect(fn_cancelBtn(view)).not.toBeNull();
        expect(fn_cancelBtn(view).title).toMatch(/FC keeps its mission/);
        fn_click(fn_cancelBtn(view));
        expect(fn_abort).toHaveBeenCalledWith('operator');
    });

    test('nothing bound yet: Cancel deploy still offers the way out', () => {
        js_operation.m_operation = PLC001_BAD;
        js_opStore.fn_dispatch({ type: 'load', op: PLC001_BAD });
        js_opDeploy.fn_setDeploy({ step: 'bind', binding: {} });
        const view = fn_render();
        expect(fn_abortBtn(view).disabled).toBe(true);
        expect(fn_cancelBtn(view)).not.toBeNull();
    });

    test('declining the Cancel deploy confirm resets nothing', () => {
        UNITS.u1.m_Supervisor = { st: 'READY' };
        fn_loadBound('run');
        const js_main = require('../../../../js/app/js_main.js');
        jest.spyOn(js_main, 'fn_do_modal_confirmation')
            .mockImplementation((t, m, cb) => { if (typeof cb === 'function') cb(false); });
        const fn_abort = jest.spyOn(js_opDeploy, 'fn_abortWizard');
        const view = fn_render();
        fn_click(fn_cancelBtn(view));
        expect(fn_abort).not.toHaveBeenCalled();
    });
});
