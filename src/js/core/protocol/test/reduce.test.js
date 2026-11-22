/**
 * TASK-02 — reduce.test.js
 *
 * The "real acceptance test" for TASK-02: fn_decode + fn_reduce run with
 * captured raw frames as string literals, assert the exact FieldPatch[],
 * and open NO socket and NO DOM.
 *
 * Frames below are reconstructed from the exact wire format documented in
 * js_andruav_parser.js (the field keys `la`, `ln`, `a`, `r`, `3D`, `SC`, ...)
 * — the shared protocol with de_comm and Android clients, unchanged.
 */
import { fn_decode } from '../decode';
import { fn_reduce } from '../reduce';
import { fn_setByPath, fn_getByPath } from '../path.js';

import { CAndruavUnitObject } from '../../../model/js_andruavUnit.js';
import { CONST_TYPE_AndruavMessage_GPS,
         CONST_TYPE_AndruavMessage_POW,
         CONST_TYPE_AndruavMessage_NAV_INFO,
         CONST_TYPE_AndruavMessage_CommSignalsStatus,
         CONST_TYPE_AndruavMessage_Communication_Line_Status,
         CONST_TYPE_AndruavMessage_Chat,
         CONST_TYPE_AndruavMessage_Error,
         CONST_TYPE_AndruavMessage_UdpProxy_Info,
         CONST_TYPE_AndruavMessage_TargetTracking_STATUS,
         CONST_TYPE_AndruavMessage_AI_Recognition_STATUS,
         CONST_TYPE_AndruavMessage_ID,
         CONST_TYPE_AndruavMessage_HomeLocation,
         CONST_TYPE_AndruavMessage_GeoFence,
         CONST_TYPE_AndruavMessage_ExternalGeoFence,
         CONST_TYPE_AndruavMessage_GeoFenceAttachStatus,
         CONST_TYPE_AndruavMessage_WayPoints,
         CONST_TYPE_AndruavMessage_SearchTargetList,
         CONST_TYPE_AndruavMessage_TargetTrackingtLocation,
         CONST_TYPE_AndruavMessage_CameraList,
         CONST_TYPE_AndruavMessage_SOUND_LIST,
         CONST_TYPE_AndruavMessage_CONFIG_STATUS,
         CONST_TYPE_AndruavMessage_Signaling,
         CONST_TYPE_AndruavMessage_DE_Supervisor_Status,
         CONST_TYPE_AndruavMessage_DE_Supervisor_Journal,
         CONST_TYPE_AndruavMessage_Unit_Capabilities,
         CONST_TYPE_AndruavMessage_PRECLAND_STATUS,
         CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS,
         CONST_TYPE_LinearFence,
         CONST_TYPE_PolygonFence,
         CONST_TYPE_CylinderFence,
         CONST_WayPoint_TYPE_WAYPOINTSTEP,
         CONST_WayPoint_TYPE_TAKEOFF,
         CONST_WayPoint_TYPE_CIRCLE,
         CONST_TASHKEEL_SERB_NO_SWARM,
         CONST_MESSAGE_ID_CPU_SUPER_BUSY,
         CONST_MESSAGE_ID_CPU_FREE,
         CONST_MESSAGE_ID_CPU_SUMMARY,
         CONST_Unknown_Telemetry } from '../../../protocol/messages/js_andruavMessages.js';
import { EVENTS as js_event } from '../../../events/js_eventList.js';

function makeUnit() {
    const u = new CAndruavUnitObject();
    u.init();
    u.setPartyID('party-test');
    return u;
}

// A WS frame as produced by #prv_parseJSONMessage: {messageType, senderName, msgPayload, ...}
function frame(messageType, senderName, payload) {
    return { _ty: 2, groupID: 'g', senderName, messageType, msgPayload: payload };
}

