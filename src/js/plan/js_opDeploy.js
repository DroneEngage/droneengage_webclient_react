/**
 * TASK-P4A-09 / TASK-P6-05 — js_opDeploy: the impure deploy store.
 *
 * Owns everything the pure deploy core (core/mission/deploy/*) must not
 * touch: the unit list, the 1094 socket sends, the PREPARE timeout tick,
 * the fleet clock read for t_start, storage persistence (so a GCS
 * reload can restore the matrix via {a:"status"} replies) and the
 * de_package cloud archive. The deploy wizard renders this store; all
 * decisions live in the pure core.
 *
 * P6-05 — state layout: the wizard record + the draft/live binding are
 * the opStore `deploy` slice (the same binding Flow and Verify read).
 * This class writes that slice, mirrors it into sessionStorage
 * ('de_op_deploy_wizard_v1' — the GCS-reload restore record) and keeps
 * the legacy localStorage session blob ('de_op_deploy_v1') so a GCS
 * RESTART still restores the unit matrix.
 *
 * Flow: the wizard edits deploy.binding (fn_toggleBound/fn_suggest/
 * fn_setBinding) -> fn_prepare() validates + compiles one package per
 * role ({fleet:true} -> de.package/2.2) -> a fresh run UUID -> PREPARE
 * to every bound party. Replies arrive as __opControl pseudo-events via
 * runtime.js -> fn_noteReply(). START/ABORT/STATUS go out per party.
 *
 * Safety rules (P4A-09 review):
 *   L1  START is all-or-nothing — a fail or a missing 'started' past
 *       the deadline aborts the whole run.
 *   L4  a binding change with a live run ABORTs the old run — the
 *       fleet's cached bind map must never disagree with the store.
 *   A   loading a different operation aborts a live run of the old op.
 */
import * as js_session from '../state/session.js';
import { js_dialogs } from '../app/dialogService.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_operation } from './js_operation.js';
import { js_opVerify } from './js_opVerify.js';
import { AndruavClientFacade } from '../protocol/server_comm/js_andruav_facade.js';
import { js_fleetClock } from '../fleet/js_fleetClock.js';
import { js_fleetRoster } from '../fleet/js_fleetRoster.js';
import { js_gcsJournal } from '../fleet/js_gcsJournal.js';
import { js_runStore } from '../fleet/js_runStore.js';
import { js_opStore } from '../core/mission/workspace/opStore';
import { compileOperation } from '../core/mission/compile';
import { fn_packageWire } from '../core/mission/packageHash';
import { fn_runOpHash } from '../core/mission/runOpHash';
import { fn_registryFromUnitCaps, fn_registryFromStub } from '../core/mission/capRegistry';
import { fn_classFromAndruav, fn_isStaticUnit } from '../core/mission/vehicleClass';
import {
    fn_vehicleFitsRole, fn_validateBinding, fn_suggestBinding,
    fn_roleVehicleClass, fn_roleMissions, fn_roleNeedsArm, fn_bindingReplace,
} from '../core/mission/deploy/binding';
import { js_operatorActions } from '../fleet/js_operatorActions.js';
import { fn_quickFly as fn_quickFlyPlanCore } from '../core/mission/deploy/quickFly';
import {
    fn_verifyOperation, fn_mergeDynamic, fn_dynSig as fn_dynSigPure,
    DEPLOY_ANCHORS,
} from '../core/mission/verify/index';
import {
    fn_checkInputBindings, fn_deployResolveInputs,
} from '../core/mission/deploy/inputBindings';
import { fn_opFenceAppliesToRole } from './js_op_fence.js';
import {
    CDeploySession, fn_prepareMsg, fn_startMsg, fn_abortMsg, fn_statusMsg,
    fn_sanitizeSession, fn_buildGrant, fn_authorizeMsg, fn_revokeLaunchMsg,
    fn_amendMsg, fn_commitMsg,
    DEPLOY_START_IN_MS, DEPLOY_PREPARE_TIMEOUT_MS,
} from '../core/mission/deploy/deploySession';
import { fn_liveAmend } from '../core/mission/deploy/liveAmend';
import { fn_launchView } from '../core/mission/deploy/launchAuth';
import { js_andruavAuth } from '../protocol/auth/js_andruav_auth.js';
import {
    fn_deployWizardInitial, fn_deployRestore, fn_deployPrepared,
    fn_deployStarted, fn_deployAllStarted,
    fn_deployAbort, fn_deployBindingEqual, fn_deploySanitizeBinding,
} from '../core/mission/deploy/deployWizard';

/** legacy session blob — survives a browser RESTART (P4A-09 step 6). */
const C_PERSIST_KEY = 'de_op_deploy_v1';
/** P6-05 — the wizard record (step/opHash/run/tStart/binding) in sessionStorage. */
const C_WIZARD_KEY = 'de_op_deploy_wizard_v1';
const C_TICK_MS = 1000;
/** while a run is live, {a:"status"} renews the units' READY state. */
const C_STATUS_INTERVAL_MS = 60000;
/** P4A-09 — an arm report older than this does not count as armed. */
const C_ARMED_STALE_MS = 5000;
/** AN-0229 — a unit with no 1087 yet is re-asked for status at most this often. */
const C_SV_PROBE_MS = 10000;
/** MP-0504 — a quick-fly arm command gets this long to report armed. */
const C_QUICK_ARM_TIMEOUT_MS = 30000;
/** P4F-06 — authorize resend: every 3 s, at most 3 sends (the card then
 *  reports 'no answer'). */
const C_GRANT_RESEND_MS = 3000;
const C_GRANT_SENDS_MAX = 3;
/** P4F-06 — revoke resends until the unit reports void/used; bounded so
 *  a dead unit does not spin the loop forever. */
const C_REVOKE_SENDS_MAX = 10;
/** MP-0497 — a rebind that gets no answer is resent once at half the
 *  window, then the late-join START proceeds (LIVE-OPERATIONS §6,
 *  D-0228: all-acked-or-10 s, the run never aborts for a rebind). */
const C_REBIND_RESEND_MS = 5000;
const C_REBIND_ACK_MS = 10000;
/** MP-0497 — the late-join START's 'started' answer bound. */
const C_REPLACE_START_TIMEOUT_MS = 10000;
/** MP-0494 — a staged amend gets this long for every bound unit's
 *  'amended' answer (then the commit round the same bound); one silent
 *  unit expires the amend — there is no revert under two-phase
 *  (LIVE-OPERATIONS.md §5, D-0223). The rebind ack bound is the
 *  precedent: the unit-side work is a validate+merge, not an upload. */
const C_AMEND_ACK_MS = 10000;
/** MP-0494 — an unanswered amend/commit is resent once at half the window. */
const C_AMEND_RESEND_MS = 5000;

