/**
 * TASK-P6-03 — js_opMapEditor: the operation Map layer manager.
 *
 * One impure module owns every Leaflet artefact the Map workspace tab
 * draws. It projects the typed op document through
 * core/mission/workspace/mapProjection.ts (pure — nothing Leaflet leaks
 * into the core) and diffs the result onto the map: mission polylines
 * + draggable step markers, hold pins with timeout labels, the editable
 * op area + fences, static-role baselocations, SU-04 mast footprints,
 * verifier finding markers, and the template anchor preview.
 *
 * EVERY operation mutation is one store action — a drag is updateStep,
 * an area pm:edit is setArea, a fence pm:edit is setFence, a context
 * action is addStep/deleteStep — so undo/redo, the store audit trail,
 * and live revalidation work for map edits exactly as for panel edits.
 * The document NEVER lives in a view copy: a refused dispatch leaves the
 * store's op untouched and the next refresh repaints the authoritative
 * geometry over whatever Leaflet drew.
 *
 * The editor only runs while the workspace Map tab is active
 * (fn_setActive). Preview inputs (anchor, n, unc) are UI state here —
 * they are not op data.
 */
import L from 'leaflet';

import i18n from '../i18n.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_operation } from './js_operation.js';
import { js_opStore } from '../core/mission/workspace/opStore';
import { js_opVerify } from './js_opVerify.js';
import { js_opDeploy } from './js_opDeploy.js';
import { js_fleetRoster } from '../fleet/js_fleetRoster.js';
import * as js_session from '../state/session.js';
import { js_dialogs } from '../app/dialogService.js';
import { fn_isStaticUnit } from '../core/mission/vehicleClass';
import { fn_missionIsSensor } from '../core/mission/validate';
import { fn_itemRuns } from '../core/mission/verify/geometry';
import { fn_roleVehicle, fn_rolePackage } from '../core/mission/verify/estimate';
import { fn_isGroundStartMission } from '../core/mission/verify/flight';
import {
    fn_anchorPreview, ANCHOR_PREVIEW_DEFAULT_SPEED_MPS,
} from '../core/mission/workspace/anchorPreview';
import {
    fn_mapMissions, fn_mapMissionDraw, fn_mapArea, fn_mapFences, fn_mapStepEmits, fn_navIconUrl,
    fn_mapColorComplement,
    fn_mapStaticRoles, fn_mapFindings, fn_mapDragPatch, fn_mapInsertIndex,
    fn_mapNewWpStep, fn_mapNewStepId, fn_mapInferAlt, fn_mapAnchorDefault, fn_mastFootprint,
    fn_mapNewFenceId, fn_homePlacePos, fn_opWithDetached, CONST_DETACHED_ROLE,
} from '../core/mission/workspace/mapProjection';
import { fn_opFencePathStyle } from './js_op_fence.js';
import { js_patternLayer } from './js_pattern_layer.js';

/** map/preview debounce — spec: ~150 ms after the last input change. */
const CONST_PREVIEW_DEBOUNCE_MS = 150;
/** bounded attach retries while the Leaflet map is still initialising. */
const CONST_ATTACH_RETRY_MS = 300;
const CONST_ATTACH_MAX_RETRIES = 20;

/** deterministic preview party colors (sector i / party-sorted order). */
const CONST_PREVIEW_COLORS = [
    '#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4',
    '#f032e6', '#469990', '#9a6324', '#800000', '#000075', '#a9a9a9',
];

const CONST_HOLD_ICON = '/images/location_gy_32x32.png';
const CONST_STATIC_ICON = '/images/antenna.png';
const CONST_ANCHOR_ICON = '/images/destination_g_32x32.png';
const CONST_HOME_ICON = '/images/home_b_24x24.png';
const CONST_FINDING_ERR_ICON = '/images/circle-bolt_r.png';
// MP-0384 — a drag pressed on a finding takes the waypoint within this distance
const CONST_FINDING_DRAG_PX = 30;
// MP-0395 — the map's own controls and popups are not a touch on the map
const CONST_MAP_CHROME = '.leaflet-control, .leaflet-popup';
const CONST_MAP_TAP_PX = 5;
const CONST_FINDING_WARN_ICON = '/images/circle-bolt_g.png';

/** the fence types the draw tools can create (panel toolbar + menu). */
const CONST_FENCE_DRAW_KINDS = {
    Polygon: { shape: 'polygon', key: 'points' },
    Circle: { shape: 'circle', key: 'circle' },
    Line: { shape: 'poly', key: 'line' },
};

function fn_partyPreviewColor(p_index) {
    return CONST_PREVIEW_COLORS[((p_index % CONST_PREVIEW_COLORS.length)
        + CONST_PREVIEW_COLORS.length) % CONST_PREVIEW_COLORS.length];
}

/** a Leaflet [lat,lng] tuple from a core LatLng. */
function fn_ll(p_pos) {
    return [p_pos[0], p_pos[1]];
}

/** escape user/model text that lands inside tooltip HTML. */
function fn_esc(p_s) {
    return String(p_s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** opWorkspace-bundle lookup with an English fallback. */
function fn_t(p_key, p_default, p_params) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default, ...(p_params ?? {}) });
}

/**
 * MP-0537 — the steps the Map step tools create. A positioned tool takes
 * the map click in p_ll; 'rtl' carries none. 'hover' is the authored
 * wp + gate pair the operation format already supports — one addStep
 * action lands both, so undo removes them together.
 */
export function fn_mapStepToolSteps(p_mission, p_kind, p_ll, p_opts = {}) {
    if (p_kind === 'rtl') {
        return [{ id: fn_mapNewStepId(p_mission, 'rtl'), nav: 'rtl' }];
    }
    const c_wp = fn_mapNewWpStep(p_mission, p_ll);
    const c_pos = c_wp.pos;
    const c_xy = [c_pos[0], c_pos[1]];
    switch (p_kind) {
        case 'takeoff':
            return [{
                id: fn_mapNewStepId(p_mission, 'takeoff'), nav: 'takeoff',
                pos: c_xy, alt: fn_mapInferAlt(p_mission, 50),
            }];
        case 'land':
            return [{ id: fn_mapNewStepId(p_mission, 'land'), nav: 'land', pos: c_xy }];
        case 'loiter':
            return [{
                id: fn_mapNewStepId(p_mission, 'loiter'), nav: 'loiter',
                pos: c_pos, time: 60,
            }];
        case 'hover':
            return [
                c_wp,
                {
                    id: fn_mapNewStepId(p_mission, 'hover'),
                    gate: { event: p_opts.event },
                    timeout: 3600,
                    on_timeout: 'hold',
                },
            ];
        default:
            return [c_wp];
    }
}

/** nav-kind marker artwork: the pin stays for plain waypoints. */
function fn_navStepIconUrl(p_color, p_kind) {
    const c_glyph = {
        takeoff: '↑', land: '↓', loiter: '↻', rtl: '⌂',
    }[p_kind];
    if (c_glyph === undefined) return fn_navIconUrl(p_color);
    const c_svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
        + `<circle cx="16" cy="16" r="13" fill="${fn_mapColorComplement(p_color)}" stroke="#fff" stroke-width="2"/>`
        + `<text x="16" y="22" text-anchor="middle" font-size="17" font-weight="700" fill="#fff">${c_glyph}</text>`
        + '</svg>';
    return `data:image/svg+xml,${encodeURIComponent(c_svg)}`;
}

/** MP-0535 — role vehicles that get the automatic takeoff on a ground start. */
const CONST_AUTO_TAKEOFF = new Set(['copter', 'any']);

/**
 * MP-0535 — the read-only start/end badges of one flight mission:
 *   takeoff  a takeoff step with no own position (the seeded one) draws
 *            at the launch point with its height ('↑ 40 m');
 *   auto     a ground-start mission with no takeoff (MP-0536 inserts a
 *            hidden takeoff there) draws '↑ auto' at the launch point —
 *            only on a role that takes off (CONST_AUTO_TAKEOFF): a rover
 *            or boat also starts on the ground, but it never lifts off;
 *   end      the mission end: land '↓' at the last point, rtl '⌂' at
 *            home, hold '⏸' at the last point — skipped when the last
 *            nav step already is that land or rtl step.
 * The launch point is the role's home place, else the first positioned
 * mark. Pure: returns [{kind, glyph, label, pos}], no Leaflet.
 */
export function fn_mapEndpointBadges(p_op, p_grp) {
    const c_out = [];
    const c_mission = p_op?.missions?.[p_grp.role]?.[p_grp.mission];
    if (c_mission === null || typeof c_mission !== 'object' || !Array.isArray(c_mission.steps)) return c_out;
    const c_navMarks = (p_grp.marks ?? []).filter((m) => m.kind === 'nav' && m.ownPos !== false);
    const c_home = fn_homePlacePos(p_op, p_grp.role);
    const c_launch = c_home ?? c_navMarks[0]?.pos;
    const c_last = c_navMarks[c_navMarks.length - 1]?.pos;
    const c_navs = c_mission.steps.filter((s) => s !== null && typeof s === 'object' && typeof s.nav === 'string');
    if (c_navs.length === 0) return c_out;
    const c_first = c_navs[0];
    if (c_first.nav === 'takeoff') {
        if (!Array.isArray(c_first.pos) && c_launch !== undefined) {
            c_out.push({ kind: 'takeoff', glyph: '↑',
                label: typeof c_first.alt === 'number' ? `↑ ${c_first.alt} m` : '↑', pos: c_launch });
        }
    } else if (CONST_AUTO_TAKEOFF.has(p_op?.roles?.[p_grp.role]?.vehicle ?? 'any')
        && fn_isGroundStartMission(c_mission, p_op?.roles?.[p_grp.role]) && c_launch !== undefined) {
        c_out.push({ kind: 'auto', glyph: '↑', label: fn_t('mapBadgeAuto', '↑ auto'), pos: c_launch });
    }
    const c_lastNav = c_navs[c_navs.length - 1].nav;
    if (c_lastNav === 'land' || c_lastNav === 'rtl') return c_out;
    if (c_mission.end === 'land' && c_last !== undefined) {
        c_out.push({ kind: 'end', glyph: '↓', label: fn_t('mapBadgeEndLand', 'end: land'), pos: c_last });
    } else if (c_mission.end === 'rtl' && (c_home ?? c_last) !== undefined) {
        c_out.push({ kind: 'end', glyph: '⌂', label: fn_t('mapBadgeEndRtl', 'end: return home'), pos: c_home ?? c_last });
    } else if (c_mission.end === 'hold' && c_last !== undefined) {
        c_out.push({ kind: 'end', glyph: '⏸', label: fn_t('mapBadgeEndHold', 'end: hover'), pos: c_last });
    }
    return c_out;
}

/** MP-0535 — badge artwork: a smaller dashed ring, so it never reads as a step. */
function fn_badgeIconUrl(p_color, p_glyph) {
    const c_svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
        + `<circle cx="16" cy="16" r="12" fill="${fn_mapColorComplement(p_color)}" fill-opacity="0.75" `
        + 'stroke="#fff" stroke-width="2" stroke-dasharray="4 3"/>'
        + `<text x="16" y="22" text-anchor="middle" font-size="16" font-weight="700" fill="#fff">${p_glyph}</text>`
        + '</svg>';
    return `data:image/svg+xml,${encodeURIComponent(c_svg)}`;
}

/* mapPopupService loads lazily: statically it drags layoutStore and the
 * 3-D map adapter (js_mapboxVendor → window.mapboxgl) into every context
 * that imports this module — including jsdom test suites and the
 * read-only fence view. The popup only exists once a real map does. */
let c_mapPopupService = null;
function fn_popupService() {
    if (c_mapPopupService === null) {
        // eslint-disable-next-line global-require
        c_mapPopupService = require('../services/map/mapPopupService.js').mapPopupService;
    }
    return c_mapPopupService;
}

