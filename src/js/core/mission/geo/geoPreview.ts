/**
 * TASK-P4B-03 — dev preview helper: draws generated mission items on the
 * Leaflet map from the browser console (P4B-04 previews reuse it).
 *
 * Exposed as window.__geoPreview (same pattern as __tileCache):
 *
 *   __geoPreview.fn_generate('lawnmower',
 *       {area: [[31.0, 35.0], [31.0, 35.01], [31.01, 35.01], [31.01, 35.0]],
 *        spacing: 30, alt: 50})
 *   __geoPreview.fn_generate('orbit', {center: [31, 35], r: 60, turns: 3, alt: 40})
 *   __geoPreview.fn_generate('sector_split', {region: [[…]], k: 4, method: 'grid'})
 *   __geoPreview.fn_draw(result)      // draw a GenResult again
 *   __geoPreview.fn_clear()
 *
 * fn_generate runs the generator and draws: the item track (polyline
 * through the fixed positions; 'here' items are marked at the map's
 * current centre), one labelled marker per item, and each sector's
 * polygon + centroid. Each draw replaces the previous preview.
 */

// leaflet is untyped here (no @types/leaflet — see leaflet.d.ts);
// the helper only uses a thin surface (polyline/polygon/circleMarker).
import L from 'leaflet';
import { js_leafletmap } from '../../../maps/js_leafletmap.js';
import { fn_generate, type GenParams, type GenResult } from './generators';
import type { LatLng } from './geoCore';

type LeafletLayer = { remove(): unknown };

let g_previewLayers: LeafletLayer[] = [];

function fn_leafletMap(): any {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (js_leafletmap as any).m_Map ?? null;
}

/** remove every layer the last preview drew. */
export function fn_geoPreviewClear(): void {
    for (const layer of g_previewLayers) layer.remove();
    g_previewLayers = [];
}

function fn_addLayer(map: any, layer: LeafletLayer): void {
    (layer as any).addTo(map);
    g_previewLayers.push(layer);
}

/**
 * Draw a GenResult on the map: sector polygons (dashed) + centroids,
 * then the item track and per-item markers labelled with `tag`.
 * 'here' items sit at the map's current centre.
 */
export function fn_geoPreviewDraw(p_result: GenResult): number {
    const map = fn_leafletMap();
    fn_geoPreviewClear();
    if (map === null || p_result === null || p_result === undefined) return 0;

    for (const sector of p_result.sectors ?? []) {
        fn_addLayer(map, L.polygon(sector.poly, {
            color: '#ff9800', weight: 2, dashArray: '6 6', fillOpacity: 0.08,
            pmIgnore: true, interactive: false,
        }).bindTooltip(`sector ${sector.index} · ${sector.area_m2} m²`));
        fn_addLayer(map, L.circleMarker(sector.centroid, {
            radius: 4, color: '#ff9800', fillOpacity: 1,
            pmIgnore: true, interactive: false,
        }));
    }

    const items = p_result.items ?? [];
    const track: LatLng[] = [];
    items.forEach((item, i) => {
        const here = item.pos === 'here';
        const pos: LatLng = here ? [map.getCenter().lat, map.getCenter().lng] : item.pos as LatLng;
        if (!here) track.push(pos);
        fn_addLayer(map, L.circleMarker(pos, {
            radius: i === 0 ? 7 : 4,
            color: here ? '#e040fb' : (i === 0 ? '#00e676' : '#ffc107'),
            fillOpacity: 1, weight: 2, pmIgnore: true, interactive: false,
        }).bindTooltip(`${i}: ${item.k} ${item.tag} @${item.alt}m${here ? ' (here)' : ''}`));
    });
    if (track.length > 1) {
        fn_addLayer(map, L.polyline(track, {
            color: '#ffc107', weight: 3, opacity: 0.9, dashArray: '4 6',
            pmIgnore: true, interactive: false,
        }));
    }
    return g_previewLayers.length;
}

/** run a generator and draw its result; throws the generator's Error. */
export function fn_geoPreviewGenerate(p_type: string, p_params: GenParams): GenResult {
    const result = fn_generate(p_type, p_params);
    fn_geoPreviewDraw(result);
    return result;
}

export const js_geoPreview = Object.freeze({
    fn_generate: fn_geoPreviewGenerate,
    fn_draw: fn_geoPreviewDraw,
    fn_clear: fn_geoPreviewClear,
});

// expose for the browser console, e.g. window.__geoPreview.fn_generate(...)
if (typeof window !== 'undefined') {
    (window as any).__geoPreview = js_geoPreview;
}
