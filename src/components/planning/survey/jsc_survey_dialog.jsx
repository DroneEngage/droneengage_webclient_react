import React from 'react';
import ReactDOM from 'react-dom';
import Draggable from 'react-draggable';
import { withTranslation } from 'react-i18next';

import { fn_closeDialog as fn_closeDialogService } from '../../../js/app/dialogService.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_surveyManager } from '../../../js/plan/js_survey_manager.js';
import {
    fn_normalizeSurveyParams, fn_longestEdgeHeading, fn_compassName,
    CONST_SURVEY_MAX_WAYPOINTS,
} from '../../../js/plan/js_plan_survey.js';
import ClssDialogBase from '../../dialogs/jsc_dialog_base.jsx';

function fn_formatDistance(p_m) {
    return p_m >= 1000 ? `${(p_m / 1000).toFixed(2)} km` : `${Math.round(p_m)} m`;
}

function fn_formatArea(p_m2) {
    return p_m2 >= 10000 ? `${(p_m2 / 10000).toFixed(2)} ha` : `${Math.round(p_m2)} m²`;
}

function fn_formatDuration(p_s) {
    const m = Math.floor(p_s / 60), s = Math.round(p_s % 60);
    return m > 0 ? `${m} min ${s} s` : `${s} s`;
}

/**
 * Survey (zigzag waypoints) parameters panel.
 *
 * Non-modal on purpose: a draggable card floating beside the map without a
 * backdrop, so the live preview drawn by js_surveyManager stays visible and
 * the border can still be reshaped with the map edit tool while the panel
 * is open. Uses the shared dialog chrome (ClssDialogBase): drag by the
 * header, minimize, opacity-on-hover with the transparency toggle.
 *
 * dialogProps: { p_layer } - survey border or fence polygon/rectangle/circle.
 */
class ClssSurveyDialog extends ClssDialogBase {
    constructor(props) {
        super(props);
        this.m_layer = null;
        this.m_opacityInit = false;
        this.state = {
            ...this.state,
            m_update: 0,   // bumped by js_surveyManager to re-render the preview stats
            params: null,
            mode: 'append',
            keep_border: true,
            error: null,
        };
    }

    componentDidMount() {
        super.componentDidMount();
        const c_layer = this.props.dialogProps ? this.props.dialogProps.p_layer : null;
        if (!c_layer) return;
        this.m_layer = c_layer;

        const c_hasOld = js_surveyManager.fn_getLiveSteps(c_layer).length > 0;
        const fn_bump = () => this.setState((p) => ({ m_update: p.m_update + 1 }));
        js_surveyManager.fn_attachDialog(c_layer, fn_bump);
        // the target line follows the selected mission while the panel is open
        this.m_unsubStore = js_opStore.fn_subscribe(fn_bump);
        this.setState({
            params: js_surveyManager.fn_getSavedParams(c_layer),
            mode: c_hasOld ? 'regenerate' : 'append',
        });
    }

    componentDidUpdate() {
        this.fn_updatePreview();
        // first render returned null (no params yet), so the base's mount-time
        // fn_initDialog saw no node — wire the hover opacity once it exists
        if (this.m_opacityInit !== true && this.modalRef.current) {
            this.m_opacityInit = true;
            this.fn_initDialog();
        }
    }

    componentWillUnmount() {
        this.m_unsubStore?.();
        js_surveyManager.fn_detachDialog(this.m_layer);
    }

    /** no unit context — the goto button stays hidden */
    fn_getCurrentPartyID() {
        return null;
    }

    fn_updatePreview() {
        if (!this.m_layer || !this.state.params) return;
        const c_result = js_surveyManager.fn_generate(this.m_layer, this.state.params);
        js_surveyManager.fn_showPreview(c_result.points);
    }

    fn_setParam(p_name, p_value) {
        this.setState({ params: { ...this.state.params, [p_name]: p_value }, error: null });
    }

    fn_isNewSurveyBorder() {
        return js_surveyManager.fn_isSurveyBorder(this.m_layer)
            && !(this.m_layer.m_survey && this.m_layer.m_survey.applied);
    }

    fn_closeDialog() {
        // A survey border that never produced waypoints is discarded on cancel.
        const c_discard = this.fn_isNewSurveyBorder() ? this.m_layer : null;
        fn_closeDialogService();
        if (c_discard) c_discard.remove();
    }

    fn_onGenerate() {
        const c_layer = this.m_layer;
        const c_res = js_surveyManager.fn_apply(c_layer, this.state.params, this.state.mode);
        if (c_res.error) {
            this.setState({ error: c_res.error });
            return;
        }
        const c_removeBorder = js_surveyManager.fn_isSurveyBorder(c_layer) && !this.state.keep_border;
        fn_closeDialogService();
        if (c_removeBorder) c_layer.remove();
    }

