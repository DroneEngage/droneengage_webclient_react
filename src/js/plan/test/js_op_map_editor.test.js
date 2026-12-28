/**
 * Regression — the workspace Map tab must not stack the op projection's
 * markers/track over the classic plan buffer while the buffer still
 * mirrors the synced mission. fn_planShowsMission suppresses a mission
 * group only while BOTH sync sigs hold: m_opMissionSig (the buffer's
 * export at sync time, catching unsaved buffer edits) and
 * m_opMissionDocSig (the stored mission doc at sync time, catching
 * store-side edits). No Leaflet needed — the predicate reads the plan
 * manager and the op doc only.
 */
import L from 'leaflet';

import { js_leafletmap } from '../../maps/js_leafletmap.js';
import { js_opMapEditor, fn_mapEndpointBadges } from '../js_op_map_editor.js';
import { js_opStore } from '../../core/mission/workspace/opStore';
import { js_patternLayer } from '../js_pattern_layer.js';
import '../../i18n.js';

jest.mock('../../maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        m_Map: null, m_isMapInit: false,
        fn_hideItem: jest.fn(), fn_showItem: jest.fn(),
        fn_pickMapPoint: jest.fn(() => () => {}),
        fn_enableDrawMarker: jest.fn(),
    },
}));
jest.mock('../js_opVerify.js', () => ({ js_opVerify: { fn_findings: () => [] } }));
jest.mock('../js_opDeploy.js', () => ({ js_opDeploy: {} }));
jest.mock('../js_pattern_layer.js', () => ({
    js_patternLayer: { fn_setActive: jest.fn(), fn_refresh: jest.fn() },
}));
jest.mock('../../fleet/js_fleetRoster.js', () => ({ js_fleetRoster: {} }));
jest.mock('../../state/session.js', () => ({ fn_getAndruavUnitList: () => null }));

const OP = {
    op: 't', schema: 'de.operation/2',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            m1: { trigger: 'op.start', steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }] },
            m2: { trigger: 'manual', steps: [{ id: 'w', nav: 'wp', pos: [30.001, 31, 40] }] },
        },
    },
};

