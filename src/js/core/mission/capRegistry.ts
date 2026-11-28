/**
 * TASK-P3-04 — capability registry injected into the validator/compiler.
 *
 * Two sources:
 *   'stub' — the Phase-1 PHASE1_ACTIONS name list (params untyped): used
 *            when no drone is selected, and as the default everywhere so
 *            Phase-1 diagnostics stay byte-identical.
 *   'unit' — the selected unit's merged UNIT_CAPABILITIES (1089) view:
 *            real adverts plus bridge-only stub entries for the v1
 *            namespaces (telemetry/comm/swarm/p2p, README E9) so imported
 *            v1 plans still validate against a real unit. A namespace the
 *            unit advertises always wins over a stub entry.
 *
 * fn_checkParams mirrors the module-side contract (de_common capCheckParams):
 * unknown keys are errors, missing required params are errors, defaults
 * are filled into `filled` (never into the operation — the compiler writes
 * them into the manifest row `with`).
 *
 * Pure module — no DOM/session imports.
 */

import { PHASE1_ACTIONS, PHASE1_EVENT_PATTERNS, PHASE1_UNIT_KEYED_NAMESPACES } from './capabilities.stub';
import { fn_isExpr } from './expr/expr';
import type {
    CapAction, CapAdvert, CapBridgeEntry, CapEvent, CapEventPattern, CapParam,
    CapReportEntry, CapScalarType, UnitCapabilities,
} from './capTypes';
import type { ValidationError } from './validate';

/**
 * An action resolved through the registry. `src:'bridge'` marks a
 * bridge-only v1 namespace entry inside a unit registry: its params are
 * untyped name hints, exactly as the Phase-1 stub had them.
 * `src:'unit_keyed'` marks a stub answer for a name the stub cannot list
 * (PHASE1_UNIT_KEYED_NAMESPACES): untyped until a bound unit's advert
 * checks it.
 */
export interface CapRegistryAction extends CapAction {
    src?: 'bridge' | 'unit_keyed';
}

export interface CapRegistry {
    source: 'unit' | 'stub';
    /** display name of the bound unit for diagnostics (source 'unit' only). */
    unit?: string;
    namespaces(): ReadonlySet<string>;
    /** "<ns>.<act>" → params schema from the advert (or untyped stub hints). */
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    action(p_name: string): CapRegistryAction | undefined;
    /** "<ns>.<ev>" → advert event declaration; a "<ns>.<key>.<verb>"
     *  name resolves through the advert's kind:"fact" event_patterns
     *  (PF-02), so the result may carry the pattern's kind/res fields —
     *  kind absent still means 'fact'. */
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    event(p_name: string): CapEventPattern | undefined;
    /**
     * TASK-PF-02 — "<ns>.<key>.<verb>" → the matching kind:"command"
     * event_pattern (unit registry only). Emit steps and CAP-007 use
     * this; fact notifications resolve through event().
     */
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    command?(p_name: string): CapEventPattern | undefined;
    /**
     * TASK-PF-02 — the advert's `resources` map for `ns` ({key: class}),
     * or undefined when the advert has none.
     */
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    resources?(p_ns: string): Record<string, string> | undefined;
    /**
     * SU-05 — every known action id, sorted (the planner's capability
     * picker). Aliases are included; bridge entries too.
     */
    actions(): string[];
    /**
     * TASK-P5-03 — the module id owning a namespace in the source report
     * (source 'unit' only; undefined for bridge namespaces and the stub).
     * Lets CAP-003 name the payload provider (gpio vs de_mavlink).
     */
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    owner?(p_ns: string): string | undefined;
    /**
     * TASK-PF-03 — the raw advert serving a namespace (source 'unit'
     * only; undefined for bridge namespaces and the stub). Lets CAP-006
     * read resource sets that never became actions or events.
     */
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    advertOf?(p_ns: string): CapAdvert | undefined;
    /**
     * DE-0004 — the live state record reported for `ns` over MODULE_STATE
     * (6545), or undefined when none arrived (source 'unit' only; the
     * stub has no state). A live `cam_id` here outranks the advert's
     * declared default in cam-pin resolution (de_comm
     * resolveCamNamespace).
     */
    // eslint-disable-next-line no-unused-vars -- type signature params are documentation
    stateOf?(p_ns: string): Record<string, unknown> | undefined;
}

