/**
 * TASK-VG-03 — the deploy verdict: ONE pure module both send paths
 * (the deploy wizard's PREPARE and the legacy 1085 upload) share.
 *
 * What it owns — the four residuals from the B6 review:
 *   R1  a crashed DYN rule is a VER-001 row carrying data.rule; the
 *       worker-output filter keeps it, so the gate sees the crash
 *   R2  the stored run carries the anchor count it sampled with —
 *       P5-06 requires the full DEPLOY_ANCHORS (20) at deploy; an
 *       8-anchor live-editor run shows its findings in the editor but
 *       adds a VER-002 error to the deploy merge, and a run still in
 *       progress blocks
 *   R3  a worker failure is stored as a failed DynRun — the gate says
 *       "template checks failed", not "have not run"
 *   R4  errors + un-acked warnings + the package re-check are computed
 *       once, here, for every caller
 *
 * Display versus deploy: fn_mergeDynamic is called twice over the same
 * live findings — the editor merges with minAnchors 1 (any completed
 * run counts), the deploy verdict merges with DEPLOY_ANCHORS. The two
 * lists differ only by the anchor VER-002 row.
 *
 * Pure module — no DOM, no session, no clock; the input is never
 * mutated.
 */

import { fn_canonicalJson } from '../canonicalJson';
import {
    fn_ackKey, fn_sortFindings, fn_verifyPackage,
    VER_CRASH_RULE, VER_GATE_RULE,
} from './verify';
import { fn_opNeedsDynamic } from './dynamic';
import type { Finding } from './types';
import type { Operation, Package } from '../types';

/** gate finding id: the op needs a dynamic (template) run for this op + binding. */
export const VER_DYN_PENDING_RULE = 'VER-002';
/** P5-06 — the uniform sample anchors a deploy-grade run needs. */
export const DEPLOY_ANCHORS = 20;

/**
 * A stored template run: the identity it is valid for, the anchor count
 * it sampled, the DYN-* rows it produced (plus DYN crashes kept as
 * VER-001), or the failure text when the worker did not finish.
 */
export interface DynRun {
    /** fn_dynSig(op, binding) at run time. */
    sig: string;
    /** the sample count the run used. */
    anchors: number;
    /** DYN-* rows + VER-001 rows attributed to a DYN rule. */
    findings: Finding[];
    /** worker error text — run did not complete. */
    failed?: string;
}

/** a finding of the DYN rule family. */
const fn_isDyn = (p_f: Finding): boolean =>
    typeof p_f?.rule === 'string' && p_f.rule.startsWith('DYN-');

/** a rule crash (VER-001) attributed to a DYN rule via data.rule. */
const fn_isDynCrash = (p_f: Finding): boolean =>
    p_f?.rule === VER_CRASH_RULE
    && typeof p_f?.data?.rule === 'string'
    && (p_f.data.rule as string).startsWith('DYN-');

/**
 * The identity a dynamic run is valid for: the op content plus the
 * binding it sampled with (homes/battery are deliberately left out —
 * they move live and would invalidate every run).
 */
export function fn_dynSig(p_op: Operation,
    p_binding: Record<string, string[]> | undefined): string {
    const binding: Record<string, string[]> = {};
    for (const [role, parties] of Object.entries(p_binding ?? {})) {
        binding[role] = [...parties].sort();
    }
    return fn_canonicalJson([p_op, binding]);
}

/**
 * What the worker posted -> the stored run. Keeps the DYN-* rows AND
 * every VER-001 crash attributed to a DYN rule (R1) — the rest of the
 * op-level findings are recomputed live, never trusted from the worker.
 */
export function fn_dynRunFromWorker(p_sig: string, p_anchors: number,
    p_findings: unknown): DynRun {
    const list = Array.isArray(p_findings) ? (p_findings as Finding[]) : [];
    return {
        sig: p_sig,
        anchors: p_anchors,
        findings: list.filter((f) => fn_isDyn(f) || fn_isDynCrash(f)),
    };
}

/** a run that did not finish — the worker's error/onerror path (R3). */
export function fn_dynRunFailed(p_sig: string, p_anchors: number,
    p_error: string): DynRun {
    return { sig: p_sig, anchors: p_anchors, findings: [], failed: p_error };
}

/**
 * Merge the stored template run over the live op findings. Returns
 * p_live unchanged when it is the single VER-000 validation-gate row or
 * the op has nothing to sample. Otherwise the live DYN rows are dropped
 * and exactly one of these is added:
 *   running                 -> VER-002 "template checks are running"
 *   no run / wrong sig      -> VER-002 "have not run for this op + binding"
 *   run.failed              -> VER-002 "template checks failed: …"
 *   anchors < minAnchors    -> the run's findings PLUS VER-002 "ran with
 *                              <n> sample anchors; deploy needs <min>"
 *   otherwise               -> the run's findings
 */
