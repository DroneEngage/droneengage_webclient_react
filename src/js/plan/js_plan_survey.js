/***************************************************
 * Survey (zigzag / lawnmower) waypoint generator.
 *
 * Pure geometry, no map or mission dependencies, so it can be unit tested
 * and reused by any planner UI. The border polygon is projected onto a local
 * flat plane (metres, equirectangular around its centroid - accurate enough
 * for survey areas of a few km), swept with parallel lines, and the line
 * segments inside the border are chained into a back-and-forth path.
 *
 * Concave borders are supported: a sweep line that crosses the border more
 * than twice yields several segments, all flown in sweep order.
 *****************************************************/

const CONST_EARTH_RADIUS = 6378137.0;
const CONST_DEG = Math.PI / 180.0;

export const CONST_SURVEY_MAX_WAYPOINTS = 500;

export const CONST_SURVEY_DEFAULT_PARAMS = Object.freeze({
    alt: 30,                // metres
    frameType: 3,           // MAV_FRAME_GLOBAL_RELATIVE_ALT
    spacing: 20,            // metres between sweep lines
    angle: 0,               // heading of sweep lines, degrees clockwise from North
    startCorner: 0,         // 0..3, see fn_generateZigzag
    inset: 0,               // metres to stay inside the border at line ends
    overshoot: 0,           // metres to fly past the border at line ends (turn room)
    speedRequired: false,
    speed: 5,               // m/s
});

function fn_toNumber(p_value, p_default) {
    const v = parseFloat(p_value);
    return Number.isFinite(v) ? v : p_default;
}

/**
 * Normalise user-entered params (strings from inputs) into numbers with
 * defaults, so the generator never sees NaN.
 */
export function fn_normalizeSurveyParams(p_params) {
    const d = CONST_SURVEY_DEFAULT_PARAMS;
    const p = p_params || {};
    let v_angle = fn_toNumber(p.angle, d.angle) % 360;
    if (v_angle < 0) v_angle += 360;
    const v_corner = parseInt(p.startCorner, 10);
    const v_frame = parseInt(p.frameType, 10);
    return {
        alt: fn_toNumber(p.alt, d.alt),
        frameType: Number.isFinite(v_frame) ? v_frame : d.frameType,
        spacing: Math.max(0, fn_toNumber(p.spacing, d.spacing)),
        angle: v_angle,
        startCorner: (v_corner >= 0 && v_corner <= 3) ? v_corner : d.startCorner,
        inset: Math.max(0, fn_toNumber(p.inset, d.inset)),
        overshoot: Math.max(0, fn_toNumber(p.overshoot, d.overshoot)),
        speedRequired: p.speedRequired === true,
        speed: Math.max(0, fn_toNumber(p.speed, d.speed)),
    };
}

function fn_ringFromLatLngs(p_latlngs) {
    const v_ring = [];
    for (const p of p_latlngs || []) {
        if (p == null) continue;
        const lat = Array.isArray(p) ? p[0] : p.lat;
        const lng = Array.isArray(p) ? p[1] : p.lng;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        v_ring.push({ lat, lng });
    }
    // drop an explicit closing vertex
    if (v_ring.length > 1) {
        const a = v_ring[0], b = v_ring[v_ring.length - 1];
        if (a.lat === b.lat && a.lng === b.lng) v_ring.pop();
    }
    return v_ring;
}

/**
 * Local flat projection around p_origin: x = east metres, y = north metres.
 */
function fn_makeProjection(p_origin) {
    const c_cosLat = Math.cos(p_origin.lat * CONST_DEG);
    return {
        toXY: (p) => ({
            x: (p.lng - p_origin.lng) * CONST_DEG * CONST_EARTH_RADIUS * c_cosLat,
            y: (p.lat - p_origin.lat) * CONST_DEG * CONST_EARTH_RADIUS,
        }),
        toLatLng: (x, y) => ({
            lat: p_origin.lat + (y / CONST_EARTH_RADIUS) / CONST_DEG,
            lng: p_origin.lng + (x / (CONST_EARTH_RADIUS * c_cosLat)) / CONST_DEG,
        }),
    };
}

function fn_centroid(p_ring) {
    let lat = 0, lng = 0;
    for (const p of p_ring) { lat += p.lat; lng += p.lng; }
    return { lat: lat / p_ring.length, lng: lng / p_ring.length };
}

/**
 * Area of the border polygon in square metres (shoelace on the local plane).
 */
export function fn_polygonArea(p_latlngs) {
    const v_ring = fn_ringFromLatLngs(p_latlngs);
    if (v_ring.length < 3) return 0;
    const c_proj = fn_makeProjection(fn_centroid(v_ring));
    const pts = v_ring.map(c_proj.toXY);
    let s = 0;
    for (let i = 0; i < pts.length; ++i) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        s += a.x * b.y - b.x * a.y;
    }
    return Math.abs(s) / 2;
}

/**
 * Heading (degrees clockwise from North, 0..180) of the longest border edge.
 * Sweeping parallel to it usually gives the fewest turns.
 */
export function fn_longestEdgeHeading(p_latlngs) {
    const v_ring = fn_ringFromLatLngs(p_latlngs);
    if (v_ring.length < 2) return 0;
    const c_proj = fn_makeProjection(fn_centroid(v_ring));
    const pts = v_ring.map(c_proj.toXY);
    let v_best = -1, v_heading = 0;
    for (let i = 0; i < pts.length; ++i) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len > v_best) {
            v_best = len;
            v_heading = Math.atan2(dx, dy) / CONST_DEG;
        }
    }
    v_heading = ((v_heading % 180) + 180) % 180;
    return Math.round(v_heading * 10) / 10;
}

/**
 * Great-circle distance in metres.
 */