describe('op map editor — geoman toolbar draws (MP-0368)', () => {
    const fn_marker = () => ({
        pm: { m_shape_type: 'Marker' }, getLatLng: () => ({ lat: 30.5, lng: 31.5 }),
    });
    const fn_poly = () => ({
        pm: { m_shape_type: 'Polygon' },
        getLatLngs: () => [[{ lat: 30, lng: 31 }, { lat: 30.01, lng: 31 }, { lat: 30.01, lng: 31.01 }]],
    });
    const c_base = { fileType: 'de_operation', schema: 'de.operation/2', op: 't' };
    const c_flight = {
        trigger: 'op.start', end: 'hold',
        steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }],
    };
    const fn_load = (p_op) => {
        const c_res = js_opStore.fn_dispatch({ type: 'load', op: p_op });
        expect(c_res.ok).toBe(true);
    };
    const fn_snap = () => js_opStore.fn_getSnapshot();

    beforeEach(() => {
        js_opStore.fn_dispatch({ type: 'reset' });
        js_opMapEditor.m_active = true;
        js_opMapEditor.m_diag = null;
        js_opMapEditor.fn_openMenu = jest.fn();
    });
    afterEach(() => {
        js_opMapEditor.m_active = false;
        js_opStore.fn_dispatch({ type: 'reset' });
    });

    test('a marker adds one step to the selected mission; one undo removes it', () => {
        fn_load({
            ...c_base,
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m1: c_flight, m2: { ...c_flight, trigger: 'manual' } } },
        });
        js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'm2' } });
        const c_layer = fn_marker();
        js_opMapEditor.fn_onToolbarDraw(c_layer);
        expect(c_layer.m_opClaimed).toBe(true);
        expect(fn_snap().op.missions.solo.m2.steps).toHaveLength(2);
        expect(fn_snap().op.missions.solo.m1.steps).toHaveLength(1);
        js_opStore.fn_dispatch({ type: 'undo' });
        expect(fn_snap().op.missions.solo.m2.steps).toHaveLength(1);
    });

    test('no selected mission falls back to the role\'s first flight mission', () => {
        fn_load({
            ...c_base,
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m1: c_flight } },
        });
        js_opMapEditor.fn_onToolbarDraw(fn_marker());
        expect(fn_snap().op.missions.solo.m1.steps).toHaveLength(2);
    });

    test('a toolbar polygon is hidden and changes nothing; the panel tool commits one fence', () => {
        fn_load({ ...c_base, roles: { solo: { count: 1, vehicle: 'copter' } } });
        const c_before = fn_snap().op;
        js_opMapEditor.fn_onToolbarDraw(fn_poly());
        expect(fn_snap().op).toBe(c_before);

        js_opMapEditor.fn_onShapeCreated({
            ...fn_poly(), options: { deOpMapEdit: 'fence' },
            getBounds: () => ({ getCenter: () => ({ lat: 30, lng: 31 }) }),
        });
        expect(fn_snap().op.fences).toHaveLength(1);
        expect(js_opMapEditor.fn_openMenu).toHaveBeenCalledTimes(1);
    });

    test('a static role refuses the waypoint with the reason in the diag line', () => {
        fn_load({ ...c_base, roles: { mast: { count: 1, vehicle: 'static' } } });
        js_opMapEditor.fn_onToolbarDraw(fn_marker());
        expect(fn_snap().op.missions).toBeUndefined();
        expect(js_opMapEditor.fn_diag().errors[0]).toContain('mast');
    });

    test('a marker with no op creates a bare op, one role and one mission', () => {
        js_opMapEditor.fn_onToolbarDraw(fn_marker());
        const c_op = fn_snap().op;
        expect(Object.keys(c_op.roles)).toEqual(['solo']);
        expect(Object.keys(c_op.missions.solo)).toEqual(['m1']);
        expect(c_op.missions.solo.m1.steps.map((s) => s.nav)).toEqual(['takeoff', 'wp']);
        expect(fn_snap().selection).toMatchObject({ role: 'solo', mission: 'm1' });
    });

    test('a role with no editable mission gets one via addMission', () => {
        fn_load({ ...c_base, roles: { scout: { count: 1, vehicle: 'copter' } } });
        js_opMapEditor.fn_onToolbarDraw(fn_marker());
        expect(fn_snap().op.missions.scout.m1.steps).toHaveLength(2);
    });

    test('the positioned step tools add their nav kind in one undoable action', () => {
        for (const [c_kind, c_posLen] of [['takeoff', 2], ['land', 2], ['loiter', 3]]) {
            js_opStore.fn_dispatch({ type: 'reset' });
            fn_load({
                ...c_base,
                roles: { solo: { count: 1, vehicle: 'copter' } },
                missions: { solo: { m1: c_flight } },
            });
            js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'm1' } });
            js_opMapEditor.fn_armStepTool(c_kind);
            js_opMapEditor.fn_onToolbarDraw(fn_marker());
            const c_steps = fn_snap().op.missions.solo.m1.steps;
            const c_step = c_kind === 'takeoff' ? c_steps[0] : c_steps[c_steps.length - 1];
            expect(c_step.nav).toBe(c_kind);
            expect(c_step.pos).toHaveLength(c_posLen);
            expect(c_step.pos[0]).toBe(30.5);
            expect(c_step.pos[1]).toBe(31.5);
            expect(js_opMapEditor.m_stepTool).toBe(null);
            js_opStore.fn_dispatch({ type: 'undo' });
            expect(fn_snap().op.missions.solo.m1.steps).toHaveLength(1);
        }
    });

    test('Takeoff on a mission that has one moves it - never a second takeoff', () => {
        js_opStore.fn_dispatch({ type: 'reset' });
        fn_load({
            ...c_base,
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m1: {
                ...c_flight,
                steps: [{ id: 'takeoff', nav: 'takeoff', alt: 40 }, ...c_flight.steps],
            } } },
        });
        js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'm1' } });
        js_opMapEditor.fn_armStepTool('takeoff');
        js_opMapEditor.fn_onToolbarDraw(fn_marker());
        const c_steps = fn_snap().op.missions.solo.m1.steps;
        expect(c_steps).toHaveLength(2);
        expect(c_steps.filter((s) => s.nav === 'takeoff')).toHaveLength(1);
        expect(c_steps[0].id).toBe('takeoff');
        expect(c_steps[0].alt).toBe(40);
        expect(c_steps[0].pos).toEqual([30.5, 31.5]);
        expect(js_opMapEditor.m_stepTool).toBe(null);
        js_opStore.fn_dispatch({ type: 'undo' });
        expect(fn_snap().op.missions.solo.m1.steps[0].pos).toBeUndefined();
    });

    test('Hover at adds the waypoint and its event gate as one undo step', () => {
        fn_load({
            ...c_base,
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m1: c_flight } },
        });
        js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'm1' } });
        js_opMapEditor.fn_armStepTool('hover', { event: 'stage.go' });
        js_opMapEditor.fn_onToolbarDraw(fn_marker());
        const c_op = fn_snap().op;
        const c_steps = c_op.missions.solo.m1.steps;
        expect(c_steps).toHaveLength(3);
        expect(c_steps[1].nav).toBe('wp');
        expect(c_steps[1].pos).toEqual([30.5, 31.5, 40]);
        expect(c_steps[2].gate).toEqual({ event: 'stage.go' });
        expect(c_op.events['stage.go']).toBeDefined();
        js_opStore.fn_dispatch({ type: 'undo' });
        expect(fn_snap().op.missions.solo.m1.steps).toHaveLength(1);
        expect(fn_snap().op.events?.['stage.go']).toBeUndefined();
    });

    test('RTL appends at once without a map click', () => {
        fn_load({
            ...c_base,
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m1: c_flight } },
        });
        js_opMapEditor.fn_armStepTool('rtl');
        const c_steps = fn_snap().op.missions.solo.m1.steps;
        expect(c_steps[c_steps.length - 1].nav).toBe('rtl');
        expect(js_opMapEditor.m_stepTool).toBe(null);
    });
});

