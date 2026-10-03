/**
 * TASK-P4B-03 — geo core: local ENU projection, spherical helpers and
 * convex-polygon utilities shared by every Phase 4B generator and by the
 * P4B-02 expression language (the GEO_FUNCTIONS table is the single
 * wiring point the evaluator calls).
 *
 * Pure functions: no DOM, no globals — same discipline as validate.ts.
 * All formulas are written out plainly (no library) because the C++ twin
 * (de_comm src/de_mission_supervisor/geo/) must produce identical output:
 * lat/lng is rounded to 1e-7 deg and every metre value to 0.01 at the
 * output boundary. Do NOT change the Earth radius or the rounding — the
 * shared conformance vectors
 *   src/js/core/mission/test/__fixtures__/geo_vectors.json
 * pin exact values (synced to de_comm src/test/fixtures/ by the P4A-08
 * sync script). The v1 survey tool (js_plan_survey.js) uses a different
 * radius and is deliberately not reused.
 *
 * Coordinates are [lat, lng] degrees; ENU points are [x, y] metres east /
 * north; UV points are [u, v] metres along / across a lane direction.
 */

export type LatLng = [number, number];
/** [x, y] metres east/north; reused for [u, v] metres along/across lanes. */
export type Xy = [number, number];

/** IUGG mean Earth radius (NOT the 6378137 of js_plan_survey.js). */
export const GEO_EARTH_RADIUS_M = 6371008.8;

const DEG = Math.PI / 180;

/** deg -> 1e-7 grid; the `+ 0` folds -0 into +0 so output is canonical. */
export function fn_roundDeg(p_v: number): number {
    return Math.round(p_v * 1e7) / 1e7 + 0;
}

/** metres -> 0.01 grid; also used for m^2 and degrees-bearing output. */
export function fn_roundM(p_v: number): number {
    return Math.round(p_v * 100) / 100 + 0;
}

/** longitude wrapped to (-180, 180]. */
function fn_wrapLng(p_lng: number): number {
    const w = (p_lng + 180) % 360;
    return (w <= 0 ? w + 360 : w) - 180;
}

/* ------------------------------------------------------------------ *
 *  Local ENU projection                                               *
 * ------------------------------------------------------------------ */

/* eslint-disable no-unused-vars -- signature params are documentation */
export interface GeoProjection {
    /** lat/lng -> ENU metres (unrounded; internal math keeps full precision). */
    toEnu(p: LatLng): Xy;
    /** ENU metres -> lat/lng rounded to 1e-7 (the output boundary). */
    toLla(xy: Xy): LatLng;
}
/* eslint-enable no-unused-vars */

/**
 * Equirectangular projection around p_ref: x = R·Δlng·cos(lat0),
 * y = R·Δlat. Valid for regions < 20 km (generators enforce the limit).
 */
export function fn_project(p_ref: LatLng): GeoProjection {
    const cosLat0 = Math.cos(p_ref[0] * DEG);
    return {
        toEnu: (p) => [
            GEO_EARTH_RADIUS_M * (p[1] - p_ref[1]) * DEG * cosLat0,
            GEO_EARTH_RADIUS_M * (p[0] - p_ref[0]) * DEG,
        ],
        toLla: (xy) => [
            fn_roundDeg(p_ref[0] + xy[1] / (GEO_EARTH_RADIUS_M * DEG)),
            fn_roundDeg(fn_wrapLng(p_ref[1] + xy[0] / (GEO_EARTH_RADIUS_M * DEG * cosLat0))),
        ],
    };
}

/** public rounded projection of a single point (conformance vectors). */
export function fn_toEnu(p_p: LatLng, p_ref: LatLng): Xy {
    const xy = fn_project(p_ref).toEnu(p_p);
    return [fn_roundM(xy[0]), fn_roundM(xy[1])];
}

export function fn_toLla(p_x: number, p_y: number, p_ref: LatLng): LatLng {
    return fn_project(p_ref).toLla([p_x, p_y]);
}

/* ------------------------------------------------------------------ *
 *  Spherical helpers                                                  *
 * ------------------------------------------------------------------ */

/** haversine distance in metres. */
export function fn_dist(p_a: LatLng, p_b: LatLng): number {
    const lat1 = p_a[0] * DEG;
    const lat2 = p_b[0] * DEG;
    const dLat = lat2 - lat1;
    const dLng = (p_b[1] - p_a[1]) * DEG;
    const s = Math.sin(dLat / 2) * Math.sin(dLat / 2)
        + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return fn_roundM(2 * GEO_EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s))));
}

/** initial bearing a -> b, degrees clockwise from north in [0, 360). */
export function fn_bearing(p_a: LatLng, p_b: LatLng): number {
    const lat1 = p_a[0] * DEG;
    const lat2 = p_b[0] * DEG;
    const dLng = (p_b[1] - p_a[1]) * DEG;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return fn_roundDeg((Math.atan2(y, x) / DEG + 360) % 360);
}

/** the point p_d metres from p_p on bearing p_brgDeg (spherical). */
export function fn_offset(p_p: LatLng, p_brgDeg: number, p_d: number): LatLng {
    const delta = p_d / GEO_EARTH_RADIUS_M;
    const theta = p_brgDeg * DEG;
    const lat1 = p_p[0] * DEG;
    const lng1 = p_p[1] * DEG;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(delta)
        + Math.cos(lat1) * Math.sin(delta) * Math.cos(theta));
    const lng2 = lng1 + Math.atan2(
        Math.sin(theta) * Math.sin(delta) * Math.cos(lat1),
        Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2));
    return [fn_roundDeg(lat2 / DEG), fn_roundDeg(fn_wrapLng(lng2 / DEG))];
}

/* ------------------------------------------------------------------ *
 *  Polygon helpers (convex only in Phase 4B — callers validate)       *
 * ------------------------------------------------------------------ */

