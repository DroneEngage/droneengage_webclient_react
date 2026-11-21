/**
 * TASK-P4B-05 — the GCS allocation coordinator.
 *
 * Vehicles bid on every allocated template firing (sys.alloc.bid over the
 * Phase-4A event bus). When "Coordinate allocations" is on (the op-panel
 * toggle, default on) and this GCS is connected, it waits bid_window_s
 * after the first bid, runs the SAME pure assignment function the
 * vehicles' deterministic fallback uses (fn_allocAssign — TS/C++ pinned
 * by the shared vectors) and publishes sys.alloc.assign with prec:2 and
 * coord:<gcs party>. Vehicles prefer prec:2 over their prec:1 vehicle
 * coordinator within the 3 s replacement window.
 *
 * The module also mirrors allocation state for the map layer and the
 * op-panel status row: bids per aid, the accepted assignment, claims
 * per sector and claim conflicts (two parties claiming one index).
 *
 * aid derivation is byte-identical to de_comm (sv_core.cpp):
 *   aid = sha256("<run>|<mid>|<mid>|<eid|0>").slice(0,16)
 * eid is the trigger envelope id; 'op.start'/'manual' triggers use '0'.
 * The run id scopes the aid (D8): a second run of the same op gets fresh
 * allocation states instead of the previous run's stale rows.
 * Envelopes arriving before their trigger is seen are buffered as
 * orphans and replayed when the trigger envelope arrives.
 */
import { fn_runOpHash } from '../core/mission/runOpHash';
import { js_opStore } from '../core/mission/workspace/opStore';
import { fn_sha256Hex } from '../core/mission/sha256';
import { fn_allocAssign } from '../core/mission/alloc/assign';
import { fn_buildInstCtx, fn_evalTemplateExpr } from '../core/mission/instantiate';
import { fn_isExpr } from '../core/mission/expr/expr';
import { fn_generate } from '../core/mission/geo/generators';
import { js_operation } from '../plan/js_operation.js';
import { js_factLog } from './js_factLog.js';
import { js_worldModel } from './js_worldModel.js';
import { js_fleetRoster } from './js_fleetRoster.js';
import * as js_session from '../state/session.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';

const CONST_FLEET_ALL = '_GD_';          // group address: every party incl. GCSs

const C_MAX_STATES    = 64;              // concurrent allocations tracked
const C_MAX_ORPHANS   = 32;              // aids buffered before their trigger
const C_SEEN_CAP      = 512;             // envelope ids kept for dedupe
const C_STATE_TTL_MS  = 10 * 60 * 1000;  // a state is dropped after this silence
const C_BID_WINDOW_MS = 5000;            // bid_window_s default (the spec floor)

/** an event trigger name, or null for 'manual'/'op.start' (eid '0'). */
function fn_triggerEvent(p_trigger) {
    if (p_trigger !== null && typeof p_trigger === 'object') {
        return (typeof p_trigger.event === 'string' && p_trigger.event !== '')
            ? p_trigger.event : null;
    }
    if (typeof p_trigger === 'string' &&
        p_trigger !== '' && p_trigger !== 'manual' && p_trigger !== 'op.start') {
        return p_trigger;
    }
    return null;
}

/** an envelope payload is a polygon when it is a [lat,lng,…] ring of >= 3. */
function fn_isPoly(p_v) {
    return Array.isArray(p_v) && p_v.length >= 3 &&
        p_v.every((pt) => Array.isArray(pt) && pt.length >= 2 &&
            typeof pt[0] === 'number' && typeof pt[1] === 'number');
}

/**
 * P4B-06 — lane ids are geometric: items are tagged 'lane<k>_a'/'_b',
 * progress reports 'lane<k>' (or an endpoint tag on older senders).
 * Both normalize to 'lane<k>'; a non-lane tag passes through.
 */
function fn_laneId(p_tag) {
    if (typeof p_tag !== 'string' || p_tag === '') return null;
    const m = /^(lane\d+)(?:_[ab])?$/.exec(p_tag);
    return (m !== null) ? m[1] : p_tag;
}

