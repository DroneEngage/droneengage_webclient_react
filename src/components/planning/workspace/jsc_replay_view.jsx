/**
 * TASK-P6-08 — ClssReplayView: the workspace Replay tab.
 *
 * Post-operation debrief: pick a run (live, cloud-listed, or one the
 * GCS journal saw), collect the participants' journals (vehicle 1088
 * downloads + the GCS page, uploaded as de_journal rows; or the rows
 * loaded back for a cold replay), then scrub the merged model with a
 * fleet-time slider — the P6-06 banner/timeline/cards render the
 * projected RunState at the cursor while js_replayMapLayer draws
 * trails, targets and photo/detection pins on the map. The Report
 * button exports the self-contained debrief HTML (printable to PDF).
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import * as js_helpers from '../../../js/helpers/js_helpers.js';
import { js_runStore } from '../../../js/fleet/js_runStore.js';
import { js_gcsJournal } from '../../../js/fleet/js_gcsJournal.js';
import { js_replayCollect } from '../../../js/fleet/js_replayCollect.js';
import { js_replayStore } from '../../../js/fleet/js_replayStore.js';
import { js_replayMapLayer } from '../../../js/fleet/js_replayMapLayer.js';
import { fn_replayRun } from '../../../js/core/mission/replay/merge';
import { fn_buildReport } from '../../../js/core/mission/replay/report';
import { fn_runGraphReplay } from '../../../js/core/mission/graph/runGraph';
import { fn_runGraphCompleteness } from '../../../js/core/mission/graph/completeness';
import { fn_runOpHash } from '../../../js/core/mission/runOpHash';
import { fn_opGraph } from '../../../js/core/mission/graph/opGraph';
import { fn_collabGraph } from '../../../js/core/mission/graph/collab';
import { fn_predictTimeline } from '../../../js/core/mission/graph/predict';
import {
    fn_collabTimes, fn_collabFromRun, fn_planTimes,
} from '../../../js/core/mission/graph/collabRun';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { ClssRunBanner, fn_runElapsedText } from './jsc_run_banner.jsx';
import { ClssRunTargets } from './jsc_run_targets.jsx';
import { ClssRunTimeline } from './jsc_run_timeline.jsx';
import { ClssRunCards } from './jsc_run_cards.jsx';
import { ClssCollabDiagram } from './jsc_collab_diagram.jsx';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_UNIT_BADGE = {
    pending:     'badge bg-secondary',
    downloading: 'badge bg-info text-dark',
    loading:     'badge bg-info text-dark',
    ready:       'badge bg-success',
    uploading:   'badge bg-info text-dark',
    uploaded:    'badge bg-success',
    cloud:       'badge bg-primary',
    missing:     'badge bg-warning text-dark',
    error:       'badge bg-danger',
};

/**
 * A js_runJournal-shaped provider over the merged model's own stamped
 * lines — the timeline's hover/marks lanes then serve the journals the
 * replay was built from (no network).
 */
function fn_replayJournalProvider(p_model) {
    const c_folds = new Map();
    for (const f of (p_model?.units ?? [])) c_folds.set(f.unit, f);
    return {
        fn_request: () => {},
        fn_state: (p_party) => c_folds.has(p_party) ? 'ready' : 'idle',
        fn_near: (p_party, p_run, p_t_ms, p_count) => {
            const f = c_folds.get(p_party);
            if (f === undefined) return null;
            let c_best = -1;
            let c_dist = Infinity;
            for (let i = 0; i < f.stamped.length; ++i) {
                const d = Math.abs(f.stamped[i].t_ms - p_t_ms);
                if (d < c_dist) { c_dist = d; c_best = i; }
            }
            if (c_best < 0) return [];
            const c_half = Math.floor((p_count ?? 8) / 2);
            const c_lo = Math.max(0, c_best - c_half);
            const c_hi = Math.min(f.stamped.length, c_lo + (p_count ?? 8));
            return f.stamped.slice(c_lo, c_hi);
        },
        fn_marks: (p_party) => {
            const f = c_folds.get(p_party);
            if (f === undefined) return null;
            return f.stamped
                .filter((e) => e.line.kind !== 'CLOCK')
                .map((e) => ({ t_ms: e.t_ms, kind: e.line.kind, text: e.line.text }));
        },
    };
}