/** projection anchor for a ring: the plain lat/lng mean of its vertices. */
function fn_ringOrigin(p_poly: LatLng[]): LatLng {
    let lat = 0;
    let lng = 0;
    for (const p of p_poly) { lat += p[0]; lng += p[1]; }
    return [lat / p_poly.length, lng / p_poly.length];
}

/** project a ring into ENU around its lat/lng mean. */
export function fn_polyToEnu(p_poly: LatLng[]): { proj: GeoProjection; pts: Xy[] } {
    const proj = fn_project(fn_ringOrigin(p_poly));
    return { proj, pts: p_poly.map(proj.toEnu) };
}

/** signed shoelace area in m^2 (sign encodes winding). */
export function fn_signedAreaXy(p_pts: Xy[]): number {
    let s = 0;
    for (let i = 0; i < p_pts.length; ++i) {
        const a = p_pts[i];
        const b = p_pts[(i + 1) % p_pts.length];
        s += a[0] * b[1] - b[0] * a[1];
    }
    return s / 2;
}

export function fn_areaM2Xy(p_pts: Xy[]): number {
    return Math.abs(fn_signedAreaXy(p_pts));
}

export function fn_areaM2(p_poly: LatLng[]): number {
    if (p_poly.length < 3) return 0;
    return fn_roundM(fn_areaM2Xy(fn_polyToEnu(p_poly).pts));
}

/** polygon (area) centroid in ENU; degenerate rings fall back to the vertex mean. */
export function fn_centroidXy(p_pts: Xy[]): Xy {
    let cross = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < p_pts.length; ++i) {
        const a = p_pts[i];
        const b = p_pts[(i + 1) % p_pts.length];
        const cr = a[0] * b[1] - b[0] * a[1];
        cross += cr;
        cx += (a[0] + b[0]) * cr;
        cy += (a[1] + b[1]) * cr;
    }
    if (Math.abs(cross) < 1e-9) {
        let mx = 0;
        let my = 0;
        for (const p of p_pts) { mx += p[0]; my += p[1]; }
        return [mx / p_pts.length, my / p_pts.length];
    }
    return [cx / (3 * cross), cy / (3 * cross)];
}

export function fn_centroid(p_poly: LatLng[]): LatLng {
    if (p_poly.length === 0) return [0, 0];
    const { proj, pts } = fn_polyToEnu(p_poly);
    return proj.toLla(fn_centroidXy(pts));
}

/**
 * ENU point-in-polygon for a CONVEX ring: inside = on the inner side of
 * every edge (boundary counts as inside). Works for either winding.
 */
export function fn_containsXy(p_pts: Xy[], p_p: Xy): boolean {
    if (p_pts.length < 3) return false;
    const orient = fn_signedAreaXy(p_pts) >= 0 ? 1 : -1;
    for (let i = 0; i < p_pts.length; ++i) {
        const a = p_pts[i];
        const b = p_pts[(i + 1) % p_pts.length];
        const c = (b[0] - a[0]) * (p_p[1] - a[1]) - (b[1] - a[1]) * (p_p[0] - a[0]);
        if (c * orient < 0) return false;
    }
    return true;
}

export function fn_contains(p_poly: LatLng[], p_p: LatLng): boolean {
    const { proj, pts } = fn_polyToEnu(p_poly);
    return fn_containsXy(pts, proj.toEnu(p_p));
}

/**
 * Sutherland–Hodgman clip of p_subject by the half-planes of p_clip
 * (convex). Boundary points are kept on both sides. Either winding works;
 * the clip ring's own signed area supplies the inside orientation.
 */
export function fn_clipXy(p_subject: Xy[], p_clip: Xy[]): Xy[] {
    const orient = fn_signedAreaXy(p_clip) >= 0 ? 1 : -1;
    const inside = (p: Xy, a: Xy, b: Xy): boolean =>
        ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) * orient >= 0;
    let out = p_subject;
    for (let i = 0; i < p_clip.length; ++i) {
        const a = p_clip[i];
        const b = p_clip[(i + 1) % p_clip.length];
        const inp = out;
        out = [];
        if (inp.length === 0) break;
        let s = inp[inp.length - 1];
        for (const e of inp) {
            const eIn = inside(e, a, b);
            const sIn = inside(s, a, b);
            if (eIn) {
                if (!sIn) {
                    const cs = (b[0] - a[0]) * (s[1] - a[1]) - (b[1] - a[1]) * (s[0] - a[0]);
                    const ce = (b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0]);
                    const t = cs / (cs - ce);
                    out.push([s[0] + (e[0] - s[0]) * t, s[1] + (e[1] - s[1]) * t]);
                }
                out.push(e);
            } else if (sIn) {
                const cs = (b[0] - a[0]) * (s[1] - a[1]) - (b[1] - a[1]) * (s[0] - a[0]);
                const ce = (b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0]);
                const t = cs / (cs - ce);
                out.push([s[0] + (e[0] - s[0]) * t, s[1] + (e[1] - s[1]) * t]);
            }
            s = e;
        }
    }
    return out;
}

/** clip p_subject (lat/lng) by p_clip (lat/lng, convex) -> rounded lat/lng ring. */
export function fn_clipConvex(p_subject: LatLng[], p_clip: LatLng[]): LatLng[] {
    const proj = fn_project(fn_ringOrigin(p_subject));
    const sub = p_subject.map(proj.toEnu);
    const cl = p_clip.map(proj.toEnu);
    return fn_clipXy(sub, cl).map(proj.toLla);
}

