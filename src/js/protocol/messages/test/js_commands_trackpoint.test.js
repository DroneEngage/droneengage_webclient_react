/*jshint esversion: 6 */
/**
 * WC-0054 / TASK-42 — track point command.
 *
 * Regression from 7e700e8d: the facade called
 * CCommandAPI.API_SendTrackPoint() with no arguments, so the message
 * had no b/c/r fields and de_tracker rejected it. The TGT gamepad
 * action also used radius 30 and sent a duplicate on release.
 *
 *  - API_SendTrackPoint(x, y, r) must build ms with a, b, c, r.
 *  - the facade must pass x, y, r through to the command.
 *  - the TGT action sends one center point (0.5, 0.5) radius 0.05 on
 *    press and nothing on release.
 */

jest.useFakeTimers();

// js_andruav_ws.js spins up its singleton at module load - mock it.
jest.mock('../../server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

// jsdom has no requestAnimationFrame - js_andruav_gamepad schedules
// the pad scan loop through it.
if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
}

const { CCommandAPI } = require('../js_commands_api.js');
const { AndruavClientFacade } = require('../../server_comm/js_andruav_facade.js');
const { AndruavClientWS } = require('../../server_comm/js_andruav_ws.js');
const js_andruavMessages = require('../js_andruavMessages.js');
const js_session = require('../../../state/session.js');
const { EVENTS: js_event } = require('../../../events/js_eventList.js');
const { js_eventEmitter } = require('../../../events/js_eventEmitter.js');
require('../../../gamepad/js_gamepad_button_functions.js');

const C_PARTY = 'party-track-point';
const c_unit = { getPartyID: () => C_PARTY, m_Telemetry: { m_rxEngaged: true } };
const v_trackPointStub = { API_SendTrackPoint: jest.fn() };

describe('API_SendTrackPoint (WC-0054)', () => {
    beforeEach(() => {
        AndruavClientWS.API_sendCMD.mockClear();
        v_trackPointStub.API_SendTrackPoint.mockClear();
        js_session.fn_setAndruavUnitList({
            getEngagedUnitRX: () => c_unit,
        });
        js_session.fn_setAndruavFacade(v_trackPointStub);
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.useFakeTimers();
    });

    test('command message carries a, b, c and r with the given values', () => {
        const cmd = CCommandAPI.API_SendTrackPoint(0.25, 0.75, 0.05);

        expect(cmd.mt).toBe(js_andruavMessages.CONST_TYPE_AndruavMessage_TargetTracking_ACTION);
        expect(cmd.ms.a).toBe(js_andruavMessages.CONST_TargetTracking_ACTION_TRACKING_POINT);
        expect(cmd.ms.b).toBe(0.25);
        expect(cmd.ms.c).toBe(0.75);
        expect(cmd.ms.r).toBe(0.05);
    });

    test('the facade passes x, y and r through to the sent message', () => {
        AndruavClientFacade.API_SendTrackPoint(c_unit, 0.1, 0.2, 0.05);

        expect(AndruavClientWS.API_sendCMD).toHaveBeenCalledTimes(1);
        const call = AndruavClientWS.API_sendCMD.mock.calls[0];
        expect(call[0]).toBe(C_PARTY);
        expect(call[1]).toBe(js_andruavMessages.CONST_TYPE_AndruavMessage_TargetTracking_ACTION);
        expect(call[2].b).toBe(0.1);
        expect(call[2].c).toBe(0.2);
        expect(call[2].r).toBe(0.05);
    });

    test('TGT sends one center track point on press and nothing on release', () => {
        const v_buttons = [
            { m_pressed: true, m_assigned_function: 'TGT' },
        ];
        js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Button_Updated, {
            p_buttonIndex: [0],
            p_buttons: v_buttons,
        });

        expect(v_trackPointStub.API_SendTrackPoint).toHaveBeenCalledTimes(1);
        expect(v_trackPointStub.API_SendTrackPoint).toHaveBeenCalledWith(c_unit, 0.5, 0.5, 0.05);

        v_buttons[0].m_pressed = false;
        js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Button_Updated, {
            p_buttonIndex: [0],
            p_buttons: v_buttons,
        });

        expect(v_trackPointStub.API_SendTrackPoint).toHaveBeenCalledTimes(1);
    });
});
