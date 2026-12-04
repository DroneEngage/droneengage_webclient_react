import React from 'react';
import Draggable from 'react-draggable';
import * as js_session from '../../js/state/session.js';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import ClssDialogBase from '../dialogs/jsc_dialog_base.jsx';
import { fn_findCaptureNs, fn_captureRoutes } from '../../js/helpers/js_capture_routes.js';

/** de_capture stream-quality and camera-mode dialog. Values render only from published state. */
export default class ClssCaptureQualityDialog extends ClssDialogBase {
    constructor(props) {
        super(props);
        this.state = {
            ...this.state,
            m_update: 0,
            mode_w: 640,
            mode_h: 480,
            mode_r: 15,
            trk_rate: 15
        };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.modal_capture_quality = React.createRef();
    }

    componentDidMount() {
        this.modalRef = this.modal_capture_quality;
        super.componentDidMount();
        this.m_flag_mounted = true;
        const unit = this.props.p_unit;
        const partyId = unit && unit.getPartyID ? unit.getPartyID() : undefined;
        if (!partyId) return;
        const update = () => {
            if (this.m_flag_mounted) this.setState((prev) => ({ m_update: prev.m_update + 1 }));
        };
        this.m_unsubs.push(subscribeUnitField(partyId, 'm_Capabilities', update));
        this.m_unsubs.push(subscribeUnitField(partyId, 'm_Capture.m_last_result', update));
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_getCurrentPartyID() {
        return this.props.p_unit?.getPartyID ? this.props.p_unit.getPartyID() : null;
    }

    fn_closeDialog() {
        if (this.modal_capture_quality.current) {
            this.modal_capture_quality.current.style.opacity = '';
        }
        this.props.fn_onClose();
    }

    fn_profileText(profile) {
        if (!profile) return 'native';
        const w = Number(profile.w || 0);
        const h = Number(profile.h || 0);
        const r = Number(profile.r || 0);
        if (w === 0 && h === 0 && r === 0) return 'native';
        return `${w || 'native'}x${h || 'native'} @ ${r || 'native'}`;
    }

    fn_setQuality(width, height, fps) {
        js_session.fn_getAndruavFacade().API_CAPTURE_setChannelProfile(
            this.props.p_unit, 'stream', width, height, fps, 0);
    }

    fn_setTrackerRate() {
        const rate = Number(this.state.trk_rate || 0);
        if (rate <= 0) return;
        js_session.fn_getAndruavFacade().API_CAPTURE_setChannelProfile(
            this.props.p_unit, 'trk', 0, 0, rate, 0);
    }

    fn_setCameraMode(cam) {
        if (!cam) return;
        const text = 'This restarts the camera and reconnects its video consumers. Continue?';
        if (!window.confirm(text)) return;
        js_session.fn_getAndruavFacade().API_CAPTURE_setCameraMode(
            this.props.p_unit, cam,
            Number(this.state.mode_w), Number(this.state.mode_h), Number(this.state.mode_r));
    }

    fn_renderBody() {
        const unit = this.props.p_unit;
        const ns = fn_findCaptureNs(unit);
        const routes = fn_captureRoutes(unit, ns);
        const stream = routes.stream || {};
        const trk = routes.trk || {};
        const result = unit?.m_Capture?.m_last_result;
        const minRate = Number(trk.lim?.min_r || 0);
        const rateOptions = [5, 10, 15, 20, 30].filter((rate) => rate >= minRate);
        if (!rateOptions.includes(Number(this.state.trk_rate))) {
            rateOptions.push(Number(this.state.trk_rate));
            rateOptions.sort((a, b) => a - b);
        }
        return (
            <div>
                <div className="mb-2">
                    <div className="fw-bold">Stream quality</div>
                    <div className="btn-group btn-group-sm mt-1" role="group">
                        <button className="btn btn-outline-light" onClick={() => this.fn_setQuality(320, 240, 10)}>Low</button>
                        <button className="btn btn-outline-light" onClick={() => this.fn_setQuality(640, 480, 15)}>Medium</button>
                        <button className="btn btn-outline-light" onClick={() => this.fn_setQuality(0, 0, 0)}>High / Native</button>
                    </div>
                    <div className="text-muted mt-1">requested: {this.fn_profileText(stream.req)}</div>
                    <div className="text-muted">served: {this.fn_profileText(stream.srv)}</div>
                </div>
                <div className="mb-2 border-top border-secondary pt-2">
                    <div className="fw-bold">Tracker / AI rate</div>
                    <div className="d-flex gap-1 mt-1">
                        <select className="form-select form-select-sm bg-dark text-light"
                            value={this.state.trk_rate}
                            onChange={(e) => this.setState({ trk_rate: Number(e.target.value) })}>
                            {rateOptions.map((rate) => <option key={rate} value={rate}>{rate} fps</option>)}
                        </select>
                        <button className="btn btn-sm btn-outline-light" onClick={() => this.fn_setTrackerRate()}>Set</button>
                    </div>
                    <div className="text-muted mt-1">requested: {this.fn_profileText(trk.req)}; served: {this.fn_profileText(trk.srv)}</div>
                    {minRate > 0 && <div className="text-warning">minimum: {minRate} fps</div>}
                </div>
                <div className="mb-1 border-top border-secondary pt-2">
                    <div className="fw-bold">Advanced native camera mode</div>
                    <div className="text-warning">Camera restart. Video consumers reconnect.</div>
                    <div className="d-flex gap-1 mt-1">
                        <input className="form-control form-control-sm bg-dark text-light" type="number" value={this.state.mode_w} onChange={(e) => this.setState({ mode_w: e.target.value })} placeholder="width" />
                        <input className="form-control form-control-sm bg-dark text-light" type="number" value={this.state.mode_h} onChange={(e) => this.setState({ mode_h: e.target.value })} placeholder="height" />
                        <input className="form-control form-control-sm bg-dark text-light" type="number" value={this.state.mode_r} onChange={(e) => this.setState({ mode_r: e.target.value })} placeholder="fps" />
                    </div>
                    <button className="btn btn-sm btn-outline-warning mt-1" onClick={() => this.fn_setCameraMode(stream.cam)}>Restart camera</button>
                </div>
                {result && result.ok === false && <div className="text-danger mt-2">{result.err || 'capture action failed'}</div>}
            </div>
        );
    }

    render() {
        const anchor = this.props.p_anchor || { x: 80, y: 90 };
        return (
            <Draggable nodeRef={this.modal_capture_quality} handle=".js-draggable-handle"
                cancel="button, input, textarea, select, option, a"
                defaultPosition={{ x: Math.max(8, anchor.x), y: Math.max(8, anchor.y) }}>
                <div ref={this.modal_capture_quality}
                    className="card css_ontop border-light p-2 video-floating-dialog"
                    style={{ position: 'fixed', left: 0, top: 0, width: '320px' }}
                    onClick={(e) => e.stopPropagation()}>
                    {this.fn_renderDialogHeader('Video quality', false)}
                    {!this.state.isMinimized && (
                        <div className="card-body p-2 small">
                            {this.fn_renderBody()}
                        </div>
                    )}
                </div>
            </Draggable>
        );
    }
}
