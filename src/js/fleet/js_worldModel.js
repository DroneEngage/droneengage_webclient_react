/**
 * P4A-08 — js_worldModel: the GCS-side world-model store.
 *
 * The same pure algorithm the vehicles run (core/mission/worldModel.ts,
 * twin of de_comm's wm_core) applied to the fleet traffic this GCS
 * receives: detection events are 1090 envelopes whose operation
 * declaration carries "target"; operator decisions are 1093 batches
 * (ours and other GCSs'). Both are keyed by the run id of their
 * envelope/message — the table a run produces is a pure function of the
 * two sets, so this copy converges with every vehicle's.
 *
 * runtime.js feeds it via the __fleetEvent / __fleetWorld pseudo-events;
 * the map layer repaints on EE_worldModelChanged and reads
 * fn_targets()/fn_targetDetail(). fn_decide() sends the 1093 to _GD_.
 *
 * Decisions have no acks and vehicles never relay them, so this GCS is
 * the only way a vehicle that missed one (link cut, rebooted, started
 * the run late — a 1093 before its START is dropped) ever gets it. The
 * resend watch therefore runs for the whole run, not for a fixed window:
 * whenever a live peer's roster "wm" digest differs from ours it resends
 * ALL of the run's decisions (2 s, backing off to 30 s while the same
 * peers stay different; a peer that comes back / appears restarts at
 * once). A LOST peer costs nothing until it is back. Resends are
 * duplicates on any vehicle that already has them (dedupe key
 * tid|st|t|by).
 */

import { fn_wmCompute, fn_wmDiff, fn_wmDigestInput, fn_wmDetectionFromEvent,
         fn_wmCapDropIds, WM_MAX_DETECTIONS, WM_MAX_TOMBSTONES,
         WM_MERGE_MIN_M, WM_MIN_UNC_M } from '../core/mission/worldModel';
import { fn_sha256Hex } from '../core/mission/sha256';
import { fn_opHash } from '../core/mission/packageHash';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_operation } from '../plan/js_operation.js';
import { js_fleetRoster } from './js_fleetRoster.js';
import { js_fleetClock } from './js_fleetClock.js';
import * as js_session from '../state/session.js';
import * as js_andruav_facade from '../protocol/server_comm/js_andruav_facade.js';

const CONST_FLEET_ALL = '_GD_';          // group address: every party incl. GCSs
const WM_WATCH_MS = 1000;                // resend-watch tick
const WM_RESEND_MIN_MS = 2000;           // first resend while a peer differs
const WM_RESEND_MAX_MS = 30000;          // backoff ceiling (same peers, same mismatch)
const WM_RESEND_OPS_MAX = 64;            // ops per 1093 (chunked)


class CWorldModelStore {

    constructor() {
        this.m_runs = {};            // run -> {detections:Map, decisions:[], decisionKeys:Set, targets:[], last_rx}
        this.m_oh = '';              // op hash of the loaded op ("" = none)
        this.m_decls = {};           // event name -> target class
        this.m_cfg = { merge_min_m: WM_MERGE_MIN_M, min_unc_m: WM_MIN_UNC_M };
        this.m_watch_timer = null;   // the digest-match resend watch
        this.m_resend = {};          // run -> {sig, next, backoff}
        this.fn_syncOperation();
        js_eventEmitter.fn_subscribe(js_event.EE_operationUpdated, this, () => this.fn_syncOperation());
    }

