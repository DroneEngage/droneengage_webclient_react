/**
 * MP-0329 / MR-A2 — the requirements sheet (de.requirements/1).
 *
 * A mission is designed with NO units available: this module derives the
 * machine-readable "what does this operation need" sheet — per role the
 * vehicle class, count, start mode, launch envelope and the capability
 * set the missions actually touch, each with its 'because' provenance —
 * plus the places the site must supply and the operator duties.
 *
 * Everything is DERIVED: fn_deriveRequirements is a pure function of the
 * operation doc (+ an optional VerifyCtx for airframe/home inputs to the
 * endurance estimate). Nothing authored lives in the sheet; it is never
 * stored in the op doc and never compiled into de.package — materialized
 * copies live in the .demission export (MR-D1) and a compact digest in
 * template meta (MR-E2).
 *
 * What derives a capability (mirrors fn_collectUse in
 * verify/capability.ts):
 *  - every `do`/StepAction invoke -> its namespace
 *  - `perceive` steps -> 'perceive' (classes/min_conf/cam in detail)
 *  - `track` steps -> 'visual_tracker' (cls/trk in detail)
 *  - waited-on module events: '<ns>.<key>.<verb>' (3+ tokens, the PF-02
 *    resource surface) and '<ns>.<ev>' names in PHASE1_EVENT_NAMES ->
 *    ns; CondTerm.from attributes the event to the producing role
 *
 * What never derives one:
 *  - sys.* / op.* / v1.* names — system machinery, not unit capabilities
 *  - events the op itself emits (op-internal facts/commands)
 *  - detect.* event names — geo-projector products (obs 6546 ->
 *    facts); detect.enable/disable ACTIONS still need the ns, but
 *    waiting on a detect.* fact never does
 *  - declared events carrying `target` (e.g. detect.person) — world-
 *    model products; the perception need is the 'perceive' capability
 *  - other waited-on declared events nothing produces (alert.all_clear)
 *    — operator `fire_event` duties, not capabilities
 *  - gen types, allocate, handlers, world_model, precheck/when
 *    expressions, fences, set steps — plan/supervisor/FC machinery
 *
 * `role.requires` entries appear as declared:true capabilities even
 * when unused (REQ-002 warns on those). Per the MR-A1 decision the
 * sheet carries the union: requires ∪ used.
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */
import type {
    CondTerm, GateSpec, Mission, Operation, Place, PlaceHint, PlaceKind,
    Role, RoleCount, RoleLaunch, RoleStart, StepAction, VehicleType,
} from '../types';
import { PHASE1_EVENT_NAMES } from '../capabilities.stub';
import { fn_roleCountRange } from '../deploy/binding';
import { fn_missionIsSensor } from '../validate';
import { fn_rolePlans } from '../verify/endurance';
import type { VerifyCtx } from '../verify/types';

/* ------------------------------------------------------------------ *
 *  de.requirements/1 document types                                    *
 * ------------------------------------------------------------------ */

/** Provenance of a capability/place entry: the step that needs it. */
export interface ReqBecause {
    mission?: string;
    /** step id within the mission; absent for mission/op-level uses. */
    step?: string;
    /** short descriptor, e.g. 'gpio.write pin=strobe_light', 'trigger event'. */
    what: string;
}

/** What a capability entry needs beyond the bare namespace (all optional). */
export interface ReqCapDetail {
    /** dotted action ids invoked (do/perceive/track/navigation actions). */
    actions?: string[];
    /** module event names waited on within this namespace. */
    events?: string[];
    /** resource keys the plan addresses (event keys, pin/file/cam params). */
    resources?: string[];
    /** detector labels (perceive classes, track target/cls). */
    classes?: string[];
    /** a perceive step's cam pin. */
    cam?: string;
}

export interface ReqCapability {
    ns: string;
    /** true when the ns appears in role.requires. */
    declared: boolean;
    detail: ReqCapDetail;
    because: ReqBecause[];
}

