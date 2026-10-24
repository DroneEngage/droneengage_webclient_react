/**
 * TASK-P6-05 — the deploy wizard step machine (pure).
 *
 * The Deploy tab walks bind -> verify -> prepare -> start -> run. This
 * module owns ONLY the step arithmetic: which transition is allowed under
 * a caller-computed gate, what Back/Abort do to the run bookkeeping, and
 * how a persisted record is sanitized on reload. The session itself
 * (1094 matrix) stays in deploySession.ts, the binding lives in the op
 * store's `deploy` slice (workspace/opStore.ts), and every send/restore
 * side effect belongs to the impure js/plan/js_opDeploy.js store.
 *
 * Gate semantics (the caller computes them each render):
 *   bindingOk   fn_validateBinding().ok            bind    -> verify
 *   verifyOk    verifier gate open (P5-01 V3)      verify  -> prepare
 *   allReady    every bound unit answered READY    prepare -> start
 *   allStarted  every bound unit answered started  start   -> run
 */
import type { RoleBinding } from './deployTypes';
import { fn_sanitizeInputValues } from './inputBindings';

/** the wizard's ordered steps ('run' = every unit answered started). */
export const DEPLOY_STEPS = ['bind', 'verify', 'prepare', 'start', 'run'] as const;
export type DeployStep = (typeof DEPLOY_STEPS)[number];

/**
 * The serializable wizard record — kept in the op store's `deploy` slice
 * (extended there with `binding`) and persisted to sessionStorage so a
 * GCS reload can pick the run back up (P4A-09 step 6).
 */
export interface DeployWizardState {
    step: DeployStep;
    /** the op hash the binding/verify/prepare ran against; '' until PREPARE */
    opHash: string;
    /** the fleet run id; '' until PREPARE went out */
    run: string;
    /** fleet-ms start stamp once START was sent; 0 = none / not sent */
    tStart: number;
    /**
     * MP-0335 (MR-B3) — chosen bind-time input values (input name ->
     * resource key on the bound unit). Per-binding, sanitized on
     * restore; the op doc itself stays fleet-agnostic.
     */
    inputs?: Record<string, string>;
}

/** every gate the current step's "Next" needs — the impure store fills it. */
export interface DeployWizardGates {
    bindingOk: boolean;
    verifyOk: boolean;
    allReady: boolean;
    allStarted: boolean;
}

export function fn_deployWizardInitial(): DeployWizardState {
    return { step: 'bind', opHash: '', run: '', tStart: 0 };
}

/** step index in DEPLOY_STEPS; unknown values sort before 'bind'. */
export function fn_deployStepIndex(p_step: unknown): number {
    return DEPLOY_STEPS.indexOf(p_step as DeployStep);
}

/** is `p_step` a later step than the wizard's current one? */
export function fn_deployStepAfter(p_step: DeployStep, p_state: DeployWizardState): boolean {
    return fn_deployStepIndex(p_step) > fn_deployStepIndex(p_state.step);
}

/**
 * The step "Next" would land on under these gates — null when the gate
 * blocks. Advancing verify -> prepare is the moment PREPARE is sent, so
 * the caller fires it only when the returned step is 'prepare'.
 */
export function fn_deployNextStep(p_s: DeployWizardState, p_g: DeployWizardGates): DeployStep | null {
    switch (p_s.step) {
        case 'bind': return p_g.bindingOk ? 'verify' : null;
        case 'verify': return p_g.verifyOk ? 'prepare' : null;
        case 'prepare': return p_g.allReady ? 'start' : null;
        case 'start': return p_g.allStarted ? 'run' : null;
        case 'run': return null;
        default: return null;
    }
}

export function fn_deployCanNext(p_s: DeployWizardState, p_g: DeployWizardGates): boolean {
    return fn_deployNextStep(p_s, p_g) !== null;
}

/**
 * One step back, pure navigation — never drops the run. Leaving a live
 * run for the bind step is allowed; the P4A-09 binding-change rule
 * (ABORT the old run, re-PREPARE all under a new run) fires only when
 * the binding itself actually changes, in the store layer.
 */
export function fn_deployBack(p_s: DeployWizardState): DeployWizardState {
    const c_idx = fn_deployStepIndex(p_s.step);
    if (c_idx <= 0) return p_s;
    return { ...p_s, step: DEPLOY_STEPS[c_idx - 1] };
}

/** navigate straight to a step no later than the current one (tab pills). */
export function fn_deployGoto(p_s: DeployWizardState, p_step: DeployStep): DeployWizardState {
    const c_idx = fn_deployStepIndex(p_step);
    if (c_idx < 0) return p_s;
    return { ...p_s, step: DEPLOY_STEPS[Math.min(c_idx, fn_deployStepIndex(p_s.step))] };
}

