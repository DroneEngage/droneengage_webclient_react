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

/** Gate timeout policy ($defs.gateOnTimeout). 'end' is sensor missions only. */
export type GateOnTimeout = 'rtl' | 'land' | 'continue' | 'hold' | 'end';

/** Branch timeout policy ($defs.branchOnTimeout). 'else' takes the else target. */
export type BranchOnTimeout = 'else' | 'rtl' | 'land';

/** Sensor 'do' step failure policy ($defs.doOnError). */
export type DoOnError = 'continue' | 'end';

/** What the supervisor does when a mission completes ($defs.missionEnd). 'repeat' is sensor missions only. */
export type MissionEnd = 'hold' | 'rtl' | 'land' | 'repeat';

/** What the FC does on its own after end_backstop.timeout ($defs.backstopThen). */
export type BackstopThen = 'rtl' | 'land';

/** Role vehicle constraint ($defs.vehicleType). 'static' = a unit with no FC. */
export type VehicleType = 'copter' | 'plane' | 'rover' | 'any' | 'static';

/** Contingency handler names ($defs.handlerKey). */
export type HandlerKey = 'comm_lost' | 'battery_low' | 'geofence' | 'peer_lost';

/** Contingency handler actions ($defs.handlerAction) — every handler but peer_lost. */
export type HandlerAction = 'continue' | 'rtl' | 'land';

/**
 * P4A-02 — peer_lost actions ($defs.peerLostAction): 'hold_gates' keeps
 * holding at gates that wait on the lost peer instead of releasing them.
 */
export type PeerLostAction = 'continue' | 'hold_gates' | 'rtl' | 'land';

/** P4A-02 — operation end actions per role ($defs.endThenAction). */
export type EndThenAction = 'rtl' | 'land' | 'hold';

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

/**
 * P4A-02 — one condition inside all_of/any_of: an event name, or
 * `{event, from, n}` = "that event received from n distinct vehicles of
 * that role" ('all' = every vehicle bound to the role at deploy).
 * P4F-01 — `max_age_s`: only a fact received less than this many seconds
 * ago (receipt-age on the waiting unit's monotonic clock) satisfies the
 * term; sticky events only.
 */
export type CondTerm = string | { event: string; from?: string; n?: number | 'all'; max_age_s?: number };

/** P4A-02 — a time gate: exactly one of after_start_s | at_ms (validator-enforced). */
export interface TimeGate {
    /** seconds after this unit's run start (local monotonic clock). */
    after_start_s?: number;
    /** absolute fleet time (server clock, ms) — needs fleet time on the unit. */
    at_ms?: number;
}

/**
 * P4A-02 — the normalized gate condition the compiler writes to a
 * gate.hold manifest row's `cond` (and a sensor gate step's `cond`).
 * The simple `{event}` form keeps `event` on the row instead.
 */
export type GateCond =
    | { all_of: CondTerm[] }
    | { any_of: CondTerm[] }
    | { time_at: TimeGate }
    | { arrive_at: TimeGate };

export interface GateSpec {
    /** simple form: declared event name, reserved name (op.x / sys.x), or v1.<int>. */
    event?: string;
    /** P4A-02 — release when every condition is true (event terms only). */
    all_of?: CondTerm[];
    /** P4A-02 — release when at least one condition is true. */
    any_of?: CondTerm[];
    /** P4A-02 — release at a time (relative to run start, or absolute fleet ms). */
    time_at?: TimeGate;
    /**
     * P4A-02 — release so the vehicle ARRIVES at the next positioned nav
     * item at that time (leg_m/leg_speed on the manifest row). Flight
     * missions only.
     */
    arrive_at?: TimeGate;
    /**
     * P4F-01 — a latched fact older than this (seconds since receipt on
     * this unit) does not release the gate. Simple `{event}` form only —
     * for all_of/any_of put max_age_s on each condition term. Sticky
     * events only (validator-enforced).
     */
    max_age_s?: number;
}