describe('op map editor — live path during a waypoint drag (MP-0380)', () => {
    test('moves only the dragged point of that mission track', () => {
        const c_track = {
            m_opGrp: { draw: {
                marks: [{ index: 0, pos: [30, 31] }, { index: 1, pos: [30.1, 31.1] }],
                tracks: [[[30, 31], [30.1, 31.1]]],
            } },
            setLatLngs: jest.fn(),
        };
        const c_other = { m_opGrp: c_track.m_opGrp, setLatLngs: jest.fn() };
        js_opMapEditor.m_tracks.set('trk:solo.m1.0', c_track);
        js_opMapEditor.m_tracks.set('trk:solo.m2.0', c_other);
        js_opMapEditor.fn_previewStepDrag('solo.m1', 1, [30.2, 31.2]);
        js_opMapEditor.m_tracks.clear();
        expect(c_track.setLatLngs).toHaveBeenCalledTimes(1);
        const c_pts = c_track.setLatLngs.mock.calls[0][0];
        const fn_xy = (p) => [p.lat ?? p[0], p.lng ?? p[1]];
        expect(c_pts.map(fn_xy)).toEqual([[30, 31], [30.2, 31.2]]);
        expect(c_other.setLatLngs).not.toHaveBeenCalled();
    });

    test('DE-0055: two steps at identical coordinates - only the dragged one moves', () => {
        const c_track = {
            m_opGrp: { draw: {
                marks: [{ index: 0, pos: [30, 31] },
                        { index: 1, pos: [30.1, 31.1] },
                        { index: 2, pos: [30.1, 31.1] }],
                tracks: [[[30, 31], [30.1, 31.1], [30.1, 31.1]]],
            } },
            setLatLngs: jest.fn(),
        };
        js_opMapEditor.m_tracks.set('trk:solo.m1.0', c_track);
        js_opMapEditor.fn_previewStepDrag('solo.m1', 1, [30.5, 31.5]);
        js_opMapEditor.m_tracks.clear();
        const c_pts = c_track.setLatLngs.mock.calls[0][0];
        const fn_xy = (p) => [p.lat ?? p[0], p.lng ?? p[1]];
        expect(c_pts.map(fn_xy)).toEqual([[30, 31], [30.5, 31.5], [30.1, 31.1]]);
    });
});

describe('op map editor — refresh during a waypoint drag', () => {
    afterEach(() => {
        js_opMapEditor.m_active = false;
        js_opMapEditor.m_attached = false;
        js_opMapEditor.m_dragging.clear();
    });

    test('a refresh waits for the drop, and clearAll drops the drag state', () => {
        js_opMapEditor.m_active = true;
        js_opMapEditor.m_attached = true;
        const c_sync = jest.spyOn(js_opMapEditor, 'fn_syncMissions').mockImplementation(() => {});
        js_opMapEditor.m_dragging.add('stp:solo.m1.1');
        js_opMapEditor.fn_refresh();
        expect(c_sync).not.toHaveBeenCalled();
        js_opMapEditor.fn_clearAll();
        expect(js_opMapEditor.m_dragging.size).toBe(0);
        c_sync.mockRestore();
    });
});

describe('op map editor — fence menu keep items', () => {
    const fn_labels = (p_fence) => {
        const c_res = js_opStore.fn_dispatch({
            type: 'load',
            op: { fileType: 'de_operation', schema: 'de.operation/2', op: 't', fences: [p_fence] },
        });
        expect(c_res.ok).toBe(true);
        return js_opMapEditor.fn_fenceActions(p_fence.id).map((c_a) => c_a.label);
    };
    const c_base = { id: 'f', shape: 'polygon', hard: false, points: [[30, 31], [30.001, 31], [30.001, 31.001]] };

    test('flyable is ticked only when keep is inside', () => {
        expect(fn_labels({ ...c_base, keep: 'inside' })[1]).toMatch(/^✓/);
        expect(fn_labels({ ...c_base, keep: 'outside' })[1]).not.toMatch(/^✓/);
    });
});

