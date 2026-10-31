import React from 'react';

/**
 * ClssMicroNudge — a +/- nudge pair for one numeric field (e.g. a
 * coordinate box the map writes back). Buttons fire onNudge(direction)
 * with +1/-1; the owner decides what one step means (1 m, 0.1 deg...).
 *
 * properties:
 *   vertical  - true renders up/down arrows (latitude); false/omitted
 *               renders left/right arrows (longitude)
 *   onNudge(direction)  - +1 or -1 per click
 *   title     - optional tooltip
 *   disabled
 */
export function ClssMicroNudge(p_props) {
    const fn_btn = (p_dir, p_label, p_dirTitle) => (
        <button type="button" className="btn btn-outline-info btn-sm px-1 fw-bold"
            disabled={p_props.disabled === true}
            title={`${p_dirTitle} — ${p_props.title ?? 'nudge'}`}
            onClick={() => { if (p_props.onNudge !== undefined) p_props.onNudge(p_dir); }}>
            {p_label}
        </button>
    );
    return (
        <span className="d-inline-flex gap-0" data-role="mctrl-nudge">
            {p_props.vertical === true
                ? <>{fn_btn(1, '▲ N', 'north')}{fn_btn(-1, '▼ S', 'south')}</>
                : <>{fn_btn(-1, '◀ W', 'west')}{fn_btn(1, '▶ E', 'east')}</>}
        </span>
    );
}
