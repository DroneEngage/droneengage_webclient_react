/** Helpers for the de_ir_camera fusion capability state. */

export function fn_findFusion(p_unit) {
    if (p_unit?.m_IRCamera?.m_fusion) return p_unit.m_IRCamera.m_fusion;
    const states = p_unit?.m_Capabilities?.state;
    if (states) {
        for (const ns of Object.keys(states)) {
            if (states[ns]?.fusion) return states[ns].fusion;
        }
    }
    const caps = p_unit?.m_Capabilities?.caps;
    if (!caps) return null;
    for (const ns of Object.keys(caps)) {
        const fusion = caps[ns]?.advert?.state?.fusion?.default;
        if (fusion) return fusion;
    }
    return null;
}

export function fn_fusionMatchesTrack(p_fusion, p_track) {
    if (!p_fusion || p_fusion.enabled !== true) return false;
    const track_name = String(p_track?.ln || '');
    const fused_stream = String(p_fusion.stream || p_fusion.fused_stream || '');
    return fused_stream !== '' && track_name === fused_stream;
}
