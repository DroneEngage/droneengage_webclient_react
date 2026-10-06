import React from 'react';
import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages';
import * as js_common from '../../../js/helpers/js_common.js';
import * as js_session from '../../../js/state/session.js';
import { js_mapmission_planmanager } from '../../../js/plan/js_mapmissionPlanManager.js';
import {EVENTS as js_event} from '../../../js/events/js_eventList.js'
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js';
import {EventBridge} from '../../../js/hooks/EventBridge.jsx'
import { js_leafletmap } from '../../../js/maps/js_leafletmap.js';
import { ClssSinglePlanContainer } from './jsc_ctrl_single_plan_container.jsx';
import { setSelectedMissionFilePathToRead } from '../../../js/app/js_main.js';
import ClssFence_Shape_Control from '../fence/jsc_fence_shape_control.jsx';
import { js_operation } from '../../../js/plan/js_operation.js';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { fn_opFenceFromShape, fn_opFencePathStyle } from '../../../js/plan/js_op_fence.js';
import { fn_classFromAndruav, fn_isStaticUnit } from '../../../js/core/mission/vehicleClass';

const CONST_FENCE_TAB_ID = 'fences';

export default class ClssMission_Container extends React.Component {
    constructor() {
        super();
        // TASK-P6-01 — the workspace/classic switch remounts this
        // control; seed the tab list from the plans the manager
        // already holds so a remount never drops tabs
        const c_seededPlans = js_mapmission_planmanager.fn_getPlans().slice();
        let c_seededActive = js_mapmission_planmanager.fn_getCurrentMission();
        if (c_seededPlans.length > 0 && c_seededPlans.includes(c_seededActive) === false) {
            // the manager lost its active plan (or never had one): point
            // it at the first tab, as fn_onOperationUpdated does
            js_mapmission_planmanager.fn_setCurrentMission(c_seededPlans[0].m_id);
            c_seededActive = js_mapmission_planmanager.fn_getCurrentMission();
        }
        this.state = {
            m_update: 0,
            p_plans: c_seededPlans,
            // fences live on the plan manager like the plans do - a remount
            // must not drop shapes that are still drawn on the map
            p_fences: js_mapmission_planmanager.fn_getFences().slice(),
            // EE_onSocketStatus only fires on a status CHANGE, so a remounted
            // panel cannot wait for it: seed from the socket's live status
            is_connected: js_session.fn_getAndruavWS()?.getSocketStatus() === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED
        };

        // active tab is either a mission plan id, or CONST_FENCE_TAB_ID for the shared fence editor
        this.m_active_id = c_seededPlans.includes(c_seededActive)
            ? c_seededActive.m_id
            : 0;
        
        this.mission_file_ref = React.createRef();

        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription.
    }

    componentDidMount() {
        this.m_flag_mounted = true;

        // Missions and fences now live in one combined list: enable all draw
        // tools together instead of gating them behind separate tabs.
        this.fn_applyDrawTools();
        js_leafletmap.fn_enableDrawLine(true);
        js_leafletmap.fn_enableDrawCircle(true);
        js_leafletmap.fn_enableDrawPolygon(true);
        js_leafletmap.fn_enableDrawRectangle(true);

        this.setState({ m_update: 1 });
    }

    /**
     * SU-05 — the waypoint-marker draw tool follows the current tab's unit:
     * a tab bound to a static (FC-less) unit has no nav tools — its
     * missions are built in the operation panel's sensor editor instead.
     * Fence shapes stay enabled (they are not flight items).
     */
    fn_applyDrawTools() {
        js_leafletmap.fn_enableDrawMarker(this.fn_currentTabIsStatic() !== true);
    }

