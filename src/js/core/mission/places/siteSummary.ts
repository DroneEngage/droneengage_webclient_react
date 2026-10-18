/**
 * MP-0301 (AIM-A3b) — the coordinate-free LLM summary of a site.
 *
 * fn_siteSummary turns a parsed de.site/1 site into the deterministic
 * JSON an LLM (or a human checking AI work) sees INSTEAD of geometry:
 * per place — name/type/hint plus the dimensions that matter
 * (area_m2 / perimeter_m / length_m / radius_m / vertex count), then
 * pairwise centroid distances and the overall site span in metres.
 * No latitude, longitude or projected coordinate ever appears — the
 * numbers are sizes and distances only.
 *
 * All metrics are computed with geoCore (fn_areaM2 / fn_centroid /
 * fn_dist / fn_spanM over an ENU projection) and rounded to the 0.01 m
 * grid so the output is byte-stable. DOM-free, Node-runnable.
 */

import {
    fn_areaM2, fn_centroid, fn_dist, fn_project, fn_roundM, fn_spanM,
    type LatLng,
} from '../geo/geoCore';
import type { Site, SitePlace } from './siteFile';

/* ------------------------------------------------------------------ *
 *  Types                                                              *
 * ------------------------------------------------------------------ */

/** One place in the summary — dimensions appear per type, never coords. */
export interface SiteSummaryPlace {
    name: string;
    type: SitePlace['type'];
    hint?: SitePlace['hint'];
    /** polygon & circle only. */
    area_m2?: number;
    /** circle only. */
    radius_m?: number;
    /** polygon only (closed ring). */
    perimeter_m?: number;
    /** polyline & route only (open path). */
    length_m?: number;
    /** polygon/polyline/route vertex count. */
    points?: number;
}

/** The whole-site summary — the object serialized for the LLM. */
export interface SiteSummary {
    site?: string;
    places: SiteSummaryPlace[];
    /** pairwise centroid distances, "a->b" with names in sorted order. */
    distances_m: Record<string, number>;
    /** max vertex-to-vertex distance across the whole site, metres. */
    span_m: number;
}

/* ------------------------------------------------------------------ *
 *  Geometry -> representative point / metrics                         *
 * ------------------------------------------------------------------ */

/** Vertices a place contributes (point → [pos], circle → [center]). */
function fn_placeLls(p: SitePlace): LatLng[] {
    switch (p.type) {
        case 'point':
            return p.pos ? [[p.pos[0], p.pos[1]]] : [];
        case 'circle':
            return p.center ? [p.center] : [];
        default:
            return (p.points ?? []) as LatLng[];
    }
}

/** The point pairwise distances are measured between. */
function fn_placeCentroid(p: SitePlace): LatLng | null {
    const lls = fn_placeLls(p);
    if (lls.length === 0) return null;
    if (p.type === 'polygon') return fn_centroid(lls);
    // point/circle → their single vertex; open paths → vertex mean
    // (a polyline is not a ring, so the polygon centroid would skew).
    let lat = 0; let lng = 0;
    for (const ll of lls) { lat += ll[0]; lng += ll[1]; }
    return [lat / lls.length, lng / lls.length];
}

/** Sum of fn_dist over consecutive vertices; close=false for open paths. */
function fn_pathLenM(pts: LatLng[], p_closed: boolean): number {
    let d = 0;
    for (let i = 1; i < pts.length; ++i) d += fn_dist(pts[i - 1], pts[i]);
    if (p_closed && pts.length > 2) d += fn_dist(pts[pts.length - 1], pts[0]);
    return d;
}

/* ------------------------------------------------------------------ *
 *  Summary                                                            *
 * ------------------------------------------------------------------ */

/**
 * Build the coordinate-free summary. Places without geometry (an
 * unbound declaration) are listed with name/type/hint only and are
 * excluded from distances and span.
 */
export function fn_siteSummary(p_site: Site): SiteSummary {
    const places: SiteSummaryPlace[] = [];
    const centroids = new Map<string, LatLng>();
    const allLls: LatLng[] = [];

    for (const name of Object.keys(p_site.places).sort()) {
        const p = p_site.places[name];
        const out: SiteSummaryPlace = { name, type: p.type };
        if (p.hint !== undefined) out.hint = p.hint;
        const lls = fn_placeLls(p);
        switch (p.type) {
            case 'circle':
                if (p.center && p.radius_m !== undefined) {
                    out.radius_m = fn_roundM(p.radius_m);
                    out.area_m2 = fn_roundM(Math.PI * p.radius_m * p.radius_m);
                }
                break;
            case 'polygon':
                if (lls.length >= 3) {
                    out.area_m2 = fn_roundM(fn_areaM2(lls));
                    out.perimeter_m = fn_roundM(fn_pathLenM(lls, true));
                    out.points = lls.length;
                }
                break;
            case 'polyline':
            case 'route':
                if (lls.length >= 2) {
                    out.length_m = fn_roundM(fn_pathLenM(lls, false));
                    out.points = lls.length;
                }
                break;
            default:
                break;
        }
        places.push(out);
        const c = fn_placeCentroid(p);
        if (c) {
            centroids.set(name, c);
            allLls.push(...lls);
        }
    }

    const names = [...centroids.keys()].sort();
    const distances_m: Record<string, number> = {};
    for (let i = 0; i < names.length; ++i) {
        for (let j = i + 1; j < names.length; ++j) {
            distances_m[`${names[i]}->${names[j]}`] =
                fn_roundM(fn_dist(centroids.get(names[i]) as LatLng,
                                  centroids.get(names[j]) as LatLng));
        }
    }

    let span_m = 0;
    if (allLls.length > 1) {
        // one shared ENU frame at the site's vertex mean so span is
        // projection-consistent across places spread over the site.
        const ref = fn_placeCentroid({ type: 'polyline', points: allLls as [number, number][] }) as LatLng;
        const proj = fn_project(ref);
        span_m = fn_roundM(fn_spanM(allLls.map((ll) => proj.toEnu(ll))));
    }

    const summary: SiteSummary = { places, distances_m, span_m };
    if (p_site.site !== undefined) summary.site = p_site.site;
    return summary;
}
