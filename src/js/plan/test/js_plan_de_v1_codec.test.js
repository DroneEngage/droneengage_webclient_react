/**
 * Golden + round-trip tests for the de_plan v1 codec.
 *
 * - fixture A was captured from the legacy (pre-fix) exporter; it contains
 *   no TAKEOFF/GUIDED/RTL markers so the fixed encoder must reproduce it
 *   byte-identically.
 * - fixture B contains a TAKEOFF, which used to drift 'ls' one lower for
 *   every following marker.
 */
import { fn_encodeDEMissionV1, fn_decodeDEMissionV1 } from '../js_plan_de_v1_codec.js';
import { mavlink20 } from '../../js_mavlink_v2.js';
import * as js_andruavMessages from '../../protocol/messages/js_andruavMessages.js';
import fixtureA from './__fixtures__/de_v1_A_legacy.json';

const FT = mavlink20.MAV_FRAME_GLOBAL_RELATIVE_ALT;
const WP = js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP;
const WP_DE = js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP_DE;

const fn_item = (extra) => Object.assign({
    missionType: WP,
    lat: 30.0,
    lng: 31.0,
    alt: 30,
    frameType: FT,
    speedRequired: false,
    speed: 5,
    yawRequired: false,
    yaw: 0,
    eventWaitRequired: false,
    eventWait: undefined,
    eventFireRequired: false,
    eventFire: undefined,
    moduleCmds: null,
}, extra);

// Fixture A: 3 waypoints (speed+yaw / wait 5 / fire 6 + P2P cmd) + DE marker with cmd
const itemsA = [
    fn_item({ lat: 30.1, lng: 31.1, speedRequired: true, speed: 8, yawRequired: true, yaw: 90, moduleCmds: [] }),
    fn_item({ lat: 30.2, lng: 31.2, eventWaitRequired: true, eventWait: 5, moduleCmds: [] }),
    fn_item({ lat: 30.3, lng: 31.3, eventFireRequired: true, eventFire: 6, moduleCmds: [{ ac: 'p2p', a: 'pause_telemetry' }] }),
    fn_item({ missionType: WP_DE, lat: 30.4, lng: 31.4, moduleCmds: [{ ac: 'p2p', a: 'make_swarm' }] }),
];

// Fixture B: TAKEOFF(10m) -> WP1 [P2P cmd] -> WP2 [wait 5] -> WP3 [fire 6]
const itemsB = [
    fn_item({ missionType: mavlink20.MAV_CMD_NAV_TAKEOFF, lat: 30.0, lng: 31.0, alt: 10 }),
    fn_item({ lat: 30.1, lng: 31.1, moduleCmds: [{ ac: 'p2p', a: 'pause_telemetry' }] }),
    fn_item({ lat: 30.2, lng: 31.2, eventWaitRequired: true, eventWait: 5, moduleCmds: [{ ac: 'p2p', a: 'make_swarm' }] }),
    fn_item({ lat: 30.3, lng: 31.3, eventFireRequired: true, eventFire: 6, moduleCmds: [{ ac: 'p2p', a: 'resume_telemetry' }] }),
];

// Fixture C: LAND, GUIDED, RTL, CIRCLE, SPLINE markers
const itemsC = [
    fn_item({ missionType: mavlink20.MAV_CMD_NAV_LAND, lat: 30.5, lng: 31.5, alt: 0 }),
    fn_item({ missionType: mavlink20.MAV_CMD_NAV_GUIDED_ENABLE, lat: 30.6, lng: 31.6, alt: 40 }),
    fn_item({ missionType: mavlink20.MAV_CMD_NAV_RETURN_TO_LAUNCH, lat: 30.7, lng: 31.7, alt: 50 }),
    fn_item({ missionType: js_andruavMessages.CONST_WayPoint_TYPE_CIRCLE, lat: 30.8, lng: 31.8, alt: 60 }),
    fn_item({ missionType: js_andruavMessages.CONST_WayPoint_TYPE_SPLINE, lat: 30.9, lng: 31.9, alt: 70 }),
];

