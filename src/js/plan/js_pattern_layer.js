/**
 * TASK-P6-03B — js_patternLayer: the pattern tools' Leaflet layer.
 *
 * Owned by js_opMapEditor — it calls fn_refresh/fn_clearAll and forwards
 * its dispatch so every gesture lands as ONE store action (a vertex drag
 * is one updateStep, a finished draw is one addStep + one select). The
 * pure model lives in core/mission/workspace/patternProjection.ts — the
 * layer only draws it and turns Leaflet gestures back into actions.
 *
 * Draws, per pattern step of the shown operation:
 *   - numbered lane polylines with direction arrows (one colour each)
 *   - dashed transit legs; PAT-TRANSIT-OUTSIDE legs in red
 *   - lightly shaded concave cells with their index (survey)
 *   - the "S" flight-start marker and "NN m AGL" terrain labels
 *   - camera-footprint rectangle on lane hover (camera mode)
 *   - for the selected pattern: draggable vertices, midpoint "+" insert
 *     handles, right-click/Delete vertex removal, a heading rotate
 *     handle, orbit/expanding_square center + radius handles
 *
 * Draw arming (Add pattern): survey → polygon, corridor → polyline,
 * orbit/expanding_square → circle; the created shape becomes the
 * authored geometry — the pattern stays parametric.
 */
import L from 'leaflet';
import i18n from '../i18n.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_leafletmap } from '../maps/js_leafletmap.js';
import { fn_opWithDetached } from '../core/mission/workspace/mapProjection';
import { js_operation } from './js_operation.js';
import { js_opStore } from '../core/mission/workspace/opStore';
import { js_opDeploy } from './js_opDeploy.js';
import * as js_session from '../state/session.js';
import { fn_bearing, fn_offset, fn_dist } from '../core/mission/geo/geoCore';
import {
    fn_patternDraw, fn_patternColor, fn_patternVertices,
    fn_patternVertexPatch, fn_patternInsertVertex, fn_patternDeleteVertex,
    fn_patternCenterPatch, fn_patternRadiusPatch, fn_patternHeadingPatch,
    fn_patternAnchor, fn_patternFootprintRect, fn_patternHeading,
    fn_patternStepFor, fn_patternGate, fn_patternStep, fn_patternOverlap,
    PATTERN_DRAW_SHAPE,
} from '../core/mission/workspace/patternProjection';

/** per-browser camera defaults (panel + new steps share them). */
const CONST_CAMERA_KEY = 'de.pattern.camera';
/** rotate/radius handle stand-off, metres past the geometry reach. */
const CONST_HANDLE_PAD_M = 40;
const CONST_HANDLE_PANE = 'dePatternHandles';
const CONST_HANDLE_PANE_ZINDEX = 640;
const CONST_VERTEX_ICON_SIZE = 12;
const CONST_VERTEX_HIT_SIZE = 20;

function fn_ensureHandlePane(p_map) {
    if (p_map.getPane(CONST_HANDLE_PANE) !== undefined) return;
    const c_pane = p_map.createPane(CONST_HANDLE_PANE);
    c_pane.style.zIndex = String(CONST_HANDLE_PANE_ZINDEX);
}

/** the saved camera values for the next pattern (null when none/bad). */
export function fn_patternCameraDefaults() {
    try {
        const c_raw = window.localStorage.getItem(CONST_CAMERA_KEY);
        if (c_raw === null) return null;
        const c_v = JSON.parse(c_raw);
        if (c_v === null || typeof c_v !== 'object') return null;
        // a value saved before the overlap conversion must not reach a new step
        for (const c_key of ['side_overlap', 'front_overlap']) {
            if (typeof c_v[c_key] === 'number') c_v[c_key] = fn_patternOverlap(c_v[c_key]);
        }
        return c_v;
    } catch (e) {
        return null;
    }
}

/** persist the camera values (silently no-ops without storage). */
export function fn_patternCameraSave(p_cam) {
    try {
        window.localStorage.setItem(CONST_CAMERA_KEY, JSON.stringify(p_cam));
    } catch (e) { /* storage unavailable */ }
}

/** a Leaflet [lat,lng] tuple from a core LatLng. */
function fn_ll(p_pos) {
    return [p_pos[0], p_pos[1]];
}

/** escape model text that lands inside tooltip HTML. */
function fn_esc(p_s) {
    return String(p_s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** opWorkspace-bundle lookup with an English fallback. */
function fn_t(p_key, p_default, p_params) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default, ...(p_params ?? {}) });
}

/** a small round/square divIcon handle. */
function fn_handleIcon(p_html, p_size) {
    return L.divIcon({
        className: 'css_leaflet_icon',
        html: p_html,
        iconSize: [p_size, p_size],
        iconAnchor: [p_size / 2, p_size / 2],
    });
}

function fn_vertexIcon(p_color, p_selected) {
    return fn_handleIcon(
        `<div style="width:${CONST_VERTEX_HIT_SIZE}px;height:${CONST_VERTEX_HIT_SIZE}px;`
        + `display:flex;align-items:center;justify-content:center;">`
        + `<div style="width:${CONST_VERTEX_ICON_SIZE}px;height:${CONST_VERTEX_ICON_SIZE}px;border-radius:50%;`
        + `background:${p_selected === true ? '#ffff00' : '#ffffff'};`
        + `border:2px solid ${p_color};box-shadow:0 0 2px #000;"></div></div>`,
        CONST_VERTEX_HIT_SIZE);
}

