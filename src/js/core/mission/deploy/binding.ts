/**
 * TASK-P4A-09 — the binding model + fit checks (pure).
 *
 * Every function takes plain data: the parsed de.operation/2 doc, a
 * DeployVehicle list and the current RoleBinding. No session, DOM or
 * socket imports — the deploy dialog and P6-05's wizard are thin shells
 * over this file.
 *
 * Rules implemented (task spec + SU amendment + review B2):
 *  - count: min <= |bound| <= max (int count = {min:n, max:n})
 *  - vehicle class: role.vehicle 'any' fits every class; 'static' fits
 *    only static units; a static unit fits only 'static'/'any' roles and
 *    only when every mission of the role is a sensor mission (S1)
 *  - requires: every namespace must be present in the unit's merged caps
 *    map; 'payload' additionally shows the owning module (B2)
 *  - one party may not be bound to two roles; all vehicles of a role must
 *    share one class (which also forbids static+flying mixes, S16)
 *  - a unit already bound to / running ANOTHER operation does not fit
 *  - Suggest fills roles greedily with fitting vehicles (up to max)
 */
import type { Operation, Role, RoleCount, VehicleClass, Mission } from '../types';
import type { CapCapsMap, CapReportEntry } from '../capTypes';
import { fn_missionIsSensor } from '../validate';
import type {
    DeployVehicle, FitReason, RoleFit, RoleBinding,
    BindingCheck, BindingDiag, RoleMissionOption,
} from './deployTypes';

/** role.count -> {min,max}; an int binds exactly that many (schema default 1). */
export function fn_roleCountRange(count: RoleCount | undefined): { min: number; max: number } {
    if (typeof count === 'number') return { min: count, max: count };
    if (count !== null && typeof count === 'object'
        && typeof count.min === 'number' && typeof count.max === 'number') {
        return { min: count.min, max: count.max };
    }
    return { min: 1, max: 1 };
}

/**
 * Owner module of a namespace in the merged caps map; undefined when the
 * unit does not advertise it or it is a bridge-only entry (telemetry/comm/
 * swarm/p2p aliases carry no module owner).
 */
export function fn_capOwner(caps: CapCapsMap | undefined, ns: string): string | undefined {
    const e = caps?.[ns];
    if (e === undefined || e === null) return undefined;
    if ((e as { src?: string }).src === 'bridge') return undefined;
    return (e as CapReportEntry).module;
}

/** true when the unit advertises the namespace (advert or bridge entry). */
export function fn_capPresent(caps: CapCapsMap | undefined, ns: string): boolean {
    const e = caps?.[ns];
    return e !== undefined && e !== null;
}

/** every mission of a role is a sensor mission (no nav/set steps). */
export function fn_roleAllSensor(op: Operation, roleName: string): boolean {
    const missions = (op.missions?.[roleName] ?? {}) as Record<string, Mission>;
    const list = Object.values(missions);
    return list.length > 0 && list.every((m) => fn_missionIsSensor(m));
}

/** the role's start-mission candidates, for the START picker. */
export function fn_roleMissions(op: Operation, roleName: string): RoleMissionOption[] {
    const missions = (op.missions?.[roleName] ?? {}) as Record<string, Mission>;
    return Object.keys(missions).map((id) => {
        const m = missions[id];
        const t = m?.trigger;
        const trig = typeof t === 'string' ? t
            : (t !== null && typeof t === 'object' ? t.event : '');
        return { id, isSensor: fn_missionIsSensor(m), isStart: trig === 'op.start' };
    });
}

/**
 * The vehicle class a role compiles for: `role.vehicle` when concrete,
 * else the class of the first bound vehicle (spec step 2). Mixed classes
 * inside the role are an error surfaced by fn_validateBinding.
 */
export function fn_roleVehicleClass(
    role: Role | undefined,
    parties: string[],
    byParty: Record<string, DeployVehicle>,
): { cls?: VehicleClass; error?: string } {
    if (role !== undefined && role.vehicle !== undefined && role.vehicle !== 'any') {
        return { cls: role.vehicle as VehicleClass };
    }
    const first = parties.length > 0 ? byParty[parties[0]] : undefined;
    if (first === undefined) return {};
    const cls = first.isStatic ? 'static' : first.vehicleClass;
    if (cls === undefined) {
        return { error: `vehicle '${first.name || first.party}' has an unknown vehicle type` };
    }
    return { cls };
}

