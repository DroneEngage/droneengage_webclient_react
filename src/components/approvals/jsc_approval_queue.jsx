/**
 * TASK-P4B-09 — the GCS approval queue.
 *
 * A floating panel (mounted on the main page and the planning page)
 * listing every pending approval request the fleet's 1087 status
 * reports, oldest first: vehicle, kind, summary, a target link that
 * pans the map, and the vehicle-provided `left_s` countdown (shown
 * verbatim - the vehicle's clock owns the timeout, the GCS never
 * recomputes it).
 *
 * Approve/Deny send an addressed 1090 `sys.approval` through
 * js_approvalQueue, which keeps resending until the request leaves the
 * status. `launch` and `action` kinds ask for a confirmation first.
 * Keys 'a'/'d' decide the OLDEST pending request; a row's decision is
 * marked while its resend is in flight.
 */
import React from 'react';
import { withTranslation } from 'react-i18next';

import { EVENTS as js_event } from '../../js/events/js_eventList.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';
import { fn_do_modal_confirmation } from '../../js/app/js_main.js';
import { js_approvalQueue } from '../../js/fleet/js_approvalQueue.js';
import { js_worldModel } from '../../js/fleet/js_worldModel.js';
import { js_leafletmap } from '../../js/maps/js_leafletmap.js';

const C_KIND_BADGE = {
    activate: 'badge bg-info text-dark',
    launch:   'badge bg-warning text-dark',
    action:   'badge bg-danger',
};

