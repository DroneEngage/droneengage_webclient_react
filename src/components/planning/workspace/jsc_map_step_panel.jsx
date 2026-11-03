/**
 * MP-0380 — the Map tab's editor for the selected waypoint: position,
 * altitude, frame and delete. Each change is one store action through
 * js_opMapEditor.fn_dispatchOp, so a refusal lands in the diag line and
 * Ctrl+Z undoes it.
 */
import React, { useState } from 'react';

import i18n from '../../../js/i18n.js';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { fn_mapNewStepId, fn_mapStepEmits, fn_opWithDetached, CONST_DETACHED_ROLE } from '../../../js/core/mission/workspace/mapProjection';
import { ClssMicroNudge } from '../../micro_gadgets/jsc_mctrl_nudge.jsx';
import { fn_capActionHidden } from '../../../js/config/js_siteConfig.js';
import {
    ClssStepEventsDialog, fn_stepActionList, fn_stepActionRegistry,
} from './jsc_step_events_dialog.jsx';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_FRAMES = ['rel', 'abs', 'terrain'];
/** metres per degree of latitude (longitude divides by cos(lat)). */
const C_M_PER_DEG = 111320;

/** a number field that commits on blur or Enter; a blank or unchanged value does nothing. */
function ClssStepNumber({ p_role, p_value, p_title, p_step, p_onCommit }) {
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
            className="form-control form-control-sm"
            onBlur={(e) => fn_commit(e.target)}
            onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }} />
    );
}

/**
 * The emit steps directly after the waypoint fire when it is reached. Adding
 * one is a single commit, so declaring a new event and inserting its step
 * undo together.
 */
