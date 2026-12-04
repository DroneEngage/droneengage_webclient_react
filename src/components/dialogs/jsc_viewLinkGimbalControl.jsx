import 'jquery-ui-dist/jquery-ui.min.js';
import * as js_session from '../../js/state/session.js';
import { CONST_IR_DIGITAL_ZOOM_MAX, CONST_IR_DIGITAL_ZOOM_MIN, CONST_OPTICAL_ZOOM_MAX, CONST_OPTICAL_ZOOM_MIN } from '../../js/config/constants.js';

import React from 'react';
import Draggable from "react-draggable";
import { withTranslation } from 'react-i18next';

import { EVENTS as js_event } from '../../js/events/js_eventList.js'
import {EventBridge} from '../../js/hooks/EventBridge.jsx'
import * as js_andruavUnit from '../../js/model/js_andruavUnit.js'
import * as js_common from '../../js/helpers/js_common.js'
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages'

import ClssDialogBase from './jsc_dialog_base.jsx';
import { fn_closeDialog as fn_closeDialogService } from '../../js/app/dialogService.js';
import { Class_2D_Joystick } from '../micro_gadgets/jsc_mctrl_2d_joystick';
import {
    VIEWLINK_CAMERA_ACTIVATE_EO,
    VIEWLINK_CAMERA_ACTIVATE_IR,
    VIEWLINK_CAMERA_ACTIVATE_PIP,
    VIEWLINK_CAMERA_ACTIVATE_PIP_IR,
    VIEWLINK_TRACKER_OFF,
    VIEWLINK_TRACKER_ON,
    VIEWLINK_AI_OFF,
    VIEWLINK_AI_ON,
    VIEWLINK_LASER_OFF,
    VIEWLINK_LASER_ON,
    VIEWLINK_CAMERA_SET_IR_DIGITAL_ZOOM_LEVEL
} from '../../js/protocol/messages/js_andruavMessages.js';

export class ClssViewLinkGimbalDialog extends ClssDialogBase {

    constructor(props) {
        super(props);
        this.state = {
            ...this.state,
            'm_update': 0,
            'laser_on': VIEWLINK_LASER_OFF,
            'tracker_on': VIEWLINK_TRACKER_OFF,
            'ai_on': VIEWLINK_AI_OFF,
            'current_vertical': 0,
            'current_horizontal': 0,
            'last_sent_vertical': 0,
            'last_sent_horizontal': 0,
            'target_drone': null,
            'current_view_mode': 'EO', // EO, IR, PIP, PIP_IR
            'ir_hot': 'WHITE',
            'zoomLevel': 1.0,
            'irDigitalZoomLevel': 1.0,
            'gimbal_yaw': 0,
            'gimbal_pitch': 0,
            'gimbal_roll': 0,
            'lrf_distance_m': 0,
            'lrf_age_seconds': 0,
            'tracking_status': 0,
            'tracking_status_text': '',
            'tracking_target_type': 0,
            'tracking_target_type_text': '',
            'joystick_mode': 'location', // 'location' or 'motion'
        };

        this.m_flag_mounted = false;

        this.key = Math.random().toString();

        this.modal_ctrl_gimbal_dlg = React.createRef();
        this.joystick_ref = React.createRef();

        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription.


    }


    componentWillUnmount() {
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.
    }

    componentDidMount() {
        this.modalRef = this.modal_ctrl_gimbal_dlg;
        super.componentDidMount();
        this.m_flag_mounted = true;
        if (this.props.dialogProps) this.fn_displayDialog(this, this.props.dialogProps);
    }

    fn_displayDialog(p_me, p_session) {
        if (p_me.m_flag_mounted === false) return;

        p_me.state.p_session = p_session;

        p_me.setState({ 'm_update': p_me.state.m_update + 1 });

        p_me.modal_ctrl_gimbal_dlg.current.style.display = 'block';
    }