describe('op map editor — Library template-param capture + ghost preview', () => {
    test('a geo pick delegates to the one-shot map pick', () => {
        const cb = jest.fn();
        expect(js_opMapEditor.fn_armParamPick('geo', cb)).toBe(true);
        expect(js_leafletmap.fn_pickMapPoint).toHaveBeenCalled();
        const c_pickCb = js_leafletmap.fn_pickMapPoint.mock.calls[0][0];
        c_pickCb({ lat: 30, lng: 31 });
        expect(cb).toHaveBeenCalledWith([30, 31]);
    });

    test('a poly pick arms the draw and the finished ring reaches the callback', () => {
        const enableDraw = jest.fn();
        js_leafletmap.m_Map = { pm: { enableDraw } };
        const cb = jest.fn();
        expect(js_opMapEditor.fn_armParamPick('poly', cb)).toBe(true);
        expect(enableDraw).toHaveBeenCalledWith('Polygon',
            expect.objectContaining({
                pathOptions: expect.objectContaining({ deOpMapEdit: 'param' }),
            }));

        const c_layer = {
            options: { deOpMapEdit: 'param' },
            getLatLngs: () => [[{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]],
        };
        js_opMapEditor.fn_onShapeCreated(c_layer);
        expect(js_leafletmap.fn_hideItem).toHaveBeenCalledWith(c_layer);
        // the drawn polygon is a closed shape — the ring repeats point 0
        expect(cb).toHaveBeenCalledWith([[1, 2], [3, 4], [5, 6], [1, 2]]);
        js_leafletmap.m_Map = null;
    });

    test('a param draw with nothing armed commits nothing', () => {
        const c_layer = {
            options: { deOpMapEdit: 'param' },
            getLatLngs: () => [[{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]],
        };
        expect(() => js_opMapEditor.fn_onShapeCreated(c_layer)).not.toThrow();
        expect(js_leafletmap.fn_hideItem).toHaveBeenCalledWith(c_layer);
    });

    test('picks and preview refuse a missing map', () => {
        js_leafletmap.m_Map = null;
        expect(js_opMapEditor.fn_armParamPick('poly', jest.fn())).toBe(false);
        expect(js_opMapEditor.fn_previewTemplateDoc(OP)).toBe(false);
    });
});

describe('op map editor — a drag from a finding moves the waypoint (MP-0384)', () => {
    const C_WP = [30, 31];
    let m_map, m_wp, m_near, m_finding, m_dragEnds;

    const fn_mouse = (p_target, p_type, p_pt) => {
        const c_event = new MouseEvent(p_type, {
            bubbles: true, cancelable: true, button: 0, clientX: p_pt.x, clientY: p_pt.y,
        });
        Object.defineProperty(c_event, 'which', { value: 1 });
        p_target.dispatchEvent(c_event);
    };
    const fn_pointOf = (p_mark) => m_map.latLngToContainerPoint(p_mark.getLatLng());

    beforeEach(() => {
        // jsdom leaves `which` at 0; Leaflet's Draggable reads it on every press
        const c_proto = window.MouseEvent.prototype;
        Object.defineProperty(c_proto, 'which', { configurable: true, get() { return this.button + 1; } });
        const c_el = document.createElement('div');
        document.body.appendChild(c_el);
        m_map = L.map(c_el, { zoomAnimation: false, fadeAnimation: false }).setView(C_WP, 15);
        js_leafletmap.m_Map = m_map;
        js_leafletmap.fn_CreateMarker = (p_i, p_t, p_a, p_drag) => L.marker([0, 0], {
            icon: L.divIcon({ iconSize: [16, 16] }), draggable: p_drag === true,
        }).addTo(m_map);
        m_wp = js_leafletmap.fn_CreateMarker(null, '', null, true).setLatLng(C_WP);
        m_wp.m_opRef = { role: 'solo', mid: 'm1', index: 0, step: 'w', hold: false };
        m_dragEnds = 0;
        js_opMapEditor.fn_bindStepMarker(m_wp, 'solo.m1', 0, true);
        m_wp.on('dragend', () => { m_dragEnds += 1; });
        js_opMapEditor.m_steps.set('stp:solo.m1.0', m_wp);
        // a second waypoint well outside the reach of the press
        m_near = js_leafletmap.fn_CreateMarker(null, '', null, true).setLatLng([30.05, 31.05]);
        js_opMapEditor.m_steps.set('stp:solo.m1.1', m_near);
        js_opStore.fn_dispatch({
            type: 'load',
            op: {
                fileType: 'de_operation', schema: 'de.operation/2', op: 't',
                roles: { solo: { count: 1, vehicle: 'copter' } },
                missions: { solo: { m1: { trigger: 'op.start', end: 'hold', steps: [
                    { id: 'w', nav: 'wp', pos: [C_WP[0], C_WP[1], 40] },
                ] } } },
            },
        });
        js_opMapEditor.fn_syncFindings([{
            rule: 'GEO-002', sev: 'error', msg: 'leg leaves op.area', path: 'p',
            where: { role: 'solo', mission: 'm1', step: 'w' },
        }], js_opStore.fn_getSnapshot().op);
        m_finding = [...js_opMapEditor.m_findings.values()][0];
    });

    afterEach(() => {
        for (const c_group of [js_opMapEditor.m_steps, js_opMapEditor.m_findings]) c_group.clear();
        js_opMapEditor.m_dragging.clear();
        m_map.remove();
        js_leafletmap.m_Map = null;
        delete window.MouseEvent.prototype.which;
    });

    test('a drag on the finding moves the waypoint, hides findings, then brings them back', async () => {
        const c_start = fn_pointOf(m_finding);
        const c_mapPos = m_map.getCenter();
        fn_mouse(m_finding.getElement(), 'mousedown', c_start);
        fn_mouse(document.body, 'mousemove', c_start.add([40, 25]));
        expect(js_opMapEditor.m_dragging.has('stp:solo.m1.0')).toBe(true);
        expect(m_finding.getElement().style.pointerEvents).toBe('none');
        expect(m_finding.options.opacity).toBe(0);
        await new Promise((r) => { setTimeout(r, 50); });
        fn_mouse(document.body, 'mouseup', c_start.add([40, 25]));

        expect(m_dragEnds).toBe(1);
        expect(m_wp.getLatLng().lat).not.toBeCloseTo(C_WP[0], 5);
        expect(m_map.getCenter()).toEqual(c_mapPos);
        expect(m_finding.options.opacity).toBe(1);
        expect(m_finding.getElement().style.pointerEvents).toBe('');
        const c_pos = js_opStore.fn_getSnapshot().op.missions.solo.m1.steps[0].pos;
        expect(c_pos[0]).not.toBeCloseTo(C_WP[0], 5);
        await new Promise((r) => { setTimeout(r, 5); });
    });

    test('a click on the finding with no drag leaves the waypoint alone and still selects', () => {
        const c_start = fn_pointOf(m_finding);
        fn_mouse(m_finding.getElement(), 'mousedown', c_start);
        fn_mouse(document.body, 'mouseup', c_start);
        fn_mouse(m_finding.getElement(), 'click', c_start);
        expect(m_dragEnds).toBe(0);
        expect(m_wp.getLatLng().lat).toBe(C_WP[0]);
        expect(js_opStore.fn_getSnapshot().selection).toMatchObject({ role: 'solo', mission: 'm1', step: 'w' });
    });

    test('the click that ends a finding drag does not reach the map', async () => {
        const c_clicks = jest.fn();
        document.addEventListener('click', c_clicks);
        const c_start = fn_pointOf(m_finding);
        fn_mouse(m_finding.getElement(), 'mousedown', c_start);
        fn_mouse(document.body, 'mousemove', c_start.add([40, 25]));
        fn_mouse(document.body, 'mouseup', c_start.add([40, 25]));
        fn_mouse(m_map.getContainer(), 'click', c_start.add([40, 25]));
        expect(c_clicks).not.toHaveBeenCalled();
        await new Promise((r) => { setTimeout(r, 5); });
        fn_mouse(m_map.getContainer(), 'click', c_start);
        expect(c_clicks).toHaveBeenCalledTimes(1);
        document.removeEventListener('click', c_clicks);
    });

    test('with no draggable waypoint nearby the press is left alone', () => {
        m_wp.dragging.disable();
        const c_start = fn_pointOf(m_finding);
        expect(js_opMapEditor.fn_findingDragTarget(c_start)).toBe(null);
        fn_mouse(m_finding.getElement(), 'mousedown', c_start);
        fn_mouse(document.body, 'mousemove', c_start.add([40, 25]));
        fn_mouse(document.body, 'mouseup', c_start.add([40, 25]));
        expect(m_dragEnds).toBe(0);
    });
});

describe('op map editor — marks on step markers', () => {
    let m_map;
    const C_MARK_OP = {
        fileType: 'de_operation', schema: 'de.operation/2', op: 't',
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: { solo: { m1: { trigger: 'op.start', end: 'hold', steps: [
            { id: 'w1', nav: 'wp', pos: [30, 31, 40] },
            { id: 'w2', nav: 'wp', pos: [30.001, 31, 40] },
        ] } } },
    };
    const fn_mark = (p_index) => js_opMapEditor.m_steps.get(`stp:solo.m1.${p_index}`);
    const fn_img = (p_index) => fn_mark(p_index).getElement().querySelector('img');
    const fn_sync = (p_sel) => js_opMapEditor.fn_syncMissions(
        js_opStore.fn_getSnapshot().op, p_sel);

    beforeEach(() => {
        const c_el = document.createElement('div');
        document.body.appendChild(c_el);
        m_map = L.map(c_el, { zoomAnimation: false, fadeAnimation: false }).setView([30, 31], 15);
        js_leafletmap.m_Map = m_map;
        js_leafletmap.fn_createIcon = () => L.divIcon({ html: '<img alt="icon"/>', iconSize: [16, 16] });
        js_leafletmap.fn_CreateMarker = (p_i, p_t, p_a, p_drag) => L.marker([0, 0], {
            icon: js_leafletmap.fn_createIcon(), draggable: p_drag === true,
        }).addTo(m_map);
        // jsdom has no SVG or canvas renderer for the mission tracks
        const c_track = new Proxy({}, { get: (t, p_key) => ((p_key === 'then') ? undefined : () => c_track) });
        jest.spyOn(L, 'polyline').mockImplementation(() => c_track);
        js_opStore.fn_dispatch({ type: 'load', op: C_MARK_OP });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        for (const c_group of [js_opMapEditor.m_steps, js_opMapEditor.m_tracks,
            js_opMapEditor.m_endpoints]) c_group.clear();
        m_map.remove();
        js_leafletmap.m_Map = null;
    });

    describe('emit badge (MP-0389)', () => {
        const fn_badge = (p_index) => fn_mark(p_index).getElement()
            .querySelector('[data-role="map-step-emit-badge"]');
        const fn_withEmits = (p_emits) => {
            js_opStore.fn_dispatch({
                type: 'load',
                op: { ...C_MARK_OP,
                    events: Object.fromEntries(p_emits.map((e) => [e, {}])),
                    missions: { solo: { m1: { ...C_MARK_OP.missions.solo.m1, steps: [
                        C_MARK_OP.missions.solo.m1.steps[0],
                        ...p_emits.map((e, i) => ({ id: `e${i}`, emit: e })),
                        C_MARK_OP.missions.solo.m1.steps[1],
                    ] } } } },
            });
        };

        test('a waypoint with emits shows one badge naming them; the next waypoint shows none', () => {
            fn_withEmits(['line.wp3', 'line.other']);
            fn_sync({});
            expect(fn_badge(0).title).toBe('line.wp3, line.other');
            expect(fn_badge(3)).toBeNull();
        });

        test('a refresh keeps exactly one badge, and removing the emits removes it', () => {
            fn_withEmits(['line.wp3']);
            fn_sync({});
            fn_sync({});
            expect(fn_mark(0).getElement().querySelectorAll('[data-role="map-step-emit-badge"]')).toHaveLength(1);
            js_opStore.fn_dispatch({ type: 'load', op: C_MARK_OP });
            fn_sync({});
            expect(fn_badge(0)).toBeNull();
        });

        test('a drag pressed on the badge still moves the waypoint', () => {
            fn_withEmits(['line.wp3']);
            fn_sync({ role: 'solo', mission: 'm1' });
            const c_down = jest.fn();
            fn_mark(0).dragging._draggable.on('down', c_down);
            const c_event = new MouseEvent('mousedown', { bubbles: true, button: 0 });
            Object.defineProperty(c_event, 'which', { value: 1 });
            fn_badge(0).dispatchEvent(c_event);
            document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            expect(c_down).toHaveBeenCalledTimes(1);
        });
    });

    describe('waypoint icon colour (MP-0399)', () => {
        test('a waypoint pin is the complement of its line colour', () => {
            const c_spy = jest.spyOn(js_leafletmap, 'fn_CreateMarker');
            js_opStore.fn_dispatch({
                type: 'updateMission', role: 'solo', id: 'm1', changes: { color: '#ffff00' },
            });
            fn_sync({});
            const c_url = decodeURIComponent(c_spy.mock.calls[0][0]);
            expect(c_url).toMatch(/^data:image\/svg\+xml,/);
            expect(c_url).toContain('<path fill="#0000ff"');
            expect(c_url).toContain('fill="#ffff00"');
        });
    });

    describe('start and end badges (MP-0535)', () => {
        const fn_grp = (p_steps) => ({
            role: 'solo', mission: 'm1',
            marks: p_steps.filter((x) => Array.isArray(x.pos))
                .map((x, i) => ({ kind: 'nav', ownPos: true, pos: x.pos.slice(0, 2), index: i })),
        });
        const fn_opWith = (p_mission, p_extra = {}) => ({
            ...C_MARK_OP, ...p_extra, missions: { solo: { m1: p_mission } },
        });
        const W1 = { id: 'w1', nav: 'wp', pos: [30, 31, 40] };
        const W2 = { id: 'w2', nav: 'wp', pos: [30.001, 31, 40] };

        test('a seeded takeoff shows its height at the launch point; the hold end at the last point', () => {
            const c_steps = [{ id: 'takeoff', nav: 'takeoff', alt: 40 }, W1, W2];
            const c_b = fn_mapEndpointBadges(fn_opWith({ trigger: 'op.start', end: 'hold', steps: c_steps }),
                fn_grp(c_steps));
            expect(c_b.map((x) => x.kind)).toEqual(['takeoff', 'end']);
            expect(c_b[0].label).toBe('↑ 40 m');
            expect(c_b[0].pos).toEqual([30, 31]);
            expect(c_b[1].glyph).toBe('⏸');
            expect(c_b[1].pos).toEqual([30.001, 31]);
        });

        test('a ground-start mission with no takeoff shows the auto mark; rtl ends at home', () => {
            const c_steps = [W1, W2];
            const c_op = fn_opWith({ trigger: 'op.start', end: 'rtl', steps: c_steps },
                { places: { home: { type: 'point', hint: 'home', pos: [29.9, 30.9] } } });
            const c_b = fn_mapEndpointBadges(c_op, fn_grp(c_steps));
            expect(c_b.map((x) => x.kind)).toEqual(['auto', 'end']);
            expect(c_b[0].label).toBe('↑ auto');
            expect(c_b[0].pos).toEqual([29.9, 30.9]);
            expect(c_b[1].glyph).toBe('⌂');
            expect(c_b[1].pos).toEqual([29.9, 30.9]);
        });

        test.each([
            ['copter', ['auto', 'end']], ['any', ['auto', 'end']], [undefined, ['auto', 'end']],
            ['rover', ['end']], ['plane', ['end']],
        ])('ground start with no takeoff on a %s role: badges %j', (p_vehicle, p_kinds) => {
            const c_steps = [W1, W2];
            const c_op = fn_opWith({ trigger: 'op.start', end: 'hold', steps: c_steps },
                { roles: { solo: { count: 1, vehicle: p_vehicle } } });
            expect(fn_mapEndpointBadges(c_op, fn_grp(c_steps)).map((x) => x.kind)).toEqual(p_kinds);
        });

        test('an event mission gets no auto mark; a land end and a last land step', () => {
            const c_steps = [W1, W2];
            const c_ev = fn_mapEndpointBadges(fn_opWith({ trigger: 'manual', end: 'land', steps: c_steps }),
                fn_grp(c_steps));
            expect(c_ev.map((x) => x.kind)).toEqual(['end']);
            expect(c_ev[0].glyph).toBe('↓');
            const c_withLand = [W1, { id: 'l', nav: 'land', pos: [30.002, 31] }];
            expect(fn_mapEndpointBadges(fn_opWith({ trigger: 'manual', end: 'hold', steps: c_withLand }),
                fn_grp(c_withLand))).toEqual([]);
        });

        test('the map draws the badges and follows edit and undo', () => {
            fn_sync({});
            // C_MARK_OP: op.start + hold, no takeoff -> auto + end
            expect([...js_opMapEditor.m_endpoints.keys()].sort())
                .toEqual(['ept:solo.m1.auto', 'ept:solo.m1.end']);
            js_opStore.fn_dispatch({
                type: 'addStep', role: 'solo', mission: 'm1', index: 0,
                step: { id: 'takeoff', nav: 'takeoff', alt: 35 },
            });
            fn_sync({});
            expect([...js_opMapEditor.m_endpoints.keys()].sort())
                .toEqual(['ept:solo.m1.end', 'ept:solo.m1.takeoff']);
            expect(js_opMapEditor.m_endpoints.get('ept:solo.m1.takeoff').m_opBadge.label).toBe('↑ 35 m');
            js_opStore.fn_dispatch({ type: 'undo' });
            fn_sync({});
            expect([...js_opMapEditor.m_endpoints.keys()].sort())
                .toEqual(['ept:solo.m1.auto', 'ept:solo.m1.end']);
        });
    });

    describe('step kind icons (MP-0537)', () => {
        test('takeoff, loiter, land and RTL draw with their own glyphs', () => {
            const c_spy = jest.spyOn(js_leafletmap, 'fn_CreateMarker');
            js_opStore.fn_dispatch({
                type: 'load',
                op: {
                    ...C_MARK_OP,
                    missions: { solo: { m1: { ...C_MARK_OP.missions.solo.m1, steps: [
                        { id: 't', nav: 'takeoff', pos: [30, 31], alt: 40 },
                        { id: 'w', nav: 'wp', pos: [30.0005, 31, 40] },
                        { id: 'lo', nav: 'loiter', pos: [30.001, 31, 40], time: 60 },
                        { id: 'la', nav: 'land', pos: [30.0015, 31] },
                        { id: 'rt', nav: 'rtl' },
                    ] } } },
                },
            });
            fn_sync({});
            const c_urls = c_spy.mock.calls.map((c_call) => decodeURIComponent(c_call[0]));
            expect(c_urls).toHaveLength(5);
            expect(c_urls[0]).toContain('↑');
            expect(c_urls[1]).toContain('<path');
            expect(c_urls[2]).toContain('↻');
            expect(c_urls[3]).toContain('↓');
            expect(c_urls[4]).toContain('⌂');
            expect(fn_mark(4)).toBeDefined();
        });
    });

    describe('selected waypoint (MP-0388)', () => {
        const C_W1 = { role: 'solo', mission: 'm1', step: 'w1' };
        const C_W2 = { role: 'solo', mission: 'm1', step: 'w2' };

        test('only the selected waypoint is highlighted, and it follows the selection', () => {
            fn_sync(C_W1);
            expect(fn_img(0).style.filter).toMatch(/drop-shadow/);
            expect(fn_img(1).style.filter).toBe('');
            fn_sync(C_W2);
            expect(fn_img(0).style.filter).toBe('');
            expect(fn_img(0).style.transform).toBe('');
            expect(fn_img(1).style.filter).toMatch(/drop-shadow/);
            fn_sync({ role: 'solo', mission: 'm1' });
            expect(fn_img(1).style.filter).toBe('');
        });

        test('a refresh rewrites the icon html and the highlight comes back', () => {
            fn_sync(C_W1);
            const c_before = fn_img(0);
            fn_sync(C_W1);
            expect(fn_img(0)).not.toBe(c_before);
            expect(fn_img(0).style.filter).toMatch(/drop-shadow/);
        });

        test('the highlight leaves the marker position alone', () => {
            fn_sync(C_W2);
            const c_before = fn_mark(0).getLatLng();
            fn_sync(C_W1);
            expect(fn_mark(0).getLatLng()).toEqual(c_before);
            expect(fn_img(0).style.transformOrigin).toBe('bottom center');
        });
    });
});

describe('op map editor — a touch on the map opens the Map tab (MP-0395)', () => {
    let m_map, m_box, m_touch, m_icon;
    const fn_at = (p_target, p_type, p_x = 10, p_y = 10) => {
        p_target.dispatchEvent(new MouseEvent(p_type, {
            bubbles: true, cancelable: true, button: 0, clientX: p_x, clientY: p_y,
        }));
    };

    beforeEach(() => {
        m_box = document.createElement('div');
        document.body.appendChild(m_box);
        m_map = L.map(m_box, { zoomAnimation: false, fadeAnimation: false }).setView([30, 31], 15);
        js_leafletmap.m_Map = m_map;
        js_leafletmap.m_isMapInit = true;
        js_leafletmap.m_pickCancel = null;
        m_icon = document.createElement('div');
        m_icon.className = 'leaflet-marker-icon';
        m_box.appendChild(m_icon);
        m_touch = jest.fn();
        js_opMapEditor.fn_setOnMapTouch(m_touch);
        js_opMapEditor.fn_attach();
    });

    afterEach(() => {
        js_opMapEditor.fn_detach();
        js_opMapEditor.fn_setOnMapTouch(null);
        js_opMapEditor.m_paramPick = null;
        m_map.remove();
        js_leafletmap.m_Map = null;
        js_leafletmap.m_isMapInit = false;
        js_leafletmap.m_pickCancel = null;
    });

    test('pressing a marker opens it straight away', () => {
        fn_at(m_icon, 'mousedown');
        expect(m_touch).toHaveBeenCalledTimes(1);
    });

    test('a click on the map opens it', () => {
        fn_at(m_box, 'mousedown');
        expect(m_touch).not.toHaveBeenCalled();
        fn_at(m_box, 'click');
        expect(m_touch).toHaveBeenCalledTimes(1);
    });

    test('a right click opens it', () => {
        fn_at(m_box, 'contextmenu');
        expect(m_touch).toHaveBeenCalledTimes(1);
    });

    test('a pan does not, even when it starts on a layer', () => {
        const c_path = document.createElement('div');
        c_path.className = 'leaflet-interactive';
        m_box.appendChild(c_path);
        fn_at(c_path, 'mousedown', 10, 10);
        fn_at(m_box, 'mouseup', 60, 40);
        fn_at(m_box, 'click', 60, 40);
        expect(m_touch).not.toHaveBeenCalled();
    });

    test("the map's own controls do not", () => {
        const c_zoom = m_box.querySelector('.leaflet-control-zoom');
        fn_at(c_zoom, 'mousedown');
        fn_at(c_zoom, 'click');
        expect(m_touch).not.toHaveBeenCalled();
    });

    test('a Library point or polygon pick keeps the tab', () => {
        js_leafletmap.m_pickCancel = () => {};
        fn_at(m_box, 'mousedown');
        fn_at(m_box, 'click');
        js_leafletmap.m_pickCancel = null;
        js_opMapEditor.m_paramPick = { cb: () => {} };
        fn_at(m_icon, 'mousedown');
        fn_at(m_box, 'click');
        expect(m_touch).not.toHaveBeenCalled();
    });

    test('detaching stops listening', () => {
        js_opMapEditor.fn_detach();
        fn_at(m_box, 'mousedown');
        fn_at(m_box, 'click');
        expect(m_touch).not.toHaveBeenCalled();
    });
});

describe('draft missions on the map', () => {
    test('the pattern layer gets the draft missions, so their lanes draw', () => {
        js_opStore.fn_dispatch({ type: 'load', op: {
            fileType: 'de_operation', schema: 'de.operation/2', op: 'draft_lanes',
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m1: { trigger: 'op.start', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }] } } },
        } });
        js_opStore.fn_dispatch({
            type: 'addMission', role: '_detached', id: 'd1',
            mission: { trigger: 'manual', end: 'rtl', steps: [
                { id: 'survey_1', pattern: 'survey', alt: 50, spacing: 40,
                    area: [[30, 31], [30.002, 31], [30.002, 31.002]] },
            ] },
        });
        js_patternLayer.fn_refresh.mockClear();
        const c_active = js_opMapEditor.m_active;
        const c_attached = js_opMapEditor.m_attached;
        js_opMapEditor.m_active = true;
        js_opMapEditor.m_attached = true;
        const c_spies = ['fn_syncMissions', 'fn_syncArea', 'fn_syncFences', 'fn_syncStatics',
            'fn_syncFindings', 'fn_syncPreview'].map((n) => jest.spyOn(js_opMapEditor, n).mockImplementation(() => {}));
        js_opMapEditor.fn_refresh();
        c_spies.forEach((c_s) => c_s.mockRestore());
        js_opMapEditor.m_active = c_active;
        js_opMapEditor.m_attached = c_attached;
        const c_op = js_patternLayer.fn_refresh.mock.calls[0][0];
        expect(c_op.missions._detached.d1.steps[0].id).toBe('survey_1');
        expect(js_opStore.fn_getSnapshot().op.missions._detached).toBeUndefined();
    });
});
