/**
 * P4F-03 — js_factLog: the GCS sticky-fact log + responder.
 *
 * The GCS already receives every `_GD_` 1090 envelope. This store keeps
 * the sticky ones (a declared sticky name, a target-declared detection,
 * or an st:1 flag) per (op hash, run): the replay copies a vehicle asks
 * for when its coverage digest diverges (sys.facts.req). Replays go out
 * as ordinary 1090 envelopes with `rl` = this GCS's party and the
 * original id/src/fq/p/t, paced at <=10/s per requester, then a
 * sys.facts.done {sent: k}.
 *
 * The GCS never sends rosters and never requests facts itself — the
 * requester-driven exchange lives on the units. The GCS may also fire a
 * sticky event manually (operator "target found"): it owns a per-run fq
 * counter like any source, notes its own fires in the log, and
 * broadcasts to _GD_.
 *
 * coverage maths live in core/mission/factCover.ts (the TS twin of
 * de_comm's ev_cover, pinned by shared vectors).
 */

import { fn_coverAdd, fn_coverCount, fn_coverDigest, fn_coverEncode,
         fn_coverHave, fn_coverMissing,
         fn_coverParseHave } from '../core/mission/factCover';
import { fn_runOpHash } from '../core/mission/runOpHash';
import { js_opStore } from '../core/mission/workspace/opStore';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_operation } from '../plan/js_operation.js';
import { js_fleetClock } from './js_fleetClock.js';
import { js_gcsJournal } from './js_gcsJournal.js';
import * as js_session from '../state/session.js';
import * as js_andruav_facade from '../protocol/server_comm/js_andruav_facade.js';

const CONST_FLEET_ALL = '_GD_';
const SERVE_GAP_MS = 100;           // <=10 replays/s per requester
const REQ_LIMIT_MS = 3000;          // one req per requester per 3 s
const SYS_TTL_S = 30;               // sys.* envelopes die fast


class CFactLog {

    constructor() {
        this.m_logs = {};        // oh|run -> {byFq:{}, ids:Set, cover:{}, last_rx}
        this.m_seq = {};         // oh|run -> our own envelope seq
        this.m_fq = {};          // oh|run -> our own fact seq
        this.m_req_seen = {};    // requester -> last req ms (rate limit)
        this.m_serve = {};       // requester -> {q, sent, last, run}
        this.m_timer = null;
        this.m_oh = '';          // op hash of the loaded op
        this.m_op = '';          // its op id (the envelope "op" field)
        this.m_sticky = new Set();
        this.fn_syncOperation();
        js_eventEmitter.fn_subscribe(js_event.EE_operationUpdated, this, () => this.fn_syncOperation());
    }

    /** op doc -> {oh, sticky names}: a sticky event is declared
     *  persist:'run' (P4F-01) or carries "target" (a detection is
     *  implicitly a fact, X1). A different op = different logs. */
    fn_syncOperation() {
        const op = js_operation.m_operation;
        if (op === null || op === undefined) {
            if (this.m_oh !== '') this.fn_clear();
            return;
        }
        let oh = '';
        // MP-0437/D10 — the run identity, same hash the packages carry
        try { oh = fn_runOpHash(op, js_opStore.fn_getSnapshot().deploy?.inputs); }
        catch (e) { oh = ''; }
        const sticky = new Set();
        if (op.events !== null && typeof op.events === 'object') {
            for (const [name, decl] of Object.entries(op.events)) {
                if (decl === null || typeof decl !== 'object') continue;
                if (decl.persist === 'run' || typeof decl.target === 'string')
                    sticky.add(name);
            }
        }
        if (oh !== this.m_oh) this.fn_clear();
        this.m_oh = oh;
        this.m_op = typeof op.op === 'string' ? op.op : '';
        this.m_sticky = sticky;
    }

    fn_ownParty() {
        const ws = js_session.fn_getAndruavWS();
        return (ws !== null && ws !== undefined && typeof ws.partyID === 'string')
            ? ws.partyID : 'gcs';
    }

