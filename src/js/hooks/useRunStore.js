import { useSyncExternalStore, useCallback } from 'react';
import { js_runStore } from '../fleet/js_runStore.js';
import { js_runJournal } from '../fleet/js_runJournal.js';

/**
 * TASK-P6-06 — useRunStore: the useSyncExternalStore subscription for
 * the live run store (same contract as useOpStore/useUnitField). The
 * store flushes at most 5/s (RUN_FLUSH_MS); the snapshot identity bumps
 * once per flush. Callers then read js_runStore.fn_run(...)/fn_runs() —
 * the returned records are the pure core/mission/run view model.
 *
 * @returns {{v: number}} the store's version token
 */
export function useRunStore() {
    const fn_subscribe = useCallback(
        (p_onChange) => js_runStore.fn_subscribe(p_onChange),
        []
    );
    const fn_getSnapshot = useCallback(
        () => js_runStore.fn_getSnapshot(),
        []
    );
    return useSyncExternalStore(fn_subscribe, fn_getSnapshot);
}

/**
 * The same subscription for the 1088 journal cache — a timeline hover
 * re-renders when the paged download advances.
 */
export function useRunJournal() {
    const fn_subscribe = useCallback(
        (p_onChange) => js_runJournal.fn_subscribe(p_onChange),
        []
    );
    const fn_getSnapshot = useCallback(
        () => js_runJournal.fn_getSnapshot(),
        []
    );
    return useSyncExternalStore(fn_subscribe, fn_getSnapshot);
}