/** Bounds a candidate unit must satisfy; null = not estimable / not set. */
export interface ReqLimits {
    /** worst-case flight seconds the role needs (fn_rolePlans cost_worst_s). */
    endurance_s: number | null;
    /** farthest distance from home the plan reaches (needs a home anchor). */
    range_m: number | null;
    /** effective battery floor for launch-gated roles. */
    min_bat: number | null;
    /** authored launch bound, else the largest literal step/gen altitude. */
    max_alt_m: number | null;
}

export interface ReqRole {
    vehicle: VehicleType;
    count: { min: number; max: number };
    start: RoleStart;
    auto_launch?: boolean;
    /** authored role.launch envelope, verbatim — only when present. */
    launch?: RoleLaunch;
    /**
     * every mission of the role is sensor-only (no nav/set/pattern) —
     * a static unit may serve it (the S1 fit rule); false also when
     * the role has no missions at all.
     */
    sensor_only: boolean;
    capabilities: ReqCapability[];
    limits: ReqLimits;
}

export interface ReqPlace {
    type?: PlaceKind;
    hint?: PlaceHint;
    because: ReqBecause[];
}

export type ReqDutyKind =
    | 'approve_activation'
    | 'veto_window'
    | 'approve_launch'
    | 'start_mission'
    | 'hold_gate'
    | 'fire_event'
    | 'ack_assumption';

export interface ReqDuty {
    kind: ReqDutyKind;
    role?: string;
    mission?: string;
    step?: string;
    /** fire_event duties: the event name the operator must fire. */
    event?: string;
    /** ack_assumption duties: the assumption id. */
    id?: string;
    why: string;
}

/** MR-B slot — mirrors op.inputs once that schema lands; /1 emits []. */
export interface ReqInput {
    name: string;
    kind?: string;
    role?: string;
    why?: string;
}

export interface RequirementsSheet {
    fileType: 'de_requirements';
    schema: 'de.requirements/1';
    op: string;
    op_schema: 'de.operation/2';
    comment?: string;
    roles: Record<string, ReqRole>;
    places: Record<string, ReqPlace>;
    operator_duties: ReqDuty[];
    inputs: ReqInput[];
}

/* ------------------------------------------------------------------ *
 *  Derivation                                                         *
 * ------------------------------------------------------------------ */

const RE_DOTTED = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
/** a '@name' place reference ($defs.placeRef). */
const RE_PLACE_REF = /^@[a-z][a-z0-9_]*$/;

/** de_comm's default launch battery floor (types.ts RoleLaunch.min_bat doc). */
const LAUNCH_MIN_BAT_DEFAULT = 60;

/**
 * `with` param names that address a named thing on the unit — a gpio
 * pin, a sound clip file, a camera channel — vs free values like a say
 * text. The known resource-addressing vocabulary; other params are
 * provenance only.
 */
const RESOURCE_PARAMS: ReadonlySet<string> = new Set([
    'pin', 'file', 'clip', 'device', 'cam', 'camera', 'resource', 'channel',
]);

/** a capability being built (dedup by ns, first-seen order). */
interface CapBuilder {
    cap: ReqCapability;
    actions: Set<string>;
    events: Set<string>;
    resources: Set<string>;
    classes: Set<string>;
}

interface RoleBuild {
    caps: Map<string, CapBuilder>;
    duties: ReqDuty[];
    /** largest literal altitude seen in steps/gen params. */
    maxAlt: number | null;
    /** true when any launch/precheck battery gate applies to the role. */
    placeUses: Map<string, ReqBecause[]>;
}

/** every name an `emit` step anywhere in the op produces (all roles). */
function fn_opEmittedNames(p_op: Operation): ReadonlySet<string> {
    const c_out = new Set<string>();
    for (const c_lib of Object.values(p_op.missions ?? {})) {
        for (const c_m of Object.values(c_lib ?? {})) {
            for (const c_s of c_m.steps ?? []) {
                if ('emit' in c_s && typeof c_s.emit === 'string') c_out.add(c_s.emit);
            }
        }
    }
    return c_out;
}

