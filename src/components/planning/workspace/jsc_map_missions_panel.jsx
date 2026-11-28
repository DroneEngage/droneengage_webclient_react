/**
 * MP-0398 — the Map tab's Missions section: one collapsed row per mission,
 * with prev/next buttons that walk its nav steps. The waypoint editor opens
 * under the row of the mission it belongs to. Stepping only moves the shared
 * selection, so it adds nothing to the undo trail.
 *
 * The row's role combo re-homes the mission (any declared role, or
 * '(unattached)' — the store's detached bucket of draft paths that live
 * outside the document); the name field renames it. The (+) button adds a
 * detached draft mission — drawn on the map like a role's missions but
 * never saved into the operation.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { js_operation } from '../../../js/plan/js_operation.js';
import { fn_missionIsSensor } from '../../../js/core/mission/validate';
import { fn_opMissionColor, fn_opWithDetached, CONST_DETACHED_ROLE }
    from '../../../js/core/mission/workspace/mapProjection';
import { ClssMapStepPanel } from './jsc_map_step_panel.jsx';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** DE-0058 — nav kind -> bootstrap icon; the takeoff/land pair matches
 *  the flight-control buttons. */
const C_NAV_ICON = {
    takeoff: 'bi-arrow-bar-up', wp: 'bi-geo-alt-fill', loiter: 'bi-arrow-clockwise',
    land: 'bi-arrow-bar-down', rtl: 'bi-arrow-90deg-left', guided: 'bi-dpad',
};

/** the steps a mission can be walked through: nav steps, with their place in the mission. */
function fn_navSteps(p_mission) {
    const c_steps = Array.isArray(p_mission?.steps) ? p_mission.steps : [];
    const c_out = [];
    c_steps.forEach((s, i) => {
        if (typeof s?.nav === 'string') c_out.push({ index: i, id: s.id, nav: s.nav });
    });
    return c_out;
}

/**
 * one row: toggle, prev, the current step, next, then the role combo and
 * the editable mission name. A click on the bare row selects the mission
 * (the combo and the name field bubble to it on purpose — picking a role
 * or renaming is working on that mission).
 */
class ClssMissionRow extends React.Component {
    fn_commitName(p_el) {
        const { p_mission, p_role } = this.props;
        const c_v = p_el.value.trim().toLowerCase();
        p_el.value = p_mission;
        if (c_v === '' || c_v === p_mission) return;
        js_opMapEditor.fn_dispatchOp({
            type: 'updateMission', role: p_role, id: p_mission,
            changes: { name: c_v },
        });
    }

    // one delete for both kinds of row: a draft drops out of the detached
    // bucket, a document mission detaches implicitly and goes through the
    // classic delete (its role goes with it when it was the last mission) —
    // refusals land in the panel's diag line via js_opMapEditor.
    fn_onDelete() {
        const { p_role, p_mission } = this.props;
        if (p_role === CONST_DETACHED_ROLE) {
            fn_do_modal_confirmation(
                fn_T('mapMissionDeleteTitle', 'Delete mission'),
                fn_T('mapMissionDeleteDraft', "Remove draft mission '{{mission}}'?",
                    { mission: p_mission }),
                (p_ok) => {
                    if (p_ok === true) js_opMapEditor.fn_deleteMission(p_role, p_mission);
                },
                'YES', 'bg-warning txt-theme-aware');
            return;
        }
        const c_dropsRole = js_operation.fn_missionList(p_role).length === 1
            && js_operation.fn_roles().length > 1;
        fn_do_modal_confirmation(
            fn_T('mapMissionDeleteTitle', 'Delete mission'),
            fn_T('mapMissionDeleteConfirm', "Delete mission '{{mission}}' from role '{{role}}'?",
                { mission: p_mission, role: p_role })
                + (c_dropsRole
                    ? fn_T('mapMissionDeleteRole', " It is role '{{role}}'s only mission — the role is removed with it.",
                        { role: p_role })
                    : ''),
            (p_ok) => {
                if (p_ok === true) js_opMapEditor.fn_deleteMission(p_role, p_mission);
            },
            'YES', 'bg-warning txt-theme-aware');
    }

