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
 */
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { js_factLog } from './js_factLog.js';
import { js_gcsJournal } from './js_gcsJournal.js';
import * as js_session from '../state/session.js';
import { js_speak } from '../js_speak.js';

const C_TICK_MS    = 1000;   // the scan/resend cadence
const C_RESEND_MS  = 3000;   // an unanswered decision is resent at this pace
const C_SEEN_CAP   = 256;    // request keys remembered for speak-once

class CApprovalQueue {
    constructor() {
        /** '<party>|<req>' -> {party, run, req, decision, last_ms}. */
        this.m_decided = {};
        /** keys currently/recently live - speak-once tracking. */
        this.m_seen = new Set();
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
    }

    /**
     * 1 s scan: speak newly-seen requests, keep a decided request's run
     * id fresh, resend while it stays pending, and forget decisions +
     * seen keys once the request leaves the status.
     */
    fn_tick() {
        const rows = this.fn_pending();
        const live = new Set(rows.map((r) => r.key));
        let changed = false;
        for (const r of rows) {
            if (this.m_seen.has(r.key) !== true) {
                this.m_seen.add(r.key);
                if (this.m_seen.size > C_SEEN_CAP) {
                    this.m_seen.delete(this.m_seen.values().next().value);
                }
                js_speak.fn_speak(r.unit_name + ' requests ' + r.kind + ' approval');
                changed = true;
            }
            const d = this.m_decided[r.key];
            if (d !== undefined) d.run = r.run;   // a new run re-addresses it
        }
        const now = Date.now();
        for (const key of Object.keys(this.m_decided)) {
            const d = this.m_decided[key];
            if (live.has(key) !== true) {
                delete this.m_decided[key];       // the vehicle consumed it
                continue;
            }
            if (now - d.last_ms >= C_RESEND_MS) this.fn_send(d);
        }
        for (const key of Array.from(this.m_seen)) {
            if (live.has(key) !== true) {
                this.m_seen.delete(key);          // re-raising it re-speaks
            }
        }
        if (changed) {
            js_eventEmitter.fn_dispatch(js_event.EE_approvalQueueUpdated, {});
        }
    }

    fn_clear() {
        this.m_decided = {};
        this.m_seen = new Set();
    }
}

export const js_approvalQueue = new CApprovalQueue();
