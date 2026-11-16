/**
 * TASK-P6-06 — ClssRunTimeline: the Run tab's live Gantt timeline.
 *
 * One row per unit (plus a sensor-lane sub-row when the unit carries
 * sensor missions): mission bars coloured per mission (the same palette
 * the map editor uses), gate-hold and pause spans, event/fault/approval
 * marks. The window zooms (buttons + wheel), pans (buttons + drag) and
 * "follow now" pins the right edge to the fleet now.
 *
 * Hover over a row asks js_runJournal for the unit's 1088 journal
 * (paged, cached) and shows the lines nearest the hovered time.
 *
 * TASK-SG-07 — the RunGraph (SG-06) rides the same lanes: an
 * incremental CRunGraphBuilder folds the shown RunState (or the
 * p_model ReplayModel) into the runtime story graph, 'fired' edges
 * draw as arrows between unit lanes at their fleet times (dashed when
 * inferred, grey stubs for placeholder ends), 'switch' edges draw as
 * diamond markers, a unit that acted on another unit's event draws a
 * green 'response' link from its lane back to the event's source, the
 * ClssRunStory panel under the timeline lists
 * the graph as beats — a click seeks the replay cursor / flashes the
 * unit's lane — and the same beats are written on the lanes' bars
 * (fn_storyLaneLabels, the 'labels' toggle).
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { js_fleetClock } from '../../../js/fleet/js_fleetClock.js';
import { js_fleetRoster } from '../../../js/fleet/js_fleetRoster.js';
import { js_runJournal } from '../../../js/fleet/js_runJournal.js';
import { js_replayCollect } from '../../../js/fleet/js_replayCollect.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import {
    CRunGraphBuilder, fn_runGraphAt,
} from '../../../js/core/mission/graph/runGraph';
import { fn_opGraph } from '../../../js/core/mission/graph/opGraph';
import { fn_collabGraph } from '../../../js/core/mission/graph/collab';
import { fn_predictTimeline } from '../../../js/core/mission/graph/predict';
import {
    fn_collabTimes, fn_collabFromRun, fn_planTimes, fn_collabDeltas,
} from '../../../js/core/mission/graph/collabRun';
import { fn_runOpHash } from '../../../js/core/mission/runOpHash';
import {
    fn_timelineRows, fn_timelineExtent, fn_runBanner,
} from '../../../js/core/mission/run/runView';
import {
    fn_runTimelineSvg, fn_runTimelineMermaid, fn_tlRowH,
    TL_LABEL_W, TL_ROW_H as TL_EXP_ROW_H, TL_AXIS_H as TL_EXP_AXIS_H,
} from '../../../js/core/mission/run/runTimelineExport';
import * as js_helpers from '../../../js/helpers/js_helpers.js';
import { fn_runElapsedText } from './jsc_run_banner.jsx';
import { C_ENGINE_ICON } from './jsc_run_cards.jsx';
import {
    ClssRunStory, fn_storyBarInk, fn_storyEdges, fn_storyLaneLabels,
} from './jsc_run_story.jsx';
import { ClssRunCollab } from './jsc_run_collab.jsx';
import '../../../css/planning/jsc_run_story.css';

const C_ROW_H = 30;         // nav lane height (badge+name line + role line)
const C_SUBROW_H = 14;      // sensor lane height
const C_LABEL_W = 140;      // name/role column
const C_AXIS_H = 18;        // tick strip height
const C_DEFAULT_SPAN_MS = 10 * 60 * 1000;
const C_MIN_SPAN_MS = 10 * 1000;
const C_FLASH_MS = 1400;    // lane flash after a story-beat click

/* the two drag splitters — the timeline | diagram width share and the
 * rows-area height above the story — dragged like planning.js' map
 * split, remembered per browser (same localStorage pattern). */
const C_COLLAB_PCT_KEY = 'de.runTimeline.collabPercent';
const C_COLLAB_MIN_PCT = 20;
const C_COLLAB_MAX_PCT = 65;
const C_COLLAB_DEF_PCT = 45;
const C_VIEW_H_KEY = 'de.runTimeline.viewHeight';
const C_VIEW_H_MIN = 160;
const C_VIEW_H_MAX = 900;
const C_VIEW_H_DEF = 420;

function fn_readNum(p_key, p_def, p_min, p_max) {
    try {
        const v = parseFloat(window.localStorage.getItem(p_key));
        if (Number.isFinite(v)) return Math.min(p_max, Math.max(p_min, v));
    } catch (e) { /* storage unavailable — the split simply isn't kept */ }
    return p_def;
}

function fn_writeNum(p_key, p_v) {
    try {
        window.localStorage.setItem(p_key, String(p_v));
    } catch (e) { /* storage unavailable — the split simply isn't kept */ }
}

let C_svgSeq = 0;           // unique svg marker ids per instance

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** fleet ms "now"; the rx clock stands in while tq 0 (flagged in UI). */
function fn_now() {
    const c_fleet = js_fleetClock.fn_nowFleet();
    return {
        t_ms: (c_fleet.tq >= 1) ? c_fleet.ms : Date.now(),
        tq: c_fleet.tq,
    };
}

const MARK_STYLE = {
    event:    { fill: '#4dabf7', r: 3 },
    fault:    { fill: '#ff5252', r: 4 },
    approval: { fill: '#ffa94d', r: 4 },
    sep:      { fill: '#ff1744', r: 4 },
    step:     { fill: '#868e96', r: 2.5 },
    state:    { fill: '#adb5bd', r: 3 },
    pause:    { fill: '#8a6dbb', r: 3 },
    sensor:   { fill: '#63e6be', r: 2.5 },
    gate:     { fill: '#f0ad4e', r: 3 },
    mission:  { fill: '#74c0fc', r: 3 },
};

