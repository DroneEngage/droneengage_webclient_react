/**
 * TASK-P6-04 — the pure de.template/1 core: shape validation, parameter
 * defaults + typing, whole-value `{{name}}` substitution, and the
 * save-as-template document builder (fn_makeTemplateDoc).
 *
 * Substitution rule (4B "no interpolation", carried to authoring): only
 * a string value EQUAL to "{{name}}" is replaced — embedded "{{name}}"
 * inside a larger string is an error, so no substitution ever yields a
 * half-string. The replacement keeps the parameter's declared type
 * (number params land as numbers, geo params as [lat,lng], …).
 *
 * Pure module — no DOM, no session, no clock; the input is never
 * mutated and the same input yields the same result.
 */

import schema from '../operation.v2.schema.json';
import type { ValidationError } from '../validate';
import type { EventDecl } from '../types';
import {
    type DeTemplate, type TemplateKind, type TemplateParam, type TemplateParamType,
    OP_SCHEMA_ID, TEMPLATE_FILE_TYPE, TEMPLATE_IMPLICIT_PARAMS, TEMPLATE_SCHEMA_ID,
} from './templateTypes';

/* ------------------------------------------------------------------ *
 *  Schema-sourced constants                                            *
 * ------------------------------------------------------------------ */

const RE_ID = new RegExp(
    (schema.$defs as Record<string, { pattern?: string }>).stepId.pattern as string);
const RE_EVENT = new RegExp(
    (schema.$defs as Record<string, { pattern?: string }>).eventName.pattern as string);
/** capability namespaces ('camera', 'sdr') share the plain id shape. */
const RE_NS = RE_ID;
const VEHICLE_TYPES = new Set(
    (schema.$defs as Record<string, { enum?: string[] }>).vehicleType.enum ?? []);

/* ------------------------------------------------------------------ *
 *  Small helpers                                                       *
 * ------------------------------------------------------------------ */

function fn_isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** a param value: scalar, [lat,lng(,alt)], or a polygon of [lat,lng]. */
function fn_isGeo(v: unknown): boolean {
    return Array.isArray(v) && (v.length === 2 || v.length === 3)
        && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function fn_isPoly(v: unknown): boolean {
    return Array.isArray(v) && v.length >= 3 && v.every(fn_isGeo);
}

/** deep clone through JSON (documents are JSON values by definition). */
function fn_clone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
}

/* ------------------------------------------------------------------ *
 *  Placeholder scan                                                    *
 * ------------------------------------------------------------------ */

const RE_PLACEHOLDER = /^\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}$/;
const RE_BRACE = /\{\{|\}\}/;

export interface TemplateScan {
    /** whole-string placeholder names found, in walk order, deduped. */
    placeholders: string[];
    /** paths where {{ or }} appear inside a larger string (interpolation). */
    embedded: { path: string; value: string }[];
}

/**
 * Walk `body`: collect whole-string "{{name}}" values and flag any other
 * string containing '{{' or '}}' (interpolation is never allowed).
 */
export function fn_scanPlaceholders(p_body: unknown, p_path = 'body'): TemplateScan {
    const c_names: string[] = [];
    const c_seen = new Set<string>();
    const c_embedded: { path: string; value: string }[] = [];
    const walk = (v: unknown, path: string): void => {
        if (typeof v === 'string') {
            const m = RE_PLACEHOLDER.exec(v);
            if (m !== null) {
                if (c_seen.has(m[1]) !== true) { c_seen.add(m[1]); c_names.push(m[1]); }
            } else if (RE_BRACE.test(v)) {
                c_embedded.push({ path, value: v });
            }
        } else if (Array.isArray(v)) {
            for (let i = 0; i < v.length; ++i) walk(v[i], `${path}[${i}]`);
        } else if (fn_isObject(v)) {
            for (const k of Object.keys(v)) walk(v[k], `${path}.${k}`);
        }
    };
    walk(p_body, p_path);
    return { placeholders: c_names, embedded: c_embedded };
}

/**
 * Inverse of the placeholder scan: param name → the document paths
 * (minus the 'body.' root) where its '{{name}}' sits — lets the form
 * flag the input behind a post-substitution validation error.
 */
