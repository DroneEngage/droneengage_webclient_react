/**
 * TASK-01 — de.operation/2 validator.
 *
 * validateOperation(p_doc) is a pure function: no DOM, no leaflet, no
 * session imports — same discipline as the v1 codec header comment. It runs
 * unchanged in the browser, in Jest, and in Node.
 *
 * Drift prevention (R8): every enum and pattern the validator uses — nav
 * kinds, set kinds, on_timeout values, end/backstop values, handler
 * keys/values, vehicle types, action triggers, the id/event/v1/reserved
 * patterns, the reserved 'manual'/'standby' literals, and the allowed-keys
 * sets for unknown-key warnings — is read from the imported schema JSON
 * ($defs / properties), never re-typed here. There is deliberately no ajv:
 * this hand-rolled validator emits DE-specific, actionable error messages.
 */

import schema from './operation.v2.schema.json';
import { fn_checkParams, fn_checkParamsExpr, fn_nsFamily, fn_registryFromStub, type CapRegistry } from './capRegistry';
import type { CapParam } from './capTypes';
import {
    fn_isExpr, fn_parseExpr, fn_exprRoots, fn_exprBuiltinArity, type ExprNode,
} from './expr/expr';
import {
    GEN_PARAMS, GEN_NO_ROUTE, GEN_HAS_HOLD, GEO_MAX_REGION_M, GEO_MIN_SPACING_M,
} from './geo/generators';
import {
    fn_isConvex, fn_polyToEnu, fn_isSimpleXy, fn_project, fn_footprintSpacing,
    fn_spanM, fn_containsXySimple, type LatLng,
} from './geo/geoCore';
import { OP_EVENT_NAMES, SYS_EVENT_PAYLOADS, type Operation } from './types';
import { fn_dropRetiredPlaceHints } from './places/places';
import {
    fn_inputDoSlot, fn_inputKindWildcard, fn_inputSlot, fn_isInputRef,
    fn_scanInputRefs, INPUT_RESOURCE_PARAMS, RE_INPUT_ACTION_KIND,
    RE_INPUT_KIND, RE_INPUT_NAME, type InputRefSite,
} from './inputs/inputs';

export interface ValidationError {
    /** JSON-pointer-ish path, e.g. "missions.cam_scout.wide_search.steps[2]". */
    path: string;
    message: string;
}

export interface ValidationResult {
    ok: boolean;
    /** blocking problems. */
    errors: ValidationError[];
    /** non-blocking: unknown keys, self-branch loops, … (forward-compat). */
    warnings: ValidationError[];
    /** the document, typed, when it validates clean. */
    operation?: Operation;
}

/* ------------------------------------------------------------------ *
 *  Schema-sourced constants                                            *
 * ------------------------------------------------------------------ */

interface SchemaDef {
    enum?: string[];
    pattern?: string;
    const?: string;
    properties?: Record<string, unknown>;
    anyOf?: SchemaDef[];
}

const SCHEMA = schema as unknown as {
    properties: Record<string, SchemaDef>;
    $defs: Record<string, SchemaDef>;
};

function fn_enumSet(p_def: string): ReadonlySet<string> {
    const e = SCHEMA.$defs[p_def] && SCHEMA.$defs[p_def].enum;
    if (!e || e.length === 0) {
        throw new Error(`operation.v2.schema.json: $defs.${p_def}.enum missing or empty`);
    }
    return new Set(e);
}

function fn_pattern(p_def: string): RegExp {
    const p = SCHEMA.$defs[p_def] && SCHEMA.$defs[p_def].pattern;
    if (typeof p !== 'string' || p.length === 0) {
        throw new Error(`operation.v2.schema.json: $defs.${p_def}.pattern missing`);
    }
    return new RegExp(p);
}

function fn_defConst(p_def: string): string {
    const c = SCHEMA.$defs[p_def] && SCHEMA.$defs[p_def].const;
    if (typeof c !== 'string' || c.length === 0) {
        throw new Error(`operation.v2.schema.json: $defs.${p_def}.const missing`);
    }
    return c;
}

function fn_propConst(p_prop: string): string {
    const c = SCHEMA.properties[p_prop] && SCHEMA.properties[p_prop].const;
    if (typeof c !== 'string' || c.length === 0) {
        throw new Error(`operation.v2.schema.json: properties.${p_prop}.const missing`);
    }
    return c;
}

function fn_allowedKeys(p_def: string): ReadonlySet<string> {
    const props = SCHEMA.$defs[p_def] && SCHEMA.$defs[p_def].properties;
    if (!props) {
        throw new Error(`operation.v2.schema.json: $defs.${p_def}.properties missing`);
    }
    return new Set(Object.keys(props));
}

const FILE_TYPE = fn_propConst('fileType');
const SCHEMA_ID = fn_propConst('schema');

const RE_ID = fn_pattern('stepId');
const RE_EVENT = fn_pattern('eventName');
const RE_V1_EVENT = fn_pattern('v1EventName');
const RE_RESERVED_EVENT = fn_pattern('reservedEventName');
const RE_RESERVED_NS = fn_pattern('reservedNamespace');

const MANUAL = fn_defConst('manualTrigger');
const STANDBY = fn_defConst('reservedMissionTarget');
const END_STEP_ID = fn_defConst('reservedStepId');

const NAV_KINDS = fn_enumSet('navKind');
const SET_KINDS = fn_enumSet('setKind');
const FRAME_KINDS = fn_enumSet('frameKind');
const ACTION_ON = fn_enumSet('actionOn');
const GATE_ON_TIMEOUT = fn_enumSet('gateOnTimeout');
const BRANCH_ON_TIMEOUT = fn_enumSet('branchOnTimeout');
const DO_ON_ERROR = fn_enumSet('doOnError');
const MISSION_ENDS = fn_enumSet('missionEnd');
const BACKSTOP_THENS = fn_enumSet('backstopThen');
const ON_BUSY = fn_enumSet('onBusy');
const VEHICLE_TYPES = fn_enumSet('vehicleType');
const HANDLER_KEYS = fn_enumSet('handlerKey');
const HANDLER_ACTIONS = fn_enumSet('handlerAction');
const PEER_LOST_ACTIONS = fn_enumSet('peerLostAction');
const END_THEN_ACTIONS = fn_enumSet('endThenAction');
const PAYLOAD_TYPES = fn_enumSet('payloadType');
const FENCE_SHAPES = fn_enumSet('fenceShape');
const FENCE_KEEPS = fn_enumSet('fenceKeep');
const ONCE_PERS = fn_enumSet('oncePer');
const ROLE_STARTS = fn_enumSet('roleStart');
const SPLIT_KINDS = fn_enumSet('splitKind');
const CONFIRM_POLICY_NAMES = fn_enumSet('confirmPolicyName');
/** 'auto'/'operator' — the const arms of $defs.approval (R8, schema-sourced). */
const APPROVAL_NAMES = new Set(
    (SCHEMA.$defs.approval.anyOf ?? [])
        .filter((d) => d.const !== undefined)
        .map((d) => d.const as string));

/** P4B-07 — the min_vsep_m default (params.min_vsep_m); alt_layers.step must clear it. */
const DEFAULT_MIN_VSEP_M = 5;
/** P4B-09 — approval/launch defaults (params.approval_timeout_s / launch_min_bat). */
const DEFAULT_APPROVAL_TIMEOUT_S = 120;
const DEFAULT_LAUNCH_MIN_BAT = 60;

const PATTERN_KINDS = fn_enumSet('patternKind');
const PATTERN_FOOTPRINT_KEYS = fn_allowedKeys('patternFootprint');
/** MP-0215 — the perceive {classes, min_conf, cam?} block's keys. */
const PERCEIVE_SPEC_KEYS = fn_allowedKeys('perceiveSpec');
/** MP-0217 — the track {target|trk|cls} block's keys. */
const TRACK_SPEC_KEYS = fn_allowedKeys('trackSpec');

/** P4B-03A — cam_trigger {dist_m} object keys and lane_actions lists. */
const CAM_TRIGGER_OBJ_KEYS: ReadonlySet<string> = new Set(['dist_m']);
const LANE_ACTION_KEYS: ReadonlySet<string> = new Set(['start', 'end']);

/**
 * P4B-03A — pattern fields meaningful only on some kinds (a field present
 * on the wrong kind warns, never silently ignored). alt/frame/
 * accept_radius/speed/cam_trigger/lane_actions/actions apply to all kinds;
 * footprint additionally feeds cam_trigger 'auto' on every kind.
 */
const PATTERN_FIELD_KINDS: Record<string, readonly string[]> = {
    area: ['survey'],
    path: ['corridor'],
    width: ['corridor'],
    center: ['orbit', 'expanding_square'],
    r: ['orbit'],
    step: ['expanding_square'],
    max_r: ['expanding_square'],
    spacing: ['survey', 'corridor'],
    heading: ['survey', 'expanding_square'],
    start: ['survey', 'corridor'],
    overshoot: ['survey', 'corridor'],
    inset: ['survey', 'corridor'],
};

/** pattern fields that are meaningless on non-pattern steps (warn). */
const PATTERN_ONLY_KEYS: readonly string[] = [
    'area', 'path', 'width', 'center', 'r', 'spacing', 'footprint',
    'start', 'overshoot', 'inset', 'cam_trigger', 'lane_actions', 'max_r',
];

/** fields of other step kinds that are meaningless on a pattern (warn). */
const NON_PATTERN_STEP_KEYS: readonly string[] = [
    'pos', 'radius', 'time', 'unlim', 'deg', 'rate',
    'timeout', 'on_timeout', 'payload', 'with', 'on_error',
];

const ROOT_KEYS = new Set(Object.keys(SCHEMA.properties));
const ROLE_KEYS = fn_allowedKeys('role');
const COUNT_KEYS = fn_allowedKeys('countRange');
const EVENT_DECL_KEYS = fn_allowedKeys('eventDecl');
const MISSION_KEYS = fn_allowedKeys('mission');
const BACKSTOP_KEYS = fn_allowedKeys('endBackstop');
const TRIGGER_OBJ_KEYS = fn_allowedKeys('triggerObj');
const STEP_KEYS = fn_allowedKeys('step');
// MP-0519 — operation.v2.schema.json leaves stepAction open for forward
// compatibility; precheck is now part of the authoring surface for
// template each_point actions (the validator rejects it on static steps).
const ACTION_KEYS = new Set([...fn_allowedKeys('stepAction'), 'precheck']);
const GATE_KEYS = fn_allowedKeys('gateSpec');
const COND_TERM_KEYS = fn_allowedKeys('condTermObj');
const TIME_GATE_KEYS = fn_allowedKeys('timeGate');
const OP_END_KEYS = fn_allowedKeys('opEnd');
const BRANCH_KEYS = fn_allowedKeys('branchSpec');
const ON_EXIT_KEYS = fn_allowedKeys('onExitAction');
const PHASE_KEYS = fn_allowedKeys('phase');
const FENCE_KEYS = fn_allowedKeys('fence');
const ALLOC_KEYS = fn_allowedKeys('allocSpec');
const GEN_KEYS = fn_allowedKeys('genSpec');
const EACH_POINT_KEYS = fn_allowedKeys('eachPoint');
const ALT_LAYERS_KEYS = fn_allowedKeys('altLayers');
const CONFIRM_KEYS = fn_allowedKeys('confirmPolicy');

/** MP-0297/0298 — named places ($defs.place*, R8 schema-sourced). */
const PLACE_KINDS = fn_enumSet('placeKind');
const PLACE_HINTS = fn_enumSet('placeHint');
const RE_PLACE_REF = fn_pattern('placeRef');
const PLACE_KEYS = fn_allowedKeys('place');
const ASSUMPTION_KEYS = fn_allowedKeys('assumption');

/** MP-0333/0334 — bind-time inputs ($defs.input*, R8 schema-sourced). */
const INPUT_KEYS = fn_allowedKeys('input');

/** P4A-02 — gate forms: exactly one must be present. */
const GATE_FORMS = ['event', 'all_of', 'any_of', 'time_at', 'arrive_at'] as const;

/**
 * The known reserved event names (op.* + sys.*). A reserved name the
 * validator does not know is legal to reference (forward compat) but
 * warns — it will never fire on this system version.
 */
export const KNOWN_RESERVED_EVENTS: ReadonlySet<string> = new Set([
    ...OP_EVENT_NAMES,
    ...Object.keys(SYS_EVENT_PAYLOADS),
]);

/** Nav kinds that carry a position leg a `set` step can apply to. */
const NAV_POSITIONED = new Set([...NAV_KINDS].filter((k) => k !== 'rtl'));

/** Nav kinds whose FC item needs a full [lat,lng,alt] (TASK-03 nav table). */
const NAV_NEEDS_ALT = new Set(['wp', 'loiter', 'guided']);

/* ------------------------------------------------------------------ *
 *  Small helpers                                                       *
 * ------------------------------------------------------------------ */

// eslint-disable-next-line no-unused-vars -- type signature params are documentation
type Sink = (path: string, message: string) => void;

function fn_isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fn_isNum(v: unknown): v is number {
    return typeof v === 'number' && isFinite(v);
}

function fn_isInt(v: unknown): v is number {
    return Number.isInteger(v);
}

function fn_join(path: string, key: string): string {
    return path === '' ? key : `${path}.${key}`;
}

/** Unknown keys are warnings (forward-compat), except where a rule says error. */
function fn_warnUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, path: string, warn: Sink): void {
    for (const k of Object.keys(obj)) {
        if (!allowed.has(k)) {
            warn(fn_join(path, k), `unknown key '${k}' — ignored (forward compatibility)`);
        }
    }
}

/**
 * Rule 10 — any '${' in a string value (or object key) is a Phase-4B
 * expression marker. In Phase 1 every occurrence is an error; P4B-01
 * whitelists whole-value "${…}" expressions in a fixed set of fields
 * (fn_buildExprAllowance). Object keys are never expressions.
 */
// eslint-disable-next-line no-unused-vars -- type signature params are documentation
function fn_scanExpressions(v: unknown, path: string, err: Sink, allow?: (p: string) => boolean): void {
    if (typeof v === 'string') {
        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
        if (v.includes('${') && !(allow !== undefined && allow(path))) {
            // eslint-disable-next-line no-template-curly-in-string -- intentional literal
            err(path, "'${...}' expressions are reserved for Phase 4B — literals only in Phase 1");
        }
    } else if (Array.isArray(v)) {
        for (let i = 0; i < v.length; ++i) {
            fn_scanExpressions(v[i], `${path}[${i}]`, err, allow);
        }
    } else if (fn_isObject(v)) {
        for (const k of Object.keys(v)) {
            if (k.includes('${')) { // eslint-disable-line no-template-curly-in-string -- intentional literal
                // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                err(fn_join(path, k), "'${...}' expressions are reserved for Phase 4B — literals only in Phase 1");
            }
            fn_scanExpressions(v[k], fn_join(path, k), err, allow);
        }
    }
}

/**
 * P4B-01 — build the expression whitelist for a document. Expressions
 * are allowed only in (all mission-scoped):
 *   gen.params.* · allocate.* except `policy` · precheck[] ·
 *   trigger.when · each_point.actions[i].with.* · nav step pos/alt of a
 *   template mission · `with` of a do step in an event-triggered sensor
 *   mission.
 * Returns a path predicate; excluded sub-paths (allocate.policy) win.
 */
// eslint-disable-next-line no-unused-vars -- type signature params are documentation
function fn_buildExprAllowance(doc: Record<string, unknown>): (p: string) => boolean {
    const allow: string[] = [];
    const deny = new Set<string>();
    const missions = fn_isObject(doc.missions) ? doc.missions : {};
    for (const roleName of Object.keys(missions)) {
        const lib = missions[roleName];
        if (!fn_isObject(lib)) continue;
        for (const mid of Object.keys(lib)) {
            const m = lib[mid];
            if (!fn_isObject(m)) continue;
            const mpath = `missions.${roleName}.${mid}`;
            allow.push(`${mpath}.trigger.when`);
            if (Array.isArray(m.precheck)) allow.push(`${mpath}.precheck`);
            if (fn_isObject(m.allocate)) {
                allow.push(`${mpath}.allocate`);
                deny.add(`${mpath}.allocate.policy`);
            }
            if (fn_isObject(m.gen)) allow.push(`${mpath}.gen.params`);
            const eachActions = fn_isObject(m.each_point) ? m.each_point.actions : undefined;
            if (Array.isArray(eachActions)) {
                for (let i = 0; i < eachActions.length; ++i) {
                    allow.push(`${mpath}.each_point.actions[${i}].with`);
                    allow.push(`${mpath}.each_point.actions[${i}].precheck`);
                }
            }
            const steps = m.steps;
            if (!Array.isArray(steps)) continue;
            const trigEvent = typeof m.trigger === 'string' ? m.trigger
                : (fn_isObject(m.trigger) && typeof m.trigger.event === 'string' ? m.trigger.event : '');
            const sensor = fn_missionIsSensor(m);
            for (let i = 0; i < steps.length; ++i) {
                const s = steps[i];
                if (!fn_isObject(s)) continue;
                // P4B-01 — expressions in do.with.* of a sensor mission
                // whose trigger is an event (never on manual/… activations).
                if (sensor && s.do !== undefined && trigEvent !== '' && trigEvent !== MANUAL) {
                    allow.push(`${mpath}.steps[${i}].with`);
                }
                // template nav-step pos/alt (a template cannot carry steps
                // in Phase 4B — the XOR error lands elsewhere; whitelisting
                // keeps the primary diagnostic clean)
                if (m.gen !== undefined) {
                    allow.push(`${mpath}.steps[${i}].pos`);
                    allow.push(`${mpath}.steps[${i}].alt`);
                }
            }
        }
    }
    return (p: string): boolean => {
        if (deny.has(p)) return false;
        for (const prefix of allow) {
            if (p === prefix || p.startsWith(`${prefix}.`) || p.startsWith(`${prefix}[`)) return true;
        }
        return false;
    };
}

/**
 * P4B-01 — the expression roots available in a context:
 *   event  — the trigger event (absent on 'manual' activations)
 *   target — when the trigger event is target-bearing (sys.target_*,
 *            declared payload.tgt, or a detection declaration)
 *   alloc  — only inside allocated templates
 *   self, op — always
 */
function fn_exprRootSet(eventTrigger: boolean, targetTrigger: boolean, allocated: boolean): ReadonlySet<string> {
    const roots = new Set<string>(['self', 'op']);
    if (eventTrigger) roots.add('event');
    if (targetTrigger) roots.add('target');
    if (allocated) roots.add('alloc');
    return roots;
}

/**
 * P4B-01 — parse one whitelisted string field as a "${…}" expression:
 * syntax errors, unknown roots (per context) and unknown/bad-arity
 * functions all report on `path`. Literal values and non-expression
 * strings pass silently; a partial "${" is an interpolation attempt —
 * the surface form must span the whole value.
 */
function fn_checkExprValue(value: unknown, path: string, roots: ReadonlySet<string>, err: Sink): void {
    if (typeof value !== 'string' || !value.includes('${')) { // eslint-disable-line no-template-curly-in-string -- intentional literal
        return;
    }
    if (!fn_isExpr(value)) {
        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
        err(path, `'${value}' — an expression must span the whole value; there is no string interpolation`);
        return;
    }
    const parsed = fn_parseExpr(value.slice(2, -1));
    if (!parsed.ok) {
        err(path, `bad expression '${value}' (${parsed.error} at ${parsed.path})`);
        return;
    }
    for (const root of fn_exprRoots(parsed.ast)) {
        if (!roots.has(root)) {
            err(path, `expression root '${root}' is not available here — allowed: ${[...roots].sort().join(', ')}`);
        }
    }
    // one AST walk: every call must name a known builtin and honour its arity
    const walk = (n: ExprNode): void => {
        if (n.t === 'call' && n.n !== undefined) {
            const arity = fn_exprBuiltinArity(n.n);
            if (arity === undefined) {
                err(path, `unknown function '${n.n}' in expression`);
            } else if (Array.isArray(n.a) && (n.a.length < arity.min || n.a.length > arity.max)) {
                err(path, `function '${n.n}' takes ${arity.min === arity.max ? arity.min : `${arity.min}..${arity.max}`} args (got ${n.a.length})`);
            }
        }
        if (n.a !== undefined) for (const c of n.a) walk(c);
    };
    walk(parsed.ast);
}

/** P4B-09 — an approval value: 'auto' | 'operator' | {auto_with_veto: s>0}. */
function fn_checkApproval(value: unknown, path: string, err: Sink): void {
    if (typeof value === 'string') {
        if (!APPROVAL_NAMES.has(value)) {
            err(path, `approval must be one of ${[...APPROVAL_NAMES].join('|')} or {auto_with_veto: seconds}`);
        }
        return;
    }
    if (!fn_isObject(value) || !fn_isNum(value.auto_with_veto) || (value.auto_with_veto as number) <= 0) {
        err(path, `approval must be one of ${[...APPROVAL_NAMES].join('|')} or {auto_with_veto: seconds > 0}`);
    }
}

/** true when an approval value means "no operator gate". */
function fn_approvalIsAuto(value: unknown): boolean {
    return value === 'auto';
}

/** params: literal constants only (number | string | boolean). */
function fn_validateParams(params: unknown, path: string, err: Sink): void {
    if (!fn_isObject(params)) {
        err(path, 'params must be an object of literal constants');
        return;
    }
    for (const k of Object.keys(params)) {
        const v = params[k];
        if (path === 'params' && k === 'airframe') {
            // P5-05 — op-level reserved key: {role: AirframeOverride}.
            fn_validateAirframeOverrides(v, fn_join(path, k), err);
            continue;
        }
        if (path === 'params' && k === 'surfaces') {
            // MP-0522 — op-level reserved key: {name: polygon}.
            fn_validateSurfaces(v, fn_join(path, k), err);
            continue;
        }
        if (!(fn_isNum(v) || typeof v === 'string' || typeof v === 'boolean')) {
            err(fn_join(path, k), `param '${k}' must be a number, string or boolean literal`);
        }
    }
}

/**
 * MP-0522 — validate `op.params.surfaces` (op-level only): an object
 * {name: polygon} of named polygon surfaces. Each polygon follows the
 * op.area vertex rules (3..200 [lat,lng] points, convex, at most 20 km
 * across) — geoContains is a convex-ring test, so a concave or oversized
 * ring would silently mis-answer on the vehicle. The map rides the
 * package verbatim and lands in self.world.surfaces for
 * surface_contains(name, point).
 */