/** v1 namespaces served by the supervisor/de_comm bridge (README E9). */
const BRIDGE_NAMESPACES = new Set(['telemetry', 'comm', 'swarm', 'p2p']);

/**
 * The Phase-1 stub's param hints as CapParam entries: name-only, so the
 * value is untyped — `type` stays undefined and the param is treated as
 * optional (a hint list is not a contract).
 */
function fn_hintParams(p_names: string[] | undefined,
    p_typed?: Record<string, CapParam>): Record<string, CapParam> | undefined {
    if (p_names === undefined || p_names.length === 0) return undefined;
    const params: Record<string, CapParam> = {};
    for (const n of p_names) params[n] = p_typed?.[n] ?? { optional: true } as CapParam;
    return params;
}

/**
 * The Phase-1 stub as a registry: every action passes name validation,
 * params are untyped hints. Message texts callers emit for source 'stub'
 * must stay byte-identical to Phase 1.
 */
export function fn_registryFromStub(): CapRegistry {
    const actions = new Map<string, CapRegistryAction>();
    for (const name of Object.keys(PHASE1_ACTIONS)) {
        const action: CapRegistryAction = {};
        const params = fn_hintParams(PHASE1_ACTIONS[name].params, PHASE1_ACTIONS[name].typed);
        if (params !== undefined) action.params = params;
        actions.set(name, action);
    }
    const namespaces = new Set(Object.keys(PHASE1_ACTIONS).map((n) => n.split('.')[0]));
    /* MP-0320 — the stub's pattern surface (gpio pins & friends) as
     * advert-shaped entries, so `<ns>.<key>.<verb>` names resolve the
     * same way a bound unit's advert resolves them. No `resources`
     * map — the stub cannot know configured pin names, so every key
     * passes and the strict class check waits for a real advert. */
    const patternAdverts = new Map<string, CapAdvert>();
    for (const [ns, patterns] of Object.entries(PHASE1_EVENT_PATTERNS)) {
        patternAdverts.set(ns, {
            schema: 'de.cap/1', ns, module: 'phase1-stub', ver: '0',
            event_patterns: patterns as CapAdvert['event_patterns'],
        });
    }
    const findPattern = (name: string, kind: 'fact' | 'command'): CapEventPattern | undefined => {
        const parts = name.split('.');
        if (parts.length < 3) return undefined;
        return fn_matchEventPattern(patternAdverts.get(parts[0]), parts[1],
            parts.slice(2).join('.'), kind);
    };
    return {
        source: 'stub',
        namespaces: () => namespaces,
        action: (name) => {
            const c_parts = name.split('.');
            return actions.get(name) ?? ((c_parts.length === 2 && PHASE1_UNIT_KEYED_NAMESPACES.has(c_parts[0]))
                ? { src: 'unit_keyed' } : undefined);
        },
        event: (name) => findPattern(name, 'fact'),
        command: (name) => findPattern(name, 'command'),
        resources: () => undefined,
        actions: () => [...actions.keys()].sort(),
        advertOf: (ns) => patternAdverts.get(ns),
        stateOf: () => undefined,
    };
}

/**
 * PF-02 — resolve a dynamic name "<ns>.<key>.<verb>" against the
 * advert's `event_patterns` + `resources`: the advert must have a
 * "*.<verb>" pattern of `p_kind`, and when `resources` is present it
 * must list `p_key` with a class allowed by the pattern's `res`
 * (absent `res` = every class; absent `resources` = key unchecked).
 * `p_verb` is everything after the second token — dot-less, so only a
 * 3-token name can ever match.
 */
export function fn_matchEventPattern(
    p_advert: CapAdvert | undefined,
    p_key: string,
    p_verb: string,
    p_kind: 'fact' | 'command'
): CapEventPattern | undefined {
    const patterns = p_advert?.event_patterns;
    if (patterns === undefined || patterns === null) return undefined;
    const pat = patterns[`*.${p_verb}`];
    if (pat === undefined || pat === null) return undefined;
    if ((pat.kind ?? 'fact') !== p_kind) return undefined;
    const resources = p_advert?.resources;
    if (resources !== undefined && resources !== null) {
        const cls = resources[p_key];
        if (typeof cls !== 'string') return undefined;
        if (pat.res !== undefined && !pat.res.includes(cls)) return undefined;
    }
    return pat;
}