class CAllocCoord {
    constructor() {
        /** the op-panel "Coordinate allocations" toggle — on by default. */
        this.m_coordinate = true;
        this.m_op_ref = null;
        this.m_oh = '';
        /** trigger event name -> [{mid, spec}] of allocated templates. */
        this.m_templates = {};
        /** [{mid, spec, gen}] for non-event triggers (eid '0') - their
         *  aid carries the run so it is derived lazily per envelope. */
        this.m_static = [];
        /** aid -> allocation state. */
        this.m_allocs = {};
        /** aid -> envelopes seen before the aid was known. */
        this.m_orphans = {};
        this.m_seen = new Set();
        this.m_seen_order = [];
        js_eventEmitter.fn_subscribe(js_event.EE_operationUpdated, this,
            () => this.fn_syncOperation(true));
        // P4B-06 — orphan detection follows the roster: repaint when a
        // peer flips to/from 'lost' so map + supervisor rows refresh.
        js_eventEmitter.fn_subscribe(js_event.EE_fleetRosterUpdated, this,
            () => this.fn_dispatch());
    }

    /* ---------------------------------------------------------- setup */

    /** the op-panel toggle. Off cancels pending publishes; on does not
     *  re-arm expired windows (the vehicle fallback covers those). */
    fn_setCoordinate(p_on) {
        this.m_coordinate = p_on === true;
        if (this.m_coordinate === false) {
            for (const st of Object.values(this.m_allocs)) {
                if (st.timer !== null) { clearTimeout(st.timer); st.timer = null; }
            }
        }
        this.fn_dispatch();
    }

    /** reload the op's allocated-template table when the op doc changes;
     *  in-flight states survive edits that keep the same op hash. */
    fn_syncOperation(p_force) {
        const op = js_operation.m_operation;
        if (p_force !== true && op === this.m_op_ref) return;
        this.m_op_ref = op;
        let oh = '';
        if (op !== null && op !== undefined) {
            // MP-0437/D10 — the run identity, same hash the packages carry
            try { oh = fn_runOpHash(op, js_opStore.fn_getSnapshot().deploy?.inputs); }
            catch (e) { oh = ''; }
        }
        if (oh !== this.m_oh) this.fn_reset();
        this.m_oh = oh;
        this.m_templates = {};
        this.m_static = [];
        if (op === null || op === undefined) return;
        const missions = (op.missions !== null && typeof op.missions === 'object')
            ? op.missions : {};
        for (const role of Object.keys(missions)) {
            const lib = missions[role];
            if (lib === null || typeof lib !== 'object') continue;
            for (const [mid, m] of Object.entries(lib)) {
                if (m === null || typeof m !== 'object' ||
                    m.allocate === null || typeof m.allocate !== 'object') continue;
                const trig = fn_triggerEvent(m.trigger);
                const gen = (m.gen !== null && typeof m.gen === 'object') ? m.gen : null;
                if (trig === null) {
                    this.m_static.push({ mid, spec: m.allocate, gen });
                } else {
                    (this.m_templates[trig] ??= []).push({ mid, spec: m.allocate, gen });
                }
            }
        }
    }

    fn_reset() {
        for (const st of Object.values(this.m_allocs)) {
            if (st.timer !== null) clearTimeout(st.timer);
        }
        this.m_templates = {};
        this.m_static = [];
        this.m_allocs = {};
        this.m_orphans = {};
        this.m_seen = new Set();
        this.m_seen_order = [];
    }

    fn_ownParty() {
        const ws = js_session.fn_getAndruavWS();
        return (ws !== null && ws !== undefined && typeof ws.partyID === 'string')
            ? ws.partyID : 'gcs';
    }

    /** aid = first 16 hex of sha256("<run>|<mid>|<mid>|<eid>") - matches de_comm. */
    fn_aid(p_run, p_mid, p_eid) {
        return fn_sha256Hex(p_run + '|' + p_mid + '|' + p_mid + '|' + p_eid).slice(0, 16);
    }

    /* --------------------------------------------------------- intake */

