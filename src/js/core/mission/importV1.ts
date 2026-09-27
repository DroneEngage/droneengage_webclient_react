/**
 * TASK-07 — de_plan v1 -> de.operation/2 importer.
 *
 * fn_importPlanV1 decodes a v1 file through the existing pure codec
 * (src/js/plan/js_plan_de_v1_codec.js) and re-expresses every decoded marker
 * as typed v2 steps: gate -> emit -> set speed -> set yaw -> nav. It never
 * re-walks mav_waypoints — the codec owns the wire format.
 *
 * Timing semantics (spec Background):
 *   - a v1 wait (servo 15 + NAV_DELAY 3600 before marker N) is
 *     {gate:{event:"v1.<n>"}, timeout:3600, on_timeout:"continue"} before
 *     nav step N;
 *   - a v1 fire (servo 16 after marker N) fires at the start of the leg
 *     towards N — an emit step placed before nav step N anchors to the
 *     preceding NAV item with on:'reached', the same instant;
 *   - DO_CHANGE_SPEED / CONDITION_YAW after marker N apply to the leg
 *     towards N — v2 set steps placed before nav step N.
 *
 * Invariant: the importer never emits an operation that fails
 * validateOperation. Anything it cannot represent is dropped with a
 * warning (positionless waits, unexpressible module cmds, …).
 *
 * Pure module — no DOM/session imports.
 */

import schema from './operation.v2.schema.json';
import { PHASE1_ACTIONS, PHASE1_NAMESPACES } from './capabilities.stub';
import { fn_decodeDEMissionV1 } from '../../plan/js_plan_de_v1_codec.js';
import type {
    FrameKind, NavKind, NavStep, Operation, Step, StepAction, VehicleType,
} from './types';

export interface ImportV1Result {
    /** undefined when the plan cannot be expressed as a valid v2 op. */
    operation?: Operation;
    /** decoder warnings plus every lossy/oddity note, in order. */
    warnings: string[];
}

/** One decoded codec item (fn_decodeDEMissionV1 output). */
interface V1Item {
    missionType: number;
    lat: number;
    lng: number;
    alt: number;
    frameType: number;
    speedRequired: boolean;
    speed: number;
    yawRequired: boolean;
    yaw: number;
    eventWaitRequired: boolean;
    eventWait: number;
    eventFireRequired: boolean;
    eventFire: number;
    moduleCmds: Record<string, unknown>[] | null;
    moduleTrigger?: string;
}

/* ------------------------------------------------------------------ *
 *  Constants                                                          *
 * ------------------------------------------------------------------ */

// MAV_CMD ids used by the v1 marker set (CONST_WayPoint_TYPE_* are the
// same numbers; kept local so this module stays bundle-free).
const MT_WAYPOINT = 16;
const MT_SPLINE = 6;
const MT_LAND = 21;
const MT_TAKEOFF = 22;
const MT_RTL = 20;
const MT_CIRCLE = 18;
const MT_GUIDED = 92;

/** action ids share the declared-event shape (validate.ts rule). */
const RE_EVENT = new RegExp(
    (schema.$defs as Record<string, { pattern?: string }>).eventName.pattern as string,
);

const V1_WAIT_TIMEOUT = 3600;

/* ------------------------------------------------------------------ *
 *  Small mappers                                                      *
 * ------------------------------------------------------------------ */

/**
 * Marker type -> v2 nav kind. SPLINE is imported as a plain waypoint: v1
 * never emitted a real MAVLink spline command.
 */
function fn_markerNav(missionType: number): NavKind | 'spline' | null {
    switch (missionType) {
        case MT_WAYPOINT: return 'wp';
        case MT_TAKEOFF: return 'takeoff';
        case MT_LAND:    return 'land';
        case MT_RTL:     return 'rtl';
        case MT_GUIDED:  return 'guided';
        case MT_CIRCLE:  return 'loiter';
        case MT_SPLINE:  return 'spline';
        default:         return null;
    }
}

