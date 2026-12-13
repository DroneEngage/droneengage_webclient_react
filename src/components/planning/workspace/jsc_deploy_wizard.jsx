/**
 * TASK-P6-05 — ClssDeployWizard: the Deploy tab's four-step deploy
 * wizard (Bind → Verify → Prepare → Start → Run).
 *
 * A thin view: the step arithmetic lives in the pure
 * core/mission/deploy/deployWizard.ts, the binding + wizard record in
 * the opStore `deploy` slice (the same binding Flow and Verify read),
 * and every wire/timer/persistence side effect in js_opDeploy. This
 * component only renders state and calls the store APIs.
 *
 * Steps:
 *   req     MR-E3 — the mission's de.requirements/1 sheet + live-fleet
 *           fit, shown before the bind matrix (a wizard view, not a
 *           DEPLOY_STEPS step: the step arithmetic is core's)
 *   bind    roles × online-unit list with fit reasons + Suggest
 *   verify  the full P5 verifier over the store binding (incl. the
 *           dynamic Worker checks at the deploy anchor count — the
 *           deploy gate accepts nothing below the full 20, so a lighter
 *           editor run shows as a VER-002 error row) — errors block,
 *           warnings need a tick, infos collapse. MP-0310 (AIM-D4b):
 *           the MP-0309 authoring-gate findings render here like any
 *           other rule — a PLC-001 unbound-place error blocks deploy
 *           and carries a "place it" jump to the Map tab (where the
 *           places panel binds it), a PLC-002 moved-place warning is
 *           ack-gated like every warning and offers the same jump to
 *           rebind, an ASM-001 AI assumption is a pure ack.
 *   prepare per-role package summary (hash/size/schema/fences) + the
 *           sent/READY/FAIL/armed/clock matrix with per-unit Retry
 *   start   per-role start-mission pickers, arm exemptions, fleet-clock
 *           quality + countdown, typed confirm before START; the P4F-06
 *           launch-authorization cards sit here too (one per unit whose
 *           role package carries a launch envelope)
 *   run     every unit answered 'started' — the workspace jumps to Run
 *
 * ABORT is always visible (P4A-09): it sends {a:"abort"} to the run's
 * units and returns the wizard to Bind, keeping the binding draft.
 */
import React from 'react';

import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { js_opVerify } from '../../../js/plan/js_opVerify.js';
import { js_fleetClock } from '../../../js/fleet/js_fleetClock.js';
import * as js_session from '../../../js/state/session.js';
import { js_andruavAuth } from '../../../js/protocol/auth/js_andruav_auth.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import { fn_roleCountRange } from '../../../js/core/mission/deploy/binding';
import {
    fn_checkInputBindings, fn_inputBindState,
} from '../../../js/core/mission/deploy/inputBindings';
import { fn_deriveRequirements } from '../../../js/core/mission/requirements/requirements';
import { fn_fleetFromVehicles } from '../../../js/core/mission/fleet/fleet';
import { fn_fitFleet } from '../../../js/core/mission/fleet/fit';
import {
    fn_deployNextStep, fn_deployBack, fn_deployGoto, fn_deployStepIndex,
    DEPLOY_STEPS,
} from '../../../js/core/mission/deploy/deployWizard';
import {
    fn_launchCard, fn_launchBadge, fn_launchValidityOptions,
    fn_launchDefaultValidity, fn_fmtGrantLeft,
} from '../../../js/core/mission/deploy/launchAuth';
import { fn_summarizeEnvelope } from '../../../js/core/mission/launch';
import { fn_capNsIcon } from '../../../js/shared/js_cap_icons.js';
import { fn_findingText } from '../../../js/shared/js_finding_text.js';
import '../../../js/plan/js_launchEnvelopeView.js';   // P4F-06 — the envelope map overlay
import i18n from '../../../js/i18n.js';
import '../../../css/planning/jsc_deploy_wizard.css';

const PHASE_BADGE = {
    pending: 'bg-secondary',
    sent: 'bg-info text-dark',
    ready: 'text-success',
    fail: 'bg-danger',
    starting: 'bg-info text-dark',
    started: 'bg-primary',
};

