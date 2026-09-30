/***************************************************
 * Survey areas: turn a border shape into zigzag mission waypoints.
 *
 * Two entry points share one dialog (jsc_survey_dialog.jsx):
 *  - the "Survey" map button draws a dedicated survey border. It is NOT a
 *    fence: it is kept out of the fence list/export, stays on the map dashed
 *    so it can be clicked to re-open its parameters, and re-generates its
 *    waypoints when its vertices are edited.
 *  - a fence polygon/rectangle/circle can be used as the border from the
 *    fence editor ("Zigzag Waypoints" button); the fence stays a fence.
 *
 * Generated waypoints are ordinary mission items of the current plan. The
 * border remembers which markers it produced so re-generating replaces them
 * in place (same position in the mission) instead of appending duplicates.
 *****************************************************/

import L from 'leaflet';

import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_mapmission_planmanager } from './js_mapmissionPlanManager.js';
import { js_dialogs, fn_closeDialogIfActive } from '../app/dialogService.js';
import * as js_andruavMessages from '../protocol/messages/js_andruavMessages.js';
import {
    fn_generateZigzag, fn_normalizeSurveyParams, fn_circleToRing,
    CONST_SURVEY_DEFAULT_PARAMS,
} from './js_plan_survey.js';

const CONST_STORAGE_KEY = 'de_survey_params';

export const CONST_SURVEY_BORDER_STYLE = Object.freeze({
    color: '#ff9800',
    weight: 2,
    dashArray: '6 6',
    fillOpacity: 0.08,
});

const CONST_PREVIEW_STYLE = Object.freeze({ color: '#ffc107', weight: 3, opacity: 0.9, dashArray: '4 6' });

/**
 * Map button (topleft, under the geoman toolbar) that starts drawing a
 * survey border.
 */
const CSurveyDrawControl = L.Control.extend({
    options: { position: 'topleft' },

    onAdd() {
        const container = L.DomUtil.create('div', 'leaflet-bar leaflet-survey-control');
        L.DomEvent.disableClickPropagation(container);
        L.DomEvent.disableScrollPropagation(container);

        const link = L.DomUtil.create('a', 'leaflet-survey-btn', container);
        link.href = '#';
        link.title = 'Survey area: draw a border and fill it with zigzag waypoints';
        link.setAttribute('role', 'button');
        L.DomUtil.create('i', 'bi bi-grid-3x3-gap', link);

        L.DomEvent.on(link, 'click', (ev) => {
            L.DomEvent.stop(ev);
            js_surveyManager.fn_startDraw();
        });
        return container;
    },
});

class CSurveyManager {
    constructor() {
        this.m_map = null;
        this.m_preview = [];
        this.m_drawing = false;
    }

    /**
     * Called once by js_leafletmap when the map editor is initialised.
     */
    fn_install(p_map) {
        if (this.m_map === p_map) return;
        this.m_map = p_map;
        new CSurveyDrawControl().addTo(p_map);

        p_map.on('pm:create', (e) => {
            if (e.layer && e.layer.options && e.layer.options.de_survey === true) {
                this.fn_onSurveyBorderCreated(e.layer);
            }
        });
    }

    fn_startDraw() {
        if (this.m_map === null || this.m_map.pm === undefined) return;
        const c_draw = this.m_map.pm.Draw.Polygon;
        if (this.m_drawing) {
            this.m_map.pm.disableDraw('Polygon');
            return;
        }
        // Geoman keeps options passed to enable(), so restore the original
        // path style once this draw ends - otherwise the next fence polygon
        // drawn from the toolbar would also be tagged as a survey border.
        const c_savedPathOptions = c_draw.options.pathOptions;
        this.m_drawing = true;
        this.m_map.once('pm:drawend', () => {
            c_draw.options.pathOptions = c_savedPathOptions;
            this.m_drawing = false;
        });
        this.m_map.pm.enableDraw('Polygon', {
            pathOptions: { ...(c_savedPathOptions || {}), ...CONST_SURVEY_BORDER_STYLE, de_survey: true },
        });
    }

