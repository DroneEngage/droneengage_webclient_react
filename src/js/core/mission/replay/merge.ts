/**
 * TASK-P6-08 — merge.ts: the pure replay core.
 *
 * Per-unit 1088 journals (downloaded from the vehicles or loaded from
 * the cloud as `de_journal` rows) are stamped onto the fleet clock with
 * the journal's own CLOCK lines (CLOCK.md: nearest preceding
 * fleet_minus_unix_ms; before the first CLOCK the first offset; a
 * journal without CLOCK lines is stamped on system time and flagged
 * `clock: unsynced`), folded into the same RunHistoryEntry vocabulary
 * the live run store produces (P6-06), and merged into one ordered
 * stream (ties: fleet ms, then unit id, then journal line index).
 *
 * `fn_replayRun(model, t)` projects the merged model into a RunState-
 * shaped record at instant t so the P6-06 views (banner/cards/
 * timeline) render replayed state unchanged — every journal line
 * carries the writer's (engine state, mission, seq) cursor, so the
 * reconstructed status sequence equals the journal's by construction.
 *
 * Data linking: POS lines (the GCS journal's roster samples) rebuild
 * per-unit trails; EVENT_IN lines carrying `pos=`/`file=`/`tid=` (the
 * GCS journal logs 1090 payloads the vehicle lines omit) become the
 * photo/detection pins; WM_NEW/WM_UPDATE/WM_STATE rebuild the target
 * table over time. OPERATOR lines collect the GCS's actions for the
 * debrief report.
 *
 * Pure module — no DOM, no timers, no sockets, no session.
 */

import {
    fn_parseJournalLine, type RunJournalLine,
} from '../run/runView';
import type {
    RunHistoryEntry, RunState, RunTrailPoint, RunUnit,
    RunUnitStatus, RunEventMark, RunClockKind,
} from '../run/runStore';
import type { SupervisorRelease } from '../../protocol/messages';
import type { WmTarget } from '../worldModel';

/* ------------------------------------------------------------------ *
 *  Inputs                                                             *
 * ------------------------------------------------------------------ */

/** one journal to merge — a vehicle's 1088 page or the GCS journal
 *  (unit 'gcs'). */
export interface ReplayJournalSource {
    unit: string;                    // party id; 'gcs' for the GCS journal
    lines: readonly string[];
    name?: string;
    role?: string;
    vehicle_class?: string;
}

/** a journal line stamped on the fleet axis. */
export interface ReplayStampedLine {
    unit: string;
    /** line index inside its own journal (deterministic tie-break). */
    index: number;
    unix_ms: number;
    t_ms: number;                    // fleet ms when synced, else unix_ms
    clock: RunClockKind;
    line: RunJournalLine;
}

/** per-unit clock quality, kept for the meta.clock upload field. */
export interface ReplayUnitClock {
    synced: boolean;                 // at least one CLOCK line seen
    tq_max: number;                  // best fleet-clock quality journaled
    err_ms_max: number;              // worst journaled clock error
    offsets: number;                 // CLOCK lines seen (offset changes)
}

/* ------------------------------------------------------------------ *
 *  Stamping (CLOCK.md)                                                *
 * ------------------------------------------------------------------ */

const RE_CLOCK_TQ = /(?:^|\s)tq=(\d+)/;
const RE_CLOCK_ERR = /(?:^|\s)err_ms=(-?\d+)/;

/**
 * Stamp one journal's lines onto the fleet axis. Lines before the first
 * CLOCK use that first offset (CLOCK.md); a journal without CLOCK lines
 * is flagged unsynced and its unix_ms stands in for fleet ms.
 */
export function fn_stampJournal(p_unit: string, p_lines: readonly string[]):
    { stamped: ReplayStampedLine[]; clock: ReplayUnitClock } {
    const parsed: RunJournalLine[] = [];
    for (const raw of p_lines) {
        const line = fn_parseJournalLine(raw);
        if (line !== null) parsed.push(line);
    }
    // the first CLOCK offset applies to everything before it
    let first_offset: number | null = null;
    for (const line of parsed) {
        if (line.kind === 'CLOCK' &&
            typeof line.fleet_minus_unix_ms === 'number') {
            first_offset = line.fleet_minus_unix_ms;
            break;
        }
    }
    let offset = first_offset ?? 0;
    const clock: ReplayUnitClock = {
        synced: first_offset !== null, tq_max: 0, err_ms_max: 0, offsets: 0,
    };
    const stamped: ReplayStampedLine[] = [];
    for (let i = 0; i < parsed.length; ++i) {
        const line = parsed[i];
        if (line.kind === 'CLOCK') {
            if (typeof line.fleet_minus_unix_ms === 'number') {
                offset = line.fleet_minus_unix_ms;
                clock.offsets++;
            }
            const tq = RE_CLOCK_TQ.exec(line.text);
            if (tq !== null) clock.tq_max = Math.max(clock.tq_max, parseInt(tq[1], 10));
            const err = RE_CLOCK_ERR.exec(line.text);
            if (err !== null) {
                clock.err_ms_max = Math.max(clock.err_ms_max, Math.abs(parseInt(err[1], 10)));
            }
        }
        stamped.push({
            unit: p_unit, index: i, unix_ms: line.unix_ms,
            t_ms: line.unix_ms + offset,
            clock: clock.synced ? 'fleet' : 'local',
            line,
        });
    }
    return { stamped, clock };
}

/* ------------------------------------------------------------------ *
 *  Per-unit fold: journal lines -> history + sparse status frames      *
 * ------------------------------------------------------------------ */

/**
 * The reconstructed supervisor status at one instant — the subset of
 * RunUnitStatus the journal can carry (every line's own state/mission/
 * seq header plus the fields its KIND/text folds in).
 */
