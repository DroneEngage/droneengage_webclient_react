/**
 * P4A-11 — fleetOpStatus: the operation phase / end vote for the GCS.
 *
 * Pure majority bookkeeping over the fleet roster (1092) plus the viewed
 * unit's own supervisor status (1087):
 *  - phase: the strict-majority phase id of the alive peers' roster
 *    phase_id (wire "ph") with the viewed unit's own sv.ph counted in
 *    (one vote per party - a unit already in the roster keeps a single
 *    vote, taken from the 1087 report). No majority - or a majority the
 *    viewed unit disagrees with - flags "diverged".
 *  - ended: the viewed unit's sv.oend, or a strict majority of the alive
 *    peers' roster operation_ended (wire "oend").
 *
 * The Supervisor tab's Fleet section renders the banner from this; nothing
 * here hides rows - the fleet table / target layer stay up after the end
 * until the operator clears them.
 */

/** one voter: an alive roster row, or the viewed unit's own 1087 status */
export interface FleetOpVoter {
    party_id: string;           // roster party_id (wire src) / unit party id
    phase_id?: string;          // current phase id (absent/'' = no phase)
    operation_ended?: boolean;  // operation end condition fired
}

export interface FleetOpStatus {
    phase: string | null;       // majority phase id (null: none / no majority)
    diverged: boolean;          // no majority, or the viewed unit disagrees
    ended: boolean;             // viewed unit oend, or majority of peers ended
}

export function fn_fleetOpStatus(p_peers: readonly FleetOpVoter[],
                                 p_self: FleetOpVoter | null): FleetOpStatus {
    // phase vote: alive peers + the viewed unit, deduped by party
    const votes = new Map<string, string>();
    for (const e of p_peers) {
        votes.set(e.party_id, typeof e.phase_id === 'string' ? e.phase_id : '');
    }
    if (p_self !== null) {
        votes.set(p_self.party_id, typeof p_self.phase_id === 'string' ? p_self.phase_id : '');
    }

    let phase: string | null = null;
    let diverged = false;
    if (votes.size > 0) {
        const tally = new Map<string, number>();
        for (const phase_id of votes.values()) tally.set(phase_id, (tally.get(phase_id) ?? 0) + 1);
        let top = '';
        let topCount = 0;
        let tied = false;
        for (const [phase_id, count] of tally) {
            if (count > topCount) { top = phase_id; topCount = count; tied = false; }
            else if (count === topCount) { tied = true; }
        }
        if (topCount * 2 > votes.size && tied === false) {
            // a strict majority - a majority for "no phase" shows no banner
            if (top !== '') phase = top;
            // p_self null (the Run banner) has no viewed unit to compare
            // against - the caller flags per-unit disagreement itself
            diverged = (p_self !== null &&
                (typeof p_self.phase_id === 'string' ? p_self.phase_id : '') !== top);
        } else {
            diverged = true;    // split vote: nothing authoritative to show
        }
    }

    // end vote: the viewed unit's own flag, else a strict majority of the
    // alive roster rows reporting operation_ended
    let ended = (p_self !== null && p_self.operation_ended === true);
    if (ended !== true && p_peers.length > 0) {
        let n_ended = 0;
        for (const e of p_peers) {
            if (e.operation_ended === true) n_ended++;
        }
        ended = (n_ended * 2 > p_peers.length);
    }

    return { phase, diverged, ended };
}
