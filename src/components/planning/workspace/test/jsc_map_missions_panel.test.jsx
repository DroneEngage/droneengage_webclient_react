/**
 * MP-0398 — the Missions section: one collapsed row per mission, prev/next
 * walk the nav steps, the editor opens under the row.
 */
/* eslint-disable testing-library/no-unnecessary-act, testing-library/no-render-in-setup */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssMapMissionsPanel } from '../jsc_map_missions_panel.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_opMapEditor } from '../../../../js/plan/js_op_map_editor.js';
import { useOpStore } from '../../../../js/hooks/useOpStore.js';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../../js/plan/js_op_map_editor.js', () => {
    const { js_opStore: mockStore } = require('../../../../js/core/mission/workspace/opStore');
    return {
        js_opMapEditor: {
            fn_dispatchOp: (a) => mockStore.fn_dispatch(a),
            fn_showStep: jest.fn(),
        },
    };
});

const OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 't',
    events: { 'line.wp': {} },
    roles: { solo: { count: 1, vehicle: 'copter' }, mast: { count: 1, vehicle: 'static' } },
    missions: {
        solo: {
            m1: { trigger: 'op.start', end: 'rtl', steps: [
                { id: 'to', nav: 'takeoff', alt: 40 },
                { id: 'w1', nav: 'wp', pos: [30, 31, 40] },
                { id: 'e', emit: 'line.wp' },
                { id: 'w2', nav: 'wp', pos: [30.001, 31, 40] },
            ] },
            m2: { trigger: 'manual', end: 'rtl', steps: [
                { id: 'a', nav: 'wp', pos: [30.002, 31, 40] },
            ] },
        },
        mast: {
            listen: { trigger: 'op.start', end: 'hold', steps: [
                { id: 'g', gate: { event: 'line.wp' }, timeout: 60, on_timeout: 'end' },
            ] },
        },
    },
};

function Host() {
    const c_state = useOpStore();
    return <ClssMapMissionsPanel p_state={c_state} />;
}

let m_root = null;
let m_view = null;
const fn_row = (p_key) => m_view.querySelector(`[data-mission="${p_key}"]`);
const fn_in = (p_key, p_role) => fn_row(p_key).querySelector(`[data-role="${p_role}"]`);
const fn_click = (p_el) => act(() => { p_el.click(); });
const fn_label = (p_key) => fn_in(p_key, 'mission-step').textContent.trim();
const fn_sel = () => js_opStore.fn_getSnapshot().selection;
const fn_pick = (p_mission, p_step) => act(() => {
    js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: p_mission, step: p_step } });
});

beforeEach(() => {
    js_opMapEditor.fn_showStep = jest.fn();
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: OP }); });
    m_view = document.createElement('div');
    document.body.appendChild(m_view);
    m_root = createRoot(m_view);
    act(() => { m_root.render(<Host />); });
});
afterEach(() => {
    act(() => { m_root.unmount(); js_opStore.fn_dispatch({ type: 'reset' }); });
    document.body.innerHTML = '';
});

test('one collapsed row per mission, naming role and mission', () => {
    const c_rows = [...m_view.querySelectorAll('[data-role="map-mission"]')];
    expect(c_rows.map((r) => r.dataset.mission)).toEqual(['solo.m1', 'solo.m2', 'mast.listen']);
    expect(fn_in('solo.m1', 'mission-select').textContent).toBe('solo › m1');
    expect(m_view.querySelector('[data-role="map-step-panel"]')).toBeNull();
    expect(fn_label('solo.m1')).toBe('3 steps');
});

test('with nothing selected, next starts at the first step and prev at the last', () => {
    fn_click(fn_in('solo.m1', 'mission-step-next'));
    expect(fn_sel().step).toBe('to');
    act(() => { js_opStore.fn_dispatch({ type: 'select', selection: {} }); });
    fn_click(fn_in('solo.m1', 'mission-step-prev'));
    expect(fn_sel().step).toBe('w2');
});

test('prev and next walk nav steps only, stop at the ends, and add no undo step', () => {
    const c_past = js_opStore.fn_getSnapshot().history.past.length;
    fn_click(fn_in('solo.m1', 'mission-step-next'));
    expect(fn_in('solo.m1', 'mission-step-prev').disabled).toBe(true);
    fn_click(fn_in('solo.m1', 'mission-step-next'));
    expect(fn_label('solo.m1')).toBe('2. w1');
    fn_click(fn_in('solo.m1', 'mission-step-next'));
    expect(fn_label('solo.m1')).toBe('4. w2');
    expect(fn_in('solo.m1', 'mission-step-next').disabled).toBe(true);
    fn_click(fn_in('solo.m1', 'mission-step-prev'));
    expect(fn_sel().step).toBe('w1');
    expect(js_opStore.fn_getSnapshot().history.past.length).toBe(c_past);
});

test('stepping keeps a collapsed row collapsed and brings the step into view', () => {
    fn_click(fn_in('solo.m1', 'mission-step-next'));
    fn_click(fn_in('solo.m1', 'mission-step-next'));
    expect(m_view.querySelector('[data-role="map-step-panel"]')).toBeNull();
    expect(js_opMapEditor.fn_showStep).toHaveBeenLastCalledWith('solo', 'm1', 1);
});

test('a waypoint picked elsewhere opens the editor under its row, and the toggle closes it', () => {
    fn_pick('m2', 'a');
    expect(fn_row('solo.m2').querySelector('[data-role="map-step-panel"]')).not.toBeNull();
    expect(fn_row('solo.m1').querySelector('[data-role="map-step-panel"]')).toBeNull();
    fn_click(fn_in('solo.m2', 'mission-toggle'));
    expect(fn_row('solo.m2').querySelector('[data-role="map-step-panel"]')).toBeNull();
    fn_click(fn_in('solo.m2', 'mission-toggle'));
    expect(fn_row('solo.m2').querySelector('[data-role="map-step-panel"]')).not.toBeNull();
});

test('stepping with the editor open keeps it open on the new step', () => {
    fn_pick('m1', 'w1');
    fn_click(fn_in('solo.m1', 'mission-step-next'));
    const c_lat = fn_row('solo.m1').querySelector('[data-role="map-step-lat"]');
    expect(Number(c_lat.value)).toBe(30.001);
});

test('a mission with no nav steps has a row with no stepping', () => {
    expect(fn_in('mast.listen', 'mission-step-next')).toBeNull();
    expect(fn_in('mast.listen', 'mission-step-prev')).toBeNull();
    expect(fn_label('mast.listen')).toBe('0 steps');
});

test('the mission name selects the mission, so new waypoints land in it', () => {
    fn_click(fn_in('solo.m2', 'mission-select'));
    expect(fn_sel()).toEqual({ role: 'solo', mission: 'm2' });
});
