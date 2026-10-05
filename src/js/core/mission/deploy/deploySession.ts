/**
 * TASK-P4A-09 — the deploy session state machine (pure).
 *
 * One CDeploySession tracks one PREPARE -> READY/FAIL -> START/ABORT round
 * on DE_OP_CONTROL (1094). It holds no timers and no sockets: the impure
 * store (js/plan/js_opDeploy.js) feeds it send-stamps, 1094 replies, armed
 * updates and clock ticks, and reads the matrix + gates.
 *
 * Wire verbs (unit -> GCS replies):
 *   {a:"ready",   run, hash}            package validated + loaded
 *   {a:"fail",    run, why}             PREPARE/START refused
 *   {a:"started", run}                  the fleet run began
 *   {a:"status",  run, st, role, hash}  answer to {a:"status", run}
 * Replies carrying a foreign run id are ignored (a stale PREPARE answer
 * must never corrupt the live session), except "status" replies which are
 * the restore path and carry the unit's own run.
 */

import type { RoleBinding, RolePackage } from './deployTypes';

export const DEPLOY_PREPARE_TIMEOUT_MS = 60000;
export const DEPLOY_START_IN_MS = 5000;

export type UnitPhase =
    | 'pending'   // bound, PREPARE not sent yet
    | 'sent'      // PREPARE on the wire, awaiting ready/fail
    | 'ready'     // answered {a:"ready"} (or restored READY via status)
    | 'fail'      // answered {a:"fail"} or timed out
    | 'starting'  // START sent, awaiting {a:"started"}
    | 'started';  // answered {a:"started"}

export interface DeployUnitState {
    party: string;
    role: string;
    phase: UnitPhase;
    /** fail text ('no answer' on timeout) or a status-reply detail */
    why?: string;
    /** the unit's reported package hash (ready/status replies) */
    hash?: string;
    /** ms stamp of the last PREPARE send (caller clock) */
    sentAt?: number;
    /**
     * effective armed: the freshest source said armed AND the report was
     * not stale (P6-05 — an arm flag older than 5 s does not count).
     */
    armed: boolean;
    /** the last arm report was stale — display hint, armed stays false */
    armedStale?: boolean;
    /** false for static roles / sensor start missions / ground auto-launch (S12, P6-05) */
    needsArm: boolean;
}

export interface DeploySessionData {
    op: string;
    /** operation hash - the wire 'oh' */
    opHash: string;
    /** fleet run UUID chosen at PREPARE time */
    run: string;
    binding: RoleBinding;
    packages: Record<string, RolePackage>;
    units: DeployUnitState[];
    /** the GCS's fleet-time start stamp once START went out (0 = none) */
    tStart?: number;
    /** P6-05 — caller-clock ms when START went out (the L1 deadline base) */
    startSentAt?: number;
}

export class CDeploySession {
    m_s: DeploySessionData;

    constructor(p_data: DeploySessionData) {
        this.m_s = p_data;
    }

    /** the whole data block (persisted by the impure store) */
    fn_data(): DeploySessionData { return this.m_s; }
    fn_run(): string { return this.m_s.run; }
    fn_units(): DeployUnitState[] { return this.m_s.units; }
    fn_unit(party: string): DeployUnitState | undefined {
        return this.m_s.units.find((u) => u.party === party);
    }

    // ------------------------------------------------ PREPARE phase

    /** PREPARE put on the wire for `party` (first send or a retry). */
    fn_markSent(party: string, now: number): void {
        const u = this.fn_unit(party);
        if (u === undefined) return;
        u.phase = 'sent';
        u.sentAt = now;
        u.why = undefined;
    }

    /** every unit answered ready/fail -> the matrix is complete. */
    fn_prepareSettled(): boolean {
        return this.m_s.units.every((u) => u.phase === 'ready' || u.phase === 'fail');
    }

    /**
     * Units whose PREPARE is older than timeoutMs without an answer move to
     * fail 'no answer'. Returns the parties flipped this tick.
     */
    fn_tickTimeouts(now: number, timeoutMs: number = DEPLOY_PREPARE_TIMEOUT_MS): string[] {
        const flipped: string[] = [];
        for (const u of this.m_s.units) {
            if (u.phase === 'sent' && u.sentAt !== undefined && now - u.sentAt > timeoutMs) {
                u.phase = 'fail';
                u.why = 'no answer';
                flipped.push(u.party);
            }
        }
        return flipped;
    }

    // ------------------------------------------------ replies (1094)

    /**
     * Fold one decoded 1094 payload from `party` into the session.
     * Returns true when it changed a unit's state.
     */
    fn_noteReply(party: string, msg: { a?: string; run?: string; hash?: string; why?: string; st?: string; role?: string }): boolean {
        if (msg === null || typeof msg !== 'object' || typeof msg.a !== 'string') return false;
        const u = this.fn_unit(party);
        if (u === undefined) return false;

        switch (msg.a) {
            case 'ready':
                if (msg.run !== this.m_s.run) return false;   // another run's reply
                u.phase = 'ready';
                u.hash = typeof msg.hash === 'string' ? msg.hash : undefined;
                u.why = undefined;
                return true;
            case 'fail':
                if (msg.run !== this.m_s.run) return false;
                u.phase = 'fail';
                u.why = typeof msg.why === 'string' && msg.why !== '' ? msg.why : 'failed';
                return true;
            case 'started':
                if (msg.run !== this.m_s.run) return false;
                u.phase = 'started';
                return true;
            case 'status':
                // restore path: the reply carries the unit's own run, so a
                // mismatch means this vehicle is not in our run
                return this.fn_noteStatus(u, msg);
            default:
                return false;
        }
    }

