/**
 * TASK-02 / TASK-06 — fn_reduce: pure model mutation as data.
 *
 * Takes a unit and a decoded Message, returns the field-level patches and
 * coarse events that the old switch would have produced. Does NOT mutate the
 * unit, does NOT call the facade, does NOT touch globals or the DOM. The
 * runtime applies the patches and dispatches the events.
 *
 * Return shape: { patches: FieldPatch[], events: Dispatch[] }
 * Returns null for message types not yet migrated so the runtime can fall
 * through to the old switch (incremental migration, TASK-02 step 2).
 *
 * MIGRATED: GPS, POW, NAV_INFO, CommSignalsStatus, Communication_Line_Status.
 */

import { CONST_TYPE_AndruavMessage_GPS,
         CONST_TYPE_AndruavMessage_POW,
         CONST_TYPE_AndruavMessage_NAV_INFO,
         CONST_TYPE_AndruavMessage_CommSignalsStatus,
         CONST_TYPE_AndruavMessage_Communication_Line_Status,
         CONST_TYPE_AndruavMessage_Chat,
         CONST_TYPE_AndruavMessage_UdpProxy_Info,
         CONST_TYPE_AndruavMessage_TargetTracking_STATUS,
         CONST_TYPE_AndruavMessage_AI_Recognition_STATUS,
         CONST_TYPE_AndruavMessage_ID,
         CONST_TYPE_AndruavMessage_HomeLocation,
         CONST_TYPE_AndruavMessage_CameraFlash,
         CONST_TYPE_AndruavMessage_CameraZoom,
         CONST_TYPE_AndruavMessage_DroneReport,
         CONST_TYPE_AndruavMessage_DE_Supervisor_Status,
         CONST_TYPE_AndruavMessage_DE_Supervisor_Journal,
         CONST_TYPE_AndruavMessage_DE_Roster,
         CONST_TYPE_AndruavMessage_DE_Event,
         CONST_TYPE_AndruavMessage_DE_World,
         CONST_TYPE_AndruavMessage_DE_Op_Control,
         CONST_TYPE_AndruavMessage_Unit_Capabilities,
         CONST_TYPE_AndruavMessage_GPIO_STATUS,
         CONST_TYPE_AndruavMessage_TELNET_STATUS,
         CONST_TYPE_AndruavMessage_Error,
         CONST_TYPE_AndruavMessage_GEOFenceHit,
         CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS,
         CONST_TYPE_AndruavMessage_MODULE_HEALTH_STATUS,
         CONST_TYPE_AndruavMessage_P2P_InRange_Node,
         CONST_TYPE_AndruavMessage_P2P_InRange_BSSID,
         CONST_TYPE_AndruavMessage_P2P_INFO,
         CONST_TYPE_AndruavMessage_SDR_ACTION,
         CONST_TYPE_AndruavMessage_RemoteExecute,
         CONST_TYPE_AndruavMessage_RemoteExecute_Result,
         CONST_TYPE_AndruavMessage_DistinationLocation,
         CONST_TYPE_AndruavMessage_Viewlink_STATUS,
         CONST_TYPE_AndruavMessage_PRECLAND_STATUS,
         CONST_TYPE_AndruavMessage_TargetTrackingtLocation,
         CONST_TYPE_AndruavMessage_SearchTargetList,
         CONST_TYPE_AndruavMessage_CameraList,
         CONST_TYPE_AndruavMessage_SOUND_LIST,
         CONST_TYPE_AndruavMessage_CONFIG_STATUS,
         CONST_TYPE_AndruavMessage_Signaling,
         CONST_TYPE_AndruavMessage_IR_CAMERA_MI48_STATUS,
         CONST_TYPE_AndruavMessage_CAPTURE_STATUS,
         CONST_TYPE_AndruavMessage_GeoFence,
         CONST_TYPE_AndruavMessage_ExternalGeoFence,
         CONST_TYPE_AndruavMessage_GeoFenceAttachStatus,
         CONST_TYPE_AndruavMessage_WayPoints,
         CONST_TYPE_LinearFence,
         CONST_TYPE_PolygonFence,
         CONST_TYPE_CylinderFence,
         CONST_WayPoint_TYPE_WAYPOINTSTEP,
         CONST_WayPoint_TYPE_SPLINE,
         CONST_WayPoint_TYPE_TAKEOFF,
         CONST_WayPoint_TYPE_LANDING,
         CONST_WayPoint_TYPE_RTL,
         CONST_WayPoint_TYPE_CAMERA_TRIGGER,
         CONST_WayPoint_TYPE_CAMERA_CONTROL,
         CONST_WayPoint_TYPE_GUIDED,
         CONST_WayPoint_TYPE_ChangeAlt,
         CONST_WayPoint_TYPE_CMissionAction_CONTINUE_AND_CHANGE_ALT,
         CONST_WayPoint_TYPE_CIRCLE,
         CONST_SDR_ACTION_SDR_INFO,
         CONST_SDR_ACTION_LIST_SDR_DEVICES,
         CONST_SDR_ACTION_TRIGGER,
         CONST_MESSAGE_ID_CPU_SUPER_BUSY,
         CONST_MESSAGE_ID_CPU_FREE,
         CONST_MESSAGE_ID_CPU_SUMMARY,
         CONST_CPU_BOARD_STATE_SUPER_BUSY,
         VIEWLINK_STATUS_GIMBAL_ATTITUDE,
         VIEWLINK_STATUS_ALL,
         CONST_TASHKEEL_SERB_NO_SWARM,
         CONST_Unknown_Telemetry } from '../../protocol/messages/js_andruavMessages.js';

import { EVENTS as _js_event } from '../../events/js_eventList.js';
import type { Message, FieldPatch, Dispatch, Op, ReduceResult, WayPointStep } from './types';
import type {
    GpsPayload, PowPayload, NavInfoPayload, CommSignalsStatusPayload,
    CommLineStatusPayload, UdpProxyInfoPayload, HomeLocationPayload,
    DistinationLocationPayload, DroneReportPayload, ErrorPayload,
    GeoFenceHitPayload, ModuleHealthStatusPayload, P2PInRangeNodePayload,
    P2PInRangeBssidPayload, P2PInfoPayload, SdrActionPayload,
    RemoteExecutePayload, RemoteExecuteResultPayload, ViewlinkStatusPayload, GeoFencePayload,
    GeoFenceAttachStatusPayload, WayPointsPayload, SearchTargetListPayload,
    TargetTrackingLocationPayload, CameraListPayload, SoundListPayload,
    ConfigStatusPayload, SignalingPayload, IDPayload, GimbalOrientation,
    PreclandStatusPayload, GnssInjectStatusPayload,
    SupervisorStatusPayload, SupervisorJournalPayload,
    UnitCapabilitiesPayload, RosterPayload,
} from './messages';
import type { CAndruavUnit } from '../model/unit';
import { fn_isFcVehicleType } from '../mission/vehicleClass';

// EVENTS is built dynamically via Array.reduce() in js_eventList.js, so its
// keys are not statically inferable from the .js module (TS sees Readonly<{}>).
// The values are `EVT_N` strings; treat the export as a string->string map.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const js_event: any = _js_event;

/* eslint-disable @typescript-eslint/no-explicit-any */

// Chunked waypoint assembly constants (shared with runtime.js).
// WAYPOINT_NO_CHUNK: full message (no chunking). WAYPOINT_LAST_CHUNK: final
// chunk index that triggers the merged dispatch.
export const WAYPOINT_NO_CHUNK = 0;
export const WAYPOINT_PROGRESS = 2;
export const WAYPOINT_LAST_CHUNK = 999;

/**
 * @param unit - the unit the message was received for.
 * @param msg - the decoded inbound message.
 */