export function fn_placeholderPaths(p_body: unknown): Map<string, string[]> {
    const c_out = new Map<string, string[]>();
    const walk = (v: unknown, path: string): void => {
        if (typeof v === 'string') {
            const m = RE_PLACEHOLDER.exec(v);
            if (m !== null) {
                const c_list = c_out.get(m[1]) ?? [];
                c_list.push(path.slice(5));
                c_out.set(m[1], c_list);
            }
        } else if (Array.isArray(v)) {
            for (let i = 0; i < v.length; ++i) walk(v[i], `${path}[${i}]`);
        } else if (fn_isObject(v)) {
            for (const k of Object.keys(v)) walk(v[k], `${path}.${k}`);
        }
    };
    walk(p_body, 'body');
    return c_out;
}

/* ------------------------------------------------------------------ *
 *  Template validation                                                 *
 * ------------------------------------------------------------------ */

export interface TemplateValidation {
    ok: boolean;
    errors: ValidationError[];
    warnings: ValidationError[];
    template?: DeTemplate;
}

const C_PARAM_TYPES: ReadonlySet<string> = new Set(['number', 'string', 'boolean', 'enum', 'geo', 'poly']);

// eslint-disable-next-line no-unused-vars -- type signature params are documentation
type ParamErr = (path: string, msg: string) => void;

/** one param entry's shape + default typing. */
function fn_checkParam(
    p_name: string, p_decl: unknown, p_kind: TemplateKind,
    p_err: ParamErr,
): void {
    const c_path = `params.${p_name}`;
    if (!RE_ID.test(p_name)) {
        p_err(c_path, `param name '${p_name}' must match ${RE_ID.source}`);
        return;
    }
    if (p_kind === 'mission' && TEMPLATE_IMPLICIT_PARAMS.has(p_name)) {
        p_err(c_path, `'${p_name}' is an implicit binding — it is filled by the insert, not by the form`);
        return;
    }
    if (!fn_isObject(p_decl)) { p_err(c_path, 'param must be an object {type, default?, …}'); return; }
    const c_decl = p_decl as { type?: unknown; default?: unknown; min?: unknown; max?: unknown; values?: unknown; label?: unknown; hint?: unknown };
    const c_type = c_decl.type;
    if (typeof c_type !== 'string' || !C_PARAM_TYPES.has(c_type)) {
        p_err(`${c_path}.type`, `param type must be one of ${[...C_PARAM_TYPES].join('|')}`);
        return;
    }
    if (c_type === 'enum') {
        const vals = c_decl.values;
        if (!Array.isArray(vals) || vals.length === 0
            || vals.some((v) => !['string', 'number', 'boolean'].includes(typeof v))) {
            p_err(`${c_path}.values`, "an 'enum' param needs a non-empty 'values' list of scalars");
        }
    }
    if (c_decl.min !== undefined && typeof c_decl.min !== 'number') p_err(`${c_path}.min`, 'min must be a number');
    if (c_decl.max !== undefined && typeof c_decl.max !== 'number') p_err(`${c_path}.max`, 'max must be a number');
    if (c_decl.label !== undefined && typeof c_decl.label !== 'string') p_err(`${c_path}.label`, 'label must be a string');
    if (c_decl.hint !== undefined && typeof c_decl.hint !== 'string') p_err(`${c_path}.hint`, 'hint must be a string');
    const c_def = c_decl.default;
    if (c_def === undefined) return;
    const c_chk = fn_checkParamValue(c_type as TemplateParamType, c_def);
    if (c_chk !== null) {
        p_err(`${c_path}.default`, `default — ${c_chk}`);
        return;
    }
    if (c_type === 'number') {
        const n = c_def as number;
        if (typeof c_decl.min === 'number' && n < c_decl.min) p_err(`${c_path}.default`, 'default below min');
        if (typeof c_decl.max === 'number' && n > c_decl.max) p_err(`${c_path}.default`, 'default above max');
    }
    if (c_type === 'enum' && Array.isArray(c_decl.values)
        && !c_decl.values.includes(c_def as string | number | boolean)) {
        p_err(`${c_path}.default`, 'default is not in values');
    }
}

/** a value's type check for a declared param type; null = ok. */
export function fn_checkParamValue(p_type: TemplateParamType, p_value: unknown): string | null {
    switch (p_type) {
        case 'number':
            return (typeof p_value === 'number' && Number.isFinite(p_value)) ? null : 'must be a number';
        case 'string':
            return (typeof p_value === 'string') ? null : 'must be a string';
        case 'boolean':
            return (typeof p_value === 'boolean') ? null : 'must be true/false';
        case 'enum':
            return ['string', 'number', 'boolean'].includes(typeof p_value) ? null : 'must be a scalar option';
        case 'geo':
            return fn_isGeo(p_value) ? null : 'must be [lat, lng] or [lat, lng, alt]';
        case 'poly':
            return fn_isPoly(p_value) ? null : 'must be a polygon of >= 3 [lat, lng] points';
        default:
            return `unknown type '${p_type}'`;
    }
}