/** true when every interior cross product has one sign (convex, >= 3 pts). */
export function fn_isConvexXy(p_pts: Xy[]): boolean {
    if (p_pts.length < 3) return false;
    let sign = 0;
    for (let i = 0; i < p_pts.length; ++i) {
        const a = p_pts[i];
        const b = p_pts[(i + 1) % p_pts.length];
        const c = p_pts[(i + 2) % p_pts.length];
        const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        if (cr !== 0) {
            if (sign === 0) {
                sign = cr > 0 ? 1 : -1;
            } else if ((cr > 0 ? 1 : -1) !== sign) {
                return false;
            }
        }
    }
    return sign !== 0;
}

export function fn_isConvex(p_poly: LatLng[]): boolean {
    return p_poly.length >= 3 && fn_isConvexXy(fn_polyToEnu(p_poly).pts);
}

/* ------------------------------------------------------------------ *
 *  Lane / sector geometry (also used by P4B-03A's concave cells)      *
 * ------------------------------------------------------------------ */

export interface EdgeInfo {
    /** index of the edge's first vertex. */
    index: number;
    /** edge length, metres. */
    lenM: number;
    /** edge direction, degrees in [0, 180). */
    dirDeg: number;
    /** edge midpoint, ENU. */
    mid: Xy;
}

/** the longest edge of an ENU ring; ties resolve to the lowest vertex index. */
export function fn_longestEdge(p_pts: Xy[]): EdgeInfo {
    let index = 0;
    let lenM = -1;
    let dx = 0;
    let dy = 1;
    let mid: Xy = [0, 0];
    for (let i = 0; i < p_pts.length; ++i) {
        const a = p_pts[i];
        const b = p_pts[(i + 1) % p_pts.length];
        const ex = b[0] - a[0];
        const ey = b[1] - a[1];
        const len = Math.hypot(ex, ey);
        if (len > lenM) {
            lenM = len;
            index = i;
            dx = ex;
            dy = ey;
            mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        }
    }
    const dirDeg = ((Math.atan2(dx, dy) / DEG) % 180 + 180) % 180;
    return { index, lenM, dirDeg, mid };
}

/**
 * Rotate an ENU ring into (u, v): u runs along a lane direction given as a
 * heading in degrees (0 = north, clockwise), v runs +90 deg to its right.
 */
export function fn_rotateToUv(p_pts: Xy[], p_headingDeg: number): { uv: Xy[]; uHat: Xy; vHat: Xy } {
    const th = p_headingDeg * DEG;
    const uHat: Xy = [Math.sin(th), Math.cos(th)];
    const vHat: Xy = [Math.cos(th), -Math.sin(th)];
    return {
        uv: p_pts.map((p) => [p[0] * uHat[0] + p[1] * uHat[1], p[0] * vHat[0] + p[1] * vHat[1]]),
        uHat,
        vHat,
    };
}

export function fn_uvToEnu(p_uv: Xy, p_uHat: Xy, p_vHat: Xy): Xy {
    return [p_uv[0] * p_uHat[0] + p_uv[1] * p_vHat[0], p_uv[0] * p_uHat[1] + p_uv[1] * p_vHat[1]];
}

/**
 * The u-intervals where the line v = p_laneV crosses a UV ring. Requires a
 * LANE-MONOTONE ring (each lane line crosses it in at most one interval —
 * convex rings qualify, and P4B-03A's boustrophedon cells do by
 * construction). Half-open edge test so a vertex exactly on the line
 * counts once. Returns sorted [uIn, uOut] pairs.
 */
