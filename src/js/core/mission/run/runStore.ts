/**
 * TASK-P6-06 — runStore: the pure live-run store behind the workspace
 * Run tab.
 *
 * One record per run id, fed by the decoders that already exist —
 * the runtime's __fleetRoster (1092) / __fleetEvent (1090) pseudo-events,
 * EE_unitSupervisorUpdated (1087 status) and the TS world model
 * (P4A-08). State/mission/step changes append to a bounded per-unit
 * history (RUN_HISTORY_MAX_PER_UNIT) stamped with fleet ms when the
 * fleet clock has one, the local receive stamp otherwise — the same
 * record a journal-ordered replay (P6-08) will reconstruct.
 *
 * The store is pure: no DOM, no sockets, no timers. The impure wrapper
 * (js/fleet/js_runStore.js) owns notification coalescing (<= 5 flushes a
 * second, README rule 5); this file only tracks which runs went dirty.
 * Wiring note: wire field names (st/mis/mst/…) decode to meaningful
 * internal names at the boundary — `engine_state` reads sv.st, etc.
 */

import type {
    SupervisorApproval,
    SupervisorEventSeen,
    SupervisorRelease,
    SupervisorSensorStatus,
    SupervisorStackFrame,
    SupervisorStatusPayload,
    SupervisorWait,
    RosterPayload,
} from '../../protocol/messages';
import type { WmTarget } from '../worldModel';
import { fn_launchView, type LaunchStatusView } from '../deploy/launchAuth';

/** README rule 5 — the impure wrapper flushes no faster than this. */
export const RUN_FLUSH_MS = 200;

/** journal-grade change entries kept per unit (spec: max 10 000). */
export const RUN_HISTORY_MAX_PER_UNIT = 10000;

/** the 10-minute trail the map layer draws (spec: last 10 min). */
export const RUN_TRAIL_WINDOW_MS = 10 * 60 * 1000;
/** hard cap so a fast roster stream cannot grow the array unboundedly. */
export const RUN_TRAIL_MAX = 720;

/** run-level event markers kept for the timeline (emitted traffic). */
export const RUN_EVENTS_MAX = 20000;

export type RunClockKind = 'fleet' | 'local';

/**
 * One line of the per-unit journal-grade history. `t_ms` is fleet ms
 * when `clock` is 'fleet', else the local receive ms (visibly distinct
 * in the views — tq 0 stamps are never presented as fleet time).
 */
export interface RunHistoryEntry {
    t_ms: number;
    clock: RunClockKind;
    kind: RunHistoryKind;
    /** display text ('mission wide_search', 'gate w1 waiting drop.ready'). */
    text: string;
    mission?: string;
    step?: string;
    seq?: number;
    /** event name for 'event'/'approval' marks, awaited name for 'gate'. */
    event?: string;
    /** gate entries: 'open' begins a hold span, 'release'/'timeout' end it. */
    gate?: 'open' | 'release' | 'timeout';
    /** sensor-lane entries carry the slot snapshot that made the change
     *  ([{m, st}] — the slots live at that instant). */
    sensors?: { m: string; st: string }[];
    /** pause entries carry the pause reason ('' on resume). */
    pause?: string;
    /** state entries carry the new engine state. */
    state?: string;
    /** SG-05: the cause envelope's 1090 uuid (gate releases, mission
     *  switches) — absent on legacy journal lines and cond/time causes. */
    cause_id?: string;
    /** SG-05: the cause envelope's source party. */
    cause_src?: string;
}

export type RunHistoryKind =
    'state' | 'mission' | 'step' | 'gate' | 'pause' | 'fault' |
    'sensor' | 'approval' | 'sep' | 'event';

