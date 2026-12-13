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

import { validateOperation, ValidationError, fn_missionIsSensor } from './validate';
import { fn_registryFromStub, type CapRegistry } from './capRegistry';
import { fn_packageHash } from './packageHash';
import { fn_runOpHash } from './runOpHash';
import { fn_makeDiag, Diag } from './errors';
import { fn_compileNavStep, fn_compileSetStep, fn_frame, Emitted } from './compileNav';
import { fn_expandPatterns } from './patterns/expandPatterns';
import { fn_resolvePlaces } from './places/resolve';
import {
    fn_compileBranchStep, fn_compileGateStep, fn_gateCondEvents, fn_gateCondition,
} from './compileGates';
import {
    fn_capWithArgs, fn_checkOpStart, fn_compileEmitStep, fn_compileStepActions, fn_normalizeTrigger,
} from './compileActions';
import { fn_holdItem, fn_contingencyItem } from './fcHolds';
import { fn_compileLaunch, fn_launchFence } from './launch';
import { MAV_CMD_NAV_LAST, MAV_FRAME_GLOBAL_RELATIVE_ALT } from './mavConst';
import {
    RESERVED_MISSION_TARGET,
    SYS_EVENT_PAYLOADS,
    RESERVED_STEP_ID,
    type Approval, type EachPointSpec, type FcItem, type FleetMeta, type GenSpec,
    type ManifestRow, type Mission, type MissionSegment, type NavStep, type OnExitAction,
    type OpFence, type Operation, type Package, type PackageTemplate, type PkgFence,
    type Pos, type Role, type SensorMissionSegment, type SensorStep, type SetStep,
    type Step, type StepAction, type VehicleClass,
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

const VEHICLE_CLASSES: readonly string[] = ['copter', 'plane', 'rover', 'static'];

/**
 * P4A-12 — FENCETYPE_* wire values; mirrors
 * src/js/protocol/messages/js_andruavMessages.js (kept local — this module
 * stays free of the protocol bundle, like mavConst.ts).
 */
const FENCE_TYPE_LINEAR = 1;
const FENCE_TYPE_POLYGON = 2;
const FENCE_TYPE_CYLINDER = 3;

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
    /**
     * P4A-02 — the last `set speed` step seen so far in this mission
     * (m/s, null = vehicle default); gate.hold arrive_at rows carry it as
     * leg_speed.
     */
    lastSpeed: number | null;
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

export function fn_emit(ctx: WalkCtx, emitted: Emitted[], stepId: string, sub?: string): void {
    for (const e of emitted) {
        ctx.fc_items.push(e.item);
        const row: ManifestRow = { seq: ctx.fc_items.length, mission: ctx.missionId, step: stepId, kind: e.kind };
        // P4B-03A — the geometric tag inside the parent pattern step
        if (sub !== undefined) row.sub = sub;
        ctx.manifest.push(row);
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

/**
 * P4A-02 — the arrive_at leg after the gate at index `from`: the next
 * positioned nav step's pos, and the last `set speed` between the gate and
 * it (buffered sets are applied before that nav item, so they govern the
 * timed leg). null when a gate/branch intervenes or no positioned nav
 * follows — the leg would not be flown straight (validator error).
 */
function fn_arriveLeg(steps: Step[], from: number): { pos: Pos; speed?: number } | null {
    let speed: number | undefined;
    for (let j = from + 1; j < steps.length; ++j) {
        const s = steps[j];
        if ('gate' in s || 'branch' in s) return null;
        if ('set' in s && s.set === 'speed' && typeof s.speed === 'number') speed = s.speed;
        if ('nav' in s && s.nav !== 'rtl' && s.pos !== undefined) return { pos: s.pos, speed };
    }
    return null;
}

function fn_compileMission(mission: Mission, mpath: string, ctx: WalkCtx, err: Diag, warn: Diag): void {
    // P4B-01 — steps is optional on the type (templates carry none); the
    // validator guarantees them here — the `?? []` is belt.
    const steps = mission.steps ?? [];
    for (let i = 0; i < steps.length; ++i) {
        const step = steps[i];
        const spath = `${mpath}.steps[${i}]`;
        if ('nav' in step) {
            const firstSeq = ctx.fc_items.length + 1;
            const emitted = fn_compileNavStep(step, ctx.vehicle, spath, err, warn);
            // P4B-03A — expanded steps keep the parent pattern id as
            // `step` and their geometric tag as `sub` on the manifest row
            fn_emit(ctx, emitted, step.parent ?? step.id, step.tag);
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
                    const ps = p.step as SetStep;
                    fn_emit(ctx, fn_compileSetStep(ps, p.path, err), ps.parent ?? ps.id, ps.tag);
                }
                ctx.pendingSets = [];
            }
            fn_compileStepActions(step, firstSeq, spath, ctx, err);
        } else if ('set' in step) {
            ctx.pendingSets.push({ step, path: spath });
            // P4A-02 — the speed in force for later arrive_at legs
            if (step.set === 'speed' && typeof step.speed === 'number') {
                ctx.lastSpeed = step.speed;
            }
        } else if ('emit' in step) {
            fn_compileEmitStep(step, spath, ctx, err);
        } else if ('gate' in step) {
            fn_compileGateStep(step, spath,
                step.gate.arrive_at !== undefined ? fn_arriveLeg(steps, i) : null, ctx, err, warn);
        } else if ('branch' in step) {
            fn_compileBranchStep(step, spath, ctx, err, warn);
        }
    }
    // a set with no later positioned nav is a validator error; belt anyway
    for (const p of ctx.pendingSets) {
        err(`${p.path}.set`, `set step '${p.step.id}' has no following positioned nav step`);
    }
}

/**
 * SU-01 — a sensor mission compiles to a supervisor step list, never to FC
 * items: do/gate/emit/branch in authoring order. then/else keep mission
 * names (the supervisor activates the target in whichever lane it lives;
 * 'standby' ends this pass). Declared events feed pkg.events, capability
 * namespaces feed `claims`, and `with` fills from typed adverts exactly
 * like nav actions (TASK-P3-04).
 */
function fn_compileSensorMission(mission: Mission, mpath: string, ctx: WalkCtx, err: Diag): SensorMissionSegment {
    const claims = new Set<string>();
    const steps: SensorStep[] = [];
    const markEvent = (name: string): void => {
        if (ctx.declaredEvents.has(name)) ctx.usedEvents.add(name);
    };
    for (let i = 0; i < (mission.steps ?? []).length; ++i) {
        const step = (mission.steps as Step[])[i];
        const spath = `${mpath}.steps[${i}]`;
        if ('do' in step) {
            const resolved = fn_capWithArgs(step.do, step.with, spath, ctx, err);
            steps.push({
                id: step.id, k: 'do', do: step.do,
                ...(resolved.with !== undefined ? { with: resolved.with } : {}),
                timeout: step.timeout ?? 10,
                on_error: step.on_error ?? 'end',
            });
            claims.add(step.do.split('.')[0]);
        } else if ('perceive' in step) {
            // MP-0215 — the step-scoped perception override compiles to a
            // dedicated step kind: the supervisor sends perceive.configure
            // on activation and perceive.restore on pass end/abort.
            const p = step.perceive;
            steps.push({
                id: step.id, k: 'perceive',
                classes: p.classes, min_conf: p.min_conf,
                ...(p.cam !== undefined ? { cam: p.cam } : {}),
                timeout: step.timeout ?? 10,
                on_error: step.on_error ?? 'end',
            });
            claims.add('perceive');
        } else if ('track' in step) {
            // MP-0217 — the tracker lock compiles to a dedicated step
            // kind: the supervisor resolves the target's trk/cam from the
            // confirmed world-model detection, sends visual_tracker.lock,
            // and visual_tracker.unlock on pass end/abort.
            const t = step.track;
            steps.push({
                id: step.id, k: 'track',
                ...(t.target !== undefined ? { target: t.target } : {}),
                ...(t.trk !== undefined ? { trk: t.trk } : {}),
                ...(t.cls !== undefined ? { cls: t.cls } : {}),
                timeout: step.timeout ?? 10,
                on_error: step.on_error ?? 'end',
            });
            claims.add('visual_tracker');
        } else if ('gate' in step) {
            for (const ev of fn_gateCondEvents(step.gate)) markEvent(ev);
            // P4A-02 — the simple form keeps `event` (SU-02 reads it);
            // every other form is normalized into `cond` like gate.hold.
            const gc = fn_gateCondition(step.gate);
            // `when` (Phase 4A condition) is copied as-is when present
            const when = (step.gate as unknown as { when?: unknown }).when;
            steps.push({
                id: step.id, k: 'gate',
                ...(gc.event !== undefined ? { event: gc.event } : {}),
                ...(gc.cond !== undefined ? { cond: gc.cond } : {}),
                // P4F-01 — the fact-age bound on the {event} form (cond
                // terms carry their own max_age_s)
                ...(step.gate.max_age_s !== undefined ? { max_age_s: step.gate.max_age_s } : {}),
                timeout: step.timeout,
                on_timeout: step.on_timeout === 'end' ? 'end' : 'continue',
                ...(when !== undefined ? { when } : {}),
            });
        } else if ('branch' in step) {
            markEvent(step.branch.if_event);
            steps.push({
                id: step.id, k: 'branch', event: step.branch.if_event,
                timeout: step.timeout,
                then: step.branch.then,
                else: step.branch.else ?? RESERVED_MISSION_TARGET,
                // P4F-01 — the fact-age bound on if_event
                ...(step.branch.max_age_s !== undefined ? { max_age_s: step.branch.max_age_s } : {}),
            });
        } else if ('emit' in step) {
            markEvent(step.emit);
            steps.push({
                id: step.id, k: 'emit', event: step.emit,
                ...(step.payload !== undefined ? { payload: step.payload } : {}),
                ...(step.payload_from !== undefined ? { payload_from: step.payload_from } : {}),
            });
        }
    }
    const on_exit: OnExitAction[] = [];
    for (let i = 0; i < (mission.on_exit ?? []).length; ++i) {
        const x = (mission.on_exit ?? [])[i];
        const resolved = fn_capWithArgs(x.do, x.with, `${mpath}.on_exit[${i}]`, ctx, err);
        claims.add(x.do.split('.')[0]);
        on_exit.push({
            do: x.do,
            ...(resolved.with !== undefined ? { with: resolved.with } : {}),
        });
    }
    const trigName = typeof mission.trigger === 'string' ? mission.trigger : mission.trigger.event;
    markEvent(trigName);
    return {
        trigger: fn_normalizeTrigger(mission.trigger),
        priority: mission.priority ?? 0,
        // MP-0499 — 'queue' is the default: only drop/replace ship
        ...(mission.on_busy !== undefined && mission.on_busy !== 'queue'
            ? { on_busy: mission.on_busy } : {}),
        sensor: true,
        end_state: mission.end === 'repeat' ? 'repeat' : 'hold',
        ...(mission.end === 'repeat' ? { repeat_min_s: mission.repeat_min_s ?? 5 } : {}),
        claims: [...claims].sort(),
        on_exit,
        steps,
    };
}

/**
 * P4B-01 — a mission TEMPLATE compiles to static metadata only: no
 * fc_items, no manifest rows, no segment. The generated body does not
 * exist until the supervisor instantiates it (P4B-04), so the package
 * carries the trigger/precheck/approval plus the allocate/gen/each_point
 * recipe — and a position-independent end block (post_items/post_rows):
 * the timed hold -> contingency -> unbounded guard built on lat/lng 0 =
 * "current position" (TASK-04 SITL check 5b). post_rows seqs are relative
 * to the post block (1..n); the instantiator shifts them behind the
 * generated items.
 */
function fn_compileTemplate(mission: Mission, mid: string, mpath: string,
    ctx: WalkCtx, role: Role, err: Diag): PackageTemplate {
    // each_point actions resolve like nav-step actions, but their `with`
    // may carry "${…}" expressions — whitelisted, typed at instantiation.
    const eachActions: StepAction[] = [];
    for (let i = 0; i < (mission.each_point?.actions ?? []).length; ++i) {
        const a = (mission.each_point as EachPointSpec).actions[i];
        const resolved = fn_capWithArgs(a.do, a.with, `${mpath}.each_point.actions[${i}]`, ctx, err, true);
        eachActions.push({
            on: a.on, do: a.do,
            ...(resolved.with !== undefined ? { with: resolved.with } : {}),
            ...(a.approval !== undefined ? { approval: a.approval } : {}),
            ...(a.precheck !== undefined ? { precheck: [...a.precheck] } : {}),
        });
    }
    // Activation approval: explicit `approval`, else 'operator' when the
    // template touches payloads or the role starts on the ground — a
    // physical effect (or a launch) never auto-approves; plain generated
    // geometry defaults to 'auto' (P4B-09).
    const approval: Approval = mission.approval
        ?? (eachActions.some((a) => a.do.split('.')[0] === 'payload') || role.start === 'ground'
            ? 'operator' : 'auto');
    const bs = fn_endBackstop(mission);
    const holdPos: Pos = [0, 0, 0];
    const post_items: FcItem[] = [
        fn_holdItem(ctx.vehicle, bs.timeout, holdPos, 0, MAV_FRAME_GLOBAL_RELATIVE_ALT),
        fn_contingencyItem(bs.then, holdPos),
        fn_holdItem(ctx.vehicle, null, holdPos, 0, MAV_FRAME_GLOBAL_RELATIVE_ALT),
    ];
    const postKinds = ['end.hold', 'end.contingency', 'end.guard'];
    const post_rows: ManifestRow[] = post_items.map((_, i) => ({
        seq: i + 1, mission: mid, step: RESERVED_STEP_ID, kind: postKinds[i],
    }));
    // the template's trigger event counts as "used" like any mission's.
    const trigName = typeof mission.trigger === 'string' ? mission.trigger : mission.trigger.event;
    if (ctx.declaredEvents.has(trigName)) ctx.usedEvents.add(trigName);
    return {
        trigger: fn_normalizeTrigger(mission.trigger),
        priority: mission.priority ?? 0,
        // MP-0499 — 'queue' is the default: only drop/replace ship
        ...(mission.on_busy !== undefined && mission.on_busy !== 'queue'
            ? { on_busy: mission.on_busy } : {}),
        precheck: mission.precheck ?? [],
        approval,
        ...(mission.allocate !== undefined ? { allocate: { ...mission.allocate } } : {}),
        transit: mission.transit ?? mission.allocate !== undefined,
        gen: {
            type: (mission.gen as GenSpec).type,
            ...((mission.gen as GenSpec).params !== undefined
                ? { params: { ...(mission.gen as GenSpec).params } } : {}),
        },
        each_point: { actions: eachActions },
        post_items,
        post_rows,
        end_state: mission.end as PackageTemplate['end_state'],
        end_backstop: bs,
    };
}

/**
 * P4A-12 — an operation fence in the v1 wire form the v1 plan path
 * already emits (js_plan_fence.js) and de_comm installs verbatim:
 * n fence id, a hard (1|0), o keep-outside (1|0), r int metres (circle
 * radius_m; polygon/line max_dist_m or 0), t FENCETYPE_*, c vertex count
 * and "0".."c-1" {a: lat, g: lng}. `l` (alt) is never emitted — v2 fences
 * carry no altitude.
 */
export function fn_fenceWire(p_fence: OpFence): PkgFence {
    const wire: PkgFence = {
        n: p_fence.id,
        a: p_fence.hard === true ? 1 : 0,
        o: p_fence.keep === 'outside' ? 1 : 0,
        r: 0,
        t: FENCE_TYPE_POLYGON,
        c: 0,
    };
    if (p_fence.shape === 'circle') {
        wire.t = FENCE_TYPE_CYLINDER;
        wire.r = Math.round(p_fence.radius_m ?? 0);
        wire.c = 1;
        const center = p_fence.center ?? [0, 0];
        wire['0'] = { a: center[0], g: center[1] };
    } else {
        wire.t = p_fence.shape === 'line' ? FENCE_TYPE_LINEAR : FENCE_TYPE_POLYGON;
        wire.r = Math.round(p_fence.max_dist_m ?? 0);
        const points = p_fence.points ?? [];
        wire.c = points.length;
        for (let i = 0; i < points.length; ++i) {
            wire[`${i}`] = { a: points[i][0], g: points[i][1] };
        }
    }
    return wire;
}

/**
 * P4A-02 — the op uses a Phase 4A fleet feature (gate conditions, event
 * ttl_s/target, phase enter_on, the end rule, the peer_lost handler, or a
 * reference to a fleet-produced sys.* event) —
 * the packages carry `fleet` and schema 'de.package/2.2'.
 */
function fn_usesFleetFeature(op: Operation): boolean {
    if (op.end !== undefined) return true;
    if (op.handlers?.peer_lost !== undefined) return true;
    if ((op.phases ?? []).some((p) => p.enter_on !== undefined)) return true;
    for (const d of Object.values(op.events ?? {})) {
        if (d.ttl_s !== undefined || d.target !== undefined || d.persist === 'run') return true;
    }
    // sys.* events are produced only by the fleet runtime (roster, world
    // model, phases, end rule); without fleet they would never fire.
    const isSys = (ev: string): boolean => Object.prototype.hasOwnProperty.call(SYS_EVENT_PAYLOADS, ev);
    for (const lib of Object.values(op.missions ?? {})) {
        for (const m of Object.values(lib)) {
            const trig = typeof m.trigger === 'string' ? m.trigger : m.trigger?.event;
            if (trig !== undefined && isSys(trig)) return true;
            for (const s of m.steps ?? []) {
                if ('gate' in s) {
                    const g = s.gate;
                    if (g.all_of !== undefined || g.any_of !== undefined
                        || g.time_at !== undefined || g.arrive_at !== undefined) {
                        return true;
                    }
                    if (fn_gateCondEvents(g).some(isSys)) return true;
                } else if ('branch' in s && isSys(s.branch.if_event)) {
                    return true;
                } else if ('track' in s) {
                    // MP-0217 — the step resolves a world-model target;
                    // the model runs only on the 1090 fleet bus
                    return true;
                }
            }
        }
    }
    return false;
}

export function compileOperation(p_op: unknown, p_binding: RoleBinding,
    p_opts?: { registry?: CapRegistry; fleet?: boolean }): CompileResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err = fn_makeDiag(errors);
    const warn = fn_makeDiag(warnings);
    const registry = p_opts?.registry ?? fn_registryFromStub();
    const provenance = { registry_source: registry.source, registry_unit: registry.unit };

    // the injected registry is ONE bound unit's — scope it to the role
    // being compiled so its advert cannot fail the other roles
    const v = validateOperation(p_op, { registry, registryRole: p_binding.role });
    warnings.push(...v.warnings);
    if (!v.ok || v.operation === undefined) {
        errors.push(...v.errors);
        return { ok: false, errors, warnings, ...provenance };
    }
    // MP-0299 — bind named places: every '@name' reference takes its
    // declaration's bound geometry and the places/assumptions machinery
    // is stripped, so the hash, the expansion and the packages below see
    // exactly the doc an author would write inline (same op_hash, same
    // package hash — the places are a pure authoring aid).
    const c_resolved = fn_resolvePlaces(v.operation);
    warnings.push(...c_resolved.warnings);
    if (!c_resolved.ok || c_resolved.op === undefined) {
        errors.push(...c_resolved.errors);
        return { ok: false, errors, warnings, ...provenance };
    }
    const authoredOp = c_resolved.op;

    // P4A-02 — hash the resolved operation doc once (places/inputs are
    // stripped here and by the caller, so the helper is idempotent);
    // every bound package carries it so vehicles prove they fly the same
    // op version. MP-0437 (D10): fn_runOpHash is the one run identity —
    // every other caller must reproduce exactly this value.
    let opHash: string;
    try {
        opHash = fn_runOpHash(authoredOp);
    } catch (e) {
        err('op', `operation is not hashable (non-JSON value: ${e instanceof Error ? e.message : String(e)})`);
        return { ok: false, errors, warnings, ...provenance };
    }

    // P4B-03A — expand `pattern` steps into ordinary nav/set steps through
    // the P4B-03 geo core; everything below sees plain steps only. The
    // expansion notes join the diagnostics stream at their level.
    const expanded = fn_expandPatterns(authoredOp);
    for (const n of expanded.notes) {
        if (n.level === 'error') {
            err(n.path, n.message);
        } else {
            warn(n.path, n.message);
        }
    }
    const op = expanded.op;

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
        op_hash: opHash,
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
    // P4B-01 — compiled templates (mission id -> metadata); no fc_items.
    const templates: Record<string, PackageTemplate> = {};
    let hasSensor = false;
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
            lastSpeed: null,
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
        // P4B-01 — templates skip the FC layout entirely: they emit static
        // metadata only (the generated body belongs to the instantiator).
        if (mission.gen !== undefined) {
            if (p_binding.vehicle === 'static') {
                err(mpath, `static unit cannot fly: template '${mid}' generates flight geometry`);
            } else {
                templates[mid] = fn_compileTemplate(mission, mid, mpath, ctx, role, err);
            }
            continue;
        }
        // P4B-03A — a pattern that expanded to nothing (every lane
        // dropped, or an expansion error) leaves an empty mission; that
        // is a compile error, not a sensor mission.
        if ((mission.steps ?? []).length === 0) {
            err(mpath, `mission '${mid}' has no navigable steps`);
            continue;
        }
        // SU-01 — sensor missions skip the FC layout entirely: no fc_items,
        // no manifest rows, and the flight seq numbers are unaffected.
        if (fn_missionIsSensor(mission)) {
            hasSensor = true;
            pkg.missions[mid] = fn_compileSensorMission(mission, mpath, ctx, err);
            continue;
        }
        // SU-01 — a static binding has no FC; flight missions cannot run on it.
        if (p_binding.vehicle === 'static') {
            err(mpath, `static unit cannot fly: mission '${mid}' has nav/set steps`);
            continue;
        }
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
            // MP-0499 — 'queue' is the default: only drop/replace ship
            ...(mission.on_busy !== undefined && mission.on_busy !== 'queue'
                ? { on_busy: mission.on_busy } : {}),
            segment: { start: startSeq, end: pkg.fc_items.length },
            end_state: mission.end as MissionSegment['end_state'],
            end_backstop: bs,
        };
    }

    if (hasSensor) {
        pkg.schema = 'de.package/2.1';
    }

    // P4A-02 — fleet metadata iff the op is multi-role or uses a Phase 4A
    // feature (opts.fleet forces it — P4A-09). Its presence sets 2.2.
    if (p_opts?.fleet === true
        || Object.keys(op.roles ?? {}).length > 1
        || fn_usesFleetFeature(op)) {
        const fleet: FleetMeta = {
            roles: {},
            phases: (op.phases ?? []).map((p) => ({
                id: p.id,
                ...(p.enter_on !== undefined ? { enter_on: p.enter_on } : {}),
            })),
            event_ttl: {},
        };
        for (const name of Object.keys(op.roles ?? {})) {
            fleet.roles[name] = { count: (op.roles as NonNullable<Operation['roles']>)[name].count };
        }
        if (op.end !== undefined) {
            fleet.end = {
                on: Array.isArray(op.end.on) ? [...op.end.on] : [op.end.on],
                then: { ...op.end.then },
            };
        }
        // P4F-01 — facts (persist:'run', a target detection, or a serves
        // mark) go to event_sticky; event_ttl keeps the TTL events only
        // (disjoint).
        const sticky: string[] = [];
        for (const name of Object.keys(op.events ?? {})) {
            const decl = (op.events as NonNullable<Operation['events']>)[name];
            if (decl.persist === 'run' || decl.target !== undefined ||
                decl.serves !== undefined) {
                sticky.push(name);
            } else {
                fleet.event_ttl[name] = decl.ttl_s ?? 300;
            }
            // P4A-08 — target declarations ride the fleet block (op-wide)
            // so every vehicle can classify any peer's detection
            if (decl.target !== undefined) {
                (fleet.event_targets ??= {})[name] = decl.target;
            }
            // P4B-08 — serves declarations ride the same op-wide map:
            // a peer's payload drop marks the target served everywhere
            if (decl.serves !== undefined) {
                (fleet.event_serves ??= {})[name] = decl.serves;
            }
            // B4-02 — accepted-label lists ride the fleet block the same
            // way: a peer must apply them even when its own role never
            // references the event name
            if (decl.classes !== undefined) {
                (fleet.event_target_classes ??= {})[name] = [...decl.classes];
            }
        }
        if (sticky.length > 0) {
            fleet.event_sticky = sticky.sort();
        }
        if (op.world_model !== undefined) {
            if (op.world_model.merge_min_m !== undefined) fleet.wm_merge_min_m = op.world_model.merge_min_m;
            if (op.world_model.min_unc_m !== undefined) fleet.wm_min_unc_m = op.world_model.min_unc_m;
        }
        pkg.fleet = fleet;
        pkg.schema = 'de.package/2.2';
    }

    // P4B-08 — per-class confirmation policies ride any fleet package
    // (2.2 or 2.3); a non-fleet op has no 1090 bus to evaluate them on
    if (op.confirm !== undefined && pkg.fleet !== undefined) {
        pkg.confirm = JSON.parse(JSON.stringify(op.confirm));
    }

    // P4B-01 — templates + dynamic-mission metadata: schema 'de.package/2.3'
    // iff the bound role's library carries a template. Everything below is
    // emitted only then — an op without templates stays byte-identical to
    // Phase 4A output.
    if (Object.keys(templates).length > 0) {
        pkg.templates = templates;
        pkg.schema = 'de.package/2.3';
        // op-level metadata the instantiator/allocator reads at runtime.
        if (op.area !== undefined) {
            pkg.area = op.area.map((p) => [p[0], p[1]] as [number, number]);
        }
        if (op.alt_layers !== undefined) pkg.alt_layers = { ...op.alt_layers };
        if (op.params !== undefined) pkg.params = { ...op.params };
        // P4B-09/P4B-07 — the bound role's start state and auto-launch
        // flag are always present in a 2.3 package (defaults applied);
        // role_layer is the reserved altitude layer when the role claims one.
        pkg.role_start = role.start ?? 'air';
        pkg.auto_launch = role.auto_launch ?? false;
        if (role.layer !== undefined) pkg.role_layer = role.layer;
        // P4F-04 — the bound role's launch envelope rides the package
        // (hashed); a role without `launch` compiles byte-identical.
        if (role.launch !== undefined) pkg.launch = fn_compileLaunch(role.launch, op);
        // P4B-07 — every role's reserved layer rides every package so
        // each coordinator/vehicle skips the same set (sorted unique);
        // ops without layered roles stay byte-identical.
        const reserved_layers = Array.from(new Set(
            Object.values(op.roles ?? {})
                .map((r) => r.layer)
                .filter((l): l is number => typeof l === 'number')))
            .sort((a, b) => a - b);
        if (reserved_layers.length > 0) pkg.reserved_layers = reserved_layers;
    }

    // ---- pass 2: resolve branch exits -----------------------------------
    // then_seq/else_seq are always NAV items: a flight mission id resolves
    // to its segment.start, 'standby' to the owning mission's end.hold. A
    // SENSOR mission target (SU-01) has no segment — the row keeps the
    // mission name for the supervisor's sensor lane while the FC parks at
    // this mission's end.hold.
    for (const t of pendingTargets) {
        const target = pkg.missions[t.target];
        let seq: number | undefined;
        if (t.target === RESERVED_MISSION_TARGET || (target !== undefined && !('segment' in target))) {
            seq = endHoldSeqOf.get(t.missionId);
        } else if (target !== undefined) {
            seq = target.segment.start;
        }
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

    // SU-01 — sensor mission namespaces join `requires`: the bound unit
    // must advertise them like any role capability.
    for (const m of Object.values(pkg.missions)) {
        if (!('sensor' in m)) continue;
        for (const ns of m.claims) {
            if (!pkg.requires.includes(ns)) pkg.requires.push(ns);
        }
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

    // P4A-12 — the op fences that apply to this role (`roles` absent =
    // every flying role), in the v1 wire form de_comm installs verbatim.
    // A static binding has no fence manager — it gets none. Emitted into
    // the package before hashing: the package hash covers them.
    if (p_binding.vehicle !== 'static') {
        const fences = (op.fences ?? [])
            .filter((fence) => fence.roles === undefined || fence.roles.includes(p_binding.role))
            .map(fn_fenceWire);
        // P4F-04 (D6) — the launch envelope becomes a hard keep-inside
        // fence on this role's package: a breach inside the envelope
        // stops the flight through the normal handler path.
        if (pkg.launch !== undefined) {
            fences.push(fn_fenceWire(fn_launchFence(p_binding.role, pkg.launch.envelope)));
        }
        if (fences.length > 0) {
            pkg.fences = fences;
        }
    }

    // B4-02 — de.package/2.4: fleet.event_target_classes. Bumps only when
    // some declaration carries 'classes' — every other input keeps its
    // 2/2.1/2.2/2.3 byte-identical golden.
    if (pkg.fleet !== undefined && pkg.fleet.event_target_classes !== undefined &&
        Object.keys(pkg.fleet.event_target_classes).length > 0) {
        pkg.schema = 'de.package/2.4';
    }

    // MP-0215 — de.package/2.5: sensor 'perceive' steps (step-scoped
    // detector configuration). Bumps only when a mission carries one —
    // a de_comm that predates it fails the schema, as intended.
    const hasPerceiveStep = Object.values(pkg.missions).some((m) =>
        (m as SensorMissionSegment).sensor === true &&
        (m as SensorMissionSegment).steps.some((s) => s.k === 'perceive'));
    if (hasPerceiveStep) {
        pkg.schema = 'de.package/2.5';
    }

    // MP-0217 — de.package/2.6: sensor 'track' steps (de_tracker lock-on
    // only). Bumps only when a mission carries one — a de_comm that
    // predates it fails the schema, as intended.
    const hasTrackStep = Object.values(pkg.missions).some((m) =>
        (m as SensorMissionSegment).sensor === true &&
        (m as SensorMissionSegment).steps.some((s) => s.k === 'track'));
    if (hasTrackStep) {
        pkg.schema = 'de.package/2.6';
    }

    // MP-0519 — de.package/2.7: generated actions can carry
    // dispatch-time prechecks. Bumps only when one exists — an old
    // de_comm must refuse the package rather than drop the guard.
    const hasActionPrecheck = Object.values(pkg.templates ?? {}).some((t) =>
        t.each_point.actions.some((a) => (a.precheck ?? []).length > 0));
    if (hasActionPrecheck) {
        pkg.schema = 'de.package/2.7';
    }

    if (errors.length > 0) {
        return { ok: false, errors, warnings, ...provenance };
    }
    pkg.hash = fn_packageHash(pkg);
    return { ok: true, package: pkg, errors, warnings, ...provenance };
}
