/**
 * MP-0537 — the Map toolbar's step tools: Takeoff, Hover at, Land,
 * Loiter and RTL. Hover at carries the event its gate waits for; the
 * input accepts typed case by converting it.
 */
/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssOpMapPanel } from '../jsc_op_map_panel.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_leafletmap } from '../../../../js/maps/js_leafletmap.js';
import { js_opMapEditor } from '../../../../js/plan/js_op_map_editor.js';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../../js/app/js_main.js', () => ({
    getVehicleIcon: () => '', fn_gotoUnit: jest.fn(),
    fn_do_modal_alert: jest.fn(), fn_do_modal_prompt: jest.fn(),
    fn_do_modal_confirmation: jest.fn(), fn_on_ready: jest.fn(),
}));
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: () => null, fn_getAndruavFacade: () => null,
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: { API_requestWayPoints: jest.fn() },
}));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({ js_opDeploy: {} }));
jest.mock('../../../../js/plan/js_opVerify.js', () => ({ js_opVerify: { fn_findings: () => [] } }));
jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        m_Map: null, m_isMapInit: false, fn_hideItem: () => {}, fn_showItem: () => {},
        fn_enableDrawMarker: () => {},
    },
}));
jest.mock('../../../../js/plan/js_pattern_layer.js', () => ({
    js_patternLayer: { fn_setActive: () => {}, fn_refresh: () => {}, fn_startDraw: () => {} },
}));
jest.mock('../../../../js/fleet/js_fleetRoster.js', () => ({ js_fleetRoster: {} }));

const INPUT_SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
function fn_type(p_el, p_v) {
    INPUT_SETTER.call(p_el, p_v);
    p_el.dispatchEvent(new Event('input', { bubbles: true }));
}

const C_OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 'step_tools',
    events: { 'stage.go': {} },
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            m1: {
                trigger: 'op.start', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }],
            },
        },
    },
};

describe('Map panel — step tools (MP-0537)', () => {
    let m_root, m_el, m_spy;
    const fn_q = (p_sel) => m_el.querySelector(p_sel);
    const fn_open = () => {
        act(() => { fn_q('[data-role="map-menu-step"]').click(); });
        return fn_q('[data-role="map-menu-step-list"]');
    };

    beforeEach(() => {
        js_opStore.fn_dispatch({ type: 'reset' });
        expect(js_opStore.fn_dispatch({ type: 'load', op: C_OP }).ok).toBe(true);
        m_el = document.createElement('div');
        document.body.appendChild(m_el);
        m_root = createRoot(m_el);
        act(() => { m_root.render(<ClssOpMapPanel p_active={false} />); });
        m_spy = jest.spyOn(js_opMapEditor, 'fn_armStepTool').mockImplementation(() => true);
    });

    afterEach(() => {
        m_spy.mockRestore();
        act(() => { m_root.unmount(); });
        m_el.remove();
        js_leafletmap.m_Map = null;
        js_opStore.fn_dispatch({ type: 'reset' });
    });

    test('the Step menu offers all five tools', () => {
        const c_list = fn_open();
        for (const c_role of ['map-step-takeoff', 'map-step-hover', 'map-step-land',
            'map-step-loiter', 'map-step-rtl']) {
            expect(c_list.querySelector(`[data-role="${c_role}"]`)).not.toBeNull();
        }
    });

    test('each positioned tool arms through the map editor; RTL needs no click', () => {
        const c_list = fn_open();
        for (const c_kind of ['takeoff', 'land', 'loiter']) {
            act(() => { c_list.querySelector(`[data-role="map-step-${c_kind}"]`).click(); });
            expect(m_spy).toHaveBeenLastCalledWith(c_kind, {});
            act(() => { fn_q('[data-role="map-menu-step"]').click(); });
        }
        act(() => { fn_q('[data-role="map-step-rtl"]').click(); });
        expect(m_spy).toHaveBeenLastCalledWith('rtl');
    });

    test('Hover at converts typed case and carries the chosen event', () => {
        const c_list = fn_open();
        const c_input = c_list.querySelector('[data-role="map-step-event"]');
        const c_hover = c_list.querySelector('[data-role="map-step-hover"]');
        act(() => { fn_type(c_input, 'STAGE.GO'); });
        expect(c_input.value).toBe('stage.go');
        expect(c_hover.disabled).toBe(false);
        act(() => { c_hover.click(); });
        expect(m_spy).toHaveBeenLastCalledWith('hover', { event: 'stage.go' });
    });

    test('a name without a dot keeps Hover at disabled', () => {
        const c_list = fn_open();
        const c_input = c_list.querySelector('[data-role="map-step-event"]');
        const c_hover = c_list.querySelector('[data-role="map-step-hover"]');
        act(() => { fn_type(c_input, 'BAD'); });
        expect(c_input.value).toBe('bad');
        expect(c_hover.disabled).toBe(true);
    });

    test('the declared-event picker fills the Hover-at event', () => {
        const c_list = fn_open();
        const c_pick = c_list.querySelector('[data-role="map-step-event-pick"]');
        const c_input = c_list.querySelector('[data-role="map-step-event"]');
        expect(c_pick).not.toBeNull();
        act(() => {
            c_pick.value = 'stage.go';
            c_pick.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(c_input.value).toBe('stage.go');
    });
});