export function fn_reduce(unit: CAndruavUnit, msg: Message): ReduceResult | null {
    if (!fn_isMigrated(msg.type)) {
        // Not yet migrated — runtime falls through to the old switch.
        console.warn("Message type not migrated: " + msg.type);
        return null;
    }
    switch (msg.type) {
        case CONST_TYPE_AndruavMessage_GPS:
            return reduceGPS(unit, msg);
        case CONST_TYPE_AndruavMessage_POW:
            return reducePOW(unit, msg);
        case CONST_TYPE_AndruavMessage_NAV_INFO:
            return reduceNavInfo(unit, msg);
        case CONST_TYPE_AndruavMessage_CommSignalsStatus:
            return reduceCommSignalsStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_Communication_Line_Status:
            return reduceCommLineStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_Chat:
            return reduceChat(unit, msg);
        case CONST_TYPE_AndruavMessage_UdpProxy_Info:
            return reduceUdpProxyInfo(unit, msg);
        case CONST_TYPE_AndruavMessage_TargetTracking_STATUS:
            return reduceTrackingStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_AI_Recognition_STATUS:
            return reduceAIRecognition(unit, msg);
        case CONST_TYPE_AndruavMessage_ID:
            return reduceID(unit, msg);
        case CONST_TYPE_AndruavMessage_CameraFlash:
            return reduceCameraFlash(unit, msg);
        case CONST_TYPE_AndruavMessage_CameraZoom:
            return reduceCameraZoom(unit, msg);
        case CONST_TYPE_AndruavMessage_HomeLocation:
            return reduceHomeLocation(unit, msg);
        case CONST_TYPE_AndruavMessage_DistinationLocation:
            return reduceDistinationLocation(unit, msg);
        case CONST_TYPE_AndruavMessage_DroneReport:
            return reduceDroneReport(unit, msg);
        case CONST_TYPE_AndruavMessage_DE_Supervisor_Status:
            return reduceSupervisorStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_DE_Supervisor_Journal:
            return reduceSupervisorJournal(unit, msg);
        case CONST_TYPE_AndruavMessage_DE_Roster:
            return reduceDERoster(unit, msg);
        case CONST_TYPE_AndruavMessage_DE_Event:
            return reduceDEEvent(unit, msg);
        case CONST_TYPE_AndruavMessage_DE_World:
            return reduceDEWorld(unit, msg);
        case CONST_TYPE_AndruavMessage_DE_Op_Control:
            return reduceDEOpControl(unit, msg);
        case CONST_TYPE_AndruavMessage_Unit_Capabilities:
            return reduceUnitCapabilities(unit, msg);
        case CONST_TYPE_AndruavMessage_GPIO_STATUS:
            return reduceGPIOStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_TELNET_STATUS:
            return reduceTelnetStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_Error:
            return reduceError(unit, msg);
        case CONST_TYPE_AndruavMessage_GEOFenceHit:
            return reduceGeoFenceHit(unit, msg);
        case CONST_TYPE_AndruavMessage_MODULE_HEALTH_STATUS:
            return reduceModuleHealthStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_P2P_InRange_Node:
            return reduceP2PInRangeNode(unit, msg);
        case CONST_TYPE_AndruavMessage_P2P_InRange_BSSID:
            return reduceP2PInRangeBSSID(unit, msg);
        case CONST_TYPE_AndruavMessage_P2P_INFO:
            return reduceP2PInfo(unit, msg);
        case CONST_TYPE_AndruavMessage_SDR_ACTION:
            return reduceSDRAction(unit, msg);
        case CONST_TYPE_AndruavMessage_RemoteExecute:
            return reduceRemoteExecute(unit, msg);
        case CONST_TYPE_AndruavMessage_RemoteExecute_Result:
            return reduceRemoteExecuteResult(unit, msg);
        case CONST_TYPE_AndruavMessage_Viewlink_STATUS:
            return reduceViewlinkStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_PRECLAND_STATUS:
            return reducePreclandStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS:
            return reduceGnssInjectStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_GeoFence:
            return reduceGeoFence(unit, msg);
        case CONST_TYPE_AndruavMessage_ExternalGeoFence:
            return reduceExternalGeoFence(unit, msg);
        case CONST_TYPE_AndruavMessage_GeoFenceAttachStatus:
            return reduceGeoFenceAttachStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_WayPoints:
            return reduceWayPoints(unit, msg);
        case CONST_TYPE_AndruavMessage_SearchTargetList:
            return reduceSearchTargetList(unit, msg);
        case CONST_TYPE_AndruavMessage_TargetTrackingtLocation:
            return reduceTargetTrackingLocation(unit, msg);
        case CONST_TYPE_AndruavMessage_CameraList:
            return reduceCameraList(unit, msg);
        case CONST_TYPE_AndruavMessage_SOUND_LIST:
            return reduceSoundList(unit, msg);
        case CONST_TYPE_AndruavMessage_CONFIG_STATUS:
            return reduceConfigStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_Signaling:
            return reduceSignaling(unit, msg);
        case CONST_TYPE_AndruavMessage_IR_CAMERA_MI48_STATUS:
            return reduceIRCameraStatus(unit, msg);
        case CONST_TYPE_AndruavMessage_CAPTURE_STATUS:
            return reduceCaptureStatus(unit, msg);
        default:
            return null;
    }
}

/**
 * Whether a message type is handled by the new reduce path. Runtime checks
 * this BEFORE doing getOrCreateUnit / message accounting so unmigrated types
 * fall through to the old switch with zero side effects (no double accounting).
 */
export function fn_isMigrated(type: number): boolean {
    return type === CONST_TYPE_AndruavMessage_GPS
        || type === CONST_TYPE_AndruavMessage_POW
        || type === CONST_TYPE_AndruavMessage_NAV_INFO
        || type === CONST_TYPE_AndruavMessage_CommSignalsStatus
        || type === CONST_TYPE_AndruavMessage_Communication_Line_Status
        || type === CONST_TYPE_AndruavMessage_Chat
        || type === CONST_TYPE_AndruavMessage_UdpProxy_Info
        || type === CONST_TYPE_AndruavMessage_TargetTracking_STATUS
        || type === CONST_TYPE_AndruavMessage_AI_Recognition_STATUS
        || type === CONST_TYPE_AndruavMessage_ID
        || type === CONST_TYPE_AndruavMessage_CameraFlash
        || type === CONST_TYPE_AndruavMessage_CameraZoom
        || type === CONST_TYPE_AndruavMessage_HomeLocation
        || type === CONST_TYPE_AndruavMessage_DistinationLocation
        || type === CONST_TYPE_AndruavMessage_DroneReport
        || type === CONST_TYPE_AndruavMessage_DE_Supervisor_Status
        || type === CONST_TYPE_AndruavMessage_DE_Supervisor_Journal
        || type === CONST_TYPE_AndruavMessage_DE_Roster
        || type === CONST_TYPE_AndruavMessage_DE_Event
        || type === CONST_TYPE_AndruavMessage_DE_World
        || type === CONST_TYPE_AndruavMessage_DE_Op_Control
        || type === CONST_TYPE_AndruavMessage_Unit_Capabilities
        || type === CONST_TYPE_AndruavMessage_GPIO_STATUS
        || type === CONST_TYPE_AndruavMessage_TELNET_STATUS
        || type === CONST_TYPE_AndruavMessage_Error
        || type === CONST_TYPE_AndruavMessage_GEOFenceHit
        || type === CONST_TYPE_AndruavMessage_MODULE_HEALTH_STATUS
        || type === CONST_TYPE_AndruavMessage_P2P_InRange_Node
        || type === CONST_TYPE_AndruavMessage_P2P_InRange_BSSID
        || type === CONST_TYPE_AndruavMessage_P2P_INFO
        || type === CONST_TYPE_AndruavMessage_SDR_ACTION
        || type === CONST_TYPE_AndruavMessage_RemoteExecute
        || type === CONST_TYPE_AndruavMessage_RemoteExecute_Result
        || type === CONST_TYPE_AndruavMessage_Viewlink_STATUS
        || type === CONST_TYPE_AndruavMessage_PRECLAND_STATUS
        || type === CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS
        || type === CONST_TYPE_AndruavMessage_GeoFence
        || type === CONST_TYPE_AndruavMessage_ExternalGeoFence
        || type === CONST_TYPE_AndruavMessage_GeoFenceAttachStatus
        || type === CONST_TYPE_AndruavMessage_WayPoints
        || type === CONST_TYPE_AndruavMessage_SearchTargetList
        || type === CONST_TYPE_AndruavMessage_TargetTrackingtLocation
        || type === CONST_TYPE_AndruavMessage_CameraList
        || type === CONST_TYPE_AndruavMessage_SOUND_LIST
        || type === CONST_TYPE_AndruavMessage_CONFIG_STATUS
        || type === CONST_TYPE_AndruavMessage_Signaling
        || type === CONST_TYPE_AndruavMessage_IR_CAMERA_MI48_STATUS
        || type === CONST_TYPE_AndruavMessage_CAPTURE_STATUS;
}

// ---------------------------------------------------------------------------
// GPS — highest frequency, simplest. Pure field writes + one dispatch.
// Matches js_andruav_parser.js CONST_TYPE_AndruavMessage_GPS exactly.
// ---------------------------------------------------------------------------
function reduceGPS(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as GpsPayload;
    const patches: FieldPatch[] = [];

    const isValid = (p.la !== null && p.la !== undefined);
    patches.push({ path: 'm_GPS_Info1.m_isValid', value: isValid });
    patches.push({ path: 'm_GPS_Info1.GPS3DFix', value: p['3D'] });
    patches.push({ path: 'm_GPS_Info1.m_satCount', value: p.SC });
    patches.push({ path: 'm_GPS_Info1.accuracy', value: p.c ?? 0 });
    patches.push({ path: 'm_GPS_Info1.provider', value: p.p });

    patches.push({ path: 'm_Nav_Info.p_Location.lat', value: p.la });
    patches.push({ path: 'm_Nav_Info.p_Location.lng', value: p.ln });
    patches.push({ path: 'm_Nav_Info.p_Location.alt_abs', value: parseFloat(p.a) });
    patches.push({ path: 'm_Nav_Info.p_Location.alt_relative', value: parseFloat(p.r) });
    patches.push({ path: 'm_Nav_Info.p_Location.time', value: p.t ?? msg.receivedAt });

    if (p.s != null) {
        patches.push({ path: 'm_Nav_Info.p_Location.ground_speed', value: parseFloat(p.s) });
    }
    if (p.b != null) {
        patches.push({ path: 'm_Nav_Info.p_Location.bearing', value: parseFloat(p.b) });
    }

    return { patches, events: [{ name: js_event.EE_msgFromUnit_GPS, payload: unit }] };
}

// ---------------------------------------------------------------------------
// POW — power/battery. Mobile + optional FCB battery block.
// ---------------------------------------------------------------------------
function reducePOW(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as PowPayload;
    const patches: FieldPatch[] = [];

    patches.push({ path: 'm_Power._Mobile.p_Battery.BatteryLevel', value: p.BL });
    patches.push({ path: 'm_Power._Mobile.p_Battery.Voltage', value: p.V });
    patches.push({ path: 'm_Power._Mobile.p_Battery.BatteryTemperature', value: p.BT });
    patches.push({ path: 'm_Power._Mobile.p_Battery.Health', value: p.H });
    patches.push({ path: 'm_Power._Mobile.p_Battery.PlugStatus', value: p.PS });
    patches.push({ path: 'm_Power._Mobile.p_Battery.p_hasPowerInfo', value: true });

    if (p.FV != null) {
        patches.push({ path: 'm_Power._FCB.p_Battery.p_hasPowerInfo', value: true });
        patches.push({ path: 'm_Power._FCB.p_Battery.FCB_BatteryVoltage', value: p.FV });
        patches.push({ path: 'm_Power._FCB.p_Battery.FCB_BatteryCurrent', value: p.FI });
        patches.push({ path: 'm_Power._FCB.p_Battery.FCB_BatteryRemaining', value: p.FR });
        if (p.T != null) {
            patches.push({ path: 'm_Power._FCB.p_Battery.FCB_BatteryTemprature', value: p.T });
        }
        if (p.C != null) {
            patches.push({ path: 'm_Power._FCB.p_Battery.FCB_TotalCurrentConsumed', value: p.C });
        }
    } else {
        patches.push({ path: 'm_Power._FCB.p_Battery.p_hasPowerInfo', value: false });
    }

    return { patches, events: [] };
}

