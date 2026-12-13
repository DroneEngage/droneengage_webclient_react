/**
 * TASK-P6-06 — ClssRunCards: the per-vehicle card grid of the Run tab.
 *
 * One card per run unit, attention-sorted (FAULT, lost, low battery
 * margin, pending approval, stale first): name, role, class icon
 * (static mast icon for FC-less units), engine-state badge, active
 * mission/step, the gate-wait text, the preemption stack, sensor-lane
 * slots, battery % plus the endurance-vs-remaining-work line (P5-05's
 * fn_estimateRemaining on the unit's compiled package at its live seq —
 * red when the work outlasts the battery), the 1090 bus link counters
 * (server path only while P2P is deferred), the roster `tq` badge, the
 * altitude layer, and the last-update age.
 *
 * TASK-P6-07 — the cards also carry the per-vehicle operator actions:
 * a collapsed "actions" strip (pause/resume the nav lane, end the
 * active mission, stop a sensor slot, activate a mission, stop the
 * engine) — every send goes through js_operatorActions so the 1086
 * wire and the OPERATOR journal line stay together. Hidden while a
 * replay cursor is set (p_now).
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { fn_cardRows } from '../../../js/core/mission/run/runView';
import { fn_roleVehicle, fn_rolePackage, fn_airframeFor, fn_estimateRemaining } from '../../../js/core/mission/verify/estimate';
import {
    fn_launchBadge, fn_fmtGrantLeft, fn_launchReauthOffered,
} from '../../../js/core/mission/deploy/launchAuth';
import { js_operation } from '../../../js/plan/js_operation.js';
import { js_opVerify } from '../../../js/plan/js_opVerify.js';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { js_operatorActions } from '../../../js/fleet/js_operatorActions.js';
import { js_fleetRoster } from '../../../js/fleet/js_fleetRoster.js';
import { js_missionPlanLayer } from '../../../js/fleet/js_missionPlanLayer.js';
import * as js_session from '../../../js/state/session.js';
import { fn_do_modal_confirmation, getVehicleIcon } from '../../../js/app/js_main.js';
import { quad_icon, planes_icon, rover_icon } from '../../../js/config/assets.js';

const CONST_STATIC_ICON = '/images/antenna.png';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_ENGINE_BADGE = {
    NO_PACKAGE: 'badge bg-secondary',
    READY:      'badge bg-success',
    RUNNING:    'badge bg-primary text-white',
    PAUSED:     'badge bg-warning text-dark',
    COMPLETED:  'badge bg-secondary',
    STOPPED:    'badge bg-danger',
    FAULT:      'badge bg-danger',
};

/** the badge carries a bi icon; the state name moves to the title —
 *  shared with the run timeline's row badge */
export const C_ENGINE_ICON = {
    NO_PACKAGE: 'bi-dash-circle',
    READY:      'bi-flag',
    RUNNING:    'bi-play-circle',
    PAUSED:     'bi-pause-circle',
    COMPLETED:  'bi-check-circle',
    STOPPED:    'bi-stop-circle',
    FAULT:      'bi-exclamation-triangle',
};

const C_SENSOR_BADGE = {
    RUNNING:     'badge bg-primary',
    SUSPENDED:   'badge bg-warning text-dark',
    WAIT_REPEAT: 'badge bg-info text-dark',
};

const C_SENSOR_ICON = {
    RUNNING:     'bi-play-circle',
    SUSPENDED:   'bi-pause-circle',
    WAIT_REPEAT: 'bi-arrow-repeat',
};

/** the card's icon — the unit's own marker via getVehicleIcon (the same
 *  source the unit list uses, so the icon follows the unit, not the card
 *  position). A roster-only peer absent from the unit list falls back to
 *  a stable per-party pick of the class palette. */
function fn_cardIcon(p_card) {
    const c_list = js_session.fn_getAndruavUnitList();
    const c_unit = (c_list !== null && c_list !== undefined &&
        typeof c_list.fn_getUnit === 'function') ? c_list.fn_getUnit(p_card.party_id) : null;
    if (c_unit !== null && c_unit !== undefined) return getVehicleIcon(c_unit);
    if (p_card.is_static === true) return CONST_STATIC_ICON;
    let c_hash = 0;
    const c_id = p_card.party_id ?? '';
    for (let i = 0; i < c_id.length; ++i) c_hash = ((c_hash * 31) + c_id.charCodeAt(i)) >>> 0;
    switch (p_card.vehicle_class) {
        case 'plane': return planes_icon[c_hash % planes_icon.length];
        case 'rover': return rover_icon[c_hash % rover_icon.length];
        case 'copter':
        default: return quad_icon[c_hash % quad_icon.length];
    }
}

