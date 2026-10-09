/**
 * TASK-P6-06 — js_runJournal: the 1088 journal cache behind the Run
 * tab's timeline hover.
 *
 * fn_request(party, run) starts a paged download ("{a:'journal',
 * from:<n>}" — the same request the Supervisor tab's download button
 * sends); each EE_unitSupervisorJournal page appends at its `from`
 * index, paced SV_JOURNAL_PAGE_GAP_MS apart so a long journal never
 * starves telemetry. The completed buffer is cached per (party, run)
 * and reused until the run changes — a second hover costs nothing.
 *
 * fn_near() returns the parsed lines around a fleet-ms instant for the
 * hover tooltip: the line's unix_ms plus the newest CLOCK offset
 * (fleet_minus_unix_ms) lands it on the fleet axis.
 *
 * TASK-SG-10: {a:'journal'} carries the requested run so de_comm pages
 * the run's retained journal file even after the run ended; a pruned
 * or unknown run answers {run, err:'not_retained'} which ends the
 * fetch with 'journal not retained' on record. Old units ignore the
 * run field and keep paging the live buffer — when the run isn't live
 * their pages just never match and the fetch times out, unchanged.
 * fn_requestList() sends {a:'journals'} for the unit's retained-run
 * listing ([{run,size,t0,t1}]); an old unit never answers, so a null
 * listing only means 'unknown', never 'empty'.
 */
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import * as js_session from '../state/session.js';
import { fn_journalFleetMs, fn_parseJournalLine } from '../core/mission/run/runView';

// one page request that never gets its reply ends the fetch silently
const RUN_JOURNAL_PAGE_TIMEOUT_MS = 15000;
// gap before the next page request (P2-12: <= 1 request / 200 ms)
const RUN_JOURNAL_PAGE_GAP_MS = 200;

class CRunJournal {

    constructor() {
        /** '<party>|<run>' -> {lines, next, done, error, error_text, timer, pace}. */
        this.m_cache = new Map();
        /** '<party>' -> {entries:[{run,size,t0,t1}]|null, answered} — {a:'journals'}. */
        this.m_lists = new Map();
        this.m_listeners = new Set();
        this.m_snapshot = { v: 0 };
        js_eventEmitter.fn_subscribe(js_event.EE_unitSupervisorJournal, this,
            (_me, p_data) => this.fn_onPage(p_data));
    }

    fn_key(p_party, p_run) { return p_party + '|' + p_run; }

    /** start (or reuse) the paged fetch; safe to call on every hover. */
    fn_request(p_party, p_run) {
        const c_key = this.fn_key(p_party, p_run);
        const c_cur = this.m_cache.get(c_key);
        if (c_cur !== undefined && c_cur.error !== true) return;   // cached / in flight
        const c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit(p_party);
        if (c_unit === null || c_unit === undefined) return;
        const c_facade = js_session.fn_getAndruavFacade();
        if (c_facade === null || c_facade === undefined) return;
        const c_st = {
            party: p_party, run: p_run, lines: [], next: 0,
            done: false, error: false, error_text: null,
            timer: null, pace: null,
        };
        this.m_cache.set(c_key, c_st);
        this.fn_ask(c_st, 0);
    }

    fn_ask(p_st, p_from) {
        const c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit(p_st.party);
        const c_facade = js_session.fn_getAndruavFacade();
        if (c_unit === null || c_unit === undefined ||
            c_facade === null || c_facade === undefined) {
            p_st.error = true;
            return;
        }
        p_st.timer = setTimeout(() => this.fn_timeout(p_st), RUN_JOURNAL_PAGE_TIMEOUT_MS);
        // TASK-SG-10 — carry the run so a new unit pages its retained
        // file; old units ignore the field (unchanged {from} request)
        c_facade.API_supervisorAction(c_unit, 'journal', { from: p_from, run: p_st.run });
    }

    /** ask a unit for its retained-run listing ({a:'journals'}, 1088). */
    fn_requestList(p_party) {
        const c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit(p_party);
        const c_facade = js_session.fn_getAndruavFacade();
        if (c_unit === null || c_unit === undefined ||
            c_facade === null || c_facade === undefined) return;
        if (this.m_lists.has(p_party) === false) {
            this.m_lists.set(p_party, { entries: null, answered: false });
        }
        c_facade.API_supervisorAction(c_unit, 'journals', {});
    }