// ---------------------------------------------------------------------------
// NAV_INFO — orientation + target nav data.
// ---------------------------------------------------------------------------
function reduceNavInfo(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as NavInfoPayload;
    const patches: FieldPatch[] = [];

    patches.push({ path: 'm_Nav_Info._Target.target_bearing', value: parseFloat(p.d) });
    patches.push({ path: 'm_Nav_Info._Target.wp_dist', value: parseFloat(p.e) });
    patches.push({ path: 'm_Nav_Info.p_Orientation.roll', value: parseFloat(p.a) });
    patches.push({ path: 'm_Nav_Info.p_Orientation.pitch', value: parseFloat(p.b) });
    patches.push({ path: 'm_Nav_Info.p_Orientation.yaw', value: parseFloat(p.y) });
    patches.push({ path: 'm_Nav_Info._Target.alt_error', value: parseFloat(p.f) });

    return { patches, events: [{ name: js_event.EE_unitNavUpdated, payload: unit }] };
}

// ---------------------------------------------------------------------------
// CommSignalsStatus — mobile signal info. No event dispatch in the original.
// m_mobileNetworkTypeRank requires js_helpers.fn_getNetworkType; that helper
// is imported by runtime (not reduce) to keep reduce free of globals. The rank
// patch is added by runtime after reduce returns.
// ---------------------------------------------------------------------------
function reduceCommSignalsStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as CommSignalsStatusPayload;
    const patches: FieldPatch[] = [];

    // p.r is dBm, so a real reading is always negative. Senders emit
    // sentinel values when the modem has no reading (Android's
    // CellSignalStrength.UNAVAILABLE reaches the wire as Integer.MAX_VALUE).
    // The APK contract treats 0 as "no data" (C_SignalStatus init), so clamp
    // every invalid value to it instead of leaking the sentinel downstream.
    const v_level = (typeof p.r === 'number' && Number.isFinite(p.r) && p.r < 0) ? p.r : 0;
    patches.push({ path: 'm_SignalStatus.m_mobile', value: true });
    patches.push({ path: 'm_SignalStatus.m_mobileSignalLevel', value: v_level });
    patches.push({ path: 'm_SignalStatus.m_mobileNetworkType', value: p.s });
    if (p.op != null) patches.push({ path: 'm_SignalStatus.m_operatorName', value: p.op });
    if (p.c != null) patches.push({ path: 'm_SignalStatus.m_countryIso', value: p.c });
    if (p.ds != null) patches.push({ path: 'm_SignalStatus.m_dataState', value: p.ds });

    return { patches, events: [] };
}

// ---------------------------------------------------------------------------
// Communication_Line_Status — websocket + p2p line status. No event dispatch.
// ---------------------------------------------------------------------------
function reduceCommLineStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as CommLineStatusPayload;
    const patches: FieldPatch[] = [];

    if (p.ws != null) patches.push({ path: 'm_SignalStatus.m_websocket', value: p.ws });
    if (p.p2p != null) patches.push({ path: 'm_P2P.m_p2p_disabled', value: !p.p2p });

    return { patches, events: [] };
}

// ---------------------------------------------------------------------------
// Chat — dispatch only, no field writes. Payload may be stringified (decode
// handles that). Original dispatches { unit, message: p_jmsg }.
// ---------------------------------------------------------------------------
function reduceChat(unit: CAndruavUnit, msg: Message): ReduceResult {
    return {
        patches: [],
        events: [{ name: js_event.EE_onChatMessage, payload: { unit, message: msg.payload } }],
    };
}

// ---------------------------------------------------------------------------
// UdpProxy_Info — telemetry proxy fields + one dispatch.
// ---------------------------------------------------------------------------
function reduceUdpProxyInfo(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as UdpProxyInfoPayload;
    const patches: FieldPatch[] = [];

    patches.push({ path: 'm_Telemetry.m_udpProxy_ip', value: p.a });
    patches.push({ path: 'm_Telemetry.m_udpProxy_port', value: p.p });
    patches.push({ path: 'm_Telemetry.m_telemetry_level', value: p.o });
    patches.push({ path: 'm_Telemetry.m_telemetry_auto_level', value: p.e ?? null });
    patches.push({ path: 'm_Telemetry.m_udpProxy_active', value: p.en });
    patches.push({ path: 'm_Telemetry.m_udpProxy_paused', value: p.z ?? false });

    return { patches, events: [{ name: js_event.EE_onProxyInfoUpdated, payload: unit }] };
}

// ---------------------------------------------------------------------------
// TargetTracking_STATUS — calls unit.m_tracker.fn_updateTrackerStatus(payload)
// then dispatches EE_onTrackingStatusChanged. The method call is declared as
// a Dispatch with a `method` field; runtime calls it before dispatching.
// ---------------------------------------------------------------------------
function reduceTrackingStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    return {
        patches: [],
        events: [{
            name: js_event.EE_onTrackingStatusChanged,
            payload: unit,
            method: 'm_tracker.fn_updateTrackerStatus',
            methodArg: msg.payload,
            notifyFields: ['m_tracker.m_enable_gui_tracker', 'm_tracker.m_active', 'm_tracker.m_detected', 'm_tracker.m_ai_driven'],
        }],
    };
}

// ---------------------------------------------------------------------------
// PRECLAND_STATUS — precision-landing module status. Calls
// unit.m_precland.fn_updatePreclandStatus(payload) then dispatches
// EE_unitPreclandStatusChanged. New-style only: de_precland always sends an
// object payload so no string-decode is needed in decode.ts.
// ---------------------------------------------------------------------------
function reducePreclandStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as PreclandStatusPayload;
    if (p === null || typeof p !== 'object' || typeof p.a !== 'number') {
        // Malformed payload — drop it rather than corrupting unit state.
        return { patches: [], events: [] };
    }
    return {
        patches: [],
        events: [{
            name: js_event.EE_unitPreclandStatusChanged,
            payload: unit,
            method: 'm_precland.fn_updatePreclandStatus',
            methodArg: msg.payload,
            notifyFields: [
                'm_precland.m_valid_unit_feedback',
                'm_precland.m_enabled',
                'm_precland.m_state',
                'm_precland.m_fps',
                'm_precland.m_rmse_px',
                'm_precland.m_range_m',
                'm_precland.m_tag_ids',
                'm_precland.m_reason',
                'm_precland.m_last_update',
                'm_precland.m_calib_status',
                'm_precland.m_calib_views_cap',
                'm_precland.m_calib_views_total',
                'm_precland.m_calib_rms',
            ],
        }],
    };
}

// ---------------------------------------------------------------------------
// GNSS_INJECT_STATUS (6549) — de_mavlink GNSS injection status. Calls
// unit.m_gnss_inject.fn_updateGnssInjectStatus(payload) then dispatches
// EE_unitGnssInjectStatusChanged. Two senders share the type: the fix
// path carries fin/fout/age/fix, the RTCM path carries rtcm_*; both may
// carry ntrip/ntrip_err/ntrip_bps. The model merges them.
// ---------------------------------------------------------------------------
function reduceGnssInjectStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as GnssInjectStatusPayload;
    if (p === null || typeof p !== 'object' || typeof p.inj !== 'string') {
        // Malformed payload — drop it rather than corrupting unit state.
        return { patches: [], events: [] };
    }
    return {
        patches: [],
        events: [{
            name: js_event.EE_unitGnssInjectStatusChanged,
            payload: unit,
            method: 'm_gnss_inject.fn_updateGnssInjectStatus',
            methodArg: msg.payload,
            notifyFields: [
                'm_gnss_inject.m_valid_unit_feedback',
                'm_gnss_inject.m_last_update',
                'm_gnss_inject.m_src',
                'm_gnss_inject.m_fix_type',
                'm_gnss_inject.m_sats',
                'm_gnss_inject.m_fc_gps',
                'm_gnss_inject.m_gps_id',
                'm_gnss_inject.m_inject_state',
                'm_gnss_inject.m_fixes_in',
                'm_gnss_inject.m_frames_out',
                'm_gnss_inject.m_fix_age_ms',
                'm_gnss_inject.m_gps_input_rate_hz',
                'm_gnss_inject.m_err',
                'm_gnss_inject.m_rtcm_state',
                'm_gnss_inject.m_rtcm_in',
                'm_gnss_inject.m_rtcm_frames',
                'm_gnss_inject.m_rtcm_blocks',
                'm_gnss_inject.m_rtcm_drops',
                'm_gnss_inject.m_rtcm_bps',
                'm_gnss_inject.m_rtcm_err',
                'm_gnss_inject.m_ntrip_state',
                'm_gnss_inject.m_ntrip_err',
                'm_gnss_inject.m_ntrip_bps',
            ],
        }],
    };
}

// ---------------------------------------------------------------------------
// AI_Recognition_STATUS — the 1077 class-list sub-case is gone (MP-0214:
// the 'perceive' capability advert carries classes[]); what remains is the
// tracking status: m_tracker_ai.fn_updateTrackerStatus(p_jmsg.a) +
// EE_onTrackingAIStatusChanged
// ---------------------------------------------------------------------------
function reduceAIRecognition(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload;
    return {
        patches: [],
        events: [{
            name: js_event.EE_onTrackingAIStatusChanged,
            payload: unit,
            method: 'm_tracker_ai.fn_updateTrackerStatus',
            methodArg: p.a,
            notifyFields: ['m_tracker_ai.m_active', 'm_tracker_ai.m_detected'],
        }],
    };
}

