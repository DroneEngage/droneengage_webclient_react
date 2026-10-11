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
 * Display thresholds mirror de_comm's: each roster carries its sender's
 * rate ("hz", default 0.2) -> stale after 3/hz s, lost after
 * max(15 s, 2 x stale) - 15 s / 30 s at the 0.2 Hz default. Lost entries
 * stay listed (red) until FLEET_PRUNE_MS so an operator still sees who
 * dropped.
 */

export const FLEET_ROSTER_HZ_DEFAULT = 0.2;    // de_comm sv_roster_hz default
export const FLEET_ROSTER_STALE_MS = 15000;    // 3 / hz at the default rate
export const FLEET_ROSTER_LOST_MS = 30000;     // max(15 s, 2 x stale) at the default
const FLEET_ROSTER_LOST_FLOOR_MS = 15000;      // sv_peer_lost_s default
export const FLEET_ROSTER_PRUNE_MS = 120000;  // drop lost rows for good

export type FleetPeerState = 'alive' | 'stale' | 'lost';

/** one 1092 DE_ROSTER entry as stored (decoded wire fields + rx stamp) */
export interface FleetPeerEntry {
    party_id: string;            // ms.src (== envelope sender)
    operation_name: string;      // ms.op
    operation_hash: string;      // ms.oh
    run_id: string;              // ms.run (store key)
    role: string;                // ms.role
    supervisor_state: string;    // ms.st: READY/RUNNING/PAUSED/...
    mission_id: string;          // ms.mis: active mission id
    mission_state: string;       // ms.mst
    battery_pct: number;         // ms.bat: battery % (-1 = unknown, e.g. static units)
    fleet_time_ms: number;       // ms.t: fleet-ms stamp of the entry (0 when tq 0)
    clock_quality: number;       // ms.tq: 0/1/2
    clock_error_ms: number;      // ms.terr: clock error estimate ms
    position?: number[];         // ms.pos: [lat, lng, alt_rel_m]
    heading?: number;            // ms.hdg
    is_flying?: boolean;         // ms.fly
    is_armed?: boolean;          // ms.arm
    capability_digest?: string;  // ms.cap: 16-hex capability-namespaces digest
    world_model_digest?: string; // ms.wm: 16-hex world-model digest
    phase_id?: string;           // ms.ph — P4A-11: current operation phase id
    operation_ended?: boolean;   // ms.oend — P4A-11: the operation end condition fired
    roster_rate_hz?: number;     // ms.hz: the sender's roster rate (thresholds)
    sensor_missions?: string[];  // ms.sensors — static units: active sensor-lane missions
    altitude_layer?: number;     // ms.al — P4B-07: current layer (-1 static mission, -2 ground)
    is_static?: boolean;         // ms.stc — a static unit (no FC); never flies/layers
    /** ms.pa — seconds since the sender's last module-reported position
     *  fix. Present only while the position is stale (de_mavlink silent);
     *  null while fresh / after recovery. A `pa` without `stc` is NOT
     *  static — it is a flyable unit holding its last fix. */
    pos_age_s?: number | null;
    received_at_ms: number;      // local receive stamp (ms)
}

export interface FleetPeerView extends FleetPeerEntry {
    age_ms: number;
    state: FleetPeerState;
}

/** peer state from the entry's age at `now_ms` (ms clock of the caller);
 *  `roster_rate_hz` = the sender's advertised roster rate (default 0.2) */