class ClssApprovalQueue extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_collapsed: false,
        };
        this.m_flag_mounted = false;
        this.m_tick = null;
        this.key = Math.random().toString();
        this.fn_onKey = this.fn_onKey.bind(this);
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // the countdown text follows the statuses' left_s - repaint once
        // a second like the store's own scan
        this.m_tick = setInterval(() => this.fn_update(), 1000);
        document.addEventListener('keydown', this.fn_onKey);
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_tick !== null) {
            clearInterval(this.m_tick);
            this.m_tick = null;
        }
        document.removeEventListener('keydown', this.fn_onKey);
    }

    fn_update() {
        if (this.m_flag_mounted === false) return;
        this.setState({ m_update: this.state.m_update + 1 });
    }

    /**
     * 'a' approves the oldest request, 'd' denies it - only when the
     * operator is not typing in a field.
     */
    fn_onKey(p_ev) {
        if (p_ev.ctrlKey === true || p_ev.altKey === true || p_ev.metaKey === true) return;
        const t = p_ev.target;
        if (t !== null && t !== undefined &&
            (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
             t.tagName === 'SELECT' || t.isContentEditable === true)) return;
        const k = (typeof p_ev.key === 'string') ? p_ev.key.toLowerCase() : '';
        if (k !== 'a' && k !== 'd') return;
        const rows = js_approvalQueue.fn_pending();
        if (rows.length === 0) return;
        p_ev.preventDefault();
        this.fn_decide(rows[0], k === 'a' ? 'approve' : 'deny');
    }

    /**
     * Decide one request; 'launch' and 'action' decisions go through a
     * confirmation dialog first (the effect reaches hardware).
     */
    fn_decide(p_row, p_decision) {
        const { t } = this.props;
        const Me = this;
        const send = () => js_approvalQueue.fn_decide(p_row, p_decision);
        if (p_row.kind === 'launch' || p_row.kind === 'action') {
            fn_do_modal_confirmation(
                t('confirmTitle'),
                t('confirmMsg', {
                    decision: p_decision === 'approve' ? t('approve') : t('deny'),
                    kind: p_row.kind,
                    unit: p_row.unit_name,
                    summary: p_row.summary,
                }),
                function (p_approved) {
                    if (p_approved !== true) return;
                    send();
                    Me.fn_update();
                },
                undefined,
                p_decision === 'approve' ? 'bg-warning txt-theme-aware' : 'bg-danger txt-theme-aware');
            return;
        }
        send();
        this.fn_update();
    }

    /** pan the map to the target the request names. */
    fn_gotoTarget(p_row) {
        if (typeof p_row.tid !== 'string' || p_row.tid === '') return;
        const targets = js_worldModel.fn_targets(p_row.run !== '' ? p_row.run : null);
        const hit = targets.find((x) => x !== null && x !== undefined && x.tid === p_row.tid);
        const pos = (hit !== null && hit !== undefined && Array.isArray(hit.pos)) ? hit.pos : null;
        if (pos === null || pos.length < 2 ||
            typeof pos[0] !== 'number' || typeof pos[1] !== 'number') return;
        js_leafletmap.fn_PanTo_latlng(pos[0], pos[1]);
    }

    fn_leftText(p_row) {
        const { t } = this.props;
        if (typeof p_row.left_s !== 'number') return '';
        if (typeof p_row.timeout_s === 'number' && p_row.timeout_s > 0) {
            return t('leftOf', { left: Math.max(0, Math.round(p_row.left_s)), total: Math.round(p_row.timeout_s) });
        }
        return t('left', { left: Math.max(0, Math.round(p_row.left_s)) });
    }

    render() {
        const { t } = this.props;
        const rows = js_approvalQueue.fn_pending();
        if (rows.length === 0) return null;
        return (
            <div className="approval-queue-container" data-role="approval-queue">
                <EventBridge eventName={js_event.EE_approvalQueueUpdated} onEvent={() => this.fn_update()} />
                <div className="card approval-queue-panel txt-theme-aware">
                    <div className="card-header d-flex align-items-center py-1 px-2">
                        <span className="badge bg-danger me-2">{rows.length}</span>
                        <span className="fw-bold">{t('title')}</span>
                        <span className="text-muted ms-2 small">{t('hint')}</span>
                        <button type="button" className="btn btn-outline-secondary btn-sm ms-auto py-0"
                            onClick={() => this.setState({ m_collapsed: !this.state.m_collapsed })}>
                            {this.state.m_collapsed ? '+' : '−'}
                        </button>
                    </div>
                    {this.state.m_collapsed !== true &&
                        <ul className="list-group list-group-flush">
                            {rows.map((r, i) => (
                                <li key={r.key} className="list-group-item py-1 px-2 approval-queue-row"
                                    data-role="approval-row" data-kind={r.kind}>
                                    <div className="d-flex align-items-center flex-wrap">
                                        <span className="fw-bold me-2">{r.unit_name}</span>
                                        <span className={(C_KIND_BADGE[r.kind] ?? 'badge bg-secondary') + ' me-2'}>{r.kind}</span>
                                        <span className="text-truncate me-2" style={{ maxWidth: 280 }}
                                            title={r.summary}>{r.summary !== '' ? r.summary : r.mission}</span>
                                        {typeof r.tid === 'string' && r.tid !== '' &&
                                            <button type="button" className="btn btn-link btn-sm p-0 me-2"
                                                title={t('gotoTitle', { tid: r.tid })}
                                                onClick={() => this.fn_gotoTarget(r)}>
                                                {r.tid}
                                            </button>}
                                        <span className="text-muted me-2">{this.fn_leftText(r)}</span>
                                        {r.decision !== null &&
                                            <span className="badge bg-secondary me-2"
                                                title={t('sentTitle')}>{t('sent', { decision: r.decision })}</span>}
                                    </div>
                                    <div className="d-flex align-items-center mt-1">
                                        <button type="button" className="btn btn-success btn-sm me-1"
                                            title={i === 0 ? t('approveTitleFirst') : t('approveTitle')}
                                            onClick={() => this.fn_decide(r, 'approve')}>
                                            {t('approve')}{i === 0 ? ' [a]' : ''}
                                        </button>
                                        <button type="button" className="btn btn-danger btn-sm"
                                            title={i === 0 ? t('denyTitleFirst') : t('denyTitle')}
                                            onClick={() => this.fn_decide(r, 'deny')}>
                                            {t('deny')}{i === 0 ? ' [d]' : ''}
                                        </button>
                                    </div>
                                </li>))}
                        </ul>}
                </div>
            </div>
        );
    }
}

const ClssApprovalQueueTranslated = withTranslation('approvalQueue')(ClssApprovalQueue);
export { ClssApprovalQueueTranslated as ClssApprovalQueue };
export default ClssApprovalQueueTranslated;
