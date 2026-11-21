/**
 * MP-0333 (MR-B1) / MP-0334 (MR-B2) — bind-time inputs: the shared
 * '$input.<name>' ref model used by the validator and the resolve pass.
 *
 * An op declares unit-specific values it needs under `op.inputs` —
 * {kind: '<ns>.<resource-class>', role, why?, default?} — and references
 * one as a WHOLE-string value '$input.<name>' inside action `with`
 * params. /1 allows the ref on resource-addressing `with` keys only
 * (INPUT_RESOURCE_PARAMS — the same vocabulary the requirements sheet
 * lifts into detail.resources): a gpio pin, a sound clip, a camera
 * channel. Everywhere else the marker is a malformed/misplaced ref.
 *
 * MP-0419 (D-0031) adds output roles: kind '*.<resource-class>' names an
 * any-namespace resource, and the ref is legal as an action row's `do`
 * value. The bound unit's '<ns>.<key>' candidates come from every
 * namespace it advertises (gpio.camera_flash on a Pi, phone.torch on a
 * phone); the resolved literal keeps the wire format unchanged.
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import type { CapBridgeEntry, CapCapsMap, CapReportEntry } from '../capTypes';

/**
 * A whole-string '$input.<name>' reference. The name allows dot
 * segments — a library insert namespaces a template-declared input as
 * '<tpl>.<name>' (D-0022).
 */
