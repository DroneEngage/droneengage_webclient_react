/**
 * MP-0380 — the Map tab's editor for the selected waypoint: position,
 * altitude, frame and delete. Each change is one store action through
 * js_opMapEditor.fn_dispatchOp, so a refusal lands in the diag line and
 * Ctrl+Z undoes it.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_FRAMES = ['rel', 'abs', 'terrain'];

/** a number field that commits on blur or Enter; a blank or unchanged value does nothing. */
function ClssStepNumber({ p_role, p_value, p_title, p_step, p_onCommit, p_width }) {
    const fn_commit = (p_el) => {
        const c_v = parseFloat(p_el.value);
        if (!Number.isFinite(c_v) || c_v === p_value) {
            p_el.value = p_value ?? '';
            return;
        }
        p_onCommit(c_v);
    };
    return (
        <input type="number" step={p_step} data-role={p_role} title={p_title}
            key={`${p_role}:${p_value}`} defaultValue={p_value ?? ''}
            className="form-control form-control-sm py-0" style={{ width: p_width }}
            onBlur={(e) => fn_commit(e.target)}
            onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }} />
    );
}

export function ClssMapStepPanel({ p_state }) {
    const c_sel = p_state.selection ?? {};
    const c_steps = p_state.op?.missions?.[c_sel.role]?.[c_sel.mission]?.steps;
    if (!Array.isArray(c_steps) || c_sel.step === undefined) return null;
    const c_index = c_steps.findIndex((s) => s?.id === c_sel.step);
    const c_step = c_steps[c_index];
    if (c_step === undefined || typeof c_step.nav !== 'string') return null;

    const fn_patch = (p_patch) => js_opMapEditor.fn_dispatchOp({
        type: 'updateStep', role: c_sel.role, mission: c_sel.mission,
        index: c_index, patch: p_patch,
    });
    const fn_delete = () => {
        const c_res = js_opMapEditor.fn_dispatchOp({
            type: 'deleteStep', role: c_sel.role, mission: c_sel.mission, index: c_index,
        });
        if (c_res?.ok === true) {
            js_opMapEditor.fn_dispatchOp({
                type: 'select', selection: { role: c_sel.role, mission: c_sel.mission },
            });
        }
    };

    const c_pos = Array.isArray(c_step.pos) ? c_step.pos : null;
    const fn_setPos = (p_i, p_v) => {
        const c_next = [...c_pos];
        c_next[p_i] = p_v;
        fn_patch({ pos: c_next });
    };
    const c_isTakeoff = c_step.nav === 'takeoff';
    const c_altEditable = c_isTakeoff
        || (c_pos !== null && c_step.nav !== 'land' && c_step.nav !== 'rtl');
    const c_alt = c_isTakeoff ? c_step.alt : c_pos?.[2];

    return (
        <div className="d-flex flex-wrap align-items-center gap-1 mt-1 border border-secondary rounded p-1"
            data-role="map-step-panel">
            <strong className="txt-theme-aware" title={`${c_sel.role} › ${c_sel.mission}`}>
                {c_index + 1}. {c_step.id}</strong>
            <span className="text-muted">{c_step.nav}</span>
            {typeof c_step.pos === 'string' && (
                <span className="text-muted" data-role="map-step-place">{c_step.pos}</span>)}
            {c_pos !== null && (<>
                <span className="ws-tlabel">{fn_T('mapStepLat', 'lat')}</span>
                <ClssStepNumber p_role="map-step-lat" p_value={c_pos[0]} p_step="any" p_width="110px"
                    p_title={fn_T('mapStepLatTip', 'latitude (deg)')} p_onCommit={(v) => fn_setPos(0, v)} />
                <span className="ws-tlabel">{fn_T('mapStepLng', 'lng')}</span>
                <ClssStepNumber p_role="map-step-lng" p_value={c_pos[1]} p_step="any" p_width="110px"
                    p_title={fn_T('mapStepLngTip', 'longitude (deg)')} p_onCommit={(v) => fn_setPos(1, v)} />
            </>)}
            {c_altEditable && (<>
                <span className="ws-tlabel">{fn_T('mapStepAlt', 'alt (m)')}</span>
                <ClssStepNumber p_role="map-step-alt" p_value={c_alt} p_step="1" p_width="72px"
                    p_title={fn_T('mapStepAltTip', 'altitude in metres')}
                    p_onCommit={(v) => (c_isTakeoff ? fn_patch({ alt: v }) : fn_setPos(2, v))} />
            </>)}
            {c_step.nav !== 'rtl' && (
                <select className="form-select form-select-sm py-0" style={{ width: 'auto' }}
                    data-role="map-step-frame"
                    title={fn_T('mapStepFrameTip', 'altitude frame: relative to home, absolute, or above terrain')}
                    value={c_step.frame ?? 'rel'}
                    onChange={(e) => fn_patch({ frame: e.target.value })}>
                    {C_FRAMES.map((f) => <option key={'fr' + f} value={f}>{f}</option>)}
                </select>)}
            <button type="button" className="btn btn-outline-danger btn-sm py-0 ms-auto"
                data-role="map-step-delete"
                title={fn_T('mapStepDeleteTip', 'delete this step — Ctrl+Z restores it')}
                onClick={fn_delete}>
                {fn_T('mapStepDelete', 'Delete')}</button>
        </div>
    );
}
