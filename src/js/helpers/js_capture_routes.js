/**
 * WC-0069 — de_capture route helpers (de_framebus/PROTOCOL.md group A).
 *
 * Pure functions over unit.m_Capabilities so the video control bar can:
 *   - find the de_capture namespace on a unit (its cap_ns, default
 *     'capture' — the advert's module id is 'droneengage_capture'),
 *   - read the channel -> {cam, pol} route table the manager publishes
 *     as module state,
 *   - pick the tracker channel (the follow_stream channel — 'trk' in the
 *     shipped config),
 *   - resolve a video track to the camera name the manager understands
 *     ('<cap_ns>.<key>'), and
 *   - format the camera's human name DroneName.CameraModuleName.CameraName.
 */

export const CONST_CAPTURE_MODULE_NAME = 'de_capture';
export const CONST_CAPTURE_TRACKER_CHANNEL = 'trk';
export const CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM = 1;

/**
 * Same slug rule the de_capture manager applies in cameraByRef:
 * lowercase alnum, every other char -> '_', leading/trailing '_' trimmed.
 * Wire note: the manager accepts '<cap_ns>.<key>', cam_id, key and the
 * slugged entry name as a camera ref.
 */
export function fn_captureSlug(p_name) {
    if (typeof p_name !== 'string' || p_name.length === 0) return '';
    let slug = '';
    for (const c of p_name) {
        slug += (/[a-z0-9]/i.test(c)) ? c.toLowerCase() : '_';
    }
    return slug.replace(/^_+|_+$/g, '');
}

/**
 * The cap_ns whose capability advert belongs to de_capture, else null.
 * caps entries carry {module, advert:{module}} — either names the owner.
 */
export function fn_findCaptureNs(p_unit) {
    const caps = p_unit?.m_Capabilities?.caps;
    if (caps === null || caps === undefined) return null;
    for (const ns of Object.keys(caps)) {
        const entry = caps[ns];
        if (entry === null || entry === undefined) continue;
        if (entry.module === CONST_CAPTURE_MODULE_NAME
            || entry.advert?.module === CONST_CAPTURE_MODULE_NAME) {
            return ns;
        }
    }
    return null;
}

/**
 * The channel -> {cam, pol} route table the manager publishes as
 * module state under the capture namespace.
 */
export function fn_captureRoutes(p_unit, p_ns) {
    const routes = p_unit?.m_Capabilities?.state?.[p_ns]?.routes;
    if (routes === null || routes === undefined || typeof routes !== 'object') return {};
    return routes;
}

/**
 * The channel the tracker consumes: the follow_stream channel (the one
 * CA-0059 moves on a stream announcement). 'trk' wins when several
 * channels follow the stream; a fixed 'trk' is the fallback because a
 * GCS ROUTE may still aim it. null when no usable channel exists.
 */
export function fn_trackerChannel(p_routes) {
    const names = Object.keys(p_routes ?? {});
    const followers = names
        .filter((name) => p_routes[name]?.pol === CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM)
        .sort();
    if (followers.length > 0) {
        return followers.includes(CONST_CAPTURE_TRACKER_CHANNEL)
            ? CONST_CAPTURE_TRACKER_CHANNEL
            : followers[0];
    }
    return names.includes(CONST_CAPTURE_TRACKER_CHANNEL)
        ? CONST_CAPTURE_TRACKER_CHANNEL
        : null;
}

/**
 * The camera '<cap_ns>.<key>' the tracker channel is routed to.
 * '' when the channel is unrouted, null when there is no tracker channel.
 */
export function fn_trackedCamera(p_unit, p_ns) {
    const routes = fn_captureRoutes(p_unit, p_ns);
    const channel = fn_trackerChannel(routes);
    if (channel === null) return null;
    return routes[channel]?.cam ?? '';
}

/**
 * The camera '<cap_ns>.<key>' a video track serves, or null when the
 * track carries no usable name.
 *
 * A track name equal to a channel name resolves to that channel's routed
 * camera (the frame-bus entry was named after its channel). Every other
 * name resolves as '<cap_ns>.<slug(name)>' — the same ref de_camera
 * announces for a direct camera (local_name), which the manager matches
 * against key, cam_id and the slugged entry name.
 */
export function fn_trackCameraName(p_unit, p_ns, p_track) {
    const slug = fn_captureSlug(p_track?.ln);
    if (slug === '') return null;
    const routes = fn_captureRoutes(p_unit, p_ns);
    const routed = routes[slug]?.cam;
    if (typeof routed === 'string' && routed !== '') return routed;
    return p_ns + '.' + slug;
}

export function fn_trackerStreamState(p_unit, p_ns, p_track) {
    const routes = fn_captureRoutes(p_unit, p_ns);
    const channel = fn_trackerChannel(routes);
    if (channel === null) return null;
    const cam_name = fn_trackCameraName(p_unit, p_ns, p_track);
    if (cam_name === null) return null;

    const route = routes[channel] ?? {};
    const tracked_cam = route.cam ?? '';
    const follow_stream = route.pol === CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM;
    const is_routed = tracked_cam !== ''
        && tracked_cam.toLowerCase() === cam_name.toLowerCase();

    return {
        channel,
        cam_name,
        tracked_cam,
        follow_stream,
        fixed: !follow_stream,
        is_routed,
        needs_route: follow_stream && !is_routed,
    };
}

/**
 * The camera's human name for display:
 * DroneName.CameraModuleName.CameraName — never cam_id.
 */
export function fn_captureHumanName(p_unit, p_camName) {
    return (p_unit?.m_unitName ?? '') + '.' + p_camName;
}
