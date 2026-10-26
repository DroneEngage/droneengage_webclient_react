import React from 'react';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { js_operation } from '../../../js/plan/js_operation.js';
import { js_opVerify } from '../../../js/plan/js_opVerify.js';
import { js_mapmission_planmanager } from '../../../js/plan/js_mapmissionPlanManager.js';
import i18n from '../../../js/i18n.js';

// TASK-P6-05 — the verifier context's binding is the opStore `deploy`
// slice (fn_tabBinding reads it): the same binding the Flow chips and
// the Deploy wizard use. The old plan-tab provider was retired here.

/**
 * TASK-P5-01 — the verifier findings list, mounted inside the operation
 * panel. Counts by severity on top; findings grouped by role/mission
 * ('operation' when the finding is not role-scoped). Every row is a
 * click target: the role's plan tab is selected and the mission row
 * scrolls into view. Warning rows carry the acknowledgement checkbox
 * the deploy gate (V3) requires — the ticked keys ride the 1085 upload
 * as `ack:[...]` and the P4A-09 archive as meta.ack.
 *
 * The store (js_opVerify) re-verifies on every operation change,
 * debounced 300 ms; this component only renders what the store holds.
 */
export class ClssVerifyFindings extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_update: 0 };
        this.m_flag_mounted = false;
        this.key = Math.random().toString();
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // the store only learns about ops after they change; an op that
        // was already loaded when the panel mounted is verified once here
        if (js_operation.m_operation !== null) js_opVerify.fn_verifyNow();
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
    }

    fn_bump() {
        if (this.m_flag_mounted) this.setState({ m_update: this.state.m_update + 1 });
    }

    T(k, d, o) {
        return i18n.t(k, { ns: 'opVerify', defaultValue: d ?? k, ...o });
    }

    /**
     * Click-to-navigate: select the finding's role tab (the same
     * EE_onPlanToggle the tab header uses), then scroll its mission row
     * into view once the tab has rendered. p_onFinding (TASK-P6-01) is
     * told first — the workspace turns the click into the store's
     * shared selection; without the prop nothing changes.
     */
    fn_goto(p_finding) {
        if (typeof this.props.p_onFinding === 'function') {
            this.props.p_onFinding(p_finding);
        }
        const c_role = p_finding.where?.role;
        if (typeof c_role === 'string' && c_role !== '') {
            const c_plan = js_mapmission_planmanager.fn_getPlanByRole(c_role);
            if (c_plan !== null) {
                js_eventEmitter.fn_dispatch(js_event.EE_onPlanToggle, { p_mission: c_plan });
            }
        }
        const c_mission = p_finding.where?.mission;
        if (typeof c_mission === 'string' && c_mission !== '') {
            setTimeout(() => {
                // the mission row lives in the role tab's op panel —
                // prefer the ACTIVE tab's pane when two roles reuse the id
                const c_row = document.querySelector(`.tab-pane.active [data-mission="${c_mission}"]`)
                    ?? document.querySelector(`[data-mission="${c_mission}"]`);
                c_row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 150);
        }
    }

    /** group key for a finding: 'role › mission', 'role', or 'operation' */
    fn_groupOf(p_finding) {
        const c_role = p_finding.where?.role;
        const c_mission = p_finding.where?.mission;
        if (typeof c_role === 'string' && c_role !== '') {
            return (typeof c_mission === 'string' && c_mission !== '')
                ? `${c_role} › ${c_mission}` : c_role;
        }
        return 'operation';
    }

    fn_renderRow(p_finding, p_idx) {
        const c_ackKey = `${p_finding.rule}@${p_finding.path}`;
        const c_warn = p_finding.sev === 'warning';
        const c_badge = (p_finding.sev === 'error') ? 'bg-danger'
            : (c_warn ? 'bg-warning text-dark' : 'bg-info text-dark');
        return (
            <div key={'vf' + p_idx + this.key} data-role="finding-row" data-rule={p_finding.rule}
                data-sev={p_finding.sev}
                className="d-flex flex-wrap align-items-center gap-1 ps-2 mb-1">
                {c_warn && (
                    <input type="checkbox" className="form-check-input mt-0"
                        data-role="finding-ack"
                        title={this.T('ackTip')}
                        checked={js_opVerify.fn_isAcked(p_finding)}
                        onChange={(e) => js_opVerify.fn_setAck(p_finding, e.target.checked)} />)}
                <span className={'badge ' + c_badge} data-role="finding-sev">{p_finding.sev}</span>
                <button type="button" className="btn btn-link btn-sm p-0 align-baseline txt-theme-aware"
                    data-role="finding-link" data-ack={c_ackKey}
                    title={p_finding.path}
                    onClick={() => this.fn_goto(p_finding)}>
                    {`${p_finding.rule}: ${p_finding.msg}`}
                </button>
                {p_finding.data?.preview !== null && p_finding.data?.preview !== undefined && (
                    <button type="button" className="btn btn-link btn-sm p-0 align-baseline text-info"
                        data-role="finding-preview"
                        title={this.T('previewTip', 'open the P4B-04 template preview at this sample')}
                        onClick={() => js_eventEmitter.fn_dispatch(
                            js_event.EE_templatePreviewCase, p_finding.data.preview)}>
                        {this.T('previewCase', 'Preview this case')}
                    </button>)}
            </div>
        );
    }

    render() {
        const c_findings = js_opVerify.fn_findings();
        if (js_operation.m_operation === null) return null;

        // rules whose ctx key was absent come back as "skipped" infos —
        // one summary row instead of a row per rule (they were noise)
        const c_skipped = c_findings.filter((f) => f.data?.skipped === true);
        const c_list = c_findings.filter((f) => f.data?.skipped !== true);

        const c_errors = js_opVerify.fn_countBy('error');
        const c_warnings = js_opVerify.fn_countBy('warning');
        const c_infos = js_opVerify.fn_countBy('info');
        const c_pending = js_opVerify.fn_pendingWarnings().length;

        // group in first-seen order (findings arrive severity-sorted)
        const c_groups = new Map();
        for (const f of c_list) {
            const g = this.fn_groupOf(f);
            if (!c_groups.has(g)) c_groups.set(g, []);
            c_groups.get(g).push(f);
        }

        return (
            <div className="css_margin_top_small" style={{ fontSize: '12px' }} data-role="verify-findings">
                <EventBridge eventName={js_event.EE_opVerifyUpdated} onEvent={() => this.fn_bump()} />
                <div className="d-flex flex-wrap align-items-center gap-1 mb-1">
                    <strong className="txt-theme-aware">{this.T('title', 'Verify')}</strong>
                    <span className="badge bg-danger" data-role="count-error"
                        title={this.T('errorsTip')}>{`${c_errors} ${this.T('errors', 'error(s)')}`}</span>
                    <span className={'badge ' + (c_pending > 0 ? 'bg-warning text-dark' : 'bg-secondary')}
                        data-role="count-warning"
                        title={this.T('warningsTip')}>{`${c_warnings} ${this.T('warnings', 'warning(s)')}`}</span>
                    <span className="badge bg-info text-dark" data-role="count-info"
                        title={this.T('infosTip')}>{`${c_infos} ${this.T('infos', 'info')}`}</span>
                    {c_pending > 0 && (
                        <span className="text-warning" data-role="pending-ack">
                            {this.T('pendingAck', '{{count}} warning(s) need acknowledgement', { count: c_pending })}
                        </span>)}
                    <button type="button" className="btn btn-outline-info btn-sm ms-auto py-0"
                        data-role="check-templates"
                        title={this.T('dynTip', 'sample the templates through the real instantiation pipeline (worker, off the UI thread)')}
                        disabled={js_opVerify.fn_dynRunning()}
                        onClick={() => js_opVerify.fn_checkTemplates()}>
                        {js_opVerify.fn_dynRunning()
                            ? this.T('dynRunning', 'Sampling…')
                            : this.T('dynCheck', 'Check templates')}
                    </button>
                </div>
                {c_findings.length === 0 && (
                    <div className="text-muted" data-role="no-findings">{this.T('noFindings')}</div>)}
                {/* no fixed-height cap — the drawer/page scrolls, rows are never clipped */}
                <div>
                    {[...c_groups.entries()].map(([group, list]) => (
                        <div key={'vfg' + group + this.key} data-role="finding-group" data-group={group}>
                            <div className="text-muted ps-1" data-role="finding-group-name">{group}</div>
                            {list.map((f, i) => this.fn_renderRow(f, i))}
                        </div>
                    ))}
                    {c_skipped.length > 0 && (
                        <div className="ps-1 text-muted" data-role="skipped-checks">
                            {this.T('skippedChecks',
                                '{{count}} check(s) skipped: {{reasons}}', {
                                    count: c_skipped.length,
                                    reasons: [...new Set(c_skipped.map((f) =>
                                        String(f.msg).replace(/^not checked — /, '')))].join('; '),
                                })}
                        </div>)}
                </div>
            </div>
        );
    }
}
