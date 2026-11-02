/**
 * MP-0400 — the survey manager writes zigzag waypoints into the operation
 * through the store: one undoable edit, same target rule as the marker tool.
 */
import { js_surveyManager } from '../js_survey_manager.js';
import { js_opStore } from '../../core/mission/workspace/opStore';
import { compileOperation } from '../../core/mission/compile';
import { js_dialogs } from '../../app/dialogService.js';
import '../../i18n.js';

jest.mock('../../maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null, m_isMapInit: false, fn_hideItem: jest.fn(), fn_showItem: jest.fn() },
}));
jest.mock('../js_opVerify.js', () => ({ js_opVerify: { fn_findings: () => [] } }));
jest.mock('../js_opDeploy.js', () => ({ js_opDeploy: {} }));
jest.mock('../../fleet/js_fleetRoster.js', () => ({ js_fleetRoster: {} }));
jest.mock('../../state/session.js', () => ({ fn_getAndruavUnitList: () => null }));
jest.mock('../../app/dialogService.js', () => ({
    js_dialogs: { fn_showSurveyDialog: jest.fn() },
    fn_closeDialogIfActive: jest.fn(),
}));

const C_RING = [
    { lat: 30, lng: 31 }, { lat: 30, lng: 31.002 },
    { lat: 30.002, lng: 31.002 }, { lat: 30.002, lng: 31 },
];
const C_PARAMS = {
    alt: 25, frameType: 3, spacing: 50, angle: 0, startCorner: 0,
    inset: 0, overshoot: 0, speedRequired: false, speed: 5,
};
const fn_border = () => {
    const c_on = {};
    return {
        options: { deOpMapEdit: 'survey' },
        getLatLngs: () => [C_RING],
        on: (p_ev, p_fn) => { c_on[p_ev] = p_fn; },
        fire: (p_ev) => c_on[p_ev]?.(),
        remove() { c_on.remove?.(); },
    };
};
const fn_op = (p_steps, p_vehicle = 'copter') => ({
    fileType: 'de_operation', schema: 'de.operation/2', op: 't',
    roles: { solo: { count: 1, vehicle: p_vehicle } },
    missions: p_steps === null ? undefined : { solo: { m1: { trigger: 'op.start', end: 'rtl', steps: p_steps } } },
});
const C_TO = { id: 'takeoff', nav: 'takeoff', alt: 40 };
const C_HOME = { id: 'home', nav: 'rtl' };
const C_OLD = { id: 'wp', nav: 'wp', pos: [29, 30, 40] };
const fn_load = (p_op) => {
    expect(js_opStore.fn_dispatch({ type: 'load', op: p_op }).ok).toBe(true);
    js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'm1' } });
};
const fn_steps = (p_mission = 'm1') => js_opStore.fn_getSnapshot().op.missions.solo[p_mission].steps;
const fn_ids = () => fn_steps().map((s) => s.id);

afterEach(() => {
    js_opStore.fn_dispatch({ type: 'reset' });
    window.localStorage.clear();
});

