/**
 * TASK-P4F-06 — draws the selected authorize card's launch envelope on
 * the map (and the unit's position when the roster knows one).
 *
 * The deploy store (js_opDeploy) owns WHICH card is previewed
 * (fn_launchPreview); this module owns the drawing. Same read-only
 * contract as the op fences: pmIgnore keeps the polygon out of the
 * geoman editor, non-interactive keeps clicks for shapes underneath.
 * Redrawn on EE_opDeployUpdated; stands down while the workspace Map
 * editor is active.
 */
import L from 'leaflet';

import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_opDeploy } from './js_opDeploy.js';
import { js_opMapEditor } from './js_op_map_editor.js';

const C_RETRY_MAX = 40;   // ~32 s of 800 ms retries while the page's map inits
const C_RETRY_MS = 800;
const C_TOOLTIP_OPTS = {
    sticky: true, permanent: true, opacity: 0.5,
    className: 'bg-transparent fence_tooltip border-0 fs-6 txt-theme-aware',
};
const C_ENVELOPE_COLOR = '#00BFFF';   // distinct from keep-in/out fences

class CLaunchEnvelopeView {
    constructor() {
        this.m_layers = [];
        this.m_retryTimer = null;
        this.m_retries = 0;
        js_eventEmitter.fn_subscribe(js_event.EE_opDeployUpdated, this, () => this.fn_refresh());
        js_eventEmitter.fn_subscribe(js_event.EE_opMapEditorChanged, this, () => this.fn_refresh());
    }

    fn_clear() {
        for (const c_layer of this.m_layers) {
            try { c_layer.remove(); } catch (e) { /* layer of a stale map */ }
        }
        this.m_layers = [];
    }

    fn_addLayer(p_layer) {
        if (js_leafletmap.m_Map === null || js_leafletmap.m_Map === undefined) return;
        p_layer.m_opFence = true;   // same "do not touch" marker as op fences
        js_leafletmap.fn_showItem(p_layer);
        this.m_layers.push(p_layer);
    }

    fn_refresh() {
        this.fn_clear();
        if (this.m_retryTimer !== null) {
            clearTimeout(this.m_retryTimer);
            this.m_retryTimer = null;
        }
        const c_view = js_opDeploy.fn_launchPreviewData();
        if (c_view === null || js_opMapEditor.fn_isActive() === true) {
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
        const c_pts = c_view.points.map((p) => ({ lat: p[0], lng: p[1] }));
        const c_poly = L.polygon(c_pts, {
            color: C_ENVELOPE_COLOR, fillColor: C_ENVELOPE_COLOR,
            opacity: 0.9, weight: 2, dashArray: '2 6',
            fill: true, fillOpacity: 0.08,
            pmIgnore: true, interactive: false,
        });
        c_poly.bindTooltip('launch:' + c_view.party, C_TOOLTIP_OPTS);
        this.fn_addLayer(c_poly);
        if (Array.isArray(c_view.unitPos)) {
            const c_dot = L.circleMarker({ lat: c_view.unitPos[0], lng: c_view.unitPos[1] }, {
                color: C_ENVELOPE_COLOR, radius: 6, weight: 2,
                pmIgnore: true, interactive: false,
            });
            this.fn_addLayer(c_dot);
        }
    }
}

export const js_launchEnvelopeView = new CLaunchEnvelopeView();