    /** true when the current plan tab is bound to a static unit */
    fn_currentTabIsStatic() {
        const c_plan = js_mapmission_planmanager.fn_getCurrentMission();
        if (c_plan === null || c_plan === undefined) return false;
        const c_unit = (c_plan.m_selectedUnit !== null && c_plan.m_selectedUnit !== undefined && c_plan.m_selectedUnit !== 0)
            ? js_session.fn_getAndruavUnitList().fn_getUnit(c_plan.m_selectedUnit)
            : null;
        if (fn_isStaticUnit(c_unit) === true) return true;
        // an unmapped type binds through the tab's class pick (op panel);
        // the pick wins over the auto class there - same precedence here,
        // so the map tools and the panel's static gating never disagree
        const c_auto = (c_unit !== null && c_unit !== undefined)
            ? fn_classFromAndruav(c_unit.m_VehicleType).vehicle : undefined;
        return (c_plan.m_vehicleClass ?? c_auto) === 'static';
    }

    fn_handleFileChange(e) {
        setSelectedMissionFilePathToRead(this.mission_file_ref.current.files);
    }

    fn_onSocketStatus(p_params) {
        if (p_params.status === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED) {
            this.setState({ is_connected: true });
        } else {
            this.setState({ is_connected: false });
        }
    }

    fn_onPlanToggle(p_params) {

        const c_mission = p_params.p_mission;

        if (p_params.p_switch_next) {
            // switch to next mission
            js_mapmission_planmanager.fn_activateNextMission(c_mission.m_id);
            this.m_active_id = c_mission.m_id;
        } else {
            // make this the current mission
            js_mapmission_planmanager.fn_setCurrentMission(c_mission.m_id);
            this.m_active_id = c_mission.m_id;
        }

        this.fn_applyDrawTools();   // SU-05: nav tools follow the tab's unit

        if (this.m_flag_mounted === false)return;
        this.setState({ m_update: this.state.m_update + 1 });
    }

    fn_onShapeCreated(p_shape) {
        js_common.fn_console_log("fn_onShapeCreated: " + p_shape);

        if (p_shape.pm.m_shape_type !== 'Marker') {
            // A fence shape was drawn: add it to the combined list and select it.
            js_mapmission_planmanager.fn_addFence(p_shape);
            // the workspace treats the drawn shape as the operation
            // fence's editable geometry from the start — no staging step
            if (js_opMapEditor.fn_isActive() === true) this.fn_autoAdoptOpFence(p_shape);
            this.setState({ p_fences: js_mapmission_planmanager.fn_getFences().slice() });
            this.m_active_id = CONST_FENCE_TAB_ID;
            return;
        }

        if (this.fn_currentTabIsStatic() === true) {
            // SU-05 — the draw control may still be on from a previous tab:
            // a waypoint on a static tab is dropped, never added to a plan
            js_leafletmap.fn_hideItem(p_shape);
            return;
        }

        let v_mission = js_mapmission_planmanager.fn_getCurrentMission();
        if (v_mission === null || v_mission === undefined) {
            // no role tab exists yet — drawing a waypoint creates one so
            // the marker joins a mission instead of staying a loose icon
            this.fn_addNewPathPlan();
            v_mission = js_mapmission_planmanager.fn_getCurrentMission();
            if (v_mission === null || v_mission === undefined) {
                js_leafletmap.fn_hideItem(p_shape);
                return;
            }
        }
        v_mission.fn_addMarker(p_shape);
    }

    /**
     * Workspace only: adopt a just-drawn fence shape into op.fences at
     * once (the same defaults the fence card's fn_init applies). The
     * shape stays on the map as the fence's classic editing surface —
     * linked through m_opFenceId — and m_opFenceDocSig records the
     * stored fence so the op map editor knows the shape already
     * represents it (fn_shapeBacksFence) instead of doubling it.
     */
    fn_autoAdoptOpFence(p_shape) {
        if (p_shape.m_geofenceInfo == null) {
            p_shape.m_geofenceInfo = {
                m_geoFenceName: ('fence_' + js_common.fn_generateRandomString(4)),
                m_valid: false,
                m_shouldKeepOutside: false,
                m_deleted: false,
            };
        }
        const c_fence = fn_opFenceFromShape(p_shape);
        if (c_fence === null) return;
        const c_res = js_operation.fn_upsertFence(c_fence, p_shape.m_opFenceId);
        if (c_res.ok === true) {
            p_shape.m_opFenceId = c_res.fence.id;
            p_shape.m_opFenceDocSig = JSON.stringify(c_res.fence);
            // the shape IS the fence's rendering (the op projection is
            // suppressed for it) — wear the op fence style so it looks
            // identical to a workspace-drawn fence, not a staged shape
            p_shape.setStyle(fn_opFencePathStyle(c_res.fence));
        }
    }

