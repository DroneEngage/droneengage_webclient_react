/**
 * TASK-P6-04 — the library's insert layer: substitution + merge into a
 * de.operation/2 document + validate + verify, one pure call.
 *
 * The UI dispatches the returned document through a single opStore
 * action (`commit` for a mission insert, `newFromTemplate` for a new
 * operation), so undo removes the whole insertion as one step — the
 * merge happens BEFORE the store sees the document, never as a burst of
 * actions.
 *
 * Merge rules (spec): the mission id is renamed `<id>`, `<id>_2`, … on
 * clashes; a missing target role is created ({count:1, vehicle}); the
 * template's `needs` union into role.requires; its `events` merge into
 * op.events (an existing declaration wins); an inserted 'op.start'
 * trigger demotes the role's other op.start missions to 'manual' (the
 * updateMission rule, kept consistent); the mission carries
 * meta {template_id, ver} for traceability.
 *
 * Pure module — no DOM, no session, no clock.
 */

import { type ValidationError, validateOperation, fn_missionIsSensor } from '../validate';
import { fn_verifyOperation } from '../verify/index';
import type { Finding, VerifyCtx } from '../verify/types';
import type { EventDecl, Mission, Operation, Role } from '../types';
import { type DeTemplate, OP_SCHEMA_ID } from './templateTypes';
import { fn_substituteTemplate } from './template';

/* ------------------------------------------------------------------ *
 *  Result / option shapes                                              *
 * ------------------------------------------------------------------ */

export interface InsertOpts {
    /** target role — defaults to tpl.role, then the first role, then 'solo'. */
    role?: string;
    /** verify context (binding/registries); absent = ctx-less check. */
    ctx?: VerifyCtx;
    /** true = skip the verifier (preview paths). */
    skipVerify?: boolean;
}

export interface MissionInsertResult {
    ok: boolean;
    errors: ValidationError[];
    warnings: ValidationError[];
    /** fn_verifyOperation findings on the merged doc ([] when skipped). */
    findings: Finding[];
    /** the merged operation — dispatch it as ONE commit action. */
    op?: Operation;
    /** the role the mission landed in. */
    role?: string;
    /** the mission id actually used ('<id>' or '<id>_N' on a clash). */
    mission?: string;
}

export interface OperationInsertResult {
    ok: boolean;
    errors: ValidationError[];
    warnings: ValidationError[];
    findings: Finding[];
    op?: Operation;
}

/* ------------------------------------------------------------------ *
 *  Small helpers                                                       *
 * ------------------------------------------------------------------ */

function fn_isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fn_clone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
}

/** 'op.start' | 'manual' | 'event' — same rule as opStore/flowLayout. */
function fn_triggerType(p_trigger: unknown): 'op.start' | 'manual' | 'event' {
    if (p_trigger === 'op.start') return 'op.start';
    if (p_trigger === undefined || p_trigger === null || p_trigger === 'manual') return 'manual';
    const c_ev = (typeof p_trigger === 'object')
        ? (p_trigger as { event?: unknown }).event : p_trigger;
    return (c_ev === 'op.start') ? 'op.start' : 'event';
}

/** '<id>' free, else '<id>_2', '<id>_3', … */
export function fn_freeId(p_existing: ReadonlySet<string>, p_id: string): string {
    if (p_existing.has(p_id) !== true) return p_id;
    for (let n = 2; ; ++n) {
        const c = `${p_id}_${n}`;
        if (p_existing.has(c) !== true) return c;
    }
}

/** verify the merged doc; sev 'error' findings block the insert. */
function fn_verifyMerged(
    p_op: Operation, p_opts: InsertOpts | undefined,
): { ok: boolean; errors: ValidationError[]; findings: Finding[] } {
    if (p_opts?.skipVerify === true) return { ok: true, errors: [], findings: [] };
    const c_findings = fn_verifyOperation(p_op, p_opts?.ctx ?? {});
    const c_errs = c_findings
        .filter((f) => f.sev === 'error')
        .map((f) => ({ path: f.path, message: `${f.rule}: ${f.msg}` }));
    return { ok: c_errs.length === 0, errors: c_errs, findings: c_findings };
}

/* ------------------------------------------------------------------ *
 *  Mission insert                                                      *
 * ------------------------------------------------------------------ */

/**
 * Substitute + merge a mission template into `p_op` (null = a fresh
 * operation named after the template). Returns the merged document —
 * the caller commits it as one action.
 */
