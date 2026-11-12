import * as js_session from '../state/session.js';

import { EVENTS as js_event } from '../events/js_eventList.js'
import { js_eventEmitter } from '../events/js_eventEmitter.js'
import * as js_common from '../helpers/js_common.js'
import { js_gamepadActionRegistry, GAMEPAD_ACTION_EDGE_PRESS, GAMEPAD_ACTION_EDGE_RELEASE, GAMEPAD_ACTION_EDGE_LONG } from './js_gamepad_action_registry.js'

class CGamePadButtonFunctions {
    constructor() {
        js_eventEmitter.fn_subscribe(js_event.EE_GamePad_Button_Updated, this, this.#fn_sendButtons);
    }

    static getInstance() {
        if (!CGamePadButtonFunctions.instance) {
            CGamePadButtonFunctions.instance = new CGamePadButtonFunctions();
        }
        return CGamePadButtonFunctions.instance;
    }

    fn_destroy() {
        try {
            js_eventEmitter.fn_unsubscribe(js_event.EE_GamePad_Button_Updated, this);
        } catch (error) {
            js_common.fn_console_log(`Error during unsubscription: ${error.message}`);
        }
    }

    #fn_sendButtons(p_me, p_packet) {
        const c_currentEngagedUnitRX = js_session.fn_getAndruavUnitList().getEngagedUnitRX();

        if (!c_currentEngagedUnitRX) return;

        const buttonIndexes = p_packet.p_buttonIndex; // Array of indices
        const buttons = p_packet.p_buttons;

        if (!Array.isArray(buttonIndexes) || !Array.isArray(buttons)) return;

        const now = Date.now();

        buttonIndexes.forEach((buttonIndex) => {
            const button = buttons[buttonIndex];
            // m_assigned_function holds the {actionId, params} binding;
            // fn_normalizeButtonBinding also accepts legacy name strings.
            const binding = js_gamepadActionRegistry.fn_normalizeButtonBinding(button.m_assigned_function);
            if (binding === null) return;

            const action = js_gamepadActionRegistry.fn_getAction(binding.actionId);
            if (action === undefined || action === null) return;

            const edge = (button.m_pressed === true)
                ? (button.m_longPress === true ? GAMEPAD_ACTION_EDGE_LONG : GAMEPAD_ACTION_EDGE_PRESS)
                : GAMEPAD_ACTION_EDGE_RELEASE;

            // a dangerous action runs only on a long press
            if (action.safetyClass === 'dangerous' && edge !== GAMEPAD_ACTION_EDGE_LONG) return;

            js_common.fn_console_log({ tag: 'BTN_ACTION', when: now, idx: buttonIndex, action: binding.actionId, edge: edge });
            action.execute(c_currentEngagedUnitRX, binding.params, edge);
        });
    }

    fn_handleButtonPress() { }
}

Object.seal(CGamePadButtonFunctions.prototype);
export const js_gamepadButtonFunctions = CGamePadButtonFunctions.getInstance();
