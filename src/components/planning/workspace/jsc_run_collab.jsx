/**
 * TASK-CS-05 — ClssRunCollab: the collaboration diagram beside the run
 * timeline (live + replay).
 *
 * One panel, three faces of the same observation:
 *   - TASK-CS-03's ClssCollabDiagram fed RUNTIMES — fn_collabTimes joins
 *     the RunGraph's fired edges to the static CollabGraph (or
 *     fn_collabFromRun's observed-only graph when no plan is loaded),
 *     live mode hides everything past the cursor, plan deltas badge the
 *     arrows ('+19s' late, orange past 60 s);
 *   - the Received list — every delivery/extra newest first with its
 *     T+mm:ss, delta, route and event; a click seeks the replay cursor
 *     or flashes the firing unit's timeline lane;
 *   - the Units-now strip — role -> unit chips with the unit's current
 *     mission/step (and 'waiting' when a plan tells us what it waits
 *     on), from 1087 status only.
 *
 *   props
 *     p_model    {plan, graph, times, units, firedBy, extra,
 *                 deltas:Map, t0_ms} — fn_collabTimes/fn_collabFromRun
 *                 output shaped by ClssRunTimeline
 *     p_cursor   ms — deliveries past it do not render
 *     p_t0       run origin ms for T+ labels (null = T+ hidden)
 *     p_onSeek   optional (t_ms) — replay seek
 *     p_onFlashUnit (party) — timeline lane flash
 *
 * Pure render — the parent owns graph building and the clock.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { ClssCollabDiagram } from './jsc_collab_diagram.jsx';
import { fn_runElapsedText } from './jsc_run_banner.jsx';
import '../../../css/planning/jsc_run_collab.css';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_LATE_MS = 60 * 1000;

const fn_tplus = (p_t, p_t0) => (p_t0 === null || p_t0 === undefined)
    ? '--:--' : fn_runElapsedText(Math.max(0, p_t - p_t0));

const fn_deltaBadge = (p_ms) => {
    if (p_ms === null || p_ms === undefined) return null;
    const s = Math.round(p_ms / 1000);
    const cls = 'rcb-delta' + (p_ms > C_LATE_MS ? ' rcb-delta-late' : '');
    return <span className={cls} data-role="rcb-delta">
        {s >= 0 ? `+${s}` : `${s}`}{fn_T('runCollabSecs', 's')}
        {p_ms >= 0 ? fn_T('runCollabLate', ' late') : fn_T('runCollabEarly', ' early')}
    </span>;
};

export class ClssRunCollab extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_sel: null, m_selActor: null };   // message id / actor id
    }

    /** arrow/row click — seek the replay cursor or flash the lane.
     *  Clicking the selected one again (or the canvas) releases the
     *  focus: the diagram's arrows return to normal. */
    fn_select(p_id, p_t, p_unit) {
        if (p_id === null || p_id === undefined ||
            p_id === this.state.m_sel) {
            this.setState({ m_sel: null, m_selActor: null });
            return;
        }
        this.setState({ m_sel: p_id, m_selActor: null });
        if (typeof p_t === 'number' &&
            typeof this.props.p_onSeek === 'function') {
            this.props.p_onSeek(p_t);
        } else if (typeof p_unit === 'string' && p_unit !== '' &&
            p_unit !== '?' && typeof this.props.p_onFlashUnit === 'function') {
            this.props.p_onFlashUnit(p_unit);
        }
    }

    /** actor click — isolate its incident arrows (toggle off on re-click). */
    fn_selectActor(p_id) {
        this.setState({ m_sel: null, m_selActor: p_id ?? null });
    }

    /** the freshest formed message — the panel reports it 'arriving'. */
    fn_current(p_msgs, p_times, p_cursor) {
        let best = null;
        let bt = -1;
        for (const m of p_msgs) {
            const t = p_times[m.id];
            if (typeof t !== 'number' || t > p_cursor || t <= bt) continue;
            bt = t;
            best = m;
        }
        return best;
    }

    render() {
        const c_model = this.props.p_model;
        if (c_model === null || c_model === undefined ||
            c_model.graph === null) return null;
        const c_graph = c_model.graph;
        const c_times = c_model.times ?? {};
        const c_cursor = this.props.p_cursor ?? 0;
        const c_t0 = this.props.p_t0 ?? c_model.t0_ms ?? null;
        const c_cur = this.fn_current(c_graph.messages, c_times, c_cursor);
        const c_sel = this.state.m_sel;
        const c_msgById = new Map(c_graph.messages.map((m) => [m.id, m]));

        /* ---- received list, newest first ---------------------------- */

        const rows = [];
        for (const m of c_graph.messages) {
            const t = c_times[m.id];
            if (typeof t !== 'number' || t > c_cursor) continue;
            rows.push({
                key: m.id, t, kind: 'msg', msg: m,
                num: m.num, route: `${m.from} → ${m.to}`,
                event: m.event ?? '', label: m.label,
                unit: c_model.firedBy?.[m.id] ?? '',
                delta: c_model.deltas?.get?.(m.id) ?? null,
                state: m.id === c_cur?.id ? 'arriving' : 'received',
            });
        }
        (c_model.extra ?? []).forEach((x, i) => {
            if (x.t_ms > c_cursor) return;
            if (x.kind === 'fired') {
                rows.push({
                    key: `x${i}`, t: x.t_ms, kind: 'extra', extra: x,
                    num: '·', route: `${x.unit === '' || x.unit === '?'
                        ? '?' : (x.role !== '' ? x.role : x.unit)} → ${x.to ?? '?'}`,
                    event: x.event ?? '', label: x.label,
                    unit: x.unit, delta: null,
                    state: 'inferred',
                });
            } else {
                rows.push({
                    key: `x${i}`, t: x.t_ms, kind: 'extra', extra: x,
                    num: '·', route: x.unit !== '' ? x.unit : fn_T('runCollabFleet', 'fleet'),
                    event: '', label: x.label, unit: x.unit,
                    delta: null, state: 'extra',
                });
            }
        });
        rows.sort((a, b) => b.t - a.t);

        /* ---- selected message / extra detail ------------------------- */

        const selRow = rows.find((r) => r.key === c_sel) ?? null;
        const selMsg = selRow !== null && selRow.msg !== undefined
            ? selRow.msg : (c_msgById.get(c_sel) ?? null);

        /* ---- units now ---------------------------------------------- */

        const unitsNow = [];
        const c_runUnits = this.props.p_run?.units ?? null;
        for (const [role, ids] of Object.entries(c_model.units ?? {})) {
            for (const u of ids) {
                const st = c_runUnits?.get?.(u)?.status ?? null;
                unitsNow.push({
                    role, unit: u,
                    mission: st?.mission_id ?? null,
                    step: st?.step_id ?? null,
                    waiting: (c_model.plan === true)
                        ? (st?.wait?.event ?? null) : null,
                });
            }
        }

        return (
            <div className="rcb border rounded" data-role="run-collab">
                {c_model.plan !== true && (
                    <div className="rcb-note" data-role="rcb-noplan">
                        {fn_T('runCollabNoPlan',
                            'Plan not available — showing observed events only')}
                    </div>)}
                <ClssCollabDiagram
                    p_graph={c_graph}
                    p_times={c_times}
                    p_cursor={c_cursor}
                    p_showFuture={false}
                    p_selected={c_sel}
                    p_actorSel={this.state.m_selActor}
                    fn_onActorSelect={(id) => this.fn_selectActor(id)}
                    p_unitsByRole={c_model.units}
                    p_firedBy={new Map(Object.entries(c_model.firedBy ?? {}))}
                    p_deltas={c_model.deltas}
                    p_export={`collab-run-${this.props.p_run?.run_id?.slice(0, 8) || 'live'}`}
                    p_t0={c_t0}
                    fn_onSelect={(id) => this.fn_select(id, c_times[id],
                        c_model.firedBy?.[id] ??
                        (c_model.units?.[c_msgById.get(id)?.from] ?? [])[0])} />

                {/* received messages, newest first */}
                <div className="rcb-list" data-role="rcb-list">
                    {rows.length === 0 && (
                        <div className="text-muted p-1"
                            data-role="rcb-list-empty">
                            {fn_T('runCollabEmpty', 'no deliveries received yet')}
                        </div>)}
                    {rows.map((r) => (
                        <div key={r.key}
                            className={'rcb-row' + (r.key === c_sel ? ' sel' : '')}
                            data-role="rcb-row" data-state={r.state}
                            role="button" tabIndex={0}
                            onClick={() => this.fn_select(r.key, r.t, r.unit)}
                            onKeyDown={(e) => { if (e.key === 'Enter') this.fn_select(r.key, r.t, r.unit); }}>
                            <span className="rcb-num">{r.num}</span>
                            <span className="rcb-t">T+{fn_tplus(r.t, c_t0)}</span>
                            {fn_deltaBadge(r.delta)}
                            {r.state === 'inferred' && (
                                <span className="rcb-inferred"
                                    data-role="rcb-inferred"
                                    title={(r.extra?.candidates ?? []).join(', ')}>
                                    {fn_T('runCollabInferred', 'inferred')}
                                </span>)}
                            <span className="rcb-route">{r.route}</span>
                            {r.event !== '' &&
                                <span className="rcb-ev">{r.event}</span>}
                            <span className="rcb-lbl">{r.label}</span>
                        </div>))}
                </div>

                {/* the selected message's details */}
                {selRow !== null && (
                    <div className="rcb-sel" data-role="rcb-sel">
                        <span className="text-muted">
                            {fn_T('runCollabSel', 'selected')}:</span>
                        {' '}T+{fn_tplus(selRow.t, c_t0)}
                        {' · '}{selRow.state}
                        {selMsg !== null && selMsg.op_to !== null && (
                            <span> · {fn_T('runCollabPlanNode', 'plan node')}{' '}
                                {selMsg.op_to}</span>)}
                        {selRow.delta !== null &&
                            <span> · {fn_deltaBadge(selRow.delta)}</span>}
                    </div>)}

                {/* units now — role -> unit with mission/step/waiting */}
                {unitsNow.length > 0 && (
                    <div className="rcb-units" data-role="rcb-units">
                        {unitsNow.map((u) => (
                            <span key={`${u.role}/${u.unit}`}
                                className="rcb-unit" data-role="rcb-unit"
                                data-unit={u.unit}>
                                <b>{u.role}</b> {u.unit}
                                {u.mission !== null &&
                                    <span> · {u.mission}{u.step !== null
                                        ? `/${u.step}` : ''}</span>}
                                {u.waiting !== null &&
                                    <span className="text-warning"
                                        data-role="rcb-unit-wait">
                                        {' '}{fn_T('runCollabWaiting',
                                            'waiting')}{' '}{u.waiting}
                                    </span>}
                            </span>))}
                    </div>)}
            </div>);
    }
}

export default ClssRunCollab;
