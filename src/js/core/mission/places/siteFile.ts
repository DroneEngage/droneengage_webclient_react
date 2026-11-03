/**
 * MP-0300 (AIM-A3a) — the de.site/1 site file codec.
 *
 * A site file carries the GEOMETRY behind named places: the operation
 * declares the names it needs, the site file (or the places panel)
 * supplies the coordinates. Envelope mirrors de.operation/2:
 *
 *   { fileType:"de_site", schema:"de.site/1", site?, places:{name→place} }
 *
 * place = {type, hint?, geometry} — geometry is REQUIRED here (unlike an
 * op.places declaration, which may sit unbound). fn_serializeSite emits
 * deterministic pretty JSON (fixed key order, lat/lng on the 1e-7 grid,
 * metres on the 0.01 grid); fn_parseSite accepts a JSON string or an
 * already-parsed object and reports errors/warnings in the validator's
 * {path, message} shape.
 *
 * DOM-free, Node-runnable.
 */

import schemaJson from '../operation.v2.schema.json';
import type { ValidationError } from '../validate';
import { fn_makeDiag } from '../errors';
import { fn_roundDeg, fn_roundM } from '../geo/geoCore';
import type { PlaceHint, PlaceKind, Pos } from '../types';
import { RETIRED_PLACE_HINT } from './places';

/** File envelope — the literal markers a site file opens with. */
export const SITE_FILE_TYPE = 'de_site';
export const SITE_SCHEMA_ID = 'de.site/1';

/* ------------------------------------------------------------------ *
 *  Schema-sourced vocabularies (same discipline as validate.ts, R8)    *
 * ------------------------------------------------------------------ */

const DEFS = schemaJson.$defs as Record<string, { enum?: string[]; pattern?: string }>;

const PLACE_KINDS = new Set<string>(DEFS.placeKind.enum as string[]);
const PLACE_HINTS = new Set<string>(DEFS.placeHint.enum as string[]);
const RE_PLACE_NAME = new RegExp(DEFS.stepId.pattern as string);

/** Keys a site-file place entry may carry (op-only keys are dropped). */
const SITE_PLACE_KEYS = new Set(['type', 'hint', 'pos', 'center', 'radius_m', 'points']);
const SITE_ROOT_KEYS = new Set(['fileType', 'schema', 'site', 'places']);

/* ------------------------------------------------------------------ *
 *  Types                                                              *
 * ------------------------------------------------------------------ */

/**
 * One site-file place entry — a Place declaration's site-side shape
 * (a bound `Place` is assignable: placeholder/bound_hash never emit).
 */
export interface SitePlace {
    type: PlaceKind;
    hint?: PlaceHint;
    /** point only. */
    pos?: Pos;
    /** circle only. */
    center?: [number, number];
    /** circle only, metres > 0. */
    radius_m?: number;
    /** polygon/polyline/route only. */
    points?: [number, number][];
}

/** A parsed site: the named-geometry map + an optional site id. */
export interface Site {
    site?: string;
    places: Record<string, SitePlace>;
}

/** Parse result — same {errors, warnings} contract as the importer. */
export interface SiteFileResult {
    ok: boolean;
    site?: Site;
    errors: ValidationError[];
    warnings: ValidationError[];
}

/* ------------------------------------------------------------------ *
 *  Serialize                                                          *
 * ------------------------------------------------------------------ */

function fn_roundPt(pt: number[]): number[] {
    return pt.map((v, i) => (i < 2 ? fn_roundDeg(v) : fn_roundM(v)));
}

/** One place entry in emitted key order (type, hint, geometry). */
function fn_sitePlaceJson(p: SitePlace): Record<string, unknown> {
    const out: Record<string, unknown> = { type: p.type };
    if (p.hint !== undefined) out.hint = p.hint;
    if (p.pos !== undefined) out.pos = fn_roundPt(p.pos);
    if (p.center !== undefined) out.center = fn_roundPt(p.center);
    if (p.radius_m !== undefined) out.radius_m = fn_roundM(p.radius_m);
    if (p.points !== undefined) out.points = p.points.map(fn_roundPt);
    return out;
}

/**
 * Serialize a site to its de.site/1 text form — deterministic: fixed
 * key order, 1e-7 deg / 0.01 m rounding, two-space indent, trailing
 * newline. Place names are emitted sorted so the same site always
 * produces the same bytes.
 */
export function fn_serializeSite(p_site: Site): string {
    const doc: Record<string, unknown> = {
        fileType: SITE_FILE_TYPE,
        schema: SITE_SCHEMA_ID,
    };
    if (p_site.site !== undefined) doc.site = p_site.site;
    const places: Record<string, unknown> = {};
    for (const name of Object.keys(p_site.places).sort()) {
        places[name] = fn_sitePlaceJson(p_site.places[name]);
    }
    doc.places = places;
    return `${JSON.stringify(doc, null, 2)}\n`;
}

/* ------------------------------------------------------------------ *
 *  Parse                                                              *
 * ------------------------------------------------------------------ */