/**
 * Validate a de.template/1 document's own shape. The BODY is not op-
 * validated here — it contains `{{name}}` placeholders and is checked by
 * validateOperation only after substitution (insert path).
 */
export function fn_validateTemplate(p_doc: unknown): TemplateValidation {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err = (path: string, message: string): void => { errors.push({ path, message }); };
    const warn = (path: string, message: string): void => { warnings.push({ path, message }); };

    if (!fn_isObject(p_doc)) {
        err('', 'a template document must be an object');
        return { ok: false, errors, warnings };
    }
    const d = p_doc;
    if (d.fileType !== TEMPLATE_FILE_TYPE) err('fileType', `fileType must be '${TEMPLATE_FILE_TYPE}'`);
    if (d.schema !== TEMPLATE_SCHEMA_ID) err('schema', `schema must be '${TEMPLATE_SCHEMA_ID}'`);
    const kind = d.kind;
    if (kind !== 'mission' && kind !== 'operation') err('kind', "kind must be 'mission' or 'operation'");
    if (typeof d.id !== 'string' || !RE_ID.test(d.id)) {
        err('id', `template id must match ${RE_ID.source}`);
    }
    if (typeof d.title !== 'string' || d.title.trim() === '') err('title', 'a template needs a title');
    if (d.desc !== undefined && typeof d.desc !== 'string') err('desc', 'desc must be a string');
    if (d.tags !== undefined && (!Array.isArray(d.tags) || d.tags.some((t) => typeof t !== 'string' || t === ''))) {
        err('tags', 'tags must be a list of non-empty strings');
    }
    if (d.min_schema !== undefined && d.min_schema !== OP_SCHEMA_ID) {
        err('min_schema', `unsupported op schema '${String(d.min_schema)}' — expected '${OP_SCHEMA_ID}'`);
    }
    if (d.needs !== undefined) {
        if (!Array.isArray(d.needs)) err('needs', 'needs must be a list of capability namespaces');
        else for (let i = 0; i < d.needs.length; ++i) {
            const n = d.needs[i];
            if (typeof n !== 'string' || !RE_NS.test(n)) {
                err(`needs[${i}]`, `capability namespace '${String(n)}' must match ${RE_NS.source}`);
            }
        }
    }
    if (d.vehicle !== undefined) {
        if (kind !== 'mission') warn('vehicle', 'vehicle is meaningful on mission templates only');
        if (typeof d.vehicle !== 'string' || !VEHICLE_TYPES.has(d.vehicle)) {
            err('vehicle', `vehicle must be one of ${[...VEHICLE_TYPES].join('|')}`);
        }
    }
    if (d.role !== undefined) {
        if (kind !== 'mission') warn('role', 'role is meaningful on mission templates only');
        if (typeof d.role !== 'string' || !RE_ID.test(d.role)) {
            err('role', `role name must match ${RE_ID.source}`);
        }
    }
    if (d.ver !== undefined && (!Number.isInteger(d.ver) || (d.ver as number) < 1)) {
        err('ver', 'ver must be a positive integer');
    }
    if (d.count !== undefined) {
        const c_ok = (typeof d.count === 'number' && Number.isInteger(d.count) && (d.count as number) >= 1)
            || (fn_isObject(d.count)
                && Number.isInteger((d.count as { min?: unknown }).min)
                && Number.isInteger((d.count as { max?: unknown }).max)
                && ((d.count as { min: number }).min) >= 1
                && ((d.count as { min: number }).min) <= ((d.count as { max: number }).max));
        if (c_ok !== true) err('count', "count must be an integer >= 1 or {min, max} with 1 <= min <= max");
    }
    if (d.events !== undefined) {
        if (kind !== 'mission') warn('events', 'events merge is meaningful on mission templates only');
        if (!fn_isObject(d.events)) err('events', 'events must be an object {name: declaration}');
        else for (const name of Object.keys(d.events)) {
            if (!RE_EVENT.test(name)) err(`events.${name}`, `event name must match ${RE_EVENT.source}`);
            else if (!fn_isObject(d.events[name])) err(`events.${name}`, 'event declaration must be an object');
        }
    }
    if (d.params !== undefined && !fn_isObject(d.params)) err('params', 'params must be an object');
    const c_params = fn_isObject(d.params) ? d.params : {};
    for (const name of Object.keys(c_params)) {
        fn_checkParam(name, c_params[name], kind as TemplateKind, err);
    }
    if (d.body === undefined) err('body', 'a template needs a body');
    else if (!fn_isObject(d.body)) err('body', 'body must be an object (a mission or an operation document)');
    else {
        const scan = fn_scanPlaceholders(d.body);
        for (const e of scan.embedded) {
            err(e.path, `'${e.value}' embeds {{…}} inside a string — only whole-value "{{name}}" placeholders are allowed`);
        }
        for (const ph of scan.placeholders) {
            if (c_params[ph] === undefined
                && !(kind === 'mission' && TEMPLATE_IMPLICIT_PARAMS.has(ph))) {
                err(`body`, `'{{${ph}}}' has no matching entry under params`);
            }
        }
        for (const name of Object.keys(c_params)) {
            if (!scan.placeholders.includes(name)) {
                warn(`params.${name}`, 'declared but never used in body — it will be ignored on insert');
            }
        }
    }
    const c_ok = errors.length === 0;
    return { ok: c_ok, errors, warnings, template: c_ok ? (d as unknown as DeTemplate) : undefined };
}

