import React from 'react';

import { js_worldModel } from '../../js/fleet/js_worldModel.js';
import { js_fleetRoster } from '../../js/fleet/js_fleetRoster.js';
import { js_dialogs } from '../../js/app/dialogService.js';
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

/**
 * P4A-08 — target popup for the world-model map layer (portaled by
 * <MapPopupHost/> kind 'target'). Shows the fused position, state,
 * confidence and the member detections (source vehicle, event time,
 * event id) and lets the operator Confirm / Dismiss — a 1093 decision
 * goes out after a confirmation dialog.
 */
export class ClssTargetPopup extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_refresh: 0 };
    }

    fn_onModelChanged() {
        this.setState((s) => ({ m_refresh: s.m_refresh + 1 }));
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

    render() {
        const detail = js_worldModel.fn_targetDetail(this.props.p_run, this.props.p_tid);
        if (detail === null || detail === undefined) {
            return (
                <div className="col-12">
                    <p className="text-warning margin_zero">target gone</p>
                </div>
            );
        }
        const t = detail.target;
        const stClass = WM_STATE_CLASSES[t.st] ?? 'text-warning';
        const stLabel = WM_STATE_LABELS[t.st] ?? t.st;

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

        return (
            <div className="col-12 text-justified">
                <EventBridge eventName={'EE_worldModelChanged'} onEvent={() => this.fn_onModelChanged()} />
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
                <div className="row mt-2">
                    <div className="col-6 p-1">
                        <button type="button"
                                className="btn btn-sm btn-danger w-100"
                                disabled={t.st === 'confirmed'}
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
            </div>
        );
    }
}

export default ClssTargetPopup;