// ---------------------------------------------------------------------------
// ID — the most complex message. Uses ordered `ops` to preserve the exact
// interleaving of field writes, fn_resetOnBoardConnection, unit-method calls,
// and event dispatches from _handleUnitIDMessage.
//
// The facade calls (#prv_onNewUnitAdded's 3 requests, delayed REQUEST_P2P,
// delayed REQUEST_SDR) are returned as effects Commands — see reduceIDEffects
// which effects.js delegates to.
// ---------------------------------------------------------------------------
export function reduceID(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as IDPayload;
    const ops: Op[] = [];
    const triggers: Record<string, boolean> = {
        onVehicleBlocked: false, onFlying: false, onArmed: false,
        onFCB: false, onFlightMode: false, onModuleChanged: false,
        onHomePointChanged: false, onVehicleChanged: false,
        onSwarmStatus: false, onSwarmStatus2: false,
        onBackOnline: false, onDEPilotChanged: false,
    };

    const isNewUnit = !unit.m_defined;
    const oldVehicleType = unit.m_VehicleType;
    const oldUseFCBIMU = unit.m_useFCBIMU;
    const oldIsDE = unit.fn_getIsDE ? unit.fn_getIsDE() : false;

    // Phase 1: initial field writes (lines 1197-1212).
    ops.push({ op: 'set', path: 'm_IsMe', value: false });
    ops.push({ op: 'set', path: 'm_IsGCS', value: p.GS });
    ops.push({ op: 'set', path: 'm_unitName', value: p.UD });
    ops.push({ op: 'set', path: 'Description', value: p.DS });
    ops.push({ op: 'set', path: 'm_VehicleType', value: p.VT });
    // AN-0229 latch: once an FC reported its type the unit stays a vehicle
    if (fn_isFcVehicleType(p.VT)) ops.push({ op: 'set', path: 'm_fcTypeKnown', value: true });
    ops.push({ op: 'set', path: 'm_Video.VideoRecording', value: p.VR });
    ops.push({ op: 'set', path: 'm_GPS_Info1.gpsMode', value: p.GM });
    ops.push({ op: 'set', path: 'm_Permissions', value: p.p });
    ops.push({ op: 'set', path: 'm_IsDisconnectedFromGCS', value: false });
    ops.push({ op: 'set', path: 'm_useFCBIMU', value: p.FI ?? false });
    ops.push({ op: 'set', path: 'm_telemetry_protocol', value: p.TP ?? CONST_Unknown_Telemetry });
    ops.push({ op: 'set', path: 'm_time_sync', value: p.T ?? unit.m_time_sync });
    ops.push({ op: 'set', path: 'm_autoPilot', value: p.AP ?? unit.m_autoPilot });

    // Phase 2: new vs existing unit.
    if (isNewUnit) {
        ops.push({ op: 'set', path: 'm_defined', value: true });
        // setPartyID + list.Add are runtime concerns (impure on the registry).
        // #prv_onNewUnitAdded -> 3 commands (handled by effects).
        ops.push({ op: 'method', method: 'setPartyID', arg: p.senderName ?? msg.senderID });
        ops.push({ op: 'dispatch', name: '__listAdd', payload: unit });
    } else {
        triggers.onVehicleChanged = oldVehicleType !== p.VT;
        triggers.onFCB = oldUseFCBIMU !== (p.FI ?? false) || unit.m_telemetry_protocol !== (p.TP ?? CONST_Unknown_Telemetry);
        if (!oldUseFCBIMU && (p.FI ?? false)) {
            // fn_resetOnBoardConnection wipes the unit then re-applies currentValues.
            // MUST happen here (after phase-1 writes, before phase-3 writes) to
            // match the original exactly.
            ops.push({ op: 'method', method: 'fn_resetOnBoardConnection', arg: {
                FI: p.FI ?? false, TP: p.TP ?? CONST_Unknown_Telemetry,
                T: p.T, AP: p.AP, VT: p.VT, GS: p.GS, UD: p.UD, DS: p.DS, p: p.p },
                notifyFields: ['m_useFCBIMU', 'm_telemetry_protocol', 'm_VehicleType', 'm_autoPilot'] });
        }
    }

    // Phase 3: modules.
    if (p.m1) {
        triggers.onModuleChanged = p.m1.length !== unit.m_modules.m_list.length;
        // callUnitMethod spreads array args, so wrap p.m1 in an array so
        // addModules receives the modules array as its single argument.
        ops.push({ op: 'method', method: 'm_modules.addModules', arg: [p.m1], notifyFields: ['m_modules.has_fcb', 'm_modules.has_viewlink', 'm_modules.has_ai_recognition', 'm_modules.has_p2p', 'm_modules.has_sdr', 'm_modules.m_list'] });
    }

    // Phase 4: home location sub-message.
    // fn_addHomePoint(p_lat, p_lng, p_altitude, p_radius_accuracy, p_altitude_accuracy)
    // — callUnitMethod spreads array args, so pass positional args as an array.
    const sub = p[CONST_TYPE_AndruavMessage_HomeLocation];
    if (sub) {
        ops.push({ op: 'method', method: 'm_Geo_Tags.fn_addHomePoint', arg: [sub.T, sub.O, sub.A, sub.R, sub.H] });
        triggers.onHomePointChanged = true;
    }

    // Phase 5: DE/Andruav version detection.
    if (p.dv) {
        ops.push({ op: 'method', method: 'fn_setIsDE', arg: true });
        if (unit.fn_getVersion && unit.fn_getVersion() !== p.dv) {
            ops.push({ op: 'method', method: 'fn_setVersion', arg: p.dv, notifyFields: ['m_version'] });
            ops.push({ op: 'dispatch', name: '__delayedVersionNotice', payload: { unit, label: `DE SW ver: ${p.dv}` } });
        }
    } else {
        ops.push({ op: 'method', method: 'fn_setIsDE', arg: false });
        if (p.av && unit.fn_getVersion && unit.fn_getVersion() !== p.av) {
            ops.push({ op: 'method', method: 'fn_setVersion', arg: p.av, notifyFields: ['m_version'] });
            ops.push({ op: 'dispatch', name: '__delayedVersionNotice', payload: { unit, label: `Andruav version: ${p.av}` } });
        }
    }
    if (oldIsDE !== (p.dv ? true : false)) {
        triggers.onVehicleChanged = true;
    }

    // Phase 6: GCS blocked, telemetry, shutdown, flight mode.
    if (p.B != null) {
        triggers.onVehicleBlocked = unit.m_Telemetry.m_isGCSBlocked !== p.B;
        ops.push({ op: 'set', path: 'm_Telemetry.m_isGCSBlocked', value: p.B });
    }
    ops.push({ op: 'method', method: 'm_Telemetry.fn_updateTelemetry', arg: p.C ?? 0 });
    if (p.SD != null) {
        triggers.onBackOnline = unit.m_IsShutdown !== p.SD;
        ops.push({ op: 'set', path: 'm_IsShutdown', value: p.SD });
    }
    if (p.FM != null) {
        triggers.onFlightMode = unit.m_flightMode !== p.FM;
        ops.push({ op: 'set', path: 'm_flightMode', value: p.FM });
    }

    // Phase 7: arming.
    let is_armed = false, is_ready_to_arm = false;
    if (typeof p.AR === 'boolean') {
        is_armed = p.AR; is_ready_to_arm = p.AR;
    } else if (typeof p.AR === 'number') {
        is_armed = (p.AR & 0b0010) === 0b10;
        is_ready_to_arm = (p.AR & 0b0001) === 0b1;
    }
    triggers.onArmed = unit.m_isArmed !== is_armed || unit.m_is_ready_to_arm !== is_ready_to_arm;
    ops.push({ op: 'set', path: 'm_isArmed', value: is_armed });
    ops.push({ op: 'set', path: 'm_is_ready_to_arm', value: is_ready_to_arm });

    // Phase 8: flying + durations.
    if (p.FL != null) {
        triggers.onFlying = unit.m_isFlying !== p.FL;
        ops.push({ op: 'set', path: 'm_isFlying', value: p.FL });
    }
    if (p.z) ops.push({ op: 'set', path: 'm_FlyingLastStartTime', value: p.z / 1000 });
    if (p.a) ops.push({ op: 'set', path: 'm_FlyingTotalDuration', value: p.a / 1000 });

    // Phase 9: DE Pilot.
    if (p.DE != null || p.DO != null) {
        const old_de = unit.m_de_pilot_enabled;
        const old_op = unit.m_de_pilot_operation;
        if (p.DE != null) ops.push({ op: 'set', path: 'm_de_pilot_enabled', value: p.DE });
        if (p.DO != null) ops.push({ op: 'set', path: 'm_de_pilot_operation', value: p.DO });
        triggers.onDEPilotChanged = old_de !== (p.DE ?? old_de) || old_op !== (p.DO ?? old_op);
    }

    // Phase 10: swarm.
    if (p.n && p.n !== CONST_TASHKEEL_SERB_NO_SWARM) {
        triggers.onSwarmStatus = unit.m_Swarm.m_formation_as_follower !== p.n;
        ops.push({ op: 'set', path: 'm_Swarm.m_formation_as_follower', value: p.n });
    } else {
        triggers.onSwarmStatus = unit.m_Swarm.m_formation_as_follower !== CONST_TASHKEEL_SERB_NO_SWARM;
        ops.push({ op: 'set', path: 'm_Swarm.m_formation_as_follower', value: CONST_TASHKEEL_SERB_NO_SWARM });
    }
    if (p.o && p.o !== CONST_TASHKEEL_SERB_NO_SWARM) {
        triggers.onSwarmStatus = unit.m_Swarm.m_isLeader !== true;
        ops.push({ op: 'set', path: 'm_Swarm.m_isLeader', value: true });
        ops.push({ op: 'set', path: 'm_Swarm.m_formation_as_leader', value: p.o });
    } else {
        triggers.onSwarmStatus = unit.m_Swarm.m_isLeader !== false;
        ops.push({ op: 'set', path: 'm_Swarm.m_isLeader', value: false });
        ops.push({ op: 'set', path: 'm_Swarm.m_formation_as_leader', value: CONST_TASHKEEL_SERB_NO_SWARM });
    }
    if (p.q && p.q !== '') {
        triggers.onSwarmStatus2 = unit.m_Swarm.m_following !== p.q;
        ops.push({ op: 'set', path: 'm_Swarm.m_following', value: p.q });
    } else {
        triggers.onSwarmStatus2 = unit.m_Swarm.m_following != null;
        ops.push({ op: 'set', path: 'm_Swarm.m_following', value: null });
    }

    // Phase 11: list update + coarse events.
    if (!isNewUnit) {
        ops.push({ op: 'dispatch', name: '__listPutUnit', payload: unit });
        ops.push({ op: 'dispatch', name: js_event.EE_unitUpdated, payload: unit });
    } else {
        ops.push({ op: 'dispatch', name: js_event.EE_andruavUnitAdded, payload: unit });
    }

    // Phase 12: trigger events (mirrors the old eventMap).
    const eventMap: Record<string, any> = {
        onSwarmStatus: js_event.EE_onAndruavUnitSwarmUpdated,
        onSwarmStatus2: js_event.EE_onAndruavUnitSwarmUpdated,
        onFCB: js_event.EE_andruavUnitFCBUpdated,
        onArmed: js_event.EE_andruavUnitArmedUpdated,
        onFlying: js_event.EE_andruavUnitFlyingUpdated,
        onFlightMode: js_event.EE_andruavUnitFightModeUpdated,
        onVehicleChanged: js_event.EE_andruavUnitVehicleTypeUpdated,
        onBackOnline: js_event.EE_unitOnlineChanged,
        onModuleChanged: js_event.EE_onModuleUpdated,
        onHomePointChanged: js_event.EE_HomePointChanged,
        onDEPilotChanged: js_event.EE_onDroneEngagePilotChanged,
    };
    Object.keys(triggers).forEach(key => {
        if (triggers[key] && eventMap[key]) {
            ops.push({ op: 'dispatch', name: eventMap[key], payload: unit });
        }
    });

    return { patches: [], events: [], ops, triggers, isNewUnit };
}

