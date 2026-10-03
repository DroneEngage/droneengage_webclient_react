import { fn_fcWayPointsToPlanItems } from '../js_plan_fc_import.js';
import * as M from '../../protocol/messages/js_andruavMessages.js';

const wp = (s, lat, lng, alt, extra = {}) => ({
    waypointType: M.CONST_WayPoint_TYPE_WAYPOINTSTEP, m_Sequence: s,
    Latitude: lat, Longitude: lng, Altitude: alt, m_frameType: 3, ...extra,
});

describe('fn_fcWayPointsToPlanItems', () => {
    test('typical Mission Planner mission: home, takeoff, wps, rtl', () => {
        const r = fn_fcWayPointsToPlanItems([
            wp(0, 24.70, 46.70, 600, { m_frameType: 0 }),       // home
            { waypointType: M.CONST_WayPoint_TYPE_TAKEOFF, m_Sequence: 1, Altitude: 20, m_frameType: 3 },
            wp(2, 24.71, 46.71, 40),
            wp(3, 24.72, 46.72, 50),
            { waypointType: M.CONST_WayPoint_TYPE_RTL, m_Sequence: 4, m_frameType: 3 },
        ]);
        expect(r.skipped).toEqual([]);
        expect(r.items.map((i) => i.missionType)).toEqual([
            M.CONST_WayPoint_TYPE_TAKEOFF, M.CONST_WayPoint_TYPE_WAYPOINTSTEP,
            M.CONST_WayPoint_TYPE_WAYPOINTSTEP, M.CONST_WayPoint_TYPE_RTL,
        ]);
        // takeoff sits on the first waypoint with its own altitude
        expect(r.items[0]).toMatchObject({ lat: 24.71, lng: 46.71, alt: 20 });
        // rtl sits on the last waypoint, keeping its altitude
        expect(r.items[3]).toMatchObject({ lat: 24.72, lng: 46.72, alt: 50 });
    });

    test('items arrive out of order', () => {
        const r = fn_fcWayPointsToPlanItems([wp(3, 24.72, 46.72, 50), wp(2, 24.71, 46.71, 40)]);
        expect(r.items.map((i) => i.seq)).toEqual([2, 3]);
    });

    test('DO / camera items are skipped and reported', () => {
        const r = fn_fcWayPointsToPlanItems([
            wp(1, 24.71, 46.71, 40),
            { waypointType: M.CONST_WayPoint_TYPE_CAMERA_TRIGGER, m_Sequence: 2 },
            wp(3, 24.72, 46.72, 40),
        ]);
        expect(r.items).toHaveLength(2);
        expect(r.skipped).toEqual([expect.objectContaining({ seq: 2, type: M.CONST_WayPoint_TYPE_CAMERA_TRIGGER })]);
    });

    test('a waypoint at 0,0 uses the previous position; land without any position is skipped', () => {
        const r = fn_fcWayPointsToPlanItems([
            wp(1, 24.71, 46.71, 40),
            wp(2, 0, 0, 45),
        ]);
        expect(r.items[1]).toMatchObject({ lat: 24.71, lng: 46.71, alt: 45 });

        const r2 = fn_fcWayPointsToPlanItems([{ waypointType: M.CONST_WayPoint_TYPE_LANDING, m_Sequence: 1 }]);
        expect(r2.items).toEqual([]);
        expect(r2.skipped).toHaveLength(1);
    });

    test('circle and frame are kept', () => {
        const r = fn_fcWayPointsToPlanItems([{
            waypointType: M.CONST_WayPoint_TYPE_CIRCLE, m_Sequence: 1,
            Latitude: 24.7, Longitude: 46.7, Altitude: 30, m_frameType: 10, m_Radius: 50, m_Turns: 2,
        }]);
        expect(r.items[0]).toMatchObject({ missionType: M.CONST_WayPoint_TYPE_CIRCLE, frameType: 10 });
    });

    test('empty / bad input', () => {
        expect(fn_fcWayPointsToPlanItems(undefined)).toEqual({ items: [], skipped: [] });
        expect(fn_fcWayPointsToPlanItems([null, 5])).toEqual({ items: [], skipped: [] });
    });
});