/* ------------------------------------------------------------------ *
 *  Substitution                                                        *
 * ------------------------------------------------------------------ */

/**
 * The form's starting values: every declared param's default. Params
 * without a default stay absent — the insert reports them missing.
 */
export function fn_templateDefaults(p_tpl: DeTemplate): Record<string, unknown> {
    const c_out: Record<string, unknown> = {};
    for (const name of Object.keys(p_tpl.params ?? {})) {
        const c_def = p_tpl.params?.[name].default;
        if (c_def !== undefined) c_out[name] = fn_clone(c_def);
    }
    return c_out;
}

export interface SubstituteResult {
    ok: boolean;
    errors: ValidationError[];
    /** the substituted body — a mission object or an operation document. */
    body?: unknown;
}

/**
 * Resolve `p_values` against the declared params (defaults fill absent
 * values; `p_implicit` supplies the insert bindings like `role`), check
 * each value's type/min/max/enum, then deep-substitute the body.
 */
export function fn_substituteTemplate(
    p_tpl: DeTemplate,
    p_values?: Record<string, unknown>,
    p_implicit?: Record<string, unknown>,
): SubstituteResult {
    const errors: ValidationError[] = [];
    const err = (path: string, message: string): void => { errors.push({ path, message }); };

    const c_params = p_tpl.params ?? {};
    const c_bound: Record<string, unknown> = {};
    for (const name of Object.keys(c_params)) {
        const decl = c_params[name];
        let v = p_values?.[name];
        if (v === undefined) v = decl.default;
        if (v === undefined) {
            err(`params.${name}`, `param '${name}' has no value and no default`);
            continue;
        }
        const bad = fn_checkParamValue(decl.type, v);
        if (bad !== null) {
            err(`params.${name}`, `${bad}`);
            continue;
        }
        if (decl.type === 'number') {
            const n = v as number;
            if (typeof decl.min === 'number' && n < decl.min) {
                err(`params.${name}`, `${n} below min ${decl.min}`); continue;
            }
            if (typeof decl.max === 'number' && n > decl.max) {
                err(`params.${name}`, `${n} above max ${decl.max}`); continue;
            }
        }
        if (decl.type === 'enum' && Array.isArray(decl.values)
            && !decl.values.includes(v as string | number | boolean)) {
            err(`params.${name}`, `'${String(v)}' is not one of ${JSON.stringify(decl.values)}`);
            continue;
        }
        c_bound[name] = fn_clone(v);
    }
    // implicit bindings (role name on mission inserts) — values win last?
    // no: the insert supplies them, a user form never fills them.
    for (const name of Object.keys(p_implicit ?? {})) {
        if (TEMPLATE_IMPLICIT_PARAMS.has(name)) c_bound[name] = p_implicit?.[name];
    }
    if (errors.length > 0) return { ok: false, errors };

    const walk = (v: unknown, path: string): unknown => {
        if (typeof v === 'string') {
            const m = RE_PLACEHOLDER.exec(v);
            if (m !== null) {
                const rep = c_bound[m[1]];
                if (rep === undefined) {
                    err(path, `'{{${m[1]}}}' is not bound`);
                    return v;
                }
                return rep;
            }
            return v;
        }
        if (Array.isArray(v)) {
            const out: unknown[] = [];
            for (let i = 0; i < v.length; ++i) out.push(walk(v[i], `${path}[${i}]`));
            return out;
        }
        if (fn_isObject(v)) {
            const out: Record<string, unknown> = {};
            for (const k of Object.keys(v)) out[k] = walk(v[k], `${path}.${k}`);
            return out;
        }
        return v;
    };
    const c_body = walk(p_tpl.body, 'body');
    if (errors.length > 0) return { ok: false, errors };
    return { ok: true, errors, body: c_body };
}

