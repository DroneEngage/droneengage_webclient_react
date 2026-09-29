/**
 * TASK-03 — compileOperation: operation + role binding -> Package skeleton.
 *
 * Pipeline: validateOperation -> resolve role -> per-mission step walk ->
 * fc_items + manifest rows -> end block + segment table -> pass 2 branch
 * exit resolution -> requires/events/handlers pass-through -> fn_packageHash.
 *
 * All step kinds compile (nav/set TASK-03, gate TASK-04, emit/action/
 * trigger TASK-05, branch TASK-06). Never throws on bad input (errors are
 * collected); exceptions are compiler bugs.
 *
 * Pure module — no DOM/session imports, no generated MAVLink bundle.
 */

import { validateOperation, ValidationError } from './validate';
import { fn_registryFromStub, type CapRegistry } from './capRegistry';
import { fn_packageHash } from './packageHash';
import { fn_makeDiag, Diag } from './errors';
import { fn_compileNavStep, fn_compileSetStep, fn_frame, Emitted } from './compileNav';
import { fn_compileBranchStep, fn_compileGateStep } from './compileGates';
import {
    fn_checkOpStart, fn_compileEmitStep, fn_compileStepActions, fn_normalizeTrigger,
} from './compileActions';
import { fn_holdItem, fn_contingencyItem } from './fcHolds';
import { MAV_CMD_NAV_LAST, MAV_FRAME_GLOBAL_RELATIVE_ALT } from './mavConst';
import {
    RESERVED_MISSION_TARGET,
    RESERVED_STEP_ID,
    type ManifestRow, type Mission, type NavStep, type Package, type Pos, type SetStep,
    type Step, type VehicleClass,
} from './types';

export interface RoleBinding {
    role: string;
    /** concrete vehicle class of the bound vehicle */
    vehicle: VehicleClass;
    /** optional party id, informational */
    unit?: string;
}

export interface CompileResult {
    ok: boolean;
    /** hash filled when ok */
    package?: Package;
    /** blocking, path-addressed */
    errors: ValidationError[];
    warnings: ValidationError[];
    /** which registry validated the actions (TASK-P3-04). */
    registry_source?: 'stub' | 'unit';
    /** display name of the bound unit when registry_source is 'unit'. */
    registry_unit?: string;
}

const VEHICLE_CLASSES: readonly string[] = ['copter', 'plane', 'rover'];

/**
 * ArduPilot boards hold on the order of ~700 mission items — a package
 * above this warns (upload-on-activate is Phase 2 design space).
 */
const FC_ITEM_WARN_LIMIT = 600;

/** step -> its declared/defaulted end_backstop. */
function fn_endBackstop(mission: Mission): { timeout: number; then: 'rtl' | 'land' } {
    return mission.end_backstop ?? { timeout: 300, then: 'rtl' };
}

/** Where the vehicle is after a nav/gate step: position + the MAV_FRAME of its alt. */
export interface HoldPos {
    pos: [number, number, number];
    ft: number;
}

export interface WalkCtx {
    vehicle: VehicleClass;
    missionId: string;
    fc_items: Package['fc_items'];
    manifest: Package['manifest'];
    /** seq (index+1) of the first item of the most recent nav step. */
    lastAnchorSeq: number | null;
    /**
     * `on` for an emit anchored to lastAnchorSeq: 'reached' after items that
     * complete on arrival; 'start' after rtl / loiter-unlim, which are never
     * reliably reached (TASK-05 emit-anchor table).
     */
    lastAnchorOn: 'start' | 'reached';
    /** where the vehicle is after the most recent nav step (null = unknown). */
    lastPos: HoldPos | null;
    /** set steps buffered until the next positioned nav item. */
    pendingSets: { step: Step; path: string }[];
    /** gate.hold manifest rows awaiting their `release` seq (next NAV item). */
    pendingRelease: ManifestRow[];
    /**
     * True after a gate step: the next emit anchors to the gate's `release`
     * seq — unknown until the next NAV item compiles — so the row waits in
     * pendingAnchor with on:'start' (TASK-05 emit-anchor table).
     */
    anchorPending: boolean;
    /**
     * emit rows whose at_seq backfills at the next NAV item: emit-after-gate
     * (the release seq) and emit-as-first-step (the mission's first item).
     */
    pendingAnchor: ManifestRow[];
    /** a branch step was seen — anything after it is unreachable. */
    afterBranch: boolean;
    /**
     * branch.hold rows awaiting then_seq/else_seq — resolved in pass 2
     * (targets may be missions compiled later). Shared across missions.
     */
    pendingTargets: PendingTarget[];
    /** declared event names referenced by this role. */
    usedEvents: Set<string>;
    declaredEvents: ReadonlySet<string>;
    /** capability registry action rows resolve against (TASK-P3-04). */
    registry: CapRegistry;
}

