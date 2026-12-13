/**
 * MP-0337 (MR-C2) — fn_fitFleet: offline fleet fit.
 *
 * Answers "can this fleet fly this operation?" from two files — the
 * derived de.requirements/1 sheet and a de.fleet/1 description — with
 * NO units online. The fit runs the same rules the live bind step
 * runs: the sheet is folded into a synthetic Operation (roles carry
 * their used capability set as `requires` — fit gates on the used
 * set per the MP-0329 decision — and one sensor/non-sensor marker
 * mission preserves the S1 static rule), the fleet is rebuilt into
 * DeployVehicle[] via fn_fleetToVehicles, and fn_vehicleFitsRole /
 * fn_suggestBinding do the work verbatim. What fit reports on top of
 * the live reasons:
 *  - 'missing <ns> (<mission>.<step>)' — no candidate unit advertises
 *    a used capability, provenance from the sheet's because entries
 *  - 'not enough units' — fewer fitting units than count.min
 *  - 'limits exceeded' — the role's endurance need outruns the unit's
 *    airframe endurance after reserve; airframe absent or its numbers
 *    incomplete = 'unknown', never a verdict
 *
 * Pure module — no DOM, no network, no clock, no mutation of inputs.
 */

import type { Operation } from '../types';
import { fn_vehicleFitsRole, fn_suggestBinding } from '../deploy/binding';
import type { RequirementsSheet } from '../requirements/requirements';
import { fn_fleetToVehicles, fn_airframeUsable, type FleetFile, type FleetUnit } from './fleet';

export type FleetFitCode =
    | 'type'      // no candidate has the right vehicle class
    | 'sensor'    // static candidates but the role flies
    | 'caps'      // a used capability no candidate advertises
    | 'count'     // fewer fitting units than count.min
    | 'limits'    // endurance/ceiling outruns the airframe
    | 'schema'    // the unit does not accept the role's package schema
    | 'autopilot';// the unit's autopilot cannot fly mission v2 (MP-0509)

export interface FleetFitReason {
    ok: boolean;
    code: FleetFitCode;
    text: string;
    /** unit name when the reason is about one unit. */
    unit?: string;
    /** capability ns for 'caps' reasons. */
    ns?: string;
}

export interface FleetFitRole {
    role: string;
    /** true when the suggested binding fills the role to count.min
     *  with units carrying no failing reason. */
    fit: boolean;
    /** suggested assignment — unit names in the fleet file. */
    units: string[];
    reasons: FleetFitReason[];
}

export interface FleetFit {
    op: string;
    fits: boolean;
    roles: Record<string, FleetFitRole>;
}

/** a used capability: any because entry that names a mission or step. */
function fn_isUsed(p_because: { mission?: string; step?: string }[]): boolean {
    return p_because.some((b) => b.mission !== undefined || b.step !== undefined);
}

/** '(warn.say)'-style provenance of the first use of a capability. */
function fn_firstUse(
    p_because: { mission?: string; step?: string; what: string }[],
): string {
    const c_b = p_because.find((b) => b.mission !== undefined) ?? p_because[0];
    if (c_b === undefined) return '';
    const c_where = c_b.mission !== undefined
        ? `${c_b.mission}${c_b.step !== undefined ? `.${c_b.step}` : ''}`
        : (c_b.step ?? '');
    return c_where !== '' ? ` (${c_where})` : '';
}

/**
 * The sheet as a synthetic Operation: used namespaces become requires,
 * one marker mission preserves the sensor-only bit so fn_roleAllSensor
 * inside the fit checks reads the same truth the real op carries.
 */
function fn_opFromSheet(p_sheet: RequirementsSheet): Operation {
    const c_roles: Record<string, unknown> = {};
    const c_missions: Record<string, Record<string, unknown>> = {};
    for (const [c_name, c_role] of Object.entries(p_sheet.roles)) {
        c_roles[c_name] = {
            count: c_role.count.min === c_role.count.max
                ? c_role.count.min : { min: c_role.count.min, max: c_role.count.max },
            vehicle: c_role.vehicle,
            start: c_role.start,
            requires: c_role.capabilities
                .filter((c) => fn_isUsed(c.because)).map((c) => c.ns),
        };
        const c_marker: Record<string, unknown> = c_role.sensor_only
            ? { id: 'probe', do: 'cap.probe' }
            : { id: 'probe', nav: 'wp', pos: [0, 0, 0] };
        c_missions[c_name] = {
            probe: { trigger: 'op.start', end: 'hold', steps: [c_marker] },
        };
    }
    return {
        fileType: 'de_operation', schema: 'de.operation/2', op: p_sheet.op,
        roles: c_roles,
        missions: c_missions,
    } as unknown as Operation;
}

/**
 * The role's sheet limits vs one unit's airframe. Returns failing
 * reasons only; a unit without airframe numbers reports nothing —
 * 'unknown' is honest, not a verdict. A hand-edited de.fleet/1 airframe
 * missing endurance_s/reserve_pct counts as 'without numbers': the
 * absent field must never become a NaN verdict (MP-0344).
 */
function fn_limitReasons(
    p_role: string, p_unitName: string, p_limits: RequirementsSheet['roles'][string]['limits'],
    p_unit: FleetUnit | undefined,
): FleetFitReason[] {
    const c_out: FleetFitReason[] = [];
    const c_af = p_unit?.airframe;
    if (c_af === undefined) return c_out;
    if (p_limits.endurance_s !== null && fn_airframeUsable(c_af)) {
        const c_usable = c_af.endurance_s * (1 - c_af.reserve_pct);
        c_out.push(c_usable >= p_limits.endurance_s
            ? {
                ok: true, code: 'limits', unit: p_unitName,
                text: `endurance ~${Math.round(c_usable)}s usable ≥ ~${p_limits.endurance_s}s needed`,
            }
            : {
                ok: false, code: 'limits', unit: p_unitName,
                text: `limits exceeded — endurance ~${Math.round(c_usable)}s usable < ~${p_limits.endurance_s}s the role needs`,
            });
    }
    return c_out;
}

