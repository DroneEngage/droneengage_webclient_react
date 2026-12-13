/**
 * MP-0504 — the Deploy tab's Quick fly row: one confirmation names the
 * unit/role/start mission/warnings/arm sentence; a verifier error
 * disables the button; Cancel sends nothing.
 */
/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssDeployWizard } from '../jsc_deploy_wizard.jsx';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';
import { fn_do_modal_confirmation } from '../../../../js/app/js_main.js';

jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(() => null),
    fn_getAndruavWS: jest.fn(() => ({ partyID: 'gcs_test' })),
    fn_getAndruavFacade: jest.fn(() => null),
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
    },
}));
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_alert: jest.fn(),
    fn_do_modal_prompt: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
    fn_on_ready: jest.fn(),
    getVehicleIcon: () => '',
    fn_gotoUnit: jest.fn(),
}));
jest.mock('../../../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: { fn_do_canControl: jest.fn(() => true), m_username: 'tester' },
}));
jest.mock('../../../../js/plan/js_launchEnvelopeView.js', () => ({}));

const VEHICLE = { party: 'u1', name: 'unit-u1' };
const PLAN = { eligible: true, reasons: [], binding: { solo: ['u1'] }, role: 'solo', startMission: 'main' };
const PREVIEW_OK = {
    plan: PLAN,
    vehicle: VEHICLE,
    launch: null,
    errors: [],
    warnings: [],
    needsArm: true,
};

const m_roots = [];

function fn_renderQuick(p_vehicles) {
    const c_instance = { state: { m_quickParty: '' } };
    const c_view = document.createElement('div');
    document.body.appendChild(c_view);
    const c_root = createRoot(c_view);
    m_roots.push(c_root);
    act(() => {
        c_root.render(ClssDeployWizard.prototype.fn_renderQuickFly.call(c_instance, p_vehicles));
    });
    return c_view;
}

beforeEach(() => {
    jest.spyOn(js_opDeploy, 'fn_quickFlyState').mockReturnValue(null);
    jest.spyOn(js_opDeploy, 'fn_quickFlyPlan').mockReturnValue(PLAN);
    jest.spyOn(js_opDeploy, 'fn_quickFlyPreview').mockReturnValue(PREVIEW_OK);
    jest.spyOn(js_opDeploy, 'fn_quickFly').mockReturnValue({ ok: true, errors: [] });
    fn_do_modal_confirmation.mockReset();
    AndruavClientFacade.API_sendOpControl.mockClear();
    AndruavClientFacade.API_saveMission.mockClear();
});

afterEach(() => {
    while (m_roots.length > 0) act(() => { m_roots.pop().unmount(); });
    document.body.innerHTML = '';
    jest.restoreAllMocks();
});

describe('MP-0504 — Quick fly confirmation', () => {
    test('a verifier error disables the button and sends no PREPARE', () => {
        js_opDeploy.fn_quickFlyPreview.mockReturnValue({
            ...PREVIEW_OK,
            errors: [{ path: 'missions.solo.main', message: 'VER-001: boom' }],
        });
        const c_view = fn_renderQuick([VEHICLE]);
        const c_btn = c_view.querySelector('[data-role="quick-fly-btn"]');
        expect(c_btn.disabled).toBe(true);
        expect(c_view.textContent).toContain('VER-001: boom');

        const c_stub = { state: {}, setState: jest.fn() };
        ClssDeployWizard.prototype.fn_onQuickFly.call(c_stub, 'u1');
        expect(js_opDeploy.fn_quickFly).not.toHaveBeenCalled();
        expect(c_stub.setState).toHaveBeenCalledWith(expect.objectContaining({
            m_stepErrors: expect.any(Array),
        }));
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });

    test('the confirmation lists unit/role/mission/warning/arm; Cancel sends nothing', () => {
        const c_warning = { sev: 'warning', rule: 'W-1', path: 'missions.solo.main', msg: 'careful' };
        js_opDeploy.fn_quickFlyPreview.mockReturnValue({
            ...PREVIEW_OK,
            warnings: [c_warning],
        });
        const c_stub = { state: {}, setState: jest.fn() };

        ClssDeployWizard.prototype.fn_onQuickFly.call(c_stub, 'u1');
        expect(fn_do_modal_confirmation).toHaveBeenCalledTimes(1);
        const c_body = fn_do_modal_confirmation.mock.calls[0][1];
        expect(c_body).toContain('unit-u1');
        expect(c_body).toContain('solo');
        expect(c_body).toContain('main');
        expect(c_body).toContain('W-1');
        expect(c_body).toContain('no launch grant reported');
        expect(c_body).toContain('arms the motors');

        fn_do_modal_confirmation.mock.calls[0][2](false);
        expect(js_opDeploy.fn_quickFly).not.toHaveBeenCalled();
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();

        ClssDeployWizard.prototype.fn_onQuickFly.call(c_stub, 'u1');
        expect(fn_do_modal_confirmation).toHaveBeenCalledTimes(2);
        fn_do_modal_confirmation.mock.calls[1][2](true);
        expect(js_opDeploy.fn_quickFly).toHaveBeenCalledWith('u1', [c_warning]);
    });
});
