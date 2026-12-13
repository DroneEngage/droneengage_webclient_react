/**
 * TASK-P6-06 — ClssRunBanner: the Run tab's phase banner.
 *
 * One row under the tab header: the operation's live phase (roster `ph`
 * majority via fn_runBanner — diverged = no majority, or an alive unit
 * disagrees), the elapsed operation time on the fleet clock, the OP_END
 * badge, and the live counts — units alive/stale/lost, world-model
 * targets by state, pending approvals.
 *
 * TASK-P6-07 — the banner also carries the operation-level actions:
 * "fire event" sends a declared event (1090 fleet-wide via
 * js_factLog.fn_fire, or 1086 {a:"fire"} to one unit) and "abort" sends
 * 1094 {a:"abort"} to every run unit behind a typed-ABORT
 * confirmation. Every send journals through js_operatorActions.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { fn_runBanner } from '../../../js/core/mission/run/runView';
import { js_fleetClock } from '../../../js/fleet/js_fleetClock.js';
import { js_operatorActions } from '../../../js/fleet/js_operatorActions.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { fn_runOpHash } from '../../../js/core/mission/runOpHash';
import { fn_shortHash } from '../../../js/core/mission/replay/collect';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** m:ss or h:mm:ss — null while the run has no fleet stamp (tq 0). */
export function fn_runElapsedText(p_ms) {
    if (typeof p_ms !== 'number' || p_ms < 0) return '—';
    const s = Math.floor(p_ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(sec).padStart(2, '0');
    return (h > 0) ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

export class ClssRunBanner extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_fireEvent: '',
            m_fireTarget: '',
            m_abortOpen: false,
            m_abortText: '',
        };
    }

    /** P6-07: the loaded op's declared event names (sys.* excluded). */
    fn_opEvents() {
        const st = js_opStore.fn_getSnapshot();
        const op = (st !== null && st !== undefined) ? st.op : null;
        return (op !== null && op !== undefined &&
                typeof op.events === 'object' && op.events !== null)
            ? Object.keys(op.events).filter((n) => n.indexOf('sys.') !== 0).sort()
            : [];
    }

    /** fire the picked declared event after a confirmation. */
    fn_fire(c_run) {
        const { m_fireEvent, m_fireTarget } = this.state;
        if (m_fireEvent === '') return;
        fn_do_modal_confirmation(
            `${fn_T('runOpFireEvent', 'fire event')} ${m_fireEvent}?`,
            `${fn_T('runOpFireMsg', 'emit event')} ${m_fireEvent} ` +
            `→ ${m_fireTarget !== '' ? (c_run.units.get(m_fireTarget)?.name || m_fireTarget) : fn_T('runOpFleet', 'fleet')}`,
            (p_ok) => {
                if (p_ok !== true) return;
                js_operatorActions.fn_fireEvent(
                    c_run.run_id, m_fireEvent, {},
                    m_fireTarget !== '' ? m_fireTarget : undefined);
            });
    }

    /**
     * TASK-SG-03 — the workspace document's hash differs from the running
     * op's hash. "Nothing loaded" counts as a mismatch — the Flow tab
     * then offers to load the archived snapshot by that hash.
     */
    fn_opMismatch(p_runHash) {
        const st = js_opStore.fn_getSnapshot();
        const op = (st !== null && st !== undefined) ? st.op : null;
        if (op === null || op === undefined) return true;
        // MP-0437/D10 — the run identity: bound inputs decide the hash
        // the packages carry, so a place/input doc no longer mismatch-flags
        try { return fn_runOpHash(op, st.deploy?.inputs) !== p_runHash; } catch (e) { return true; }
    }

    /** the typed-ABORT abort: 1094 {a:"abort"} to every run unit. */
    fn_abort(c_run) {
        this.setState({ m_abortOpen: false, m_abortText: '' });
        js_operatorActions.fn_abortRun(c_run.run_id,
            [...c_run.units.keys()], 'operator');
    }

    render() {
        const c_run = this.props.p_run;
        // TASK-P6-08: p_now is the replay cursor (fleet ms); unset = live.
        const c_replay = (typeof this.props.p_now === 'number');
        const c_now = c_replay ? this.props.p_now : Date.now();
        const c_banner = fn_runBanner(c_run, c_now);
        const c_fleet = js_fleetClock.fn_nowFleet();
        // elapsed since the first fleet-stamped traffic (the START's own
        // t_start lands there); null while the clock never synced
        const c_elapsed_ms = (c_banner.first_fleet_ms !== null &&
            (c_replay === true || c_fleet.tq >= 1))
            ? Math.max(0, c_now - c_banner.first_fleet_ms)
            : null;
        const c_targets = c_banner.targets;
        const c_targetText = ['candidate', 'confirmed', 'dismissed', 'served']
            .filter((st) => typeof c_targets[st] === 'number' && c_targets[st] > 0)
            .map((st) => `${c_targets[st]} ${fn_T('runTarget_' + st, st)}`)
            .join(' · ') || fn_T('runTargetsNone', 'none');
        const c_opEvents = c_replay !== true ? this.fn_opEvents() : [];
        // MP-0494 — the deploy store's live-amend record: in flight, done
        // (the run carries the amended op) or failed (reason in title)
        const c_amend = (c_replay !== true) ? js_opDeploy.fn_amendState() : null;
        const { m_fireEvent, m_fireTarget, m_abortOpen, m_abortText } = this.state;

        return (
            <div className="d-flex flex-wrap align-items-center gap-2 mb-2 p-1 border rounded css_margin_top_small"
                data-role="run-banner" role="status" aria-live="polite">
                {/* phase + divergence */}
                <span className="d-inline-flex align-items-center gap-1" data-role="run-phase">
                    <span className="text-muted">{fn_T('runPhase', 'Phase')}:</span>
                    {(c_banner.phase !== null)
                        ? <span className={'badge ' + (c_banner.diverged ? 'bg-warning text-dark' : 'bg-info text-dark')}
                            data-role="run-phase-id">{c_banner.phase}</span>
                        : <span className="text-muted" data-role="run-phase-id">—</span>}
                    {c_banner.diverged === true &&
                        <span className="text-warning" data-role="run-phase-diverged"
                            title={fn_T('runPhaseDiverged', 'fleet phase disagree')}>⚠</span>}
                </span>

                {/* elapsed on the fleet clock */}
                <span className="d-inline-flex align-items-center gap-1" data-role="run-elapsed">
                    <span className="text-muted">{fn_T('runElapsed', 'elapsed')}:</span>
                    <span className="txt-theme-aware">{fn_runElapsedText(c_elapsed_ms)}</span>
                    {c_fleet.tq === 0 && c_replay !== true &&
                        <span className="badge bg-secondary" data-role="run-tq0"
                            title={fn_T('runTq0', 'no fleet clock — relative time shown')}>tq 0</span>}
                </span>

                {c_banner.ended === true &&
                    <span className="badge bg-secondary" data-role="run-ended">{fn_T('runEnded', 'OP_END')}</span>}

                {/* SG-03 — the running op_hash (short form) + a chip when the
                    workspace holds a different (or no) plan */}
                {typeof c_run.operation_hash === 'string' && c_run.operation_hash !== '' && (
                    <span className="d-inline-flex align-items-center gap-1" data-role="run-ophash">
                        <span className="text-muted">{fn_T('runOpHash', 'op_hash')}:</span>
                        <code className="txt-theme-aware" data-role="run-ophash-short"
                            title={c_run.operation_hash}>{fn_shortHash(c_run.operation_hash)}</code>
                        {c_replay !== true && this.fn_opMismatch(c_run.operation_hash) === true && (
                            <span className="badge bg-warning text-dark" data-role="run-ophash-mismatch"
                                title={fn_T('runOpHashMismatchTip', 'the workspace holds a different plan — the Flow tab can load the running one')}>
                                {fn_T('runOpHashMismatch', 'plan mismatch')}</span>)}
                    </span>)}

                {/* live counts */}
                <span className="d-inline-flex align-items-center gap-1" data-role="run-counts">
                    <span className="badge bg-success" data-role="run-alive"
                        title={fn_T('runAliveTip', 'roster entries alive')}>{c_banner.alive} {fn_T('runAlive', 'alive')}</span>
                    <span className="badge bg-warning text-dark" data-role="run-stale"
                        title={fn_T('runStaleTip', 'roster entries stale')}>{c_banner.stale} {fn_T('runStale', 'stale')}</span>
                    <span className="badge bg-danger" data-role="run-lost"
                        title={fn_T('runLostTip', 'roster entries lost')}>{c_banner.lost} {fn_T('runLost', 'lost')}</span>
                </span>

                <span className="d-inline-flex align-items-center gap-1" data-role="run-targets">
                    <span className="text-muted">{fn_T('runTargets', 'Targets')}:</span>
                    <span className="txt-theme-aware">{c_targetText}</span>
                </span>

                {c_banner.approvals > 0 && (
                    <span className="badge bg-warning text-dark" data-role="run-approvals"
                        title={fn_T('runApprovalsTip', 'pending approvals — the approval panel (P6-07) answers them')}>
                        {fn_T('runApprovals', '{{count}} approval(s) pending', { count: c_banner.approvals })}
                    </span>
                )}

                {/* MP-0494 — the run carries a live amend (or one is in
                    flight / failed); the reason rides the title */}
                {c_amend !== null && (
                    <span className={'badge ' + (c_amend.phase === 'failed' ? 'bg-danger'
                        : c_amend.phase === 'done' ? 'bg-info text-dark' : 'bg-warning text-dark')}
                        data-role="run-amend"
                        data-phase={c_amend.phase}
                        title={typeof c_amend.reason === 'string' && c_amend.reason !== ''
                            ? c_amend.reason
                            : fn_T('runAmendTip', 'the run carries an amended operation — no abort went out')}>
                        {c_amend.phase === 'failed'
                            ? fn_T('runAmendFailed', 'amend failed')
                            : c_amend.phase === 'done'
                                ? fn_T('runAmendDone', 'live amend')
                                : fn_T('runAmendLive', 'amending…')}
                    </span>
                )}

                {/* P6-07 — operation-level actions (hidden in replay) */}
                {c_replay !== true && (
                    <span className="d-inline-flex align-items-center gap-1 ms-auto"
                        data-role="run-ops">
                        {c_opEvents.length > 0 && (
                            <React.Fragment>
                                <select className="form-select form-select-sm py-0"
                                    style={{ fontSize: '11px', width: 'auto' }}
                                    aria-label={fn_T('runOpFireEvent', 'fire event')}
                                    data-role="run-op-fire-pick"
                                    value={m_fireEvent}
                                    onChange={(e) => this.setState({ m_fireEvent: e.target.value })}>
                                    <option value="">{fn_T('runOpFireEvent', 'fire event')}…</option>
                                    {c_opEvents.map((n) => (
                                        <option key={n} value={n}>{n}</option>))}
                                </select>
                                <select className="form-select form-select-sm py-0"
                                    style={{ fontSize: '11px', width: 'auto' }}
                                    aria-label={fn_T('runOpFireTarget', 'fire target')}
                                    data-role="run-op-fire-target"
                                    value={m_fireTarget}
                                    onChange={(e) => this.setState({ m_fireTarget: e.target.value })}>
                                    <option value="">{fn_T('runOpFleet', 'fleet')}</option>
                                    {[...c_run.units.keys()].map((p) => (
                                        <option key={p} value={p}>
                                            {c_run.units.get(p).name || p}</option>))}
                                </select>
                                <button type="button"
                                    className="btn btn-sm btn-outline-warning py-0 px-1"
                                    style={{ fontSize: '11px' }}
                                    data-role="run-op-fire"
                                    title={fn_T('runOpFireTip', 'emit the event — units waiting on it proceed')}
                                    disabled={m_fireEvent === ''}
                                    onClick={() => this.fn_fire(c_run)}>
                                    {fn_T('runOpFire', 'fire')}
                                </button>
                            </React.Fragment>)}
                        <button type="button"
                            className="btn btn-sm btn-outline-danger py-0 px-1"
                            style={{ fontSize: '11px' }}
                            data-role="run-op-abort"
                            title={fn_T('runOpAbortTip', 'abort the run on every unit')}
                            onClick={() => this.setState({ m_abortOpen: !m_abortOpen, m_abortText: '' })}>
                            {fn_T('runOpAbort', 'abort')}
                        </button>
                    </span>)}
                {c_replay !== true && m_abortOpen === true && (
                    <span className="d-inline-flex align-items-center gap-1"
                        data-role="run-op-abort-confirm">
                        <span className="text-danger" style={{ fontSize: '11px' }}>
                            {fn_T('runOpAbortType', 'type ABORT to end the run on every unit')}:
                        </span>
                        <input type="text" className="form-control form-control-sm py-0"
                            style={{ fontSize: '11px', width: '90px' }}
                            data-role="run-op-abort-input"
                            value={m_abortText}
                            onChange={(e) => this.setState({ m_abortText: e.target.value })} />
                        <button type="button"
                            className="btn btn-sm btn-danger py-0 px-1"
                            style={{ fontSize: '11px' }}
                            data-role="run-op-abort-go"
                            title={fn_T('runOpAbortGoTip', 'confirm — end the run on every unit')}
                            disabled={m_abortText !== 'ABORT'}
                            onClick={() => this.fn_abort(c_run)}>
                            {fn_T('runOpAbortGo', 'abort')}
                        </button>
                        <button type="button"
                            className="btn btn-sm btn-outline-secondary py-0 px-1"
                            style={{ fontSize: '11px' }}
                            data-role="run-op-abort-cancel"
                            title={fn_T('runOpCancelTip', 'close without aborting')}
                            onClick={() => this.setState({ m_abortOpen: false })}>
                            {fn_T('runOpCancel', 'cancel')}
                        </button>
                    </span>)}
            </div>
        );
    }
}

export default ClssRunBanner;
