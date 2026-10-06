/**
 * TASK-P6-08 — js_gcsJournal: the GCS's own journal (unit 'gcs').
 *
 * The vehicles journal their own view (1088); the GCS journals what only
 * it sees: the fleet events as they arrived (1090 envelopes carry the
 * payloads the vehicle journal text omits — pos/file/tid), roster
 * position samples (POS lines) and the operator's actions (OPERATOR
 * lines, P6-07). The result uploads as a de_journal row under unit
 * 'gcs' and folds through the same merge core.
 *
 * Line wire format is the supervisor's own:
 *   "<unix_ms> <st> <mis|-> <seq|-> <KIND> <text>"   (GCS writes '- - -')
 * plus CLOCK lines stamped from js_fleetClock so the page lands on the
 * fleet axis exactly like a vehicle page.
 *
 * Impure singleton — timestamps, the event emitter feed, the fleet
 * clock. The text shaping is trivial enough to live inline.
 */
import { js_fleetClock } from './js_fleetClock.js';
import { js_runStore } from './js_runStore.js';

const C_GCS_STATE = '-';
/** journal line budget per run — mirrors the supervisor's own bound. */
const C_MAX_LINES = 20000;
/** min gap between POS samples of one party (roster runs ~1 Hz). */
const C_POS_GAP_MS = 2000;
/** a fleet-offset change this large re-stamps the CLOCK line. */
const C_CLOCK_RESYNC_MS = 200;
/** emit a fresh CLOCK line at least every N recorded lines. */
const C_CLOCK_EVERY_LINES = 200;

class CGcsJournal {

    constructor() {
        /** run -> { lines: string[], pos_seen: {}, clock_off: number|null,
         *           clock_at: number, dropped: number } */
        this.m_logs = {};
    }

    fn_log(p_run) {
        if (typeof p_run !== 'string' || p_run === '') return null;
        let m = this.m_logs[p_run];
        if (m === undefined) {
            m = { lines: [], pos_seen: {}, clock_off: null, clock_at: -1, dropped: 0 };
            this.m_logs[p_run] = m;
        }
        return m;
    }

    /**
     * Append one line, preceded by a CLOCK line when the fleet offset is
     * new or materially moved (or every C_CLOCK_EVERY_LINES lines — a
     * late joiner still finds an offset nearby).
     */
    fn_push(p_run, p_kind, p_text) {
        const m = this.fn_log(p_run);
        if (m === null) return;
        const now = Date.now();
        const fc = js_fleetClock.fn_nowFleet();
        const off = (fc.tq >= 1) ? Math.round(fc.ms) - now : 0;
        if (fc.tq >= 1 && (m.clock_off === null ||
                Math.abs(off - m.clock_off) > C_CLOCK_RESYNC_MS ||
                m.lines.length - m.clock_at > C_CLOCK_EVERY_LINES)) {
            m.lines.push(`${now} ${C_GCS_STATE} - - CLOCK ` +
                `tq=${fc.tq} err_ms=${Math.round(fc.err_ms ?? 0)} ` +
                `fleet_minus_unix_ms=${off}`);
            m.clock_off = off;
            m.clock_at = m.lines.length;
        }
        if (m.lines.length >= C_MAX_LINES) {
            ++m.dropped;
            return;
        }
        m.lines.push(`${now} ${C_GCS_STATE} - - ${p_kind} ${p_text}`);
    }

    /* ---------------------------------------------------------- feeds */

    /**
     * runtime __fleetEvent payload: {unit, senderID, entry, receivedAt}.
     * Every non-sys envelope of a known run becomes an EVENT_IN line
     * carrying the fields the vehicle journal text omits (pos/file/tid)
     * — they are what the replay pins bind to.
     */
    fn_noteEvent(p_data) {
        const env = (p_data !== null && p_data !== undefined) ? p_data.entry : null;
        if (env === null || typeof env !== 'object' || env.v !== 1) return;
        if (typeof env.src !== 'string' || env.src === '') return;
        if (typeof env.run !== 'string' || env.run === '') return;
        if (typeof env.n !== 'string' || env.n === '') return;
        if (env.n.indexOf('sys.') === 0) return;      // bus plumbing, not replay content

        let text = `event ${env.n} src=${env.src}`;
        if (typeof env.id === 'string' && env.id !== '') text += ` id=${env.id}`;
        const p = env.p;
        if (p !== null && typeof p === 'object') {
            if (Array.isArray(p.pos) && p.pos.length >= 2) {
                text += ` pos=${p.pos[0]},${p.pos[1]}`;
            }
            if (typeof p.file === 'string' && p.file !== '') text += ` file=${p.file}`;
            if (typeof p.tid === 'string' && p.tid !== '') text += ` tid=${p.tid}`;
        }
        this.fn_push(env.run, 'EVENT_IN', text);
    }

    /**
     * runtime __fleetRoster payload: {unit, senderID, entry, receivedAt}.
     * One POS sample per party per C_POS_GAP_MS keeps the trail cheap
     * while the map still has a point everywhere a pin lands.
     */
    fn_noteRoster(p_data) {
        const ms = (p_data !== null && p_data !== undefined &&
            p_data.entry !== null && p_data.entry !== undefined)
            ? p_data.entry.ms : null;
        if (ms === null || typeof ms !== 'object') return;
        const party = p_data.senderID;
        if (typeof party !== 'string' || party === '') return;
        const run = (typeof ms.run === 'string') ? ms.run : '';
        if (run === '') return;
        if (!Array.isArray(ms.pos) || ms.pos.length < 2) return;

        const m = this.fn_log(run);
        if (m === null) return;
        const now = Date.now();
        const last = m.pos_seen[party];
        if (last !== undefined && now - last < C_POS_GAP_MS) return;
        m.pos_seen[party] = now;
        const alt = (ms.pos.length >= 3) ? `,${ms.pos[2]}` : '';
        this.fn_push(run, 'POS', `${party} ${ms.pos[0]},${ms.pos[1]}${alt}`);
    }

    /**
     * An operator action worth the debrief: approval decisions, run
     * control (prepare/start/abort), target decisions, manual fact
     * fires. Called by the owning modules (js_approvalQueue,
     * js_opDeploy, js_worldModel, js_factLog).
     */
    fn_noteOperator(p_run, p_text) {
        if (typeof p_text !== 'string' || p_text === '') return;
        this.fn_push(p_run, 'OPERATOR', p_text);
        // P6-07: the run's event log shows the same operator actions
        js_runStore.fn_noteOp(p_run, p_text);
    }

    /* ---------------------------------------------------------- reads */

    /** the run's recorded lines (null when nothing was seen). */
    fn_lines(p_run) {
        const m = this.m_logs[p_run];
        return (m !== undefined && m.lines.length > 0) ? m.lines : null;
    }

    /** every run id the journal has lines for. */
    fn_runs() {
        return Object.keys(this.m_logs)
            .filter((r) => this.m_logs[r].lines.length > 0);
    }

    fn_dropped(p_run) {
        const m = this.m_logs[p_run];
        return (m !== undefined) ? m.dropped : 0;
    }

    fn_clear() {
        this.m_logs = {};
    }
}

export const js_gcsJournal = new CGcsJournal();
