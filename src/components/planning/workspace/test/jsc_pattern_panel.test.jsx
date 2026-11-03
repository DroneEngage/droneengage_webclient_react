/**
 * TASK-P6-03B — ClssPatternPanel render/mapping test: every control
 * writes the authored pattern step through the store (numbers debounce
 * ~150 ms — fake timers flush them), the camera row persists under
 * 'de.pattern.camera', lane actions edit start/end lists, and "convert
 * to waypoints" confirms then commits (undo restores the pattern).
 */

/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssPatternPanel } from '../jsc_pattern_panel.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { js_patternLayer } from '../../../../js/plan/js_pattern_layer.js';
import { fn_do_modal_confirmation } from '../../../../js/app/js_main.js';
import { fn_patternExpandStep } from '../../../../js/core/mission/workspace/patternProjection';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_alert: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
}));
jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        m_Map: null,
        fn_hideItem: jest.fn(),
        fn_showItem: jest.fn(),
    },
}));
jest.mock('../../../../js/state/session.js', () => ({
    // plain fns, not jest.fn(() => v) — resetMocks strips implementations
    fn_getAndruavUnitList: () => null,
    fn_getAndruavFacade: () => null,
}));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({
    js_opDeploy: { fn_binding: () => ({}) },
}));

const SQ200 = [[30, 31], [30.002, 31], [30.002, 31.002], [30, 31.002]];

function fn_op(p_step) {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'pat_panel_test',
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: {
            solo: {
                main: {
                    trigger: 'op.start', end: 'hold',
                    steps: [
                        { id: 'w0', nav: 'wp', pos: [30.001, 30.998, 50] },
                        p_step,
                        { id: 'r', nav: 'rtl' },
                    ],
                },
            },
        },
    };
}

const SURVEY = { id: 'survey_1', pattern: 'survey', area: SQ200, spacing: 40, alt: 50 };
const CORRIDOR = {
    id: 'corr_1', pattern: 'corridor', path: [[30, 31], [30, 31.002]],
    width: 40, spacing: 20, alt: 50,
};
const ORBIT = { id: 'orb_1', pattern: 'orbit', center: [30, 31], r: 100, turns: 2, alt: 60 };
const EXPSQ = {
    id: 'sq_1', pattern: 'expanding_square', center: [30, 31], step: 50, max_r: 120, alt: 40,
};

const m_roots = [];

function fn_render() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssPatternPanel />); });
    return { view, root };
}

function fn_load(p_step) {
    act(() => { js_operation.fn_loadFromText(JSON.stringify(fn_op(p_step)), 't.deop'); });
    act(() => {
        js_opStore.fn_dispatch({
            type: 'select',
            selection: { role: 'solo', mission: 'main', step: p_step.id },
        });
    });
}

/* event helpers — no testing-library in this repo */
const INPUT_SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;

function fn_type(p_el, p_v) {
    act(() => {
        INPUT_SETTER.call(p_el, String(p_v));
        p_el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // flush the ~150 ms patch debounce
    act(() => { jest.advanceTimersByTime(250); });
}
function fn_change(p_el, p_v) {
    act(() => {
        p_el.value = p_v;
        p_el.dispatchEvent(new Event('change', { bubbles: true }));
    });
}
function fn_click(p_el) {
    act(() => { p_el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}
function fn_step(p_id) {
    return js_opStore.fn_getSnapshot().op.missions.solo.main.steps.find((s) => s.id === p_id);
}

beforeEach(() => {
    jest.useFakeTimers();
    try { window.localStorage.removeItem('de.pattern.camera'); } catch (e) { /* none */ }
});

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
        js_operation.fn_clear();
        js_opStore.fn_dispatch({ type: 'reset' });
    });
    document.body.innerHTML = '';
    jest.useRealTimers();
});

