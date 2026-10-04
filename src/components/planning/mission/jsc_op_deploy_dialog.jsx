import React from 'react';
import { withTranslation } from 'react-i18next';

import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { fn_closeDialog as fn_closeDialogService } from '../../../js/app/dialogService.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import ClssModalDialogBase from '../../dialogs/jsc_modalDialog_base.jsx';
import { js_operation } from '../../../js/plan/js_operation.js';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { js_opVerify } from '../../../js/plan/js_opVerify.js';
import { fn_roleCountRange, fn_roleMissions } from '../../../js/core/mission/deploy/binding';
import i18n from '../../../js/i18n.js';

/**
 * TASK-P4A-09 — the fleet deploy dialog (thin shell over js_opDeploy +
 * the pure core in core/mission/deploy/).
 *
 * Sections, top to bottom:
 *   1. BIND - one row per role with a vehicle multi-select; every vehicle
 *      shows its fit reasons (type / requires / bound / busy / offline).
 *      "Suggest" fills greedily.
 *   2. COMPILE - per-role package state (class, hash, errors/warnings).
 *   3. PREPARE - sends 1094 {a:"prepare"} per bound vehicle; the matrix
 *      shows sent / READY / FAIL(why) / armed, with per-vehicle Retry.
 *   4. START - per-role start-mission pickers + the armed/READY gate;
 *      ABORT any time.
 */

const PHASE_BADGE = {
    pending: 'bg-secondary',
    sent: 'bg-info text-dark',
    ready: 'bg-success',
    fail: 'bg-danger',
    starting: 'bg-info text-dark',
    started: 'bg-primary',
};

class ClssOpDeployDialog extends ClssModalDialogBase {
    constructor(props) {
        super(props);
        this.state = {
            ...this.state,
            m_update: 0,
            m_startMissions: {},   // role -> chosen start mission ('' = default)
        };
        this.m_flag_mounted = false;
        this.key = Math.random().toString();
    }

    componentDidMount() {
        super.componentDidMount();
        this.m_flag_mounted = true;
        js_opDeploy.fn_restore();
        // P5-01 — the deploy gate verifies against the draft binding
        js_opVerify.fn_verifyNow(js_opDeploy.fn_binding());
        this.fn_showDialog();
    }

    componentWillUnmount() {
        if (this.modalRef.current) {
            this.modalRef.current.style.display = 'none';
        }
    }

    fn_closeDialog() {
        this.fn_hideDialog();
        fn_closeDialogService();
    }

    /** dialog-local i18n helper: T('key','fallback') -> opDeploy ns */
    T(k, d) {
        const { t } = this.props;
        const tFunc = t ? t : (key, defaultValue) => defaultValue || key;
        return tFunc('opDeploy:' + k, d);
    }

    fn_bump() {
        if (this.m_flag_mounted) this.setState({ m_update: this.state.m_update + 1 });
    }

    fn_onSuggest() {
        js_opDeploy.fn_suggest();
    }

    fn_onToggle(role, party) {
        js_opDeploy.fn_toggleBound(role, party);
    }

    fn_onPrepare() {
        const res = js_opDeploy.fn_prepare();
        if (!res.ok) this.fn_bump();
    }

    fn_onStart() {
        const me = this;
        fn_do_modal_confirmation(
            i18n.t('opDeploy:confirmStartTitle', 'Start fleet'),
            i18n.t('opDeploy:confirmStartBody', 'Start the fleet run now? (t_start = now_fleet + 5 s)'),
            () => {
                const res = js_opDeploy.fn_sendStart(me.state.m_startMissions);
                if (!res.ok) me.fn_bump();
            },
            i18n.t('opDeploy:confirmStartBtn', 'Start'));
    }

    fn_onAbort() {
        fn_do_modal_confirmation(
            i18n.t('opDeploy:confirmAbortTitle', 'Abort fleet deploy'),
            i18n.t('opDeploy:confirmAbortBody', 'Abort the deploy on every bound vehicle?'),
            () => { js_opDeploy.fn_sendAbort('operator'); },
            i18n.t('opDeploy:confirmAbortBtn', 'Abort'));
    }

    // ---------------------------------------------------------- render

    fn_renderFitReasons(fit) {
        const reasons = fit.reasons ?? [];
        const bad = reasons.filter((r) => !r.ok);
        const good = reasons.filter((r) => r.ok);
        return (
            <span className="ms-2">
                {bad.length === 0
                    ? good.map((r, i) => (
                        <span key={i} className="badge bg-secondary me-1" title="fits">{r.text}</span>))
                    : bad.map((r, i) => (
                        <span key={i} className="badge bg-danger me-1">{r.text}</span>))}
            </span>
        );
    }

