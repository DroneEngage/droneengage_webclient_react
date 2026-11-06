/**
 * MP-0380 — the Map tab's editor for the selected waypoint: position,
 * altitude, frame and delete. Each change is one store action through
 * js_opMapEditor.fn_dispatchOp, so a refusal lands in the diag line and
 * Ctrl+Z undoes it.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { fn_mapNewStepId, fn_mapStepEmits, fn_opWithDetached, CONST_DETACHED_ROLE } from '../../../js/core/mission/workspace/mapProjection';
import { ClssMicroNudge } from '../../micro_gadgets/jsc_mctrl_nudge.jsx';
import {
    ClssStepEventsDialog, fn_moduleReportEvent, fn_stepActionList, fn_stepActionRegistry,
} from './jsc_step_events_dialog.jsx';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_FRAMES = ['rel', 'abs', 'terrain'];
/** metres per degree of latitude (longitude divides by cos(lat)). */
const C_M_PER_DEG = 111320;

/** a number field that commits on blur or Enter; a blank or unchanged value does nothing. */
class ClssStepNumber extends React.Component {
    fn_commit(p_el) {
        const { p_value, p_onCommit } = this.props;
        const c_v = parseFloat(p_el.value);
        if (!Number.isFinite(c_v) || c_v === p_value) {
            p_el.value = p_value ?? '';
            return;
        }
        p_onCommit(c_v);
    }

    render() {
        const { p_role, p_value, p_title, p_step } = this.props;
        return (
            <input type="number" step={p_step} data-role={p_role} title={p_title}
                key={`${p_role}:${p_value}`} defaultValue={p_value ?? ''}
                className="form-control form-control-sm"
                onBlur={(e) => this.fn_commit(e.target)}
                onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }} />
        );
    }
}