/** the decoded (internal-name) view of one unit's 1087 status. */
export interface RunUnitStatus {
    has_status: boolean;            // an 1087 was ever seen for this unit
    engine: string | null;          // sv.eng ('v2')
    state: string | null;           // sv.st — READY/RUNNING/PAUSED/…
    pkg_hash: string | null;        // sv.pkg_hash
    operation_name: string | null;  // sv.op
    role: string | null;            // sv.role
    missions: string[];             // sv.missions
    run_id: string | null;          // sv.run
    mission_id: string | null;      // sv.mis
    mission_state: string | null;   // sv.mst
    step_id: string | null;         // sv.step
    seq: number | null;             // sv.seq
    stack: { mission_id: string; resume_seq: number }[];  // sv.stack {mis,seq}
    wait: SupervisorWait | null;    // sv.wait
    /** SG-05: the last gate/branch release's exact cause (sv.rel). */
    release: SupervisorRelease | null;
    paged: boolean;                 // sv.paged
    pause: string | null;           // sv.pause
    reason: string | null;          // sv.reason
    /** MP-0265: the pause's vehicle hold is believed in force (sv.hold). */
    hold: boolean;
    /** MP-0268: the last refused supervisor action (sv.aerr); null while
     *  none is pending. */
    action_error: { a: string; text: string; by: string; t: number } | null;
    fc_mode: string | null;         // sv.fcmode
    error: string | null;           // sv.err
    supervisor_unix_s: number | null; // sv.t
    phase_id: string | null;        // sv.ph
    operation_ended: boolean;       // sv.oend
    sensors: SupervisorSensorStatus[];   // sv.sensors
    sep: { party: string; h: number; v: number }[];        // sv.sep
    approvals: SupervisorApproval[];                      // sv.approvals
    /** P4F-06: the decoded 1087 launch block (grant + standby preflight);
     *  null while the loaded role has no launch envelope. */
    launch: LaunchStatusView | null;
    bus: SupervisorStatusPayload['bus'] | null;           // sv.bus
    fences: number | null;          // sv.fences
    caps_ok: boolean | null;        // sv.caps_ok
    wm_div: string[];               // sv.wm.div
    /** P4A-04: the unit's event log (sv.seen) — envelopes its world
     *  model latched; the live graph's reception proof. */
    seen: SupervisorEventSeen[];
    status_rx_ms: number;           // local receive stamp of the last 1087
    status_fleet_ms: number | null; // fleet stamp of the last 1087
}

/** one roster point of the 10-minute trail. */
export interface RunTrailPoint {
    pos: [number, number, number];
    t_ms: number;
    clock: RunClockKind;
}

export interface RunUnit {
    party_id: string;
    /** display name resolved by the impure feed (roster payloads carry none). */
    name: string;
    /** vehicle class ('copter'|'plane'|'rover'|'static'|'' unknown). */
    vehicle_class: string;
    /** latest roster entry (meaningful names) or null. */
    roster: RunUnitRoster | null;
    status: RunUnitStatus;
    history: RunHistoryEntry[];
    /** entries dropped by the history bound. */
    history_dropped: number;
    trail: RunTrailPoint[];
    version: number;
    /** previous-status diff key (internal). */
    c_prev: RunPrevStatus;
}

/** the roster fields a unit card/map reads (decoded names, ms.* source). */
export interface RunUnitRoster {
    party_id: string;
    operation_name: string;      // ms.op
    operation_hash: string;      // ms.oh
    run_id: string;              // ms.run
    role: string;                // ms.role
    supervisor_state: string;    // ms.st
    mission_id: string;          // ms.mis
    mission_state: string;       // ms.mst
    battery_pct: number;         // ms.bat (-1 = unknown)
    fleet_time_ms: number;       // ms.t
    clock_quality: number;       // ms.tq
    clock_error_ms: number;      // ms.terr
    position?: number[];         // ms.pos [lat,lng,alt_rel_m]
    heading?: number;            // ms.hdg
    is_flying?: boolean;         // ms.fly
    is_armed?: boolean;          // ms.arm
    phase_id?: string;           // ms.ph
    operation_ended?: boolean;   // ms.oend
    roster_rate_hz?: number;     // ms.hz
    sensor_missions?: string[];  // ms.sensors
    altitude_layer?: number;     // ms.al
    is_static?: boolean;         // ms.stc
    /** ms.pa — seconds since the last module-reported position fix;
     *  null while the position is fresh (absent on the wire). */
    pos_age_s?: number | null;
    received_at_ms: number;
}

/** one emitted/received event marker on the run timeline. */
export interface RunEventMark {
    t_ms: number;
    clock: RunClockKind;
    src: string;
    name: string;               // env.n ('operator' for GCS action lines)
    id: string;                 // env.id
    /** a replay/relayed copy (env.rl set). */
    relayed: boolean;
    /** P6-07: a one-line payload digest for the event log (env.p;
     *  the operator line for 'operator' marks). */
    summary: string;
    /** P6-07: the addressed target (env.tgt), '' = fleet-wide. */
    tgt: string;
}