describe('TASK-02 fn_decode + fn_reduce (no socket, no DOM)', () => {
    test('GPS: full frame produces exact patches + EE_msgFromUnit_GPS event', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GPS, 'party-uav-1', {
            '3D': 3, SC: 12, c: 1.5, p: 'gps',
            la: 30.05, ln: 31.23, a: '100.5', r: '50.2',
            t: 1700000000000, s: '15.5', b: '90',
        });
        const receivedAt = 1700000001234;
        const msg = fn_decode(raw, receivedAt);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result).not.toBeNull();
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });

        expect(byPath['m_GPS_Info1.m_isValid']).toBe(true);
        expect(byPath['m_GPS_Info1.GPS3DFix']).toBe(3);
        expect(byPath['m_GPS_Info1.m_satCount']).toBe(12);
        expect(byPath['m_GPS_Info1.accuracy']).toBe(1.5);
        expect(byPath['m_GPS_Info1.provider']).toBe('gps');
        expect(byPath['m_Nav_Info.p_Location.lat']).toBe(30.05);
        expect(byPath['m_Nav_Info.p_Location.lng']).toBe(31.23);
        expect(byPath['m_Nav_Info.p_Location.alt_abs']).toBeCloseTo(100.5);
        expect(byPath['m_Nav_Info.p_Location.alt_relative']).toBeCloseTo(50.2);
        expect(byPath['m_Nav_Info.p_Location.time']).toBe(1700000000000);
        expect(byPath['m_Nav_Info.p_Location.ground_speed']).toBeCloseTo(15.5);
        expect(byPath['m_Nav_Info.p_Location.bearing']).toBeCloseTo(90);

        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_msgFromUnit_GPS);
    });

    test('GPS: null lat -> m_isValid false; missing optional fields omitted', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GPS, 'u', {
            '3D': 0, SC: 5, p: 'gps',
            la: null, ln: 31.0, a: '10', r: '5',
        });
        const msg = fn_decode(raw, 1234);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });

        expect(byPath['m_GPS_Info1.m_isValid']).toBe(false);
        expect(byPath['m_GPS_Info1.accuracy']).toBe(0); // missing 'c' -> 0
        // missing 't' -> receivedAt
        expect(byPath['m_Nav_Info.p_Location.time']).toBe(1234);
        // missing 's' and 'b' -> no patches for them
        expect(byPath['m_Nav_Info.p_Location.ground_speed']).toBeUndefined();
        expect(byPath['m_Nav_Info.p_Location.bearing']).toBeUndefined();
    });

    test('GPS: stringified payload is JSON.parsed by fn_decode (backward compat)', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GPS, 'u',
            JSON.stringify({ '3D': 3, SC: 8, p: 'gps', la: 1, ln: 2, a: '3', r: '1' }));
        const msg = fn_decode(raw, 1);
        expect(typeof msg.payload).toBe('object');
        expect(msg.payload.SC).toBe(8);
        const result = fn_reduce(makeUnit(), msg);
        expect(result).not.toBeNull();
    });

    test('POW: mobile + FCB battery block', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_POW, 'u', {
            BL: 80, V: 12.5, BT: 35, H: 2, PS: 1,
            FV: 22.2, FI: 1.5, FR: 70, T: 34, C: 500,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });

        expect(byPath['m_Power._Mobile.p_Battery.BatteryLevel']).toBe(80);
        expect(byPath['m_Power._Mobile.p_Battery.Voltage']).toBe(12.5);
        expect(byPath['m_Power._FCB.p_Battery.p_hasPowerInfo']).toBe(true);
        expect(byPath['m_Power._FCB.p_Battery.FCB_BatteryVoltage']).toBe(22.2);
        expect(byPath['m_Power._FCB.p_Battery.FCB_BatteryTemprature']).toBe(34);
        expect(byPath['m_Power._FCB.p_Battery.FCB_TotalCurrentConsumed']).toBe(500);
        // EE_unitPowUpdated was retired (TASK-13); POW reduce no longer
        // dispatches a coarse event — field-store notifications cover it.
        expect(result.events).toEqual([]);
    });

    test('POW: no FV -> FCB p_hasPowerInfo false', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_POW, 'u', {
            BL: 80, V: 12.5, BT: 35, H: 2, PS: 1,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });
        expect(byPath['m_Power._FCB.p_Battery.p_hasPowerInfo']).toBe(false);
    });

    test('NAV_INFO: orientation + target fields parsed as floats', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_NAV_INFO, 'u', {
            a: '0.1', b: '0.2', y: '1.5', d: '45', e: '120', f: '2.5',
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });

        expect(byPath['m_Nav_Info.p_Orientation.roll']).toBeCloseTo(0.1);
        expect(byPath['m_Nav_Info.p_Orientation.pitch']).toBeCloseTo(0.2);
        expect(byPath['m_Nav_Info.p_Orientation.yaw']).toBeCloseTo(1.5);
        expect(byPath['m_Nav_Info._Target.target_bearing']).toBeCloseTo(45);
        expect(byPath['m_Nav_Info._Target.wp_dist']).toBeCloseTo(120);
        expect(byPath['m_Nav_Info._Target.alt_error']).toBeCloseTo(2.5);
        expect(result.events[0].name).toBe(js_event.EE_unitNavUpdated);
    });

    test('CommSignalsStatus: mobile signal fields, no events', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_CommSignalsStatus, 'u', {
            r: -87, s: 'LTE', op: 'Carrier', c: 'us', ds: 'connected',
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });

        expect(byPath['m_SignalStatus.m_mobile']).toBe(true);
        expect(byPath['m_SignalStatus.m_mobileSignalLevel']).toBe(-87);
        expect(byPath['m_SignalStatus.m_mobileNetworkType']).toBe('LTE');
        expect(byPath['m_SignalStatus.m_operatorName']).toBe('Carrier');
        expect(byPath['m_SignalStatus.m_countryIso']).toBe('us');
        expect(byPath['m_SignalStatus.m_dataState']).toBe('connected');
        // rank is computed by runtime (needs js_helpers), not reduce
        expect(result.events).toHaveLength(0);
    });

    test('CommSignalsStatus: invalid dBm clamps to the 0 no-data sentinel', () => {
        // Android's CellSignalStrength.UNAVAILABLE reaches the wire as
        // Integer.MAX_VALUE; any non-negative r means "no reading" (WC-0067).
        for (const r of [2147483647, 0, 4, NaN, Infinity, 'oops', undefined]) {
            const raw = frame(CONST_TYPE_AndruavMessage_CommSignalsStatus, 'u', { r, s: 0 });
            const result = fn_reduce(makeUnit(), fn_decode(raw, 1));
            const patch = result.patches.find(p => p.path === 'm_SignalStatus.m_mobileSignalLevel');
            expect(patch.value).toBe(0);
        }
        // a real dBm reading (always negative) passes through untouched
        const raw = frame(CONST_TYPE_AndruavMessage_CommSignalsStatus, 'u', { r: -95, s: 0 });
        const result = fn_reduce(makeUnit(), fn_decode(raw, 1));
        const patch = result.patches.find(p => p.path === 'm_SignalStatus.m_mobileSignalLevel');
        expect(patch.value).toBe(-95);
    });

    test('Communication_Line_Status: websocket + p2p fields', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Communication_Line_Status, 'u', {
            ws: 1, p2p: true,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });

        expect(byPath['m_SignalStatus.m_websocket']).toBe(1);
        expect(byPath['m_P2P.m_p2p_disabled']).toBe(false);
        expect(result.events).toHaveLength(0);
    });

    test('unmigrated type returns null (fall through to old switch)', () => {
        const raw = frame(99999, 'u', {});
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result).toBeNull();
    });

    test('Chat: dispatch only, no patches', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Chat, 'u', { text: 'hello' });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_onChatMessage);
        expect(result.events[0].payload.unit).toBe(unit);
        expect(result.events[0].payload.message).toEqual({ text: 'hello' });
    });

    test('UdpProxy_Info: fields + EE_onProxyInfoUpdated', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_UdpProxy_Info, 'u', {
            a: '192.168.1.1', p: 14550, o: 2, en: true, z: true,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });
        expect(byPath['m_Telemetry.m_udpProxy_ip']).toBe('192.168.1.1');
        expect(byPath['m_Telemetry.m_udpProxy_port']).toBe(14550);
        expect(byPath['m_Telemetry.m_telemetry_level']).toBe(2);
        expect(byPath['m_Telemetry.m_udpProxy_active']).toBe(true);
        expect(byPath['m_Telemetry.m_udpProxy_paused']).toBe(true);
        expect(result.events[0].name).toBe(js_event.EE_onProxyInfoUpdated);
    });

    test('UdpProxy_Info: missing z -> paused false', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_UdpProxy_Info, 'u', {
            a: '1.1.1.1', p: 1, o: 0, en: false,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const byPath = {};
        result.patches.forEach(p => { byPath[p.path] = p.value; });
        expect(byPath['m_Telemetry.m_udpProxy_paused']).toBe(false);
    });

    test('TargetTracking_STATUS: method dispatch + event', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_TargetTracking_STATUS, 'u', { active: true });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events[0].name).toBe(js_event.EE_onTrackingStatusChanged);
        expect(result.events[0].method).toBe('m_tracker.fn_updateTrackerStatus');
        expect(result.events[0].methodArg).toEqual({ active: true });
    });

    test('PRECLAND_STATUS: method dispatch + event + notifyFields', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_PRECLAND_STATUS, 'u', {
            a: 2, b: 10, c: 0.35, d: 4.2, e: [0, 7], f: null,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events[0].name).toBe(js_event.EE_unitPreclandStatusChanged);
        expect(result.events[0].method).toBe('m_precland.fn_updatePreclandStatus');
        expect(result.events[0].methodArg).toEqual({ a: 2, b: 10, c: 0.35, d: 4.2, e: [0, 7], f: null });
        expect(result.events[0].notifyFields).toContain('m_precland.m_state');
        expect(result.events[0].notifyFields).toContain('m_precland.m_range_m');
    });

    test('PRECLAND_STATUS: malformed payload is dropped', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_PRECLAND_STATUS, 'u', 'not-an-object');
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(0);
    });

    test('PRECLAND_STATUS: missing state field is dropped', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_PRECLAND_STATUS, 'u', { b: 10 });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.events).toHaveLength(0);
    });

    test('GNSS_INJECT_STATUS: fix-path fields map to the model + event', () => {
        const unit = makeUnit();
        const payload = {
            src: 'bus', fix: 4, ns: 12, fc_gps: 1, gid: 0,
            inj: 'active', fin: 1200, fout: 11800, age: 95, err: 'x',
            ntrip: 'connected', ntrip_err: 'e', ntrip_bps: 320,
        };
        const raw = frame(CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS,
                          'party-test', payload);
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(unit, msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events[0].name).toBe(js_event.EE_unitGnssInjectStatusChanged);
        expect(result.events[0].method).toBe('m_gnss_inject.fn_updateGnssInjectStatus');
        expect(result.events[0].methodArg).toEqual(payload);
        expect(result.events[0].notifyFields).toContain('m_gnss_inject.m_inject_state');
        expect(result.events[0].notifyFields).toContain('m_gnss_inject.m_gps_input_rate_hz');

        unit.m_gnss_inject.fn_updateGnssInjectStatus(msg.payload);
        const g = unit.m_gnss_inject;
        expect(g.m_valid_unit_feedback).toBe(true);
        expect(g.m_src).toBe('bus');
        expect(g.m_fix_type).toBe(4);
        expect(g.m_sats).toBe(12);
        expect(g.m_fc_gps).toBe(1);
        expect(g.m_gps_id).toBe(0);
        expect(g.m_inject_state).toBe('active');
        expect(g.m_fixes_in).toBe(1200);
        expect(g.m_frames_out).toBe(11800);
        expect(g.m_fix_age_ms).toBe(95);
        expect(g.m_err).toBe('x');
        expect(g.m_ntrip_state).toBe('connected');
        expect(g.m_ntrip_err).toBe('e');
        expect(g.m_ntrip_bps).toBe(320);
    });

    test('GNSS_INJECT_STATUS: rtcm-path fields map every rtcm_* field', () => {
        const unit = makeUnit();
        const raw = frame(CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS,
                          'party-test', {
            src: 'bus', inj: 'active', rtcm_in: 2280, rtcm_frames: 5,
            rtcm_blocks: 17, rtcm_drops: 0, rtcm_bps: 360, err: 'y',
            ntrip: 'connecting',
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(unit, msg);
        expect(result.events[0].method).toBe('m_gnss_inject.fn_updateGnssInjectStatus');

        unit.m_gnss_inject.fn_updateGnssInjectStatus(msg.payload);
        const g = unit.m_gnss_inject;
        expect(g.m_valid_unit_feedback).toBe(true);
        expect(g.m_rtcm_state).toBe('active');
        expect(g.m_rtcm_in).toBe(2280);
        expect(g.m_rtcm_frames).toBe(5);
        expect(g.m_rtcm_blocks).toBe(17);
        expect(g.m_rtcm_drops).toBe(0);
        expect(g.m_rtcm_bps).toBe(360);
        expect(g.m_rtcm_err).toBe('y');
        expect(g.m_ntrip_state).toBe('connecting');
        // rtcm-path messages must not clobber the fix-path block
        expect(g.m_inject_state).toBeNull();
    });

    test('GNSS_INJECT_STATUS: GPS_INPUT rate derives from fout deltas', () => {
        const unit = makeUnit();
        const g = unit.m_gnss_inject;
        g.fn_updateGnssInjectStatus({ inj: 'active', fout: 100 });
        const past = Date.now() - 2000;
        g.m_last_fout_ts = past;      // pretend the first update was 2 s ago
        g.fn_updateGnssInjectStatus({ inj: 'active', fout: 120 });
        expect(g.m_gps_input_rate_hz).toBeCloseTo(10, 1);
    });

    test('GNSS_INJECT_STATUS: malformed payload is dropped', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS,
                          'u', 'not-an-object');
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(0);
    });

    test('GNSS_INJECT_STATUS: missing inj field is dropped', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS,
                          'u', { rtcm_in: 10 });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.events).toHaveLength(0);
    });

    test('AI_Recognition_STATUS: status sub-case', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_AI_Recognition_STATUS, 'u', { a: 2 });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.events[0].name).toBe(js_event.EE_onTrackingAIStatusChanged);
        expect(result.events[0].method).toBe('m_tracker_ai.fn_updateTrackerStatus');
        expect(result.events[0].methodArg).toBe(2);
    });

    test('ID: new unit produces ordered ops with field writes + EE_andruavUnitAdded', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_ID, 'party-new', {
            GS: false, UD: 'Drone1', DS: 'desc', VT: 1, VR: false, GM: 0,
            p: 7, FI: true, TP: 0, T: 123, AP: 0,
            AR: true, FM: 4, FL: false,
            m1: [{ k: 'mav', n: 'de_mavlink' }],
        });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit(); // m_defined = false -> isNewUnit
        const result = fn_reduce(unit, msg);

        expect(result.ops).toBeDefined();
        expect(result.isNewUnit).toBe(true);

        // First ops are field writes
        const sets = result.ops.filter(o => o.op === 'set');
        const setPaths = sets.map(o => o.path);
        expect(setPaths).toContain('m_unitName');
        expect(setPaths).toContain('m_VehicleType');
        expect(setPaths).toContain('m_isArmed');
        expect(setPaths).toContain('m_defined');

        // setPartyID method call
        const methods = result.ops.filter(o => o.op === 'method');
        expect(methods.some(o => o.method === 'setPartyID')).toBe(true);
        expect(methods.some(o => o.method === 'm_modules.addModules')).toBe(true);

        // EE_andruavUnitAdded for new unit (not EE_unitUpdated)
        const dispatches = result.ops.filter(o => o.op === 'dispatch');
        expect(dispatches.some(o => o.name === js_event.EE_andruavUnitAdded)).toBe(true);
        expect(dispatches.some(o => o.name === js_event.EE_andruavUnitArmedUpdated)).toBe(true);
    });

    test('ID: existing unit with arming change triggers EE_andruavUnitArmedUpdated', () => {
        const unit = makeUnit();
        unit.m_defined = true;
        unit.m_isArmed = false;
        unit.m_is_ready_to_arm = false;
        unit.m_useFCBIMU = true; // no reset triggered
        unit.m_telemetry_protocol = CONST_Unknown_Telemetry;

        const raw = frame(CONST_TYPE_AndruavMessage_ID, 'party-test', {
            GS: false, UD: 'Drone1', DS: 'd', VT: 1, VR: false, GM: 0,
            p: 7, FI: true, TP: CONST_Unknown_Telemetry,
            AR: true, FM: 4,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(unit, msg);

        expect(result.isNewUnit).toBe(false);
        const dispatches = result.ops.filter(o => o.op === 'dispatch');
        // AR changed from false to true -> onArmed trigger
        expect(dispatches.some(o => o.name === js_event.EE_andruavUnitArmedUpdated)).toBe(true);
        // existing unit -> EE_unitUpdated, not EE_andruavUnitAdded
        expect(dispatches.some(o => o.name === js_event.EE_unitUpdated)).toBe(true);
        expect(dispatches.some(o => o.name === js_event.EE_andruavUnitAdded)).toBe(false);
    });

    test('ID: FCB board connection triggers fn_resetOnBoardConnection method', () => {
        const unit = makeUnit();
        unit.m_defined = true;
        unit.m_isArmed = false;
        unit.m_useFCBIMU = false; // board NOT connected
        unit.m_telemetry_protocol = CONST_Unknown_Telemetry;

        const raw = frame(CONST_TYPE_AndruavMessage_ID, 'party-test', {
            GS: false, UD: 'D', DS: 'd', VT: 1, VR: false, GM: 0,
            p: 7, FI: true, TP: 0, // FI changes false->true -> reset
            AR: false, FM: 0,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(unit, msg);

        const methods = result.ops.filter(o => o.op === 'method');
        expect(methods.some(o => o.method === 'fn_resetOnBoardConnection')).toBe(true);
        // onFCB trigger should fire
        const dispatches = result.ops.filter(o => o.op === 'dispatch');
        expect(dispatches.some(o => o.name === js_event.EE_andruavUnitFCBUpdated)).toBe(true);
    });

    test('ID: swarm fields produce EE_onAndruavUnitSwarmUpdated', () => {
        const unit = makeUnit();
        unit.m_defined = true;
        unit.m_isArmed = false;
        unit.m_useFCBIMU = true;
        unit.m_telemetry_protocol = CONST_Unknown_Telemetry;
        unit.m_Swarm.m_formation_as_follower = CONST_TASHKEEL_SERB_NO_SWARM;
        unit.m_Swarm.m_isLeader = false;

        const raw = frame(CONST_TYPE_AndruavMessage_ID, 'u', {
            GS: false, UD: 'D', DS: 'd', VT: 1, VR: false, GM: 0,
            p: 7, FI: true, TP: CONST_Unknown_Telemetry,
            AR: false, FM: 0, n: 1, o: 2, q: 'leader-id',
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(unit, msg);
        const dispatches = result.ops.filter(o => o.op === 'dispatch');
        expect(dispatches.some(o => o.name === js_event.EE_onAndruavUnitSwarmUpdated)).toBe(true);
    });

    // --- TASK-02.1: geofence messages ---

    test('GeoFence: linear fence produces EE_andruavUnitGeoFenceUpdated with fence info', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GeoFence, 'party-uav-1', {
            n: 'fence-linear', t: 1, c: 2, o: 1, r: 500,
            0: { a: '30.05', g: '31.23', l: '100' },
            1: { a: '30.06', g: '31.24', l: '110' },
        });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_andruavUnitGeoFenceUpdated);
        const fence = result.events[0].payload.fence;
        expect(fence.m_geoFenceName).toBe('fence-linear');
        expect(fence.fencetype).toBe(CONST_TYPE_LinearFence);
        expect(fence.m_shouldKeepOutside).toBe(true);
        expect(fence.m_maximumDistance).toBe(500);
        expect(fence.isEditable).toBe(false); // unit is non-null
        expect(fence.LngLatPoints).toHaveLength(2);
        expect(fence.LngLatPoints[0].lat).toBeCloseTo(30.05);
        expect(fence.LngLatPoints[0].lng).toBeCloseTo(31.23);
        expect(fence.LngLatPoints[0].alt).toBeCloseTo(100);
        expect(result.events[0].payload.unit).toBe(unit);
    });

    test('GeoFence: polygon fence with boolean o', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GeoFence, 'u', {
            n: 'fence-poly', t: 2, c: 3, o: false,
            0: { a: '1', g: '2' },
            1: { a: '3', g: '4' },
            2: { a: '5', g: '6' },
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const fence = result.events[0].payload.fence;
        expect(fence.fencetype).toBe(CONST_TYPE_PolygonFence);
        expect(fence.m_shouldKeepOutside).toBe(false);
        expect(fence.LngLatPoints).toHaveLength(3);
        // missing 'l' -> alt 0
        expect(fence.LngLatPoints[0].alt).toBe(0);
    });

    test('GeoFence: cylinder fence reads only 1 point', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GeoFence, 'u', {
            n: 'fence-cyl', t: 3, c: 5, r: 200, o: 1,
            0: { a: '10', g: '20', l: '30' },
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const fence = result.events[0].payload.fence;
        expect(fence.fencetype).toBe(CONST_TYPE_CylinderFence);
        expect(fence.m_maximumDistance).toBe(200);
        expect(fence.LngLatPoints).toHaveLength(1); // cylinder: count=1 regardless of c
    });

    test('ExternalGeoFence: unit is null -> isEditable true', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_ExternalGeoFence, '_sys_', {
            n: 'ext-fence', t: 1, c: 1, o: true,
            0: { a: '1', g: '2', l: '3' },
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const fence = result.events[0].payload.fence;
        expect(fence.isEditable).toBe(true);
        expect(result.events[0].payload.unit).toBeNull();
    });

    test('GeoFenceAttachStatus: returns __geoFenceAttach pseudo-event', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GeoFenceAttachStatus, 'u', { n: 'fence-1', a: true });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe('__geoFenceAttach');
        expect(result.events[0].payload.unit).toBe(unit);
        expect(result.events[0].payload.fenceName).toBe('fence-1');
        expect(result.events[0].payload.isAttached).toBe(true);
    });

    test('GeoFenceAttachStatus: detach intent', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_GeoFenceAttachStatus, 'u', { n: 'fence-1', a: false });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.events[0].payload.isAttached).toBe(false);
    });

    // --- TASK-02.2: WayPoints message ---

    test('WayPoints: full (non-chunked) frame with 3 waypoint types', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_WayPoints, 'party-uav-1', {
            n: 3,
            0: { t: CONST_WayPoint_TYPE_WAYPOINTSTEP, s: 1, g: 31.0, a: 30.0, l: 100, h: 45, y: 5 },
            1: { t: CONST_WayPoint_TYPE_TAKEOFF, s: 2, l: 50, p: 10 },
            2: { t: CONST_WayPoint_TYPE_CIRCLE, s: 3, g: 31.1, a: 30.1, l: 80, r: 50, n: 2, q: true, x: 1 },
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);

        expect(result.waypoints).toBeDefined();
        expect(result.waypoints.isChunk).toBe(0); // WAYPOINT_NO_CHUNK
        const wps = result.waypoints.wps;
        expect(wps).toHaveLength(3);

        expect(wps[0].waypointType).toBe(CONST_WayPoint_TYPE_WAYPOINTSTEP);
        expect(wps[0].m_Sequence).toBe(1);
        expect(wps[0].Longitude).toBe(31.0);
        expect(wps[0].Latitude).toBe(30.0);
        expect(wps[0].Altitude).toBe(100);
        expect(wps[0].Heading).toBe(45);
        expect(wps[0].TimeToStay).toBe(5);

        expect(wps[1].waypointType).toBe(CONST_WayPoint_TYPE_TAKEOFF);
        expect(wps[1].Altitude).toBe(50);
        expect(wps[1].Pitch).toBe(10);

        expect(wps[2].waypointType).toBe(CONST_WayPoint_TYPE_CIRCLE);
        expect(wps[2].m_Radius).toBe(50);
        expect(wps[2].m_Turns).toBe(2);
        expect(wps[2].m_Header_Required).toBe(true);
        expect(wps[2].m_Xtrack_Location).toBe(1);
    });

    test('WayPoints: chunked frame returns isChunk from payload.i', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_WayPoints, 'u', {
            i: 1, n: 1,
            0: { t: CONST_WayPoint_TYPE_WAYPOINTSTEP, s: 1, g: 1, a: 2, l: 3, h: 4, y: 5 },
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.waypoints.isChunk).toBe(1);
        expect(result.waypoints.wps).toHaveLength(1);
    });

    // MV-0004 / TASK-03: i=2 progress frame carries no waypoint items
    test('WayPoints: progress frame (i=2) returns waypoint_progress, no waypoints', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_WayPoints, 'party-uav-1', {
            n: 0, i: 2, ph: 'read', c: 5, t: 10,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.waypoint_progress).toBeDefined();
        expect(result.waypoint_progress).toEqual({ phase: 'read', items_read: 5, items_total: 10 });
        expect(result.waypoints).toBeUndefined();
        expect(result.events).toHaveLength(0);
    });

    test('WayPoints: abort/busy progress frames decode without waypoints', () => {
        for (const c_phase of ['abort', 'busy']) {
            const raw = frame(CONST_TYPE_AndruavMessage_WayPoints, 'u', {
                n: 0, i: 2, ph: c_phase, c: 0, t: 0,
            });
            const msg = fn_decode(raw, 1);
            const result = fn_reduce(makeUnit(), msg);
            expect(result.waypoint_progress).toEqual({ phase: c_phase, items_read: 0, items_total: 0 });
            expect(result.waypoints).toBeUndefined();
        }
    });

    test('WayPoints: CIRCLE without q/x uses defaults', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_WayPoints, 'u', {
            n: 1,
            0: { t: CONST_WayPoint_TYPE_CIRCLE, s: 1, g: 1, a: 2, l: 3, r: 25, n: 1 },
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const wp = result.waypoints.wps[0];
        expect(wp.m_Header_Required).toBe(false);
        expect(wp.m_Xtrack_Location).toBe(0);
    });

    // --- TASK-02.3: tracking messages ---

    test('SearchTargetList: 2 items (one with t, one without -> m_type na)', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_SearchTargetList, 'u', {
            t: [
                { n: 'target-a', t: 'vehicle' },
                { n: 'target-b' },
            ],
        });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_DetectedTargets.m_searchable_targets');
        const targets = result.patches[0].value;
        expect(targets['target-a'].m_type).toBe('vehicle');
        expect(targets['target-b'].m_type).toBe('na');
        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_SearchableTarget);
    });

    test('SearchTargetList: missing t -> no patches, no events', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_SearchTargetList, 'u', { n: 'x' });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(0);
    });

    test('TargetTrackingtLocation: rectangle + radius target, lastUpdate === receivedAt', () => {
        const receivedAt = 1700000005678;
        const raw = frame(CONST_TYPE_AndruavMessage_TargetTrackingtLocation, 'u', {
            t: [
                { a: 10, b: 20, c: 30, d: 40, p: 0.9, n: 'rect' },
                { a: 50, b: 60, r: 15, n: 'circle' },
            ],
        });
        const msg = fn_decode(raw, receivedAt);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_DetectedTargets.m_targets.m_list');
        const list = result.patches[0].value;
        expect(list).toHaveLength(2);

        // rectangle target
        expect(list[0].x1).toBe(10);
        expect(list[0].y1).toBe(20);
        expect(list[0].x2).toBe(30);
        expect(list[0].y2).toBe(40);
        expect(list[0].m_propability).toBe(0.9);
        expect(list[0].m_name).toBe('rect');
        expect(list[0].lastUpdate).toBe(receivedAt);

        // radius target
        expect(list[1].m_radius).toBe(15);
        expect(list[1].x2).toBeUndefined();
        expect(list[1].m_name).toBe('circle');
        expect(list[1].lastUpdate).toBe(receivedAt);

        expect(result.events[0].name).toBe(js_event.EE_DetectedTarget);
    });

    test('TargetTrackingtLocation: default name when n absent', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_TargetTrackingtLocation, 'u', {
            t: [{ a: 1, b: 2, c: 3, d: 4 }],
        });
        const msg = fn_decode(raw, 42);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches[0].value[0].m_name).toBe('default');
        expect(result.patches[0].value[0].lastUpdate).toBe(42);
    });

    // --- TASK-02.4: CameraList / SOUND_LIST ---

    test('CameraList: reply (R:true) includes patch, EE_unitUpdated, __callbackReply', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_CameraList, 'u', {
            T: [{ id: 'cam1', v: true }], R: true,
        });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_Video.m_videoTracks');
        expect(result.patches[0].value).toEqual([{ id: 'cam1', v: true }]);

        expect(result.events).toHaveLength(2);
        expect(result.events[0].name).toBe(js_event.EE_unitUpdated);
        expect(result.events[0].payload).toBe(unit);

        expect(result.events[1].name).toBe('__callbackReply');
        expect(result.events[1].payload.messageType).toBe(CONST_TYPE_AndruavMessage_CameraList);
        expect(result.events[1].payload.session.status).toBe('connected');
        expect(result.events[1].payload.session.m_unit).toBe(unit);
    });

    test('CameraList: non-reply (R absent) has no callback pseudo-event', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_CameraList, 'u', {
            T: [{ id: 'cam1' }],
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_unitUpdated);
        expect(result.events.find(e => e.name === '__callbackReply')).toBeUndefined();
    });

    test('CameraList: empty T -> no patches, no events', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_CameraList, 'u', { T: [], R: true });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(0);
    });

    test('SOUND_LIST: empty T -> m_files: [] and EE_onSoundListUpdated', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_SOUND_LIST, 'u', { T: [] });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_Sound.m_files');
        expect(result.patches[0].value).toEqual([]);
        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_onSoundListUpdated);
    });

    test('SOUND_LIST: reply (R:true) includes __callbackReply', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_SOUND_LIST, 'u', {
            T: [{ n: 'beep', f: '/sounds/beep.mp3' }], R: true,
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.events).toHaveLength(2);
        expect(result.events[1].name).toBe('__callbackReply');
        expect(result.events[1].payload.messageType).toBe(CONST_TYPE_AndruavMessage_SOUND_LIST);
    });

    test('SOUND_LIST: missing T -> m_files: []', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_SOUND_LIST, 'u', {});
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches[0].value).toEqual([]);
    });

    // --- TASK-02.5: CONFIG_STATUS / Signaling ---

    test('CONFIG_STATUS: R:true -> __configStatusReply with moduleKey + template', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_CONFIG_STATUS, 'u', {
            R: true, k: 'video_stream', b: '<template>...</template>',
        });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe('__configStatusReply');
        expect(result.events[0].payload.unit).toBe(unit);
        expect(result.events[0].payload.moduleKey).toBe('video_stream');
        expect(result.events[0].payload.template).toBe('<template>...</template>');
    });

    test('CONFIG_STATUS: R absent -> no events', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_CONFIG_STATUS, 'u', { k: 'x', b: 'y' });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(0);
    });

    test('Signaling: wrapped (w) -> event signal is payload.w', () => {
        const innerSignal = { channel: 'ch1', packet: { sdp: 'offer' } };
        const raw = frame(CONST_TYPE_AndruavMessage_Signaling, 'u', { w: innerSignal });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_andruavSignalling);
        expect(result.events[0].payload.unit).toBe(unit);
        expect(result.events[0].payload.signal).toBe(innerSignal);
    });

    test('Signaling: bare payload -> event signal is the payload itself', () => {
        const bareSignal = { channel: 'ch2', packet: { hangup: true } };
        const raw = frame(CONST_TYPE_AndruavMessage_Signaling, 'u', bareSignal);
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        expect(result.events[0].payload.signal).toBe(bareSignal);
    });
});

