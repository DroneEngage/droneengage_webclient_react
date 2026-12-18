/*jshint esversion: 6 */
/**
 * Model test for CAndruavUnitObject.
 *
 * This is the "real acceptance test" for TASK-01: the unit domain entity
 * must be constructible and usable with NO DOM, NO map, and NO
 * jsdom-dependent import. After removing C_GUIHelper (which held live
 * Leaflet marker instances), the unit is plain data.
 *
 * The test runner (react-scripts test = jest + jsdom) provides a DOM
 * environment, but this test does not rely on it — it only exercises
 * the domain model: party ID, navigation info, flight path history,
 * and the module sub-objects created by init().
 */
import { CAndruavUnitObject, VEHICLE_QUAD } from '../js_andruavUnit.js';
import { CONST_PRECLAND_STATUS_DISABLED,
         CONST_PRECLAND_STATUS_LOCKED,
         CONST_PRECLAND_STATUS_ERROR,
         CONST_PRECLAND_REASON_NO_TARGET,
         CONST_PRECLAND_CALIB_STATUS_CAPTURING } from '../../protocol/messages/js_andruavMessages.js';

describe('CAndruavUnitObject model (no DOM/map dependency)', () => {
    test('can be constructed and initialized without any map or DOM import', () => {
        const unit = new CAndruavUnitObject();
        unit.init();

        // The unit no longer has a C_GUIHelper or any m_gui field.
        expect(unit.m_gui).toBeUndefined();
        expect(unit.m_flightPathHistory).toBeDefined();
        expect(typeof unit.m_flightPathHistory.fn_add).toBe('function');
        expect(typeof unit.m_flightPathHistory.fn_flush).toBe('function');
    });

    test('party ID round-trips', () => {
        const unit = new CAndruavUnitObject();
        unit.init();
        unit.setPartyID('party-test-01');

        expect(unit.getPartyID()).toBe('party-test-01');
    });

    test('navigation position can be set and read', () => {
        const unit = new CAndruavUnitObject();
        unit.init();
        unit.setPartyID('party-test-02');
        unit.m_unitName = 'TestDrone';

        // Set position via the Nav_Info sub-object (domain data, not view)
        unit.m_Nav_Info.p_Location.lat = 30.05;
        unit.m_Nav_Info.p_Location.lng = 31.23;
        unit.m_Nav_Info.p_Location.alt_relative = 50;
        unit.m_Nav_Info.p_Location.ground_speed = 15.5;

        expect(unit.m_Nav_Info.p_Location.lat).toBe(30.05);
        expect(unit.m_Nav_Info.p_Location.lng).toBe(31.23);
        expect(unit.m_Nav_Info.p_Location.alt_relative).toBe(50);
        expect(unit.m_Nav_Info.p_Location.ground_speed).toBe(15.5);
    });

    test('vehicle type is plain data', () => {
        const unit = new CAndruavUnitObject();
        unit.init();
        unit.m_VehicleType = VEHICLE_QUAD;

        expect(unit.m_VehicleType).toBe(VEHICLE_QUAD);
    });

    test('fn_resetOnBoardConnection preserves party ID and flight path history is recreated', () => {
        const unit = new CAndruavUnitObject();
        unit.init();
        unit.setPartyID('party-test-03');
        unit.m_defined = true;

        const originalBuffer = unit.m_flightPathHistory;
        unit.fn_resetOnBoardConnection({});

        // Party ID survives the reset
        expect(unit.getPartyID()).toBe('party-test-03');
        expect(unit.m_defined).toBe(true);
        // Flight path history is recreated (fresh buffer)
        expect(unit.m_flightPathHistory).toBeDefined();
        expect(unit.m_flightPathHistory).not.toBe(originalBuffer);
    });

    test('fn_resetOnBoardConnection keeps the capabilities and companion battery, and clears FCB power', () => {
        const unit = new CAndruavUnitObject();
        unit.init();
        const caps = { caps: { comm: { src: 'bridge' }, phone: {} }, state: {}, t: 1 };
        unit.m_Capabilities = caps;
        unit.m_Power._Mobile.p_Battery = { p_hasPowerInfo: true, BatteryLevel: 80 };
        unit.m_Power._FCB.p_Battery.p_hasPowerInfo = true;

        unit.fn_resetOnBoardConnection({ FI: true });

        expect(unit.m_Capabilities).toBe(caps);
        expect(unit.m_Power._Mobile.p_Battery).toEqual({ p_hasPowerInfo: true, BatteryLevel: 80 });
        expect(unit.m_Power._FCB.p_Battery.p_hasPowerInfo).toBe(false);
    });

    test('module sub-objects are created by init()', () => {
        const unit = new CAndruavUnitObject();
        unit.init();

        // These are all domain sub-objects, not view objects
        expect(unit.m_modules).toBeDefined();
        expect(unit.m_GPIOs).toBeDefined();
        expect(unit.m_Messages).toBeDefined();
        expect(unit.m_Power).toBeDefined();
        expect(unit.m_GPS_Info1).toBeDefined();
        expect(unit.m_Nav_Info).toBeDefined();
        expect(unit.m_Geo_Tags).toBeDefined();
        expect(unit.m_Telemetry).toBeDefined();
    });
});

