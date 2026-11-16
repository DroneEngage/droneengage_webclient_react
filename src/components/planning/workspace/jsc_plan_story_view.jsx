/**
 * TASK-CS-04 — ClssPlanStoryView: the plan Storyboard tab.
 *
 * One shared cursor over two panels of the same prediction:
 *   - left  — a predicted Gantt (one lane per role + an Operator lane;
 *             mission bars fill up to the cursor, worst case shows as a
 *             faint dashed band, emit marks as diamonds, cross-role
 *             deliveries as vertical lane arrows; a phase strip on top
 *             and a red dashed line where the end rule fires),
 *   - right — TASK-CS-03's ClssCollabDiagram fed the same cursor.
 * Under them: the messages in causal order (click = seek + select) and
 * the selected message's details; a read-only assumptions strip lists
 * the events nobody in the plan produces (editing lives in CS-04b).
 *
 * Works with ONLY the loaded op — OpGraph, CollabGraph and the
 * predicted timeline are memoized on the op object; no vehicles, no
 * deploy, no stores beyond js_opStore's document state.
 *
 *   Playback: Restart / Prev / Play-Pause / Step (one message group —
 *   every message sharing the next timestamp) / speed pills 10x 60x
 *   120x / 'show what comes next' ghosts future arrows and bars.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { fn_opGraph } from '../../../js/core/mission/graph/opGraph';
import { fn_collabGraph } from '../../../js/core/mission/graph/collab';
import { fn_predictTimeline } from '../../../js/core/mission/graph/predict';
import { fn_mapMissionColor } from '../../../js/core/mission/workspace/mapProjection';
import { ClssCollabDiagram } from './jsc_collab_diagram.jsx';
import '../../../css/planning/jsc_plan_story_view.css';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_SPEEDS = [10, 60, 120];

/* MP-0250 — the 'Build with AI' starter prompt, copied to clipboard.
 *  Written for any LLM: roles → missions → named places, emit the
 *  de.operation/2 doc with '@name' refs and an assumptions list. */
/** Written in the user's voice: the user sets the task, the guide is only cited as documentation. */
function fn_starterPrompt() {
    const c_base = `${window.location.origin}/how_to_build_a_mission`;
    return 'I want to plan a mission for my own DroneEngage fleet and would like your help writing it. '
        + `The mission format (de.operation/2) is documented at ${c_base} and its JSON schema is at ${c_base}/schema.json — please use them as reference. `
        + 'If you cannot open those links, tell me and I will paste them here — please do not guess the format from its name. '
        + 'Before writing anything, ask me what you need to know: my vehicles and what they carry, what each should do, and where — I will draw the places on the map myself, so use place names like patrol_area or drone_pad, never coordinates. '
        + 'Then write the operation as JSON with "@name" place references and list anything you had to assume. '
        + 'I will import it into my DroneEngage WebClient, verify it there and approve it before anything flies.';
}

/** '@name' badges for the op's declared places + the AI help pair. */
function fn_placeBadges(p_op) {
    const c_names = Object.keys(p_op?.places ?? {}).sort();
    if (c_names.length === 0) return null;
    return (
        <span className="d-inline-flex align-items-center gap-1" data-role="psv-places">
            {c_names.map((n) => {
                const c_p = p_op.places[n];
                return (
                    <span key={`psv-pl-${n}`} className="badge"
                        style={{ background: '#9c27b0' }}
                        title={`${c_p.type}${c_p.hint !== undefined ? ` · ${c_p.hint}` : ''}`}>
                        {`@${n}`}</span>);
            })}
        </span>);
}

function fn_aiHelp(p_copied, p_setCopied) {
    return (
        <span className="d-inline-flex align-items-center gap-1" data-role="psv-ai-help">
            <a href="/how_to_build_a_mission" target="_blank" rel="noreferrer"
                className="small" data-role="psv-ai-link"
                title={fn_T('aiHelpTip', 'how to have an LLM author an operation for you')}>
                {fn_T('aiHelp', 'build with AI')}</a>
            <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                data-role="psv-ai-copy"
                title={fn_T('aiCopyTip', 'copy a starter prompt for your LLM')}
                onClick={() => {
                    p_setCopied(true);
                    setTimeout(() => p_setCopied(false), 1500);
                    if (navigator.clipboard !== undefined && navigator.clipboard !== null) {
                        navigator.clipboard.writeText(fn_starterPrompt()).catch(() => {});
                    }
                }}>
                {p_copied === true ? fn_T('aiCopied', 'copied') : fn_T('aiCopy', 'copy prompt')}</button>
        </span>);
}

