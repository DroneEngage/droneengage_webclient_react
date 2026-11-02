/***************************************************
 * FC mission read-back -> planner map markers.
 *
 * A mission uploaded straight to the flight controller (e.g. Mission
 * Planner through the UDP proxy) is not a DE plan: DE drops its own plan
 * and the unit reports the FC mission as waypoint steps (1027). This turns
 * those steps into planner items so the mission can be edited on the map
 * and added to a de.operation/2 mission ("Add from map" / "Save map").
 *
 * Pure: no map or mission dependencies.
 *
 * Planner markers always have a position, but some FC items do not:
 *  - TAKEOFF (0,0 = where the vehicle is) is placed on the next positioned
 *    item (the first leg starts there anyway),
 *  - LAND / RTL on the previous positioned item,
 *  - DO / camera / guided-enable items cannot be expressed as markers and
 *    are skipped (reported in `skipped`).
 * The v2 import ignores the position of rtl, and treats takeoff/land
 * positions as optional, so this placement does not change what is flown.
 *****************************************************/

import * as js_andruavMessages from '../protocol/messages/js_andruavMessages.js';

const C_MSG = js_andruavMessages;

// types that carry their own position
const C_POSITIONED = new Set([
    C_MSG.CONST_WayPoint_TYPE_WAYPOINTSTEP,
    C_MSG.CONST_WayPoint_TYPE_SPLINE,
    C_MSG.CONST_WayPoint_TYPE_CIRCLE,
]);

const C_TYPE_NAMES = {
    [C_MSG.CONST_WayPoint_TYPE_CAMERA_TRIGGER]: 'camera trigger',
    [C_MSG.CONST_WayPoint_TYPE_CAMERA_CONTROL]: 'camera control',
    [C_MSG.CONST_WayPoint_TYPE_GUIDED]: 'guided enable',
    [C_MSG.CONST_WayPoint_TYPE_ChangeAlt]: 'change altitude',
    [C_MSG.CONST_WayPoint_TYPE_CMissionAction_CONTINUE_AND_CHANGE_ALT]: 'continue and change altitude',
};

export function fn_fcTypeName(p_type) {
    return C_TYPE_NAMES[p_type] ?? `type ${p_type}`;
}

function fn_hasPos(p_step) {
    const lat = Number(p_step.Latitude), lng = Number(p_step.Longitude);
    return Number.isFinite(lat) && Number.isFinite(lng)
        && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
        && !(lat === 0 && lng === 0);   // 0,0 = "current position" in MAVLink
}

function fn_num(p_value, p_default) {
    const v = Number(p_value);
    return Number.isFinite(v) ? v : p_default;
}

/**
 * @param {Array} p_wps WayPointStep[] from EE_msgFromUnit_WayPoints
 *        ({waypointType, m_Sequence, Latitude, Longitude, Altitude, m_frameType, ...})
 * @returns {{items: Array<{lat, lng, alt, missionType, frameType, seq}>,
 *            skipped: Array<{seq, type, reason}>}}
 */