describe('fn_encodeDEMissionV1', () => {
    test('fixture A is byte-identical to the legacy exporter output', () => {
        const de_mission = fn_encodeDEMissionV1(itemsA);
        expect(JSON.stringify(de_mission)).toEqual(JSON.stringify(fixtureA.de_mission));
    });

    test('fixture B emits the expected seq table and ls links', () => {
        const de_mission = fn_encodeDEMissionV1(itemsB);

        expect(de_mission.mav_waypoints).toEqual([
            { c: mavlink20.MAV_CMD_NAV_TAKEOFF, ft: FT, mv: [0, 0, 0, 0, 30.0, 31.0, 10] },
            { c: WP, ft: FT, mv: [0, 5, 0, 0, 30.0, 31.0, 10] },
            { c: WP, ft: FT, mv: [0, 5, 0, 0, 30.1, 31.1, 30] },
            { c: mavlink20.MAV_CMD_DO_SET_SERVO, ft: FT, mv: [15, 5, 0, 0, 0, 0, 0] },
            { c: mavlink20.MAV_CMD_NAV_DELAY, ft: FT, mv: [3600, 0, 0, 0, 0, 0, 0] },
            { c: WP, ft: FT, mv: [0, 5, 0, 0, 30.2, 31.2, 30] },
            { c: WP, ft: FT, mv: [0, 5, 0, 0, 30.3, 31.3, 30] },
            { c: mavlink20.MAV_CMD_DO_SET_SERVO, ft: FT, mv: [16, 6, 0, 0, 0, 0, 0] },
        ]);

        // ls = seq of the marker's primary nav item (was "2" with the drift bug)
        expect(de_mission.modules).toEqual([
            { c: [{ ac: 'p2p', a: 'pause_telemetry' }], ls: '3' },
            { c: [{ ac: 'p2p', a: 'make_swarm' }], ls: '6', ew: '5' },
            { c: [{ ac: 'p2p', a: 'resume_telemetry' }], ls: '7', ef: '6' },
        ]);
    });

    test('moduleTrigger: default emits no tr, reached emits tr only with ls', () => {
        const items = [
            fn_item({ moduleCmds: [{ ac: 'p2p', a: 'pause_telemetry' }] }),
            fn_item({ moduleCmds: [{ ac: 'p2p', a: 'resume_telemetry' }], moduleTrigger: 'reached' }),
            fn_item({ missionType: WP_DE, moduleCmds: [{ ac: 'p2p', a: 'make_swarm' }], moduleTrigger: 'reached' }),
        ];

        const de_mission = fn_encodeDEMissionV1(items);

        // WP1 default -> no tr; WP2 reached -> tr:"reached"; DE marker -> tr dropped (no ls)
        expect(de_mission.modules[0]).toEqual({ c: [{ ac: 'p2p', a: 'pause_telemetry' }], ls: '1' });
        expect(de_mission.modules[1]).toEqual({ c: [{ ac: 'p2p', a: 'resume_telemetry' }], ls: '2', tr: 'reached' });
        expect(de_mission.modules[2]).toEqual({ c: [{ ac: 'p2p', a: 'make_swarm' }] });
    });
});