/** MAV_FRAME -> v2 frame; _INT synonyms accepted; unknown -> rel + warning. */
function fn_markerFrame(ft: number): { frame: FrameKind; warn: boolean } {
    switch (ft) {
        case 3: case 6:  return { frame: 'rel', warn: false };     // RELATIVE_ALT (+ _INT)
        case 0: case 5:  return { frame: 'abs', warn: false };     // GLOBAL (+ _INT)
        case 10: case 11: return { frame: 'terrain', warn: false }; // TERRAIN_ALT (+ _INT)
        default:         return { frame: 'rel', warn: true };
    }
}

/**
 * unit.vehichleType -> v2 vehicle. The field is a MAV_TYPE int when the
 * unit was online at export, otherwise a free-form string ('NA', names).
 * MAV_TYPE: 1 fixed-wing | 2 quad | 3 coax | 4 heli | 10 rover | 11 boat |
 * 13 hexa | 14 octo | 15 tri | 19-25 VTOL family.
 */
function fn_mapVehicle(v: unknown): { vehicle: VehicleType; warn?: string } {
    if (typeof v === 'number' && isFinite(v)) {
        if (v === 1 || (v >= 19 && v <= 25)) return { vehicle: 'plane' };
        if (v === 10 || v === 11) return { vehicle: 'rover' };
        if ([2, 3, 4, 13, 14, 15].includes(v)) return { vehicle: 'copter' };
        return { vehicle: 'copter', warn: `unknown vehichleType ${v} — assuming copter` };
    }
    if (typeof v === 'string' && v.trim() !== '') {
        const s = v.trim().toLowerCase();
        if (['copter', 'quad', 'quadcopter', 'hexa', 'hexacopter', 'octo', 'octocopter',
            'tri', 'tricopter', 'heli', 'helicopter', 'coaxial', 'multirotor'].includes(s)) {
            return { vehicle: 'copter' };
        }
        if (['plane', 'fixed_wing', 'fixed-wing', 'fixedwing', 'vtol'].includes(s)) {
            return { vehicle: 'plane' };
        }
        if (['rover', 'boat', 'ground_rover', 'surface_boat'].includes(s)) {
            return { vehicle: 'rover' };
        }
        return { vehicle: 'copter', warn: `unknown vehichleType '${v}' — assuming copter` };
    }
    return { vehicle: 'copter', warn: 'unit.vehichleType missing — assuming copter' };
}

function fn_isNum(v: unknown): v is number {
    return typeof v === 'number' && isFinite(v);
}

function fn_isInt(v: unknown): v is number {
    return Number.isInteger(v);
}

function fn_isObj(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** op name must match $defs.stepId; sanitize the caller's file name. */
function fn_opName(p_name: unknown): string {
    if (typeof p_name !== 'string' || p_name.trim() === '') return 'imported';
    const s = p_name.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!/^[a-z]/.test(s)) return 'imported';
    return s;
}

/* ------------------------------------------------------------------ *
 *  fn_importPlanV1                                                    *
 * ------------------------------------------------------------------ */

