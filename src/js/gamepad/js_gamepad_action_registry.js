/**
 * WC-0055 / TASK-43 — gamepad action registry.
 *
 * Data-driven replacement for the hardcoded m_buttonActions table that
 * lived in js_gamepad_button_functions.js. Each entry describes one
 * unit action:
 *
 *   {
 *     id:            stable action id stored in button configs
 *     label:         short display name (tester, widget tooltip)
 *     category:      grouping for pickers ('flight', 'tracking', 'servo')
 *     paramsSchema:  {paramName: {type, required, default, label}} - empty
 *                    when the action takes no parameters
 *     safetyClass:   'normal' | 'dangerous' - a dangerous action runs only
 *                    on a long-press edge
 *     execute:       (unit, params, edge) => void
 *                    edge is 'press', 'release' or 'long'
 *   }
 *
 * The registry holds no gamepad-only types so keyboard bindings can use
 * it later. Button configs store {actionId, params} objects; configs
 * saved by older versions hold plain function-name strings - the
 * fn_normalize* helpers map them to the new ids at load time.
 */

import * as js_andruavUnit from '../model/js_andruavUnit.js'
import * as js_session from '../state/session.js';

// WC-0056: js_operatorActions and js_runStore pull in the Andruav
// facade and the gamepad singleton - importing them at module load
// would create a cycle through js_localStorage (which imports this
// registry for config normalization). They are required lazily inside
// the mission actions, at button-press time.
function fn_operatorActions() {
    return require('../fleet/js_operatorActions.js').js_operatorActions;
}
function fn_runStore() {
    return require('../fleet/js_runStore.js').js_runStore;
}

export const GAMEPAD_ACTION_EDGE_PRESS = 'press';
export const GAMEPAD_ACTION_EDGE_RELEASE = 'release';
export const GAMEPAD_ACTION_EDGE_LONG = 'long';

const C_CATEGORY_FLIGHT = 'flight';
const C_CATEGORY_TRACKING = 'tracking';
const C_CATEGORY_SERVO = 'servo';
const C_CATEGORY_MISSION = 'mission';

// legacy function-name strings (pre-WC-0055 configs) -> action id.
// All current ids are the lowercased legacy names; the map stays
// explicit so a future rename keeps old configs working.
const LEGACY_ACTION_IDS = {
    'arm': 'arm',
    'rtl': 'rtl',
    'land': 'land',
    'auto': 'auto',
    'brake': 'brake',
    'guided': 'guided',
    'loiter': 'loiter',
    'tgt': 'tgt',
};

class CGamePadActionRegistry {
    constructor() {
        this.m_actions = new Map();
        for (let i = 9; i <= 16; ++i) {
            LEGACY_ACTION_IDS['srv' + i] = 'srv' + i;
        }
        this.#fn_registerBuiltins();
    }