export class ClssOpMapEditor {
    constructor() {
        this.m_active = false;
        this.m_attached = false;
        this.m_attachRetries = 0;
        this.m_attachTimer = null;
        this.m_unsubStore = null;

        // Leaflet groups — diffed each refresh, never rebuilt wholesale.
        this.m_tracks = new Map();      // `trk:<role>.<mid>` -> L.polyline
        this.m_steps = new Map();       // `stp:<role>.<mid>.<idx>` -> L.marker
        this.m_holds = new Map();       // `hld:<role>.<mid>.<idx>` -> L.marker
        this.m_patterns = new Map();    // `pat:<role>.<mid>.<idx>` -> L.layer (P6-03B)
        this.m_endpoints = new Map();   // `ept:<role>.<mid>.<kind>` -> L.marker (MP-0535)
        this.m_fences = new Map();      // `fnc:<id>` -> L.layer
        this.m_area = null;             // the editable op-area polygon
        this.m_areaTooltips = [];
        this.m_statics = new Map();     // `stc:<role>.<party>` -> L.marker
        this.m_footprints = new Map();  // `ftp:<role>.<party>` -> L.polygon
        this.m_findings = new Map();    // finding key -> L.marker
        this.m_preview = new Map();     // `pv:*` -> L.layer
        this.m_tplPv = [];              // Library template-preview ghost layers
        this.m_tplPvDoc = null;         // {op, role?, mission?} — re-drawn on re-activation
        this.m_paramPick = null;        // armed Library param capture {cb}
        this.m_paramGhosts = new Map(); // Library param name -> {sig, layer}

        // preview inputs are editor UI state, NOT op data.
        this.m_pv = {
            active: false, role: null, mission: null,
            anchor: null, n: null, unc_m: 0, cls: 'person',
            pkg: null, pkg_op: null, result: null,
            timer: null, elapsed_ms: null, seq: 0,
        };

        // markers being dragged — refresh skips them until dragend.
        this.m_dragging = new Set();

        // diagnostics of the last refused store dispatch (panel display).
        this.m_diag = null;

        // a P5-06 "Preview this case" click while the Map tab is hidden
        // is stashed here and applied on the next activation.
        this.m_pendingCase = null;

        // what is being drawn right now (null = no draw); the panel names it
        this.m_drawLabel = null;
        this.m_drawNext = null;
        // an armed MP-0537 step tool (Marker draw), null = the plain waypoint tool
        this.m_stepTool = null;

        this.f_onContextMenu = (e) => this.fn_onMapContextMenu(e);
        this.f_onDrawStart = (e) => this.fn_setDrawLabel(this.m_drawNext ?? e?.shape ?? '');
        this.f_onDrawEnd = () => {
            this.m_stepTool = null;
            this.fn_setDrawLabel(null);
        };
        this.f_onStore = () => this.fn_refresh();
        this.f_onCase = (_me, e) => this.fn_applyCase(e);
        this.f_onShapeCreated = (_me, layer) => this.fn_onShapeCreated(layer);
        this.f_onToolbarDraw = (_me, layer) => this.fn_onToolbarDraw(layer);
        this.f_onUnit = () => this.fn_refresh();
        this.f_onVerify = () => this.fn_refresh();
        this.f_onUnbinding = () => this.fn_setActive(false);
        // MP-0395 — the workspace's "the map was touched" callback
        this.m_onMapTouch = null;
        this.m_pressPt = null;
        this.f_onMapPress = (e) => this.fn_onMapPress(e);
        this.f_onMapTap = (e) => this.fn_onMapTap(e);

        // subscribed for the module's life — a counterexample link must
        // not be dropped just because the Map tab is not on top, and a
        // draw finished after a tab switch still needs its scaffolding
        // shape hidden.
        js_eventEmitter.fn_subscribe(js_event.EE_templatePreviewCase, this, this.f_onCase);
        js_eventEmitter.fn_subscribe(js_event.EE_opMapShapeCreated, this, this.f_onShapeCreated);
        // the map stays visible beside every workspace tab, so the geoman
        // toolbar can finish a draw while the Map tab is not on top
        js_eventEmitter.fn_subscribe(js_event.EE_onShapeCreated, this, this.f_onToolbarDraw);
    }

    /* -------------------------------------------------------------- *
     *  Lifecycle                                                       *
     * -------------------------------------------------------------- */

    fn_isActive() {
        return this.m_active;
    }

    /**
     * The workspace Map tab toggles this. Activation subscribes the store
     * + map events and paints; deactivation removes every editor layer so
     * the classic views (fence view etc.) own the map again.
     */
    fn_setActive(p_active) {
        const c_want = (p_active === true);
        if (c_want === this.m_active) return;
        this.m_active = c_want;
        if (c_want) {
            this.m_unsubStore = js_opStore.fn_subscribe(this.f_onStore);
            js_eventEmitter.fn_subscribe(js_event.EE_unitAdded, this, this.f_onUnit);
            js_eventEmitter.fn_subscribe(js_event.EE_unitRemoved, this, this.f_onUnit);
            js_eventEmitter.fn_subscribe(js_event.EE_unitUpdated, this, this.f_onUnit);
            js_eventEmitter.fn_subscribe(js_event.EE_unitNavUpdated, this, this.f_onUnit);
            js_eventEmitter.fn_subscribe(js_event.EE_opVerifyUpdated, this, this.f_onVerify);
            // P6-03B — the pattern layer shares this dispatch so every
            // gesture is one store action on the same undo trail.
            js_patternLayer.fn_setActive(true, (p_action) => this.fn_dispatchOp(p_action));
            this.m_attachRetries = 0;
            this.fn_attach();
            this.fn_refresh();
            // a Library template ghost survives tab round-trips — its
            // layers were swept by fn_clearAll, redraw from the kept doc
            // (no refit: the user's map position is theirs)
            this.fn_drawTemplatePreview(false);
            if (this.m_pendingCase !== null) {
                const c_case = this.m_pendingCase;
                this.m_pendingCase = null;
                this.fn_applyCase(c_case);
            }
        } else {
            js_patternLayer.fn_setActive(false);
            this.fn_detach();
            this.fn_clearAll();
            if (this.m_unsubStore !== null && this.m_unsubStore !== undefined) {
                this.m_unsubStore();
                this.m_unsubStore = null;
            }
            js_eventEmitter.fn_unsubscribe(js_event.EE_unitAdded, this);
            js_eventEmitter.fn_unsubscribe(js_event.EE_unitRemoved, this);
            js_eventEmitter.fn_unsubscribe(js_event.EE_unitUpdated, this);
            js_eventEmitter.fn_unsubscribe(js_event.EE_unitNavUpdated, this);
            js_eventEmitter.fn_unsubscribe(js_event.EE_opVerifyUpdated, this);
            this.fn_resetPreview();
            this.m_diag = null;
            // the classic fence/alloc views repaint once the editor leaves
            js_eventEmitter.fn_dispatch(js_event.EE_opMapEditorChanged, { active: false });
        }
    }

    /** bind map-level handlers once the Leaflet map exists. */
    fn_attach() {
        const c_map = js_leafletmap.m_Map;
        if (this.m_attached) return;
        if (c_map === null || c_map === undefined || js_leafletmap.m_isMapInit !== true) {
            if (this.m_attachRetries < CONST_ATTACH_MAX_RETRIES) {
                ++this.m_attachRetries;
                this.m_attachTimer = setTimeout(() => this.fn_attach(), CONST_ATTACH_RETRY_MS);
            }
            return;
        }
        c_map.on('contextmenu', this.f_onContextMenu);
        c_map.on('pm:drawstart', this.f_onDrawStart);
        c_map.on('pm:drawend', this.f_onDrawEnd);
        // capture phase: layers may stop Leaflet's propagation before the map sees it
        const c_box = c_map.getContainer();
        c_box.addEventListener('mousedown', this.f_onMapPress, true);
        c_box.addEventListener('click', this.f_onMapTap, true);
        c_box.addEventListener('contextmenu', this.f_onMapTap, true);
        // a static role refuses at draw time (fn_onToolbarMarker), so the
        // marker tool stays on
        js_leafletmap.fn_enableDrawMarker(true);
        this.m_attached = true;
    }

    fn_detach() {
        if (this.m_attachTimer !== null) {
            clearTimeout(this.m_attachTimer);
            this.m_attachTimer = null;
        }
        this.m_attachRetries = 0;
        const c_map = js_leafletmap.m_Map;
        if (c_map !== null && c_map !== undefined) {
            c_map.off('contextmenu', this.f_onContextMenu);
            c_map.off('pm:drawstart', this.f_onDrawStart);
            c_map.off('pm:drawend', this.f_onDrawEnd);
            const c_box = c_map.getContainer();
            c_box.removeEventListener('mousedown', this.f_onMapPress, true);
            c_box.removeEventListener('click', this.f_onMapTap, true);
            c_box.removeEventListener('contextmenu', this.f_onMapTap, true);
        }
        this.m_attached = false;
    }

    /** MP-0395 — p_fn runs when the map is touched; the workspace opens the Map tab. */
    fn_setOnMapTouch(p_fn) {
        this.m_onMapTouch = p_fn;
    }

    /** a Library or Places pick owns the map: it must not change the tab under it. */
    fn_mapTouched() {
        if (this.m_paramPick !== null || js_leafletmap.m_pickCancel != null) return;
        this.m_onMapTouch?.();
    }

    /** a marker opens the tab on press, so a drag started from another tab shows its editor. */
    fn_onMapPress(p_event) {
        this.m_pressPt = [p_event.clientX, p_event.clientY];
        if (p_event.target.closest?.(CONST_MAP_CHROME) != null) return;
        if (p_event.target.closest?.('.leaflet-marker-icon') != null) this.fn_mapTouched();
    }

    /** a click counts unless the press moved: that was a pan, and the release is not a touch. */
    fn_onMapTap(p_event) {
        if (p_event.target.closest?.(CONST_MAP_CHROME) != null) return;
        const c_pt = this.m_pressPt;
        if (p_event.type === 'click' && c_pt !== null
            && Math.hypot(p_event.clientX - c_pt[0], p_event.clientY - c_pt[1]) > CONST_MAP_TAP_PX) return;
        this.fn_mapTouched();
    }

    /* -------------------------------------------------------------- *
     *  Store dispatch + diagnostics                                    *
     * -------------------------------------------------------------- */

    /**
     * One named store action per edit — the undo trail. A refusal keeps
     * the op untouched; the message lands in m_diag for the panel and the
     * refresh repaints the authoritative geometry.
     */
    fn_dispatchOp(p_action) {
        return this.fn_recordResult(js_operation.fn_dispatchEdit(p_action));
    }

    /**
     * Record an edit result (store action or classic-path edit) into
     * m_diag, tell the panel, and repaint — the tail of fn_dispatchOp,
     * shared by edits that cannot go through a store action.
     */
    fn_recordResult(c_res) {
        if (c_res !== null && typeof c_res === 'object' && c_res.ok === true) {
            this.m_diag = null;
        } else {
            const c_errors = (c_res !== null && typeof c_res === 'object'
                && Array.isArray(c_res.errors)) ? c_res.errors : [];
            this.m_diag = {
                errors: c_errors.map((d) => (d !== null && typeof d === 'object'
                    ? `${d.path !== '' && d.path !== undefined ? `${d.path} — ` : ''}${d.message ?? 'refused'}`
                    : String(d))),
                warnings: (c_res !== null && typeof c_res === 'object'
                    && Array.isArray(c_res.warnings)) ? c_res.warnings : [],
            };
        }
        js_eventEmitter.fn_dispatch(js_event.EE_opMapEditorChanged, { diag: this.m_diag });
        this.fn_refresh();
        return c_res;
    }

    /**
     * Delete one mission from a row: a detached draft drops out of the
     * bucket through the store action, a document mission takes the
     * classic js_operation.fn_deleteMission path (it also drops the role
     * when it was the role's last mission). Either refusal lands in m_diag.
     */
    fn_deleteMission(p_role, p_id) {
        const c_res = (p_role === CONST_DETACHED_ROLE)
            ? js_operation.fn_dispatchEdit({ type: 'deleteMission', role: p_role, id: p_id })
            : js_operation.fn_deleteMission(p_role, p_id);
        return this.fn_recordResult(c_res);
    }

    /** diagnostics of the last refused edit (null when clean). */
    fn_diag() {
        return this.m_diag;
    }

    /** tell the workspace panel the preview/diag surface changed. */
    fn_notifyChanged() {
        js_eventEmitter.fn_dispatch(js_event.EE_opMapEditorChanged, { active: this.m_active });
    }

    /* -------------------------------------------------------------- *
     *  Refresh — diff the projection onto Leaflet                      *
     * -------------------------------------------------------------- */

    fn_refresh() {
        if (!this.m_active) return;
        // repainting would setIcon the dragged marker, which replaces its
        // drag handler and loses the dragend; dragend's commit refreshes
        if (this.m_dragging.size > 0) return;
        // the Leaflet map may still be initialising — every refresh restarts
        // the bounded attach retry, so a later store change finishes it.
        if (!this.m_attached) { this.m_attachRetries = 0; this.fn_attach(); if (!this.m_attached) return; }
        const c_op = js_operation.m_operation;
        const c_sel = js_opStore.fn_getSnapshot().selection;
        const c_tplDef = c_op?.missions?.[c_sel?.role ?? '']?.[c_sel?.mission ?? ''];
        const c_isTpl = (c_tplDef !== null && typeof c_tplDef === 'object'
            && c_tplDef.gen !== undefined);
        const c_findings = js_opVerify.fn_findings();

        this.fn_syncMissions(c_op, c_sel);
        this.fn_syncArea(c_op);
        this.fn_syncFences(c_op);
        this.fn_syncStatics(c_op);
        this.fn_syncFindings(c_findings, c_op);

        // template selection drives the anchor preview (P5-06 cases land
        // through fn_applyCase with their own anchor/n).
        if (c_isTpl === true && c_op !== null) {
            this.fn_ensurePreview(c_op, c_sel.role, c_sel.mission);
        } else if (this.m_pv.active && this.m_pv.case_mission === undefined) {
            this.fn_resetPreview();
        }
        this.fn_syncPreview();
        // P6-03B — lanes/handles for every pattern step (cached per step).
        js_patternLayer.fn_refresh(fn_opWithDetached(c_op, js_opStore.fn_getSnapshot().detached), c_sel);
    }

    /** drop layers whose key the projection no longer wants. */
    fn_pruneGroup(p_group, p_seen) {
        for (const [c_key, c_layer] of p_group) {
            if (!p_seen.has(c_key)) {
                js_leafletmap.fn_hideItem(c_layer);
                p_group.delete(c_key);
            }
        }
    }

    /* -------------------------------------------------------------- *
     *  Mission tracks + step markers                                   *
     * -------------------------------------------------------------- */

