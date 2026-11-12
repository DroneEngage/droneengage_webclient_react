/*jshint esversion: 6 */
/**
 * WC-0057 / TASK-45 - gamepad action feedback.
 *
 *  - fn_makeVibration vibrates the ACTIVE pad, not always pad 0.
 *  - a run action gives one toast with its label and the target unit
 *    name, plus a vibration.
 *  - a second press of an ARM on/off button toasts that it does not
 *    disarm.
 *  - an ack watcher confirms on the telemetry field or fails after 2 s.
 */

jest.useFakeTimers();

jest.mock('../../protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
}

const { AndruavClientWS } = require('../../protocol/server_comm/js_andruav_ws.js');
const js_session = require('../../state/session.js');
const js_preferences = require('../../state/preferences.js');
const { js_localStorage } = require('../../state/js_localStorage.js');
const { js_andruav_gamepad } = require('../js_andruav_gamepad.js');
const { js_gamepadButtonFunctions } = require('../js_gamepad_button_functions.js');
const { js_gamepadFeedback } = require('../js_gamepad_feedback.js');
const { js_eventEmitter } = require('../../events/js_eventEmitter.js');
const { EVENTS: js_event } = require('../../events/js_eventList.js');
const { subscribeUnitField, notifyUnitFieldChanged } = require('../../store/unitStore.js');

const C_PARTY = 'party-gpad-feedback';
const C_UNIT_NAME = 'Feedback Unit';
const c_unit = {
    getPartyID: () => C_PARTY,
    m_unitName: C_UNIT_NAME,
    m_isArmed: false,
    m_flightMode: 0,
    m_Telemetry: { m_rxEngaged: true },
};
const v_engagedList = {
    getEngagedUnitRX: () => c_unit,
    fn_getUnit: (party) => (party === C_PARTY ? c_unit : undefined),
};
const v_facade = {
    API_do_Arm: jest.fn(),
    API_do_FlightMode: jest.fn(),
    API_do_Land: jest.fn(),
    API_SendTrackPoint: jest.fn(),
    API_do_ServoChannel: jest.fn(),
};

function fn_dispatchButton(binding, pressed, longPress, index) {
    js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Button_Updated, {
        p_buttonIndex: [index || 0],
        p_buttons: [{
            m_pressed: pressed,
            m_longPress: longPress === true,
            m_assigned_function: binding,
        }],
    });
}

