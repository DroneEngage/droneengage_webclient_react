/**
 * TASK-P4A-12 — draws the loaded operation's fences (op.fences) on the
 * map. They wear the shared op-fence style (fn_opFencePathStyle: red
 * keep-out / green keep-in, solid hard / dashed soft, yellow while
 * keep/hard is undefined) and are tagged 'op:<id>', so they read as
 * operation fences, not editable shapes: pmIgnore keeps them out of the
 * geoman editor (and the v1 fence list) and non-interactive keeps clicks
 * for the shapes underneath. Redrawn on every EE_operationUpdated.
 */
import L from 'leaflet';

import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_operation } from './js_operation.js';
import { js_opMapEditor } from './js_op_map_editor.js';
import { fn_opFencePathStyle } from './js_op_fence.js';

const C_RETRY_MAX = 40;   // ~32 s of 800 ms retries while the page's map inits
const C_RETRY_MS = 800;
const C_TOOLTIP_OPTS = {
    sticky: true, permanent: true, opacity: 0.5,
    className: 'bg-transparent fence_tooltip border-0 fs-6 txt-theme-aware',
};

class COpFenceView {
    constructor() {
        this.m_layers = [];
        this.m_retryTimer = null;
        this.m_retries = 0;
        js_eventEmitter.fn_subscribe(js_event.EE_operationUpdated, this, () => this.fn_refresh());
        // the workspace Map editor takes the op fences while it is active;
        // it repaints us when it lets go.
        js_eventEmitter.fn_subscribe(js_event.EE_opMapEditorChanged, this, () => this.fn_refresh());
    }

    fn_clear() {
        for (const c_layer of this.m_layers) {
            try { c_layer.remove(); } catch (e) { /* layer of a stale map */ }
        }
        this.m_layers = [];
    }

    fn_addLayer(p_layer, p_fence) {
        if (js_leafletmap.m_Map === null || js_leafletmap.m_Map === undefined) return;
        p_layer.m_opFence = true;
        p_layer.bindTooltip('op:' + (p_fence.id ?? ''), C_TOOLTIP_OPTS);
        js_leafletmap.fn_showItem(p_layer);
        this.m_layers.push(p_layer);
    }

    fn_drawFence(p_fence) {
        const c_style = fn_opFencePathStyle(p_fence);
        const c_opts = {
            ...c_style, fillColor: c_style.color,
            opacity: 0.9,
            pmIgnore: true, interactive: false,
        };
        const fn_points = (p_pts) => (Array.isArray(p_pts) ? p_pts : [])
            .map((p) => ({ lat: p[0], lng: p[1] }));
        switch (p_fence.shape) {
            case 'polygon':
                this.fn_addLayer(L.polygon(fn_points(p_fence.points),
                    { ...c_opts, fill: true, fillOpacity: 0.12 }), p_fence);
                break;
            case 'circle':
                if (!Array.isArray(p_fence.center)) return;
                this.fn_addLayer(L.circle({ lat: p_fence.center[0], lng: p_fence.center[1] },
                    { ...c_opts, radius: p_fence.radius_m, fill: true, fillOpacity: 0.12 }), p_fence);
                break;
            case 'line':
                this.fn_addLayer(L.polyline(fn_points(p_fence.points), c_opts), p_fence);
                break;
            default:
                break;
        }
    }

    fn_refresh() {
        this.fn_clear();
        // TASK-P6-03 — while the workspace Map editor is active it owns the
        // editable fence layers; this view stays read-only and stands down.
        if (js_opMapEditor.fn_isActive() === true) {
            this.m_retries = 0;
            return;
        }
        if (this.m_retryTimer !== null) {
            clearTimeout(this.m_retryTimer);
            this.m_retryTimer = null;
        }
        const c_fences = js_operation.m_operation?.fences;
        if (!Array.isArray(c_fences) || c_fences.length === 0) {
            this.m_retries = 0;
            return;
        }
        if (js_leafletmap.m_isMapInit !== true) {
            // the page's map can init after the op loads - retry a bounded
            // number of times like EVT_andruavUnitGeoFenceUpdated does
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
        for (const c_fence of c_fences) {
            if (c_fence === null || typeof c_fence !== 'object') continue;
            // a classic shape still mirroring this fence already draws
            // it (card edits sync through m_opFenceId) — no dashed twin
            if (js_opMapEditor.fn_shapeBacksFence(js_operation.m_operation, c_fence.id) === true) continue;
            this.fn_drawFence(c_fence);
        }
    }
}

export const js_opFenceView = new COpFenceView();
