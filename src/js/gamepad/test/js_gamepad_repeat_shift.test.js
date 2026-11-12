/*jshint esversion: 6 */
/**
 * WC-0059 / TASK-47 — repeat-while-held buttons and the shift layer.
 *
 *  - button type 'repeat' fires on press, again every
 *    CONST_GAMEPAD_REPEATED ms while held, and a release edge on up.
 *  - a repeat fire_event stays at 2 Hz or less (the repeat period is
 *    3000 ms, far below the 500 ms limit).
 *  - WC-0061: the repeat period is clamped at 500 ms - a
 *    CONST_GAMEPAD_REPEATED set lower still repeats at 2 Hz or less.
 *  - the configured shift button switches every other button to its
 *    page-2 binding while held; page 1 applies without it.
 *  - an old config with no second page loads with an empty
 *    buttonsFunctionAlt and shiftButton null.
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

const { AndruavClientWS } = require('../../protocol/server_comm/js_andruav_ws.js');
const js_andruavMessages = require('../../protocol/messages/js_andruavMessages.js');
const js_session = require('../../state/session.js');
const { js_localStorage } = require('../../state/js_localStorage.js');
const { js_andruav_gamepad } = require('../js_andruav_gamepad.js');
const { v_gamepad_button_types } = require('../../config/gamepadMap.js');
const { js_gamepadActionRegistry } = require('../js_gamepad_action_registry.js');
const { js_operatorActions } = require('../../fleet/js_operatorActions.js');
const { js_runStore } = require('../../fleet/js_runStore.js');

const C_PARTY = 'party-gpad-repeat';
const c_unit = { getPartyID: () => C_PARTY, m_Telemetry: { m_rxEngaged: true } };
const v_engagedList = { getEngagedUnitRX: () => c_unit };
const v_facade = { API_do_ServoChannel: jest.fn() };

function fn_fakePad(index, buttonCount) {
    return {
        index: index,
        id: 'test-pad-' + index,
        mapping: '',
        timestamp: 0,
        axes: [],
        buttons: Array.from({ length: buttonCount }, () => ({
            pressed: false,
            value: 0,
            touched: false,
        })),
        vibrationActuator: null,
    };
}

// mode-2 config skeleton - THR/ALE/ELE axis mappings keep
// p_channel_routing non-empty so fn_universalPad reaches the buttons.
function fn_config(buttonsFunction, buttonTypes, extra) {
    return JSON.stringify(Object.assign({
        functionMappings: {
            THR: { type: 'axis', index: 1 },
            ALE: { type: 'axis', index: 2 },
            ELE: { type: 'axis', index: 3 },
        },
        axisReversed: [1, 1, 1, 1, 1, 1],
        buttonsFunction: buttonsFunction,
        buttonTypes: buttonTypes,
        mode: 2,
    }, extra || {}));
}

function fn_press(pad, index, pressed) {
    pad.buttons[index].pressed = pressed;
    pad.buttons[index].value = pressed ? 1 : 0;
}

describe('gamepad repeat and shift layer (WC-0059)', () => {
    beforeEach(() => {
        js_andruav_gamepad.v_controllers = {};
        js_andruav_gamepad.v_animationFrameId = null;
        js_andruav_gamepad.m_gamepad_config_index = 2;
        js_session.fn_setAndruavUnitList(v_engagedList);
        js_session.fn_setAndruavFacade(v_facade);
        v_facade.API_do_ServoChannel.mockClear();
        AndruavClientWS.API_sendCMD.mockClear();
        jest.setSystemTime(1000000);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test("'repeat' is the fourth button type", () => {
        expect(v_gamepad_button_types).toContain('repeat');
        expect(v_gamepad_button_types[3]).toBe('repeat');
    });

    test('a repeat button fires on press, repeats every CONST_GAMEPAD_REPEATED ms and stops on release', () => {
        js_localStorage.fn_setGamePadConfig(2, fn_config(
            ['undefined', 'SRV9'],
            ['on/off', 'repeat']));

        const pad = fn_fakePad(0, 4);
        js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, pad);

        // press at t=0 -> one fire
        fn_press(pad, 1, true);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenCalledTimes(1);
        expect(v_facade.API_do_ServoChannel).toHaveBeenLastCalledWith(c_unit, '9', 9999);

        // held for 1 s -> still exactly one fire (period is 3000 ms)
        jest.advanceTimersByTime(1000);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenCalledTimes(1);

        // at 3 s -> second fire; at 6 s -> third
        jest.advanceTimersByTime(2000);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(3000);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenCalledTimes(3);

        // release -> release edge (servo off), then silence
        fn_press(pad, 1, false);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenLastCalledWith(c_unit, '9', 0);
        const countAtRelease = v_facade.API_do_ServoChannel.mock.calls.length;
        jest.advanceTimersByTime(10000);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenCalledTimes(countAtRelease);
    });

    test('a repeat fire_event runs at 2 Hz or less', () => {
        js_localStorage.fn_setGamePadConfig(2, fn_config(
            ['undefined', 'undefined', { actionId: 'fire_event', params: { event: 'gp.test', payload: { n: 1 } } }],
            ['on/off', 'on/off', 'repeat']));

        jest.spyOn(js_runStore, 'fn_runOfParty').mockReturnValue('run-1');
        jest.spyOn(js_runStore, 'fn_activeRun').mockReturnValue('run-1');
        jest.spyOn(js_operatorActions, 'fn_fireEvent').mockReturnValue(true);

        const pad = fn_fakePad(0, 4);
        js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, pad);

        fn_press(pad, 2, true);
        js_andruav_gamepad.fn_universalPad(pad);
        // hold for 10 s, polling once per second: press + repeats at
        // 3 s, 6 s and 9 s = 4 fires
        for (let s = 0; s < 10; ++s) {
            jest.advanceTimersByTime(1000);
            js_andruav_gamepad.fn_universalPad(pad);
        }

        const fires = js_operatorActions.fn_fireEvent.mock.calls.length;
        expect(fires).toBe(4);
        // the 2 Hz cap allows 20 fires in 10 s - the 3000 ms period is far below it
        expect(fires).toBeLessThanOrEqual(Math.floor(10 * 2) + 1);
        expect(js_operatorActions.fn_fireEvent).toHaveBeenCalledWith(
            'run-1', 'gp.test', { n: 1 }, C_PARTY);
    });

    test('a repeat button stays at 2 Hz or less when CONST_GAMEPAD_REPEATED is set below 500 ms (WC-0061)', () => {
        const original = js_andruavMessages.CONST_GAMEPAD_REPEATED;
        js_andruavMessages.CONST_GAMEPAD_REPEATED = 100; // below the 500 ms clamp
        try {
            js_localStorage.fn_setGamePadConfig(2, fn_config(
                ['undefined', 'SRV9'],
                ['on/off', 'repeat']));

            const pad = fn_fakePad(0, 4);
            js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, pad);

            // press at t=0 -> one fire
            fn_press(pad, 1, true);
            js_andruav_gamepad.fn_universalPad(pad);
            expect(v_facade.API_do_ServoChannel).toHaveBeenCalledTimes(1);

            // hold for 2 s, polling every 100 ms - the unclamped period
            // would fire on every poll (20 fires)
            for (let t = 0; t < 20; ++t) {
                jest.advanceTimersByTime(100);
                js_andruav_gamepad.fn_universalPad(pad);
            }

            const fires = v_facade.API_do_ServoChannel.mock.calls.length;
            // clamped at 500 ms: press + repeats at 0.5/1.0/1.5/2.0 s = 5
            expect(fires).toBe(5);
            expect(fires).toBeLessThanOrEqual(Math.floor(2 * 2) + 1);
        } finally {
            js_andruavMessages.CONST_GAMEPAD_REPEATED = original;
        }
    });

    test('with the shift button held a button runs its page-2 action; without it page 1', () => {
        js_localStorage.fn_setGamePadConfig(2, fn_config(
            ['undefined', 'SRV9', 'SRV11'],
            ['on/off', 'press', 'press'],
            {
                buttonsFunctionAlt: ['undefined', 'SRV10', 'undefined'],
                shiftButton: 0,
            }));

        const pad = fn_fakePad(0, 4);
        js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, pad);
        const padStatus = js_andruav_gamepad.fn_getGamePad(0);
        expect(padStatus.p_shift_button).toBe(0);

        // page 1: button 1 fires SRV9, button 2 fires SRV11
        fn_press(pad, 1, true);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenLastCalledWith(c_unit, '9', 9999);
        fn_press(pad, 1, false);
        fn_press(pad, 2, true);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenLastCalledWith(c_unit, '11', 9999);
        fn_press(pad, 2, false);
        js_andruav_gamepad.fn_universalPad(pad);

        // shift held: button 1 now fires its page-2 action SRV10; button 2
        // has no page-2 binding and falls back to page 1 (SRV11)
        fn_press(pad, 0, true);
        fn_press(pad, 1, true);
        fn_press(pad, 2, true);
        js_andruav_gamepad.fn_universalPad(pad);
        const calls = v_facade.API_do_ServoChannel.mock.calls;
        expect(calls[calls.length - 2][1]).toBe('10');
        expect(calls[calls.length - 1][1]).toBe('11');

        // shift released while still held buttons -> back to page 1
        fn_press(pad, 0, false);
        fn_press(pad, 1, false);
        fn_press(pad, 2, false);
        js_andruav_gamepad.fn_universalPad(pad);
        fn_press(pad, 1, true);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenLastCalledWith(c_unit, '9', 9999);
        fn_press(pad, 1, false);
        js_andruav_gamepad.fn_universalPad(pad);
    });

    test('the shift button itself always uses page 1', () => {
        js_localStorage.fn_setGamePadConfig(2, fn_config(
            ['SRV12', 'SRV9'],
            ['press', 'press'],
            {
                buttonsFunctionAlt: ['SRV13', 'SRV10'],
                shiftButton: 0,
            }));

        const pad = fn_fakePad(0, 4);
        js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, pad);

        // press the shift button: its own page-1 action fires, not page 2
        fn_press(pad, 0, true);
        js_andruav_gamepad.fn_universalPad(pad);
        expect(v_facade.API_do_ServoChannel).toHaveBeenLastCalledWith(c_unit, '12', 9999);
        fn_press(pad, 0, false);
        js_andruav_gamepad.fn_universalPad(pad);
    });

    test('an old config with no second page loads with an empty page and no shift button', () => {
        const normalized = js_gamepadActionRegistry.fn_normalizeGamePadConfig({
            functionMappings: {},
            buttonsFunction: ['SRV9'],
            buttonTypes: ['on/off'],
            mode: 1,
        });
        expect(normalized.buttonsFunctionAlt).toEqual([]);
        expect(normalized.shiftButton).toBeNull();

        js_localStorage.fn_setGamePadConfig(2, fn_config(['SRV9'], ['on/off']));
        const pad = fn_fakePad(0, 4);
        js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, pad);
        const padStatus = js_andruav_gamepad.fn_getGamePad(0);
        expect(padStatus.p_shift_button).toBe(-1);
        expect(padStatus.p_button_routing_alt.every((v) => !v)).toBe(true);
    });

    test('page-2 legacy strings normalize to action ids like page 1', () => {
        const normalized = js_gamepadActionRegistry.fn_normalizeGamePadConfig({
            buttonsFunction: [],
            buttonsFunctionAlt: ['SRV9', 'ARM', 'bogus'],
            shiftButton: 3,
        });
        expect(normalized.buttonsFunctionAlt[0]).toEqual({ actionId: 'srv9', params: {} });
        expect(normalized.buttonsFunctionAlt[1]).toEqual({ actionId: 'arm', params: {} });
        expect(normalized.buttonsFunctionAlt[2]).toBeNull();
        expect(normalized.shiftButton).toBe(3);
    });
});