export class ClssRunTimeline extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_view: null,   // {t0, t1} | null (null = follow-now; in
                            // replay null = the whole run extent)
            m_hover: null,  // {x, y, party, t_ms}
            m_scroll: 0,
            m_update: 0,    // the journal cache's re-render token
            m_flash: null,  // {party, n} — the lane a story beat flashed
            m_diagram: false, // CS-05: the collaboration diagram panel
            m_labels: true, // story beats written on the lanes' bars
            m_collabW: fn_readNum(C_COLLAB_PCT_KEY, C_COLLAB_DEF_PCT,
                C_COLLAB_MIN_PCT, C_COLLAB_MAX_PCT),  // diagram width %
            m_viewH: fn_readNum(C_VIEW_H_KEY, C_VIEW_H_DEF,
                C_VIEW_H_MIN, C_VIEW_H_MAX),          // rows-area px
        };
        this.m_flag_mounted = false;
        this.m_unsubJournal = null;
        this.m_drag = null;                     // {x0, t0, t1}
        this.m_areaRef = React.createRef();
        this.m_splitRef = React.createRef();    // the timeline|diagram row
        this.m_cardRef = React.createRef();     // the timeline card (height ref)
        this.m_cardH = null;                    // measured card height px
        this.m_flashTimer = null;
        this.m_rowIndex = new Map();            // party_id -> {y, h}
        this.m_svgId = `run-tl-edge-${++C_svgSeq}`;
        this.m_opg = null;                      // {op, graph} — memoized
        this.m_g = null;                        // {key, builder, sig, full}
        this.m_plan = null;                     // {op, hash, m} — CS-05 memo
        this.m_join = null;                     // {g, plan, join} — CS-05 memo
        this.fn_update = this.fn_update.bind(this);
        this.fn_onWheel = this.fn_onWheel.bind(this);
        this.fn_exportSvg = this.fn_exportSvg.bind(this);
        this.fn_exportMmd = this.fn_exportMmd.bind(this);
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // the same subscription the useRunJournal hook wrapped — a
        // timeline hover re-renders as the paged 1088 download lands
        this.m_unsubJournal = js_runJournal.fn_subscribe(this.fn_update);
        // non-passive wheel listener: React's delegated onWheel cannot
        // preventDefault, and zoom needs it (only on a track — wheel
        // anywhere else on the area scrolls the page normally)
        this.m_areaRef.current?.addEventListener('wheel', this.fn_onWheel,
            { passive: false });
        this.fn_syncCardH();
    }

    componentDidUpdate() {
        this.fn_syncCardH();
    }

    /** the diagram pane is capped at the timeline card's height so the
     *  card — not the taller svg — owns the border the h-splitter
     *  drags; the pane scrolls internally when it overflows. */
    fn_syncCardH() {
        const h = this.m_cardRef.current?.offsetHeight;
        if (typeof h === 'number' && h !== this.m_cardH) {
            this.m_cardH = h;
            this.setState({});
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        this.m_areaRef.current?.removeEventListener('wheel', this.fn_onWheel);
        if (this.m_unsubJournal !== null) {
            this.m_unsubJournal();
            this.m_unsubJournal = null;
        }
        if (this.m_flashTimer !== null) {
            clearTimeout(this.m_flashTimer);
            this.m_flashTimer = null;
        }
    }

    fn_update() {
        if (this.m_flag_mounted !== true) return;
        this.setState((s) => ({ m_update: s.m_update + 1 }));
    }

    fn_journal() {
        return this.props.p_journal ?? js_runJournal;
    }

    /* ----------------------- TASK-SG-07 run graph ------------------- */

    /** the loaded op's static graph (candidates for grey beats); null
     *  when no op is loaded — the builder works without it. */
    fn_opGraphRef() {
        const st = js_opStore.fn_getSnapshot();
        const c_op = (st !== null && st !== undefined) ? st.op : null;
        if (this.m_opg === null || this.m_opg.op !== c_op) {
            let c_graph = null;
            if (c_op !== null) {
                // MP-0437/D10 — the graph's op_hash is the run identity
                try { c_graph = fn_opGraph(c_op, undefined, { inputs: st.deploy?.inputs }); }
                catch { c_graph = null; }
            }
            this.m_opg = { op: c_op, graph: c_graph };
        }
        return this.m_opg.graph;
    }

    /**
     * CS-05 — the run's plan: {graph, collab, pred} when the workspace
     * op's hash matches the run's operation_hash (the same guard
     * js_replayCollect.fn_opGraphFor uses), else null — the diagram
     * then falls back to the observed-only view. The wire's ms.oh is
     * the 16-char hex prefix of the op hash, so the compare is on the
     * 'sha256:'-stripped hex with prefix semantics; a replay journal's
     * full hash still matches exactly.
     */
    fn_runPlan(p_run) {
        const c_op = js_opStore.fn_getSnapshot()?.op ?? null;
        const c_hash = (p_run !== null && p_run !== undefined &&
            typeof p_run.operation_hash === 'string')
            ? p_run.operation_hash : '';
        if (this.m_plan !== null && this.m_plan.op === c_op &&
            this.m_plan.hash === c_hash) {
            return this.m_plan.m;
        }
        let c_m = null;
        const c_want = c_hash.startsWith('sha256:') ? c_hash.slice(7) : c_hash;
        if (c_op !== null && c_want !== '') {
            try {
                // MP-0437/D10 — the run identity decides the match
                const c_inputs = js_opStore.fn_getSnapshot().deploy?.inputs;
                const c_have = fn_runOpHash(c_op, c_inputs).slice('sha256:'.length);
                if (c_have === c_want ||
                    (c_want.length >= 16 && c_have.startsWith(c_want))) {
                    const c_graph = fn_opGraph(c_op, undefined, { inputs: c_inputs });
                    c_m = {
                        graph: c_graph,
                        collab: fn_collabGraph(c_graph),
                        pred: fn_predictTimeline(c_op, undefined, c_graph),
                    };
                }
            } catch (e) { c_m = null; }
        }
        this.m_plan = { op: c_op, hash: c_hash, m: c_m };
        return c_m;
    }

    /**
     * CS-05 — the diagram's view model: fn_collabTimes over the FULL
     * run graph (the cursor slice is the diagram's own job) when a
     * plan exists, fn_collabFromRun's observed-only view otherwise.
     * Memoized on the graph reference so the 200 ms flush doesn't
     * re-join an unchanged story.
     */
    fn_collabJoin(p_run, p_full) {
        const c_plan = this.fn_runPlan(p_run);
        if (this.m_join !== null && this.m_join.g === p_full &&
            this.m_join.plan === c_plan) {
            return this.m_join.join;
        }
        const c_join = (c_plan !== null)
            ? { plan: true, graph: c_plan.collab,
                pred: c_plan.pred,
                ...fn_collabTimes(c_plan.collab, p_full) }
            : { plan: false, ...fn_collabFromRun(p_full) };
        this.m_join = { g: p_full, plan: c_plan, join: c_join };
        return c_join;
    }

    /**
     * The RunGraph over the shown run: an append-only
     * CRunGraphBuilder fed incrementally — fn_noteRun for the live
     * RunState (and for the replay projection when no model rides the
     * p_model prop), fn_noteModel once when a ReplayModel is passed.
     * Returns {full, view} — 'full' feeds the story beats, 'view' the
     * arrows (the t <= cursor slice in replay mode).
     */
    fn_runGraphView(p_run, p_now_ms) {
        if (p_run === null) return null;
        const c_op = this.fn_opGraphRef();
        const c_model = this.props.p_model ?? null;
        // SG-11 — a stored de_rungraph snapshot beats the rebuild, but
        // only the 'merged' variant (journal fidelity): the 'live' row
        // carries only what the 1087/1090 feed saw — sensor-lane causes
        // and trigger binds it never had — while fn_noteModel below
        // rebuilds them from the journals in hand
        if (c_model !== null) {
            const c_snap = js_replayCollect.fn_runGraphRow(p_run.run_id,
                'merged');
            if (c_snap !== null) {
                const c_full = c_snap.graph;
                return (this.fn_replay() === true)
                    ? { full: c_full, view: fn_runGraphAt(c_full, p_now_ms) }
                    : { full: c_full, view: c_full };
            }
        }
        const c_g = this.m_g;
        if (c_g === null || c_g.key.run !== p_run.run_id ||
            c_g.key.model !== c_model || c_g.key.op !== c_op) {
            this.m_g = {
                key: { run: p_run.run_id, model: c_model, op: c_op },
                builder: new CRunGraphBuilder(c_op),
                sig: '', full: null,
            };
        }
        const g = this.m_g;
        let c_sig;
        if (c_model !== null) {
            g.builder.fn_noteModel(c_model);
            c_sig = 'model';
        } else {
            g.builder.fn_noteRun(p_run);
            let c_hist = 0;
            for (const u of p_run.units.values()) c_hist += u.history.length;
            // the builder's mutation count catches changes that leave
            // history/events untouched — a deferred sv.seen sighting
            // finally binding its envelope (a passive receiver's
            // 'received' delivery) mutates the graph without a new
            // input row, so the counts alone would keep a stale graph
            c_sig = `${c_hist}:${p_run.events.length}:${g.builder.fn_ver()}`;
        }
        if (g.full === null || g.sig !== c_sig) {
            g.full = g.builder.fn_graph();
            g.sig = c_sig;
        }
        if (this.fn_replay() === true) {
            return { full: g.full, view: fn_runGraphAt(g.full, p_now_ms) };
        }
        return { full: g.full, view: g.full };
    }

    /** a story-beat click: flash the unit's lane and bring it onscreen. */
    fn_flashUnit(p_party) {
        const c_it = this.m_rowIndex.get(p_party);
        const c_area = this.m_areaRef.current;
        if (c_it !== undefined && c_area !== null && c_area !== undefined) {
            if (c_it.y < c_area.scrollTop ||
                c_it.y + c_it.h > c_area.scrollTop + c_area.clientHeight) {
                c_area.scrollTop = Math.max(0, c_it.y - 40);
            }
        }
        const c_prev = this.state.m_flash;
        this.setState({
            m_flash: { party: p_party, n: (c_prev?.n ?? 0) + 1 },
        });
        if (this.m_flashTimer !== null) clearTimeout(this.m_flashTimer);
        this.m_flashTimer = setTimeout(() => {
            this.m_flashTimer = null;
            if (this.m_flag_mounted === true) this.setState({ m_flash: null });
        }, C_FLASH_MS);
    }

    /* ----------------------------- export ---------------------------- */

    /** the shown window's rows + export-space geometry shared by both
     *  exporters (svg = what you see, mermaid = the same bars/marks). */
    fn_exportModel() {
        const c_run = this.props.p_run;
        if (c_run === null) return null;
        const c_now = this.fn_now();
        const c_extent = this.fn_extent(c_run);
        const c_t1 = this.fn_t1(c_extent, c_now);
        const c_t0 = this.fn_t0(c_extent, c_now);
        const c_span = Math.max(C_MIN_SPAN_MS, c_t1 - c_t0);
        const c_rows = fn_timelineRows(c_run, c_now.t_ms, c_t0, c_t1, c_now.t_ms);
        const W = 1200;
        const xf = (t) => TL_LABEL_W + ((t - c_t0) / c_span) * (W - TL_LABEL_W);
        /* lane mid-y in export space: axis strip + cumulative row pitch */
        const laneY = new Map();
        let y = TL_EXP_AXIS_H;
        for (const r of c_rows) {
            laneY.set(r.party_id, y + Math.round(TL_EXP_ROW_H / 2));
            y += fn_tlRowH(r);
        }
        const c_rg = this.fn_runGraphView(c_run, c_now.t_ms);
        let edges = null;
        let labels = null;
        if (c_rg !== null) {
            edges = fn_storyEdges(c_rg.view, laneY, xf, c_t0, c_t1)
                .map((a) => (a.kind === 'marker')
                    ? { kind: 'marker', x1: a.x, y1: a.y, title: a.title }
                    : a);
            if (this.state.m_labels === true) {
                /* the same beat-clipping the render path applies */
                labels = new Map();
                for (const l of fn_storyLaneLabels(c_rg.view, xf, c_t0, c_t1)) {
                    let a = labels.get(l.unit);
                    if (a === undefined) { a = []; labels.set(l.unit, a); }
                    a.push({ x0: l.x0, x1: l.x1, text: l.text, grey: l.grey, title: l.title });
                }
                for (const a of labels.values()) {
                    for (let i = 0; i + 1 < a.length; ++i) {
                        a[i].x1 = Math.min(a[i].x1, a[i + 1].x0 - 2);
                    }
                }
                for (const [u, a] of labels) {
                    labels.set(u, a.filter((l) => l.x1 - l.x0 >= 30));
                }
            }
        }
        return { run: c_run, rows: c_rows, t0: c_t0, t1: c_t1,
            t_end: c_now.t_ms, axis_t0: c_extent?.t0,
            edges: edges ?? undefined, labels: labels ?? undefined };
    }

    /** standalone light-theme .svg of the shown window. */
    fn_exportSvg() {
        const m = this.fn_exportModel();
        if (m === null) return;
        const svg = fn_runTimelineSvg(m.rows, {
            t0: m.t0, t1: m.t1, t_end: m.t_end, axis_t0: m.axis_t0,
            width: 1200, title: `run ${m.run.run_id.slice(0, 8)}`,
            labels: m.labels, edges: m.edges,
        });
        js_helpers.fn_saveAs(
            `<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`,
            `run-${m.run.run_id.slice(0, 8)}-timeline.svg`,
            'image/svg+xml;charset=utf-8');
    }

    /** Mermaid 'gantt' source of the same rows. */
    fn_exportMmd() {
        const m = this.fn_exportModel();
        if (m === null) return;
        const mmd = fn_runTimelineMermaid(m.rows, {
            t_end: m.t_end, title: `run ${m.run.run_id.slice(0, 8)}`,
        });
        js_helpers.fn_saveAs(mmd,
            `run-${m.run.run_id.slice(0, 8)}-timeline.mmd`,
            'text/plain;charset=utf-8');
    }

    /* ------------------------- window controls ----------------------- */

    fn_zoom(p_factor, p_atFrac) {
        const c_t0 = this.fn_t0();
        const c_span = this.fn_span();
        const c_at = c_t0 + (p_atFrac ?? 0.5) * c_span;
        const c_n0 = c_at - (c_at - c_t0) * p_factor;
        const c_n1 = c_at + (c_t0 + c_span - c_at) * p_factor;
        this.setState({ m_view: { t0: c_n0, t1: Math.max(c_n1, c_n0 + C_MIN_SPAN_MS) } });
    }

    fn_pan(p_frac) {
        const c_t0 = this.fn_t0();
        const c_span = this.fn_span();
        const d = c_span * p_frac;
        this.setState({ m_view: { t0: c_t0 + d, t1: c_t0 + c_span + d } });
    }

    fn_follow() { this.setState({ m_view: null }); }

    fn_unfollow() {
        const c_now = this.fn_now();
        this.setState({
            m_view: { t0: c_now.t_ms - C_DEFAULT_SPAN_MS, t1: c_now.t_ms },
        });
    }

    fn_onWheel(e) {
        if (this.props.p_run === null) return;
        if (e.target.closest === null || e.target.closest === undefined ||
            e.target.closest('[data-role="run-tl-row"]') === null) return;
        e.preventDefault();
        const c_rect = e.currentTarget.getBoundingClientRect();
        const c_frac = Math.min(1, Math.max(0, (e.clientX - c_rect.left - C_LABEL_W) /
            Math.max(1, c_rect.width - C_LABEL_W)));
        this.fn_zoom(e.deltaY > 0 ? 1.25 : 0.8, c_frac);
    }

    /** double-click on a lane: zoom in one step (like '+') around the
     *  clicked time. Clicks on the name column are not lane clicks. */
    fn_onDblClick(e) {
        if (this.props.p_run === null) return;
        if (e.target.closest && e.target.closest('button')) return;
        const c_rect = e.currentTarget.getBoundingClientRect();
        const c_frac = (e.clientX - c_rect.left - C_LABEL_W) /
            Math.max(1, c_rect.width - C_LABEL_W);
        if (c_frac < 0 || c_frac > 1) return;
        this.fn_zoom(0.66, c_frac);
    }

    /* ------------------------- pane splitters ------------------------ */

    /** timeline | diagram — the diagram takes from the pointer to the
     *  split row's right edge, clamped; persisted on release. */
    fn_onVSplitDown(e) {
        e.preventDefault();
        const c_split = this.m_splitRef.current;
        if (c_split === null || c_split === undefined) return;
        const c_rect = c_split.getBoundingClientRect();
        if (!(c_rect.width > 0)) return;
        const fn_move = (ev) => {
            const v = ((c_rect.right - ev.clientX) / c_rect.width) * 100;
            this.setState({
                m_collabW: Math.min(C_COLLAB_MAX_PCT,
                    Math.max(C_COLLAB_MIN_PCT, v)),
            });
        };
        const fn_up = () => {
            window.removeEventListener('pointermove', fn_move);
            fn_writeNum(C_COLLAB_PCT_KEY, this.state.m_collabW);
        };
        window.addEventListener('pointermove', fn_move);
        window.addEventListener('pointerup', fn_up, { once: true });
    }

    /** timeline+diagram | story — drags the rows-area height. */
    fn_onHSplitDown(e) {
        e.preventDefault();
        const c_y0 = e.clientY;
        const c_h0 = this.state.m_viewH;
        const fn_move = (ev) => {
            this.setState({
                m_viewH: Math.min(C_VIEW_H_MAX,
                    Math.max(C_VIEW_H_MIN, c_h0 + (ev.clientY - c_y0))),
            });
        };
        const fn_up = () => {
            window.removeEventListener('pointermove', fn_move);
            fn_writeNum(C_VIEW_H_KEY, this.state.m_viewH);
        };
        window.addEventListener('pointermove', fn_move);
        window.addEventListener('pointerup', fn_up, { once: true });
    }

    fn_onDragStart(e) {
        if (e.target.closest && e.target.closest('button')) return;
        const c_t0 = this.fn_t0();
        this.m_drag = { x0: e.clientX, t0: c_t0, t1: c_t0 + this.fn_span() };
    }

    fn_onDragMove(e) {
        const d = this.m_drag;
        if (d === null) return;
        const c_w = Math.max(1, (this.m_areaRef.current?.clientWidth ?? 800) - C_LABEL_W);
        const c_dt = -(e.clientX - d.x0) / c_w * (d.t1 - d.t0);
        this.setState({ m_view: { t0: d.t0 + c_dt, t1: d.t1 + c_dt } });
    }

    fn_onDragEnd(e) {
        const d = this.m_drag;
        this.m_drag = null;
        // a sub-pixel drag on a replay timeline is a click-to-seek
        const c_onSeek = this.props.p_onSeek;
        if (d !== null && e !== null && e !== undefined &&
            typeof c_onSeek === 'function' &&
            Math.abs(e.clientX - d.x0) < 4) {
            const c_rect = this.m_areaRef.current?.getBoundingClientRect();
            if (c_rect === null || c_rect === undefined) return;
            const c_frac = (e.clientX - c_rect.left - C_LABEL_W) /
                Math.max(1, c_rect.width - C_LABEL_W);
            if (c_frac >= 0 && c_frac <= 1) {
                c_onSeek(d.t0 + c_frac * (d.t1 - d.t0));
            }
        }
    }

    /* ---------------------------- hover ------------------------------ */

    fn_onHover(e, p_row) {
        const c_run = this.props.p_run;
        const c_rect = this.m_areaRef.current?.getBoundingClientRect();
        if (c_rect === null || c_rect === undefined) return;
        const c_frac = (e.clientX - c_rect.left - C_LABEL_W) /
            Math.max(1, c_rect.width - C_LABEL_W);
        if (c_frac < 0 || c_frac > 1) {
            this.setState({ m_hover: null });
            return;
        }
        const c_t = this.fn_t0() + c_frac * this.fn_span();
        this.fn_journal().fn_request(p_row.party_id, c_run.run_id);
        this.setState({
            m_hover: { x: e.clientX - c_rect.left, y: e.clientY - c_rect.top,
                       party: p_row.party_id, t_ms: c_t },
        });
    }

    /* ------------------------- derived view -------------------------- */

    /** TASK-P6-08 replay mode: p_now is the replay cursor. */
    fn_replay() {
        return (typeof this.props.p_now === 'number');
    }

    fn_now() {
        if (this.fn_replay() === true) return { t_ms: this.props.p_now, tq: 1 };
        return fn_now();
    }

    fn_extent(c_run) {
        return (c_run !== null) ? fn_timelineExtent(c_run) : null;
    }

    fn_t1(c_extent, c_now) {
        if (this.state.m_view !== null) return this.state.m_view.t1;
        const now = c_now ?? this.fn_now();
        const extent = c_extent ?? this.fn_extent(this.props.p_run);
        return this.fn_replay() ? (extent?.t1 ?? now.t_ms) : now.t_ms;
    }

    fn_t0(c_extent, c_now) {
        if (this.state.m_view !== null) return this.state.m_view.t0;
        const now = c_now ?? this.fn_now();
        const extent = c_extent ?? this.fn_extent(this.props.p_run);
        const c_t1 = this.fn_t1(extent, now);
        if (this.fn_replay() === true) {
            return Math.min((extent !== null) ? extent.t0 : c_t1 - C_DEFAULT_SPAN_MS,
                            c_t1 - C_MIN_SPAN_MS);
        }
        return Math.max(0, ((extent !== null)
            ? Math.min(extent.t0, now.t_ms - C_DEFAULT_SPAN_MS)
            : now.t_ms - C_DEFAULT_SPAN_MS));
    }

    fn_span() {
        const c_now = this.fn_now();
        const c_extent = this.fn_extent(this.props.p_run);
        return Math.max(C_MIN_SPAN_MS,
            this.fn_t1(c_extent, c_now) - this.fn_t0(c_extent, c_now));
    }

    /* --------------------------- render ------------------------------ */

    render() {
        const c_run = this.props.p_run;
        const c_replay = this.fn_replay();
        const c_now = this.fn_now();
        const c_journal = this.fn_journal();
        const c_extent = this.fn_extent(c_run);
        const c_t1 = this.fn_t1(c_extent, c_now);
        const c_t0 = this.fn_t0(c_extent, c_now);
        const c_span = Math.max(C_MIN_SPAN_MS, c_t1 - c_t0);
        const c_following = this.state.m_view === null && c_replay !== true;
        const { m_hover, m_scroll, m_flash } = this.state;

        const c_rows = (c_run !== null)
            ? fn_timelineRows(c_run, c_now.t_ms, c_t0, c_t0 + c_span, c_now.t_ms)
            : [];

        // virtualised rows: only the rows inside the scroll viewport render
        const c_rowH = (r) => C_ROW_H + (r.sensor_bars.length > 0 ? C_SUBROW_H : 0) + 4;
        const c_items = [];
        let c_height = 0;
        for (const r of c_rows) {
            const h = c_rowH(r);
            c_items.push({ row: r, y: c_height, h });
            c_height += h;
        }
        const c_viewH = this.state.m_viewH;
        const c_visible = c_items.filter(
            (it) => it.y + it.h >= m_scroll && it.y <= m_scroll + c_viewH);

        const c_areaW = this.m_areaRef.current?.clientWidth ?? 800;

        // TASK-SG-07: the run graph — the story beats sit under the
        // timeline; 'fired' edges draw as arrows between the lanes,
        // 'switch' edges as lane markers (fn_storyEdges' geometry)
        const c_rg = this.fn_runGraphView(c_run, c_now.t_ms);
        const c_laneY = new Map();
        const c_rowIndex = new Map();
        for (const it of c_items) {
            c_laneY.set(it.row.party_id, it.y + Math.round(C_ROW_H / 2));
            c_rowIndex.set(it.row.party_id, { y: it.y, h: it.h });
        }
        this.m_rowIndex = c_rowIndex;
        const c_xf = (t) => C_LABEL_W + ((t - c_t0) / c_span) *
            Math.max(1, c_areaW - C_LABEL_W);
        const c_edges = (c_rg !== null)
            ? fn_storyEdges(c_rg.view, c_laneY, c_xf, c_t0, c_t0 + c_span)
            : [];
        // a response link starts on the receiver's own dot: the first
        // lane mark between its latch and its reaction (the event-in /
        // approval dot), else the latch instant
        for (const a of c_edges) {
            if (a.kind !== 'response') continue;
            const c_row = c_rows.find((r) => r.party_id === a.dst);
            const c_m = (c_row?.marks ?? [])
                .filter((m) => m.t >= a.t_rx && m.t <= a.t_act)
                .sort((p, q) => p.t - q.t)[0];
            if (c_m !== undefined) a.x1 = c_xf(c_m.t);
        }

        // the beats written on the lanes — each label clipped to the
        // next one's start on the same lane so texts never overlap
        const c_laneLabels = new Map();
        if (c_rg !== null && this.state.m_labels === true) {
            for (const l of fn_storyLaneLabels(
                c_rg.view, c_xf, c_t0, c_t0 + c_span)) {
                let a = c_laneLabels.get(l.unit);
                if (a === undefined) { a = []; c_laneLabels.set(l.unit, a); }
                a.push(l);
            }
            for (const a of c_laneLabels.values()) {
                for (let i = 0; i + 1 < a.length; ++i) {
                    a[i].x1 = Math.min(a[i].x1, a[i + 1].x0 - 2);
                }
            }
            for (const [u, a] of c_laneLabels) {
                c_laneLabels.set(u, a.filter((l) => l.x1 - l.x0 >= 30));
            }
        }

        /* TASK-CS-05: the collaboration diagram beside the timeline —
         * joined on the FULL graph; the diagram hides t > cursor itself.
         * Live cursor follows now (a paused/frozen window holds at its
         * right edge); replay rides the replay cursor. */
        let c_join = null;
        let c_deltas = null;
        let c_planT0 = null;
        if (this.state.m_diagram === true && c_rg !== null &&
            c_rg.full !== null) {
            c_join = this.fn_collabJoin(c_run, c_rg.full);
            c_planT0 = (c_run !== null)
                ? fn_runBanner(c_run, c_now.t_ms).first_fleet_ms : null;
            if (c_join.plan === true && c_now.tq >= 1 &&
                c_planT0 !== null) {
                const c_d = fn_collabDeltas(c_join.times,
                    fn_planTimes(c_join.graph, c_join.pred), c_planT0);
                c_deltas = new Map();
                for (const [id, d] of Object.entries(c_d)) {
                    if (typeof d === 'number') c_deltas.set(id, d);
                }
            }
            c_join = { ...c_join, deltas: c_deltas, t0_ms: c_planT0 };
        }
        const c_dcursor = (c_replay === true)
            ? c_now.t_ms
            : (this.state.m_view !== null ? this.state.m_view.t1 : c_now.t_ms);
        const c_collabOn = this.state.m_diagram === true && c_join !== null;

        const c_ticks = [];
        const n = 6;
        for (let i = 0; i <= n; ++i) {
            c_ticks.push({ t: c_t0 + (c_span * i) / n, frac: i / n });
        }

        const c_hoverLines = (m_hover !== null && c_run !== null)
            ? c_journal.fn_near(m_hover.party, c_run.run_id, m_hover.t_ms, 8)
            : null;
        const c_hoverState = (m_hover !== null && c_run !== null)
            ? c_journal.fn_state(m_hover.party, c_run.run_id) : 'idle';

        return (
            <React.Fragment>
            {/* CS-05: side-by-side on wide screens, stacked on narrow —
                the vertical splitter shares the row's width, the flex
                grow ratio doubles as the wrap/full-width fallback */}
            <div className="d-flex flex-wrap gap-1" data-role="run-tl-split"
                ref={this.m_splitRef}>
            <div className="border rounded mb-2" data-role="run-timeline"
                data-journal-v={js_runJournal.fn_getSnapshot().v}
                ref={this.m_cardRef}
                style={{ position: 'relative',
                    flex: c_collabOn === true
                        ? `${100 - this.state.m_collabW} 1 0`
                        : '1 1 560px',
                    minWidth: 'min(420px, 100%)' }}>
                {/* controls */}
                <div className="d-flex align-items-center gap-1 p-1 border-bottom"
                    data-role="run-timeline-bar" role="toolbar"
                    aria-label={fn_T('runTimelineAria', 'run timeline controls')}>
                    <span className="text-muted me-1">{fn_T('runTimeline', 'Timeline')}</span>
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="run-zoom-out" aria-label={fn_T('runZoomOut', 'zoom out')}
                        title={fn_T('runZoomOut', 'zoom out')}
                        onClick={() => this.fn_zoom(1.5)}>−</button>
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="run-zoom-in" aria-label={fn_T('runZoomIn', 'zoom in')}
                        title={fn_T('runZoomIn', 'zoom in')}
                        onClick={() => this.fn_zoom(0.66)}>+</button>
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="run-pan-left" aria-label={fn_T('runPanLeft', 'pan left')}
                        title={fn_T('runPanLeft', 'pan left')}
                        onClick={() => this.fn_pan(-0.25)}>◀</button>
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="run-pan-right" aria-label={fn_T('runPanRight', 'pan right')}
                        title={fn_T('runPanRight', 'pan right')}
                        onClick={() => this.fn_pan(0.25)}>▶</button>
                    {c_replay !== true && (
                        <button type="button"
                            className={'btn btn-sm py-0 ' + (c_following ? 'btn-info' : 'btn-outline-info')}
                            data-role="run-follow" aria-pressed={c_following}
                            title={fn_T('runFollowTip', 'keep the window pinned to now')}
                            onClick={c_following ? () => this.fn_unfollow() : () => this.fn_follow()}>
                            {fn_T('runFollow', 'follow now')}
                        </button>)}
                    <button type="button"
                        className={'btn btn-sm py-0 ' + (this.state.m_diagram === true
                            ? 'btn-info' : 'btn-outline-secondary')}
                        data-role="run-tl-diagram"
                        aria-pressed={this.state.m_diagram === true}
                        title={fn_T('runDiagramTip',
                            'collaboration diagram beside the timeline')}
                        onClick={() => this.setState((s) => ({ m_diagram: !s.m_diagram }))}>
                        {fn_T('runDiagram', 'Diagram')}
                    </button>
                    <button type="button"
                        className={'btn btn-sm py-0 ' + (this.state.m_labels === true
                            ? 'btn-info' : 'btn-outline-secondary')}
                        data-role="run-tl-labels"
                        aria-pressed={this.state.m_labels === true}
                        title={fn_T('runTlLabelsTip',
                            'story beats written on the lanes')}
                        onClick={() => this.setState((s) => ({ m_labels: !s.m_labels }))}>
                        {fn_T('runTlLabels', 'labels')}
                    </button>
                    {c_now.tq === 0 &&
                        <span className="badge bg-secondary" data-role="run-tl-tq0"
                            title={fn_T('runTq0', 'no fleet clock — relative time shown')}>
                            {fn_T('runLocalClock', 'local clock')}</span>}
                </div>
                {/* export the shown window — the same dark-glass chip
                    the collab diagram floats on its canvas
                    (.cb-export), anchored to the card's top-right */}
                <div className="cb-export" data-role="run-tl-export">
                    <button type="button"
                        data-role="run-tl-exp-svg"
                        title={fn_T('runTlExpSvg', 'download the timeline as .svg')}
                        onClick={this.fn_exportSvg}>svg</button>
                    <button type="button"
                        data-role="run-tl-exp-mmd"
                        title={fn_T('runTlExpMmd', 'download a Mermaid gantt (.mmd)')}
                        onClick={this.fn_exportMmd}>mmd</button>
                </div>

                {/* scrollable rows area */}
                <div ref={this.m_areaRef} data-role="run-timeline-area"
                    // overflowY:'auto' alone computes overflow-x to
                    // auto too — a bar/mark/gridline 1px past the right
                    // edge then pops a horizontal scrollbar track that
                    // reads as a stray line; x overflow must clip
                    style={{ height: c_viewH + C_AXIS_H, overflowY: 'auto',
                        overflowX: 'hidden', position: 'relative' }}
                    onScroll={(e) => this.setState({ m_scroll: e.currentTarget.scrollTop })}
                    onDoubleClick={(e) => this.fn_onDblClick(e)}
                    onMouseDown={(e) => this.fn_onDragStart(e)}
                    onMouseMove={(e) => this.fn_onDragMove(e)}
                    onMouseUp={(e) => this.fn_onDragEnd(e)}
                    onMouseLeave={() => { this.fn_onDragEnd(); this.setState({ m_hover: null }); }}>
                    {/* axis strip */}
                    <div style={{
                        position: 'sticky', top: 0, height: C_AXIS_H, zIndex: 2,
                        background: 'var(--bs-body-bg)', borderBottom: '1px solid var(--bs-border-color)',
                    }} data-role="run-timeline-axis">
                        {c_ticks.map((tick) => (
                            <span key={tick.t}
                                className="text-muted" style={{
                                    position: 'absolute', fontSize: '10px',
                                    left: C_LABEL_W + tick.frac * (c_areaW - C_LABEL_W) - 14,
                                }}>
                                {fn_runElapsedText(tick.t - (c_extent?.t0 ?? tick.t))}
                            </span>))}
                    </div>
                    <div style={{ height: c_height, position: 'relative' }}>
                        {/* faint dotted gridlines at each tick — the
                            Chrome-style time slices under the lanes */}
                        {c_ticks.map((tick) => (
                            <div key={'g' + tick.t} aria-hidden="true"
                                data-role="run-tl-grid"
                                style={{
                                    position: 'absolute', top: 0, bottom: 0,
                                    left: C_LABEL_W + tick.frac * (c_areaW - C_LABEL_W),
                                    borderLeft: '1px dotted rgba(255,255,255,.16)',
                                    pointerEvents: 'none',
                                }} />))}
                        {c_visible.map((it) => (
                            <ClssRunTimelineRow
                                key={it.row.party_id +
                                    ((m_flash !== null && m_flash.party === it.row.party_id)
                                        ? `/f${m_flash.n}` : '')}
                                p_it={it} p_run={c_run}
                                p_t0={c_t0} p_span={c_span}
                                p_areaW={c_areaW}
                                p_onHover={(e, r) => this.fn_onHover(e, r)}
                                p_journal={c_journal}
                                p_now={c_now.t_ms}
                                p_story={c_laneLabels.get(it.row.party_id)}
                                p_onSeek={this.props.p_onSeek}
                                p_onFlashUnit={(p) => this.fn_flashUnit(p)}
                                p_flash={m_flash !== null &&
                                    m_flash.party === it.row.party_id} />))}
                        {/* SG-07: causal edges between the lanes */}
                        {c_edges.length > 0 && (
                            <svg data-role="run-tl-edges"
                                width={c_areaW} height={c_height}
                                style={{
                                    position: 'absolute', left: 0, top: 0,
                                    zIndex: 1, pointerEvents: 'none',
                                    // same clip as the lanes — no edge
                                    // strokes under the name column
                                    clipPath: `inset(0 0 0 ${C_LABEL_W}px)`,
                                }}>
                                <defs>
                                    <marker id={`${this.m_svgId}-h`}
                                        markerWidth="7" markerHeight="7"
                                        refX="6" refY="3.5" orient="auto">
                                        <path d="M0,0 L7,3.5 L0,7 z" fill="#ffd43b" />
                                    </marker>
                                    <marker id={`${this.m_svgId}-hg`}
                                        markerWidth="7" markerHeight="7"
                                        refX="6" refY="3.5" orient="auto">
                                        <path d="M0,0 L7,3.5 L0,7 z" fill="#adb5bd" />
                                    </marker>
                                </defs>
                                {c_edges.map((a, i) => (a.kind === 'marker') ? (
                                    <path key={i} data-role="run-tl-edge-switch"
                                        d={`M${a.x - 4},${a.y} L${a.x},${a.y - 4} ` +
                                            `L${a.x + 4},${a.y} L${a.x},${a.y + 4} z`}
                                        fill="#f783ac" stroke="rgba(0,0,0,.4)"
                                        strokeWidth="0.5">
                                        <title>{a.title}</title>
                                    </path>
                                ) : (a.kind === 'response') ? (
                                    /* receiver dot -> sender lane: thin
                                     * dotted, closed by a horizontal T */
                                    <g key={i} data-role="run-tl-edge"
                                        data-kind="response">
                                        <line x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2}
                                            stroke="#40c057" strokeWidth="1.2"
                                            strokeDasharray="2 3"
                                            strokeLinecap="round" />
                                        <line x1={a.x2 - 6} y1={a.y2} x2={a.x2 + 6} y2={a.y2}
                                            stroke="#40c057" strokeWidth="1.6" />
                                        <title>{a.title}</title>
                                    </g>
                                ) : (
                                    <line key={i} data-role="run-tl-edge"
                                        data-kind={a.kind}
                                        x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2}
                                        stroke={a.grey === true ? '#adb5bd'
                                            : '#ffd43b'}
                                        strokeWidth="1.4" opacity="0.9"
                                        strokeDasharray={a.dashed === true ? '5 3' : undefined}
                                        markerEnd={a.grey === true
                                            ? `url(#${this.m_svgId}-hg)`
                                            : `url(#${this.m_svgId}-h)`}>
                                        <title>{a.title}</title>
                                    </line>))}
                            </svg>)}
                        {/* the replay cursor line */}
                        {c_replay === true &&
                            c_now.t_ms >= c_t0 && c_now.t_ms <= c_t0 + c_span && (
                            <div data-role="replay-cursor" style={{
                                position: 'absolute', top: 0, height: '100%', width: 2,
                                left: C_LABEL_W + ((c_now.t_ms - c_t0) / c_span) *
                                    (c_areaW - C_LABEL_W),
                                background: 'var(--bs-info)', zIndex: 2,
                                pointerEvents: 'none',
                            }} />)}
                    </div>

                    {/* hover tooltip: the journal lines around that instant */}
                    {m_hover !== null && (
                        <div className="border rounded bg-dark text-light p-1"
                            data-role="run-journal-hover" role="tooltip"
                            style={{
                                position: 'absolute', zIndex: 3,
                                left: Math.min(m_hover.x + 12, c_areaW - 360),
                                top: m_hover.y + 10, maxWidth: 350,
                                fontSize: '11px', pointerEvents: 'none',
                            }}>
                            <div className="text-muted">
                                {js_fleetRoster.fn_unitName(m_hover.party)} · {fn_runElapsedText(m_hover.t_ms - (c_extent?.t0 ?? m_hover.t_ms))}
                            </div>
                            {c_hoverLines === null &&
                                <div className="text-muted">{c_hoverState === 'loading'
                                    ? fn_T('runJournalLoading', 'journal loading…')
                                    : fn_T('runJournalNone', 'no journal lines')}</div>}
                            {c_hoverLines !== null && c_hoverLines.map((e, i) => (
                                <div key={i}>
                                    <span className="text-info">{e.line.kind}</span>{' '}
                                    {e.line.text}
                                </div>))}
                        </div>)}
                </div>
            </div>
            {c_collabOn === true && (
                <div className="run-tl-vsplit" data-role="run-tl-vsplit"
                    role="separator" aria-orientation="vertical"
                    title={fn_T('runTlSplitWidth', 'drag to resize — timeline | diagram')}
                    onPointerDown={(e) => this.fn_onVSplitDown(e)} />)}
            {c_collabOn === true && (
                <div data-role="run-collab-side" className="mb-2"
                    style={{ flex: `${this.state.m_collabW} 1 0`,
                        minWidth: 'min(320px, 100%)',
                        maxHeight: this.m_cardH ?? undefined,
                        overflowY: 'auto' }}>
                    <ClssRunCollab
                        p_model={c_join}
                        p_cursor={c_dcursor}
                        p_t0={c_planT0}
                        p_run={c_run}
                        p_onSeek={this.props.p_onSeek}
                        p_onFlashUnit={(p) => this.fn_flashUnit(p)} />
                </div>)}
            </div>
            {/* the horizontal splitter — drags the timeline's height,
                the story panel takes the room below it */}
            <div className="run-tl-hsplit" data-role="run-tl-hsplit"
                role="separator" aria-orientation="horizontal"
                title={fn_T('runTlSplitHeight', 'drag to resize the timeline')}
                onPointerDown={(e) => this.fn_onHSplitDown(e)} />
            {/* SG-07: the run graph's narrative beats — seeks the replay
                cursor (p_onSeek) and flashes lanes (fn_flashUnit) */}
            <ClssRunStory
                p_graph={(c_rg !== null) ? c_rg.full : null}
                p_onSeek={this.props.p_onSeek}
                p_onFlashUnit={(p) => this.fn_flashUnit(p)} />
            </React.Fragment>
        );
    }
}

