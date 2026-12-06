import $ from 'jquery'; 
import * as js_session from '../../js/state/session.js';
import * as js_preferences from '../../js/state/preferences.js';
import { CONST_DFM_FAR, CONST_DFM_SAFE } from '../../js/config/constants.js';
import React    from 'react';
import { withTranslation } from 'react-i18next';


import * as js_helpers from '../../js/helpers/js_helpers.js'
import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import {js_eventEmitter} from '../../js/events/js_eventEmitter.js'
import {js_localStorage} from '../../js/state/js_localStorage.js'
import {js_leafletmap} from '../../js/maps/js_leafletmap.js'
import * as js_common from '../../js/helpers/js_common.js'
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages'
import { mavlink20 } from '../../js/js_mavlink_v2.js';
import { js_unitUiPrefs } from '../../js/state/unitUiPrefs.js'
import { js_unitLayerRegistry } from '../../js/services/map/unitLayerRegistry.js'
import { ClssDefinedUnitWatcher, fn_reconcileDefinedUnits, fn_showDefinedUnit } from './jsc_unitDefinedListMembership.js'



import C_GUI_READING_VALUE from '../../js/helpers/js_gui_helper.js'

import {ClssCtrlArdupilotEkf} from '../gadgets/jsc_ctrl_ardupilot_ekf.jsx'
import {ClssCtrlVibration} from '../gadgets/jsc_ctrl_vibration.jsx'
import {ClssCtrlBattery} from '../gadgets/jsc_ctrl_battery.jsx'

import {hlp_getFlightMode, fn_gotoUnit_byPartyID} from '../../js/app/js_main.js'
import {EventBridge} from '../../js/hooks/EventBridge.jsx'

class ClssAndruavUnitDroneHeader extends React.Component{

    constructor()
	{
		super ();
		    this.state = {
                is_compact_batt : false,
                is_compact_ekf : false
		};

        this.key = Math.random().toString();

    }

    fn_toggleBattery()
    {
        if (this.state.is_compact === false) this.state.is_compact = true;
        else
        this.state.is_compact = false;

        js_eventEmitter.fn_dispatch(js_event.EE_BattViewToggle, this.state.is_compact);
    }

    fn_toggleEKF()
    {
        if (this.state.is_compact_ekf === false) this.state.is_compact_ekf = true;
        else
        this.state.is_compact_ekf = false;

        js_eventEmitter.fn_dispatch(js_event.EE_EKFViewToggle, this.state.is_compact_ekf);
    }

    render()
    {

        let css_speed_enabled = '';
        let css_battery_enabled = '';
        let css_ekf_enabled = '';
        let css_alt_enabled = '';
        let css_ws_enabled = '';
        let css_wp_enabled = '';
        
        if (this.props.prop_speed !== true)
        {
            css_speed_enabled = 'd-none';
        }
        
        if (this.props.prop_battery !== true)
        {
            css_battery_enabled = 'd-none';
        }
        
        if (this.props.prob_ekf !== true)
        {
            css_ekf_enabled = 'd-none';
        }
        
        if (this.props.prob_alt !== true)
        {
            css_alt_enabled = 'd-none';
        }

        if (this.props.prob_ws !== true)
        {
            css_ws_enabled = 'd-none';
        }
        
        if (this.props.prob_wp !== true)
        {
            css_wp_enabled = 'd-none';
        }
        
        return (
            <div className = 'row  d-none d-lg-flex mt-0 me-0 ms-0 mb-2 text-nowrap bg-body border css_padding_zero css_cur_default fss-4 '>
            <div className = 'col-2  col-lg-1  css_margin_zero text-center fw-bold '>ID</div>
            <div className = {'col-2  col-lg-1   css_margin_zero text-center fw-bold '}>MODE</div>
            <div className = {'col-2  col-lg-1 d-none d-lg-block css_margin_zero css_padding_zero cursor_hand fw-bold ' + css_ekf_enabled} onClick={ (e) => this.fn_toggleEKF()}>EKF/VIB</div>
            {/* heading is not there */}
            <div className = 'col-2  col-lg-1   css_margin_zero css_padding_zero fw-bold '>HUD</div>
            <div className = {'col-4  col-lg-2   css_margin_zero css_padding_zero cursor_hand fw-bold ' + css_battery_enabled} onClick={ (e) => this.fn_toggleBattery()}>BATT</div>
            <div className = 'col-4  col-lg-2   d-none d-lg-block  css_margin_zero css_padding_zero fw-bold '>GPS</div>
            <div className = {'col-2  col-lg-1   css_margin_zero css_padding_zero fw-bold ' + css_speed_enabled}  >SPEED</div>
            {/* not important for boat or rover */}
            <div className = {'col-2  col-lg-1   css_margin_zero css_padding_zero fw-bold ' + css_alt_enabled}>ALT</div> 
            {/* not important for boat or rover */}
            <div className = {'col-2  col-lg-1   d-none d-lg-block css_margin_zero css_padding_zero fw-bold '  + css_ws_enabled}>WIND</div>
            {/* always important */}
            <div className = {'col-2  col-lg-1   css_margin_zero css_padding_zero fw-bold '  + css_wp_enabled}>WP</div>
            <div className = 'col-2  col-lg-1  css_margin_zero css_padding_zero fw-bold '></div>
            </div>
            
        );
    }
}

