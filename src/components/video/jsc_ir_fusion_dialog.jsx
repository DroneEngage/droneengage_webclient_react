import React from 'react';
import Draggable from 'react-draggable';
import * as js_session from '../../js/state/session.js';
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages.js';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import ClssDialogBase from '../dialogs/jsc_dialog_base.jsx';

import { fn_findFusion } from '../../js/helpers/js_ir_fusion.js';

/** IR/RGB fusion calibration dialog. It sends absolute FUSION_SET values, rate-limited to 10 Hz. */
export default class ClssIrFusionDialog extends ClssDialogBase {
    constructor(props) {
        super(props);
        this.state = {
            ...this.state,
            m_update: 0,
            lock_aspect: true
        };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.m_last_send_ms = 0;
        this.m_last_params = null;
        this.m_pending_set = null;
        this.m_timer = null;
        this.modal_ir_fusion = React.createRef();
    }

    componentDidMount() {
        this.modalRef = this.modal_ir_fusion;
        super.componentDidMount();
        this.m_flag_mounted = true;
        const unit = this.props.p_unit;
        const partyId = unit && unit.getPartyID ? unit.getPartyID() : undefined;
        if (!partyId) return;
        const update = () => {
            if (this.m_flag_mounted) this.setState((prev) => ({ m_update: prev.m_update + 1 }));
        };
        this.m_unsubs.push(subscribeUnitField(partyId, 'm_Capabilities', update));
        this.m_unsubs.push(subscribeUnitField(partyId, 'm_IRCamera.m_fusion', update));
        this.m_unsubs.push(subscribeUnitField(partyId, 'm_IRCamera.m_last_result', update));
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
        if (this.m_timer !== null) clearTimeout(this.m_timer);
    }

    fn_getCurrentPartyID() {
        return this.props.p_unit?.getPartyID ? this.props.p_unit.getPartyID() : null;
    }

    fn_closeDialog() {
        if (this.modal_ir_fusion.current) {
            this.modal_ir_fusion.current.style.opacity = '';
        }
        this.props.fn_onClose();
    }

    fn_sendSet(fusion, patch) {
        const base = { ...fusion, ...(this.m_last_params || {}) };
        const params = {
            sx: Number(base.sx ?? 1), sy: Number(base.sy ?? 1),
            ox: Number(base.ox ?? 0), oy: Number(base.oy ?? 0),
            rot: Number(base.rot ?? 0), al: Number(base.al ?? 0.5),
            mode: Number(base.mode ?? 3),
            grid: base.grid === true, edge: base.edge === true,
            ...patch
        };
        this.m_last_params = params;
        const now = Date.now();
        const wait = 100 - (now - this.m_last_send_ms);
        if (wait <= 0) {
            this.m_last_send_ms = now;
            js_session.fn_getAndruavFacade().API_IR_fusionAction(
                this.props.p_unit, js_andruavMessages.CONST_IR_ACTION_FUSION_SET, params);
            return;
        }
        this.m_pending_set = params;
        if (this.m_timer !== null) return;
        this.m_timer = setTimeout(() => {
            this.m_timer = null;
            if (this.m_pending_set === null) return;
            const pending = this.m_pending_set;
            this.m_pending_set = null;
            this.m_last_send_ms = Date.now();
            js_session.fn_getAndruavFacade().API_IR_fusionAction(
                this.props.p_unit, js_andruavMessages.CONST_IR_ACTION_FUSION_SET, pending);
        }, wait);
    }

    fn_action(action) {
        js_session.fn_getAndruavFacade().API_IR_fusionAction(this.props.p_unit, action, {});
    }