/**
 * One branch exit awaiting its target seq: 'then_seq'/'else_seq' on a
 * branch.hold row. 'standby' resolves to the owning mission's end.hold;
 * a mission id resolves to that mission's segment.start (TASK-06).
 */
export interface PendingTarget {
    row: ManifestRow;
    key: 'then_seq' | 'else_seq';
    target: string;
    /** owning mission id — 'standby' resolves to its end.hold. */
    missionId: string;
    /** step path for error reporting, e.g. missions.r.m1.steps[3].branch.then */
    path: string;
}

export function fn_emit(ctx: WalkCtx, emitted: Emitted[], stepId: string): void {
    for (const e of emitted) {
        ctx.fc_items.push(e.item);
        ctx.manifest.push({ seq: ctx.fc_items.length, mission: ctx.missionId, step: stepId, kind: e.kind });
    }
}

/**
 * Backfill every row waiting on the next NAV item's seq — gate.hold
 * `release` and pending emit `at_seq` (TASK-05). Called wherever a NAV
 * item opens a step: nav steps, gate steps, the mission end hold.
 */
export function fn_resolveAnchor(ctx: WalkCtx, seq: number): void {
    for (const r of ctx.pendingRelease) r.release = seq;
    ctx.pendingRelease.length = 0;
    for (const r of ctx.pendingAnchor) r.at_seq = seq;
    ctx.pendingAnchor.length = 0;
    ctx.anchorPending = false;
}

/**
 * Where a nav step leaves the vehicle, for the next gate/end hold. The
 * altitude keeps the step's frame (abs stays MSL). lat/lng 0 = "current
 * position" on the FC (TASK-04 SITL check 5b):
 *   land → current position on the ground.
 *   rtl  → current position (home) at the previous known altitude/frame —
 *          never the last waypoint (a plane would fly back out) and never
 *          alt 0 in the air (a plane would descend into the ground).
 *          null when no altitude is known yet.
 */
function fn_navPos(step: NavStep, prev: HoldPos | null): HoldPos | null {
    const p = step.pos;
    const ft = fn_frame(step);
    switch (step.nav) {
        case 'takeoff':
            return { pos: [p ? p[0] : 0, p ? p[1] : 0, step.alt ?? 0], ft };
        case 'land':
            return { pos: p ? [p[0], p[1], 0] : [0, 0, 0], ft: MAV_FRAME_GLOBAL_RELATIVE_ALT };
        case 'rtl':
            return prev === null ? null : { pos: [0, 0, prev.pos[2]], ft: prev.ft };
        default:
            return p === undefined ? null : { pos: [p[0], p[1], p.length === 3 ? p[2] : 0], ft };
    }
}