describe('gamepad feedback (WC-0057)', () => {
    beforeEach(() => {
        js_andruav_gamepad.v_controllers = {};
        js_andruav_gamepad.v_animationFrameId = null;
        js_andruav_gamepad.m_gamepad_config_index = 2;
        js_session.fn_setAndruavUnitList(v_engagedList);
        js_session.fn_setAndruavFacade(v_facade);
        js_gamepadButtonFunctions.fn_setButtonsTargetParty(null);
        Object.values(v_facade).forEach((fn) => fn.mockClear && fn.mockClear());
        AndruavClientWS.API_sendCMD.mockClear();
        c_unit.m_isArmed = false;
        c_unit.m_flightMode = 0;
        // clear toasts between tests
        js_gamepadFeedback.fn_getToasts().forEach((t) => js_gamepadFeedback.fn_dismissToast(t.id));
        js_preferences.fn_setActiveGamepadIndex(0);
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.clearAllTimers();
    });

    test('fn_makeVibration uses the active pad index, not 0', () => {
        const v_playPad0 = jest.fn().mockResolvedValue(undefined);
        const v_playPad1 = jest.fn().mockResolvedValue(undefined);
        const v_pad0 = { vibrationActuator: { playEffect: v_playPad0 } };
        const v_pad1 = { vibrationActuator: { playEffect: v_playPad1 } };
        navigator.getGamepads = jest.fn(() => [v_pad0, v_pad1]);

        js_preferences.fn_setActiveGamepadIndex(1);
        js_andruav_gamepad.fn_makeVibration(100);
        expect(v_playPad1).toHaveBeenCalledTimes(1);
        expect(v_playPad0).not.toHaveBeenCalled();

        // an explicit index wins over the active pad
        js_andruav_gamepad.fn_makeVibration(100, 0);
        expect(v_playPad0).toHaveBeenCalledTimes(1);
    });

    test('a run action gives one toast with its label and the target unit name', () => {
        fn_dispatchButton({ actionId: 'arm', params: {} }, true, false);
        expect(v_facade.API_do_Arm).toHaveBeenCalledWith(c_unit, true, false);

        const v_texts = js_gamepadFeedback.fn_getToasts().map((t) => t.text);
        expect(v_texts).toContain('ARM → ' + C_UNIT_NAME);
    });

    test('a second press of an ARM on/off button toasts that it does not disarm', () => {
        // on/off toggle: first press -> press edge (arm), second -> release edge
        fn_dispatchButton({ actionId: 'arm', params: {} }, true, false);
        fn_dispatchButton({ actionId: 'arm', params: {} }, false, false);

        const v_texts = js_gamepadFeedback.fn_getToasts().map((t) => t.text);
        expect(v_texts).toContain('ARM does not disarm');
        // the release edge still calls execute - which ignores it
        expect(v_facade.API_do_Arm).toHaveBeenCalledTimes(1);
    });

    test('an ack watcher confirms when the telemetry field reaches the value', () => {
        fn_dispatchButton({ actionId: 'rtl', params: {} }, true, false);
        expect(v_facade.API_do_FlightMode).toHaveBeenCalled();

        // vehicle answers: FM becomes RTL (2)
        c_unit.m_flightMode = 2;
        notifyUnitFieldChanged(C_PARTY, 'm_flightMode');

        const v_texts = js_gamepadFeedback.fn_getToasts().map((t) => t.text);
        expect(v_texts).toContain('RTL confirmed on ' + C_UNIT_NAME);
    });

    test('an ack watcher reports a failure after 2 s without the field change', () => {
        fn_dispatchButton({ actionId: 'auto', params: {} }, true, false);

        jest.advanceTimersByTime(2100);

        const v_texts = js_gamepadFeedback.fn_getToasts().map((t) => t.text);
        expect(v_texts).toContain('Auto failed on ' + C_UNIT_NAME);
        const v_error = js_gamepadFeedback.fn_getToasts().find((t) => t.kind === 'error');
        expect(v_error).toBeDefined();
    });

    test('fn_buttonDisplayState shows vehicle state, not the local toggle', () => {
        const v_binding = { actionId: 'arm', params: {} };
        const v_btn = { m_pressed: false };

        // armed unit -> lit even though the button is not pressed
        c_unit.m_isArmed = true;
        expect(js_gamepadButtonFunctions.fn_buttonDisplayState(v_binding, v_btn, c_unit)).toBe(true);

        // disarmed -> dark
        c_unit.m_isArmed = false;
        expect(js_gamepadButtonFunctions.fn_buttonDisplayState(v_binding, v_btn, c_unit)).toBe(false);

        // flight-mode binding follows FM
        const v_rtl = { actionId: 'rtl', params: {} };
        c_unit.m_flightMode = 2; // CONST_FLIGHT_CONTROL_RTL
        expect(js_gamepadButtonFunctions.fn_buttonDisplayState(v_rtl, v_btn, c_unit)).toBe(true);
        c_unit.m_flightMode = 5;
        expect(js_gamepadButtonFunctions.fn_buttonDisplayState(v_rtl, v_btn, c_unit)).toBe(false);

        // other actions fall back to the pressed state
        const v_srv = { actionId: 'srv9', params: {} };
        expect(js_gamepadButtonFunctions.fn_buttonDisplayState(v_srv, { m_pressed: true }, c_unit)).toBe(true);
        expect(js_gamepadButtonFunctions.fn_buttonDisplayState(v_srv, { m_pressed: false }, c_unit)).toBe(false);
    });
});