export function fn_laneIntervals(p_polyUv: Xy[], p_laneV: number): [number, number][] {
    const cross: number[] = [];
    for (let i = 0; i < p_polyUv.length; ++i) {
        const a = p_polyUv[i];
        const b = p_polyUv[(i + 1) % p_polyUv.length];
        if ((a[1] <= p_laneV && p_laneV < b[1]) || (b[1] <= p_laneV && p_laneV < a[1])) {
            cross.push(a[0] + (p_laneV - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
        }
    }
    cross.sort((x, y) => x - y);
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < cross.length; i += 2) {
        out.push([cross[i], cross[i + 1]]);
    }
    return out;
}

/**
 * Clip a UV ring against the half-plane p_axis <= p_cut (p_keepBelow) or
 * p_axis >= p_cut. p_axis: 0 = u, 1 = v. Boundary points stay.
 */
export function fn_clipHalfPlaneUv(p_polyUv: Xy[], p_axis: 0 | 1, p_cut: number, p_keepBelow: boolean): Xy[] {
    const inside = (p: Xy): boolean => (p_keepBelow ? p[p_axis] <= p_cut : p[p_axis] >= p_cut);
    const inp = p_polyUv;
    const out: Xy[] = [];
    if (inp.length === 0) return out;
    let s = inp[inp.length - 1];
    for (const e of inp) {
        const eIn = inside(e);
        const sIn = inside(s);
        if (eIn) {
            if (!sIn) {
                const t = (p_cut - s[p_axis]) / (e[p_axis] - s[p_axis]);
                out.push([s[0] + (e[0] - s[0]) * t, s[1] + (e[1] - s[1]) * t]);
            }
            out.push(e);
        } else if (sIn) {
            const t = (p_cut - s[p_axis]) / (e[p_axis] - s[p_axis]);
            out.push([s[0] + (e[0] - s[0]) * t, s[1] + (e[1] - s[1]) * t]);
        }
        s = e;
    }
    return out;
}

/* ------------------------------------------------------------------ *
 *  Shape builders + camera footprint                                  *
 * ------------------------------------------------------------------ */

/** axis-aligned square (N/E) of p_sideM metres centred on p_p. CCW from SW. */
export function fn_squareAround(p_p: LatLng, p_sideM: number): LatLng[] {
    const proj = fn_project(p_p);
    const h = p_sideM / 2;
    const ring: Xy[] = [[-h, -h], [h, -h], [h, h], [-h, h]];
    return ring.map(proj.toLla);
}

/** regular n-gon of radius p_rM around p_p; starts due north, steps in bearing order. */
export function fn_circlePoly(p_p: LatLng, p_rM: number, p_n: number): LatLng[] {
    const proj = fn_project(p_p);
    const ring: LatLng[] = [];
    for (let i = 0; i < p_n; ++i) {
        const a = (2 * Math.PI * i) / p_n;
        ring.push(proj.toLla([p_rM * Math.sin(a), p_rM * Math.cos(a)]));
    }
    return ring;
}

/**
 * Camera footprint spacing: 2·alt·tan(hfov/2)·(1 - overlap).
 * overlap must be in [0, 0.9].
 */
export function fn_footprintSpacing(p_altM: number, p_hfovDeg: number, p_overlap: number): number {
    if (!(p_overlap >= 0 && p_overlap <= 0.9)) {
        throw new Error('footprint_spacing: overlap must be in [0, 0.9]');
    }
    return fn_roundM(2 * p_altM * Math.tan((p_hfovDeg * DEG) / 2) * (1 - p_overlap));
}

/* ------------------------------------------------------------------ *
 *  The surface the P4B-02 expression evaluator wires in one place     *
 * ------------------------------------------------------------------ */

// eslint-disable-next-line no-unused-vars -- signature params are documentation
type GeoFn = (...args: any[]) => unknown;

export const GEO_FUNCTIONS: Record<string, GeoFn> = {
    dist: fn_dist,
    bearing: fn_bearing,
    offset: fn_offset,
    square_around: fn_squareAround,
    circle_poly: fn_circlePoly,
    area_m2: fn_areaM2,
    centroid: fn_centroid,
    contains: fn_contains,
    footprint_spacing: fn_footprintSpacing,
};

/* ================================================================== *
 *  P4B-03A — TS-ONLY pattern geometry                                 *
 *                                                                    *
 *  Everything below is authoring-side only (the pattern step expands  *
 *  at compile time inside the GCS/coordinator); the de_comm C++ geo   *
 *  twin does not carry it in Phase 4B — it is deliberately kept out   *
 *  of GEO_FUNCTIONS so the expression surface is unchanged.           *
 * ================================================================== */

/** signed cross of (p_b - p_a) x (p_p - p_a). */
function fn_crossXy(p_a: Xy, p_b: Xy, p_p: Xy): number {
    return (p_b[0] - p_a[0]) * (p_p[1] - p_a[1]) - (p_b[1] - p_a[1]) * (p_p[0] - p_a[0]);
}

/** max pairwise distance of an ENU ring/polyline (region size limit). */
export function fn_spanM(p_pts: Xy[]): number {
    let span = 0;
    for (let i = 0; i < p_pts.length; ++i) {
        for (let j = i + 1; j < p_pts.length; ++j) {
            const d = Math.hypot(p_pts[i][0] - p_pts[j][0], p_pts[i][1] - p_pts[j][1]);
            if (d > span) span = d;
        }
    }
    return span;
}

/** p_p lies on segment p_a..p_b (small tolerances for vertex touches). */
export function fn_onSegmentXy(p_a: Xy, p_b: Xy, p_p: Xy): boolean {
    const dx = p_b[0] - p_a[0];
    const dy = p_b[1] - p_a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-18) {
        return Math.hypot(p_p[0] - p_a[0], p_p[1] - p_a[1]) < 1e-6;
    }
    if (Math.abs(fn_crossXy(p_a, p_b, p_p)) > 1e-6 * Math.sqrt(len2)) return false;
    const t = ((p_p[0] - p_a[0]) * dx + (p_p[1] - p_a[1]) * dy) / len2;
    return t >= -1e-9 && t <= 1 + 1e-9;
}

/**
 * Point-in-polygon for a SIMPLE ring (convex or concave): even-odd ray
 * cast to +x; a point on the boundary counts as inside.
 */
export function fn_containsXySimple(p_pts: Xy[], p_p: Xy): boolean {
    if (p_pts.length < 3) return false;
    let inside = false;
    for (let i = 0, j = p_pts.length - 1; i < p_pts.length; j = i++) {
        const a = p_pts[j];
        const b = p_pts[i];
        if (fn_onSegmentXy(a, b, p_p)) return true;
        if ((a[1] > p_p[1]) !== (b[1] > p_p[1])) {
            const x = a[0] + (p_p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
            if (x > p_p[0]) inside = !inside;
        }
    }
    return inside;
}

/**
 * Segment intersection incl. touching: true when p_a..p_b and p_c..p_d
 * share any point (proper crossing or endpoint/collinear contact).
 */
export function fn_segmentsCrossXy(p_a: Xy, p_b: Xy, p_c: Xy, p_d: Xy): boolean {
    const d1 = fn_crossXy(p_c, p_d, p_a);
    const d2 = fn_crossXy(p_c, p_d, p_b);
    const d3 = fn_crossXy(p_a, p_b, p_c);
    const d4 = fn_crossXy(p_a, p_b, p_d);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
        return true;
    }
    if (d1 === 0 && fn_onSegmentXy(p_c, p_d, p_a)) return true;
    if (d2 === 0 && fn_onSegmentXy(p_c, p_d, p_b)) return true;
    if (d3 === 0 && fn_onSegmentXy(p_a, p_b, p_c)) return true;
    if (d4 === 0 && fn_onSegmentXy(p_a, p_b, p_d)) return true;
    return false;
}

/**
 * A ring is SIMPLE when no two non-adjacent edges touch (shared endpoint
 * or proper crossing). Degenerate input (< 3 vertices) is not simple.
 */
