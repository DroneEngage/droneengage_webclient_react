/**
 * TASK-02 — package hasher.
 *
 * fn_packageHash(pkg) = "sha256:" + fn_sha256Hex(canonical JSON of pkg
 * without its `hash` field). The package travels as that canonical string
 * (the "transport rule" in OPERATION_V2.md): the vehicle hashes the
 * received pkg bytes and never re-serializes, so C++ never reproduces JS
 * number formatting.
 *
 * Pure function, no DOM/session imports. Replaces nothing — v1 keeps its
 * FNV-1a plan_hash (js_plan_hash.js); this is for v2 packages only.
 */

import { fn_canonicalJson } from './canonicalJson';
import { fn_sha256Hex } from './sha256';
import type { Package } from './types';

/** Canonical string of the package without its `hash` field — the bytes that are hashed AND sent. */
function fn_packageCanonical(p_pkg: Package): string {
    // shallow copy minus hash — same pattern as fn_planHash
    const rest = Object.assign({}, p_pkg);
    delete rest.hash;
    return fn_canonicalJson(rest);
}

export function fn_packageHash(p_pkg: Package): string {
    return 'sha256:' + fn_sha256Hex(fn_packageCanonical(p_pkg));
}

/**
 * P4A-02 — "sha256:" + canonical JSON of the whole operation document
 * (minus a `hash` field, same shallow-copy rule as the package hash —
 * a de.operation/2 doc has none, but a stale one must not hash in).
 * Every package compiled from the op carries it so every bound vehicle
 * proves it flies the same op version.
 */
export function fn_opHash(p_op: unknown): string {
    const rest = Object.assign({}, p_op) as Record<string, unknown>;
    delete rest.hash;
    return 'sha256:' + fn_sha256Hex(fn_canonicalJson(rest));
}

/**
 * The upload payload per the transport rule: `pkg` is the canonical string
 * (opaque to every relay) and `hash` is computed over exactly those bytes.
 * Uploaders must use this — never JSON.stringify the package themselves,
 * or the vehicle's byte hash will not match.
 */
export function fn_packageWire(p_pkg: Package): { pkg: string; hash: string } {
    const pkg = fn_packageCanonical(p_pkg);
    return { pkg, hash: 'sha256:' + fn_sha256Hex(pkg) };
}
