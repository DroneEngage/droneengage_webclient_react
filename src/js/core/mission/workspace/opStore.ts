/**
 * TASK-P6-01 — opStore: the operation workspace model store (decision U1).
 *
 * One typed copy of the de.operation/2 document that every workspace view
 * (flow, map, library, deploy, run, replay) reads and writes — never a
 * second copy per view. Pure like the rest of core/mission: no DOM, no
 * session, no event emitter; it runs unchanged in the browser and in
 * Jest. js_operation.js is the impure adapter that bridges it to the
 * classic panel (EE_operationUpdated) — its public API is unchanged.
 *
 * Semantics:
 *   - every mutation is a named action through fn_dispatch(); each is a
 *     pure reducer producing the next document with structural sharing
 *     (untouched subtrees keep their identity) and no input mutation
 *   - the produced document is re-validated by validateOperation before
 *     it is stored; a rejected edit leaves the state untouched and the
 *     errors come back in the dispatch result (the js_operation.js
 *     clone+validate+commit contract, moved into the store)
 *   - undo/redo <= C_HISTORY_MAX steps covering every committed edit;
 *     consecutive edits carrying the same `group` key within
 *     C_UNDO_GROUP_MS are one undo step (typing in one field)
 *   - React subscribes with fn_subscribe + fn_getSnapshot through the
 *     useOpStore hook (src/js/hooks/), same shape as unitStore.js
 *   - live-check results (validate + verify) are stored under `checks`
 *     by the impure js_opChecks wiring; views read them, never recompute
 */

import schema from '../operation.v2.schema.json';
import { fn_missionIsSensor, validateOperation, type ValidationError } from '../validate';
import { RE_MISSION_COLOR, CONST_DETACHED_ROLE, fn_mapMissionColor } from './mapProjection';
import type {
    BranchStep, EmitStep, EventDecl, GateStep, HandlerKey, Mission, Operation, OperationEnd,
    OpFence, Phase, Step, TriggerRef,
} from '../types';
import type { Finding } from '../verify/types';
import { fn_runOpHash } from '../runOpHash';
import { fn_renamePlaceRefs } from '../places/usage';
import type { RoleBinding } from '../deploy/deployTypes';
import {
    fn_deployWizardInitial, fn_deploySanitizeBinding, fn_deployBindingEqual,
    fn_deployInputsEqual,
    type DeployWizardState,
} from '../deploy/deployWizard';

/** undo history depth (decision U1). */
const C_HISTORY_MAX = 100;
/** same `group` key edits closer than this are one undo step. */
const C_UNDO_GROUP_MS = 1000;

/** mission/role/op id shape — read from the schema (validate.ts convention). */
const RE_ID = new RegExp(
    (schema.$defs as Record<string, { pattern?: string }>).stepId.pattern as string);
const RE_EVENT = new RegExp(
    (schema.$defs as Record<string, { pattern?: string }>).eventName.pattern as string);
const RE_RESERVED_EVENT = new RegExp(
    (schema.$defs as Record<string, { pattern?: string }>).reservedEventName.pattern as string);
const RESERVED_MISSION_ID =
    (schema.$defs as Record<string, { const?: string }>).reservedMissionTarget.const as string;

/* ------------------------------------------------------------------ *
 *  State                                                             *
 * ------------------------------------------------------------------ */

/** where the document came from / what save targets (file name or source tag, cloud row). */
export interface OpFileRef {
    name?: string;
    cloud_id?: string;
}

/**
 * A file patch carried by load/commit/markSaved/setFile: a key left
 * undefined keeps its current value, null clears it.
 */
export interface OpFilePatch {
    name?: string | null;
    cloud_id?: string | null;
}

/** the shared selection every view highlights (decision U2). */
export interface OpSelection {
    role?: string;
    mission?: string;
    step?: string;
}

/** the latest live-check output — written by js_opChecks, read by views. */
export interface OpChecks {
    /** validateOperation diagnostics of the stored document. */
    errors: ValidationError[];
    warnings: ValidationError[];
    /** fn_verifyOperation findings (P5-01). */
    findings: Finding[];
}

export interface OpHistoryEntry {
    op: Operation | null;
    selection: OpSelection;
    detached: Record<string, Mission>;
}

/**
 * TASK-P6-05 — the deploy wizard slice: the wizard record
 * (deployWizard.ts — step, opHash, run, tStart) plus the live
 * role -> party binding. This is the ONE binding every view shares:
 * the Flow lane chips, the P5 verifier context and the Deploy tab all
 * read it. It is fleet state, not document state — never an undo
 * step, never dirty.
 */
export interface OpDeployState extends DeployWizardState {
    binding: RoleBinding;
}

/**
 * TASK-SG-03 — the run-bound read-only view: `op` holds the archived
 * de_operation snapshot of the running op while `view` describes the
 * binding. `prev` parks the workspace document the view replaced (it
 * may carry unsaved edits) — exitRunView restores it untouched.
 * A second viewRun keeps the first parked doc: the outer document is
 * always the one restored.
 */
export interface OpRunView {
    run: string;
    op_hash: string;
    /** the snapshot row id the document was loaded from. */
    missionId?: string;
    prev: {
        op: Operation | null;
        file: OpFileRef;
        dirty: boolean;
        selection: OpSelection;
        deploy: OpDeployState;
    };
}

export interface OpStoreState {
    op: Operation | null;
    file: OpFileRef;
    selection: OpSelection;
    dirty: boolean;
    history: { past: OpHistoryEntry[]; future: OpHistoryEntry[] };
    checks: OpChecks;
    deploy: OpDeployState;
    /**
     * Draft missions "attached to nothing" — the (+)/role-detach UX in
     * the Missions panel. Session scratch only: never in `op`, never
     * validated, hashed, saved, compiled or deployed. Edits ride the
     * same undo trail; views see them via fn_opWithDetached (the
     * '_detached' display lib).
     */
    detached: Record<string, Mission>;
    /** non-null while the store shows the read-only running plan. */
    view: OpRunView | null;
}

/* ------------------------------------------------------------------ *
 *  Actions (one entry each through fn_dispatch)                      *
 * ------------------------------------------------------------------ */

export type OpAction =
    /** a new document (file/cloud load, template): resets history; file is a patch. */
    | { type: 'load'; op: Operation | null; file?: OpFilePatch; dirty?: boolean }
    /**
     * TASK-P6-04 — start a fresh document from an operation template:
     * `op` is the already-substituted/validated expansion
     * (library.ts fn_newOperationFromTemplate); name-only makes a bare
     * minimal document (the palette's "new" path).
     */
    | { type: 'newFromTemplate'; name?: string; op?: Operation; file?: OpFilePatch }
    /** whole-document validated replace — the adapter's bulk edits (merge/import). */
    | { type: 'commit'; op: Operation; file?: OpFilePatch; group?: string }
    /** set one field of a role (undefined deletes); a missing role is created {count:1}. */
    | { type: 'setRoleField'; role: string; field: string; value: unknown; group?: string }
    /**
     * Remove a role: its mission library goes with it, and the role is
     * stripped from every fence's `roles` scope (a scope left empty
     * returns to "all flying roles"). Other role references a reducer
     * cannot honour — a trigger `from`, an input `bind` — refuse the
     * action through validation, so the caller surfaces the ref.
     */
    | { type: 'deleteRole'; role: string }
    /** insert a mission into a role's library (the role is created {count:1} when missing). */
    | { type: 'addMission'; role: string; id: string; mission: Mission }
    /**
     * Edit one mission: {name, trigger ('op.start'|'manual'|'event'), event,
     * priority, end, repeat_min_s, on_exit, color} — the same rules the classic
     * panel enforces (one op.start per role, an event trigger declares the
     * event unless it is a reserved op.x/sys.x name — those are referenced
     * but never declared, rename repoints branch then/else). color is the
     * mission's map colour (MP-0399).
     */
    | { type: 'updateMission'; role: string; id: string; changes: Record<string, unknown>; group?: string }
    /** reorder a mission inside its role's library (document order; dir -1/+1). */
    | { type: 'moveMission'; role: string; id: string; dir: number }
    /**
     * MP-0392 — move a mission to another role's library. A role left with
     * no missions stays, as a declared drone slot. A branch that would be left
     * pointing across roles is refused by the re-validation.
     */
    | { type: 'moveMissionToRole'; role: string; id: string; to: string }
    /** rename a place and repoint every '@name' link, drafts too — one undo. */
    | { type: 'renamePlace'; name: string; to: string }
    /** move a step to another mission, draft or document — one undo; the selection follows. */
    | { type: 'moveStepToMission'; role: string; mission: string; index: number; toRole: string; toMission: string }
    /** keep only this step, the takeoff steps and a final rtl — one undo. */
    | { type: 'replaceMissionSteps'; role: string; mission: string; index: number }
    /**
     * Drop a detached draft (role is always CONST_DETACHED_ROLE — doc
     * missions keep the legacy js_operation.fn_deleteMission path).
     */
    | { type: 'deleteMission'; role: string; id: string }
    /**
     * Move a mission into a phase (phases list mission ids): the id is
     * removed from every phase's missions list and appended to `phase`
     * (null = unphased).
     */
    | { type: 'setMissionPhase'; mission: string; phase: string | null }
    /** set or clear (null) the operation end rule (P4A-02). */
    | { type: 'setEnd'; end: OperationEnd | null }
    /** set or clear (null) one contingency handler (P4A-02). */
    | { type: 'setHandler'; key: HandlerKey; action: string | null }
    /** move a step one position (dir -1 up / +1 down). */
    | { type: 'moveStep'; role: string; mission: string; index: number; dir: number }
    /** append a step (index given = insert there); an array lands as one undo step. */
    | { type: 'addStep'; role: string; mission: string; step: Step | Step[]; index?: number }
    /** remove a step by index. */
    | { type: 'deleteStep'; role: string; mission: string; index: number }
    /**
     * TASK-P6-03 — patch one step's keys (the map editor's position drags).
     * Keys in `patch` merge into the step; a key set to undefined deletes it.
     * An 'id' patch renames the step and repoints payload_from references of
     * the other steps of the same mission (the js_operation.fn_updateStep
     * contract, moved into the store).
     */
    | { type: 'updateStep'; role: string; mission: string; index: number; patch: Record<string, unknown>; group?: string }
    /**
     * Declare/patch/remove an event: {persist, payload, ttl_s, target,
     * serves} with null deleting a key (the classic panel's persist/
     * payload patch); changes === null removes the declaration.
     */
    | { type: 'setEvent'; name: string; changes: Record<string, unknown> | null }
    /** upsert a phase by id (`id` renames an existing one); phase === null removes it. */
    | { type: 'setPhase'; id?: string; phase: Phase | null }
    /** set or clear (null) the operation area polygon (P4B-01). */
    | { type: 'setArea'; area: [number, number][] | null }
    /**
     * Upsert an operation fence by fence.id (previousId = a re-edited
     * shape's old id to drop); fence === null removes previousId (P4A-12).
     */
    | { type: 'setFence'; fence: OpFence | null; previousId?: string }
    /**
     * Stamp every document mission's displayed colour into `color`
     * (fn_mapMissionColor) before a save — missions that already carry
     * a colour keep it. The save paths dispatch this so the exported
     * .deop/cloud doc holds the colours the plan showed.
     */
    | { type: 'pinMissionColors' }
    /** the shared selection — never an undo step, never dirty. */
    | { type: 'select'; selection: OpSelection }
    | { type: 'undo' }
    | { type: 'redo' }
    /** a save (file or cloud) confirmed: clears dirty, patches the file ref. */
    | { type: 'markSaved'; file?: OpFilePatch }
    /**
     * TASK-SG-03 — open the running op's archived snapshot read-only:
     * the current document (possibly unsaved) parks under view.prev and
     * exitRunView restores it. The doc validates like any load; not an
     * undo step, never dirty.
     */
    | { type: 'viewRun'; op: Operation; run: string; op_hash: string; missionId?: string }
    /** leave the run view — restores the parked document + file + dirty. */
    | { type: 'exitRunView' }
    /** patch the file ref without touching dirty (source/cloud id updates). */
    | { type: 'setFile'; file: OpFilePatch }
    /** store the latest live-check output (js_opChecks) — never undo, never dirty. */
    | { type: 'setChecks'; checks: OpChecks }
    /**
     * TASK-P6-05 — merge a patch into the deploy slice (binding, wizard
     * step, run, tStart, opHash). Binding values are sanitized; never an
     * undo step, never dirty. js_opDeploy is the only writer.
     */
    | { type: 'setDeploy'; deploy: Partial<OpDeployState> }
    /** drop everything (the adapter's fn_clear). */
    | { type: 'reset' };