export interface RunState {
    run_id: string;
    operation_name: string;
    operation_hash: string;
    units: Map<string, RunUnit>;
    /** every fleet event seen for the run (markers lane). */
    events: RunEventMark[];
    events_dropped: number;
    /** the world-model target table as of the last recompute. */
    targets: readonly WmTarget[];
    first_rx_ms: number;
    last_rx_ms: number;
    version: number;
}

/** status fields the history diff compares (one note's worth). */
interface RunPrevStatus {
    state: string | null;
    mission_id: string | null;
    step_id: string | null;
    wait_key: string | null;
    pause: string | null;
    error: string | null;
    sensors_key: string;
    approvals_key: string;
    sep_key: string;
}

function fn_statusInit(): RunUnitStatus {
    return {
        has_status: false,
        engine: null, state: null, pkg_hash: null,
        operation_name: null, role: null, missions: [],
        run_id: null, mission_id: null, mission_state: null,
        step_id: null, seq: null, stack: [], wait: null, paged: false,
        release: null,
        pause: null, reason: null, hold: false, action_error: null,
        fc_mode: null, error: null,
        supervisor_unix_s: null, phase_id: null, operation_ended: false,
        sensors: [], sep: [], approvals: [],
        launch: null,
        bus: null, fences: null, caps_ok: null, wm_div: [],
        seen: [],
        status_rx_ms: 0, status_fleet_ms: null,
    };
}

function fn_prevInit(): RunPrevStatus {
    return {
        state: null, mission_id: null, step_id: null, wait_key: null,
        pause: null, error: null, sensors_key: '', approvals_key: '', sep_key: '',
    };
}

function fn_str(v: unknown): string | null {
    return (typeof v === 'string' && v !== '') ? v : null;
}

/** P6-07: the event log's payload digest — compact JSON, capped. */
function fn_eventSummary(p_p: unknown): string {
    if (p_p === null || typeof p_p !== 'object') return '';
    let s = '';
    try { s = JSON.stringify(p_p); } catch { s = ''; }
    if (s === '{}' || s === '[]') return '';
    return (s.length > 120) ? s.slice(0, 117) + '...' : s;
}

/** the per-unit event-log cap the GCS keeps (de_comm caps at 128). */
const RUN_SEEN_MAX = 512;

/** append a 1087 'seen' delta to the kept log, skipping repeats. */
function fn_mergeSeen(p_old: SupervisorEventSeen[] | undefined,
    p_new: SupervisorEventSeen[]): SupervisorEventSeen[] {
    const prev = p_old ?? [];
    if (p_new.length === 0) return prev;
    const key = (e: SupervisorEventSeen): string =>
        (e.eid !== undefined && e.eid !== '') ? e.eid : `${e.n}|${e.src}|${e.t}`;
    const have = new Set(prev.map(key));
    const out = prev.slice();
    for (const e of p_new) {
        const k = key(e);
        if (have.has(k)) continue;
        have.add(k);
        out.push(e);
    }
    return out.length > RUN_SEEN_MAX ? out.slice(out.length - RUN_SEEN_MAX) : out;
}

export class CRunStore {

    private m_runs = new Map<string, RunState>();
    /** party -> the run it last announced (1087 or 1092). */
    private m_party_run = new Map<string, string>();
    /** runs with unread changes (the wrapper drains + notifies). */
    private m_dirty = new Set<string>();

    /* ------------------------------------------------------- helpers */

    private fn_runFor(p_run_id: string, p_create: boolean): RunState | undefined {
        let run = this.m_runs.get(p_run_id);
        if (run === undefined && p_create === true) {
            run = {
                run_id: p_run_id, operation_name: '', operation_hash: '',
                units: new Map<string, RunUnit>(),
                events: [], events_dropped: 0, targets: [],
                first_rx_ms: 0, last_rx_ms: 0, version: 0,
            };
            this.m_runs.set(p_run_id, run);
        }
        return run;
    }

    private fn_unitFor(p_run: RunState, p_party: string, p_create: boolean): RunUnit | undefined {
        let unit = p_run.units.get(p_party);
        if (unit === undefined && p_create === true) {
            unit = {
                party_id: p_party, name: '', vehicle_class: '',
                roster: null, status: fn_statusInit(),
                history: [], history_dropped: 0, trail: [],
                version: 0, c_prev: fn_prevInit(),
            };
            p_run.units.set(p_party, unit);
        }
        return unit;
    }