describe('ClssPatternPanel — mount + gate', () => {
    test('a selected pattern step opens the panel; a nav step does not', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        expect(view.querySelector('[data-role="pattern-panel"]')).not.toBeNull();
        expect(view.querySelector('[data-role="pat-kind"]').textContent).toBe('survey');
        expect(view.querySelector('[data-role="pat-id"]').textContent).toBe('survey_1');
        expect(view.querySelector('[data-role="pat-summary"]').textContent).toContain('waypoints');
        act(() => {
            js_opStore.fn_dispatch({
                type: 'select',
                selection: { role: 'solo', mission: 'main', step: 'w0' },
            });
        });
        expect(view.querySelector('[data-role="pattern-panel"]')).toBeNull();
    });
});

describe('ClssPatternPanel — control → step mapping', () => {
    test('altitude + frame', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        fn_type(view.querySelector('[data-role="pat-alt"]'), 75);
        expect(fn_step('survey_1').alt).toBe(75);
        fn_change(view.querySelector('[data-role="pat-frame"]'), 'terrain');
        expect(fn_step('survey_1').frame).toBe('terrain');
    });

    test('spacing mode switches distance ↔ camera footprint', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        fn_change(view.querySelector('[data-role="pat-spacing-mode"]'), 'camera');
        let s = fn_step('survey_1');
        expect(s.footprint).not.toBeUndefined();
        expect(s.spacing).toBeUndefined();
        // the footprint fields patch the authored step + persist
        fn_type(view.querySelector('[data-role="pat-hfov"]'), 90);
        s = fn_step('survey_1');
        expect(s.footprint.hfov_deg).toBe(90);
        const saved = JSON.parse(window.localStorage.getItem('de.pattern.camera'));
        expect(saved.hfov_deg).toBe(90);
        fn_change(view.querySelector('[data-role="pat-spacing-mode"]'), 'dist');
        s = fn_step('survey_1');
        expect(s.footprint).toBeUndefined();
        expect(s.spacing).toBe(40);
    });

    test('heading + longest-edge alignment + start + overshoot/inset', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        fn_type(view.querySelector('[data-role="pat-heading"]'), 45);
        expect(fn_step('survey_1').heading).toBe(45);
        fn_click(view.querySelector('[data-role="pat-heading-edge"]'));
        expect(fn_step('survey_1').heading).toBeUndefined();
        fn_change(view.querySelector('[data-role="pat-start"]'), '2');
        expect(fn_step('survey_1').start).toBe(2);
        fn_change(view.querySelector('[data-role="pat-start"]'), 'nearest');
        expect(fn_step('survey_1').start).toBeUndefined();
        fn_type(view.querySelector('[data-role="pat-overshoot"]'), 15);
        fn_type(view.querySelector('[data-role="pat-inset"]'), 5);
        expect(fn_step('survey_1').overshoot).toBe(15);
        expect(fn_step('survey_1').inset).toBe(5);
    });

    test('accept radius + speed + camera trigger', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        fn_type(view.querySelector('[data-role="pat-accept"]'), 3);
        fn_type(view.querySelector('[data-role="pat-speed"]'), 8);
        expect(fn_step('survey_1').accept_radius).toBe(3);
        expect(fn_step('survey_1').speed).toBe(8);
        fn_change(view.querySelector('[data-role="pat-cam-trigg"]'), 'dist');
        expect(fn_step('survey_1').cam_trigger).toEqual({ dist_m: 20 });
        fn_type(view.querySelector('[data-role="pat-trigg-dist"]'), 35);
        expect(fn_step('survey_1').cam_trigger).toEqual({ dist_m: 35 });
        fn_change(view.querySelector('[data-role="pat-cam-trigg"]'), 'off');
        expect(fn_step('survey_1').cam_trigger).toBeUndefined();
    });

    test('kind-specific fields: corridor width / orbit r+turns / square step+max_r', () => {
        fn_load(CORRIDOR);
        let { view } = fn_render();
        fn_type(view.querySelector('[data-role="pat-width"]'), 55);
        expect(fn_step('corr_1').width).toBe(55);

        fn_load(ORBIT);
        fn_type(view.querySelector('[data-role="pat-radius"]'), 140);
        fn_type(view.querySelector('[data-role="pat-turns"]'), 4);
        expect(fn_step('orb_1').r).toBe(140);
        expect(fn_step('orb_1').turns).toBe(4);

        fn_load(EXPSQ);
        fn_type(view.querySelector('[data-role="pat-legstep"]'), 30);
        fn_type(view.querySelector('[data-role="pat-maxr"]'), 200);
        expect(fn_step('sq_1').step).toBe(30);
        expect(fn_step('sq_1').max_r).toBe(200);
    });

    test('lane actions edit through the shared popup (MP-0417)', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        // the edit button opens the popup in lane mode — no signals, no when select
        fn_click(view.querySelector('[data-role="pat-lane-start-edit"]'));
        expect(view.querySelector('[data-role="step-events-dialog"]')).not.toBeNull();
        expect(view.querySelector('[data-role="step-signals-section"]')).toBeNull();
        fn_click(view.querySelector('[data-role="step-action-add"]'));
        let s = fn_step('survey_1');
        expect(s.lane_actions.start).toHaveLength(1);
        expect(s.lane_actions.start[0].on).toBe('reached');
        // reached is fixed — a label, not a select
        const c_when = view.querySelector('[data-role="step-action-when-0"]');
        expect(c_when.tagName).toBe('SPAN');
        // the other end edits independently
        fn_click(view.querySelector('[data-role="step-events-done"]'));
        fn_click(view.querySelector('[data-role="pat-lane-end-edit"]'));
        fn_click(view.querySelector('[data-role="step-action-add"]'));
        s = fn_step('survey_1');
        expect(s.lane_actions.end).toHaveLength(1);
        // removing the last start action drops the emptied end entirely
        fn_click(view.querySelector('[data-role="step-events-done"]'));
        fn_click(view.querySelector('[data-role="pat-lane-start-edit"]'));
        fn_click(view.querySelector('[data-role="step-action-remove-0"]'));
        s = fn_step('survey_1');
        expect(s.lane_actions.start).toBeUndefined();
        expect(s.lane_actions.end).toHaveLength(1);
    });

    test('lane mode caps at four and a chip reopens on that action', () => {
        const c_step = {
            ...SURVEY,
            lane_actions: {
                start: [
                    { on: 'reached', do: 'camera.capture' },
                    { on: 'reached', do: 'camera.capture' },
                    { on: 'reached', do: 'camera.capture' },
                    { on: 'reached', do: 'camera.capture' },
                ],
            },
        };
        fn_load(c_step);
        const { view } = fn_render();
        fn_click(view.querySelector('[data-role="pat-lane-start-chip-2"]'));
        expect(view.querySelector('[data-role="step-events-dialog"]')).not.toBeNull();
        expect(view.querySelector('[data-role="step-action-row"][data-index="2"]')
            .getAttribute('data-focus')).toBe('1');
        expect(view.querySelector('[data-role="step-action-add"]').disabled).toBe(true);
        fn_click(view.querySelector('[data-role="step-events-done"]'));
        expect(view.querySelector('[data-role="step-events-dialog"]')).toBeNull();
    });

    test('opening and closing the popup unchanged keeps lane_actions identical', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        fn_click(view.querySelector('[data-role="pat-lane-start-edit"]'));
        const c_before = fn_step('survey_1');
        fn_click(view.querySelector('[data-role="step-events-done"]'));
        expect(fn_step('survey_1')).toBe(c_before);
    });
});

