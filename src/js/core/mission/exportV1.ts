/**
 * TASK-07 — de.operation/2 -> de_plan v1 fallback exporter.
 *
 * Lossy and loud: a v2 operation is flattened to the one-role, one-mission,
 * marker list that old firmware understands. Every dropped semantic warns;
 * nothing disappears silently. The wire encoding itself is delegated to
 * fn_encodeDEMissionV1 — this module never writes mav_waypoints by hand.
 *
 * Timing note: v1 fires (servo 16) sit after marker N and trigger at the
 * start of the leg towards N — the same instant a v2 emit placed before
 * nav step N anchors to. Waits (servo 15 + NAV_DELAY 3600) precede their
 * marker; only v1.<int> events, timeout 3600 and on_timeout 'continue'
 * are expressible.
 *
 * Pure module — no DOM/session imports.
 */

import { fn_encodeDEMissionV1 } from '../../plan/js_plan_de_v1_codec.js';
import { fn_planHash } from '../../plan/js_plan_hash.js';
import { validateOperation, fn_missionIsSensor } from './validate';
import { fn_expandPatterns } from './patterns/expandPatterns';
import { fn_fenceWire, type RoleBinding } from './compile';
import type {
    EmitStep, GateStep, Mission, NavStep, Operation, PkgFence, Pos, SetStep, StepAction,
} from './types';

export interface PlanV1 {
    fileType: 'de_plan';
    version: 1;
    unit: Record<string, unknown>;
    /** P4A-12 — the operation's fences in v1 wire form (all of them; a v1 plan has no roles). */
    de_geoFence: PkgFence[];
    de_mission: unknown;
    plan_hash?: string;
}

export interface ExportV1Result {
    /** undefined when export failed (see errors). */
    plan?: PlanV1;
    /** every lossy drop / semantic change, in step order. */
    warnings: string[];
    /** blocking problems — plan is undefined when non-empty. */
    errors: string[];
}

/** Codec item shape consumed by fn_encodeDEMissionV1. */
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
    eventWait?: number;
    eventFireRequired: boolean;
    eventFire?: number;
    moduleCmds: Record<string, unknown>[] | null;
    moduleTrigger?: string;
}

/* ------------------------------------------------------------------ *
 *  Constants                                                          *
 * ------------------------------------------------------------------ */

// v1 marker ids (CONST_WayPoint_TYPE_* share these numbers)
const MT_WAYPOINT = 16;
const MT_LAND = 21;
const MT_TAKEOFF = 22;
const MT_RTL = 20;
const MT_CIRCLE = 18;
const MT_GUIDED = 92;

const V1_WAIT_TIMEOUT = 3600;
const RE_V1_EVENT = /^v1\.(\d+)$/;
/** servo-channel PWM range for v1.<int> events */
const V1_EVENT_MAX = 255;

/* ------------------------------------------------------------------ *
 *  Small helpers                                                      *
 * ------------------------------------------------------------------ */

