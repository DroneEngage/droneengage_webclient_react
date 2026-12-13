/**
 * MP-0493 — live amend classifier + package builder (pure).
 *
 * Sub-plan 1.5 of MP-0425: when the operator edits the operation while a
 * run is live, this module decides whether the change is safe to send
 * in flight and, when it is, builds the amended role package every
 * bound unit must fly (LIVE-OPERATIONS.md section 3 safe subset,
 * section 5 two-phase amend+commit — decided D-0223/D-0226: the amend
 * goes to EVERY bound unit because op_hash is shared fleet state).
 *
 * Input: the operation the run is bound to, the edited operation, the
 * deploy inputs ('$input.' values) and the run state of each bound
 * unit (active mission + pause stack + held package hash, from the run
 * store). Output: safe, the refusal reasons (path + rule), the new run
 * hash (fn_runOpHash) and one amended package per bound unit.
 *
 * Classification runs on the RESOLVED documents — '$input.' values
 * substituted, '@name' places bound — the same doc compileOperation
 * and fn_runOpHash see, so an edit that only moves authoring machinery
 * classifies exactly like the geometry change it produces.
 *
 * Pure module — no DOM, no session, no sockets.
 */

import { fn_resolveInputs } from '../inputs/resolve';
import { fn_resolvePlaces } from '../places/resolve';
import { fn_runOpHash } from '../runOpHash';
import { compileOperation } from '../compile';
import { fn_packageWire } from '../packageHash';
import { fn_canonicalJson } from '../canonicalJson';
import type { CapRegistry } from '../capRegistry';
import type { ValidationError } from '../validate';
import type { Operation, Role, VehicleClass } from '../types';
import type {
    LiveAmendInput, LiveAmendRefusal, LiveAmendResult, LiveAmendUnitPackage,
    LiveAmendUnitState,
} from './deployTypes';

/* ------------------------------------------------------------------ *
 *  The safe subset (LIVE-OPERATIONS.md section 3)                     *
 * ------------------------------------------------------------------ */

/**
 * Operation top-level fields whose change is live-safe: the display
 * name, the comment, and the authoring machinery (places/assumptions/
 * inputs) that the resolve pass strips before compile — a residual
 * diff there never reaches the wire.
 */
const OP_FIELDS_SAFE: ReadonlySet<string> = new Set([
    'op', 'comment', 'places', 'assumptions', 'inputs',
]);

/**
 * Operation top-level fields whose change is refused, with the
 * safe-subset rule id. Everything not listed here or in OP_FIELDS_SAFE
 * is refused as 'field-not-in-safe-set' — the table is exhaustive for
 * the fields a de.operation/2 doc carries today.
 */
const OP_FIELDS_REFUSED: Record<string, string> = {
    fileType: 'schema-version',
    schema: 'schema-version',
    roles: 'role-fields',
    events: 'event-defs',
    handlers: 'handlers',
    fences: 'fences',
    phases: 'fleet-phases',
    end: 'fleet-end',
    world_model: 'fleet-metadata',
    area: 'runtime-metadata',
    alt_layers: 'runtime-metadata',
    params: 'runtime-metadata',
    confirm: 'confirm-policies',
};

/**
 * Mission fields whose change is live-safe on an ELIGIBLE mission
 * (pending for every bound unit — see fn_unitInFlight): the compiled
 * segment content, the sensor steps/claims/on_exit, the end state and
 * backstop, display metadata.
 */
const MISSION_FIELDS_SAFE: ReadonlySet<string> = new Set([
    'steps', 'on_exit', 'end', 'end_backstop', 'repeat_min_s', 'meta', 'color',
]);

/**
 * Mission fields whose change is refused on ANY mission, with the
 * safe-subset rule id: trigger vocabulary (trigger/priority/on_busy —
 * the latched/seen event log and consumed once keys already ran),
 * template machinery (allocate/gen/each_point/precheck/approval/
 * transit — a claimed sector mission is a live dynamic instance), and
 * mission params (they feed trigger `when` expressions too).
 */