    fn_keyDown(e, fusion) {
        const step = e.shiftKey ? 0.05 : 0.01;
        if (e.key === 'ArrowUp') this.fn_sendSet(fusion, { oy: Number(fusion.oy || 0) - step });
        else if (e.key === 'ArrowDown') this.fn_sendSet(fusion, { oy: Number(fusion.oy || 0) + step });
        else if (e.key === 'ArrowLeft') this.fn_sendSet(fusion, { ox: Number(fusion.ox || 0) - step });
        else if (e.key === 'ArrowRight') this.fn_sendSet(fusion, { ox: Number(fusion.ox || 0) + step });
        else if (e.key === 'w') this.fn_sendSet(fusion, { sy: Number(fusion.sy || 1) + step });
        else if (e.key === 's') this.fn_sendSet(fusion, { sy: Number(fusion.sy || 1) - step });
        else if (e.key === 'a') this.fn_sendSet(fusion, { sx: Number(fusion.sx || 1) - step });
        else if (e.key === 'd') this.fn_sendSet(fusion, { sx: Number(fusion.sx || 1) + step });
        else if (e.key === 'z') this.fn_sendSet(fusion, { rot: Number(fusion.rot || 0) - 1 });
        else if (e.key === 'x') this.fn_sendSet(fusion, { rot: Number(fusion.rot || 0) + 1 });
        else if (e.key === '+' || e.key === '=') this.fn_sendSet(fusion, { al: Math.min(1, Number(fusion.al || 0) + 0.05) });
        else if (e.key === '-') this.fn_sendSet(fusion, { al: Math.max(0, Number(fusion.al || 0) - 0.05) });
        else return;
        e.preventDefault();
    }

    fn_numberInput(fusion, field, value, patchExtra = {}) {
        const number = Number(value);
        if (!Number.isFinite(number)) return;
        this.fn_sendSet(fusion, { [field]: number, ...patchExtra });
    }

