import React from 'react';
import * as js_session from '../../../js/state/session.js';
import { CONST_EXPERIMENTAL_FEATURES_ENABLED } from '../../../js/config/constants.js';

import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages'
import * as js_common from '../../../js/helpers/js_common.js'


import {EVENTS as js_event} from '../../../js/events/js_eventList.js'
import {EventBridge} from '../../../js/hooks/EventBridge.jsx'

import { ClssSingleMissionControlBar } from './jsc_ctrl_single_mission_control_bar.jsx'
import { ClssOperationPanel } from './jsc_ctrl_operation_panel.jsx'
import { ClssAndruavUnitDropDownList } from '../../gadgets/jsc_ctrl_unit_drop_down_list.jsx'
import { fn_wpReadButtonView } from '../../../js/services/waypoint/waypointReadStatus.js'



/**
 * props:
 * p_ParentCtrl
 * p_mission
 * p_missionPlan
 * 
 * onClick
 * onSelectUnit
 * 
 */
export class ClssSingle_Plan_Header extends React.Component {


    constructor() {
        super();
        this.state = {
            m_update: 0,
            m_deleted: false,
            m_partyID: 0,
            is_connected: false,
            //is_collapsed: false,
            css_pc: "btn  btn-sm css_margin_left_5 txt-theme-aware border border-primary rounded text-center cursor_hand",
            css_ph: "btn  btn-sm  text-success border border-success rounded text-center cursor_hand"
        };

        this.m_flag_mounted = false;

        this.key = Math.random().toString();
        this.pc_Ref = React.createRef();
        this.cp_Ref = React.createRef();

        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription.
    }


    componentDidMount () {
        this.m_flag_mounted = true;
        this.pc_Ref.current.style.backgroundColor = this.props.p_mission.m_pathColor;
    
    }
    
    fn_onSocketStatus(me, params) {

        if (params.status === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED) {
            me.setState({ is_connected: true });
        }
        else {
            me.setState({ is_connected: false });
        }
    }


    fn_missionUpdated() {
        if (this.m_flag_mounted === false)return ;
        this.setState({'m_update': this.state.m_update +1});
    }

    fn_onWpReadStatus(p_data) {
        if (p_data === null || p_data === undefined) return;
        if (p_data.partyID !== this.state.m_partyID) return; // not my unit
        this.fn_missionUpdated();
    }

    
    fn_changeColor() {
        if (this.cp_Ref.current === null || this.cp_Ref.current === undefined) return ;
        if (this.props.p_ParentCtrl.props.p_missionPlan != null) {
            const c_path_color = this.cp_Ref.current.value; 
            this.props.p_mission.fn_drawStyle(c_path_color);
            this.props.p_mission.fn_updatePath(true);
        }
        this.pc_Ref.current.style.backgroundColor = this.cp_Ref.current.value;
        this.props.p_mission.m_pathColor = this.cp_Ref.current.value;
    }

    /**
     * Close Mission Panel Control
     * @param {*} e 
     */
    fn_onClick(e) {
        if (this.props.onClick === null || this.props.onClick === undefined) return ;

        this.props.onClick(e);
    }


    /**
     * hide or display pathes on Google Map.
     * @param {*} e 
     */
    fn_togglePath(e) {
        js_common.fn_console_log(e);
        this.props.p_ParentCtrl.props.p_missionPlan.fn_togglePath();
        if (this.props.p_ParentCtrl.props.p_missionPlan.m_hidden === true) {
            this.setState({css_ph:"btn  btn-sm  text-success border border-success rounded text-center cursor_hand"});
        }
        else {
            this.setState({css_ph:"btn  btn-sm  text-muted border border-muted rounded text-center cursor_hand"});
        }
    }

    /**
     * simulate click on color button
     * @param {*} e 
     */
    fn_simClick(e) {
        this.cp_Ref.current?.click();
    }

    fn_onSelectUnit(partyID) {
        this.setState({ 'm_partyID': partyID });
        if (this.props.onSelectUnit !== null && this.props.onSelectUnit !== undefined)
        {
            this.props.onSelectUnit(partyID);
        }
    }