    fn_initDialog() {
        this.modal_ctrl_gimbal_dlg.current.style.display = 'none';
        super.fn_initDialog();
    }

    fn_closeDialog() {
        this.modal_ctrl_gimbal_dlg.current.style.opacity = '';
        this.modal_ctrl_gimbal_dlg.current.style.display = 'none';
        if ((this.state !== null && this.state !== undefined) && (this.state.hasOwnProperty('p_session') === true)) {
            this.state.p_session = null;
        }

        this.setState({
            laser_on: VIEWLINK_LASER_OFF,
            tracker_on: VIEWLINK_TRACKER_OFF,
            ai_on: VIEWLINK_AI_OFF,
            target_drone: null,
            current_vertical: 0,
            current_horizontal: 0,
            last_sent_vertical: 0,
            last_sent_horizontal: 0,
            current_view_mode: 'EO',
            zoomLevel: 1.0,
            irDigitalZoomLevel: 1.0,
            joystick_mode: 'location'
        });
        fn_closeDialogService();
    }

    fn_getCurrentPartyID() {
        if (this.state.p_session && this.state.p_session.m_unit) {
            return this.state.p_session.m_unit.getPartyID();
        }
        return null;
    }

    fn_toggleLaser() {
        const new_laser_state = this.state.laser_on === VIEWLINK_LASER_OFF ? VIEWLINK_LASER_ON : VIEWLINK_LASER_OFF;
        this.setState({ laser_on: new_laser_state });
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Laser_Control(p_andruavUnit, new_laser_state);
        }
    }

    fn_toggleTracker() {
        const new_tracker_state = this.state.tracker_on === VIEWLINK_TRACKER_OFF ? VIEWLINK_TRACKER_ON : VIEWLINK_TRACKER_OFF;
        this.setState({ tracker_on: new_tracker_state });
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Tracker_Control(p_andruavUnit, new_tracker_state);
        }
    }

    fn_toggleAI() {
        const new_ai_state = this.state.ai_on === VIEWLINK_AI_OFF ? VIEWLINK_AI_ON : VIEWLINK_AI_OFF;
        this.setState({ ai_on: new_ai_state });
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_AI_Control(p_andruavUnit, new_ai_state);
        }
    }

    fn_toggleIRHot() {
        const new_ir_hot_state = this.state.ir_hot === 'WHITE' ? 'BLACK' : 'WHITE';
        this.setState({ ir_hot: new_ir_hot_state });
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Set_IR_HOT(p_andruavUnit, new_ir_hot_state !== 'WHITE'); // we need the GUI to display white when white
        }
    }

    fn_toggleViewMode() {
        const viewModes = ['EO', 'IR', 'PIP', 'PIP_IR'];
        const viewModeConstants = {
            'EO': VIEWLINK_CAMERA_ACTIVATE_EO,
            'IR': VIEWLINK_CAMERA_ACTIVATE_IR,
            'PIP': VIEWLINK_CAMERA_ACTIVATE_PIP,
            'PIP_IR': VIEWLINK_CAMERA_ACTIVATE_PIP_IR
        };

        const currentIndex = viewModes.indexOf(this.state.current_view_mode);
        const nextIndex = (currentIndex + 1) % viewModes.length;
        const nextMode = viewModes[nextIndex];
        const nextModeConstant = viewModeConstants[nextMode];

        this.setState({ current_view_mode: nextMode });
        js_common.fn_console_log('View mode changed to:', nextMode, 'Constant:', nextModeConstant);

        // Send view mode command to drone
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Camera_Control(p_andruavUnit, nextModeConstant);
        }
    }

    fn_toggleJoystickMode() {
        const newMode = this.state.joystick_mode === 'location' ? 'motion' : 'location';
        const stateUpdates = { joystick_mode: newMode };
        
        // Reset joystick position to (0,0) when changing to motion mode
        if (newMode === 'motion') {
            stateUpdates.current_vertical = 0;
            stateUpdates.current_horizontal = 0;
            stateUpdates.last_sent_vertical = 0;
            stateUpdates.last_sent_horizontal = 0;
        }
        
        this.setState(stateUpdates);
        js_common.fn_console_log('Joystick mode changed to:', newMode);
    }

    fn_getGimbalPosition() {
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Get_Status_Gimbal_Attitude(p_andruavUnit);
        }
    }

    fn_getAllStatus() {
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Get_Status_All(p_andruavUnit);
        }
    }

    fn_getViewModeButtonColor() {
        const colorMap = {
            'EO': 'btn-primary',
            'IR': 'btn-warning',
            'PIP': 'btn-info',
            'PIP_IR': 'btn-success'
        };
        return colorMap[this.state.current_view_mode] || 'btn-primary';
    }

    fn_onGimbalAttitude(p_status) {
        if (this.m_flag_mounted === false) return;

        // EE_viewLinkGimbalAttitude is dispatched for ANY unit that sends a
        // ViewlinkStatus message. Only update when the event is for the unit
        // this dialog was opened for, otherwise multiple units would flip
        // the gimbal display between them.
        if (p_status && p_status.unit) {
            const myPartyID = this.state.p_session && this.state.p_session.m_unit ? this.state.p_session.m_unit.getPartyID() : null;
            if (myPartyID === null) return;
            if (p_status.unit.getPartyID() !== myPartyID) return;
        }

        const c_gimbal = (p_status && p_status.gm) ? p_status.gm : p_status;
        this.setState({
            gimbal_yaw: c_gimbal.y,
            gimbal_pitch: c_gimbal.p,
            gimbal_roll: c_gimbal.r
        });
        const LRF = (p_status && p_status.lrf) ? p_status.lrf : {};
        const lrf_age_seconds = LRF.a;
        const lrf_distance_m = LRF.d;
        const lrf_status_text = LRF.s;

        const ai = (p_status && p_status.ai) ? p_status.ai : {};
        const ai_targets_len = ai.tc;
        const ai_targets = ai.t;
        
        const tracking = (p_status && p_status.tr) ? p_status.tr : {};
        const tracking_status = tracking.s;
        const tracking_status_text = tracking.st;
        const tracking_target_type = tracking.tt;
        const tracking_target_type_text = tracking.ttt;

        this.setState({
            lrf_distance_m: lrf_distance_m,
            lrf_age_seconds: lrf_age_seconds,
            tracking_status: tracking_status,
            tracking_status_text: tracking_status_text,
            tracking_target_type: tracking_target_type,
            tracking_target_type_text: tracking_target_type_text
        });

        console.log('LRF', LRF);
        console.log('ai', ai);
    }

    fn_setIRDigitalZoomLevel(irDigitalZoomLevel) {
        this.setState({ irDigitalZoomLevel: irDigitalZoomLevel });
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Camera_IR_Digital_Zoom_Control(p_andruavUnit, irDigitalZoomLevel);
        }
    }

    handleIRDigitalZoomMouseUp = (e) => {
        const irDigitalZoomLevel = parseFloat(e.target.value);
        this.fn_setIRDigitalZoomLevel(irDigitalZoomLevel);
    }

    handleIRDigitalZoomChange = (e) => {
        this.setState({ irDigitalZoomLevel: parseFloat(e.target.value) });
    }

    fn_setZoomLevel(zoomLevel) {
        this.setState({ zoomLevel: zoomLevel });
        const p_andruavUnit = this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null;
        if (p_andruavUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Camera_Zoom_Control(p_andruavUnit, zoomLevel);
        }
    }

    handleZoomMouseUp = (e) => {
        const zoomLevel = parseFloat(e.target.value);
        this.fn_setZoomLevel(zoomLevel);
    }

    handleZoomChange = (e) => {
        this.setState({ zoomLevel: parseFloat(e.target.value) });
    }

    fn_setTargetDrone(p_unit) {
        this.setState({ target_drone: p_unit });
    }


    // Removed progress functions for range inputs

    handleJoystickDrag = (horizontal, vertical) => {
        // Map joystick coordinates to gimbal control (keep float precision)
        // Joystick X = horizontal, Y = vertical
        this.setState({
            current_horizontal: horizontal,
            current_vertical: vertical
        });

        // Get mode from joystick component to ensure consistency
        const joystickMode = this.joystick_ref.current?.getMode() || 'location';
        
        // In motion mode, send orientation continuously while dragging but only if changed by 4% or more
        if (joystickMode === 'motion') {
            this.sendMotionWithThreshold(horizontal, vertical);
        }
    }

    handleJoystickRelease = (horizontal, vertical) => {
        // Update state and send orientation when joystick is released (keep float precision)
        this.setState({
            current_horizontal: horizontal,
            current_vertical: vertical
        });

        // Get mode from joystick component to ensure consistency
        const joystickMode = this.joystick_ref.current?.getMode() || 'location';

        // In location mode, send orientation only on release
        if (joystickMode === 'location') {
            this.sendOrientation(horizontal, vertical);
        }
        // In motion mode, the joystick automatically resets to center and sends (0,0)
        // This is handled by the joystick component itself
    }

    sendMotionWithThreshold(vertical, horizontal) {
        // Calculate absolute difference from last sent values
        const lastSentVertical = this.state.last_sent_vertical;
        const lastSentHorizontal = this.state.last_sent_horizontal;
        
        const verticalDiff = Math.abs(vertical - lastSentVertical);
        const horizontalDiff = Math.abs(horizontal - lastSentHorizontal);
        
        // Send if difference is 0.2 or more for either axis, or if released (0,0)
        if (verticalDiff >= 0.2 || horizontalDiff >= 0.2 || (vertical === 0 && horizontal === 0)) {
            this.sendMotion(vertical, horizontal);
            // Update last sent values
            this.setState({
                last_sent_vertical: vertical,
                last_sent_horizontal: horizontal
            });
        }
    }

    sendOrientation(vertical, horizontal) {
        // This function sends the orientation values
        js_common.fn_console_log('Sending Orientation - Vertical:', vertical, 'Horizontal:', horizontal);

        // Send to target drone if selected, otherwise send to current unit
        const targetUnit = this.state.target_drone || (this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null);
        if (targetUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Gimbal_Control_Absolute_Position(targetUnit, horizontal, vertical);
        }
    }


    sendMotion (vertical, horizontal) {
        // This function sends the orientation values
        js_common.fn_console_log('Sending Orientation - Vertical:', vertical, 'Horizontal:', horizontal);

        // Send to target drone if selected, otherwise send to current unit
        const targetUnit = this.state.target_drone || (this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null);
        if (targetUnit) {
            js_session.fn_getAndruavFacade().API_do_ViewLink_Gimbal_Control_Incremental_Adjust(targetUnit, horizontal, vertical);
        }
    }

    fn_updateDrone() {
        // Use provided parameters or fall back to current state values
        const h =  this.state.gimbal_yaw;
        const v = this.state.gimbal_pitch;
        
        // Check if distance is valid
        if (!Number.isFinite(this.state.lrf_distance_m)) {
            js_common.fn_console_log('Invalid LRF distance, cannot send orientation');
            return;
        }

        const distance = this.state.lrf_distance_m;

        // USE DISTANCE IN meter and vertical in degree to calculate altitude
        // Calculate relative altitude based on distance and vertical angle
        const relative_altitude = distance * Math.sin(v * Math.PI / 180);

        console.log ("relative_altitude:", relative_altitude, " distance:", distance, " vertical:", v);
        // This function sends the orientation values
        js_common.fn_console_log('Sending Orientation - Vertical:', v, 'Horizontal:', h, 'Distance:', distance, 'Calculated Altitude:', relative_altitude);

        // Send to target drone if selected, otherwise send to current unit
        const targetUnit = this.state.target_drone || (this.state.p_session ? js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID()) : null);
        if (targetUnit) {
            js_session.fn_getAndruavFacade().API_engageDEPilotControl(targetUnit, null, true, js_andruavMessages.CONST_DEPILOT_OP_CHANGE_ALTITUDE, null, relative_altitude, null);
            js_session.fn_getAndruavFacade().API_engageDEPilotControl(targetUnit, null, true, js_andruavMessages.CONST_DEPILOT_OP_STABILIZATION, null, null, h);
        }    
    }

    render() {
        const { t } = this.props;
        let p_andruavUnit = null;

        if (this.state.p_session) {
            p_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.state.p_session.m_unit.getPartyID());
        }

        const isNoUnit = p_andruavUnit === null;

        const getLrfAgeBadgeClass = (age) => {
            if (age <= 5) return 'bg-success';
            if (age <= 10) return 'bg-warning';
            return 'bg-danger';
        };

        const lrfAgeDisplay = Number.isFinite(this.state.lrf_age_seconds)
            ? (this.state.lrf_age_seconds > 99
                ? 'X'
                : Math.max(0, Math.floor(this.state.lrf_age_seconds)).toString().padStart(2, '0'))
            : 'X';

        const lrfDistanceDisplay = Number.isFinite(this.state.lrf_distance_m)
            ? this.state.lrf_distance_m.toFixed(2)
            : '-';

        const trackingStatusClass = (this.state.tracking_status_text && this.state.tracking_status_text.toLowerCase() === 'stopped')
            ? 'bg-success'
            : 'bg-danger';

        const trackingTypeClass = (this.state.tracking_target_type_text && this.state.tracking_target_type_text.toLowerCase() === 'none')
            ? 'bg-secondary'
            : 'bg-info';

        const v_units = (js_session.fn_getAndruavUnitList() && js_session.fn_getAndruavUnitList().fn_getUnitValues()) ? js_session.fn_getAndruavUnitList().fn_getUnitValues() : [];
        const len = v_units.length;
        const c_items = [];

        for (let i = 0; i < len; ++i) {
            const v_unit = v_units[i];

            // Only show non-GCS units (drones) in the dropdown
            // if (v_unit.m_IsGCS === false) {
            //     continue;
            // }

            // Don't show the currently selected unit in the dropdown for sending if it's the exact same unit.
            // Actually, we probably do want to allow sending to any existing unit since Gimbal Control
            // may not be "bound" to a target out of the box. But we follow the standard logic:
            c_items.push(
                <li key={"drone_" + v_unit.getPartyID()}>
                    <a
                        className="dropdown-item smaller"
                        href="#"
                        onClick={(e) => {
                            e.preventDefault();
                            this.fn_setTargetDrone(v_unit);
                        }}
                    >
                        {v_unit.m_unitName}
                    </a>
                </li>
            );
        }

        return (
            <Draggable nodeRef={this.modal_ctrl_gimbal_dlg} handle=".js-draggable-handle" cancel="button, input, textarea, select, option, a">
                <div key={this.key + "modal_ctrl_gimbal_dlg"} id="modal_ctrl_gimbal_dlg" title={t('gimbal_control')} className="card css_ontop border-light p-2 position-fixed" ref={this.modal_ctrl_gimbal_dlg} style={{ zIndex: 1050, top: '100px', left: '100px' }}>
                    <EventBridge eventName={js_event.EE_viewLinkGimbalAttitude} onEvent={(p_status) => this.fn_onGimbalAttitude(p_status)} />
                    {this.fn_renderDialogHeader(isNoUnit ? t('gimbal_control') : t('gimbal_control') + ' ' + this.state.p_session?.m_unit.m_unitName)}

                    {!this.state.isMinimized && (
                    <div className="card-body">
                        {isNoUnit ? (
                            <div key='laser-card-body'>
                                <p>{t('no_unit_selected')}</p>
                            </div>
                        ) : (
                            <div key={'gimbal-control-row' + this.key} className='row'>
                                <div key='gimbal-control-col' className="col-12">
                                    {/* Action Buttons Row */}
                                    <div className="btn-group w-100 mb-3">
                                        <button
                                            id="btn_laser_toggle"
                                            type="button"
                                            className={`btn btn-sm bi bi-asterisk me-1 btn_bi_fixer ${this.state.laser_on === VIEWLINK_LASER_ON ? 'btn-danger' : 'border-danger'}`}
                                            onClick={() => this.fn_toggleLaser()}
                                        >
                                            {this.state.laser_on === VIEWLINK_LASER_OFF ? t('laser_off') : t('laser_on')}
                                        </button>

                                        <button
                                            id="btn_tracker_toggle"
                                            type="button"
                                            className={`btn btn-sm bi bi-chevron-bar-contract me-1 btn_bi_fixer ${this.state.tracker_on === VIEWLINK_TRACKER_ON ? 'btn-warning' : 'border-warning'}`}
                                            onClick={() => this.fn_toggleTracker()}
                                        >
                                            {this.state.tracker_on === VIEWLINK_TRACKER_OFF ? t('tracker_off') : t('tracker_on')}
                                        </button>

                                        <button
                                            id="btn_ai_toggle"
                                            type="button"
                                            className={`btn btn-sm  bi bi-cpu btn_bi_fixer ${this.state.ai_on === VIEWLINK_AI_ON ? 'btn-success' : 'border-success'}`}
                                            onClick={() => this.fn_toggleAI()}
                                        >
                                            {this.state.ai_on === VIEWLINK_AI_OFF ? t('ai_off') : t('ai_on')}
                                        </button>
                                    </div>

                                    {/* 2D Joystick Control with EO/IR/PIP buttons and Zoom Control */}
                                    <div className="mb-3">
                                        <div className="d-flex justify-content-between align-items-center mb-2">
                                            <label className="form-label  small mb-0">{t('gimbal_control')}</label>
                                            
                                            <div className="form-check form-switch">
                                                <input
                                                    type="checkbox"
                                                    className={`form-check-input ${this.state.joystick_mode === 'motion' ? 'bg-danger' : 'bg-primary'}`}
                                                    id={`joystickModeSwitch${this.key}`}
                                                    checked={this.state.joystick_mode === 'motion'}
                                                    onChange={() => this.fn_toggleJoystickMode()}
                                                />
                                                <label 
                                                    className="form-check-label" 
                                                    htmlFor={`joystickModeSwitch${this.key}`}
                                                >
                                                    {this.state.joystick_mode === 'motion' ? 'Motion' : 'Location'}
                                                </label>
                                            </div>
                                        </div>
                                        <div key={'gimbal_ctrl'+ this.key} id={'gimbal_ctrl'+ this.key} className="d-flex gap-4 w-100 justify-content-center align-items-center">
                                            
                                            <Class_2D_Joystick
                                                ref={this.joystick_ref}
                                                width={420}
                                                height={200}
                                                rangeX={1}
                                                rangeY={1}
                                                labelX={t('horizontal')}
                                                labelY={t('vertical')}
                                                circleRadius={15}
                                                initialX={this.state.current_horizontal}
                                                initialY={this.state.current_vertical}
                                                mode={this.state.joystick_mode}
                                                sendOnReleaseOnly={this.state.joystick_mode === 'location'}
                                                onDrag={this.handleJoystickDrag}
                                                onRelease={this.handleJoystickRelease}
                                            />
                                            <div key={'zooms_ctrl'+ this.key} id={'zooms_ctrl'+ this.key} className='d-grid '>
                                            <div className='d-flex gap-5'>    
                                            <div key={'eo_zoom_gimbal'+ this.key} id={'eo_zoom_gimbal'+ this.key} className=" d-flex flex-column align-items-center" style={{ width: '24px' }}>
                                                <div style={{ height: '100px', position: 'relative' }}>
                                                    <input
                                                        id="gimbal-zoom-slider-vertical"
                                                        type="range"
                                                        orient="vertical"
                                                        className="form-range"
                                                        min={CONST_OPTICAL_ZOOM_MIN}
                                                        max={CONST_OPTICAL_ZOOM_MAX}
                                                        step={0.05}
                                                        value={this.state.zoomLevel}
                                                        onChange={this.handleZoomChange}
                                                        onMouseUp={this.handleZoomMouseUp}
                                                        onTouchEnd={this.handleZoomMouseUp}
                                                    />
                                                </div>
                                                <div className="mt-2" style={{ height: '20px' }}>
                                                    <small className="text-muted text-center">EO-Z: {this.state.zoomLevel.toFixed(2)}</small>
                                                </div>
                                            </div>
                                            <div key={'ir_zoom_gimbal'+ this.key} id={'ir_zoom_gimbal'+ this.key} className="ms-3 d-flex flex-column align-items-center" style={{ width: '24px' }}>
                                                <div style={{ height: '100px', position: 'relative' }}>
                                                    <input
                                                        id="gimbal-ir-zoom-slider-vertical"
                                                        type="range"
                                                        orient="vertical"
                                                        className="form-range"
                                                        min={CONST_IR_DIGITAL_ZOOM_MIN}
                                                        max={CONST_IR_DIGITAL_ZOOM_MAX}
                                                        step={0.05}
                                                        value={this.state.irDigitalZoomLevel}
                                                        onChange={this.handleIRDigitalZoomChange}
                                                        onMouseUp={this.handleIRDigitalZoomMouseUp}
                                                        onTouchEnd={this.handleIRDigitalZoomMouseUp}
                                                    />
                                                </div>
                                                <div className="mt-2" style={{ height: '20px' }}>
                                                    <small className="text-muted text-center">IR-Z: {this.state.irDigitalZoomLevel.toFixed(2)}</small>
                                                </div>
                                            </div>
                                            </div>

                                            
                                            </div>
                                            
                                        </div>
                                        
                                    </div>

                                    <div key={'gimbal_btn_ctrl'+ this.key} id={'gimbal_btn_ctrl'+ this.key} className='d-flex w-100 justify-content-start'>
                                        
                                    <div className="mb-3 w-25 me-2 ">
                                        <label className="form-label smaller ">LRF</label>
                                        <div className="card ">
                                            <div className="d-grid card-body py-2">
                                                        <div className="align-items-center">
                                                            <span className="badge bg-primary d-block m-1  p-1 rounded-2 w-100 "> D: {lrfDistanceDisplay}</span>
                                                        </div>
                                                        <div className="align-items-center">
                                                            <span className={`badge ${getLrfAgeBadgeClass(lrfAgeDisplay)} d-block m-1  p-1 rounded-2 w-100`}>T: {lrfAgeDisplay}s</span>
                                                        </div>
                                                    
                                            </div>
                                        </div>
                                    </div>

                                    <div className="mb-3 w-25 me-2 ">
                                        <label className="form-label  smaller">Tracking</label>
                                        <div className="card ">
                                            <div className="d-grid  card-body py-2">
                                                <div className="align-items-center">
                                                        <span className={`badge d-block ${trackingStatusClass} m-1  p-1 rounded-2 w-100`}>{this.state.tracking_status_text} {this.state.tracking_status}</span>
                                                </div>
                                                <div className="align-items-center">
                                                        <span className={`badge d-block ${trackingTypeClass} m-1  p-1 rounded-2 w-100`}>{this.state.tracking_target_type_text} {this.state.tracking_target_type}</span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Gimbal Attitude Display */}
                                    <div className="mb-3 w-25 me-2 ">
                                        <label className="form-label  smaller">{t('gimbal_attitude')}</label>
                                        <div className="card ">
                                            <div className="card-body py-2">
                                                <div className="d-grid">
                                                        <div className="align-items-center">
                                                            <span className="badge bg-primary d-block mb-1 ">Y: {this.state.gimbal_yaw.toFixed(1)}°</span>
                                                        </div>
                                                        <div className="align-items-center">
                                                            <span className="badge bg-success d-block mb-1">P: {this.state.gimbal_pitch.toFixed(1)}°</span>
                                                        </div>
                                                        <div className="align-items-center">
                                                            <span className="badge bg-warning d-block mb-1">R: {this.state.gimbal_roll.toFixed(1)}°</span>
                                                        </div>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <div key='button-controls' className="mb-3 w-25 me-2 ">
                                        <div className="card p-2 mt-2">
                                            <div className="card-body py-2">
                                            
                                                <div className="d-flex flex-column gap-1">
                                                    <button
                                                        id="btn_ir_hot_toggle"
                                                        type="button"
                                                        className={`btn btn-sm  smaller  btn_bi_fixer ${this.state.ir_hot === 'WHITE' ? 'btn-light' : 'btn-secondary'}`}
                                                        onClick={() => this.fn_toggleIRHot()}
                                                    >
                                                        {this.state.ir_hot}
                                                    </button>
                                                    <button
                                                        id="btn_view_mode_toggle"
                                                        type="button"
                                                        className={`btn btn-sm smaller btn_bi_fixer ${this.fn_getViewModeButtonColor()}`}
                                                        onClick={() => this.fn_toggleViewMode()}
                                                    >
                                                        {this.state.current_view_mode}
                                                    </button>
                                                    <button
                                                        id="btn_get_position"
                                                        type="button"
                                                        className="btn btn-sm btn-primary hidden smaller"
                                                        onClick={() => this.fn_getGimbalPosition()}
                                                    >
                                                        Pos BAD PICTH SHOULD REMOVE - sign
                                                    </button>
                                                    <button
                                                        id="btn_status_all"
                                                        type="button"
                                                        className="btn btn-sm btn-primary smaller"
                                                        onClick={() => this.fn_getAllStatus()}
                                                    >
                                                        {t('status')}
                                                    </button>
                                                </div>
                                        </div>
                                        </div>
                                        </div>
                                        </div>
                                    </div>
                                    {/* Read Orientation and Target Drone Selector Buttons */}
                                    <div key='send-controls' className="mb-3">
                                        <div key='send-button-group' className="">
                                            <div className="btn-group flex-fill" role="group" aria-label="Send to Drone">
                                                <button
                                                    id='btn_send_to_drone'
                                                    type="button"
                                                    className="btn btn-sm btn-primary smaller"
                                                    onClick={() => {
                                                        if (this.state.target_drone) {
                                                            this.fn_updateDrone();
                                                        }
                                                    }}
                                                >
                                                    {t('send_to')}{this.state.target_drone ? this.state.target_drone.m_unitName : t('drone')}
                                                </button>
                                                <button
                                                    id='btn_send_to_drone_select'
                                                    type="button"
                                                    className="btn btn-primary dropdown-toggle dropdown-toggle-split"
                                                    data-bs-toggle="dropdown"
                                                    aria-haspopup="true"
                                                    aria-expanded="false"
                                                ></button>
                                                <ul className="dropdown-menu">
                                                    {c_items}
                                                    <li><hr className="dropdown-divider"/></li>
                                                    <li><a className="dropdown-item text-danger smaller" href="#" onClick={() => this.setState({ target_drone: null })}>{t('clear_selection')}</a></li>
                                                </ul>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            
                        )}
                    </div>
                    )}

                    {!isNoUnit && (
                        <div id="modal_gimbal_footer" className="text-center ">
                            {this.fn_renderDialogFooter()}
                        </div>
                    )}
                </div>
            </Draggable>
        );
    }
}

export default withTranslation('viewLinkGimbalControl')(ClssViewLinkGimbalDialog);
