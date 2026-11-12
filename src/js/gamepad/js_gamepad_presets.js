// WC-0058 - gamepad button-name presets.
//
// The Gamepad API id string identifies the controller model. Each
// preset lists the common button names by index; pads that match no
// preset show 'Button N'. Pure data + lookup - no gamepad objects.

const C_PRESETS = [
    {
        // Xbox 360 / Xbox One / Series pads - the W3C standard mapping
        match: ['xbox', 'xinput'],
        name: 'Xbox',
        buttons: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT',
            'Back', 'Start', 'LS', 'RS', 'DU', 'DD', 'DL', 'DR', 'Guide'],
    },
    {
        // Sony DualShock 4 / DualSense - 'Wireless Controller' ids
        match: ['dualshock', 'dualsense', 'playstation', 'sony', '054c'],
        name: 'PlayStation',
        buttons: ['X', 'O', 'Square', 'Triangle', 'L1', 'R1', 'L2', 'R2',
            'Share', 'Options', 'L3', 'R3', 'DU', 'DD', 'DL', 'DR', 'PS'],
    },
    {
        // Logitech F310/F710 in X-input mode - Xbox-style layout
        match: ['f310', 'f710', 'logitech'],
        name: 'Logitech',
        buttons: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT',
            'Back', 'Start', 'LS', 'RS', 'DU', 'DD', 'DL', 'DR'],
    },
];

/**
 * Finds the preset for a Gamepad API id string. Matching is
 * case-insensitive on the substrings in each preset's match list.
 * Returns the preset object or null.
 */
export function fn_presetForId(p_gamepadId) {
    if (typeof p_gamepadId !== 'string' || p_gamepadId === '') return null;
    const v_lower = p_gamepadId.toLowerCase();
    for (const v_preset of C_PRESETS) {
        for (const v_match of v_preset.match) {
            if (v_lower.indexOf(v_match) !== -1) return v_preset;
        }
    }
    return null;
}

/**
 * The display name of one button: the preset name when the pad is
 * known, else 'Button N'.
 */
export function fn_buttonName(p_gamepadId, p_index) {
    const v_preset = fn_presetForId(p_gamepadId);
    if (v_preset !== null &&
        typeof p_index === 'number' && p_index >= 0 &&
        p_index < v_preset.buttons.length) {
        return v_preset.buttons[p_index];
    }
    return 'Button ' + p_index;
}