function ClssStepEmits({ p_op, p_role, p_mission, p_index, p_steps }) {
    const [m_name, setName] = useState('');
    const c_emits = fn_mapStepEmits(p_steps, p_index);
    const c_listId = `map-step-events-${p_role}-${p_mission}`;
    const fn_add = () => {
        const c_event = m_name.trim();
        if (c_event === '') return;
        if (p_role === CONST_DETACHED_ROLE) {
            // a draft mission: the step goes to the detached bucket —
            // there is no document to declare an event in
            const c_mission = js_opStore.fn_getSnapshot().detached?.[p_mission];
            const c_res = js_opMapEditor.fn_dispatchOp({
                type: 'addStep', role: p_role, mission: p_mission,
                index: p_index + 1 + c_emits.length,
                step: { id: fn_mapNewStepId(c_mission, 'emit'), emit: c_event },
            });
            if (c_res?.ok === true) setName('');
            return;
        }
        const c_mission = p_op.missions[p_role][p_mission];
        const c_stepsNext = [...p_steps];
        c_stepsNext.splice(p_index + 1 + c_emits.length, 0,
            { id: fn_mapNewStepId(c_mission, 'emit'), emit: c_event });
        const c_declare = p_op.events?.[c_event] === undefined && !/^v1\.\d+$/.test(c_event);
        const c_res = js_opMapEditor.fn_dispatchOp({
            type: 'commit',
            op: {
                ...p_op,
                ...(c_declare ? { events: { ...(p_op.events ?? {}), [c_event]: {} } } : {}),
                missions: {
                    ...p_op.missions,
                    [p_role]: {
                        ...p_op.missions[p_role],
                        [p_mission]: { ...c_mission, steps: c_stepsNext },
                    },
                },
            },
        });
        if (c_res?.ok === true) setName('');
    };
    return (
        <div className="ws-field mt-2" data-role="map-step-emits">
            <span className="ws-flabel"
                title={fn_T('mapStepEmitTip', 'events fired when the drone reaches this waypoint')}>
                {fn_T('mapStepEmit', 'on reached, emit')}</span>
            <div className="d-flex flex-wrap align-items-center gap-1">
            {c_emits.map((e) => (
                <span key={'em' + e.index} data-role="map-step-emit" data-event={e.event}
                    className="badge bg-dark border border-secondary d-inline-flex align-items-center gap-1">
                    {e.event}
                    <button type="button" className="btn btn-link btn-sm p-0 text-danger"
                        data-role="map-step-emit-remove"
                        title={fn_T('mapStepEmitRemoveTip', 'stop emitting this event here')}
                        onClick={() => js_opMapEditor.fn_dispatchOp({
                            type: 'deleteStep', role: p_role, mission: p_mission, index: e.index,
                        })}>×</button>
                </span>))}
            <input type="text" className="form-control form-control-sm" style={{ width: '200px' }}
                data-role="map-step-emit-name" list={c_listId}
                placeholder={fn_T('mapStepEmitName', 'area.event')}
                title={fn_T('mapStepEmitNameTip', 'a declared event, or a new dotted name such as wp2.reached')}
                value={m_name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') fn_add(); }} />
            <datalist id={c_listId}>
                {Object.keys(p_op?.events ?? {}).map((n) => <option key={'ev' + n} value={n} />)}
            </datalist>
            <button type="button" className="btn btn-outline-info btn-sm"
                data-role="map-step-emit-add" disabled={m_name.trim() === ''} onClick={fn_add}>
                {fn_T('mapStepEmitAdd', 'Add')}</button>
            </div>
        </div>
    );
}

export function ClssMapStepPanel({ p_state, p_embedded }) {
    // null | {focus: number|null} — the "At this waypoint…" popup and the
    // action row a chip asked it to highlight (MP-0413)
    const [m_dialog, setDialog] = useState(null);
    const c_sel = p_state.selection ?? {};
    // the merged view only reads — dispatches below still write through
    // the store, so a detached step never lands in the document
    const c_steps = fn_opWithDetached(p_state.op, p_state.detached)
        ?.missions?.[c_sel.role]?.[c_sel.mission]?.steps;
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
    // 7 decimals is about 1 cm: enough to keep a nudge exact, and the field stays readable
    const fn_nudge = (p_i, p_degPerM, p_dir) => fn_setPos(p_i,
        Number((c_pos[p_i] + p_dir * p_degPerM).toFixed(7)));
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

    return (
        <div className={p_embedded === true ? 'ws-mission-editor' : 'ws-section'} data-role="map-step-panel">
            <div className="ws-section-head">
                {p_embedded !== true && (<>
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
                    onClick={fn_delete}>
                    <i className="bi bi-trash me-1"></i>{fn_T('mapStepDelete', 'Delete')}</button>
            </div>
            <div className="ws-form">
                {c_pos !== null && (<>
                    <div className="ws-field">
                        <span className="ws-flabel">{fn_T('mapStepLat', 'lat')}</span>
                        <div className="ws-field-row">
                            <ClssStepNumber p_role="map-step-lat" p_value={c_pos[0]} p_step="any"
                                p_title={fn_T('mapStepLatTip', 'latitude (deg)')} p_onCommit={(v) => fn_setPos(0, v)} />
                            <ClssMicroNudge vertical title={fn_T('patNudgeTip', 'nudge 1 m')}
                                onNudge={(d) => fn_nudge(0, 1 / C_M_PER_DEG, d)} />
                        </div>
                    </div>
                    <div className="ws-field">
                        <span className="ws-flabel">{fn_T('mapStepLng', 'lng')}</span>
                        <div className="ws-field-row">
                            <ClssStepNumber p_role="map-step-lng" p_value={c_pos[1]} p_step="any"
                                p_title={fn_T('mapStepLngTip', 'longitude (deg)')} p_onCommit={(v) => fn_setPos(1, v)} />
                            <ClssMicroNudge title={fn_T('patNudgeTip', 'nudge 1 m')}
                                onNudge={(d) => fn_nudge(1,
                                    1 / (C_M_PER_DEG * Math.cos(c_pos[0] * Math.PI / 180)), d)} />
                        </div>
                    </div>
                </>)}
                {c_altEditable && (
                    <div className="ws-field">
                        <span className="ws-flabel">{fn_T('mapStepAlt', 'alt (m)')}</span>
                        <ClssStepNumber p_role="map-step-alt" p_value={c_alt} p_step="1"
                            p_title={fn_T('mapStepAltTip', 'altitude in metres')}
                            p_onCommit={(v) => (c_isTakeoff ? fn_patch({ alt: v }) : fn_setPos(2, v))} />
                    </div>)}
                {c_step.nav !== 'rtl' && (
                    <div className="ws-field">
                        <span className="ws-flabel">{fn_T('mapStepFrame', 'Frame')}</span>
                        <select className="form-select form-select-sm"
                            data-role="map-step-frame"
                            title={fn_T('mapStepFrameTip', 'altitude frame: relative to home, absolute, or above terrain')}
                            value={c_step.frame ?? 'rel'}
                            onChange={(e) => fn_patch({ frame: e.target.value })}>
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
                            onClick={() => setDialog({ focus: null })}>
                            {fn_T('stepEventsBtn', 'At this waypoint…')}</button>
                        {c_stepActions.map((a, i) => (
                            <button key={'ac' + i} type="button" data-index={i}
                                className="badge bg-dark border border-secondary"
                                data-role="map-step-action-chip"
                                title={fn_T('stepChipTip', 'edit this action')}
                                onClick={() => setDialog({ focus: i })}>
                                {a?.on === 'reached'
                                    ? fn_T('stepChipReached', 'On arrival: {{do}}', { do: a?.do ?? '' })
                                    : fn_T('stepChipStart', 'On the way: {{do}}', { do: a?.do ?? '' })}
                            </button>))}
                    </div>
                </div>
            </div>
            <ClssStepEmits key={`${c_sel.role}.${c_sel.mission}.${c_step.id}`}
                p_op={p_state.op} p_role={c_sel.role} p_mission={c_sel.mission}
                p_index={c_index} p_steps={c_steps} />
            {m_dialog !== null && (
                <ClssStepEventsDialog
                    p_step={c_step}
                    p_stepId={c_step.id}
                    p_allowReached={c_allowReached}
                    p_actions={c_actionPicker}
                    p_registry={c_registry}
                    p_focus={m_dialog.focus}
                    p_onChange={(p_next) => fn_patch({ actions: p_next })}
                    p_onClose={() => setDialog(null)} />)}
        </div>
    );
}
