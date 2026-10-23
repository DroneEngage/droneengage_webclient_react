/**
 * MP-0331 (MR-A3) — the requirement-consistency rules (REQ): does the
 * role's authored `requires` match what its missions actually use?
 *
 *   REQ-001  error    a capability the role's missions use is missing
 *                     from its `requires` (from the derived
 *                     de.requirements/1 sheet, MR-A2)
 *   REQ-002  warning  a `requires` entry no mission of the role uses —
 *                     declared intent vs derived truth; the author keeps
 *                     or drops it. Per the MP-0329 decision fit gates on
 *                     the USED set, so a stale entry never blocks a unit
 *                     that satisfies what is really needed.
 *
 * Both rules read the same sheet the UI shows; CAP-001..009 are
 * binding-time checks against a chosen unit and stay untouched — REQ-*
 * is the op-internal consistency layer (no ctx needed).
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import { fn_deriveRequirements } from '../requirements/requirements';
import { fn_registerRule } from './registry';
import type { Operation } from '../types';

export const REQ_USED_RULE = 'REQ-001';
export const REQ_UNUSED_RULE = 'REQ-002';

/* ------------------------------------------------------------------ *
 *  REQ-001 — used but not declared                                    *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: REQ_USED_RULE,
    title: "a capability the role's missions use is missing from its requires",
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const sheet = fn_deriveRequirements(op);
        for (const [c_role, c_rr] of Object.entries(sheet.roles)) {
            for (const c_cap of c_rr.capabilities) {
                if (c_cap.declared) continue;
                const c_first = c_cap.because.find((b) => b.mission !== undefined) ?? c_cap.because[0];
                emit({
                    sev: 'error',
                    path: `roles.${c_role}.requires`,
                    where: {
                        role: c_role,
                        ...(c_first?.mission !== undefined ? { mission: c_first.mission } : {}),
                        ...(c_first?.step !== undefined ? { step: c_first.step } : {}),
                    },
                    msg: `role '${c_role}' uses '${c_cap.ns}'` +
                        (c_first !== undefined
                            ? ` (${c_first.what}${c_first.mission !== undefined ? ` in '${c_first.mission}'` : ''})`
                            : '') +
                        ` but its requires does not declare it`,
                });
            }
        }
    },
});

/* ------------------------------------------------------------------ *
 *  REQ-002 — declared but never used                                  *
 * ------------------------------------------------------------------ */

fn_registerRule({
    id: REQ_UNUSED_RULE,
    title: "a requires entry no mission of the role uses",
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const sheet = fn_deriveRequirements(op);
        for (const [c_role, c_rr] of Object.entries(sheet.roles)) {
            for (const c_cap of c_rr.capabilities) {
                if (!c_cap.declared) continue;
                // a use provenance always names the mission (or the step)
                const c_used = c_cap.because.some(
                    (b) => b.mission !== undefined || b.step !== undefined);
                if (c_used) continue;
                emit({
                    sev: 'warning',
                    path: `roles.${c_role}.requires`,
                    where: { role: c_role },
                    msg: `role '${c_role}' requires '${c_cap.ns}' but no mission uses it — ` +
                        `declare the intent or drop the entry`,
                });
            }
        }
    },
});