export interface OpDispatchResult {
    ok: boolean;
    errors: ValidationError[];
    warnings: ValidationError[];
    /** the state actually changed (a rejected edit returns false). */
    changed: boolean;
}

/* ------------------------------------------------------------------ *
 *  Pure helpers                                                       *
 * ------------------------------------------------------------------ */

function fn_initialDeploy(): OpDeployState {
    return { ...fn_deployWizardInitial(), binding: {} };
}

function fn_initialState(): OpStoreState {
    return {
        op: null,
        file: {},
        selection: {},
        dirty: false,
        history: { past: [], future: [] },
        checks: { errors: [], warnings: [], findings: [] },
        deploy: fn_initialDeploy(),
        detached: {},
        view: null,
    };
}

/**
 * TASK-SG-03 — actions that must not fire while the read-only run view
 * is up. Everything doc-mutating (plus undo/redo, a new doc from a
 * template and markSaved — a stray save reply must not re-point the
 * clean marker at the snapshot) is refused; load/reset exit the view,
 * viewRun/exitRunView manage it, and the non-document actions (select,
 * setChecks, setDeploy, setFile) pass through.
 */
const C_RUN_VIEW_BLOCKED = new Set<OpAction['type']>([
    'newFromTemplate', 'commit', 'setRoleField', 'deleteRole', 'addMission',
    'updateMission', 'moveMission', 'moveMissionToRole', 'deleteMission', 'setMissionPhase', 'setEnd',
    'setHandler', 'moveStep', 'addStep', 'deleteStep', 'updateStep',
    'setEvent', 'setPhase', 'setArea', 'setFence', 'renamePlace', 'moveStepToMission', 'replaceMissionSteps',
    'pinMissionColors', 'undo', 'redo', 'markSaved',
]);

/** apply a file patch: undefined keeps, null clears, a value writes. */
function fn_mergeFile(p_file: OpFileRef, p_patch: OpFilePatch | undefined): OpFileRef {
    if (p_patch === undefined) return p_file;
    const c_out: OpFileRef = { ...p_file };
    if (p_patch.name !== undefined) {
        if (p_patch.name === null) delete c_out.name;
        else c_out.name = p_patch.name;
    }
    if (p_patch.cloud_id !== undefined) {
        if (p_patch.cloud_id === null) delete c_out.cloud_id;
        else c_out.cloud_id = p_patch.cloud_id;
    }
    return c_out;
}

/** where an appended step goes: before a final rtl, which stays last. */
function fn_appendIndex(p_steps: Step[]): number {
    const c_last = p_steps[p_steps.length - 1] as { nav?: string } | undefined;
    return c_last?.nav === 'rtl' ? p_steps.length - 1 : p_steps.length;
}

/** a failed dispatch — the shared {ok:false, errors, warnings} shape. */
function fn_fail(p_errors: ValidationError[], p_warnings: ValidationError[] = []): OpDispatchResult {
    return { ok: false, errors: p_errors, warnings: p_warnings, changed: false };
}

function fn_failAt(p_path: string, p_message: string): OpDispatchResult {
    return fn_fail([{ path: p_path, message: p_message }]);
}

function fn_ok(p_changed: boolean, p_warnings: ValidationError[] = []): OpDispatchResult {
    return { ok: true, errors: [], warnings: p_warnings, changed: p_changed };
}

/** 'op.start' | 'manual' | 'event' — the trigger kind of a stored mission. */
function fn_triggerType(p_trigger: unknown): 'op.start' | 'manual' | 'event' {
    if (p_trigger === 'op.start') return 'op.start';
    if (p_trigger === undefined || p_trigger === null || p_trigger === 'manual') return 'manual';
    const c_ev = (typeof p_trigger === 'object')
        ? (p_trigger as { event?: unknown }).event : p_trigger;
    return (c_ev === 'op.start') ? 'op.start' : 'event';
}

/**
 * P4B-01 — 'when'/'once_per' ride the trigger object form; a bare event
 * string is promoted so they have a place. Shared by the document path
 * and the detached draft bucket — the bucket skips the document rules,
 * never the stored shape.
 */
function fn_applyTriggerRefinements(p_m: Mission, p_ch: Record<string, unknown>): void {
    if (p_ch.when === undefined && p_ch.once_per === undefined) return;
    const c_t0 = p_m.trigger;
    const c_ev = (typeof c_t0 === 'object' && c_t0 !== null)
        ? (c_t0 as TriggerRef).event
        : (typeof c_t0 === 'string' && c_t0 !== 'manual' && c_t0 !== 'op.start')
            ? c_t0 : undefined;
    if (c_ev === undefined) return;
    const c_tr: TriggerRef = (typeof c_t0 === 'object' && c_t0 !== null)
        ? { ...(c_t0 as TriggerRef) } : { event: c_ev };
    if (p_ch.when !== undefined) {
        if (p_ch.when === null) delete c_tr.when;
        else c_tr.when = String(p_ch.when);
    }
    if (p_ch.once_per !== undefined) {
        if (p_ch.once_per === null) delete c_tr.once_per;
        else c_tr.once_per = p_ch.once_per as TriggerRef['once_per'];
    }
    p_m.trigger = c_tr;
}

/**
 * Fold the stray trigger fields a raw draft merge left back into the
 * trigger object (`trigger:'event'` + top-level event/when/once_per —
 * a shape fn_opTrigger reads as the event named 'event'). No-op on a
 * clean mission — the same ref comes back so structural sharing holds.
 */
function fn_healTriggerShape(p_m: Mission): Mission {
    const c_raw = p_m as unknown as Record<string, unknown>;
    if (c_raw.event === undefined && c_raw.when === undefined && c_raw.once_per === undefined) {
        return p_m;
    }
    const c_m: Mission = { ...p_m };
    const c_mRaw = c_m as unknown as Record<string, unknown>;
    if (c_m.trigger === 'event' && typeof c_mRaw.event === 'string') {
        c_m.trigger = { event: c_mRaw.event };
    }
    delete c_mRaw.event;
    for (const k of ['when', 'once_per'] as const) {
        const c_v = c_mRaw[k];
        delete c_mRaw[k];
        if (c_v === undefined) continue;
        const c_t = c_m.trigger;
        if (typeof c_t === 'object' && c_t !== null) {
            c_m.trigger = { ...(c_t as TriggerRef), [k]: c_v } as TriggerRef;
        } else if (typeof c_t === 'string' && c_t !== 'manual' && c_t !== 'op.start') {
            c_m.trigger = { event: c_t, [k]: c_v } as TriggerRef;
        }
    }
    return c_m;
}

/**
 * A reducer's output: the next document and/or detached bucket, or a
 * single path-addressed refusal. `op` absent means the document is
 * untouched (a detached-only edit skips validation and never sets
 * dirty); `detached` absent leaves the bucket as-is.
 */
type ReduceOut =
    | { op?: Operation; detached?: Record<string, Mission> }
    | { path: string; message: string };

/* ------------------------------------------------------------------ *
 *  The store                                                          *
 * ------------------------------------------------------------------ */