    private fn_touch(p_run: RunState, p_rx_ms: number): void {
        p_run.last_rx_ms = Math.max(p_run.last_rx_ms, p_rx_ms);
        if (p_run.first_rx_ms === 0) p_run.first_rx_ms = p_rx_ms;
        p_run.version++;
        this.m_dirty.add(p_run.run_id);
    }

    private fn_push(p_run: RunState, p_unit: RunUnit,
        p_entry: Omit<RunHistoryEntry, 't_ms' | 'clock'>,
        p_t_ms: number, p_clock: RunClockKind): void {
        p_unit.history.push({ ...p_entry, t_ms: p_t_ms, clock: p_clock });
        if (p_unit.history.length > RUN_HISTORY_MAX_PER_UNIT) {
            const drop = p_unit.history.length - RUN_HISTORY_MAX_PER_UNIT;
            p_unit.history.splice(0, drop);
            p_unit.history_dropped += drop;
        }
        p_unit.version++;
        p_run.version++;
    }

    /* --------------------------------------------------------- intake */

    /**
     * One 1087 supervisor status for `p_party`. `p_sv` is the decoded
     * payload (m_Supervisor keeps wire keys). `p_fleet_ms` is the fleet
     * stamp of the receive instant when the clock is synced (tq >= 1),
     * else null — history lines fall back to the local stamp.
     * Returns true when the store changed.
     */
    fn_noteStatus(p_party: string, p_sv: SupervisorStatusPayload,
        p_rx_ms: number, p_fleet_ms: number | null,
        p_name?: string, p_vehicle_class?: string): boolean {
        if (typeof p_party !== 'string' || p_party === '') return false;
        if (p_sv === null || typeof p_sv !== 'object') return false;
        const run_id = fn_str(p_sv.run) ?? this.m_party_run.get(p_party) ?? '';
        const run = this.fn_runFor(run_id, true);
        if (run === undefined) return false;
        if (typeof p_sv.op === 'string' && p_sv.op !== '') run.operation_name = p_sv.op;
        const unit = this.fn_unitFor(run, p_party, true);
        if (unit === undefined) return false;
        this.m_party_run.set(p_party, run_id);
        if (typeof p_name === 'string' && p_name !== '') unit.name = p_name;
        if (typeof p_vehicle_class === 'string' && p_vehicle_class !== '') {
            unit.vehicle_class = p_vehicle_class;
        }

        const t_ms = (p_fleet_ms !== null && p_fleet_ms > 0) ? p_fleet_ms : p_rx_ms;
        const clock: RunClockKind = (p_fleet_ms !== null && p_fleet_ms > 0) ? 'fleet' : 'local';
        const prev = unit.c_prev;

        // --- status fields (decode wire keys into the internal names) ---
        const s = unit.status;
        s.has_status = true;
        s.engine = fn_str(p_sv.eng);
        s.state = fn_str(p_sv.st);
        s.pkg_hash = fn_str(p_sv.pkg_hash);
        s.operation_name = fn_str(p_sv.op);
        s.role = fn_str(p_sv.role);
        s.missions = Array.isArray(p_sv.missions) ? p_sv.missions : [];
        s.run_id = fn_str(p_sv.run);
        s.mission_id = fn_str(p_sv.mis);
        s.mission_state = fn_str(p_sv.mst);
        s.step_id = fn_str(p_sv.step);
        s.seq = (typeof p_sv.seq === 'number') ? p_sv.seq : null;
        s.stack = Array.isArray(p_sv.stack)
            ? p_sv.stack.map((f: SupervisorStackFrame) => ({
                mission_id: (typeof f?.mis === 'string') ? f.mis : '',
                resume_seq: (typeof f?.seq === 'number') ? f.seq : 0,
            }))
            : [];
        s.wait = (p_sv.wait !== null && typeof p_sv.wait === 'object') ? p_sv.wait : null;
        s.release = (p_sv.rel !== null && typeof p_sv.rel === 'object' &&
            typeof p_sv.rel.st === 'string') ? p_sv.rel : null;
        s.paged = p_sv.paged === true;
        s.pause = fn_str(p_sv.pause);
        s.hold = p_sv.hold === true;
        // MP-0268: absent while no refusal is pending
        s.action_error = (p_sv.aerr !== null && typeof p_sv.aerr === 'object' &&
                          typeof p_sv.aerr.text === 'string')
            ? { a: p_sv.aerr.a ?? '', text: p_sv.aerr.text,
                by: p_sv.aerr.by ?? '', t: p_sv.aerr.t ?? 0 }
            : null;
        s.reason = fn_str(p_sv.reason);
        s.fc_mode = fn_str(p_sv.fcmode);
        s.error = fn_str(p_sv.err);
        s.supervisor_unix_s = (typeof p_sv.t === 'number') ? p_sv.t : null;
        s.phase_id = fn_str(p_sv.ph);
        s.operation_ended = p_sv.oend === true;
        s.sensors = Array.isArray(p_sv.sensors) ? p_sv.sensors : [];
        s.sep = Array.isArray(p_sv.sep) ? p_sv.sep : [];
        s.approvals = Array.isArray(p_sv.approvals) ? p_sv.approvals : [];
        // P4F-06 — the launch block keeps wire keys in p_sv; decode to
        // the normalized view (null while the role has no envelope)
        s.launch = fn_launchView(p_sv.launch, null);
        s.bus = (p_sv.bus !== null && typeof p_sv.bus === 'object') ? p_sv.bus : null;
        s.fences = (typeof p_sv.fences === 'number') ? p_sv.fences : null;
        s.caps_ok = (typeof p_sv.caps_ok === 'boolean') ? p_sv.caps_ok : null;
        s.wm_div = (p_sv.wm !== null && typeof p_sv.wm === 'object' &&
            Array.isArray(p_sv.wm.div)) ? p_sv.wm.div : [];
        // P4A-04: 'seen' is a delta (rows latched since the unit's last
        // push) - append, dropping repeats (a restore resends the log)
        s.seen = fn_mergeSeen(s.seen, Array.isArray(p_sv.seen) ? p_sv.seen : []);
        s.status_rx_ms = p_rx_ms;
        s.status_fleet_ms = p_fleet_ms;

        // --- the journal-grade history diff ---
        if (prev.state !== s.state) {
            this.fn_push(run, unit, {
                kind: s.state === 'FAULT' ? 'fault' : 'state',
                text: `state ${s.state ?? ''}`,
                state: s.state ?? undefined,
                mission: s.mission_id ?? undefined,
            }, t_ms, clock);
        }
        if (prev.mission_id !== s.mission_id) {
            this.fn_push(run, unit, {
                kind: 'mission',
                text: s.mission_id !== null
                    ? `mission ${s.mission_id} ${s.mission_state ?? ''}`.trim()
                    : 'mission ended',
                mission: s.mission_id ?? undefined,
            }, t_ms, clock);
        }
        if (prev.step_id !== s.step_id) {
            this.fn_push(run, unit, {
                kind: 'step',
                text: `step ${s.step_id ?? ''}`,
                step: s.step_id ?? undefined,
                seq: s.seq ?? undefined,
                mission: s.mission_id ?? undefined,
            }, t_ms, clock);
        }
        const wait_key = (s.wait !== null)
            ? `${s.wait.step}|${s.wait.event}` : null;
        if (prev.wait_key !== wait_key) {
            if (wait_key !== null) {
                this.fn_push(run, unit, {
                    kind: 'gate', gate: 'open',
                    text: `gate ${s.wait!.step} waiting ${s.wait!.event}`,
                    step: s.wait!.step, event: s.wait!.event,
                    mission: s.mission_id ?? undefined,
                }, t_ms, clock);
            } else {
                // SG-05: the 1087 'rel' block names the release's exact
                // cause when its step is the one whose hold just closed
                const rel = s.release;
                const held_step = prev.wait_key!.split('|')[0];
                if (rel !== null && rel.st === held_step) {
                    this.fn_push(run, unit, {
                        kind: 'gate', gate: 'release',
                        text: `gate ${rel.st} released by ${rel.by}`,
                        step: rel.st, event: rel.by,
                        cause_id: (rel.id !== '') ? rel.id : undefined,
                        cause_src: (rel.src !== '') ? rel.src : undefined,
                        mission: s.mission_id ?? undefined,
                    }, t_ms, clock);
                } else {
                    // no matching rel block (the hold closed for another
                    // reason) — still name the step that closed, so the
                    // graph binds the release to the real open step node
                    // instead of minting an anonymous one
                    const held_step = prev.wait_key!.split('|')[0];
                    this.fn_push(run, unit, {
                        kind: 'gate', gate: 'release',
                        text: `gate ${held_step} released`,
                        step: held_step,
                        mission: s.mission_id ?? undefined,
                    }, t_ms, clock);
                }
            }
        }
        if (prev.pause !== s.pause) {
            this.fn_push(run, unit, {
                kind: 'pause',
                text: s.pause !== null ? `paused ${s.pause}` : 'resumed',
                pause: s.pause ?? undefined,
                mission: s.mission_id ?? undefined,
            }, t_ms, clock);
        }
        if (prev.error !== s.error && s.error !== null) {
            this.fn_push(run, unit, {
                kind: 'fault', text: `fault ${s.error}`,
                mission: s.mission_id ?? undefined,
            }, t_ms, clock);
        }
        const sensors_key = s.sensors
            .map((sl) => `${sl.m}:${sl.st}:${sl.step ?? ''}:${sl.act ?? 0}`).join(',');
        if (prev.sensors_key !== sensors_key) {
            this.fn_push(run, unit, {
                kind: 'sensor',
                text: `sensors ${s.sensors.map((sl) => `${sl.m}=${sl.st}`).join(' ') || 'none'}`,
                sensors: s.sensors
                    .filter((sl) => sl !== null && typeof sl === 'object')
                    .map((sl) => ({ m: sl.m, st: sl.st })),
            }, t_ms, clock);
        }
        const approvals_key = s.approvals.map((a) => a.req).join(',');
        if (prev.approvals_key !== approvals_key) {
            const prev_set = new Set(prev.approvals_key === '' ? [] : prev.approvals_key.split(','));
            for (const a of s.approvals) {
                if (prev_set.has(a.req) === true) continue;
                this.fn_push(run, unit, {
                    kind: 'approval', event: a.kind,
                    // a.summary already leads with the verb
                    // ('activate orbit_found…') — don't repeat it
                    text: `approval ${a.summary.startsWith(`${a.kind} `)
                        ? a.summary : `${a.kind} ${a.summary}`}`,
                    mission: a.mission,
                }, t_ms, clock);
            }
        }
        const sep_key = s.sep.map((h) => h.party).sort().join(',');
        if (prev.sep_key !== sep_key) {
            this.fn_push(run, unit, {
                kind: 'sep',
                text: s.sep.length > 0
                    ? `sep_alert ${s.sep.map((h) => `${h.party} h=${h.h} v=${h.v}`).join(' ')}`
                    : 'sep clear',
            }, t_ms, clock);
        }

        unit.c_prev = {
            state: s.state, mission_id: s.mission_id, step_id: s.step_id,
            wait_key, pause: s.pause, error: s.error,
            sensors_key, approvals_key, sep_key,
        };
        unit.version++;
        this.fn_touch(run, p_rx_ms);
        return true;
    }