export function fn_fcWayPointsToPlanItems(p_wps) {
    const c_items = [];
    const c_skipped = [];
    const c_steps = (Array.isArray(p_wps) ? p_wps : [])
        .filter((s) => s !== null && typeof s === 'object')
        .slice()
        .sort((a, b) => fn_num(a.m_Sequence, 0) - fn_num(b.m_Sequence, 0));

    // ArduPilot keeps home at seq 0 (a NAV_WAYPOINT) - not part of the plan
    const c_body = c_steps.filter((s) => !(fn_num(s.m_Sequence, -1) === 0
        && s.waypointType === C_MSG.CONST_WayPoint_TYPE_WAYPOINTSTEP));

    const fn_prevPos = (i) => {
        for (let k = i - 1; k >= 0; --k) if (C_POSITIONED.has(c_body[k].waypointType) && fn_hasPos(c_body[k])) return c_body[k];
        return null;
    };
    const fn_nextPos = (i) => {
        for (let k = i + 1; k < c_body.length; ++k) if (C_POSITIONED.has(c_body[k].waypointType) && fn_hasPos(c_body[k])) return c_body[k];
        return null;
    };

    c_body.forEach((s, i) => {
        const c_type = s.waypointType;
        const c_seq = fn_num(s.m_Sequence, i);
        const c_frame = fn_num(s.m_frameType, 3);
        let v_at = null;
        let v_alt = fn_num(s.Altitude, NaN);

        switch (c_type) {
            case C_MSG.CONST_WayPoint_TYPE_WAYPOINTSTEP:
            case C_MSG.CONST_WayPoint_TYPE_SPLINE:
            case C_MSG.CONST_WayPoint_TYPE_CIRCLE:
                // 0,0 on a waypoint = "here": use the previous position
                v_at = fn_hasPos(s) ? s : fn_prevPos(i);
                break;
            case C_MSG.CONST_WayPoint_TYPE_TAKEOFF:
                v_at = fn_nextPos(i) ?? fn_prevPos(i);
                break;
            case C_MSG.CONST_WayPoint_TYPE_LANDING:
            case C_MSG.CONST_WayPoint_TYPE_RTL:
                v_at = fn_prevPos(i) ?? fn_nextPos(i);
                // land/rtl report no altitude; keep the leg's altitude
                if (!Number.isFinite(v_alt) && v_at !== null) v_alt = fn_num(v_at.Altitude, NaN);
                break;
            default:
                c_skipped.push({ seq: c_seq, type: c_type, reason: `${fn_fcTypeName(c_type)} has no map marker` });
                return;
        }

        if (v_at === null) {
            c_skipped.push({ seq: c_seq, type: c_type, reason: 'no position to place it at' });
            return;
        }
        c_items.push({
            seq: c_seq,
            lat: Number(v_at.Latitude),
            lng: Number(v_at.Longitude),
            alt: Number.isFinite(v_alt) ? v_alt : 30,
            missionType: c_type,
            frameType: c_frame,
        });
    });

    return { items: c_items, skipped: c_skipped };
}

// same frame mapping as the v1 importer (importV1 fn_markerFrame)
function fn_itemFrame(p_frameType) {
    switch (p_frameType) {
        case 0: case 5: return 'abs';
        case 10: case 11: return 'terrain';
        default: return 'rel';
    }
}

/**
 * Planner items -> a de.operation/2 flight mission body.
 * @param {Array} p_items fn_fcWayPointsToPlanItems(...).items
 * @param {boolean} p_first the role's first mission (starts at op.start)
 * @returns {{trigger:string, steps:Array, end:string}}
 */
export function fn_fcItemsToMission(p_items, p_first) {
    const c_steps = p_items.map((it, i) => {
        const c_id = `s${i + 1}`;
        const c_frame = fn_itemFrame(it.frameType);
        const c_pos = [it.lat, it.lng, it.alt];
        switch (it.missionType) {
            case C_MSG.CONST_WayPoint_TYPE_TAKEOFF:
                return { id: c_id, nav: 'takeoff', frame: c_frame, alt: it.alt > 0 ? it.alt : 10 };
            case C_MSG.CONST_WayPoint_TYPE_LANDING:
                return { id: c_id, nav: 'land', frame: c_frame, pos: [it.lat, it.lng] };
            case C_MSG.CONST_WayPoint_TYPE_RTL:
                return { id: c_id, nav: 'rtl' };
            case C_MSG.CONST_WayPoint_TYPE_CIRCLE:
                return { id: c_id, nav: 'loiter', frame: c_frame, pos: c_pos, turns: 1 };
            default:
                return { id: c_id, nav: 'wp', frame: c_frame, pos: c_pos };
        }
    });
    const c_last = c_steps[c_steps.length - 1]?.nav;
    return {
        trigger: p_first === true ? 'op.start' : 'manual',
        steps: c_steps,
        end: c_last === 'rtl' ? 'rtl' : (c_last === 'land' ? 'land' : 'hold'),
    };
}
