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
import { fn_checkParams, fn_registryFromStub, type CapRegistry } from './capRegistry';
import type { CapParam } from './capTypes';
import type { Operation } from './types';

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
const MISSION_ENDS = fn_enumSet('missionEnd');
const BACKSTOP_THENS = fn_enumSet('backstopThen');
const VEHICLE_TYPES = fn_enumSet('vehicleType');
const HANDLER_KEYS = fn_enumSet('handlerKey');
const HANDLER_ACTIONS = fn_enumSet('handlerAction');
const PAYLOAD_TYPES = fn_enumSet('payloadType');

const ROOT_KEYS = new Set(Object.keys(SCHEMA.properties));
const ROLE_KEYS = fn_allowedKeys('role');
const COUNT_KEYS = fn_allowedKeys('countRange');
const EVENT_DECL_KEYS = fn_allowedKeys('eventDecl');
const MISSION_KEYS = fn_allowedKeys('mission');
const BACKSTOP_KEYS = fn_allowedKeys('endBackstop');
const TRIGGER_OBJ_KEYS = fn_allowedKeys('triggerObj');
const STEP_KEYS = fn_allowedKeys('step');
const ACTION_KEYS = fn_allowedKeys('stepAction');
const GATE_KEYS = fn_allowedKeys('gateSpec');
const BRANCH_KEYS = fn_allowedKeys('branchSpec');
const PHASE_KEYS = fn_allowedKeys('phase');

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
 * expression marker and an error in Phase 1.
 */
function fn_scanExpressions(v: unknown, path: string, err: Sink): void {
    if (typeof v === 'string') {
        if (v.includes('${')) { // eslint-disable-line no-template-curly-in-string -- intentional literal
            // eslint-disable-next-line no-template-curly-in-string -- intentional literal
            err(path, "'${...}' expressions are reserved for Phase 4B — literals only in Phase 1");
        }
    } else if (Array.isArray(v)) {
        for (let i = 0; i < v.length; ++i) {
            fn_scanExpressions(v[i], `${path}[${i}]`, err);
        }
    } else if (fn_isObject(v)) {
        for (const k of Object.keys(v)) {
            if (k.includes('${')) { // eslint-disable-line no-template-curly-in-string -- intentional literal
                // eslint-disable-next-line no-template-curly-in-string -- intentional literal
                err(fn_join(path, k), "'${...}' expressions are reserved for Phase 4B — literals only in Phase 1");
            }
            fn_scanExpressions(v[k], fn_join(path, k), err);
        }
    }
}

