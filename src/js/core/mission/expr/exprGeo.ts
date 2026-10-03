/**
 * P4B-02 — DE-EXPR/1 geo built-ins: STUB layer (spec: ../EXPR.md §7).
 *
 * P4B-03 lands the real geo core (dist / bearing / offset /
 * square_around / circle_poly / area_m2 / centroid / contains /
 * footprint_spacing — outputs rounded to 1e-7 deg and 0.01 m) in both
 * languages. Until then every geo call evaluates its arguments, is
 * arity-checked against the closed signatures below, and returns
 * 'not_implemented'.
 *
 * Wiring the real core later is a ONE-FILE change: replace the fn
 * bodies in EXPR_GEO_BUILTINS (and the C++ twin de_expr_geo.cpp) —
 * the evaluator dispatch and the conformance vectors need no other
 * edit.
 */

import type { ExprBuiltinDef, ExprEvalResult, ExprValue } from './expr';

const fn_geoStub = (_args: ExprValue[], pos: number): ExprEvalResult =>
    ({ ok: false, error: 'not_implemented', path: 'src:' + pos });

export const EXPR_GEO_BUILTINS: Record<string, ExprBuiltinDef> = {
    dist:               { min: 2, max: 2, fn: fn_geoStub },
    bearing:            { min: 2, max: 2, fn: fn_geoStub },
    offset:             { min: 3, max: 3, fn: fn_geoStub },
    square_around:      { min: 2, max: 2, fn: fn_geoStub },
    circle_poly:        { min: 3, max: 3, fn: fn_geoStub },
    area_m2:            { min: 1, max: 1, fn: fn_geoStub },
    centroid:           { min: 1, max: 1, fn: fn_geoStub },
    contains:           { min: 2, max: 2, fn: fn_geoStub },
    footprint_spacing:  { min: 3, max: 3, fn: fn_geoStub },
};
