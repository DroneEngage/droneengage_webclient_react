/**
 * Place links: a place is only a name and a geometry, and the things
 * that reference it give it behaviour. fn_placeUsage lists those links
 * per place (the panel's "used by" line, the delete check) and
 * fn_renamePlaceRefs repoints them for a rename.
 *
 * The link slots are the resolve pass's: missions (steps, gen.params,
 * allocate), fences[].place and op.area. Detached drafts can carry refs
 * too, so both take the draft bucket.
 *
 * DOM-free, Node-runnable.
 */

import { fn_isPlaceRef, fn_placeRefName } from './places';
import type { Operation } from '../types';

export type PlaceUse =
    | { kind: 'fence'; id: string; keep?: string }
    | { kind: 'area' }
    | { kind: 'step'; mission: string; what: string }
    | { kind: 'mission'; mission: string };

type Lib = Record<string, unknown>;

/** every place name a '@name' value inside p_v references. */
function fn_refNames(p_v: unknown, p_out: Set<string> = new Set()): Set<string> {
    if (fn_isPlaceRef(p_v)) {
        p_out.add(fn_placeRefName(p_v));
    } else if (Array.isArray(p_v)) {
        p_v.forEach((v) => fn_refNames(v, p_out));
    } else if (p_v !== null && typeof p_v === 'object') {
        Object.values(p_v).forEach((v) => fn_refNames(v, p_out));
    }
    return p_out;
}

/** a copy of p_v with every '@p_old' value replaced by '@p_new'. */
function fn_mapRefs<T>(p_v: T, p_old: string, p_new: string): T {
    if (p_v as unknown === `@${p_old}`) return `@${p_new}` as unknown as T;
    if (Array.isArray(p_v)) return p_v.map((v) => fn_mapRefs(v, p_old, p_new)) as unknown as T;
    if (p_v !== null && typeof p_v === 'object') {
        const c_out: Lib = {};
        for (const [k, v] of Object.entries(p_v)) c_out[k] = fn_mapRefs(v, p_old, p_new);
        return c_out as T;
    }
    return p_v;
}

/** {placeName: its links} — names nothing references are absent. */
export function fn_placeUsage(
    p_op: Operation | null,
    p_detached: Record<string, unknown> = {},
): Record<string, PlaceUse[]> {
    const c_out: Record<string, PlaceUse[]> = {};
    const fn_add = (p_name: string, p_use: PlaceUse) => {
        (c_out[p_name] ??= []).push(p_use);
    };
    const fn_mission = (p_id: string, p_mission: unknown) => {
        if (p_mission === null || typeof p_mission !== 'object') return;
        const { steps, ...c_rest } = p_mission as { steps?: unknown };
        if (Array.isArray(steps)) {
            for (const c_step of steps as Lib[]) {
                const c_what = String(c_step?.pattern ?? c_step?.id ?? '');
                fn_refNames(c_step).forEach((n) => fn_add(n, { kind: 'step', mission: p_id, what: c_what }));
            }
        }
        fn_refNames(c_rest).forEach((n) => fn_add(n, { kind: 'mission', mission: p_id }));
    };
    for (const c_f of (p_op?.fences ?? []) as unknown as Lib[]) {
        fn_refNames(c_f?.place).forEach((n) => fn_add(n, {
            kind: 'fence', id: String(c_f.id), keep: c_f.keep as string | undefined,
        }));
    }
    fn_refNames(p_op?.area).forEach((n) => fn_add(n, { kind: 'area' }));
    for (const c_lib of Object.values(p_op?.missions ?? {})) {
        for (const [c_id, c_m] of Object.entries(c_lib as Lib)) fn_mission(c_id, c_m);
    }
    for (const [c_id, c_m] of Object.entries(p_detached)) fn_mission(c_id, c_m);
    return c_out;
}

/** the op and drafts with place p_old re-keyed to p_new, links repointed. */
export function fn_renamePlaceRefs(
    p_op: Operation,
    p_detached: Record<string, unknown>,
    p_old: string,
    p_new: string,
): { op: Operation; detached: Record<string, unknown> } {
    const c_op = { ...p_op } as unknown as Lib;
    const c_places: Lib = {};
    for (const [k, v] of Object.entries(p_op.places ?? {})) c_places[k === p_old ? p_new : k] = v;
    c_op.places = c_places;
    for (const c_key of ['missions', 'fences', 'area']) {
        if (c_op[c_key] !== undefined) c_op[c_key] = fn_mapRefs(c_op[c_key], p_old, p_new);
    }
    return {
        op: c_op as unknown as Operation,
        detached: fn_mapRefs(p_detached, p_old, p_new),
    };
}