    fn_onSurveyBorderCreated(p_layer) {
        p_layer.pm.m_shape_type = 'Survey';
        p_layer.m_survey = { params: null, markers: [], applied: false };
        p_layer.bindTooltip('Survey', { sticky: true, className: 'bg-transparent border-0 txt-theme-aware' });

        p_layer.on('click', (ev) => {
            // eraser mode is removing it, do not re-open its dialog
            if (typeof this.m_map.pm.globalRemovalEnabled === 'function' && this.m_map.pm.globalRemovalEnabled()) return;
            if (ev.originalEvent && ev.originalEvent.ctrlKey === true) {
                p_layer.remove();
                return;
            }
            this.fn_openDialog(p_layer);
        });
        p_layer.on('pm:edit', () => this.fn_onBorderEdited(p_layer));
        p_layer.on('remove', () => {
            if (this.m_dialogLayer === p_layer) {
                this.fn_clearPreview();
                fn_closeDialogIfActive('surveyDialog');
            }
        });

        this.fn_openDialog(p_layer);
    }

    /**
     * Border was reshaped on the map: refresh an open preview, and keep
     * already generated waypoints in sync with the new border.
     */
    fn_onBorderEdited(p_layer) {
        if (this.m_dialogLayer === p_layer && this.m_onBorderChanged) {
            this.m_onBorderChanged();
            return;
        }
        if (p_layer.m_survey && p_layer.m_survey.applied && p_layer.m_survey.params) {
            this.fn_apply(p_layer, p_layer.m_survey.params, 'regenerate');
        }
    }

    /**
     * Open the parameters dialog for any border layer (survey or fence).
     */
    fn_openDialog(p_layer) {
        js_dialogs.fn_showSurveyDialog({ p_layer });
    }

    /**
     * The dialog registers itself while open, so border edits refresh it.
     */
    fn_attachDialog(p_layer, p_onBorderChanged) {
        this.m_dialogLayer = p_layer;
        this.m_onBorderChanged = p_onBorderChanged;
    }

    fn_detachDialog(p_layer) {
        if (this.m_dialogLayer !== p_layer) return;
        this.m_dialogLayer = null;
        this.m_onBorderChanged = null;
        this.fn_clearPreview();
    }

    fn_isSurveyBorder(p_layer) {
        return p_layer != null && p_layer.options != null && p_layer.options.de_survey === true;
    }

    /**
     * Border ring of a polygon / rectangle / circle layer as [{lat,lng}].
     */
    fn_getBorder(p_layer) {
        if (p_layer == null) return [];
        if (typeof p_layer.getRadius === 'function' && typeof p_layer.getLatLng === 'function') {
            return fn_circleToRing(p_layer.getLatLng(), p_layer.getRadius());
        }
        if (typeof p_layer.getLatLngs !== 'function') return [];
        let v_ring = p_layer.getLatLngs();
        // polygon: [outer, ...holes]; multipolygon: [[outer, ...], ...]
        while (Array.isArray(v_ring) && Array.isArray(v_ring[0])) v_ring = v_ring[0];
        return v_ring || [];
    }

    fn_getSavedParams(p_layer) {
        if (p_layer && p_layer.m_survey && p_layer.m_survey.params) return { ...p_layer.m_survey.params };
        try {
            const c_saved = JSON.parse(window.localStorage.getItem(CONST_STORAGE_KEY));
            if (c_saved) return fn_normalizeSurveyParams(c_saved);
        } catch { /* storage unavailable: use defaults */ }
        return { ...CONST_SURVEY_DEFAULT_PARAMS };
    }

    fn_saveParams(p_params) {
        try {
            window.localStorage.setItem(CONST_STORAGE_KEY, JSON.stringify(p_params));
        } catch { /* storage unavailable: nothing to remember */ }
    }