// ---------------------------------------------------------------------------
// CameraFlash / CameraZoom — dispatch only with {p_unit, p_jmsg} payload.
// ---------------------------------------------------------------------------
function reduceCameraFlash(unit: CAndruavUnit, msg: Message): ReduceResult {
    return { patches: [], events: [{ name: js_event.EE_cameraFlashChanged, payload: { p_unit: unit, p_jmsg: msg.payload } }] };
}
function reduceCameraZoom(unit: CAndruavUnit, msg: Message): ReduceResult {
    return { patches: [], events: [{ name: js_event.EE_cameraZoomChanged, payload: { p_unit: unit, p_jmsg: msg.payload } }] };
}

// ---------------------------------------------------------------------------
// HomeLocation — field writes + EE_HomePointChanged.
// ---------------------------------------------------------------------------
function reduceHomeLocation(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as HomeLocationPayload;
    return {
        patches: [
            { path: 'm_Geo_Tags.p_HomePoint.m_isValid', value: true },
            { path: 'm_Geo_Tags.p_HomePoint.lat', value: p.T },
            { path: 'm_Geo_Tags.p_HomePoint.lng', value: p.O },
            { path: 'm_Geo_Tags.p_HomePoint.alt', value: p.A },
        ],
        events: [{ name: js_event.EE_HomePointChanged, payload: unit }],
    };
}

// ---------------------------------------------------------------------------
// DistinationLocation — method call fn_addDestinationPoint + dispatch.
// ---------------------------------------------------------------------------
function reduceDistinationLocation(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as DistinationLocationPayload;
    let destination_type = 0; // CONST_DESTINATION_GUIDED_POINT
    if (p.P !== null && p.P !== undefined) destination_type = p.P;
    return {
        patches: [{ path: 'm_Geo_Tags.p_DestinationPoint.m_isValid', value: true }],
        events: [{
            name: js_event.EE_DistinationPointChanged,
            payload: unit,
            method: 'm_Geo_Tags.fn_addDestinationPoint',
            methodArg: [p.T, p.O, p.A, destination_type],
        }],
    };
}

// ---------------------------------------------------------------------------
// DroneReport — dispatch EE_msgFromUnit_WayPointsUpdated.
// ---------------------------------------------------------------------------
function reduceDroneReport(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as DroneReportPayload;
    return {
        patches: [],
        events: [{ name: js_event.EE_msgFromUnit_WayPointsUpdated, payload: { unit, mir: p.P, status: p.R } }],
    };
}

// ---------------------------------------------------------------------------
// GPIO_STATUS — method call m_GPIOs.addGPIO + dispatch.
// ---------------------------------------------------------------------------
function reduceGPIOStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    return {
        patches: [],
        events: [{
            name: js_event.EE_unitGPIOUpdated,
            payload: unit,
            method: 'm_GPIOs.addGPIO',
            // callUnitMethod spreads array args; addGPIO takes a single
            // array (the gpio list), so wrap it.
            methodArg: [msg.payload.s],
            notifyFields: ['m_GPIOs.m_gpios'],
        }],
    };
}

// ---------------------------------------------------------------------------
// DE_Supervisor_Status (1087) — TASK-P2-12. The whole payload becomes
// m_Supervisor verbatim (the panel reads wire keys directly), plus one
// dispatch following the GPIO_STATUS pattern.
// ---------------------------------------------------------------------------
function reduceSupervisorStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as SupervisorStatusPayload;
    // a {a:"plan"} reply carries only "plan" - it must not wipe the status
    if (p.plan !== undefined && p.plan !== null) {
        return {
            patches: [{ path: 'm_SupervisorPlan', value: p.plan }],
            events: [{ name: js_event.EE_unitSupervisorPlan, payload: { unit, plan: p.plan } }],
        };
    }
    return {
        patches: [{ path: 'm_Supervisor', value: {
            eng: p.eng ?? null, st: p.st ?? null, pkg_hash: p.pkg_hash ?? null,
            op: p.op ?? null, role: p.role ?? null,
            missions: Array.isArray(p.missions) ? p.missions : [],
            run: p.run ?? null,
            mis: p.mis ?? null, mst: p.mst ?? null, step: p.step ?? null,
            seq: p.seq ?? null, stack: Array.isArray(p.stack) ? p.stack : [],
            // MP-0266 — mission-relative nav progress [current,count];
            // absent on older de_comm / no active mission / guided
            mwp: (Array.isArray(p.mwp) && p.mwp.length === 2 &&
                  typeof p.mwp[0] === 'number' && typeof p.mwp[1] === 'number')
                 ? p.mwp : null,
            wait: p.wait ?? null, paged: p.paged === true,
            pause: p.pause ?? null, reason: p.reason ?? null,
            fcmode: p.fcmode ?? null, err: p.err ?? null, t: p.t ?? null,
            // P4A-11 — operation phase + end condition (omitted on the wire
            // while the run has none)
            ph: p.ph ?? null, oend: p.oend === true,
            // SU-05 — the sensor lane's active slots (de.package/2.1);
            // absent on older de_comm reports
            sensors: Array.isArray(p.sensors) ? p.sensors : [],
            // P4B-07 — the separation monitor's live hits [{party,h,v}]
            sep: Array.isArray(p.sep) ? p.sep : [],
            // P4B-09 — pending approval requests (the approval queue
            // panel reads them; absent on older de_comm reports)
            approvals: Array.isArray(p.approvals) ? p.approvals : [],
            // P3-03 / P4A-04/4A-06 / P4A-08 W9 / P4A-12 / P4F-02 — the
            // extended status fields the Run view's vehicle cards read
            caps_ok: (typeof p.caps_ok === 'boolean') ? p.caps_ok : null,
            fences: (typeof p.fences === 'number') ? p.fences : null,
            bus: (p.bus !== null && typeof p.bus === 'object') ? p.bus : null,
            wm: (p.wm !== null && typeof p.wm === 'object') ? p.wm : null,
            facts: (p.facts !== null && typeof p.facts === 'object') ? p.facts : null,
            ph_div: (p.ph_div !== null && typeof p.ph_div === 'object') ? p.ph_div : null,
            // P4F-06 — the launch-grant block (grant state + standby
            // preflight); absent while the role has no launch envelope
            launch: (p.launch !== null && typeof p.launch === 'object') ? p.launch : null,
            // P4A-04 — the event log's fresh latches (delta rows since
            // the unit's last push); the run graph's reception proof
            seen: Array.isArray(p.seen) ? p.seen : [],
        } }],
        events: [{ name: js_event.EE_unitSupervisorUpdated, payload: unit }],
    };
}

// ---------------------------------------------------------------------------
// DE_Supervisor_Journal (1088) — TASK-P2-12. Pages append into
// m_SupervisorJournal keyed on `from`: a page that does not continue the
// buffer (a new download or a run change) starts it over. The download loop
// is driven by EE_unitSupervisorJournal listeners.
// ---------------------------------------------------------------------------
function reduceSupervisorJournal(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as SupervisorJournalPayload;
    // TASK-SG-10 — an {a:"journals"} reply is the retained-run listing;
    // it rides the same event but never touches the page buffer
    if (Array.isArray(p.journals)) {
        return {
            patches: [],
            events: [{ name: js_event.EE_unitSupervisorJournal,
                       payload: { unit, journals: p.journals } }],
        };
    }
    const prev = unit.m_SupervisorJournal;
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const from = typeof p.from === 'number' ? p.from : 0;
    // TASK-SG-10 — an {a:"journal", run} miss answers {run, err}
    // ("not_retained") instead of a page; the buffer stays untouched
    if (typeof p.err === 'string' && p.err !== '') {
        return {
            patches: [],
            events: [{ name: js_event.EE_unitSupervisorJournal,
                       payload: { unit, page: { run: p.run, from, lines, more: false, err: p.err } } }],
        };
    }
    const continued = prev !== null && prev.run === p.run && from === prev.next;
    const buffer = {
        run: p.run ?? null,
        next: from + lines.length,
        lines: continued ? prev!.lines.concat(lines) : lines.slice(),
        more: p.more === true,
    };
    return {
        patches: [{ path: 'm_SupervisorJournal', value: buffer }],
        events: [{ name: js_event.EE_unitSupervisorJournal,
                   payload: { unit, page: { run: p.run, from, lines, more: p.more === true } } }],
    };
}