    fn_onFenceTabClick(p_shape) {
        this.m_active_id = CONST_FENCE_TAB_ID;
        js_eventEmitter.fn_dispatch(js_event.EE_onShapeSelected, p_shape);
        if (this.m_flag_mounted === false) return;
        this.setState({ m_update: this.state.m_update + 1 });
    }


    /**
     * 
     * @param {*} me 
     * @param {*} p_event 
     *      p_event
            { 
                latlng: { lat, lng}
                target: shape
            }
    */
    fn_onShapeSelected(p_event) {
        // A fence shape was selected directly on the map (not via the sidebar
        // tab list): switch the active tab to Fences so its editor becomes visible.
        if (p_event == null || p_event.pm == null) return;
        if (p_event.pm.m_shape_type === 'Marker') return;

        this.m_active_id = CONST_FENCE_TAB_ID;
        if (this.m_flag_mounted === false) return;
        this.setState({ m_update: this.state.m_update + 1 });
    }

    fn_onShapeEdited(p_shape) {
        if (p_shape.m_main_de_mission == null) return; // geo fence not mission
        p_shape.m_main_de_mission.fn_updatePath(true);
    }

    fn_onShapeDeleted(p_shape) {
        if (p_shape === null || p_shape === undefined ) return ;
        if (p_shape.m_main_de_mission == null) {
            // a fence shape was removed: drop it from the combined list.
            js_mapmission_planmanager.fn_removeFence(p_shape);
            this.setState({ p_fences: js_mapmission_planmanager.fn_getFences().slice() });
            return;
        }
        p_shape.m_main_de_mission.fn_deleteMe(p_shape.id);
    }

    /**
     * (+) — a new plan tab is a new ROLE of the operation: the missions of
     * another drone, flown in parallel. It gets a role name no other tab
     * or operation role uses.
     */
    fn_addNewPathPlan(e) {
        let v_missionPlan = js_mapmission_planmanager.fn_createNewMission(js_operation.fn_roles());
        js_mapmission_planmanager.fn_setCurrentMission(v_missionPlan.m_id);
        this.m_active_id = v_missionPlan.m_id;
        this.fn_applyDrawTools();
        this.setState({ p_plans: [...this.state.p_plans, v_missionPlan] });
    }

    /**
     * A tab's unit pick (its header's Drone dropdown): recorded on the plan
     * so the map tools and the op panel both see the binding (SU-05).
     */
    fn_onPlanUnitSelected(p_plan, p_partyID) {
        p_plan.m_selectedUnit = p_partyID;
        this.fn_applyDrawTools();
    }

    /**
     * The operation changed (loaded, merged, edited): every role of it must
     * have a tab. A role without one takes over an empty tab whose role is
     * not part of the operation, else a new tab is created for it.
     */
    fn_onOperationUpdated() {
        this.fn_applyDrawTools();   // SU-05: an op change or class pick can re-bind the tab
        const c_roles = js_operation.fn_roles();
        const c_new = [];
        for (const c_role of c_roles) {
            if (js_mapmission_planmanager.fn_getPlanByRole(c_role) !== null) continue;
            let v_plan = js_mapmission_planmanager.fn_getPlans().find((p) =>
                !c_roles.includes(p.m_role) && p.m_all_mission_items_shaps.length === 0);
            if (v_plan === undefined) {
                v_plan = js_mapmission_planmanager.fn_createNewMission(c_roles);
                c_new.push(v_plan);
            }
            v_plan.m_role = c_role;
            v_plan.m_opMission = '';
            v_plan.m_opMissionSig = null;
            v_plan.m_opMissionDocSig = null;
        }
        if (js_mapmission_planmanager.fn_getCurrentMission() === null && js_mapmission_planmanager.fn_getPlans().length > 0) {
            const c_first = js_mapmission_planmanager.fn_getPlans()[0];
            js_mapmission_planmanager.fn_setCurrentMission(c_first.m_id);
            this.m_active_id = c_first.m_id;
        }
        if (this.m_flag_mounted === false) return;
        this.setState({ p_plans: [...this.state.p_plans, ...c_new], m_update: this.state.m_update + 1 });
    }




