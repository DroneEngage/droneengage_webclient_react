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