    /**
     * One decoded 1090 envelope ({entry, senderID, receivedAt}) - wired
     * from the runtime's __fleetEvent branch like js_factLog.
     */
    fn_noteEvent(p_data) {
        const env = (p_data !== null && p_data !== undefined) ? p_data.entry : null;
        if (env === null || typeof env !== 'object' || env.v !== 1) return;
        if (typeof env.src !== 'string' || env.src === '') return;
        if (typeof env.run !== 'string' || env.run === '') return;
        if (typeof env.n !== 'string' || env.n === '') return;
        this.fn_syncOperation(false);
        if (this.m_oh === '' || env.oh !== this.m_oh) return;

        if (typeof env.id === 'string' && env.id !== '') {
            if (this.m_seen.has(env.id)) return;          // a resend is a dup
            this.m_seen.add(env.id);
            this.m_seen_order.push(env.id);
            if (this.m_seen_order.length > C_SEEN_CAP) {
                this.m_seen.delete(this.m_seen_order.shift());
            }
        }
        this.fn_prune();

        switch (env.n) {
            case 'sys.alloc.bid':      this.fn_onBid(env); break;
            case 'sys.alloc.assign':   this.fn_onAssign(env); break;
            case 'sys.alloc.claim':    this.fn_onClaim(env); break;
            case 'sys.alloc.release':  this.fn_onRelease(env); break;
            case 'sys.alloc.progress': this.fn_onProgress(env); break;
            default: {
                const t = this.m_templates[env.n];
                if (t !== undefined) {
                    for (const tm of t) this.fn_begin(tm, env);
                }
                break;
            }
        }
    }

    /** a trigger envelope fired: open the aid's state (byte-identical to
     *  the vehicle's aid) and replay orphans that arrived first. */
    fn_begin(p_tm, p_env) {
        const eid = (typeof p_env.id === 'string' && p_env.id !== '') ? p_env.id : '0';
        // DE-0183: a missing run hashes as "" like the C++ twin's empty
        // string - "undefined" in the concat produced a different aid
        const run = (typeof p_env.run === 'string') ? p_env.run : '';
        const aid = this.fn_aid(run, p_tm.mid, eid);
        let st = this.m_allocs[aid];
        if (st !== undefined) { st.event = p_env; return; }
        st = this.fn_create(aid, run, p_tm.mid, p_tm.spec, p_env, p_tm.gen);
        if (st === null) return;
        const orphans = this.m_orphans[aid];
        if (orphans !== undefined) {
            delete this.m_orphans[aid];
            for (const env of orphans) {
                switch (env.n) {
                    case 'sys.alloc.bid':      this.fn_onBid(env); break;
                    case 'sys.alloc.assign':   this.fn_onAssign(env); break;
                    case 'sys.alloc.claim':    this.fn_onClaim(env); break;
                    case 'sys.alloc.release':  this.fn_onRelease(env); break;
                    case 'sys.alloc.progress': this.fn_onProgress(env); break;
                    default: break;
                }
            }
        }
    }

    fn_create(p_aid, p_run, p_mid, p_spec, p_event, p_gen) {
        if (Object.keys(this.m_allocs).length >= C_MAX_STATES) return null;
        const st = {
            aid: p_aid, run: p_run, mid: p_mid, spec: p_spec, event: p_event,
            gen: p_gen ?? null,
            bids: {}, first_bid_ms: 0, timer: null,
            assign: null, claims: {}, conflicts: [],
            sectors: {},        // index -> P4B-06 coverage state
            error: null, last_rx: Date.now(),
        };
        this.m_allocs[p_aid] = st;
        return st;
    }

    /** the sector coverage record for (st, index) - created on demand. */
    fn_sector(p_st, p_index) {
        const key = String(p_index);
        if (p_st.sectors[key] === undefined) {
            p_st.sectors[key] = {
                index: p_index,
                owner: null,        // first party seen owning the sector
                claimed_by: null,   // current claimer; null while orphaned/released
                done: {},           // lane id -> true (sys.alloc.progress/release/claim.skip)
                total: null,        // lanes total (progress payload)
                complete: false,    // the final progress message was seen
                released: null,     // {party, reason} voluntary release
                takeover: null,     // {from, by} a different party took the sector
                last_rx: null,
            };
        }
        return p_st.sectors[key];
    }

