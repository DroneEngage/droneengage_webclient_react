/**
 * WC-0076 — survey vertices must win the pointer over the generated lanes.
 * The lanes stay interactive: their click selects the pattern and their
 * hover shows the camera footprint.
 */
import L from 'leaflet';

import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_operation } from './js_operation.js';
import { js_patternLayer } from './js_pattern_layer.js';
import '../i18n.js';

jest.mock('../maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        m_Map: null,
        fn_hideItem: jest.fn((p_layer) => p_layer?.remove?.()),
    },
}));
jest.mock('./js_operation.js', () => ({
    js_operation: {
        m_operation: null,
        fn_dispatchEdit: jest.fn(),
    },
}));
jest.mock('./js_opDeploy.js', () => ({ js_opDeploy: { fn_binding: () => ({}) } }));
jest.mock('../state/session.js', () => ({ fn_getAndruavUnitList: () => null }));

const C_AREA = [[30, 31], [30.002, 31], [30.002, 31.002], [30, 31.002]];
const C_SELECTION = { role: 'solo', mission: 'm1', step: 'pat' };

function fn_op(p_step) {
    return {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'pattern_layer_test',
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: {
            solo: {
                m1: { trigger: 'op.start', end: 'hold', steps: [p_step] },
            },
        },
    };
}

function fn_layerByKey(p_map, p_part) {
    return [...p_map.entries()].find(([c_key]) => c_key.includes(p_part))?.[1];
}

describe('pattern layer — edit handles above lanes (WC-0076)', () => {
    let m_map;
    let m_dispatch;

    beforeEach(() => {
        // jsdom has SVG elements but no createSVGRect; Leaflet probes it once.
        L.Browser.svg = true;
        const c_el = document.createElement('div');
        document.body.appendChild(c_el);
        m_map = L.map(c_el, { zoomAnimation: false, fadeAnimation: false }).setView([30, 31], 15);
        m_map.pm = { disableDraw: jest.fn() };
        m_dispatch = jest.fn(() => ({ ok: true }));
        js_leafletmap.m_Map = m_map;
        js_patternLayer.fn_setActive(true, m_dispatch);
    });

    afterEach(() => {
        js_patternLayer.fn_setActive(false);
        js_patternLayer.m_drawCache.clear();
        js_operation.m_operation = null;
        m_map.remove();
        js_leafletmap.m_Map = null;
    });

    test('survey vertex handles use a pane above the interactive lane polylines', () => {
        js_patternLayer.fn_refresh(fn_op({
            id: 'pat', pattern: 'survey', area: C_AREA, spacing: 40, alt: 50,
        }), C_SELECTION);

        const c_lane = fn_layerByKey(js_patternLayer.m_layers, ':ln:0');
        const c_vertex = js_patternLayer.m_handles.get('hnd:v:0');
        expect(c_lane).toBeDefined();
        expect(c_vertex).toBeDefined();
        expect(c_lane.options.interactive).toBe(true);
        expect(c_vertex.options.pane).toBe('dePatternHandles');
        expect(Number(m_map.getPane('dePatternHandles').style.zIndex)).toBeGreaterThan(400);
        expect(c_vertex.getElement().style.width).toBe('20px');
        expect(c_vertex.dragging.enabled()).toBe(true);
    });

    test('corridor, orbit and expanding-square handles stay draggable in the same pane', () => {
        const c_cases = [
            [{ id: 'pat', pattern: 'corridor', path: [[30, 31], [30, 31.002]], width: 40, spacing: 20, alt: 50 }, 'hnd:v:0', 'path'],
            [{ id: 'pat', pattern: 'orbit', center: [30, 31], r: 100, turns: 2, alt: 50 }, 'hnd:c', 'center'],
            [{ id: 'pat', pattern: 'expanding_square', center: [30, 31], step: 50, max_r: 120, alt: 50 }, 'hnd:c', 'center'],
        ];
        for (const [c_step, c_key, c_patchKey] of c_cases) {
            const c_op = fn_op(c_step);
            js_operation.m_operation = c_op;
            js_patternLayer.fn_refresh(c_op, C_SELECTION);
            const c_handle = js_patternLayer.m_handles.get(c_key);
            expect(c_handle).toBeDefined();
            expect(c_handle.options.pane).toBe('dePatternHandles');
            expect(c_handle.dragging.enabled()).toBe(true);
            m_dispatch.mockClear();
            c_handle.setLatLng([30.001, 31.001]);
            c_handle.fire('dragend');
            expect(m_dispatch).toHaveBeenCalledWith(expect.objectContaining({
                type: 'updateStep',
                patch: expect.objectContaining({ [c_patchKey]: expect.anything() }),
            }));
        }
    });
});