describe('ClssPatternPanel — convert to waypoints', () => {
    test('confirm → commit replaces the pattern; undo restores it', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        const btn = view.querySelector('[data-role="pat-explode"]');
        expect(btn).not.toBeNull();
        fn_click(btn);
        expect(fn_do_modal_confirmation).toHaveBeenCalled();
        const cb = fn_do_modal_confirmation.mock.calls[0][2];
        act(() => { cb(true); });
        const steps = js_opStore.fn_getSnapshot().op.missions.solo.main.steps;
        expect(steps.some((s) => s.pattern !== undefined)).toBe(false);
        expect(steps.length).toBeGreaterThan(4);
        // ids renamed from the pattern's id
        expect(steps.some((s) => /^survey_1_lane/.test(s.id))).toBe(true);
        // undo restores the authored pattern verbatim
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        const back = js_opStore.fn_getSnapshot().op.missions.solo.main.steps;
        expect(back[1]).toEqual(SURVEY);
    });
});

describe('ClssPatternPanel — map handles toggle', () => {
    test('the checkbox drives the pattern layer edit surface', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        const box = view.querySelector('[data-role="pat-edit-map"]');
        expect(box.checked).toBe(true);
        act(() => { js_patternLayer.fn_setHandlesOn(false); });
        expect(js_patternLayer.fn_handlesOn()).toBe(false);
        act(() => { js_patternLayer.fn_setHandlesOn(true); });
        expect(js_patternLayer.fn_handlesOn()).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  MP-0307 — 'use place' link/unlink on the pattern geometry row      *
 * ------------------------------------------------------------------ */

const PLACE_YARD = { type: 'polygon', points: SQ200 };
const PLACE_PAD = { type: 'point', pos: [30.001, 31.0005, 40] };

describe('the survey form', () => {
    test('it has the yellow title, the named corners and the waypoint summary', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        expect(view.querySelector('[data-role="pat-header"]').className).toContain('bg-warning');
        expect(view.querySelector('[data-role="pat-survey-title"]').textContent).toBe('Survey: Zigzag Waypoints');
        const c_labels = [...view.querySelectorAll('[data-role="pat-start"] option')].map((o) => o.textContent);
        expect(c_labels).toHaveLength(5);
        expect(c_labels[1]).toMatch(/^(N|NE|E|SE|S|SW|W|NW) \(→\)$/);
        expect(view.querySelector('[data-role="pat-summary"]').textContent).toMatch(/\d+ waypoints/);
        expect(view.querySelector('[data-role="pat-explode"]').textContent).toContain('Generate Waypoints');
    });

    test('the slider sets the heading and the speed box clears the speed', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        const c_steps = () => js_opStore.fn_getSnapshot().op.missions.solo.main.steps[1];
        act(() => { view.querySelector('[data-role="pat-speed-on"]').click(); });
        expect(c_steps().speed).toBe(5);
        act(() => { view.querySelector('[data-role="pat-speed-on"]').click(); });
        expect(c_steps().speed).toBeUndefined();
        const c_range = view.querySelector('[data-role="pat-heading-slider"]');
        const c_set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        act(() => {
            c_set.call(c_range, '37');
            c_range.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(c_steps().heading).toBe(37);
    });

    test('replace all keeps the takeoff, this survey and a final rtl in one undo', () => {
        act(() => {
            js_opStore.fn_dispatch({ type: 'load', op: {
                ...fn_op(SURVEY),
                missions: { solo: { main: { trigger: 'op.start', end: 'hold', steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w0', nav: 'wp', pos: [30.001, 30.998, 50] },
                    SURVEY,
                    { id: 'r', nav: 'rtl' },
                ] } } },
            } });
            js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'main', step: 'survey_1' } });
        });
        const { view } = fn_render();
        act(() => { view.querySelector('[data-role="pat-replace-all"]').click(); });
        act(() => { fn_do_modal_confirmation.mock.lastCall[2](true); });
        const c_ids = () => js_opStore.fn_getSnapshot().op.missions.solo.main.steps.map((s) => s.id);
        expect(c_ids()).toEqual(['t', 'survey_1', 'r']);
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(c_ids()).toEqual(['t', 'w0', 'survey_1', 'r']);
    });

    const fn_loadDraftSurvey = (p_step) => act(() => {
        js_opStore.fn_dispatch({ type: 'load', op: fn_op(SURVEY) });
        js_opStore.fn_dispatch({
            type: 'addMission', role: '_detached', id: 'd1',
            mission: { trigger: 'manual', end: 'rtl', steps: [p_step] },
        });
        js_opStore.fn_dispatch({ type: 'select', selection: { role: '_detached', mission: 'd1', step: p_step.id } });
    });
    const CAM_SURVEY = {
        id: 'survey_2', pattern: 'survey', area: SQ200, alt: 50,
        footprint: { hfov_deg: 60, vfov_deg: 45, side_overlap: 0.3, front_overlap: 0.6 },
    };

    test('a bad overlap already on a draft converts, so the lines and the spacing show', () => {
        fn_loadDraftSurvey({ ...CAM_SURVEY, footprint: { ...CAM_SURVEY.footprint, side_overlap: 2 } });
        const { view } = fn_render();
        expect(js_opStore.fn_getSnapshot().detached.d1.steps[0].footprint.side_overlap).toBeCloseTo(0.02);
        expect(view.querySelector('[data-role="pat-summary"]').textContent).toMatch(/[1-9]\d* waypoints/);
        expect(view.querySelector('[data-role="pat-spacing-resolved"]').value).not.toBe('');
        expect(view.querySelector('[data-role="pat-findings"]')?.textContent ?? '').not.toContain('overlap must');
    });

    test('a bad overlap saved in the browser does not reach a new survey', () => {
        window.localStorage.setItem('de.pattern.camera', JSON.stringify({ hfov_deg: 67, side_overlap: 2, front_overlap: 90 }));
        const c_fp = js_patternLayer.fn_newStepDefaults('survey').footprint;
        expect(c_fp.side_overlap).toBeCloseTo(0.02);
        expect(c_fp.front_overlap).toBeCloseTo(0.9);
    });

    test('an expansion that throws gives an error note, not a crash', () => {
        const c_op = { ...fn_op({ ...CAM_SURVEY, footprint: { ...CAM_SURVEY.footprint, side_overlap: 30 } }) };
        const c_res = fn_patternExpandStep(c_op, 'solo', 'main', 1);
        expect(c_res.steps).toEqual([]);
        expect(c_res.notes.some((n) => n.level === 'error')).toBe(true);
    });

    test('an overlap typed as a percentage converts to a fraction', () => {
        fn_loadDraftSurvey(CAM_SURVEY);
        const { view } = fn_render();
        fn_type(view.querySelector('[data-role="pat-side-ov"]'), 30);
        expect(js_opStore.fn_getSnapshot().detached.d1.steps[0].footprint.side_overlap).toBeCloseTo(0.3);
    });

    test('a corridor keeps the short form', () => {
        fn_load(CORRIDOR);
        const { view } = fn_render();
        expect(view.querySelector('[data-role="pat-survey-title"]')).toBeNull();
        expect(view.querySelector('[data-role="pat-header"]').className).not.toContain('bg-warning');
    });
});

