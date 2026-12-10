/*************************************************************************************
 * 
 *   A N D R U A V - C L I E N T       JAVASCRIPT  LIB
 * 
 *   Author: Mohammad S. Hefny
 * 
 *   Date:   06 December 2015
 * 
 *   Date    21 Jun 2016:   GeoFence
 * 
 *   Date 23 Jul 2016
 * 
 *   Date 29 Mar 2017:		Smaller commands, web Telemetry
 * 
 *************************************************************************************/

/*jshint esversion: 6 */
import * as js_session from '../../state/session.js';
import * as js_preferences from '../../state/preferences.js';
import { CONST_EXPERIMENTAL_FEATURES_ENABLED } from '../../config/constants.js';
import { GP_EPSILON_CHANGE, GP_SUDDEN_CHANGE, GP_MIN_GAP_FAST_MS, GP_HEARTBEAT_MS } from '../../config/gamepadMap.js';
import { EVENTS as js_event } from '../../events/js_eventList.js'
import * as js_helpers from '../../helpers/js_helpers.js';
import * as js_siteConfig from '../../config/js_siteConfig.js';
//import {CADSBObject, CADSBObjectList} from 'js_adsbUnit.js';
import { js_andruav_gamepad } from '../../gamepad/js_andruav_gamepad.js'
import * as js_andruavUnit from '../../model/js_andruavUnit.js';
import * as js_andruavMessages from '../messages/js_andruavMessages.js';

import * as js_common from '../../helpers/js_common.js'
import { js_eventEmitter } from '../../events/js_eventEmitter.js'
import { CCommandAPI } from '../messages/js_commands_api.js'
import {CCommandAPI_ViewLink} from '../messages/js_commands_api_viewlinks.js'
import * as js_andruav_ws from './js_andruav_ws.js';
import { notifyUnitFieldChanged } from '../../store/unitStore.js';


import { mavlink20 } from '../../js_mavlink_v2.js'
import { js_waypointCache } from '../../services/waypoint/waypointCache.js'
import { js_wpReadStatus } from '../../services/waypoint/waypointReadStatus.js'
import { js_callbackRegistry } from '../callbackRegistry.js'
const WAYPOINT_NO_CHUNK = 0;
const WAYPOINT_CHUNK = 1;
const WAYPOINT_LAST_CHUNK = 999;




// Tasks Scope
const CONST_TASK_SCOPE_GLOBAL = 0;
const CONST_TASK_SCOPE_GLOBAL_ACCOUNT = 1;
const CONST_TASK_SCOPE_LOCALGROUP = 2;
const CONST_TASK_SCOPE_PARTYID = 3;



class CAndruavClientFacade {
    constructor() {


        this.v_axes = null;
        this.v_sendAxes = false;
        this.v_sendAxes_skip = 0;
        this.lastSentAxes = null;
        this.lastSentTime = 0;

        this.fn_init();

        js_eventEmitter.fn_subscribe(js_event.EE_GamePad_Axes_Updated, this, this.#fn_sendAxes);
        js_eventEmitter.fn_subscribe(js_event.EE_GamePad_Disconnected, this, this.#fn_gamePadDisconnected);

        // A hidden tab stops requestAnimationFrame, so the gamepad freezes
        // on its last axes while the send timer below keeps repeating them.
        // Release RC control instead of streaming stale stick values.
        this.fn_onVisibilityChange = () => {
            if (document.hidden === true) {
                this.#fn_releaseGamePadRX(this);
            }
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', this.fn_onVisibilityChange);
        }
    }

    static getInstance() {
        if (!CAndruavClientFacade.instance) {
            CAndruavClientFacade.instance = new CAndruavClientFacade();
        }
        return CAndruavClientFacade.instance;
    }


    fn_init() {
        const Me = this;
        if (this.fn_timerID_sendRXChannels === null || this.fn_timerID_sendRXChannels === undefined) {
            this.fn_timerID_sendRXChannels = setInterval(function () {
                Me.#fn_sendRXChannels(Me)
            }, js_andruavMessages.CONST_sendRXChannels_Interval);
        }

    }


    fn_destroy() {
        // Clear timer if it exists
        if (this.fn_timerID_sendRXChannels) {
            clearInterval(this.fn_timerID_sendRXChannels);
            this.fn_timerID_sendRXChannels = null;
        }

        // Safely unsubscribe from events
        try {
            js_eventEmitter.fn_unsubscribe(js_event.EE_GamePad_Axes_Updated, this);
            js_eventEmitter.fn_unsubscribe(js_event.EE_GamePad_Disconnected, this);
        } catch (error) {
            js_common.fn_console_log(`Error during unsubscription: ${error.message}`);
        }

        if (typeof document !== 'undefined' && this.fn_onVisibilityChange) {
            document.removeEventListener('visibilitychange', this.fn_onVisibilityChange);
            this.fn_onVisibilityChange = null;
        }

        // Reset other resources
        this.v_axes = null;
        this.v_sendAxes = false;
    }

    // EVENT HANDLER AREA
    #fn_sendRXChannels(p_me) {
        const unit = js_session.fn_getAndruavUnitList().getEngagedUnitRX();
        if (!unit) return;
        const axes = p_me.v_axes;
        if (axes === null || axes === undefined) return;

        const now = Date.now();
        const epsilon = GP_EPSILON_CHANGE;
        const heartbeat = GP_HEARTBEAT_MS;

        let shouldSend = false;
        let reason = 'initial';
        if (p_me.lastSentAxes === null) {
            shouldSend = true;
            reason = 'initial';
        } else {
            const d0 = Math.abs(parseFloat(axes[0]) - parseFloat(p_me.lastSentAxes[0]));
            const d1 = Math.abs(parseFloat(axes[1]) - parseFloat(p_me.lastSentAxes[1]));
            const d2 = Math.abs(parseFloat(axes[2]) - parseFloat(p_me.lastSentAxes[2]));
            const d3 = Math.abs(parseFloat(axes[3]) - parseFloat(p_me.lastSentAxes[3]));
            const maxDelta = Math.max(d0, d1, d2, d3);
            if (maxDelta >= epsilon) {
                shouldSend = true;
                reason = 'delta';
            } else if ((now - p_me.lastSentTime) >= heartbeat) {
                shouldSend = true;
                reason = 'heartbeat';
            }
        }

        if (shouldSend) {
            try {
                const d0 = (p_me.lastSentAxes ? Math.abs(parseFloat(axes[0]) - parseFloat(p_me.lastSentAxes[0])) : null);
                const d1 = (p_me.lastSentAxes ? Math.abs(parseFloat(axes[1]) - parseFloat(p_me.lastSentAxes[1])) : null);
                const d2 = (p_me.lastSentAxes ? Math.abs(parseFloat(axes[2]) - parseFloat(p_me.lastSentAxes[2])) : null);
                const d3 = (p_me.lastSentAxes ? Math.abs(parseFloat(axes[3]) - parseFloat(p_me.lastSentAxes[3])) : null);
                const maxDeltaLog = (d0 === null) ? null : Math.max(d0, d1, d2, d3);
                js_common.fn_console_log({ tag: 'RC_SEND', when: now, reason: reason, maxDelta: maxDeltaLog, axes: [axes[0], axes[1], axes[2], axes[3]] });
            } catch (e) { }
            p_me.#API_sendRXChannels(unit, axes);
            p_me.lastSentAxes = [axes[0], axes[1], axes[2], axes[3]];
            p_me.lastSentTime = now;
            p_me.v_sendAxes = false;
        }
    }

    /**
    * 
    * @param {*} p_partyID is partyID not a unit object.
    */
    API_requestID(p_partyID) {
        const cmd = CCommandAPI.API_requestID();
        if (js_session.fn_getAndruavWS() !== null && js_session.fn_getAndruavWS() !== undefined) {
            js_session.fn_getAndruavWS().API_sendCMD(p_partyID, cmd.mt, cmd.ms);
        }
    }

    /**
     * P4A-08: DE_WORLD (1093) operator-decision batch.
     * p_target '_GD_' reaches every unit AND the other GCSs.
     * p_ms = {v:1, run, ops:[{o:"state", tid, st, t, by}]}
     */
    API_sendWorldDecision(p_target, p_ms) {
        if (js_session.fn_getAndruavWS() === null || js_session.fn_getAndruavWS() === undefined) return;
        js_session.fn_getAndruavWS().API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_DE_World, p_ms);
    }