export interface ReplayUnitStatusLite {
    state: string | null;            // engine state column
    mission_id: string | null;       // mission column
    seq: number | null;              // seq column
    wait: { step: string; event: string } | null;
    wait_since_ms: number | null;    // fleet ms the hold began
    /** SG-05: the last gate/branch release's exact cause (the 1087 rel
     *  block's journal-side mirror). */
    release: SupervisorRelease | null;
    pause: string | null;
    /** MP-0265: the pause's vehicle hold was commanded (sv.hold's
     *  journal-side mirror - "pause hold: NavMode … sent"). */
    hold: boolean;
    /** MP-0268: the last refused operator action (sv.aerr's journal-side
     *  mirror - the "REFUSED <a>: … by <sender>" line). */
    action_error: { a: string; text: string; by: string; t: number } | null;
    phase_id: string | null;
    operation_ended: boolean;
    sensors: { m: string; st: string }[];   // sorted by mission id
    approvals: { req: string; kind: string; mission: string; summary: string }[];
    sep: { party: string; h: number; v: number }[];   // newest hit per peer
    error: string | null;
}

export interface ReplayUnitFrame {
    t_ms: number;
    s: ReplayUnitStatusLite;
}

export interface ReplayUnitFold {
    unit: string;
    name: string;
    role: string;
    vehicle_class: string;
    clock: ReplayUnitClock;
    stamped: ReplayStampedLine[];
    history: RunHistoryEntry[];
    /** sparse status timeline — binary-search latest frame <= t. */
    frames: ReplayUnitFrame[];
    /** this unit's POS samples (filled by fn_mergeReplay from every
     *  journal that named it — the GCS journal samples the fleet). */
    trail: RunTrailPoint[];
    /** raw "POS <party> ..." samples this journal carried, keyed by the
     *  *named* party — fn_mergeReplay redistributes them to that party. */
    pos_samples: { party: string; t_ms: number; clock: RunClockKind;
        pos: [number, number, number] }[];
    first_t: number;
    last_t: number;
    warnings: string[];
}

const RE_S_PREFIX = /^S:\s+(\S+)\s*(.*)$/;
const RE_PHASE = /^PHASE\s+(\S+)/;
const RE_OP_END = /^OP_END\s+(.*)$/;
const RE_SEP = /SEP_ALERT\s+(\S+)\s+h=([\d.]+)\s+v=([\d.]+)/;
const RE_APPR_REQ = /^APPROVAL_REQ\s+(\S+)\s+(\S+)\s+req=(\S+)/;
const RE_APPR_DONE = /^APPROVAL_(OK|DENIED|TIMEOUT)\s+(\S+)(?:\s+by\s+(\S+))?/;
/** POS text is "<party> lat,lng[,alt]" (the KIND column already says POS). */
const RE_POS = /^(\S+)\s+(-?[\d.]+),(-?[\d.]+)(?:,(-?[\d.]+))?/;
const RE_SENSOR_OPEN = /^activated\b/;
const RE_GATE_CLOSE = /^gate\s+(\S+)\s+(released by\s+(.+)|timed out\b.*|passed\b.*|left hold\b.*)$/;
const RE_BRANCH_STEP = /^branch\s+(\S+)\s*->/;

const REPLAY_EVENT_KINDS: { [kind: string]: true } = {
    EMIT: true, EVENT_IN: true, TRIGGER: true, SUPPRESS: true,
    ACTION: true, HANDLER: true, MODE: true, GUIDED: true,
    PHASE: true, OP_END: true, FACT_NEW: true, RESYNC: true,
    PREEMPT: true,                          // SG-05: the switch's cause
};

/** SG-05: journal kinds whose trailing id=/src= tokens name an event
 *  envelope (the cause on trigger/preempt lines, the envelope itself on
 *  emit/fact lines) — extracted onto the entry's cause_id/cause_src.
 *  ACTION/HANDLER carry a run-local action id instead, not an envelope. */
const REPLAY_CAUSE_KINDS: { [kind: string]: true } = {
    EMIT: true, EVENT_IN: true, TRIGGER: true, SUPPRESS: true,
    FACT_NEW: true, PREEMPT: true,
};

const REPLAY_ANOMALY_KINDS: { [kind: string]: true } = {
    FAULT: true, ERROR: true, UNDELIVERED: true, SEP_ALERT: true,
    WM_DIVERGE: true, BUS_GAP: true,
};

function fn_kv(p_text: string, p_key: string): string | null {
    const m = new RegExp('(?:^|\\s)' + p_key + '=([^\\s)]+)').exec(p_text);
    return m !== null ? m[1] : null;
}

/**
 * SG-05: strip the trailing ' id=<env> src=<party>' run off a cause text
 * ('drop.ready id=ab12 src=u2' -> 'drop.ready'). The tokens only ever
 * trail the cause, so a bare legacy cause is returned untouched.
 */
function fn_causeToken(p_text: string): string {
    return p_text.replace(/(?:\s+(?:id|src)=[^\s)]+)+\s*$/, '').trim();
}

/** sensor-lane slot state words the journal words map onto. */
function fn_sensorSlotSt(p_rest: string): string {
    if (/suspended/.test(p_rest)) return 'SUSPENDED';
    if (/pass done - next in/.test(p_rest)) return 'WAIT_REPEAT';
    return 'RUNNING';
}

/**
 * Fold one unit's stamped journal into history entries + status frames.
 * State/mission/seq come straight from each line's header columns — the
 * journal header IS the writer's cursor, so the reconstructed sequence
 * matches the journal's state column verbatim.
 */