const MISSION_FIELDS_REFUSED: Record<string, string> = {
    trigger: 'mission-trigger',
    priority: 'mission-priority',
    on_busy: 'mission-on-busy',
    allocate: 'template-fields',
    gen: 'template-fields',
    each_point: 'template-fields',
    precheck: 'template-fields',
    approval: 'template-fields',
    transit: 'template-fields',
    params: 'mission-params',
};

const VEHICLE_CLASSES: readonly string[] = ['copter', 'plane', 'rover', 'static'];

/* ------------------------------------------------------------------ *
 *  Helpers                                                           *
 * ------------------------------------------------------------------ */

function fn_isObj(p_v: unknown): p_v is Record<string, unknown> {
    return p_v !== null && typeof p_v === 'object' && !Array.isArray(p_v);
}

/** deep equality through the canonical form — key order never matters. */
function fn_same(p_a: unknown, p_b: unknown): boolean {
    // absent key vs present value — canonicalJson cannot represent
    // undefined, so the presence check comes first
    if (p_a === undefined || p_b === undefined) return p_a === p_b;
    try {
        return fn_canonicalJson(p_a) === fn_canonicalJson(p_b);
    } catch {
        return false;   // not JSON-representable — treat as changed
    }
}

/**
 * inputs -> places resolution, the same two passes fn_runOpHash and
 * compileOperation apply. Returns the resolved doc or pushes one
 * refusal per diagnostic.
 */
function fn_resolveDoc(
    p_op: unknown,
    p_inputs: Record<string, unknown> | undefined,
    p_reasons: LiveAmendRefusal[],
): Operation | undefined {
    const c_in = fn_resolveInputs(p_op as Operation, p_inputs);
    if (!c_in.ok || c_in.op === undefined) {
        for (const e of c_in.errors) {
            p_reasons.push({ path: e.path, rule: 'unresolved', message: e.message });
        }
        return undefined;
    }
    const c_pl = fn_resolvePlaces(c_in.op);
    if (!c_pl.ok || c_pl.op === undefined) {
        for (const e of c_pl.errors) {
            p_reasons.push({ path: e.path, rule: 'unresolved', message: e.message });
        }
        return undefined;
    }
    return c_pl.op;
}

/**
 * Classify one changed operation top-level field. Returns true when the
 * field is live-safe; refused fields push a reason. 'missions' is
 * handled by the caller (it needs per-mission granularity).
 */
function fn_classifyOpField(
    p_key: string,
    p_reasons: LiveAmendRefusal[],
): boolean {
    if (OP_FIELDS_SAFE.has(p_key)) return true;
    const c_rule = OP_FIELDS_REFUSED[p_key] ?? 'field-not-in-safe-set';
    p_reasons.push({ path: p_key, rule: c_rule });
    return false;
}

/**
 * Diff the two resolved docs' missions.<role>.<id> libraries.
 * `p_changed` collects role -> mission ids whose SAFE fields changed
 * (the per-unit in-flight check runs on those); every refused field
 * pushes a global reason.
 */