    fn_syncMissions(p_op, p_sel) {
        const c_map = js_leafletmap.m_Map;
        // detached drafts draw like a '_detached' role's missions — the
        // merge is display-only, the document is untouched
        p_op = fn_opWithDetached(p_op, js_opStore.fn_getSnapshot().detached);
        const c_groups = fn_mapMissions(p_op, p_sel ?? undefined);
        const c_seenTrk = new Set();
        const c_seenStp = new Set();
        const c_seenHld = new Set();
        const c_seenPat = new Set();
        const c_seenEpt = new Set();

        for (const c_grp of c_groups) {
            const c_selTop = (c_grp.selected === true);
            const c_editable = (c_grp.editable === true && c_grp.kind === 'flight');
            const c_mKey = `${c_grp.role}.${c_grp.mission}`;

            /* ---- track polylines (one per contiguous run) ---- */
            c_grp.tracks.forEach((c_run, c_runIdx) => {
                const c_trkKey = `trk:${c_mKey}.${c_runIdx}`;
                c_seenTrk.add(c_trkKey);
                let c_track = this.m_tracks.get(c_trkKey);
                if (c_track === undefined) {
                    c_track = L.polyline([], { pmIgnore: true });
                    c_track.m_opGrp = { role: c_grp.role, mid: c_grp.mission, draw: c_grp };
                    c_track.on('click', (e) => {
                        const g = e.target.m_opGrp;
                        js_operation.fn_dispatchEdit({
                            type: 'select',
                            selection: { role: g.role, mission: g.mid },
                        });
                    });
                    c_track.on('contextmenu', (e) => {
                        L.DomEvent.stopPropagation(e);
                        const g = e.target.m_opGrp;
                        this.fn_trackContextMenu(g.draw, e.latlng);
                    });
                    this.m_tracks.set(c_trkKey, c_track);
                    c_track.addTo(c_map);
                }
                c_track.m_opGrp = { role: c_grp.role, mid: c_grp.mission, draw: c_grp };
                c_track.setLatLngs(c_run.map(fn_ll));
                c_track.setStyle({
                    color: c_grp.color, weight: c_selTop ? 4 : 2,
                    opacity: c_selTop ? 0.95 : 0.55,
                    dashArray: c_grp.kind === 'template' ? '8 6' : null,
                });
                // Path has no setZIndex (that's GridLayer/FeatureGroup):
                // stacking for a vector layer is bringToFront/bringToBack.
                if (c_selTop === true) c_track.bringToFront();
                else c_track.bringToBack();
                c_track.bindTooltip(
                    `${c_mKey} — ${fn_t('mapStepsTip', '{{count}} steps', { count: c_grp.marks.length })}`,
                    { sticky: true });
            });

            /* ---- step marks: nav markers + gate/branch hold pins ---- */
            for (const c_it of c_grp.marks) {
                const c_isHold = (c_it.kind === 'gate' || c_it.kind === 'branch');
                const c_key = `${c_isHold ? 'hld' : 'stp'}:${c_mKey}.${c_it.index}`;
                (c_isHold ? c_seenHld : c_seenStp).add(c_key);
                const c_selStep = (c_selTop
                    && p_sel?.step !== null && p_sel?.step !== undefined
                    && p_sel.step === c_it.id);
                // dragging writes pos — nav marks need an own pos; a
                // gate/branch's inherited hold pos becomes explicit. A
                // mark linked to a '@name' place stays put (MP-0307 —
                // the place itself is dragged on its own layer).
                const c_draggable = c_editable
                    && (c_it.ownPos === true || c_isHold)
                    && c_it.place === undefined;
                const c_label = c_isHold
                    ? `${c_it.id}${c_it.holdLabel !== undefined && c_it.holdLabel !== '' ? ` ⏱${c_it.holdLabel}` : ''}`
                    : `${c_it.index + 1}·${c_it.label}`
                        // MP-0535 — a positioned takeoff shows its height
                        + (c_it.navKind === 'takeoff'
                            && typeof p_op?.missions?.[c_grp.role]?.[c_grp.mission]?.steps?.[c_it.index]?.alt === 'number'
                            ? ` ↑${p_op.missions[c_grp.role][c_grp.mission].steps[c_it.index].alt} m` : '');
                const c_title = `${c_mKey} ${c_label}`
                    + (c_it.alt !== undefined ? ` @${c_it.alt}m` : '')
                    + (c_it.place !== undefined ? ` · ${c_it.place}` : '');
                let c_mark = (c_isHold ? this.m_holds : this.m_steps).get(c_key);
                const c_icon = c_isHold ? CONST_HOLD_ICON : fn_navStepIconUrl(c_grp.color, c_it.navKind);
                // anchors: hold pin and nav pin both land on their tip
                // (bottom-center of the icon). RTL shares its home proxy
                // with the first nav mark — shift its badge right so both stay visible.
                const c_anchor = c_isHold ? [12, 24] : (c_it.navKind === 'rtl' ? [0, 20] : [10, 20]);
                const c_size = c_isHold ? [24, 24] : [20, 20];
                if (c_mark === undefined) {
                    c_mark = js_leafletmap.fn_CreateMarker(
                        c_icon, c_title, c_anchor, c_draggable, c_selStep,
                        c_label, c_size);
                    c_mark.m_opRef = { role: c_grp.role, mid: c_grp.mission,
                        index: c_it.index, step: c_it.id, hold: c_isHold };
                    this.fn_bindStepMarker(c_mark, c_mKey, c_it.index, c_editable);
                    (c_isHold ? this.m_holds : this.m_steps).set(c_key, c_mark);
                } else {
                    c_mark.m_opRef = { role: c_grp.role, mid: c_grp.mission,
                        index: c_it.index, step: c_it.id, hold: c_isHold };
                    if (!this.m_dragging.has(c_key)) {
                        c_mark.setLatLng(fn_ll(c_it.pos));
                    }
                    c_mark.dragging?.[c_draggable ? 'enable' : 'disable']();
                    c_mark.setIcon(js_leafletmap.fn_createIcon(
                        c_icon, c_title, c_anchor, c_draggable, c_selStep,
                        c_label, c_size));
                    c_mark.setZIndexOffset(c_selStep ? 1000 : 0);
                }
                if (!this.m_dragging.has(c_key)) c_mark.setLatLng(fn_ll(c_it.pos));
                this.fn_decorateStepMark(c_mark, c_selStep === true, c_isHold ? []
                    : fn_mapStepEmits(p_op?.missions?.[c_grp.role]?.[c_grp.mission]?.steps, c_it.index));
            }

            /* ---- MP-0535 — start / end badges (read-only) ---- */
            if (c_grp.kind === 'flight') {
                for (const c_b of fn_mapEndpointBadges(p_op, c_grp)) {
                    const c_key = `ept:${c_mKey}.${c_b.kind}`;
                    c_seenEpt.add(c_key);
                    const c_icon = fn_badgeIconUrl(c_grp.color, c_b.glyph);
                    const c_title = `${c_mKey} ${c_b.label}`;
                    let c_mark = this.m_endpoints.get(c_key);
                    if (c_mark === undefined) {
                        c_mark = js_leafletmap.fn_CreateMarker(
                            c_icon, c_title, [-4, 22], false, false, c_b.label, [18, 18]);
                        c_mark.m_opGrp = { role: c_grp.role, mid: c_grp.mission };
                        c_mark.on('click', (e) => {
                            const g = e.target.m_opGrp;
                            js_operation.fn_dispatchEdit({
                                type: 'select', selection: { role: g.role, mission: g.mid },
                            });
                        });
                        this.m_endpoints.set(c_key, c_mark);
                    } else {
                        c_mark.m_opGrp = { role: c_grp.role, mid: c_grp.mission };
                        c_mark.setIcon(js_leafletmap.fn_createIcon(
                            c_icon, c_title, [-4, 22], false, false, c_b.label, [18, 18]));
                    }
                    c_mark.m_opBadge = c_b;
                    c_mark.setLatLng(fn_ll(c_b.pos));
                }
            }

            /* ---- authored pattern outlines (read-only; P6-03B owns
             *  pattern authoring — the group + diff live here so that
             *  task only has to add gestures on top). ---- */
            for (const c_pat of c_grp.patterns) {
                const c_key = `pat:${c_mKey}.${c_pat.index}`;
                c_seenPat.add(c_key);
                let c_layer = this.m_patterns.get(c_key);
                const c_style = {
                    pmIgnore: true, color: c_grp.color, weight: 1,
                    dashArray: '2 6', fillOpacity: 0.05,
                };
                if (c_layer === undefined) {
                    c_layer = (c_pat.outline.type === 'polygon')
                        ? L.polygon([], c_style)
                        : (c_pat.outline.type === 'circle')
                            ? L.circle(fn_ll(c_pat.outline.center),
                                { ...c_style, radius: c_pat.outline.radius })
                            : L.polyline([], c_style);
                    c_layer.m_opPatType = c_pat.outline.type;
                    // P6-03B — clicking an authored outline selects its
                    // step (the same panel the flow editor opens).
                    c_layer.on('click', () => {
                        const p = c_layer.m_opPat;
                        if (p === undefined || p === null) return;
                        js_operation.fn_dispatchEdit({
                            type: 'select',
                            selection: { role: p.role, mission: p.mid, step: p.step },
                        });
                    });
                    this.m_patterns.set(c_key, c_layer);
                    c_layer.addTo(c_map);
                } else if (c_layer.m_opPatType !== c_pat.outline.type) {
                    js_leafletmap.fn_hideItem(c_layer);
                    this.m_patterns.delete(c_key);
                    continue;
                }
                if (c_pat.outline.type === 'polygon' || c_pat.outline.type === 'line') {
                    c_layer.setLatLngs(c_pat.outline.points.map(fn_ll));
                } else {
                    c_layer.setLatLng(fn_ll(c_pat.outline.center));
                    c_layer.setRadius(c_pat.outline.radius);
                }
                c_layer.m_opPat = { role: c_grp.role, mid: c_grp.mission,
                    index: c_pat.index, step: c_pat.id };
                c_layer.bindTooltip(
                    `${c_mKey} ${c_pat.id} — pattern:${c_pat.pattern}`
                    + (c_pat.place !== undefined ? ` · ${c_pat.place}` : ''),
                    { sticky: true });
            }
        }

        this.fn_pruneGroup(this.m_tracks, c_seenTrk);
        this.fn_pruneGroup(this.m_steps, c_seenStp);
        this.fn_pruneGroup(this.m_holds, c_seenHld);
        this.fn_pruneGroup(this.m_patterns, c_seenPat);
        this.fn_pruneGroup(this.m_endpoints, c_seenEpt);
    }

    /**
     * MP-0388 — the marks on top of a step marker's icon. setIcon rewrites the
     * icon's html, so every refresh applies them again. The scale grows from
     * the bottom centre, the tip the marker is anchored on.
     */
    fn_decorateStepMark(p_mark, p_selected, p_emits) {
        const c_img = p_mark.getElement()?.querySelector('img');
        if (!c_img) return;
        // MP-0389 — a child of the icon, so a press on it still drags the waypoint
        if (p_emits.length > 0) {
            const c_badge = document.createElement('span');
            c_badge.dataset.role = 'map-step-emit-badge';
            c_badge.textContent = '⚡';
            c_badge.title = p_emits.map((e) => e.event).join(', ');
            c_badge.style.cssText = 'position:absolute;top:-6px;right:-8px;width:12px;height:12px;'
                + 'line-height:12px;font-size:9px;text-align:center;border-radius:50%;'
                + 'background:#ff9800;color:#000;';
            c_img.parentElement.appendChild(c_badge);
        }
        c_img.style.transformOrigin = 'bottom center';
        c_img.style.transform = p_selected ? 'scale(1.6)' : '';
        c_img.style.filter = p_selected
            ? 'drop-shadow(0 0 2px #ffeb3b) drop-shadow(0 0 4px #ffeb3b)' : '';
    }

    /** MP-0398 — bring a step's marker into view; a step with none (takeoff) moves nothing. */
    fn_showStep(p_role, p_mission, p_index) {
        const c_mark = this.m_steps.get(`stp:${p_role}.${p_mission}.${p_index}`);
        if (c_mark !== undefined) js_leafletmap.m_Map?.panInside(c_mark.getLatLng());
    }

    /** click → shared selection; drag → one updateStep; menu → edit actions. */
    fn_bindStepMarker(p_mark, p_mKey, p_index, p_editable) {
        const c_key = `${p_mark.m_opRef.hold === true ? 'hld' : 'stp'}:${p_mKey}.${p_index}`;
        p_mark.on('click', () => {
            const r = p_mark.m_opRef;
            js_operation.fn_dispatchEdit({
                type: 'select',
                selection: { role: r.role, mission: r.mid, step: r.step },
            });
        });
        p_mark.on('contextmenu', (e) => {
            L.DomEvent.stopPropagation(e);
            const r = p_mark.m_opRef;
            this.fn_stepContextMenu(r, e.latlng, p_editable);
        });
        p_mark.on('dragstart', () => {
            this.m_dragging.add(c_key);
            this.fn_setFindingsHidden(true);
        });
        p_mark.on('drag', () => {
            const r = p_mark.m_opRef;
            const c_ll = p_mark.getLatLng();
            this.fn_previewStepDrag(`${r.role}.${r.mid}`, r.index, [c_ll.lat, c_ll.lng]);
        });
        p_mark.on('dragend', () => {
            this.m_dragging.delete(c_key);
            this.fn_setFindingsHidden(false);
            const r = p_mark.m_opRef;
            const c_latlng = p_mark.getLatLng();
            const c_step = this.fn_stepAt(r.role, r.mid, r.index);
            const c_patch = fn_mapDragPatch(c_step, [c_latlng.lat, c_latlng.lng]);
            this.fn_dispatchOp({
                type: 'updateStep', role: r.role, mission: r.mid,
                index: r.index, patch: c_patch,
            });
        });
    }