export function fn_isSimpleXy(p_pts: Xy[]): boolean {
    const n = p_pts.length;
    if (n < 3) return false;
    for (let i = 0; i < n; ++i) {
        for (let j = i + 1; j < n; ++j) {
            // adjacent edge pairs share a vertex by construction
            if (j === i + 1 || (i === 0 && j === n - 1)) continue;
            if (fn_segmentsCrossXy(p_pts[i], p_pts[(i + 1) % n], p_pts[j], p_pts[(j + 1) % n])) {
                return false;
            }
        }
    }
    return true;
}

/** segment p_a..p_b stays inside the simple ring p_poly: test every boundary crossing. */
export function fn_segInsidePolyXy(p_poly: Xy[], p_a: Xy, p_b: Xy): boolean {
    const ts = [0, 1];
    const dx = p_b[0] - p_a[0];
    const dy = p_b[1] - p_a[1];
    for (let i = 0; i < p_poly.length; ++i) {
        const c = p_poly[i];
        const d = p_poly[(i + 1) % p_poly.length];
        const ex = d[0] - c[0];
        const ey = d[1] - c[1];
        const denom = dx * ey - dy * ex;
        if (Math.abs(denom) < 1e-18) continue; // parallel — midpoint tests cover it
        const s = ((c[0] - p_a[0]) * ey - (c[1] - p_a[1]) * ex) / denom;
        const u = ((c[0] - p_a[0]) * dy - (c[1] - p_a[1]) * dx) / denom;
        if (s > 0 && s < 1 && u >= 0 && u <= 1) ts.push(s);
    }
    ts.sort((x, y) => x - y);
    for (let i = 0; i + 1 < ts.length; ++i) {
        const t = (ts[i] + ts[i + 1]) / 2;
        if (!fn_containsXySimple(p_poly, [p_a[0] + dx * t, p_a[1] + dy * t])) return false;
    }
    return true;
}

/**
 * Miter-joined offset of an open polyline by p_d metres (positive = left
 * of the direction of travel). Interior vertices use the standard miter
 * point v + d·(n1+n2)/(1+n1·n2); a 180° reversal falls back to the
 * incoming normal (the fold case is a validator error — PAT-CORRIDOR-TURN).
 */
export function fn_offsetPolylineXy(p_pts: Xy[], p_d: number): Xy[] {
    const n = p_pts.length;
    const out: Xy[] = [];
    const segDir = (i: number): Xy => {
        const dx = p_pts[i + 1][0] - p_pts[i][0];
        const dy = p_pts[i + 1][1] - p_pts[i][1];
        const len = Math.hypot(dx, dy);
        return len < 1e-12 ? [0, 0] : [dx / len, dy / len];
    };
    const nrm = (d: Xy): Xy => [-d[1], d[0]];
    for (let i = 0; i < n; ++i) {
        const v = p_pts[i];
        let off: Xy;
        if (n === 1) {
            off = [0, 0];
        } else if (i === 0) {
            off = nrm(segDir(0));
        } else if (i === n - 1) {
            off = nrm(segDir(n - 2));
        } else {
            const n1 = nrm(segDir(i - 1));
            const n2 = nrm(segDir(i));
            const denom = 1 + n1[0] * n2[0] + n1[1] * n2[1];
            off = Math.abs(denom) < 1e-9
                ? n1
                : [(n1[0] + n2[0]) / denom, (n1[1] + n2[1]) / denom];
        }
        out.push([v[0] + p_d * off[0], v[1] + p_d * off[1]]);
    }
    return out;
}

/* ------------------------------------------------------------------ *
 *  Boustrophedon cell decomposition                                   *
 * ------------------------------------------------------------------ */

interface CritVert {
    /** ring index of the critical vertex. */
    index: number;
    /** ray direction in v (+1 up / -1 down) — into the polygon interior. */
    dir: 1 | -1;
}

/**
 * First critical vertex of a UV ring (lowest index): a REFLEX vertex
 * whose two boundary runs — skipping same-v neighbours — end on the same
 * side in v (a lane's interval count changes there). null = lane-monotone.
 */
function fn_critVertex(p_ring: Xy[], p_orient: number): CritVert | null {
    const n = p_ring.length;
    for (let i = 0; i < n; ++i) {
        const a = p_ring[(i + n - 1) % n];
        const b = p_ring[i];
        const c = p_ring[(i + 1) % n];
        const cross = fn_crossXy(a, b, c);
        if (cross * p_orient >= -1e-9) continue; // not reflex
        let j = (i + n - 1) % n;
        while (j !== i && p_ring[j][1] === b[1]) j = (j + n - 1) % n;
        let k = (i + 1) % n;
        while (k !== i && p_ring[k][1] === b[1]) k = (k + 1) % n;
        const back = p_ring[j][1] - b[1];
        const fwd = p_ring[k][1] - b[1];
        if (back > 1e-12 && fwd > 1e-12) return { index: i, dir: -1 };
        if (back < -1e-12 && fwd < -1e-12) return { index: i, dir: 1 };
    }
    return null;
}

/** vertices p_ring[from..to] forward (mod n), both ends inclusive. */
function fn_ringSlice(p_ring: Xy[], p_from: number, p_to: number): Xy[] {
    const n = p_ring.length;
    const out: Xy[] = [];
    for (let i = p_from; ; i = (i + 1) % n) {
        out.push(p_ring[i]);
        if (i === p_to) break;
    }
    return out;
}

/**
 * Split a simple UV ring at the chord p_crit.vertex -> nearest boundary
 * hit of the v-ray into the interior. Returns null when no hit is found
 * (degenerate input — the caller then keeps the cell as-is).
 */
