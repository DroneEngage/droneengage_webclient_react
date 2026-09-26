/* ********************************************************************************
*   plan_hash: lightweight consistency check for DE plan uploads.
*
*   The webclient stamps each exported/uploaded plan with an 8-hex-char
*   FNV-1a 32-bit hash of JSON.stringify(plan_without_plan_hash). Drone
*   modules (de_mavlink / de_comm) never recompute it - they only echo the
*   hash they applied so the GCS can detect a mismatch.
*********************************************************************************** */

/**
 * FNV-1a 32-bit over the UTF-16 code units of
 * JSON.stringify(p_obj without its top-level "plan_hash").
 * @param {object} p_obj plan object
 * @returns {string} 8 lowercase hex chars
 */
export function fn_planHash(p_obj) {
    const rest = Object.assign({}, p_obj);
    delete rest.plan_hash;

    const text = JSON.stringify(rest);

    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; ++i) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }

    return h.toString(16).padStart(8, '0');
}
