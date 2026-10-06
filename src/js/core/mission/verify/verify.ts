/**
 * TASK-P5-01 — the verifier engine: run every registered rule of a
 * level against one input and return the findings in deterministic
 * order (Phase-5 decision V2: sorted by sev, rule, path, msg).
 *
 * Guarantees (spec):
 * - VER-000 gate: an op-level verify first re-runs the validator; when
 *   it reports errors the ONLY finding is one VER-000 error — no
 *   cascade of semantic noise on top of a broken document.
 * - VER-001 isolation: a rule that throws is caught and reported as an
 *   error finding — a crashed rule is never a silent pass.
 * - `needs`: a missing VerifyCtx key yields one info finding per rule
 *   ("not checked — <readable reason>") and the rule is skipped — it
 *   never guesses at data it does not have.
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import { validateOperation } from '../validate';
import { fn_sha256Hex } from '../sha256';
import { fn_registeredRules } from './registry';
import type {
    Finding, FindingSeed, Severity, VerifyCtx,
} from './types';
import type { Operation, Package } from '../types';

/** gate finding id: the op failed validateOperation — fix that first. */
export const VER_GATE_RULE = 'VER-000';
/** isolation finding id: a rule threw while running. */
export const VER_CRASH_RULE = 'VER-001';

const SEV_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/**
 * Readable reason for a missing VerifyCtx key — the "why" of a skipped
 * rule shown next to its id ("DYN-001: not checked — …").
 */
const NEED_LABEL: Record<string, string> = {
    dynamic: 'template checks have not run yet',
    binding: 'no unit is bound to a role yet',
    registries: 'no capability registry from a bound unit',
    fleet: 'no bound vehicles online',
    dem: 'no terrain (DEM) provider configured',
    fences: 'the operation has no fences',
};

function fn_needReason(p_key: string): string {
    return NEED_LABEL[p_key] ?? `no ${p_key}`;
}

/** V2 — deterministic finding order: sev, then rule, path, msg. */
export function fn_sortFindings(p_list: Finding[]): Finding[] {
    return p_list.sort((a, b) =>
        (SEV_ORDER[a.sev] - SEV_ORDER[b.sev]) ||
        (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
        (a.msg < b.msg ? -1 : a.msg > b.msg ? 1 : 0));
}

/**
 * V3 — the acknowledgement key stored in the 1085 `ack` array and the
 * P4A-09 archive `meta.ack`: `${rule}@${path}#${fp}`, fp = the first 8
 * hex of sha256(msg). The rule id stays the stable prefix; the message
 * fingerprint keeps two warnings on one path (per unit, per role pair)
 * apart and drops an ack when its warning changes (worse numbers).
 */
export function fn_ackKey(p_f: Finding): string {
    return `${p_f.rule}@${p_f.path}#${fn_sha256Hex(p_f.msg).slice(0, 8)}`;
}

/**
 * Run the registered rules of one level. Each rule sees the input and
 * ctx and reports through `emit` — the engine stamps the rule id so a
 * rule cannot file findings under another rule's name.
 */
function fn_runLevel(p_input: Operation | Package, p_level: 'op' | 'package',
    p_ctx: VerifyCtx, p_out: Finding[]): void {
    for (const rule of fn_registeredRules()) {
        if (rule.level !== p_level) continue;
        const missing = (rule.needs ?? []).filter((k) => p_ctx[k] === undefined);
        if (missing.length > 0) {
            p_out.push({
                rule: rule.id, sev: 'info', path: '',
                // every consumer prepends `rule:` — the reason only here
                msg: `not checked — ${missing.map(fn_needReason).join('; ')}`,
                data: { skipped: true, missing },
            });
            continue;
        }
        const emit = (f: FindingSeed): void => {
            p_out.push({ ...f, rule: rule.id });
        };
        try {
            rule.run(p_input, p_ctx, emit);
        } catch (e) {
            p_out.push({
                rule: VER_CRASH_RULE, sev: 'error', path: '',
                msg: `rule ${rule.id} crashed: ${(e as Error)?.message ?? String(e)}`,
                // VG-03 — the crashed rule's id lets the deploy gate keep
                // a DYN rule crash inside the stored template run (R1)
                data: { rule: rule.id },
            });
        }
    }
}

/**
 * Verify an operation: re-validate first (the input to op rules is the
 * VALIDATED operation), then run every 'op' rule. Returns the findings
 * sorted (sev, rule, path, msg).
 */
export function fn_verifyOperation(p_op: Operation, p_ctx?: VerifyCtx): Finding[] {
    const v = validateOperation(p_op);
    if (v.ok !== true) {
        return [{
            rule: VER_GATE_RULE, sev: 'error', path: '',
            msg: 'fix validation errors first',
            data: { errors: v.errors.length },
        }];
    }
    const out: Finding[] = [];
    fn_runLevel(v.operation ?? p_op, 'op', p_ctx ?? {}, out);
    return fn_sortFindings(out);
}

/**
 * Verify a compiled package (defence in depth — the rules re-check what
 * the compiler produced). Same ordering; no validation gate.
 */
export function fn_verifyPackage(p_pkg: Package, p_ctx?: VerifyCtx): Finding[] {
    const out: Finding[] = [];
    fn_runLevel(p_pkg, 'package', p_ctx ?? {}, out);
    return fn_sortFindings(out);
}