/** "m:ss" duration; '—' while unknown. */
function fn_dur(p_s) {
    if (typeof p_s !== 'number' || !isFinite(p_s)) return '—';
    const s = Math.max(0, Math.round(p_s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/* MP-0497 — unit replace                                              */
/* ------------------------------------------------------------------ */

/** the deploy session's live replace record when this card's run is the
 *  session's run (fn_replaceState already gates on the session). */
function fn_replaceRec(p_card) {
    const c_rec = js_opDeploy.fn_replaceState();
    if (c_rec === null || c_rec === undefined || c_rec.run !== p_card.run_id) return null;
    return c_rec;
}

/** party id -> the unit's display name (falls back to the party id). */
function fn_partyName(p_party) {
    const c_list = js_session.fn_getAndruavUnitList();
    const c_unit = (c_list !== null && c_list !== undefined &&
        typeof c_list.fn_getUnit === 'function') ? c_list.fn_getUnit(p_party) : null;
    return c_unit?.m_unitName || p_party;
}

/**
 * The replace picker is offered only while the deploy session's run is
 * live and started and this card's unit is bound in it — the same gate
 * fn_replaceUnit enforces, surfaced early so an ineligible card shows
 * no dead control.
 */
function fn_replaceEligible(p_card) {
    const c_sess = js_opDeploy.fn_session();
    if (c_sess === null || c_sess === undefined) return false;
    if (c_sess.fn_run() !== p_card.run_id) return false;
    if (c_sess.fn_unit(p_card.party_id) === undefined) return false;
    return c_sess.fn_allStarted() === true;
}

export class ClssRunCards extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_fleetMap: js_missionPlanLayer.fn_shownMap(),   // partyId -> mission drawn on the map
        };
        // the verify ctx + the per-role compiled package cache — rebuilt
        // whenever the run's version token moves (the function-component
        // era's useMemo-on-version equivalent)
        this.m_ctx = null;
        this.m_ctxVer = -1;
        this.m_pkgs = new Map();
        this.m_flag_mounted = false;
        this.m_unsubPlanLayer = null;
        this.fn_endurance = this.fn_endurance.bind(this);
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        this.m_unsubPlanLayer = js_missionPlanLayer.fn_subscribeChanges((map) => {
            if (this.m_flag_mounted === true) this.setState({ m_fleetMap: map });
        });
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_unsubPlanLayer !== null) {
            this.m_unsubPlanLayer();
            this.m_unsubPlanLayer = null;
        }
    }

    /** the verify ctx, cached against the run's version token. */
    fn_ctx(c_run) {
        const ver = (c_run !== null && c_run !== undefined) ? c_run.version : -1;
        if (ver !== this.m_ctxVer) {
            this.m_ctxVer = ver;
            this.m_pkgs = new Map();
            try { this.m_ctx = js_opVerify.fn_buildCtx(); }
            catch (e) { this.m_ctx = {}; }
        }
        return this.m_ctx;
    }

    /**
     * The endurance lookup the pure fn_cardRows wants: compile the
     * unit's role package once per version and walk it from the live
     * mission/seq cursor — P5-05's estimate.
     */
    fn_endurance(u) {
        const c_ctx = this.m_ctx;
        const c_op = js_operation.m_operation;
        const c_s = u.status;
        if (c_op === null || c_op === undefined) return null;
        if (c_s.mission_id === null || c_s.mission_id === '') return null;
        if (c_s.mission_id.startsWith('guided:')) return null;   // a guided behaviour has no package segment
        const c_role = c_s.role ?? u.roster?.role ?? '';
        if (c_role === '') return null;
        const c_cls = fn_roleVehicle(c_op, c_role, c_ctx);
        if (c_cls === 'static') return null;
        let c_pkg = this.m_pkgs.get(c_role);
        if (c_pkg === undefined) {
            c_pkg = fn_rolePackage(c_op, c_role, c_cls);
            this.m_pkgs.set(c_role, c_pkg);
        }
        if (c_pkg === null) return null;
        const c_af = fn_airframeFor(c_op, c_role, u.party_id, c_cls, c_ctx).af;
        const c_pos = (Array.isArray(u.roster?.position) && u.roster.position.length >= 2)
            ? [u.roster.position[0], u.roster.position[1]] : undefined;
        const c_est = fn_estimateRemaining(c_pkg, {
            mission: c_s.mission_id,
            seq: (typeof c_s.seq === 'number' && c_s.seq > 0) ? c_s.seq : 1,
            pos: c_pos,
        }, c_af);
        if (c_est === null) return null;
        const c_bat = u.roster?.battery_pct ?? -1;
        const c_endurance_s = (c_bat >= 0)
            ? c_af.endurance_s * (1 - c_af.reserve_pct) * (c_bat / 100)
            : null;
        return { endurance_s: c_endurance_s, work_s: c_est.cost_worst_s };
    }

    // ------------------------------------------------------------------
    // card mission on the map — clicking a card's mission asks that PEER
    // for its mission's plan items (a package holds only its own role's
    // missions) and draws them under the peer's own unit layer; the
    // request/draw bookkeeping lives in js_missionPlanLayer, shared with
    // the supervisor fleet table and the mission-map gadget.
    // ------------------------------------------------------------------

    fn_fleetMissionToggle(p_party, p_mission) {
        js_missionPlanLayer.fn_toggleMission(p_party, p_mission);
    }

    render() {
        const c_run = this.props.p_run;
        // TASK-P6-08: p_now is the replay cursor (fleet ms); unset = live.
        const c_now = (typeof this.props.p_now === 'number')
            ? this.props.p_now : Date.now();
        this.fn_ctx(c_run);

        const c_rows = (c_run !== null) ? fn_cardRows(c_run, c_now, this.fn_endurance) : [];
        if (c_rows.length === 0) {
            return (
                <div className="text-muted p-2" data-role="run-cards-empty">
                    {fn_T('runNoUnits', 'no units in this run yet')}
                </div>);
        }

        const c_replay = (typeof this.props.p_now === 'number');
        return (
            <div className="d-flex flex-wrap gap-2" data-role="run-cards">
                {c_rows.map((c) => (
                    <ClssRunCard key={c.party_id} p_card={c}
                        p_fleetMission={this.state.m_fleetMap[c.party_id]}
                        p_onMissionToggle={(party, mission) =>
                            this.fn_fleetMissionToggle(party, mission)}
                        p_replay={c_replay} />))}
            </div>
        );
    }
}

