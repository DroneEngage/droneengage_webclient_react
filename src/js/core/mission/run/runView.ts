/**
 * TASK-P6-06 — runView: the read-side projections the Run tab renders.
 *
 * Every function is pure over the CRunStore records: the banner counts
 * (phase vote over roster `ph`, alive/stale/lost, targets by state,
 * pending approvals), the attention-sorted vehicle cards, and the Gantt
 * timeline rows (mission bars + sensor lane + gate-hold spans + pause
 * spans + event/fault marks) built from the per-unit history. The
 * journal helpers parse 1088 lines ("<unix_ms> <eng> <mis|-> <seq|->
 * <KIND> <text>", CLOCK lines carry fleet_minus_unix_ms) so the hover
 * tooltip and the journal-ordering check share one reader.
 *
 * Pure module — no DOM, no timers, no session.
 */

import { fn_fleetOpStatus, type FleetOpVoter } from '../../fleet/fleetOpStatus';
import {
    FLEET_ROSTER_HZ_DEFAULT, fn_fleetPeerState, type FleetPeerState,
} from '../../fleet/fleetRoster';
import type {
    RunHistoryEntry, RunHistoryKind, RunState, RunUnit,
} from './runStore';
import type { LaunchStatusView } from '../deploy/launchAuth';
import { fn_mapMissionColor } from '../workspace/mapProjection';

/* ------------------------------------------------------------------ *
 *  Phase banner                                                       *
 * ------------------------------------------------------------------ */

export interface RunBanner {
    run_id: string;
    operation_name: string;
    /** majority phase id of the alive peers (null: none / no majority). */
    phase: string | null;
    /** no majority, or an alive unit disagrees with the majority. */
    diverged: boolean;
    /** the operation end condition fired (majority / any unit). */
    ended: boolean;
    alive: number;
    stale: number;
    lost: number;
    /** target state -> count ('candidate'|'confirmed'|'dismissed'|'served'). */
    targets: { [state: string]: number };
    /** pending approval requests across the run's units. */
    approvals: number;
    /** fleet ms the run's first traffic was seen (elapsed clock base). */
    first_fleet_ms: number | null;
}

export function fn_runBanner(p_run: RunState, p_now_ms: number): RunBanner {
    const units = [...p_run.units.values()];
    const voters: FleetOpVoter[] = [];
    const counts = { alive: 0, stale: 0, lost: 0 };
    let approvals = 0;
    let first_fleet_ms: number | null = null;
    for (const u of units) {
        const state = fn_runPeerState(u, p_now_ms);
        counts[state]++;
        if (state === 'alive') {
            // the unit's own 1087 phase when present — the roster row
            // carries the same field but the status is fresher
            voters.push({
                party_id: u.party_id,
                phase_id: u.status.phase_id ?? u.roster?.phase_id,
                operation_ended: u.status.operation_ended === true ||
                    u.roster?.operation_ended === true,
            });
        }
        approvals += u.status.approvals.length;
        if (u.status.status_fleet_ms !== null &&
            (first_fleet_ms === null || u.status.status_fleet_ms < first_fleet_ms)) {
            first_fleet_ms = u.status.status_fleet_ms;
        }
        if (u.roster !== null && u.roster.fleet_time_ms > 0 &&
            (first_fleet_ms === null || u.roster.fleet_time_ms < first_fleet_ms)) {
            first_fleet_ms = u.roster.fleet_time_ms;
        }
    }
    const op = fn_fleetOpStatus(voters, null);
    // the run view has no "self" — flag divergence whenever an alive unit
    // disagrees with the majority phase too
    const diverged = op.diverged || (op.phase !== null &&
        voters.some((v) => typeof v.phase_id === 'string' &&
            v.phase_id !== '' && v.phase_id !== op.phase));
    const targets: { [state: string]: number } = {};
    for (const t of p_run.targets) {
        targets[t.st] = (targets[t.st] ?? 0) + 1;
    }
    return {
        run_id: p_run.run_id,
        operation_name: p_run.operation_name,
        phase: op.phase, diverged, ended: op.ended,
        alive: counts.alive, stale: counts.stale, lost: counts.lost,
        targets, approvals, first_fleet_ms,
    };
}

