import { useSyncExternalStore, useCallback } from 'react';
import { js_replayStore } from '../fleet/js_replayStore.js';
import { js_replayCollect } from '../fleet/js_replayCollect.js';

/**
 * TASK-P6-08 — useReplayStore: the useSyncExternalStore subscription
 * for the replay playback engine (cursor, play state, speed, picked
 * run — the snapshot bumps on every 250 ms tick while playing) and for
 * the collection orchestrator (per-unit journal states, cloud
 * listings).
 */

/** @returns {{v: number}} the playback store's version token */
export function useReplayStore() {
    const fn_subscribe = useCallback(
        (p_onChange) => js_replayStore.fn_subscribe(p_onChange),
        []
    );
    const fn_getSnapshot = useCallback(
        () => js_replayStore.fn_getSnapshot(),
        []
    );
    return useSyncExternalStore(fn_subscribe, fn_getSnapshot);
}

/** @returns {{v: number}} the collector's version token */
export function useReplayCollect() {
    const fn_subscribe = useCallback(
        (p_onChange) => js_replayCollect.fn_subscribe(p_onChange),
        []
    );
    const fn_getSnapshot = useCallback(
        () => js_replayCollect.fn_getSnapshot(),
        []
    );
    return useSyncExternalStore(fn_subscribe, fn_getSnapshot);
}