/** PREPARE went out: record the run + op hash and enter 'prepare'. */
export function fn_deployPrepared(
    p_s: DeployWizardState, p_run: string, p_opHash: string,
): DeployWizardState {
    return { ...p_s, step: 'prepare', run: p_run, opHash: p_opHash };
}

/** START went out: record the fleet t_start (0 = relative-only start). */
export function fn_deployStarted(p_s: DeployWizardState, p_tStart: number): DeployWizardState {
    return { ...p_s, step: 'start', tStart: p_tStart };
}

/** every bound unit answered 'started' -> 'run'. */
export function fn_deployAllStarted(p_s: DeployWizardState): DeployWizardState {
    if (p_s.step === 'run') return p_s;
    return { ...p_s, step: 'run' };
}

/**
 * The operator's ABORT / "new deploy": back to 'bind' with the run
 * bookkeeping cleared. `abortRun` tells the impure layer to send
 * {a:"abort"} for the dropped run (a run only exists once PREPARE went
 * out — binding-draft steps never carry one).
 */
export function fn_deployAbort(p_s: DeployWizardState): { state: DeployWizardState; abortRun: boolean; run: string } {
    return {
        state: { ...fn_deployWizardInitial(), step: 'bind' },
        abortRun: p_s.run !== '',
        run: p_s.run,
    };
}

/**
 * Sanitize a persisted record (the reload path). Garbage in -> the
 * initial state out; a stored step beyond 'bind' without a run clamps
 * back (nothing was ever sent); a 'run' step is kept — the units'
 * status replies re-mark the matrix.
 */
export function fn_deployRestore(p_raw: unknown): DeployWizardState {
    const c_s = fn_deployWizardInitial();
    if (p_raw === null || typeof p_raw !== 'object') return c_s;
    const c_raw = p_raw as Record<string, unknown>;
    const c_step = fn_deployStepIndex(c_raw.step) >= 0
        ? (c_raw.step as DeployStep) : c_s.step;
    const c_run = typeof c_raw.run === 'string' ? c_raw.run : '';
    const c_opHash = typeof c_raw.opHash === 'string' ? c_raw.opHash : '';
    const c_tStart = (typeof c_raw.tStart === 'number' && isFinite(c_raw.tStart))
        ? c_raw.tStart : 0;
    const c_inputs = fn_sanitizeInputValues(c_raw.inputs);
    if (fn_deployStepIndex(c_step) > fn_deployStepIndex('verify') && c_run === '') {
        // a prepare-or-later step without a run cannot be restored
        return { ...c_s, opHash: c_opHash };
    }
    return { step: c_step, opHash: c_opHash, run: c_run, tStart: c_tStart,
        ...(Object.keys(c_inputs).length > 0 ? { inputs: c_inputs } : {}) };
}

/**
 * Sanitize a persisted/loaded binding (sessionStorage record, store
 * patch): non-object input and malformed entries drop; duplicate or
 * empty parties are stripped. The result is always a fresh object.
 */
export function fn_deploySanitizeBinding(p_raw: unknown): RoleBinding {
    const out: RoleBinding = {};
    if (p_raw === null || typeof p_raw !== 'object' || Array.isArray(p_raw)) return out;
    for (const [role, parties] of Object.entries(p_raw as Record<string, unknown>)) {
        if (typeof role !== 'string' || role === '' || !Array.isArray(parties)) continue;
        const c_list = parties.filter(
            (p): p is string => typeof p === 'string' && p !== '');
        if (c_list.length > 0) out[role] = [...new Set(c_list)];
    }
    return out;
}

/** two input-bindings name the same values per input (MP-0335). */
export function fn_deployInputsEqual(
    p_a: Record<string, string> | null | undefined,
    p_b: Record<string, string> | null | undefined,
): boolean {
    const a = p_a ?? {};
    const b = p_b ?? {};
    const ka = Object.keys(a).filter((k) => a[k] !== '');
    const kb = Object.keys(b).filter((k) => b[k] !== '');
    return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
}

/** two bindings name the same parties per role (order-insensitive). */
export function fn_deployBindingEqual(
    p_a: RoleBinding | null | undefined,
    p_b: RoleBinding | null | undefined,
): boolean {
    const a = p_a ?? {};
    const b = p_b ?? {};
    const ka = Object.keys(a).filter((r) => (a[r] ?? []).length > 0);
    const kb = Object.keys(b).filter((r) => (b[r] ?? []).length > 0);
    if (ka.length !== kb.length) return false;
    for (const role of ka) {
        const pa = [...(a[role] ?? [])].sort();
        const pb = [...(b[role] ?? [])].sort();
        if (pa.length !== pb.length) return false;
        for (let i = 0; i < pa.length; i++) {
            if (pa[i] !== pb[i]) return false;
        }
    }
    return true;
}
