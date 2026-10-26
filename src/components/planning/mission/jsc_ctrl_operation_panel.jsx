//TODO:MHefny needs translation.
            
import React from 'react';
import * as js_session from '../../../js/state/session.js';
import * as js_andruavUnit from '../../../js/model/js_andruavUnit.js'
import * as js_helpers from '../../../js/helpers/js_helpers.js'
import { EVENTS as js_event } from '../../../js/events/js_eventList.js'
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js'
import { EventBridge } from '../../../js/hooks/EventBridge.jsx'
import {
    fn_do_modal_alert,
    fn_do_modal_confirmation,
    fn_do_modal_cloud_missions,
    fn_do_modal_apply_all,
    fn_do_modal_class_pick,
    fn_do_modal_prompt,
} from '../../../js/app/js_main.js'
import { js_operation } from '../../../js/plan/js_operation.js'
import { js_opVerify } from '../../../js/plan/js_opVerify.js'
import '../../../js/plan/js_op_fence_view.js'   // TASK-P4A-12 — draws op.fences on the map
import '../../../js/plan/js_op_alloc_view.js'   // TASK-P4B-05 — draws assigned alloc sectors on the map
import { js_allocCoord } from '../../../js/fleet/js_allocCoord.js'
import { js_mapmission_planmanager } from '../../../js/plan/js_mapmissionPlanManager.js'
import { fn_classFromAndruav, fn_isStaticUnit } from '../../../js/core/mission/vehicleClass'
import { fn_dePilotBlocksPlan } from '../../../js/core/mission/dePilot'
import { fn_missionIsSensor } from '../../../js/core/mission/validate'
import {
    fn_checkParams, fn_registryFromStub, fn_registryFromUnitCaps,
} from '../../../js/core/mission/capRegistry'
import { ClssCapParamForm } from '../v2/jsc_cap_param_form.jsx'
import { ClssSensorMissionEditor } from './jsc_ctrl_sensor_mission_editor.jsx'
import { ClssTemplatePreview } from './jsc_ctrl_template_preview.jsx'
import { ClssVerifyFindings } from './jsc_ctrl_verify_findings.jsx'
import i18n from '../../../js/i18n.js'
import { fn_exportPlanV1 } from '../../../js/core/mission/exportV1'
import { fn_opHash, fn_packageWire } from '../../../js/core/mission/packageHash'
import { AndruavClientFacade } from '../../../js/protocol/server_comm/js_andruav_facade.js'
import { subscribeUnitField } from '../../../js/store/unitStore.js'
import { fn_fcWayPointsToPlanItems } from '../../../js/plan/js_plan_fc_import.js'
import { fn_wpReadButtonView } from '../../../js/services/waypoint/waypointReadStatus.js'
import { js_dialogs } from '../../../js/app/dialogService.js'

// "Read FC" watches the shared per-unit read status (waypointReadStatus):
// its own 10 s inactivity watchdog decides 'no mission', not a fixed timer.

/**
 * TASK-09 — minimal de.operation/2 panel for the planning page.
 * Mounted in jsc_ctrl_single_plan_header when CONST_EXPERIMENTAL_FEATURES_ENABLED;
 * it replaces the v1 ClssSingleMissionControlBar there.
 *
 * props:
 *   p_mission         — the on-map ClssAndruavMissionPlan
 *   m_selected_unit   — partyID of the header's selected unit
 *
 * All op state lives in the js_operation singleton; this component only
 * re-renders it (m_update bump after each action). Compile binds the
 * selected unit's Andruav VEHICLE_* type to a v2 class via
 * fn_classFromAndruav; unknown units fall back to a modal like
 * fn_uploadMission.
 */
// the save reply did not confirm kind 'de_operation' (P1F-01/02): an outdated
// comm server drops kind (-> stored as a v1 plan), an outdated storage server
// may store it but not echo it - either way the result is unknown
const C_KIND_UNCONFIRMED_MSG =
    'Saved, but the server did not confirm it was stored as an operation - it may have been ' +
    'filed as a v1 plan. Restart droneengage_server and droneengage_storage_server on the ' +
    'current code (check that no old instance, e.g. under PM2, holds their ports), then check ' +
    'the kind with Op:CloudLoad or save again.';

/**
 * Trigger dropdown's permanent 'on event…' entry — a sentinel value, not a
 * stored trigger. Picking it opens the event prompt (add when the trigger
 * isn't an event, modify when it is); the select's controlled value snaps
 * back to the mission's real trigger on the next render.
 */
const C_TRIGGER_EVENT_PICK = '__pick_event';

