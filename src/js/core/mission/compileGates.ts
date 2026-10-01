/**
 * TASK-04 — gate step -> FC items: approach + timed hold + contingency.
 * TASK-06 — branch step -> the same encoding with two exits (bottom).
 *
 * A gate compiles to:
 *
 *   seq A:   WAYPOINT(pos)              kind "gate.approach"    only when pos is
 *            given and differs from the previous nav position — otherwise the
 *            previous nav item IS the approach (it completes on arrival).
 *   seq S:   fn_holdItem(vehicle, timeout, pos)   kind "gate.hold"
 *   seq S+1: fn_contingencyItem(on_timeout)       kind "gate.contingency"
 *            (absent for "continue"; "hold" = unbounded hold, error on rover)
 *   seq R:   first NAV item of the next step (or the mission's end.hold)
 *
 * Corner-cut rule: "holding" means MISSION_CURRENT == S, which becomes
 * true when the FC *starts* item S — safe only because the item before S
 * always completes on arrival at the gate position. The companion releases
 * the gate with MISSION_SET_CURRENT(R), and only while CURRENT == S.
 *
 * `release` is unknown when the gate compiles, so the hold row is pushed
 * onto ctx.pendingRelease and compile.ts backfills the seq of the next
 * NAV item (or end.hold).
 *
 * Position resolution: explicit pos wins (rel frame, alt defaults to the
 * previous known altitude); otherwise the gate holds where the last nav
 * step left the vehicle, keeping its altitude frame (fn_navPos' marker).
 * With neither it is a compile error (the validator rejects it first).
 */

import { fn_emit, fn_resolveAnchor, type WalkCtx } from './compile';
import { fn_compileSetStep } from './compileNav';
import { fn_holdItem, fn_contingencyItem } from './fcHolds';
import { MAV_CMD_NAV_WAYPOINT, MAV_FRAME_GLOBAL_RELATIVE_ALT } from './mavConst';
import type { Diag } from './errors';
import type {
    BranchStep, CondTerm, GateCond, GateSpec, GateStep, ManifestRow, Pos, SetStep,
} from './types';

/** gate.approach acceptance radius — gates carry no accept_radius field. */
const GATE_APPROACH_RADIUS = 5;

const EARTH_RADIUS_M = 6371000;

const RE_V1_EVENT = /^v1\.[0-9]+$/;
const RE_RESERVED_EVENT = /^(op|sys)\.[a-z][a-z0-9_]*$/;

/**
 * P4A-02 — normalize a gate spec: `{event}` keeps the simple form (the
 * row's `event` field — Phase 2 P2-06 reads it); every other form becomes
 * the `cond` object ({all_of|any_of|time_at|arrive_at}).
 */
export function fn_gateCondition(gate: GateSpec): { event?: string; cond?: GateCond } {
    if (gate.event !== undefined) return { event: gate.event };
    if (gate.all_of !== undefined) return { cond: { all_of: gate.all_of } };
    if (gate.any_of !== undefined) return { cond: { any_of: gate.any_of } };
    if (gate.time_at !== undefined) return { cond: { time_at: gate.time_at } };
    if (gate.arrive_at !== undefined) return { cond: { arrive_at: gate.arrive_at } };
    return {};
}

/** Every event name a gate condition references (event / all_of / any_of terms). */
export function fn_gateCondEvents(gate: GateSpec): string[] {
    const events: string[] = [];
    const term = (t: CondTerm): void => { events.push(typeof t === 'string' ? t : t.event); };
    if (gate.event !== undefined) events.push(gate.event);
    for (const t of gate.all_of ?? []) term(t);
    for (const t of gate.any_of ?? []) term(t);
    return events;
}

