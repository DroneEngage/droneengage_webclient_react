/**
 * SU-05 — sensor-mission step editor for the operation panel.
 *
 * A mission with no nav/set step is a SENSOR mission (SU-01): the
 * supervisor walks its steps on the unit's own cursor — do / gate /
 * branch / emit — and there is no FC plan to draw on the map. This
 * editor replaces the map workflow for those missions (on a static tab
 * always, on a flying tab for its sensor missions).
 *
 * Every edit is committed through js_operation (clone + validate +
 * commit), so a rejected edit leaves the stored op untouched and its
 * error shows in the panel's diag box.
 *
 * props:
 *   p_role      — role library the mission lives in
 *   p_missionId — mission id
 *   p_registry  — the tab's capability registry (do/on_exit pickers)
 *   p_targets   — mission ids of this role (branch then/else)
 */
import React from 'react';
import i18n from '../../../js/i18n.js';
import { js_operation } from '../../../js/plan/js_operation.js';
import { fn_do_modal_alert, fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import { fn_capActionHidden } from '../../../js/config/js_siteConfig.js';
import { fn_registryFromStub, fn_registryEventNames } from '../../../js/core/mission/capRegistry';
import { ClssCapParamForm } from '../v2/jsc_cap_param_form.jsx';
import { ClssEventNameInput } from './jsc_event_name_input.jsx';

const c_inputCls = 'form-control form-control-sm txt-theme-aware bg-dark';
const c_selectCls = 'form-select form-select-sm w-auto txt-theme-aware bg-dark';

function fn_stepKind(p_step) {
    if (p_step.do !== undefined) return 'do';
    if (p_step.gate !== undefined) return 'gate';
    if (p_step.branch !== undefined) return 'branch';
    if (p_step.emit !== undefined) return 'emit';
    return 'nav';
}

export class ClssSensorMissionEditor extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_badJson: -1 };
        this.key = Math.random().toString();
        // the Phase-1 catalog: every known action stays pickable even
        // when the tab's bound unit doesn't advertise it (role-first
        // design — the status/validator flags a missing capability)
        this.m_catalog = fn_registryFromStub();
    }

    fn_mission() {
        return js_operation.fn_getMission(this.props.p_role, this.props.p_missionId);
    }

    fn_actions() {
        const c_set = new Set([
            ...this.m_catalog.actions(),
            ...(this.props.p_registry?.actions?.() ?? []),
        ]);
        return [...c_set].sort().filter((a) => !fn_capActionHidden(a));
    }

    /** WC-0071 — the event picker's vocabulary: declared + system + module + referenced names,
     *  plus the concrete "<ns>.<key>.<verb>" facts this role's bound unit
     *  advertises (fn_unitEventRegistries covers the online roster;
     *  p_registry answers even when it has not). */
    fn_eventVocabulary() {
        const c_names = new Set(js_operation.fn_eventNameVocabulary?.() ?? []);
        for (const n of fn_registryEventNames(this.props.p_registry)) c_names.add(n);
        return [...c_names].sort();
    }

    /** a new row's action: a catalog entry first — a bound unit's sorted list can start with a channel action */
    fn_defaultAction() {
        const c_actions = this.fn_actions();
        return c_actions.find((a) => this.m_catalog.actions().includes(a)) ?? c_actions[0];
    }

    fn_nextStepId(p_mis) {
        const c_used = new Set((p_mis?.steps ?? []).map((s) => s.id));
        for (let i = 1; ; ++i) {
            if (!c_used.has('s' + i)) return 's' + i;
        }
    }

    /**
     * Every store edit is clone+validate+commit — a refused edit leaves the
     * stored op untouched and its error only lands in the panel's diag box.
     * Surface the refusal so a dead-looking click tells the user why.
     * p_quiet skips the alert for per-keystroke edits (the `with` param
     * form) — a half-typed '${…}' or a cleared required field is refused
     * on every key, and a modal there would steal focus mid-typing.
     */
    fn_editResult(p_res, p_quiet) {
        if (p_res?.ok === false && p_quiet !== true) {
            fn_do_modal_alert('Edit refused',
                (p_res.errors ?? []).map((e) => (e.path ? `${e.path} — ` : '') + (e.message ?? String(e))).join('\n')
                || 'the operation refused the edit');
        }
        return p_res;
    }

    fn_patchStep(p_idx, p_patch, p_quiet) {
        return this.fn_editResult(js_operation.fn_updateStep(this.props.p_role, this.props.p_missionId, p_idx, p_patch), p_quiet);
    }

    fn_patchMission(p_changes, p_quiet) {
        return this.fn_editResult(js_operation.fn_updateMission(this.props.p_role, this.props.p_missionId, p_changes), p_quiet);
    }

    fn_addStep(p_kind) {
        const c_mis = this.fn_mission();
        if (c_mis === undefined || c_mis === null) return;
        const c_id = this.fn_nextStepId(c_mis);
        const c_actions = this.fn_actions();
        let c_step;
        switch (p_kind) {
            case 'do':
                if (c_actions.length === 0) return;   // the button is disabled anyway
                c_step = { id: c_id, do: this.fn_defaultAction(), timeout: 10, on_error: 'end' };
                break;
            case 'gate':
                c_step = { id: c_id, gate: { event: 'v1.0' }, timeout: 60, on_timeout: 'continue' };
                break;
            case 'branch':
                c_step = { id: c_id, branch: { if_event: 'v1.0', then: 'standby' }, timeout: 60, on_timeout: 'else' };
                break;
            default:
                c_step = { id: c_id, emit: 'v1.0' };
        }
        this.fn_editResult(js_operation.fn_addStep(this.props.p_role, this.props.p_missionId, c_step));
    }

    /** capability picker + the stored `with` form — shared by do/on_exit */
    fn_renderCapDo(p_path, p_do, p_with, p_onDo, p_onWith) {
        const c_reg = this.props.p_registry;
        const c_actions = this.fn_actions();
        const c_known = c_actions.includes(p_do);
        return (
            <div className="d-flex flex-wrap align-items-center gap-2">
                <select className={c_selectCls} data-role={p_path + '-do'} title="capability action"
                    value={p_do ?? ''}
                    onChange={(e) => p_onDo(e.target.value)}>
                    {!c_known && <option value={p_do ?? ''}>{p_do || '…'}</option>}
                    {c_actions.map((a) => <option key={p_path + a} value={a}>{a}</option>)}
                </select>
                <ClssCapParamForm
                    p_action={c_reg?.action(p_do) ?? this.m_catalog.action(p_do) ?? {}}
                    p_value={p_with}
                    p_onChange={p_onWith} />
            </div>
        );
    }

    fn_renderStep(p_step, p_idx, p_count, p_gateBranchIds) {
        const c_key = 'sstep' + p_idx + this.key;
        const c_kind = fn_stepKind(p_step);
        const c_commits = [];
        const c_selPatch = (key, v) => this.fn_patchStep(p_idx, { [key]: v });

        if (c_kind === 'do') {
            c_commits.push(
                <div key={c_key + 'd'} className="d-flex flex-wrap align-items-center gap-2 mb-2">
                    <input type="number" min="1" className={c_inputCls} style={{ width: '72px' }}
                        key={c_key + 'to' + (p_step.timeout ?? '')} data-role="timeout"
                        title="timeout s (default 10)" placeholder="timeout"
                        defaultValue={p_step.timeout ?? ''}
                        onBlur={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            if (v !== undefined && (!Number.isFinite(v) || v <= 0)) { e.target.value = p_step.timeout ?? ''; return; }
                            if (v !== p_step.timeout) this.fn_patchStep(p_idx, { timeout: v });
                        }} />
                    <select className={c_selectCls} data-role="on_error" title="on error"
                        value={p_step.on_error ?? 'end'}
                        onChange={(e) => c_selPatch('on_error', e.target.value)}>
                        <option value="end">on_error: end</option>
                        <option value="continue">on_error: continue</option>
                    </select>
                </div>);
        } else if (c_kind === 'gate') {
            const c_gate = p_step.gate ?? {};
            c_commits.push(
                <div key={c_key + 'g'} className="d-flex flex-wrap align-items-center gap-2 mb-2">
                    <ClssEventNameInput
                        key={c_key + 'ev' + (c_gate.event ?? '')}
                        p_dataRole="gate-event"
                        p_title="wait until this event fires (declared event, op.*, sys.* or v1.<n>)"
                        p_value={c_gate.event ?? ''}
                        p_events={this.fn_eventVocabulary()}
                        p_onCommit={(v) => this.fn_patchStep(p_idx, { gate: { ...c_gate, event: v } })} />
                    <input type="number" min="1" max="86400" className={c_inputCls} style={{ width: '80px' }}
                        key={c_key + 'ga' + (c_gate.max_age_s ?? '')} data-role="max-age"
                        title={i18n.t('maxAgeTip', { ns: 'opPanel' })}
                        placeholder={i18n.t('maxAge', { ns: 'opPanel' })}
                        defaultValue={c_gate.max_age_s ?? ''}
                        onBlur={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            if (v !== undefined && (!Number.isInteger(v) || v < 1 || v > 86400)) { e.target.value = c_gate.max_age_s ?? ''; return; }
                            if (v !== c_gate.max_age_s) {
                                const g = { ...c_gate };
                                if (v === undefined) delete g.max_age_s;
                                else g.max_age_s = v;
                                this.fn_patchStep(p_idx, { gate: g });
                            }
                        }} />
                    <input type="number" min="1" className={c_inputCls} style={{ width: '72px' }}
                        key={c_key + 'gt' + (p_step.timeout ?? '')} data-role="timeout"
                        title="timeout s" placeholder="timeout"
                        defaultValue={p_step.timeout ?? ''}
                        onBlur={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            if (v !== undefined && (!Number.isFinite(v) || v <= 0)) { e.target.value = p_step.timeout ?? ''; return; }
                            if (v !== p_step.timeout) this.fn_patchStep(p_idx, { timeout: v });
                        }} />
                    <select className={c_selectCls} data-role="on_timeout" title="on timeout"
                        value={p_step.on_timeout ?? ''}
                        onChange={(e) => c_selPatch('on_timeout', e.target.value)}>
                        <option value="continue">on_timeout: continue</option>
                        <option value="end">on_timeout: end</option>
                    </select>
                </div>);
        } else if (c_kind === 'branch') {
            const c_br = p_step.branch ?? {};
            const c_target = (key, v) => this.fn_patchStep(p_idx, { branch: { ...c_br, [key]: v === '' ? undefined : v } });
            c_commits.push(
                <div key={c_key + 'b'} className="d-flex flex-wrap align-items-center gap-2 mb-2">
                    <ClssEventNameInput
                        key={c_key + 'bev' + (c_br.if_event ?? '')}
                        p_dataRole="if_event"
                        p_title="branch on this event"
                        p_value={c_br.if_event ?? ''}
                        p_events={this.fn_eventVocabulary()}
                        p_onCommit={(v) => c_target('if_event', v)} />
                    <select className={c_selectCls} data-role="branch-then" title="then → mission"
                        value={c_br.then ?? ''}
                        onChange={(e) => c_target('then', e.target.value)}>
                        <option value="">then…</option>
                        {this.props.p_targets.map((m) => <option key={c_key + 't' + m} value={m}>{m}</option>)}
                        <option value="standby">standby</option>
                    </select>
                    <select className={c_selectCls} data-role="branch-else" title="else → mission (on timeout too)"
                        value={c_br.else ?? ''}
                        onChange={(e) => c_target('else', e.target.value)}>
                        <option value="">else…</option>
                        {this.props.p_targets.map((m) => <option key={c_key + 'e' + m} value={m}>{m}</option>)}
                        <option value="standby">standby</option>
                    </select>
                    <input type="number" min="1" max="86400" className={c_inputCls} style={{ width: '80px' }}
                        key={c_key + 'ba' + (c_br.max_age_s ?? '')} data-role="max-age"
                        title={i18n.t('maxAgeTip', { ns: 'opPanel' })}
                        placeholder={i18n.t('maxAge', { ns: 'opPanel' })}
                        defaultValue={c_br.max_age_s ?? ''}
                        onBlur={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            if (v !== undefined && (!Number.isInteger(v) || v < 1 || v > 86400)) { e.target.value = c_br.max_age_s ?? ''; return; }
                            if (v !== c_br.max_age_s) c_target('max_age_s', v);
                        }} />
                    <input type="number" min="1" className={c_inputCls} style={{ width: '72px' }}
                        key={c_key + 'bt' + (p_step.timeout ?? '')} data-role="timeout"
                        title="timeout s" placeholder="timeout"
                        defaultValue={p_step.timeout ?? ''}
                        onBlur={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            if (v !== undefined && (!Number.isFinite(v) || v <= 0)) { e.target.value = p_step.timeout ?? ''; return; }
                            if (v !== p_step.timeout) this.fn_patchStep(p_idx, { timeout: v });
                        }} />
                </div>);
        } else if (c_kind === 'emit') {
            c_commits.push(
                <div key={c_key + 'e'} className="d-flex flex-wrap align-items-center gap-2 mb-2">
                    <ClssEventNameInput
                        key={c_key + 'em' + (p_step.emit ?? '')}
                        p_dataRole="emit-event"
                        p_title="emit this event (declared event or v1.<n>)"
                        p_value={p_step.emit ?? ''}
                        p_events={this.fn_eventVocabulary()}
                        p_onCommit={(v) => this.fn_patchStep(p_idx, { emit: v })} />
                    <select className={c_selectCls} data-role="payload_from"
                        title="payload_from: copy the payload of an earlier gate/branch event, or the activation ('trigger')"
                        value={p_step.payload_from ?? ''}
                        onChange={(e) => c_selPatch('payload_from', e.target.value === '' ? undefined : e.target.value)}>
                        <option value="">payload_from…</option>
                        <option value="trigger">trigger</option>
                        {p_gateBranchIds.map((id) => <option key={c_key + 'pf' + id} value={id}>{id}</option>)}
                        {/* stored ref that is no longer a gate/branch step before this one
                            (deleted, renamed or moved) stays visible — validation flags it */}
                        {p_step.payload_from !== undefined && p_step.payload_from !== 'trigger'
                            && p_gateBranchIds.includes(p_step.payload_from) !== true && (
                            <option value={p_step.payload_from}>{`${p_step.payload_from} (unavailable)`}</option>)}
                    </select>
                    <input type="text" className={c_inputCls} style={{ width: '160px' }}
                        key={c_key + 'ep' + JSON.stringify(p_step.payload ?? '')} data-role="emit-payload"
                        title="payload — a JSON object (optional)"
                        placeholder='payload {…}'
                        defaultValue={p_step.payload === undefined ? '' : JSON.stringify(p_step.payload)}
                        onBlur={(e) => {
                            const v = e.target.value.trim();
                            if (v === '') {
                                if (p_step.payload !== undefined) this.fn_patchStep(p_idx, { payload: undefined });
                                this.setState({ m_badJson: -1 });
                                return;
                            }
                            try {
                                const parsed = JSON.parse(v);
                                if (JSON.stringify(parsed) !== JSON.stringify(p_step.payload)) {
                                    this.fn_patchStep(p_idx, { payload: parsed });
                                }
                                this.setState({ m_badJson: -1 });
                            } catch (ex) {
                                this.setState({ m_badJson: p_idx });
                            }
                        }} />
                    {this.state.m_badJson === p_idx &&
                        <span className="text-danger" data-role="bad-json">not JSON</span>}
                </div>);
        }

        return (
            <div key={c_key} data-role="sensor-step" data-kind={c_kind}
                className="ps-2 pb-1 mb-2 border-start border-secondary">
                <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
                    <span className="badge rounded-pill bg-dark border border-secondary text-muted"
                        style={{ fontSize: '11px' }} title="step order">{p_idx + 1}</span>
                    <span className="badge bg-secondary" style={{ fontSize: '12px', padding: '4px 8px' }}>{c_kind}</span>
                    <input type="text" className={c_inputCls} style={{ width: '150px' }}
                        key={c_key + 'id' + p_step.id} data-role="step-id"
                        title="step id"
                        defaultValue={p_step.id}
                        onBlur={(e) => {
                            const v = e.target.value.trim();
                            if (v !== '' && v !== p_step.id) this.fn_patchStep(p_idx, { id: v });
                        }} />
                    <span className="d-flex gap-1 ms-2">
                        <button type="button" className={'btn btn-link btn-sm p-0 px-1 ' + (p_idx === 0 ? 'text-secondary' : 'text-white')}
                            style={{ fontSize: '14px', lineHeight: 1, textDecoration: 'none' }}
                            title="move up" disabled={p_idx === 0}
                            onClick={() => js_operation.fn_moveStep(this.props.p_role, this.props.p_missionId, p_idx, -1)}>▲</button>
                        <button type="button" className={'btn btn-link btn-sm p-0 px-1 ' + (p_idx === p_count - 1 ? 'text-secondary' : 'text-white')}
                            style={{ fontSize: '14px', lineHeight: 1, textDecoration: 'none' }}
                            title="move down" disabled={p_idx === p_count - 1}
                            onClick={() => js_operation.fn_moveStep(this.props.p_role, this.props.p_missionId, p_idx, 1)}>▼</button>
                    </span>
                    <button type="button" className="btn btn-link btn-sm text-danger p-0 px-1"
                        style={{ fontSize: '13px', lineHeight: 1, textDecoration: 'none' }}
                        title={p_count === 1 ? 'a mission must keep at least one step' : 'delete this step'}
                        disabled={p_count === 1}
                        onClick={() => {
                            fn_do_modal_confirmation('Delete Step',
                                `Delete step '${p_step.id}' from mission '${this.props.p_missionId}'?`,
                                (p_approved) => {
                                    if (p_approved !== true) return;
                                    this.fn_editResult(js_operation.fn_removeStep(this.props.p_role, this.props.p_missionId, p_idx));
                                }, 'YES', 'bg-danger txt-theme-aware');
                        }}><i className="bi bi-trash"></i></button>
                </div>
                {c_kind === 'do' && this.fn_renderCapDo('step' + p_idx, p_step.do, p_step.with,
                    (v) => this.fn_patchStep(p_idx, { do: v }),
                    (w) => this.fn_patchStep(p_idx, { with: w }, true))}
                {c_commits}
            </div>
        );
    }

    render() {
        const c_mis = this.fn_mission();
        if (c_mis === undefined || c_mis === null) return null;
        const c_actions = this.fn_actions();
        const c_steps = Array.isArray(c_mis.steps) ? c_mis.steps : [];
        // emit payload_from names an EARLIER gate/branch step
        const c_gateBranchBefore = c_steps.map((s, i) =>
            c_steps.slice(0, i).filter((x) => x.gate !== undefined || x.branch !== undefined).map((x) => x.id));
        const c_onExit = Array.isArray(c_mis.on_exit) ? c_mis.on_exit : [];
        const c_isRepeat = c_mis.end === 'repeat';

        return (
            <div data-role="sensor-editor" className="ps-2 mb-2 mt-1">
                {c_steps.map((s, i) => this.fn_renderStep(s, i, c_steps.length, c_gateBranchBefore[i]))}
                <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
                    <span className="text-muted">add:</span>
                    <button type="button" className="btn btn-link btn-sm text-info p-0 px-1" data-role="add-do"
                        style={{ textDecoration: 'none' }}
                        title="add a do step (run a capability action)"
                        disabled={c_actions.length === 0}
                        onClick={() => this.fn_addStep('do')}>+ do</button>
                    <button type="button" className="btn btn-link btn-sm text-info p-0 px-1" data-role="add-gate"
                        style={{ textDecoration: 'none' }}
                        title="add a gate step (wait for an event)"
                        onClick={() => this.fn_addStep('gate')}>+ gate</button>
                    <button type="button" className="btn btn-link btn-sm text-info p-0 px-1" data-role="add-branch"
                        style={{ textDecoration: 'none' }}
                        title="add a branch step (must be the last step)"
                        onClick={() => this.fn_addStep('branch')}>+ branch</button>
                    <button type="button" className="btn btn-link btn-sm text-info p-0 px-1" data-role="add-emit"
                        style={{ textDecoration: 'none' }}
                        title="add an emit step (fire an event)"
                        onClick={() => this.fn_addStep('emit')}>+ emit</button>
                </div>
                <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
                    <span className="text-muted">end:</span>
                    <select className={c_selectCls} data-role="mission-end"
                        title="what the supervisor does when the mission completes"
                        value={c_mis.end ?? 'hold'}
                        onChange={(e) => this.fn_patchMission({ end: e.target.value })}>
                        <option value="hold">hold</option>
                        <option value="repeat">repeat</option>
                    </select>
                    {c_isRepeat && (
                        <React.Fragment>
                            <span className="text-muted">repeat_min_s:</span>
                            <input type="number" min="1" className={c_inputCls} style={{ width: '72px' }}
                                key={'rms' + (c_mis.repeat_min_s ?? '') + this.key} data-role="repeat-min"
                                title="minimum seconds between repeat starts (default 5)"
                                defaultValue={c_mis.repeat_min_s ?? ''}
                                onBlur={(e) => {
                                    const v = e.target.value === '' ? null : Number(e.target.value);
                                    if (v !== null && (!Number.isFinite(v) || v <= 0)) { e.target.value = c_mis.repeat_min_s ?? ''; return; }
                                    if (v !== (c_mis.repeat_min_s ?? null)) this.fn_patchMission({ repeat_min_s: v });
                                }} />
                        </React.Fragment>)}
                </div>
                <div className="mb-2">
                    <span className="text-muted">on_exit:</span>
                    {c_onExit.map((x, i) => (
                        <div key={'onx' + i + this.key} className="d-flex flex-wrap align-items-center gap-2 mb-2 ps-2">
                            {this.fn_renderCapDo('onx' + i, x.do, x.with,
                                (v) => {
                                    const next = c_onExit.map((e, j) => j === i ? { ...e, do: v } : e);
                                    this.fn_patchMission({ on_exit: next });
                                },
                                (w) => {
                                    const next = c_onExit.map((e, j) => j === i ? { ...e, with: w } : e);
                                    this.fn_patchMission({ on_exit: next }, true);
                                })}
                            <button type="button" className="btn btn-link btn-sm text-danger p-0 px-1"
                                style={{ fontSize: '13px', lineHeight: 1, textDecoration: 'none' }}
                                title="remove this on_exit action"
                                onClick={() => {
                                    fn_do_modal_confirmation('Remove on_exit',
                                        `Remove on_exit action '${x.do}'?`,
                                        (p_approved) => {
                                            if (p_approved !== true) return;
                                            const next = c_onExit.filter((e, j) => j !== i);
                                            this.fn_patchMission({ on_exit: next.length === 0 ? null : next });
                                        }, 'YES', 'bg-danger txt-theme-aware');
                                }}><i className="bi bi-trash"></i></button>
                        </div>))}
                    <button type="button" className="btn btn-link btn-sm text-info p-0 px-1" data-role="add-on-exit"
                        style={{ textDecoration: 'none' }}
                        title="add an on_exit action (runs when the pass exits)"
                        disabled={c_actions.length === 0}
                        onClick={() => this.fn_patchMission({ on_exit: [...c_onExit, { do: this.fn_defaultAction() }] })}>+ on_exit</button>
                </div>
            </div>
        );
    }
}

export default ClssSensorMissionEditor;