/** params: literal constants only (number | string | boolean). */
function fn_validateParams(params: unknown, path: string, err: Sink): void {
    if (!fn_isObject(params)) {
        err(path, 'params must be an object of literal constants');
        return;
    }
    for (const k of Object.keys(params)) {
        const v = params[k];
        if (!(fn_isNum(v) || typeof v === 'string' || typeof v === 'boolean')) {
            err(fn_join(path, k), `param '${k}' must be a number, string or boolean literal`);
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
 *  Event-name classification                                           *
 * ------------------------------------------------------------------ */

interface EventCtx {
    declared: ReadonlySet<string>;
    /**
     * Capability namespaces listed in the enclosing role's `requires`
     * (TASK-05); undefined when the role itself is not declared.
     */
    roleRequires?: ReadonlySet<string>;
    /** capability registry action/namespace checks resolve against (TASK-P3-04). */
    registry: CapRegistry;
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
 *  Steps                                                               *
 * ------------------------------------------------------------------ */

interface StepCtx extends EventCtx {
    /** step ids seen so far in this mission (uniqueness). */
    stepIds: Set<string>;
    /** mission ids of the role library this step belongs to (branch targets). */
    missionIds: ReadonlySet<string>;
    /** id of the mission being validated (self-branch warning). */
    missionId: string;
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
        const action = (typeof a.do === 'string' && RE_EVENT.test(a.do))
            ? ctx.registry.action(a.do) : undefined;
        if (typeof a.do !== 'string' || !RE_EVENT.test(a.do)) {
            err(`${apath}.do`, `action id '${JSON.stringify(a.do)}' must match ${RE_EVENT.source} (capability namespace, e.g. camera.capture)`);
        } else if (action === undefined) {
            err(`${apath}.do`, ctx.registry.source === 'unit'
                ? `unknown action '${a.do}' on unit ${ctx.registry.unit ?? 'unit'}`
                : `unknown action '${a.do}' (Phase 1 stub)`);
        } else if (ctx.roleRequires !== undefined && !ctx.roleRequires.has(a.do.split('.')[0])) {
            warn(`${apath}.do`, `action '${a.do}' uses capability '${a.do.split('.')[0]}' — the role does not list it in requires`);
        }
        if (a.with !== undefined && !fn_isObject(a.with)) {
            err(`${apath}.with`, "'with' must be an object");
        } else if (action !== undefined && ctx.registry.source === 'unit' && action.src !== 'bridge') {
            // typed advert: check `with` params (bridge/stub entries stay untyped)
            for (const e of fn_checkParams(action, a.with).errors) {
                err(`${apath}.with.${e.path}`, e.message);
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
        fn_validatePos(step.pos, `${path}.pos`, err);
        if (NAV_NEEDS_ALT.has(navName) && Array.isArray(step.pos) && step.pos.length !== 3) {
            err(`${path}.pos`, `nav:'${navName}' requires pos [lat,lng,alt] — alt is not optional here`);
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

function fn_validateGateStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink, warn: Sink): void {
    const gate = step.gate;
    if (!fn_isObject(gate)) {
        err(`${path}.gate`, 'gate must be an object {event}');
    } else {
        fn_warnUnknownKeys(gate, GATE_KEYS, `${path}.gate`, warn);
        const ev = gate.event;
        if (typeof ev !== 'string' || ev.length === 0) {
            err(`${path}.gate.event`, 'gate.event must be a non-empty string');
        } else if (!fn_isWaitEvent(ev, ctx)) {
            err(`${path}.gate.event`, `undeclared event '${ev}' — add it to events or use a reserved name (op.*, sys.*, v1.<int>)`);
        }
    }
    if (!fn_isNum(step.timeout) || step.timeout <= 0) {
        err(`${path}.timeout`, 'gate requires timeout (number > 0, seconds)');
    }
    if (typeof step.on_timeout !== 'string' || !GATE_ON_TIMEOUT.has(step.on_timeout)) {
        err(`${path}.on_timeout`, `gate requires on_timeout ∈ ${[...GATE_ON_TIMEOUT].join('|')}`);
    }
    fn_validateHoldPos(step, 'gate', path, ctx, err);
}

/**
 * Gate/branch hold position: an explicit pos, or the position of the
 * preceding positioned nav step (TASK-04). Without either the compiler
 * cannot place the hold — reject it here, statically.
 */
function fn_validateHoldPos(step: Record<string, unknown>, kind: string, path: string, ctx: StepCtx, err: Sink): void {
    if (step.pos !== undefined) {
        fn_validatePos(step.pos, `${path}.pos`, err);
        ctx.hasPos = true;
    } else if (!ctx.hasPos) {
        err(`${path}.pos`, `${kind} '${step.id}' has no position — give it pos, or put a positioned nav step (not rtl) before it`);
    }
    fn_validateRadius(step, path, err);
}

function fn_validateEmitStep(step: Record<string, unknown>, path: string, ctx: StepCtx, err: Sink): void {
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
        const ev = branch.if_event;
        if (typeof ev !== 'string' || ev.length === 0) {
            err(`${path}.branch.if_event`, 'branch.if_event must be a non-empty string');
        } else if (!fn_isWaitEvent(ev, ctx)) {
            err(`${path}.branch.if_event`, `undeclared event '${ev}' — add it to events or use a reserved name (op.*, sys.*, v1.<int>)`);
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
    } else if (step.on_timeout === 'else' && (!fn_isObject(step.branch) || step.branch.else === undefined)) {
        err(`${path}.on_timeout`, `on_timeout 'else' requires branch.else to be present`);
    }
    if (ctx.index !== ctx.count - 1) {
        err(path, `branch step '${step.id}' must be the last step of its mission — anything after it is unreachable`);
    }
    fn_validateHoldPos(step, 'branch', path, ctx, err);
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

    const kinds = ['nav', 'set', 'gate', 'emit', 'branch'].filter((k) => step[k] !== undefined);
    if (kinds.length !== 1) {
        err(path, `step '${JSON.stringify(id)}' must have exactly one of nav|set|gate|emit|branch (found ${kinds.length === 0 ? 'none' : kinds.join('+')})`);
    }
    if (step.actions !== undefined && step.nav === undefined) {
        err(`${path}.actions`, 'actions are allowed on nav steps only');
    }
    if (kinds.length === 0) return;

    switch (kinds[0]) {
        case 'nav':    fn_validateNavStep(step, path, ctx, err, warn); break;
        case 'set':    fn_validateSetStep(step, path, steps, ctx, err); break;
        case 'gate':   fn_validateGateStep(step, path, ctx, err, warn); break;
        case 'emit':   fn_validateEmitStep(step, path, ctx, err); break;
        case 'branch': fn_validateBranchStep(step, path, ctx, err, warn); break;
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
    }
}

function fn_validateMission(mission: unknown, path: string, missionId: string, roleMissions: Record<string, unknown>, ctx: EventCtx, err: Sink, warn: Sink): void {
    if (!fn_isObject(mission)) {
        err(path, 'mission must be an object');
        return;
    }
    fn_warnUnknownKeys(mission, MISSION_KEYS, path, warn);
    fn_validateTrigger(mission.trigger, `${path}.trigger`, ctx, err, warn);
    if (mission.priority !== undefined && !fn_isInt(mission.priority)) {
        err(`${path}.priority`, 'priority must be an integer');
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
    if (!Array.isArray(steps)) {
        err(`${path}.steps`, 'steps is required and must be an array');
        return;
    }
    if (steps.length === 0) {
        err(`${path}.steps`, 'mission must contain at least one step');
        return;
    }
    const sctx: StepCtx = {
        ...ctx,
        stepIds: new Set<string>(),
        missionIds: new Set<string>(Object.keys(roleMissions)),
        missionId,
        index: 0,
        count: steps.length,
        hasPos: false,
    };
    for (let i = 0; i < steps.length; ++i) {
        sctx.index = i;
        fn_validateStep(steps[i], `${path}.steps[${i}]`, steps, sctx, err, warn);
    }
}

function fn_validateRole(role: unknown, path: string, registry: CapRegistry, err: Sink, warn: Sink): void {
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
                if (!known.has(ns)) {
                    err(`${path}.requires[${i}]`, registry.source === 'unit'
                        ? `unknown capability namespace '${ns}' on unit ${registry.unit ?? 'unit'}`
                        : `unknown capability namespace '${ns}' (Phase 1 stub)`);
                }
            }
        }
    }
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

export function validateOperation(p_doc: unknown, p_opts?: { registry?: CapRegistry }): ValidationResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err: Sink = (path, message) => { errors.push({ path, message }); };
    const warn: Sink = (path, message) => { warnings.push({ path, message }); };
    const registry = p_opts?.registry ?? fn_registryFromStub();

    if (!fn_isObject(p_doc)) {
        err('', 'operation document must be an object');
        return { ok: false, errors, warnings };
    }
    const doc = p_doc;

    fn_scanExpressions(doc, '', err);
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

    // Declared events — collected before missions so steps can reference them.
    const declared = new Set<string>();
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
            }
        }
    }
    // Roles.
    const roles = fn_isObject(doc.roles) ? doc.roles : undefined;
    if (doc.roles !== undefined && !fn_isObject(doc.roles)) {
        err('roles', 'roles must be an object {name: {count, vehicle?, requires?}}');
    }
    if (roles !== undefined) {
        for (const name of Object.keys(roles)) {
            const rpath = `roles.${name}`;
            if (!RE_ID.test(name)) {
                err(rpath, `role name '${name}' must match ${RE_ID.source}`);
            }
            fn_validateRole(roles[name], rpath, registry, err, warn);
        }
    }

    // Mission libraries per role.
    const allMissionIds = new Set<string>();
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
                    registry,
                    roleRequires: fn_isObject(roleObj)
                        ? new Set<string>((Array.isArray(roleObj.requires) ? roleObj.requires : [])
                            .filter((r): r is string => typeof r === 'string'))
                        : undefined,
                };
                for (const mid of Object.keys(lib)) {
                    const mpath = `${libPath}.${mid}`;
                    if (!RE_ID.test(mid)) {
                        err(mpath, `mission id '${mid}' must match ${RE_ID.source}`);
                    } else if (mid === STANDBY) {
                        err(mpath, `mission id '${STANDBY}' is reserved (branch target "park at this mission's end hold")`);
                    }
                    allMissionIds.add(mid);
                    fn_validateMission(lib[mid], mpath, mid, lib, libCtx, err, warn);
                }
            }
        }
    }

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

    // Contingency handlers — unknown keys here are errors (typos are silent
    // dead safety rules), not forward-compat warnings.
    if (doc.handlers !== undefined) {
        if (!fn_isObject(doc.handlers)) {
            err('handlers', 'handlers must be an object {comm_lost|battery_low|geofence: action}');
        } else {
            for (const k of Object.keys(doc.handlers)) {
                const hpath = `handlers.${k}`;
                if (!HANDLER_KEYS.has(k)) {
                    err(hpath, `unknown handler '${k}' — keys must be one of ${[...HANDLER_KEYS].join('|')}`);
                    continue;
                }
                const v = doc.handlers[k];
                if (typeof v !== 'string' || !HANDLER_ACTIONS.has(v)) {
                    err(hpath, `handler '${k}' must be one of ${[...HANDLER_ACTIONS].join('|')}`);
                }
            }
        }
    }

    const ok = errors.length === 0;
    const result: ValidationResult = { ok, errors, warnings };
    if (ok) {
        result.operation = doc as unknown as Operation;
    }
    return result;
}
