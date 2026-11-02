import { v_colorDrawPathes } from '../config/assets.js';
import { ClssAndruavMissionPlan } from './js_plan_mission.js';

/**
 * Manages and contains all ClssAndruavMissionPlan instances for all units.
 */
class ClssAndruavMissionPlanManager {
    constructor() {
        // Initialize an object to hold mission plans indexed by their IDs
        this.m_missionPlans = {};
        // Store the currently active mission plan
        this.m_activePlan = null;
        // Counter to track the number of missions created
        this.m_missionCounter = 1;
        // Drawn geofence shapes (Leaflet layers). They outlive the mission
        // panel - the workspace/classic switch remounts it, so the panel
        // seeds its fence tab from here like it seeds p_plans above.
        this.m_fenceShapes = [];
        // op roles with no tab on purpose: the operator closed or detached
        // them — they stay in the operation document, fn_onOperationUpdated
        // just skips auto-creating a tab (restore clears the mark)
        this.m_closedRoles = new Set();
        this.m_closedRolesOp = null;    // the op name the marks belong to
    }

    /** mark an op role as tab-less on purpose (closed/detached) */
    fn_closeRole(p_role) { this.m_closedRoles.add(p_role); }
    /** clear the mark — the role may hold a tab again */
    fn_openRole(p_role) { this.m_closedRoles.delete(p_role); }
    /** op roles currently marked tab-less */
    fn_closedRoles() { return this.m_closedRoles; }
    /**
     * Closed marks belong to one operation: forget them all when another
     * operation is open, and any whose role left the document.
     */
    fn_syncClosedRoles(p_opName, p_roles) {
        if (p_opName !== this.m_closedRolesOp) this.m_closedRoles.clear();
        this.m_closedRolesOp = p_opName;
        for (const c_role of [...this.m_closedRoles]) {
            if (!p_roles.includes(c_role)) this.m_closedRoles.delete(c_role);
        }
    }

    /**
     * Singleton instance retrieval method.
     * @returns {ClssAndruavMissionPlanManager} The single instance of the manager.
     */
    static getInstance() {
        if (!ClssAndruavMissionPlanManager.instance) {
            // Create a new instance if it doesn't exist
            ClssAndruavMissionPlanManager.instance = new ClssAndruavMissionPlanManager();
        }
        return ClssAndruavMissionPlanManager.instance;
    }

    /**
     * Creates a new mission plan (one role of the operation).
     * @param {string[]} [p_takenRoles] role names already used elsewhere
     *        (the operation's roles) - the new plan gets a free one
     * @returns {ClssAndruavMissionPlan} The newly created mission plan.
     */
    fn_createNewMission(p_takenRoles) {
        // Determine the initial color for the mission path from globals
        const c_initColor = v_colorDrawPathes[this.m_missionCounter % v_colorDrawPathes.length];

        // Create a new mission plan instance
        let v_missionPlan = new ClssAndruavMissionPlan(this.m_missionCounter, c_initColor);
        v_missionPlan.m_role = this.fn_freeRoleName(this.m_missionCounter, p_takenRoles);

        // Store the new mission plan in the manager
        this.m_missionPlans[this.m_missionCounter] = v_missionPlan;

        // Increment the mission counter for the next creation
        this.m_missionCounter += 1;

        return v_missionPlan;
    }

    /**
     * Deletes a mission plan by its ID.
     * @param {number} v_id2 - The ID of the mission plan to delete.
     */
    fn_deleteMission(v_id2) {
        // Check if the mission plan exists
        if (!this.m_missionPlans.hasOwnProperty(v_id2)) {
            return; // Exit if it does not exist
        }

        // Get the mission plan to delete
        let v_missionPlan = this.m_missionPlans[v_id2];
        // Call the delete method on the mission plan to clean up resources
        v_missionPlan.fn_deleteAll();
        // Remove the mission plan from the manager — and the current
        // pointer when it was the deleted tab
        delete this.m_missionPlans[v_id2];
        if (this.m_activePlan === v_missionPlan) this.m_activePlan = null;
    }

