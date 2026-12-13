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

/**
 * DO-item step kinds (closed enum, $defs.setKind). Not navigation.
 * 'cam_trigg' is INTERNAL (P4B-03A): produced only by pattern expansion —
 * it is not in the authored setKind enum and the validator rejects it.
 */
export type SetKind = 'speed' | 'yaw' | 'cam_trigg';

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

/** P4B-03A — parametric pattern kinds ($defs.patternKind). */
export type PatternKind = 'survey' | 'corridor' | 'orbit' | 'expanding_square';

/** P4B-03A — camera footprint for spacing/trigger derivation ($defs.patternFootprint). */
export interface PatternFootprint {
    /** horizontal field of view, degrees (0,180) — required. */
    hfov_deg: number;
    /** vertical field of view, degrees (0,180) — required for cam_trigger 'auto'. */
    vfov_deg?: number;
    /** side overlap between lanes, [0, 0.9]. */
    side_overlap: number;
    /** forward overlap between shots, [0, 0.9] — required for cam_trigger 'auto'. */
    front_overlap?: number;
}

/** P4B-03A — camera trigger mode of a pattern ($defs.camTrigger). */
export type CamTriggerMode = 'off' | 'auto' | { dist_m: number };

/** What the supervisor does when a mission completes ($defs.missionEnd). 'repeat' is sensor missions only. */
export type MissionEnd = 'hold' | 'rtl' | 'land' | 'repeat';

/** What the FC does on its own after end_backstop.timeout ($defs.backstopThen). */
export type BackstopThen = 'rtl' | 'land';

/**
 * MP-0499 — per-mission trigger policy while the mission lane is busy
 * ($defs.onBusy): 'queue' (default) keeps the trigger in the supervisor's
 * FIFO queue, 'drop' discards it, 'replace' lets a newer trigger for this
 * mission replace the kept one. The compiler omits 'queue' from the
 * package, so a package mission's on_busy is only ever 'drop' | 'replace'.
 */
export type OnBusy = 'queue' | 'drop' | 'replace';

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

/**
 * P4B-01 — an approval policy: 'auto' = no operator gate; 'operator' =
 * explicit approve/deny; {auto_with_veto: s} = proceeds after s seconds
 * unless the operator vetoes. Used for template activation, launch and
 * action-level gating (P4B-09); `launch` may never be 'auto'.
 */
export type Approval = 'auto' | 'operator' | { auto_with_veto: number };

/**
 * P4B-08 — a per-class confirmation policy ($defs.confirmPolicy):
 * `{policy: 'operator_confirm'|'auto'|'k_sources_within', …}` or
 * `{auto_with_veto: s}`. `k_sources_within` needs k (+ d_m); `auto`
 * takes an optional min_conf.
 */
export type ConfirmPolicy =
    | { policy: 'operator_confirm' | 'auto' | 'k_sources_within';
        k?: number; d_m?: number; min_conf?: number }
    | { auto_with_veto: number };

/** P4B-01 — trigger dedup window ($defs.oncePer): once per target | event | run. */
export type OncePer = 'target' | 'event' | 'run';

/** P4B-01 — role start state ($defs.roleStart): 'ground' roles may auto_launch. */
export type RoleStart = 'air' | 'ground';

/**
 * P4F-04 — a role's unattended-launch envelope ($defs.roleLaunch): the
 * bounds inside which a bound unit may launch without a live operator.
 * `start:'ground'` + `auto_launch:true` required (validator-enforced).
 */
export interface RoleLaunch {
    /** allow-listed provenance tokens: role names of this op, 'gcs', 'self'. */
    sources: string[];
    /** missions/templates of this role it may launch into (flight only). */
    missions: string[];
    /** 'op.area' or an explicit convex polygon [[lat,lng],…] (3..200 pts, <= 20 km across). */
    area: 'op.area' | [number, number][];
    /** metres, relative to home (flat-ground assumption); 10..500. */
    max_alt_m: number;
    /** metres horizontal from home; 50..20000. */
    max_range_m: number;
    /** seconds, arm -> landing/RTL complete; 60..7200. */
    max_flight_s: number;
    /** battery % 20..100; default params.launch_min_bat, else 60. */
    min_bat?: number;
    /** one grant's max validity, seconds 60..86400; default 14400. */
    valid_for_s?: number;
    /** launches per grant, 1..3; default 1. */
    max_launches?: number;
}

