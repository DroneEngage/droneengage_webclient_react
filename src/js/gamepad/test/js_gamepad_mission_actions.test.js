/*jshint esversion: 6 */
/**
 * WC-0056 / TASK-44 - fire-event and mission actions on the registry.
 *
 *  - the registry has fire_event, pause, hold, resume, end_mission and
 *    next_waypoint actions that go through js_operatorActions so each
 *    press gets a journal line.
 *  - fire_event with params {event, payload} calls
 *    js_operatorActions.fn_fireEvent with the target unit party id.
 *  - with a buttons-only target and no RC engage, a button press runs
 *    its action and no RemoteControl2 frame is sent.
 */

jest.useFakeTimers();

jest.mock('../../protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
}

const { js_gamepadActionRegistry } = require('../js_gamepad_action_registry.js');
require('../js_gamepad_button_functions.js');
const { js_gamepadButtonFunctions } = require('../js_gamepad_button_functions.js');
const { AndruavClientWS } = require('../../protocol/server_comm/js_andruav_ws.js');
const js_andruavMessages = require('../../protocol/messages/js_andruavMessages.js');
const js_session = require('../../state/session.js');
const { js_operatorActions } = require('../../fleet/js_operatorActions.js');
const { js_runStore } = require('../../fleet/js_runStore.js');
const { EVENTS: js_event } = require('../../events/js_eventList.js');
const { js_eventEmitter } = require('../../events/js_eventEmitter.js');

const C_PARTY = 'party-buttons-only';
const c_unit = {
    getPartyID: () => C_PARTY,
    m_unitName: 'Buttons Unit',
    m_Telemetry: { m_rxEngaged: false },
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
    // p_buttons is indexed by button index - pad the array when needed
}