/** peer state of one run unit at `now` (roster receive age; status-only
 *  units count as stale — the roster heartbeat is the liveness signal). */
export function fn_runPeerState(p_unit: RunUnit, p_now_ms: number): FleetPeerState {
    if (p_unit.roster === null) {
        return (p_unit.status.has_status === true &&
            p_now_ms - p_unit.status.status_rx_ms <= 30000 / FLEET_ROSTER_HZ_DEFAULT)
            ? 'stale' : 'lost';
    }
    return fn_fleetPeerState(p_unit.roster.received_at_ms, p_now_ms,
        p_unit.roster.roster_rate_hz);
}

/* ------------------------------------------------------------------ *
 *  Vehicle cards                                                      *
 * ------------------------------------------------------------------ */

/** attention rank — smaller sorts first (FAULT, lost, low margin,
 *  pending approval, stale, then everyone else). */
export type RunAttention = 'fault' | 'lost' | 'margin' | 'approval' | 'stale' | 'ok';

export interface RunCardRow {
    party_id: string;
    /** P6-07: the run this card belongs to (the actions' 1086/1094 run). */
    run_id: string;
    name: string;
    role: string;
    vehicle_class: string;
    is_static: boolean;
    peer_state: FleetPeerState;
    attention: RunAttention;
    /** engine state badge text ('' when the unit never sent 1087). */
    engine_state: string;
    mission_id: string;
    mission_state: string;
    step_id: string;
    seq: number | null;
    wait_text: string;              // "waiting <event>" / ''
    stack_depth: number;
    sensors: { mission: string; step: string; state: string; left_s: number | null }[];
    /** P6-07: the pause reason while the engine is PAUSED (null = not). */
    pause: string | null;
    /** MP-0265: the pause's vehicle hold is believed in force (sv.hold). */
    hold: boolean;
    /** MP-0268: the last refused supervisor action (sv.aerr); null while
     *  none is pending. */
    action_error: { a: string; text: string; by: string; t: number } | null;
    /** P6-07: the package's activatable mission ids (sv.missions). */
    missions: string[];
    battery_pct: number;            // -1 = unknown
    /** endurance estimate (s) the unit's battery still affords — the
     *  impure layer computes it (needs the compiled package); null when
     *  unknown. */
    endurance_s: number | null;
    /** remaining-work estimate (s) from the live cursor; null when the
     *  mission cannot be estimated. */
    work_s: number | null;
    /** red flag: the remaining work outlasts the battery margin. */
    margin_short: boolean;
    link: { via_srv: number; via_p2p: number; p2p: boolean; delivered_pct: number | null } | null;
    clock_quality: number | null;   // roster tq (null: no roster yet)
    altitude_layer: number | null;  // roster al
    last_age_ms: number;            // newest of roster/status age
    sep: { party: string; h: number; v: number }[];
    approvals: number;
    /** P4F-06: the unit's launch-grant view (null = no launch envelope). */
    launch: LaunchStatusView | null;
    fences: number | null;
    caps_ok: boolean | null;
    wm_div: string[];
    position?: number[];
    /** roster pa — seconds since the unit's last module-reported position
     *  fix (null while fresh); pos_stale = a stale position rides the
     *  roster right now. A stale `pa` alone never marks the card static. */
    pos_age_s: number | null;
    pos_stale: boolean;
}

function fn_attentionRank(p: RunAttention): number {
    switch (p) {
        case 'fault': return 0;
        case 'lost': return 1;
        case 'margin': return 2;
        case 'approval': return 3;
        case 'stale': return 4;
        default: return 9;
    }
}

/**
 * The card rows of one run, attention-sorted. `p_endurance` is a lookup
 * the impure layer provides: (unit) -> {endurance_s, work_s} | null —
 * it needs the compiled package, so the pure view never compiles.
 */
