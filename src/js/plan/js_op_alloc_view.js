/**
 * TASK-P4B-05 — draws the GCS coordinator's allocation assignments on
 * the map: each assigned sector polygon in the winner's colour with a
 * "<index> <party> · <alt>m" tooltip. Data comes from js_allocCoord's
 * mirrored sys.alloc.* traffic; redrawn on every EE_allocUpdated.
 * pmIgnore keeps the sectors out of the geoman editor and
 * non-interactive keeps clicks for the shapes underneath.
 *
 * TASK-P4B-06 — sector coverage: the sector's lawnmower lanes are
 * regenerated over the assigned polygon (same eval context the vehicle
 * uses) and drawn in the owner's colour - a lane reported done by
 * sys.alloc.progress/release is a solid line, a remaining one dashed.
 * The tooltip carries the % done plus 'orphan' and 'takeover' markers.
 */
import L from 'leaflet';

import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_allocCoord } from '../fleet/js_allocCoord.js';

const C_RETRY_MAX = 40;   // ~32 s of 800 ms retries while the page's map inits
const C_RETRY_MS = 800;
const C_TOOLTIP_OPTS = {
    sticky: true, permanent: true, opacity: 0.5,
    className: 'bg-transparent fence_tooltip border-0 fs-6 txt-theme-aware',
};

/** stable per-party colour: hue from the party id's characters. */
const fn_partyColor = (p_party) => {
    let h = 0;
    const s = String(p_party ?? '');
    for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 360;
    return `hsl(${h}, 70%, 40%)`;
};

class COpAllocView {
    constructor() {
        this.m_layers = [];
        this.m_retryTimer = null;
        this.m_retries = 0;
        js_eventEmitter.fn_subscribe(js_event.EE_allocUpdated, this, () => this.fn_refresh());
    }

    fn_clear() {
        for (const c_layer of this.m_layers) {
            try { c_layer.remove(); } catch (e) { /* layer of a stale map */ }
        }
        this.m_layers = [];
    }

    fn_addLayer(c_layer) {
        c_layer.m_opAlloc = true;
        js_leafletmap.fn_showItem(c_layer);
        this.m_layers.push(c_layer);
    }

    /** one lane's a-b polyline: solid when reported done, dashed otherwise. */
    fn_drawLane(p_a, p_b, p_color, p_done) {
        const c_layer = L.polyline(
            [{ lat: p_a[0], lng: p_a[1] }, { lat: p_b[0], lng: p_b[1] }], {
            color: p_color,
            opacity: p_done === true ? 0.85 : 0.55,
            weight: p_done === true ? 3 : 2,
            dashArray: p_done === true ? null : '6 6',
            pmIgnore: true, interactive: false,
        });
        this.fn_addLayer(c_layer);
    }

    /** the sector's lanes (lawnmower gen); skipped silently when the
     *  template/gen data cannot be replayed on the GCS. */
    fn_drawSectorLanes(p_aid, p_sector, p_cov) {
        const r = js_allocCoord.fn_sectorLanes(p_aid, p_sector.index);
        if (r.ok !== true || !Array.isArray(r.items)) return;
        const done = new Set(Array.isArray(p_cov?.done) ? p_cov.done : []);
        const color = fn_partyColor(p_cov?.claimed_by ?? p_cov?.owner ?? p_sector.party);
        const lanes = {};
        for (const it of r.items) {
            const m = /^(lane\d+)_([ab])$/.exec(typeof it?.tag === 'string' ? it.tag : '');
            if (m === null || !Array.isArray(it.pos)) continue;
            (lanes[m[1]] ??= {})[m[2]] = it.pos;
        }
        for (const [lane, ends] of Object.entries(lanes)) {
            if (ends.a === undefined || ends.b === undefined) continue;
            this.fn_drawLane(ends.a, ends.b, color, done.has(lane));
        }
    }

    fn_drawSector(p_aid, p_sector, p_cov) {
        if (js_leafletmap.m_Map === null || js_leafletmap.m_Map === undefined) return;
        const pts = (Array.isArray(p_sector.poly) ? p_sector.poly : [])
            .map((p) => ({ lat: p[0], lng: p[1] }));
        if (pts.length < 3) return;
        const party = p_cov?.claimed_by ?? p_cov?.owner ?? p_sector.party;
        const c_color = fn_partyColor(party);
        const c_layer = L.polygon(pts, {
            color: c_color, fillColor: c_color,
            opacity: 0.9, weight: 2, dashArray: '4 4',
            fill: true, fillOpacity: 0.10,
            pmIgnore: true, interactive: false,
        });
        const alt = (typeof p_sector.layer_alt === 'number')
            ? ` · ${p_sector.layer_alt}m` : '';
        const pct = (typeof p_cov?.pct === 'number') ? ` · ${p_cov.pct}%` : '';
        const orphan = (p_cov?.orphan === true)
            ? ` · orphan${p_cov.orphan_reason === 'lost' ? ' (lost)' : ''}` : '';
        const takeover = (p_cov?.takeover !== null && p_cov?.takeover !== undefined)
            ? ` → ${p_cov.takeover.by}` : '';
        c_layer.bindTooltip(`#${p_sector.index} ${party}${alt}${pct}${orphan}${takeover}`,
            C_TOOLTIP_OPTS);
        this.fn_addLayer(c_layer);
        this.fn_drawSectorLanes(p_aid, p_sector, p_cov);
    }

    fn_refresh() {
        this.fn_clear();
        if (this.m_retryTimer !== null) {
            clearTimeout(this.m_retryTimer);
            this.m_retryTimer = null;
        }
        const c_allocs = js_allocCoord.fn_allocations();
        const c_sectors = [];
        for (const a of c_allocs) {
            const sectors = a.assign?.sectors;
            if (!Array.isArray(sectors)) continue;
            const cov = {};
            for (const s of (Array.isArray(a.sectors) ? a.sectors : [])) {
                cov[s.index] = s;
            }
            for (const s of sectors) c_sectors.push({ aid: a.aid, sector: s, cov: cov[s.index] });
        }
        if (c_sectors.length === 0) {
            this.m_retries = 0;
            return;
        }
        if (js_leafletmap.m_isMapInit !== true) {
            if (this.m_retries < C_RETRY_MAX) {
                this.m_retries += 1;
                this.m_retryTimer = setTimeout(() => {
                    this.m_retryTimer = null;
                    this.fn_refresh();
                }, C_RETRY_MS);
            }
            return;
        }
        this.m_retries = 0;
        for (const s of c_sectors) this.fn_drawSector(s.aid, s.sector, s.cov);
    }
}

export const js_opAllocView = new COpAllocView();
