/***************************************************
 * MP-0400 — survey areas: turn a drawn border into zigzag waypoints of the
 * selected flight mission.
 *
 * The border is a drawing aid, not part of the operation: it is not a fence,
 * it is not saved, and it stays on the map dashed so a click re-opens its
 * parameters. Generated waypoints are ordinary steps, committed through the
 * store as one undoable edit. The border remembers which steps it produced, so
 * re-generating replaces them in place instead of appending duplicates.
 *****************************************************/

import L from 'leaflet';

import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_operation } from './js_operation.js';
import { js_opStore } from '../core/mission/workspace/opStore';
import { fn_mapNewStepId } from '../core/mission/workspace/mapProjection';
import { fn_missionIsSensor } from '../core/mission/validate';
import { js_dialogs, fn_closeDialogIfActive } from '../app/dialogService.js';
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

/** the dialog's MAVLink frame numbers -> the operation's frame names; 'rel' is the default. */
const CONST_FRAME_NAMES = Object.freeze({ 0: 'abs', 10: 'terrain' });

function fn_isEditableFlight(p_mission) {
    return p_mission !== null && typeof p_mission === 'object'
        && p_mission.gen === undefined && fn_missionIsSensor(p_mission) !== true;
}

class CSurveyManager {
    constructor() {
        this.m_preview = [];
        this.m_borders = new Set();
        this.m_dialogLayer = null;
        this.m_onBorderChanged = null;
    }

