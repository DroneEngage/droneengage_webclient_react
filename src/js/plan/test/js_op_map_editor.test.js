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
import { js_opMapEditor } from '../js_op_map_editor.js';

jest.mock('../js_mapmissionPlanManager.js', () => ({
    js_mapmission_planmanager: { fn_getPlans: jest.fn(() => []) },
}));
jest.mock('../../maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null, fn_hideItem: jest.fn(), fn_showItem: jest.fn() },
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