export function fn_insertMissionTemplate(
    p_op: Operation | null,
    p_tpl: DeTemplate,
    p_values?: Record<string, unknown>,
    p_opts?: InsertOpts,
): MissionInsertResult {
    const c_fail = (errors: ValidationError[], warnings: ValidationError[] = [], findings: Finding[] = []):
        MissionInsertResult => ({ ok: false, errors, warnings, findings });
    if (p_tpl.kind !== 'mission') {
        return c_fail([{ path: 'kind', message: `template '${p_tpl.id}' is an operation template` }]);
    }

    // resolve the target role BEFORE substitution — '{{role}}' binds it
    const c_op0: Operation = p_op !== null ? fn_clone(p_op)
        : { fileType: 'de_operation', schema: 'de.operation/2', op: p_tpl.id };
    const c_role = p_opts?.role ?? p_tpl.role ?? Object.keys(c_op0.roles ?? {})[0] ?? 'solo';

    const c_sub = fn_substituteTemplate(p_tpl, p_values, { role: c_role });
    if (c_sub.ok !== true || !fn_isObject(c_sub.body)) {
        return c_fail(c_sub.errors.length > 0
            ? c_sub.errors
            : [{ path: 'body', message: 'the substituted mission body is not an object' }]);
    }
    const c_mission = fn_clone(c_sub.body) as unknown as Mission;

    // the role: create {count:1, vehicle} when missing; union `needs`
    const c_roles: Record<string, Role> = { ...(c_op0.roles ?? {}) };
    const c_role0 = c_roles[c_role];
    if (c_role0 === undefined) {
        const c_new: Role = { count: p_tpl.count ?? 1 };
        if (p_tpl.vehicle !== undefined) c_new.vehicle = p_tpl.vehicle;
        if ((p_tpl.needs ?? []).length > 0) c_new.requires = [...(p_tpl.needs ?? [])];
        c_roles[c_role] = c_new;
    } else {
        const c_missing = (p_tpl.needs ?? []).filter((n) => !(c_role0.requires ?? []).includes(n));
        if (c_missing.length > 0) {
            c_roles[c_role] = { ...c_role0, requires: [...(c_role0.requires ?? []), ...c_missing] };
        }
    }

    // mission id: '<id>', '<id>_2', …
    const c_lib0 = c_op0.missions?.[c_role] ?? {};
    const c_mid = fn_freeId(new Set(Object.keys(c_lib0)), p_tpl.id);
    const c_lib: Record<string, Mission> = { ...c_lib0 };

    // the updateMission rule: one 'op.start' per role — the newest wins
    if (fn_triggerType(c_mission.trigger) === 'op.start') {
        for (const k of Object.keys(c_lib)) {
            if (fn_triggerType(c_lib[k].trigger) === 'op.start') {
                c_lib[k] = { ...c_lib[k], trigger: 'manual' };
            }
        }
    }

    // traceability (spec): the inserted mission records its template
    c_mission.meta = { ...(c_mission.meta ?? {}), template_id: p_tpl.id, ver: p_tpl.ver ?? 1 };
    c_lib[c_mid] = c_mission;

    // declared events merge — an existing declaration wins
    let c_events = c_op0.events;
    const c_newEv = p_tpl.events ?? {};
    for (const name of Object.keys(c_newEv)) {
        if (c_events === undefined) c_events = {};
        if (c_events[name] === undefined) {
            c_events = { ...c_events, [name]: c_newEv[name] as EventDecl };
        }
    }

    const c_merged: Operation = {
        ...c_op0, roles: c_roles,
        missions: { ...(c_op0.missions ?? {}), [c_role]: c_lib },
    };
    if (c_events !== undefined) c_merged.events = c_events;

    const c_v = validateOperation(c_merged);
    if (c_v.ok !== true || c_v.operation === undefined) {
        return c_fail(c_v.errors, c_v.warnings);
    }
    const c_ver = fn_verifyMerged(c_v.operation, p_opts);
    if (c_ver.ok !== true) {
        return c_fail(c_ver.errors, c_v.warnings, c_ver.findings);
    }
    return {
        ok: true, errors: [], warnings: c_v.warnings, findings: c_ver.findings,
        op: c_v.operation, role: c_role, mission: c_mid,
    };
}

/* ------------------------------------------------------------------ *
 *  Operation template                                                  *
 * ------------------------------------------------------------------ */

/**
 * Substitute an operation template into a complete de.operation/2
 * document (fileType/schema/op name filled when the body omits them),
 * validated + verified. The caller dispatches it through the
 * `newFromTemplate` store action — a fresh document, not an undo step.
 */
