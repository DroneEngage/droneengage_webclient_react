/**
 * TASK-05 — emit/action manifest rows + trigger normalization.
 *
 * Emit anchor rule (the full table — anchors are always NAV items, never
 * "the most recently emitted FC item"):
 *
 *   | preceding step                    | at_seq                       | on        |
 *   |-----------------------------------|------------------------------|-----------|
 *   | positioned nav (wp, takeoff,      | that nav item's primary seq  | 'reached' |
 *   |   loiter time/turns, land, guided)|                              |           |
 *   | loiter unlim, rtl                 | that nav item's seq          | 'start'   |
 *   | gate                              | the gate's `release` seq     | 'start'   |
 *   | branch                            | compile error (unreachable)  | —         |
 *   | set                               | the nav step before the set  | as above  |
 *   | none (emit is the first step)     | the mission's first NAV item | 'start'   |
 *
 * The two forward anchors (post-gate release, mission start) resolve to
 * the SAME thing — the next NAV item emitted after the emit step — so the
 * row waits in ctx.pendingAnchor and fn_resolveAnchor backfills `at_seq`
 * wherever pendingRelease resolves. A gate's release is never the
 * contingency item: on an rtl/land timeout the emit must NOT fire.
 *
 * Step `actions[]` anchor to the nav step's own primary seq (first item —
 * the v1 `ls` rule; for guided that is the waypoint, not GUIDED_ENABLE).
 * `on:"start"` = when at_seq becomes MISSION_CURRENT; `on:"reached"` = on
 * MISSION_ITEM_REACHED.
 *
 * Pure module — no DOM/session imports.
 */

import { fn_checkParams, fn_checkParamsExpr, type CapRegistryAction } from './capRegistry';
import type { Diag } from './errors';
import { MANUAL_TRIGGER, type EmitStep, type ManifestRow, type Mission, type NavStep, type Trigger } from './types';
import type { WalkCtx } from './compile';

/**
 * Emit step -> an 'emit' manifest row (no fc_item). The anchor is resolved
 * from the walk state per the table above; forward anchors go to
 * ctx.pendingAnchor and get `at_seq` backfilled at the next NAV item.
 */
export function fn_compileEmitStep(p_step: EmitStep, p_path: string, ctx: WalkCtx, err: Diag): void {
    if (ctx.afterBranch) {
        err(`${p_path}.emit`, 'emit after branch is unreachable; put it at the start of the target missions');
        return;
    }
    const row: ManifestRow = {
        mission: ctx.missionId, step: p_step.id, kind: 'emit',
        event: p_step.emit,
    };
    if (p_step.payload !== undefined) row.payload = p_step.payload;
    if (ctx.anchorPending || ctx.lastAnchorSeq === null) {
        // forward anchor — the next NAV item (gate release, or the
        // mission's first item when the emit leads the mission).
        row.on = 'start';
        ctx.pendingAnchor.push(row);
    } else {
        row.at_seq = ctx.lastAnchorSeq;
        row.on = ctx.lastAnchorOn;
    }
    ctx.manifest.push(row);
    if (ctx.declaredEvents.has(p_step.emit)) ctx.usedEvents.add(p_step.emit);
}

/**
 * Resolve a capability action's `with` against the registry (shared by nav
 * actions and SU-01 sensor do/on_exit entries): a typed advert fills
 * missing defaults so the vehicle gets complete params; bridge/stub
 * entries pass `with` through untyped. `action` is undefined when the
 * registry does not know the name (an error is also emitted).
 */
export function fn_capWithArgs(p_do: string, p_with: Record<string, unknown> | undefined, p_path: string,
    ctx: WalkCtx, err: Diag, p_exprOk = false): { action: CapRegistryAction | undefined; with?: Record<string, unknown> } {
    const action = ctx.registry.action(p_do);
    if (action === undefined) {
        err(`${p_path}.do`, ctx.registry.source === 'unit'
            ? `unknown action '${p_do}' on unit ${ctx.registry.unit ?? 'unit'}`
            : `unknown action '${p_do}' (Phase 1 stub)`);
        return { action };
    }
    let withArgs = p_with;
    if (ctx.registry.source === 'unit' && action.src !== 'bridge') {
        // P4B-01 — whitelisted fields (template each_point, event-driven
        // sensor do) may carry "${…}" values: checked for name/required
        // only, typed at instantiation.
        const chk = p_exprOk ? fn_checkParamsExpr(action, p_with) : fn_checkParams(action, p_with);
        for (const e of chk.errors) {
            err(`${p_path}.with.${e.path}`, e.message);
        }
        if (p_with !== undefined || Object.keys(chk.filled).length > 0) withArgs = chk.filled;
    }
    return { action, with: withArgs };
}

/**
 * Nav-step `actions[]` -> 'action' manifest rows anchored to the step's
 * primary seq. Validator already enforced membership/on values; the
 * checks here are the belt (same convention as compileNav).
 */
export function fn_compileStepActions(p_step: NavStep, p_firstSeq: number, p_path: string, ctx: WalkCtx, err: Diag): void {
    if (p_step.actions === undefined) return;
    const reachedUnreliable = p_step.nav === 'rtl' || (p_step.nav === 'loiter' && p_step.unlim === true);
    for (let i = 0; i < p_step.actions.length; ++i) {
        const a = p_step.actions[i];
        const apath = `${p_path}.actions[${i}]`;
        if (a.on === 'reached' && reachedUnreliable) {
            err(`${apath}.on`, `'reached' is never reliable on ${p_step.nav}${p_step.nav === 'loiter' ? ' with unlim:true' : ''}`);
            continue;
        }
        const resolved = fn_capWithArgs(a.do, a.with, apath, ctx, err);
        if (resolved.action === undefined) continue;
        const row: ManifestRow = {
            at_seq: p_firstSeq, on: a.on,
            // P4B-03A — expanded steps keep the parent pattern id as `step`
            // and their geometric tag as `sub` (lane action anchoring).
            mission: ctx.missionId, step: p_step.parent ?? p_step.id, kind: 'action',
            do: a.do,
        };
        if (p_step.tag !== undefined) row.sub = p_step.tag;
        if (resolved.with !== undefined) row.with = resolved.with;
        ctx.manifest.push(row);
    }
}

/**
 * mission.trigger -> the normalized package Trigger (one shape
 * everywhere). P4B-01: `when`/`once_per` ride the event form; absent keys
 * keep Phase-1 output byte-identical.
 */
export function fn_normalizeTrigger(trigger: Mission['trigger']): Trigger {
    const name = typeof trigger === 'string' ? trigger : trigger.event;
    if (name === MANUAL_TRIGGER) return { type: 'manual' };
    if (name === 'op.start') return { type: 'op.start' };
    if (typeof trigger === 'object' && (trigger.when !== undefined || trigger.once_per !== undefined)) {
        return {
            type: 'event', event: name,
            ...(trigger.when !== undefined ? { when: trigger.when } : {}),
            ...(trigger.once_per !== undefined ? { once_per: trigger.once_per } : {}),
        };
    }
    return { type: 'event', event: name };
}

/**
 * Exactly one mission per role may trigger on 'op.start' — manual-only
 * libraries (zero) are legal.
 */
export function fn_checkOpStart(p_lib: Record<string, Mission>, p_path: string, err: Diag): void {
    const starts = Object.keys(p_lib).filter(
        (mid) => fn_normalizeTrigger(p_lib[mid].trigger).type === 'op.start');
    if (starts.length > 1) {
        err(p_path, `only one op.start mission per role — found ${starts.length}: ${starts.join(', ')}`);
    }
}
