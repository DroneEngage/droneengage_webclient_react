/*jshint esversion: 6 */
/**
 * WC-0052 / TASK-40 — stop old stick values after a gamepad disconnect
 * or a hidden tab.
 *
 * The facade caches the last pad axes in v_axes and repeats them from a
 * 250 ms interval. Without a release, a disconnected pad or a hidden
 * tab (requestAnimationFrame stops) keeps streaming stale values and
 * the vehicle RC watchdog never fires. The fix sends
 * CONST_RC_SUB_ACTION_RELEASED to the engaged unit and clears v_axes.
 *
 * Fake timers are installed before the facade module is required so the
 * sendRXChannels interval is created under the fake clock.
 */

jest.useFakeTimers();

// js_andruav_ws.js spins up its singleton (and calls back into the
// facade) at module load - mock it so API_sendCMD calls can be counted.
jest.mock('../../protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

const { AndruavClientFacade } = require('../../protocol/server_comm/js_andruav_facade.js');
const { AndruavClientWS } = require('../../protocol/server_comm/js_andruav_ws.js');
const js_andruavMessages = require('../../protocol/messages/js_andruavMessages.js');
const js_session = require('../../state/session.js');
const { EVENTS: js_event } = require('../../events/js_eventList.js');
const { js_eventEmitter } = require('../../events/js_eventEmitter.js');
const { GP_HEARTBEAT_MS } = require('../../config/gamepadMap.js');

const C_PARTY = 'party-gpad-1';
const c_unit = {
    getPartyID: () => C_PARTY,
    m_Telemetry: { m_rxEngaged: true },
};
const v_engagedList = {
    getEngagedUnitRX: () => (c_unit.m_Telemetry.m_rxEngaged ? c_unit : undefined),
    disengageUnitRX: jest.fn(() => { c_unit.m_Telemetry.m_rxEngaged = false; }),
    engageUnitRX: jest.fn(() => { c_unit.m_Telemetry.m_rxEngaged = true; }),
};

const v_axes = [0.1, -0.2, 0.3, -0.4];

function fn_sendRemoteControl2Count() {
    return AndruavClientWS.API_sendCMD.mock.calls.filter(
        (call) => call[1] === js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteControl2
    ).length;
}

function fn_releasedCalls() {
    return AndruavClientWS.API_sendCMD.mock.calls.filter(
        (call) => call[1] === js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteControlSettings
        && call[2] && call[2].b === js_andruavMessages.CONST_RC_SUB_ACTION_RELEASED
    );
}

function fn_setDocumentHidden(v_hidden) {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => v_hidden });
}

describe('gamepad RX release (WC-0052)', () => {
    beforeEach(() => {
        js_session.fn_setAndruavUnitList(v_engagedList);
        v_engagedList.disengageUnitRX.mockClear();
        AndruavClientWS.API_sendCMD.mockClear();
        AndruavClientFacade.v_axes = v_axes.slice();
        AndruavClientFacade.v_sendAxes = false;
        AndruavClientFacade.lastSentAxes = null;
        AndruavClientFacade.lastSentTime = 0;
        c_unit.m_Telemetry.m_rxEngaged = true;
        fn_setDocumentHidden(false);
    });

    test('heartbeat stays below the 3 s vehicle RC override timeout', () => {
        expect(GP_HEARTBEAT_MS).toBeLessThanOrEqual(1000);
        expect(GP_HEARTBEAT_MS).toBeLessThan(3000);
    });

    test('disconnect of the active pad sends RELEASED once and stops RemoteControl2', () => {
        // axes flow first so the release has something to stop
        jest.advanceTimersByTime(250);
        expect(fn_sendRemoteControl2Count()).toBe(1);
        AndruavClientWS.API_sendCMD.mockClear();

        js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Disconnected, { index: 0 });

        expect(fn_releasedCalls()).toHaveLength(1);
        expect(fn_releasedCalls()[0][0]).toBe(C_PARTY);
        expect(v_engagedList.disengageUnitRX).toHaveBeenCalledWith(c_unit);
        expect(AndruavClientFacade.v_axes).toBeNull();
        AndruavClientWS.API_sendCMD.mockClear();

        // the 250 ms sender keeps ticking but must not emit RemoteControl2
        jest.advanceTimersByTime(5000);
        expect(fn_sendRemoteControl2Count()).toBe(0);
        expect(fn_releasedCalls()).toHaveLength(0);
    });

    test('disconnect of a non-active pad does not release the engaged unit', () => {
        jest.advanceTimersByTime(250);
        expect(fn_sendRemoteControl2Count()).toBe(1);
        AndruavClientWS.API_sendCMD.mockClear();

        js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Disconnected, { index: 1 });

        expect(fn_releasedCalls()).toHaveLength(0);
        expect(v_engagedList.disengageUnitRX).not.toHaveBeenCalled();
        expect(AndruavClientFacade.v_axes).not.toBeNull();

        // heartbeat still streams the active pad axes
        jest.advanceTimersByTime(1100);
        expect(fn_sendRemoteControl2Count()).toBeGreaterThan(0);
    });

    test('visibilitychange to hidden sends RELEASED once and stops RemoteControl2', () => {
        jest.advanceTimersByTime(250);
        expect(fn_sendRemoteControl2Count()).toBe(1);
        AndruavClientWS.API_sendCMD.mockClear();

        fn_setDocumentHidden(true);
        document.dispatchEvent(new Event('visibilitychange'));

        expect(fn_releasedCalls()).toHaveLength(1);
        expect(fn_releasedCalls()[0][0]).toBe(C_PARTY);
        expect(AndruavClientFacade.v_axes).toBeNull();
        AndruavClientWS.API_sendCMD.mockClear();

        jest.advanceTimersByTime(5000);
        expect(fn_sendRemoteControl2Count()).toBe(0);
        expect(fn_releasedCalls()).toHaveLength(0);
    });

    test('visibilitychange back to visible does not send RELEASED again', () => {
        fn_setDocumentHidden(true);
        document.dispatchEvent(new Event('visibilitychange'));
        expect(fn_releasedCalls()).toHaveLength(1);
        AndruavClientWS.API_sendCMD.mockClear();

        fn_setDocumentHidden(false);
        document.dispatchEvent(new Event('visibilitychange'));

        expect(fn_releasedCalls()).toHaveLength(0);
        expect(fn_sendRemoteControl2Count()).toBe(0);
    });
});
