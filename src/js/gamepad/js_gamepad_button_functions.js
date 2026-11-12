import * as js_session from '../state/session.js';

import { EVENTS as js_event } from '../events/js_eventList.js'
import { js_eventEmitter } from '../events/js_eventEmitter.js'
import * as js_common from '../helpers/js_common.js'
import { js_gamepadActionRegistry, GAMEPAD_ACTION_EDGE_PRESS, GAMEPAD_ACTION_EDGE_RELEASE, GAMEPAD_ACTION_EDGE_LONG } from './js_gamepad_action_registry.js'

class CGamePadButtonFunctions {
    constructor() {
        // WC-0056: buttons-only target - the party id the operator picked
        // in the gamepad widget for button actions when no RC engage
        // exists. Session state only, never persisted.
        this.m_buttonsTargetParty = null;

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

    /**
     * WC-0056: the operator's buttons-only target - a party id or null.
     * Used only when no unit holds the RC engage.
     */
    fn_setButtonsTargetParty(p_party) {
        this.m_buttonsTargetParty = (typeof p_party === 'string' && p_party !== '') ? p_party : null;
    }

    fn_getButtonsTargetParty() {
        return this.m_buttonsTargetParty;
    }

    /**
     * Resolves the unit button actions run against: the RC-engaged unit
     * first, else the buttons-only target. Null when neither exists.
     */
    fn_resolveButtonsTargetUnit() {
        const c_list = js_session.fn_getAndruavUnitList();
        const c_engaged = (c_list !== null && c_list !== undefined) ? c_list.getEngagedUnitRX() : null;
        if (c_engaged !== null && c_engaged !== undefined) return c_engaged;

        if (this.m_buttonsTargetParty !== null &&
            c_list !== null && c_list !== undefined &&
            typeof c_list.fn_getUnit === 'function') {
            const c_unit = c_list.fn_getUnit(this.m_buttonsTargetParty);
            if (c_unit !== null && c_unit !== undefined) return c_unit;
        }
        return null;
    }

    #fn_sendButtons(p_me, p_packet) {
        const c_currentEngagedUnitRX = p_me.fn_resolveButtonsTargetUnit();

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