function fn_compileMission(mission: Mission, mpath: string, ctx: WalkCtx, err: Diag, warn: Diag): void {
    for (let i = 0; i < mission.steps.length; ++i) {
        const step = mission.steps[i];
        const spath = `${mpath}.steps[${i}]`;
        if ('nav' in step) {
            const firstSeq = ctx.fc_items.length + 1;
            const emitted = fn_compileNavStep(step, ctx.vehicle, spath, err, warn);
            fn_emit(ctx, emitted, step.id);
            // the first item of a nav step is the pending gates' release seq
            // and the forward anchor of any waiting emit rows
            fn_resolveAnchor(ctx, firstSeq);
            ctx.lastAnchorSeq = firstSeq;
            ctx.lastAnchorOn = (step.nav === 'rtl' || (step.nav === 'loiter' && step.unlim === true)) ? 'start' : 'reached';
            ctx.lastPos = fn_navPos(step, ctx.lastPos);
            // DO items apply to the leg towards the NEXT nav item — emit the
            // buffer after every positioned nav step (any nav kind but rtl).
            if (step.nav !== 'rtl') {
                for (const p of ctx.pendingSets) {
                    fn_emit(ctx, fn_compileSetStep(p.step as SetStep, p.path, err), p.step.id);
                }
                ctx.pendingSets = [];
            }
            fn_compileStepActions(step, firstSeq, spath, ctx, err);
        } else if ('set' in step) {
            ctx.pendingSets.push({ step, path: spath });
        } else if ('emit' in step) {
            fn_compileEmitStep(step, spath, ctx, err);
        } else if ('gate' in step) {
            fn_compileGateStep(step, spath, ctx, err, warn);
        } else if ('branch' in step) {
            fn_compileBranchStep(step, spath, ctx, err, warn);
        }
    }
    // a set with no later positioned nav is a validator error; belt anyway
    for (const p of ctx.pendingSets) {
        err(`${p.path}.set`, `set step '${p.step.id}' has no following positioned nav step`);
    }
}

