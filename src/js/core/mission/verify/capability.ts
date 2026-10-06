/**
 * TASK-P5-03 — capability rules (P5-S3): does every role's plan match
 * the units actually bound to it?
 *
 *   CAP-001  error   a role's `requires` namespace, an action, a `do` or
 *                    a module event used in the role is missing from a
 *                    bound unit's registry (each unit checked). An
 *                    unbound role is checked against the Phase-1 stub —
 *                    one info says so.
 *   CAP-002  error   an action's `with` params are invalid for that
 *                    unit's advert (the P3-04 form/param validator).
 *   CAP-003  error   a role using payload.* is bound to a unit where no
 *                    module owns `payload`; an info names the owner
 *                    module otherwise (gpio vs de_mavlink fc_gripper).
 *   CAP-004  error   vehicle-class mismatch between the role
 *                    (`vehicle`) and a bound unit — incl. the SU-01
 *                    static rules (a static unit fills only
 *                    sensor-only roles).
 *   CAP-005  warning a deprecated action alias is used
 *                    (`deprecated_alias` in the advert).
 *
 * Context (V4): CAP-002/003/005 `needs: binding, registries`, CAP-004
 * `binding, fleet`. CAP-001 always runs: unbound roles are checked
 * against the Phase-1 stub, and a bound unit with no registry is a
 * warning (the deploy gate needs an ack, never a silent skip).
 * ctx.registries values may be real CapRegistry objects OR
 * serialized 1089 merged views (UnitCapabilities — the .ctx.json
 * fixture form); fn_asRegistry normalizes both.
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import {
    fn_checkParamsExpr, fn_registryFromStub, fn_registryFromUnitCaps,
    type CapRegistry,
} from '../capRegistry';
import { fn_missionIsSensor } from '../validate';
import { fn_registerRule } from './registry';
import type {
    CapReportEntry, UnitCapabilities,
} from '../capTypes';
import type {
    CondTerm, GateSpec, Mission, Operation, StepAction,
} from '../types';

/* ------------------------------------------------------------------ *
 *  Rule ids                                                           *
 * ------------------------------------------------------------------ */

export const CAP_MISSING_RULE = 'CAP-001';
export const CAP_PARAMS_RULE = 'CAP-002';
export const CAP_PAYLOAD_RULE = 'CAP-003';
export const CAP_CLASS_RULE = 'CAP-004';
export const CAP_ALIAS_RULE = 'CAP-005';

/* ------------------------------------------------------------------ *
 *  Registry normalization                                              *
 * ------------------------------------------------------------------ */

/** a ctx.registries value: a live CapRegistry or a serialized 1089 view. */
type RegistryEntry = CapRegistry | UnitCapabilities;

function fn_isRegistry(v: unknown): v is CapRegistry {
    return v !== null && typeof v === 'object'
        && typeof (v as CapRegistry).namespaces === 'function'
        && typeof (v as CapRegistry).action === 'function';
}

/** normalize a ctx.registries entry to a CapRegistry. */
function fn_asRegistry(v: RegistryEntry | undefined, p_unit: string): CapRegistry | undefined {
    if (v === undefined || v === null) return undefined;
    if (fn_isRegistry(v)) return v;
    try {
        return fn_registryFromUnitCaps(v as UnitCapabilities, p_unit);
    } catch (e) {
        return undefined;
    }
}

/** the module id owning `ns` — raw report entry, else the registry accessor. */
function fn_nsOwner(v: RegistryEntry | undefined, p_ns: string): string | undefined {
    if (v === undefined || v === null) return undefined;
    if (fn_isRegistry(v)) return v.owner?.(p_ns);
    const entry = (v as UnitCapabilities).caps?.[p_ns];
    if (entry !== null && entry !== undefined && (entry as CapReportEntry).advert !== undefined) {
        return (entry as CapReportEntry).module;
    }
    return undefined;
}

/* ------------------------------------------------------------------ *
 *  Per-role capability usage                                           *
 * ------------------------------------------------------------------ */

interface UsedAction {
    do: string;
    with?: Record<string, unknown>;
    path: string;
    mission: string;
}

