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

import schema from '../core/mission/operation.v2.schema.json';
import { validateOperation, fn_missionIsSensor } from '../core/mission/validate';
import { compileOperation } from '../core/mission/compile';
import { fn_exportPlanV1 } from '../core/mission/exportV1';
import { fn_importPlanV1 } from '../core/mission/importV1';
import { EVENTS as js_event } from '../events/js_eventList.js'
import { js_eventEmitter } from '../events/js_eventEmitter.js'

/** mission/role id shape — read from the schema (validate.ts convention). */
const RE_ID = new RegExp(schema.$defs.stepId.pattern);
const RESERVED_MISSION_ID = schema.$defs.reservedMissionTarget.const;
const RE_EVENT = new RegExp(schema.$defs.eventName.pattern);

class ClssOperation {
    m_operation = null;      // parsed de.operation/2 doc
    m_compileResult = null;  // last CompileResult | null
    m_loadResult = null;     // last load/import result {ok, errors, warnings}
    m_source = '';           // where the op came from (file name / 'editor mission')
    m_cloudId = null;        // P1F-02: cloud missions row id — re-saving updates it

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
        this.m_cloudId = null;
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
     * @param {string} p_text    raw .deop JSON
     * @param {string} p_source  where it came from ('file', 'cloud:<name>', …)
     * @param {string} [p_cloudId] cloud missions row id when loaded from the
     *        cloud (P1F-02) — kept so a later Cloud Save updates the same row;
     *        file/editor loads always clear it.
     * @returns {{ok:boolean, errors:{path:string,message:string}[], warnings:{path:string,message:string}[]}}
     */
    fn_loadFromText(p_text, p_source, p_cloudId) {
        this.m_compileResult = null;
        this.m_source = p_source ?? 'file';
        this.m_cloudId = p_cloudId ?? null;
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
        if (parsed === null || typeof parsed !== 'object' || parsed.fileType !== 'de_operation') {
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: 'fileType', message: 'not a de_operation file' }],
                warnings: [],
            });
        }
        const v = validateOperation(parsed);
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
        this.m_operation = v2.operation;
        this.m_source = p_source ?? this.m_source;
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
            this.m_operation = null;
            this.m_cloudId = null;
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
            this.m_cloudId = null;
            return this.fn_setLoadResult({
                ok: false,
                errors: [{ path: '', message: 'mission cannot be expressed as de.operation/2' }],
                warnings: importWarnings,
            });
        }
        this.m_operation = res.operation;
        this.m_source = 'editor mission';
        this.m_cloudId = null;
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
            this.m_operation = c_imp;
            this.m_source = 'editor mission';
            this.m_cloudId = null;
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
        this.m_operation = v.operation;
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
            this.m_source = 'sensor editor';
            this.m_cloudId = null;
            return this.fn_commitEdit(c_op);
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
     * references of later steps in the same mission.
     */
    fn_updateStep(p_role, p_id, p_stepIdx, p_patch) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const c_mis = c_op.missions?.[p_role]?.[p_id];
        const c_step = c_mis?.steps?.[p_stepIdx];
        if (c_mis === undefined || c_mis === null || !Array.isArray(c_mis.steps)) {
            return this.fn_editError(`missions.${p_role}.${p_id}`, 'mission not found');
        }
        if (c_step === undefined || c_step === null) {
            return this.fn_editError(`missions.${p_role}.${p_id}.steps[${p_stepIdx}]`, 'step not found');
        }
        const c_path = `missions.${p_role}.${p_id}.steps[${p_stepIdx}]`;
        const c_ch = p_patch ?? {};
        if (c_ch.id !== undefined && c_ch.id !== c_step.id) {
            const nn = c_ch.id;
            if (!RE_ID.test(nn)) {
                return this.fn_editError(`${c_path}.id`, `step id '${nn}' must match ${RE_ID.source}`);
            }
            if (c_mis.steps.some((s, i) => i !== p_stepIdx && s.id === nn)) {
                return this.fn_editError(`${c_path}.id`, `step id '${nn}' already used in this mission`);
            }
            for (const s of c_mis.steps) {
                if (s !== c_step && s.payload_from === c_step.id) s.payload_from = nn;
            }
            c_step.id = nn;
        }
        for (const k of Object.keys(c_ch)) {
            if (k === 'id') continue;
            if (c_ch[k] === undefined) delete c_step[k];
            else c_step[k] = c_ch[k];
        }
        return this.fn_commitEdit(c_op);
    }

    /** append a step object to a mission (validated like every edit) */
    fn_addStep(p_role, p_id, p_step) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const c_mis = c_op.missions?.[p_role]?.[p_id];
        if (c_mis === undefined || c_mis === null || !Array.isArray(c_mis.steps)) {
            return this.fn_editError(`missions.${p_role}.${p_id}`, 'mission not found');
        }
        c_mis.steps.push(p_step);
        return this.fn_commitEdit(c_op);
    }

    /** remove a step; validation refuses while another step still needs it */
    fn_removeStep(p_role, p_id, p_stepIdx) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const c_mis = c_op.missions?.[p_role]?.[p_id];
        if (c_mis === undefined || c_mis === null || !Array.isArray(c_mis.steps)
            || p_stepIdx < 0 || p_stepIdx >= c_mis.steps.length) {
            return this.fn_editError(`missions.${p_role}.${p_id}.steps[${p_stepIdx}]`, 'step not found');
        }
        c_mis.steps.splice(p_stepIdx, 1);
        return this.fn_commitEdit(c_op);
    }

    /** move a step one position (p_dir = -1 up / +1 down) */
    fn_moveStep(p_role, p_id, p_stepIdx, p_dir) {
        if (this.m_operation === null) return this.fn_editError('', 'no operation loaded');
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const c_mis = c_op.missions?.[p_role]?.[p_id];
        const c_to = p_stepIdx + p_dir;
        if (c_mis === undefined || c_mis === null || !Array.isArray(c_mis.steps)
            || p_stepIdx < 0 || p_stepIdx >= c_mis.steps.length
            || c_to < 0 || c_to >= c_mis.steps.length) {
            return this.fn_editError(`missions.${p_role}.${p_id}.steps[${p_stepIdx}]`, 'step not found');
        }
        const t = c_mis.steps[p_stepIdx];
        c_mis.steps[p_stepIdx] = c_mis.steps[c_to];
        c_mis.steps[c_to] = t;
        return this.fn_commitEdit(c_op);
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
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const c_decl = c_op.events?.[p_name];
        if (c_decl === undefined || c_decl === null) {
            return this.fn_editError(`events.${p_name}`, 'event not declared');
        }
        const ch = p_changes ?? {};
        if (ch.persist !== undefined) {
            if (ch.persist === null) delete c_decl.persist;
            else c_decl.persist = ch.persist;
            // a fact never expires — the two meanings cannot coexist
            if (c_decl.persist === 'run') delete c_decl.ttl_s;
        }
        if (ch.payload !== undefined) {
            if (ch.payload === null) delete c_decl.payload;
            else if (typeof ch.payload !== 'object' || Array.isArray(ch.payload)) {
                return this.fn_editError(`events.${p_name}.payload`, 'payload must be an object {field: type}');
            } else c_decl.payload = ch.payload;
        }
        return this.fn_commitEdit(c_op);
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
        if (this.m_operation === null) {
            this.m_source = 'map fence';
            this.m_cloudId = null;
        }
        const c_res = this.fn_commitEdit(c_op);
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
        if (this.m_operation === null) {
            this.m_source = 'map fence';
            this.m_cloudId = null;
        }
        const c_res = this.fn_commitEdit(c_op);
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

    /** validate a clone and adopt it; the shared {ok, errors, warnings} result */
    fn_commitEdit(p_op) {
        this.m_compileResult = null;
        const v = validateOperation(p_op);
        if (v.ok !== true) {
            return this.fn_setLoadResult({ ok: false, errors: v.errors, warnings: v.warnings });
        }
        this.m_operation = v.operation;
        return this.fn_setLoadResult({ ok: true, errors: [], warnings: v.warnings });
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
        const c_op = JSON.parse(JSON.stringify(this.m_operation));
        const lib = c_op.missions?.[p_role];
        if (lib === undefined || lib[p_id] === undefined) {
            return this.fn_editError(`missions.${p_role}`, `no mission '${p_id}' in role '${p_role}'`);
        }
        const ch = p_changes ?? {};
        const m = lib[p_id];

        if (ch.trigger !== undefined) {
            if (ch.trigger === 'op.start') {
                for (const other of Object.keys(lib)) {
                    if (other !== p_id && this.fn_triggerInfo(lib[other].trigger).type === 'op.start') {
                        lib[other].trigger = 'manual';
                    }
                }
                m.trigger = 'op.start';
            } else if (ch.trigger === 'manual') {
                m.trigger = 'manual';
            } else if (ch.trigger === 'event') {
                const ev = (ch.event ?? '').trim();
                if (!RE_EVENT.test(ev)) {
                    return this.fn_editError(`missions.${p_role}.${p_id}.trigger`,
                        `event name '${ev}' must be dotted, e.g. person.candidate`);
                }
                m.trigger = (typeof m.trigger === 'object' && m.trigger !== null)
                    ? { ...m.trigger, event: ev } : { event: ev };
                if (c_op.events === undefined) c_op.events = {};
                if (c_op.events[ev] === undefined) c_op.events[ev] = {};
            } else {
                return this.fn_editError(`missions.${p_role}.${p_id}.trigger`, `unknown trigger '${ch.trigger}'`);
            }
        }

        if (ch.priority !== undefined) {
            const pr = Number(ch.priority);
            if (!Number.isInteger(pr)) {
                return this.fn_editError(`missions.${p_role}.${p_id}.priority`, 'priority must be a whole number');
            }
            m.priority = pr;
        }

        // SU-05 — sensor-mission fields edited in the step editor: end
        // (hold|repeat), repeat_min_s and on_exit. null removes the
        // optional ones; end is required so null is refused.
        if (ch.end !== undefined) {
            if (ch.end === null) {
                return this.fn_editError(`missions.${p_role}.${p_id}.end`, 'end is required');
            }
            m.end = ch.end;
        }
        for (const k of ['repeat_min_s', 'on_exit']) {
            if (ch[k] === undefined) continue;
            if (ch[k] === null) delete m[k];
            else m[k] = ch[k];
        }

        if (ch.name !== undefined && ch.name !== p_id) {
            const nn = ch.name.trim();
            if (!RE_ID.test(nn)) {
                return this.fn_editError(`missions.${p_role}`, `mission name '${nn}' must match ${RE_ID.source}`);
            }
            if (nn === RESERVED_MISSION_ID) {
                return this.fn_editError(`missions.${p_role}`, `mission name '${RESERVED_MISSION_ID}' is reserved (branch target)`);
            }
            if (lib[nn] !== undefined) {
                return this.fn_editError(`missions.${p_role}`, `mission '${nn}' already exists in role '${p_role}'`);
            }
            // rebuild keeping the order; point branches at the new name
            const renamed = {};
            for (const k of Object.keys(lib)) renamed[k === p_id ? nn : k] = lib[k];
            for (const k of Object.keys(renamed)) {
                for (const st of renamed[k].steps ?? []) {
                    if (st.branch && typeof st.branch === 'object') {
                        if (st.branch.then === p_id) st.branch.then = nn;
                        if (st.branch.else === p_id) st.branch.else = nn;
                    }
                }
            }
            c_op.missions[p_role] = renamed;
        }
        return this.fn_commitEdit(c_op);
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
