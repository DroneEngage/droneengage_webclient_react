/**
 * TASK-P4B-07 — GEO-LAYERS: the "not enough altitude layers" check.
 *
 * A pure verifier rule over the parsed operation doc — the Phase-5
 * verifier framework (TASK-P5-01) registers it under the id `GEO-LAYERS`
 * (TASK-P5-04 only wires the registration; the check itself lives here
 * so P4B-07 and P5-04 share one implementation).
 *
 * Worst case (spec): a run needs
 *     reserved layers                — each role's claimed `layer`
 *   + the largest allocate.max_n     — one allocation's sector count
 *   + flying roles whose static (authored) missions carry an altitude
 *     inside the layer band          — they fly with `al` = -1 and no
 *                                      allocation ever clears them
 * simultaneous slots. `alt_layers.count` below that sum means the
 * deconfliction-by-construction guarantee cannot hold in the worst
 * case -> one warning.
 *
 * "In the layer band" is the vertical-separation reading: a static
 * mission overlaps when one of its relative-frame altitudes sits
 * within `params.min_vsep_m` (default 5) of a layer altitude. 'abs'
 * and 'terrain' framed positions cannot be compared to relative
 * layers and are skipped; altitude-less items contribute nothing
 * (position unknown at plan time is not checked, same spirit as
 * GEO-007). A role holding a reserved layer is counted there, never
 * again in the static-mission term — one vehicle occupies one layer.
 *
 * Structural errors (malformed alt_layers, a layer claim outside
 * count, a bad sep_policy) belong to validate.ts — this check returns
 * [] whenever the inputs it needs are absent or malformed.
 */

import type { Operation } from '../types';

/** One verifier finding. P5-01 owns the final shape; the fields here
 *  are the contract every registered rule reports. */
export interface VerifyFinding {
    /** rule id — 'GEO-LAYERS'. */
    rule: string;
    severity: 'error' | 'warning' | 'info';
    /** doc path the finding attaches to ('alt_layers'). */
    path: string;
    message: string;
}

/** P4B-07 — the rule id P5-04 registers. */
export const GEO_LAYERS_RULE_ID = 'GEO-LAYERS';

/** params.min_vsep_m default (validate.ts MIN_VSEP_M). */
const MIN_VSEP_M_DEFAULT = 5;

function fn_isObj(p_v: unknown): p_v is Record<string, unknown> {
    return typeof p_v === 'object' && p_v !== null && !Array.isArray(p_v);
}

function fn_isNum(p_v: unknown): p_v is number {
    return typeof p_v === 'number' && Number.isFinite(p_v);
}

/** a valid reserved-layer index: an integer inside 0..count-1. */
function fn_roleLayer(p_role: unknown, p_count: number): number {
    const layer = fn_isObj(p_role) ? p_role.layer : undefined;
    return (typeof layer === 'number' && Number.isInteger(layer) &&
            layer >= 0 && layer < p_count) ? layer : -1;
}

/** the role does not fly — 'static' units hold sensor missions only. */
function fn_roleFlies(p_role: unknown): boolean {
    return !(fn_isObj(p_role) && p_role.vehicle === 'static');
}

/** the relative-frame altitudes one authored mission carries.
 *  Only non-template missions reach here (gen => generated at
 *  instantiation — the allocation assigns their layers). */
function fn_missionAlts(p_mission: unknown): number[] {
    const alts: number[] = [];
    if (!fn_isObj(p_mission) || !Array.isArray(p_mission.steps)) return alts;
    for (const step of p_mission.steps) {
        if (!fn_isObj(step)) continue;
        // a nav step: `alt` (takeoff) and pos[2] are both relative
        // unless `frame` moves them to abs/terrain
        if (step.nav !== undefined) {
            const rel = step.frame === undefined || step.frame === 'rel';
            if (rel) {
                if (fn_isNum(step.alt)) alts.push(step.alt);
                if (Array.isArray(step.pos) && fn_isNum(step.pos[2])) alts.push(step.pos[2]);
            }
            continue;
        }
        // a gate's hold position (rel frame — gates carry no `frame`)
        if (step.gate !== undefined &&
            Array.isArray(step.pos) && fn_isNum(step.pos[2])) {
            alts.push(step.pos[2]);
        }
    }
    return alts;
}

/** altitude `a` conflicts with layer i when it breaks the vertical
 *  separation minimum: |a - (base + i*step)| < min_vsep_m. */
function fn_inLayerBand(p_alt: number, p_base: number, p_step: number,
    p_count: number, p_vsep: number): boolean {
    for (let i = 0; i < p_count; ++i) {
        if (Math.abs(p_alt - (p_base + i * p_step)) < p_vsep) return true;
    }
    return false;
}

/**
 * Run GEO-LAYERS over a parsed operation doc. Returns zero or one
 * warning finding.
 */
export function fn_verifyGeoLayers(p_op: Operation | unknown): VerifyFinding[] {
    if (!fn_isObj(p_op)) return [];
    const layers = p_op.alt_layers;
    if (!fn_isObj(layers)) return [];
    const count = layers.count;
    if (!Number.isInteger(count) || (count as number) < 1) return [];
    // the band terms need a real base/step — without them the check
    // cannot place a static altitude against a layer and stops at []
    const base = fn_isNum(layers.base) ? layers.base : null;
    const step = fn_isNum(layers.step) ? layers.step : null;
    const params = fn_isObj(p_op.params) ? p_op.params : {};
    const vsep = fn_isNum(params.min_vsep_m) && params.min_vsep_m > 0
        ? params.min_vsep_m : MIN_VSEP_M_DEFAULT;

    const roles = fn_isObj(p_op.roles) ? p_op.roles : {};
    const missions = fn_isObj(p_op.missions) ? p_op.missions : {};

    // reserved: one slot per distinct claimed layer
    const reserved = new Set<number>();
    for (const role of Object.values(roles)) {
        const layer = fn_roleLayer(role, count as number);
        if (layer >= 0) reserved.add(layer);
    }

    // the largest allocate.max_n over every role's templates
    let max_alloc = 0;
    for (const library of Object.values(missions)) {
        if (!fn_isObj(library)) continue;
        for (const mission of Object.values(library)) {
            if (!fn_isObj(mission) || !fn_isObj(mission.allocate)) continue;
            const max_n = mission.allocate.max_n;
            if (Number.isInteger(max_n) && (max_n as number) > max_alloc) {
                max_alloc = max_n as number;
            }
        }
    }

    // flying roles with an authored mission in the layer band —
    // a role that reserved a layer is counted there already
    let static_band = 0;
    if (base !== null && step !== null && step > 0) {
        for (const [role_name, role] of Object.entries(roles)) {
            if (!fn_roleFlies(role)) continue;
            if (fn_roleLayer(role, count as number) >= 0) continue;
            const library = missions[role_name];
            if (!fn_isObj(library)) continue;
            for (const mission of Object.values(library)) {
                if (!fn_isObj(mission) || mission.gen !== undefined) continue;
                if (fn_missionAlts(mission).some((a) =>
                    fn_inLayerBand(a, base, step, count as number, vsep))) {
                    ++static_band;
                    break;
                }
            }
        }
    }

    const wanted = reserved.size + max_alloc + static_band;
    if ((count as number) >= wanted) return [];
    return [{
        rule: GEO_LAYERS_RULE_ID,
        severity: 'warning',
        path: 'alt_layers',
        message: `not enough altitude layers for the worst case — ` +
            `alt_layers.count ${count} < ${wanted} ` +
            `(${reserved.size} reserved + max_n ${max_alloc} + ` +
            `${static_band} roles with static missions in the layer band)`,
    }];
}
