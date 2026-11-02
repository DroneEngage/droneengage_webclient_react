/**
 * MP-0398 — the Map tab's Missions section: one collapsed row per mission,
 * with prev/next buttons that walk its nav steps. The waypoint editor opens
 * under the row of the mission it belongs to. Stepping only moves the shared
 * selection, so it adds nothing to the undo trail.
 */
import React, { useEffect, useRef, useState } from 'react';

import i18n from '../../../js/i18n.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { fn_opMissionColor } from '../../../js/core/mission/workspace/mapProjection';
import { ClssMapStepPanel } from './jsc_map_step_panel.jsx';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** the steps a mission can be walked through: nav steps, with their place in the mission. */
function fn_navSteps(p_mission) {
    const c_steps = Array.isArray(p_mission?.steps) ? p_mission.steps : [];
    const c_out = [];
    c_steps.forEach((s, i) => {
        if (typeof s?.nav === 'string') c_out.push({ index: i, id: s.id, nav: s.nav });
    });
    return c_out;
}

/** one row: toggle, prev, the current step, next, then whose mission it is. */
function ClssMissionRow({ p_role, p_mission, p_doc, p_state, p_open, p_onToggle, p_onStep }) {
    const c_sel = p_state.selection ?? {};
    const c_selected = c_sel.role === p_role && c_sel.mission === p_mission;
    const c_nav = fn_navSteps(p_doc);
    const c_at = c_selected ? c_nav.findIndex((s) => s.id === c_sel.step) : -1;
    const c_cur = c_at >= 0 ? c_nav[c_at] : null;
    // nothing selected here: next starts at the first step, prev at the last
    const c_prev = c_at >= 0 ? c_nav[c_at - 1] : c_nav[c_nav.length - 1];
    const c_next = c_at >= 0 ? c_nav[c_at + 1] : c_nav[0];
    const c_showEditor = p_open && c_cur !== null;
    const c_color = fn_opMissionColor(p_state.op, p_role, p_mission);
    return (
        <div data-role="map-mission" data-mission={`${p_role}.${p_mission}`}>
            <div className={'ws-row ws-mission-row' + (c_selected ? ' ws-mission-selected' : '')}
                style={{ borderLeftColor: c_color }}>
                <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware"
                    data-role="mission-toggle" disabled={c_cur === null}
                    aria-expanded={c_showEditor}
                    title={fn_T('mapMissionToggleTip', 'show or hide the waypoint editor')}
                    onClick={p_onToggle}>
                    <i className={'bi ' + (c_showEditor ? 'bi-chevron-down' : 'bi-chevron-right')}></i>
                </button>
                {c_nav.length > 0 && (
                    <button type="button" className="btn btn-outline-info btn-sm"
                        data-role="mission-step-prev" disabled={c_prev === undefined}
                        title={fn_T('mapMissionPrevTip', 'previous waypoint')}
                        onClick={() => p_onStep(c_prev)}>
                        <i className="bi bi-chevron-double-left"></i></button>)}
                <span className="ws-mission-step" data-role="mission-step">
                    {c_cur !== null
                        ? `${c_cur.index + 1}. ${c_cur.id}`
                        : fn_T('mapMissionSteps', '{{n}} steps', { n: c_nav.length })}
                </span>
                {c_nav.length > 0 && (
                    <button type="button" className="btn btn-outline-info btn-sm"
                        data-role="mission-step-next" disabled={c_next === undefined}
                        title={fn_T('mapMissionNextTip', 'next waypoint')}
                        onClick={() => p_onStep(c_next)}>
                        <i className="bi bi-chevron-double-right"></i></button>)}
                {c_cur !== null && <span className="text-muted">{c_cur.nav}</span>}
                <button type="button" className="btn btn-link btn-sm p-0 text-decoration-none txt-theme-aware"
                    data-role="mission-select"
                    title={fn_T('mapMissionSelectTip', 'select this mission: new waypoints go into it')}
                    onClick={() => js_opStore.fn_dispatch({
                        type: 'select', selection: { role: p_role, mission: p_mission },
                    })}>
                    {`${p_role} › ${p_mission}`}</button>
                <label className="ws-mission-color ms-auto" style={{ backgroundColor: c_color }}
                    title={fn_T('mapMissionColorTip', 'mission colour: the line takes this colour, its waypoints the opposite one')}>
                    <i className="bi bi-palette-fill"></i>
                    {/* the picker fires while dragging: one group, so one Ctrl+Z */}
                    <input type="color" className="d-none" data-role="mission-color" value={c_color}
                        onChange={(e) => js_opStore.fn_dispatch({
                            type: 'updateMission', role: p_role, id: p_mission,
                            changes: { color: e.target.value },
                            group: `color:${p_role}.${p_mission}`,
                        })} />
                </label>
            </div>
            {c_showEditor && <ClssMapStepPanel p_state={p_state} p_embedded={true} />}
        </div>
    );
}

export function ClssMapMissionsPanel({ p_state }) {
    const [m_open, setOpen] = useState(() => new Set());
    const m_stepping = useRef(false);
    const c_sel = p_state.selection ?? {};
    const c_selKey = `${c_sel.role}.${c_sel.mission}`;

    // a waypoint picked anywhere else opens its editor; stepping leaves a collapsed row collapsed
    useEffect(() => {
        if (m_stepping.current === true) {
            m_stepping.current = false;
            return;
        }
        if (c_sel.step === undefined) return;
        setOpen((p) => (p.has(c_selKey) ? p : new Set(p).add(c_selKey)));
    }, [c_selKey, c_sel.step]);

    const c_rows = [];
    for (const [c_role, c_lib] of Object.entries(p_state.op?.missions ?? {})) {
        for (const [c_mid, c_doc] of Object.entries(c_lib ?? {})) {
            c_rows.push({ role: c_role, mission: c_mid, doc: c_doc, key: `${c_role}.${c_mid}` });
        }
    }
    if (c_rows.length === 0) return null;

    const fn_toggle = (p_key) => setOpen((p) => {
        const c_next = new Set(p);
        if (c_next.has(p_key)) c_next.delete(p_key); else c_next.add(p_key);
        return c_next;
    });
    const fn_step = (p_row, p_step) => {
        m_stepping.current = true;
        js_opStore.fn_dispatch({
            type: 'select',
            selection: { role: p_row.role, mission: p_row.mission, step: p_step.id },
        });
        js_opMapEditor.fn_showStep(p_row.role, p_row.mission, p_step.index);
    };

    return (
        <div className="ws-section" data-role="map-missions">
            <div className="ws-section-head">
                <strong className="txt-theme-aware">
                    {fn_T('mapMissionSection', 'Missions ({{n}})', { n: c_rows.length })}</strong>
            </div>
            {c_rows.map((r) => (
                <ClssMissionRow key={r.key} p_role={r.role} p_mission={r.mission} p_doc={r.doc}
                    p_state={p_state} p_open={m_open.has(r.key)}
                    p_onToggle={() => fn_toggle(r.key)}
                    p_onStep={(s) => fn_step(r, s)} />))}
        </div>
    );
}
