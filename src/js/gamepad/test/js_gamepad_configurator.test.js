/*jshint esversion: 6 */
/**
 * WC-0058 / TASK-46 - gamepad configurator helpers.
 *
 *  - preset lookup gives controller button names for known id strings
 *    and 'Button N' for unknown pads.
 *  - fn_computeConflicts reports duplicate bindings, dangerous actions
 *    without a long-press type and axis double-use.
 *  - dry-run mode logs 'would send: <action> to <unit>' and calls no
 *    facade API.
 */

jest.useFakeTimers();

jest.mock('../../protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
}

const { fn_buttonName, fn_presetForId } = require('../js_gamepad_presets.js');
const { fn_computeConflicts, fn_risingEdges } = require('../js_gamepad_tester.js');
const { js_gamepadButtonFunctions } = require('../js_gamepad_button_functions.js');
const js_session = require('../../state/session.js');
const { js_eventEmitter } = require('../../events/js_eventEmitter.js');
const { EVENTS: js_event } = require('../../events/js_eventList.js');

const C_PARTY = 'party-configurator';
const c_unit = {
    getPartyID: () => C_PARTY,
    m_unitName: 'Config Unit',
    m_Telemetry: { m_rxEngaged: true },
};
const v_facade = {
    API_do_Arm: jest.fn(),
    API_do_FlightMode: jest.fn(),
    API_do_Land: jest.fn(),
    API_SendTrackPoint: jest.fn(),
    API_do_ServoChannel: jest.fn(),
};

function fn_dispatchButton(binding, pressed) {
    js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Button_Updated, {
        p_buttonIndex: [0],
        p_buttons: [{
            m_pressed: pressed,
            m_longPress: false,
            m_assigned_function: binding,
        }],
    });
}

describe('gamepad configurator helpers (WC-0058)', () => {
    beforeEach(() => {
        js_session.fn_setAndruavUnitList({ getEngagedUnitRX: () => c_unit });
        js_session.fn_setAndruavFacade(v_facade);
        js_gamepadButtonFunctions.fn_setButtonsTargetParty(null);
        js_gamepadButtonFunctions.fn_setDryRun(false);
        Object.values(v_facade).forEach((fn) => fn.mockClear && fn.mockClear());
    });

    afterEach(() => {
        js_gamepadButtonFunctions.fn_setDryRun(false);
    });

    test('preset lookup gives Xbox names for xbox ids and Button N for unknown ids', () => {
        expect(fn_presetForId('Xbox 360 Controller').name).toBe('Xbox');
        expect(fn_presetForId('xbox one pad').name).toBe('Xbox');
        expect(fn_buttonName('Xbox 360 Controller', 0)).toBe('A');
        expect(fn_buttonName('Xbox 360 Controller', 1)).toBe('B');
        expect(fn_buttonName('Xbox 360 Controller', 16)).toBe('Guide');

        expect(fn_buttonName('Wireless Controller (DUALSENSE)', 0)).toBe('X'); // PlayStation
        expect(fn_buttonName('Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)', 2)).toBe('Square');
        expect(fn_buttonName('Logitech F310', 0)).toBe('A');

        expect(fn_buttonName('Test Pad', 3)).toBe('Button 3');
        expect(fn_buttonName('', 3)).toBe('Button 3');
        expect(fn_buttonName(null, 3)).toBe('Button 3');
    });

    test('a dangerous action bound with no long press gives a conflict warning', () => {
        const v_conflicts = fn_computeConflicts({
            buttonsFunction: [null, { actionId: 'end_mission', params: {} }],
            buttonsFunctionAlt: [],
            buttonTypes: ['on/off', 'press'],
            functionMappings: {},
        });
        expect(v_conflicts.some((c) => c.indexOf('end_mission') !== -1 && c.indexOf('long') !== -1)).toBe(true);

        // same binding with the long-press type: no dangerous warning
        const v_ok = fn_computeConflicts({
            buttonsFunction: [null, { actionId: 'end_mission', params: {} }],
            buttonsFunctionAlt: [],
            buttonTypes: ['on/off', 'long on/off'],
            functionMappings: {},
        });
        expect(v_ok.some((c) => c.indexOf('end_mission') !== -1)).toBe(false);
    });

    test('conflicts catch one action on two buttons and an axis used twice', () => {
        const v_conflicts = fn_computeConflicts({
            buttonsFunction: [{ actionId: 'arm', params: {} }, null, { actionId: 'arm', params: {} }],
            buttonsFunctionAlt: [],
            buttonTypes: ['on/off', 'on/off', 'on/off'],
            functionMappings: {
                THR: { type: 'axis', index: 1 },
                AX1: { type: 'axis', index: 1 },
            },
        });
        expect(v_conflicts.some((c) => c.indexOf('arm') !== -1 && c.indexOf('2 buttons') !== -1)).toBe(true);
        expect(v_conflicts.some((c) => c.indexOf('axis 1') !== -1)).toBe(true);
    });

    test('fn_risingEdges reports only newly pressed indexes', () => {
        const v_prev = [{ pressed: true }, { pressed: false }, { pressed: false }];
        const v_curr = [{ pressed: true }, { pressed: true }, { pressed: false }];
        expect(fn_risingEdges(v_prev, v_curr)).toEqual([1]);
        expect(fn_risingEdges(null, v_curr)).toEqual([0, 1]);
        expect(fn_risingEdges(v_curr, v_curr)).toEqual([]);
    });

    test('in dry-run mode a button press adds a log line and calls no facade API', () => {
        js_gamepadButtonFunctions.fn_setDryRun(true);
        fn_dispatchButton({ actionId: 'arm', params: {} }, true);
        fn_dispatchButton({ actionId: 'rtl', params: {} }, true);

        const v_logs = js_gamepadButtonFunctions.fn_getDryRunLogs();
        expect(v_logs).toContain('would send: arm to Config Unit');
        expect(v_logs).toContain('would send: rtl to Config Unit');

        expect(v_facade.API_do_Arm).not.toHaveBeenCalled();
        expect(v_facade.API_do_FlightMode).not.toHaveBeenCalled();
    });

    test('dry-run off restores normal dispatch', () => {
        js_gamepadButtonFunctions.fn_setDryRun(true);
        js_gamepadButtonFunctions.fn_setDryRun(false);
        fn_dispatchButton({ actionId: 'arm', params: {} }, true);
        expect(v_facade.API_do_Arm).toHaveBeenCalledWith(c_unit, true, false);
        expect(js_gamepadButtonFunctions.fn_getDryRunLogs()).toEqual([]);
    });
});
