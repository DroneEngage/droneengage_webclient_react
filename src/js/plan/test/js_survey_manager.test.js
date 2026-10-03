// jest.mock calls below are hoisted above these imports by babel-jest.
import { js_surveyManager } from '../js_survey_manager.js';
import { js_mapmission_planmanager } from '../js_mapmissionPlanManager.js';
import { ClssAndruavMissionPlan } from '../js_plan_mission.js';
import { js_leafletmap } from '../../maps/js_leafletmap.js';

// Map layer stub: a marker only needs a position for path drawing.
jest.mock('../../maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        m_Map: null,
        // plain functions: CRA's resetMocks would wipe jest.fn implementations
        fn_addMarkerManually: (loc) => ({ _ll: { lat: loc[0], lng: loc[1] }, getLatLng() { return this._ll; } }),
        fn_createBootStrapIcon: () => {},
        fn_changeBootStrapIconColor: () => {},
        fn_hideItem: () => {},
        fn_DrawPath: () => ({}),
    },
}));
jest.mock('../../state/session.js', () => ({}));
jest.mock('../../app/dialogService.js', () => ({
    js_dialogs: { fn_showSurveyDialog: jest.fn() },
    fn_closeDialogIfActive: jest.fn(),
}));
jest.mock('../js_mapmissionPlanManager.js', () => ({
    js_mapmission_planmanager: { fn_getCurrentMission: jest.fn() },
}));

const c_box = [
    { lat: 24.7, lng: 46.7 },
    { lat: 24.70179, lng: 46.7 },
    { lat: 24.70179, lng: 46.70098 },
    { lat: 24.7, lng: 46.70098 },
];

function fn_border(p_ring) {
    return { options: { de_survey: true }, v_ring: p_ring, getLatLngs() { return [this.v_ring]; } };
}

function fn_manualMarker(p_mission, lat, lng) {
    p_mission.fn_insertMarkers(-1, [{
        marker: js_leafletmap.fn_addMarkerManually([lat, lng]),
        item: { alt: 30, m_missionType: 16 },
    }]);
}

describe('js_surveyManager.fn_apply', () => {
    let v_mission;
    beforeEach(() => {
        v_mission = new ClssAndruavMissionPlan(1, '#ff0000');
        js_mapmission_planmanager.fn_getCurrentMission = jest.fn();
        js_mapmission_planmanager.fn_getCurrentMission.mockReturnValue(v_mission);
    });

    test('appends zigzag waypoints to the current plan with the chosen params', () => {
        fn_manualMarker(v_mission, 24.69, 46.69);
        const c_layer = fn_border(c_box);
        const r = js_surveyManager.fn_apply(c_layer, { spacing: 20, alt: 55, speedRequired: true, speed: 8 }, 'append');
        expect(r.error).toBeNull();
        expect(r.count).toBe(10);
        const c_items = v_mission.m_all_mission_items_shaps;
        expect(c_items).toHaveLength(11);
        expect(c_items.map((m) => m.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
        expect(c_items[1].m_missionItem.alt).toBe(55);
        expect(c_items[1].m_missionItem.m_speedRequired).toBe(true);
        expect(c_items[1].m_missionItem.speed).toBe(8);
        expect(c_layer.m_survey.markers).toHaveLength(10);
    });

    test('regenerate replaces this border\'s waypoints in place', () => {
        fn_manualMarker(v_mission, 24.69, 46.69);
        const c_layer = fn_border(c_box);
        js_surveyManager.fn_apply(c_layer, { spacing: 20 }, 'append');
        fn_manualMarker(v_mission, 24.71, 46.71); // item after the survey

        const r = js_surveyManager.fn_apply(c_layer, { spacing: 50 }, 'regenerate');
        expect(r.error).toBeNull();
        const c_items = v_mission.m_all_mission_items_shaps;
        // 1 before + 2 lines x 2 points + 1 after
        expect(c_items).toHaveLength(1 + r.count + 1);
        expect(c_items[0].getLatLng().lat).toBe(24.69);
        expect(c_items[c_items.length - 1].getLatLng().lat).toBe(24.71);
        expect(c_items.slice(1, -1)).toEqual(c_layer.m_survey.markers);
    });

    test('replace_all clears the plan first', () => {
        fn_manualMarker(v_mission, 24.69, 46.69);
        const r = js_surveyManager.fn_apply(fn_border(c_box), { spacing: 20 }, 'replace_all');
        expect(v_mission.m_all_mission_items_shaps).toHaveLength(r.count);
    });

    test('reports an error without a plan', () => {
        js_mapmission_planmanager.fn_getCurrentMission.mockReturnValue(null);
        const r = js_surveyManager.fn_apply(fn_border(c_box), { spacing: 20 }, 'append');
        expect(r.count).toBe(0);
        expect(r.error).toMatch(/plan/i);
    });

    test('circle borders are approximated', () => {
        const c_circle = { options: {}, getRadius: () => 100, getLatLng: () => ({ lat: 24.7, lng: 46.7 }) };
        expect(js_surveyManager.fn_getBorder(c_circle)).toHaveLength(36);
        expect(js_surveyManager.fn_isSurveyBorder(c_circle)).toBe(false);
    });
});

describe('ClssAndruavMissionPlan.fn_loadFCItems', () => {
    test('FC read-back items become ordered markers with their type, alt and frame', () => {
        const c_mission = new ClssAndruavMissionPlan(2, '#00ff00');
        c_mission.fn_loadFCItems([
            { lat: 24.71, lng: 46.71, alt: 20, missionType: 22, frameType: 3 },
            { lat: 24.72, lng: 46.72, alt: 40, missionType: 16, frameType: 10 },
        ]);
        const c_items = c_mission.m_all_mission_items_shaps;
        expect(c_items.map((m) => m.order)).toEqual([1, 2]);
        expect(c_items[0].m_missionItem).toMatchObject({ alt: 20, m_missionType: 22, m_frameType: 3 });
        expect(c_items[1].m_missionItem).toMatchObject({ alt: 40, m_missionType: 16, m_frameType: 10 });
        expect(c_items[1].getLatLng()).toEqual({ lat: 24.72, lng: 46.72 });
    });
});
