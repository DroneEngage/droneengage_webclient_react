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
import { compileOperation } from '../../../../js/core/mission/compile';
import {
    fn_mapColorComplement, fn_mapMissionColor, fn_mapMissions, fn_opMissionColor,
} from '../../../../js/core/mission/workspace/mapProjection';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../../js/app/js_main.js', () => ({
    ...jest.requireActual('../../../../js/app/js_main.js'),
    // the row's delete auto-confirms — the modal itself is covered elsewhere
    fn_do_modal_confirmation: (t, m, cb) => cb(true),
}));

jest.mock('../../../../js/plan/js_op_map_editor.js', () => {
    const { js_opStore: mockStore } = require('../../../../js/core/mission/workspace/opStore');
    const { js_operation: mockOp } = require('../../../../js/plan/js_operation.js');
    const { CONST_DETACHED_ROLE: DET } = require('../../../../js/core/mission/workspace/mapProjection');
    return {
        js_opMapEditor: {
            fn_dispatchOp: (a) => mockStore.fn_dispatch(a),
            fn_showStep: jest.fn(),
            // the real one routes drafts to the store action and document
            // missions to the classic js_operation.fn_deleteMission path
            fn_deleteMission: (role, id) => (role === DET
                ? mockStore.fn_dispatch({ type: 'deleteMission', role, id })
                : mockOp.fn_deleteMission(role, id)),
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
    expect(fn_in('solo.m1', 'mission-role').value).toBe('solo');
    expect(fn_in('solo.m1', 'mission-name').value).toBe('m1');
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

test('a sensor mission shows a grey no-waypoints icon with no stepping', () => {
    expect(fn_in('mast.listen', 'mission-step-next')).toBeNull();
    expect(fn_in('mast.listen', 'mission-step-prev')).toBeNull();
    const c_icon = fn_in('mast.listen', 'mission-sensor-no-wp');
    expect(c_icon).not.toBeNull();
    expect(c_icon.className).toContain('bi-motherboard');
    expect(c_icon.className).toContain('text-muted');
    expect(c_icon.getAttribute('title')).toBe('sensor mission — no waypoints; edit it in Flow');
    expect(c_icon.getAttribute('aria-label')).toBe('sensor mission — no waypoints; edit it in Flow');
    expect(fn_label('mast.listen')).toBe('');
});

test('clicking the row selects the mission, so new waypoints land in it', () => {
    fn_click(fn_row('solo.m2').querySelector('.ws-mission-row'));
    expect(fn_sel()).toEqual({ role: 'solo', mission: 'm2' });
});

describe('mission colour (MP-0399)', () => {
    const fn_setColor = (p_key, p_color) => act(() => {
        const c_el = fn_in(p_key, 'mission-color');
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(c_el, p_color);
        c_el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const fn_group = (p_mission) => fn_mapMissions(js_opStore.fn_getSnapshot().op)
        .find((g) => g.mission === p_mission);

    test('the complement is exact, and is its own inverse', () => {
        expect(fn_mapColorComplement('#ffff00')).toBe('#0000ff');
        expect(fn_mapColorComplement('#0000ff')).toBe('#ffff00');
        expect(fn_mapColorComplement('#000000')).toBe('#ffffff');
        expect(fn_mapColorComplement('#123456')).toBe('#edcba9');
    });

    test('with no colour chosen, the row and the map use the automatic one', () => {
        const c_auto = fn_mapMissionColor('solo', 'm1');
        expect(fn_in('solo.m1', 'mission-color').value).toBe(c_auto);
        expect(fn_group('m1').color).toBe(c_auto);
    });

    test('picking sets this mission only, on the row and the map', () => {
        fn_setColor('solo.m1', '#ffff00');
        expect(fn_in('solo.m1', 'mission-color').value).toBe('#ffff00');
        expect(fn_group('m1').color).toBe('#ffff00');
        expect(fn_group('m2').color).toBe(fn_mapMissionColor('solo', 'm2'));
    });

    test('the operation still compiles, with the same result as without a colour', () => {
        const c_plain = compileOperation(js_opStore.fn_getSnapshot().op, { role: 'solo', vehicle: 'copter' });
        fn_setColor('solo.m1', '#ffff00');
        const c_res = compileOperation(js_opStore.fn_getSnapshot().op, { role: 'solo', vehicle: 'copter' });
        expect(c_res.ok).toBe(true);
        expect(c_res.package.manifest).toEqual(c_plain.package.manifest);
    });

    test('a bad colour in a loaded file falls back to the automatic one', () => {
        const c_op = { missions: { solo: { m1: { color: 'red' } } } };
        expect(fn_opMissionColor(c_op, 'solo', 'm1')).toBe(fn_mapMissionColor('solo', 'm1'));
    });
});

describe('detached drafts (+ and the role combo)', () => {
    const fn_changeRole = (p_key, p_to) => act(() => {
        const c_el = fn_in(p_key, 'mission-role');
        Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')
            .set.call(c_el, p_to);
        c_el.dispatchEvent(new Event('change', { bubbles: true }));
    });

    test('+ adds an unattached row — it never lands in the document', () => {
        fn_click(m_view.querySelector('[data-role="mission-add-detached"]'));
        expect(js_opStore.fn_getSnapshot().detached.m1).toBeDefined();
        expect(fn_in('_detached.m1', 'mission-role').value).toBe('_detached');
        expect(js_opStore.fn_getSnapshot().op.missions._detached).toBeUndefined();
        expect(fn_label('_detached.m1')).toBe('0 steps');
        expect(fn_in('_detached.m1', 'mission-sensor-no-wp')).toBeNull();
    });

    test('the combo attaches a renamed draft, and detaches a doc mission', () => {
        fn_click(m_view.querySelector('[data-role="mission-add-detached"]'));
        // solo already has an m1 — the collision refuses and the row stays
        fn_changeRole('_detached.m1', 'solo');
        expect(fn_row('_detached.m1')).not.toBeNull();
        expect(js_opStore.fn_getSnapshot().detached.m1).toBeDefined();
        act(() => {
            js_opStore.fn_dispatch({
                type: 'updateMission', role: '_detached', id: 'm1', changes: { name: 'path_a' },
            });
            // a draft needs at least one step before it can attach
            js_opStore.fn_dispatch({
                type: 'addStep', role: '_detached', mission: 'path_a',
                step: { id: 'w1', nav: 'wp', pos: [30, 31, 40] },
            });
        });
        fn_changeRole('_detached.path_a', 'solo');
        expect(js_opStore.fn_getSnapshot().detached.path_a).toBeUndefined();
        expect(js_opStore.fn_getSnapshot().op.missions.solo.path_a).toBeDefined();
        expect(fn_row('solo.path_a')).not.toBeNull();
        fn_changeRole('solo.path_a', '_detached');
        expect(js_opStore.fn_getSnapshot().detached.path_a).toBeDefined();
        expect(js_opStore.fn_getSnapshot().op.missions.solo.path_a).toBeUndefined();
    });
});

describe('mission delete (row trash button)', () => {
    test('an attached mission leaves the role library and its row', () => {
        fn_click(fn_in('solo.m2', 'mission-delete'));
        const c_op = js_opStore.fn_getSnapshot().op;
        expect(c_op.missions.solo.m2).toBeUndefined();
        expect(c_op.missions.solo.m1).toBeDefined();
        expect(fn_row('solo.m2')).toBeNull();
    });

    test('the role goes with its last mission', () => {
        fn_click(fn_in('mast.listen', 'mission-delete'));
        const c_op = js_opStore.fn_getSnapshot().op;
        expect(c_op.missions.mast).toBeUndefined();
        expect(c_op.roles.mast).toBeUndefined();
        expect(fn_row('mast.listen')).toBeNull();
    });

    test('a detached draft drops out of the bucket and its row', () => {
        fn_click(m_view.querySelector('[data-role="mission-add-detached"]'));
        expect(fn_row('_detached.m1')).not.toBeNull();
        fn_click(fn_in('_detached.m1', 'mission-delete'));
        expect(js_opStore.fn_getSnapshot().detached.m1).toBeUndefined();
        expect(fn_row('_detached.m1')).toBeNull();
    });
});


test('DE-0058 — prev and next sit adjacent before the step label', () => {
    fn_pick('m1', 'w1');
    const c_prev = fn_in('solo.m1', 'mission-step-prev');
    const c_next = fn_in('solo.m1', 'mission-step-next');
    const c_label = fn_in('solo.m1', 'mission-step');
    expect(c_prev.nextElementSibling).toBe(c_next);
    expect(c_next.nextElementSibling).toBe(c_label);
});

test('DE-0058 — the step nav kind shows its icon, not the word', () => {
    fn_pick('m1', 'to');
    const c_icon = fn_in('solo.m1', 'mission-step-nav');
    expect(c_icon).not.toBeNull();
    expect(c_icon.tagName).toBe('I');
    expect(c_icon.getAttribute('title')).toBe('takeoff');
    expect(c_icon.className).toContain('bi-arrow-bar-up');
});