function fn_validateSurfaces(v: unknown, path: string, err: Sink): void {
    if (!fn_isObject(v)) {
        err(path, 'params.surfaces must be an object {name: polygon}');
        return;
    }
    for (const name of Object.keys(v)) {
        const spath = fn_join(path, name);
        if (!RE_ID.test(name)) {
            err(spath, `surface name '${name}' must match ${RE_ID.source}`);
            continue;
        }
        const poly = v[name];
        if (!Array.isArray(poly) || poly.length < 3 || poly.length > 200) {
            err(spath, `surface '${name}' must be a polygon of 3..200 [lat,lng] points`);
            continue;
        }
        let ptsOk = true;
        for (let i = 0; i < poly.length; ++i) {
            if (!fn_isLatLngPt(poly[i])) {
                err(`${spath}[${i}]`, 'a surface point must be [lat,lng] in range');
                ptsOk = false;
            }
        }
        if (!ptsOk) continue;
        const ring = poly as LatLng[];
        if (!fn_isConvex(ring)) {
            err(spath, `surface '${name}' must be a convex polygon — surface_contains uses a convex-ring test`);
        } else if (fn_spanM(fn_polyToEnu(ring).pts) > GEO_MAX_REGION_M) {
            err(spath, `surface '${name}' must be at most 20 km across`);
        }
    }
}

/** P5-05 — the airframe override fields accepted in op.params.airframe.<role>. */
const AIRFRAME_OVERRIDE_FIELDS: ReadonlySet<string> = new Set([
    'cls', 'cruise_mps', 'climb_mps', 'sink_mps', 'max_mps',
    'endurance_s', 'reserve_pct', 'hover_factor',
]);
const AIRFRAME_CLASSES: ReadonlySet<string> = new Set(['copter', 'plane', 'rover', 'static']);

/**
 * P5-05 — validate `op.params.airframe` (op-level only): an object
 * {role: {field: value}} of partial airframe profiles — a typo'd field
 * would silently drop an endurance assumption, so unknown fields error.
 */
function fn_validateAirframeOverrides(v: unknown, path: string, err: Sink): void {
    if (!fn_isObject(v)) {
        err(path, 'params.airframe must be an object {role: {field: value}}');
        return;
    }
    for (const role of Object.keys(v)) {
        const o = v[role];
        if (!fn_isObject(o)) {
            err(fn_join(path, role), 'airframe override must be an object {field: value}');
            continue;
        }
        for (const f of Object.keys(o)) {
            const val = o[f];
            if (!AIRFRAME_OVERRIDE_FIELDS.has(f)) {
                err(fn_join(fn_join(path, role), f), `unknown airframe field '${f}'`);
                continue;
            }
            if (f === 'cls') {
                if (typeof val !== 'string' || !AIRFRAME_CLASSES.has(val)) {
                    err(fn_join(fn_join(path, role), f),
                        `airframe cls must be one of ${[...AIRFRAME_CLASSES].join('|')}`);
                }
                continue;
            }
            if (!fn_isNum(val) || val <= 0) {
                err(fn_join(fn_join(path, role), f), `airframe field '${f}' must be a number > 0`);
                continue;
            }
            if (f === 'reserve_pct' && val >= 1) {
                err(fn_join(fn_join(path, role), f), 'airframe reserve_pct must be in [0,1)');
            }
        }
    }
}

function fn_validateRadius(step: Record<string, unknown>, path: string, err: Sink): void {
    if (step.radius !== undefined && (!fn_isNum(step.radius) || step.radius <= 0)) {
        err(`${path}.radius`, 'radius must be a number > 0 (metres)');
    }
}

function fn_validatePos(pos: unknown, path: string, err: Sink): void {
    if (!Array.isArray(pos) || (pos.length !== 2 && pos.length !== 3)) {
        err(path, 'pos must be [lat,lng] or [lat,lng,alt]');
        return;
    }
    if (!fn_isNum(pos[0]) || pos[0] < -90 || pos[0] > 90) {
        err(`${path}[0]`, `lat ${JSON.stringify(pos[0])} out of range [-90,90]`);
    }
    if (!fn_isNum(pos[1]) || pos[1] < -180 || pos[1] > 180) {
        err(`${path}[1]`, `lng ${JSON.stringify(pos[1])} out of range [-180,180]`);
    }
    if (pos.length === 3 && !fn_isNum(pos[2])) {
        err(`${path}[2]`, 'alt must be a number (metres)');
    }
}

/* ------------------------------------------------------------------ *
 *  MP-0298 — '@name' place references                                   *
 * ------------------------------------------------------------------ */

type PlaceMap = ReadonlyMap<string, { type: string; bound: boolean; pos3: boolean; alt?: number }>;

/** Which place kinds a '@name' slot accepts (strict — no coercions). */
const PLACE_SLOT_POINT: readonly string[] = ['point'];
const PLACE_SLOT_POLY: readonly string[] = ['polygon'];
const PLACE_SLOT_LINE: readonly string[] = ['polyline', 'route'];
const PLACE_SLOT_FENCE: readonly string[] = ['polygon', 'circle', 'polyline', 'route'];

/**
 * A '@name' place-reference check for a geometry slot. Returns true when
 * `v` was handled as a place ref (valid or not — the caller skips its
 * inline geometry check); false when `v` is not a ref and the caller
 * runs its normal check. Diagnostics: a malformed '@' literal
 * (E_PLACE_REF), an undeclared name (E_PLACE_UNKNOWN), a declared kind
 * the slot does not accept (E_PLACE_TYPE), and a declared-but-unbound
 * place — placeholder set or geometry absent (E_PLACE_UNBOUND).
 *
 * D-0016: the unbound condition is a WARNING here, not an error — the
 * declarations-only op (refs, geometry bound later from a site file /
 * the places panel) is the normal AUTHORED state and must load into the
 * store, which only holds valid documents. The safety chain stays
 * closed: the resolve pass refuses unbound refs as ERRORS at compile
 * (E_PLACE_UNBOUND, places/resolve.ts) and the D4a PLC-001 verifier
 * error blocks deploy while any place is unbound.
 */
function fn_checkPlaceSlot(v: unknown, path: string, accepts: readonly string[],
    slotLabel: string, places: PlaceMap | undefined, err: Sink, warn: Sink): boolean {
    if (typeof v !== 'string' || !v.startsWith('@')) return false;
    if (!RE_PLACE_REF.test(v)) {
        err(path, `place ref '${v}' must match ${RE_PLACE_REF.source} (E_PLACE_REF)`);
        return true;
    }
    const decl = places?.get(v.slice(1));
    if (decl === undefined) {
        err(path, `place ref '${v}' has no declaration in op.places (E_PLACE_UNKNOWN)`);
        return true;
    }
    if (!accepts.includes(decl.type)) {
        err(path, `place '${v}' is a ${decl.type} — ${slotLabel} accepts ${accepts.join('|')} (E_PLACE_TYPE)`);
        return true;
    }
    if (!decl.bound) {
        warn(path, `place '${v}' is unbound — no confirmed geometry yet (placeholder or no geometry); bind it from a site file (E_PLACE_UNBOUND)`);
        return true;
    }
    return true;
}

/** A declaration's `pos` value: [lat,lng] or [lat,lng,alt] in range (no emission). */
function fn_isPlacePos(v: unknown): boolean {
    return Array.isArray(v) && (v.length === 2 || v.length === 3)
        && fn_isNum(v[0]) && v[0] >= -90 && v[0] <= 90
        && fn_isNum(v[1]) && v[1] >= -180 && v[1] <= 180
        && (v.length === 2 || fn_isNum(v[2]));
}

/**
 * The geometry-bearing key set of a place kind: {required-present
 * count → bound} — a declaration is bound when every key its kind needs
 * is present and well-formed and `placeholder` is not set.
 */
function fn_placeDeclBound(decl: Record<string, unknown>, kind: string,
    path: string, err: Sink, warn: Sink): { bound: boolean; pos3: boolean; alt?: number } {
    const warnForeign = (keys: readonly string[]): void => {
        for (const k of keys) {
            if (decl[k] !== undefined) {
                warn(`${path}.${k}`, `'${k}' on a ${kind} place is ignored`);
            }
        }
    };
    switch (kind) {
        case 'point': {
            warnForeign(['center', 'radius_m', 'points']);
            if (decl.pos === undefined) return { bound: false, pos3: false };
            if (!fn_isPlacePos(decl.pos)) {
                err(`${path}.pos`, 'a point place needs pos [lat,lng(,alt)] in range (E_PLACE_DECL)');
                return { bound: false, pos3: false };
            }
            return {
                bound: true,
                pos3: (decl.pos as unknown[]).length === 3,
                alt: (decl.pos as unknown[]).length === 3 ? (decl.pos as number[])[2] : undefined,
            };
        }
        case 'circle': {
            warnForeign(['pos', 'points']);
            let ok = true;
            if (decl.center === undefined) return { bound: false, pos3: false };
            if (!fn_isLatLngPt(decl.center)) {
                err(`${path}.center`, 'a circle place needs center [lat,lng] (E_PLACE_DECL)');
                ok = false;
            }
            if (!fn_isNum(decl.radius_m) || decl.radius_m <= 0) {
                err(`${path}.radius_m`, 'a circle place needs radius_m > 0 (metres) (E_PLACE_DECL)');
                ok = false;
            }
            return { bound: ok, pos3: false };
        }
        case 'polygon':
        case 'polyline':
        case 'route': {
            warnForeign(['pos', 'center', 'radius_m']);
            const minPts = kind === 'polygon' ? 3 : 2;
            if (decl.points === undefined) return { bound: false, pos3: false };
            if (!Array.isArray(decl.points) || decl.points.length < minPts
                || !decl.points.every(fn_isLatLngPt)) {
                err(`${path}.points`, `a ${kind} place needs points [[lat,lng],…] with >= ${minPts} in-range vertices (E_PLACE_DECL)`);
                return { bound: false, pos3: false };
            }
            return { bound: true, pos3: false };
        }
        default:
            return { bound: false, pos3: false };
    }
}

/* ------------------------------------------------------------------ *
 *  Event-name classification                                           *
 * ------------------------------------------------------------------ */

interface EventCtx {
    declared: ReadonlySet<string>;
    /**
     * P4F-01 — declared events that are FACTS (sticky): persist:'run' or
     * a `target` detection. max_age_s terms may only reference these.
     */
    sticky: ReadonlySet<string>;
    /**
     * P4A-02 — the operation's declared role names and each role's maximum
     * bound count (the int, or count.max of {min,max}); gate conditions
     * {event, from, n} resolve against them.
     */
    roles: ReadonlySet<string>;
    roleMax: Record<string, number>;
    /**
     * Capability namespaces listed in the enclosing role's `requires`
     * (TASK-05); undefined when the role itself is not declared.
     */
    roleRequires?: ReadonlySet<string>;
    /** capability registry action/namespace checks resolve against (TASK-P3-04). */
    registry: CapRegistry;
    /**
     * P4B-01 — event names that carry a target: sys.target_*, declared
     * events whose payload names `tgt`, and detection events (target
     * declarations). A `target` expression root and once_per:'target'
     * need one of these as the trigger.
     */
    targetEvents: ReadonlySet<string>;
    /**
     * MP-0217 — the operation's declared target classes (events with a
     * `target` declaration): the set a track step's `target` selector
     * resolves against.
     */
    targetClasses: ReadonlySet<string>;
    /** P4B-01 — the operation declares its search `area` (allocate 'op.area' check). */
    hasArea: boolean;
    /**
     * DE-0001/D-0016 — op.area is a declared-but-unbound '@name' place
     * ref: 'op.area' dependents (allocate region/clip, launch.area) warn
     * like every unbound-ref check instead of erroring — the resolve
     * pass still refuses at compile if it stays unbound.
     */
    areaPendingBind?: boolean;
    /** P4B-09 — seconds before a pending approval is denied (params.approval_timeout_s, default 120). */
    approvalTimeoutS: number;
    /**
     * MP-0298 — declared places (name → {type, bound, pos3, alt}) the '@name'
     * slots resolve against. bound = confirmed geometry present and
     * placeholder unset; pos3 = a point declaration's pos carries alt and
     * alt is that value (the wp/loiter/guided needs-alt check applies
     * through the ref — MP-0404 adds the >0 half).
     */
    places?: ReadonlyMap<string, { type: string; bound: boolean; pos3: boolean; alt?: number }>;
}

/**
 * P4A-02 — the shared wait-event check for gate conditions, branch
 * if_event, phase enter_on and end.on: declared, reserved or v1.<int>;
 * an unknown reserved name warns instead of erroring.
 */
function fn_checkWaitEventName(name: unknown, path: string, ctx: EventCtx, err: Sink, warn: Sink): void {
    if (typeof name !== 'string' || name.length === 0) {
        err(path, 'must be a non-empty event name');
        return;
    }
    if (!fn_isWaitEvent(name, ctx)) {
        err(path, `undeclared event '${name}' — add it to events or use a reserved name (op.*, sys.*, v1.<int>)`);
    } else if (RE_RESERVED_EVENT.test(name) && !KNOWN_RESERVED_EVENTS.has(name)) {
        warn(path, `'${name}' is not a known system event — it will never fire on this system version (check spelling)`);
    }
}

/** gate.event / branch.if_event: declared, reserved (op.*, sys.*), or v1.<int>. */
function fn_isWaitEvent(name: string, ctx: EventCtx): boolean {
    return ctx.declared.has(name) || RE_V1_EVENT.test(name) || RE_RESERVED_EVENT.test(name);
}

/** emit names: declared, or v1.<int> only (op.x / sys.x are emitted by the system). */
function fn_isEmitEvent(name: string, ctx: EventCtx): boolean {
    return ctx.declared.has(name) || RE_V1_EVENT.test(name);
}

/** trigger names: 'manual', declared, reserved, or v1.<int>. */
function fn_isTriggerEvent(name: string, ctx: EventCtx): boolean {
    return name === MANUAL || fn_isWaitEvent(name, ctx);
}

/* ------------------------------------------------------------------ *
 *  P4F-01 — facts (sticky events) and max_age_s                        *
 * ------------------------------------------------------------------ */

/**
 * Conservative declared-payload size estimate in bytes (X4 bound, 2 KB):
 * the JSON overhead of each key plus a worst-case value size per declared
 * payloadType. Strings are capped at 128 B for the estimate — the bus
 * still rejects an oversized actual payload (P4F-02/03).
 */
function fn_estPayloadBytes(payload: Record<string, unknown>): number {
    const VALUE_BYTES: Record<string, number> = { geo: 48, number: 24, boolean: 8, string: 128 };
    let bytes = 2;
    for (const k of Object.keys(payload)) {
        const t = payload[k];
        bytes += k.length + 4 + (typeof t === 'string' ? (VALUE_BYTES[t] ?? 128) : 128);
    }
    return bytes;
}

/**
 * P4F-01 — the shared max_age_s check for gate.max_age_s, branch
 * .max_age_s and cond-term max_age_s: an integer 1..86400 that may only
 * qualify a sticky event (a fact) — a TTL event is already bounded by
 * its TTL (E_MAXAGE_NOT_STICKY).
 */
function fn_checkMaxAgeS(value: unknown, event: unknown, path: string, ctx: EventCtx, err: Sink): void {
    if (!fn_isInt(value) || value < 1 || value > 86400) {
        err(path, 'max_age_s must be an integer in 1..86400 (seconds since the fact was received on this unit)');
        return;
    }
    if (typeof event === 'string' && !ctx.sticky.has(event)) {
        err(path, `max_age_s on '${event}' — the event is not a fact; max_age_s applies to sticky events only (persist:'run' or a target declaration) (E_MAXAGE_NOT_STICKY)`);
    }
}

/**
 * P4F-01 — true when the mission can run again inside its library:
 * end 'repeat' or a branch cycle (then/else edges, 'standby' excluded).
 * Emitting a fact from such a mission warns (W_STICKY_LOOP) — every emit
 * is a new fact and the store is bounded.
 */
function fn_missionRepeats(mission: Record<string, unknown>, missionId: string, roleMissions: Record<string, unknown>): boolean {
    if (mission.end === 'repeat') return true;
    const edges = new Map<string, Set<string>>();
    for (const mid of Object.keys(roleMissions)) {
        const m = roleMissions[mid];
        const targets = new Set<string>();
        if (fn_isObject(m) && Array.isArray(m.steps)) {
            for (const s of m.steps as unknown[]) {
                if (!fn_isObject(s) || !fn_isObject(s.branch)) continue;
                for (const key of ['then', 'else'] as const) {
                    const t: unknown = s.branch[key];
                    if (typeof t === 'string' && t !== STANDBY && roleMissions[t] !== undefined) {
                        targets.add(t);
                    }
                }
            }
        }
        edges.set(mid, targets);
    }
    // DFS: is missionId reachable from itself?
    const seen = new Set<string>();
    const stack = [...(edges.get(missionId) ?? [])];
    while (stack.length > 0) {
        const cur = stack.pop() as string;
        if (cur === missionId) return true;
        if (seen.has(cur)) continue;
        seen.add(cur);
        for (const nxt of edges.get(cur) ?? []) stack.push(nxt);
    }
    return false;
}

/* ------------------------------------------------------------------ *
 *  Steps                                                               *
 * ------------------------------------------------------------------ */

interface StepCtx extends EventCtx {
    /** step ids seen so far in this mission (uniqueness). */
    stepIds: Set<string>;
    /** ids of gate/branch steps seen so far (emit payload_from '<step id>'). */
    gateBranchIds: Set<string>;
    /** mission ids of the role library this step belongs to (branch targets). */
    missionIds: ReadonlySet<string>;
    /** id of the mission being validated (self-branch warning). */
    missionId: string;
    /** true when the mission has no nav/set step — a SU-01 sensor mission. */
    sensor: boolean;
    /** normalized trigger name of the enclosing mission ('manual', 'op.start', an event name, or '' when invalid). */
    missionTrigger: string;
    /** mission ids some branch in this library jumps to (payload_from 'trigger'). */
    branchTargets: ReadonlySet<string>;
    /** index of this step inside steps[]. */
    index: number;
    /** steps.length. */
    count: number;
    /**
     * True when the vehicle has a known position at this point of the
     * mission: after a positioned nav step (takeoff counts) or a gate with
     * an explicit pos. False at mission start and after rtl. A gate/branch
     * without its own pos needs it (TASK-04 "has no position").
     */
    hasPos: boolean;
    /**
     * P4F-01 — true when this mission can run again (end 'repeat' or a
     * branch cycle): a sticky emit inside warns (W_STICKY_LOOP).
     */
    repeats: boolean;
    /**
     * P4B-01 — when set, `with` objects of this mission's do steps may
     * carry "${…}" values checked against these roots (sensor missions
     * on an event trigger). Absent = expressions are not allowed.
     */
    exprRoots?: ReadonlySet<string>;
}

/**
 * The shared `{do, with?}` check for nav actions, sensor `do` steps,
 * `on_exit` entries (SU-01) and template each_point actions (P4B-01):
 * the name is a capability action id checked against the registry.
 * When `p_exprRoots` is set, `with` values may be "${…}" expressions —
 * parsed and root-checked here, exempt from advert type checks (typed at
 * instantiation) but still checked as unknown/required params.
 */
function fn_checkCapDo(p_do: unknown, p_with: unknown, path: string, ctx: EventCtx, err: Sink, warn: Sink,
    p_exprRoots?: ReadonlySet<string>): void {
    const action = (typeof p_do === 'string' && RE_EVENT.test(p_do))
        ? ctx.registry.action(p_do) : undefined;
    if (fn_isInputRef(p_do)) {
        // MP-0419 (D-0031) — an output-role '$input.' ref binds a concrete
        // '<ns>.<key>' action at deploy; the resolved literal is checked
        // when the resolved op compiles. The ref's declared/kind checks
        // run in the input-site pass (INP-*).
    } else if (typeof p_do !== 'string' || !RE_EVENT.test(p_do)) {
        err(`${path}.do`, `action id '${JSON.stringify(p_do)}' must match ${RE_EVENT.source} (capability namespace, e.g. camera.capture)`);
    } else if (action === undefined) {
        err(`${path}.do`, ctx.registry.source === 'unit'
            ? `unknown action '${p_do}' on unit ${ctx.registry.unit ?? 'unit'}`
            : `unknown action '${p_do}' (Phase 1 stub)`);
    } else if (action.src === 'unit_keyed') {
        warn(`${path}.do`, `action '${p_do}' is not in the catalog — the bound unit's advert checks it at deploy`);
    } else if (ctx.roleRequires !== undefined && !ctx.roleRequires.has(p_do.split('.')[0])) {
        warn(`${path}.do`, `action '${p_do}' uses capability '${p_do.split('.')[0]}' — the role does not list it in requires`);
    }
    if (p_with !== undefined && !fn_isObject(p_with)) {
        err(`${path}.with`, "'with' must be an object");
    } else {
        // P4B-01 — parse/root-check each "${…}" value (fields that were
        // not whitelisted already errored in the expression scan)
        if (fn_isObject(p_with)) {
            for (const k of Object.keys(p_with)) {
                const v = p_with[k];
                // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                if (typeof v === 'string' && v.includes('${')) {
                    if (p_exprRoots === undefined) continue;   // Phase-1 error already reported
                    fn_checkExprValue(v, `${path}.with.${k}`, p_exprRoots, err);
                }
            }
        }
        if (action !== undefined && ctx.registry.source === 'unit' && action.src !== 'bridge') {
            // typed advert: check `with` params (bridge/stub entries stay untyped)
            const chk = p_exprRoots === undefined
                ? fn_checkParams(action, p_with)
                : fn_checkParamsExpr(action, p_with);
            for (const e of chk.errors) {
                // MP-0334 — a '$input.<name>' ref is a bind-time
                // placeholder: it counts as present but skips the
                // type/min/max check (the bound value resolves before
                // compile); 'unknown param' still stands
                if (fn_isObject(p_with) && typeof p_with[e.path] === 'string'
                    && /^\$input\./.test(p_with[e.path] as string)
                    && e.message !== 'unknown param') continue;
                err(`${path}.with.${e.path}`, e.message);
            }
        }
    }
}