    fn_renderRole(roleName, op, vehicles, binding, readOnly, T) {
        const role = op.roles[roleName];
        const { min, max } = fn_roleCountRange(role?.count);
        const bound = binding[roleName] ?? [];
        const countBad = bound.length < min || bound.length > max;
        const vehicles_sorted = [...vehicles].sort((a, b) => {
            const fa = js_opDeploy.fn_fit(roleName, a).fit;
            const fb = js_opDeploy.fn_fit(roleName, b).fit;
            if (fa !== fb) return fa ? -1 : 1;
            return a.name.localeCompare(b.name);
        });

        return (
            <div key={roleName} className="mb-3">
                <div className="d-flex align-items-center mb-1">
                    <strong className="me-2">{roleName}</strong>
                    <span className={`badge ${countBad ? 'bg-danger' : 'bg-secondary'} me-2`}>
                        {bound.length}/{min === max ? min : `${min}-${max}`}
                    </span>
                    <span className="text-muted small">
                        {role?.vehicle ?? 'any'}
                        {(role?.requires ?? []).length > 0 && ` · ${T('requires','requires')} ${role.requires.join(', ')}`}
                        {(() => { const n = js_opDeploy.fn_fenceCount(roleName, null);
                            return n > 0 ? ` · ${T('fencesTag','fences')} ${n}` : ''; })()}
                    </span>
                </div>
                <div className="list-group" style={{ maxHeight: '160px', overflowY: 'auto' }}>
                    {vehicles_sorted.length === 0 && (
                        <div className="list-group-item text-muted">{T('noUnits','no online units')}</div>)}
                    {vehicles_sorted.map((v) => {
                        const fit = js_opDeploy.fn_fit(roleName, v);
                        const checked = bound.includes(v.party);
                        return (
                            <label key={v.party}
                                className="list-group-item list-group-item-action d-flex align-items-center py-1">
                                <input type="checkbox" className="form-check-input me-2"
                                    checked={checked} disabled={readOnly}
                                    onChange={() => this.fn_onToggle(roleName, v.party)} />
                                <span className={fit.fit ? '' : 'text-muted'}>{v.name}</span>
                                {this.fn_renderFitReasons(fit)}
                            </label>
                        );
                    })}
                </div>
            </div>
        );
    }

