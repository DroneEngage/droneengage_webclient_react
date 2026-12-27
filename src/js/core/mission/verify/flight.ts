/**
 * MP-0534 — takeoff and landing checks on flying missions.
 *
 *   FLT-001  no takeoff (warning) — a flying mission whose first nav
 *            step is not a takeoff. Missions are free drafts, and a
 *            mission that a unit enters in the air (an event or manual
 *            trigger) needs no takeoff (owner decision in the MP-0525
 *            session). On a ground-start mission (the role's `op.start`
 *            mission) the warning says that the takeoff is automatic:
 *            MP-0536 — when a copter is armed on the ground and its
 *            segment has no takeoff item, de_mavlink inserts a hidden
 *            takeoff to the planned height before the first step. So the
 *            row carries no data.deploy_error any more (MP-0534 refused
 *            the deploy before the runtime takeoff existed). A role with
 *            start 'ground' + auto_launch gets its takeoff from the
 *            compiler (instantiate.ts step 5c). A plane role is airborne
 *            before its first mission (hand or catapult launch), so it
 *            gets the in-the-air text.
 *   FLT-002  no landing (warning) — a flying mission that ends with
 *            'hold' and has no land or rtl step: the unit hovers at the
 *            end until an event, a later mission or the operator brings
 *            it down.
 *
 * Both are 'op' rules on the authored document. Detached drafts are not
 * part of op.missions, so they are never checked here.
 *
 * Pure module — no DOM, no network, no clock.
 */

import { fn_registerRule } from './registry';
import type { Operation } from '../types';

export const FLT_TAKEOFF_RULE = 'FLT-001';
export const FLT_LAND_RULE = 'FLT-002';

/** vehicle types that leave the ground with a takeoff. */
const CONST_FLYING = new Set(['copter', 'plane', 'any']);

type StepLike = { nav?: unknown };

function fn_isNav(p_s: unknown): p_s is StepLike {
    return p_s !== null && typeof p_s === 'object' && typeof (p_s as StepLike).nav === 'string';
}

/** the flying roles' missions: [role, mission id, mission, role doc]. */
function* fn_flyingMissions(p_op: Operation): Generator<[string, string, any, any]> {
    const c_roles = (p_op.roles ?? {}) as Record<string, any>;
    for (const [role, lib] of Object.entries((p_op.missions ?? {}) as Record<string, any>)) {
        const c_role = c_roles[role];
        if (c_role === null || typeof c_role !== 'object') continue;   // validator owns it
        const c_vehicle = c_role.vehicle ?? 'any';
        if (!CONST_FLYING.has(c_vehicle)) continue;
        for (const [mid, m] of Object.entries((lib ?? {}) as Record<string, any>)) {
            if (m === null || typeof m !== 'object' || !Array.isArray(m.steps)) continue;
            yield [role, mid, m, c_role];
        }
    }
}

/**
 * true when the role's op.start mission starts the unit on the ground
 * (de_mavlink then adds the hidden takeoff on a copter, MP-0536).
 * A plane role is excluded: a plane is launched by hand or catapult and
 * is airborne before its first mission (the published search_rescue
 * example) — FLT-001 stays a warning there.
 */
export function fn_isGroundStartMission(p_mission: any, p_role: any): boolean {
    if (p_mission?.trigger !== 'op.start') return false;
    if ((p_role?.vehicle ?? 'any') === 'plane') return false;
    // start 'ground' + auto_launch: the compiler prepends the takeoff
    if (p_role?.start === 'ground' && p_role?.auto_launch === true) return false;
    return true;
}

fn_registerRule({
    id: FLT_TAKEOFF_RULE,
    title: 'flying mission has no takeoff',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, mid, m, roleDoc] of fn_flyingMissions(op)) {
            const c_firstNav = (m.steps as unknown[]).find(fn_isNav);
            if (c_firstNav === undefined) continue;                     // nothing flies
            if (c_firstNav.nav === 'takeoff') continue;
            const c_ground = fn_isGroundStartMission(m, roleDoc);
            emit({
                sev: 'warning',
                path: `missions.${role}.${mid}`,
                msg: c_ground
                    ? `mission '${mid}' starts the unit on the ground and has no takeoff — `
                        + 'a copter takes off automatically to the planned height '
                        + '(the altitude layer, else the first waypoint) before its first step'
                    : `mission '${mid}' has no takeoff — fine when the unit enters it in the air `
                        + '(an event or manual start)',
                where: { role, mission: mid },
                // MP-0536: no deploy_error - the takeoff is automatic at run time
                data: { ground_start: c_ground },
            });
        }
    },
});

fn_registerRule({
    id: FLT_LAND_RULE,
    title: 'flying mission has no landing',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, mid, m] of fn_flyingMissions(op)) {
            if (m.end !== 'hold') continue;                             // rtl / land end the flight
            const c_navs = (m.steps as unknown[]).filter(fn_isNav);
            if (c_navs.length === 0) continue;
            if (c_navs.some((s) => s.nav === 'land' || s.nav === 'rtl')) continue;
            emit({
                sev: 'warning',
                path: `missions.${role}.${mid}`,
                msg: `mission '${mid}' has no land or RTL and ends in a hover — `
                    + 'an event, a later mission or the operator must bring the unit down',
                where: { role, mission: mid },
                data: { end: 'hold' },
            });
        }
    },
});