/** the nav-bar's fill opacity — gate/pause sit fainter over missions. */
const fn_barOpacity = (b) =>
    (b.kind === 'mission' ? (b.open === true ? 0.95 : 0.8) : 0.65);

/** a soft sheen over the lane bars — lighter crown, shaded foot. */
const C_BAR_SHEEN =
    'linear-gradient(180deg, rgba(255,255,255,.14), rgba(255,255,255,0) 45%, rgba(0,0,0,.14))';

/** one unit's row: name column + bars + marks + sensor sub-row. */
class ClssRunTimelineRow extends React.Component {
    render() {
        const c_row = this.props.p_it.row;
        const c_t0 = this.props.p_t0;
        const c_span = this.props.p_span;
        const c_x = (t) => C_LABEL_W + ((t - c_t0) / c_span) * (this.props.p_areaW - C_LABEL_W);
        const c_journalMarks = (this.props.p_run !== null)
            ? (this.props.p_journal ?? js_runJournal)
                .fn_marks(c_row.party_id, this.props.p_run.run_id) : null;

        return (
            <div data-role="run-tl-row" data-party={c_row.party_id}
                className={'mt-2 ms-1 rounded' + (c_row.peer_state === 'lost' ? ' border border-danger'
                    : (c_row.peer_state === 'stale' ? ' border border-warning' : '')) +
                    (this.props.p_flash === true ? ' run-tl-flash' : '')}
                style={{
                    position: 'absolute', left: 0, top: this.props.p_it.y + 2,
                    height: this.props.p_it.h - 4, width: '100%',
                    // default lane: a faint hairline frame — the status
                    // borders (danger/warning, !important) replace it
                    ...(c_row.peer_state !== 'lost' && c_row.peer_state !== 'stale'
                        ? { border: '1px solid rgba(255,255,255,.14)' } : null),
                }}
                onMouseMove={(e) => this.props.p_onHover(e, c_row)}>
                {/* name column */}
                <div className="text-truncate" style={{
                    position: 'absolute', left: 0, top: 0, width: C_LABEL_W,
                    fontSize: '12px', paddingLeft: 4, lineHeight: 1.2,
                }} title={`${c_row.name} — ${c_row.role}`}>
                    <span className={'badge me-1 ' + (c_row.engine_state === 'FAULT' ? 'bg-danger'
                        : (c_row.engine_state === 'RUNNING' ? 'bg-success' : 'bg-secondary'))}
                        style={{ fontSize: '9px' }} title={c_row.engine_state || '—'}>
                        <i className={'bi ' + (C_ENGINE_ICON[c_row.engine_state] ?? 'bi-question-circle')} /></span>
                    {c_row.name}
                    <div className="text-muted"
                        style={{ fontSize: '10px' }}>{c_row.role}</div>
                </div>
                {/* lane content — clip-path keeps bars/marks whose
                    x lands left of the name column (started before
                    the window) from painting under the labels */}
                <div style={{
                    position: 'absolute', top: 0, left: 0,
                    right: 0, bottom: 0,
                    clipPath: `inset(0 0 0 ${C_LABEL_W}px)`,
                }}>
                {/* nav bars */}
                {c_row.bars.map((b, i) => (
                    <div key={'b' + i}
                        className={b.kind === 'gate' || b.kind === 'pause' ? 'border border-secondary' : ''}
                        title={`${b.label} (${fn_runElapsedText((b.t1 ?? this.props.p_now) - b.t0)})`}
                        style={{
                            position: 'absolute', top: 4,
                            left: c_x(b.t0), width: Math.max(2, c_x(b.t1 ?? this.props.p_now) - c_x(b.t0)),
                            height: C_ROW_H - 8,
                            background: b.color,
                            backgroundImage: C_BAR_SHEEN,
                            opacity: fn_barOpacity(b),
                            borderRadius: 3,
                        }} />))}
                {/* marks */}
                {c_row.marks.map((m, i) => {
                    const st = MARK_STYLE[m.kind] ?? MARK_STYLE.state;
                    return (
                        <div key={'m' + i} title={m.text}
                            style={{
                                position: 'absolute', top: (C_ROW_H - st.r * 2) / 2,
                                left: c_x(m.t) - st.r, width: st.r * 2, height: st.r * 2,
                                borderRadius: '50%', background: st.fill,
                            }} />);
                })}
                {/* journal marks lane (when fetched) */}
                {c_journalMarks !== null && c_journalMarks.map((m, i) => (
                    <div key={'j' + i} title={`${m.kind} ${m.text}`}
                        style={{
                            position: 'absolute', top: C_ROW_H - 4,
                            left: c_x(m.t_ms), width: 5, height: 3,
                            background: '#e599f7',
                        }} />))}
                {/* sensor sub-row */}
                {c_row.sensor_bars.length > 0 && c_row.sensor_bars.map((b, i) => (
                    <div key={'s' + i} title={`sensor ${b.label}`}
                        style={{
                            position: 'absolute', top: C_ROW_H + 2,
                            left: c_x(b.t0), width: Math.max(2, c_x(b.t1 ?? this.props.p_now) - c_x(b.t0)),
                            height: C_SUBROW_H - 6,
                            background: b.color, backgroundImage: C_BAR_SHEEN,
                            opacity: 0.7, borderRadius: 3,
                            border: '1px dashed rgba(255,255,255,.4)',
                        }} />))}
                {/* SG-07: the story beats written on the lane's bars —
                    mousedown stops the lane's pan-drag so a click seeks
                    the beat and flashes the lane like the story panel.
                    The ink contrasts the bar painted on top at the
                    label's middle (fn_storyBarInk) */}
                {(this.props.p_story ?? []).map((l) => {
                    const c_mid = (l.x0 + l.x1) / 2;
                    let c_bar = null;
                    for (let i = c_row.bars.length - 1; i >= 0; --i) {
                        const b = c_row.bars[i];
                        if (c_mid >= c_x(b.t0) &&
                            c_mid <= Math.max(c_x(b.t1 ?? this.props.p_now),
                                c_x(b.t0) + 2)) {
                            c_bar = b;
                            break;
                        }
                    }
                    const c_ink = fn_storyBarInk(c_bar?.color,
                        (c_bar !== null) ? fn_barOpacity(c_bar) : undefined);
                    return (
                        <div key={'l' + l.key}
                            data-role="run-tl-story" data-node={l.key}
                            data-unit={c_row.party_id}
                            className={'de-run-tl-story' +
                                (l.grey === true ? ' de-run-tl-story-grey' : '')}
                            title={l.title}
                            style={{
                                left: l.x0, width: Math.max(0, l.x1 - l.x0),
                                color: (l.grey === true) ? c_ink.grey : c_ink.color,
                                textShadow: c_ink.shadow,
                            }}
                            onMouseDown={(e) => e.stopPropagation()}
                            role="button" tabIndex={0}
                            onClick={(e) => {
                                e.stopPropagation();
                                if (typeof this.props.p_onSeek === 'function') {
                                    this.props.p_onSeek(l.t_ms);
                                }
                                if (typeof this.props.p_onFlashUnit === 'function') {
                                    this.props.p_onFlashUnit(c_row.party_id);
                                }
                            }}
                            onKeyDown={(e) => {
                                if (e.key !== 'Enter') return;
                                e.stopPropagation();
                                if (typeof this.props.p_onSeek === 'function') {
                                    this.props.p_onSeek(l.t_ms);
                                }
                                if (typeof this.props.p_onFlashUnit === 'function') {
                                    this.props.p_onFlashUnit(c_row.party_id);
                                }
                            }}>
                            {l.text}
                        </div>);
                })}
                </div>
            </div>
        );
    }
}

export default ClssRunTimeline;