function fn_cap(build: RoleBuild, p_ns: string): CapBuilder {
    let c_b = build.caps.get(p_ns);
    if (c_b === undefined) {
        c_b = {
            cap: { ns: p_ns, declared: false, detail: {}, because: [] },
            actions: new Set(), events: new Set(),
            resources: new Set(), classes: new Set(),
        };
        build.caps.set(p_ns, c_b);
    }
    return c_b;
}

function fn_capDetail(c_b: CapBuilder): void {
    const c_d = c_b.cap.detail;
    if (c_b.actions.size > 0) c_d.actions = [...c_b.actions];
    if (c_b.events.size > 0) c_d.events = [...c_b.events];
    if (c_b.resources.size > 0) c_d.resources = [...c_b.resources];
    if (c_b.classes.size > 0) c_d.classes = [...c_b.classes];
}

/**
 * One action invoke -> the role's namespace capability, with the
 * resource-addressing `with` params lifted into detail.resources.
 */
function fn_useAction(
    build: RoleBuild, p_do: string,
    p_with: Record<string, unknown> | undefined,
    p_because: ReqBecause,
): void {
    if (!RE_DOTTED.test(p_do)) return;
    const c_b = fn_cap(build, p_do.split('.')[0]);
    c_b.actions.add(p_do);
    for (const [c_k, c_v] of Object.entries(p_with ?? {})) {
        if (RESOURCE_PARAMS.has(c_k)
            && (typeof c_v === 'string' || typeof c_v === 'number')) {
            c_b.resources.add(String(c_v));
        }
    }
    c_b.cap.because.push(p_because);
}

/**
 * A waited-on event name -> the waiting/producing role's capability, or
 * a fire_event operator duty when nothing produces it. Returns nothing
 * for system/op-internal/world-model names.
 */
function fn_useEvent(
    p_op: Operation,
    builds: Record<string, RoleBuild>,
    p_role: string,
    p_name: unknown,
    p_because: ReqBecause,
    p_from: string | undefined,
    opEmitted: ReadonlySet<string>,
): void {
    if (typeof p_name !== 'string' || !RE_DOTTED.test(p_name)) return;
    if (p_name.startsWith('sys.') || p_name.startsWith('op.') || p_name.startsWith('v1.')) return;
    // geo-projector product: detect.* facts are world-model surface
    // wherever the projector runs — never the waiting role's
    // capability (detect.* ACTIONS attribute the ns via fn_useAction)
    if (p_name.startsWith('detect.')) return;
    if (opEmitted.has(p_name)) return;
    const c_decl = p_op.events?.[p_name];
    // world-model product (declared with `target`) — the perception
    // capability is what the plan really needs, captured by perceive
    if (c_decl !== undefined && c_decl.target !== undefined) return;

    const c_tokens = p_name.split('.');
    const c_isModuleEvent = c_tokens.length >= 3 || PHASE1_EVENT_NAMES.has(p_name);
    if (c_isModuleEvent) {
        const c_target = (p_from !== undefined && p_op.roles?.[p_from] !== undefined)
            ? p_from : p_role;
        const c_build = builds[c_target];
        if (c_build === undefined) return;
        const c_b = fn_cap(c_build, c_tokens[0]);
        c_b.events.add(p_name);
        if (c_tokens.length >= 3) c_b.resources.add(c_tokens[1]);
        c_b.cap.because.push(p_because);
        return;
    }
    // declared, dotted, unproduced — a manual GCS fire (LIV-006 territory)
    if (c_decl !== undefined) {
        builds[p_role]?.duties.push({
            kind: 'fire_event', role: p_role,
            mission: p_because.mission, step: p_because.step,
            event: p_name,
            why: `nothing in the plan produces '${p_name}' — a manual GCS fire releases '${p_because.what}'`,
        });
    }
}

