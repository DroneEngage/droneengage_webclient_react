/*jshint esversion: 6 */
/**
 * WC-0053 / TASK-41 — gamepad input-layer fixes.
 *
 *  - the virtual axis defaults put -1 on the rudder, so a config with no
 *    RUD mapping commanded full yaw; rudder now starts neutral (0) and
 *    the RemoteControl2 rudder channel reads the center value 500.
 *  - button state arrays were capped at v_total_gampad_buttons (12), so
 *    D-pad buttons 12-15 were never read; arrays now follow the physical
 *    pad and a 17-button pad reports button events for 12-15.
 */

jest.useFakeTimers();

// js_andruav_ws.js spins up its singleton at module load - mock it.
jest.mock('../../protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

// jsdom has no requestAnimationFrame - fn_addGamePad schedules the pad
// scan loop through it.
if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
}

const { AndruavClientFacade } = require('../../protocol/server_comm/js_andruav_facade.js');
const { AndruavClientWS } = require('../../protocol/server_comm/js_andruav_ws.js');
const js_andruavMessages = require('../../protocol/messages/js_andruavMessages.js');
const js_session = require('../../state/session.js');
const { js_localStorage } = require('../../state/js_localStorage.js');
const { EVENTS: js_event } = require('../../events/js_eventList.js');
const { js_eventEmitter } = require('../../events/js_eventEmitter.js');
const { js_andruav_gamepad } = require('../js_andruav_gamepad.js');
const { v_gamepad_button_types } = require('../../config/gamepadMap.js');

const C_PARTY = 'party-gpad-fix';
const c_unit = { getPartyID: () => C_PARTY, m_Telemetry: { m_rxEngaged: true } };
const v_engagedList = {
    getEngagedUnitRX: () => (c_unit.m_Telemetry.m_rxEngaged ? c_unit : undefined),
    disengageUnitRX: jest.fn(() => { c_unit.m_Telemetry.m_rxEngaged = false; }),
    engageUnitRX: jest.fn(() => { c_unit.m_Telemetry.m_rxEngaged = true; }),
};
const v_facade = { API_do_ServoChannel: jest.fn() };

function fn_fakePad(index, buttonCount, pressedFrom = -1) {
    return {
        index: index,
        id: 'test-pad-' + index,
        mapping: '',
        timestamp: 0,
        axes: [],
        buttons: Array.from({ length: buttonCount }, (_, i) => ({
            pressed: i >= pressedFrom,
            value: i >= pressedFrom ? 1 : 0,
            touched: false,
        })),
        vibrationActuator: null,
    };
}

// config '2' without a RUD axis mapping - mode 2 maps THR/ALE/ELE only
const V_CONFIG_NO_RUD = JSON.stringify({
    functionMappings: {
        THR: { type: 'axis', index: 1 },
        ALE: { type: 'axis', index: 2 },
        ELE: { type: 'axis', index: 3 },
    },
    axisReversed: [1, 1, 1, 1, 1, 1],
    buttonsFunction: [],
    buttonTypes: [],
    mode: 2,
});

describe('gamepad input fixes (WC-0053)', () => {
    beforeEach(() => {
        js_andruav_gamepad.v_controllers = {};
        js_andruav_gamepad.v_animationFrameId = null;
        js_andruav_gamepad.m_gamepad_config_index = 2;
        js_session.fn_setAndruavUnitList(v_engagedList);
        js_session.fn_setAndruavFacade(v_facade);
        v_facade.API_do_ServoChannel.mockClear();
        v_engagedList.disengageUnitRX.mockClear();
        AndruavClientWS.API_sendCMD.mockClear();
        AndruavClientFacade.v_axes = null;
        AndruavClientFacade.v_sendAxes = false;
        AndruavClientFacade.lastSentAxes = null;
        AndruavClientFacade.lastSentTime = 0;
        c_unit.m_Telemetry.m_rxEngaged = true;
    });

    test('with no RUD mapping the rudder channel sent is the center value 500', () => {
        js_localStorage.fn_setGamePadConfig(2, V_CONFIG_NO_RUD);
        js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, fn_fakePad(0, 12));

        const padStatus = js_andruav_gamepad.fn_getGamePad(0);
        expect(padStatus).toBeDefined();
        expect(padStatus.p_unified_virtual_axis[0]).toBe(0);

        js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Axes_Updated);

        const rc2 = AndruavClientWS.API_sendCMD.mock.calls.filter(
            (call) => call[1] === js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteControl2
        );
        expect(rc2.length).toBeGreaterThan(0);
        expect(rc2[rc2.length - 1][2].R).toBe(500);
    });

    test('a 17-button pad reports button events for indexes 12-15', () => {
        const buttonsFunction = new Array(17).fill('undefined');
        buttonsFunction[12] = 'SRV9';
        buttonsFunction[13] = 'SRV10';
        buttonsFunction[14] = 'SRV11';
        buttonsFunction[15] = 'SRV12';
        js_localStorage.fn_setGamePadConfig(2, JSON.stringify({
            functionMappings: {
                THR: { type: 'axis', index: 1 },
                ALE: { type: 'axis', index: 2 },
                ELE: { type: 'axis', index: 3 },
            },
            axisReversed: [1, 1, 1, 1, 1, 1],
            buttonsFunction: buttonsFunction,
            buttonTypes: new Array(17).fill(v_gamepad_button_types[1]),
            mode: 2,
        }));

        const pad = fn_fakePad(0, 17, 12); // buttons 12-16 pressed
        js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, pad);

        const padStatus = js_andruav_gamepad.fn_getGamePad(0);
        expect(padStatus.p_buttons.length).toBe(17);
        expect(padStatus.p_button_type.length).toBe(17);

        let captured = null;
        const listener = {};
        js_eventEmitter.fn_subscribe(js_event.EE_GamePad_Button_Updated, listener,
            (l, data) => { captured = data; });
        try {
            js_andruav_gamepad.fn_universalPad(pad);
        } finally {
            js_eventEmitter.fn_unsubscribe(js_event.EE_GamePad_Button_Updated, listener);
        }

        expect(captured).not.toBeNull();
        expect(captured.p_buttonIndex).toEqual(expect.arrayContaining([12, 13, 14, 15]));
        // Home/Guide (16) stays unbound even when physically pressed
        expect(captured.p_buttonIndex).not.toContain(16);
        // and the mapped SRV actions actually fired for channels 9-12
        const servoChannels = v_facade.API_do_ServoChannel.mock.calls.map((call) => call[1]);
        expect(servoChannels).toEqual(expect.arrayContaining(['9', '10', '11', '12']));
    });
});