export interface BranchSpec {
    /** declared event name, reserved name, or v1.<int>. */
    if_event: string;
    /** mission id in the same role library, or 'standby'. */
    then: string;
    /** optional second exit: mission id or 'standby'. */
    else?: string;
    /** P4F-01 — a latched fact older than this does not take the 'then' exit. Sticky events only. */
    max_age_s?: number;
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

/** Hold until the gate condition releases it or timeout expires. */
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
    /**
     * Sensor missions only: '<step id>' copies the payload of an earlier
     * gate/branch event; 'trigger' copies the activation event's payload.
     * Literal `payload` keys override it.
     */
    payload_from?: string;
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

/**
 * Sensor-mission step: run a capability action (SU-01). No FC item; the
 * supervisor executes it on the unit's own step cursor.
 */
export interface DoStep extends StepBase {
    /** capability action id, dotted namespace (e.g. "sdr.scan"). */
    do: string;
    with?: Record<string, unknown>;
    /** seconds > 0; default 10. */
    timeout?: number;
    on_error?: DoOnError;
}

export type Step = NavStep | SetStep | GateStep | EmitStep | BranchStep | DoStep;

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
    /** P4A-02 — seconds 1..86400, default 300: receivers ignore the event after t + ttl_s. */
    ttl_s?: number;
    /**
     * P4F-01 — 'run' declares the event a FACT (sticky): it never expires
     * during the run, keeps its payload in the fact store, and any holder
     * can serve it to a late peer. 'ttl' (default) keeps the signal
     * semantics. persist:'run' forbids ttl_s. An event with `target` is
     * implicitly a fact — persist:'ttl' on it is an error.
     */
    persist?: 'run' | 'ttl';
    /**
     * P4A-02 — a detection class name: events of this name feed the world
     * model (P4A-08); the payload must declare pos:'geo'.
     */
    target?: string;
}

export interface TriggerRef {
    event: string;
}

export interface EndBackstop {
    /** seconds > 0; default 300. */
    timeout: number;
    then: BackstopThen;
}

/** One sensor mission `on_exit` entry — runs when the pass exits, before repeat/end. */
export interface OnExitAction {
    /** capability action id, dotted namespace. */
    do: string;
    with?: Record<string, unknown>;
}

export interface Mission {
    /** event name | {event: "..."} | "manual" | "op.start". */
    trigger: string | TriggerRef;
    priority?: number;
    params?: Record<string, ParamValue>;
    steps: Step[];
    end: MissionEnd;
    end_backstop?: EndBackstop;
    /** sensor missions only: actions run when the pass exits (before repeat/end). */
    on_exit?: OnExitAction[];
    /** sensor missions only: minimum seconds between repeat starts when end='repeat' (>= 1, default 5). */
    repeat_min_s?: number;
}

export interface Phase {
    id: string;
    missions: string[];
    /** P4A-02 — first sighting of this event makes the phase current (P4A-11). */
    enter_on?: string;
}

/** P4A-02 — the operation end rule ($defs.opEnd). */
export interface OperationEnd {
    /** event name or list — the operation ends when one is first seen. */
    on: string | string[];
    /** role name or '*' (every role not listed) -> end action. */
    then: Record<string, EndThenAction>;
}

/** P4A-12 — operation fence shapes ($defs.fenceShape). */
export type FenceShape = 'polygon' | 'circle' | 'line';

/** P4A-12 — fence keep direction ($defs.fenceKeep). */
export type FenceKeep = 'inside' | 'outside';

/**
 * P4A-12 — one operation geofence: the v1 DE fence fields under readable
 * names. `points` ([lat,lng] vertices) for polygon/line; `center` +
 * `radius_m` for circle. `roles` absent = all flying roles; present = only
 * the listed roles' packages carry the fence.
 */
export interface OpFence {
    /** unique across fences; the wire `n` name. */
    id: string;
    shape: FenceShape;
    points?: [number, number][];
    /** circle only. */
    center?: [number, number];
    /** circle only, metres > 0 — fills the wire `r`. */
    radius_m?: number;
    keep: FenceKeep;
    /** true = a breach triggers the geofence handler; false = report only. */
    hard: boolean;
    /** polygon/line only: metres past the fence (wire `r`, default 0). */
    max_dist_m?: number;
    /** declared role names; absent = all flying roles. */
    roles?: string[];
}

export interface Operation {
    fileType: 'de_operation';
    schema: 'de.operation/2';
    op: string;
    comment?: string;
    params?: Record<string, ParamValue>;
    roles?: Record<string, Role>;
    /**
     * P4A-08 — world-model tuning for the whole fleet. Compiles to
     * fleet.wm_merge_min_m / fleet.wm_min_unc_m on every 2.2 package.
     */
    world_model?: { merge_min_m?: number; min_unc_m?: number };
    events?: Record<string, EventDecl>;
    /** role name -> mission id -> mission. missions.<role> requires roles.<role>. */
    missions?: Record<string, Record<string, Mission>>;
    phases?: Phase[];
    /** P4A-02 — the operation end rule. */
    end?: OperationEnd;
    /** P4A-12 — operation geofences; compiled into each package role-filtered. */
    fences?: OpFence[];
    handlers?: {
        comm_lost?: HandlerAction;
        battery_low?: HandlerAction;
        geofence?: HandlerAction;
        peer_lost?: PeerLostAction;
    };
}

/**
 * P4A-02 — the reserved system events the fleet/supervisor emits. Usable
 * in gate conditions, mission triggers, phase enter_on and end.on —
 * never in an `emit` step (system namespaces are never declared).
 */