export function fn_cardRows(p_run: RunState, p_now_ms: number,
    p_endurance?: (u: RunUnit) => { endurance_s: number | null; work_s: number | null } | null): RunCardRow[] {
    const rows: RunCardRow[] = [];
    for (const u of p_run.units.values()) {
        const s = u.status;
        const peer_state = fn_runPeerState(u, p_now_ms);
        const endurance = (typeof p_endurance === 'function') ? p_endurance(u) : null;
        const endurance_s = endurance?.endurance_s ?? null;
        const work_s = endurance?.work_s ?? null;
        const margin_short = (endurance_s !== null && work_s !== null && work_s > endurance_s);
        let attention: RunAttention = 'ok';
        if (s.state === 'FAULT') attention = 'fault';
        else if (peer_state === 'lost') attention = 'lost';
        else if (margin_short === true) attention = 'margin';
        else if (s.approvals.length > 0) attention = 'approval';
        else if (peer_state === 'stale') attention = 'stale';

        const bus = s.bus;
        const link = (bus !== null && typeof bus === 'object')
            ? {
                via_srv: (typeof bus.via?.srv === 'number') ? bus.via.srv
                    : (typeof bus.in === 'number' ? bus.in : 0),
                via_p2p: (typeof bus.via?.p2p === 'number') ? bus.via.p2p : 0,
                p2p: (typeof bus.via?.p2p === 'number' && bus.via.p2p > 0),
                delivered_pct: (typeof bus.out === 'number' && bus.out > 0 &&
                    typeof bus.undelivered === 'number')
                    ? Math.max(0, Math.round(100 * (1 - bus.undelivered / bus.out)))
                    : null,
            }
            : null;
        const last_rx = Math.max(s.status_rx_ms, u.roster?.received_at_ms ?? 0);
        rows.push({
            party_id: u.party_id,
            run_id: p_run.run_id,
            name: u.name !== '' ? u.name : u.party_id,
            role: s.role ?? u.roster?.role ?? '',
            vehicle_class: u.vehicle_class,
            is_static: u.roster?.is_static === true || u.vehicle_class === 'static',
            peer_state,
            attention,
            engine_state: s.state ?? '',
            mission_id: s.mission_id ?? '',
            mission_state: s.mission_state ?? '',
            step_id: s.step_id ?? '',
            seq: s.seq,
            wait_text: (s.wait !== null)
                ? `waiting ${s.wait.event} (${Math.round(s.wait.since)}s)` : '',
            stack_depth: s.stack.length,
            sensors: s.sensors.map((sl) => ({
                mission: sl.m, step: sl.step ?? '', state: sl.st,
                left_s: (typeof sl.left_s === 'number') ? sl.left_s : null,
            })),
            pause: s.pause,
            hold: s.hold === true,
            action_error: s.action_error,
            missions: s.missions,
            battery_pct: u.roster?.battery_pct ?? -1,
            endurance_s, work_s, margin_short,
            link,
            clock_quality: (u.roster !== null) ? u.roster.clock_quality : null,
            altitude_layer: (u.roster !== null && typeof u.roster.altitude_layer === 'number')
                ? u.roster.altitude_layer : null,
            last_age_ms: last_rx > 0 ? Math.max(0, p_now_ms - last_rx) : -1,
            sep: s.sep,
            approvals: s.approvals.length,
            launch: s.launch,
            fences: s.fences,
            caps_ok: s.caps_ok,
            wm_div: s.wm_div,
            position: u.roster?.position,
            pos_age_s: (u.roster !== null && typeof u.roster.pos_age_s === 'number')
                ? u.roster.pos_age_s : null,
            pos_stale: (u.roster !== null && typeof u.roster.pos_age_s === 'number'),
        });
    }
    rows.sort((a, b) => {
        const r = fn_attentionRank(a.attention) - fn_attentionRank(b.attention);
        if (r !== 0) return r;
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
    });
    return rows;
}

/* ------------------------------------------------------------------ *
 *  Timeline (Gantt)                                                   *
 * ------------------------------------------------------------------ */

