/**
 * The workspace's findings drawer: a to-do list, not a log.
 *
 * Same store and click-to-navigate as the old ClssVerifyFindings
 * (removed with the classic planner — this drawer is its replacement
 * using): errors and warnings come first as cards, each with what to do
 * about it; info notes and skipped checks fold away under "N notes".
 */
import React from 'react';

import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { js_operation } from '../../../js/plan/js_operation.js';
import { js_opVerify } from '../../../js/plan/js_opVerify.js';
import i18n from '../../../js/i18n.js';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** 'role › mission', 'role', or '' for operation-wide findings. */
function fn_whereOf(p_finding) {
    const c_role = p_finding.where?.role;
    const c_mission = p_finding.where?.mission;
    if (typeof c_role !== 'string' || c_role === '') return '';
    return (typeof c_mission === 'string' && c_mission !== '') ? `${c_role} › ${c_mission}` : c_role;
}

/** the workspace selects it in the store (Flow and Map follow); scroll the row. */
function fn_goto(p_finding, p_onFinding) {
    if (typeof p_onFinding === 'function') p_onFinding(p_finding);
    const c_mission = p_finding.where?.mission;
    if (typeof c_mission === 'string' && c_mission !== '') {
        setTimeout(() => {
            const c_row = document.querySelector(`.tab-pane.active [data-mission="${c_mission}"]`)
                ?? document.querySelector(`[data-mission="${c_mission}"]`);
            c_row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 150);
    }
}

export class ClssFindingsPanel extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_notes: false,
        };
        this.m_flag_mounted = false;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // an op loaded before the drawer mounted is verified once here
        if (js_operation.m_operation !== null) js_opVerify.fn_verifyNow();
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
    }

    fn_repaint() {
        if (this.m_flag_mounted === false) return;
        this.setState(prevState => ({ m_update: prevState.m_update + 1 }));
    }

    render() {
        const me = this;
        const { m_notes } = this.state;
        const c_bridge = <EventBridge eventName={js_event.EE_opVerifyUpdated} onEvent={() => me.fn_repaint()} />;
        if (js_operation.m_operation === null) return c_bridge;

        const c_all = js_opVerify.fn_findings();
        const c_skipped = c_all.filter((f) => f.data?.skipped === true);
        const c_list = c_all.filter((f) => f.data?.skipped !== true);
        const c_todo = c_list.filter((f) => f.sev === 'error' || f.sev === 'warning');
        const c_notes = c_list.filter((f) => f.sev !== 'error' && f.sev !== 'warning');
        const c_nErr = js_opVerify.fn_countBy('error');
        const c_pending = js_opVerify.fn_pendingWarnings().length;
        const c_dyn = js_opVerify.fn_dynRunning();

        let c_status;
        if (c_nErr > 0) {
            c_status = (<span className="fp-status fp-status-err" data-role="fp-status">
                {fn_T('fpToFix', '{{count}} to fix before deploy', { count: c_nErr })}</span>);
        } else if (c_pending > 0) {
            c_status = (<span className="fp-status fp-status-warn" data-role="fp-status">
                {fn_T('fpToAck', '{{count}} warning(s) to acknowledge', { count: c_pending })}</span>);
        } else {
            c_status = (<span className="fp-status fp-status-ok" data-role="fp-status">
                {fn_T('fpReady', 'Nothing blocks deploy')}</span>);
        }

        const fn_line = (f, i) => {
            const c_warn = f.sev === 'warning';
            const c_where = fn_whereOf(f);
            // VER-002 = template checks never ran: the fix is right here
            const c_runChecks = f.rule === 'VER-002';
            return (
                <div key={'fpc' + i} className={'fp-line ' + (c_warn ? 'fp-warn' : 'fp-err')}
                    data-role="finding-row" data-rule={f.rule} data-sev={f.sev}>
                    <div className="fp-msg">{f.msg}</div>
                    <div className="fp-meta">
                        {c_where !== '' && <span className="fp-where">{c_where}</span>}
                        <span className="fp-rule" title={f.path}>{f.rule}</span>
                    </div>
                    <div className="fp-actions">
                        {c_runChecks && (
                            <button type="button" className="btn btn-info btn-sm py-0"
                                data-role="fp-run-checks" disabled={c_dyn}
                                onClick={() => js_opVerify.fn_checkTemplates()}>
                                {c_dyn ? fn_T('fpChecking', 'Checking…') : fn_T('fpRunChecks', 'Run template checks')}
                            </button>)}
                        {f.data?.preview !== null && f.data?.preview !== undefined && (
                            <button type="button" className="btn btn-outline-info btn-sm py-0"
                                data-role="finding-preview"
                                onClick={() => js_eventEmitter.fn_dispatch(js_event.EE_templatePreviewCase, f.data.preview)}>
                                {fn_T('fpPreview', 'Preview this case')}</button>)}
                        {c_where !== '' && (
                            <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                                data-role="finding-link" onClick={() => fn_goto(f, me.props.p_onFinding)}>
                                {fn_T('fpShow', 'Show')}</button>)}
                        {c_warn && (
                            <label className="fp-ack">
                                <input type="checkbox" className="form-check-input mt-0" data-role="finding-ack"
                                    checked={js_opVerify.fn_isAcked(f)}
                                    onChange={(e) => js_opVerify.fn_setAck(f, e.target.checked)} />
                                {fn_T('fpAck', 'Checked, deploy anyway')}
                            </label>)}
                    </div>
                </div>
            );
        };

        return (
            <div className="fp" data-role="verify-findings">
                {c_bridge}
                <div className="fp-head">
                    {c_status}
                    <button type="button" className="btn btn-outline-info btn-sm py-0 ms-auto"
                        data-role="check-templates" disabled={c_dyn}
                        title={fn_T('fpCheckTplTip', 'sample the templates through the real instantiation pipeline')}
                        onClick={() => js_opVerify.fn_checkTemplates()}>
                        {c_dyn ? fn_T('fpChecking', 'Checking…') : fn_T('fpCheckTpl', 'Check templates')}
                    </button>
                </div>

                {c_todo.length > 0 && <div className="fp-lines">{c_todo.map(fn_line)}</div>}

                {(c_notes.length > 0 || c_skipped.length > 0) && (
                    <div className="fp-notes">
                        <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware"
                            data-role="fp-notes-toggle" onClick={() => me.setState({ m_notes: m_notes !== true })}>
                            {(m_notes ? '▾ ' : '▸ ') + fn_T('fpNotes', '{{count}} notes', { count: c_notes.length })}
                        </button>
                        {m_notes && (
                            <ul className="fp-note-list" data-role="fp-notes">
                                {c_notes.map((f, i) => (
                                    <li key={'fpn' + i} data-role="finding-row" data-rule={f.rule} data-sev={f.sev}>
                                        <span>{f.msg}</span>
                                        {fn_whereOf(f) !== '' && <span className="fp-where">{fn_whereOf(f)}</span>}
                                        <span className="fp-rule">{f.rule}</span>
                                    </li>))}
                                {c_skipped.length > 0 && (
                                    <li className="fp-skipped" data-role="skipped-checks">
                                        {fn_T('fpSkipped', '{{count}} check(s) skipped: {{reasons}}', {
                                            count: c_skipped.length,
                                            reasons: [...new Set(c_skipped.map((f) =>
                                                String(f.msg).replace(/^not checked — /, '')))].join('; '),
                                        })}
                                    </li>)}
                            </ul>)}
                    </div>)}
            </div>
        );
    }
}

export default ClssFindingsPanel;