/**
 * Why a vehicle fits (or not) one role. `partyRole` is the party->role map
 * of the binding being edited (so "already bound" reads live).
 */
export function fn_vehicleFitsRole(
    op: Operation,
    roleName: string,
    v: DeployVehicle,
    partyRole: Record<string, string>,
): RoleFit {
    const reasons: FitReason[] = [];
    const role = op.roles?.[roleName];

    if (role === undefined) {
        reasons.push({ ok: false, code: 'type', text: `no such role '${roleName}'` });
        return { party: v.party, fit: false, reasons };
    }

    if (!v.online) {
        reasons.push({ ok: false, code: 'offline', text: 'offline' });
    }

    // vehicle type: a static unit fits only 'static'/'any' roles; a flying
    // unit never fits 'static'; 'any' fits every class
    const want = role.vehicle ?? 'any';
    const cls: VehicleClass | undefined = v.isStatic ? 'static' : v.vehicleClass;
    if (cls === undefined) {
        reasons.push({ ok: false, code: 'type', text: 'vehicle type unknown' });
    } else if (cls === 'static') {
        if (want === 'any' || want === 'static') {
            reasons.push({ ok: true, code: 'type', text: 'static unit' });
        } else {
            reasons.push({ ok: false, code: 'type',
                text: `static unit - role wants '${want}'` });
        }
    } else if (want === 'static') {
        reasons.push({ ok: false, code: 'type',
            text: `'${cls}' - role wants a static unit` });
    } else if (want !== 'any' && cls !== want) {
        reasons.push({ ok: false, code: 'type',
            text: `'${cls}' - role wants '${want}'` });
    } else {
        reasons.push({ ok: true, code: 'type', text: cls });
    }

    // S1: a static-bound role may carry sensor missions only
    if (cls === 'static' && !fn_roleAllSensor(op, roleName)) {
        reasons.push({ ok: false, code: 'sensor',
            text: 'static units fly sensor missions only' });
    }

    // requires: every namespace must be advertised; 'payload' shows the
    // owner module (B2 - de_comm refuses a second owner at registration,
    // so a present entry IS the single owner)
    for (const ns of role.requires ?? []) {
        if (!fn_capPresent(v.caps, ns)) {
            reasons.push({ ok: false, code: 'caps',
                text: `missing '${ns}'` });
        } else if (ns === 'payload') {
            const owner = fn_capOwner(v.caps, ns);
            reasons.push(owner !== undefined && owner !== ''
                ? { ok: true, code: 'caps', text: `payload owner: ${owner}` }
                : { ok: false, code: 'caps', text: 'payload owner unknown' });
        }
    }

    const bound = partyRole[v.party];
    if (bound !== undefined && bound !== roleName) {
        reasons.push({ ok: false, code: 'bound', text: `bound to '${bound}'` });
    }

    if (v.busyOp !== undefined && v.busyOp !== '' && v.busyOp !== op.op) {
        reasons.push({ ok: false, code: 'busy',
            text: `running '${v.busyOp}'${v.busyState ? ` (${v.busyState})` : ''}` });
    }

    return { party: v.party, fit: !reasons.some((r) => !r.ok), reasons };
}

/**
 * Evaluate every vehicle against every declared role.
 * -> fits[roleName][party] = RoleFit
 */
export function fn_fitMatrix(
    op: Operation,
    vehicles: DeployVehicle[],
    binding: RoleBinding,
): Record<string, Record<string, RoleFit>> {
    const partyRole: Record<string, string> = {};
    for (const [role, parties] of Object.entries(binding)) {
        for (const p of parties) partyRole[p] = role;
    }
    const fits: Record<string, Record<string, RoleFit>> = {};
    for (const roleName of Object.keys(op.roles ?? {})) {
        fits[roleName] = {};
        for (const v of vehicles) {
            fits[roleName][v.party] = fn_vehicleFitsRole(op, roleName, v, partyRole);
        }
    }
    return fits;
}

/**
 * Validate a binding end-to-end (used before compile + PREPARE):
 * count limits, one-class-per-role, no party in two roles, each bound
 * vehicle fits its role and is a known online unit.
 */