export function fn_fleetPeerState(received_at_ms: number, now_ms: number, roster_rate_hz?: number): FleetPeerState {
    const rate = (typeof roster_rate_hz === 'number' && roster_rate_hz > 0) ? roster_rate_hz : FLEET_ROSTER_HZ_DEFAULT;
    const stale = 3000 / rate;
    const lost = Math.max(FLEET_ROSTER_LOST_FLOOR_MS, 2 * stale);
    const age = now_ms - received_at_ms;
    if (age > lost) return 'lost';
    if (age > stale) return 'stale';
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
        if (prev !== undefined && prev.received_at_ms > rx_ms) return false;  // out-of-order replay

        const entry: FleetPeerEntry = {
            party_id: src,
            operation_name: typeof ms.op === 'string' ? ms.op : '',
            operation_hash: ms.oh,
            run_id: ms.run,
            role: typeof ms.role === 'string' ? ms.role : '',
            supervisor_state: typeof ms.st === 'string' ? ms.st : '',
            mission_id: typeof ms.mis === 'string' ? ms.mis : '',
            mission_state: typeof ms.mst === 'string' ? ms.mst : '',
            battery_pct: typeof ms.bat === 'number' ? ms.bat : -1,
            fleet_time_ms: typeof ms.t === 'number' ? ms.t : 0,
            clock_quality: typeof ms.tq === 'number' ? ms.tq : 0,
            clock_error_ms: typeof ms.terr === 'number' ? ms.terr : 0,
            received_at_ms: rx_ms,
        };
        if (Array.isArray(ms.pos)) entry.position = ms.pos;
        if (typeof ms.hdg === 'number') entry.heading = ms.hdg;
        if (typeof ms.fly === 'boolean') entry.is_flying = ms.fly;
        if (typeof ms.arm === 'boolean') entry.is_armed = ms.arm;
        if (typeof ms.cap === 'string') entry.capability_digest = ms.cap;
        if (typeof ms.wm === 'string') entry.world_model_digest = ms.wm;
        if (typeof ms.hz === 'number' && ms.hz > 0) entry.roster_rate_hz = ms.hz;
        if (typeof ms.ph === 'string') entry.phase_id = ms.ph;
        if (ms.oend === true) entry.operation_ended = true;
        if (Array.isArray(ms.sensors)) entry.sensor_missions = ms.sensors;
        if (typeof ms.al === 'number') entry.altitude_layer = ms.al;
        if (ms.stc === true) entry.is_static = true;
        entry.pos_age_s = (typeof ms.pa === 'number' && ms.pa >= 0) ? ms.pa : null;
        run.set(src, entry);

        this.fn_prune(rx_ms);
        return true;
    }

    /**
     * Entries for one run (`p_filter.run_id`) or, when no run is given,
     * every entry of an operation name (`p_filter.operation_name`) - the
     * READY window where units have no run yet. Each entry comes back
     * with its computed age + peer state.
     */
    fn_entries(p_filter: { run_id?: string; operation_name?: string }, now_ms: number): FleetPeerView[] {
        const out: FleetPeerView[] = [];
        const seen = new Set<string>();
        const collect = (run: Map<string, FleetPeerEntry> | undefined) => {
            if (run === undefined) return;
            for (const e of run.values()) {
                if (seen.has(e.party_id)) continue;
                seen.add(e.party_id);
                out.push({ ...e, age_ms: Math.max(0, now_ms - e.received_at_ms), state: fn_fleetPeerState(e.received_at_ms, now_ms, e.roster_rate_hz) });
            }
        };
        if (typeof p_filter.run_id === 'string' && p_filter.run_id !== '') {
            collect(this.m_runs.get(p_filter.run_id));
        } else if (typeof p_filter.operation_name === 'string' && p_filter.operation_name !== '') {
            // READY units have no run yet: fold every run of the operation;
            // a unit appearing in two runs keeps its newest entry
            const best = new Map<string, FleetPeerEntry>();
            for (const run of this.m_runs.values()) {
                for (const e of run.values()) {
                    if (e.operation_name !== p_filter.operation_name) continue;
                    const prev = best.get(e.party_id);
                    if (prev === undefined || prev.received_at_ms < e.received_at_ms) best.set(e.party_id, e);
                }
            }
            for (const e of best.values()) {
                out.push({ ...e, age_ms: Math.max(0, now_ms - e.received_at_ms), state: fn_fleetPeerState(e.received_at_ms, now_ms, e.roster_rate_hz) });
            }
        }
        out.sort((a, b) => a.party_id < b.party_id ? -1 : (a.party_id > b.party_id ? 1 : 0));
        return out;
    }

    /**
     * The newest stored entry for one party across every run — the map
     * label's lookup (P4B-07): a unit's own latest roster broadcast
     * carries its altitude layer regardless of which run is viewed.
     * Returns null when the party never rostered.
     */
    fn_entryForParty(p_party: string, now_ms: number): FleetPeerView | null {
        let best: FleetPeerEntry | undefined;
        for (const run of this.m_runs.values()) {
            const e = run.get(p_party);
            if (e !== undefined &&
                (best === undefined || best.received_at_ms < e.received_at_ms)) {
                best = e;
            }
        }
        if (best === undefined) return null;
        return {
            ...best,
            age_ms: Math.max(0, now_ms - best.received_at_ms),
            state: fn_fleetPeerState(best.received_at_ms, now_ms, best.roster_rate_hz),
        };
    }

    /** drop entries nobody has heard from for FLEET_ROSTER_PRUNE_MS */
    fn_prune(now_ms: number): void {
        for (const [runId, run] of this.m_runs) {
            for (const [party, e] of run) {
                if (now_ms - e.received_at_ms > FLEET_ROSTER_PRUNE_MS) run.delete(party);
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