export class ClssMapStepPanel extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            // null | {focus: number|null} — the "At this waypoint…" popup
            // and the action row a chip asked it to highlight (MP-0413)
            m_dialog: null,
        };
    }

    fn_sel() {
        return this.props.p_state.selection ?? {};
    }

    /** the selected step plus its index — null while nothing editable is picked. */
    fn_step() {
        const p_state = this.props.p_state;
        const c_sel = this.fn_sel();
        // the merged view only reads — dispatches below still write through
        // the store, so a detached step never lands in the document
        const c_steps = fn_opWithDetached(p_state.op, p_state.detached)
            ?.missions?.[c_sel.role]?.[c_sel.mission]?.steps;
        if (!Array.isArray(c_steps) || c_sel.step === undefined) return null;
        const c_index = c_steps.findIndex((s) => s?.id === c_sel.step);
        const c_step = c_steps[c_index];
        if (c_step === undefined || typeof c_step.nav !== 'string') return null;
        return { c_steps, c_index, c_step };
    }

    fn_patch(p_index, p_patch) {
        const c_sel = this.fn_sel();
        js_opMapEditor.fn_dispatchOp({
            type: 'updateStep', role: c_sel.role, mission: c_sel.mission,
            index: p_index, patch: p_patch,
        });
    }

    fn_delete(c_index) {
        const c_sel = this.fn_sel();
        const c_res = js_opMapEditor.fn_dispatchOp({
            type: 'deleteStep', role: c_sel.role, mission: c_sel.mission, index: c_index,
        });
        if (c_res?.ok === true) {
            js_opMapEditor.fn_dispatchOp({
                type: 'select', selection: { role: c_sel.role, mission: c_sel.mission },
            });
        }
    }

    fn_setPos(c_index, c_pos, p_i, p_v) {
        const c_next = [...c_pos];
        c_next[p_i] = p_v;
        this.fn_patch(c_index, { pos: c_next });
    }

    // 7 decimals is about 1 cm: enough to keep a nudge exact, and the field stays readable
    fn_nudge(c_index, c_pos, p_i, p_degPerM, p_dir) {
        this.fn_setPos(c_index, c_pos, p_i,
            Number((c_pos[p_i] + p_dir * p_degPerM).toFixed(7)));
    }

    /** insert an emit step after the nav step, declaring the event once —
     *  one commit so the declaration and the step undo together. */
    fn_addEmit(p_event, c_steps, c_index, c_emits) {
        const p_state = this.props.p_state;
        const c_sel = this.fn_sel();
        const c_event = (p_event ?? '').trim();
        if (c_event === '') return;
        if (c_sel.role === CONST_DETACHED_ROLE) {
            // a draft mission: the step goes to the detached bucket, the
            // event to the document so the picker offers it (two undos)
            const c_mission = js_opStore.fn_getSnapshot().detached?.[c_sel.mission];
            if (p_state.op !== null && p_state.op.events?.[c_event] === undefined
                && !/^v1\.\d+$/.test(c_event)) {
                js_opMapEditor.fn_dispatchOp({ type: 'setEvent', name: c_event, changes: {} });
            }
            js_opMapEditor.fn_dispatchOp({
                type: 'addStep', role: c_sel.role, mission: c_sel.mission,
                index: c_index + 1 + c_emits.length,
                step: { id: fn_mapNewStepId(c_mission, 'emit'), emit: c_event },
            });
            return;
        }
        const c_mission = p_state.op.missions[c_sel.role][c_sel.mission];
        const c_stepsNext = [...c_steps];
        c_stepsNext.splice(c_index + 1 + c_emits.length, 0,
            { id: fn_mapNewStepId(c_mission, 'emit'), emit: c_event });
        const c_declare = p_state.op.events?.[c_event] === undefined
            && !/^v1\.\d+$/.test(c_event);
        js_opMapEditor.fn_dispatchOp({
            type: 'commit',
            op: {
                ...p_state.op,
                ...(c_declare ? { events: { ...(p_state.op.events ?? {}), [c_event]: {} } } : {}),
                missions: {
                    ...p_state.op.missions,
                    [c_sel.role]: {
                        ...p_state.op.missions[c_sel.role],
                        [c_sel.mission]: { ...c_mission, steps: c_stepsNext },
                    },
                },
            },
        });
    }

    fn_removeEmit(p_index2) {
        const c_sel = this.fn_sel();
        js_opMapEditor.fn_dispatchOp({
            type: 'deleteStep', role: c_sel.role, mission: c_sel.mission, index: p_index2,
        });
    }

    render() {
        const p_state = this.props.p_state;
        const { m_dialog } = this.state;
        const c_sel = this.fn_sel();
        const c_picked = this.fn_step();
        if (c_picked === null) return null;
        const { c_steps, c_index, c_step } = c_picked;

        const c_pos = Array.isArray(c_step.pos) ? c_step.pos : null;
        const c_isTakeoff = c_step.nav === 'takeoff';
        const c_altEditable = c_isTakeoff
            || (c_pos !== null && c_step.nav !== 'land' && c_step.nav !== 'rtl');
        const c_alt = c_isTakeoff ? c_step.alt : c_pos?.[2];

        /* MP-0413 — step actions: 'on arrival' is a validator error on rtl
         * and on an unlimited loiter, so the popup hides the option there. */
        const c_allowReached = !(c_step.nav === 'rtl'
            || (c_step.nav === 'loiter' && c_step.unlim === true));
        const c_stepActions = Array.isArray(c_step.actions) ? c_step.actions : [];
        const c_registry = fn_stepActionRegistry(c_sel.role);
        const c_actionPicker = fn_stepActionList(c_registry);

        /* MP-0414 — signals: the emit steps straight after this nav step,
         * edited through the same popup. The picker offers declared events
         * minus module report names (a module emits those itself). */
        const c_emits = fn_mapStepEmits(c_steps, c_index);
        const c_declaredEvents = Object.keys(p_state.op?.events ?? {})
            .filter((n) => !fn_moduleReportEvent(n, c_registry));

        return (
            <div className={this.props.p_embedded === true ? 'ws-mission-editor' : 'ws-section'} data-role="map-step-panel">
                <div className="ws-section-head">
                    {this.props.p_embedded !== true && (<>
                        <strong className="txt-theme-aware" title={`${c_sel.role} › ${c_sel.mission}`}>
                            {c_index + 1}. {c_step.id}</strong>
                        <span className="text-muted">{c_step.nav}</span>
                        <span className="text-muted">{`${c_sel.role} › ${c_sel.mission}`}</span>
                    </>)}
                    {typeof c_step.pos === 'string' && (
                        <span className="text-muted" data-role="map-step-place">{c_step.pos}</span>)}
                    <button type="button" className="btn btn-outline-danger btn-sm ms-auto"
                        data-role="map-step-delete"
                        title={fn_T('mapStepDeleteTip', 'delete this step — Ctrl+Z restores it')}
                        onClick={() => this.fn_delete(c_index)}>
                        <i className="bi bi-trash me-1"></i>{fn_T('mapStepDelete', 'Delete')}</button>
                </div>
                <div className="ws-form">
                    {c_pos !== null && (<>
                        <div className="ws-field">
                            <span className="ws-flabel">{fn_T('mapStepLat', 'lat')}</span>
                            <div className="ws-field-row">
                                <ClssStepNumber p_role="map-step-lat" p_value={c_pos[0]} p_step="any"
                                    p_title={fn_T('mapStepLatTip', 'latitude (deg)')} p_onCommit={(v) => this.fn_setPos(c_index, c_pos, 0, v)} />
                                <ClssMicroNudge vertical title={fn_T('patNudgeTip', 'nudge 1 m')}
                                    onNudge={(d) => this.fn_nudge(c_index, c_pos, 0, 1 / C_M_PER_DEG, d)} />
                            </div>
                        </div>
                        <div className="ws-field">
                            <span className="ws-flabel">{fn_T('mapStepLng', 'lng')}</span>
                            <div className="ws-field-row">
                                <ClssStepNumber p_role="map-step-lng" p_value={c_pos[1]} p_step="any"
                                    p_title={fn_T('mapStepLngTip', 'longitude (deg)')} p_onCommit={(v) => this.fn_setPos(c_index, c_pos, 1, v)} />
                                <ClssMicroNudge title={fn_T('patNudgeTip', 'nudge 1 m')}
                                    onNudge={(d) => this.fn_nudge(c_index, c_pos, 1,
                                        1 / (C_M_PER_DEG * Math.cos(c_pos[0] * Math.PI / 180)), d)} />
                            </div>
                        </div>
                    </>)}
                    {c_altEditable && (
                        <div className="ws-field">
                            <span className="ws-flabel">{fn_T('mapStepAlt', 'alt (m)')}</span>
                            <ClssStepNumber p_role="map-step-alt" p_value={c_alt} p_step="1"
                                p_title={fn_T('mapStepAltTip', 'altitude in metres')}
                                p_onCommit={(v) => (c_isTakeoff ? this.fn_patch(c_index, { alt: v }) : this.fn_setPos(c_index, c_pos, 2, v))} />
                        </div>)}
                    {c_step.nav !== 'rtl' && (
                        <div className="ws-field">
                            <span className="ws-flabel">{fn_T('mapStepFrame', 'Frame')}</span>
                            <select className="form-select form-select-sm"
                                data-role="map-step-frame"
                                title={fn_T('mapStepFrameTip', 'altitude frame: relative to home, absolute, or above terrain')}
                                value={c_step.frame ?? 'rel'}
                                onChange={(e) => this.fn_patch(c_index, { frame: e.target.value })}>
                                {C_FRAMES.map((f) => <option key={'fr' + f} value={f}>{f}</option>)}
                            </select>
                        </div>)}
                    <div className="ws-field">
                        <span className="ws-flabel"
                            title={fn_T('stepEventsFieldTip', 'what happens at this flight step')}>
                            {fn_T('stepEventsField', 'at this step')}</span>
                        <div className="d-flex flex-wrap align-items-center gap-1">
                            <button type="button" className="btn btn-outline-info btn-sm"
                                data-role="map-step-events-btn"
                                title={fn_T('stepEventsBtnTip', 'choose what happens at this step')}
                                onClick={() => this.setState({ m_dialog: { focus: null } })}>
                                {fn_T('stepEventsBtn', 'At this waypoint…')}</button>
                            {c_stepActions.map((a, i) => (
                                <button key={'ac' + i} type="button" data-index={i}
                                    className="badge bg-dark border border-secondary"
                                    data-role="map-step-action-chip"
                                    title={fn_T('stepChipTip', 'edit this action')}
                                    onClick={() => this.setState({ m_dialog: { focus: i } })}>
                                    {a?.on === 'reached'
                                        ? fn_T('stepChipReached', 'On arrival: {{do}}', { do: a?.do ?? '' })
                                        : fn_T('stepChipStart', 'On the way: {{do}}', { do: a?.do ?? '' })}
                                </button>))}
                            {c_emits.map((e, i) => (
                                <button key={'sg' + e.index} type="button" data-index={i}
                                    className="badge bg-dark border border-info"
                                    data-role="map-step-signal-chip"
                                    title={fn_T('stepSignalChipTip', 'edit this signal')}
                                    onClick={() => this.setState({ m_dialog: { focus: null, signal: i } })}>
                                    {e.event}
                                </button>))}
                        </div>
                    </div>
                </div>
                {m_dialog !== null && (
                    <ClssStepEventsDialog
                        p_step={c_step}
                        p_stepId={c_step.id}
                        p_role={c_sel.role}
                        p_allowReached={c_allowReached}
                        p_actions={c_actionPicker}
                        p_registry={c_registry}
                        p_focus={m_dialog.focus}
                        p_onChange={(p_next) => this.fn_patch(c_index, { actions: p_next })}
                        p_emits={c_emits}
                        p_op={p_state.op}
                        p_declaredEvents={c_declaredEvents}
                        p_signalFocus={m_dialog.signal}
                        p_onAddEmit={(ev) => this.fn_addEmit(ev, c_steps, c_index, c_emits)}
                        p_onRemoveEmit={(i2) => this.fn_removeEmit(i2)}
                        p_onClose={() => this.setState({ m_dialog: null })} />)}
            </div>
        );
    }
}