    /** the mission's path follows a dragged marker; dragend commits it to the store. */
    fn_previewStepDrag(p_mKey, p_index, p_ll) {
        const c_prefix = `trk:${p_mKey}.`;
        const c_entry = [...this.m_tracks.entries()]
            .find(([k]) => k.startsWith(c_prefix));
        const c_draw = c_entry?.[1]?.m_opGrp?.draw;
        if (!Array.isArray(c_draw?.marks)) return;
        /* DE-0055 — locate the dragged step's vertex by index, not by
         * coordinates: two steps can sit at identical positions and only
         * the dragged one may move. DE-0078 — the shared run builder
         * (breakBefore closes a run, 1-vertex runs drop) gives the mark's
         * run and its offset inside it; a mark in a dropped run has no
         * track vertex and moves nothing. */
        let c_hitRun = -1, c_off = -1;
        const c_runs = fn_itemRuns(c_draw.marks);
        for (let i = 0; i < c_runs.length && c_hitRun < 0; ++i) {
            const c_j = c_runs[i].findIndex((m) => m.index === p_index);
            if (c_j >= 0) { c_hitRun = i; c_off = c_j; }
        }
        const c_track = this.m_tracks.get(`${c_prefix}${c_hitRun}`);
        const c_run = c_draw.tracks?.[c_hitRun];
        if (c_track === undefined || !Array.isArray(c_run)
            || c_off < 0 || c_off >= c_run.length) return;
        c_track.setLatLngs(c_run.map((p, i) => fn_ll(i === c_off ? p_ll : p)));
    }

    /** mission doc by address — '_detached' resolves in the store's draft bucket. */
    fn_missionDoc(p_role, p_mid) {
        if (p_role === CONST_DETACHED_ROLE) {
            return js_opStore.fn_getSnapshot().detached?.[p_mid] ?? null;
        }
        return js_operation.m_operation?.missions?.[p_role]?.[p_mid] ?? null;
    }

    fn_stepAt(p_role, p_mid, p_index) {
        const c_steps = this.fn_missionDoc(p_role, p_mid)?.steps;
        return (Array.isArray(c_steps) && c_steps[p_index] !== undefined)
            ? c_steps[p_index] : null;
    }

    /* -------------------------------------------------------------- *
     *  Context menus (add / insert / delete)                           *
     * -------------------------------------------------------------- */

    /** the popup's one kind: an action list the workspace menu renders. */
    fn_openMenu(p_latlng, p_actions) {
        if (p_actions.length === 0) return;
        fn_popupService().fn_openPopup('op-map-menu', {
            p_actions: p_actions.map((a) => ({
                label: a.label, hint: a.hint ?? '',
                onClick: () => {
                    fn_popupService().fn_closePopup();
                    a.fn();
                },
            })),
            p_lat: p_latlng.lat, p_lng: p_latlng.lng,
        }, p_latlng.lat, p_latlng.lng, { ignoreMouseOut: true });
    }

    /** flight missions of the editable role (add-step targets). */
    fn_editableMissions(p_role) {
        const c_ms = (p_role === CONST_DETACHED_ROLE)
            ? js_opStore.fn_getSnapshot().detached
            : js_operation.m_operation?.missions?.[p_role];
        const out = [];
        if (p_role === null || p_role === undefined
            || c_ms === null || typeof c_ms !== 'object') return out;
        for (const [c_mid, c_m] of Object.entries(c_ms)) {
            if (c_m !== null && typeof c_m === 'object' && c_m.gen === undefined
                && fn_missionIsSensor(c_m) !== true) {
                out.push({ role: p_role, mid: c_mid, mission: c_m });
            }
        }
        return out;
    }

    fn_onMapContextMenu(p_event) {
        if (!this.m_active) return;
        const c_sel = js_opStore.fn_getSnapshot().selection;
        const c_missions = this.fn_editableMissions(c_sel?.role);
        const c_actions = [];
        const c_latlng = p_event.latlng;
        // the selected mission first, then the role's other flight missions
        const c_sorted = [...c_missions].sort((a, b) =>
            (a.mid === c_sel?.mission ? -1 : 0) - (b.mid === c_sel?.mission ? -1 : 0));
        for (const c_t of c_sorted) {
            c_actions.push({
                label: fn_t('mapAddWp', 'add waypoint → {{mission}}', { mission: c_t.mid }),
                fn: () => {
                    const c_step = fn_mapNewWpStep(c_t.mission, [c_latlng.lat, c_latlng.lng]);
                    this.fn_dispatchOp({
                        type: 'addStep', role: c_t.role, mission: c_t.mid,
                        step: c_step,
                    });
                },
            });
        }
        c_actions.push({
            label: (js_operation.m_operation?.area !== undefined)
                ? fn_t('mapDrawAreaReplace', 'draw a new area (replaces the current one)')
                : fn_t('mapDrawArea', 'draw the operation area'),
            fn: () => this.fn_drawArea(),
        });
        c_actions.push({
            label: fn_t('mapDrawFencePoly', 'draw a fence (polygon)'),
            fn: () => this.fn_drawFence('Polygon'),
        });
        c_actions.push({
            label: fn_t('mapDrawFenceCircle', 'draw a fence (circle)'),
            fn: () => this.fn_drawFence('Circle'),
        });
        c_actions.push({
            label: fn_t('mapDrawFenceLine', 'draw a fence (line)'),
            fn: () => this.fn_drawFence('Line'),
        });
        this.fn_openMenu(c_latlng, c_actions);
    }

    /** a mission track's contextmenu → select + insert-at-nearest-leg. */
    fn_trackContextMenu(p_draw, p_latlng) {
        const c_editable = (p_draw.editable === true && p_draw.kind === 'flight');
        const c_actions = [{
            label: fn_t('mapSelectMission', 'select {{mission}}', { mission: p_draw.mission }),
            fn: () => js_operation.fn_dispatchEdit({
                type: 'select',
                selection: { role: p_draw.role, mission: p_draw.mission },
            }),
        }];
        if (c_editable === true) {
            c_actions.push({
                label: fn_t('mapInsertWpHere', 'insert waypoint here ({{mission}})',
                    { mission: p_draw.mission }),
                fn: () => {
                    const c_m = this.fn_missionDoc(p_draw.role, p_draw.mission);
                    const c_step = fn_mapNewWpStep(c_m ?? undefined, [p_latlng.lat, p_latlng.lng]);
                    const c_idx = fn_mapInsertIndex(p_draw, [p_latlng.lat, p_latlng.lng]);
                    this.fn_dispatchOp({
                        type: 'addStep', role: p_draw.role, mission: p_draw.mission,
                        index: c_idx, step: c_step,
                    });
                },
            });
        }
        this.fn_openMenu(p_latlng, c_actions);
    }

    fn_stepContextMenu(p_ref, p_latlng, p_editable) {
        const c_actions = [{
            label: fn_t('mapSelectStep', "select step '{{step}}'", { step: p_ref.step }),
            fn: () => js_operation.fn_dispatchEdit({
                type: 'select',
                selection: { role: p_ref.role, mission: p_ref.mid, step: p_ref.step },
            }),
        }];
        if (p_editable === true) {
            c_actions.push({
                label: fn_t('mapInsertAfter', "insert waypoint after '{{step}}'", { step: p_ref.step }),
                fn: () => {
                    const c_m = this.fn_missionDoc(p_ref.role, p_ref.mid);
                    const c_step = fn_mapNewWpStep(c_m ?? undefined, [p_latlng.lat, p_latlng.lng]);
                    this.fn_dispatchOp({
                        type: 'addStep', role: p_ref.role, mission: p_ref.mid,
                        index: p_ref.index + 1, step: c_step,
                    });
                },
            });
            c_actions.push({
                label: fn_t('mapDeleteStep', "delete step '{{step}}'", { step: p_ref.step }),
                fn: () => this.fn_dispatchOp({
                    type: 'deleteStep', role: p_ref.role,
                    mission: p_ref.mid, index: p_ref.index,
                }),
            });
        }
        this.fn_openMenu(p_latlng, c_actions);
    }

    /* -------------------------------------------------------------- *
     *  Operation area                                                  *
     * -------------------------------------------------------------- */

    fn_syncArea(p_op) {
        const c_map = js_leafletmap.m_Map;
        const c_area = fn_mapArea(p_op);
        if (c_area === null) {
            if (this.m_area !== null) {
                js_leafletmap.fn_hideItem(this.m_area);
                this.m_area = null;
            }
            for (const t of this.m_areaTooltips) js_leafletmap.fn_hideItem(t);
            this.m_areaTooltips = [];
            return;
        }
        const c_linked = typeof p_op?.area === 'string';
        if (this.m_area === null) {
            this.m_area = L.polygon([], {
                pmIgnore: false, color: '#00bcd4', weight: 2,
                dashArray: '4 4', fillOpacity: 0.05,
            });
            this.m_area.m_opEditKind = 'area';
            this.m_area.on('pm:edit', () => this.fn_onAreaEdited());
            this.m_area.on('contextmenu', (e) => {
                L.DomEvent.stopPropagation(e);
                this.fn_openMenu(e.latlng, [{
                    label: fn_t('mapRemoveArea', 'remove the operation area'),
                    fn: () => this.fn_dispatchOp({ type: 'setArea', area: null }),
                }]);
            });
            this.m_area.addTo(c_map);
        }
        // a '@name' area draws the bound place's ring — vertex edits move
        // the place (places panel), never silently detach the link
        this.m_area.options.pmIgnore = c_linked;
        this.m_area.setLatLngs(c_area.map(fn_ll));
        this.m_area.bindTooltip(
            c_linked
                ? fn_t('mapAreaPlaceTip', 'operation area — {{place}} (drag it on the places layer)',
                    { place: p_op.area })
                : fn_t('mapAreaTip', 'operation area — drag vertices to edit'),
            { sticky: true });
    }

    /** the area polygon's pm:edit → one setArea dispatch. */
    fn_onAreaEdited() {
        if (this.m_area === null) return;
        if (typeof js_operation.m_operation?.area === 'string') return;
        const c_ring = this.m_area.getLatLngs()?.[0] ?? [];
        const c_pts = c_ring.map((p) => [p.lat, p.lng]);
        this.fn_dispatchOp({ type: 'setArea', area: c_pts });
    }

    /** MP-0386 — fit the map to the operation area; only the view moves. */
    fn_fitArea() {
        const c_map = js_leafletmap.m_Map;
        const c_area = fn_mapArea(js_operation.m_operation);
        if (!c_map || c_area === null) return false;
        c_map.fitBounds(L.latLngBounds(c_area.map(fn_ll)).pad(0.25));
        return true;
    }