    render() {
        const me = this;
        const { p_role, p_mission, p_doc, p_state, p_viewOp, p_roles, p_open, p_onToggle, p_onStep } = this.props;
        const c_sel = p_state.selection ?? {};
        const c_selected = c_sel.role === p_role && c_sel.mission === p_mission;
        const c_nav = fn_navSteps(p_doc);
        const c_at = c_selected ? c_nav.findIndex((s) => s.id === c_sel.step) : -1;
        const c_cur = c_at >= 0 ? c_nav[c_at] : null;
        // nothing selected here: next starts at the first step, prev at the last
        const c_prev = c_at >= 0 ? c_nav[c_at - 1] : c_nav[c_nav.length - 1];
        const c_next = c_at >= 0 ? c_nav[c_at + 1] : c_nav[0];
        const c_showEditor = p_open && c_cur !== null;
        const c_sensor = fn_missionIsSensor(p_doc)
            && Array.isArray(p_doc?.steps) && p_doc.steps.length > 0;
        const c_sensorTip = fn_T('mapMissionSensorNoWpTip', 'sensor mission — no waypoints; edit it in Flow');
        const c_color = fn_opMissionColor(p_viewOp, p_role, p_mission);
        return (
            <div data-role="map-mission" data-mission={`${p_role}.${p_mission}`}>
                <div className={'ws-row ws-mission-row' + (c_selected ? ' ws-mission-selected' : '')}
                    style={{ borderLeftColor: c_color }}
                    role="button" tabIndex={0}
                    onClick={() => js_opStore.fn_dispatch({
                        type: 'select', selection: { role: p_role, mission: p_mission },
                    })}
                    onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key !== 'Enter' && e.key !== ' ') return;
                        js_opStore.fn_dispatch({
                            type: 'select', selection: { role: p_role, mission: p_mission },
                        });
                    }}>
                    <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware"
                        data-role="mission-toggle" disabled={c_cur === null}
                        aria-expanded={c_showEditor}
                        title={fn_T('mapMissionToggleTip', 'show or hide the waypoint editor')}
                        onClick={(e) => { e.stopPropagation(); p_onToggle(); }}>
                        <i className={'bi ' + (c_showEditor ? 'bi-chevron-down' : 'bi-chevron-right')}></i>
                    </button>
                    {/* DE-0058 — prev+next sit together left of the label so
                        a long step id (corridor_1_lane1_b) never moves them */}
                    {c_nav.length > 0 && (
                        <button type="button" className="btn btn-outline-info btn-sm"
                            data-role="mission-step-prev" disabled={c_prev === undefined}
                            title={fn_T('mapMissionPrevTip', 'previous waypoint')}
                            onClick={(e) => { e.stopPropagation(); p_onStep(c_prev); }}>
                            <i className="bi bi-chevron-double-left"></i></button>)}
                    {c_nav.length > 0 && (
                        <button type="button" className="btn btn-outline-info btn-sm"
                            data-role="mission-step-next" disabled={c_next === undefined}
                            title={fn_T('mapMissionNextTip', 'next waypoint')}
                            onClick={(e) => { e.stopPropagation(); p_onStep(c_next); }}>
                            <i className="bi bi-chevron-double-right"></i></button>)}
                    <span className="ws-mission-step" data-role="mission-step">
                        {c_cur !== null
                            ? `${c_cur.index + 1}. ${c_cur.id}`
                            : (c_sensor
                                ? <i data-role="mission-sensor-no-wp" role="img"
                                    className="bi bi-motherboard text-muted"
                                    title={c_sensorTip} aria-label={c_sensorTip}></i>
                                : fn_T('mapMissionSteps', '{{n}} steps', { n: c_nav.length }))}
                    </span>
                    {c_cur !== null && (
                        <i data-role="mission-step-nav" title={c_cur.nav}
                            className={'bi text-muted ' + (C_NAV_ICON[c_cur.nav] ?? 'bi-question')}></i>)}
                    <select className="form-select form-select-sm ws-mission-role ms-auto"
                        data-role="mission-role"
                        title={fn_T('mapMissionRoleTip',
                            "the role this mission flies with — '(unattached)' keeps it a draft path outside the plan")}
                        value={p_role}
                        onChange={(e) => js_opMapEditor.fn_dispatchOp({
                            type: 'moveMissionToRole', role: p_role, id: p_mission,
                            to: e.target.value,
                        })}>
                        {p_roles.map((r) => <option key={'rl' + r} value={r}>{r}</option>)}
                        <option value={CONST_DETACHED_ROLE}>
                            {fn_T('mapMissionUnassigned', '(unattached)')}</option>
                    </select>
                    <input type="text" className="form-control form-control-sm ws-mission-name"
                        data-role="mission-name" key={p_mission} defaultValue={p_mission}
                        title={fn_T('mapMissionNameTip', 'mission name — Enter or click away renames it')}
                        onClick={(e) => e.stopPropagation()}
                        onBlur={(e) => me.fn_commitName(e.target)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') e.target.blur();
                            else if (e.key === 'Escape') { e.target.value = p_mission; e.target.blur(); }
                        }} />
                    <label className="ws-mission-color" style={{ backgroundColor: c_color }}
                        title={fn_T('mapMissionColorTip', 'mission colour: the line takes this colour, its waypoints the opposite one')}>
                        <i className="bi bi-palette-fill"></i>
                        {/* the picker fires while dragging: one group, so one Ctrl+Z */}
                        <input type="color" className="d-none" data-role="mission-color" value={c_color}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => js_opStore.fn_dispatch({
                                type: 'updateMission', role: p_role, id: p_mission,
                                changes: { color: e.target.value },
                                group: `color:${p_role}.${p_mission}`,
                            })} />
                    </label>
                    <button type="button" className="btn btn-outline-danger btn-sm"
                        data-role="mission-delete"
                        title={fn_T('mapMissionDeleteTip', 'delete this mission — an attached mission is detached and removed')}
                        onClick={(e) => { e.stopPropagation(); me.fn_onDelete(); }}>
                        <i className="bi bi-trash"></i></button>
                </div>
                {c_showEditor && <ClssMapStepPanel p_state={p_state} p_embedded={true} />}
            </div>
        );
    }
}

