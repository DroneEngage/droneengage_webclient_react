/**
 * MP-0342 (MR-E3) — the deploy wizard's requirements page.
 *
 * The wizard opens on the derived de.requirements/1 sheet — what the
 * mission needs, why, and which roles the online fleet already fits —
 * before the bind matrix; Next advances to Bind, and the requirements
 * pill re-opens the page while the wizard is at bind.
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
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';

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
// js_main drags in the ws singleton; confirmations are not under test
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: (t, m, cb) => { if (typeof cb === 'function') cb(true); },
}));
// the leaflet envelope overlay needs no map in jsdom
jest.mock('../../../../js/plan/js_launchEnvelopeView.js', () => ({}));

const OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 'wiz_req',
    roles: { scout: { count: 1, vehicle: 'copter' } },
    missions: { scout: { scan: { trigger: 'op.start', end: 'rtl', steps: [
        { id: 't', nav: 'takeoff', alt: 30 }, { id: 'r', nav: 'rtl' }] } } },
};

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

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_operation.m_operation = OP;
    js_opStore.fn_dispatch({ type: 'load', op: OP });
    js_opDeploy.m_session = null;
    js_opDeploy.fn_setDeploy({ step: 'bind', binding: {} });
});

afterEach(() => {
    act(() => { while (m_roots.length > 0) m_roots.pop().unmount(); });
    document.body.innerHTML = '';
    js_opDeploy.m_session = null;
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
});

describe('MP-0342 deploy wizard — requirements page', () => {
    test('the wizard opens on the requirements page and Next goes to Bind', () => {
        const view = fn_render();
        // the requirements page, not the bind matrix
        const c_req = view.querySelector('[data-role="step-req"]');
        expect(c_req).not.toBeNull();
        expect(view.querySelector('[data-role="step-bind"]')).toBeNull();
        // the sheet's role row + fleet-fit badge rendered
        const c_row = view.querySelector('[data-role="req-role"][data-role-name="scout"]');
        expect(c_row).not.toBeNull();
        expect(c_row.querySelector('[data-role="req-fit"]')).not.toBeNull();
        // the requirements pill is the active step indicator
        expect(view.querySelector('[data-role="deploy-step"][data-step="req"]')
            .className).toContain('active');

        fn_click(view.querySelector('[data-role="deploy-next"]'));
        expect(view.querySelector('[data-role="step-req"]')).toBeNull();
        expect(view.querySelector('[data-role="step-bind"]')).not.toBeNull();
    });

    test('the requirements pill re-opens the page while at bind', () => {
        const view = fn_render();
        fn_click(view.querySelector('[data-role="deploy-next"]'));
        expect(view.querySelector('[data-role="step-bind"]')).not.toBeNull();
        fn_click(view.querySelector('[data-role="deploy-step"][data-step="req"]'));
        expect(view.querySelector('[data-role="step-req"]')).not.toBeNull();
        expect(view.querySelector('[data-role="step-bind"]')).toBeNull();
    });
});
