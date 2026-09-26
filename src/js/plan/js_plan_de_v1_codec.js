/***************************************************
    de_plan v1 codec - pure functions, no DOM/map/React imports.

    item: plain-object, one per marker, in marker order
    {
        missionType, lat, lng, alt, frameType,
        speedRequired, speed, yawRequired, yaw,
        eventWaitRequired, eventWait, eventFireRequired, eventFire,
        moduleCmds   // null = no modules object, [] = modules object w/o cmds
    }

    mav_waypoints entry seq on the FC is (index + 1); seq 0 is home.
    A marker's module step 'ls' links to the seq of its primary nav item.

    p_event_scope: optional operator-chosen scope string; when non-empty it is
    emitted as de_mission.event_scope so units can filter Sync_EventFire by
    scope ("sc"). Omitted entirely when undefined/empty.
*****************************************************/
import { mavlink20 } from "../js_mavlink_v2.js";
import * as js_andruavMessages from "../protocol/messages/js_andruavMessages.js";

export function fn_encodeDEMissionV1(p_items, p_event_scope) {
    let mission_steps = [];
    let module_steps = [];

    const fn_addMissionItem = function (p_item, cmd, m_paramsArray) {
        let step = {
            'c': cmd,
            'ft': p_item.frameType,
            'mv': m_paramsArray,
        };
        mission_steps.push(step);
    };

    // Add Module mission item
    const fn_addModuleItem = function (cmd, linked_step, eventFire, eventWait, trigger) {
        let step = {
            'c': cmd
        };

        if (linked_step !== null && linked_step !== undefined) {
            step.ls = linked_step.toString();

            // 'tr' is only meaningful on items linked to an FC seq ("ls")
            if (trigger === 'reached') {
                step.tr = 'reached';
            }
        }
        if (eventFire !== null && eventFire !== undefined) {
            step.ef = eventFire.toString();
        }

        if (eventWait !== null && eventWait !== undefined) {
            step.ew = eventWait.toString();
        }

        module_steps.push(step);
    };

    const len = p_items.length;
    for (let i = 0; i < len; ++i) {
        const item = p_items[i];

        const eventFireRequired = item.eventFireRequired;
        const eventWaitRequired = item.eventWaitRequired;
        const eventFire = item.eventFire;
        const eventWait = item.eventWait;

        // seq of this marker's primary nav item on the FC (= index + 1)
        let primary_seq = null;

        if (item.missionType !== js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP_DE) {
            if (eventWaitRequired === true) {
                // WAITING EVENT SHOULD BE THE FIRST THING

                // wait event will use servo (15) as default or other suitable servo channel.
                /*
                    MAV_CMD_DO_SET_SERVO	mavlink20.MAV_CMD_DO_SET_SERVO Set a servo to a desired PWM value.
                    Mission Param #1	Servo instance number.
                    Mission Param #2	Pulse Width Modulation.
                    Mission Param #3	Empty
                    Mission Param #4	Empty
                    Mission Param #5	Empty
                    Mission Param #6	Empty
                    Mission Param #7	Empty
                */

                fn_addMissionItem(item, mavlink20.MAV_CMD_DO_SET_SERVO, [
                    15,
                    parseInt(eventWait), // param1
                    0, // param2
                    0,
                    0,
                    0,
                    0,
                ]);

                // then insert MAV_CMD_NAV_DELAY
                /*
                    MAV_CMD_NAV_DELAY	mavlink20.MAV_CMD_NAV_DELAY Delay the next navigation command a number of seconds or until a specified time
                    1: Delay	Delay (-1 to enable time-of-day fields)	min: -1 increment:1	s
                    2: Hour	hour (24h format, UTC, -1 to ignore)	min: -1 max:23 increment:1
                    3: Minute	minute (24h format, UTC, -1 to ignore)	min: -1 max:59 increment:1
                    4: Second	second (24h format, UTC, -1 to ignore)	min: -1 max:59 increment:1
                    5	Empty
                    6	Empty
                    7	Empty
                */

                fn_addMissionItem(item, mavlink20.MAV_CMD_NAV_DELAY, [
                    3600, // Delay 1 hour
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                ]);
            }

            switch (parseInt(item.missionType)) {
                case js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP:
                    fn_addMissionItem(item, js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP, [
                        0,
                        5,
                        0,
                        0.0,
                        item.lat,
                        item.lng,
                        parseFloat(item.alt),
                    ]);
                    primary_seq = mission_steps.length;
                    break;

                case mavlink20.MAV_CMD_NAV_TAKEOFF:
                    fn_addMissionItem(item, mavlink20.MAV_CMD_NAV_TAKEOFF, [
                        0.0,
                        0.0,
                        0.0,
                        0.0,
                        item.lat,
                        item.lng,
                        parseFloat(item.alt),
                    ]);
                    primary_seq = mission_steps.length;
                    fn_addMissionItem(item, js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP, [
                        0,
                        5,
                        0,
                        0.0,
                        item.lat,
                        item.lng,
                        parseFloat(item.alt),
                    ]);
                    break;

                case mavlink20.MAV_CMD_NAV_LAND:
                    fn_addMissionItem(item, mavlink20.MAV_CMD_NAV_LAND, [
                        0.0,
                        0.0,
                        0.0,
                        0.0,
                        item.lat,
                        item.lng,
                        parseFloat(item.alt),
                    ]);
                    primary_seq = mission_steps.length;
                    break;

                case mavlink20.MAV_CMD_NAV_GUIDED_ENABLE:
                    fn_addMissionItem(item, js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP, [
                        0,
                        5,
                        0,
                        0.0,
                        item.lat,
                        item.lng,
                        parseFloat(item.alt),
                    ]);
                    primary_seq = mission_steps.length;
                    fn_addMissionItem(item, mavlink20.MAV_CMD_NAV_GUIDED_ENABLE, [
                        1,
                        0,
                        0.0,
                        0.0,
                        0.0,
                        0.0,
                        0.0
                    ]);
                    break;

                case mavlink20.MAV_CMD_NAV_RETURN_TO_LAUNCH:
                    fn_addMissionItem(item, js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP, [
                        0,
                        5,
                        0,
                        0.0,
                        item.lat,
                        item.lng,
                        parseFloat(item.alt),
                    ]);
                    primary_seq = mission_steps.length;
                    fn_addMissionItem(item, mavlink20.MAV_CMD_NAV_RETURN_TO_LAUNCH, [
                        0,
                        0,
                        0.0,
                        0.0,
                        0.0,
                        0.0,
                        0.0
                    ]);
                    break;

                case js_andruavMessages.CONST_WayPoint_TYPE_SPLINE:
                    fn_addMissionItem(item, js_andruavMessages.CONST_WayPoint_TYPE_SPLINE, [
                        0,
                        5,
                        0,
                        0.0,
                        item.lat,
                        item.lng,
                        parseFloat(item.alt),
                    ]);
                    primary_seq = mission_steps.length;
                    break;

                case js_andruavMessages.CONST_WayPoint_TYPE_CIRCLE:
                    fn_addMissionItem(item, js_andruavMessages.CONST_WayPoint_TYPE_CIRCLE, [
                        0,
                        5,
                        0,
                        0.0,
                        item.lat,
                        item.lng,
                        parseFloat(item.alt),
                    ]);
                    primary_seq = mission_steps.length;
                    break;
            }

            if (item.speedRequired === true) {
                // add speed command
                /*
                    MAV_CMD_DO_CHANGE_SPEED	Change speed and/or throttle set points.
                    Mission Param #1	Speed type (0=Airspeed, 1=Ground Speed)
                    Mission Param #2	Speed (m/s, -1 indicates no change)
                    Mission Param #3	Throttle ( Percent, -1 indicates no change)
                    Mission Param #4	absolute or relative [0,1]
                    Mission Param #5	Empty
                    Mission Param #6	Empty
                    Mission Param #7	Empty
                */

                fn_addMissionItem(item, mavlink20.MAV_CMD_DO_CHANGE_SPEED, [
                    1,
                    item.speed,
                    1,
                    0.0,
                    0,
                    0,
                    0,
                    0,
                ]);
            }

            if (item.yawRequired === true) {
                /*
                    MAV_CMD_CONDITION_YAW	Reach a certain target angle.
                    Mission Param #1	target angle: [0-360], 0 is north
                    Mission Param #2	speed during yaw change:[deg per second]
                    Mission Param #3	direction: negative: counter clockwise, positive: clockwise [-1,1]
                    Mission Param #4	relative offset or absolute angle: [ 1,0]
                    Mission Param #5	Empty
                    Mission Param #6	Empty
                    Mission Param #7	Empty
                */

                fn_addMissionItem(item, mavlink20.MAV_CMD_CONDITION_YAW, [
                    item.yaw, // param1
                    0, // defalt speed [AUTO_YAW_SLEW_RATE]
                    0, // direction is not effectve in absolute degree
                    0, // absolute heading
                    0,
                    0,
                    0,
                ]);
            }

            if (eventFireRequired === true) {
                // fire event will use servo (16) as default or other suitable servo channel.
                /*
                    MAV_CMD_DO_SET_SERVO	Set a servo to a desired PWM value.
                    Mission Param #1	Servo instance number.
                    Mission Param #2	Pulse Width Modulation.
                    Mission Param #3	Empty
                    Mission Param #4	Empty
                    Mission Param #5	Empty
                    Mission Param #6	Empty
                    Mission Param #7	Empty
                */

                fn_addMissionItem(item, mavlink20.MAV_CMD_DO_SET_SERVO, [
                    16,
                    parseInt(eventFire), // param1
                    0, // param2
                    0,
                    0,
                    0,
                    0,
                ]);
            }
        }

        if (item.moduleCmds === null || item.moduleCmds === undefined) continue;

        if (item.missionType === js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP_DE) {
            fn_addModuleItem(item.moduleCmds, null,
                eventFireRequired === true ? eventFire : null,
                eventWaitRequired === true ? eventWait : null,
                item.moduleTrigger
            );
        } else {
            fn_addModuleItem(item.moduleCmds, primary_seq,
                eventFireRequired === true ? eventFire : null,
                eventWaitRequired === true ? eventWait : null,
                item.moduleTrigger
            );
        }
    }

    const de_mission = {
        'mav_waypoints': mission_steps,
        'modules': module_steps,
    };

    if (typeof p_event_scope === 'string' && p_event_scope !== '') {
        de_mission['event_scope'] = p_event_scope;
    }

    return de_mission;
}

