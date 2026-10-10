/**
 * Op:CloudSave reply handling — a save is only reported as done when the
 * storage server confirms it stored kind 'de_operation'. An older storage
 * server (pre P1F-01) ignores kind and files the op as a v1 plan: that must
 * surface as an error, not a silent "saved".
 */
/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import * as js_session from '../../../../js/state/session.js';
import fixtureA from '../../../../js/plan/test/__fixtures__/de_v1_A_legacy.json';
import { fn_do_modal_alert, fn_do_modal_confirmation, fn_do_modal_apply_all, fn_do_modal_class_pick } from '../../../../js/app/js_main.js';
import { ClssOperationPanel } from '../jsc_ctrl_operation_panel.jsx';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';
import { js_wpReadStatus } from '../../../../js/services/waypoint/waypointReadStatus.js';
import { js_eventEmitter } from '../../../../js/events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../../js/events/js_eventList.js';

jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_alert: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
    fn_do_modal_cloud_missions: jest.fn(),
    fn_do_modal_apply_all: jest.fn(),
    fn_do_modal_class_pick: jest.fn(),
}));

jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: { API_uploadDEPackage: jest.fn(), API_saveMission: jest.fn(), API_requestWayPoints: jest.fn() },
}));
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavFacade: jest.fn(),
    fn_getAndruavUnitList: jest.fn(),
}));
jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null, fn_pickMapPoint: jest.fn() },
}));

function makePanel() {
    const panel = new ClssOperationPanel({ p_mission: null, m_selected_unit: null });
    panel.setState = function (s) { this.state = { ...this.state, ...s }; };
    panel.m_cloudSaveRq = 'rq1';
    return panel;
}

describe('Op:CloudSave reply', () => {
    beforeEach(() => { fn_do_modal_alert.mockClear(); js_operation.m_cloudId = null; });

    test('kind de_operation confirmed -> saved, cloud id kept', () => {
        const p = makePanel();
        p.fn_onMissionSaved({ s: 'OK:save', missionId: 'm-1', version: 2, kind: 'de_operation', rq: 'rq1' });
        expect(fn_do_modal_alert).not.toHaveBeenCalled();
        expect(js_operation.m_cloudId).toBe('m-1');
        expect(p.state.m_cloudNote).toBe("saved 'm-1' v2");
    });

    test('outdated comm server bare "Done" -> kind not confirmed warning', () => {
        const p = makePanel();
        p.fn_onMissionSaved('Done');
        expect(fn_do_modal_alert).toHaveBeenCalledTimes(1);
        expect(fn_do_modal_alert.mock.calls[0][1]).toMatch(/did not confirm/);
        expect(p.state.m_cloudNote).toMatch(/kind NOT confirmed/);
    });

    test('reply without kind (outdated storage) -> saved, id kept, kind not confirmed', () => {
        const p = makePanel();
        p.fn_onMissionSaved({ s: 'OK:save', missionId: 'm-2', rq: 'rq1' });
        expect(fn_do_modal_alert).toHaveBeenCalledTimes(1);
        expect(js_operation.m_cloudId).toBe('m-2');
        expect(p.state.m_cloudNote).toMatch(/kind NOT confirmed/);
    });

    test('reply with another kind -> error, row not adopted', () => {
        const p = makePanel();
        p.fn_onMissionSaved({ s: 'OK:save', missionId: 'm-3', kind: 'de_plan', rq: 'rq1' });
        expect(fn_do_modal_alert.mock.calls[0][1]).toMatch(/stored this as kind 'de_plan'/);
        expect(js_operation.m_cloudId).toBeNull();
        expect(p.state.m_cloudNote).toMatch(/NOT saved as an operation/);
    });

    test('server error text is shown', () => {
        const p = makePanel();
        p.fn_onMissionSaved({ s: 'ERROR:unknown mission kind', rq: 'rq1' });
        expect(fn_do_modal_alert.mock.calls[0][1]).toBe('unknown mission kind');
    });
});