describe('js_surveyManager.fn_apply', () => {
    test('append lands before a trailing return step, with altitude and default frame', () => {
        fn_load(fn_op([C_TO, C_OLD, C_HOME]));
        const c_res = js_surveyManager.fn_apply(fn_border(), C_PARAMS, 'append');
        expect(c_res.error).toBe(null);
        expect(c_res.count).toBeGreaterThan(2);
        const c_steps = fn_steps();
        expect(c_steps[0].id).toBe('takeoff');
        expect(c_steps[1].id).toBe('wp');
        expect(c_steps[c_steps.length - 1].id).toBe('home');
        const c_first = c_steps[2];
        expect(c_first.nav).toBe('wp');
        expect(c_first.pos[2]).toBe(25);
        expect(c_first.frame).toBeUndefined();
        expect(c_first.speed).toBeUndefined();
    });

    test('frame and speed settings reach the steps', () => {
        fn_load(fn_op([C_TO]));
        js_surveyManager.fn_apply(fn_border(),
            { ...C_PARAMS, frameType: 10, speedRequired: true, speed: 7 }, 'append');
        expect(fn_steps()[1].frame).toBe('terrain');
        expect(fn_steps()[1].speed).toBe(7);
    });

    test('generating is one undo, and the mission still compiles', () => {
        fn_load(fn_op([C_TO, C_HOME]));
        js_surveyManager.fn_apply(fn_border(), C_PARAMS, 'append');
        const c_res = compileOperation(js_opStore.fn_getSnapshot().op, { role: 'solo', vehicle: 'copter' });
        expect(c_res.ok).toBe(true);
        js_opStore.fn_dispatch({ type: 'undo' });
        expect(fn_ids()).toEqual(['takeoff', 'home']);
    });

    test('replace_all keeps only takeoff and the trailing return', () => {
        fn_load(fn_op([C_TO, C_OLD, C_HOME]));
        js_surveyManager.fn_apply(fn_border(), C_PARAMS, 'replace_all');
        const c_steps = fn_steps();
        expect(c_steps[0].id).toBe('takeoff');
        expect(c_steps[c_steps.length - 1].id).toBe('home');
        expect(c_steps.some((s) => s.pos?.[0] === 29)).toBe(false);
    });

    test("regenerate replaces this border's steps in place and leaves the rest", () => {
        fn_load(fn_op([C_TO, C_OLD, C_HOME]));
        const c_border = fn_border();
        const c_count = js_surveyManager.fn_apply(c_border, C_PARAMS, 'append').count;
        const c_len = fn_steps().length;
        // a later waypoint added after the survey stays where it is
        js_opStore.fn_dispatch({
            type: 'addStep', role: 'solo', mission: 'm1',
            step: { id: 'after', nav: 'wp', pos: [29.5, 30, 40] }, index: 2 + c_count,
        });
        const c_res = js_surveyManager.fn_apply(c_border, { ...C_PARAMS, spacing: 100 }, 'regenerate');
        expect(c_res.count).toBeLessThan(c_count);
        const c_ids = fn_ids();
        expect(c_ids.slice(0, 2)).toEqual(['takeoff', 'wp']);
        expect(c_ids).toContain('after');
        expect(c_ids[c_ids.length - 1]).toBe('home');
        expect(fn_steps().length).toBe(c_len + 1 - c_count + c_res.count);
    });

    test('regenerate skips steps removed since, and appends when none are left', () => {
        fn_load(fn_op([C_TO, C_HOME]));
        const c_border = fn_border();
        js_surveyManager.fn_apply(c_border, C_PARAMS, 'append');
        js_opStore.fn_dispatch({ type: 'undo' });
        expect(js_surveyManager.fn_getLiveSteps(c_border)).toEqual([]);
        expect(js_surveyManager.fn_apply(c_border, C_PARAMS, 'regenerate').error).toBe(null);
        expect(fn_ids()[fn_ids().length - 1]).toBe('home');
    });

    test('with no operation it creates the operation, role and mission', () => {
        js_opStore.fn_dispatch({ type: 'reset' });
        expect(js_opStore.fn_getSnapshot().op).toBe(null);
        expect(js_surveyManager.fn_apply(fn_border(), C_PARAMS, 'append').error).toBe(null);
        const c_m = js_opStore.fn_getSnapshot().op.missions.solo.m1;
        expect(c_m.trigger).toBe('op.start');
        expect(c_m.steps[0].nav).toBe('takeoff');
        expect(c_m.steps[0].alt).toBe(25);
        expect(js_opStore.fn_getSnapshot().selection).toMatchObject({ role: 'solo', mission: 'm1' });
    });

    test('a static role refuses with the reason and changes nothing', () => {
        fn_load(fn_op(null, 'static'));
        const c_before = js_opStore.fn_getSnapshot().op;
        const c_res = js_surveyManager.fn_apply(fn_border(), C_PARAMS, 'append');
        expect(c_res.count).toBe(0);
        expect(c_res.error).toContain('static');
        expect(js_opStore.fn_getSnapshot().op).toBe(c_before);
    });

    test('a border too small for the settings reports the generator error', () => {
        fn_load(fn_op([C_TO]));
        const c_border = { ...fn_border(), getLatLngs: () => [[C_RING[0], C_RING[1]]] };
        expect(js_surveyManager.fn_apply(c_border, C_PARAMS, 'append').error).toContain('3 points');
    });
});

describe('js_surveyManager border', () => {
    test('a drawn border opens the dialog, and a click reopens it', () => {
        const c_layer = fn_border();
        js_dialogs.fn_showSurveyDialog = jest.fn();
        js_surveyManager.fn_onBorderDrawn(c_layer);
        expect(js_dialogs.fn_showSurveyDialog).toHaveBeenCalledWith({ p_layer: c_layer });
        c_layer.fire('click');
        expect(js_dialogs.fn_showSurveyDialog).toHaveBeenCalledTimes(2);
        c_layer.remove();
    });

    test('the border stays out of the operation', () => {
        fn_load(fn_op([C_TO]));
        const c_before = js_opStore.fn_getSnapshot().op;
        js_surveyManager.fn_onBorderDrawn(fn_border());
        expect(js_opStore.fn_getSnapshot().op).toBe(c_before);
        js_surveyManager.fn_removeBorders();
    });

    test('settings are remembered for the next border', () => {
        fn_load(fn_op([C_TO]));
        js_surveyManager.fn_apply(fn_border(), { ...C_PARAMS, spacing: 77 }, 'append');
        expect(js_surveyManager.fn_getSavedParams(fn_border()).spacing).toBe(77);
    });
});
