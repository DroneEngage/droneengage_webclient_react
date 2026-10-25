import React    from 'react';
import * as js_session from '../../../js/state/session.js';
import { CONST_EXPERIMENTAL_FEATURES_ENABLED, v_mission_file_extension } from '../../../js/config/constants.js';

import * as js_helpers from '../../../js/helpers/js_helpers.js'
import {EVENTS as js_event} from '../../../js/events/js_eventList.js'
import {js_andruavAuth} from '../../../js/protocol/auth/js_andruav_auth.js'
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js'
import {EventBridge} from '../../../js/hooks/EventBridge.jsx'
import { js_mapmission_planmanager } from '../../../js/plan/js_mapmissionPlanManager.js'
import { js_operation } from '../../../js/plan/js_operation.js'
import { fn_wpReadButtonView } from '../../../js/services/waypoint/waypointReadStatus.js'
import { fn_getDialogState } from '../../../js/app/dialogService.js'

import {
    fn_requestWayPoints,
    fn_clearWayPoints, 
    fn_do_modal_confirmation,
    fn_do_modal_alert,
    fn_readMissionFile,
    fn_do_modal_apply_all,
    fn_do_modal_mission_load,
    fn_do_modal_cloud_missions,
    fn_do_modal_prompt
    } from '../../../js/app/js_main.js'






/**
 * Control bar component for single mission operations.
 * Provides buttons for mission management: export, reset, upload, read, clear, load, and apply settings.
 */
export class ClssSingleMissionControlBar extends React.Component {
    constructor(props)
	{
		super (props);
        this.state = {
            m_update: 0,
        };

        this.m_flag_mounted = false;
        // P1F-02: this component issues no cloud-mission requests itself (the
        // shared dialog does), so m_rq stays null — any rq-bearing reply is
        // someone else's and is ignored by fn_onMissionLoaded.
        this.m_rq = null;
        
        this.key = Math.random().toString();
        
    }

    componentDidMount () 
    {
        this.m_flag_mounted = true;
        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription.
    }

    componentWillUnmount () 
    {
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.
    }

    /**
     * Handle mission loaded from cloud storage.
     * If a list of missions is returned, shows a selection dialog.
     * If a single mission is returned, imports it directly.
     * Imports the selected mission data into the current mission plan and displays it on the map.
     */
    fn_onMissionLoaded(p_payload) {
        if (p_payload == null || p_payload.mission == null) return;
        if (this.props.p_mission == null) return;

        // P1F-02: rq-bearing replies belong to whoever issued the request
        // (the shared cloud dialog, this.m_rq here is never set). Replies
        // without rq from old servers are likewise the dialog's while it is
        // open; a stray no-rq reply with no dialog open is handled as before.
        if (p_payload.rq != null && p_payload.rq !== this.m_rq) return;
        if (p_payload.rq == null && fn_getDialogState().activeDialog === 'cloudMissionDialog') return;

        const Me = this;

        if (Array.isArray(p_payload.mission)) {
            if (p_payload.mission.length === 0) {
                fn_do_modal_mission_load([], null);
                return;
            }
            fn_do_modal_mission_load(p_payload.mission, function (p_selectedMission) {
                Me.fn_importMissionData(p_selectedMission.data);
            });
            return;
        }

        if (p_payload.mission.data != null) {
            this.fn_importMissionData(p_payload.mission.data);
        }
    }

    fn_onWpReadStatus(p_data) {
        if (p_data === null || p_data === undefined) return;
        if (p_data.partyID !== this.props.m_selected_unit) return; // not my unit
        this.setState({ m_update: this.state.m_update + 1 });
    }

    /**
     * Import mission data into the current mission plan and display on map.
     */
    fn_importMissionData(missionData) {
        if (missionData == null) return;
        if (this.props.p_mission == null) return;

        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);

