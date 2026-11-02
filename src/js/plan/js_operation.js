/**
 * TASK-09 — js_operation: singleton holding the current de.operation/2
 * document for the planning page's v2 panel. Non-React, no DOM/map
 * imports — testable in Jest like the v1 codec. The one impure seam is
 * the TASK-SG-02 artifact write (fn_archiveOpArtifacts), which only
 * reads the session facade and quietly no-ops when it is absent.
 *
 * TASK-P6-01 — the document itself now lives in the op store
 * (core/mission/workspace/opStore.ts, decision U1); this class is the
 * adapter that keeps the legacy surface working: m_operation /
 * m_source / m_cloudId read the store, every edit is a store action
 * (undo/redo covered), and a store change re-broadcasts
 * EE_operationUpdated so existing listeners never notice the move.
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

import schema from '../core/mission/operation.v2.schema.json';
import { validateOperation, fn_missionIsSensor, KNOWN_RESERVED_EVENTS } from '../core/mission/validate';
import { SYS_EVENT_PAYLOADS, OP_EVENT_NAMES, SYS_EVENT_DESCS, OP_EVENT_DESCS } from '../core/mission/types';
import { compileOperation } from '../core/mission/compile';
import { fn_exportPlanV1 } from '../core/mission/exportV1';
import { fn_importPlanV1 } from '../core/mission/importV1';
import { js_opStore } from '../core/mission/workspace/opStore';
import { fn_opGraph, OPGRAPH_SCHEMA } from '../core/mission/graph/opGraph';
import { fn_opHash } from '../core/mission/packageHash';
import { fn_opsnapMissionId, fn_opgraphMissionId } from '../core/mission/replay/collect';
import * as js_session from '../state/session.js';
import { EVENTS as js_event } from '../events/js_eventList.js'
import { js_eventEmitter } from '../events/js_eventEmitter.js'

/** mission/role id shape — read from the schema (validate.ts convention). */
const RE_ID = new RegExp(schema.$defs.stepId.pattern);
const RESERVED_MISSION_ID = schema.$defs.reservedMissionTarget.const;

/** op name for a v1 import: the source minus a 'cloud:' prefix/extension —
 *  fn_opName inside the importer sanitizes the rest. */
function fn_opImportName(p_source) {
    const c_base = String(p_source ?? '').replace(/^cloud:/, '').replace(/\.[^.]*$/, '');
    return c_base === '' ? 'imported' : c_base;
}

class ClssOperation {
    m_compileResult = null;  // last CompileResult | null
    m_loadResult = null;     // last load/import result {ok, errors, warnings}
    // TASK-SG-02 — artifact dedup state (see fn_archiveOpArtifacts)
    m_opArtifactsSent = {};  // opHash -> {graphPkgs: true|false|null, snap: boolean}
    m_opGraphListRq = {};    // listing rq -> pending graph-row decision

    constructor() {
        // the last op the store broadcast — only an op-identity change is
        // an "operation updated" (selection/checks changes are not)
        this.m_lastStoreOp = js_opStore.fn_getSnapshot().op;
        js_opStore.fn_subscribe(() => this.fn_onStoreChanged());
        js_eventEmitter.fn_subscribe(js_event.EE_Mission_Loaded, this,
            (_me, p) => this.fn_onOpGraphListReply(p));
    }

    /**
     * The stored document lives in the op store (U1). The field names stay
     * so every existing reader/writer keeps working: a direct assignment
     * goes through the store's load action (validated like any load).
     */
    get m_operation() { return js_opStore.fn_getSnapshot().op; }
    set m_operation(p_op) { js_opStore.fn_dispatch({ type: 'load', op: p_op }); }

    /** where the op came from (file name / 'editor mission') — store file.name */
    get m_source() { return js_opStore.fn_getSnapshot().file.name ?? ''; }
    set m_source(p_source) { js_opStore.fn_dispatch({ type: 'setFile', file: { name: p_source ?? null } }); }

    /** P1F-02: cloud missions row id — re-saving updates it — store file.cloud_id */
    get m_cloudId() { return js_opStore.fn_getSnapshot().file.cloud_id ?? null; }
    set m_cloudId(p_id) { js_opStore.fn_dispatch({ type: 'setFile', file: { cloud_id: p_id ?? null } }); }

    /**
     * A store change the op store broadcast: only re-emit
     * EE_operationUpdated when the document identity changed (a selection
     * or checks update is not an op edit).
     */
    fn_onStoreChanged() {
        const c_op = js_opStore.fn_getSnapshot().op;
        if (c_op === this.m_lastStoreOp) return;
        this.m_lastStoreOp = c_op;
        // an edit made through the store (a view, undo/redo) invalidates
        // a previous compile — same as the adapter's own edit path
        this.m_compileResult = null;
        this.fn_notifyChanged();
    }

    /**
     * Notify listeners (the Op: panel) that the stored op state changed —
     * needed for callers outside the panel (mission-bar .deop load, cloud).
     */
    fn_notifyChanged() {
        js_eventEmitter.fn_dispatch(js_event.EE_operationUpdated);
    }