/* ------------------------------------------------------------------ *
 *  Save-as-template helpers                                            *
 * ------------------------------------------------------------------ */

export interface LeafField {
    /** document path — 'steps[0].alt' style. */
    path: string;
    value: unknown;
    /** the inferred template param type. */
    type: TemplateParamType;
}

/** leaf keys that are ids/structure — never offered as parameters. */
const C_NON_PARAM_KEYS: ReadonlySet<string> = new Set([
    'id', 'fileType', 'schema', 'parent', 'tag', 'trigger',
]);

/**
 * Flatten a body (mission or operation document) into its scalar/geo
 * leaves for the "make this a parameter" picker. Objects and non-geo
 * arrays are walked, never offered themselves.
 */
export function fn_leafFields(p_body: unknown, p_path = ''): LeafField[] {
    const c_out: LeafField[] = [];
    const walk = (v: unknown, path: string): void => {
        if (typeof v === 'number' || typeof v === 'boolean') {
            const c_key = path.slice(path.lastIndexOf('.') + 1).replace(/\[\d+\]$/, '');
            if (!C_NON_PARAM_KEYS.has(c_key)) {
                c_out.push({ path, value: v, type: typeof v === 'number' ? 'number' : 'boolean' });
            }
        } else if (typeof v === 'string') {
            const c_key = path.slice(path.lastIndexOf('.') + 1).replace(/\[\d+\]$/, '');
            if (!C_NON_PARAM_KEYS.has(c_key)) {
                c_out.push({ path, value: v, type: 'string' });
            }
        } else if (fn_isGeo(v)) {
            c_out.push({ path, value: [...(v as number[])], type: 'geo' });
        } else if (fn_isPoly(v)) {
            c_out.push({
                path,
                value: (v as number[][]).map((p) => [...p]),
                type: 'poly',
            });
        } else if (Array.isArray(v)) {
            for (let i = 0; i < v.length; ++i) walk(v[i], `${path}[${i}]`);
        } else if (fn_isObject(v)) {
            for (const k of Object.keys(v)) {
                walk(v[k], path === '' ? k : `${path}.${k}`);
            }
        }
    };
    walk(p_body, p_path);
    return c_out;
}

/** parse 'steps[0].alt' → ['steps', 0, 'alt']. */
function fn_parsePath(p_path: string): (string | number)[] {
    const c_out: (string | number)[] = [];
    const c_re = /([^.[\]]+)|\[(\d+)\]/g;
    let m: RegExpExecArray | null;
    while ((m = c_re.exec(p_path)) !== null) {
        c_out.push(m[1] !== undefined ? m[1] : Number(m[2]));
    }
    return c_out;
}

/** set obj[path] = value, walking/creating objects+arrays. */
function fn_setPath(p_obj: unknown, p_segs: (string | number)[], p_value: unknown): void {
    let cur = p_obj;
    for (let i = 0; i < p_segs.length - 1; ++i) {
        if (cur === null || typeof cur !== 'object') return;
        cur = (cur as Record<string | number, unknown>)[p_segs[i]];
    }
    if (cur === null || typeof cur !== 'object') return;
    (cur as Record<string | number, unknown>)[p_segs[p_segs.length - 1]] = p_value;
}

/** get obj[path]; undefined when absent. */
export function fn_getPath(p_obj: unknown, p_path: string): unknown {
    let cur = p_obj;
    for (const s of fn_parsePath(p_path)) {
        if (cur === null || typeof cur !== 'object') return undefined;
        cur = (cur as Record<string | number, unknown>)[s];
    }
    return cur;
}

/**
 * Collect the capability namespaces a body references ('do' steps,
 * nav/lane actions, on_exit) — the `needs` list of a saved template.
 * An operation body's needs come from its roles' `requires` instead.
 */
