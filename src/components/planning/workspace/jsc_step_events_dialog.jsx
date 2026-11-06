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
 * MP-0414 — the 'Tell other missions or drones' section (present when
 * p_emits is given): the emit steps straight after the nav step shown
 * as removable rows, a picker over the operation's declared events
 * minus module report names (PHASE1_EVENTS + fact event_patterns —
 * a sensor module emits those itself), and an advanced field for any
 * valid dotted name so commands such as gpio.strobe.on still work.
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
 * p_emits        — emit steps after the nav step [{index, event}]
 *                  (undefined hides the whole signals section)
 * p_declaredEvents — declared events offered in the signal picker
 * p_signalFocus  — emit index to highlight (a panel chip reopens here)
 * p_onAddEmit    — fn(eventName): insert an emit step after the nav
 *                  step and declare the event once
 * p_onRemoveEmit — fn(stepIndex): delete that emit step
 * p_onClose      — fn() closes the dialog
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import * as js_session from '../../../js/state/session.js';
import {
    fn_registryFromStub, fn_registryFromUnitCaps,
} from '../../../js/core/mission/capRegistry';
import { PHASE1_EVENT_NAMES } from '../../../js/core/mission/capabilities.stub';
import {
    fn_opListeners, fn_opListenerSelfTrigger,
} from '../../../js/core/mission/graph/opListeners';
import { fn_missionIsSensor } from '../../../js/core/mission/validate';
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

/** a valid event name (operation.v2.schema.json eventName). */
const C_EVENT_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * True when p_name is a module report name — PHASE1_EVENTS such as
 * camera.captured or a name the bound unit's kind:'fact' event
 * patterns resolve (a module emits those; the picker must not offer
 * them as signals). kind:'command' names (gpio.<pin>.<verb>) resolve
 * through registry.command instead and stay offerable.
 */
export function fn_moduleReportEvent(p_name, p_registry) {
    return PHASE1_EVENT_NAMES.has(p_name)
        || p_registry?.event?.(p_name) !== undefined;
}

/**
 * MP-0416 — the role's sensor missions that use namespace p_ns in a
 * `do` step or an on_exit entry (the validator's 'namespace used by
 * flight and sensor missions' warning, mirrored so the popup can name
 * the mission at pick time). Returns the mission ids, in doc order.
 */
export function fn_sensorMissionForNs(p_op, p_role, p_ns) {
    const lib = p_op?.missions?.[p_role] ?? {};
    const out = [];
    for (const [mid, m] of Object.entries(lib)) {
        if (m === null || typeof m !== 'object' || !Array.isArray(m.steps)) continue;
        if (!fn_missionIsSensor(m)) continue;
        const used = m.steps.some((s) => typeof s?.do === 'string'
            && s.do.split('.')[0] === p_ns)
            || (Array.isArray(m.on_exit) && m.on_exit.some((x) => typeof x?.do === 'string'
                && x.do.split('.')[0] === p_ns));
        if (used) out.push(mid);
    }
    return out;
}