function fn_midIcon(p_color) {
    return fn_handleIcon(
        `<div style="width:14px;height:14px;border-radius:3px;color:#fff;`
        + `font-size:11px;line-height:12px;text-align:center;`
        + `background:${p_color};border:1px solid #fff;opacity:0.85;">+</div>`, 14);
}

function fn_rotateIcon() {
    return fn_handleIcon(
        `<div style="width:18px;height:18px;border-radius:50%;color:#fff;`
        + `font-size:12px;line-height:16px;text-align:center;`
        + `background:#37474f;border:1.5px solid #fff;">&#8635;</div>`, 18);
}

function fn_centerIcon(p_color) {
    return fn_handleIcon(
        `<div style="width:14px;height:14px;border-radius:50%;`
        + `background:${p_color};border:2px solid #fff;box-shadow:0 0 2px #000;"></div>`, 14);
}

function fn_radiusIcon() {
    return fn_handleIcon(
        `<div style="width:10px;height:10px;`
        + `background:#fff;border:2px solid #37474f;"></div>`, 10);
}

function fn_labelIcon(p_text, p_color) {
    return L.divIcon({
        className: 'css_leaflet_icon',
        html: `<div style="padding:0 3px;border-radius:3px;color:#fff;`
            + `font-size:10px;line-height:14px;white-space:nowrap;`
            + `background:${p_color};border:1px solid #fff;">${p_text}</div>`,
        iconSize: [18, 14],
        iconAnchor: [9, 7],
    });
}

