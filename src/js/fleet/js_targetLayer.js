/**
 * P4A-08 — js_targetLayer: the world-model target layer on the 2D map.
 *
 * Repaints on EE_worldModelChanged: one Leaflet circle per target
 * (radius = unc_m, colour by state — candidate yellow, confirmed red,
 * dismissed grey, served green) plus a centre dot that carries the
 * class/confidence label and opens the target popup on click.
 *
 * Leaflet is only up in the 2D map mode; while the 3D map owns the view
 * the store still tracks the table — the layer re-syncs when the 2D map
 * comes back (EE_mapViewChanged).
 */

import L from 'leaflet';

import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_worldModel } from './js_worldModel.js';
import { mapPopupService } from '../services/map/mapPopupService.js';

const WM_TARGET_COLORS = {
    candidate: '#FFD700',   // yellow
    confirmed: '#FF3333',   // red
    dismissed: '#888888',   // grey
    served:    '#2ECC71',   // green (P4B-08)
};
const WM_TARGET_COLOR_DEFAULT = '#FFD700';


class CWorldTargetLayer {

    constructor() {
        this.m_marks = new Map();    // tid -> {circle: L.circle, dot: L.circleMarker}
        this.m_run = null;
        this.m_subscribed = false;
    }

    /** one-time wiring (call from app init; safe to call again) */
    fn_init() {
        if (this.m_subscribed === true) return;
        this.m_subscribed = true;
        js_eventEmitter.fn_subscribe(js_event.EE_worldModelChanged, this,
            (_me, p_data) => this.fn_onChanged(p_data));
        // the map re-inits on a 2D/3D switch - rebuild the marks
        js_eventEmitter.fn_subscribe(js_event.EE_mapViewChanged, this,
            () => this.fn_redraw());
    }

    fn_onChanged(p_data) {
        if (p_data !== null && p_data !== undefined && typeof p_data.run === 'string') {
            this.m_run = p_data.run;
        }
        this.fn_redraw();
    }

    /** drop every mark and redraw the active run's table */
    fn_redraw() {
        const map = js_leafletmap.m_Map;
        if (map === null || map === undefined) {
            this.fn_clearMarks(null);   // layers die with the map anyway
            return;
        }
        const targets = js_worldModel.fn_targets(this.m_run ?? undefined);
        const keep = new Set();
        for (const t of targets) {
            keep.add(t.tid);
            this.fn_upsert(map, t);
        }
        this.fn_clearMarks(keep);
    }

    fn_upsert(p_map, p_t) {
        const color = WM_TARGET_COLORS[p_t.st] ?? WM_TARGET_COLOR_DEFAULT;
        const label = `${p_t.cls} ${(p_t.conf * 100).toFixed(0)}%`;
        let mark = this.m_marks.get(p_t.tid);
        if (mark === undefined) {
            const circle = L.circle([p_t.pos[0], p_t.pos[1]], {
                radius: Math.max(1, p_t.unc_m),
                color: color,
                weight: 1,
                fill: true,
                fillColor: color,
                fillOpacity: 0.18,
                opacity: 0.9,
            }).addTo(p_map);
            const dot = L.circleMarker([p_t.pos[0], p_t.pos[1]], {
                radius: 5,
                color: color,
                weight: 2,
                fill: true,
                fillColor: color,
                fillOpacity: 0.9,
            }).addTo(p_map);
            dot.bindTooltip(label, { permanent: true, direction: 'top',
                                     className: 'wm-target-label' });
            const tid = p_t.tid;
            dot.on('click', () => {
                mapPopupService.fn_openPopup('target',
                    { p_run: this.m_run, p_tid: tid },
                    p_t.pos[0], p_t.pos[1], { ignoreMouseOut: true });
            });
            this.m_marks.set(p_t.tid, { circle, dot });
            return;
        }
        mark.circle.setLatLng([p_t.pos[0], p_t.pos[1]]);
        mark.circle.setRadius(Math.max(1, p_t.unc_m));
        mark.circle.setStyle({ color: color, fillColor: color });
        mark.dot.setLatLng([p_t.pos[0], p_t.pos[1]]);
        mark.dot.setStyle({ color: color, fillColor: color });
        mark.dot.setTooltipContent(label);
    }

    fn_clearMarks(p_keep) {
        for (const [tid, mark] of this.m_marks) {
            if (p_keep !== null && p_keep.has(tid)) continue;
            try { mark.circle.remove(); } catch (e) { /* map may be gone */ }
            try { mark.dot.remove(); } catch (e) { /* map may be gone */ }
            this.m_marks.delete(tid);
        }
    }
}

export const js_targetLayer = new CWorldTargetLayer();