    fn_renderMatrix(session) {
        const units = session.fn_units();
        return (
            <div className="mb-3">
                <strong>{this.T('matrix','Deploy matrix')}</strong>
                <table className="table table-sm table-dark mb-0 mt-1">
                    <thead>
                        <tr>
                            <th>{this.T('colVehicle','vehicle')}</th><th>{this.T('colRole','role')}</th>
                            <th title={this.T('fencesTip','operation fences installed at PREPARE')}>{this.T('colFences','fences')}</th>
                            <th>{this.T('colState','state')}</th>
                            <th>{this.T('colArmed','armed')}</th><th>{this.T('colDetail','detail')}</th><th></th>
                        </tr>
                    </thead>
                    <tbody>
                        {units.map((u) => (
                            <tr key={u.party}>
                                <td>{u.party}</td>
                                <td><span className="badge bg-secondary">{u.role}</span></td>
                                <td><span className="badge bg-secondary" data-role="fence-count"
                                    title={this.T('fencesTip','operation fences installed at PREPARE')}>
                                    {js_opDeploy.fn_fenceCount(u.role, u.party)}</span></td>
                                <td><span className={`badge ${PHASE_BADGE[u.phase] ?? 'bg-secondary'}`}>
                                    {u.phase}</span></td>
                                <td>{u.needsArm
                                    ? (u.armed
                                        ? <span className="badge bg-success">{this.T('armed','armed')}</span>
                                        : <span className="badge bg-warning text-dark">disarmed</span>)
                                    : <span className="badge bg-secondary">{this.T('armNa','n/a')}</span>}</td>
                                <td className="small">
                                    {u.phase === 'fail' && u.why === 'bad package'
                                        ? this.T('tooOld','unit software too old')
                                        : (u.why ?? '')}
                                </td>
                                <td>
                                    {(u.phase === 'fail' || u.phase === 'pending') && (
                                        <button type="button"
                                            className="btn btn-outline-light btn-sm py-0"
                                            onClick={() => js_opDeploy.fn_retry(u.party)}>
                                            {this.T('retry','Retry')}
                                        </button>)}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        );
    }

    fn_renderStartPickers(op, session) {
        const pkgs = session.fn_data().packages;
        const roles = Object.keys(pkgs);
        if (roles.length === 0) return null;
        return (
            <div className="mb-2">
                {roles.map((role) => {
                    const options = pkgs[role].missions ?? fn_roleMissions(op, role);
                    if (options.length <= 1) return null;
                    const sel = this.state.m_startMissions[role] ?? '';
                    return (
                        <div key={role} className="d-flex align-items-center mb-1">
                            <label className="form-label small text-muted me-2 mb-0">
                                {role} {this.T('startMission','start mission')}
                            </label>
                            <select className="form-select form-select-sm w-auto"
                                value={sel}
                                onChange={(e) => this.setState({
                                    m_startMissions: { ...this.state.m_startMissions, [role]: e.target.value },
                                })}>
                                <option value=''>{this.T('defaultMission','package default (op.start)')}</option>
                                {options.map((m) => (
                                    <option key={m.id} value={m.id}>
                                        {m.id}{m.isStart ? ` ${this.T('opStartTag','(op.start)')}` : ''}{m.isSensor ? ` · ${this.T('sensorTag','sensor')}` : ''}
                                    </option>))}
                            </select>
                        </div>
                    );
                })}
            </div>
        );
    }

    render() {
        const { t } = this.props;
        const tFunc = t ? t : (key, defaultValue) => defaultValue || key;
        const T = (k, d) => tFunc('opDeploy:' + k, d);

        const op = js_operation.m_operation;
        const session = js_opDeploy.fn_session();
        const binding = js_opDeploy.fn_binding();
        const vehicles = js_opDeploy.fn_vehicles();
        const check = js_opDeploy.fn_validate();
        const compile = js_opDeploy.m_compile;
        const prepared = session !== null;
        const canStart = js_opDeploy.fn_canStart();
        const blockers = prepared ? session.fn_startBlockers() : [];
        // P5-01 — the verifier gate (V3): errors block PREPARE; each
        // warning needs a tick before the fleet may deploy
        const vgate = js_opVerify.fn_gate();
        const vwarnings = js_opVerify.fn_findings().filter((f) => f.sev === 'warning');
        const verrors = js_opVerify.fn_findings().filter((f) => f.sev === 'error');

        return this.fn_renderInPortal(
            <>
                {this.state.is_open && <div className="modal-backdrop fade show" style={{ zIndex: 1050 }}></div>}
                <EventBridge eventName={js_event.EE_opDeployUpdated} onEvent={() => {
                    // a binding change re-verifies against the new draft
                    js_opVerify.fn_verifyNow(js_opDeploy.fn_binding());
                    this.fn_bump();
                }} />
                <EventBridge eventName={js_event.EE_opVerifyUpdated} onEvent={() => this.fn_bump()} />
                <EventBridge eventName={js_event.EE_unitUpdated} onEvent={() => { js_opDeploy.fn_syncArmed(); }} />
                <div
                    className={this.state.is_open ? 'modal fade show' : 'modal fade'}
                    style={{ display: this.state.is_open ? 'block' : 'none', zIndex: 1055 }}
                    id="op_deploy_dialog"
                    ref={this.modalRef}
                    role="dialog"
                >
                    <div className="modal-dialog modal-xl">
                        <div className="modal-content">
                            {this.fn_renderDialogHeader(T('title','Fleet Deploy'), 'bg-primary', false)}
                            <div className="modal-body text-white">
                                {op === null && (
                                    <p className="text-warning">{T('noOp','Load or build an operation first (Op: panel).')}</p>)}
                                {op !== null && (<>
                                    {/* ---- 1. binding ---- */}
                                    <div className="d-flex align-items-center mb-2">
                                        <strong>{T('bindTitle','Bind vehicles to roles')}</strong>
                                        <button type="button" disabled={prepared}
                                            className="btn btn-outline-light btn-sm ms-auto"
                                            onClick={() => this.fn_onSuggest()}>
                                            {T('suggest','Suggest')}
                                        </button>
                                        {prepared && (
                                            <button type="button"
                                                className="btn btn-outline-warning btn-sm ms-2"
                                                onClick={() => { js_opDeploy.fn_reset(); }}>
                                                {T('newDeploy','New deploy')}
                                            </button>)}
                                    </div>
                                    {Object.keys(op.roles ?? {}).map((role) =>
                                        this.fn_renderRole(role, op, vehicles, binding, prepared, T))}

                                    {/* ---- compile + validation diagnostics ---- */}
                                    {check.errors.length > 0 && (
                                        <div className="alert alert-danger py-1 small">
                                            {check.errors.map((e, i) => (
                                                <div key={i}>{e.path}: {e.message}</div>))}
                                        </div>)}
                                    {compile !== null && Object.values(compile.packages ?? {}).map((p) => (
                                        <div key={p.role} className="small">
                                            <span className={`badge ${p.ok ? 'bg-success' : 'bg-danger'} me-1`}>
                                                {p.role} → {p.vehicleClass}</span>
                                            <span className="text-muted">{p.hash.slice(0, 19)}…</span>
                                            {p.warnings.map((w, i) => (
                                                <div key={i} className="text-warning">{w.path}: {w.message}</div>))}
                                            {p.errors.map((e, i) => (
                                                <div key={i} className="text-danger">{e.path}: {e.message}</div>))}
                                        </div>))}
                                    {compile !== null && !compile.ok && compile.errors.map((e, i) => (
                                        <div key={i} className="text-danger small">{e.path}: {e.message}</div>))}

                                    {/* ---- verifier gate (P5-01) ---- */}
                                    {!prepared && verrors.length > 0 && (
                                        <div className="alert alert-danger py-1 small" data-role="verify-errors">
                                            {verrors.map((f, i) => (
                                                <div key={i}>{`${f.rule} ${f.path !== '' ? f.path + ' — ' : ''}${f.msg}`}</div>))}
                                        </div>)}
                                    {!prepared && vwarnings.length > 0 && (
                                        <div className="alert alert-warning py-1 small" data-role="verify-warnings">
                                            <div className="text-dark mb-1">
                                                {T('verifyAckTip', 'acknowledge each warning before deploy — the keys are stored with the package')}
                                            </div>
                                            {vwarnings.map((f, i) => (
                                                <label key={i} className="form-check-label d-flex align-items-center gap-1 text-dark"
                                                    data-role="verify-ack-row">
                                                    <input type="checkbox" className="form-check-input mt-0"
                                                        checked={js_opVerify.fn_isAcked(f)}
                                                        onChange={(e) => js_opVerify.fn_setAck(f, e.target.checked)} />
                                                    {`${f.rule} ${f.path !== '' ? f.path + ' — ' : ''}${f.msg}`}
                                                </label>))}
                                        </div>)}

                                    {/* ---- 2. matrix ---- */}
                                    {prepared && this.fn_renderMatrix(session)}
                                    {prepared && this.fn_renderStartPickers(op, session)}
                                    {prepared && !canStart && blockers.length > 0 && (
                                        <div className="alert alert-warning py-1 small">
                                            {blockers.map((b, i) => (<div key={i}>{b}</div>))}
                                        </div>)}
                                </>)}
                            </div>
                            <div className="modal-footer">
                                <div className="btn-group w-100 d-flex flex-wrap">
                                    {!prepared && (
                                        <button type="button"
                                            className="btn btn-primary btn-sm"
                                            data-role="op-prepare"
                                            title={!vgate.ok
                                                ? (vgate.errors > 0
                                                    ? T('verifyErrTip', 'verifier errors block deploy')
                                                    : T('verifyWarnTip', 'acknowledge every warning first'))
                                                : ''}
                                            disabled={!check.ok || !vgate.ok}
                                            onClick={() => this.fn_onPrepare()}>
                                            {T('prepare','PREPARE fleet')}
                                            {vgate.errors > 0 ? ` (${vgate.errors} err)` : ''}
                                        </button>)}
                                    {prepared && (
                                        <button type="button"
                                            className="btn btn-success btn-sm"
                                            disabled={!canStart}
                                            onClick={() => this.fn_onStart()}>
                                            {T('start','START fleet')}
                                        </button>)}
                                    {prepared && (
                                        <button type="button"
                                            className="btn btn-danger btn-sm"
                                            onClick={() => this.fn_onAbort()}>
                                            {T('abort','ABORT')}
                                        </button>)}
                                    {prepared && (
                                        <button type="button"
                                            className="btn btn-outline-light btn-sm"
                                            onClick={() => js_opDeploy.fn_sendStatus()}>
                                            {T('refresh','Refresh status')}
                                        </button>)}
                                    <button type="button"
                                        className="btn btn-secondary btn-sm ms-auto"
                                        onClick={() => this.fn_closeDialog()}>
                                        {T('close','Close')}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </>);
    }
}

export default withTranslation()(ClssOpDeployDialog);