function fn_isObj(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fn_frame(ft: string | undefined): number {
    switch (ft) {
        case 'abs': return 0;
        case 'terrain': return 10;
        default: return 3; // rel
    }
}

/** v2 vehicle class -> MAV_TYPE int for unit.vehichleType. */
function fn_vehicleType(v: string): number {
    switch (v) {
        case 'plane': return 1;  // MAV_TYPE_FIXED_WING
        case 'rover': return 10; // MAV_TYPE_GROUND_ROVER
        default: return 2;       // MAV_TYPE_QUADROTOR
    }
}

/** a v1 event id, or null when the name is not v1.<int>. */
function fn_v1Event(name: string): number | null {
    const m = RE_V1_EVENT.exec(name);
    return m === null ? null : parseInt(m[1], 10);
}

/** new codec item — every field the encoder reads, defaulted. */
function fn_newItem(missionType: number, lat: number, lng: number, alt: number, frameType: number): V1Item {
    return {
        missionType,
        lat,
        lng,
        alt,
        frameType,
        speedRequired: false,
        speed: 5,
        yawRequired: false,
        yaw: 0,
        eventWaitRequired: false,
        eventFireRequired: false,
        moduleCmds: null,
    };
}

/** 'ns.action' -> {ac:'ns', a:'action', ...with}; null when unsplittable. */
function fn_moduleCmd(a: StepAction): Record<string, unknown> | null {
    const dot = a.do.indexOf('.');
    if (dot <= 0 || dot === a.do.length - 1) return null;
    const cmd: Record<string, unknown> = { ac: a.do.slice(0, dot), a: a.do.slice(dot + 1) };
    if (a.with !== undefined) Object.assign(cmd, a.with);
    return cmd;
}

function fn_isOpStart(mission: Mission): boolean {
    return mission.trigger === 'op.start'
        || (fn_isObj(mission.trigger) && mission.trigger.event === 'op.start');
}

/* ------------------------------------------------------------------ *
 *  fn_exportPlanV1                                                    *
 * ------------------------------------------------------------------ */

export function fn_exportPlanV1(p_op: unknown, p_binding: RoleBinding): ExportV1Result {
    const warnings: string[] = [];
    const errors: string[] = [];

    const v = validateOperation(p_op);
    if (!v.ok || v.operation === undefined) {
        for (const e of v.errors) errors.push(`${e.path}: ${e.message}`);
        return { warnings, errors };
    }
    const authoredOp = v.operation;
    for (const w of v.warnings) warnings.push(`${w.path}: ${w.message}`);

    // P4B-03A — export the EXPANDED op: every pattern became plain
    // nav/set steps here (same expansion as the compiler).
    const expanded = fn_expandPatterns(authoredOp);
    for (const n of expanded.notes) {
        if (n.level === 'error') {
            errors.push(`${n.path}: ${n.message}`);
        } else {
            warnings.push(`${n.path}: ${n.message}`);
        }
    }
    const op: Operation = expanded.op;

    // ---- pick the one mission v1 can carry --------------------------------
    const role = op.roles?.[p_binding.role];
    if (role === undefined) {
        errors.push(`binding role '${p_binding.role}' is not declared in op.roles`);
        return { warnings, errors };
    }
    // SU-01 — a static unit has no FC at all; never let it degrade to a
    // copter v1 upload.
    if (p_binding.vehicle === 'static') {
        errors.push('sensor missions have no v1 form');
        return { warnings, errors };
    }
    const lib = op.missions?.[p_binding.role] ?? {};
    const ids = Object.keys(lib);
    if (ids.length === 0) {
        errors.push(`role '${p_binding.role}' has no missions — nothing to export`);
        return { warnings, errors };
    }
    // SU-01 — only flight missions export; sensor missions drop with a
    // warning, and a sensor-only library is an error. P4B-01 — template
    // missions have no static body at all: they cannot flatten to v1.
    const flightIds = ids.filter((mid) => lib[mid].gen === undefined && !fn_missionIsSensor(lib[mid]));
    if (flightIds.length === 0) {
        errors.push('sensor missions have no v1 form');
        return { warnings, errors };
    }
    const startId = flightIds.find((mid) => fn_isOpStart(lib[mid]));
    const mid = startId ?? flightIds[0];
    if (startId === undefined && flightIds.length > 1) {
        warnings.push(`no trigger 'op.start' mission on role '${p_binding.role}' — exporting '${mid}'`);
    }
    for (const other of ids) {
        if (other === mid) continue;
        warnings.push(lib[other].gen !== undefined
            ? `mission '${other}' dropped — template missions have no v1 form`
            : fn_missionIsSensor(lib[other])
                ? `mission '${other}' dropped — sensor missions have no v1 form`
                : `mission '${other}' dropped (v1 supports one mission)`);
    }
    for (const otherRole of Object.keys(op.roles ?? {})) {
        if (otherRole !== p_binding.role) {
            warnings.push(`role '${otherRole}' dropped (v1 supports one unit)`);
        }
    }
    if (op.phases !== undefined && op.phases.length > 0) {
        warnings.push('phases dropped (v1 has no phases)');
    }
    if (op.handlers !== undefined && Object.keys(op.handlers).length > 0) {
        warnings.push('handlers dropped (v1 has no contingency handlers)');
    }

    const mission = lib[mid];
    // P4B-03A — one warning per authored pattern step: the parametric
    // intent is flattened to waypoints (the v1 format cannot carry it).
    const authoredMission = (authoredOp.missions?.[p_binding.role] ?? {})[mid];
    for (const s of authoredMission?.steps ?? []) {
        if ('pattern' in s && s.pattern !== undefined) {
            const n = (mission.steps ?? []).filter((es) => 'parent' in es && es.parent === s.id && 'nav' in es).length;
            warnings.push(`pattern '${s.id}' exported as ${n} waypoints`);
        }
    }
    if (mission.end !== undefined && mission.end !== 'hold') {
        warnings.push(`mission end '${mission.end}' is a supervisor directive — not expressible in v1`);
    }
    if (mission.end_backstop !== undefined) {
        warnings.push(`mission end_backstop dropped (v1 uploads have no FC-side backstop)`);
    }
    if (mission.params !== undefined && Object.keys(mission.params).length > 0) {
        warnings.push(`mission '${mid}' params dropped (v1 has no mission params)`);
    }

    // ---- flatten steps -> codec items --------------------------------------
    const items: V1Item[] = [];
    // pending directives apply to the NEXT nav item; they carry their
    // step id so the no-nav fallback warning can name the step.
    let pendSpeed: { v: number; stepId: string } | null = null;
    let pendYaw: { v: number; stepId: string } | null = null;
    let pendWait: { v: number; stepId: string } | null = null;
    let pendFire: { v: number; stepId: string } | null = null;
    // last exported position — v1 rtl/land-less markers still write lat/lng
    let lastLat = 0;
    let lastLng = 0;
    let lastAlt = 0;
    // P4B-03A — per-pattern lossy warnings are emitted once, not per item
    const warnedPattern = new Set<string>();

    const applySets = (item: V1Item): void => {
        if (pendSpeed !== null) {
            item.speedRequired = true;
            item.speed = pendSpeed.v;
            pendSpeed = null;
        }
        if (pendYaw !== null) {
            item.yawRequired = true;
            item.yaw = pendYaw.v;
            pendYaw = null;
        }
    };
    const applyEvents = (item: V1Item): void => {
        if (pendWait !== null) {
            item.eventWaitRequired = true;
            item.eventWait = pendWait.v;
            pendWait = null;
        }
        if (pendFire !== null) {
            item.eventFireRequired = true;
            item.eventFire = pendFire.v;
            pendFire = null;
        }
    };

    // P4B-01 — `?? []` is belt: templates (no steps) never reach here.
    for (const step of mission.steps ?? []) {
        if ('nav' in step) {
            const s = step as NavStep;
            const pos = s.pos;
            let mt: number;
            let lat = lastLat;
            let lng = lastLng;
            let alt = lastAlt;
            switch (s.nav) {
                case 'takeoff':
                    mt = MT_TAKEOFF;
                    if (pos !== undefined) { lat = pos[0]; lng = pos[1]; }
                    alt = s.alt ?? 0;
                    break;
                case 'wp':
                case 'guided':
                    mt = s.nav === 'guided' ? MT_GUIDED : MT_WAYPOINT;
                    lat = (pos as Pos)[0]; lng = (pos as Pos)[1];
                    alt = pos !== undefined && pos.length === 3 ? pos[2] : 0;
                    break;
                case 'loiter':
                    mt = MT_CIRCLE;
                    lat = (pos as Pos)[0]; lng = (pos as Pos)[1];
                    alt = pos !== undefined && pos.length === 3 ? pos[2] : 0;
                    if (s.unlim === true || s.time !== undefined) {
                        warnings.push(`loiter step '${s.id}' time/unlim not expressible — exported as circle`);
                    } else if (s.turns !== undefined && s.turns !== 1) {
                        warnings.push(`loiter step '${s.id}' turns=${s.turns} not expressible — exported as circle`);
                    }
                    break;
                case 'land':
                    mt = MT_LAND;
                    if (pos !== undefined) { lat = pos[0]; lng = pos[1]; }
                    alt = 0;
                    break;
                case 'rtl':
                    mt = MT_RTL;
                    break;
                default:
                    continue;
            }
            if (s.accept_radius !== undefined) {
                if (s.parent !== undefined) {
                    if (!warnedPattern.has(`${s.parent}:accept`)) {
                        warnedPattern.add(`${s.parent}:accept`);
                        warnings.push(`accept_radius on pattern '${s.parent}' items dropped (v1 fixed acceptance)`);
                    }
                } else {
                    warnings.push(`accept_radius on step '${s.id}' dropped (v1 fixed acceptance)`);
                }
            }
            if (s.radius !== undefined) {
                warnings.push(`radius on step '${s.id}' dropped (v1 fixed radius)`);
            }
            const item = fn_newItem(mt, lat, lng, alt, fn_frame(s.frame));
            // set applies to the next POSITIONED nav leg (validator rule);
            // waits/fires attach to the next nav item of any kind.
            if (s.nav !== 'rtl') applySets(item);
            applyEvents(item);
            if (s.actions !== undefined) {
                const cmds: Record<string, unknown>[] = [];
                let anyReached = false;
                let anyStart = false;
                for (const a of s.actions) {
                    const cmd = fn_moduleCmd(a);
                    if (cmd === null) {
                        warnings.push(`action '${a.do}' on step '${s.id}' has no namespace dot — dropped`);
                        continue;
                    }
                    cmds.push(cmd);
                    if (a.on === 'reached') anyReached = true; else anyStart = true;
                }
                if (anyReached && anyStart) {
                    warnings.push(`mixed start/reached actions on step '${s.id}' — v1 keeps one trigger per marker, using 'reached'`);
                }
                if (anyReached) item.moduleTrigger = 'reached';
                // actions:[] keeps the (possibly empty) module row, as imported
                item.moduleCmds = cmds;
            }
            items.push(item);
            lastLat = lat; lastLng = lng; lastAlt = alt;
        } else if ('set' in step) {
            const s = step as SetStep;
            if (s.set === 'speed') {
                if (pendSpeed !== null) {
                    warnings.push(`set 'speed' step '${s.id}' dropped — an earlier set already applies to the next marker`);
                } else {
                    pendSpeed = { v: s.speed ?? 0, stepId: s.id };
                }
            } else if (s.set === 'cam_trigg') {
                // P4B-03A — the v1 codec has no camera-trigger item;
                // warn once per pattern, not once per lane.
                const key = `${s.parent ?? s.id}:cam_trigg`;
                if (!warnedPattern.has(key)) {
                    warnedPattern.add(key);
                    warnings.push(`set 'cam_trigg' on pattern '${s.parent ?? s.id}' dropped (v1 has no camera trigger — set CAM_TRIGG_TYPE on the FC instead)`);
                }
            } else {
                if (pendYaw !== null) {
                    warnings.push(`set 'yaw' step '${s.id}' dropped — an earlier set already applies to the next marker`);
                } else {
                    pendYaw = { v: s.deg ?? 0, stepId: s.id };
                }
                if (s.rate !== undefined && s.rate !== 0) {
                    warnings.push(`yaw rate on step '${s.id}' dropped (v1 yaw uses the firmware default rate)`);
                }
            }
        } else if ('emit' in step) {
            const s = step as EmitStep;
            const n = fn_v1Event(s.emit);
            if (n === null) {
                warnings.push(`emit '${s.emit}' on step '${s.id}' dropped (v1 supports only v1.<int> channel events)`);
            } else if (n < 0 || n > V1_EVENT_MAX) {
                errors.push(`emit '${s.emit}' on step '${s.id}' is out of the v1 servo range 0..${V1_EVENT_MAX}`);
            } else if (pendFire !== null) {
                warnings.push(`emit step '${s.id}' dropped — a fire already applies to the next marker`);
            } else {
                if (s.payload !== undefined) {
                    warnings.push(`emit '${s.emit}' on step '${s.id}' payload dropped (v1 fires carry none)`);
                }
                pendFire = { v: n, stepId: s.id };
            }
        } else if ('gate' in step) {
            const s = step as GateStep;
            // P4A-02 — condition gates have no v1 wait-event equivalent
            const n = s.gate.event === undefined ? null : fn_v1Event(s.gate.event);
            if (n === null) {
                warnings.push(`gate step '${s.id}'${s.gate.event === undefined ? ' (condition gate)' : ` event '${s.gate.event}'`} dropped (v1 supports only v1.<int> wait events)`);
            } else if (n < 0 || n > V1_EVENT_MAX) {
                errors.push(`gate event '${s.gate.event}' on step '${s.id}' is out of the v1 servo range 0..${V1_EVENT_MAX}`);
            } else if (pendWait !== null) {
                warnings.push(`gate step '${s.id}' dropped — a wait already applies to the next marker`);
            } else {
                if (s.timeout !== V1_WAIT_TIMEOUT) {
                    warnings.push(`gate step '${s.id}' timeout ${s.timeout} exported as ${V1_WAIT_TIMEOUT}s (v1 delay is fixed)`);
                }
                if (s.on_timeout !== 'continue') {
                    warnings.push(`gate step '${s.id}' on_timeout '${s.on_timeout}' dropped — v1 gates fall through on timeout`);
                }
                if (s.pos !== undefined || s.radius !== undefined) {
                    warnings.push(`gate step '${s.id}' pos/radius dropped (v1 waits in place)`);
                }
                pendWait = { v: n, stepId: s.id };
            }
        } else if ('branch' in step) {
            warnings.push(`branch step '${step.id}' dropped (v1 supports one linear mission)`);
        } else if ('perceive' in step) {
            warnings.push(`perceive step '${step.id}' dropped (v1 has no detector configuration scope)`);
        } else if ('track' in step) {
            warnings.push(`track step '${step.id}' dropped (v1 has no tracker lock scope)`);
        }
    }

    if (pendWait !== null) warnings.push(`gate step '${pendWait.stepId}' dropped — no following nav step`);
    if (pendFire !== null) warnings.push(`emit step '${pendFire.stepId}' dropped — no following nav step`);
    if (pendSpeed !== null) warnings.push(`set 'speed' step '${pendSpeed.stepId}' dropped — no following nav step`);
    if (pendYaw !== null) warnings.push(`set 'yaw' step '${pendYaw.stepId}' dropped — no following nav step`);

    if (errors.length > 0) return { warnings, errors };

    // ---- encode + wrap -----------------------------------------------------
    // TODO: expose params.event_scope as a text field in the operation params
    // editor (GL-0020 named the old mission control bar) — codec pass-through only for now.
    const eventScope = typeof op.params?.event_scope === 'string'
        ? op.params.event_scope as string : undefined;
    const de_mission = fn_encodeDEMissionV1(items, eventScope);

    const unit: Record<string, unknown> = {
        partyID: 0,
        unitName: 'General',
        vehichleType: fn_vehicleType(p_binding.vehicle),
    };
    if (typeof p_binding.unit === 'string' && p_binding.unit !== '') {
        unit.unitName = p_binding.unit;
    }
    const p = op.params ?? {};
    if (typeof p.home_lat === 'number' && typeof p.home_lng === 'number') {
        unit.home = {
            lat: p.home_lat,
            lng: p.home_lng,
            alt: typeof p.home_alt === 'number' ? p.home_alt : 0,
            ft: 3,
        };
    }

    const plan: PlanV1 = {
        fileType: 'de_plan',
        version: 1,
        unit,
        de_geoFence: (op.fences ?? []).map(fn_fenceWire),
        de_mission,
    };
    plan.plan_hash = fn_planHash(plan);

    return { plan, warnings, errors };
}