function fn_diffMissions(
    p_bound: Operation,
    p_edited: Operation,
    p_reasons: LiveAmendRefusal[],
    p_changed: Map<string, Set<string>>,
): void {
    const a_libs = (p_bound.missions ?? {}) as Record<string, Record<string, unknown>>;
    const b_libs = (p_edited.missions ?? {}) as Record<string, Record<string, unknown>>;
    const c_roles = Array.from(new Set([...Object.keys(a_libs), ...Object.keys(b_libs)])).sort();
    for (const c_role of c_roles) {
        const a_lib = a_libs[c_role];
        const b_lib = b_libs[c_role];
        const c_mids = Array.from(new Set([
            ...Object.keys(fn_isObj(a_lib) ? a_lib : {}),
            ...Object.keys(fn_isObj(b_lib) ? b_lib : {}),
        ])).sort();
        for (const c_mid of c_mids) {
            const c_path = `missions.${c_role}.${c_mid}`;
            const a_m = fn_isObj(a_lib) ? a_lib[c_mid] : undefined;
            const b_m = fn_isObj(b_lib) ? b_lib[c_mid] : undefined;
            // add / remove / rename — run state references mission ids
            // (active mission, pause stack, once keys, kept triggers)
            if (a_m === undefined || b_m === undefined) {
                p_reasons.push({
                    path: c_path, rule: 'mission-set-change',
                    message: a_m === undefined
                        ? `mission '${c_mid}' added — mission add/remove/rename is refused`
                        : `mission '${c_mid}' removed — mission add/remove/rename is refused`,
                });
                continue;
            }
            if (!fn_isObj(a_m) || !fn_isObj(b_m)) {
                p_reasons.push({ path: c_path, rule: 'field-not-in-safe-set' });
                continue;
            }
            const c_fields = Array.from(new Set([...Object.keys(a_m), ...Object.keys(b_m)])).sort();
            for (const c_f of c_fields) {
                if (fn_same(a_m[c_f], b_m[c_f])) continue;
                const c_fpath = `${c_path}.${c_f}`;
                const c_refused = MISSION_FIELDS_REFUSED[c_f];
                if (c_refused !== undefined) {
                    p_reasons.push({ path: c_fpath, rule: c_refused });
                } else if (MISSION_FIELDS_SAFE.has(c_f)) {
                    let c_set = p_changed.get(c_role);
                    if (c_set === undefined) { c_set = new Set<string>(); p_changed.set(c_role, c_set); }
                    c_set.add(c_mid);
                } else {
                    p_reasons.push({ path: c_fpath, rule: 'field-not-in-safe-set' });
                }
            }
        }
    }
}

/** the concrete vehicle class a unit flies, or undefined when unknown. */
function fn_unitVehicleClass(p_unit: LiveAmendUnitState, p_role: Role | undefined): VehicleClass | undefined {
    const c_u = p_unit.vehicle_class;
    if (c_u === 'copter' || c_u === 'plane' || c_u === 'rover' || c_u === 'static') return c_u;
    const c_r = p_role?.vehicle;
    if (c_r === 'copter' || c_r === 'plane' || c_r === 'rover' || c_r === 'static') return c_r;
    return undefined;
}

/** the mission ids a unit may NOT see amended: flying now or paused on the stack. */
function fn_unitInFlight(p_unit: LiveAmendUnitState, p_mid: string): boolean {
    if (p_unit.active_mission === p_mid) return true;
    return (p_unit.pause_stack ?? []).includes(p_mid);
}

/* ------------------------------------------------------------------ *
 *  fn_liveAmend                                                     *
 * ------------------------------------------------------------------ */

/**
 * Classify the bound -> edited operation diff against the
 * LIVE-OPERATIONS.md safe subset and build the amended package of
 * every bound unit.
 *
 * `safe` is true only when no refusal applies to any bound unit. An
 * edit that does not move the run hash (fn_runOpHash) returns
 * safe with empty packages — there is nothing to send. Refusals are
 * global (the whole amend is refused, path + rule) except
 * 'mission-in-flight', which binds the one unit flying or pausing on
 * the changed mission.
 */
