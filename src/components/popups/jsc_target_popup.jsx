import React from 'react';

import { js_worldModel } from '../../js/fleet/js_worldModel.js';
import { js_fleetRoster } from '../../js/fleet/js_fleetRoster.js';
import { js_dialogs } from '../../js/app/dialogService.js';
import { js_stillImageStore } from '../../js/storage/js_stillImageStore.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';

const WM_STATE_LABELS = {
    candidate: 'Candidate',
    confirmed: 'Confirmed',
    dismissed: 'Dismissed',
    served: 'Served',
};
const WM_STATE_CLASSES = {
    candidate: 'text-warning',
    confirmed: 'text-danger',
    dismissed: 'text-secondary',
    served: 'text-success',
};

/** P4B-08 — the auto_with_veto correlation window: an image reply older
 *  than this is never attached to the request. */
const WM_IMAGE_WINDOW_MS = 30000;

/**
 * P4A-08 — target popup for the world-model map layer (portaled by
 * <MapPopupHost/> kind 'target'). Shows the fused position, state,
 * confidence and the member detections (source vehicle, event time,
 * event id) and lets the operator Confirm / Dismiss — a 1093 decision
 * goes out after a confirmation dialog.
 * P4B-08 — also shows the class's confirmation policy and, while an
 * auto_with_veto window is open, a live countdown with a
 * Confirm-now/Veto pair (veto maps to a 'dismissed' decision). The
 * Request-image action asks the newest detection's source unit for one
 * still (takeImage2, gcs-small); the reply lands in js_stillImageStore
 * and is attached here by party id + the request timestamp.
 */
