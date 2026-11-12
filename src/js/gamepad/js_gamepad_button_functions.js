import * as js_session from '../state/session.js';
import * as js_andruavUnit from '../model/js_andruavUnit.js';

import { EVENTS as js_event } from '../events/js_eventList.js'
import { js_eventEmitter } from '../events/js_eventEmitter.js'
import * as js_common from '../helpers/js_common.js'
import { js_gamepadActionRegistry, GAMEPAD_ACTION_EDGE_PRESS, GAMEPAD_ACTION_EDGE_RELEASE, GAMEPAD_ACTION_EDGE_LONG } from './js_gamepad_action_registry.js'
import { js_gamepadFeedback } from './js_gamepad_feedback.js'

class CGamePadButtonFunctions {
    constructor() {
        // WC-0056: buttons-only target - the party id the operator picked
        // in the gamepad widget for button actions when no RC engage
        // exists. Session state only, never persisted.
        this.m_buttonsTargetParty = null;
        // WC-0058: dry-run mode - button presses log what they would
        // send and execute nothing.
        this.m_dryRun = false;
        this.m_dryRunLogs = [];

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
     * WC-0058: dry-run mode for the configurator - when on, a button
     * press logs 'would send: <action> to <unit>' and sends nothing.
     */
    fn_setDryRun(p_enabled) {
        this.m_dryRun = (p_enabled === true);
        if (this.m_dryRun === false) this.m_dryRunLogs = [];
    }

    fn_isDryRun() {
        return this.m_dryRun;
    }

    fn_getDryRunLogs() {
        return this.m_dryRunLogs.slice();
    }

    #fn_dryRunLog(p_text) {
        this.m_dryRunLogs.push(p_text);
        if (this.m_dryRunLogs.length > 50) this.m_dryRunLogs.shift();
        js_common.fn_console_log({ tag: 'DRY_RUN', text: p_text });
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

            // WC-0058: dry-run logs the would-be send and stops here -
            // no facade call, no toast, no vibration, no ack watch.
            if (p_me.m_dryRun === true) {
                const c_unitName = (typeof c_currentEngagedUnitRX.m_unitName === 'string' &&
                    c_currentEngagedUnitRX.m_unitName !== '')
                    ? c_currentEngagedUnitRX.m_unitName
                    : c_currentEngagedUnitRX.getPartyID();
                p_me.#fn_dryRunLog(`would send: ${binding.actionId} to ${c_unitName}`);
                return;
            }

            js_common.fn_console_log({ tag: 'BTN_ACTION', when: now, idx: buttonIndex, action: binding.actionId, edge: edge });

            // WC-0057: a release edge that does nothing still tells the
            // operator (for example ARM never disarms).
            if (edge === GAMEPAD_ACTION_EDGE_RELEASE) {
                js_gamepadFeedback.fn_releaseNote(action);
            } else {
                js_gamepadFeedback.fn_actionFired(action, c_currentEngagedUnitRX);
            }
            action.execute(c_currentEngagedUnitRX, binding.params, edge);
        });
    }

    /**
     * WC-0057: the lit state a toggle button shows - the vehicle state
     * from telemetry, not the local toggle state. ARM shows m_isArmed
     * (AR), flight-mode actions show m_flightMode (FM); every other
     * action falls back to the physical pressed state.
     */
    fn_buttonDisplayState(p_binding, p_button, p_unit) {
        if (p_unit === null || p_unit === undefined || p_binding === null ||
            typeof p_binding !== 'object') {
            return (p_button !== null && p_button !== undefined) ? p_button.m_pressed === true : false;
        }
        const c_actionId = p_binding.actionId;
        if (c_actionId === 'arm') return p_unit.m_isArmed === true;
        const c_modeActions = {
            rtl: js_andruavUnit.CONST_FLIGHT_CONTROL_RTL,
            auto: js_andruavUnit.CONST_FLIGHT_CONTROL_AUTO,
            brake: js_andruavUnit.CONST_FLIGHT_CONTROL_BRAKE,
            guided: js_andruavUnit.CONST_FLIGHT_CONTROL_GUIDED,
            loiter: js_andruavUnit.CONST_FLIGHT_CONTROL_LOITER,
        };
        if (c_modeActions[c_actionId] !== undefined) {
            return p_unit.m_flightMode === c_modeActions[c_actionId];
        }
        return p_button.m_pressed === true;
    }

    fn_handleButtonPress() { }
}

Object.seal(CGamePadButtonFunctions.prototype);
export const js_gamepadButtonFunctions = CGamePadButtonFunctions.getInstance();