    /**
     * P4F-03: DE_EVENT (1090) from the GCS - a manual sticky fire
     * (target '_GD_') or a fact-sync reply (target = one requester):
     * replayed facts, sys.facts.req/done. p_ms is the wire envelope
     * verbatim ({v:1, op, oh, run, id, src, seq, t, age, ttl, n, p, ...}).
     */
    API_sendEvent(p_target, p_ms) {
        if (js_session.fn_getAndruavWS() === null || js_session.fn_getAndruavWS() === undefined) return;
        js_session.fn_getAndruavWS().API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_DE_Event, p_ms);
    }

    /**
     * P4A-09: DE_OP_CONTROL (1094) - the two-phase fleet deploy channel.
     * p_ms is one of the deploy wire messages (deploySession.ts):
     *   {a:"prepare", op, oh, run, bind, pkg, hash}   per bound vehicle
     *   {a:"start", run, t_start, start_in_ms, start?}
     *   {a:"abort", run, why}    {a:"status", run}
     *   {a:"release", run, aid, index}  P6-07 — GCS-initiated sector
     *   release (P4B-06 takeover); p_target is the sector's owner
     * p_target is a party id (never broadcast - the binding scopes it).
     */
    API_sendOpControl(p_target, p_ms) {
        if (js_session.fn_getAndruavWS() === null || js_session.fn_getAndruavWS() === undefined) return;
        js_session.fn_getAndruavWS().API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_DE_Op_Control, p_ms);
    }

    /**
    * 
    * @param {*} p_target is partyID or special target (e.g. _GCS_). Null/undefined broadcasts to group.
    * @param {*} p_text chat text message.
    */
    API_sendChatMessage(p_target, p_text) {
        if (js_session.fn_getAndruavWS() === null || js_session.fn_getAndruavWS() === undefined) return;

        const cmd = CCommandAPI.API_sendChatMessage(p_text);
        js_session.fn_getAndruavWS().API_sendCMD(p_target, cmd.mt, cmd.ms);
    };


    /**
    * 
    * @param {*} p_target is partyID not a unit object.
    */
    API_sendID(p_target) {
        if (js_session.fn_getAndruavWS() === null || js_session.fn_getAndruavWS() === undefined) return;
        if (js_session.fn_getAndruavWS().m_andruavUnit === null || js_session.fn_getAndruavWS().m_andruavUnit === undefined) return;

        let msg = {
            VT: js_andruavUnit.CONST_VEHICLE_GCS, // VehicleType
            GS: js_session.fn_getAndruavWS().m_andruavUnit.m_IsGCS, // IsCGS
            VR: 0, // VideoRecording [OPTIONAL in later Andruav versions]
            //FI: js_andruav_ws.AndruavClientWS.m_andruavUnit.m_useFCBIMU, // useFCBIMU
            //AR: js_andruav_ws.AndruavClientWS.m_andruavUnit.m_isArmed, // m_isArmed
            //FL: js_andruav_ws.AndruavClientWS.m_andruavUnit.m_isFlying, // m_isFlying
            SD: js_session.fn_getAndruavWS().m_andruavUnit.m_IsShutdown,
            //TP: js_andruav_ws.AndruavClientWS.m_andruavUnit.m_telemetry_protocol,
            UD: js_session.fn_getAndruavWS().m_andruavUnit.m_unitName,
            DS: js_session.fn_getAndruavWS().m_andruavUnit.Description,
            p: js_session.fn_getAndruavWS().m_permissions
        };

        // embedding messages - new technique.
        if ((js_session.fn_getMyposition() !== null)
            && (js_siteConfig.CONST_DONT_BROADCAST_GCS_LOCATION === false)
        ) {
            const loc = js_session.fn_getMyposition().coords;
            const cmd = CCommandAPI.API_do_SendHomeLocation(null, loc.latitude, loc.longitude, loc.altitude, loc.accuracy, loc.altitudeAccuracy);
            msg[cmd.mt] = cmd.ms;
        }


        js_session.fn_getAndruavWS().API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_ID, msg);
    };

    API_requestP2P(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_requestP2P(p_andruavUnit);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_requestSDR(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_requestSDR(p_andruavUnit);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_scanSDRDrivers(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_scanSDRDrivers(p_andruavUnit);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_scanSDRFreq(p_andruavUnit, p_on_off) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_scanSDRFreq(p_on_off);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_requestGPIOStatus(p_andruavUnit, p_module_key, p_pin_number) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_requestGPIOStatus(p_andruavUnit, p_module_key, p_pin_number);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_writeGPIO(p_andruavUnit, p_module_key, p_pin_number, p_pin_value_new) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_writeGPIO(p_andruavUnit, p_module_key, p_pin_number, p_pin_value_new);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_writeGPIO_PWM(p_andruavUnit, p_module_key, p_pin_number, p_pin_value_new, p_pin_pwm_width_new) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_writeGPIO_PWM(p_andruavUnit, p_module_key, p_pin_number, p_pin_value_new, p_pin_pwm_width_new);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_soundTextToSpeech(p_andruavUnit, p_text, p_language, p_pitch, p_volume) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_soundTextToSpeech(p_andruavUnit, p_text, p_language, p_pitch, p_volume);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_soundPlayFile(p_andruavUnit, p_file) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_soundPlayFile(p_andruavUnit, p_file);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_soundStopFile(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_soundStopFile(p_andruavUnit);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    // ---- TELNET ----

    API_telnetOpen(p_andruavUnit, p_shell) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const cmd = CCommandAPI.API_telnetOpen(p_andruavUnit, p_shell);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_telnetClose(p_andruavUnit, p_session_id) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const cmd = CCommandAPI.API_telnetClose(p_andruavUnit, p_session_id);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_telnetList(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const cmd = CCommandAPI.API_telnetList(p_andruavUnit);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_telnetResize(p_andruavUnit, p_session_id, p_cols, p_rows) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const cmd = CCommandAPI.API_telnetResize(p_andruavUnit, p_session_id, p_cols, p_rows);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_telnetData(p_andruavUnit, p_session_id, p_text) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const cmd = CCommandAPI.API_telnetData(p_andruavUnit, p_session_id, p_text);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_scanP2P(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_scanP2P();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_resetP2P(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_resetP2P();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_makeSwarm(p_andruavUnit, p_formationID, p_horizontal_distance, p_vertical_distance) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        if (p_formationID === null || p_formationID === undefined) return;

        const cmd = CCommandAPI.API_makeSwarm(p_andruavUnit, p_formationID, p_horizontal_distance, p_vertical_distance);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_setSDRConfig(p_andruavUnit, p_fequency_center, p_fequency,
        p_gain, p_sample_rate,
        p_decode_mode, p_driver_index, p_interval,
        p_display_bars, p_trigger_level
    ) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_setSDRConfig(p_andruavUnit, p_fequency_center, p_fequency,
            p_gain, p_sample_rate,
            p_decode_mode, p_driver_index, p_interval,
            p_display_bars, p_trigger_level
        );
        if (cmd === null || cmd === undefined) return;
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_activateSDR(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        let p_msg = {
            'a': js_andruavMessages.CONST_SDR_ACTION_CONNECT
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_SDR_ACTION, p_msg);
    }

    API_requestFromDroneToFollowAnother(p_andruavUnit, slaveIndex, leaderPartyID, do_follow) {

        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const cmd = CCommandAPI.API_requestFromDroneToFollowAnother(p_andruavUnit, slaveIndex, leaderPartyID, do_follow);


        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    };


    #API_sendRXChannels(p_andruavUnit, p_unified_virtual_axis) {
        // IMPORTANT: Convert [-1,1] to [0,1000] IMPORTANT: -1 means channel release so min is 0
        let p_msg = {
            'R': parseInt(parseFloat(p_unified_virtual_axis[0]) * 500 + 500),  // Rudder
            'T': parseInt(-parseFloat(p_unified_virtual_axis[1]) * 500 + 500), // Throttle
            'A': parseInt(parseFloat(p_unified_virtual_axis[2]) * 500 + 500),  // Aileron
            'E': parseInt(parseFloat(p_unified_virtual_axis[3]) * 500 + 500),  // Elevator
        };

        js_common.fn_console_log(p_msg);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteControl2, p_msg);
    };


    /**
    * 
    */
    API_do_ServoChannel(p_andruavUnit, p_channel_num, p_value) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_do_ServoChannel(p_channel_num, p_value);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }



    // Very Danger to expose [emergencyDisarm]
    API_do_Arm(p_andruavUnit, param_toArm, param_emergencyDisarm) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let msg = {
            A: param_toArm,
            D: param_emergencyDisarm
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_Arm, msg);
    }


    API_do_ChangeAltitude(p_andruavUnit, param_altitude) {
        if ((p_andruavUnit === null || p_andruavUnit === undefined) || (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined)) return;

        const cmd = CCommandAPI.API_doChangeAltitude(param_altitude);

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_do_YAW(p_andruavUnit, v_targetAngle, v_turnRate, v_isClockwise, v_isRelative) {
        if ((p_andruavUnit === null || p_andruavUnit === undefined) || (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined)) return;

        const cmd = CCommandAPI.API_doYaw(v_targetAngle, v_turnRate, v_isClockwise, v_isRelative);

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_do_SendHomeLocation(p_partyID, p_latitude, p_longitude, p_altitude, p_radius_accuracy, p_altitude_accuracy) {

        if (p_partyID === null || p_partyID === undefined) return;

        const cmd = CCommandAPI.API_do_SendHomeLocation(null, p_latitude, p_longitude, p_altitude, p_radius_accuracy, p_altitude_accuracy);

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_partyID, cmd.mt, cmd.ms);
    }


    API_do_SetHomeLocation(p_partyID, p_latitude, p_longitude, p_altitude) {

        if (p_partyID === null || p_partyID === undefined) return;

        const cmd = CCommandAPI.API_do_SetHomeLocation(null, p_latitude, p_longitude, p_altitude);

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_partyID, cmd.mt, cmd.ms);
    }

    API_do_GetHomeLocation(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let v_msg = {
            C: js_andruavMessages.CONST_TYPE_AndruavMessage_HomeLocation
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, v_msg);
    };



    API_do_GimbalCtrl(p_andruavUnit, p_pitch, p_roll, p_yaw, p_isAbsolute) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let v_msg = {
            A: Math.round(p_pitch),
            B: Math.round(p_roll),
            C: Math.round(p_yaw),
            D: p_isAbsolute

        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_GimbalCtrl, v_msg);
    }


    API_do_ChangeSpeed2(p_andruavUnit, p_speed, p_isGroundSpeed, p_throttle, p_isRelative) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let v_msg = {
            a: p_speed,
            b: (p_isGroundSpeed === null || p_isGroundSpeed === undefined) ? true : p_isGroundSpeed,
            c: (p_throttle === null || p_throttle === undefined) ? -1 : p_throttle,
            d: (p_isRelative === null || p_isRelative === undefined) ? false : p_isRelative

        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_ChangeSpeed, v_msg);
    }

    API_do_Land(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let v_msg = {};
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_Land, v_msg);
    }

    //TODO: change p_partyID to p_andruavUnit
    API_do_FlightMode(p_andruavUnit, flightMode) {
        let v_msg = {
            F: flightMode
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_FlightControl, v_msg);
    }


    API_setGPSSource(p_andruavUnit, p_source) { // (p_andruavUnit,OnOff)

        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let v_msg = {
            C: js_andruavMessages.CONST_RemoteCommand_SET_GPS_SOURCE,
            s: p_source
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, v_msg);
    };


    API_WebRTC_Signalling(p_partyID, p_webrtcMsg) {
        let v_msg = {
            w: p_webrtcMsg
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_partyID, js_andruavMessages.CONST_TYPE_AndruavMessage_Signaling, v_msg);

    }

    API_CONST_RemoteCommand_streamVideo(p_andruavUnit, p_OnOff, p_number, p_channel) {

        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let v_msg = {
            C: js_andruavMessages.CONST_RemoteCommand_STREAMVIDEO,
            Act: p_OnOff
        };

        if (p_OnOff === false) {
            v_msg.CH = p_channel;
            v_msg.N = p_number;
        }

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, v_msg);
        js_eventEmitter.fn_dispatch(js_event.EE_Video_State_Change, { unit: p_andruavUnit, onff: p_OnOff });

    };

    API_CONST_RemoteCommand_rotateVideo(p_andruavUnit, p_rotation_angle, p_channel) {

        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let v_msg = {
            C: js_andruavMessages.CONST_RemoteCommand_ROTATECAM,
            r: p_rotation_angle,
            a: p_channel
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, v_msg);

    };


    /**
         * 
         * 
         * @param {any} p_partyID
         * @param {any} latitude
         * @param {any} longitude
         * @param {any} altitude
         * @param {any} xVel : this can be null in this case all velocity parameters will be ignored
         * @param {any} yVel
         * @param {any} zVel
         */
    API_do_FlyHere(p_partyID, p_latitude, p_longitude, p_altitude, p_xVel, p_yVel, p_zVel) {

        const msg = CCommandAPI.API_do_FlyHere(p_latitude, p_longitude, p_altitude, p_xVel, p_yVel, p_zVel);

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_partyID, msg.mt, msg.ms);
    }


    API_do_CircleHere(p_partyID, p_latitude, p_longitude, p_altitude, p_radius, p_turns) {

        const msg = CCommandAPI.API_do_CircleHere(p_latitude, p_longitude, p_altitude, p_radius, p_turns);

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_partyID, msg.mt, msg.ms);
    }


    API_requestReloadLocalGroupGeoFenceTasks(v_target) {
        this._API_requestReloadLocalGroupTasks(v_target, CONST_TASK_SCOPE_LOCALGROUP, js_andruavMessages.CONST_TYPE_AndruavMessage_ExternalGeoFence);
    }


    // local function
    _API_requestReloadLocalGroupTasks(v_target, v_taskscope, v_tasktype) {
        let v_msg = {
            C: js_andruavMessages.CONST_TYPE_AndruavSystem_LoadTasks, // hardcoded here
            ts: v_taskscope
        };

        if (v_tasktype !== null && v_tasktype !== undefined)
            v_msg.tp = v_tasktype;


        js_andruav_ws.AndruavClientWS.API_sendCMD(v_target, js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, v_msg);
    };


    API_requestGeoFences(p_andruavUnit, p_fenceName) {
        if (!p_andruavUnit?.getPartyID()) return;

        let v_msg = {
            C: js_andruavMessages.CONST_TYPE_AndruavMessage_GeoFence

        };
        if (p_fenceName !== null && p_fenceName !== undefined) {
            v_msg.fn = p_fenceName;
        }

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, v_msg);
    };


    API_requestGeoFencesAttachStatus(p_andruavUnit, p_fenceName) {

        const c_party = p_andruavUnit?.getPartyID();
        if (!c_party) return;


        const cmd = CCommandAPI.API_requestGeoFencesAttachStatus(c_party, p_fenceName);

        js_andruav_ws.AndruavClientWS.API_sendCMD(c_party, cmd.mt, cmd.ms);
    };


    API_requestDeleteGeoFences(p_andruavUnit, p_fenceName) {


        let v_msg = {
            C: js_andruavMessages.CONST_RemoteCommand_CLEAR_FENCE_DATA

        };
        if (p_fenceName !== null && p_fenceName !== undefined) {
            v_msg.fn = p_fenceName;
        }


        js_andruav_ws.AndruavClientWS.API_sendCMD((p_andruavUnit !== null && p_andruavUnit !== undefined) ? p_andruavUnit.getPartyID() : null, js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, v_msg);
    };


    /**
     * TASK-P2-03 — upload a compiled de.package/2 to the unit's de_comm
     * supervisor. p_wire is the fn_packageWire() result
     * (src/js/core/mission/packageHash.ts): {pkg: canonical string,
     * hash: "sha256:<hex>"}. The vehicle hashes `pkg` bytes verbatim.
     */
    API_uploadDEPackage(p_andruavUnit, p_wire, p_eraseFirst, p_ack) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const v_msg = {
            pkg: p_wire.pkg,
            hash: p_wire.hash,
            e: p_eraseFirst === true
        };
        // P5-01 — the operator's acknowledged verifier warnings
        // (["<rule>@<path>", ...]); de_comm journals "VERIFY ack=<n>",
        // older de_comm ignores the field
        if (Array.isArray(p_ack) && p_ack.length > 0) v_msg.ack = p_ack;

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_DE_Package_Upload, v_msg);
    };

    /**
     * TASK-P2-12 — send a supervisor action (1086) to the unit's de_comm:
     * {a: p_action, ...p_extra}. Actions: start, stop, pause, resume,
     * activate, fire, clear, status, journal (+ guided/goto helpers).
     * P6-07 adds end_mission ({a:"end_mission"} for the nav lane's
     * active mission; {a:"end_mission", lane:"sensor", mission} frees a
     * sensor slot — both journal OPERATOR and refuse with a reason).
     * @param {object} p_andruavUnit - target unit
     * @param {string} p_action - the 'a' verb
     * @param {object} [p_extra] - extra wire fields (mission, event, from...)
     */
    API_supervisorAction(p_andruavUnit, p_action, p_extra) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const v_msg = { a: p_action };
        if (p_extra !== null && p_extra !== undefined && typeof p_extra === 'object') {
            Object.assign(v_msg, p_extra);
        }

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_DE_Supervisor_Action, v_msg);
    };

    /**
     * TASK-P3-02 — request the unit's capability registry snapshot (1089
     * {r:true}). Sent when a unit is first seen and when the details tab
     * opens; units without Phase-3 support ignore the unknown type.
     * @param {object} p_andruavUnit - target unit
     */
    API_requestCapabilities(p_andruavUnit) {
        if (p_andruavUnit == null) return;
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_Unit_Capabilities, { r: true });
    };

    API_requestDeleteWayPoints(p_andruavUnit) {

        // DO NOT Send this command globally to all units. It is a unit specific command.
        // TODO: Restrict this from SERVER
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        const c_party = p_andruavUnit != null ? p_andruavUnit.getPartyID() : null;

        const cmd = CCommandAPI.API_requestDeleteWayPoints();
        js_andruav_ws.AndruavClientWS.API_sendCMD(c_party, cmd.mt, cmd.ms);
    };


    API_requestDeleteFenceByName(p_andruavUnit, p_fenceName) {

        const c_party = p_andruavUnit != null ? p_andruavUnit.getPartyID() : null;

        const cmd = CCommandAPI.API_requestDeleteFenceByName(p_fenceName);

        js_andruav_ws.AndruavClientWS.API_sendCMD(c_party, cmd.mt, cmd.ms);

    };


    /**
         * 
         * @param {*} p_andruavUnit 
         * @param {*} p_missionNumber mission is zero based - zero is home position
         */
    API_do_StartMissionFrom(p_andruavUnit, p_missionNumber) {

        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        if (p_missionNumber < 0)
            p_missionNumber = 0;

        const p_msg = {

            C: js_andruavMessages.CONST_RemoteCommand_SET_START_MISSION_ITEM,
            n: p_missionNumber
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, p_msg);


    };


    /**
     * GF-01 - the operator's "fire event" rides the permission-gated 1086
     * supervisor action ({a:"fire", event:<id>}), one send per agent unit,
     * instead of a raw broadcast 1061 that every unit would act on
     * unchecked. de_comm drops server-sourced 1061 at the pre-gate; the
     * 1086 lands in the unit's onExternalEvent locally.
     * p_andruavUnit null = every connected agent unit (GCS entries are
     * skipped); units without mission-control permission answer with
     * their normal 1086 error.
     * @param {object} p_andruavUnit - target unit or null for all agents
     * @param {*} p_event_id - the event id to fire
     */
    API_FireDeEvent(p_andruavUnit, p_event_id) {
        if (CONST_EXPERIMENTAL_FEATURES_ENABLED === false) { // used to test behavior after removing code and as double check
            return;
        }

        const v_extra = { event: String(p_event_id) };

        if (p_andruavUnit !== null && p_andruavUnit !== undefined) {
            this.API_supervisorAction(p_andruavUnit, 'fire', v_extra);
            return;
        }

        const v_units = js_andruavUnit.AndruavUnitList.fn_getUnitsArray();
        for (const [, v_unit] of v_units) {
            if (v_unit === null || v_unit === undefined || v_unit.m_IsGCS === true) continue;
            this.API_supervisorAction(v_unit, 'fire', v_extra);
        }
    }

    // CODEBLOCK_START
    API_requestSearchableTargets(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        if (CONST_EXPERIMENTAL_FEATURES_ENABLED === false) { // used to test behavior after removing code and as double check
            return;
        }

        let p_msg = {};
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_SearchTargetList, p_msg);
    }
    // CODEBLOCK_END

    API_requestUdpProxyStatus(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const msg = {
            C: js_andruavMessages.CONST_TYPE_AndruavMessage_UdpProxy_Info
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, msg);

    }

    /// GL-0111: 9021 UdpProxyPeer — {tg_unit, act, ...extra} on the system
    /// channel (act query/allow/reset/switch/reject/kick/change_port).
    API_udpProxyPeerRequest(p_andruavUnit, p_act, p_extra) {
        if (p_andruavUnit == null || p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const ms = { tg_unit: p_andruavUnit.getPartyID(), act: p_act };
        if (p_extra !== null && p_extra !== undefined) Object.assign(ms, p_extra);
        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_UdpProxyPeer, ms);
    }

    /// GL-0111: an incoming 9021 — relay pushes {tg_unit, act:'attempt'|
    /// 'switched'|'state'|'changed'} or a reply to our own request (no
    /// act, carries pinned). Maps the state onto m_Telemetry so
    /// useUnitField subscribers re-render.
    fn_onUdpProxyPeer(p_ms) {
        if (p_ms === null || p_ms === undefined || p_ms.tg_unit == null) return;
        const v_unit = js_session.fn_getAndruavUnitList().fn_getUnit(p_ms.tg_unit);
        if (v_unit == null || v_unit.m_Telemetry == null) return;
        const v_pid = v_unit.getPartyID();
        // GL-0112: a refused/rejected request lands as ms.error (or an
        // applied:false reply) — surface it on the control; anything else
        // clears a previous error
        if (p_ms.error != null || p_ms.applied === false) {
            v_unit.m_Telemetry.m_udpProxy_peer_error = p_ms.error != null ? p_ms.error : 'not_applied';
            notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_peer_error');
        } else if (v_unit.m_Telemetry.m_udpProxy_peer_error != null) {
            v_unit.m_Telemetry.m_udpProxy_peer_error = null;
            notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_peer_error');
        }
        const fn_sync = (v_gcs) => {
            // a pinned.gcs row: the waiting attempt and the held pin
            const v_att = v_gcs !== null && v_gcs !== undefined ? v_gcs.attempt : undefined;
            v_unit.m_Telemetry.m_udpProxy_gcs_attempt = v_att
                ? { ip: v_att.ip, port: v_att.port, others: v_att.others || 0, until_ms: v_att.until_ms || 0 }
                : null;
            v_unit.m_Telemetry.m_udpProxy_pinned = (v_gcs !== null && v_gcs !== undefined && v_gcs.ip != null)
                ? { ip: v_gcs.ip, port: v_gcs.port }
                : null;
            notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_gcs_attempt');
            notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_pinned');
        };
        switch (p_ms.act) {
            case 'attempt':
                v_unit.m_Telemetry.m_udpProxy_gcs_attempt = {
                    ip: p_ms.from_ip, port: p_ms.from_port,
                    others: p_ms.others || 0, until_ms: p_ms.until_ms || 0
                };
                notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_gcs_attempt');
                break;
            case 'switched':
                // the lock moved: a waiting request is answered, and the
                // new holder is the current pin
                v_unit.m_Telemetry.m_udpProxy_gcs_attempt = null;
                v_unit.m_Telemetry.m_udpProxy_gcs_switched = {
                    ip: p_ms.from_ip, port: p_ms.from_port, reason: p_ms.reason
                };
                v_unit.m_Telemetry.m_udpProxy_pinned = p_ms.from_ip != null
                    ? { ip: p_ms.from_ip, port: p_ms.from_port }
                    : null;
                notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_gcs_attempt');
                notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_gcs_switched');
                notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_pinned');
                break;
            case 'state':
                fn_sync(p_ms.pinned !== null && p_ms.pinned !== undefined ? p_ms.pinned.gcs : undefined);
                break;
            case 'changed':
                // after change_port the pair sits on a fresh socket2 port
                v_unit.m_Telemetry.m_udpProxy_socket2 = p_ms.socket2 || null;
                notifyUnitFieldChanged(v_pid, 'm_Telemetry.m_udpProxy_socket2');
                break;
            default:
                // no act: a reply to our request carries the pinned row
                if (p_ms.pinned !== undefined) {
                    fn_sync(p_ms.pinned !== null && p_ms.pinned !== undefined ? p_ms.pinned.gcs : undefined);
                }
        }
    }

    API_setUdpProxyClientPort(p_andruavUnit, p_clientPort) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const msg = {
            C: js_andruavMessages.CONST_RemoteCommand_SET_UDPPROXY_CLIENT_PORT,
            P: p_clientPort
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, msg);

    }

    API_requestMissionCount(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const msg = {
            C: js_andruavMessages.CONST_RemoteCommand_MISSION_COUNT
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, msg);

    }

    API_requestWayPoints(p_andruavUnit, p_enableFCB) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        // an FC read is already in flight - a second request would reset the
        // chunk cache mid-transfer; the unit answers ph:'busy' anyway.
        if (js_wpReadStatus.fn_isBusy(p_andruavUnit.getPartyID())) return;
        let msg = {};
        if (p_enableFCB === true) {
            js_wpReadStatus.fn_begin(p_andruavUnit.getPartyID());
            msg.C = js_andruavMessages.CONST_RemoteCommand_RELOAD_WAY_POINTS_FROM_FCB;
        } else {
            msg.C = js_andruavMessages.CONST_RemoteCommand_GET_WAY_POINTS;
        }

        // ! due to disconnection or repeated request this array could be filled of an incomplete previous request.
        // ! this value will be reset each time load wp is called.
        js_waypointCache.fn_clear(p_andruavUnit.getPartyID());
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, msg);
    };


    API_requestParamList(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;

        let msg = {};
        msg.C = js_andruavMessages.CONST_RemoteCommand_REQUEST_PARAM_LIST;

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, msg);
    };


    API_requestCameraList(p_andruavUnit, p_callback) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        if (p_callback !== null && p_callback !== undefined) {
            js_callbackRegistry.fn_register(js_andruavMessages.CONST_TYPE_AndruavMessage_CameraList, p_callback);
        }

        let p_msg = {
            C: js_andruavMessages.CONST_TYPE_AndruavMessage_CameraList
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, p_msg);
    };


    API_requestSoundList(p_andruavUnit, p_callback) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        if (p_callback !== null && p_callback !== undefined) {
            js_callbackRegistry.fn_register(js_andruavMessages.CONST_TYPE_AndruavMessage_SOUND_LIST, p_callback);
        }

        let p_msg = {
            C: js_andruavMessages.CONST_TYPE_AndruavMessage_SOUND_LIST
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, p_msg);
    };


    /*
        * Disable Geo Fence info to Offline Tasks
        * */
    API_disableWayPointTasks(p_accountID, p_groupName, p_partyID, p_receiver, p_isPermanent) {
        if (p_partyID === null || p_partyID === undefined)
            p_partyID = '_any_';

        if (p_groupName === null || p_groupName === undefined)
            p_groupName = '_any_';

        let p_msg = {
            ai: p_accountID,
            ps: p_partyID,
            gn: p_groupName,
            // sender: this.partyID,
            // receiver: receiver,
            mt: js_andruavMessages.CONST_TYPE_AndruavMessage_ExternalCommand_WayPoints,
            ip: p_isPermanent,
            enabled: 1
        }

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_DisableTasks, p_msg);
    };

    /**
     * Save mission to storage server via comm server
     * @param {string} p_unitId - Unit ID
     * @param {string} p_missionId - Mission ID (may be null — the storage server generates a UUID)
     * @param {string} p_name - Mission name
     * @param {object} p_data - Mission data (DE format JSON)
     * @param {object} [p_opts] - Optional: {kind: 'de_plan'|'de_operation'|..., meta: object, rq: string}
     */
    API_saveMission(p_unitId, p_missionId, p_name, p_data, p_opts) {
        let p_msg = {
            unitId: p_unitId,
            missionId: p_missionId,
            name: p_name,
            data: p_data
        };

        if (p_opts !== null && p_opts !== undefined) {
            if (p_opts.kind != null) p_msg.kind = p_opts.kind;
            if (p_opts.meta != null) p_msg.meta = p_opts.meta;
            if (p_opts.rq != null) p_msg.rq = p_opts.rq;
        }

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_SaveMission, p_msg);
    }

    /**
     * Metadata-only mission listing (P1F-01 {list:true} form) via comm server.
     * Reply arrives as EE_Mission_Loaded with {list:true, missions:[{missionId,
     * name, kind, unitId, version, size, meta, updated_at}], rq}.
     * @param {object} p_opts - {kind?, unitId?, before?, rq?}
     */
    API_listMissions(p_opts) {
        const opts = p_opts !== null && p_opts !== undefined ? p_opts : {};
        let p_msg = { list: true };

        if (opts.unitId != null) p_msg.unitId = opts.unitId;
        if (opts.kind != null) p_msg.kind = opts.kind;
        if (opts.before != null) p_msg.before = opts.before;
        if (opts.rq != null) p_msg.rq = opts.rq;

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_LoadMission, p_msg);
    }

    /**
     * Load mission from storage server via comm server
     * @param {string} p_unitId - Unit ID
     * @param {string} p_missionId - Optional mission ID (if null, loads all missions for unit)
     * @param {object} [p_opts] - Optional: {rq: string} request id echoed in the reply
     */
    API_loadMission(p_unitId, p_missionId = null, p_opts) {
        let p_msg = {
            unitId: p_unitId
        };

        if (p_missionId !== null && p_missionId !== undefined) {
            p_msg.missionId = p_missionId;
        }

        if (p_opts !== null && p_opts !== undefined && p_opts.rq != null) {
            p_msg.rq = p_opts.rq;
        }

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_LoadMission, p_msg);
    }

    /**
     * Delete mission from storage server via comm server
     * @param {string} p_missionId - Mission ID to delete
     */
    API_deleteMission(p_missionId) {
        let p_msg = {
            missionId: p_missionId
        };

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_DeleteMission, p_msg);
    }

    /**
     * Query comm server for storage server connection status.
     * Reply arrives as CONST_TYPE_AndruavSystem_StateServer system message.
     */
    API_queryStorageServerStatus() {
        const p_msg = {
            sc: js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer_SubCmd_Is_Storage_Server_Connected
        };

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer, p_msg);
    }

    API_queryMeshTree() {
        const p_msg = {
            sc: js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer_SubCmd_Mesh_Tree
        };

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer, p_msg);
    }

    /**
     * Load news (global + this account's news) from storage server via comm server.
     * Reply arrives as CONST_TYPE_AndruavSystem_LoadNews; live updates arrive
     * unsolicited as CONST_TYPE_AndruavSystem_NewsPush.
     */
    API_loadNews() {
        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_LoadNews, {});
    }

    /**
     * Save (create) an account-scoped news item via comm server.
     * Global-scope news can only be posted from the storage server admin dashboard.
     * @param {string} p_title - optional title
     * @param {string} p_body - news text
     * @param {number} p_priority - 0=info, 1=warning, 2=critical
     * @param {number} p_expiresAt - optional epoch seconds
     */
    API_saveNews(p_title, p_body, p_priority, p_expiresAt = null) {
        let p_msg = {
            title: p_title,
            body: p_body,
            priority: p_priority
        };

        if (p_expiresAt !== null && p_expiresAt !== undefined) {
            p_msg.expiresAt = p_expiresAt;
        }

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_SaveNews, p_msg);
    }

    /**
     * Disable (soft-delete) a news item via comm server.
     * @param {string} p_newsId
     */
    API_deleteNews(p_newsId) {
        let p_msg = {
            newsId: p_newsId
        };

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_DeleteNews, p_msg);
    }


    API_TXCtrl(p_andruavUnit, p_subAction) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let p_msg = {
            b: p_subAction

        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteControlSettings, p_msg);

    }


    API_connectToFCB(p_andruavUnit) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        let p_msg = {
            C: js_andruavMessages.CONST_RemoteCommand_CONNECT_FCB

        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, p_msg);
    }


    API_SwitchCamera(p_target, p_cameraUniqueName) {
        let msg = {
            u: p_cameraUniqueName
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_CameraSwitch, msg);
    };


    /**
     * WC-0069: route a de_capture channel to a camera (CAPTURE_ACTION_ROUTE,
     * de_framebus/PROTOCOL.md group A). p_cam is the human camera name
     * '<cap_ns>.<key>'; the video bar's tracked mark moves only when the
     * ROUTES state reports the change.
     */
    API_CAPTURE_routeCamera(p_andruavUnit, p_cam, p_channel) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const v_msg = {
            a: js_andruavMessages.CONST_CAPTURE_ACTION_ROUTE,
            cam: p_cam,
            ch: p_channel
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_CAPTURE_ACTION, v_msg);
    };


    /** Set one de_capture channel profile. Zero values inherit the native camera mode. */
    API_CAPTURE_setChannelProfile(p_andruavUnit, p_channel, p_width, p_height, p_fps, p_format = 0) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const v_msg = {
            a: js_andruavMessages.CONST_CAPTURE_ACTION_SET_CHANNEL_PROFILE,
            ch: p_channel,
            w: p_width,
            h: p_height,
            r: p_fps,
            fmt: p_format
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_CAPTURE_ACTION, v_msg);
    };

    /** Restart one camera worker in a native mode. Runtime only; de_capture does not persist it. */
    API_CAPTURE_setCameraMode(p_andruavUnit, p_cam, p_width, p_height, p_fps) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const v_msg = {
            a: js_andruavMessages.CONST_CAPTURE_ACTION_SET_CAMERA_MODE,
            cam: p_cam,
            w: p_width,
            h: p_height,
            r: p_fps
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_CAPTURE_ACTION, v_msg);
    };

    /** Send one IR fusion action. SET payloads carry absolute values. */
    API_IR_fusionAction(p_andruavUnit, p_action, p_params = {}) {
        if (p_andruavUnit.getPartyID() === null || p_andruavUnit.getPartyID() === undefined) return;
        const v_msg = { a: p_action, ...p_params };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_IR_CAMERA_MI48_ACTION, v_msg);
    };


    API_TurnMobileFlash(p_target, p_flashOn, p_cameraUniqueName) {
        let msg = {
            f: p_flashOn,
            u: p_cameraUniqueName
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_CameraFlash, msg);
    };


    API_CONST_RemoteCommand_zoomCamera(p_target, p_cameraUniqueName, p_isZoomeIn, p_zoomValue, p_zoomValueStep) {
        let msg = {
            u: p_cameraUniqueName,
            a: p_isZoomeIn
        };

        if (p_zoomValue !== null && p_zoomValue !== undefined)
            msg.b = p_zoomValue;

        if (p_zoomValueStep !== null && p_zoomValueStep !== undefined)
            msg.c = p_zoomValueStep;



        js_andruav_ws.AndruavClientWS.API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_CameraZoom, msg);
    };


    API_CONST_RemoteCommand_takeImage2(p_target, _cameraSource, _numberofImages, _timeBetweenShots, _distanceBetweenShots, _gcsSmall) {
        const msg = {
            a: _cameraSource,
            b: parseInt(_numberofImages),
            c: parseFloat(_timeBetweenShots),
            d: parseFloat(_distanceBetweenShots),
            // e: 1 = send a low-res PNG to GCS (saved file stays full-res). 0/absent = full-res.
            e: (_gcsSmall === true) ? 1 : 0
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_Ctrl_Camera, msg);
    };


    API_CONST_RemoteCommand_recordVideo(p_target, p_trackId, p_OnOff) {
        let v_unit = js_session.fn_getAndruavUnitList().fn_getUnit(p_target);
        if (v_unit === null || v_unit === undefined) { // you may declare an error message or send for ID Request
            return;
        }

        let v_OnOff;

        if (p_OnOff !== null && p_OnOff !== undefined) {
            v_OnOff = p_OnOff;
        } else {
            v_OnOff = !v_unit.m_Video.VideoRecording
        }

        const v_msg = {
            C: js_andruavMessages.CONST_RemoteCommand_RECORDVIDEO,
            // New field here
            T: p_trackId,
            Act: v_OnOff
        };
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_target, js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, v_msg);
        js_eventEmitter.fn_dispatch(js_event.EE_Video_State_Change, { unit: v_unit, onff: v_OnOff });
    };


    API_saveGeoFenceTasks(p_accountID, m_groupName, p_partyID, p_receiver, isPermanent, m_geofenceInfo) {
        if (p_partyID === null || p_partyID === undefined)
            p_partyID = '_any_';

        if (m_groupName === null || m_groupName === undefined)
            m_groupName = '_any_';

        const c_msg = {
            ai: p_accountID,
            ps: p_partyID,
            gn: m_groupName,
            s: this.partyID,
            r: p_receiver,
            mt: js_andruavMessages.CONST_TYPE_AndruavMessage_ExternalGeoFence,
            ip: isPermanent,
            t: m_geofenceInfo
        }

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_SaveTasks, c_msg);
    }


    API_loadGeoFence(p_accountID, m_groupName, p_partyID, p_receiver, isPermanent) {
        if (p_partyID === null || p_partyID === undefined)
            p_partyID = '_any_';

        if (m_groupName === null || m_groupName === undefined)
            m_groupName = '_any_';

        const c_msg = {
            ai: p_accountID,
            ps: p_partyID,
            gn: m_groupName,
            // sender: this.partyID,
            r: p_receiver,
            mt: js_andruavMessages.CONST_TYPE_AndruavMessage_ExternalGeoFence,
            ip: isPermanent
        }

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_LoadTasks, c_msg);
    }

    API_disableGeoFenceTasks(p_accountID, m_groupName, p_partyID, p_receiver, isPermanent) {
        if (p_partyID === null || p_partyID === undefined)
            p_partyID = '_any_';

        if (m_groupName === null || m_groupName === undefined)
            m_groupName = '_any_';


        const c_msg = {
            ai: p_accountID,
            // party_sid: partyID,
            gn: m_groupName,
            // sender: this.partyID,
            // receiver: p_receiver,
            mt: js_andruavMessages.CONST_TYPE_AndruavMessage_ExternalGeoFence,
            ip: isPermanent,
            enabled: 1
        }

        js_andruav_ws.AndruavClientWS._API_sendSYSCMD(js_andruavMessages.CONST_TYPE_AndruavSystem_DisableTasks, c_msg);
    };



    API_setUnitName(p_andruavUnit, p_name, p_description) {
        if ((p_name === null) || (p_name === "") || (p_description === null) || (p_description === "")) return;

        const msg = {
            UN: p_name,
            DS: p_description,
            PR: true // reset partyID
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_Unit_Name, msg);
    }

    /***
    * Tell drone I will send you control -gamepad- info.
    */
    API_engageRX(p_andruavUnit) {
        const c_currentEngagedUnitRX = js_session.fn_getAndruavUnitList().getEngagedUnitRX();
        if ((c_currentEngagedUnitRX) &&
            (c_currentEngagedUnitRX.getPartyID() !== p_andruavUnit.getPartyID())) { // This webGCS is already engaged with another Drone. so Tell Drone I am no longer controlling you.
            this.API_disengageRX(c_currentEngagedUnitRX);
        }

        this.API_engageGamePad(p_andruavUnit);
    };

    /***
    * Tells drone I am no longer sending you control -gamepad- info.
    * @param {*} p_andruavUnit 
    */
    API_disengageRX(p_andruavUnit) {

        js_session.fn_getAndruavUnitList().disengageUnitRX(p_andruavUnit);
        const cmd = CCommandAPI.API_disengageRX();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        js_eventEmitter.fn_dispatch(js_event.EE_releaseGamePad, p_andruavUnit);
    };


    API_engageGamePad(p_andruavUnit) {

        js_session.fn_getAndruavUnitList().engageUnitRX(p_andruavUnit);
        const cmd = CCommandAPI.API_engageGamePad();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
        js_eventEmitter.fn_dispatch(js_event.EE_requestGamePad, p_andruavUnit);
    }


    API_WriteAllParameters(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const c_list = p_andruavUnit.m_FCBParameters.m_list_by_index_shadow;
        const c_keys = Object.keys(c_list);
        const c_len = c_keys.length;


        for (let i = 0; i < c_len; ++i) {
            const c_parameter_message = c_list[c_keys[i]];

            if ((c_parameter_message.is_valid === true)
                && (c_parameter_message.is_dirty === true)) {
                this.API_WriteParameter(p_andruavUnit, c_parameter_message);
            }
        }

    }

    /**
     * Sends parameter to write to Andruav Unit in MAVlink.
     * @param {*} p_andruavUnit 
     * @param {*} p_mavlink_param 
     */
    API_WriteParameter(p_andruavUnit, p_mavlink_param) {
        p_mavlink_param.param_value = p_mavlink_param.modified_value;
        let p_param_set = new mavlink20.messages.param_set(
            p_mavlink_param.target_system, p_mavlink_param.target_component,
            p_mavlink_param.param_id, p_mavlink_param.param_value,
            p_mavlink_param.param_type
        );
        let x = p_param_set.pack(p_param_set);
        let z = js_helpers.array_to_ArrayBuffer(x);
        js_andruav_ws.AndruavClientWS.API_sendBinCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavBinaryMessage_Mavlink, z);
        p_mavlink_param.is_dirty = false;
    };


    API_SendTrackCRegion(p_andruavUnit, p_corner1_x, p_corner1_y, p_corner2_x, p_corner2_y) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        let msg = {
            a: js_andruavMessages.CONST_TargetTracking_ACTION_TRACKING_REGION,
            b: p_corner1_x,
            c: p_corner1_y,
            d: p_corner2_x,
            e: p_corner2_y
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_TargetTracking_ACTION, msg);
    };


    API_SendTrackPoint(p_andruavUnit, p_center_x, p_center_y, p_radius) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_SendTrackPoint(p_center_x, p_center_y, p_radius);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    };


    API_StopTracking(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_StopTracking();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    };


    API_PauseTracking(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_PauseTracking();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

    };

    API_EnableTracking(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_EnableTracking();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_PrecisionLanding(p_andruavUnit, p_enable) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_PrecisionLanding(p_enable);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_PrecisionLandingSelfTest(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_PrecisionLandingSelfTest();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_PrecisionLandingCalibrate(p_andruavUnit, params) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_PrecisionLandingCalibrate(params);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }

    API_PrecisionLandingCalibrateCancel(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_PrecisionLandingCalibrateCancel();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_EnableTracking_AIDriver(p_andruavUnit, p_enable) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_EnableTracking_AIDriver(p_enable);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    // MP-0215 — the 1076 enable/select senders are removed: AI class
    // selection now travels as a 'perceive.configure'/'perceive.restore'
    // command over the supervisor 'fire' action (1086 -> Sync_EventFire
    // to the perceive namespace owner), journaled on the unit's run.


    API_SetCommunicationChannel(p_andruavUnit, comm_on_off, p2p_on_off, comm_on_off_duration, p2p_on_off_duration, comm_local_on_off, comm_local_on_off_duration) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_SetCommunicationChannel(p_andruavUnit, comm_on_off, p2p_on_off, comm_on_off_duration, p2p_on_off_duration, comm_local_on_off, comm_local_on_off_duration);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    };


    API_connectToLocalCommServer(p_andruavUnit, p_localCommServerIP, p_localCommServerPort) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_connectToLocalCommServer(p_andruavUnit, p_localCommServerIP, p_localCommServerPort);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    };

    API_requestIMU(p_andruavUnit, on_off) {

        let msg = {
            C: js_andruavMessages.CONST_RemoteCommand_IMUCTRL,
            Act: on_off
        };

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, msg);
    }




    API_startTelemetry(p_andruavUnit) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_startTelemetry(p_andruavUnit);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    };

    API_resumeTelemetry(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_resumeTelemetry(p_andruavUnit);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    };


    API_pauseTelemetry(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_pauseTelemetry(p_andruavUnit);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    };

    API_adjustTelemetryDataRate(p_andruavUnit, lvl) {
        if (p_andruavUnit === null || p_andruavUnit === undefined)
            return;

        let msg = {
            C: js_andruavMessages.CONST_RemoteCommand_TELEMETRYCTRL,
            Act: js_andruavMessages.CONST_TELEMETRY_ADJUST_RATE
        };
        if ((lvl !== null && lvl !== undefined) && (lvl !== -1)) {
            msg.LVL = lvl;
        }

        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, msg);
    };



    API_stopTelemetry(p_andruavUnit) {

        let msg = {
            C: js_andruavMessages.CONST_RemoteCommand_TELEMETRYCTRL,
            Act: js_andruavMessages.CONST_TELEMETRY_REQUEST_END
        };

        this.currentTelemetryUnit = undefined; // it might be already null and not synch-ed
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute, msg);

        p_andruavUnit.m_Telemetry._isActive = false;
        js_eventEmitter.fn_dispatch(js_event.EE_unitTelemetryOff, p_andruavUnit);
    };


    API_doModuleConfigAction(p_andruavUnit, p_module_key, p_action) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_doModuleConfigAction(p_module_key, p_action);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

    }


    API_updateConfigJSON(p_andruavUnit, p_module, p_json_config) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_updateConfigJSON(p_module, p_json_config);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

    }

    API_fetchConfigJSON(p_andruavUnit, p_module, p_callback) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        if (p_callback !== null && p_callback !== undefined) {
            js_callbackRegistry.fn_register(js_andruavMessages.CONST_TYPE_AndruavMessage_CONFIG_STATUS, p_callback);
        }
        const cmd = CCommandAPI.API_fetchConfigJSON(p_module);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);
    }


    API_requestMavlinkHeartBeat(p_andruavUnit) {
        let v_partyID = '';

        if (p_andruavUnit !== null && p_andruavUnit !== undefined) {
            v_partyID = p_andruavUnit.getPartyID();
        }

        const cmd = CCommandAPI.API_requestMavlinkMsg(mavlink20.MAVLINK_MSG_ID_HEARTBEAT);
        js_andruav_ws.AndruavClientWS.API_sendCMD(v_partyID, cmd.mt, cmd.ms);
    }


    API_requestMavlinkServoChannel(p_andruavUnit) {
        let v_partyID = '';

        if (p_andruavUnit !== null && p_andruavUnit !== undefined) {
            v_partyID = p_andruavUnit.getPartyID();
        }

        const cmd = CCommandAPI.API_requestMavlinkMsg(mavlink20.MAVLINK_MSG_ID_SERVO_OUTPUT_RAW);
        js_andruav_ws.AndruavClientWS.API_sendCMD(v_partyID, cmd.mt, cmd.ms);
    }



    //ViewLink Commands
    API_do_ViewLink_Laser_Control(p_andruavUnit, p_value) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Laser_Control(p_value);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Tracker_Control(p_andruavUnit, p_value) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Tracker_Control(p_value);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_AI_Control(p_andruavUnit, p_value) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_AI_Control(p_value);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Camera_Control(p_andruavUnit, p_optical_zoom) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Camera_Control(p_optical_zoom);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Camera_Zoom_Control(p_andruavUnit, p_optical_zoom) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Camera_Zoom_Control(p_optical_zoom);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Camera_IR_Digital_Zoom_Control(p_andruavUnit, p_optical_zoom) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Camera_IR_Digital_Zoom_Control(p_optical_zoom);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Gimbal_Control_Absolute_Position(p_andruavUnit, p_channel_num, p_value) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Gimbal_Control_Absolute_Position(p_channel_num, p_value);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Gimbal_Control_Incremental_Adjust(p_andruavUnit, p_channel_num, p_value) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Gimbal_Control_Incremental_Adjust(p_channel_num, p_value);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Get_Status_Gimbal_Attitude(p_andruavUnit) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Get_Status_Gimbal_Attitude();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Get_Status_All(p_andruavUnit) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Get_Status_All();
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_do_ViewLink_Set_IR_HOT(p_andruavUnit, p_white_hot) {

        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI_ViewLink.API_do_ViewLink_Set_IR_HOT(p_white_hot);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_engageDEPilotControl(p_andruavUnit, p_enable, p_enqueue, p_de_mode, p_de_mode_duration_ms, p_de_altitude_m, p_de_yaw_degree)
    {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;

        const cmd = CCommandAPI.API_engageDEPilotControl(p_enable, p_enqueue, p_de_mode, p_de_mode_duration_ms, p_de_altitude_m, p_de_yaw_degree);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    API_sendTrackingAim(p_andruavUnit, p_tracking_aim, p_setpoint_steps)
    {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;
        if (((p_tracking_aim === null) || (p_tracking_aim === undefined))
            && ((p_setpoint_steps === null) || (p_setpoint_steps === undefined) || (p_setpoint_steps === 0))) return;

        const cmd = CCommandAPI.API_sendTrackingAim(p_tracking_aim, p_setpoint_steps);
        js_andruav_ws.AndruavClientWS.API_sendCMD(p_andruavUnit.getPartyID(), cmd.mt, cmd.ms);

        console.log (cmd);
    }

    //END OF ViewLink Commands

    // receives event from gamepad and store it for sending.
    #fn_sendAxes(p_me) { // game pad should be attached to a unit.
        const c_currentEngagedUnitRX = js_session.fn_getAndruavUnitList().getEngagedUnitRX();
        if (!c_currentEngagedUnitRX)
            return;


        const c_controller = js_andruav_gamepad.fn_getGamePad(js_preferences.fn_getActiveGamepadIndex());
        if (c_controller === null || c_controller === undefined)
            return;

        p_me.v_axes = c_controller.p_unified_virtual_axis;

        const now = Date.now();
        const sudden = GP_SUDDEN_CHANGE;
        const minGap = GP_MIN_GAP_FAST_MS;

        let isSudden = false;
        if (p_me.lastSentAxes !== null) {
            const d0 = Math.abs(parseFloat(p_me.v_axes[0]) - parseFloat(p_me.lastSentAxes[0]));
            const d1 = Math.abs(parseFloat(p_me.v_axes[1]) - parseFloat(p_me.lastSentAxes[1]));
            const d2 = Math.abs(parseFloat(p_me.v_axes[2]) - parseFloat(p_me.lastSentAxes[2]));
            const d3 = Math.abs(parseFloat(p_me.v_axes[3]) - parseFloat(p_me.lastSentAxes[3]));
            const maxDelta = Math.max(d0, d1, d2, d3);
            isSudden = (maxDelta >= sudden);
        } else {
            isSudden = true;
        }

        if (isSudden && (now - p_me.lastSentTime) >= minGap) {
            try {
                js_common.fn_console_log({ tag: 'RC_SEND_IMMEDIATE', when: now, reason: 'sudden', axes: [p_me.v_axes[0], p_me.v_axes[1], p_me.v_axes[2], p_me.v_axes[3]] });
            } catch (e) { }
            p_me.#API_sendRXChannels(c_currentEngagedUnitRX, p_me.v_axes);
            p_me.lastSentAxes = [p_me.v_axes[0], p_me.v_axes[1], p_me.v_axes[2], p_me.v_axes[3]];
            p_me.lastSentTime = now;
            p_me.v_sendAxes = false;
        } else {
            p_me.v_sendAxes = true;
        }
    }

    // receives EE_GamePad_Disconnected - releases RC control only when the
    // pad that went away is the active one feeding the channels.
    #fn_gamePadDisconnected(p_me, p_gamepad) {
        if (p_gamepad === null || p_gamepad === undefined) return;
        if (p_gamepad.index !== js_preferences.fn_getActiveGamepadIndex()) return;
        p_me.#fn_releaseGamePadRX(p_me);
    }

    // stops the RX send path and tells the engaged unit to release control.
    // API_disengageRX sends RemoteControlSettings {b: CONST_RC_SUB_ACTION_RELEASED},
    // clears the engaged-unit state and hides the gamepad panel, so a later
    // pad reconnect cannot stream frames the vehicle now ignores.
    #fn_releaseGamePadRX(p_me) {
        const c_currentEngagedUnitRX = js_session.fn_getAndruavUnitList().getEngagedUnitRX();
        if (c_currentEngagedUnitRX !== null && c_currentEngagedUnitRX !== undefined) {
            p_me.API_disengageRX(c_currentEngagedUnitRX);
        }
        p_me.v_axes = null;
        p_me.v_sendAxes = false;
        p_me.lastSentAxes = null;
        p_me.lastSentTime = 0;
    }
}

Object.seal(CAndruavClientFacade.prototype);
export const AndruavClientFacade = CAndruavClientFacade.getInstance();

