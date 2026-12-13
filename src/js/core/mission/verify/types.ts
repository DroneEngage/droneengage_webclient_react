/**
 * TASK-P5-01 — the verifier's data model (Phase-5 decisions V2, V3, V4).
 *
 * Pure types only — no DOM, no network, no clock (time arrives through
 * VerifyCtx.now), no imports with side effects. The verifier never
 * mutates the operation it checks; the same input yields the same
 * findings in the same order.
 *
 * Finding shape is fixed for every consumer — the findings panel, the
 * deploy gate, the P4A-09 archive and CI all read the same fields.
 * Severity semantics (V3):
 *   'error'   — blocks deploy (the upload/PREPARE button is disabled)
 *   'warning' — needs a per-finding operator acknowledgement; the ack
 *               key (fn_ackKey) rides the 1085 upload as `ack:[...]` and
 *               the deploy archive as meta.ack
 *   'info'    — display only
 */

import type { CapRegistry } from '../capRegistry';
import type { UnitCapabilities } from '../capTypes';
import type { Operation, Package, Pos, VehicleClass, OpFence } from '../types';

/** V3 — deploy semantics per severity. */
export type Severity = 'error' | 'warning' | 'info';

/**
 * V2 — one verifier finding. `path` addresses the operation document
 * (same convention as validate.ts/compile.ts diagnostics);
 * `where` gives the panel a click target when the finding belongs to a
 * role/mission/step.
 */
export interface Finding {
    /** stable rule id ('VER-010', 'SAF-010', 'LIV-001', …). */
    rule: string;
    sev: Severity;
    msg: string;
    /** doc path the finding attaches to ('missions.scout.main.priority'); '' when global. */
    path: string;
    where?: { role?: string; mission?: string; step?: string };
    /** doc paths of the other findings/items this one relates to. */
    related?: string[];
    /** machine-readable extras (counts, distances, ids). */
    data?: Record<string, unknown>;
    /** V6 — every estimate finding lists what it assumed. */
    assumptions?: string[];
}

/**
 * A rule's view of the world (V4). Every key is optional: the editor
 * verifies with partial knowledge (no bound units yet), the deploy gate
 * verifies with full knowledge. A rule declares what it needs in
 * `needs`; a missing key yields one info finding per rule instead of a
 * guess — never a silent skip.
 */
export interface VerifyCtx {
    /** role name -> bound unit ids (party ids). */
    binding?: Record<string, string[]>;
    /**
     * unit id -> its capability registry (from 1089, capRegistry.ts).
     * May be a live CapRegistry OR a serialized UnitCapabilities view —
     * the serialized form is what crosses the Worker boundary
     * (fn_asRegistry in capability.ts normalizes both).
     */
    registries?: Record<string, CapRegistry | UnitCapabilities>;
    /** unit id -> facts about the bound vehicle. */
    fleet?: Record<string, FleetFacts>;
    /** operation fences (P4A-12 `op.fences`), when present. */
    fences?: FenceSet;
    /** terrain provider (P5-04 `verify/dem.ts`); absent → "not checked" info. */
    dem?: DemProvider;
    /** unit id -> endurance model (P5-05); defaults per class live in ESTIMATES.md. */
    airframes?: Record<string, Airframe>;
    /** unix ms the check runs "at" — the ONLY clock the verifier sees. */
    now?: number;
    /** seed for seeded checks (P5-06 template properties). */
    seed?: number;
    /**
     * P5-06 — the dynamic template checks run ONLY when this key is
     * present (decision V5: on demand via "Check templates" in the
     * editor, and at deploy/CI — always inside a Worker or Node, never
     * on the debounced live-verify path). Absent -> every DYN rule
     * reports "not checked: no dynamic" through the needs mechanism.
     */
    dynamic?: DynCheckOpts;
    /**
     * MP-0507 — the wind condition the endurance estimates fly in. A
     * deploy-time input, NOT part of the operation (the op hash does
     * not change). Absent = still air: every estimate is identical to
     * before. JSON-able — it crosses the Worker boundary.
     */
    wind?: WindModel;
}

