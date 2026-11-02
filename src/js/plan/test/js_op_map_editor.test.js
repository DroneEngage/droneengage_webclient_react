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
import { js_mapmission_planmanager } from '../js_mapmissionPlanManager.js';
import { js_leafletmap } from '../../maps/js_leafletmap.js';
import { js_opMapEditor } from '../js_op_map_editor.js';
import { js_opStore } from '../../core/mission/workspace/opStore';
import '../../i18n.js';

jest.mock('../js_mapmissionPlanManager.js', () => ({
    js_mapmission_planmanager: {
        fn_getPlans: jest.fn(() => []),
        fn_getFences: jest.fn(() => []),
    },
}));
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

function fn_plan(p_over) {
    return {
        m_role: 'solo',
        m_opMission: 'm1',
        m_opMissionSig: 'sig',
        m_opMissionDocSig: JSON.stringify(OP.missions.solo.m1),
        m_all_mission_items_shaps: [{}],
        fn_exportToDE_V1: () => 'sig',
        ...p_over,
    };
}

describe('op map editor — mirrored-mission suppression', () => {
    test('a buffer synced with the mission suppresses its projection', () => {
        js_mapmission_planmanager.fn_getPlans.mockReturnValue([fn_plan()]);
        expect(js_opMapEditor.fn_planShowsMission(OP, 'solo', 'm1')).toBe(true);
    });

    test('no plan, other missions and empty buffers project normally', () => {
        js_mapmission_planmanager.fn_getPlans.mockReturnValue([]);
        expect(js_opMapEditor.fn_planShowsMission(OP, 'solo', 'm1')).toBe(false);

        js_mapmission_planmanager.fn_getPlans.mockReturnValue([fn_plan()]);
        expect(js_opMapEditor.fn_planShowsMission(OP, 'solo', 'm2')).toBe(false);
        expect(js_opMapEditor.fn_planShowsMission(OP, 'solo', 'm9')).toBe(false);

        js_mapmission_planmanager.fn_getPlans.mockReturnValue([
            fn_plan({ m_all_mission_items_shaps: [] }),
        ]);
        expect(js_opMapEditor.fn_planShowsMission(OP, 'solo', 'm1')).toBe(false);
    });

    test('a buffer edited since the sync lets the projection draw again', () => {
        js_mapmission_planmanager.fn_getPlans.mockReturnValue([
            fn_plan({ fn_exportToDE_V1: () => 'edited' }),
        ]);
        expect(js_opMapEditor.fn_planShowsMission(OP, 'solo', 'm1')).toBe(false);
    });

    test('a mission changed store-side since the sync projects again', () => {
        js_mapmission_planmanager.fn_getPlans.mockReturnValue([
            fn_plan({ m_opMissionDocSig: '{"stale":true}' }),
        ]);
        expect(js_opMapEditor.fn_planShowsMission(OP, 'solo', 'm1')).toBe(false);
    });

    test('an un-synced buffer (no sigs) never suppresses', () => {
        js_mapmission_planmanager.fn_getPlans.mockReturnValue([
            fn_plan({ m_opMissionSig: null, m_opMissionDocSig: null }),
        ]);
        expect(js_opMapEditor.fn_planShowsMission(OP, 'solo', 'm1')).toBe(false);
    });
});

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

    test('a polygon commits one fence and opens its menu', () => {
        fn_load({ ...c_base, roles: { solo: { count: 1, vehicle: 'copter' } } });
        js_opMapEditor.fn_onToolbarDraw({ ...fn_poly(), getBounds: () => ({ getCenter: () => ({ lat: 30, lng: 31 }) }) });
        expect(fn_snap().op.fences).toHaveLength(1);
        expect(fn_snap().op.fences[0].shape).toBe('polygon');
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

describe('op map editor — classic-shape-backed fence suppression', () => {
    const FENCE = { id: 'fence_a', shape: 'polygon', keep: 'inside', hard: false, points: [[30, 31], [30.001, 31], [30.001, 31.001]] };
    const OP_F = { ...OP, fences: [FENCE] };
    const fn_shape = (p_over) => ({
        m_opFenceId: 'fence_a',
        m_opFenceDocSig: JSON.stringify(FENCE),
        ...p_over,
    });

    test('a shape linked to the fence suppresses its projection', () => {
        js_mapmission_planmanager.fn_getFences.mockReturnValue([fn_shape()]);
        expect(js_opMapEditor.fn_shapeBacksFence(OP_F, 'fence_a')).toBe(true);
    });

    test('no shape, a stale doc sig, or an unlinked shape projects normally', () => {
        js_mapmission_planmanager.fn_getFences.mockReturnValue([]);
        expect(js_opMapEditor.fn_shapeBacksFence(OP_F, 'fence_a')).toBe(false);

        js_mapmission_planmanager.fn_getFences.mockReturnValue([
            fn_shape({ m_opFenceDocSig: '{"stale":true}' }),
        ]);
        expect(js_opMapEditor.fn_shapeBacksFence(OP_F, 'fence_a')).toBe(false);

        js_mapmission_planmanager.fn_getFences.mockReturnValue([
            fn_shape({ m_opFenceId: 'other' }),
        ]);
        expect(js_opMapEditor.fn_shapeBacksFence(OP_F, 'fence_a')).toBe(false);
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
