/**
 * MV-0004 / TASK-03 — Per-unit FC mission-read status.
 *
 * R-WP from an FC mission (RemoteCommand_RELOAD_WAY_POINTS_FROM_FCB) is a
 * long transfer: de_mavlink streams TYPE 1027 progress frames
 * ({n:0, i:2, ph:'read'|'abort'|'busy', c, t}) while it walks the items, then
 * sends the mission itself as the usual 1027 chunk burst. This service keeps
 * a shared per-partyID read state so every Read button (unit card, planning
 * bar, operation panel) shows one consistent "reading N/total" view.
 *
 * Phases: requested -> reading -> receiving -> (cleared on the last chunk).
 * 'timeout' is a neutral state for a de_mavlink without progress support
 * (or a stalled transfer): late 1027 data still completes the read.
 * 'abort' frames are not terminal — the vehicle watchdog may retry — so the
 * state drops back to 'requested' until progress resumes or the inactivity
 * watchdog expires. 'busy' means the FC refused our request because another
 * transfer is active: the local busy state is released at once.
 *
 * Every state change re-arms an inactivity timer and dispatches
 * EE_wpReadStatus so React components rerender.
 */
import { js_eventEmitter } from '../../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../events/js_eventList.js';

const C_INACTIVITY_TIMEOUT_MS = 10000;

class CWaypointReadStatus {
    constructor() {
        this.m_status = {};
    }

    /** R-WP from FC was requested locally. */
    fn_begin(p_partyID) {
        if (p_partyID === null || p_partyID === undefined) return;
        this._fn_disarm(this.m_status[p_partyID]);
        this.m_status[p_partyID] = this._fn_newState('requested');
        this._fn_arm(p_partyID);
        this._fn_emit(p_partyID);
    }

    /** 1027 progress frame: p_phase is 'read'|'abort'|'busy'. */
    fn_onProgress(p_partyID, p_phase, p_itemsRead, p_itemsTotal) {
        if (p_partyID === null || p_partyID === undefined) return;
        if (p_phase === 'busy') {
            // request refused - FC busy with another transfer
            this._fn_disarm(this.m_status[p_partyID]);
            delete this.m_status[p_partyID];
            this._fn_emit(p_partyID);
            return;
        }
        const v_state = this._fn_getOrCreate(p_partyID);
        if (p_phase === 'abort') {
            // not terminal: the watchdog may retry; await progress again
            v_state.phase = 'requested';
        } else {
            v_state.phase = 'reading';
            v_state.items_read = p_itemsRead;
            v_state.items_total = p_itemsTotal;
        }
        v_state.updated_ms = Date.now();
        this._fn_arm(p_partyID);
        this._fn_emit(p_partyID);
    }

    /** A mission chunk was appended to the waypoint cache. */
    fn_onChunk(p_partyID, p_itemsReceived) {
        if (p_partyID === null || p_partyID === undefined) return;
        const v_state = this._fn_getOrCreate(p_partyID);
        v_state.phase = 'receiving';
        v_state.items_read = p_itemsReceived;
        v_state.updated_ms = Date.now();
        this._fn_arm(p_partyID);
        this._fn_emit(p_partyID);
    }

    /** Mission fully arrived (NO_CHUNK or LAST_CHUNK): drop the state. */
    fn_complete(p_partyID) {
        if (this.m_status[p_partyID] === undefined) return;
        this._fn_disarm(this.m_status[p_partyID]);
        delete this.m_status[p_partyID];
        this._fn_emit(p_partyID);
    }

    fn_fail(p_partyID) {
        if (p_partyID === null || p_partyID === undefined) return;
        const v_state = this._fn_getOrCreate(p_partyID);
        v_state.phase = 'failed';
        v_state.updated_ms = Date.now();
        this._fn_disarm(v_state);
        this._fn_emit(p_partyID);
    }

    /** @returns the state object, or undefined when no read is tracked */
    fn_get(p_partyID) {
        return this.m_status[p_partyID];
    }

    /** @returns {boolean} an FC read is in flight (blocks duplicate requests) */
    fn_isBusy(p_partyID) {
        const v_state = this.m_status[p_partyID];
        return v_state !== undefined
            && (v_state.phase === 'requested' || v_state.phase === 'reading' || v_state.phase === 'receiving');
    }

