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

/** P4F-04 — the freshest grant state a unit reported for this run. */
export interface LaunchGrantState {
    id: string;
    /** 'none' only from a status.launch fold; {a:"grant"} carries valid|void|used|rejected */
    st: 'none' | 'valid' | 'void' | 'used' | 'rejected';
    why?: string;
    leftS?: number;
    usesLeft?: number;
}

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
    /** P4F-04 — ready.site_auto_launch: the unit's own config gate */
    siteAutoLaunch?: boolean;
    /** P4F-04 — ready.launch.envelope_hash; the authorize gate compares it to pkg.launch */
    launchEnvelopeHash?: string;
    /** P4F-04 — the freshest grant fold ({a:"grant"} or status.launch) */
    grant?: LaunchGrantState;
    /** D4 — ready.fs / status.launch.fs: the FC failsafe report; gcs===0 flags an unclean ready */
    fs?: { gcs?: number | null; thr?: number | null; bl?: number | null; bc?: number | null };
    /** D4 — ready.warn / status.launch.warn: degraded-but-not-refusing warnings */
    fsWarn?: string[];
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
    fn_noteReply(party: string, msg: {
        a?: string; run?: string; hash?: string; why?: string; st?: string; role?: string;
        site_auto_launch?: boolean; launch?: unknown; grant?: string; left_s?: number; uses_left?: number;
        fs?: unknown; warn?: unknown;
    }): boolean {
        if (msg === null || typeof msg !== 'object' || typeof msg.a !== 'string') return false;
        const u = this.fn_unit(party);
        if (u === undefined) return false;

        switch (msg.a) {
            case 'ready':
                if (msg.run !== this.m_s.run) return false;   // another run's reply
                this.fn_foldReady(u, msg);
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
            case 'grant':
                // P4F-04 — grant state after authorize/revoke (and on every
                // change): foreign run ignored, unknown st ignored.
                if (msg.run !== this.m_s.run) return false;
                if (typeof msg.grant !== 'string' || !fn_isGrantSt(msg.st)) return false;
                u.grant = {
                    id: msg.grant,
                    st: msg.st,
                    why: typeof msg.why === 'string' ? msg.why : undefined,
                    leftS: typeof msg.left_s === 'number' ? msg.left_s : undefined,
                    usesLeft: typeof msg.uses_left === 'number' ? msg.uses_left : undefined,
                };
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
    private fn_noteStatus(u: DeployUnitState, msg: { run?: string; st?: string; hash?: string; role?: string; launch?: unknown }): boolean {
        const before = `${u.phase}|${u.why ?? ''}|${u.grant?.st ?? ''}`;
        // P4F-04 — the additive status.launch block folds into the grant
        // state ('none' clears any grant this run had).
        const l = msg.launch;
        if (l !== null && typeof l === 'object') {
            const ls = l as { grant?: string; id?: string; why?: string; left_s?: number; uses_left?: number;
                              fs?: unknown; warn?: unknown };
            // D4 — the launch block carries the FC failsafe report.
            // DE-0193 — when fs is present warn is authoritative:
            // de_mavlink omits it when empty, so an absent warn clears
            // the old list instead of keeping a stale one.
            const fs = fn_deployFs(ls.fs);
            if (fs !== undefined) u.fs = fs;
            const warn = fn_stringArray(ls.warn);
            if (warn !== undefined || fs !== undefined) u.fsWarn = warn;
            if (typeof ls.grant === 'string') {
                if (ls.grant === 'none') {
                    u.grant = undefined;
                } else if (fn_isGrantSt(ls.grant) && typeof ls.id === 'string') {
                    u.grant = {
                        id: ls.id,
                        st: ls.grant,
                        why: typeof ls.why === 'string' ? ls.why : undefined,
                        leftS: typeof ls.left_s === 'number' ? ls.left_s : undefined,
                        usesLeft: typeof ls.uses_left === 'number' ? ls.uses_left : undefined,
                    };
                }
            }
        }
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
        return `${u.phase}|${u.why ?? ''}|${u.grant?.st ?? ''}` !== before;
    }

    /** the {a:"ready"} fold — shared by the reply path and MP-0497's
     *  replacement commit (the late joiner's ready fields land on its
     *  new unit row exactly like a normal PREPARE answer). */
    private fn_foldReady(u: DeployUnitState, msg: {
        hash?: string; site_auto_launch?: boolean; launch?: unknown;
        fs?: unknown; warn?: unknown;
    }): void {
        u.phase = 'ready';
        u.hash = typeof msg.hash === 'string' ? msg.hash : undefined;
        // P4F-04 — additive launch fields on the ready reply
        u.siteAutoLaunch = typeof msg.site_auto_launch === 'boolean' ? msg.site_auto_launch : undefined;
        u.launchEnvelopeHash = fn_readyEnvelopeHash(msg.launch);
        // D4 — additive failsafe fields on the ready reply
        u.fs = fn_deployFs(msg.fs);
        u.fsWarn = fn_stringArray(msg.warn);
        u.why = undefined;
    }

    // ------------------------------------------------ MP-0497 unit replace

    /**
     * Commit a unit replacement inside the live run: `from` leaves its
     * role's party list and `to` takes its slot; `from`'s unit row is
     * replaced by `to` (phase 'started' — the caller sends the
     * late-join START and only commits on the 'started' reply).
     * `p_ready` is the replacement's {a:"ready"} reply so the launch /
     * failsafe folds land like a normal PREPARE answer. Returns false
     * when `from` is not a bound unit of this session or `to` is
     * already known.
     */
    fn_applyReplace(p_from: string, p_to: string, p_ready?: {
        hash?: string; site_auto_launch?: boolean; launch?: unknown;
        fs?: unknown; warn?: unknown;
    }): boolean {
        const u = this.fn_unit(p_from);
        if (u === undefined || p_to === '' || p_to === p_from) return false;
        if (this.fn_unit(p_to) !== undefined) return false;
        const role = u.role;
        const parties = this.m_s.binding[role] ?? [];
        if (!parties.includes(p_from)) return false;
        if (parties.includes(p_to)) return false;
        if (Object.values(this.m_s.binding).some((ps) => ps.includes(p_to))) return false;

        this.m_s.binding = {
            ...this.m_s.binding,
            [role]: parties.map((p) => (p === p_from ? p_to : p)),
        };
        const nu: DeployUnitState = {
            party: p_to, role, phase: 'started',
            armed: false, needsArm: u.needsArm,
        };
        if (p_ready !== undefined && p_ready !== null) {
            this.fn_foldReady(nu, p_ready);
            nu.phase = 'started';   // the late-join START already went out
        }
        this.m_s.units = this.m_s.units.filter((x) => x.party !== p_from);
        this.m_s.units.push(nu);
        return true;
    }

    // ------------------------------------------------ START gate

    /** every unit READY and armed (unless its role is arm-exempt, S12). */
    fn_canStart(): boolean {
        return this.m_s.units.length > 0 &&
            this.m_s.units.every((u) => u.phase === 'ready' && (u.armed || !u.needsArm)
                && u.fs?.gcs !== 0);   // D4: a disabled GCS failsafe is not a clean ready
    }

    /** why START is disabled - one line per blocker, for the dialog. */
    fn_startBlockers(): string[] {
        const out: string[] = [];
        for (const u of this.m_s.units) {
            if (u.phase !== 'ready') {
                out.push(`${u.party}: ${u.phase}${u.why ? ` (${u.why})` : ''}`);
            } else if (u.needsArm && !u.armed) {
                out.push(`${u.party}: not armed`);
            } else if (u.fs?.gcs === 0) {
                out.push(`${u.party}: gcs failsafe disabled (FS_GCS_ENABLE=0)`);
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

/** {a:"rebind", run, role, from, to} — MP-0496/MP-0497 unit replace. */
export function fn_rebindMsg(p: {
    run: string; role: string; from: string; to: string;
}): Record<string, unknown> {
    return { a: 'rebind', run: p.run, role: p.role, from: p.from, to: p.to };
}

/**
 * {a:"amend", run, oh, base, pkg, hash} — MP-0494/MP-0492 stage: the
 * two-phase live amend's first send. `oh` is the NEW operation hash,
 * `base` the package hash the unit holds, `pkg`/`hash` the amended
 * role package (canonical bytes + their sha256). The unit validates
 * and stages a merge; nothing changes until the commit lands.
 */
export function fn_amendMsg(p: {
    run: string; opHash: string; base: string; pkg: string; hash: string;
}): Record<string, unknown> {
    return { a: 'amend', run: p.run, oh: p.opHash, base: p.base,
             pkg: p.pkg, hash: p.hash };
}

/**
 * {a:"commit", run, hash} — MP-0494/MP-0492 apply: sent once every
 * bound unit answered 'amended'. `hash` is THAT unit's staged merge
 * hash from its 'amended' reply — the unit refuses a stale or foreign
 * commit, so the commit goes out per unit, never fleet-wide with one
 * hash.
 */
export function fn_commitMsg(p: { run: string; hash: string }): Record<string, unknown> {
    return { a: 'commit', run: p.run, hash: p.hash };
}

// ---------------------------------------------------------------------------
// P4F-04 — launch grants (authorize / revoke / grant replies)
// ---------------------------------------------------------------------------

const GRANT_ST = new Set(['valid', 'void', 'used', 'rejected']);

function fn_isGrantSt(v: unknown): v is LaunchGrantState['st'] {
    return typeof v === 'string' && GRANT_ST.has(v);
}

/** D4 — ready.fs / status.launch.fs -> the FC failsafe report (undefined when absent). */
function fn_deployFs(fs: unknown): DeployUnitState['fs'] {
    if (fs === null || typeof fs !== 'object') return undefined;
    const f = fs as { gcs?: unknown; thr?: unknown; bl?: unknown; bc?: unknown };
    const num = (v: unknown): number | null | undefined =>
        (typeof v === 'number' ? v : (v === null ? null : undefined));
    return { gcs: num(f.gcs), thr: num(f.thr), bl: num(f.bl), bc: num(f.bc) };
}

/** a wire string[] field -> a string[] (undefined when not an array). */
function fn_stringArray(v: unknown): string[] | undefined {
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : undefined;
}

/** ready.launch -> the unit's reported envelope hash (undefined when absent). */
function fn_readyEnvelopeHash(launch: unknown): string | undefined {
    if (launch === null || typeof launch !== 'object') return undefined;
    const l = launch as { has_envelope?: boolean; envelope_hash?: string };
    return l.has_envelope === true && typeof l.envelope_hash === 'string'
        ? l.envelope_hash : undefined;
}

/** A grant a GCS sends on 1094 authorize — bound to one unit/run/envelope. */
export interface LaunchGrant {
    id: string;                 // uuid v4, fresh per authorize
    role: string;
    party: string;              // the bound unit
    envelope_hash: string;      // == pkg.launch.envelope_hash
    valid_for_s: number;
    max_launches: number;
    by: string;                 // operator display (not verified by the unit)
    gcs: string;                // this GCS's party
}

/** typed failure from fn_buildGrant — the dialog shows `message`. */
export class CLaunchGrantError extends Error {
    code: 'no_envelope' | 'bounds';
    constructor(code: 'no_envelope' | 'bounds', msg: string) {
        super(msg);
        this.code = code;
    }
}

function fn_uuidV4(): string {
    return (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : `grant-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

/**
 * Mint a grant bound to `p_party` for `p_run`. Enforces the two bounds
 * the envelope declares: valid_for_s <= envelope.valid_for_s and
 * max_launches <= envelope.max_launches. Throws CLaunchGrantError when
 * the package carries no launch block or a bound is exceeded; defaults
 * a missing bound to the envelope value. `p_choice.id` overrides the
 * minted id (tests).
 */
export function fn_buildGrant(p_pkg: { launch?: { envelope: {
    valid_for_s: number; max_launches: number; }; envelope_hash: string } },
    p_role: string, p_party: string, p_run: string,
    p_choice: { validForS?: number; maxLaunches?: number; by: string; gcs: string; id?: string }): LaunchGrant {
    void p_run;   // the run binds on the message, not inside the grant object
    const launch = p_pkg.launch;
    if (launch === undefined) {
        throw new CLaunchGrantError('no_envelope', 'the package has no launch envelope — the role cannot be authorized');
    }
    const env = launch.envelope;
    const validForS = p_choice.validForS ?? env.valid_for_s;
    const maxLaunches = p_choice.maxLaunches ?? env.max_launches;
    if (validForS > env.valid_for_s) {
        throw new CLaunchGrantError('bounds', `valid_for_s ${validForS} exceeds the envelope's ${env.valid_for_s}`);
    }
    if (maxLaunches > env.max_launches) {
        throw new CLaunchGrantError('bounds', `max_launches ${maxLaunches} exceeds the envelope's ${env.max_launches}`);
    }
    return {
        id: p_choice.id ?? fn_uuidV4(),
        role: p_role,
        party: p_party,
        envelope_hash: launch.envelope_hash,
        valid_for_s: validForS,
        max_launches: maxLaunches,
        by: p_choice.by,
        gcs: p_choice.gcs,
    };
}

/** {a:"authorize", run, grant:{id, role, party, envelope_hash, valid_for_s, max_launches, by, gcs}} */
export function fn_authorizeMsg(p: { run: string; grant: LaunchGrant }): Record<string, unknown> {
    const g = p.grant;
    return {
        a: 'authorize', run: p.run,
        grant: {
            id: g.id, role: g.role, party: g.party,
            envelope_hash: g.envelope_hash,
            valid_for_s: g.valid_for_s,
            max_launches: g.max_launches,
            by: g.by, gcs: g.gcs,
        },
    };
}

/** {a:"revoke_launch", run, grant:"<id>"} */
export function fn_revokeLaunchMsg(p: { run: string; grantId: string }): Record<string, unknown> {
    return { a: 'revoke_launch', run: p.run, grant: p.grantId };
}

/**
 * P4F-04 — the never-stored rule: a grant binds one unit/run/envelope
 * and is never kept for later (not in localStorage, the cloud package
 * store or the deploy restore blob). The persist path serializes the
 * return of this; a restored unit's grant state is rebuilt from the
 * unit's grant/status replies, never from storage.
 */
export function fn_sanitizeSession(p_data: DeploySessionData): DeploySessionData {
    return {
        ...p_data,
        units: p_data.units.map((u) => {
            if (u.grant === undefined) return u;
            const clean = { ...u };
            delete clean.grant;
            return clean;
        }),
    };
}