class ClssAndruavUnitDroneRow extends React.Component{
    constructor(props)
	{
		super (props);
        this.state={
            'm_update': 0
        };

        this.m_flag_mounted = false;

        this.key = Math.random().toString();

        js_unitUiPrefs.fn_setUnitPref(this.props.p_unit.getPartyID(), 'speed_link', false);

		this.telemetry_level=["OFF","1","2","3"];
        // Throttle telemetry-driven re-renders to at most one every
        // CONST_ROW_THROTTLE_MS. EE_unitNavUpdated can fire at 10-50Hz per
        // unit (every MAVLink HEARTBEAT/ATTITUDE/GPS packet), and each
        // re-render of this row cascades to ~20-30 child DOM elements
        // (battery, EKF, vibration, speed, altitude, GPS, HUD angles).
        // A Chrome DevTools trace showed 19 re-renders/sec here creating
        // 11,926 <div> async tasks in 7 seconds — the dominant main-thread
        // cost that makes the map hang during pan/zoom, especially when
        // ADSB loading adds its own DOM work on top. 200ms (5Hz) is fast
        // enough for a HUD readout and cuts the re-render rate by 4-10x.
        this.m_lastRenderTs = 0;
        this.m_pendingRender = false;
        this.m_throttleHandle = null;
        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription.
    }


    componentDidMount() {
        this.m_flag_mounted = true;
    }

    componentWillUnmount () {
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.
        if (this.m_throttleHandle) {
            clearTimeout(this.m_throttleHandle);
            this.m_throttleHandle = null;
        }
    }


    fn_unitUpdated(p_andruavUnit)
    {
        if (p_andruavUnit.getPartyID() !== this.props.p_unit.getPartyID()) return ;
        if (this.m_flag_mounted === false)return ;
        // Throttle: skip the re-render if the last one was less than
        // CONST_ROW_THROTTLE_MS ago, but schedule a trailing update so
        // the latest telemetry is eventually displayed (not dropped).
        const now = Date.now();
        const elapsed = now - this.m_lastRenderTs;
        if (elapsed >= 200) {
            this.m_lastRenderTs = now;
            this.m_pendingRender = false;
            if (this.m_throttleHandle) {
                clearTimeout(this.m_throttleHandle);
                this.m_throttleHandle = null;
            }
            this.setState({'m_update': this.state.m_update +1});
        } else if (!this.m_pendingRender) {
            this.m_pendingRender = true;
            const delay = 200 - elapsed;
            this.m_throttleHandle = setTimeout(() => {
                this.m_throttleHandle = null;
                this.m_pendingRender = false;
                this.m_lastRenderTs = Date.now();
                if (this.m_flag_mounted) {
                    this.setState({'m_update': this.state.m_update +1});
                }
            }, delay);
        }
    }

    fn_onPreferenceChanged()
    {
        // EE_onPreferenceChanged is dispatched with no payload (see
        // ClssAndruavUnitListArray.fn_onPreferenceChanged below for the
        // same pattern), so this cannot reuse fn_unitUpdated's
        // partyID-matching signature.
        if (this.m_flag_mounted === false)return ;
        this.setState({'m_update': this.state.m_update +1});
    }

    
    fn_getFlightMode(v_andruavUnit)
    {
        let v_flight_mode_text = "NC";
        let v_flight_mode_class= " text-warning";
        let v_flight_mode_title= 'flight board is NOT CONNECTED';
        if (v_andruavUnit.m_telemetry_protocol !== js_andruavMessages.CONST_TelemetryProtocol_CONST_No_Telemetry)
        {
            v_flight_mode_text = hlp_getFlightMode(v_andruavUnit);
            v_flight_mode_class= " txt-theme-aware";
            v_flight_mode_title= 'flight mode'
        }
        
        return {
            'css':v_flight_mode_class,
            'txt':v_flight_mode_text,
            'title': v_flight_mode_title
        }
    }


    fn_getHUD(v_andruavUnit)
    {
        //const c_yaw = (js_helpers.CONST_RADIUS_TO_DEGREE * ((v_andruavUnit.m_Nav_Info.p_Orientation.yaw + CONST_PTx2) % CONST_PTx2)).toFixed(1);
        const c_pitch = ((js_helpers.CONST_RADIUS_TO_DEGREE * v_andruavUnit.m_Nav_Info.p_Orientation.pitch) ).toFixed(1);
        const c_roll = ((js_helpers.CONST_RADIUS_TO_DEGREE * v_andruavUnit.m_Nav_Info.p_Orientation.roll) ).toFixed(1);
        const c_heading = ((js_helpers.CONST_RADIUS_TO_DEGREE * v_andruavUnit.m_Nav_Info.p_Orientation.yaw) ).toFixed(1);
        
        return {
            'p':c_pitch,
            'r':c_roll,
            'h':c_heading
        }
    }

    fn_gotoUnit_byPartyID (e,p_partyID)
    {
        js_session.fn_getAndruavFacade().API_requestID(p_partyID);
        fn_gotoUnit_byPartyID(p_partyID);
    }