function fn_validateActions(step: Record<string, unknown>, nav: string | null, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    const actions = step.actions;
    if (actions === undefined) return;
    if (nav === null) {
        err(`${path}.actions`, 'actions are allowed on nav steps only');
        return;
    }
    if (!Array.isArray(actions)) {
        err(`${path}.actions`, 'actions must be an array');
        return;
    }
    const reachedUnreliable = nav === 'rtl' || (nav === 'loiter' && step.unlim === true);
    for (let i = 0; i < actions.length; ++i) {
        const a = actions[i];
        const apath = `${path}.actions[${i}]`;
        if (!fn_isObject(a)) {
            err(apath, 'action must be an object {on, do, with?}');
            continue;
        }
        fn_warnUnknownKeys(a, ACTION_KEYS, apath, warn);
        if (typeof a.on !== 'string' || !ACTION_ON.has(a.on)) {
            err(`${apath}.on`, `actions[].on must be one of ${[...ACTION_ON].join('|')}`);
        } else if (a.on === 'reached' && reachedUnreliable) {
            err(`${apath}.on`, `'reached' is never reliable on ${nav}${nav === 'loiter' ? ' with unlim:true' : ''}`);
        }
        fn_checkCapDo(a.do, a.with, apath, ctx, err, warn);
        if (a.precheck !== undefined) {
            err(`${apath}.precheck`, 'precheck applies to template each_point actions only — static actions already know their activation context');
        }
        // P4B-09 — a gated action needs a timed hold to wait out its
        // approval on: a nav:'loiter' step with `time`.
        if (a.approval !== undefined) {
            fn_checkApproval(a.approval, `${apath}.approval`, err);
            if (a.approval !== 'auto' && !(nav === 'loiter' && step.time !== undefined)) {
                err(`${apath}.approval`, `an action with approval ≠ 'auto' must be anchored on a hold item — put it on a nav:'loiter' step with 'time'`);
            }
        }
    }
}

function fn_validateNavStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    const nav = step.nav;
    if (typeof nav !== 'string' || !NAV_KINDS.has(nav)) {
        err(`${path}.nav`, `nav must be one of ${[...NAV_KINDS].join('|')}`);
        return;
    }
    const navName = nav as string;
    switch (navName) {
        case 'takeoff':
            if (!fn_isNum(step.alt) || step.alt <= 0) {
                err(`${path}.alt`, "nav:'takeoff' requires alt (number > 0, metres)");
            }
            break;
        case 'wp':
        case 'guided':
            if (step.pos === undefined) {
                err(`${path}.pos`, `nav:'${navName}' requires pos [lat,lng(,alt)]`);
            }
            break;
        case 'loiter': {
            if (step.pos === undefined) {
                err(`${path}.pos`, "nav:'loiter' requires pos [lat,lng(,alt)]");
            }
            const variants = ['time', 'turns', 'unlim'].filter((k) => step[k] !== undefined);
            if (variants.length !== 1) {
                err(path, "nav:'loiter' requires exactly one of time | turns | unlim");
            }
            if (step.time !== undefined && (!fn_isNum(step.time) || step.time <= 0)) {
                err(`${path}.time`, 'time must be a number > 0 (seconds)');
            }
            if (step.turns !== undefined && (!fn_isInt(step.turns) || step.turns < 1)) {
                err(`${path}.turns`, 'turns must be an integer >= 1');
            }
            if (step.unlim !== undefined && step.unlim !== true) {
                err(`${path}.unlim`, 'unlim must be true when present');
            }
            break;
        }
    }
    if (step.pos !== undefined) {
        const refOk = fn_checkPlaceSlot(step.pos, `${path}.pos`, PLACE_SLOT_POINT,
            `nav:'${navName}' pos`, ctx.places, err, warn);
        if (refOk) {
            // the ref parsed — the wp/loiter/guided needs-alt rule applies
            // through it to a bound declaration's pos
            const decl = ctx.places?.get((step.pos as string).slice(1));
            if (NAV_NEEDS_ALT.has(navName) && decl?.bound) {
                if (decl.pos3 !== true) {
                    err(`${path}.pos`, `nav:'${navName}' requires pos [lat,lng,alt] — place '${step.pos}' has no alt`);
                } else if (!(decl.alt !== undefined && decl.alt > 0)) {
                    // MP-0404 — [lat,lng,0] is a ground pick, not a flight
                    // altitude; the step would fly at ground level
                    err(`${path}.pos`, `nav:'${navName}' requires pos [lat,lng,alt] — place '${step.pos}' is at altitude ${decl.alt} m — set the place's altitude above 0`);
                }
            }
        } else {
            fn_validatePos(step.pos, `${path}.pos`, err);
            if (NAV_NEEDS_ALT.has(navName) && Array.isArray(step.pos) && step.pos.length !== 3) {
                err(`${path}.pos`, `nav:'${navName}' requires pos [lat,lng,alt] — alt is not optional here`);
            }
        }
    }
    fn_validateRadius(step, path, err);
    ctx.hasPos = NAV_POSITIONED.has(navName);
    if (step.frame !== undefined && (typeof step.frame !== 'string' || !FRAME_KINDS.has(step.frame))) {
        err(`${path}.frame`, `frame must be one of ${[...FRAME_KINDS].join('|')}`);
    }
    if (step.accept_radius !== undefined && (!fn_isNum(step.accept_radius) || step.accept_radius <= 0)) {
        err(`${path}.accept_radius`, 'accept_radius must be a number > 0 (metres)');
    }
    fn_validateActions(step, navName, path, ctx, err, warn);
}

function fn_validateSetStep(step: Record<string, unknown>, path: string, steps: unknown[], ctx: StepCtx, err: Sink): void {
    const set = step.set;
    // P4B-03A — cam_trigg is produced by pattern expansion only; naming it
    // explicitly beats the generic enum error.
    if (set === 'cam_trigg') {
        err(`${path}.set`, `set 'cam_trigg' is internal — it is produced by pattern expansion, do not author it`);
        return;
    }
    if (typeof set !== 'string' || !SET_KINDS.has(set)) {
        err(`${path}.set`, `set must be one of ${[...SET_KINDS].join('|')}`);
        return;
    }
    if (set === 'speed' && (!fn_isNum(step.speed) || step.speed <= 0)) {
        err(`${path}.speed`, "set:'speed' requires speed (number > 0, m/s)");
    }
    if (set === 'yaw') {
        if (!fn_isNum(step.deg)) {
            err(`${path}.deg`, "set:'yaw' requires deg (number)");
        }
        if (step.rate !== undefined && !fn_isNum(step.rate)) {
            err(`${path}.rate`, 'rate must be a number (deg/s; 0 = firmware default)');
        }
    }
    // DO items are emitted with the next nav item — without a following
    // positioned nav step the set has no leg to apply to.
    let anchored = false;
    for (let j = ctx.index + 1; j < steps.length; ++j) {
        const later = steps[j];
        if (fn_isObject(later) && typeof later.nav === 'string' && NAV_POSITIONED.has(later.nav)) {
            anchored = true;
            break;
        }
    }
    if (!anchored) {
        err(`${path}.set`, `set step '${step.id}' has no following positioned nav step — it applies to the next nav leg`);
    }
}

/**
 * P4A-02 — an all_of/any_of condition list: event terms only — an event
 * name, or {event, from, n} = "the event received from n distinct bound
 * vehicles of that role" ('all' = every vehicle bound at deploy). No
 * nested all_of/any_of/time_at/arrive_at in Phase 4A.
 */
function fn_validateCondList(list: unknown, kind: 'all_of' | 'any_of', path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    if (!Array.isArray(list) || list.length === 0) {
        err(path, `gate.${kind} must be a non-empty array of conditions`);
        return;
    }
    for (let i = 0; i < list.length; ++i) {
        const c = list[i];
        const cpath = `${path}[${i}]`;
        if (typeof c === 'string') {
            fn_checkWaitEventName(c, cpath, ctx, err, warn);
            continue;
        }
        if (!fn_isObject(c)) {
            err(cpath, `a ${kind} condition must be an event name or {event, from, n}`);
            continue;
        }
        fn_warnUnknownKeys(c, COND_TERM_KEYS, cpath, warn);
        for (const k of GATE_FORMS) {
            if (k !== 'event' && c[k] !== undefined) {
                err(`${cpath}.${k}`, `nested '${k}' is not allowed in Phase 4A conditions`);
            }
        }
        fn_checkWaitEventName(c.event, `${cpath}.event`, ctx, err, warn);
        if (c.max_age_s !== undefined) {
            fn_checkMaxAgeS(c.max_age_s, c.event, `${cpath}.max_age_s`, ctx, err);
        }
        const from = c.from;
        const n = c.n;
        if (from === undefined && n !== undefined) {
            err(`${cpath}.n`, "'n' needs 'from' — name the role the count applies to");
        } else if (from !== undefined) {
            if (typeof from !== 'string' || !ctx.roles.has(from)) {
                err(`${cpath}.from`, `from '${JSON.stringify(from)}' is not a declared role`);
            }
            if (n === undefined) {
                err(`${cpath}.n`, `'from' needs n — an integer >= 1 or "all"`);
            } else if (n !== 'all') {
                if (!fn_isInt(n) || n < 1) {
                    err(`${cpath}.n`, 'n must be an integer >= 1 or "all"');
                } else {
                    const max = typeof from === 'string' ? ctx.roleMax[from] : undefined;
                    if (max !== undefined && n > max) {
                        err(`${cpath}.n`, `n ${n} exceeds role '${from}' max count ${max}`);
                    }
                }
            }
        }
    }
}

/**
 * P4A-02 — a time_at/arrive_at spec: exactly one of after_start_s
 * (seconds after this unit's run start, monotonic) | at_ms (absolute
 * fleet time ms, CLOCK.md). The gate's backstop timer starts when the
 * unit ARRIVES at the gate — not at run start — so a timeout smaller
 * than after_start_s would fire first (warning).
 */
function fn_validateTimeGate(spec: unknown, kind: 'time_at' | 'arrive_at', path: string, step: Record<string, unknown>, stepPath: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    if (!fn_isObject(spec)) {
        err(path, `gate.${kind} must be an object {after_start_s | at_ms}`);
        return;
    }
    fn_warnUnknownKeys(spec, TIME_GATE_KEYS, path, warn);
    const forms = ['after_start_s', 'at_ms'].filter((k) => spec[k] !== undefined);
    if (forms.length !== 1) {
        err(path, `gate.${kind} needs exactly one of after_start_s | at_ms (found ${forms.length === 0 ? 'none' : forms.join('+')})`);
    }
    if (spec.after_start_s !== undefined) {
        if (!fn_isNum(spec.after_start_s) || spec.after_start_s <= 0) {
            err(`${path}.after_start_s`, 'after_start_s must be a number > 0 (seconds after run start)');
        } else if (fn_isNum(step.timeout) && step.timeout > 0 && step.timeout < spec.after_start_s) {
            warn(`${stepPath}.timeout`, `timeout ${step.timeout}s is smaller than ${kind} after_start_s ${spec.after_start_s}s — the backstop fires first (its timer starts at arrival at the gate, not at run start)`);
        }
    }
    if (spec.at_ms !== undefined && (!fn_isInt(spec.at_ms) || spec.at_ms <= 0)) {
        err(`${path}.at_ms`, 'at_ms must be an integer > 0 (absolute fleet time ms — CLOCK.md)');
    }
    if (kind === 'arrive_at' && ctx.sensor) {
        err(path, 'arrive_at has no meaning in a sensor mission — there is no next positioned nav item');
    }
}

function fn_validateGateStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    const gate = step.gate;
    if (!fn_isObject(gate)) {
        err(`${path}.gate`, 'gate must be an object {event} | {all_of|any_of:[c…]} | {time_at|arrive_at:{…}}');
    } else {
        fn_warnUnknownKeys(gate, GATE_KEYS, `${path}.gate`, warn);
        // P4A-02 — exactly one gate form.
        const forms = GATE_FORMS.filter((k) => gate[k] !== undefined);
        if (forms.length !== 1) {
            err(`${path}.gate`, `gate needs exactly one of ${GATE_FORMS.join(' | ')} (found ${forms.length === 0 ? 'none' : forms.join('+')})`);
        } else if (forms[0] === 'all_of' || forms[0] === 'any_of') {
            fn_validateCondList(gate[forms[0]], forms[0], `${path}.gate.${forms[0]}`, ctx, err, warn);
        } else if (forms[0] === 'time_at' || forms[0] === 'arrive_at') {
            fn_validateTimeGate(gate[forms[0]], forms[0], `${path}.gate.${forms[0]}`, step, path, ctx, err, warn);
        } else {
            fn_checkWaitEventName(gate.event, `${path}.gate.event`, ctx, err, warn);
        }
        // P4F-01 — max_age_s bounds the fact age on the simple {event}
        // form; all_of/any_of take it per condition term instead.
        if (gate.max_age_s !== undefined) {
            if (forms[0] !== 'event') {
                err(`${path}.gate.max_age_s`, `max_age_s applies to the {event} gate form — put max_age_s on each condition term inside all_of/any_of`);
            } else {
                fn_checkMaxAgeS(gate.max_age_s, gate.event, `${path}.gate.max_age_s`, ctx, err);
            }
        }
        // TASK-P5-02 — 'operator' marks a deliberate operator checkpoint
        // (the LIV-002 finding is downgraded to info).
        if (gate.operator !== undefined && typeof gate.operator !== 'boolean') {
            err(`${path}.gate.operator`, 'gate.operator must be true|false');
        }
    }
    if (!fn_isNum(step.timeout) || step.timeout <= 0) {
        err(`${path}.timeout`, 'gate requires timeout (number > 0, seconds)');
    }
    if (typeof step.on_timeout !== 'string' || !GATE_ON_TIMEOUT.has(step.on_timeout)) {
        err(`${path}.on_timeout`, `gate requires on_timeout ∈ ${[...GATE_ON_TIMEOUT].join('|')}`);
    } else if (ctx.sensor) {
        // SU-01 — the sensor lane holds no FC item: continue or end the pass.
        if (step.on_timeout !== 'continue' && step.on_timeout !== 'end') {
            err(`${path}.on_timeout`, `gate '${step.id}' on_timeout '${step.on_timeout}' is not allowed in a sensor mission (use 'continue' or 'end')`);
        }
    } else if (step.on_timeout === 'end') {
        err(`${path}.on_timeout`, `gate on_timeout 'end' is for sensor missions only`);
    }
    if (ctx.sensor) {
        // no FC hold to place — but a stray pos/radius must still be well-formed
        if (step.pos !== undefined && !fn_checkPlaceSlot(step.pos, `${path}.pos`,
            PLACE_SLOT_POINT, 'gate pos', ctx.places, err, warn)) {
            fn_validatePos(step.pos, `${path}.pos`, err);
        }
        fn_validateRadius(step, path, err);
        return;
    }
    fn_validateHoldPos(step, 'gate', path, ctx, err, warn);
}

/**
 * Gate/branch hold position: an explicit pos, or the position of the
 * preceding positioned nav step (TASK-04). Without either the compiler
 * cannot place the hold — reject it here, statically.
 */
function fn_validateHoldPos(step: Record<string, unknown>, kind: string, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    if (step.pos !== undefined) {
        if (!fn_checkPlaceSlot(step.pos, `${path}.pos`, PLACE_SLOT_POINT,
            `${kind} hold pos`, ctx.places, err, warn)) {
            fn_validatePos(step.pos, `${path}.pos`, err);
        }
        ctx.hasPos = true;
    } else if (!ctx.hasPos) {
        err(`${path}.pos`, `${kind} '${step.id}' has no position — give it pos, or put a positioned nav step (not rtl) before it`);
    }
    fn_validateRadius(step, path, err);
}

function fn_validateEmitStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    const emit = step.emit;
    if (typeof emit !== 'string' || emit.length === 0) {
        err(`${path}.emit`, 'emit must be a non-empty event name');
        return;
    }
    if (!fn_isEmitEvent(emit, ctx)) {
        err(`${path}.emit`, `undeclared event '${emit}' — emit names must be declared in events or match v1.<int>`);
    }
    if (step.payload !== undefined && !fn_isObject(step.payload)) {
        err(`${path}.payload`, 'emit payload must be an object');
    }
    // P4F-01 — a fact re-emitted in a loop fills the bounded store.
    if (typeof emit === 'string' && ctx.sticky.has(emit) && ctx.repeats) {
        warn(`${path}.emit`, `sticky emit inside a repeating mission — every emit of '${emit}' is a new fact and the store is bounded (W_STICKY_LOOP)`);
    }
    if (step.payload_from !== undefined) {
        if (!ctx.sensor) {
            err(`${path}.payload_from`, 'payload_from is for sensor missions only');
        } else if (typeof step.payload_from !== 'string' || step.payload_from.length === 0) {
            err(`${path}.payload_from`, `payload_from must be '<step id>' or 'trigger'`);
        } else if (step.payload_from === 'trigger') {
            // The activation carries a payload only for event triggers and
            // branch activations — not manual/op.start (the supervisor
            // sends {} there, S8).
            const carries = ctx.missionTrigger !== MANUAL && ctx.missionTrigger !== 'op.start';
            if (!carries && !ctx.branchTargets.has(ctx.missionId)) {
                err(`${path}.payload_from`, `payload_from 'trigger' needs an event trigger or a branch that targets this mission`);
            } else if (!carries) {
                warn(`${path}.payload_from`, `payload_from 'trigger': activations by trigger '${ctx.missionTrigger}' carry no payload — the supervisor sends {}`);
            }
        } else if (!ctx.gateBranchIds.has(step.payload_from)) {
            err(`${path}.payload_from`, `payload_from '${step.payload_from}' must name an earlier gate or branch step of this mission`);
        }
    }
}

/**
 * SU-01 — a `do` step: a sensor-mission step kind that runs a capability
 * action ({do, with?, timeout?, on_error?}).
 */
function fn_validateDoStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    if (!ctx.sensor) {
        err(path, 'do steps are for sensor missions; use actions on a nav step');
        return;
    }
    // P4B-01 (B1) — a sensor step has no hold anchor, so a payload action's
    // approval could never gate it.
    if (typeof step.do === 'string' && step.do.split('.')[0] === 'payload') {
        err(`${path}.do`, `'${step.do}' is not allowed in a sensor mission — a sensor step has no hold anchor for the approval gate`);
    }
    fn_checkCapDo(step.do, step.with, path, ctx, err, warn, ctx.exprRoots);
    if (step.timeout !== undefined && (!fn_isNum(step.timeout) || step.timeout <= 0)) {
        err(`${path}.timeout`, 'do timeout must be a number > 0 (seconds; default 10)');
    }
    if (step.on_error !== undefined && (typeof step.on_error !== 'string' || !DO_ON_ERROR.has(step.on_error))) {
        err(`${path}.on_error`, `on_error must be one of ${[...DO_ON_ERROR].join('|')}`);
    }
}

/**
 * MP-0215 — a `perceive` step: a sensor-mission step kind that scopes the
 * unit's detector configuration ({perceive:{classes, min_conf, cam?},
 * timeout?, on_error?}). Shape only — the labels are checked against the
 * bound unit's perceive advert by the CAP-009 verify rule.
 */
function fn_validatePerceiveStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink): void {
    if (!ctx.sensor) {
        err(path, 'perceive steps are for sensor missions only');
        return;
    }
    const p = step.perceive;
    if (!fn_isObject(p)) {
        err(`${path}.perceive`, 'perceive must be an object {classes, min_conf, cam?}');
        return;
    }
    for (const k of Object.keys(p)) {
        if (!PERCEIVE_SPEC_KEYS.has(k)) {
            err(`${path}.perceive.${k}`, `unknown key '${k}' in perceive — allowed: ${[...PERCEIVE_SPEC_KEYS].join(', ')}`);
        }
    }
    if (!Array.isArray(p.classes) || p.classes.length === 0
        || p.classes.some((c) => typeof c !== 'string' || c.length === 0)) {
        err(`${path}.perceive.classes`, 'classes must be a non-empty array of detector label strings');
    }
    if (!fn_isNum(p.min_conf) || p.min_conf < 0 || p.min_conf > 1) {
        err(`${path}.perceive.min_conf`, 'min_conf must be a number in [0, 1]');
    }
    if (p.cam !== undefined && (typeof p.cam !== 'string' || p.cam.length === 0)) {
        err(`${path}.perceive.cam`, 'cam must be a cam_id string');
    }
    if (step.timeout !== undefined && (!fn_isNum(step.timeout) || step.timeout <= 0)) {
        err(`${path}.timeout`, 'perceive timeout must be a number > 0 (seconds; default 10)');
    }
    if (step.on_error !== undefined && (typeof step.on_error !== 'string' || !DO_ON_ERROR.has(step.on_error))) {
        err(`${path}.on_error`, `on_error must be one of ${[...DO_ON_ERROR].join('|')}`);
    }
}

/**
 * MP-0217 — a `track` step: a sensor-mission step kind that locks the
 * bound unit's de_tracker on a perceived track ({track:{target|trk|cls},
 * timeout?, on_error?}). `target` names a declared target class — the
 * step waits for a confirmed world-model target; `trk`/`cls` lock
 * directly. Shape only — the tracker advert check is CAP-001's.
 */
function fn_validateTrackStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink): void {
    if (!ctx.sensor) {
        err(path, 'track steps are for sensor missions only');
        return;
    }
    const t = step.track;
    if (!fn_isObject(t)) {
        err(`${path}.track`, 'track must be an object {target|trk|cls}');
        return;
    }
    for (const k of Object.keys(t)) {
        if (!TRACK_SPEC_KEYS.has(k)) {
            err(`${path}.track.${k}`, `unknown key '${k}' in track — allowed: ${[...TRACK_SPEC_KEYS].join(', ')}`);
        }
    }
    const sels = ['target', 'trk', 'cls'].filter((k) => t[k] !== undefined);
    if (sels.length !== 1) {
        err(`${path}.track`, `track needs exactly one of target|trk|cls (found ${sels.length === 0 ? 'none' : sels.join('+')})`);
    }
    if (t.target !== undefined) {
        if (typeof t.target !== 'string' || !RE_ID.test(t.target)) {
            err(`${path}.track.target`, `target must be a target class name matching ${RE_ID.source}`);
        } else if (!ctx.targetClasses.has(t.target)) {
            err(`${path}.track.target`, `unknown target '${t.target}' — no event declares it as a target class`);
        }
    }
    if (t.trk !== undefined && (!fn_isInt(t.trk) || t.trk < 1)) {
        err(`${path}.track.trk`, 'trk must be an integer >= 1');
    }
    if (t.cls !== undefined && (typeof t.cls !== 'string' || t.cls.length === 0)) {
        err(`${path}.track.cls`, 'cls must be a non-empty detector label string');
    }
    if (step.timeout !== undefined && (!fn_isNum(step.timeout) || step.timeout <= 0)) {
        err(`${path}.timeout`, 'track timeout must be a number > 0 (seconds; default 10)');
    }
    if (step.on_error !== undefined && (typeof step.on_error !== 'string' || !DO_ON_ERROR.has(step.on_error))) {
        err(`${path}.on_error`, `on_error must be one of ${[...DO_ON_ERROR].join('|')}`);
    }
}