/** P4B-01 — the operation's shared altitude layers ($defs.altLayers), relative frame. */
export interface AltLayers {
    /** layer 0 altitude, metres. */
    base: number;
    /** metres between layers — must be >= params.min_vsep_m (default 5). */
    step: number;
    /** number of layers. */
    count: number;
}

/** Reserved branch target: park at this mission's end hold ($defs.reservedMissionTarget). */
export const RESERVED_MISSION_TARGET = 'standby';

/** Reserved step id: end-block manifest rows use it ($defs.reservedStepId). */
export const RESERVED_STEP_ID = 'end';

/** Reserved trigger keyword ($defs.manualTrigger). */
export const MANUAL_TRIGGER = 'manual';

/** [lat, lng] or [lat, lng, alt] — alt in metres. */
export type Pos = [number, number] | [number, number, number];

/* ------------------------------------------------------------------ *
 *  MP-0297 (AIM-A2a) — named places: op.places declarations, '@name'  *
 *  references and the assumptions list. The geometry itself lives in   *
 *  places/places.ts (value types the site file / resolve pass use).    *
 * ------------------------------------------------------------------ */

/**
 * MP-0297 — a '@name' reference to a declared place ($defs.placeRef,
 * /^@[a-z][a-z0-9_]*$/). Whole value only — no interpolation.
 * Authoring-time syntax: the resolve pass substitutes geometry before
 * compile, so a PlaceRef never reaches the wire.
 */
export type PlaceRef = string;

/**
 * MP-0297 — the schema's '@name'-accepting geometry slots, authoring
 * (pre-resolution) view. The compile-facing step fields stay strictly
 * numeric (`Step.pos` is `Pos`): AIM-A2b's validator rules and AIM-A2c's
 * resolve pass operate on these slot types and substitute declarations
 * before compile — so the resolved `Operation` needs no widening.
 */
export type PosField = Pos | PlaceRef;
export type PointsField = [number, number][] | PlaceRef;

/** MP-0297 — place geometry kinds ($defs.placeKind). */
export type PlaceKind = 'point' | 'polygon' | 'polyline' | 'route' | 'circle';

/**
 * MP-0297 — advisory hint vocabulary ($defs.placeHint): guides the LLM
 * site summary and panel styling/lock. Never compiled. 'keep_out' is
 * retired — old files stay valid and load drops it.
 */
export type PlaceHint = 'home' | 'pad' | 'keep_out' | 'patrol' | 'search' | 'staging';

/**
 * MP-0297 — one declared place in `op.places`. `type` is required; the
 * geometry keys are OPTIONAL on the declaration (the de.site/1 site file
 * or the places panel supplies them at bind). `placeholder:true` marks
 * provisional geometry — the resolve pass refuses while it is set.
 * `bound_hash` stamps sha256(canonicalJson(geometry)) at bind time for
 * the moved-place warning. Metric only — non-metric inputs are
 * normalized to metres at bind time.
 */
export interface Place {
    type: PlaceKind;
    hint?: PlaceHint;
    placeholder?: boolean;
    bound_hash?: string;
    /** point only. */
    pos?: Pos;
    /** circle only. */
    center?: [number, number];
    /** circle only, metres > 0. */
    radius_m?: number;
    /** polygon/polyline/route only ([lat,lng] vertices). */
    points?: [number, number][];
}

/**
 * MP-0297 — one AI-authored assumption (top-level `assumptions[]`):
 * the operator must acknowledge each before deploy (D4a ack-gated
 * warning). Stripped by the resolve pass.
 */
export interface OpAssumption {
    id: string;
    text: string;
}

/**
 * MP-0333 (MR-B1) — one declared bind-time input in `op.inputs`: a
 * unit-specific value the mission needs (a gpio pin name, a sound clip,
 * a camera channel) resolved at bind, never compiled raw.
 * `kind` is '<ns>.<resource-class>' against the PF-02 advert surface —
 * the bound unit must advertise `ns` AND carry a resources[key] entry
 * of that class — or MP-0419 '*.<class>', an any-namespace output role
 * an action `do` slot references (the bound value is the qualified
 * '<ns>.<key>' action, e.g. gpio.camera_flash). `role` names the role
 * whose bound unit supplies the value; `why` is the provenance text the
 * sheet/picker shows.
 * `default` is a literal candidate key used when the binder leaves the
 * input untouched — absent = required (the resolve pass refuses).
 * Stripped by the resolve pass — never on the wire.
 */