export function fn_foldUnit(p_unit: string, p_stamped: readonly ReplayStampedLine[],
    p_clock: ReplayUnitClock, p_meta?: { name?: string; role?: string; vehicle_class?: string }):
    ReplayUnitFold {

    const history: RunHistoryEntry[] = [];
    const frames: ReplayUnitFrame[] = [];
    const pos_samples: { party: string; t_ms: number; clock: RunClockKind;
        pos: [number, number, number] }[] = [];
    /** retro-fitted gate holds: [open_t, close_t) frames get `wait` patched. */
    const holds: { step: string; event: string; open_t: number; close_t: number }[] = [];
    /** a GATE_OPEN line pending its close (journals that log the open). */
    let pending_hold: { step: string; event: string; open_t: number } | null = null;
    const warnings: string[] = [];

    if (p_clock.synced !== true) warnings.push('clock: unsynced');

    // live cursor, folded forward
    const cur: ReplayUnitStatusLite = {
        state: null, mission_id: null, seq: null,
        wait: null, wait_since_ms: null, release: null, pause: null,
        hold: false, action_error: null,
        phase_id: null, operation_ended: false,
        sensors: [], approvals: [], sep: [], error: null,
    };
    /** seq value -> fleet ms the unit parked on it (gate-hold opens). */
    const seq_entered = new Map<number, number>();
    let prev_seq: number | null = null;
    let first_t: number | null = null;
    let last_t = 0;

    const push = (t_ms: number, clock: RunClockKind,
        e: Omit<RunHistoryEntry, 't_ms' | 'clock'>) => {
        history.push({ ...e, t_ms, clock });
    };
    const frame = (t_ms: number) => {
        frames.push({
            t_ms,
            s: {
                ...cur,
                sensors: cur.sensors,          // replaced, never mutated
                approvals: cur.approvals,
                sep: cur.sep,
                wait: cur.wait !== null ? { ...cur.wait } : null,
                release: cur.release !== null ? { ...cur.release } : null,
            },
        });
    };
    const fn_sensorSnapshot = () => cur.sensors.map((sl) => ({ ...sl }));

    for (const e of p_stamped) {
        const { line, t_ms, clock } = e;
        const text = line.text;

        if (first_t === null) first_t = t_ms;
        last_t = t_ms;

        // --- lane select: "S: <m> ..." text is the sensor lane whatever
        //     the classifier kind ended up being
        const sm = RE_S_PREFIX.exec(text);
        if (sm !== null) {
            const rest = sm[2];
            const smis = sm[1];
            if (/^(?:run stopped|op ended)\b/.test(sm[1] + ' ' + rest)) {
                cur.sensors = [];
            } else if (RE_SENSOR_OPEN.test(rest)) {
                const i = cur.sensors.findIndex((sl) => sl.m === smis);
                const slot = { m: smis, st: 'RUNNING' };
                cur.sensors = (i >= 0)
                    ? cur.sensors.map((sl, j) => (j === i ? slot : sl))
                    : [...cur.sensors, slot].sort((a, b) => (a.m < b.m ? -1 : 1));
            } else if (/slot freed/.test(rest)) {
                cur.sensors = cur.sensors.filter((sl) => sl.m !== smis);
            } else if (/pass done - next in|suspended|resumed|restored/.test(rest)) {
                const i = cur.sensors.findIndex((sl) => sl.m === smis);
                if (i >= 0) {
                    const st = fn_sensorSlotSt(rest);
                    cur.sensors = cur.sensors.map((sl, j) =>
                        (j === i ? { ...sl, st } : sl));
                }
            }
            push(t_ms, clock, {
                kind: 'sensor',
                text: `sensor ${smis} ${rest}`.trim(),
                sensors: fn_sensorSnapshot(),
                // SG-05: the release/activation cause rides S: lines
                cause_id: fn_kv(rest, 'id') ?? undefined,
                cause_src: fn_kv(rest, 'src') ?? undefined,
            });
            // SG-05: a sensor gate/branch release also sets the last
            // release the 1087 'rel' block mirrors
            const srel = /released by\s+(.+?)(?:\s+id=|\s+src=|\s*$)/.exec(rest) ??
                /branch\s+\S+\s*->\s*\S+\s*\(([^)]+)\)/.exec(rest);
            if (srel !== null) {
                cur.release = {
                    st: (/(?:gate|branch)\s+(\S+)/.exec(rest))?.[1] ?? '',
                    by: fn_causeToken(srel[1]),
                    id: fn_kv(rest, 'id') ?? '',
                    src: fn_kv(rest, 'src') ?? '',
                    t: t_ms,
                };
            }
            // MP-0268: same rule as the journal loop - an engine state
            // change retires a recorded refusal
            if (line.engine_state !== '-' && line.engine_state !== cur.state)
                cur.action_error = null;
            cur.state = line.engine_state !== '-' ? line.engine_state : cur.state;
            cur.mission_id = line.mission;
            cur.seq = line.seq;
            frame(t_ms);
            continue;
        }

        // --- nav lane ---
        const kind = line.kind;
        const prior_seq = prev_seq;          // seq parked before this line
        if (line.engine_state !== '-' && line.engine_state !== cur.state) {
            push(t_ms, clock, {
                kind: line.engine_state === 'FAULT' ? 'fault' : 'state',
                text: `state ${line.engine_state}`,
                state: line.engine_state,
                mission: line.mission ?? undefined,
            });
            cur.state = line.engine_state;
            // MP-0268: an engine state change retires a recorded refusal
            cur.action_error = null;
        }
        if (line.mission !== cur.mission_id) {
            push(t_ms, clock, {
                kind: 'mission',
                text: line.mission !== null ? `mission ${line.mission}` : 'mission ended',
                mission: line.mission ?? undefined,
            });
            cur.mission_id = line.mission;
            seq_entered.clear();
            prev_seq = null;
        }
        if (line.seq !== null && line.seq !== cur.seq) {
            if (cur.seq !== null) seq_entered.set(cur.seq, t_ms);
            seq_entered.set(line.seq, t_ms);
            cur.seq = line.seq;
            if (cur.mission_id !== null) {
                push(t_ms, clock, {
                    kind: 'step', text: `seq ${line.seq}`,
                    seq: line.seq, mission: cur.mission_id ?? undefined,
                });
            }
        }
        prev_seq = line.seq;

        // MP-0265: the hold command rides a plain journal line - track it
        // so the replay Hold renders pushed like the live one
        if (/^pause hold:\s*NavMode/.test(text)) cur.hold = true;
        else if (/^hold ended/.test(text)) cur.hold = false;

        switch (kind) {
            case 'CLOCK':
            case 'ROSTER':
            case 'DELIVERED':
            case 'NOTE':
                break;   // clock/roster bookkeeping, no history entry

            case 'PAUSE': {
                const m = /^paused\s*\((.*)\)/.exec(text);
                cur.pause = m !== null ? m[1] : (text || 'paused');
                cur.hold = false;
                push(t_ms, clock, {
                    kind: 'pause', text: `paused ${cur.pause}`,
                    pause: cur.pause, mission: cur.mission_id ?? undefined,
                });
                break;
            }
            case 'RESUME': {
                cur.pause = null;
                cur.hold = false;
                cur.wait = null; cur.wait_since_ms = null;
                push(t_ms, clock, {
                    kind: 'pause', text: 'resumed',
                    mission: cur.mission_id ?? undefined,
                });
                break;
            }

            case 'GATE_OPEN': {
                // explicit open line: "<step> waiting <event>"
                const gm = /^(\S+)\s+waiting\s+(.+)$/.exec(text);
                const step = gm !== null ? gm[1] : '';
                const ev = gm !== null ? gm[2] : text;
                cur.wait = { step, event: ev };
                cur.wait_since_ms = t_ms;
                pending_hold = { step, event: ev, open_t: t_ms };
                push(t_ms, clock, {
                    kind: 'gate', gate: 'open',
                    text: `gate ${step} waiting ${ev}`,
                    step, event: ev, mission: cur.mission_id ?? undefined,
                });
                break;
            }
            case 'GATE_RELEASE':
            case 'GATE_TIMEOUT':
            case 'BRANCH': {
                const gm = RE_GATE_CLOSE.exec(text);
                const bm = gm === null ? RE_BRANCH_STEP.exec(text) : null;
                const step = gm !== null ? gm[1]
                    : (bm !== null ? bm[1] : (pending_hold?.step ?? ''));
                // SG-05: ' id=<env> src=<party>' rides the cause tail;
                // the parsed entry keeps them off the cause token
                const cause_id = fn_kv(text, 'id') ?? undefined;
                const cause_src = fn_kv(text, 'src') ?? undefined;
                const by = fn_causeToken(
                    (gm !== null && gm[3] !== undefined) ? gm[3]
                    : (pending_hold?.event ?? text));
                const timed = kind === 'GATE_TIMEOUT' || /timed out/.test(text);
                // the hold began when the seq parked at the close line's
                // seq (or the previous seq once the FC already departed)
                const hold_seq = (/left hold|passed/.test(text) && prior_seq !== null)
                    ? prior_seq : line.seq;
                const open_t = pending_hold !== null ? pending_hold.open_t
                    : ((hold_seq !== null) ? (seq_entered.get(hold_seq) ?? t_ms) : t_ms);
                pending_hold = null;
                // when no GATE_OPEN line exists the close is the first
                // proof of a hold — frames in [open_t, t) get `wait`
                // patched in after the fold
                if (open_t < t_ms && cur.wait === null) {
                    holds.push({ step, event: by, open_t, close_t: t_ms });
                    push(open_t, clock, {
                        kind: 'gate', gate: 'open',
                        text: `gate ${step} waiting ${by}`,
                        step, event: by, mission: cur.mission_id ?? undefined,
                    });
                }
                push(t_ms, clock, {
                    kind: 'gate', gate: timed ? 'timeout' : 'release',
                    text: `gate ${step} ${timed ? 'timed out' : `released by ${by}`}`,
                    step, event: by, cause_id, cause_src,
                    mission: cur.mission_id ?? undefined,
                });
                if (!timed) {
                    cur.release = { st: step, by,
                        id: cause_id ?? '', src: cause_src ?? '', t: t_ms };
                }
                cur.wait = null; cur.wait_since_ms = null;
                break;
            }

            case 'APPROVAL_REQ': {
                const am = RE_APPR_REQ.exec(text);
                if (am !== null) {
                    cur.approvals = [...cur.approvals,
                        { req: am[3], kind: am[1], mission: am[2], summary: text }];
                }
                push(t_ms, clock, {
                    kind: 'approval', event: am !== null ? am[1] : 'req',
                    text, mission: cur.mission_id ?? undefined,
                });
                break;
            }
            case 'APPROVAL_OK':
            case 'APPROVAL_DENIED':
            case 'APPROVAL_TIMEOUT': {
                const am = RE_APPR_DONE.exec(text);
                if (am !== null) {
                    cur.approvals = cur.approvals.filter((a) => a.req !== am[2]);
                }
                push(t_ms, clock, {
                    kind: 'approval',
                    event: kind === 'APPROVAL_OK' ? 'ok'
                        : (kind === 'APPROVAL_DENIED' ? 'denied' : 'timeout'),
                    text, mission: cur.mission_id ?? undefined,
                });
                break;
            }

            case 'SEP_ALERT':
            case 'SEP_BLOCK':
            case 'SEP_NEAR_AT_CLIMB': {
                const xm = RE_SEP.exec(text);
                if (xm !== null) {
                    const hit = { party: xm[1], h: parseFloat(xm[2]), v: parseFloat(xm[3]) };
                    cur.sep = [...cur.sep.filter((x) => x.party !== hit.party), hit];
                }
                push(t_ms, clock, { kind: 'sep', text });
                break;
            }

            case 'PHASE': {
                const pm = RE_PHASE.exec(text);
                if (pm !== null) cur.phase_id = pm[1];
                push(t_ms, clock, { kind: 'event', event: 'phase', text });
                break;
            }
            case 'OP_END': {
                const om = RE_OP_END.exec(text);
                cur.operation_ended = true;
                push(t_ms, clock, {
                    kind: 'event', event: 'op_end',
                    text: om !== null ? `op_end ${om[1]}` : text,
                });
                break;
            }

            // MP-0268: "REFUSED <a>: <text> by <sender>" - the panel's
            // aerr line rebuilt; not a fault entry
            case 'REFUSED': {
                const rm = /^REFUSED\s+(\S+):\s*(.*?)\s+by\s+(\S+)$/.exec(text) ??
                    /^REFUSED\s+(\S+):\s*(.*)$/.exec(text);
                if (rm !== null) {
                    cur.action_error = { a: rm[1], text: rm[2],
                        by: rm[3] ?? '', t: Math.floor(line.unix_ms / 1000) };
                }
                break;
            }

            case 'FAULT':
            case 'ERROR': {
                cur.error = text;
                push(t_ms, clock, { kind: 'fault', text: `fault ${text}` });
                break;
            }

            case 'POS': {
                // roster sample: text is "<party> lat,lng[,alt]" — the
                // named party may differ from the journal writer (the GCS
                // journal samples every unit it sees)
                const pm = RE_POS.exec(text);
                if (pm !== null) {
                    pos_samples.push({
                        party: pm[1], t_ms, clock,
                        pos: [parseFloat(pm[2]), parseFloat(pm[3]),
                              pm[4] !== undefined ? parseFloat(pm[4]) : 0],
                    });
                }
                break;
            }

            default: {
                // mirror the live store: only kinds the live history has
                // a mark for produce an entry (see JOURNAL_TO_HISTORY in
                // runView.ts) — unknown kinds (STEP_END, NOTE, …) leave
                // the folded history identical in shape to a live fold
                if (kind === 'MODE') {
                    push(t_ms, clock, { kind: 'state', text });
                } else if (kind === 'GUIDED') {
                    push(t_ms, clock, {
                        kind: 'pause', text,
                        mission: cur.mission_id ?? undefined,
                    });
                } else if (REPLAY_ANOMALY_KINDS[kind] === true) {
                    push(t_ms, clock, { kind: 'fault', text });
                } else if (REPLAY_EVENT_KINDS[kind] === true) {
                    push(t_ms, clock, {
                        kind: 'event',
                        event: fn_eventName(text),
                        text, mission: cur.mission_id ?? undefined,
                        cause_id: REPLAY_CAUSE_KINDS[kind] === true
                            ? (fn_kv(text, 'id') ?? undefined) : undefined,
                        cause_src: REPLAY_CAUSE_KINDS[kind] === true
                            ? (fn_kv(text, 'src') ??
                                /\((?:from)\s+(\S+)\)/.exec(text)?.[1] ??
                                undefined) : undefined,
                    });
                }
                break;
            }
        }
        frame(t_ms);
    }

    // gate closes prove a hold retroactively: patch the frames that fell
    // inside [open_t, close_t) so the projection reports the wait then
    for (const h of holds) {
        for (const fr of frames) {
            if (fr.t_ms >= h.open_t && fr.t_ms < h.close_t) {
                fr.s.wait = { step: h.step, event: h.event };
                fr.s.wait_since_ms = h.open_t;
            }
        }
    }

    // sort: gate opens synthesized retroactively may precede their line
    history.sort((a, b) => (a.t_ms - b.t_ms));

    return {
        unit: p_unit,
        name: p_meta?.name ?? p_unit,
        role: p_meta?.role ?? '',
        vehicle_class: p_meta?.vehicle_class ?? '',
        clock: p_clock,
        stamped: [...p_stamped],
        history, frames,
        trail: pos_samples.filter((s) => s.party === p_unit)
            .map((s) => ({ pos: s.pos, t_ms: s.t_ms, clock: s.clock })),
        pos_samples,
        first_t: first_t ?? 0, last_t, warnings,
    };
}

