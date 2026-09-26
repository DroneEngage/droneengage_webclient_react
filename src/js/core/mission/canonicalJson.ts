/**
 * TASK-02 — canonical JSON serializer (the cross-language contract).
 *
 * fn_canonicalJson(v) produces the ONE byte-exact serialization of a JSON
 * value: every implementation (TS here, C++ on the vehicle per the appendix
 * in OPERATION_V2.md) must emit the identical string so a package hash
 * survives a rebuild. Rules:
 *
 *   objects  — keys sorted by UTF-16 code unit order (JS default sort),
 *              "key":value joined by ',' inside {…}
 *   arrays   — elements joined by ',' inside […]
 *   strings  — JSON.stringify escaping exactly (non-ASCII stays raw)
 *   numbers  — Number.prototype.toString; -0 emits "0"; NaN/±Infinity throw
 *   literals — null / true / false; no whitespace anywhere
 *
 * Encoding for hashing is UTF-8 (fn_utf8Bytes in sha256.ts). Pure function,
 * no DOM/session imports.
 */

function fn_canon(v: unknown): string {
    if (v === null) return 'null';
    switch (typeof v) {
        case 'boolean':
            return v ? 'true' : 'false';
        case 'number':
            if (!isFinite(v)) {
                throw new Error(`canonicalJson: non-finite number ${v}`);
            }
            // -0 serializes as "0" (JS does this already; stated because
            // C++ to_chars(-0.0) gives "-0").
            return Object.is(v, -0) ? '0' : (v as number).toString();
        case 'string':
            return JSON.stringify(v);
        case 'object': {
            if (Array.isArray(v)) {
                let out = '[';
                for (let i = 0; i < v.length; ++i) {
                    if (i > 0) out += ',';
                    out += fn_canon(v[i]);
                }
                return out + ']';
            }
            const keys = Object.keys(v as Record<string, unknown>).sort();
            let out = '{';
            for (let i = 0; i < keys.length; ++i) {
                if (i > 0) out += ',';
                out += JSON.stringify(keys[i]) + ':' + fn_canon((v as Record<string, unknown>)[keys[i]]);
            }
            return out + '}';
        }
        default:
            // undefined, function, symbol, bigint — not JSON values. The
            // canonical form is a contract: refuse rather than drop.
            throw new Error(`canonicalJson: value of type '${typeof v}' is not representable`);
    }
}

/** Serialize a JSON value to its canonical string (deterministic, no whitespace). */
export function fn_canonicalJson(p_value: unknown): string {
    return fn_canon(p_value);
}
