/**
 * TASK-P5-01 — SAF-010: ambiguous activation.
 *
 * Two triggerable missions of the same role that share the same trigger
 * event AND the same priority race at activation: the core picks one by
 * declaration order, which is an accident, not a plan. One warning per
 * mission past the first (id order) in each (role, trigger, priority)
 * bucket, pointing at `.priority` — the field the operator edits.
 *
 * 'manual' triggers are excluded: the operator chooses which manual
 * mission to activate, so equal priorities there are not ambiguous.
 */

import { fn_registerRule } from './registry';
import type { Mission, Operation, TriggerRef } from '../types';

export const SAF_AMBIGUOUS_RULE = 'SAF-010';

/** normalized trigger name — 'manual', 'op.start' or the event name. */
function fn_triggerName(p_trigger: Mission['trigger']): string | null {
    if (typeof p_trigger === 'string') return p_trigger;
    if (p_trigger !== null && typeof p_trigger === 'object' &&
        typeof (p_trigger as TriggerRef).event === 'string') {
        return (p_trigger as TriggerRef).event;
    }
    return null;
}

fn_registerRule({
    id: SAF_AMBIGUOUS_RULE,
    title: 'same trigger + same priority in one role',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            const byTrigger = new Map<string, { id: string; priority: number }[]>();
            for (const [mid, m] of Object.entries(lib ?? {}) as [string, Mission][]) {
                const trig = fn_triggerName(m.trigger);
                // a manual mission has no automatic activation to be ambiguous about
                if (trig === null || trig === 'manual') continue;
                const list = byTrigger.get(trig) ?? [];
                list.push({ id: mid, priority: m.priority ?? 0 });
                byTrigger.set(trig, list);
            }
            for (const [trig, list] of byTrigger) {
                const byPrio = new Map<number, string[]>();
                for (const e of list) {
                    const ids = byPrio.get(e.priority) ?? [];
                    ids.push(e.id);
                    byPrio.set(e.priority, ids);
                }
                for (const [prio, ids] of byPrio) {
                    if (ids.length < 2) continue;
                    ids.sort();   // deterministic regardless of declaration order
                    // the first by id is what the core's in-order pick
                    // would activate; every other mission in the bucket
                    // is one finding
                    for (const mid of ids.slice(1)) {
                        emit({
                            sev: 'warning',
                            path: `missions.${role}.${mid}.priority`,
                            where: { role, mission: mid },
                            related: ids.filter((x) => x !== mid)
                                .map((x) => `missions.${role}.${x}`),
                            msg: `ambiguous activation: missions ${ids.join(', ')} share ` +
                                 `trigger '${trig}' and priority ${prio} — the core picks by order`,
                        });
                    }
                }
            }
        }
    },
});
