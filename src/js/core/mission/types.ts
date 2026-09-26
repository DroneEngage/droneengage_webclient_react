/**
 * TASK-01 — typed model for de.operation/2 documents.
 *
 * These interfaces describe the operation file format defined by
 * operation.v2.schema.json and validated by validate.ts. TASK-02 extends
 * this file with package/manifest types; TASK-03+ (compiler) consumes
 * Operation values that passed validateOperation.
 *
 * Pure types only — no imports, no DOM, no runtime dependencies.
 */

/** Navigation step kinds (closed enum, $defs.navKind). */
export type NavKind = 'takeoff' | 'wp' | 'loiter' | 'land' | 'rtl' | 'guided';

/** DO-item step kinds (closed enum, $defs.setKind). Not navigation. */
export type SetKind = 'speed' | 'yaw';

/** Altitude frame of a nav step ($defs.frameKind). */
export type FrameKind = 'rel' | 'abs' | 'terrain';

/** Waypoint action trigger points ($defs.actionOn). */
export type ActionOn = 'start' | 'reached';

/** Gate timeout policy ($defs.gateOnTimeout). */
export type GateOnTimeout = 'rtl' | 'land' | 'continue' | 'hold';

/** Branch timeout policy ($defs.branchOnTimeout). 'else' takes the else target. */
export type BranchOnTimeout = 'else' | 'rtl' | 'land';

/** What the supervisor does when a mission completes ($defs.missionEnd). */
export type MissionEnd = 'hold' | 'rtl' | 'land';

/** What the FC does on its own after end_backstop.timeout ($defs.backstopThen). */
export type BackstopThen = 'rtl' | 'land';

/** Role vehicle constraint ($defs.vehicleType). */
export type VehicleType = 'copter' | 'plane' | 'rover' | 'any';

/** Contingency handler names ($defs.handlerKey). */
export type HandlerKey = 'comm_lost' | 'battery_low' | 'geofence';

/** Contingency handler actions ($defs.handlerAction). */
export type HandlerAction = 'continue' | 'rtl' | 'land';

/** Declared event payload field types ($defs.payloadType). */
export type PayloadType = 'geo' | 'number' | 'string' | 'boolean';

/** Reserved branch target: park at this mission's end hold ($defs.reservedMissionTarget). */
export const RESERVED_MISSION_TARGET = 'standby';

/** Reserved step id: end-block manifest rows use it ($defs.reservedStepId). */
export const RESERVED_STEP_ID = 'end';

/** Reserved trigger keyword ($defs.manualTrigger). */
export const MANUAL_TRIGGER = 'manual';

/** [lat, lng] or [lat, lng, alt] — alt in metres. */
export type Pos = [number, number] | [number, number, number];

/** Literal constants; ${...} expressions are reserved for Phase 4B. */
export type ParamValue = number | string | boolean;

export interface StepAction {
    on: ActionOn;
    /** capability action id, dotted namespace (e.g. "camera.capture"). */
    do: string;
    with?: Record<string, unknown>;
}

export interface GateSpec {
    /** declared event name, reserved name (op.x / sys.x), or v1.<int>. */
    event: string;
}

export interface BranchSpec {
    /** declared event name, reserved name, or v1.<int>. */
    if_event: string;
    /** mission id in the same role library, or 'standby'. */
    then: string;
    /** optional second exit: mission id or 'standby'. */
    else?: string;
}

interface StepBase {
    /** unique within the mission; ^[a-z][a-z0-9_]*$ */
    id: string;
}

/**
 * Navigation step. Which of the optional fields are meaningful depends on
 * nav kind (see OPERATION_V2.md): takeoff uses alt; wp/guided/loiter require
 * pos; land may carry pos; loiter takes exactly one of time|turns|unlim.
 */
export interface NavStep extends StepBase {
    nav: NavKind;
    pos?: Pos;
    alt?: number;
    frame?: FrameKind;
    accept_radius?: number;
    /** loiter radius, metres (loiter time/turns). Omitted = vehicle default. */
    radius?: number;
    time?: number;
    turns?: number;
    unlim?: boolean;
    actions?: StepAction[];
}

/** DO-item step: applies from the next nav leg; never reported by MISSION_CURRENT. */
export interface SetStep extends StepBase {
    set: SetKind;
    /** m/s — set:"speed". */
    speed?: number;
    /** degrees — set:"yaw". */
    deg?: number;
    /** deg/s — set:"yaw"; 0 = firmware default. */
    rate?: number;
}

/** Hold until gate.event fires or timeout expires. */
export interface GateStep extends StepBase {
    gate: GateSpec;
    /** seconds > 0, required. */
    timeout: number;
    on_timeout: GateOnTimeout;
    /** optional hold position; default = previous nav pos. */
    pos?: Pos;
    /** hold loiter radius, metres (plane). Omitted = vehicle default. */
    radius?: number;
}

/** Emit a declared event (or legacy v1.<int> channel event). */
export interface EmitStep extends StepBase {
    emit: string;
    payload?: Record<string, unknown>;
}

/** Gate with two exits; must be the last step of its mission. */
export interface BranchStep extends StepBase {
    branch: BranchSpec;
    /** seconds > 0, required. */
    timeout: number;
    on_timeout: BranchOnTimeout;
    /** optional hold position; default = previous nav pos (same rule as a gate). */
    pos?: Pos;
    radius?: number;
}

export type Step = NavStep | SetStep | GateStep | EmitStep | BranchStep;

export type RoleCount = number | { min: number; max: number };

export interface Role {
    /** int >= 1, or {min, max} with 1 <= min <= max. */
    count: RoleCount;
    vehicle?: VehicleType;
    /** capability namespace ids (checked at bind time, TASK-05 / Phase 3). */
    requires?: string[];
}

export interface EventDecl {
    payload?: Record<string, PayloadType>;
}

export interface TriggerRef {
    event: string;
}

export interface EndBackstop {
    /** seconds > 0; default 300. */
    timeout: number;
    then: BackstopThen;
}

export interface Mission {
    /** event name | {event: "..."} | "manual" | "op.start". */
    trigger: string | TriggerRef;
    priority?: number;
    params?: Record<string, ParamValue>;
    steps: Step[];
    end: MissionEnd;
    end_backstop?: EndBackstop;
}

export interface Phase {
    id: string;
    missions: string[];
}

export interface Operation {
    fileType: 'de_operation';
    schema: 'de.operation/2';
    op: string;
    comment?: string;
    params?: Record<string, ParamValue>;
    roles?: Record<string, Role>;
    events?: Record<string, EventDecl>;
    /** role name -> mission id -> mission. missions.<role> requires roles.<role>. */
    missions?: Record<string, Record<string, Mission>>;
    phases?: Phase[];
    handlers?: Partial<Record<HandlerKey, HandlerAction>>;
}
