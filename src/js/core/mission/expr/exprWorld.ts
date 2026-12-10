/**
 * MP-0520 — DE-EXPR/1 world-model built-ins (spec: ../EXPR.md §7).
 *
 * The world builtins are deterministic queries over data already inside
 * the evaluation context. They never read outside ctx and never mutate
 * it. The vehicle-side instantiation context carries the unit's world
 * view at `self.world`.
 *
 * C++ twin: droneengage_communication
 *   src/de_mission_supervisor/expr/de_expr.cpp
 */

import type { ExprBuiltinDef, ExprCtx, ExprEvalResult, ExprValue } from './expr';
import { GEO_FUNCTIONS, type LatLng } from '../geo/geoCore';

const fn_err = (code: 'type', pos: number): ExprEvalResult =>
    ({ ok: false, error: code, path: 'src:' + pos });
const fn_ok = (v: ExprValue): ExprEvalResult => ({ ok: true, value: v });

/** [lat,lng] | [lat,lng,alt] of finite numbers (the geo contract). */
const fn_argPos = (v: ExprValue): LatLng | null => {
    if (!Array.isArray(v)) return null;
    if (v.length !== 2 && v.length !== 3) return null;
    for (const e of v) if (typeof e !== 'number' || !isFinite(e)) return null;
    return [v[0] as number, v[1] as number];
};

/** an array of geo positions — empty qualifies, as in exprGeo. */
const fn_argPoly = (v: ExprValue): LatLng[] | null => {
    if (!Array.isArray(v)) return null;
    const out: LatLng[] = [];
    for (const e of v) {
        const p = fn_argPos(e);
        if (p === null) return null;
        out.push(p);
    }
    return out;
};

const fn_isObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

const fn_member = (v: unknown, key: string): unknown => {
    if (!fn_isObj(v)) return undefined;
    return v[key];
};

/* eslint-disable no-unused-vars -- signature params are documentation */
const G = GEO_FUNCTIONS as {
    dist: (a: LatLng, b: LatLng) => number;
    contains: (poly: LatLng[], p: LatLng) => boolean;
};
/* eslint-enable no-unused-vars */

/**
 * The world target table at ctx.self.world.targets. Rows use the same
 * compact shape as ctx.target: cls, pos, st, … . Rows with another
 * class, no usable pos, or st 'dismissed' do not take part. 'served'
 * stays in the query: the physical target still exists after the drop.
 */
const fn_worldTargets = (ctx: ExprCtx): unknown =>
    fn_member(fn_member(fn_member(ctx, 'self'), 'world'), 'targets');

/**
 * A named surface is a polygon array, or an object whose `poly` (world
 * fact shape) or `points` (place shape) member is a polygon. Surface
 * facts are vehicle-world data only (D-0212): the lookup never falls
 * back to operation data, so the same name cannot change meaning with
 * the operation package.
 */
const fn_findSurface = (ctx: ExprCtx, name: string): unknown => {
    const world_surfaces = fn_member(fn_member(fn_member(ctx, 'self'), 'world'), 'surfaces');
    if (fn_isObj(world_surfaces) &&
        Object.prototype.hasOwnProperty.call(world_surfaces, name)) {
        return world_surfaces[name];
    }
    return undefined;
};

const fn_surfacePoly = (surface: unknown): LatLng[] | null => {
    if (Array.isArray(surface)) return fn_argPoly(surface as ExprValue);
    if (!fn_isObj(surface)) return null;
    const poly = surface.poly !== undefined ? surface.poly : surface.points;
    return poly === undefined ? null : fn_argPoly(poly as ExprValue);
};

export const EXPR_WORLD_BUILTINS: Record<string, ExprBuiltinDef> = {
    nearest_target_dist: { min: 2, max: 2, fn: (a, p, ctx) => {
        const point = fn_argPos(a[0]);
        const target_class = a[1];
        if (point === null || typeof target_class !== 'string') return fn_err('type', p);
        const targets = fn_worldTargets(ctx);
        if (!Array.isArray(targets)) return fn_ok(null);
        let found = false;
        let best = 0;
        for (const entry of targets) {
            if (!fn_isObj(entry) || entry.cls !== target_class) continue;
            if (entry.st === 'dismissed') continue;
            const target_pos = fn_argPos(entry.pos as ExprValue);
            if (target_pos === null) continue;
            const distance = G.dist(point, target_pos);
            if (!found || distance < best) {
                found = true;
                best = distance;
            }
        }
        return fn_ok(found ? best : null);
    } },
    surface_contains: { min: 2, max: 2, fn: (a, p, ctx) => {
        const name = a[0];
        const point = fn_argPos(a[1]);
        if (typeof name !== 'string' || point === null) return fn_err('type', p);
        const surface = fn_findSurface(ctx, name);
        if (surface === undefined) return fn_ok(null);
        const poly = fn_surfacePoly(surface);
        if (poly === null) return fn_ok(null);
        return fn_ok(G.contains(poly, point));
    } },
};