    /** a bid/claim for an aid we cannot place yet - its trigger envelope
     *  may still be in flight; buffer it (bounded). */
    fn_orphan(p_env) {
        const aid = (typeof p_env.p?.aid === 'string') ? p_env.p.aid : '';
        if (aid === '') return;
        if (this.m_orphans[aid] === undefined) {
            if (Object.keys(this.m_orphans).length >= C_MAX_ORPHANS) {
                const oldest = Object.keys(this.m_orphans)[0];
                delete this.m_orphans[oldest];
            }
            this.m_orphans[aid] = [];
        }
        if (this.m_orphans[aid].length < 32) this.m_orphans[aid].push(p_env);
    }

    /** locate the state for an alloc payload aid; non-event triggers are
     *  materialized lazily on their first envelope. */
    fn_stateFor(p_env) {
        const p = p_env.p;
        const aid = (p !== null && typeof p === 'object' && typeof p.aid === 'string')
            ? p.aid : '';
        if (aid === '') return null;
        let st = this.m_allocs[aid];
        if (st !== undefined) return st;
        // a non-event trigger's aid is run-scoped (D8) - derive it from
        // this envelope's run and match against the static table
        const run = (typeof p_env.run === 'string') ? p_env.run : '';
        for (const lazy of this.m_static) {
            if (this.fn_aid(run, lazy.mid, '0') === aid) {
                return this.fn_create(aid, run, lazy.mid, lazy.spec, null, lazy.gen);
            }
        }
        this.fn_orphan(p_env);
        return null;
    }

    fn_onBid(p_env) {
        const st = this.fn_stateFor(p_env);
        if (st === null) return;
        const p = (p_env.p !== null && typeof p_env.p === 'object') ? p_env.p : {};
        const party = (typeof p.party === 'string' && p.party !== '') ? p.party : p_env.src;
        st.bids[party] = {
            party,
            pos: p.pos ?? null, bat: p.bat ?? null,
            cur_prio: p.cur_prio ?? 0, idle: p.idle ?? false,
            // P4B-07: the layers the bidder's roster snapshot sees in
            // use - the assignment excludes them on every coordinator
            al_used: Array.isArray(p.al_used) ? p.al_used : [],
        };
        st.last_rx = Date.now();
        if (st.first_bid_ms === 0) {
            st.first_bid_ms = Date.now();
            this.fn_armTimer(st);
        }
        this.fn_dispatch();
    }

    fn_onAssign(p_env) {
        const st = this.fn_stateFor(p_env);
        if (st === null) return;
        const p = (p_env.p !== null && typeof p_env.p === 'object') ? p_env.p : {};
        // first-seen wins for display; a higher prec inside the vehicle's
        // replacement window replaces it (mirrors the vehicle rule)
        const prec = (typeof p.prec === 'number') ? p.prec : 0;
        if (st.assign === null || prec > st.assign.prec) {
            st.assign = p;
        }
        st.last_rx = Date.now();
        if (st.timer !== null) { clearTimeout(st.timer); st.timer = null; }
        this.fn_dispatch();
    }

    fn_onClaim(p_env) {
        const st = this.fn_stateFor(p_env);
        if (st === null) return;
        const p = (p_env.p !== null && typeof p_env.p === 'object') ? p_env.p : {};
        if (typeof p.index !== 'number') return;
        const party = (typeof p.party === 'string' && p.party !== '') ? p.party : p_env.src;
        const sec = this.fn_sector(st, p.index);
        // P4B-06 — a re-claim after a release, an explicit remaining-work
        // claim, or a claim over a lost owner is a takeover, not a
        // two-parties-one-index conflict.
        const takeover = p.part === 'remaining' ||
            (sec.released !== null && sec.released.party !== party) ||
            (sec.claimed_by !== null && sec.claimed_by !== party &&
                this.fn_partyLost(sec.claimed_by));
        const prev = st.claims[p.index];
        if (prev !== undefined && prev.party !== party && takeover !== true) {
            st.conflicts.push({ index: p.index, parties: [prev.party, party] });
        }
        st.claims[p.index] = { party, bidset_hash: p.bidset_hash ?? '' };
        if (sec.owner === null) sec.owner = party;
        if (takeover === true && sec.owner !== party && sec.takeover === null) {
            sec.takeover = {
                from: (sec.claimed_by !== null && sec.claimed_by !== party)
                    ? sec.claimed_by
                    : (sec.released !== null ? sec.released.party : sec.owner),
                by: party,
            };
        }
        sec.claimed_by = party;
        // a takeover carries skip_lanes = the lanes already reported done
        if (Array.isArray(p.skip)) this.fn_doneMerge(sec, p.skip);
        sec.last_rx = Date.now();
        st.last_rx = Date.now();
        this.fn_dispatch();
    }

