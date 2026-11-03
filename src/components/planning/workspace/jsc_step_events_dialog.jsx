/**
 * MP-0413 — ClssStepEventsDialog: the "at this waypoint" popup.
 *
 * The waypoint panel's "At this waypoint…" button opens this dialog so
 * the user picks what should happen at a flight step instead of typing
 * event names. This file carries the 'Do something on this drone'
 * section: rows of {when, action, params} written live to the step's
 * actions[] through p_onChange — each edit is one store commit, so
 * Ctrl+Z walks it back. The action list is the capability registry's
 * actions() filtered by fn_capActionHidden — the same source the
 * pattern panel's lane actions use — with ClssCapParamForm for the
 * action's `with`. 'On arrival' (on:'reached') is hidden where the
 * validator calls it unreliable: nav:'rtl' and nav:'loiter' unlim:true.
 * It never writes 'do' steps — those are an error in a flight mission.
 *
 * Modelled on jsc_condition_dialog.jsx (overlay + card chrome).
 *
 * p_step         — the nav step being edited (live: the parent
 *                  re-renders it from the store after each commit)
 * p_stepId       — step id for the subtitle
 * p_allowReached — false on rtl / unlimited-loiter steps
 * p_actions      — picker: registry.actions() minus hidden namespaces
 * p_registry     — CapRegistry for action specs (param forms)
 * p_focus        — action index to highlight (a panel chip reopens here)
 * p_onChange     — fn(actions|undefined): the next actions[] — undefined
 *                  removes the key; the caller dispatches updateStep
 * p_onClose      — fn() closes the dialog
 */
import React, { useEffect } from 'react';

import i18n from '../../../js/i18n.js';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import * as js_session from '../../../js/state/session.js';
import {
    fn_registryFromStub, fn_registryFromUnitCaps,
} from '../../../js/core/mission/capRegistry';
import { fn_capActionHidden } from '../../../js/config/js_siteConfig.js';
import { ClssCapParamForm } from '../v2/jsc_cap_param_form.jsx';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_COLORS = {
    card: '#161d2b', line: 'rgba(255,255,255,0.10)', text: '#e9ecef', muted: '#adb5bd',
    accent: '#74c0fc',
};

/**
 * The role's capability registry, resolved the way the pattern panel
 * does: the first unit bound to the role's merged 1089 view, else the
 * Phase-1 stub (no drone bound → untyped name hints).
 */
export function fn_stepActionRegistry(p_role) {
    const c_bound = (js_opDeploy.fn_binding() ?? {})[p_role] ?? [];
    const c_unit = c_bound.length > 0
        ? js_session.fn_getAndruavUnitList()?.fn_getUnit?.(c_bound[0]) : null;
    const c_caps = c_unit?.m_Capabilities;
    return (c_caps === null || c_caps === undefined)
        ? fn_registryFromStub() : fn_registryFromUnitCaps(c_caps, c_unit.m_unitName);
}

/** the picker list for a registry: every known action minus hidden namespaces. */
export function fn_stepActionList(p_registry) {
    return (p_registry.actions?.() ?? []).filter((a) => !fn_capActionHidden(a));
}