function fn_splitAtCrit(p_ring: Xy[], p_crit: CritVert): [Xy[], Xy[]] | null {
    const n = p_ring.length;
    const c = p_ring[p_crit.index];
    let bestT = Infinity;
    let bestM = -1;
    let bestS = 0;
    for (let m = 0; m < n; ++m) {
        if (m === p_crit.index || (m + 1) % n === p_crit.index) continue;
        const a = p_ring[m];
        const b = p_ring[(m + 1) % n];
        const du = b[0] - a[0];
        const dv = b[1] - a[1];
        if (Math.abs(du) > 1e-12) {
            const s = (c[0] - a[0]) / du;
            if (s < -1e-9 || s > 1 + 1e-9) continue;
            const sC = Math.min(1, Math.max(0, s));
            const t = (a[1] + sC * dv - c[1]) * p_crit.dir;
            if (t > 1e-9 && t < bestT) {
                bestT = t; bestM = m; bestS = sC;
            }
        } else if (Math.abs(a[0] - c[0]) < 1e-9) {
            // collinear vertical edge — nearest endpoint in ray direction
            for (const end of [0, 1] as const) {
                const p = end === 0 ? a : b;
                const t = (p[1] - c[1]) * p_crit.dir;
                if (t > 1e-9 && t < bestT) {
                    bestT = t; bestM = m; bestS = end;
                }
            }
        }
    }
    if (bestM < 0) return null;
    const m = bestM;
    const hitVertex = bestS <= 1e-9 ? m : (bestS >= 1 - 1e-9 ? (m + 1) % n : -1);
    if (hitVertex >= 0) {
        return [
            [c, ...fn_ringSlice(p_ring, (p_crit.index + 1) % n, hitVertex)],
            [c, ...fn_ringSlice(p_ring, hitVertex, (p_crit.index + n - 1) % n)],
        ];
    }
    const a = p_ring[m];
    const b = p_ring[(m + 1) % n];
    const hit: Xy = [a[0] + bestS * (b[0] - a[0]), a[1] + bestS * (b[1] - a[1])];
    return [
        [c, ...fn_ringSlice(p_ring, (p_crit.index + 1) % n, m), hit],
        [c, hit, ...fn_ringSlice(p_ring, (m + 1) % n, (p_crit.index + n - 1) % n)],
    ];
}

/**
 * Boustrophedon decomposition of a simple UV ring into lane-monotone
 * cells: split at every critical vertex by the chord into the polygon
 * along +/-v, depth-first (lowest-index critical vertex first), so cell
 * order is deterministic. A lane-monotone ring returns itself.
 */
export function fn_cellsUv(p_polyUv: Xy[]): Xy[][] {
    const out: Xy[][] = [];
    const walk = (ring: Xy[]): void => {
        const orient = fn_signedAreaXy(ring) >= 0 ? 1 : -1;
        const crit = fn_critVertex(ring, orient);
        const split = crit === null ? null : fn_splitAtCrit(ring, crit);
        if (crit === null || split === null || split[0].length < 3 || split[1].length < 3) {
            out.push(ring);
            return;
        }
        walk(split[0]);
        walk(split[1]);
    };
    walk(p_polyUv);
    return out;
}

/* ------------------------------------------------------------------ *
 *  Lane layout shared by lawnmower (convex) and pattern cells         *
 * ------------------------------------------------------------------ */

export interface LawnLane {
    /** geometric id: k-th lane counted from the ring's reference-edge side. */
    id: number;
    /** lane offset (v) and clip interval (u1..u2), metres. */
    v: number;
    u1: number;
    u2: number;
}

/**
 * The P4B-03 lane layout of a lane-monotone UV ring: lanes at p_spacing
 * centred across the ring's v-extent; lane ids count from the v-extreme
 * nearest the ring's longest-edge midpoint (the reference edge, ties ->
 * lowest vertex index); lanes shorter than 2*p_accept drop with the
 * `lane<id> dropped` warning (p_tagPrefix names the cell, e.g. 'c0_').
 */
export function fn_lanesUv(p_uv: Xy[], p_spacing: number, p_accept: number, p_tagPrefix: string): { lanes: LawnLane[]; warnings: string[] } {
    const edge = fn_longestEdge(p_uv);
    const refV = edge.mid[1];
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const p of p_uv) {
        if (p[1] < vMin) vMin = p[1];
        if (p[1] > vMax) vMax = p[1];
    }
    const span = vMax - vMin;
    const laneCount = Math.max(1, Math.ceil(span / p_spacing - 1e-9));
    const v0 = vMin + (span - (laneCount - 1) * p_spacing) / 2;
    const idsFromLow = refV <= (vMin + vMax) / 2;
    const lanes: LawnLane[] = [];
    const warnings: string[] = [];
    for (let j = 0; j < laneCount; ++j) {
        const v = v0 + j * p_spacing;
        const id = idsFromLow ? j : laneCount - 1 - j;
        const intervals = fn_laneIntervals(p_uv, v);
        if (intervals.length === 0) continue;
        const u1 = intervals[0][0];
        const u2 = intervals[0][1];
        if (u2 - u1 < 2 * p_accept) {
            warnings.push(`${p_tagPrefix}lane${id} dropped: shorter than 2*accept`);
            continue;
        }
        lanes.push({ id, v, u1, u2 });
    }
    return { lanes, warnings };
}

/** one emitted lane endpoint in UV coordinates. */
export interface LawnItem {
    laneId: number;
    end: 'a' | 'b';
    u: number;
    v: number;
}

/**
 * Order a cell's lanes for flight: the 4 start options are bit1 =
 * start on the high-v side, bit0 = first lane flown from its 'b' end —
 * the option whose first item is closest to p_fromUv wins (ties ->
 * lowest index; p_fromUv null -> option 0). Lanes then alternate ends.
 * p_extend lengthens (>0) or shortens (<0) each lane at both ends.
 */