/**
 * MP-0507 — wind for the endurance/timing estimates (ESTIMATES.md
 * "Wind"). `speed_mps` > 0 turns the model on; `from_deg` is the
 * meteorological direction the wind blows FROM, degrees clockwise
 * from north. Absent `from_deg` = worst case: a full headwind on
 * every leg.
 */
export interface WindModel {
    speed_mps: number;
    from_deg?: number;
}

/**
 * P5-06 — knobs for the dynamic template sampler (JSON-able, so a ctx
 * sidecar / the Worker message can carry it verbatim).
 */
export interface DynCheckOpts {
    /**
     * Uniform interior anchor count (spec: 20 at deploy, 8 in the live
     * editor; default 20). The fixed anchors — area vertices, edge
     * midpoints, centroid and one point 50 m outside every edge
     * midpoint — always run on top of these.
     */
    anchors?: number;
    /**
     * Test seam for the properties the real pipeline can never produce
     * (they guard regressions / TS<->C++ drift):
     *   'overlap' — DYN-004: perturbs one split sector so it overlaps
     *               its neighbour (> 1 m^2) and leaves a matching gap;
     *   'nondet'  — DYN-008: perturbs the second instantiation run's
     *               hash as if the pipeline were non-deterministic.
     * Undefined = the real pipeline output, always.
     */
    mock?: 'overlap' | 'nondet';
}

/** Per-unit facts used by geometry/endurance rules (P5-04, P5-05). */
export interface FleetFacts {
    cls: VehicleClass;
    /** reported home position ([lat,lng] or [lat,lng,alt]); home elevation feeds AGL. */
    home?: Pos;
    /**
     * P5-05 — current battery percent [0,100] when the unit reports it;
     * scales `available` in the endurance rules (Phase-6 live check).
     */
    battery_pct?: number;
}

/**
 * The operation's geofence set — today the authored `op.fences` list
 * (P4A-12 OpFence). Kept as a named alias so P5-04 can grow it (e.g.
 * per-role projections) without touching Rule signatures.
 */
export type FenceSet = OpFence[];

/**
 * Terrain elevation provider (P5-04 `verify/dem.ts`). Returns metres
 * AMSL or null when unknown — a null is data ("no tile"), never an
 * exception.
 */
export interface DemProvider {
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    elevation(lat: number, lng: number): number | null;
    /** human-readable source label for finding text ('DemGrid', 'SRTM 3"'). */
    source: string;
}

/** P5-05 — an endurance/timing profile for one bound unit. */
export interface Airframe {
    cls: VehicleClass;
    cruise_mps: number;
    climb_mps: number;
    sink_mps: number;
    max_mps: number;
    /** seconds at 100 % battery, cruise speed, no payload. */
    endurance_s: number;
    /** battery fraction held back, [0,1). */
    reserve_pct: number;
    /** hold time costs hover_factor x cruise time (copter ~1.1, plane ~1.0). */
    hover_factor: number;
}

/** What a rule may report — everything but the rule id (the engine stamps it). */
export type FindingSeed = Omit<Finding, 'rule'>;

/** The emit callback passed to Rule.run. */
// eslint-disable-next-line no-unused-vars -- type signature params are documentation
export type EmitFinding = (f: FindingSeed) => void;

/**
 * One verification rule (P5-02…P5-06 add the real sets).
 *
 * - `id` is STABLE (V3/global rule 3): acknowledgements are stored by
 *   `id@path`, so renaming a rule needs an alias, never a silent rename.
 * - `level` picks the input: 'op' rules see the validated Operation,
 *   'package' rules see the compiled Package.
 * - `needs` lists the VerifyCtx keys the rule cannot check without;
 *   each missing key produces one info finding and the rule is skipped.
 * - `run` MUST be pure: no DOM, no network, no clock — it reads
 *   ctx.now / ctx.seed instead. Throwing is caught by the engine and
 *   reported as a VER-001 error — a crashed rule is never a silent pass.
 */
export interface Rule {
    id: string;
    title: string;
    level: 'op' | 'package';
    needs?: (keyof VerifyCtx)[];
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    run(input: Operation | Package, ctx: VerifyCtx, emit: EmitFinding): void;
}