export const SYS_EVENT_PAYLOADS: Record<string, Record<string, string>> = {
    'sys.peer_lost':     { party: 'string', role: 'string' },
    'sys.peer_back':     { party: 'string', role: 'string' },
    'sys.phase_entered': { id: 'string' },
    'sys.op_end':        {},
    'sys.target_new':    { tid: 'string', cls: 'string', pos: 'geo', unc_m: 'number', conf: 'number' },
    'sys.target_update': { tid: 'string', cls: 'string', pos: 'geo', unc_m: 'number', conf: 'number' },
    'sys.target_state':  { tid: 'string', cls: 'string', st: 'string' },
};

/** The known op.* events (emitted by the operation/supervisor itself). */
export const OP_EVENT_NAMES: ReadonlySet<string> = new Set(['op.start', 'op.complete']);

/* ------------------------------------------------------------------ *
 *  Package (TASK-02) — the compiler output the vehicle receives        *
 * ------------------------------------------------------------------ */

export type VehicleClass = 'copter' | 'plane' | 'rover' | 'static';

/** One ArduPilot mission item; its seq on the FC is (index + 1). */
export interface FcItem {
    /** MAV_CMD */
    c: number;
    /** MAV_FRAME */
    ft: number;
    /** 7 mission params */
    mv: number[];
}

export interface ManifestRow {
    /**
     * Exactly one of `seq` / `at_seq` is present:
     *   seq    — the row describes a real FC item (its seq, >= 1)
     *   at_seq — the row is a supervisor directive (emit/action) anchored
     *            to the FC item that triggers it (start vs reached by `on`)
     */
    seq?: number;
    at_seq?: number;
    /** only on at_seq rows */
    on?: 'start' | 'reached';
    mission: string;
    /** step id, or "end" for the terminator */
    step: string;
    kind: ManifestKind;
    /** gate.hold: the simple {event} gate form (Phase 2 P2-06 reads it). */
    event?: string;
    /** gate.hold (P4A-02): the normalized condition for the other gate forms. */
    cond?: GateCond;
    /** gate.hold / branch.hold (P4F-01): ignore a latched fact older than this (seconds). */
    max_age_s?: number;
    /** gate.hold arrive_at (P4A-02): metres from the gate position to the next positioned nav item. */
    leg_m?: number;
    /** gate.hold arrive_at (P4A-02): last applicable `set speed` (null = vehicle default). */
    leg_speed?: number | null;
    /** gate.hold: seq of the first NAV item after the hold (the release). */
    release?: number;
    /** kind-specific extras (release, if_event, then_seq, …) */
    [k: string]: unknown;
}

/** Normalized trigger (TASK-05 fills it; one shape everywhere). */
export type Trigger =
    | { type: 'op.start' }
    | { type: 'manual' }
    | { type: 'event'; event: string };

/** One library mission laid out on the FC. */
export interface MissionSegment {
    trigger: Trigger;
    priority: number;
    /** inclusive seq range; start is always a NAV item */
    segment: { start: number; end: number };
    /** supervisor policy on completion */
    end_state: 'hold' | 'rtl' | 'land';
    /** FC policy if the companion never acts (TASK-06) */
    end_backstop: { timeout: number; then: 'rtl' | 'land' };
}

/**
 * One sensor-mission step in a compiled SensorMissionSegment (SU-01): the
 * supervisor walks it on the unit's own step cursor — there are no FC items.
 * gate/branch hold the event latch like the FC hold items do on the nav lane.
 */
export type SensorStep =
    | { id: string; k: 'do';     do: string; with?: Record<string, unknown>;
        timeout: number; on_error: 'continue' | 'end' }
    | { id: string; k: 'gate';   event?: string; cond?: GateCond; timeout: number;
        on_timeout: 'continue' | 'end'; when?: unknown; max_age_s?: number }
    | { id: string; k: 'branch'; event: string; timeout: number; then: string; else: string;
        max_age_s?: number }
    | { id: string; k: 'emit';   event: string; payload?: Record<string, unknown>;
        payload_from?: string };

/**
 * A sensor mission (no nav/set steps): never laid out on the FC, contributes
 * no fc_items and no manifest rows. `then`/`else` name mission ids in the
 * same package (flight or sensor — lanes are decided at runtime).
 */
export interface SensorMissionSegment {
    trigger: Trigger;
    priority: number;
    /** always true — distinguishes the sensor lane from MissionSegment */
    sensor: true;
    /** supervisor policy on completion */
    end_state: 'hold' | 'repeat';
    /** minimum seconds between repeat starts (only when end_state='repeat') */
    repeat_min_s?: number;
    /** sorted unique capability namespaces of the do steps + on_exit */
    claims: string[];
    /** actions run when the pass exits, before repeat/end */
    on_exit: OnExitAction[];
    /** supervisor step list, authoring order */
    steps: SensorStep[];
}

