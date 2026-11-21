/**
 * MP-0335 (MR-B3) — bind-time input bindings for the deploy wizard
 * (pure — the same discipline as binding.ts: plain data in, no DOM,
 * no session, no sockets).
 *
 * An op's `inputs` declarations name unit-specific values the mission
 * needs (MP-0333). At Bind each input is mapped to a resource key the
 * bound unit advertises (the PF-02 `resources` surface, read through
 * fn_inputCandidates): the picker offers the candidates of the unit
 * bound to the input's role, an authored `default` pre-fills the
 * choice, and the chosen values ride the deploy record (`deploy.inputs`)
 * — per-binding, never written into the op doc.
 *
 * fn_checkInputBindings is the deploy gate: an input with no chosen
 * value and no default is unbound and blocks deploy; a choice outside
 * the unit's candidates blocks it too. fn_deployResolveInputs folds the
 * chosen values into the op before compile (fn_resolveInputs) so the
 * package carries literal resource keys.
 */
import type { Operation, OpInput } from '../types';
import type { CapBridgeEntry, CapCapsMap, CapParam, CapReportEntry } from '../capTypes';
import {
    fn_inputCandidates, fn_inputDoSlot, fn_inputRefName, fn_isInputRef,
} from '../inputs/inputs';
import { fn_resolveInputs, type InputResolveResult } from '../inputs/resolve';
import type { BindingDiag, DeployVehicle, RoleBinding } from './deployTypes';

/** one declared input as the bind step shows it. */
export interface InputBindState {
    name: string;
    decl: OpInput;
    /** the role's first bound unit (its advert fills the picker). */
    party?: string;
    /** the unit's offered candidate keys for decl.kind (sorted). */
    candidates?: string[];
    /** the effective value — the binder's pick, else decl.default. */
    value?: string;
    /** a value was chosen or defaulted. */
    bound: boolean;
    /** bound but outside the candidates list. */
    invalid: boolean;
}

/** the op's declared inputs, in declaration order. */
export function fn_deployInputs(p_op: Operation): { name: string; decl: OpInput }[] {
    return Object.entries(p_op.inputs ?? {})
        .filter((e): e is [string, OpInput] =>
            e[1] !== null && typeof e[1] === 'object')
        .map(([name, decl]) => ({ name, decl }));
}

/** sanitize a persisted `deploy.inputs` record — strings only. */
export function fn_sanitizeInputValues(p_raw: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (p_raw === null || typeof p_raw !== 'object' || Array.isArray(p_raw)) return out;
    for (const [k, v] of Object.entries(p_raw as Record<string, unknown>)) {
        if (typeof v === 'string' && v !== '') out[k] = v;
    }
    return out;
}

function fn_boundVehicle(
    p_binding: RoleBinding, p_role: string,
    p_byParty: Record<string, DeployVehicle>,
): DeployVehicle | undefined {
    const first = (p_binding[p_role] ?? [])[0];
    return first === undefined ? undefined : p_byParty[first];
}

/**
 * Per-input bind state for the picker: the bound unit's candidates,
 * the effective value (choice or default) and whether it is usable.
 */
export function fn_inputBindState(
    p_op: Operation,
    p_binding: RoleBinding,
    p_values: Record<string, string> | undefined,
    p_vehicles: DeployVehicle[],
): InputBindState[] {
    const byParty: Record<string, DeployVehicle> = {};
    for (const v of p_vehicles) byParty[v.party] = v;
    return fn_deployInputs(p_op).map(({ name, decl }) => {
        const v = fn_boundVehicle(p_binding, decl.role, byParty);
        const candidates = v === undefined
            ? undefined
            : fn_inputCandidates(v.caps as CapCapsMap | undefined, decl.kind);
        const value = p_values?.[name] ?? decl.default;
        return {
            name, decl,
            party: v?.party,
            candidates,
            value,
            bound: value !== undefined && value !== '',
            invalid: value !== undefined && value !== ''
                && candidates !== undefined && !candidates.includes(value),
        };
    });
}

/**
 * MP-0419 (D-0031) — one action row whose `do` is an output-role ref:
 * the slot path (for diags) and the row's `with` object (for the advert
 * param check). Only fn_inputDoSlot positions collect — a '$input.'
 * string anywhere else is the validator's misplaced-ref job.
 */
interface DoRefRow {
    path: string;
    name: string;
    withObj: unknown;
}

function fn_collectDoRefs(p_v: unknown, p_path: string, p_out: DoRefRow[]): void {
    if (p_v === null || typeof p_v !== 'object') return;
    if (Array.isArray(p_v)) {
        for (let i = 0; i < p_v.length; ++i) fn_collectDoRefs(p_v[i], `${p_path}[${i}]`, p_out);
        return;
    }
    const o = p_v as Record<string, unknown>;
    for (const [k, val] of Object.entries(o)) {
        if (k === 'do' && fn_isInputRef(val)
            && fn_inputDoSlot(p_path === '' ? 'do' : `${p_path}.do`)) {
            p_out.push({
                path: p_path === '' ? 'do' : `${p_path}.do`,
                name: fn_inputRefName(val),
                withObj: o.with,
            });
            continue;
        }
        fn_collectDoRefs(val, p_path === '' ? k : `${p_path}.${k}`, p_out);
    }
}