export const RE_INPUT_REF = /^\$input\.([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*)$/;

/** an op.inputs key: a plain identifier or a namespaced '<tpl>.<name>'. */
export const RE_INPUT_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

/** an input kind: '<ns>.<resource-class>' — exactly two segments (/1). */
export const RE_INPUT_KIND = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/**
 * MP-0419 (D-0031) — an output-role kind: '*.<resource-class>', any
 * namespace. Legal only on inputs referenced by an action `do` slot —
 * the bound value is a qualified '<ns>.<key>' (gpio.camera_flash), not
 * a bare resource key.
 */
export const RE_INPUT_ACTION_KIND = /^\*\.[a-z][a-z0-9_]*$/;

export function fn_inputKindWildcard(p_kind: string): boolean {
    return RE_INPUT_ACTION_KIND.test(p_kind);
}

/**
 * The `with` param names that address a named resource on the unit —
 * a gpio pin, a sound clip file, a camera channel — vs free values like
 * a say text. Mirrors RESOURCE_PARAMS in requirements/requirements.ts
 * (kept local: the requirements module imports the validator, so the
 * vocabulary cannot live there).
 */
export const INPUT_RESOURCE_PARAMS: ReadonlySet<string> = new Set([
    'pin', 'file', 'clip', 'device', 'cam', 'camera', 'resource', 'channel',
]);

/**
 * Keys whose subtree may carry free prose — a '$input.' marker inside
 * op.comment / input.why strings is documentation, not a misplaced ref.
 * `with` params are never prose: a marker on a non-resource `with` key
 * (say text, a count) is a misplaced ref the caller flags.
 */
const INPUT_PROSE_KEYS: ReadonlySet<string> = new Set(['comment', 'why']);

export function fn_isInputRef(p_v: unknown): p_v is string {
    return typeof p_v === 'string' && RE_INPUT_REF.test(p_v);
}

/** '$input.<name>' -> '<name>' (caller checked fn_isInputRef). */
export function fn_inputRefName(p_v: string): string {
    return p_v.substring('$input.'.length);
}

/**
 * One collected '$input.' sighting: `ref` when the whole value is a
 * well-formed reference, `malformed` when the marker appears inside a
 * larger/ill-formed string.
 */
export interface InputRefSite {
    path: string;
    /** input name when well-formed. */
    name?: string;
    malformed: boolean;
}

/**
 * Walk the doc and collect every string that mentions the '$input.'
 * marker, skipping prose leaves (comment/why/text/…). The caller
 * classifies each site (legal `with` slot vs misplaced/malformed).
 */
export function fn_scanInputRefs(p_v: unknown, p_path: string, p_out: InputRefSite[]): void {
    if (typeof p_v === 'string') {
        if (RE_INPUT_REF.test(p_v)) {
            p_out.push({ path: p_path, name: fn_inputRefName(p_v), malformed: false });
        } else if (p_v.includes('$input.')) {
            p_out.push({ path: p_path, malformed: true });
        }
        return;
    }
    if (Array.isArray(p_v)) {
        for (let i = 0; i < p_v.length; ++i) {
            fn_scanInputRefs(p_v[i], `${p_path}[${i}]`, p_out);
        }
        return;
    }
    if (p_v !== null && typeof p_v === 'object') {
        for (const [k, val] of Object.entries(p_v as Record<string, unknown>)) {
            if (INPUT_PROSE_KEYS.has(k)) continue;
            fn_scanInputRefs(val, p_path === '' ? k : `${p_path}.${k}`, p_out);
        }
    }
}

/**
 * Is `p_path` a legal '$input.' slot? /1: a direct `<…>.with.<key>`
 * leaf on an action — steps[].with (do step), steps[].actions[].with,
 * steps[].lane_actions.{start,end}[].with, each_point.actions[].with,
 * on_exit[].with — whose key addresses a unit resource
 * (INPUT_RESOURCE_PARAMS).
 */
const RE_WITH_SLOT = /^missions\.[^.]+\.[^.]+\.(?:steps\[\d+\](?:\.actions\[\d+\]|\.lane_actions\.(?:start|end)\[\d+\])?|each_point\.actions\[\d+\]|on_exit\[\d+\])\.with\.([A-Za-z_][A-Za-z0-9_]*)$/;

export function fn_inputSlot(p_path: string): boolean {
    const m = RE_WITH_SLOT.exec(p_path);
    return m !== null && INPUT_RESOURCE_PARAMS.has(m[1]);
}

/**
 * MP-0419 (D-0031) — is `p_path` an action `do` leaf? The same action
 * positions fn_inputSlot covers, on the `do` member itself:
 * steps[].do, steps[].actions[].do, lane_actions.{start,end}[].do,
 * each_point.actions[].do, on_exit[].do. A ref here names an output
 * role — its input must carry the '*.<class>' kind.
 */
const RE_DO_SLOT = /^missions\.[^.]+\.[^.]+\.(?:steps\[\d+\](?:\.actions\[\d+\]|\.lane_actions\.(?:start|end)\[\d+\])?|each_point\.actions\[\d+\]|on_exit\[\d+\])\.do$/;

export function fn_inputDoSlot(p_path: string): boolean {
    return RE_DO_SLOT.test(p_path);
}

/**
 * The candidate resource keys a unit offers for an input kind
 * '<ns>.<resource-class>' — keys of the advert's PF-02 `resources` map
 * whose class matches, sorted. undefined when the unit does not
 * advertise the namespace or the advert carries no resources map
 * (nothing to check a value against — caller skips the class check).
 *
 * MP-0419 (D-0031): a wildcard kind '*.<class>' scans EVERY advertised
 * namespace and returns qualified '<ns>.<key>' pairs (the picker's
 * output-role list) — empty list when the unit carries no advert with
 * a resources map, so the deploy gate can still flag a bad pick.
 */
export function fn_inputCandidates(p_caps: CapCapsMap | undefined, p_kind: string): string[] | undefined {
    const cls = p_kind.substring(p_kind.indexOf('.') + 1);
    if (fn_inputKindWildcard(p_kind)) {
        const out: string[] = [];
        for (const [ns, e] of Object.entries(p_caps ?? {})) {
            if (e === null || (e as CapBridgeEntry).src === 'bridge') continue;
            const res = (e as CapReportEntry).advert?.resources;
            if (res === undefined || res === null) continue;
            for (const key of Object.keys(res)) {
                if (res[key] === cls) out.push(`${ns}.${key}`);
            }
        }
        return out.sort();
    }
    const m = RE_INPUT_KIND.exec(p_kind);
    if (m === null) return undefined;
    const ns = p_kind.split('.')[0];
    const clsConcrete = p_kind.substring(ns.length + 1);
    const e = p_caps?.[ns];
    if (e === undefined || e === null || (e as CapBridgeEntry).src === 'bridge') return undefined;
    const res = (e as CapReportEntry).advert?.resources;
    if (res === undefined || res === null) return undefined;
    return Object.keys(res).filter((k) => res[k] === clsConcrete).sort();
}
