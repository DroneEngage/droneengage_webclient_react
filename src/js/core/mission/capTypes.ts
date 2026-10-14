/**
 * TASK-P3-01 — capability advert types (de.cap/1).
 *
 * Wire-shape contract for the Phase-3 capability registry. A module
 * publishes one advert per namespace it serves; de_comm validates them
 * (cap_schema) and mirrors the merged per-unit view to the GCS over
 * UNIT_CAPABILITIES (1089). These types describe both sides: what a
 * module declares and what the registry reports.
 *
 * Normative wire docs: Tasks/mission_planner/PROTOCOL.md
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
    /** element contract for type "array" */
    items?: CapParam;
    /** member contract for type "object" */
    fields?: Record<string, CapParam>;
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
    /** result deadline in seconds (the invoke `dl`; de_comm default 10) */
    timeout_s?: number;
    /** the name this action had before a rename; still accepted */
    deprecated_alias?: string;
    /**
     * TASK-PF-01 — claim scope for the sensor lane: "action" marks an
     * action that touches only its own resource (a per-pin gpio switch),
     * so missions on different resources of one namespace may coexist.
     * Absent / "ns" claims the whole namespace.
     */
    claim?: 'ns' | 'action';
}

/** Advertised event: fired as Sync_EventFire with `d` = `<ns>.<ev>`. */
export interface CapEvent {
    /** payload field declarations */
    payload?: Record<string, CapParam>;
    desc?: string;
}

/**
 * A per-resource event pattern: the advert key is exactly `*.<verb>` and
 * it resolves names `<ns>.<key>.<verb>` (TASK-PF-02). `kind` defaults to
 * "fact"; `res` whitelists the `resources` classes the verb applies to
 * (absent = all classes). `payload` uses the action param dialect.
 */
export interface CapEventPattern {
    kind?: 'fact' | 'command';
    /** allowed `resources` classes; absent = every class */
    res?: string[];
    payload?: Record<string, CapParam>;
    desc?: string;
}

/**
 * Advertised state member: mirrored through MODULE_STATE (6545).
 * Declared with the same param dialect as action params (type, default,
 * values, items — all optional on the wire); e.g. the 'perceive'
 * advert's {cam_id, backend, classes[], fps, hfov} record lives here as
 * state defaults.
 */
export interface CapState extends Partial<CapParam> {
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
    /**
     * PF-02: event name patterns for dynamic surfaces an `events` map
     * cannot express (names embed the resource, e.g. "<pin>.went_on").
     * Keys are exactly "*.<verb>". Unknown top-level keys are ignored by
     * older validators — this is additive.
     */
    event_patterns?: Record<string, CapEventPattern>;
    /**
     * PF-02: the named resources `<ns>.<key>.<verb>` commands and
     * notifications address (gpio pins, sound clips, camera channels):
     * {key: class}, where the class name is module-defined and matched
     * against a pattern's `res` whitelist. The keys are the surface keys
     * CAP-006 checks.
     */
    resources?: Record<string, string>;
}

/**
 * One namespace in the 1089 `caps` map as reported by de_comm — the
 * advert object plus the registration hash and the owning module id.
 */
export interface CapReportEntry {
    /** advert hash reported in the module's registration `ch` field */
    ch: string;
    /** module id currently owning the namespace */
    module: string;
    /** module version string */
    ver: string;
    advert: CapAdvert;
}

/** Bridge-only namespaces (telemetry/comm/swarm/p2p): no advert. */
export interface CapBridgeEntry {
    src: 'bridge';
    actions?: string[];
}

export type CapCapsMap = Record<string, CapReportEntry | CapBridgeEntry>;
export type CapStateMap = Record<string, Record<string, unknown>>;

/**
 * UNIT_CAPABILITIES (1089) wire payload — TASK-P3-02.
 * Full: {full:true, caps:{ns:{ch,module,ver,advert}|{src:"bridge"}},
 *        state:{ns:{key:value}}}.
 * Delta: {caps:{ns:entry|null}} and/or {state:{ns:{changed}|null}};
 * `null` marks a removed namespace.
 */
export interface CapUnitReport {
    full?: boolean;
    caps?: Record<string, CapReportEntry | CapBridgeEntry | null>;
    state?: Record<string, Record<string, unknown> | null>;
}

/**
 * Merged per-unit view stored on `unit.m_Capabilities`: the live caps
 * map, the live state map, and the last report's receive time.
 */
export interface UnitCapabilities {
    caps: CapCapsMap;
    state: CapStateMap;
    /** epoch ms of the last 1089 report applied */
    t: number;
}

/** CAPABILITY_RESULT (6544) payload as journalled by the Supervisor. */
export interface CapResult {
    id: string;
    ok: boolean;
    err?: string;
    data?: unknown;
}