/* ------------------------------------------------------------------ *
 *  P4B-03A — pattern steps                                             *
 * ------------------------------------------------------------------ */

/** one pattern vertex: exactly [lat,lng] with valid ranges. */
function fn_isPatternPoint(v: unknown): boolean {
    return Array.isArray(v) && v.length === 2
        && fn_isNum(v[0]) && v[0] >= -90 && v[0] <= 90
        && fn_isNum(v[1]) && v[1] >= -180 && v[1] <= 180;
}

/**
 * PAT-CORRIDOR-TURN — the widest offset lane must not fold back on any
 * segment: at an interior vertex with deflection delta the inside lane's
 * miter tip advances d_max·tan(delta/2) metres along each adjacent
 * segment (d_max = the outermost lane's offset); when the two ends of a
 * segment eat it entirely, the offset lanes self-intersect. Checked per
 * side — a Z (left-then-right) folds neither side alone.
 */
function fn_checkCorridorTurns(points: [number, number][], width: number, spacing: number, path: string, err: Sink): void {
    const proj = fn_project(points[0]);
    const enu = points.map(proj.toEnu);
    const n = enu.length;
    const laneCount = Math.floor(width / spacing) + 1;
    const dMax = ((laneCount - 1) / 2) * spacing;
    if (dMax <= 0) return; // the centre lane alone cannot fold
    interface Turn { left: boolean; advance: number }
    const turns: (Turn | null)[] = new Array<Turn | null>(n).fill(null);
    for (let i = 1; i < n - 1; ++i) {
        const dx1 = enu[i][0] - enu[i - 1][0];
        const dy1 = enu[i][1] - enu[i - 1][1];
        const dx2 = enu[i + 1][0] - enu[i][0];
        const dy2 = enu[i + 1][1] - enu[i][1];
        const l1 = Math.hypot(dx1, dy1);
        const l2 = Math.hypot(dx2, dy2);
        if (l1 < 1e-9 || l2 < 1e-9) continue;
        const cross = (dx1 * dy2 - dy1 * dx2) / (l1 * l2);
        const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
        const delta = Math.atan2(Math.abs(cross), dot); // 0..pi
        if (delta < 1e-6) continue;
        turns[i] = { left: cross > 0, advance: dMax * Math.tan(delta / 2) };
    }
    const reported = new Set<number>();
    for (let i = 0; i + 1 < n; ++i) {
        const segLen = Math.hypot(enu[i + 1][0] - enu[i][0], enu[i + 1][1] - enu[i][1]);
        if (segLen < 1e-9) {
            err(`${path}.path[${i + 1}]`, `corridor segment ${i} -> ${i + 1} is zero-length`);
            continue;
        }
        for (const side of [true, false]) { // true = left-offset lanes
            let advance = 0;
            let worstV = -1;
            let worstA = 0;
            for (const v of [i, i + 1]) {
                const t = turns[v];
                if (t !== null && t.left === side) {
                    advance += t.advance;
                    if (t.advance > worstA) {
                        worstA = t.advance;
                        worstV = v;
                    }
                }
            }
            if (advance >= segLen - 1e-9 && worstV >= 0 && !reported.has(worstV)) {
                reported.add(worstV);
                err(`${path}.path[${worstV}]`, `PAT-CORRIDOR-TURN at path[${worstV}]: the ${side ? 'left' : 'right'} offset lane folds — the turn is too sharp for width ${width} m`);
                break;
            }
        }
    }
}

function fn_checkPatternActions(actions: unknown, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    if (!Array.isArray(actions)) {
        err(path, 'actions must be an array');
        return;
    }
    for (let i = 0; i < actions.length; ++i) {
        const a = actions[i];
        const apath = `${path}[${i}]`;
        if (!fn_isObject(a)) {
            err(apath, 'action must be an object {on, do, with?}');
            continue;
        }
        fn_warnUnknownKeys(a, ACTION_KEYS, apath, warn);
        if (typeof a.on !== 'string' || !ACTION_ON.has(a.on)) {
            err(`${apath}.on`, `actions[].on must be one of ${[...ACTION_ON].join('|')}`);
        }
        fn_checkCapDo(a.do, a.with, apath, ctx, err, warn);
    }
}

/**
 * P4B-03A — a `pattern` step: a parametric survey/corridor/orbit/
 * expanding_square the compiler expands into nav/set steps. Flight
 * missions only (a pattern step makes its mission non-sensor, exactly
 * like a nav step; the static-binding check fires at compile).
 */
function fn_validatePatternStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    const pattern = step.pattern;
    if (typeof pattern !== 'string' || !PATTERN_KINDS.has(pattern)) {
        err(`${path}.pattern`, `pattern must be one of ${[...PATTERN_KINDS].join('|')}`);
        return;
    }
    const kind = pattern as string;
    if (ctx.sensor) {
        // unreachable today — the pattern itself makes the mission a
        // flight mission; belt for future step kinds.
        err(`${path}.pattern`, `pattern '${step.id}' is a flight step — it cannot appear in a sensor mission`);
        return;
    }

    // fields that are meaningful only on other kinds — never silently dropped
    for (const key of Object.keys(PATTERN_FIELD_KINDS)) {
        if (step[key] !== undefined && !PATTERN_FIELD_KINDS[key].includes(kind)) {
            warn(`${path}.${key}`, `'${key}' on pattern '${kind}' is ignored — it applies to ${PATTERN_FIELD_KINDS[key].join('|')}`);
        }
    }
    // fields of other step kinds are meaningless here
    for (const key of NON_PATTERN_STEP_KEYS) {
        if (step[key] !== undefined) {
            warn(`${path}.${key}`, `'${key}' on a pattern step is ignored`);
        }
    }
    // the P4B-03 corner option index selects a survey corner; a corridor
    // has no corners — 'nearest' is the only meaningful start there.
    if (kind === 'corridor' && typeof step.start === 'number') {
        warn(`${path}.start`, `a corner index applies to survey only — corridor uses 'nearest'`);
    }

    // common scalar fields
    if (!fn_isNum(step.alt) || step.alt <= 0) {
        err(`${path}.alt`, `pattern '${kind}' requires alt (number > 0, metres)`);
    }
    if (step.frame !== undefined && (typeof step.frame !== 'string' || !FRAME_KINDS.has(step.frame))) {
        err(`${path}.frame`, `frame must be one of ${[...FRAME_KINDS].join('|')}`);
    }
    if (step.accept_radius !== undefined && (!fn_isNum(step.accept_radius) || step.accept_radius <= 0)) {
        err(`${path}.accept_radius`, 'accept_radius must be a number > 0 (metres)');
    }
    if (step.speed !== undefined && (!fn_isNum(step.speed) || step.speed <= 0)) {
        err(`${path}.speed`, 'speed must be a number > 0 (m/s)');
    }
    if (step.heading !== undefined && !fn_isNum(step.heading)) {
        err(`${path}.heading`, 'heading must be a number (degrees)');
    }
    if (step.start !== undefined && step.start !== 'nearest'
        && !(fn_isInt(step.start) && step.start >= 0 && step.start <= 3)) {
        err(`${path}.start`, `start must be 'nearest' or a corner option index 0..3`);
    }
    for (const key of ['overshoot', 'inset'] as const) {
        if (step[key] !== undefined && (!fn_isNum(step[key]) || (step[key] as number) < 0)) {
            err(`${path}.${key}`, `${key} must be a number >= 0 (metres)`);
        }
    }

    // footprint (required fields; optional vfov_deg/front_overlap feed cam_trigger 'auto')
    let fp: Record<string, unknown> | undefined;
    let fpOk = false;
    if (step.footprint !== undefined) {
        if (!fn_isObject(step.footprint)) {
            err(`${path}.footprint`, 'footprint must be an object {hfov_deg, vfov_deg?, side_overlap, front_overlap?}');
        } else {
            fp = step.footprint;
            fn_warnUnknownKeys(fp, PATTERN_FOOTPRINT_KEYS, `${path}.footprint`, warn);
            if (!fn_isNum(fp.hfov_deg) || fp.hfov_deg <= 0 || fp.hfov_deg >= 180) {
                err(`${path}.footprint.hfov_deg`, 'hfov_deg is required: a number in (0,180)');
            }
            if (fp.vfov_deg !== undefined && (!fn_isNum(fp.vfov_deg) || fp.vfov_deg <= 0 || fp.vfov_deg >= 180)) {
                err(`${path}.footprint.vfov_deg`, 'vfov_deg must be a number in (0,180)');
            }
            if (!fn_isNum(fp.side_overlap) || fp.side_overlap < 0 || fp.side_overlap > 0.9) {
                err(`${path}.footprint.side_overlap`, 'side_overlap is required: a number in [0,0.9]');
            }
            if (fp.front_overlap !== undefined && (!fn_isNum(fp.front_overlap) || fp.front_overlap < 0 || fp.front_overlap > 0.9)) {
                err(`${path}.footprint.front_overlap`, 'front_overlap must be a number in [0,0.9]');
            }
            fpOk = fn_isNum(fp.hfov_deg) && fp.hfov_deg > 0 && fp.hfov_deg < 180
                && fn_isNum(fp.side_overlap) && fp.side_overlap >= 0 && fp.side_overlap <= 0.9;
        }
    }

    // the lane spacing the expansion will use (for the corridor fold check)
    let spacing: number | undefined;
    if (kind === 'survey' || kind === 'corridor') {
        const hasSpacing = step.spacing !== undefined;
        if (hasSpacing === (fp !== undefined)) {
            err(path, `pattern '${kind}' needs exactly one of spacing | footprint`);
        }
        if (hasSpacing) {
            if (!fn_isNum(step.spacing) || step.spacing < GEO_MIN_SPACING_M) {
                err(`${path}.spacing`, `spacing must be a number >= ${GEO_MIN_SPACING_M} (metres)`);
            } else {
                spacing = step.spacing;
            }
        } else if (fpOk && fp !== undefined && fn_isNum(step.alt) && step.alt > 0) {
            spacing = fn_footprintSpacing(step.alt, fp.hfov_deg as number, fp.side_overlap as number);
        }
    }

    // cam_trigger
    const ct = step.cam_trigger;
    if (ct !== undefined && ct !== 'off' && ct !== 'auto' && !fn_isObject(ct)) {
        err(`${path}.cam_trigger`, `cam_trigger must be 'off' | 'auto' | {dist_m}`);
    } else if (fn_isObject(ct)) {
        fn_warnUnknownKeys(ct, CAM_TRIGGER_OBJ_KEYS, `${path}.cam_trigger`, warn);
        if (!fn_isNum(ct.dist_m) || ct.dist_m <= 0) {
            err(`${path}.cam_trigger.dist_m`, 'dist_m must be a number > 0 (metres)');
        }
    } else if (ct === 'auto') {
        if (!fpOk || fp === undefined) {
            err(`${path}.cam_trigger`, `cam_trigger 'auto' needs a valid footprint`);
        } else {
            if (!fn_isNum(fp.vfov_deg)) {
                err(`${path}.footprint.vfov_deg`, `cam_trigger 'auto' needs footprint.vfov_deg`);
            }
            if (!fn_isNum(fp.front_overlap)) {
                err(`${path}.footprint.front_overlap`, `cam_trigger 'auto' needs footprint.front_overlap`);
            }
        }
    }

    // lane_actions: {start|end} lists, <= 4 StepActions each, on:'reached'
    const la = step.lane_actions;
    if (la !== undefined) {
        if (!fn_isObject(la)) {
            err(`${path}.lane_actions`, 'lane_actions must be an object {start?, end?}');
        } else {
            fn_warnUnknownKeys(la, LANE_ACTION_KEYS, `${path}.lane_actions`, warn);
            for (const key of ['start', 'end'] as const) {
                const list = la[key];
                if (list === undefined) continue;
                const lpath = `${path}.lane_actions.${key}`;
                if (!Array.isArray(list) || list.length === 0) {
                    err(lpath, `lane_actions.${key} must be a non-empty array of actions`);
                    continue;
                }
                if (list.length > 4) {
                    err(lpath, `lane_actions.${key} has ${list.length} actions (limit 4)`);
                }
                for (let i = 0; i < list.length; ++i) {
                    const a = list[i];
                    const apath = `${lpath}[${i}]`;
                    if (!fn_isObject(a)) {
                        err(apath, 'action must be an object {on, do, with?}');
                        continue;
                    }
                    fn_warnUnknownKeys(a, ACTION_KEYS, apath, warn);
                    if (a.on !== 'reached') {
                        err(`${apath}.on`, `lane_actions fire at the lane endpoint — on must be 'reached'`);
                    }
                    fn_checkCapDo(a.do, a.with, apath, ctx, err, warn);
                }
            }
        }
    }
    // the pattern's own actions: 'start' anchors the first expanded item,
    // 'reached' the last — both are reliable (patterns emit wp/loiter-turns)
    if (step.actions !== undefined) {
        fn_checkPatternActions(step.actions, `${path}.actions`, ctx, err, warn);
    }

    // per-kind geometry
    switch (kind) {
        case 'survey': {
            const area = step.area;
            if (fn_checkPlaceSlot(area, `${path}.area`, PLACE_SLOT_POLY,
                'survey area', ctx.places, err, warn)) {
                // a place ref — the polygon's own checks run post-resolve
                break;
            }
            if (!Array.isArray(area) || area.length < 3) {
                err(`${path}.area`, 'survey needs area [[lat,lng],…] with >= 3 points');
            } else {
                let ptsOk = true;
                for (let i = 0; i < area.length; ++i) {
                    if (!fn_isPatternPoint(area[i])) {
                        err(`${path}.area[${i}]`, 'a survey vertex must be [lat,lng]');
                        ptsOk = false;
                    }
                }
                if (ptsOk) {
                    const { pts } = fn_polyToEnu(area as [number, number][]);
                    if (!fn_isSimpleXy(pts)) {
                        err(`${path}.area`, 'survey area must be a SIMPLE polygon — it self-intersects');
                    }
                    if (fn_spanM(pts) > GEO_MAX_REGION_M) {
                        err(`${path}.area`, 'survey area is larger than the 20 km region limit');
                    }
                }
            }
            break;
        }
        case 'corridor': {
            const ppath = step.path;
            let pathOk = false;
            const pathIsRef = fn_checkPlaceSlot(ppath, `${path}.path`, PLACE_SLOT_LINE,
                'corridor path', ctx.places, err, warn);
            if (!pathIsRef) {
                if (!Array.isArray(ppath) || ppath.length < 2) {
                    err(`${path}.path`, 'corridor needs path [[lat,lng],…] with >= 2 points');
                } else {
                    pathOk = true;
                    for (let i = 0; i < ppath.length; ++i) {
                        if (!fn_isPatternPoint(ppath[i])) {
                            err(`${path}.path[${i}]`, 'a corridor path vertex must be [lat,lng]');
                            pathOk = false;
                        }
                    }
                }
            }
            if (!fn_isNum(step.width) || step.width <= 0) {
                err(`${path}.width`, 'corridor needs width (number > 0, metres)');
            }
            if (pathOk && fn_isNum(step.width) && step.width > 0 && spacing !== undefined && spacing > 0) {
                fn_checkCorridorTurns(ppath as [number, number][], step.width, spacing, path, err);
            }
            break;
        }
        case 'orbit': {
            if (!fn_checkPlaceSlot(step.center, `${path}.center`, PLACE_SLOT_POINT,
                'orbit center', ctx.places, err, warn)
                && !fn_isPatternPoint(step.center)) {
                err(`${path}.center`, 'orbit needs center [lat,lng]');
            }
            if (!fn_isNum(step.r) || step.r <= 0) {
                err(`${path}.r`, 'orbit needs r (number > 0, metres)');
            }
            if (!fn_isInt(step.turns) || step.turns < 1 || step.turns > 20) {
                err(`${path}.turns`, 'orbit needs turns (integer 1..20)');
            }
            break;
        }
        case 'expanding_square': {
            if (!fn_checkPlaceSlot(step.center, `${path}.center`, PLACE_SLOT_POINT,
                'expanding_square center', ctx.places, err, warn)
                && !fn_isPatternPoint(step.center)) {
                err(`${path}.center`, 'expanding_square needs center [lat,lng]');
            }
            if (!fn_isNum(step.step) || step.step <= 0) {
                err(`${path}.step`, 'expanding_square needs step (number > 0, metres)');
            }
            if (!fn_isNum(step.max_r) || step.max_r < 0) {
                err(`${path}.max_r`, 'expanding_square needs max_r (number >= 0, metres)');
            }
            break;
        }
        default:
            break;
    }
    // a pattern leaves the vehicle at its last expanded item — positioned
    ctx.hasPos = true;
}

function fn_checkBranchTarget(target: unknown, key: string, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    const tpath = `${path}.branch.${key}`;
    if (typeof target !== 'string' || target.length === 0) {
        err(tpath, `branch.${key} must be a mission id or '${STANDBY}'`);
        return;
    }
    if (target === STANDBY) return;
    if (!ctx.missionIds.has(target)) {
        err(tpath, `branch.${key} '${target}' is not a mission id in this role library (or '${STANDBY}')`);
        return;
    }
    if (target === ctx.missionId) {
        warn(tpath, `branch.${key} targets its own mission — loop allowed, verify timeout/exit semantics`);
    }
}

function fn_validateBranchStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    const branch = step.branch;
    if (!fn_isObject(branch)) {
        err(`${path}.branch`, 'branch must be an object {if_event, then, else?}');
    } else {
        fn_warnUnknownKeys(branch, BRANCH_KEYS, `${path}.branch`, warn);
        fn_checkWaitEventName(branch.if_event, `${path}.branch.if_event`, ctx, err, warn);
        // P4F-01 — a too-old fact must not take the 'then' exit.
        if (branch.max_age_s !== undefined) {
            fn_checkMaxAgeS(branch.max_age_s, branch.if_event, `${path}.branch.max_age_s`, ctx, err);
        }
        fn_checkBranchTarget(branch.then, 'then', path, ctx, err, warn);
        if (branch.else !== undefined) {
            fn_checkBranchTarget(branch.else, 'else', path, ctx, err, warn);
        }
    }
    if (!fn_isNum(step.timeout) || step.timeout <= 0) {
        err(`${path}.timeout`, 'branch requires timeout (number > 0, seconds)');
    }
    if (typeof step.on_timeout !== 'string' || !BRANCH_ON_TIMEOUT.has(step.on_timeout)) {
        err(`${path}.on_timeout`, `branch requires on_timeout ∈ ${[...BRANCH_ON_TIMEOUT].join('|')}`);
    } else if (ctx.sensor) {
        // SU-01 — a sensor branch times out into its else leg.
        if (step.on_timeout !== 'else') {
            err(`${path}.on_timeout`, `branch '${step.id}' on_timeout must be 'else' in a sensor mission`);
        }
    }
    if (step.on_timeout === 'else' && (!fn_isObject(step.branch) || step.branch.else === undefined)) {
        // SU-01 — a sensor branch's else defaults to 'standby' (end this pass);
        // flight branches keep the explicit-else requirement.
        if (!ctx.sensor) {
            err(`${path}.on_timeout`, `on_timeout 'else' requires branch.else to be present`);
        }
    }
    if (ctx.index !== ctx.count - 1) {
        err(path, `branch step '${step.id}' must be the last step of its mission — anything after it is unreachable`);
    }
    if (ctx.sensor) {
        if (step.pos !== undefined && !fn_checkPlaceSlot(step.pos, `${path}.pos`,
            PLACE_SLOT_POINT, 'branch pos', ctx.places, err, warn)) {
            fn_validatePos(step.pos, `${path}.pos`, err);
        }
        fn_validateRadius(step, path, err);
        return;
    }
    fn_validateHoldPos(step, 'branch', path, ctx, err, warn);
}