function fn_isObj(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fn_isNum(v: unknown): v is number {
    return typeof v === 'number' && isFinite(v);
}

/** [lat,lng] or [lat,lng,alt] in range — no emission. */
function fn_isPos(v: unknown): boolean {
    return Array.isArray(v) && (v.length === 2 || v.length === 3)
        && fn_isNum(v[0]) && v[0] >= -90 && v[0] <= 90
        && fn_isNum(v[1]) && v[1] >= -180 && v[1] <= 180
        && (v.length === 2 || fn_isNum(v[2]));
}

function fn_isLatLng(v: unknown): boolean {
    return Array.isArray(v) && v.length === 2
        && fn_isNum(v[0]) && v[0] >= -90 && v[0] <= 90
        && fn_isNum(v[1]) && v[1] >= -180 && v[1] <= 180;
}

/**
 * Parse a site file (JSON text or an already-parsed value) into a Site.
 * Errors are blocking; warnings cover unknown keys (forward-compat) —
 * the same split the operation validator uses.
 */
export function fn_parseSite(p_input: unknown): SiteFileResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];
    const err = fn_makeDiag(errors);
    const warn = fn_makeDiag(warnings);

    let doc: unknown = p_input;
    if (typeof p_input === 'string') {
        try {
            doc = JSON.parse(p_input);
        } catch (e) {
            err('', `site file is not valid JSON — ${(e as Error).message}`);
            return { ok: false, errors, warnings };
        }
    }
    if (!fn_isObj(doc)) {
        err('', 'site file must be a JSON object');
        return { ok: false, errors, warnings };
    }
    if (doc.fileType !== SITE_FILE_TYPE) {
        err('fileType', `fileType must be "${SITE_FILE_TYPE}"`);
    }
    if (doc.schema !== SITE_SCHEMA_ID) {
        err('schema', `schema must be "${SITE_SCHEMA_ID}"`);
    }
    for (const k of Object.keys(doc)) {
        if (!SITE_ROOT_KEYS.has(k)) {
            warn(k, `unknown key '${k}' — ignored (forward compatibility)`);
        }
    }
    if (doc.site !== undefined && (typeof doc.site !== 'string' || doc.site.length === 0)) {
        err('site', 'site must be a non-empty string when present');
    }

    const places: Record<string, SitePlace> = {};
    if (!fn_isObj(doc.places)) {
        err('places', 'places must be an object {name: place}');
    } else {
        for (const name of Object.keys(doc.places)) {
            const ppath = `places.${name}`;
            if (!RE_PLACE_NAME.test(name)) {
                err(ppath, `place name '${name}' must match ${RE_PLACE_NAME.source}`);
            }
            const raw = doc.places[name];
            if (!fn_isObj(raw)) {
                err(ppath, 'a site place must be an object {type, hint?, geometry}');
                continue;
            }
            for (const k of Object.keys(raw)) {
                if (!SITE_PLACE_KEYS.has(k)) {
                    warn(`${ppath}.${k}`, `unknown key '${k}' — ignored (forward compatibility)`);
                }
            }
            if (typeof raw.type !== 'string' || !PLACE_KINDS.has(raw.type)) {
                err(`${ppath}.type`, `place type must be one of ${[...PLACE_KINDS].join('|')}`);
                continue;
            }
            const type = raw.type as PlaceKind;
            const place: SitePlace = { type };
            if (raw.hint !== undefined) {
                if (typeof raw.hint !== 'string' || !PLACE_HINTS.has(raw.hint)) {
                    err(`${ppath}.hint`, `place hint must be one of ${[...PLACE_HINTS].join('|')}`);
                } else if (raw.hint !== RETIRED_PLACE_HINT) {
                    place.hint = raw.hint as PlaceHint;
                }
            }
            // geometry is REQUIRED on a site place — a site file is the
            // source of bound coordinates.
            switch (type) {
                case 'point':
                    if (!fn_isPos(raw.pos)) {
                        err(`${ppath}.pos`, 'a point place requires pos [lat,lng(,alt)] in range');
                    } else {
                        place.pos = raw.pos as Pos;
                    }
                    break;
                case 'circle':
                    if (!fn_isLatLng(raw.center)) {
                        err(`${ppath}.center`, 'a circle place requires center [lat,lng] in range');
                    } else {
                        place.center = raw.center as [number, number];
                    }
                    if (!fn_isNum(raw.radius_m) || raw.radius_m <= 0) {
                        err(`${ppath}.radius_m`, 'a circle place requires radius_m > 0 (metres)');
                    } else {
                        place.radius_m = raw.radius_m;
                    }
                    break;
                default: {
                    const minPts = type === 'polygon' ? 3 : 2;
                    if (!Array.isArray(raw.points) || raw.points.length < minPts
                        || !raw.points.every(fn_isLatLng)) {
                        err(`${ppath}.points`, `a ${type} place requires points [[lat,lng],…] with >= ${minPts} in-range vertices`);
                    } else {
                        place.points = raw.points as [number, number][];
                    }
                    break;
                }
            }
            places[name] = place;
        }
    }

    const site: Site = { places };
    if (typeof doc.site === 'string' && doc.site.length > 0) site.site = doc.site;
    return { ok: errors.length === 0, site, errors, warnings };
}