/**
 * A unit registry from the merged 1089 view (unit.m_Capabilities). Real
 * adverts plus bridge-only stub entries for telemetry/comm/swarm/p2p —
 * added even when the report lacks them (older de_comm), unless the unit
 * advertises that namespace itself.
 *
 * @param p_caps  unit.m_Capabilities
 * @param p_unit  display name for diagnostics ("on unit X"); defaults to 'unit'
 */
export function fn_registryFromUnitCaps(p_caps: UnitCapabilities, p_unit?: string): CapRegistry {
    const actions = new Map<string, CapRegistryAction>();
    const events = new Map<string, CapEvent>();
    const namespaces = new Set<string>();
    /** namespace -> owning module id (real adverts only — bridge has none). */
    const owners = new Map<string, string>();
    /** namespace -> raw advert (real adverts only — bridge has none). */
    const adverts = new Map<string, CapAdvert>();

    const addBridge = (ns: string, names: string[] | undefined): void => {
        for (const act of names ?? []) {
            const key = `${ns}.${act}`;
            const action: CapRegistryAction = { src: 'bridge' };
            const params = fn_hintParams(PHASE1_ACTIONS[key]?.params, PHASE1_ACTIONS[key]?.typed);
            if (params !== undefined) action.params = params;
            actions.set(key, action);
        }
    };

    for (const ns of Object.keys(p_caps?.caps ?? {})) {
        const entry = p_caps.caps[ns];
        if (entry === null || entry === undefined) continue;
        namespaces.add(ns);
        if ((entry as CapBridgeEntry).src === 'bridge') {
            addBridge(ns, (entry as CapBridgeEntry).actions);
            continue;
        }
        const advert = (entry as CapReportEntry).advert;
        const ownerModule = (entry as CapReportEntry).module;
        if (typeof ownerModule === 'string') owners.set(ns, ownerModule);
        if (advert !== undefined && advert !== null) adverts.set(ns, advert);
        for (const act of Object.keys(advert?.actions ?? {})) {
            actions.set(`${ns}.${act}`, (advert.actions as Record<string, CapAction>)[act]);
        }
        // a renamed action still answers to its old name (README rule 2);
        // a real action of that name wins over an alias
        for (const act of Object.keys(advert?.actions ?? {})) {
            const a = (advert.actions as Record<string, CapAction>)[act];
            const alias = a?.deprecated_alias;
            if (typeof alias === 'string' && !actions.has(`${ns}.${alias}`)) {
                actions.set(`${ns}.${alias}`, a);
            }
        }
        for (const ev of Object.keys(advert?.events ?? {})) {
            events.set(`${ns}.${ev}`, (advert.events as Record<string, CapEvent>)[ev]);
        }
    }

    // bridge-only namespaces must exist even on a report that lacks them,
    // but a namespace the unit advertises wins over the stub entries
    for (const ns of BRIDGE_NAMESPACES) {
        if (namespaces.has(ns)) continue;
        namespaces.add(ns);
        addBridge(ns, Object.keys(PHASE1_ACTIONS)
            .filter((name) => name.split('.')[0] === ns)
            .map((name) => name.split('.')[1]));
    }

    // PF-02 — dynamic "<ns>.<key>.<verb>" resolution through
    // event_patterns + resources; exact `events` entries (two tokens)
    // always win, so the pattern lookup only runs for 3+-token names
    const findPattern = (name: string, kind: 'fact' | 'command'): CapEventPattern | undefined => {
        const parts = name.split('.');
        if (parts.length < 3) return undefined;
        const advert = adverts.get(parts[0]);
        if (advert === undefined) return undefined;
        return fn_matchEventPattern(advert, parts[1], parts.slice(2).join('.'), kind);
    };

    return {
        source: 'unit',
        unit: p_unit,
        namespaces: () => namespaces,
        action: (name) => actions.get(name),
        event: (name) => events.get(name) ?? findPattern(name, 'fact'),
        command: (name) => findPattern(name, 'command'),
        resources: (ns) => adverts.get(ns)?.resources,
        actions: () => [...actions.keys()].sort(),
        owner: (ns) => owners.get(ns),
        advertOf: (ns) => adverts.get(ns),
        stateOf: (ns) => p_caps?.state?.[ns] ?? undefined,
    };
}

