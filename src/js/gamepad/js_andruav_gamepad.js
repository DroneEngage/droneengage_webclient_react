/*************************************************************************************
 * 
 *   A N D R U A V - G A M E P A D       JAVASCRIPT  LIB
 * 
 *   Author: Mohammad S. Hefny
 * 
 *   Date:   06 March 2020
 * 
 *  Description: This class handles gamepad technically reading raw data 
 *              and translates it to correct virtual channels.
 * 
 *************************************************************************************/


import * as js_andruavMessages from '../protocol/messages/js_andruavMessages.js';
import * as js_preferences from '../state/preferences.js';
import * as js_helpers from '../helpers/js_helpers.js';
import { v_gamepad_button_types, v_total_gampad_buttons, STICK_LEFT_HORIZONTAL, STICK_LEFT_VERTICAL, STICK_RIGHT_HORIZONTAL, STICK_RIGHT_VERTICAL, STICK_MODE_MAPPING } from '../config/gamepadMap.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_localStorage } from '../state/js_localStorage.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import * as js_common from '../helpers/js_common.js';
import { js_gamepadButtonFunctions } from './js_gamepad_button_functions.js';
import { js_gamepadAxisFunctions } from './js_gamepad_axis_functions.js';


const GAME_GENERIC = 0;
const GAME_XBOX_360_MICROSOFT = 1;
const GAME_XBOX_360_MICROSOFT_VENDOR = ["045e", "054c", "054c", "054c"];
const GAME_XBOX_360_MICROSOFT_PRODUCT = ["028e", "0ce6", "09cc", "05c4"];
const GAME_PAD_WAILLY_PPM = 2;
const GAME_COR_CTRL_MICROSOFT = 3;

// WC-0061: held-repeat never runs faster than 2 Hz, even when
// CONST_GAMEPAD_REPEATED is configured below this minimum.
const CONST_GAMEPAD_REPEAT_MIN_MS = 500;

class fn_Obj_padStatus {
    constructor() {
        this.p_ctrl_type = GAME_GENERIC;

        /**
         * IMPORTANT
         * THIS IS TRUE VALUES OF VIRTUAL GAMEPAD REGARDLESS OF MODE [RUD, THR, ALE, ELE]
         * Rudder starts neutral (0) and throttle low (-1) so a config with
         * no RUD mapping does not command a full yaw deflection.
         */
        this.p_unified_virtual_axis = [0, -1, 0, 0]; // Rudder, Throttle, Aileron, Elevator
        this.p_gamepad_mode_index = 0;
        /**
        * p_button_routing index represents buttons on the virtual GamePad on screen.
        * each cell value represents the source button of the Button index of 
        * the source physical GamePad.
        */
        this.p_button_routing = new Array(10).fill(0); // Preallocate and initialize
        // WC-0059: second binding page - used while the shift button is held.
        this.p_button_routing_alt = [];
        // index of the button that acts as the shift modifier, -1 = none.
        this.p_shift_button = -1;
        this.p_buttons = new Array(v_total_gampad_buttons).fill().map(() => ({
            m_pressed: false,
            m_timestamp: 0,
            m_longPress: false,
            m_lastRepeatAt: 0
        }));
        this.p_connected = false;
        this.p_vibration = false;
        this.p_channel_routing = [];
        this.p_channel_axis_reverse = new Array(10).fill(1);
        this.p_other_channel_routing = [];
        this.p_axesChanged = false;
        this.p_axesOtherChanged = false;
        // physical button count of the pad - button arrays are sized to it
        // in fn_addGamePad so D-pad and extra buttons are read too.
        this.p_button_count = v_total_gampad_buttons;
        this.p_button_type = new Array(v_total_gampad_buttons).fill('on/off'); // Initialize button types
    }
}

class CAndruavGamePad {

