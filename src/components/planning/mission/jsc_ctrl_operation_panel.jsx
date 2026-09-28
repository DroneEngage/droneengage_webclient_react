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
} from '../../../js/app/js_main.js'
import { js_operation } from '../../../js/plan/js_operation.js'
import { fn_classFromAndruav } from '../../../js/core/mission/vehicleClass'
import { fn_packageWire } from '../../../js/core/mission/packageHash'
import { AndruavClientFacade } from '../../../js/protocol/server_comm/js_andruav_facade.js'

/**
 * TASK-09 — minimal de.operation/2 panel for the planning page.
 * Mounted beside ClssSingleMissionControlBar in jsc_ctrl_single_plan_header
 * (the control bar itself is left untouched) and gated on
 * CONST_EXPERIMENTAL_FEATURES_ENABLED by the parent.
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
export class ClssOperationPanel extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_role: '',
        };
        this.key = Math.random().toString();
        this.fileRef = React.createRef();
    }

    fn_bump() {
        this.setState({ m_update: this.state.m_update + 1 });
    }

    /** role the Compile button binds: the dropdown's choice, else the op's first. */
    fn_currentRole(p_roles) {
        if (p_roles.includes(this.state.m_role)) return this.state.m_role;
        return p_roles.length > 0 ? p_roles[0] : '';
    }

    /**
     * Import the on-map v1 mission as a v2 op — the mission's own
     * fn_exportToDE_V1 feeds the TASK-07 importer (no second decode).
     */
    fn_onImportMission() {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        js_operation.fn_importCurrentMission(this.props.p_mission, v_andruavUnit);
        this.setState({ m_role: '' });
        this.fn_bump();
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
     * Own file input + FileReader — NOT fn_readMissionFile (that path is
     * bound to .de and the v1 importer). A v1 .de_plan file dropped here is
     * offered to the mission editor instead.
     */
    fn_onLoadFile(e) {
        const files = e.target.files;
        e.target.value = ''; // the same file must re-fire onChange
        if (files === null || files === undefined || files.length === 0) return;
        const file = files[0];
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
                    }, 'YES', 'bg-info txt-theme-aware');
                return;
            }
            js_operation.fn_loadFromText(text, file.name);
            Me.setState({ m_role: '' });
            Me.fn_bump();
        };
        reader.readAsArrayBuffer(file);
    }

    /**
     * Compile the loaded op against the selected unit. The binding's
     * vehicle class comes from the unit's Andruav VEHICLE_* type.
     */
    fn_onCompile() {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        if (v_andruavUnit === null || v_andruavUnit === undefined) {
            fn_do_modal_alert('Compile Operation', 'Please select a drone unit first.');
            return;
        }
        const c_cls = fn_classFromAndruav(v_andruavUnit.m_VehicleType);
        if (c_cls.vehicle === undefined) {
            js_operation.fn_setCompileError('binding.vehicle',
                c_cls.warn ?? 'cannot map the unit vehicle type to a v2 vehicle class');
            this.fn_bump();
            return;
        }
        js_operation.fn_compile(this.fn_currentRole(js_operation.fn_roles()), c_cls.vehicle);
        this.fn_bump();
    }

    /**
     * TASK-P2-03 developer entry — compile the selected role and send the
     * package to the unit's supervisor as DE_Package_Upload (1085).
     * Replaced by the deploy flow in P4A-09/P6.
     */
    fn_onUploadPackage() {
        this.fn_onCompile();   // resolves unit + role + vehicle class
        const c_result = js_operation.m_compileResult;
        if (c_result === null || c_result.ok !== true) return;  // errors already shown
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.m_selected_unit);
        // the nav adapter never swaps the mission the FC is flying (AUTO) nor
        // while DE-Pilot flies the drone (any AP mode). Plain GUIDED is fine.
        if (v_andruavUnit !== null && v_andruavUnit !== undefined) {
            if (v_andruavUnit.m_flightMode === js_andruavUnit.CONST_FLIGHT_CONTROL_AUTO) {
                fn_do_modal_alert('Upload Package',
                    'The unit is in AUTO — the flight controller will reject the mission load. Switch it to another mode first.');
                return;
            }
            if (v_andruavUnit.m_de_pilot_enabled === true) {
                fn_do_modal_alert('Upload Package',
                    'DE-Pilot is flying the drone — disable DE-Pilot before loading a package.');
                return;
            }
        }
        const c_wire = fn_packageWire(c_result.package);
        const c_op = c_result.package.op;
        const c_role = c_result.package.role;
        fn_do_modal_confirmation('Upload Package',
            `Send package '${c_op}' (role ${c_role}) to this unit? Its FC mission will be overwritten.`,
            function (p_approved) {
                if (p_approved !== true) return;
                AndruavClientFacade.API_uploadDEPackage(v_andruavUnit, c_wire, true);
            }, 'YES', 'bg-danger txt-theme-aware');
    }

    render() {
        const c_op = js_operation.m_operation;
        const c_roles = js_operation.fn_roles();
        const c_role = this.fn_currentRole(c_roles);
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
            const v_missions = c_op.missions !== null && c_op.missions !== undefined ? Object.keys(c_op.missions) : [];
            v_status = (
                <div className="txt-theme-aware">
                    {`operation '${c_op.op}' (${js_operation.m_source || 'file'}) — ${c_roles.length} role(s), ${v_missions.length} mission(s)`}
                </div>
            );
        }

        const c_key = this.key;
        return (
            <div key={'op' + c_key} className="css_margin_top_small">
                <EventBridge eventName={js_event.EE_operationUpdated} onEvent={() => this.fn_bump()} />
                <div className="d-flex flex-wrap gap-1 align-items-center">
                    <button id='op_btn_import' key={'op1' + c_key} className="btn btn-primary btn-sm ctrlbtn"
                        title="Import the on-map mission as a de.operation/2 document"
                        type="button" onClick={() => this.fn_onImportMission()} >Op:Import</button>
                    <button id='op_btn_load' key={'op2' + c_key} className="btn btn-warning btn-sm ctrlbtn"
                        title="Load a .deop operation file"
                        type="button" onClick={() => this.fileRef.current.click()} >Op:Load</button>
                    <input type='file' accept='.deop,.json,.de' ref={this.fileRef} className="hidden"
                        onChange={(e) => this.fn_onLoadFile(e)} />
                    <button id='op_btn_save' key={'op3' + c_key} className="btn btn-info btn-sm ctrlbtn"
                        title="Save the current operation as .deop"
                        type="button" onClick={() => this.fn_onSave()} >Op:Save</button>
                    {c_roles.length > 1 && (
                        <select id='op_role' key={'op4' + c_key} className="form-select form-select-sm w-auto"
                            value={c_role} title="Role to compile"
                            onChange={(e) => this.setState({ m_role: e.target.value })}>
                            {c_roles.map((r) => (<option key={'opr' + r + c_key} value={r}>{r}</option>))}
                        </select>
                    )}
                    <button id='op_btn_compile' key={'op5' + c_key} className="btn btn-success btn-sm ctrlbtn"
                        title="Compile the operation against the selected unit"
                        type="button" onClick={() => this.fn_onCompile()} >Op:Compile</button>
                    <button id='op_btn_upload_pkg' key={'op6' + c_key} className="btn btn-danger btn-sm ctrlbtn"
                        title="DEV: compile and upload the package to the unit supervisor (1085)"
                        type="button" onClick={() => this.fn_onUploadPackage()} >Op:Upload</button>
                </div>
                <div className="css_margin_top_small"
                    style={{ maxHeight: '120px', overflowY: 'auto', fontSize: '12px' }}>
                    {v_status}
                    {c_diags.map((d, i) => (
                        <div key={'opd' + i + c_key} className={d.cls}>{d.line}</div>
                    ))}
                </div>
            </div>
        );
    }
}