    fn_renderNumber(p_label, p_name, p_props = {}) {
        return (
            <div className="col-6 mb-2">
                <label className="form-label" htmlFor={'survey_' + p_name}>{p_label}</label>
                <input
                    type="number"
                    id={'survey_' + p_name}
                    className="form-control form-control-sm"
                    value={this.state.params[p_name]}
                    onChange={(e) => this.fn_setParam(p_name, e.target.value)}
                    {...p_props}
                />
            </div>
        );
    }

    render() {
        if (!this.state.params || !this.m_layer) return null;
        const { t } = this.props;
        const tFunc = t ? t : (key, defaultValue) => defaultValue || key;

        const c_params = fn_normalizeSurveyParams(this.state.params);
        const c_result = js_surveyManager.fn_generate(this.m_layer, c_params);
        const c_border = js_surveyManager.fn_getBorder(this.m_layer);
        const c_isSurvey = js_surveyManager.fn_isSurveyBorder(this.m_layer);
        const c_hasOld = js_surveyManager.fn_getLiveSteps(this.m_layer).length > 0;
        const c_target = js_surveyManager.fn_getTarget();
        const c_tooMany = c_result.points.length > CONST_SURVEY_MAX_WAYPOINTS;

        // Name each start corner by where its first waypoint lies.
        const c_center = c_border.length > 0
            ? c_border.reduce((a, p) => ({ lat: a.lat + p.lat / c_border.length, lng: a.lng + p.lng / c_border.length }), { lat: 0, lng: 0 })
            : null;
        const c_corners = [0, 1, 2, 3].map((corner) => {
            const c_first = js_surveyManager.fn_generate(this.m_layer, { ...c_params, startCorner: corner }).points[0];
            return (c_first && c_center) ? fn_compassName(c_center, c_first) : `#${corner + 1}`;
        });

        const c_speed = c_params.speedRequired && c_params.speed > 0 ? c_params.speed : 5;
        const c_error = this.state.error || c_result.error;

        return ReactDOM.createPortal(
            <Draggable nodeRef={this.modalRef} handle=".js-draggable-handle" cancel="button, input, textarea, select, option, a">
            <div className="css_survey_panel card" id="survey_dialog" ref={this.modalRef} role="dialog" aria-label="Survey waypoints">
                {this.fn_renderDialogHeader(tFunc('home:modal.survey.title', 'Survey: Zigzag Waypoints'), false)}
                {!this.state.isMinimized && (
                <div className="modal-body text-white py-2">
                    <p className="small text-warning mb-2">
                        {c_isSurvey
                            ? tFunc('home:modal.survey.hintSurvey', 'Preview is drawn on the map. Drag the border corners to reshape it.')
                            : tFunc('home:modal.survey.hintFence', 'Using this fence as the border. The fence itself is not changed.')}
                    </p>
                    <div className="row g-2">
                        {this.fn_renderNumber(tFunc('home:modal.survey.altitude', 'Altitude (m)'), 'alt', { step: 1 })}
                        <div className="col-6 mb-2">
                            <label className="form-label" htmlFor="survey_frameType">{tFunc('home:modal.survey.frame', 'Altitude frame')}</label>
                            <select id="survey_frameType" className="form-select form-select-sm" value={this.state.params.frameType}
                                onChange={(e) => this.fn_setParam('frameType', e.target.value)}>
                                <option value="3">{tFunc('home:modal.applyAll.relative', 'Relative to Home')}</option>
                                <option value="0">{tFunc('home:modal.applyAll.absolute', 'Absolute (MSL)')}</option>
                                <option value="10">{tFunc('home:modal.applyAll.terrain', 'Terrain')}</option>
                            </select>
                        </div>
                        {this.fn_renderNumber(tFunc('home:modal.survey.spacing', 'Line spacing (m)'), 'spacing', { min: 1, step: 1 })}
                        <div className="col-6 mb-2">
                            <label className="form-label" htmlFor="survey_angle">{tFunc('home:modal.survey.angle', 'Line direction (°)')}</label>
                            <div className="input-group input-group-sm">
                                <input type="number" id="survey_angle" className="form-control" step={5}
                                    value={this.state.params.angle}
                                    onChange={(e) => this.fn_setParam('angle', e.target.value)} />
                                <button type="button" className="btn btn-outline-light"
                                    title={tFunc('home:modal.survey.alignTip', 'Align lines with the longest border edge (fewest turns)')}
                                    onClick={() => this.fn_setParam('angle', fn_longestEdgeHeading(c_border))}>
                                    <i className="bi bi-magic"></i>
                                </button>
                            </div>
                        </div>
                        <div className="col-12 mb-2">
                            <input type="range" className="form-range" min={0} max={179} step={1}
                                aria-label={tFunc('home:modal.survey.angle', 'Line direction (°)')}
                                value={c_params.angle % 180}
                                onChange={(e) => this.fn_setParam('angle', e.target.value)} />
                        </div>
                        <div className="col-6 mb-2">
                            <label className="form-label" htmlFor="survey_startCorner">{tFunc('home:modal.survey.start', 'Start corner')}</label>
                            <select id="survey_startCorner" className="form-select form-select-sm" value={c_params.startCorner}
                                onChange={(e) => this.fn_setParam('startCorner', e.target.value)}>
                                {c_corners.map((name, i) => (
                                    <option key={i} value={i}>{`${name} (${i % 2 === 0 ? '→' : '←'})`}</option>
                                ))}
                            </select>
                        </div>
                        <div className="col-6 mb-2">
                            <label className="form-label" htmlFor="survey_speed">
                                <input type="checkbox" className="form-check-input me-1" id="survey_speedRequired"
                                    checked={c_params.speedRequired}
                                    onChange={(e) => this.fn_setParam('speedRequired', e.target.checked)} />
                                {tFunc('home:modal.survey.speed', 'Speed (m/s)')}
                            </label>
                            <input type="number" id="survey_speed" className="form-control form-control-sm" min={0} step={0.5}
                                disabled={!c_params.speedRequired}
                                value={this.state.params.speed}
                                onChange={(e) => this.fn_setParam('speed', e.target.value)} />
                        </div>
                        {this.fn_renderNumber(tFunc('home:modal.survey.inset', 'Inset from border (m)'), 'inset', { min: 0, step: 1 })}
                        {this.fn_renderNumber(tFunc('home:modal.survey.overshoot', 'Overshoot / turn (m)'), 'overshoot', { min: 0, step: 1 })}
                        <div className="col-12 mb-2">
                            <label className="form-label" htmlFor="survey_mode">{tFunc('home:modal.survey.mode', 'Waypoints go to')}</label>
                            <select id="survey_mode" className="form-select form-select-sm" value={this.state.mode}
                                onChange={(e) => this.setState({ mode: e.target.value, error: null })}>
                                {c_hasOld && <option value="regenerate">{tFunc('home:modal.survey.modeRegenerate', 'Replace waypoints made from this border')}</option>}
                                <option value="append">{tFunc('home:modal.survey.modeAppend', 'Append to the mission')}</option>
                                <option value="replace_all">{tFunc('home:modal.survey.modeReplaceAll', 'Replace ALL steps of the mission except takeoff and a final return')}</option>
                            </select>
                            <small className="text-muted">
                                {c_target.error !== null
                                    ? c_target.error
                                    : (c_target.mission !== null
                                        ? `${tFunc('home:modal.survey.plan', 'Mission')}: ${c_target.role} › ${c_target.mission} (${c_target.steps})`
                                        : `${tFunc('home:modal.survey.newMission', 'A new mission in role')} ${c_target.role}`)}
                            </small>
                        </div>
                        {c_isSurvey && (
                            <div className="col-12 mb-1 form-check ms-2">
                                <input type="checkbox" className="form-check-input" id="survey_keepBorder"
                                    checked={this.state.keep_border}
                                    onChange={(e) => this.setState({ keep_border: e.target.checked })} />
                                <label className="form-check-label small" htmlFor="survey_keepBorder">
                                    {tFunc('home:modal.survey.keepBorder', 'Keep border on map (editing it updates the waypoints)')}
                                </label>
                            </div>
                        )}
                    </div>

                    <div className="border-top pt-2 mt-1 small">
                        <div className="d-flex flex-wrap justify-content-between">
                            <span><strong>{c_result.points.length}</strong> {tFunc('home:modal.survey.waypoints', 'waypoints')}</span>
                            <span><strong>{c_result.lineCount}</strong> {tFunc('home:modal.survey.lines', 'lines')}</span>
                            <span>{fn_formatDistance(c_result.distance)}</span>
                            <span>{fn_formatArea(c_result.area)}</span>
                        </div>
                        <div className="text-muted">
                            {`≈ ${fn_formatDuration(c_result.distance / c_speed)} @ ${c_speed} m/s`}
                        </div>
                        {c_tooMany && (
                            <div className="text-danger">
                                {`${tFunc('home:modal.survey.tooMany', 'Too many waypoints - increase line spacing. Max')}: ${CONST_SURVEY_MAX_WAYPOINTS}`}
                            </div>
                        )}
                        {c_error && <div className="text-danger">{c_error}</div>}
                    </div>
                </div>
                )}
                <div className="modal-footer py-2">
                    <button type="button" className="btn btn-sm btn-secondary" onClick={() => this.fn_closeDialog()}>
                        {this.fn_isNewSurveyBorder() ? tFunc('home:modal.survey.discard', 'Discard') : tFunc('home:modal.survey.cancel', 'Cancel')}
                    </button>
                    <button type="button" className="btn btn-sm btn-success" id="btnSurveyGenerate"
                        disabled={c_result.points.length === 0 || c_tooMany || c_target.error !== null}
                        onClick={() => this.fn_onGenerate()}>
                        <i className="bi bi-grid-3x3-gap me-1"></i>
                        {tFunc('home:modal.survey.generate', 'Generate Waypoints')}
                    </button>
                </div>
            </div>
            </Draggable>,
            document.body
        );
    }
}

export default withTranslation('home')(ClssSurveyDialog);