    hlp_getGPS (gps_Info)
    {
        let gps = new C_GUI_READING_VALUE();
        
        gps.css = "bg-danger txt-theme-aware text-center";
        if (gps_Info.m_isValid === true)
        {
            switch (gps_Info.GPS3DFix)
            {
                case 0:
                    gps.value  =" No GPS";
                    gps.css = ' bg-danger ';
                break;

                case 1:
                    gps.css = ' bg-danger txt-theme-aware text-center ';
                break;

                case 2:
                    gps.css = ' bg-warning ';
                break;

                case 3:
                    gps.css = ' bg-primary ';
                    gps.value  =' 3D Fix ';
                
                break;
                case 4:
                    gps.css = ' bg-primary ';
                    gps.value  =' DGPS ';
                break;
                case 5:
                    gps.css = ' bg-primary ';
                    gps.value  =' RTK-Fl ';
                break;
                case 6:
                    gps.css = ' bg-primary ';
                    gps.value  =' RTK-Fx ';
                break;
                case 7:
                    gps.css = ' bg-primary ';
                    gps.value  =' static ';
                break;
                case 8:
                    gps.css = ' bg-primary ';
                    gps.value  =' ppp ';
                break;
            }
            
            
            gps.value = gps.value + "[" + gps_Info.m_satCount + " sats]";

           
        }
        else
        {
            gps.value  =" No GPS";
            gps.css = ' bg-danger ';
        }

       
        return gps;
    }


    


    getAlt(p_andruavUnit)
    {
        let res= {
            'lidar': new C_GUI_READING_VALUE(),
            'abs': new C_GUI_READING_VALUE(),
            'rel': new C_GUI_READING_VALUE(),
            'terC': new C_GUI_READING_VALUE(),
            'terH': new C_GUI_READING_VALUE(),
        };
        
        if (p_andruavUnit.m_Nav_Info.p_Location.alt_abs==null)
        {
            res.abs.value = 'NA';
            res.abs.css = ' text-muted ';
            res.abs.unit = ' ';
        }
        else
        {
            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.abs.value = p_andruavUnit.m_Nav_Info.p_Location.alt_abs;
                res.abs.unit = ' m';
            }
            else
            {
                res.abs.value = p_andruavUnit.m_Nav_Info.p_Location.alt_abs * js_helpers.CONST_METER_TO_FEET;
                res.abs.unit = ' ft';
            }

            if (res.abs.value<10) 
            {
                res.abs.value = res.abs.value.toFixed(2);
            }
            else
            {
                res.abs.value = res.abs.value.toFixed(0);
            }
            res.abs.css = ' txt-theme-aware ';
        }