    fn_clear(p_partyID) {
        this._fn_disarm(this.m_status[p_partyID]);
        delete this.m_status[p_partyID];
    }

    fn_clearAll() {
        for (const v_partyID of Object.keys(this.m_status)) {
            this._fn_disarm(this.m_status[v_partyID]);
        }
        this.m_status = {};
    }

    _fn_newState(p_phase) {
        const v_now = Date.now();
        return {
            phase: p_phase,
            items_read: 0,
            items_total: 0,
            started_ms: v_now,
            updated_ms: v_now,
            m_timer: null,
        };
    }

    _fn_getOrCreate(p_partyID) {
        if (this.m_status[p_partyID] === undefined) {
            // a read started elsewhere (another GCS / the nav adapter)
            this.m_status[p_partyID] = this._fn_newState('requested');
        }
        return this.m_status[p_partyID];
    }

    _fn_arm(p_partyID) {
        const v_state = this.m_status[p_partyID];
        this._fn_disarm(v_state);
        v_state.m_timer = setTimeout(() => this._fn_onTimeout(p_partyID), C_INACTIVITY_TIMEOUT_MS);
    }

    _fn_disarm(p_state) {
        if (p_state !== undefined && p_state.m_timer !== null) {
            clearTimeout(p_state.m_timer);
            p_state.m_timer = null;
        }
    }

    _fn_onTimeout(p_partyID) {
        const v_state = this.m_status[p_partyID];
        if (v_state === undefined) return;
        v_state.m_timer = null;
        // late data is still welcome - only the busy view is released
        v_state.phase = 'timeout';
        v_state.updated_ms = Date.now();
        this._fn_emit(p_partyID);
    }

    _fn_emit(p_partyID) {
        const v_state = this.m_status[p_partyID];
        js_eventEmitter.fn_dispatch(js_event.EE_wpReadStatus, {
            partyID: p_partyID,
            state: v_state !== undefined ? {
                phase: v_state.phase,
                items_read: v_state.items_read,
                items_total: v_state.items_total,
                started_ms: v_state.started_ms,
                updated_ms: v_state.updated_ms,
            } : null,
        });
    }
}

export const js_wpReadStatus = new CWaypointReadStatus();

/**
 * Shared busy/progress view for every mission Read button (R-WP, geo Read,
 * Read FC). Callers add `cls` to the button, render a spinner when `busy`,
 * and show `line` as the status text.
 * @returns {{busy:boolean, cls:string, label:string, title:string, line:string}}
 */
export function fn_wpReadButtonView(p_unit) {
    const v_view = { busy: false, cls: '', label: '', title: '', line: '' };
    if (p_unit === null || p_unit === undefined || typeof p_unit.getPartyID !== 'function') return v_view;
    const v_state = js_wpReadStatus.fn_get(p_unit.getPartyID());
    if (v_state === undefined) return v_view;
    const v_elapsed_sec = Math.max(0, Math.round((Date.now() - v_state.started_ms) / 1000));
    const v_count = v_state.items_total > 0
        ? `${v_state.items_read}/${v_state.items_total}`
        : `${v_state.items_read}`;
    switch (v_state.phase) {
        case 'requested':
            v_view.busy = true;
            v_view.cls = ' btn-warning ';
            v_view.title = `Reading FC mission - ${v_elapsed_sec} s`;
            v_view.line = `Requesting FC mission - ${v_elapsed_sec} s`;
            break;
        case 'reading':
            v_view.busy = true;
            v_view.cls = ' btn-warning ';
            v_view.label = ` ${v_count}`;
            v_view.title = `Reading FC mission: ${v_count} - ${v_elapsed_sec} s`;
            v_view.line = v_view.title;
            break;
        case 'receiving':
            v_view.busy = true;
            v_view.cls = ' btn-warning ';
            v_view.label = ` ${v_count}`;
            v_view.title = `Receiving mission from vehicle: ${v_count}`;
            v_view.line = v_view.title;
            break;
        case 'timeout':
            v_view.title = 'No progress received - unit may run an older de_mavlink';
            v_view.line = 'Mission read timed out - the unit may run an older de_mavlink';
            break;
        case 'failed':
            v_view.title = 'Mission read failed';
            v_view.line = 'Mission read failed';
            break;
        default:
            break;
    }
    return v_view;
}