describe('Missions list (several named missions in one operation)', () => {
    let container; let root;
    const fakeMap = {
        m_all_mission_items_shaps: [1, 2, 3],
        fn_exportToDE_V1: () => JSON.stringify(fixtureA),
        fn_deleteAll: jest.fn(), fn_importAsDE_V1: jest.fn(), fn_updatePath: jest.fn(),
    };
    beforeEach(() => {
        js_operation.fn_clear();
        js_session.fn_getAndruavUnitList.mockReturnValue({ fn_getUnit: () => null });
        fn_do_modal_alert.mockClear();
        fn_do_modal_confirmation.mockImplementation((t, m, cb) => cb(true));
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });
    afterEach(() => { act(() => root.unmount()); document.body.removeChild(container); });

    const render = () => act(() => { root.render(<ClssOperationPanel p_mission={fakeMap} m_selected_unit={null} />); });
    const typeName = (v) => {
        const inp = container.querySelector('input[data-role="new-mission"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        act(() => { setter.call(inp, v); inp.dispatchEvent(new Event('input', { bubbles: true })); });
    };
    const addBtn = () => container.querySelector('button[data-role="add-mission"]');

    test('Add from map builds the operation mission by mission, each with its own name', () => {
        render();
        typeName('search');
        act(() => { addBtn().click(); });
        typeName('orbit');
        act(() => { addBtn().click(); });
        const rows = [...container.querySelectorAll('[data-mission]')].map((r) => r.getAttribute('data-mission'));
        expect(rows).toEqual(['search', 'orbit']);
        const trig = [...container.querySelectorAll('select[data-role="trigger"]')].map((sel) => sel.value);
        expect(trig).toEqual(['op.start', 'manual']);   // first starts with the run
    });

    test('Add from map without a name asks for one', () => {
        render();
        act(() => { addBtn().click(); });
        expect(fn_do_modal_alert.mock.calls[0][1]).toMatch(/name/);
        expect(js_operation.m_operation).toBeNull();
    });

    test('choosing "start with the run" on another mission moves it there', () => {
        js_operation.fn_importMissionIntoOperation(fakeMap, null, 'solo', 'search');
        js_operation.fn_importMissionIntoOperation(fakeMap, null, 'solo', 'orbit');
        render();
        const sel = container.querySelector('[data-mission="orbit"] select[data-role="trigger"]');
        act(() => { sel.value = 'op.start'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
        expect(js_operation.fn_missionList('solo').map((m) => m.trigger)).toEqual(['manual', 'op.start']);
    });

    test('Map opens that one mission in the editor', () => {
        js_operation.fn_importMissionIntoOperation(fakeMap, null, 'solo', 'search');
        js_operation.fn_importMissionIntoOperation(fakeMap, null, 'solo', 'orbit');
        render();
        const btn = container.querySelector('[data-mission="orbit"] [data-role="open-map"]');
        act(() => { btn.click(); });
        expect(fakeMap.fn_deleteAll).toHaveBeenCalled();
        expect(fakeMap.fn_importAsDE_V1.mock.calls.at(-1)[1].fileType).toBe('de_plan');
    });

    const btn = (label) => [...container.querySelectorAll('button')].find((b) => b.textContent === label);
    const mapLine = () => container.querySelector('[data-role="map-state"]').textContent;

    test('Clear map wipes only the map editor, never the operation', () => {
        render();
        typeName('search');
        act(() => { addBtn().click(); });
        expect(mapLine()).toMatch(/shows mission 'search'/);
        fakeMap.fn_deleteAll.mockClear();
        act(() => { btn('Clear map').click(); });
        expect(fakeMap.fn_deleteAll).toHaveBeenCalledTimes(1);
        expect(fn_do_modal_confirmation).not.toHaveBeenCalledWith('Clear Map', expect.anything(), expect.anything(), expect.anything(), expect.anything());
        expect(Object.keys(js_operation.m_operation.missions.solo)).toEqual(['search']);
    });

    test('a drawn plan not added yet is reported and Clear map asks first', () => {
        render();
        expect(mapLine()).toMatch(/new plan \(3 waypoint\(s\)\) not in the operation/);
        fn_do_modal_confirmation.mockClear();
        act(() => { btn('Clear map').click(); });
        expect(fn_do_modal_confirmation.mock.calls[0][0]).toBe('Clear Map');
    });

    test('the mission slot box and Op:Import are gone - missions are named only in the Missions box', () => {
        render();
        expect(container.querySelector('input[placeholder="mission slot"]')).toBeNull();
        expect(btn('Op:Import')).toBeUndefined();
    });

    test('rows show which missions are on the unit and unit-only missions are listed', () => {
        const c_unit = { m_Supervisor: { eng: 'v2', missions: ['search', 'xzzxx'] } };
        js_session.fn_getAndruavUnitList.mockReturnValue({ fn_getUnit: () => c_unit });
        js_operation.fn_importMissionIntoOperation(fakeMap, null, 'solo', 'search');
        js_operation.fn_importMissionIntoOperation(fakeMap, null, 'solo', 'orbit');
        render();
        const c_state = (id) => container.querySelector(`[data-mission="${id}"] [data-role="unit-state"]`).textContent;
        expect(c_state('search')).toBe('on unit');
        expect(c_state('orbit')).toBe('not uploaded');
        expect(container.querySelector('[data-role="unit-only"]').textContent).toMatch(/xzzxx/);
    });

    test('Clear map sits next to RESET and Apply All is in the toolbar', () => {
        render();
        const c_bar = container.querySelector('#op_btn_reset').parentElement;
        const c_labels = [...c_bar.querySelectorAll('button')].map((b) => b.textContent);
        expect(c_labels.indexOf('Clear map')).toBe(c_labels.indexOf('RESET') + 1);
        act(() => { btn('Apply All').click(); });
        expect(fn_do_modal_apply_all).toHaveBeenCalledWith(fakeMap);
    });

    test('each tab is one role: a new tab does not show the other tab\'s missions', () => {
        const c_tab1 = { ...fakeMap, m_role: 'scout' };
        const c_tab2 = { ...fakeMap, m_role: 'striker' };
        js_operation.fn_importMissionIntoOperation(c_tab1, null, 'scout', 'search');
        js_operation.fn_importMissionIntoOperation(c_tab1, null, 'scout', 'orbit');
        act(() => { root.render(<ClssOperationPanel p_mission={c_tab2} m_selected_unit={null} />); });
        expect(container.querySelectorAll('[data-mission]').length).toBe(0);
        expect(container.querySelector('[data-role="role-name"]').textContent).toBe('striker');

        // adding from this tab puts the mission under this tab's role, starting with the run
        typeName('attack');
        act(() => { addBtn().click(); });
        expect(js_operation.fn_missionList('striker').map((m) => [m.id, m.trigger])).toEqual([['attack', 'op.start']]);
        expect(js_operation.fn_missionList('scout').map((m) => m.id)).toEqual(['search', 'orbit']);
        expect([...container.querySelectorAll('[data-mission]')].map((r) => r.getAttribute('data-mission'))).toEqual(['attack']);
    });
});

describe('action inspector (TASK-P3-04)', () => {
    let container; let root;
    const fakeMap = { m_all_mission_items_shaps: [], m_role: 'solo', m_opMission: '' };
    const c_caps = {
        caps: {
            camera: {
                ch: 'h1', module: 'cap_camera', ver: '1.0',
                advert: {
                    schema: 'de.cap/1', ns: 'camera', module: 'cap_camera', ver: '1.0',
                    actions: {
                        capture: {
                            params: {
                                count: { type: 'int', min: 1, max: 100 },
                                interval_ms: { type: 'int', min: 0, default: 0 },
                            },
                        },
                    },
                },
            },
            telemetry: { src: 'bridge', actions: ['pause', 'resume'] },
        },
        state: {}, t: 1,
    };
    const c_unit = { m_unitName: 'cam1', m_VehicleType: 2, m_Capabilities: c_caps, m_Supervisor: null };
    const c_op = {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'inspect',
        roles: { solo: { count: 1, vehicle: 'copter', requires: ['camera', 'telemetry'] } },
        missions: {
            solo: {
                main: {
                    trigger: 'op.start', end: 'hold',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        {
                            id: 'w', nav: 'wp', pos: [30.1, 31.1, 50],
                            actions: [
                                { on: 'reached', do: 'camera.capture', with: { count: 500 } },
                                { on: 'start', do: 'telemetry.pause' },
                                { on: 'reached', do: 'sdr.scan', with: { f_start: 800, f_end: 900 } },
                            ],
                        },
                        { id: 'r', nav: 'rtl' },
                    ],
                },
            },
        },
    };
    beforeEach(() => {
        js_operation.fn_clear();
        js_session.fn_getAndruavUnitList.mockReturnValue({ fn_getUnit: () => c_unit });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        js_operation.fn_loadFromText(JSON.stringify(c_op));
    });
    afterEach(() => { act(() => root.unmount()); document.body.removeChild(container); });

    const render = (party) => act(() => {
        root.render(<ClssOperationPanel p_mission={fakeMap} m_selected_unit={party === undefined ? 'U1' : party} />);
    });

    test('rows show status, bridge badge and the unit registry source', () => {
        render();
        const rows = [...container.querySelectorAll('[data-role="action-row"]')];
        expect(rows.length).toBe(3);
        expect(container.querySelector('[data-role="registry-source"]').textContent).toBe('validated against: cam1');
        // count 500 > advert max 100 -> error icon; telemetry.pause -> ok + via bridge;
        // sdr.scan is not advertised -> "not on this unit"
        expect(rows[0].querySelector('[data-role="status"]').className).toContain('bg-danger');
        expect(rows[1].querySelector('[data-role="status"]').className).toContain('bg-success');
        expect(rows[1].querySelector('[data-role="via-bridge"]')).not.toBeNull();
        expect(rows[2].querySelector('[data-role="status"]').title).toBe('not on this unit');
    });

    test('no drone -> stub source and untyped fields', () => {
        js_session.fn_getAndruavUnitList.mockReturnValue({ fn_getUnit: () => null });
        render(null);
        expect(container.querySelector('[data-role="registry-source"]').textContent).toContain('stub');
        const btn = [...container.querySelectorAll('[data-role="action-row"] button')][2];   // sdr.scan
        act(() => { btn.click(); });
        const input = container.querySelector('[data-role="param-f_start"]');
        expect(input.type).toBe('text');   // untyped stub hint
    });

    test('editing `with` in the form updates the op and recompiles', () => {
        render();
        const btn = container.querySelector('[data-role="action-row"] button');
        act(() => { btn.click(); });
        const input = container.querySelector('[data-role="param-count"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        act(() => { setter.call(input, '3'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        const c_actRow = js_operation.m_operation.missions.solo.main.steps[1].actions[0];
        expect(c_actRow.with).toEqual({ count: 3 });
        // recompile ran against the unit registry; the error icon cleared
        expect(js_operation.m_compileResult).not.toBeNull();
        expect(js_operation.m_compileResult.registry_source).toBe('unit');
        const row = container.querySelector('[data-role="action-row"] [data-role="status"]');
        expect(row.className).toContain('bg-success');
    });

    test('an action the unit does not advertise shows "not on this unit"', () => {
        render();
        const rows = [...container.querySelectorAll('[data-role="action-row"]')];
        expect(rows[2].getAttribute('data-action')).toBe('sdr.scan');
        expect(rows[2].querySelector('[data-role="status"]').title).toBe('not on this unit');
    });
});


describe('Read FC (mission uploaded by another GCS -> map -> v2 mission)', () => {
    const c_unit = { m_unitName: 'drone1', getPartyID: () => 'P1', m_VehicleType: 0 };
    let v_plan;
    const makeReadPanel = () => {
        v_plan = {
            m_all_mission_items_shaps: [],
            fn_deleteAll: jest.fn(),
            fn_loadFCItems: jest.fn(),
            fn_exportToDE_V1: () => '{}',
        };
        const panel = new ClssOperationPanel({ p_mission: v_plan, m_selected_unit: 'P1' });
        panel.setState = function (s) { this.state = { ...this.state, ...s }; };
        return panel;
    };
    const c_wps = [
        { waypointType: 16, m_Sequence: 0, Latitude: 24.7, Longitude: 46.7, Altitude: 600 },   // home
        { waypointType: 22, m_Sequence: 1, Altitude: 20 },
        { waypointType: 16, m_Sequence: 2, Latitude: 24.71, Longitude: 46.71, Altitude: 40 },
        { waypointType: 206, m_Sequence: 3 },
        { waypointType: 20, m_Sequence: 4 },
    ];

    // the unmounted panel has no EventBridge - forward the shared
    // read-status events the way the mounted component would see them
    const c_forward = {};
    const wireStatus = (p) =>
        js_eventEmitter.fn_subscribe(js_event.EE_wpReadStatus, c_forward, (p_l, p_d) => p.fn_onWpReadStatus(p_d));

    beforeEach(() => {
        jest.useFakeTimers();
        js_wpReadStatus.fn_clearAll();
        js_session.fn_getAndruavUnitList.mockReturnValue({ fn_getUnit: () => c_unit });
        fn_do_modal_alert.mockClear();
        // the real facade begins the shared read state on an FCB request
        AndruavClientFacade.API_requestWayPoints = jest.fn((p_unit, p_fcb) => {
            if (p_fcb === true) js_wpReadStatus.fn_begin(p_unit.getPartyID());
        });
    });
    afterEach(() => {
        js_eventEmitter.fn_unsubscribe(js_event.EE_wpReadStatus, c_forward);
        js_wpReadStatus.fn_clearAll();
        jest.useRealTimers();
    });

    test('asks the unit to reload from the FC and loads its report onto the map', () => {
        const p = makeReadPanel();
        p.fn_onReadFC();
        expect(AndruavClientFacade.API_requestWayPoints).toHaveBeenCalledWith(c_unit, true);

        // another unit / a preview is not our answer
        p.fn_onUnitWayPoints({ partyID: 'P2', wps: c_wps, preview: false });
        p.fn_onUnitWayPoints({ partyID: 'P1', wps: c_wps, preview: true });
        expect(v_plan.fn_loadFCItems).not.toHaveBeenCalled();

        p.fn_onUnitWayPoints({ partyID: 'P1', wps: c_wps, preview: false });
        expect(v_plan.fn_deleteAll).toHaveBeenCalled();
        const c_items = v_plan.fn_loadFCItems.mock.calls[0][0];
        expect(c_items.map((i) => i.missionType)).toEqual([22, 16, 20]);
        expect(p.state.m_fcNote.text).toMatch(/3 item\(s\) loaded.*Skipped 1/);
        expect(p.state.m_newMission).toBe('fc_mission');
        expect(p.m_fcRead).toBeNull();

        // a later unsolicited report does not replace the map again
        p.fn_onUnitWayPoints({ partyID: 'P1', wps: c_wps, preview: false });
        expect(v_plan.fn_loadFCItems).toHaveBeenCalledTimes(1);
    });

    test('no reply -> timeout note; late mission still loads', () => {
        const p = makeReadPanel();
        wireStatus(p);
        p.fn_onReadFC();
        // the shared service's 10 s inactivity watchdog fires (legacy
        // de_mavlink sends no progress frames)
        jest.advanceTimersByTime(11000);
        expect(p.state.m_fcNote.cls).toBe('text-danger');
        // m_fcRead stays armed: data that arrives late still draws
        p.fn_onUnitWayPoints({ partyID: 'P1', wps: c_wps, preview: false });
        expect(v_plan.fn_loadFCItems).toHaveBeenCalled();
        expect(p.m_fcRead).toBeNull();
    });

    test('progress keeps arriving -> no "no mission" note past the old 20 s deadline', () => {
        const p = makeReadPanel();
        wireStatus(p);
        p.fn_onReadFC();
        // a 1000-item read streams ~1 Hz progress, slower than 20 s overall
        for (let i = 1; i <= 10; i++) {
            jest.advanceTimersByTime(3000);
            js_wpReadStatus.fn_onProgress('P1', 'read', i * 100, 1000);
        }
        // 30 s elapsed and the read is still tracked as active
        expect(p.m_fcRead).not.toBeNull();
        expect(p.state.m_fcNote.cls).toBe('text-info');
        expect(p.state.m_fcNote.text).toContain('Reading FC mission: 1000/1000');
    });

    test('no drone selected -> alert, nothing requested', () => {
        js_session.fn_getAndruavUnitList.mockReturnValue({ fn_getUnit: () => null });
        makeReadPanel().fn_onReadFC();
        expect(fn_do_modal_alert).toHaveBeenCalled();
        expect(AndruavClientFacade.API_requestWayPoints).not.toHaveBeenCalled();
    });
});


describe('vehicle-class binding (SU-01)', () => {
    // a static unit's op: sensor mission only (a do step — no nav lane)
    const c_op = {
        fileType: 'de_operation', schema: 'de.operation/2', op: 't',
        roles: { solo: { count: 1, vehicle: 'static' } },
        events: {},
        missions: {
            solo: {
                watch: {
                    trigger: 'op.start', end: 'hold',
                    steps: [{ id: 'a', do: 'camera.capture' }],
                },
            },
        },
    };
    // a hybrid op: the sensor mission plus a flight one (for the map-open tests)
    const c_op_fly = {
        ...c_op,
        missions: {
            solo: {
                ...c_op.missions.solo,
                fly: {
                    trigger: 'manual', end: 'hold',
                    steps: [{ id: 't', nav: 'takeoff', alt: 10 }],
                },
            },
        },
    };
    const make = (unit) => {
        js_session.fn_getAndruavUnitList.mockReturnValue({ fn_getUnit: () => unit });
        const p = new ClssOperationPanel({ p_mission: { m_role: 'solo' }, m_selected_unit: 'U1' });
        p.setState = function (s) { this.state = { ...this.state, ...s }; };
        return p;
    };

    beforeEach(() => {
        js_operation.fn_clear();
        js_operation.fn_loadFromText(JSON.stringify(c_op));
        fn_do_modal_alert.mockClear();
        fn_do_modal_class_pick.mockClear();
        fn_do_modal_class_pick.mockImplementation(() => { });
    });

    test('a GIMBAL unit compiles with the static binding -> de.package/2.1, empty FC tables', () => {
        const p = make({ m_unitName: 'mast', m_VehicleType: 15 });
        p.fn_onCompile();
        const res = js_operation.m_compileResult;
        expect(res.ok).toBe(true);
        expect(res.package.vehicle.type).toBe('static');
        expect(res.package.schema).toBe('de.package/2.1');
        expect(res.package.fc_items).toEqual([]);
        expect(res.package.manifest).toEqual([]);
    });

    test('an UNKNOWN unit opens the class modal — never silently copter (SU-05)', () => {
        const p = make({ m_unitName: 'brick', m_VehicleType: 0 });
        p.fn_onCompile();
        expect(fn_do_modal_class_pick).toHaveBeenCalled();
        // the modal always offers Static (no FC)
        const c_opts = fn_do_modal_class_pick.mock.calls[0][2];
        expect(c_opts.some((o) => o.id === 'static')).toBe(true);
        // no pick yet -> nothing compiled
        expect(js_operation.m_compileResult).toBeNull();
    });

    test('picking Static (no FC) in the class modal binds an UNKNOWN unit (SU-05)', () => {
        const p = make({ m_unitName: 'brick', m_VehicleType: 0 });
        fn_do_modal_class_pick.mockImplementation((t, m, o, s, cb) => cb('static'));
        p.fn_onCompile();
        const res = js_operation.m_compileResult;
        expect(res.ok).toBe(true);
        expect(res.package.vehicle.type).toBe('static');
        expect(res.package.schema).toBe('de.package/2.1');
        // the pick stays on the tab so upload/display use it too
        expect(p.props.p_mission.m_vehicleClass).toBe('static');
        expect(p.fn_isStaticTab()).toBe(true);
    });

    test('opening a sensor mission is refused — it has no flight plan (SU-05)', () => {
        const p = make({ m_unitName: 'mast', m_VehicleType: 15 });
        p.fn_onMissionShow('solo', 'watch');
        expect(fn_do_modal_alert).toHaveBeenCalledWith('Open Mission', expect.stringMatching(/no flight plan/));
    });

    test('opening a flight mission for an UNKNOWN unit opens the class modal', () => {
        js_operation.fn_loadFromText(JSON.stringify(c_op_fly));
        const p = make({ m_unitName: 'brick', m_VehicleType: 0 });
        p.fn_onMissionShow('solo', 'fly');
        expect(fn_do_modal_class_pick).toHaveBeenCalled();
    });

    test('a flight mission on a GIMBAL unit reports the static/no-v1 error', () => {
        js_operation.fn_loadFromText(JSON.stringify(c_op_fly));
        const p = make({ m_unitName: 'mast', m_VehicleType: 15 });
        p.fn_onMissionShow('solo', 'fly');
        expect(fn_do_modal_alert).toHaveBeenCalledWith('Open Mission', expect.stringMatching(/no v1 form/));
    });
});

describe('sensor missions UI (SU-05)', () => {
    let container; let root;
    const fakeMap = {
        m_all_mission_items_shaps: [],
        m_role: 'solo', m_opMission: '', m_opMissionSig: null,
        fn_exportToDE_V1: () => JSON.stringify(fixtureA),
        fn_deleteAll: jest.fn(), fn_importAsDE_V1: jest.fn(), fn_updatePath: jest.fn(),
    };
    beforeEach(() => {
        js_operation.fn_clear();
        js_session.fn_getAndruavUnitList.mockReturnValue({ fn_getUnit: () => null });
        fn_do_modal_alert.mockClear();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });
    afterEach(() => { act(() => root.unmount()); document.body.removeChild(container); });

    const render = (plan) => act(() => {
        root.render(<ClssOperationPanel p_mission={plan ?? fakeMap} m_selected_unit={null} />);
    });
    const typeName = (v) => {
        const inp = container.querySelector('input[data-role="new-mission"]');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        act(() => { setter.call(inp, v); inp.dispatchEvent(new Event('input', { bubbles: true })); });
    };
    const sensorBtn = () => container.querySelector('button[data-role="add-sensor"]');
    const editor = () => container.querySelector('[data-role="sensor-editor"]');

    test('"+ sensor" creates a sensor mission and opens its step editor', () => {
        render();
        typeName('watch');
        act(() => { sensorBtn().click(); });
        const row = container.querySelector('[data-mission="watch"]');
        expect(row).not.toBeNull();
        expect(row.querySelector('[data-role="sensor-mission"]')).not.toBeNull();
        // a sensor row has Steps, never Map/Save map
        const rowBtns = [...row.querySelectorAll('button')].map((b) => b.textContent);
        expect(rowBtns).toContain('Steps ▾');   // auto-expanded on creation
        expect(rowBtns).not.toContain('Map');
        expect(rowBtns).not.toContain('Save map');
        // the editor shows the seeded gate step
        const steps = [...editor().querySelectorAll('[data-role="sensor-step"]')];
        expect(steps.map((s) => s.getAttribute('data-kind'))).toEqual(['gate']);
    });

    test('the editor adds a do step through js_operation', () => {
        render();
        typeName('watch');
        act(() => { sensorBtn().click(); });
        act(() => { editor().querySelector('[data-role="add-do"]').click(); });
        expect(editor().querySelectorAll('[data-role="sensor-step"]')).toHaveLength(2);
        const m = js_operation.m_operation.missions.solo.watch;
        expect(m.steps[1].do).toBe('camera.capture');
        expect(m.steps[1].timeout).toBe(10);
        expect(m.steps[1].on_error).toBe('end');
    });

    test('a static-picked tab hides the nav tools and notes the sensor flow', () => {
        render({ ...fakeMap, m_vehicleClass: 'static' });
        expect(container.querySelector('[data-role="static-tab"]')).not.toBeNull();
        expect(container.querySelector('[data-role="static-note"]')).not.toBeNull();
        expect(container.querySelector('button[data-role="add-mission"]')).toBeNull();
        expect(sensorBtn()).not.toBeNull();
        for (const role of ['clear-map', 'read-fc', 'map-state']) {
            expect(container.querySelector(`[data-role="${role}"]`)).toBeNull();
        }
        expect(container.querySelector('#op_btn_apply_all')).toBeNull();
        // the class link reflects the pick
        expect(container.querySelector('[data-role="vehicle-class"]').textContent).toContain('static');
    });
});
