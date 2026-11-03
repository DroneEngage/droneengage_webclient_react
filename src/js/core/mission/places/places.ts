/**
 * MP-0297 (AIM-A2a) — named places: geometry value types.
 *
 * An operation declares the places it needs in `op.places` (type + hint
 * only); geometry arrives at bind time from a de.site/1 site file or the
 * places panel. The declaration shape lives in types.ts (`Place`,
 * `PlaceRef`, `PlaceKind`, `PlaceHint`); this module holds the *bound*
 * geometry view — what the resolve pass (AIM-A2c) and the site codec
 * (AIM-A2b) consume — plus the '@name' reference predicate.
 *
 * DOM-free, Node-runnable.
 */

import type { Place, PlaceKind, PlaceRef, Pos } from '../types';
import { fn_canonicalJson } from '../canonicalJson';
import { fn_sha256Hex } from '../sha256';

/** '@name' reference pattern ($defs.placeRef) — whole value only. */
export const PLACE_REF_RE = /^@[a-z][a-z0-9_]*$/;

/** `v` is a '@name' place reference. */
export function fn_isPlaceRef(p_v: unknown): p_v is PlaceRef {
    return typeof p_v === 'string' && PLACE_REF_RE.test(p_v);
}

/** a place has no behaviour of its own: a keep-out area is a fence with
 *  keep 'outside'. Old files stay valid; load and import drop the hint. */
export const RETIRED_PLACE_HINT = 'keep_out';

/** p_doc without retired hints (the same object when it has none). */
export function fn_dropRetiredPlaceHints<T>(p_doc: T): T {
    const c_places = (p_doc as { places?: Record<string, { hint?: string }> }).places;
    if (c_places === null || typeof c_places !== 'object') return p_doc;
    const c_names = Object.keys(c_places).filter((n) => c_places[n]?.hint === RETIRED_PLACE_HINT);
    if (c_names.length === 0) return p_doc;
    const c_next = { ...c_places };
    for (const n of c_names) {
        c_next[n] = { ...c_next[n] };
        delete c_next[n].hint;
    }
    return { ...p_doc, places: c_next };
}

/** '@name' -> declaration name ('@home_pad' -> 'home_pad'). */
export function fn_placeRefName(p_v: PlaceRef): string {
    return p_v.slice(1);
}

/**
 * The bound geometry of a place, discriminated by kind — strict types,
 * no coercions (a circle is never a point). The resolve pass copies the
 * matching fields into the operation's inline geometry slots.
 */
export type PlaceGeometry =
    | { type: 'point';    pos: Pos }
    | { type: 'polygon';  points: [number, number][] }
    | { type: 'polyline'; points: [number, number][] }
    | { type: 'route';    points: [number, number][] }
    | { type: 'circle';   center: [number, number]; radius_m: number };

/**
 * Extract the bound geometry from a place declaration. Returns null
 * when the declaration carries no geometry yet or is incomplete for
 * its kind (unbound or provisional-only places) — the resolve pass
 * turns that into its own diagnostic.
 */
export function fn_placeGeometry(p_place: Place): PlaceGeometry | null {
    switch (p_place.type) {
        case 'point':
            return Array.isArray(p_place.pos)
                ? { type: 'point', pos: p_place.pos }
                : null;
        case 'circle':
            return (Array.isArray(p_place.center)
                    && typeof p_place.radius_m === 'number' && p_place.radius_m > 0)
                ? { type: 'circle', center: p_place.center, radius_m: p_place.radius_m }
                : null;
        case 'polygon':
        case 'polyline':
        case 'route':
            return Array.isArray(p_place.points) && p_place.points.length >= 2
                ? { type: p_place.type, points: p_place.points }
                : null;
    }
}

/**
 * The bound_hash convention: "sha256:" + canonical JSON of the bound
 * geometry (fn_placeGeometry's output — the resolve pass recomputes
 * this exact string for the moved-place warning).
 */
export function fn_placeBoundHash(p_place: Place): string | null {
    const g = fn_placeGeometry(p_place);
    return g === null ? null : `sha256:${fn_sha256Hex(fn_canonicalJson(g))}`;
}

/** Which step/fence geometry kinds a place kind may feed. */
export const PLACE_KIND_FEEDS: Record<PlaceKind, readonly string[]> = {
    point:    ['pos', 'center'],
    polygon:  ['area', 'fence:polygon'],
    polyline: ['path', 'fence:line'],
    route:    ['path', 'fence:line'],
    circle:   ['fence:circle'],
};
