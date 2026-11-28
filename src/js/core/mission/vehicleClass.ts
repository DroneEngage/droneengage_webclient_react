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

// SU-05 / AN-0229 — a unit with no flight controller reports
// VEHICLE_UNKNOWN(0) (or CONTROL_UNIT(10001)): de_mavlink owns the FC type
// report and sends a real type only once an FC answers. "Unknown type and
// no FC type ever reported" is the static identity de_comm uses
// (svStaticClass) — a phone runs de_mavlink with no FC and is static.
const ANDRUAV_VEHICLE_UNKNOWN = 0;
const ANDRUAV_CONTROL_UNIT = 10001;

interface StaticUnitView {
    m_VehicleType?: number;
    m_IsGCS?: boolean;
    /** AN-0229 latch: the unit reported a real FC vehicle type once. */
    m_fcTypeKnown?: boolean;
}

/** AN-0229 — a VT value that names a real FC vehicle (sets the latch). */
export function fn_isFcVehicleType(v: unknown): boolean {
    return typeof v === 'number' && isFinite(v)
        && v !== ANDRUAV_VEHICLE_UNKNOWN && v !== ANDRUAV_CONTROL_UNIT
        && v !== 999;   // CONST_VEHICLE_GCS
}

/**
 * Is this unit a static (FC-less) one — a mast, a fixed camera, a phone
 * on a gate? GIMBAL units are static by type; an unknown/control-unit type
 * is static while no FC vehicle type was ever reported (a drone whose FC
 * or de_mavlink dies stays a drone). Used for the map marker/trail, the
 * planning tab's nav-tool gating and the deploy binding.
 */
export function fn_isStaticUnit(p_unit: StaticUnitView | null | undefined): boolean {
    if (p_unit === null || p_unit === undefined || p_unit.m_IsGCS === true) return false;
    if (fn_classFromAndruav(p_unit.m_VehicleType).vehicle === 'static') return true;
    return (p_unit.m_VehicleType === ANDRUAV_VEHICLE_UNKNOWN
            || p_unit.m_VehicleType === ANDRUAV_CONTROL_UNIT)
        && p_unit.m_fcTypeKnown !== true;
}
