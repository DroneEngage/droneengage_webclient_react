/**
 * MP-0370 — Read FC on the Map panel: an armed read commits one addMission
 * into the selected role and reports skipped items in the diag line.
 */
/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssMapReadFc, fn_isReadFcDrone } from '../jsc_op_map_panel.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_opMapEditor } from '../../../../js/plan/js_op_map_editor.js';
import { js_eventEmitter } from '../../../../js/events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../../js/events/js_eventList.js';
import { useOpStore } from '../../../../js/hooks/useOpStore.js';
import { fn_do_modal_prompt } from '../../../../js/app/js_main.js';
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';
import { fn_fcItemsToMission } from '../../../../js/plan/js_plan_fc_import.js';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import * as M from '../../../../js/protocol/messages/js_andruavMessages.js';

window.IS_REACT_ACT_ENVIRONMENT = true;

const fn_mockUnit = (p_id, p_extra) => ({
    getPartyID: () => p_id, m_unitName: p_id, m_VehicleType: 2, m_defined: true, m_IsGCS: false,
    module_version: () => '', ...p_extra,
});
const mockUnit = fn_mockUnit('UAV_1');
const mockGcs = fn_mockUnit('GCS_1', { m_IsGCS: true });
const mockUnits = [mockUnit, mockGcs];
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_alert: jest.fn(), fn_do_modal_prompt: jest.fn(),
    fn_do_modal_confirmation: jest.fn(), fn_on_ready: jest.fn(),
    getVehicleIcon: () => '', fn_gotoUnit: jest.fn(),
}));
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: () => ({
        fn_getUnitValues: () => mockUnits, fn_getUnit: () => mockUnit,
        fn_getUnitsSorted: () => mockUnits, fn_getUnitsSortedBy_APID: () => mockUnits,
    }),
    fn_getAndruavFacade: () => null,
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: { API_requestWayPoints: jest.fn() },
}));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({
    js_opDeploy: { fn_requestQuickFly: jest.fn() },
}));
jest.mock('../../../../js/plan/js_opVerify.js', () => ({ js_opVerify: { fn_findings: () => [] } }));
jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null, m_isMapInit: false, fn_hideItem: () => {}, fn_showItem: () => {} },
}));
jest.mock('../../../../js/plan/js_pattern_layer.js', () => ({
    js_patternLayer: { fn_setActive: () => {}, fn_refresh: () => {}, fn_startDraw: () => {} },
}));
jest.mock('../../../../js/fleet/js_fleetRoster.js', () => ({ js_fleetRoster: {} }));

const OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 'fc',
    roles: { solo: { count: 1, vehicle: 'copter' } },
};
const WPS = [
    { m_Sequence: 0, waypointType: M.CONST_WayPoint_TYPE_WAYPOINTSTEP, Latitude: 1, Longitude: 2, Altitude: 0 },
    { m_Sequence: 1, waypointType: M.CONST_WayPoint_TYPE_TAKEOFF, Altitude: 20 },
    { m_Sequence: 2, waypointType: M.CONST_WayPoint_TYPE_WAYPOINTSTEP, Latitude: 30, Longitude: 31, Altitude: 40, m_frameType: 3 },
    { m_Sequence: 3, waypointType: M.CONST_WayPoint_TYPE_CAMERA_TRIGGER },
    { m_Sequence: 4, waypointType: M.CONST_WayPoint_TYPE_RTL },
];

function Host() {
    const c_state = useOpStore();
    return <ClssMapReadFc p_state={c_state} />;
}

let m_root = null;
function fn_render() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    m_root = createRoot(view);
    act(() => { m_root.render(<Host />); });
    return view;
}
const fn_btn = (view) => view.querySelector('[data-role="map-read-fc-btn"]');
const fn_reply = (p_event) => act(() => {
    js_eventEmitter.fn_dispatch(js_event.EE_msgFromUnit_WayPoints, p_event);
});

beforeEach(() => {
    js_opMapEditor.m_diag = null;
    js_opDeploy.fn_requestQuickFly.mockClear();
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: OP }); });
});
afterEach(() => {
    act(() => { m_root.unmount(); js_opStore.fn_dispatch({ type: 'reset' }); });
    document.body.innerHTML = '';
});

