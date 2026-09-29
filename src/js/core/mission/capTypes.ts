/**
 * TASK-P3-01 — capability advert types (de.cap/1).
 *
 * Wire-shape contract for the Phase-3 capability registry. A module
 * publishes one advert per namespace it serves; de_comm validates them
 * (cap_schema) and mirrors the merged per-unit view to the GCS over
 * UNIT_CAPABILITIES (1089). These types describe both sides: what a
 * module declares and what the registry reports.
 *
 * Normative wire docs: Tasks/mission_planner/Phase-3-Tasks/PROTOCOL.md
 * and Tasks/mission_planner/Phase-3-Tasks/CAPABILITY_SCHEMA.md.
 * Pure types only — no runtime code, no imports.
 */

/** Scalar types in the advert dialect. `int` rejects non-integers. */
export type CapScalarType =
    | 'bool'
    | 'int'
    | 'number'
    | 'string'
    | 'enum'
    | 'geo'
    | 'array'
    | 'object';

/**
 * A param's `type` is either a single scalar or a list of scalars
 * (value may match ANY of them — e.g. gpio.write `pin` takes
 * ["string","int"]: a configured pin name or a raw GPIO number).
 */
export type CapParamType = CapScalarType | CapScalarType[];

/** Parameter declaration inside an action/event/state member. */
export interface CapParam {
    type: CapParamType;
    /** numeric bounds (int/number only) */
    min?: number;
    max?: number;
    /** pre-filled by the helper before the handler runs */
    default?: unknown;
    /** allowed values for type "enum" */
    values?: Array<string | number>;
    unit?: string;
    desc?: string;
    /** not required in invoke params; no default needed */
    optional?: boolean;
}

/** Advertised action: `ns.act` is invoked via CAPABILITY_INVOKE (6543). */
export interface CapAction {
    params?: Record<string, CapParam>;
    /** free-text description shown in the action inspector */
    desc?: string;
}

/** Advertised event: fired as Sync_EventFire with `d` = `<ns>.<ev>`. */
export interface CapEvent {
    /** payload field declarations */
    payload?: Record<string, CapParam>;
    desc?: string;
}

/** Advertised state member: mirrored through MODULE_STATE (6545). */
export interface CapState {
    desc?: string;
}

/** One module advert — the element of the MODULE_CAPABILITIES `list`. */
export interface CapAdvert {
    schema: 'de.cap/1';
    /** namespace this advert serves, e.g. "camera" */
    ns: string;
    /** advertising module id, e.g. "droneengage_camera" */
    module: string;
    /** module version string */
    ver: string;
    actions?: Record<string, CapAction>;
    events?: Record<string, CapEvent>;
    state?: Record<string, CapState>;
}

/** Registry entry as reported to the GCS — advert plus live state. */
export interface CapRegistryEntry {
    /** advert hash reported in the module's registration `ch` field */
    ch: string;
    /** module id currently owning the namespace */
    owner: string;
    advert: CapAdvert;
    /** latest merged MODULE_STATE values for the namespace */
    state?: Record<string, unknown>;
}

/**
 * UNIT_CAPABILITIES (1089) report — the GCS-facing view of one unit's
 * registry, keyed by namespace. Bridge-only namespaces (telemetry,
 * comm, swarm, p2p) appear with `src: "bridge"` and no advert.
 */
export interface CapUnitRegistry {
    entries: Record<
        string,
        CapRegistryEntry | { src: 'bridge'; actions?: string[] }
    >;
}

/** CAPABILITY_RESULT (6544) payload as journalled by the Supervisor. */
export interface CapResult {
    id: string;
    ok: boolean;
    err?: string;
    data?: unknown;
}