    /** op doc -> {oh, decls}: an event declared with "target" is a
     *  detection class. A different op = a different world. */
    fn_syncOperation() {
        const op = js_operation.m_operation;
        if (op === null || op === undefined) {
            if (this.m_oh !== '') this.fn_clear();
            return;
        }
        let oh = '';
        try { oh = fn_opHash(op); } catch (e) { oh = ''; }
        const decls = {};
        if (op.events !== null && typeof op.events === 'object') {
            for (const [name, decl] of Object.entries(op.events)) {
                if (decl !== null && typeof decl === 'object' && typeof decl.target === 'string') {
                    decls[name] = decl.target;
                }
            }
        }
        const wm = (op.world_model !== null && typeof op.world_model === 'object') ? op.world_model : {};
        this.m_cfg = {
            merge_min_m: typeof wm.merge_min_m === 'number' ? wm.merge_min_m : WM_MERGE_MIN_M,
            min_unc_m:   typeof wm.min_unc_m === 'number' ? wm.min_unc_m : WM_MIN_UNC_M,
        };
        if (oh !== this.m_oh) {
            this.fn_clear();        // a different op invalidates every run model
            this.m_oh = oh;
        }
        this.m_decls = decls;
    }

    fn_modelFor(p_run, p_create) {
        let m = this.m_runs[p_run];
        if (m === undefined && p_create === true) {
            m = { detections: new Map(), decisions: [], decisionKeys: new Set(),
                  targets: [], last_rx: 0,
                  // capped-away detections: reject resends, anchor decisions
                  tombstones: new Map(), tombOrder: [] };
            this.m_runs[p_run] = m;
        }
        return m;
    }

    /**
     * One decoded 1090 envelope (the runtime's __fleetEvent payload):
     * {entry: ms, senderID, receivedAt}. Detection-declared events land
     * in the run's detection set; everything else is ignored here.
     */
    fn_noteEvent(p_data) {
        const env = (p_data !== null && p_data !== undefined) ? p_data.entry : null;
        if (env === null || typeof env !== 'object' || env.v !== 1) return;
        if (typeof env.src !== 'string' || env.src === '' || env.src !== p_data.senderID) return;
        if (typeof env.run !== 'string' || env.run === '') return;
        if (this.m_oh === '' || env.oh !== this.m_oh) return;   // another op's traffic
        const cls = this.m_decls[env.n];
        if (cls === undefined) return;

        const det = fn_wmDetectionFromEvent(
            { id: env.id, src: env.src, t: env.t, n: env.n, p: env.p }, cls);
        if (det === null) return;

        const m = this.fn_modelFor(env.run, true);
        if (m.detections.has(det.id)) return;      // a resend is a dup
        if (m.tombstones.has(det.id)) return;      // capped away already
        m.detections.set(det.id, det);
        m.last_rx = p_data.receivedAt;
        this.fn_recompute(env.run, m);
    }

    /** One decoded 1093 (the __fleetWorld payload) — ours or another
     *  GCS's: identical ops dedupe, the sets stay consistent. */
    fn_noteDecisions(p_data) {
        const ms = (p_data !== null && p_data !== undefined) ? p_data.entry : null;
        if (ms === null || typeof ms !== 'object' || ms.v !== 1) return;
        if (typeof ms.run !== 'string' || ms.run === '') return;
        if (!Array.isArray(ms.ops)) return;
        const m = this.fn_modelFor(ms.run, true);
        let changed = false;
        for (const op of ms.ops) {
            if (op === null || typeof op !== 'object' || op.o !== 'state') continue;
            if (typeof op.tid !== 'string' || op.tid === '') continue;
            if (op.st !== 'confirmed' && op.st !== 'dismissed' && op.st !== 'candidate') continue;
            const dec = {
                tid_ref: op.tid,
                st: op.st,
                t: typeof op.t === 'number' ? op.t : 0,
                by: typeof op.by === 'string' ? op.by : (p_data.senderID ?? ''),
                q: typeof op.q === 'number' ? Math.trunc(op.q) : 0,
            };
            const key = dec.tid_ref + '|' + dec.st + '|' + Math.trunc(dec.t) + '|' + dec.by + '|' + dec.q;
            if (m.decisionKeys.has(key)) continue;
            m.decisionKeys.add(key);
            m.decisions.push(dec);
            changed = true;
        }
        if (changed === false) return;
        m.last_rx = p_data.receivedAt;
        this.fn_recompute(ms.run, m);
        // another GCS's decision too: any GCS on the run can carry it to
        // a vehicle that missed it
        this.fn_armWatch();
    }