function fn_validateStep(step: unknown, path: string, steps: unknown[], ctx: StepCtx, err: Sink, warn: Sink): void {
    if (!fn_isObject(step)) {
        err(path, 'step must be an object');
        return;
    }
    fn_warnUnknownKeys(step, STEP_KEYS, path, warn);

    const id = step.id;
    if (typeof id !== 'string' || !RE_ID.test(id)) {
        err(`${path}.id`, `step id '${JSON.stringify(id)}' must match ${RE_ID.source}`);
    } else if (id === END_STEP_ID) {
        err(`${path}.id`, `step id '${END_STEP_ID}' is reserved (the compiler names the mission end block '${END_STEP_ID}')`);
    } else if (ctx.stepIds.has(id)) {
        err(`${path}.id`, `duplicate step id '${id}' in this mission`);
    } else {
        ctx.stepIds.add(id);
    }

    const kinds = ['nav', 'set', 'gate', 'emit', 'branch', 'do', 'perceive', 'track', 'pattern'].filter((k) => step[k] !== undefined);
    if (kinds.length !== 1) {
        err(path, `step '${JSON.stringify(id)}' must have exactly one of nav|set|gate|emit|branch|do|perceive|track|pattern (found ${kinds.length === 0 ? 'none' : kinds.join('+')})`);
    }
    if (step.actions !== undefined && step.nav === undefined && step.pattern === undefined) {
        err(`${path}.actions`, 'actions are allowed on nav and pattern steps only');
    }
    // P4B-03A — parent/tag are written by pattern expansion only; an
    // authored value would be overwritten, so reject it instead.
    if (step.parent !== undefined) {
        err(`${path}.parent`, `'parent' is an internal pattern-expansion field — do not author it`);
    }
    if (step.tag !== undefined) {
        err(`${path}.tag`, `'tag' is an internal pattern-expansion field — do not author it`);
    }
    // known-but-misplaced keys (SU-01 fields apply to one step kind each)
    if (kinds[0] !== 'pattern') {
        for (const key of PATTERN_ONLY_KEYS) {
            if (step[key] !== undefined) {
                warn(`${path}.${key}`, `'${key}' applies to pattern steps only — ignored`);
            }
        }
    }
    if (step.payload_from !== undefined && kinds[0] !== 'emit') {
        warn(`${path}.payload_from`, 'payload_from applies to emit steps only — ignored');
    }
    if (step.on_error !== undefined && kinds[0] !== 'do' && kinds[0] !== 'perceive' && kinds[0] !== 'track') {
        warn(`${path}.on_error`, 'on_error applies to do, perceive and track steps only — ignored');
    }
    if (step.with !== undefined && kinds[0] !== 'do') {
        warn(`${path}.with`, 'with applies to do steps only — ignored');
    }
    if (kinds.length === 0) return;

    switch (kinds[0]) {
        case 'nav':    fn_validateNavStep(step, path, ctx, err, warn); break;
        case 'set':    fn_validateSetStep(step, path, steps, ctx, err); break;
        case 'gate':
            fn_validateGateStep(step, path, ctx, err, warn);
            // P4A-02 — arrive_at times the leg to the NEXT positioned nav
            // item; a gate/branch before it means that leg is not flown
            // straight from this gate, so the release time would be wrong.
            if (!ctx.sensor && fn_isObject(step.gate) && step.gate.arrive_at !== undefined) {
                let found = false;
                for (const s of steps.slice(ctx.index + 1)) {
                    if (!fn_isObject(s)) continue;
                    if (s.gate !== undefined || s.branch !== undefined) {
                        err(`${path}.gate.arrive_at`, `arrive_at gate '${step.id}' must be followed by its target nav item with no gate/branch in between (found '${String(s.id)}')`);
                        found = true;
                        break;
                    }
                    if (typeof s.nav === 'string' && s.nav !== 'rtl' && s.pos !== undefined) {
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    err(`${path}.gate.arrive_at`, `arrive_at gate '${step.id}' has no following positioned nav item — the leg it times`);
                }
            }
            break;
        case 'emit':   fn_validateEmitStep(step, path, ctx, err, warn); break;
        case 'branch': fn_validateBranchStep(step, path, ctx, err, warn); break;
        case 'do':     fn_validateDoStep(step, path, ctx, err, warn); break;
        case 'perceive': fn_validatePerceiveStep(step, path, ctx, err); break;
        case 'track':   fn_validateTrackStep(step, path, ctx, err); break;
        case 'pattern': fn_validatePatternStep(step, path, ctx, err, warn); break;
    }
}

/* ------------------------------------------------------------------ *
 *  Missions / roles / events                                           *
 * ------------------------------------------------------------------ */

function fn_validateTrigger(trigger: unknown, path: string, ctx: EventCtx, err: Sink, warn: Sink): void {
    if (trigger === undefined) {
        err(path, `trigger is required (event name | {event:"..."} | '${MANUAL}' | 'op.start')`);
        return;
    }
    let name: unknown = trigger;
    if (fn_isObject(trigger)) {
        fn_warnUnknownKeys(trigger, TRIGGER_OBJ_KEYS, path, warn);
        name = trigger.event;
    }
    if (typeof name !== 'string' || name.length === 0) {
        err(`${path}.event`, 'trigger event must be a non-empty string');
        return;
    }
    if (!fn_isTriggerEvent(name, ctx)) {
        err(fn_isObject(trigger) ? `${path}.event` : path, `undeclared trigger '${name}' — use '${MANUAL}', 'op.start', a declared event, or v1.<int>`);
    } else if (RE_RESERVED_EVENT.test(name) && !KNOWN_RESERVED_EVENTS.has(name)) {
        warn(fn_isObject(trigger) ? `${path}.event` : path, `'${name}' is not a known system event — it will never fire on this system version (check spelling)`);
    }

    // P4B-01 — trigger `when` (a "${…}" predicate over the event) and
    // `once_per` (dedup window); event triggers only.
    if (!fn_isObject(trigger)) return;
    const eventName = typeof name === 'string' ? name : '';
    if (trigger.when !== undefined) {
        if (typeof trigger.when !== 'string') {
            err(`${path}.when`, `trigger.when must be a '\${…}' expression string`);
        } else if (eventName === MANUAL) {
            err(`${path}.when`, `'when' needs an event trigger — '${MANUAL}' activations carry no event`);
        } else {
            fn_checkExprValue(trigger.when, `${path}.when`,
                fn_exprRootSet(true, ctx.targetEvents.has(eventName), false), err);
        }
    }
    if (trigger.once_per !== undefined) {
        if (typeof trigger.once_per !== 'string' || !ONCE_PERS.has(trigger.once_per)) {
            err(`${path}.once_per`, `once_per must be one of ${[...ONCE_PERS].join('|')}`);
        } else if (eventName === MANUAL) {
            err(`${path}.once_per`, `once_per needs an event trigger — '${MANUAL}' activations carry no event`);
        } else if (trigger.once_per === 'target' && !ctx.targetEvents.has(eventName)) {
            err(`${path}.once_per`, `once_per 'target' requires a target-bearing event — a sys.target_* event or a declared event that carries a target`);
        }
    }
}

/* ------------------------------------------------------------------ *
 *  P4B-01 — templates, area, altitude layers, approvals                *
 * ------------------------------------------------------------------ */

/** true for a literal [lat,lng] in range (a polygon vertex / point param). */
function fn_isLatLngPt(v: unknown): v is LatLng {
    return Array.isArray(v) && v.length === 2 && fn_isNum(v[0]) && fn_isNum(v[1])
        && v[0] >= -90 && v[0] <= 90 && v[1] >= -180 && v[1] <= 180;
}

/**
 * A literal generator-param value against its contract shape (GEN_PARAMS,
 * P4B-03). "${…}" values are NOT checked here — they are typed at
 * instantiation.
 */
function fn_checkGenParamShape(value: unknown, shape: string, genType: string, path: string,
    places: PlaceMap | undefined, err: Sink, warn: Sink): void {
    // eslint-disable-next-line no-template-curly-in-string -- intentional literal
    const orExpr = ` (or a '${'…'}' expression)`;
    switch (shape) {
        case 'num':
            if (!fn_isNum(value)) err(path, `gen '${genType}' param must be a number${orExpr}`);
            break;
        case 'str':
            if (typeof value !== 'string') err(path, `gen '${genType}' param must be a string${orExpr}`);
            break;
        case 'pos':
            if (!fn_checkPlaceSlot(value, path, PLACE_SLOT_POINT,
                `gen '${genType}' param`, places, err, warn)
                && !fn_isLatLngPt(value)) {
                err(path, `gen '${genType}' param must be a [lat,lng] point${orExpr}`);
            }
            break;
        case 'poly':
            if (!fn_checkPlaceSlot(value, path, PLACE_SLOT_POLY,
                `gen '${genType}' param`, places, err, warn)
                && (!Array.isArray(value) || value.length < 3 || !value.every(fn_isLatLngPt))) {
                err(path, `gen '${genType}' param must be a polygon (array of >= 3 [lat,lng] points)${orExpr}`);
            }
            break;
        case 'numlist':
            if (!Array.isArray(value) || value.length === 0 || !value.every(fn_isNum)) {
                err(path, `gen '${genType}' param must be an array of numbers${orExpr}`);
            }
            break;
    }
}

/**
 * gen.params against the generator contract (P4B-03): literal values must
 * match the declared shape; "${…}" values are parsed and root-checked
 * here and get their real type at instantiation.
 */
function fn_checkGenParams(genType: string, params: Record<string, unknown>, path: string,
    exprRoots: ReadonlySet<string>, places: PlaceMap | undefined, err: Sink, warn: Sink): void {
    const spec = GEN_PARAMS[genType] ?? {};
    const known = new Set(Object.keys(spec));
    fn_warnUnknownKeys(params, known, path, warn);
    for (const [name, p] of Object.entries(spec)) {
        const value = params[name];
        if (value === undefined) {
            if (p.req) err(`${path}.${name}`, `gen '${genType}' requires params.${name}`);
            continue;
        }
        if (fn_isExpr(value)) {
            fn_checkExprValue(value, `${path}.${name}`, exprRoots, err);
        } else if (typeof value === 'string' && value.includes('${')) { // eslint-disable-line no-template-curly-in-string -- intentional literal
            // eslint-disable-next-line no-template-curly-in-string -- intentional literal
            err(`${path}.${name}`, "'${…}' must be the whole value — string interpolation is not supported");
        } else {
            fn_checkGenParamShape(value, p.shape, genType, `${path}.${name}`, places, err, warn);
        }
    }
    // params with no spec entry are runtime-checked — extra keys already warned.
}

/**
 * The template-only part of a mission (X2): allocate, gen, precheck,
 * each_point, approval, transit. `p_trigEvent` is the mission trigger's
 * event name ('' when the trigger is not an event — 'manual' activations
 * carry no event). Called only when the mission declares `gen`.
 */
function fn_validateTemplate(mission: Record<string, unknown>, mpath: string, trigEvent: string,
    sensor: boolean, ctx: EventCtx, err: Sink, warn: Sink): void {
    const eventTrig = trigEvent !== '' && trigEvent !== MANUAL;
    const allocRoots = fn_exprRootSet(eventTrig, ctx.targetEvents.has(trigEvent), false);
    // ---- allocate ----------------------------------------------------------
    const alloc = mission.allocate;
    let allocated = false;
    if (alloc !== undefined) {
        const apath = `${mpath}.allocate`;
        if (!fn_isObject(alloc)) {
            err(apath, 'allocate must be an object {policy, split, region, clip?, max_n, bid_window_s}');
        } else {
            allocated = true;
            fn_warnUnknownKeys(alloc, ALLOC_KEYS, apath, warn);
            if (alloc.policy !== 'partition') {
                err(`${apath}.policy`, `allocate.policy must be 'partition'`);
            }
            // eslint-disable-next-line no-template-curly-in-string -- intentional literal
            const exprHint = ` (or a '${'…'}' expression)`;
            if (fn_isExpr(alloc.split)) {
                fn_checkExprValue(alloc.split, `${apath}.split`, allocRoots, err);
            } else if (typeof alloc.split !== 'string' || !SPLIT_KINDS.has(alloc.split)) {
                err(`${apath}.split`, `split must be one of ${[...SPLIT_KINDS].join('|')}${exprHint}`);
            }
            // DE-0001 — region/clip also accept a '@name' polygon place
            // or an inline polygon array; the resolve pass substitutes
            // a place ref with its plain points before compile (the
            // inline form is what a resolved ref is byte-identical to)
            const isAllocPoly = (v: unknown): boolean =>
                Array.isArray(v) && v.length >= 3 && v.every(fn_isLatLngPt);
            if (fn_checkPlaceSlot(alloc.region, `${apath}.region`, PLACE_SLOT_POLY,
                'allocate region', ctx.places, err, warn)) {
                // handled as a place ref
            } else if (typeof alloc.region !== 'string') {
                if (!isAllocPoly(alloc.region)) {
                    err(`${apath}.region`, `allocate.region is required — an expression producing a polygon, 'op.area', a '@name' polygon place or an inline polygon (>= 3 [lat,lng] points)`);
                }
            } else if (fn_isExpr(alloc.region)) {
                fn_checkExprValue(alloc.region, `${apath}.region`, allocRoots, err);
            } else if (alloc.region === 'op.area') {
                if (!ctx.hasArea) {
                    if (ctx.areaPendingBind) warn(`${apath}.region`, `'op.area' names a place that is still unbound — it resolves when a site binds it`);
                    else err(`${apath}.region`, `'op.area' needs a declared op area`);
                }
            } else {
                err(`${apath}.region`, `literal allocate.region must be 'op.area'${exprHint}`);
            }
            if (alloc.clip !== undefined) {
                if (fn_checkPlaceSlot(alloc.clip, `${apath}.clip`, PLACE_SLOT_POLY,
                    'allocate clip', ctx.places, err, warn)) {
                    // handled as a place ref
                } else if (Array.isArray(alloc.clip)) {
                    if (!isAllocPoly(alloc.clip)) {
                        err(`${apath}.clip`, `allocate.clip must be an inline polygon with >= 3 [lat,lng] points`);
                    }
                } else if (alloc.clip !== 'op.area') {
                    if (fn_isExpr(alloc.clip)) fn_checkExprValue(alloc.clip, `${apath}.clip`, allocRoots, err);
                    else err(`${apath}.clip`, `allocate.clip must be 'op.area'${exprHint}`);
                } else if (!ctx.hasArea) {
                    if (ctx.areaPendingBind) warn(`${apath}.clip`, `'op.area' names a place that is still unbound — it resolves when a site binds it`);
                    else err(`${apath}.clip`, `'op.area' needs a declared op area`);
                }
            }
            if (fn_isExpr(alloc.max_n)) {
                fn_checkExprValue(alloc.max_n, `${apath}.max_n`, allocRoots, err);
            } else if (!fn_isInt(alloc.max_n) || alloc.max_n < 1) {
                err(`${apath}.max_n`, `max_n must be an integer >= 1${exprHint}`);
            }
            if (fn_isExpr(alloc.bid_window_s)) {
                fn_checkExprValue(alloc.bid_window_s, `${apath}.bid_window_s`, allocRoots, err);
            } else if (!fn_isNum(alloc.bid_window_s) || alloc.bid_window_s <= 0) {
                err(`${apath}.bid_window_s`, `bid_window_s must be a number > 0 (seconds)${exprHint}`);
            }
        }
    }
    const templateRoots = fn_exprRootSet(eventTrig, ctx.targetEvents.has(trigEvent), allocated);
    // MP-0519 — action prechecks run after instantiation, when no alloc
    // result object exists. They share the live template roots except alloc.
    const actionPrecheckRoots = fn_exprRootSet(eventTrig, ctx.targetEvents.has(trigEvent), false);
    // ---- precheck ------------------------------------------------------------
    if (mission.precheck !== undefined) {
        const ppath = `${mpath}.precheck`;
        if (!Array.isArray(mission.precheck)) {
            err(ppath, 'precheck must be an array of whole boolean expressions');
        } else {
            for (let i = 0; i < mission.precheck.length; ++i) {
                const e = mission.precheck[i];
                if (typeof e !== 'string' || !fn_isExpr(e)) {
                    err(`${ppath}[${i}]`, 'precheck entries must be whole expressions');
                } else {
                    fn_checkExprValue(e, `${ppath}[${i}]`, templateRoots, err);
                }
            }
        }
    }
    // ---- gen -----------------------------------------------------------------
    const gen = mission.gen;
    const gpath = `${mpath}.gen`;
    let genType = '';
    if (!fn_isObject(gen)) {
        err(gpath, 'gen must be an object {type, params}');
    } else {
        fn_warnUnknownKeys(gen, GEN_KEYS, gpath, warn);
        if (typeof gen.type !== 'string' || gen.type.length === 0) {
            err(`${gpath}.type`, `gen.type is required — a P4B-03 generator name`);
        } else if (GEN_PARAMS[gen.type] === undefined) {
            err(`${gpath}.type`, `unknown generator '${gen.type}' — known: ${Object.keys(GEN_PARAMS).sort().join('|')}`);
        } else if (GEN_NO_ROUTE.has(gen.type)) {
            err(`${gpath}.type`, `generator '${gen.type}' produces no route items — it is an allocator/param helper and cannot be a mission body`);
        } else {
            genType = gen.type;
        }
        if (gen.params !== undefined) {
            if (!fn_isObject(gen.params)) {
                err(`${gpath}.params`, 'gen.params must be an object');
            } else if (genType !== '') {
                fn_checkGenParams(genType, gen.params, `${gpath}.params`, templateRoots, ctx.places, err, warn);
            }
        } else if (genType !== '' && Object.values(GEN_PARAMS[genType]).some((p) => p.req)) {
            err(`${gpath}.params`, `gen '${genType}' requires params`);
        }
    }
    // ---- transit / approval ---------------------------------------------------
    if (mission.transit !== undefined && typeof mission.transit !== 'boolean') {
        err(`${mpath}.transit`, 'transit must be true|false');
    }
    if (mission.approval !== undefined) {
        fn_checkApproval(mission.approval, `${mpath}.approval`, err);
    }
    // ---- each_point -------------------------------------------------------------
    const ep = mission.each_point;
    if (ep !== undefined && !sensor) {
        const epath = `${mpath}.each_point`;
        if (!fn_isObject(ep)) {
            err(epath, 'each_point must be an object {actions: [{on, do, with?, approval?, precheck?}]}');
        } else {
            fn_warnUnknownKeys(ep, EACH_POINT_KEYS, epath, warn);
            if (!Array.isArray(ep.actions)) {
                err(`${epath}.actions`, 'each_point.actions must be an array of {on, do, with?, approval?, precheck?}');
            } else {
                for (let i = 0; i < ep.actions.length; ++i) {
                    const a = ep.actions[i];
                    const apath = `${epath}.actions[${i}]`;
                    if (!fn_isObject(a)) {
                        err(apath, 'an each_point action must be an object {on, do, with?, approval?, precheck?}');
                        continue;
                    }
                    fn_warnUnknownKeys(a, ACTION_KEYS, apath, warn);
                    if (typeof a.on !== 'string' || !ACTION_ON.has(a.on)) {
                        err(`${apath}.on`, `each_point.actions[].on must be one of ${[...ACTION_ON].join('|')}`);
                    }
                    fn_checkCapDo(a.do, a.with, apath, ctx, err, warn, templateRoots);
                    // MP-0519 — dispatch-time guards: whole boolean
                    // `${…}` expressions with the template roots. The
                    // supervisor evaluates them again when the row fires.
                    if (a.precheck !== undefined) {
                        const pcpath = `${apath}.precheck`;
                        if (!Array.isArray(a.precheck)) {
                            err(pcpath, 'precheck must be an array of whole boolean expressions');
                        } else {
                            for (let pi = 0; pi < a.precheck.length; ++pi) {
                                const pe = a.precheck[pi];
                                if (typeof pe !== 'string' || !fn_isExpr(pe)) {
                                    err(`${pcpath}[${pi}]`, 'precheck entries must be whole expressions');
                                } else {
                                    fn_checkExprValue(pe, `${pcpath}[${pi}]`, actionPrecheckRoots, err);
                                }
                            }
                        }
                    }
                    if (a.approval !== undefined) {
                        fn_checkApproval(a.approval, `${apath}.approval`, err);
                        if (!fn_approvalIsAuto(a.approval)) {
                            if (!GEN_HAS_HOLD.has(genType)) {
                                err(`${apath}.approval`, `an approval-gated action must be anchored on a hold item (loiter_time) — generator '${genType || '?'}' emits none; only 'deliver' does (drop_hold)`);
                            } else if (fn_isObject(gen) && fn_isObject(gen.params)) {
                                const hoverS = gen.params.hover_s;
                                if (fn_isNum(hoverS) && hoverS < ctx.approvalTimeoutS) {
                                    err(`${gpath}.params.hover_s`, `hover_s ${hoverS} < approval_timeout_s ${ctx.approvalTimeoutS} — the gated action's approval could never complete`);
                                } else if (fn_isExpr(hoverS)) {
                                    warn(`${gpath}.params.hover_s`, `hover_s is an expression — the validator cannot check it against approval_timeout_s ${ctx.approvalTimeoutS}`);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * SU-01 (S1) — a mission with no nav/set step is a SENSOR mission: the
 * supervisor walks its steps on the unit's own cursor and it contributes
 * no FC items. Everything else is a flight mission.
 */
export function fn_missionIsSensor(mission: { steps?: unknown }): boolean {
    return !Array.isArray(mission.steps)
        ? false
        : !mission.steps.some((s) => fn_isObject(s)
            && (s.nav !== undefined || s.set !== undefined || s.pattern !== undefined));
}

function fn_validateMission(mission: unknown, path: string, missionId: string, roleMissions: Record<string, unknown>, branchTargets: ReadonlySet<string>, ctx: EventCtx, err: Sink, warn: Sink): void {
    if (!fn_isObject(mission)) {
        err(path, 'mission must be an object');
        return;
    }
    fn_warnUnknownKeys(mission, MISSION_KEYS, path, warn);
    fn_validateTrigger(mission.trigger, `${path}.trigger`, ctx, err, warn);
    if (mission.priority !== undefined && !fn_isInt(mission.priority)) {
        err(`${path}.priority`, 'priority must be an integer');
    }
    // MP-0499 — the busy-lane trigger policy is a closed enum
    if (mission.on_busy !== undefined
        && (typeof mission.on_busy !== 'string' || !ON_BUSY.has(mission.on_busy))) {
        err(`${path}.on_busy`, `on_busy must be one of ${[...ON_BUSY].join('|')}`);
    }
    // DE-0056 — MP-0399's mission colour: display only, lowercase
    // #rrggbb (operation.v2.schema.json and opStore refuse anything else)
    if (mission.color !== undefined
        && (typeof mission.color !== 'string' || !/^#[0-9a-f]{6}$/.test(mission.color))) {
        err(`${path}.color`, `mission '${missionId}' color must be a lowercase #rrggbb string`);
    }
    if (mission.params !== undefined) {
        fn_validateParams(mission.params, `${path}.params`, err);
    }
    if (mission.end === undefined) {
        err(`${path}.end`, `end is required — what the supervisor does on completion (${[...MISSION_ENDS].join('|')})`);
    } else if (typeof mission.end !== 'string' || !MISSION_ENDS.has(mission.end)) {
        err(`${path}.end`, `end must be one of ${[...MISSION_ENDS].join('|')}`);
    }
    if (mission.end_backstop !== undefined) {
        const bs = mission.end_backstop;
        const bpath = `${path}.end_backstop`;
        if (!fn_isObject(bs)) {
            err(bpath, 'end_backstop must be an object {timeout, then}');
        } else {
            fn_warnUnknownKeys(bs, BACKSTOP_KEYS, bpath, warn);
            if (!fn_isNum(bs.timeout) || bs.timeout <= 0) {
                err(`${bpath}.timeout`, 'end_backstop.timeout must be a number > 0 (seconds)');
            }
            if (typeof bs.then !== 'string' || !BACKSTOP_THENS.has(bs.then)) {
                err(`${bpath}.then`, `end_backstop.then must be one of ${[...BACKSTOP_THENS].join('|')}`);
            }
        }
    }
    const steps = mission.steps;
    const hasGen = mission.gen !== undefined;
    // P4B-01 (X2) — template-only fields on a non-template mission.
    if (!hasGen) {
        for (const key of ['allocate', 'precheck', 'each_point', 'approval', 'transit']) {
            if (mission[key] !== undefined) {
                err(`${path}.${key}`, `'${key}' applies to template missions only — the mission needs a 'gen' block`);
            }
        }
    }
    const sensor = fn_missionIsSensor(mission);
    // P4B-01 (X3) — sensor missions produce no geometry; they cannot be templates.
    for (const key of ['gen', 'allocate', 'each_point']) {
        if (sensor && mission[key] !== undefined) {
            err(`${path}.${key}`, 'sensor missions generate no geometry');
            break;
        }
    }
    // P4B-01 (T4) — 'gen' and 'steps' are mutually exclusive in Phase 4B.
    if (hasGen && steps !== undefined) {
        err(`${path}.steps`, `steps cannot be combined with 'gen' — a Phase 4B template's whole body is generated`);
    }
    if (steps === undefined) {
        if (!hasGen) {
            err(`${path}.steps`, 'steps is required and must be an array');
            return;
        }
    } else if (!Array.isArray(steps)) {
        err(`${path}.steps`, 'steps must be an array');
        return;
    } else if (steps.length === 0) {
        err(`${path}.steps`, 'mission must contain at least one step');
        return;
    }
    const triggerName = typeof mission.trigger === 'string'
        ? mission.trigger
        : (fn_isObject(mission.trigger) && typeof mission.trigger.event === 'string')
            ? mission.trigger.event : '';
    const sctx: StepCtx = {
        ...ctx,
        stepIds: new Set<string>(),
        gateBranchIds: new Set<string>(),
        missionIds: new Set<string>(Object.keys(roleMissions)),
        missionId,
        index: 0,
        count: Array.isArray(steps) ? steps.length : 0,
        hasPos: false,
        sensor,
        missionTrigger: triggerName,
        branchTargets,
        repeats: fn_missionRepeats(mission, missionId, roleMissions),
        // P4B-01 — sensor do.with carries "${…}" only on an event trigger.
        exprRoots: sensor && triggerName !== '' && triggerName !== MANUAL
            ? fn_exprRootSet(true, ctx.targetEvents.has(triggerName), false) : undefined,
    };
    if (Array.isArray(steps)) {
        for (let i = 0; i < steps.length; ++i) {
            sctx.index = i;
            fn_validateStep(steps[i], `${path}.steps[${i}]`, steps, sctx, err, warn);
            const s = steps[i];
            if (fn_isObject(s) && typeof s.id === 'string' && (s.gate !== undefined || s.branch !== undefined)) {
                sctx.gateBranchIds.add(s.id);
            }
        }
    }
    // P4B-01 (X2) — the template-only mission body (gen/allocate/each_point/…).
    if (hasGen) {
        fn_validateTemplate(mission, path, triggerName, sensor, ctx, err, warn);
    }

    // SU-01 — sensor-mission rules (S7/S7a/S9); flight-only fields fail here.
    if (sensor) {
        if (mission.end === 'rtl' || mission.end === 'land') {
            err(`${path}.end`, `sensor mission '${missionId}' cannot use end '${mission.end}' — use 'hold' or 'repeat'`);
        } else if (mission.end === 'repeat'
            && !(Array.isArray(steps) && steps.some((s) => fn_isObject(s) && (s.gate !== undefined || s.branch !== undefined)))) {
            err(`${path}.end`, `end 'repeat' needs at least one gate or branch step`);
        }
        if (mission.end_backstop !== undefined) {
            err(`${path}.end_backstop`, 'end_backstop is not allowed in a sensor mission — there is no FC to police it');
        }
        if (mission.on_exit !== undefined) {
            if (!Array.isArray(mission.on_exit)) {
                err(`${path}.on_exit`, 'on_exit must be an array of {do, with?}');
            } else {
                for (let i = 0; i < mission.on_exit.length; ++i) {
                    const x = mission.on_exit[i];
                    const xpath = `${path}.on_exit[${i}]`;
                    if (!fn_isObject(x)) {
                        err(xpath, 'on_exit entries must be objects {do, with?}');
                        continue;
                    }
                    fn_warnUnknownKeys(x, ON_EXIT_KEYS, xpath, warn);
                    // P4B-01 (B1) — no hold anchor on a sensor mission.
                    if (typeof x.do === 'string' && x.do.split('.')[0] === 'payload') {
                        err(`${xpath}.do`, `'${x.do}' is not allowed in a sensor mission — a sensor step has no hold anchor for the approval gate`);
                    }
                    fn_checkCapDo(x.do, x.with, xpath, ctx, err, warn);
                }
            }
        }
        if (mission.repeat_min_s !== undefined && (!fn_isNum(mission.repeat_min_s) || mission.repeat_min_s < 1)) {
            err(`${path}.repeat_min_s`, 'repeat_min_s must be a number >= 1 (seconds; default 5)');
        }
    } else {
        if (mission.on_exit !== undefined) {
            err(`${path}.on_exit`, 'on_exit is for sensor missions only');
        }
        if (mission.repeat_min_s !== undefined) {
            err(`${path}.repeat_min_s`, 'repeat_min_s is for sensor missions only');
        }
        if (mission.end === 'repeat') {
            err(`${path}.end`, `end 'repeat' is for sensor missions only`);
        }
    }
}

/* ------------------------------------------------------------------ *
 *  P4A-12 — operation fences                                           *
 * ------------------------------------------------------------------ */

/** One fence vertex / circle center: exactly [lat,lng] (no alt — the wire form carries none). */
function fn_validateFencePoint(point: unknown, path: string, err: Sink): void {
    if (!Array.isArray(point) || point.length !== 2) {
        err(path, 'a fence point must be [lat,lng]');
        return;
    }
    fn_validatePos(point, path, err);
}

/**
 * P4A-12 — the operation's geofences: {id, shape, keep, hard, geometry,
 * roles?}. ids are unique across fences; polygon needs >= 3 points, line
 * >= 2; circle needs center + radius_m > 0; `roles` entries must be
 * declared role names (a list covering static roles only warns — a static
 * unit has no fence manager). `roleVehicle` maps each declared role to its
 * vehicle class ('any' when undeclared — it may bind a flying vehicle).
 */
function fn_validateFences(fences: unknown, roleVehicle: ReadonlyMap<string, string>,
    places: PlaceMap, err: Sink, warn: Sink): void {
    if (!Array.isArray(fences)) {
        err('fences', 'fences must be an array of {id, shape|place, keep, hard, geometry}');
        return;
    }
    const seenIds = new Set<string>();
    for (let i = 0; i < fences.length; ++i) {
        const path = `fences[${i}]`;
        const fence = fences[i];
        if (!fn_isObject(fence)) {
            err(path, 'fence must be an object {id, shape|place, keep, hard, geometry}');
            continue;
        }
        fn_warnUnknownKeys(fence, FENCE_KEYS, path, warn);
        if (typeof fence.id !== 'string' || !RE_ID.test(fence.id)) {
            err(`${path}.id`, `fence id must match ${RE_ID.source}`);
        } else if (seenIds.has(fence.id)) {
            err(`${path}.id`, `duplicate fence id '${fence.id}'`);
        } else {
            seenIds.add(fence.id);
        }
        const shape = fence.shape;
        // MP-0298 — exactly one of shape | place: 'place' pulls geometry
        // from a named place (polygon|circle|polyline|route).
        if (fence.place !== undefined) {
            if (shape !== undefined) {
                err(`${path}.shape`, `a fence carries either 'shape' or 'place' — not both (E_PLACE_REF)`);
            }
            fn_checkPlaceSlot(fence.place, `${path}.place`, PLACE_SLOT_FENCE,
                'a fence place', places, err, warn);
            for (const k of ['points', 'center', 'radius_m', 'max_dist_m']) {
                if (fence[k] !== undefined) {
                    warn(`${path}.${k}`, `'${k}' on a place fence is ignored — the place supplies the geometry`);
                }
            }
        } else if (typeof shape !== 'string' || !FENCE_SHAPES.has(shape)) {
            err(`${path}.shape`, `shape must be one of ${[...FENCE_SHAPES].join('|')} — or give 'place' a '@name'`);
        }
        if (typeof fence.keep !== 'string' || !FENCE_KEEPS.has(fence.keep)) {
            err(`${path}.keep`, `keep must be one of ${[...FENCE_KEEPS].join('|')}`);
        }
        if (typeof fence.hard !== 'boolean') {
            err(`${path}.hard`, 'hard is required: true = a breach triggers the geofence handler, false = report only');
        }
        if (shape === 'circle') {
            if (fence.center === undefined) {
                err(`${path}.center`, 'a circle fence needs center [lat,lng]');
            } else {
                fn_validateFencePoint(fence.center, `${path}.center`, err);
            }
            if (!fn_isNum(fence.radius_m) || fence.radius_m <= 0) {
                err(`${path}.radius_m`, 'a circle fence needs radius_m > 0 (metres)');
            }
            if (fence.points !== undefined) {
                warn(`${path}.points`, 'points on a circle fence is ignored — a circle uses center + radius_m');
            }
            if (fence.max_dist_m !== undefined) {
                warn(`${path}.max_dist_m`, 'max_dist_m on a circle fence is ignored — radius_m fills the wire r');
            }
        } else if (shape === 'polygon' || shape === 'line') {
            const minPoints = shape === 'polygon' ? 3 : 2;
            if (!Array.isArray(fence.points)) {
                err(`${path}.points`, `a ${shape} fence needs points [[lat,lng],…] (>= ${minPoints})`);
            } else {
                if (fence.points.length < minPoints) {
                    err(`${path}.points`, `a ${shape} fence needs at least ${minPoints} points`);
                }
                for (let j = 0; j < fence.points.length; ++j) {
                    fn_validateFencePoint(fence.points[j], `${path}.points[${j}]`, err);
                }
            }
            if (fence.center !== undefined) {
                warn(`${path}.center`, `center on a ${shape} fence is ignored — use points`);
            }
            if (fence.radius_m !== undefined) {
                warn(`${path}.radius_m`, `radius_m on a ${shape} fence is ignored — use max_dist_m`);
            }
            if (fence.max_dist_m !== undefined && (!fn_isNum(fence.max_dist_m) || fence.max_dist_m < 0)) {
                err(`${path}.max_dist_m`, 'max_dist_m must be a number >= 0 (metres, default 0)');
            }
        }
        if (fence.roles !== undefined) {
            if (!Array.isArray(fence.roles) || fence.roles.length === 0
                || fence.roles.some((r) => typeof r !== 'string')) {
                err(`${path}.roles`, 'roles must be a non-empty array of declared role names (absent = all flying roles)');
            } else {
                let staticOnly = true;
                for (let j = 0; j < fence.roles.length; ++j) {
                    const name = fence.roles[j] as string;
                    if (!roleVehicle.has(name)) {
                        err(`${path}.roles[${j}]`, `fence role '${name}' is not a declared role`);
                        staticOnly = false;
                    } else if (roleVehicle.get(name) !== 'static') {
                        staticOnly = false;
                    }
                }
                if (staticOnly) {
                    warn(`${path}.roles`, 'fence covers static role(s) only — a static unit has no fence manager; the fence is ignored');
                }
            }
        }
    }
}

const LAUNCH_KEYS = fn_allowedKeys('roleLaunch');
const LAUNCH_SOURCE_TOKENS = new Set(['gcs', 'self']);

/** P4F-04 — the doc-level context a role's `launch` block resolves against. */
interface RoleLaunchCtx {
    roleNames: ReadonlySet<string>;
    /** doc.missions[roleName] (raw, unvalidated) — the role's library */
    missionsLib: unknown;
    /** the declared+valid op.area polygon */
    opArea?: LatLng[];
    /** DE-0001/D-0016 — op.area is a declared-but-unbound '@name' place ref: warn, not error */
    areaPendingBind?: boolean;
    /** doc.handlers (raw) — geofence must resolve rtl|land (D6) */
    handlers: unknown;
    /** params.launch_min_bat when declared */
    launchMinBat?: number;
    /** op.alt_layers {base, step} when declared — the layer-alt check */
    altLayers?: { base: number; step: number };
    /** MP-0518 — params.allow_auto_physical: the signed-plan opt-in that
     *  lets a ground-start auto_launch role carry approval:'auto' */
    allowAutoPhysical?: boolean;
}

/**
 * P4F-04 — the role's unattended-launch envelope: eligibility, allow-list,
 * mission and area resolution, numeric ranges and the geofence handler.
 */
function fn_validateRoleLaunch(role: Record<string, unknown>, roleName: string,
    path: string, ctx: RoleLaunchCtx, err: Sink, warn: Sink): void {
    const launch = role.launch;
    if (launch === undefined) return;
    const lpath = `${path}.launch`;
    if (!fn_isObject(launch)) {
        err(lpath, 'launch must be an object {sources, missions, area, max_alt_m, max_range_m, max_flight_s, min_bat?, valid_for_s?, max_launches?}');
        return;
    }
    fn_warnUnknownKeys(launch, LAUNCH_KEYS, lpath, warn);
    if (role.start !== 'ground' || role.auto_launch !== true) {
        err(lpath, `launch requires start:'ground' + auto_launch:true — auto_launch alone keeps the live approval only (P4B-09)`);
    }
    // D6 — a breach inside the envelope must stop the flight, never continue
    const gf = fn_isObject(ctx.handlers) ? ctx.handlers.geofence : undefined;
    if (gf !== 'rtl' && gf !== 'land') {
        err(lpath, `a launch role needs handlers.geofence 'rtl' or 'land' (resolved '${typeof gf === 'string' ? gf : 'continue'}')`);
    }
    // sources — allow-listed provenance tokens
    const spath = `${lpath}.sources`;
    if (!Array.isArray(launch.sources) || launch.sources.length === 0) {
        err(spath, `launch.sources must be a non-empty array (role names of this op, 'gcs', 'self')`);
    } else {
        for (let i = 0; i < launch.sources.length; ++i) {
            const s: unknown = launch.sources[i];
            const ipath = `${spath}[${i}]`;
            if (typeof s !== 'string' || (!ctx.roleNames.has(s) && !LAUNCH_SOURCE_TOKENS.has(s))) {
                err(ipath, `launch source ${JSON.stringify(s)} must be a role of this op, 'gcs' or 'self'`);
            } else if (s === roleName) {
                warn(ipath, `role '${roleName}' lists itself as a launch source — a sibling unit of the same role may trigger it`);
            }
        }
    }
    // missions — flight missions/templates of this role, never 'auto' approval
    const mpath = `${lpath}.missions`;
    const lib = fn_isObject(ctx.missionsLib) ? ctx.missionsLib : {};
    if (!Array.isArray(launch.missions) || launch.missions.length === 0) {
        err(mpath, `launch.missions must be a non-empty array of this role's flight missions/templates`);
    } else {
        for (let i = 0; i < launch.missions.length; ++i) {
            const mid: unknown = launch.missions[i];
            const ipath = `${mpath}[${i}]`;
            if (typeof mid !== 'string' || lib[mid] === undefined) {
                err(ipath, `launch mission ${JSON.stringify(mid)} is not a mission of role '${roleName}'`);
                continue;
            }
            const m: unknown = lib[mid];
            if (fn_isObject(m) && m.gen === undefined && fn_missionIsSensor(m)) {
                err(ipath, `launch mission '${mid}' is a sensor mission — only flight missions/templates may launch`);
            }
            if (fn_isObject(m) && m.gen !== undefined) {
                // ground-start resolves an absent approval to 'operator';
                // only an explicit 'auto' can fail - unless the operation
                // opts into automatic physical approval (MP-0518)
                if (fn_approvalIsAuto(m.approval) && !ctx.allowAutoPhysical) {
                    err(`${ipath}.approval`, `launch mission '${mid}' must have an approval of 'operator' or {auto_with_veto} — never 'auto'`);
                }
            }
        }
    }
    // area — 'op.area' or an explicit convex polygon, bounded like op.area
    const apath = `${lpath}.area`;
    if (launch.area === 'op.area') {
        if (ctx.opArea === undefined) {
            if (ctx.areaPendingBind) warn(apath, `launch.area 'op.area' names a place that is still unbound — it resolves when a site binds it`);
            else err(apath, `launch.area 'op.area' needs a declared op area`);
        }
    } else if (Array.isArray(launch.area)) {
        let ptsOk = launch.area.length >= 3 && launch.area.length <= 200;
        if (!ptsOk) {
            err(apath, `launch.area needs 3..200 points (got ${launch.area.length})`);
        }
        for (let i = 0; i < launch.area.length; ++i) {
            if (!fn_isLatLngPt(launch.area[i])) {
                err(`${apath}[${i}]`, 'a launch.area point must be [lat,lng] in range');
                ptsOk = false;
            }
        }
        if (ptsOk) {
            const poly = launch.area as LatLng[];
            if (!fn_isConvex(poly)) {
                err(apath, 'launch.area must be a convex polygon');
            } else if (fn_spanM(fn_polyToEnu(poly).pts) > GEO_MAX_REGION_M) {
                err(apath, 'launch.area must be at most 20 km across');
            } else if (ctx.opArea !== undefined) {
                const { proj, pts } = fn_polyToEnu(ctx.opArea);
                if (!poly.every((p) => fn_containsXySimple(pts, proj.toEnu(p)))) {
                    warn(apath, `launch.area is not inside op.area — the launch fence and the op boundary disagree`);
                }
            }
        }
    } else {
        err(apath, `launch.area must be 'op.area' or a polygon [[lat,lng],…] (3..200 pts)`);
    }
    // numeric ranges
    const num = (key: string, lo: number, hi: number, req: boolean): void => {
        const v: unknown = launch[key];
        if (v === undefined) {
            if (req) err(`${lpath}.${key}`, `launch.${key} is required (${lo}..${hi})`);
            return;
        }
        if (!fn_isNum(v) || v < lo || v > hi) {
            err(`${lpath}.${key}`, `launch.${key} must be a number ${lo}..${hi}`);
        }
    };
    num('max_alt_m', 10, 500, true);
    num('max_range_m', 50, 20000, true);
    num('max_flight_s', 60, 7200, true);
    num('valid_for_s', 60, 86400, false);
    if (launch.min_bat !== undefined) {
        if (!fn_isNum(launch.min_bat) || launch.min_bat < 20 || launch.min_bat > 100) {
            err(`${lpath}.min_bat`, 'launch.min_bat must be a battery percent in 20..100');
        } else if (ctx.launchMinBat !== undefined && launch.min_bat < ctx.launchMinBat) {
            warn(`${lpath}.min_bat`, `launch.min_bat ${launch.min_bat} < params.launch_min_bat ${ctx.launchMinBat} — the vehicle uses the max of both`);
        }
    }
    if (launch.max_launches !== undefined &&
        (!fn_isInt(launch.max_launches) || launch.max_launches < 1 || launch.max_launches > 3)) {
        err(`${lpath}.max_launches`, 'launch.max_launches must be an integer 1..3');
    }
    // the role's reserved layer must fit under the ceiling
    if (fn_isNum(launch.max_alt_m) && typeof role.layer === 'number' && ctx.altLayers !== undefined) {
        const layerAlt = ctx.altLayers.base + (role.layer as number) * ctx.altLayers.step;
        if (layerAlt > (launch.max_alt_m as number)) {
            err(`${lpath}.max_alt_m`, `the role's layer altitude ${layerAlt} m (base + layer·step) exceeds launch.max_alt_m ${launch.max_alt_m}`);
        }
    }
}

/**
 * P4B-01/P4B-07 — `p_layers` is op.alt_layers.count when declared; a role's
 * `layer` must be inside it. `p_usedLayers` carries one role's layers across
 * the roles loop so a claimed layer is reserved to one role.
 */
function fn_validateRole(role: unknown, path: string, roleName: string, registry: CapRegistry,
    p_layers: number | undefined, p_usedLayers: Set<number>,
    p_lctx: RoleLaunchCtx, err: Sink, warn: Sink): void {
    if (!fn_isObject(role)) {
        err(path, 'role must be an object {count, vehicle?, requires?}');
        return;
    }
    fn_warnUnknownKeys(role, ROLE_KEYS, path, warn);
    const count = role.count;
    if (fn_isInt(count)) {
        if (count < 1) err(`${path}.count`, 'count must be an integer >= 1');
    } else if (fn_isObject(count)) {
        fn_warnUnknownKeys(count, COUNT_KEYS, `${path}.count`, warn);
        const min = count.min;
        const max = count.max;
        if (!fn_isInt(min) || min < 1) err(`${path}.count.min`, 'count.min must be an integer >= 1');
        if (!fn_isInt(max) || max < 1) err(`${path}.count.max`, 'count.max must be an integer >= 1');
        if (fn_isInt(min) && fn_isInt(max) && min >= 1 && max >= 1 && min > max) {
            err(`${path}.count`, `count requires min <= max (got ${min} > ${max})`);
        }
    } else {
        err(`${path}.count`, 'count is required: integer >= 1, or {min, max}');
    }
    if (role.vehicle !== undefined && (typeof role.vehicle !== 'string' || !VEHICLE_TYPES.has(role.vehicle))) {
        err(`${path}.vehicle`, `vehicle must be one of ${[...VEHICLE_TYPES].join('|')}`);
    }
    if (role.requires !== undefined) {
        if (!Array.isArray(role.requires) || role.requires.some((r) => typeof r !== 'string')) {
            err(`${path}.requires`, 'requires must be an array of capability namespace strings');
        } else {
            // TASK-05: each entry must be a namespace the registry knows —
            // a unit registry's namespaces (adverts + bridge stubs) or the
            // Phase-1 stub's (TASK-P3-04)
            const known = registry.namespaces();
            for (let i = 0; i < role.requires.length; ++i) {
                const ns = role.requires[i] as string;
                // MP-0215: a cam-scoped family base (perceive) is served
                // when any perceive_<cam> member exists
                if (!known.has(ns) && fn_nsFamily(registry, ns).length === 0) {
                    err(`${path}.requires[${i}]`, registry.source === 'unit'
                        ? `unknown capability namespace '${ns}' on unit ${registry.unit ?? 'unit'}`
                        : `unknown capability namespace '${ns}' (Phase 1 stub)`);
                }
            }
        }
    }
    // P4B-01/P4B-07 — a static role has no flight lane: no start state,
    // no auto_launch, no altitude layer, no launch envelope.
    if (role.vehicle === 'static') {
        for (const key of ['start', 'auto_launch', 'layer', 'launch']) {
            if (role[key] !== undefined) {
                err(`${path}.${key}`, `'${key}' is not allowed on a static role — it has no flight lane`);
            }
        }
    }
    if (role.start !== undefined && (typeof role.start !== 'string' || !ROLE_STARTS.has(role.start))) {
        err(`${path}.start`, `start must be one of ${[...ROLE_STARTS].join('|')} (default 'air' — takeoff is part of the first mission)`);
    }
    if (role.auto_launch !== undefined && typeof role.auto_launch !== 'boolean') {
        err(`${path}.auto_launch`, 'auto_launch must be true|false');
    } else if (role.auto_launch === true && role.start !== 'ground') {
        err(`${path}.auto_launch`, `auto_launch applies to start 'ground' only — an air-started role is already airborne`);
    }
    if (role.layer !== undefined) {
        if (!fn_isInt(role.layer) || role.layer < 0) {
            err(`${path}.layer`, 'layer must be an integer >= 0');
        } else if (p_layers === undefined) {
            err(`${path}.layer`, 'layer needs a declared op.alt_layers');
        } else if (role.layer >= p_layers) {
            err(`${path}.layer`, `layer ${role.layer} out of range — alt_layers declares ${p_layers} layers (0..${p_layers - 1})`);
        } else if (p_usedLayers.has(role.layer)) {
            err(`${path}.layer`, `layer ${role.layer} is already claimed by another role`);
        } else {
            p_usedLayers.add(role.layer);
        }
    }
    fn_validateRoleLaunch(role, roleName, path, p_lctx, err, warn);
}

/* ------------------------------------------------------------------ *
 *  validateOperation                                                   *
 * ------------------------------------------------------------------ */

/**
 * Map an advert param type to the operation's payloadType vocabulary
 * (geo|number|string|boolean). array/object and mixed unions have no
 * equivalent — undefined skips the shape comparison for that field.
 */
function fn_capPayloadType(p: CapParam): string | undefined {
    const types = p.type === undefined ? [] : (Array.isArray(p.type) ? p.type : [p.type]);
    if (types.length === 0) return undefined;
    const map = (t: string): string | undefined => {
        if (t === 'bool') return 'boolean';
        if (t === 'int' || t === 'number') return 'number';
        if (t === 'string') return 'string';
        if (t === 'geo') return 'geo';
        if (t === 'enum') {
            const vals = p.values ?? [];
            if (vals.length > 0 && vals.every((v) => typeof v === 'string')) return 'string';
            if (vals.length > 0 && vals.every((v) => typeof v === 'number')) return 'number';
        }
        return undefined;
    };
    const first = map(types[0]);
    if (first === undefined) return undefined;
    return types.every((t) => map(t) === first) ? first : undefined;
}

/**
 * MP-0334 (MR-B2) — op.inputs + '$input.<name>' references (INP rules):
 *   INP-001  error    a ref names no declared input
 *   INP-002  warning  a declared input is never referenced (REQ-002's
 *                     shape — intent vs derived truth)
 *   INP-003  error    a ref outside an action `with` resource param
 *   INP-004  error    the marker embedded in a larger/ill-formed string
 *   INP-005  error    a malformed declaration (name/kind/role/default)
 */
function fn_validateInputs(doc: Record<string, unknown>, roleNames: ReadonlySet<string>, err: Sink, warn: Sink): void {
    const declared = new Set<string>();
    const inputs = doc.inputs;
    if (inputs !== undefined) {
        if (!fn_isObject(inputs)) {
            err('inputs', 'inputs must be an object {name: {kind, role, why?, default?}}');
        } else {
            for (const name of Object.keys(inputs)) {
                const ipath = `inputs.${name}`;
                if (!RE_INPUT_NAME.test(name)) {
                    err(ipath, `input name '${name}' must match ${RE_INPUT_NAME.source} (INP-005)`);
                }
                const decl = inputs[name];
                if (!fn_isObject(decl)) {
                    err(ipath, 'an input declaration must be an object {kind, role, why?, default?} (INP-005)');
                    continue;
                }
                fn_warnUnknownKeys(decl, INPUT_KEYS, ipath, warn);
                if (typeof decl.kind !== 'string'
                    || (!RE_INPUT_KIND.test(decl.kind) && !RE_INPUT_ACTION_KIND.test(decl.kind))) {
                    err(`${ipath}.kind`, `input kind must be '<ns>.<resource-class>' matching ${RE_INPUT_KIND.source} or '*.<resource-class>' matching ${RE_INPUT_ACTION_KIND.source} (INP-005)`);
                }
                if (typeof decl.role !== 'string' || !RE_ID.test(decl.role)) {
                    err(`${ipath}.role`, `input role must be a role name matching ${RE_ID.source} (INP-005)`);
                } else if (!roleNames.has(decl.role)) {
                    err(`${ipath}.role`, `input '${name}' binds role '${decl.role}' — not declared in op.roles (INP-005)`);
                }
                if (decl.why !== undefined && typeof decl.why !== 'string') {
                    err(`${ipath}.why`, 'why must be a string (INP-005)');
                }
                if (decl.default !== undefined && typeof decl.default !== 'string') {
                    err(`${ipath}.default`, 'default must be a string resource key (INP-005)');
                }
                declared.add(name);
            }
        }
    }

    // '$input.<name>' references — whole-string values on action `with`
    // resource params (the INPUT_RESOURCE_PARAMS vocabulary) and, for
    // '*.<class>' output roles, the action `do` leaf itself (MP-0419)
    const sites: InputRefSite[] = [];
    fn_scanInputRefs(doc, '', sites);
    const used = new Set<string>();
    for (const s of sites) {
        if (s.malformed) {
            err(s.path, `'$input.' refs are whole values only — no interpolation (INP-004)`);
            continue;
        }
        const isDoSlot = fn_inputDoSlot(s.path);
        if (!fn_inputSlot(s.path) && !isDoSlot) {
            err(s.path, `'$input.${s.name}' is only allowed inside an action 'with' resource param (${[...INPUT_RESOURCE_PARAMS].join('/')}) or as an action 'do' output role (INP-003)`);
            continue;
        }
        if (s.name === undefined || !declared.has(s.name)) {
            err(s.path, `input ref '$input.${s.name}' is not declared in op.inputs (INP-001)`);
            continue;
        }
        // MP-0419 (D-0031) kind/slot coupling: a `do` ref names a
        // '*.<class>' output role (resolves to '<ns>.<key>'); a `with`
        // ref names a concrete '<ns>.<class>' resource (a bare key).
        const decl = (inputs as Record<string, unknown>)[s.name];
        const wildcard = fn_isObject(decl)
            && typeof decl.kind === 'string' && fn_inputKindWildcard(decl.kind);
        if (isDoSlot !== wildcard) {
            err(s.path, isDoSlot
                ? `do: '$input.${s.name}' must name an output-role input — kind '*.<resource-class>' (INP-006)`
                : `with param '$input.${s.name}' names a '*.<class>' output role — it resolves to '<ns>.<key>', not a bare resource key (INP-006)`);
            continue;
        }
        used.add(s.name);
    }
    for (const name of declared) {
        if (!used.has(name)) {
            warn(`inputs.${name}`, `input '${name}' is declared but never referenced — declare the intent or drop it (INP-002)`);
        }
    }
}

export function validateOperation(p_doc: unknown, p_opts?: { registry?: CapRegistry; registryRole?: string }): ValidationResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err: Sink = (path, message) => { errors.push({ path, message }); };
    const warn: Sink = (path, message) => { warnings.push({ path, message }); };
    const registry = p_opts?.registry ?? fn_registryFromStub();
    // when the registry belongs to ONE bound unit (fleet compile), only
    // that unit's role is checked against it — every other role keeps
    // the Phase-1 stub, so a unit's advert can never fail roles it is
    // not bound to
    const c_scopedRole = p_opts?.registryRole;
    const c_stub = (c_scopedRole !== undefined && registry.source !== 'stub')
        ? fn_registryFromStub() : registry;
    const fn_roleRegistry = (name: string): CapRegistry =>
        (c_scopedRole === undefined || name === c_scopedRole) ? registry : c_stub;

    if (!fn_isObject(p_doc)) {
        err('', 'operation document must be an object');
        return { ok: false, errors, warnings };
    }
    const doc = p_doc;

    fn_scanExpressions(doc, '', err, fn_buildExprAllowance(doc));
    fn_warnUnknownKeys(doc, ROOT_KEYS, '', warn);

    // Envelope — fileType/schema typos are errors, not warnings.
    if (doc.fileType !== FILE_TYPE) {
        err('fileType', `fileType must be "${FILE_TYPE}"`);
    }
    if (doc.schema !== SCHEMA_ID) {
        err('schema', `schema must be "${SCHEMA_ID}"`);
    }
    if (typeof doc.op !== 'string' || !RE_ID.test(doc.op)) {
        err('op', `op is required and must match ${RE_ID.source}`);
    }
    if (doc.comment !== undefined && typeof doc.comment !== 'string') {
        err('comment', 'comment must be a string');
    }
    if (doc.params !== undefined) {
        fn_validateParams(doc.params, 'params', err);
    }
    // P4B-07/P4B-09 — typed operation params used by the allocator,
    // deconfliction and the approval grant.
    let approvalTimeoutS = DEFAULT_APPROVAL_TIMEOUT_S;
    let minVsepM = DEFAULT_MIN_VSEP_M;
    if (fn_isObject(doc.params)) {
        const p = doc.params;
        const numParam = (key: string): number | undefined => {
            const v = p[key];
            if (v === undefined) return undefined;
            if (!fn_isNum(v) || v <= 0) {
                err(`params.${key}`, `params.${key} must be a number > 0`);
                return undefined;
            }
            return v;
        };
        numParam('min_hsep_m');
        const vsep = numParam('min_vsep_m');
        if (vsep !== undefined) minVsepM = vsep;
        const ato = numParam('approval_timeout_s');
        if (ato !== undefined) approvalTimeoutS = ato;
        const bat = p.launch_min_bat;
        if (bat !== undefined && (!fn_isNum(bat) || bat <= 0 || bat > 100)) {
            err('params.launch_min_bat', `launch_min_bat must be a battery percent in 0..100 (default ${DEFAULT_LAUNCH_MIN_BAT})`);
        }
        if (p.sep_policy !== undefined && p.sep_policy !== 'alert' && p.sep_policy !== 'block_new') {
            err('params.sep_policy', `sep_policy must be 'alert' | 'block_new' (default 'alert')`);
        }
        // P5-03 — SAF-020 opt-out flag (the verifier warns when it is set).
        if (p.allow_auto_physical !== undefined && typeof p.allow_auto_physical !== 'boolean') {
            err('params.allow_auto_physical', 'allow_auto_physical must be a boolean (default false)');
        }
    }
    // MP-0518 — the signed-plan opt-in: a ground-start auto_launch role's
    // template may carry approval:'auto' (the supervisor gates the launch
    // on the template's prechecks and journals the decision).
    const allowAutoPhysical = fn_isObject(doc.params) && doc.params.allow_auto_physical === true;

    // MP-0522 — op.params rides the package only on de.package/2.3+
    // (a template op): surfaces declared on an op with no gen mission
    // never ship, so surface_contains would always answer null.
    if (fn_isObject(doc.params) && fn_isObject(doc.params.surfaces)) {
        let hasTemplate = false;
        if (fn_isObject(doc.missions)) {
            for (const lib of Object.values(doc.missions)) {
                if (!fn_isObject(lib)) continue;
                for (const m of Object.values(lib)) {
                    if (fn_isObject(m) && m.gen !== undefined) {
                        hasTemplate = true;
                        break;
                    }
                }
                if (hasTemplate) break;
            }
        }
        if (!hasTemplate) {
            warn('params.surfaces',
                'params.surfaces is declared but no mission is a template (gen) — surfaces only reach the package on de.package/2.3+, so surface_contains will find nothing');
        }
    }

    // Declared events — collected before missions so steps can reference them.
    const declared = new Set<string>();
    // P4F-01 — declared facts: persist:'run' plus every target detection.
    const sticky = new Set<string>();
    // P4B-01 — declared target classes and target-bearing events (a
    // sys.target_* event or one whose payload names 'tgt' or which is a
    // detection). Trigger 'when'/once_per and expression roots need them.
    const targetClasses = new Set<string>();
    const targetEvents = new Set<string>(['sys.target_new', 'sys.target_update', 'sys.target_state', 'sys.target_lost']);
    const servesReqs: { event: string; cls: string; path: string }[] = [];
    if (doc.events !== undefined) {
        if (!fn_isObject(doc.events)) {
            err('events', 'events must be an object {name: {payload?}}');
        } else {
            for (const name of Object.keys(doc.events)) {
                const epath = `events.${name}`;
                if (RE_V1_EVENT.test(name)) {
                    // Legal: the v1 importer (TASK-07) declares every v1.<int> it sees.
                    declared.add(name);
                } else if (!RE_EVENT.test(name)) {
                    err(epath, `event name '${name}' must match ${RE_EVENT.source}`);
                } else if (RE_RESERVED_NS.test(name)) {
                    // Safety: a declared op.start could be emitted by a plan and
                    // re-activate every op.start mission. System namespaces are
                    // never declared (only v1.<int> is allowed, above).
                    err(epath, `event '${name}' is in a reserved namespace (op.*, sys.*, v1.*) — only v1.<int> may be declared`);
                } else {
                    declared.add(name);
                }
                const decl = doc.events[name];
                if (!fn_isObject(decl)) {
                    err(epath, 'event declaration must be an object {payload?}');
                    continue;
                }
                fn_warnUnknownKeys(decl, EVENT_DECL_KEYS, epath, warn);
                if (decl.payload !== undefined) {
                    if (!fn_isObject(decl.payload)) {
                        err(`${epath}.payload`, 'payload must be an object {field: type}');
                    } else {
                        for (const f of Object.keys(decl.payload)) {
                            const t = decl.payload[f];
                            if (typeof t !== 'string' || !PAYLOAD_TYPES.has(t)) {
                                err(`${epath}.payload.${f}`, `payload type '${JSON.stringify(t)}' must be one of ${[...PAYLOAD_TYPES].join('|')}`);
                            }
                        }
                    }
                }
                // TASK-P3-04: a declared event that matches an advertised
                // <ns>.<ev> gets its payload shape compared to the advert —
                // a different shape is a warning, not an error
                const capEvent = registry.event(name);
                if (capEvent !== undefined && fn_isObject(decl.payload)) {
                    const advPayload = capEvent.payload ?? {};
                    for (const f of Object.keys(decl.payload)) {
                        const t = decl.payload[f];
                        if (typeof t !== 'string' || !PAYLOAD_TYPES.has(t)) continue;
                        const adv = advPayload[f];
                        if (adv === undefined) {
                            warn(`${epath}.payload.${f}`, `field is not in the advertised '${name}' event payload`);
                        } else {
                            const want = fn_capPayloadType(adv);
                            if (want !== undefined && want !== t) {
                                warn(`${epath}.payload.${f}`, `declared '${t}' but the '${name}' advert says '${want}'`);
                            }
                        }
                    }
                    for (const f of Object.keys(advPayload)) {
                        const adv = advPayload[f];
                        if (adv.optional !== true && adv.default === undefined && decl.payload[f] === undefined) {
                            warn(`${epath}.payload`, `advertised field '${f}' of '${name}' is not declared`);
                        }
                    }
                }
                // P4A-02 — event lifetime and detection target.
                if (decl.ttl_s !== undefined && (!fn_isInt(decl.ttl_s) || decl.ttl_s < 1 || decl.ttl_s > 86400)) {
                    err(`${epath}.ttl_s`, 'ttl_s must be an integer in 1..86400 (seconds, default 300)');
                }
                if (decl.target !== undefined) {
                    if (typeof decl.target !== 'string' || !RE_ID.test(decl.target)) {
                        err(`${epath}.target`, `target must be a class name matching ${RE_ID.source}`);
                    } else {
                        targetClasses.add(decl.target);
                    }
                    targetEvents.add(name);
                    // a detection must carry where — the world model needs pos.
                    if (!fn_isObject(decl.payload) || decl.payload.pos !== 'geo') {
                        err(`${epath}.payload.pos`, `event '${name}' has a target — its payload must declare pos:'geo' (unc_m/conf:'number' optional)`);
                    }
                }
                // B4-02 — classes: the detector labels that count for this
                // target. Valid only with 'target'; a non-empty array of
                // distinct strings, each 1-64 chars.
                if (decl.classes !== undefined) {
                    const cpath = `${epath}.classes`;
                    if (decl.target === undefined) {
                        err(cpath, `classes on event '${name}' requires a target — it is the accepted-label list for that class`);
                    }
                    if (!Array.isArray(decl.classes) || decl.classes.length === 0) {
                        err(cpath, `classes must be a non-empty array of detector labels`);
                    } else {
                        const seen = new Set<string>();
                        for (const c of decl.classes) {
                            if (typeof c !== 'string' || c.length < 1 || c.length > 64) {
                                err(cpath, `each classes entry must be a string of 1-64 chars`);
                                break;
                            }
                            if (seen.has(c)) {
                                err(cpath, `duplicate classes entry '${c}'`);
                            }
                            seen.add(c);
                        }
                    }
                }
                // P4B-08 — an event can serve a target class; it must carry
                // the target's tid in its payload.
                if (decl.serves !== undefined) {
                    if (typeof decl.serves !== 'string' || !RE_ID.test(decl.serves)) {
                        err(`${epath}.serves`, `serves must be a target class name matching ${RE_ID.source}`);
                    } else {
                        servesReqs.push({ event: name, cls: decl.serves, path: `${epath}.serves` });
                    }
                    if (!fn_isObject(decl.payload) || decl.payload.tid !== 'string') {
                        err(`${epath}.payload.tid`, `event '${name}' serves a target — its payload must declare tid:'string'`);
                    }
                }
                // an event payload that carries a target handle ('tgt') is
                // target-bearing for expression roots and once_per 'target'.
                if (fn_isObject(decl.payload) && decl.payload.tgt !== undefined) {
                    targetEvents.add(name);
                }
                // P4F-01 — facts: persist:'run' (explicit) or a target
                // detection (implicit). One meaning only: a fact has no
                // ttl_s; a detection can never be a 'ttl' signal.
                if (decl.persist !== undefined && decl.persist !== 'run' && decl.persist !== 'ttl') {
                    err(`${epath}.persist`, `persist must be 'run' | 'ttl' (default 'ttl')`);
                }
                const isFact = decl.persist === 'run' || decl.target !== undefined;
                if (decl.persist === 'run' && decl.ttl_s !== undefined) {
                    err(`${epath}.ttl_s`, `persist:'run' forbids ttl_s — a fact never expires during the run (E_STICKY_TTL)`);
                }
                if (decl.persist === 'ttl' && decl.target !== undefined) {
                    err(`${epath}.persist`, `event '${name}' has a target — detections are facts; persist:'ttl' is not allowed (E_STICKY_TARGET_TTL)`);
                } else if (decl.target !== undefined && decl.ttl_s !== undefined) {
                    warn(`${epath}.ttl_s`, `ttl_s on detection '${name}' is ignored — target events are facts that never expire`);
                }
                if (isFact) {
                    sticky.add(name);
                    // a fact keeps its payload — the store must bound it.
                    if (!fn_isObject(decl.payload)) {
                        err(`${epath}.payload`, `fact '${name}' must declare its payload so receivers can bound it (E_STICKY_PAYLOAD)`);
                    } else if (fn_estPayloadBytes(decl.payload) > 2048) {
                        err(`${epath}.payload`, `fact '${name}' payload estimate exceeds 2048 bytes — thin DE links bound a fact's size (E_STICKY_PAYLOAD)`);
                    }
                }
            }
        }
    }
    // P4F-01 — X4: the operation may name at most 64 facts.
    if (sticky.size > 64) {
        err('events', `more than 64 sticky events declared (${sticky.size}) — the fact store is bounded (E_STICKY_COUNT)`);
    }
    // P4B-08 — serves names a declared target class.
    for (const req of servesReqs) {
        if (!targetClasses.has(req.cls)) {
            err(req.path, `event '${req.event}' serves '${req.cls}' — no event declares target:'${req.cls}'`);
        }
    }

    // MP-0297/0298 — named place declarations: {name: {type, hint?,
    // placeholder?, bound_hash?, geometry?}}. Geometry is OPTIONAL here —
    // the site file supplies it at bind; a declaration is 'bound' when
    // its kind's geometry is present and well-formed and placeholder is
    // not set. References are checked at each '@name' slot; op.area's
    // ref (DE-0001) resolves against this map too, so it builds first.
    const places = new Map<string, { type: string; bound: boolean; pos3: boolean; alt?: number }>();
    if (doc.places !== undefined) {
        if (!fn_isObject(doc.places)) {
            err('places', 'places must be an object {name: place declaration}');
        } else {
            for (const name of Object.keys(doc.places)) {
                const ppath = `places.${name}`;
                if (!RE_ID.test(name)) {
                    err(ppath, `place name '${name}' must match ${RE_ID.source} (E_PLACE_DECL)`);
                }
                const decl = doc.places[name];
                if (!fn_isObject(decl)) {
                    err(ppath, 'a place declaration must be an object {type, hint?, geometry?} (E_PLACE_DECL)');
                    continue;
                }
                fn_warnUnknownKeys(decl, PLACE_KEYS, ppath, warn);
                let kind = '';
                if (typeof decl.type !== 'string' || !PLACE_KINDS.has(decl.type)) {
                    err(`${ppath}.type`, `place type must be one of ${[...PLACE_KINDS].join('|')} (E_PLACE_DECL)`);
                } else {
                    kind = decl.type;
                }
                if (decl.hint !== undefined
                    && (typeof decl.hint !== 'string' || !PLACE_HINTS.has(decl.hint))) {
                    err(`${ppath}.hint`, `place hint must be one of ${[...PLACE_HINTS].join('|')} (E_PLACE_DECL)`);
                }
                if (decl.hint === 'home' && kind !== '' && kind !== 'point') {
                    // MP-0405 — fn_homePlacePos honours a point only; warn
                    // (not error) so an older file still loads
                    warn(`${ppath}.hint`, `hint 'home' on a ${kind} place is ignored — only a point may carry it`);
                }
                if (decl.placeholder !== undefined && typeof decl.placeholder !== 'boolean') {
                    err(`${ppath}.placeholder`, 'placeholder must be a boolean (E_PLACE_DECL)');
                }
                if (decl.bound_hash !== undefined && typeof decl.bound_hash !== 'string') {
                    err(`${ppath}.bound_hash`, 'bound_hash must be a string (E_PLACE_DECL)');
                }
                const geo = kind === '' ? { bound: false, pos3: false }
                    : fn_placeDeclBound(decl, kind, ppath, err, warn);
                places.set(name, {
                    type: kind,
                    bound: geo.bound && decl.placeholder !== true,
                    pos3: geo.pos3,
                    alt: geo.alt,
                });
            }
        }
    }

    // P4B-01/DE-0001 — the operation area: a convex polygon, 3..200
    // points, implicitly closed, at most 20 km across (bounded like
    // Phase 1 areas) — or a '@name' polygon place; the op.area bounds
    // rules apply through the declaration's bound geometry so the
    // resolved op matches an inline polygon exactly.
    let hasArea = false;
    let opAreaPoly: LatLng[] | undefined;
    // DE-0001/D-0016 — set when op.area is a declared-but-unbound '@name'
    // ref: 'op.area' dependents warn instead of erroring (unbound-ref rule)
    let areaPendingBind = false;
    if (doc.area !== undefined) {
        if (fn_checkPlaceSlot(doc.area, 'area', PLACE_SLOT_POLY, 'op area', places, err, warn)) {
            // a '@name' ref — fn_checkPlaceSlot guarantees a bound
            // polygon declaration, so its points are the boundary
            const decl = fn_isObject(doc.places)
                ? (doc.places as Record<string, unknown>)[(doc.area as string).slice(1)]
                : undefined;
            const pts = fn_isObject(decl) ? (decl as Record<string, unknown>).points : undefined;
            if (Array.isArray(pts) && pts.length >= 3) {
                const poly = pts as LatLng[];
                if (!fn_isConvex(poly)) {
                    err('area', 'area must be a convex polygon (concave/self-intersecting areas are Phase 7)');
                } else if (fn_spanM(fn_polyToEnu(poly).pts) > GEO_MAX_REGION_M) {
                    err('area', 'area must be at most 20 km across');
                } else {
                    hasArea = true;
                    opAreaPoly = poly;
                }
            } else {
                const c_areaDecl = places?.get((doc.area as string).slice(1));
                areaPendingBind = c_areaDecl !== undefined && !c_areaDecl.bound
                    && PLACE_SLOT_POLY.includes(c_areaDecl.type);
            }
        } else if (!Array.isArray(doc.area)) {
            err('area', 'area must be an array of [lat,lng] points (3..200, convex, at most 20 km across)');
        } else {
            let ptsOk = doc.area.length >= 3 && doc.area.length <= 200;
            if (!ptsOk) {
                err('area', `area needs 3..200 points (got ${doc.area.length})`);
            }
            for (let i = 0; i < doc.area.length; ++i) {
                if (!fn_isLatLngPt(doc.area[i])) {
                    err(`area[${i}]`, 'an area point must be [lat,lng] in range');
                    ptsOk = false;
                }
            }
            if (ptsOk) {
                const poly = doc.area as LatLng[];
                if (!fn_isConvex(poly)) {
                    err('area', 'area must be a convex polygon (concave/self-intersecting areas are Phase 7)');
                } else if (fn_spanM(fn_polyToEnu(poly).pts) > GEO_MAX_REGION_M) {
                    err('area', 'area must be at most 20 km across');
                } else {
                    hasArea = true;
                    opAreaPoly = poly;
                }
            }
        }
    }

    // P4B-07 — altitude layers: {base, step, count}; step >= min_vsep_m so
    // two layers never put lanes within the vertical separation minimum.
    let altLayersCount: number | undefined;
    if (doc.alt_layers !== undefined) {
        const al = doc.alt_layers;
        if (!fn_isObject(al)) {
            err('alt_layers', 'alt_layers must be an object {base, step, count}');
        } else {
            fn_warnUnknownKeys(al, ALT_LAYERS_KEYS, 'alt_layers', warn);
            if (!fn_isNum(al.base) || al.base <= 0) {
                err('alt_layers.base', 'alt_layers.base must be a number > 0 (metres, relative frame)');
            }
            if (!fn_isNum(al.step) || al.step <= 0) {
                err('alt_layers.step', 'alt_layers.step must be a number > 0 (metres)');
            } else if (al.step < minVsepM) {
                err('alt_layers.step', `alt_layers.step ${al.step} < min_vsep_m ${minVsepM} — layers must satisfy vertical separation`);
            }
            if (!fn_isInt(al.count) || al.count < 1 || al.count > 64) {
                err('alt_layers.count', 'alt_layers.count must be an integer 1..64');
            } else {
                altLayersCount = al.count;
            }
        }
    }

    // P4B-08 — confirm: per-class confirmation policies. Each key must be a
    // declared target class; the policy is operator_confirm |
    // k_sources_within (k, d_m) | auto | {auto_with_veto: s}.
    if (doc.confirm !== undefined) {
        if (!fn_isObject(doc.confirm)) {
            err('confirm', 'confirm must be an object {<target class>: policy}');
        } else {
            for (const cls of Object.keys(doc.confirm)) {
                const cpath = `confirm.${cls}`;
                if (!targetClasses.has(cls)) {
                    err(cpath, `confirm class '${cls}' is not a declared target class — an event must declare target:'${cls}'`);
                }
                const pol = doc.confirm[cls];
                if (!fn_isObject(pol)) {
                    err(cpath, 'a confirm policy must be an object {policy, k?, d_m?, min_conf?} or {auto_with_veto: s}');
                    continue;
                }
                fn_warnUnknownKeys(pol, CONFIRM_KEYS, cpath, warn);
                const hasVeto = pol.auto_with_veto !== undefined;
                if (pol.policy !== undefined) {
                    if (hasVeto) {
                        err(cpath, `a confirm policy cannot combine 'policy' with 'auto_with_veto'`);
                    }
                    if (typeof pol.policy !== 'string' || !CONFIRM_POLICY_NAMES.has(pol.policy)) {
                        err(`${cpath}.policy`, `policy must be one of ${[...CONFIRM_POLICY_NAMES].join('|')}`);
                    }
                } else if (!hasVeto) {
                    err(cpath, `a confirm policy needs 'policy' (${[...CONFIRM_POLICY_NAMES].join('|')}) or 'auto_with_veto'`);
                }
                if (hasVeto && (!fn_isNum(pol.auto_with_veto) || pol.auto_with_veto <= 0)) {
                    err(`${cpath}.auto_with_veto`, 'auto_with_veto must be seconds > 0');
                }
                if (pol.policy === 'k_sources_within') {
                    if (!fn_isInt(pol.k) || pol.k < 1) {
                        err(`${cpath}.k`, `policy 'k_sources_within' requires k (integer >= 1)`);
                    }
                    if (!fn_isNum(pol.d_m) || pol.d_m <= 0) {
                        err(`${cpath}.d_m`, `policy 'k_sources_within' requires d_m (metres > 0)`);
                    }
                }
                if (pol.min_conf !== undefined && (!fn_isNum(pol.min_conf) || pol.min_conf < 0 || pol.min_conf > 1)) {
                    err(`${cpath}.min_conf`, 'min_conf must be a number in 0..1');
                }
            }
        }
    }

    // MP-0297 — AI-authored assumptions: {id, text} entries the operator
    // acknowledges before deploy (D4a turns them into ack-gated findings).
    if (doc.assumptions !== undefined) {
        if (!Array.isArray(doc.assumptions)) {
            err('assumptions', 'assumptions must be an array of {id, text}');
        } else {
            const seenAsm = new Set<string>();
            for (let i = 0; i < doc.assumptions.length; ++i) {
                const apath = `assumptions[${i}]`;
                const a = doc.assumptions[i];
                if (!fn_isObject(a)) {
                    err(apath, 'an assumption must be an object {id, text}');
                    continue;
                }
                fn_warnUnknownKeys(a, ASSUMPTION_KEYS, apath, warn);
                if (typeof a.id !== 'string' || !RE_ID.test(a.id)) {
                    err(`${apath}.id`, `assumption id must match ${RE_ID.source}`);
                } else if (seenAsm.has(a.id)) {
                    err(`${apath}.id`, `duplicate assumption id '${a.id}'`);
                } else {
                    seenAsm.add(a.id);
                }
                if (typeof a.text !== 'string' || a.text.length === 0) {
                    err(`${apath}.text`, 'assumption text must be a non-empty string');
                }
            }
        }
    }

    // Roles.
    const roles = fn_isObject(doc.roles) ? doc.roles : undefined;
    if (doc.roles !== undefined && !fn_isObject(doc.roles)) {
        err('roles', 'roles must be an object {name: {count, vehicle?, requires?}}');
    }
    if (roles !== undefined) {
        // P4F-04 — doc context the role's `launch` block resolves against.
        const launchCtx: RoleLaunchCtx = {
            roleNames: new Set(Object.keys(roles)),
            missionsLib: undefined,
            opArea: hasArea ? opAreaPoly : undefined,
            areaPendingBind,
            handlers: doc.handlers,
            launchMinBat: fn_isObject(doc.params) && fn_isNum(doc.params.launch_min_bat)
                ? doc.params.launch_min_bat : undefined,
            altLayers: fn_isObject(doc.alt_layers) && fn_isNum(doc.alt_layers.base)
                    && fn_isNum(doc.alt_layers.step)
                ? { base: doc.alt_layers.base, step: doc.alt_layers.step } : undefined,
            allowAutoPhysical,
        };
        // P4B-07 — altitude layers are claimed: one role owns each layer.
        const usedLayers = new Set<number>();
        for (const name of Object.keys(roles)) {
            const rpath = `roles.${name}`;
            if (!RE_ID.test(name)) {
                err(rpath, `role name '${name}' must match ${RE_ID.source}`);
            }
            launchCtx.missionsLib = fn_isObject(doc.missions) ? doc.missions[name] : undefined;
            fn_validateRole(roles[name], rpath, name, fn_roleRegistry(name), altLayersCount, usedLayers, launchCtx, err, warn);
        }
    }
    // P4A-02 — role names + max bound counts for gate conditions
    // {event, from, n}: the declared int, or count.max of {min,max}.
    const roleNames = new Set<string>(roles === undefined ? [] : Object.keys(roles));
    const roleMax: Record<string, number> = {};
    // P4A-12 — each role's declared vehicle class for the fence rules
    // ('any'/absent counts as flying: it may bind a flying vehicle).
    const roleVehicle = new Map<string, string>();
    if (roles !== undefined) {
        for (const name of Object.keys(roles)) {
            const r = roles[name];
            const c = fn_isObject(r) ? r.count : undefined;
            if (fn_isInt(c) && c >= 1) roleMax[name] = c;
            else if (fn_isObject(c) && fn_isInt(c.max) && c.max >= 1) roleMax[name] = c.max;
            roleVehicle.set(name,
                fn_isObject(r) && typeof r.vehicle === 'string' ? r.vehicle : 'any');
        }
    }

    // MP-0334 — declared bind-time inputs + '$input.<name>' references.
    fn_validateInputs(doc, roleNames, err, warn);

    // Mission libraries per role.
    const allMissionIds = new Set<string>();
    // P4A-02 — roles whose missions are ALL sensor missions (or that have
    // no missions): the operation end rule may only tell them to 'hold'.
    const sensorOnlyRoles = new Set<string>();
    if (doc.missions !== undefined) {
        if (!fn_isObject(doc.missions)) {
            err('missions', 'missions must be an object {role: {mission_id: mission}}');
        } else {
            for (const roleName of Object.keys(doc.missions)) {
                const libPath = `missions.${roleName}`;
                const lib = doc.missions[roleName];
                if (!RE_ID.test(roleName)) {
                    err(libPath, `role name '${roleName}' must match ${RE_ID.source}`);
                }
                // Rule 13 — a mission library requires a declared role.
                if (roles === undefined || roles[roleName] === undefined) {
                    err(libPath, `missions defined for undeclared role '${roleName}' — declare it in roles`);
                }
                if (!fn_isObject(lib)) {
                    err(libPath, 'mission library must be an object {mission_id: mission}');
                    continue;
                }
                // TASK-05: the role's capability namespaces, for the
                // actions[].do requires warning (undefined = undeclared role)
                const roleObj = roles === undefined ? undefined : roles[roleName];
                const libCtx: EventCtx = {
                    declared,
                    sticky,
                    roles: roleNames,
                    roleMax,
                    registry: fn_roleRegistry(roleName),
                    targetEvents,
                    targetClasses,
                    hasArea,
                    areaPendingBind,
                    approvalTimeoutS,
                    places,
                    roleRequires: fn_isObject(roleObj)
                        ? new Set<string>((Array.isArray(roleObj.requires) ? roleObj.requires : [])
                            .filter((r): r is string => typeof r === 'string'))
                        : undefined,
                };
                // SU-01: missions some branch in this library activates —
                // emit payload_from 'trigger' needs it (a branch activation
                // carries the branch's event payload).
                const branchTargets = new Set<string>();
                for (const mid of Object.keys(lib)) {
                    const m: unknown = lib[mid];
                    if (!fn_isObject(m) || !Array.isArray(m.steps)) continue;
                    for (const s of m.steps as unknown[]) {
                        if (!fn_isObject(s) || !fn_isObject(s.branch)) continue;
                        for (const key of ['then', 'else'] as const) {
                            const t: unknown = s.branch[key];
                            if (typeof t === 'string' && t !== STANDBY && lib[t] !== undefined) {
                                branchTargets.add(t);
                            }
                        }
                    }
                }
                // SU-01 claims overlap: flight nav actions and sensor
                // do/on_exit calls claim namespaces — same ns on both lanes
                // warns (flight actions satisfy the claim at runtime).
                const flightNs = new Set<string>();
                const sensorNs = new Set<string>();
                for (const mid of Object.keys(lib)) {
                    const m: unknown = lib[mid];
                    if (!fn_isObject(m) || !Array.isArray(m.steps)) continue;
                    if (fn_missionIsSensor(m)) {
                        for (const s of m.steps as unknown[]) {
                            if (fn_isObject(s) && typeof s.do === 'string') {
                                sensorNs.add(s.do.split('.')[0]);
                            }
                        }
                        if (Array.isArray(m.on_exit)) {
                            for (const x of m.on_exit as unknown[]) {
                                if (fn_isObject(x) && typeof x.do === 'string') {
                                    sensorNs.add(x.do.split('.')[0]);
                                }
                            }
                        }
                    } else {
                        for (const s of m.steps as unknown[]) {
                            if (!fn_isObject(s) || !Array.isArray(s.actions)) continue;
                            for (const a of s.actions as unknown[]) {
                                if (fn_isObject(a) && typeof a.do === 'string') {
                                    flightNs.add(a.do.split('.')[0]);
                                }
                            }
                        }
                    }
                }
                for (const mid of Object.keys(lib)) {
                    const mpath = `${libPath}.${mid}`;
                    if (!RE_ID.test(mid)) {
                        err(mpath, `mission id '${mid}' must match ${RE_ID.source}`);
                    } else if (mid === STANDBY) {
                        err(mpath, `mission id '${STANDBY}' is reserved (branch target "park at this mission's end hold")`);
                    }
                    allMissionIds.add(mid);
                    fn_validateMission(lib[mid], mpath, mid, lib, branchTargets, libCtx, err, warn);
                }
                // P4B-01/P4B-09 — template-vs-role rules: a 'static' role
                // has no flight lane for generated geometry; a ground-start
                // auto-launch role's template activation IS a launch — its
                // approval must gate it (never 'auto').
                for (const mid of Object.keys(lib)) {
                    const m: unknown = lib[mid];
                    if (!fn_isObject(m) || m.gen === undefined) continue;
                    if (fn_isObject(roleObj) && roleObj.vehicle === 'static') {
                        err(`${libPath}.${mid}.gen`, `role '${roleName}' is static — a template generates flight geometry it cannot run`);
                    }
                    // P4F-04 — a template named in the role's launch.missions
                    // launches inside the declared envelope: 'operator' or
                    // {auto_with_veto} allowed (the grant gates it), 'auto' no.
                    const inLaunchSet = fn_isObject(roleObj) && fn_isObject(roleObj.launch)
                        && Array.isArray(roleObj.launch.missions)
                        && roleObj.launch.missions.includes(mid);
                    const apprOk = inLaunchSet
                        ? m.approval === 'operator'
                            || (fn_isObject(m.approval) && m.approval.auto_with_veto !== undefined)
                        : m.approval === 'operator';
                    if (fn_isObject(roleObj) && roleObj.start === 'ground' && roleObj.auto_launch === true
                        && m.approval !== undefined && !apprOk) {
                        if (fn_approvalIsAuto(m.approval) && allowAutoPhysical) {
                            // MP-0518 — the signed-plan path: the launch is
                            // gated by the template's prechecks, not an
                            // operator. An empty precheck list leaves the
                            // launch with no operation-level gate.
                            if (!Array.isArray(m.precheck) || m.precheck.length === 0) {
                                warn(`${libPath}.${mid}.precheck`, `template '${mid}' auto-launches a ground-started role with no prechecks — the launch has no operation-level gate`);
                            }
                        } else {
                            err(`${libPath}.${mid}.approval`, `template '${mid}' launches a ground-started role — a launch approval must be 'operator'${inLaunchSet ? ' or {auto_with_veto}' : ''} (never 'auto'${inLaunchSet ? '' : ' or {auto_with_veto}'})`);
                        }
                    }
                }
                for (const ns of sensorNs) {
                    if (flightNs.has(ns)) {
                        warn(libPath, `namespace '${ns}' used by flight and sensor missions; flight actions override claims`);
                    }
                }
                // P4A-02 — a library with no flight mission is sensor-only.
                if (!Object.keys(lib).some((mid) => {
                    const m: unknown = lib[mid];
                    return fn_isObject(m) && !fn_missionIsSensor(m);
                })) {
                    sensorOnlyRoles.add(roleName);
                }
            }
        }
    }
    // P4A-02 — a declared role with no mission library has no flight lane
    // either: the operation end rule may only tell it to 'hold'.
    for (const name of roleNames) {
        const lib = fn_isObject(doc.missions) ? doc.missions[name] : undefined;
        if (lib === undefined) {
            sensorOnlyRoles.add(name);
        }
    }
    // P4A-02 — phases/end rules check wait events at root scope (no
    // roleRequires — they are not inside a role library).
    const rootCtx: EventCtx = { declared, sticky, roles: roleNames, roleMax, registry, targetEvents, targetClasses, hasArea, areaPendingBind, approvalTimeoutS };

    // Phases (no execution semantics in P1 — carried to the package).
    if (doc.phases !== undefined) {
        if (!Array.isArray(doc.phases)) {
            err('phases', 'phases must be an array of {id, missions}');
        } else {
            for (let i = 0; i < doc.phases.length; ++i) {
                const ph = doc.phases[i];
                const ppath = `phases[${i}]`;
                if (!fn_isObject(ph)) {
                    err(ppath, 'phase must be an object {id, missions}');
                    continue;
                }
                fn_warnUnknownKeys(ph, PHASE_KEYS, ppath, warn);
                if (typeof ph.id !== 'string' || !RE_ID.test(ph.id)) {
                    err(`${ppath}.id`, `phase id '${JSON.stringify(ph.id)}' must match ${RE_ID.source}`);
                }
                // P4A-02 — the event that makes the phase current (P4A-11).
                if (ph.enter_on !== undefined) {
                    fn_checkWaitEventName(ph.enter_on, `${ppath}.enter_on`, rootCtx, err, warn);
                }
                if (!Array.isArray(ph.missions)) {
                    err(`${ppath}.missions`, 'phase missions must be an array of mission ids');
                } else {
                    for (const mid of ph.missions) {
                        if (typeof mid === 'string' && !allMissionIds.has(mid)) {
                            warn(`${ppath}.missions`, `phase references unknown mission id '${mid}'`);
                        }
                    }
                }
            }
        }
    }

    // P4A-02 — the operation end rule: when one of 'on' is first seen the
    // op ends (sys.op_end) and each role runs its 'then' action.
    if (doc.end !== undefined) {
        if (!fn_isObject(doc.end)) {
            err('end', 'end must be an object {on, then}');
        } else {
            fn_warnUnknownKeys(doc.end, OP_END_KEYS, 'end', warn);
            const on = doc.end.on;
            if (typeof on === 'string') {
                fn_checkWaitEventName(on, 'end.on', rootCtx, err, warn);
            } else if (Array.isArray(on)) {
                if (on.length === 0) {
                    err('end.on', 'end.on must be an event name or a non-empty list of event names');
                }
                for (let i = 0; i < on.length; ++i) {
                    fn_checkWaitEventName(on[i], `end.on[${i}]`, rootCtx, err, warn);
                }
            } else {
                err('end.on', 'end.on is required: an event name or a non-empty list of event names');
            }
            const then = doc.end.then;
            if (!fn_isObject(then)) {
                err('end.then', 'end.then is required: {"<role>"|"*": "rtl"|"land"|"hold"}');
            } else {
                const keys = Object.keys(then);
                if (keys.length === 0) {
                    err('end.then', 'end.then must name at least one role or "*"');
                }
                for (const k of keys) {
                    const tpath = `end.then.${k}`;
                    if (k !== '*' && !roleNames.has(k)) {
                        err(tpath, `end.then '${k}' is not a declared role (or '*')`);
                        continue;
                    }
                    const v = then[k];
                    if (typeof v !== 'string' || !END_THEN_ACTIONS.has(v)) {
                        err(tpath, `end.then action must be one of ${[...END_THEN_ACTIONS].join('|')}`);
                    } else if (k !== '*' && sensorOnlyRoles.has(k) && v !== 'hold') {
                        err(tpath, `end.then '${v}' is not allowed for sensor-only role '${k}' — use 'hold' (no flight lane to land/rtl)`);
                    } else if (k === '*' && v !== 'hold') {
                        // '*' covers every unlisted role — sensor-only ones too
                        const covered = [...roleNames].filter((r) => !keys.includes(r) && sensorOnlyRoles.has(r));
                        if (covered.length > 0) {
                            err(tpath, `end.then '*': '${v}' would apply to sensor-only role(s) ${covered.map((r) => `'${r}'`).join(', ')} — list them with 'hold'`);
                        }
                    }
                }
                if (!keys.includes('*')) {
                    const unlisted = [...roleNames].filter((r) => !keys.includes(r));
                    if (unlisted.length > 0) {
                        warn('end.then', `role(s) ${unlisted.map((r) => `'${r}'`).join(', ')} have no end action and fall back to rtl (hold if sensor-only) — add them or '*'`);
                    }
                }
            }
        }
    }

    // Contingency handlers — unknown keys here are errors (typos are silent
    // dead safety rules), not forward-compat warnings.
    if (doc.handlers !== undefined) {
        if (!fn_isObject(doc.handlers)) {
            err('handlers', `handlers must be an object {${[...HANDLER_KEYS].join('|')}: action}`);
        } else {
            for (const k of Object.keys(doc.handlers)) {
                const hpath = `handlers.${k}`;
                if (!HANDLER_KEYS.has(k)) {
                    err(hpath, `unknown handler '${k}' — keys must be one of ${[...HANDLER_KEYS].join('|')}`);
                    continue;
                }
                const v = doc.handlers[k];
                // P4A-02 — 'hold_gates' is legal on peer_lost only.
                const allowed = k === 'peer_lost' ? PEER_LOST_ACTIONS : HANDLER_ACTIONS;
                if (typeof v !== 'string' || !allowed.has(v)) {
                    err(hpath, `handler '${k}' must be one of ${[...allowed].join('|')}`);
                }
            }
        }
    }

    // P4A-12 — operation geofences (role-filtered into packages by the compiler).
    if (doc.fences !== undefined) {
        fn_validateFences(doc.fences, roleVehicle, places, err, warn);
    }

    const ok = errors.length === 0;
    const result: ValidationResult = { ok, errors, warnings };
    if (ok) {
        result.operation = fn_dropRetiredPlaceHints(doc) as unknown as Operation;
    }
    return result;
}