function fn_usePlace(build: RoleBuild, p_name: string, p_because: ReqBecause): void {
    const c_name = p_name.substring(1);   // strip '@'
    let c_list = build.placeUses.get(c_name);
    if (c_list === undefined) {
        c_list = [];
        build.placeUses.set(c_name, c_list);
    }
    c_list.push(p_because);
}

/** any '@name' place ref in a geometry field. */
function fn_placeRef(p_v: unknown): string | undefined {
    return (typeof p_v === 'string' && RE_PLACE_REF.test(p_v)) ? p_v : undefined;
}

function fn_gateTerms(p_g: GateSpec): CondTerm[] {
    return [...(p_g.all_of ?? []), ...(p_g.any_of ?? [])];
}

function fn_walkMission(
    p_op: Operation,
    builds: Record<string, RoleBuild>,
    p_role: string,
    p_mid: string,
    p_m: Mission,
    opEmitted: ReadonlySet<string>,
): void {
    const c_build = builds[p_role];
    const c_path = (step: string | undefined, what: string): ReqBecause =>
        ({ mission: p_mid, ...(step !== undefined ? { step } : {}), what });

    // trigger
    const c_trig = typeof p_m.trigger === 'string' ? p_m.trigger : p_m.trigger?.event;
    if (c_trig === 'manual') {
        c_build.duties.push({
            kind: 'start_mission', role: p_role, mission: p_mid,
            why: `mission '${p_mid}' activates on a manual GCS fire only`,
        });
    } else {
        fn_useEvent(p_op, builds, p_role, c_trig, c_path(undefined, 'trigger'), undefined, opEmitted);
    }

    // template activation approval (P4B-09 field on any mission)
    if (p_m.approval === 'operator') {
        c_build.duties.push({
            kind: 'approve_activation', role: p_role, mission: p_mid,
            why: `mission '${p_mid}' activation needs operator approval`,
        });
    } else if (p_m.approval !== null && typeof p_m.approval === 'object'
        && typeof p_m.approval.auto_with_veto === 'number') {
        c_build.duties.push({
            kind: 'veto_window', role: p_role, mission: p_mid,
            why: `mission '${p_mid}' activates automatically after a ${p_m.approval.auto_with_veto}s veto window`,
        });
    }

    for (const c_s of p_m.steps ?? []) {
        const c_sid = typeof c_s.id === 'string' ? c_s.id : undefined;
        if ('nav' in c_s) {
            if (typeof c_s.alt === 'number') {
                c_build.maxAlt = Math.max(c_build.maxAlt ?? 0, c_s.alt);
            }
            const c_place = fn_placeRef(c_s.pos);
            if (c_place !== undefined) {
                fn_usePlace(c_build, c_place, c_path(c_sid, `nav ${c_s.nav}`));
            }
            (c_s.actions ?? []).forEach((c_a: StepAction, c_j: number) => {
                if (typeof c_a?.do === 'string') {
                    fn_useAction(c_build, c_a.do, c_a.with,
                        c_path(c_sid, `action ${c_a.do} (actions[${c_j}])`));
                }
            });
        } else if ('pattern' in c_s) {
            if (typeof c_s.alt === 'number') {
                c_build.maxAlt = Math.max(c_build.maxAlt ?? 0, c_s.alt);
            }
            for (const c_f of [c_s.area, c_s.path, c_s.center] as const) {
                const c_place = fn_placeRef(c_f);
                if (c_place !== undefined) {
                    fn_usePlace(c_build, c_place, c_path(c_sid, `pattern ${c_s.pattern}`));
                }
            }
            for (const c_which of ['start', 'end'] as const) {
                (c_s.lane_actions?.[c_which] ?? []).forEach((c_a: StepAction, c_j: number) => {
                    if (typeof c_a?.do === 'string') {
                        fn_useAction(c_build, c_a.do, c_a.with,
                            c_path(c_sid, `action ${c_a.do} (lane_actions.${c_which}[${c_j}])`));
                    }
                });
            }
            (c_s.actions ?? []).forEach((c_a: StepAction, c_j: number) => {
                if (typeof c_a?.do === 'string') {
                    fn_useAction(c_build, c_a.do, c_a.with,
                        c_path(c_sid, `action ${c_a.do} (actions[${c_j}])`));
                }
            });
        } else if ('do' in c_s) {
            if (typeof c_s.do === 'string') {
                fn_useAction(c_build, c_s.do, c_s.with, c_path(c_sid, `do ${c_s.do}`));
            }
        } else if ('perceive' in c_s) {
            const c_p = c_s.perceive;
            const c_b = fn_cap(c_build, 'perceive');
            c_b.actions.add('perceive.configure');
            for (const c_cls of c_p?.classes ?? []) c_b.classes.add(c_cls);
            if (typeof c_p?.cam === 'string') c_b.cap.detail.cam = c_p.cam;
            c_b.cap.because.push(c_path(c_sid,
                `perceive (classes: ${(c_p?.classes ?? []).join(', ') || '—'}, min_conf ${c_p?.min_conf ?? '—'})`));
        } else if ('track' in c_s) {
            const c_t = c_s.track;
            const c_b = fn_cap(c_build, 'visual_tracker');
            c_b.actions.add('visual_tracker.lock');
            if (typeof c_t?.cls === 'string') c_b.classes.add(c_t.cls);
            if (typeof c_t?.target === 'string') c_b.classes.add(c_t.target);
            c_b.cap.because.push(c_path(c_sid, 'track'));
        } else if ('emit' in c_s) {
            // op-internal producer — never a capability, never a duty
        } else if ('gate' in c_s) {
            const c_g = c_s.gate;
            fn_useEvent(p_op, builds, p_role, c_g.event, c_path(c_sid, 'gate.event'), undefined, opEmitted);
            fn_gateTerms(c_g).forEach((c_t: CondTerm, c_j: number) => {
                const c_name = typeof c_t === 'string' ? c_t : c_t.event;
                const c_from = typeof c_t === 'object' ? c_t.from : undefined;
                fn_useEvent(p_op, builds, p_role, c_name,
                    c_path(c_sid, `gate term[${c_j}]`), c_from, opEmitted);
            });
            if (c_g.operator === true) {
                c_build.duties.push({
                    kind: 'hold_gate', role: p_role, mission: p_mid, step: c_sid,
                    why: `gate '${c_sid}' in '${p_mid}' is an operator checkpoint`,
                });
            }
            const c_place = fn_placeRef(c_s.pos);
            if (c_place !== undefined) {
                fn_usePlace(c_build, c_place, c_path(c_sid, 'gate hold pos'));
            }
        } else if ('branch' in c_s) {
            fn_useEvent(p_op, builds, p_role, c_s.branch.if_event,
                c_path(c_sid, 'branch.if_event'), undefined, opEmitted);
            const c_place = fn_placeRef(c_s.pos);
            if (c_place !== undefined) {
                fn_usePlace(c_build, c_place, c_path(c_sid, 'branch hold pos'));
            }
        }
    }

    (p_m.each_point?.actions ?? []).forEach((c_a: StepAction, c_j: number) => {
        if (typeof c_a?.do === 'string') {
            fn_useAction(c_build, c_a.do, c_a.with, c_path(undefined, `each_point action ${c_a.do} [${c_j}]`));
        }
    });
    (p_m.on_exit ?? []).forEach((c_x, c_j: number) => {
        if (typeof c_x?.do === 'string') {
            fn_useAction(c_build, c_x.do, c_x.with, c_path(undefined, `on_exit ${c_x.do} [${c_j}]`));
        }
    });

    // a template's literal gen altitude feeds max_alt_m like a step's
    if (p_m.gen?.params !== undefined) {
        const c_alt = (p_m.gen.params as Record<string, unknown>).alt;
        if (typeof c_alt === 'number') c_build.maxAlt = Math.max(c_build.maxAlt ?? 0, c_alt);
    }
    // allocate region/clip may carry a '@name' polygon (DE-0001)
    for (const c_f of [p_m.allocate?.region, p_m.allocate?.clip] as const) {
        const c_place = fn_placeRef(c_f);
        if (c_place !== undefined) {
            fn_usePlace(c_build, c_place, c_path(undefined, 'allocate region'));
        }
    }
}