export class ClssStepEventsDialog extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            // the new-event name field: open flag and draft
            m_advOpen: false,
            m_adv: '',
            m_guard: null,   // {row, action} — payload-gate explanation
        };
        this.m_onKey = null;
    }

    componentDidMount() {
        const me = this;
        this.m_onKey = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                me.props.p_onClose?.();
            }
        };
        window.addEventListener('keydown', this.m_onKey);
    }

    componentWillUnmount() {
        if (this.m_onKey !== null) {
            window.removeEventListener('keydown', this.m_onKey);
            this.m_onKey = null;
        }
    }

    fn_actions() {
        return Array.isArray(this.props.p_step?.actions) ? this.props.p_step.actions : [];
    }

    fn_holdAnchor() {
        return this.props.p_step?.nav === 'loiter'
            && this.props.p_step?.time !== undefined;
    }

    /** the next actions[] — an emptied list removes the key entirely. */
    fn_change(p_next) {
        this.props.p_onChange?.(p_next.length > 0 ? p_next : undefined);
    }

    fn_row(p_i, p_a) {
        this.fn_change(this.fn_actions().map((x, i) => (i === p_i ? p_a : x)));
    }

    fn_remove(p_i) {
        this.fn_change(this.fn_actions().filter((_x, i) => i !== p_i));
    }

    /* MP-0416 — a payload.* action needs operator approval, and a gated
     * action must sit on a timed hold (nav:'loiter' with `time`). On any
     * other step explain instead of writing what the supervisor refuses. */
    fn_setDo(p_i, p_do) {
        if (p_do.split('.')[0] === 'payload' && !this.fn_holdAnchor()) {
            this.setState({ m_guard: { row: p_i, action: p_do } });
            return;                              // the select snaps back — nothing written
        }
        const c_actions = this.fn_actions();
        this.setState({ m_guard: null });
        this.fn_row(p_i, { ...c_actions[p_i], do: p_do });
    }

    /* DE-0076 — the Add button gets the same payload guard as the
     * select: a payload.* first choice on a non-hold step explains
     * instead of writing what the supervisor refuses. */
    fn_add() {
        const c_picker = this.props.p_actions ?? [];
        const c_allowReached = this.props.p_allowReached !== false;
        const c_laneMode = this.props.p_laneMode === true;
        const c_do = c_picker[0] ?? '';
        if (c_do.split('.')[0] === 'payload' && !this.fn_holdAnchor()) {
            this.setState({ m_guard: { row: 'add', action: c_do } });
            return;
        }
        this.setState({ m_guard: null });
        this.fn_change([...this.fn_actions(),
            { on: (c_allowReached || c_laneMode) ? 'reached' : 'start', do: c_do }]);
    }

    /** an emptied `with` drops the key instead of storing {}. */
    fn_setWith(p_i, p_w) {
        const c_actions = this.fn_actions();
        const c_a = { ...c_actions[p_i] };
        if (p_w !== undefined && p_w !== null && Object.keys(p_w).length > 0) c_a.with = p_w;
        else delete c_a.with;
        this.fn_row(p_i, c_a);
    }

    /* signals — emits only render when the host passes p_emits */
    fn_addEmit(p_event) {
        const c_event = (p_event ?? '').trim();
        if (c_event === '') return;
        this.props.p_onAddEmit?.(c_event);
        this.setState({ m_adv: '', m_advOpen: false });
    }

    /** the one Add: opens the name field, then adds the typed event;
     *  an empty open field folds away again. */
    fn_onAdd() {
        const c_advTrim = this.state.m_adv.trim().toLowerCase();
        if (!this.state.m_advOpen) this.setState({ m_advOpen: true });
        else if (c_advTrim === '') this.setState({ m_advOpen: false });
        else this.fn_addEmit(c_advTrim);
    }

    render() {
        const p_props = this.props;
        const { m_advOpen, m_adv, m_guard } = this.state;
        const c_actions = this.fn_actions();
        const c_allowReached = p_props.p_allowReached !== false;
        /* MP-0417 — lane mode (survey/corridor start|end): every row is
         * 'reached' (the when select is hidden) and the list is capped. */
        const c_laneMode = p_props.p_laneMode === true;
        const c_maxActions = c_laneMode ? (p_props.p_maxActions ?? 4)
            : (p_props.p_maxActions ?? Infinity);
        const c_picker = p_props.p_actions ?? [];
        const c_registry = p_props.p_registry ?? fn_registryFromStub();
        const c_emits = p_props.p_emits;
        const c_declared = p_props.p_declaredEvents ?? [];
        /* MP-0415 — event name -> the missions waiting on it (recomputed
         * when the op changes, so edits elsewhere update the lines). */
        const c_listeners = fn_opListeners(p_props.p_op);
        const c_holdAnchor = this.fn_holdAnchor();
        const c_advTrim = m_adv.trim().toLowerCase();
        const c_advOk = c_advTrim !== '' && C_EVENT_RE.test(c_advTrim);

        return (
            <div data-role="step-events-dialog" role="dialog" aria-modal="true"
                style={{ position: 'fixed', inset: 0, zIndex: 1060, background: 'rgba(0,0,0,0.5)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div className="card" style={{ width: '100%', maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto',
                    background: C_COLORS.card, color: C_COLORS.text, border: '1px solid ' + C_COLORS.line, fontSize: '13px' }}>
                    <div className="card-header" style={{ borderColor: C_COLORS.line }}
                        data-role="step-events-header">
                        <strong>{p_props.p_title ?? fn_T('stepEventsTitle', 'At this waypoint')}</strong>
                        {p_props.p_title === undefined && (
                            <div style={{ color: C_COLORS.muted }}>
                                {fn_T('stepEventsSub', 'what happens at step {{step}}', { step: p_props.p_stepId ?? '' })}
                            </div>)}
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
                                const c_ns = (p_a.do ?? '').split('.')[0];
                                const c_sensorHits = fn_sensorMissionForNs(
                                    p_props.p_op, p_props.p_role, c_ns);
                                const c_payloadHere = c_ns === 'payload' && !c_holdAnchor;
                                return (
                                    <div key={'sa' + p_i} data-role="step-action-row" data-index={p_i}
                                        data-focus={c_focus ? '1' : undefined}
                                        className="mb-2 p-2 rounded"
                                        style={{ border: '1px solid ' + (c_focus ? C_COLORS.accent : C_COLORS.line) }}>
                                        <div className="d-flex flex-wrap align-items-center gap-1">
                                            {c_laneMode
                                                ? <span data-role={`step-action-when-${p_i}`}
                                                    className="text-muted" style={{ minWidth: '90px' }}>
                                                    {fn_T('stepWhenReached', 'on arrival')}</span>
                                                : <select className="form-select form-select-sm" style={{ width: '150px' }}
                                                    data-role={`step-action-when-${p_i}`}
                                                    title={fn_T('stepActionWhenTip', 'when the action fires')}
                                                    value={p_a.on ?? 'reached'}
                                                    onChange={(e) => this.fn_row(p_i, { ...p_a, on: e.target.value })}>
                                                    <option value="start">{fn_T('stepWhenStart', 'on the way here')}</option>
                                                    {(c_allowReached || p_a.on === 'reached') && (
                                                        <option value="reached">{fn_T('stepWhenReached', 'on arrival')}</option>)}
                                                </select>}
                                            <select className="form-select form-select-sm" style={{ width: '200px' }}
                                                data-role={`step-action-do-${p_i}`}
                                                title={fn_T('stepActionDoTip', 'what the drone does')}
                                                value={p_a.do ?? ''}
                                                onChange={(e) => this.fn_setDo(p_i, e.target.value)}>
                                                {!c_picker.includes(p_a.do) && (
                                                    <option value={p_a.do ?? ''}>{p_a.do || '…'}</option>)}
                                                {c_picker.map((a) => <option key={'o' + a} value={a}>{a}</option>)}
                                            </select>
                                            <button type="button" className="btn btn-sm btn-outline-danger py-0 ms-auto"
                                                data-role={`step-action-remove-${p_i}`}
                                                title={fn_T('stepActionRemoveTip', 'remove this action')}
                                                aria-label={fn_T('stepActionRemoveTip', 'remove this action')}
                                                onClick={() => this.fn_remove(p_i)}>✕</button>
                                        </div>
                                        <div className="mt-1">
                                            <ClssCapParamForm
                                                p_action={c_registry.action(p_a.do) ?? {}}
                                                p_value={p_a.with}
                                                p_onChange={(p_w) => this.fn_setWith(p_i, p_w)} />
                                        </div>
                                        {m_guard !== null && m_guard.row === p_i && (
                                            <div className="mt-1" style={{ color: '#ffd43b', fontSize: '12px' }}
                                                data-role={`step-action-payload-warn-${p_i}`}>
                                                {fn_T('stepPayloadHold', "'{{action}}' needs operator approval — an approval-gated action can only sit on a timed hold (a loiter step with a time).", { action: m_guard.action })}
                                            </div>)}
                                        {c_payloadHere && m_guard === null && (
                                            <div className="mt-1" style={{ color: '#ffd43b', fontSize: '12px' }}
                                                data-role={`step-action-payload-note-${p_i}`}>
                                                {fn_T('stepPayloadHold', "'{{action}}' needs operator approval — an approval-gated action can only sit on a timed hold (a loiter step with a time).", { action: p_a.do })}
                                            </div>)}
                                        {c_sensorHits.length > 0 && (
                                            <div className="mt-1" style={{ color: '#ffd43b', fontSize: '12px' }}
                                                data-role={`step-action-ns-warn-${p_i}`}>
                                                {fn_T('stepNsSensorWarn', "'{{ns}}' is also used by the sensor mission {{mission}} — the flight action wins.", { ns: c_ns, mission: c_sensorHits.join(', ') })}
                                            </div>)}
                                    </div>
                                );
                            })}
                            <button type="button" className="btn btn-outline-info btn-sm"
                                data-role="step-action-add"
                                disabled={c_picker.length === 0 || c_actions.length >= c_maxActions}
                                onClick={() => this.fn_add()}>
                                {fn_T('stepActionAdd', 'Add an action')}</button>
                            {m_guard !== null && m_guard.row === 'add' && (
                                <div className="mt-1" style={{ color: '#ffd43b', fontSize: '12px' }}
                                    data-role="step-action-payload-warn-add">
                                    {fn_T('stepPayloadHold', "'{{action}}' needs operator approval — an approval-gated action can only sit on a timed hold (a loiter step with a time).", { action: m_guard.action })}
                                </div>)}
                        </div>

                        {c_emits !== undefined && (
                        <div data-role="step-signals-section" className="mt-3">
                            <div className="mb-2" style={{ color: C_COLORS.accent }}>
                                {fn_T('stepTellSection', 'Tell other missions or drones')}
                            </div>
                            {c_emits.length === 0 && (
                                <div className="mb-2" style={{ color: C_COLORS.muted }} data-role="step-signals-empty">
                                    {fn_T('stepTellEmpty', 'No signals yet — missions and drones react to events this step fires.')}
                                </div>)}
                            {c_emits.map((p_e, p_i) => {
                                const c_focus = p_props.p_signalFocus === p_i;
                                return (
                                    <div key={'sg' + p_i} data-role="step-signal-row" data-index={p_i}
                                        data-focus={c_focus ? '1' : undefined}
                                        className="d-flex align-items-center gap-1 mb-1 p-1 rounded"
                                        style={{ border: '1px solid ' + (c_focus ? C_COLORS.accent : C_COLORS.line) }}>
                                        <span style={{ fontFamily: 'monospace' }}>{p_e.event}</span>
                                        <button type="button" className="btn btn-sm btn-outline-danger py-0 ms-auto"
                                            data-role={`step-signal-remove-${p_i}`}
                                            title={fn_T('stepSignalRemoveTip', 'stop emitting this event here')}
                                            aria-label={fn_T('stepSignalRemoveTip', 'stop emitting this event here')}
                                            onClick={() => p_props.p_onRemoveEmit?.(p_e.index)}>✕</button>
                                    </div>
                                );
                            })}
                            {c_emits.map((p_e, p_i) => {
                                const c_ls = c_listeners[p_e.event] ?? [];
                                const c_isCmd = c_registry.command?.(p_e.event) !== undefined;
                                return (
                                    <div key={'sl' + p_i} data-role={`step-signal-listeners-${p_i}`}
                                        className="mb-2 ms-1" style={{ fontSize: '12px' }}>
                                        {c_ls.length === 0 && !c_isCmd && (
                                            <span style={{ color: '#ffd43b' }} data-role="step-signal-nolistener">
                                                {fn_T('stepSignalNoListener', '⚠ nothing waits for this signal')}
                                            </span>)}
                                        {c_ls.length === 0 && c_isCmd && (
                                            <span style={{ color: C_COLORS.muted }} data-role="step-signal-cmd">
                                                {fn_T('stepSignalIsCommand', 'a module command — it runs on the drone itself')}
                                            </span>)}
                                        {c_ls.map((l, li) => (
                                            <span key={'ls' + li} data-role="step-signal-listener"
                                                className="me-2" style={{ color: C_COLORS.muted }}>
                                                {l.label}
                                                {fn_opListenerSelfTrigger(p_props.p_op, l, p_e.event) && (
                                                    <span data-role="step-signal-selftrigger" style={{ color: '#ffd43b' }}
                                                        title={fn_T('stepSignalSelfTrigger', 'this gate waits for the event that started its mission — it never releases')}>
                                                        {' ⚠'}</span>)}
                                            </span>))}
                                    </div>
                                );
                            })}
                            <div className="d-flex align-items-center gap-1">
                                <select className="form-select form-select-sm" style={{ width: '220px' }}
                                    data-role="step-signal-pick" value=""
                                    title={fn_T('stepSignalPickTip', 'events this operation already declares')}
                                    onChange={(e) => this.fn_addEmit(e.target.value)}>
                                    <option value="">{fn_T('stepSignalPick', 'pick a declared event…')}</option>
                                    {c_declared.map((n) => <option key={'ev' + n} value={n}>{n}</option>)}
                                </select>
                                {m_advOpen && (
                                    <input type="text" className="form-control form-control-sm" style={{ width: '200px' }}
                                        data-role="step-signal-advanced" autoFocus
                                        placeholder={fn_T('stepSignalAdvancedPh', 'any dotted name')}
                                        title={fn_T('stepSignalAdvancedTip', 'a declared event or a new dotted name such as gpio.strobe.on')}
                                        value={m_adv}
                                        onChange={(e) => this.setState({ m_adv: e.target.value })}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter' && c_advOk) this.fn_addEmit(c_advTrim);
                                            else if (e.key === 'Escape') {
                                                e.stopPropagation();
                                                this.setState({ m_adv: '', m_advOpen: false });
                                            }
                                        }} />)}
                                <button type="button" className="btn btn-outline-info btn-sm"
                                    data-role="step-signal-add" disabled={c_advTrim !== '' && !c_advOk}
                                    title={fn_T('stepSignalAdvancedTip', 'a declared event or a new dotted name such as gpio.strobe.on')}
                                    onClick={() => this.fn_onAdd()}>
                                    {fn_T('stepSignalAdd', 'Add')}</button>
                            </div>
                            {m_advOpen && c_advTrim !== '' && !c_advOk && (
                                <div className="mt-1" style={{ color: '#ff6b6b', fontSize: '12px' }}
                                    data-role="step-signal-advanced-err">
                                    {fn_T('stepSignalNameErr', 'use a dotted name such as area.scan_done')}
                                </div>)}
                        </div>)}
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
}

export default ClssStepEventsDialog;