/**
 * Closed vocabulary of ManifestRow.kind — every task uses exactly these:
 *   seq rows:    'nav.takeoff' 'nav.wp' 'nav.loiter' 'nav.land' 'nav.rtl'
 *                'nav.guided' 'nav.guided_flag' 'set.speed' 'set.yaw'
 *                'gate.approach' 'gate.hold' 'gate.contingency'
 *                'branch.approach' 'branch.hold' 'branch.contingency'
 *                'end.hold' 'end.contingency' 'end.guard'
 *   at_seq rows: 'emit' 'action'
 */
export type ManifestKind = string;

/**
 * P4A-02 — fleet-wide metadata every bound vehicle needs: the role roster,
 * phases with enter_on, the operation end rule and per-event TTLs. Emitted
 * only when the operation has more than one role or uses any Phase 4A
 * feature (its presence forces schema 'de.package/2.2'). Absent = a Phase 2
 * single-vehicle package.
 */
export interface FleetMeta {
    /** every declared role's bound count. */
    roles: Record<string, { count: RoleCount }>;
    /** the operation's phases in display order. */
    phases: { id: string; enter_on?: string }[];
    /** the operation end rule; `on` normalized to a list. */
    end?: { on: string[]; then: Record<string, EndThenAction> };
    /** declared event -> its ttl_s (default 300). P4F-01: TTL events only — sticky names live in event_sticky (the two lists are disjoint). */
    event_ttl: Record<string, number>;
    /**
     * P4F-01 — sorted names of the operation's FACTS: events declared
     * persist:'run' plus every target-declared (detection) event. Facts
     * never expire during the run and any holder may serve them to a late
     * peer (P4F-03). Omitted when empty; a de_comm that predates P4F-01
     * ignores the field and treats every event as a TTL event (degraded).
     */
    event_sticky?: string[];
    /**
     * P4A-08 — every target-declared event name -> its class. Unlike
     * pkg.events (role-scoped) this is the full op map: a vehicle must
     * classify a peer's detection even when its own role never
     * references that event name.
     */
    event_targets?: Record<string, string>;
    /** P4A-08 — detection merge floor, metres (default 25). */
    wm_merge_min_m?: number;
    /** P4A-08 — fused-uncertainty floor, metres (default 3). */
    wm_min_unc_m?: number;
}

/**
 * P4A-12 — a compiled fence in the v1 wire form (js_plan_fence.js emits
 * the same object): n fence name, a hard (1|0), o keep-outside (1|0),
 * r int metres (circle radius_m; polygon/line max_dist_m or 0),
 * t FENCETYPE_* (1 LinearFence | 2 PolygonFence | 3 CylindersFence),
 * c vertex count and "0".."c-1" {a: lat, g: lng}. de_comm installs it
 * verbatim through the existing DE fence path.
 */
export interface PkgFence {
    n: string;
    a: number;
    o: number;
    r: number;
    t: number;
    c: number;
    /** "0".."c-1" vertex entries {a: lat, g: lng}. */
    [vertex: string]: unknown;
}

/** The compiled per-vehicle package, hashed with fn_packageHash. */
export interface Package {
    /**
     * 'de.package/2'   — flight missions only (byte-identical to pre-SU-01).
     * 'de.package/2.1' — at least one sensor mission present; de_comm must
     *                    parse the sensor lane (SU-02).
     * 'de.package/2.2' — `fleet` present (P4A-02); also carries every 2.1
     *                    feature. An old de_comm's exact-match check refuses
     *                    it instead of half-running it (review X1).
     */
    schema: 'de.package/2' | 'de.package/2.1' | 'de.package/2.2';
    op: string;
    /**
     * P4A-02 — "sha256:" + canonical JSON of the whole operation document
     * (without any hash field). Lets every vehicle prove it flies the same
     * op version.
     */
    op_hash: string;
    role: string;
    vehicle: { type: VehicleClass };
    /** capabilities this vehicle must advertise */
    requires: string[];
    /** concatenated segments, seq = index + 1 — empty for a static binding */
    fc_items: FcItem[];
    missions: Record<string, MissionSegment | SensorMissionSegment>;
    /** one row per fc_items entry + anchored rows — empty for a static binding */
    manifest: ManifestRow[];
    /** declared events this role uses */
    events: Record<string, unknown>;
    handlers: Record<string, string>;
    /** P4A-02 — present iff the op is multi-role or uses a Phase 4A feature. */
    fleet?: FleetMeta;
    /**
     * P4A-12 — the op fences applying to this role (`roles` absent or
     * containing it), in the v1 wire form. Omitted when none apply or the
     * binding is static (a static unit has no fence manager). Part of the
     * hashed content.
     */
    fences?: PkgFence[];
    /** filled by fn_packageHash at the end */
    hash?: string;
}