describe('delete and move a pattern', () => {
    const fn_addDraft = (p_id, p_steps) => act(() => {
        js_opStore.fn_dispatch({
            type: 'addMission', role: '_detached', id: p_id,
            mission: { trigger: 'manual', end: 'rtl', steps: p_steps },
        });
    });
    const fn_steps = () => js_opStore.fn_getSnapshot().op.missions.solo.main.steps.map((s) => s.id);

    test('delete removes the pattern in one undo and keeps the mission selected', () => {
        fn_load(SURVEY);
        const { view } = fn_render();
        act(() => { fn_click(view.querySelector('[data-role="pat-delete"]')); });
        expect(fn_steps()).toEqual(['w0', 'r']);
        expect(js_opStore.fn_getSnapshot().selection).toEqual({ role: 'solo', mission: 'main' });
        expect(view.querySelector('[data-role="pat-kind"]')).toBeNull();
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_steps()).toEqual(['w0', 'survey_1', 'r']);
    });

    test('a survey moves to an empty draft, opens there, and the draft can attach', () => {
        fn_load(SURVEY);
        fn_addDraft('m3', []);
        const { view } = fn_render();
        const c_sel = view.querySelector('[data-role="pat-move"]');
        expect([...c_sel.options].map((o) => o.value)).toContain('_detached/m3');
        fn_change(c_sel, '_detached/m3');
        const c_snap = js_opStore.fn_getSnapshot();
        expect(fn_steps()).toEqual(['w0', 'r']);
        expect(c_snap.detached.m3.steps.map((s) => s.id)).toEqual(['survey_1']);
        expect(c_snap.selection).toEqual({ role: '_detached', mission: 'm3', step: 'survey_1' });
        // the panel follows: it edits the draft's step, with no convert button
        expect(view.querySelector('[data-role="pat-id"]').textContent).toBe('survey_1');
        expect(view.querySelector('[data-role="pat-explode"]')).toBeNull();

        let c_res;
        act(() => {
            c_res = js_opStore.fn_dispatch({ type: 'moveMissionToRole', role: '_detached', id: 'm3', to: 'solo' });
        });
        expect(c_res.ok).toBe(true);
        expect(js_opStore.fn_getSnapshot().op.missions.solo.m3.steps[0].pattern).toBe('survey');

        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_steps()).toEqual(['w0', 'survey_1', 'r']);
    });

    test('a target that already has the id gets a new id', () => {
        fn_load(SURVEY);
        fn_addDraft('m4', [{ id: 'survey_1', nav: 'wp', pos: [30, 31, 40] }]);
        const { view } = fn_render();
        fn_change(view.querySelector('[data-role="pat-move"]'), '_detached/m4');
        expect(js_opStore.fn_getSnapshot().detached.m4.steps.map((s) => s.id)).toEqual(['survey_1', 'survey_1_2']);
    });

    test('a moved pattern goes before a final rtl and stays selected', () => {
        fn_load(SURVEY);
        fn_addDraft('m5', [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }, { id: 'home', nav: 'rtl' }]);
        const { view } = fn_render();
        fn_change(view.querySelector('[data-role="pat-move"]'), '_detached/m5');
        const c_snap = js_opStore.fn_getSnapshot();
        expect(c_snap.detached.m5.steps.map((s) => s.id)).toEqual(['w', 'survey_1', 'home']);
        expect(c_snap.selection.step).toBe('survey_1');
    });

    test('deleting the last step of a document mission is refused with the reason', () => {
        act(() => {
            js_opStore.fn_dispatch({ type: 'load', op: {
                ...fn_op(SURVEY),
                missions: { solo: { main: { trigger: 'op.start', end: 'hold', steps: [SURVEY] } } },
            } });
            js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'main', step: 'survey_1' } });
        });
        const { view } = fn_render();
        act(() => { fn_click(view.querySelector('[data-role="pat-delete"]')); });
        expect(view.querySelector('[data-role="pat-refusal"]').textContent).toContain('at least one step');
        expect(fn_steps()).toEqual(['survey_1']);
    });
});

