/**
 * MP-0386 — the Map panel's go-to-area button: it fits the map to the
 * operation area, needs no unit, and never touches the operation.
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

const C_RING = [[30, 31], [30, 31.02], [30.01, 31.02]];
const C_BASE = { fileType: 'de_operation', schema: 'de.operation/2', op: 't' };

describe('Map panel — go to area (MP-0386)', () => {
    let m_root, m_el;
    const fn_btn = () => m_el.querySelector('[data-role="map-goto-area"]');
    const fn_wrap = () => m_el.querySelector('[data-role="map-goto-area-wrap"]');
    const fn_load = (p_op) => {
        act(() => {
            expect(js_opStore.fn_dispatch({ type: 'load', op: p_op }).ok).toBe(true);
        });
        act(() => { m_root.render(<ClssOpMapPanel p_active={false} />); });
    };

    beforeEach(() => {
        js_leafletmap.m_Map = { fitBounds: jest.fn() };
        m_el = document.createElement('div');
        document.body.appendChild(m_el);
        m_root = createRoot(m_el);
    });

    afterEach(() => {
        act(() => { m_root.unmount(); });
        m_el.remove();
        js_leafletmap.m_Map = null;
    });

    test('with no area it is disabled and the tooltip says to draw one', () => {
        fn_load(C_BASE);
        expect(fn_btn().disabled).toBe(true);
        expect(fn_wrap().title).toMatch(/draw an operation area/);
    });

    test('a click fits the map to the area, with a margin', () => {
        fn_load({ ...C_BASE, area: C_RING });
        expect(fn_btn().disabled).toBe(false);
        act(() => { fn_btn().click(); });
        expect(js_leafletmap.m_Map.fitBounds).toHaveBeenCalledTimes(1);
        const c_bounds = js_leafletmap.m_Map.fitBounds.mock.calls[0][0];
        expect(c_bounds.getSouth()).toBeLessThan(30);
        expect(c_bounds.getNorth()).toBeGreaterThan(30.01);
        expect(c_bounds.getWest()).toBeLessThan(31);
        expect(c_bounds.getEast()).toBeGreaterThan(31.02);
    });

    test('an area given as a @name place fits the same way', () => {
        fn_load({
            ...C_BASE, area: '@site',
            places: { site: { type: 'polygon', points: C_RING } },
        });
        expect(fn_btn().disabled).toBe(false);
        act(() => { fn_btn().click(); });
        expect(js_leafletmap.m_Map.fitBounds).toHaveBeenCalledTimes(1);
        expect(js_leafletmap.m_Map.fitBounds.mock.calls[0][0].getEast()).toBeGreaterThan(31.02);
    });

    test('a keep-out fence is labelled keep out, a stay-in fence stay in', () => {
        fn_load({
            ...C_BASE,
            fences: [
                { id: 'a', shape: 'circle', center: [30, 31], radius_m: 50, keep: 'outside', hard: false },
                { id: 'b', shape: 'circle', center: [30, 31], radius_m: 50, keep: 'inside', hard: false },
            ],
        });
        const fn_keep = (p_id) => m_el.querySelector(
            `[data-fence="${p_id}"] [data-role="fence-keep-toggle"]`).textContent;
        expect(fn_keep('a')).toBe('keep out');
        expect(fn_keep('b')).toBe('stay in');
    });

    test('the draw strip shows only during a draw and names it', () => {
        fn_load(C_BASE);
        const fn_strip = () => m_el.querySelector('[data-role="map-draw-strip"]');
        expect(fn_strip()).toBeNull();
        act(() => {
            js_opMapEditor.fn_nameNextDraw('Fence · circle');
            js_opMapEditor.f_onDrawStart({ shape: 'Circle' });
        });
        expect(fn_strip().textContent).toContain('Fence · circle');
        act(() => { js_opMapEditor.f_onDrawEnd(); });
        expect(fn_strip()).toBeNull();
    });

    test('a menu opens on click, and closes when an item is chosen', () => {
        fn_load(C_BASE);
        const fn_list = () => m_el.querySelector('[data-role="map-menu-more-list"]');
        expect(fn_list().style.display).toBe('none');
        act(() => { m_el.querySelector('[data-role="map-menu-more"]').click(); });
        expect(fn_list().style.display).toBe('block');
        // a Places item is portaled into this menu
        expect(fn_list().querySelector('[data-role="places-export"]')).not.toBeNull();
        act(() => { fn_list().querySelector('[data-role="places-summary"]').click(); });
        expect(fn_list().style.display).toBe('none');
    });

    test('every draw action sits in the one toolbar', () => {
        fn_load(C_BASE);
        const c_tools = m_el.querySelector('[data-role="map-tools"]');
        for (const c_role of ['map-draw-area', 'map-draw-fence-poly', 'map-add-pattern-survey',
            'place-draw-polygon', 'place-draw-point', 'map-read-fc-btn', 'map-ai-import', 'places-import']) {
            expect(c_tools.querySelector(`[data-role="${c_role}"]`)).not.toBeNull();
        }
    });

    test('a click changes nothing in the operation', () => {
        fn_load({ ...C_BASE, area: C_RING });
        const c_before = js_opStore.fn_getSnapshot();
        act(() => { fn_btn().click(); });
        const c_after = js_opStore.fn_getSnapshot();
        expect(c_after.op).toBe(c_before.op);
        expect(c_after.dirty).toBe(c_before.dirty);
        expect(c_after.history.past.length).toBe(c_before.history.past.length);
    });
});

describe('fn_showStep (MP-0398)', () => {
    afterEach(() => {
        js_opMapEditor.m_steps.clear();
        js_leafletmap.m_Map = null;
    });

    test("pans to the step's marker only if it has one", () => {
        js_leafletmap.m_Map = { panInside: jest.fn() };
        const c_ll = { lat: 30, lng: 31 };
        js_opMapEditor.m_steps.set('stp:solo.m1.1', { getLatLng: () => c_ll });
        js_opMapEditor.fn_showStep('solo', 'm1', 1);
        expect(js_leafletmap.m_Map.panInside).toHaveBeenCalledWith(c_ll);
        js_opMapEditor.fn_showStep('solo', 'm1', 0);
        expect(js_leafletmap.m_Map.panInside).toHaveBeenCalledTimes(1);
    });
});

describe('Map panel — fence rows line up (MP-0396)', () => {
    let m_root, m_el;
    const C_FENCES = [
        { id: 'round', shape: 'circle', center: [30, 31], radius_m: 100, keep: 'outside', hard: true },
        { id: 'ring', shape: 'polygon', points: C_RING, keep: 'inside', hard: false, max_dist_m: 5, roles: ['solo'] },
    ];

    beforeEach(() => {
        m_el = document.createElement('div');
        document.body.appendChild(m_el);
        m_root = createRoot(m_el);
    });
    afterEach(() => {
        act(() => { m_root.unmount(); });
        m_el.remove();
    });

    test('every row fills the same five cells, even with nothing to show in one', () => {
        act(() => {
            expect(js_opStore.fn_dispatch({
                type: 'load',
                op: { ...C_BASE, roles: { solo: { count: 1, vehicle: 'copter' } }, fences: C_FENCES },
            }).ok).toBe(true);
        });
        act(() => { m_root.render(<ClssOpMapPanel p_active={false} />); });
        const c_rows = [...m_el.querySelectorAll('[data-role="map-fence"]')];
        expect(c_rows).toHaveLength(2);
        for (const c_row of c_rows) expect(c_row.children).toHaveLength(5);
        const [c_circle, c_poly] = c_rows;
        expect(c_circle.children[1].textContent).toBe('');
        expect(c_poly.children[1].querySelector('[data-role="fence-roles"]').textContent).toBe('solo');
        expect(c_circle.children[2].querySelector('[data-role="fence-max-dist"]')).toBeNull();
        expect(c_poly.children[2].querySelector('[data-role="fence-max-dist"]')).not.toBeNull();
        for (const c_row of c_rows) {
            expect(c_row.children[3].querySelector('[data-role="fence-keep-toggle"]')).not.toBeNull();
            expect(c_row.children[4].querySelector('[data-role="fence-hard-toggle"]')).not.toBeNull();
        }
    });

    test('the keep toggle still switches', () => {
        act(() => {
            js_opStore.fn_dispatch({
                type: 'load',
                op: { ...C_BASE, roles: { solo: { count: 1, vehicle: 'copter' } }, fences: C_FENCES },
            });
        });
        act(() => { m_root.render(<ClssOpMapPanel p_active={false} />); });
        act(() => { m_el.querySelector('[data-fence="round"] [data-role="fence-keep-toggle"]').click(); });
        expect(js_opStore.fn_getSnapshot().op.fences.find((f) => f.id === 'round').keep).toBe('inside');
    });
});