/**
 * Fit a fleet to a requirements sheet. `p_fleet` is a parsed
 * de.fleet/1 doc (fn_parseFleet); the answer is per role: fit verdict,
 * the suggested unit assignment and the reasons. `p_pkgSchemas` maps
 * role -> the de.package schema its compiled package carries (MP-0509)
 * — absent, the schema reason stays 'unknown' like an unreported unit.
 */
export function fn_fitFleet(
    p_sheet: RequirementsSheet, p_fleet: FleetFile,
    p_pkgSchemas?: Record<string, string>,
): FleetFit {
    const c_op = fn_opFromSheet(p_sheet);
    const c_vehicles = fn_fleetToVehicles(p_fleet);
    const c_byName: Record<string, FleetUnit> = p_fleet.units ?? {};

    // every fleet unit against every role — same rule fn_vehicleFitsRole
    // runs live; the limits check layers the sheet/airframe numbers on top
    const c_fit: Record<string, Record<string, { ok: boolean; reasons: FleetFitReason[] }>> = {};
    for (const c_roleName of Object.keys(p_sheet.roles)) {
        c_fit[c_roleName] = {};
        const c_limits = p_sheet.roles[c_roleName].limits;
        for (const c_v of c_vehicles) {
            const c_live = fn_vehicleFitsRole(c_op, c_roleName, c_v, {},
                p_pkgSchemas?.[c_roleName]);
            const c_reasons: FleetFitReason[] = c_live.reasons
                .filter((r) => r.code !== 'busy' && r.code !== 'offline' && r.code !== 'bound')
                .map((r) => ({
                    ok: r.ok, code: r.code as FleetFitCode,
                    text: r.text, unit: c_v.name, ns: r.ns,
                }));
            c_reasons.push(...fn_limitReasons(c_roleName, c_v.name, c_limits, c_byName[c_v.name]));
            c_fit[c_roleName][c_v.name] = {
                ok: !c_reasons.some((r) => !r.ok), reasons: c_reasons,
            };
        }
    }

    // the suggested assignment — the live suggester, same candidates
    const c_suggest = fn_suggestBinding(c_op, c_vehicles, p_pkgSchemas);
    const c_nameByParty = new Map(c_vehicles.map((v) => [v.party, v.name]));

    const c_roles: Record<string, FleetFitRole> = {};
    for (const [c_roleName, c_role] of Object.entries(p_sheet.roles)) {
        const c_reasons: FleetFitReason[] = [];
        const c_parties = c_suggest[c_roleName] ?? [];
        const c_units = c_parties
            .map((p) => c_nameByParty.get(p))
            .filter((n): n is string => n !== undefined);

        // a used capability NO fitting candidate advertises names its
        // because step — 'missing sound (warn.say)'. A unit blocked only
        // by caps/limits/schema/autopilot still advertises its caps —
        // it stays a candidate so the provenance never blames a cap the
        // unit actually has (MP-0509).
        const c_candidates = c_vehicles.filter(
            (v) => c_fit[c_roleName][v.name]?.ok === true
                || c_fit[c_roleName][v.name]?.reasons.every(
                    (r) => r.ok || r.code === 'caps' || r.code === 'limits'
                        || r.code === 'schema' || r.code === 'autopilot'));
        for (const c_cap of c_role.capabilities) {
            if (!fn_isUsed(c_cap.because)) continue;
            const c_some = c_candidates.some(
                (v) => Object.keys(c_byName[v.name]?.caps ?? {})
                    .some((ns) => ns === c_cap.ns || ns.startsWith(`${c_cap.ns}_`)));
            if (!c_some) {
                c_reasons.push({
                    ok: false, code: 'caps', ns: c_cap.ns,
                    text: `missing '${c_cap.ns}'${fn_firstUse(c_cap.because)}`,
                });
            }
        }

        // per-unit failures of the suggested members
        for (const c_unitName of c_units) {
            for (const c_r of c_fit[c_roleName][c_unitName]?.reasons ?? []) {
                if (!c_r.ok) c_reasons.push(c_r);
            }
        }

        // count.min is the hard floor (suggest fills to min only)
        if (c_units.length < c_role.count.min) {
            const c_fitting = c_vehicles.filter(
                (v) => c_fit[c_roleName][v.name]?.ok === true).length;
            c_reasons.push({
                ok: false, code: 'count',
                text: `not enough units — ${c_fitting} fit, role needs ${c_role.count.min}`,
            });
            // MP-0509 — a unit the suggester skipped on schema/autopilot
            // never reaches the per-unit loop; name those intrinsic
            // blockers so the short role says WHY the fleet falls short
            const c_seen = new Set<string>();
            for (const c_v of c_vehicles) {
                for (const c_r of c_fit[c_roleName][c_v.name]?.reasons ?? []) {
                    if (!c_r.ok && (c_r.code === 'schema' || c_r.code === 'autopilot')) {
                        const c_key = `${c_r.code}:${c_r.text}`;
                        if (!c_seen.has(c_key)) {
                            c_seen.add(c_key);
                            c_reasons.push(c_r);
                        }
                    }
                }
            }
        }

        c_roles[c_roleName] = {
            role: c_roleName,
            fit: c_units.length >= c_role.count.min
                && !c_reasons.some((r) => !r.ok),
            units: c_units,
            reasons: c_reasons,
        };
    }

    return {
        op: p_sheet.op,
        fits: Object.values(c_roles).every((r) => r.fit),
        roles: c_roles,
    };
}