export interface RunTimelineBar {
    /** 'mission' | 'sensor' | 'gate' | 'pause'. */
    kind: 'mission' | 'sensor' | 'gate' | 'pause';
    label: string;
    mission?: string;
    step?: string;
    color: string;
    t0: number;
    /** null while the span is still open. */
    t1: number | null;
    /** still open at p_t_end (a running span renders a pulse edge). */
    open?: boolean;
}

export interface RunTimelineMark {
    t: number;
    clock: 'fleet' | 'local';
    kind: RunHistoryKind;
    text: string;
}

export interface RunTimelineRow {
    party_id: string;
    name: string;
    role: string;
    peer_state: FleetPeerState;
    engine_state: string;
    /** nav-lane mission bars. */
    bars: RunTimelineBar[];
    /** the sensor-lane sub-row (empty when the unit has none). */
    sensor_bars: RunTimelineBar[];
    /** point marks (events, faults, approvals, sep, step, pause edges). */
    marks: RunTimelineMark[];
}

function fn_colorFor(p_role: string, p_mission: string): string {
    return fn_mapMissionColor(p_role || '?', p_mission || '?');
}

/**
 * Build one unit's timeline row out of its history, clipped to
 * [t0, t1]. `p_t_end` closes still-open spans (follow-now's "now").
 * Entries outside the window still count — a span opened before t0
 * renders clipped to the left edge.
 */
export function fn_timelineRow(p_unit: RunUnit, p_now_ms: number,
    p_t0: number, p_t1: number, p_t_end: number): RunTimelineRow {
    const bars: RunTimelineBar[] = [];
    const sensor_bars: RunTimelineBar[] = [];
    const marks: RunTimelineMark[] = [];
    let open_mission: RunTimelineBar | null = null;
    let open_gate: RunTimelineBar | null = null;
    let open_pause: RunTimelineBar | null = null;
    /** sensor mission -> open sensor bar. */
    const open_sensor = new Map<string, RunTimelineBar>();
    const role = p_unit.status.role ?? p_unit.roster?.role ?? '';

    const clipBar = (bar: RunTimelineBar, out: RunTimelineBar[]) => {
        const end = Math.min(bar.t1 ?? p_t_end, p_t1);
        if (end < p_t0 || bar.t0 > p_t1 || end < bar.t0) return;
        out.push({
            ...bar,
            t0: Math.max(bar.t0, p_t0),
            t1: end,
            open: bar.t1 === null,
        });
    };
    const clip = (bar: RunTimelineBar) => clipBar(bar, bars);
    const clipSensor = (bar: RunTimelineBar) => clipBar(bar, sensor_bars);

    for (const e of p_unit.history) {
        switch (e.kind) {
            case 'mission':
                if (open_mission !== null) { open_mission.t1 = e.t_ms; clip(open_mission); open_mission = null; }
                if (typeof e.mission === 'string' && e.mission !== '') {
                    open_mission = {
                        kind: 'mission', label: e.mission, mission: e.mission,
                        color: fn_colorFor(role, e.mission), t0: e.t_ms, t1: null,
                    };
                }
                break;
            case 'gate':
                if (e.gate === 'open') {
                    if (open_gate !== null) { open_gate.t1 = e.t_ms; clip(open_gate); }
                    open_gate = {
                        kind: 'gate', label: e.event ?? e.step ?? 'gate',
                        step: e.step, color: '#f0ad4e', t0: e.t_ms, t1: null,
                    };
                } else if (open_gate !== null) {
                    open_gate.t1 = e.t_ms; clip(open_gate); open_gate = null;
                }
                break;
            case 'pause':
                if (typeof e.pause === 'string' && e.pause !== '') {
                    if (open_pause !== null) { open_pause.t1 = e.t_ms; clip(open_pause); }
                    open_pause = {
                        kind: 'pause', label: e.pause,
                        color: '#8a6dbb', t0: e.t_ms, t1: null,
                    };
                } else if (open_pause !== null) {
                    open_pause.t1 = e.t_ms; clip(open_pause); open_pause = null;
                }
                marks.push({ t: e.t_ms, clock: e.clock, kind: e.kind, text: e.text });
                break;
            case 'sensor': {
                // rebuild the open sensor bars from the slot snapshot the
                // entry carried (status.sensors is the *latest* — wrong here)
                const live = new Map<string, RunTimelineBar>();
                for (const sl of (e.sensors ?? [])) {
                    const prev = open_sensor.get(sl.m);
                    live.set(sl.m, prev ?? {
                        kind: 'sensor', label: sl.m, mission: sl.m,
                        color: fn_colorFor(role, sl.m), t0: e.t_ms, t1: null,
                    });
                }
                for (const [m, bar] of open_sensor) {
                    if (live.has(m) === true) continue;
                    bar.t1 = e.t_ms; clipSensor(bar);
                }
                open_sensor.clear();
                for (const [m, bar] of live) open_sensor.set(m, bar);
                break;
            }
            case 'state':
                if (e.state === 'FAULT' || e.state === 'STOPPED' || e.state === 'COMPLETED') {
                    marks.push({ t: e.t_ms, clock: e.clock, kind: e.kind, text: e.text });
                }
                break;
            default:
                marks.push({ t: e.t_ms, clock: e.clock, kind: e.kind, text: e.text });
                break;
        }
    }
    if (open_mission !== null) clip(open_mission);
    if (open_gate !== null) clip(open_gate);
    if (open_pause !== null) clip(open_pause);
    for (const bar of open_sensor.values()) clipSensor(bar);

    return {
        party_id: p_unit.party_id, name: p_unit.name !== '' ? p_unit.name : p_unit.party_id,
        role, peer_state: fn_runPeerState(p_unit, p_now_ms),
        engine_state: p_unit.status.state ?? '',
        bars, sensor_bars, marks,
    };
}