    fn_onPage(p_data) {
        if (p_data === null || p_data === undefined ||
            p_data.unit === null || p_data.unit === undefined) return;
        const c_party = p_data.unit.getPartyID();
        // TASK-SG-10 — an {a:'journals'} reply is the retained-run
        // listing, not a page
        if (Array.isArray(p_data.journals)) {
            this.m_lists.set(c_party, { entries: p_data.journals, answered: true });
            this.fn_bump();
            return;
        }
        const c_page = p_data.page;
        if (c_page === null || c_page === undefined) return;
        // a unit only reports the journal of its current run — match on
        // party alone; the run id shifts when a new run starts
        const c_st = this.m_cache.get(this.fn_key(c_party, c_page.run));
        if (c_st === undefined || c_st.done === true) return;
        if (c_st.timer !== null) { clearTimeout(c_st.timer); c_st.timer = null; }
        // TASK-SG-10 — err (e.g. 'not_retained') for the requested run
        // ends the fetch with the reason on record
        if (typeof c_page.err === 'string' && c_page.err !== '') {
            if (c_st.pace !== null) { clearTimeout(c_st.pace); c_st.pace = null; }
            c_st.done = true;
            c_st.error = true;
            c_st.error_text = (c_page.err === 'not_retained')
                ? 'journal not retained' : c_page.err;
            this.fn_bump();
            return;
        }
        // a page that does not continue the buffer starts it over (the
        // run changed mid-fetch)
        if (c_page.from !== c_st.next) c_st.lines = [];
        for (let i = 0; i < c_page.lines.length; ++i) {
            c_st.lines[c_page.from + i] = c_page.lines[i];
        }
        c_st.next = c_page.from + c_page.lines.length;
        if (c_page.more === true) {
            const st = c_st;
            st.pace = setTimeout(() => {
                st.pace = null;
                this.fn_ask(st, st.next);
            }, RUN_JOURNAL_PAGE_GAP_MS);
        } else {
            c_st.done = true;
        }
        this.fn_bump();
    }

    fn_timeout(p_st) {
        p_st.timer = null;
        p_st.done = true;
        p_st.error = true;
        p_st.error_text = 'download timed out';
        this.fn_bump();
    }

    fn_bump() {
        this.m_snapshot = { v: this.m_snapshot.v + 1 };
        for (const fn of this.m_listeners) fn();
    }

    /* ---------------------------------------------------------- reads */

    /** raw lines of a unit's run journal, or null before/while fetched. */
    fn_lines(p_party, p_run) {
        const c_st = this.m_cache.get(this.fn_key(p_party, p_run));
        return (c_st !== undefined && c_st.lines.length > 0) ? c_st.lines : null;
    }

    /** 'idle' | 'loading' | 'ready' | 'error' — the hover's spinner cue. */
    fn_state(p_party, p_run) {
        const c_st = this.m_cache.get(this.fn_key(p_party, p_run));
        if (c_st === undefined) return 'idle';
        if (c_st.error === true) return 'error';
        return c_st.done === true ? 'ready' : 'loading';
    }

    /** the finished fetch's reason ('journal not retained', 'download timed out'). */
    fn_error(p_party, p_run) {
        const c_st = this.m_cache.get(this.fn_key(p_party, p_run));
        return (c_st !== undefined && c_st.error === true) ? c_st.error_text : null;
    }

    /**
     * TASK-SG-10 — the unit's retained runs [{run,size,t0,t1}] once an
     * {a:'journals'} reply arrived, else null (never asked, or an old
     * unit that doesn't know the action).
     */
    fn_journals(p_party) {
        const c_list = this.m_lists.get(p_party);
        return (c_list !== undefined && c_list.answered === true)
            ? c_list.entries : null;
    }

    /**
     * The `p_count` journal lines nearest `p_t_ms` (fleet axis): each
     * line's stamp is its unix_ms plus the newest CLOCK offset (default
     * 0 — a tq-0 vehicle's system clock is shown as-is).
     */
    fn_near(p_party, p_run, p_t_ms, p_count) {
        const c_lines = this.fn_lines(p_party, p_run);
        if (c_lines === null) return null;
        const c_stamped = fn_journalFleetMs(c_lines, 0);
        // nearest by |t - p_t_ms|, then journal order around it
        let c_best = -1;
        let c_dist = Infinity;
        for (let i = 0; i < c_stamped.length; ++i) {
            const d = Math.abs(c_stamped[i].t_ms - p_t_ms);
            if (d < c_dist) { c_dist = d; c_best = i; }
        }
        if (c_best < 0) return [];
        const c_half = Math.floor((p_count ?? 8) / 2);
        const c_lo = Math.max(0, c_best - c_half);
        const c_hi = Math.min(c_stamped.length, c_lo + (p_count ?? 8));
        return c_stamped.slice(c_lo, c_hi);
    }

    /** parsed marks for the timeline's journal lane (kind + stamp). */
    fn_marks(p_party, p_run) {
        const c_lines = this.fn_lines(p_party, p_run);
        if (c_lines === null) return null;
        return fn_journalFleetMs(c_lines, 0)
            .filter((e) => e.line.kind !== 'CLOCK')
            .map((e) => ({ t_ms: e.t_ms, kind: e.line.kind, text: e.line.text }));
    }

    fn_parseLine(p_line) { return fn_parseJournalLine(p_line); }

    /* --------------------------------- useSyncExternalStore contract */

    fn_subscribe(p_listener) {
        this.m_listeners.add(p_listener);
        return () => this.m_listeners.delete(p_listener);
    }

    fn_getSnapshot() { return this.m_snapshot; }

    fn_clear() {
        for (const st of this.m_cache.values()) {
            if (st.timer !== null) clearTimeout(st.timer);
            if (st.pace !== null) clearTimeout(st.pace);
        }
        this.m_cache.clear();
        this.m_lists.clear();
        this.fn_bump();
    }
}

export const js_runJournal = new CRunJournal();
