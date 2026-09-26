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

export function fn_packageHash(p_pkg: Package): string {
    // shallow copy minus hash — same pattern as fn_planHash
    const rest = Object.assign({}, p_pkg);
    delete rest.hash;
    return 'sha256:' + fn_sha256Hex(fn_canonicalJson(rest));
}
