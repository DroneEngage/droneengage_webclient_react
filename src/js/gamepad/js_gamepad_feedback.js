import * as js_session from '../state/session.js';
import * as js_preferences from '../state/preferences.js';
import { subscribeUnitField } from '../store/unitStore.js';

const C_TOAST_TTL_MS = 3500;
// a vehicle has 2 s to confirm a button action before it counts as a
// failure - matches the manual-check window in the task.
const C_ACK_TIMEOUT_MS = 2000;

function fn_getFieldValue(p_unit, p_fieldPath) {
    if (p_unit === null || p_unit === undefined) return undefined;
    return p_fieldPath.split('.').reduce(
        (obj, key) => (obj === null || obj === undefined ? obj : obj[key]), p_unit);
}

/**
 * WC-0057 - gamepad action feedback: toasts plus pad vibration.
 *
 *  - fn_actionFired runs on every executed action edge: one toast with
 *    the action label and the target unit name, a short vibration, and
 *    - when the action declares ackField/ackValue - an ack watcher that
 *    confirms on the telemetry field or reports a failure after 2 s.
 *  - fn_releaseNote runs on a release edge when the action declares a
 *    releaseNote (for example ARM, which never disarms).
 *  - toasts live in a small store; ClssGamePadToasts renders them.
 */
class CGamePadFeedback {
    constructor() {
        this.m_toasts = [];
        this.m_nextToastId = 1;
        this.m_listeners = new Set();
        // one live ack watcher per unit+action - a newer press replaces
        // the older watcher.
        this.m_ackWatchers = new Map();
    }

    fn_subscribe(p_listener) {
        this.m_listeners.add(p_listener);
        return () => this.m_listeners.delete(p_listener);
    }

    fn_getToasts() {
        return this.m_toasts.slice();
    }

    fn_pushToast(p_text, p_kind) {
        const c_toast = {
            id: this.m_nextToastId++,
            text: p_text,
            kind: (p_kind === 'ok' || p_kind === 'error') ? p_kind : 'info',
        };
        this.m_toasts.push(c_toast);
        this.#fn_notify();
        setTimeout(() => this.fn_dismissToast(c_toast.id), C_TOAST_TTL_MS);
        return c_toast.id;
    }

    fn_dismissToast(p_id) {
        const c_index = this.m_toasts.findIndex((t) => t.id === p_id);
        if (c_index === -1) return;
        this.m_toasts.splice(c_index, 1);
        this.#fn_notify();
    }

    #fn_notify() {
        this.m_listeners.forEach((fn) => fn());
    }

    /**
     * Short vibration on the active pad. p_pattern selects the rhythm:
     * 'ack' is a single medium pulse, 'fail' is a longer double pulse.
     */
    fn_vibrate(p_pattern) {
        try {
            const c_gpads = (typeof navigator !== 'undefined' && navigator.getGamepads)
                ? navigator.getGamepads() : [];
            const c_index = js_preferences.fn_getActiveGamepadIndex();
            const c_pad = (c_gpads !== null && c_gpads !== undefined) ? c_gpads[c_index] : null;
            if (c_pad === null || c_pad === undefined) return;
            const c_actuator = c_pad.vibrationActuator;
            if (c_actuator !== null && c_actuator !== undefined &&
                typeof c_actuator.playEffect === 'function') {
                if (p_pattern === 'fail') {
                    c_actuator.playEffect('dual-rumble', {
                        startDelay: 0, duration: 120, weakMagnitude: 0.8, strongMagnitude: 0.8,
                    }).catch(() => {});
                    c_actuator.playEffect('dual-rumble', {
                        startDelay: 220, duration: 120, weakMagnitude: 0.8, strongMagnitude: 0.8,
                    }).catch(() => {});
                } else {
                    c_actuator.playEffect('dual-rumble', {
                        startDelay: 0, duration: 80, weakMagnitude: 0.5, strongMagnitude: 0.5,
                    }).catch(() => {});
                }
            } else if (typeof c_pad.vibrate === 'function') {
                c_pad.vibrate(p_pattern === 'fail' ? 240 : 80);
            }
        } catch (error) {
            // vibration is best-effort - never break the button path
        }
    }

    fn_unitName(p_unit) {
        if (p_unit === null || p_unit === undefined) return '';
        return (typeof p_unit.m_unitName === 'string' && p_unit.m_unitName !== '')
            ? p_unit.m_unitName
            : (typeof p_unit.getPartyID === 'function' ? p_unit.getPartyID() : '');
    }

    /**
     * Feedback for an action that just executed. p_action is the registry
     * entry, p_unit the resolved target.
     */
    fn_actionFired(p_action, p_unit) {
        if (p_action === null || p_action === undefined) return;
        const c_unitName = this.fn_unitName(p_unit);
        this.fn_pushToast(`${p_action.label} → ${c_unitName}`, 'info');
        this.fn_vibrate('ack');

        if (typeof p_action.ackField === 'string' && p_action.ackField !== '') {
            this.fn_watchAck(p_unit, p_action);
        }
    }

    /**
     * Toast for a release edge that does nothing - for example the second
     * press of an ARM on/off button, which never disarms.
     */
    fn_releaseNote(p_action) {
        if (p_action === null || p_action === undefined) return;
        if (typeof p_action.releaseNote !== 'string' || p_action.releaseNote === '') return;
        this.fn_pushToast(p_action.releaseNote, 'info');
    }

    /**
     * Watches the action's ackField on the target unit. A matching value
     * confirms the action; 2 s without it reports a failure.
     */
    fn_watchAck(p_unit, p_action) {
        if (p_unit === null || p_unit === undefined ||
            typeof p_unit.getPartyID !== 'function') return;
        const c_party = p_unit.getPartyID();
        const c_key = c_party + ':' + p_action.id;

        // a newer press on the same action+unit replaces the old watcher
        const c_old = this.m_ackWatchers.get(c_key);
        if (c_old !== undefined) {
            c_old.unsubscribe();
            clearTimeout(c_old.timer);
        }

        const c_watcher = { unsubscribe: () => {}, timer: null };
        const c_finish = (p_ok) => {
            if (this.m_ackWatchers.get(c_key) !== c_watcher) return;
            this.m_ackWatchers.delete(c_key);
            c_watcher.unsubscribe();
            clearTimeout(c_watcher.timer);
            const c_unitName = this.fn_unitName(p_unit);
            if (p_ok === true) {
                this.fn_pushToast(`${p_action.label} confirmed on ${c_unitName}`, 'ok');
                this.fn_vibrate('ack');
            } else {
                this.fn_pushToast(`${p_action.label} failed on ${c_unitName}`, 'error');
                this.fn_vibrate('fail');
            }
        };

        // already there? (for example the mode was already active)
        if (fn_getFieldValue(p_unit, p_action.ackField) === p_action.ackValue) {
            c_finish(true);
            return;
        }

        c_watcher.unsubscribe = subscribeUnitField(c_party, p_action.ackField, () => {
            const c_list = js_session.fn_getAndruavUnitList();
            const c_unit = (c_list !== null && c_list !== undefined &&
                typeof c_list.fn_getUnit === 'function') ? c_list.fn_getUnit(c_party) : p_unit;
            if (fn_getFieldValue(c_unit, p_action.ackField) === p_action.ackValue) {
                c_finish(true);
            }
        });
        c_watcher.timer = setTimeout(() => c_finish(false), C_ACK_TIMEOUT_MS);
        this.m_ackWatchers.set(c_key, c_watcher);
    }
}

export const js_gamepadFeedback = new CGamePadFeedback();