interface RoleUse {
    /** namespaces listed in role.requires. */
    requires: string[];
    /** every action/do the role's missions invoke, with doc path. */
    actions: UsedAction[];
    /** declared event names the role references (trigger/gate/branch). */
    events: { name: string; path: string }[];
}

const RE_DOTTED = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

function fn_collectUse(p_op: Operation, p_role: string): RoleUse {
    const use: RoleUse = { requires: [], actions: [], events: [] };
    const role = p_op.roles?.[p_role];
    use.requires = Array.isArray(role?.requires) ? [...(role?.requires as string[])] : [];
    const declared = new Set<string>(Object.keys(p_op.events ?? {}));
    const pushEvent = (name: unknown, path: string): void => {
        // a "module event" is dotted and declared by the op — op.*/sys.*/
        // v1.* are system-produced, never unit-advertised.
        if (typeof name !== 'string' || !declared.has(name)) return;
        if (!RE_DOTTED.test(name) || name.startsWith('v1.')) return;
        use.events.push({ name, path });
    };
    const pushTerm = (t: CondTerm, path: string): void =>
        pushEvent(typeof t === 'string' ? t : t.event, path);
    const pushGate = (g: GateSpec, path: string): void => {
        pushEvent(g.event, `${path}.gate.event`);
        (g.all_of ?? []).forEach((t, j) => pushTerm(t, `${path}.gate.all_of[${j}]`));
        (g.any_of ?? []).forEach((t, j) => pushTerm(t, `${path}.gate.any_of[${j}]`));
    };
    const pushAction = (doId: unknown, withArgs: unknown, path: string, mid: string): void => {
        if (typeof doId !== 'string' || !RE_DOTTED.test(doId)) return;
        use.actions.push({
            do: doId,
            ...(withArgs !== undefined ? { with: withArgs as Record<string, unknown> } : {}),
            path, mission: mid,
        });
    };
    const pushStepAction = (a: StepAction, path: string, mid: string): void =>
        pushAction(a?.do, a?.with, path, mid);

    for (const [mid, m] of Object.entries(p_op.missions?.[p_role] ?? {})) {
        const mpath = `missions.${p_role}.${mid}`;
        const trig = typeof m.trigger === 'string' ? m.trigger : m.trigger?.event;
        pushEvent(trig, `${mpath}.trigger`);
        for (let i = 0; i < (m.steps ?? []).length; ++i) {
            const s = (m.steps as NonNullable<Mission['steps']>)[i];
            const spath = `${mpath}.steps[${i}]`;
            if ('nav' in s) {
                (s.actions ?? []).forEach((a, j) => pushStepAction(a, `${spath}.actions[${j}]`, mid));
            } else if ('pattern' in s) {
                for (const which of ['start', 'end'] as const) {
                    (s.lane_actions?.[which] ?? []).forEach((a, j) =>
                        pushStepAction(a, `${spath}.lane_actions.${which}[${j}]`, mid));
                }
                (s.actions ?? []).forEach((a, j) => pushStepAction(a, `${spath}.actions[${j}]`, mid));
            } else if ('do' in s) {
                pushAction(s.do, s.with, `${spath}`, mid);
            } else if ('gate' in s) {
                pushGate(s.gate, spath);
            } else if ('branch' in s) {
                pushEvent(s.branch.if_event, `${spath}.branch.if_event`);
            }
        }
        (m.each_point?.actions ?? []).forEach((a, j) =>
            pushStepAction(a, `${mpath}.each_point.actions[${j}]`, mid));
        (m.on_exit ?? []).forEach((x, j) =>
            pushAction(x?.do, x?.with, `${mpath}.on_exit[${j}]`, mid));
    }
    return use;
}

/** bound unit ids of a role ([] when unbound). */
function fn_boundUnits(p_ctx: { binding?: Record<string, string[]> }, p_role: string): string[] {
    const list = p_ctx.binding?.[p_role];
    return Array.isArray(list) ? list.filter((u) => typeof u === 'string') : [];
}

/** a mission library that holds flight content (non-sensor, or a template). */
function fn_roleHasFlight(p_op: Operation, p_role: string): boolean {
    return Object.values(p_op.missions?.[p_role] ?? {}).some(
        (m) => !fn_missionIsSensor(m as Mission));
}

