/**
 * TASK-03 — shared FC hold/contingency item builders (R11).
 *
 * Gates (TASK-04), branches (TASK-06) and the end block all hold or bail
 * out on the FC — every one of those items is built here so there is ONE
 * hold encoding. TASK-04 owns verifying the per-vehicle table in SITL and
 * amending it; nobody else builds hold items by hand.
 *
 *   vehicle | timed hold                          | unbounded hold (timeout=null)
 *   copter  | LOITER_TIME [t,0,0,0,lat,lng,alt]   | LOITER_UNLIM [0,0,0,0,lat,lng,alt]
 *   plane   | LOITER_TIME [t,0,radius||0,0,…]     | LOITER_UNLIM [0,0,0,0,lat,lng,alt]
 *   rover   | NAV_DELAY [t,0,0,0,0,0,0]           | NAV_DELAY [86400,0,0,0,0,0,0]
 *
 * The hold carries the frame of the position it was derived from: an
 * `abs` (MSL) altitude must never be emitted in the relative frame, or a
 * 550 m MSL waypoint becomes a 550 m-above-home hold. lat/lng 0 means
 * "current position" (TASK-04 SITL check 5b) — used after rtl/land.
 */

import type { FcItem, Pos, VehicleClass } from './types';
import {
    MAV_CMD_NAV_LOITER_TIME,
    MAV_CMD_NAV_LOITER_UNLIM,
    MAV_CMD_NAV_DELAY,
    MAV_CMD_NAV_RETURN_TO_LAUNCH,
    MAV_CMD_NAV_LAND,
    MAV_FRAME_GLOBAL_RELATIVE_ALT,
    MAV_FRAME_MISSION,
} from './mavConst';

/** One day in seconds: rover's "unbounded" NAV_DELAY. */
const ROVER_UNBOUNDED_DELAY = 86400;

/**
 * The hold item a gate/branch/end-block parks on.
 * @param p_vehicle  bound vehicle class
 * @param p_timeout  seconds, or null for an unbounded hold
 * @param p_pos      [lat,lng,alt] — required for copter/plane; rover ignores it
 * @param p_radius   plane loiter radius (0 = vehicle default WP_LOITER_RAD)
 * @param p_frame    MAV_FRAME of p_pos's altitude (default relative)
 */
export function fn_holdItem(p_vehicle: VehicleClass, p_timeout: number | null, p_pos: Pos, p_radius = 0,
    p_frame: number = MAV_FRAME_GLOBAL_RELATIVE_ALT): FcItem {
    if (p_vehicle === 'rover') {
        // Rover does not loiter — delay while stationary; pos is ignored.
        return {
            c: MAV_CMD_NAV_DELAY,
            ft: MAV_FRAME_MISSION,
            mv: [p_timeout === null ? ROVER_UNBOUNDED_DELAY : p_timeout, 0, 0, 0, 0, 0, 0],
        };
    }
    if (p_timeout === null) {
        return {
            c: MAV_CMD_NAV_LOITER_UNLIM,
            ft: p_frame,
            mv: [0, 0, p_vehicle === 'plane' ? p_radius : 0, 0, p_pos[0], p_pos[1], p_pos[2] ?? 0],
        };
    }
    return {
        c: MAV_CMD_NAV_LOITER_TIME,
        ft: p_frame,
        mv: [p_timeout, 0, p_vehicle === 'plane' ? p_radius : 0, 0, p_pos[0], p_pos[1], p_pos[2] ?? 0],
    };
}

/**
 * The contingency item a hold falls through to on timeout: where the FC
 * goes on its own if the companion never acts.
 * @param p_policy 'rtl' | 'land'
 * @param p_pos    position for land (rtl ignores it)
 */
export function fn_contingencyItem(p_policy: 'rtl' | 'land', p_pos: Pos): FcItem {
    if (p_policy === 'land') {
        return {
            c: MAV_CMD_NAV_LAND,
            ft: MAV_FRAME_GLOBAL_RELATIVE_ALT,
            mv: [0, 0, 0, 0, p_pos[0], p_pos[1], 0],
        };
    }
    return {
        c: MAV_CMD_NAV_RETURN_TO_LAUNCH,
        ft: MAV_FRAME_MISSION,
        mv: [0, 0, 0, 0, 0, 0, 0],
    };
}