function fn_newRunId() {
    return (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : `run-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

class ClssOpDeploy {

    constructor() {
        /** active deploy session (null until PREPARE went out) */
        this.m_session = null;
        /** D2 (MP-0429) — one pending 'abort the run?' ask at a time */
        this.m_abortAskPending = false;
        this.m_timer = null;
        this.m_compile = null;   // last fn_compileAll() result for the wizard
        this.m_archived = false; // cloud archive already done for this run
        this.m_lastStatusAt = 0; // last {a:"status"} renewal send
        this.m_svProbeAt = new Map(); // AN-0229: party -> last supervisor probe ms
        this.m_startAborted = false;  // L1: abort already sent for this run
        // a unit-tab fleet start pending its units' READY replies:
        // {missions: {role:mission}, deadline} - see fn_startFleet
        this.m_fleetStart = null;
        // P4F-06 — in-flight authorize/revoke resend loops (never persisted)
        this.m_grantPending = new Map();  // party -> {kind, sends, exhausted, timer}
        // P4F-06 — the unit whose envelope is previewed on the map (null = none)
        this.m_launchPreview = null;
        // MP-0504 — a party the Map panel asked the Deploy tab to preselect
        this.m_quickFlyPick = null;
        // MP-0504 — the one-drone quick fly in flight/failed: {party, role,
        // startMission, phase, reason}; never persisted (a reload restarts it)
        this.m_quickFly = null;
        // MP-0497 — the unit replace in flight/last result: {from, to,
        // role, run, phase, rebound, refused, pending, reason, ...};
        // never persisted (a reload drops the orchestration — the units
        // keep whatever the wire already did)
        this.m_replace = null;
        // MP-0494 — the live amend in flight/last result: {run, opHash,
        // phase, byParty, staged, pending, commitPending, refused,
        // committed, sentAt, resent, reason, doc}; never persisted (a
        // reload drops the orchestration — uncommitted amends expire
        // unit-side, a half-committed one leaves the documented
        // partition of LIVE-OPERATIONS.md §5)
        this.m_amend = null;
        // MP-0494 — a deep copy of the operation document the live run
        // is bound to: fn_prepare snapshots it and the liveAmend
        // classifier diffs bound -> edited. A GCS reload loses it (the
        // restored session cannot prove its doc) — the op-change ask
        // then falls back to the MP-0429 ABORT/UNDO dialog.
        this.m_boundOp = null;
        // MP-0509 — {op, map: role -> de.package schema} cache for the
        // bind fit's schema check; keyed on the loaded op's identity
        this.m_pkgSchemas = null;
        // store watch: op swap -> abort a stale run; deploy change -> persist
        this.m_lastOp = undefined;
        this.m_lastDeploy = undefined;
        js_opStore.fn_subscribe(() => this.fn_onStore());
    }

    // ------------------------------------------------------------ store watch

    /**
     * P6-05 — the document/​deploy watcher. A new document whose hash is
     * not the session's opHash retires the live run (ABORT to its
     * units); every deploy-slice change is mirrored to storage.
     * fn_restore is op-hash gated, so the same call drives both the
     * mount path and the "op loaded after reload" path.
     */
    fn_onStore() {
        const c_state = js_opStore.fn_getSnapshot();
        if (c_state.op !== this.m_lastOp) {
            this.m_lastOp = c_state.op;
            this.m_compile = null;
            js_opVerify.fn_clearAcks();    // a changed op clears acks (P6-05)
            if (this.m_session !== null) {
                const c_hash = (c_state.op !== null) ? this.fn_safeOpHash(c_state.op) : '';
                if (c_hash !== this.m_session.fn_data().opHash) {
                    this.fn_askAbortOnOpChange();
                }
            }
            this.fn_restore();
        }
        if (c_state.deploy !== this.m_lastDeploy) {
            this.m_lastDeploy = c_state.deploy;
            this.fn_persist();
        }
    }

    /**
     * D2 (MP-0429) / MP-0494 — a hash-moving edit during a live session
     * first asks the liveAmend classifier (LIVE-OPERATIONS.md §3): a
     * safe change offers APPLY LIVE (the two-phase amend+commit of
     * §5), anything else keeps the MP-0429 ABORT/UNDO dialog — now
     * carrying the refusal reasons. Confirming aborts as before;
     * declining undoes the edit so the workspace doc matches the op the
     * run is bound to. When the change cannot be undone (a fresh 'load'
     * leaves no undo step) the run still aborts - a diverged doc next to
     * a live run is exactly what P6-05's abort exists to prevent.
     */
    fn_askAbortOnOpChange() {
        if (this.m_abortAskPending === true) return;
        // MP-0494 — a newer divergence supersedes an in-flight amend:
        // the staged packages match an older document, so the record
        // drops (uncommitted amends expire unit-side — two-phase has
        // no revert) and the newest diff classifies fresh
        if (this.m_amend !== null &&
            (this.m_amend.phase === 'amend' || this.m_amend.phase === 'commit')) {
            this.fn_amendDrop('superseded by a newer edit');
        }
        const c_op = js_opStore.fn_getSnapshot().op;
        const c_check = (c_op !== null) ? this.fn_liveAmendCheck(c_op) : null;
        if (c_check !== null && c_check.safe === true && c_check.packages.length > 0) {
            this.fn_askApplyLive();
            return;
        }
        this.fn_askAbortUndo(c_check);
    }

    /**
     * MP-0494 — the safe-change dialog: APPLY LIVE first; declining
     * falls through to the MP-0429 ABORT/UNDO ask. The classification
     * re-runs inside the callback — the doc may have moved again while
     * the dialog sat open.
     */
    fn_askApplyLive() {
        if (this.m_abortAskPending === true) return;
        const me = this;
        this.m_abortAskPending = true;
        js_dialogs.fn_showConfirmationDialog({
            p_title: 'Apply the change live?',
            p_message: 'The change is safe for the running operation - apply it to every bound unit without aborting the run?',
            p_yesCaption: 'APPLY LIVE',
            p_noCaption: 'OTHER…',
            p_style: 'bg-primary txt-theme-aware',
            p_callback: function (p_approved) {
                me.m_abortAskPending = false;
                if (me.m_session === null) return;
                const c_op = js_opStore.fn_getSnapshot().op;
                const c_differs = (c_op === null)
                    || me.fn_safeOpHash(c_op) !== me.m_session.fn_data().opHash;
                if (!c_differs) return;
                if (p_approved === true) {
                    const c_re = me.fn_liveAmendCheck(c_op);
                    if (c_re !== null && c_re.safe === true && c_re.packages.length > 0) {
                        me.fn_applyLive(c_re);
                        return;
                    }
                    // the doc moved again and the change is no longer
                    // safe — the classic ask now carries the reasons
                    me.fn_askAbortUndo(c_re);
                    return;
                }
                me.fn_askAbortUndo(me.fn_liveAmendCheck(c_op));
            },
        });
    }

    /** the MP-0429 dialog — ABORT or UNDO; `p_check` adds the liveAmend
     *  refusal reasons when the classifier ran and refused. */
    fn_askAbortUndo(p_check) {
        if (this.m_abortAskPending === true) return;
        const me = this;
        this.m_abortAskPending = true;
        let c_message = 'The operation changed - the live run is bound to the old version. Abort the run, or undo the change?';
        if (p_check !== null && p_check !== undefined && p_check.safe === false
            && Array.isArray(p_check.reasons) && p_check.reasons.length > 0) {
            const c_why = p_check.reasons.slice(0, 4)
                .map((r) => `${r.path}: ${r.rule}`).join('; ');
            c_message += ` Live amend refused: ${c_why}.`;
        }
        js_dialogs.fn_showConfirmationDialog({
            p_title: 'Abort the live run?',
            p_message: c_message,
            p_yesCaption: 'ABORT',
            p_noCaption: 'UNDO',
            p_style: 'bg-danger txt-theme-aware',
            p_callback: function (p_approved) {
                me.m_abortAskPending = false;
                if (me.m_session === null) return;
                const c_op = js_opStore.fn_getSnapshot().op;
                const c_differs = (c_op === null)
                    || me.fn_safeOpHash(c_op) !== me.m_session.fn_data().opHash;
                if (!c_differs) {
                    // the doc is back on the run's hash — a pending or
                    // staged amend has nothing left to do
                    if (me.m_amend !== null) me.fn_amendDrop('doc reverted');
                    return;
                }
                if (p_approved === true) {
                    me.fn_sendAbort('operation changed');
                    me.m_session = null;
                    me.m_fleetStart = null;
                    me.m_quickFly = null;
                    me.m_archived = false;
                    me.m_amend = null;
                    me.m_boundOp = null;
                    me.fn_grantClearAll();
                    return;
                }
                // declined: undo the edit; if nothing was undone the doc
                // stays diverged and the abort has to stand
                const c_undo = js_opStore.fn_dispatch({ type: 'undo' });
                const c_op2 = js_opStore.fn_getSnapshot().op;
                const c_restored = c_undo.changed === true && c_op2 !== null
                    && me.fn_safeOpHash(c_op2) === me.m_session.fn_data().opHash;
                if (!c_restored) {
                    me.fn_sendAbort('operation changed');
                    me.m_session = null;
                    me.m_fleetStart = null;
                    me.m_quickFly = null;
                    me.m_archived = false;
                    me.m_amend = null;
                    me.m_boundOp = null;
                    me.fn_grantClearAll();
                } else if (me.m_amend !== null) {
                    me.fn_amendDrop('doc reverted');
                }
            },
        });
    }

    // ------------------------------------------------ MP-0494 live amend

    /**
     * The LiveAmendUnitState row of every session unit, built from the
     * run store's decoded 1087/1092 state. A bound unit the run store
     * never saw still gets a row — with no pkg_hash the classifier
     * refuses 'missing-base-hash', so a partial amend can never leave
     * the fleet split (D-0226). A sensor mission mid-pass counts as in
     * flight the same way de_comm blocks every occupied sensor slot.
     */
    fn_amendUnits() {
        const c_session = this.m_session;
        if (c_session === null) return [];
        const c_run = js_runStore.fn_run(c_session.fn_run());
        const c_byParty = {};
        for (const u of (c_run?.units?.values?.() ?? [])) c_byParty[u.party_id] = u;
        return c_session.fn_units().map((u) => {
            const c_ru = c_byParty[u.party];
            const c_st = c_ru?.status;
            const c_stack = (c_st?.stack ?? []).map((f) => f.mission_id);
            for (const s of (c_st?.sensors ?? [])) {
                if (typeof s?.m === 'string' && s.m !== '' && !c_stack.includes(s.m)) {
                    c_stack.push(s.m);
                }
            }
            const c_v = this.fn_vehicleByParty(u.party);
            return {
                party: u.party,
                role: u.role,
                vehicle_class: c_ru?.vehicle_class || c_v?.vehicleClass || undefined,
                active_mission: c_st?.mission_id ?? undefined,
                pause_stack: c_stack,
                pkg_hash: c_st?.pkg_hash ?? undefined,
            };
        });
    }

    /**
     * Run the MP-0493 classifier on bound -> edited. Returns the
     * LiveAmendResult, or null when it cannot run — no bound-doc
     * snapshot (a restored session), no edited doc, or a classifier
     * fault; the caller then keeps the MP-0429 dialog.
     */
    fn_liveAmendCheck(p_editedOp) {
        if (this.m_boundOp === null || this.m_session === null ||
            p_editedOp === null || p_editedOp === undefined) return null;
        try {
            return fn_liveAmend({
                bound_op: this.m_boundOp,
                edited_op: p_editedOp,
                inputs: this.fn_deploy()?.inputs,
                units: this.fn_amendUnits(),
            });
        } catch (e) {
            return null;
        }
    }

    /**
     * APPLY LIVE chosen: {a:"amend"} goes to EVERY bound unit — each
     * with its own role package, its own held base hash and the shared
     * new op hash (D-0226: op_hash is fleet state, a partial amend
     * partitions the fleet). The commit waits for every 'amended';
     * one refusal or one silence past the bound expires the amend
     * without effect — no commit ever goes out.
     */
    fn_applyLive(p_check) {
        const c_session = this.m_session;
        if (c_session === null || p_check === null || p_check === undefined) return;
        const c_run = c_session.fn_run();
        const c_byParty = {};
        for (const p of p_check.packages) c_byParty[p.party] = p;
        this.m_amend = {
            run: c_run,
            opHash: p_check.op_hash,
            doc: js_opStore.fn_getSnapshot().op,
            phase: 'amend',
            byParty: c_byParty,
            staged: {},
            pending: p_check.packages.map((p) => p.party),
            commitPending: [],
            committed: [],
            refused: {},
            sentAt: Date.now(),
            resent: false,
            reason: null,
        };
        for (const p of p_check.packages) {
            AndruavClientFacade.API_sendOpControl(p.party, fn_amendMsg({
                run: c_run, opHash: p_check.op_hash,
                base: p.base_hash, pkg: p.pkg, hash: p.hash,
            }));
        }
        js_gcsJournal.fn_noteOperator(c_run,
            `amend ${p_check.op_hash} units=${this.m_amend.pending.length}`);
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /** the in-flight/last amend record for the run view, or null. */
    fn_amendState() {
        const c_a = this.m_amend;
        if (c_a === null || this.m_session === null ||
            c_a.run !== this.m_session.fn_run()) return null;
        return c_a;
    }

    /** every bound unit staged -> the per-unit commit round goes out. */
    fn_amendSendCommit() {
        const c_a = this.m_amend;
        if (c_a === null || this.m_session === null) return;
        c_a.phase = 'commit';
        c_a.commitPending = Object.keys(c_a.staged);
        c_a.committed = [];
        c_a.sentAt = Date.now();
        c_a.resent = false;
        for (const p of c_a.commitPending) {
            AndruavClientFacade.API_sendOpControl(p,
                fn_commitMsg({ run: c_a.run, hash: c_a.staged[p] }));
        }
        js_gcsJournal.fn_noteOperator(c_a.run, 'amend commit sent');
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /**
     * The commit round settled (every 'committed'/'fail' in, or the
     * bound hit): the session's run identity moves to the amended op
     * hash — the run id never moves and no ABORT went out. A unit that
     * refused or never answered keeps the old package+oh: the documented
     * partition of LIVE-OPERATIONS.md §5, surfaced in the record.
     */
    fn_amendFinalize() {
        const c_a = this.m_amend;
        const c_session = this.m_session;
        if (c_a === null || c_session === null) return;
        for (const p of c_a.commitPending) {
            c_a.refused[p] = c_a.refused[p] ?? 'no answer';
        }
        c_a.commitPending = [];
        const c_d = c_session.fn_data();
        c_d.opHash = c_a.opHash;
        // the session's role packages become the amended wire packages
        // (the doc that was sent; the unit's held package is its own
        // merge — that hash arrives on 'committed' and the next 1087)
        const c_byRole = {};
        for (const p of Object.values(c_a.byParty)) {
            if (c_byRole[p.role] !== undefined) continue;
            const c_old = c_d.packages[p.role];
            c_byRole[p.role] = {
                ...(c_old ?? {}),
                role: p.role,
                vehicleClass: p.vehicle_class,
                pkg: p.pkg,
                hash: p.hash,
                ok: true,
            };
        }
        c_d.packages = { ...c_d.packages, ...c_byRole };
        for (const p of c_a.committed) {
            const u = c_session.fn_unit(p);
            if (u !== undefined) u.hash = c_a.staged[p];
        }
        c_a.phase = 'done';
        c_a.reason = (Object.keys(c_a.refused).length > 0)
            ? `commit refused: ${Object.entries(c_a.refused)
                .map(([p, w]) => `${p} (${w})`).join(', ')}`
            : null;
        // the deploy record's run identity follows the amended op —
        // the loaded doc IS the amended one now
        this.fn_setDeploy({ ...this.fn_deploy(), opHash: c_a.opHash });
        this.m_boundOp = c_a.doc;
        js_gcsJournal.fn_noteOperator(c_a.run,
            `amend ${c_a.opHash} committed units=${c_a.committed.length}`
            + (c_a.reason !== null ? ` — ${c_a.reason}` : ''));
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        if (c_a.reason !== null) {
            js_dialogs.fn_showAlertDialog({
                p_title: 'Live amend partly applied',
                p_message: `The run carries the amended operation, but ${c_a.reason}.`,
            });
        }
    }

    /** the amend died before any commit — nothing changed unit-side. */
    fn_amendFail(p_reason) {
        const c_a = this.m_amend;
        if (c_a === null) return;
        c_a.phase = 'failed';
        c_a.reason = p_reason;
        js_gcsJournal.fn_noteOperator(c_a.run, `amend failed: ${p_reason}`);
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        js_dialogs.fn_showAlertDialog({
            p_title: 'Live amend refused',
            p_message: `The change was not applied - ${p_reason}. The run continues unchanged.`,
        });
    }

    /** drop the record without touching the wire (superseded/reverted). */
    fn_amendDrop(p_reason) {
        const c_a = this.m_amend;
        this.m_amend = null;
        if (c_a !== null && this.m_session !== null && c_a.run === this.m_session.fn_run()) {
            js_gcsJournal.fn_noteOperator(c_a.run, `amend dropped: ${p_reason}`);
        }
    }

    /** resend the outstanding amend/commit messages once (half window). */
    fn_amendResend() {
        const c_a = this.m_amend;
        if (c_a === null) return;
        if (c_a.phase === 'amend') {
            for (const p of c_a.pending) {
                const c_pkg = c_a.byParty[p];
                if (c_pkg === undefined) continue;
                AndruavClientFacade.API_sendOpControl(p, fn_amendMsg({
                    run: c_a.run, opHash: c_a.opHash,
                    base: c_pkg.base_hash, pkg: c_pkg.pkg, hash: c_pkg.hash,
                }));
            }
        } else if (c_a.phase === 'commit') {
            for (const p of c_a.commitPending) {
                AndruavClientFacade.API_sendOpControl(p,
                    fn_commitMsg({ run: c_a.run, hash: c_a.staged[p] }));
            }
        }
    }

    /** the amend timeouts — driven by fn_tick (the rebind precedent). */
    fn_amendTick(p_nowMs) {
        const c_a = this.m_amend;
        if (c_a === null) return;
        if (this.m_session === null || c_a.run !== this.m_session.fn_run()) {
            this.m_amend = null;
            return;
        }
        if (c_a.phase !== 'amend' && c_a.phase !== 'commit') return;
        const c_pending = (c_a.phase === 'amend') ? c_a.pending : c_a.commitPending;
        if (c_pending.length === 0) return;
        if (c_a.resent !== true && p_nowMs - c_a.sentAt > C_AMEND_RESEND_MS) {
            c_a.resent = true;
            this.fn_amendResend();
            return;
        }
        if (p_nowMs - c_a.sentAt > C_AMEND_ACK_MS) {
            if (c_a.phase === 'amend') {
                // no commit goes out — every staged amend expires
                // unit-side and the run continues byte-identical
                this.fn_amendFail(`no answer from ${c_pending.join(', ')}`);
            } else {
                // commit stragglers keep the old package+oh — the
                // partition LIVE-OPERATIONS.md §5 documents; finalize
                // with them recorded as refused
                this.fn_amendFinalize();
            }
        }
    }

    /**
     * One 1094 reply fold for the amend round — called from fn_noteReply
     * BEFORE the session fold: an amend 'fail' must never flip a bound
     * unit's deploy phase. Returns true when the record consumed it.
     */
    fn_amendNoteReply(p_party, p_entry) {
        const c_a = this.m_amend;
        const c_session = this.m_session;
        if (c_a === null || c_session === null || c_a.run !== c_session.fn_run()) return false;
        if (c_a.phase === 'done' || c_a.phase === 'failed') return false;
        if (p_entry === null || typeof p_entry !== 'object' ||
            p_entry.run !== c_a.run || c_a.byParty[p_party] === undefined) return false;
        const c_a2 = p_entry.a;

        if (c_a2 === 'amended' && c_a.phase === 'amend' && c_a.pending.includes(p_party)) {
            if (typeof p_entry.hash !== 'string' || p_entry.hash === '') {
                this.fn_amendFail(`${p_party} answered 'amended' without a hash`);
                return true;
            }
            c_a.pending = c_a.pending.filter((p) => p !== p_party);
            c_a.staged[p_party] = p_entry.hash;
            if (c_a.pending.length === 0) this.fn_amendSendCommit();
            return true;
        }
        if (c_a2 === 'committed' && c_a.phase === 'commit' &&
            c_a.commitPending.includes(p_party)) {
            c_a.commitPending = c_a.commitPending.filter((p) => p !== p_party);
            c_a.committed.push(p_party);
            if (c_a.commitPending.length === 0) this.fn_amendFinalize();
            return true;
        }
        if (c_a2 === 'fail') {
            if (c_a.phase === 'amend') {
                // one refusal expires the whole amend — the commit
                // counts only units that ALL acknowledged (D-0226)
                this.fn_amendFail(`${p_party}: ${p_entry.why ?? 'refused'}`);
                return true;
            }
            if (c_a.phase === 'commit' &&
                (c_a.commitPending.includes(p_party) || c_a.committed.includes(p_party))) {
                c_a.commitPending = c_a.commitPending.filter((p) => p !== p_party);
                c_a.committed = c_a.committed.filter((p) => p !== p_party);
                c_a.refused[p_party] = p_entry.why ?? 'refused';
                if (c_a.commitPending.length === 0) this.fn_amendFinalize();
                return true;
            }
            return false;
        }
        return false;
    }

    /** the run identity (MP-0437/D10): the hash the packages carry —
     *  authored doc plus the deploy's bound input values. A hashing
     *  hiccup must never break deploy state. */
    fn_safeOpHash(p_op, p_inputs) {
        try { return fn_runOpHash(p_op, p_inputs ?? this.fn_deploy()?.inputs); } catch (e) { return ''; }
    }

    // ------------------------------------------------------------ vehicles

    /**
     * CAndruavUnit -> DeployVehicle (the pure core's view of a unit).
     * P6-05: the fleet roster is consulted too — its operation/run say
     * 'busy' even when no 1087 supervisor frame has arrived yet, its arm
     * flag wins when fresh (older than 5 s -> armedStale, does not
     * count), and its clock quality feeds the start matrix.
     */
    fn_vehicleOf(p_unit) {
        if (p_unit === null || p_unit === undefined) return null;
        const cls = fn_classFromAndruav(p_unit.m_VehicleType).vehicle;
        const sv = p_unit.m_Supervisor;
        const c_party = p_unit.getPartyID();
        const c_entry = js_fleetRoster.fn_entryForParty(c_party);

        let busy = {};
        if (c_entry !== null && c_entry !== undefined
            && c_entry.run_id !== '' && c_entry.state !== 'lost') {
            busy = {
                busyOp: c_entry.operation_name !== '' ? c_entry.operation_name : '?',
                busyState: c_entry.supervisor_state,
            };
        } else if (sv !== null && sv !== undefined &&
                   (sv.st === 'RUNNING' || sv.st === 'PAUSED' ||
                    (typeof sv.run === 'string' && sv.run !== ''))) {
            busy = { busyOp: (typeof sv.op === 'string' ? sv.op : '?'), busyState: sv.st };
        }

        // armed: a fresh roster arm flag beats the unit heartbeat copy;
        // a stale one is shown but does not count (P4A-09 start safety)
        let armed = p_unit.m_isArmed === true;
        let armedStale = false;
        if (c_entry !== null && c_entry !== undefined
            && typeof c_entry.is_armed === 'boolean') {
            armedStale = c_entry.age_ms > C_ARMED_STALE_MS;
            armed = c_entry.is_armed === true && !armedStale;
        }

        const c_schemas = p_unit.m_Capabilities?.state?.comm?.pkg_schemas;
        const c_ver = (typeof p_unit.fn_getVersion === 'function') ? p_unit.fn_getVersion() : undefined;
        return {
            party: c_party,
            name: p_unit.m_unitName || c_party,
            online: p_unit.m_IsShutdown !== true,
            vehicleClass: cls,
            isStatic: fn_isStaticUnit(p_unit),
            caps: p_unit.m_Capabilities?.caps ?? {},
            armed,
            armedStale,
            clockQuality: c_entry?.clock_quality,
            pkgSchemas: Array.isArray(c_schemas)
                ? c_schemas.filter((s) => typeof s === 'string') : undefined,
            deVersion: (typeof c_ver === 'string' && c_ver !== '' && c_ver !== 'unknown')
                ? c_ver : undefined,
            hasSupervisor: sv !== null && sv !== undefined,
            // MP-0509 — the FC autopilot id (AP field); the bind fit
            // flags non-ArduPilot units before PREPARE does
            autopilot: (typeof p_unit.m_autoPilot === 'number')
                ? p_unit.m_autoPilot : undefined,
            ...busy,
        };
    }

    /** online non-GCS units as DeployVehicle[] (the bind candidates). */
    fn_vehicles() {
        const list = js_session.fn_getAndruavUnitList();
        if (list === null || list === undefined) return [];
        const units = list.fn_getUnitsSorted() || [];
        const out = [];
        for (const u of units) {
            if (u === null || u === undefined || u.m_IsGCS === true) continue;
            const v = this.fn_vehicleOf(u);
            if (v !== null && v.online) out.push(v);
        }
        return out;
    }

    /**
     * AN-0229 — ask every online unit that has not reported a supervisor
     * yet for its 1087 status ({a:"status"}, 1086). An idle unit with no
     * package loaded pushes no 1087 by itself on older de_comm, so the
     * bind grid showed it as 'no supervisor' and could never bind it.
     * The wizard calls this on mount and on its 1 s tick; each unit is
     * asked at most once per C_SV_PROBE_MS. Returns the parties asked.
     */
    fn_probeSupervisors(p_nowMs) {
        const now = (typeof p_nowMs === 'number') ? p_nowMs : Date.now();
        const list = js_session.fn_getAndruavUnitList();
        if (list === null || list === undefined) return [];
        const asked = [];
        for (const u of (list.fn_getUnitsSorted() || [])) {
            if (u === null || u === undefined || u.m_IsGCS === true) continue;
            if (u.m_IsShutdown === true) continue;
            if (u.m_Supervisor !== null && u.m_Supervisor !== undefined) continue;
            const party = u.getPartyID();
            if (party === null || party === undefined) continue;
            const last = this.m_svProbeAt.get(party);
            if (last !== undefined && now - last < C_SV_PROBE_MS) continue;
            this.m_svProbeAt.set(party, now);
            AndruavClientFacade.API_supervisorAction(u, 'status');
            asked.push(party);
        }
        return asked;
    }

    fn_vehicleByParty(p_party) {
        const unit = js_session.fn_getAndruavUnitList()?.fn_getUnit(p_party);
        return this.fn_vehicleOf(unit);
    }

    // ------------------------------------------------------------ binding (opStore.deploy)

    /** THE binding — the opStore deploy slice Flow/Verify share (P6-05). */
    fn_binding() { return js_opStore.fn_getSnapshot().deploy.binding; }

    /** the wizard record: step + opHash + run + tStart + binding. */
    fn_deploy() { return js_opStore.fn_getSnapshot().deploy; }

    /** write a patch into the deploy slice. */
    fn_setDeploy(p_deploy) {
        js_opStore.fn_dispatch({ type: 'setDeploy', deploy: p_deploy });
    }

    /** rebuild party->role from the binding (fit checks need it live). */
    fn_partyRole() {
        const m = {};
        for (const [role, parties] of Object.entries(this.fn_binding())) {
            for (const p of parties) m[p] = role;
        }
        return m;
    }

    fn_fit(p_role, p_vehicle) {
        const op = js_operation.m_operation;
        if (op === null) return { party: p_vehicle.party, fit: false, reasons: [] };
        return fn_vehicleFitsRole(op, p_role, p_vehicle, this.fn_partyRole(),
            this.fn_rolePkgSchemas()[p_role]);
    }

    /**
     * MP-0509 — the de.package schema each role's compiled package
     * carries, learned by running the same compileOperation call
     * fn_compileAll makes ({fleet:true}, '$input.' values resolved).
     * Cached per loaded operation — the bind grid asks once per cell.
     * A role that does not compile maps to undefined: the fit then
     * reports 'schema unknown', never a blocker.
     */
    fn_rolePkgSchemas() {
        const op = js_operation.m_operation;
        if (op === null || op === undefined) return {};
        if (this.m_pkgSchemas !== null && this.m_pkgSchemas.op === op) {
            return this.m_pkgSchemas.map;
        }
        const c_binding = this.fn_binding();
        const c_vehicles = this.fn_vehicles();
        const byParty = {};
        for (const v of c_vehicles) byParty[v.party] = v;
        // MP-0335 — substitute bound '$input.' values first, like
        // fn_compileAll; the authored op is the fallback
        let c_op = op;
        try {
            const c_in = fn_deployResolveInputs(op, c_binding,
                this.fn_deploy()?.inputs, c_vehicles);
            if (c_in.ok === true && c_in.op !== undefined) c_op = c_in.op;
        } catch (e) { /* the authored op still predicts the schema */ }
        const map = {};
        for (const roleName of Object.keys(op.roles ?? {})) {
            const parties = c_binding[roleName] ?? [];
            const cls = fn_roleVehicleClass(op.roles[roleName], parties, byParty);
            const c_decl = op.roles[roleName]?.vehicle;
            const vehicle = cls.cls
                ?? (typeof c_decl === 'string' && c_decl !== 'any' ? c_decl : 'copter');
            const res = compileOperation(c_op, { role: roleName, vehicle }, { fleet: true });
            map[roleName] = (res.ok === true && res.package !== undefined)
                ? res.package.schema : undefined;
        }
        this.m_pkgSchemas = { op, map };
        return map;
    }

    /**
     * Write a new binding (P6-05): the store is the single source — the
     * Flow chips and the verifier context update from the same write.
     * P4A-09 L4: a live run's units hold the old fleet bind map, so a
     * changed binding ABORTs the run and drops the session — the next
     * PREPARE mints a fresh run id.
     */
    fn_setBinding(p_binding) {
        const c_state = js_opStore.fn_getSnapshot();
        if (fn_deployBindingEqual(c_state.deploy.binding, p_binding)) return;
        const c_hadSession = this.m_session !== null;
        this.m_compile = null;
        this.m_quickFly = null;   // MP-0504 — a binding edit ends any quick fly
        if (c_hadSession) {
            this.fn_sendAbort('binding changed');
            this.m_session = null;
            this.m_fleetStart = null;
            this.m_archived = false;
            this.m_startAborted = false;
            this.m_amend = null;
            this.m_boundOp = null;
            this.fn_grantClearAll();
        }
        js_opVerify.fn_clearAcks();      // a changed binding clears acks (P6-05)
        const c_op = c_state.op;
        this.fn_setDeploy({
            binding: p_binding,
            opHash: (c_op !== null) ? this.fn_safeOpHash(c_op) : '',
            run: '',
            tStart: 0,
            ...(c_hadSession ? { step: 'bind' } : {}),
        });
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /**
     * Check = bind here; a party serves one role, so binding it moves it
     * out of whichever role held it (the 'bound' fit reason is a draft
     * conflict, not a unit property). Uncheck = remove from this role.
     */
    fn_toggleBound(p_role, p_party) {
        const c_binding = this.fn_binding();
        const c_cur = c_binding[p_role] ?? [];
        if (c_cur.includes(p_party)) {
            this.fn_setBinding({
                ...c_binding,
                [p_role]: c_cur.filter((p) => p !== p_party),
            });
            return;
        }
        const c_next = {};
        for (const [r, parties] of Object.entries(c_binding)) {
            c_next[r] = parties.filter((p) => p !== p_party);
        }
        c_next[p_role] = [...(c_next[p_role] ?? []), p_party];
        this.fn_setBinding(c_next);
    }

    fn_setBound(p_role, p_parties) {
        this.fn_setBinding({ ...this.fn_binding(), [p_role]: [...p_parties] });
    }

    fn_suggest() {
        const op = js_operation.m_operation;
        if (op === null) return;
        this.fn_setBinding(fn_suggestBinding(op, this.fn_vehicles(), this.fn_rolePkgSchemas()));
    }

    // ------------------------------------------------------------ quick fly (MP-0504)

    /** the pure one-unit plan for `p_party` (eligible + binding/role/start). */
    fn_quickFlyPlan(p_party) {
        const op = js_operation.m_operation;
        if (op === null) {
            return { eligible: false, reasons: ['no operation loaded'], binding: {} };
        }
        return fn_quickFlyPlanCore(op, this.fn_vehicles(), p_party);
    }

    /** the unit's 1087 launch block as a grant view (no 1094 fold yet). */
    fn_unitLaunchView(p_party) {
        const c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit?.(p_party);
        return fn_launchView(c_unit?.m_Supervisor?.launch, null);
    }

    /**
     * Everything the Quick fly confirmation needs for `p_party`, computed
     * WITHOUT touching the verifier store: the pure plan, the deploy-grade
     * findings for the candidate binding (20-anchor dynamic merge), the
     * launch-grant view and the arm requirement. `errors` are
     * {path,message} — verifier errors and fit reasons alike; `warnings`
     * stay Finding objects so fn_quickFly can ack exactly what was shown.
     */
    fn_quickFlyPreview(p_party) {
        const c_plan = this.fn_quickFlyPlan(p_party);
        const c_vehicle = this.fn_vehicleByParty(p_party);
        const c_launch = this.fn_unitLaunchView(p_party);
        if (c_plan.eligible !== true) {
            return {
                plan: c_plan, vehicle: c_vehicle, launch: c_launch,
                errors: c_plan.reasons.map((m) => ({ path: 'quickFly', message: m })),
                warnings: [], needsArm: false,
            };
        }
        const op = js_operation.m_operation;
        const c_ctx = js_opVerify.fn_buildCtx(c_plan.binding);
        const c_sig = fn_dynSigPure(op, c_plan.binding);
        const c_live = fn_verifyOperation(op, c_ctx);
        const c_findings = fn_mergeDynamic(c_live, op, c_sig, js_opVerify.m_dyn,
            { running: js_opVerify.fn_dynRunning(), minAnchors: DEPLOY_ANCHORS });
        const c_errors = c_findings.filter((f) => f.sev === 'error')
            .map((f) => ({ path: f.path, message: `${f.rule}: ${f.msg}` }));
        const c_warnings = c_findings.filter((f) => f.sev === 'warning'
            && !js_opVerify.fn_isAcked(f));
        const c_byParty = {};
        for (const v of this.fn_vehicles()) c_byParty[v.party] = v;
        const c_cls = fn_roleVehicleClass(op.roles?.[c_plan.role],
            c_plan.binding[c_plan.role] ?? [], c_byParty);
        const c_needsArm = c_cls.cls !== undefined
            ? fn_roleNeedsArm(op, c_plan.role, c_cls.cls, c_plan.startMission) : false;
        return {
            plan: c_plan, vehicle: c_vehicle, launch: c_launch,
            errors: c_errors, warnings: c_warnings, needsArm: c_needsArm,
        };
    }

    /** the quick fly's live state for the Deploy tab ({party, role, phase, reason}). */
    fn_quickFlyState() { return this.m_quickFly; }

    /** the Map panel's 'Fly this on <unit>' link parks a party for the wizard. */
    fn_requestQuickFly(p_party) {
        if (typeof p_party !== 'string' || p_party === '') return;
        this.m_quickFlyPick = p_party;
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_consumeQuickFlyPick() {
        const c_pick = this.m_quickFlyPick;
        this.m_quickFlyPick = null;
        return c_pick;
    }

    fn_quickSet(p_patch) {
        if (this.m_quickFly === null) return;
        this.m_quickFly = { ...this.m_quickFly, ...p_patch };
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /** one operator journal line + the Deploy-tab reason; fires once per fly. */
    fn_quickFail(p_reason, p_run) {
        if (this.m_quickFly === null || this.m_quickFly.phase === 'failed') return;
        const c_run = (typeof p_run === 'string' && p_run !== '')
            ? p_run : (this.m_session?.fn_run() ?? 'quick-fly');
        const c_text = `quick fly ${this.m_quickFly.party}` +
            `${this.m_quickFly.role !== undefined ? ` ${this.m_quickFly.role}` : ''}: ${p_reason}`;
        this.m_quickFly = { ...this.m_quickFly, phase: 'failed', reason: p_reason };
        js_gcsJournal.fn_noteOperator(c_run, c_text);
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /** the existing arm command path, scoped to the one quick-fly unit. */
    fn_quickArm(p_party) {
        if (js_andruavAuth.fn_do_canControl?.() !== true) {
            return { ok: false, error: 'no arm permission' };
        }
        const c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit?.(p_party);
        const c_facade = js_session.fn_getAndruavFacade?.();
        if (c_unit === null || c_unit === undefined || c_facade?.API_do_Arm === undefined) {
            return { ok: false, error: 'unit is not available' };
        }
        c_facade.API_do_Arm(c_unit, true, false);
        return { ok: true };
    }

    /** why a pending quick fly cannot reach START (Deploy-tab reason). */
    fn_quickFailureReason(p_party, p_prepareFailed) {
        const u = this.m_session?.fn_unit(p_party);
        if (u === undefined) return 'unit is not in the run';
        if (u.phase === 'fail') {
            if (u.why === 'no answer') return 'no READY before timeout';
            return `PREPARE failed: ${u.why ?? 'failed'}`;
        }
        if (u.phase === 'ready' && u.needsArm === true && u.armed !== true) {
            return 'arm not confirmed';
        }
        if (u.fs?.gcs === 0) return 'gcs failsafe disabled (FS_GCS_ENABLE=0)';
        return p_prepareFailed === true ? 'unit is not READY' : 'no READY before timeout';
    }

    /**
     * MP-0504 — the confirmed one-drone fly: set the {role:[party]} binding,
     * ack exactly the warnings the confirmation listed, then run the normal
     * PREPARE. READY drives arm (needsArm only) and the fleet-start drive
     * sends START; every failure stops the chain with a Deploy-tab reason.
     */
    fn_quickFly(p_party, p_warnings) {
        const c_plan = this.fn_quickFlyPlan(p_party);
        if (c_plan.eligible !== true) {
            const c_reason = c_plan.reasons.join(' · ');
            this.m_quickFly = { party: p_party, phase: 'failed', reason: c_reason };
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
            return { ok: false, errors: [{ path: 'quickFly', message: c_reason }] };
        }
        this.fn_setBinding(c_plan.binding);
        for (const f of (p_warnings ?? [])) {
            if (f !== null && typeof f === 'object' && f.sev === 'warning') {
                js_opVerify.fn_setAck(f, true);
            }
        }
        this.m_quickFly = {
            party: p_party, role: c_plan.role,
            startMission: c_plan.startMission, phase: 'prepare', reason: null,
        };
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        const c_res = this.fn_prepare();
        if (c_res.ok !== true) {
            const c_reason = (c_res.errors ?? []).map((e) => e.message).join(' · ')
                || 'PREPARE failed';
            this.fn_quickFail(c_reason, 'quick-fly');
            return c_res;
        }
        if (c_plan.startMission !== undefined && c_plan.startMission !== '') {
            this.fn_setStartMission(c_plan.role, c_plan.startMission);
        }
        this.m_fleetStart = {
            missions: (c_plan.startMission !== undefined && c_plan.startMission !== '')
                ? { [c_plan.role]: c_plan.startMission } : {},
            deadline: Date.now() + DEPLOY_PREPARE_TIMEOUT_MS + C_TICK_MS + C_QUICK_ARM_TIMEOUT_MS,
            quick: { party: p_party, armSent: false, armSentAt: 0 },
        };
        this.fn_driveFleetStart();
        return { ok: true, errors: [] };
    }

    fn_validate() {
        const op = js_operation.m_operation;
        if (op === null) return { ok: false, errors: [{ path: 'operation', message: 'no operation loaded' }], partyRole: {}, roleClass: {} };
        const check = fn_validateBinding(op, this.fn_binding(), this.fn_vehicles(),
            this.fn_rolePkgSchemas());
        // MP-0335/DE-0015 — every declared input must be bound too
        check.errors.push(...fn_checkInputBindings(
            op, this.fn_binding(), this.fn_deploy()?.inputs, this.fn_vehicles()));
        check.ok = check.errors.length === 0;
        return check;
    }

    /**
     * TASK-P4A-12 — the op fences a bound vehicle installs at PREPARE:
     * every fence applying to its role (roles absent = all flying roles).
     * A static binding installs none - a static unit has no fence
     * manager. p_party may be null (the role-level count of the bind
     * section, before a vehicle is chosen).
     */
    fn_fenceCount(p_role, p_party) {
        const op = js_operation.m_operation;
        if (op === null || !Array.isArray(op.fences)) return 0;
        if (op.roles?.[p_role]?.vehicle === 'static') return 0;
        if (typeof p_party === 'string' && p_party !== '') {
            const v = this.fn_vehicleByParty(p_party);
            if (v !== null && v.isStatic === true) return 0;
        }
        return op.fences.reduce((n, f) => n + (fn_opFenceAppliesToRole(f, p_role) ? 1 : 0), 0);
    }

    // ------------------------------------------------------------ compile

    /**
     * One package per role ({fleet:true} -> de.package/2.2). The registry is
     * the first bound unit's capability view (P3-04); errors carry
     * {path, message} for verbatim display.
     */
    fn_compileAll() {
        const c_binding = this.fn_binding();
        const op = js_operation.m_operation;
        const out = { ok: false, packages: {}, errors: [] };
        if (op === null) {
            out.errors = [{ path: 'operation', message: 'no operation loaded' }];
            this.m_compile = out;
            return out;
        }
        const check = this.fn_validate();
        if (!check.ok) {
            out.errors = check.errors;
            this.m_compile = out;
            return out;
        }
        // MP-0335/DE-0015 — substitute bound '$input.' values before
        // compile; an unbound input was already refused by fn_validate,
        // a value outside the unit's candidates refuses here
        const c_in = fn_deployResolveInputs(
            op, c_binding, this.fn_deploy()?.inputs, this.fn_vehicles());
        if (!c_in.ok) {
            out.errors = c_in.errors;
            this.m_compile = out;
            return out;
        }
        const c_resolvedOp = c_in.op ?? op;
        const byParty = {};
        for (const v of this.fn_vehicles()) byParty[v.party] = v;

        out.ok = true;
        for (const roleName of Object.keys(op.roles ?? {})) {
            const parties = c_binding[roleName] ?? [];
            const cls = fn_roleVehicleClass(op.roles[roleName], parties, byParty);
            if (cls.cls === undefined) {
                out.ok = false;
                out.errors.push({ path: `roles.${roleName}`,
                    message: cls.error ?? `role '${roleName}' has no bound vehicle` });
                continue;
            }
            // every bound unit compiles against its own capability
            // registry (MP-0441/D14): the fleet package is shared and the
            // same-class rule keeps the fleet homogeneous, but a mixed
            // fleet can still carry an action a later unit cannot run
            const c_unitList = js_session.fn_getAndruavUnitList();
            let res = null;
            let c_allUnitsOk = true;
            for (const party of parties) {
                const unit = c_unitList?.fn_getUnit(party);
                const registry = (unit?.m_Capabilities)
                    ? fn_registryFromUnitCaps(unit.m_Capabilities, party)
                    : fn_registryFromStub();
                const c_unitRes = compileOperation(c_resolvedOp, { role: roleName, vehicle: cls.cls },
                    { fleet: true, registry });
                if (res === null) res = c_unitRes;
                if (!c_unitRes.ok || c_unitRes.package === undefined) {
                    c_allUnitsOk = false;
                    out.errors.push(...c_unitRes.errors);
                }
            }
            if (!c_allUnitsOk || res === null) {
                out.ok = false;
                continue;
            }
            const wire = fn_packageWire(res.package);
            // TASK-P5-03 — the package-level rules gate what actually leaves
            const c_pkgErrors = js_opVerify.fn_packageErrors(wire);
            if (c_pkgErrors.length > 0) {
                out.ok = false;
                out.errors.push(...c_pkgErrors.map((f) => ({
                    path: `roles.${roleName}.package${f.path !== '' ? '.' + f.path : ''}`,
                    message: `${f.rule}: ${f.msg}`,
                })));
                continue;
            }
            out.packages[roleName] = {
                role: roleName,
                vehicleClass: cls.cls,
                pkg: wire.pkg,
                hash: wire.hash,
                missions: fn_roleMissions(op, roleName),
                errors: res.errors,
                warnings: res.warnings,
                ok: true,
            };
        }
        this.m_compile = out;
        return out;
    }

    // ------------------------------------------------------------ session

    fn_session() { return this.m_session; }
    fn_runId() { return this.m_session ? this.m_session.fn_run() : null; }

    /** the wizard's Next gates, computed for the current state. */
    fn_gates() {
        const c_session = this.m_session;
        return {
            bindingOk: this.fn_validate().ok,
            verifyOk: js_opVerify.fn_gate().ok && js_opVerify.fn_dynRunning() !== true,
            allReady: c_session !== null && c_session.fn_units().length > 0
                && c_session.fn_units().every((u) => u.phase === 'ready'),
            fsFlagged: c_session !== null
                && c_session.fn_units().some((u) => u.fs !== undefined && u.fs.gcs === 0),
            allStarted: c_session !== null && c_session.fn_allStarted(),
        };
    }

    /** draft binding differs from the live session's — always false after
     *  L4 aborts on the edit itself; kept for the wizard's notice text. */
    fn_bindingChanged() {
        return this.m_session !== null
            && !fn_deployBindingEqual(this.fn_binding(), this.m_session.fn_data().binding);
    }

    /**
     * Validate + compile, mint the run id, persist and send PREPARE to every
     * bound vehicle. Returns {ok, errors[]} - errors abort before any send.
     * A live session is aborted first (redeploy or a binding the L4 rule
     * could not catch — e.g. a session restored under an older binding).
     */
    fn_prepare() {
        const op = js_operation.m_operation;
        if (op === null) return { ok: false, errors: [{ path: 'operation', message: 'no operation loaded' }] };
        const c_binding = this.fn_binding();

        // TASK-P5-01 / VG-03 — the ONE deploy verdict runs before any
        // PREPARE leaves: errors block outright, warnings block until
        // the operator ticked each one, a template run must exist at
        // the full 20 anchors and not be running/failed. Re-verified
        // against the STORE binding so the verdict is current.
        const c_verdict = js_opVerify.fn_deployVerdict(c_binding);
        if (c_verdict.ok !== true) {
            return { ok: false, errors: c_verdict.errors };
        }

        if (this.m_session !== null) {
            // re-PREPARE — a new run every time; the old run is aborted
            this.fn_sendAbort('redeploy');
            this.m_session = null;
            this.m_fleetStart = null;   // a fresh PREPARE cancels a pending tab start
            this.m_archived = false;
            this.m_startAborted = false;
            this.m_amend = null;
            this.m_boundOp = null;
            this.fn_grantClearAll();
        }

        const compiled = this.fn_compileAll();
        if (!compiled.ok) return { ok: false, errors: compiled.errors };

        const opHash = compiled.packages[Object.keys(compiled.packages)[0]]
            ? JSON.parse(compiled.packages[Object.keys(compiled.packages)[0]].pkg).op_hash
            : '';
        const run = fn_newRunId();
        const byParty = {};
        for (const v of this.fn_vehicles()) byParty[v.party] = v;

        const units = [];
        for (const [role, parties] of Object.entries(c_binding)) {
            const pkg = compiled.packages[role];
            for (const p of parties) {
                const v = byParty[p];
                units.push({
                    party: p, role, phase: 'pending',
                    armed: v ? v.armed : false,
                    armedStale: v ? v.armedStale : false,
                    needsArm: fn_roleNeedsArm(op, role, pkg?.vehicleClass, pkg?.startMission),
                });
            }
        }

        this.m_session = new CDeploySession({
            op: op.op, opHash, run,
            binding: JSON.parse(JSON.stringify(c_binding)),
            packages: compiled.packages,
            units,
        });
        // MP-0494 — the doc this run is bound to; the liveAmend
        // classifier diffs it against later edits
        this.m_boundOp = JSON.parse(JSON.stringify(op));
        this.m_archived = false;
        this.m_startAborted = false;
        this.m_lastStatusAt = Date.now();
        this.fn_setDeploy(fn_deployPrepared(this.fn_deploy(), run, opHash));
        this.fn_persist();
        this.fn_armTimer();

        // the whole bind map goes to every unit (a vehicle checks its own
        // party -> role and learns its fleet peers from the rest)
        const bind = {};
        for (const [role, parties] of Object.entries(c_binding)) {
            for (const p of parties) bind[p] = role;
        }
        const now = Date.now();
        for (const u of units) {
            const pkg = compiled.packages[u.role];
            AndruavClientFacade.API_sendOpControl(u.party, fn_prepareMsg({
                op: op.op, opHash, run, bind, pkg: pkg.pkg, hash: pkg.hash,
            }));
            this.m_session.fn_markSent(u.party, now);
        }
        js_gcsJournal.fn_noteOperator(run,
            `prepare op=${op.op} units=${units.map((u) => u.party).join(',')}`);
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        return { ok: true, errors: [] };
    }

    /** resend PREPARE to one vehicle after a timeout/fail. */
    fn_retry(p_party) {
        if (this.m_session === null) return;
        const u = this.m_session.fn_unit(p_party);
        if (u === undefined) return;
        const pkg = this.m_session.fn_data().packages[u.role];
        const bind = {};
        for (const [role, parties] of Object.entries(this.m_session.fn_data().binding)) {
            for (const p of parties) bind[p] = role;
        }
        AndruavClientFacade.API_sendOpControl(p_party, fn_prepareMsg({
            op: this.m_session.fn_data().op,
            opHash: this.m_session.fn_data().opHash,
            run: this.m_session.fn_run(),
            bind, pkg: pkg.pkg, hash: pkg.hash,
        }));
        this.m_session.fn_markSent(p_party, Date.now());
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /**
     * Refresh the armed flags the session checks against (m_isArmed /
     * roster state move without 1094 traffic). A stale arm report does
     * not count as armed (P6-05).
     */
    fn_syncArmed() {
        if (this.m_session === null) return;
        let changed = false;
        for (const u of this.m_session.fn_units()) {
            const v = this.fn_vehicleByParty(u.party);
            if (v !== null) {
                changed = this.m_session.fn_noteArmed(u.party, v.armed, v.armedStale === true) || changed;
            }
        }
        if (changed) js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_canStart() {
        if (this.m_session === null) return false;
        this.fn_syncArmed();
        return this.m_session.fn_canStart();
    }

    /**
     * The operator's per-role start-mission pick (start step). Stored on
     * the session package so the START wire message and the arm
     * exemption both follow the pick; needsArm is recomputed per bound
     * unit (a sensor start mission exempts arming, S12).
     */
    fn_setStartMission(p_role, p_mission) {
        const c_session = this.m_session;
        if (c_session === null) return;
        const c_pkg = c_session.fn_data().packages[p_role];
        if (c_pkg === undefined) return;
        c_pkg.startMission = (typeof p_mission === 'string' && p_mission !== '')
            ? p_mission : undefined;
        const op = js_operation.m_operation;
        if (op !== null) {
            for (const u of c_session.fn_units()) {
                if (u.role === p_role) {
                    u.needsArm = fn_roleNeedsArm(op, p_role, c_pkg.vehicleClass, c_pkg.startMission);
                }
            }
        }
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /**
     * START the fleet: t_start = now_fleet + 5 s on the GCS's
     * server-synced clock; units without fleet time fall back to
     * start_in_ms from receipt. p_startMissions = {role: mission} overrides
     * (missing roles use the package's op.start mission).
     * All-or-nothing (L1): any post-START failure aborts the run — see
     * fn_checkStartBroken.
     */
    fn_sendStart(p_startMissions) {
        if (this.m_session === null) return { ok: false, error: 'no deploy session' };
        this.fn_syncArmed();   // fresh arm check right before the send
        if (!this.m_session.fn_canStart()) {
            return { ok: false, error: 'fleet is not READY/armed' };
        }
        const fc = js_fleetClock.fn_nowFleet();
        const t_start = fc.tq >= 1 ? fc.ms + DEPLOY_START_IN_MS : undefined;
        const start = {};
        for (const [role, pkg] of Object.entries(this.m_session.fn_data().packages)) {
            const pick = p_startMissions?.[role] ?? pkg.startMission;
            if (pick !== undefined && pick !== '') start[role] = pick;
        }
        const ms = fn_startMsg({ run: this.m_session.fn_run(), tStart: t_start,
            startInMs: DEPLOY_START_IN_MS, start });
        for (const u of this.m_session.fn_units()) {
            AndruavClientFacade.API_sendOpControl(u.party, ms);
            this.m_session.fn_markStarting(u.party);
        }
        this.m_session.fn_data().tStart = t_start;
        this.m_session.fn_noteStartSent(Date.now());
        this.m_startAborted = false;
        js_gcsJournal.fn_noteOperator(this.m_session.fn_run(),
            `start t_start=${t_start ?? 'now'}`);
        this.fn_setDeploy(fn_deployStarted(this.fn_deploy(), t_start ?? 0));
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        return { ok: true, tStart: t_start };
    }

    /**
     * P4A-09 — a fleet start from outside the wizard (the unit tab's
     * Start/Start-with): a de.package/2.2 package refuses the plain
     * 1086 'start', so this runs the 1094 cycle instead - fn_prepare
     * mints a FRESH run id (fleet runs are single-use, so a restart is
     * always a re-PREPARE over the stored binding) and fn_sendStart
     * fires the moment every bound unit reports ready+armed, driven by
     * fn_driveFleetStart on the tick and each 1094 reply.
     * p_startMissions = {role: mission} overrides (the tab's pick);
     * absent roles take the package's op.start mission.
     * Returns {ok, errors?|error?} - ok only means PREPARE went out;
     * the START outcome surfaces on the deploy matrix like the wizard's.
     */
    fn_startFleet(p_startMissions) {
        const res = this.fn_prepare();
        if (res.ok !== true) return res;
        this.m_fleetStart = {
            missions: (p_startMissions !== null &&
                       typeof p_startMissions === 'object')
                ? { ...p_startMissions } : {},
            deadline: Date.now() + DEPLOY_PREPARE_TIMEOUT_MS + C_TICK_MS,
        };
        this.fn_driveFleetStart();
        return { ok: true };
    }

    /** fires a pending unit-tab fleet start once the fleet is READY. */
    fn_driveFleetStart() {
        const p = this.m_fleetStart;
        if (p === null || this.m_session === null) return;
        this.fn_syncArmed();
        const c_quick = p.quick;
        if (c_quick !== undefined && c_quick !== null) {
            const c_unit = this.m_session.fn_unit(c_quick.party);
            if (c_unit !== undefined && c_unit.phase === 'ready'
                && c_unit.needsArm === true && c_unit.armed !== true) {
                if (c_quick.armSent !== true) {
                    const c_arm = this.fn_quickArm(c_quick.party);
                    if (c_arm.ok !== true) {
                        this.m_fleetStart = null;
                        this.fn_quickFail(c_arm.error ?? 'arm failed');
                        return;
                    }
                    c_quick.armSent = true;
                    c_quick.armSentAt = Date.now();
                    this.fn_quickSet({ phase: 'arm' });
                    return;
                }
                if (Date.now() - (c_quick.armSentAt ?? Date.now()) > C_QUICK_ARM_TIMEOUT_MS) {
                    this.m_fleetStart = null;
                    this.fn_quickFail('arm not confirmed');
                    return;
                }
            }
        }
        if (this.m_session.fn_canStart()) {
            this.m_fleetStart = null;
            const res = this.fn_sendStart(p.missions);
            if (res.ok !== true) {
                js_gcsJournal.fn_noteOperator(this.m_session.fn_run(),
                    `fleet start: ${res.error ?? 'start failed'}`);
                if (c_quick !== undefined && c_quick !== null) {
                    this.fn_quickFail(res.error ?? 'start failed');
                }
            } else if (c_quick !== undefined && c_quick !== null) {
                this.fn_quickSet({ phase: 'start' });
            }
            return;
        }
        const failed = this.m_session.fn_prepareSettled() &&
            !this.m_session.fn_units().every((u) => u.phase === 'ready');
        if (failed === true || Date.now() > p.deadline) {
            this.m_fleetStart = null;
            if (c_quick !== undefined && c_quick !== null) {
                this.fn_quickFail(this.fn_quickFailureReason(c_quick.party, failed === true));
            } else {
                js_gcsJournal.fn_noteOperator(this.m_session.fn_run(),
                    'fleet start: not all units ready - START not sent');
            }
        }
    }

    /** ABORT every bound vehicle. */
    fn_sendAbort(p_why) {
        if (this.m_session === null) return;
        js_gcsJournal.fn_noteOperator(this.m_session.fn_run(),
            `abort why=${p_why ?? ''}`);
        const ms = fn_abortMsg({ run: this.m_session.fn_run(), why: p_why });
        for (const u of this.m_session.fn_units()) {
            AndruavClientFacade.API_sendOpControl(u.party, ms);
        }
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /**
     * The wizard's ABORT / "new deploy": sends {a:"abort"} for the live
     * run (if any) and returns the wizard to Bind, keeping the binding
     * draft so the operator can re-prepare.
     */
    fn_abortWizard(p_why) {
        const c_deploy = this.fn_deploy();
        const c_res = fn_deployAbort(c_deploy);
        if (this.m_session !== null) {
            this.fn_sendAbort(p_why ?? (c_res.run !== '' ? c_res.run : 'operator'));
            this.m_session = null;
            this.m_fleetStart = null;
            this.m_quickFly = null;
            this.m_amend = null;
            this.m_boundOp = null;
        }
        this.fn_grantClearAll();
        this.m_compile = null;
        this.m_archived = false;
        this.m_startAborted = false;
        this.fn_setDeploy({ ...c_res.state, binding: c_deploy.binding });
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /**
     * Restore after a GCS reload/restart: ask every bound unit for its
     * state in this run; {a:"status"} replies rebuild the matrix.
     */
    fn_sendStatus() {
        if (this.m_session === null) return;
        const ms = fn_statusMsg({ run: this.m_session.fn_run() });
        for (const u of this.m_session.fn_units()) {
            AndruavClientFacade.API_sendOpControl(u.party, ms);
        }
    }

    // ------------------------------------------------ P4F-06 launch grants

    /** this GCS's party id (the grant's `gcs` field). */
    fn_ownGcs() {
        const c_ws = js_session.fn_getAndruavWS();
        return (c_ws !== null && c_ws !== undefined && typeof c_ws.partyID === 'string')
            ? c_ws.partyID : 'gcs';
    }

    /** the operator display name (the grant's `by` — display only). */
    fn_ownName() {
        return (typeof js_andruavAuth.m_username === 'string' && js_andruavAuth.m_username !== '')
            ? js_andruavAuth.m_username : this.fn_ownGcs();
    }

    /** the role's compiled package `launch` block (parsed), or null. */
    fn_roleLaunchJson(p_role) {
        const c_pkg = this.m_session?.fn_data().packages[p_role];
        if (c_pkg === undefined || typeof c_pkg.pkg !== 'string') return null;
        try {
            const c_j = JSON.parse(c_pkg.pkg);
            return (c_j !== null && typeof c_j === 'object' && c_j.launch !== null
                && typeof c_j.launch === 'object') ? c_j.launch : null;
        } catch (e) { return null; }
    }

    /** session units whose role package carries a launch envelope. */
    fn_launchUnits() {
        if (this.m_session === null) return [];
        return this.m_session.fn_units().filter(
            (u) => this.fn_roleLaunchJson(u.role) !== null);
    }

    /**
     * The normalized grant view for a unit (spec §2): the 1087
     * sv.launch block is authoritative, the session's 1094 grant fold is
     * the fallback. Null while nothing was ever reported.
     */
    fn_launchView(p_party) {
        const c_u = this.m_session?.fn_unit(p_party);
        const c_sv = js_session.fn_getAndruavUnitList()
            ?.fn_getUnit(p_party)?.m_Supervisor;
        return fn_launchView(c_sv?.launch, c_u?.grant ?? null);
    }

    /** authorize/revoke resend loop entry for a party (null = none). */
    fn_launchPending(p_party) {
        const e = this.m_grantPending.get(p_party);
        return (e === undefined) ? null : { kind: e.kind, sends: e.sends, exhausted: e.exhausted };
    }

    /** stop a party's resend loop (a matching reply arrived / teardown). */
    fn_grantClear(p_party) {
        const e = this.m_grantPending.get(p_party);
        if (e !== undefined && e.timer !== null) clearTimeout(e.timer);
        this.m_grantPending.delete(p_party);
    }

    fn_grantClearAll() {
        for (const e of this.m_grantPending.values()) {
            if (e.timer !== null) clearTimeout(e.timer);
        }
        this.m_grantPending.clear();
    }

    /** the fold's grant id matches ours (a status fold carries only the
     *  id8 prefix — accept either direction). */
    fn_grantIdMatch(p_a, p_b) {
        return typeof p_a === 'string' && typeof p_b === 'string'
            && p_a !== '' && p_b !== ''
            && (p_a === p_b || p_a.startsWith(p_b) || p_b.startsWith(p_a));
    }

    /**
     * Send `p_msg` (authorize or revoke_launch) to `p_party` now and
     * resend every C_GRANT_RESEND_MS until a grant reply for `p_grantId`
     * resolves the entry or the send budget is spent. `p_satisfied`
     * decides whether a fresh grant fold ends the loop (fn_noteReply
     * calls it).
     */
    fn_grantSend(p_party, p_kind, p_msg, p_grantId, p_satisfied) {
        this.fn_grantClear(p_party);
        const c_max = (p_kind === 'revoke') ? C_REVOKE_SENDS_MAX : C_GRANT_SENDS_MAX;
        const entry = { kind: p_kind, sends: 0, exhausted: false, timer: null,
            grantId: p_grantId };
        this.m_grantPending.set(p_party, entry);
        const fn_step = () => {
            if (this.m_session === null) { this.m_grantPending.delete(p_party); return; }
            const c_u = this.m_session.fn_unit(p_party);
            if (c_u !== undefined && c_u.grant !== undefined
                && this.fn_grantIdMatch(c_u.grant.id, p_grantId)
                && p_satisfied(c_u.grant) === true) {
                this.m_grantPending.delete(p_party);
                js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
                return;
            }
            entry.sends += 1;
            entry.timer = null;
            AndruavClientFacade.API_sendOpControl(p_party, p_msg);
            if (entry.sends >= c_max) {
                entry.exhausted = true;
            } else {
                entry.timer = setTimeout(fn_step, C_GRANT_RESEND_MS);
            }
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        };
        fn_step();
    }

    /**
     * Authorize an unattended launch on `p_party` (P4F-06): mint the
     * grant bound to this run/envelope, journal the OPERATOR line and
     * resend until the unit answers. `p_choice` = {validForS?}.
     */
    fn_authorizeLaunch(p_party, p_choice) {
        if (this.m_session === null) return { ok: false, error: 'no deploy session' };
        const c_u = this.m_session.fn_unit(p_party);
        if (c_u === undefined) return { ok: false, error: 'unit is not in this run' };
        const c_launch = this.fn_roleLaunchJson(c_u.role);
        if (c_launch === null) return { ok: false, error: 'role has no launch envelope' };
        let c_grant;
        try {
            c_grant = fn_buildGrant({ launch: c_launch }, c_u.role, p_party,
                this.m_session.fn_run(), {
                    validForS: p_choice?.validForS,
                    by: this.fn_ownName(), gcs: this.fn_ownGcs(),
                });
        } catch (e) {
            return { ok: false, error: e?.message ?? 'grant build failed' };
        }
        js_gcsJournal.fn_noteOperator(this.m_session.fn_run(),
            `authorize launch ${p_party} grant=${c_grant.id.slice(0, 8)}`
            + ` valid=${c_grant.valid_for_s} uses=${c_grant.max_launches} by=${c_grant.by}`);
        this.fn_grantSend(p_party, 'authorize',
            fn_authorizeMsg({ run: this.m_session.fn_run(), grant: c_grant }),
            c_grant.id,
            (g) => g !== undefined && (g.st === 'valid' || g.st === 'rejected'));
        return { ok: true, grant: c_grant };
    }

    /**
     * Revoke the unit's launch grant. `p_run`/`p_grantId` may come from
     * the card's 1087 view (the wire carries the id8 prefix; the unit
     * accepts it) — the session's fold is the fallback. Resends until
     * the unit reports void/used (bounded by C_REVOKE_SENDS_MAX).
     */
    fn_revokeLaunch(p_party, p_run, p_grantId) {
        const c_run = (typeof p_run === 'string' && p_run !== '')
            ? p_run : this.m_session?.fn_run();
        if (c_run === undefined || c_run === '') return { ok: false, error: 'no run' };
        const c_grantId = (typeof p_grantId === 'string' && p_grantId !== '')
            ? p_grantId : this.m_session?.fn_unit(p_party)?.grant?.id;
        if (typeof c_grantId !== 'string' || c_grantId === '') {
            return { ok: false, error: 'no grant to revoke' };
        }
        js_gcsJournal.fn_noteOperator(c_run,
            `revoke launch ${p_party} grant=${c_grantId.slice(0, 8)}`);
        this.fn_grantSend(p_party, 'revoke',
            fn_revokeLaunchMsg({ run: c_run, grantId: c_grantId }),
            c_grantId,
            (g) => g !== undefined && (g.st === 'void' || g.st === 'used' || g.st === 'rejected'));
        return { ok: true };
    }

    /** the map preview of one card's envelope (null clears it). */
    fn_launchPreview(p_party) {
        const c_next = (typeof p_party === 'string' && p_party !== '') ? p_party : null;
        if (c_next === this.m_launchPreview) return;
        this.m_launchPreview = c_next;
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /** the preview's drawable data: envelope polygon + unit position. */
    fn_launchPreviewData() {
        if (this.m_launchPreview === null || this.m_session === null) return null;
        const c_u = this.m_session.fn_unit(this.m_launchPreview);
        if (c_u === undefined) return null;
        const c_launch = this.fn_roleLaunchJson(c_u.role);
        const c_area = c_launch?.envelope?.area;
        if (!Array.isArray(c_area) || c_area.length < 3) return null;
        const c_unitPos = js_fleetRoster.fn_entryForParty(this.m_launchPreview)?.position;
        return {
            party: this.m_launchPreview,
            points: c_area,
            unitPos: (Array.isArray(c_unitPos) && c_unitPos.length >= 2)
                ? c_unitPos : undefined,
        };
    }

    // ------------------------------------------------ MP-0497 unit replace

    /**
     * The in-flight/last replace record for the run view, or null. A
     * record whose run no longer matches the live session reads as null
     * (a new deploy or an abort retires it).
     */
    fn_replaceState() {
        const c_r = this.m_replace;
        if (c_r === null || this.m_session === null ||
            c_r.run !== this.m_session.fn_run()) return null;
        return c_r;
    }

    /**
     * MP-0497 — the free units that can take over `p_fromParty`'s role
     * inside the live run. A candidate must share the role's vehicle
     * class, pass every fit rule of the bind grid (fn_vehicleFitsRole:
     * type, requires, schema, not busy with another op) and compile the
     * role package against its OWN capability registry — the MP-0441
     * rule that every bound unit compiles against its own advert. Units
     * already bound to the run, the replaced unit itself and units whose
     * engine is RUNNING/PAUSED (PREPARE would refuse them) are out.
     */
    fn_replaceCandidates(p_fromParty) {
        const c_session = this.m_session;
        if (c_session === null) return [];
        const c_from = c_session.fn_unit(p_fromParty);
        if (c_from === undefined || typeof c_from.role !== 'string' || c_from.role === '') return [];
        const c_op = js_operation.m_operation;
        if (c_op === null || c_op === undefined) return [];
        const c_d = c_session.fn_data();
        const c_vehicles = this.fn_vehicles();
        const c_byParty = {};
        for (const v of c_vehicles) c_byParty[v.party] = v;
        // the class the replaced unit compiles as: the role's concrete
        // vehicle, else the 'from' unit's own class ('any' roles)
        const c_roleClass = fn_roleVehicleClass(
            c_op.roles?.[c_from.role], [p_fromParty], c_byParty).cls;
        if (c_roleClass === undefined) return [];
        const c_bound = new Set();
        const c_partyRole = {};
        for (const [role, parties] of Object.entries(c_d.binding)) {
            for (const p of parties) { c_bound.add(p); c_partyRole[p] = role; }
        }
        // the inputs-resolved op the packages were compiled from (MP-0335)
        let c_resolvedOp = c_op;
        try {
            const c_in = fn_deployResolveInputs(c_op, c_d.binding,
                this.fn_deploy()?.inputs, c_vehicles);
            if (c_in.ok === true && c_in.op !== undefined) c_resolvedOp = c_in.op;
        } catch (e) { /* fall back to the authored op */ }
        const c_unitList = js_session.fn_getAndruavUnitList();
        const out = [];
        for (const v of c_vehicles) {
            if (v.party === p_fromParty || c_bound.has(v.party)) continue;
            const c_cls = v.isStatic === true ? 'static' : v.vehicleClass;
            if (c_cls !== c_roleClass) continue;
            if (v.hasSupervisor === false) continue;
            if (v.busyState === 'RUNNING' || v.busyState === 'PAUSED') continue;
            if (fn_vehicleFitsRole(c_op, c_from.role, v, c_partyRole,
                this.fn_rolePkgSchemas()[c_from.role]).fit !== true) continue;
            const c_unit = c_unitList?.fn_getUnit?.(v.party);
            const c_registry = (c_unit?.m_Capabilities !== null && c_unit?.m_Capabilities !== undefined)
                ? fn_registryFromUnitCaps(c_unit.m_Capabilities, v.party)
                : fn_registryFromStub();
            const c_res = compileOperation(c_resolvedOp,
                { role: c_from.role, vehicle: c_roleClass },
                { fleet: true, registry: c_registry });
            if (c_res.ok !== true || c_res.package === undefined) continue;
            out.push({ party: v.party, name: v.name, vehicleClass: c_cls });
        }
        return out;
    }

    /**
     * MP-0497 — replace `p_fromParty` with `p_toParty` inside the live
     * run (LIVE-OPERATIONS.md §6): PREPARE with the role package and
     * the running run id to the new unit, then rebind to every other
     * bound unit, then the late-join START. Every step failure stops
     * the action — no ABORT ever goes out; the reason lands in
     * fn_replaceState() and the GCS journal.
     */
    fn_replaceUnit(p_fromParty, p_toParty) {
        const c_session = this.m_session;
        if (c_session === null) return { ok: false, error: 'no deploy session' };
        const c_active = this.fn_replaceState();
        if (c_active !== null && c_active.phase !== 'done' && c_active.phase !== 'failed') {
            return { ok: false, error: 'a replace is already in progress' };
        }
        const c_from = c_session.fn_unit(p_fromParty);
        if (c_from === undefined) return { ok: false, error: 'unit is not in this run' };
        const c_role = c_from.role;
        if (typeof c_role !== 'string' || c_role === '') {
            return { ok: false, error: 'unit has no role' };
        }
        if (c_session.fn_allStarted() !== true) {
            return { ok: false, error: 'the run has not started' };
        }
        const c_d = c_session.fn_data();
        const c_pkg = c_d.packages[c_role];
        if (c_pkg === undefined) return { ok: false, error: `no package for role '${c_role}'` };
        const c_pick = this.fn_replaceCandidates(p_fromParty)
            .find((c) => c.party === p_toParty);
        if (c_pick === undefined) {
            return { ok: false, error: 'unit cannot take this role' };
        }
        const c_op = js_operation.m_operation;
        if (c_op === null || c_op === undefined) return { ok: false, error: 'no operation loaded' };

        // the fleet's new bind map: X out, Y in — the same map the
        // running units will hold after the rebind round
        const c_binding = fn_bindingReplace(c_d.binding, c_role, p_fromParty, p_toParty);
        const c_bind = {};
        for (const [role, parties] of Object.entries(c_binding)) {
            for (const p of parties) c_bind[p] = role;
        }
        const c_run = c_session.fn_run();
        AndruavClientFacade.API_sendOpControl(p_toParty, fn_prepareMsg({
            op: c_d.op, opHash: c_d.opHash, run: c_run,
            bind: c_bind, pkg: c_pkg.pkg, hash: c_pkg.hash,
        }));
        this.m_replace = {
            from: p_fromParty, to: p_toParty, role: c_role, run: c_run,
            phase: 'prepare', reason: null, ready: null,
            rebound: [], refused: [], pending: [],
            sentAt: Date.now(), rebindSentAt: 0, startSentAt: 0, resent: false,
        };
        js_gcsJournal.fn_noteOperator(c_run,
            `replace ${p_fromParty} -> ${p_toParty} role=${c_role}`);
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        return { ok: true };
    }

    /** one replace reply — true when the record consumed it. Called
     *  from fn_noteReply BEFORE the session fold: a rebind 'fail' must
     *  never flip a bound unit's deploy phase. */
    fn_replaceNoteReply(p_party, p_entry) {
        const c_r = this.m_replace;
        const c_session = this.m_session;
        if (c_r === null || c_session === null || c_r.run !== c_session.fn_run()) return false;
        const c_a = p_entry?.a;
        if (c_r.phase === 'failed' || p_entry?.run !== c_r.run) return false;
        // after 'done' the record stays for the part-applied surface;
        // swallow only a stray duplicate 'ready' from the replacement —
        // fn_foldReady would regress its committed 'started' row to
        // 'ready' and fn_startBroken could then ABORT the run. 'fail' /
        // 'started' / 'grant' still fold into the session normally.
        if (c_r.phase === 'done') {
            return p_party === c_r.to && c_a === 'ready';
        }

        if (c_a === 'ready' && p_party === c_r.to && c_r.phase === 'prepare') {
            c_r.ready = p_entry;
            c_r.phase = 'rebind';
            // every still-bound unit except the replaced one swaps X for Y
            c_r.pending = c_session.fn_units()
                .map((u) => u.party)
                .filter((p) => p !== c_r.from && p !== c_r.to);
            c_r.rebound = [];
            c_r.refused = [];
            c_r.rebindSentAt = Date.now();
            js_operatorActions.fn_rebindRun(c_r.run, c_r.role, c_r.from, c_r.to,
                c_r.pending);
            return true;
        }
        if (c_a === 'fail') {
            if (p_party === c_r.to && c_r.phase === 'prepare') {
                this.fn_replaceFail(`PREPARE: ${p_entry.why ?? 'failed'}`);
                return true;
            }
            if (p_party === c_r.to && c_r.phase === 'start') {
                this.fn_replaceFail(`START: ${p_entry.why ?? 'failed'}`);
                return true;
            }
            // a rebind refusal — the unit keeps the old binding (the
            // part-applied state the run view shows)
            if (c_r.phase === 'rebind' && c_r.pending.includes(p_party)) {
                c_r.pending = c_r.pending.filter((p) => p !== p_party);
                c_r.refused.push(p_party);
                if (c_r.pending.length === 0) this.fn_replaceSendStart();
                return true;
            }
            return false;
        }
        if (c_a === 'rebound' && c_r.phase === 'rebind' &&
            p_entry.role === c_r.role && p_entry.from === c_r.from &&
            p_entry.to === c_r.to && c_r.pending.includes(p_party)) {
            c_r.pending = c_r.pending.filter((p) => p !== p_party);
            c_r.rebound.push(p_party);
            if (c_r.pending.length === 0) this.fn_replaceSendStart();
            return true;
        }
        if (c_a === 'started' && p_party === c_r.to && c_r.phase === 'start') {
            this.fn_replaceDone();
            return true;
        }
        return false;
    }

    /** the late-join START to the replacement (start_in_ms 0 = NOW). */
    fn_replaceSendStart() {
        const c_r = this.m_replace;
        const c_session = this.m_session;
        if (c_r === null || c_session === null) return;
        const c_d = c_session.fn_data();
        const c_pkg = c_d.packages[c_r.role];
        // D-0229: the role's normal start mission — the operator pick on
        // the package, else the op.start mission; absent = package default
        let c_mission = c_pkg?.startMission;
        const c_op = js_operation.m_operation;
        if ((typeof c_mission !== 'string' || c_mission === '') &&
            c_op !== null && c_op !== undefined) {
            const c_opt = fn_roleMissions(c_op, c_r.role).find((m) => m.isStart === true);
            c_mission = c_opt?.id;
        }
        const c_start = (typeof c_mission === 'string' && c_mission !== '')
            ? { [c_r.role]: c_mission } : undefined;
        AndruavClientFacade.API_sendOpControl(c_r.to, fn_startMsg({
            run: c_r.run, startInMs: 0, start: c_start }));
        c_r.phase = 'start';
        c_r.startSentAt = Date.now();
        c_r.pending = [];   // acked/refused stay — the part-applied record
        js_gcsJournal.fn_noteOperator(c_r.run,
            `replace start ${c_r.to} (late join${c_start !== undefined ? ` ${c_mission}` : ''})`);
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /** 'started' from the replacement — commit the binding swap. */
    fn_replaceDone() {
        const c_r = this.m_replace;
        const c_session = this.m_session;
        if (c_r === null || c_session === null) return;
        const c_applied = c_session.fn_applyReplace(c_r.from, c_r.to,
            c_r.ready ?? undefined);
        if (c_applied !== true) {
            this.fn_replaceFail('session refused the binding swap');
            return;
        }
        // the deploy slice's binding follows the live run's — fn_setBinding
        // would abort the run, and the swap already happened on the wire
        this.fn_setDeploy({ ...this.fn_deploy(), binding: c_session.fn_data().binding });
        c_r.phase = 'done';
        c_r.reason = null;
        js_gcsJournal.fn_noteOperator(c_r.run,
            `replace ${c_r.from} -> ${c_r.to} done role=${c_r.role}`);
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_replaceFail(p_reason) {
        const c_r = this.m_replace;
        if (c_r === null) return;
        c_r.phase = 'failed';
        c_r.reason = p_reason;
        js_gcsJournal.fn_noteOperator(c_r.run,
            `replace ${c_r.from} -> ${c_r.to} failed: ${p_reason}`);
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /** the replace timeouts — driven by fn_tick. */
    fn_replaceTick(p_nowMs) {
        const c_r = this.m_replace;
        if (c_r === null || this.m_session === null) return;
        if (c_r.run !== this.m_session.fn_run()) { this.m_replace = null; return; }
        if (c_r.phase === 'prepare' &&
            p_nowMs - c_r.sentAt > DEPLOY_PREPARE_TIMEOUT_MS) {
            this.fn_replaceFail('no answer');
            return;
        }
        if (c_r.phase === 'rebind') {
            if (c_r.pending.length === 0) { this.fn_replaceSendStart(); return; }
            if (c_r.resent !== true && p_nowMs - c_r.rebindSentAt > C_REBIND_RESEND_MS) {
                c_r.resent = true;
                js_operatorActions.fn_rebindRun(c_r.run, c_r.role,
                    c_r.from, c_r.to, c_r.pending, false);
            } else if (p_nowMs - c_r.rebindSentAt > C_REBIND_ACK_MS) {
                // D-0228: all-acked-or-timeout — the stragglers keep the
                // old binding; the run view keeps the part-applied record
                this.fn_replaceSendStart();
            }
        }
        if (c_r.phase === 'start' &&
            p_nowMs - c_r.startSentAt > C_REPLACE_START_TIMEOUT_MS) {
            this.fn_replaceFail('no answer');
        }
    }

    // ------------------------------------------------------------ replies

    /** __opControl pseudo-event from runtime.js: {unit, senderID, entry} */
    fn_noteReply(p_data) {
        if (p_data === null || p_data === undefined) return;
        if (this.m_session === null) return;
        const party = p_data.unit?.getPartyID?.() ?? p_data.senderID;
        if (typeof party !== 'string') return;
        const c_grantPending = this.m_grantPending.get(party);
        // MP-0497 — a replace in flight consumes its own replies first
        // (a rebind 'fail' must never flip a bound unit's phase)
        if (this.fn_replaceNoteReply(party, p_data.entry)) {
            this.fn_persist();
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
            return;
        }
        // MP-0494 — same for a live amend: an amend/commit 'fail' must
        // never flip a bound unit's deploy phase either
        if (this.fn_amendNoteReply(party, p_data.entry)) {
            this.fn_persist();
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
            return;
        }
        if (this.m_session.fn_noteReply(party, p_data.entry)) {
            // P4F-06 — a {a:"grant"} reply resolves the resend loop when
            // the new fold satisfies it (authorize: valid|rejected;
            // revoke: void|used|rejected)
            if (c_grantPending !== undefined && p_data.entry?.a === 'grant') {
                const c_st = this.m_session.fn_unit(party)?.grant?.st;
                if (!this.fn_grantIdMatch(this.m_session.fn_unit(party)?.grant?.id,
                        c_grantPending.grantId)) {
                    // a reply about another grant — the loop keeps its budget
                } else if (c_grantPending.kind === 'authorize'
                        && (c_st === 'valid' || c_st === 'rejected')) {
                    this.fn_grantClear(party);
                } else if (c_grantPending.kind === 'revoke'
                        && (c_st === 'void' || c_st === 'used' || c_st === 'rejected')) {
                    this.fn_grantClear(party);
                }
            }
            this.fn_checkStartBroken();
            this.fn_driveFleetStart();
            if (this.m_session.fn_allStarted()
                && this.fn_deploy().step !== 'run') {
                this.fn_setDeploy(fn_deployAllStarted(this.fn_deploy()));
                if (this.m_quickFly !== null && this.m_quickFly.phase !== 'failed') {
                    this.fn_quickSet({ phase: 'run' });
                }
            }
            this.fn_persist();
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        }
    }

    /**
     * L1 — a START round that went bad aborts the run: a unit failed
     * after 'starting' or a unit never answered past its deadline
     * (start_in + 10 s grace). Sent once per run.
     */
    fn_checkStartBroken() {
        if (this.m_session === null || this.m_startAborted) return;
        if (this.m_session.fn_startBroken(Date.now())) {
            this.m_startAborted = true;
            if (this.m_quickFly !== null) {
                this.fn_quickFail('start incomplete', this.m_session.fn_run());
            }
            this.fn_sendAbort('start incomplete');
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        }
    }

    // ------------------------------------------------------------ cloud archive (spec 5a)

    /**
     * Archive each vehicle's package as a de_package row (audit/recovery
     * only - never delivered to a vehicle automatically). Runs once per run
     * after every unit is READY.
     */
    fn_archive() {
        if (this.m_session === null || this.m_archived) return;
        if (!this.m_session.fn_prepareSettled()) return;
        const d = this.m_session.fn_data();
        const runShort = d.run.slice(0, 8);
        for (const u of d.units) {
            const pkg = d.packages[u.role];
            if (pkg === undefined) continue;
            const bind = {};
            for (const [role, parties] of Object.entries(d.binding)) {
                for (const p of parties) bind[p] = role;
            }
            AndruavClientFacade.API_saveMission(u.party, null,
                `${d.op} ${runShort}`,
                { pkg: pkg.pkg, hash: pkg.hash, bind, run: d.run },
                { kind: 'de_package',
                  meta: { op: d.op, op_hash: d.opHash, role: u.role,
                          hash: pkg.hash, run: d.run,
                          // P5-01 — the acknowledged warning keys
                          // (V3 audit trail); absent when none
                          ...(js_opVerify.fn_ackKeys().length > 0
                              ? { ack: js_opVerify.fn_ackKeys() } : {}) } });
        }
        // TASK-SG-02 — the op-level artifacts ride the same archive pass:
        // the static story graph (one de_opgraph row per op_hash, seq
        // ranges from the compiled packages) and a de_operation snapshot
        // of the exact document that flew. The live op is only written
        // when it still hashes to the run's opHash — rule A keeps that
        // true while a run is live; a mismatch quietly skips the write.
        js_operation.fn_archiveOpArtifacts({
            op: js_operation.m_operation,
            opHash: d.opHash,
            run: d.run,
            packages: d.packages,
        });
        this.m_archived = true;
    }

    // ------------------------------------------------------------ lifecycle

    /** drop the deploy state entirely (units get a fresh PREPARE round). */
    fn_reset() {
        if (this.m_session !== null) this.fn_sendAbort('new deploy');
        this.m_session = null;
        this.m_fleetStart = null;
        this.m_quickFly = null;
        this.m_amend = null;
        this.m_boundOp = null;
        this.fn_grantClearAll();
        this.m_compile = null;
        this.m_archived = false;
        this.m_startAborted = false;
        this.fn_setDeploy({ ...fn_deployWizardInitial(), binding: {} });
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_armTimer() {
        if (this.m_timer !== null) return;
        this.m_timer = setInterval(() => this.fn_tick(), C_TICK_MS);
    }

    fn_tick() {
        if (this.m_session === null) return;
        const flipped = this.m_session.fn_tickTimeouts(Date.now());
        this.fn_replaceTick(Date.now());
        this.fn_amendTick(Date.now());
        this.fn_syncArmed();
        this.fn_checkStartBroken();
        this.fn_driveFleetStart();
        if (this.m_session.fn_prepareSettled() &&
            this.m_session.fn_units().every((u) => u.phase === 'ready')) {
            this.fn_archive();
        }
        // the READY state on the vehicles expires — renew it while the
        // run sits waiting for START (P4A-09 step 6 keepalive)
        const c_units = this.m_session.fn_units();
        if (c_units.some((u) => u.phase === 'ready')
            && Date.now() - this.m_lastStatusAt > C_STATUS_INTERVAL_MS) {
            this.m_lastStatusAt = Date.now();
            this.fn_sendStatus();
        }
        if (flipped.length > 0) {
            this.fn_persist();
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        }
    }

    // ------------------------------------------------------------ persistence

    /**
     * Persist deploy state: the wizard record (step/opHash/run/tStart/
     * binding) to sessionStorage — the P6-05 GCS-reload restore source —
     * plus the legacy localStorage session blob that lets a full browser
     * restart still rebuild the matrix from {a:"status"} replies.
     */
    fn_persist() {
        const c_deploy = this.fn_deploy();
        try {
            window.sessionStorage.setItem(C_WIZARD_KEY, JSON.stringify({
                ...c_deploy,
                archived: this.m_archived,
            }));
        } catch (e) { /* storage blocked - the deploy still works live */ }
        try {
            const data = {
                binding: c_deploy.binding,
                // a full restart loses the wizard record AND the store
                // inputs; the blob must carry the run's inputs or the
                // restore hash is made from empty inputs and never
                // matches a session that ran with non-default values
                ...(c_deploy.inputs !== undefined
                    && Object.keys(c_deploy.inputs).length > 0
                        ? { inputs: c_deploy.inputs } : {}),
                // P4F-04 — grants are never persisted; a restored unit's
                // grant state comes back from the unit's replies only.
                session: this.m_session ? fn_sanitizeSession(this.m_session.fn_data()) : null,
            };
            window.localStorage.setItem(C_PERSIST_KEY, JSON.stringify(data));
        } catch (e) { /* storage full/blocked - the deploy still works live */ }
    }

    /**
     * Restore after a GCS reload (P6-05): the sessionStorage wizard
     * record only applies when its opHash matches the LOADED operation —
     * a different document means a stale record stays untouched.
     * Binding comes from the record; the unit matrix is rebuilt by
     * recompiling the packages (deterministic: same op, same binding,
     * same hashes) and asking every bound unit for its state via
     * {a:"status",run}. Falls back to the legacy localStorage session
     * blob when no wizard record exists (browser restart).
     */
    fn_restore() {
        try {
            const c_state = js_opStore.fn_getSnapshot();
            const c_op = c_state.op;
            if (c_op === null) return false;
            // the record's own inputs give the run identity: after a
            // reload the store inputs are empty (MP-0437 review)
            const c_rawW = window.sessionStorage?.getItem(C_WIZARD_KEY);
            const c_hasRec = typeof c_rawW === 'string' && c_rawW !== '';
            const c_rec = c_hasRec ? JSON.parse(c_rawW) : null;
            const c_wiz = c_hasRec ? fn_deployRestore(c_rec) : null;

            if (c_hasRec) {
                const c_opHash = this.fn_safeOpHash(c_op, c_wiz?.inputs);
                // an unhashable or non-matching record does not end the
                // restore — fn_persist writes an (empty) record on every
                // deploy change, so a stale/initial record is normal and
                // the legacy blob below is the browser-restart source
                if (c_opHash !== '' && c_wiz.opHash === c_opHash) {
                    const c_binding = fn_deploySanitizeBinding(c_rec.binding);
                    this.fn_setDeploy({ binding: c_binding, ...c_wiz });
                    this.m_archived = c_rec.archived === true;
                    if (c_wiz.run !== '' && this.m_session === null) {
                        // rebuild the session: same op + same binding ->
                        // same packages/hashes; units start pending and
                        // the status replies re-mark them (stale armed
                        // flags are never trusted — synced fresh below)
                        const c_compiled = this.fn_compileAll();
                        if (c_compiled.ok) {
                            const c_units = [];
                            for (const [role, parties] of Object.entries(c_binding)) {
                                for (const p of parties) {
                                    c_units.push({
                                        party: p, role, phase: 'pending',
                                        armed: false, needsArm: fn_roleNeedsArm(
                                            c_op, role,
                                            c_compiled.packages[role]?.vehicleClass,
                                            c_compiled.packages[role]?.startMission),
                                    });
                                }
                            }
                            this.m_session = new CDeploySession({
                                op: c_op.op, opHash: c_opHash, run: c_wiz.run,
                                binding: c_binding,
                                packages: c_compiled.packages,
                                units: c_units,
                                tStart: c_wiz.tStart,
                            });
                            // MP-0494 — a restored session cannot prove
                            // its bound doc; live amend stays off until
                            // the next fn_prepare snapshots one
                            this.m_boundOp = null;
                            this.m_amend = null;
                            this.m_startAborted = false;
                            this.fn_armTimer();
                            this.fn_sendStatus();
                            this.fn_syncArmed();
                        } else {
                            // no session can be rebuilt — the run is
                            // orphaned; keep the binding, back to bind
                            this.fn_setDeploy({ step: 'bind', run: '', tStart: 0 });
                        }
                    }
                    this.fn_persist();
                    js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
                    return true;
                }
            }

            // legacy path: the P4A-09 localStorage session blob
            const c_rawL = window.localStorage.getItem(C_PERSIST_KEY);
            if (c_rawL === null) return false;
            const data = JSON.parse(c_rawL);
            const c_binding = fn_deploySanitizeBinding(data.binding);
            // the blob's own inputs give the run identity after a browser
            // restart — hashing with the empty store inputs loses every
            // session that ran with non-default values, and an input with
            // no authored default throws instead of matching
            const c_opHash = this.fn_safeOpHash(c_op, data.inputs);
            if (c_opHash === '') return false;
            if (data.session !== null && typeof data.session === 'object') {
                const c_sess = data.session;
                if (c_sess.opHash === c_opHash) {
                    for (const u of c_sess.units ?? []) {
                        if (u.phase === 'sent' || u.phase === 'starting') {
                            u.phase = 'pending';
                            u.why = 'restore pending';
                        }
                        u.armed = false;   // stale arm flags never survive a reload
                        u.grant = undefined;   // P4F-04 — stored grants are never trusted
                    }
                    this.m_session = new CDeploySession(c_sess);
                    // MP-0494 — same as the wizard-record path: the
                    // restored run's bound doc is unknown
                    this.m_boundOp = null;
                    this.m_amend = null;
                    this.fn_setDeploy({
                        binding: fn_deploySanitizeBinding(c_sess.binding ?? c_binding),
                        step: this.m_session.fn_allStarted() ? 'run' : 'prepare',
                        run: c_sess.run ?? '',
                        opHash: c_opHash, tStart: c_sess.tStart ?? 0,
                        // keep the run's inputs on the deploy record —
                        // without them the next fn_persist writes a blob
                        // the NEXT restart cannot match
                        ...(data.inputs !== undefined ? { inputs: data.inputs } : {}),
                    });
                    this.fn_armTimer();
                    this.fn_sendStatus();
                    this.fn_syncArmed();
                }
            } else if (Object.keys(c_binding).length > 0) {
                // a binding persisted under a different op keeps roles
                // this document never declares — drop them (the bind
                // grid only iterates op.roles, so they could never be
                // unchecked and would block the deploy verdict)
                const c_kept = Object.fromEntries(Object.entries(c_binding)
                    .filter(([r]) => c_op.roles?.[r] !== undefined));
                if (Object.keys(c_kept).length > 0) {
                    this.fn_setDeploy({ binding: c_kept });
                }
            }
            this.fn_persist();
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
            return true;
        } catch (e) {
            this.m_session = null;
            this.m_fleetStart = null;
            this.m_amend = null;
            this.m_boundOp = null;
            return false;
        }
    }
}

export const js_opDeploy = new ClssOpDeploy();