    fn_generate(p_layer, p_params) {
        return fn_generateZigzag(this.fn_getBorder(p_layer), p_params);
    }

    /**
     * Markers this border generated earlier that are still in a mission.
     */
    fn_getLiveMarkers(p_layer) {
        if (!p_layer || !p_layer.m_survey) return [];
        return p_layer.m_survey.markers.filter((m) => m.m_main_de_mission != null);
    }

    fn_showPreview(p_points) {
        this.fn_clearPreview();
        if (this.m_map === null || !p_points || p_points.length === 0) return;
        const c_line = L.polyline(p_points, { ...CONST_PREVIEW_STYLE, pmIgnore: true, interactive: false }).addTo(this.m_map);
        this.m_preview.push(c_line);
        p_points.forEach((p, i) => {
            const c_first = i === 0;
            const c_dot = L.circleMarker(p, {
                radius: c_first ? 7 : 3,
                color: c_first ? '#00e676' : '#ffc107',
                fillOpacity: 1,
                weight: c_first ? 2 : 1,
                pmIgnore: true,
                interactive: false,
            }).addTo(this.m_map);
            this.m_preview.push(c_dot);
        });
    }

    fn_clearPreview() {
        this.m_preview.forEach((l) => l.remove());
        this.m_preview = [];
    }

    /**
     * Generate the waypoints into a mission.
     * @param p_mode 'append' | 'replace_all' | 'regenerate'
     *        regenerate replaces this border's previous waypoints in place
     *        (falls back to append when there are none left).
     * @returns {{count:number, error:(string|null)}}
     */
    fn_apply(p_layer, p_params, p_mode) {
        const c_params = fn_normalizeSurveyParams(p_params);
        const c_result = this.fn_generate(p_layer, c_params);
        if (c_result.error) return { count: 0, error: c_result.error };

        const c_old = this.fn_getLiveMarkers(p_layer);
        let v_mission = null;
        if (c_old.length > 0) v_mission = c_old[0].m_main_de_mission;
        if (v_mission === null || p_mode !== 'regenerate') v_mission = js_mapmission_planmanager.fn_getCurrentMission();
        if (v_mission == null) {
            return { count: 0, error: 'No active mission plan. Log in and select a plan tab first.' };
        }

        let v_index = -1; // append
        if (p_mode === 'replace_all') {
            v_mission.fn_deleteAll();
        } else if (p_mode === 'regenerate' && c_old.length > 0) {
            v_index = v_mission.fn_deleteMarkers(c_old);
        }

        const c_entries = c_result.points.map((p) => ({
            marker: js_leafletmap.fn_addMarkerManually([p.lat, p.lng], js_leafletmap),
            item: {
                alt: c_params.alt,
                m_missionType: js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP,
                m_frameType: c_params.frameType,
                m_speedRequired: c_params.speedRequired,
                speed: c_params.speed,
                m_yawRequired: false,
                yaw: 0,
                modules: {},
            },
        }));
        v_mission.fn_insertMarkers(v_index, c_entries);

        const c_icon = js_andruavMessages.fn_getWaypointIconClass(js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP);
        c_entries.forEach(({ marker }) => {
            marker.m_shape_icon = c_icon;
            js_leafletmap.fn_createBootStrapIcon(marker, c_icon, v_mission.m_pathColor, [32, 32]);
        });
        // icons were replaced after the path coloured them
        v_mission.fn_updatePath(true);

        p_layer.m_survey = p_layer.m_survey || {};
        p_layer.m_survey.params = c_params;
        p_layer.m_survey.markers = c_entries.map((e) => e.marker);
        p_layer.m_survey.applied = true;
        this.fn_saveParams(c_params);
        return { count: c_entries.length, error: null };
    }
}

export const js_surveyManager = new CSurveyManager();