export function compileOperation(p_op: unknown, p_binding: RoleBinding, p_opts?: { registry?: CapRegistry }): CompileResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err = fn_makeDiag(errors);
    const warn = fn_makeDiag(warnings);
    const registry = p_opts?.registry ?? fn_registryFromStub();
    const provenance = { registry_source: registry.source, registry_unit: registry.unit };

    const v = validateOperation(p_op, { registry });
    warnings.push(...v.warnings);
    if (!v.ok || v.operation === undefined) {
        errors.push(...v.errors);
        return { ok: false, errors, warnings, ...provenance };
    }
    const op = v.operation;

    // ---- resolve the role -------------------------------------------------
    if (!VEHICLE_CLASSES.includes(p_binding.vehicle)) {
        err('binding.vehicle', `binding.vehicle must be one of ${VEHICLE_CLASSES.join('|')}`);
    }
    const role = op.roles?.[p_binding.role];
    if (role === undefined) {
        err(`roles.${p_binding.role}`, `binding role '${p_binding.role}' is not declared in op.roles`);
        return { ok: false, errors, warnings, ...provenance };
    }
    if (role.vehicle !== undefined && role.vehicle !== 'any' && role.vehicle !== p_binding.vehicle) {
        err(`roles.${p_binding.role}.vehicle`,
            `role '${p_binding.role}' requires vehicle '${role.vehicle}' but the binding is '${p_binding.vehicle}'`);
    }

    // ---- compile the role's mission library -------------------------------
    const pkg: Package = {
        schema: 'de.package/2',
        op: op.op,
        role: p_binding.role,
        vehicle: { type: p_binding.vehicle },
        requires: [...(role.requires ?? [])],
        fc_items: [],
        missions: {},
        manifest: [],
        events: {},
        handlers: Object.assign({}, op.handlers) as Record<string, string>,
    };

    const declaredEvents = new Set(Object.keys(op.events ?? {}));
    const usedEvents = new Set<string>();
    const lib = op.missions?.[p_binding.role] ?? {};
    // exactly one mission per role may auto-start with the operation
    fn_checkOpStart(lib, `missions.${p_binding.role}`, err);
    // branch exits resolve after every segment is known (forward refs);
    // 'standby' parks at the owning mission's end.hold — recorded per mission
    const pendingTargets: PendingTarget[] = [];
    const endHoldSeqOf = new Map<string, number>();
    for (const mid of Object.keys(lib)) {
        const mission = lib[mid];
        const mpath = `missions.${p_binding.role}.${mid}`;
        const ctx: WalkCtx = {
            vehicle: p_binding.vehicle,
            missionId: mid,
            fc_items: pkg.fc_items,
            manifest: pkg.manifest,
            lastAnchorSeq: null,
            lastAnchorOn: 'reached',
            lastPos: null,
            pendingSets: [],
            pendingRelease: [],
            anchorPending: false,
            pendingAnchor: [],
            afterBranch: false,
            pendingTargets,
            usedEvents,
            declaredEvents,
            registry,
        };
        const startSeq = pkg.fc_items.length + 1;
        fn_compileMission(mission, mpath, ctx, err, warn);

        // a mission that produced no FC item has nothing the supervisor can
        // anchor to — legal from Phase 4B, rejected in Phase 1
        if (pkg.fc_items.length === startSeq - 1) {
            err(mpath, `mission '${mid}' has no navigable steps`);
        }

        // end block: timed hold -> FC contingency -> unbounded guard.
        const bs = fn_endBackstop(mission);
        let hold = ctx.lastPos;
        if (hold === null) {
            if (p_binding.vehicle === 'plane') {
                // a plane loitering at alt 0 flies into the ground
                err(mpath, `mission '${mid}': no known altitude for the end hold — add a positioned nav step (e.g. a wp) before rtl`);
            } else {
                warn(mpath, `mission '${mid}' has no known position — end hold at the current position, alt 0`);
            }
            hold = { pos: [0, 0, 0], ft: MAV_FRAME_GLOBAL_RELATIVE_ALT };
        }
        const holdPos: Pos = hold.pos;
        // a gate as the last step releases into the mission's end.hold;
        // a pending emit after it anchors there too (on:'start')
        const endHoldSeq = pkg.fc_items.length + 1;
        fn_resolveAnchor(ctx, endHoldSeq);
        endHoldSeqOf.set(mid, endHoldSeq);
        fn_emit(ctx, [{ item: fn_holdItem(p_binding.vehicle, bs.timeout, holdPos, 0, hold.ft), kind: 'end.hold' }], RESERVED_STEP_ID);
        fn_emit(ctx, [{ item: fn_contingencyItem(bs.then, holdPos), kind: 'end.contingency' }], RESERVED_STEP_ID);
        fn_emit(ctx, [{ item: fn_holdItem(p_binding.vehicle, null, holdPos, 0, hold.ft), kind: 'end.guard' }], RESERVED_STEP_ID);

        // collect the declared trigger event
        const trigName = typeof mission.trigger === 'string' ? mission.trigger : mission.trigger.event;
        if (declaredEvents.has(trigName)) usedEvents.add(trigName);

        pkg.missions[mid] = {
            trigger: fn_normalizeTrigger(mission.trigger),
            priority: mission.priority ?? 0,
            segment: { start: startSeq, end: pkg.fc_items.length },
            end_state: mission.end,
            end_backstop: bs,
        };
    }

    // ---- pass 2: resolve branch exits -----------------------------------
    // then_seq/else_seq are always NAV items: a mission id resolves to its
    // segment.start, 'standby' to the owning mission's end.hold.
    for (const t of pendingTargets) {
        const seq = t.target === RESERVED_MISSION_TARGET
            ? endHoldSeqOf.get(t.missionId)
            : pkg.missions[t.target]?.segment.start;
        if (seq === undefined) {
            err(t.path, `branch target '${t.target}' did not resolve to a mission segment (compiler bug — the validator should have caught this)`);
        } else {
            t.row[t.key] = seq;
        }
    }

    // FC storage is finite (~700 items); the fallback is Phase 2 design
    if (pkg.fc_items.length > FC_ITEM_WARN_LIMIT) {
        warn('fc_items', `package approaches FC mission storage limits (${pkg.fc_items.length} items)`);
    }

    // events this role uses (declared names only — v1.<int> needs none)
    for (const name of usedEvents) {
        pkg.events[name] = (op.events as Record<string, unknown>)[name];
    }

    // invariant the Phase 2 supervisor relies on: one manifest row per item
    const seqRows = pkg.manifest.filter((r) => r.seq !== undefined).length;
    if (seqRows !== pkg.fc_items.length) {
        err('manifest', `internal: ${seqRows} seq rows for ${pkg.fc_items.length} fc_items (compiler bug)`);
    }
    // no anchor may point at a DO item — anchors track nav step first items
    for (const row of pkg.manifest) {
        if (row.at_seq !== undefined) {
            const anchored = pkg.fc_items[row.at_seq - 1];
            if (anchored === undefined || anchored.c >= MAV_CMD_NAV_LAST) {
                err('manifest', `internal: at_seq ${row.at_seq} does not point at a NAV item (compiler bug)`);
            }
        }
    }

    if (errors.length > 0) {
        return { ok: false, errors, warnings, ...provenance };
    }
    pkg.hash = fn_packageHash(pkg);
    return { ok: true, package: pkg, errors, warnings, ...provenance };
}
