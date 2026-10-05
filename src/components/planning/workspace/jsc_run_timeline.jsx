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
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';

import i18n from '../../../js/i18n.js';
import { js_fleetClock } from '../../../js/fleet/js_fleetClock.js';
import { js_fleetRoster } from '../../../js/fleet/js_fleetRoster.js';
import { js_runJournal } from '../../../js/fleet/js_runJournal.js';
import { useRunJournal } from '../../../js/hooks/useRunStore.js';
import {
    fn_timelineRows, fn_timelineExtent,
} from '../../../js/core/mission/run/runView';
import { fn_runElapsedText } from './jsc_run_banner.jsx';

const C_ROW_H = 22;         // nav lane height
const C_SUBROW_H = 14;      // sensor lane height
const C_LABEL_W = 140;      // name/role column
const C_AXIS_H = 18;        // tick strip height
const C_DEFAULT_SPAN_MS = 10 * 60 * 1000;
const C_MIN_SPAN_MS = 10 * 1000;

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** fleet ms "now"; the rx clock stands in while tq 0 (flagged in UI). */
function fn_now(p_props) {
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

export function ClssRunTimeline(p_props) {
    const c_run = p_props.p_run;
    // TASK-P6-08 replay mode: p_now is the replay cursor — the window
    // defaults to the run extent (no follow-now), clicks on the rows
    // seek via p_onSeek, and the journal hover reads p_journal
    // (the replay model's own stamped lines) instead of js_runJournal.
    const c_replay = (typeof p_props.p_now === 'number');
    const c_now = c_replay ? { t_ms: p_props.p_now, tq: 1 } : fn_now();
    const c_journal = p_props.p_journal ?? js_runJournal;
    const c_journalV = useRunJournal();    // re-render while journal pages land

    // view window: null = follow-now (right edge tracks now);
    // in replay null = the whole run extent
    const [m_view, setView] = useState(null);        // {t0, t1} | null
    const [m_hover, setHover] = useState(null);      // {x, y, party, t_ms}
    const [m_scroll, setScroll] = useState(0);
    const m_dragRef = useRef(null);                  // {x0, t0, t1}
    const m_areaRef = useRef(null);

    const c_extent = (c_run !== null) ? fn_timelineExtent(c_run) : null;
    const c_t1 = (m_view !== null) ? m_view.t1
        : (c_replay ? (c_extent?.t1 ?? c_now.t_ms) : c_now.t_ms);
    const c_t0 = (m_view !== null) ? m_view.t0
        : (c_replay
            ? Math.min((c_extent !== null) ? c_extent.t0 : c_t1 - C_DEFAULT_SPAN_MS,
                       c_t1 - C_MIN_SPAN_MS)
            : Math.max(0, ((c_extent !== null) ? Math.min(c_extent.t0, c_now.t_ms - C_DEFAULT_SPAN_MS)
                                               : c_now.t_ms - C_DEFAULT_SPAN_MS)));
    const c_span = Math.max(C_MIN_SPAN_MS, c_t1 - c_t0);
    const c_following = m_view === null && c_replay !== true;

    const c_rows = useMemo(() => {
        if (c_run === null) return [];
        return fn_timelineRows(c_run, c_now.t_ms, c_t0, c_t0 + c_span, c_now.t_ms);
    }, [c_run, c_now.t_ms, c_t0, c_span]); // eslint-disable-line react-hooks/exhaustive-deps

    // virtualised rows: only the rows inside the scroll viewport render
    const c_rowH = (r) => C_ROW_H + (r.sensor_bars.length > 0 ? C_SUBROW_H : 0) + 4;
    const c_layout = useMemo(() => {
        const out = [];
        let y = 0;
        for (const r of c_rows) {
            const h = c_rowH(r);
            out.push({ row: r, y, h });
            y += h;
        }
        return { items: out, height: y };
    }, [c_rows]);
    const c_viewH = 320;
    const c_visible = c_layout.items.filter(
        (it) => it.y + it.h >= m_scroll && it.y <= m_scroll + c_viewH);

    /* ------------------------- window controls ----------------------- */

    const fn_zoom = useCallback((p_factor, p_atFrac) => {
        const t0 = c_t0, t1 = c_t0 + c_span;
        const c_at = t0 + (p_atFrac ?? 0.5) * c_span;
        const c_n0 = c_at - (c_at - t0) * p_factor;
        const c_n1 = c_at + (t1 - c_at) * p_factor;
        setView({ t0: c_n0, t1: Math.max(c_n1, c_n0 + C_MIN_SPAN_MS) });
    }, [c_t0, c_span]);

    const fn_pan = useCallback((p_frac) => {
        const d = c_span * p_frac;
        setView({ t0: c_t0 + d, t1: c_t0 + c_span + d });
    }, [c_t0, c_span]);

    const fn_follow = useCallback(() => setView(null), []);
    const fn_unfollow = useCallback(() => {
        setView({ t0: c_now.t_ms - C_DEFAULT_SPAN_MS, t1: c_now.t_ms });
    }, [c_now.t_ms]);

    const fn_onWheel = useCallback((e) => {
        if (c_run === null) return;
        const c_rect = e.currentTarget.getBoundingClientRect();
        const c_frac = Math.min(1, Math.max(0, (e.clientX - c_rect.left - C_LABEL_W) /
            Math.max(1, c_rect.width - C_LABEL_W)));
        fn_zoom(e.deltaY > 0 ? 1.25 : 0.8, c_frac);
    }, [c_run, fn_zoom]);

    const fn_onDragStart = useCallback((e) => {
        if (e.target.closest && e.target.closest('button')) return;
        m_dragRef.current = { x0: e.clientX, t0: c_t0, t1: c_t0 + c_span };
    }, [c_t0, c_span]);

    const fn_onDragMove = useCallback((e) => {
        const d = m_dragRef.current;
        if (d === null) return;
        const c_w = Math.max(1, (m_areaRef.current?.clientWidth ?? 800) - C_LABEL_W);
        const c_dt = -(e.clientX - d.x0) / c_w * (d.t1 - d.t0);
        setView({ t0: d.t0 + c_dt, t1: d.t1 + c_dt });
    }, []);

    const c_onSeek = p_props.p_onSeek;
    const fn_onDragEnd = useCallback((e) => {
        const d = m_dragRef.current;
        m_dragRef.current = null;
        // a sub-pixel drag on a replay timeline is a click-to-seek
        if (d !== null && e !== null && e !== undefined &&
            typeof c_onSeek === 'function' &&
            Math.abs(e.clientX - d.x0) < 4) {
            const c_rect = m_areaRef.current?.getBoundingClientRect();
            if (c_rect === null || c_rect === undefined) return;
            const c_frac = (e.clientX - c_rect.left - C_LABEL_W) /
                Math.max(1, c_rect.width - C_LABEL_W);
            if (c_frac >= 0 && c_frac <= 1) {
                c_onSeek(d.t0 + c_frac * (d.t1 - d.t0));
            }
        }
    }, [c_onSeek]);

    /* ---------------------------- hover ------------------------------ */

    const fn_onHover = useCallback((e, p_row) => {
        const c_rect = m_areaRef.current?.getBoundingClientRect();
        if (c_rect === null || c_rect === undefined) return;
        const c_frac = (e.clientX - c_rect.left - C_LABEL_W) /
            Math.max(1, c_rect.width - C_LABEL_W);
        if (c_frac < 0 || c_frac > 1) {
            setHover(null);
            return;
        }
        const c_t = c_t0 + c_frac * c_span;
        c_journal.fn_request(p_row.party_id, c_run.run_id);
        setHover({ x: e.clientX - c_rect.left, y: e.clientY - c_rect.top,
                   party: p_row.party_id, t_ms: c_t });
    }, [c_t0, c_span, c_run, c_journal]);

    const c_hoverLines = (m_hover !== null && c_run !== null)
        ? c_journal.fn_near(m_hover.party, c_run.run_id, m_hover.t_ms, 8)
        : null;
    const c_hoverState = (m_hover !== null && c_run !== null)
        ? c_journal.fn_state(m_hover.party, c_run.run_id) : 'idle';

    /* --------------------------- render ------------------------------ */

    const c_ticks = useMemo(() => {
        const out = [];
        const n = 6;
        for (let i = 0; i <= n; ++i) {
            const t = c_t0 + (c_span * i) / n;
            out.push({ t, frac: i / n });
        }
        return out;
    }, [c_t0, c_span]);

    return (
        <div className="border rounded mb-2" data-role="run-timeline"
            data-journal-v={c_journalV.v}
            style={{ position: 'relative' }}>
            {/* controls */}
            <div className="d-flex align-items-center gap-1 p-1 border-bottom"
                data-role="run-timeline-bar" role="toolbar"
                aria-label={fn_T('runTimelineAria', 'run timeline controls')}>
                <span className="text-muted me-1">{fn_T('runTimeline', 'Timeline')}</span>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="run-zoom-out" aria-label={fn_T('runZoomOut', 'zoom out')}
                    title={fn_T('runZoomOut', 'zoom out')}
                    onClick={() => fn_zoom(1.5)}>−</button>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="run-zoom-in" aria-label={fn_T('runZoomIn', 'zoom in')}
                    title={fn_T('runZoomIn', 'zoom in')}
                    onClick={() => fn_zoom(0.66)}>+</button>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="run-pan-left" aria-label={fn_T('runPanLeft', 'pan left')}
                    title={fn_T('runPanLeft', 'pan left')}
                    onClick={() => fn_pan(-0.25)}>◀</button>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="run-pan-right" aria-label={fn_T('runPanRight', 'pan right')}
                    title={fn_T('runPanRight', 'pan right')}
                    onClick={() => fn_pan(0.25)}>▶</button>
                {c_replay !== true && (
                    <button type="button"
                        className={'btn btn-sm py-0 ' + (c_following ? 'btn-info' : 'btn-outline-info')}
                        data-role="run-follow" aria-pressed={c_following}
                        title={fn_T('runFollowTip', 'keep the window pinned to now')}
                        onClick={c_following ? fn_unfollow : fn_follow}>
                        {fn_T('runFollow', 'follow now')}
                    </button>)}
                {c_now.tq === 0 &&
                    <span className="badge bg-secondary ms-auto" data-role="run-tl-tq0"
                        title={fn_T('runTq0', 'no fleet clock — relative time shown')}>
                        {fn_T('runLocalClock', 'local clock')}</span>}
            </div>

            {/* scrollable rows area */}
            <div ref={m_areaRef} data-role="run-timeline-area"
                style={{ height: c_viewH + C_AXIS_H, overflowY: 'auto', position: 'relative' }}
                onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
                onWheel={fn_onWheel}
                onMouseDown={fn_onDragStart}
                onMouseMove={fn_onDragMove}
                onMouseUp={fn_onDragEnd}
                onMouseLeave={() => { fn_onDragEnd(); setHover(null); }}>
                {/* axis strip */}
                <div style={{
                    position: 'sticky', top: 0, height: C_AXIS_H, zIndex: 2,
                    background: 'var(--bs-body-bg)', borderBottom: '1px solid var(--bs-border-color)',
                }} data-role="run-timeline-axis">
                    {c_ticks.map((tick) => (
                        <span key={tick.t}
                            className="text-muted" style={{
                                position: 'absolute', fontSize: '10px',
                                left: C_LABEL_W + tick.frac * ((m_areaRef.current?.clientWidth ?? 800) - C_LABEL_W) - 14,
                            }}>
                            {fn_runElapsedText(tick.t - (c_extent?.t0 ?? tick.t))}
                        </span>))}
                </div>
                <div style={{ height: c_layout.height, position: 'relative' }}>
                    {c_visible.map((it) => (
                        <ClssRunTimelineRow key={it.row.party_id}
                            p_it={it} p_run={c_run}
                            p_t0={c_t0} p_span={c_span}
                            p_areaW={(m_areaRef.current?.clientWidth ?? 800)}
                            p_onHover={fn_onHover}
                            p_journal={c_journal}
                            p_now={c_now.t_ms} />))}
                    {/* the replay cursor line */}
                    {c_replay === true &&
                        c_now.t_ms >= c_t0 && c_now.t_ms <= c_t0 + c_span && (
                        <div data-role="replay-cursor" style={{
                            position: 'absolute', top: 0, height: '100%', width: 2,
                            left: C_LABEL_W + ((c_now.t_ms - c_t0) / c_span) *
                                ((m_areaRef.current?.clientWidth ?? 800) - C_LABEL_W),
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
                            left: Math.min(m_hover.x + 12, (m_areaRef.current?.clientWidth ?? 800) - 360),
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
    );
}

/** one unit's row: name column + bars + marks + sensor sub-row. */
function ClssRunTimelineRow(p_props) {
    const c_row = p_props.p_it.row;
    const c_t0 = p_props.p_t0;
    const c_span = p_props.p_span;
    const c_x = (t) => C_LABEL_W + ((t - c_t0) / c_span) * (p_props.p_areaW - C_LABEL_W);
    const c_journalMarks = (p_props.p_run !== null)
        ? (p_props.p_journal ?? js_runJournal)
            .fn_marks(c_row.party_id, p_props.p_run.run_id) : null;

    return (
        <div data-role="run-tl-row" data-party={c_row.party_id}
            className={c_row.peer_state === 'lost' ? 'bg-danger-subtle'
                : (c_row.peer_state === 'stale' ? 'bg-warning-subtle' : '')}
            style={{
                position: 'absolute', left: 0, top: p_props.p_it.y,
                height: p_props.p_it.h, width: '100%',
                borderBottom: '1px solid rgba(128,128,128,.15)',
            }}
            onMouseMove={(e) => p_props.p_onHover(e, c_row)}>
            {/* name column */}
            <div className="text-truncate" style={{
                position: 'absolute', left: 0, top: 0, width: C_LABEL_W,
                fontSize: '12px', paddingLeft: 4,
            }} title={`${c_row.name} — ${c_row.role}`}>
                <span className={'badge me-1 ' + (c_row.engine_state === 'FAULT' ? 'bg-danger'
                    : (c_row.engine_state === 'RUNNING' ? 'bg-success' : 'bg-secondary'))}
                    style={{ fontSize: '9px' }}>{c_row.engine_state || '?'}</span>
                {c_row.name}
                <div className="text-muted" style={{ fontSize: '10px' }}>{c_row.role}</div>
            </div>
            {/* nav bars */}
            {c_row.bars.map((b, i) => (
                <div key={'b' + i}
                    className={b.kind === 'gate' || b.kind === 'pause' ? 'border border-secondary' : ''}
                    title={`${b.label} (${fn_runElapsedText((b.t1 ?? p_props.p_now) - b.t0)})`}
                    style={{
                        position: 'absolute', top: 4,
                        left: c_x(b.t0), width: Math.max(2, c_x(b.t1 ?? p_props.p_now) - c_x(b.t0)),
                        height: C_ROW_H - 8,
                        background: b.color,
                        opacity: b.kind === 'mission' ? (b.open === true ? 0.85 : 0.65) : 0.45,
                        borderRadius: 2,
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
                        left: c_x(b.t0), width: Math.max(2, c_x(b.t1 ?? p_props.p_now) - c_x(b.t0)),
                        height: C_SUBROW_H - 6,
                        background: b.color, opacity: 0.5, borderRadius: 2,
                        border: '1px dashed rgba(255,255,255,.4)',
                    }} />))}
        </div>
    );
}
