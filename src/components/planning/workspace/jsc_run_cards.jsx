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
 * Observer only — the cards carry no actions (P6-07 owns them).
 */
import React, { useMemo } from 'react';

import i18n from '../../../js/i18n.js';
import { fn_cardRows } from '../../../js/core/mission/run/runView';
import { fn_roleVehicle, fn_rolePackage, fn_airframeFor, fn_estimateRemaining } from '../../../js/core/mission/verify/estimate';
import { js_operation } from '../../../js/plan/js_operation.js';
import { js_opVerify } from '../../../js/plan/js_opVerify.js';
import { quad_icon, planes_icon, rover_icon } from '../../../js/config/assets.js';

const CONST_STATIC_ICON = '/images/antenna.png';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

const C_ENGINE_BADGE = {
    NO_PACKAGE: 'badge bg-secondary',
    READY:      'badge bg-info text-dark',
    RUNNING:    'badge bg-success',
    PAUSED:     'badge bg-warning text-dark',
    COMPLETED:  'badge bg-primary',
    STOPPED:    'badge bg-secondary',
    FAULT:      'badge bg-danger',
};

const C_SENSOR_BADGE = {
    RUNNING:     'badge bg-success',
    SUSPENDED:   'badge bg-warning text-dark',
    WAIT_REPEAT: 'badge bg-info text-dark',
};

/** the card's class icon — the palette arrays of config/assets.js. */
function fn_cardIcon(p_card, p_index) {
    if (p_card.is_static === true) return CONST_STATIC_ICON;
    switch (p_card.vehicle_class) {
        case 'plane': return planes_icon[p_index % planes_icon.length];
        case 'rover': return rover_icon[p_index % rover_icon.length];
        case 'copter':
        default: return quad_icon[p_index % quad_icon.length];
    }
}

/** "m:ss" duration; '—' while unknown. */
function fn_dur(p_s) {
    if (typeof p_s !== 'number' || !isFinite(p_s)) return '—';
    const s = Math.max(0, Math.round(p_s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function ClssRunCards(p_props) {
    const c_run = p_props.p_run;
    // TASK-P6-08: p_now is the replay cursor (fleet ms); unset = live.
    const c_now = (typeof p_props.p_now === 'number')
        ? p_props.p_now : Date.now();

    /**
     * The endurance lookup the pure fn_cardRows wants: compile the
     * unit's role package once per render pass and walk it from the
     * live mission/seq cursor — P5-05's estimate.
     */
    const c_ctx = useMemo(() => {
        try { return js_opVerify.fn_buildCtx(); } catch (e) { return {}; }
    }, [c_run !== null ? c_run.version : 0]); // eslint-disable-line react-hooks/exhaustive-deps

    const c_pkgs = useMemo(() => new Map(), [c_ctx]);
    const fn_endurance = (u) => {
        const c_op = js_operation.m_operation;
        const c_s = u.status;
        if (c_op === null || c_op === undefined) return null;
        if (c_s.mission_id === null || c_s.mission_id === '') return null;
        if (c_s.mission_id.startsWith('guided:')) return null;   // a guided behaviour has no package segment
        const c_role = c_s.role ?? u.roster?.role ?? '';
        if (c_role === '') return null;
        const c_cls = fn_roleVehicle(c_op, c_role, c_ctx);
        if (c_cls === 'static') return null;
        let c_pkg = c_pkgs.get(c_role);
        if (c_pkg === undefined) {
            c_pkg = fn_rolePackage(c_op, c_role, c_cls);
            c_pkgs.set(c_role, c_pkg);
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
    };

    const c_rows = (c_run !== null) ? fn_cardRows(c_run, c_now, fn_endurance) : [];
    if (c_rows.length === 0) {
        return (
            <div className="text-muted p-2" data-role="run-cards-empty">
                {fn_T('runNoUnits', 'no units in this run yet')}
            </div>);
    }

    return (
        <div className="d-flex flex-wrap gap-2" data-role="run-cards">
            {c_rows.map((c, i) => (
                <ClssRunCard key={c.party_id} p_card={c} p_index={i} />))}
        </div>
    );
}

function ClssRunCard(p_props) {
    const c = p_props.p_card;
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
                <img src={fn_cardIcon(c, p_props.p_index)} alt=""
                    width="24" height="24" />
                <div className="text-truncate flex-grow-1">
                    <strong className="txt-theme-aware" data-role="run-card-name">{c.name}</strong>
                    <div className="text-muted" data-role="run-card-role"
                        style={{ fontSize: '10px' }}>{c.role || '—'}</div>
                </div>
                {c.engine_state !== '' &&
                    <span className={C_ENGINE_BADGE[c.engine_state] ?? 'badge bg-secondary'}
                        data-role="run-card-state">{c.engine_state}</span>}
            </div>

            {/* mission / step / wait / stack */}
            <div className="mt-1" data-role="run-card-mission">
                <span className="text-muted">{fn_T('runCardMission', 'mission')}:</span>{' '}
                <span className="txt-theme-aware">{c.mission_id || '—'}</span>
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
                                style={{ fontSize: '9px' }}>{s.state}</span>
                            <span className="txt-theme-aware">{s.mission}</span>
                            {s.step !== '' && <span className="text-muted">· {s.step}</span>}
                            {s.left_s !== null &&
                                <span className="text-muted">{fn_T('runCardSensorLeft', '{{s}}s left', { s: Math.round(s.left_s) })}</span>}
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
                {c.altitude_layer !== null && (
                    <span className="badge bg-dark border border-info text-info"
                        data-role="run-card-layer">L{c.altitude_layer}</span>)}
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
            {c.fences !== null && c.fences >= 0 && (
                <div className="text-muted" data-role="run-card-fences">
                    {fn_T('runCardFences', '{{n}} fence(s) installed', { n: c.fences })}</div>)}
        </div>
    );
}