    /**
     * One 1092 roster entry ({senderID, entry, receivedAt} — the runtime
     * payload). Positions grow the 10-minute trail. Returns true when
     * the store changed.
     */
    fn_noteRoster(p_data: { senderID?: string; entry?: RosterPayload; receivedAt?: number; name?: string; vehicle_class?: string },
        p_fleet_ms: number | null): boolean {
        const ms = p_data?.entry;
        if (ms === null || ms === undefined || typeof ms !== 'object' || ms.v !== 1) return false;
        const src = ms.src;
        if (typeof src !== 'string' || src === '' || src !== p_data.senderID) return false;
        if (typeof ms.run !== 'string' || ms.run === '') return false;
        const rx_ms = (typeof p_data.receivedAt === 'number') ? p_data.receivedAt : 0;

        const run = this.fn_runFor(ms.run, true);
        if (run === undefined) return false;
        if (typeof ms.op === 'string' && ms.op !== '') run.operation_name = ms.op;
        if (typeof ms.oh === 'string' && ms.oh !== '') run.operation_hash = ms.oh;
        const unit = this.fn_unitFor(run, src, true);
        if (unit === undefined) return false;
        this.m_party_run.set(src, ms.run);
        if (typeof p_data.name === 'string' && p_data.name !== '') unit.name = p_data.name;
        if (typeof p_data.vehicle_class === 'string' && p_data.vehicle_class !== '') {
            unit.vehicle_class = p_data.vehicle_class;
        }
        const prev_rx = unit.roster?.received_at_ms ?? -1;
        if (prev_rx > rx_ms) return false;    // out-of-order replay

        const entry: RunUnitRoster = {
            party_id: src,
            operation_name: fn_str(ms.op) ?? '',
            operation_hash: fn_str(ms.oh) ?? '',
            run_id: ms.run,
            role: fn_str(ms.role) ?? '',
            supervisor_state: fn_str(ms.st) ?? '',
            mission_id: fn_str(ms.mis) ?? '',
            mission_state: fn_str(ms.mst) ?? '',
            battery_pct: (typeof ms.bat === 'number') ? ms.bat : -1,
            fleet_time_ms: (typeof ms.t === 'number') ? ms.t : 0,
            clock_quality: (typeof ms.tq === 'number') ? ms.tq : 0,
            clock_error_ms: (typeof ms.terr === 'number') ? ms.terr : 0,
            received_at_ms: rx_ms,
        };
        if (Array.isArray(ms.pos)) entry.position = ms.pos;
        if (typeof ms.hdg === 'number') entry.heading = ms.hdg;
        if (typeof ms.fly === 'boolean') entry.is_flying = ms.fly;
        if (typeof ms.arm === 'boolean') entry.is_armed = ms.arm;
        if (typeof ms.ph === 'string') entry.phase_id = ms.ph;
        if (ms.oend === true) entry.operation_ended = true;
        if (typeof ms.hz === 'number' && ms.hz > 0) entry.roster_rate_hz = ms.hz;
        if (Array.isArray(ms.sensors)) entry.sensor_missions = ms.sensors;
        if (typeof ms.al === 'number') entry.altitude_layer = ms.al;
        if (ms.stc === true) entry.is_static = true;
        entry.pos_age_s = (typeof ms.pa === 'number' && ms.pa >= 0) ? ms.pa : null;
        unit.roster = entry;

        // the trail: append on a real move (>= ~11 cm) or >= 5 s silence
        if (Array.isArray(ms.pos) && ms.pos.length >= 2 &&
            typeof ms.pos[0] === 'number' && typeof ms.pos[1] === 'number') {
            const pos: [number, number, number] = [
                ms.pos[0], ms.pos[1], (typeof ms.pos[2] === 'number') ? ms.pos[2] : 0];
            const last = unit.trail[unit.trail.length - 1];
            const t_ms = (p_fleet_ms !== null && p_fleet_ms > 0) ? p_fleet_ms : rx_ms;
            const clock: RunClockKind = (p_fleet_ms !== null && p_fleet_ms > 0) ? 'fleet' : 'local';
            if (last === undefined ||
                Math.abs(last.pos[0] - pos[0]) > 1e-6 ||
                Math.abs(last.pos[1] - pos[1]) > 1e-6 ||
                t_ms - last.t_ms >= 5000) {
                unit.trail.push({ pos, t_ms, clock });
                // window + hard cap
                while (unit.trail.length > 0 &&
                    (unit.trail.length > RUN_TRAIL_MAX ||
                     t_ms - unit.trail[0].t_ms > RUN_TRAIL_WINDOW_MS)) {
                    unit.trail.shift();
                }
            }
        }

        unit.version++;
        this.fn_touch(run, rx_ms);
        return true;
    }