// ---------------------------------------------------------------------------
// DE_Roster (1092) — P4A-07. Fleet roster entries are a fleet-level store,
// not unit state: hand the decoded payload to the runtime via a
// __fleetRoster pseudo-event (runtime feeds js_fleetRoster).
// ---------------------------------------------------------------------------
function reduceDERoster(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as RosterPayload;
    if (p === null || typeof p !== 'object' || p.v !== 1) {
        return { patches: [], events: [] };
    }
    return {
        patches: [],
        events: [{ name: '__fleetRoster',
                   payload: { unit, senderID: msg.senderID, entry: p, receivedAt: msg.receivedAt } }],
    };
}

// ---------------------------------------------------------------------------
// DE_Event (1090) / DE_World (1093) — P4A-08. Fleet envelopes and operator
// decisions are fleet-level state, not unit state: hand the decoded
// payloads to the runtime via pseudo-events (runtime feeds js_worldModel).
// ---------------------------------------------------------------------------
function reduceDEEvent(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as { v?: number };
    if (p === null || typeof p !== 'object' || p.v !== 1) {
        return { patches: [], events: [] };
    }
    return {
        patches: [],
        events: [{ name: '__fleetEvent',
                   payload: { unit, senderID: msg.senderID, entry: p, receivedAt: msg.receivedAt } }],
    };
}

function reduceDEWorld(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as { v?: number };
    if (p === null || typeof p !== 'object' || p.v !== 1) {
        return { patches: [], events: [] };
    }
    return {
        patches: [],
        events: [{ name: '__fleetWorld',
                   payload: { unit, senderID: msg.senderID, entry: p, receivedAt: msg.receivedAt } }],
    };
}

// ---------------------------------------------------------------------------
// DE_Op_Control (1094) — P4A-09. Unit replies to the two-phase deploy
// (ready/fail/started/status) are deploy-session state, not unit state:
// hand the decoded payload to the runtime via a __opControl pseudo-event
// (runtime feeds js_opDeploy). Malformed payloads are dropped here.
// ---------------------------------------------------------------------------
function reduceDEOpControl(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as { a?: string };
    if (p === null || typeof p !== 'object' || typeof p.a !== 'string') {
        return { patches: [], events: [] };
    }
    return {
        patches: [],
        events: [{ name: '__opControl',
                   payload: { unit, senderID: msg.senderID, entry: p, receivedAt: msg.receivedAt } }],
    };
}

// ---------------------------------------------------------------------------
// Unit_Capabilities (1089) — TASK-P3-02. Per-unit capability registry view.
// Full payload ({full:true}) replaces the caps/state maps; deltas merge —
// a null entry removes that namespace. Merged into m_Capabilities
// {caps, state, t}; dispatches EE_unitCapabilitiesUpdated.
// ---------------------------------------------------------------------------
function reduceUnitCapabilities(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as UnitCapabilitiesPayload;
    const prev = unit.m_Capabilities;

    let caps: Record<string, any>;
    let state: Record<string, any>;
    if (p.full === true || prev === null || prev === undefined) {
        caps = {};
        state = {};
    } else {
        caps = { ...prev.caps };
        state = { ...prev.state };
    }

    if (p.caps !== null && p.caps !== undefined && typeof p.caps === 'object') {
        for (const ns of Object.keys(p.caps)) {
            if (p.caps[ns] === null) delete caps[ns];
            else caps[ns] = p.caps[ns];
        }
    }
    if (p.state !== null && p.state !== undefined && typeof p.state === 'object') {
        for (const ns of Object.keys(p.state)) {
            if (p.state[ns] === null) {
                delete state[ns];
            } else {
                state[ns] = { ...(state[ns] ?? {}), ...(p.state[ns] as Record<string, any>) };
            }
        }
    }

    return {
        patches: [{ path: 'm_Capabilities', value: { caps, state, t: msg.receivedAt } }],
        events: [{ name: js_event.EE_unitCapabilitiesUpdated, payload: unit }],
    };
}


// IR fusion status (6529) and de_capture action results (6551). The panels
// render only these received values, never values they just transmitted.
function reduceIRCameraStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as any;
    if (p === null || typeof p !== 'object') return { patches: [], events: [] };
    if (p.e === 0) {
        return {
            patches: [{ path: 'm_IRCamera.m_fusion', value: p }],
            events: [{ name: js_event.EE_unitUpdated, payload: unit }],
        };
    }
    if (p.e === 1) {
        return {
            patches: [{ path: 'm_IRCamera.m_last_result', value: p }],
            events: [{ name: js_event.EE_unitUpdated, payload: unit }],
        };
    }
    return { patches: [], events: [] };
}

function reduceCaptureStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as any;
    if (p === null || typeof p !== 'object') return { patches: [], events: [] };
    if (p.e === 4) {
        return {
            patches: [{ path: 'm_Capture.m_last_result', value: p }],
            events: [{ name: js_event.EE_unitUpdated, payload: unit }],
        };
    }
    return { patches: [], events: [] };
}

// ---------------------------------------------------------------------------
// TELNET_STATUS — dispatch only.
// ---------------------------------------------------------------------------
function reduceTelnetStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    return {
        patches: [],
        events: [{ name: js_event.EE_unitTelnetStatus, payload: { unit, msg: msg.payload } }],
    };
}

// ---------------------------------------------------------------------------
// Error — dispatch EE_andruavUnitError.
// ---------------------------------------------------------------------------
function reduceError(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as ErrorPayload;
    const isCpuSummary = p.MI === CONST_MESSAGE_ID_CPU_SUMMARY;
    const isCpuAlert = p.MI === CONST_MESSAGE_ID_CPU_SUPER_BUSY || p.MI === CONST_MESSAGE_ID_CPU_FREE;
    // MI (message_ID) is optional on the wire; only surface it when present
    // so 1008 without MI produces the exact same err payload as before.
    const err: Record<string, any> = { errorNo: p.EN, infoType: p.IT, notification_Type: p.NT, Description: p.DS };
    if (typeof p.MI === 'number') err.messageID = p.MI;
    const events: Dispatch[] = [];
    if (!isCpuSummary) {
        // MI=3 is the periodic unit CPU summary - telemetry, not an alert:
        // no message-log line, no speech.
        events.push({
            name: js_event.EE_andruavUnitError,
            payload: { unit, err },
        });
    }
    const patches: FieldPatch[] = [];
    if (isCpuAlert || (isCpuSummary && p.CP != null)) {
        const cp = p.CP;
        const prev = unit.m_cpu;
        // unit CPU state patched on MI 1/2 transitions and the MI 3 summary;
        // when CP is absent (alert only) the last summary's usage/boards
        // are kept so one m_cpu object stays the single source of truth.
        patches.push({
            path: 'm_cpu',
            value: {
                usage: cp != null && typeof cp.u === 'number' ? cp.u : (prev ? prev.usage : null),
                busy: isCpuAlert ? p.MI === CONST_MESSAGE_ID_CPU_SUPER_BUSY : cp != null && cp.s === CONST_CPU_BOARD_STATE_SUPER_BUSY,
                boards: cp != null && Array.isArray(cp.b) ? cp.b.map((b) => ({
                    id: b.id,
                    usage: b.u,
                    busy: b.s === CONST_CPU_BOARD_STATE_SUPER_BUSY,
                    stale: b.st === true,
                    modules: Array.isArray(b.m) ? b.m : [],
                })) : (prev ? prev.boards : []),
                receivedAt: msg.receivedAt,
            },
        });
        events.push({ name: js_event.EE_unitUpdated, payload: unit });
    }
    return {
        patches,
        events,
    };
}

// ---------------------------------------------------------------------------
// GEOFenceHit — dispatch EE_andruavUnitGeoFenceHit.
// ---------------------------------------------------------------------------
function reduceGeoFenceHit(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as GeoFenceHitPayload;
    let m_shouldKeepOutside = false;
    if (typeof p.o === 'number') m_shouldKeepOutside = (p.o === 1);
    else if (typeof p.o === 'boolean') m_shouldKeepOutside = p.o;
    const geoFenceHitInfo: Record<string, any> = {
        hasValue: true, fenceName: p.n, m_inZone: p.z, m_shouldKeepOutside,
        distance: p.d ?? Number.NaN,
    };
    return {
        patches: [],
        events: [{ name: js_event.EE_andruavUnitGeoFenceHit, payload: { unit, fenceHit: geoFenceHitInfo } }],
    };
}

// ---------------------------------------------------------------------------
// MODULE_HEALTH_STATUS — field writes + EE_unitUpdated.
// ---------------------------------------------------------------------------
function reduceModuleHealthStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as ModuleHealthStatusPayload;
    if (!p || !p.k) return { patches: [], events: [] };
    return {
        patches: [{
            path: `m_moduleHealth.${p.k}`,
            value: { rss: p.rs, peak: p.pk, vmswap: p.sw, threads: p.th, slope: p.sl, trend: p.tr, status: p.hs, uptime: p.up, timestamp: msg.receivedAt },
        }],
        events: [{ name: js_event.EE_unitUpdated, payload: unit }],
    };
}

// ---------------------------------------------------------------------------
// P2P_InRange_Node — merge detected nodes into m_P2P.m_detected_node.
// ---------------------------------------------------------------------------
function reduceP2PInRangeNode(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as P2PInRangeNodePayload;
    if (!p || typeof p !== 'object') return { patches: [], events: [] };
    const node: Record<string, any> = {};
    try {
        Object.entries(p).forEach(([partyID, n]: [string, any]) => {
            n.t = n.t ?? 0;
            node[partyID] = { mac: n.m, partyID: n.p, connected: n.c, last_time: n.t };
        });
    } catch (e) { /* ignore */ }
    return {
        patches: [{ path: 'm_P2P.m_detected_node', value: { ...(unit.m_P2P.m_detected_node || {}), ...node } }],
        events: [{ name: js_event.EE_unitP2PUpdated, payload: unit }],
    };
}