export function fn_liveAmend(p_in: LiveAmendInput): LiveAmendResult {
    const c_reasons: LiveAmendRefusal[] = [];
    const c_packages: LiveAmendUnitPackage[] = [];

    const c_bound = fn_resolveDoc(p_in.bound_op, p_in.inputs, c_reasons);
    const c_edited = fn_resolveDoc(p_in.edited_op, p_in.inputs, c_reasons);
    if (c_bound === undefined || c_edited === undefined) {
        return { safe: false, op_hash: '', reasons: c_reasons, packages: [] };
    }

    let c_boundHash: string;
    let c_newHash: string;
    try {
        c_boundHash = fn_runOpHash(c_bound);
        c_newHash = fn_runOpHash(c_edited);
    } catch (e) {
        c_reasons.push({
            path: 'op', rule: 'unresolved',
            message: e instanceof Error ? e.message : String(e),
        });
        return { safe: false, op_hash: '', reasons: c_reasons, packages: [] };
    }

    // an edit with no hash change gives no amend packages — the doc the
    // vehicles fly is byte-identical (only display-only fields moved)
    if (c_newHash === c_boundHash) {
        return { safe: true, op_hash: c_newHash, reasons: [], packages: [] };
    }

    // ---- classify the diff ------------------------------------------
    const c_changed = new Map<string, Set<string>>();
    const a_top = c_bound as unknown as Record<string, unknown>;
    const b_top = c_edited as unknown as Record<string, unknown>;
    const c_keys = Array.from(new Set([...Object.keys(a_top), ...Object.keys(b_top)])).sort();
    for (const c_key of c_keys) {
        if (c_key === 'missions') continue;   // per-mission granularity below
        if (!fn_same(a_top[c_key], b_top[c_key])) {
            fn_classifyOpField(c_key, c_reasons);
        }
    }
    fn_diffMissions(c_bound, c_edited, c_reasons, c_changed);

    // a mission whose safe fields changed is refused FOR the unit that
    // flies it now or holds it on the pause stack
    for (const c_unit of p_in.units) {
        const c_mids = c_changed.get(c_unit.role);
        if (c_mids === undefined) continue;
        for (const c_mid of c_mids) {
            if (fn_unitInFlight(c_unit, c_mid)) {
                c_reasons.push({
                    path: `missions.${c_unit.role}.${c_mid}`,
                    rule: 'mission-in-flight',
                    message: `unit '${c_unit.party}' flies or pauses on '${c_mid}'`,
                    unit: c_unit.party,
                });
            }
        }
    }

    // ---- build the amended package of every bound unit --------------
    // group by (role, vehicle class): the package is per role+class,
    // the base hash is per unit
    const c_groups = new Map<string, { role: string; vehicle: VehicleClass; units: LiveAmendUnitState[] }>();
    for (const c_unit of p_in.units) {
        const c_role = (c_edited.roles as Record<string, Role> | undefined)?.[c_unit.role];
        const c_cls = fn_unitVehicleClass(c_unit, c_role);
        if (c_cls === undefined) {
            c_reasons.push({
                path: `units.${c_unit.party}`, rule: 'vehicle-class-unknown',
                message: `unit '${c_unit.party}' (role '${c_unit.role}') has no known vehicle class`,
                unit: c_unit.party,
            });
            continue;
        }
        const c_key = `${c_unit.role}${c_cls}`;
        let c_g = c_groups.get(c_key);
        if (c_g === undefined) {
            c_g = { role: c_unit.role, vehicle: c_cls, units: [] };
            c_groups.set(c_key, c_g);
        }
        c_g.units.push(c_unit);
    }

    for (const c_g of c_groups.values()) {
        const c_res = compileOperation(c_edited, { role: c_g.role, vehicle: c_g.vehicle },
            { fleet: true, registry: p_in.registry });
        if (!c_res.ok || c_res.package === undefined) {
            const c_msg = c_res.errors.map((e: ValidationError) => `${e.path}: ${e.message}`).join('; ');
            for (const c_unit of c_g.units) {
                c_reasons.push({
                    path: `roles.${c_g.role}`, rule: 'compile-failed',
                    message: c_msg !== '' ? c_msg : 'compile failed',
                    unit: c_unit.party,
                });
            }
            continue;
        }
        const c_wire = fn_packageWire(c_res.package);
        for (const c_unit of c_g.units) {
            if (typeof c_unit.pkg_hash !== 'string' || c_unit.pkg_hash === '') {
                c_reasons.push({
                    path: `units.${c_unit.party}`, rule: 'missing-base-hash',
                    message: `unit '${c_unit.party}' reports no package hash — the amend needs its base`,
                    unit: c_unit.party,
                });
                continue;
            }
            c_packages.push({
                party: c_unit.party,
                role: c_g.role,
                vehicle_class: c_g.vehicle,
                pkg: c_wire.pkg,
                hash: c_wire.hash,
                base_hash: c_unit.pkg_hash,
            });
        }
    }

    return { safe: c_reasons.length === 0, op_hash: c_newHash, reasons: c_reasons, packages: c_packages };
}