/** every row of the run (attention order like the cards). */
export function fn_timelineRows(p_run: RunState, p_now_ms: number,
    p_t0: number, p_t1: number, p_t_end: number): RunTimelineRow[] {
    const rows = [...p_run.units.values()]
        .map((u) => fn_timelineRow(u, p_now_ms, p_t0, p_t1, p_t_end));
    rows.sort((a, b) => (a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)));
    return rows;
}

/** the run's time extent: first/last stamp seen on history + events. */
export function fn_timelineExtent(p_run: RunState): { t0: number; t1: number } | null {
    let t0 = 0;
    let t1 = 0;
    const note = (t: number) => {
        if (t0 === 0 || t < t0) t0 = t;
        if (t > t1) t1 = t;
    };
    for (const u of p_run.units.values()) {
        for (const e of u.history) note(e.t_ms);
    }
    for (const e of p_run.events) note(e.t_ms);
    return (t1 > 0) ? { t0, t1 } : null;
}

/* ------------------------------------------------------------------ *
 *  Journal lines (1088)                                               *
 * ------------------------------------------------------------------ */

/** one parsed journal line (KIND is the journal's own taxonomy). */
export interface RunJournalLine {
    unix_ms: number;
    engine_state: string;
    mission: string | null;
    seq: number | null;
    kind: string;               // RUN/ACTIVATE/PREEMPT/…/CLOCK/NOTE
    text: string;
    /** CLOCK lines: the vehicle's fleet-minus-unix offset at write time. */
    fleet_minus_unix_ms?: number;
}

/**
 * Parse one 1088 journal line ("<unix_ms> <st> <mis|-> <seq|-> <KIND>
 * <text>"). Returns null on a line that doesn't match — pre-run or
 * free-form lines are kept as kind 'NOTE'.
 */
export function fn_parseJournalLine(p_line: string): RunJournalLine | null {
    const m = /^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+([A-Z_]+)\s?(.*)$/.exec(p_line);
    if (m === null) return null;
    const out: RunJournalLine = {
        unix_ms: parseInt(m[1], 10),
        engine_state: m[2],
        mission: (m[3] === '-') ? null : m[3],
        seq: (m[4] === '-') ? null : parseInt(m[4], 10),
        kind: m[5],
        text: m[6] ?? '',
    };
    if (out.kind === 'CLOCK') {
        const d = /fleet_minus_unix_ms=(-?\d+)/.exec(out.text);
        if (d !== null) out.fleet_minus_unix_ms = parseInt(d[1], 10);
    }
    return out;
}