    constructor() {
        this.c_haveEvents = 'GamepadEvent' in window;
        this.v_lastUpdateSent = Date.now();
        this.v_controllers = {};
        this.v_animationFrameId = null; // Add a property to store the animation frame ID
        /**
         * m_channel_routing represents input source index - 
         *                  where [0] contains the index of the input axis that streams data to STICK LEFT - HORIZONTAL
         *                  where [1] contains the index of the input axis that streams data to STICK LEFT - VERTICAL
         *                  where [2] contains the index of the input axis that streams data to STICK RIGHT - HORIZONTAL
         *                  where [3] contains the index of the input axis that streams data to STICK RIGHT - HORIZONTAL
         */

        this.m_gamepad_config_index = js_localStorage.fn_getGamePadConfigIndex();

        js_eventEmitter.fn_subscribe(js_event.EE_GamePad_Config_Index_Changed, this, this.fn_gamePadConfigChanged);

        if (this.c_haveEvents) {
            window.addEventListener('gamepadconnected', (e) => this.fn_onConnect(e));
            window.addEventListener('gamepaddisconnected', (e) => this.fn_onDisconnect(e));
        } else {
            setTimeout(() => this.fn_scanGamePads(), 500);
        }

        window.addEventListener('storage', (event) => {
            if (event.key.includes('gamepad_config')) {
                js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Config_Index_Changed);
            }
        });
    }

    componentWillUnmount() {
        js_eventEmitter.fn_unsubscribe(js_event.EE_GamePad_Config_Index_Changed, this);
        if (this.v_animationFrameId) {
            window.cancelAnimationFrame(this.v_animationFrameId);
            this.v_animationFrameId = null;
        }
    }

    static getInstance() {
        if (!CAndruavGamePad.instance) {
            CAndruavGamePad.instance = new CAndruavGamePad();
        }
        return CAndruavGamePad.instance;
    }

    /**
     * Reads GamePad configurations from app storage and parses them.
     * @returns 
     */
    fn_updatePadConfig(padStatus) {
        if (!STICK_MODE_MAPPING) {
            console.error("STICK_MODE_MAPPING is not defined");
            return false;
        }

        /**
         * Based on TX mode 1,2,3,4
         * the cells into p_channel_routing changes its function.
         * for example in mode-2 mapping is [RUD, THR, ALE, ELE, AXI1, AXI2]
         * and the value of each cell represents the Axis index of the source 
         * of the gamepad.
         */
        padStatus.p_channel_routing = [];

        /**
         * p_button_routing index represents buttons on the virtual GamePad on screen.
         * each cell value represents the source button of the Button index of 
         * the source physical GamePad.
         */
        padStatus.p_button_routing = new Array(10).fill(0);
        const config = js_localStorage.fn_getGamePadConfig(this.m_gamepad_config_index);

        if (!config) return false;

        const json_config = JSON.parse(config);
        if (!json_config?.functionMappings) return false;

        const { functionMappings, mode, axisReversed, buttonsFunction, buttonTypes, buttonsFunctionAlt, shiftButton } = json_config;
        padStatus.p_gamepad_mode_index = mode - 1;
        const functions_per_mode = STICK_MODE_MAPPING[padStatus.p_gamepad_mode_index];

        padStatus.p_channel_axis_reverse = axisReversed?.length ? axisReversed : (new Array(10).fill(1));
        padStatus.p_button_routing = buttonsFunction || padStatus.p_button_routing;
        padStatus.p_button_routing = padStatus.p_button_routing.map(item => item === 'undefined' ? 0 : item);
        padStatus.p_button_type = buttonTypes || padStatus.p_button_type;
        // WC-0059: second binding page (buttonsFunctionAlt) and the shift
        // modifier index. Old configs normalize to an empty page and no
        // modifier in fn_normalizeGamePadConfig.
        padStatus.p_button_routing_alt = (Array.isArray(buttonsFunctionAlt))
            ? buttonsFunctionAlt.map(item => item === 'undefined' ? 0 : item)
            : [];
        padStatus.p_shift_button = (typeof shiftButton === 'number' && isFinite(shiftButton) && shiftButton >= 0)
            ? shiftButton : -1;

        // config arrays can be shorter than the physical pad - pad them so
        // buttons past the config length are still read (unmapped ones skip).
        const buttonCount = padStatus.p_button_count || v_total_gampad_buttons;
        while (padStatus.p_button_routing.length < buttonCount) padStatus.p_button_routing.push(0);
        while (padStatus.p_button_type.length < buttonCount) padStatus.p_button_type.push('on/off');
        while (padStatus.p_button_routing_alt.length < buttonCount) padStatus.p_button_routing_alt.push(0);

        const mappings = [
            { key: 'RUD', index: functions_per_mode.RUD },
            { key: 'THR', index: functions_per_mode.THR },
            { key: 'ALE', index: functions_per_mode.ALE },
            { key: 'ELE', index: functions_per_mode.ELE }
        ];

        const mappingKeys = new Set(mappings.map(({ key }) => key));

        mappings.forEach(({ key, index }) => {
            const mapping = functionMappings[key];
            if (mapping?.type === "axis") {
                padStatus.p_channel_routing[index] = mapping.index;
            }
        });

        padStatus.p_other_channel_routing = [];

        for (const item in functionMappings) {
            if (functionMappings[item]?.type === "axis" && !mappingKeys.has(item)) {
                padStatus.p_other_channel_routing.push({
                    key: item,
                    index: functionMappings[item].index
                });
            }
        }

        return true;
    }

    fn_gamePadConfigChanged(p_me) {
        p_me.m_gamepad_config_index = js_localStorage.fn_getGamePadConfigIndex();
        for (const index in p_me.v_controllers) {
            const padStatus = p_me.v_controllers[index];
            p_me.fn_updatePadConfig(padStatus);
        }
        js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Control_Update);
    }

    fn_getGamePad(index) {
        return !isNaN(index) ? this.v_controllers[index] : undefined;
    }

    fn_isGamePadDefined() {
        return Object.keys(this.v_controllers).length > 0;
    }

    /**
     * WC-0057: p_padIndex selects the pad to vibrate - it defaults to the
     * active gamepad so feedback reaches the pad the operator holds,
     * not always pad 0.
     */
    fn_makeVibration(p_duration, p_padIndex) {
        if (isNaN(p_duration)) return;
        p_duration = Math.min(Math.max(p_duration, 0), 2000);

        const c_index = (typeof p_padIndex === 'number' && !isNaN(p_padIndex))
            ? p_padIndex
            : js_preferences.fn_getActiveGamepadIndex();
        const pads = navigator.getGamepads();
        const gamepad = pads[c_index];

        if (!gamepad) return;

        if (gamepad.vibrationActuator) {
            gamepad.vibrationActuator.playEffect("dual-rumble", {
                startDelay: 0,
                duration: p_duration,
                weakMagnitude: 0.5,
                strongMagnitude: 0.5
            }).catch(() => { });
        } else if (gamepad.vibrate) {
            gamepad.vibrate(p_duration);
        }
    }

    fn_onConnect(e) {
        js_common.fn_console_log("Gamepad connected at index %d: %s. %d buttons, %d axes.",
            e.gamepad.index, e.gamepad.id, e.gamepad.buttons.length, e.gamepad.axes.length);
        this.fn_addGamePad(this, e.gamepad);
        js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Connected, e.gamepad);
    }

    fn_onDisconnect(e) {
        this.fn_removeGamepad(this, e.gamepad);
        js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Disconnected, e.gamepad);
    }

    fn_updateStatus() {
        this.fn_scanGamePads();
        this.v_animationFrameId = window.requestAnimationFrame(() => this.fn_updateStatus());
    }

    fn_addGamePad(me, p_gamepad) {
        const v_padStatus = new fn_Obj_padStatus();
        v_padStatus.id = p_gamepad.id;
        me.v_controllers[p_gamepad.index] = v_padStatus;
        v_padStatus.p_connected = true;
        v_padStatus.p_vibration = !!p_gamepad.vibrationActuator;

        // size the per-button state arrays to the physical pad so buttons
        // past v_total_gampad_buttons (D-pad on index 12-15, Home on 16)
        // are read instead of silently dropped.
        const buttonCount = (p_gamepad.buttons !== null && p_gamepad.buttons !== undefined)
            ? p_gamepad.buttons.length
            : v_total_gampad_buttons;
        v_padStatus.p_button_count = buttonCount;
        v_padStatus.p_buttons = new Array(buttonCount).fill().map(() => ({
            m_pressed: false,
            m_timestamp: 0,
            m_longPress: false,
            m_lastRepeatAt: 0
        }));
        v_padStatus.p_button_type = new Array(buttonCount).fill('on/off');

        me.fn_updatePadConfig(v_padStatus);

        if (!me.v_animationFrameId) {
            me.v_animationFrameId = window.requestAnimationFrame(() => me.fn_updateStatus());
        }
    }

    fn_removeGamepad(me, p_gamepad) {
        if (p_gamepad && me.v_controllers[p_gamepad.index]) {
            delete me.v_controllers[p_gamepad.index];
        }
        if (Object.keys(me.v_controllers).length === 0 && me.v_animationFrameId) {
            window.cancelAnimationFrame(this.v_animationFrameId);
            this.v_animationFrameId = null;
        }
    }

    fn_scanGamePads() {
        const c_gamepads = navigator.getGamepads?.() || navigator.webkitGetGamepads?.() || [];
        for (let i = 0, len = c_gamepads.length; i < len; i++) {
            const gamepad = c_gamepads[i];
            if (gamepad) {
                if (!(gamepad.index in this.v_controllers)) {
                    this.fn_addGamePad(this, gamepad);
                } else if (i === js_preferences.fn_getActiveGamepadIndex() && gamepad) {
                    this.fn_universalPad(gamepad);
                }
            }
        }
    }

    fn_AxesChanged() {
        const padStatus = this.v_controllers[js_preferences.fn_getActiveGamepadIndex()];
        return padStatus ? padStatus.p_axesChanged : false;
    }

    fn_AxesOthersChanged() {
        const padStatus = this.v_controllers[js_preferences.fn_getActiveGamepadIndex()];
        return padStatus ? padStatus.p_axesOtherChanged : false;
    }

    fn_universalPad(p_gamepad) {
        const c_padStatus = this.v_controllers[p_gamepad.index];
        c_padStatus.p_connected = true;

        c_padStatus.p_axesChanged = false;
        c_padStatus.p_axesOtherChanged = false;

        const c_now = Date.now();
        const channel_routing = c_padStatus.p_channel_routing;
        if (channel_routing.length === 0) return;

        const functions_per_mode = STICK_MODE_MAPPING[c_padStatus.p_gamepad_mode_index];

        if (!p_gamepad.axes || channel_routing.some(val => val === undefined)) {
            return;
        }

        const mappings = [
            { axis: STICK_LEFT_HORIZONTAL, routing: functions_per_mode.RUD },
            { axis: STICK_LEFT_VERTICAL, routing: functions_per_mode.THR },
            { axis: STICK_RIGHT_HORIZONTAL, routing: functions_per_mode.ALE },
            { axis: STICK_RIGHT_VERTICAL, routing: functions_per_mode.ELE }
        ];

        mappings.forEach(({ axis, routing }) => {
            const sourceAxisIndex = channel_routing[routing];
            if (sourceAxisIndex == null) {
                console.log('GamePad axis mapping skipped: undefined sourceAxisIndex for routing', routing);
                return;
            }
            if (sourceAxisIndex < 0 ||
                sourceAxisIndex >= p_gamepad.axes.length ||
                sourceAxisIndex >= c_padStatus.p_channel_axis_reverse.length) {
                console.log('GamePad axis mapping skipped: out-of-range sourceAxisIndex', sourceAxisIndex,
                    'axes.length=', p_gamepad.axes.length,
                    'reverse.length=', c_padStatus.p_channel_axis_reverse.length,
                    'routing=', routing);
                return;
            }

            const raw = p_gamepad.axes[sourceAxisIndex] ?? 0;
            const val = Math.max(-1, Math.min(1, raw))
                .toFixed(2) * c_padStatus.p_channel_axis_reverse[sourceAxisIndex];
            if (c_padStatus.p_unified_virtual_axis[axis] !== val) {
                c_padStatus.p_unified_virtual_axis[axis] = val;
                c_padStatus.p_axesChanged = true;
            }
        });

        c_padStatus.p_other_channel_routing.forEach((item) => {
            const index = item.index;
            if (index == null) {
                console.log('GamePad other axis mapping skipped: undefined index for item', item);
                return;
            }
            if (index < 0 ||
                index >= p_gamepad.axes.length ||
                index >= c_padStatus.p_channel_axis_reverse.length) {
                console.log('GamePad other axis mapping skipped: out-of-range index', index,
                    'axes.length=', p_gamepad.axes.length,
                    'reverse.length=', c_padStatus.p_channel_axis_reverse.length,
                    'item.key=', item.key);
                return;
            }

            const raw = p_gamepad.axes[index] ?? 0;
            const val = Math.max(-1, Math.min(1, raw))
                .toFixed(2) * c_padStatus.p_channel_axis_reverse[index];
            if (item.val !== val) {
                c_padStatus.p_axesOtherChanged = true;
                item.val = val;
            }
        });

        if (c_padStatus.p_axesChanged || c_padStatus.p_axesOtherChanged) {
            js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Axes_Updated);
            this.v_lastUpdateSent = c_now;
        }

        if (c_padStatus.p_axesOtherChanged) {
            js_gamepadAxisFunctions.fn_executeAxis();
            this.v_lastUpdateSent = c_now;
        }

        const len = p_gamepad.buttons.length;
        let button_indicies = [];
        const maxButtons = Math.min(
            len,
            c_padStatus.p_buttons.length,
            c_padStatus.p_button_routing.length,
            c_padStatus.p_button_type.length
        );

        // WC-0059: the shift modifier gives a second binding page while
        // it is held. Its state comes from the raw pad so the modifier
        // works even when the button itself has no binding.
        const shiftIndex = c_padStatus.p_shift_button;
        const shiftActive = (shiftIndex >= 0 && shiftIndex < len &&
            p_gamepad.buttons[shiftIndex] !== null && p_gamepad.buttons[shiftIndex] !== undefined &&
            p_gamepad.buttons[shiftIndex].pressed === true);

        for (let i = 0; i < maxButtons; ++i) {
            const page1 = c_padStatus.p_button_routing[i];
            // the shift button itself always uses page 1 - its second
            // page entry is ignored.
            const page2 = (i !== shiftIndex && c_padStatus.p_button_routing_alt !== undefined)
                ? c_padStatus.p_button_routing_alt[i]
                : null;
            if (!page1 && !page2) continue; // skip unmapped button.
            const c_pressed = p_gamepad.buttons[i].pressed;
            const button = c_padStatus.p_buttons[i];
            const buttonType = c_padStatus.p_button_type[i] || 'on/off';
            // while shift is held a button with a second-page binding
            // uses it; an empty second page falls back to page 1.
            button.m_assigned_function = (shiftActive && page2) ? page2 : page1;

            if (buttonType === v_gamepad_button_types[0]) {
                // toggle: Toggles state on each press
                if (c_pressed && !button.m_lastPressed) {
                    button.m_pressed = !button.m_pressed; // Toggle state
                    button.m_timestamp = c_now;
                    button.m_longPress = false;
                    button_indicies.push(i);
                    js_common.fn_console_log(`Button ${i} toggled to ${button.m_pressed ? 'on' : 'off'}`);
                }
            } else if (buttonType === v_gamepad_button_types[1]) {
                // press: On when pressed, off when released
                if (button.m_pressed !== c_pressed) {
                    button.m_pressed = c_pressed;
                    button.m_timestamp = c_now;
                    button.m_longPress = false; // No long press for press
                    button_indicies.push(i);
                    js_common.fn_console_log(`Button ${i} ${c_pressed ? 'pressed' : 'released'}`);
                }
            } else if (buttonType === v_gamepad_button_types[2]) {
                // long on/off: Toggles state only after a long press
                if (c_pressed && !button.m_lastPressed) {
                    button.m_timestamp = c_now; // Start timing the press
                    button.m_longPress = false;
                } else if (c_pressed && !button.m_longPress && (c_now - button.m_timestamp) > js_andruavMessages.CONST_GAMEPAD_LONG_PRESS) {
                    button.m_pressed = !button.m_pressed; // Toggle state on long press
                    button.m_longPress = true;
                    button_indicies.push(i);
                    js_common.fn_console_log(`Button ${i} long press toggled to ${button.m_pressed ? 'on' : 'off'}`);
                }
            } else if (buttonType === v_gamepad_button_types[3]) {
                // repeat: press edge on down, release edge on up, and a
                // press edge every CONST_GAMEPAD_REPEATED ms while held.
                const c_repeat_period = Math.max(CONST_GAMEPAD_REPEAT_MIN_MS, js_andruavMessages.CONST_GAMEPAD_REPEATED);
                if (c_pressed && !button.m_lastPressed) {
                    button.m_pressed = true;
                    button.m_timestamp = c_now;
                    button.m_longPress = false;
                    button.m_lastRepeatAt = c_now;
                    button_indicies.push(i);
                    js_common.fn_console_log(`Button ${i} repeat pressed`);
                } else if (c_pressed && (c_now - (button.m_lastRepeatAt || 0)) >= c_repeat_period) {
                    button.m_lastRepeatAt = c_now;
                    button_indicies.push(i);
                    js_common.fn_console_log(`Button ${i} repeat fired`);
                } else if (!c_pressed && button.m_lastPressed) {
                    button.m_pressed = false;
                    button.m_timestamp = c_now;
                    button.m_longPress = false;
                    button.m_lastRepeatAt = 0;
                    button_indicies.push(i);
                    js_common.fn_console_log(`Button ${i} repeat released`);
                }
            }

            button.m_lastPressed = c_pressed; // Store current press state for next iteration
        }

        if (button_indicies.length > 0) {
            js_eventEmitter.fn_dispatch(js_event.EE_GamePad_Button_Updated, {
                p_buttonIndex: button_indicies,
                p_buttons: c_padStatus.p_buttons
            });
        }
    }
}
Object.seal(CAndruavGamePad.prototype);
export const js_andruav_gamepad = CAndruavGamePad.getInstance();