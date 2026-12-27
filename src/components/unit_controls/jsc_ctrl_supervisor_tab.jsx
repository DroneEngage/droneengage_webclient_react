/**
 * TASK-P2-12 — Supervisor tab: Phase-2 mission-planner panel for a drone unit.
 *
 * Rendered inside the drone's unit panel (both GCS and planning pages host
 * ClssAndruavUnitDrone, so a single mount covers both) when the unit reports
 * m_Supervisor.eng === 'v2'. Shows engine/mission state, the preemption
 * stack, the gate wait reason, and sends 1086 supervisor actions. Journal
 * download collects all 1088 pages and saves a .log file.
 */
import React from 'react';
import { withTranslation } from 'react-i18next';

import * as js_session from '../../js/state/session.js';
import { EVENTS as js_event } from '../../js/events/js_eventList.js';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';
import { fn_do_modal_confirmation, fn_gotoUnit_byPartyID } from '../../js/app/js_main.js';
import { js_fleetRoster } from '../../js/fleet/js_fleetRoster.js';
import { js_missionPlanLayer } from '../../js/fleet/js_missionPlanLayer.js';
import { js_allocCoord } from '../../js/fleet/js_allocCoord.js';
import { fn_fleetOpStatus } from '../../js/core/fleet/fleetOpStatus';
import { fn_dePilotBlocksPlan } from '../../js/core/mission/dePilot';
import { js_worldModel } from '../../js/fleet/js_worldModel.js';
import { js_opDeploy } from '../../js/plan/js_opDeploy.js';
import { js_operation } from '../../js/plan/js_operation.js';
import { js_operatorActions } from '../../js/fleet/js_operatorActions.js';
import { ClssCtrlSupervisorMissionMap, fn_supervisorMissionNames } from '../gadgets/jsc_ctrl_supervisor_mission_map.jsx';

// A page request that never gets its 1088 reply ends the download silently.
const SV_JOURNAL_PAGE_TIMEOUT_MS = 15000;
// Gap before requesting the next page (P2-12: <= 1 request / 200 ms) so a
// long journal does not starve telemetry on the unit's link.
export const SV_JOURNAL_PAGE_GAP_MS = 200;

// One journal download at a time per unit — the tab can be mounted in both
// the GCS list and the planning page, and parallel downloads would interleave
// 'from' requests and corrupt each other's buffers.
const s_journalOwners = new Map(); // partyId -> ClssCtrlSupervisor

const SV_ENGINE_BADGE = {
    NO_PACKAGE: 'badge bg-secondary',
    READY:      'badge bg-info text-dark',
    RUNNING:    'badge bg-success',
    PAUSED:     'badge bg-warning text-dark',
    COMPLETED:  'badge bg-primary',
    STOPPED:    'badge bg-secondary',
    FAULT:      'badge bg-danger',
};

const SV_MISSION_BADGE = {
    ACTIVATING:  'badge bg-info text-dark',
    ACTIVE:      'badge bg-success',
    ENDING:      'badge bg-secondary',
    CONTINGENCY: 'badge bg-danger',
};

// SU-05 — sensor lane slot states (de.package/2.1, SU-02)
const SV_SENSOR_BADGE = {
    RUNNING:     'badge bg-success',
    SUSPENDED:   'badge bg-warning text-dark',
    WAIT_REPEAT: 'badge bg-info text-dark',
};

