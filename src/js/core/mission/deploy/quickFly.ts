/**
 * MP-0503 — the one-drone quick fly (pure).
 *
 * Sub-plan 1.6 of MP-0420: one drone needs no wizard — this module
 * decides whether ONE unit can fly the operation alone and, when it
 * can, the binding {role: [party]} plus the role's start mission.
 * fn_quickFlyNext then walks the six quick steps
 * (bind -> verify -> prepare -> arm -> start -> run) over caller-
 * computed gates, stopping at the first gate that fails.
 *
 * Rules (task spec):
 *  - the operation must have exactly one role the unit fits, or exactly
 *    one role in total (which then has to fit anyway)
 *  - "fits" is the fn_fitMatrix fit of binding.ts — every fit reason
 *    must pass (class, requires, online, schema, not busy)
 *  - a role with min > 1 is not eligible: a quick fly is one unit
 *  - verify is never skipped — fn_quickFlyNext has no path around it
 */
import type { Operation } from '../types';
import { fn_roleCountRange, fn_vehicleFitsRole, fn_roleMissions } from './binding';
import type {
    DeployVehicle, QuickFlyPlan, QuickFlyState, QuickFlyGates,
    QuickFlyNext, QuickFlyStep,
} from './deployTypes';

/** the ordered quick-fly steps ('run' = the unit answered 'started'). */
export const QUICK_FLY_STEPS: readonly QuickFlyStep[] =
    ['bind', 'verify', 'prepare', 'arm', 'start', 'run'];

export function fn_quickFlyInitial(): QuickFlyState {
    return { step: 'bind' };
}

/**
 * Can `p_party` fly `p_op` alone? -> eligible + reasons + the binding
 * {role: [party]} and the role's start mission when it can.
 * `p_vehicles` is the deploy candidate list (DeployVehicle); the party
 * must be one of them.
 */
export function fn_quickFly(
    p_op: Operation,
    p_vehicles: DeployVehicle[],
    p_party: string,
): QuickFlyPlan {
    const c_no = (p_reasons: string[]): QuickFlyPlan =>
        ({ eligible: false, reasons: p_reasons, binding: {} });

    const c_v = p_vehicles.find((p_x) => p_x.party === p_party);
    if (c_v === undefined) {
        return c_no([`'${p_party}' is not a known unit`]);
    }

    const c_roles = Object.keys(p_op.roles ?? {});
    if (c_roles.length === 0) {
        return c_no(['the operation declares no roles']);
    }

    // the roles this unit fits — an empty binding, so no 'bound' reason
    const c_fitting: string[] = [];
    const c_misses: string[] = [];
    for (const c_role of c_roles) {
        const c_fit = fn_vehicleFitsRole(p_op, c_role, c_v, {});
        if (c_fit.fit) {
            c_fitting.push(c_role);
        } else {
            for (const c_r of c_fit.reasons) {
                if (!c_r.ok) c_misses.push(`'${c_role}': ${c_r.text}`);
            }
        }
    }

    if (c_fitting.length === 0) {
        return c_no(c_misses.length > 0 ? c_misses : ['no role fits the unit']);
    }
    if (c_fitting.length > 1) {
        return c_no([`the unit fits ${c_fitting.length} roles ` +
            `(${c_fitting.join(', ')}) — a quick fly needs exactly one`]);
    }

    const c_role = c_fitting[0];
    const c_min = fn_roleCountRange(p_op.roles?.[c_role]?.count).min;
    if (c_min > 1) {
        return c_no([`role '${c_role}' needs at least ${c_min} units — ` +
            'a quick fly is for one']);
    }

    // the start mission: the op.start mission, else the role's first
    const c_missions = fn_roleMissions(p_op, c_role);
    const c_start = c_missions.find((p_m) => p_m.isStart) ?? c_missions[0];

    return {
        eligible: true,
        reasons: [],
        binding: { [c_role]: [p_party] },
        role: c_role,
        startMission: c_start?.id,
    };
}

/** the gate that lets each step advance, with its block reason. */
const QUICK_FLY_GATE: Record<Exclude<QuickFlyStep, 'run'>, {
    gate: keyof QuickFlyGates; next: QuickFlyStep; reason: string;
}> = {
    bind:    { gate: 'bound',    next: 'verify',  reason: 'no unit can fly this operation alone' },
    verify:  { gate: 'verifyOk', next: 'prepare', reason: 'verify has not passed' },
    prepare: { gate: 'ready',    next: 'arm',     reason: 'the unit is not READY' },
    arm:     { gate: 'armed',    next: 'start',   reason: 'the unit is not armed' },
    start:   { gate: 'started',  next: 'run',     reason: 'the unit has not started' },
};

/**
 * Walk the quick-fly steps from `p_state.step` over `p_gates`, stopping
 * at the first gate that fails. Returns the step reached ('run' only
 * once the unit answered 'started') with the block reason when a gate
 * closed. Gates are never skipped — verify has no bypass.
 */
export function fn_quickFlyNext(p_state: QuickFlyState, p_gates: QuickFlyGates): QuickFlyNext {
    let c_step: QuickFlyStep = QUICK_FLY_STEPS.indexOf(p_state.step) >= 0
        ? p_state.step : 'bind';
    while (c_step !== 'run') {
        const c_g = QUICK_FLY_GATE[c_step];
        if (!p_gates[c_g.gate]) return { step: c_step, reason: c_g.reason };
        c_step = c_g.next;
    }
    return { step: 'run' };
}