        if (p_andruavUnit.m_Nav_Info.p_Location.alt_relative==null)
        {
            res.rel.value = 'NA';
            res.rel.css = ' text-muted ';
            res.rel.unit = '';
        }
        else
        {
            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.rel.value = p_andruavUnit.m_Nav_Info.p_Location.alt_relative;
                res.rel.unit = ' m';
            }
            else
            {
                res.rel.value = p_andruavUnit.m_Nav_Info.p_Location.alt_relative * js_helpers.CONST_METER_TO_FEET;
                res.rel.unit = ' ft';
            }
            res.rel.value = p_andruavUnit.m_Nav_Info.p_Location.alt_relative;
            if (res.rel.value<10) 
            {
                res.rel.value = res.rel.value.toFixed(2);
            }
            else
            {
                res.rel.value = res.rel.value.toFixed(0);
            }
            res.rel.css = ' txt-theme-aware ';
        }


        if (p_andruavUnit.m_Terrain_Info.last_terrain_entry == null)
        {
            res.terC.value = 'NA';
            res.terC.css = ' text-muted ';
            res.terC.unit = '';
        }
        else
        {
            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.terC.value = p_andruavUnit.m_Terrain_Info.last_terrain_entry.m_current_height;
                res.terC.unit = ' m';
            }
            else
            {
                res.terC.value = p_andruavUnit.m_Terrain_Info.last_terrain_entry.m_current_height * js_helpers.CONST_METER_TO_FEET;
                res.terC.unit = ' ft';
            }

            if (res.terC.value<10) 
            {
                res.terC.value = res.terC.value.toFixed(2);
            }
            else
            {
                res.terC.value = res.terC.value.toFixed(0);
            }
            res.terC.css = ' txt-theme-aware ';
        }

        if (p_andruavUnit.m_Terrain_Info.last_terrain_entry == null)
        {
            res.terH.value = 'NA';
            res.terH.css = ' text-muted ';
            res.terH.unit = '';
        }
        else
        {
            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.terH.value = p_andruavUnit.m_Terrain_Info.last_terrain_entry.m_terrain_height;
                res.terH.unit = ' m';
            }
            else
            {
                res.terH.value = p_andruavUnit.m_Terrain_Info.last_terrain_entry.m_terrain_height * js_helpers.CONST_METER_TO_FEET;
                res.terH.unit = ' ft';
            }

            if (res.terH.value<10) 
            {
                res.terH.value = res.terH.value.toFixed(2);
            }
            else
            {
                res.terH.value = res.terH.value.toFixed(0);
            }
            res.terH.css = ' txt-theme-aware ';
        }
        
        let lidar = p_andruavUnit.m_lidar_info.get(mavlink20.MAV_SENSOR_ROTATION_PITCH_270);
        if (lidar.m_isValid !== true)
        {
            res.lidar.value = 'NA';
            res.lidar.css = ' text-muted ';
            res.lidar.unit = ' ';
        }
        else
        {
            if ((lidar.m_min_distance >= lidar.m_current_distance) || (lidar.m_max_distance <= lidar.m_current_distance))
            {
                res.lidar.value = 'OOR';
                res.lidar.css = ' text-danger fw-strong ';
                res.lidar.unit = ' ';
            }
            else
            {
            
                if (js_preferences.fn_getUseMetricSystem() === true)
                {
                    res.lidar.value = lidar.m_current_distance;
                    res.lidar.unit = ' m';
                }
                else
                {
                    res.lidar.value = lidar.m_current_distance * js_helpers.CONST_METER_TO_FEET;
                    res.lidar.unit = ' ft';
                }

                if (res.lidar.value<10) 
                {
                    res.lidar.value = res.lidar.value.toFixed(2);
                }
                else
                {
                    res.lidar.value = res.lidar.value.toFixed(0);
                }
                res.lidar.css = ' txt-theme-aware ';
            }
        }

        return res;
    }

    getSpeed(p_andruavUnit)
    {
        let res= {
            'GS': new C_GUI_READING_VALUE(),
            'AS': new C_GUI_READING_VALUE()
        };

        res.AS.value = 'na';
        res.GS.value = 'na';
        const ground_speed = p_andruavUnit.m_Nav_Info.p_Location.ground_speed;
        if ( ground_speed !== null && ground_speed !== undefined)
        {
            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.GS.value = ground_speed.toFixed(0);
                res.GS.unit = ' m/s';
            }
            else
            {
                res.GS.value = (ground_speed * js_helpers.CONST_METER_TO_FEET).toFixed(0);
                res.GS.unit = ' ft/s';
            }
        }
        const air_speed = p_andruavUnit.m_Nav_Info.p_Location.air_speed;
        if (air_speed !== null && air_speed !== undefined)
        {
            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.AS.value = air_speed.toFixed(0);
                res.AS.unit = ' m/s';
            }
            else
            {
                res.AS.value = (air_speed * js_helpers.CONST_METER_TO_FEET).toFixed(0);
                res.AS.unit = ' ft/s';
            }
        }

        return res;
    }


    getWind (p_andruavUnit)
    {
        let res= {
            'WS': new C_GUI_READING_VALUE(),
            'WZ': new C_GUI_READING_VALUE(),
            'WD': new C_GUI_READING_VALUE()
        };


        if (p_andruavUnit.m_WindSpeed !== null && p_andruavUnit.m_WindSpeed !== undefined)
        {
            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.WS.value = p_andruavUnit.m_WindSpeed.toFixed(0);
                res.WS.unit = ' m/s';
            }
            else
            {
                res.WS.value = (p_andruavUnit.m_WindSpeed * js_helpers.CONST_METER_TO_FEET).toFixed(0);
                res.WS.unit = ' ft/s';
            }
            res.WS.css = '';
        }
        else
        {
            res.WS.value = 'na';
            res.WS.unit = '';
            res.WS.css = ' text-muted ';
        }

        if (p_andruavUnit.m_WindSpeed_z !== null && p_andruavUnit.m_WindSpeed_z !== undefined)
        {
            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.WZ.value = p_andruavUnit.m_WindSpeed_z.toFixed(0);
                res.WZ.unit = ' m/s';
            }
            else
            {
                res.WZ.value = (p_andruavUnit.m_WindSpeed_z * js_helpers.CONST_METER_TO_FEET).toFixed(0);
                res.WZ.unit = ' ft/s';
            }
            res.WZ.css = '';
        }
        else
        {
            res.WZ.value = 'na';
            res.WZ.unit = '';
            res.WZ.css = ' text-muted ';
        }

        // wind direction
        res.WD.value = p_andruavUnit.m_WindDirection;
        if (res.WD.value!== null && res.WD.value !== undefined) res.WD.value = res.WD.value.toFixed(0);
        res.WD.css = res.WS.css;
        res.WD.unit = ' º';
        
        return res;
    }

    getWP(p_andruavUnit)
    {
        let res= {
            css: ' text-muted ',
            cur: '',
            count: '',
            wp_dist: new C_GUI_READING_VALUE(),
        };

        const target = p_andruavUnit.m_Nav_Info._Target;
        if (target.wp_num>0)
        {
            res.css = ' txt-theme-aware ';
            res.cur = target.wp_num;
            res.count = target.wp_count
            res.wp_dist.css = ' txt-theme-aware ';

            switch (target.mission_state)
            {
                case mavlink20.MISSION_STATE_UNKNOWN:
                case mavlink20.MISSION_STATE_NO_MISSION:
                {
                    res.wp_dist.css = ' bg-muted txt-theme-aware ';
                }
                break;

                default:
                {
                    if (target.wp_dist > CONST_DFM_FAR)
                    {
                        res.wp_dist.css = ' bg-danger txt-theme-aware ';
                    }
                    else if (target.wp_dist > CONST_DFM_SAFE)
                    {
                        res.wp_dist.css = ' bg-info  txt-theme-aware ';
                    }
                    else
                    {
                        res.wp_dist.css = ' bg-success txt-theme-aware ';
                    }
                }
                break;
            }
            
            


            if (js_preferences.fn_getUseMetricSystem() === true)
            {
                res.wp_dist.value = target.wp_dist.toFixed(0);
                res.wp_dist.unit = ' m';
                
            }
            else
            {
                res.wp_dist.value = (target.wp_dist * js_helpers.CONST_METER_TO_FEET).toFixed(0);
                res.wp_dist.unit = ' ft';
            }

            

            
        }
        else
        {
            res.wp_dist.css = ' text-muted bg-none ';
        }

        return res;
    }

    render()
    {
        const v_andruavUnit = this.props.p_unit;
               
        
        let v_id_class = '';
        let v_id_text = v_andruavUnit.m_unitName;
        let v_id_icon = '';
        let v_armed = {};
        v_armed.text = 'Disarmed';
        v_armed.css = 'txt-theme-aware';
        let v_mav_id_text = v_andruavUnit.m_FCBParameters.m_systemID;
        const v_flight_mode = this.fn_getFlightMode(v_andruavUnit);
        const v_HUD = this.fn_getHUD(v_andruavUnit);
        const v_gps1 = this.hlp_getGPS(v_andruavUnit.m_GPS_Info1);
        const v_gps2 = this.hlp_getGPS(v_andruavUnit.m_GPS_Info2);
        const v_alt = this.getAlt(v_andruavUnit);
        const v_speed = this.getSpeed(v_andruavUnit);
        const v_wind = this.getWind(v_andruavUnit);
        const v_wp = this.getWP(v_andruavUnit);

        if ((v_andruavUnit.m_IsDisconnectedFromGCS !== true) || (v_andruavUnit.m_IsShutdown === true))
        {
            v_id_class = ' text-muted ';
        }
        else
        {
            if (v_andruavUnit.m_isArmed === true) 
            {
                v_id_class = " bg-danger txt-theme-aware ";
            }
            else
            {
                v_id_class = " bg-success txt-theme-aware ";
            }
            if ((v_andruavUnit.m_useFCBIMU === false) 
                ||((v_andruavUnit.m_telemetry_protocol !== js_andruavMessages.CONST_TelemetryProtocol_DroneKit_Telemetry)
                && (v_andruavUnit.m_telemetry_protocol !== js_andruavMessages.CONST_TelemetryProtocol_CONST_Mavlink_Telemetry)))
            {
                v_id_icon = " bi bi-exclamation-diamond";
                v_id_text = ' ' + v_id_text;
                v_id_class = " bg-warning text-black ";
                
            }
            else
            {

            }
        }

        // Update armed status regardless of connection state
        if (v_andruavUnit.m_isArmed === true) 
        {
            v_armed.text ='ARMED';
            v_armed.css = 'bg-danger txt-theme-aware fw-bold';
        }
        
        let ctrl_ekf = [];
        switch (v_andruavUnit.m_autoPilot)
        {
            case mavlink20.MAV_AUTOPILOT_PX4:
                ctrl_ekf.push(<div>EKF-PX4</div>);
            break;
            default:
                ctrl_ekf.push(<ClssCtrlArdupilotEkf key={v_andruavUnit.getPartyID() + "_ctrl_ekf"} id={v_andruavUnit.getPartyID() + "_ctrl_ekf"} p_unit={v_andruavUnit}/>);
            break;
        }

        
        let css_speed_enabled = '';
        let css_battery_enabled = '';
        let css_ekf_enabled = '';
        let css_alt_enabled = '';
        let css_ws_enabled = '';
        let css_wp_enabled = '';

        if (this.props.prop_speed !== true)
        {
            css_speed_enabled = 'd-none';
        }
        
        if (this.props.prop_battery !== true)
        {
            css_battery_enabled = 'd-none';
        }
        
        if (this.props.prob_ekf !== true)
        {
            css_ekf_enabled = 'd-none';
        }
        
        if (this.props.prob_alt !== true)
        {
            css_alt_enabled = 'd-none';
        }
        
        if (this.props.prob_ws !== true)
        {
            css_ws_enabled = 'd-none';
        }
        
        if (this.props.prob_wp !== true)
        {
            css_wp_enabled = 'd-none';
        }
        
        return (
            <div key={this.key+'1'} className = 'row  mt-0 me-0 ms-0 mb-2 text-nowrap border-bottom bg-gradient'>
                <EventBridge eventName={js_event.EE_unitUpdated} onEvent={(p_andruavUnit) => this.fn_unitUpdated(p_andruavUnit)} />
                <EventBridge eventName={js_event.EE_unitNavUpdated} onEvent={(p_andruavUnit) => this.fn_unitUpdated(p_andruavUnit)} />
                <EventBridge eventName={js_event.EE_onPreferenceChanged} onEvent={() => this.fn_onPreferenceChanged()} />
                <div key={this.key+'2'} className = {'col-2  col-lg-1   css_margin_zero text-center cursor_hand  si-09x  ' + v_id_class} onClick={ (e) => this.fn_gotoUnit_byPartyID(e,v_andruavUnit.getPartyID())}>
                    <div key={this.key+'23'} className = 'row  css_margin_zero '>
                        <div key={this.key+'24'} className = {'col-12  css_margin_zero css_padding_zero '+ v_id_icon}>{v_id_text}</div>
                    </div>
                    <div key={this.key+'25'} className = 'row  css_margin_zero css_padding_zero'>
                            <div key={this.key+'26'} className = 'col-12  css_margin_zero '>{'mavid: ' + v_mav_id_text}</div>
                    </div>
                </div>
                <div key={this.key+'3'} className = {'col-2  col-lg-1   css_margin_zero text-center css_padding_zero  si-07x  css_dotted_border  '}>
                    <div key={this.key+'31'} className = 'row  css_margin_zero css_padding_zero '>
                        <div key={this.key+'32'} className = {'col-12  css_margin_zero css_padding_zero '+ v_flight_mode.css} title ={v_flight_mode.title}>{v_flight_mode.txt}</div>
                    </div>
                    <div key={this.key+'33'} className = 'row  css_margin_zero css_padding_zero'>
                        <div key={this.key+'34'} className = {'col-12  css_margin_zero css_padding_zero '+ v_armed.css}>{v_armed.text}</div>
                    </div>
                </div>
                <div key={this.key+'4'} className = {'col-2  col-lg-1   d-none d-lg-grid css_margin_zero css_padding_zero   si-07x  css_dotted_border  '   + css_ekf_enabled}>
                        <div key={this.key+'41'} className = 'row  css_margin_zero  '>
                            {ctrl_ekf}
                        </div>
                        <div key={this.key+'42'} className = 'row  css_margin_zero  '>
                            <ClssCtrlVibration key={v_andruavUnit.getPartyID() + "_ctrl_vib"} id={v_andruavUnit.getPartyID() + "_ctrl_vib"} p_unit={v_andruavUnit}/>
                        </div>
                    
                </div>
                <div key={this.key+'5'} className = 'col-2  col-lg-1   css_margin_zero css_padding_zero  si-07x css_dotted_border  '>
                        <ul className="css_hud_bullets">
                            <li><span className="text-warning">R:</span><span className="txt-theme-aware">{v_HUD.r}</span><span className="text-warning">º</span></li>
                            <li><span className="text-warning">P:</span><span className="txt-theme-aware">{v_HUD.p}</span><span className="text-warning">º</span></li>
                            <li><span className="text-warning">H:</span><span className="txt-theme-aware">{v_HUD.h}</span><span className="text-warning">º</span></li>
                        </ul>
                </div>
                <div key={this.key+'6'} className = {'col-4  col-lg-2   d-grid css_margin_zero  si-07x  css_dotted_border  ' + css_battery_enabled}>
                        <ClssCtrlBattery key={v_andruavUnit.getPartyID() + "_ctrl_bat1"} id={v_andruavUnit.getPartyID() + "_ctrl_bat1"} m_title='Batt1' m_battery={v_andruavUnit.m_Power._FCB.p_Battery} p_unit={v_andruavUnit} m_batteryFieldPath="m_Power._FCB.p_Battery"/>
                        <ClssCtrlBattery key={v_andruavUnit.getPartyID() + "_ctrl_bat2"} id={v_andruavUnit.getPartyID() + "_ctrl_bat2"} m_title='Batt2' m_battery={v_andruavUnit.m_Power._FCB.p_Battery2} p_unit={v_andruavUnit} m_batteryFieldPath="m_Power._FCB.p_Battery2"/>
                </div>
                <div key={this.key+'7'} className = 'col-4  col-lg-2   d-none d-lg-grid css_margin_zero css_padding_zero css_dotted_border  '>
                    <div className = 'row  css_margin_zero css_padding_zero'>
                        <div className = {'col-12  css_margin_zero txt-theme-aware'+ v_gps1.css}><span className='fss-4'>{v_gps1.value}</span></div>
                    </div>
                    <div className = 'row  css_margin_zero css_padding_zero'>
                    <div className = {'col-12  css_margin_zero txt-theme-aware '+ v_gps2.css}><span className='fss-4'>{v_gps2.value}</span></div>
                    </div>
                </div>
                <div key={this.key+'8'} className = {'col-2  col-lg-1   d-grid css_margin_zero  si-07x css_dotted_border  ' + css_speed_enabled}>
                    <div className = {'row  css_margin_zero' + v_speed.GS.css}>
                        <div className = {'col-12  col-xxl-4  css_margin_zero text-warning' + v_speed.AS.css}>AS:</div>
                        <div className = {'col-12  col-xxl-8  css_margin_zero txt-theme-aware' + v_speed.AS.css}>{v_speed.AS.value}<span className='text-warning '>{v_speed.AS.unit}</span></div>
                    </div>
                    <div className = {'row  css_margin_zero' + v_speed.GS.css}>
                        <div className = 'col-12  col-xxl-4  css_margin_zero text-warning '>GS:</div>
                        <div className = 'col-12  col-xxl-8  css_margin_zero txt-theme-aware '>{v_speed.GS.value}<span className='text-warning '>{v_speed.GS.unit}</span></div>
                    </div>
                </div>
                
                <div key={this.key+'9'} className = {'col-2  col-lg-1   d-grid css_margin_zero si-07x css_dotted_border padding_zero  '  + css_alt_enabled}>
                    <div className = {'row  css_margin_zero ' + v_alt.rel.css}>
                        <div className = {'col-12  col-xxl-6 css_margin_zero al_c '+ v_alt.abs.css}><span className='text-warning'>A:</span>{v_alt.abs.value}<span className='text-warning si-07x'>{v_alt.abs.unit}</span></div>
                        <div className = {'col-12  col-xxl-6 css_margin_zero al_c '+ v_alt.rel.css}><span className='text-warning'>R:</span>{v_alt.rel.value}<span className='text-warning si-07x'>{v_alt.rel.unit}</span></div>
                    </div>
                    <div className = 'row  css_margin_zero '>
                        <div className = {'col-12  col-xxl-6 css_margin_zero al_c '+ v_alt.terC.css}><span className='text-warning'>TC:</span>{v_alt.terC.value}<span className='text-warning si-07x'>{v_alt.terC.unit}</span></div>
                        <div className = {'col-12  col-xxl-6 css_margin_zero al_c '+ v_alt.lidar.css}><span className='text-warning'>L:</span>{v_alt.lidar.value}<span className='text-warning si-07x'>{v_alt.lidar.unit}</span></div>
                    </div>
                </div>
            
                <div key={this.key+'10'} className = {'col-2  col-lg-1   d-none d-lg-grid  css_margin_zero  padding_zero si-07x  css_dotted_border  ' + v_wind.WS.css   + css_ws_enabled}>
                    <div className = 'row  css_margin_zero'>
                        <div className = 'col-12  col-xxl-4 css_margin_zero text-warning al_l'>WS/Z:</div>
                        <div className = 'col-12  col-xxl-8 css_margin_zero txt-theme-aware al_r' > {v_wind.WS.value} / {v_wind.WZ.value}<span className='text-warning'>{v_wind.WS.unit}</span></div>
                    </div>
                    <div className = {'row  css_margin_zero  ' + v_wind.WD.css}>
                        <div  className = 'col-12  col-xxl-4  css_margin_zero text-warning al_l'>WD:</div>
                        <div  className = 'col-12  col-xxl-8  css_margin_zero txt-theme-aware al_r'> {v_wind.WD.value}<span className="text-warning">{v_wind.WD.unit}</span></div>
                    </div>
                </div>
                <div key={this.key+'11'} className = {'col-2  col-lg-1   d-grid css_margin_zero skinny   si-07x css_dotted_border '  + css_wp_enabled}>
                    <div className = {'row  css_margin_zero padding_zero' + v_wp.wp_dist.css}>
                        <div className = 'col-12  col-xxl-6  css_margin_zero txt-theme-aware padding_zero '  >{v_wp.wp_dist.value}<span className='text-warning'>{v_wp.wp_dist.unit}</span></div>
                        <div className = {'col-12  col-xxl-6  css_margin_zero txt-theme-aware padding_zero ' + v_wp.css}>{v_wp.cur}<span className='text-warning'>{'>>'}</span>{v_wp.count}</div>
                    </div>
                </div>
            </div>
            
        );
    }
}