/**
 * Journal lines -> fleet-ms stamps: walk the page tracking the newest
 * CLOCK offset (fleet_minus_unix_ms); a line's stamp is unix + the
 * offset in force, else `p_default_offset_ms` (the GCS fleet clock's
 * fleet-minus-unix estimate, 0 when unsynced).
 */
export function fn_journalFleetMs(p_lines: readonly (RunJournalLine | string)[],
    p_default_offset_ms: number): { t_ms: number; line: RunJournalLine }[] {
    let offset = p_default_offset_ms;
    const out: { t_ms: number; line: RunJournalLine }[] = [];
    for (const raw of p_lines) {
        const line = (typeof raw === 'string') ? fn_parseJournalLine(raw) : raw;
        if (line === null) continue;
        if (line.kind === 'CLOCK' && typeof line.fleet_minus_unix_ms === 'number') {
            offset = line.fleet_minus_unix_ms;
        }
        out.push({ t_ms: line.unix_ms + offset, line });
    }
    return out;
}

/** journal kinds that map onto a run-history entry kind (the SAR
 *  ordering check pairs them up). */
const JOURNAL_TO_HISTORY: { [kind: string]: RunHistoryKind } = {
    ACTIVATE: 'mission', RESUME: 'mission', PREEMPT: 'mission',
    RUN: 'state', MODE: 'state', PAUSE: 'pause', GUIDED: 'pause',
    FAULT: 'fault', ERROR: 'fault',
    EMIT: 'event', EVENT_IN: 'event', TRIGGER: 'event', SUPPRESS: 'event',
    ACTION: 'event',
    GATE_RELEASE: 'gate', GATE_TIMEOUT: 'gate', BRANCH: 'gate',
    HANDLER: 'event',
};

/**
 * The run-history entries one unit's journal page justifies, in journal
 * order — (kind, mission) pairs used by the ordering check.
 */
export function fn_journalSemantics(p_lines: readonly string[]): { kind: RunHistoryKind; mission: string | null; seq: number | null }[] {
    const out: { kind: RunHistoryKind; mission: string | null; seq: number | null }[] = [];
    for (const raw of p_lines) {
        const line = fn_parseJournalLine(raw);
        if (line === null) continue;
        const kind = JOURNAL_TO_HISTORY[line.kind];
        if (kind === undefined) continue;
        out.push({ kind, mission: line.mission, seq: line.seq });
    }
    return out;
}

/**
 * Order check (acceptance): the run store's history for a unit must
 * appear in the journal in the same order. For each pair of consecutive
 * history entries whose kinds the journal records, the FIRST journal
 * line matching each entry's kind+mission must occur in non-decreasing
 * journal order — the timeline plots the same sequence the journal
 * wrote. Returns the mismatched pair's indices or null.
 */
export function fn_historyMatchesJournal(p_history: readonly RunHistoryEntry[],
    p_journal: readonly string[]): { h_index: number; j_detail: string } | null {
    const semantics = fn_journalSemantics(p_journal);
    // first journal index carrying each (kind|mission) signature
    const first_at = new Map<string, number>();
    semantics.forEach((s, i) => {
        const key = `${s.kind}|${s.mission ?? ''}`;
        if (first_at.has(key) === false) first_at.set(key, i);
    });
    let last_j = -1;
    for (let i = 0; i < p_history.length; ++i) {
        const e = p_history[i];
        if (e.kind !== 'mission' && e.kind !== 'state' && e.kind !== 'pause' &&
            e.kind !== 'fault' && e.kind !== 'gate' && e.kind !== 'event') continue;
        const key = `${e.kind}|${e.mission ?? ''}`;
        const j = first_at.get(key);
        if (j === undefined) continue;      // a kind the journal never logged
        if (j < last_j) {
            return { h_index: i, j_detail: `history[${i}] ${e.kind}:${e.mission ?? ''} maps to journal[${j}] < journal[${last_j}]` };
        }
        last_j = j;
    }
    return null;
}