/**
 * WC-0070 — the concrete event names a registry can answer for: the
 * advert's exact `events` ("<ns>.<ev>") plus every "<ns>.<key>.<verb>"
 * a `resources` key and a matching "*.<verb>" event_pattern form
 * together — fact and command patterns alike, both are legal names on
 * the bus and the pattern's `res` class filter applies. The picker's
 * unit-advert vocabulary: phone.sms_go.received exists only here — no
 * static catalog can list a unit-configured key.
 */
export function fn_registryEventNames(p_reg: CapRegistry | undefined): string[] {
    const out = new Set<string>();
    if (p_reg === undefined) return [];
    for (const ns of p_reg.namespaces()) {
        const advert = p_reg.advertOf?.(ns);
        for (const ev of Object.keys(advert?.events ?? {})) out.add(`${ns}.${ev}`);
        const patterns = advert?.event_patterns;
        const resources = advert?.resources;
        if (patterns === undefined || resources === undefined) continue;
        for (const [key, cls] of Object.entries(resources)) {
            for (const [pat, spec] of Object.entries(patterns)) {
                if (!pat.startsWith('*.')) continue;
                if (spec.res !== undefined && !spec.res.includes(cls)) continue;
                out.add(`${ns}.${key}.${pat.slice(2)}`);
            }
        }
    }
    return [...out].sort();
}

/**
 * TASK-PF-01 — normalize a `ctx.registries` value for rules that need
 * the raw advert (claim flags, resources): a live CapRegistry passes
 * through, a serialized 1089 merged view becomes a unit registry.
 */
export function fn_registryEntry(
    p_v: CapRegistry | UnitCapabilities | undefined,
    p_unit?: string
): CapRegistry | undefined {
    if (p_v === undefined) return undefined;
    if (typeof (p_v as CapRegistry).namespaces === 'function'
        && typeof (p_v as CapRegistry).action === 'function') {
        return p_v as CapRegistry;
    }
    return fn_registryFromUnitCaps(p_v as UnitCapabilities, p_unit);
}

/* ------------------------------------------------------------------ *
 *  MP-0215 — cam-scoped capability families (resolveCamNamespace mirror)
 * ------------------------------------------------------------------ */

/**
 * The `<base>` family members a registry holds: `base` itself plus every
 * `base_<cam>` namespace (MP-0214 made perceive adverts per-camera).
 */
export function fn_nsFamily(p_reg: CapRegistry | undefined, p_baseNs: string): string[] {
    if (p_reg === undefined) return [];
    const prefix = `${p_baseNs}_`;
    return [...p_reg.namespaces()]
        .filter((n) => n === p_baseNs || n.startsWith(prefix))
        .sort();
}

/**
 * de.cap name-grammar cap (cap_schema.hpp CAP_NAME_MAX_LEN) — counted on
 * the whole namespace string, prefix included.
 */
export const CAP_NAME_MAX_LEN = 32;

/**
 * de_comm `camScopedNamespace` mirror (de_capability_registry.cpp) —
 * `p_baseNs` + '_' + `p_cam` normalized exactly like
 * de::perceive::perceiveNamespace(): lower-cased, every char outside
 * [a-z0-9_] mapped to '_', capped at CAP_NAME_MAX_LEN. An empty `p_cam`
 * gives `p_baseNs` itself.
 */
export function fn_camScopedNamespace(p_baseNs: string, p_cam: string): string {
    let ns = p_baseNs;
    if (p_cam === '') return ns;
    ns += '_';
    for (let i = 0; i < p_cam.length; ++i) {
        if (ns.length >= CAP_NAME_MAX_LEN) break;
        const c = p_cam.charCodeAt(i);
        const l = (c >= 65 && c <= 90) ? c + 32 : c;      // 'A'-'Z' -> 'a'-'z'
        const ok = (l >= 97 && l <= 122)                  // 'a'-'z'
            || (l >= 48 && l <= 57)                       // '0'-'9'
            || l === 95;                                  // '_'
        ns += ok ? String.fromCharCode(l) : '_';
    }
    return ns;
}

