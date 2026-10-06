/**
 * TASK-P4B-09 — the GCS approval queue store.
 *
 * Vehicles raise approval requests (activate / launch / action) in their
 * 1087 status `approvals` list; this module aggregates them across all
 * units, answers them with an addressed 1090 `sys.approval`
 * ({req, decision, by}) and keeps resending a decision every
 * C_RESEND_MS while the request stays pending - the status broadcast is
 * the ack, there is no reply envelope.
 *
 * A 1 s tick scans the unit list: a request key never seen before is
 * spoken once (js_speak) and an EE_approvalQueueUpdated is dispatched so
 * the floating panel repaints. Request keys are '<party>|<req>' so the
 * same req id from two vehicles stays distinct, and a request that
 * reappears after expiring (same key re-added) is spoken again - the
 * seen set forgets a key once it leaves the status.
 *
 * The countdown shows the vehicle-provided `left_s` verbatim: the
 * vehicle's monotonic clock owns the timeout; the GCS never recomputes
 * it (CLOCK.md T1).
 *
 * P6-07 — operator-facing states: while a sent decision stays pending
 * the row reports 'sent' (first send) then 'retrying' (a resend went
 * out); when the vehicle drops the request the row moves to
 * fn_resolved() for C_RESOLVED_MS as 'ack' — or 'too_late' when the
 * last seen left_s had already hit 0 (the vehicle's own timeout won).
 * While any request sits under C_NEAR_S the tick re-speaks a short
 * alert at most every C_REALERT_MS, and the tab title flashes a
 * '⚠ <n>' badge (the base title is captured once per busy episode and
 * restored the moment the queue empties — works whatever page mounts
 * the panel).
 */
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { js_factLog } from './js_factLog.js';
import { js_gcsJournal } from './js_gcsJournal.js';
import * as js_session from '../state/session.js';
import { js_speak } from '../js_speak.js';

const C_TICK_MS     = 1000;   // the scan/resend cadence
const C_RESEND_MS   = 3000;   // an unanswered decision is resent at this pace
const C_SEEN_CAP    = 256;    // request keys remembered for speak-once
const C_RESOLVED_MS = 10000;  // P6-07: a consumed request stays listed this long
const C_RESOLVED_CAP = 16;    // P6-07: resolved rows kept at most
const C_NEAR_S      = 30;     // P6-07: re-alert while any request is under this
const C_REALERT_MS  = 20000;  // P6-07: ... at most every this

class CApprovalQueue {
    constructor() {
        /** '<party>|<req>' -> {party, run, req, decision, sends, last_ms,
         *  left_s, kind, mission, summary, unit_name}. */
        this.m_decided = {};
        /** keys currently/recently live - speak-once tracking. */
        this.m_seen = new Set();
        /** key -> local ms the request first surfaced (image anchor). */
        this.m_seenAt = {};
        /** recently consumed requests: [{key,...,decision,outcome,at_ms}]. */
        this.m_resolved = [];
        this.m_lastRealert = 0;   // last near-timeout voice alert
        this.m_title_base = null; // document.title before the flash (null = idle)
        this.m_title_on = false;  // flash phase
        this.m_timer = setInterval(() => this.fn_tick(), C_TICK_MS);
    }

    fn_ownParty() {
        const ws = js_session.fn_getAndruavWS();
        return (ws !== null && ws !== undefined && typeof ws.partyID === 'string')
            ? ws.partyID : 'gcs';
    }

