/**
 * TASK-P4B-09 — the GCS approval queue.
 *
 * A floating panel (mounted on the main page and the planning page)
 * listing every pending approval request the fleet's 1087 status
 * reports, oldest first: vehicle, kind badge (confirm / launch / drop /
 * activate), summary, a target link that pans the map and opens the
 * target popup, and the vehicle-provided `left_s` countdown (shown
 * verbatim - the vehicle's clock owns the timeout, the GCS never
 * recomputes it) plus what the timeout means ('operator' policy:
 * timeout denies; 'auto_with_veto': auto-approves).
 *
 * Approve/Deny send an addressed 1090 `sys.approval` through
 * js_approvalQueue, which keeps resending until the request leaves the
 * status; a row reports 'sent' -> 'retrying' while that is in flight,
 * then lingers a few seconds as 'acknowledged' — or 'too late - vehicle
 * already denied' when the request's own countdown had hit 0 first.
 *
 * P6-07: `p_docked` renders the same panel inline (sticky, full width)
 * for the Run tab instead of the floating box; the component stays
 * mounted (and its keys/events live) even with an empty queue.
 * Keys: [j]/[k] move the selection, [a]/[d] decide the SELECTED row,
 * Enter opens details (pans the map + opens the target popup for rows
 * with a tid, and toggles the inline detail line). A modal dialog owns
 * the keys while it is open - Esc/cancel there never sends. `launch`,
 * `action` (drop) and `activate` decisions ask a second confirmation.
 * Rows with a tid show the newest detection's still when the store
 * already has one, else a Request-image button (P4B-08 correlation).
 *
 * Only ONE mounted instance owns the keyboard (g_keysOwner) - the Run
 * tab can mount a docked copy next to the floating one.
 */
import React from 'react';
import Draggable from 'react-draggable';
import { withTranslation } from 'react-i18next';

import { EVENTS as js_event } from '../../js/events/js_eventList.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';
import { fn_do_modal_confirmation } from '../../js/app/js_main.js';
import { fn_getDialogState } from '../../js/app/dialogService.js';
import { js_approvalQueue } from '../../js/fleet/js_approvalQueue.js';
import { js_worldModel } from '../../js/fleet/js_worldModel.js';
import { js_leafletmap } from '../../js/maps/js_leafletmap.js';
import { js_stillImageStore } from '../../js/storage/js_stillImageStore.js';
import * as mapPopupService from '../../js/services/map/mapPopupService.js';
import { fn_wmDetLess } from '../../js/core/mission/worldModel';

/** P4B-08 — the image-reply correlation window (same as the popup's). */
const WM_IMAGE_WINDOW_MS = 30000;

/** P6-07 — kind badge: unicode glyph + bootstrap class + label key. */
const C_KIND_BADGE = {
    confirm:  { cls: 'badge bg-primary',          icon: '✓', lbl: 'kindConfirm' },
    launch:   { cls: 'badge bg-warning text-dark', icon: '▲', lbl: 'kindLaunch' },
    action:   { cls: 'badge bg-danger',            icon: '▼', lbl: 'kindDrop' },
    activate: { cls: 'badge bg-info text-dark',    icon: '●', lbl: 'kindActivate' },
};

// P6-07 — a single mounted instance owns the queue's keyboard model,
// so a docked copy next to the floating one never double-decides
let g_keysOwner = null;
// P6-07 — a docked instance on the VISIBLE Run tab sets this so the
// page's floating copy hides instead of duplicating the same rows
// (workspace panes stay mounted, so visibility — not mount — is the
// signal; the floating copy's 1 s tick picks the flag up)
let g_dockedActive = false;