export class ClssTargetPopup extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_refresh: 0,
            m_image_req: null,   // {party_id, at} — the pending image request
            m_image_url: null,   // object URL of the correlated still
        };
        this.m_tick = null;      // 1 s countdown ticker (veto window only)
    }

    fn_onModelChanged() {
        this.setState((s) => ({ m_refresh: s.m_refresh + 1 }));
    }

    /** 1 s self-refresh while a veto countdown is on screen. */
    fn_armCountdown(p_need) {
        if (p_need === true && this.m_tick === null) {
            this.m_tick = setInterval(() => this.fn_onModelChanged(), 1000);
        } else if (p_need !== true && this.m_tick !== null) {
            clearInterval(this.m_tick);
            this.m_tick = null;
        }
    }

    componentWillUnmount() {
        this.fn_armCountdown(false);
        if (this.state.m_image_url !== null) URL.revokeObjectURL(this.state.m_image_url);
    }

    fn_decide(p_st) {
        const tid = this.props.p_tid;
        const run = this.props.p_run;
        const verb = p_st === 'confirmed' ? 'Confirm' : 'Dismiss';
        js_dialogs.fn_showConfirmationDialog({
            p_title: verb + ' target',
            p_message: verb + ' target ' + tid + '?',
            p_yesCaption: verb,
            p_noCaption: 'Cancel',
            p_style: 'default',
            p_callback: (p_ok) => {
                if (p_ok === true) js_worldModel.fn_decide(run, tid, p_st);
            },
        });
    }

    /** P4B-08 — ask the newest detection's source unit for one still. */
    fn_requestImage() {
        const req = js_worldModel.fn_requestImage(this.props.p_run, this.props.p_tid);
        if (req === null) return;
        this.setState({ m_image_req: req });
        this.fn_pollImage(req);
    }

    /** A still-images change: re-check while this popup's request is open. */
    fn_onImagesChanged() {
        const req = this.state.m_image_req;
        if (req !== null) this.fn_pollImage(req);
    }

    /**
     * Correlate the reply: the newest stored still from the requesting
     * unit whose timestamp falls inside the request window (the store
     * stamps records at receive time — vehicle + time identifies it).
     */
    fn_pollImage(p_req) {
        js_stillImageStore.fn_getImages(p_req.party_id).then((images) => {
            if (this.state.m_image_req !== p_req) return;     // superseded
            const hit = [...images].reverse().find((img) =>
                img.timestamp >= p_req.at - 1000 &&
                img.timestamp <= p_req.at + WM_IMAGE_WINDOW_MS);
            if (hit === undefined) return;
            if (this.state.m_image_url !== null) {
                URL.revokeObjectURL(this.state.m_image_url);
            }
            this.setState({
                m_image_req: null,
                m_image_url: URL.createObjectURL(hit.blob),
            });
        }).catch(() => {});
    }

    render() {
        const detail = js_worldModel.fn_targetDetail(this.props.p_run, this.props.p_tid);
        if (detail === null || detail === undefined) {
            this.fn_armCountdown(false);
            return (
                <div className="col-12">
                    <p className="text-warning margin_zero">target gone</p>
                </div>
            );
        }
        const t = detail.target;
        const stClass = WM_STATE_CLASSES[t.st] ?? 'text-warning';
        const stLabel = WM_STATE_LABELS[t.st] ?? t.st;

        // P4B-08 — the class policy line + the veto countdown
        const pol = js_worldModel.fn_policyFor(t.cls);
        const veto_ms = js_worldModel.fn_vetoRemaining(this.props.p_run, this.props.p_tid);
        this.fn_armCountdown(veto_ms !== null);
        let policy_label = 'operator confirm';
        if (pol.kind === 'auto') {
            policy_label = pol.min_conf > 0
                ? 'auto ≥ ' + (pol.min_conf * 100).toFixed(0) + '%' : 'auto';
        } else if (pol.kind === 'k_sources_within') {
            policy_label = pol.k + ' sources within ' + pol.d_m + 'm';
        } else if (pol.kind === 'auto_with_veto') {
            policy_label = 'auto in ' + pol.s + 's';
        }
        const veto_label = (veto_ms !== null)
            ? ' · ' + Math.ceil(veto_ms / 1000) + 's left (' + t.veto_clock + ' clock)'
            : '';

        const srcRows = detail.detections.map((d) => (
            <div key={'wd' + d.id} className="row">
                <div className="col-12 padding_zero">
                    <p className="text-white margin_zero smaller3">
                        {js_fleetRoster.fn_unitName(d.src)}
                        <span className="text-muted"> — {d.id}</span>
                    </p>
                    <p className="text-muted margin_zero smaller3">
                        {d.t > 0 ? 't=' + d.t + 'ms' : 'no fleet t'}
                        {' · unc '}{d.unc_m}m{' · conf '}{(d.conf * 100).toFixed(0)}%
                    </p>
                </div>
            </div>
        ));

        // P4B-08 — a candidate inside a veto window gets the
        // Confirm-now / Veto pair (veto = a 'dismissed' decision);
        // anything else keeps the plain Confirm / Dismiss pair. A later
        // 'confirmed' cannot undo 'served' — Confirm stays disabled.
        const veto_pending = t.st === 'candidate' && veto_ms !== null;
        const buttons = (veto_pending === true) ? (
            <div className="row mt-2">
                <div className="col-6 p-1">
                    <button type="button"
                            className="btn btn-sm btn-danger w-100"
                            onClick={() => this.fn_decide('confirmed')}>
                        Confirm now
                    </button>
                </div>
                <div className="col-6 p-1">
                    <button type="button"
                            className="btn btn-sm btn-warning w-100"
                            onClick={() => this.fn_decide('dismissed')}>
                        Veto
                    </button>
                </div>
            </div>
        ) : (
            <div className="row mt-2">
                <div className="col-6 p-1">
                    <button type="button"
                            className="btn btn-sm btn-danger w-100"
                            disabled={t.st === 'confirmed' || t.st === 'served'}
                            onClick={() => this.fn_decide('confirmed')}>
                        Confirm
                    </button>
                </div>
                <div className="col-6 p-1">
                    <button type="button"
                            className="btn btn-sm btn-secondary w-100"
                            disabled={t.st === 'dismissed'}
                            onClick={() => this.fn_decide('dismissed')}>
                        Dismiss
                    </button>
                </div>
            </div>
        );

        const image_block = (this.state.m_image_url !== null) ? (
            <div className="row mt-1">
                <div className="col-12 padding_zero">
                    <img src={this.state.m_image_url} alt="target still"
                         className="w-100 rounded" />
                </div>
            </div>
        ) : (this.state.m_image_req !== null) ? (
            <div className="row mt-1">
                <div className="col-12 padding_zero">
                    <p className="text-muted margin_zero smaller3">image requested…</p>
                </div>
            </div>
        ) : null;

        return (
            <div className="col-12 text-justified">
                <EventBridge eventName={'EE_worldModelChanged'} onEvent={() => this.fn_onModelChanged()} />
                <EventBridge eventName={'EE_stillImagesChanged'} onEvent={() => this.fn_onImagesChanged()} />
                <div className="row">
                    <p className="bg-success text-white mb-1 padding_zero">
                        <span className="smaller2">
                            {t.cls} — <span className={stClass}>{stLabel}</span>
                        </span>
                    </p>
                </div>
                <div className="row">
                    <div className="col-12 padding_zero">
                        <p className="text-white margin_zero smaller3">
                            lat:{t.pos[0].toFixed(6)} lng:{t.pos[1].toFixed(6)}
                            {' · ±'}{t.unc_m}m{' · '}{(t.conf * 100).toFixed(0)}%
                        </p>
                        <p className="text-muted margin_zero smaller3">tid {t.tid}</p>
                        <p className="text-info margin_zero smaller3">
                            policy: {policy_label}{veto_label}
                            <span className="text-muted"> · by {t.state_by}</span>
                        </p>
                    </div>
                </div>
                <div className="row mt-1">
                    <div className="col-12 padding_zero">
                        <p className="text-info margin_zero smaller3">
                            sources ({t.members.length})
                        </p>
                    </div>
                </div>
                {srcRows}
                {image_block}
                {buttons}
                <div className="row mt-1">
                    <div className="col-12 p-1">
                        <button type="button"
                                className="btn btn-sm btn-outline-info w-100"
                                disabled={this.state.m_image_req !== null}
                                onClick={() => this.fn_requestImage()}>
                            Request image
                        </button>
                    </div>
                </div>
            </div>
        );
    }
}

export default ClssTargetPopup;