/** Great-circle distance in metres (haversine) between two lat/lngs. */
function fn_distMeters(a: [number, number, number], b: Pos): number {
    const rad = Math.PI / 180;
    const dLat = (b[0] - a[0]) * rad;
    const dLng = (b[1] - a[1]) * rad;
    const s = Math.sin(dLat / 2) * Math.sin(dLat / 2)
        + Math.cos(a[0] * rad) * Math.cos(b[0] * rad)
        * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

function fn_samePos(a: [number, number, number], b: [number, number, number]): boolean {
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** Flush any buffered set steps after a nav item (validator-bypass belt). */
function fn_flushSets(ctx: WalkCtx, err: Diag): void {
    for (const p of ctx.pendingSets) {
        fn_emit(ctx, fn_compileSetStep(p.step as SetStep, p.path, err), p.step.id);
    }
    ctx.pendingSets = [];
}

/**
 * Gate/branch hold position: explicit pos wins (rel frame, alt defaults to
 * the previous known altitude); otherwise where the last nav step left the
 * vehicle, keeping its altitude frame. With neither it is a compile error
 * (the validator rejects it first).
 */
function fn_stepHoldPos(p_pos: Pos | undefined, p_id: string, p_kind: string, p_path: string,
    ctx: WalkCtx, err: Diag, warn: Diag): { pos: [number, number, number]; ft: number } | null {
    if (p_pos !== undefined) {
        const prevAlt = ctx.lastPos?.pos[2];
        if (p_pos.length !== 3 && prevAlt === undefined) {
            warn(`${p_path}.pos`, `${p_kind} '${p_id}' pos has no alt and no previous altitude to inherit — holding at alt 0`);
        }
        return {
            pos: [p_pos[0], p_pos[1], p_pos.length === 3 ? p_pos[2] : prevAlt ?? 0],
            ft: MAV_FRAME_GLOBAL_RELATIVE_ALT,
        };
    }
    if (ctx.lastPos !== null) {
        return { pos: ctx.lastPos.pos, ft: ctx.lastPos.ft };
    }
    err(`${p_path}.pos`, `${p_kind} '${p_id}' has no position — give it pos, or put a positioned nav step before it`);
    return null;
}

/**
 * p_leg — arrive_at's timed leg: the next positioned nav item's pos and any
 * `set speed` between the gate and it; null when there is none or a
 * gate/branch intervenes (validator error).
 */
export function fn_compileGateStep(p_step: GateStep, p_path: string, p_leg: { pos: Pos; speed?: number } | null, ctx: WalkCtx, err: Diag, warn: Diag): void {
    // re-assert every event the condition references (validator enforced it)
    for (const ev of fn_gateCondEvents(p_step.gate)) {
        if (!ctx.declaredEvents.has(ev) && !RE_V1_EVENT.test(ev) && !RE_RESERVED_EVENT.test(ev)) {
            err(`${p_path}.gate`, `gate event '${ev}' is not declared (validator should have caught this)`);
            return;
        }
        if (ctx.declaredEvents.has(ev)) ctx.usedEvents.add(ev);
    }
    // P4A-02 — arrive_at needs a leg to time; the validator errors first.
    if (p_step.gate.arrive_at !== undefined && p_leg === null) {
        err(`${p_path}.gate.arrive_at`, `arrive_at needs a following positioned nav item with no gate/branch in between — the leg it times (validator should have caught this)`);
        return;
    }

    // ---- resolve the gate position and the approach decision -----------
    const hp = fn_stepHoldPos(p_step.pos, p_step.id, 'gate', p_path, ctx, err, warn);
    if (hp === null) return;
    const gatePos = hp.pos;
    const gateFt = hp.ft;
    const approach = p_step.pos !== undefined
        && (ctx.lastPos === null || !fn_samePos(ctx.lastPos.pos, gatePos));

    // this step's first NAV item is the previous gate's release seq — and
    // the forward anchor of any emit rows waiting on it
    const firstSeq = ctx.fc_items.length + 1;
    fn_resolveAnchor(ctx, firstSeq);

    const radius = p_step.radius ?? 0;
    if (approach) {
        fn_emit(ctx, [{
            item: {
                c: MAV_CMD_NAV_WAYPOINT, ft: gateFt,
                mv: [0, GATE_APPROACH_RADIUS, 0, 0, gatePos[0], gatePos[1], gatePos[2]],
            },
            kind: 'gate.approach',
        }], p_step.id);
    }

    const holdSeq = ctx.fc_items.length + 1;
    // P4A-02 — the simple {event} form keeps `event` (P2-06 reads it);
    // every other form is normalized into `cond`.
    const gc = fn_gateCondition(p_step.gate);
    const holdRow: ManifestRow = {
        seq: holdSeq, mission: ctx.missionId, step: p_step.id, kind: 'gate.hold',
        ...(gc.event !== undefined ? { event: gc.event } : {}),
        ...(gc.cond !== undefined ? { cond: gc.cond } : {}),
        // P4F-01 — bounds the fact's receipt-age (event form; all_of/any_of
        // terms carry their own max_age_s inside `cond`)
        ...(p_step.gate.max_age_s !== undefined ? { max_age_s: p_step.gate.max_age_s } : {}),
        timeout: p_step.timeout, on_timeout: p_step.on_timeout,
    };
    if (p_step.gate.arrive_at !== undefined && p_leg !== null) {
        // the leg the supervisor times: gate position -> next nav item, at
        // the speed in force on it (a set between gate and nav wins).
        // leg_speed null = no set speed earlier in this mission: the
        // vehicle's current speed.
        holdRow.leg_m = fn_distMeters(gatePos, p_leg.pos);
        holdRow.leg_speed = p_leg.speed ?? ctx.lastSpeed;
    }
    ctx.fc_items.push(fn_holdItem(ctx.vehicle, p_step.timeout, gatePos, radius, gateFt));
    ctx.manifest.push(holdRow);
    ctx.pendingRelease.push(holdRow);

    // sets buffered before the gate apply to the approach/hold leg
    fn_flushSets(ctx, err);

    switch (p_step.on_timeout) {
        case 'continue':
            break;
        case 'hold':
            if (ctx.vehicle === 'rover') {
                err(`${p_path}.on_timeout`, 'rover hold policy unsupported — use rtl/land/continue');
                break;
            }
            fn_emit(ctx, [{ item: fn_holdItem(ctx.vehicle, null, gatePos, radius, gateFt), kind: 'gate.contingency' }], p_step.id);
            break;
        case 'end':
            // SU-01 sensor vocabulary on a flight gate (validator should
            // have caught this) — no contingency item for a non-FC end.
            err(`${p_path}.on_timeout`, `gate on_timeout 'end' is for sensor missions (validator should have caught this)`);
            break;
        default:
            fn_emit(ctx, [{ item: fn_contingencyItem(p_step.on_timeout, gatePos), kind: 'gate.contingency' }], p_step.id);
    }

    // the vehicle holds at the gate position. An emit after a gate anchors
    // to the gate's `release` seq with on:'start' — unknown until the next
    // NAV item compiles — so mark the anchor pending (TASK-05 table); it
    // must never point at the contingency item (rtl/land timeout).
    ctx.lastPos = { pos: gatePos, ft: gateFt };
    ctx.lastAnchorSeq = null;
    ctx.anchorPending = true;
}

/**
 * TASK-06 — branch step: a gate with two exits.
 *
 * Same encoding as a gate (approach rule, timed hold) but no `release`:
 * the supervisor jumps to `then_seq` when `if_event` is latched while
 * CURRENT == S, and to `else_seq` on timeout when on_timeout is 'else'.
 * For rtl|land the timeout outcome is an FC-side contingency item — the
 * branch is always the last step, so for 'else' the item after the hold
 * IS the mission's end.hold block (dead companion ends in the end
 * backstop; no special layout).
 *
 * `then`/`else` resolve to NAV seqs in compile.ts's second pass: a
 * mission id -> its segment.start (forward reference), 'standby' -> this
 * mission's end.hold (park with the normal end backstop).
 */
export function fn_compileBranchStep(p_step: BranchStep, p_path: string, ctx: WalkCtx, err: Diag, warn: Diag): void {
    const branch = p_step.branch;
    // re-assert the event reference (validator already enforced it)
    const event = branch.if_event;
    if (!ctx.declaredEvents.has(event) && !RE_V1_EVENT.test(event) && !RE_RESERVED_EVENT.test(event)) {
        err(`${p_path}.branch.if_event`, `branch event '${event}' is not declared (validator should have caught this)`);
        return;
    }
    if (ctx.declaredEvents.has(event)) ctx.usedEvents.add(event);
    if (p_step.on_timeout === 'else' && branch.else === undefined) {
        err(`${p_path}.on_timeout`, `on_timeout 'else' requires branch.else to be present (validator should have caught this)`);
        return;
    }

    const hp = fn_stepHoldPos(p_step.pos, p_step.id, 'branch', p_path, ctx, err, warn);
    if (hp === null) return;
    const branchPos = hp.pos;
    const branchFt = hp.ft;
    const approach = p_step.pos !== undefined
        && (ctx.lastPos === null || !fn_samePos(ctx.lastPos.pos, branchPos));

    // this step's first NAV item resolves prior gate releases / emit anchors
    const firstSeq = ctx.fc_items.length + 1;
    fn_resolveAnchor(ctx, firstSeq);

    const radius = p_step.radius ?? 0;
    if (approach) {
        fn_emit(ctx, [{
            item: {
                c: MAV_CMD_NAV_WAYPOINT, ft: branchFt,
                mv: [0, GATE_APPROACH_RADIUS, 0, 0, branchPos[0], branchPos[1], branchPos[2]],
            },
            kind: 'branch.approach',
        }], p_step.id);
    }

    const holdSeq = ctx.fc_items.length + 1;
    const holdRow: ManifestRow = {
        seq: holdSeq, mission: ctx.missionId, step: p_step.id, kind: 'branch.hold',
        if_event: event, timeout: p_step.timeout, on_timeout: p_step.on_timeout,
        then: branch.then,
        // P4F-01 — a too-old fact does not take the 'then' exit
        ...(branch.max_age_s !== undefined ? { max_age_s: branch.max_age_s } : {}),
    };
    if (branch.else !== undefined) holdRow.else = branch.else;
    ctx.fc_items.push(fn_holdItem(ctx.vehicle, p_step.timeout, branchPos, radius, branchFt));
    ctx.manifest.push(holdRow);
    // exits resolve in pass 2 — targets may be missions compiled later
    ctx.pendingTargets.push(
        { row: holdRow, key: 'then_seq', target: branch.then, missionId: ctx.missionId, path: `${p_path}.branch.then` });
    if (branch.else !== undefined) {
        ctx.pendingTargets.push(
            { row: holdRow, key: 'else_seq', target: branch.else, missionId: ctx.missionId, path: `${p_path}.branch.else` });
    }

    // sets buffered before the branch apply to the approach/hold leg
    fn_flushSets(ctx, err);

    // 'else' parks on the supervisor's else_seq jump; the FC fall-through
    // is the end block. rtl|land get a real FC contingency item.
    if (p_step.on_timeout !== 'else') {
        fn_emit(ctx, [{ item: fn_contingencyItem(p_step.on_timeout, branchPos), kind: 'branch.contingency' }], p_step.id);
    }

    ctx.lastPos = { pos: branchPos, ft: branchFt };
    ctx.lastAnchorSeq = null;
    // steps after a branch are unreachable (validator forces it last); the
    // flag keeps the emit guard honest if that ever changes
    ctx.afterBranch = true;
}