    /** recompute one run's table; cap + diff + notify */
    fn_recompute(p_run, p_model) {
        // the cap: oldest (t, id) out — the same kept set as every vehicle
        // whatever the arrival order; a dropped id becomes a tombstone
        if (p_model.detections.size > WM_MAX_DETECTIONS) {
            for (const id of fn_wmCapDropIds([...p_model.detections.values()], WM_MAX_DETECTIONS)) {
                const d = p_model.detections.get(id);
                if (d === undefined) continue;
                p_model.detections.delete(id);
                if (!p_model.tombstones.has(id)) {
                    p_model.tombstones.set(id, d);
                    p_model.tombOrder.push(id);
                }
            }
            while (p_model.tombOrder.length > WM_MAX_TOMBSTONES) {
                p_model.tombstones.delete(p_model.tombOrder.shift());
            }
        }
        const targets = fn_wmCompute([...p_model.detections.values()], p_model.decisions,
                                     this.m_cfg, p_model.tombstones);
        const diff = fn_wmDiff(p_model.targets, targets);
        p_model.targets = targets;
        if (diff.added.length === 0 && diff.updated.length === 0 &&
            diff.stateChanged.length === 0 && diff.removed.length === 0) return;
        js_eventEmitter.fn_dispatch(js_event.EE_worldModelChanged, {
            run: p_run, diff: diff, targets: targets,
        });
    }

    /**
     * Operator decision: apply locally, broadcast 1093 to _GD_, and make
     * sure the resend watch runs (see the file header).
     */
    fn_decide(p_run, p_tid, p_st) {
        if (typeof p_run !== 'string' || p_run === '') return;
        const fleet = js_fleetClock.fn_nowFleet();
        const own = this.fn_ownParty();
        // t is fleet time or 0 — never the browser's wall clock (it can be
        // hours off fleet time in a closed network); q orders this GCS's
        // own decisions when t ties
        const op = { o: 'state', tid: p_tid, st: p_st,
                     t: fleet.tq >= 1 ? Math.round(fleet.ms) : 0,
                     by: own, q: this.fn_nextSeq() };
        this.fn_noteDecisions({ entry: { v: 1, run: p_run, ops: [op] },
                                senderID: own, receivedAt: Date.now() });
        this.fn_sendDecisions(p_run, [op]);
        // a fresh decision: the next mismatch resends right away
        delete this.m_resend[p_run];
        this.fn_armWatch();
    }

    fn_sendDecisions(p_run, p_ops) {
        for (let i = 0; i < p_ops.length; i += WM_RESEND_OPS_MAX) {
            js_andruav_facade.AndruavClientFacade.API_sendWorldDecision(
                CONST_FLEET_ALL, { v: 1, run: p_run, ops: p_ops.slice(i, i + WM_RESEND_OPS_MAX) });
        }
    }

    /** every decision of the run as 1093 ops (ours and other GCSs' — the
     *  vehicles dedupe; "by" keeps the author) */
    fn_runOps(p_model) {
        return p_model.decisions.map((d) => ({ o: 'state', tid: d.tid_ref, st: d.st, t: d.t, by: d.by, q: d.q }));
    }

    /** this GCS's decision sequence: starts at the load time (ms) so a
     *  reload keeps increasing, +1 per decision */
    fn_nextSeq() {
        if (this.m_seq === undefined || this.m_seq < Date.now()) this.m_seq = Date.now();
        this.m_seq += 1;
        return this.m_seq;
    }

    fn_armWatch() {
        if (this.m_watch_timer !== null) return;
        this.m_watch_timer = setInterval(() => this.fn_watchTick(Date.now()), WM_WATCH_MS);
    }

