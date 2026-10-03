/**
 * P4B-03 — DE-EXPR/1 geo built-ins: real layer (spec: ../EXPR.md §7).
 *
 * Every geo call evaluates its arguments first (evaluator), is
 * arity-checked against the closed signatures below, then delegates to
 * the geo core's GEO_FUNCTIONS table — outputs are the core's already
 * rounded values (1e-7 deg / 0.01 m).
 *
 * Argument contract (C++ twin de_expr_geo.cpp): a `geo` argument is a
 * [lat,lng] or [lat,lng,alt] array of finite numbers; a polygon is an
 * array of geo — the empty array qualifies. Anything else is a 'type'
 * error; 'domain' covers out-of-range numbers (footprint_spacing
 * overlap), the same rule as sqrt/clamp.
 */

import type { ExprBuiltinDef, ExprEvalResult, ExprValue } from './expr';
import { GEO_FUNCTIONS, type LatLng } from '../geo/geoCore';

const fn_err = (code: 'type' | 'domain', pos: number): ExprEvalResult =>
    ({ ok: false, error: code, path: 'src:' + pos });
const fn_ok = (v: ExprValue): ExprEvalResult => ({ ok: true, value: v });

/** [lat,lng] | [lat,lng,alt] of finite numbers (C++ argPos). */
const fn_argPos = (v: ExprValue): LatLng | null => {
    if (!Array.isArray(v)) return null;
    if (v.length !== 2 && v.length !== 3) return null;
    for (const e of v) if (typeof e !== 'number' || !isFinite(e)) return null;
    return [v[0] as number, v[1] as number];
};

/** an array of geo positions — empty qualifies (C++ argPoly). */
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

const fn_argNum = (v: ExprValue): number | null => {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    return v;
};

/* eslint-disable no-unused-vars -- signature params are documentation */
const G = GEO_FUNCTIONS as {
    dist: (a: LatLng, b: LatLng) => number;
    bearing: (a: LatLng, b: LatLng) => number;
    offset: (p: LatLng, brg: number, d: number) => LatLng;
    square_around: (p: LatLng, side: number) => LatLng[];
    circle_poly: (p: LatLng, r: number, n: number) => LatLng[];
    area_m2: (poly: LatLng[]) => number;
    centroid: (poly: LatLng[]) => LatLng;
    contains: (poly: LatLng[], p: LatLng) => boolean;
    footprint_spacing: (alt: number, hfov: number, ov: number) => number;
};
/* eslint-enable no-unused-vars */

export const EXPR_GEO_BUILTINS: Record<string, ExprBuiltinDef> = {
    dist: { min: 2, max: 2, fn: (a, p) => {
        const x = fn_argPos(a[0]), y = fn_argPos(a[1]);
        if (x === null || y === null) return fn_err('type', p);
        return fn_ok(G.dist(x, y));
    } },
    bearing: { min: 2, max: 2, fn: (a, p) => {
        const x = fn_argPos(a[0]), y = fn_argPos(a[1]);
        if (x === null || y === null) return fn_err('type', p);
        return fn_ok(G.bearing(x, y));
    } },
    offset: { min: 3, max: 3, fn: (a, p) => {
        const pt = fn_argPos(a[0]);
        const brg = fn_argNum(a[1]), d = fn_argNum(a[2]);
        if (pt === null || brg === null || d === null) return fn_err('type', p);
        return fn_ok(G.offset(pt, brg, d));
    } },
    square_around: { min: 2, max: 2, fn: (a, p) => {
        const pt = fn_argPos(a[0]);
        const side = fn_argNum(a[1]);
        if (pt === null || side === null) return fn_err('type', p);
        return fn_ok(G.square_around(pt, side));
    } },
    circle_poly: { min: 3, max: 3, fn: (a, p) => {
        const pt = fn_argPos(a[0]);
        const r = fn_argNum(a[1]), n = fn_argNum(a[2]);
        if (pt === null || r === null || n === null) return fn_err('type', p);
        return fn_ok(G.circle_poly(pt, r, n));
    } },
    area_m2: { min: 1, max: 1, fn: (a, p) => {
        const poly = fn_argPoly(a[0]);
        if (poly === null) return fn_err('type', p);
        return fn_ok(G.area_m2(poly));
    } },
    centroid: { min: 1, max: 1, fn: (a, p) => {
        const poly = fn_argPoly(a[0]);
        if (poly === null) return fn_err('type', p);
        return fn_ok(G.centroid(poly));
    } },
    contains: { min: 2, max: 2, fn: (a, p) => {
        const poly = fn_argPoly(a[0]);
        const pt = fn_argPos(a[1]);
        if (poly === null || pt === null) return fn_err('type', p);
        return fn_ok(G.contains(poly, pt));
    } },
    footprint_spacing: { min: 3, max: 3, fn: (a, p) => {
        const alt = fn_argNum(a[0]), hfov = fn_argNum(a[1]), ov = fn_argNum(a[2]);
        if (alt === null || hfov === null || ov === null) return fn_err('type', p);
        if (!(ov >= 0 && ov <= 0.9)) return fn_err('domain', p);
        return fn_ok(G.footprint_spacing(alt, hfov, ov));
    } },
};
