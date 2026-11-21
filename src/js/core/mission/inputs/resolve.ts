/**
 * MP-0334 (MR-B2) — the inputs resolve pass: substitute bound input
 * values into the operation before compile (mirrors places/resolve.ts).
 *
 * fn_resolveInputs takes the AUTHORED doc (op.inputs declarations +
 * '$input.<name>' references) plus the binder's chosen values and
 * returns the RESOLVED doc — the plain Operation an author would have
 * written with literal resource keys: every '$input.<name>' replaced,
 * the `inputs` member stripped. The resolved doc is what op_hash
 * hashes and the compiler sees, so an op compiled through inputs
 * matches its hard-coded equivalent byte for byte (same package hash).
 *
 * The chosen values live in the deploy binding, never in the op doc —
 * the authored op stays fleet-agnostic. A declared input resolves to
 * `values[name]`, else its `default`; neither present = unbound and the
 * pass refuses (E_INPUT_UNBOUND — deploy cannot compile what it cannot
 * name). A candidates callback may whitelist the bound unit's offered
 * resource keys (fn_inputCandidates); a resolved value outside the
 * list refuses too (E_INPUT_VALUE), and a '$input.' ref naming no
 * declaration fails E_INPUT_UNKNOWN (belt — the validator reports the
 * same problem as INP-001 first).
 *
 * DOM-free, Node-runnable, no mutation of the input.
 */

import { fn_makeDiag } from '../errors';
import type { ValidationError } from '../validate';
import type { Operation, OpInput } from '../types';
import {
    fn_isInputRef, fn_inputRefName, fn_inputSlot, fn_inputDoSlot, fn_scanInputRefs,
} from './inputs';

export interface InputResolveResult {
    ok: boolean;
    /** the resolved operation — `inputs` stripped; present iff ok. */
    op?: Operation;
    errors: ValidationError[];
    warnings: ValidationError[];
}

export interface InputResolveOpts {
    /**
     * Optional candidate whitelist per input — the bound unit's offered
     * resource keys for its kind (fn_inputCandidates). Return undefined
     * for "advert absent — cannot check" (the value is taken on trust).
     */
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    candidates?: (name: string, decl: OpInput) => readonly string[] | undefined;
}

/**
 * Substitute every '$input.<name>' reference in p_op with its bound
 * value (p_values[name], else the declaration's `default`), then drop
 * the `inputs` member. No inputs → the doc returns untouched.
 */
export function fn_resolveInputs(
    p_op: Operation,
    p_values?: Record<string, unknown>,
    p_opts?: InputResolveOpts,
): InputResolveResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err = fn_makeDiag(errors);
    const warn = fn_makeDiag(warnings);

    const decls = p_op.inputs ?? {};
    if (Object.keys(decls).length === 0) {
        // nothing declared — a stray '$input.' ref would already have
        // failed validation; hand the doc through unchanged
        return { ok: true, op: p_op, errors, warnings };
    }

    // the effective value per declared input: binder's pick, else the
    // authored default, else unbound — resolve refuses.
    const chosen = new Map<string, unknown>();
    for (const [name, decl] of Object.entries(decls)) {
        let v = p_values?.[name];
        if (v === undefined) v = decl?.default;
        if (v === undefined) {
            err(`inputs.${name}`,
                `input '${name}' (role '${decl?.role}') is unbound — pick a ${decl?.kind} resource on the bound unit (E_INPUT_UNBOUND)`);
            continue;
        }
        const cands = p_opts?.candidates?.(name, decl);
        if (cands !== undefined && !cands.includes(v as string)) {
            err(`inputs.${name}`,
                `input '${name}' resolved to '${JSON.stringify(v)}' — not among the bound unit's ${decl?.kind} resources (E_INPUT_VALUE)`);
            continue;
        }
        chosen.set(name, v);
    }
    for (const k of Object.keys(p_values ?? {})) {
        if (decls[k] === undefined) {
            warn('inputs', `bound value '${k}' names no declared input — ignored`);
        }
    }
    if (errors.length > 0) {
        return { ok: false, errors, warnings };
    }

    const out = JSON.parse(JSON.stringify(p_op)) as Operation;
    delete out.inputs;

    // substitute legal `with` slots; anything the marker touches
    // elsewhere is a misplaced ref the validator already flagged —
    // refuse rather than leak a literal '$input.' into the package.
    const sites: { path: string; name?: string; malformed: boolean }[] = [];
    fn_scanInputRefs(out, '', sites);
    for (const s of sites) {
        if (s.malformed || (!fn_inputSlot(s.path) && !fn_inputDoSlot(s.path))) {
            err(s.path, `'$input.' reference outside an action 'with' resource param or 'do' slot (E_INPUT_SLOT)`);
        } else if (s.name !== undefined && !chosen.has(s.name)) {
            err(s.path, `input ref '$input.${s.name}' is not declared in op.inputs (E_INPUT_UNKNOWN)`);
        }
    }
    if (errors.length > 0) {
        return { ok: false, errors, warnings };
    }

    const apply = (v: unknown): unknown => {
        if (v === null || typeof v !== 'object') {
            return (fn_isInputRef(v) ? chosen.get(fn_inputRefName(v)) : v);
        }
        if (Array.isArray(v)) {
            for (let i = 0; i < v.length; ++i) v[i] = apply(v[i]);
            return v;
        }
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
            (v as Record<string, unknown>)[k] = apply(val);
        }
        return v;
    };
    apply(out);

    return { ok: true, op: out, errors, warnings };
}