/**
 * Derive the de.requirements/1 sheet for an operation. `p_ctx` is the
 * verifier's context — airframe overrides and unit homes make the
 * limits estimate concrete; absent, limits report null honestly.
 */
export function fn_deriveRequirements(p_op: Operation, p_ctx?: VerifyCtx): RequirementsSheet {
    const opEmitted = fn_opEmittedNames(p_op);
    const builds: Record<string, RoleBuild> = {};
    const duties: ReqDuty[] = [];

    // per-role capability use walk
    for (const c_roleName of Object.keys(p_op.roles ?? {})) {
        builds[c_roleName] = {
            caps: new Map(), duties: [], maxAlt: null, placeUses: new Map(),
        };
        const c_role = p_op.roles?.[c_roleName] as Role;
        for (const c_ns of c_role.requires ?? []) {
            const c_b = fn_cap(builds[c_roleName], c_ns);
            c_b.cap.declared = true;
            c_b.cap.because.push({ what: 'declared in role.requires' });
        }
        for (const [c_mid, c_m] of Object.entries(p_op.missions?.[c_roleName] ?? {})) {
            fn_walkMission(p_op, builds, c_roleName, c_mid, c_m as Mission, opEmitted);
        }
        if (c_role.auto_launch === true) {
            builds[c_roleName].duties.push({
                kind: 'approve_launch', role: c_roleName,
                why: `role '${c_roleName}' may auto-launch — every launch grant needs a live approval`,
            });
        }
        duties.push(...builds[c_roleName].duties);
    }

    // op-level waited-on names with no producer -> fire_event duties
    const c_opWaits: { name: string; what: string }[] = [];
    const c_endOn = p_op.end?.on;
    for (const c_name of Array.isArray(c_endOn) ? c_endOn : (c_endOn !== undefined ? [c_endOn] : [])) {
        c_opWaits.push({ name: c_name, what: 'end.on' });
    }
    for (const c_ph of p_op.phases ?? []) {
        if (c_ph.enter_on !== undefined) {
            c_opWaits.push({ name: c_ph.enter_on, what: `phase '${c_ph.id}' enter_on` });
        }
    }
    for (const c_w of c_opWaits) {
        if (typeof c_w.name !== 'string' || !RE_DOTTED.test(c_w.name)) continue;
        if (c_w.name.startsWith('sys.') || c_w.name.startsWith('op.') || c_w.name.startsWith('v1.')) continue;
        if (opEmitted.has(c_w.name)) continue;
        const c_decl = p_op.events?.[c_w.name];
        if (c_decl !== undefined && c_decl.target !== undefined) continue;
        if (c_w.name.split('.').length >= 3 || PHASE1_EVENT_NAMES.has(c_w.name)) continue;
        if (c_decl !== undefined) {
            duties.push({
                kind: 'fire_event', event: c_w.name,
                why: `nothing in the plan produces '${c_w.name}' — a manual GCS fire releases ${c_w.what}`,
            });
        }
    }

    for (const c_a of p_op.assumptions ?? []) {
        duties.push({ kind: 'ack_assumption', id: c_a.id, why: c_a.text });
    }

    // endurance/range from the verifier's estimator — null when the
    // role cannot be compiled (unresolved places) or never flies
    const c_plans = new Map(
        fn_rolePlans(p_op, p_ctx ?? {}).filter((p) => p.unit === undefined).map((p) => [p.role, p]),
    );

    const c_roles: Record<string, ReqRole> = {};
    for (const [c_roleName, c_role] of Object.entries(p_op.roles ?? {})) {
        const c_build = builds[c_roleName];
        for (const c_b of c_build.caps.values()) fn_capDetail(c_b);

        const c_plan = c_plans.get(c_roleName);
        const c_launch = c_role.launch;
        const c_minBat = c_launch !== undefined
            ? (c_launch.min_bat
                ?? (typeof p_op.params?.launch_min_bat === 'number'
                    ? p_op.params.launch_min_bat as number : LAUNCH_MIN_BAT_DEFAULT))
            : null;
        const c_maxAlt = c_launch?.max_alt_m ?? c_build.maxAlt;

        const c_missions = Object.values(p_op.missions?.[c_roleName] ?? {});
        const c_out: ReqRole = {
            vehicle: c_role.vehicle ?? 'any',
            count: fn_roleCountRange(c_role.count as RoleCount | undefined),
            start: c_role.start ?? 'air',
            sensor_only: c_missions.length > 0
                && c_missions.every((m) => fn_missionIsSensor(m as Mission)),
            ...(c_role.auto_launch === true ? { auto_launch: true } : {}),
            ...(c_launch !== undefined ? { launch: c_launch } : {}),
            capabilities: [...c_build.caps.values()].map((c_b) => c_b.cap),
            limits: {
                endurance_s: c_plan?.ok === true ? Math.round(c_plan.cost_worst_s) : null,
                range_m: (c_plan?.ok === true && c_plan.ret_farthest_m > 0)
                    ? Math.round(c_plan.ret_farthest_m) : null,
                min_bat: c_minBat,
                max_alt_m: c_maxAlt,
            },
        };
        c_roles[c_roleName] = c_out;
    }

    // declared places + referenced-but-undeclared ones (honest on broken ops)
    const c_places: Record<string, ReqPlace> = {};
    for (const [c_name, c_p] of Object.entries(p_op.places ?? {})) {
        c_places[c_name] = {
            type: (c_p as Place).type,
            ...((c_p as Place).hint !== undefined ? { hint: (c_p as Place).hint } : {}),
            because: [],
        };
    }
    const c_areaRef = fn_placeRef(p_op.area);
    if (c_areaRef !== undefined) {
        c_places[c_areaRef.substring(1)] ??= { because: [] };
        c_places[c_areaRef.substring(1)].because.push({ what: 'op.area' });
    }
    for (const c_f of p_op.fences ?? []) {
        const c_ref = fn_placeRef(c_f.place);
        if (c_ref !== undefined) {
            const c_name = c_ref.substring(1);
            c_places[c_name] ??= { because: [] };
            c_places[c_name].because.push({ what: `fence ${c_f.id}` });
        }
    }
    for (const c_build of Object.values(builds)) {
        for (const [c_name, c_because] of c_build.placeUses) {
            c_places[c_name] ??= { because: [] };
            c_places[c_name].because.push(...c_because);
        }
    }

    // MR-B slot: mirror op.inputs (name -> {kind, role, why?})
    const c_inputs: ReqInput[] = [];
    const c_opInputs = (p_op as { inputs?: unknown }).inputs;
    if (c_opInputs !== null && typeof c_opInputs === 'object' && !Array.isArray(c_opInputs)) {
        for (const [c_name, c_d] of Object.entries(c_opInputs as Record<string, ReqInput>)) {
            if (c_d !== null && typeof c_d === 'object') {
                c_inputs.push({ name: c_name, kind: c_d.kind, role: c_d.role, why: c_d.why });
            }
        }
    }

    return {
        fileType: 'de_requirements',
        schema: 'de.requirements/1',
        op: p_op.op,
        op_schema: 'de.operation/2',
        ...(p_op.comment !== undefined ? { comment: p_op.comment } : {}),
        roles: c_roles,
        places: c_places,
        operator_duties: duties,
        inputs: c_inputs,
    };
}
