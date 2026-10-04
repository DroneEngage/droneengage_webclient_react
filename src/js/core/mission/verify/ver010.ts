/**
 * TASK-P5-01 — VER-010: the plumbing-proof info rule.
 *
 * Emits one summary finding per operation: roles, missions, sensor
 * missions and templates — the first thing the findings panel shows and
 * the check that proves the registry/engine/fixture pipeline end to
 * end. An operation with no roles and no missions has nothing to
 * summarize and emits nothing.
 */

import { fn_missionIsSensor } from '../validate';
import { fn_registerRule } from './registry';
import type { Mission, Operation } from '../types';

export const VER_SUMMARY_RULE = 'VER-010';

fn_registerRule({
    id: VER_SUMMARY_RULE,
    title: 'operation summary',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const roles = Object.keys(op.roles ?? {});
        let nMissions = 0;
        let nSensor = 0;
        let nTemplates = 0;
        for (const lib of Object.values(op.missions ?? {})) {
            for (const m of Object.values(lib ?? {}) as Mission[]) {
                ++nMissions;
                if (m.gen !== undefined) ++nTemplates;
                else if (fn_missionIsSensor(m)) ++nSensor;
            }
        }
        if (roles.length === 0 && nMissions === 0) return;   // nothing to summarize
        emit({
            sev: 'info',
            path: '',
            msg: `${roles.length} role(s), ${nMissions} mission(s) — ` +
                 `${nSensor} sensor, ${nTemplates} template`,
            data: { roles: roles.length, missions: nMissions, sensor: nSensor, templates: nTemplates },
        });
    },
});
