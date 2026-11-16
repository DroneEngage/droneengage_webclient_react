/**
 * MP-0437 (D10) — ONE run-time operation identity.
 *
 * The package's op_hash is the hash of the doc as it actually runs:
 * bound input values substituted, '@name' places resolved, authoring
 * machinery stripped (js_opDeploy.fn_compileAll resolves inputs,
 * compileOperation resolves places, then hashes). Every other caller
 * that used to hash the authored doc directly — the deploy watcher,
 * the archive, the world model, the allocator, the run/replay graph
 * and the wizard restore — compared a DIFFERENT identity for any op
 * that declares places or inputs: false mismatch banners, no plan
 * overlay, skipped archives, failed restores.
 *
 * fn_runOpHash(op, inputs) reproduces the package hash in the same
 * order: fn_resolveInputs -> fn_resolvePlaces -> fn_opHash. It throws
 * when the doc cannot resolve (unbound input, unbound place) — such an
 * op has no run identity, and the callers' try/catch turns that into
 * "not this run's op", which is the safe answer.
 *
 * Pure function, no DOM/session imports.
 */

import { fn_opHash } from './packageHash';
import { fn_resolveInputs } from './inputs/resolve';
import { fn_resolvePlaces } from './places/resolve';
import type { Operation } from './types';

/**
 * The run identity of an operation: hash of the doc the vehicles
 * actually fly. p_inputs carries the deploy binding's chosen values
 * (`deploy.inputs`, Record<string,string>); absent, each declared
 * input falls back to its authored `default`.
 */
export function fn_runOpHash(
    p_op: Operation,
    p_inputs?: Record<string, unknown>,
): string {
    const c_in = fn_resolveInputs(p_op, p_inputs);
    if (!c_in.ok || c_in.op === undefined) {
        throw new Error(c_in.errors.map((e) => e.message).join('; ') || 'inputs unresolved');
    }
    const c_pl = fn_resolvePlaces(c_in.op);
    if (!c_pl.ok || c_pl.op === undefined) {
        throw new Error(c_pl.errors.map((e) => e.message).join('; ') || 'places unresolved');
    }
    return fn_opHash(c_pl.op);
}