    /**
     * Every pending request across all units, oldest (t_req) first.
     * Rows carry `decision` ('approve'|'deny') while a sent decision is
     * still being retried, so the panel can show it as in-flight.
     */
    fn_pending() {
        const out = [];
        const list = js_session.fn_getAndruavUnitList();
        const units = (list !== null && list !== undefined && typeof list.fn_getUnitValues === 'function')
            ? list.fn_getUnitValues() : undefined;
        if (!Array.isArray(units)) return out;
        for (const unit of units) {
            if (unit === null || unit === undefined) continue;
            const sv = unit.m_Supervisor;
            if (sv === null || sv === undefined || !Array.isArray(sv.approvals)) continue;
            for (const a of sv.approvals) {
                if (a === null || typeof a !== 'object' ||
                    typeof a.req !== 'string' || a.req === '') continue;
                const key = unit.getPartyID() + '|' + a.req;
                const d = this.m_decided[key];
                out.push({
                    key,
                    unit,
                    party: unit.getPartyID(),
                    unit_name: unit.m_unitName || unit.getPartyID(),
                    run: (typeof sv.run === 'string') ? sv.run : '',
                    req: a.req,
                    kind: (typeof a.kind === 'string') ? a.kind : '',
                    mission: (typeof a.mission === 'string') ? a.mission : '',
                    tid: (typeof a.tid === 'string') ? a.tid : null,
                    action: (typeof a.action === 'string') ? a.action : null,
                    summary: (typeof a.summary === 'string') ? a.summary : '',
                    t_req: (typeof a.t_req === 'number') ? a.t_req : 0,
                    left_s: (typeof a.left_s === 'number') ? a.left_s : null,
                    timeout_s: (typeof a.timeout_s === 'number') ? a.timeout_s : null,
                    policy: (typeof a.policy === 'string') ? a.policy : '',
                    decision: (d !== undefined) ? d.decision : null,
                    // P6-07: 'sent' after the first send, 'retrying' once a
                    // resend went out while the request stays pending
                    decision_state: (d === undefined) ? null
                        : (d.sends > 1 ? 'retrying' : 'sent'),
                    // P6-07: local ms this request first surfaced (image
                    // correlation anchor - the popup's req.at equivalent)
                    seen_ms: (this.m_seenAt[key] !== undefined) ? this.m_seenAt[key] : 0,
                });
            }
        }
        // oldest first; requests without a fleet timestamp sort last in
        // wire order
        out.sort((x, y) =>
            (x.t_req > 0 ? x.t_req : Number.MAX_SAFE_INTEGER) -
            (y.t_req > 0 ? y.t_req : Number.MAX_SAFE_INTEGER));
        return out;
    }

    /**
     * Answer one request. `p_row` is a fn_pending() row (or anything
     * carrying party/run/req). The decision is sent now and retried by
     * fn_tick() until the request leaves the vehicle's status.
     */
    fn_decide(p_row, p_decision) {
        if (p_row === null || p_row === undefined ||
            typeof p_row.party !== 'string' || p_row.party === '' ||
            typeof p_row.req !== 'string' || p_row.req === '') return;
        const key = p_row.party + '|' + p_row.req;
        const d = this.m_decided[key] = {
            party: p_row.party,
            run: (typeof p_row.run === 'string') ? p_row.run : '',
            req: p_row.req,
            decision: p_decision,
            // P6-07 — kept so the resolved row can be rendered after the
            // request itself left the status
            kind: (typeof p_row.kind === 'string') ? p_row.kind : '',
            mission: (typeof p_row.mission === 'string') ? p_row.mission : '',
            summary: (typeof p_row.summary === 'string') ? p_row.summary : '',
            unit_name: (typeof p_row.unit_name === 'string') ? p_row.unit_name : p_row.party,
            left_s: (typeof p_row.left_s === 'number') ? p_row.left_s : null,
            sends: 0,
            last_ms: 0,
        };
        this.fn_send(d);
        // P6-08 — the operator journal: the decision + what it answered
        js_gcsJournal.fn_noteOperator(d.run,
            `approval ${p_decision} ${(typeof p_row.kind === 'string') ? p_row.kind : ''}` +
            ` req=${p_row.req} unit=${p_row.party}` +
            ((typeof p_row.mission === 'string' && p_row.mission !== '')
                ? ` mission=${p_row.mission}` : ''));
        js_eventEmitter.fn_dispatch(js_event.EE_approvalQueueUpdated, {});
    }

    fn_send(p_d) {
        if (p_d.run === '') return;   // no run on the wire -> nothing to address
        js_factLog.fn_sendSys(p_d.party, p_d.run, 'sys.approval', {
            req: p_d.req, decision: p_d.decision, by: this.fn_ownParty(),
        });
        p_d.last_ms = Date.now();
        p_d.sends = p_d.sends + 1;    // P6-07: >1 = 'retrying'
    }

    /**
     * P6-07 — the last few seconds of requests the vehicle already
     * consumed while our decision was in flight:
     *   outcome 'ack'      — the request left the status (ack'ed)
     *   outcome 'too_late' — its left_s had hit 0 first (the vehicle's
     *                        own timeout already denied it)
     */
    fn_resolved() {
        const now = Date.now();
        return this.m_resolved.filter((r) => now - r.at_ms <= C_RESOLVED_MS);
    }

