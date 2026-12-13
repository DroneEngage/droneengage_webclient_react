/**
 * MP-0336 (MR-C1) — de.fleet/1: a fleet description file.
 *
 * The offline twin of the online unit list: a file the operator saves
 * once ('save my fleet' snapshots the live 1089 view) and a mission
 * recipient loads to answer "can MY fleet fly this?" without any
 * units online (MR-C2 fn_fitFleet).
 *
 * One unit entry carries what the role-fit rules read:
 *  - `vehicle` — the class a role.vehicle checks against ('static'
 *    marks a comm-only/sensor unit, isStatic in the live view)
 *  - `caps` — advertised namespaces with the PF-02 resource surface
 *    ({key: class} — gpio pins, sound clips, cam channels) plus the
 *    action/event ids, so fit reasons can name a missing action, not
 *    just a missing namespace
 *  - `airframe` — nominal endurance numbers (verify/types.ts Airframe);
 *    a live snapshot cannot know them — the operator fills them in,
 *    absent = limits stay 'unknown' in fit
 *  - `pkg_schemas` — the unit's accepted package schemas when reported
 *    (a unit missing the role's package schema fails bind the same way
 *    it would answer 'fail bad package' at PREPARE)
 *  - `autopilot` — the MAV_AUTOPILOT_* id when reported (MP-0509): a
 *    non-ArduPilot flying unit fails fit like it would at PREPARE
 *
 * The file is hand-editable: units added by name with no `party` work
 * the same in fit — `party` is snapshot provenance only.
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import type { VehicleClass } from '../types';
import type { CapAdvert, CapBridgeEntry, CapCapsMap, CapReportEntry } from '../capTypes';
import type { Airframe } from '../verify/types';
import type { DeployVehicle } from '../deploy/deployTypes';

/** One advertised namespace as the fleet file records it. */
export interface FleetUnitCap {
    /** module owning the ns (the payload-owner display, B2). */
    module?: string;
    /** advert resources {key: class} — the input-candidate surface. */
    resources?: Record<string, string>;
    /** advertised action ids (Object.keys of advert.actions). */
    actions?: string[];
    /** advertised event ids (Object.keys of advert.events). */
    events?: string[];
}

export interface FleetUnit {
    /** the class role.vehicle checks against; absent = type unknown. */
    vehicle?: VehicleClass;
    caps: Record<string, FleetUnitCap>;
    /** nominal endurance numbers — absent when unknown. */
    airframe?: Airframe;
    /** accepted package schemas when the unit reports comm.pkg_schemas. */
    pkg_schemas?: string[];
    /** MAV_AUTOPILOT_* id when the unit reported one (MP-0509). */
    autopilot?: number;
    /** live-snapshot provenance — the party id the entry came from. */
    party?: string;
}

export interface FleetFile {
    fileType: 'de_fleet';
    schema: 'de.fleet/1';
    name?: string;
    comment?: string;
    /** ISO time the snapshot was taken — caller-supplied, never a clock here. */
    captured?: string;
    units: Record<string, FleetUnit>;
}

export interface FleetParse {
    ok: boolean;
    fleet?: FleetFile;
    errors: string[];
}

/* ------------------------------------------------------------------ *
 *  live snapshot -> de.fleet/1                                        *
 * ------------------------------------------------------------------ */

/**
 * One caps-map entry -> the fleet file's record. Advert entries carry
 * module/resources/actions/events; bridge entries (telemetry/comm/
 * swarm/p2p) keep only their action names — they have no advert.
 */
function fn_capOfEntry(p_entry: CapReportEntry | CapBridgeEntry): FleetUnitCap {
    if ((p_entry as CapBridgeEntry).src === 'bridge') {
        const c_b = p_entry as CapBridgeEntry;
        return c_b.actions !== undefined && c_b.actions.length > 0
            ? { actions: [...c_b.actions] } : {};
    }
    const c_adv = (p_entry as CapReportEntry).advert;
    const c_out: FleetUnitCap = { module: (p_entry as CapReportEntry).module };
    if (c_adv?.resources !== undefined && Object.keys(c_adv.resources).length > 0) {
        c_out.resources = { ...c_adv.resources };
    }
    const c_actions = Object.keys(c_adv?.actions ?? {});
    if (c_actions.length > 0) c_out.actions = c_actions;
    const c_events = Object.keys(c_adv?.events ?? {});
    if (c_events.length > 0) c_out.events = c_events;
    return c_out;
}

/**
 * Snapshot the live unit list (js_opDeploy.fn_vehicles() output —
 * the same DeployVehicle shape binding.ts fits on) into a de.fleet/1
 * doc. Airframe numbers are not knowable live; the operator may edit
 * them in afterwards.
 */