/**
 * de_comm `resolveCamNamespace` mirror — which family member a bare
 * `p_baseNs` resolves to. A cam pin is normalized like the namespace
 * grammar, then tried in de_comm's order: the member namespace equal to
 * the normalized pin (a suffix-form pin), then the member publishing a
 * matching LIVE state cam_id, then the member whose advert-declared
 * cam_id matches — a member with a live cam_id serves that camera only,
 * so its stale advert cam_id never matches. Without a pin the bare
 * namespace wins, then a sole member; several members with no pin are
 * ambiguous → undefined.
 */
export function fn_resolveCamNamespace(
    p_reg: CapRegistry | undefined,
    p_baseNs: string,
    p_cam?: string,
): string | undefined {
    if (p_reg === undefined) return undefined;
    const family = fn_nsFamily(p_reg, p_baseNs);
    if (family.length === 0) return undefined;
    const cam = (typeof p_cam === 'string') ? p_cam : '';
    if (cam !== '') {
        const target = fn_camScopedNamespace(p_baseNs, cam);
        for (const n of family) {
            if (n === target) return n;
        }
        for (const n of family) {
            const live = p_reg.stateOf?.(n)?.['cam_id'];
            if (typeof live === 'string' && live !== ''
                && fn_camScopedNamespace(p_baseNs, live) === target) return n;
        }
        for (const n of family) {
            const live = p_reg.stateOf?.(n)?.['cam_id'];
            if (typeof live === 'string' && live !== '') continue;
            const camId = p_reg.advertOf?.(n)?.state?.['cam_id']?.default;
            if (typeof camId === 'string' && camId !== ''
                && fn_camScopedNamespace(p_baseNs, camId) === target) return n;
        }
        return undefined;
    }
    if (p_reg.owner?.(p_baseNs) !== undefined || p_reg.namespaces().has(p_baseNs)) {
        return p_baseNs;
    }
    return family.length === 1 ? family[0] : undefined;
}

/* ------------------------------------------------------------------ *
 *  fn_checkParams — action `with` against the advert's param schema    *
 * ------------------------------------------------------------------ */

function fn_isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fn_typeList(p: CapParam): CapScalarType[] {
    if (p.type === undefined) return [];           // untyped hint — accepts anything
    return Array.isArray(p.type) ? p.type : [p.type];
}

function fn_valueMatches(v: unknown, t: CapScalarType): boolean {
    switch (t) {
        case 'bool':   return typeof v === 'boolean';
        case 'int':    return Number.isInteger(v);
        case 'number': return typeof v === 'number' && isFinite(v);
        case 'string': return typeof v === 'string';
        // [lat, lng, alt_m] — three numbers
        case 'geo':    return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number');
        // membership in `values` is checked by the caller; any scalar matches
        case 'enum':   return ['string', 'number', 'boolean'].includes(typeof v);
        case 'array':  return Array.isArray(v);
        case 'object': return fn_isObject(v);
    }
}

function fn_checkValue(param: CapParam, value: unknown, path: string, errors: ValidationError[], depth: number): void {
    const types = fn_typeList(param);
    if (types.length === 0) return;                // untyped hint — accepts anything
    // limits belong to the type the value matched: an int given to a
    // ["string","int"] param (gpio.write.pin) must still honour min/max
    const t = types.find((c) => fn_valueMatches(value, c));
    if (t === undefined) {
        errors.push({ path, message: `expected ${types.join('|')}` });
        return;
    }
    if ((t === 'int' || t === 'number') && typeof value === 'number') {
        if (param.min !== undefined && value < param.min) {
            errors.push({ path, message: `must be ≥ ${param.min}` });
        }
        if (param.max !== undefined && value > param.max) {
            errors.push({ path, message: `must be ≤ ${param.max}` });
        }
    }
    if (t === 'enum' && !(param.values ?? []).some((v) => v === value)) {
        errors.push({ path, message: 'not one of the allowed values' });
    }
    if (t === 'array' && Array.isArray(value) && param.items !== undefined && depth < 4) {
        for (let i = 0; i < value.length; ++i) {
            fn_checkValue(param.items, value[i], `${path}[${i}]`, errors, depth + 1);
        }
    }
    if (t === 'object' && fn_isObject(value) && param.fields !== undefined && depth < 4) {
        for (const f of Object.keys(param.fields)) {
            const fp = param.fields[f];
            if (value[f] !== undefined) {
                fn_checkValue(fp, value[f], `${path}.${f}`, errors, depth + 1);
            } else if (fp.optional !== true && fp.default === undefined) {
                errors.push({ path: `${path}.${f}`, message: 'missing required field' });
            }
        }
    }
}