describe('C_Precland.fn_updatePreclandStatus field mapping (TASK-03/T9)', () => {
    const makeUnit = () => {
        const unit = new CAndruavUnitObject();
        unit.init();
        return unit;
    };

    test('maps every PRECLAND_STATUS field', () => {
        const unit = makeUnit();
        const before = Date.now();

        unit.m_precland.fn_updatePreclandStatus({
            a: CONST_PRECLAND_STATUS_LOCKED,
            b: 29.5,
            c: 0.42,
            d: 3.7,
            e: [11, 12],
            f: CONST_PRECLAND_REASON_NO_TARGET,
            k: true,
            g: CONST_PRECLAND_CALIB_STATUS_CAPTURING,
            h: 4,
            i: 20,
            j: 0.31,
        });

        const p = unit.m_precland;
        expect(p.m_valid_unit_feedback).toBe(true);
        expect(p.m_state).toBe(CONST_PRECLAND_STATUS_LOCKED);
        expect(p.m_fps).toBe(29.5);
        expect(p.m_rmse_px).toBe(0.42);
        expect(p.m_range_m).toBe(3.7);
        expect(p.m_tag_ids).toEqual([11, 12]);
        expect(p.m_reason).toBe(CONST_PRECLAND_REASON_NO_TARGET);
        expect(p.m_enabled).toBe(true);
        expect(p.m_calib_status).toBe(CONST_PRECLAND_CALIB_STATUS_CAPTURING);
        expect(p.m_calib_views_cap).toBe(4);
        expect(p.m_calib_views_total).toBe(20);
        expect(p.m_calib_rms).toBe(0.31);
        // T8: staleness clock
        expect(p.m_last_update).toBeGreaterThanOrEqual(before);
        expect(p.m_last_update).toBeLessThanOrEqual(Date.now());
    });

    test('explicit k flag: ERROR state with k=false is NOT enabled', () => {
        const unit = makeUnit();

        unit.m_precland.fn_updatePreclandStatus({
            a: CONST_PRECLAND_STATUS_ERROR,
            k: false,
        });

        expect(unit.m_precland.m_state).toBe(CONST_PRECLAND_STATUS_ERROR);
        expect(unit.m_precland.m_enabled).toBe(false);
    });

    test('missing k falls back to derived flag (old modules)', () => {
        const unit = makeUnit();

        // ERROR without k still derives enabled from state (legacy path)
        unit.m_precland.fn_updatePreclandStatus({ a: CONST_PRECLAND_STATUS_ERROR });
        expect(unit.m_precland.m_enabled).toBe(true);

        unit.m_precland.fn_updatePreclandStatus({ a: CONST_PRECLAND_STATUS_DISABLED });
        expect(unit.m_precland.m_enabled).toBe(false);
    });

    test('absent optional fields map to null/empty', () => {
        const unit = makeUnit();

        unit.m_precland.fn_updatePreclandStatus({ a: CONST_PRECLAND_STATUS_DISABLED });

        const p = unit.m_precland;
        expect(p.m_rmse_px).toBeNull();
        expect(p.m_range_m).toBeNull();
        expect(p.m_tag_ids).toEqual([]);
        expect(p.m_reason).toBeNull();
        expect(p.m_calib_status).toBeNull();
        expect(p.m_calib_views_cap).toBeNull();
        expect(p.m_calib_views_total).toBeNull();
        expect(p.m_calib_rms).toBeNull();
    });

    test('null/undefined payloads are dropped', () => {
        const unit = makeUnit();

        unit.m_precland.fn_updatePreclandStatus(null);
        unit.m_precland.fn_updatePreclandStatus(undefined);

        expect(unit.m_precland.m_valid_unit_feedback).toBe(false);
        expect(unit.m_precland.m_last_update).toBe(0);
    });
});