export function fn_importPlanV1(p_doc: unknown, p_name?: string): ImportV1Result {
    const warnings: string[] = [];

    if (!fn_isObj(p_doc) || p_doc.fileType !== 'de_plan') {
        warnings.push('not a de_plan file (fileType !== "de_plan") — nothing imported');
        return { warnings };
    }
    if (!fn_isObj(p_doc.de_mission)) {
        warnings.push('de_plan has no de_mission — nothing imported');
        return { warnings };
    }

    const decoded = fn_decodeDEMissionV1(p_doc.de_mission) as {
        items: V1Item[];
        warnings: string[];
        eventScope?: string;
    };
    warnings.push(...decoded.warnings);

    if (decoded.items.length === 0) {
        warnings.push('v1 plan contains no mission items — nothing imported');
        return { warnings };
    }

    const steps: Step[] = [];
    const declaredEvents = new Set<string>();
    const usedNamespaces = new Set<string>();
    let sid = 0;
    const nid = (): string => `s${++sid}`;

    // validator TASK-01 rule 18: a gate needs a preceding positioned nav
    // step (rtl leaves none) or its own pos. v1 has no hold position.
    let hasPos = false;
    let lastNav: NavKind | null = null;

    for (let i = 0; i < decoded.items.length; ++i) {
        const item = decoded.items[i];
        const n = i + 1;
        const mapped = fn_markerNav(item.missionType);
        if (mapped === null) {
            warnings.push(`marker ${n}: unsupported v1 marker type ${item.missionType} — skipped`);
            continue;
        }
        const nav: NavKind = mapped === 'spline' ? 'wp' : mapped;
        if (mapped === 'spline') {
            warnings.push(`marker ${n}: spline imported as wp (v1 spline is not a real MAVLink command)`);
        }

        // buffered so a dropped marker does not leave its directives
        // hanging on the next marker
        const itemSteps: Step[] = [];

        // gate — the v1 wait delays wherever the vehicle is; without a
        // preceding positioned nav there is no hold position to compile.
        if (item.eventWaitRequired === true) {
            if (!hasPos) {
                warnings.push(`v1 wait on marker ${n} has no hold position — dropped; add a gate with pos after takeoff`);
            } else if (!fn_isInt(item.eventWait)) {
                warnings.push(`v1 wait on marker ${n} is not an integer event — dropped`);
            } else {
                const ev = `v1.${item.eventWait}`;
                declaredEvents.add(ev);
                itemSteps.push({ id: nid(), gate: { event: ev }, timeout: V1_WAIT_TIMEOUT, on_timeout: 'continue' });
            }
        }

        // emit — v1 fires on departure towards marker n.
        if (item.eventFireRequired === true) {
            if (!fn_isInt(item.eventFire)) {
                warnings.push(`v1 fire on marker ${n} is not an integer event — dropped`);
            } else {
                const ev = `v1.${item.eventFire}`;
                declaredEvents.add(ev);
                itemSteps.push({ id: nid(), emit: ev });
            }
        }

        // set speed / yaw — the DO items that trailed marker n apply to
        // the leg towards it. rtl has no following positioned leg.
        if (nav === 'rtl' && (item.speedRequired === true || item.yawRequired === true)) {
            warnings.push(`speed/yaw on rtl marker ${n} dropped — rtl has no approach leg`);
        } else {
            if (item.speedRequired === true && fn_isNum(item.speed)) {
                itemSteps.push({ id: nid(), set: 'speed', speed: item.speed });
            }
            if (item.yawRequired === true && fn_isNum(item.yaw)) {
                itemSteps.push({ id: nid(), set: 'yaw', deg: item.yaw });
            }
        }

        // nav step
        const { frame, warn: frameWarn } = fn_markerFrame(item.frameType);
        if (frameWarn) {
            warnings.push(`marker ${n}: unknown frame ${item.frameType} — imported as rel`);
        }
        const latOk = fn_isNum(item.lat) && item.lat >= -90 && item.lat <= 90;
        const lngOk = fn_isNum(item.lng) && item.lng >= -180 && item.lng <= 180;
        const alt = fn_isNum(item.alt) ? item.alt : 0;
        if (!fn_isNum(item.alt)) {
            warnings.push(`marker ${n}: altitude missing — imported as 0`);
        }
        if (!latOk || !lngOk) {
            warnings.push(`marker ${n}: position missing or out of range — imported without pos`);
        }
        const posOk = latOk && lngOk;

        const step: NavStep = { id: nid(), nav, frame };
        let dropMarker = false;
        switch (nav) {
            case 'takeoff':
                if (posOk) step.pos = [item.lat, item.lng, alt];
                step.alt = alt > 0 ? alt : 10;
                if (!(alt > 0)) warnings.push(`marker ${n}: takeoff has no altitude — imported with alt 10`);
                break;
            case 'wp':
            case 'guided':
                if (!posOk) { dropMarker = true; break; }
                step.pos = [item.lat, item.lng, alt];
                break;
            case 'loiter':
                if (!posOk) { dropMarker = true; break; }
                step.pos = [item.lat, item.lng, alt];
                step.turns = 1;
                break;
            case 'land':
                if (posOk) step.pos = [item.lat, item.lng];
                break;
            case 'rtl':
                break;
        }
        if (dropMarker) {
            warnings.push(`marker ${n}: ${nav} requires a position — marker dropped`);
            continue;
        }

        // module cmds -> actions on this nav step
        if (item.moduleCmds !== null && item.moduleCmds !== undefined) {
            const on: StepAction['on'] = (nav === 'rtl' && item.moduleTrigger === 'reached')
                ? 'start' : (item.moduleTrigger === 'reached' ? 'reached' : 'start');
            if (nav === 'rtl' && item.moduleTrigger === 'reached') {
                warnings.push(`marker ${n}: 'reached' module trigger on rtl is unreliable — imported as 'start'`);
            }
            const actions: StepAction[] = [];
            if (!Array.isArray(item.moduleCmds)) {
                warnings.push(`marker ${n}: module cmds are not an array — dropped`);
            } else {
                for (const cmd of item.moduleCmds) {
                    if (!fn_isObj(cmd)) {
                        warnings.push(`marker ${n}: module cmd is not an object — dropped`);
                        continue;
                    }
                    const ac = cmd.ac;
                    const a = cmd.a;
                    if (typeof ac !== 'string' || ac === ''
                        || a === undefined || a === null || a === '') {
                        warnings.push(`marker ${n}: module cmd has no ac/a — dropped`);
                        continue;
                    }
                    const doName = `${ac}.${a}`;
                    if (!RE_EVENT.test(doName)) {
                        warnings.push(`marker ${n}: module cmd '${doName}' is not a valid action id — dropped`);
                        continue;
                    }
                    if (PHASE1_ACTIONS[doName] === undefined) {
                        warnings.push(`marker ${n}: module cmd '${doName}' is not a known Phase-1 action — dropped`);
                        continue;
                    }
                    usedNamespaces.add(ac);
                    const rest = Object.assign({}, cmd);
                    delete rest.ac;
                    delete rest.a;
                    const action: StepAction = { on, do: doName };
                    if (Object.keys(rest).length > 0) action.with = rest;
                    actions.push(action);
                }
            }
            // actions:[] survives — it reproduces the empty module row on export
            step.actions = actions;
        }

        itemSteps.push(step);
        steps.push(...itemSteps);
        hasPos = nav !== 'rtl';
        lastNav = nav;
    }

    // nothing imported that the FC could navigate
    if (lastNav === null) {
        warnings.push('v1 plan produced no usable markers — nothing imported');
        return { warnings };
    }

    const unit = fn_isObj(p_doc.unit) ? p_doc.unit : undefined;
    const veh = fn_mapVehicle(unit === undefined ? undefined : unit.vehichleType);
    if (veh.warn !== undefined) warnings.push(veh.warn);

    const params: Record<string, number | string | boolean> = {};
    if (unit !== undefined && fn_isObj(unit.home)) {
        const h = unit.home;
        if (fn_isNum(h.lat) && fn_isNum(h.lng)) {
            // schema params are scalar literals — home is flattened
            params.home_lat = h.lat;
            params.home_lng = h.lng;
            params.home_alt = fn_isNum(h.alt) ? h.alt : 0;
            warnings.push('unit.home imported into params.home_lat/home_lng/home_alt');
        }
    }
    if (typeof decoded.eventScope === 'string' && decoded.eventScope !== '') {
        params.event_scope = decoded.eventScope;
    }
    const fence = p_doc.de_geoFence;
    if ((fn_isObj(fence) && Object.keys(fence).length > 0)
        || (Array.isArray(fence) && fence.length > 0)) {
        warnings.push('geofence not imported');
    }

    const events: Record<string, Record<string, never>> = {};
    for (const ev of declaredEvents) events[ev] = {};

    const operation: Operation = {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: fn_opName(p_name),
        comment: 'imported from de_plan v1 — v1 fire events fire on departure, not arrival',
        roles: {
            solo: {
                count: 1,
                vehicle: veh.vehicle,
                requires: [...usedNamespaces].filter((ns) => PHASE1_NAMESPACES.has(ns)).sort(),
            },
        },
        events,
        missions: {
            solo: {
                main: {
                    trigger: 'op.start',
                    steps,
                    end: lastNav === 'rtl' ? 'rtl' : lastNav === 'land' ? 'land' : 'hold',
                },
            },
        },
        handlers: {},
    };
    if (Object.keys(params).length > 0) operation.params = params;

    return { operation, warnings };
}