/** "event <n> latched"/"emit <n>"/"trigger <n>" -> the event name. */
function fn_eventName(p_text: string): string | undefined {
    const m = /^(?:event|emit|trigger|action|handler)\s+(\S+)/.exec(p_text);
    return m !== null ? m[1] : undefined;
}

/* ------------------------------------------------------------------ *
 *  Pins / targets / anomalies                                         *
 * ------------------------------------------------------------------ */

/** a data-linked map pin (photo, detection, sdr hit). */
export interface ReplayPin {
    t_ms: number;
    unit: string;                    // the unit that generated it
    kind: 'photo' | 'detection' | 'event';
    event: string;                   // e.g. 'camera.captured', 'detect.detected'
    pos: [number, number];
    file?: string;                   // on-vehicle file (photos)
    id?: string;                     // envelope id
    tid?: string;                    // merged target id when known
    /** the source unit's active mission/seq at the pin's instant. */
    mission?: string;
    seq?: number;
}

/** one world-model target's reconstructed timeline. */
export interface ReplayTarget {
    tid: string;
    cls: string;
    states: { t_ms: number; st: string; by: string }[];
    positions: { t_ms: number; pos: [number, number] }[];
    members: number;                 // last member count seen (n=)
}

export interface ReplayAnomaly {
    t_ms: number;
    unit: string;
    kind: string;
    text: string;
}