export function fn_decodeDEMissionV1(p_de_mission) {
    const items = [];
    const warnings = [];
    let eventScope = undefined;

    if (p_de_mission === null || p_de_mission === undefined) {
        return { items, warnings, eventScope };
    }

    if (typeof p_de_mission['event_scope'] === 'string' && p_de_mission['event_scope'] !== '') {
        eventScope = p_de_mission['event_scope'];
    }

    const mav_waypoints = p_de_mission['mav_waypoints'] || [];
    const modules = p_de_mission['modules'] || [];

    let pending_event_wait = null;
    let current_item = null;

    const fn_startItem = function (missionType, mv, ft, seq) {
        const item = {
            'missionType': missionType,
            'lat': mv[4],
            'lng': mv[5],
            'alt': mv[6],
            'frameType': ft,
            'speedRequired': false,
            'speed': 5, // m/s
            'yawRequired': false,
            'yaw': 0,
            'eventWaitRequired': pending_event_wait !== null,
            'eventWait': pending_event_wait !== null ? pending_event_wait : undefined,
            'eventFireRequired': false,
            'eventFire': undefined,
            'moduleCmds': null,
            'm_primarySeq': seq,
        };
        pending_event_wait = null;
        items.push(item);
        current_item = item;
    };

    const len = mav_waypoints.length;
    let i = 0;
    while (i < len) {
        const mav_item = mav_waypoints[i];
        const seq = i + 1; // seq 0 is home
        const cmd = mav_item['c'];
        const mv = mav_item['mv'];
        const ft = mav_item['ft'];
        const next = (i + 1 < len) ? mav_waypoints[i + 1] : null;

        if (!Array.isArray(mv)) {
            warnings.push('malformed mav_waypoint at seq ' + seq + ' skipped');
            i += 1;
            continue;
        }

        switch (cmd) {
            case mavlink20.MAV_CMD_DO_SET_SERVO:
                if (mv[0] === 15 &&
                    next !== null && next['c'] === mavlink20.MAV_CMD_NAV_DELAY) {
                    // wait-for-event gate: applies to the NEXT marker
                    pending_event_wait = mv[1];
                    i += 2;
                    continue;
                }
                if (mv[0] === 16 && current_item !== null) {
                    current_item.eventFireRequired = true;
                    current_item.eventFire = mv[1];
                    i += 1;
                    continue;
                }
                warnings.push('unsupported DO_SET_SERVO item at seq ' + seq + ' skipped');
                i += 1;
                continue;

            case mavlink20.MAV_CMD_NAV_TAKEOFF:
                fn_startItem(mavlink20.MAV_CMD_NAV_TAKEOFF, mv, ft, seq);
                // takeoff is exported as TAKEOFF followed by a duplicate WAYPOINT
                if (next !== null && next['c'] === js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP) {
                    i += 2;
                } else {
                    i += 1;
                }
                continue;

            case js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP:
                // RTL and GUIDED markers are exported as WAYPOINT + command
                if (next !== null && next['c'] === mavlink20.MAV_CMD_NAV_RETURN_TO_LAUNCH) {
                    fn_startItem(mavlink20.MAV_CMD_NAV_RETURN_TO_LAUNCH, mv, ft, seq);
                    i += 2;
                    continue;
                }
                if (next !== null && next['c'] === mavlink20.MAV_CMD_NAV_GUIDED_ENABLE) {
                    fn_startItem(mavlink20.MAV_CMD_NAV_GUIDED_ENABLE, mv, ft, seq);
                    i += 2;
                    continue;
                }
                fn_startItem(js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP, mv, ft, seq);
                i += 1;
                continue;

            case mavlink20.MAV_CMD_NAV_LAND:
            case js_andruavMessages.CONST_WayPoint_TYPE_SPLINE:
            case js_andruavMessages.CONST_WayPoint_TYPE_CIRCLE:
                fn_startItem(cmd, mv, ft, seq);
                i += 1;
                continue;

            case mavlink20.MAV_CMD_DO_CHANGE_SPEED:
                if (current_item === null) {
                    warnings.push('orphan DO_CHANGE_SPEED item at seq ' + seq + ' skipped');
                    i += 1;
                    continue;
                }
                current_item.speedRequired = true;
                current_item.speed = mv[1];
                i += 1;
                continue;

            case mavlink20.MAV_CMD_CONDITION_YAW:
                if (current_item === null) {
                    warnings.push('orphan CONDITION_YAW item at seq ' + seq + ' skipped');
                    i += 1;
                    continue;
                }
                current_item.yawRequired = true;
                current_item.yaw = mv[0];
                i += 1;
                continue;

            default:
                warnings.push('unsupported mission command ' + cmd + ' at seq ' + seq + ' skipped');
                i += 1;
                continue;
        }
    }

    if (pending_event_wait !== null) {
        warnings.push('wait-for-event gate at end of mission has no following waypoint');
    }

    // attach module steps to their markers via 'ls' (= primary item seq)
    const unmatched_ls = [];
    for (let j = 0; j < modules.length; ++j) {
        const mod = modules[j];
        if (mod === null || mod === undefined) continue;

        if (mod.ls === null || mod.ls === undefined) {
            warnings.push('logical (DE) waypoint without position skipped');
            continue;
        }

        const linked_seq = parseInt(mod.ls);
        const target = items.find(item => item.m_primarySeq === linked_seq);
        if (target === undefined) {
            unmatched_ls.push(mod.ls);
            continue;
        }

        target.moduleCmds = (target.moduleCmds === null || target.moduleCmds === undefined)
            ? mod.c
            : target.moduleCmds.concat(mod.c);

        target.moduleTrigger = (mod.tr === 'reached') ? 'reached' : 'start';

        // ew/ef on module steps are redundant when the FC items already set them
        if (target.eventWaitRequired !== true && mod.ew !== null && mod.ew !== undefined) {
            target.eventWaitRequired = true;
            target.eventWait = parseInt(mod.ew);
        }
        if (target.eventFireRequired !== true && mod.ef !== null && mod.ef !== undefined) {
            target.eventFireRequired = true;
            target.eventFire = parseInt(mod.ef);
        }
    }

    if (unmatched_ls.length > 0) {
        warnings.push('module item(s) linked to unknown mission seq(s): ' + unmatched_ls.join(', '));
    }

    items.forEach(item => { delete item.m_primarySeq; });

    return { items, warnings, eventScope };
}
