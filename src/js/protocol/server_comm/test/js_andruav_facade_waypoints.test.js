/**
 * MV-0004 / TASK-03 — API_requestWayPoints shared read-state contract.
 *
 * fn_begin runs only for an FC read (p_enableFCB === true); a second
 * request while a read is in flight sends nothing and leaves the chunk
 * cache alone.
 */
import { js_waypointCache } from '../../../services/waypoint/waypointCache.js';
import { js_wpReadStatus } from '../../../services/waypoint/waypointReadStatus.js';
import * as js_andruavMessages from '../../messages/js_andruavMessages.js';
import { AndruavClientFacade } from '../js_andruav_facade.js';
import { AndruavClientWS } from '../js_andruav_ws.js';

// js_andruav_ws.js spins up its singleton (and calls back into the facade)
// at module load - mock it so the real facade is what runs under test.
// jest.mock is hoisted above the imports by babel.
jest.mock('../js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

const C_PARTY = 'party-uav-1';
const c_unit = { getPartyID: () => C_PARTY };

describe('API_requestWayPoints (MV-0004)', () => {
    let v_send;
    let v_clear;
    beforeEach(() => {
        jest.useFakeTimers();
        js_wpReadStatus.fn_clearAll();
        js_waypointCache.fn_clear(C_PARTY);
        AndruavClientWS.API_sendCMD.mockClear();
        v_send = AndruavClientWS.API_sendCMD;
        v_clear = jest.spyOn(js_waypointCache, 'fn_clear');
    });
    afterEach(() => {
        v_clear.mockRestore();
        js_wpReadStatus.fn_clearAll();
        jest.useRealTimers();
    });

    test('non-FCB request sends GET_WAY_POINTS and does NOT begin a read state', () => {
        AndruavClientFacade.API_requestWayPoints(c_unit);
        expect(v_send).toHaveBeenCalledWith(
            C_PARTY,
            js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute,
            { C: js_andruavMessages.CONST_RemoteCommand_GET_WAY_POINTS });
        expect(js_wpReadStatus.fn_get(C_PARTY)).toBeUndefined();

        AndruavClientFacade.API_requestWayPoints(c_unit, false);
        expect(js_wpReadStatus.fn_get(C_PARTY)).toBeUndefined();
    });

    test('FCB request begins the shared read state and sends RELOAD', () => {
        AndruavClientFacade.API_requestWayPoints(c_unit, true);
        expect(v_send).toHaveBeenCalledWith(
            C_PARTY,
            js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteExecute,
            { C: js_andruavMessages.CONST_RemoteCommand_RELOAD_WAY_POINTS_FROM_FCB });
        const v_s = js_wpReadStatus.fn_get(C_PARTY);
        expect(v_s).toBeDefined();
        expect(v_s.phase).toBe('requested');
    });

    test('a second request while busy sends nothing and keeps the chunk cache', () => {
        AndruavClientFacade.API_requestWayPoints(c_unit, true);
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(true);
        v_send.mockClear();
        v_clear.mockClear();

        AndruavClientFacade.API_requestWayPoints(c_unit, true);
        AndruavClientFacade.API_requestWayPoints(c_unit);       // non-FCB also suppressed
        expect(v_send).not.toHaveBeenCalled();
        expect(v_clear).not.toHaveBeenCalled();
    });

    test("a 'busy' refusal releases the gate - next request is sent", () => {
        AndruavClientFacade.API_requestWayPoints(c_unit, true);
        js_wpReadStatus.fn_onProgress(C_PARTY, 'busy', 0, 0);
        expect(js_wpReadStatus.fn_isBusy(C_PARTY)).toBe(false);

        AndruavClientFacade.API_requestWayPoints(c_unit, true);
        expect(v_send).toHaveBeenCalledTimes(2);
    });

    test('after the status times out a new request is sent again', () => {
        AndruavClientFacade.API_requestWayPoints(c_unit, true);
        jest.advanceTimersByTime(10000);   // service inactivity watchdog
        expect(js_wpReadStatus.fn_get(C_PARTY).phase).toBe('timeout');

        AndruavClientFacade.API_requestWayPoints(c_unit, true);
        expect(v_send).toHaveBeenCalledTimes(2);
    });
});