    /**
     * One 1090 fleet envelope ({entry, senderID, receivedAt}). Emitted
     * events mark the sender's row; the run keeps the full marker list
     * (bounded). Returns true when the store changed.
     */
    fn_noteEvent(p_data: { senderID?: string; entry?: any; receivedAt?: number }): boolean {
        const env = p_data?.entry;
        if (env === null || typeof env !== 'object' || env.v !== 1) return false;
        if (typeof env.src !== 'string' || env.src === '' || env.src !== p_data.senderID) return false;
        if (typeof env.run !== 'string' || env.run === '') return false;
        if (typeof env.n !== 'string' || env.n === '') return false;
        const rx_ms = (typeof p_data.receivedAt === 'number') ? p_data.receivedAt : 0;
        const has_fleet = typeof env.t === 'number' && env.t > 0;
        const t_ms = has_fleet ? env.t : rx_ms;
        const clock: RunClockKind = has_fleet ? 'fleet' : 'local';

        const run = this.fn_runFor(env.run, true);
        if (run === undefined) return false;
        run.events.push({
            t_ms, clock, src: env.src, name: env.n,
            id: (typeof env.id === 'string') ? env.id : '',
            relayed: typeof env.rl === 'string' && env.rl !== '',
            summary: fn_eventSummary(env.p),
            tgt: (typeof env.tgt === 'string') ? env.tgt : '',
        });
        if (run.events.length > RUN_EVENTS_MAX) {
            const drop = run.events.length - RUN_EVENTS_MAX;
            run.events.splice(0, drop);
            run.events_dropped += drop;
        }

        const unit = this.fn_unitFor(run, env.src, true);
        if (unit !== undefined) {
            this.fn_push(run, unit, {
                kind: 'event', event: env.n,
                text: (typeof env.rl === 'string' && env.rl !== '')
                    ? `relay ${env.n}` : `emit ${env.n}`,
                mission: unit.status.mission_id ?? undefined,
            }, t_ms, clock);
        }
        this.fn_touch(run, rx_ms);
        return true;
    }

