/*jshint esversion: 6 */
/**
 * WC-0055 / TASK-43 — gamepad action registry.
 *
 *  - js_gamepad_action_registry.js lists the 16 existing actions with
 *    id, label, category, paramsSchema, safetyClass and execute.
 *  - old saved configs (function-name strings) load and map to the new
 *    {actionId, params} bindings.
 *  - each action calls the same facade API with the same arguments as
 *    the old m_buttonActions table.
 *  - a dangerous action does nothing on a short press and runs on a
 *    long press.
 */

jest.useFakeTimers();

// js_andruav_ws.js spins up its singleton at module load - mock it.
jest.mock('../../protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
}

const {
    js_gamepadActionRegistry,
    GAMEPAD_ACTION_EDGE_PRESS,
    GAMEPAD_ACTION_EDGE_RELEASE,
    GAMEPAD_ACTION_EDGE_LONG,
} = require('../js_gamepad_action_registry.js');
// side-effect import: subscribes the button dispatcher to
// EE_GamePad_Button_Updated
require('../js_gamepad_button_functions.js');
const js_andruavUnit = require('../../model/js_andruavUnit.js');
const js_session = require('../../state/session.js');
const { js_localStorage } = require('../../state/js_localStorage.js');
const { EVENTS: js_event } = require('../../events/js_eventList.js');
const { js_eventEmitter } = require('../../events/js_eventEmitter.js');

const C_PARTY = 'party-action-registry';
const c_unit = { getPartyID: () => C_PARTY, m_Telemetry: { m_rxEngaged: true } };
const v_engagedList = { getEngagedUnitRX: () => c_unit };

function fn_facadeStub() {
    return {
        API_do_Arm: jest.fn(),
        API_do_FlightMode: jest.fn(),
        API_do_Land: jest.fn(),
        API_SendTrackPoint: jest.fn(),
        API_do_ServoChannel: jest.fn(),
    };
}

function fn_dispatchButton(binding, pressed, longPress) {
    js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Button_Updated, {
        p_buttonIndex: [0],
        p_buttons: [{
            m_pressed: pressed,
            m_longPress: longPress === true,
            m_assigned_function: binding,
        }],
    });
}

const V_OLD_CONFIG = JSON.stringify({
    functionMappings: {
        THR: { type: 'axis', index: 1 },
        ARM: { type: 'button', index: 2 },
        RTL: { type: 'button', index: 0 },
        SRV9: { type: 'button', index: 5 },
    },
    axisReversed: [1, 1, 1, 1],
    buttonsFunction: ['RTL', 'undefined', 'ARM', 'undefined', 'undefined', 'SRV9'],
    buttonTypes: ['on/off', 'on/off', 'on/off', 'on/off', 'on/off', 'on/off'],
    mode: 1,
});