    /**
     * One watch tick: per run with decisions, the live peers (roster)
     * whose "wm" digest differs from ours. None -> idle. A changed set
     * (a peer back / newly started / another one diverging) resends at
     * once; the same set backs off 2 s -> 30 s (a divergence caused by
     * detections, not decisions, must not flood the link).
     */
    fn_watchTick(p_now) {
        let active = false;
        for (const [run, m] of Object.entries(this.m_runs)) {
            if (m.decisions.length === 0) continue;
            active = true;
            const own = this.fn_digest(run);
            const differing = js_fleetRoster.fn_getPeers(run)
                .filter((p) => p.state !== 'lost' && typeof p.world_model_digest === 'string' &&
                               p.world_model_digest !== '' && p.world_model_digest !== own)
                .map((p) => p.party_id).sort();
            const sig = differing.join(',');
            let st = this.m_resend[run];
            if (sig === '') {
                if (st !== undefined) delete this.m_resend[run];
                continue;
            }
            if (st === undefined || st.sig !== sig) {
                st = { sig: sig, next: p_now, backoff: WM_RESEND_MIN_MS };
                this.m_resend[run] = st;
            }
            if (p_now < st.next) continue;
            this.fn_sendDecisions(run, this.fn_runOps(m));
            st.next = p_now + st.backoff;
            st.backoff = Math.min(WM_RESEND_MAX_MS, st.backoff * 2);
        }
        if (active === false && this.m_watch_timer !== null) {
            clearInterval(this.m_watch_timer);
            this.m_watch_timer = null;
        }
    }

    fn_ownParty() {
        const ws = js_session.fn_getAndruavWS();
        return (ws !== null && ws !== undefined && typeof ws.partyID === 'string')
            ? ws.partyID : 'gcs';
    }

    // ------------------------------------------------------------ reads

    /** the run with the most recent world-model traffic (the one the
     *  map layer and the popups show) */
    fn_activeRun() {
        let best = null, best_rx = -1;
        for (const [run, m] of Object.entries(this.m_runs)) {
            if (m.last_rx > best_rx) { best = run; best_rx = m.last_rx; }
        }
        return best;
    }

    fn_targets(p_run) {
        const m = this.fn_modelFor(p_run ?? this.fn_activeRun(), false);
        return (m !== undefined) ? m.targets : [];
    }

    /** one target + its member detection records (sources popup) */
    fn_targetDetail(p_run, p_tid) {
        const m = this.fn_modelFor(p_run, false);
        if (m === undefined) return null;
        // a re-keyed or merged target keeps its old tid as a member
        // detection: an open popup / selection follows it there
        const t = m.targets.find((x) => x.tid === p_tid) ??
                  m.targets.find((x) => x.members.includes(p_tid));
        if (t === undefined) return null;
        return {
            target: t,
            detections: t.members.map((id) => m.detections.get(id))
                               .filter((d) => d !== undefined),
        };
    }

    /** the roster "wm" digest: first 16 hex of sha256 over the sorted
     *  tid:state:member_count lines (matches de_comm byte for byte) */
    fn_digest(p_run) {
        return fn_sha256Hex(fn_wmDigestInput(this.fn_targets(p_run))).slice(0, 16);
    }

    /** peers whose roster wm differs from ours right now (the fleet
     *  table's warning icon) */
    fn_divergedPeers(p_run) {
        const own = this.fn_digest(p_run);
        return js_fleetRoster.fn_getPeers(p_run)
            .filter((p) => p.state !== 'lost' && typeof p.world_model_digest === 'string' &&
                           p.world_model_digest !== '' && p.world_model_digest !== own)
            .map((p) => p.party_id);
    }

    fn_clear() {
        this.m_runs = {};
        this.m_resend = {};
        if (this.m_watch_timer !== null) {
            clearInterval(this.m_watch_timer);
            this.m_watch_timer = null;
        }
        js_eventEmitter.fn_dispatch(js_event.EE_worldModelChanged,
                                    { run: null, diff: null, targets: [] });
    }
}

export const js_worldModel = new CWorldModelStore();