describe('TASK-02 fn_setByPath / fn_getByPath', () => {
    test('writes and reads nested dot paths', () => {
        const obj = {};
        fn_setByPath(obj, 'a.b.c', 42);
        expect(fn_getByPath(obj, 'a.b.c')).toBe(42);
        expect(fn_getByPath(obj, 'a.b')).toEqual({ c: 42 });
    });

    test('getByPath returns undefined for missing paths', () => {
        expect(fn_getByPath({}, 'x.y.z')).toBeUndefined();
        expect(fn_getByPath(null, 'x')).toBeUndefined();
    });

    test('setByPath overwrites existing values', () => {
        const obj = { a: { b: 1 } };
        fn_setByPath(obj, 'a.b', 2);
        expect(fn_getByPath(obj, 'a.b')).toBe(2);
    });

    // --- TASK-16: plan-hash echo on Error payloads ---

    test('Error: ph/pm fields emit EE_unitDEPlanApplied', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 0, IT: 0, NT: 1, DS: 'mission saved successfully',
            ph: 'e2554fc1', pm: 'fcb',
        });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result.events).toHaveLength(2);
        expect(result.events[0].name).toBe(js_event.EE_andruavUnitError);
        expect(result.events[1].name).toBe(js_event.EE_unitDEPlanApplied);
        expect(result.events[1].payload.hash).toBe('e2554fc1');
        expect(result.events[1].payload.source).toBe('fcb');
        expect(result.events[1].payload.unit).toBe(unit);
    });

    test('Error: without ph only EE_andruavUnitError is emitted', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 0, IT: 0, NT: 1, DS: 'some notice',
        });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);

        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_andruavUnitError);
    });

    // --- TASK-21 / WC-0030: optional MI (message_ID) on 1008 ---

    test('Error: MI=CPU_SUPER_BUSY patches m_cpu and emits EE_unitUpdated', () => {
        const receivedAt = 1700000009999;
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 4, DS: 'CPU super busy 96%',
            MI: CONST_MESSAGE_ID_CPU_SUPER_BUSY,
        });
        const unit = makeUnit();
        const result = fn_reduce(unit, fn_decode(raw, receivedAt));

        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_cpu');
        expect(result.patches[0].value).toEqual({ usage: null, busy: true, boards: [], receivedAt });
        expect(result.events).toHaveLength(2);
        expect(result.events[0].name).toBe(js_event.EE_andruavUnitError);
        expect(result.events[0].payload.err.messageID).toBe(CONST_MESSAGE_ID_CPU_SUPER_BUSY);
        expect(result.events[1].name).toBe(js_event.EE_unitUpdated);
        expect(result.events[1].payload).toBe(unit);
    });

    test('Error: MI=CPU_FREE clears busy state', () => {
        const receivedAt = 1700000019999;
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 5, DS: 'CPU free 41%',
            MI: CONST_MESSAGE_ID_CPU_FREE,
        });
        const result = fn_reduce(makeUnit(), fn_decode(raw, receivedAt));

        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].value).toEqual({ usage: null, busy: false, boards: [], receivedAt });
        expect(result.events.map(e => e.name)).toEqual([
            js_event.EE_andruavUnitError, js_event.EE_unitUpdated,
        ]);
    });

    // --- WC-0031: MI=3 CPU summary + CP per-board detail ---

    test('Error: MI=CPU_SUMMARY with CP patches m_cpu, emits EE_unitUpdated, NOT EE_andruavUnitError', () => {
        const receivedAt = 1700000029999;
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 3, DS: 'unit CPU 96%',
            MI: CONST_MESSAGE_ID_CPU_SUMMARY,
            CP: {
                u: 96, s: 1,
                b: [
                    { id: 'pi5', u: 96, s: 1, m: [['comm', 12], ['mavlink', 55]] },
                    { id: 'companion', u: 41, s: 0, m: [['camera', 30]] },
                ],
            },
        });
        const unit = makeUnit();
        const result = fn_reduce(unit, fn_decode(raw, receivedAt));

        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_cpu');
        expect(result.patches[0].value).toEqual({
            usage: 96,
            busy: true,
            boards: [
                { id: 'pi5', usage: 96, busy: true, stale: false, modules: [['comm', 12], ['mavlink', 55]] },
                { id: 'companion', usage: 41, busy: false, stale: false, modules: [['camera', 30]] },
            ],
            receivedAt,
        });
        expect(result.events.map(e => e.name)).toEqual([js_event.EE_unitUpdated]);
    });

    test('Error: MI=CPU_SUMMARY marks a board with st=true as stale', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 3, DS: 'unit CPU 12%',
            MI: CONST_MESSAGE_ID_CPU_SUMMARY,
            CP: {
                u: 12, s: 0,
                b: [
                    { id: 'pi5', u: 12, s: 0 },
                    { id: 'old-board', u: 77, s: 1, st: true },
                ],
            },
        });
        const result = fn_reduce(makeUnit(), fn_decode(raw, 1));

        const boards = result.patches[0].value.boards;
        expect(boards[0].stale).toBe(false);
        expect(boards[1]).toEqual({ id: 'old-board', usage: 77, busy: true, stale: true, modules: [] });
    });

    test('Error: MI=CPU_SUPER_BUSY with CP sets busy=true and still emits EE_andruavUnitError', () => {
        const receivedAt = 1700000039999;
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 4, DS: 'CPU super busy - mavlink on pi5',
            MI: CONST_MESSAGE_ID_CPU_SUPER_BUSY,
            CP: { u: 98, s: 1, b: [{ id: 'pi5', u: 98, s: 1, m: [['mavlink', 70]] }] },
        });
        const result = fn_reduce(makeUnit(), fn_decode(raw, receivedAt));

        expect(result.patches[0].value).toEqual({
            usage: 98,
            busy: true,
            boards: [{ id: 'pi5', usage: 98, busy: true, stale: false, modules: [['mavlink', 70]] }],
            receivedAt,
        });
        expect(result.events.map(e => e.name)).toEqual([
            js_event.EE_andruavUnitError, js_event.EE_unitUpdated,
        ]);
    });

    test('Error: MI=CPU_FREE with CP sets busy=false', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 5, DS: 'CPU free',
            MI: CONST_MESSAGE_ID_CPU_FREE,
            CP: { u: 22, s: 0, b: [{ id: 'pi5', u: 22, s: 0 }] },
        });
        const result = fn_reduce(makeUnit(), fn_decode(raw, 1));

        expect(result.patches[0].value.busy).toBe(false);
        expect(result.patches[0].value.usage).toBe(22);
        expect(result.events.map(e => e.name)).toEqual([
            js_event.EE_andruavUnitError, js_event.EE_unitUpdated,
        ]);
    });

    test('Error: MI=CPU_SUMMARY without CP produces no patch and no events', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 3, DS: 'unit CPU summary',
            MI: CONST_MESSAGE_ID_CPU_SUMMARY,
        });
        const result = fn_reduce(makeUnit(), fn_decode(raw, 1));

        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(0);
    });

    test('Error: MI alert without CP keeps the previous summary usage/boards', () => {
        const unit = makeUnit();
        const summary = fn_reduce(unit, fn_decode(frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 3, DS: 'unit CPU 55%',
            MI: CONST_MESSAGE_ID_CPU_SUMMARY,
            CP: { u: 55, s: 0, b: [{ id: 'pi5', u: 55, s: 0, m: [['camera', 8]] }] },
        }), 1));
        summary.patches.forEach(p => fn_setByPath(unit, p.path, p.value));

        const alert = fn_reduce(unit, fn_decode(frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 4, DS: 'CPU super busy',
            MI: CONST_MESSAGE_ID_CPU_SUPER_BUSY,
        }), 2));

        expect(alert.patches[0].value.busy).toBe(true);
        expect(alert.patches[0].value.usage).toBe(55);
        expect(alert.patches[0].value.boards).toEqual([
            { id: 'pi5', usage: 55, busy: false, stale: false, modules: [['camera', 8]] },
        ]);
    });

    test('Error: without MI the err payload is unchanged (no messageID, no patch)', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 0, IT: 0, NT: 1, DS: 'some notice',
        });
        const result = fn_reduce(makeUnit(), fn_decode(raw, 1));

        expect(result.patches).toHaveLength(0);
        expect(result.events).toHaveLength(1);
        expect(result.events[0].payload.err).toEqual({
            errorNo: 0, infoType: 0, notification_Type: 1, Description: 'some notice',
        });
    });

    test('Error: MI + ph still emits EE_unitDEPlanApplied after the CPU update', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Error, 'u', {
            EN: 30, IT: 33, NT: 4, DS: 'CPU super busy 96%',
            MI: CONST_MESSAGE_ID_CPU_SUPER_BUSY, ph: 'e2554fc1', pm: 'comm',
        });
        const result = fn_reduce(makeUnit(), fn_decode(raw, 1));

        expect(result.events.map(e => e.name)).toEqual([
            js_event.EE_andruavUnitError, js_event.EE_unitUpdated, js_event.EE_unitDEPlanApplied,
        ]);
    });
});