    fn_requestWayPoints(fromFCB) {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.state.m_partyID);
        if (v_andruavUnit === null || v_andruavUnit === undefined) return;
        js_session.fn_getAndruavFacade().API_requestWayPoints(v_andruavUnit, fromFCB);
    }

    componentWillUnmount() {
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.
    }

    

    componentDidUpdate() {
    }

    render() {

        if (this.state.m_deleted === true) return (<div className=" margin_zero " />);

        if (this.props.p_mission === null || this.props.p_mission === undefined) {
            return (<div className=" margin_zero " />);
        }

        let v_item = [];
        let v_partyIDCtrl = [];





        if (this.props.p_isCurrent === true && this.props.p_isCollapsed === false) {

            // the v1 control bar is only for the public build; the
            // operation panel replaces it when experimental features are on
            if (CONST_EXPERIMENTAL_FEATURES_ENABLED === false) {
                v_item.push(
                    <div id="geofence1" key={'mp1' + this.props.p_mission.m_id + this.key} className="d-flex flex-wrap css_margin_top_small" >
                        <ClssSingleMissionControlBar p_mission={this.props.p_mission} m_selected_unit={this.state.m_partyID} />
                    </div>
                );
            }
            if (CONST_EXPERIMENTAL_FEATURES_ENABLED === true) {
                v_item.push(
                    <div id="geofence3" key={'mp3' + this.props.p_mission.m_id + this.key} className="d-flex flex-wrap css_margin_top_small" >
                        <ClssOperationPanel p_mission={this.props.p_mission} m_selected_unit={this.state.m_partyID} p_hideVerify={this.props.p_hideVerify} />
                    </div>
                );
            }

            if (CONST_EXPERIMENTAL_FEATURES_ENABLED === true) {
                v_partyIDCtrl.push(
                    <div id="geofence2" key={'mp2' + this.props.p_mission.m_id} className="row margin_zero css_margin_top_small">
                        <div className="col-12">
                            <ClssAndruavUnitDropDownList p_label={"Drone"} p_partyID={this.state.m_partyID} onSelectUnit={(partyID) => this.fn_onSelectUnit(partyID)} />
                        </div>

                    </div>
                );
            }

            if (CONST_EXPERIMENTAL_FEATURES_ENABLED === false) {
                // overwrite with this if public version 
                v_partyIDCtrl = [];
            }
        }


        // shared FC mission-read status for this tab's selected unit - the
        // same state the R-WP / Read / Read FC buttons show
        const v_readUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.state.m_partyID);
        const c_wpview = fn_wpReadButtonView(v_readUnit);

        let v_class = (this.props.p_isCurrent === true) ? "flex-grow-1 text-warning border border-warning rounded text-center cursor_hand padding_zero" : "flex-grow-1  txt-theme-aware border  border-secondry rounded text-center cursor_hand padding_zero"
        return (
            <div key={"plan" + this.props.p_mission.m_id} id="m_hdr" className="col  col-sm-12 margin_zero" >
                <EventBridge eventName={js_event.EE_mapMissionUpdate} onEvent={() => this.fn_missionUpdated()} />
                <EventBridge eventName={js_event.EE_operationUpdated} onEvent={() => this.fn_missionUpdated()} />
                <EventBridge eventName={js_event.EE_wpReadStatus} onEvent={(p_data) => this.fn_onWpReadStatus(p_data)} />
                <div className="form-inline  margin_zero padding_zero">
                    <div className="card-header text-center d-flex align-items-center">
                        <p onClick={(e) => this.fn_onClick(e)} className={v_class}>{this.props.p_isCollapsed===true?'+   ':'-   '}<strong>{'Role ' + this.props.p_mission.m_role + ' (' + (this.props.p_mission.fn_getMissionDistance() / 1000.0).toFixed(1) + ' km)'}</strong></p>
                        <input type='color' className="border hidden" id={'cp_' + this.props.p_mission.m_id} ref={this.cp_Ref}  onChange={(e) => this.fn_changeColor()} />
                        <p id={'pc_' + this.props.p_mission.m_id} ref={this.pc_Ref} onClick={(e) => this.fn_simClick(e)} className={this.state.css_pc} title="Change Plan color path"  ><i className="bi bi-palette-fill"></i></p>
                        <p id={'ph_' + this.props.p_mission.m_id} onClick={(e) => this.fn_togglePath(e)} className={this.state.css_ph} title="Hide/Display plan on Map" ref={instance => this.btn_toggle_path = instance}  ><i className="bi bi-eye-fill"></i></p>
                    </div>
                </div>

                {v_item}

                {v_partyIDCtrl}
                {c_wpview.line !== '' && <div className='col-12 text-warning small mt-1'>{c_wpview.line}</div>}
                <hr />
            </div>
        );
    }
}