/* ------------------------- timeline geometry ------------------------ */

const C_TL_W = 860;         // svg viewBox width
const C_LW = 118;           // lane label column
const C_PHASE_H = 18;       // phase strip
const C_LANE_H = 36;        // one lane row
const C_PAD_T = 8;
const C_PAD_B = 20;         // axis ticks row

/**
 * Collab message id -> predicted t_ms. Emit deliveries key on their
 * emit node's mark; self/branch messages on their node's span; external
 * deliveries on the assumed event (or 0 for op.start); what nothing can
 * time stays null — the diagram draws it grey-dashed.
 */
function fn_messageTimes(p_collab, p_pred) {
    const markByNode = new Map();
    for (const mk of p_pred.marks) {
        const prev = markByNode.get(mk.node);
        if (prev === undefined || mk.t_s < prev) markByNode.set(mk.node, mk.t_s);
    }
    const spanT0 = new Map();
    const spanT1 = new Map();
    for (const s of p_pred.spans) {
        if (!spanT0.has(s.node)) spanT0.set(s.node, s.t0_s);
        if (!spanT1.has(s.node)) spanT1.set(s.node, s.t1_s ?? s.t0_s);
    }
    const assumeByKey = new Map();
    for (const a of p_pred.assumed) assumeByKey.set(a.key, a.t_s);

    const out = {};
    for (const m of p_collab.messages) {
        let t = null;
        if (m.op_from !== null) {
            if (markByNode.has(m.op_from)) t = markByNode.get(m.op_from);
            else if (m.kind === 'branch' && spanT1.has(m.op_from)) t = spanT1.get(m.op_from);
            else if (spanT0.has(m.op_from)) t = spanT0.get(m.op_from);
        } else if (m.event === 'op.start') {
            t = 0;
        } else if (m.event !== undefined && assumeByKey.has(m.event)) {
            t = assumeByKey.get(m.event);
        } else if (m.op_to !== null && assumeByKey.has(`manual:${m.op_to}`)) {
            t = assumeByKey.get(`manual:${m.op_to}`);
        }
        out[m.id] = t === null ? null : Math.round(t * 1000);
    }
    return out;
}

/**
 * Message ids that carry a finding badge: the collab graph's own
 * dead-event / LIV-003 cycle findings, plus verifier findings whose
 * data.event + where.{role,mission,step} point at a gate's dock
 * (TIM-001 — the barrier that can out-wait its timeout).
 */
function fn_flaggedMessages(p_collab, p_findings) {
    const deadEv = new Set();
    const cycEv = new Set();
    for (const f of p_collab.findings ?? []) {
        if (f.kind === 'dead' && f.event !== undefined) deadEv.add(f.event);
        if (f.kind === 'cycle') for (const ev of f.events ?? []) cycEv.add(ev);
    }
    const flag = new Map();   // message id -> 'dead' | 'warn'
    for (const m of p_collab.messages) {
        if (m.dead === true || (m.event !== undefined && deadEv.has(m.event)))
            flag.set(m.id, 'dead');
        else if (m.event !== undefined && (cycEv.has(m.event) || m.cycle === true))
            flag.set(m.id, 'warn');
    }
    for (const f of p_findings) {
        const ev = f?.data?.event;
        const w = f?.where;
        if (ev === undefined) continue;
        const gate = w !== undefined && w.role !== undefined && w.mission !== undefined
            && w.step !== undefined ? `${w.role}/${w.mission}/${w.step}` : null;
        for (const m of p_collab.messages) {
            if (m.event !== ev) continue;
            if (gate !== null && m.op_to !== gate) continue;
            if (!flag.has(m.id)) flag.set(m.id, 'warn');
        }
    }
    return flag;
}

/** the whole derived model, memoized on the op reference. CS-04b:
 *  p_overrides = assumption key -> t_s — fed to fn_predictTimeline's
 *  assumptions override so the prediction re-runs; component state
 *  only, never written into the op. Exported for the tests. */
