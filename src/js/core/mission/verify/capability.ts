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
 *   CAP-006  warning a declared `<ns>.<key>.<verb>` name (a waited-on
 *                    notification or an emitted command) addresses a
 *                    resource key the bound unit's advert does not list,
 *                    or whose class the verb's pattern does not allow
 *                    (PF-03 / PF-02).
 *   CAP-007  warning a trigger, gate term or branch waits on a name that
 *                    matches a `kind:"command"` event pattern and no fact
 *                    pattern — the Supervisor feeds the plan's own emits
 *                    back, so only the plan itself can release the wait
 *                    (PF-02).
 *   CAP-008  error   a detect.* target event's class list (B4-02:
 *                    `target` ∪ `classes`) has no bound unit that can
 *                    perceive the label — the 'perceive' advert's
 *                    classes[] (MP-0214) and the legacy
 *                    `visual_tracker.start` class enum are the sources;
 *                    every detection it produces would be dropped by
 *                    the world-model filter. Downgrades to a warning
 *                    when a bound perceiver enumerates no class list at
 *                    all (MP-0214 review: it cannot disprove the label).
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
    fn_checkParamsExpr, fn_nsFamily, fn_registryFromStub,
    fn_registryFromUnitCaps, fn_resolveCamNamespace,
    type CapRegistry, type CapRegistryAction,
} from '../capRegistry';
import { PHASE1_EVENT_NAMES } from '../capabilities.stub';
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
export const CAP_RESOURCE_RULE = 'CAP-006';
export const CAP_COMMAND_WAIT_RULE = 'CAP-007';
export const CAP_LABEL_RULE = 'CAP-008';
export const CAP_PERCEIVE_RULE = 'CAP-009';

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

/**
 * MP-0215 — a namespace is served when the registry lists it directly,
 * or when it names a cam-scoped family base (MP-0214's `perceive` →
 * `perceive_<cam_id>` adverts) and at least one member exists.
 */
function fn_regHasNs(reg: CapRegistry, ns: string): boolean {
    if (reg.namespaces().has(ns)) return true;
    return fn_nsFamily(reg, ns).length > 0;
}

/**
 * An action lookup that resolves a bare family action through the
 * family members (`perceive.configure` → `perceive_rgb.configure`) —
 * member schemas are identical, so the first match is the contract.
 * Mirrors the dispatch-side fallback.
 */
