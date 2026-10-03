/**
 * TASK-03 — nav/set step -> FcItem emitters.
 *
 * One function per step kind; each returns the FC items in emission order
 * paired with their manifest `kind`. DO items (set.*) are never positioned
 * — the pipeline buffers them and emits them right after the next
 * positioned nav item (the "applies from the next leg" rule).
 *
 * The validator already enforced field presence (pos/alt/…); errors here
 * are the compile-only rules: rover takeoff, plane-pitch note lives in
 * TASK-04's SITL checklist.
 */

import type { FcItem, NavStep, SetStep, VehicleClass } from './types';
import type { Diag } from './errors';
import {
    MAV_CMD_NAV_WAYPOINT,
    MAV_CMD_NAV_LOITER_UNLIM,
    MAV_CMD_NAV_LOITER_TURNS,
    MAV_CMD_NAV_LOITER_TIME,
    MAV_CMD_NAV_RETURN_TO_LAUNCH,
    MAV_CMD_NAV_LAND,
    MAV_CMD_NAV_TAKEOFF,
    MAV_CMD_NAV_GUIDED_ENABLE,
    MAV_CMD_CONDITION_YAW,
    MAV_CMD_DO_CHANGE_SPEED,
    MAV_CMD_DO_SET_CAM_TRIGG_DIST,
    MAV_FRAME_GLOBAL,
    MAV_FRAME_MISSION,
    MAV_FRAME_GLOBAL_RELATIVE_ALT,
    MAV_FRAME_GLOBAL_TERRAIN_ALT,
} from './mavConst';

/** One emitted FC item + its manifest kind. */
export interface Emitted {
    item: FcItem;
    kind: string;
}

const FRAME: Record<string, number> = {
    rel: MAV_FRAME_GLOBAL_RELATIVE_ALT,
    abs: MAV_FRAME_GLOBAL,
    terrain: MAV_FRAME_GLOBAL_TERRAIN_ALT,
};

const DEFAULT_ACCEPT_RADIUS = 5;

/** MAV_FRAME of a nav step's altitude (rel default). Exported so holds reuse it. */
export function fn_frame(step: NavStep): number {
    return FRAME[step.frame ?? 'rel'] ?? MAV_FRAME_GLOBAL_RELATIVE_ALT;
}

/**
 * Compile one nav step to its FC items.
 * @returns emitted items (0 when an error was reported)
 */
export function fn_compileNavStep(p_step: NavStep, p_vehicle: VehicleClass, p_path: string, err: Diag, warn: Diag): Emitted[] {
    const ft = fn_frame(p_step);
    const pos = p_step.pos;
    const lat = pos ? pos[0] : 0;
    const lng = pos ? pos[1] : 0;
    const alt = pos && pos.length === 3 ? pos[2] : 0;
    // loiter radius (p3): used by plane, ignored by copter; 0 = vehicle default
    const radius = p_step.radius ?? 0;

    switch (p_step.nav) {
        case 'takeoff': {
            if (p_vehicle === 'rover') {
                err(`${p_path}.nav`, "rover has no takeoff");
                return [];
            }
            if (pos === undefined) {
                warn(`${p_path}.pos`, "takeoff has no pos — taking off at FC home (lat/lng 0)");
            }
            // plane: p1 minimum pitch 0 = vehicle default (TASK-04 SITL check)
            return [{ item: { c: MAV_CMD_NAV_TAKEOFF, ft, mv: [0, 0, 0, 0, lat, lng, p_step.alt ?? 0] }, kind: 'nav.takeoff' }];
        }
        case 'wp':
            return [{ item: { c: MAV_CMD_NAV_WAYPOINT, ft, mv: [0, p_step.accept_radius ?? DEFAULT_ACCEPT_RADIUS, 0, 0, lat, lng, alt] }, kind: 'nav.wp' }];
        case 'loiter': {
            if (p_step.time !== undefined) {
                return [{ item: { c: MAV_CMD_NAV_LOITER_TIME, ft, mv: [p_step.time, 0, radius, 0, lat, lng, alt] }, kind: 'nav.loiter' }];
            }
            if (p_step.turns !== undefined) {
                return [{ item: { c: MAV_CMD_NAV_LOITER_TURNS, ft, mv: [p_step.turns, 0, radius, 0, lat, lng, alt] }, kind: 'nav.loiter' }];
            }
            return [{ item: { c: MAV_CMD_NAV_LOITER_UNLIM, ft, mv: [0, 0, radius, 0, lat, lng, alt] }, kind: 'nav.loiter' }];
        }
        case 'land':
            return [{ item: { c: MAV_CMD_NAV_LAND, ft, mv: [0, 0, 0, 0, lat, lng, 0] }, kind: 'nav.land' }];
        case 'rtl':
            return [{ item: { c: MAV_CMD_NAV_RETURN_TO_LAUNCH, ft: MAV_FRAME_MISSION, mv: [0, 0, 0, 0, 0, 0, 0] }, kind: 'nav.rtl' }];
        case 'guided':
            // the goto waypoint, then the GUIDED_ENABLE marker
            return [
                { item: { c: MAV_CMD_NAV_WAYPOINT, ft, mv: [0, DEFAULT_ACCEPT_RADIUS, 0, 0, lat, lng, alt] }, kind: 'nav.guided' },
                { item: { c: MAV_CMD_NAV_GUIDED_ENABLE, ft: MAV_FRAME_MISSION, mv: [1, 0, 0, 0, 0, 0, 0] }, kind: 'nav.guided_flag' },
            ];
        default:
            err(`${p_path}.nav`, `unsupported nav kind '${p_step.nav}'`);
            return [];
    }
}

/**
 * Compile one set step to its DO item. The pipeline emits this immediately
 * after the next positioned nav item — DO items are never anchors.
 */
export function fn_compileSetStep(p_step: SetStep, p_path: string, err: Diag): Emitted[] {
    switch (p_step.set) {
        case 'speed':
            return [{ item: { c: MAV_CMD_DO_CHANGE_SPEED, ft: MAV_FRAME_MISSION, mv: [1, p_step.speed ?? 0, -1, 0, 0, 0, 0] }, kind: 'set.speed' }];
        case 'yaw':
            return [{ item: { c: MAV_CMD_CONDITION_YAW, ft: MAV_FRAME_MISSION, mv: [p_step.deg ?? 0, p_step.rate ?? 0, 0, 0, 0, 0, 0] }, kind: 'set.yaw' }];
        case 'cam_trigg': {
            // P4B-03A — MAV_CMD_DO_SET_CAM_TRIGG_DIST. dist_m > 0 arms
            // distance triggering (p3 = 1: trigger once now); 0 disarms.
            const d = p_step.dist_m ?? 0;
            return [{ item: { c: MAV_CMD_DO_SET_CAM_TRIGG_DIST, ft: MAV_FRAME_MISSION,
                mv: d > 0 ? [d, 0, 1, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0, 0] }, kind: 'set.cam_trigg' }];
        }
        default:
            err(`${p_path}.set`, `unsupported set kind '${p_step.set}'`);
            return [];
    }
}