export function fn_validateBinding(
    op: Operation,
    binding: RoleBinding,
    vehicles: DeployVehicle[],
): BindingCheck {
    const errors: BindingDiag[] = [];
    const byParty: Record<string, DeployVehicle> = {};
    for (const v of vehicles) byParty[v.party] = v;

    const partyRole: Record<string, string> = {};
    const roleClass: Record<string, VehicleClass | undefined> = {};

    for (const roleName of Object.keys(op.roles ?? {})) {
        const role = op.roles?.[roleName];
        const parties = binding[roleName] ?? [];
        const { min, max } = fn_roleCountRange(role?.count);
        if (parties.length < min) {
            errors.push({ path: `roles.${roleName}`,
                message: `role '${roleName}' needs at least ${min} vehicle(s) (${parties.length} bound)` });
        }
        if (parties.length > max) {
            errors.push({ path: `roles.${roleName}`,
                message: `role '${roleName}' takes at most ${max} vehicle(s) (${parties.length} bound)` });
        }

        // a party must not serve two roles
        for (const p of parties) {
            const prev = partyRole[p];
            if (prev !== undefined && prev !== roleName) {
                errors.push({ path: `roles.${roleName}`,
                    message: `'${p}' is also bound to '${prev}'` });
            } else {
                partyRole[p] = roleName;
            }
        }

        // one class per role (also forbids static+flying mixes)
        let cls: VehicleClass | undefined;
        let clsSet = false;
        for (const p of parties) {
            const v = byParty[p];
            if (v === undefined) {
                errors.push({ path: `roles.${roleName}`,
                    message: `'${p}' is not an online unit` });
                continue;
            }
            const vc: VehicleClass | undefined = v.isStatic ? 'static' : v.vehicleClass;
            if (vc === undefined) {
                errors.push({ path: `roles.${roleName}`,
                    message: `'${v.name || p}' has an unknown vehicle type` });
                continue;
            }
            if (!clsSet) { cls = vc; clsSet = true; }
            else if (vc !== cls) {
                errors.push({ path: `roles.${roleName}`,
                    message: `role '${roleName}' mixes '${cls}' and '${vc}' - all vehicles of a role must share one class` });
            }
        }
        roleClass[roleName] = clsSet ? cls : undefined;
    }

    // per-vehicle fit reasons become errors for the bound ones
    const partyRoleFinal = { ...partyRole };
    for (const [roleName, parties] of Object.entries(binding)) {
        if (op.roles?.[roleName] === undefined) {
            errors.push({ path: `roles.${roleName}`, message: `unknown role '${roleName}'` });
            continue;
        }
        for (const p of parties) {
            const v = byParty[p];
            if (v === undefined) continue;   // already reported
            const fit = fn_vehicleFitsRole(op, roleName, v, partyRoleFinal);
            for (const r of fit.reasons) {
                if (!r.ok && r.code !== 'bound') {
                    errors.push({ path: `roles.${roleName}`,
                        message: `'${v.name || p}': ${r.text}` });
                }
            }
        }
    }

    return { ok: errors.length === 0, errors, partyRole, roleClass };
}

/**
 * Suggest: fill each role greedily (declaration order) with fitting,
 * not-yet-assigned vehicles, up to the role's max.
 */
export function fn_suggestBinding(
    op: Operation,
    vehicles: DeployVehicle[],
): RoleBinding {
    const binding: RoleBinding = {};
    const partyRole: Record<string, string> = {};
    for (const roleName of Object.keys(op.roles ?? {})) {
        const { max } = fn_roleCountRange(op.roles?.[roleName]?.count);
        const chosen: string[] = [];
        for (const v of vehicles) {
            if (chosen.length >= max) break;
            if (partyRole[v.party] !== undefined) continue;
            const fit = fn_vehicleFitsRole(op, roleName, v, { ...partyRole, [v.party]: roleName });
            if (fit.fit) {
                chosen.push(v.party);
                partyRole[v.party] = roleName;
            }
        }
        binding[roleName] = chosen;
    }
    return binding;
}

/**
 * S12: arming exemption. A bound vehicle needs to be armed only when its
 * role's package has FC items AND the chosen start mission is not a sensor
 * mission (a static role's package is all-sensor -> fc_items empty).
 */
export function fn_roleNeedsArm(
    op: Operation,
    roleName: string,
    cls: VehicleClass | undefined,
    startMission?: string,
): boolean {
    if (cls === 'static') return false;
    if (fn_roleAllSensor(op, roleName)) return false;
    if (startMission !== undefined) {
        const m = op.missions?.[roleName]?.[startMission] as Mission | undefined;
        if (m !== undefined && fn_missionIsSensor(m)) return false;
    }
    return true;
}
