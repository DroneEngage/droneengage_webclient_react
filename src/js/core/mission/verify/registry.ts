/**
 * TASK-P5-01 — the verifier rule registry.
 *
 * Rules self-register: each rule module (`verify/<name>.ts`) calls
 * fn_registerRule at module scope, and `verify/index.ts` imports every
 * rule module once. Registering runs at import time — a duplicate id is
 * a programming error and throws immediately (ack keys are stored by
 * rule id; a collision would corrupt that record).
 *
 * Pure module — no DOM, no network, no clock.
 */

import type { Rule } from './types';

const G_RULES: Rule[] = [];

/**
 * Register a rule. Called at module scope of each `verify/<name>.ts`
 * rule file — never at verify time.
 */
export function fn_registerRule(p_rule: Rule): void {
    if (p_rule === null || p_rule === undefined ||
        typeof p_rule.id !== 'string' || p_rule.id === '') {
        throw new Error('verify: a rule needs a non-empty id');
    }
    if (G_RULES.some((r) => r.id === p_rule.id)) {
        throw new Error(`verify: duplicate rule id '${p_rule.id}'`);
    }
    if (p_rule.level !== 'op' && p_rule.level !== 'package') {
        throw new Error(`verify: rule '${p_rule.id}' has bad level '${p_rule.level}'`);
    }
    if (typeof p_rule.run !== 'function') {
        throw new Error(`verify: rule '${p_rule.id}' has no run()`);
    }
    G_RULES.push(p_rule);
}

/** every registered rule in registration order (import order of index.ts). */
export function fn_registeredRules(): readonly Rule[] {
    return G_RULES;
}