    /** plans in creation order */
    fn_getPlans() {
        return Object.values(this.m_missionPlans);
    }

    /** drawn geofence shapes in creation order */
    fn_getFences() {
        return this.m_fenceShapes;
    }

    fn_addFence(p_shape) {
        if (this.m_fenceShapes.includes(p_shape)) return;
        this.m_fenceShapes.push(p_shape);
    }

    fn_removeFence(p_shape) {
        const c_i = this.m_fenceShapes.indexOf(p_shape);
        if (c_i !== -1) this.m_fenceShapes.splice(c_i, 1);
    }

    /** the plan (tab) bound to a role, or null */
    fn_getPlanByRole(p_role) {
        return this.fn_getPlans().find((p) => p.m_role === p_role) ?? null;
    }

    /**
     * Default role name for a new plan: 'solo' for the first one, then
     * role_<n> - never one a plan or p_takenRoles already uses.
     */
    fn_freeRoleName(p_n, p_takenRoles) {
        const c_taken = new Set([...(p_takenRoles ?? []), ...this.fn_getPlans().map((p) => p.m_role)]);
        if (!c_taken.has('solo')) return 'solo';
        let n = p_n;
        while (c_taken.has('role_' + n)) n += 1;
        return 'role_' + n;
    }

    /**
     * Gets the currently active mission plan.
     * @returns {ClssAndruavMissionPlan|null} The active mission plan or null if none.
     */
    fn_getCurrentMission() {
        return this.m_activePlan;
    }


    fn_activateMissionItem(p_mission_item_id, direction) {
        let v_missionPlan = js_mapmission_planmanager.fn_getCurrentMission();
        if (v_missionPlan === null) return;
        return v_missionPlan.fn_activateMissionItem(p_mission_item_id, direction);
    }

    /**
     * Activates the next plan based on the provided ID.
     * @param {number} v_id2 - The ID of the current plan.
     * @returns {ClssAndruavMissionPlan|null} The next plan or null if none.
     */
    fn_activateNextMission(v_id2) {
        const c_mission_keys = Object.keys(this.m_missionPlans);

        // Check if there are any mission plans
        if (!c_mission_keys.length) {
            return null; // Exit if there are none
        }

        const currentIndex = c_mission_keys.indexOf(String(v_id2));

        if (currentIndex === -1) {
            return null; // v_id2 not found
        }

        const nextIndex = (currentIndex + 1) % c_mission_keys.length;
        const nextMissionId = c_mission_keys[nextIndex];
        const nextMission = this.m_missionPlans[nextMissionId];

        this.fn_setCurrentMission(nextMission.m_id);
        return nextMission;

    }

    /**
     * Sets the current active mission plan.
     * @param {number} v_id1 - The ID of the mission plan to activate.
     */
    fn_setCurrentMission(v_id1) {
        // Check if the mission plan exists
        if (!this.m_missionPlans.hasOwnProperty(v_id1)) {
            return; // Exit if it does not exist
        }

        // If there is an active mission plan, unhighlight it
        if (this.m_activePlan) {
            this.m_activePlan.fn_highlight(false);
        }

        // Set the new active mission plan
        this.m_activePlan = this.m_missionPlans[v_id1];
        // Highlight the new active mission plan
        this.m_activePlan.fn_highlight(true);
    }

    /**
     * Displays all markers on the provided map.
     * @param {Object} v_map1 - The map object to show markers on.
     */
    fn_showAllMarkers(v_map1) {
        // Get all mission plans and show their markers on the map
        let v_missionPlans = Object.values(this.m_missionPlans);
        v_missionPlans.forEach(x => x.fn_showMarkers(v_map1));
    }
}

// Export a singleton instance of the manager
export var js_mapmission_planmanager = ClssAndruavMissionPlanManager.getInstance();