export function fn_orderLanesUv(p_lanes: LawnLane[], p_fromUv: Xy | null, p_extend: number, p_forceOption?: number): { items: LawnItem[]; option: number; entryUv: Xy | null } {
    if (p_lanes.length === 0) return { items: [], option: 0, entryUv: null };
    let best = 0;
    let bestD = Infinity;
    for (let opt = 0; opt < 4; ++opt) {
        const firstLane = (opt & 2) !== 0 ? p_lanes[p_lanes.length - 1] : p_lanes[0];
        const startU = (opt & 1) !== 0 ? firstLane.u2 : firstLane.u1;
        const d = p_fromUv === null ? 0 : Math.hypot(startU - p_fromUv[0], firstLane.v - p_fromUv[1]);
        if (d < bestD) {
            bestD = d;
            best = opt;
        }
    }
    if (p_forceOption !== undefined) best = p_forceOption & 3;
    const ordered = (best & 2) !== 0 ? [...p_lanes].reverse() : p_lanes;
    let aFirst = (best & 1) === 0;
    const items: LawnItem[] = [];
    for (const lane of ordered) {
        const uA = lane.u1 - p_extend;
        const uB = lane.u2 + p_extend;
        if (uB - uA <= 0) continue; // inset ate the whole lane
        const first: LawnItem = { laneId: lane.id, end: aFirst ? 'a' : 'b', u: aFirst ? uA : uB, v: lane.v };
        const second: LawnItem = { laneId: lane.id, end: aFirst ? 'b' : 'a', u: aFirst ? uB : uA, v: lane.v };
        items.push(first, second);
        aFirst = !aFirst;
    }
    return { items, option: best, entryUv: items.length === 0 ? null : [items[0].u, items[0].v] };
}

/**
 * P4B-03A `geoCore.lawnmowerCells` — the lawnmower over a SIMPLE polygon:
 * convex input is one cell (identical layout to the P4B-03 lawnmower);
 * concave input is split into lane-monotone cells (fn_cellsUv) flown in
 * greedy nearest-entry order from the last item (ties -> lowest cell
 * index). Convex tags are `lane<k>_a|_b`; cells get `c<c>_lane<k>_a|_b`.
 * A cell-to-cell leg leaving the polygon warns `PAT-TRANSIT-OUTSIDE`.
 */
export function fn_lawnmowerCells(p_params: {
    area: LatLng[];
    spacing: number;
    /** lane-drop floor, metres (the pattern's accept_radius). */
    accept: number;
    /** degrees; default = direction of the polygon's longest edge. */
    heading?: number;
    /** approach position; undefined -> corner option 0. */
    from?: LatLng;
    /** 0..3 forces the first cell's corner option. */
    startOption?: number;
    /** metres past each lane end (default 0). */
    overshoot?: number;
    /** metres pulled in at each lane end (default 0). */
    inset?: number;
    /** item cap (default GEO_MAX_ITEMS-like caller bound). */
    maxItems?: number;
}): { items: { pos: LatLng; tag: string }[]; cellCount: number; warnings: string[] } {
    const { proj, pts } = fn_polyToEnu(p_params.area);
    const edge = fn_longestEdge(pts);
    const headingDeg = p_params.heading === undefined
        ? edge.dirDeg
        : ((p_params.heading % 360) + 360) % 360;
    const { uv, uHat, vHat } = fn_rotateToUv(pts, headingDeg);
    const extend = (p_params.overshoot ?? 0) - (p_params.inset ?? 0);
    const fromUv: Xy | null = p_params.from === undefined
        ? null
        : (() => { const e = proj.toEnu(p_params.from as LatLng); return [e[0] * uHat[0] + e[1] * uHat[1], e[0] * vHat[0] + e[1] * vHat[1]]; })();
    const singleCell = fn_isConvexXy(pts);
    const cellRings = singleCell ? [uv] : fn_cellsUv(uv);
    const multiCell = cellRings.length > 1;

    // per-cell lanes + entry distances (computed once; flight order is greedy)
    interface CellPlan { index: number; lanes: LawnLane[] }
    const plans: CellPlan[] = [];
    const warnings: string[] = [];
    cellRings.forEach((ring, index) => {
        const prefix = multiCell ? `c${index}_` : '';
        const { lanes, warnings: w } = fn_lanesUv(ring, p_params.spacing, p_params.accept, prefix);
        warnings.push(...w);
        if (lanes.length > 0) plans.push({ index, lanes });
    });

    const items: { pos: LatLng; tag: string }[] = [];
    let curUv = fromUv;
    let first = true;
    while (plans.length > 0) {
        // the cell whose nearest option-entry is closest to the last item;
        // ties -> lowest cell index. Option 0 when there is no `from`.
        // With startOption the first pick only considers that corner option.
        let pick = 0;
        let pickDist = Infinity;
        let pickItems: LawnItem[] = [];
        for (let i = 0; i < plans.length; ++i) {
            for (let opt = 0; opt < 4; ++opt) {
                if (first && p_params.startOption !== undefined && opt !== (p_params.startOption & 3)) continue;
                const optItems = fn_orderLanesUv(plans[i].lanes, curUv, extend, opt).items;
                const entry = optItems.length === 0 ? null : ([optItems[0].u, optItems[0].v] as Xy);
                const d = curUv === null || entry === null ? 0 : Math.hypot(entry[0] - curUv[0], entry[1] - curUv[1]);
                if (entry !== null && d < pickDist) {
                    pickDist = d;
                    pick = i;
                    pickItems = optItems;
                }
            }
        }
        const plan = plans[pick];
        if (pickItems.length === 0) {
            pickItems = fn_orderLanesUv(plan.lanes, curUv, extend,
                first ? p_params.startOption : undefined).items;
        }
        // transit leg out of the previous cell and into this one —
        // curUv still holds the previous cell's last item at this point
        if (items.length > 0 && pickItems.length > 0 && curUv !== null) {
            const nxt = pickItems[0];
            if (!fn_segInsidePolyXy(uv, curUv, [nxt.u, nxt.v])) {
                const tag = `${multiCell ? `c${plan.index}_` : ''}lane${nxt.laneId}_${nxt.end}`;
                warnings.push(`PAT-TRANSIT-OUTSIDE at ${tag}: transit into cell c${plan.index} leaves the area`);
            }
        }
        for (const it of pickItems) {
            const tag = `${multiCell ? `c${plan.index}_` : ''}lane${it.laneId}_${it.end}`;
            items.push({ pos: proj.toLla(fn_uvToEnu([it.u, it.v], uHat, vHat)), tag });
        }
        const last = pickItems[pickItems.length - 1];
        curUv = last === undefined ? curUv : [last.u, last.v];
        plans.splice(pick, 1);
        first = false;
    }
    if (p_params.maxItems !== undefined && items.length > p_params.maxItems) {
        throw new Error(`lawnmowerCells: more than ${p_params.maxItems} items`);
    }
    return { items, cellCount: cellRings.length, warnings };
}