class ClssAndruavUnitListArray extends React.Component {
  
    constructor()
	{
		super ();
		this.state = {
			andruavUnitPartyIDs : [],
		    m_update: 0,
            // m_opaque mirrors the legacy `attr('opacity')` flag on the
            // parent #andruav_unit_list_array_float container: true when the
            // list is pinned opaque, false when it fades to 0.8 on mouseout.
            // Only the #obaq icon (rendered below) is owned by this component;
            // the parent container is rendered by pages/home.js (and mobile.js),
            // so its opacity/mouseout handling stays jQuery-driven (see
            // FINDINGS.md — entangled with js_main.js enableDragging()).
            m_opaque: false
		};


        this.key = Math.random().toString();

        this.m_flag_mounted = false;
        this.m_definedWatcher = new ClssDefinedUnitWatcher((p_partyID) => fn_showDefinedUnit(this, p_partyID));

        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription.
        // EE_unitUpdated removed: it re-rendered the ENTIRE list on every
        // unit update from ANY unit (no party ID filter). With N units, one
        // telemetry tick re-rendered all N rows + their children. The rows
        // already subscribe to EE_unitNavUpdated/EE_unitUpdated themselves
        // and re-render independently, so the parent only needs to re-render
        // when the unit list changes (add/remove), handled by EE_unitAdded
        // + EE_onSocketStatus above.
	}



