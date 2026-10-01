/**
 * P4A-07 — CFleetRoster: the GCS-side fleet roster store.
 *
 * Twin of de_comm's ev_roster in observe-only form: a vehicle's CEvRoster
 * filters to its own op/run scope and drives sys.peer_lost/sys.peer_back,
 * while the GCS keeps every run it sees ("a per-operation roster store
 * keyed by run") so the Supervisor tab can render the Fleet table of the
 * operation the viewed unit belongs to.
 *
 * Pure bookkeeping - no sockets, no globals, no timers. The caller passes
 * receive stamps in; peer state (alive/stale/lost) is computed from the
 * entry's age at read time, so the table colours itself on a repaint.
 *
 * Display thresholds mirror the de_comm defaults (sv_roster_hz 1.0 ->
 * stale at 3 s, sv_peer_lost_s 15 s). Lost entries stay listed (red) until
 * FLEET_PRUNE_MS so an operator still sees who dropped.
 */

export const FLEET_ROSTER_STALE_MS = 3000;    // 3 / sv_roster_hz at the 1 Hz default
export const FLEET_ROSTER_LOST_MS = 15000;    // sv_peer_lost_s default
export const FLEET_ROSTER_PRUNE_MS = 120000;  // drop lost rows for good

export type FleetPeerState = 'alive' | 'stale' | 'lost';

/** one 1092 DE_ROSTER entry as stored (wire fields verbatim + rx stamp) */
export interface FleetPeerEntry {
    party: string;              // ms.src (== envelope sender)
    op: string;                 // operation name
    oh: string;                 // operation hash
    run: string;                // run id (store key)
    role: string;
    st: string;                 // supervisor state: READY/RUNNING/PAUSED/...
    mis: string;                // active mission id
    mst: string;                // mission state
    bat: number;                // battery % (-1 = unknown, e.g. static units)
    t: number;                  // fleet-ms stamp of the entry (0 when tq 0)
    tq: number;                 // clock quality 0/1/2
    terr: number;               // clock error estimate ms
    pos?: number[];             // [lat, lng, alt_rel_m]
    hdg?: number;
    fly?: boolean;
    arm?: boolean;
    cap?: string;
    wm?: string;
    ph?: string;
    sensors?: string[];         // static units: active sensor-lane missions
    rx: number;                 // local receive stamp (ms)
}

export interface FleetPeerView extends FleetPeerEntry {
    age_ms: number;
    state: FleetPeerState;
}

/** peer state from the entry's age at `now_ms` (ms clock of the caller) */
export function fn_fleetPeerState(rx: number, now_ms: number): FleetPeerState {
    const age = now_ms - rx;
    if (age > FLEET_ROSTER_LOST_MS) return 'lost';
    if (age > FLEET_ROSTER_STALE_MS) return 'stale';
    return 'alive';
}

export class CFleetRoster {
    /** run id -> (party -> entry) */
    private m_runs = new Map<string, Map<string, FleetPeerEntry>>();

    /**
     * Store one roster message. `ms` is the decoded 1092 payload, `sender`
     * the envelope sender name, `rx_ms` the local receive stamp.
     * Returns true when the store changed.
     */
    fn_note(ms: any, sender: string, rx_ms: number): boolean {
        if (typeof ms !== 'object' || ms === null) return false;
        if (ms.v !== 1) return false;
        // identity like P4A-04: the payload's src must be the sender
        const src = ms.src;
        if (typeof src !== 'string' || src === '' || src !== sender) return false;
        if (typeof ms.run !== 'string' || ms.run === '') return false;
        if (typeof ms.oh !== 'string' || ms.oh === '') return false;

        let run = this.m_runs.get(ms.run);
        if (run === undefined) {
            run = new Map<string, FleetPeerEntry>();
            this.m_runs.set(ms.run, run);
        }
        const prev = run.get(src);
        if (prev !== undefined && prev.rx > rx_ms) return false;  // out-of-order replay

        const entry: FleetPeerEntry = {
            party: src,
            op: typeof ms.op === 'string' ? ms.op : '',
            oh: ms.oh,
            run: ms.run,
            role: typeof ms.role === 'string' ? ms.role : '',
            st: typeof ms.st === 'string' ? ms.st : '',
            mis: typeof ms.mis === 'string' ? ms.mis : '',
            mst: typeof ms.mst === 'string' ? ms.mst : '',
            bat: typeof ms.bat === 'number' ? ms.bat : -1,
            t: typeof ms.t === 'number' ? ms.t : 0,
            tq: typeof ms.tq === 'number' ? ms.tq : 0,
            terr: typeof ms.terr === 'number' ? ms.terr : 0,
            rx: rx_ms,
        };
        if (Array.isArray(ms.pos)) entry.pos = ms.pos;
        if (typeof ms.hdg === 'number') entry.hdg = ms.hdg;
        if (typeof ms.fly === 'boolean') entry.fly = ms.fly;
        if (typeof ms.arm === 'boolean') entry.arm = ms.arm;
        if (typeof ms.cap === 'string') entry.cap = ms.cap;
        if (typeof ms.wm === 'string') entry.wm = ms.wm;
        if (typeof ms.ph === 'string') entry.ph = ms.ph;
        if (Array.isArray(ms.sensors)) entry.sensors = ms.sensors;
        run.set(src, entry);

        this.fn_prune(rx_ms);
        return true;
    }

    /**
     * Entries for one run (`p_run`) or, when no run is given, every entry of
     * an operation name (`p_op`) - the READY window where units have no run
     * yet. Each entry comes back with its computed age + peer state.
     */
    fn_entries(p_filter: { run?: string; op?: string }, now_ms: number): FleetPeerView[] {
        const out: FleetPeerView[] = [];
        const seen = new Set<string>();
        const collect = (run: Map<string, FleetPeerEntry> | undefined) => {
            if (run === undefined) return;
            for (const e of run.values()) {
                if (seen.has(e.party)) continue;
                seen.add(e.party);
                out.push({ ...e, age_ms: Math.max(0, now_ms - e.rx), state: fn_fleetPeerState(e.rx, now_ms) });
            }
        };
        if (typeof p_filter.run === 'string' && p_filter.run !== '') {
            collect(this.m_runs.get(p_filter.run));
        } else if (typeof p_filter.op === 'string' && p_filter.op !== '') {
            // READY units have no run yet: fold every run of the operation;
            // a unit appearing in two runs keeps its newest entry
            const best = new Map<string, FleetPeerEntry>();
            for (const run of this.m_runs.values()) {
                for (const e of run.values()) {
                    if (e.op !== p_filter.op) continue;
                    const prev = best.get(e.party);
                    if (prev === undefined || prev.rx < e.rx) best.set(e.party, e);
                }
            }
            for (const e of best.values()) {
                out.push({ ...e, age_ms: Math.max(0, now_ms - e.rx), state: fn_fleetPeerState(e.rx, now_ms) });
            }
        }
        out.sort((a, b) => a.party < b.party ? -1 : (a.party > b.party ? 1 : 0));
        return out;
    }

    /** drop entries nobody has heard from for FLEET_ROSTER_PRUNE_MS */
    fn_prune(now_ms: number): void {
        for (const [runId, run] of this.m_runs) {
            for (const [party, e] of run) {
                if (now_ms - e.rx > FLEET_ROSTER_PRUNE_MS) run.delete(party);
            }
            if (run.size === 0) this.m_runs.delete(runId);
        }
    }

    fn_clear(): void {
        this.m_runs.clear();
    }

    fn_size(): number {
        let n = 0;
        for (const run of this.m_runs.values()) n += run.size;
        return n;
    }
}
