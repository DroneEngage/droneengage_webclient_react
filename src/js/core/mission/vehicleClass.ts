/**
 * TASK-09 — shared vehicle-class mapping.
 *
 * Two different enums arrive through the same-looking channels:
 *
 *  - de_plan `unit.vehichleType` is a MAV_TYPE int when the exporter knew
 *    the FC type (TASK-07 semantics — v2 exports write MAV_TYPE ints);
 *  - `AndruavUnit.m_VehicleType` is the Andruav VEHICLE_* enum
 *    (js/model/js_andruavUnit.js), NOT MAV_TYPE.
 *
 * They collide numerically — Andruav PLANE(3) is MAV_TYPE COAXIAL — so the
 * two mappings stay separate functions; the caller picks by source.
 *
 * Pure module — no DOM/session imports.
 */

import type { VehicleClass } from './types';

/**
 * MAV_TYPE int -> v2 vehicle class (the TASK-07 int branch, shared).
 * MAV_TYPE: 1 fixed-wing | 2 quad | 3 coax | 4 heli | 10 rover | 11 boat |
 * 13 hexa | 14 octo | 15 tri | 19-25 VTOL family.
 */
export function fn_classFromMavType(v: number): { vehicle: VehicleClass; warn?: string } {
    if (v === 1 || (v >= 19 && v <= 25)) return { vehicle: 'plane' };
    if (v === 10 || v === 11) return { vehicle: 'rover' };
    if ([2, 3, 4, 13, 14, 15].includes(v)) return { vehicle: 'copter' };
    return { vehicle: 'copter', warn: `unknown vehichleType ${v} — assuming copter` };
}

// Andruav VEHICLE_* constants — mirrors js/model/js_andruavUnit.js; kept
// local so this core module stays bundle-free.
const ANDRUAV_VEHICLE_TRI = 1;
const ANDRUAV_VEHICLE_QUAD = 2;
const ANDRUAV_VEHICLE_PLANE = 3;
const ANDRUAV_VEHICLE_ROVER = 4;
const ANDRUAV_VEHICLE_HELI = 5;
const ANDRUAV_VEHICLE_BOAT = 6;
const ANDRUAV_VEHICLE_GIMBAL = 15;
const ANDRUAV_VEHICLE_VTOL = 16;

/**
 * AndruavUnit.m_VehicleType -> v2 vehicle class.
 * GIMBAL(15) is a static unit — a sensor-mission vehicle with no FC
 * (SU-01). `vehicle` is undefined for other non-flyable entries
 * (UNKNOWN(0)/GCS/control/…) — the caller decides whether that is an error.
 */
export function fn_classFromAndruav(v: unknown): { vehicle?: VehicleClass; warn?: string } {
    if (typeof v !== 'number' || !isFinite(v)) {
        return { warn: `unit.m_VehicleType '${v}' is not a known Andruav vehicle type` };
    }
    if (v === ANDRUAV_VEHICLE_TRI || v === ANDRUAV_VEHICLE_QUAD || v === ANDRUAV_VEHICLE_HELI) {
        return { vehicle: 'copter' };
    }
    if (v === ANDRUAV_VEHICLE_PLANE || v === ANDRUAV_VEHICLE_VTOL) return { vehicle: 'plane' };
    if (v === ANDRUAV_VEHICLE_ROVER || v === ANDRUAV_VEHICLE_BOAT) return { vehicle: 'rover' };
    if (v === ANDRUAV_VEHICLE_GIMBAL) return { vehicle: 'static' };
    return { warn: `unit.m_VehicleType ${v} has no v2 vehicle class` };
}