// ---------------------------------------------------------------------------
// P2P_InRange_BSSID — merge detected BSSIDs into m_P2P.m_detected_bssid.
// ---------------------------------------------------------------------------
function reduceP2PInRangeBSSID(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as P2PInRangeBssidPayload;
    if (!p) return { patches: [], events: [] };
    const bssid: Record<string, any> = {};
    try {
        Object.entries(p).forEach(([partyID, b]: [string, any]) => {
            bssid[partyID] = { partyID: b.p, bssid: b.b, ssid: b.s, channel: b.c, rssi: b.r, last_time: b.t };
        });
    } catch (e) { /* ignore */ }
    return {
        patches: [{ path: 'm_P2P.m_detected_bssid', value: { ...(unit.m_P2P.m_detected_bssid || {}), ...bssid } }],
        events: [{ name: js_event.EE_unitP2PUpdated, payload: unit }],
    };
}

// ---------------------------------------------------------------------------
// P2P_INFO — field writes + EE_unitP2PUpdated.
// ---------------------------------------------------------------------------
function reduceP2PInfo(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as P2PInfoPayload;
    const patches: FieldPatch[] = [
        { path: 'm_P2P.m_initialized', value: true },
        { path: 'm_P2P.m_connection_type', value: p.c },
        { path: 'm_P2P.m_address_1', value: p.a1 },
        { path: 'm_P2P.m_address_2', value: p.a2 },
        { path: 'm_P2P.m_wifi_channel', value: p.wc },
        { path: 'm_P2P.m_wifi_password', value: p.wp },
        { path: 'm_P2P.m_parent_address', value: p.pa },
        { path: 'm_P2P.m_parent_connected', value: p.pc },
        { path: 'm_P2P.m_logical_parent_address', value: p.lp },
        { path: 'm_P2P.m_firmware', value: p.f },
        { path: 'm_P2P.m_driver_connected', value: p.a },
        { path: 'm_P2P.m_p2p_connected', value: p.o },
        { path: 'm_P2P.m_p2p_disabled', value: (p.d !== null && p.d !== undefined) ? p.d : false },
    ];
    return { patches, events: [{ name: js_event.EE_unitP2PUpdated, payload: unit }] };
}

// ---------------------------------------------------------------------------
// SDR_ACTION — sub-switch with 3 cases. No facade call (the old null-unit
// requestID is dead code — fn_getOrCreateUnit always returns a unit).
// ---------------------------------------------------------------------------
function reduceSDRAction(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as SdrActionPayload;
    switch (p.a) {
        case CONST_SDR_ACTION_SDR_INFO: {
            const patches: FieldPatch[] = [
                { path: 'm_SDR.m_initialized', value: true },
                { path: 'm_SDR.m_center_frequency', value: p.fc },
                { path: 'm_SDR.m_display_bars', value: p.r },
                { path: 'm_SDR.m_gain', value: p.g },
                { path: 'm_SDR.m_sample_rate', value: p.s },
                { path: 'm_SDR.m_driver', value: p.n },
                { path: 'm_SDR.m_status', value: p.c },
                { path: 'm_SDR.m_interval', value: p.t },
                { path: 'm_SDR.m_trigger_level', value: p.l },
            ];
            return { patches, events: [] };
        }
        case CONST_SDR_ACTION_LIST_SDR_DEVICES: {
            const patches: FieldPatch[] = [{ path: 'm_SDR.m_available_drivers', value: p.dr === null ? [] : p.dr }];
            return { patches, events: [] };
        }
        case CONST_SDR_ACTION_TRIGGER: {
            // addDetectedSignal is an impure unit method — use method dispatch.
            return {
                patches: [],
                events: [{
                    name: js_event.EE_unitSDRTrigger,
                    payload: unit,
                    method: 'm_SDR.addDetectedSignal',
                    methodArg: [p.f, p.v, p.ln, p.la, p.A, p.r, p.d],
                }],
            };
        }
        default:
            return { patches: [], events: [] };
    }
}

// ---------------------------------------------------------------------------
// RemoteExecute — sub-switch. The ID case calls API_sendID (facade) -> Command.
// ---------------------------------------------------------------------------
function reduceRemoteExecute(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as RemoteExecutePayload;
    // The only live case in the sub-switch is CONST_TYPE_AndruavMessage_ID ->
    // API_sendID. That becomes a Command returned by effects.
    return { patches: [], events: [], remoteExecuteC: p.C };
}

// ---------------------------------------------------------------------------
// RemoteExecute_Result — generic command ack; dispatch EE_unitRemoteExecuteResult.
// ---------------------------------------------------------------------------
function reduceRemoteExecuteResult(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as RemoteExecuteResultPayload;
    return {
        patches: [],
        events: [{
            name: js_event.EE_unitRemoteExecuteResult,
            payload: { unit, result: { C: p.C, er: p.er, DS: p.DS, rq: p.rq } },
        }],
    };
}

// ---------------------------------------------------------------------------
// Viewlink_STATUS — gimbal attitude + LRF, method calls + dispatch.
// ---------------------------------------------------------------------------
function reduceViewlinkStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as ViewlinkStatusPayload;
    switch (p.a) {
        case VIEWLINK_STATUS_GIMBAL_ATTITUDE: {
            return {
                patches: [],
                events: [{
                    name: js_event.EE_viewLinkGimbalAttitude,
                    payload: { unit, gm: { y: p.y ?? 0, p: p.p ?? 0, r: p.r ?? 0 } },
                    method: 'm_Gimbal.setOrientation',
                    methodArg: [p.y ?? 0, p.p ?? 0, p.r ?? 0],
                }],
            };
        }
        case VIEWLINK_STATUS_ALL: {
            const gmSrc: GimbalOrientation = p.gm || {};
            const lrt: { d?: number; a?: number } = p.lrf || {};
            const events: Dispatch[] = [
                { name: js_event.EE_viewLinkGimbalAttitude, payload: { unit, gm: { y: gmSrc.y ?? 0, p: gmSrc.p ?? 0, r: gmSrc.r ?? 0 }, tr: p.tr || p.tracking || {}, lrf: p.lrf || {}, ai: p.ai || {}, g: p.g || {} }, method: 'm_Gimbal.setOrientation', methodArg: [gmSrc.y ?? 0, gmSrc.p ?? 0, gmSrc.r ?? 0] },
                { name: '__viewlinkLRF', payload: unit, method: 'm_Gimbal.setLRF', methodArg: [lrt.d, lrt.a] },
            ];
            return { patches: [], events };
        }
        default:
            return { patches: [], events: [] };
    }
}

// ---------------------------------------------------------------------------
// GeoFence / ExternalGeoFence / GeoFenceAttachStatus
//
// fn_parseFenceInfo is the pure body of the old #prv_parseFenceInfo: it builds
// a geoFenceInfo object from the payload. It does NOT dispatch — the reducer
// wraps its output in an EE_andruavUnitGeoFenceUpdated event.
// ---------------------------------------------------------------------------
function fn_parseFenceInfo(p_jmsg: GeoFencePayload, p_andruavUnit: any): Record<string, any> {
    let fencetype;
    let m_shouldKeepOutside = false;

    let v_geoFenceName = p_jmsg.n;
    let v_maximumDistance = p_jmsg.r ?? 0;
    if (p_jmsg.o != null) {
        if (typeof p_jmsg.o === 'number') {
            m_shouldKeepOutside = (p_jmsg.o === 1);
        } else if (typeof p_jmsg.o === 'boolean') {
            m_shouldKeepOutside = p_jmsg.o;
        }
    }
    if (p_jmsg.t != null) {
        switch (p_jmsg.t) {
            case 1: fencetype = CONST_TYPE_LinearFence; break;
            case 2: fencetype = CONST_TYPE_PolygonFence; break;
            case 3: fencetype = CONST_TYPE_CylinderFence; break;
        }
    }

    let geoFenceInfo: Record<string, any> = {};
    let LngLatPoints: { lat: number; lng: number; alt: number }[] = [];
    let count = (fencetype === CONST_TYPE_CylinderFence) ? 1 : p_jmsg.c;
    for (let i = 0; i < count; ++i) {
        let lnglat: { lat: number; lng: number; alt: number } = { lat: 0, lng: 0, alt: 0 };
        const point = p_jmsg[i];
        lnglat.lat = parseFloat(point.a);
        lnglat.lng = parseFloat(point.g);
        const lRaw = point.l;
        if (lRaw != null) lnglat.alt = parseFloat(lRaw);
        else lnglat.alt = 0;
        LngLatPoints.push(lnglat);
    }
    geoFenceInfo.m_shouldKeepOutside = m_shouldKeepOutside;
    geoFenceInfo.fencetype = fencetype;
    geoFenceInfo.LngLatPoints = LngLatPoints;
    geoFenceInfo.m_geoFenceName = v_geoFenceName;
    geoFenceInfo.m_maximumDistance = v_maximumDistance;
    geoFenceInfo.isEditable = (p_andruavUnit === null || p_andruavUnit === undefined);
    return geoFenceInfo;
}

function reduceGeoFence(unit: CAndruavUnit, msg: Message): ReduceResult {
    const fence = fn_parseFenceInfo(msg.payload as GeoFencePayload, unit);
    return {
        patches: [],
        events: [{ name: js_event.EE_andruavUnitGeoFenceUpdated, payload: { unit, fence } }],
    };
}

function reduceExternalGeoFence(unit: CAndruavUnit, msg: Message): ReduceResult {
    // senderName === '_sys_' guard is a transport-level concern checked by
    // runtime before calling reduce. unit is null -> isEditable = true.
    const fence = fn_parseFenceInfo(msg.payload as GeoFencePayload, null);
    return {
        patches: [],
        events: [{ name: js_event.EE_andruavUnitGeoFenceUpdated, payload: { unit: null, fence } }],
    };
}

// GeoFenceAttachStatus reads/writes the shared fence registry — that is an
// impure runtime concern. The reducer returns a declarative attach/detach
// intent as a runtime-only pseudo-event; runtime applies it to
// js_geoFenceRegistry and dispatches __facadeRequestGeoFences when a fence
// is missing.
function reduceGeoFenceAttachStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as GeoFenceAttachStatusPayload;
    return {
        patches: [],
        events: [{
            name: '__geoFenceAttach',
            payload: { unit, fenceName: p.n, isAttached: p.a },
        }],
    };
}