/* ------------------------------------------------------------------ *
 *  CAP-001 — everything the role uses must exist on each bound unit    *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: CAP_MISSING_RULE,
    title: 'role capability missing from a bound unit',
    level: 'op',
    // no `needs`: an unbound role is checked against the stub, and a bound
    // unit with no registry is a warning — never a silent "not checked"
    run(input, ctx, emit) {
        const op = input as Operation;
        const stub = fn_registryFromStub();
        const check = (role: string, use: RoleUse, reg: CapRegistry, label: string): void => {
            const missingNs = new Set<string>();
            for (const ns of use.requires) {
                if (reg.namespaces().has(ns)) continue;
                missingNs.add(ns);
                emit({
                    sev: 'error', path: `roles.${role}.requires`,
                    where: { role },
                    msg: `role '${role}' requires capability '${ns}' — ` +
                         `not advertised by ${label}`,
                });
            }
            for (const a of use.actions) {
                if (reg.action(a.do) !== undefined) continue;
                // a namespace the requires-check already blamed is not
                // reported twice
                if (missingNs.has(a.do.split('.')[0])) continue;
                emit({
                    sev: 'error', path: `${a.path}.do`,
                    where: { role, mission: a.mission },
                    msg: `action '${a.do}' used by role '${role}' is not in ` +
                         `${label}'s registry`,
                });
            }
            // module events: only meaningful against a unit advert — the
            // role waits on <ns>.<ev> the bound unit must produce; a ns
            // already blamed by the requires check is not reported twice
            if (reg.source === 'unit') {
                for (const e of use.events) {
                    const ns = e.name.split('.')[0];
                    if (missingNs.has(ns)) continue;
                    if (reg.event(e.name) !== undefined) continue;
                    emit({
                        sev: 'error', path: e.path,
                        where: { role },
                        msg: `module event '${e.name}' waited on by role '${role}' ` +
                             `is not advertised by ${label}`,
                    });
                }
            }
        };
        for (const role of Object.keys(op.roles ?? {})) {
            const use = fn_collectUse(op, role);
            const units = fn_boundUnits(ctx, role);
            if (units.length === 0) {
                emit({
                    sev: 'info', path: `roles.${role}`,
                    where: { role },
                    msg: `role '${role}' is not bound — capability check ran ` +
                         'against the Phase-1 stub',
                });
                check(role, use, stub, 'the Phase-1 stub');
                continue;
            }
            for (const u of units) {
                const reg = fn_asRegistry(ctx.registries?.[u], u);
                if (reg === undefined) {
                    emit({
                        sev: 'warning', path: `roles.${role}`,
                        where: { role },
                        data: { unit: u },
                        msg: `unit ${u} bound to role '${role}' has not reported its capabilities ` +
                             '(1089) — the capability checks did not run for it; ' +
                             'wait for it or acknowledge',
                    });
                    continue;
                }
                check(role, use, reg, `unit ${u}`);
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  CAP-002 — action params against the bound unit's advert             *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: CAP_PARAMS_RULE,
    title: 'action params invalid for the bound unit advert',
    level: 'op',
    needs: ['binding', 'registries'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const role of Object.keys(op.roles ?? {})) {
            const use = fn_collectUse(op, role);
            for (const u of fn_boundUnits(ctx, role)) {
                const reg = fn_asRegistry(ctx.registries?.[u], u);
                if (reg === undefined || reg.source !== 'unit') continue;
                for (const a of use.actions) {
                    const action = reg.action(a.do);
                    // missing actions are CAP-001's finding; bridge/stub
                    // entries are untyped hints — nothing to check
                    if (action === undefined || action.src === 'bridge') continue;
                    const chk = fn_checkParamsExpr(action, a.with);
                    for (const e of chk.errors) {
                        emit({
                            sev: 'error', path: `${a.path}.with.${e.path}`,
                            where: { role, mission: a.mission },
                            msg: `'${a.do}' on unit ${u}: ${e.message} ` +
                                 `(param '${e.path}')`,
                        });
                    }
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  CAP-003 — who owns `payload` on each bound unit                     *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: CAP_PAYLOAD_RULE,
    title: 'payload.* needs a payload owner on the bound unit',
    level: 'op',
    needs: ['binding', 'registries'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const role of Object.keys(op.roles ?? {})) {
            const use = fn_collectUse(op, role);
            const payloadUses = use.actions.filter((a) => a.do.split('.')[0] === 'payload');
            if (payloadUses.length === 0) continue;
            for (const u of fn_boundUnits(ctx, role)) {
                const reg = fn_asRegistry(ctx.registries?.[u], u);
                const owner = fn_nsOwner(ctx.registries?.[u], 'payload');
                const has = (reg !== undefined && reg.namespaces().has('payload'))
                    || owner !== undefined;
                if (!has) {
                    emit({
                        sev: 'error', path: payloadUses[0].path,
                        where: { role, mission: payloadUses[0].mission },
                        msg: `role '${role}' uses payload.* but no module owns ` +
                             `'payload' on unit ${u}`,
                    });
                    continue;
                }
                emit({
                    sev: 'info', path: `roles.${role}`,
                    where: { role },
                    data: { unit: u, owner: owner ?? null },
                    msg: `role '${role}' payload.* on unit ${u} is owned by ` +
                         `module '${owner ?? 'unknown (registry lacks module ids)'}' ` +
                         '(gpio vs de_mavlink fc_gripper decides who drops)',
                });
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  CAP-004 — vehicle class vs bound unit                               *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: CAP_CLASS_RULE,
    title: 'vehicle class mismatch between role and bound unit',
    level: 'op',
    needs: ['binding', 'fleet'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, r] of Object.entries(op.roles ?? {})) {
            const want = r?.vehicle;   // undefined | 'any' = no constraint
            const flight = fn_roleHasFlight(op, role);
            for (const u of fn_boundUnits(ctx, role)) {
                const cls = ctx.fleet?.[u]?.cls;
                if (cls === undefined) {
                    emit({
                        sev: 'info', path: `roles.${role}`,
                        where: { role },
                        msg: `unit ${u} bound to role '${role}' reports no vehicle ` +
                             'class — class check skipped for it',
                    });
                    continue;
                }
                if (want !== undefined && want !== 'any' && want !== cls) {
                    emit({
                        sev: 'error', path: `roles.${role}.vehicle`,
                        where: { role },
                        msg: `role '${role}' needs vehicle '${want}' but unit ${u} ` +
                             `is '${cls}'`,
                    });
                    continue;
                }
                // SU-01 — a static unit fills a sensor-only role only
                if (cls === 'static' && flight) {
                    emit({
                        sev: 'error', path: `roles.${role}`,
                        where: { role },
                        msg: `unit ${u} is static (no FC) but role '${role}' has ` +
                             'flight missions — a static unit can only hold ' +
                             'sensor missions (SU-01)',
                    });
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  CAP-005 — deprecated action aliases                                 *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: CAP_ALIAS_RULE,
    title: 'a deprecated action alias is used',
    level: 'op',
    needs: ['binding', 'registries'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const role of Object.keys(op.roles ?? {})) {
            const use = fn_collectUse(op, role);
            for (const u of fn_boundUnits(ctx, role)) {
                const reg = fn_asRegistry(ctx.registries?.[u], u);
                if (reg === undefined || reg.source !== 'unit') continue;
                const all = reg.actions();
                for (const a of use.actions) {
                    const action = reg.action(a.do);
                    // the registry stores the SAME action object under its
                    // deprecated alias name — the used name is an alias iff
                    // its action part is the advert's deprecated_alias
                    if (action === undefined || action.src === 'bridge') continue;
                    const ns = a.do.split('.')[0];
                    const act = a.do.slice(ns.length + 1);
                    if (action.deprecated_alias !== act) continue;
                    const current = all.find((n) =>
                        n !== a.do && n.startsWith(`${ns}.`) && reg.action(n) === action);
                    emit({
                        sev: 'warning', path: `${a.path}.do`,
                        where: { role, mission: a.mission },
                        msg: `'${a.do}' is a deprecated alias on unit ${u}` +
                             (current !== undefined ? ` — use '${current}'` : ''),
                    });
                }
            }
        }
    },
});