/**
 * The deploy gate — errors for inputs the op needs but the binding
 * leaves unset (no pick, no default) or set outside the bound unit's
 * candidates. The wizard ANDs this into the bind step's Next.
 *
 * MP-0419 (D-0031): a bound output role also gates each referencing
 * row's `with:` against the chosen action's advert — a param the
 * '<ns>.<key>' action does not advertise, or a required param the row
 * omits, fails deploy with E_INPUT_PARAM. An advert that names no
 * action entry for the resource key skips the check (nothing to check
 * against — the same discipline as absent candidates).
 */
export function fn_checkInputBindings(
    p_op: Operation,
    p_binding: RoleBinding,
    p_values: Record<string, string> | undefined,
    p_vehicles: DeployVehicle[] = [],
): BindingDiag[] {
    const errors: BindingDiag[] = [];
    const states = fn_inputBindState(p_op, p_binding, p_values, p_vehicles);
    for (const s of states) {
        if (!s.bound) {
            errors.push({
                path: `inputs.${s.name}`,
                message: `input '${s.name}' (role '${s.decl.role}') is unbound — pick a ${s.decl.kind} resource on the bound unit`,
            });
        } else if (s.invalid) {
            errors.push({
                path: `inputs.${s.name}`,
                message: `input '${s.name}' is '${s.value}' — unit ${s.party} offers ${s.decl.kind}: ${(s.candidates ?? []).join(', ')}`,
            });
        }
    }

    const byParty: Record<string, DeployVehicle> = {};
    for (const v of p_vehicles) byParty[v.party] = v;
    const doRows: DoRefRow[] = [];
    fn_collectDoRefs(p_op, '', doRows);
    const rowsByInput = new Map<string, DoRefRow[]>();
    for (const r of doRows) {
        rowsByInput.set(r.name, [...(rowsByInput.get(r.name) ?? []), r]);
    }
    for (const s of states) {
        const rows = rowsByInput.get(s.name);
        if (rows === undefined || s.value === undefined || s.value === '') continue;
        const v = fn_boundVehicle(p_binding, s.decl.role, byParty);
        const dot = s.value.indexOf('.');
        if (dot <= 0) continue;
        const ns = s.value.substring(0, dot);
        const actionName = s.value.substring(dot + 1);
        const entry = (v?.caps as CapCapsMap | undefined)?.[ns];
        if (entry === undefined || entry === null || (entry as CapBridgeEntry).src === 'bridge') continue;
        const actDef = (entry as CapReportEntry).advert?.actions?.[actionName];
        if (actDef === undefined || actDef === null) continue;
        const params = actDef.params ?? {};
        for (const row of rows) {
            const withPath = row.path.substring(0, row.path.length - 3) + 'with';
            const withObj = (row.withObj !== null && typeof row.withObj === 'object' && !Array.isArray(row.withObj))
                ? row.withObj as Record<string, unknown> : {};
            for (const key of Object.keys(withObj)) {
                if (!(key in params)) {
                    errors.push({
                        path: withPath,
                        message: `with param '${key}' is not advertised by action '${s.value}' on unit ${v?.party ?? s.party} (E_INPUT_PARAM)`,
                    });
                }
            }
            for (const [pname, pspec] of Object.entries(params)) {
                const required = (pspec as CapParam).optional !== true
                    && (pspec as CapParam).default === undefined;
                if (required && !(pname in withObj)) {
                    errors.push({
                        path: withPath,
                        message: `action '${s.value}' on unit ${v?.party ?? s.party} requires param '${pname}' — the row's 'with' omits it (E_INPUT_PARAM)`,
                    });
                }
            }
        }
    }
    return errors;
}

/**
 * Resolve the op for compile: substitute each '$input.<name>' ref with
 * the bound value (or its default) and strip the declarations — the
 * package then reads exactly like a hard-coded op. Candidates are
 * checked against the unit bound to each input's role.
 */
export function fn_deployResolveInputs(
    p_op: Operation,
    p_binding: RoleBinding,
    p_values: Record<string, string> | undefined,
    p_vehicles: DeployVehicle[],
): InputResolveResult {
    const byParty: Record<string, DeployVehicle> = {};
    for (const v of p_vehicles) byParty[v.party] = v;
    return fn_resolveInputs(p_op, p_values, {
        candidates: (name, decl) => {
            const v = fn_boundVehicle(p_binding, decl.role, byParty);
            return v === undefined
                ? undefined
                : fn_inputCandidates(v.caps as CapCapsMap | undefined, decl.kind);
        },
    });
}