export interface ReplayOperatorAction {
    t_ms: number;
    unit: string;
    text: string;
}

export interface ReplayModel {
    run: string;
    operation_name: string;
    /** op hash when known (from the archived de_package); set by the
     *  caller after the merge. */
    operation_hash: string;
    /** merged extent [t0, t1] in fleet ms; null when empty. */
    extent: { t0: number; t1: number } | null;
    units: ReplayUnitFold[];         // sorted by unit name/id
    events: RunEventMark[];          // merged event marks (all units)
    pins: ReplayPin[];
    targets: Map<string, ReplayTarget>;
    anomalies: ReplayAnomaly[];
    operator_actions: ReplayOperatorAction[];
    phases: { t_ms: number; unit: string; phase: string }[];
    /** POS samples grouped by the named party — includes parties that
     *  have no journal fold of their own. */
    positions: Map<string, RunTrailPoint[]>;
    warnings: string[];
    /** merged ordered stream (fleet ms, unit, index). */
    stream: ReplayStampedLine[];
}

/**
 * Parse the pin-bearing fields out of a journal line's text. Vehicle
 * EMIT lines rarely carry payloads; the GCS journal's EVENT_IN/PHOTO/
 * DETECT lines do (`pos=lat,lng`, `file=`, `id=`, `tid=`).
 */