export class ClssOpStore {
    private m_state: OpStoreState = fn_initialState();
    private m_listeners = new Set<() => void>();
    /** last committed edit's undo-group key + time (typing groups). */
    private m_group: { key: string | undefined; t: number } = { key: undefined, t: 0 };
    /**
     * The document as last loaded/saved — `dirty` is "the stored op is a
     * different object than this", so an undo that lands back on the
     * saved state clears the flag without a content compare.
     */
    private m_cleanOp: Operation | null = null;
    private m_now: () => number;

    /** p_now is a test seam for the undo-group window (default Date.now). */
    constructor(p_now?: () => number) {
        this.m_now = p_now ?? (() => Date.now());
    }

    fn_subscribe(p_listener: () => void): () => void {
        this.m_listeners.add(p_listener);
        return () => { this.m_listeners.delete(p_listener); };
    }

    fn_getSnapshot(): OpStoreState {
        return this.m_state;
    }

    private fn_emit(): void {
        this.m_listeners.forEach((l) => l());
    }

    /**
     * The shared edit path: validate the reducer's document, then commit
     * it with an undo step (or fold it into the open undo group), mark
     * dirty and notify. A rejected document leaves the state untouched.
     * A detached-only edit (no `op` in the out) skips validation — the
     * bucket is draft space, not document — and never flips `dirty`.
     */
    private fn_applyEdit(
        p_out: ReduceOut,
        p_opts?: { group?: string; file?: OpFilePatch },
    ): OpDispatchResult {
        if ('message' in p_out) return fn_failAt(p_out.path, p_out.message);
        let c_nextOp = this.m_state.op;
        let c_warnings: ValidationError[] = [];
        if (p_out.op !== undefined) {
            const v = validateOperation(p_out.op);
            if (v.ok !== true || v.operation === undefined) {
                return fn_fail(v.errors, v.warnings);
            }
            c_nextOp = v.operation;
            c_warnings = v.warnings;
        }
        const c_now = this.m_now();
        const c_key = p_opts?.group;
        const c_grouped = c_key !== undefined && c_key === this.m_group.key
            && (c_now - this.m_group.t) < C_UNDO_GROUP_MS;
        const c_past = c_grouped
            ? this.m_state.history.past
            : [...this.m_state.history.past,
               { op: this.m_state.op, selection: this.m_state.selection,
                   detached: this.m_state.detached }];
        if (c_past.length > C_HISTORY_MAX) c_past.shift();
        this.m_group = { key: c_key, t: c_now };
        this.m_state = {
            ...this.m_state,
            op: c_nextOp,
            detached: p_out.detached ?? this.m_state.detached,
            file: fn_mergeFile(this.m_state.file, p_opts?.file),
            dirty: c_nextOp !== this.m_cleanOp,
            history: { past: c_past, future: [] },
        };
        this.fn_emit();
        return fn_ok(true, c_warnings);
    }

    /* ------------------------- reducers ---------------------------- */