describe('Read FC on the Map panel', () => {
    test('the V1 dropdown lists drones only and starts on the first one', () => {
        const view = fn_render();
        const c_select = view.querySelector('[data-role="map-read-fc-unit"] select');
        expect([...c_select.options].map((o) => o.value)).toEqual(['UAV_1']);
        expect(c_select.value).toBe('UAV_1');
    });

    test('with no drones Read is disabled, and a drone that appears becomes the pick', () => {
        mockUnits.splice(0, 1);
        const view = fn_render();
        expect(fn_btn(view).disabled).toBe(true);
        mockUnits.unshift(mockUnit);
        act(() => { js_eventEmitter.fn_dispatch(js_event.EE_unitAdded, mockUnit); });
        expect(fn_btn(view).disabled).toBe(false);
        expect(view.querySelector('[data-role="map-read-fc-unit"] select').value).toBe('UAV_1');
    });

    test('ground stations, static units and undefined units are not drones', () => {
        expect(fn_isReadFcDrone(mockUnit)).toBe(true);
        expect(fn_isReadFcDrone(mockGcs)).toBe(false);
        expect(fn_isReadFcDrone(fn_mockUnit('X', { m_defined: false }))).toBe(false);
        expect(fn_isReadFcDrone(fn_mockUnit('X', { m_VehicleType: 0, m_modules: { has_fcb: false } }))).toBe(false);
    });

    test('an armed read commits one undoable addMission and reports skipped items', () => {
        const view = fn_render();
        fn_do_modal_prompt.mockImplementation((t, m, v, cb) => cb('fc_a'));
        act(() => { fn_btn(view).click(); });
        expect(AndruavClientFacade.API_requestWayPoints).toHaveBeenCalledWith(mockUnit, true);
        fn_reply({ partyID: 'UAV_1', wps: WPS });

        const c_m = js_opStore.fn_getSnapshot().op.missions.solo.fc_a;
        expect(c_m.steps.map((s) => s.nav)).toEqual(['takeoff', 'wp', 'rtl']);
        expect(c_m.trigger).toBe('op.start');
        expect(c_m.end).toBe('rtl');
        expect(js_opMapEditor.fn_diag().errors[0]).toContain('#3');

        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(js_opStore.fn_getSnapshot().op.missions?.solo?.fc_a).toBeUndefined();
    });

    test('a committed Read FC offers Fly this on the unit and it asks Deploy to pick it', () => {
        const view = fn_render();
        fn_do_modal_prompt.mockImplementation((t, m, v, cb) => cb('fc_a'));
        act(() => { fn_btn(view).click(); });
        fn_reply({ partyID: 'UAV_1', wps: WPS });

        const c_link = view.querySelector('[data-role="map-fly-this"]');
        expect(c_link).not.toBeNull();
        expect(c_link.textContent).toContain('UAV_1');
        act(() => { c_link.click(); });
        expect(js_opDeploy.fn_requestQuickFly).toHaveBeenCalledWith('UAV_1');
    });

    test('a reply with no read armed, or from another unit, is ignored', () => {
        const view = fn_render();
        fn_reply({ partyID: 'UAV_1', wps: WPS });
        expect(fn_do_modal_prompt).not.toHaveBeenCalled();
        act(() => { fn_btn(view).click(); });
        fn_reply({ partyID: 'UAV_2', wps: WPS });
        expect(fn_do_modal_prompt).not.toHaveBeenCalled();
    });

    test('timeout and an empty mission show the note states', () => {
        const view = fn_render();
        act(() => { fn_btn(view).click(); });
        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_wpReadStatus,
                { partyID: 'UAV_1', state: { phase: 'timeout' } });
        });
        expect(view.querySelector('[data-role="map-read-fc-note"]').textContent).toContain('no reply');
        fn_reply({ partyID: 'UAV_1', wps: [] });
        expect(view.querySelector('[data-role="map-read-fc-note"]').textContent).toContain('no waypoints');
    });

    test('fn_fcItemsToMission maps a non-first mission to a manual trigger', () => {
        const c_m = fn_fcItemsToMission(
            [{ lat: 1, lng: 2, alt: 30, missionType: M.CONST_WayPoint_TYPE_WAYPOINTSTEP, frameType: 0 }], false);
        expect(c_m.trigger).toBe('manual');
        expect(c_m.end).toBe('hold');
        expect(c_m.steps[0]).toMatchObject({ nav: 'wp', frame: 'abs', pos: [1, 2, 30] });
    });
});