    fn_onRelease(p_env) {
        const st = this.fn_stateFor(p_env);
        if (st === null) return;
        const p = (p_env.p !== null && typeof p_env.p === 'object') ? p_env.p : {};
        if (typeof p.index !== 'number') return;
        const party = (typeof p.party === 'string' && p.party !== '') ? p.party : p_env.src;
        const cur = st.claims[p.index];
        if (cur !== undefined && cur.party === party) delete st.claims[p.index];
        const sec = this.fn_sector(st, p.index);
        sec.released = { party, reason: (typeof p.reason === 'string') ? p.reason : '' };
        if (sec.claimed_by === party) sec.claimed_by = null;
        if (Array.isArray(p.done)) this.fn_doneMerge(sec, p.done);
        sec.last_rx = Date.now();
        st.last_rx = Date.now();
        this.fn_dispatch();
    }

    /** P4B-06 — sys.alloc.progress {aid, index, party, done:[lane ids],
     *  total, t, complete?}. Lanes are counted done only when the sender
     *  reports them; the lane in progress stays not-done. */
    fn_onProgress(p_env) {
        const st = this.fn_stateFor(p_env);
        if (st === null) return;
        const p = (p_env.p !== null && typeof p_env.p === 'object') ? p_env.p : {};
        if (typeof p.index !== 'number') return;
        const party = (typeof p.party === 'string' && p.party !== '') ? p.party : p_env.src;
        const sec = this.fn_sector(st, p.index);
        if (sec.owner === null) sec.owner = party;
        if (sec.claimed_by === null && sec.released === null) sec.claimed_by = party;
        if (Array.isArray(p.done)) this.fn_doneMerge(sec, p.done);
        if (typeof p.total === 'number') sec.total = p.total;
        if (p.complete === true) sec.complete = true;
        sec.last_rx = Date.now();
        st.last_rx = Date.now();
        this.fn_dispatch();
    }

    /** merge a lane-id list into the sector's done set ('lane3_a' and
     *  'lane3' both record 'lane3'). */
    fn_doneMerge(p_sec, p_lanes) {
        for (const l of p_lanes) {
            const id = fn_laneId(l);
            if (id !== null) p_sec.done[id] = true;
        }
    }

    /** roster state of a party: true when its newest entry is 'lost'. */
    fn_partyLost(p_party) {
        const e = js_fleetRoster.fn_entryForParty(p_party);
        return (e !== null && e !== undefined && e.state === 'lost');
    }

    /* --------------------------------------------------- coordination */

    /** bid_window_s after the first bid: compute + publish the assign. */
    fn_armTimer(p_st) {
        if (this.m_coordinate !== true || p_st.timer !== null) return;
        const w = p_st.spec.bid_window_s;
        const win = (typeof w === 'number' && w > 0) ? w * 1000 : C_BID_WINDOW_MS;
        p_st.timer = setTimeout(() => {
            p_st.timer = null;
            this.fn_publishAssign(p_st);
        }, win);
    }