/**
 * P4B-03A `geoCore.corridorLanes` — n = floor(width/spacing) + 1 offset
 * polylines centred on p_path (miter joins, lane 0 the most negative
 * offset). Lanes fly in serpentine order starting at the lane nearest
 * p_from: the near lane first, then the lanes above it ascending, then
 * the lanes below it descending; each lane enters at the end nearest the
 * previous item (alternately forward/back for parallel lanes). Tags are
 * geometric: `lane<j>_a` the path-start end, `lane<j>_b` the path-end
 * end, `lane<j>_v<k>` the interior vertex at path index k.
 */
export function fn_corridorLanes(p_params: {
    path: LatLng[];
    width: number;
    spacing: number;
    from?: LatLng;
    overshoot?: number;
    inset?: number;
    maxItems?: number;
}): { items: { pos: LatLng; tag: string }[]; warnings: string[] } {
    const proj = fn_project(p_params.path[0]);
    const enu = p_params.path.map(proj.toEnu);
    const laneCount = Math.floor(p_params.width / p_params.spacing) + 1;
    const extend = (p_params.overshoot ?? 0) - (p_params.inset ?? 0);

    interface CorridorLane { id: number; pts: Xy[] }
    const lanes: CorridorLane[] = [];
    for (let j = 0; j < laneCount; ++j) {
        const d = (j - (laneCount - 1) / 2) * p_params.spacing;
        const pts = fn_offsetPolylineXy(enu, d);
        if (extend !== 0 && pts.length >= 2) {
            const first = pts[0];
            const next = pts[1];
            const last = pts[pts.length - 1];
            const prev = pts[pts.length - 2];
            const d0 = Math.hypot(next[0] - first[0], next[1] - first[1]);
            const d1 = Math.hypot(last[0] - prev[0], last[1] - prev[1]);
            if (d0 > 1e-9) {
                pts[0] = [first[0] - ((next[0] - first[0]) / d0) * extend, first[1] - ((next[1] - first[1]) / d0) * extend];
            }
            if (d1 > 1e-9) {
                pts[pts.length - 1] = [last[0] + ((last[0] - prev[0]) / d1) * extend, last[1] + ((last[1] - prev[1]) / d1) * extend];
            }
        }
        lanes.push({ id: j, pts });
    }

    // nearest lane first (nearest endpoint), then the lanes above it
    // ascending, then below it descending; direction = nearest end.
    const fromXy = p_params.from === undefined ? null : proj.toEnu(p_params.from);
    let startLane = 0;
    let startDist = Infinity;
    let startForward = true;
    for (let j = 0; j < lanes.length; ++j) {
        const lane = lanes[j];
        if (lane.pts.length === 0) continue;
        if (fromXy === null) {
            startLane = j;
            startDist = 0;
            break;
        }
        const dFirst = Math.hypot(lane.pts[0][0] - fromXy[0], lane.pts[0][1] - fromXy[1]);
        const dLast = Math.hypot(
            lane.pts[lane.pts.length - 1][0] - fromXy[0],
            lane.pts[lane.pts.length - 1][1] - fromXy[1]);
        const d = Math.min(dFirst, dLast);
        if (d < startDist) {
            startDist = d;
            startLane = j;
            startForward = dFirst <= dLast;
        }
    }
    const order = [startLane];
    for (let j = startLane + 1; j < laneCount; ++j) order.push(j);
    for (let j = startLane - 1; j >= 0; --j) order.push(j);

    const tagOf = (lane: CorridorLane, vi: number): string =>
        vi === 0 ? `lane${lane.id}_a`
            : vi === lane.pts.length - 1 ? `lane${lane.id}_b`
                : `lane${lane.id}_v${vi}`;

    const items: { pos: LatLng; tag: string }[] = [];
    let cur = fromXy;
    let first = true;
    for (const j of order) {
        const lane = lanes[j];
        if (lane.pts.length === 0) continue;
        let forward = startForward;
        if (!first && cur !== null && lane.pts.length > 1) {
            const dFirst = Math.hypot(lane.pts[0][0] - cur[0], lane.pts[0][1] - cur[1]);
            const dLast = Math.hypot(lane.pts[lane.pts.length - 1][0] - cur[0], lane.pts[lane.pts.length - 1][1] - cur[1]);
            forward = dFirst <= dLast;
        }
        const viOrder = forward
            ? lane.pts.map((_, i) => i)
            : lane.pts.map((_, i) => lane.pts.length - 1 - i);
        for (const vi of viOrder) {
            items.push({ pos: proj.toLla(lane.pts[vi]), tag: tagOf(lane, vi) });
        }
        const lastPt = lane.pts[viOrder[viOrder.length - 1]];
        cur = lastPt;
        first = false;
    }
    if (p_params.maxItems !== undefined && items.length > p_params.maxItems) {
        throw new Error(`corridorLanes: more than ${p_params.maxItems} items`);
    }
    return { items, warnings: [] };
}
