/**
 * MP-0299 (AIM-A2c) — the resolve pass: bind named-place geometry into
 * the operation before pattern expansion and compile.
 *
 * fn_resolvePlaces takes the AUTHORED doc (op.places declarations +
 * '@name' references) and returns the RESOLVED doc — the plain
 * Operation an author would have written with inline geometry: every
 * '@name' substituted, the places/assumptions machinery stripped. The
 * resolved doc is what op_hash hashes and the compiler sees, so an
 * op compiled through places+site is byte-identical to its inline
 * equivalent (acceptance: same package hash).
 *
 * Substitution slots mirror the validator's (MP-0298) place checks:
 *   step.pos              — point     → decl.pos (alt kept; nav needs it)
 *   step.center (pattern) — point     → decl.pos [lat,lng]
 *   step.area   (pattern) — polygon   → decl.points
 *   step.path   (pattern) — polyline|route → decl.points
 *   fences[].place        — circle|polygon|polyline|route → shape+geometry
 *   mission.gen.params    — shape 'pos' → decl.pos [lat,lng];
 *                           shape 'poly' → decl.points
 *   op.area               — polygon   → decl.points (DE-0001)
 *   allocate.region/clip  — polygon   → decl.points (DE-0001 — the
 *                           validator also accepts inline polygons
 *                           there, so the resolved op is one an
 *                           author could have written inline)
 *
 * Refusing to resolve is an error: unknown name (E_PLACE_UNKNOWN),
 * wrong kind for the slot (E_PLACE_TYPE), unbound declaration —
 * placeholder:true or no geometry (E_PLACE_UNBOUND). A declaration
 * whose bound_hash no longer matches its geometry warns (moved place).
 * DOM-free, Node-runnable.
 */

import { fn_makeDiag } from '../errors';
import { GEN_PARAMS } from '../geo/generators';
import type { ValidationError } from '../validate';
import type { Operation, Place } from '../types';
import type { LatLng } from '../geo/geoCore';
import {
    fn_placeGeometry, fn_placeBoundHash, fn_isPlaceRef, fn_placeRefName,
    type PlaceGeometry,
} from './places';

/* ------------------------------------------------------------------ *
 *  Types                                                              *
 * ------------------------------------------------------------------ */

export interface ResolveResult {
    ok: boolean;
    /** the resolved operation — places/assumptions stripped. */
    op?: Operation;
    errors: ValidationError[];
    warnings: ValidationError[];
}

/** slot kind → which place types fill it. */
type SlotKind = 'pos' | 'pos2' | 'poly' | 'line';

const SLOT_ACCEPTS: Record<SlotKind, readonly string[]> = {
    pos: ['point'],
    pos2: ['point'],
    poly: ['polygon'],
    line: ['polyline', 'route'],
};

/** what a fence's '@name' expands to, per place kind. */
function fn_fenceFromPlace(p_geom: PlaceGeometry): Record<string, unknown> | null {
    switch (p_geom.type) {
        case 'circle':
            return { shape: 'circle', center: p_geom.center, radius_m: p_geom.radius_m };
        case 'polygon':
            return { shape: 'polygon', points: p_geom.points };
        case 'polyline':
        case 'route':
            return { shape: 'line', points: p_geom.points };
        default:
            return null;
    }
}

/* ------------------------------------------------------------------ *
 *  Resolve                                                            *
 * ------------------------------------------------------------------ */

/**
 * Substitute every '@name' reference in p_op with the bound geometry of
 * its op.places declaration, then drop the authoring machinery
 * (places, assumptions). No places → the op returns untouched.
 */
