/**
 * TASK-P4A-12 — operation fences (op.fences) pure helpers.
 *
 * OpFence: {id, shape:'polygon'|'circle'|'line',
 *           points:[[lat,lng],...] (polygon/line) | center:[lat,lng]+radius_m (circle),
 *           keep:'inside'|'outside', hard:bool, max_dist_m?, roles?}
 * `roles` absent = every flying role. fn_opFenceFromShape converts a
 * geoman-drawn map shape (with m_geofenceInfo filled by the fence shape
 * control) into an OpFence; fn_opFenceAppliesToRole is the roles filter
 * the deploy dialog counts with. No map/session imports — Jest-friendly.
 */

const RE_ID = /^[a-z][a-z0-9_]*$/;

/** a fence name sanitized to the stepId shape (lower, _ for the rest) */
export function fn_sanitizeOpFenceId(p_name) {
    let v_id = String(p_name ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (v_id === '' || !RE_ID.test(v_id)) v_id = 'fence' + (v_id === '' ? '' : '_' + v_id);
    return RE_ID.test(v_id) ? v_id : 'fence';
}

/** lat/lng ring of a polygon or polyline layer as [[lat,lng],...] */
function fn_ringToPoints(p_latlngs) {
    const c_out = [];
    for (const p of (p_latlngs ?? [])) {
        if (typeof p?.lat === 'number' && typeof p?.lng === 'number') c_out.push([p.lat, p.lng]);
    }
    return c_out;
}

/**
 * OpFence built from a drawn map shape, or null when the shape cannot be
 * a fence. Carries keep-inside/outside + hard + max distance from
 * m_geofenceInfo (same fields the v1 fence export reads).
 */
export function fn_opFenceFromShape(p_shape) {
    if (p_shape === null || p_shape === undefined) return null;
    const c_info = p_shape.m_geofenceInfo;
    if (c_info === null || c_info === undefined) return null;
    if (c_info.m_deleted === true) return null;

    const c_fence = {
        id: fn_sanitizeOpFenceId(c_info.m_geoFenceName),
        keep: c_info.m_shouldKeepOutside === true ? 'outside' : 'inside',
        hard: (parseInt(c_info.isHardFence) || 0) !== 0,
    };

    switch (p_shape.pm?.m_shape_type) {
        case 'Polygon':
            {
                // polygon rings: [outer, ...holes] - the outer ring is the fence
                const c_ring = p_shape.getLatLngs()[0];
                c_fence.shape = 'polygon';
                c_fence.points = fn_ringToPoints(c_ring);
            }
            break;

        case 'Rectangle':
            {
                const c_b = p_shape.getBounds();
                c_fence.shape = 'polygon';
                c_fence.points = [
                    [c_b._northEast.lat, c_b._northEast.lng],
                    [c_b._southWest.lat, c_b._northEast.lng],
                    [c_b._southWest.lat, c_b._southWest.lng],
                    [c_b._northEast.lat, c_b._southWest.lng],
                ];
            }
            break;

        case 'Circle':
            {
                const c_center = p_shape.getLatLng();
                c_fence.shape = 'circle';
                c_fence.center = [c_center.lat, c_center.lng];
                c_fence.radius_m = Math.round(p_shape.getRadius());
            }
            break;

        case 'Line':
            c_fence.shape = 'line';
            c_fence.points = fn_ringToPoints(p_shape.getLatLngs());
            break;

        default:
            return null;
    }

    // a circle's m_maximumDistance IS the radius (already radius_m); the
    // linear fence's distance is the keep-away band around the line
    const c_dist = parseFloat(c_info.m_maximumDistance);
    if (c_fence.shape !== 'circle' && Number.isFinite(c_dist) && c_dist > 0) {
        c_fence.max_dist_m = c_dist;
    }

    return c_fence;
}

/**
 * Leaflet path options for an op fence — the single style the workspace
 * map editor projects and a classic shape backing an op fence wears, so
 * both render identically. Color encodes the keep direction (red =
 * keep-out / restricted stay-out, green = keep-in / restricted stay-in),
 * the dash encodes hardness (solid = hard, a breach triggers the
 * geofence handler; dashed = soft, report only). A fence whose keep or
 * hard is still undefined renders solid yellow — the "not configured
 * yet" state (imported/legacy docs).
 */
export function fn_opFencePathStyle(p_fence) {
    const c_defined = (p_fence?.keep === 'inside' || p_fence?.keep === 'outside')
        && typeof p_fence?.hard === 'boolean';
    return {
        color: !c_defined ? '#fbc02d'
            : (p_fence.keep === 'outside' ? '#d32f2f' : '#32CD32'),
        weight: 2,
        dashArray: (!c_defined || p_fence.hard === true) ? null : '6 4',
        fillOpacity: 0.08,
    };
}

/**
 * Does an op fence apply to a role: `roles` absent or empty = every
 * flying role; otherwise the role must be listed.
 */
export function fn_opFenceAppliesToRole(p_fence, p_role) {
    if (p_fence === null || p_fence === undefined) return false;
    if (!Array.isArray(p_fence.roles) || p_fence.roles.length === 0) return true;
    return p_fence.roles.includes(p_role);
}