function fn_pinFromLine(p_unit: string, p_t: number, p_kind: string, p_text: string): ReplayPin | null {
    const pos_s = fn_kv(p_text, 'pos');
    const file = fn_kv(p_text, 'file');
    if (pos_s === null && file === null) return null;
    let pos: [number, number] | null = null;
    if (pos_s !== null) {
        const m = /^(-?[\d.]+),(-?[\d.]+)/.exec(pos_s);
        if (m !== null) pos = [parseFloat(m[1]), parseFloat(m[2])];
    }
    const name = fn_eventName(p_text) ?? fn_kv(p_text, 'n') ?? '';
    if (pos === null) return null;
    const kind: ReplayPin['kind'] =
        (p_kind === 'PHOTO' || name === 'camera.captured' || file !== null) ? 'photo'
        : 'detection';
    return {
        t_ms: p_t, unit: p_unit, kind, event: name,
        pos, file: file ?? undefined,
        id: fn_kv(p_text, 'id') ?? undefined,
        tid: fn_kv(p_text, 'tid') ?? undefined,
    };
}

/**
 * Merge the stamped folds of every source journal into the replay
 * model: deterministic stream order (t_ms, unit, index), merged event
 * marks, pins, the world-model target timeline, anomalies and operator
 * actions.
 */