describe('TASK-P2-12 supervisor (1087/1088)', () => {
    test('DE_Supervisor_Status plan reply: stored apart, status untouched', () => {
        const plan = { pkg_hash: 'sha256:abc', mission: 'm1', trigger: 'op.start', priority: 10,
                       active: true, items: [{ s: 1, c: 22, mv: [0, 0, 0, 0, 0, 0, 30] }] };
        const raw = frame(CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1', { plan });
        const result = fn_reduce(makeUnit(), fn_decode(raw, 1));
        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_SupervisorPlan');
        expect(result.patches[0].value).toEqual(plan);
        expect(result.events[0].name).toBe(js_event.EE_unitSupervisorPlan);
        expect(result.events[0].payload.plan).toEqual(plan);
    });

    test('DE_Supervisor_Status: payload lands in m_Supervisor + EE_unitSupervisorUpdated', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1', {
            eng: 'v2', st: 'RUNNING', pkg_hash: 'sha256:abc', op: 'survey', role: 'r',
            missions: ['wide_search', 'orbit_here'],
            run: 'run-123', mis: 'wide_search', mst: 'ACTIVE', step: 's2', seq: 6,
            stack: [{ mis: 'outer', seq: 3 }], paged: true,
            wait: { step: 's2', event: 'clear.zone', since: 12 },
            pause: 'pilot:loiter', reason: 'pilot:loiter', fcmode: 'auto',
            err: '', t: 1727431200,
        });
        const msg = fn_decode(raw, 1);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result).not.toBeNull();
        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_Supervisor');
        const sv = result.patches[0].value;
        expect(sv.eng).toBe('v2');
        expect(sv.st).toBe('RUNNING');
        expect(sv.mis).toBe('wide_search');
        expect(sv.missions).toEqual(['wide_search', 'orbit_here']);
        expect(sv.mst).toBe('ACTIVE');
        expect(sv.seq).toBe(6);
        expect(sv.stack).toEqual([{ mis: 'outer', seq: 3 }]);
        expect(sv).toHaveProperty('wait', { step: 's2', event: 'clear.zone', since: 12 });
        expect(sv.paged).toBe(true);
        expect(sv.reason).toBe('pilot:loiter');
        expect(sv.fcmode).toBe('auto');

        expect(result.events).toHaveLength(1);
        expect(result.events[0].name).toBe(js_event.EE_unitSupervisorUpdated);
        expect(result.events[0].payload).toBe(unit);
    });

    test('DE_Supervisor_Status: seen (P4A-04) lands as the latch rows or []', () => {
        const rows = [
            { n: 'sdr.signal', src: 'uav-2', eid: 'e-1', t: 1727431200 },
            { n: 'sys.target_new', src: 'self', via: 'local' },
        ];
        const raw = frame(CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1',
            { eng: 'v2', st: 'RUNNING', seen: rows });
        const sv = fn_reduce(makeUnit(), fn_decode(raw, 1)).patches[0].value;
        expect(sv.seen).toEqual(rows);

        // absent on older de_comm -> empty
        const bare = fn_reduce(makeUnit(), fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1',
            { eng: 'v2', st: 'RUNNING' }), 1));
        expect(bare.patches[0].value.seen).toEqual([]);
    });

    test('DE_Supervisor_Status: minimal payload defaults stack/wait', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1',
            { eng: 'v2', st: 'READY' });
        const msg = fn_decode(raw, 1);
        const result = fn_reduce(makeUnit(), msg);
        const sv = result.patches[0].value;
        expect(sv.st).toBe('READY');
        expect(sv.missions).toEqual([]);
        expect(sv.stack).toEqual([]);
        expect(sv).toHaveProperty('wait', null);
        expect(sv.paged).toBe(false);
    });

    test('DE_Supervisor_Status: mwp (MP-0266) lands as [current,count] or null', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1', {
            eng: 'v2', st: 'RUNNING', mis: 'wide_search', seq: 6, mwp: [4, 9],
        });
        const sv = fn_reduce(makeUnit(), fn_decode(raw, 1)).patches[0].value;
        expect(sv.mwp).toEqual([4, 9]);

        // absent on older de_comm / no active mission / guided -> null
        const bare = fn_reduce(makeUnit(), fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1',
            { eng: 'v2', st: 'RUNNING' }), 1));
        expect(bare.patches[0].value.mwp).toBeNull();

        // malformed pairs are dropped
        const bad = fn_reduce(makeUnit(), fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1',
            { eng: 'v2', st: 'RUNNING', mwp: [4] }), 1));
        expect(bad.patches[0].value.mwp).toBeNull();
    });

    test('DE_Supervisor_Status: the sensor lane rides the same payload (SU-05)', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1', {
            eng: 'v2', st: 'RUNNING', mis: null,
            sensors: [
                { m: 'watch', step: 's2', st: 'RUNNING', act: 1 },
                { m: 'watch', step: 's1', st: 'WAIT_REPEAT', left_s: 12 },
            ],
        });
        const sv = fn_reduce(makeUnit(), fn_decode(raw, 1)).patches[0].value;
        expect(sv.mis).toBeNull();
        expect(sv.sensors).toEqual([
            { m: 'watch', step: 's2', st: 'RUNNING', act: 1 },
            { m: 'watch', step: 's1', st: 'WAIT_REPEAT', left_s: 12 },
        ]);
        // absent on older de_comm reports -> empty lane
        const bare = fn_reduce(makeUnit(), fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1',
            { eng: 'v2', st: 'RUNNING' }), 1));
        expect(bare.patches[0].value.sensors).toEqual([]);
    });

    test('DE_Supervisor_Status: approvals[] lands in m_Supervisor (P4B-09)', () => {
        const approvals = [
            { req: 'r-1', kind: 'launch', mission: 'deliver_med', tid: 't9',
              summary: 'launch deliver_med', t_req: 5000, left_s: 90,
              timeout_s: 120, policy: 'operator' },
        ];
        const raw = frame(CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1',
            { eng: 'v2', st: 'RUNNING', run: 'run-1', approvals });
        const sv = fn_reduce(makeUnit(), fn_decode(raw, 1)).patches[0].value;
        expect(sv.approvals).toEqual(approvals);

        // absent on older de_comm reports -> empty queue
        const bare = fn_reduce(makeUnit(), fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Status, 'uav-1',
            { eng: 'v2', st: 'RUNNING' }), 1));
        expect(bare.patches[0].value.approvals).toEqual([]);
    });

    test('DE_Supervisor_Journal: first page seeds the buffer, next page appends', () => {
        const unit = makeUnit();
        const p1 = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Journal, 'uav-1',
            { run: 'r1', from: 0, lines: ['l0', 'l1'], more: true }), 1));
        unit.m_SupervisorJournal = p1.patches[0].value;
        expect(unit.m_SupervisorJournal).toEqual(
            { run: 'r1', next: 2, lines: ['l0', 'l1'], more: true });

        const p2 = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Journal, 'uav-1',
            { run: 'r1', from: 2, lines: ['l2', 'l3'], more: false }), 1));
        expect(p2.patches[0].value).toEqual(
            { run: 'r1', next: 4, lines: ['l0', 'l1', 'l2', 'l3'], more: false });
        expect(p2.events[0].name).toBe(js_event.EE_unitSupervisorJournal);
        expect(p2.events[0].payload.page.more).toBe(false);
    });

    test('DE_Supervisor_Journal: a non-continuing page resets the buffer', () => {
        const unit = makeUnit();
        const p1 = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Journal, 'uav-1',
            { run: 'r1', from: 0, lines: ['l0', 'l1'], more: true }), 1));
        unit.m_SupervisorJournal = p1.patches[0].value;

        // restart (from:0) — a fresh download starts a new buffer
        const p2 = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Journal, 'uav-1',
            { run: 'r1', from: 0, lines: ['l0'], more: true }), 1));
        expect(p2.patches[0].value).toEqual(
            { run: 'r1', next: 1, lines: ['l0'], more: true });

        // run change also resets
        unit.m_SupervisorJournal = p2.patches[0].value;
        const p3 = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Journal, 'uav-1',
            { run: 'r2', from: 0, lines: ['x0'], more: false }), 1));
        expect(p3.patches[0].value).toEqual(
            { run: 'r2', next: 1, lines: ['x0'], more: false });
    });

    test('DE_Supervisor_Journal: SG-10 {a:"journals"} listing rides the event, no patch', () => {
        const unit = makeUnit();
        unit.m_SupervisorJournal = { run: 'r1', next: 2, lines: ['l0', 'l1'], more: false };
        const entries = [
            { run: 'r2', size: 1234, t0: 1000, t1: 2000 },
            { run: 'r1', size: 500, t0: 500, t1: 900 },
        ];
        const res = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Journal, 'uav-1',
            { journals: entries }), 1));
        expect(res.patches).toEqual([]);    // the page buffer stays untouched
        expect(res.events[0].name).toBe(js_event.EE_unitSupervisorJournal);
        expect(res.events[0].payload.journals).toEqual(entries);
        expect(res.events[0].payload.page).toBeUndefined();
    });

    test('DE_Supervisor_Journal: SG-10 err reply ends the fetch, no patch', () => {
        const unit = makeUnit();
        const res = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_DE_Supervisor_Journal, 'uav-1',
            { run: 'r-old', err: 'not_retained' }), 1));
        expect(res.patches).toEqual([]);    // the page buffer stays untouched
        expect(res.events[0].name).toBe(js_event.EE_unitSupervisorJournal);
        expect(res.events[0].payload.page.err).toBe('not_retained');
        expect(res.events[0].payload.page.run).toBe('r-old');
        expect(res.events[0].payload.page.more).toBe(false);
    });
});

