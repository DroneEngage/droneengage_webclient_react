/**
 * TASK-P6-06 — ClssRunView: the workspace Run tab.
 *
 * The live view of a running operation on one screen: the phase banner
 * (phase majority + elapsed + OP_END + counts), the Gantt timeline
 * (mission/sensor lanes, gates, pauses, marks, journal hover) and the
 * attention-sorted vehicle cards — all fed by js_runStore's pure run
 * model (1092 roster + 1087 status + 1090 events + the world model).
 * The run shown is the deploy slice's run when set, else the run with
 * the newest traffic; a picker lists every known run.
 *
 * TASK-P6-07 — the operator surface: the approval queue docks sticky at
 * the top (it stays floating on the other pages), the banner carries
 * the operation actions (fire a declared event, typed-confirm abort),
 * the sector strip reassigns lanes via the 1094 release, the cards
 * carry the per-vehicle actions, and the event log closes the tab. The
 * map layers activate while the tab is visible (js_runMapLayer) and
 * release on tab switch/unmount.
 */
import React from 'react';
import Draggable from 'react-draggable';

import i18n from '../../../js/i18n.js';
import { DIALOG_ICONS } from '../../../js/config/assets.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_runStore } from '../../../js/fleet/js_runStore.js';
import { js_runMapLayer } from '../../../js/fleet/js_runMapLayer.js';
import { ClssApprovalQueue } from '../../approvals/jsc_approval_queue.jsx';
import { ClssRunBanner } from './jsc_run_banner.jsx';
import { ClssRunSectors } from './jsc_run_sectors.jsx';
import { ClssRunTargets } from './jsc_run_targets.jsx';
import { ClssRunTimeline } from './jsc_run_timeline.jsx';
import { ClssRunCards } from './jsc_run_cards.jsx';
import { ClssRunEventLog } from './jsc_run_eventlog.jsx';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