export interface OpInput {
    kind: string;
    role: string;
    why?: string;
    default?: string;
}

/** Literal constants; ${...} expressions are reserved for Phase 4B. */
export type ParamValue = number | string | boolean;

/**
 * P5-05 — a per-role airframe endurance-model override, carried inside
 * `op.params.airframe.<role>` (fields and defaults: verify/ESTIMATES.md).
 * Every field is optional — the class default fills what is absent, and
 * `ctx.airframes[unit]` (the bound unit's own profile) overrides both.
 */
export interface AirframeOverride {
    cls?: VehicleClass;
    cruise_mps?: number;
    climb_mps?: number;
    sink_mps?: number;
    max_mps?: number;
    /** seconds at 100 % battery, cruise speed, no payload. */
    endurance_s?: number;
    /** battery fraction held back, [0,1). */
    reserve_pct?: number;
    /** hold/dwell time costs hover_factor x cruise time. */
    hover_factor?: number;
}

/**
 * MP-0522 — one named polygon surface: a ring of [lat,lng] points under
 * the op.area vertex rules (3..200 points, convex, at most 20 km
 * across — geoContains is a convex-ring test).
 */
export type OpSurfacePolygon = [number, number][];

/**
 * MP-0522 — `op.params.surfaces`: surface name -> polygon. Transported
 * verbatim into the package and exposed to expressions as
 * self.world.surfaces.<name> for surface_contains(name, point).
 */
export type OpSurfaceMap = Record<string, OpSurfacePolygon>;

/**
 * An `op.params` value: literal constants (ParamValue) plus the reserved
 * `airframe` key holding a role -> AirframeOverride map (P5-05) and the
 * reserved `surfaces` key holding a name -> polygon map (MP-0522).
 */
export type OpParamValue = ParamValue | Record<string, AirframeOverride> | OpSurfaceMap;