    private fn_reduceSetRoleField(p_a: Extract<OpAction, { type: 'setRoleField' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_roles = { ...(c_op.roles ?? {}) };
        const c_cur = c_roles[p_a.role];
        if (c_cur === undefined) {
            c_roles[p_a.role] = { count: 1, [p_a.field]: p_a.value };
        } else {
            const c_next: Record<string, unknown> = { ...c_cur };
            if (p_a.value === undefined) delete c_next[p_a.field];
            else c_next[p_a.field] = p_a.value;
            c_roles[p_a.role] = c_next as unknown as typeof c_cur;
        }
        return { op: { ...c_op, roles: c_roles } };
    }

    private fn_reduceDeleteRole(p_a: Extract<OpAction, { type: 'deleteRole' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        if (c_op.roles?.[p_a.role] === undefined
            && c_op.missions?.[p_a.role] === undefined) {
            return { path: 'roles', message: `no role '${p_a.role}'` };
        }
        const c_roles = { ...(c_op.roles ?? {}) };
        delete c_roles[p_a.role];
        const c_missions = { ...(c_op.missions ?? {}) };
        delete c_missions[p_a.role];
        const c_out: Operation = { ...c_op, roles: c_roles, missions: c_missions };
        if (Object.keys(c_roles).length === 0) delete c_out.roles;
        if (Object.keys(c_missions).length === 0) delete c_out.missions;
        if (Array.isArray(c_op.fences)) {
            let c_touched = false;
            const c_fences = c_op.fences.map((f) => {
                if (f === null || !Array.isArray(f.roles)
                    || f.roles.includes(p_a.role) !== true) return f;
                c_touched = true;
                const c_next: OpFence = { ...f, roles: f.roles.filter((r) => r !== p_a.role) };
                if (c_next.roles !== undefined && c_next.roles.length === 0) delete c_next.roles;
                return c_next;
            });
            if (c_touched) c_out.fences = c_fences;
        }
        return { op: c_out };
    }

    /**
     * Every document mission without `color` gets its automatic palette
     * colour stamped (fn_mapMissionColor over 'role.id') — the same
     * colour the map already shows through fn_opMissionColor's
     * fallback. Missions that carry a colour keep it; a doc where
     * nothing needs stamping returns the same op (the dispatch case
     * treats that as changed:false — no undo step).
     */
    private fn_reducePinMissionColors(): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_libs = c_op.missions;
        if (c_libs === undefined || c_libs === null) return { op: c_op };
        let c_changed = false;
        const c_missions: Record<string, Record<string, Mission>> = {};
        for (const [c_role, c_lib] of Object.entries(c_libs)) {
            const c_out: Record<string, Mission> = {};
            for (const [c_mid, c_m] of Object.entries(c_lib)) {
                if (c_m !== null && typeof c_m === 'object'
                    && (c_m as { color?: unknown }).color === undefined) {
                    c_out[c_mid] = { ...c_m, color: fn_mapMissionColor(c_role, c_mid) } as Mission;
                    c_changed = true;
                } else {
                    c_out[c_mid] = c_m;
                }
            }
            c_missions[c_role] = c_out;
        }
        if (!c_changed) return { op: c_op };
        return { op: { ...c_op, missions: c_missions } };
    }

    private fn_reduceAddMission(p_a: Extract<OpAction, { type: 'addMission' }>): ReduceOut {
        if (p_a.role === CONST_DETACHED_ROLE) {
            if (!RE_ID.test(p_a.id)) {
                return { path: 'detached', message: `mission name '${p_a.id}' must match ${RE_ID.source}` };
            }
            if (this.m_state.detached[p_a.id] !== undefined) {
                return { path: 'detached', message: `detached mission '${p_a.id}' already exists` };
            }
            return { detached: { ...this.m_state.detached, [p_a.id]: p_a.mission } };
        }
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        if (!RE_ID.test(p_a.id)) {
            return { path: 'missions', message: `mission name '${p_a.id}' must match ${RE_ID.source}` };
        }
        if (p_a.id === RESERVED_MISSION_ID) {
            return { path: 'missions', message: `mission name '${RESERVED_MISSION_ID}' is reserved (branch target)` };
        }
        const c_lib0 = c_op.missions?.[p_a.role];
        if (c_lib0 !== undefined && c_lib0[p_a.id] !== undefined) {
            return { path: `missions.${p_a.role}.${p_a.id}`, message: `mission '${p_a.id}' already exists in role '${p_a.role}'` };
        }
        const c_missions = { ...(c_op.missions ?? {}), [p_a.role]: { ...(c_lib0 ?? {}), [p_a.id]: p_a.mission } };
        const c_roles = (c_op.roles?.[p_a.role] === undefined)
            ? { ...(c_op.roles ?? {}), [p_a.role]: { count: 1 } }
            : c_op.roles;
        return { op: { ...c_op, roles: c_roles, missions: c_missions } };
    }

    private fn_reduceUpdateMission(p_a: Extract<OpAction, { type: 'updateMission' }>): ReduceOut {
        if (p_a.role === CONST_DETACHED_ROLE) {
            // draft space: colour is still checked and 'name' still
            // renames the bucket key; every other change merges raw —
            // the document rules apply when the mission attaches
            const c_det = this.m_state.detached;
            const c_m0 = c_det[p_a.id];
            if (c_m0 === undefined) {
                return { path: 'detached', message: `no detached mission '${p_a.id}'` };
            }
            const c_ch = p_a.changes ?? {};
            /* the trigger family is a stored shape, not a document rule —
             * the views send {trigger:'event', event, when, once_per} while
             * the doc keeps them inside `trigger`; a raw merge strands the
             * event name in a field fn_opTrigger cannot read back (the
             * picker shows 'event' no matter what is picked). Heal the
             * stray fields an old merge left, then apply this edit in the
             * canonical shape. */
            const c_m: Mission = { ...fn_healTriggerShape(c_m0) };
            const c_mRaw = c_m as unknown as Record<string, unknown>;
            for (const k of Object.keys(c_ch)) {
                if (k === 'name' || k === 'color' || k === 'trigger'
                    || k === 'event' || k === 'when' || k === 'once_per'
                    || k === 'priority') continue;
                if (c_ch[k] === null) delete c_mRaw[k];
                else c_mRaw[k] = c_ch[k];
            }
            /* the priority input sends a string — the document path coerces
             * it; a draft keeps the same numeric shape so graph readers see
             * a number (an unparseable value stays raw — a rule, not a
             * shape, and the document rules apply on attach) */
            if (c_ch.priority === null) delete c_mRaw.priority;
            else if (c_ch.priority !== undefined) {
                const c_n = Number(c_ch.priority);
                if (Number.isInteger(c_n)) c_m.priority = c_n;
                else c_mRaw.priority = c_ch.priority;
            }
            if (c_ch.trigger !== undefined) {
                if (c_ch.trigger === 'event') {
                    const c_ev = String(c_ch.event ?? '').trim();
                    const c_t0 = c_m.trigger;
                    c_m.trigger = (typeof c_t0 === 'object' && c_t0 !== null)
                        ? { ...(c_t0 as TriggerRef), event: c_ev } : { event: c_ev };
                } else {
                    c_m.trigger = c_ch.trigger as Mission['trigger'];
                }
            }
            fn_applyTriggerRefinements(c_m, c_ch);
            if (c_ch.color !== undefined) {
                if (c_ch.color === null) delete (c_m as { color?: unknown }).color;
                else if (typeof c_ch.color !== 'string' || !RE_MISSION_COLOR.test(c_ch.color)) {
                    return { path: `detached.${p_a.id}.color`, message: 'color must be #rrggbb' };
                } else {
                    (c_m as { color?: unknown }).color = c_ch.color;
                }
            }
            if (c_ch.name === undefined || c_ch.name === p_a.id) {
                return { detached: { ...c_det, [p_a.id]: c_m } };
            }
            const c_nn = String(c_ch.name).trim();
            if (!RE_ID.test(c_nn)) {
                return { path: 'detached', message: `mission name '${c_nn}' must match ${RE_ID.source}` };
            }
            if (c_det[c_nn] !== undefined) {
                return { path: 'detached', message: `detached mission '${c_nn}' already exists` };
            }
            const c_out: Record<string, Mission> = {};
            for (const k of Object.keys(c_det)) {
                c_out[k === p_a.id ? c_nn : k] = (k === p_a.id) ? c_m : c_det[k];
            }
            return { detached: c_out };
        }
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_lib0 = c_op.missions?.[p_a.role];
        if (c_lib0 === undefined || c_lib0[p_a.id] === undefined) {
            return { path: `missions.${p_a.role}`, message: `no mission '${p_a.id}' in role '${p_a.role}'` };
        }
        const c_ch = p_a.changes ?? {};
        let c_m: Mission = { ...c_lib0[p_a.id] };
        if (c_ch.color !== undefined) {
            if (typeof c_ch.color !== 'string' || !RE_MISSION_COLOR.test(c_ch.color)) {
                return { path: `missions.${p_a.role}.${p_a.id}.color`, message: 'color must be #rrggbb' };
            }
            (c_m as { color?: unknown }).color = c_ch.color;
        }
        const c_lib: Record<string, Mission> = { ...c_lib0 };
        let c_events = c_op.events;

        if (c_ch.trigger !== undefined) {
            if (c_ch.trigger === 'op.start') {
                for (const c_other of Object.keys(c_lib)) {
                    if (c_other !== p_a.id && fn_triggerType(c_lib[c_other].trigger) === 'op.start') {
                        c_lib[c_other] = { ...c_lib[c_other], trigger: 'manual' };
                    }
                }
                c_m.trigger = 'op.start';
            } else if (c_ch.trigger === 'manual') {
                c_m.trigger = 'manual';
            } else if (c_ch.trigger === 'event') {
                const c_ev = String(c_ch.event ?? '').trim();
                if (!RE_EVENT.test(c_ev)) {
                    return { path: `missions.${p_a.role}.${p_a.id}.trigger`,
                        message: `event name '${c_ev}' must be dotted, e.g. person.candidate` };
                }
                c_m.trigger = (typeof c_m.trigger === 'object' && c_m.trigger !== null)
                    ? { ...(c_m.trigger as TriggerRef), event: c_ev } : { event: c_ev };
                c_events = { ...(c_events ?? {}) };
                if (c_events[c_ev] === undefined && !RE_RESERVED_EVENT.test(c_ev))
                    c_events[c_ev] = {};
            } else {
                return { path: `missions.${p_a.role}.${p_a.id}.trigger`,
                    message: `unknown trigger '${c_ch.trigger}'` };
            }
        }

        if (c_ch.priority !== undefined) {
            const c_pr = Number(c_ch.priority);
            if (!Number.isInteger(c_pr)) {
                return { path: `missions.${p_a.role}.${p_a.id}.priority`,
                    message: 'priority must be a whole number' };
            }
            c_m.priority = c_pr;
        }

        // sensor-mission fields (SU-05): end is required; repeat_min_s and
        // on_exit drop on null
        if (c_ch.end !== undefined) {
            if (c_ch.end === null) {
                return { path: `missions.${p_a.role}.${p_a.id}.end`, message: 'end is required' };
            }
            c_m.end = c_ch.end as Mission['end'];
        }
        for (const k of ['repeat_min_s', 'on_exit'] as const) {
            if (c_ch[k] === undefined) continue;
            if (c_ch[k] === null) delete c_m[k];
            else c_m[k] = c_ch[k] as never;
        }
        // P4B-01 — template activation approval (null clears)
        if (c_ch.approval !== undefined) {
            if (c_ch.approval === null) delete c_m.approval;
            else c_m.approval = c_ch.approval as Mission['approval'];
        }
        // MP-0499 — busy-lane trigger policy (null clears back to 'queue')
        if (c_ch.on_busy !== undefined) {
            if (c_ch.on_busy === null) delete c_m.on_busy;
            else c_m.on_busy = c_ch.on_busy as Mission['on_busy'];
        }
        // P4B-01 — trigger refinements ride the event-object form; a bare
        // event string is promoted so 'when'/'once_per' have a place.
        fn_applyTriggerRefinements(c_m, c_ch);

        c_lib[p_a.id] = c_m;

        const c_out: Operation = { ...c_op };
        // an op without declared events must not gain an 'events: undefined'
        // key — fn_opHash (canonicalJson) refuses undefined values
        if (c_events !== undefined) c_out.events = c_events;
        else delete c_out.events;
        let c_nextLib = c_lib;
        if (c_ch.name !== undefined && c_ch.name !== p_a.id) {
            const c_nn = String(c_ch.name).trim();
            if (!RE_ID.test(c_nn)) {
                return { path: `missions.${p_a.role}`, message: `mission name '${c_nn}' must match ${RE_ID.source}` };
            }
            if (c_nn === RESERVED_MISSION_ID) {
                return { path: `missions.${p_a.role}`, message: `mission name '${RESERVED_MISSION_ID}' is reserved (branch target)` };
            }
            if (c_lib[c_nn] !== undefined) {
                return { path: `missions.${p_a.role}`, message: `mission '${c_nn}' already exists in role '${p_a.role}'` };
            }
            // rebuild keeping the order; point branches at the new name
            c_nextLib = {};
            for (const k of Object.keys(c_lib)) {
                c_nextLib[k === p_a.id ? c_nn : k] = c_lib[k];
            }
            for (const k of Object.keys(c_nextLib)) {
                const c_steps = c_nextLib[k].steps;
                if (!Array.isArray(c_steps)) continue;
                const c_touched = c_steps.some((st) => st !== null && typeof st === 'object'
                    && 'branch' in st && st.branch !== null && typeof st.branch === 'object'
                    && ((st.branch as { then?: string }).then === p_a.id
                        || (st.branch as { else?: string }).else === p_a.id));
                if (c_touched !== true) continue;
                c_nextLib[k] = {
                    ...c_nextLib[k],
                    steps: c_steps.map((st) => {
                        if (st === null || typeof st !== 'object' || !('branch' in st)
                            || st.branch === null || typeof st.branch !== 'object') return st;
                        const c_b = { ...(st.branch as { then: string; else?: string; if_event: string }) };
                        if (c_b.then === p_a.id) c_b.then = c_nn;
                        if (c_b.else === p_a.id) c_b.else = c_nn;
                        return { ...st, branch: c_b } as Step;
                    }),
                };
            }
            // phases list mission ids — repoint the membership too
            if (Array.isArray(c_op.phases)
                && c_op.phases.some((ph) => ph !== null && (ph.missions ?? []).includes(p_a.id))) {
                c_out.phases = c_op.phases.map((ph) => (
                    ph === null || !(ph.missions ?? []).includes(p_a.id) ? ph
                        : { ...ph, missions: ph.missions.map((m) => (m === p_a.id ? c_nn : m)) }));
            }
        }
        c_out.missions = { ...c_op.missions, [p_a.role]: c_nextLib };
        return { op: c_out };
    }

    private fn_reduceMoveMission(p_a: Extract<OpAction, { type: 'moveMission' }>): ReduceOut {
        if (p_a.role === CONST_DETACHED_ROLE) {
            const c_det = this.m_state.detached;
            if (c_det[p_a.id] === undefined) {
                return { path: 'detached', message: `no detached mission '${p_a.id}'` };
            }
            const c_dKeys = Object.keys(c_det);
            const c_dFrom = c_dKeys.indexOf(p_a.id);
            const c_dTo = c_dFrom + p_a.dir;
            if (c_dTo < 0 || c_dTo >= c_dKeys.length) {
                return { path: `detached.${p_a.id}`, message: 'cannot move further' };
            }
            const c_dt = c_dKeys[c_dFrom];
            c_dKeys[c_dFrom] = c_dKeys[c_dTo];
            c_dKeys[c_dTo] = c_dt;
            const c_out: Record<string, Mission> = {};
            for (const k of c_dKeys) c_out[k] = c_det[k];
            return { detached: c_out };
        }
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_lib0 = c_op.missions?.[p_a.role];
        if (c_lib0 === undefined || c_lib0[p_a.id] === undefined) {
            return { path: `missions.${p_a.role}`, message: `no mission '${p_a.id}' in role '${p_a.role}'` };
        }
        const c_keys = Object.keys(c_lib0);
        const c_from = c_keys.indexOf(p_a.id);
        const c_to = c_from + p_a.dir;
        if (c_to < 0 || c_to >= c_keys.length) {
            return { path: `missions.${p_a.role}.${p_a.id}`, message: 'cannot move further' };
        }
        const c_t = c_keys[c_from];
        c_keys[c_from] = c_keys[c_to];
        c_keys[c_to] = c_t;
        const c_lib: Record<string, Mission> = {};
        for (const k of c_keys) c_lib[k] = c_lib0[k];
        return { op: { ...c_op, missions: { ...c_op.missions, [p_a.role]: c_lib } } };
    }

    private fn_reduceDeleteMission(p_a: Extract<OpAction, { type: 'deleteMission' }>): ReduceOut {
        if (p_a.role !== CONST_DETACHED_ROLE) {
            return { path: `missions.${p_a.role}`,
                message: 'deleteMission only drops detached drafts — use the classic delete for document missions' };
        }
        if (this.m_state.detached[p_a.id] === undefined) {
            return { path: 'detached', message: `no detached mission '${p_a.id}'` };
        }
        const c_out = { ...this.m_state.detached };
        delete c_out[p_a.id];
        return { detached: c_out };
    }

    private fn_reduceMoveMissionToRole(p_a: Extract<OpAction, { type: 'moveMissionToRole' }>): ReduceOut {
        const c_det0 = this.m_state.detached;
        // detach: doc -> bucket. The reduced document still validates, so
        // a mission a branch or phase still references refuses to leave.
        if (p_a.to === CONST_DETACHED_ROLE) {
            if (p_a.role === CONST_DETACHED_ROLE) {
                return { path: 'detached', message: `mission '${p_a.id}' is already detached` };
            }
            const c_op = this.m_state.op;
            if (c_op === null) return { path: '', message: 'no operation loaded' };
            const c_mission = c_op.missions?.[p_a.role]?.[p_a.id];
            if (c_mission === undefined) {
                return { path: `missions.${p_a.role}`, message: `no mission '${p_a.id}' in role '${p_a.role}'` };
            }
            if (c_det0[p_a.id] !== undefined) {
                return { path: `missions.${p_a.role}.${p_a.id}`,
                    message: `a detached mission named '${p_a.id}' already exists` };
            }
            const c_libFrom = { ...c_op.missions?.[p_a.role] };
            delete c_libFrom[p_a.id];
            const c_missions = { ...c_op.missions };
            if (Object.keys(c_libFrom).length > 0) c_missions[p_a.role] = c_libFrom;
            else delete c_missions[p_a.role];
            return {
                op: { ...c_op, missions: c_missions },
                detached: { ...c_det0, [p_a.id]: c_mission },
            };
        }
        // attach: bucket -> doc. The role checks and the full document
        // validation apply as for any move — a draft that cannot fly
        // where it lands simply refuses to attach.
        if (p_a.role === CONST_DETACHED_ROLE) {
            const c_op = this.m_state.op;
            if (c_op === null) return { path: '', message: 'no operation loaded' };
            const c_mission = c_det0[p_a.id];
            if (c_mission === undefined) {
                return { path: 'detached', message: `no detached mission '${p_a.id}'` };
            }
            const c_path = `missions.${p_a.to}.${p_a.id}`;
            const c_role = c_op.roles?.[p_a.to];
            if (c_role === undefined) return { path: c_path, message: `no role '${p_a.to}'` };
            const c_libTo = c_op.missions?.[p_a.to] ?? {};
            if (c_libTo[p_a.id] !== undefined) {
                return { path: c_path, message: `role '${p_a.to}' already has a mission named '${p_a.id}'` };
            }
            if (c_role.vehicle === 'static' && !fn_missionIsSensor(c_mission)) {
                return { path: c_path, message: `role '${p_a.to}' is static — it cannot fly mission '${p_a.id}'` };
            }
            if (fn_triggerType(c_mission.trigger) === 'op.start') {
                for (const c_other of Object.keys(c_libTo)) {
                    if (fn_triggerType(c_libTo[c_other].trigger) === 'op.start') {
                        return {
                            path: c_path,
                            message: `role '${p_a.to}' already starts with '${c_other}' on op.start — change one trigger first`,
                        };
                    }
                }
            }
            const c_det = { ...c_det0 };
            delete c_det[p_a.id];
            // a draft corrupted by the old raw merge lands in the document
            // clean — the document rules never see the stray-field shape
            const c_mClean = fn_healTriggerShape(c_mission);
            const c_opIn: Operation = { ...c_op, missions: { ...c_op.missions,
                [p_a.to]: { ...c_libTo, [p_a.id]: c_mClean } } };
            // WC-0070 — declare-on-use at the document boundary too: the
            // bucket skips the document rules by design, so the event names
            // the draft references arrive undeclared and the attach would
            // fail validation on a name the picker itself offered
            return {
                op: this.fn_declareMissionEvents(c_opIn, c_mClean),
                detached: c_det,
            };
        }
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_mission = c_op.missions?.[p_a.role]?.[p_a.id];
        if (c_mission === undefined) {
            return { path: `missions.${p_a.role}`, message: `no mission '${p_a.id}' in role '${p_a.role}'` };
        }
        const c_path = `missions.${p_a.role}.${p_a.id}`;
        const c_role = c_op.roles?.[p_a.to];
        if (c_role === undefined) return { path: c_path, message: `no role '${p_a.to}'` };
        if (p_a.to === p_a.role) return { path: c_path, message: `mission '${p_a.id}' is already in role '${p_a.to}'` };
        const c_libTo = c_op.missions?.[p_a.to] ?? {};
        if (c_libTo[p_a.id] !== undefined) {
            return { path: c_path, message: `role '${p_a.to}' already has a mission named '${p_a.id}'` };
        }
        if (c_role.vehicle === 'static' && !fn_missionIsSensor(c_mission)) {
            return { path: c_path, message: `role '${p_a.to}' is static — it cannot fly mission '${p_a.id}'` };
        }
        if (fn_triggerType(c_mission.trigger) === 'op.start') {
            for (const c_other of Object.keys(c_libTo)) {
                if (fn_triggerType(c_libTo[c_other].trigger) === 'op.start') {
                    return {
                        path: c_path,
                        message: `role '${p_a.to}' already starts with '${c_other}' on op.start — change one trigger first`,
                    };
                }
            }
        }
        const c_libFrom = { ...c_op.missions?.[p_a.role] };
        delete c_libFrom[p_a.id];
        const c_missions = { ...c_op.missions, [p_a.to]: { ...c_libTo, [p_a.id]: c_mission } };
        if (Object.keys(c_libFrom).length > 0) c_missions[p_a.role] = c_libFrom;
        else delete c_missions[p_a.role];
        return { op: { ...c_op, missions: c_missions } };
    }

    private fn_reduceSetMissionPhase(p_a: Extract<OpAction, { type: 'setMissionPhase' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_phases = (c_op.phases ?? []).map((ph) => (ph === null ? ph : {
            ...ph, missions: (ph.missions ?? []).filter((m) => m !== p_a.mission),
        }));
        if (p_a.phase !== null && p_a.phase !== undefined) {
            const c_idx = c_phases.findIndex((ph) => ph !== null && ph.id === p_a.phase);
            if (c_idx < 0) return { path: 'phases', message: `no phase '${p_a.phase}'` };
            const c_ph = c_phases[c_idx] as Phase;
            c_phases[c_idx] = { ...c_ph, missions: [...c_ph.missions, p_a.mission] };
        }
        return { op: { ...c_op, phases: c_phases } };
    }

    private fn_reduceSetEnd(p_a: Extract<OpAction, { type: 'setEnd' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_out: Operation = { ...c_op };
        if (p_a.end === null || p_a.end === undefined) delete c_out.end;
        else c_out.end = p_a.end;
        // WC-0070 — declare-on-use reaches the end rule too: every name
        // end.on waits on joins `events`, the same rule the step paths
        // and the mission trigger apply
        const c_on = c_out.end?.on;
        const c_names = typeof c_on === 'string' ? [c_on] : (c_on ?? []);
        return { op: this.fn_declareEventNames(c_out, c_names) };
    }

    private fn_reduceSetHandler(p_a: Extract<OpAction, { type: 'setHandler' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_handlers = { ...(c_op.handlers ?? {}) } as Record<string, string>;
        if (p_a.action === null || p_a.action === undefined) delete c_handlers[p_a.key];
        else c_handlers[p_a.key] = p_a.action;
        const c_out: Operation = { ...c_op };
        if (Object.keys(c_handlers).length > 0) {
            c_out.handlers = c_handlers as Operation['handlers'];
        } else {
            delete c_out.handlers;
        }
        return { op: c_out };
    }

    /** shared steps-array lookup; null when the mission/steps are absent. */
    private fn_missionSteps(p_role: string, p_mission: string):
        { op: Operation | null; lib: Record<string, Mission>; mis: Mission; steps: Step[];
            detached?: Record<string, Mission> } | { path: string; message: string } {
        if (p_role === CONST_DETACHED_ROLE) {
            const c_det = this.m_state.detached;
            const c_mis = c_det[p_mission];
            if (c_mis === undefined || c_mis === null || !Array.isArray(c_mis.steps)) {
                return { path: `detached.${p_mission}`, message: 'mission not found' };
            }
            return { op: null, lib: c_det, mis: c_mis, steps: c_mis.steps, detached: c_det };
        }
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_lib = c_op.missions?.[p_role];
        const c_mis = c_lib?.[p_mission];
        if (c_lib === undefined || c_mis === undefined || c_mis === null || !Array.isArray(c_mis.steps)) {
            return { path: `missions.${p_role}.${p_mission}`, message: 'mission not found' };
        }
        return { op: c_op, lib: c_lib, mis: c_mis, steps: c_mis.steps };
    }

    private fn_withSteps(
        p_ctx: { op: Operation | null; lib: Record<string, Mission>; mis: Mission; steps: Step[];
            detached?: Record<string, Mission> },
        p_role: string,
        p_mission: string,
        p_steps: Step[],
    ): ReduceOut {
        if (p_ctx.detached !== undefined) {
            return {
                detached: { ...p_ctx.detached,
                    [p_mission]: { ...p_ctx.mis, steps: p_steps } },
            };
        }
        const c_produced: Operation = {
            ...(p_ctx.op as Operation),
            missions: {
                ...(p_ctx.op as Operation).missions,
                [p_role]: { ...p_ctx.lib, [p_mission]: { ...p_ctx.mis, steps: p_steps } },
            },
        };
        return { op: this.fn_declareStepEvents(c_produced, p_steps) };
    }

    /**
     * WC-0070 — declare-on-use for steps, the same rule the mission
     * trigger reducer applies: every event name a step references
     * (emit, gate event / all_of / any_of terms, branch if_event)
     * joins `events` — reserved op.* / sys.* names are referenced but
     * never declared. The gate/branch/emit pickers refused 'undeclared
     * event' where the trigger picker declared it; the user hit that
     * exact inconsistency. Stored steps of a valid op contribute
     * nothing new — only a freshly added/patched name lands here.
     */
    private fn_declareStepEvents(p_op: Operation, p_steps: Step[]): Operation {
        const names = new Set<string>();
        for (const s of p_steps) {
            if (s === null || typeof s !== 'object') continue;
            const c_emit = (s as EmitStep).emit;
            if (typeof c_emit === 'string') names.add(c_emit);
            const c_gate = (s as GateStep).gate;
            if (c_gate !== null && typeof c_gate === 'object') {
                if (typeof c_gate.event === 'string') names.add(c_gate.event);
                for (const key of ['all_of', 'any_of'] as const) {
                    const c_terms = c_gate[key];
                    if (!Array.isArray(c_terms)) continue;
                    for (const t of c_terms) {
                        const c_name = typeof t === 'string' ? t : t?.event;
                        if (typeof c_name === 'string') names.add(c_name);
                    }
                }
            }
            const c_br = (s as BranchStep).branch;
            if (c_br !== null && typeof c_br === 'object' && typeof c_br.if_event === 'string') {
                names.add(c_br.if_event);
            }
        }
        return this.fn_declareEventNames(p_op, names);
    }

    /**
     * WC-0070 — the declare-on-use core, shared by the step paths, the
     * phase enter_on and the end rule: every referenced event name joins
     * `events`, so a name picked from the unit-advert vocabulary (e.g.
     * phone.sms_go.received) never fails validation as undeclared.
     * Reserved op.* / sys.* names are referenced but never declared, and
     * a name failing the schema event-name pattern (v1.<n> channels)
     * skips — the wait-event check accepts both without a declaration.
     */
    private fn_declareEventNames(p_op: Operation, p_names: Iterable<string>): Operation {
        let c_events = p_op.events;
        let c_changed = false;
        for (const n of p_names) {
            if (!RE_EVENT.test(n) || RE_RESERVED_EVENT.test(n)) continue;
            if (c_events !== undefined && c_events[n] !== undefined) continue;
            c_events = { ...(c_events ?? {}), [n]: {} };
            c_changed = true;
        }
        if (!c_changed) return p_op;
        return { ...p_op, events: c_events };
    }

    /**
     * WC-0070 — declare-on-use for a whole mission crossing into the
     * document (a draft attach): the trigger event plus every name its
     * steps reference join `events` — the same rule the trigger and step
     * paths apply, so a unit-advert name picked in draft space (e.g.
     * phone.sms_go.received) never fails the attach as undeclared.
     */
    private fn_declareMissionEvents(p_op: Operation, p_mission: Mission): Operation {
        const c_t = p_mission.trigger;
        const c_ev = (typeof c_t === 'object' && c_t !== null)
            ? (c_t as TriggerRef).event
            : (typeof c_t === 'string' ? c_t : undefined);
        // 'manual' / 'op.start' pass through — fn_declareEventNames skips
        // what fails the event pattern or sits in a reserved namespace
        const c_op = (typeof c_ev === 'string' && c_ev.length > 0)
            ? this.fn_declareEventNames(p_op, [c_ev]) : p_op;
        return this.fn_declareStepEvents(c_op, Array.isArray(p_mission.steps) ? p_mission.steps : []);
    }

    private fn_reduceMoveStep(p_a: Extract<OpAction, { type: 'moveStep' }>): ReduceOut {
        const c_ctx = this.fn_missionSteps(p_a.role, p_a.mission);
        if ('message' in c_ctx) return c_ctx;
        const c_to = p_a.index + p_a.dir;
        if (p_a.index < 0 || p_a.index >= c_ctx.steps.length || c_to < 0 || c_to >= c_ctx.steps.length) {
            return { path: `missions.${p_a.role}.${p_a.mission}.steps[${p_a.index}]`, message: 'step not found' };
        }
        const c_steps = [...c_ctx.steps];
        const c_t = c_steps[p_a.index];
        c_steps[p_a.index] = c_steps[c_to];
        c_steps[c_to] = c_t;
        return this.fn_withSteps(c_ctx, p_a.role, p_a.mission, c_steps);
    }

    private fn_reduceAddStep(p_a: Extract<OpAction, { type: 'addStep' }>): ReduceOut {
        const c_ctx = this.fn_missionSteps(p_a.role, p_a.mission);
        if ('message' in c_ctx) return c_ctx;
        const c_steps = [...c_ctx.steps];
        const c_new = Array.isArray(p_a.step) ? p_a.step : [p_a.step];
        if (typeof p_a.index === 'number' && p_a.index >= 0 && p_a.index <= c_steps.length) {
            c_steps.splice(p_a.index, 0, ...c_new);
        } else {
            c_steps.push(...c_new);
        }
        return this.fn_withSteps(c_ctx, p_a.role, p_a.mission, c_steps);
    }

    private fn_reduceDeleteStep(p_a: Extract<OpAction, { type: 'deleteStep' }>): ReduceOut {
        const c_ctx = this.fn_missionSteps(p_a.role, p_a.mission);
        if ('message' in c_ctx) return c_ctx;
        if (p_a.index < 0 || p_a.index >= c_ctx.steps.length) {
            return { path: `missions.${p_a.role}.${p_a.mission}.steps[${p_a.index}]`, message: 'step not found' };
        }
        const c_steps = [...c_ctx.steps];
        c_steps.splice(p_a.index, 1);
        return this.fn_withSteps(c_ctx, p_a.role, p_a.mission, c_steps);
    }

    /**
     * TASK-P6-03 — the map editor's step patch: keys merge into the step
     * (undefined deletes), an 'id' patch renames it and repoints
     * payload_from references of the mission's other steps.
     */
    private fn_reduceUpdateStep(p_a: Extract<OpAction, { type: 'updateStep' }>): ReduceOut {
        const c_ctx = this.fn_missionSteps(p_a.role, p_a.mission);
        if ('message' in c_ctx) return c_ctx;
        if (p_a.index < 0 || p_a.index >= c_ctx.steps.length) {
            return { path: `missions.${p_a.role}.${p_a.mission}.steps[${p_a.index}]`, message: 'step not found' };
        }
        const c_path = `missions.${p_a.role}.${p_a.mission}.steps[${p_a.index}]`;
        const c_step = c_ctx.steps[p_a.index];
        if (c_step === null || typeof c_step !== 'object') {
            return { path: c_path, message: 'step not found' };
        }
        const c_patch = p_a.patch ?? {};
        const c_next: Record<string, unknown> = { ...c_step };
        if (c_patch.id !== undefined && c_patch.id !== c_step.id) {
            const c_newId = String(c_patch.id);
            if (!RE_ID.test(c_newId)) {
                return { path: `${c_path}.id`, message: `step id '${c_newId}' must match ${RE_ID.source}` };
            }
            if (c_ctx.steps.some((s, i) => i !== p_a.index && s !== null && typeof s === 'object' && s.id === c_newId)) {
                return { path: `${c_path}.id`, message: `step id '${c_newId}' already used in this mission` };
            }
        }
        let c_steps = c_ctx.steps;
        if (typeof c_patch.id === 'string' && c_patch.id !== c_step.id) {
            // repoint payload_from references of the mission's other steps
            c_steps = c_ctx.steps.map((s, i) => {
                if (i === p_a.index || s === null || typeof s !== 'object') return s;
                const c_s = s as unknown as Record<string, unknown>;
                if (c_s.payload_from !== c_step.id) return s;
                return { ...c_s, payload_from: c_patch.id } as Step;
            });
        }
        for (const k of Object.keys(c_patch)) {
            if (c_patch[k] === undefined) delete c_next[k];
            else c_next[k] = c_patch[k];
        }
        const c_stepsOut = [...c_steps];
        c_stepsOut[p_a.index] = c_next as unknown as Step;
        return this.fn_withSteps(c_ctx, p_a.role, p_a.mission, c_stepsOut);
    }

    private fn_reduceSetEvent(p_a: Extract<OpAction, { type: 'setEvent' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_decl0 = c_op.events?.[p_a.name];
        if (p_a.changes === null) {
            if (c_decl0 === undefined || c_decl0 === null) {
                return { path: `events.${p_a.name}`, message: 'event not declared' };
            }
            const c_events = { ...(c_op.events ?? {}) };
            delete c_events[p_a.name];
            return { op: { ...c_op, events: c_events } };
        }
        const c_ch = p_a.changes;
        const c_decl: Record<string, unknown> = { ...(c_decl0 ?? {}) };
        // the classic panel's patch contract: an absent/undefined key is
        // left alone, null removes the key
        if (c_ch.persist !== undefined) {
            if (c_ch.persist === null) delete c_decl.persist;
            else c_decl.persist = c_ch.persist;
            // a fact never expires — the two meanings cannot coexist
            if (c_decl.persist === 'run') delete c_decl.ttl_s;
        }
        if (c_ch.payload !== undefined) {
            if (c_ch.payload === null) delete c_decl.payload;
            else if (typeof c_ch.payload !== 'object' || Array.isArray(c_ch.payload)) {
                return { path: `events.${p_a.name}.payload`, message: 'payload must be an object {field: type}' };
            } else c_decl.payload = c_ch.payload;
        }
        for (const k of ['ttl_s', 'target', 'serves']) {
            if (c_ch[k] === undefined) continue;
            if (c_ch[k] === null) delete c_decl[k];
            else c_decl[k] = c_ch[k];
        }
        return { op: { ...c_op, events: { ...(c_op.events ?? {}), [p_a.name]: c_decl as EventDecl } } };
    }

    private fn_reduceSetPhase(p_a: Extract<OpAction, { type: 'setPhase' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_phases = [...(c_op.phases ?? [])];
        const c_key = p_a.id ?? p_a.phase?.id;
        const c_idx = (c_key === undefined) ? -1
            : c_phases.findIndex((p) => p !== null && p.id === c_key);
        const c_out: Operation = { ...c_op };
        if (p_a.phase === null || p_a.phase === undefined) {
            if (c_idx < 0) return { path: 'phases', message: `no phase '${String(c_key)}'` };
            c_phases.splice(c_idx, 1);
        } else if (c_idx >= 0) {
            c_phases[c_idx] = p_a.phase;
        } else {
            c_phases.push(p_a.phase);
        }
        if (c_phases.length > 0) c_out.phases = c_phases;
        else delete c_out.phases;
        // WC-0070 — declare-on-use reaches phase enter_on: the event a
        // phase waits on joins `events`, the same rule the step paths
        // and the mission trigger apply; the enter_on select offers the
        // same unit-advert vocabulary the trigger picker declares from
        const c_enterOn = p_a.phase?.enter_on;
        return { op: typeof c_enterOn === 'string'
            ? this.fn_declareEventNames(c_out, [c_enterOn]) : c_out };
    }

    private fn_reduceSetArea(p_a: Extract<OpAction, { type: 'setArea' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        const c_out: Operation = { ...c_op };
        if (p_a.area === null || p_a.area === undefined) delete c_out.area;
        else c_out.area = p_a.area;
        return { op: c_out };
    }

    private fn_reduceMoveStepToMission(p_a: Extract<OpAction, { type: 'moveStepToMission' }>): ReduceOut {
        const c_from = this.fn_missionSteps(p_a.role, p_a.mission);
        if ('message' in c_from) return c_from;
        const c_to = this.fn_missionSteps(p_a.toRole, p_a.toMission);
        if ('message' in c_to) return c_to;
        const c_path = `missions.${p_a.role}.${p_a.mission}.steps[${p_a.index}]`;
        if (p_a.role === p_a.toRole && p_a.mission === p_a.toMission) {
            return { path: c_path, message: 'the step is already in this mission' };
        }
        const c_step = c_from.steps[p_a.index];
        if (c_step === undefined) return { path: c_path, message: 'step not found' };
        // the id stays unless the target already uses it
        const c_used = new Set(c_to.steps.map((s) => s.id));
        let c_id = c_step.id as string;
        for (let n = 2; c_used.has(c_id); ++n) c_id = `${c_step.id}_${n}`;
        let c_op = this.m_state.op as Operation;
        let c_det = this.m_state.detached;
        const fn_put = (p_role: string, p_mission: string, p_mis: Mission, p_steps: Step[]) => {
            const c_mis = { ...p_mis, steps: p_steps };
            if (p_role === CONST_DETACHED_ROLE) {
                c_det = { ...c_det, [p_mission]: c_mis };
            } else {
                c_op = { ...c_op, missions: { ...c_op.missions,
                    [p_role]: { ...c_op.missions?.[p_role], [p_mission]: c_mis } } };
            }
        };
        fn_put(p_a.role, p_a.mission, c_from.mis, c_from.steps.filter((_, i) => i !== p_a.index));
        // like an appended waypoint: before a final rtl, which stays last
        const c_moved = { ...c_step, id: c_id } as Step;
        const c_next = [...c_to.steps];
        c_next.splice(fn_appendIndex(c_next), 0, c_moved);
        fn_put(p_a.toRole, p_a.toMission, c_to.mis, c_next);
        // WC-0070 — declare-on-use at the document boundary: a step
        // leaving draft space brings event refs the bucket never
        // declared — declare them like an addStep does, or the move
        // fails validation as undeclared
        if (p_a.toRole !== CONST_DETACHED_ROLE) {
            c_op = this.fn_declareStepEvents(c_op, [c_moved]);
        }
        return {
            ...(c_op !== this.m_state.op ? { op: c_op } : {}),
            ...(c_det !== this.m_state.detached ? { detached: c_det } : {}),
        };
    }

    private fn_reduceReplaceMissionSteps(p_a: Extract<OpAction, { type: 'replaceMissionSteps' }>): ReduceOut {
        const c_ctx = this.fn_missionSteps(p_a.role, p_a.mission);
        if ('message' in c_ctx) return c_ctx;
        const c_step = c_ctx.steps[p_a.index];
        if (c_step === undefined) {
            return { path: `missions.${p_a.role}.${p_a.mission}.steps[${p_a.index}]`, message: 'step not found' };
        }
        const c_nav = (s: Step) => (s as { nav?: string })?.nav;
        const c_last = c_ctx.steps[c_ctx.steps.length - 1];
        const c_steps = [
            ...c_ctx.steps.filter((s) => s !== c_step && c_nav(s) === 'takeoff'),
            c_step,
            ...(c_last !== c_step && c_nav(c_last) === 'rtl' ? [c_last] : []),
        ];
        return this.fn_withSteps(c_ctx, p_a.role, p_a.mission, c_steps);
    }

    private fn_reduceRenamePlace(p_a: Extract<OpAction, { type: 'renamePlace' }>): ReduceOut {
        const c_op = this.m_state.op;
        if (c_op === null) return { path: '', message: 'no operation loaded' };
        if (c_op.places?.[p_a.name] === undefined) {
            return { path: `places.${p_a.name}`, message: `no place '${p_a.name}'` };
        }
        if (!RE_ID.test(p_a.to)) {
            return { path: 'places', message: `place name '${p_a.to}' must match ${RE_ID.source}` };
        }
        if (c_op.places[p_a.to] !== undefined) {
            return { path: `places.${p_a.to}`, message: `place '${p_a.to}' already exists` };
        }
        const c_out = fn_renamePlaceRefs(c_op, this.m_state.detached, p_a.name, p_a.to);
        return { op: c_out.op, detached: c_out.detached as Record<string, Mission> };
    }

    private fn_reduceSetFence(p_a: Extract<OpAction, { type: 'setFence' }>): ReduceOut {
        const c_op: Operation = this.m_state.op
            ?? { fileType: 'de_operation', schema: 'de.operation/2', op: 'operation' };
        const c_fences = [...(c_op.fences ?? [])];
        if (p_a.fence === null || p_a.fence === undefined) {
            const c_idx = c_fences.findIndex((f) => f !== null && f.id === p_a.previousId);
            if (c_idx < 0) return { path: 'fences', message: `no fence '${String(p_a.previousId)}'` };
            c_fences.splice(c_idx, 1);
            const c_out: Operation = { ...c_op, fences: c_fences };
            if (c_fences.length === 0) delete c_out.fences;
            return { op: c_out };
        }
        const c_id = (typeof p_a.fence.id === 'string' && p_a.fence.id !== '') ? p_a.fence.id : 'fence';
        if (typeof p_a.previousId === 'string' && p_a.previousId !== '' && p_a.previousId !== c_id) {
            const c_prev = c_fences.findIndex((f) => f !== null && f.id === p_a.previousId);
            if (c_prev >= 0) c_fences.splice(c_prev, 1);
        }
        const c_idx = c_fences.findIndex((f) => f !== null && f.id === c_id);
        if (c_idx >= 0) c_fences[c_idx] = { ...p_a.fence, id: c_id };
        else c_fences.push({ ...p_a.fence, id: c_id });
        return { op: { ...c_op, fences: c_fences } };
    }

    /* ------------------------- dispatch ---------------------------- */

    fn_dispatch(p_action: OpAction): OpDispatchResult {
        // TASK-SG-03 — the run view is read-only at the store level, so
        // a stray gesture (Flow controls, the side panel editors, an
        // in-flight save reply) can never mark the snapshot dirty.
        if (this.m_state.view !== null && C_RUN_VIEW_BLOCKED.has(p_action.type)) {
            return fn_failAt('', 'the running plan view is read-only');
        }
        switch (p_action.type) {
            case 'load': {
                const c_op = p_action.op ?? null;
                let c_stored = c_op;
                if (c_op !== null) {
                    // the store only ever holds a valid document
                    const v = validateOperation(c_op);
                    if (v.ok !== true || v.operation === undefined) {
                        return fn_fail(v.errors, v.warnings);
                    }
                    c_stored = v.operation;
                }
                this.m_group = { key: undefined, t: 0 };
                this.m_cleanOp = (p_action.dirty === true) ? null : c_stored;
                /**
                 * P6-05 — the deploy slice survives a load ONLY when the
                 * incoming document is the same op the wizard state was
                 * built for (the reload path re-loads the same .deop).
                 * Any other document resets it — js_opDeploy's store
                 * watch aborts a live run that no longer matches.
                 */
                let c_deploy = fn_initialDeploy();
                if (c_stored !== null && this.m_state.deploy.opHash !== '') {
                    try {
                        // MP-0437/D10 — opHash is the run identity; the
                        // stored doc resolves with the deploy's bound inputs
                        if (fn_runOpHash(c_stored, this.m_state.deploy.inputs) ===
                            this.m_state.deploy.opHash) {
                            c_deploy = this.m_state.deploy;
                        }
                    } catch (e) { /* a hashing hiccup never blocks a load */ }
                }
                this.m_state = {
                    ...this.m_state,
                    op: c_stored,
                    file: fn_mergeFile(this.m_state.file, p_action.file),
                    selection: {},
                    dirty: p_action.dirty === true,
                    history: { past: [], future: [] },
                    checks: { errors: [], warnings: [], findings: [] },
                    deploy: c_deploy,
                    // a real load exits the run view — the parked doc is
                    // dropped, the user chose a different document
                    view: null,
                };
                this.fn_emit();
                return fn_ok(true);
            }
            case 'viewRun': {
                const v = validateOperation(p_action.op);
                if (v.ok !== true || v.operation === undefined) {
                    return fn_fail(v.errors, v.warnings);
                }
                const c_stored = v.operation;
                this.m_group = { key: undefined, t: 0 };
                // a nested viewRun keeps the FIRST parked doc — exit must
                // always land back on the real workspace document
                const c_prev = this.m_state.view?.prev ?? {
                    op: this.m_state.op,
                    file: this.m_state.file,
                    dirty: this.m_state.dirty,
                    selection: this.m_state.selection,
                    deploy: this.m_state.deploy,
                };
                let c_deploy = fn_initialDeploy();
                if (this.m_state.deploy.opHash !== '') {
                    try {
                        // a view of the prepared op keeps the binding —
                        // the lane chips then show the live assignment
                        // MP-0437/D10 — opHash is the run identity
                        if (fn_runOpHash(c_stored, this.m_state.deploy.inputs) ===
                            this.m_state.deploy.opHash) {
                            c_deploy = this.m_state.deploy;
                        }
                    } catch (e) { /* a hashing hiccup never blocks a view */ }
                }
                this.m_state = {
                    ...this.m_state,
                    op: c_stored,
                    file: {},
                    view: {
                        run: p_action.run, op_hash: p_action.op_hash,
                        missionId: p_action.missionId, prev: c_prev,
                    },
                    selection: {},
                    dirty: false,
                    history: { past: [], future: [] },
                    checks: { errors: [], warnings: [], findings: [] },
                    deploy: c_deploy,
                };
                this.fn_emit();
                return fn_ok(true);
            }
            case 'exitRunView': {
                const c_view = this.m_state.view;
                if (c_view === null) return fn_ok(false);
                this.m_group = { key: undefined, t: 0 };
                this.m_state = {
                    ...this.m_state,
                    op: c_view.prev.op,
                    file: c_view.prev.file,
                    view: null,
                    selection: c_view.prev.selection,
                    dirty: c_view.prev.dirty,
                    history: { past: [], future: [] },
                    checks: { errors: [], warnings: [], findings: [] },
                    deploy: c_view.prev.deploy,
                };
                this.fn_emit();
                return fn_ok(true);
            }
            case 'newFromTemplate': {
                // P6-04 — the library hands over the expanded document;
                // name-only keeps the old minimal-document path.
                if (p_action.op !== undefined && p_action.op !== null) {
                    return this.fn_dispatch({
                        type: 'load', op: p_action.op,
                        file: { name: 'template', ...(p_action.file ?? {}) },
                        dirty: true,
                    });
                }
                const c_name = (typeof p_action.name === 'string' && p_action.name !== '')
                    ? p_action.name : 'operation';
                const c_op: Operation = {
                    fileType: 'de_operation', schema: 'de.operation/2', op: c_name,
                };
                return this.fn_dispatch({
                    type: 'load', op: c_op,
                    file: { name: typeof p_action.name === 'string' && p_action.name !== '' ? p_action.name : 'template' },
                    dirty: true,
                });
            }
            case 'commit':
                return this.fn_applyEdit({ op: p_action.op },
                    { group: p_action.group, file: p_action.file });
            case 'setRoleField':
                return this.fn_applyEdit(this.fn_reduceSetRoleField(p_action), { group: p_action.group });
            case 'deleteRole': {
                const c_res = this.fn_applyEdit(this.fn_reduceDeleteRole(p_action), {});
                if (c_res.ok === true && c_res.changed === true) {
                    // the deploy binding and the shared selection are
                    // non-document slices keyed by role — drop both refs
                    const c_binding = { ...this.m_state.deploy.binding };
                    delete c_binding[p_action.role];
                    this.m_state = {
                        ...this.m_state,
                        deploy: { ...this.m_state.deploy, binding: c_binding },
                        selection: (this.m_state.selection.role === p_action.role)
                            ? {} : this.m_state.selection,
                    };
                    this.fn_emit();
                }
                return c_res;
            }
            case 'addMission':
                return this.fn_applyEdit(this.fn_reduceAddMission(p_action), {});
            case 'updateMission':
                return this.fn_applyEdit(this.fn_reduceUpdateMission(p_action), { group: p_action.group });
            case 'moveMission':
                return this.fn_applyEdit(this.fn_reduceMoveMission(p_action), {});
            case 'moveMissionToRole': {
                const c_res = this.fn_applyEdit(this.fn_reduceMoveMissionToRole(p_action), {});
                if (c_res.ok === true && c_res.changed === true
                    && this.m_state.selection.role === p_action.role
                    && this.m_state.selection.mission === p_action.id) {
                    // the highlight rides with the mission — doc role,
                    // another doc role, or the detached bucket
                    this.m_state = { ...this.m_state,
                        selection: { ...this.m_state.selection, role: p_action.to } };
                    this.fn_emit();
                }
                return c_res;
            }
            case 'deleteMission':
                return this.fn_applyEdit(this.fn_reduceDeleteMission(p_action), {});
            case 'setMissionPhase':
                return this.fn_applyEdit(this.fn_reduceSetMissionPhase(p_action), {});
            case 'setEnd':
                return this.fn_applyEdit(this.fn_reduceSetEnd(p_action), {});
            case 'setHandler':
                return this.fn_applyEdit(this.fn_reduceSetHandler(p_action), {});
            case 'moveStep':
                return this.fn_applyEdit(this.fn_reduceMoveStep(p_action), {});
            case 'addStep':
                return this.fn_applyEdit(this.fn_reduceAddStep(p_action), {});
            case 'deleteStep':
                return this.fn_applyEdit(this.fn_reduceDeleteStep(p_action), {});
            case 'updateStep':
                return this.fn_applyEdit(this.fn_reduceUpdateStep(p_action), { group: p_action.group });
            case 'setEvent':
                return this.fn_applyEdit(this.fn_reduceSetEvent(p_action), {});
            case 'setPhase':
                return this.fn_applyEdit(this.fn_reduceSetPhase(p_action), {});
            case 'setArea':
                return this.fn_applyEdit(this.fn_reduceSetArea(p_action), {});
            case 'setFence':
                return this.fn_applyEdit(this.fn_reduceSetFence(p_action), {});
            case 'pinMissionColors': {
                const c_out = this.fn_reducePinMissionColors();
                if (!('message' in c_out) && c_out.op === this.m_state.op) return fn_ok(false);
                return this.fn_applyEdit(c_out, {});
            }
            case 'replaceMissionSteps':
                return this.fn_applyEdit(this.fn_reduceReplaceMissionSteps(p_action), {});
            case 'moveStepToMission': {
                const c_res = this.fn_applyEdit(this.fn_reduceMoveStepToMission(p_action), {});
                if (c_res.ok === true) {
                    const c_ctx = this.fn_missionSteps(p_action.toRole, p_action.toMission);
                    if (!('message' in c_ctx)) {
                        this.m_state = { ...this.m_state, selection: {
                            role: p_action.toRole, mission: p_action.toMission,
                            step: c_ctx.steps[fn_appendIndex(c_ctx.steps) - 1].id as string,
                        } };
                        this.fn_emit();
                    }
                }
                return c_res;
            }
            case 'renamePlace':
                return this.fn_applyEdit(this.fn_reduceRenamePlace(p_action), {});
            case 'select':
                this.m_state = { ...this.m_state, selection: { ...p_action.selection } };
                this.fn_emit();
                return fn_ok(true);
            case 'undo': {
                const c_past = this.m_state.history.past;
                if (c_past.length === 0) return fn_ok(false);
                const c_prev = c_past[c_past.length - 1];
                this.m_group = { key: undefined, t: 0 };
                this.m_state = {
                    ...this.m_state,
                    op: c_prev.op,
                    selection: c_prev.selection,
                    detached: c_prev.detached,
                    dirty: c_prev.op !== this.m_cleanOp,
                    history: {
                        past: c_past.slice(0, -1),
                        future: [...this.m_state.history.future,
                            { op: this.m_state.op, selection: this.m_state.selection,
                                detached: this.m_state.detached }],
                    },
                };
                this.fn_emit();
                return fn_ok(true);
            }
            case 'redo': {
                const c_future = this.m_state.history.future;
                if (c_future.length === 0) return fn_ok(false);
                const c_next = c_future[c_future.length - 1];
                this.m_group = { key: undefined, t: 0 };
                this.m_state = {
                    ...this.m_state,
                    op: c_next.op,
                    selection: c_next.selection,
                    detached: c_next.detached,
                    dirty: c_next.op !== this.m_cleanOp,
                    history: {
                        past: [...this.m_state.history.past,
                            { op: this.m_state.op, selection: this.m_state.selection,
                                detached: this.m_state.detached }],
                        future: c_future.slice(0, -1),
                    },
                };
                this.fn_emit();
                return fn_ok(true);
            }
            case 'markSaved':
                this.m_cleanOp = this.m_state.op;
                this.m_state = {
                    ...this.m_state,
                    file: fn_mergeFile(this.m_state.file, p_action.file),
                    dirty: false,
                };
                this.fn_emit();
                return fn_ok(true);
            case 'setFile':
                this.m_state = { ...this.m_state, file: fn_mergeFile(this.m_state.file, p_action.file) };
                this.fn_emit();
                return fn_ok(true);
            case 'setChecks':
                this.m_state = { ...this.m_state, checks: p_action.checks };
                this.fn_emit();
                return fn_ok(true);
            case 'setDeploy': {
                const c_next: OpDeployState = { ...this.m_state.deploy, ...p_action.deploy };
                if (p_action.deploy.binding !== undefined) {
                    c_next.binding = fn_deploySanitizeBinding(p_action.deploy.binding);
                }
                const c_same = c_next.step === this.m_state.deploy.step
                    && c_next.opHash === this.m_state.deploy.opHash
                    && c_next.run === this.m_state.deploy.run
                    && c_next.tStart === this.m_state.deploy.tStart
                    && fn_deployBindingEqual(c_next.binding, this.m_state.deploy.binding)
                    // MP-0335 — an inputs-only pick must still land
                    && fn_deployInputsEqual(c_next.inputs, this.m_state.deploy.inputs);
                if (c_same) return fn_ok(false);
                this.m_state = { ...this.m_state, deploy: c_next };
                this.fn_emit();
                return fn_ok(true);
            }
            case 'reset':
                this.m_group = { key: undefined, t: 0 };
                this.m_cleanOp = null;
                this.m_state = fn_initialState();
                this.fn_emit();
                return fn_ok(true);
            default:
                return fn_failAt('', 'unknown action');
        }
    }
}

export const js_opStore = new ClssOpStore();