export class ClssRunView extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_pick: '',     // operator override: '' = the deploy/active run
            m_update: 0,    // store/clock refresh token
            m_log: false,   // the event log floats open only on demand
            m_logMin: false, // the float minimized to its drag header
            m_logOpaque: false, // pinned opaque — else fades to 0.4 like every dialog
        };
        this.m_flag_mounted = false;
        this.m_logRef = React.createRef();      // Draggable's nodeRef (React 19 — no findDOMNode)
        this.m_eventlogRef = React.createRef(); // ClssRunEventLog instance (csv export)
        this.m_logOpacityWired = null;          // the card element the hover-fade is wired on
        this.m_unsubRun = null;
        this.m_unsubOp = null;
        this.m_timer = null;                    // 1 s age refresh
        this.fn_update = this.fn_update.bind(this);
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // the same sources the useRunStore/useOpStore hooks wrapped
        this.m_unsubRun = js_runStore.fn_subscribe(this.fn_update);
        this.m_unsubOp = js_opStore.fn_subscribe(this.fn_update);
        this.m_timer = setInterval(this.fn_update, 1000);
        this.fn_syncMap();
        this.fn_syncLogOpacity();
    }

    componentDidUpdate() {
        this.fn_syncMap();
        this.fn_syncLogOpacity();
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_unsubRun !== null) { this.m_unsubRun(); this.m_unsubRun = null; }
        if (this.m_unsubOp !== null) { this.m_unsubOp(); this.m_unsubOp = null; }
        if (this.m_timer !== null) { clearInterval(this.m_timer); this.m_timer = null; }
        js_runMapLayer.fn_setActive(false);
    }

    fn_update() {
        if (this.m_flag_mounted !== true) return;
        this.setState((s) => ({ m_update: s.m_update + 1 }));
    }

    fn_active() {
        return this.props.p_active === true;
    }

    /** the shown run: the operator's pick, else the deploy slice's run,
     *  else the run with the newest traffic. */
    fn_runId() {
        if (this.state.m_pick !== '') return this.state.m_pick;
        const st = js_opStore.fn_getSnapshot();
        const dep = (st !== null && st !== undefined && st.deploy !== null &&
                     st.deploy !== undefined) ? (st.deploy.run ?? '') : '';
        return (dep !== '') ? dep : (js_runStore.fn_activeRun() ?? '');
    }

    /** the map layers follow the tab's visibility + the shown run. */
    fn_syncMap() {
        const c_active = this.fn_active();
        js_runMapLayer.fn_setActive(c_active);
        if (c_active === true) js_runMapLayer.fn_setRun(this.fn_runId());
    }

    /** the float fades on mouseout like every ClssDialogBase dialog —
     *  wired imperatively (not via style prop) so the 1 s tick never
     *  fights a live hover. */
    fn_syncLogOpacity() {
        const el = this.m_logRef.current;
        if (el === null) { this.m_logOpacityWired = null; return; }
        if (this.m_logOpacityWired === el) return;
        this.m_logOpacityWired = el;
        el.style.opacity = this.state.m_logOpaque === true ? '1.0' : '0.4';
        el.onmouseover = () => { el.style.opacity = '1.0'; };
        el.onmouseout = () => { el.style.opacity = this.state.m_logOpaque ? '1.0' : '0.4'; };
    }

    /** the opacity pin — ○/●, same as ClssDialogBase.fn_opacityDialog. */
    fn_logOpacity() {
        const opaque = this.state.m_logOpaque !== true;
        this.setState({ m_logOpaque: opaque });
        const el = this.m_logRef.current;
        if (opaque === true && el !== null) el.style.opacity = '1.0';
    }

    /** csv export lives on the header like the other dialog actions. */
    fn_logCsv() {
        const log = this.m_eventlogRef.current;
        if (log !== null) log.fn_csv();
    }

    render() {
        const c_runId = this.fn_runId();
        const c_run = (c_runId !== '') ? js_runStore.fn_run(c_runId) : null;
        const c_runs = js_runStore.fn_runs();
        const c_runChoices = c_runs
            .map((r) => ({ run: r.run_id, label: `${r.operation_name || '?'} · ${r.run_id.slice(0, 8)}` }));

        return (
            <div className="css_margin_top_small" data-role="run-view">
                {/* P6-07: the approval queue docks at the top of the Run tab
                    (floating on the other pages; p_active lets the docked
                    copy suppress the page's floating one) */}
                <ClssApprovalQueue p_docked={true} p_active={this.fn_active()} />
                {c_runs.length > 1 && (
                    <div className="d-flex align-items-center gap-1 mb-1" data-role="run-picker">
                        <span className="text-muted">{fn_T('runPick', 'run')}:</span>
                        <select className="form-select form-select-sm w-auto py-0"
                            aria-label={fn_T('runPick', 'run')}
                            value={this.state.m_pick}
                            onChange={(e) => this.setState({ m_pick: e.target.value })}>
                            <option value="">{fn_T('runPickActive', '(latest)')}</option>
                            {c_runChoices.map((r) => (
                                <option key={r.run} value={r.run}>{r.label}</option>))}
                        </select>
                    </div>)}

                {c_run === null && (
                    <p className="text-muted" data-role="run-empty">
                        {fn_T('runEmpty', 'no live run yet — deploy + start an operation, or wait for roster traffic')}
                    </p>)}
                {c_run !== null && (
                    <React.Fragment>
                        {/* pe-5 clears the overlay's own sticky ✕ — it
                            floats at this row's top-right corner */}
                        <div className="d-flex justify-content-end mb-1 pe-5" data-role="run-toolbar">
                            <button type="button"
                                className={'btn btn-sm py-0 px-2 ' + (this.state.m_log === true
                                    ? 'btn-info' : 'btn-outline-secondary')}
                                data-role="run-log-open"
                                aria-pressed={this.state.m_log === true}
                                title={fn_T('runLogOpenTip', 'open the run event log in a floating panel')}
                                onClick={() => this.setState((s) => ({ m_log: !s.m_log }))}>
                                {fn_T('runLogOpen', 'event log')}
                            </button>
                        </div>
                        <ClssRunBanner p_run={c_run} />
                        <ClssRunSectors p_run={c_run} />
                        <ClssRunTargets p_run={c_run} />
                        <ClssRunTimeline p_run={c_run} />
                        <ClssRunCards p_run={c_run} />
                    </React.Fragment>)}
                {/* the event log floats as a draggable dialog — kept out
                    of dialogService's single-active-dialog host so it stays
                    non-modal alongside the page and any open control dialog */}
                {this.state.m_log === true && c_run !== null && (
                    <div className="run-eventlog-container">
                        <Draggable nodeRef={this.m_logRef}
                            handle=".js-draggable-handle"
                            cancel="button, input, textarea, select, option, a">
                            {/* the card — not the fixed container — carries the
                                Draggable ref, so its translate never fights the
                                container's positioning (approval-queue pattern) */}
                            <div ref={this.m_logRef} className="card run-eventlog-float txt-theme-aware shadow"
                                data-role="run-eventlog-float">
                                <div className="card-header d-flex align-items-center py-1 px-2 bg-warning text-dark js-draggable-handle">
                                    <strong>{fn_T('runLogTitle', 'event log')}</strong>
                                    {/* ClssDialogBase chrome: extras then
                                        opacity / minimize / close */}
                                    <button type="button"
                                        className="btn btn-sm btn-link text-dark ms-auto p-0"
                                        data-role="run-log-csv"
                                        title={fn_T('runLogCsvTip', 'export the filtered rows as csv')}
                                        aria-label={fn_T('runLogCsvTip', 'export the filtered rows as csv')}
                                        onClick={() => this.fn_logCsv()}>
                                        {fn_T('runLogCsv', 'csv')}
                                    </button>
                                    <button type="button"
                                        className="btn btn-sm btn-link text-dark p-0 ms-2"
                                        data-role="run-log-opacity"
                                        title={fn_T('runLogOpaqueTip', 'keep the event log opaque')}
                                        aria-label={fn_T('runLogOpaqueTip', 'keep the event log opaque')}
                                        onClick={() => this.fn_logOpacity()}>
                                        {this.state.m_logOpaque === true
                                            ? DIALOG_ICONS.OPAQUE : DIALOG_ICONS.TRANSPARENT}
                                    </button>
                                    <button type="button"
                                        className="btn btn-sm btn-link text-dark p-0 ms-2"
                                        data-role="run-log-minimize"
                                        title={fn_T('runLogMinTip', 'minimize the event log')}
                                        aria-label={fn_T('runLogMinTip', 'minimize the event log')}
                                        onClick={() => this.setState((s) => ({ m_logMin: !s.m_logMin }))}>
                                        {this.state.m_logMin === true
                                            ? DIALOG_ICONS.MAXIMIZE : DIALOG_ICONS.MINIMIZE}
                                    </button>
                                    <button type="button"
                                        className="btn btn-sm btn-link text-dark p-0 ms-2"
                                        data-role="run-log-close"
                                        title={fn_T('runLogCloseTip', 'close the event log')}
                                        aria-label={fn_T('runLogCloseTip', 'close the event log')}
                                        onClick={() => this.setState({ m_log: false })}>
                                        {DIALOG_ICONS.CLOSE}
                                    </button>
                                </div>
                                {this.state.m_logMin !== true && (
                                    <div className="card-body p-1">
                                        <ClssRunEventLog ref={this.m_eventlogRef} p_run={c_run} />
                                    </div>)}
                            </div>
                        </Draggable>
                    </div>)}
            </div>
        );
    }
}

export default ClssRunView;