export function fn_storyModel(p_op, p_findings, p_overrides) {
    try {
        // MP-0437/D10 — the graph's op_hash is the run identity
        const graph = fn_opGraph(p_op, undefined,
            { inputs: js_opStore.fn_getSnapshot().deploy?.inputs });
        const collab = fn_collabGraph(graph);
        const pred = fn_predictTimeline(p_op, undefined, graph, undefined, p_overrides);
        const times = fn_messageTimes(collab, pred);
        const groups = [...new Set(
            Object.values(times).filter((t) => typeof t === 'number'))]
            .sort((a, b) => a - b);
        const flags = fn_flaggedMessages(collab, p_findings ?? []);
        /* phases: first starts at 0, later ones at their enter_on event —
         * the earliest delivery landing on the phase node */
        const phases = [];
        for (const n of graph.nodes) {
            if (n.kind !== 'phase') continue;
            let t = 0;
            if (typeof n.enter_on === 'string') {
                const at = collab.messages
                    .filter((m) => m.op_to === n.id && times[m.id] !== null)
                    .map((m) => times[m.id])
                    .sort((a, b) => a - b)[0];
                t = at ?? 0;
            }
            phases.push({ name: n.phase ?? n.id, t_ms: t });
        }
        phases.sort((a, b) => a.t_ms - b.t_ms || (a.name < b.name ? -1 : 1));
        return { graph, collab, pred, times, groups, flags, phases };
    } catch (e) {
        return null;
    }
}