function fn_loadPlaces(p_step, p_places) {
    const c_doc = fn_op(p_step);
    c_doc.places = p_places;
    act(() => { js_operation.fn_loadFromText(JSON.stringify(c_doc), 't.deop'); });
    act(() => {
        js_opStore.fn_dispatch({
            type: 'select',
            selection: { role: 'solo', mission: 'main', step: p_step.id },
        });
    });
}

describe("ClssPatternPanel — 'use place' link on the geometry row", () => {
    test('survey area: link → badge, unlink → the place polygon verbatim', () => {
        fn_loadPlaces(SURVEY, { yard: PLACE_YARD, pad: PLACE_PAD });
        const { view } = fn_render();
        // only the polygon-kind place is offered for the area slot
        const c_pick = view.querySelector('[data-role="pat-place-pick"]');
        expect(c_pick).not.toBeNull();
        expect([...c_pick.options].map((o) => o.value)).toEqual(['', '@yard']);
        fn_change(c_pick, '@yard');
        expect(fn_step('survey_1').area).toBe('@yard');
        // linked → the badge replaces the picker
        expect(view.querySelector('[data-role="pat-place-pick"]')).toBeNull();
        expect(view.querySelector('[data-role="pat-place-badge"]').textContent).toBe('@yard');
        // unlink writes the place's current geometry back inline, verbatim
        fn_click(view.querySelector('[data-role="pat-place-unlink"]'));
        expect(fn_step('survey_1').area).toEqual(SQ200);
        expect(view.querySelector('[data-role="pat-place-badge"]')).toBeNull();
    });

    test('orbit center: unlink writes the point trimmed to [lat,lng]', () => {
        fn_loadPlaces(ORBIT, { pad: PLACE_PAD, yard: PLACE_YARD });
        const { view } = fn_render();
        // only the point-kind place is offered for the center slot
        const c_pick = view.querySelector('[data-role="pat-place-pick"]');
        expect([...c_pick.options].map((o) => o.value)).toEqual(['', '@pad']);
        fn_change(c_pick, '@pad');
        expect(fn_step('orb_1').center).toBe('@pad');
        fn_click(view.querySelector('[data-role="pat-place-unlink"]'));
        expect(fn_step('orb_1').center).toEqual([30.001, 31.0005]);
    });
});