export function fn_mergeDynamic(p_live: Finding[], p_op: Operation,
    p_sig: string, p_run: DynRun | null,
    p_opts: { running: boolean; minAnchors: number }): Finding[] {
    const gated = p_live.length === 1 && p_live[0].rule === VER_GATE_RULE;
    if (gated) return p_live;
    // MP-0534 — the deploy merge (DEPLOY_ANCHORS) turns a warning that
    // carries data.deploy_error into an error: the editor warns, the
    // upload refuses (FLT-001 on a ground-start mission with no takeoff)
    const c_deploy = p_opts.minAnchors >= DEPLOY_ANCHORS;
    if (!fn_opNeedsDynamic(p_op)) {
        return c_deploy ? fn_sortFindings(p_live.map(fn_deployPromote)) : p_live;
    }
    const kept = p_live.filter((f) => !fn_isDyn(f) && !fn_isDynCrash(f));
    const pending = (p_msg: string): Finding => ({
        rule: VER_DYN_PENDING_RULE, sev: 'error', path: '', msg: p_msg,
    });
    if (p_opts.running === true) {
        kept.push(pending('template checks are running — wait for them to finish'));
    } else if (p_run === null || p_run.sig !== p_sig) {
        kept.push(pending('template checks have not run for this operation and binding — ' +
            'run Check templates (or Re-verify in the deploy wizard)'));
    } else if (p_run.failed !== undefined) {
        kept.push(pending(`template checks failed: ${p_run.failed} — ` +
            're-run; if it repeats, report a verifier bug'));
    } else if (p_run.anchors < p_opts.minAnchors) {
        kept.push(...p_run.findings);
        kept.push(pending(`template checks ran with ${p_run.anchors} sample anchors; ` +
            `deploy needs the full ${p_opts.minAnchors} — ` +
            'run Re-verify in the deploy wizard'));
    } else {
        kept.push(...p_run.findings);
    }
    return fn_sortFindings(c_deploy ? kept.map(fn_deployPromote) : kept);
}

/** MP-0534 — a warning marked data.deploy_error becomes an error at deploy. */
export function fn_deployPromote(p_f: Finding): Finding {
    if (p_f.sev !== 'warning' || p_f.data?.deploy_error !== true) return p_f;
    return { ...p_f, sev: 'error' };
}

/**
 * The package-level rules over the exact bytes that leave the GCS: the
 * canonical wire string parsed back, with its wire hash. Returns the
 * error findings ([] = clean).
 */
export function fn_packageFindings(p_wire: { pkg: string; hash: string }): Finding[] {
    let pkg: Package;
    try {
        pkg = { ...(JSON.parse(p_wire.pkg) as Package), hash: p_wire.hash };
    } catch (e) {
        return [{
            rule: VER_CRASH_RULE, sev: 'error', path: '',
            msg: `package wire is not JSON: ${(e as Error)?.message ?? String(e)}`,
        }];
    }
    return fn_verifyPackage(pkg).filter((f) => f.sev === 'error');
}

/**
 * The deploy verdict: ok only when all three hold —
 *   - no error findings;
 *   - every warning has its fn_ackKey in p_ackKeys;
 *   - every wire's fn_packageFindings is empty.
 * Errors come back as {path, message: "<rule>: <msg>"} for verbatim
 * display; package errors are prefixed roles.<role>.package (the same
 * shape fn_compileAll reports). An un-acked warning reads
 * "<rule> needs acknowledgement: <msg>".
 */
export function fn_deployVerdict(p_findings: Finding[],
    p_ackKeys: ReadonlySet<string>,
    p_wires?: Record<string, { pkg: string; hash: string }>): {
        ok: boolean; errors: { path: string; message: string }[];
    } {
    const errors: { path: string; message: string }[] = [];
    for (const f of p_findings) {
        if (f.sev === 'error') {
            errors.push({ path: f.path, message: `${f.rule}: ${f.msg}` });
        } else if (f.sev === 'warning' && !p_ackKeys.has(fn_ackKey(f))) {
            errors.push({
                path: f.path,
                message: `${f.rule} needs acknowledgement: ${f.msg}`,
            });
        }
    }
    const wires = p_wires ?? {};
    for (const role of Object.keys(wires).sort()) {
        for (const f of fn_packageFindings(wires[role])) {
            errors.push({
                path: `roles.${role}.package${f.path !== '' ? '.' + f.path : ''}`,
                message: `${f.rule}: ${f.msg}`,
            });
        }
    }
    return { ok: errors.length === 0, errors };
}