    /** {a:"status"} -> rebuild a unit's phase after a GCS restart. */
    private fn_noteStatus(u: DeployUnitState, msg: { run?: string; st?: string; hash?: string; role?: string }): boolean {
        const before = `${u.phase}|${u.why ?? ''}`;
        if (msg.run !== this.m_s.run || msg.run === undefined || msg.run === '') {
            // the unit is not in our run (never prepared or aborted)
            if (u.phase !== 'pending' && u.phase !== 'sent') {
                u.phase = 'pending';
                u.why = msg.st !== undefined ? `unit state ${msg.st}` : 'not in this run';
                u.hash = undefined;
            }
        } else {
            const st = typeof msg.st === 'string' ? msg.st : '';
            if (typeof msg.hash === 'string') u.hash = msg.hash;
            if (st === 'READY') {
                u.phase = 'ready';
                u.why = undefined;
            } else if (st === 'RUNNING' || st === 'PAUSED') {
                u.phase = 'started';
                u.why = undefined;
            } else {
                // IDLE/NO_PACKAGE/FAULT/... -> not prepared for this run
                u.phase = 'pending';
                u.why = st !== '' ? `unit state ${st}` : 'not prepared';
            }
        }
        return `${u.phase}|${u.why ?? ''}` !== before;
    }

    // ------------------------------------------------ START gate

    /** every unit READY and armed (unless its role is arm-exempt, S12). */
    fn_canStart(): boolean {
        return this.m_s.units.length > 0 &&
            this.m_s.units.every((u) => u.phase === 'ready' && (u.armed || !u.needsArm));
    }

    /** why START is disabled - one line per blocker, for the dialog. */
    fn_startBlockers(): string[] {
        const out: string[] = [];
        for (const u of this.m_s.units) {
            if (u.phase !== 'ready') {
                out.push(`${u.party}: ${u.phase}${u.why ? ` (${u.why})` : ''}`);
            } else if (u.needsArm && !u.armed) {
                out.push(`${u.party}: not armed`);
            }
        }
        return out;
    }

    /** START went out to `party` - wait for its 'started'. */
    fn_markStarting(party: string): void {
        const u = this.fn_unit(party);
        if (u === undefined) return;
        u.phase = 'starting';
    }

    fn_allStarted(): boolean {
        return this.m_s.units.length > 0 &&
            this.m_s.units.every((u) => u.phase === 'started');
    }

    /**
     * P6-05 — the START round went bad: START already went out but some
     * unit failed in the 'starting' window, or a unit is still waiting
     * past its deadline (START send + start_in_ms + 10 s grace). The
     * impure store turns a true here into a fleet ABORT — START is
     * all-or-nothing, half-started fleets are never left running.
     */
    fn_noteStartSent(now: number): void {
        this.m_s.startSentAt = now;
    }

    fn_startBroken(now: number): boolean {
        const c_sent = this.m_s.startSentAt;
        if (c_sent === undefined) return false;          // no START round yet
        if (this.fn_allStarted()) return false;          // the round completed
        if (this.m_s.units.some((u) => u.phase === 'fail')) return true;
        return (now - c_sent) > DEPLOY_START_IN_MS + 10000;
    }

    // ------------------------------------------------ live updates

    /**
     * Update a unit's armed flag. `stale` = the freshest arm source is
     * older than the 5 s freshness window — the flag is then shown as
     * 'unknown' and does NOT count toward the START gate (P6-05).
     */
    fn_noteArmed(party: string, armed: boolean, stale?: boolean): boolean {
        const u = this.fn_unit(party);
        if (u === undefined) return false;
        const c_effective = armed === true && stale !== true;
        if (u.armed === c_effective && u.armedStale === stale) return false;
        u.armed = c_effective;
        u.armedStale = stale;
        return true;
    }
}

// ---------------------------------------------------------------------------
// wire messages (built here so tests can pin the shape)
// ---------------------------------------------------------------------------

/** {a:"prepare", op, oh, run, bind:{party:role}, pkg, hash} */
export function fn_prepareMsg(p: {
    op: string; opHash: string; run: string;
    bind: Record<string, string>;   // party -> role (the whole fleet)
    pkg: string; hash: string;
}): Record<string, unknown> {
    return { a: 'prepare', op: p.op, oh: p.opHash, run: p.run,
             bind: p.bind, pkg: p.pkg, hash: p.hash };
}

/** {a:"start", run, t_start, start_in_ms, start?: {role: mission}} */
export function fn_startMsg(p: {
    run: string; tStart?: number; startInMs?: number;
    start?: Record<string, string>;
}): Record<string, unknown> {
    const ms: Record<string, unknown> = {
        a: 'start', run: p.run,
        start_in_ms: p.startInMs ?? DEPLOY_START_IN_MS,
    };
    if (p.tStart !== undefined) ms.t_start = p.tStart;
    if (p.start !== undefined && Object.keys(p.start).length > 0) ms.start = p.start;
    return ms;
}

/** {a:"abort", run, why} */
export function fn_abortMsg(p: { run: string; why?: string }): Record<string, unknown> {
    return { a: 'abort', run: p.run, why: p.why ?? 'operator' };
}

/** {a:"status", run} */
export function fn_statusMsg(p: { run: string }): Record<string, unknown> {
    return { a: 'status', run: p.run };
}
