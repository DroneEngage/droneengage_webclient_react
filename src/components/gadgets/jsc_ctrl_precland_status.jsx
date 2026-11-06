import React from 'react';
import * as js_session from '../../js/state/session.js';

import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages.js'
import { js_andruavAuth } from '../../js/protocol/auth/js_andruav_auth.js'
import { subscribeUnitField } from '../../js/store/unitStore.js'


/**
 * Precision-landing status panel — the reactive content embedded inside
 * the floating <ClssPreclandDialog>. Renders the de_precland state badge
 * (DISABLED / SEARCHING / LOCKED / DEGRADED / ERROR) plus the
 * landing-safety details: slant range, fused tag count, reprojection
 * RMSE, fps (with a heartbeat dot like ClssCtrlVideoFPS), and the gate
 * reason text. The enable/disable + self-test controls are gated by
 * js_andruavAuth.fn_do_canTracking() (view mode and missing
 * CONST_ALLOW_TRACKING hide the controls).
 *
 * T7: Camera calibration requires fn_do_canConfig() (CONFIG permission),
 *     is disabled while armed or flying, shows a confirmation dialog,
 *     requires an explicitly entered square size, labels cols/rows as
 *     "inner corners", and has a Cancel button during capture.
 *
 * All fields are unit fields subscribed via subscribeUnitField, so this
 * panel re-renders on every PRECLAND_STATUS update without manual event
 * subscriptions.
 */