export class ClssOperationPanel extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_cloudNote: null,
            m_newMission: '',      // name for "Add from map" / "+ sensor"
            m_inspectAction: null, // selected action row {mission, stepIdx, actionIdx}
            m_fcNote: null,        // result line of the last "Read FC"
            m_sensorExpanded: {},  // mission id -> sensor editor open (SU-05)
            m_badEventPayload: null, // event name whose payload input is not JSON
        };
        this.key = Math.random().toString();
        this.fileRef = React.createRef();
        // P1F-02: rq of the in-flight Cloud Save — save replies are matched
        // to it so a v1 bar save (or another panel) is never mistaken for ours.
        this.m_cloudSaveRq = null;
        this.m_unsubUnit = null;
        // "Read FC" in flight: { party } - only that unit's next waypoint
        // report is accepted. It stays armed past a status timeout so a
        // late mission still loads on the map.
        this.m_fcRead = null;
    }

    componentDidMount() {
        this.fn_subscribeUnit();
    }

    componentDidUpdate(p_prevProps) {
        if (p_prevProps.m_selected_unit !== this.props.m_selected_unit) this.fn_subscribeUnit();
    }

    componentWillUnmount() {
        if (this.m_unsubUnit !== null) this.m_unsubUnit();
        this.m_unsubUnit = null;
        this.fn_cancelFCRead();
    }

    /**
     * Re-render when the selected unit reports its loaded package (1087) or
     * its capability map (1089) — the action inspector's registry follows.
     */
    fn_subscribeUnit() {
        if (this.m_unsubUnit !== null) this.m_unsubUnit();
        this.m_unsubUnit = null;
        const c_party = this.props.m_selected_unit;
        if (c_party === null || c_party === undefined || c_party === 0 || c_party === '') return;
        const c_unsubSv = subscribeUnitField(c_party, 'm_Supervisor', () => this.fn_bump());
        const c_unsubCaps = subscribeUnitField(c_party, 'm_Capabilities', () => this.fn_bump());
        this.m_unsubUnit = () => { c_unsubSv(); c_unsubCaps(); };
        // switching the tab's drone re-validates a previous compile
        if (js_operation.m_compileResult !== null) this.fn_recompile();
    }

    fn_bump() {
        this.setState((s) => ({ m_update: s.m_update + 1 }));
    }

    fn_mapSig(p_plan) {
        try {
            return (p_plan ?? this.props.p_mission)?.fn_exportToDE_V1(null) ?? null;
        } catch (e) {
            return null;
        }
    }

    /** mission of this tab's role the map was last synced with ('' = none) */
    fn_onMap() {
        return this.props.p_mission?.m_opMission ?? '';
    }

    /**
     * Record that a plan's map now holds mission p_id exactly as stored
     * ('' = none). Kept on the plan (not in this panel), so it survives
     * switching tabs. The export taken now tells later whether the map was
     * edited (or replaced) since.
     */
    fn_setOnMap(p_id, p_plan) {
        const c_plan = p_plan ?? this.props.p_mission;
        if (c_plan === null || c_plan === undefined) return;
        c_plan.m_opMission = p_id;
        c_plan.m_opMissionSig = (p_id === '') ? null : this.fn_mapSig(c_plan);
        // the op side of the sync: the workspace Map tab skips projecting a
        // mission while the buffer still mirrors it exactly - both sigs must
        // hold for the suppression (see js_op_map_editor.fn_planShowsMission)
        const c_def = (p_id === '') ? undefined
            : js_operation.m_operation?.missions?.[c_plan.m_role]?.[p_id];
        c_plan.m_opMissionDocSig = (c_def === undefined || c_def === null) ? null : JSON.stringify(c_def);
        this.fn_bump();
    }

    /**
     * What the map editor holds relative to the operation:
     *   {kind:'empty'} | {kind:'saved', id} | {kind:'unsaved', id, count}
     * id on 'unsaved' is the mission it was opened from (edited since), or ''.
     */
    fn_mapState(p_role) {
        const c_count = this.props.p_mission?.m_all_mission_items_shaps?.length ?? 0;
        if (c_count === 0) return { kind: 'empty' };
        const c_id = this.fn_onMap();
        const c_inOp = c_id !== '' && js_operation.m_operation?.missions?.[p_role]?.[c_id] !== undefined;
        const c_sig = this.props.p_mission?.m_opMissionSig ?? null;
        if (c_inOp && c_sig !== null && c_sig === this.fn_mapSig()) {
            return { kind: 'saved', id: c_id };
        }
        return { kind: 'unsaved', id: c_inOp ? c_id : '', count: c_count };
    }

    /** mission ids of the package loaded on the selected unit, or null when unknown */
    fn_unitMissions() {
        const c_unit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        const c_sv = c_unit?.m_Supervisor;
        if (c_sv === null || c_sv === undefined || c_sv.eng !== 'v2' || !Array.isArray(c_sv.missions)) return null;
        return c_sv.missions;
    }

    /**
     * The role this panel edits, compiles and uploads: the role of its plan
     * tab (each tab = one role = one drone, flown in parallel).
     */
    fn_currentRole() {
        return this.props.p_mission?.m_role || 'solo';
    }

    /** rename this tab's role (in the operation too when it is part of it) */
    fn_onRenameRole() {
        const c_plan = this.props.p_mission;
        if (c_plan === null || c_plan === undefined) return;
        const c_old = this.fn_currentRole();
        const Me = this;
        fn_do_modal_prompt('Rename Role',
            'Role name (the part of the operation one drone flies):', c_old,
            function (p_in) {
                const c_name = (p_in ?? '').trim();
                if (c_name === '' || c_name === c_old) return;
                if (!js_operation.fn_isValidId(c_name)) {
                    fn_do_modal_alert('Rename Role', `Role name '${c_name}' must be lowercase letters, digits and _ (e.g. scout).`);
                    return;
                }
                if (js_mapmission_planmanager.fn_getPlanByRole(c_name) !== null) {
                    fn_do_modal_alert('Rename Role', `Another tab already uses role '${c_name}'.`);
                    return;
                }
                if (js_operation.fn_roles().includes(c_old)) {
                    const c_res = js_operation.fn_renameRole(c_old, c_name);
                    if (c_res.ok !== true) {
                        fn_do_modal_alert('Rename Role',
                            (c_res.errors ?? []).map((e) => (e.path ? `${e.path} — ` : '') + (e.message ?? String(e))).join('\n')
                            || 'the operation refused the rename');
                        Me.fn_bump();
                        return;
                    }
                }
                c_plan.m_role = c_name;
                js_operation.fn_notifyChanged();   // tab titles and headers
                Me.fn_bump();
            });
    }

    // ------------------------------------------------------------------
    // Mission library: an operation holds several named missions; each is
    // drawn on the map and added under its own name, then given a trigger
    // (start with the run / manual / on an event) and a priority.
    // The Missions box is the ONLY place missions are named:
    //   Add from map  - the drawn plan becomes a new mission (the first one
    //                   also creates the operation)
    //   Save map      - the drawn plan overwrites that mission
    //   Rename        - renames it
    //   Clear map     - wipes the map editor only, so the next plan drawn
    //                   starts fresh instead of joining the previous one
    // ------------------------------------------------------------------

    /**
     * The selected unit and its v2 vehicle class. SU-01: GIMBAL maps to
     * 'static'; UNKNOWN(0)/GCS/etc. map to nothing - callers get
     * vehicle:undefined plus the warn to show instead of silently
     * assuming 'copter'.
     */
    fn_unitAndVehicle() {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        const c_res = (v_andruavUnit !== null && v_andruavUnit !== undefined)
            ? fn_classFromAndruav(v_andruavUnit.m_VehicleType) : {};
        return { unit: v_andruavUnit, vehicle: c_res.vehicle, warn: c_res.warn };
    }

    /**
     * SU-05 — the class this tab compiles/plans for: the operator's pick
     * on the plan (m_vehicleClass, set by the class modal) wins over the
     * unit's auto-mapped class. `picked` is null when no pick was made.
     */
    fn_tabClass() {
        const { unit, vehicle, warn } = this.fn_unitAndVehicle();
        const c_picked = this.props.p_mission?.m_vehicleClass ?? null;
        return { unit, auto: vehicle, warn, picked: c_picked, vehicle: c_picked ?? vehicle };
    }

    /**
     * SU-05 — a static tab plans an FC-less unit (a mast, a fixed camera):
     * the unit itself is static, or the operator picked the static class.
     * Nav tools (map drawing, Read FC, Apply All) are hidden for it.
     */
    fn_isStaticTab() {
        const c = this.fn_tabClass();
        return fn_isStaticUnit(c.unit) === true || c.vehicle === 'static';
    }

    /**
     * The class modal (SU-01/SU-05): copter/plane/rover + Static (no FC),
     * plus an "auto" entry that clears a previous pick. The pick is kept
     * on the plan (m_vehicleClass) so compile/upload/display and the map
     * tool gating all see the same binding.
     */
    fn_pickClass(p_onDone) {
        const Me = this;
        const c = this.fn_tabClass();
        const c_why = (c.warn !== undefined && c.warn !== null)
            ? c.warn + ' — pick the class this tab compiles for.'
            : 'Pick the vehicle class this tab compiles for.';
        fn_do_modal_class_pick('Vehicle class', c_why, [
            { id: '', label: 'Auto (from unit)', desc: 'use the unit\'s reported type' },
            { id: 'copter', label: 'Copter', desc: 'multirotor — tri/quad/heli' },
            { id: 'plane', label: 'Plane', desc: 'fixed-wing / VTOL' },
            { id: 'rover', label: 'Rover', desc: 'ground / boat' },
            { id: 'static', label: 'Static (no FC)', desc: 'a fixed unit — mast, camera — with no flight controller; sensor missions only' },
        ], c.vehicle ?? null, (picked) => {
            if (picked === null || picked === undefined) return;   // cancelled
            if (Me.props.p_mission !== null && Me.props.p_mission !== undefined) {
                if (picked === '') delete Me.props.p_mission.m_vehicleClass;
                else Me.props.p_mission.m_vehicleClass = picked;
                js_operation.fn_notifyChanged();   // the tab header + map tools follow
            }
            Me.fn_bump();
            if (p_onDone !== null && p_onDone !== undefined) p_onDone();
        });
    }

    /**
     * Resolve the tab's vehicle class, then call p_onResolved(vehicle,
     * unit). When the unit's type maps to nothing and no pick exists, the
     * class modal opens instead of silently assuming 'copter' (SU-01) —
     * cancelling it aborts the caller's action.
     */
    fn_resolveClass(p_onResolved) {
        const Me = this;
        const c = this.fn_tabClass();
        if (c.vehicle !== undefined && c.vehicle !== null) {
            p_onResolved(c.vehicle, c.unit);
            return;
        }
        this.fn_pickClass(() => {
            const c2 = Me.fn_tabClass();
            if (c2.vehicle === undefined || c2.vehicle === null) return;   // still unmapped
            p_onResolved(c2.vehicle, c2.unit);
        });
    }

    fn_mapHasPlan() {
        return (this.props.p_mission?.m_all_mission_items_shaps?.length ?? 0) > 0;
    }

    /** add the drawn plan to the operation as a new named mission */
    fn_onAddMission() {
        const c_name = this.state.m_newMission.trim();
        if (c_name === '') {
            fn_do_modal_alert('Add Mission', 'Type a name for the new mission first (e.g. search_north).');
            return;
        }
        if (!this.fn_mapHasPlan()) {
            fn_do_modal_alert('Add Mission', 'Draw the mission on the map first, then add it under a name.');
            return;
        }
        const { unit } = this.fn_unitAndVehicle();
        const c_role = this.fn_currentRole();
        const c_res = js_operation.fn_importMissionIntoOperation(this.props.p_mission, unit, c_role, c_name, false);
        if (c_res.ok === true) {
            this.setState({ m_newMission: '' });
            this.fn_setOnMap(c_name);
        }
        this.fn_bump();
    }

    /**
     * SU-05 — add an empty SENSOR mission to this role (the only kind a
     * static tab can hold; a flying tab holds them too — the hybrid case).
     * The mission's steps are written in the inline sensor editor, not
     * drawn on the map.
     */
    fn_onAddSensor() {
        const c_name = this.state.m_newMission.trim();
        if (c_name === '') {
            fn_do_modal_alert('Add Sensor Mission', 'Type a name for the new mission first (e.g. watch_north).');
            return;
        }
        const c_res = js_operation.fn_addSensorMission(this.fn_currentRole(), c_name,
            this.fn_tabClass().vehicle ?? undefined);
        if (c_res.ok === true) {
            this.setState({
                m_newMission: '',
                m_sensorExpanded: { ...this.state.m_sensorExpanded, [c_name]: true },
            });
        }
        this.fn_bump();
    }

    /**
     * Clear map — remove the drawn plan from the map editor ONLY (the
     * operation and the unit are untouched), so the next waypoints start a
     * new plan instead of being joined to the previous one.
     */
    fn_onClearMap() {
        const Me = this;
        if (!this.fn_mapHasPlan()) return;
        const fn_clear = () => {
            Me.props.p_mission.fn_deleteAll();
            Me.fn_setOnMap('');
            Me.fn_bump();
        };
        const c_state = this.fn_mapState(this.fn_currentRole());
        if (c_state.kind === 'unsaved') {
            fn_do_modal_confirmation('Clear Map',
                'The plan on the map is not saved in the operation (use "Add from map" or "Save map" first to keep it). Clear it anyway?',
                function (p_approved) { if (p_approved === true) fn_clear(); }, 'YES', 'bg-warning txt-theme-aware');
            return;
        }
        fn_clear();
    }

    /**
     * Read FC — load the mission stored on this tab's drone flight controller
     * onto the map. That is how a mission uploaded by another GCS (Mission
     * Planner through the UDP proxy) becomes editable here and can be kept
     * as a v2 mission with "Add from map" / "Save map".
     */
    fn_onReadFC() {
        const Me = this;
        const { unit } = this.fn_unitAndVehicle();
        if (unit === null || unit === undefined) {
            fn_do_modal_alert('Read FC', 'Select the drone of this tab first.');
            return;
        }
        const fn_read = () => {
            Me.fn_cancelFCRead();
            const c_party = unit.getPartyID();
            Me.m_fcRead = { party: c_party };
            Me.setState({ m_fcNote: { cls: 'text-info', text: `Read FC: reading the mission from ${unit.m_unitName} ...` } });
            AndruavClientFacade.API_requestWayPoints(unit, true);
        };
        if (this.fn_mapState(this.fn_currentRole()).kind === 'unsaved') {
            fn_do_modal_confirmation('Read FC',
                'Replace the plan drawn on the map with the mission on the flight controller? Save the drawn plan first if you need it.',
                function (p_approved) { if (p_approved === true) fn_read(); }, 'YES', 'bg-warning txt-theme-aware');
            return;
        }
        fn_read();
    }

    fn_cancelFCRead() {
        this.m_fcRead = null;
    }

    /**
     * Shared read-status updates for our armed "Read FC". While the read is
     * active the note mirrors the shared progress line; the service's own
     * inactivity watchdog reports 'timeout' (old de_mavlink sends no
     * progress frames). m_fcRead stays armed either way, so mission data
     * that still arrives late is accepted by fn_onUnitWayPoints.
     */
    fn_onWpReadStatus(p_data) {
        if (this.m_fcRead === null || p_data === null || p_data === undefined) return;
        if (p_data.partyID !== this.m_fcRead.party) return;
        if (p_data.state === null || p_data.state === undefined) return; // completed - fn_onUnitWayPoints owns the result
        const { unit } = this.fn_unitAndVehicle();
        const c_name = (unit !== null && unit !== undefined) ? unit.m_unitName : p_data.partyID;
        const c_state = p_data.state;
        if (c_state.phase === 'timeout') {
            this.setState({ m_fcNote: { cls: 'text-danger', text: `Read FC: no reply from ${c_name} - the FC mission may be empty or the unit runs an older de_mavlink.` } });
            return;
        }
        if (c_state.phase === 'failed') {
            this.setState({ m_fcNote: { cls: 'text-danger', text: `Read FC: the mission read from ${c_name} failed.` } });
            return;
        }
        const c_view = fn_wpReadButtonView(unit);
        if (c_view.line !== '') {
            this.setState({ m_fcNote: { cls: 'text-info', text: `Read FC: ${c_view.line}` } });
        }
    }

    /** the unit's waypoint report (1027) answering our "Read FC" */
    fn_onUnitWayPoints(p_event) {
        if (this.m_fcRead === null || p_event === null || p_event === undefined) return;
        if (p_event.preview === true || p_event.partyID !== this.m_fcRead.party) return;
        this.fn_cancelFCRead();

        const { items, skipped } = fn_fcWayPointsToPlanItems(p_event.wps);
        if (items.length === 0) {
            this.setState({ m_fcNote: { cls: 'text-warning', text: 'Read FC: the FC mission has no waypoints that can be shown on the map.' } });
            return;
        }
        const c_plan = this.props.p_mission;
        c_plan.fn_deleteAll();
        c_plan.fn_loadFCItems(items);
        this.fn_setOnMap('');

        let v_text = `Read FC: ${items.length} item(s) loaded on the map - name it and "Add from map" (or "Save map" on a mission) to keep it in the operation.`;
        if (skipped.length > 0) {
            v_text += ` Skipped ${skipped.length}: ` + skipped.map((k) => `#${k.seq} ${k.reason}`).join('; ') + '.';
        }
        this.setState({
            m_fcNote: { cls: skipped.length > 0 ? 'text-warning' : 'text-success', text: v_text },
            m_newMission: this.state.m_newMission !== '' ? this.state.m_newMission : 'fc_mission',
        });
    }

    fn_onMissionEdit(p_role, p_id, p_changes) {
        const c_res = js_operation.fn_updateMission(p_role, p_id, p_changes);
        if (c_res.ok !== true) {
            fn_do_modal_alert('Edit Mission',
                (c_res.errors ?? []).map((e) => (e.path ? `${e.path} — ` : '') + (e.message ?? String(e))).join('\n')
                || 'the operation refused the edit');
            return c_res;
        }
        if (p_changes.name !== undefined && this.fn_onMap() === p_id) {
            this.fn_setOnMap(p_changes.name.trim());
        }
        this.fn_bump();
        return c_res;
    }

    fn_onMissionRename(p_role, p_id) {
        const Me = this;
        fn_do_modal_prompt('Rename Mission', `New name for mission ${p_id}:`, p_id,
            function (p_in) {
                const c_name = (p_in ?? '').trim();
                if (c_name === '' || c_name === p_id) return;
                Me.fn_onMissionEdit(p_role, p_id, { name: c_name });
            });
    }

    /**
     * Pick/edit the event a 'trigger: event' mission waits on. Called from
     * the trigger dropdown's permanent 'on event…' option — re-picking the
     * already-selected 'on <event>' option fires no onChange, so the
     * sentinel entry is the modify path.
     */
    fn_onMissionTriggerEvent(p_role, p_mission) {
        const Me = this;
        fn_do_modal_prompt('Mission Trigger',
            'Start this mission when event (dotted name — declared event, or a sys.x/op.x system event):', p_mission.event || '',
            function (p_in) {
                const ev = (p_in ?? '').trim();
                if (ev === '') return;
                Me.fn_onMissionEdit(p_role, p_mission.id, { trigger: 'event', event: ev });
            }, undefined, undefined,
            js_operation.fn_eventNameSuggestions());
    }

    fn_onMissionDelete(p_role, p_id) {
        const Me = this;
        // the role's last mission takes the role (its drone slot) with it —
        // say so in the confirm instead of surprising the operator
        const c_dropsRole = js_operation.fn_missionList(p_role).length === 1
            && js_operation.fn_roles().length > 1;
        fn_do_modal_confirmation('Delete Mission',
            `Remove mission '${p_id}' from the operation?`
            + (c_dropsRole ? ` It is role '${p_role}'s only mission — the role is removed with it.` : ''),
            function (p_approved) {
                if (p_approved !== true) return;
                const c_res = js_operation.fn_deleteMission(p_role, p_id);
                if (c_res.ok !== true) {
                    fn_do_modal_alert('Delete Mission',
                        (c_res.errors ?? []).map((e) => (e.path ? `${e.path} — ` : '') + (e.message ?? String(e))).join('\n')
                        || 'the operation refused the delete');
                    return;
                }
                if (Me.fn_onMap() === p_id) Me.fn_setOnMap('');
                Me.fn_bump();
            }, 'YES', 'bg-danger txt-theme-aware');
    }

    /** open one mission in the map editor (replacing what is drawn) */
    fn_onMissionShow(p_role, p_id) {
        const Me = this;
        const c_mis = js_operation.fn_getMission(p_role, p_id);
        if (c_mis !== undefined && c_mis !== null && fn_missionIsSensor(c_mis)) {
            // SU-05 — a sensor mission has no flight plan; its steps are
            // edited in the inline sensor editor
            fn_do_modal_alert('Open Mission',
                `'${p_id}' is a sensor mission — it has no flight plan to draw; use Steps on its row to edit it.`);
            return;
        }
        const { unit } = this.fn_unitAndVehicle();
        const c_vehicle = this.fn_tabClass().vehicle;
        if (unit !== null && unit !== undefined && c_vehicle === undefined) {
            // an unmapped unit class opens the class modal (SU-05)
            this.fn_resolveClass(() => this.fn_onMissionShow(p_role, p_id));
            return;
        }
        const c_res = js_operation.fn_missionAsV1Plan(p_role, p_id, c_vehicle);
        if (c_res.plan === undefined) {
            fn_do_modal_alert('Open Mission', (c_res.errors ?? []).join('\n') || 'cannot open this mission on the map');
            return;
        }
        const fn_open = () => {
            Me.props.p_mission.fn_deleteAll();
            Me.props.p_mission.fn_importAsDE_V1(unit, c_res.plan);
            Me.props.p_mission.fn_updatePath(true);
            js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, { mission: Me.props.p_mission });
            Me.fn_setOnMap(p_id);
        };
        // only ask when the map holds work that is not saved in the operation
        if (this.fn_mapState(p_role).kind === 'unsaved') {
            fn_do_modal_confirmation('Open Mission',
                `Replace the plan drawn on the map with mission '${p_id}'? Save the drawn plan first if you need it.`,
                function (p_approved) { if (p_approved === true) fn_open(); }, 'YES', 'bg-info txt-theme-aware');
            return;
        }
        fn_open();
    }

    /** store the plan drawn on the map into an existing mission */
    fn_onMissionSaveMap(p_role, p_id) {
        const Me = this;
        if (!this.fn_mapHasPlan()) {
            fn_do_modal_alert('Save Mission', 'Nothing is drawn on the map.');
            return;
        }
        const fn_save = () => {
            const { unit } = Me.fn_unitAndVehicle();
            const c_res = js_operation.fn_importMissionIntoOperation(Me.props.p_mission, unit, p_role, p_id, true);
            if (c_res.ok === true) Me.fn_setOnMap(p_id);
            Me.fn_bump();
        };
        if (this.fn_onMap() !== p_id) {
            fn_do_modal_confirmation('Save Mission',
                `Overwrite mission '${p_id}' with the plan drawn on the map?`,
                function (p_approved) { if (p_approved === true) fn_save(); }, 'YES', 'bg-danger txt-theme-aware');
            return;
        }
        fn_save();
    }

    fn_onRenameOperation() {
        const c_op = js_operation.m_operation;
        if (c_op === null) return;
        const Me = this;
        fn_do_modal_prompt('Rename Operation', 'Operation name:', c_op.op,
            function (p_in) {
                const c_name = (p_in ?? '').trim();
                if (c_name === '' || c_name === c_op.op) return;
                js_operation.fn_renameOperation(c_name);
                Me.fn_bump();
            });
    }

    fn_renderMissions(p_role, p_key) {
        const c_op = js_operation.m_operation;
        const c_list = (c_op === null) ? [] : js_operation.fn_missionList(p_role);
        const c_map = this.fn_mapState(p_role);
        const c_mapId = c_map.kind === 'empty' ? '' : c_map.id;
        // SU-05 — the tab's class binding + static flag (a static tab has
        // no nav tools; its missions are edited step-by-step inline)
        const c_tabCls = this.fn_tabClass();
        const c_static = this.fn_isStaticTab();
        const c_clsLabel = (c_tabCls.vehicle ?? 'pick…') + (c_tabCls.picked !== null ? ' (set)' : '');
        const c_targets = c_list.map((m) => m.id);
        // the unit's loaded package vs this operation (null = unit unknown / no v2 package)
        const c_unitMissions = this.fn_unitMissions();
        const c_unitOnly = (c_unitMissions === null) ? []
            : c_unitMissions.filter((id) => !c_list.some((m) => m.id === id));
        // an op cannot have zero roles: the last mission of the last role is
        // refused by fn_deleteMission (RESET drops the whole op instead)
        const c_lastMission = c_list.length === 1 && js_operation.fn_roles().length <= 1;
        let v_mapLine;
        if (c_map.kind === 'empty') {
            v_mapLine = <span className="text-muted">Map: empty - draw waypoints, then "Add from map".</span>;
        } else if (c_map.kind === 'saved') {
            v_mapLine = <span className="text-info">{`Map: shows mission '${c_map.id}' (saved).`}</span>;
        } else if (c_map.id !== '') {
            v_mapLine = <span className="text-warning">{`Map: mission '${c_map.id}' with unsaved edits - "Save map" on its row to keep them.`}</span>;
        } else {
            v_mapLine = <span className="text-warning">{`Map: new plan (${c_map.count} waypoint(s)) not in the operation - name it and "Add from map".`}</span>;
        }
        return (
            <div key={'opms' + p_key} className="css_margin_top_small" style={{ fontSize: '12px' }}>
                <div className="d-flex flex-wrap align-items-center gap-1 mb-1">
                    <strong className="txt-theme-aware">Missions</strong>
                    <span className="text-muted">
                        {'of role '}
                        <button type="button" className="btn btn-link btn-sm p-0 align-baseline" data-role="role-name"
                            title="This tab is one role of the operation - the missions one drone flies. Click to rename it."
                            onClick={() => this.fn_onRenameRole()}>{p_role}</button>
                        {c_op !== null && (
                            <React.Fragment>
                                {' · operation '}
                                <button type="button" className="btn btn-link btn-sm p-0 align-baseline"
                                    title="Rename the operation" onClick={() => this.fn_onRenameOperation()}>{c_op.op}</button>
                                {` (${js_operation.fn_roles().length} role(s))`}
                            </React.Fragment>
                        )}
                        {' · '}
                        <button type="button" className="btn btn-link btn-sm p-0 align-baseline" data-role="vehicle-class"
                            title="The vehicle class this tab compiles for - from the unit's reported type; click to pick (a static unit has no FC: sensor missions only)"
                            onClick={() => this.fn_pickClass()}>{`class ${c_clsLabel}`}</button>
                        {c_static && (
                            <span className="badge bg-secondary" data-role="static-tab"
                                title="This tab is bound to a static (FC-less) unit - no nav tools; sensor missions only">static</span>
                        )}
                    </span>
                </div>
                {c_list.map((m) => {
                    const c_sensor = m.sensor === true;
                    const c_stepsOpen = this.state.m_sensorExpanded[m.id] === true;
                    return (
                    <div key={'opmr' + m.id + p_key} data-mission={m.id}
                        className={(c_sensor === true ? '' : 'd-flex flex-wrap align-items-center gap-1 ') + 'mb-2 ps-1 pt-1 ' + (c_mapId === m.id ? ' border-start border-info' : '')}>
                        <div className="d-flex flex-wrap align-items-center gap-2">
                        <span className="txt-theme-aware" style={{ minWidth: '90px' }} title={`${m.steps} step(s)`}>{m.id}</span>
                        {c_sensor === true && (
                            <span className="badge bg-info" data-role="sensor-mission"
                                title="A sensor mission - no nav/set steps; it runs on the unit's own step cursor">sensor</span>)}
                        <button type="button" className="btn btn-outline-secondary btn-sm"
                            title="Rename this mission" onClick={() => this.fn_onMissionRename(p_role, m.id)}><i className="bi bi-pencil"></i></button>
                        {c_unitMissions !== null && (c_unitMissions.includes(m.id)
                            ? <span className="badge bg-success" data-role="unit-state" title="The unit's loaded package has a mission with this name">on unit</span>
                            : <span className="badge bg-secondary" data-role="unit-state" title="Not on the unit yet - Op:Upload sends it">not uploaded</span>)}
                        <select className="form-select form-select-sm w-auto txt-theme-aware bg-dark" data-role="trigger"
                            value={m.trigger} title="When the mission runs"
                            onChange={(e) => {
                                const t = e.target.value;
                                // 'on event…' is the add/modify affordance: it opens the
                                // event prompt whether the trigger is an event yet or not
                                if (t === 'event' || t === C_TRIGGER_EVENT_PICK) {
                                    this.fn_onMissionTriggerEvent(p_role, m);
                                    return;
                                }
                                this.fn_onMissionEdit(p_role, m.id, { trigger: t });
                            }}>
                            <option value="op.start">start with the run</option>
                            <option value="manual">manual (operator)</option>
                            {m.trigger === 'event' && (
                                <option value="event">{'on ' + m.event}</option>)}
                            <option value={C_TRIGGER_EVENT_PICK}>{'on event…'}</option>
                        </select>
                        <input className="form-control form-control-sm txt-theme-aware bg-dark" style={{ width: '64px' }}
                            type="number" step="1" data-role="priority" defaultValue={m.priority}
                            key={'opmp' + m.id + m.priority + p_key}
                            title="Priority - a higher-priority mission can interrupt a lower one"
                            onBlur={(e) => {
                                if (Number(e.target.value) === m.priority) return;
                                // uncontrolled input: a refused edit would leave the bad value showing
                                const c_res = this.fn_onMissionEdit(p_role, m.id, { priority: e.target.value });
                                if (c_res.ok !== true) e.target.value = m.priority;
                            }} />
                        {c_static === false && c_sensor === false && (
                            <React.Fragment>
                                <button type="button" className={'btn btn-outline-info btn-sm' + (c_mapId === m.id ? ' active' : '')}
                                    aria-pressed={c_mapId === m.id} data-role="open-map"
                                    title="Open this mission in the map editor" onClick={() => this.fn_onMissionShow(p_role, m.id)}><i className="bi bi-map"></i></button>
                                <button type="button" className="btn btn-outline-warning btn-sm"
                                    title="Store the plan drawn on the map into this mission" onClick={() => this.fn_onMissionSaveMap(p_role, m.id)}><i className="bi bi-save"></i></button>
                            </React.Fragment>
                        )}
                        {c_sensor === true && (
                            <button type="button" className="btn btn-outline-info btn-sm" data-role="edit-steps"
                                title="Edit this mission's sensor steps (do/gate/branch/emit)"
                                onClick={() => this.setState({ m_sensorExpanded: { ...this.state.m_sensorExpanded, [m.id]: !c_stepsOpen } })}>
                                {c_stepsOpen ? 'Steps ▾' : 'Steps ▸'}</button>
                        )}
                        <button type="button" className="btn btn-outline-danger btn-sm" disabled={c_lastMission}
                            title={c_lastMission
                                ? "The operation's only mission — use RESET to drop the whole operation"
                                : 'Remove this mission from the operation'}
                            onClick={() => this.fn_onMissionDelete(p_role, m.id)}><i className="bi bi-trash"></i></button>
                        </div>
                        {c_sensor === true && c_stepsOpen === true && (
                            <ClssSensorMissionEditor
                                key={'opse' + m.id + p_key}
                                p_role={p_role}
                                p_missionId={m.id}
                                p_registry={this.fn_registry()}
                                p_targets={c_targets} />
                        )}
                    </div>
                    );
                })}
                {c_unitOnly.length > 0 && (
                    <div className="text-warning mb-1" data-role="unit-only">
                        {`On the unit but not in this operation: ${c_unitOnly.join(', ')} - the next Op:Upload replaces the unit's package and removes them.`}
                    </div>
                )}
                <div className={'d-flex flex-wrap align-items-center gap-1' + (c_list.length > 0 || c_unitOnly.length > 0 ? ' mt-1 pt-1 border-top border-secondary' : '')}>
                    <input className="form-control form-control-sm w-auto txt-theme-aware bg-dark" data-role="new-mission"
                        type="text" placeholder="new mission name"
                        title="Name for the new mission (lowercase, e.g. search_north)"
                        value={this.state.m_newMission}
                        onChange={(e) => this.setState({ m_newMission: e.target.value })} />
                    {c_static === false && (
                        <button type="button" className="btn btn-success btn-sm" data-role="add-mission"
                            title="Add the plan drawn on the map to the operation as a new mission"
                            onClick={() => this.fn_onAddMission()}><i className="bi bi-plus-lg"></i></button>
                    )}
                    <button type="button" className="btn btn-success btn-sm" data-role="add-sensor"
                        title={c_static === true
                            ? 'Add a sensor mission - the only kind a static (FC-less) unit runs'
                            : 'Add a sensor mission (no flight plan - it runs on the unit\'s own step cursor, alongside flight missions)'}
                        onClick={() => this.fn_onAddSensor()}><i className="bi bi-camera"></i></button>
                </div>
                {c_static === true && (
                    <div className="mt-1 text-muted" data-role="static-note">
                        {'static unit (no FC) - the map nav tools are off for this tab; add sensor missions and edit their steps.'}
                    </div>
                )}
                {c_static === false && (
                    <div className="mt-1" data-role="map-state">{v_mapLine}</div>
                )}
            </div>
        );
    }

    /**
     * P4F-01 — the operation's declared events, one row each: the name, a
     * target badge / ttl note, and a "Fact" checkbox toggling
     * persist:'run'. A detection (target) is always a fact — its box is
     * checked and disabled.
     */
    fn_renderEvents(p_key) {
        if (js_operation.m_operation === null) return null;
        const t = (k, o) => i18n.t(k, { ns: 'opPanel', ...o });
        const c_events = js_operation.fn_eventList();
        return (
            <div key={'opev' + p_key} className="css_margin_top_small" style={{ fontSize: '12px' }} data-role="events">
                <div className="d-flex flex-wrap align-items-center gap-1 mb-1">
                    <strong className="txt-theme-aware">{t('events')}</strong>
                </div>
                {c_events.length === 0 && (
                    <div className="text-muted">{t('noEvents')}</div>
                )}
                {c_events.map((ev) => (
                    <div key={'opevr' + ev.name + p_key} data-role="event-row" data-event={ev.name}
                        className="d-flex flex-wrap align-items-center gap-1 mb-1 ps-1">
                        <span className="txt-theme-aware">{ev.name}</span>
                        {ev.target !== undefined && (
                            <span className="badge bg-info" data-role="event-target"
                                title={t('detectionTip', { cls: ev.target })}>{ev.target}</span>)}
                        {ev.ttl_s !== undefined && ev.fact !== true && (
                            <span className="text-muted" data-role="event-ttl"
                                title={t('ttlTip')}>{`ttl ${ev.ttl_s}s`}</span>)}
                        <label className="form-check-label d-flex align-items-center gap-1 text-muted"
                            data-role="event-fact"
                            title={ev.target !== undefined ? t('detectionFactTip') : t('factTip')}>
                            <input type="checkbox" className="form-check-input mt-0"
                                checked={ev.fact === true}
                                disabled={ev.target !== undefined}
                                onChange={(e) => js_operation.fn_updateEvent(ev.name,
                                    { persist: e.target.checked ? 'run' : null })} />
                            {t('fact')}
                        </label>
                        <input type="text"
                            className="form-control form-control-sm txt-theme-aware bg-dark"
                            style={{ width: '170px' }}
                            key={'opevp' + ev.name + JSON.stringify(ev.payload ?? '')}
                            data-role="event-payload"
                            title={t('payloadTip')}
                            placeholder='payload {"pos":"geo"}'
                            defaultValue={ev.payload === undefined ? '' : JSON.stringify(ev.payload)}
                            onBlur={(e) => {
                                const v = e.target.value.trim();
                                if (v === '') {
                                    if (ev.payload !== undefined) {
                                        js_operation.fn_updateEvent(ev.name, { payload: null });
                                    }
                                    this.setState({ m_badEventPayload: null });
                                    return;
                                }
                                try {
                                    const parsed = JSON.parse(v);
                                    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                                        this.setState({ m_badEventPayload: ev.name });
                                        return;
                                    }
                                    js_operation.fn_updateEvent(ev.name, { payload: parsed });
                                    this.setState({ m_badEventPayload: null });
                                } catch (ex) {
                                    this.setState({ m_badEventPayload: ev.name });
                                }
                            }} />
                        {this.state.m_badEventPayload === ev.name &&
                            <span className="text-danger" data-role="bad-payload">not JSON</span>}
                    </div>
                ))}
            </div>
        );
    }

    /**
     * TASK-P4A-12 — the operation's fences (op.fences), one row each:
     * id, shape, keep-inside/outside and hard tags, the roles it limits
     * to (absent = every flying role) and a remove button. js_opFenceView
     * draws them on the map; adding one happens from a drawn fence shape
     * ("Use as operation fence" in the fence editor).
     */
    fn_renderFences(p_key) {
        if (js_operation.m_operation === null) return null;
        const t = (k, o) => i18n.t(k, { ns: 'opPanel', ...o });
        const c_fences = js_operation.fn_fenceList();
        const Me = this;
        return (
            <div key={'opfn' + p_key} className="css_margin_top_small" style={{ fontSize: '12px' }} data-role="op-fences">
                <div className="d-flex flex-wrap align-items-center gap-1 mb-1">
                    <strong className="txt-theme-aware">{t('fences')}</strong>
                    <span className="text-muted">{t('fencesTip')}</span>
                </div>
                {c_fences.length === 0 && (
                    <div className="text-muted">{t('noFences')}</div>
                )}
                {c_fences.map((f) => (
                    <div key={'opfnr' + f.id + p_key} data-role="fence-row" data-fence={f.id}
                        className="d-flex flex-wrap align-items-center gap-1 mb-1 ps-1">
                        <span className="txt-theme-aware">{f.id}</span>
                        <span className="badge bg-secondary" data-role="fence-shape">{f.shape}</span>
                        <span className={'badge ' + (f.keep === 'outside' ? 'bg-danger' : 'bg-success')}
                            data-role="fence-keep"
                            title={t(f.keep === 'outside' ? 'keepOutsideTip' : 'keepInsideTip')}>
                            {t(f.keep === 'outside' ? 'keepOutside' : 'keepInside')}
                        </span>
                        {f.hard === true && (
                            <span className="badge bg-warning text-dark" data-role="fence-hard"
                                title={t('hardTip')}>{t('hard')}</span>)}
                        {Array.isArray(f.roles) && f.roles.length > 0 && (
                            <span className="text-muted" data-role="fence-roles"
                                title={t('rolesTip')}>{f.roles.join(', ')}</span>)}
                        <button type="button" className="btn btn-outline-danger btn-sm"
                            title={t('deleteFenceTip')}
                            onClick={() => {
                                fn_do_modal_confirmation(t('deleteFenceTitle'),
                                    t('deleteFenceBody', { id: f.id }),
                                    function (p_approved) {
                                        if (p_approved !== true) return;
                                        const c_res = js_operation.fn_removeFence(f.id);
                                        if (c_res?.ok === false) {
                                            fn_do_modal_alert('Delete Fence',
                                                (c_res.errors ?? []).map((e) => (e.path ? `${e.path} — ` : '') + (e.message ?? String(e))).join('\n')
                                                || 'the operation refused the delete');
                                            return;
                                        }
                                        Me.fn_bump();
                                    }, 'YES', 'bg-danger txt-theme-aware');
                            }}><i className="bi bi-trash"></i></button>
                    </div>
                ))}
            </div>
        );
    }

    /**
     * TASK-P4B-05 — live allocation status: one row per aid with its
     * bidders, the accepted assignment (coordinator + precedence) and
     * claim conflicts. Hidden until the first allocation begins.
     */
    fn_renderAllocs(p_key) {
        const c_allocs = js_allocCoord.fn_allocations();
        if (c_allocs.length === 0) return null;
        const c_outcomeCls = (o) => (
            o === 'conflict' ? 'bg-danger' :
            o === 'error' ? 'bg-danger' :
            o === 'claimed' ? 'bg-success' :
            o === 'assigned' ? 'bg-info text-dark' :
            o === 'bidding' ? 'bg-warning text-dark' : 'bg-secondary');
        return (
            <div key={'opal' + p_key} className="css_margin_top_small" style={{ fontSize: '12px' }} data-role="op-allocs">
                {c_allocs.map((a) => (
                    <div key={'opalr' + a.aid + p_key} data-role="alloc-row" data-aid={a.aid}
                        className="d-flex flex-wrap align-items-center gap-1 mb-1 ps-1">
                        <span className="txt-theme-aware" title={'aid ' + a.aid}>{a.mid}</span>
                        <span className={'badge ' + c_outcomeCls(a.outcome)} data-role="alloc-outcome">{a.outcome}</span>
                        <span className="text-muted" data-role="alloc-bids"
                            title={'bidders: ' + a.bidders.join(', ')}>
                            bids {a.bidders.length}{a.bidders.length > 0 ? ` (${a.bidders.join(', ')})` : ''}
                        </span>
                        {a.assign !== null && a.assign !== undefined && (
                            <span className="text-muted" data-role="alloc-assign"
                                title={'sectors ' + (a.assign.sectors?.length ?? 0)}>
                                {`assign by ${a.assign.coord} prec ${a.assign.prec} · ${a.assign.sectors?.length ?? 0} sector(s)`}
                            </span>
                        )}
                        {a.conflicts.length > 0 && (
                            <span className="badge bg-danger" data-role="alloc-conflict"
                                title={a.conflicts.map((c) => `#${c.index}: ${c.parties.join(' vs ')}`).join('; ')}>
                                {`${a.conflicts.length} claim conflict(s)`}
                            </span>
                        )}
                        {a.error !== null && a.error !== undefined && (
                            <span className="text-danger" data-role="alloc-error">{a.error}</span>
                        )}
                    </div>
                ))}
            </div>
        );
    }

    /**
     * TASK-P3-04 — an action's `with` edited in the inspector form:
     * update the stored op (validated + .deop-persistent) and re-run the
     * compile so the diags below reflect the new params.
     */
    fn_onActionWithChange(p_role, p_sel, p_with) {
        const c_res = js_operation.fn_updateActionWith(p_role, p_sel.mission, p_sel.stepIdx, p_sel.actionIdx, p_with);
        if (c_res.ok === true) this.fn_recompile();
        this.fn_bump();
    }

    /**
     * TASK-P3-04 — action inspector: every `actions[]` row of this role's
     * missions with a status icon (ok / error / not on this unit) and an
     * inline ClssCapParamForm for the selected row. The registry is this
     * tab's drone (fn_registry): "stub" when no drone is chosen.
     */
    fn_renderActions(p_role, p_key) {
        if (js_operation.m_operation === null) return null;
        const t = (k, o) => i18n.t(k, { ns: 'capForm', ...o });
        const c_reg = this.fn_registry();
        const c_list = js_operation.fn_actionList(p_role);
        const c_selKey = (r) => `${r.mission}/${r.stepIdx}/${r.actionIdx}`;
        const c_sel = this.state.m_inspectAction;
        const c_selRow = (c_sel === null) ? null
            : c_list.find((r) => c_selKey(r) === c_selKey(c_sel)) ?? null;
        const c_source = (c_reg.source === 'unit') ? (c_reg.unit ?? 'unit') : t('stubLabel');
        return (
            <div key={'opact' + p_key} className="css_margin_top_small" style={{ fontSize: '12px' }} data-role="action-inspector">
                <div className="d-flex flex-wrap align-items-center gap-1 mb-1">
                    <strong className="txt-theme-aware">{t('actions')}</strong>
                    <span className="text-muted" data-role="registry-source">{t('validatedAgainst', { what: c_source })}</span>
                </div>
                {c_list.length === 0 && (
                    <div className="text-muted">{t('noActions')}</div>
                )}
                {c_list.map((row) => {
                    const c_act = c_reg.action(row.do);
                    let v_status;
                    if (c_act === undefined) {
                        v_status = <span className="badge bg-secondary" data-role="status"
                            title={t('notOnUnit')}>⊘</span>;
                    } else if (c_reg.source === 'unit' && c_act.src !== 'bridge'
                        && fn_checkParams(c_act, row.with).errors.length > 0) {
                        v_status = <span className="badge bg-danger" data-role="status"
                            title={t('actionError')}>✕</span>;
                    } else {
                        v_status = <span className="badge bg-success" data-role="status"
                            title={t('actionOk')}>✓</span>;
                    }
                    const c_key = c_selKey(row);
                    return (
                        <div key={'opar' + c_key} data-role="action-row" data-action={row.do}
                            className={'d-flex flex-wrap align-items-center gap-1 mb-1' +
                                (c_selRow !== null && c_selKey(c_selRow) === c_key ? ' border-start border-info ps-1' : '')}>
                            {v_status}
                            <button type="button" className="btn btn-link btn-sm p-0 align-baseline txt-theme-aware"
                                title={t('selectToEdit')}
                                onClick={() => this.setState({ m_inspectAction: (c_selRow !== null && c_selKey(c_selRow) === c_key) ? null : row })}>
                                {`${row.mission} › ${row.step} › ${row.do}`}
                            </button>
                            <span className="text-muted">{`on:${row.on}`}</span>
                            {c_act?.src === 'bridge' && (
                                <span className="badge bg-info" data-role="via-bridge"
                                    title={t('viaBridge')}>{t('viaBridge')}</span>
                            )}
                        </div>
                    );
                })}
                {c_selRow !== null && (
                    <div className="border-start border-info ps-2 mt-1" data-role="action-form">
                        <div className="text-muted mb-1">{`${c_selRow.mission} › ${c_selRow.step} › ${c_selRow.do}`}</div>
                        <ClssCapParamForm
                            p_action={c_reg.action(c_selRow.do) ?? {}}
                            p_value={c_selRow.with}
                            p_onChange={(w) => this.fn_onActionWithChange(p_role, c_selRow, w)} />
                    </div>
                )}
            </div>
        );
    }

    /**
     * RESET — wipe every plan's shapes off the map and drop the loaded
     * operation, so the next draw/load starts a fresh operation.
     */
    fn_onReset() {
        const Me = this;
        fn_do_modal_confirmation('Reset Plans',
            'Remove all plans from the map editor and clear the loaded operation? Nothing is sent to or removed from the unit.',
            function (p_approved) {
                if (p_approved !== true) return;
                for (const c_plan of js_mapmission_planmanager.fn_getPlans()) {
                    c_plan.fn_deleteAll();
                    Me.fn_setOnMap('', c_plan);
                }
                js_operation.fn_clear();
                Me.setState({ m_cloudNote: null });
                Me.fn_bump();
            }, 'YES', 'bg-danger txt-theme-aware');
    }

    /**
     * Save the current op as a .deop file (pretty-printed JSON).
     */
    fn_onSave() {
        const c_text = js_operation.fn_exportText();
        if (c_text === null) {
            fn_do_modal_alert('Save Operation', 'No operation loaded — import the mission or load a .deop file first.');
            return;
        }
        js_helpers.fn_saveAs(c_text, 'Operation' + Date.now() + '.deop', 'application/json;charset=utf-8');
    }

    /**
     * P1F-02 — save the loaded operation to cloud storage as kind
     * 'de_operation' under the account-level '_general_' unit. When the op
     * was itself loaded from the cloud (js_operation.m_cloudId) the same
     * row is updated (version bumps) instead of inserting a duplicate.
     */
    fn_onCloudSave() {
        const c_op = js_operation.m_operation;
        if (c_op === null) {
            fn_do_modal_alert('Cloud Save', 'No operation loaded — import the mission or load a .deop file first.');
            return;
        }
        const Me = this;
        fn_do_modal_prompt('Cloud Save', 'Enter cloud name:', c_op.op,
            function (p_in) {
                const missionName = (p_in ?? '').trim();
                if (missionName === '') return;

                // P4A-02 — the operation's content hash (the same op_hash packages
                // carry) so cloud listings can match an op version by hash
                let c_opHash = null;
                try { c_opHash = fn_opHash(c_op); } catch (e) { c_opHash = null; }

                Me.m_cloudSaveRq = 'rq' + Math.random().toString(36).slice(2) + Date.now().toString(36);
                js_session.fn_getAndruavFacade().API_saveMission('_general_', js_operation.m_cloudId, missionName, c_op, {
                    kind: 'de_operation',
                    meta: { op: c_op.op, roles: js_operation.fn_roles(), op_hash: c_opHash },
                    rq: Me.m_cloudSaveRq,
                });
                // TASK-SG-02 — the story graph persists beside the save
                // (topology-only form; dedup by op_hash inside)
                js_operation.fn_archiveOpArtifacts({ op: c_op });
            });
    }

    /**
     * EE_Mission_Saved reply for our pending Cloud Save. rq-bearing replies
     * are matched strictly; replies without rq (old servers reply "Done" as a
     * bare string) are accepted only while a save is outstanding.
     */
    fn_onMissionSaved(p_payload) {
        if (this.m_cloudSaveRq === null || p_payload == null) return;

        if (typeof p_payload === 'string') {
            // a bare "Done" comes from a storage server that predates mission
            // kinds (P1F-01): it ignored kind and filed the op as a v1 plan
            this.m_cloudSaveRq = null;
            if (p_payload.indexOf('Error') === 0) {
                fn_do_modal_alert('Cloud Save', p_payload);
            } else {
                fn_do_modal_alert('Cloud Save', C_KIND_UNCONFIRMED_MSG);
                this.setState({ m_cloudNote: 'saved - kind NOT confirmed (outdated server)' });
            }
            return;
        }

        if (p_payload.rq != null && p_payload.rq !== this.m_cloudSaveRq) return;
        this.m_cloudSaveRq = null;

        const c_s = p_payload.s;
        if (typeof c_s === 'string' && c_s.startsWith('ERROR')) {
            fn_do_modal_alert('Cloud Save', c_s.slice(5).replace(/^:/, ''));
            return;
        }

        // the server must confirm it stored an operation
        if (p_payload.kind == null) {
            // stored, kind unknown (storage too old to echo it): keep the id
            // so a re-save updates this row instead of adding another
            if (p_payload.missionId != null) js_operation.m_cloudId = p_payload.missionId;
            fn_do_modal_alert('Cloud Save', C_KIND_UNCONFIRMED_MSG);
            this.setState({ m_cloudNote: `saved '${p_payload.missionId || ''}' - kind NOT confirmed (outdated server)` });
            return;
        }
        if (p_payload.kind !== 'de_operation') {
            // definitely filed under another kind - do not adopt that row
            fn_do_modal_alert('Cloud Save', `The server stored this as kind '${p_payload.kind}', not as an ` +
                'operation. Restart droneengage_server and droneengage_storage_server on the current code, then save again.');
            this.setState({ m_cloudNote: `NOT saved as an operation (stored as '${p_payload.kind}')` });
            return;
        }

        if (p_payload.missionId != null) js_operation.m_cloudId = p_payload.missionId;
        this.setState({
            m_cloudNote: `saved '${p_payload.missionId || ''}'` +
                (p_payload.version != null ? ` v${p_payload.version}` : ''),
        });
    }

    /**
     * Draw the loaded op's start mission into the mission editor as
     * editable shapes — CloudLoad/Op:Load is the editable-plan path (the
     * supervisor Map-button preview stays read-only). The TASK-07 v1
     * exporter flattens the mission so the marker list round-trips
     * through fn_importAsDE_V1; its lossy warnings are surfaced in the
     * confirmation text.
     */
    fn_displayOpOnMap(p_op) {
        const c_op = p_op ?? js_operation.m_operation;
        if (c_op === null || this.props.p_mission === null || this.props.p_mission === undefined) return;
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        let c_cls = this.fn_tabClass().vehicle;
        if (v_andruavUnit !== null && v_andruavUnit !== undefined && c_cls === undefined) {
            // unmapped unit type — the class modal picks the binding,
            // then the display continues (SU-05)
            const Me = this;
            this.fn_pickClass(() => {
                if (Me.fn_tabClass().vehicle !== undefined) Me.fn_displayOpOnMap(p_op);
            });
            return;
        }
        if (c_cls === undefined) c_cls = 'copter';   // no unit bound: the pre-SU-01 default

        // every role is drawn in its own tab (the container gave each role
        // one); a role without a tab falls back to this tab
        const c_roles = Object.keys(c_op.missions ?? {});
        const c_draws = [];
        const c_errors = [];
        const c_warnings = [];
        for (const c_role of c_roles) {
            const c_plan = (c_role === this.fn_currentRole()) ? this.props.p_mission
                : js_mapmission_planmanager.fn_getPlanByRole(c_role);
            if (c_plan === null) continue;
            const c_res = fn_exportPlanV1(c_op, { role: c_role, vehicle: c_cls });
            if (c_res.plan === undefined) { c_errors.push(`${c_role}: ` + c_res.errors.join(' ')); continue; }
            c_warnings.push(...c_res.warnings.map((w) => `${c_role}: ${w}`));
            c_draws.push({ role: c_role, plan: c_plan, v1: c_res.plan });
        }
        if (c_draws.length === 0 && c_roles.length > 0 && c_errors.length === 0) {
            const c_res = fn_exportPlanV1(c_op, { role: c_roles[0], vehicle: c_cls });
            if (c_res.plan !== undefined) {
                c_warnings.push(...c_res.warnings);
                c_draws.push({ role: c_roles[0], plan: this.props.p_mission, v1: c_res.plan });
            } else {
                c_errors.push(...c_res.errors);
            }
        }
        if (c_draws.length === 0) {
            fn_do_modal_alert('Load Operation', 'Cannot display the operation on the map: ' + c_errors.join(' '));
            return;
        }
        const Me = this;
        const c_warn = c_warnings.length > 0
            ? ' — ' + c_warnings[0] + (c_warnings.length > 1 ? ` (+${c_warnings.length - 1} more)` : '')
            : '';
        const c_which = c_draws.map((d) => d.role).join(', ');
        fn_do_modal_confirmation('Load Operation',
            `Display the operation on the map (role(s) ${c_which}, each in its tab)? This replaces what those tabs have drawn.` + c_warn,
            function (p_approved) {
                if (p_approved !== true) return;
                for (const d of c_draws) {
                    d.plan.fn_deleteAll();
                    d.plan.fn_importAsDE_V1(v_andruavUnit, d.v1);
                    d.plan.fn_updatePath(true);
                    js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, { mission: d.plan });
                    // the exporter draws the role's start mission (else its first)
                    const c_lib = c_op.missions?.[d.role] ?? {};
                    const c_ids = Object.keys(c_lib);
                    const c_mid = c_ids.find((id) => js_operation.fn_triggerInfo(c_lib[id].trigger).type === 'op.start') ?? c_ids[0] ?? '';
                    const c_role = d.plan.m_role;
                    Me.fn_setOnMap(js_operation.m_operation?.missions?.[c_role]?.[c_mid] !== undefined ? c_mid : '', d.plan);
                }
            }, 'YES', 'bg-info txt-theme-aware');
    }

    /**
     * P1F-02 — open the shared cloud picker filtered to de_operation. A
     * de_plan pick is offered to the mission editor (same as dropping a v1
     * file on Op:Load).
     */
    fn_onCloudLoad() {
        const Me = this;
        fn_do_modal_cloud_missions('de_operation', 'Load Operation from Cloud', function (p_result) {
            if (p_result == null || p_result.data == null) return;
            const c_isOp = p_result.kind === 'de_operation' || p_result.data.fileType === 'de_operation';
            if (c_isOp) {
                // a repeated load merges into the loaded op so the next
                // upload carries every loaded plan (RESET starts fresh)
                const c_res = js_operation.fn_mergeFromText(JSON.stringify(p_result.data), 'cloud:' + (p_result.name || ''), p_result.missionId);
                Me.setState({ m_cloudNote: null });
                Me.fn_bump();
                if (c_res.ok === true) Me.fn_displayOpOnMap(c_res.op);
                return;
            }
            const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(Me.props.m_selected_unit);
            fn_do_modal_confirmation('Load Mission',
                'This is a v1 mission — import it into the mission editor?', function (p_approved) {
                    if (p_approved !== true) return;
                    Me.props.p_mission.fn_deleteAll();
                    Me.props.p_mission.fn_importAsDE_V1(v_andruavUnit, p_result.data);
                    Me.props.p_mission.fn_updatePath(true);
                    js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, { mission: Me.props.p_mission });
                    Me.fn_setOnMap('');   // a v1 plan is not part of the operation
                }, 'YES', 'bg-info txt-theme-aware');
        });
    }

    /**
     * Own file input + FileReader — NOT fn_readMissionFile (that path is
     * bound to .de and the v1 importer). A v1 .de_plan file dropped here is
     * offered to the mission editor instead.
     */
    fn_onLoadFile(e) {
        const file = e.target.files && e.target.files[0];
        e.target.value = ''; // the same file must re-fire onChange — target.files is a live FileList, so grab the File first
        if (file === null || file === undefined) return;
        const Me = this;
        const reader = new FileReader();
        reader.onloadend = function (evt) {
            if (evt.target.readyState !== FileReader.DONE) return; // DONE == 2
            let parsed;
            let text;
            try {
                text = new TextDecoder('utf-8').decode(evt.target.result);
                parsed = JSON.parse(text);
            } catch (ex) {
                fn_do_modal_alert('Load Operation', 'Please select a valid file!');
                return;
            }
            if (parsed !== null && typeof parsed === 'object' && parsed.fileType === 'de_plan') {
                const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(Me.props.m_selected_unit);
                fn_do_modal_confirmation('Load Mission',
                    'This is a v1 de_plan file — import it into the mission editor?', function (p_approved) {
                        if (p_approved !== true) return;
                        Me.props.p_mission.fn_deleteAll();
                        Me.props.p_mission.fn_importAsDE_V1(v_andruavUnit, parsed);
                        Me.props.p_mission.fn_updatePath(true);
                        js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, { mission: Me.props.p_mission });
                        Me.fn_setOnMap('');   // a v1 plan is not part of the operation
                    }, 'YES', 'bg-info txt-theme-aware');
                return;
            }
            const c_res = js_operation.fn_mergeFromText(text, file.name);
            Me.fn_bump();
            if (c_res.ok === true) Me.fn_displayOpOnMap(c_res.op);
        };
        reader.readAsArrayBuffer(file);
    }

    /**
     * TASK-P3-04 — capability registry for this tab's selected drone: the
     * unit's merged UNIT_CAPABILITIES (1089) when it reported them, else
     * the Phase-1 stub (untyped, "no unit selected" semantics).
     */
    fn_registry() {
        const c_unit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        const c_caps = c_unit?.m_Capabilities;
        if (c_caps === null || c_caps === undefined) return fn_registryFromStub();
        return fn_registryFromUnitCaps(c_caps, c_unit.m_unitName);
    }

    /**
     * Re-run compile for this tab's role against this tab's drone with the
     * current registry — used after inspector edits; no-op without a unit.
     */
    fn_recompile() {
        const { unit } = this.fn_unitAndVehicle();
        if (unit === null || unit === undefined) return;
        const c_vehicle = this.fn_tabClass().vehicle;
        if (c_vehicle === undefined || c_vehicle === null) return;
        js_operation.fn_compile(this.fn_currentRole(), c_vehicle, { registry: this.fn_registry() });
    }

    /**
     * Compile the loaded op against the selected unit. The binding's
     * vehicle class comes from the unit's Andruav VEHICLE_* type — or the
     * tab's class pick when the type is unmapped (SU-05 class modal).
     * p_onOk runs only when the compile succeeds.
     */
    fn_onCompile(p_onOk) {
        const Me = this;
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        if (v_andruavUnit === null || v_andruavUnit === undefined) {
            fn_do_modal_alert('Compile Operation', 'Please select a drone unit first.');
            return;
        }
        this.fn_resolveClass((vehicle) => {
            const c_res = js_operation.fn_compile(Me.fn_currentRole(), vehicle, { registry: Me.fn_registry() });
            Me.fn_bump();
            if (c_res.ok === true && p_onOk !== undefined && p_onOk !== null) p_onOk();
        });
    }

    /**
     * TASK-P2-03 developer entry — compile the selected role and send the
     * package to the unit's supervisor as DE_Package_Upload (1085).
     * Replaced by the deploy flow in P4A-09/P6.
     */
    fn_onUploadPackage() {
        const Me = this;
        // the package carries the operation exactly as the Missions box
        // shows it - a plan still only on the map is NOT part of it
        const c_map = this.fn_mapState(this.fn_currentRole());
        if (c_map.kind === 'unsaved') {
            const c_what = c_map.id !== ''
                ? `The edits to mission '${c_map.id}' on the map are not saved ("Save map" on its row).`
                : 'The plan on the map is not in the operation ("Add from map" to add it).';
            fn_do_modal_confirmation('Upload Package', c_what + ' Upload the operation without it?',
                function (p_approved) { if (p_approved === true) Me.fn_doUploadPackage(); }, 'YES', 'bg-warning txt-theme-aware');
            return;
        }
        this.fn_doUploadPackage();
    }

    fn_doUploadPackage() {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        // resolves unit + role + vehicle class (the class modal may open
        // first on an unmapped unit — the upload continues after the pick)
        this.fn_onCompile(() => this.fn_doUploadCompiled(v_andruavUnit));
    }

    fn_doUploadCompiled(v_andruavUnit) {
        const c_result = js_operation.m_compileResult;
        if (c_result === null || c_result.ok !== true) return;  // errors already shown
        const c_wire = fn_packageWire(c_result.package);
        // TASK-P5-01 / VG-03 — the ONE deploy verdict both send paths
        // share: re-verifies now (errors + un-acked warnings + the
        // template-run state, 20 anchors required) and re-checks the
        // compiled package on the wire
        const c_verdict = js_opVerify.fn_deployVerdict(undefined,
            { [c_result.package.role]: c_wire });
        if (c_verdict.ok !== true) {
            const c_shown = c_verdict.errors.slice(0, 5);
            fn_do_modal_alert('Upload Package',
                'The deploy gate refuses this package — not sent:\n' +
                c_shown.map((e) => `${e.path !== '' ? e.path + ' — ' : ''}${e.message}`).join('\n') +
                (c_verdict.errors.length > c_shown.length
                    ? `\n…and ${c_verdict.errors.length - c_shown.length} more` : ''));
            return;
        }
        // the nav adapter never swaps the mission the FC is flying (AUTO) nor
        // while DE-Pilot flies the drone (any AP mode). Plain GUIDED is fine.
        if (v_andruavUnit !== null && v_andruavUnit !== undefined) {
            if (v_andruavUnit.m_flightMode === js_andruavUnit.CONST_FLIGHT_CONTROL_AUTO) {
                fn_do_modal_alert('Upload Package',
                    'The unit is in AUTO — the flight controller will reject the mission load. Switch it to another mode first.');
                return;
            }
            if (fn_dePilotBlocksPlan(v_andruavUnit)) {
                fn_do_modal_alert('Upload Package',
                    'DE-Pilot is flying the drone — disable DE-Pilot before loading a package.');
                return;
            }
        }
        const c_op = c_result.package.op;
        const c_role = c_result.package.role;
        const c_missions = Object.keys(c_result.package.missions).join(', ');
        fn_do_modal_confirmation('Upload Package',
            `Send package '${c_op}' (role ${c_role}, missions: ${c_missions}) to this unit? It replaces the unit's package and its FC mission.`,
            function (p_approved) {
                if (p_approved !== true) return;
                // acked warning keys ride the 1085 upload for de_comm's journal
                AndruavClientFacade.API_uploadDEPackage(v_andruavUnit, c_wire, true,
                    js_opVerify.fn_ackKeys());
            }, 'YES', 'bg-danger txt-theme-aware');
    }

    render() {
        const c_op = js_operation.m_operation;
        const c_roles = js_operation.fn_roles();
        const c_role = this.fn_currentRole();
        const c_result = js_operation.m_compileResult;
        const c_load = js_operation.m_loadResult;

        // diag rows: compile result wins; otherwise the load/import result
        const c_diags = [];
        const c_src = (c_result !== null) ? c_result : c_load;
        if (c_src !== null) {
            for (const e of c_src.errors) {
                c_diags.push({ cls: 'text-danger', line: (e.path !== '' ? `${e.path} — ` : '') + e.message });
            }
            for (const w of c_src.warnings) {
                c_diags.push({ cls: 'text-warning', line: (w.path !== '' ? `${w.path} — ` : '') + w.message });
            }
        }

        let v_status = null;
        if (c_result !== null && c_result.ok === true) {
            const p = c_result.package;
            v_status = (
                <div className="text-success">
                    {`package '${p.op}' — role ${p.role} · missions ${Object.keys(p.missions).length} · fc_items ${p.fc_items.length} · ${p.hash}`}
                </div>
            );
        } else if (c_op !== null && c_result === null) {
            const c_count = c_roles.reduce((n, r) => n + js_operation.fn_missionList(r).length, 0);
            v_status = (
                <div className="txt-theme-aware">
                    {`operation '${c_op.op}' (${js_operation.m_source || 'file'}) — ${c_roles.length} role(s), ${c_count} mission(s)`}
                </div>
            );
        }

        const c_key = this.key;
        const c_static = this.fn_isStaticTab();   // SU-05 — nav tools are hidden on a static tab
        const { unit: c_fcUnit } = this.fn_unitAndVehicle();
        const c_wpview = fn_wpReadButtonView(c_fcUnit);
        // TASK-P5-01 — the verifier gate: errors and un-acked warnings
        // disable Op:Upload (the count goes on the button's title)
        const c_vgate = js_opVerify.fn_gate();
        const c_uploadTip = (c_vgate.errors > 0)
            ? `${c_vgate.errors} verifier error(s) — fix them before upload`
            : (c_vgate.pendingWarnings > 0)
                ? `${c_vgate.pendingWarnings} warning(s) need acknowledgement in the Verify list`
                : "Compile this tab's role and upload it to this tab's drone (1085)";
        return (
            <div key={'op' + c_key} className="css_margin_top_small">
                <EventBridge eventName={js_event.EE_operationUpdated} onEvent={() => this.fn_bump()} />
                <EventBridge eventName={js_event.EE_opVerifyUpdated} onEvent={() => this.fn_bump()} />
                <EventBridge eventName={js_event.EE_Mission_Saved} onEvent={(p) => this.fn_onMissionSaved(p)} />
                <EventBridge eventName={js_event.EE_mapMissionUpdate} onEvent={() => this.fn_bump()} />
                <EventBridge eventName={js_event.EE_onShapeEdited} onEvent={() => this.fn_bump()} />
                <EventBridge eventName={js_event.EE_msgFromUnit_WayPoints} onEvent={(p) => this.fn_onUnitWayPoints(p)} />
                <EventBridge eventName={js_event.EE_wpReadStatus} onEvent={(p) => this.fn_onWpReadStatus(p)} />
                <EventBridge eventName={js_event.EE_allocUpdated} onEvent={() => this.fn_bump()} />
                <div className="d-flex flex-wrap align-items-center column-gap-3 row-gap-2">
                    <div className="d-flex gap-1">
                        <button id='op_btn_reset' key={'op1b' + c_key} className="btn btn-danger btn-sm ctrlbtn"
                            title="Remove all plans from the map and clear the loaded operation"
                            type="button" onClick={() => this.fn_onReset()} >RESET</button>
                        {c_static === false && (
                            <button id='op_btn_clear_map' key={'op1c' + c_key} className="btn btn-warning btn-sm ctrlbtn" data-role="clear-map"
                                title="Remove the drawn plan from the map only (the operation and the unit are not touched) so the next waypoints start a new plan"
                                disabled={(this.props.p_mission?.m_all_mission_items_shaps?.length ?? 0) === 0}
                                type="button" onClick={() => this.fn_onClearMap()} >Clear map</button>
                        )}
                        {c_static === false && (
                            <button id='op_btn_read_fc' key={'op1d' + c_key} className={"btn btn-warning btn-sm ctrlbtn" + c_wpview.cls} data-role="read-fc"
                                title={c_wpview.title !== '' ? c_wpview.title : "Load the mission stored on this tab's drone flight controller (e.g. uploaded by Mission Planner) onto the map, then 'Add from map' to keep it as a mission"}
                                disabled={c_wpview.busy === true}
                                type="button" onClick={() => this.fn_onReadFC()} >{c_wpview.busy === true && <span className='spinner-border spinner-border-sm me-1'></span>}Read FC{c_wpview.label}</button>
                        )}
                    </div>
                    <div className="vr op-legacy-dup"></div>
                    {/* op-legacy-dup: duplicates of the workspace header / Deploy tab —
                     *  the workspace hides them (jsc_op_workspace.jsx), the classic planner keeps them */}
                    <div className="d-flex gap-1 op-legacy-dup">
                        <button id='op_btn_load' key={'op2' + c_key} className="btn btn-warning btn-sm ctrlbtn"
                            title="Load a .deop operation file"
                            type="button" onClick={() => this.fileRef.current.click()} >Op:Load</button>
                        <input type='file' accept='.deop,.json,.de' ref={this.fileRef} className="hidden"
                            onChange={(e) => this.fn_onLoadFile(e)} />
                        <button id='op_btn_save' key={'op3' + c_key} className="btn btn-info btn-sm ctrlbtn"
                            title="Save the current operation as .deop"
                            type="button" onClick={() => this.fn_onSave()} >Op:Save</button>
                        <button id='op_btn_cloud_save' key={'op7' + c_key} className="btn btn-info btn-sm ctrlbtn"
                            title="Save the current operation to cloud storage"
                            type="button" onClick={() => this.fn_onCloudSave()} >Op:CloudSave</button>
                        <button id='op_btn_cloud_load' key={'op8' + c_key} className="btn btn-info btn-sm ctrlbtn"
                            title="Load an operation from cloud storage"
                            type="button" onClick={() => this.fn_onCloudLoad()} >Op:CloudLoad</button>
                    </div>
                    <div className="vr"></div>
                    <div className="d-flex gap-1">
                        <button id='op_btn_compile' key={'op5' + c_key} className="btn btn-success btn-sm ctrlbtn op-legacy-dup"
                            title="Compile this tab's role for this tab's drone"
                            type="button" onClick={() => this.fn_onCompile()} >Op:Compile</button>
                        {c_static === false && (
                            <button id='op_btn_apply_all' key={'op5b' + c_key} className="btn btn-success btn-sm ctrlbtn"
                                title="Apply settings (altitude, speed, ...) to all waypoints on the map"
                                disabled={(this.props.p_mission?.m_all_mission_items_shaps?.length ?? 0) === 0}
                                type="button" onClick={() => fn_do_modal_apply_all(this.props.p_mission)} >Apply All</button>
                        )}
                        <button id='op_btn_upload_pkg' key={'op6' + c_key} className="btn btn-danger btn-sm ctrlbtn op-legacy-dup"
                            data-role="op-upload"
                            title={c_uploadTip}
                            disabled={c_vgate.ok !== true}
                            type="button" onClick={() => this.fn_onUploadPackage()} >
                            Op:Upload{c_vgate.errors > 0 ? ` (${c_vgate.errors})` : ''}</button>
                        <button id='op_btn_deploy' key={'op9' + c_key} className="btn btn-primary btn-sm ctrlbtn op-legacy-dup"
                            title="P4A-09: bind vehicles to roles and two-phase deploy the fleet (1094 PREPARE/START)"
                            type="button" onClick={() => js_dialogs.fn_showOpDeploy()} >Op:Deploy</button>
                    </div>
                    <label className="form-check-label d-flex align-items-center gap-1 text-muted ms-1"
                        title="P4B-05: this GCS collects sys.alloc.bid traffic and publishes the sector assignment (prec 2). Off = vehicles coordinate among themselves (prec 1)">
                        <input type="checkbox" className="form-check-input mt-0" data-role="alloc-coordinate"
                            checked={js_allocCoord.m_coordinate}
                            onChange={(e) => js_allocCoord.fn_setCoordinate(e.target.checked)} />
                        <small>Coordinate allocations</small>
                    </label>
                </div>
                {this.fn_renderAllocs(c_key)}
                {this.fn_renderMissions(c_role, c_key)}
                {this.fn_renderFences(c_key)}
                {this.fn_renderEvents(c_key)}
                {this.fn_renderActions(c_role, c_key)}
                {this.props.p_hideVerify !== true && (
                    <ClssVerifyFindings key={'opvf' + c_key} />)}
                {c_result !== null && c_result.ok === true && (
                    <ClssTemplatePreview
                        key={'optpl' + c_key}
                        p_package={c_result.package}
                        p_selected_unit={this.props.m_selected_unit} />
                )}
                <div className="css_margin_top_small"
                    style={{ maxHeight: '120px', overflowY: 'auto', fontSize: '12px' }}>
                    {v_status}
                    {this.state.m_cloudNote != null && (
                        <div className="text-success">{this.state.m_cloudNote}</div>
                    )}
                    {this.state.m_fcNote != null && (
                        <div className={this.state.m_fcNote.cls} data-role="fc-note">{this.state.m_fcNote.text}</div>
                    )}
                    {c_diags.map((d, i) => (
                        <div key={'opd' + i + c_key} className={d.cls}>{d.line}</div>
                    ))}
                </div>
            </div>
        );
    }
}