export class ClssMapMissionsPanel extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_open: new Set(),
        };
        this.m_stepping = false;
        this.m_prevSelKey = null;
        this.m_prevSelStep = undefined;
    }

    componentDidUpdate() {
        const p_state = this.props.p_state;
        const c_sel = p_state.selection ?? {};
        const c_selKey = `${c_sel.role}.${c_sel.mission}`;
        // a waypoint picked anywhere else opens its editor; stepping leaves
        // a collapsed row collapsed
        if (c_selKey !== this.m_prevSelKey || c_sel.step !== this.m_prevSelStep) {
            this.m_prevSelKey = c_selKey;
            this.m_prevSelStep = c_sel.step;
            if (this.m_stepping === true) {
                this.m_stepping = false;
            } else if (c_sel.step !== undefined && !this.state.m_open.has(c_selKey)) {
                const c_next = new Set(this.state.m_open);
                c_next.add(c_selKey);
                this.setState({ m_open: c_next });
            }
        }
    }

    fn_toggle(p_key) {
        const c_next = new Set(this.state.m_open);
        if (c_next.has(p_key)) c_next.delete(p_key); else c_next.add(p_key);
        this.setState({ m_open: c_next });
    }

    fn_step(p_row, p_step) {
        this.m_stepping = true;
        js_opStore.fn_dispatch({
            type: 'select',
            selection: { role: p_row.role, mission: p_row.mission, step: p_step.id },
        });
        js_opMapEditor.fn_showStep(p_row.role, p_row.mission, p_step.index);
    }

    fn_addDetached() {
        const p_state = this.props.p_state;
        const c_det = p_state.detached ?? {};
        let c_n = 1;
        while (c_det[`m${c_n}`] !== undefined) c_n += 1;
        const c_id = `m${c_n}`;
        // 'manual' + 'rtl' match the map-drawn mission seed — the draft
        // attaches cleanly once it has at least one step
        js_opMapEditor.fn_dispatchOp({
            type: 'addMission', role: CONST_DETACHED_ROLE, id: c_id,
            mission: { trigger: 'manual', end: 'rtl', steps: [] },
        });
        js_opStore.fn_dispatch({
            type: 'select', selection: { role: CONST_DETACHED_ROLE, mission: c_id },
        });
    }

    render() {
        const me = this;
        const p_state = this.props.p_state;
        const c_rows = [];
        for (const [c_role, c_lib] of Object.entries(p_state.op?.missions ?? {})) {
            for (const [c_mid, c_doc] of Object.entries(c_lib ?? {})) {
                c_rows.push({ role: c_role, mission: c_mid, doc: c_doc, key: `${c_role}.${c_mid}` });
            }
        }
        for (const [c_mid, c_doc] of Object.entries(p_state.detached ?? {})) {
            c_rows.push({
                role: CONST_DETACHED_ROLE, mission: c_mid, doc: c_doc,
                key: `${CONST_DETACHED_ROLE}.${c_mid}`,
            });
        }
        if (p_state.op === null || p_state.op === undefined) return null;
        const c_roles = Object.keys(p_state.op.roles ?? {});
        const c_viewOp = fn_opWithDetached(p_state.op, p_state.detached);

        return (
            <div className="ws-section" data-role="map-missions">
                <div className="ws-section-head">
                    <strong className="txt-theme-aware">
                        {fn_T('mapMissionSection', 'Missions ({{n}})', { n: c_rows.length })}</strong>
                    <button type="button" className="btn btn-outline-success btn-sm py-0 ms-auto"
                        data-role="mission-add-detached"
                        title={fn_T('mapMissionAddTip',
                            'add a mission path attached to nothing — a draft outside the plan')}
                        onClick={() => me.fn_addDetached()}>
                        <i className="bi bi-plus-lg"></i></button>
                </div>
                {c_rows.map((r) => (
                    <ClssMissionRow key={r.key} p_role={r.role} p_mission={r.mission} p_doc={r.doc}
                        p_state={p_state} p_viewOp={c_viewOp} p_roles={c_roles}
                        p_open={me.state.m_open.has(r.key)}
                        p_onToggle={() => me.fn_toggle(r.key)}
                        p_onStep={(s) => me.fn_step(r, s)} />))}
            </div>
        );
    }
}