// ---------------------------------------------------------------------------
// WayPoints — chunked waypoint download.
//
// fn_decodeWaypointStep is the pure 10-case sub-switch over waypointType.
// fn_decodeWaypoints decodes the full payload into { wps, isChunk }.
// reduceWayPoints returns the decoded waypoints; runtime owns the cache
// and the dispatch decision (full message dispatches immediately, chunked
// dispatches only on the last chunk).
// ---------------------------------------------------------------------------
function fn_decodeWaypointStep(item: any): WayPointStep {
    const wayPointStep = {} as WayPointStep;
    wayPointStep.waypointType = item.t;
    wayPointStep.m_frameType = item.ft;
    switch (wayPointStep.waypointType) {
        case CONST_WayPoint_TYPE_WAYPOINTSTEP:
            wayPointStep.m_Sequence = item.s;
            wayPointStep.Longitude = item.g;
            wayPointStep.Latitude = item.a;
            wayPointStep.Altitude = item.l;
            wayPointStep.Heading = item.h;
            wayPointStep.TimeToStay = item.y;
            break;
        case CONST_WayPoint_TYPE_SPLINE:
            wayPointStep.m_Sequence = item.s;
            wayPointStep.Longitude = item.g;
            wayPointStep.Latitude = item.a;
            wayPointStep.Altitude = item.l;
            wayPointStep.TimeToStay = item.y;
            break;
        case CONST_WayPoint_TYPE_TAKEOFF:
            wayPointStep.m_Sequence = item.s;
            wayPointStep.Altitude = item.l;
            wayPointStep.Pitch = item.p;
            break;
        case CONST_WayPoint_TYPE_LANDING:
            wayPointStep.m_Sequence = item.s;
            break;
        case CONST_WayPoint_TYPE_RTL:
            wayPointStep.m_Sequence = item.s;
            break;
        case CONST_WayPoint_TYPE_CAMERA_TRIGGER:
            wayPointStep.m_Sequence = item.s;
            break;
        case CONST_WayPoint_TYPE_CAMERA_CONTROL:
            wayPointStep.m_Sequence = item.s;
            break;
        case CONST_WayPoint_TYPE_GUIDED:
            wayPointStep.m_Sequence = item.s;
            wayPointStep.Enable = item.e;
            break;
        case CONST_WayPoint_TYPE_ChangeAlt:
            wayPointStep.m_Sequence = item.s;
            wayPointStep.AscentDescentRate = item.r;
            break;
        case CONST_WayPoint_TYPE_CMissionAction_CONTINUE_AND_CHANGE_ALT:
            wayPointStep.m_Sequence = item.s;
            wayPointStep.AscentorDescent = item.c;
            wayPointStep.DesiredAltitude = item.a;
            break;
        case CONST_WayPoint_TYPE_CIRCLE:
            wayPointStep.m_Sequence = item.s;
            wayPointStep.Longitude = item.g;
            wayPointStep.Latitude = item.a;
            wayPointStep.Altitude = item.l;
            wayPointStep.m_Header_Required = item.q ?? false;
            wayPointStep.m_Xtrack_Location = item.x ?? 0;
            wayPointStep.m_Radius = item.r;
            wayPointStep.m_Turns = item.n;
            break;
    }
    return wayPointStep;
}

function reduceWayPoints(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as WayPointsPayload;
    const isChunk = p.i ?? WAYPOINT_NO_CHUNK;
    if (isChunk === WAYPOINT_PROGRESS) {
        // read-progress frame: carries no waypoint items, n stays 0
        return { patches: [], events: [],
                 waypoint_progress: { phase: p.ph ?? '', items_read: p.c ?? 0, items_total: p.t ?? 0 } };
    }
    const count = p.n;
    const wps: WayPointStep[] = [];
    for (let i = 0; i < count; ++i) {
        if (p[i] != null) {
            wps.push(fn_decodeWaypointStep(p[i]));
        }
    }
    // Return the decoded waypoints; runtime owns the cache + dispatch.
    return { patches: [], events: [], waypoints: { wps, isChunk } };
}

// ---------------------------------------------------------------------------
// SearchTargetList / TargetTrackingtLocation — experimental tracking messages.
//
// Both are gated by CONST_EXPERIMENTAL_FEATURES_ENABLED. That flag check is a
// transport-level decision (drop the message before any side effect) and
// lives in runtime.js, not here. reduce stays pure: it uses msg.receivedAt
// instead of the wall clock for lastUpdate.
// ---------------------------------------------------------------------------
function reduceSearchTargetList(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as SearchTargetListPayload;
    if (p.t == null) return { patches: [], events: [] };
    const targets: Record<string, any> = {};
    for (const item of p.t) {
        const c_search_target: Record<string, any> = {};
        c_search_target.m_name = item.n;
        c_search_target.m_type = item.t ?? 'na';
        targets[c_search_target.m_name] = c_search_target;
    }
    return {
        patches: [{ path: 'm_DetectedTargets.m_searchable_targets', value: targets }],
        events: [{ name: js_event.EE_SearchableTarget, payload: unit }],
    };
}

function reduceTargetTrackingLocation(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as TargetTrackingLocationPayload;
    const items = p.t;
    const list: any[] = [];
    for (const item of items) {
        const c_target: Record<string, any> = {};
        c_target.x1 = item.a;
        c_target.y1 = item.b;
        if (item.r != null) {
            c_target.m_radius = item.r;
        } else {
            c_target.x2 = item.c;
            c_target.y2 = item.d;
        }
        if (item.p != null) {
            c_target.m_propability = item.p;
        }
        c_target.m_name = item.n ?? 'default';
        c_target.lastUpdate = msg.receivedAt; // pure: use receivedAt, not the wall clock
        list.push(c_target);
    }
    return {
        patches: [{ path: 'm_DetectedTargets.m_targets.m_list', value: list }],
        events: [{ name: js_event.EE_DetectedTarget, payload: unit }],
    };
}

// ---------------------------------------------------------------------------
// CameraList / SOUND_LIST — field writes + dispatch + optional request/reply.
//
// The reply callback (R === true) is an impure runtime concern. The reducer
// signals it as a __callbackReply pseudo-event; runtime calls
// js_callbackRegistry.fn_fireOnce. This keeps reduce pure.
// ---------------------------------------------------------------------------
function reduceCameraList(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as CameraListPayload;
    // The old case skips everything when T is empty (no available camera).
    if (!p.T || p.T.length === 0) return { patches: [], events: [] };
    const patches: FieldPatch[] = [{ path: 'm_Video.m_videoTracks', value: p.T }];
    const events: Dispatch[] = [{ name: js_event.EE_unitUpdated, payload: unit }];
    if (p.R === true) {
        events.push({ name: '__callbackReply', payload: {
            messageType: CONST_TYPE_AndruavMessage_CameraList,
            session: { status: 'connected', m_unit: unit } } });
    }
    return { patches, events };
}

function reduceSoundList(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as SoundListPayload;
    const patches: FieldPatch[] = [{ path: 'm_Sound.m_files', value: Array.isArray(p.T) ? p.T : [] }];
    const events: Dispatch[] = [{ name: js_event.EE_onSoundListUpdated, payload: unit }];
    if (p.R === true) {
        events.push({ name: '__callbackReply', payload: {
            messageType: CONST_TYPE_AndruavMessage_SOUND_LIST,
            session: { status: 'connected', m_unit: unit } } });
    }
    return { patches, events };
}

// ---------------------------------------------------------------------------
// CONFIG_STATUS — request/reply for module config templates.
//
// The reply (R === true) needs the unit's module registry, which is an
// impure runtime concern. The reducer returns a __configStatusReply
// pseudo-event; runtime resolves the module, sets the template, and fires
// the callback once via js_callbackRegistry.
// ---------------------------------------------------------------------------
function reduceConfigStatus(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as ConfigStatusPayload;
    if (p.R !== true) return { patches: [], events: [] };
    return {
        patches: [],
        events: [{ name: '__configStatusReply', payload: {
            unit, moduleKey: p.k, template: p.b } }],
    };
}

// Signaling — WebRTC SDP/ICE/hangup delivery. The signal is payload.w when
// present (wrapped form), otherwise the bare payload. Dispatch
// EE_andruavSignalling with { unit, signal }; js_webrtcthin2 subscribes and
// invokes the existing handler.
function reduceSignaling(unit: CAndruavUnit, msg: Message): ReduceResult {
    const p = msg.payload as SignalingPayload;
    const signal = (p && p.w != null) ? p.w : p;
    return {
        patches: [],
        events: [{ name: js_event.EE_andruavSignalling, payload: { unit, signal } }],
    };
}

/**
 * Effects for the ID message — the facade calls that were inline in
 * _handleUnitIDMessage and #prv_onNewUnitAdded. Returns Command[].
 * Takes the reduce result (for isNewUnit) and the post-ops unit (for module
 * flags set by addModules). Called by effects.js (which stays pure).
 */
export function reduceIDEffects(unit: CAndruavUnit, reduceResult?: ReduceResult): import('./types').Command[] {
    const cmds: import('./types').Command[] = [];
    if (reduceResult && reduceResult.isNewUnit) {
        // #prv_onNewUnitAdded: 3 requests.
        cmds.push({ kind: 'REQUEST_GEOFENCE_STATUS' });
        cmds.push({ kind: 'REQUEST_UDP_PROXY_STATUS' });
        cmds.push({ kind: 'REQUEST_WAYPOINTS' });
        // TASK-P3-02: pull the unit's capability registry (1089 {r:true});
        // units/de_comm without Phase-3 support simply ignore it.
        cmds.push({ kind: 'REQUEST_CAPABILITIES' });
    }
    // Delayed P2P request if module has p2p and not yet initialized.
    if (unit.m_modules.has_p2p && !unit.m_P2P.m_initialized) {
        cmds.push({ kind: 'REQUEST_P2P', delayMs: 1000 });
    }
    // Delayed SDR request if module has sdr and not yet initialized.
    if (unit.m_modules.has_sdr && !unit.m_SDR.m_initialized) {
        cmds.push({ kind: 'REQUEST_SDR', delayMs: 1000 });
    }
    return cmds;
}