describe('gamepad mission actions (WC-0056)', () => {
    beforeEach(() => {
        // no RC engage - only the buttons-only target exists
        js_session.fn_setAndruavUnitList({
            getEngagedUnitRX: () => undefined,
            fn_getUnit: (party) => (party === C_PARTY ? c_unit : undefined),
        });
        js_session.fn_setAndruavFacade({
            API_do_Arm: jest.fn(),
            API_do_FlightMode: jest.fn(),
            API_do_Land: jest.fn(),
            API_SendTrackPoint: jest.fn(),
            API_do_ServoChannel: jest.fn(),
        });
        AndruavClientWS.API_sendCMD.mockClear();
        js_gamepadButtonFunctions.fn_setButtonsTargetParty(C_PARTY);

        jest.spyOn(js_runStore, 'fn_runOfParty').mockReturnValue('run-1');
        jest.spyOn(js_runStore, 'fn_activeRun').mockReturnValue('run-1');
        jest.spyOn(js_operatorActions, 'fn_fireEvent').mockReturnValue(true);
        jest.spyOn(js_operatorActions, 'fn_pause').mockReturnValue(true);
        jest.spyOn(js_operatorActions, 'fn_hold').mockReturnValue(true);
        jest.spyOn(js_operatorActions, 'fn_resume').mockReturnValue(true);
        jest.spyOn(js_operatorActions, 'fn_endMission').mockReturnValue(true);
        jest.spyOn(js_operatorActions, 'fn_svAction').mockReturnValue(true);
    });

    afterEach(() => {
        js_gamepadButtonFunctions.fn_setButtonsTargetParty(null);
        jest.restoreAllMocks();
    });

    test('the registry has the six mission actions', () => {
        ['fire_event', 'pause', 'hold', 'resume', 'end_mission', 'next_waypoint']
            .forEach((id) => {
                const action = js_gamepadActionRegistry.fn_getAction(id);
                expect(action).toBeDefined();
                expect(action.category).toBe('mission');
                expect(typeof action.execute).toBe('function');
            });
        expect(js_gamepadActionRegistry.fn_getActions().length).toBeGreaterThanOrEqual(22);
    });

    test('fire_event with params calls fn_fireEvent with the target party id', () => {
        fn_dispatchButton(
            { actionId: 'fire_event', params: { event: 'gp.test', payload: { n: 1 } } },
            true, false);

        expect(js_operatorActions.fn_fireEvent).toHaveBeenCalledTimes(1);
        expect(js_operatorActions.fn_fireEvent).toHaveBeenCalledWith(
            'run-1', 'gp.test', { n: 1 }, C_PARTY);
    });

    test('pause, hold, resume and end_mission go through operatorActions', () => {
        fn_dispatchButton({ actionId: 'pause', params: {} }, true, false);
        expect(js_operatorActions.fn_pause).toHaveBeenCalledWith(C_PARTY, 'run-1');

        fn_dispatchButton({ actionId: 'hold', params: {} }, true, false);
        expect(js_operatorActions.fn_hold).toHaveBeenCalledWith(C_PARTY, 'run-1');

        fn_dispatchButton({ actionId: 'resume', params: {} }, true, false);
        expect(js_operatorActions.fn_resume).toHaveBeenCalledWith(C_PARTY, 'run-1');

        // end_mission is dangerous - needs the long edge
        fn_dispatchButton({ actionId: 'end_mission', params: {} }, true, false);
        expect(js_operatorActions.fn_endMission).not.toHaveBeenCalled();
        fn_dispatchButton({ actionId: 'end_mission', params: {} }, true, true);
        expect(js_operatorActions.fn_endMission).toHaveBeenCalledWith(C_PARTY, 'run-1');

        fn_dispatchButton({ actionId: 'next_waypoint', params: {} }, true, false);
        expect(js_operatorActions.fn_svAction).toHaveBeenCalledWith(
            C_PARTY, 'run-1', 'next_waypoint', {}, 'next_waypoint');
    });

    test('with a buttons-only target and no RC engage, no RemoteControl2 is sent', () => {
        fn_dispatchButton({ actionId: 'pause', params: {} }, true, false);
        expect(js_operatorActions.fn_pause).toHaveBeenCalled();

        const rc2 = AndruavClientWS.API_sendCMD.mock.calls.filter(
            (call) => call[1] === js_andruavMessages.CONST_TYPE_AndruavMessage_RemoteControl2);
        expect(rc2.length).toBe(0);
    });

    test('with no target at all the button does nothing', () => {
        js_gamepadButtonFunctions.fn_setButtonsTargetParty(null);
        fn_dispatchButton({ actionId: 'pause', params: {} }, true, false);
        expect(js_operatorActions.fn_pause).not.toHaveBeenCalled();
    });

    test('the RC-engaged unit wins over the buttons-only target', () => {
        const c_engaged = { getPartyID: () => 'party-engaged', m_Telemetry: {} };
        js_session.fn_setAndruavUnitList({
            getEngagedUnitRX: () => c_engaged,
            fn_getUnit: (party) => (party === C_PARTY ? c_unit : undefined),
        });
        js_runStore.fn_runOfParty.mockReturnValue('run-engaged');

        fn_dispatchButton({ actionId: 'fire_event', params: { event: 'e', payload: {} } },
            true, false);
        expect(js_operatorActions.fn_fireEvent).toHaveBeenCalledWith(
            'run-engaged', 'e', {}, 'party-engaged');
    });

    test('a unit without a run does not use the active run of another unit (DE-0156)', () => {
        js_runStore.fn_runOfParty.mockImplementation((party) => (party === 'party-B' ? 'run-B' : null));
        js_runStore.fn_activeRun.mockReturnValue('run-B');

        fn_dispatchButton({ actionId: 'pause', params: {} }, true, false);
        fn_dispatchButton({ actionId: 'fire_event', params: { event: 'e', payload: {} } },
            true, false);
        expect(js_operatorActions.fn_pause).not.toHaveBeenCalled();
        expect(js_operatorActions.fn_fireEvent).not.toHaveBeenCalled();
    });

    test('a unit with a run still uses its own run (DE-0156)', () => {
        js_runStore.fn_runOfParty.mockImplementation((party) => (party === C_PARTY ? 'run-A' : null));
        js_runStore.fn_activeRun.mockReturnValue('run-B');

        fn_dispatchButton({ actionId: 'pause', params: {} }, true, false);
        expect(js_operatorActions.fn_pause).toHaveBeenCalledWith(C_PARTY, 'run-A');
    });
});
