/**
 * TASK-P4A-09 — deploy types.
 *
 * Pure types for the two-phase fleet deploy (PREPARE -> READY/FAIL ->
 * START/ABORT over DE_OP_CONTROL 1094). The binding/fit checks live in
 * binding.ts, the session state machine in deploySession.ts; both are pure
 * (no DOM, no session, no sockets) so P6-05 can wrap them in a wizard later.
 */
import type { VehicleClass } from '../types';
import type { CapCapsMap } from '../capTypes';

/**
 * One candidate/bound vehicle as the deploy core sees it. The impure layer
 * (js_opDeploy) adapts a CAndruavUnit into this shape.
 */
export interface DeployVehicle {
    /** party id (ms.src on the wire) */
    party: string;
    /** display name */
    name: string;
    /** seen online right now */
    online: boolean;
    /** resolved class; undefined = type not known yet */
    vehicleClass?: VehicleClass;
    /** de_comm-only unit with no FCB (or a gimbal) - sensor missions only */
    isStatic: boolean;
    /** m_Capabilities.caps (P3-02); {} when no report arrived */
    caps: CapCapsMap;
    /** armed (m_isArmed / roster arm) — false also when the roster flag is stale */
    armed: boolean;
    /** P6-05 — the freshest arm report is older than 5 s: shown 'unknown', does not count */
    armedStale?: boolean;
    /** operation the unit reports bound to / running; '' or undefined = free */
    busyOp?: string;
    /** its supervisor state while busy (RUNNING/PAUSED/READY/...) */
    busyState?: string;
    /** P6-05 — newest fleet-roster clock quality ms.tq (0/1/2); undefined = no roster entry yet */
    clockQuality?: number;
    /** P6-05 — de.package schemas the unit advertises (caps comm.pkg_schemas); undefined = not reported */
    pkgSchemas?: string[];
    /** P6-05 — the unit's de_comm/de_common version tag (fn_getVersion); undefined = unreported */
    deVersion?: string;
    /** P6-05 — the unit reported a supervisor (1087): false = it cannot hold a deploy package */
    hasSupervisor?: boolean;
}

export type FitReasonCode =
    | 'offline'   // unit not online
    | 'type'      // vehicle class vs role.vehicle mismatch
    | 'sensor'    // static unit but the role has non-sensor missions
    | 'caps'      // a required namespace is missing
    | 'bound'     // already bound to another role in this binding
    | 'busy'      // bound to / running another operation
    | 'schema';   // the unit does not accept the deploy package schema (P6-05)

export interface FitReason {
    ok: boolean;
    code: FitReasonCode;
    text: string;
    /** the capability namespace the reason refers to (code 'caps' only) */
    ns?: string;
}

/** one vehicle's fit evaluation for one role */
export interface RoleFit {
    party: string;
    fit: boolean;
    reasons: FitReason[];
}

/** role name -> bound party ids */
export type RoleBinding = Record<string, string[]>;

export interface BindingDiag {
    path: string;
    message: string;
}

export interface BindingCheck {
    ok: boolean;
    errors: BindingDiag[];
    /** party -> the role it is bound to (drives the "bound" reason) */
    partyRole: Record<string, string>;
    /** role -> resolved class; undefined when nothing bound yet */
    roleClass: Record<string, VehicleClass | undefined>;
}

/** one mission entry for the per-role START mission picker */
export interface RoleMissionOption {
    id: string;
    isSensor: boolean;
    /** trigger 'op.start' - the package's default start mission */
    isStart: boolean;
}

/**
 * One role's compiled wire package: what PREPARE carries (canonical bytes +
 * hash, same pair the 1085 upload sends) plus the start-mission options.
 */
export interface RolePackage {
    role: string;
    vehicleClass: VehicleClass;
    /** canonical package string - goes on the wire verbatim */
    pkg: string;
    /** "sha256:<hex>" of `pkg` */
    hash: string;
    missions: RoleMissionOption[];
    /** operator override for fleet START; undefined = package default */
    startMission?: string;
    /** compile warnings/errors surfaced in the dialog */
    errors: BindingDiag[];
    warnings: BindingDiag[];
    ok: boolean;
}

// ---------------------------------------------------------------------------
// MP-0503 — the one-drone quick fly (quickFly.ts)
// ---------------------------------------------------------------------------

/** the quick-fly pipeline: one unit, no wizard steps. */
export type QuickFlyStep = 'bind' | 'verify' | 'prepare' | 'arm' | 'start' | 'run';

/** where the quick fly is — the impure layer persists/steps this. */
export interface QuickFlyState {
    step: QuickFlyStep;
}

/**
 * Every gate fn_quickFlyNext reads, computed by the caller each pass:
 *   bound     fn_quickFly() produced a binding          bind    -> verify
 *   verifyOk  the deploy verdict is clean               verify  -> prepare
 *   ready     the unit answered READY for this run      prepare -> arm
 *   armed     the unit is armed (arm-exempt resolved)   arm     -> start
 *   started   the unit answered 'started'               start   -> run
 */
export interface QuickFlyGates {
    bound: boolean;
    verifyOk: boolean;
    ready: boolean;
    armed: boolean;
    started: boolean;
}

/** fn_quickFlyNext's answer: the step reached, or the step a gate blocks. */
export interface QuickFlyNext {
    step: QuickFlyStep;
    /** set when a gate failed — why the step did not advance */
    reason?: string;
}

/** fn_quickFly's answer: eligibility plus the one-role binding it implies. */
export interface QuickFlyPlan {
    eligible: boolean;
    /** why not eligible — one line per blocker; empty when eligible */
    reasons: string[];
    /** {role: [party]} when eligible */
    binding: RoleBinding;
    /** the role the unit binds to (undefined when not eligible) */
    role?: string;
    /** the role's start mission id (the op.start mission, else the first) */
    startMission?: string;
}