describe('TASK-P3-02 unit capabilities (1089)', () => {
    const advert = {
        schema: 'de.cap/1', ns: 'camera', module: 'droneengage_camera', ver: '3.2.1',
        actions: { capture: { params: { count: { type: 'int', min: 1, max: 100, default: 1 } }, timeout_s: 10 } },
        events: {}, state: {},
    };
    const capEntry = { ch: '8f8c24822ae93a07', module: 'droneengage_camera', ver: '3.2.1', advert };

    test('full snapshot: caps+state replace the view, event dispatched', () => {
        const raw = frame(CONST_TYPE_AndruavMessage_Unit_Capabilities, 'uav-1', {
            full: true,
            caps: { camera: capEntry, telemetry: { src: 'bridge', actions: ['pause', 'resume'] } },
            state: { camera: { armed: true, burst: 0 } },
        });
        const msg = fn_decode(raw, 1234);
        const unit = makeUnit();
        const result = fn_reduce(unit, msg);

        expect(result).not.toBeNull();
        expect(result.patches).toHaveLength(1);
        expect(result.patches[0].path).toBe('m_Capabilities');
        const view = result.patches[0].value;
        expect(view.t).toBe(1234);
        expect(view.caps.camera.module).toBe('droneengage_camera');
        expect(view.caps.camera.advert.ns).toBe('camera');
        expect(view.caps.telemetry.src).toBe('bridge');
        expect(view.state.camera).toEqual({ armed: true, burst: 0 });
        expect(result.events[0].name).toBe(js_event.EE_unitCapabilitiesUpdated);
        expect(result.events[0].payload).toBe(unit);
    });

    test('delta add merges without dropping existing namespaces', () => {
        const unit = makeUnit();
        const full = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_Unit_Capabilities, 'uav-1',
            { full: true, caps: { camera: capEntry }, state: {} }), 1));
        unit.m_Capabilities = full.patches[0].value;

        const add = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_Unit_Capabilities, 'uav-1',
            { caps: { gpio: { ch: 'aa', module: 'de_rpi_gpio', ver: '1.0', advert: { ns: 'gpio' } } } }), 2));
        const view = add.patches[0].value;
        expect(view.caps.camera).toBeDefined();
        expect(view.caps.gpio.module).toBe('de_rpi_gpio');
    });

    test('delta remove: null entry drops the namespace', () => {
        const unit = makeUnit();
        const full = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_Unit_Capabilities, 'uav-1',
            { full: true, caps: { camera: capEntry, gpio: { ch: 'aa', module: 'de_rpi_gpio', ver: '1.0', advert: { ns: 'gpio' } } }, state: {} }), 1));
        unit.m_Capabilities = full.patches[0].value;

        const del = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_Unit_Capabilities, 'uav-1',
            { caps: { gpio: null }, state: { gpio: null } }), 2));
        const view = del.patches[0].value;
        expect(view.caps.gpio).toBeUndefined();
        expect(view.caps.camera).toBeDefined();
        expect(view.state.gpio).toBeUndefined();
    });

    test('state delta merges keys into the namespace state', () => {
        const unit = makeUnit();
        const full = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_Unit_Capabilities, 'uav-1',
            { full: true, caps: { camera: capEntry }, state: { camera: { armed: true, burst: 0 } } }), 1));
        unit.m_Capabilities = full.patches[0].value;

        const st = fn_reduce(unit, fn_decode(frame(
            CONST_TYPE_AndruavMessage_Unit_Capabilities, 'uav-1',
            { state: { camera: { burst: 3 } } }), 2));
        const view = st.patches[0].value;
        expect(view.state.camera).toEqual({ armed: true, burst: 3 });
    });
});
