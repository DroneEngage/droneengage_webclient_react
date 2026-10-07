/**
 * TASK-P4F-06 — fn_launchAlerts: the pure launch-grant alert selector
 * for the run view.
 *
 * Compares each unit's previous normalized launch view against the new
 * one and returns the alerts the impure layer should raise (speak +
 * banner text):
 *   - 'launched' — an unattended launch happened: uses_left decreased,
 *     or the grant went valid -> used.
 *   - 'refused'  — a grant's checks failed: last_refusal changed to a
 *     new non-empty summary (the unit also raised a live approval, which
 *     arrives through the existing queue on its own).
 *
 * Pure: no timers, no sockets. The caller owns the prev map.
 */

import type { LaunchStatusView } from '../deploy/launchAuth';

export interface LaunchAlert {
    party: string;
    kind: 'launched' | 'refused';
    /** refusal summary for 'refused'; grant id for 'launched' when known. */
    detail?: string;
}

/**
 * Diff two per-party launch snapshots (`p_prev` / `p_next` map party ->
 * LaunchStatusView|null). A party absent from `p_next` is ignored (the
 * unit left the run — not a launch alert). First sighting of a unit
 * never alerts (no baseline to compare against).
 */
export function fn_launchAlerts(
    p_prev: ReadonlyMap<string, LaunchStatusView | null>,
    p_next: ReadonlyMap<string, LaunchStatusView | null>,
): LaunchAlert[] {
    const out: LaunchAlert[] = [];
    for (const [party, next] of p_next) {
        const prev = p_prev.get(party);
        if (prev === undefined || next === null || next === undefined) continue;

        // launched: a counted use went down, or the state folded valid->used
        const c_usesDropped = typeof prev?.usesLeft === 'number'
            && typeof next.usesLeft === 'number'
            && next.usesLeft < prev.usesLeft;
        const c_foldedUsed = prev?.st === 'valid' && next.st === 'used';
        if (c_usesDropped === true || c_foldedUsed === true) {
            out.push({ party, kind: 'launched', detail: next.id });
        }

        // refused: a new refusal summary arrived
        if (typeof next.lastRefusal === 'string' && next.lastRefusal !== ''
            && next.lastRefusal !== prev?.lastRefusal) {
            out.push({ party, kind: 'refused', detail: next.lastRefusal });
        }
    }
    return out;
}
