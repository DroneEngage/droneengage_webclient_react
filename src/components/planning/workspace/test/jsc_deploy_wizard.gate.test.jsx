/**
 * MP-0310 (AIM-D4b) — the deploy gate in the wizard, end to end.
 *
 * Drives the real ClssDeployWizard through Bind -> Verify against the
 * MP-0309 bad fixtures (PLC-001 unbound place, PLC-002 moved place,
 * ASM-001 AI assumptions) and exercises the deploy gate the way the
 * acceptance items read:
 *
 *   1. deploy is blocked while any placeholder is unbound — the PLC-001
 *      rows render as errors, the verify Next stays gated, and a direct
 *      fn_prepare() refuses with the PLC-001 message.
 *   2. the place-moved + AI-assumption warnings need an ack — ticking
 *      each checkbox clears that rule's "needs acknowledgement" entry
 *      from the deploy verdict (the select-all box ticks them in one go).
 *
 * Note: the fixtures carry no templates, so the dynamic template run
 * (Web Worker, absent in jsdom) is not needed — the ops stay outside
 * fn_opNeedsDynamic and no VER-002 row gates the verdict.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssDeployWizard } from '../jsc_deploy_wizard.jsx';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { js_opVerify } from '../../../../js/plan/js_opVerify.js';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';
import * as js_session from '../../../../js/state/session.js';
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';

const PLC001_BAD = require('../../../../js/core/mission/test/__fixtures__/verify/PLC-001.bad.op.json');
const PLC002_BAD = require('../../../../js/core/mission/test/__fixtures__/verify/PLC-002.bad.op.json');
const ASM001_BAD = require('../../../../js/core/mission/test/__fixtures__/verify/ASM-001.bad.op.json');

// one op carrying both ack-gated findings: a moved place + two assumptions
const MOVED_AND_ASSUMED = {
    ...ASM001_BAD,
    op: 'plc002_asm001_bad',
    places: PLC002_BAD.places,
};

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
function fn_render(p_props) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssDeployWizard {...(p_props ?? {})} />); });
    return view;
}

function fn_click(p_el) {
    act(() => { p_el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

/** load + bind u1 -> scout, walk the real Next buttons to Verify. */
function fn_toVerify(p_view, p_op) {
    // requirements page -> bind matrix
    expect(p_view.querySelector('[data-role="step-req"]')).not.toBeNull();
    fn_click(p_view.querySelector('[data-role="deploy-next"]'));
    expect(p_view.querySelector('[data-role="step-bind"]')).not.toBeNull();
    // bind the fake unit to the one role through the real cell click
    fn_click(p_view.querySelector(
        '[data-role="bind-cell"][data-party="u1"][data-role-name="scout"]'));
    expect(js_opDeploy.fn_binding()).toEqual({ scout: ['u1'] });
    fn_click(p_view.querySelector('[data-role="deploy-next"]'));
    expect(js_opDeploy.fn_deploy().step).toBe('verify');
    expect(p_view.querySelector('[data-role="step-verify"]')).not.toBeNull();
}

function fn_load(p_op) {
    js_operation.m_operation = p_op;
    js_opStore.fn_dispatch({ type: 'load', op: p_op });
    js_opDeploy.m_session = null;
    js_opDeploy.fn_setDeploy({ step: 'bind', binding: {} });
    act(() => { js_opVerify.fn_verifyNow({}); });
}

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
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
    js_opVerify.m_ack = new Set();
    js_opStore.fn_dispatch({ type: 'load', op: null });
    AndruavClientFacade.API_sendOpControl.mockClear();
});

