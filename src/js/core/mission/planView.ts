/**
 * Supervisor plan view — turn one mission of a loaded de.package/2 (the FC
 * items de_comm returns for {a:"plan"}) into the WayPointStep objects the
 * R-WP map renderer (EVT_msgFromUnit_WayPoints, 2D + 3D) already draws.
 *
 * Only the flight path is shown: DO items and the package's safety tail
 * (end.hold / *.contingency / end.guard) are skipped - they sit on the last
 * position or send the vehicle home and would clutter the route.
 *
 * Pure module — no DOM/session imports.
 */

import type { WayPointStep } from '../protocol/types';

/** one item of the 1087 "plan" reply */
export interface PlanItem {
    s: number;          // package seq
    c: number;          // MAV_CMD
    ft?: number;        // MAV_FRAME
    mv: number[];       // p1..p4, lat, lng, alt
    k?: string;         // manifest kind (nav.wp, gate.hold, end.guard, ...)
    st?: string;        // step id
}

// Andruav waypoint types (js_andruavMessages CONST_WayPoint_TYPE_*)
const WP_STEP = 16;
const WP_TAKEOFF = 22;
const WP_LANDING = 21;
const WP_RTL = 20;
const WP_CIRCLE = 18;
const WP_GUIDED = 92;
const WP_SPLINE = 6;

/** manifest kinds that are safety plumbing, not the route */
const SKIP_KINDS = new Set(['end.hold', 'end.contingency', 'end.guard',
    'gate.contingency', 'branch.contingency']);

export function fn_planItemsToWayPoints(p_items: PlanItem[]): WayPointStep[] {
    const out: WayPointStep[] = [];
    if (!Array.isArray(p_items)) return out;
    for (const it of p_items) {
        if (it === null || it === undefined || !Array.isArray(it.mv)) continue;
        if (it.k !== undefined && SKIP_KINDS.has(it.k)) continue;
        const [p1, , p3, , lat, lng, alt] = it.mv;
        const base = { m_Sequence: it.s, m_frameType: it.ft, m_step: it.st ?? '', m_kind: it.k ?? '' };
        switch (it.c) {
            case 16:   // NAV_WAYPOINT
                out.push({ ...base, waypointType: WP_STEP, Latitude: lat, Longitude: lng, Altitude: alt, TimeToStay: p1 });
                break;
            case 82:   // NAV_SPLINE_WAYPOINT
                out.push({ ...base, waypointType: WP_SPLINE, Latitude: lat, Longitude: lng, Altitude: alt });
                break;
            case 22:   // NAV_TAKEOFF
                out.push({ ...base, waypointType: WP_TAKEOFF, Altitude: alt });
                break;
            case 21:   // NAV_LAND
                out.push({ ...base, waypointType: WP_LANDING });
                break;
            case 20:   // NAV_RETURN_TO_LAUNCH
                out.push({ ...base, waypointType: WP_RTL });
                break;
            case 17:   // NAV_LOITER_UNLIM
            case 18:   // NAV_LOITER_TURNS
            case 19:   // NAV_LOITER_TIME (also gate/branch holds)
                out.push({ ...base, waypointType: WP_CIRCLE, Latitude: lat, Longitude: lng, Altitude: alt,
                           m_Radius: Math.abs(p3) > 0 ? Math.abs(p3) : 5,
                           m_Turns: it.c === 18 ? p1 : 0 });
                break;
            case 92:   // NAV_GUIDED_ENABLE
                out.push({ ...base, waypointType: WP_GUIDED, Enable: p1 > 0 });
                break;
            default:
                break;  // DO_* items: not a position
        }
    }
    return out;
}