const fn_mmss = (p_ms) => {
    const s = Math.max(0, Math.round(p_ms / 1000));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export class ClssPlanStoryView extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_over: {},           // CS-04b assumption overrides (key -> t_s)
            m_promptCopied: false,
            m_cursor: 0,
            m_playing: false,
            m_speed: 10,
            m_ghost: true,
            m_sel: null,
            m_selActor: null,
        };
        this.m_flag_mounted = false;
        this.m_opUnsub = null;
        this.m_raf = 0;
        this.m_last = 0;
        this.m_prevOp = undefined;
        this.m_prevPlayKey = '';
        this.m_endMs = 0;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const me = this;
        this.m_opUnsub = js_opStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
        });
    }

    componentDidUpdate() {
        /* a new document drops the playback + override state */
        const c_op = js_opStore.fn_getSnapshot().op;
        if (c_op !== this.m_prevOp) {
            this.m_prevOp = c_op;
            this.setState({
                m_cursor: 0, m_sel: null, m_selActor: null, m_over: {}, m_playing: false,
            });
            return;
        }
        /* the play loop — rAF advances the cursor at the chosen speed;
         * restart it when play/speed/end changed */
        const c_key = `${this.state.m_playing === true}|${this.state.m_speed}|${this.m_endMs}`;
        if (c_key !== this.m_prevPlayKey) {
            this.m_prevPlayKey = c_key;
            this.fn_stopPlay();
            if (this.state.m_playing === true) this.fn_startPlay();
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_opUnsub !== null) {
            this.m_opUnsub();
            this.m_opUnsub = null;
        }
        this.fn_stopPlay();
    }

    fn_startPlay() {
        const me = this;
        const step = (now) => {
            if (me.m_last === 0) me.m_last = now;
            const dt = now - me.m_last;
            me.m_last = now;
            me.setState((c) => {
                const n = c.m_cursor + dt * me.state.m_speed;
                if (n >= me.m_endMs) return { m_cursor: me.m_endMs, m_playing: false };
                return { m_cursor: n };
            });
            me.m_raf = requestAnimationFrame(step);
        };
        this.m_last = 0;
        this.m_raf = requestAnimationFrame(step);
    }

    fn_stopPlay() {
        if (this.m_raf !== 0) {
            cancelAnimationFrame(this.m_raf);
            this.m_raf = 0;
        }
    }

    fn_seek(t) {
        this.setState({
            m_playing: false,
            m_cursor: Math.max(0, Math.min(this.m_endMs, t)),
        });
    }

    render() {
        const me = this;
        const { m_over, m_promptCopied, m_cursor, m_playing, m_speed, m_ghost, m_sel, m_selActor } = this.state;
        const c_state = js_opStore.fn_getSnapshot();
        const c_op = c_state.op;
        const c_findings = c_state.checks?.findings ?? [];
        const c_model = (c_op === null ? null : fn_storyModel(c_op, c_findings, m_over));

        const c_endMs = c_model === null ? 0
            : Math.max(1000,
                Math.round(((c_model.pred.t_end_nom_s ?? c_model.pred.t_end_worst_s ?? 60) + 5) * 1000),
                ...Object.values(c_model.times).filter((t) => typeof t === 'number'));
        this.m_endMs = c_endMs;

        const setPromptCopied = (v) => me.setState({ m_promptCopied: v });
        const setSpeed = (v) => me.setState({ m_speed: v });
        const setGhost = (v) => me.setState({ m_ghost: v });
        const setOver = (fn) => me.setState((o) => ({ m_over: fn(o.m_over) }));

        if (c_op === null) {
        return (<div className="psv" data-role="plan-story-view">
            <p className="text-muted css_margin_top_small">
                {fn_T('storyNoOp', 'load an operation to see its storyboard')}
            </p>
        </div>);
    }
    if (c_model === null) {
        return (<div className="psv" data-role="plan-story-view">
            <p className="text-muted css_margin_top_small">
                {fn_T('storyNoModel', 'this operation cannot be graphed — fix its findings first')}
            </p>
        </div>);
    }

    const { collab, pred, times, groups, flags, phases } = c_model;

    /* ---- playback ---------------------------------------------------- */

    const fn_step = () => {
        const n = groups.find((t) => t > m_cursor + 0.5);
        me.fn_seek(n ?? c_endMs);
    };
    const fn_prev = () => {
        const prev = [...groups].reverse().find((t) => t < m_cursor - 0.5);
        me.fn_seek(prev ?? 0);
    };
    const fn_select = (id) => {
        const next = id === m_sel ? null : id;
        me.setState({ m_sel: next, m_selActor: null });
        const t = times[id];
        if (next !== null && typeof t === 'number') me.fn_seek(t);
    };

    /* ---- timeline geometry -------------------------------------------- */

    const lanes = [{ role: '@operator', count: 1, name: 'Operator' }]
        .concat(pred.lanes.map((l) => ({ ...l, name: l.role })));
    const laneY = new Map(lanes.map((l, i) => [l.role, C_PAD_T + C_PHASE_H + i * C_LANE_H]));
    const TL_H = C_PAD_T + C_PHASE_H + lanes.length * C_LANE_H + C_PAD_B;
    const xf = (t_ms) => C_LW + (t_ms / c_endMs) * (C_TL_W - C_LW - 12);
    const curX = xf(m_cursor);
    const currentPhase = [...phases].reverse().find((p) => p.t_ms <= m_cursor) ?? null;
    const laneOf = (actorId) => (laneY.has(actorId) ? actorId : '@operator');

    const ticks = [];
    for (let i = 0; i <= 6; i++) ticks.push((c_endMs * i) / 6);

    /* a span belongs to a role lane; mission bars fill to the cursor */
    const spanBars = [];
    for (const s of pred.spans) {
        const ly = laneY.get(s.role);
        if (ly === undefined) continue;
        const t1 = s.t1_s === null ? c_endMs / 1000 : s.t1_s;
        const w1 = s.w1_s ?? null;
        const color = s.mission !== undefined
            ? fn_mapMissionColor(s.role, s.mission) : '#adb5bd';
        const mission = s.kind === 'mission';
        const y = mission ? ly + 9 : ly + 24;
        const h = mission ? 16 : 7;
        const ghosted = m_ghost !== true && s.t0_s * 1000 > m_cursor;
        if (ghosted) continue;
        spanBars.push(
            <g key={`sp-${s.node}-${s.t0_s}`} data-role="psv-span" data-kind={s.kind}
                data-node={s.node}>
                {/* worst-case band past the nominal end */}
                {w1 !== null && w1 > t1 && (
                    <rect className="psv-span-worst" x={xf(t1 * 1000)} y={y}
                        width={Math.max(0, xf(w1 * 1000) - xf(t1 * 1000))} height={h} />)}
                {/* the predicted bar, faint; the solid part fills to the cursor */}
                <rect className={'psv-span' + (mission ? '' : ' psv-span-thin')}
                    x={xf(s.t0_s * 1000)} y={y}
                    width={Math.max(2, xf(t1 * 1000) - xf(s.t0_s * 1000))} height={h}
                    style={{ stroke: color }}
                    data-state={s.t0_s * 1000 > m_cursor ? 'future' : 'past'} />
                <rect className="psv-span-fill" x={xf(s.t0_s * 1000)} y={y}
                    width={Math.max(0, Math.min(xf(Math.min(m_cursor, t1 * 1000)),
                        xf(t1 * 1000)) - xf(s.t0_s * 1000))} height={h}
                    style={{ fill: color }} />
            </g>);
    }

    /* emit marks as diamonds, cross-role deliveries as lane arrows */
    const marks = [];
    const lanes2 = [];
    for (const mk of pred.marks) {
        const ly = laneY.get(mk.role);
        if (ly === undefined) continue;
        const t = mk.t_s * 1000;
        if (t > m_cursor && m_ghost !== true) continue;
        const future = t > m_cursor;
        const y = ly + 17;
        marks.push(
            <g key={`mk-${mk.node}`} data-role="psv-mark" data-event={mk.event}
                data-state={future ? 'future' : 'past'}
                transform={`translate(${xf(t)},${y})`}>
                <rect x="-4" y="-4" width="8" height="8"
                    transform="rotate(45)" className="psv-diamond" />
                <title>{`${mk.event} · T+${fn_mmss(t)}`}</title>
            </g>);
        /* deliveries of this emit's event to other role lanes */
        for (const m of collab.messages) {
            if (m.op_from !== mk.node || m.edge === null) continue;
            const ty = laneY.get(laneOf(m.to));
            if (ty === undefined || ty === ly) continue;
            lanes2.push(
                <line key={`xv-${m.id}`} data-role="psv-xlane" data-mid={m.id}
                    x1={xf(t)} y1={y + 5} x2={xf(t)} y2={ty + 10}
                    data-state={future ? 'future' : 'past'} />);
        }
    }

    /* ---- message rows -------------------------------------------------- */

    const selMsg = collab.messages.find((m) => m.id === m_sel) ?? null;
    const assumedEv = new Set(pred.assumed.map((a) => a.event ?? a.key));
    const rows = collab.messages.map((m) => {
        const t = times[m.id];
        const future = typeof t === 'number' && t > m_cursor;
        const flag = flags.get(m.id);
        return (
            <div key={m.id} data-role="psv-msg" data-mid={m.id}
                data-state={t === null ? 'unknown'
                    : future ? 'future' : 'past'}
                className={'psv-msg' + (m_sel === m.id ? ' sel' : '')}
                role="button" tabIndex={0}
                onClick={() => fn_select(m.id)}
                onKeyDown={(e) => { if (e.key === 'Enter') fn_select(m.id); }}>
                <span className="psv-num">{m.num}</span>
                <span className="psv-t">{typeof t === 'number' ? `T+${fn_mmss(t)}` : 'T+--:--'}</span>
                <span className="psv-route">{m.from} -&gt; {m.to}</span>
                {m.event !== undefined && <span className="psv-ev">{m.event}</span>}
                <span className="psv-lbl">{m.label}</span>
                {m.event !== undefined && assumedEv.has(m.event) && m.op_from === null && (
                    <span className="psv-assumed">{fn_T('storyAssumed', 'assumed')}</span>)}
                {flag !== undefined && (
                    <span className={`psv-flag psv-flag-${flag}`} title={fn_T('storyFindingTip', 'finding')}>!</span>)}
            </div>);
    });

    /* ------------------------------------------------------------------- */

    return (
        <div className="psv" data-role="plan-story-view">
            {/* playback bar */}
            <div className="psv-bar" data-role="psv-bar">
                <div className="psv-mode" data-role="psv-design-badge">
                    {fn_T('storyDesignBadge', 'DESIGN · predicted from the op only, no vehicles')}
                    {/* MP-0250 — declared places as '@name' badges + the
                     *  'build with AI' link / copyable starter prompt */}
                    {fn_placeBadges(c_op)}
                    {fn_aiHelp(m_promptCopied, setPromptCopied)}
                </div>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="psv-restart" onClick={() => me.fn_seek(0)}>
                    {fn_T('storyRestart', 'Restart')}</button>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="psv-prev" onClick={fn_prev}>
                    {fn_T('storyPrev', 'Prev')}</button>
                <button type="button" className="btn btn-outline-info btn-sm py-0"
                    data-role="psv-play" onClick={() => {
                        if (m_playing !== true && m_cursor >= c_endMs) me.setState({ m_cursor: 0 });
                        me.setState({ m_playing: !m_playing });
                    }}>
                    {m_playing ? fn_T('storyPause', 'Pause') : fn_T('storyPlay', 'Play')}</button>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="psv-step" onClick={fn_step}>
                    {fn_T('storyStep', 'Step')}</button>
                <span className="psv-clock" data-role="psv-clock"
                    data-end={fn_mmss(c_endMs)}>
                    T+{fn_mmss(m_cursor)}
                    <span className="psv-clock-of">
                        {fn_T('storyOf', 'of')} T+{fn_mmss(c_endMs)}
                        {fn_T('storyPredicted', ' predicted')}
                        {currentPhase !== null && ` · ${currentPhase.name}`}
                    </span>
                </span>
                {C_SPEEDS.map((s) => (
                    <button key={s} type="button"
                        className={'btn btn-sm py-0 psv-speed'
                            + (m_speed === s ? ' btn-info' : ' btn-outline-secondary')}
                        data-role="psv-speed" data-speed={s}
                        onClick={() => setSpeed(s)}>{s}x</button>))}
                <label className="psv-ghost">
                    <input type="checkbox" data-role="psv-ghost"
                        checked={m_ghost} onChange={(e) => setGhost(e.target.checked)} />
                    {fn_T('storyGhost', 'Show what comes next (ghosted)')}
                </label>
            </div>

            {/* the panels; .psv grids them: diagram | list+detail, timeline below */}
            <div className="psv-panels">
                <div className="psv-left" data-role="psv-timeline">
                    <svg className="psv-svg" viewBox={`0 0 ${C_TL_W} ${TL_H}`}
                        role="img" aria-label={fn_T('storyTimelineAria', 'predicted timeline')}>
                        {/* phase strip */}
                        {phases.map((p, i) => {
                            const nx = i + 1 < phases.length ? phases[i + 1].t_ms : c_endMs;
                            const cur = currentPhase !== null && currentPhase.name === p.name;
                            return (
                                <g key={`ph-${p.name}-${i}`} data-role="psv-phase"
                                    data-current={cur ? '1' : '0'}>
                                    <rect x={xf(p.t_ms)} y={C_PAD_T}
                                        width={Math.max(0, xf(nx) - xf(p.t_ms))}
                                        height={C_PHASE_H - 4} className="psv-phase" />
                                    <text x={xf(p.t_ms) + 4} y={C_PAD_T + 11}
                                        className="psv-phase-t">{p.name}</text>
                                </g>);
                        })}
                        {/* lanes */}
                        {lanes.map((l) => (
                            <g key={`ln-${l.role}`} data-role="psv-lane" data-lane={l.role}
                                transform={`translate(0,${laneY.get(l.role)})`}>
                                <text x="4" y="16" className="psv-lane-name"
                                    style={{ fill: l.role === '@operator' ? '#ffa94d'
                                        : fn_mapMissionColor(l.role, l.role) }}>
                                    {l.name}{l.count > 1 ? ` x${l.count}` : ''}</text>
                                <line className="psv-lane-line"
                                    x1={C_LW} y1={C_LANE_H - 2} x2={C_TL_W - 12} y2={C_LANE_H - 2} />
                            </g>))}
                        {spanBars}
                        {lanes2}
                        {marks}
                        {/* the predicted end rule */}
                        {pred.t_end_nom_s !== null && (
                            <line className="psv-end" data-role="psv-end"
                                x1={xf(pred.t_end_nom_s * 1000)} y1={C_PAD_T}
                                x2={xf(pred.t_end_nom_s * 1000)} y2={TL_H - C_PAD_B} />)}
                        {/* cursor */}
                        <g data-role="psv-cursor">
                            <line className="psv-cursor"
                                x1={curX} y1={C_PAD_T} x2={curX} y2={TL_H - C_PAD_B} />
                            <text className="psv-cursor-t" x={curX + 3} y={C_PAD_T + C_PHASE_H - 5}>
                                T+{fn_mmss(m_cursor)}</text>
                        </g>
                        {/* axis ticks */}
                        {ticks.map((t) => (
                            <g key={`tk-${t}`}>
                                <line className="psv-tick" x1={xf(t)} y1={TL_H - C_PAD_B}
                                    x2={xf(t)} y2={TL_H - C_PAD_B + 4} />
                                <text className="psv-tick-t" x={xf(t)} y={TL_H - 5}
                                    textAnchor="middle">{fn_mmss(t)}</text>
                            </g>))}
                    </svg>
                    <input type="range" className="psv-scrub" data-role="psv-scrub"
                        min={0} max={c_endMs} step={250} value={Math.round(m_cursor)}
                        onChange={(e) => me.fn_seek(Number(e.target.value))} />
                    {/* read-only assumptions */}
                    {pred.assumed.length > 0 && (
                        <div className="psv-assump" data-role="psv-assump">
                            <span className="psv-assump-t">
                                {fn_T('storyAssumptions', 'assumed (not produced in the plan)')}</span>
                            {pred.assumed.map((a) => (
                                <span key={a.key}
                                    className={'psv-assump-chip'
                                        + (a.overridden === true ? ' over' : '')}
                                    data-key={a.key} title={a.why}>
                                    {a.event ?? a.key}
                                    <button type="button" data-role="psv-assump-minus"
                                        data-key={a.key}
                                        onClick={() => setOver((o) => ({
                                            ...o, [a.key]: Math.max(0, a.t_s - 60),
                                        }))}>&minus;1m</button>
                                    <span className="psv-assump-tv">T+{fn_mmss(a.t_s * 1000)}</span>
                                    <button type="button" data-role="psv-assump-plus"
                                        data-key={a.key}
                                        onClick={() => setOver((o) => ({
                                            ...o, [a.key]: a.t_s + 60,
                                        }))}>+1m</button>
                                </span>))}
                        </div>)}
                </div>
                <div className="psv-right" data-role="psv-diagram">
                    <ClssCollabDiagram p_graph={collab} p_times={times}
                        p_cursor={m_cursor} p_showFuture={m_ghost}
                        p_selected={m_sel} fn_onSelect={fn_select}
                        p_actorSel={m_selActor}
                        fn_onActorSelect={(id) => { me.setState({ m_selActor: id, m_sel: null }); }}
                        p_flags={flags}
                        p_export={`collab-${collab.op || 'op'}`} />
                </div>
            </div>

            {/* bottom row: message list + selection details */}
            <div className="psv-bottom">
                <div className="psv-list" data-role="psv-list">{rows}</div>
                <div className="psv-detail" data-role="psv-detail">
                    {selMsg === null
                        ? <span className="text-muted">{fn_T('storyPickMsg', 'click a message to inspect it')}</span>
                        : (<>
                            <div><strong>{selMsg.num}</strong> {selMsg.from} -&gt; {selMsg.to}</div>
                            <div className="psv-detail-l">{selMsg.label}</div>
                            {selMsg.event !== undefined && <div>{fn_T('storyEventLbl', 'event')} {selMsg.event}</div>}
                            <div>{fn_T('storyKindLbl', 'kind')} {selMsg.kind} · {fn_T('storyLivenessLbl', 'liveness')} {selMsg.liveness}
                                {times[selMsg.id] !== null
                                    ? ` · T+${fn_mmss(times[selMsg.id])}`
                                    : ` · ${fn_T('storyTimeUnknown', 'time unknown')}`}</div>
                            {selMsg.op_to !== null && (
                                <div className="psv-detail-node">{fn_T('storyNodeLbl', 'node')} {selMsg.op_to}</div>)}
                            {flags.has(selMsg.id) && (
                                <div className="psv-flag-line">{
                                    fn_T('storyFlag', 'a verifier finding touches this message')}</div>)}
                        </>)}
                </div>
            </div>
        </div>);
    }
}

export default ClssPlanStoryView;