    componentWillUnmount() {
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.
    }

    // Add this method to handle the tab switch event
    handleTabSwitch = (planId) => {
            //this.m_active_id = planId;
            this.setState({}); //force re-render
            console.log(`Tab switched to plan ID: ${planId}`);
            // Perform any other actions you need here
    };
        
    render() {

        let item = [];
        let item_header = [];
        let item_details = [];

        let v_mission1 = js_mapmission_planmanager.fn_getCurrentMission();

        if (this.state.is_connected && this.state.p_plans && this.state.p_plans.length > 0) {
            this.state.p_plans.forEach((v_plan) => {
                
                const c_id = v_plan.m_id;
                const c_active = c_id === this.m_active_id;
                const targetTabId = "#mstpd_" + c_id; // Add this line to create the target tab ID
    
                item_header.push(
                    <li key={"mstpt" + c_id} className="nav-item">
                        <a
                            className={`nav-link ${c_active ? 'active' : ''}`}
                            data-bs-toggle="tab"
                            data-bs-target={targetTabId} // Add this line
                            href={targetTabId}
                            onClick={() => this.handleTabSwitch(c_id)} // Add this line
                        >
                            <i className="bi bi-geo-alt-fill location-icon" style={{ color: v_plan.m_pathColor }}></i>
                            <span className={c_active ? 'animate_iteration_3s blink_warning' : 'txt-theme-aware'}>
                                {`${v_plan.m_role} (${(v_plan.fn_getMissionDistance() / 1000.0).toFixed(1)} km)`}
                            </span>
                        </a>
                    </li>
                );
    
                item_details.push(
                    <div
                        key={"mstpd" + c_id}
                        id={"mstpd_" + c_id}
                        className={`tab-pane fade ${c_active ? 'show active' : ''}`}
                    >
                        <ClssSinglePlanContainer
                            key={'umc' + v_plan.m_id}
                            p_missionPlan={v_plan}
                            p_isCurrent={v_plan.m_id === v_mission1.m_id}
                            p_hideVerify={this.props.p_hideVerify}
                            onSelectUnit={(partyID) => this.fn_onPlanUnitSelected(v_plan, partyID)}
                        />
                    </div>
                );
            });
        }

        // Single shared tab for all fence shapes (fences don't need their own
        // container per-shape; the fence editor already reacts to selection).
        {
            const c_fenceActive = this.m_active_id === CONST_FENCE_TAB_ID;
            const c_fenceCount = this.state.p_fences.length;

            item_header.push(
                <li key="mstpt_fences" className="nav-item">
                    <a
                        className={`nav-link ${c_fenceActive ? 'active' : ''}`}
                        data-bs-toggle="tab"
                        data-bs-target="#mstpd_fences"
                        href="#mstpd_fences"
                        onClick={() => this.fn_onFenceTabClick(this.state.p_fences[0])}
                    >
                        <i className="bi bi-hexagon location-icon"></i>
                        <span className={c_fenceActive ? 'animate_iteration_3s blink_warning' : 'txt-theme-aware'}>
                            {`Fences (${c_fenceCount})`}
                        </span>
                    </a>
                </li>
            );

            item_details.push(
                <div
                    key="mstpd_fences"
                    id="mstpd_fences"
                    className={`tab-pane fade ${c_fenceActive ? 'show active' : ''}`}
                >
                    {c_fenceCount === 0 ? (
                        <p className="txt-theme-aware">Draw a shape on the map to add a fence.</p>
                    ) : (
                        <ul className="nav nav-pills css_margin_top_small">
                            {this.state.p_fences.map((v_fence, idx) => (
                                <li key={'fence' + idx} className="nav-item">
                                    <a
                                        className="nav-link"
                                        href="#"
                                        onClick={(e) => { e.preventDefault(); this.fn_onFenceTabClick(v_fence); }}
                                    >
                                        {(v_fence.m_geofenceInfo && v_fence.m_geofenceInfo.m_geoFenceName) || `${v_fence.pm.m_shape_type} ${idx + 1}`}
                                    </a>
                                </li>
                            ))}
                        </ul>
                    )}
                    <ClssFence_Shape_Control />
                </div>
            );
        }

        item.push(
            <ul key="unit_header_div" className="nav nav-tabs">
                {item_header}
            </ul>
        );

        item.push(
            <div key="unit_details_div" className="tab-content">
                {item_details}
            </div>
        );

        // Fences are edited locally on the map and don't require a connected
        // unit, so their tab/content must render regardless of is_connected.
        // Only mission-specific controls (file upload, add-mission button)
        // stay gated behind a live connection.
        let v_ctrl = [];

        v_ctrl.push(
            <div key="fsc" className="width_100">
                {this.state.is_connected && (
                    <React.Fragment>
                        {/* the v1 "Global Mission File" loader is classic-planner
                         *  only — the workspace loads .deop through its own
                         *  Save/Load toolbar */}
                        {this.props.p_workspace !== true && (
                        <div className="row width_100 margin_zero css_margin_top_small">
                            <div className="col-12">
                                <div className="form-inline">
                                    <div className="form-group">
                                        <label htmlFor="btn_filesWP" className="user-select-none txt-theme-aware mt-2">
                                            <small>Global Mission File</small>
                                        </label>
                                        <input
                                            type="file"
                                            id="btn_filesWP"
                                            name="file"
                                            accept=".de,.deop"
                                            className="form-control input-xs input-sm css_margin_left_5 line-height-normal"
                                            ref={this.mission_file_ref}
                                            onChange={(e) => this.fn_handleFileChange(e)}
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                        )}
                        <div className="row margin_zero">
                            <div className="col-11 text-warning">
                                <p>Add a role - another drone flying in parallel (draw a shape on the map to add a Fence)</p>
                            </div>
                            <div className="col-1">
                                <button className="btn-primary btn-sm float-left" title="Add a role: a new tab for another drone's missions in the same operation" onClick={(e) => this.fn_addNewPathPlan(e)}>
                                    +
                                </button>
                            </div>
                        </div>
                    </React.Fragment>
                )}
                <div className="row margin_zero width_100">
                    {item}
                </div>
            </div>
        );

        return (
            <div key="ClssCMissionsContainer" className="width_100">
                <EventBridge eventName={js_event.EE_onSocketStatus} onEvent={(p_params) => this.fn_onSocketStatus(p_params)} />
                <EventBridge eventName={js_event.EE_onPlanToggle} onEvent={(p_params) => this.fn_onPlanToggle(p_params)} />
                <EventBridge eventName={js_event.EE_operationUpdated} onEvent={() => this.fn_onOperationUpdated()} />
                <EventBridge eventName={js_event.EE_onShapeCreated} onEvent={(p_shape) => this.fn_onShapeCreated(p_shape)} />
                <EventBridge eventName={js_event.EE_onShapeSelected} onEvent={(p_event) => this.fn_onShapeSelected(p_event)} />
                <EventBridge eventName={js_event.EE_onShapeEdited} onEvent={(p_shape) => this.fn_onShapeEdited(p_shape)} />
                <EventBridge eventName={js_event.EE_onShapeDeleted} onEvent={(p_shape) => this.fn_onShapeDeleted(p_shape)} />
                {v_ctrl}
            </div>
        );
    }
};

