/**
 * MV-0004 / TASK-03 — waypointReadStatus service.
 *
 * Per-unit FC mission-read state driven by 1027 progress frames
 * ({n:0, i:2, ph:'read'|'abort'|'busy', c, t}) and the chunk burst that
 * follows the read. A 10 s inactivity watchdog marks 'timeout' — a neutral
 * state for a de_mavlink without progress support; late data still
 * completes the read.
 */
import { js_wpReadStatus } from '../waypointReadStatus.js';
import { js_eventEmitter } from '../../../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../events/js_eventList.js';

const C_PARTY = 'party-uav-1';

describe('waypointReadStatus (MV-0004)', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        js_wpReadStatus.fn_clearAll();
    });
    afterEach(() => {
        js_wpReadStatus.fn_clearAll();
        jest.useRealTimers();
    });

    test('begin -> progress -> chunk -> complete', () => {
        const c_events = [];
        const c_listener = {};
        js_eventEmitter.fn_subscribe(js_event.EE_wpReadStatus, c_listener, (p_l, p_data) => c_events.push(p_data));

        js_wpReadStatus.fn_begin(C_PARTY);
        let v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s.phase).toBe('requested');
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(true);

        js_wpReadStatus.fn_onProgress(C_PARTY, 'read', 340, 1000);
        v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s.phase).toBe('reading');
        expect(v_s.items_read).toBe(340);
        expect(v_s.items_total).toBe(1000);

        js_wpReadStatus.fn_onChunk(C_PARTY, 60);
        v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s.phase).toBe('receiving');
        expect(v_s.items_read).toBe(60);

        js_wpReadStatus.fn_complete(C_PARTY);
        expect(js_wpReadStatus.fn_get(C_PARTY)).toBeUndefined();
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(false);
        // every transition dispatched an event
        expect(c_events.length).toBe(4);
        expect(c_events[3].state).toBeNull();

        // nothing left to time out
        jest.advanceTimersByTime(30000);
        expect(js_wpReadStatus.fn_get(C_PARTY)).toBeUndefined();
        js_eventEmitter.fn_unsubscribe(js_event.EE_wpReadStatus, c_listener);
    });

    test('no frame within 10 s of the request -> timeout', () => {
        js_wpReadStatus.fn_begin(C_PARTY);
        jest.advanceTimersByTime(10000);
        const v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s.phase).toBe('timeout');
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(false);
    });

    test('10 s of inactivity after progress -> timeout', () => {
        js_wpReadStatus.fn_begin(C_PARTY);
        jest.advanceTimersByTime(9000);
        js_wpReadStatus.fn_onProgress(C_PARTY, 'read', 5, 10);   // resets the watchdog
        jest.advanceTimersByTime(9000);
        expect(js_wpReadStatus.fn_get(C_PARTY).phase).toBe('reading'); // still alive at 18 s
        jest.advanceTimersByTime(1000);
        expect(js_wpReadStatus.fn_get(C_PARTY).phase).toBe('timeout');
    });

    test('late 1027 data after timeout still completes', () => {
        js_wpReadStatus.fn_begin(C_PARTY);
        jest.advanceTimersByTime(10000);
        expect(js_wpReadStatus.fn_get(C_PARTY).phase).toBe('timeout');

        // a very slow legacy unit finally sends its mission
        js_wpReadStatus.fn_onChunk(C_PARTY, 20);
        expect(js_wpReadStatus.fn_get(C_PARTY).phase).toBe('receiving');
        js_wpReadStatus.fn_complete(C_PARTY);
        expect(js_wpReadStatus.fn_get(C_PARTY)).toBeUndefined();
    });

    test('progress without begin creates state (foreign read)', () => {
        js_wpReadStatus.fn_onProgress(C_PARTY, 'read', 12, 500);
        const v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s).toBeDefined();
        expect(v_s.phase).toBe('reading');
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(true);
    });

    test("progress after 'abort' returns to reading", () => {
        js_wpReadStatus.fn_onProgress(C_PARTY, 'read', 120, 500);
        js_wpReadStatus.fn_onProgress(C_PARTY, 'abort', 0, 0);
        let v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s.phase).toBe('requested');   // abort is not terminal
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(true);

        // the vehicle watchdog retried: progress restarts at c:0
        js_wpReadStatus.fn_onProgress(C_PARTY, 'read', 0, 500);
        v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s.phase).toBe('reading');
        expect(v_s.items_read).toBe(0);
    });

    test('abort with no retry -> timeout', () => {
        js_wpReadStatus.fn_onProgress(C_PARTY, 'read', 120, 500);
        js_wpReadStatus.fn_onProgress(C_PARTY, 'abort', 0, 0);
        jest.advanceTimersByTime(10000);
        expect(js_wpReadStatus.fn_get(C_PARTY).phase).toBe('timeout');
    });

    test("'busy' clears the local busy state at once", () => {
        js_wpReadStatus.fn_begin(C_PARTY);
        js_wpReadStatus.fn_onProgress(C_PARTY, 'busy', 0, 0);
        expect(js_wpReadStatus.fn_get(C_PARTY)).toBeUndefined();
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(false);
        // no lingering timer
        jest.advanceTimersByTime(30000);
        expect(js_wpReadStatus.fn_get(C_PARTY)).toBeUndefined();
    });

    test('fn_fail exposes a failed, non-busy state', () => {
        js_wpReadStatus.fn_begin(C_PARTY);
        js_wpReadStatus.fn_fail(C_PARTY);
        const v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s.phase).toBe('failed');
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(false);
    });

    test('fn_clear / fn_clearAll drop states and timers', () => {
        js_wpReadStatus.fn_begin(C_PARTY);
        js_wpReadStatus.fn_begin('party-uav-2');
        js_wpReadStatus.fn_clear(C_PARTY);
        expect(js_wpReadStatus.fn_get(C_PARTY)).toBeUndefined();
        expect(js_wpReadStatus.fn_get('party-uav-2')).toBeDefined();
        js_wpReadStatus.fn_clearAll();
        expect(js_wpReadStatus.fn_get('party-uav-2')).toBeUndefined();
    });

    test('states are isolated per unit', () => {
        js_wpReadStatus.fn_onProgress(C_PARTY, 'read', 5, 10);
        expect(js_wpReadStatus.fn_get('party-uav-2')).toBeUndefined();
        expect(js_wpReadStatus.fn_isBusy('party-uav-2')).toBe(false);
    });
});