    fn_renderBody(fusion) {
        const unit = this.props.p_unit;
        const result = unit?.m_IRCamera?.m_last_result;
        const pctX = Number(fusion.ox || 0) * 100;
        const pctY = Number(fusion.oy || 0) * 100;
        return (
            <div>
                <div className="d-flex justify-content-between align-items-center">
                    <span>alpha</span><span>{Number(fusion.al ?? 0.5).toFixed(2)}</span>
                </div>
                <input type="range" className="form-range" min="0" max="1" step="0.01" value={Number(fusion.al ?? 0.5)}
                    onChange={(e) => this.fn_sendSet(fusion, { al: Number(e.target.value) })} />
                <div className="row g-1 align-items-center">
                    <div className="col-4">scale X</div>
                    <div className="col-8"><input className="form-control form-control-sm bg-dark text-light" type="number" step="0.01" min="0.1" max="5" value={Number(fusion.sx ?? 1)}
                        onChange={(e) => {
                            const sx = Number(e.target.value);
                            const patch = this.state.lock_aspect ? { sx, sy: sx } : { sx };
                            this.fn_sendSet(fusion, patch);
                        }} /></div>
                    <div className="col-4">scale Y</div>
                    <div className="col-5"><input className="form-control form-control-sm bg-dark text-light" type="number" step="0.01" min="0.1" max="5" value={Number(fusion.sy ?? 1)}
                        onChange={(e) => {
                            const sy = Number(e.target.value);
                            const patch = this.state.lock_aspect ? { sx: sy, sy } : { sy };
                            this.fn_sendSet(fusion, patch);
                        }} /></div>
                    <label className="col-3 form-check-label small">
                        <input type="checkbox" className="form-check-input me-1" checked={this.state.lock_aspect}
                            onChange={(e) => this.setState({ lock_aspect: e.target.checked })} />lock
                    </label>
                    <div className="col-4">offset X %</div>
                    <div className="col-8"><input className="form-control form-control-sm bg-dark text-light" type="number" step="1" min="-100" max="100" value={pctX}
                        onChange={(e) => this.fn_numberInput(fusion, 'ox', Number(e.target.value) / 100)} /></div>
                    <div className="col-4">offset Y %</div>
                    <div className="col-8"><input className="form-control form-control-sm bg-dark text-light" type="number" step="1" min="-100" max="100" value={pctY}
                        onChange={(e) => this.fn_numberInput(fusion, 'oy', Number(e.target.value) / 100)} /></div>
                    <div className="col-4">rotation</div>
                    <div className="col-8"><input className="form-control form-control-sm bg-dark text-light" type="number" step="0.5" min="-180" max="180" value={Number(fusion.rot ?? 0)}
                        onChange={(e) => this.fn_numberInput(fusion, 'rot', e.target.value)} /></div>
                </div>
                <div className="d-flex justify-content-center gap-1 my-2">
                    <button className="btn btn-sm btn-outline-light" onClick={() => this.fn_sendSet(fusion, { oy: Number(fusion.oy || 0) - 0.01 })}>↑</button>
                    <button className="btn btn-sm btn-outline-light" onClick={() => this.fn_sendSet(fusion, { ox: Number(fusion.ox || 0) - 0.01 })}>←</button>
                    <button className="btn btn-sm btn-outline-light" onClick={() => this.fn_sendSet(fusion, { ox: Number(fusion.ox || 0) + 0.01 })}>→</button>
                    <button className="btn btn-sm btn-outline-light" onClick={() => this.fn_sendSet(fusion, { oy: Number(fusion.oy || 0) + 0.01 })}>↓</button>
                </div>
                <div className="d-flex flex-wrap gap-2 align-items-center mb-2">
                    <select className="form-select form-select-sm bg-dark text-light w-auto" value={Number(fusion.mode ?? 3)}
                        onChange={(e) => this.fn_sendSet(fusion, { mode: Number(e.target.value) })}>
                        <option value={1}>only IR</option>
                        <option value={2}>only Video</option>
                        <option value={3}>overlay</option>
                        <option value={4}>picture in picture</option>
                    </select>
                    <label className="form-check-label"><input type="checkbox" className="form-check-input me-1" checked={fusion.grid === true}
                        onChange={(e) => this.fn_sendSet(fusion, { grid: e.target.checked })} />Grid</label>
                    <label className="form-check-label"><input type="checkbox" className="form-check-input me-1" checked={fusion.edge === true}
                        onChange={(e) => this.fn_sendSet(fusion, { edge: e.target.checked })} />Edges</label>
                </div>
                <div className="d-flex gap-1 flex-wrap">
                    <button className="btn btn-sm btn-outline-warning" onClick={() => this.fn_action(js_andruavMessages.CONST_IR_ACTION_FUSION_RESET)}>Reset</button>
                    <button className="btn btn-sm btn-outline-light" onClick={() => this.fn_action(js_andruavMessages.CONST_IR_ACTION_FUSION_REVERT)}>Revert</button>
                    <button className="btn btn-sm btn-outline-success" onClick={() => this.fn_action(js_andruavMessages.CONST_IR_ACTION_FUSION_SAVE)}>Save</button>
                </div>
                {fusion.dirty === true && <div className="text-warning mt-1">unsaved calibration changes</div>}
                {result && result.ok === false && <div className="text-danger mt-1">{result.err || 'fusion action failed'}</div>}
                <div className="text-muted mt-2">Arrow keys move the image when this panel has focus.</div>
            </div>
        );
    }

    render() {
        const fusion = fn_findFusion(this.props.p_unit);
        if (fusion === null) return null;
        const anchor = this.props.p_anchor || { x: 80, y: 90 };
        return (
            <Draggable nodeRef={this.modal_ir_fusion} handle=".js-draggable-handle"
                cancel="button, input, textarea, select, option, a"
                defaultPosition={{ x: Math.max(8, anchor.x), y: Math.max(8, anchor.y) }}>
                <div ref={this.modal_ir_fusion}
                    className="card css_ontop border-light p-2 video-floating-dialog"
                    style={{ position: 'fixed', left: 0, top: 0, width: '350px' }}
                    onClick={(e) => e.stopPropagation()}>
                    {this.fn_renderDialogHeader('IR fusion', false)}
                    {!this.state.isMinimized && (
                        <div className="card-body p-2 small" tabIndex={0} onKeyDown={(e) => this.fn_keyDown(e, fusion)}>
                            {this.fn_renderBody(fusion)}
                        </div>
                    )}
                </div>
            </Draggable>
        );
    }
}
