/**
 * TASK-P6-08 — js_replayCollect: the journal collection orchestrator.
 *
 * For a picked run the replay needs every participant's journal:
 *  - vehicles: paged 1088 download through js_runJournal (the same
 *    requests the timeline hover uses), then uploaded to the cloud as
 *    kind 'de_journal' so the run is replayable later,
 *  - the GCS: js_gcsJournal's own page uploaded as unit 'gcs' (plus the
 *    still-image thumbnails the GCS is holding, U7),
 *  - cloud: API_listMissions metadata rows grouped by meta.run, then
 *    API_loadMission per row — the path for runs this browser session
 *    never saw,
 *  - de_package rows fill in the roster (unit -> role/pkg hash) when the
 *    live run store is already gone.
 *
 * Wire shapes and row filtering live in core/mission/replay/collect.ts —
 * this module owns only sockets, timers and the per-unit state machine:
 *   pending -> downloading -> ready -> uploading -> uploaded
 *           -> missing   (unit offline — retryable via fn_retry)
 *           -> cloud     (journal came from a de_journal row)
 *           -> error     (page timeout / save refused /
 *                         'journal not retained' — SG-10)
 *
 * TASK-SG-10: the journal request carries the run id, so a unit that
 * kept the run's journal file (new de_comm) serves it even after a
 * newer run started; a unit that pruned it answers 'not_retained'.
 * While collecting for a non-live run the unit is also asked for its
 * {a:'journals'} retained-run listing so a returned drone can be
 * asked for its past runs — an old unit simply never replies and the
 * download resolves by page or timeout exactly as before.
 *
 * Replies correlate by rq exactly like js_templates. Listeners repaint
 * on a useSyncExternalStore snapshot.
 */
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import * as js_session from '../state/session.js';
import { js_runJournal } from './js_runJournal.js';
import { js_gcsJournal } from './js_gcsJournal.js';
import { js_runStore } from './js_runStore.js';
import { js_opDeploy } from '../plan/js_opDeploy.js';
import { js_stillImageStore } from '../storage/js_stillImageStore.js';
import {
    REPLAY_JOURNAL_KIND, REPLAY_PACKAGE_KIND, REPLAY_GCS_UNIT,
    fn_journalName, fn_journalMeta, fn_journalDoc,
    fn_rowsForRun, fn_runsInRows, fn_unitsFromPackageRows,
    fn_journalRowUnit, fn_journalDocFromRow,
} from '../core/mission/replay/collect';
import { fn_mergeReplay } from '../core/mission/replay/merge';