    componentDidMount() 
    {
        this.m_flag_mounted = true;
        this.m_definedWatcher.fn_sync();
        fn_reconcileDefinedUnits(this);
    }

    componentDidUpdate()
    {
        this.m_definedWatcher.fn_sync();
    }

    componentWillUnmount () {
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.
        this.m_flag_mounted = false;
        this.m_definedWatcher.fn_dispose();
    }

    



    fn_unitAdded (p_andruavUnit)
    {
        if (this.m_flag_mounted === false)return ;

        js_common.fn_console_log ("REACT:fn_unitAdded" );
         // http://stackoverflow.com/questions/26253351/correct-modification-of-state-arrays-in-reactjs
         this.setState((prevState) => ({
            andruavUnitPartyIDs: prevState.andruavUnitPartyIDs.includes(p_andruavUnit.getPartyID()) === true
                ? prevState.andruavUnitPartyIDs
                : prevState.andruavUnitPartyIDs.concat([p_andruavUnit.getPartyID()]),
            m_update: prevState.m_update + 1
        }));
    }

    /**
     * A unit was deleted from the webclient (EE_unitRemoved): drop its
     * partyID so its row unmounts immediately.
     */
    fn_unitRemoved (p_andruavUnit)
    {
        if (this.m_flag_mounted === false)return ;

        const c_partyID = p_andruavUnit?.getPartyID?.();
        if (!c_partyID) return ;

        this.m_definedWatcher.fn_clear(c_partyID);
        this.setState({
            andruavUnitPartyIDs: this.state.andruavUnitPartyIDs.filter(id => id !== c_partyID)
        });
    }