describe('MP-0310 (AIM-D4b) — deploy gate UI', () => {

    test('acceptance 1: an unbound placeholder blocks deploy (PLC-001)', () => {
        fn_load(PLC001_BAD);
        const fn_switch = jest.fn();
        const view = fn_render({ p_onSwitchTab: fn_switch });
        fn_toVerify(view, PLC001_BAD);

        // both unbound places render as error rows
        const c_errRows = [...view.querySelectorAll('[data-role="verify-error-row"]')];
        const c_plc001 = c_errRows.filter((r) => r.textContent.includes('PLC-001'));
        expect(c_plc001.length).toBe(2);
        expect(c_plc001[0].textContent + c_plc001[1].textContent)
            .toMatch(/drone_pad.*search_zone|search_zone.*drone_pad/);

        // each carries the "place it" jump to the Map tab
        const c_placeBtns = view.querySelectorAll('[data-role="verify-place-it"]');
        expect(c_placeBtns.length).toBe(2);
        fn_click(c_placeBtns[0]);
        expect(fn_switch).toHaveBeenCalledWith('map');

        // the verify Next is gated, and the verdict itself refuses
        expect(js_opDeploy.fn_gates().verifyOk).not.toBe(true);
        expect(view.querySelector('[data-role="deploy-next"]').disabled).toBe(true);
        const c_res = js_opDeploy.fn_prepare();
        expect(c_res.ok).not.toBe(true);
        const c_plc = c_res.errors.filter((e) => e.message.startsWith('PLC-001'));
        expect(c_plc.length).toBe(2);
        expect(c_plc.map((e) => e.path).sort())
            .toEqual(['places.drone_pad', 'places.search_zone']);
        // nothing was sent to the vehicle
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });

    test('acceptance 2: place-moved + AI-assumption warnings clear after ack', () => {
        fn_load(MOVED_AND_ASSUMED);
        const view = fn_render();
        fn_toVerify(view, MOVED_AND_ASSUMED);

        // one PLC-002 + two ASM-001 ack rows, no PLC-001 error
        const c_ackRows = [...view.querySelectorAll('[data-role="verify-ack-row"]')];
        expect(c_ackRows.filter((r) => r.textContent.includes('PLC-002')).length).toBe(1);
        expect(c_ackRows.filter((r) => r.textContent.includes('ASM-001')).length).toBe(2);
        expect(view.querySelectorAll('[data-role="verify-error-row"]').length).toBe(0);

        // the verdict gates deploy on the un-acked warnings
        const fn_ackErrors = () => {
            let out;
            act(() => { out = js_opVerify.fn_deployVerdict(js_opDeploy.fn_binding()).errors; });
            return out.filter((e) => e.message.includes('needs acknowledgement'));
        };
        const c_before = fn_ackErrors();
        expect(c_before.filter((e) => e.message.startsWith('PLC-002')).length).toBe(1);
        expect(c_before.filter((e) => e.message.startsWith('ASM-001')).length).toBe(2);
        expect(js_opDeploy.fn_gates().verifyOk).not.toBe(true);

        // the PLC-002 row offers the rebind jump; ticking a checkbox acks it
        expect(view.querySelectorAll('[data-role="verify-rebind-place"]').length).toBe(1);
        fn_click(c_ackRows[0].querySelector('input[type="checkbox"]'));
        expect(fn_ackErrors().length).toBe(c_before.length - 1);
        expect(js_opDeploy.fn_gates().verifyOk).not.toBe(true);

        // the "all" box acks the rest in one click
        const c_allBox = view.querySelector(
            '[data-role="verify-ack-all"] input[type="checkbox"]');
        fn_click(c_allBox);
        expect(fn_ackErrors().length).toBe(0);
        expect(js_opVerify.fn_pendingWarnings().length).toBe(0);

        // every ack gate is open: the verdict is clean, Next is armed, and
        // clicking it runs the real PREPARE path (compile + send, mocked
        // facade) and lands the wizard on the Prepare step
        let c_verdict;
        act(() => { c_verdict = js_opVerify.fn_deployVerdict(js_opDeploy.fn_binding()); });
        expect(c_verdict.ok).toBe(true);
        expect(js_opDeploy.fn_gates().verifyOk).toBe(true);
        const c_next = view.querySelector('[data-role="deploy-next"]');
        expect(c_next.disabled).toBe(false);
        fn_click(c_next);
        expect(js_opDeploy.fn_deploy().step).toBe('prepare');
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalled();
    });
});