        this.props.p_mission.fn_deleteAll();
        this.props.p_mission.fn_importAsDE_V1(v_andruavUnit, missionData);
        this.props.p_mission.fn_updatePath(true);
        js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, { mission: this.props.p_mission });
    }


    /**
     * Export the current mission to a file in DroneEngage V1 format.
     * The file is saved with a timestamped filename.
     */
    fn_exportMission ()
    {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        const c_mission_text = this.props.p_mission.fn_exportToDE_V1 (v_andruavUnit);
        js_helpers.fn_saveAs (c_mission_text,"Mission" + Date.now() + v_mission_file_extension,"text/plain;charset=utf-8");
    }

    /**
     * Upload the current mission to the selected unit.
     * @param {boolean} p_eraseFirst - If true, erase existing waypoints before uploading.
     * Shows a confirmation dialog before proceeding.
     */
    fn_putWayPoints(p_eraseFirst)
    {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        if (v_andruavUnit===null) {
            fn_do_modal_alert("Upload Mission", "Please select a drone unit first.");
            return ;
        }

        const c_mission_text = this.props.p_mission.fn_exportToDE_V1 (v_andruavUnit);
        
        fn_do_modal_confirmation("Upload Mission for " + v_andruavUnit.m_unitName,
            "Are you sure you want to upload mission?", function (p_approved) {
                if (p_approved === false) return;
                
                js_session.fn_getAndruavFacade().API_uploadDEMission(v_andruavUnit, p_eraseFirst, JSON.parse(c_mission_text));

            }, "YES", "bg-danger txt-theme-aware");
        
    }

    /**
     * Load mission waypoints from a file into the current mission editor.
     */
    fn_loadWayPointsFromFile()
    {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        if (v_andruavUnit===null) {
            fn_do_modal_alert("Load Mission", "Please select a drone unit first.");
            return ;
        }
        fn_readMissionFile(this.props.p_mission, this.props.m_selected_unit);
    }

    /**
     * Request the current mission waypoints from the selected unit's flight controller.
     * @param {boolean} p_fromFCB - Flag indicating request is from flight controller board.
     */
    fn_requestWayPoints(p_fromFCB)
    {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        if (v_andruavUnit===null) {
            fn_do_modal_alert("Read Mission", "Please select a drone unit first.");
            return ;
        }
        fn_requestWayPoints(v_andruavUnit, p_fromFCB);
    }

    /**
     * Clear/delete all waypoints from the selected unit.
     * fn_clearWayPoints in js_main already shows its own confirmation dialog;
     * wrapping it in another confirmation creates a dialog-stack loop where
     * the first dialog is restored and the delete never executes.
     */
    fn_clearWayPoints()
    {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        if (v_andruavUnit===null) {
            fn_do_modal_alert("Clear Mission", "Please select a drone unit first.");
            return ;
        }
        fn_clearWayPoints(v_andruavUnit);
    }

    /**
     * Save the current mission to the database as a task.
     * (Only available when experimental features are disabled)
     */
    fn_saveDBMission ()
    {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        if (v_andruavUnit===null) {
            fn_do_modal_alert("Save Mission", "Please select a drone unit first.");
            return ;
        }
        const Me = this;
        fn_do_modal_confirmation("Save Mission for " + v_andruavUnit.m_unitName,
            "Are you sure you want to save this mission to the system?", function (p_approved) {
                if (p_approved === false) return;
                const c_mission_text = Me.props.p_mission.fn_exportToDE_V1 ();
                Me.props.p_mission.fn_exportToJSONAndruav (c_mission_text, v_andruavUnit);
            }, "YES", "bg-danger txt-theme-aware");
    }

    /**
     * Delete any related mission tasks from the system for the selected unit.
     * (Only available when experimental features are disabled)
     */
    fn_deleteDBMission()
    {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        if (v_andruavUnit===null) {
            fn_do_modal_alert("Delete Mission", "Please select a drone unit first.");
            return ;
        }
        const Me = this;
        fn_do_modal_confirmation("Delete Mission for " + v_andruavUnit.m_unitName,
            "Are you sure you want to delete all related mission tasks from the system?", function (p_approved) {
                if (p_approved === false) return;
                js_session.fn_getAndruavFacade().API_disableWayPointTasks(js_andruavAuth.m_username,js_session.fn_getAndruavWS().m_groupName,Me.props.m_selected_unit);
            }, "YES", "bg-danger txt-theme-aware");
    }

    /**
     * Reset/remove the mission from the map.
     * Deletes the mission from the plan manager and dispatches a reset event.
     */
    fn_deleteMission() {
        if (this.props.p_mission == null) return;
        const Me = this;
        fn_do_modal_confirmation("Reset Mission",
            "Are you sure you want to reset the mission on the map? All unsaved changes will be lost.", function (p_approved) {
                if (p_approved === false) return;
                js_mapmission_planmanager.fn_deleteMission(Me.props.p_mission.m_id);
                Me.setState({ m_deleted: true });
                js_eventEmitter.fn_dispatch(js_event.EE_onMissionReset);
            }, "YES", "bg-warning txt-theme-aware");
    }

    /**
     * Open a modal dialog to apply settings (altitude, speed, etc.) to all mission items.
     */
    fn_applyToAll() {
        if (this.props.p_mission == null) return;
        fn_do_modal_apply_all(this.props.p_mission);
    }

    /**
     * Save the current mission to cloud storage.
     * Missions are saved under the '_general_' unit scope so they are shared
     * across all drones in the account, not tied to a specific one.
     */
    fn_saveMissionToCloud() {
        if (this.props.p_mission == null) return;

        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        const c_mission_text = this.props.p_mission.fn_exportToDE_V1(v_andruavUnit);

        fn_do_modal_prompt("Save Mission to Cloud", "Enter mission name:",
            "Mission " + new Date().toISOString().slice(0, 10),
            function (p_in) {
                const missionName = (p_in ?? '').trim();
                if (missionName === '') return;

                const unitId = '_general_';
                const missionData = JSON.parse(c_mission_text);

                // P1F-01/02: tag v1 plans as de_plan; missionId null lets the storage
                // server mint a uuid (pre-P1F-01 servers insert a NULL-id row).
                js_session.fn_getAndruavFacade().API_saveMission(unitId, null, missionName, missionData, { kind: 'de_plan' });
            });
    }

    /**
     * Load a mission from cloud storage.
     * Shows a confirmation dialog before proceeding, then opens the shared
     * cloud picker filtered to de_plan rows (P1F-02).
     */
    fn_loadMissionFromCloud() {
        const Me = this;
        fn_do_modal_confirmation("Load Mission from Cloud",
            "Are you sure you want to load mission from cloud storage? Current mission will be replaced.", function (p_approved) {
                if (p_approved === false) return;
                Me.fn_openCloudMissionPicker();
            }, "YES", "bg-info txt-theme-aware");
    }

    /**
     * List missions from cloud storage — opens the shared cloud picker
     * filtered to de_plan rows (P1F-02).
     */
    fn_listMissionsFromCloud() {
        this.fn_openCloudMissionPicker();
    }

    /**
     * P1F-02 — shared picker. A de_plan pick imports into this mission editor
     * as before; a de_operation pick is routed to the operation store.
     */
    fn_openCloudMissionPicker() {
        const Me = this;
        fn_do_modal_cloud_missions('de_plan', 'Load Mission from Cloud', function (p_result) {
            if (p_result == null || p_result.data == null) return;
            const c_isOp = p_result.kind === 'de_operation' || p_result.data.fileType === 'de_operation';
            if (c_isOp) {
                js_operation.fn_loadFromText(JSON.stringify(p_result.data), 'cloud:' + (p_result.name || ''), p_result.missionId);
                return;
            }
            Me.fn_importMissionData(p_result.data);
        });
    }

    render ()
    {
        const c_key = this.key;

        let v_saveAsTask = [];
        if (CONST_EXPERIMENTAL_FEATURES_ENABLED===false)
        {
                v_saveAsTask.push (<button  key={'mp1bst1' + this.props.p_mission.m_id  + this.key}  id="geo_btn_geosave_db"  className="btn btn-danger btn-sm ctrlbtn" title ="Save into System" type="button" onClick={ (e) => this.fn_saveDBMission(e) } >Save</button>);
                v_saveAsTask.push (<button  key={'mp1bst2' + this.props.p_mission.m_id  + this.key} id="geo_btn_geodelete_db_me"  className="btn btn-danger btn-sm ctrlbtn" title ="Delete Any Related Mission from System for this Unit" type="button" onClick={ (e) => this.fn_deleteDBMission(e) } >Delete</button>);
        }

        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        const c_wpview = fn_wpReadButtonView(v_andruavUnit);

        return (
            <div id="geofence" key={'m_c_b' + c_key} className="d-flex flex-wrap gap-1 css_margin_top_small" >
                <EventBridge eventName={js_event.EE_Mission_Loaded} onEvent={(p_payload) => this.fn_onMissionLoaded(p_payload)} />
                <EventBridge eventName={js_event.EE_wpReadStatus} onEvent={(p_data) => this.fn_onWpReadStatus(p_data)} />
                <button  id='pre_geo_btn_generate' key={'mp1b1' + c_key} className='btn btn-primary btn-sm ctrlbtn'   title ="Export Mission as File" type="button "  onClick={ (e) => this.fn_exportMission() } >Export</button>
                <button  id='geo_btn_georeset'  key={'mp1b2' + c_key} className="btn btn-warning btn-sm ctrlbtn" title ="Reset Mission on Map" type="button" onClick={ (e) => this.fn_deleteMission() } >Reset</button>
                <button  id='geo_btn_geoupload'  key={'mp1b3' + c_key} className="btn btn-danger btn-sm ctrlbtn" title ="Save Mission on Unit" type="button" onClick={ (e) => this.fn_putWayPoints(true)}  >Upload</button>
                <button  id='geo_btn_georead'  key={'mp1b4' + c_key} disabled={c_wpview.busy} className={"btn btn-warning btn-sm ctrlbtn" + c_wpview.cls} title ={c_wpview.title !== '' ? c_wpview.title : "Read Mission from Unit"} type="button" onClick={ (e) => this.fn_requestWayPoints(true)} >{c_wpview.busy === true && <span className='spinner-border spinner-border-sm me-1'></span>}Read{c_wpview.label}</button>
                <button  id='geo_btn_geoclear'  key={'mp1b5' + c_key} className="btn btn-danger btn-sm ctrlbtn" title ="Delete Mission from Unit" type="button" onClick={ (e) => this.fn_clearWayPoints() } >Clear</button>
                <button  id='geo_btn_geoload'  key={'mp1b6' + c_key} className="btn btn-danger btn-sm ctrlbtn" title ="Delete Mission from Unit" type="button" onClick={ (e) => this.fn_loadWayPointsFromFile() } >Load</button>
                <button  id='geo_btn_applyall'  key={'mp1b7' + c_key} className="btn btn-success btn-sm ctrlbtn" title ="Apply settings to all mission items" type="button" onClick={ (e) => this.fn_applyToAll() } >Apply All</button>
                <button  id='geo_btn_cloud_save'  key={'mp1b8' + c_key} className="btn btn-info btn-sm ctrlbtn" title ="Save Mission to Cloud Storage" type="button" onClick={ (e) => this.fn_saveMissionToCloud() } >Cloud Save</button>
                <button  id='geo_btn_cloud_list'  key={'mp1b9' + c_key} className="btn btn-info btn-sm ctrlbtn" title ="List Missions from Cloud Storage" type="button" onClick={ (e) => this.fn_listMissionsFromCloud() } >List Cloud</button>
                <button  id='geo_btn_cloud_load'  key={'mp1b10' + c_key} className="btn btn-info btn-sm ctrlbtn" title ="Load Mission from Cloud Storage" type="button" onClick={ (e) => this.fn_loadMissionFromCloud() } >Cloud Load</button>
                {v_saveAsTask}
            </div>
        );
    }
}