export function fn_resolvePlaces(p_op: Operation): ResolveResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err = fn_makeDiag(errors);
    const warn = fn_makeDiag(warnings);

    const decls = (p_op.places ?? {}) as Record<string, Place>;
    if (Object.keys(decls).length === 0) {
        // nothing to bind — refs would already have failed validation;
        // hand the doc through unchanged
        return { ok: errors.length === 0, op: p_op, errors, warnings };
    }

    // geometry per declaration + the moved-place check (bound_hash vs
    // the current bound geometry's canonical hash)
    const geoms = new Map<string, PlaceGeometry>();
    for (const [name, decl] of Object.entries(decls)) {
        const g = decl === null || typeof decl !== 'object' ? null : fn_placeGeometry(decl);
        if (g !== null && decl.bound_hash !== undefined) {
            const cur = fn_placeBoundHash(decl);
            if (cur !== decl.bound_hash) {
                warn(`places.${name}`,
                    `place '${name}' geometry differs from its bound_hash — the site moved it (moved-place)`);
            }
        }
        if (g !== null) geoms.set(name, g);
    }

    const resolve = (v: unknown, path: string, slot: SlotKind, label: string): unknown => {
        if (typeof v !== 'string' || !v.startsWith('@')) return v;
        if (!fn_isPlaceRef(v)) {
            err(path, `place ref '${v}' is malformed (E_PLACE_REF)`);
            return v;
        }
        const name = fn_placeRefName(v);
        const decl = decls[name];
        if (decl === undefined) {
            err(path, `place ref '${v}' has no declaration in op.places (E_PLACE_UNKNOWN)`);
            return v;
        }
        const g = geoms.get(name);
        if (g === undefined || decl.placeholder === true) {
            err(path, `place '${v}' is unbound — no confirmed geometry (E_PLACE_UNBOUND)`);
            return v;
        }
        if (!SLOT_ACCEPTS[slot].includes(g.type)) {
            err(path, `place '${v}' is a ${g.type} — ${label} accepts ${SLOT_ACCEPTS[slot].join('|')} (E_PLACE_TYPE)`);
            return v;
        }
        switch (slot) {
            case 'pos':
                return (g as { pos: number[] }).pos;
            case 'pos2': {
                const pos = (g as { pos: number[] }).pos;
                return [pos[0], pos[1]] as LatLng;
            }
            default:
                return (g as { points: LatLng[] }).points;
        }
    };

    const out = JSON.parse(JSON.stringify(p_op)) as Operation;
    delete out.places;
    delete out.assumptions;

    // DE-0001 — op.area: a '@name' polygon place may serve the
    // operation boundary; it resolves to the plain polygon so the
    // package matches the inline-authored equivalent byte for byte
    const outRec = out as unknown as Record<string, unknown>;
    if (typeof outRec.area === 'string' && outRec.area.startsWith('@')) {
        outRec.area = resolve(outRec.area, 'area', 'poly', 'op area');
    }

    for (const [role, missions] of Object.entries(out.missions ?? {})) {
        for (const [mid, mission] of Object.entries(missions ?? {})) {
            const mpath = `missions.${role}.${mid}`;
            const steps = (mission.steps ?? []) as unknown[];
            for (let i = 0; i < steps.length; ++i) {
                const step = steps[i] as Record<string, unknown>;
                const spath = `${mpath}.steps[${i}]`;
                // any step's pos is a position (nav/gate/branch/hold);
                // guard !== undefined — a stale `undefined` key would
                // crash the canonical JSON hash
                if (step.pos !== undefined) {
                    step.pos = resolve(step.pos, `${spath}.pos`, 'pos', 'step pos');
                }
                if (step.pattern !== undefined) {
                    if (step.area !== undefined) {
                        step.area = resolve(step.area, `${spath}.area`, 'poly', 'pattern area');
                    }
                    if (step.path !== undefined) {
                        step.path = resolve(step.path, `${spath}.path`, 'line', 'pattern path');
                    }
                    if (step.center !== undefined) {
                        step.center = resolve(step.center, `${spath}.center`, 'pos2', 'pattern center');
                    }
                }
            }
            // generator params — the GEN_PARAMS contract decides which
            // keys may carry a ref ('pos' → point, 'poly' → polygon)
            const gen = mission.gen as { type?: string; params?: Record<string, unknown> } | undefined;
            const spec = gen?.type !== undefined ? GEN_PARAMS[gen.type] : undefined;
            if (gen?.params !== undefined && spec !== undefined) {
                for (const [k, v] of Object.entries(gen.params)) {
                    if (typeof v !== 'string' || !v.startsWith('@')) continue;
                    const pshape = spec[k]?.shape;
                    if (pshape === 'pos') {
                        gen.params[k] = resolve(v, `${mpath}.gen.params.${k}`, 'pos2',
                            `gen '${gen.type}' param`);
                    } else if (pshape === 'poly') {
                        gen.params[k] = resolve(v, `${mpath}.gen.params.${k}`, 'poly',
                            `gen '${gen.type}' param`);
                    }
                }
            }
            // DE-0001 — allocate.region/clip: a '@name' polygon place
            // resolves to its plain points array (the validator accepts
            // the same inline form, so the resolved op stays authored-
            // shape and the packages byte-identical)
            const alloc = mission.allocate as unknown as Record<string, unknown> | undefined;
            if (alloc !== undefined) {
                if (typeof alloc.region === 'string' && alloc.region.startsWith('@')) {
                    alloc.region = resolve(alloc.region, `${mpath}.allocate.region`, 'poly', 'allocate region');
                }
                if (typeof alloc.clip === 'string' && alloc.clip.startsWith('@')) {
                    alloc.clip = resolve(alloc.clip, `${mpath}.allocate.clip`, 'poly', 'allocate clip');
                }
            }
        }
    }

    for (let i = 0; i < (out.fences ?? []).length; ++i) {
        const fence = out.fences?.[i] as Record<string, unknown> | undefined;
        if (fence === undefined || typeof fence.place !== 'string') continue;
        const ref = fence.place;
        delete fence.place;
        if (!fn_isPlaceRef(ref)) {
            err(`fences[${i}].place`, `place ref '${ref}' is malformed (E_PLACE_REF)`);
            continue;
        }
        const name = fn_placeRefName(ref);
        const decl = decls[name];
        if (decl === undefined) {
            err(`fences[${i}].place`, `place ref '${ref}' has no declaration in op.places (E_PLACE_UNKNOWN)`);
            continue;
        }
        const g = geoms.get(name);
        if (g === undefined || decl.placeholder === true) {
            err(`fences[${i}].place`, `place '${ref}' is unbound — no confirmed geometry (E_PLACE_UNBOUND)`);
            continue;
        }
        const geom = fn_fenceFromPlace(g);
        if (geom === null) {
            err(`fences[${i}].place`,
                `place '${ref}' is a ${g.type} — a fence accepts polygon|circle|polyline|route (E_PLACE_TYPE)`);
            continue;
        }
        // the place supplies geometry; the fence keeps its own
        // id/keep/hard/roles (inline geometry keys were already ignored)
        for (const k of ['points', 'center', 'radius_m', 'max_dist_m']) delete fence[k];
        Object.assign(fence, geom);
    }

    return { ok: errors.length === 0, op: out, errors, warnings };
}
