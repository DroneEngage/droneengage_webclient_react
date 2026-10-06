/**
 * TASK-P6-07 — ClssRunTargets: the Run tab's target strip.
 *
 * One row per world-model target of the run (the same table the map's
 * target layer + target popup render): class, state, confidence,
 * position. Candidate/confirmable targets carry the operator decisions
 * (1093 via js_operatorActions.fn_decideTarget): Confirm — and Veto
 * while an auto_with_veto window is open — plus Dismiss (confirmed by
 * dialog). "map" pans the 2D map to the fused position.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { js_operatorActions } from '../../../js/fleet/js_operatorActions.js';
import { js_leafletmap } from '../../../js/maps/js_leafletmap.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_STATE_CLS = {
    candidate: 'badge bg-warning text-dark',
    confirmed: 'badge bg-danger',
    dismissed: 'badge bg-secondary',
    served: 'badge bg-success',
};

export class ClssRunTargets extends React.Component {

    /** 1093 decision send; 'dismissed' asks a confirmation first. */
    fn_decide(p_run, p_tid, p_st, p_confirm) {
        const send = () => js_operatorActions.fn_decideTarget(p_run, p_tid, p_st);
        if (p_confirm !== true) { send(); return; }
        fn_do_modal_confirmation(
            `${p_st === 'dismissed' ? fn_T('runTgtDismiss', 'dismiss') : p_st} ${p_tid}?`,
            `${fn_T('runTgtConfirmMsg', 'send the decision to the fleet')}`,
            (p_ok) => { if (p_ok === true) send(); });
    }

    render() {
        const c_run = this.props.p_run;
        if (c_run === null || c_run === undefined) return null;
        const c_targets = c_run.targets;
        if (c_targets.length === 0) return null;
        const c_replay = (typeof this.props.p_now === 'number');

        return (
            <div className="mb-2 p-1 border rounded" data-role="run-targets">
                <div className="text-muted" style={{ fontSize: '11px' }}
                    data-role="run-targets-title">
                    {fn_T('runTargetsTitle', 'targets')}
                </div>
                {c_targets.map((t) => {
                    const c_open = (t.st === 'candidate');
                    return (
                        <div key={t.tid}
                            className="d-flex align-items-center gap-1 flex-wrap"
                            data-role="run-target" data-tid={t.tid}>
                            <span className="txt-theme-aware" style={{ fontSize: '11px' }}>
                                {t.tid}</span>
                            <span className="text-muted" style={{ fontSize: '11px' }}>
                                {t.cls}</span>
                            <span className={C_STATE_CLS[t.st] ?? 'badge bg-secondary'}
                                data-role="run-target-state">{t.st}</span>
                            <span className="text-muted" style={{ fontSize: '11px' }}>
                                {(t.conf * 100).toFixed(0)}%
                                {' · '}{t.pos[0].toFixed(5)},{t.pos[1].toFixed(5)}
                            </span>
                            <button type="button"
                                className="btn btn-sm btn-outline-info py-0 px-1"
                                style={{ fontSize: '11px' }}
                                data-role="run-target-map"
                                onClick={() => js_leafletmap.fn_PanTo_latlng(
                                    t.pos[0], t.pos[1])}>
                                {fn_T('runTgtMap', 'map')}
                            </button>
                            {c_replay !== true && c_open === true && (<React.Fragment>
                                <button type="button"
                                    className="btn btn-sm btn-outline-success py-0 px-1"
                                    style={{ fontSize: '11px' }}
                                    data-role="run-target-confirm"
                                    onClick={() => this.fn_decide(c_run.run_id, t.tid, 'confirmed', false)}>
                                    {fn_T('runTgtConfirm', 'confirm')}
                                </button>
                                <button type="button"
                                    className="btn btn-sm btn-outline-danger py-0 px-1"
                                    style={{ fontSize: '11px' }}
                                    data-role="run-target-dismiss"
                                    onClick={() => this.fn_decide(c_run.run_id, t.tid, 'dismissed', true)}>
                                    {fn_T('runTgtDismiss', 'dismiss')}
                                </button>
                            </React.Fragment>)}
                        </div>);
                })}
            </div>
        );
    }
}

export default ClssRunTargets;