export function fn_fleetFromVehicles(
    p_vehicles: DeployVehicle[],
    p_meta?: { name?: string; comment?: string; captured?: string },
): FleetFile {
    const c_units: Record<string, FleetUnit> = {};
    for (const c_v of p_vehicles) {
        const c_caps: Record<string, FleetUnitCap> = {};
        for (const [c_ns, c_entry] of Object.entries(c_v.caps ?? {})) {
            if (c_entry !== undefined && c_entry !== null) {
                c_caps[c_ns] = fn_capOfEntry(c_entry);
            }
        }
        const c_unit: FleetUnit = { caps: c_caps };
        if (c_v.isStatic) c_unit.vehicle = 'static';
        else if (c_v.vehicleClass !== undefined) c_unit.vehicle = c_v.vehicleClass;
        if (c_v.pkgSchemas !== undefined) c_unit.pkg_schemas = [...c_v.pkgSchemas];
        if (typeof c_v.autopilot === 'number') c_unit.autopilot = c_v.autopilot;
        if (c_v.party !== undefined && c_v.party !== '') c_unit.party = c_v.party;
        // name collisions (two units reporting the same name) keep the
        // first and take a '#2' suffix — names are the file's keys
        let c_name = c_v.name !== '' ? c_v.name : c_v.party;
        let c_i = 2;
        while (c_units[c_name] !== undefined) {
            c_name = `${c_v.name !== '' ? c_v.name : c_v.party}#${c_i}`;
            c_i += 1;
        }
        c_units[c_name] = c_unit;
    }
    return {
        fileType: 'de_fleet',
        schema: 'de.fleet/1',
        ...(p_meta?.name !== undefined ? { name: p_meta.name } : {}),
        ...(p_meta?.comment !== undefined ? { comment: p_meta.comment } : {}),
        ...(p_meta?.captured !== undefined ? { captured: p_meta.captured } : {}),
        units: c_units,
    };
}

/* ------------------------------------------------------------------ *
 *  airframe lookup (MP-0506)                                          *
 * ------------------------------------------------------------------ */

/**
 * MP-0344 — an airframe profile counts only when its two verdict
 * numbers are finite: a hand-edited de.fleet/1 missing endurance_s or
 * reserve_pct (or carrying a non-number) is 'no profile', never a NaN
 * endurance. The same rule gates fn_limitReasons in fit.ts.
 */
export function fn_airframeUsable(p_af: Airframe | undefined): p_af is Airframe {
    return p_af !== undefined
        && Number.isFinite(p_af.endurance_s)
        && Number.isFinite(p_af.reserve_pct);
}

/**
 * The saved fleet's airframe for one bound party: match by the unit's
 * recorded party id first (the `party` field, then a key equal to the
 * party id), then by unit name (the file key). Returns undefined when
 * no entry matches or the match's profile is not usable.
 */
export function fn_fleetAirframe(
    p_fleet: FleetFile | null | undefined,
    p_party: string,
    p_name?: string,
): Airframe | undefined {
    const c_units = p_fleet?.units ?? {};
    const c_unit = Object.values(c_units).find((u) => u.party === p_party)
        ?? c_units[p_party]
        ?? (p_name !== undefined && p_name !== '' ? c_units[p_name] : undefined);
    const c_af = c_unit?.airframe;
    return fn_airframeUsable(c_af) ? c_af : undefined;
}

/* ------------------------------------------------------------------ *
 *  de.fleet/1 -> the fit view (MR-C2 adapts through this)             *
 * ------------------------------------------------------------------ */

/**
 * A fleet entry -> a DeployVehicle the binding fit checks can read
 * (fn_vehicleFitsRole / fn_suggestBinding, MR-C2). The caps map is
 * rebuilt as advert entries so fn_capPresent/fn_capOwner see the same
 * shape the live 1089 report gives them.
 */
export function fn_fleetToVehicles(p_fleet: FleetFile): DeployVehicle[] {
    const c_out: DeployVehicle[] = [];
    for (const [c_name, c_u] of Object.entries(p_fleet.units ?? {})) {
        const c_caps: CapCapsMap = {};
        for (const [c_ns, c_cap] of Object.entries(c_u.caps ?? {})) {
            const c_advert: CapAdvert = {
                schema: 'de.cap/1',
                ns: c_ns,
                module: c_cap.module ?? '',
                ver: '',
                ...(c_cap.actions !== undefined
                    ? { actions: Object.fromEntries(c_cap.actions.map((a) => [a, {}])) }
                    : {}),
                ...(c_cap.events !== undefined
                    ? { events: Object.fromEntries(c_cap.events.map((e) => [e, {}])) }
                    : {}),
                ...(c_cap.resources !== undefined
                    ? { resources: { ...c_cap.resources } }
                    : {}),
            };
            c_caps[c_ns] = {
                ch: '', module: c_cap.module ?? '', ver: '', advert: c_advert,
            };
        }
        c_out.push({
            party: c_u.party ?? c_name,
            name: c_name,
            online: true,
            vehicleClass: c_u.vehicle === 'static' ? undefined : c_u.vehicle,
            isStatic: c_u.vehicle === 'static',   // undefined !== 'static' -> false
            caps: c_caps,
            armed: false,
            pkgSchemas: c_u.pkg_schemas !== undefined ? [...c_u.pkg_schemas] : undefined,
            autopilot: typeof c_u.autopilot === 'number' ? c_u.autopilot : undefined,
        });
    }
    return c_out;
}