    fn_onPreferenceChanged()
    {
        if (this.m_flag_mounted === false)return ;

        this.setState({'m_update': this.state.m_update +1});
    }

    fn_updateMapStatus(p_andruavUnit)
    {
        if (p_andruavUnit.hasOwnProperty("p_marker") === false) return;
        if (
                ((js_preferences.fn_getEnGCS() === true ) && (p_andruavUnit.m_IsGCS === true))
             || ((js_preferences.fn_getEnDrone() === true ) && (p_andruavUnit.m_IsGCS ===false))
            )
        {
            // const layers = js_unitLayerRegistry.fn_get(p_andruavUnit.getPartyID());
            // if (layers !== null && layers !== undefined)
            // {
            //     //layers.m_marker.setMap(layers.m_mapObj);
            //     js_leafletmap.setMap(layers.m_marker, layers.m_mapObj);
            // }
        }
        else
        {
            js_leafletmap.fn_hideItem(js_unitLayerRegistry.fn_get(p_andruavUnit.getPartyID())?.m_marker);
        }

        return ;
    }

    fn_onSocketStatus (params) {

        if (this.m_flag_mounted === false)return ;

        if (params.status === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED)
        {
                // #andruavUnits is rendered by pages/home.js (row_2) and
                // pages/mobile.js; this component only reaches up to reveal it
                // on socket registration. Direct DOM keeps the exact
                // show-on-register behaviour without jQuery.
                const v_andruavUnits = document.getElementById('andruavUnits');
                if (v_andruavUnits) v_andruavUnits.style.display = 'block';
        }
        else
        {
                if (this._isMounted !== true) return ;

                this.setState({andruavUnitPartyIDs:[]});
        }
    }
    fn_OnClick()
    {
            // The #obaq icon is rendered by this component (see render()), so
            // its bi-x-diamond / bi-x-diamond-fill toggle is driven by React
            // state (m_opaque). The parent #andruav_unit_list_array_float
            // container is NOT owned by this component — its opacity and
            // mouseout handler are managed with jQuery because they are
            // entangled with js_main.js enableDragging() (jQuery UI
            // .draggable() + .on('mouseout')), which is out of scope for
            // TASK-15. Only the .attr/.css calls were converted to direct DOM;
            // the .off/.on('mouseout') calls remain jQuery so they correctly
            // remove/re-add js_main's jQuery-registered mouseout handler.
            const v_float = document.getElementById('andruav_unit_list_array_float');
            if (v_float === null || v_float === undefined) return;

            if (v_float.getAttribute('opacity') == null) {
                v_float.setAttribute('opacity', '1.0');
                v_float.style.opacity = '1.0';
                $(v_float).off('mouseout');
                this.setState({ m_opaque: true });
            }
            else {
                v_float.removeAttribute('opacity');
                $(v_float).on("mouseout", function () {
                    v_float.style.opacity = '0.8';
                });
                this.setState({ m_opaque: false });
            }

    }