class ClssApprovalQueue extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_collapsed: false,
            m_sel: 0,            // selection index into fn_pending() rows
            m_expanded: {},      // row key -> bool (inline details)
        };
        this.m_flag_mounted = false;
        this.m_own_keys = false;
        this.m_tick = null;
        this.m_imgs = {};        // row key -> {url, req, party, at}
        this.m_panelRef = React.createRef();
        this.key = Math.random().toString();
        this.fn_onKey = this.fn_onKey.bind(this);
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // the first mounted instance takes the keys until it unmounts
        if (g_keysOwner === null) g_keysOwner = this;
        this.m_own_keys = (g_keysOwner === this);
        // the countdown text follows the statuses' left_s - repaint once
        // a second like the store's own scan
        this.m_tick = setInterval(() => this.fn_update(), 1000);
        document.addEventListener('keydown', this.fn_onKey);
        this.fn_syncDocked();
        this.fn_update();
    }

    componentDidUpdate() {
        this.fn_syncDocked();
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.props.p_docked === true) g_dockedActive = false;
        if (g_keysOwner === this) g_keysOwner = null;
        if (this.m_tick !== null) {
            clearInterval(this.m_tick);
            this.m_tick = null;
        }
        document.removeEventListener('keydown', this.fn_onKey);
        for (const key of Object.keys(this.m_imgs)) {
            const e = this.m_imgs[key];
            if (e.url !== null && e.url !== undefined) URL.revokeObjectURL(e.url);
        }
        this.m_imgs = {};
    }

    /** the docked copy publishes its tab's visibility for the floats. */
    fn_syncDocked() {
        if (this.props.p_docked === true) {
            g_dockedActive = (this.props.p_active === true);
        }
    }

    fn_update() {
        if (this.m_flag_mounted === false) return;
        this.fn_syncImages();
        const n = js_approvalQueue.fn_pending().length;
        this.setState((s) => ({
            m_update: s.m_update + 1,
            m_sel: n === 0 ? 0 : Math.min(s.m_sel, n - 1),
        }));
    }

    /**
     * Keys - only while the queue has pending rows and no modal dialog
     * is open (a confirmation owns Esc/Enter/the letters; 'a' must not
     * slip a second decision past it). [j]/[k] move, [a]/[d] decide the
     * selected row, Enter opens its details.
     */
    fn_onKey(p_ev) {
        if (this.m_own_keys !== true) return;
        if (p_ev.ctrlKey === true || p_ev.altKey === true || p_ev.metaKey === true) return;
        const t = p_ev.target;
        if (t !== null && t !== undefined &&
            (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
             t.tagName === 'SELECT' || t.isContentEditable === true)) return;
        // P6-07 — an open modal owns the keys (cancel paths never send)
        if (fn_getDialogState().activeDialog !== null) return;
        const k = (typeof p_ev.key === 'string') ? p_ev.key.toLowerCase() : '';
        const rows = js_approvalQueue.fn_pending();
        if (rows.length === 0) return;
        const sel = Math.min(this.state.m_sel, rows.length - 1);
        if (k === 'j' || k === 'k') {
            p_ev.preventDefault();
            this.setState({ m_sel: Math.max(0, Math.min(rows.length - 1, sel + (k === 'j' ? 1 : -1))) });
            return;
        }
        if (k === 'a' || k === 'd') {
            p_ev.preventDefault();
            this.fn_decide(rows[sel], k === 'a' ? 'approve' : 'deny');
            return;
        }
        if (k === 'enter') {
            // a focused button keeps its native Enter=click
            if (t !== null && t !== undefined && t.tagName === 'BUTTON') return;
            p_ev.preventDefault();
            this.fn_openDetails(rows[sel]);
        }
    }

    /**
     * Decide one request; 'launch', 'action' (drop) and 'activate'
     * decisions go through a confirmation dialog first (the effect
     * reaches hardware). Esc/cancel calls back with false -> no send.
     */
    fn_decide(p_row, p_decision) {
        const { t } = this.props;
        const Me = this;
        const send = () => js_approvalQueue.fn_decide(p_row, p_decision);
        if (p_row.kind === 'launch' || p_row.kind === 'action' || p_row.kind === 'activate') {
            fn_do_modal_confirmation(
                t('confirmTitle'),
                t('confirmMsg', {
                    decision: p_decision === 'approve' ? t('approve') : t('deny'),
                    kind: this.fn_kindLabel(p_row.kind),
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

    /** '' run -> the world model's active run (same pick fn_targets makes). */
    fn_rowRun(p_row) {
        return (p_row.run !== '' ? p_row.run : null) ?? js_worldModel.fn_activeRun();
    }

    /** pan the map to the request's target and open its popup. */
    fn_gotoTarget(p_row) {
        if (typeof p_row.tid !== 'string' || p_row.tid === '') return;
        const run = this.fn_rowRun(p_row);
        const targets = js_worldModel.fn_targets(run);
        const hit = targets.find((x) => x !== null && x !== undefined && x.tid === p_row.tid);
        const pos = (hit !== null && hit !== undefined && Array.isArray(hit.pos)) ? hit.pos : null;
        if (pos === null || pos.length < 2 ||
            typeof pos[0] !== 'number' || typeof pos[1] !== 'number') return;
        js_leafletmap.fn_PanTo_latlng(pos[0], pos[1]);
        // P6-07 — same popup the map layer opens on a marker click;
        // no-op when no map adapter is live (planning page)
        mapPopupService.fn_openPopup('target',
            { p_run: run, p_tid: p_row.tid },
            pos[0], pos[1], { ignoreMouseOut: true });
    }

    /** Enter on a row: expand/collapse its detail line + map details. */
    fn_openDetails(p_row) {
        const ex = { ...this.state.m_expanded };
        ex[p_row.key] = ex[p_row.key] !== true;
        this.setState({ m_expanded: ex });
        if (typeof p_row.tid === 'string' && p_row.tid !== '') {
            this.fn_gotoTarget(p_row);
        }
    }

    fn_kindLabel(p_kind) {
        const { t } = this.props;
        const b = C_KIND_BADGE[p_kind];
        return (b !== undefined) ? t(b.lbl) : p_kind;
    }

    /** P6-07 — the kind badge: glyph + translated label (kind 'action'
     *  is the payload drop; 'confirm' is a target confirmation). */
    fn_kindBadge(p_kind) {
        const { t } = this.props;
        const b = C_KIND_BADGE[p_kind];
        if (b === undefined) {
            return <span className="badge bg-secondary me-2">{p_kind}</span>;
        }
        return <span className={b.cls + ' me-2'}>{b.icon} {t(b.lbl)}</span>;
    }

    /**
     * The vehicle-provided countdown verbatim + what running out means:
     * 'operator' waits for us (timeout denies), 'auto_with_veto' flips
     * to approved on its own (auto-approves).
     */
    fn_leftText(p_row) {
        const { t } = this.props;
        if (typeof p_row.left_s !== 'number') return '';
        let base;
        if (typeof p_row.timeout_s === 'number' && p_row.timeout_s > 0) {
            base = t('leftOf', { left: Math.max(0, Math.round(p_row.left_s)), total: Math.round(p_row.timeout_s) });
        } else {
            base = t('left', { left: Math.max(0, Math.round(p_row.left_s)) });
        }
        return base + ' · ' +
            t(p_row.policy === 'auto_with_veto' ? 'policyAutoVeto' : 'policyOperator');
    }

    // ------------------------------------------------------------------
    // P6-07 — row images (P4B-08 correlation: newest still from the
    // newest detection's source unit inside req.at-1s .. +WM_IMAGE_WINDOW_MS)
    // ------------------------------------------------------------------

    /**
     * Start an image probe for tid rows that have none, drop entries
     * whose row left the queue (revoking their object URL).
     */
    fn_syncImages() {
        const rows = js_approvalQueue.fn_pending();
        const live = {};
        for (const r of rows) {
            if (typeof r.tid !== 'string' || r.tid === '') continue;
            live[r.key] = true;
            if (this.m_imgs[r.key] === undefined) this.fn_probeImage(r);
        }
        for (const key of Object.keys(this.m_imgs)) {
            if (live[key] === true) continue;
            const e = this.m_imgs[key];
            if (e.url !== null && e.url !== undefined) URL.revokeObjectURL(e.url);
            delete this.m_imgs[key];
        }
    }

    /** The source unit the same target's image request would go to. */
    fn_imageParty(p_row) {
        const detail = js_worldModel.fn_targetDetail(this.fn_rowRun(p_row), p_row.tid);
        if (detail !== null && detail !== undefined && detail.detections.length > 0) {
            const newest = [...detail.detections].sort(fn_wmDetLess).pop();
            if (newest !== undefined && typeof newest.src === 'string') return newest.src;
        }
        return p_row.party;
    }

    /** A still may already be stored - anchor on when the request surfaced. */
    fn_probeImage(p_row) {
        const e = this.m_imgs[p_row.key] = {
            url: null,
            req: null,
            party: this.fn_imageParty(p_row),
            at: (typeof p_row.seen_ms === 'number' && p_row.seen_ms > 0)
                ? p_row.seen_ms : Date.now(),
        };
        this.fn_attachStill(p_row.key, e.party, e.at);
    }

    /** 'Request image' button: ask the unit, then poll the still store. */
    fn_requestImage(p_row) {
        const req = js_worldModel.fn_requestImage(this.fn_rowRun(p_row), p_row.tid);
        if (req === null) return;
        const e = this.m_imgs[p_row.key] ?? {};
        e.url = e.url ?? null;
        e.req = req;
        e.party = req.party_id;
        e.at = req.at;
        this.m_imgs[p_row.key] = e;
        this.fn_attachStill(p_row.key, e.party, e.at);
        this.fn_update();
    }

    /** EE_stillImagesChanged: re-correlate every row still waiting. */
    fn_onImagesChanged() {
        const now = Date.now();
        for (const key of Object.keys(this.m_imgs)) {
            const e = this.m_imgs[key];
            if (e.url !== null || e.party === undefined) continue;
            if (now - e.at > WM_IMAGE_WINDOW_MS) continue;   // window closed
            this.fn_attachStill(key, e.party, e.at);
        }
    }

    /**
     * Correlate like jsc_target_popup.fn_pollImage: the newest stored
     * still from the source unit whose receive timestamp falls inside
     * the anchor window (the store stamps records at receive time).
     */
    fn_attachStill(p_key, p_party, p_at) {
        const e = this.m_imgs[p_key];
        if (e === undefined || e.url !== null) return;
        js_stillImageStore.fn_getImages(p_party).then((images) => {
            if (this.m_imgs[p_key] !== e || e.url !== null) return;  // superseded
            const hit = [...images].reverse().find((img) =>
                img.timestamp >= p_at - 1000 &&
                img.timestamp <= p_at + WM_IMAGE_WINDOW_MS);
            if (hit === undefined) return;
            e.req = null;
            e.url = URL.createObjectURL(hit.blob);
            this.fn_update();
        }).catch(() => {});
    }

    fn_renderImage(p_row) {
        const { t } = this.props;
        const e = this.m_imgs[p_row.key];
        if (e !== undefined && e.url !== null && e.url !== undefined) {
            return (
                <img src={e.url} alt={t('imgAlt', { tid: p_row.tid })}
                    title={t('imgAlt', { tid: p_row.tid })}
                    className="approval-queue-thumb me-2"
                    role="button" tabIndex={0}
                    onClick={() => this.fn_gotoTarget(p_row)}
                    onKeyDown={(ev) => {
                        if (ev.key !== 'Enter') return;
                        // keep the document-level Enter (selected-row details) out of this
                        ev.stopPropagation();
                        this.fn_gotoTarget(p_row);
                    }} />
            );
        }
        if (e !== undefined && e.req !== null && e.req !== undefined) {
            return <span className="text-muted me-2 small">{t('imageReq')}</span>;
        }
        return (
            <button type="button" className="btn btn-outline-info btn-sm py-0 me-2"
                title={t('reqImageTitle')}
                onClick={() => this.fn_requestImage(p_row)}>
                {t('reqImage')}
            </button>
        );
    }

    fn_renderDetails(p_row) {
        const { t } = this.props;
        if (this.state.m_expanded[p_row.key] !== true) return null;
        return (
            <div className="approval-queue-details small text-muted mt-1">
                {t('detailReq')}: {p_row.req}
                {p_row.mission !== '' && <> · {t('detailMission')}: {p_row.mission}</>}
                {p_row.action !== null && p_row.action !== undefined &&
                    <> · {t('detailAction')}: {p_row.action}</>}
                {p_row.policy !== '' && <> · {t('detailPolicy')}: {p_row.policy}</>}
                {typeof p_row.timeout_s === 'number' &&
                    <> · {t('detailTimeout')}: {Math.round(p_row.timeout_s)}s</>}
            </div>
        );
    }

    render() {
        const { t } = this.props;
        const rows = js_approvalQueue.fn_pending();
        const resolved = js_approvalQueue.fn_resolved();
        const docked = this.props.p_docked === true;
        // the floating copy yields while a docked one is on the visible
        // Run tab — the same store's rows would render twice otherwise
        const hidden = (docked !== true) && (g_dockedActive === true);
        const sel = Math.min(this.state.m_sel, Math.max(0, rows.length - 1));
        // P6-07 — keep the shell mounted so keys/events stay
        // alive; an empty queue takes no space in either mode
        const panel = (hidden === true || (rows.length === 0 && resolved.length === 0))
            ? null
            : <div className="card approval-queue-panel txt-theme-aware" ref={this.m_panelRef}>
                        <div className="card-header d-flex align-items-center py-1 px-2 js-draggable-handle">
                            {rows.length > 0 &&
                                <span className="badge bg-danger me-2">{rows.length}</span>}
                            <span className="fw-bold">{t('title')}</span>
                            <span className="text-muted ms-2 small">{t('hint')}</span>
                            <button type="button" className="btn btn-outline-secondary btn-sm ms-auto py-0"
                                onClick={() => this.setState({ m_collapsed: !this.state.m_collapsed })}>
                                {this.state.m_collapsed ? '+' : '−'}
                            </button>
                        </div>
                        {this.state.m_collapsed !== true && rows.length > 0 &&
                            <ul className="list-group list-group-flush">
                                {rows.map((r, i) => (
                                    <li key={r.key}
                                        className={'list-group-item py-1 px-2 approval-queue-row' +
                                            (i === sel ? ' approval-queue-row-selected' : '')}
                                        data-role="approval-row" data-kind={r.kind}
                                        role="button" tabIndex={0}
                                        onClick={() => this.setState({ m_sel: i })}
                                        onKeyDown={(ev) => {
                                            if (ev.key !== 'Enter') return;
                                            // act on THIS row; the document-level
                                            // Enter would open the previously selected one
                                            ev.stopPropagation();
                                            this.setState({ m_sel: i });
                                            this.fn_openDetails(r);
                                        }}>
                                        <div className="d-flex align-items-center flex-wrap">
                                            <span className="fw-bold me-2">{r.unit_name}</span>
                                            {this.fn_kindBadge(r.kind)}
                                            <span className="text-truncate me-2" style={{ maxWidth: 280 }}
                                                title={r.summary}>{r.summary !== '' ? r.summary : r.mission}</span>
                                            {typeof r.tid === 'string' && r.tid !== '' &&
                                                <button type="button" className="btn btn-link btn-sm p-0 me-2"
                                                    title={t('gotoTitle', { tid: r.tid })}
                                                    onClick={(ev) => { ev.stopPropagation(); this.fn_gotoTarget(r); }}>
                                                    {r.tid}
                                                </button>}
                                            {typeof r.tid === 'string' && r.tid !== '' &&
                                                this.fn_renderImage(r)}
                                            <span className="text-muted me-2">{this.fn_leftText(r)}</span>
                                            {r.decision !== null &&
                                                <span className="badge bg-secondary me-2"
                                                    title={t('sentTitle')}>
                                                    {t(r.decision_state === 'retrying' ? 'retrying' : 'sent',
                                                        { decision: r.decision })}
                                                </span>}
                                        </div>
                                        <div className="d-flex align-items-center mt-1">
                                            <button type="button" className="btn btn-success btn-sm me-1"
                                                title={i === sel ? t('approveTitleSel') : t('approveTitle')}
                                                onClick={(ev) => { ev.stopPropagation(); this.fn_decide(r, 'approve'); }}>
                                                {t('approve')}{i === sel ? ' [a]' : ''}
                                            </button>
                                            <button type="button" className="btn btn-danger btn-sm me-1"
                                                title={i === sel ? t('denyTitleSel') : t('denyTitle')}
                                                onClick={(ev) => { ev.stopPropagation(); this.fn_decide(r, 'deny'); }}>
                                                {t('deny')}{i === sel ? ' [d]' : ''}
                                            </button>
                                            <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                                                title={t('detailsTitle')}
                                                onClick={(ev) => { ev.stopPropagation(); this.fn_openDetails(r); }}>
                                                {this.state.m_expanded[r.key] === true ? '▾' : '▸'}
                                            </button>
                                        </div>
                                        {this.fn_renderDetails(r)}
                                    </li>))}
                            </ul>}
                        {this.state.m_collapsed !== true && resolved.length > 0 &&
                            <ul className="list-group list-group-flush">
                                {resolved.map((r) => (
                                    <li key={'res-' + r.key}
                                        className="list-group-item py-1 px-2 approval-queue-row approval-queue-resolved"
                                        data-role="approval-resolved" data-outcome={r.outcome}>
                                        <span className="me-2">{r.unit_name}</span>
                                        {this.fn_kindBadge(r.kind)}
                                        <span className={r.outcome === 'too_late' ? 'text-warning' : 'text-muted'}>
                                            {t(r.outcome === 'too_late' ? 'tooLate' : 'acknowledged',
                                                { decision: r.decision })}
                                        </span>
                                    </li>))}
                            </ul>}
                    </div>;
        return (
            <div className={docked ? 'approval-queue-docked' : 'approval-queue-container'}
                data-role="approval-queue">
                <EventBridge eventName={js_event.EE_approvalQueueUpdated} onEvent={() => this.fn_update()} />
                <EventBridge eventName={js_event.EE_stillImagesChanged} onEvent={() => this.fn_onImagesChanged()} />
                {(panel === null || docked === true)
                    // the docked copy is a sticky inline strip - no drag
                    ? panel
                    // the floating copy drags by its header; the card (not
                    // the container) carries the Draggable so its translate
                    // never fights the container's centring transform
                    : <Draggable nodeRef={this.m_panelRef}
                        handle=".js-draggable-handle"
                        cancel="button, input, textarea, select, option, a">
                        {panel}
                    </Draggable>}
            </div>
        );
    }
}

const ClssApprovalQueueTranslated = withTranslation('approvalQueue')(ClssApprovalQueue);
export { ClssApprovalQueueTranslated as ClssApprovalQueue };
export default ClssApprovalQueueTranslated;