export function fn_mergeReplay(p_sources: readonly ReplayJournalSource[],
    p_run?: string, p_op?: string): ReplayModel {

    const folds: ReplayUnitFold[] = [];
    const stream: ReplayStampedLine[] = [];
    const events: RunEventMark[] = [];
    const pins: ReplayPin[] = [];
    const targets = new Map<string, ReplayTarget>();
    const anomalies: ReplayAnomaly[] = [];
    const operator_actions: ReplayOperatorAction[] = [];
    const phases: { t_ms: number; unit: string; phase: string }[] = [];
    const warnings: string[] = [];

    for (const src of p_sources) {
        const { stamped, clock } = fn_stampJournal(src.unit, src.lines);
        if (stamped.length === 0) {
            warnings.push(`${src.unit}: empty journal`);
            continue;
        }
        const fold = fn_foldUnit(src.unit, stamped, clock, src);
        folds.push(fold);
        for (const w of fold.warnings) warnings.push(`${src.unit}: ${w}`);
        for (const e of stamped) stream.push(e);
    }

    // merged stream — fleet ms, then unit id, then journal index
    stream.sort((a, b) =>
        (a.t_ms - b.t_ms) || (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0) ||
        (a.index - b.index));

    const foldByUnit = new Map<string, ReplayUnitFold>();
    for (const f of folds) foldByUnit.set(f.unit, f);

    // redistribute POS samples to the named party's trail (the GCS
    // journal samples the whole fleet; a vehicle journal may sample
    // itself)
    const positions = new Map<string, RunTrailPoint[]>();
    for (const f of folds) {
        for (const s of f.pos_samples) {
            let arr = positions.get(s.party);
            if (arr === undefined) { arr = []; positions.set(s.party, arr); }
            arr.push({ pos: s.pos, t_ms: s.t_ms, clock: s.clock });
        }
    }
    for (const arr of positions.values()) arr.sort((a, b) => a.t_ms - b.t_ms);
    for (const f of folds) {
        const own = positions.get(f.unit);
        if (own !== undefined) f.trail = own;
    }

    // unit context (mission/seq at time t) for pins
    const fn_contextAt = (p_unit: string, p_t: number): { mission?: string; seq?: number } => {
        const f = foldByUnit.get(p_unit);
        if (f === undefined || f.frames.length === 0) return {};
        const fr = fn_frameAt(f, p_t);
        if (fr === null) return {};
        return {
            mission: fr.s.mission_id ?? undefined,
            seq: fr.s.seq ?? undefined,
        };
    };

    // per-writer EMIT event names — a receiver's id-less EVENT_IN line
    // mints no mark of its own when the sender's own journal already
    // emitted that event (the sender's node represents the envelope;
    // the receiver's sighting entry binds it by name + src). Without
    // this, every journal that observed the same envelope would mint
    // a duplicate emit node for it.
    const emit_names = new Map<string, Set<string>>();
    for (const e of stream) {
        if (e.line.kind !== 'EMIT') continue;
        const nm = fn_eventName(e.line.text) ?? fn_kv(e.line.text, 'n');
        if (nm === null) continue;
        let s = emit_names.get(e.unit);
        if (s === undefined) { s = new Set(); emit_names.set(e.unit, s); }
        s.add(nm);
    }

    for (const e of stream) {
        const { line, t_ms, clock, unit } = e;
        const kind = line.kind;
        const text = line.text;

        // event marks for the merged lane
        if (kind === 'EMIT' || kind === 'EVENT_IN') {
            const name = fn_eventName(text) ?? fn_kv(text, 'n') ?? kind;
            const src = fn_kv(text, 'src') ?? /\(from (\S+)\)/.exec(text)?.[1] ?? unit;
            const id = fn_kv(text, 'id') ?? '';
            const covered = kind === 'EVENT_IN' && id === '' &&
                emit_names.get(src)?.has(name) === true;
            if (covered !== true) {
                events.push({
                    t_ms, clock, src, name, id, relayed: false,
                    summary: text, tgt: fn_kv(text, 'tgt') ?? '',
                });
            }
        }

        // data-link pins (photo/detect payloads — mostly the GCS journal)
        if (kind === 'EVENT_IN' || kind === 'EMIT' || kind === 'PHOTO' ||
            kind === 'DETECT' || kind === 'PIN') {
            const pin = fn_pinFromLine(unit, t_ms, kind, text);
            if (pin !== null) {
                const ctx = fn_contextAt(pin.unit === 'gcs' ? (fn_kv(text, 'src') ?? unit) : pin.unit, t_ms);
                pin.mission = ctx.mission; pin.seq = ctx.seq;
                pins.push(pin);
            }
        }

        // anomalies for the report
        if (REPLAY_ANOMALY_KINDS[kind] === true) {
            anomalies.push({ t_ms, unit, kind, text });
        }

        // operator actions (the GCS journal's OPERATOR lines)
        if (kind === 'OPERATOR') {
            operator_actions.push({ t_ms, unit, text });
        }

        // phases
        if (kind === 'PHASE') {
            const pm = RE_PHASE.exec(text);
            if (pm !== null) phases.push({ t_ms, unit, phase: pm[1] });
        }

        // world-model target timeline
        if (kind === 'WM_NEW' || kind === 'WM_UPDATE' || kind === 'WM_STATE') {
            const wm = /^(WM_NEW|WM_UPDATE|WM_STATE)\s+(\S+)\s*(.*)$/.exec(text);
            if (wm !== null) {
                const tid = wm[2];
                const rest = wm[3];
                let t = targets.get(tid);
                if (t === undefined) {
                    t = { tid, cls: '', states: [], positions: [], members: 0 };
                    targets.set(tid, t);
                }
                const cls = fn_kv(rest, 'cls');
                if (cls !== null) t.cls = cls;
                const pos_s = fn_kv(rest, 'pos');
                if (pos_s !== null) {
                    const pm2 = /^(-?[\d.]+),(-?[\d.]+)/.exec(pos_s);
                    if (pm2 !== null) {
                        const pos: [number, number] = [parseFloat(pm2[1]), parseFloat(pm2[2])];
                        const last = t.positions[t.positions.length - 1];
                        if (last === undefined || last.t_ms !== t_ms ||
                            last.pos[0] !== pos[0] || last.pos[1] !== pos[1]) {
                            t.positions.push({ t_ms, pos });
                        }
                    }
                }
                const n_s = fn_kv(rest, 'n');
                if (n_s !== null) t.members = parseInt(n_s, 10);
                if (kind === 'WM_STATE') {
                    const sm = /^(\S+)\s+by\s+(\S+)/.exec(rest);
                    const st = sm !== null ? sm[1] : rest.split(/\s+/)[0] ?? '';
                    const by = sm !== null ? sm[2] : '';
                    if (st !== '') {
                        const last = t.states[t.states.length - 1];
                        if (last === undefined || last.t_ms !== t_ms ||
                            last.st !== st || last.by !== by) {
                            t.states.push({ t_ms, st, by });
                        }
                    }
                }
            }
        }
    }

    pins.sort((a, b) => a.t_ms - b.t_ms);
    anomalies.sort((a, b) => (a.t_ms - b.t_ms) || (a.unit < b.unit ? -1 : 1));
    operator_actions.sort((a, b) => a.t_ms - b.t_ms);
    phases.sort((a, b) => a.t_ms - b.t_ms);
    folds.sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0));

    let extent: { t0: number; t1: number } | null = null;
    if (stream.length > 0) {
        extent = { t0: stream[0].t_ms, t1: stream[stream.length - 1].t_ms };
    }

    return {
        run: p_run ?? '', operation_name: p_op ?? '', operation_hash: '',
        extent, units: folds, events, pins, targets,
        anomalies, operator_actions, phases, positions, warnings, stream,
    };
}

/* ------------------------------------------------------------------ *
 *  Replay projection: model at instant t -> RunState                  *
 * ------------------------------------------------------------------ */

/** latest frame at-or-before t (binary search); null before the first. */
export function fn_frameAt(p_fold: ReplayUnitFold, p_t_ms: number): ReplayUnitFrame | null {
    const frames = p_fold.frames;
    let lo = 0, hi = frames.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid].t_ms <= p_t_ms) lo = mid + 1; else hi = mid;
    }
    return lo > 0 ? frames[lo - 1] : null;
}

/** trail position at-or-before t (null when unknown). */
function fn_trailAt(p_trail: readonly RunTrailPoint[], p_t_ms: number): number[] | undefined {
    let lo = 0, hi = p_trail.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (p_trail[mid].t_ms <= p_t_ms) lo = mid + 1; else hi = mid;
    }
    return lo > 0 ? [...p_trail[lo - 1].pos] : undefined;
}