    /**
     * P6-07 — flash the browser tab while requests wait: alternates the
     * captured base title with '⚠ <count>' once a tick, restores the
     * base the moment the queue empties. The base is captured once per
     * busy episode so a title some other page set between episodes is
     * never clobbered.
     */
    fn_titleFlash(p_pending) {
        if (typeof document === 'undefined' || document === null) return;
        if (p_pending > 0) {
            if (this.m_title_base === null) {
                this.m_title_base = document.title;
                this.m_title_on = false;
            }
            this.m_title_on = !this.m_title_on;
            document.title = (this.m_title_on === true)
                ? '⚠ ' + p_pending + ' · ' + this.m_title_base
                : this.m_title_base;
        } else if (this.m_title_base !== null) {
            document.title = this.m_title_base;
            this.m_title_base = null;
            this.m_title_on = false;
        }
    }

    /**
     * 1 s scan: speak newly-seen requests, keep a decided request's run
     * id + last-known countdown fresh, resend while it stays pending,
     * move a consumed request into the resolved list, re-alert while
     * anything sits near its timeout, flash the tab title, and forget
     * seen keys once the request leaves the status.
     */
    fn_tick() {
        const rows = this.fn_pending();
        const live = new Set(rows.map((r) => r.key));
        const now = Date.now();
        let changed = false;
        let near = null;   // first request under C_NEAR_S (oldest first)
        for (const r of rows) {
            if (near === null && typeof r.left_s === 'number' && r.left_s < C_NEAR_S) {
                near = r;
            }
            if (this.m_seen.has(r.key) !== true) {
                this.m_seen.add(r.key);
                this.m_seenAt[r.key] = now;
                if (this.m_seen.size > C_SEEN_CAP) {
                    this.m_seen.delete(this.m_seen.values().next().value);
                }
                js_speak.fn_speak(r.unit_name + ' requests ' + r.kind + ' approval');
                changed = true;
                // P6-07 — the fresh-request voice IS the first alert; the
                // 20 s re-alert cadence counts from it, not a doubled beep
                if (near === r) this.m_lastRealert = now;
            }
            const d = this.m_decided[r.key];
            if (d !== undefined) {
                d.run = r.run;          // a new run re-addresses it
                d.left_s = r.left_s;    // last-known countdown -> ack/too_late
                d.kind = r.kind;
                d.mission = r.mission;
                d.summary = r.summary;
                d.unit_name = r.unit_name;
            }
        }
        for (const key of Object.keys(this.m_decided)) {
            const d = this.m_decided[key];
            if (live.has(key) !== true) {
                delete this.m_decided[key];
                // P6-07 — the status broadcast is the ack: keep the
                // answered request visible for a few seconds. If its
                // countdown had already hit 0 the vehicle's own timeout
                // denied it before our decision landed.
                this.m_resolved.push({
                    key: key,
                    party: d.party,
                    unit_name: d.unit_name,
                    run: d.run,
                    req: d.req,
                    kind: d.kind,
                    mission: d.mission,
                    summary: d.summary,
                    decision: d.decision,
                    outcome: (typeof d.left_s === 'number' && d.left_s <= 0)
                        ? 'too_late' : 'ack',
                    at_ms: now,
                });
                if (this.m_resolved.length > C_RESOLVED_CAP) this.m_resolved.shift();
                changed = true;
                continue;
            }
            if (now - d.last_ms >= C_RESEND_MS) this.fn_send(d);
        }
        for (const key of Array.from(this.m_seen)) {
            if (live.has(key) !== true) {
                this.m_seen.delete(key);          // re-raising it re-speaks
                delete this.m_seenAt[key];
            }
        }
        // P6-07 — near-timeout re-alert: a short voice note at most every
        // C_REALERT_MS while any request sits under C_NEAR_S
        if (near !== null && now - this.m_lastRealert >= C_REALERT_MS) {
            this.m_lastRealert = now;
            js_speak.fn_speak('approval for ' + near.unit_name + ' expires soon');
        }
        // resolved rows age out of the list
        const keep = this.m_resolved.filter((r) => now - r.at_ms <= C_RESOLVED_MS);
        if (keep.length !== this.m_resolved.length) {
            this.m_resolved = keep;
            changed = true;
        }
        this.fn_titleFlash(rows.length);
        if (changed) {
            js_eventEmitter.fn_dispatch(js_event.EE_approvalQueueUpdated, {});
        }
    }

    fn_clear() {
        this.fn_titleFlash(0);    // hand the tab title back first
        this.m_decided = {};
        this.m_seen = new Set();
        this.m_seenAt = {};
        this.m_resolved = [];
        this.m_lastRealert = 0;
    }
}

export const js_approvalQueue = new CApprovalQueue();