describe('fn_decodeDEMissionV1', () => {
    test('fixture B decodes to 4 markers with types, alt, events and module cmds', () => {
        const { items, warnings } = fn_decodeDEMissionV1(fn_encodeDEMissionV1(itemsB));

        expect(warnings).toEqual([]);
        expect(items.length).toBe(4);

        expect(items[0].missionType).toBe(mavlink20.MAV_CMD_NAV_TAKEOFF);
        expect(items[0].alt).toBe(10);

        expect(items[1].missionType).toBe(WP);
        expect(items[1].moduleCmds).toEqual([{ ac: 'p2p', a: 'pause_telemetry' }]);

        expect(items[2].eventWaitRequired).toBe(true);
        expect(items[2].eventWait).toBe(5);
        expect(items[2].moduleCmds).toEqual([{ ac: 'p2p', a: 'make_swarm' }]);

        expect(items[3].eventFireRequired).toBe(true);
        expect(items[3].eventFire).toBe(6);
        expect(items[3].moduleCmds).toEqual([{ ac: 'p2p', a: 'resume_telemetry' }]);
    });

    test('decode restores altitude, speed, yaw, frame from FC items', () => {
        const { items, warnings } = fn_decodeDEMissionV1(fn_encodeDEMissionV1(itemsA));

        // DE marker has no position in v1 -> dropped with a warning
        expect(items.length).toBe(3);
        expect(warnings).toEqual(['logical (DE) waypoint without position skipped']);

        expect(items[0].speedRequired).toBe(true);
        expect(items[0].speed).toBe(8); // mv[1], not mv[0]
        expect(items[0].yawRequired).toBe(true);
        expect(items[0].yaw).toBe(90);
        expect(items[0].alt).toBe(30);
        expect(items[0].frameType).toBe(FT);
    });

    test('decode handles LAND, GUIDED, RTL, CIRCLE and SPLINE markers', () => {
        const { items, warnings } = fn_decodeDEMissionV1(fn_encodeDEMissionV1(itemsC));

        expect(warnings).toEqual([]);
        expect(items.map(it => it.missionType)).toEqual([
            mavlink20.MAV_CMD_NAV_LAND,
            mavlink20.MAV_CMD_NAV_GUIDED_ENABLE,
            mavlink20.MAV_CMD_NAV_RETURN_TO_LAUNCH,
            js_andruavMessages.CONST_WayPoint_TYPE_CIRCLE,
            js_andruavMessages.CONST_WayPoint_TYPE_SPLINE,
        ]);
        expect(items[0].alt).toBe(0);
        expect(items[1].lat).toBe(30.6);
        expect(items[2].lng).toBe(31.7);
    });

    test('decode sets moduleTrigger from tr', () => {
        const items = [
            fn_item({ moduleCmds: [{ ac: 'p2p', a: 'pause_telemetry' }] }),
            fn_item({ moduleCmds: [{ ac: 'p2p', a: 'resume_telemetry' }], moduleTrigger: 'reached' }),
        ];

        const { items: decoded, warnings } = fn_decodeDEMissionV1(fn_encodeDEMissionV1(items));

        expect(warnings).toEqual([]);
        expect(decoded[0].moduleTrigger).toBe('start');
        expect(decoded[1].moduleTrigger).toBe('reached');
    });

    test('legacy file with drifted ls does not throw and warns once', () => {
        const de_mission = fn_encodeDEMissionV1(itemsB);
        // legacy exporter linked WP1's module step to seq 2 instead of 3
        de_mission.modules[0].ls = '2';

        const { items, warnings } = fn_decodeDEMissionV1(de_mission);

        expect(items.length).toBe(4);
        expect(items[1].moduleCmds).toBeNull();
        expect(warnings).toEqual(['module item(s) linked to unknown mission seq(s): 2']);
    });
});

describe('round trip', () => {
    test('encode(decode(encode(items))) === encode(items) for fixture B', () => {
        const once = fn_encodeDEMissionV1(itemsB);
        const twice = fn_encodeDEMissionV1(fn_decodeDEMissionV1(once).items);
        expect(twice).toEqual(once);
    });

    test('encode(decode(encode(items))) === encode(items) for fixture A (sans DE marker)', () => {
        const itemsA_noDE = itemsA.filter(it => it.missionType !== WP_DE);
        const once = fn_encodeDEMissionV1(itemsA_noDE);
        const twice = fn_encodeDEMissionV1(fn_decodeDEMissionV1(fn_encodeDEMissionV1(itemsA)).items);
        expect(twice).toEqual(once);
    });

    test('encode(decode(encode(items))) === encode(items) for fixture C', () => {
        const once = fn_encodeDEMissionV1(itemsC);
        const twice = fn_encodeDEMissionV1(fn_decodeDEMissionV1(once).items);
        expect(twice).toEqual(once);
    });

    test('tr survives a round trip', () => {
        const items = [
            fn_item({ moduleCmds: [{ ac: 'p2p', a: 'pause_telemetry' }], moduleTrigger: 'reached' }),
        ];
        const once = fn_encodeDEMissionV1(items);
        const twice = fn_encodeDEMissionV1(fn_decodeDEMissionV1(once).items);
        expect(twice).toEqual(once);
    });
});