export function fn_distance(a, b) {
    const dLat = (b.lat - a.lat) * CONST_DEG;
    const dLng = (b.lng - a.lng) * CONST_DEG;
    const s = Math.sin(dLat / 2) ** 2
        + Math.cos(a.lat * CONST_DEG) * Math.cos(b.lat * CONST_DEG) * Math.sin(dLng / 2) ** 2;
    return 2 * CONST_EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(s)));
}

const CONST_COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/**
 * 8-point compass name of p_point as seen from p_from (e.g. 'SW').
 */
export function fn_compassName(p_from, p_point) {
    const dx = (p_point.lng - p_from.lng) * Math.cos(p_from.lat * CONST_DEG);
    const dy = p_point.lat - p_from.lat;
    let v_heading = Math.atan2(dx, dy) / CONST_DEG;
    if (v_heading < 0) v_heading += 360;
    return CONST_COMPASS[Math.round(v_heading / 45) % 8];
}

/**
 * Generate a zigzag (lawnmower) path covering the border polygon.
 *
 * @param {Array} p_latlngs border ring: [{lat,lng}] or [[lat,lng]]
 * @param {object} p_params see CONST_SURVEY_DEFAULT_PARAMS. startCorner:
 *        bit 0 flips the direction of the first line, bit 1 starts from
 *        the opposite side of the area - i.e. the four corners.
 * @returns {{points: Array<{lat,lng}>, lineCount: number, distance: number,
 *            area: number, error: (string|null)}}
 */
export function fn_generateZigzag(p_latlngs, p_params) {
    const c_params = fn_normalizeSurveyParams(p_params);
    const v_result = { points: [], lineCount: 0, distance: 0, area: 0, error: null };

    const v_ring = fn_ringFromLatLngs(p_latlngs);
    if (v_ring.length < 3) {
        v_result.error = 'The border needs at least 3 points.';
        return v_result;
    }
    if (!(c_params.spacing >= 1)) {
        v_result.error = 'Line spacing must be at least 1 m.';
        return v_result;
    }

    const c_proj = fn_makeProjection(fn_centroid(v_ring));
    v_result.area = fn_polygonArea(v_ring);

    // Rotate into (u, v): u runs along the sweep lines, v across them.
    const c_th = c_params.angle * CONST_DEG;
    const c_sin = Math.sin(c_th), c_cos = Math.cos(c_th);
    const c_uv = v_ring.map((p) => {
        const { x, y } = c_proj.toXY(p);
        return { u: x * c_sin + y * c_cos, v: -x * c_cos + y * c_sin };
    });
    const fn_toLatLng = (u, v) => c_proj.toLatLng(u * c_sin - v * c_cos, u * c_cos + v * c_sin);

    let v_min = Infinity, v_max = -Infinity;
    for (const p of c_uv) { v_min = Math.min(v_min, p.v); v_max = Math.max(v_max, p.v); }
    const c_span = v_max - v_min;

    // Each line covers spacing/2 on either side, so the outer lines sit
    // about half a spacing inside the border; centre them so both edges
    // get the same margin.
    const c_lineCount = Math.max(1, Math.ceil(c_span / c_params.spacing - 1e-6));
    const c_first = v_min + (c_span - (c_lineCount - 1) * c_params.spacing) / 2;

    const c_ext = c_params.overshoot - c_params.inset;
    const v_lines = [];
    for (let i = 0; i < c_lineCount; ++i) {
        const v = c_first + i * c_params.spacing;
        const v_cross = [];
        for (let k = 0; k < c_uv.length; ++k) {
            const a = c_uv[k], b = c_uv[(k + 1) % c_uv.length];
            // half-open test so a vertex exactly on the line counts once
            if ((a.v <= v && v < b.v) || (b.v <= v && v < a.v)) {
                v_cross.push(a.u + (v - a.v) * (b.u - a.u) / (b.v - a.v));
            }
        }
        v_cross.sort((a, b) => a - b);
        const v_segs = [];
        for (let k = 0; k + 1 < v_cross.length; k += 2) {
            const u1 = v_cross[k] - c_ext, u2 = v_cross[k + 1] + c_ext;
            if (u2 - u1 > 0.01) v_segs.push([u1, u2]);
        }
        if (v_segs.length > 0) v_lines.push({ v, segs: v_segs });
    }

    if ((c_params.startCorner & 2) !== 0) v_lines.reverse();

    const v_points = [];
    let v_ascending = (c_params.startCorner & 1) === 0;
    for (const line of v_lines) {
        const v_segs = v_ascending ? line.segs : line.segs.slice().reverse();
        for (const [u1, u2] of v_segs) {
            if (v_ascending) {
                v_points.push(fn_toLatLng(u1, line.v), fn_toLatLng(u2, line.v));
            } else {
                v_points.push(fn_toLatLng(u2, line.v), fn_toLatLng(u1, line.v));
            }
        }
        v_ascending = !v_ascending;
    }

    for (let i = 1; i < v_points.length; ++i) v_result.distance += fn_distance(v_points[i - 1], v_points[i]);
    v_result.points = v_points;
    v_result.lineCount = v_lines.length;
    if (v_points.length === 0) v_result.error = 'No survey line fits inside the border - reduce spacing or inset.';
    return v_result;
}

/**
 * Approximate a circle as a polygon ring, so circle borders can be surveyed.
 */
export function fn_circleToRing(p_center, p_radius, p_segments = 36) {
    const v_ring = [];
    const c_proj = fn_makeProjection(p_center);
    for (let i = 0; i < p_segments; ++i) {
        const a = (2 * Math.PI * i) / p_segments;
        v_ring.push(c_proj.toLatLng(p_radius * Math.sin(a), p_radius * Math.cos(a)));
    }
    return v_ring;
}