    fn_clear() {
        js_opStore.fn_dispatch({ type: 'reset' });
        this.m_compileResult = null;
        this.m_loadResult = null;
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
     * TASK-SG-02 — persist the op-level story-graph artifacts alongside a
     * cloud save (p_opts.run unset) or a deploy archive (p_opts.run set):
     *
     *   'de_opgraph'   — fn_opGraph output, meta {op, op_hash, schema}.
     *                    Pass p_opts.packages (role -> compiled {pkg:
     *                    wireString}) at deploy so the graph carries seq
     *                    ranges; those rows are marked meta.pkgs so a
     *                    later topology-only save never downgrades them.
     *   'de_operation' — p_opts.run only: the exact document that flew,
     *                    meta {op, op_hash, run} — one row per op version.
     *
     * Dedup is by op_hash: the deterministic row ids (fn_opsnapMissionId /
     * fn_opgraphMissionId in collect.ts) give the storage server a same-account upsert
     * target — a second save or deploy updates the one row, never adds
     * another. The graph write additionally passes an rq-correlated
     * metadata listing (fn_onOpGraphListReply) so an existing row for
     * the hash is skipped outright, and per-session state
     * (m_opArtifactsSent) drops repeat requests without even listing.
     *
     * Best effort — returns false when no facade is reachable
     * (offline/test), the doc fails to hash, or the doc does not hash
     * to p_opts.opHash (a deploy pins its artifacts to the run's hash).
     * @param {{op:object, opHash?:string, run?:string,
     *          packages?:object}} p_opts
     */
    fn_archiveOpArtifacts(p_opts) {
        const c_facade = js_session.fn_getAndruavFacade?.();
        if (c_facade === null || c_facade === undefined
            || typeof c_facade.API_saveMission !== 'function') return false;
        const c_op = (p_opts !== null && typeof p_opts === 'object') ? p_opts.op : null;
        if (c_op === null || c_op === undefined) return false;
        let c_opHash = null;
        try { c_opHash = fn_opHash(c_op); } catch (e) { c_opHash = null; }
        if (c_opHash === null) return false;
        if (typeof p_opts.opHash === 'string' && p_opts.opHash !== c_opHash) return false;

        const c_run = (typeof p_opts.run === 'string' && p_opts.run !== '') ? p_opts.run : null;
        const c_prev = this.m_opArtifactsSent[c_opHash]
            ?? (this.m_opArtifactsSent[c_opHash] = { graphPkgs: null, snap: false });

        // the run snapshot — the exact document that flew, once per
        // op version per session; the deterministic id still keeps the
        // row unique across sessions (a redeploy just refreshes meta.run)
        if (c_run !== null && c_prev.snap !== true) {
            c_facade.API_saveMission('_general_', fn_opsnapMissionId(c_opHash),
                `${c_op.op} snapshot`, c_op,
                { kind: 'de_operation',
                  meta: { op: c_op.op, op_hash: c_opHash, run: c_run } });
            c_prev.snap = true;
        }

        // the graph — a deploy passes the compiled packages so the graph
        // carries seq ranges (meta.pkgs marks that richer form)
        const c_pkgs = {};
        let c_hasPkgs = false;
        for (const [c_role, c_pkg] of Object.entries(p_opts.packages ?? {})) {
            const c_wire = typeof c_pkg === 'string' ? c_pkg : c_pkg?.pkg;
            if (typeof c_wire !== 'string') continue;
            try { c_pkgs[c_role] = JSON.parse(c_wire); c_hasPkgs = true; }
            catch (e) { /* a bad package row just loses its seq range */ }
        }

        // equal-or-poorer graph already sent this session — nothing to do
        if (c_prev.graphPkgs !== null
            && (c_prev.graphPkgs === true || c_hasPkgs === false)) return true;
        if (typeof c_facade.API_listMissions !== 'function') return false;
        // bound the pending set — an unanswered listing would linger
        const c_rqKeys = Object.keys(this.m_opGraphListRq);
        if (c_rqKeys.length >= 16) delete this.m_opGraphListRq[c_rqKeys[0]];
        const c_rq = `sgg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        this.m_opGraphListRq[c_rq] = {
            op: c_op, opHash: c_opHash, graphId: fn_opgraphMissionId(c_opHash),
            packages: c_hasPkgs ? c_pkgs : null,
        };
        c_facade.API_listMissions({ kind: 'de_opgraph', rq: c_rq });
        return true;
    }

    /**
     * EE_Mission_Loaded reply for a pending artifact check: skip the
     * write when a row with the same op_hash already exists — unless the
     * stored graph is topology-only and the new one carries seq ranges
     * (the deploy form upgrades it in place under the same row id).
     */
    fn_onOpGraphListReply(p_payload) {
        const c_rq = p_payload !== null && typeof p_payload === 'object' ? p_payload.rq : null;
        const c_pending = (typeof c_rq === 'string') ? this.m_opGraphListRq[c_rq] : undefined;
        if (c_pending === undefined) return;
        delete this.m_opGraphListRq[c_rq];
        const c_prev = this.m_opArtifactsSent[c_pending.opHash]
            ?? (this.m_opArtifactsSent[c_pending.opHash] = { graphPkgs: null, snap: false });
        // a same-session write may have landed while this listing flew
        if (c_prev.graphPkgs !== null
            && (c_prev.graphPkgs === true || c_pending.packages === null)) return;

        const c_rows = Array.isArray(p_payload.missions) ? p_payload.missions : [];
        const c_existing = c_rows.find((r) =>
            r !== null && typeof r === 'object' && r.meta?.op_hash === c_pending.opHash);
        if (c_existing !== undefined
            && (c_pending.packages === null || c_existing.meta?.pkgs === true)) {
            // stored row already covers this fidelity — skip the write
            c_prev.graphPkgs = c_existing.meta?.pkgs === true;
            return;
        }

        const c_facade = js_session.fn_getAndruavFacade?.();
        if (c_facade === null || c_facade === undefined
            || typeof c_facade.API_saveMission !== 'function') return;
        let c_graph = null;
        try {
            c_graph = fn_opGraph(c_pending.op, c_pending.packages ?? undefined);
        } catch (e) { c_graph = null; }
        if (c_graph === null) return;
        c_facade.API_saveMission('_general_', c_pending.graphId,
            `${c_pending.op.op} graph`, c_graph,
            { kind: 'de_opgraph',
              meta: { op: c_pending.op.op, op_hash: c_pending.opHash,
                      schema: OPGRAPH_SCHEMA,
                      ...(c_pending.packages !== null ? { pkgs: true } : {}) } });
        c_prev.graphPkgs = c_pending.packages !== null;
    }

    /**
     * Parse + validate .deop text. On success the doc is stored; on failure
     * the errors stay in m_loadResult for the panel to list verbatim.
     * @param {string} p_text    raw .deop JSON
     * @param {string} p_source  where it came from ('file', 'cloud:<name>', …)
     * @param {string} [p_cloudId] cloud missions row id when loaded from the
     *        cloud (P1F-02) — kept so a later Cloud Save updates the same row;
     *        file/editor loads always clear it.
     * @returns {{ok:boolean, errors:{path:string,message:string}[], warnings:{path:string,message:string}[]}}
     */
    fn_loadFromText(p_text, p_source, p_cloudId) {
        this.m_compileResult = null;
        // the source/cloud id is set even when the text turns out unusable
        // (the "load a broken file" flow keeps where it came from)
        const c_file = { name: p_source ?? 'file', cloud_id: p_cloudId ?? null };
        let parsed;
        try {
            parsed = JSON.parse(p_text);
        } catch (e) {
            js_opStore.fn_dispatch({ type: 'load', op: null, file: c_file });
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: `not valid JSON — ${e.message}` }],
                warnings: [],
            });
        }
        // MP-0363 (TASK-145): a v1 de_plan doc imports through the TASK-07
        // importer — the workspace load path is the only v1 file import
        // left now that the classic panel's mission-file loader is gone.
        if (parsed !== null && typeof parsed === 'object' && parsed.fileType === 'de_plan') {
            const c_imp = fn_importPlanV1(parsed, fn_opImportName(p_source));
            js_opStore.fn_dispatch({ type: 'load', op: c_imp.operation ?? null, file: c_file });
            const c_impNotes = c_imp.warnings.map((w) => ({ path: 'import', message: w }));
            if (c_imp.operation === undefined) {
                return this.fn_setLoadResult({
                    ok: false,
                    errors: c_impNotes.length > 0
                        ? c_impNotes
                        : [{ path: '', message: 'v1 plan could not be imported' }],
                    warnings: [],
                });
            }
            return this.fn_setLoadResult({ ok: true, errors: [], warnings: c_impNotes });
        }
        if (parsed === null || typeof parsed !== 'object' || parsed.fileType !== 'de_operation') {
            js_opStore.fn_dispatch({ type: 'load', op: null, file: c_file });
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: 'fileType', message: 'not a de_operation file' }],
                warnings: [],
            });
        }
        const v = validateOperation(parsed);
        js_opStore.fn_dispatch({
            type: 'load', op: v.ok === true ? v.operation : null, file: c_file,
        });
        return this.fn_setLoadResult({ ok: v.ok, errors: v.errors, warnings: v.warnings });
    }

    /**
     * Parse + merge a .deop into the already-loaded op instead of
     * replacing it — the "load another plan" half of CloudLoad: each new
     * op's missions are appended to the mission library so a later
     * Compile/Upload carries them all on the unit. When no op is stored
     * this is a plain fn_loadFromText. Roles/events/params merge like
     * fn_importMissionIntoOperation (existing keys win); an incoming
     * 'op.start' trigger degrades to 'manual' when the stored op already
     * has a start mission; a mission-id collision skips that mission
     * with a warning.
     * @returns the {ok, errors, warnings} shape plus `op` — the validated
     *          incoming doc (for map display; the stored doc is merged).
     */
    fn_mergeFromText(p_text, p_source, p_cloudId) {
        this.m_compileResult = null;
        if (this.m_operation === null) {
            const c_res = this.fn_loadFromText(p_text, p_source, p_cloudId);
            return { ...c_res, op: this.m_operation ?? undefined };
        }
        let parsed;
        try {
            parsed = JSON.parse(p_text);
        } catch (e) {
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: `not valid JSON — ${e.message}` }],
                warnings: [],
            });
        }
        let v;
        // MP-0363 (TASK-145): a v1 de_plan doc is converted by the TASK-07
        // importer, then merged exactly like an incoming de_operation.
        if (parsed !== null && typeof parsed === 'object' && parsed.fileType === 'de_plan') {
            const c_imp = fn_importPlanV1(parsed, fn_opImportName(p_source));
            const c_impNotes = c_imp.warnings.map((w) => ({ path: 'import', message: w }));
            v = (c_imp.operation === undefined)
                ? {
                    ok: false,
                    errors: c_impNotes.length > 0
                        ? c_impNotes
                        : [{ path: '', message: 'v1 plan could not be imported' }],
                    warnings: [],
                }
                : { ok: true, operation: c_imp.operation, warnings: c_impNotes };
        } else {
            if (parsed === null || typeof parsed !== 'object' || parsed.fileType !== 'de_operation') {
                return this.fn_setLoadResult({
                    ok: false,
                    errors: [{ path: 'fileType', message: 'not a de_operation file' }],
                    warnings: [],
                });
            }
            v = validateOperation(parsed);
        }
        if (v.ok !== true || v.operation === undefined) {
            return this.fn_setLoadResult({ ok: v.ok, errors: v.errors, warnings: v.warnings });
        }

        const c_new = v.operation;
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const warnings = [...v.warnings];
        const c_isStart = (m) => m !== null && typeof m === 'object' &&
            (m.trigger === 'op.start' || (m.trigger !== null && typeof m.trigger === 'object' && m.trigger.event === 'op.start'));
        // each role (drone) has its own start mission - check per role
        const c_hasStart = (p_role) => Object.values(c_op.missions?.[p_role] ?? {}).some((m) => c_isStart(m));

        for (const c_role of Object.keys(c_new.missions ?? {})) {
            if (c_op.roles === undefined) c_op.roles = {};
            if (c_op.roles[c_role] === undefined) {
                c_op.roles[c_role] = c_new.roles?.[c_role] ?? {};
            } else {
                const c_req = c_new.roles?.[c_role]?.requires ?? [];
                const c_existing = Array.isArray(c_op.roles[c_role].requires) ? c_op.roles[c_role].requires : [];
                const c_merged = [...new Set([...c_existing, ...c_req])].sort();
                if (c_merged.length > 0) c_op.roles[c_role].requires = c_merged;
                const c_vehNew = c_new.roles?.[c_role]?.vehicle;
                const c_veh = c_op.roles[c_role].vehicle;
                if (c_veh !== undefined && c_veh !== 'any' && c_vehNew !== undefined && c_vehNew !== c_veh) {
                    warnings.push({ path: `roles.${c_role}`, message: `role '${c_role}' is '${c_veh}' but the merged op assumes '${c_vehNew}'` });
                }
            }
            if (c_op.missions === undefined) c_op.missions = {};
            if (c_op.missions[c_role] === undefined) c_op.missions[c_role] = {};
            for (const c_mid of Object.keys(c_new.missions[c_role])) {
                if (c_op.missions[c_role][c_mid] !== undefined) {
                    warnings.push({ path: `missions.${c_role}.${c_mid}`, message: `mission '${c_mid}' already exists in role '${c_role}' — skipped` });
                    continue;
                }
                const c_m = JSON.parse(JSON.stringify(c_new.missions[c_role][c_mid]));
                if (c_hasStart(c_role) && c_isStart(c_m)) c_m.trigger = 'manual';
                c_op.missions[c_role][c_mid] = c_m;
            }
        }
        for (const c_key of ['events', 'params']) {
            if (c_new[c_key] === undefined) continue;
            if (c_op[c_key] === undefined) c_op[c_key] = {};
            for (const k of Object.keys(c_new[c_key])) {
                if (c_op[c_key][k] === undefined) c_op[c_key][k] = c_new[c_key][k];
            }
        }
        // TASK-P4A-12 — fences merge like missions: appended; a colliding
        // id is suffixed so no incoming fence is lost
        const c_fenceIds = new Set((Array.isArray(c_op.fences) ? c_op.fences : []).map((f) => f.id));
        for (const c_f of (Array.isArray(c_new.fences) ? c_new.fences : [])) {
            if (c_f === null || typeof c_f !== 'object') continue;
            let v_fid = c_f.id;
            if (c_fenceIds.has(v_fid)) {
                let v_n = 2;
                while (c_fenceIds.has(`${v_fid}_${v_n}`)) v_n += 1;
                v_fid = `${v_fid}_${v_n}`;
            }
            c_fenceIds.add(v_fid);
            if (!Array.isArray(c_op.fences)) c_op.fences = [];
            c_op.fences.push({ ...c_f, id: v_fid });
        }

        const v2 = validateOperation(c_op);
        if (v2.ok !== true) {
            return this.fn_setLoadResult({ ok: false, errors: v2.errors, warnings: [...warnings, ...v2.warnings] });
        }
        // a merge is an edit of the stored op (undoable through the store);
        // the file patch keeps the old source when none was given
        const c_edit = this.fn_commitEdit(v2.operation, { name: p_source });
        if (c_edit.ok !== true) return c_edit;
        const c_res = this.fn_setLoadResult({ ok: true, errors: [], warnings });
        return { ...c_res, op: c_new };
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
            js_opStore.fn_dispatch({ type: 'load', op: null, file: { cloud_id: null } });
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
            js_opStore.fn_dispatch({ type: 'load', op: null, file: { cloud_id: null } });
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: 'mission cannot be expressed as de.operation/2' }],
                warnings: importWarnings,
            });
        }
        const c_edit = this.fn_commitEdit(res.operation,
            { name: 'editor mission', cloud_id: null });
        if (c_edit.ok !== true) return c_edit;
        return this.fn_setLoadResult({ ok: true, errors: [], warnings: importWarnings });
    }

    /**
     * Merge the on-map v1 mission into the loaded op as a named mission —
     * the "draw several maps into one operation" flow the editor cannot
     * express otherwise. When no op is loaded the imported op is adopted
     * with the mission renamed from 'main' to p_missionName (trigger stays
     * 'op.start'); otherwise the mission is inserted into
     * missions[p_role][p_missionName] — with a 'manual' trigger when the op
     * already has missions — and roles/events/params are merged. The merge
     * happens on a clone re-validated by validateOperation, so a failed
     * merge leaves m_operation untouched.
     * @param {*} p_mission  ClssAndruavMissionPlan (owns fn_exportToDE_V1)
     * @param {*} p_andruavUnit  selected unit or null
     * @param {string} p_role  target role library ('solo' when the op has none)
     * @param {string} p_missionName  mission id — ^[a-z][a-z0-9_]*$, not 'standby'
     * @param {boolean} [p_overwrite]  allow replacing an existing mission of
     *        the same name (keeps its trigger) — used by the upload combo's
     *        "overwrite" pick
     * @returns the same {ok, errors, warnings} shape as fn_loadFromText
     */
    fn_importMissionIntoOperation(p_mission, p_andruavUnit, p_role, p_missionName, p_overwrite) {
        this.m_compileResult = null;
        if (p_mission === null || p_mission === undefined) {
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: 'no mission on the map to import' }],
                warnings: [],
            });
        }
        if (typeof p_missionName !== 'string' || !RE_ID.test(p_missionName)) {
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: 'missions', message: `mission name '${p_missionName}' must match ${RE_ID.source}` }],
                warnings: [],
            });
        }
        if (p_missionName === RESERVED_MISSION_ID) {
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: 'missions', message: `mission name '${RESERVED_MISSION_ID}' is reserved (branch target)` }],
                warnings: [],
            });
        }
        const c_plan_text = p_mission.fn_exportToDE_V1(p_andruavUnit);
        const res = fn_importPlanV1(JSON.parse(c_plan_text), p_missionName);
        const importWarnings = res.warnings.map((w) => ({ path: 'import', message: w }));
        if (res.operation === undefined) {
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: 'mission cannot be expressed as de.operation/2' }],
                warnings: importWarnings,
            });
        }

        const c_imp = res.operation;
        const c_mission = c_imp.missions.solo.main;

        if (this.m_operation === null) {
            // first mission — adopt the imported op under the given name and role
            const c_newRole = (typeof p_role === 'string' && p_role !== '') ? p_role : 'solo';
            if (!RE_ID.test(c_newRole)) {
                return this.fn_setLoadResult({
                    ok: false,
                    errors: [{ path: 'roles', message: `role name '${c_newRole}' must match ${RE_ID.source}` }],
                    warnings: importWarnings,
                });
            }
            c_imp.roles = { [c_newRole]: c_imp.roles.solo };
            c_imp.missions = { [c_newRole]: { [p_missionName]: c_mission } };
            const c_edit = this.fn_commitEdit(c_imp,
                { name: 'editor mission', cloud_id: null });
            if (c_edit.ok !== true) return c_edit;
            return this.fn_setLoadResult({ ok: true, errors: [], warnings: importWarnings });
        }

        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const warnings = [...importWarnings];
        const c_roles = Object.keys(c_op.roles ?? {});
        const c_role = (typeof p_role === 'string' && p_role !== '') ? p_role
            : (c_roles.length > 0 ? c_roles[0] : 'solo');
        if (c_op.roles === undefined) c_op.roles = {};
        if (c_op.roles[c_role] === undefined) {
            c_op.roles[c_role] = c_imp.roles.solo;
        } else {
            const c_req = c_imp.roles.solo.requires ?? [];
            const c_existing = Array.isArray(c_op.roles[c_role].requires) ? c_op.roles[c_role].requires : [];
            const c_merged = [...new Set([...c_existing, ...c_req])].sort();
            if (c_merged.length > 0) c_op.roles[c_role].requires = c_merged;
            const c_veh = c_op.roles[c_role].vehicle;
            if (c_veh !== undefined && c_veh !== 'any' && c_veh !== c_imp.roles.solo.vehicle) {
                warnings.push({ path: `roles.${c_role}`, message: `role '${c_role}' is '${c_veh}' but the imported mission assumes '${c_imp.roles.solo.vehicle}'` });
            }
        }
        if (c_op.missions === undefined) c_op.missions = {};
        if (c_op.missions[c_role] === undefined) c_op.missions[c_role] = {};
        const c_existing = c_op.missions[c_role][p_missionName];
        if (c_existing !== undefined && p_overwrite !== true) {
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: `missions.${c_role}.${p_missionName}`, message: `mission '${p_missionName}' already exists in role '${c_role}'` }],
                warnings,
            });
        }
        // a mission added to a non-empty role library must not auto-start
        // with it (each role = one drone has its own start mission); an
        // overwrite keeps the slot's original trigger
        const c_hasMissions = Object.keys(c_op.missions[c_role]).length > 0;
        c_mission.trigger = (c_existing !== undefined) ? c_existing.trigger : (c_hasMissions ? 'manual' : 'op.start');
        c_op.missions[c_role][p_missionName] = c_mission;
        if (c_imp.events !== undefined) {
            if (c_op.events === undefined) c_op.events = {};
            for (const ev of Object.keys(c_imp.events)) {
                if (c_op.events[ev] === undefined) c_op.events[ev] = c_imp.events[ev];
            }
        }
        if (c_imp.params !== undefined) {
            if (c_op.params === undefined) c_op.params = {};
            for (const k of Object.keys(c_imp.params)) {
                if (c_op.params[k] === undefined) c_op.params[k] = c_imp.params[k];
            }
        }
        const v = validateOperation(c_op);
        if (v.ok !== true) {
            return this.fn_setLoadResult({ ok: false, errors: v.errors, warnings: [...warnings, ...v.warnings] });
        }
        const c_edit = this.fn_commitEdit(v.operation);
        if (c_edit.ok !== true) return c_edit;
        return this.fn_setLoadResult({ ok: true, errors: [], warnings: [...warnings, ...v.warnings] });
    }

    // ------------------------------------------------------------------
    // Mission library editing — an operation holds several named missions
    // per role; each is drawn on the map, added under a name, and given a
    // trigger (start with the run, manual, or on an event) and a priority.
    // Every edit runs on a clone re-validated by validateOperation, so a
    // rejected edit leaves m_operation untouched.
    // ------------------------------------------------------------------

    /** 'op.start' | 'manual' | 'event' + the event name, from a stored trigger */
    fn_triggerInfo(p_trigger) {
        if (p_trigger === 'op.start' || p_trigger === undefined || p_trigger === null) {
            return { type: p_trigger === undefined || p_trigger === null ? 'manual' : 'op.start', event: '' };
        }
        if (p_trigger === 'manual') return { type: 'manual', event: '' };
        const ev = (typeof p_trigger === 'object') ? p_trigger.event : p_trigger;
        if (ev === 'op.start') return { type: 'op.start', event: '' };
        return { type: 'event', event: typeof ev === 'string' ? ev : '' };
    }

    /** the role's missions in declaration order: [{id, trigger, event, priority, steps}] */
    fn_missionList(p_role) {
        const lib = this.m_operation?.missions?.[p_role];
        if (lib === undefined || lib === null) return [];
        return Object.keys(lib).map((id) => {
            const m = lib[id];
            const t = this.fn_triggerInfo(m.trigger);
            return { id, trigger: t.type, event: t.event,
                     priority: typeof m.priority === 'number' ? m.priority : 0,
                     steps: Array.isArray(m.steps) ? m.steps.length : 0,
                     // SU-05: no nav/set step -> sensor mission (edited in the
                     // step editor, never opened on the map)
                     sensor: fn_missionIsSensor(m) };
        });
    }

    /** the stored mission object (read-only view — edits go through the fn_* helpers) */
    fn_getMission(p_role, p_id) {
        return this.m_operation?.missions?.[p_role]?.[p_id];
    }

    // ------------------------------------------------------------------
    // SU-05 — sensor missions (no nav/set steps) are written step-by-step
    // in the panel's sensor editor, not drawn on the map. Every edit runs
    // the same clone+validate+commit path as the mission library edits.
    // ------------------------------------------------------------------

    /**
     * Create a sensor mission in a role's library — the "New sensor" half
     * of the Missions box. When no op is loaded a minimal op holding just
     * this mission is created (like the first "Add from map" does); a new
     * role takes the tab's bound vehicle class so a static tab's role
     * carries vehicle:'static'.
     * @param {string} p_role     target role library
     * @param {string} p_name     mission id — ^[a-z][a-z0-9_]*$, not 'standby'
     * @param {string} [p_vehicle] bound vehicle class for a NEW role
     *        ('static' on a static-bound tab)
     * @returns the shared {ok, errors, warnings} result
     */
    fn_addSensorMission(p_role, p_name, p_vehicle) {
        this.m_compileResult = null;
        const c_name = (p_name ?? '').trim();
        if (!RE_ID.test(c_name)) {
            return this.fn_editError('missions', `mission name '${c_name}' must match ${RE_ID.source}`);
        }
        if (c_name === RESERVED_MISSION_ID) {
            return this.fn_editError('missions', `mission name '${RESERVED_MISSION_ID}' is reserved (branch target)`);
        }
        const c_role = (typeof p_role === 'string' && p_role !== '') ? p_role : 'solo';
        if (!RE_ID.test(c_role)) {
            return this.fn_editError('roles', `role name '${c_role}' must match ${RE_ID.source}`);
        }
        // a sensor step valid on its own: wait for a (never-sent) v1 channel
        // event, then end the pass — the operator edits it in place
        const fn_newRole = () => {
            const r = { count: 1 };
            if (typeof p_vehicle === 'string' && p_vehicle !== '') r.vehicle = p_vehicle;
            return r;
        };
        const fn_newMission = (p_first) => ({
            trigger: p_first ? 'op.start' : 'manual',
            steps: [{ id: 'wait', gate: { event: 'v1.0' }, timeout: 60, on_timeout: 'end' }],
            end: 'hold',
        });
        if (this.m_operation === null) {
            const c_op = {
                fileType: 'de_operation', schema: 'de.operation/2',
                op: c_name,
                roles: { [c_role]: fn_newRole() },
                missions: { [c_role]: { [c_name]: fn_newMission(true) } },
            };
            return this.fn_commitEdit(c_op, { name: 'sensor editor', cloud_id: null });
        }
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        if (c_op.roles === undefined) c_op.roles = {};
        if (c_op.roles[c_role] === undefined) c_op.roles[c_role] = fn_newRole();
        if (c_op.missions === undefined) c_op.missions = {};
        if (c_op.missions[c_role] === undefined) c_op.missions[c_role] = {};
        if (c_op.missions[c_role][c_name] !== undefined) {
            return this.fn_editError(`missions.${c_role}.${c_name}`,
                `mission '${c_name}' already exists in role '${c_role}'`);
        }
        const c_hasMissions = Object.keys(c_op.missions[c_role]).length > 0;
        c_op.missions[c_role][c_name] = fn_newMission(!c_hasMissions);
        return this.fn_commitEdit(c_op);
    }

    /**
     * Patch one step of a mission: keys in p_patch merge in (undefined
     * deletes the key); 'id' renames the step and repoints payload_from
     * references of later steps in the same mission. The store's
     * 'updateStep' reducer owns the merge (TASK-P6-03 map editor shares it).
     */
    fn_updateStep(p_role, p_id, p_stepIdx, p_patch) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        return this.fn_dispatchEdit({ type: 'updateStep', role: p_role, mission: p_id, index: p_stepIdx, patch: p_patch ?? {} });
    }

    /** append a step object to a mission (validated like every edit) */
    fn_addStep(p_role, p_id, p_step) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        return this.fn_dispatchEdit({ type: 'addStep', role: p_role, mission: p_id, step: p_step });
    }

    /** remove a step; validation refuses while another step still needs it */
    fn_removeStep(p_role, p_id, p_stepIdx) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        return this.fn_dispatchEdit({ type: 'deleteStep', role: p_role, mission: p_id, index: p_stepIdx });
    }

    /** move a step one position (p_dir = -1 up / +1 down) */
    fn_moveStep(p_role, p_id, p_stepIdx, p_dir) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        return this.fn_dispatchEdit({ type: 'moveStep', role: p_role, mission: p_id, index: p_stepIdx, dir: p_dir });
    }

    /**
     * P4F-01 — the operation's declared events for the panel's event rows:
     * [{name, persist ('run'|'ttl', default 'ttl'), fact, target, ttl_s}]
     * where `fact` is persist:'run' OR a target detection (implicit).
     */
    fn_eventList() {
        const c_events = this.m_operation?.events;
        if (c_events === undefined || c_events === null) return [];
        return Object.keys(c_events).map((name) => {
            const d = c_events[name] ?? {};
            return {
                name,
                persist: d.persist ?? 'ttl',
                fact: d.persist === 'run' || d.target !== undefined,
                target: d.target,
                ttl_s: d.ttl_s,
                payload: d.payload,
            };
        });
    }

    /**
     * P4F-01 — edit one event declaration: {persist:'run'|'ttl'|null,
     * payload:{field:type}|null}. null removes the key (persist back to the
     * 'ttl' default, payload back to undeclared). A target detection is
     * always a fact — clearing persist there just drops the explicit key.
     */
    fn_updateEvent(p_name, p_changes) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const c_decl = this.m_operation.events?.[p_name];
        if (c_decl === undefined || c_decl === null) {
            return this.fn_editError(`events.${p_name}`, 'event not declared');
        }
        return this.fn_dispatchEdit({ type: 'setEvent', name: p_name, changes: p_changes ?? {} });
    }

    /**
     * Autocomplete candidates for an event-name field (mission trigger,
     * gate, branch): the op's declared events first (detections labelled
     * by class), then the known reserved op.x/sys.x names sorted, each
     * with its payload keys as the label and a one-line 'what fires it'
     * as `desc`. [{value, label, desc}]
     */
    fn_eventNameSuggestions() {
        const c_declared = this.fn_eventList().map((ev) => {
            const c_sticky = ev.persist === 'run' ? '; stays true for the whole run' : '';
            return {
                value: ev.name,
                label: ev.target !== undefined
                    ? `declared · detects ${ev.target}`
                    : (ev.fact === true ? 'declared · fact' : 'declared'),
                desc: ev.target !== undefined
                    ? `declared detection — true while a '${ev.target}' sighting is fresh${c_sticky}`
                    : `declared event — raised by an emit step or the fleet${c_sticky}`,
            };
        });
        const c_reserved = [...KNOWN_RESERVED_EVENTS].sort().map((name) => ({
            value: name,
            label: OP_EVENT_NAMES.has(name)
                ? 'system'
                : `system · {${Object.keys(SYS_EVENT_PAYLOADS[name] ?? {}).join(', ')}}`,
            desc: OP_EVENT_DESCS[name] ?? SYS_EVENT_DESCS[name],
        }));
        return [...c_declared, ...c_reserved];
    }

    /**
     * '${event.p.<field>}' suggestions for a `when` condition — one entry per
     * payload field of the event the mission triggers on (the payload sits
     * under the envelope's `p`, OPERATION_V2 §roots). Declared events
     * take their fields from events.<name>.payload, sys.* events from the
     * reserved catalog (SYS_EVENT_PAYLOADS). Empty for op.x/v1.<n> (no
     * payload). [{value, label, desc}]
     */
    fn_eventPayloadSuggestions(p_event) {
        const c_decl = this.fn_eventList().find((e) => e.name === p_event);
        const c_payload = c_decl?.payload ?? SYS_EVENT_PAYLOADS[p_event] ?? null;
        if (c_payload === null || typeof c_payload !== 'object') return [];
        return Object.keys(c_payload).map((f) => ({
            // eslint-disable-next-line no-template-curly-in-string -- literal op syntax
            value: '${event.p.' + f + '}',
            label: `trigger payload · ${f}: ${c_payload[f]}`,
            desc: 'a field carried by the event that fired this mission',
        }));
    }

    // ------------------------------------------------------------------
    // TASK-P4A-12 — operation fences (op.fences): a fence shape drawn on
    // the map adopted into the operation ("use as operation fence" in the
    // fence editor). Same clone+validate+commit path as every other op
    // edit; a fence-only op is created when none is loaded.
    // ------------------------------------------------------------------

    /** the operation's fences in document order: [{id, shape, keep, hard, ...}] */
    fn_fenceList() {
        const c_f = this.m_operation?.fences;
        return Array.isArray(c_f) ? c_f : [];
    }

    /**
     * Adopt an OpFence (see js_op_fence.fn_opFenceFromShape). With no op
     * loaded a fence-only op is created (missions/roles come later). A
     * colliding id is suffixed (_2, _3, ...) - fence ids must be unique.
     * @returns the shared {ok, errors, warnings} result
     */
    fn_addFence(p_fence) {
        this.m_compileResult = null;
        if (p_fence === null || typeof p_fence !== 'object') {
            return this.fn_editError('fences', 'no fence to add');
        }
        const c_op = (this.m_operation === null)
            ? { fileType: 'de_operation', schema: 'de.operation/2', op: 'operation' }
            : JSON.parse(JSON.stringify(this.m_operation));
        if (!Array.isArray(c_op.fences)) c_op.fences = [];
        const c_ids = new Set(c_op.fences.map((f) => f.id));
        let v_id = typeof p_fence.id === 'string' && p_fence.id !== '' ? p_fence.id : 'fence';
        if (c_ids.has(v_id)) {
            let v_n = 2;
            while (c_ids.has(`${v_id}_${v_n}`)) v_n += 1;
            v_id = `${v_id}_${v_n}`;
        }
        c_op.fences.push({ ...p_fence, id: v_id });
        // a fence-only op starts its own file ref ('map fence')
        const c_file = (this.m_operation === null) ? { name: 'map fence', cloud_id: null } : undefined;
        const c_res = this.fn_commitEdit(c_op, c_file);
        // the stored fence (renamed id included) for the caller's feedback
        return (c_res.ok === true) ? { ...c_res, fence: c_op.fences[c_op.fences.length - 1] } : c_res;
    }

    /**
     * Upsert an OpFence: a fence with the same id is replaced in place
     * (keeping its document order), a new id is appended. p_previousId is
     * the id a re-edited shape was stored under - a rename drops the old
     * entry so the fence moves to its new id instead of duplicating.
     * With no op loaded a fence-only op is created, same as fn_addFence.
     * @returns the shared {ok, errors, warnings} result + {fence, updated}
     */
    fn_upsertFence(p_fence, p_previousId) {
        this.m_compileResult = null;
        if (p_fence === null || typeof p_fence !== 'object') {
            return this.fn_editError('fences', 'no fence to add');
        }
        const c_op = (this.m_operation === null)
            ? { fileType: 'de_operation', schema: 'de.operation/2', op: 'operation' }
            : JSON.parse(JSON.stringify(this.m_operation));
        if (!Array.isArray(c_op.fences)) c_op.fences = [];
        const v_id = (typeof p_fence.id === 'string' && p_fence.id !== '') ? p_fence.id : 'fence';
        if (typeof p_previousId === 'string' && p_previousId !== '' && p_previousId !== v_id) {
            const c_prev = c_op.fences.findIndex((f) => f !== null && f.id === p_previousId);
            if (c_prev >= 0) c_op.fences.splice(c_prev, 1);
        }
        const c_idx = c_op.fences.findIndex((f) => f !== null && f.id === v_id);
        if (c_idx >= 0) c_op.fences[c_idx] = { ...p_fence, id: v_id };
        else c_op.fences.push({ ...p_fence, id: v_id });
        // a fence-only op starts its own file ref ('map fence')
        const c_file = (this.m_operation === null) ? { name: 'map fence', cloud_id: null } : undefined;
        const c_res = this.fn_commitEdit(c_op, c_file);
        const c_stored = (c_idx >= 0) ? c_op.fences[c_idx] : c_op.fences[c_op.fences.length - 1];
        return (c_res.ok === true) ? { ...c_res, fence: c_stored, updated: c_idx >= 0 } : c_res;
    }

    /** remove an op fence by id; the fences key is dropped when the last one goes */
    fn_removeFence(p_id) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const c_idx = (Array.isArray(c_op.fences) ? c_op.fences : [])
            .findIndex((f) => f !== null && f.id === p_id);
        if (c_idx < 0) return this.fn_editError('fences', `no fence '${p_id}'`);
        c_op.fences.splice(c_idx, 1);
        if (c_op.fences.length === 0) delete c_op.fences;
        return this.fn_commitEdit(c_op);
    }

    /**
     * TASK-P3-04 — every `actions[]` row of a role's missions for the
     * action inspector: [{mission, step, stepIdx, actionIdx, on, do, with}]
     * in document order.
     */
    fn_actionList(p_role) {
        const out = [];
        const lib = this.m_operation?.missions?.[p_role];
        if (lib === undefined || lib === null) return out;
        for (const mid of Object.keys(lib)) {
            const steps = lib[mid].steps;
            if (!Array.isArray(steps)) continue;
            for (let s = 0; s < steps.length; ++s) {
                const acts = steps[s].actions;
                if (!Array.isArray(acts)) continue;
                for (let a = 0; a < acts.length; ++a) {
                    const act = acts[a];
                    out.push({
                        mission: mid, step: steps[s].id, stepIdx: s, actionIdx: a,
                        on: act.on, do: act.do, with: act.with,
                    });
                }
            }
        }
        return out;
    }

    /**
     * TASK-P3-04 — edit one action row's `with` (null/undefined removes the
     * key); goes through fn_commitEdit like every other op mutation so the
     * stored doc stays a valid operation and .deop save persists it.
     */
    fn_updateActionWith(p_role, p_mission, p_stepIdx, p_actionIdx, p_with) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const c_act = c_op.missions?.[p_role]?.[p_mission]?.steps?.[p_stepIdx]?.actions?.[p_actionIdx];
        if (c_act === undefined || c_act === null) {
            return this.fn_editError(
                `missions.${p_role}.${p_mission}.steps[${p_stepIdx}].actions[${p_actionIdx}]`,
                'action row not found');
        }
        if (p_with === null || p_with === undefined) delete c_act.with;
        else c_act.with = p_with;
        return this.fn_commitEdit(c_op);
    }

    /**
     * The shared tail of every store-backed edit: dispatch the action,
     * surface the result through m_loadResult (the panel renders it
     * verbatim) and notify — a refused edit still re-renders so its
     * errors show.
     */
    fn_dispatchEdit(p_action) {
        this.m_compileResult = null;
        const c_res = js_opStore.fn_dispatch(p_action);
        return this.fn_setLoadResult({
            ok: c_res.ok, errors: c_res.errors ?? [], warnings: c_res.warnings ?? [],
        });
    }

    /**
     * Validate a clone and adopt it (the whole-document 'commit' action —
     * used by the merge/import flows that rework several parts at once);
     * the shared {ok, errors, warnings} result. p_file patches the file
     * ref (a create-from-null flow sets its source tag).
     */
    fn_commitEdit(p_op, p_file) {
        return this.fn_dispatchEdit({ type: 'commit', op: p_op, file: p_file });
    }

    fn_editError(p_path, p_message) {
        return this.fn_setLoadResult({ ok: false, errors: [{ path: p_path, message: p_message }], warnings: [] });
    }

    /**
     * Edit one mission of a role: {name, trigger ('op.start'|'manual'|'event'),
     * event, priority}. Only one mission per role may start with the run -
     * choosing 'op.start' turns the previous one to 'manual'. A rename also
     * moves branch then/else references in the role to the new name.
     */
    fn_updateMission(p_role, p_id, p_changes) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const lib = this.m_operation.missions?.[p_role];
        if (lib === undefined || lib[p_id] === undefined) {
            return this.fn_editError(`missions.${p_role}`, `no mission '${p_id}' in role '${p_role}'`);
        }
        return this.fn_dispatchEdit({ type: 'updateMission', role: p_role, id: p_id, changes: p_changes ?? {} });
    }

    /** remove a mission; refused (by validation) while a branch still targets it */
    fn_deleteMission(p_role, p_id) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const lib = c_op.missions?.[p_role];
        if (lib === undefined || lib[p_id] === undefined) {
            return this.fn_editError(`missions.${p_role}`, `no mission '${p_id}' in role '${p_role}'`);
        }
        if (Object.keys(lib).length === 1) {
            if (Object.keys(c_op.roles ?? {}).length <= 1) {
                return this.fn_editError(`missions.${p_role}`,
                    `'${p_id}' is the only mission of the operation - use RESET to drop the whole operation`);
            }
            // the role's last mission: the role (drone slot) goes with it
            delete c_op.missions[p_role];
            delete c_op.roles[p_role];
            return this.fn_commitEdit(c_op);
        }
        delete lib[p_id];
        return this.fn_commitEdit(c_op);
    }

    /** true when p_name is a valid role/mission/op id */
    fn_isValidId(p_name) {
        return typeof p_name === 'string' && RE_ID.test(p_name);
    }

    /** rename a role (its roles{} entry and its mission library) */
    fn_renameRole(p_old, p_new) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const nn = (p_new ?? '').trim();
        if (!RE_ID.test(nn)) return this.fn_editError('roles', `role name '${nn}' must match ${RE_ID.source}`);
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        if (c_op.roles?.[p_old] === undefined) return this.fn_editError('roles', `no role '${p_old}'`);
        if (c_op.roles[nn] !== undefined) return this.fn_editError('roles', `role '${nn}' already exists`);
        const fn_rekey = (p_obj) => {
            if (p_obj === undefined || p_obj === null) return p_obj;
            const out = {};
            for (const k of Object.keys(p_obj)) out[k === p_old ? nn : k] = p_obj[k];
            return out;
        };
        c_op.roles = fn_rekey(c_op.roles);
        c_op.missions = fn_rekey(c_op.missions);
        // a fence scoped to the role follows the new name
        for (const c_f of (c_op.fences ?? [])) {
            if (Array.isArray(c_f?.roles)) {
                c_f.roles = c_f.roles.map((r) => (r === p_old ? nn : r));
            }
        }
        return this.fn_commitEdit(c_op);
    }

    /** rename the operation itself (its 'op' id) */
    fn_renameOperation(p_name) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const nn = (p_name ?? '').trim();
        if (!RE_ID.test(nn)) return this.fn_editError('op', `operation name '${nn}' must match ${RE_ID.source}`);
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        c_op.op = nn;
        return this.fn_commitEdit(c_op);
    }

    /**
     * One mission as a v1 de_plan (to open it in the map editor): a clone
     * holding only that mission, marked to start with the run, exported by
     * fn_exportPlanV1. Returns {plan} or {errors}.
     */
    fn_missionAsV1Plan(p_role, p_id, p_vehicle) {
        const lib = this.m_operation?.missions?.[p_role];
        if (lib === undefined || lib[p_id] === undefined) {
            return { errors: [`no mission '${p_id}' in role '${p_role}'`], warnings: [] };
        }
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const c_m = c_op.missions[p_role][p_id];
        c_m.trigger = 'op.start';
        c_op.missions = { [p_role]: { [p_id]: c_m } };
        // the single-role library makes every other declared role look
        // sensor-only — validating the op-wide end rule against this
        // truncated doc reports phantom end.then errors, and a v1 export
        // has no use for it anyway
        delete c_op.end;
        return fn_exportPlanV1(c_op, { role: p_role, vehicle: p_vehicle ?? 'copter' });
    }

    /**
     * Compile the stored op for a role on a vehicle class.
     * TASK-P3-04: p_opts.registry injects the selected unit's capability
     * registry (defaults to the Phase-1 stub inside compileOperation).
     * @returns CompileResult (errors are {path, message} for verbatim display)
     */
    fn_compile(p_role, p_vehicleClass, p_opts) {
        if (this.m_operation === null) {
            this.m_compileResult = {
                ok: false,
                errors: [{ path: 'operation', message: 'no operation loaded' }],
                warnings: [],
            };
        }
        else {
            this.m_compileResult = compileOperation(this.m_operation, { role: p_role, vehicle: p_vehicleClass }, p_opts);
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