/**
 * Validate an action's `with` against its advert's `params`.
 *
 * Same contract as the module-side capCheckParams (P3-01):
 *   - params absent on the advert → `with` is accepted untyped;
 *   - params present → every `with` key must be declared;
 *   - absent declared param → `default` fills `filled`, else required
 *     (not optional) is an error;
 *   - present declared param → type list, then min/max, enum values and
 *     nested items/fields checks.
 *
 * `filled` always starts as a copy of `with` ({} when not an object) and
 * gains the defaults — it is what the compiler writes into the manifest
 * row. Error paths are param-relative ("count", "items[0]"); callers
 * prefix the operation path (`...actions[0].with.`).
 */
export function fn_checkParams(
    p_action: CapAction,
    p_with: unknown
): { errors: ValidationError[]; filled: Record<string, unknown> } {
    const errors: ValidationError[] = [];
    const filled: Record<string, unknown> = fn_isObject(p_with) ? { ...p_with } : {};
    const params = p_action.params;
    if (params === undefined) return { errors, filled };

    return fn_checkParamsInner(p_with, params, filled);
}

/**
 * The shared check body — split from fn_checkParams so the P4B-01
 * expression-aware variant can run it on the literal subset.
 */
function fn_checkParamsInner(
    p_with: unknown,
    params: Record<string, CapParam>,
    filled: Record<string, unknown>
): { errors: ValidationError[]; filled: Record<string, unknown> } {
    const errors: ValidationError[] = [];

    if (p_with !== undefined && p_with !== null && !fn_isObject(p_with)) {
        errors.push({ path: 'with', message: 'expected an object' });
    }
    const withObj = fn_isObject(p_with) ? p_with : {};
    // unknown keys are rejected — a typo'd param silently doing nothing is
    // worse than a hard error at compile time
    for (const k of Object.keys(withObj)) {
        if (params[k] === undefined) {
            errors.push({ path: k, message: 'unknown param' });
        }
    }
    for (const name of Object.keys(params)) {
        const param = params[name];
        const present = withObj[name] !== undefined;
        if (!present) {
            if (param.default !== undefined) filled[name] = param.default;
            else if (param.optional !== true) {
                errors.push({ path: name, message: 'missing required param' });
            }
            continue;
        }
        fn_checkValue(param, withObj[name], name, errors, 0);
    }
    return { errors, filled };
}

/**
 * P4B-01 — fn_checkParams for whitelisted fields where a param value may
 * be a whole-value "${…}" expression: expression values are exempt from
 * type/min/max checks (they are typed at instantiation) but count as
 * present for required params, and are still rejected as unknown keys.
 * `filled` keeps the expression strings verbatim plus the filled defaults.
 */
export function fn_checkParamsExpr(
    p_action: CapAction,
    p_with: unknown
): { errors: ValidationError[]; filled: Record<string, unknown> } {
    const filled: Record<string, unknown> = fn_isObject(p_with) ? { ...p_with } : {};
    const params = p_action.params;
    if (params === undefined) return { errors: [], filled };

    const withObj = fn_isObject(p_with) ? p_with : {};
    const exprKeys = new Set<string>(
        Object.keys(withObj).filter((k) => fn_isExpr(withObj[k])));
    // literal subset for the shared check; expression keys are checked
    // separately below (unknown-param only).
    const literalWith: Record<string, unknown> = {};
    for (const k of Object.keys(withObj)) {
        if (!exprKeys.has(k)) literalWith[k] = withObj[k];
    }
    const checked = fn_checkParamsInner(literalWith, params, {});
    const errors = checked.errors.filter(
        (e) => !(e.message === 'missing required param' && exprKeys.has(e.path)));
    for (const k of exprKeys) {
        if (params[k] === undefined) {
            errors.push({ path: k, message: 'unknown param' });
        }
    }
    // filled = literal check's defaults + the original `with` verbatim
    const merged: Record<string, unknown> = { ...checked.filled, ...filled };
    return { errors, filled: merged };
}