export interface StepAction {
    on: ActionOn;
    /** capability action id, dotted namespace (e.g. "camera.capture"). */
    do: string;
    with?: Record<string, unknown>;
    /**
     * P4B-09 — action approval gate (default 'auto'; 'operator' for
     * payload.* actions). A gated action must be anchored on a hold item
     * (a loiter_time — a nav 'loiter' step with `time`, or a generated
     * hold such as deliver's drop_hold).
     */
    approval?: Approval;
    /**
     * MP-0519 — boolean `${…}` guards on template `each_point` actions.
     * The supervisor re-evaluates them at dispatch time; a false/error
     * result refuses the action and never dispatches it. The validator
     * rejects this field on static step actions.
     */
    precheck?: string[];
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
    /**
     * P5-02 — marks this gate a deliberate operator checkpoint: the
     * verifier's LIV-002 'only a manual GCS fire releases it' finding is
     * downgraded to info instead of warning.
     */
    operator?: boolean;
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
    /** P4B-03A internal — the pattern step this step was expanded from. Rejected when authored. */
    parent?: string;
    /** P4B-03A internal — the geometric tag inside the parent pattern (lane0_a, entry, …). Rejected when authored. */
    tag?: string;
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
    /** metres — set:"cam_trigg" (P4B-03A internal); 0 = trigger off. */
    dist_m?: number;
    /** P4B-03A internal — the pattern step this step was expanded from. Rejected when authored. */
    parent?: string;
    /** P4B-03A internal — the geometric tag inside the parent pattern. Rejected when authored. */
    tag?: string;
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

/**
 * P4B-03A — a parametric area/corridor/orbit pattern. The compiler expands
 * it into ordinary nav/set items through the P4B-03 geo core (TS only —
 * concave survey areas are authoring-only; the runtime generator path
 * stays convex). Which of the optional fields are meaningful depends on
 * the pattern kind (see OPERATION_V2.md §5).
 */
export interface PatternStep extends StepBase {
    pattern: PatternKind;
    /** survey: simple polygon >= 3 [lat,lng] points, concave OK. */
    area?: [number, number][];
    /** corridor: polyline >= 2 [lat,lng] points. */
    path?: [number, number][];
    /** corridor: corridor width, metres > 0. */
    width?: number;
    /** orbit / expanding_square: [lat,lng]. */
    center?: [number, number];
    /** orbit: radius, metres > 0. */
    r?: number;
    /** orbit: integer 1..20. */
    turns?: number;
    /** expanding_square: leg step, metres > 0. */
    step?: number;
    /** expanding_square: stop radius, metres >= 0. */
    max_r?: number;
    /** altitude of every generated item, metres > 0. */
    alt: number;
    frame?: FrameKind;
    /** lane spacing (survey, corridor), metres >= 2 — exactly one of spacing | footprint. */
    spacing?: number;
    footprint?: PatternFootprint;
    /** lane heading, degrees (survey, corridor); default = longest edge. */
    heading?: number;
    /** 'nearest' (default) or the P4B-03 corner option index 0..3. */
    start?: 'nearest' | number;
    /** metres to fly past the lane ends (turn room), default 0. */
    overshoot?: number;
    /** metres to stay inside the border at lane ends, default 0. */
    inset?: number;
    accept_radius?: number;
    /** m/s; when given, one set.speed is emitted before the first lane. */
    speed?: number;
    /** camera trigger: 'off' (default) | 'auto' (from footprint) | {dist_m}. */
    cam_trigger?: CamTriggerMode;
    /** capability actions fired at every lane start/end (each list <= 4). */
    lane_actions?: { start?: StepAction[]; end?: StepAction[] };
    /** anchored to the pattern's first ('start') / last ('reached') expanded nav item. */
    actions?: StepAction[];
}

/**
 * MP-0215 — a `perceive` step: a sensor-mission step kind that scopes the
 * bound unit's detector configuration to the step. The supervisor sends
 * `perceive.configure` on activation and `perceive.restore` when the pass
 * ends, aborts or is suspended — the unit's defaults hold everywhere else.
 */
export interface PerceiveSpec {
    /** Detector labels to report (validated against the bound unit's perceive advert, CAP-009). */
    classes: string[];
    /** Confidence threshold [0..1] applied while the scope holds. */
    min_conf: number;
    /** Optional cam_id pin — must equal the perceiver's advertised cam_id. */
    cam?: string;
}

export interface PerceiveStep extends StepBase {
    perceive: PerceiveSpec;
    /** seconds > 0; default 10 (the configure invoke deadline). */
    timeout?: number;
    on_error?: DoOnError;
}

/**
 * MP-0217 — a `track` step: a sensor-mission step kind that locks the
 * bound unit's de_tracker on a perceived track. Exactly one selector:
 * `target` names a declared target class — the step waits until a
 * confirmed world-model target of that class carries a tracked member
 * detection, then resolves that detection's trk/cam and invokes
 * visual_tracker.lock on the observing unit's matching tracker. `trk`/`cls`
 * invoke the lock directly on this unit. The pass exit (end/abort/preempt)
 * sends visual_tracker.unlock once — lock-on only, it never commands flight.
 */
export interface TrackSpec {
    /** a declared target class — resolves to this unit's trk/cam on the confirmed target. */
    target?: string;
    /** an explicit detector track id. */
    trk?: number;
    /** a detector class label — the tracker holds its first confirmed track of it. */
    cls?: string;
}

export interface TrackStep extends StepBase {
    track: TrackSpec;
    /** seconds > 0; default 10 (the resolve-or-lock deadline). */
    timeout?: number;
    on_error?: DoOnError;
}

export type Step = NavStep | SetStep | GateStep | EmitStep | BranchStep | DoStep | PatternStep | PerceiveStep | TrackStep;

export type RoleCount = number | { min: number; max: number };

export interface Role {
    /** int >= 1, or {min, max} with 1 <= min <= max. */
    count: RoleCount;
    vehicle?: VehicleType;
    /** capability namespace ids (checked at bind time, TASK-05 / Phase 3). */
    requires?: string[];
    /**
     * P4B-09 — 'ground' (default 'air'): bound vehicles start on the
     * ground; with auto_launch a template activation may launch them
     * after a launch approval (never 'auto').
     */
    start?: RoleStart;
    /** P4B-09 — the supervisor may launch this role (start:'ground' only). */
    auto_launch?: boolean;
    /**
     * P4F-04 — the unattended-launch envelope: needs start:'ground' +
     * auto_launch:true; compiled into the package's `launch` block and
     * bounded by a hard keep-inside fence.
     */
    launch?: RoleLaunch;
    /** P4B-07 — a reserved altitude-layer index (< alt_layers.count, unique per role). */
    layer?: number;
}

export interface EventDecl {
    payload?: Record<string, PayloadType>;
    /** P4A-02 — seconds 1..86400, default 300: receivers ignore the event after t + ttl_s. */
    ttl_s?: number;
    /**
     * P4B-08 — a detection-class name this event SERVES: emitting it marks
     * the named target `served`. The payload must declare `tid`:'string'.
     */
    serves?: string;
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
    /**
     * B4-02 — the detector labels that count as `target`: a non-empty
     * array of distinct strings (1-64 chars each), valid only together
     * with `target`. When present, a payload `class` string counts only
     * when it is listed here; when absent, `class` must equal `target`
     * (unchanged). Lets a target accept labels that are not class ids
     * ("cell phone") or synonyms ("human" -> person).
     */
    classes?: string[];
}

export interface TriggerRef {
    event: string;
    /**
     * P4B-01 — a "${…}" boolean expression evaluated against the event
     * (roots: event, target, self, op): the trigger fires only when true.
     */
    when?: string;
    /** P4B-01 — dedup: fire once per target | event | run. */
    once_per?: OncePer;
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

/**
 * P4B-01 — a sector partition for an allocated template: the trigger
 * region is split among up to max_n bidders (P4B-05). `region`/`clip`
 * are "${…}" expressions (or the literal 'op.area'); expressions may use
 * the event/target/self/op roots — never alloc (the allocation does not
 * exist yet). DE-0001: they also accept a '@name' polygon place
 * (authoring only — the resolve pass substitutes the plain points array
 * before compile, the same shape an author may write inline; the typed
 * model carries the ref like OpFence.place, the array flows as data).
 */
export interface AllocSpec {
    policy: 'partition';
    split: 'strips' | 'grid';
    region: PointsField;
    clip?: PointsField;
    /** maximum bidders (sectors). */
    max_n: number;
    /** seconds a bid stays open. */
    bid_window_s: number;
}

/**
 * P4B-01 — a template's generated body: a named generator (P4B-03) plus
 * its parameters — literals, or "${…}" expressions evaluated at
 * instantiation (roots: event, target, self, op; plus alloc.* when the
 * template has `allocate`).
 */
export interface GenSpec {
    type: string;
    params?: Record<string, unknown>;
}

/**
 * P4B-01 — actions anchored to every generated item at instantiation
 * (on:'reached'|'start'). An action with approval ≠ 'auto' anchors on the
 * generated hold item instead — only `deliver` emits one (drop_hold).
 */
export interface EachPointSpec {
    actions: StepAction[];
}

export interface Mission {
    /** event name | {event: "...", when?, once_per?} | "manual" | "op.start". */
    trigger: string | TriggerRef;
    priority?: number;
    /** MP-0499 — busy-lane trigger policy; absent = 'queue'. */
    on_busy?: OnBusy;
    params?: Record<string, ParamValue>;
    /**
     * The static step list — required for ordinary/sensor missions, and
     * forbidden together with `gen` (Phase 4B templates have a single
     * generated body; static pre/post steps are Phase 7).
     */
    steps?: Step[];
    /**
     * P4B-01 — template body: when present this mission is a TEMPLATE —
     * the compiler emits no fc_items for it; the body is generated at
     * instantiation by the P4B-04 dynamic-mission path.
     */
    gen?: GenSpec;
    /** P4B-01 — optional sector partition among bidders; absent = the triggered vehicle flies the whole body. */
    allocate?: AllocSpec;
    /** P4B-01 — "${…}" boolean expressions; all must be true to bid/activate. */
    precheck?: string[];
    /**
     * P4B-09 — activation approval (default 'auto'; resolved to
     * 'operator' when the template contains payload.* actions or the role
     * starts on the ground).
     */
    approval?: Approval;
    /** P4B-01 — actions anchored to the generated points. */
    each_point?: EachPointSpec;
    /** P4B-07 — prepend a climb-first transit to the generated body (default true when `allocate` is present). */
    transit?: boolean;
    end: MissionEnd;
    end_backstop?: EndBackstop;
    /** sensor missions only: actions run when the pass exits (before repeat/end). */
    on_exit?: OnExitAction[];
    /** sensor missions only: minimum seconds between repeat starts when end='repeat' (>= 1, default 5). */
    repeat_min_s?: number;
    /**
     * P6-04 — authoring metadata the supervisor ignores: a library
     * insertion stamps {template_id, ver} for traceability. Never
     * compiled into a package.
     */
    meta?: Record<string, unknown>;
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
    /**
     * Inline geometry shape — exactly one of `shape` | `place`
     * (validator-enforced). Absent while the fence is a '@name' place
     * reference; the resolve pass fills it before compile.
     */
    shape?: FenceShape;
    /**
     * MP-0297 — a '@name' place supplying this fence's geometry
     * (polygon|circle|polyline|route). Mutually exclusive with `shape`.
     */
    place?: PlaceRef;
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
    /**
     * Literal operation params. Typed keys: `airframe` (P5-05 override
     * map — a {role: AirframeOverride} object), `allow_auto_physical`
     * (P5-03 SAF-020 opt-out boolean) and `surfaces` (MP-0522 — a
     * {name: polygon} map that reaches the vehicle world surface table).
     */
    params?: Record<string, OpParamValue>;
    roles?: Record<string, Role>;
    /**
     * P4A-08 — world-model tuning for the whole fleet. Compiles to
     * fleet.wm_merge_min_m / fleet.wm_min_unc_m on every 2.2 package.
     */
    world_model?: { merge_min_m?: number; min_unc_m?: number };
    events?: Record<string, EventDecl>;
    /**
     * P4B-01 — the operation area: a convex search-boundary polygon
     * ([[lat,lng],…], 3..200 points, <= 20 km across) — also usable as
     * allocate.clip 'op.area'. DE-0001: an authored doc may carry a
     * '@name' polygon place instead; the resolve pass substitutes the
     * plain polygon before compile, so this stays the compile-facing
     * (numeric) view — refs flow through it like step pos (PosField).
     */
    area?: [number, number][];
    /** P4B-01 — shared altitude layers (relative frame): layer alt = base + i·step. */
    alt_layers?: AltLayers;
    /** P4B-08 — per-target-class confirmation policies; keys are declared `target` classes. */
    confirm?: Record<string, ConfirmPolicy>;
    /** role name -> mission id -> mission. missions.<role> requires roles.<role>. */
    missions?: Record<string, Record<string, Mission>>;
    phases?: Phase[];
    /** P4A-02 — the operation end rule. */
    end?: OperationEnd;
    /** P4A-12 — operation geofences; compiled into each package role-filtered. */
    fences?: OpFence[];
    /**
     * MP-0297 — named place declarations (name -> Place): the operation
     * declares the names + types it needs; the site file / places panel
     * supplies geometry at bind time. Stripped by the resolve pass —
     * never on the wire.
     */
    places?: Record<string, Place>;
    /**
     * MP-0297 — AI-authored assumptions the operator must acknowledge
     * before deploy (D4a ack-gated warnings). Stripped by the resolve pass.
     */
    assumptions?: OpAssumption[];
    /**
     * MP-0333 (MR-B1) — declared bind-time inputs (name -> OpInput).
     * Action `with` resource params may reference one as the whole-string
     * value '$input.<name>'; the resolve pass substitutes the bound value
     * before compile and strips this member. A '<tpl>.<name>' key is a
     * template-declared input namespaced by library insert (D-0022).
     */
    inputs?: Record<string, OpInput>;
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
    // P4B-05 — allocation traffic over the event bus (never a fact,
    // never a trigger: vehicles and the GCS coordinator handle them in
    // their allocation state machines).
    'sys.alloc.bid':      { aid: 'string', party: 'string', pos: 'geo', bat: 'number', cur_prio: 'number', idle: 'boolean', t: 'number' },
    'sys.alloc.assign':   { aid: 'string', prec: 'number', coord: 'string' },
    'sys.alloc.claim':    { aid: 'string', index: 'number', party: 'string', bidset_hash: 'string' },
    // P4B-06 — release {done:[lane ids], reason}; a takeover claim adds
    // {part:'remaining', skip:[lane ids]}; progress reports the done
    // lane-id list and is flagged complete on the final one.
    'sys.alloc.release':  { aid: 'string', index: 'number', party: 'string', done: 'string[]', reason: 'string' },
    'sys.alloc.progress': { aid: 'string', index: 'number', party: 'string', done: 'string[]', total: 'number', t: 'number' },
    // P4B-09 — the GCS's approve/deny answer to a pending request,
    // addressed to the requesting vehicle (never a fleet broadcast).
    'sys.approval':       { req: 'string', decision: 'string', by: 'string' },
};

/** The known op.* events (emitted by the operation/supervisor itself). */
export const OP_EVENT_NAMES: ReadonlySet<string> = new Set(['op.start', 'op.complete']);

/**
 * UI-facing one-line descriptions for the reserved system events — the
 * GCS event pickers (js_operation.fn_eventNameSuggestions) show them as
 * a grey line under each suggestion and under the field once picked.
 * Mirrors the 'emitted when' column of OPERATION_V2.md's sys.* table.
 */
export const SYS_EVENT_DESCS: Record<string, string> = {
    'sys.peer_lost':      'a bound fleet unit stopped reporting (roster timeout)',
    'sys.peer_back':      'a lost fleet unit is reporting again',
    'sys.phase_entered':  'a phase became current — fired by its enter_on event',
    'sys.op_end':         'an end.on event ended the operation',
    'sys.target_new':     'the world model added a new detection',
    'sys.target_update':  'the world model updated a tracked detection',
    'sys.target_state':   'a tracked target changed state',
    'sys.alloc.bid':      'allocation traffic — a vehicle bid on a task; internal, never a trigger',
    'sys.alloc.assign':   'allocation traffic — the coordinator published a sector split',
    'sys.alloc.claim':    'allocation traffic — a vehicle claimed its sector',
    'sys.alloc.release':  'allocation traffic — a vehicle withdrew its sector',
    'sys.alloc.progress': 'allocation traffic — a vehicle reported lane progress',
    'sys.approval':       'the operator\'s approve/deny reply to a pending request',
};

/** UI-facing one-line descriptions for the op.* events. */
export const OP_EVENT_DESCS: Record<string, string> = {
    'op.start':    'the run starts — "start with the run" missions go live',
    'op.complete': 'the operation completed — every role reached its end',
};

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

/**
 * Normalized trigger (TASK-05 fills it; one shape everywhere). P4B-01:
 * `when`/`once_per` ride the event form — absent keys keep Phase-1 output
 * byte-identical.
 */
export type Trigger =
    | { type: 'op.start' }
    | { type: 'manual' }
    | { type: 'event'; event: string; when?: string; once_per?: OncePer };

/** One library mission laid out on the FC. */
export interface MissionSegment {
    trigger: Trigger;
    priority: number;
    /** MP-0499 — busy-lane trigger policy; absent = 'queue' (the compiler never writes 'queue'). */
    on_busy?: 'drop' | 'replace';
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
    | { id: string; k: 'perceive'; classes: string[]; min_conf: number;
        cam?: string; timeout: number; on_error: 'continue' | 'end' }
    | { id: string; k: 'track'; target?: string; trk?: number; cls?: string;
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
    /** MP-0499 — busy-lane trigger policy; absent = 'queue' (the compiler never writes 'queue'). */
    on_busy?: 'drop' | 'replace';
    /** always true — distinguishes the sensor lane from MissionSegment */
    sensor: true;
    /** supervisor policy on completion */
    end_state: 'hold' | 'repeat';
    /** minimum seconds between repeat starts (only when end_state='repeat') */
    repeat_min_s?: number;
    /** sorted unique capability namespaces of the do/perceive steps + on_exit */
    claims: string[];
    /** actions run when the pass exits, before repeat/end */
    on_exit: OnExitAction[];
    /** supervisor step list, authoring order */
    steps: SensorStep[];
}

/**
 * P4B-01 — a compiled mission TEMPLATE (de.package/2.3). Templates carry
 * static metadata only — the generated body does not exist until
 * instantiation (P4B-04), so there are no fc_items and no segment here.
 * `post_items`/`post_rows` are the position-independent end block
 * (timed hold -> contingency -> unbounded guard at lat/lng 0 = "current
 * position", TASK-04 SITL check 5b); post_rows seq numbers are relative
 * to the post block start (1..n), the instantiator shifts them behind
 * the generated items.
 */
export interface PackageTemplate {
    trigger: Trigger;
    priority: number;
    /** MP-0499 — busy-lane trigger policy; absent = 'queue' (the compiler never writes 'queue'). */
    on_busy?: 'drop' | 'replace';
    precheck: string[];
    /** resolved activation approval (defaults applied — 'operator' for payload.* / ground-start roles). */
    approval: Approval;
    /** absent = the triggered vehicle flies the whole generated body. */
    allocate?: AllocSpec;
    /** resolved climb-first transit flag (P4B-07). */
    transit: boolean;
    gen: GenSpec;
    each_point: EachPointSpec;
    post_items: FcItem[];
    post_rows: ManifestRow[];
    end_state: 'hold' | 'rtl' | 'land';
    end_backstop: { timeout: number; then: 'rtl' | 'land' };
}

/**
 * Closed vocabulary of ManifestRow.kind — every task uses exactly these:
 *   seq rows:    'nav.takeoff' 'nav.wp' 'nav.loiter' 'nav.land' 'nav.rtl'
 *                'nav.guided' 'nav.guided_flag' 'set.speed' 'set.yaw'
 *                'set.cam_trigg' (P4B-03A pattern expansion)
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
    /**
     * B4-02 — every classes-declared event name -> its accepted detector
     * labels. Op-wide like event_targets; present only when some
     * declaration carries `classes` (which also bumps the package schema
     * to 'de.package/2.4').
     */
    event_target_classes?: Record<string, string[]>;
    /**
     * P4B-08 — every serves-declared event name -> the target class it
     * serves. Op-wide like event_targets: a vehicle must classify a
     * peer's serve mark even when its own role never uses that event.
     */
    event_serves?: Record<string, string>;
    /** P4A-08 — detection merge floor, metres (default 25). */
    wm_merge_min_m?: number;
    /** P4A-08 — fused-uncertainty floor, metres (default 3). */
    wm_min_unc_m?: number;
}

/**
 * P4F-04 — the resolved launch envelope carried in the package: the
 * area as an explicit polygon (op.area resolved), every default filled
 * in, plus speed_mps (params.speed, else 5 — the shared ETA rule the
 * GCS and the vehicle both use for feasibility estimates).
 */
export interface PkgLaunchEnvelope {
    sources: string[];
    missions: string[];
    area: [number, number][];
    max_alt_m: number;
    max_range_m: number;
    max_flight_s: number;
    min_bat: number;
    valid_for_s: number;
    max_launches: number;
    speed_mps: number;
}

/**
 * P4F-04 — the package launch block: the resolved envelope plus
 * "sha256:" + hex(SHA-256(canonicalJson(envelope))). The grant a GCS
 * sends on 1094 authorize binds to this hash.
 */
export interface PkgLaunch {
    envelope: PkgLaunchEnvelope;
    envelope_hash: string;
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
     * 'de.package/2.3' — `templates` present (P4B-01); carries every 2.2
     *                    feature.
     * 'de.package/2.4' — `fleet.event_target_classes` present (B4-02);
     *                    bumps only when a declaration carries `classes`.
     * 'de.package/2.5' — a sensor mission carries a 'perceive' step
     *                    (MP-0215); bumps only when one exists.
     * 'de.package/2.6' — a sensor mission carries a 'track' step
     *                    (MP-0217); bumps only when one exists.
     * 'de.package/2.7' — a generated action carries dispatch-time
     *                    prechecks (MP-0519); bumps only when one exists.
     */
    schema: 'de.package/2' | 'de.package/2.1' | 'de.package/2.2' | 'de.package/2.3' |
            'de.package/2.4' | 'de.package/2.5' | 'de.package/2.6' | 'de.package/2.7';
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
     * P4B-01 — mission id -> compiled template (this role's library).
     * Present iff at least one template mission exists — its presence
     * sets schema 'de.package/2.3'.
     */
    templates?: Record<string, PackageTemplate>;
    /**
     * P4B-01 — operation metadata pass-through: the search area, the
     * altitude layers and the per-class confirmation policies every bound
     * vehicle needs at instantiation/allocation time.
     */
    area?: [number, number][];
    alt_layers?: AltLayers;
    confirm?: Record<string, ConfirmPolicy>;
    /**
     * P4B-01 — the op's literal params, passed through only when the
     * operation uses expressions (templates / sensor do.with) that may
     * reference them as op.params.* — older packages stay byte-identical.
     * Widened to OpParamValue for the P5-05 `airframe` override map.
     */
    params?: Record<string, OpParamValue>;
    /**
     * P4B-09 — the bound role's start state ('air' default) and
     * auto-launch flag; always present in a 2.3 package. `role_layer`
     * is the role's reserved altitude-layer index (P4B-07) when claimed.
     */
    role_start?: RoleStart;
    auto_launch?: boolean;
    /**
     * P4F-04 — the resolved launch envelope + hash, present iff the
     * bound role declares `launch`. Part of the hashed content.
     */
    launch?: PkgLaunch;
    role_layer?: number;
    /**
     * P4B-07 — every role's reserved altitude-layer index (sorted
     * unique); allocation never assigns one. Present only when some
     * role claims a layer.
     */
    reserved_layers?: number[];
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
