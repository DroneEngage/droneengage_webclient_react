/**
 * Capability namespace -> bootstrap-icons glyph. One shared map so every
 * control (deploy wizard requires list, fit-reason chips, capability
 * pickers, ...) renders a namespace with the same icon.
 *
 * Namespaces are the de.cap/1 advert ids (camera, sdr, gpio, ...) found in
 * role.requires and UNIT_CAPABILITIES reports. fn_capNsIcon returns
 * undefined for unmapped ids — callers fall back to the text name.
 */

export const CAP_NS_ICONS = {
    camera: 'bi-camera',
    visual_tracker: 'bi-bounding-box-circles',
    sdr: 'bi-broadcast',
    gpio: 'bi-toggles',
    payload: 'bi-box-seam',
    sound: 'bi-megaphone',
    perceive: 'bi-eye',
    detect: 'bi-qr-code-scan',
    swarm: 'bi-grid-3x3-gap',
    telemetry: 'bi-speedometer2',
    comm: 'bi-wifi',
    p2p: 'bi-arrow-left-right',
    precision_landing: 'bi-bullseye',
    laser: 'bi-lightning',
};

/**
 * bootstrap-icons class ('bi-*') for a capability namespace; undefined
 * when unmapped. Cam-scoped family members resolve through their base
 * namespace ('visual_tracker_cam1' -> visual_tracker).
 */
export const fn_capNsIcon = (p_ns) => {
    if (typeof p_ns !== 'string' || p_ns === '') return undefined;
    const icon = CAP_NS_ICONS[p_ns];
    if (icon !== undefined) return icon;
    const base = p_ns.replace(/_[A-Za-z0-9]+$/, '');
    return base !== p_ns ? CAP_NS_ICONS[base] : undefined;
};
