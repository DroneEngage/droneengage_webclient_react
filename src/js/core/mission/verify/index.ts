/**
 * TASK-P5-01 — verify/: the static verifier framework (Phase 5, slice
 * P5-S1). Pure TS — no DOM, no network, no clock; the same input yields
 * the same findings in the same order, and the operation is never
 * mutated.
 *
 * Public contract (consumed by the panel, the deploy gate and P5-02…
 * P5-06 rule tasks):
 *
 *   fn_verifyOperation(op, ctx?)  -> Finding[]   (VER-000 gate inside)
 *   fn_verifyPackage(pkg, ctx?)   -> Finding[]
 *   fn_registerRule(rule)         rules self-register per file
 *   fn_registeredRules()          every registered rule
 *   fn_ackKey(finding)            '${rule}@${path}#<msg fp>' — the stored ack key
 *   fn_sortFindings(list)         the V2 order (sev, rule, path, msg)
 *   types: Severity, Finding, VerifyCtx, Rule, FindingSeed, EmitFinding,
 *          FleetFacts, FenceSet, DemProvider, Airframe
 *   consts: VER_GATE_RULE ('VER-000'), VER_CRASH_RULE ('VER-001')
 *   deploy gate (VG-03): fn_dynSig, fn_dynRunFromWorker, fn_dynRunFailed,
 *          fn_mergeDynamic, fn_packageFindings, fn_deployVerdict, DynRun;
 *          consts VER_DYN_PENDING_RULE ('VER-002'), DEPLOY_ANCHORS (20)
 *
 * Rule modules live at `verify/<name>.ts` and call fn_registerRule at
 * module scope (import it from './registry' — non-circular; './index'
 * re-exports it for callers). See README.md for how to add a rule.
 *
 * The rule-module imports sit at the TOP of this file (import/first):
 * they register as a side effect of being imported; the re-exports
 * below define the public contract.
 */

// --- rule modules (add one import per file) ---
import './dynamic';
import './endurance';
import './timing';
import './geometry';
import './liveness';
import './ver010';
import './saf010';
import './safety';
import './capability';
import './sensor';
import './places';
import './requirements';
import './flight';
// --- end rule modules ---

export type {
    Severity, Finding, VerifyCtx, Rule, FindingSeed, EmitFinding,
    FleetFacts, FenceSet, DemProvider, Airframe,
} from './types';
export { fn_registerRule, fn_registeredRules } from './registry';
export {
    fn_verifyOperation, fn_verifyPackage, fn_ackKey, fn_sortFindings,
    VER_GATE_RULE, VER_CRASH_RULE,
} from './verify';
export { fn_opNeedsDynamic } from './dynamic';
export {
    fn_dynSig, fn_dynRunFromWorker, fn_dynRunFailed, fn_mergeDynamic,
    fn_packageFindings, fn_deployVerdict,
    VER_DYN_PENDING_RULE, DEPLOY_ANCHORS,
} from './gate';
export type { DynRun } from './gate';