class ClssCtrlSupervisor extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_fire: '',
            m_activate: '',
            m_downloading: false,
            m_startErr: null,   // a local (pre-wire) fleet-start failure
        };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.m_dl = null;   // {lines:[], timer, pace} while a journal download is in flight
        this.m_fleetTick = null; // P4A-07: 1 s age refresh for the Fleet table
        this.key = Math.random().toString();
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Supervisor', () => this.fn_update()));
            // Resume gating follows DE-Pilot on/off + operation live
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_de_pilot_enabled', () => this.fn_update()));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_de_pilot_operation', () => this.fn_update()));
        }
        // a fleet-row/card mission drawn on the map repaints its highlight
        this.m_unsubs.push(js_missionPlanLayer.fn_subscribeChanges(() => this.fn_update()));
        // P4A-07: the Fleet table's age column ticks once a second
        this.m_fleetTick = setInterval(() => this.fn_update(), 1000);
        // ask for a fresh status so a panel opened mid-run repopulates at once
        this.fn_svAction('status');
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
        if (this.m_fleetTick) {
            clearInterval(this.m_fleetTick);
            this.m_fleetTick = null;
        }
        this.fn_journalAbort();
    }

    fn_update() {
        if (this.m_flag_mounted === false) return;
        this.setState({ m_update: this.state.m_update + 1 });
    }

    fn_facade() {
        return js_session.fn_getAndruavFacade();
    }

    fn_svAction(p_action, p_extra) {
        const facade = this.fn_facade();
        if (facade === null || facade === undefined) return;
        facade.API_supervisorAction(this.props.p_unit, p_action, p_extra);
    }

    /** Actions that change flight go through a confirmation dialog first. */
    fn_svActionConfirmed(p_title, p_message, p_action, p_extra) {
        const me = this;
        fn_do_modal_confirmation(p_title, p_message, function (p_approved) {
            if (p_approved !== true) return;
            me.fn_svAction(p_action, p_extra);
        }, undefined, 'bg-danger txt-theme-aware');
    }

    /** 1087 "bus" is emitted for de.package/2.2 (fleet) packages only. */
    fn_isFleetPackage(p_sv) {
        return p_sv !== null && typeof p_sv === 'object' &&
            p_sv.bus !== null && typeof p_sv.bus === 'object';
    }

    /**
     * P4A-09 — Start on a fleet package: the plain 1086 'start' is
     * refused by the unit ("fleet package: start via DE_OP_CONTROL"),
     * so it rides the 1094 two-phase deploy instead - js_opDeploy
     * re-PREPAREs the stored binding under a fresh run id and STARTs
     * once the fleet reports ready. p_mission is the Start-with pick,
     * mapped to this unit's role.
     */
    fn_startConfirmed(p_title, p_message, p_mission) {
        const me = this;
        fn_do_modal_confirmation(p_title, p_message, function (p_approved) {
            if (p_approved !== true) return;
            const sv = me.props.p_unit.m_Supervisor;
            if (me.fn_isFleetPackage(sv) !== true) {
                me.fn_svAction('start',
                    typeof p_mission === 'string' && p_mission !== ''
                        ? { mission: p_mission } : undefined);
                return;
            }
            const roles = {};
            if (typeof p_mission === 'string' && p_mission !== '' &&
                typeof sv.role === 'string' && sv.role !== '') {
                roles[sv.role] = p_mission;
            }
            const res = js_opDeploy.fn_startFleet(roles);
            me.setState({
                m_startErr: (res.ok === true) ? null
                    : (res.errors ?? [{ message: res.error }])
                        .map((e) => e.message ?? String(e)).join('; '),
            });
        }, undefined, 'bg-danger txt-theme-aware');
    }

    /**
     * 1094 {a:"abort", run, why} to THIS unit only - it unbinds from the
     * run while the rest of the fleet keeps running (the run banner's
     * abort targets every unit of the run).
     */
    fn_abortUnit() {
        const unit = this.props.p_unit;
        const run = unit.m_Supervisor?.run;
        if (typeof run !== 'string' || run === '') return;
        js_operatorActions.fn_abortRun(run, [unit.getPartyID()], 'operator');
    }

    fn_abortUnitConfirmed() {
        const { t } = this.props;
        const me = this;
        fn_do_modal_confirmation(t('confirmAbortTitle'), t('confirmAbortMsg'), function (p_approved) {
            if (p_approved !== true) return;
            me.fn_abortUnit();
        }, undefined, 'bg-danger txt-theme-aware');
    }

    // ------------------------------------------------------------------
    // journal download — request page 0; each EE_unitSupervisorJournal
    // event drives the next page until more:false, then the .log is saved.
    // ------------------------------------------------------------------

    fn_downloadJournal() {
        const unit = this.props.p_unit;
        const partyId = unit.getPartyID();
        if (s_journalOwners.has(partyId)) return;
        s_journalOwners.set(partyId, this);
        this.m_dl = {
            lines: [],
            timer: setTimeout(() => this.fn_journalTimeout(), SV_JOURNAL_PAGE_TIMEOUT_MS),
            pace: null,
        };
        this.setState({ m_downloading: true });
        this.fn_svAction('journal', { from: 0 });
    }

    fn_onJournalPage(data) {
        const unit = this.props.p_unit;
        if (data === null || data === undefined || data.unit === null || data.unit === undefined) return;
        const partyId = unit.getPartyID();
        if (data.unit.getPartyID() !== partyId) return;
        if (s_journalOwners.get(partyId) !== this || this.m_dl === null) return; // someone else's download

        const page = data.page;
        if (page === null || page === undefined) return;    // SG-10: an {a:'journals'} listing reply
        // SG-10 — the unit answered err (e.g. 'not_retained') instead of a page
        if (typeof page.err === 'string' && page.err !== '') {
            console.warn('supervisor journal download: ' + page.err);
            this.fn_journalDone();
            return;
        }
        this.m_dl.lines = this.m_dl.lines.concat(page.lines);
        clearTimeout(this.m_dl.timer);

        if (page.more === true) {
            // paced: the next request goes out SV_JOURNAL_PAGE_GAP_MS later;
            // the page timeout starts when it is actually sent
            const dl = this.m_dl;
            const from = page.from + page.lines.length;
            dl.pace = setTimeout(() => {
                dl.pace = null;
                if (this.m_dl !== dl) return;   // aborted / timed out meanwhile
                dl.timer = setTimeout(() => this.fn_journalTimeout(), SV_JOURNAL_PAGE_TIMEOUT_MS);
                this.fn_svAction('journal', { from: from });
            }, SV_JOURNAL_PAGE_GAP_MS);
            return;
        }

        // final page — save the run's log
        const run = (page.run !== null && page.run !== undefined && page.run !== '') ? page.run : 'journal';
        const text = this.m_dl.lines.join('\n') + '\n';
        const name = 'sv_' + run + '_' + (unit.m_unitName || partyId) + '.log';
        const blob = new Blob([text], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name.replace(/[^\w.-]/g, '_');
        a.click();
        URL.revokeObjectURL(a.href);
        this.fn_journalDone();
    }

    fn_journalTimeout() {
        console.warn('supervisor journal download timed out');
        this.fn_journalDone();
    }

    fn_journalDone() {
        if (this.m_dl !== null && this.m_dl.timer) clearTimeout(this.m_dl.timer);
        if (this.m_dl !== null && this.m_dl.pace) clearTimeout(this.m_dl.pace);
        this.m_dl = null;
        s_journalOwners.delete(this.props.p_unit.getPartyID());
        if (this.m_flag_mounted === true) this.setState({ m_downloading: false });
    }

    fn_journalAbort() {
        if (this.m_dl === null) return;
        if (s_journalOwners.get(this.props.p_unit.getPartyID()) !== this) return;
        this.fn_journalDone();
    }

    // ------------------------------------------------------------------
    // P4A-07 — Fleet table: the 1092 roster entries of this unit's
    // operation run (every run of the op while it has no run yet). Age
    // decays on the 1 s tick; stale rows yellow, lost rows red.
    // ------------------------------------------------------------------

    fn_renderFleet(t, sv) {
        const peers = js_fleetRoster.fn_getPeers(sv.run || '', sv.op || '');
        // P4A-11: the phase banner + the end state vote over the alive
        // roster rows plus the viewed unit's own 1087 report (sv.ph /
        // sv.oend). Nothing hides the table on op end - it stays until the
        // roster rows expire or the operator clears them.
        const alivePeers = peers.filter((e) => e.state === 'alive');
        const opStatus = fn_fleetOpStatus(
            alivePeers,
            { party_id: this.props.p_unit.getPartyID(), phase_id: sv.ph, operation_ended: sv.oend === true });
        // run-banner parity: an alive peer off the majority phase flags
        // divergence too - fn_fleetOpStatus alone flags only the viewed unit
        const phaseDiverged = opStatus.diverged === true || (opStatus.phase !== null &&
            alivePeers.some((e) => typeof e.phase_id === 'string' &&
                e.phase_id !== '' && e.phase_id !== opStatus.phase));
        const showStatus = (opStatus.phase !== null) || phaseDiverged || opStatus.ended;
        if (peers.length === 0 && showStatus !== true) return null;
        // P4A-08: flag a peer whose world-model table diverges - as this
        // vehicle reports it (1087 wm.div: vehicle vs vehicle, > 10 s) and
        // as the GCS sees it (its roster "wm" vs our own table)
        const diverged = new Set(sv.run ? js_worldModel.fn_divergedPeers(sv.run) : []);
        if (sv.wm !== null && typeof sv.wm === 'object' && Array.isArray(sv.wm.div)) {
            for (const p of sv.wm.div) diverged.add(p);
        }
        // P4B-07 — the viewed unit's live separation hits (1087 "sep":
        // [{party,h,v}]); a named peer's row AND the viewed unit's own
        // row are flagged with ⚠ (the alert always involves both)
        const sepHits = Array.isArray(sv.sep) ? sv.sep : [];
        const sepParties = new Set(sepHits.map((h) => h?.party).filter((p) => typeof p === 'string'));
        const selfParty = this.props.p_unit.getPartyID();
        if (sepParties.size > 0) sepParties.add(selfParty);
        const sepOf = (party) => (party === selfParty ? sepHits[0] : sepHits.find((h) => h?.party === party));
        return (
            <div className="mb-1" data-role="fleet">
                {(opStatus.phase !== null || phaseDiverged) &&
                    <div className="mb-1" data-role="op-phase">
                        <span className="text-muted">{t('opPhase')}:</span>
                        {opStatus.phase !== null &&
                            <span className={'ms-1 badge ' + (phaseDiverged ? 'bg-warning text-dark' : 'bg-info text-dark')}>{opStatus.phase}</span>}
                        {phaseDiverged &&
                            <span className="text-warning ms-1" title={t('opPhaseDiverged')}>⚠</span>}
                    </div>}
                {opStatus.ended &&
                    <div className="mb-1" data-role="op-ended">
                        <span className="badge bg-secondary">{t('opEnded')}</span>
                    </div>}
                {peers.length > 0 &&
                    <React.Fragment>
                        <span className="text-muted">{t('fleet')}:</span>
                        <table className="table table-sm mb-0">
                            <thead>
                                <tr>
                                    <th>{t('fleetUnit')}</th>
                                    <th>{t('fleetRole')}</th>
                                    <th>{t('fleetState')}</th>
                                    <th>{t('fleetMission')}</th>
                                    <th title={t('fleetLayerTitle')}>{t('fleetLayer')}</th>
                                    <th>{t('fleetBat')}</th>
                                    <th>{t('fleetTq')}</th>
                                    <th>{t('fleetAge')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {peers.map((e) =>
                                    <tr key={e.party_id}
                                        data-role="fleet-row"
                                        className={(sepParties.has(e.party_id) || e.state === 'lost') ? 'table-danger' : (e.state === 'stale' ? 'table-warning' : '')}>
                                        <td className="txt-theme-aware cursor_hand text-nowrap" title={t('fleetGotoUnit')}
                                            onClick={() => fn_gotoUnit_byPartyID(e.party_id)}>{js_fleetRoster.fn_unitName(e.party_id)}
                                            {/* fixed-width icon slot: keeps the unit column the same width
                                                whether the row flags are shown or not */}
                                            <span className="d-inline-block text-end" style={{ width: '2.8em' }}>
                                                {diverged.has(e.party_id) &&
                                                    <span className="text-warning ms-1" title={t('fleetWmDiverged')}>⚠</span>}
                                                {sepParties.has(e.party_id) &&
                                                    <span className="text-danger ms-1" data-role="sep-flag"
                                                        title={t('fleetSepAlert', {
                                                            h: sepOf(e.party_id)?.h,
                                                            v: sepOf(e.party_id)?.v,
                                                        })}>⚠</span>}
                                            </span>
                                        </td>
                                        <td>{e.role || ''}</td>
                                        <td><span className={SV_ENGINE_BADGE[e.supervisor_state] || 'badge bg-secondary'}>{e.supervisor_state || '?'}</span></td>
                                        <td>{e.mission_id
                                            ? <span data-role="fleet-mission"
                                                className={'cursor_hand ' + (js_missionPlanLayer.fn_shownMission(e.party_id) === e.mission_id ? 'text-info' : 'txt-theme-aware')}
                                                title={t('fleetMissionMap')}
                                                onClick={() => this.fn_fleetMissionToggle(e)}>{e.mission_id}</span>
                                            : ''}</td>
                                        <td data-role="fleet-layer">{js_fleetRoster.fn_layerText(e.altitude_layer)}</td>
                                        <td>{e.battery_pct >= 0 ? e.battery_pct + '%' : '—'}</td>
                                        <td>{e.clock_quality}</td>
                                        <td>{Math.round(e.age_ms / 1000)}s</td>
                                    </tr>)}
                            </tbody>
                        </table>
                    </React.Fragment>}
            </div>
        );
    }

    // ------------------------------------------------------------------
    // fleet mission on the map — clicking a row's mission asks that PEER
    // for its mission's plan items (a package holds only its own role's
    // missions, so the viewed unit cannot answer for another role) and
    // draws them under the peer's own unit layer, so several peers'
    // missions can be shown at once; clicking the shown mission hides it
    // again. The request/draw bookkeeping lives in js_missionPlanLayer,
    // shared with the run cards and the mission-map gadget; a peer absent
    // from the unit list falls back to the viewed unit's layer.
    // ------------------------------------------------------------------

    fn_fleetMissionToggle(p_entry) {
        js_missionPlanLayer.fn_toggleMission(p_entry.party_id, p_entry.mission_id,
            this.props.p_unit);
    }

    /**
     * P4B-06 — sector coverage anomalies for the viewed unit's run:
     * orphaned sectors (the owner released or went roster-'lost' with
     * lanes unfinished) and takeovers (another party claimed the
     * remaining lanes). Rows come from js_allocCoord's mirrored
     * sys.alloc.progress/release/claim traffic.
     */
    fn_renderAlloc(t, sv) {
        const allocs = js_allocCoord.fn_allocations();
        const rows = [];
        for (const a of allocs) {
            if (typeof sv.run === 'string' && sv.run !== '' && a.run !== sv.run) continue;
            for (const s of (Array.isArray(a.sectors) ? a.sectors : [])) {
                if (s.orphan !== true &&
                    (s.takeover === null || s.takeover === undefined)) continue;
                rows.push({ aid: a.aid, mid: a.mid, s });
            }
        }
        if (rows.length === 0) return null;
        const nameOf = (p) => (typeof p === 'string' ? js_fleetRoster.fn_unitName(p) : '');
        const pctOf = (s) => (typeof s.pct === 'number') ? `${s.pct}%` : '—';
        return (
            <div className="mb-1" data-role="coverage">
                <span className="text-muted">{t('coverage')}:</span>
                <ul className="mb-0 ps-3">
                    {rows.map(({ aid, mid, s }) => (
                        <li key={aid + '_' + s.index}>
                            <span className={s.orphan === true ? 'badge bg-danger me-1' : 'badge bg-info text-dark me-1'}>#{s.index}</span>
                            <span className="text-muted">{mid}</span>
                            {s.orphan === true &&
                                <span className="text-danger ms-1">{t('covOrphan', {
                                    owner: nameOf(s.claimed_by ?? s.owner),
                                    reason: s.orphan_reason === 'released' ? t('covReleased') : t('covLost'),
                                })}</span>}
                            {s.takeover !== null && s.takeover !== undefined &&
                                <span className="text-info ms-1">{t('covTakeover', {
                                    from: nameOf(s.takeover.from),
                                    by: nameOf(s.takeover.by),
                                })}</span>}
                            <span className="text-muted ms-1">{pctOf(s)}</span>
                        </li>))}
                </ul>
            </div>
        );
    }

    // ------------------------------------------------------------------
    // plan on the map lives in ClssCtrlSupervisorMissionMap (gadgets/) so
    // the same control can be hosted by unit pickers elsewhere.
    // ------------------------------------------------------------------

    render() {
        const { t } = this.props;
        const unit = this.props.p_unit;
        const sv = unit.m_Supervisor;
        if (sv === null || sv === undefined || sv.eng !== 'v2') return null;

        const st = sv.st || '?';
        const badge = SV_ENGINE_BADGE[st] || 'badge bg-secondary';
        const mstBadge = SV_MISSION_BADGE[sv.mst] || 'badge bg-secondary';
        const running = (st === 'RUNNING');
        // DE-Pilot flies the drone above the AP mode - the vehicle refuses a
        // resume until the operator disables it. P4B-11: a mission hold
        // (DO 5) is the plan's own pinned hold - resume stays available
        const dePilotOn = fn_dePilotBlocksPlan(unit);
        const paused = (st === 'PAUSED');
        // MP-0265: sv.hold marks a pause whose vehicle hold is believed
        // in force - Hold shows pushed, Pause does not (Resume releases)
        const holding = paused && sv.hold === true;
        // a bare "operator" pause can still be upgraded to a vehicle
        // hold; other pause reasons (pilot/fc/handler) are refused by
        // de_comm - the vehicle is owned elsewhere
        const holdable = running || (paused && sv.pause === 'operator' && !holding);
        // a restored run is still re-syncing with the FC (P2-11) - no new run yet
        const resyncing = (sv.reason === 'resync');
        const startable = !resyncing && (st === 'READY' || st === 'COMPLETED' || st === 'STOPPED');
        const canActivate = startable || running || paused;
        // MP-0538 — home-page view mode: a fleet package starts through the
        // operation loaded in the page (js_opDeploy.fn_startFleet). A page
        // with no operation (the home page) cannot start it, so Start and
        // Start with are disabled there with a pointer to the Planning
        // page. Hold, Stop, Abort, Pause, Resume, Activate and Fire are
        // direct unit commands and stay enabled on every page.
        const homeMode = this.fn_isFleetPackage(sv) && js_operation.fn_hasOperation() !== true;
        const startBlocked = startable && homeMode;
        // PAUSED still accepts events: they latch and triggers queue (P2-10)
        const canFire = (running || paused) && this.state.m_fire.trim() !== '';
        // Unload (action clear) = drop the v2 package (back to v1); refused mid-run by de_comm
        const canClear = !(running || paused);
        const missions = fn_supervisorMissionNames(unit);
        const activateName = this.state.m_activate.trim();
        const runShort = (typeof sv.run === 'string' && sv.run.length > 10) ? sv.run.slice(0, 10) + '…' : (sv.run || '');

        return (
            <div key={unit.getPartyID() + '_sv'} className="sv_panel si-09x">
                <EventBridge eventName={js_event.EE_unitSupervisorJournal} onEvent={(d) => this.fn_onJournalPage(d)} />
                <EventBridge eventName={js_event.EE_fleetRosterUpdated} onEvent={() => this.fn_update()} />
                {/* P4B-06: coverage rows follow sys.alloc.* traffic */}
                <EventBridge eventName={js_event.EE_allocUpdated} onEvent={() => this.fn_update()} />
                {/* P4A-08: the digest-warning icon tracks our own table too */}
                <EventBridge eventName={js_event.EE_worldModelChanged} onEvent={() => this.fn_update()} />
                <div className="d-flex align-items-center flex-wrap mb-1">
                    <span className={badge}>{st}</span>
                    {(sv.op || sv.role) &&
                        <span className="ms-2 text-muted">{sv.op || ''}{sv.role ? ' / ' + sv.role : ''}</span>}
                    {runShort !== '' &&
                        <span className="ms-2 text-muted" title={sv.run}>{t('run')}: {runShort}</span>}
                    {sv.paged === true &&
                        <span className="ms-2 badge bg-secondary" title="paged">paged</span>}
                    {sv.caps_ok === false &&
                        <span className="ms-2 badge bg-danger" title={t('capsMissingTitle')}>{t('capsMissing')}</span>}
                </div>

                {(sv.mis || sv.mst) &&
                    <div className="d-flex align-items-center flex-wrap mb-1">
                        <span className={mstBadge}>{sv.mst || ''}</span>
                        {sv.mis && <span className="ms-2">{sv.mis}</span>}
                        {(sv.step || sv.seq !== null) &&
                            <span className="ms-2 text-muted">
                                {sv.step ? t('step') + ' ' + sv.step : ''}
                                {sv.seq !== null && sv.seq !== undefined ? ' · ' + t('seq') + ' ' + sv.seq : ''}
                            </span>}
                    </div>}

                {/* SU-05 — a sensor-only run has no FC mission: the nav
                    lane shows idle instead of the mission row */}
                {(running || paused) && !sv.mis &&
                    <div className="mb-1 text-muted" data-role="nav-idle">{t('navIdle')}</div>}

                {/* SU-05 — sensor lane: one row per active slot
                    (mission · step · state · remaining wait) */}
                {Array.isArray(sv.sensors) && sv.sensors.length > 0 &&
                    <div className="mb-1" data-role="sensor-lane">
                        <span className="text-muted">{t('sensorLane')}:</span>
                        <ul className="mb-0 ps-3">
                            {sv.sensors.map((s, i) =>
                                <li key={unit.getPartyID() + '_svsen' + i} data-role="sensor-slot">
                                    <span className={SV_SENSOR_BADGE[s.st] || 'badge bg-secondary'}>{s.st || '?'}</span>
                                    <span className="ms-2 txt-theme-aware">{s.m}</span>
                                    {s.step &&
                                        <span className="ms-2 text-muted">{t('step')} {s.step}</span>}
                                    {s.st === 'WAIT_REPEAT' && typeof s.left_s === 'number' &&
                                        <span className="ms-2 text-muted">{t('sensorWaitLeft', { left: s.left_s })}</span>}
                                </li>)}
                        </ul>
                    </div>}

                {sv.wait &&
                    <div className="mb-1 text-warning">
                        {t('waitingFor', { event: sv.wait.event || '', since: sv.wait.since ?? 0 })}
                    </div>}

                {sv.reason &&
                    <div className="mb-1 text-warning">{sv.reason}</div>}

                {sv.err &&
                    <div className="mb-1 text-danger">{sv.err}</div>}

                {/* MP-0268: the last refused operator action (1087 aerr)
                    - shown where the action was taken, cleared by the
                    next accepted action or an engine state change */}
                {sv.aerr && sv.aerr.text &&
                    <div className="mb-1 text-warning" data-role="sv-aerr"
                        title={t('aerrTitle', { by: sv.aerr.by })}>
                        <span className="text-muted">{sv.aerr.a}:</span> {sv.aerr.text}
                    </div>}

                {/* a fleet start that failed before any wire send (no
                    binding, verdict gate) - same slot as the unit's aerr */}
                {this.state.m_startErr !== null &&
                    <div className="mb-1 text-warning" data-role="sv-start-err">
                        <span className="text-muted">start:</span> {this.state.m_startErr}
                    </div>}

                {startBlocked &&
                    <div className="mb-1 text-info" data-role="sv-start-home">
                        {t('startFromPlanning')}{' '}
                        <a href="/planning" target="_blank" rel="noopener noreferrer"
                            data-role="sv-start-home-link">{t('openPlanning')}</a>
                    </div>}

                {Array.isArray(sv.stack) && sv.stack.length > 0 &&
                    <div className="mb-1">
                        <span className="text-muted">{t('stack')}:</span>
                        <ul className="mb-0 ps-3">
                            {sv.stack.map((f, i) =>
                                <li key={unit.getPartyID() + '_svs' + i}>{f.mis} · {t('seq')} {f.seq}</li>)}
                        </ul>
                    </div>}

                {sv.fcmode &&
                    <div className="mb-1 text-muted">{t('fcmode')}: {sv.fcmode}</div>}

                <div className="col-12 al_l ctrldiv">
                    <div className="btn-group w-100 d-flex flex-wrap css_ctrlbtn_rail">
                        <button type="button" className="btn btn-sm flgtctrlbtn flex-grow-1 btn-success"
                            disabled={!startable || startBlocked}
                            data-role="sv-start"
                            title={startBlocked ? t('startFromPlanningTitle') : t('startTitle')}
                            onClick={() => this.fn_startConfirmed(t('confirmStartTitle'), t('confirmStartMsg'), '')}>
                            {t('start')}
                        </button>
                        <button type="button" className={'btn btn-sm flgtctrlbtn flex-grow-1 btn-warning' + (paused && !holding ? ' active' : '')}
                            disabled={!running && !paused}
                            aria-pressed={paused && !holding}
                            title={t('pauseTitle')}
                            onClick={() => this.fn_svAction('pause')}>
                            {t('pause')}
                        </button>
                        {/* P2-10: pause {hold:true} is the only pause that
                            commands the FC - the vehicle parks in its hold
                            mode (copter GUIDED, plane LOITER, rover HOLD) */}
                        <button type="button" className={'btn btn-sm flgtctrlbtn flex-grow-1 btn-warning' + (holding ? ' active' : '')}
                            disabled={!holdable && !holding}
                            aria-pressed={holding}
                            title={t('holdTitle')}
                            onClick={() => this.fn_svActionConfirmed(t('confirmHoldTitle'), t('confirmHoldMsg'), 'pause', { hold: true })}>
                            {t('hold')}
                        </button>
                        <button type="button" className="btn btn-sm flgtctrlbtn flex-grow-1 btn-warning"
                            disabled={!paused || dePilotOn}
                            title={dePilotOn ? t('resumeDePilotTitle') : t('resumeTitle')}
                            onClick={() => this.fn_svActionConfirmed(t('confirmResumeTitle'), t('confirmResumeMsg'), 'resume')}>
                            {t('resume')}
                        </button>
                        <button type="button" className="btn btn-sm flgtctrlbtn flex-grow-1 btn-danger"
                            disabled={!(running || paused)}
                            title={t('stopTitle')}
                            onClick={() => this.fn_svActionConfirmed(t('confirmStopTitle'), t('confirmStopMsg'), 'stop')}>
                            {t('stop')}
                        </button>
                        <button type="button" className="btn btn-sm flgtctrlbtn flex-grow-1 btn-outline-warning"
                            disabled={!(running || paused)}
                            title={(running || paused)
                                ? t('abortTitle')
                                : t('abortBlockedTitle')}
                            onClick={() => this.fn_abortUnitConfirmed()}>
                            {t('abort')}
                        </button>
                        <button type="button" className="btn btn-sm flgtctrlbtn flex-grow-1 btn-outline-danger"
                            disabled={!canClear}
                            title={t('clearTitle')}
                            onClick={() => this.fn_svActionConfirmed(t('confirmClearTitle'), t('confirmClearMsg'), 'clear')}>
                            {t('clear')}
                        </button>
                        <button type="button" className="btn btn-sm flgtctrlbtn flex-grow-1 btn-outline-primary"
                            disabled={this.state.m_downloading}
                            title={t('journalTitle')}
                            onClick={() => this.fn_downloadJournal()}>
                            {this.state.m_downloading ? t('downloading') : t('journal')}
                        </button>
                    </div>
                </div>

                <div className="d-flex flex-wrap align-items-center mb-1">
                    {missions.length > 0
                        ? <select data-role="activate" className="form-select form-select-sm me-1 mb-1 w-auto txt-theme-aware bg-dark"
                            value={activateName}
                            onChange={(e) => this.setState({ m_activate: e.target.value })}>
                            <option value="">{t('missionPick')}</option>
                            {missions.map((m) => <option key={m} value={m}>{m}</option>)}
                        </select>
                        : <input className="form-control form-control-sm me-1 mb-1 w-auto"
                            type="text" placeholder={t('missionPlaceholder')}
                            value={this.state.m_activate}
                            onChange={(e) => this.setState({ m_activate: e.target.value })} />}
                    <button type="button" className="btn btn-primary btn-sm me-1 mb-1"
                        disabled={!canActivate || activateName === '' || startBlocked}
                        data-role="sv-start-with"
                        title={startBlocked ? t('startFromPlanningTitle')
                            : (startable ? t('startWithTitle') : t('activateTitle'))}
                        onClick={() => (startable
                            // no run yet: begin a new run with this mission (activate
                            // only works inside a running run)
                            ? this.fn_startConfirmed(t('confirmStartWithTitle'), t('confirmStartWithMsg', { mission: activateName }), activateName)
                            : this.fn_svActionConfirmed(t('confirmActivateTitle'), t('confirmActivateMsg', { mission: activateName }), 'activate', { mission: activateName }))}>
                        {startable ? t('startWith') : t('activate')}
                    </button>
                    <input className="form-control form-control-sm me-1 mb-1 w-auto"
                        type="text" placeholder={t('firePlaceholder')}
                        value={this.state.m_fire}
                        onChange={(e) => this.setState({ m_fire: e.target.value })} />
                    <button type="button" className="btn btn-primary btn-sm mb-1"
                        disabled={!canFire}
                        title={t('fireTitle')}
                        onClick={() => { this.fn_svAction('fire', { event: this.state.m_fire.trim() }); this.setState({ m_fire: '' }); }}>
                        {t('fire')}
                    </button>
                </div>

                {this.fn_renderFleet(t, sv)}
                {this.fn_renderAlloc(t, sv)}

                <ClssCtrlSupervisorMissionMap p_unit={unit} p_showUnload={false} />
            </div>
        );
    }
}

const ClssCtrlSupervisorTranslated = withTranslation('supervisorCtrl')(ClssCtrlSupervisor);
export { ClssCtrlSupervisorTranslated as ClssCtrlSupervisor };
