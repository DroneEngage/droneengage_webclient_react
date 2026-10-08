/**
 * TASK-P6-06 — js_runStore: the impure singleton over the pure
 * CRunStore (core/mission/run/runStore.ts).
 *
 * Feeds:
 *  - runtime.js hands it the decoded 1092 (__fleetRoster) and 1090
 *    (__fleetEvent) pseudo-event payloads,
 *  - EE_unitSupervisorUpdated (1087) refreshes a unit's status +
 *    journal-grade history,
 *  - EE_worldModelChanged refreshes the run's target table.
 *
 * Updates land in the store at once; listeners are flushed at most once
 * per RUN_FLUSH_MS (README rule 5 — <= 5/s). React reads it through
 * useRunStore (useSyncExternalStore subscribe/getSnapshot), then calls
 * the fn_* reads — the run-view projection helpers of runView.ts work
 * on the returned records.
 */
import { CRunStore, RUN_FLUSH_MS } from '../core/mission/run/runStore';
import { fn_classFromAndruav, fn_isStaticUnit } from '../core/mission/vehicleClass';
import { fn_launchView } from '../core/mission/deploy/launchAuth';
import { fn_launchAlerts } from '../core/mission/run/launchAlerts';
import { js_fleetClock } from './js_fleetClock.js';
import { js_speak } from '../js_speak.js';
import { js_gcsJournal } from './js_gcsJournal.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';

class CRunStoreLive {

    constructor() {
        this.m_store = new CRunStore();
        this.m_listeners = new Set();
        this.m_snapshot = { v: 0 };
        this.m_flush_timer = null;
        /** P4F-06 — party -> last decoded launch view (the alert diff). */
        this.m_launchPrev = new Map();
        js_eventEmitter.fn_subscribe(js_event.EE_unitSupervisorUpdated, this,
            (_me, p_unit) => this.fn_noteStatus(p_unit));
        js_eventEmitter.fn_subscribe(js_event.EE_worldModelChanged, this,
            (_me, p_data) => this.fn_onWorld(p_data));
    }

    /** fleet ms of "now", null while the clock never synced (tq 0). */
    fn_fleetNow() {
        const c_f = js_fleetClock.fn_nowFleet();
        return (c_f.tq >= 1) ? Math.round(c_f.ms) : null;
    }

    fn_unitClass(p_unit) {
        if (p_unit === null || p_unit === undefined) return '';
        if (fn_isStaticUnit(p_unit) === true) return 'static';
        return fn_classFromAndruav(p_unit.m_VehicleType).vehicle ?? '';
    }

    /* ---------------------------------------------------------- feeds */

    /** runtime __fleetRoster: {unit, senderID, entry, receivedAt} */
    fn_noteRoster(p_data) {
        if (p_data === null || p_data === undefined) return;
        const c_unit = p_data.unit;
        const c_changed = this.m_store.fn_noteRoster({
            senderID: p_data.senderID,
            entry: p_data.entry,
            receivedAt: p_data.receivedAt,
            name: (c_unit !== null && c_unit !== undefined) ? c_unit.m_unitName : undefined,
            vehicle_class: this.fn_unitClass(c_unit),
        }, this.fn_fleetNow());
        this.fn_markChanged(c_changed);
    }

    /** runtime __fleetEvent: {unit, senderID, entry, receivedAt} */
    fn_noteEvent(p_data) {
        this.fn_markChanged(this.m_store.fn_noteEvent(p_data));
    }

    /** EE_unitSupervisorUpdated payload — the unit itself. */
    fn_noteStatus(p_unit) {
        if (p_unit === null || p_unit === undefined ||
            typeof p_unit.getPartyID !== 'function') return;
        const c_sv = p_unit.m_Supervisor;
        if (c_sv === null || c_sv === undefined) return;
        this.fn_markChanged(this.m_store.fn_noteStatus(
            p_unit.getPartyID(), c_sv, Date.now(), this.fn_fleetNow(),
            p_unit.m_unitName, this.fn_unitClass(p_unit)));
        this.fn_launchAlertDiff(p_unit, c_sv);
    }

