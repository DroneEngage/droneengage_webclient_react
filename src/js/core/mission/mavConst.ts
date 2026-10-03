/**
 * TASK-03 — MAVLink command/frame constants used by the compiler.
 *
 * Deliberately NOT imported from the generated bundle: core/mission stays
 * free of js_mavlink_v2.js so the compiler is small, fast to type-check,
 * and trivially portable (R9). One test (compile.test.ts) imports
 * mavlink20 read-only and asserts every value here matches the generated
 * ids — values verified against js_plan_de_v1_codec.js usage.
 */

export const MAV_CMD_NAV_WAYPOINT = 16;
export const MAV_CMD_NAV_LOITER_UNLIM = 17;
export const MAV_CMD_NAV_LOITER_TURNS = 18;
export const MAV_CMD_NAV_LOITER_TIME = 19;
export const MAV_CMD_NAV_RETURN_TO_LAUNCH = 20;
export const MAV_CMD_NAV_LAND = 21;
export const MAV_CMD_NAV_TAKEOFF = 22;
export const MAV_CMD_NAV_GUIDED_ENABLE = 92;
export const MAV_CMD_NAV_DELAY = 93;
/** ids < MAV_CMD_NAV_LAST are NAV commands: reported by MISSION_CURRENT and MISSION_ITEM_REACHED. */
export const MAV_CMD_NAV_LAST = 95;
export const MAV_CMD_CONDITION_YAW = 115;
export const MAV_CMD_DO_CHANGE_SPEED = 178;
/** MAV_CMD_DO_SET_CAM_TRIGG_DIST — distance-based camera trigger (P4B-03A). */
export const MAV_CMD_DO_SET_CAM_TRIGG_DIST = 206;

export const MAV_FRAME_GLOBAL = 0;
export const MAV_FRAME_MISSION = 2;
export const MAV_FRAME_GLOBAL_RELATIVE_ALT = 3;
/** ardupilotmega dialect: 10 (TASK-03 spec said 11 — that is _INT; the generated bundle is ground truth) */
export const MAV_FRAME_GLOBAL_TERRAIN_ALT = 10;