export class ClssReplayView extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_update: 0 };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.m_collectV = 0;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const me = this;
        // the replay playback engine (250 ms tick while playing), the
        // collection orchestrator, and the live run store all repaint us
        this.m_unsubs.push(js_replayStore.fn_subscribe(() => me.fn_repaint()));
        this.m_unsubs.push(js_replayCollect.fn_subscribe(() => {
            me.m_collectV += 1;
            me.fn_repaint();
        }));
        this.m_unsubs.push(js_runStore.fn_subscribe(() => me.fn_repaint()));
        js_replayMapLayer.fn_setActive(this.props.p_active === true);
    }

    componentDidUpdate(prevProps) {
        if (prevProps.p_active !== this.props.p_active) {
            js_replayMapLayer.fn_setActive(this.props.p_active === true);
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
        js_replayMapLayer.fn_setActive(false);
    }

    fn_repaint() {
        if (this.m_flag_mounted === false) return;
        this.setState(prevState => ({ m_update: prevState.m_update + 1 }));
    }

    fn_onReport(c_model, c_run, c_graphInfo, c_roster, c_missingJ) {
        if (c_model === null) return;
        const c_opg = js_replayCollect.fn_opGraphFor(c_run);
        const c_runG = (c_graphInfo !== null) ? c_graphInfo.graph
            : fn_runGraphReplay(c_model, c_opg);
        /* CS-06 — the Collaboration section: the plan view (static
         * svg + planned/actual/delta table) when the workspace op's
         * hash matches the run, the observed-only graph otherwise. */
        let c_collabOpts = {};
        try {
            const c_state = js_opStore.fn_getSnapshot();
            const c_op = c_state?.op ?? null;
            if (c_op !== null &&
                typeof c_model.operation_hash === 'string' &&
                c_model.operation_hash !== '' &&
                fn_runOpHash(c_op, c_state?.deploy?.inputs) === c_model.operation_hash) {
                const g = fn_opGraph(c_op, undefined, { inputs: c_state?.deploy?.inputs });
                const collab = fn_collabGraph(g);
                const join = fn_collabTimes(collab, c_runG);
                const pred = fn_predictTimeline(c_op, undefined, g);
                c_collabOpts = {
                    collab,
                    collab_times: join.times,
                    collab_plan: fn_planTimes(collab, pred),
                    collab_t0_ms: c_model.extent !== null
                        ? c_model.extent.t0 : null,
                    collab_svg: ClssCollabDiagram.fn_staticSvg({
                        p_graph: collab, p_times: join.times,
                        p_cursor: Number.MAX_SAFE_INTEGER,
                        p_showFuture: true,
                        p_unitsByRole: join.units,
                        p_firedBy: new Map(Object.entries(join.firedBy)),
                    }),
                };
            } else if (c_runG !== null) {
                const obs = fn_collabFromRun(c_runG);
                c_collabOpts = {
                    collab: obs.graph,
                    collab_times: obs.times,
                    collab_svg: ClssCollabDiagram.fn_staticSvg({
                        p_graph: obs.graph, p_times: obs.times,
                        p_cursor: Number.MAX_SAFE_INTEGER,
                        p_unitsByRole: obs.units,
                        p_firedBy: new Map(Object.entries(obs.firedBy)),
                    }),
                };
            }
        } catch (e) { c_collabOpts = {}; }
        const c_html = fn_buildReport(c_model, {
            op_graph: c_opg,
            run_graph: c_runG,
            live_graph: (() => {
                const c_row = js_replayCollect.fn_runGraphRow(c_run, 'live');
                return (c_row !== null) ? c_row.graph : null;
            })(),
            roster: c_roster,
            missing: c_missingJ,
            ...c_collabOpts,
        });
        const c_name = `debrief_${c_model.operation_name || 'op'}_${c_model.run.slice(0, 8)}.html`;
        js_helpers.fn_saveAs(c_html, c_name, 'text/html;charset=utf-8');
    }

    render() {
        const me = this;
        const c_run = js_replayStore.fn_run();
        const c_model = js_replayStore.fn_model();
        const c_extent = (c_model !== null) ? c_model.extent : null;
        const c_t = js_replayStore.fn_t();
        const c_playing = js_replayStore.fn_playing();
        const c_speed = js_replayStore.fn_speed();
        const c_units = (c_run !== '') ? js_replayCollect.fn_units(c_run) : [];

        // the RunState-shaped projection at the cursor — the P6-06 views
        // consume it unchanged
        const c_proj = (c_model !== null && c_extent !== null) ? fn_replayRun(c_model, c_t) : null;

        const c_journal = fn_replayJournalProvider(c_model);

        // SG-11 — the run graph + its completeness: the stored merged
        // de_rungraph snapshot wins over the journal rebuild (the 'live'
        // row never does — it lacks journal fidelity), the count diffs
        // against the live row when it is in hand
        const c_roster = c_units.map((u) => ({ unit: u.party, role: u.role ?? '' }));
        const c_missingJ = c_units
            .filter((u) => u.lines === null || u.lines === undefined)
            .map((u) => u.party);
        const c_graphInfo = (() => {
            if (c_model === null || c_run === '') return null;
            const c_pref = js_replayCollect.fn_runGraph(c_run);
            const c_graph = (c_pref !== null) ? c_pref.graph
                : fn_runGraphReplay(c_model, js_replayCollect.fn_opGraphFor(c_run));
            const c_liveGraph = js_replayCollect.fn_runGraphRow(c_run, 'live');
            return {
                graph: c_graph,
                completeness: fn_runGraphCompleteness(c_graph, {
                    live: (c_liveGraph !== null) ? c_liveGraph.graph : null,
                    roster: c_roster,
                    missing: c_missingJ,
                }),
            };
        })();

        // run picker choices: live runs ∪ collect jobs ∪ cloud ∪ GCS journal
        const c_runChoices = (() => {
            const c_set = new Map();
            for (const r of js_runStore.fn_runs()) {
                c_set.set(r.run_id, `${r.operation_name || '?'} · ${r.run_id.slice(0, 8)}`);
            }
            for (const r of js_replayCollect.fn_jobRuns()) {
                if (c_set.has(r) !== true) c_set.set(r, r.slice(0, 8));
            }
            for (const r of js_replayCollect.fn_cloudRuns()) {
                if (c_set.has(r) !== true) c_set.set(r, `${r.slice(0, 8)} (cloud)`);
            }
            for (const r of js_gcsJournal.fn_runs()) {
                if (c_set.has(r) !== true) c_set.set(r, `${r.slice(0, 8)} (gcs)`);
            }
            return [...c_set.entries()].map(([run, label]) => ({ run, label }));
        })();

        const c_span = (c_extent !== null) ? c_extent.t1 - c_extent.t0 : 0;
        const c_step = Math.max(1, Math.floor(c_span / 500));
        const c_unsynced = (c_model !== null)
            ? c_model.units.filter((u) => u.clock.synced !== true) : [];
        const c_missing = c_units.filter((u) => u.state === 'missing');

        return (
            <div className="css_margin_top_small" data-role="replay-view">
                {/* run picker + collection actions */}
                <div className="d-flex flex-wrap align-items-center gap-1 mb-1"
                    data-role="replay-bar">
                    <span className="text-muted">{fn_T('replayPick', 'run')}:</span>
                    <select className="form-select form-select-sm w-auto py-0"
                        aria-label={fn_T('replayPick', 'run')}
                        data-role="replay-run-pick"
                        value={c_run}
                        onChange={(e) => js_replayStore.fn_setRun(e.target.value)}>
                        <option value="">{fn_T('replayPickNone', '(pick a run)')}</option>
                        {c_runChoices.map((r) => (
                            <option key={r.run} value={r.run}>{r.label}</option>))}
                    </select>
                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                        data-role="replay-collect" disabled={c_run === ''}
                        title={fn_T('replayCollectTip', 'download vehicle journals + upload the GCS page')}
                        onClick={() => js_replayCollect.fn_collect(c_run)}>
                        {fn_T('replayCollect', 'Collect journals')}
                    </button>
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="replay-cloud-list"
                        title={fn_T('replayCloudListTip', 'list journal rows in cloud storage')}
                        onClick={() => js_replayCollect.fn_listCloud()}>
                        {fn_T('replayCloudList', 'List cloud')}
                    </button>
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="replay-cloud-load" disabled={c_run === ''}
                        title={fn_T('replayCloudLoadTip', 'load this run\'s journals from cloud storage')}
                        onClick={() => js_replayCollect.fn_loadCloud(c_run)}>
                        {fn_T('replayCloudLoad', 'Load cloud')}
                    </button>
                    {c_model !== null && (
                        <button type="button" className="btn btn-outline-success btn-sm py-0"
                            data-role="replay-report"
                            title={fn_T('replayReportTip', 'export the debrief report (printable to PDF)')}
                            onClick={() => me.fn_onReport(c_model, c_run, c_graphInfo, c_roster, c_missingJ)}>
                            {fn_T('replayReport', 'Report')}
                        </button>)}
                </div>

                {/* per-unit journal status */}
                {c_units.length > 0 && (
                    <div className="d-flex flex-wrap align-items-center gap-1 mb-1"
                        data-role="replay-units">
                        {c_units.map((u) => (
                            <span key={u.party}
                                className="d-inline-flex align-items-center gap-1 border rounded px-1"
                                data-role="replay-unit" data-party={u.party}
                                title={u.error ?? u.source ?? ''}>
                                <span className={C_UNIT_BADGE[u.state] ?? 'badge bg-secondary'}
                                    data-role="replay-unit-state">{u.state}</span>
                                <span className="txt-theme-aware">{u.name || u.party}</span>
                                {u.lines !== null && u.lines !== undefined &&
                                    <span className="text-muted">{u.lines.length}L</span>}
                                {u.state === 'error' && u.error !== undefined &&
                                    <span className="text-danger" style={{ fontSize: '10px' }}
                                        data-role="replay-unit-error">{u.error}</span>}
                                {(u.state === 'missing' || u.state === 'error') &&
                                    u.party !== 'gcs' && (
                                    <button type="button"
                                        className="btn btn-link btn-sm p-0"
                                        data-role="replay-unit-retry"
                                        title={fn_T('replayRetryTip', 'ask this unit again')}
                                        onClick={() => js_replayCollect.fn_retry(c_run, u.party)}>
                                        ↻</button>)}
                            </span>))}
                    </div>)}

                {c_run === '' && (
                    <p className="text-muted" data-role="replay-empty">
                        {fn_T('replayEmpty', 'pick a run — collect its journals (live) or load them from the cloud (older runs)')}
                    </p>)}
                {c_run !== '' && c_model === null && (
                    <p className="text-muted" data-role="replay-no-model">
                        {fn_T('replayNoModel', 'no journal lines yet — Collect journals or Load cloud')}
                    </p>)}

                {c_model !== null && c_extent !== null && (
                    <>
                        {/* playback bar */}
                        <div className="d-flex align-items-center gap-1 mb-1 p-1 border rounded"
                            data-role="replay-playbar">
                            <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                                data-role="replay-start" aria-label={fn_T('replayStart', 'start')}
                                title={fn_T('replayStart', 'back to start')}
                                onClick={() => js_replayStore.fn_seek(c_extent.t0)}>⏮</button>
                            <button type="button" className="btn btn-outline-info btn-sm py-0"
                                data-role="replay-play" aria-pressed={c_playing}
                                aria-label={fn_T('replayPlay', 'play')}
                                onClick={() => js_replayStore.fn_toggle()}>
                                {c_playing ? '⏸' : '▶'}
                            </button>
                            <select className="form-select form-select-sm w-auto py-0"
                                aria-label={fn_T('replaySpeed', 'speed')}
                                data-role="replay-speed"
                                value={c_speed}
                                onChange={(e) => js_replayStore.fn_setSpeed(Number(e.target.value))}>
                                {js_replayStore.fn_speeds().map((s) => (
                                    <option key={s} value={s}>{s}×</option>))}
                            </select>
                            <input type="range" className="form-range flex-grow-1"
                                data-role="replay-slider"
                                min={c_extent.t0} max={c_extent.t1} step={c_step}
                                value={c_t}
                                aria-label={fn_T('replaySlider', 'replay time')}
                                onChange={(e) => js_replayStore.fn_seek(Number(e.target.value))} />
                            <span className="text-muted text-nowrap" data-role="replay-clock"
                                title={new Date(c_t).toISOString()}>
                                {fn_runElapsedText(c_t - c_extent.t0)}
                            </span>
                        </div>

                        {/* collection warnings + unsynced clocks */}
                        {c_unsynced.length > 0 && (
                            <div className="text-warning mb-1" data-role="replay-unsynced"
                                style={{ fontSize: '12px' }}>
                                ⚠ {fn_T('replayUnsynced', 'unsynced journal clock')}:{' '}
                                {c_unsynced.map((u) => u.name || u.unit).join(', ')}
                            </div>)}
                        {c_missing.length > 0 && (
                            <div className="text-warning mb-1" data-role="replay-missing"
                                style={{ fontSize: '12px' }}>
                                ⚠ {fn_T('replayMissing', 'no journal')}:{ ' '}
                                {c_missing.map((u) => u.name || u.party).join(', ')}
                            </div>)}
                        {(c_model.warnings ?? []).map((w, i) => (
                            <div key={i} className="text-warning mb-1"
                                data-role="replay-warning" style={{ fontSize: '12px' }}>
                                ⚠ {w}
                            </div>))}
                        {/* SG-11 — run-graph completeness: resolved of total
                            placeholders, remaining greys' missing journals */}
                        {c_graphInfo !== null && c_graphInfo.completeness.total > 0 && (
                            <div className="text-muted mb-1" style={{ fontSize: '12px' }}
                                data-role="replay-graph-completeness">
                                {fn_T('replayGraphResolved',
                                    '{{resolved}} of {{total}} placeholders resolved',
                                    { resolved: c_graphInfo.completeness.resolved,
                                      total: c_graphInfo.completeness.total })}
                                {c_graphInfo.completeness.remaining > 0 && (
                                    <span className="text-warning"
                                        data-role="replay-graph-missing">
                                        {' — '}{fn_T('replayGraphAwaiting', 'awaiting journal of')}{' '}
                                        {[...new Set(c_graphInfo.completeness.gaps
                                            .flatMap((g) => (g.missing.length > 0)
                                                ? g.missing : g.units))]
                                            .sort().join(', ')}
                                    </span>)}
                            </div>)}

                        <ClssRunBanner p_run={c_proj} p_now={c_t} />
                        <ClssRunTargets p_run={c_proj} p_now={c_t} />
                        <ClssRunTimeline p_run={c_proj} p_now={c_t}
                            p_journal={c_journal}
                            p_model={c_model}
                            p_onSeek={(t) => js_replayStore.fn_seek(t)} />
                        <ClssRunCards p_run={c_proj} p_now={c_t} />

                        {/* pins + anomalies */}
                        {c_model.pins.length > 0 && (
                            <div className="border rounded p-1 mt-2" data-role="replay-pins">
                                <div className="text-muted mb-1" style={{ fontSize: '12px' }}>
                                    {fn_T('replayPins', 'pins ({{count}})', { count: c_model.pins.length })}
                                    {' — '}{fn_T('replayPinsTip', 'click a pin to seek')}
                                </div>
                                {c_model.pins.map((p, i) => (
                                    <button key={i} type="button"
                                        className={'btn btn-sm py-0 me-1 mb-1 ' +
                                            (p.t_ms <= c_t ? 'btn-outline-info' : 'btn-outline-secondary')}
                                        data-role="replay-pin"
                                        title={`${p.kind} · ${p.unit}` +
                                            (p.file !== undefined ? ` · ${p.file}` : '') +
                                            (p.pos !== null
                                                ? ` · ${p.pos[0].toFixed(6)},${p.pos[1].toFixed(6)}` : '')}
                                        onClick={() => js_replayStore.fn_seek(p.t_ms)}>
                                        {p.kind === 'photo' ? '📷' : '◉'} {p.event || p.kind}
                                        {' '}{fn_runElapsedText(p.t_ms - c_extent.t0)}
                                    </button>))}
                            </div>)}
                        {c_model.anomalies.length > 0 && (
                            <div className="border rounded p-1 mt-2" data-role="replay-anomalies">
                                <div className="text-muted mb-1" style={{ fontSize: '12px' }}>
                                    {fn_T('replayAnomalies', 'anomalies ({{count}})', { count: c_model.anomalies.length })}
                                </div>
                                {c_model.anomalies.map((a, i) => (
                                    <button key={i} type="button"
                                        className={'btn btn-sm py-0 me-1 mb-1 ' +
                                            (a.t_ms <= c_t ? 'btn-outline-danger' : 'btn-outline-secondary')}
                                        data-role="replay-anomaly"
                                        title={a.text}
                                        onClick={() => js_replayStore.fn_seek(a.t_ms)}>
                                        {a.kind} {a.unit}
                                        {' '}{fn_runElapsedText(a.t_ms - c_extent.t0)}
                                    </button>))}
                            </div>)}
                    </>)}
            </div>
        );
    }
}

export default ClssReplayView;
