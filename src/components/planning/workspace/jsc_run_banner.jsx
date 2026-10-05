/**
 * TASK-P6-06 — ClssRunBanner: the Run tab's phase banner.
 *
 * One row under the tab header: the operation's live phase (roster `ph`
 * majority via fn_runBanner — diverged = no majority, or an alive unit
 * disagrees), the elapsed operation time on the fleet clock, the OP_END
 * badge, and the live counts — units alive/stale/lost, world-model
 * targets by state, pending approvals (a cosmetic link: the actions
 * themselves are P6-07).
 *
 * Observer only — nothing here sends a message.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { fn_runBanner } from '../../../js/core/mission/run/runView';
import { js_fleetClock } from '../../../js/fleet/js_fleetClock.js';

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

export function ClssRunBanner(p_props) {
    const c_run = p_props.p_run;
    // TASK-P6-08: p_now is the replay cursor (fleet ms); unset = live.
    const c_replay = (typeof p_props.p_now === 'number');
    const c_now = c_replay ? p_props.p_now : Date.now();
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

            {/* pending approvals — the actions themselves are P6-07's */
             c_banner.approvals > 0 && (
                <span className="badge bg-warning text-dark" data-role="run-approvals"
                    title={fn_T('runApprovalsTip', 'pending approvals — the approval panel (P6-07) answers them')}>
                    {fn_T('runApprovals', '{{count}} approval(s) pending', { count: c_banner.approvals })}
                </span>
            )}
        </div>
    );
}
