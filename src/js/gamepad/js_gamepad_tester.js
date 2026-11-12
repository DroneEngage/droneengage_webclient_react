import $ from 'jquery';
import * as js_siteConfig from '../config/js_siteConfig.js'
import { js_gamepadActionRegistry } from './js_gamepad_action_registry.js';
import { STICK_MODE_RUD, STICK_MODE_THR, STICK_MODE_ALE, STICK_MODE_ELE } from '../config/gamepadMap.js';

export function fn_on_ready() {

	$(function () {
		$('head').append('<link href="/images/de/favicon.ico" rel="shortcut icon" type="image/x-icon" />');
		$(document).prop('title', js_siteConfig.CONST_TITLE);
	});
}

/**
 * WC-0058 - bind-by-press helper: returns the indexes whose pressed
 * state rose between two button-state snapshots, or [] when nothing
 * changed. p_prev/p_curr are arrays of {pressed} like GamepadButton.
 */
export function fn_risingEdges(p_prev, p_curr) {
    const v_edges = [];
    if (!Array.isArray(p_curr)) return v_edges;
    for (let i = 0; i < p_curr.length; ++i) {
        const c_now = (p_curr[i] !== null && p_curr[i] !== undefined) ? p_curr[i].pressed === true : false;
        const c_was = (Array.isArray(p_prev) && p_prev[i] !== null && p_prev[i] !== undefined)
            ? p_prev[i].pressed === true : false;
        if (c_now === true && c_was === false) v_edges.push(i);
    }
    return v_edges;
}

const C_STICK_FUNCTIONS = [STICK_MODE_RUD, STICK_MODE_THR, STICK_MODE_ALE, STICK_MODE_ELE];

/**
 * WC-0058 - conflict warnings for one config object. Returns an array
 * of human-readable strings; empty means no conflicts. Checks:
 *  - one action bound to more than one button (both pages count)
 *  - a dangerous action on a button whose type is not 'long on/off'
 *  - one physical axis used both as a stick and as another axis
 */
export function fn_computeConflicts(p_config) {
    const v_conflicts = [];
    if (p_config === null || typeof p_config !== 'object') return v_conflicts;

    // collect every binding: page 1 + page 2
    const v_byAction = new Map(); // actionId -> [indexes]
    const v_pages = [
        { key: 'buttonsFunction', page: 1 },
        { key: 'buttonsFunctionAlt', page: 2 },
    ];
    v_pages.forEach(({ key, page }) => {
        const v_bindings = p_config[key];
        if (!Array.isArray(v_bindings)) return;
        v_bindings.forEach((p_binding, i) => {
            if (p_binding === null || typeof p_binding !== 'object' ||
                typeof p_binding.actionId !== 'string') return;
            const v_entry = v_byAction.get(p_binding.actionId) || [];
            v_entry.push({ index: i, page: page });
            v_byAction.set(p_binding.actionId, v_entry);
        });
    });

    v_byAction.forEach((v_entries, v_actionId) => {
        const v_indexes = new Set(v_entries.map((e) => e.index));
        if (v_indexes.size > 1) {
            v_conflicts.push(`action '${v_actionId}' is bound to ${v_indexes.size} buttons`);
        }
        const v_action = js_gamepadActionRegistry.fn_getAction(v_actionId);
        if (v_action !== undefined && v_action.safetyClass === 'dangerous') {
            v_entries.forEach(({ index, page }) => {
                const v_types = p_config.buttonTypes || [];
                if (v_types[index] !== 'long on/off') {
                    v_conflicts.push(
                        `dangerous action '${v_actionId}' on button ${index} (page ${page}) has no long-press type`);
                }
            });
        }
    });

    // axis conflicts: a source axis index used as a stick function and
    // also mapped as another axis
    const v_mappings = p_config.functionMappings;
    if (v_mappings !== null && typeof v_mappings === 'object') {
        const v_stickAxes = new Set();
        const v_otherAxes = new Set();
        Object.keys(v_mappings).forEach((v_key) => {
            const v_mapping = v_mappings[v_key];
            if (v_mapping === null || typeof v_mapping !== 'object' ||
                v_mapping.type !== 'axis' || typeof v_mapping.index !== 'number') return;
            if (C_STICK_FUNCTIONS.indexOf(v_key) !== -1) {
                v_stickAxes.add(v_mapping.index);
            } else {
                v_otherAxes.add(v_mapping.index);
            }
        });
        v_stickAxes.forEach((v_axis) => {
            if (v_otherAxes.has(v_axis)) {
                v_conflicts.push(`axis ${v_axis} is used as a stick and as another axis`);
            }
        });
    }

    return v_conflicts;
}