class ClssPreclandStatusPanel extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            // Heartbeat tick: toggles on every fps update so the dot blinks
            // like ClssCtrlVideoFPS, showing the precland status stream is
            // live.
            m_tick: 0,
            // T7: Calibration form state — square size is empty by default
            // and required.
            m_calib_cols: 9,
            m_calib_rows: 6,
            m_calib_square: '',
            m_calib_views: 20,
            m_show_confirm: false,
            m_calib_expanded: false,
        };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.m_staleTimer = null;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const p_unit = this.props.p_unit;
        const partyId = p_unit && p_unit.getPartyID ? p_unit.getPartyID() : undefined;
        if (partyId) {
            const me = this;
            const fn_onField = () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            };
            const fn_onFps = () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1, m_tick: prevState.m_tick + 1 }));
            };
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_valid_unit_feedback', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_state', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_enabled', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_fps', fn_onFps));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_rmse_px', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_range_m', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_tag_ids', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_reason', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_last_update', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_calib_status', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_calib_views_cap', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_calib_views_total', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_precland.m_calib_rms', fn_onField));
        }

        // T8: staleness must re-render even when NO status arrives (that is
        // the stale condition) - a slow interval drives the age check in
        // render.
        const me = this;
        this.m_staleTimer = setInterval(() => {
            if (me.m_flag_mounted === false) return;
            me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
        }, 1000);
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
        if (this.m_staleTimer !== null) {
            clearInterval(this.m_staleTimer);
            this.m_staleTimer = null;
        }
    }

    fn_preclandOnOff() {
        if (js_andruavAuth.fn_do_canTracking() !== true) return;
        const p_unit = this.props.p_unit;
        js_session.fn_getAndruavFacade().API_PrecisionLanding(p_unit, !(p_unit.m_precland.m_enabled === true));
    }

    fn_preclandSelfTest() {
        if (js_andruavAuth.fn_do_canTracking() !== true) return;
        js_session.fn_getAndruavFacade().API_PrecisionLandingSelfTest(this.props.p_unit);
    }

    fn_preclandCalibrateConfirm() {
        if (!this.fn_canCalibrate()) return;
        this.setState({ m_show_confirm: true });
    }

    fn_preclandCalibrate() {
        this.setState({ m_show_confirm: false });
        if (!this.fn_canCalibrate()) return;
        js_session.fn_getAndruavFacade().API_PrecisionLandingCalibrate(this.props.p_unit, {
            cols: parseInt(this.state.m_calib_cols) || 9,
            rows: parseInt(this.state.m_calib_rows) || 6,
            square_size_m: parseFloat(this.state.m_calib_square),
            views: parseInt(this.state.m_calib_views) || 20,
        });
    }

    fn_preclandCalibrateCancel() {
        js_session.fn_getAndruavFacade().API_PrecisionLandingCalibrateCancel(this.props.p_unit);
    }

    // T7: calibration requires CONFIG permission in addition to the
    // armed/flying guard and a valid square size.
    fn_canCalibrate() {
        const p_unit = this.props.p_unit;
        const calibSquareNum = parseFloat(this.state.m_calib_square);
        const calibSquareValid = !isNaN(calibSquareNum) && calibSquareNum > 0;
        const isArmedOrFlying = (p_unit && p_unit.m_isArmed === true) || (p_unit && p_unit.m_isFlying === true);
        const enabled = p_unit && p_unit.m_precland && p_unit.m_precland.m_enabled;
        return js_andruavAuth.fn_do_canTracking() === true && js_andruavAuth.fn_do_canConfig() === true
                        && !isArmedOrFlying && calibSquareValid
                        && !(enabled === true);
    }

    render() {
        const p_unit = this.props.p_unit;
        const { m_calib_cols, m_calib_rows, m_calib_square, m_calib_views, m_show_confirm, m_calib_expanded, m_tick } = this.state;

        if (p_unit === null || p_unit === undefined) return null;
        if (!p_unit.m_modules.has_precision_landing) return null;

        const v_precland = p_unit.m_precland || {};
        const hasFeedback = v_precland.m_valid_unit_feedback;
        const state = v_precland.m_state;
        const enabled = v_precland.m_enabled;
        const fps = v_precland.m_fps;
        const rmsePx = v_precland.m_rmse_px;
        const rangeM = v_precland.m_range_m;
        const tagIds = v_precland.m_tag_ids;
        const reason = v_precland.m_reason;
        const lastUpdate = v_precland.m_last_update;
        const calibStatus = v_precland.m_calib_status;
        const calibViewsCap = v_precland.m_calib_views_cap;
        const calibViewsTotal = v_precland.m_calib_views_total;
        const calibRms = v_precland.m_calib_rms;

        // T7: armed/flying guard — calibration is blocked while armed or flying.
        const isArmed = p_unit && p_unit.m_isArmed === true;
        const isFlying = p_unit && p_unit.m_isFlying === true;
        const isArmedOrFlying = isArmed || isFlying;

        const canControl = js_andruavAuth.fn_do_canTracking();
        const canConfig = js_andruavAuth.fn_do_canConfig();
        const canCalibrate = this.fn_canCalibrate();

        // T8: module sends STATUS at ~2Hz - no update for >2s means the module
        // died or the link dropped; never keep a green LOCKED badge up for a
        // dead module.
        const isStale = (hasFeedback === true) && lastUpdate > 0
                        && (Date.now() - lastUpdate) > 2000;

        let css_state = ' txt-theme-aware ';
        let state_text = 'DISABLED';
        if (isStale)
        {
            css_state = ' bg-secondary text-white ';
            state_text = 'STALE';
        }
        else switch (state)
        {
            case js_andruavMessages.CONST_PRECLAND_STATUS_SEARCHING:
                css_state = ' text-info ';
                state_text = 'SEARCHING';
                break;
            case js_andruavMessages.CONST_PRECLAND_STATUS_LOCKED:
                css_state = ' bg-success text-white fw-bold ';
                state_text = 'LOCKED';
                break;
            case js_andruavMessages.CONST_PRECLAND_STATUS_DEGRADED:
                css_state = ' bg-warning text-dark fw-bold ';
                state_text = 'DEGRADED';
                break;
            case js_andruavMessages.CONST_PRECLAND_STATUS_ERROR:
                css_state = ' bg-danger text-white fw-bold ';
                state_text = 'ERROR';
                break;
            default:
                state_text = (hasFeedback === true) ? 'DISABLED' : 'N/A';
                break;
        }

        const tag_count = (tagIds != null) ? tagIds.length : 0;
        const range_text = (rangeM != null) ? rangeM.toFixed(1) + ' m' : '--';
        const rmse_text = (rmsePx != null) ? rmsePx.toFixed(2) + ' px' : '--';
        const fps_text = (fps != null) ? Math.max(0, parseInt(fps) || 0) : null;
        const reason_text = (reason != null)
            ? (js_andruavMessages.CONST_PRECLAND_REASON_NAMES[reason] || ('code ' + reason))
            : null;

        const isCalibrating = (calibStatus === js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_CAPTURING ||
                              calibStatus === js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_COMPUTING);

        return (
            <div className="precland-status-panel">
                <div className="d-flex align-items-center mb-2">
                    <span className={"badge fs-6 bi bi-bullseye " + css_state}>{state_text}</span>
                </div>
                <div className="small">
                    <div className="d-flex justify-content-between">
                        <span>Range:</span>
                        <span style={{ fontFamily: 'monospace' }}>{range_text}</span>
                    </div>
                    <div className="d-flex justify-content-between">
                        <span>Tags:</span>
                        <span style={{ fontFamily: 'monospace' }}>{tag_count}{(tag_count > 0) ? ' [' + tagIds.join(', ') + ']' : ''}</span>
                    </div>
                    <div className="d-flex justify-content-between">
                        <span>RMSE:</span>
                        <span style={{ fontFamily: 'monospace' }}>{rmse_text}</span>
                    </div>
                    <div className="d-flex justify-content-between">
                        <span>FPS:</span>
                        <span style={{ fontFamily: 'monospace' }}>
                            {(fps_text != null)
                                ? <span style={{ display: 'inline-block', width: '3ch', textAlign: 'right' }}>{fps_text}</span>
                                : '--'}
                            {(fps_text != null) && (m_tick % 2 === 0
                                ? <span className="text-success">.</span>
                                : <span className="text-secondary">.</span>
                            )}{(fps_text != null) ? ' fps' : ''}
                        </span>
                    </div>
                    {/* T9: reason colour follows severity - NO_TARGET is normal
                        while SEARCHING, warnings amber, hard failures red. */}
                    <div className={
                            (reason === js_andruavMessages.CONST_PRECLAND_REASON_ERROR) ? 'text-danger mt-1' :
                            (reason === js_andruavMessages.CONST_PRECLAND_REASON_NO_TARGET) ? 'text-secondary mt-1' :
                            'text-warning mt-1'
                        } style={{ visibility: ((reason_text != null) && (reason !== js_andruavMessages.CONST_PRECLAND_REASON_NOMINAL)) ? 'visible' : 'hidden' }}>
                        Reason: {(reason_text != null) ? reason_text : ' '}
                    </div>
                </div>
                {(canControl === true) &&
                    <div className="d-flex gap-2 mt-3">
                        <button type="button" className={"btn btn-sm flex-fill " + ((enabled === true) ? "btn-warning" : "btn-success")} onClick={(e) => this.fn_preclandOnOff(e)}>
                            {(enabled === true) ? 'Disable' : 'Enable'}
                        </button>
                        <button type="button" className="btn btn-sm flex-fill btn-secondary" onClick={(e) => this.fn_preclandSelfTest(e)}>Self-Test</button>
                    </div>
                }

                {/* Camera calibration section — T7: requires CONFIG permission */}
                {(canControl === true && canConfig === true) &&
                    <div className="mt-3 border-top pt-2">
                        <div className="d-flex align-items-center justify-content-between mb-1">
                            <span className="text-warning small fw-bold">Camera Calibration</span>
                            <button
                                type="button"
                                className="btn btn-sm btn-link p-0 text-warning"
                                onClick={() => this.setState({ m_calib_expanded: !m_calib_expanded })}
                                title={m_calib_expanded ? 'Hide camera calibration' : 'Show camera calibration'}
                            >
                                <i className={'bi ' + (m_calib_expanded ? 'bi-chevron-up' : 'bi-chevron-down')} />
                            </button>
                        </div>

                        {m_calib_expanded && <div>
                        {/* T7: armed/flying guard warning */}
                        {isArmedOrFlying &&
                            <div className="text-danger small mb-1">
                                <i className="bi bi-exclamation-triangle me-1" />
                                Disable precision landing and disarm first.
                            </div>
                        }

                        {/* T7: enabled guard warning */}
                        {(enabled === true && !isArmedOrFlying) &&
                            <div className="text-warning small mb-1">
                                <i className="bi bi-exclamation-triangle me-1" />
                                Disable precision landing before calibrating.
                            </div>
                        }

                        {/* Calibration progress / result */}
                        {(calibStatus != null && calibStatus !== js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_IDLE) &&
                            <div className="small mb-2">
                                <div className="d-flex justify-content-between">
                                    <span>Status:</span>
                                    <span className={
                                        (calibStatus === js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_DONE) ? 'text-success fw-bold' :
                                        (calibStatus === js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_FAILED) ? 'text-danger fw-bold' :
                                        'text-info'
                                    }>
                                        {js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_NAMES[calibStatus] || ('code ' + calibStatus)}
                                    </span>
                                </div>
                                {isCalibrating &&
                                    <div className="d-flex justify-content-between">
                                        <span>Views:</span>
                                        <span style={{ fontFamily: 'monospace' }}>
                                            {calibViewsCap != null ? calibViewsCap : 0} / {calibViewsTotal != null ? calibViewsTotal : 0}
                                        </span>
                                    </div>
                                }
                                {(calibStatus === js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_DONE && calibRms != null) &&
                                    <div className="d-flex justify-content-between">
                                        <span>RMS:</span>
                                        <span style={{ fontFamily: 'monospace' }} className="text-success">{calibRms.toFixed(3)} px</span>
                                    </div>
                                }
                            </div>
                        }

                        {/* T7: Cancel button during capture */}
                        {isCalibrating &&
                            <div className="d-flex mt-1">
                                <button type="button" className="btn btn-sm btn-outline-danger w-100" onClick={(e) => this.fn_preclandCalibrateCancel(e)}>
                                    <i className="bi bi-x-circle me-1" />Cancel Calibration
                                </button>
                            </div>
                        }

                        {/* T7: Confirmation dialog */}
                        {m_show_confirm &&
                            <div className="alert alert-warning small mt-2 mb-1">
                                <div className="fw-bold mb-1">Confirm Calibration</div>
                                <div className="mb-2">
                                    This overwrites this aircraft camera calibration.
                                    Ensure the correct chessboard is in view and the
                                    camera is not moving.
                                </div>
                                <div className="d-flex gap-2">
                                    <button type="button" className="btn btn-sm btn-danger flex-fill" onClick={(e) => this.fn_preclandCalibrate(e)}>
                                        Calibrate
                                    </button>
                                    <button type="button" className="btn btn-sm btn-secondary flex-fill" onClick={(e) => this.setState({ m_show_confirm: false })}>
                                        Cancel
                                    </button>
                                </div>
                            </div>
                        }

                        {/* Calibration form — hidden while calibration is running or confirming */}
                        {!isCalibrating && !m_show_confirm &&
                            (calibStatus == null || calibStatus === js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_IDLE ||
                              calibStatus === js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_DONE ||
                              calibStatus === js_andruavMessages.CONST_PRECLAND_CALIB_STATUS_FAILED) &&
                            <div className="small">
                                <div className="row g-1 mb-1">
                                    <div className="col-6">
                                        {/* T7: labels say "inner corners" */}
                                        <label className="text-muted d-block" style={{ fontSize: '0.7rem' }}>Inner Cols</label>
                                        <input type="number" className="form-control form-control-sm" value={m_calib_cols} onChange={(e) => this.setState({ m_calib_cols: e.target.value })} min={2} max={20} />
                                    </div>
                                    <div className="col-6">
                                        <label className="text-muted d-block" style={{ fontSize: '0.7rem' }}>Inner Rows</label>
                                        <input type="number" className="form-control form-control-sm" value={m_calib_rows} onChange={(e) => this.setState({ m_calib_rows: e.target.value })} min={2} max={20} />
                                    </div>
                                </div>
                                <div className="row g-1 mb-1">
                                    <div className="col-6">
                                        {/* T7: square size is empty by default and required */}
                                        <label className="text-muted d-block" style={{ fontSize: '0.7rem' }}>
                                            Square size (m) <span className="text-danger">*</span>
                                        </label>
                                        <input
                                            type="number" step="0.001" className="form-control form-control-sm"
                                            value={m_calib_square} onChange={(e) => this.setState({ m_calib_square: e.target.value })}
                                            placeholder="measure it" min={0.001}
                                        />
                                    </div>
                                    <div className="col-6">
                                        <label className="text-muted d-block" style={{ fontSize: '0.7rem' }}>Views</label>
                                        <input type="number" className="form-control form-control-sm" value={m_calib_views} onChange={(e) => this.setState({ m_calib_views: e.target.value })} min={3} max={100} />
                                    </div>
                                </div>
                                <div className="d-flex mt-1">
                                    <button
                                        type="button"
                                        className="btn btn-sm btn-danger w-100"
                                        onClick={(e) => this.fn_preclandCalibrateConfirm(e)}
                                        disabled={!canCalibrate}
                                    >
                                        <i className="bi bi-camera me-1" />Calibrate
                                    </button>
                                </div>
                                <div className="text-muted mt-1" style={{ fontSize: '0.65rem' }}>
                                    Measure the printed chessboard square. Move the board between captures.
                                </div>
                            </div>
                        }
                        </div>}
                    </div>
                }

                {/* T7: show a note if the user has tracking but not config permission */}
                {(canControl === true && canConfig !== true) &&
                    <div className="mt-3 border-top pt-2">
                        <div className="text-warning small fw-bold mb-1">Camera Calibration</div>
                        <div className="text-muted small" style={{ fontSize: '0.65rem' }}>
                            Calibration requires CONFIG permission.
                        </div>
                    </div>
                }
            </div>
        );
    }
}

export default ClssPreclandStatusPanel;