    /**
     * P4F-06 — diff this unit's decoded launch block against the last one
     * and raise the unattended-launch / refusal alerts (voice + a LAUNCH
     * journal line; the refusal also pages the existing approval queue).
     */
    fn_launchAlertDiff(p_unit, p_sv) {
        const c_party = p_unit.getPartyID();
        const c_next = fn_launchView(p_sv.launch, null);
        const c_prev = this.m_launchPrev.get(c_party);
        this.m_launchPrev.set(c_party, c_next);
        const c_alerts = fn_launchAlerts(
            new Map([[c_party, c_prev]]), new Map([[c_party, c_next]]));
        if (c_alerts.length === 0) return;
        const c_name = (typeof p_unit.m_unitName === 'string' && p_unit.m_unitName !== '')
            ? p_unit.m_unitName : c_party;
        const c_run = (typeof p_sv.run === 'string' && p_sv.run !== '') ? p_sv.run : null;
        for (const a of c_alerts) {
            const c_text = (a.kind === 'launched')
                ? `${c_name} launched unattended`
                : `${c_name} launch refused${a.detail !== undefined ? `: ${a.detail}` : ''}`;
            js_speak.fn_speak(c_text);
            if (c_run !== null) js_gcsJournal.fn_push(c_run, 'LAUNCH', c_text);
        }
    }

    /**
     * P6-07: a GCS operator action — js_gcsJournal.fn_noteOperator calls
     * this so every journalled action also lands in the run's event
     * marks (the event log merges them with the 1090 traffic).
     */
    fn_noteOp(p_run, p_text) {
        const c_fleet = this.fn_fleetNow();
        this.fn_markChanged(this.m_store.fn_noteOp(p_run, p_text,
            (c_fleet !== null) ? c_fleet : Date.now(),
            (c_fleet !== null) ? 'fleet' : 'local'));
    }

    /** EE_worldModelChanged payload {run, diff, targets} — run null on a
     *  world-model reset (empty every run's target table). */
    fn_onWorld(p_data) {
        if (p_data === null || p_data === undefined) return;
        if (typeof p_data.run !== 'string' || p_data.run === '') {
            this.fn_markChanged(this.m_store.fn_noteTargetsCleared(Date.now()));
            return;
        }
        this.fn_markChanged(
            this.m_store.fn_noteTargets(p_data.run, p_data.targets, Date.now()));
    }

    /* ---------------------------------------------- notify (<= 5/s) */

    fn_markChanged(p_changed) {
        if (p_changed !== true) return;
        if (this.m_flush_timer === null) {
            this.m_flush_timer = setTimeout(() => this.fn_flush(), RUN_FLUSH_MS);
        }
    }

    fn_flush() {
        this.m_flush_timer = null;
        const c_dirty = this.m_store.fn_takeDirty();
        if (c_dirty.length === 0) return;
        this.m_snapshot = { v: this.m_snapshot.v + 1 };
        for (const fn of this.m_listeners) fn();
    }

    /* --------------------------------- useSyncExternalStore contract */

    fn_subscribe(p_listener) {
        this.m_listeners.add(p_listener);
        return () => this.m_listeners.delete(p_listener);
    }

    fn_getSnapshot() {
        return this.m_snapshot;
    }

    /* ---------------------------------------------------------- reads */

    fn_run(p_run) { return this.m_store.fn_run(p_run); }
    fn_runs() { return this.m_store.fn_runs(); }
    fn_activeRun() { return this.m_store.fn_activeRun(); }
    fn_unit(p_run, p_party) { return this.m_store.fn_unit(p_run, p_party); }
    fn_runOfParty(p_party) { return this.m_store.fn_runOfParty(p_party); }
    fn_store() { return this.m_store; }
    fn_clear() { this.m_store.fn_clear(); this.m_launchPrev.clear(); }
}

export const js_runStore = new CRunStoreLive();