    render() {
        const { t } = this.props; // Access t function
        
        let unit = [];
        
        let units_details = [];
        
        if (this.state.andruavUnitPartyIDs.length === 0) 
        {

            unit.push (<div key={'ClssAndruavUnitListArray_unit_length_empty' + this.key} className='bg-success text-uppercase'>{t('msg.no_online_units')}</div>);
        }
        else 
            {
                const me = this;
                units_details.push(<ClssAndruavUnitDroneHeader prop_key={me.key} key={'drone_hdr'+ this.key} 
                                    prop_speed={me.props.prop_speed}  prop_battery={me.props.prop_battery}  prob_wp={me.props.prob_wp} prob_ekf={me.props.prob_ekf} prob_alt={me.props.prob_alt} prob_ws={me.props.prob_ws}  />);
            
                let sortedPartyIDs;
                if (js_localStorage.fn_getUnitSortEnabled() === true)
                {
                    // Sort the array alphabetically
                    sortedPartyIDs = js_session.fn_getAndruavUnitList().fn_getUnitsSortedBy_APID();
                }
                else
                {
                    sortedPartyIDs = js_session.fn_getAndruavUnitList().fn_getUnitsSorted();
                }
                sortedPartyIDs.map(function (object)
                {
                    const partyID = object.getPartyID();
                    const v_andruavUnit = object;
                
                    if ((v_andruavUnit==null) || (v_andruavUnit.m_defined !== true))return ;

                    if (v_andruavUnit.m_IsGCS === true)
                    {
                        //units_gcs.push (<ClssAndruavUnitGCS key={partyID} js_preferences.fn_getEnGCS()= {js_localStorage.fn_getGCSDisplayEnabled()} p_unit = {v_andruavUnit}/>);
                    }
                    else 
                    if (v_andruavUnit.m_IsGCS===false)
                    {
                        units_details.push(<ClssAndruavUnitDroneRow prop_key={me.key+partyID} key={partyID + 'row' + me.key} p_unit={v_andruavUnit}
                                            prop_speed={me.props.prop_speed}  prop_battery={me.props.prop_battery}  prob_wp={me.props.prob_wp} prob_ekf={me.props.prob_ekf} prob_alt={me.props.prob_alt} prob_ws={me.props.prob_ws}  />);
                    }

                    me.fn_updateMapStatus(v_andruavUnit);

                });
            }
        
            //unit.push (<ul className="row"> {units_header} </ul>    );
            //unit.push (<div id="myTabContent" className="tab-content padding_zero"> {units_details} </div>);
            //unit.push (units_gcs);
        
            unit.push (<div key={'ClssAndruavUnitListArray1' + this.key} className="card-header text-center">
                            <div className="row">
                                <div className="col-11">
                                    <h3 className="text-success text-start">Units</h3>
                                </div>
                                <div key={'ClssAndruavUnitListArray2' + this.key} className="col-1 float-right">
                                    <span key={'ClssAndruavUnitListArray3' + this.key} id ='obaq' className={"cursor_hand bi " + (this.state.m_opaque ? 'bi-x-diamond-fill' : 'bi-x-diamond')} onClick={ (e) => this.fn_OnClick()}></span>
                                </div>
							</div>
                            {units_details} 
						</div>);

        return (
            <div key={'ClssAndruavUnitListArray_main' + this.key} className='margin_zero padding_zero row'>
                <EventBridge eventName={js_event.EE_onPreferenceChanged} onEvent={() => this.fn_onPreferenceChanged()} />
                <EventBridge eventName={js_event.EE_onSocketStatus} onEvent={(params) => this.fn_onSocketStatus(params)} />
                <EventBridge eventName={js_event.EE_unitAdded} onEvent={(p_andruavUnit) => this.fn_unitAdded(p_andruavUnit)} />
                <EventBridge eventName={js_event.EE_unitRemoved} onEvent={(p_andruavUnit) => this.fn_unitRemoved(p_andruavUnit)} />
                {unit}
            </div>
        );
    }
};


export default withTranslation()(ClssAndruavUnitListArray);