    fn_startDraw() {
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined || c_map.pm === undefined) return;
        c_map.pm.disableDraw();
        c_map.pm.enableDraw('Polygon', {
            tooltips: true,
            pathOptions: { ...CONST_SURVEY_BORDER_STYLE, deOpMapEdit: 'survey' },
        });
    }

    /** a finished border draw (js_op_map_editor routes it here). */
    fn_onBorderDrawn(p_layer) {
        p_layer.m_survey = { params: null, role: null, mission: null, stepIds: [], applied: false };
        p_layer.bindTooltip?.('Survey', { sticky: true });
        p_layer.on('click', () => this.fn_openDialog(p_layer));
        p_layer.on('pm:edit', () => this.fn_onBorderEdited(p_layer));
        p_layer.on('remove', () => {
            this.m_borders.delete(p_layer);
            if (this.m_dialogLayer === p_layer) {
                this.fn_clearPreview();
                fn_closeDialogIfActive('surveyDialog');
            }
        });
        this.m_borders.add(p_layer);
        this.fn_openDialog(p_layer);
    }

    /** the editor is leaving the map: the borders go with its layers. */
    fn_removeBorders() {
        for (const c_layer of [...this.m_borders]) c_layer.remove();
    }

    fn_onBorderEdited(p_layer) {
        if (this.m_dialogLayer === p_layer) this.m_onBorderChanged?.();
    }

    fn_openDialog(p_layer) {
        js_dialogs.fn_showSurveyDialog({ p_layer });
    }

    /** while the dialog is open the border's corners can be dragged, and edits refresh it. */
    fn_attachDialog(p_layer, p_onBorderChanged) {
        this.m_dialogLayer = p_layer;
        this.m_onBorderChanged = p_onBorderChanged;
        p_layer.pm?.enable?.({ allowSelfIntersection: false });
    }

    fn_detachDialog(p_layer) {
        if (this.m_dialogLayer !== p_layer) return;
        this.m_dialogLayer = null;
        this.m_onBorderChanged = null;
        p_layer.pm?.disable?.();
        this.fn_clearPreview();
    }

    fn_isSurveyBorder(p_layer) {
        return p_layer?.options?.deOpMapEdit === 'survey';
    }

    /** border ring of a polygon / rectangle / circle layer as [{lat,lng}]. */
    fn_getBorder(p_layer) {
        if (p_layer === null || p_layer === undefined) return [];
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
        if (p_layer?.m_survey?.params) return { ...p_layer.m_survey.params };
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

    /** the steps this border generated that are still in their mission. */
    fn_getLiveSteps(p_layer) {
        const c_s = p_layer?.m_survey;
        if (!c_s || c_s.stepIds.length === 0) return [];
        const c_steps = js_opStore.fn_getSnapshot().op?.missions?.[c_s.role]?.[c_s.mission]?.steps ?? [];
        const c_have = new Set(c_steps.map((s) => s?.id));
        return c_s.stepIds.filter((id) => c_have.has(id));
    }

    /**
     * Where Generate lands, by the same rule as the map's marker tool: the
     * selected flight mission, else the role's first, else a new one.
     * @returns {{role, mission:(string|null), steps:number, error:(string|null)}}
     */
    fn_getTarget() {
        const { op: c_op, selection: c_sel } = js_opStore.fn_getSnapshot();
        const c_roles = Object.keys(c_op?.roles ?? {});
        const c_role = c_roles.includes(c_sel?.role) ? c_sel.role : (c_roles[0] ?? 'solo');
        if (c_op?.roles?.[c_role]?.vehicle === 'static') {
            return { role: c_role, mission: null, steps: 0,
                error: `role '${c_role}' is static — it cannot fly waypoints; select a flying role` };
        }
        const c_lib = c_op?.missions?.[c_role] ?? {};
        const c_ids = Object.keys(c_lib).filter((id) => fn_isEditableFlight(c_lib[id]));
        const c_mid = c_ids.includes(c_sel?.mission) ? c_sel.mission : (c_ids[0] ?? null);
        return { role: c_role, mission: c_mid, steps: c_lib[c_mid]?.steps?.length ?? 0, error: null };
    }

    fn_showPreview(p_points) {
        this.fn_clearPreview();
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined || !p_points || p_points.length === 0) return;
        const c_line = L.polyline(p_points, { ...CONST_PREVIEW_STYLE, pmIgnore: true, interactive: false }).addTo(c_map);
        this.m_preview.push(c_line);
        p_points.forEach((p, i) => {
            const c_first = i === 0;
            this.m_preview.push(L.circleMarker(p, {
                radius: c_first ? 7 : 3,
                color: c_first ? '#00e676' : '#ffc107',
                fillOpacity: 1,
                weight: c_first ? 2 : 1,
                pmIgnore: true,
                interactive: false,
            }).addTo(c_map));
        });
    }

    fn_clearPreview() {
        this.m_preview.forEach((l) => l.remove());
        this.m_preview = [];
    }

    /**
     * Generate the waypoints into a mission, as one store edit.
     * @param p_mode 'append' | 'replace_all' | 'regenerate'
     *        append lands before a trailing return-to-launch step. replace_all
     *        keeps only takeoff and that trailing step. regenerate replaces
     *        this border's own steps in place (append when none are left).
     * @returns {{count:number, error:(string|null)}}
     */
    fn_apply(p_layer, p_params, p_mode) {
        const c_params = fn_normalizeSurveyParams(p_params);
        const c_result = this.fn_generate(p_layer, c_params);
        if (c_result.error) return { count: 0, error: c_result.error };

        const c_live = this.fn_getLiveSteps(p_layer);
        const c_regen = p_mode === 'regenerate' && c_live.length > 0;
        const c_target = c_regen
            ? { role: p_layer.m_survey.role, mission: p_layer.m_survey.mission, error: null }
            : this.fn_getTarget();
        if (c_target.error !== null) return { count: 0, error: c_target.error };

        if (js_opStore.fn_getSnapshot().op === null) js_operation.fn_dispatchEdit({ type: 'newFromTemplate' });
        const c_op = js_opStore.fn_getSnapshot().op;
        const c_lib = c_op.missions?.[c_target.role] ?? {};
        let c_mid = c_target.mission;
        const c_isNew = c_mid === null;
        if (c_isNew) {
            let c_n = 1;
            while (c_lib[`m${c_n}`] !== undefined) c_n += 1;
            c_mid = `m${c_n}`;
        }
        const c_mission = c_isNew
            ? {
                trigger: Object.keys(c_lib).length === 0 ? 'op.start' : 'manual',
                steps: [{ id: 'takeoff', nav: 'takeoff', alt: c_params.alt }],
                end: 'rtl',
            }
            : c_lib[c_mid];

        let c_steps = [...(c_mission.steps ?? [])];
        let c_index;
        const c_trailingRtl = c_steps[c_steps.length - 1]?.nav === 'rtl';
        if (c_regen) {
            const c_gone = new Set(c_live);
            c_index = c_steps.findIndex((s) => c_gone.has(s?.id));
            c_steps = c_steps.filter((s) => !c_gone.has(s?.id));
        } else if (p_mode === 'replace_all') {
            const c_tail = c_trailingRtl ? [c_steps[c_steps.length - 1]] : [];
            const c_head = c_steps.filter((s) => s?.nav === 'takeoff');
            c_steps = [...c_head, ...c_tail];
            c_index = c_head.length;
        } else {
            c_index = c_trailingRtl ? c_steps.length - 1 : c_steps.length;
        }

        const c_frame = CONST_FRAME_NAMES[c_params.frameType];
        const c_new = [];
        for (const c_pt of c_result.points) {
            const c_step = {
                id: fn_mapNewStepId({ steps: [...c_steps, ...c_new] }, 'wp'),
                nav: 'wp',
                pos: [c_pt.lat, c_pt.lng, c_params.alt],
            };
            if (c_frame !== undefined) c_step.frame = c_frame;
            if (c_params.speedRequired === true && c_params.speed > 0) c_step.speed = c_params.speed;
            c_new.push(c_step);
        }
        c_steps.splice(c_index, 0, ...c_new);

        const c_res = js_operation.fn_dispatchEdit({
            type: 'commit',
            op: {
                ...c_op,
                roles: c_op.roles?.[c_target.role] === undefined
                    ? { ...(c_op.roles ?? {}), [c_target.role]: { count: 1 } } : c_op.roles,
                missions: {
                    ...(c_op.missions ?? {}),
                    [c_target.role]: { ...c_lib, [c_mid]: { ...c_mission, steps: c_steps } },
                },
            },
        });
        if (c_res?.ok !== true) {
            const c_err = c_res?.errors?.[0];
            return { count: 0, error: c_err?.message ?? 'the operation refused the waypoints' };
        }
        js_operation.fn_dispatchEdit({ type: 'select', selection: { role: c_target.role, mission: c_mid } });

        p_layer.m_survey = {
            ...(p_layer.m_survey ?? {}),
            params: c_params, role: c_target.role, mission: c_mid,
            stepIds: c_new.map((s) => s.id), applied: true,
        };
        this.fn_saveParams(c_params);
        return { count: c_new.length, error: null };
    }
}

export const js_surveyManager = new CSurveyManager();