    #fn_flightModeAction(p_mode) {
        return {
            // WC-0057: the flight-mode telemetry field confirms the change.
            ackField: 'm_flightMode',
            ackValue: p_mode,
            execute: (unit, params, edge) => {
                if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                js_session.fn_getAndruavFacade().API_do_FlightMode(unit, p_mode);
            }
        };
    }

    #fn_registerBuiltins() {
        const v_builtins = [
            {
                id: 'arm',
                label: 'ARM',
                category: C_CATEGORY_FLIGHT,
                paramsSchema: {},
                safetyClass: 'normal',
                // WC-0057: AR telemetry confirms the arm; a release edge
                // (the second press of an on/off button) does nothing.
                ackField: 'm_isArmed',
                ackValue: true,
                releaseNote: 'ARM does not disarm',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                    js_session.fn_getAndruavFacade().API_do_Arm(unit, true, false);
                }
            },
            {
                id: 'rtl',
                label: 'RTL',
                category: C_CATEGORY_FLIGHT,
                paramsSchema: {},
                safetyClass: 'normal',
                ...this.#fn_flightModeAction(js_andruavUnit.CONST_FLIGHT_CONTROL_RTL)
            },
            {
                id: 'land',
                label: 'Land',
                category: C_CATEGORY_FLIGHT,
                paramsSchema: {},
                safetyClass: 'normal',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                    js_session.fn_getAndruavFacade().API_do_Land(unit);
                }
            },
            {
                id: 'auto',
                label: 'Auto',
                category: C_CATEGORY_FLIGHT,
                paramsSchema: {},
                safetyClass: 'normal',
                ...this.#fn_flightModeAction(js_andruavUnit.CONST_FLIGHT_CONTROL_AUTO)
            },
            {
                id: 'brake',
                label: 'Brake',
                category: C_CATEGORY_FLIGHT,
                paramsSchema: {},
                safetyClass: 'normal',
                ...this.#fn_flightModeAction(js_andruavUnit.CONST_FLIGHT_CONTROL_BRAKE)
            },
            {
                id: 'guided',
                label: 'Guided',
                category: C_CATEGORY_FLIGHT,
                paramsSchema: {},
                safetyClass: 'normal',
                ...this.#fn_flightModeAction(js_andruavUnit.CONST_FLIGHT_CONTROL_GUIDED)
            },
            {
                id: 'loiter',
                label: 'Loiter',
                category: C_CATEGORY_FLIGHT,
                paramsSchema: {},
                safetyClass: 'normal',
                ...this.#fn_flightModeAction(js_andruavUnit.CONST_FLIGHT_CONTROL_LOITER)
            },
            {
                id: 'tgt',
                label: 'TGT',
                category: C_CATEGORY_TRACKING,
                paramsSchema: {},
                safetyClass: 'normal',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                    // center of the normalized video frame, same 0.05
                    // radius scale as a video click; fire once on press.
                    js_session.fn_getAndruavFacade().API_SendTrackPoint(unit, 0.5, 0.5, 0.05);
                }
            },
            {
                id: 'fire_event',
                label: 'Fire Event',
                category: C_CATEGORY_MISSION,
                paramsSchema: {
                    event: { type: 'string', required: true, label: 'Event name' },
                    payload: { type: 'object', label: 'Payload' },
                },
                safetyClass: 'normal',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                    const v_run = CGamePadActionRegistry.fn_resolveRun(unit);
                    if (v_run === null) return;
                    fn_operatorActions().fn_fireEvent(
                        v_run,
                        (params !== null && typeof params.event === 'string') ? params.event : '',
                        (params !== null && typeof params.payload === 'object') ? params.payload : {},
                        unit.getPartyID());
                }
            },
            {
                id: 'pause',
                label: 'Pause',
                category: C_CATEGORY_MISSION,
                paramsSchema: {},
                safetyClass: 'normal',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                    const v_run = CGamePadActionRegistry.fn_resolveRun(unit);
                    if (v_run === null) return;
                    fn_operatorActions().fn_pause(unit.getPartyID(), v_run);
                }
            },
            {
                id: 'hold',
                label: 'Hold',
                category: C_CATEGORY_MISSION,
                paramsSchema: {},
                safetyClass: 'normal',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                    const v_run = CGamePadActionRegistry.fn_resolveRun(unit);
                    if (v_run === null) return;
                    fn_operatorActions().fn_hold(unit.getPartyID(), v_run);
                }
            },
            {
                id: 'resume',
                label: 'Resume',
                category: C_CATEGORY_MISSION,
                paramsSchema: {},
                safetyClass: 'normal',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                    const v_run = CGamePadActionRegistry.fn_resolveRun(unit);
                    if (v_run === null) return;
                    fn_operatorActions().fn_resume(unit.getPartyID(), v_run);
                }
            },
            {
                id: 'end_mission',
                label: 'End Mission',
                category: C_CATEGORY_MISSION,
                paramsSchema: {},
                safetyClass: 'dangerous',
                execute: (unit, params, edge) => {
                    if (edge !== GAMEPAD_ACTION_EDGE_LONG) return;
                    const v_run = CGamePadActionRegistry.fn_resolveRun(unit);
                    if (v_run === null) return;
                    fn_operatorActions().fn_endMission(unit.getPartyID(), v_run);
                }
            },
            {
                id: 'next_waypoint',
                label: 'Next Waypoint',
                category: C_CATEGORY_MISSION,
                paramsSchema: {},
                safetyClass: 'normal',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) return;
                    const v_run = CGamePadActionRegistry.fn_resolveRun(unit);
                    if (v_run === null) return;
                    // journals an OPERATOR line through fn_svAction; the
                    // supervisor answers with its own result or refusal.
                    fn_operatorActions().fn_svAction(
                        unit.getPartyID(), v_run, 'next_waypoint', {},
                        'next_waypoint');
                }
            },
        ];

        for (let i = 9; i <= 16; ++i) {
            const v_channel = i.toString();
            v_builtins.push({
                id: 'srv' + i,
                label: 'SRV' + i,
                category: C_CATEGORY_SERVO,
                paramsSchema: {},
                safetyClass: 'normal',
                execute: (unit, params, edge) => {
                    if (edge === GAMEPAD_ACTION_EDGE_RELEASE) {
                        js_session.fn_getAndruavFacade().API_do_ServoChannel(unit, v_channel, 0);
                    } else {
                        js_session.fn_getAndruavFacade().API_do_ServoChannel(unit, v_channel, 9999);
                    }
                }
            });
        }

        v_builtins.forEach((p_action) => this.fn_registerAction(p_action));
    }

    /**
     * Registers an action. Later registrations with the same id replace
     * the earlier entry - used by tests and by future action packs.
     */
    fn_registerAction(p_action) {
        if (p_action === null || p_action === undefined) return;
        if (typeof p_action.id !== 'string' || p_action.id.length === 0) return;
        if (typeof p_action.execute !== 'function') return;
        this.m_actions.set(p_action.id, p_action);
    }

    fn_getAction(p_id) {
        if (typeof p_id !== 'string') return undefined;
        return this.m_actions.get(p_id);
    }

    fn_getActions() {
        return Array.from(this.m_actions.values());
    }

    /**
     * Resolves the run a unit's button actions journal to: the run the
     * party last announced, else the newest active run. Null when no
     * run is known - mission actions then do nothing.
     */
    static fn_resolveRun(p_unit) {
        if (p_unit === null || p_unit === undefined ||
            typeof p_unit.getPartyID !== 'function') return null;
        const v_party = p_unit.getPartyID();
        const v_run = fn_runStore().fn_runOfParty(v_party) ?? fn_runStore().fn_activeRun();
        return (typeof v_run === 'string' && v_run !== '') ? v_run : null;
    }

    /**
     * Resolves a stored function name to a registry action id.
     * Accepts current ids and legacy names, case-insensitive.
     * Returns null when nothing matches.
     */
    fn_normalizeActionId(p_name) {
        if (typeof p_name !== 'string') return null;
        const v_name = p_name.trim();
        if (v_name.length === 0) return null;
        if (this.m_actions.has(v_name)) return v_name;
        const v_lower = v_name.toLowerCase();
        if (this.m_actions.has(v_lower)) return v_lower;
        const v_legacy = LEGACY_ACTION_IDS[v_lower];
        if (v_legacy !== undefined && this.m_actions.has(v_legacy)) return v_legacy;
        return null;
    }

    /**
     * Builds the {actionId, params} object a button config stores.
     */
    fn_makeButtonBinding(p_actionId, p_params) {
        return {
            actionId: p_actionId,
            params: (p_params !== null && typeof p_params === 'object') ? p_params : {}
        };
    }

    /**
     * Normalizes one buttonsFunction entry to a binding object or null.
     * Accepts the new {actionId, params} shape, legacy function-name
     * strings and empty values.
     */
    fn_normalizeButtonBinding(p_entry) {
        if (p_entry === null || p_entry === undefined) return null;
        if (typeof p_entry === 'string') {
            if (p_entry === 'undefined' || p_entry.length === 0) return null;
            const v_actionId = this.fn_normalizeActionId(p_entry);
            return v_actionId === null ? null : this.fn_makeButtonBinding(v_actionId, {});
        }
        if (typeof p_entry === 'object') {
            const v_actionId = (typeof p_entry.actionId === 'string')
                ? this.fn_normalizeActionId(p_entry.actionId)
                : null;
            if (v_actionId === null) return null;
            return this.fn_makeButtonBinding(v_actionId, p_entry.params);
        }
        return null;
    }

    /**
     * Normalizes a parsed gamepad config object to the WC-0055 format:
     * buttonsFunction entries become {actionId, params} | null and
     * functionMappings button keys become action ids. Axis entries and
     * all other fields pass through untouched. Returns the input
     * unchanged when it is not a plain object.
     */
    fn_normalizeGamePadConfig(p_config) {
        if (p_config === null || typeof p_config !== 'object' || Array.isArray(p_config)) {
            return p_config;
        }
        const c_config = { ...p_config };

        if (Array.isArray(c_config.buttonsFunction)) {
            c_config.buttonsFunction = c_config.buttonsFunction.map(
                (p_entry) => this.fn_normalizeButtonBinding(p_entry));
        }

        // WC-0059: the second binding page normalizes like page 1; old
        // configs get an empty page. shiftButton is the modifier index
        // or null.
        c_config.buttonsFunctionAlt = Array.isArray(c_config.buttonsFunctionAlt)
            ? c_config.buttonsFunctionAlt.map(
                (p_entry) => this.fn_normalizeButtonBinding(p_entry))
            : [];
        c_config.shiftButton = (typeof c_config.shiftButton === 'number' &&
            isFinite(c_config.shiftButton) && c_config.shiftButton >= 0)
            ? c_config.shiftButton : null;

        if (c_config.functionMappings !== null && typeof c_config.functionMappings === 'object') {
            const c_mappings = {};
            for (const v_key of Object.keys(c_config.functionMappings)) {
                const v_mapping = c_config.functionMappings[v_key];
                if (v_mapping !== null && typeof v_mapping === 'object' && v_mapping.type === 'button') {
                    const v_actionId = this.fn_normalizeActionId(v_key);
                    if (v_actionId !== null) {
                        c_mappings[v_actionId] = v_mapping;
                    }
                } else {
                    c_mappings[v_key] = v_mapping;
                }
            }
            c_config.functionMappings = c_mappings;
        }

        // old configs can carry button bindings only in functionMappings -
        // rebuild buttonsFunction from them when the array is absent.
        if (!Array.isArray(c_config.buttonsFunction) || c_config.buttonsFunction.length === 0) {
            const c_bindings = [];
            const c_mappings = c_config.functionMappings;
            if (c_mappings !== null && typeof c_mappings === 'object') {
                for (const v_key of Object.keys(c_mappings)) {
                    const v_mapping = c_mappings[v_key];
                    if (v_mapping !== null && typeof v_mapping === 'object'
                        && v_mapping.type === 'button' && typeof v_mapping.index === 'number') {
                        while (c_bindings.length <= v_mapping.index) c_bindings.push(null);
                        c_bindings[v_mapping.index] = this.fn_makeButtonBinding(v_key, {});
                    }
                }
            }
            if (c_bindings.length > 0) c_config.buttonsFunction = c_bindings;
        }

        return c_config;
    }
}

Object.seal(CGamePadActionRegistry.prototype);
export const js_gamepadActionRegistry = new CGamePadActionRegistry();