    /**
     * P6-07: a GCS operator action worth the event log (approval
     * decisions, run control, sector releases, manual fires). Fed by
     * js_gcsJournal.fn_noteOperator so every journalled action lands
     * here once — the mark's name is 'operator', summary the text.
     */
    fn_noteOp(p_run_id: string, p_text: string, p_t_ms: number,
        p_clock: RunClockKind): boolean {
        if (typeof p_run_id !== 'string' || p_run_id === '') return false;
        if (typeof p_text !== 'string' || p_text === '') return false;
        const run = this.fn_runFor(p_run_id, true);
        if (run === undefined) return false;
        run.events.push({
            t_ms: p_t_ms, clock: p_clock, src: 'gcs',
            name: 'operator', id: '', relayed: false,
            summary: p_text, tgt: '',
        });
        if (run.events.length > RUN_EVENTS_MAX) {
            const drop = run.events.length - RUN_EVENTS_MAX;
            run.events.splice(0, drop);
            run.events_dropped += drop;
        }
        this.fn_touch(run, p_t_ms);
        return true;
    }

    /** a world-model reset: empty every run's target table. */
    fn_noteTargetsCleared(p_rx_ms: number): boolean {
        let changed = false;
        for (const run of this.m_runs.values()) {
            if (run.targets.length > 0) {
                run.targets = [];
                this.fn_touch(run, p_rx_ms);
                changed = true;
            }
        }
        return changed;
    }