export function fn_templateNeeds(p_body: unknown, p_kind: TemplateKind): string[] {
    const c_out = new Set<string>();
    const addDo = (v: unknown): void => {
        if (typeof v === 'string' && v.includes('.')) {
            c_out.add(v.split('.')[0]);
        }
    };
    if (p_kind === 'operation' && fn_isObject(p_body)) {
        const roles = fn_isObject(p_body.roles) ? p_body.roles : {};
        for (const r of Object.keys(roles)) {
            const req = (roles[r] as { requires?: unknown })?.requires;
            if (Array.isArray(req)) for (const n of req) {
                if (typeof n === 'string' && n !== '') c_out.add(n);
            }
        }
        return [...c_out].sort();
    }
    const walk = (v: unknown): void => {
        if (fn_isObject(v)) {
            if (typeof v.do === 'string') addDo(v.do);
            for (const k of Object.keys(v)) walk(v[k]);
        } else if (Array.isArray(v)) {
            for (const x of v) walk(x);
        }
    };
    walk(p_body);
    return [...c_out].sort();
}

export interface MakeTemplateOpts {
    kind: TemplateKind;
    id: string;
    title: string;
    desc?: string;
    tags?: string[];
    /** leaf path -> param name; the leaf value becomes the param default. */
    params?: Record<string, string>;
    /** kind 'mission' — events the mission needs merged on insert. */
    events?: Record<string, EventDecl>;
    /** kind 'mission' — suggested target role + vehicle class. */
    role?: string;
    vehicle?: DeTemplate['vehicle'];
    ver?: number;
}

/**
 * Build a de.template/1 document from a mission or operation body. Each
 * `params` entry replaces the leaf at that path with a "{{name}}"
 * placeholder and declares the param with the leaf's value as default.
 * Returns {ok, errors, doc}.
 */
export function fn_makeTemplateDoc(p_body: unknown, p_opts: MakeTemplateOpts):
    { ok: boolean; errors: ValidationError[]; doc?: DeTemplate } {
    const errors: ValidationError[] = [];
    const c_body = fn_clone(p_body);
    const c_params: Record<string, TemplateParam> = {};
    const c_picks = p_opts.params ?? {};
    for (const path of Object.keys(c_picks)) {
        const c_name = c_picks[path];
        if (!RE_ID.test(c_name)) {
            errors.push({ path: `params.${path}`, message: `param name '${c_name}' must match ${RE_ID.source}` });
            continue;
        }
        const c_leaf = fn_getPath(c_body, path);
        if (c_leaf === undefined) {
            errors.push({ path: `params.${path}`, message: `no leaf at '${path}'` });
            continue;
        }
        const c_field = fn_leafFields(c_body).find((f) => f.path === path);
        const c_type: TemplateParamType = c_field?.type
            ?? (typeof c_leaf === 'number' ? 'number'
                : typeof c_leaf === 'boolean' ? 'boolean' : 'string');
        c_params[c_name] = { type: c_type, default: fn_clone(c_leaf) };
        fn_setPath(c_body, fn_parsePath(path), `{{${c_name}}}`);
    }
    if (errors.length > 0) return { ok: false, errors };

    const c_doc: DeTemplate = {
        fileType: TEMPLATE_FILE_TYPE,
        schema: TEMPLATE_SCHEMA_ID,
        kind: p_opts.kind,
        id: p_opts.id,
        title: p_opts.title,
        min_schema: OP_SCHEMA_ID,
        body: c_body,
    };
    if (p_opts.desc !== undefined && p_opts.desc !== '') c_doc.desc = p_opts.desc;
    if (p_opts.tags !== undefined && p_opts.tags.length > 0) c_doc.tags = [...p_opts.tags];
    if (Object.keys(c_params).length > 0) c_doc.params = c_params;
    const c_needs = fn_templateNeeds(c_body, p_opts.kind);
    if (c_needs.length > 0) c_doc.needs = c_needs;
    if (p_opts.kind === 'mission') {
        if (p_opts.role !== undefined) c_doc.role = p_opts.role;
        if (p_opts.vehicle !== undefined) c_doc.vehicle = p_opts.vehicle;
        if (p_opts.events !== undefined && Object.keys(p_opts.events).length > 0) {
            c_doc.events = { ...p_opts.events };
        }
    }
    if (p_opts.ver !== undefined) c_doc.ver = p_opts.ver;

    const c_v = fn_validateTemplate(c_doc);
    if (c_v.ok !== true) {
        return { ok: false, errors: [...errors, ...c_v.errors] };
    }
    return { ok: true, errors, doc: c_doc };
}