export function fn_newOperationFromTemplate(
    p_tpl: DeTemplate,
    p_values?: Record<string, unknown>,
    p_opts?: InsertOpts,
): OperationInsertResult {
    const c_fail = (errors: ValidationError[], warnings: ValidationError[] = [], findings: Finding[] = []):
        OperationInsertResult => ({ ok: false, errors, warnings, findings });
    if (p_tpl.kind !== 'operation') {
        return c_fail([{ path: 'kind', message: `template '${p_tpl.id}' is a mission template` }]);
    }
    const c_sub = fn_substituteTemplate(p_tpl, p_values);
    if (c_sub.ok !== true || !fn_isObject(c_sub.body)) {
        return c_fail(c_sub.errors.length > 0
            ? c_sub.errors
            : [{ path: 'body', message: 'the substituted operation body is not an object' }]);
    }
    const c_doc = fn_clone(c_sub.body) as Record<string, unknown>;
    if (c_doc.fileType === undefined) c_doc.fileType = 'de_operation';
    if (c_doc.schema === undefined) c_doc.schema = OP_SCHEMA_ID;
    if (c_doc.op === undefined) c_doc.op = p_tpl.id;

    const c_v = validateOperation(c_doc);
    if (c_v.ok !== true || c_v.operation === undefined) {
        return c_fail(c_v.errors, c_v.warnings);
    }
    const c_ver = fn_verifyMerged(c_v.operation, p_opts);
    if (c_ver.ok !== true) {
        return c_fail(c_ver.errors, c_v.warnings, c_ver.findings);
    }
    return {
        ok: true, errors: [], warnings: c_v.warnings, findings: c_ver.findings,
        op: c_v.operation,
    };
}

/* ------------------------------------------------------------------ *
 *  Fit + search helpers (the Library tab filters)                      *
 * ------------------------------------------------------------------ */

export interface TemplateFitTarget {
    /** the selected role's vehicle class; undefined = unconstrained role. */
    vehicle?: string;
    /** capability namespaces available to the role (bound unit's caps,
     *  or role.requires when nothing is bound); undefined = unknown. */
    caps?: readonly string[];
}

export interface TemplateFitReason {
    code: 'vehicle_mismatch' | 'static_needs_sensor' | 'missing_caps';
    /** e.g. the missing namespace list. */
    detail?: string;
}

export interface TemplateFit {
    fit: boolean;
    reasons: TemplateFitReason[];
}

/**
 * "Fits the selected role": vehicle-class compatibility plus the
 * template's `needs` against the role's available capability
 * namespaces. A static role takes sensor missions only. Operation
 * templates always fit (they bring their own roles).
 */
export function fn_templateFits(p_tpl: DeTemplate, p_target?: TemplateFitTarget): TemplateFit {
    const c_reasons: TemplateFitReason[] = [];
    if (p_tpl.kind !== 'mission' || p_target === undefined) {
        return { fit: true, reasons: c_reasons };
    }
    const c_sensorOnly = fn_isObject(p_tpl.body)
        && fn_missionIsSensor(p_tpl.body as { steps?: unknown });
    const c_tv = p_target.vehicle;
    if (c_tv === 'static' && c_sensorOnly !== true) {
        c_reasons.push({ code: 'static_needs_sensor' });
    }
    const c_mv = p_tpl.vehicle;
    if (c_mv !== undefined && c_mv !== 'any'
        && c_tv !== undefined && c_tv !== 'any' && c_mv !== c_tv) {
        c_reasons.push({ code: 'vehicle_mismatch', detail: `${c_tv} ≠ ${c_mv}` });
    }
    const c_needs = p_tpl.needs ?? [];
    if (p_target.caps !== undefined && c_needs.length > 0) {
        // family match: a bare namespace is satisfied by `ns` or any
        // `ns_<scope>` member (same rule as fn_capPresent in binding.ts)
        const c_missing = c_needs.filter((n) => !p_target.caps
            ?.some((c) => c === n || c.startsWith(n + '_')));
        if (c_missing.length > 0) {
            c_reasons.push({ code: 'missing_caps', detail: c_missing.join(', ') });
        }
    }
    return { fit: c_reasons.length === 0, reasons: c_reasons };
}

/** search string match: id, title, desc, tags — case-insensitive substring. */
export function fn_templateSearch(p_tpl: DeTemplate, p_search: string): boolean {
    const q = p_search.trim().toLowerCase();
    if (q === '') return true;
    if (p_tpl.id.toLowerCase().includes(q)) return true;
    if (p_tpl.title.toLowerCase().includes(q)) return true;
    if ((p_tpl.desc ?? '').toLowerCase().includes(q)) return true;
    for (const t of p_tpl.tags ?? []) {
        if (t.toLowerCase().includes(q)) return true;
    }
    return false;
}