function fn_regAction(reg: CapRegistry, name: string): CapRegistryAction | undefined {
    const direct = reg.action(name);
    if (direct !== undefined) return direct;
    const dot = name.indexOf('.');
    if (dot <= 0) return undefined;
    const ns = name.substring(0, dot);
    const act = name.substring(dot + 1);
    for (const member of fn_nsFamily(reg, ns)) {
        const a = reg.action(`${member}.${act}`);
        if (a !== undefined) return a;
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
    /** declared event names the role's emit steps produce (commands/facts). */
    emits: { name: string; path: string }[];
}

const RE_DOTTED = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

function fn_collectUse(p_op: Operation, p_role: string): RoleUse {
    const use: RoleUse = { requires: [], actions: [], events: [], emits: [] };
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
    const pushEmit = (name: unknown, path: string): void => {
        // emit steps carry commands/facts into the same dotted surface —
        // same declared+dotted gate, kept in a separate list so CAP-001's
        // "waited on" semantics are unchanged
        if (typeof name !== 'string' || !declared.has(name)) return;
        if (!RE_DOTTED.test(name) || name.startsWith('v1.')) return;
        use.emits.push({ name, path });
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
            } else if ('perceive' in s) {
                // MP-0215 — the step compiles to a perceive.configure
                // invoke; registering it as that action gives CAP-001 the
                // namespace check and CAP-002 the param type-check for
                // free. The label/cam semantics are CAP-009's.
                const p = s.perceive;
                pushAction('perceive.configure',
                    (p !== null && typeof p === 'object')
                        ? {
                            classes: p.classes, min_conf: p.min_conf,
                            ...(p.cam !== undefined ? { cam: p.cam } : {}),
                        }
                        : undefined,
                    spath, mid);
            } else if ('track' in s) {
                // MP-0217 — the step compiles to a visual_tracker.lock
                // invoke (unlock is the supervisor's exit cleanup);
                // registering it gives CAP-001 the namespace check —
                // cam-scoped 'visual_tracker_<cam>' family members count
                // through fn_regAction — and CAP-002 the param
                // type-check. 'target' resolves trk/cam at run time, so
                // it registers a bare lock.
                const t = s.track;
                pushAction('visual_tracker.lock',
                    (t !== null && typeof t === 'object')
                        ? {
                            ...(t.trk !== undefined ? { trk: t.trk } : {}),
                            ...(t.cls !== undefined ? { class: t.cls } : {}),
                        }
                        : undefined,
                    spath, mid);
            } else if ('emit' in s) {
                pushEmit(s.emit, `${spath}.emit`);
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

/**
 * PF-03 — every name an `emit` step anywhere in the op produces (all
 * roles, all missions, declared or not). A name the op itself emits is
 * an op-internal fact: its producer is in the plan, so the CAP-001
 * module-event leg never applies to it (liveness owns that question).
 */
function fn_opEmittedNames(p_op: Operation): ReadonlySet<string> {
    const out = new Set<string>();
    for (const lib of Object.values(p_op.missions ?? {})) {
        for (const m of Object.values(lib ?? {})) {
            for (const s of m.steps ?? []) {
                if ('emit' in s && typeof s.emit === 'string') out.add(s.emit);
            }
        }
    }
    return out;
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
        const opEmitted = fn_opEmittedNames(op);
        const check = (role: string, use: RoleUse, reg: CapRegistry, label: string): void => {
            const missingNs = new Set<string>();
            for (const ns of use.requires) {
                // MP-0215: a cam-scoped family base (perceive) is served
                // when any perceive_<cam> member exists
                if (fn_regHasNs(reg, ns)) continue;
                missingNs.add(ns);
                emit({
                    sev: 'error', path: `roles.${role}.requires`,
                    where: { role },
                    msg: `role '${role}' requires capability '${ns}' — ` +
                         `not advertised by ${label}`,
                });
            }
            for (const a of use.actions) {
                // fn_regAction resolves perceive.configure through the
                // unit's perceive_<cam> member (MP-0215)
                if (fn_regAction(reg, a.do) !== undefined) continue;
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
                    // PF-03 — three gates before the advert lookup:
                    // (1) an event the op itself emits is op-internal;
                    // (2) a name whose namespace the unit does not serve
                    //     is not a module event on it (unless it is one
                    //     of the stub-known names — sdr.signal & co. —
                    //     which stay errors);
                    // (3) a <ns>.<key>.<verb> resource name cannot be
                    //     expressed in the advert's dot-less `events` map
                    //     until PF-02's event_patterns — CAP-006 owns the
                    //     key check for those
                    if (opEmitted.has(e.name)) continue;
                    if (!reg.namespaces().has(ns)
                        && !PHASE1_EVENT_NAMES.has(e.name)) continue;
                    if (e.name.split('.').length >= 3
                        && reg.advertOf?.(ns)?.event_patterns === undefined) continue;
                    // PF-02: event() resolves facts through the advert's
                    // event_patterns; a name that only matches a command
                    // pattern is CAP-007's finding, not "not advertised"
                    if (reg.event(e.name) !== undefined
                        || reg.command?.(e.name) !== undefined) continue;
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
                    const action = fn_regAction(reg, a.do);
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
                    const action = fn_regAction(reg, a.do);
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

/* ------------------------------------------------------------------ *
 *  CAP-006 — declared <ns>.<key>.<verb> resource names (TASK-PF-03)    *
 * ------------------------------------------------------------------ */

/** plain Levenshtein distance — short bounded keys, no cutoff needed. */
function fn_editDistance(a: string, b: string): number {
    const prev = new Array<number>(b.length + 1);
    for (let j = 0; j <= b.length; ++j) prev[j] = j;
    for (let i = 1; i <= a.length; ++i) {
        let diag = prev[0];
        prev[0] = i;
        for (let j = 1; j <= b.length; ++j) {
            const up = prev[j];
            prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1,
                diag + (a[i - 1] === b[j - 1] ? 0 : 1));
            diag = up;
        }
    }
    return prev[b.length];
}

/**
 * The resource keys a `<ns>.<key>.<verb>` name may address on this unit:
 * the advert's `resources` map when present (PF-02), else the legacy
 * gpio fallback — per-pin `state` keys plus per-pin `actions`, minus the
 * reserved `write`/`read`. undefined = the advert carries no resource
 * set for the namespace, so there is nothing to check against.
 */
function fn_resourceSet(reg: CapRegistry, ns: string): Set<string> | undefined {
    const advert = reg.advertOf?.(ns);
    if (advert === undefined) return undefined;
    // PF-02: the advert's resources map wins when present
    const resources = reg.resources?.(ns);
    if (resources !== undefined && resources !== null) {
        return new Set(Object.keys(resources));
    }
    if (ns !== 'gpio') return undefined;
    const set = new Set<string>([
        ...Object.keys(advert.state ?? {}),
        ...Object.keys(advert.actions ?? {}),
    ]);
    set.delete('write');
    set.delete('read');
    return set;
}

/** the nearest known key within edit distance 2 (deterministic: sorted). */
function fn_didYouMean(key: string, known: readonly string[]): string | undefined {
    let best: string | undefined;
    let bestD = 3;
    for (const k of known) {
        const d = fn_editDistance(key, k);
        if (d < bestD) {
            bestD = d;
            best = k;
        }
    }
    return best;
}

fn_registerRule({
    id: CAP_RESOURCE_RULE,
    title: 'a declared <ns>.<key>.<verb> names a resource the unit lacks',
    level: 'op',
    needs: ['binding', 'registries'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const role of Object.keys(op.roles ?? {})) {
            const use = fn_collectUse(op, role);
            // notifications (trigger/gate/branch) and commands (emit)
            // share the one <ns>.<key>.<verb> surface — both name a key
            const names = use.events.concat(use.emits)
                .filter((e) => e.name.split('.').length >= 3);
            if (names.length === 0) continue;
            for (const u of fn_boundUnits(ctx, role)) {
                const reg = fn_asRegistry(ctx.registries?.[u], u);
                if (reg === undefined || reg.source !== 'unit') continue;
                const reported = new Set<string>();
                for (const e of names) {
                    const parts = e.name.split('.');
                    const [ns, key] = parts;
                    const set = fn_resourceSet(reg, ns);
                    if (set === undefined) continue;
                    // one finding per (unit, name, path)
                    if (!reported.add(`${e.name}${e.path}`)) continue;
                    if (!set.has(key)) {
                        const known = [...set].sort();
                        const hint = fn_didYouMean(key, known);
                        emit({
                            sev: 'warning', path: e.path,
                            where: { role },
                            data: { unit: u, ns, key },
                            msg: `'${e.name}' names ${ns} resource '${key}' — ` +
                                 `unit ${u} has no such resource ` +
                                 `(known: ${known.join(', ')})` +
                                 (hint !== undefined
                                     ? ` — did you mean '${hint}'?` : ''),
                        });
                        continue;
                    }
                    // PF-02: the key exists — the verb's pattern may still
                    // exclude its class (e.g. emit gpio.btn.on on an input)
                    const advert = reg.advertOf?.(ns);
                    const cls = advert?.resources?.[key];
                    const pat = advert?.event_patterns?.[`*.${parts.slice(2).join('.')}`];
                    if (typeof cls === 'string' && pat !== undefined
                        && Array.isArray(pat.res) && !pat.res.includes(cls)) {
                        emit({
                            sev: 'warning', path: e.path,
                            where: { role },
                            data: { unit: u, ns, key },
                            msg: `'${e.name}' on unit ${u}: ${ns} resource ` +
                                 `'${key}' is class '${cls}' — '${parts.slice(2).join('.')}' ` +
                                 `is not offered to it (allowed: ${pat.res.join(', ')})`,
                        });
                    }
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  CAP-007 — a waited-on name is a command, not a fact (TASK-PF-02)    *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: CAP_COMMAND_WAIT_RULE,
    title: 'a waited-on name is a command, not a fact',
    level: 'op',
    needs: ['binding', 'registries'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const role of Object.keys(op.roles ?? {})) {
            const use = fn_collectUse(op, role);
            const names = use.events.filter((e) => e.name.split('.').length >= 3);
            if (names.length === 0) continue;
            for (const u of fn_boundUnits(ctx, role)) {
                const reg = fn_asRegistry(ctx.registries?.[u], u);
                if (reg === undefined || reg.source !== 'unit') continue;
                for (const e of names) {
                    // a fact (exact or pattern) resolves — nothing to say;
                    // names that match no pattern at all are CAP-001's /
                    // CAP-006's findings
                    if (reg.event(e.name) !== undefined) continue;
                    if (reg.command?.(e.name) === undefined) continue;
                    // the Supervisor feeds the plan's own emits back as
                    // 'self' (playbook §2), so a wait on a command can be
                    // released by the plan itself — warn, never error.
                    // Suggest the fact twin when the same resource emits it
                    const parts = e.name.split('.');
                    const twin = `${parts[0]}.${parts[1]}.went_${parts.slice(2).join('.')}`;
                    const hint = reg.event(twin) !== undefined
                        ? ` — the fact is '${twin}'` : '';
                    emit({
                        sev: 'warning', path: e.path,
                        where: { role },
                        data: { unit: u, name: e.name },
                        msg: `'${e.name}' is a command on unit ${u} — ` +
                             'a wait on it is only released by the ' +
                             "plan's own emit" + hint,
                    });
                }
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  CAP-008 — a detect.* target's labels vs the bound AI adverts        *
 *  (B4-02 + MP-0214: the 'perceive' advert is the truth, the finding   *
 *  is an error — a warning when a bound perceiver enumerates no class  *
 *  list and so cannot disprove the label)                             *
 * ------------------------------------------------------------------ */

/**
 * Live classes of one perceive-family namespace of a ctx.registries
 * entry — only a serialized UnitCapabilities carries a live state map;
 * a CapRegistry does not. undefined = no live record.
 */
function fn_livePerceiveClassesOf(
    v: RegistryEntry | undefined, ns: string,
): string[] | undefined {
    if (v === undefined || v === null || fn_isRegistry(v)) return undefined;
    const classes = (v as UnitCapabilities).state?.[ns]?.['classes'];
    if (!Array.isArray(classes)) return undefined;
    return classes.filter((c): c is string => typeof c === 'string');
}

fn_registerRule({
    id: CAP_LABEL_RULE,
    title: 'a detect target class no bound AI module reports',
    level: 'op',
    needs: ['binding', 'registries'],
    run(input, ctx, emit) {
        const op = input as Operation;
        // the detect.* target declarations: a detection payload 'class'
        // counts only against this label set (B4-02: `classes` replaces
        // the equality-to-target test; target alone does not qualify
        // unless listed — but an advert covering either still proves a
        // producing module exists)
        interface DetectDecl { name: string; target: string; labels: string[]; path: string }
        const decls: DetectDecl[] = [];
        for (const [name, decl] of Object.entries(op.events ?? {})) {
            if (name.split('.')[0] !== 'detect') continue;
            if (decl === null || typeof decl !== 'object') continue;
            const d = decl as { target?: unknown; classes?: unknown };
            if (typeof d.target !== 'string') continue;
            const labels = [d.target];
            if (Array.isArray(d.classes)) {
                for (const c of d.classes)
                    if (typeof c === 'string' && !labels.includes(c)) labels.push(c);
            }
            decls.push({ name, target: d.target, labels, path: `events.${name}` });
        }
        if (decls.length === 0) return;

        // every bound unit across all roles
        const units = new Set<string>();
        for (const list of Object.values(ctx.binding ?? {})) {
            for (const u of list ?? [])
                if (typeof u === 'string') units.add(u);
        }
        if (units.size === 0) {
            emit({
                sev: 'info', path: 'events',
                msg: 'no unit is bound — the detection label check did not run',
            });
            return;
        }

        // the labels bound units' AI adverts offer: a unit counts when
        // it serves the detect path (camera / detect / visual_tracker /
        // perceive). The 'perceive' advert's classes[] is the declared
        // truth (MP-0214 — it replaced the 1077 class list); the legacy
        // visual_tracker.start class enum still counts while trackers
        // re-advertise. An advert that cannot disprove a label (a
        // free-form start param, a perceive advert without a class
        // list) contributes nothing — it does NOT veto the check: only
        // when no bound perceiver enumerates any class list at all is
        // there no evidence, so the check stays quiet
        const offered = new Set<string>();
        let saw_ai = false;
        let saw_class_list = false;
        let saw_classless = false;
        for (const u of units) {
            const reg = fn_asRegistry(ctx.registries?.[u], u);
            if (reg === undefined || reg.source !== 'unit') continue;
            const nss = reg.namespaces();
            // MP-0214/MP-0215: the perceive namespace is cam-scoped —
            // 'perceive' and every 'perceive_<cam>' member count
            const perceive_members = fn_nsFamily(reg, 'perceive');
            if (!nss.has('camera') && !nss.has('detect')
                && !nss.has('visual_tracker') && perceive_members.length === 0) continue;
            for (const ns of perceive_members) {
                const perceive = reg.advertOf?.(ns);
                if (perceive === undefined) continue;
                saw_ai = true;
                const declared = perceive.state?.['classes']?.default;
                const live = fn_livePerceiveClassesOf(ctx.registries?.[u], ns);
                if (!Array.isArray(declared) && live === undefined) {
                    // a perceiver without a class list cannot disprove the
                    // label — it downgrades an uncovered label to a warning
                    // (MP-0214 review finding 2)
                    saw_classless = true;
                }
                if (Array.isArray(declared)) {
                    saw_class_list = true;
                    for (const v of declared)
                        if (typeof v === 'string') offered.add(v);
                }
                if (live !== undefined) {
                    saw_class_list = true;
                    for (const v of live) offered.add(v);
                }
            }
            const start = reg.advertOf?.('visual_tracker')?.actions?.['start'];
            if (start === undefined) continue;
            saw_ai = true;
            const values = start.params?.['class']?.values;
            if (!Array.isArray(values)) {
                saw_classless = true;
                continue;
            }
            saw_class_list = true;
            for (const v of values)
                if (typeof v === 'string') offered.add(v);
        }
        if (!saw_ai) {
            emit({
                sev: 'info', path: 'events',
                msg: 'no bound unit has reported a perceive or ' +
                     'visual_tracker.start advert yet — the detection ' +
                     'label check did not run',
            });
            return;
        }
        if (!saw_class_list) {
            emit({
                sev: 'info', path: 'events',
                msg: 'no bound perceiver enumerates a class list — ' +
                     'the detection label check did not run',
            });
            return;
        }
        for (const d of decls) {
            if (d.labels.some((l) => offered.has(l))) continue;
            // MP-0214 review finding 2: a bound perceiver that enumerates
            // no class list cannot disprove the label either — an
            // uncovered label is then a warning, not a hard error
            if (saw_classless) {
                emit({
                    sev: 'warning', path: d.path,
                    data: { labels: d.labels, offered: [...offered].sort() },
                    msg: `detections of '${d.target}' may be dropped — no ` +
                         'bound perceiver lists the label and at least one ' +
                         'bound perceiver enumerates no class list ' +
                         `(accepted: ${d.labels.map((l) => `'${l}'`).join(', ')}; ` +
                         `advertised: ${offered.size > 0
                             ? [...offered].sort().map((l) => `'${l}'`).join(', ')
                             : 'none'})`,
                });
                continue;
            }
            emit({
                sev: 'error', path: d.path,
                data: { labels: d.labels, offered: [...offered].sort() },
                msg: `detections of '${d.target}' will be dropped — no ` +
                     'bound perceiver reports the label ' +
                     `(accepted: ${d.labels.map((l) => `'${l}'`).join(', ')}; ` +
                     `advertised: ${offered.size > 0
                         ? [...offered].sort().map((l) => `'${l}'`).join(', ')
                         : 'none'})`,
            });
        }
    },
});

/* ------------------------------------------------------------------ *
 *  CAP-009 — a perceive step's labels/cam vs the bound unit's advert   *
 *  (MP-0215: the mission asks for specific labels — every requested    *
 *  class must be reportable, unlike CAP-008's any-of coverage)         *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: CAP_PERCEIVE_RULE,
    title: "a perceive step's classes or cam the bound unit cannot serve",
    level: 'op',
    needs: ['binding', 'registries'],
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const role of Object.keys(op.roles ?? {})) {
            // collect this role's perceive steps with their doc paths
            interface PerceiveDecl { classes: string[]; cam?: string; path: string; mission: string }
            const decls: PerceiveDecl[] = [];
            for (const [mid, m] of Object.entries(op.missions?.[role] ?? {})) {
                const mpath = `missions.${role}.${mid}`;
                for (let i = 0; i < (m.steps ?? []).length; ++i) {
                    const s = (m.steps as NonNullable<Mission['steps']>)[i];
                    if (!('perceive' in s)) continue;
                    const p = s.perceive;
                    if (p === null || typeof p !== 'object' || !Array.isArray(p.classes)) continue;
                    decls.push({
                        classes: p.classes.filter((c): c is string => typeof c === 'string'),
                        ...(typeof p.cam === 'string' ? { cam: p.cam } : {}),
                        path: `${mpath}.steps[${i}]`, mission: mid,
                    });
                }
            }
            if (decls.length === 0) continue;

            const units = fn_boundUnits(ctx, role);
            if (units.length === 0) {
                emit({
                    sev: 'info', path: `roles.${role}`,
                    where: { role },
                    msg: `role '${role}' is not bound — the perceive ` +
                         'label check did not run',
                });
                continue;
            }

            // A bound unit without a perceive advert is CAP-001's finding
            // (perceive.configure not in its registry) — CAP-009 only
            // reports what an advert positively disproves: a class the
            // perceiver's vocabulary lacks, or a cam_id it does not
            // serve. The namespace is cam-scoped (MP-0214): each member
            // — bare 'perceive' or 'perceive_<cam>' — carries its own
            // vocabulary and cam_id; the step resolves to the member the
            // runtime resolver would pick (cam pin → normalized-ns /
            // live cam_id / advert cam_id match, else bare, else a sole
            // member). Live state wins over the
            // declared default (MP-0214: the live list is the truth,
            // never a union).
            for (const u of units) {
                const reg = fn_asRegistry(ctx.registries?.[u], u);
                if (reg === undefined || reg.source !== 'unit') continue;
                const members = fn_nsFamily(reg, 'perceive')
                    .map((ns) => {
                        const advert = reg.advertOf?.(ns);
                        if (advert === undefined) return undefined;
                        const live = fn_livePerceiveClassesOf(ctx.registries?.[u], ns);
                        const declared = advert.state?.['classes']?.default;
                        const vocabulary =
                            (live !== undefined ? live
                                : Array.isArray(declared)
                                    ? declared.filter((c): c is string => typeof c === 'string')
                                    : undefined);
                        // DE-0004 — the cam a member serves: the live
                        // cam_id wins; a member publishing one never
                        // answers to its stale advert cam_id
                        const live_cam = reg.stateOf?.(ns)?.['cam_id'];
                        const decl_cam = advert.state?.['cam_id']?.default;
                        return {
                            ns, vocabulary,
                            cam: (typeof live_cam === 'string' && live_cam !== '')
                                ? live_cam
                                : (typeof decl_cam === 'string' && decl_cam !== '')
                                    ? decl_cam : undefined,
                        };
                    })
                    .filter((m): m is NonNullable<typeof m> => m !== undefined);
                if (members.length === 0) continue;
                const unpinned = fn_resolveCamNamespace(reg, 'perceive');
                for (const d of decls) {
                    // DE-0004 — the member de_comm's resolver routes to:
                    // normalized pin vs namespace suffix, then live
                    // cam_id, then the advert cam_id
                    const member = (d.cam !== undefined)
                        ? members.find((m) => m.ns ===
                            fn_resolveCamNamespace(reg, 'perceive', d.cam))
                        : members.find((m) => m.ns === unpinned);
                    if (member === undefined) {
                        const served = members
                            .map((m) => `'${m.cam ?? m.ns}'`).join(', ');
                        emit({
                            sev: 'error',
                            path: `${d.path}.perceive` +
                                (d.cam !== undefined ? '.cam' : ''),
                            where: { role, mission: d.mission },
                            data: {
                                unit: u, cam: d.cam ?? null,
                                advertised: members.map((m) => m.cam ?? ''),
                            },
                            msg: (d.cam !== undefined)
                                ? `perceive step '${d.mission}' pins cam ` +
                                  `'${d.cam}' — unit ${u}'s perceivers serve ` +
                                  served
                                : `perceive step '${d.mission}' has no cam ` +
                                  `pin and unit ${u} runs several perceivers ` +
                                  `(${served}) — the dispatch is ambiguous; ` +
                                  'set cam',
                        });
                        continue;
                    }
                    const vocabulary = member.vocabulary;
                    if (vocabulary === undefined) continue;
                    const missing = d.classes
                        .filter((c) => !vocabulary.includes(c));
                    if (missing.length === 0) continue;
                    emit({
                        sev: 'error', path: `${d.path}.perceive.classes`,
                        where: { role, mission: d.mission },
                        data: {
                            unit: u, missing,
                            advertised: [...vocabulary].sort(),
                        },
                        msg: `perceive step '${d.mission}' asks for ` +
                             `${missing.map((c) => `'${c}'`).join(', ')} — ` +
                             `unit ${u}'s perceiver ` +
                             `'${member.cam ?? member.ns}' does not report ` +
                             `${missing.length === 1 ? 'that label' : 'those labels'} ` +
                             `(advertised: ${vocabulary.length > 0
                                 ? [...vocabulary].sort().map((c) => `'${c}'`).join(', ')
                                 : 'none'})`,
                    });
                }
            }
        }
    },
});
