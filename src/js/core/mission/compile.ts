/**
 * TASK-03 — compileOperation: operation + role binding -> Package skeleton.
 *
 * Pipeline: validateOperation -> resolve role -> per-mission step walk ->
 * fc_items + manifest rows -> end block + segment table ->
 * requires/events/handlers pass-through -> fn_packageHash.
 *
 * Emits correct output for missions made of nav/emit/set steps only; gate,
 * branch and step actions fail loudly ("requires TASK-0X") — nobody flies a
 * half-compiled plan. Never throws on bad input (errors are collected);
 * exceptions are compiler bugs.
 *
 * Pure module — no DOM/session imports, no generated MAVLink bundle.
 */

import { validateOperation, ValidationError } from './validate';
import { fn_packageHash } from './packageHash';
import { fn_makeDiag, Diag } from './errors';
import { fn_compileNavStep, fn_compileSetStep, Emitted } from './compileNav';
import { fn_holdItem, fn_contingencyItem } from './fcHolds';
import { MAV_CMD_NAV_LAST } from './mavConst';
import {
    RESERVED_STEP_ID,
    MANUAL_TRIGGER,
    type ManifestRow, type Mission, type NavStep, type Package, type Pos, type SetStep,
    type Step, type Trigger, type VehicleClass,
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
}

const VEHICLE_CLASSES: readonly string[] = ['copter', 'plane', 'rover'];

/** step -> its declared/defaulted end_backstop. */
function fn_endBackstop(mission: Mission): { timeout: number; then: 'rtl' | 'land' } {
    return mission.end_backstop ?? { timeout: 300, then: 'rtl' };
}

function fn_normalizeTrigger(trigger: Mission['trigger']): Trigger {
    const name = typeof trigger === 'string' ? trigger : trigger.event;
    if (name === MANUAL_TRIGGER) return { type: 'manual' };
    if (name === 'op.start') return { type: 'op.start' };
    return { type: 'event', event: name };
}

interface WalkCtx {
    vehicle: VehicleClass;
    missionId: string;
    fc_items: Package['fc_items'];
    manifest: Package['manifest'];
    /** seq (index+1) of the first item of the most recent nav step. */
    lastAnchorSeq: number | null;
    /** [lat,lng,alt] of the most recent positioned nav step (takeoff counts). */
    lastPos: [number, number, number] | null;
    /** set steps buffered until the next positioned nav item. */
    pendingSets: { step: Step; path: string }[];
    /** declared event names referenced by this role. */
    usedEvents: Set<string>;
    declaredEvents: ReadonlySet<string>;
}

function fn_emit(ctx: WalkCtx, emitted: Emitted[], stepId: string): void {
    for (const e of emitted) {
        ctx.fc_items.push(e.item);
        ctx.manifest.push({ seq: ctx.fc_items.length, mission: ctx.missionId, step: stepId, kind: e.kind });
    }
}

/**
 * The position a nav step leaves the vehicle at, for the next gate/end
 * hold. Returns null only for rtl and for a positionless land.
 */
function fn_navPos(step: NavStep): [number, number, number] | null {
    const p = step.pos;
    if (step.nav === 'takeoff') {
        return [p ? p[0] : 0, p ? p[1] : 0, step.alt ?? 0];
    }
    if (step.nav === 'rtl') return null;
    if (p === undefined) return null;
    return [p[0], p[1], p.length === 3 ? p[2] : 0];
}

