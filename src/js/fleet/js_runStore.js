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
 *
 * TASK-SG-09 — every run also grows an incremental CRunGraphBuilder
 * (fed flush by flush, so history the bounded buffer later drops is
 * still folded in). At run end — op end observed on a unit's
 * status/roster (oend) or an operator abort — the RunGraph as this GCS
 * saw it is written once as a 'de_rungraph' cloud row (meta {run,
 * op_hash, variant:'live', sources, missing:[]}). Snapshots are
 * caches: the same graph is always rebuildable from the journals.
 */
import { CRunStore, RUN_FLUSH_MS } from '../core/mission/run/runStore';
import { CRunGraphBuilder } from '../core/mission/graph/runGraph';
import { fn_opGraph } from '../core/mission/graph/opGraph';
import { fn_runOpHash } from '../core/mission/runOpHash';
import { js_opStore } from '../core/mission/workspace/opStore';
import { fn_classFromAndruav, fn_isStaticUnit } from '../core/mission/vehicleClass';
import { fn_launchView } from '../core/mission/deploy/launchAuth';
import { fn_launchAlerts } from '../core/mission/run/launchAlerts';
import { js_operation } from '../plan/js_operation.js';
import * as js_session from '../state/session.js';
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
        /** SG-09 — run -> {builder, with_op, written} graph fold state. */
        this.m_rungraphs = new Map();
        /** SG-09 — runs whose abort the operator journalled. */
        this.m_aborts = new Set();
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
        // SG-09 — 'abort why=…' is the abort observation that ends a run
        if (typeof p_run === 'string' && p_run !== '' &&
            typeof p_text === 'string' && /^abort\b/.test(p_text)) {
            this.m_aborts.add(p_run);
        }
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
        for (const c_run_id of c_dirty) this.fn_noteRunGraph(c_run_id);
        this.m_snapshot = { v: this.m_snapshot.v + 1 };
        for (const fn of this.m_listeners) fn();
    }

    /* ------------------------------------------------ SG-09 run graph */

    /**
     * Feed the run's incremental graph builder with whatever the store
     * gained since the last flush, then write the 'de_rungraph' row
     * once when the run's end was observed.
     */
    fn_noteRunGraph(p_run_id) {
        const c_run = this.m_store.fn_run(p_run_id);
        if (c_run === null || c_run === undefined) return;
        let c_rec = this.m_rungraphs.get(p_run_id);
        if (c_rec === undefined) {
            c_rec = { builder: null, with_op: false, written: false };
            this.m_rungraphs.set(p_run_id, c_rec);
        }
        if (c_rec.with_op !== true) {
            // the static graph joins when the loaded op hashes to the
            // run's op_hash; late arrival rebuilds the fold once (a
            // fresh builder re-reads the run's remaining stream)
            const c_op = this.fn_runGraphOp(c_run);
            if (c_op !== null || c_rec.builder === null) {
                c_rec.builder = new CRunGraphBuilder(c_op);
                c_rec.with_op = c_op !== null;
            }
        }
        c_rec.builder.fn_noteRun(c_run);
        if (c_rec.written === false && this.fn_runEnded(c_run) === true) {
            this.fn_writeRunGraph(c_run, c_rec);
        }
    }

    /** the loaded op's static graph when it is the run's op, else null. */
    fn_runGraphOp(p_run) {
        const c_hash = p_run.operation_hash;
        if (typeof c_hash !== 'string' || c_hash === '') return null;
        const c_op = js_operation.m_operation;
        if (c_op === null || c_op === undefined) return null;
        try {
            // MP-0437/D10 — the run identity, same hash the packages carry
            const c_inputs = js_opStore.fn_getSnapshot().deploy?.inputs;
            if (fn_runOpHash(c_op, c_inputs) !== c_hash) return null;
            return fn_opGraph(c_op, undefined, { inputs: c_inputs });
        } catch (e) {
            return null;
        }
    }

    /** op end (a unit's 1087 oend or 1092 ms.oend) or abort observed. */
    fn_runEnded(p_run) {
        if (this.m_aborts.has(p_run.run_id) === true) return true;
        for (const u of p_run.units.values()) {
            if (u.status.operation_ended === true ||
                u.roster?.operation_ended === true) return true;
        }
        return false;
    }

    /**
     * The best-effort snapshot write: one 'live' de_rungraph row per run
     * (deterministic missionId sg-rungraph-<run> — a rewrite upserts,
     * never duplicates). sources = the units this GCS saw (run units ∪
     * every node's seen_by); missing stays empty — the live write
     * cannot know what it never saw.
     */
    fn_writeRunGraph(p_run, p_rec) {
        p_rec.written = true;
        const c_facade = js_session.fn_getAndruavFacade?.();
        if (c_facade === null || c_facade === undefined ||
            typeof c_facade.API_saveMission !== 'function') return;
        const c_graph = p_rec.builder.fn_graph();
        const c_sources = new Set(p_run.units.keys());
        for (const n of Object.values(c_graph.nodes)) {
            for (const s of n.seen_by) c_sources.add(s);
        }
        const c_short = p_run.run_id.length > 8
            ? p_run.run_id.slice(0, 8) : p_run.run_id;
        c_facade.API_saveMission('_general_', `sg-rungraph-${p_run.run_id}`,
            `${p_run.operation_name !== '' ? p_run.operation_name : 'op'} ${c_short} rungraph`,
            c_graph,
            {
                kind: 'de_rungraph',
                meta: {
                    run: p_run.run_id,
                    op_hash: p_run.operation_hash,
                    variant: 'live',
                    sources: [...c_sources].sort(),
                    missing: [],
                },
            });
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
    fn_clear() {
        this.m_store.fn_clear();
        this.m_launchPrev.clear();
        this.m_rungraphs.clear();
        this.m_aborts.clear();
    }
}

export const js_runStore = new CRunStoreLive();