export function ClssStepEventsDialog(p_props) {
    const c_actions = Array.isArray(p_props.p_step?.actions) ? p_props.p_step.actions : [];
    const c_allowReached = p_props.p_allowReached !== false;
    const c_picker = p_props.p_actions ?? [];
    const c_registry = p_props.p_registry ?? fn_registryFromStub();

    useEffect(() => {
        const fn_onKey = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                p_props.p_onClose?.();
            }
        };
        window.addEventListener('keydown', fn_onKey);
        return () => window.removeEventListener('keydown', fn_onKey);
    }, [p_props]);

    /** the next actions[] — an emptied list removes the key entirely. */
    const fn_change = (p_next) => p_props.p_onChange?.(p_next.length > 0 ? p_next : undefined);
    const fn_row = (p_i, p_a) => fn_change(c_actions.map((x, i) => (i === p_i ? p_a : x)));
    const fn_remove = (p_i) => fn_change(c_actions.filter((_x, i) => i !== p_i));
    const fn_add = () => fn_change([...c_actions,
        { on: c_allowReached ? 'reached' : 'start', do: c_picker[0] ?? '' }]);
    /** an emptied `with` drops the key instead of storing {}. */
    const fn_setWith = (p_i, p_w) => {
        const c_a = { ...c_actions[p_i] };
        if (p_w !== undefined && p_w !== null && Object.keys(p_w).length > 0) c_a.with = p_w;
        else delete c_a.with;
        fn_row(p_i, c_a);
    };

    return (
        <div data-role="step-events-dialog" role="dialog" aria-modal="true"
            style={{ position: 'fixed', inset: 0, zIndex: 1060, background: 'rgba(0,0,0,0.5)',
                display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div className="card" style={{ width: '100%', maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto',
                background: C_COLORS.card, color: C_COLORS.text, border: '1px solid ' + C_COLORS.line, fontSize: '13px' }}>
                <div className="card-header" style={{ borderColor: C_COLORS.line }}
                    data-role="step-events-header">
                    <strong>{fn_T('stepEventsTitle', 'At this waypoint')}</strong>
                    <div style={{ color: C_COLORS.muted }}>
                        {fn_T('stepEventsSub', 'what happens at step {{step}}', { step: p_props.p_stepId ?? '' })}
                    </div>
                </div>

                <div className="card-body">
                    <div data-role="step-do-section">
                        <div className="mb-2" style={{ color: C_COLORS.accent }}>
                            {fn_T('stepDoSection', 'Do something on this drone')}
                        </div>
                        {c_actions.length === 0 && (
                            <div className="mb-2" style={{ color: C_COLORS.muted }} data-role="step-do-empty">
                                {fn_T('stepDoEmpty', 'Nothing yet — add an action to make something happen here.')}
                            </div>)}
                        {c_actions.map((p_a, p_i) => {
                            const c_focus = p_props.p_focus === p_i;
                            return (
                                <div key={'sa' + p_i} data-role="step-action-row" data-index={p_i}
                                    data-focus={c_focus ? '1' : undefined}
                                    className="mb-2 p-2 rounded"
                                    style={{ border: '1px solid ' + (c_focus ? C_COLORS.accent : C_COLORS.line) }}>
                                    <div className="d-flex flex-wrap align-items-center gap-1">
                                        <select className="form-select form-select-sm" style={{ width: '150px' }}
                                            data-role={`step-action-when-${p_i}`}
                                            title={fn_T('stepActionWhenTip', 'when the action fires')}
                                            value={p_a.on ?? 'reached'}
                                            onChange={(e) => fn_row(p_i, { ...p_a, on: e.target.value })}>
                                            <option value="start">{fn_T('stepWhenStart', 'on the way here')}</option>
                                            {(c_allowReached || p_a.on === 'reached') && (
                                                <option value="reached">{fn_T('stepWhenReached', 'on arrival')}</option>)}
                                        </select>
                                        <select className="form-select form-select-sm" style={{ width: '200px' }}
                                            data-role={`step-action-do-${p_i}`}
                                            title={fn_T('stepActionDoTip', 'what the drone does')}
                                            value={p_a.do ?? ''}
                                            onChange={(e) => fn_row(p_i, { ...p_a, do: e.target.value })}>
                                            {!c_picker.includes(p_a.do) && (
                                                <option value={p_a.do ?? ''}>{p_a.do || '…'}</option>)}
                                            {c_picker.map((a) => <option key={'o' + a} value={a}>{a}</option>)}
                                        </select>
                                        <button type="button" className="btn btn-sm btn-outline-danger py-0 ms-auto"
                                            data-role={`step-action-remove-${p_i}`}
                                            title={fn_T('stepActionRemoveTip', 'remove this action')}
                                            aria-label={fn_T('stepActionRemoveTip', 'remove this action')}
                                            onClick={() => fn_remove(p_i)}>✕</button>
                                    </div>
                                    <div className="mt-1">
                                        <ClssCapParamForm
                                            p_action={c_registry.action(p_a.do) ?? {}}
                                            p_value={p_a.with}
                                            p_onChange={(p_w) => fn_setWith(p_i, p_w)} />
                                    </div>
                                </div>
                            );
                        })}
                        <button type="button" className="btn btn-outline-info btn-sm"
                            data-role="step-action-add"
                            disabled={c_picker.length === 0}
                            onClick={fn_add}>
                            {fn_T('stepActionAdd', 'Add an action')}</button>
                    </div>
                </div>

                <div className="card-footer d-flex gap-1" style={{ borderColor: C_COLORS.line }}>
                    <button type="button" className="btn btn-info btn-sm ms-auto"
                        data-role="step-events-done" onClick={() => p_props.p_onClose?.()}>
                        {fn_T('stepEventsDone', 'Done')}</button>
                </div>
            </div>
        </div>
    );
}

export default ClssStepEventsDialog;
