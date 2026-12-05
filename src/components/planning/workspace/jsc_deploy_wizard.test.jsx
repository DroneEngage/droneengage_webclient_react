/**
 * WC-0077 — the deploy matrix arm controls.
 *
 * Pins the operator path found in the P6-09 run: a disarmed unit that
 * needs arming can be armed from the wizard. The control asks first,
 * reuses the flight-control panel's API_do_Arm(unit, true, false) path,
 * and stays disabled when the account lacks full-control permission.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../js/i18n.js';
import { ClssDeployWizard } from './jsc_deploy_wizard.jsx';
import { js_operation } from '../../../js/plan/js_operation.js';
import * as js_session from '../../../js/state/session.js';
import { js_andruavAuth } from '../../../js/protocol/auth/js_andruav_auth.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
    fn_getAndruavFacade: jest.fn(),
}));
jest.mock('../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
        API_supervisorAction: jest.fn(),
    },
}));
jest.mock('../../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: {
        fn_do_canControl: jest.fn(),
    },
}));
jest.mock('../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: jest.fn(),
}));
jest.mock('../../../js/plan/js_launchEnvelopeView.js', () => ({}));

const fn_unit = (p_party) => ({
    getPartyID: () => p_party,
    m_unitName: `unit-${p_party}`,
    m_IsGCS: false,
    m_IsShutdown: false,
    m_VehicleType: 2,
    m_isArmed: false,
    m_Supervisor: null,
    m_Capabilities: null,
    m_Geo_Tags: {},
    m_Power: {},
});

const UNITS = {};
let m_facade = null;
const m_roots = [];

function fn_renderMatrix(p_units) {
    const c_instance = Object.create(ClssDeployWizard.prototype);
    const c_session = { fn_units: () => p_units };
    const c_view = document.createElement('div');
    document.body.appendChild(c_view);
    const c_root = createRoot(c_view);
    m_roots.push(c_root);
    act(() => {
        c_root.render(ClssDeployWizard.prototype.fn_renderMatrix.call(c_instance, c_session));
    });
    return c_view;
}

function fn_click(p_el) {
    act(() => { p_el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

function fn_deployUnit(p_party, p_extra) {
    return {
        party: p_party,
        role: 'scout',
        phase: 'ready',
        armed: false,
        needsArm: true,
        ...(p_extra ?? {}),
    };
}

beforeEach(() => {
    for (const key of Object.keys(UNITS)) delete UNITS[key];
    for (const party of ['u1', 'u2', 'u3']) UNITS[party] = fn_unit(party);
    m_facade = { API_do_Arm: jest.fn() };
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavFacade.mockReturnValue(m_facade);
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_andruavAuth.fn_do_canControl.mockReturnValue(true);
    fn_do_modal_confirmation.mockReset();
    js_operation.m_operation = null;
});

afterEach(() => {
    while (m_roots.length > 0) act(() => { m_roots.pop().unmount(); });
    document.body.innerHTML = '';
});

describe('WC-0077 — deploy matrix arm controls', () => {
    test('a disarmed unit that needs arming shows Arm; armed and exempt units do not', () => {
        const c_view = fn_renderMatrix([
            fn_deployUnit('u1'),
            fn_deployUnit('u2', { armed: true }),
            fn_deployUnit('u3', { needsArm: false }),
        ]);

        const c_row1 = c_view.querySelector('[data-role="matrix-row"][data-party="u1"]');
        const c_row2 = c_view.querySelector('[data-role="matrix-row"][data-party="u2"]');
        const c_row3 = c_view.querySelector('[data-role="matrix-row"][data-party="u3"]');
        const c_arm = c_row1.querySelector('[data-role="matrix-arm"]');
        expect(c_arm).not.toBeNull();
        expect(c_arm.disabled).toBe(false);
        expect(c_row2.querySelector('[data-role="matrix-arm"]')).toBeNull();
        expect(c_row3.querySelector('[data-role="matrix-arm"]')).toBeNull();
    });

    test('Arm asks for confirmation and then uses the flight-control arm command', () => {
        const c_view = fn_renderMatrix([fn_deployUnit('u1')]);
        const c_arm = c_view.querySelector('[data-role="matrix-arm"][data-party="u1"]');

        fn_click(c_arm);
        expect(fn_do_modal_confirmation).toHaveBeenCalledTimes(1);
        expect(m_facade.API_do_Arm).not.toHaveBeenCalled();
        act(() => { fn_do_modal_confirmation.mock.calls[0][2](false); });
        expect(m_facade.API_do_Arm).not.toHaveBeenCalled();

        fn_click(c_arm);
        expect(fn_do_modal_confirmation).toHaveBeenCalledTimes(2);
        act(() => { fn_do_modal_confirmation.mock.calls[1][2](true); });
        expect(m_facade.API_do_Arm).toHaveBeenCalledWith(UNITS.u1, true, false);
    });

    test('without full-control permission the control is disabled and sends nothing', () => {
        js_andruavAuth.fn_do_canControl.mockReturnValue(false);
        const c_view = fn_renderMatrix([fn_deployUnit('u1')]);
        const c_arm = c_view.querySelector('[data-role="matrix-arm"][data-party="u1"]');

        expect(c_arm).not.toBeNull();
        expect(c_arm.disabled).toBe(true);
        fn_click(c_arm);
        expect(fn_do_modal_confirmation).not.toHaveBeenCalled();
        expect(m_facade.API_do_Arm).not.toHaveBeenCalled();
    });

    test('Arm all confirms once and arms only the units that still need arming', () => {
        const c_view = fn_renderMatrix([
            fn_deployUnit('u1'),
            fn_deployUnit('u2'),
            fn_deployUnit('u3', { armed: true }),
        ]);
        const c_armAll = c_view.querySelector('[data-role="matrix-arm-all"]');
        expect(c_armAll).not.toBeNull();
        expect(c_armAll.disabled).toBe(false);

        fn_click(c_armAll);
        expect(fn_do_modal_confirmation).toHaveBeenCalledTimes(1);
        act(() => { fn_do_modal_confirmation.mock.calls[0][2](true); });
        expect(m_facade.API_do_Arm).toHaveBeenCalledTimes(2);
        expect(m_facade.API_do_Arm).toHaveBeenNthCalledWith(1, UNITS.u1, true, false);
        expect(m_facade.API_do_Arm).toHaveBeenNthCalledWith(2, UNITS.u2, true, false);
    });
});