    /**
     * Evaluate allocate.region/clip against the trigger envelope (the
     * same context the vehicles use), run fn_allocAssign over the
     * observed bids and publish sys.alloc.assign {prec:2, coord:<gcs>}.
     * Never publishes over an assignment already seen.
     */
    fn_publishAssign(p_st) {
        if (this.m_coordinate !== true || p_st.assign !== null) return;
        // the spec gates GCS coordination on a live session - offline the
        // vehicle-side fallback assigns deterministically instead
        if (js_session.fn_getAndruavWS() === null ||
            js_session.fn_getAndruavWS() === undefined) return;
        const op = js_operation.m_operation;
        const ctx = fn_buildInstCtx({
            event: p_st.event,
            targets: js_worldModel.fn_targets(p_st.run),
            self: {
                pos: null, bat: null, role: 'gcs',
                party: this.fn_ownParty(), alt_layer: 0,
            },
            op: {
                area: (op !== null && op !== undefined) ? op.area ?? null : null,
                params: (op !== null && op !== undefined) ? op.params ?? {} : {},
            },
        });
        const region = this.fn_evalPoly(p_st.spec.region, ctx);
        if (region.ok !== true) {
            p_st.error = region.error;
            this.fn_dispatch();
            return;
        }
        let clip = null;
        if (p_st.spec.clip !== undefined && p_st.spec.clip !== null
            && p_st.spec.clip !== '') {
            const c = this.fn_evalPoly(p_st.spec.clip, ctx);
            if (c.ok !== true) {
                p_st.error = c.error;
                this.fn_dispatch();
                return;
            }
            clip = c.poly;
        }
        const bids = Object.keys(p_st.bids).sort().map((k) => p_st.bids[k]);
        // P4B-07: the op roles' reserved layers - the same input the
        // vehicle-side package field `reserved_layers` carries
        const reserved = [];
        if (op !== null && op !== undefined && op.roles !== null &&
            op.roles !== undefined) {
            for (const rl of Object.values(op.roles)) {
                if (rl !== null && typeof rl === 'object' &&
                    typeof rl.layer === 'number') reserved.push(rl.layer);
            }
        }
        const r = fn_allocAssign({
            bids, region: region.poly, clip,
            split: p_st.spec.split, max_n: p_st.spec.max_n,
            alt_layers: (op !== null && op !== undefined) ? op.alt_layers ?? null : null,
            reserved,
        });
        if (r.ok !== true) {
            p_st.error = r.error ?? 'alloc: assign failed';
            this.fn_dispatch();
            return;
        }
        const payload = {
            aid: p_st.aid, prec: 2, coord: this.fn_ownParty(),
            ...r.assign,
        };
        js_factLog.fn_sendSys(CONST_FLEET_ALL, p_st.run, 'sys.alloc.assign', payload);
        p_st.assign = payload;
        this.fn_dispatch();
    }

    /** {ok:true, poly|null} | {ok:false, error} — null value is allowed
     *  (an empty clip), an eval error or a non-polygon value is not. */
    fn_evalPoly(p_src, p_ctx) {
        if (p_src === undefined || p_src === null || p_src === '') {
            return { ok: false, error: 'alloc: no region' };
        }
        if (typeof p_src !== 'string') {
            // DE-0003: an inline [[lat,lng],...] polygon is constant
            // geometry - evaluated once, no template context
            if (!fn_isPoly(p_src)) {
                return { ok: false, error: 'alloc: region is not a polygon' };
            }
            return { ok: true, poly: p_src };
        }
        const r = fn_evalTemplateExpr(p_src, p_ctx);
        if (r.ok !== true) return { ok: false, error: 'EXPR_ERR ' + r.error + ' ' + r.path };
        if (r.value === null || r.value === undefined) return { ok: true, poly: null };
        if (!fn_isPoly(r.value)) {
            return { ok: false, error: 'alloc: region is not a polygon' };
        }
        return { ok: true, poly: r.value };
    }

    /* ----------------------------------------------------------- read */

    /** display rows for the op panel + the map layer (latest first). */
    fn_allocations() {
        this.fn_prune();
        return Object.values(this.m_allocs)
            .map((st) => ({
                aid: st.aid, run: st.run, mid: st.mid,
                bidders: Object.keys(st.bids).sort(),
                assign: st.assign, claims: st.claims,
                conflicts: st.conflicts, error: st.error,
                sectors: this.fn_sectorRows(st),
                outcome: this.fn_outcome(st),
                last_rx: st.last_rx,
            }))
            .sort((a, b) => b.last_rx - a.last_rx);
    }

