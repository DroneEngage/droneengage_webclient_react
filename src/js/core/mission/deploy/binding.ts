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
 *  - MP-0509: a flying unit whose autopilot is not ArduPilot/Generic
 *    does not fit a flying role; the unit's advertised pkgSchemas must
 *    include the role's compiled package schema (unknown never blocks)
 *  - Suggest (P6-05): a matching over the fitting vehicles, scarcest
 *    role first, filling every role up to its MIN only — the operator
 *    adds extras by hand; a vehicle fitting two roles cannot starve a
 *    role a different assignment satisfies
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

/**
 * true when the unit advertises the namespace (advert or bridge entry).
 * MP-0215 cam-scoped families: a bare requirement is also satisfied by
 * any `ns_<scope>` member (`visual_tracker` by `visual_tracker_cam1`) —
 * the fn_nsFamily rule; per-mission cam pins resolve separately in the
 * verifier through fn_resolveCamNamespace.
 */
export function fn_capPresent(caps: CapCapsMap | undefined, ns: string): boolean {
    if (caps === undefined || caps === null) return false;
    if (caps[ns] !== undefined && caps[ns] !== null) return true;
    const prefix = `${ns}_`;
    for (const key of Object.keys(caps)) {
        if (key.startsWith(prefix) && caps[key] !== undefined && caps[key] !== null) return true;
    }
    return false;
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
 * MP-0509 — MAV_AUTOPILOT_* wire values the fit gates on, kept local so
 * this module stays free of the mavlink bundle (same rule as the
 * FENCE_TYPE_* constants in compile.ts). Mission v2 nav is ArduPilot
 * only: de_comm refuses the rest at PREPARE (MP-0508), so the bind
 * grid flags them first.
 */
const AP_GENERIC = 0;          // MAV_AUTOPILOT_GENERIC — de_mavlink treats as ArduPilot
const AP_ARDUPILOTMEGA = 3;    // MAV_AUTOPILOT_ARDUPILOTMEGA
const AP_PX4 = 12;             // MAV_AUTOPILOT_PX4

/** display names for the autopilot ids the fit does not accept. */
const AP_NAMES: Record<number, string> = {
    1: 'reserved', 2: 'SLUGS', 4: 'OpenPilot',
    5: 'generic waypoints', 6: 'generic waypoints+nav', 7: 'generic mission',
    8: 'invalid', 9: 'PPZ', 10: 'UDB', 11: 'FlexiPilot',
    13: 'SMACCMPilot', 14: 'AutoQuad', 15: 'Armazila', 16: 'AeroB',
    17: 'ASLUAV', 18: 'SmartAP', 19: 'AirRails', 20: 'Fusion Reflex',
};

/** the 'autopilot' fit reason for one MAV_AUTOPILOT_* id. */
function fn_autopilotReason(p_ap: number): FitReason {
    if (p_ap === AP_ARDUPILOTMEGA) {
        return { ok: true, code: 'autopilot', text: 'autopilot ArduPilot' };
    }
    if (p_ap === AP_GENERIC) {
        return { ok: true, code: 'autopilot', text: 'autopilot generic (ArduPilot-compatible)' };
    }
    if (p_ap === AP_PX4) {
        return { ok: false, code: 'autopilot', text: 'PX4 is not supported by mission v2' };
    }
    return { ok: false, code: 'autopilot',
        text: `autopilot ${AP_NAMES[p_ap] ?? `#${p_ap}`} is not supported by mission v2` };
}

/**
 * Why a vehicle fits (or not) one role. `partyRole` is the party->role map
 * of the binding being edited (so "already bound" reads live).
 * `p_pkgSchema` is the de.package schema the role's compiled package
 * carries (undefined = not known — the schema reason stays 'unknown').
 */
export function fn_vehicleFitsRole(
    op: Operation,
    roleName: string,
    v: DeployVehicle,
    partyRole: Record<string, string>,
    p_pkgSchema?: string,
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

    // MP-0509 — a flying unit whose autopilot mission v2 cannot fly is
    // flagged at bind time (de_comm refuses it at PREPARE). A static
    // unit has no FC — no autopilot reason; an unreported id stays silent.
    if (cls !== 'static' && want !== 'static' && typeof v.autopilot === 'number') {
        reasons.push(fn_autopilotReason(v.autopilot));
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
            reasons.push({ ok: false, code: 'caps', ns,
                text: `missing '${ns}'` });
        } else if (ns === 'payload') {
            const owner = fn_capOwner(v.caps, ns);
            reasons.push(owner !== undefined && owner !== ''
                ? { ok: true, code: 'caps', ns, text: `payload owner: ${owner}` }
                : { ok: false, code: 'caps', ns, text: 'payload owner unknown' });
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

    // X1/MP-0509: the role's COMPILED package schema vs the schemas the
    // unit advertises (comm.pkg_schemas) — the compiler emits
    // de.package/2 to 2.7, not a fixed 2.2. A unit that does not report
    // the list, or a role whose package will not compile, shows
    // 'unknown' and never blocks: an older supervisor may still take it.
    if (v.pkgSchemas === undefined) {
        reasons.push({ ok: true, code: 'schema',
            text: 'pkg schema unknown — the unit can have an older supervisor' });
    } else if (p_pkgSchema === undefined) {
        reasons.push({ ok: true, code: 'schema',
            text: 'package schema unknown — the unit can have an older supervisor' });
    } else {
        reasons.push(v.pkgSchemas.includes(p_pkgSchema)
            ? { ok: true, code: 'schema', text: `accepts ${p_pkgSchema}` }
            : { ok: false, code: 'schema', text: `needs ${p_pkgSchema}` });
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
    p_pkgSchemas?: Record<string, string>,
): Record<string, Record<string, RoleFit>> {
    const partyRole: Record<string, string> = {};
    for (const [role, parties] of Object.entries(binding)) {
        for (const p of parties) partyRole[p] = role;
    }
    const fits: Record<string, Record<string, RoleFit>> = {};
    for (const roleName of Object.keys(op.roles ?? {})) {
        fits[roleName] = {};
        for (const v of vehicles) {
            fits[roleName][v.party] = fn_vehicleFitsRole(op, roleName, v, partyRole, p_pkgSchemas?.[roleName]);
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
    p_pkgSchemas?: Record<string, string>,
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
            const fit = fn_vehicleFitsRole(op, roleName, v, partyRoleFinal, p_pkgSchemas?.[roleName]);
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

/** the class a candidate counts as for one role (isStatic wins). */
function fn_vehicleCls(p_v: DeployVehicle): VehicleClass | undefined {
    return p_v.isStatic ? 'static' : p_v.vehicleClass;
}

/**
 * TASK-P6-05 — Suggest, reworked per the P6-05 spec: a MATCHING over
 * the fitting vehicles (augmenting paths, scarcest role first), so a
 * vehicle that fits two roles can never block a valid assignment —
 * when it has to move, its old role looks for a replacement.
 * Roles fill up to their MIN only: the operator adds spare vehicles
 * by hand. Roles that cannot reach min are left short — the binding
 * validation lists them.
 *
 * Class rule: every role's members share one vehicle class. The role's
 * class is picked by a budgeted search over candidate classes (for an
 * 'any' role the class with the widest reach is tried first), and the
 * capacitated matching runs under each pick until every role reaches
 * min. When no assignment fills all roles, the scarcest-first pass
 * still leaves the best partial binding.
 */
export function fn_suggestBinding(
    op: Operation,
    vehicles: DeployVehicle[],
    p_pkgSchemas?: Record<string, string>,
): RoleBinding {
    const roleNames = Object.keys(op.roles ?? {});
    const binding: RoleBinding = {};
    if (roleNames.length === 0) return binding;

    // candidates ignore the 'bound' reason — the binding is built fresh
    const c_cand: Record<string, DeployVehicle[]> = {};
    const c_min: Record<string, number> = {};
    const c_clsList: Record<string, VehicleClass[]> = {};
    for (const c_roleName of roleNames) {
        c_cand[c_roleName] = vehicles.filter((p_v) =>
            fn_vehicleFitsRole(op, c_roleName, p_v, {}, p_pkgSchemas?.[c_roleName]).fit);
        c_min[c_roleName] = fn_roleCountRange(op.roles?.[c_roleName]?.count).min;
        const c_cls: VehicleClass[] = [];
        for (const c_v of c_cand[c_roleName]) {
            const c_one = fn_vehicleCls(c_v);
            if (c_one !== undefined && !c_cls.includes(c_one)) c_cls.push(c_one);
        }
        // widest reach first — the cheapest guess at a free class
        c_cls.sort((a, b) =>
            c_cand[c_roleName].filter((v) => fn_vehicleCls(v) === b).length
            - c_cand[c_roleName].filter((v) => fn_vehicleCls(v) === a).length);
        c_clsList[c_roleName] = c_cls;
    }
    // scarcest first; declaration order is the tiebreak
    const c_order = [...roleNames].sort((a, b) =>
        (c_cand[a].length - c_cand[b].length)
        || (roleNames.indexOf(a) - roleNames.indexOf(b)));

    /**
     * A capacitated bipartite matching under a fixed per-role class pick:
     * repeatedly augment each role toward min. Augmenting paths relocate
     * vehicles — a moved vehicle's old role finds a replacement through
     * the same DFS — so the result is a max b-matching for the pick.
     */
    const fn_match = (
        p_pick: Record<string, VehicleClass | undefined>,
    ): { full: boolean; members: Record<string, string[]> } => {
        const c_assign: Record<string, string> = {};   // party -> role
        const c_members: Record<string, string[]> = {};
        const fn_augment = (p_role: string, p_seenV: Set<string>, p_seenR: Set<string>): boolean => {
            for (const c_v of c_cand[p_role]) {
                if (fn_vehicleCls(c_v) !== p_pick[p_role]) continue;
                if (p_seenV.has(c_v.party)) continue;
                p_seenV.add(c_v.party);
                const c_owner = c_assign[c_v.party];
                if (c_owner === p_role) continue;       // already ours
                if (c_owner === undefined) {
                    c_assign[c_v.party] = p_role;
                    (c_members[p_role] ??= []).push(c_v.party);
                    return true;
                }
                if (p_seenR.has(c_owner)) continue;
                p_seenR.add(c_owner);
                // free the vehicle: the owner role must find a replacement
                c_members[c_owner] = (c_members[c_owner] ?? []).filter((p) => p !== c_v.party);
                delete c_assign[c_v.party];
                if (fn_augment(c_owner, p_seenV, p_seenR)) {
                    c_assign[c_v.party] = p_role;
                    (c_members[p_role] ??= []).push(c_v.party);
                    return true;
                }
                // no replacement — put the vehicle back
                c_assign[c_v.party] = c_owner;
                (c_members[c_owner] ??= []).push(c_v.party);
            }
            return false;
        };
        let c_full = true;
        for (const c_roleName of c_order) {
            while ((c_members[c_roleName]?.length ?? 0) < c_min[c_roleName]) {
                if (!fn_augment(c_roleName, new Set(), new Set())) break;
            }
            if ((c_members[c_roleName]?.length ?? 0) < c_min[c_roleName]) c_full = false;
        }
        return { full: c_full, members: c_members };
    };

    // ---- the class-choice search, budgeted — a pick whose matching
    // fills every role to min wins immediately; otherwise the pick with
    // the most assigned members stands as the best partial binding
    let c_found: Record<string, string[]> | null = null;
    let c_bestMembers: Record<string, string[]> = {};
    let c_bestScore = -1;
    let c_budget = 256;
    const c_pick: Record<string, VehicleClass | undefined> = {};
    const fn_dfs = (p_i: number): void => {
        if (c_found !== null || c_budget <= 0) return;
        if (p_i >= c_order.length) {
            c_budget--;
            const c_res = fn_match(c_pick);
            const c_score = Object.values(c_res.members).reduce((s, m) => s + m.length, 0);
            if (c_res.full) { c_found = c_res.members; return; }
            if (c_score > c_bestScore) { c_bestScore = c_score; c_bestMembers = c_res.members; }
            return;
        }
        const c_r = c_order[p_i];
        const c_cls = c_clsList[c_r];
        if (c_cls.length === 0) {
            c_pick[c_r] = undefined;
            fn_dfs(p_i + 1);
            return;
        }
        for (const c of c_cls) {
            c_pick[c_r] = c;
            fn_dfs(p_i + 1);
            if (c_found !== null) return;
        }
    };
    fn_dfs(0);

    const c_members = c_found ?? c_bestMembers;

    for (const c_roleName of roleNames) binding[c_roleName] = c_members[c_roleName] ?? [];
    return binding;
}

/**
 * S12 + P6-05: arming exemption. A bound vehicle needs to be armed only
 * when its role's package has FC items AND the chosen start mission is
 * not a sensor mission (a static role's package is all-sensor ->
 * fc_items empty). A 'ground'-start role with auto_launch is exempt the
 * same way de_comm treats it: the supervisor launches after approval,
 * arming is not part of the START gate.
 */
export function fn_roleNeedsArm(
    op: Operation,
    roleName: string,
    cls: VehicleClass | undefined,
    startMission?: string,
): boolean {
    if (cls === 'static') return false;
    const c_role = op.roles?.[roleName];
    if (c_role?.start === 'ground' && c_role.auto_launch === true) return false;
    if (fn_roleAllSensor(op, roleName)) return false;
    if (startMission !== undefined) {
        const m = op.missions?.[roleName]?.[startMission] as Mission | undefined;
        if (m !== undefined && fn_missionIsSensor(m)) return false;
    }
    return true;
}

/**
 * MP-0497 — the binding after a unit replacement inside a live run:
 * `from` leaves `role`'s party list and `to` takes its slot (order
 * preserved). Returns the same binding object when `from` is not bound
 * to `role` — the caller's checks decide whether that is an error.
 */
export function fn_bindingReplace(
    p_binding: RoleBinding,
    p_role: string,
    p_from: string,
    p_to: string,
): RoleBinding {
    const parties = p_binding[p_role];
    if (parties === undefined || !parties.includes(p_from)) return p_binding;
    return {
        ...p_binding,
        [p_role]: parties.map((p) => (p === p_from ? p_to : p)),
    };
}