function fn_rq() {
    return 'rp' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

class CReplayCollect {

    constructor() {
        /** run -> job: {phase, op, op_hash, units: Map<party, unitSt>} */
        this.m_jobs = {};
        /** missionId -> unit party, for rows loaded from the cloud. */
        this.m_rq = {};               // rq -> {kind:'list'|'load'|'save', run, unit}
        this.m_journal_rows = [];     // last de_journal listing
        this.m_package_rows = [];     // last de_package listing
        this.m_list_error = null;
        this.m_listeners = new Set();
        this.m_snapshot = { v: 0 };

        js_eventEmitter.fn_subscribe(js_event.EE_Mission_Loaded, this,
            (_me, p) => this.fn_onLoaded(p));
        js_eventEmitter.fn_subscribe(js_event.EE_Mission_Saved, this,
            (_me, p) => this.fn_onSaved(p));
        js_runJournal.fn_subscribe(() => this.fn_onJournalTick());
    }

    fn_bump() {
        this.m_snapshot = { v: this.m_snapshot.v + 1 };
        for (const fn of this.m_listeners) fn();
    }

    fn_job(p_run, p_create) {
        let j = this.m_jobs[p_run];
        if (j === undefined && p_create === true) {
            j = { phase: 'collect', units: new Map(), op: '', op_hash: '' };
            this.m_jobs[p_run] = j;
        }
        return j;
    }

    fn_unit(j, p_party, p_seed) {
        let u = j.units.get(p_party);
        if (u === undefined) {
            u = {
                party: p_party, role: '', name: p_party,
                state: 'pending', source: '', lines: null,
                missionId: undefined, error: undefined,
                ...p_seed,
            };
            j.units.set(p_party, u);
        } else if (p_seed !== undefined) {
            Object.assign(u, p_seed);
        }
        return u;
    }

    /* ------------------------------------------- the unit roster */

    /**
     * Every unit expected to have a journal for this run: live run-store
     * units, the deploy session's bound units, de_package listing rows
     * (the offline roster) — and always 'gcs' when its own journal has
     * lines. Returns the count of units registered.
     */
    fn_registerUnits(p_run, p_op) {
        const j = this.fn_job(p_run, true);
        if (typeof p_op === 'string' && p_op !== '') j.op = p_op;

        // 1. the live run store knows who actually ran
        const run = js_runStore.fn_run(p_run);
        if (run !== null && run !== undefined) {
            if (j.op === '' && run.operation_name !== '') j.op = run.operation_name;
            if (j.op_hash === '' && run.operation_hash !== '') {
                j.op_hash = run.operation_hash;
            }
            for (const [party, u] of run.units) {
                this.fn_unit(j, party, {
                    role: u.status.role ?? u.roster?.role ?? '',
                    name: u.name !== '' ? u.name : party,
                });
            }
        }

        // 2. the live deploy session's binding (covers units that never
        //    reached the run store)
        const sess = js_opDeploy.fn_session();
        if (sess !== null && sess.fn_run() === p_run) {
            const d = sess.fn_data();
            if (j.op === '') j.op = d.op;
            if (j.op_hash === '') j.op_hash = d.opHash;
            for (const u of d.units) {
                this.fn_unit(j, u.party, { role: u.role });
            }
        }

        // 3. the archived packages — the roster for a cold replay
        for (const u of fn_unitsFromPackageRows(this.m_package_rows, p_run)) {
            this.fn_unit(j, u.unit, { role: u.role });
            if (j.op === '') j.op = u.op;
            if (j.op_hash === '') j.op_hash = u.op_hash;
        }

        // 4. the GCS's own journal — always part of the run it saw
        if (js_gcsJournal.fn_lines(p_run) !== null) {
            this.fn_unit(j, REPLAY_GCS_UNIT, { role: 'gcs', name: 'GCS' });
        }
        return j.units.size;
    }

    /* ------------------------------------------- collect (vehicles) */

    /**
     * "Collect journals" for a run: register the roster, kick the paged
     * download for every bound vehicle, upload the GCS page. Offline
     * units land in 'missing' — the UI offers fn_retry per unit.
     */
    fn_collect(p_run, p_op) {
        if (typeof p_run !== 'string' || p_run === '') return null;
        const j = this.fn_job(p_run, true);
        j.phase = 'collect';
        this.fn_registerUnits(p_run, p_op);

        const list = js_session.fn_getAndruavUnitList?.();
        for (const u of j.units.values()) {
            if (u.party === REPLAY_GCS_UNIT) continue;
            if (u.state === 'uploaded' || u.state === 'cloud' ||
                u.state === 'ready') continue;
            const unit = list !== null && list !== undefined
                ? list.fn_getUnit(u.party) : null;
            if (unit === null || unit === undefined || unit.m_IsShutdown === true) {
                u.state = 'missing';
                u.source = '';
                continue;
            }
            // TASK-SG-10 — a non-live run is still collectable: the
            // request carries the run id and a new unit pages its
            // retained file; the {a:'journals'} listing settles a
            // unit that no longer keeps it before the page timeout
            const sv = unit.m_Supervisor;
            const live_run = (sv !== null && sv !== undefined &&
                typeof sv.run === 'string') ? sv.run : '';
            u.state = 'downloading';
            u.error = undefined;
            js_runJournal.fn_request(u.party, p_run);
            if (live_run !== p_run) js_runJournal.fn_requestList(u.party);
            // a cached page resolves on the next bump; a unit the journal
            // cache already holds for another run still fetches — the
            // (party, run) key keeps them apart
            this.fn_onJournalTick();
        }
        this.fn_uploadGcs(p_run).catch(() => { /* thumbnails are best-effort */ });
        this.fn_bump();
        return j;
    }

    /** re-ask one missing/errored unit (it came back online, or the page
     *  fetch timed out and the operator wants another round). */
    fn_retry(p_run, p_party) {
        const j = this.fn_job(p_run, false);
        if (j === undefined) return;
        const u = j.units.get(p_party);
        if (u === undefined) return;
        const list = js_session.fn_getAndruavUnitList?.();
        const unit = list !== null && list !== undefined ? list.fn_getUnit(p_party) : null;
        const sv = (unit !== null && unit !== undefined) ? unit.m_Supervisor : null;
        const live_run = (sv !== null && typeof sv.run === 'string') ? sv.run : '';
        if (unit === null || unit === undefined || unit.m_IsShutdown === true) {
            u.state = 'missing';
        } else {
            u.state = 'downloading';
            u.error = undefined;
            js_runJournal.fn_request(p_party, p_run);   // error pages re-ask
            // SG-10 — refresh the retained-run listing for a non-live run
            if (live_run !== p_run) js_runJournal.fn_requestList(p_party);
        }
        this.fn_bump();
    }

    /**
     * js_runJournal subscription tick: a page set that reached 'ready'
     * uploads; 'error' marks the unit (the operator retries explicitly).
     */
    fn_onJournalTick() {
        let changed = false;
        for (const [run, j] of Object.entries(this.m_jobs)) {
            for (const u of j.units.values()) {
                if (u.state !== 'downloading') continue;
                const st = js_runJournal.fn_state(u.party, run);
                if (st === 'ready') {
                    const lines = js_runJournal.fn_lines(u.party, run);
                    if (lines !== null && lines.length > 0) {
                        u.state = 'uploading';
                        u.lines = lines;
                        u.source = 'vehicle';
                        this.fn_uploadJournal(run, u);
                        changed = true;
                    }
                } else if (st === 'error') {
                    u.state = 'error';
                    u.error = js_runJournal.fn_error(u.party, run) ?? 'download failed';
                    changed = true;
                } else {
                    // SG-10 — the unit's retained-run listing settles a
                    // download early: a run it no longer keeps (and that
                    // isn't live) is 'journal not retained'
                    const entries = js_runJournal.fn_journals(u.party);
                    if (entries !== null &&
                        entries.find((e) => e.run === run) === undefined) {
                        const unit = js_session.fn_getAndruavUnitList?.()?.fn_getUnit(u.party);
                        const sv = (unit !== null && unit !== undefined) ? unit.m_Supervisor : null;
                        const live_run = (sv !== null && typeof sv.run === 'string') ? sv.run : '';
                        if (live_run !== run) {
                            u.state = 'error';
                            u.error = 'journal not retained';
                            changed = true;
                        }
                    }
                }
            }
        }
        if (changed) this.fn_bump();
    }

    /** upload one unit's journal page as a de_journal row. */
    fn_uploadJournal(p_run, p_u) {
        const j = this.fn_job(p_run, false);
        if (j === undefined || p_u.lines === null) return;
        const facade = js_session.fn_getAndruavFacade?.();
        if (facade === null || facade === undefined ||
            typeof facade.API_saveMission !== 'function') {
            p_u.state = 'error';
            p_u.error = 'offline';
            return;
        }
        const rq = fn_rq();
        this.m_rq[rq] = { kind: 'save', run: p_run, unit: p_u.party };
        facade.API_saveMission(p_u.party, null,
            fn_journalName(j.op, p_run, p_u.party),
            fn_journalDoc({
                lines: p_u.lines, run: p_run, unit: p_u.party,
                op_hash: j.op_hash,
            }),
            {
                kind: REPLAY_JOURNAL_KIND,
                meta: fn_journalMeta({
                    op: j.op, run: p_run, unit: p_u.party,
                    role: p_u.role, lines: p_u.lines,
                }),
                rq,
            });
    }

    /**
     * The GCS journal + the still-image metadata it is holding (U7 — the
     * thumbs travel with the gcs row so a cold replay can still name the
     * photo files and their positions).
     */
    async fn_uploadGcs(p_run) {
        const lines = js_gcsJournal.fn_lines(p_run);
        if (lines === null) return;
        const j = this.fn_job(p_run, false);
        if (j === undefined) return;
        const u = this.fn_unit(j, REPLAY_GCS_UNIT, { role: 'gcs', name: 'GCS' });
        u.lines = lines;
        u.source = 'gcs';

        const thumbs = [];
        try {
            for (const party of j.units.keys()) {
                if (party === REPLAY_GCS_UNIT) continue;
                const imgs = await js_stillImageStore.fn_getImages(party);
                for (const im of (Array.isArray(imgs) ? imgs : [])) {
                    thumbs.push({
                        party, ts: im.timestamp,
                        lat: im.lat, lng: im.lng, alt: im.alt,
                        desc: im.description,
                    });
                }
            }
        } catch (e) { /* IndexedDB unavailable — thumbs are optional */ }

        const facade = js_session.fn_getAndruavFacade?.();
        if (facade === null || facade === undefined ||
            typeof facade.API_saveMission !== 'function') {
            u.state = 'error';
            u.error = 'offline';
            this.fn_bump();
            return;
        }
        u.state = 'uploading';
        const rq = fn_rq();
        this.m_rq[rq] = { kind: 'save', run: p_run, unit: REPLAY_GCS_UNIT };
        facade.API_saveMission(REPLAY_GCS_UNIT, null,
            fn_journalName(j.op, p_run, REPLAY_GCS_UNIT),
            fn_journalDoc({
                lines, run: p_run, unit: REPLAY_GCS_UNIT,
                op_hash: j.op_hash, thumbs,
            }),
            {
                kind: REPLAY_JOURNAL_KIND,
                meta: fn_journalMeta({
                    op: j.op, run: p_run, unit: REPLAY_GCS_UNIT,
                    role: 'gcs', lines,
                }),
                rq,
            });
        this.fn_bump();
    }

    /* ------------------------------------------- cloud listing / load */

    /** list the account's journal + package rows (metadata only). */
    fn_listCloud() {
        const facade = js_session.fn_getAndruavFacade?.();
        if (facade === null || facade === undefined ||
            typeof facade.API_listMissions !== 'function') return null;
        const rq1 = fn_rq();
        this.m_rq[rq1] = { kind: 'list', list_kind: REPLAY_JOURNAL_KIND };
        facade.API_listMissions({ kind: REPLAY_JOURNAL_KIND, rq: rq1 });
        const rq2 = fn_rq();
        this.m_rq[rq2] = { kind: 'list', list_kind: REPLAY_PACKAGE_KIND };
        facade.API_listMissions({ kind: REPLAY_PACKAGE_KIND, rq: rq2 });
        return true;
    }

    /** distinct runs the last journal listing covers. */
    fn_cloudRuns() {
        return fn_runsInRows(this.m_journal_rows, REPLAY_JOURNAL_KIND);
    }

    /**
     * Load every de_journal row of a run from the cloud: the listing
     * gives unit ids + missionIds, each row then loads its full doc.
     * Units without a row stay 'missing'.
     */
    fn_loadCloud(p_run, p_op) {
        const j = this.fn_job(p_run, true);
        this.fn_registerUnits(p_run, p_op);
        const rows = fn_rowsForRun(this.m_journal_rows, REPLAY_JOURNAL_KIND, p_run);
        const facade = js_session.fn_getAndruavFacade?.();
        if (facade === null || facade === undefined) return 0;
        let asked = 0;
        for (const r of rows) {
            const unit = fn_journalRowUnit(r);
            if (unit === '') continue;
            const u = this.fn_unit(j, unit, {
                role: (typeof r.meta?.role === 'string') ? r.meta.role : '',
            });
            u.missionId = r.missionId;
            if (u.state === 'uploaded' || u.state === 'ready' ||
                u.state === 'cloud') continue;   // already have lines
            const rq = fn_rq();
            this.m_rq[rq] = { kind: 'load', run: p_run, unit, missionId: r.missionId };
            facade.API_loadMission(r.unitId ?? unit, r.missionId, { rq });
            u.state = 'loading';
            ++asked;
        }
        this.fn_bump();
        return asked;
    }

    /* ------------------------------------------- replies */

    fn_onLoaded(p_data) {
        if (p_data === null || p_data === undefined) return;
        const rq = p_data.rq;
        const tag = (typeof rq === 'string') ? this.m_rq[rq] : undefined;
        if (tag === undefined) return;

        if (typeof p_data.s === 'string' && p_data.s.indexOf('ERROR') === 0) {
            if (tag.kind === 'list') this.m_list_error = p_data.s;
            if (tag.kind === 'load') {
                const u = this.m_jobs[tag.run]?.units.get(tag.unit);
                if (u !== undefined) { u.state = 'error'; u.error = p_data.s; }
            }
            this.fn_bump();
            return;
        }

        if (tag.kind === 'list') {
            const rows = Array.isArray(p_data.missions) ? p_data.missions : [];
            if (tag.list_kind === REPLAY_JOURNAL_KIND) {
                this.m_journal_rows = rows;
            } else {
                this.m_package_rows = rows;
            }
            this.m_list_error = null;
            this.fn_bump();
            return;
        }

        if (tag.kind === 'load') {
            const doc = fn_journalDocFromRow(p_data.mission ?? p_data);
            const j = this.fn_job(tag.run, false);
            if (j === undefined) return;
            const u = this.fn_unit(j, tag.unit, {});
            if (doc !== null) {
                u.lines = doc.lines;
                u.state = 'cloud';
                u.source = 'cloud';
                u.error = undefined;
                if (Array.isArray(doc.thumbs)) u.thumbs = doc.thumbs;
            } else {
                u.state = 'error';
                u.error = 'bad journal row';
            }
            this.fn_bump();
        }
    }

    fn_onSaved(p_data) {
        if (p_data === null || p_data === undefined) return;
        const rq = p_data.rq;
        const tag = (typeof rq === 'string') ? this.m_rq[rq] : undefined;
        if (tag === undefined || tag.kind !== 'save') return;
        const j = this.fn_job(tag.run, false);
        if (j === undefined) return;
        const u = j.units.get(tag.unit);
        if (u === undefined) return;
        if (typeof p_data === 'string' && p_data.indexOf('Error') === 0) {
            u.state = 'error';
            u.error = p_data;
        } else if (typeof p_data.s === 'string' && p_data.s.indexOf('ERROR') === 0) {
            u.state = 'error';
            u.error = p_data.s;
        } else {
            u.state = 'uploaded';
            u.missionId = p_data.missionId ?? u.missionId;
        }
        this.fn_bump();
    }

    /* ------------------------------------------- model */

    /**
     * The merged replay model from whatever journals are held for the
     * run (vehicle downloads and/or cloud loads). Returns null while no
     * unit carries lines — the merge itself is pure, the caller renders
     * it through fn_replayRun at the slider time.
     */
    fn_model(p_run) {
        const j = this.fn_job(p_run, false);
        if (j === undefined) return null;
        const sources = [];
        for (const u of j.units.values()) {
            if (u.lines === null || u.lines === undefined) continue;
            sources.push({
                unit: u.party, lines: u.lines,
                name: u.name, role: u.role,
            });
        }
        if (sources.length === 0) return null;
        const model = fn_mergeReplay(sources, p_run, j.op);
        model.operation_hash = j.op_hash;
        return model;
    }

    /** run ids a collection job exists for (picked or cloud-loaded). */
    fn_jobRuns() { return Object.keys(this.m_jobs); }

    /** per-unit collection table for the UI (stable order: gcs last). */
    fn_units(p_run) {
        const j = this.fn_job(p_run, false);
        if (j === undefined) return [];
        return [...j.units.values()]
            .sort((a, b) => (a.party === REPLAY_GCS_UNIT) ? 1
                : (b.party === REPLAY_GCS_UNIT) ? -1
                : (a.party < b.party ? -1 : 1));
    }

    fn_state(p_run) {
        const j = this.fn_job(p_run, false);
        return (j !== undefined) ? j.phase : 'idle';
    }

    fn_subscribe(p_listener) {
        this.m_listeners.add(p_listener);
        return () => this.m_listeners.delete(p_listener);
    }

    fn_getSnapshot() { return this.m_snapshot; }
}

export const js_replayCollect = new CReplayCollect();