function fn_compileMission(mission: Mission, mpath: string, ctx: WalkCtx, err: Diag, warn: Diag): void {
    for (let i = 0; i < mission.steps.length; ++i) {
        const step = mission.steps[i];
        const spath = `${mpath}.steps[${i}]`;
        if ('nav' in step) {
            const firstSeq = ctx.fc_items.length + 1;
            const emitted = fn_compileNavStep(step, ctx.vehicle, spath, err, warn);
            fn_emit(ctx, emitted, step.id);
            ctx.lastAnchorSeq = firstSeq;
            const pos = fn_navPos(step);
            if (pos !== null) ctx.lastPos = pos;
            // DO items apply to the leg towards the NEXT nav item — emit the
            // buffer after every positioned nav step (any nav kind but rtl).
            if (step.nav !== 'rtl') {
                for (const p of ctx.pendingSets) {
                    fn_emit(ctx, fn_compileSetStep(p.step as SetStep, p.path, err), p.step.id);
                }
                ctx.pendingSets = [];
            }
            if (step.actions !== undefined) {
                err(`${spath}.actions`, 'step actions require TASK-05');
            }
        } else if ('set' in step) {
            ctx.pendingSets.push({ step, path: spath });
        } else if ('emit' in step) {
            if (ctx.lastAnchorSeq === null) {
                err(`${spath}.emit`, `emit '${step.id}' has no preceding nav step to anchor to`);
            } else {
                const row: ManifestRow = {
                    at_seq: ctx.lastAnchorSeq, on: 'reached',
                    mission: ctx.missionId, step: step.id, kind: 'emit',
                    event: step.emit,
                };
                if (step.payload !== undefined) row.payload = step.payload;
                ctx.manifest.push(row);
            }
            if (ctx.declaredEvents.has(step.emit)) ctx.usedEvents.add(step.emit);
        } else if ('gate' in step) {
            err(`${spath}.gate`, 'gate steps require TASK-04');
        } else if ('branch' in step) {
            err(`${spath}.branch`, 'branch steps require TASK-06');
        }
    }
    // a set with no later positioned nav is a validator error; belt anyway
    for (const p of ctx.pendingSets) {
        err(`${p.path}.set`, `set step '${p.step.id}' has no following positioned nav step`);
    }
}

export function compileOperation(p_op: unknown, p_binding: RoleBinding): CompileResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err = fn_makeDiag(errors);
    const warn = fn_makeDiag(warnings);

    const v = validateOperation(p_op);
    warnings.push(...v.warnings);
    if (!v.ok || v.operation === undefined) {
        errors.push(...v.errors);
        return { ok: false, errors, warnings };
    }
    const op = v.operation;

    // ---- resolve the role -------------------------------------------------
    if (!VEHICLE_CLASSES.includes(p_binding.vehicle)) {
        err('binding.vehicle', `binding.vehicle must be one of ${VEHICLE_CLASSES.join('|')}`);
    }
    const role = op.roles?.[p_binding.role];
    if (role === undefined) {
        err(`roles.${p_binding.role}`, `binding role '${p_binding.role}' is not declared in op.roles`);
        return { ok: false, errors, warnings };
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
        requires: role.requires ?? [],
        fc_items: [],
        missions: {},
        manifest: [],
        events: {},
        handlers: Object.assign({}, op.handlers) as Record<string, string>,
    };

    const declaredEvents = new Set(Object.keys(op.events ?? {}));
    const usedEvents = new Set<string>();
    const lib = op.missions?.[p_binding.role] ?? {};
    for (const mid of Object.keys(lib)) {
        const mission = lib[mid];
        const mpath = `missions.${p_binding.role}.${mid}`;
        const ctx: WalkCtx = {
            vehicle: p_binding.vehicle,
            missionId: mid,
            fc_items: pkg.fc_items,
            manifest: pkg.manifest,
            lastAnchorSeq: null,
            lastPos: null,
            pendingSets: [],
            usedEvents,
            declaredEvents,
        };
        const startSeq = pkg.fc_items.length + 1;
        fn_compileMission(mission, mpath, ctx, err, warn);

        // end block: timed hold -> FC contingency -> unbounded guard.
        const bs = fn_endBackstop(mission);
        const pos = ctx.lastPos;
        if (pos === null) {
            warn(mpath, `mission '${mid}' has no positioned nav step — end hold placed at [0,0,0]`);
        }
        const holdPos: Pos = pos ?? [0, 0, 0];
        fn_emit(ctx, [{ item: fn_holdItem(p_binding.vehicle, bs.timeout, holdPos), kind: 'end.hold' }], RESERVED_STEP_ID);
        fn_emit(ctx, [{ item: fn_contingencyItem(bs.then, holdPos), kind: 'end.contingency' }], RESERVED_STEP_ID);
        fn_emit(ctx, [{ item: fn_holdItem(p_binding.vehicle, null, holdPos), kind: 'end.guard' }], RESERVED_STEP_ID);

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
        return { ok: false, errors, warnings };
    }
    pkg.hash = fn_packageHash(pkg);
    return { ok: true, package: pkg, errors, warnings };
}