function fn_arrowIcon(p_bearingDeg, p_color) {
    return L.divIcon({
        className: 'css_leaflet_icon',
        html: `<div style="width:16px;height:16px;color:${p_color};font-size:14px;`
            + `line-height:16px;text-align:center;text-shadow:0 0 2px #000;`
            + `transform:rotate(${p_bearingDeg}deg);">&#9650;</div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8],
    });
}

function fn_startIcon() {
    return fn_handleIcon(
        `<div style="width:16px;height:16px;border-radius:50%;color:#fff;`
        + `font-size:11px;font-weight:bold;line-height:14px;text-align:center;`
        + `background:#00c853;border:1.5px solid #fff;box-shadow:0 0 2px #000;">S</div>`, 16);
}

class ClssPatternLayer {
    constructor() {
        this.m_active = false;
        /** the "Edit on map" toggle — vertex/rotate handles on the selection. */
        this.m_handlesOn = true;
        /** the editor's dispatch (one store action per gesture). */
        this.m_dispatch = null;
        /** the armed draw kind while geoman draws (for the tooltip). */
        this.m_drawKind = null;
        /** `pat:<role>.<mid>.<idx>:<part>:<n>` -> layer — diffed per refresh. */
        this.m_layers = new Map();
        /** `hnd:*` -> edit-handle marker — rebuilt per refresh (few, cheap). */
        this.m_handles = new Map();
        /** the lane-hover camera footprint. */
        this.m_footprint = null;
        /** step-identity draw cache — structural sharing makes it safe. */
        this.m_drawCache = new Map();
        /** the selected vertex for the Delete key ({role,mission,index,vertex}). */
        this.m_selVertex = null;
        /** handle keys mid-drag — refresh leaves them alone until dragend. */
        this.m_dragging = new Set();
        this.f_onShapeCreated = (_me, layer) => this.fn_onShapeCreated(layer);
        this.f_onKey = (e) => this.fn_onKey(e);
        js_eventEmitter.fn_subscribe(js_event.EE_opMapShapeCreated, this, this.f_onShapeCreated);
    }

    /* -------------------------------------------------------------- *
     *  Lifecycle                                                      *
     * -------------------------------------------------------------- */

    /**
     * The map editor activates/deactivates with the Map tab and hands
     * its dispatch over so every gesture is one store action.
     */
    fn_setActive(p_active, p_dispatch) {
        const c_want = (p_active === true);
        if (p_dispatch !== undefined) this.m_dispatch = p_dispatch;
        if (c_want === this.m_active) return;
        this.m_active = c_want;
        if (c_want) {
            document.addEventListener('keydown', this.f_onKey);
        } else {
            document.removeEventListener('keydown', this.f_onKey);
            this.fn_cancelDraw();
            this.m_selVertex = null;
            this.fn_clearAll();
        }
    }

    fn_isActive() {
        return this.m_active;
    }

    fn_clearAll() {
        for (const c_layer of this.m_layers.values()) {
            js_leafletmap.fn_hideItem(c_layer);
        }
        this.m_layers.clear();
        for (const c_h of this.m_handles.values()) {
            js_leafletmap.fn_hideItem(c_h);
        }
        this.m_handles.clear();
        this.fn_hideFootprint();
        this.m_drawCache.clear();
        this.m_dragging.clear();
    }

    /** the "Edit on map" toggle state (the panel's checkbox). */
    fn_handlesOn() {
        return this.m_handlesOn;
    }

    fn_setHandlesOn(p_on) {
        this.m_handlesOn = (p_on === true);
        this.fn_notify();
    }

    fn_notify() {
        js_eventEmitter.fn_dispatch(js_event.EE_opMapEditorChanged, { pattern: true });
    }

    /* -------------------------------------------------------------- *
     *  Draw arming — the toolbar's Add pattern                        *
     * -------------------------------------------------------------- */

    /** arm the kind's geoman draw (polygon / line / circle). */
    fn_startDraw(p_kind) {
        const c_map = js_leafletmap.m_Map;
        const c_shape = PATTERN_DRAW_SHAPE[p_kind];
        if (c_map === null || c_map === undefined || c_shape === undefined) return;
        this.m_drawKind = p_kind;
        c_map.pm.disableDraw();
        c_map.pm.enableDraw(c_shape, {
            tooltips: true,
            pathOptions: {
                deOpMapEdit: 'pattern', dePatternKind: p_kind,
                color: fn_patternColor(`new.${p_kind}`), dashArray: '6 4',
            },
        });
        this.fn_notify();
    }

    /** Esc — cancel the armed draw (kept for the key handler + panel). */
    fn_cancelDraw() {
        js_leafletmap.m_Map?.pm.disableDraw();
        this.m_drawKind = null;
    }

    /** Enter — finish the in-progress polygon/polyline. */
    fn_finishDraw() {
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined || c_map.pm === undefined) return;
        if (typeof c_map.pm.globalDrawModeEnabled === 'function'
            && c_map.pm.globalDrawModeEnabled() !== true) return;
        const c_shape = c_map.pm.getShape?.();
        const c_draw = (typeof c_shape === 'string') ? c_map.pm.Draw?.[c_shape] : null;
        if (c_draw !== null && typeof c_draw?._finishShape === 'function') {
            c_draw._finishShape();
        }
    }

    /** a finished draw → the authored step → addStep + select. */
    fn_onShapeCreated(p_layer) {
        const c_kind = p_layer?.options?.dePatternKind;
        if (p_layer?.options?.deOpMapEdit !== 'pattern' || c_kind === undefined) return;
        this.m_drawKind = null;
        const c_shapeType = p_layer.pm?.m_shape_type;
        let c_shape = null;
        if (c_shapeType === 'Polygon') {
            const c_ring = p_layer.getLatLngs()?.[0] ?? [];
            c_shape = { type: 'polygon', points: c_ring.map((p) => [p.lat, p.lng]) };
        } else if (c_shapeType === 'Line') {
            c_shape = {
                type: 'line',
                points: (p_layer.getLatLngs() ?? []).map((p) => [p.lat, p.lng]),
            };
        } else if (c_shapeType === 'Circle') {
            const c_center = p_layer.getLatLng();
            c_shape = {
                type: 'circle', center: [c_center.lat, c_center.lng],
                radius: p_layer.getRadius(),
            };
        }
        if (c_shape === null) return;
        const c_op = this.fn_viewOp();
        const c_sel = js_opStore.fn_getSnapshot().selection;
        const c_gate = fn_patternGate(c_op, c_sel);
        if (c_gate.ok !== true) return;
        const c_mission = c_op?.missions?.[c_gate.role]?.[c_gate.mission];
        const c_defaults = this.fn_newStepDefaults(c_kind);
        // the terrain frame defaults on when the role's unit can fly it
        if (this.fn_terrainInfo(c_gate.role).enabled === true) c_defaults.frame = 'terrain';
        const c_step = fn_patternStepFor(c_kind, c_shape, c_mission, c_defaults);
        if (c_step === null) return;
        const c_res = this.fn_dispatch({
            type: 'addStep', role: c_gate.role, mission: c_gate.mission,
            index: c_gate.index, step: c_step,
        });
        if (c_res !== null && c_res.ok === true) {
            js_operation.fn_dispatchEdit({
                type: 'select',
                selection: { role: c_gate.role, mission: c_gate.mission, step: c_step.id },
            });
        }
    }

    /**
     * The defaults a drawn step gets: camera values when remembered —
     * the footprint only applies to survey/corridor (the validator
     * keeps spacing|footprint lane-kind-only).
     */
    fn_newStepDefaults(p_kind) {
        if (p_kind !== 'survey' && p_kind !== 'corridor') return {};
        const c_cam = fn_patternCameraDefaults();
        const c_out = {};
        if (c_cam !== null && typeof c_cam === 'object'
            && typeof c_cam.hfov_deg === 'number' && c_cam.hfov_deg > 0
            && typeof c_cam.side_overlap === 'number') {
            c_out.footprint = {
                hfov_deg: c_cam.hfov_deg,
                side_overlap: c_cam.side_overlap,
            };
            if (typeof c_cam.vfov_deg === 'number') c_out.footprint.vfov_deg = c_cam.vfov_deg;
            if (typeof c_cam.front_overlap === 'number') c_out.footprint.front_overlap = c_cam.front_overlap;
            // 'auto' validates only with the full camera footprint
            if (typeof c_cam.trigg === 'string' && c_cam.trigg === 'auto'
                && c_out.footprint.vfov_deg !== undefined
                && c_out.footprint.front_overlap !== undefined) {
                c_out.cam_trigger = 'auto';
            } else if (typeof c_cam.trigg_dist === 'number' && c_cam.trigg_dist > 0) {
                c_out.cam_trigger = { dist_m: c_cam.trigg_dist };
            }
        }
        return c_out;
    }

    /* -------------------------------------------------------------- *
     *  Keyboard (Esc / Enter / Delete)                                *
     * -------------------------------------------------------------- */

    fn_onKey(p_event) {
        if (this.m_active !== true) return;
        const c_t = p_event.target;
        if (c_t !== null && c_t !== undefined
            && (c_t.tagName === 'INPUT' || c_t.tagName === 'TEXTAREA'
                || c_t.tagName === 'SELECT' || c_t.isContentEditable === true)) return;
        if (p_event.key === 'Escape') {
            this.fn_cancelDraw();
            this.m_selVertex = null;
        } else if (p_event.key === 'Enter') {
            this.fn_finishDraw();
        } else if (p_event.key === 'Delete' || p_event.key === 'Backspace') {
            this.fn_deleteSelectedVertex();
        }
    }

    fn_deleteSelectedVertex() {
        const c_sel = this.m_selVertex;
        if (c_sel === null) return;
        const c_step = this.fn_stepAt(c_sel.role, c_sel.mission, c_sel.index);
        if (c_step === null) return;
        const c_patch = fn_patternDeleteVertex(c_step, c_sel.vertex);
        if (c_patch === null) return;
        this.m_selVertex = null;
        this.fn_dispatch({
            type: 'updateStep', role: c_sel.role, mission: c_sel.mission,
            index: c_sel.index, patch: c_patch,
        });
    }

    /* -------------------------------------------------------------- *
     *  Dispatch + step lookup                                         *
     * -------------------------------------------------------------- */

    /** the document plus the draft missions, which hold patterns too. */
    fn_viewOp() {
        return fn_opWithDetached(js_operation.m_operation, js_opStore.fn_getSnapshot().detached);
    }

    fn_dispatch(p_action) {
        return (typeof this.m_dispatch === 'function')
            ? this.m_dispatch(p_action)
            : js_operation.fn_dispatchEdit(p_action);
    }

    fn_stepAt(p_role, p_mid, p_index) {
        const c_s = this.fn_viewOp()?.missions?.[p_role]?.[p_mid]?.steps;
        const c_step = (Array.isArray(c_s) && c_s[p_index] !== undefined) ? c_s[p_index] : null;
        return fn_patternStep(c_step);
    }

    /**
     * The per-step expansion, cached on (steps-array, step, places)
     * identity — structural sharing keeps an untouched pattern's draw
     * stable while an edit anywhere in its mission regenerates it.
     * MP-0307: `places` identity rides along so moving a bound place
     * redraws every pattern that references it ('@name' lanes follow).
     */
    fn_drawFor(p_op, p_role, p_mid, p_index, p_steps, p_step) {
        const c_key = `${p_role}.${p_mid}.${p_index}`;
        const c_hit = this.m_drawCache.get(c_key);
        if (c_hit !== undefined && c_hit.steps === p_steps && c_hit.step === p_step
            && c_hit.places === p_op?.places) {
            return c_hit.draw;
        }
        // a malformed pattern still draws its neighbours
        let c_draw = null;
        try {
            c_draw = fn_patternDraw(p_op, p_role, p_mid, p_index);
        } catch (e) {
            c_draw = null;
        }
        this.m_drawCache.set(c_key, {
            steps: p_steps, step: p_step, places: p_op?.places, draw: c_draw,
        });
        return c_draw;
    }

    /* -------------------------------------------------------------- *
     *  Refresh — lanes + handles, diffed                              *
     * -------------------------------------------------------------- */

    fn_refresh(p_op, p_sel) {
        if (this.m_active !== true) return;
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined) return;
        this.m_seen = new Set();
        const c_selKey = (p_sel?.role !== undefined && p_sel?.mission !== undefined
            && p_sel?.step !== undefined)
            ? `${p_sel.role}.${p_sel.mission}.${p_sel.step}` : null;

        for (const c_role of Object.keys(p_op?.missions ?? {})) {
            const c_lib = p_op.missions[c_role];
            if (c_lib === null || typeof c_lib !== 'object') continue;
            for (const c_mid of Object.keys(c_lib)) {
                const c_mission = c_lib[c_mid];
                const c_steps = c_mission?.steps;
                if (!Array.isArray(c_steps)) continue;
                const c_editable = (p_sel?.role === c_role);
                for (let i = 0; i < c_steps.length; ++i) {
                    const c_pat = fn_patternStep(c_steps[i]);
                    if (c_pat === null) continue;
                    const c_draw = this.fn_drawFor(p_op, c_role, c_mid, i, c_steps, c_steps[i]);
                    if (c_draw === null || c_draw === undefined) continue;
                    const c_key = `pat:${c_role}.${c_mid}.${i}`;
                    const c_selPat = (c_selKey === `${c_role}.${c_mid}.${c_draw.id}`);
                    this.fn_syncPattern(c_map, c_key, c_draw, c_selPat);
                    if (c_selPat === true && c_editable === true && this.m_handlesOn === true) {
                        this.fn_syncHandles(c_map, c_draw);
                    }
                }
            }
        }
        this.fn_prune();
    }

    /** sync one pattern's lanes/transits/cells/marker onto the map. */
    fn_syncPattern(p_map, p_key, p_draw, p_selected) {
        const c_seen = this.m_seen;
        const c_color = fn_patternColor(`${p_draw.role}.${p_draw.mission}.${p_draw.id}`);
        const c_agl = (p_draw.step.frame === 'terrain')
            ? ` · ${Math.round(p_draw.step.alt)} m AGL` : '';

        /* ---- concave cells under the lanes ---- */
        for (const c_cell of p_draw.cells) {
            if (p_draw.cellCount < 2) break;
            const c_ckey = `${p_key}:cell:${c_cell.index}`;
            c_seen.add(c_ckey);
            let c_poly = this.m_layers.get(c_ckey);
            if (c_poly === undefined) {
                c_poly = L.polygon([], {
                    pmIgnore: true, interactive: false, color: c_color,
                    weight: 1, dashArray: '2 4', fillColor: c_color, fillOpacity: 0.10,
                });
                this.m_layers.set(c_ckey, c_poly);
                c_poly.addTo(p_map);
            }
            c_poly.setLatLngs(c_cell.ring.map(fn_ll));
            const c_cid = `${c_ckey}:n`;
            c_seen.add(c_cid);
            let c_clab = this.m_layers.get(c_cid);
            const c_anchor = c_cell.ring[0];
            if (c_clab === undefined) {
                c_clab = L.marker(fn_ll(c_anchor), {
                    pmIgnore: true, interactive: false,
                    icon: fn_labelIcon(`c${c_cell.index}`, c_color),
                });
                this.m_layers.set(c_cid, c_clab);
                c_clab.addTo(p_map);
            } else {
                c_clab.setLatLng(fn_ll(c_anchor));
            }
        }

        /* ---- transit legs (dashed; outside the area in red) ---- */
        p_draw.transits.forEach((c_t, c_i) => {
            const c_tkey = `${p_key}:tr:${c_i}`;
            c_seen.add(c_tkey);
            let c_leg = this.m_layers.get(c_tkey);
            if (c_leg === undefined) {
                c_leg = L.polyline([], { pmIgnore: true, interactive: c_t.outside });
                this.m_layers.set(c_tkey, c_leg);
                c_leg.addTo(p_map);
            }
            c_leg.setLatLngs([fn_ll(c_t.a), fn_ll(c_t.b)]);
            c_leg.setStyle({
                color: c_t.outside ? '#ff1744' : c_color,
                weight: c_t.outside ? 2.5 : 1.5,
                dashArray: '4 5', opacity: 0.9,
            });
            if (c_t.outside === true) {
                if (c_leg.getTooltip()) c_leg.setTooltipContent('PAT-TRANSIT-OUTSIDE');
                else c_leg.bindTooltip('PAT-TRANSIT-OUTSIDE', { sticky: true });
            } else {
                c_leg.unbindTooltip();
            }
        });

        /* ---- lanes: numbered polylines + direction arrows ---- */
        p_draw.lanes.forEach((c_lane, c_i) => {
            const c_lkey = `${p_key}:ln:${c_i}`;
            c_seen.add(c_lkey);
            let c_line = this.m_layers.get(c_lkey);
            if (c_line === undefined) {
                c_line = L.polyline([], { pmIgnore: true });
                c_line.m_patDraw = { draw: p_draw, lane: c_lane, color: c_color };
                c_line.on('mouseover', (e) => this.fn_laneHover(e, c_line));
                c_line.on('mouseout', () => this.fn_hideFootprint());
                // a lane click selects its pattern — the same panel the
                // outline click / flow row opens.
                c_line.on('click', () => {
                    const d = c_line.m_patDraw?.draw;
                    if (d === undefined || d === null) return;
                    js_operation.fn_dispatchEdit({
                        type: 'select',
                        selection: { role: d.role, mission: d.mission, step: d.id },
                    });
                });
                this.m_layers.set(c_lkey, c_line);
                c_line.addTo(p_map);
            } else {
                c_line.m_patDraw = { draw: p_draw, lane: c_lane, color: c_color };
            }
            c_line.setLatLngs(c_lane.pts.map(fn_ll));
            c_line.setStyle({
                color: c_color, weight: p_selected === true ? 3.5 : 2.5,
                opacity: p_selected === true ? 0.95 : 0.7,
            });
            const c_tip = fn_esc(`${p_draw.id} ${fn_t('patLane', 'lane')} ${c_i + 1}`
                + `/${p_draw.laneCount} · ${Math.round(c_lane.m)} m${c_agl}`);
            if (c_line.getTooltip()) c_line.setTooltipContent(c_tip);
            else c_line.bindTooltip(c_tip, { sticky: true });

            // the lane number at its first point
            const c_nkey = `${c_lkey}:n`;
            c_seen.add(c_nkey);
            let c_num = this.m_layers.get(c_nkey);
            if (c_num === undefined) {
                c_num = L.marker(fn_ll(c_lane.pts[0]), {
                    pmIgnore: true, interactive: false,
                    icon: fn_labelIcon(String(c_i + 1), c_color),
                });
                this.m_layers.set(c_nkey, c_num);
                c_num.addTo(p_map);
            } else {
                c_num.setLatLng(fn_ll(c_lane.pts[0]));
            }

            // a direction arrow at the middle leg
            if (c_lane.pts.length >= 2) {
                const c_mid = Math.floor((c_lane.pts.length - 1) / 2);
                const c_a = c_lane.pts[c_mid];
                const c_b = c_lane.pts[c_mid + 1];
                const c_akey = `${c_lkey}:a`;
                c_seen.add(c_akey);
                const c_at = [(c_a[0] + c_b[0]) / 2, (c_a[1] + c_b[1]) / 2];
                const c_brg = fn_bearing(c_a, c_b);
                let c_arrow = this.m_layers.get(c_akey);
                if (c_arrow === undefined) {
                    c_arrow = L.marker(fn_ll(c_at), {
                        pmIgnore: true, interactive: false,
                        icon: fn_arrowIcon(c_brg, c_color),
                    });
                    this.m_layers.set(c_akey, c_arrow);
                    c_arrow.addTo(p_map);
                } else {
                    c_arrow.setLatLng(fn_ll(c_at));
                    c_arrow.setIcon(fn_arrowIcon(c_brg, c_color));
                }
            }
        });

        /* ---- the "S" flight-start marker ---- */
        if (p_draw.items.length > 0) {
            const c_skey = `${p_key}:s`;
            c_seen.add(c_skey);
            let c_s = this.m_layers.get(c_skey);
            if (c_s === undefined) {
                c_s = L.marker(fn_ll(p_draw.items[0].pos), {
                    pmIgnore: true, interactive: false, icon: fn_startIcon(),
                });
                this.m_layers.set(c_skey, c_s);
                c_s.addTo(p_map);
            } else {
                c_s.setLatLng(fn_ll(p_draw.items[0].pos));
            }
        }
    }

    /** hover footprint (camera mode): the image rectangle at the cursor. */
    fn_laneHover(p_event, p_line) {
        const c_info = p_line?.m_patDraw;
        const c_step = c_info?.draw?.step;
        if (c_step === null || c_step === undefined || c_step.footprint === undefined) return;
        const c_ll = [p_event.latlng.lat, p_event.latlng.lng];
        const c_pts = c_info.lane.pts;
        let c_brg = fn_patternHeading(c_step) ?? 0;
        let c_best = Infinity;
        for (let i = 1; i < c_pts.length; ++i) {
            const a = c_pts[i - 1];
            const b = c_pts[i];
            const mx = (a[0] + b[0]) / 2;
            const my = (a[1] + b[1]) / 2;
            const d = (mx - c_ll[0]) * (mx - c_ll[0]) + (my - c_ll[1]) * (my - c_ll[1]);
            if (d < c_best) {
                c_best = d;
                c_brg = fn_bearing(a, b);
            }
        }
        const c_ring = fn_patternFootprintRect(c_step, c_ll, c_brg);
        if (c_ring === null) return;
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined) return;
        if (this.m_footprint === null) {
            this.m_footprint = L.polygon([], {
                pmIgnore: true, interactive: false, color: '#8e24aa',
                weight: 1, dashArray: '3 3', fillColor: '#8e24aa', fillOpacity: 0.12,
            });
            this.m_footprint.addTo(c_map);
        }
        this.m_footprint.setLatLngs(c_ring.map(fn_ll));
        this.m_footprint.bringToFront();
    }

    fn_hideFootprint() {
        if (this.m_footprint !== null) {
            js_leafletmap.fn_hideItem(this.m_footprint);
            this.m_footprint = null;
        }
    }

    /* -------------------------------------------------------------- *
     *  Edit handles (the selected pattern)                            *
     * -------------------------------------------------------------- */

    /** vertices / midpoints / center / radius / rotate for the selection. */
    fn_syncHandles(p_map, p_draw) {
        const c_seen = this.m_seen;
        const c_color = fn_patternColor(`${p_draw.role}.${p_draw.mission}.${p_draw.id}`);
        const c_step = p_draw.step;
        const c_ref = { role: p_draw.role, mid: p_draw.mission, index: p_draw.index };
        const fn_marker = (p_key, p_ll, p_icon, p_tooltip) => {
            c_seen.add(p_key);
            let c_mark = this.m_handles.get(p_key);
            if (c_mark === undefined) {
                fn_ensureHandlePane(p_map);
                c_mark = L.marker(fn_ll(p_ll), {
                    pmIgnore: true, draggable: true, icon: p_icon, pane: CONST_HANDLE_PANE,
                });
                this.m_handles.set(p_key, c_mark);
                c_mark.addTo(p_map);
            } else {
                if (!this.m_dragging.has(p_key)) c_mark.setLatLng(fn_ll(p_ll));
                c_mark.setIcon(p_icon);
            }
            if (p_tooltip !== undefined) {
                if (c_mark.getTooltip()) c_mark.setTooltipContent(p_tooltip);
                else c_mark.bindTooltip(p_tooltip, { sticky: true });
            }
            return c_mark;
        };

        /* ---- authored vertices: drag / insert / right-click delete ---- */
        const c_pts = fn_patternVertices(c_step);
        if (c_pts.length > 0) {
            const c_isPoly = (c_step.pattern === 'survey');
            const c_n = c_isPoly ? c_pts.length : c_pts.length - 1;
            c_pts.forEach((c_p, c_i) => {
                const c_key = `hnd:v:${c_i}`;
                const c_selV = this.m_selVertex !== null
                    && this.m_selVertex.role === c_ref.role
                    && this.m_selVertex.mission === c_ref.mid
                    && this.m_selVertex.index === c_ref.index
                    && this.m_selVertex.vertex === c_i;
                const c_mark = fn_marker(c_key, c_p, fn_vertexIcon(c_color, c_selV),
                    fn_t('patVertexTip', 'vertex {{n}} — drag; right-click deletes; Delete key removes the selected one', { n: c_i + 1 }));
                if (c_mark.m_patHandlers !== true) {
                    c_mark.m_patHandlers = true;
                    c_mark.on('dragstart', () => this.m_dragging.add(c_mark.m_patKey));
                    c_mark.on('click', () => {
                        const r = c_mark.m_patRef;
                        this.m_selVertex = {
                            role: r.role, mission: r.mid, index: r.index, vertex: c_mark.m_patIndex,
                        };
                        this.fn_notify();
                    });
                    c_mark.on('contextmenu', (e) => {
                        L.DomEvent.stopPropagation(e);
                        const r = c_mark.m_patRef;
                        const c_st = this.fn_stepAt(r.role, r.mid, r.index);
                        if (c_st === null) return;
                        const c_patch = fn_patternDeleteVertex(c_st, c_mark.m_patIndex);
                        if (c_patch === null) return;
                        this.fn_dispatch({
                            type: 'updateStep', role: r.role, mission: r.mid,
                            index: r.index, patch: c_patch,
                        });
                    });
                    c_mark.on('dragend', () => {
                        this.m_dragging.delete(c_mark.m_patKey);
                        const r = c_mark.m_patRef;
                        const c_st = this.fn_stepAt(r.role, r.mid, r.index);
                        if (c_st === null) return;
                        const c_ll = c_mark.getLatLng();
                        const c_patch = fn_patternVertexPatch(c_st, c_mark.m_patIndex, [c_ll.lat, c_ll.lng]);
                        if (c_patch === null) return;
                        this.fn_dispatch({
                            type: 'updateStep', role: r.role, mission: r.mid,
                            index: r.index, patch: c_patch,
                        });
                    });
                }
                c_mark.m_patRef = c_ref;
                c_mark.m_patIndex = c_i;
                c_mark.m_patKey = c_key;
            });
            // midpoint "+" handles: click inserts a vertex on that edge
            for (let i = 0; i < c_n; ++i) {
                const c_a = c_pts[i];
                const c_b = c_pts[(i + 1) % c_pts.length];
                const c_key = `hnd:m:${i}`;
                const c_mark = fn_marker(c_key,
                    [(c_a[0] + c_b[0]) / 2, (c_a[1] + c_b[1]) / 2], fn_midIcon(c_color),
                    fn_t('patMidTip', 'insert a vertex'));
                c_mark.dragging?.disable();
                if (c_mark.m_patHandlers !== true) {
                    c_mark.m_patHandlers = true;
                    c_mark.on('click', (e) => {
                        L.DomEvent.stopPropagation(e);
                        const r = c_mark.m_patRef;
                        const c_st = this.fn_stepAt(r.role, r.mid, r.index);
                        if (c_st === null) return;
                        const c_ll = c_mark.getLatLng();
                        const c_patch = fn_patternInsertVertex(c_st, c_mark.m_patIndex, [c_ll.lat, c_ll.lng]);
                        if (c_patch === null) return;
                        this.fn_dispatch({
                            type: 'updateStep', role: r.role, mission: r.mid,
                            index: r.index, patch: c_patch,
                        });
                    });
                }
                c_mark.m_patRef = c_ref;
                c_mark.m_patIndex = i;
            }
        }

        /* ---- orbit / expanding_square: center + radius handles ---- */
        if (Array.isArray(c_step.center)) {
            const c_cmark = fn_marker('hnd:c', c_step.center, fn_centerIcon(c_color),
                fn_t('patCenterTip', 'center — drag to move'));
            if (c_cmark.m_patHandlers !== true) {
                c_cmark.m_patHandlers = true;
                c_cmark.on('dragstart', () => this.m_dragging.add(c_cmark.m_patKey));
                c_cmark.on('dragend', () => {
                    this.m_dragging.delete(c_cmark.m_patKey);
                    const r = c_cmark.m_patRef;
                    const c_ll = c_cmark.getLatLng();
                    this.fn_dispatch({
                        type: 'updateStep', role: r.role, mission: r.mid,
                        index: r.index, patch: fn_patternCenterPatch(c_step, [c_ll.lat, c_ll.lng]),
                    });
                });
            }
            c_cmark.m_patRef = c_ref;
            c_cmark.m_patKey = 'hnd:c';

            const c_r = (c_step.pattern === 'orbit') ? c_step.r : c_step.max_r;
            if (typeof c_r === 'number' && c_r > 0) {
                const c_rpos = fn_offset(c_step.center, 90, c_r);
                const c_rmark = fn_marker('hnd:r', c_rpos, fn_radiusIcon(),
                    fn_t('patRadiusTip', 'radius — drag to resize'));
                if (c_rmark.m_patHandlers !== true) {
                    c_rmark.m_patHandlers = true;
                    c_rmark.on('dragstart', () => this.m_dragging.add(c_rmark.m_patKey));
                    c_rmark.on('dragend', () => {
                        this.m_dragging.delete(c_rmark.m_patKey);
                        const r = c_rmark.m_patRef;
                        const c_st = this.fn_stepAt(r.role, r.mid, r.index);
                        if (c_st === null) return;
                        const c_ll = c_rmark.getLatLng();
                        const c_patch = fn_patternRadiusPatch(c_st, [c_ll.lat, c_ll.lng]);
                        if (c_patch === null) return;
                        this.fn_dispatch({
                            type: 'updateStep', role: r.role, mission: r.mid,
                            index: r.index, patch: c_patch,
                        });
                    });
                }
                c_rmark.m_patRef = c_ref;
                c_rmark.m_patKey = 'hnd:r';
            }
        }

        /* ---- the heading rotate handle (survey / expanding_square) ---- */
        if (c_step.pattern === 'survey' || c_step.pattern === 'expanding_square') {
            const c_anchor = fn_patternAnchor(c_step);
            const c_heading = fn_patternHeading(c_step) ?? 0;
            let c_reach = CONST_HANDLE_PAD_M;
            for (const c_p of fn_patternVertices(c_step)) {
                const c_d = (c_anchor !== null) ? fn_dist(c_anchor, c_p) : 0;
                if (c_d > c_reach) c_reach = c_d;
            }
            if (c_step.pattern === 'expanding_square' && typeof c_step.max_r === 'number') {
                c_reach = Math.max(c_reach, c_step.max_r);
            }
            if (c_anchor !== null) {
                const c_hpos = fn_offset(c_anchor, c_heading, c_reach + CONST_HANDLE_PAD_M);
                const c_hmark = fn_marker('hnd:h', c_hpos, fn_rotateIcon(),
                    fn_t('patRotateTip', 'heading {{deg}}° — drag to rotate the lanes', { deg: Math.round(c_heading) }));
                if (c_hmark.m_patHandlers !== true) {
                    c_hmark.m_patHandlers = true;
                    c_hmark.on('dragstart', () => this.m_dragging.add(c_hmark.m_patKey));
                    c_hmark.on('dragend', () => {
                        this.m_dragging.delete(c_hmark.m_patKey);
                        const r = c_hmark.m_patRef;
                        const c_st = this.fn_stepAt(r.role, r.mid, r.index);
                        if (c_st === null) return;
                        const c_ll = c_hmark.getLatLng();
                        const c_patch = fn_patternHeadingPatch(c_st, [c_ll.lat, c_ll.lng]);
                        if (c_patch === null) return;
                        this.fn_dispatch({
                            type: 'updateStep', role: r.role, mission: r.mid,
                            index: r.index, patch: c_patch,
                        });
                    });
                }
                c_hmark.m_patRef = c_ref;
                c_hmark.m_patKey = 'hnd:h';
                // the anchor→handle spoke makes the heading legible
                const c_skey = `pat:${p_draw.role}.${p_draw.mission}.${p_draw.index}:spoke`;
                c_seen.add(c_skey);
                let c_spoke = this.m_layers.get(c_skey);
                if (c_spoke === undefined) {
                    c_spoke = L.polyline([], { pmIgnore: true, interactive: false });
                    this.m_layers.set(c_skey, c_spoke);
                    c_spoke.addTo(p_map);
                }
                c_spoke.setLatLngs([fn_ll(c_anchor), fn_ll(c_hpos)]);
                c_spoke.setStyle({ color: c_color, weight: 1.5, dashArray: '3 4', opacity: 0.8 });
            }
        }
    }

    /* -------------------------------------------------------------- *
     *  Diff + terrain chip + focus                                    *
     * -------------------------------------------------------------- */

    /** drop layers/handles whose key this refresh did not touch. */
    fn_prune() {
        const c_seen = this.m_seen ?? new Set();
        for (const c_g of [this.m_layers, this.m_handles]) {
            for (const [c_key, c_layer] of c_g) {
                if (!c_seen.has(c_key) && !this.m_dragging.has(c_key)) {
                    js_leafletmap.fn_hideItem(c_layer);
                    c_g.delete(c_key);
                }
            }
        }
        this.m_seen = new Set();
    }

    /**
     * TERRAIN_ENABLE of the role's first bound unit: {known:false} when
     * no unit is bound or the parameter was never fetched;
     * {known:true, enabled} when it was.
     */
    fn_terrainInfo(p_role) {
        const c_parties = js_opDeploy.fn_binding()?.[p_role] ?? [];
        let c_unit = null;
        for (const c_party of c_parties) {
            c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit?.(c_party) ?? null;
            if (c_unit !== null) break;
        }
        const c_param = c_unit?.m_FCBParameters?.m_list?.TERRAIN_ENABLE;
        return {
            unit: c_unit?.m_unitName ?? null,
            known: c_param !== null && c_param !== undefined,
            enabled: c_param?.param_value === 1,
        };
    }

    /** centre the map on a pattern (a findings-row click target). */
    fn_focus(p_role, p_mid, p_index) {
        const c_map = js_leafletmap.m_Map;
        const c_op = this.fn_viewOp();
        if (c_map === null || c_map === undefined || c_op === null) return;
        const c_mission = c_op.missions?.[p_role]?.[p_mid];
        const c_draw = fn_patternDraw(c_op, p_role, p_mid, p_index);
        const c_pts = [];
        if (c_draw !== null && c_draw !== undefined) {
            for (const c_lane of c_draw.lanes) c_pts.push(...c_lane.pts);
            for (const c_t of c_draw.transits) c_pts.push(c_t.a, c_t.b);
        }
        if (c_pts.length === 0) {
            const c_step = fn_patternStep(c_mission?.steps?.[p_index]);
            if (c_step !== null) {
                c_pts.push(...fn_patternVertices(c_step));
                if (Array.isArray(c_step.center)) c_pts.push(c_step.center);
            }
        }
        if (c_pts.length === 0) return;
        c_map.fitBounds(L.latLngBounds(c_pts.map(fn_ll)).pad(0.15));
    }
}

export const js_patternLayer = new ClssPatternLayer();
