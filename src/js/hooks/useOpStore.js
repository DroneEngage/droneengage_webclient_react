import { useSyncExternalStore, useCallback, useRef } from 'react';
import { js_opStore } from '../core/mission/workspace/opStore';

/**
 * TASK-P6-01 — reactively reads a slice of the operation store and
 * re-renders the calling component only when the store snapshot changed
 * — the useSyncExternalStore pattern of useUnitField applied to the
 * op store (decision U1: one model, many views).
 *
 * p_selector picks the slice (default: the whole state object, a stable
 * reference between dispatches). The selected value is cached against
 * the state it was derived from, so a selector may return a fresh object
 * without breaking useSyncExternalStore's getSnapshot-identity rule.
 *
 * @param {(state: object) => *} [p_selector] - OpStoreState -> slice
 * @returns {*} the selected slice
 */
export function useOpStore(p_selector) {
    const c_selRef = useRef(p_selector);
    c_selRef.current = (typeof p_selector === 'function') ? p_selector : (s) => s;
    const c_cacheRef = useRef({ state: undefined, selected: undefined });

    const fn_subscribe = useCallback(
        (p_onChange) => js_opStore.fn_subscribe(p_onChange),
        []
    );
    const fn_getSnapshot = useCallback(() => {
        const c_state = js_opStore.fn_getSnapshot();
        if (c_cacheRef.current.state === c_state) return c_cacheRef.current.selected;
        const c_selected = c_selRef.current(c_state);
        c_cacheRef.current = { state: c_state, selected: c_selected };
        return c_selected;
    }, []);
    return useSyncExternalStore(fn_subscribe, fn_getSnapshot);
}