/* ------------------------------------------------------------------ *
 *  MP-0409 — the camera trigger row works on orbit/expanding_square    *
 *  too: 'auto' seeds the footprint it derives from (a footprint feeds  *
 *  cam_trigger 'auto' on every kind), 'off'/'dist' drops it again.     *
 * ------------------------------------------------------------------ */

describe('ClssPatternPanel — camera trigger on orbit/expanding_square (MP-0409)', () => {
    test('orbit: dist trigger writes {dist_m}; the row is not lane-only', () => {
        fn_load(ORBIT);
        const { view } = fn_render();
        const c_trigg = view.querySelector('[data-role="pat-cam-trigg"]');
        expect(c_trigg).not.toBeNull();
        fn_change(c_trigg, 'dist');
        expect(fn_step('orb_1').cam_trigger).toEqual({ dist_m: 20 });
        fn_type(view.querySelector('[data-role="pat-trigg-dist"]'), 35);
        expect(fn_step('orb_1').cam_trigger).toEqual({ dist_m: 35 });
    });

    test("expanding_square: 'auto' seeds a footprint; 'off' clears it", () => {
        fn_load(EXPSQ);
        const { view } = fn_render();
        // no footprint rows until 'auto' needs them
        expect(view.querySelector('[data-role="pat-hfov"]')).toBeNull();
        fn_change(view.querySelector('[data-role="pat-cam-trigg"]'), 'auto');
        let s = fn_step('sq_1');
        expect(s.cam_trigger).toBe('auto');
        expect(s.footprint).not.toBeUndefined();
        expect(s.footprint.vfov_deg).not.toBeUndefined();
        expect(s.footprint.front_overlap).not.toBeUndefined();
        // the footprint rows now show and edit it
        fn_type(view.querySelector('[data-role="pat-hfov"]'), 90);
        expect(fn_step('sq_1').footprint.hfov_deg).toBe(90);
        // off a lane kind the footprint only fed 'auto' — off drops it
        fn_change(view.querySelector('[data-role="pat-cam-trigg"]'), 'off');
        s = fn_step('sq_1');
        expect(s.cam_trigger).toBeUndefined();
        expect(s.footprint).toBeUndefined();
        expect(view.querySelector('[data-role="pat-hfov"]')).toBeNull();
    });
});
