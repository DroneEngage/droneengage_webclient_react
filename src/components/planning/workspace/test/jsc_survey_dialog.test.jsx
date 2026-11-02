/**
 * MP-0400 — the restored survey dialog: its settings render, the target line
 * names the mission, and Generate writes waypoints through the store.
 */
/* eslint-disable testing-library/no-unnecessary-act, testing-library/no-render-in-setup, testing-library/no-node-access */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import ClssSurveyDialog from '../../survey/jsc_survey_dialog.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_surveyManager } from '../../../../js/plan/js_survey_manager.js';
import { fn_closeDialog } from '../../../../js/app/dialogService.js';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null, m_isMapInit: false, fn_hideItem: () => {}, fn_showItem: () => {} },
}));
jest.mock('../../../../js/plan/js_opVerify.js', () => ({ js_opVerify: { fn_findings: () => [] } }));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({ js_opDeploy: {} }));
jest.mock('../../../../js/fleet/js_fleetRoster.js', () => ({ js_fleetRoster: {} }));
jest.mock('../../../../js/app/dialogService.js', () => ({
    js_dialogs: { fn_showSurveyDialog: jest.fn() },
    fn_closeDialogIfActive: jest.fn(),
    fn_closeDialog: jest.fn(),
}));

const C_RING = [
    { lat: 30, lng: 31 }, { lat: 30, lng: 31.002 },
    { lat: 30.002, lng: 31.002 }, { lat: 30.002, lng: 31 },
];
const OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 't',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: { solo: { m1: { trigger: 'op.start', end: 'rtl', steps: [
        { id: 'takeoff', nav: 'takeoff', alt: 40 }, { id: 'home', nav: 'rtl' },
    ] } } },
};

let m_root = null;
let m_el = null;
let m_layer = null;
const fn_panel = () => document.getElementById('survey_dialog');

beforeEach(() => {
    window.localStorage.clear();
    act(() => {
        js_opStore.fn_dispatch({ type: 'load', op: OP });
        js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'm1' } });
    });
    m_layer = {
        options: { deOpMapEdit: 'survey' },
        m_survey: { params: null, role: null, mission: null, stepIds: [], applied: false },
        getLatLngs: () => [C_RING],
        remove: jest.fn(),
    };
    m_el = document.createElement('div');
    document.body.appendChild(m_el);
    m_root = createRoot(m_el);
    act(() => { m_root.render(<ClssSurveyDialog dialogProps={{ p_layer: m_layer }} />); });
});
afterEach(() => {
    act(() => { m_root.unmount(); js_opStore.fn_dispatch({ type: 'reset' }); });
    document.body.innerHTML = '';
});

test('every setting is there, with counts and the target mission', () => {
    for (const c_id of ['survey_alt', 'survey_frameType', 'survey_spacing', 'survey_angle',
        'survey_startCorner', 'survey_speed', 'survey_inset', 'survey_overshoot', 'survey_mode']) {
        expect(document.getElementById(c_id)).not.toBeNull();
    }
    expect(fn_panel().textContent).toContain('waypoints');
    expect(fn_panel().textContent).toContain('solo › m1');
});

test('Generate writes the waypoints and closes the panel', () => {
    act(() => { document.getElementById('btnSurveyGenerate').click(); });
    const c_steps = js_opStore.fn_getSnapshot().op.missions.solo.m1.steps;
    expect(c_steps.length).toBeGreaterThan(2);
    expect(c_steps[c_steps.length - 1].id).toBe('home');
    expect(fn_closeDialog).toHaveBeenCalled();
    expect(js_surveyManager.fn_getLiveSteps(m_layer).length).toBe(c_steps.length - 2);
});

test('Discard removes a border that never generated', () => {
    const c_discard = [...fn_panel().querySelectorAll('.modal-footer button')]
        .find((b) => b.textContent.includes('Discard'));
    act(() => { c_discard.click(); });
    expect(m_layer.remove).toHaveBeenCalled();
});

test('a static role blocks Generate and names the reason', () => {
    act(() => {
        js_opStore.fn_dispatch({
            type: 'load',
            op: { fileType: 'de_operation', schema: 'de.operation/2', op: 't',
                roles: { mast: { count: 1, vehicle: 'static' } } },
        });
    });
    expect(document.getElementById('btnSurveyGenerate').disabled).toBe(true);
    expect(fn_panel().textContent).toContain('static');
});