/** P6-07: an operator action with the spec's confirmation policy. */
function fn_cardAction(p_card, p_verb, p_confirm, p_send) {
    if (p_confirm !== true) { p_send(); return; }
    fn_do_modal_confirmation(
        `${p_verb} ${p_card.name}?`,
        `${p_verb} ${p_card.name} — ${fn_T('runActIrrev', 'irreversible actions are journaled')}`,
        (p_ok) => { if (p_ok === true) p_send(); });
}

class ClssRunCard extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_actions: false,   // the actions strip collapsed by default
            m_actMid: '',       // the activate picker's selected mission
            m_replacePick: '',  // MP-0497 — the replace picker's unit
        };
    }

    render() {
        const c = this.props.p_card;
        const { m_actions, m_actMid } = this.state;
        const c_replay = this.props.p_replay === true;
        const c_border = c.attention === 'fault' ? 'border-danger'
            : (c.attention === 'lost' ? 'border-danger'
            : (c.attention === 'margin' ? 'border-warning'
            : (c.attention === 'approval' ? 'border-warning'
            : (c.attention === 'stale' ? 'border-warning' : 'border-secondary'))));
        return (
            <div className={`card border ${c_border} p-1`} data-role="run-card"
                data-party={c.party_id} data-attention={c.attention}
                style={{ minWidth: 220, maxWidth: 260, fontSize: '12px' }}>
                {/* header: icon + name + role + state badge */}
                <div className="d-flex align-items-center gap-1" data-role="run-card-head">
                    <img src={fn_cardIcon(c)} alt=""
                        width="24" height="24" />
                    <div className="text-truncate flex-grow-1">
                        <strong className="txt-theme-aware" data-role="run-card-name">{c.name}</strong>
                        <div className="text-muted" data-role="run-card-role"
                            style={{ fontSize: '10px' }}>{c.role || '—'}</div>
                    </div>
                    {c.engine_state !== '' &&
                        <span className={C_ENGINE_BADGE[c.engine_state] ?? 'badge bg-secondary'}
                            data-role="run-card-state" title={c.engine_state}>
                            <i className={'bi ' + (C_ENGINE_ICON[c.engine_state] ?? 'bi-question-circle')} /></span>}
                </div>

                {/* MP-0497 — the unit-replace state: in-flight, done, or
                    the part-applied rebind (refused units keep the old
                    binding and say so) */}
                {(() => {
                    const c_rec = fn_replaceRec(c);
                    if (c_rec === null) return null;
                    const c_from = fn_partyName(c_rec.from);
                    const c_to = fn_partyName(c_rec.to);
                    const c_refused = Array.isArray(c_rec.refused) ? c_rec.refused : [];
                    const c_isFrom = c.party_id === c_rec.from;
                    const c_isTo = c.party_id === c_rec.to;
                    const c_kept = c_rec.phase === 'done' && c_refused.includes(c.party_id);
                    if (c_isFrom !== true && c_isTo !== true && c_kept !== true) return null;
                    const c_swap = fn_T('runReplaceSwap', '{{from}} → {{to}}', { from: c_from, to: c_to });
                    return (
                        <div className="d-flex flex-wrap gap-1 mt-1" data-role="run-card-replace">
                            {(c_isFrom === true || c_isTo === true) &&
                                c_rec.phase !== 'done' && c_rec.phase !== 'failed' && (
                                <span className="badge bg-info text-dark" data-role="run-card-replacing"
                                    title={fn_T('runReplaceDoingTip', 'PREPARE sent — rebind, then the late-join START')}>
                                    {fn_T('runReplaceDoing', 'replacing')} {c_swap}</span>)}
                            {(c_isFrom === true || c_isTo === true) && c_rec.phase === 'done' && (
                                <span className="badge bg-success" data-role="run-card-replaced"
                                    title={fn_T('runReplaceDoneTip', 'the role moved to the new unit — the old unit keeps flying until stopped')}>
                                    {fn_T('runReplaceDone', 'replaced')} {c_swap}</span>)}
                            {(c_isFrom === true || c_isTo === true) && c_rec.phase === 'failed' && (
                                <span className="badge bg-warning text-dark" data-role="run-card-replace-failed">
                                    {fn_T('runReplaceFailed', 'replace failed: {{why}}',
                                        { why: (typeof c_rec.reason === 'string' && c_rec.reason !== '') ? c_rec.reason : '?' })}</span>)}
                            {c_isTo === true && c_rec.phase === 'done' && c_refused.length > 0 && (
                                <span className="badge bg-warning text-dark" data-role="run-card-rebind-partial"
                                    title={fn_T('runRebindPartialTip', 'these units refused the rebind — they keep the old binding (part-applied)')}>
                                    {fn_T('runRebindPartial', 'rebind partial — {{count}} kept old', { count: c_refused.length })}</span>)}
                            {c_kept === true && (
                                <span className="badge bg-secondary" data-role="run-card-rebind-kept"
                                    title={fn_T('runRebindKeptTip', 'the rebind to the replacement was refused — this unit keeps the old binding')}>
                                    {fn_T('runRebindKept', 'kept old binding')}</span>)}
                        </div>);
                })()}

                {/* mission / step / wait / stack */}
                <div className="mt-1" data-role="run-card-mission">
                    <span className="text-muted">{fn_T('runCardMission', 'mission')}:</span>{' '}
                    {(c.mission_id !== '' && typeof this.props.p_onMissionToggle === 'function')
                        ? <span data-role="run-card-mission-id"
                            className={'cursor_hand ' + (this.props.p_fleetMission === c.mission_id ? 'text-info' : 'txt-theme-aware')}
                            title={fn_T('runCardMissionMap', 'show/hide this mission on the map')}
                            role="button" tabIndex={0}
                            onClick={() => this.props.p_onMissionToggle(c.party_id, c.mission_id)}
                            onKeyDown={(e) => { if (e.key === 'Enter') this.props.p_onMissionToggle(c.party_id, c.mission_id); }}>
                            {c.mission_id}</span>
                        : <span className="txt-theme-aware">{c.mission_id || '—'}</span>}
                    {c.mission_state !== '' &&
                        <span className="text-muted"> ({c.mission_state})</span>}
                </div>
                {(c.step_id !== '' || c.seq !== null) && (
                    <div data-role="run-card-step">
                        <span className="text-muted">{fn_T('runCardStep', 'step')}:</span>{' '}
                        <span className="txt-theme-aware">{c.step_id || '—'}</span>
                        {c.seq !== null &&
                            <span className="text-muted"> · seq {c.seq}</span>}
                    </div>)}
                {c.wait_text !== '' && (
                    <div className="text-warning" data-role="run-card-wait">⏳ {c.wait_text}</div>)}
                {c.stack_depth > 0 && (
                    <div className="text-muted" data-role="run-card-stack"
                        title={fn_T('runCardStackTip', 'preemption stack depth')}>
                        {fn_T('runCardStack', 'stack {{count}}', { count: c.stack_depth })}</div>)}

                {/* sensor-lane slots */}
                {c.sensors.length > 0 && (
                    <div className="mt-1" data-role="run-card-sensors">
                        {c.sensors.map((s) => (
                            <div key={s.mission} className="d-flex align-items-center gap-1"
                                data-role="run-card-sensor">
                                <span className={C_SENSOR_BADGE[s.state] ?? 'badge bg-secondary'}
                                    style={{ fontSize: '9px' }} title={s.state}>
                                    <i className={'bi ' + (C_SENSOR_ICON[s.state] ?? 'bi-question-circle')} /></span>
                                <span className="txt-theme-aware">{s.mission}</span>
                                {s.step !== '' && <span className="text-muted">· {s.step}</span>}
                                {s.left_s !== null &&
                                    <span className="text-muted">{fn_T('runCardSensorLeft', '{{s}}s left', { s: Math.round(s.left_s) })}</span>}
                                {c_replay !== true &&
                                    <button type="button"
                                        className="btn btn-sm btn-outline-danger py-0 px-1"
                                        style={{ fontSize: '9px', lineHeight: 1.2 }}
                                        data-role="run-card-sensor-stop"
                                        title={fn_T('runActSensorStopTip', 'end this sensor slot (on_exit runs)')}
                                        aria-label={fn_T('runActSensorStopTip', 'end this sensor slot (on_exit runs)')}
                                        onClick={() => fn_cardAction(c,
                                            `${fn_T('runActSensorStop', 'stop sensor')} ${s.mission}`,
                                            true,
                                            () => js_operatorActions.fn_endSensorSlot(
                                                c.party_id, c.run_id, s.mission))}>
                                        ✕
                                    </button>}
                            </div>))}
                    </div>)}

                {/* battery + endurance vs remaining work */}
                <div className="mt-1" data-role="run-card-power">
                    <span className="text-muted">{fn_T('runCardBat', 'bat')}:</span>{' '}
                    <span className={c.battery_pct >= 0 && c.battery_pct < 20 ? 'text-danger' : 'txt-theme-aware'}>
                        {c.battery_pct >= 0 ? `${Math.round(c.battery_pct)}%` : '—'}</span>
                    {(c.endurance_s !== null || c.work_s !== null) && (
                        <span className={c.margin_short === true ? 'text-danger' : 'text-muted'}
                            data-role="run-card-margin"
                            title={fn_T('runCardMarginTip', 'battery endurance vs remaining work (worst case)')}>
                            {` ≈ ${fn_dur(c.endurance_s)} ${fn_T('runCardLeft', 'left')}, ${fn_T('runCardWork', 'work')} ≈ ${fn_dur(c.work_s)}${c.margin_short === true ? ' ⚠' : ''}`}
                        </span>)}
                </div>

                {/* link + clock + layer + age */}
                <div className="d-flex flex-wrap gap-1 mt-1 align-items-center" data-role="run-card-meta">
                    {c.link !== null && (
                        <span className="badge bg-dark border border-secondary" data-role="run-card-link"
                            title={fn_T('runCardLinkTip', '1090 bus receive counters (server path)')}>
                            srv {c.link.via_srv}
                            {c.link.delivered_pct !== null && ` · ${c.link.delivered_pct}%`}
                        </span>)}
                    {c.clock_quality !== null && (
                        <span className={'badge ' + (c.clock_quality === 2 ? 'bg-success'
                            : (c.clock_quality === 1 ? 'bg-warning text-dark' : 'bg-danger'))}
                            data-role="run-card-tq"
                            title={fn_T('runCardTqTip', 'fleet clock quality (0 none, 1 holdover, 2 synced)')}>
                            tq {c.clock_quality}
                        </span>)}
                    {/* P4F-06 — the launch-grant badge (absent while the
                        role has no launch envelope) */}
                    {(() => {
                        const c_badge = fn_launchBadge(c.launch);
                        return (c_badge !== null && (
                            <span className={`badge ${c_badge.cls}`} data-role="run-card-launch"
                                title={fn_T('runCardLaunchTip', 'unattended-launch grant state')}>
                                {fn_T('runCardLaunch', 'launch')} {c_badge.st}
                                {c.launch?.st === 'valid' && c.launch.leftS !== undefined
                                    && ` · ${fn_fmtGrantLeft(c.launch.leftS)}`}
                            </span>));
                    })()}
                    {c.altitude_layer !== null && (
                        <span className="badge bg-dark border border-info text-info"
                            data-role="run-card-layer">{js_fleetRoster.fn_layerText(c.altitude_layer)}</span>)}
                    {c.pos_stale === true && c.pos_age_s !== null && (
                        <span className="badge bg-warning text-dark" data-role="run-card-frozen"
                            title={fn_T('runCardFrozenTip', 'the unit stopped reporting its position — the map holds the last fix')}>
                            {fn_T('runCardFrozen', 'position frozen')} {Math.round(c.pos_age_s)}s
                        </span>)}
                    {c.last_age_ms >= 0 && (
                        <span className="text-muted" data-role="run-card-age"
                            title={fn_T('runCardAgeTip', 'seconds since the last report')}>
                            {Math.round(c.last_age_ms / 1000)}s</span>)}
                </div>

                {/* attention detail rows */}
                {c.sep.length > 0 && (
                    <div className="text-danger" data-role="run-card-sep">
                        ⚠ SEP_ALERT {c.sep.map((h) => `${h.party} h=${h.h} v=${h.v}`).join(' · ')}</div>)}
                {c.approvals > 0 && (
                    <div className="text-warning" data-role="run-card-approvals">
                        {fn_T('runCardApprovals', '{{count}} approval(s) pending', { count: c.approvals })}</div>)}
                {c.caps_ok === false && (
                    <div className="text-danger" data-role="run-card-caps">
                        {fn_T('runCardCaps', 'missing capabilities')}</div>)}
                {/* MP-0268: the last refused operator action - cleared
                    by the next accepted action or a state change */}
                {c.action_error !== null && (
                    <div className="text-warning" data-role="run-card-aerr"
                        title={fn_T('runCardAerrTip', 'refused action (by {{by}})', { by: c.action_error.by })}>
                        {fn_T('runCardAerr', 'refused {{a}}: {{text}}', { a: c.action_error.a, text: c.action_error.text })}</div>)}
                {c.fences !== null && c.fences >= 0 && (
                    <div className="text-muted" data-role="run-card-fences">
                        {fn_T('runCardFences', '{{n}} fence(s) installed', { n: c.fences })}</div>)}

                {/* P6-07 — operator actions (hidden while a replay cursor is set) */}
                {c_replay !== true && (
                    <div className="mt-1 border-top border-secondary pt-1" data-role="run-card-actions">
                        <button type="button"
                            className="btn btn-sm btn-outline-secondary w-100 py-0"
                            style={{ fontSize: '11px' }}
                            data-role="run-card-actions-toggle"
                            title={fn_T('runActionsTip', 'show/hide the operator actions for this unit')}
                            onClick={() => this.setState({ m_actions: !m_actions })}>
                            {fn_T('runActions', 'actions')} {m_actions ? '▾' : '▸'}
                        </button>
                        {m_actions === true && (
                            <div className="d-flex flex-wrap gap-1 mt-1">
                                {/* pause / hold / resume — pause detaches
                                    the plan only, hold also parks the
                                    vehicle; the engaged one shows pushed
                                    and resume releases it (MP-0265) */}
                                <button type="button"
                                    className={'btn btn-sm py-0 px-1 ' +
                                        ((c.pause !== null && c.pause !== '' && c.hold !== true)
                                            ? 'btn-warning active' : 'btn-outline-warning')}
                                    style={{ fontSize: '11px' }}
                                    data-role="run-card-pause"
                                    aria-pressed={c.pause !== null && c.pause !== '' && c.hold !== true}
                                    title={fn_T('runActPauseTip', 'pause the plan — the unit keeps flying its current segment')}
                                    disabled={c.engine_state !== 'RUNNING' && c.engine_state !== 'PAUSED'}
                                    onClick={() => fn_cardAction(c, fn_T('runActPause', 'pause'),
                                        false,
                                        () => js_operatorActions.fn_pause(c.party_id, c.run_id))}>
                                    {fn_T('runActPause', 'pause')}
                                </button>
                                {(c.pause === null || c.pause === '' || c.pause === 'operator') && (
                                    <button type="button"
                                        className={'btn btn-sm py-0 px-1 ' +
                                            (c.hold === true ? 'btn-warning active' : 'btn-outline-warning')}
                                        style={{ fontSize: '11px' }}
                                        data-role="run-card-hold"
                                        aria-pressed={c.hold === true}
                                        title={fn_T('runActHoldTip', 'pause the plan and hold the unit in place (GUIDED/LOITER)')}
                                        disabled={c.hold === true ? false :
                                            !(c.engine_state === 'RUNNING' ||
                                              (c.engine_state === 'PAUSED' && c.pause === 'operator'))}
                                        onClick={() => fn_cardAction(c, fn_T('runActHold', 'hold'),
                                            true,
                                            () => js_operatorActions.fn_hold(c.party_id, c.run_id))}>
                                        {fn_T('runActHold', 'hold')}
                                    </button>)}
                                {(c.pause !== null && c.pause !== '') && (
                                    <button type="button"
                                        className="btn btn-sm btn-outline-success py-0 px-1"
                                        style={{ fontSize: '11px' }}
                                        data-role="run-card-resume"
                                        title={fn_T('runActResumeTip', 'resume the paused nav mission')}
                                        onClick={() => fn_cardAction(c, fn_T('runActResume', 'resume'),
                                            true,
                                            () => js_operatorActions.fn_resume(c.party_id, c.run_id))}>
                                        {fn_T('runActResume', 'resume')}
                                    </button>)}
                                {c.mission_id !== '' && (
                                    <button type="button"
                                        className="btn btn-sm btn-outline-danger py-0 px-1"
                                        style={{ fontSize: '11px' }}
                                        data-role="run-card-end-mission"
                                        title={fn_T('runActEndTip', 'end the active mission — its end_state applies')}
                                        onClick={() => fn_cardAction(c,
                                            `${fn_T('runActEnd', 'end mission')} ${c.mission_id}`,
                                            true,
                                            () => js_operatorActions.fn_endMission(c.party_id, c.run_id))}>
                                        {fn_T('runActEnd', 'end')} {c.mission_id}
                                    </button>)}
                                {c.missions.length > 0 && (
                                    <span className="d-inline-flex gap-1 align-items-center">
                                        <select className="form-select form-select-sm py-0"
                                            style={{ fontSize: '11px', width: 'auto', maxWidth: '120px' }}
                                            aria-label={fn_T('runActActivate', 'activate')}
                                            data-role="run-card-activate-pick"
                                            value={m_actMid}
                                            onChange={(e) => this.setState({ m_actMid: e.target.value })}>
                                            <option value="">{fn_T('runActActivate', 'activate')}…</option>
                                            {c.missions.map((m) => (
                                                <option key={m} value={m}>{m}</option>))}
                                        </select>
                                        <button type="button"
                                            className="btn btn-sm btn-outline-primary py-0 px-1"
                                            style={{ fontSize: '11px' }}
                                            data-role="run-card-activate"
                                            title={fn_T('runActActivateTip', 'activate the picked mission on this unit')}
                                            disabled={m_actMid === ''}
                                            onClick={() => fn_cardAction(c,
                                                `${fn_T('runActActivate', 'activate')} ${m_actMid}`,
                                                true,
                                                () => js_operatorActions.fn_activate(
                                                    c.party_id, c.run_id, m_actMid))}>
                                            {fn_T('runActGo', 'go')}
                                        </button>
                                    </span>)}
                                {/* MP-0497 — replace this unit with a free
                                    unit of the same role: PREPARE the new
                                    unit, rebind the fleet, late-join START.
                                    Never an ABORT; offered only while the
                                    deploy run is live and started. */}
                                {(() => {
                                    if (fn_replaceEligible(c) !== true) return null;
                                    const c_cands = js_opDeploy.fn_replaceCandidates(c.party_id);
                                    return (
                                        <span className="d-inline-flex gap-1 align-items-center">
                                            <select className="form-select form-select-sm py-0"
                                                style={{ fontSize: '11px', width: 'auto', maxWidth: '120px' }}
                                                aria-label={fn_T('runReplacePick', 'replace with…')}
                                                data-role="run-card-replace-pick"
                                                value={this.state.m_replacePick}
                                                onChange={(e) => this.setState({ m_replacePick: e.target.value })}>
                                                <option value="">{fn_T('runReplacePick', 'replace with…')}</option>
                                                {c_cands.map((cd) => (
                                                    <option key={cd.party} value={cd.party}>{cd.name}</option>))}
                                            </select>
                                            <button type="button"
                                                className="btn btn-sm btn-outline-info py-0 px-1"
                                                style={{ fontSize: '11px' }}
                                                data-role="run-card-replace"
                                                title={fn_T('runActReplaceTip', 'replace this unit — PREPARE the new unit, rebind the fleet, late-join START')}
                                                disabled={this.state.m_replacePick === ''}
                                                onClick={() => fn_cardAction(c,
                                                    `${fn_T('runActReplace', 'replace')} ${fn_partyName(this.state.m_replacePick)}`,
                                                    true,
                                                    () => js_opDeploy.fn_replaceUnit(c.party_id, this.state.m_replacePick))}>
                                                {fn_T('runActGo', 'go')}
                                            </button>
                                        </span>);
                                })()}
                                {/* P4F-06 — launch grant: revoke a live grant, re-authorize a
                                    dead one (re-auth needs the deploy session to mint the grant) */}
                                {c.launch !== null && c.launch?.st === 'valid' && (
                                    <button type="button"
                                        className="btn btn-sm btn-outline-danger py-0 px-1"
                                        style={{ fontSize: '11px' }}
                                        data-role="run-card-launch-revoke"
                                        title={fn_T('runActLaunchRevokeTip', 'void the unattended-launch grant on the unit')}
                                        onClick={() => fn_cardAction(c,
                                            fn_T('runActLaunchRevoke', 'revoke launch'),
                                            true,
                                            () => js_opDeploy.fn_revokeLaunch(
                                                c.party_id, c.run_id, c.launch.id))}>
                                        {fn_T('runActLaunchRevoke', 'revoke launch')}
                                    </button>)}
                                {(() => {
                                    const c_hasEnv = js_opDeploy.fn_launchUnits()
                                        .some((lu) => lu.party === c.party_id);
                                    const c_offer = fn_launchReauthOffered(c.launch, c_hasEnv)
                                        && c.launch !== null && c.launch.st !== 'none'
                                        && c.launch.st !== 'valid';
                                    return (c_offer === true && (
                                        <button type="button"
                                            className="btn btn-sm btn-outline-success py-0 px-1"
                                            style={{ fontSize: '11px' }}
                                            data-role="run-card-launch-reauth"
                                            title={fn_T('runActLaunchReauthTip', 'mint a fresh grant (validity = envelope default)')}
                                            onClick={() => fn_cardAction(c,
                                                fn_T('runActLaunchReauth', 're-authorize launch'),
                                                true,
                                                () => js_opDeploy.fn_authorizeLaunch(c.party_id, {}))}>
                                            {fn_T('runActLaunchReauth', 're-authorize')}
                                        </button>));
                                })()}
                                <button type="button"
                                    className="btn btn-sm btn-outline-danger py-0 px-1"
                                    style={{ fontSize: '11px' }}
                                    data-role="run-card-stop"
                                    title={fn_T('runActStopTip', 'stop the engine — the run keeps the FC mission')}
                                    onClick={() => fn_cardAction(c, fn_T('runActStop', 'stop'),
                                        true,
                                        () => js_operatorActions.fn_stop(c.party_id, c.run_id))}>
                                    {fn_T('runActStop', 'stop')}
                                </button>
                            </div>)}
                    </div>)}
            </div>
        );
    }
}

export default ClssRunCards;