describe('gamepad action registry (WC-0055)', () => {
    let v_facade;

    beforeEach(() => {
        v_facade = fn_facadeStub();
        js_session.fn_setAndruavUnitList(v_engagedList);
        js_session.fn_setAndruavFacade(v_facade);
        Object.values(v_facade).forEach((fn) => fn.mockClear());
    });

    test('registry lists the 16 existing actions with the required fields', () => {
        const v_actions = js_gamepadActionRegistry.fn_getActions();
        // WC-0056 added six mission actions; the WC-0055 set stays intact
        expect(v_actions.length).toBeGreaterThanOrEqual(16);

        const v_ids = v_actions.map((a) => a.id).sort();
        expect(v_ids).toEqual(expect.arrayContaining([
            'arm', 'auto', 'brake', 'guided', 'land', 'loiter', 'rtl', 'srv10',
            'srv11', 'srv12', 'srv13', 'srv14', 'srv15', 'srv16', 'srv9', 'tgt',
        ]));

        v_actions.forEach((action) => {
            expect(typeof action.id).toBe('string');
            expect(typeof action.label).toBe('string');
            expect(typeof action.category).toBe('string');
            expect(action.paramsSchema).toBeDefined();
            expect(['normal', 'dangerous']).toContain(action.safetyClass);
            expect(typeof action.execute).toBe('function');
        });
    });

    test('an old saved config loads and maps function names to action ids', () => {
        js_localStorage.fn_setGamePadConfig(2, V_OLD_CONFIG);
        const v_config = JSON.parse(js_localStorage.fn_getGamePadConfig(2));

        expect(v_config.buttonsFunction[0]).toEqual({ actionId: 'rtl', params: {} });
        expect(v_config.buttonsFunction[2]).toEqual({ actionId: 'arm', params: {} });
        expect(v_config.buttonsFunction[5]).toEqual({ actionId: 'srv9', params: {} });
        expect(v_config.buttonsFunction[1]).toBeNull();
        // axis entries pass through untouched
        expect(v_config.functionMappings.THR).toEqual({ type: 'axis', index: 1 });
        // button mirror keys became action ids
        expect(v_config.functionMappings.ARM).toBeUndefined();
        expect(v_config.functionMappings.arm).toEqual({ type: 'button', index: 2 });
        expect(v_config.functionMappings.srv9).toEqual({ type: 'button', index: 5 });
    });

    test('an old config gives the same actions on the same buttons', () => {
        js_localStorage.fn_setGamePadConfig(2, V_OLD_CONFIG);
        const v_config = JSON.parse(js_localStorage.fn_getGamePadConfig(2));

        // button 0 bound to legacy 'RTL' -> 'rtl' action -> RTL flight mode
        fn_dispatchButton(v_config.buttonsFunction[0], true, false);
        expect(v_facade.API_do_FlightMode).toHaveBeenCalledWith(
            c_unit, js_andruavUnit.CONST_FLIGHT_CONTROL_RTL);

        // button 5 bound to legacy 'SRV9' -> servo channel 9 on, then off
        fn_dispatchButton(v_config.buttonsFunction[5], true, false);
        expect(v_facade.API_do_ServoChannel).toHaveBeenCalledWith(c_unit, '9', 9999);
        fn_dispatchButton(v_config.buttonsFunction[5], false, false);
        expect(v_facade.API_do_ServoChannel).toHaveBeenCalledWith(c_unit, '9', 0);
    });

    test('each of the 16 actions calls the same facade API with the same arguments', () => {
        const v_cases = [
            ['arm', () => expect(v_facade.API_do_Arm).toHaveBeenCalledWith(c_unit, true, false)],
            ['rtl', () => expect(v_facade.API_do_FlightMode).toHaveBeenCalledWith(c_unit, js_andruavUnit.CONST_FLIGHT_CONTROL_RTL)],
            ['land', () => expect(v_facade.API_do_Land).toHaveBeenCalledWith(c_unit)],
            ['auto', () => expect(v_facade.API_do_FlightMode).toHaveBeenCalledWith(c_unit, js_andruavUnit.CONST_FLIGHT_CONTROL_AUTO)],
            ['brake', () => expect(v_facade.API_do_FlightMode).toHaveBeenCalledWith(c_unit, js_andruavUnit.CONST_FLIGHT_CONTROL_BRAKE)],
            ['guided', () => expect(v_facade.API_do_FlightMode).toHaveBeenCalledWith(c_unit, js_andruavUnit.CONST_FLIGHT_CONTROL_GUIDED)],
            ['loiter', () => expect(v_facade.API_do_FlightMode).toHaveBeenCalledWith(c_unit, js_andruavUnit.CONST_FLIGHT_CONTROL_LOITER)],
            ['tgt', () => expect(v_facade.API_SendTrackPoint).toHaveBeenCalledWith(c_unit, 0.5, 0.5, 0.05)],
        ];

        v_cases.forEach(([actionId, assertCall]) => {
            Object.values(v_facade).forEach((fn) => fn.mockClear());
            fn_dispatchButton({ actionId: actionId, params: {} }, true, false);
            assertCall();
        });

        for (let i = 9; i <= 16; ++i) {
            Object.values(v_facade).forEach((fn) => fn.mockClear());
            const v_binding = { actionId: 'srv' + i, params: {} };
            fn_dispatchButton(v_binding, true, false);
            expect(v_facade.API_do_ServoChannel).toHaveBeenCalledWith(c_unit, i.toString(), 9999);
            fn_dispatchButton(v_binding, false, false);
            expect(v_facade.API_do_ServoChannel).toHaveBeenCalledWith(c_unit, i.toString(), 0);
        }
    });

    test('release edge does not fire one-shot actions', () => {
        fn_dispatchButton({ actionId: 'arm', params: {} }, false, false);
        expect(v_facade.API_do_Arm).not.toHaveBeenCalled();
        fn_dispatchButton({ actionId: 'tgt', params: {} }, false, false);
        expect(v_facade.API_SendTrackPoint).not.toHaveBeenCalled();
    });

    test('a dangerous action does nothing on a short press and runs on a long press', () => {
        const v_execute = jest.fn();
        js_gamepadActionRegistry.fn_registerAction({
            id: 'test_dangerous',
            label: 'TEST_DANGEROUS',
            category: 'test',
            paramsSchema: {},
            safetyClass: 'dangerous',
            execute: v_execute,
        });

        const v_binding = { actionId: 'test_dangerous', params: { x: 1 } };

        // short press and release: nothing runs
        fn_dispatchButton(v_binding, true, false);
        fn_dispatchButton(v_binding, false, false);
        expect(v_execute).not.toHaveBeenCalled();

        // long press: the action runs with the long edge
        fn_dispatchButton(v_binding, true, true);
        expect(v_execute).toHaveBeenCalledTimes(1);
        expect(v_execute).toHaveBeenCalledWith(c_unit, { x: 1 }, GAMEPAD_ACTION_EDGE_LONG);
    });

    test('edge constants are the documented values', () => {
        expect(GAMEPAD_ACTION_EDGE_PRESS).toBe('press');
        expect(GAMEPAD_ACTION_EDGE_RELEASE).toBe('release');
        expect(GAMEPAD_ACTION_EDGE_LONG).toBe('long');
    });
});