/* ------------------------------------------------------------------ *
 *  parse / validate                                                   *
 * ------------------------------------------------------------------ */

const RE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_\-#.]*$/;

/**
 * Parse + normalize a de.fleet/1 doc. Tolerant of unknown keys
 * (additive schema) but strict on the fields fit reads — a malformed
 * file errors rather than silently fitting wrong.
 */
export function fn_parseFleet(p_json: unknown): FleetParse {
    const errors: string[] = [];
    if (p_json === null || typeof p_json !== 'object' || Array.isArray(p_json)) {
        return { ok: false, errors: ['not a JSON object'] };
    }
    const c_doc = p_json as Record<string, unknown>;
    if (c_doc.schema !== 'de.fleet/1') {
        errors.push(`schema is '${String(c_doc.schema)}' — expected 'de.fleet/1'`);
    }
    const c_units = c_doc.units;
    if (c_units === null || typeof c_units !== 'object' || Array.isArray(c_units)) {
        errors.push('units must be an object {name: unit}');
        return { ok: false, errors };
    }

    const c_out: Record<string, FleetUnit> = {};
    for (const [c_name, c_raw] of Object.entries(c_units as Record<string, unknown>)) {
        if (!RE_NAME.test(c_name)) {
            errors.push(`unit name '${c_name}' is not a usable key`);
            continue;
        }
        if (c_raw === null || typeof c_raw !== 'object' || Array.isArray(c_raw)) {
            errors.push(`unit '${c_name}' is not an object`);
            continue;
        }
        const c_u = c_raw as Record<string, unknown>;
        if (c_u.vehicle !== undefined
            && (typeof c_u.vehicle !== 'string'
                || !['copter', 'plane', 'rover', 'static'].includes(c_u.vehicle))) {
            errors.push(`unit '${c_name}' vehicle is '${String(c_u.vehicle)}' — expected copter|plane|rover|static`);
            continue;
        }
        const c_caps: Record<string, FleetUnitCap> = {};
        if (c_u.caps !== null && typeof c_u.caps === 'object' && !Array.isArray(c_u.caps)) {
            for (const [c_ns, c_craw] of Object.entries(c_u.caps as Record<string, unknown>)) {
                if (c_craw === null || typeof c_craw !== 'object' || Array.isArray(c_craw)) {
                    errors.push(`unit '${c_name}' cap '${c_ns}' is not an object`);
                    continue;
                }
                const c_c = c_craw as Record<string, unknown>;
                const c_cap: FleetUnitCap = {};
                if (typeof c_c.module === 'string') c_cap.module = c_c.module;
                if (c_c.resources !== null && typeof c_c.resources === 'object'
                    && !Array.isArray(c_c.resources)) {
                    const c_res: Record<string, string> = {};
                    for (const [c_k, c_v] of Object.entries(c_c.resources as Record<string, unknown>)) {
                        if (typeof c_v === 'string') c_res[c_k] = c_v;
                    }
                    if (Object.keys(c_res).length > 0) c_cap.resources = c_res;
                }
                for (const c_field of ['actions', 'events'] as const) {
                    if (Array.isArray(c_c[c_field])) {
                        const c_list = (c_c[c_field] as unknown[])
                            .filter((x): x is string => typeof x === 'string');
                        if (c_list.length > 0) c_cap[c_field] = c_list;
                    }
                }
                c_caps[c_ns] = c_cap;
            }
        }
        const c_unit: FleetUnit = { caps: c_caps };
        if (typeof c_u.vehicle === 'string') c_unit.vehicle = c_u.vehicle as VehicleClass;
        if (c_u.airframe !== null && typeof c_u.airframe === 'object'
            && !Array.isArray(c_u.airframe)) {
            c_unit.airframe = c_u.airframe as Airframe;
        }
        if (Array.isArray(c_u.pkg_schemas)) {
            c_unit.pkg_schemas = (c_u.pkg_schemas as unknown[])
                .filter((x): x is string => typeof x === 'string');
        }
        if (typeof c_u.autopilot === 'number' && Number.isFinite(c_u.autopilot)) {
            c_unit.autopilot = c_u.autopilot;
        }
        if (typeof c_u.party === 'string' && c_u.party !== '') c_unit.party = c_u.party;
        c_out[c_name] = c_unit;
    }

    const c_fleet: FleetFile = {
        fileType: 'de_fleet',
        schema: 'de.fleet/1',
        ...(typeof c_doc.name === 'string' ? { name: c_doc.name } : {}),
        ...(typeof c_doc.comment === 'string' ? { comment: c_doc.comment } : {}),
        ...(typeof c_doc.captured === 'string' ? { captured: c_doc.captured } : {}),
        units: c_out,
    };
    return { ok: errors.length === 0, fleet: c_fleet, errors };
}