    fn_drawArea() {
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined) return;
        c_map.pm.disableDraw();
        c_map.pm.enableDraw('Polygon', {
            tooltips: true,
            pathOptions: { deOpMapEdit: 'area', color: '#00bcd4', dashArray: '4 4' },
        });
    }

    /* -------------------------------------------------------------- *
     *  Fences                                                          *
     * -------------------------------------------------------------- */

    /**
     * One fence's contextmenu actions, looked up live at click time so a
     * rename or flag change between refreshes cannot act on stale data:
     * rename (prompt), the keep-in (flyable — units stay inside) /
     * keep-out (restricted) kind with the active side marked, the hard
     * flag, the roles the fence is scoped to (absent 'roles' = every
     * flying role's package carries it), and delete. Every edit is one
     * setFence dispatch — a rename rides previousId like a pm:edit does.
     */
    fn_fenceActions(p_fenceId) {
        const c_op = js_operation.m_operation;
        const c_f = c_op?.fences?.find((f) => f.id === p_fenceId);
        if (c_f === undefined || c_f === null) return [];
        const c_patch = (p_changes) => {
            const c_fence = { ...c_f, ...p_changes };
            if (c_fence.roles === undefined) delete c_fence.roles;
            this.fn_dispatchOp({ type: 'setFence', fence: c_fence, previousId: c_f.id });
        };
        // static roles carry no fence manager — scoping offers flying ones
        const c_flyRoles = Object.keys(c_op?.roles ?? {})
            .filter((r) => c_op.roles[r]?.vehicle !== 'static');
        const c_scoped = Array.isArray(c_f.roles) ? c_f.roles : null;
        const c_actions = [
            {
                label: fn_t('mapFenceRename', "rename fence '{{id}}'", { id: c_f.id }),
                fn: () => {
                    js_dialogs.fn_showInputDialog({
                        p_title: fn_t('mapFenceRenameTitle', 'Rename Fence'),
                        p_message: fn_t('mapFenceIdPrompt', 'Fence id (lowercase letters, digits and _):'),
                        p_value: c_f.id,
                        p_callback: (p_in) => {
                            const c_name = (p_in ?? '').trim();
                            if (c_name === '' || c_name === c_f.id) return;
                            // invalid or taken ids are refused by the store — the
                            // verdict lands in the panel's diag line verbatim
                            c_patch({ id: c_name });
                        },
                    });
                },
            },
            {
                label: (c_f.keep !== 'inside')
                    ? fn_t('mapFenceKindIn', "make '{{id}}' flyable — units stay inside", { id: c_f.id })
                    : fn_t('mapFenceKindInOn', "✓ '{{id}}' flyable — units stay inside", { id: c_f.id }),
                hint: (c_f.keep === 'outside')
                    ? fn_t('mapFenceKindInTip', 'currently restricted (keep-out)')
                    : '',
                fn: () => { if (c_f.keep !== 'inside') c_patch({ keep: 'inside' }); },
            },
            {
                label: (c_f.keep === 'outside')
                    ? fn_t('mapFenceKindOutOn', "✓ '{{id}}' restricted — units keep out", { id: c_f.id })
                    : fn_t('mapFenceKindOut', "make '{{id}}' restricted — units keep out", { id: c_f.id }),
                hint: (c_f.keep === 'inside')
                    ? fn_t('mapFenceKindOutTip', 'currently flyable (stay inside)')
                    : '',
                fn: () => { if (c_f.keep !== 'outside') c_patch({ keep: 'outside' }); },
            },
            {
                label: (c_f.hard === true)
                    ? fn_t('mapFenceHardOff', "fence '{{id}}': hard ON — breach triggers the handler (click for soft)", { id: c_f.id })
                    : fn_t('mapFenceHardOn', "fence '{{id}}': hard OFF — breach is only reported (click for hard)", { id: c_f.id }),
                fn: () => c_patch({ hard: !(c_f.hard === true) }),
            },
        ];
        if (c_flyRoles.length > 0) {
            c_actions.push({
                label: (c_scoped === null)
                    ? fn_t('mapFenceRolesAllOn', "✓ applies to all flying roles")
                    : fn_t('mapFenceRolesAll', "apply to all flying roles (now: {{roles}})",
                        { roles: c_scoped.join(', ') }),
                hint: fn_t('mapFenceRolesTip',
                    'the fence is compiled into the packages of the roles it applies to'),
                fn: () => { if (c_scoped !== null) c_patch({ roles: undefined }); },
            });
            for (const c_r of c_flyRoles) {
                const c_member = c_scoped !== null && c_scoped.includes(c_r);
                c_actions.push({
                    label: c_member === true
                        ? fn_t('mapFenceRoleOn', "✓ role '{{role}}'", { role: c_r })
                        : (c_scoped === null
                            ? fn_t('mapFenceRoleScope', "scope to role '{{role}}' only", { role: c_r })
                            : fn_t('mapFenceRoleAdd', "also apply to role '{{role}}'", { role: c_r })),
                    fn: () => {
                        if (c_scoped === null) { c_patch({ roles: [c_r] }); return; }
                        if (c_member === true) {
                            // dropping the last scoped role returns to "all"
                            const c_next = c_scoped.filter((r) => r !== c_r);
                            c_patch({ roles: c_next.length > 0 ? c_next : undefined });
                            return;
                        }
                        c_patch({ roles: [...c_scoped, c_r] });
                    },
                });
            }
        }
        c_actions.push({
            label: fn_t('mapDeleteFence', "delete fence '{{id}}'", { id: c_f.id }),
            fn: () => js_dialogs.fn_showConfirmationDialog({
                p_title: fn_t('mapDeleteFenceTitle', 'Delete Fence'),
                p_message: fn_t('mapDeleteFenceBody', "Delete fence '{{id}}'?", { id: c_f.id }),
                p_yesCaption: 'YES',
                p_style: 'bg-danger txt-theme-aware',
                p_callback: (p_ok) => {
                    if (p_ok === true) this.fn_dispatchOp({ type: 'setFence', fence: null, previousId: c_f.id });
                },
            }),
        });
        return c_actions;
    }

    /**
     * Open a fence's actions menu anchored at its geometry — the same
     * menu the map contextmenu builds, for list/panel callers (the Map
     * tab's fence list). A place-linked fence anchors on the resolved
     * place geometry; geometry-less fences fall back to the map centre.
     */
    fn_openFenceMenu(p_fenceId) {
        const c_f = fn_mapFences(js_operation.m_operation)
            .find((f) => f.id === p_fenceId);
        if (c_f === undefined || c_f === null) return;
        let c_center = null;
        if (Array.isArray(c_f.center)) {
            c_center = c_f.center;
        } else if (Array.isArray(c_f.points) && c_f.points.length > 0) {
            let c_lat = 0, c_lng = 0;
            for (const c_p of c_f.points) { c_lat += c_p[0]; c_lng += c_p[1]; }
            c_center = [c_lat / c_f.points.length, c_lng / c_f.points.length];
        }
        if (c_center === null) {
            const c_mc = js_leafletmap.m_Map?.getCenter?.();
            if (c_mc === null || c_mc === undefined) return;
            c_center = [c_mc.lat, c_mc.lng];
        }
        this.fn_openMenu({ lat: c_center[0], lng: c_center[1] },
            this.fn_fenceActions(p_fenceId));
    }

    fn_syncFences(p_op) {
        const c_map = js_leafletmap.m_Map;
        const c_fences = fn_mapFences(p_op);
        const c_seen = new Set();
        for (const c_f of c_fences) {
            const c_key = `fnc:${c_f.id}`;
            c_seen.add(c_key);
            // a '@name' fence draws the place's geometry read-only —
            // moving it is the places layer's edit (MP-0307)
            const c_linked = typeof c_f.place === 'string';
            let c_layer = this.m_fences.get(c_key);
            const c_style = { ...fn_opFencePathStyle(c_f), pmIgnore: c_linked };
            if (c_layer === undefined) {
                c_layer = (c_f.shape === 'circle')
                    ? L.circle(fn_ll(c_f.center ?? [0, 0]),
                        { ...c_style, radius: c_f.radius_m ?? 0 })
                    : (c_f.shape === 'polygon' ? L.polygon([], c_style) : L.polyline([], c_style));
                c_layer.m_opEditKind = 'fence';
                c_layer.m_opFenceId = c_f.id;
                c_layer.on('pm:edit', () => this.fn_onFenceEdited(c_layer));
                c_layer.on('contextmenu', (e) => {
                    L.DomEvent.stopPropagation(e);
                    this.fn_openMenu(e.latlng, this.fn_fenceActions(c_layer.m_opFenceId));
                });
                this.m_fences.set(c_key, c_layer);
                c_layer.addTo(c_map);
            } else if (c_layer.m_opShape !== c_f.shape) {
                // the fence's shape kind changed — rebuild the layer
                js_leafletmap.fn_hideItem(c_layer);
                this.m_fences.delete(c_key);
                c_layer = (c_f.shape === 'circle')
                    ? L.circle(fn_ll(c_f.center ?? [0, 0]),
                        { ...c_style, radius: c_f.radius_m ?? 0 })
                    : (c_f.shape === 'polygon' ? L.polygon([], c_style) : L.polyline([], c_style));
                c_layer.m_opEditKind = 'fence';
                c_layer.m_opFenceId = c_f.id;
                c_layer.m_opShape = c_f.shape;
                c_layer.on('pm:edit', () => this.fn_onFenceEdited(c_layer));
                c_layer.on('contextmenu', (e) => {
                    L.DomEvent.stopPropagation(e);
                    this.fn_openMenu(e.latlng, this.fn_fenceActions(c_layer.m_opFenceId));
                });
                this.m_fences.set(c_key, c_layer);
                c_layer.addTo(c_map);
            }
            c_layer.m_opShape = c_f.shape;
            c_layer.m_opFenceId = c_f.id;
            if (c_f.shape === 'circle') {
                if (Array.isArray(c_f.center)) c_layer.setLatLng(fn_ll(c_f.center));
                if (typeof c_f.radius_m === 'number') c_layer.setRadius(c_f.radius_m);
            } else {
                c_layer.setLatLngs((c_f.points ?? []).map(fn_ll));
            }
            c_layer.setStyle(c_style);
            c_layer.bindTooltip(
                fn_t('mapFenceTip', "fence '{{id}}' — keep {{keep}}{{hard}}",
                    { id: c_f.id, keep: c_f.keep, hard: c_f.hard ? ' · hard' : '' })
                + (Array.isArray(c_f.roles) ? ` · ${c_f.roles.join(',')}` : '')
                + (c_linked ? ` · ${c_f.place}` : ''),
                { sticky: true });
        }
        this.fn_pruneGroup(this.m_fences, c_seen);
    }

    /** a drawn shape (area or fence) finished — one store action. */
    fn_onShapeCreated(p_layer) {
        // the drawn artefact is scaffolding — the store paints the real
        // one; hide it even when inactive so an armed draw finished after
        // a tab switch cannot leave a stray shape behind.
        js_leafletmap.fn_hideItem(p_layer);
        const c_kind = p_layer.options?.deOpMapEdit;
        if (c_kind === 'param') {
            // a Library template-param capture: hand the ring to the
            // waiting callback — nothing is committed to the store
            const c_pick = this.m_paramPick;
            this.m_paramPick = null;
            const c_ring = (p_layer.getLatLngs?.()?.[0] ?? []).map((p) => [p.lat, p.lng]);
            // the Polygon tool draws a closed shape — a poly param closes
            // it explicitly (first point repeated): a line outline shows
            // the return segment, a polygon ignores the duplicate
            if (c_ring.length >= 3
                && (c_ring[0][0] !== c_ring[c_ring.length - 1][0]
                    || c_ring[0][1] !== c_ring[c_ring.length - 1][1])) {
                c_ring.push([...c_ring[0]]);
            }
            if (c_pick !== null && c_ring.length >= 4) c_pick.cb(c_ring);
            return;
        }
        if (!this.m_active) return;
        // like the classic "update operation fence" path (fn_addFence):
        // the first workspace draw creates the bare document it lands
        // in, so the draw tools work before any op is loaded
        if ((c_kind === 'area' || c_kind === 'fence')
            && js_operation.m_operation === null) {
            this.fn_dispatchOp({ type: 'newFromTemplate' });
        }
        if (c_kind === 'area') {
            const c_ring = p_layer.getLatLngs()?.[0] ?? [];
            this.fn_dispatchOp({
                type: 'setArea',
                area: c_ring.map((p) => [p.lat, p.lng]),
            });
            return;
        }
        if (c_kind === 'fence') this.fn_commitDrawnFence(p_layer);
    }

    /** a drawn fence layer → one setFence, then its settings menu. */
    fn_commitDrawnFence(p_layer) {
        const c_shape = p_layer.pm?.m_shape_type;
        const c_op = js_operation.m_operation;
        if (c_op === null) return;
        const c_fence = {
            id: fn_mapNewFenceId(c_op), keep: 'inside', hard: false,
        };
        if (c_shape === 'Circle') {
            c_fence.shape = 'circle';
            c_fence.center = [p_layer.getLatLng().lat, p_layer.getLatLng().lng];
            c_fence.radius_m = Math.round(p_layer.getRadius());
        } else if (c_shape === 'Line') {
            c_fence.shape = 'line';
            c_fence.points = p_layer.getLatLngs().map((p) => [p.lat, p.lng]);
        } else {
            c_fence.shape = 'polygon';
            const c_ring = p_layer.getLatLngs()?.[0] ?? [];
            c_fence.points = c_ring.map((p) => [p.lat, p.lng]);
        }
        const c_res = this.fn_dispatchOp({ type: 'setFence', fence: c_fence });
        if (c_res !== null && typeof c_res === 'object' && c_res.ok === true) {
            // like the classic fence card after a draw: surface the
            // new fence's settings so it can be named / flagged now
            const c_center = p_layer.getBounds?.().getCenter?.()
                ?? p_layer.getLatLng?.();
            if (c_center !== undefined && c_center !== null) {
                this.fn_openMenu(c_center, this.fn_fenceActions(c_fence.id));
            }
        }
    }

    /**
     * MP-0368 — a waypoint from the map's own geoman toolbar. The layer is
     * scaffolding like any armed draw: it is hidden, m_opClaimed keeps it
     * out of the classic shape list, and the store paints the result.
     */
    fn_onToolbarDraw(p_layer) {
        if (p_layer === null || p_layer === undefined) return;
        const c_shape = p_layer.pm?.m_shape_type;
        p_layer.m_opClaimed = true;
        js_leafletmap.fn_hideItem(p_layer);
        if (c_shape !== 'Marker') return;   // fences: the Map panel's Fence tools
        const c_ll = p_layer.getLatLng();
        this.fn_onToolbarMarker([c_ll.lat, c_ll.lng]);
    }

    /** refuse a step-tool edit in the panel's diagnostics line. */
    fn_refuseStepTool(p_message) {
        this.m_diag = { errors: [p_message], warnings: [] };
        js_eventEmitter.fn_dispatch(js_event.EE_opMapEditorChanged, { diag: this.m_diag });
        return false;
    }

    /**
     * Arm one MP-0537 step tool. 'rtl' is positionless and lands at once;
     * the positioned kinds arm the geoman Marker draw and the finished
     * click reaches fn_onToolbarMarker.
     */
    fn_armStepTool(p_kind, p_opts = {}) {
        if (p_kind === 'rtl') {
            this.fn_addStepTool('rtl', null, p_opts);
            return true;
        }
        this.m_stepTool = { kind: p_kind, ...p_opts };
        const c_map = js_leafletmap.m_Map;
        if (c_map !== null && c_map !== undefined && c_map.pm !== undefined) {
            c_map.pm.disableDraw();
            c_map.pm.enableDraw('Marker', { tooltips: true });
        }
        return true;
    }

    /**
     * A toolbar marker → one store action: the plain waypoint tool, or the
     * armed step tool. Steps land in the selected flight mission (else the
     * role's first), or, when the role has none, in one addMission. No op
     * yet → a bare document first (a fresh undo trail).
     */
    fn_onToolbarMarker(p_ll) {
        const c_tool = this.m_stepTool;
        this.m_stepTool = null;
        if (c_tool !== null && c_tool !== undefined) {
            this.fn_addStepTool(c_tool.kind, p_ll, c_tool);
        } else {
            this.fn_addStepTool('wp', p_ll, {});
        }
    }

    /** the step-tool add/insert shared by the toolbar marker and RTL. */
    fn_addStepTool(p_kind, p_ll, p_opts = {}) {
        if (js_operation.m_operation === null) {
            this.fn_dispatchOp({ type: 'newFromTemplate' });
        }
        const c_op = js_operation.m_operation;
        if (c_op === null) return false;
        const c_sel = js_opStore.fn_getSnapshot().selection;
        let c_role;
        let c_target;
        if (c_sel?.role === CONST_DETACHED_ROLE) {
            // a detached draft is selected — the step lands in it (else
            // the bucket's first), never in a document role
            const c_det = js_opStore.fn_getSnapshot().detached ?? {};
            const c_mid = (c_sel.mission !== undefined && c_det[c_sel.mission] !== undefined)
                ? c_sel.mission : Object.keys(c_det)[0];
            if (c_mid === undefined) {
                return this.fn_refuseStepTool(fn_t('mapNoDetachedMission',
                    "no unattached mission — create one with the Missions panel's +"));
            }
            c_role = CONST_DETACHED_ROLE;
            c_target = { role: c_role, mid: c_mid, mission: c_det[c_mid] };
        } else {
            const c_roles = Object.keys(c_op.roles ?? {});
            c_role = (c_sel?.role !== undefined && c_roles.includes(c_sel.role))
                ? c_sel.role
                : (c_roles[0] ?? 'solo');
            if (c_op.roles?.[c_role]?.vehicle === 'static') {
                return this.fn_refuseStepTool(p_kind === 'wp'
                    ? fn_t('mapStaticNoWp',
                        "role '{{role}}' is static — it cannot fly waypoints; select a flying role",
                        { role: c_role })
                    : fn_t('mapStaticNoStep',
                        "role '{{role}}' is static — it cannot fly mission steps; select a flying role",
                        { role: c_role }));
            }
            const c_missions = this.fn_editableMissions(c_role);
            c_target = c_missions.find((m) => m.mid === c_sel?.mission) ?? c_missions[0];
        }

        let c_mid;
        if (c_target !== undefined) {
            c_mid = c_target.mid;
            const c_steps = fn_mapStepToolSteps(c_target.mission, p_kind, p_ll, p_opts);
            let c_index;
            if (p_kind === 'takeoff') {
                // a mission has one takeoff: an existing one (for example
                // the waypoint tool's seed) moves to the clicked launch
                // point and keeps its id and altitude — never a second one
                const c_have = (c_target.mission?.steps ?? [])
                    .findIndex((s) => s !== null && typeof s === 'object' && s.nav === 'takeoff');
                if (c_have >= 0) {
                    this.fn_dispatchOp({
                        type: 'updateStep', role: c_role, mission: c_mid, index: c_have,
                        patch: { pos: c_steps[0].pos },
                    });
                    if (this.m_diag === null && (c_sel?.role !== c_role || c_sel?.mission !== c_mid)) {
                        js_operation.fn_dispatchEdit({
                            type: 'select', selection: { role: c_role, mission: c_mid },
                        });
                    }
                    return true;
                }
                // first NAV, not first array slot — leading emit/set steps
                // are the mission's preflight setup and keep their place
                const c_old = c_target.mission?.steps ?? [];
                const c_firstNav = c_old.findIndex((s) => s !== null && typeof s === 'object' && 'nav' in s);
                c_index = c_firstNav >= 0 ? c_firstNav : c_old.length;
            }
            this.fn_dispatchOp({
                type: 'addStep', role: c_role, mission: c_mid,
                step: c_steps.length === 1 ? c_steps[0] : c_steps,
                ...(c_index !== undefined ? { index: c_index } : {}),
            });
        } else {
            const c_lib = c_op.missions?.[c_role] ?? {};
            let c_n = 1;
            while (c_lib[`m${c_n}`] !== undefined) c_n += 1;
            c_mid = `m${c_n}`;
            // the legacy waypoint tool keeps its takeoff seed; the new
            // tools do not — MP-0536 owns automatic takeoff behaviour
            const c_seed = (p_kind === 'wp')
                ? [{ id: 'takeoff', nav: 'takeoff', alt: 40 }] : [];
            const c_seedMission = { steps: c_seed };
            this.fn_dispatchOp({
                type: 'addMission', role: c_role, id: c_mid,
                mission: {
                    trigger: Object.keys(c_lib).length === 0 ? 'op.start' : 'manual',
                    steps: [...c_seed, ...fn_mapStepToolSteps(c_seedMission, p_kind, p_ll, p_opts)],
                    end: 'rtl',
                },
            });
        }
        if (this.m_diag === null && (c_sel?.role !== c_role || c_sel?.mission !== c_mid)) {
            js_operation.fn_dispatchEdit({
                type: 'select', selection: { role: c_role, mission: c_mid },
            });
        }
        return true;
    }

    /** a fence layer's pm:edit → one setFence dispatch. */
    fn_onFenceEdited(p_layer) {
        const c_id = p_layer.m_opFenceId;
        const c_op = js_operation.m_operation;
        const c_old = c_op?.fences?.find((f) => f.id === c_id);
        if (c_old === undefined || typeof c_old.place === 'string') return;
        const c_fence = { ...c_old };
        if (p_layer.m_opShape === 'circle') {
            c_fence.center = [p_layer.getLatLng().lat, p_layer.getLatLng().lng];
            c_fence.radius_m = Math.round(p_layer.getRadius());
        } else {
            const c_pts = (p_layer.m_opShape === 'polygon')
                ? (p_layer.getLatLngs()?.[0] ?? [])
                : p_layer.getLatLngs();
            c_fence.points = c_pts.map((p) => [p.lat, p.lng]);
        }
        this.fn_dispatchOp({ type: 'setFence', fence: c_fence, previousId: c_id });
    }

    fn_drawFence(p_shape) {
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined
            || CONST_FENCE_DRAW_KINDS[p_shape] === undefined) return;
        c_map.pm.disableDraw();
        c_map.pm.enableDraw(p_shape, {
            tooltips: true,
            pathOptions: { deOpMapEdit: 'fence', ...fn_opFencePathStyle(undefined) },
        });
    }

    fn_cancelDraw() {
        this.m_stepTool = null;
        js_leafletmap.m_Map?.pm.disableDraw();
    }

    /** the label the next draw start shows; a draw nobody named shows its shape. */
    fn_nameNextDraw(p_label) {
        this.m_drawNext = p_label;
    }

    fn_setDrawLabel(p_label) {
        this.m_drawLabel = p_label;
        this.m_drawNext = null;
        js_eventEmitter.fn_dispatch(js_event.EE_opMapEditorChanged, { draw: p_label });
    }

    fn_drawLabel() {
        return this.m_drawLabel;
    }

    /* -------------------------------------------------------------- *
     *  Library: template-param capture + ghost preview                *
     * -------------------------------------------------------------- */

    /**
     * Arm a one-shot map capture for a Library template param.
     * 'geo' — the next map click fills [lat, lng] (fn_pickMapPoint owns
     * draw-mode suspension + Esc cancel). 'poly' — a geoman polygon
     * draw returns the outer ring through fn_onShapeCreated's 'param'
     * branch; the drawn layer is discarded. Returns false when the map
     * is not ready.
     */
    fn_armParamPick(p_kind, p_cb) {
        if (p_cb === null || p_cb === undefined) return false;
        if (p_kind === 'geo') {
            return js_leafletmap.fn_pickMapPoint(
                (p_pt) => p_cb([p_pt.lat, p_pt.lng])) !== null;
        }
        if (p_kind !== 'poly') return false;
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined) return false;
        this.m_paramPick = { cb: p_cb };
        c_map.pm.enableDraw('Polygon', {
            tooltips: true,
            pathOptions: { deOpMapEdit: 'param', color: '#00e5ff', dashArray: '4 4' },
        });
        return true;
    }

    /** drop an armed polygon capture (and its draw mode). */
    fn_cancelParamPick() {
        this.m_paramPick = null;
        js_leafletmap.m_Map?.pm.disableDraw('Polygon');
    }

    /**
     * Mirror a Library geo/poly param's working value on the map. Every
     * value source lands here (a finished draw, the pick/seed buttons,
     * typed text); an unusable value only drops the ghost. These layers
     * answer to the Library session, not the op projection — they stay
     * up across workspace tab switches (the map is always visible) and
     * leave through fn_clearTemplatePreview / fn_previewTemplateDoc,
     * never through fn_clearAll.
     */
    fn_syncParamGhost(p_name, p_value, p_type) {
        const c_map = js_leafletmap.m_Map;
        const c_sig = JSON.stringify(p_value ?? null);
        const c_old = this.m_paramGhosts.get(p_name);
        if (c_old !== undefined && c_old.sig === c_sig
            && c_map !== null && c_map !== undefined
            && c_map.hasLayer?.(c_old.layer) === true) return;
        if (c_old !== undefined) {
            js_leafletmap.fn_hideItem(c_old.layer);
            this.m_paramGhosts.delete(p_name);
        }
        if (c_map === null || c_map === undefined) return;
        if (p_type === 'geo') {
            const c_pt = Array.isArray(p_value) ? p_value : [];
            if (typeof c_pt[0] !== 'number' || typeof c_pt[1] !== 'number') return;
            const c_dot = L.circleMarker(fn_ll(c_pt), {
                color: '#00e5ff', weight: 2, radius: 6, dashArray: '4 4',
                fillOpacity: 0.4, pmIgnore: true, interactive: false,
            });
            c_dot.addTo(c_map);
            this.m_paramGhosts.set(p_name, { sig: c_sig, layer: c_dot });
            return;
        }
        const c_ring = (Array.isArray(p_value) ? p_value : [])
            .filter((p) => Array.isArray(p)
                && typeof p[0] === 'number' && typeof p[1] === 'number');
        if (c_ring.length < 3) return;
        const c_poly = L.polygon(c_ring.map(fn_ll), {
            color: '#00e5ff', weight: 2, dashArray: '4 4',
            fillOpacity: 0.08, pmIgnore: true, interactive: false,
        });
        c_poly.addTo(c_map);
        this.m_paramGhosts.set(p_name, { sig: c_sig, layer: c_poly });
    }

    /** drop every Library param ghost (select / preview / insert paths). */
    fn_clearParamGhosts() {
        for (const c_g of this.m_paramGhosts.values()) {
            js_leafletmap.fn_hideItem(c_g.layer);
        }
        this.m_paramGhosts.clear();
    }

    /**
     * The Library's "preview on map": a candidate document projected as
     * dashed-cyan ghost layers — nothing is committed, the real
     * projection stays untouched. p_role/p_mid focus a mission insert;
     * absent = a whole operation template (area + fences + every
     * mission). The doc is kept so a tab round-trip re-draws it.
     */
    fn_previewTemplateDoc(p_op, p_role, p_mid) {
        this.fn_clearTemplatePreviewLayers();
        // the instantiated doc ghost supersedes the raw param ghosts
        this.fn_clearParamGhosts();
        this.m_tplPvDoc = null;
        if (p_op === null || p_op === undefined
            || js_leafletmap.m_Map === null || js_leafletmap.m_Map === undefined) {
            return false;
        }
        this.m_tplPvDoc = { op: p_op, role: p_role, mission: p_mid };
        this.fn_drawTemplatePreview(true);
        return true;
    }

    /** forget the ghost (insert committed, another template selected). */
    fn_clearTemplatePreview() {
        this.m_tplPvDoc = null;
        this.fn_clearTemplatePreviewLayers();
        this.fn_clearParamGhosts();
    }

    fn_clearTemplatePreviewLayers() {
        for (const c_l of this.m_tplPv) {
            js_leafletmap.fn_hideItem(c_l);
        }
        this.m_tplPv = [];
    }

    /** paint m_tplPvDoc — mission ghosts + (whole-op) area and fences. */
    fn_drawTemplatePreview(p_fit) {
        this.fn_clearTemplatePreviewLayers();   // idempotent — never stacks
        const c_map = js_leafletmap.m_Map;
        const c_doc = this.m_tplPvDoc;
        if (c_doc === null || c_map === null || c_map === undefined) return;
        const c_op = c_doc.op;
        const c_lls = [];
        const c_ghost = {
            color: '#00e5ff', weight: 2, dashArray: '6 4',
            fillOpacity: 0.05, pmIgnore: true, interactive: false,
        };
        const c_add = (p_layer, p_points) => {
            p_layer.addTo(c_map);
            this.m_tplPv.push(p_layer);
            for (const c_p of (p_points ?? [])) c_lls.push(c_p);
        };
        const c_drawMission = (p_draw) => {
            for (const c_run of p_draw.tracks) {
                c_add(L.polyline(c_run.map(fn_ll), c_ghost), c_run);
            }
            for (const c_pat of p_draw.patterns) {
                const c_o = c_pat.outline;
                if (c_o.type === 'circle') {
                    c_add(L.circle(fn_ll(c_o.center), { ...c_ghost, radius: c_o.radius }), [c_o.center]);
                } else {
                    c_add((c_o.type === 'polygon' ? L.polygon : L.polyline)(
                        c_o.points.map(fn_ll), c_ghost), c_o.points);
                }
            }
            for (const c_m of p_draw.marks) {
                const c_dot = L.circleMarker(fn_ll(c_m.pos), {
                    ...c_ghost, radius: 5, dashArray: null, fillOpacity: 0.5,
                });
                c_dot.bindTooltip(
                    `${fn_esc(p_draw.role)}.${fn_esc(p_draw.mission)}: ${fn_esc(c_m.id ?? c_m.label)}`,
                    { sticky: true });
                c_add(c_dot, [c_m.pos]);
            }
        };
        if (c_doc.role !== undefined && c_doc.mission !== undefined) {
            c_drawMission(fn_mapMissionDraw(
                c_op, c_doc.role, c_doc.mission, c_doc.role, c_doc.mission));
        } else {
            const c_area = fn_mapArea(c_op);
            if (c_area !== null) c_add(L.polygon(c_area.map(fn_ll), c_ghost), c_area);
            for (const c_f of fn_mapFences(c_op)) {
                const c_st = { ...fn_opFencePathStyle(c_f), pmIgnore: true, interactive: false };
                if (c_f.shape === 'circle' && Array.isArray(c_f.center)) {
                    c_add(L.circle(fn_ll(c_f.center), { ...c_st, radius: c_f.radius_m ?? 0 }), [c_f.center]);
                } else if (Array.isArray(c_f.points)) {
                    c_add((c_f.shape === 'polygon' ? L.polygon : L.polyline)(
                        c_f.points.map(fn_ll), c_st), c_f.points);
                }
            }
            for (const c_draw of fn_mapMissions(c_op)) c_drawMission(c_draw);
        }
        if (p_fit === true && c_lls.length > 0) {
            c_map.fitBounds(L.latLngBounds(c_lls.map(fn_ll)).pad(0.25));
        }
    }

    /* -------------------------------------------------------------- *
     *  Static roles + SU-04 mast footprints                            *
     * -------------------------------------------------------------- */

    fn_syncStatics(p_op) {
        const c_map = js_leafletmap.m_Map;
        const c_seen = new Set();
        const c_seenFtp = new Set();
        const c_roles = fn_mapStaticRoles(p_op);
        const c_binding = js_opDeploy.fn_binding();
        for (const c_role of c_roles) {
            const c_parties = Array.isArray(c_binding?.[c_role]) ? c_binding[c_role] : [];
            for (const c_party of c_parties) {
                const c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit(c_party);
                const c_entry = js_fleetRoster.fn_entryForParty(c_party);
                const c_loc = c_unit?.m_Nav_Info?.p_Location;
                const c_pos = (typeof c_entry?.position?.lat === 'number'
                        && typeof c_entry?.position?.lng === 'number')
                    ? [c_entry.position.lat, c_entry.position.lng]
                    : (typeof c_loc?.lat === 'number' && typeof c_loc?.lng === 'number')
                        ? [c_loc.lat, c_loc.lng] : null;
                if (c_pos === null) continue;
                const c_key = `stc:${c_role}.${c_party}`;
                c_seen.add(c_key);
                const c_isStatic = fn_isStaticUnit(c_unit);
                const c_label = `${c_role} · ${c_unit?.m_unitName ?? c_party}`
                    + (c_isStatic ? ` ${fn_t('mapStaticTag', '[static]')}` : '');
                let c_mark = this.m_statics.get(c_key);
                if (c_mark === undefined) {
                    c_mark = js_leafletmap.fn_CreateMarker(
                        CONST_STATIC_ICON, c_label, [16, 32], false, false,
                        c_label, [32, 32]);
                    this.m_statics.set(c_key, c_mark);
                } else {
                    c_mark.setLatLng(fn_ll(c_pos));
                }
                c_mark.setLatLng(fn_ll(c_pos));

                /* SU-04 footprint — the geo_projection capability state
                 * carries mount params when the camera module publishes
                 * them; the horizon guard lives in fn_mastFootprint. */
                const c_cfg = this.fn_mastCfg(c_unit, c_entry, c_pos);
                const c_ftpKey = `ftp:${c_role}.${c_party}`;
                const c_poly = (c_cfg !== null) ? fn_mastFootprint(c_cfg) : null;
                if (c_poly !== null) {
                    c_seenFtp.add(c_ftpKey);
                    let c_ftp = this.m_footprints.get(c_ftpKey);
                    if (c_ftp === undefined) {
                        c_ftp = L.polygon([], {
                            pmIgnore: true, color: '#8e24aa', weight: 1,
                            dashArray: '3 3', fillColor: '#8e24aa', fillOpacity: 0.12,
                        });
                        this.m_footprints.set(c_ftpKey, c_ftp);
                        c_ftp.addTo(c_map);
                    }
                    c_ftp.setLatLngs(c_poly.map(fn_ll));
                    c_ftp.bindTooltip(fn_t('mapMastFootprint', '{{role}} projected camera footprint', { role: c_role }), { sticky: true });
                }
            }
        }
        this.fn_pruneGroup(this.m_statics, c_seen);
        this.fn_pruneGroup(this.m_footprints, c_seenFtp);
    }

    /**
     * Mast footprint params from the unit's capability state:
     *   state.geo_projection {mount_height_m, mount_pitch_deg, mount_yaw_deg,
     *                         hfov_deg, vfov_deg}
     *   state.gimbal {pitch_deg, yaw_deg} overrides the mount attitude.
     * pitch_deg is a mount/gimbal elevation angle — negative looks below
     * the horizon, so the depression the footprint wants is its negation.
     * Returns null when the module hasn't published the params (the
     * documented no-config fallback: site marker only).
     */
    fn_mastCfg(p_unit, p_entry, p_pos) {
        const c_state = p_unit?.m_Capabilities?.state;
        const c_geo = c_state?.geo_projection;
        if (c_geo === null || typeof c_geo !== 'object') return null;
        const c_height = (typeof c_geo.mount_height_m === 'number') ? c_geo.mount_height_m : null;
        const c_hfov = (typeof c_geo.hfov_deg === 'number') ? c_geo.hfov_deg : null;
        if (c_height === null || c_hfov === null) return null;
        const c_gimbal = (c_state?.gimbal !== null && typeof c_state?.gimbal === 'object')
            ? c_state.gimbal : null;
        const c_pitchDeg = (typeof c_gimbal?.pitch_deg === 'number')
            ? c_gimbal.pitch_deg
            : (typeof c_geo.mount_pitch_deg === 'number') ? c_geo.mount_pitch_deg : 0;
        let c_yawDeg = (typeof c_gimbal?.yaw_deg === 'number')
            ? c_gimbal.yaw_deg
            : (typeof c_geo.mount_yaw_deg === 'number') ? c_geo.mount_yaw_deg : 0;
        // the mast yaw is relative to the vehicle heading when one is known
        const c_headingDeg = (typeof p_entry?.heading === 'number')
            ? p_entry.heading
            : (typeof p_unit?.m_Nav_Info?.p_Orientation?.yaw === 'number')
                ? p_unit.m_Nav_Info.p_Orientation.yaw * 180 / Math.PI : null;
        if (c_headingDeg !== null) c_yawDeg += c_headingDeg;
        return {
            pos: p_pos, heightM: c_height,
            pitchDeg: -c_pitchDeg,   // mount pitch (below-horizon negative) → depression
            yawDeg: c_yawDeg, hfovDeg: c_hfov,
            vfovDeg: (typeof c_geo.vfov_deg === 'number') ? c_geo.vfov_deg : undefined,
        };
    }

    /* -------------------------------------------------------------- *
     *  Verifier findings                                               *
     * -------------------------------------------------------------- */

    fn_syncFindings(p_findings, p_op) {
        const c_marks = fn_mapFindings(p_findings, p_op);
        const c_seen = new Set();
        for (const c_f of c_marks) {
            const c_key = `fnd:${c_f.key}`;
            c_seen.add(c_key);
            const c_icon = (c_f.sev === 'error') ? CONST_FINDING_ERR_ICON : CONST_FINDING_WARN_ICON;
            const c_label = `${c_f.rule}: ${c_f.msg}`;
            let c_mark = this.m_findings.get(c_key);
            if (c_mark === undefined) {
                c_mark = js_leafletmap.fn_CreateMarker(
                    c_icon, c_label, [12, 12], false, true, null, [24, 24]);
                c_mark.m_opFinding = c_f;
                c_mark.on('click', () => {
                    const w = c_mark.m_opFinding.where;
                    if (w === undefined) return;
                    js_operation.fn_dispatchEdit({
                        type: 'select',
                        selection: { role: w.role, mission: w.mission, step: w.step },
                    });
                });
                c_mark.bindTooltip(fn_esc(c_label));
                L.DomEvent.on(c_mark.getElement(), 'mousedown', (e) => this.fn_onFindingMouseDown(e));
                this.m_findings.set(c_key, c_mark);
            } else {
                c_mark.m_opFinding = c_f;
                c_mark.setLatLng(fn_ll(c_f.pos));
            }
            c_mark.setLatLng(fn_ll(c_f.pos));
        }
        this.fn_pruneGroup(this.m_findings, c_seen);
    }

    /** a waypoint drag clears the findings off the map until it ends. */
    fn_setFindingsHidden(p_hidden) {
        for (const c_mark of this.m_findings.values()) {
            c_mark.setOpacity(p_hidden ? 0 : 1);
            const c_el = c_mark.getElement();
            if (c_el) c_el.style.pointerEvents = p_hidden ? 'none' : '';
            if (p_hidden) c_mark.closeTooltip();
        }
    }

    /** the nearest draggable waypoint or hold pin to a map container point. */
    fn_findingDragTarget(p_point) {
        const c_map = js_leafletmap.m_Map;
        let c_best = null;
        let c_bestDist = CONST_FINDING_DRAG_PX;
        for (const c_group of [this.m_steps, this.m_holds]) {
            for (const c_mark of c_group.values()) {
                if (c_mark.dragging?.enabled() !== true) continue;
                const c_dist = c_map.latLngToContainerPoint(c_mark.getLatLng()).distanceTo(p_point);
                if (c_dist <= c_bestDist) {
                    c_best = c_mark;
                    c_bestDist = c_dist;
                }
            }
        }
        return c_best;
    }

    /**
     * MP-0384 — findings sit on top of the smaller waypoint markers, so a
     * press on one hands the drag to the waypoint under it. A press with
     * no movement stays a click on the finding.
     */
    fn_onFindingMouseDown(p_event) {
        if (p_event.button !== 0 || p_event.shiftKey) return;
        const c_target = this.fn_findingDragTarget(
            js_leafletmap.m_Map.mouseEventToContainerPoint(p_event));
        if (c_target === null) return;
        L.DomEvent.stopPropagation(p_event);
        c_target.getElement().dispatchEvent(new MouseEvent('mousedown', {
            bubbles: true, cancelable: true, button: 0,
            clientX: p_event.clientX, clientY: p_event.clientY,
        }));
        // the release lands off the waypoint, so its click reaches the map,
        // where an active marker tool would drop a stray waypoint
        const fn_swallowClick = () => {
            const fn_stop = (e) => L.DomEvent.stop(e);
            document.addEventListener('click', fn_stop, true);
            setTimeout(() => document.removeEventListener('click', fn_stop, true), 0);
        };
        c_target.once('dragend', fn_swallowClick);
        const fn_onUp = () => {
            document.removeEventListener('mouseup', fn_onUp);
            c_target.off('dragend', fn_swallowClick);
        };
        document.addEventListener('mouseup', fn_onUp);
    }

    /* -------------------------------------------------------------- *
     *  Template anchor preview                                         *
     * -------------------------------------------------------------- */

    fn_resetPreview() {
        if (this.m_pv.timer !== null) { clearTimeout(this.m_pv.timer); this.m_pv.timer = null; }
        this.m_pv.active = false;
        this.m_pv.role = null;
        this.m_pv.mission = null;
        this.m_pv.anchor = null;
        this.m_pv.n = null;
        this.m_pv.unc_m = 0;
        this.m_pv.cls = 'person';
        this.m_pv.pkg = null;
        this.m_pv.pkg_op = null;
        this.m_pv.result = null;
        this.m_pv.elapsed_ms = null;
        this.m_pv.case_mission = undefined;
        this.fn_pruneGroup(this.m_preview, new Set());
        this.fn_notifyChanged();
    }

    /** selection moved to a template: anchor defaults to the area centroid. */
    fn_ensurePreview(p_op, p_role, p_mid) {
        if (this.m_pv.active && this.m_pv.role === p_role && this.m_pv.mission === p_mid) {
            // the op changed under the same template — recompile + rerun
            if (this.m_pv.pkg_op !== p_op) {
                this.m_pv.pkg_op = p_op;
                this.m_pv.pkg = this.fn_previewPackage(p_op, p_role);
                this.fn_schedulePreview();
            }
            return;
        }
        this.fn_resetPreview();
        this.m_pv.active = true;
        this.m_pv.role = p_role;
        this.m_pv.mission = p_mid;
        const c_center = js_leafletmap.m_Map?.getCenter();
        this.m_pv.anchor = fn_mapAnchorDefault(p_op)
            ?? ((c_center !== null && c_center !== undefined)
                ? [c_center.lat, c_center.lng] : null);
        const c_def = p_op?.missions?.[p_role]?.[p_mid];
        const c_maxN = (typeof c_def?.allocate?.max_n === 'number')
            ? Math.max(1, c_def.allocate.max_n) : 1;
        this.m_pv.n = c_maxN;
        this.m_pv.max_n = c_maxN;
        this.m_pv.pkg_op = p_op;
        this.m_pv.pkg = this.fn_previewPackage(p_op, p_role);
        this.fn_notifyChanged();
        this.fn_schedulePreview();
    }

    /** compile the role package through the same pipeline P5-06 uses. */
    fn_previewPackage(p_op, p_role) {
        try {
            const c_ctx = js_opVerify.fn_buildCtx(js_opDeploy.fn_binding());
            const c_cls = fn_roleVehicle(p_op, p_role, c_ctx);
            return fn_rolePackage(p_op, p_role, c_cls);
        } catch (e) {
            return null;
        }
    }

    fn_schedulePreview() {
        if (this.m_pv.timer !== null) clearTimeout(this.m_pv.timer);
        this.m_pv.timer = setTimeout(() => {
            this.m_pv.timer = null;
            this.fn_runPreview();
        }, CONST_PREVIEW_DEBOUNCE_MS);
    }

    /** bound unit homes for the role, else the simulated 20 m grid. */
    fn_previewBidders(p_op, p_role, p_n, p_ref) {
        const c_parties = js_opDeploy.fn_binding()?.[p_role] ?? [];
        const out = [];
        for (const c_party of c_parties) {
            const c_entry = js_fleetRoster.fn_entryForParty(c_party);
            const c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit(c_party);
            const c_loc = c_unit?.m_Nav_Info?.p_Location;
            const c_lat = (typeof c_entry?.position?.lat === 'number')
                ? c_entry.position.lat : c_loc?.lat;
            const c_lng = (typeof c_entry?.position?.lng === 'number')
                ? c_entry.position.lng : c_loc?.lng;
            if (typeof c_lat !== 'number' || typeof c_lng !== 'number') continue;
            const c_bat = c_unit?.m_Power?._FCB?.p_Battery;
            out.push({
                party: c_party,
                pos: [c_lat, c_lng, (typeof c_loc?.alt_relative === 'number') ? c_loc.alt_relative : 0],
                bat: (c_bat?.p_hasPowerInfo === true
                    && typeof c_bat.FCB_BatteryRemaining === 'number')
                    ? c_bat.FCB_BatteryRemaining : 90,
                cur_prio: 0, idle: true,
            });
        }
        if (out.length >= p_n) return out.slice(0, p_n);
        // fill to n with the simulated grid (mixed bound+simulated fleet) —
        // centred on the role's 'home' hint place when one is bound
        // (proposed staging: the drone launches near its own home)
        const c_ref = fn_homePlacePos(p_op, p_role) ?? p_ref;
        let i = out.length;
        const c_proj = fn_ll(c_ref);
        while (out.length < p_n) {
            const c_fill = (i % 5 - 2) * 20;
            const c_row = Math.floor(i / 5) * 20;
            const c_dLat = c_row / 111320;
            const c_dLng = c_fill / (111320 * Math.cos(c_proj[0] * Math.PI / 180) || 1);
            out.push({
                party: `prev-${i}`, pos: [c_ref[0] + c_dLat, c_ref[1] + c_dLng, 0],
                bat: 90, cur_prio: 0, idle: true,
            });
            ++i;
        }
        return out;
    }

    /** run the shared pipeline — instantiate + allocate (pure, sync). */
    fn_runPreview() {
        const c_pv = this.m_pv;
        if (!c_pv.active || c_pv.pkg === null || c_pv.anchor === null) {
            c_pv.result = { ok: false, error: 'template did not compile — see FLOW checks', sectors: [] };
            this.fn_syncPreview();
            return;
        }
        const c_seq = ++c_pv.seq;
        const c_bidders = this.fn_previewBidders(
            c_pv.pkg_op, c_pv.role, c_pv.n ?? 1, c_pv.anchor);
        const c_t0 = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        const c_result = fn_anchorPreview({
            pkg: c_pv.pkg, mission: c_pv.mission, anchor: c_pv.anchor,
            cls: c_pv.cls, unc_m: c_pv.unc_m, n: c_pv.n, bidders: c_bidders,
            speed_mps: c_pv.pkg.params?.speed ?? ANCHOR_PREVIEW_DEFAULT_SPEED_MPS,
        });
        c_pv.elapsed_ms = ((typeof performance !== 'undefined') ? performance.now() : Date.now()) - c_t0;
        if (c_seq !== c_pv.seq || !c_pv.active) return;   // superseded
        c_pv.result = c_result;
        this.fn_syncPreview();
        this.fn_notifyChanged();
    }

    /** the preview control surface the panel reads/writes. */
    fn_previewState() {
        const c_pv = this.m_pv;
        if (!c_pv.active) return null;
        return {
            role: c_pv.role, mission: c_pv.mission, anchor: c_pv.anchor,
            n: c_pv.n, max_n: c_pv.max_n ?? 1, unc_m: c_pv.unc_m, cls: c_pv.cls,
            result: c_pv.result, elapsed_ms: c_pv.elapsed_ms,
        };
    }

    fn_setPreviewN(p_n) {
        if (!this.m_pv.active) return;
        this.m_pv.n = Math.max(1, Math.min(Number(p_n) || 1, this.m_pv.max_n ?? 1));
        this.fn_schedulePreview();
    }

    fn_setPreviewUnc(p_m) {
        if (!this.m_pv.active) return;
        this.m_pv.unc_m = Math.max(0, Number(p_m) || 0);
        this.fn_schedulePreview();
    }

    /** P5-06 counterexample → open the case on the map. */
    fn_applyCase(p_case) {
        if (p_case === null || typeof p_case !== 'object') return;
        if (!this.m_active) { this.m_pendingCase = p_case; return; }
        this.m_pendingCase = null;
        const c_role = p_case.role ?? js_opStore.fn_getSnapshot().selection?.role;
        const c_mid = p_case.template ?? p_case.mission;
        if (c_role === null || c_role === undefined || c_mid === undefined) return;
        js_operation.fn_dispatchEdit({
            type: 'select', selection: { role: c_role, mission: c_mid },
        });
        const c_op = js_operation.m_operation;
        this.fn_ensurePreview(c_op, c_role, c_mid);
        this.m_pv.case_mission = c_mid;   // keep the case while its template is selected
        if (Array.isArray(p_case.anchor)) {
            this.m_pv.anchor = [p_case.anchor[0], p_case.anchor[1]];
        }
        if (typeof p_case.n === 'number') this.m_pv.n = p_case.n;
        if (typeof p_case.unc_m === 'number') this.m_pv.unc_m = p_case.unc_m;
        if (typeof p_case.cls === 'string') this.m_pv.cls = p_case.cls;
        this.fn_schedulePreview();
    }

    /* -------------------------------------------------------------- *
     *  Preview drawing                                                 *
     * -------------------------------------------------------------- */

    fn_syncPreview() {
        const c_map = js_leafletmap.m_Map;
        const c_pv = this.m_pv;
        const c_seen = new Set();
        const c_put = (p_key, p_layer) => {
            c_seen.add(p_key);
            let c_old = this.m_preview.get(p_key);
            if (c_old !== undefined && c_old !== p_layer) {
                js_leafletmap.fn_hideItem(c_old);
            }
            this.m_preview.set(p_key, p_layer);
            p_layer.addTo(c_map);
            return p_layer;
        };

        if (!c_pv.active || c_pv.anchor === null) {
            this.fn_pruneGroup(this.m_preview, c_seen);
            return;
        }

        /* ---- the draggable anchor ---- */
        let c_anchorMark = this.m_preview.get('pv:anchor');
        if (c_anchorMark === undefined) {
            c_anchorMark = js_leafletmap.fn_CreateMarker(
                CONST_ANCHOR_ICON, fn_t('mapAnchorTip', 'preview anchor — drag to move'),
                [16, 32], true, true, 'anchor', [32, 32]);
            c_anchorMark.on('dragstart', () => this.m_dragging.add('pv:anchor'));
            c_anchorMark.on('dragend', () => {
                this.m_dragging.delete('pv:anchor');
                const c_ll = c_anchorMark.getLatLng();
                c_pv.anchor = [c_ll.lat, c_ll.lng];
                this.fn_schedulePreview();
            });
            c_put('pv:anchor', c_anchorMark);
        } else {
            c_put('pv:anchor', c_anchorMark);
            c_anchorMark.setLatLng(fn_ll(c_pv.anchor));
        }
        if (!this.m_dragging.has('pv:anchor')) {
            c_anchorMark.setLatLng(fn_ll(c_pv.anchor));
        }

        const c_res = c_pv.result;
        if (c_res === null || c_res === undefined || c_res.ok !== true) {
            this.fn_pruneGroup(this.m_preview, c_seen);
            return;
        }

        /* ---- bidder homes ---- */
        c_res.bidders.forEach((b) => {
            const c_key = `pv:bid:${b.party}`;
            let c_mark = this.m_preview.get(c_key);
            if (c_mark === undefined) {
                c_mark = js_leafletmap.fn_CreateMarker(
                    CONST_HOME_ICON, fn_t('mapBidderTip', 'bidder {{party}}', { party: b.party }),
                    [12, 12], false, false, b.party, [24, 24]);
                c_put(c_key, c_mark);
            } else {
                c_put(c_key, c_mark);
            }
            c_mark.setLatLng(fn_ll(b.pos));
            c_mark.setZIndexOffset(500);
        });

        /* ---- the effective region (region ∩ clip) ---- */
        if (Array.isArray(c_res.region) && c_res.region.length >= 3) {
            let c_region = this.m_preview.get('pv:region');
            if (c_region === undefined) {
                c_region = L.polygon([], {
                    pmIgnore: true, color: '#607d8b', weight: 1,
                    dashArray: '2 4', fillOpacity: 0,
                });
                c_put('pv:region', c_region);
            } else c_put('pv:region', c_region);
            c_region.setLatLngs(c_res.region.map(fn_ll));
            c_region.bindTooltip(fn_t('mapAllocRegionTip', 'alloc region (region ∩ clip)'), { sticky: true });
        }

        /* ---- sectors + lanes + items ---- */
        for (const sc of c_res.sectors) {
            const c_color = fn_partyPreviewColor(sc.index);
            if (Array.isArray(sc.poly) && sc.poly.length >= 3) {
                const c_key = `pv:sec:${sc.index}`;
                let c_poly = this.m_preview.get(c_key);
                if (c_poly === undefined) {
                    c_poly = L.polygon([], {
                        pmIgnore: true, weight: 2, fillOpacity: 0.15,
                    });
                    c_put(c_key, c_poly);
                } else c_put(c_key, c_poly);
                c_poly.setLatLngs(sc.poly.map(fn_ll));
                c_poly.setStyle({ color: c_color, fillColor: c_color });
                c_poly.bindTooltip(
                    `#${sc.index} ${fn_esc(sc.party)} · L${sc.layer} @${sc.layer_alt} m`
                    + `${sc.error !== undefined ? ` · ${fn_esc(sc.error)}` : ''}`,
                    { sticky: true });
            }

            // the lane: legs between consecutive item positions; transit
            // legs (climb_first/dest tags) draw dashed, work legs solid.
            const c_at = sc.items.map((it) => it.at);
            for (let i = 1; i < c_at.length; ++i) {
                const c_transit = sc.items[i - 1].transit || sc.items[i].transit;
                const c_key = `pv:leg:${sc.index}:${i}`;
                let c_leg = this.m_preview.get(c_key);
                if (c_leg === undefined) {
                    c_leg = L.polyline([], { pmIgnore: true });
                    c_put(c_key, c_leg);
                } else c_put(c_key, c_leg);
                c_leg.setLatLngs([fn_ll(c_at[i - 1]), fn_ll(c_at[i])]);
                c_leg.setStyle({
                    color: c_transit ? '#90a4ae' : c_color,
                    weight: c_transit ? 1.5 : 3,
                    dashArray: c_transit ? '4 4' : null,
                    opacity: 0.9,
                });
            }
            for (let i = 0; i < sc.items.length; ++i) {
                const c_it = sc.items[i];
                const c_key = `pv:item:${sc.index}:${i}`;
                let c_mark = this.m_preview.get(c_key);
                if (c_mark === undefined) {
                    c_mark = L.marker(fn_ll(c_it.at), {
                        pmIgnore: true, interactive: false,
                        icon: L.divIcon({
                            className: 'css_leaflet_icon',
                            html: `<div style="width:14px;height:14px;border-radius:50%;`
                                + `background:${c_color};border:1.5px solid #fff;`
                                + `color:#fff;font-size:9px;line-height:12px;text-align:center;">${i + 1}</div>`,
                            iconSize: [14, 14], iconAnchor: [7, 7],
                        }),
                    });
                    c_put(c_key, c_mark);
                } else {
                    c_put(c_key, c_mark);
                    c_mark.setLatLng(fn_ll(c_it.at));
                }
            }
        }
        this.fn_pruneGroup(this.m_preview, c_seen);
    }

    /* -------------------------------------------------------------- *
     *  Teardown                                                        *
     * -------------------------------------------------------------- */

    fn_clearAll() {
        this.m_dragging.clear();
        for (const c_group of [this.m_tracks, this.m_steps, this.m_holds,
            this.m_patterns, this.m_endpoints, this.m_fences, this.m_statics, this.m_footprints,
            this.m_findings, this.m_preview]) {
            for (const c_layer of c_group.values()) {
                js_leafletmap.fn_hideItem(c_layer);
            }
            c_group.clear();
        }
        if (this.m_area !== null) {
            js_leafletmap.fn_hideItem(this.m_area);
            this.m_area = null;
        }
        for (const t of this.m_areaTooltips) js_leafletmap.fn_hideItem(t);
        this.m_areaTooltips = [];
        this.m_dragging.clear();
        // template ghosts leave with the editor; m_tplPvDoc survives so
        // the next activation repaints them (fn_drawTemplatePreview)
        this.fn_clearTemplatePreviewLayers();
    }
}

export const js_opMapEditor = new ClssOpMapEditor();