    fn_uuid() {
        return (typeof crypto !== 'undefined' && crypto.randomUUID)
            ? crypto.randomUUID()
            : `id-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
    }

    fn_logFor(p_oh, p_run, p_create) {
        const key = p_oh + '|' + p_run;
        let m = this.m_logs[key];
        if (m === undefined && p_create === true) {
            m = { byFq: {}, ids: new Set(), cover: {}, last_rx: 0 };
            this.m_logs[key] = m;
        }
        return m;
    }

    /**
     * One decoded 1090 envelope (the runtime's __fleetEvent payload):
     * {entry: ms, senderID, receivedAt}. sys.facts.req is answered;
     * sticky envelopes join the log; everything else is ignored.
     */
    fn_noteEvent(p_data) {
        const env = (p_data !== null && p_data !== undefined) ? p_data.entry : null;
        if (env === null || typeof env !== 'object' || env.v !== 1) return;
        if (typeof env.src !== 'string' || env.src === '') return;
        if (typeof env.run !== 'string' || env.run === '') return;
        if (typeof env.n !== 'string' || env.n === '') return;
        if (this.m_oh === '' || env.oh !== this.m_oh) return;   // another op

        if (env.n === 'sys.facts.req') {
            this.fn_serveRequest(env);
            return;
        }
        if (env.n === 'sys.facts.done') return;               // the GCS never asks
        if (env.n.indexOf('sys.') === 0) return;              // sys.* is never a fact
        const is_fact = env.st === 1 || this.m_sticky.has(env.n);
        if (!is_fact) return;

        const m = this.fn_logFor(env.oh, env.run, true);
        if (typeof env.id === 'string' && env.id !== '') {
            if (m.ids.has(env.id)) return;                    // a resend is a dup
            m.ids.add(env.id);
        }
        if (typeof env.fq === 'number' && env.fq >= 1) {
            const k = env.src + '|' + env.fq;
            if (m.byFq[k] === undefined) {
                m.byFq[k] = env;
                fn_coverAdd(m.cover, env.src, env.fq);
            }
        }
        m.last_rx = p_data.receivedAt;
    }

    /** sys.facts.req {have}: queue every held fact the requester lacks,
     *  paced <=10/s, then sys.facts.done {sent}. Rate-limited per
     *  requester (1/3 s). */
    fn_serveRequest(p_env) {
        const requester = p_env.src;
        const now = Date.now();
        const last = this.m_req_seen[requester];
        if (last !== undefined && now - last < REQ_LIMIT_MS) return;
        this.m_req_seen[requester] = now;
        const have = fn_coverParseHave(
            (p_env.p !== null && typeof p_env.p === 'object') ? p_env.p.have : null);
        if (have === null) return;
        const m = this.fn_logFor(p_env.oh, p_env.run, false);
        if (m === undefined) {
            this.fn_sendSys(requester, p_env.run, 'sys.facts.done', { sent: 0 });
            return;
        }
        const q = [];
        for (const src of Object.keys(m.cover)) {
            for (const fq of fn_coverMissing(m.cover, src, have[src])) {
                const e = m.byFq[src + '|' + fq];
                if (e !== undefined) q.push(e);
            }
        }
        // a fresh request supersedes an older queued serve
        this.m_serve[requester] = { run: p_env.run, q, sent: 0, last: 0 };
        this.fn_armServe();
    }

    fn_armServe() {
        if (this.m_timer !== null) return;
        this.m_timer = setInterval(() => this.fn_serveTick(Date.now()), SERVE_GAP_MS);
    }

    /** one paced drain step: one replay per requester per SERVE_GAP_MS;
     *  a drained queue ends with sys.facts.done {sent}. */
    fn_serveTick(p_now) {
        let active = false;
        for (const [party, s] of Object.entries(this.m_serve)) {
            if (s.q.length === 0) continue;
            if (p_now - s.last < SERVE_GAP_MS) { active = true; continue; }
            const e = s.q.shift();
            s.last = p_now;
            ++s.sent;
            // the original envelope verbatim + rl = us (the receiver's
            // relay rule needs rl == the stamped sender)
            const out = Object.assign({}, e, { st: 1, rl: this.fn_ownParty(), ack: true });
            js_andruav_facade.AndruavClientFacade.API_sendEvent(party, out);
            active = true;
        }
        for (const [party, s] of Object.entries(this.m_serve)) {
            if (s.q.length !== 0) continue;
            this.fn_sendSys(party, s.run, 'sys.facts.done', { sent: s.sent });
            delete this.m_serve[party];
        }
        if (active === false && Object.keys(this.m_serve).length === 0 &&
            this.m_timer !== null) {
            clearInterval(this.m_timer);
            this.m_timer = null;
        }
    }

    /** a sys.* envelope: a 1090 like the units send - own seq, no fact
     *  fields, never acked, never logged */
    fn_sendSys(p_target, p_run, p_name, p_p) {
        const key = this.m_oh + '|' + p_run;
        const seq = (this.m_seq[key] = (this.m_seq[key] ?? 0) + 1);
        const fleet = js_fleetClock.fn_nowFleet();
        js_andruav_facade.AndruavClientFacade.API_sendEvent(p_target, {
            v: 1, op: this.m_op, oh: this.m_oh, run: p_run,
            id: this.fn_uuid(), src: this.fn_ownParty(), seq,
            t: fleet.tq >= 1 ? Math.round(fleet.ms) : 0,
            age: 0, ttl: SYS_TTL_S, n: p_name,
            p: (p_p !== null && typeof p_p === 'object') ? p_p : {},
        });
    }

    /**
     * Manual sticky fire (operator "target found"): the GCS is a source
     * like any unit - it owns its per-run fq, notes its own fire in the
     * log, and broadcasts to _GD_.
     */
    fn_fire(p_run, p_name, p_payload, p_target) {
        if (this.m_oh === '' || typeof p_run !== 'string' || p_run === '') return null;
        if (typeof p_name !== 'string' || p_name === '' ||
            p_name.indexOf('sys.') === 0) return null;
        const key = this.m_oh + '|' + p_run;
        const seq = (this.m_seq[key] = (this.m_seq[key] ?? 0) + 1);
        const fq  = (this.m_fq[key]  = (this.m_fq[key]  ?? 0) + 1);
        const fleet = js_fleetClock.fn_nowFleet();
        const env = {
            v: 1, op: this.m_op, oh: this.m_oh, run: p_run,
            id: this.fn_uuid(), src: this.fn_ownParty(), seq,
            t: fleet.tq >= 1 ? Math.round(fleet.ms) : 0,
            age: 0, ttl: 86400, n: p_name,
            p: (p_payload !== null && typeof p_payload === 'object') ? p_payload : {},
            st: 1, fq, ack: true,
        };
        if (typeof p_target === 'string' && p_target !== '') env.tgt = p_target;
        // our own fire joins the log so requests see it
        this.fn_noteEvent({ entry: env, senderID: env.src, receivedAt: Date.now() });
        // P6-08 — the operator journal: a manual fact fire
        js_gcsJournal.fn_noteOperator(p_run, `emit ${p_name}`);
        js_andruav_facade.AndruavClientFacade.API_sendEvent(CONST_FLEET_ALL, env);
        return env;
    }

    // ------------------------------------------------------------ reads

    fn_cover(p_oh, p_run) {
        const m = this.fn_logFor(p_oh, p_run, false);
        return (m !== undefined) ? m.cover : {};
    }
    fn_count(p_oh, p_run) { return fn_coverCount(this.fn_cover(p_oh, p_run)); }
    fn_digest(p_oh, p_run) { return fn_coverDigest(this.fn_cover(p_oh, p_run)); }
    fn_haveJson(p_oh, p_run) { return fn_coverHave(this.fn_cover(p_oh, p_run)); }
    fn_encode(p_oh, p_run) { return fn_coverEncode(this.fn_cover(p_oh, p_run)); }

    fn_clear() {
        this.m_logs = {};
        this.m_seq = {};
        this.m_fq = {};
        this.m_req_seen = {};
        this.m_serve = {};
        if (this.m_timer !== null) {
            clearInterval(this.m_timer);
            this.m_timer = null;
        }
    }
}

export const js_factLog = new CFactLog();
