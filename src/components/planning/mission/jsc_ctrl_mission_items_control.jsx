import React from 'react';
import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages';
import * as js_common from '../../../js/helpers/js_common.js';
import * as js_session from '../../../js/state/session.js';
import { js_mapmission_planmanager } from '../../../js/plan/js_mapmissionPlanManager.js';
import {EVENTS as js_event} from '../../../js/events/js_eventList.js'
import {EventBridge} from '../../../js/hooks/EventBridge.jsx'
import { js_leafletmap } from '../../../js/maps/js_leafletmap.js';
import { ClssSinglePlanContainer } from './jsc_ctrl_single_plan_container.jsx';
import { js_operation } from '../../../js/plan/js_operation.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { fn_opFenceFromShape } from '../../../js/plan/js_op_fence.js';
import { fn_classFromAndruav, fn_isStaticUnit } from '../../../js/core/mission/vehicleClass';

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
            // EE_onSocketStatus only fires on a status CHANGE, so a remounted
            // panel cannot wait for it: seed from the socket's live status
            is_connected: js_session.fn_getAndruavWS()?.getSocketStatus() === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED
        };

        // active tab is a mission plan id (the V1 Fences tab is retired —
        // drawn shapes auto-adopt into op.fences, edited via the map menu)
        this.m_active_id = c_seededPlans.includes(c_seededActive)
            ? c_seededActive.m_id
            : 0;

        // op roles whose tab the operator closed live on the plan manager
        // (fn_closedRoles) — shared with the op panel's detach path and
        // surviving panel remounts
        
        this.m_flag_mounted = false;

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
            // A fence shape was drawn: register it (the shape backs the
            // op fence's suppression check) and adopt it into op.fences
            // at once — the V1 Fences tab is gone, the shape stays as the
            // fence's editable map surface.
            js_mapmission_planmanager.fn_addFence(p_shape);
            if (js_opMapEditor.fn_isActive() === true) this.fn_autoAdoptOpFence(p_shape);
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
     * The tab's × : closes the plan tab only. When the tab's role is part
     * of the operation it is remembered as "closed" — the role and its
     * mission library stay in the document untouched (compiled and
     * deployed as before); the restore chip on the + row re-opens it.
     * The tab's drawn waypoints are not part of the document and go with
     * the tab, so closing one that holds any asks first.
     */
    fn_removePlanTab(p_plan) {
        const c_drawn = p_plan.m_all_mission_items_shaps?.length ?? 0;
        if (c_drawn === 0) {
            this.fn_closePlanTab(p_plan);
            return;
        }
        fn_do_modal_confirmation('Close Tab',
            `Close tab '${p_plan.m_role}'? Its ${c_drawn} drawn waypoint(s) are removed from the map. Missions already added to the operation are kept.`,
            (p_ok) => { if (p_ok === true) this.fn_closePlanTab(p_plan); },
            'YES', 'bg-warning txt-theme-aware');
    }

    fn_closePlanTab(p_plan) {
        const c_role = p_plan.m_role;
        if (js_operation.fn_roles().includes(c_role)) {
            js_mapmission_planmanager.fn_closeRole(c_role);
        }
        js_mapmission_planmanager.fn_deleteMission(p_plan.m_id);
        const c_left = this.state.p_plans.filter((p) => p.m_id !== p_plan.m_id);
        if (this.m_active_id === p_plan.m_id) {
            this.m_active_id = c_left.length > 0 ? c_left[0].m_id : 0;
            if (c_left.length > 0) {
                js_mapmission_planmanager.fn_setCurrentMission(c_left[0].m_id);
            }
        }
        this.fn_applyDrawTools();
        this.setState({ p_plans: c_left, m_update: this.state.m_update + 1 });
    }

    /**
     * Re-open a closed role's tab: clear the closed mark and let the
     * op-update path rebuild the tab for the role still in the document
     * (it takes over an empty unattached tab when one exists).
     */
    fn_restoreRoleTab(p_role) {
        js_mapmission_planmanager.fn_openRole(p_role);
        this.fn_onOperationUpdated();
        this.setState({ m_update: this.state.m_update + 1 });
    }

    /**
     * Workspace only: adopt a just-drawn fence shape into op.fences at
     * once (the same defaults the fence card's fn_init applies). The
     * drawn shape is scaffolding from then on: it leaves the map and the
     * op map editor's projection is the fence's only layer, so an edit,
     * undo or Reset can never leave a stale twin behind.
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
            js_mapmission_planmanager.fn_removeFence(p_shape);
            js_leafletmap.fn_hideItem(p_shape);
        }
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
        // A fence shape was selected on the map: open its V2 actions menu
        // (the V1 Fences tab is gone — only op-fence editing remains).
        if (p_event == null || p_event.pm == null) return;
        if (p_event.pm.m_shape_type === 'Marker') return;
        if (typeof p_event.m_opFenceId === 'string' && p_event.m_opFenceId !== '') {
            js_opMapEditor.fn_openFenceMenu(p_event.m_opFenceId);
        }
    }

    fn_onShapeEdited(p_shape) {
        if (p_shape.m_main_de_mission == null) return; // geo fence not mission
        p_shape.m_main_de_mission.fn_updatePath(true);
    }

    fn_onShapeDeleted(p_shape) {
        if (p_shape === null || p_shape === undefined ) return ;
        if (p_shape.m_main_de_mission == null) {
            // a fence shape was removed: drop it from the backing list.
            js_mapmission_planmanager.fn_removeFence(p_shape);
            return;
        }
        p_shape.m_main_de_mission.fn_deleteMe(p_shape.id);
    }

    /**
     * (+) — a new plan tab is a new ROLE of the operation: the missions of
     * another drone, flown in parallel. It gets a role name no other tab
     * or operation role uses.
     */
    fn_addNewPathPlan() {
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
        js_mapmission_planmanager.fn_syncClosedRoles(js_operation.m_operation?.op ?? null, c_roles);
        const c_new = [];
        for (const c_role of c_roles) {
            // a closed tab stays closed — the role is still in the op
            if (js_mapmission_planmanager.fn_closedRoles().has(c_role)) continue;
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
                            <span
                                className="ms-1 text-danger cursor_hand"
                                data-role="tab-remove"
                                title={`close tab '${v_plan.m_role}' — the role and its missions stay in the operation (restore from the + row)`}
                                onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    this.fn_removePlanTab(v_plan);
                                }}
                            >×</span>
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
                            p_isCurrent={v_plan.m_id === v_mission1?.m_id}
                            onSelectUnit={(partyID) => this.fn_onPlanUnitSelected(v_plan, partyID)}
                        />
                    </div>
                );
            });
        }

        // The V1 "Fences" tab is retired — drawn fence shapes auto-adopt
        // into op.fences (V2): edited via the map fence menu and the Map
        // panel's fence strip, listed in the Op panel's op-fences rows.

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

        let v_ctrl = [];

        v_ctrl.push(
            <div key="fsc" className="width_100">
                {this.state.is_connected && (
                    <React.Fragment>
                        <div className="row margin_zero">
                            <div className="col-11 text-warning">
                                <p>Add a role - another drone flying in parallel</p>
                            </div>
                            <div className="col-1">
                                <button className="btn-primary btn-sm float-left" title="Add a role: a new tab for another drone's missions in the same operation" onClick={(e) => this.fn_addNewPathPlan(e)}>
                                    +
                                </button>
                            </div>
                            {/* closed role tabs — the roles stayed in the
                             *  operation, a click re-opens the tab */}
                            {[...js_mapmission_planmanager.fn_closedRoles()]
                                .filter((r) => js_operation.fn_roles().includes(r))
                                .map((r) => (
                                    <button key={'rt' + r} type="button"
                                        className="btn btn-outline-info btn-sm py-0 ms-1"
                                        data-role="tab-restore" data-tab={r}
                                        title={`restore tab '${r}' — the role and its missions stayed in the operation`}
                                        onClick={() => this.fn_restoreRoleTab(r)}>
                                        + {r}
                                    </button>))}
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