    /** the world-model's recomputed target table for a run. */
    fn_noteTargets(p_run_id: string, p_targets: readonly WmTarget[],
        p_rx_ms: number): boolean {
        if (typeof p_run_id !== 'string' || p_run_id === '') return false;
        const run = this.fn_runFor(p_run_id, true);
        if (run === undefined) return false;
        run.targets = Array.isArray(p_targets) ? p_targets : [];
        this.fn_touch(run, p_rx_ms);
        return true;
    }

    /* ---------------------------------------------------------- reads */

    fn_run(p_run_id: string): RunState | null {
        return this.m_runs.get(p_run_id) ?? null;
    }

    /** every known run, newest traffic first. */
    fn_runs(): { run_id: string; operation_name: string; last_rx_ms: number }[] {
        return [...this.m_runs.values()]
            .map((r) => ({ run_id: r.run_id, operation_name: r.operation_name, last_rx_ms: r.last_rx_ms }))
            .sort((a, b) => b.last_rx_ms - a.last_rx_ms);
    }

    /** the run with the newest traffic (the default tab shows it). */
    fn_activeRun(): string | null {
        const runs = this.fn_runs();
        return runs.length > 0 ? runs[0].run_id : null;
    }

    fn_unit(p_run_id: string, p_party: string): RunUnit | null {
        return this.m_runs.get(p_run_id)?.units.get(p_party) ?? null;
    }

    /** the run a party last announced (the deploy restore path). */
    fn_runOfParty(p_party: string): string | null {
        return this.m_party_run.get(p_party) ?? null;
    }

    /**
     * Drain the dirty set — the impure wrapper calls this once per
     * flush window (RUN_FLUSH_MS) so listeners see <= 5 updates/s.
     */
    fn_takeDirty(): string[] {
        const out = [...this.m_dirty];
        this.m_dirty.clear();
        return out;
    }

    fn_clear(): void {
        this.m_runs.clear();
        this.m_party_run.clear();
        this.m_dirty.clear();
    }
}