/**
 * The RunState-shaped projection the P6-06 views render at instant
 * `p_t_ms`. A unit whose journal was still recording at t reads alive;
 * past its last journal line it ages stale -> lost on the roster
 * cadence — in replay that means "no more data", a real signal for
 * debrief (journal truncation shows as a lost unit).
 */
export function fn_replayRun(p_model: ReplayModel, p_t_ms: number): RunState {
    const units = new Map<string, RunUnit>();
    for (const f of p_model.units) {
        const frame = fn_frameAt(f, p_t_ms);
        const s = frame !== null ? frame.s : null;
        const last_t = f.last_t;
        const status: RunUnitStatus = {
            has_status: s !== null,
            engine: 'v2',
            state: s?.state ?? null,
            pkg_hash: null,
            operation_name: p_model.operation_name || null,
            role: f.role !== '' ? f.role : null,
            missions: [],
            run_id: p_model.run,
            mission_id: s?.mission_id ?? null,
            mission_state: s !== null && s.mission_id !== null ? 'ACTIVE' : null,
            step_id: null,
            seq: s?.seq ?? null,
            stack: [],
            wait: (s !== null && s.wait !== null)
                ? { step: s.wait.step, event: s.wait.event,
                    since: Math.max(0, (p_t_ms - (s.wait_since_ms ?? p_t_ms)) / 1000) }
                : null,
            release: s?.release ?? null,
            paged: false,
            pause: s?.pause ?? null,
            reason: s?.pause ?? null,
            hold: s?.hold === true,
            action_error: s?.action_error ?? null,
            fc_mode: null,
            error: s?.error ?? null,
            supervisor_unix_s: null,
            phase_id: s?.phase_id ?? null,
            operation_ended: s?.operation_ended === true,
            sensors: (s?.sensors ?? []).map((sl) => ({ m: sl.m, st: sl.st })),
            sep: s?.sep ?? [],
            approvals: (s?.approvals ?? []).map((a) => ({
                req: a.req, kind: a.kind as 'activate', mission: a.mission,
                summary: a.summary, t_req: 0, left_s: 0, timeout_s: 0, policy: '',
            })),
            // P4F-06 — replay has no grant channel yet; no launch view
            launch: null,
            bus: null,
            fences: null,
            caps_ok: null,
            wm_div: [],
            // the journal's envelope sightings are the replay 'seen' list
            seen: f.history.filter((e) => e.kind === 'event' &&
                e.t_ms <= p_t_ms &&
                (e.cause_id !== undefined || e.cause_src !== undefined))
                .map((e) => ({
                    n: e.event ?? '', src: e.cause_src ?? '',
                    t: e.t_ms, eid: e.cause_id,
                })),
            status_rx_ms: Math.min(p_t_ms, last_t),
            status_fleet_ms: f.first_t > 0 ? f.first_t : null,
        };
        const trail_to_t = f.trail.filter((pt) => pt.t_ms <= p_t_ms);
        const unit: RunUnit = {
            party_id: f.unit,
            name: f.name,
            vehicle_class: f.vehicle_class,
            roster: {
                party_id: f.unit,
                operation_name: p_model.operation_name,
                operation_hash: '',
                run_id: p_model.run,
                role: f.role,
                supervisor_state: s?.state ?? '',
                mission_id: s?.mission_id ?? '',
                mission_state: status.mission_state ?? '',
                battery_pct: -1,
                fleet_time_ms: p_t_ms,
                clock_quality: f.clock.tq_max,
                clock_error_ms: f.clock.err_ms_max,
                received_at_ms: Math.min(p_t_ms, last_t),
                roster_rate_hz: 0.05,    // 60 s stale / 120 s lost after the journal's last line
                phase_id: s?.phase_id ?? undefined,
                operation_ended: s?.operation_ended === true || undefined,
                position: fn_trailAt(f.trail, p_t_ms),
            },
            status,
            history: f.history,
            history_dropped: 0,
            trail: trail_to_t,
            version: 0,
            c_prev: {
                state: null, mission_id: null, step_id: null, wait_key: null,
                pause: null, error: null, sensors_key: '', approvals_key: '', sep_key: '',
            },
        };
        units.set(f.unit, unit);
    }

    const targets: WmTarget[] = [];
    for (const t of p_model.targets.values()) {
        // latest state + position at-or-before t
        let st: { t_ms: number; st: string; by: string } | null = null;
        for (const s of t.states) { if (s.t_ms <= p_t_ms) st = s; else break; }
        let pos: [number, number] | null = null;
        for (const p of t.positions) { if (p.t_ms <= p_t_ms) pos = p.pos; else break; }
        if (pos === null && st === null) continue;
        targets.push({
            tid: t.tid,
            cls: t.cls,
            pos: pos ?? [0, 0],
            unc_m: 50,
            // replay-synthesised row: convergence is unknown - report
            // coarse so readers do not trust the synthetic unc
            coarse: true,
            conf: 0.5,
            st: (st !== null ? st.st : 'candidate') as WmTarget['st'],
            state_by: st !== null ? st.by : '',
            veto_clock: '',
            members: [],
            srcs: [],
        });
    }

    return {
        run_id: p_model.run,
        operation_name: p_model.operation_name,
        operation_hash: p_model.operation_hash,
        units,
        events: p_model.events.filter((e) => e.t_ms <= p_t_ms),
        events_dropped: 0,
        targets,
        first_rx_ms: p_model.extent !== null ? p_model.extent.t0 : 0,
        last_rx_ms: p_t_ms,
        version: 0,
    };
}
