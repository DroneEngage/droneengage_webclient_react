/**
 * TASK-09 — js_operation: singleton holding the current de.operation/2
 * document for the planning page's v2 panel. Non-React, no DOM/map/session
 * imports — testable in Jest like the v1 codec.
 *
 * Flows:
 *   fn_loadFromText           .deop file text -> validate -> store
 *   fn_importCurrentMission   editor markers -> v1 de_plan -> TASK-07
 *                             importer -> store
 *   fn_compile                role + vehicle class -> CompileResult
 *   fn_exportText             stored doc, pretty-printed
 *
 * Results surface through m_loadResult / m_compileResult as {ok, errors,
 * warnings} where each diag is {path, message} — the panel renders them
 * verbatim.
 */

import { validateOperation } from '../core/mission/validate';
import { compileOperation } from '../core/mission/compile';
import { fn_importPlanV1 } from '../core/mission/importV1';
import { EVENTS as js_event } from '../events/js_eventList.js'
import { js_eventEmitter } from '../events/js_eventEmitter.js'

class ClssOperation {
    m_operation = null;      // parsed de.operation/2 doc
    m_compileResult = null;  // last CompileResult | null
    m_loadResult = null;     // last load/import result {ok, errors, warnings}
    m_source = '';           // where the op came from (file name / 'editor mission')

    /**
     * Notify listeners (the Op: panel) that the stored op state changed —
     * needed for callers outside the panel (mission-bar .deop load, cloud).
     */
    fn_notifyChanged() {
        js_eventEmitter.fn_dispatch(js_event.EE_operationUpdated);
    }

    fn_clear() {
        this.m_operation = null;
        this.m_compileResult = null;
        this.m_loadResult = null;
        this.m_source = '';
        this.fn_notifyChanged();
    }

    fn_hasOperation() {
        return this.m_operation !== null;
    }

    /**
     * Stores a load/import result and notifies listeners — the single exit
     * point for fn_loadFromText / fn_importCurrentMission.
     * @returns {object} p_result (also stored on m_loadResult)
     */
    fn_setLoadResult(p_result) {
        this.m_loadResult = p_result;
        this.fn_notifyChanged();
        return this.m_loadResult;
    }

    fn_roles() {
        if (this.m_operation === null) return [];
        return Object.keys(this.m_operation.roles ?? {});
    }

    /**
     * Parse + validate .deop text. On success the doc is stored; on failure
     * the errors stay in m_loadResult for the panel to list verbatim.
     * @returns {{ok:boolean, errors:{path:string,message:string}[], warnings:{path:string,message:string}[]}}
     */
    fn_loadFromText(p_text, p_source) {
        this.m_compileResult = null;
        this.m_source = p_source ?? 'file';
        let parsed;
        try {
            parsed = JSON.parse(p_text);
        } catch (e) {
            this.m_operation = null;
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: `not valid JSON — ${e.message}` }],
                warnings: [],
            });
        }
        if (parsed === null || typeof parsed !== 'object' || parsed.fileType !== 'de_operation') {
            this.m_operation = null;
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: 'fileType', message: 'not a de_operation file' }],
                warnings: [],
            });
        }
        const v = validateOperation(parsed);
        this.m_operation = v.ok === true ? v.operation : null;
        return this.fn_setLoadResult({ ok: v.ok, errors: v.errors, warnings: v.warnings });
    }

    /**
     * Convert the on-screen v1 mission into a v2 op: the mission's own
     * de_plan export feeds the TASK-07 importer — no second decode of the
     * map state.
     * @param {*} p_mission  ClssAndruavMissionPlan (owns fn_exportToDE_V1)
     * @param {*} p_andruavUnit  selected unit or null
     * @param {string} [p_name]  op name (stepId-shaped; defaults to 'current_mission')
     */
    fn_importCurrentMission(p_mission, p_andruavUnit, p_name) {
        this.m_compileResult = null;
        if (p_mission === null || p_mission === undefined) {
            this.m_operation = null;
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: 'no mission on the map to import' }],
                warnings: [],
            });
        }
        const c_plan_text = p_mission.fn_exportToDE_V1(p_andruavUnit);
        const res = fn_importPlanV1(JSON.parse(c_plan_text), p_name ?? 'current_mission');
        const importWarnings = res.warnings.map((w) => ({ path: 'import', message: w }));
        if (res.operation === undefined) {
            this.m_operation = null;
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: 'mission cannot be expressed as de.operation/2' }],
                warnings: importWarnings,
            });
        }
        this.m_operation = res.operation;
        this.m_source = 'editor mission';
        return this.fn_setLoadResult({ ok: true, errors: [], warnings: importWarnings });
    }

    /**
     * Compile the stored op for a role on a vehicle class.
     * @returns CompileResult (errors are {path, message} for verbatim display)
     */
    fn_compile(p_role, p_vehicleClass) {
        if (this.m_operation === null) {
            this.m_compileResult = {
                ok: false,
                errors: [{ path: 'operation', message: 'no operation loaded' }],
                warnings: [],
            };
        }
        else {
            this.m_compileResult = compileOperation(this.m_operation, { role: p_role, vehicle: p_vehicleClass });
        }
        this.fn_notifyChanged();
        return this.m_compileResult;
    }

    /** error helper for problems found outside compileOperation (e.g. unmapped vehicle class). */
    fn_setCompileError(p_path, p_message) {
        this.m_compileResult = { ok: false, errors: [{ path: p_path, message: p_message }], warnings: [] };
        this.fn_notifyChanged();
        return this.m_compileResult;
    }

    /** the stored doc pretty-printed (what Save .deop writes), or null. */
    fn_exportText() {
        if (this.m_operation === null) return null;
        return JSON.stringify(this.m_operation, null, 2);
    }
}

export const js_operation = new ClssOperation();
