/**
 * TASK-04 — gate step -> FC items: approach + timed hold + contingency.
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
import type { GateStep, ManifestRow, SetStep } from './types';

/** gate.approach acceptance radius — gates carry no accept_radius field. */
const GATE_APPROACH_RADIUS = 5;

const RE_V1_EVENT = /^v1\.[0-9]+$/;
const RE_RESERVED_EVENT = /^(op|sys)\.[a-z][a-z0-9_]*$/;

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

export function fn_compileGateStep(p_step: GateStep, p_path: string, ctx: WalkCtx, err: Diag, warn: Diag): void {
    // re-assert the event reference (validator already enforced it)
    const event = p_step.gate.event;
    if (!ctx.declaredEvents.has(event) && !RE_V1_EVENT.test(event) && !RE_RESERVED_EVENT.test(event)) {
        err(`${p_path}.gate.event`, `gate event '${event}' is not declared (validator should have caught this)`);
        return;
    }
    if (ctx.declaredEvents.has(event)) ctx.usedEvents.add(event);

    // ---- resolve the gate position and the approach decision -----------
    let gatePos: [number, number, number];
    let gateFt: number;
    if (p_step.pos !== undefined) {
        const prevAlt = ctx.lastPos?.pos[2];
        if (p_step.pos.length !== 3 && prevAlt === undefined) {
            warn(`${p_path}.pos`, `gate '${p_step.id}' pos has no alt and no previous altitude to inherit — holding at alt 0`);
        }
        gatePos = [p_step.pos[0], p_step.pos[1], p_step.pos.length === 3 ? p_step.pos[2] : prevAlt ?? 0];
        gateFt = MAV_FRAME_GLOBAL_RELATIVE_ALT;
    } else if (ctx.lastPos !== null) {
        gatePos = ctx.lastPos.pos;
        gateFt = ctx.lastPos.ft;
    } else {
        err(`${p_path}.pos`, `gate '${p_step.id}' has no position — give it pos, or put a positioned nav step before it`);
        return;
    }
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
    const holdRow: ManifestRow = {
        seq: holdSeq, mission: ctx.missionId, step: p_step.id, kind: 'gate.hold',
        event, timeout: p_step.timeout, on_timeout: p_step.on_timeout,
    };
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