    /**
     * P4B-06 — per-sector coverage rows: done lane ids, % complete,
     * released/takeover state and the orphan flag (no current claimer,
     * or the claimer is roster-'lost', while the sector is incomplete).
     */
    fn_sectorRows(p_st) {
        const out = [];
        for (const sec of Object.values(p_st.sectors)) {
            const done = Object.keys(sec.done);
            const lost = sec.claimed_by !== null && this.fn_partyLost(sec.claimed_by);
            const orphan = sec.complete !== true &&
                sec.owner !== null &&
                (lost || sec.claimed_by === null);
            out.push({
                index: sec.index,
                owner: sec.owner,
                claimed_by: sec.claimed_by,
                done,
                done_n: done.length,
                total: sec.total,
                pct: (typeof sec.total === 'number' && sec.total > 0)
                    ? Math.round(100 * done.length / sec.total) : null,
                complete: sec.complete,
                released: sec.released,
                takeover: sec.takeover,
                orphan,
                orphan_reason: lost ? 'lost'
                    : (sec.released !== null ? 'released' : null),
            });
        }
        return out.sort((a, b) => a.index - b.index);
    }

    /**
     * P4B-06 — regenerate the template's lawnmower lanes over the
     * assigned sector polygon so the map layer can shade done/remaining
     * lanes. Uses the same alloc.* context + gen params evaluation the
     * vehicle runs at instantiation (the owner evaluates `from` against
     * its own position; lane GEOMETRY - the ids and the a/b endpoints -
     * does not depend on it).
     * Returns {ok:true, items:[GenItem]} | {ok:false, error}.
     */
    fn_sectorLanes(p_aid, p_index) {
        const st = this.m_allocs[p_aid];
        if (st === undefined || st.gen === null || st.gen === undefined ||
            typeof st.gen.type !== 'string' || st.gen.type === '') {
            return { ok: false, error: 'no gen' };
        }
        if (st.assign === null || !Array.isArray(st.assign.sectors)) {
            return { ok: false, error: 'no assign' };
        }
        const sec = st.assign.sectors.find(
            (s) => s !== null && typeof s === 'object' && s.index === p_index);
        if (sec === undefined || !fn_isPoly(sec.poly)) {
            return { ok: false, error: 'no sector' };
        }
        const op = js_operation.m_operation;
        const ctx = fn_buildInstCtx({
            event: st.event,
            targets: js_worldModel.fn_targets(st.run),
            self: {
                pos: null, bat: null, role: 'gcs',
                party: this.fn_ownParty(), alt_layer: 0,
            },
            op: {
                area: (op !== null && op !== undefined) ? op.area ?? null : null,
                params: (op !== null && op !== undefined) ? op.params ?? {} : {},
            },
            alloc: {
                sector: sec.poly,
                index: p_index,
                n: st.assign.sectors.length,
                layer: (typeof sec.layer === 'number') ? sec.layer : 0,
                layer_alt: sec.layer_alt ?? null,
            },
        });
        const params = {};
        const raw = (st.gen.params !== null && typeof st.gen.params === 'object')
            ? st.gen.params : {};
        for (const [k, v] of Object.entries(raw)) {
            if (typeof v === 'string' && fn_isExpr(v)) {
                const r = fn_evalTemplateExpr(v, ctx);
                if (r.ok !== true) {
                    return { ok: false, error: 'EXPR_ERR ' + r.error + ' ' + r.path };
                }
                params[k] = r.value;
            } else {
                params[k] = v;
            }
        }
        try {
            const res = fn_generate(st.gen.type, params);
            return { ok: true, items: res.items };
        } catch (e) {
            return { ok: false, error: (e !== null && e !== undefined) ? String(e.message ?? e) : 'gen failed' };
        }
    }

    fn_outcome(p_st) {
        if (p_st.error !== null) return 'error';
        if (p_st.conflicts.length > 0) return 'conflict';
        if (Object.keys(p_st.claims).length > 0) return 'claimed';
        if (p_st.assign !== null) return 'assigned';
        if (p_st.first_bid_ms !== 0) return 'bidding';
        return 'pending';
    }

    fn_prune() {
        const now = Date.now();
        for (const [aid, st] of Object.entries(this.m_allocs)) {
            if (now - st.last_rx > C_STATE_TTL_MS) {
                if (st.timer !== null) clearTimeout(st.timer);
                delete this.m_allocs[aid];
            }
        }
    }

    fn_dispatch() {
        js_eventEmitter.fn_dispatch(js_event.EE_allocUpdated, {});
    }
}

export const js_allocCoord = new CAllocCoord();