const STEP_LABEL = {
    bind: 'stepBind', verify: 'stepVerify', prepare: 'stepPrepare',
    start: 'stepStart', run: 'stepRun',
};

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opDeploy', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** MP-0507 — shared 'translation' keys (wind / m/s / dir exist in all locales). */
function fn_TT(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'translation', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** P4F-06 — fn_summarizeEnvelope's dotted keys -> flat opDeploy keys
 *  (i18next resolves '.' as a nested path). */
const C_SUM_KEY = {
    'launch.sum.missions': 'launchSumMissions',
    'launch.sum.sources': 'launchSumSources',
    'launch.sum.area': 'launchSumArea',
    'launch.sum.max_alt': 'launchSumMaxAlt',
    'launch.sum.max_range': 'launchSumMaxRange',
    'launch.sum.max_flight': 'launchSumMaxFlight',
    'launch.sum.min_bat': 'launchSumMinBat',
    'launch.sum.valid_for': 'launchSumValidFor',
    'launch.sum.max_launches': 'launchSumMaxLaunches',
    'launch.sum.speed': 'launchSumSpeed',
};

/** roster clock quality -> label ('—' when the unit never rosters). */
function fn_clockBadge(p_v) {
    const tq = p_v?.clockQuality;
    if (tq === undefined || tq === null) {
        return <span className="badge bg-secondary" data-role="clock-state">—</span>;
    }
    if (tq >= 2) return <span className="badge bg-success" data-role="clock-state">{fn_T('clockSynced', 'synced')}</span>;
    if (tq === 1) return <span className="badge bg-warning text-dark" data-role="clock-state">{fn_T('clockHoldover', 'holdover')}</span>;
    return <span className="badge bg-danger" data-role="clock-state">{fn_T('clockUnsynced', 'unsynced')}</span>;
}

/** capability namespace -> its shared bi glyph; unmapped ids show as text. */
function fn_reqIcon(p_ns) {
    const c_icon = fn_capNsIcon(p_ns);
    return c_icon !== undefined
        ? <i key={p_ns} className={`bi ${c_icon} me-1`} title={p_ns} />
        : <span key={p_ns} className="me-1">{p_ns}</span>;
}

/** arm-state cell of the deploy matrix. */
function fn_armBadge(p_u) {
    if (p_u.needsArm !== true) {
        return <span className="badge bg-secondary">{fn_T('armNa', 'n/a')}</span>;
    }
    if (p_u.armedStale === true) {
        return <span className="badge bg-warning text-dark">{fn_T('armedStale', 'armed? (stale)')}</span>;
    }
    return p_u.armed
        ? <span className="badge bg-danger">{fn_T('armed', 'armed')}</span>
        : <span className="badge bg-warning text-dark">{fn_T('disarmed', 'disarmed')}</span>;
}

/** why a unit does not need arming (static / sensor start / ground). */
function fn_exemptReason(p_op, p_role, p_vehicle) {
    const c_role = p_op?.roles?.[p_role];
    if (p_vehicle?.isStatic === true || c_role?.vehicle === 'static') {
        return fn_T('exemptStatic', 'static — no arming');
    }
    if (c_role?.start === 'ground' && c_role?.auto_launch === true) {
        return fn_T('exemptGround', 'ground start — auto-launch');
    }
    return fn_T('exemptSensor', 'sensor — no arming');
}

/** MP-0504 — one line of launch-grant state for the Quick fly confirm. */
function fn_quickLaunchText(p_view) {
    if (p_view === null || p_view === undefined) {
        return fn_T('quickFlyLaunchNone', 'no launch grant reported');
    }
    if (p_view.st === 'valid') {
        return fn_T('quickFlyLaunchValid', 'grant valid ({{left}} left)',
            { left: fn_fmtGrantLeft(p_view.leftS) });
    }
    if (p_view.st === 'rejected') return fn_T('quickFlyLaunchRejected', 'grant rejected');
    if (p_view.st === 'used') return fn_T('quickFlyLaunchUsed', 'grant used');
    if (p_view.st === 'void') return fn_T('quickFlyLaunchVoid', 'grant void');
    return fn_T('quickFlyLaunchNone', 'no launch grant reported');
}

export class ClssDeployWizard extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_startMissions: {},
            m_stepErrors: [],
            /** hovered bind-matrix cell {party, role} — drives the detail line. */
            m_hoverCell: null,
            /** P4F-06 — per-party authorize-card inputs {typed, validS, mapOn}. */
            m_launchForm: {},
            /** MR-E3 — the requirements page shows until the operator Next's
             *  past it; a different op document re-opens it. */
            m_reqSeen: false,
            /** MP-0507 — Verify-step wind inputs (strings; '' = unset). */
            m_windSpeed: '',
            m_windDir: '',
            /** MP-0504 — the Quick fly unit pick ('' = first eligible). */
            m_quickParty: '',
        };
        this.m_flag_mounted = false;
        this.m_opUnsub = null;
        this.m_tickTimer = null;
        this.m_prevStep = js_opStore.fn_getSnapshot()?.deploy?.step;
        this.m_prevOp = null;
        /** memo for the requirements page's derive+fit, keyed on (op, fleet sig). */
        this.m_reqCache = { op: undefined, fleetSig: undefined, data: null };
        /** MP-0504 — cached Quick fly preview {key, value} for fn_renderQuickFly. */
        this.m_quickPreview = null;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const me = this;
        // the op store repaints the wizard — the useOpStore snapshot read
        // in render() keeps the same field-granular trigger
        this.m_opUnsub = js_opStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.fn_repaint();
        });
        this.m_prevOp = js_opStore.fn_getSnapshot()?.op ?? null;
        // a GCS reload restores the persisted wizard record once the SAME
        // operation is loaded (fn_restore is op-hash gated — safe to nudge)
        js_opDeploy.fn_restore();
        // MP-0504 — a Map-panel 'Fly this on <unit>' pick that landed while
        // this pane was unmounted still preselects the Quick fly unit
        const c_pick = js_opDeploy.fn_consumeQuickFlyPick();
        if (typeof c_pick === 'string' && c_pick !== '') {
            this.setState({ m_quickParty: c_pick });
        }
        // AN-0229: units with no 1087 yet are asked for status, so an idle
        // unit (no package) shows its supervisor in the bind grid
        js_opDeploy.fn_probeSupervisors();
        // countdown/armed display tick — 1 s repaint while mounted
        this.m_tickTimer = setInterval(() => {
            js_opDeploy.fn_probeSupervisors();
            me.fn_repaint();
        }, 1000);
    }

    componentDidUpdate() {
        const c_snapshot = js_opStore.fn_getSnapshot();
        const c_op = c_snapshot?.op ?? null;
        const c_step = c_snapshot?.deploy?.step;

        // MR-E3 — loading/committing a different op re-opens the
        // requirements page (what the mission needs may have changed)
        if (c_op !== this.m_prevOp) {
            this.m_prevOp = c_op;
            if (this.state.m_reqSeen === true) {
                this.setState({ m_reqSeen: false });
            }
        }

        // every unit answered 'started' -> the wizard is at 'run' and the
        // workspace jumps to the Run tab (only on an observed transition —
        // a restored 'run' state does not yank the tab)
        if (this.m_prevStep !== 'run' && c_step === 'run') {
            if (typeof this.props.p_onSwitchTab === 'function') this.props.p_onSwitchTab('run');
        }
        this.m_prevStep = c_step;
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_opUnsub !== null) {
            this.m_opUnsub();
            this.m_opUnsub = null;
        }
        if (this.m_tickTimer !== null) {
            clearInterval(this.m_tickTimer);
            this.m_tickTimer = null;
        }
    }

    fn_repaint() {
        if (this.m_flag_mounted === false) return;
        this.setState(prevState => ({ m_update: prevState.m_update + 1 }));
    }

    /* ------------------------------- handlers ------------------------------- */

    fn_onToggle(p_role, p_party) {
        js_opDeploy.fn_toggleBound(p_role, p_party);
    }

    /** MR-B3 — record a bind-time input pick on the deploy record. */
    fn_onInput(p_name, p_value) {
        const c_deploy = js_opStore.fn_getSnapshot()?.deploy;
        const c_next = { ...(c_deploy?.inputs ?? {}) };
        if (p_value === '') delete c_next[p_name];
        else c_next[p_name] = p_value;
        // the run identity depends on the inputs: refresh opHash in the same patch
        const c_op = js_opStore.fn_getSnapshot()?.op;
        const c_patch = { inputs: c_next };
        if (c_op) {
            const c_h = js_opDeploy.fn_safeOpHash(c_op, c_next);
            if (c_h !== '') c_patch.opHash = c_h;
        }
        js_opDeploy.fn_setDeploy(c_patch);
    }

    fn_onBack() {
        const c_deploy = js_opStore.fn_getSnapshot()?.deploy;
        js_opDeploy.fn_setDeploy(fn_deployBack(c_deploy));
    }

    fn_onGoto(p_step) {
        // only steps already visited may be jumped to (the pure goto clamps)
        const c_deploy = js_opStore.fn_getSnapshot()?.deploy;
        js_opDeploy.fn_setDeploy(fn_deployGoto(c_deploy, p_step));
    }

    /**
     * Next = the wizard's forward edge. verify -> prepare is the moment
     * PREPARE goes out (fn_prepare re-verifies + compiles + sends); a
     * failed send attempt keeps the wizard on verify with the errors.
     */
    fn_onNext() {
        const c_state = js_opStore.fn_getSnapshot();
        const c_op = c_state?.op;
        const c_deploy = c_state?.deploy;
        const c_gates = js_opDeploy.fn_gates();
        const c_vehicles = js_opDeploy.fn_vehicles();
        const c_inputsOk = (c_op !== null && c_op !== undefined)
            ? fn_inputBindState(c_op, c_deploy.binding, c_deploy.inputs, c_vehicles)
                .every((s) => s.bound && !s.invalid)
            : true;

        this.setState({ m_stepErrors: [] });
        if (c_deploy.step === 'bind' && !this.state.m_reqSeen && c_op !== null && c_op !== undefined) {
            // MR-E3 — requirements page acknowledged: show the matrix
            this.setState({ m_reqSeen: true });
            return;
        }
        if (c_deploy.step === 'bind') {
            // MR-B3 — deploy stays blocked until every input is bound
            if (!c_gates.bindingOk || !c_inputsOk) return;
            // entering verify: full re-verify + the dynamic Worker run
            // against THIS binding (deploy = the full 20 anchors)
            js_opVerify.fn_verifyNow(c_deploy.binding);
            js_opVerify.fn_checkTemplates({ binding: c_deploy.binding, anchors: 20 });
            js_opDeploy.fn_setDeploy({ step: 'verify' });
            return;
        }
        if (c_deploy.step === 'verify') {
            if (!c_gates.verifyOk) return;
            const c_res = js_opDeploy.fn_prepare();
            if (c_res.ok !== true) {
                this.setState({ m_stepErrors: c_res.errors ?? [{ path: '', message: 'PREPARE failed' }] });
            }
            return;
        }
        if (c_deploy.step === 'prepare' && c_gates.allReady) {
            js_opDeploy.fn_setDeploy({ step: 'start' });
        }
    }

    fn_onReverify() {
        const c_deploy = js_opStore.fn_getSnapshot()?.deploy;
        js_opVerify.fn_verifyNow(c_deploy.binding);
        js_opVerify.fn_checkTemplates({ binding: c_deploy.binding, anchors: 20 });
        this.fn_repaint();
    }

    /**
     * MP-0507 — the Verify step's wind fields: speed m/s (empty = still
     * air) and an optional direction in degrees (empty = worst case,
     * full headwind on every leg). The value lives on js_opVerify so
     * fn_buildCtx carries it into every verify — including the deploy
     * gate — without touching the operation or its hash.
     */
    fn_onWindSpeed(p_v) {
        this.setState({ m_windSpeed: p_v });
        this.fn_applyWind(p_v, this.state.m_windDir);
    }

    fn_onWindDir(p_v) {
        this.setState({ m_windDir: p_v });
        this.fn_applyWind(this.state.m_windSpeed, p_v);
    }

    fn_applyWind(p_speed, p_dir) {
        const c_speed = parseFloat(p_speed);
        const c_deploy = js_opStore.fn_getSnapshot()?.deploy;
        let c_wind = null;
        if (Number.isFinite(c_speed) && c_speed > 0) {
            c_wind = { speed_mps: c_speed };
            const c_dir = parseFloat(p_dir);
            if (Number.isFinite(c_dir)) c_wind.from_deg = c_dir;
        }
        js_opVerify.fn_setWind(c_wind);
        js_opVerify.fn_verifyNow(c_deploy?.binding);
        this.fn_repaint();
    }

    /**
     * MP-0310 (AIM-D4b) — jump the workspace to the Map tab: a PLC
     * place finding is fixed in the places panel (draw/bind the place,
     * then Re-verify here).
     */
    fn_onGotoMap() {
        if (typeof this.props.p_onSwitchTab === 'function') this.props.p_onSwitchTab('map');
    }

    fn_onStart() {
        const me = this;
        const c_fc = js_fleetClock.fn_nowFleet();
        const c_unsynced = c_fc.tq === 0;
        const c_sessionNow = js_opDeploy.fn_session();
        let c_lines = (c_sessionNow === null) ? ''
            : '\n' + c_sessionNow.fn_units().map((u) => `${u.role}: ${u.party}`).join('\n');
        // P4F-06 — the START confirmation lists each launch-capable
        // unit's grant so a missing/expired authorization is on screen
        for (const u of js_opDeploy.fn_launchUnits()) {
            const c_view = js_opDeploy.fn_launchView(u.party);
            const c_txt = (c_view !== null && c_view.st === 'valid')
                ? fn_T('launchGrantValid', 'grant valid ({{left}} left)',
                    { left: fn_fmtGrantLeft(c_view.leftS) })
                : fn_T('launchGrantNone', 'no launch grant — the unit waits for a live approval');
            c_lines += `\n${u.party}: ${c_txt}`;
        }
        fn_do_modal_confirmation(
            fn_T('confirmStartTitle', 'Start fleet'),
            fn_T('confirmStartBody', 'Start the fleet run now? (t_start = now_fleet + 5 s)')
                + c_lines
                + (c_unsynced ? `\n${fn_T('tq0Warn', 'WARNING: no fleet time — units start on their own clocks')}` : ''),
            (p_ok) => {
                if (p_ok !== true) return;
                const c_res = js_opDeploy.fn_sendStart(me.state.m_startMissions);
                if (c_res.ok !== true) me.setState({ m_stepErrors: [{ path: '', message: c_res.error ?? 'start failed' }] });
            },
            fn_T('confirmStartBtn', 'Start'));
    }

    fn_onAbort() {
        fn_do_modal_confirmation(
            fn_T('confirmAbortTitle', 'Abort fleet deploy'),
            fn_T('confirmAbortBody', 'Abort the deploy on every bound vehicle?'),
            (p_ok) => { if (p_ok === true) js_opDeploy.fn_abortWizard('operator'); },
            fn_T('confirmAbortBtn', 'Abort'));
    }

    /* ABORT is blocked outside RUNNING/PAUSED, but the wizard still needs
     * its way out (cancel a prepared fleet, leave a finished run, clear a
     * binding) - the same reset, labelled as what it does */
    fn_onCancel() {
        fn_do_modal_confirmation(
            fn_T('confirmCancelTitle', 'Cancel fleet deploy'),
            fn_T('confirmCancelBody', 'Reset the deploy and unload any prepared package from the bound vehicles? The flight controllers keep their missions.'),
            (p_ok) => { if (p_ok === true) js_opDeploy.fn_abortWizard('operator'); },
            fn_T('confirmCancelBtn', 'Cancel deploy'));
    }

    /**
     * The live objects an Arm control needs. js_session is mocked partial in
     * several wizard tests, so every accessor is feature-checked here.
     */
    fn_armTarget(p_party) {
        const c_list = (typeof js_session.fn_getAndruavUnitList === 'function')
            ? js_session.fn_getAndruavUnitList() : null;
        const c_unit = (c_list !== null && c_list !== undefined && typeof c_list.fn_getUnit === 'function')
            ? c_list.fn_getUnit(p_party) : null;
        const c_facade = (typeof js_session.fn_getAndruavFacade === 'function')
            ? js_session.fn_getAndruavFacade() : null;
        const c_permitted = js_andruavAuth.fn_do_canControl() === true;
        return {
            unit: c_unit,
            facade: c_facade,
            permitted: c_permitted,
            enabled: c_permitted === true
                && c_unit !== null && c_unit !== undefined
                && c_facade !== null && c_facade !== undefined,
        };
    }

    fn_armTitle(p_target) {
        if (p_target.permitted !== true) return fn_T('armNoPermission', 'no arm permission');
        if (p_target.unit === null || p_target.unit === undefined) return fn_T('armNoUnit', 'unit is not available');
        if (p_target.facade === null || p_target.facade === undefined) return fn_T('armNoConnection', 'not connected');
        return fn_T('armTip', 'arm this unit');
    }

    /** Arm one deploy-matrix unit through the flight-control panel's command path. */
    fn_onArm(p_party) {
        const c_target = this.fn_armTarget(p_party);
        if (c_target.enabled !== true) return;
        const c_name = c_target.unit.m_unitName || p_party;
        fn_do_modal_confirmation(
            fn_T('confirmArmTitle', 'Arm {{name}}', { name: c_name }),
            fn_T('confirmArmBody', 'Arm the motors on {{name}}?', { name: c_name }),
            (p_ok) => {
                if (p_ok !== true) return;
                c_target.facade.API_do_Arm(c_target.unit, true, false);
            },
            fn_T('arm', 'Arm'),
            'bg-danger txt-theme-aware');
    }

    /** Arm every deploy-matrix unit that still needs it, after one confirmation. */
    fn_onArmAll(p_parties) {
        const c_targets = (p_parties ?? [])
            .map((party) => ({ party, ...this.fn_armTarget(party) }))
            .filter((target) => target.enabled === true);
        if (c_targets.length === 0) return;
        const c_names = c_targets.map((target) => target.unit.m_unitName || target.party).join(', ');
        fn_do_modal_confirmation(
            fn_T('confirmArmAllTitle', 'Arm fleet units'),
            fn_T('confirmArmAllBody', 'Arm the motors on these units: {{names}}?', { names: c_names }),
            (p_ok) => {
                if (p_ok !== true) return;
                for (const target of c_targets) {
                    target.facade.API_do_Arm(target.unit, true, false);
                }
            },
            fn_T('armAll', 'Arm all'),
            'bg-danger txt-theme-aware');
    }

    fn_renderArmControl(p_u) {
        if (p_u.needsArm !== true || p_u.armed === true) return null;
        const c_target = this.fn_armTarget(p_u.party);
        return (
            <button type="button"
                className="btn btn-outline-warning btn-sm py-0 ms-1"
                data-role="matrix-arm" data-party={p_u.party}
                disabled={c_target.enabled !== true}
                title={this.fn_armTitle(c_target)}
                onClick={() => this.fn_onArm(p_u.party)}>
                {fn_T('arm', 'Arm')}
            </button>
        );
    }

    fn_renderArmAll(c_session) {
        const c_pending = c_session.fn_units().filter((u) => u.needsArm === true && u.armed !== true);
        if (c_pending.length === 0) return null;
        const c_targets = c_pending.map((u) => ({ party: u.party, ...this.fn_armTarget(u.party) }));
        const c_enabled = c_targets.every((target) => target.enabled === true);
        const c_title = c_targets.some((target) => target.permitted !== true)
            ? fn_T('armNoPermission', 'no arm permission')
            : c_enabled === true
                ? fn_T('armAllTip', 'arm every unit that needs it')
                : fn_T('armAllUnavailable', 'a unit is not available');
        return (
            <button type="button"
                className="btn btn-outline-warning btn-sm py-0 ms-2"
                data-role="matrix-arm-all"
                disabled={c_enabled !== true}
                title={c_title}
                onClick={() => this.fn_onArmAll(c_pending.map((u) => u.party))}>
                {fn_T('armAll', 'Arm all')} ({c_pending.length})
            </button>
        );
    }

    /* ------------------------------- sections ------------------------------- */

    /**
     * MR-E3 — the requirements page: the derived de.requirements/1
     * sheet against the live fleet snapshot (fn_fitFleet — the same
     * matching rules the bind matrix runs). The operator sees what the
     * mission needs, why, and which roles the online units already
     * satisfy, before binding anything.
     */
    fn_renderReq(c_op, c_vehicles, c_reqData) {
        if (c_reqData === null) return null;
        const c_sheet = c_reqData.sheet;
        const c_fit = c_reqData.fit;
        const c_roleNames = Object.keys(c_sheet.roles);
        const c_places = Object.keys(c_sheet.places ?? {});
        const c_duties = c_sheet.operator_duties ?? [];
        return (
            <div data-role="step-req">
                <div className="d-flex align-items-center mb-2">
                    <strong>{fn_T('reqTitle', 'Mission requirements')}</strong>
                    <span className="ms-2 small text-secondary">
                        {fn_T('reqTip', 'what the mission needs and why — before choosing units')}
                    </span>
                </div>
                <div className="table-responsive">
                    <table className="bind-grid" data-role="req-roles">
                        <thead>
                            <tr>
                                <th className="bind-corner"></th>
                                <th>{fn_T('metaRequired', 'required')}</th>
                                <th>{fn_T('metaVehicle', 'vehicle')}</th>
                                <th>{fn_T('requires', 'requires')}</th>
                                <th>{fn_T('reqFit', 'fleet')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {c_roleNames.map((c_roleName) => {
                                const c_role = c_sheet.roles[c_roleName];
                                const c_roleFit = c_fit.roles[c_roleName];
                                const c_caps = (c_role?.capabilities ?? [])
                                    .filter((cap) => cap.because.some((b) => b.what !== 'declared in role.requires'));
                                const c_bad = (c_roleFit?.reasons ?? []).filter((r) => !r.ok);
                                return (
                                    <tr key={c_roleName} data-role="req-role" data-role-name={c_roleName}>
                                        <td className="bind-unit-name">{c_roleName}</td>
                                        <td>{c_role.count.min === c_role.count.max
                                            ? c_role.count.min : `${c_role.count.min}-${c_role.count.max}`}</td>
                                        <td>{c_role.vehicle}</td>
                                        <td>{c_caps.length === 0 ? '—' : c_caps.map((cap) => fn_reqIcon(cap.ns))}</td>
                                        <td>
                                            {c_roleFit?.fit === true
                                                ? <span className="badge bg-success" data-role="req-fit">
                                                    {fn_T('reqFitOk', 'fits the fleet')}
                                                    {c_roleFit.units.length > 0 ? ` — ${c_roleFit.units.join(', ')}` : ''}
                                                </span>
                                                : <span className="badge bg-warning text-dark" data-role="req-fit"
                                                    title={c_bad.map((r) => r.text).join('\n')}>
                                                    {c_vehicles.length === 0
                                                        ? fn_T('reqNoUnits', 'no units online')
                                                        : fn_T('reqFitBad', 'not satisfied')}
                                                </span>}
                                            {c_bad.length > 0 && (
                                                <div className="small text-warning">
                                                    {c_bad.map((r, i) => <div key={i}>{r.text}</div>)}
                                                </div>)}
                                        </td>
                                    </tr>);
                            })}
                            {c_roleNames.length === 0 && (
                                <tr><td colSpan={5} className="text-muted">{fn_T('reqNoRoles', 'the operation declares no roles')}</td></tr>)}
                        </tbody>
                    </table>
                </div>
                {c_places.length > 0 && (
                    <div className="mt-2 small" data-role="req-places">
                        <i className="bi bi-geo-alt me-1" />{fn_T('reqPlaces', 'places to draw')}: {c_places.join(', ')}
                    </div>)}
                {c_duties.length > 0 && (
                    <div className="mt-1 small" data-role="req-duties">
                        <i className="bi bi-person-check me-1" />{fn_T('reqDuties', 'operator duties')}: {c_duties.map((d) => d.why).join(' · ')}
                    </div>)}
            </div>
        );
    }

    /* ------------------------------- quick fly (MP-0504) ------------------------------- */

    /** the Map panel's 'Fly this on <unit>' pick: preselect + stay on Deploy. */
    fn_consumeQuickPick() {
        const c_party = js_opDeploy.fn_consumeQuickFlyPick();
        if (c_party === null || c_party === undefined) return;
        this.setState({ m_quickParty: c_party });
        if (typeof this.props.p_onSwitchTab === 'function') this.props.p_onSwitchTab('deploy');
    }

    fn_onQuickParty(p_party) {
        this.setState({ m_quickParty: p_party });
    }

    /** the live Quick fly state line — visible on every deploy step. */
    fn_renderQuickStatus() {
        const c_qs = js_opDeploy.fn_quickFlyState();
        if (c_qs === null || c_qs === undefined) return null;
        const c_name = js_opDeploy.fn_vehicleByParty(c_qs.party)?.name ?? c_qs.party;
        const c_text = c_qs.phase === 'failed'
            ? fn_T('quickFlyFailed', 'Quick fly failed: {{reason}}', { reason: c_qs.reason ?? '' })
            : fn_T('quickFlyPhase', 'Quick fly: {{name}} — {{phase}}',
                { name: c_name, phase: c_qs.phase });
        return (
            <div className={`alert py-1 small ${c_qs.phase === 'failed' ? 'alert-danger' : 'alert-info'}`}
                data-role="quick-fly-status" data-phase={c_qs.phase}>
                {c_text}
            </div>);
    }

    fn_renderQuickFly(c_vehicles) {
        const me = this;
        const c_options = (c_vehicles ?? [])
            .map((v) => ({ v, plan: js_opDeploy.fn_quickFlyPlan(v.party) }))
            .filter((o) => o.plan.eligible === true);
        if (c_options.length === 0) {
            return (
                <div className="quick-fly mb-2" data-role="quick-fly">
                    <span className="small text-secondary" data-role="quick-fly-none">
                        {fn_T('quickFlyNone', 'No unit can fly this operation alone.')}
                    </span>
                </div>);
        }
        let c_party = c_options.find((o) => o.v.party === me.state.m_quickParty)?.v.party;
        if (c_party === undefined) c_party = c_options[0].v.party;
        // the preview runs the verifier — cache it per (pick, fleet, findings)
        // so the 1 s repaint does not recompute it every tick
        const c_key = `${c_party}|${JSON.stringify(c_options)}` +
            `|${js_opVerify.m_sig ?? ''}|${js_opVerify.fn_dynRunning()}` +
            `|${js_opVerify.m_dyn?.sig ?? ''}|${js_opVerify.m_dyn?.anchors ?? ''}` +
            `|${JSON.stringify(js_opVerify.m_wind ?? null)}`;
        if (this.m_quickPreview?.key !== c_key) {
            this.m_quickPreview = { key: c_key, value: js_opDeploy.fn_quickFlyPreview(c_party) };
        }
        const c_preview = this.m_quickPreview.value;
        const c_qs = js_opDeploy.fn_quickFlyState();
        const c_busy = c_qs !== null && c_qs !== undefined && c_qs.phase !== 'failed';
        const c_can = c_preview.plan.eligible === true
            && c_preview.errors.length === 0 && c_busy !== true;
        return (
            <div className="quick-fly mb-2" data-role="quick-fly">
                <div className="d-flex align-items-center gap-2 flex-wrap">
                    <strong>{fn_T('quickFlyTitle', 'Quick fly')}</strong>
                    <select className="form-select form-select-sm w-auto py-0"
                        data-role="quick-fly-unit" value={c_party}
                        onChange={(e) => me.fn_onQuickParty(e.target.value)}>
                        {c_options.map((o) => (
                            <option key={o.v.party} value={o.v.party}>
                                {o.v.name} — {o.plan.role}
                            </option>))}
                    </select>
                    <button type="button" className="btn btn-outline-danger btn-sm py-0"
                        data-role="quick-fly-btn" disabled={!c_can}
                        onClick={() => me.fn_onQuickFly(c_party)}>
                        {fn_T('quickFlyBtn', 'Fly')}
                    </button>
                </div>
                {c_preview.errors.length > 0 && (
                    <div className="small text-danger mt-1" data-role="quick-fly-errors">
                        {c_preview.errors.map((e, i) => <div key={i}>{e.message}</div>)}
                    </div>)}
                {c_preview.warnings.length > 0 && (
                    <div className="small text-warning mt-1" data-role="quick-fly-warnings">
                        {fn_T('quickFlyWarnings', '{{n}} warning(s) will be acknowledged.',
                            { n: c_preview.warnings.length })}
                    </div>)}
            </div>);
    }

    /** one confirmation, then js_opDeploy runs bind→verify→prepare→arm→start. */
    fn_onQuickFly(p_party) {
        const me = this;
        const c_preview = js_opDeploy.fn_quickFlyPreview(p_party);
        if (c_preview.errors.length > 0 || c_preview.plan.eligible !== true) {
            this.setState({ m_stepErrors: c_preview.errors.length > 0
                ? c_preview.errors
                : [{ path: 'quickFly', message: 'no eligible unit' }] });
            return;
        }
        const c_name = c_preview.vehicle?.name ?? p_party;
        let c_lines = '';
        c_lines += `\n${fn_T('quickFlyUnit', 'Unit')}: ${c_name} (${p_party})`;
        c_lines += `\n${fn_T('quickFlyRole', 'Role')}: ${c_preview.plan.role}`;
        if (c_preview.plan.startMission !== undefined && c_preview.plan.startMission !== '') {
            c_lines += `\n${fn_T('quickFlyStart', 'Start mission')}: ${c_preview.plan.startMission}`;
        }
        if (c_preview.launch !== null && c_preview.launch !== undefined) {
            c_lines += `\n${fn_T('quickFlyLaunch', 'Launch grant')}: ${fn_quickLaunchText(c_preview.launch)}`;
        }
        for (const f of c_preview.warnings) {
            c_lines += `\n${fn_T('quickFlyWarning', 'Warning')}: ${f.rule} — ${fn_findingText(f)}`;
        }
        c_lines += c_preview.needsArm === true
            ? `\n${fn_T('quickFlyArm', 'This arms the motors of {{name}}.', { name: c_name })}`
            : `\n${fn_T('quickFlyNoArm', 'This does not arm {{name}}.', { name: c_name })}`;
        fn_do_modal_confirmation(
            fn_T('quickFlyConfirmTitle', 'Quick fly'),
            fn_T('quickFlyConfirmBody', 'Fly this operation on {{name}}?', { name: c_name })
                + c_lines,
            (p_ok) => {
                if (p_ok !== true) return;
                const c_res = js_opDeploy.fn_quickFly(p_party, c_preview.warnings);
                me.setState({ m_stepErrors: c_res.ok === true ? []
                    : (c_res.errors ?? [{ path: '', message: 'quick fly failed' }]) });
            },
            fn_T('quickFlyConfirmBtn', 'Fly'),
            c_preview.needsArm === true ? 'bg-danger txt-theme-aware' : 'bg-primary txt-theme-aware');
    }

    fn_renderBind(c_op, c_deploy, c_vehicles, c_check, c_inputStates, c_inputsErrors) {
        const me = this;
        const m_hoverCell = this.state.m_hoverCell;
        const c_roles = Object.keys(c_op?.roles ?? {});
        const c_partyRole = js_opDeploy.fn_partyRole();
        // alphabetical — binding must not reshuffle the row order
        const c_sorted = [...c_vehicles].sort((a, b) => a.name.localeCompare(b.name));
        const c_anyFences = c_roles.some((r) => js_opDeploy.fn_fenceCount(r, null) > 0);
        const c_hoverV = m_hoverCell === null ? null
            : c_vehicles.find((u) => u.party === m_hoverCell.party);
        const c_hoverBoundHere = c_hoverV !== null && c_hoverV !== undefined
            && (c_deploy.binding[m_hoverCell.role] ?? []).includes(c_hoverV.party);
        const c_hoverReasons = (c_hoverV === null || c_hoverV === undefined) ? []
            : (js_opDeploy.fn_fit(m_hoverCell.role, c_hoverV).reasons ?? [])
                .filter((r) => !r.ok);

        const fn_cell = (v, roleName) => {
            const c_fit = js_opDeploy.fn_fit(roleName, v);
            const c_boundHere = (c_deploy.binding[roleName] ?? []).includes(v.party);
            const c_bad = (c_fit.reasons ?? []).filter((r) => !r.ok && r.code !== 'bound');
            const c_other = (c_fit.reasons ?? []).filter((r) => !r.ok);
            const c_title = c_boundHere
                ? fn_T('boundHereTip', 'bound here — click to unbind')
                : c_other.length === 0
                    ? fn_T('fitTip', 'fits — click to bind')
                    : c_other.map((r) => r.text).join(' · ');
            return (
                <td key={roleName}
                    className={`bind-cell ${c_boundHere ? 'bind-cell-bound' : (c_bad.length === 0 ? 'bind-cell-fit' : 'bind-cell-block')}`}
                    title={c_title}
                    data-role="bind-cell" data-party={v.party} data-role-name={roleName}
                    role="button" tabIndex={0}
                    onClick={() => me.fn_onToggle(roleName, v.party)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            me.fn_onToggle(roleName, v.party);
                        }
                    }}
                    onMouseEnter={() => me.setState({ m_hoverCell: { party: v.party, role: roleName } })}
                    onMouseLeave={() => me.setState({ m_hoverCell: null })}>
                    {c_boundHere
                        ? <i className="bi bi-check-circle-fill" />
                        : c_bad.length === 0
                            ? <i className="bi bi-circle" />
                            : <span><i className="bi bi-dash" /> {c_bad.map((r, i) => (
                                <i key={i} className={`bi ${(r.ns !== undefined ? fn_capNsIcon(r.ns) : undefined) ?? 'bi-x-circle'}`} />))}</span>}
                </td>
            );
        };

        return (
            <div data-role="step-bind">
                <div className="d-flex align-items-center mb-2">
                    <strong>{fn_T('bindTitle', 'Bind vehicles to roles')}</strong>
                    <button type="button" className="btn btn-outline-light btn-sm ms-auto"
                        data-role="deploy-suggest"
                        onClick={() => js_opDeploy.fn_suggest()}>
                        {fn_T('suggest', 'Suggest')}
                    </button>
                </div>
                {this.fn_renderQuickFly(c_vehicles)}
                <div className="table-responsive">
                    <table className="bind-grid">
                        <thead>
                            <tr>
                                <th className="bind-corner"></th>
                                {c_roles.map((r) => (
                                    <th key={r} data-role="bind-role" data-role-name={r}>{r}</th>))}
                            </tr>
                        </thead>
                        <tbody>
                            <tr className="bind-role-meta">
                                <td>{fn_T('metaRequired', 'required')}</td>
                                {c_roles.map((r) => {
                                    const c_range = fn_roleCountRange(c_op.roles[r]?.count);
                                    return <td key={r}>{c_range.min === c_range.max ? c_range.min : `${c_range.min}-${c_range.max}`}</td>;
                                })}
                            </tr>
                            <tr className="bind-role-meta">
                                <td>{fn_T('metaBound', 'bound')}</td>
                                {c_roles.map((r) => {
                                    const c_range = fn_roleCountRange(c_op.roles[r]?.count);
                                    const n = (c_deploy.binding[r] ?? []).length;
                                    const c_ok = n >= c_range.min && n <= c_range.max;
                                    return (
                                        <td key={r} className={c_ok ? 'text-success' : 'text-danger'}
                                            data-role="bind-count" data-role-name={r}>
                                            {n} {c_ok && <i className="bi bi-check" />}
                                        </td>);
                                })}
                            </tr>
                            <tr className="bind-role-meta">
                                <td>{fn_T('requires', 'requires')}</td>
                                {c_roles.map((r) => {
                                    const c_req = c_op.roles[r]?.requires ?? [];
                                    return <td key={r}>{c_req.length === 0 ? '—' : c_req.map(fn_reqIcon)}</td>;
                                })}
                            </tr>
                            <tr className="bind-role-meta">
                                <td>{fn_T('metaVehicle', 'vehicle')}</td>
                                {c_roles.map((r) => (
                                    <td key={r}>{c_op.roles[r]?.vehicle ?? fn_T('bindAny', 'any')}</td>))}
                            </tr>
                            {c_anyFences && (
                                <tr className="bind-role-meta">
                                    <td>{fn_T('metaFences', 'fences')}</td>
                                    {c_roles.map((r) => {
                                        const n = js_opDeploy.fn_fenceCount(r, null);
                                        return <td key={r}>{n > 0 ? n : '—'}</td>;
                                    })}
                                </tr>)}
                            <tr className="bind-role-meta bind-units-sep">
                                <td>{fn_T('metaStart', 'start')}</td>
                                {c_roles.map((r) => (
                                    <td key={r}>{c_op.roles[r]?.start === 'ground' ? fn_T('groundTag', 'ground start') : '—'}</td>))}
                            </tr>
                            {c_sorted.length === 0 && (
                                <tr><td colSpan={c_roles.length + 1} className="text-muted">
                                    {fn_T('noUnits', 'no online units')}</td></tr>)}
                            {c_sorted.map((v) => (
                                <tr key={v.party}>
                                    <td className={`bind-unit-name ${c_partyRole[v.party] !== undefined ? 'bind-unit-bound' : ''}`}
                                        data-party={v.party}>
                                        {v.name}
                                        <span className="bind-unit-meta ms-2">
                                            {v.hasSupervisor !== true && (
                                                <i className="bi bi-exclamation-octagon text-danger me-1"
                                                    data-role="no-supervisor"
                                                    title={fn_T('noSupervisorTip', 'no supervisor — cannot hold a deploy package')} />)}
                                            {v.deVersion !== undefined && (
                                                <span className="badge bg-secondary me-1">{v.deVersion}</span>)}
                                            {v.isStatic === true ? fn_T('vehicleStatic', 'static') : (v.vehicleClass ?? '?')}
                                            {' '}
                                            {v.pkgSchemas === undefined
                                                ? <i className="bi bi-question-circle" title={fn_T('pkgSchemaTip', 'package schemas the unit accepts')} />
                                                : <i className="bi bi-box-seam" title={`pkg ${v.pkgSchemas.join('/')}`} />}
                                        </span>
                                    </td>
                                    {c_roles.map((r) => fn_cell(v, r))}
                                </tr>))}
                        </tbody>
                    </table>
                </div>
                <div className="mt-2 small text-secondary" data-role="bind-detail">
                    {c_hoverV === null || c_hoverV === undefined
                        ? fn_T('bindHint', 'click a cell to bind; a unit serves one role')
                        : <>{c_hoverV.name} → {m_hoverCell.role}:{' '}
                            {c_hoverBoundHere
                                ? fn_T('boundHere', 'bound')
                                : c_hoverReasons.length === 0
                                    ? fn_T('fitOk', 'fits')
                                    : <span className="text-warning">{c_hoverReasons.map((r) => r.text).join(', ')}</span>}</>}
                </div>
                <div className="bind-unit-meta mt-2" data-role="bind-legend">
                    <i className="bi bi-check-circle-fill bind-cell-bound" /> {fn_T('lgBound', 'bound')}
                    {' · '}<i className="bi bi-circle bind-cell-fit" /> {fn_T('lgFit', 'fits — click to bind')}
                    {' · '}<i className="bi bi-dash bind-cell-block" /> {fn_T('lgBlock', 'blocked + missing cap icons')}
                    {' · '}<i className="bi bi-exclamation-octagon text-danger" /> {fn_T('noSupervisor', 'no supervisor')}
                </div>
                {c_inputStates.length > 0 && (
                    <div className="mt-2" data-role="bind-inputs">
                        <div className="small text-secondary mb-1">
                            {fn_T('bindInputs', 'Unit-specific values the mission needs')}
                        </div>
                        {c_inputStates.map((s) => (
                            <div key={s.name} className="d-flex align-items-center mb-1"
                                data-role="bind-input" data-input={s.name}>
                                <span className="me-2">{s.name}
                                    <span className="text-secondary ms-1">({s.decl.role})</span></span>
                                <select className="form-select form-select-sm w-auto"
                                    data-role="bind-input-select"
                                    value={s.value ?? ''}
                                    onChange={(e) => me.fn_onInput(s.name, e.target.value)}>
                                    <option value="">
                                        {s.party === undefined
                                            ? fn_T('inputNoUnit', '— bind a unit first —')
                                            : fn_T('inputPick', '— pick —')}
                                    </option>
                                    {(s.candidates ?? []).map((k) => (
                                        <option key={k} value={k}>{k}</option>))}
                                    {s.bound && !(s.candidates ?? []).includes(s.value) && (
                                        <option value={s.value}>{s.value}</option>)}
                                </select>
                                <span className="small text-secondary ms-2">{s.decl.why ?? ''}</span>
                                {s.invalid && (
                                    <span className="small text-danger ms-2">
                                        {fn_T('inputBad', 'not on this unit')}
                                    </span>)}
                            </div>))}
                    </div>)}
                {c_check.errors.length > 0 && (
                    <div className="alert alert-danger py-1 small" data-role="bind-errors">
                        {c_check.errors.map((e, i) => (
                            <div key={i}>{e.path}: {e.message}</div>))}
                    </div>)}
                {c_inputsErrors.length > 0 && (
                    <div className="alert alert-danger py-1 small" data-role="bind-input-errors">
                        {c_inputsErrors.map((e, i) => (
                            <div key={i}>{e.path}: {e.message}</div>))}
                    </div>)}
            </div>
        );
    }

    fn_renderVerify(c_errors, c_warnings, c_infos, c_findings, c_dynRunning) {
        const me = this;
        return (
            <div data-role="step-verify">
                <div className="d-flex align-items-center mb-2">
                    <strong>{fn_T('verifyTitle', 'Verify')}</strong>
                    <button type="button" className="btn btn-outline-light btn-sm ms-auto"
                        data-role="reverify" disabled={c_dynRunning}
                        onClick={() => me.fn_onReverify()}>
                        {c_dynRunning
                            ? fn_T('dynRunning', 'checking templates…')
                            : fn_T('reverify', 'Re-verify')}
                    </button>
                </div>
                <div className="d-flex align-items-center gap-2 mb-2" data-role="verify-wind">
                    <span className="small text-muted">{fn_TT('wind', 'Wind')}</span>
                    <input type="number" className="form-control form-control-sm" style={{ width: '4.5em' }}
                        data-role="wind-speed" min="0" step="0.1" inputMode="decimal"
                        value={this.state.m_windSpeed} placeholder="0"
                        onChange={(e) => me.fn_onWindSpeed(e.target.value)} />
                    <span className="small text-muted">{fn_TT('metersPerSecond', 'm/s')}</span>
                    <input type="number" className="form-control form-control-sm" style={{ width: '4.5em' }}
                        data-role="wind-dir" step="1" inputMode="numeric"
                        value={this.state.m_windDir} placeholder="°"
                        onChange={(e) => me.fn_onWindDir(e.target.value)} />
                    <span className="small text-muted">{fn_TT('direction', 'dir')}</span>
                </div>
                {c_errors.length > 0 && (
                    <div className="alert alert-danger py-1 small" data-role="verify-errors">
                        {c_errors.map((f, i) => (
                            <div key={i} className="d-flex align-items-center gap-1"
                                data-role="verify-error-row">
                                <span><span className="text-muted me-1">{f.rule}</span>{fn_findingText(f)}</span>
                                {f.rule === 'PLC-001' && (
                                    <button type="button"
                                        className="btn btn-outline-danger btn-sm py-0 border-0"
                                        data-role="verify-place-it"
                                        title={fn_T('verifyPlaceTip',
                                            'open the Map tab and draw or bind the place, then Re-verify')}
                                        onClick={() => me.fn_onGotoMap()}>
                                        {fn_T('verifyPlaceIt', 'place it')}</button>)}
                            </div>))}
                    </div>)}
                {c_warnings.length > 0 && (
                    <div className="alert alert-warning py-1 small" data-role="verify-warnings">
                        <div className="text-dark mb-1">
                            {fn_T('verifyAckTip', 'acknowledge each warning before deploy — the keys are stored with the package')}
                        </div>
                        <div className="verify-warnings-scroll">
                            {c_warnings.map((f, i) => (
                                <div key={i} className="d-flex align-items-center gap-1">
                                    <label className="form-check-label d-flex align-items-center gap-1 text-dark"
                                        data-role="verify-ack-row">
                                        <input type="checkbox" className="form-check-input mt-0"
                                            checked={js_opVerify.fn_isAcked(f)}
                                            onChange={(e) => js_opVerify.fn_setAck(f, e.target.checked)} />
                                        <span><span className="text-muted me-1">{f.rule}</span>{fn_findingText(f)}</span>
                                    </label>
                                    {f.rule === 'PLC-002' && (
                                        <button type="button"
                                            className="btn btn-outline-warning btn-sm py-0 border-0"
                                            data-role="verify-rebind-place"
                                            title={fn_T('verifyRebindTip',
                                                'open the Map tab and re-bind the moved place (an ack keeps the old position)')}
                                            onClick={() => me.fn_onGotoMap()}>
                                            {fn_T('verifyRebind', 'rebind on map')}</button>)}
                                </div>))}
                        </div>
                        <label className="form-check-label d-flex align-items-center gap-1 mt-1 text-dark"
                            data-role="verify-ack-all">
                            <input type="checkbox" className="form-check-input mt-0"
                                checked={c_warnings.every((f) => js_opVerify.fn_isAcked(f))}
                                ref={(el) => {
                                    if (el === null) return;
                                    const c_n = c_warnings.filter((f) => js_opVerify.fn_isAcked(f)).length;
                                    el.indeterminate = c_n > 0 && c_n < c_warnings.length;
                                }}
                                onChange={(e) => js_opVerify.fn_setAckAll(c_warnings, e.target.checked)} />
                            {fn_T('verifyAckAll', 'all')}
                        </label>
                    </div>)}
                {c_infos.length > 0 && (
                    <details className="small text-muted" data-role="verify-infos">
                        <summary>{fn_T('infos', 'info')} ({c_infos.length})</summary>
                        {c_infos.map((f, i) => (
                            <div key={i}><span className="me-1">{f.rule}</span>{fn_findingText(f)}</div>))}
                    </details>)}
                {c_findings.length === 0 && (
                    <div className="text-muted small">{fn_T('verifyClean', 'no findings')}</div>)}
            </div>
        );
    }

    fn_renderPackages(c_session) {
        const c_packages = c_session?.fn_data().packages ?? {};
        const c_keys = Object.keys(c_packages);
        if (c_keys.length === 0) return null;
        return (
            <div className="mb-2" data-role="pkg-summary">
                {c_keys.map((role) => {
                    const c_pkg = c_packages[role];
                    let c_schema = '';
                    try { c_schema = JSON.parse(c_pkg.pkg).schema ?? ''; } catch (e) { /* never */ }
                    return (
                        <div key={role} className="small" data-role="pkg-row" data-pkg-role={role}>
                            <span className="badge bg-secondary me-1">{role} → {c_pkg.vehicleClass}</span>
                            <span className="text-muted" data-role="pkg-hash">{c_pkg.hash.slice(0, 19)}…</span>
                            <span className="text-muted ms-2" data-role="pkg-size">{c_pkg.pkg.length} B</span>
                            <span className="text-muted ms-2" data-role="pkg-schema">{c_schema}</span>
                            <span className="text-muted ms-2" data-role="pkg-fences">
                                {fn_T('fencesTag', 'fences')} {js_opDeploy.fn_fenceCount(role, null)}</span>
                        </div>
                    );
                })}
            </div>
        );
    }

    fn_renderMatrix(c_session) {
        if (c_session === null) return null;
        return (
            <div className="mb-3" data-role="deploy-matrix">
                <div className="d-flex align-items-center">
                    <strong>{fn_T('matrix', 'Deploy matrix')}</strong>
                    {this.fn_renderArmAll(c_session)}
                </div>
                <table className="table table-sm table-dark mb-0 mt-1">
                    <thead>
                        <tr>
                            <th>{fn_T('colVehicle', 'vehicle')}</th>
                            <th>{fn_T('colRole', 'role')}</th>
                            <th title={fn_T('fencesTip', 'operation fences installed at PREPARE')}>{fn_T('colFences', 'fences')}</th>
                            <th>{fn_T('colState', 'state')}</th>
                            <th>{fn_T('colArmed', 'armed')}</th>
                            <th>{fn_T('colClock', 'clock')}</th>
                            <th>{fn_T('colDetail', 'detail')}</th><th></th>
                        </tr>
                    </thead>
                    <tbody>
                        {c_session.fn_units().map((u) => (
                            <tr key={u.party} data-role="matrix-row" data-party={u.party}>
                                <td>{u.party}</td>
                                <td><span className="badge bg-secondary">{u.role}</span></td>
                                <td><span className="badge bg-secondary" data-role="fence-count">
                                    {js_opDeploy.fn_fenceCount(u.role, u.party)}</span></td>
                                <td><span className={`badge ${PHASE_BADGE[u.phase] ?? 'bg-secondary'}`}
                                    data-role="matrix-phase">{u.phase}</span></td>
                                <td>{fn_armBadge(u)}{this.fn_renderArmControl(u)}</td>
                                <td>{fn_clockBadge(js_opDeploy.fn_vehicleByParty(u.party))}</td>
                                <td className="small">
                                    {u.phase === 'fail' && u.why === 'bad package'
                                        ? fn_T('tooOld', 'unit software too old')
                                        : (u.why ?? '')}</td>
                                <td>
                                    {(u.phase === 'fail' || u.phase === 'pending') && (
                                        <button type="button"
                                            className="btn btn-outline-light btn-sm py-0"
                                            data-role="matrix-retry"
                                            onClick={() => js_opDeploy.fn_retry(u.party)}>
                                            {fn_T('retry', 'Retry')}
                                        </button>)}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        );
    }

    fn_renderPrepare(c_session, c_gates) {
        const c_blockers = (c_session !== null) ? c_session.fn_startBlockers() : [];
        return (
            <div data-role="step-prepare">
                <strong>{fn_T('prepareTitle', 'Prepare')}</strong>
                {this.fn_renderPackages(c_session)}
                {this.fn_renderMatrix(c_session)}
                {c_session !== null && (!c_gates.allReady || c_gates.fsFlagged) && c_blockers.length > 0 && (
                    <div className="alert alert-warning py-1 small" data-role="prepare-blockers">
                        {c_blockers.map((b, i) => (<div key={i}>{b}</div>))}
                    </div>)}
                {c_gates.allReady && !c_gates.fsFlagged && (
                    <div className="alert alert-success py-1 small" data-role="prepare-ready">
                        {fn_T('allReady', 'all vehicles READY — continue to START')}
                        {js_opDeploy.m_archived === true && ` · ${fn_T('archived', 'archived')}`}
                    </div>)}
            </div>
        );
    }

    fn_renderStart(c_op, c_deploy, c_session, c_vehicles) {
        const me = this;
        const { m_startMissions, m_launchForm } = this.state;
        const c_pkgs = c_session?.fn_data().packages ?? {};
        const c_fc = js_fleetClock.fn_nowFleet();
        const c_canStart = js_opDeploy.fn_canStart();
        const c_blockers = (c_session !== null) ? c_session.fn_startBlockers() : [];
        const c_byParty = {};
        for (const v of c_vehicles) c_byParty[v.party] = v;
        const c_msLeft = (c_session !== null && typeof c_session.fn_data().tStart === 'number' && c_session.fn_data().tStart > 0)
            ? Math.max(0, c_session.fn_data().tStart - c_fc.ms) : null;

        /**
         * P4F-06 — one authorize card per unit whose role package carries
         * a launch envelope: the plain-language envelope, the site's
         * auto-launch switch, the unit's reported envelope hash, the
         * standby preflight, a validity pick, the typed unit-name
         * confirmation and Authorize/Revoke. Sends go through
         * js_opDeploy (resend + journal); nothing grant-shaped is kept.
         */
        const fn_renderLaunchCards = () => {
            const c_units = js_opDeploy.fn_launchUnits();
            if (c_units.length === 0) return null;
            return (
                <div className="mb-2" data-role="launch-cards">
                    <strong>{fn_T('launchTitle', 'Launch authorization')}</strong>
                    <div className="small text-muted mb-1" data-role="launch-tip">
                        {fn_T('launchTip', 'a grant lets a READY unit launch unattended inside its envelope — bounded, revocable, never stored')}
                    </div>
                    {c_units.map((u) => {
                        const c_launch = js_opDeploy.fn_roleLaunchJson(u.role);
                        const c_env = (c_launch !== null && c_launch.envelope !== null
                            && typeof c_launch.envelope === 'object') ? c_launch.envelope : null;
                        if (c_env === null) return null;
                        const c_view = js_opDeploy.fn_launchView(u.party);
                        const c_pending = js_opDeploy.fn_launchPending(u.party);
                        const c_form = m_launchForm[u.party] ?? {};
                        const c_name = c_byParty[u.party]?.name ?? u.party;
                        const c_card = fn_launchCard({
                            name: c_name,
                            hasEnvelope: true,
                            pkgEnvelopeHash: c_launch.envelope_hash,
                            siteAutoLaunch: u.siteAutoLaunch,
                            unitEnvelopeHash: u.launchEnvelopeHash,
                            typed: c_form.typed ?? '',
                            pendingSends: (c_pending?.kind === 'authorize') ? c_pending.sends : 0,
                            noAnswer: c_pending?.kind === 'authorize' && c_pending.exhausted === true,
                            view: c_view,
                        });
                        const c_badge = fn_launchBadge(c_view);
                        const c_validOpts = fn_launchValidityOptions(c_env.valid_for_s);
                        const c_validS = c_form.validS ?? fn_launchDefaultValidity(c_env.valid_for_s);
                        const c_mapOn = c_form.mapOn === true;
                        const c_reauth = c_view !== null
                            && (c_view.st === 'void' || c_view.st === 'rejected' || c_view.st === 'used');
                        return (
                            <div key={u.party} className="card border-secondary p-2 mb-1"
                                data-role="launch-card" data-party={u.party}>
                                <div className="d-flex align-items-center gap-1">
                                    <strong className="me-1" data-role="launch-unit">{c_name}</strong>
                                    <span className="badge bg-secondary">{u.role}</span>
                                    {c_badge !== null && (
                                        <span className={`badge ${c_badge.cls}`} data-role="launch-state">
                                            {c_badge.st}
                                            {c_view?.st === 'valid' && ` · ${fn_fmtGrantLeft(c_view.leftS)}`}
                                        </span>)}
                                    <button type="button"
                                        className={`btn btn-sm ms-auto py-0 px-1 ${c_mapOn ? 'btn-info' : 'btn-outline-info'}`}
                                        data-role="launch-map"
                                        aria-pressed={c_mapOn}
                                        title={fn_T('launchMapTip', 'draw the launch envelope on the map')}
                                        onClick={() => {
                                            const c_on = c_mapOn !== true;
                                            js_opDeploy.fn_launchPreview(c_on ? u.party : null);
                                            me.setState({ m_launchForm: { ...me.state.m_launchForm,
                                                [u.party]: { ...c_form, mapOn: c_on } } });
                                        }}>
                                        {fn_T('launchMap', 'map')}
                                    </button>
                                </div>
                                <div className="small text-muted mt-1" data-role="launch-summary">
                                    {fn_summarizeEnvelope(c_env).map((ln) => (
                                        <div key={ln.key}>
                                            {fn_T(C_SUM_KEY[ln.key] ?? ln.key, C_SUM_KEY[ln.key] ?? ln.key, ln.params)}
                                        </div>))}
                                </div>
                                {c_view?.ready === false && (
                                    <div className="small text-warning" data-role="launch-not-ready">
                                        {fn_T('launchNotReady', 'preflight not ready')}
                                        {(c_view.reasons ?? []).length > 0 && `: ${c_view.reasons.join(', ')}`}
                                    </div>)}
                                {c_card.block === 'site_off' && (
                                    <div className="small text-warning" data-role="launch-site-off">
                                        {fn_T('launchSiteOff', 'the unit’s auto-launch switch is off — it will not launch unattended')}
                                    </div>)}
                                {c_card.block === 'hash_mismatch' && (
                                    <div className="small text-danger" data-role="launch-hash-mismatch">
                                        {fn_T('launchHashMismatch', 'the unit reports a different launch envelope — re-PREPARE')}
                                    </div>)}
                                {c_pending?.kind === 'authorize' && c_pending.exhausted !== true && (
                                    <div className="small text-info" data-role="launch-sending">
                                        {fn_T('launchSending', 'authorizing… ({{n}}/3)', { n: c_pending.sends })}
                                    </div>)}
                                {c_card.state === 'no_answer' && (
                                    <div className="small text-warning" data-role="launch-no-answer">
                                        {fn_T('launchNoAnswer', 'no answer — check the unit and retry')}
                                    </div>)}
                                {c_view?.st === 'rejected' && (
                                    <div className="small text-danger" data-role="launch-rejected">
                                        {fn_T('launchRejected', 'the unit refused the grant')}
                                        {c_view.why !== undefined ? `: ${c_view.why}` : ''}
                                    </div>)}
                                <div className="d-flex align-items-center gap-1 mt-1 flex-wrap">
                                    <label className="small text-muted mb-0" htmlFor={`launch-valid-${u.party}`}>
                                        {fn_T('launchValidFor', 'valid for')}
                                    </label>
                                    <select id={`launch-valid-${u.party}`}
                                        className="form-select form-select-sm w-auto py-0"
                                        data-role="launch-validity"
                                        value={c_validS}
                                        onChange={(e) => me.setState({ m_launchForm: { ...me.state.m_launchForm,
                                            [u.party]: { ...c_form, validS: Number(e.target.value) } } })}>
                                        {c_validOpts.map((o) => (
                                            <option key={o.s} value={o.s}>
                                                {fn_fmtGrantLeft(o.s)}{o.max === true ? ` ${fn_T('launchMaxTag', '(max)')}` : ''}
                                            </option>))}
                                    </select>
                                    <input type="text"
                                        className="form-control form-control-sm w-auto py-0"
                                        style={{ maxWidth: '140px' }}
                                        data-role="launch-confirm"
                                        aria-label={fn_T('launchTypeTip', 'type the unit name to authorize')}
                                        placeholder={c_name}
                                        value={c_form.typed ?? ''}
                                        onChange={(e) => me.setState({ m_launchForm: { ...me.state.m_launchForm,
                                            [u.party]: { ...c_form, typed: e.target.value } } })} />
                                    <button type="button" className="btn btn-sm btn-success py-0 px-1"
                                        data-role="launch-authorize"
                                        disabled={c_card.canAuthorize !== true}
                                        onClick={() => {
                                            const c_res = js_opDeploy.fn_authorizeLaunch(u.party, { validForS: c_validS });
                                            if (c_res.ok !== true) {
                                                me.setState({ m_stepErrors: [{ path: '', message: c_res.error ?? 'authorize failed' }] });
                                            }
                                        }}>
                                        {c_reauth ? fn_T('launchReauthorize', 'Re-authorize')
                                            : fn_T('launchAuthorize', 'Authorize')}
                                    </button>
                                    {c_view?.st === 'valid' && (
                                        <button type="button" className="btn btn-sm btn-outline-danger py-0 px-1"
                                            data-role="launch-revoke"
                                            onClick={() => fn_do_modal_confirmation(
                                                fn_T('launchRevokeTitle', 'Revoke launch grant'),
                                                fn_T('launchRevokeBody', 'Revoke the unattended-launch grant on {{name}}?', { name: c_name }),
                                                (p_ok) => {
                                                    if (p_ok === true) {
                                                        js_opDeploy.fn_revokeLaunch(u.party, undefined, c_view.id);
                                                    }
                                                },
                                                fn_T('launchRevokeBtn', 'Revoke'))}>
                                            {fn_T('launchRevokeBtn', 'Revoke')}
                                        </button>)}
                                    {c_pending?.kind === 'revoke' && (
                                        <span className="small text-info" data-role="launch-revoking">
                                            {fn_T('launchRevoking', 'revoking…')}
                                        </span>)}
                                </div>
                                <div className="small text-muted" data-role="launch-type-hint">
                                    {fn_T('launchTypeHint', 'type {{name}} to authorize', { name: c_name })}
                                </div>
                            </div>
                        );
                    })}
                </div>
            );
        };
        return (
            <div data-role="step-start">
                <strong>{fn_T('startTitle', 'Start')}</strong>
                <div className="small text-muted mb-2">
                    {fn_T('fleetClock', 'fleet clock')}: {fn_clockBadge({ clockQuality: c_fc.tq })}
                    {c_fc.tq >= 1 && ` t_start = now + ${5} s`}
                </div>
                {this.fn_renderMatrix(c_session)}
                {/* per-role start mission + per-vehicle arm requirement */}
                {Object.keys(c_pkgs).map((role) => {
                    const c_opts = c_pkgs[role].missions ?? [];
                    const c_sel = m_startMissions[role] ?? '';
                    return (
                        <div key={role} className="d-flex align-items-center mb-1" data-role="start-role" data-role-name={role}>
                            <label className="form-label small text-muted me-2 mb-0">
                                {role} {fn_T('startMission', 'start mission')}
                            </label>
                            {c_opts.length > 1 && (
                                <select className="form-select form-select-sm w-auto"
                                    data-role="start-mission"
                                    value={c_sel}
                                    onChange={(e) => {
                                        me.setState({ m_startMissions: { ...me.state.m_startMissions, [role]: e.target.value } });
                                        js_opDeploy.fn_setStartMission(role, e.target.value);
                                    }}>
                                    <option value=''>{fn_T('defaultMission', 'package default (op.start)')}</option>
                                    {c_opts.map((m) => (
                                        <option key={m.id} value={m.id}>
                                            {m.id}{m.isStart ? ` ${fn_T('opStartTag', '(op.start)')}` : ''}{m.isSensor ? ` · ${fn_T('sensorTag', 'sensor')}` : ''}
                                        </option>))}
                                </select>)}
                            <span className="ms-2 small text-muted">
                                {(c_deploy.binding[role] ?? []).map((p) => {
                                    const c_v = c_byParty[p];
                                    const c_u = c_session?.fn_unit(p);
                                    const c_txt = (c_u !== undefined && c_u.needsArm === true)
                                        ? `${p}: ${fn_T('armRequired', 'must be armed')}`
                                        : `${p}: ${fn_exemptReason(c_op, role, c_v)}`;
                                    return <span key={p} className="badge bg-secondary me-1">{c_txt}</span>;
                                })}
                            </span>
                        </div>
                    );
                })}
                {fn_renderLaunchCards()}
                {c_msLeft !== null && c_msLeft > 0 && (
                    <div className="alert alert-info py-1 small" data-role="start-countdown">
                        {fn_T('countdown', 'starting in')} {Math.ceil(c_msLeft / 1000)} s
                    </div>)}
                {!c_canStart && c_blockers.length > 0 && (
                    <div className="alert alert-warning py-1 small" data-role="start-blockers">
                        {c_blockers.map((b, i) => (<div key={i}>{b}</div>))}
                    </div>)}
                <button type="button" className="btn btn-success btn-sm mt-1"
                    data-role="deploy-start" disabled={!c_canStart}
                    onClick={() => me.fn_onStart()}>
                    {fn_T('start', 'START fleet')}
                </button>
            </div>
        );
    }

    fn_renderRun(c_session) {
        return (
            <div data-role="step-run">
                <div className="alert alert-primary py-1 small" data-role="run-note">
                    {fn_T('running', 'the fleet run is live — vehicles report to the Run tab')}
                </div>
                {this.fn_renderMatrix(c_session)}
                {typeof this.props.p_onSwitchTab === 'function' && (
                    <button type="button" className="btn btn-outline-light btn-sm"
                        data-role="goto-run"
                        onClick={() => this.props.p_onSwitchTab('run')}>
                        {fn_T('gotoRun', 'Open Run tab')}
                    </button>)}
            </div>
        );
    }

    /* ------------------------------- render ------------------------------- */

    render() {
        const me = this;
        const c_state = js_opStore.fn_getSnapshot();
        const c_op = c_state?.op ?? null;
        const c_deploy = c_state?.deploy ?? {};
        const { m_stepErrors, m_reqSeen } = this.state;
        /* the supervisor's stop is an engine transition, never an FC
         * command - outside RUNNING/PAUSED the aircraft keeps flying its
         * mission, so ABORT becomes a disabled button carrying the reason
         * instead of a silent no-op (P2-10; repaints on
         * EE_unitSupervisorUpdated) */
        const c_abortBlocked = (() => {
            const bound = Object.values(c_deploy.binding ?? {}).flat();
            const list = js_session.fn_getAndruavUnitList();
            return !bound.some((p) => {
                const st = list?.fn_getUnit(p)?.m_Supervisor?.st;
                return st === 'RUNNING' || st === 'PAUSED';
            });
        })();

        const c_session = js_opDeploy.fn_session();
        const c_vehicles = js_opDeploy.fn_vehicles();
        const c_check = js_opDeploy.fn_validate();
        const c_gates = js_opDeploy.fn_gates();
        const c_nextStep = fn_deployNextStep(c_deploy, c_gates);
        const c_curIdx = fn_deployStepIndex(c_deploy.step);
        const c_findings = js_opVerify.fn_findings();
        const c_errors = c_findings.filter((f) => f.sev === 'error');
        const c_warnings = c_findings.filter((f) => f.sev === 'warning');
        const c_infos = c_findings.filter((f) => f.sev === 'info');
        const c_dynRunning = js_opVerify.fn_dynRunning();
        /** MR-B3 — bind-time inputs: picker state per declared input
         *  (candidates from the bound unit's advertised resources) and the
         *  deploy gate — every input bound, none outside the candidates. */
        const c_inputStates = (c_op !== null && c_op !== undefined)
            ? fn_inputBindState(c_op, c_deploy.binding, c_deploy.inputs, c_vehicles)
            : [];
        const c_inputsErrors = (c_op !== null && c_op !== undefined)
            ? fn_checkInputBindings(c_op, c_deploy.binding, c_deploy.inputs, c_vehicles)
            : [];
        /** MR-E3 — the requirements page stands in for the bind matrix
         *  while the wizard is at 'bind' and the sheet is unseen. */
        const c_showReq = c_deploy.step === 'bind' && c_op !== null && c_op !== undefined && !m_reqSeen;

        /**
         * MP-0345 — the requirements page's derive+fit runs once per
         * (op, fleet) change, not per render: the 1 s repaint would
         * otherwise recompute it every second while the page is shown.
         * fn_vehicles() returns a fresh array each call, so the memo keys
         * on a content signature, not the array identity.
         */
        const c_fleetSig = JSON.stringify(c_vehicles);
        if (this.m_reqCache.op !== c_op || this.m_reqCache.fleetSig !== c_fleetSig) {
            let c_data = null;
            if (c_op !== null && c_op !== undefined) {
                const c_sheet = fn_deriveRequirements(c_op);
                c_data = {
                    sheet: c_sheet,
                    fit: fn_fitFleet(c_sheet, fn_fleetFromVehicles(c_vehicles)),
                };
            }
            this.m_reqCache = { op: c_op, fleetSig: c_fleetSig, data: c_data };
        }
        const c_reqData = this.m_reqCache.data;

        if (c_op === null) {
            return (
                <div className="css_margin_top_small" data-role="deploy-wizard">
                    <p className="text-warning">{fn_T('noOp', 'Load or build an operation first (Op: panel).')}</p>
                </div>
            );
        }

        return (
            <div className="css_margin_top_small" data-role="deploy-wizard" data-step={c_deploy.step}>
                {/* session + verifier + unit/roster events repaint the matrix */}
                <EventBridge eventName={js_event.EE_opDeployUpdated} onEvent={() => {
                    // a binding change re-verifies against the new draft while
                    // the wizard sits on the verify step
                    if (js_opDeploy.fn_deploy().step === 'verify') {
                        js_opVerify.fn_verifyNow(js_opDeploy.fn_binding());
                    }
                    me.fn_consumeQuickPick();
                    me.fn_repaint();
                }} />
                <EventBridge eventName={js_event.EE_opVerifyUpdated} onEvent={() => me.fn_repaint()} />
                <EventBridge eventName={js_event.EE_unitUpdated} onEvent={() => { js_opDeploy.fn_syncArmed(); me.fn_repaint(); }} />
                <EventBridge eventName={js_event.EE_fleetRosterUpdated} onEvent={() => me.fn_repaint()} />
                {/* P4F-06 — the 1087 launch block refreshes the grant badges */}
                <EventBridge eventName={js_event.EE_unitSupervisorUpdated} onEvent={() => me.fn_repaint()} />

                {/* step pills — clicks may only go backwards (goto clamps) */}
                <ul className="nav nav-pills mb-2" data-role="deploy-steps">
                    {/* MR-E3 — requirements pill while the wizard is at bind;
                        clicking it re-opens the sheet (it is a view, not a
                        DEPLOY_STEPS step, so it lives outside the map) */}
                    {c_deploy.step === 'bind' && c_op !== null && c_op !== undefined && (
                        <li className="nav-item">
                            <button type="button"
                                className={`nav-link py-0 px-2 me-1 ${c_showReq ? 'active' : ''}`}
                                data-role="deploy-step" data-step="req"
                                onClick={() => me.setState({ m_reqSeen: false })}>
                                {fn_T('stepReq', '0 · Requirements')}
                            </button>
                        </li>)}
                    {DEPLOY_STEPS.map((s) => {
                        const c_i = fn_deployStepIndex(s);
                        return (
                            <li key={s} className="nav-item">
                                <button type="button"
                                    className={`nav-link py-0 px-2 me-1 ${s === c_deploy.step ? 'active' : ''}`}
                                    data-role="deploy-step" data-step={s}
                                    disabled={c_i > c_curIdx}
                                    onClick={() => me.fn_onGoto(s)}>
                                    {fn_T(STEP_LABEL[s], s)}
                                </button>
                            </li>
                        );
                    })}
                </ul>

                {m_stepErrors.length > 0 && (
                    <div className="alert alert-danger py-1 small" data-role="step-errors">
                        {m_stepErrors.map((e, i) => (
                            <div key={i}>{e.path !== '' ? `${e.path}: ` : ''}{e.message}</div>))}
                    </div>)}
                {this.fn_renderQuickStatus()}

                {c_showReq && this.fn_renderReq(c_op, c_vehicles, c_reqData)}
                {c_deploy.step === 'bind' && !c_showReq && this.fn_renderBind(c_op, c_deploy, c_vehicles, c_check, c_inputStates, c_inputsErrors)}
                {c_deploy.step === 'verify' && this.fn_renderVerify(c_errors, c_warnings, c_infos, c_findings, c_dynRunning)}
                {c_deploy.step === 'prepare' && this.fn_renderPrepare(c_session, c_gates)}
                {c_deploy.step === 'start' && this.fn_renderStart(c_op, c_deploy, c_session, c_vehicles)}
                {c_deploy.step === 'run' && this.fn_renderRun(c_session)}

                {/* bottom bar: Back / Next — ABORT always visible (P4A-09) */}
                <div className="btn-group d-flex flex-wrap mt-2" data-role="deploy-footer">
                    <button type="button" className="btn btn-outline-secondary btn-sm"
                        data-role="deploy-back" disabled={c_curIdx <= 0 || c_deploy.step === 'run'}
                        onClick={() => me.fn_onBack()}>
                        {fn_T('wizBack', 'Back')}
                    </button>
                    <button type="button" className="btn btn-primary btn-sm"
                        data-role="deploy-next"
                        disabled={!c_showReq && (c_nextStep === null || c_deploy.step === 'start')}
                        onClick={() => me.fn_onNext()}>
                        {c_deploy.step === 'verify' ? fn_T('prepare', 'PREPARE fleet') : fn_T('wizNext', 'Next')}
                    </button>
                    <button type="button" className="btn btn-outline-danger btn-sm"
                        data-role="deploy-refresh" disabled={c_session === null}
                        onClick={() => js_opDeploy.fn_sendStatus()}>
                        {fn_T('refresh', 'Refresh status')}
                    </button>
                    <button type="button" className="btn btn-danger btn-sm"
                        data-role="deploy-abort"
                        disabled={c_abortBlocked}
                        title={c_abortBlocked
                            ? fn_T('abortBlockedTip', 'cannot stop a manually-flown mission — the FC keeps its mission; change mode (RTL/LAND/LOITER or pause-hold) to stop the flight')
                            : fn_T('abortTip', 'abort the run on every bound vehicle')}
                        onClick={() => me.fn_onAbort()}>
                        {fn_T('abort', 'ABORT')}
                    </button>
                    {c_abortBlocked && (
                        <button type="button" className="btn btn-outline-warning btn-sm"
                            data-role="deploy-cancel"
                            title={fn_T('cancelDeployTip', 'reset the deploy wizard - a prepared package is unloaded from the bound units; the FC keeps its mission, so a flying aircraft keeps flying until you change mode')}
                            onClick={() => me.fn_onCancel()}>
                            {fn_T('cancelDeploy', 'Cancel deploy')}
                        </button>)}
                </div>
            </div>
        );
    }
}

export default ClssDeployWizard;
