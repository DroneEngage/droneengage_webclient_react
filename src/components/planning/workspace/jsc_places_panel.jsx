/**
 * MP-0302 (AIM-D1a) — ClssPlacesPanel: named places on the workspace
 * Map tab.
 *
 * A place is a named, typed geometry that lives on the op model
 * (op.places — MP-0297) and can be referenced by '@name' from steps,
 * fences and generators. This panel draws them (point / polygon /
 * circle / route / polyline), names them, sets their hint and locks
 * them. File I/O (de.site/1 export/import) is D1b — not here.
 *
 * Scope discipline: everything rides public surfaces — the store's
 * generic 'commit' action, js_leafletmap.m_Map + fn_pickMapPoint, and
 * the pub/sub EE_opMapShapeCreated (armed with a 'place' tag the op
 * map editor and pattern layer both ignore). No core/mission or
 * js/plan edits.
 *
 * Draw flow: enableDraw/pick → deOpMapEdit:'place' → the editor hides
 * the scaffold layer (it hides every workspace draw) → this panel
 * extracts the geometry and commits → the store repaints the real
 * layer here. 'route' vs 'polyline' draw as the same geoman Line; the
 * armed kind disambiguates. 'locked' rides the place record
 * (additionalProperties:true) — a locked layer never gets pm:edit.
 *
 * A place is only a name and a geometry: the links give the behaviour
 * (a fence's keep, a survey, the op area). The row's "used by" line
 * lists them; move or rename a place and they follow; a place in use
 * cannot be deleted.
 *
 * MP-0409 — a row action authors a pattern step linked to the place
 * ('@name' — move the place, the pattern follows) into the mission the
 * pattern gate resolves (same role/mission selection js_pattern_layer
 * uses): point → 'search around' (orbit or expanding_square with the
 * camera trigger on), line → corridor, polygon → survey. A refused
 * gate lands in the refusal strip instead of failing silently.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';

import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { js_leafletmap } from '../../../js/maps/js_leafletmap.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { fn_parseSite, fn_serializeSite } from '../../../js/core/mission/places/siteFile';
import { fn_siteSummary } from '../../../js/core/mission/places/siteSummary';
import { fn_placeGeometry, RETIRED_PLACE_HINT } from '../../../js/core/mission/places/places';
import { fn_mapAnchorDefault, fn_opWithDetached } from '../../../js/core/mission/workspace/mapProjection';
import { fn_patternGate, fn_patternNewId } from '../../../js/core/mission/workspace/patternProjection';
import * as js_helpers from '../../../js/helpers/js_helpers.js';
import { js_patternLayer, fn_patternCameraDefaults } from '../../../js/plan/js_pattern_layer.js';
import { fn_do_modal_alert, fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import { fn_placeUsage } from '../../../js/core/mission/places/usage';
import schemaJson from '../../../js/core/mission/operation.v2.schema.json';
import i18n from '../../../js/i18n.js';

function fn_T(p_key, p_default, p_params) {
    return i18n.t(p_key, {
        ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_params ?? {}),
    });
}

/** placeHint enum + the name pattern, schema-sourced (same discipline). */
const C_HINTS = schemaJson.$defs.placeHint.enum.filter((h) => h !== RETIRED_PLACE_HINT);
const C_RE_NAME = new RegExp(schemaJson.$defs.stepId.pattern);
const C_PLACE_COLOR = '#9c27b0';   // distinct from fences '#f57c00'
const C_DRAW_TAG = 'place';

/** geoman draw shape per UI kind ('point' picks, never draws). MP-0406 —
 *  'line' is the one UI kind; it writes record type 'polyline' and an
 *  old 'route' reads back as the same Line. */
const C_DRAW_SHAPE = {
    polygon: 'Polygon', circle: 'Circle', line: 'Line',
};

/** UI kind -> place record type. */
const C_PLACE_TYPE = { line: 'polyline' };

/** bootstrap-icon per draw kind (matches the map toolbar icons). */
const C_DRAW_ICON = {
    polygon: 'bi-pentagon', circle: 'bi-circle',
    line: 'bi-bezier2', point: 'bi-geo-alt',
};

/** the row badge's display kind — route and polyline both read 'Line'. */
function fn_placeTypeLabel(p_type) {
    return (p_type === 'polyline' || p_type === 'route')
        ? fn_T('placeTypeLine', 'Line') : p_type;
}

/** MP-0409 — an add-step gate refusal -> the same text key the map's
 *  pattern menu shows for it. */
const CONST_GATE_KEY = {
    noop: 'patGateNoop', nomission: 'patGateNoMission', static: 'patGateStatic',
    template: 'patGateTemplate', sensor: 'patGateSensor',
};

/** MP-0409 — the 'search around' camera: a saved full footprint feeds
 *  'auto'; else the saved trigger distance; else 20 m (the pattern
 *  panel's distance default). The trigger is always ON. */
function fn_searchCamera() {
    const c_cam = fn_patternCameraDefaults();
    if (c_cam !== null && typeof c_cam === 'object'
        && typeof c_cam.hfov_deg === 'number' && c_cam.hfov_deg > 0
        && typeof c_cam.side_overlap === 'number'
        && typeof c_cam.vfov_deg === 'number'
        && typeof c_cam.front_overlap === 'number'
        && c_cam.trigg === 'auto') {
        return {
            footprint: {
                hfov_deg: c_cam.hfov_deg, vfov_deg: c_cam.vfov_deg,
                side_overlap: c_cam.side_overlap, front_overlap: c_cam.front_overlap,
            },
            cam_trigger: 'auto',
        };
    }
    const c_dist = (typeof c_cam?.trigg_dist === 'number' && c_cam.trigg_dist > 0)
        ? c_cam.trigg_dist : 20;
    return { cam_trigger: { dist_m: c_dist } };
}

/** MP-0409 — the linked pattern step a place row authors: '@name' keeps
 *  the geometry bound (move the place, the pattern follows). Lane kinds
 *  inherit the draw flow's camera defaults; point kinds get the search
 *  camera (trigger on). */
function fn_placeStep(p_kind, p_name, p_mission) {
    const c_step = {
        id: fn_patternNewId(p_mission, p_kind), pattern: p_kind, alt: 50,
    };
    if (p_kind === 'survey' || p_kind === 'corridor') {
        c_step[(p_kind === 'survey') ? 'area' : 'path'] = `@${p_name}`;
        if (p_kind === 'corridor') c_step.width = 40;
        Object.assign(c_step, js_patternLayer.fn_newStepDefaults(p_kind));
        if (c_step.footprint === undefined && c_step.spacing === undefined) {
            c_step.spacing = 40;
        }
    } else {
        c_step.center = `@${p_name}`;
        if (p_kind === 'orbit') {
            c_step.r = 100;
            c_step.turns = 2;
        } else {
            c_step.step = 50;
            c_step.max_r = 100;
        }
        Object.assign(c_step, fn_searchCamera());
    }
    return c_step;
}

/** Proposed drone home — green (hint), never the blue real-home icon. */
const C_HOME_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">'
    + '<path d="M12 2.5 2.5 11.5h2.6V21h4.4v-5.6h5V21h4.4v-9.5h2.6z" '
    + 'fill="#1e9e50" stroke="#0b5e2e" stroke-width="1" stroke-linejoin="round"/></svg>';
const fn_homeIcon = () => L.divIcon({
    className: '', html: C_HOME_SVG, iconSize: [24, 24], iconAnchor: [12, 24],
});

/* ------------------------------------------------------------------ *
 *  Module-level draw/paint peer (Leaflet, outside React state)        *
 * ------------------------------------------------------------------ */

const m_map = {
    pendingKind: null,          // the kind armed by the last draw click
    layers: new Map(),          // place name -> painted L layer
    pickTarget: null,           // 'new' | place name being re-picked
    pickCancel: null,           // the map's one-shot pick cancel hook
    // DE-0014 — React-state channels the module-level handlers report on:
    // the component registers these on mount (null when unmounted)
    refusalSet: null,           // (text|null) -> the last refused commit's message
    pickDone: null,             // () -> a one-shot pick finished (clears the armed strip)
};

/** Read the live op; create a bare document first when none is open
 *  (same contract as the map editor's draw tools). */
/** one link in the operator's words. */
function fn_placeUseText(p_use) {
    switch (p_use.kind) {
        case 'fence':
            return `${p_use.id}: ${p_use.keep === 'outside'
                ? fn_T('mapFenceKeepOut', 'keep out')
                : fn_T('mapFenceKeepIn', 'stay in')}`;
        case 'area':
            return fn_T('placeUsedArea', 'operation area');
        case 'step':
            return fn_T('placeUsedStep', '{{what}} in {{mission}}',
                { what: p_use.what, mission: p_use.mission });
        default:
            return p_use.mission;
    }
}

/** a place's links, one line. */
function fn_placeUsesText(p_uses) {
    return [...new Set(p_uses.map(fn_placeUseText))].join(' · ');
}

function fn_op() {
    if (js_opStore.fn_getSnapshot().op === null) {
        js_opStore.fn_dispatch({ type: 'newFromTemplate' });
    }
    return js_opStore.fn_getSnapshot().op;
}

/** Write a new places map as one 'commit' action. DE-0014 — the store
 *  re-validates the produced document and refuses bad edits; surface the
 *  refusal instead of letting the button look dead (e.g. deleting a
 *  place that is still '@'-referenced). */
function fn_commitPlaces(p_places) {
    const c_op = fn_op();
    if (c_op === null) return;
    const c_res = js_opStore.fn_dispatch({
        type: 'commit',
        op: { ...c_op, places: p_places },
    });
    m_map.refusalSet?.(c_res?.ok === true
        ? null
        : (c_res?.errors ?? []).map(
            (d) => (d.path !== '' ? `${d.path} — ` : '') + d.message).join('; '));
}

/** 'place_1', 'place_2', … — first id not already declared. */
function fn_newPlaceName(p_places) {
    let i = 1;
    while (p_places[`place_${i}`] !== undefined) i += 1;
    return `place_${i}`;
}

/** Extract the place record for p_kind off a freshly drawn layer. */
function fn_placeFromLayer(p_kind, p_layer) {
    if (p_kind === 'circle') {
        const c = p_layer.getLatLng();
        return {
            type: 'circle',
            center: [c.lat, c.lng],
            radius_m: Math.round(p_layer.getRadius() * 100) / 100,
        };
    }
    const c_lls = (p_kind === 'polygon')
        ? (p_layer.getLatLngs()?.[0] ?? [])
        : p_layer.getLatLngs();
    return {
        type: C_PLACE_TYPE[p_kind] ?? p_kind,
        points: c_lls.map((p) => [p.lat, p.lng]),
    };
}

/** EE_opMapShapeCreated handler — only 'place'-tagged draws are ours. */
function fn_onShapeCreated(p_layer) {
    if (p_layer?.options?.deOpMapEdit !== C_DRAW_TAG) return;
    const c_kind = m_map.pendingKind;
    m_map.pendingKind = null;
    if (c_kind === null || c_kind === 'point') return;
    const c_places = { ...(fn_op()?.places ?? {}) };
    const c_name = fn_newPlaceName(c_places);
    c_places[c_name] = fn_placeFromLayer(c_kind, p_layer);
    fn_commitPlaces(c_places);
}

/** MP-0404 — true when a wp/loiter/guided step already references the
 *  place: a bound pick at altitude 0 would be refused on commit, leaving
 *  the placeholder with no way to gain alt from the panel. */
function fn_placeLinkedNeedsAlt(p_op, p_name) {
    const c_ref = `@${p_name}`;
    for (const c_missions of Object.values(p_op?.missions ?? {})) {
        for (const c_m of Object.values(c_missions ?? {})) {
            for (const c_s of (c_m?.steps ?? [])) {
                if (c_s?.pos === c_ref
                    && (c_s.nav === 'wp' || c_s.nav === 'loiter' || c_s.nav === 'guided')) {
                    return true;
                }
            }
        }
    }
    return false;
}

/** The op's first positive step altitude (the cruise the author meant),
 *  else 30 — used to seed a linked point's picked altitude. */
function fn_suggestedAlt(p_op) {
    for (const c_missions of Object.values(p_op?.missions ?? {})) {
        for (const c_m of Object.values(c_missions ?? {})) {
            for (const c_s of (c_m?.steps ?? [])) {
                if (typeof c_s?.alt === 'number' && c_s.alt > 0) return c_s.alt;
            }
        }
    }
    return 30;
}

/** Commit a point place at a picked map point (new or re-pick). */
function fn_onPicked(p_ll) {
    const c_op = fn_op();
    const c_places = { ...(c_op?.places ?? {}) };
    const c_name = (m_map.pickTarget === 'new' || m_map.pickTarget === null)
        ? fn_newPlaceName(c_places)
        : m_map.pickTarget;
    m_map.pickTarget = null;
    const c_old = c_places[c_name];
    c_places[c_name] = {
        ...(c_old ?? { type: 'point' }),
        type: 'point',
        // DE-0014 — always 3-element: a map pick anchors a GROUND point so
        // alt defaults to 0 (MP-0404: but a point already linked by a nav
        // step would be refused at 0 — seed the op's cruise alt instead;
        // the row's alt box is the follow-up either way)
        pos: [p_ll.lat, p_ll.lng, c_old?.pos?.[2]
            ?? (fn_placeLinkedNeedsAlt(c_op, c_name) ? fn_suggestedAlt(c_op) : 0)],
    };
    delete c_places[c_name].placeholder;   // a pick is the bind
    fn_commitPlaces(c_places);
    m_map.pickCancel = null;               // the pick consumed itself
    m_map.pickDone?.();   // DE-0014 — clear the armed strip
}

/** Geometry off a painted (pm-edited) layer back into its record. */
function fn_layerGeometry(p_layer, p_place) {
    if (p_place.type === 'circle') {
        const c = p_layer.getLatLng();
        return {
            center: [c.lat, c.lng],
            radius_m: Math.round(p_layer.getRadius() * 100) / 100,
        };
    }
    const c_lls = (p_place.type === 'polygon')
        ? (p_layer.getLatLngs()?.[0] ?? [])
        : p_layer.getLatLngs();
    return { points: c_lls.map((p) => [p.lat, p.lng]) };
}

/** One painted layer per place; pm:edit unless the record is locked. */
function fn_paintPlace(p_name, p_place) {
    const c_editable = p_place.locked !== true && p_place.type !== 'point';
    const c_style = {
        color: C_PLACE_COLOR, weight: 2, pmIgnore: !c_editable,
        dashArray: (p_place.locked === true) ? '4 4' : undefined,
    };
    let c_layer = null;
    if (p_place.type === 'point' && p_place.hint === 'home') {
        // proposed drone home: a draggable green marker — dragging IS
        // the edit (same commit path as pm:edit / re-pick)
        if (!Array.isArray(p_place.pos)) return null;
        c_layer = L.marker([p_place.pos[0], p_place.pos[1]], {
            icon: fn_homeIcon(), pmIgnore: true,
            draggable: p_place.locked !== true,
        });
        if (p_place.locked !== true) {
            c_layer.on('dragend', () => {
                const c_ll = c_layer.getLatLng();
                const c_places = { ...(fn_op()?.places ?? {}) };
                const c_cur = c_places[p_name];
                if (c_cur === undefined) return;
                c_places[p_name] = {
                    ...c_cur, pos: [c_ll.lat, c_ll.lng, c_cur.pos?.[2] ?? 0],
                };
                delete c_places[p_name].placeholder;
                fn_commitPlaces(c_places);
            });
        }
    } else if (p_place.type === 'point') {
        if (!Array.isArray(p_place.pos)) return null;
        c_layer = L.circleMarker([p_place.pos[0], p_place.pos[1]],
            { ...c_style, radius: 7, fillOpacity: 0.8 });
    } else if (p_place.type === 'circle') {
        if (!Array.isArray(p_place.center) || typeof p_place.radius_m !== 'number') return null;
        c_layer = L.circle(p_place.center, { ...c_style, radius: p_place.radius_m });
    } else if (p_place.type === 'polygon') {
        if (!Array.isArray(p_place.points)) return null;
        c_layer = L.polygon(p_place.points, c_style);
    } else {
        if (!Array.isArray(p_place.points)) return null;
        c_layer = L.polyline(p_place.points, c_style);
    }
    c_layer.m_placeName = p_name;
    c_layer.bindTooltip(
        `@${p_name} · ${p_place.type}${p_place.hint !== undefined ? ` · ${p_place.hint}` : ''}${p_place.placeholder === true ? ' · placeholder — move into position' : ''}`,
        { sticky: true });
    if (c_editable) {
        // geoman edit → one commit; locked places never arm pm.
        // moving a D2b placeholder IS the bind — drop the flag
        c_layer.on('pm:edit', () => {
            const c_places = { ...(fn_op()?.places ?? {}) };
            const c_cur = c_places[p_name];
            if (c_cur === undefined) return;
            c_places[p_name] = { ...c_cur, ...fn_layerGeometry(c_layer, c_cur) };
            delete c_places[p_name].placeholder;
            fn_commitPlaces(c_places);
        });
    }
    return c_layer;
}

/** Reconcile painted layers with the op's places (create/update/drop). */
function fn_syncPlaces(p_places) {
    const c_map = js_leafletmap.m_Map;
    if (c_map === null || c_map === undefined) return;
    const c_seen = new Set();
    for (const c_name of Object.keys(p_places ?? {})) {
        const c_place = p_places[c_name];
        c_seen.add(c_name);
        const c_layer = fn_paintPlace(c_name, c_place);
        if (c_layer === null) continue;
        const c_old = m_map.layers.get(c_name);
        if (c_old !== undefined) js_leafletmap.fn_hideItem(c_old);
        m_map.layers.set(c_name, c_layer);
        c_layer.addTo(c_map);
        if (c_layer.options.pmIgnore !== true) c_layer.pm?.enable();
    }
    for (const [c_name, c_layer] of m_map.layers.entries()) {
        if (!c_seen.has(c_name)) {
            js_leafletmap.fn_hideItem(c_layer);
            m_map.layers.delete(c_name);
        }
    }
}

/** Drop every painted layer (tab switch / unmount). */
function fn_clearPlaces() {
    for (const c_layer of m_map.layers.values()) {
        js_leafletmap.fn_hideItem(c_layer);
    }
    m_map.layers.clear();
}

/* ------------------------------------------------------------------ *
 *  The panel                                                         *
 * ------------------------------------------------------------------ */

/**
 * A toolbar menu. The list stays mounted while closed, so its items keep
 * their state and tests reach them. Closing listens on the DOM, not on React:
 * the Places items are portaled in, and their React events never bubble here.
 */
export class ClssToolMenu extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_open: false };
        this.m_ref = React.createRef();
        this.m_list = React.createRef();
        this.m_onListClick = null;
        this.m_onDown = null;
        this.m_onKey = null;
    }

    componentDidMount() {
        const me = this;
        const c_list = this.m_list.current;
        this.m_onListClick = (e) => { if (e.target.closest?.('button')) me.setState({ m_open: false }); };
        c_list?.addEventListener('click', this.m_onListClick);
    }

    componentDidUpdate() {
        const me = this;
        if (this.state.m_open === true && this.m_onDown === null) {
            this.m_onDown = (e) => { if (!me.m_ref.current?.contains(e.target)) me.setState({ m_open: false }); };
            this.m_onKey = (e) => { if (e.key === 'Escape') me.setState({ m_open: false }); };
            document.addEventListener('mousedown', this.m_onDown);
            document.addEventListener('keydown', this.m_onKey);
        } else if (this.state.m_open !== true && this.m_onDown !== null) {
            this.fn_detachDoc();
        }
    }

    componentWillUnmount() {
        this.fn_detachDoc();
        if (this.m_onListClick !== null) {
            this.m_list.current?.removeEventListener('click', this.m_onListClick);
            this.m_onListClick = null;
        }
    }

    fn_detachDoc() {
        if (this.m_onDown !== null) {
            document.removeEventListener('mousedown', this.m_onDown);
            document.removeEventListener('keydown', this.m_onKey);
            this.m_onDown = null;
            this.m_onKey = null;
        }
    }

    render() {
        const { p_role, p_label, p_icon, p_title, p_end, p_cls, children } = this.props;
        const { m_open } = this.state;
        return (
            <span className="ws-menu" ref={this.m_ref}>
                <button type="button" className={`btn ${p_cls ?? 'btn-outline-info'}`} data-role={p_role}
                    aria-expanded={m_open} aria-haspopup="menu" title={p_title}
                    onClick={() => this.setState({ m_open: m_open !== true })}>
                    <i className={`bi ${p_icon} me-1`}></i>{p_label}<i className="bi bi-chevron-down ms-1"></i></button>
                <div className={'dropdown-menu ws-menu-list' + (p_end === true ? ' ws-menu-end' : '')}
                    data-role={`${p_role}-list`} ref={this.m_list}
                    style={{ display: m_open ? 'block' : 'none' }}>
                    {children}
                </div>
            </span>
        );
    }
}

/**
 * p_slots places the panel's toolbar pieces in the Map toolbar ({ place, more,
 * pick }: DOM nodes, null until mounted). Without it they render in the panel.
 * p_onNameDraw receives the name of a draw about to start.
 */
export class ClssPlacesPanel extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            // DE-0014 — visible state for things the store/map used to do silently
            m_refusal: null,   // last refused commit text
            m_armedPick: null, // 'new' | place name
        };
        this.m_flag_mounted = false;
        this.m_opUnsub = null;
        this.m_mapSelf = {};
        this.m_siteFileRef = React.createRef();
        this.m_onEscKey = null;
        this.m_prevOp = undefined;
        this.m_prevActive = undefined;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const me = this;
        this.m_opUnsub = js_opStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.fn_repaint();
        });
        // subscribe the draw pipeline for the component's lifetime
        const c_cb = (_me, p_layer) => fn_onShapeCreated(p_layer);
        js_eventEmitter.fn_subscribe(js_event.EE_opMapShapeCreated, this.m_mapSelf, c_cb);
        // DE-0014 — the module-level commit/pick paths report through these
        m_map.refusalSet = (v) => me.setState({ m_refusal: v });
        m_map.pickDone = () => me.setState({ m_armedPick: null });
        // repaint whenever the op (or this tab's activity) changes
        this.fn_syncForState();
    }

    componentDidUpdate() {
        const c_state = js_opStore.fn_getSnapshot();
        if (c_state.op !== this.m_prevOp || this.props.p_active !== this.m_prevActive) {
            this.fn_syncForState();
        }
        // Esc while a pick is armed clears the armed strip (the map's own
        // Esc cancels the pick itself — fn_pickMapPoint listens for it too)
        const me = this;
        if (this.state.m_armedPick !== null && this.m_onEscKey === null) {
            this.m_onEscKey = (e) => { if (e.key === 'Escape') me.setState({ m_armedPick: null }); };
            document.addEventListener('keydown', this.m_onEscKey);
        } else if (this.state.m_armedPick === null && this.m_onEscKey !== null) {
            document.removeEventListener('keydown', this.m_onEscKey);
            this.m_onEscKey = null;
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_opUnsub !== null) {
            this.m_opUnsub();
            this.m_opUnsub = null;
        }
        js_eventEmitter.fn_unsubscribe(js_event.EE_opMapShapeCreated, this.m_mapSelf);
        m_map.refusalSet = null;
        m_map.pickDone = null;
        if (this.m_onEscKey !== null) {
            document.removeEventListener('keydown', this.m_onEscKey);
            this.m_onEscKey = null;
        }
        fn_clearPlaces();
    }

    fn_repaint() {
        if (this.m_flag_mounted === false) return;
        this.setState(prevState => ({ m_update: prevState.m_update + 1 }));
    }

    fn_syncForState() {
        const c_state = js_opStore.fn_getSnapshot();
        this.m_prevOp = c_state.op;
        this.m_prevActive = this.props.p_active;
        if (this.props.p_active === true) fn_syncPlaces(c_state.op?.places ?? {});
        else fn_clearPlaces();
    }

    fn_slot(p_key, p_node) {
        const p_slots = this.props.p_slots;
        if (p_slots === undefined) return p_node;
        return (p_slots[p_key] === null || p_slots[p_key] === undefined)
            ? null : createPortal(p_node, p_slots[p_key]);
    }

    /** MP-0303 — export the bound places as a de.site/1 file. */
    fn_exportSite(c_places) {
        const c_site = { places: {} };
        let c_skipped = 0;
        for (const c_name of Object.keys(c_places)) {
            if (fn_placeGeometry(c_places[c_name]) !== null) {
                c_site.places[c_name] = c_places[c_name];
            } else {
                c_skipped += 1;
            }
        }
        if (Object.keys(c_site.places).length === 0) {
            fn_do_modal_alert('Export Site', 'No bound places to export — draw a place first.');
            return;
        }
        js_helpers.fn_saveAs(fn_serializeSite(c_site),
            `site_${Date.now()}.desite`, 'application/json;charset=utf-8');
        if (c_skipped > 0) {
            fn_do_modal_alert('Export Site',
                `Exported; ${c_skipped} unbound place(s) were skipped (no geometry).`);
        }
    }

    /** MP-0304 — download the A3b coordinate-free LLM summary of the
     *  bound places (types/sizes/distances, never a coordinate). */
    fn_exportSummary(c_places) {
        const c_site = { places: {} };
        for (const c_name of Object.keys(c_places)) {
            if (fn_placeGeometry(c_places[c_name]) !== null) {
                c_site.places[c_name] = c_places[c_name];
            }
        }
        if (Object.keys(c_site.places).length === 0) {
            fn_do_modal_alert('LLM Summary', 'No bound places to summarize — draw a place first.');
            return;
        }
        js_helpers.fn_saveAs(JSON.stringify(fn_siteSummary(c_site), null, 2),
            `site_summary_${Date.now()}.json`, 'application/json;charset=utf-8');
    }

    /** MP-0303 — import a de.site/1 file; named entries merge over the
     *  current places (a same-name entry keeps its lock flag). */
    fn_onSiteFile(e) {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';   // the same file must re-fire onChange — target.files is a live FileList, so grab the File first
        if (file === null || file === undefined) return;
        const reader = new FileReader();
        reader.onloadend = function (evt) {
            if (evt.target.readyState !== FileReader.DONE) return;
            let text;
            try {
                text = new TextDecoder('utf-8').decode(evt.target.result);
            } catch (ex) {
                fn_do_modal_alert('Import Site', 'Please select a valid file!');
                return;
            }
            const c_res = fn_parseSite(text);
            if (c_res.ok !== true) {
                fn_do_modal_alert('Import Site',
                    c_res.errors.map((d) => (d.path !== '' ? d.path + ' — ' : '') + d.message).join('\n'));
                return;
            }
            const c_places2 = { ...(fn_op()?.places ?? {}) };
            for (const c_name of Object.keys(c_res.site.places)) {
                c_places2[c_name] = {
                    ...(c_places2[c_name]?.locked === true ? { locked: true } : {}),
                    ...c_res.site.places[c_name],
                };
            }
            fn_commitPlaces(c_places2);
        };
        reader.readAsArrayBuffer(file);
    }

    /** Arm a draw (or a one-shot pick for 'point'). */
    fn_draw(p_kind) {
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined) return;
        c_map.pm.disableDraw();
        if (p_kind === 'point') {
            m_map.pickTarget = 'new';
            this.setState({ m_armedPick: 'new' });   // DE-0014 — show the armed strip
            m_map.pickCancel = js_leafletmap.fn_pickMapPoint(fn_onPicked);
            return;
        }
        m_map.pendingKind = p_kind;
        this.props.p_onNameDraw?.(`${fn_T('mapMenuPlace', 'Named places')} · ${fn_T(`placeDraw.${p_kind}`, p_kind)}`);
        c_map.pm.enableDraw(C_DRAW_SHAPE[p_kind], {
            tooltips: true,
            pathOptions: { deOpMapEdit: C_DRAW_TAG, color: C_PLACE_COLOR },
        });
    }

    fn_cancelDraw() {
        js_leafletmap.m_Map?.pm.disableDraw();
        m_map.pendingKind = null;
        m_map.pickTarget = null;
        m_map.pickCancel?.();   // DE-0014 — detach the armed click listener too
        m_map.pickCancel = null;
        this.setState({ m_armedPick: null });
    }

    /** MP-0404 — a point's altitude: rewrite pos[2] through the same
     *  commit path so a linked nav step gets a real altitude (a refusal —
     *  e.g. lowering a linked point to 0 — lands in the refusal strip). */
    fn_setAlt(p_name, p_raw) {
        const c_places = { ...(fn_op()?.places ?? {}) };
        const c_place = c_places[p_name];
        if (c_place === undefined || !Array.isArray(c_place.pos)) return;
        const c_alt = parseFloat(p_raw);
        c_places[p_name] = {
            ...c_place,
            pos: [c_place.pos[0], c_place.pos[1], Number.isFinite(c_alt) ? c_alt : 0],
        };
        fn_commitPlaces(c_places);
    }

    fn_patch(p_name, p_changes) {
        const c_places = { ...(fn_op()?.places ?? {}) };
        if (c_places[p_name] === undefined) return;
        c_places[p_name] = { ...c_places[p_name], ...p_changes };
        if (p_changes.hint === '') delete c_places[p_name].hint;
        fn_commitPlaces(c_places);
    }

    /** Rename = re-key (the '@name' ref is the name itself). */
    fn_rename(p_name, p_new) {
        if (p_new === p_name || p_new === '') return;
        if (!C_RE_NAME.test(p_new)) {
            this.setState({ m_refusal: fn_T('placeRenameBad',
                "place name '{{name}}': use letters, digits and _ ; start with a letter", { name: p_new }) });
            return;
        }
        if (fn_op()?.places?.[p_new] !== undefined) {
            this.setState({ m_refusal: fn_T('placeRenameTaken', "place '{{name}}' already exists", { name: p_new }) });
            return;
        }
        const c_res = js_opStore.fn_dispatch({ type: 'renamePlace', name: p_name, to: p_new });
        this.setState({ m_refusal: c_res?.ok === true ? null : (c_res?.errors ?? []).map((d) => d.message).join('; ') });
    }

    fn_remove(p_name, c_usage) {
        const c_uses = c_usage[p_name] ?? [];
        if (c_uses.length > 0) {
            fn_do_modal_alert(
                fn_T('placeDeleteTitle', 'Delete Place'),
                fn_T('placeDeleteLinked',
                    "Place '{{name}}' is in use: {{uses}}. Remove these links, then delete the place.",
                    { name: p_name, uses: fn_placeUsesText(c_uses) }));
            return;
        }
        fn_do_modal_confirmation(
            fn_T('placeDeleteTitle', 'Delete Place'),
            fn_T('placeDeleteBody', "Remove place '{{name}}'?", { name: p_name }),
            (p_ok) => {
                if (p_ok !== true) return;
                const c_places = { ...(fn_op()?.places ?? {}) };
                delete c_places[p_name];
                fn_commitPlaces(c_places);
            }, 'YES', 'bg-danger txt-theme-aware');
    }

    /** 'fence_1', 'fence_2', … — first free fence id. */
    fn_newFenceId(p_fences) {
        let i = 1;
        while ((p_fences ?? []).some((f) => f?.id === `fence_${i}`)) i += 1;
        return `fence_${i}`;
    }

    /** MP-0408 — a fence that references the place (never baked
     *  geometry); the operator picks its keep. */
    fn_makeFence(p_name, p_keep, c_places) {
        const c_op = fn_op();
        const c_place = c_places[p_name];
        if (c_op === null || c_place === undefined || c_place.type === 'point') return;
        js_opStore.fn_dispatch({
            type: 'setFence',
            fence: {
                id: this.fn_newFenceId(c_op.fences), place: `@${p_name}`,
                keep: p_keep,
                hard: false,
            },
        });
    }

    /** MP-0408 — op.area as a '@name' ref through the store commit path
     *  (the validator/resolve already accept it). */
    fn_useAsArea(p_name, c_places) {
        const c_op = fn_op();
        if (c_op === null || c_places[p_name]?.type !== 'polygon') return;
        js_opStore.fn_dispatch({ type: 'commit', op: { ...c_op, area: `@${p_name}` } });
    }

    /** MP-0409 — add a linked pattern step to the mission the pattern
     *  gate resolves (after the selected step, else at its end). A
     *  refused gate or commit lands in the refusal strip — the row
     *  action never fails silently. The new step is selected so its
     *  panel opens for tuning. */
    fn_addPlaceStep(p_name, p_kind) {
        const me = this;
        const c_op = fn_op();
        if (c_op === null) return;
        const c_snap = js_opStore.fn_getSnapshot();
        const c_view = fn_opWithDetached(c_op, c_snap.detached);
        const c_gate = fn_patternGate(c_view, c_snap.selection);
        if (c_gate.ok !== true) {
            me.setState({ m_refusal: fn_T(CONST_GATE_KEY[c_gate.reason] ?? 'patGateNoMission',
                'select a flight mission first') });
            return;
        }
        const c_step = fn_placeStep(p_kind, p_name,
            c_view.missions?.[c_gate.role]?.[c_gate.mission]);
        const c_res = js_opStore.fn_dispatch({
            type: 'addStep', role: c_gate.role, mission: c_gate.mission,
            index: c_gate.index, step: c_step,
        });
        if (c_res?.ok !== true) {
            const c_msg = (c_res?.errors ?? []).map(
                (d) => (d.path !== '' ? `${d.path} — ` : '') + d.message).join('; ');
            me.setState({ m_refusal: c_msg !== '' ? c_msg
                : fn_T('patGateNoMission', 'select a flight mission first') });
            return;
        }
        me.setState({ m_refusal: null });
        js_opStore.fn_dispatch({
            type: 'select',
            selection: { role: c_gate.role, mission: c_gate.mission, step: c_step.id },
        });
    }

    fn_repick(p_name) {
        m_map.pickTarget = p_name;
        this.setState({ m_armedPick: p_name });   // DE-0014 — show the armed strip
        m_map.pickCancel = js_leafletmap.fn_pickMapPoint(fn_onPicked);
    }

    /** One 'home_<role>' point per flying role (plain 'home' when there
     *  are none) — seeded at the op area centroid, else the map centre;
     *  the user drags the green marker into position. */
    fn_addHomes() {
        const c_op = fn_op();
        if (c_op === null) return;
        const c_area = fn_mapAnchorDefault(c_op);
        const c_center = (c_area !== null) ? c_area : (() => {
            const c = js_leafletmap.m_Map?.getCenter();
            return (c !== null && c !== undefined) ? [c.lat, c.lng] : null;
        })();
        if (c_center === null) {
            fn_do_modal_alert('Home', 'No map centre to seed on — open the map first.');
            return;
        }
        const c_roles = Object.keys(c_op.roles ?? {})
            .filter((r) => c_op.roles[r]?.vehicle !== 'static');
        const c_names = (c_roles.length > 0) ? c_roles.map((r) => `home_${r}`) : ['home'];
        const c_places = { ...(c_op.places ?? {}) };
        let c_added = 0;
        for (const c_name of c_names) {
            if (c_places[c_name] !== undefined) continue;
            c_places[c_name] = {
                type: 'point', hint: 'home',
                pos: [c_center[0], c_center[1], 0],
            };
            ++c_added;
        }
        if (c_added > 0) fn_commitPlaces(c_places);
    }

    render() {
        const me = this;
        const { m_refusal, m_armedPick } = this.state;
        const c_state = js_opStore.fn_getSnapshot();
        const c_places = c_state.op?.places ?? {};
        const c_names = Object.keys(c_places).sort();
        // MP-0407 — the '@name' references anywhere in the doc (steps, gen
        // params, allocate, fences, op.area): the row marker shows whether a
        // place is actually used
        const c_usage = fn_placeUsage(c_state.op, c_state.detached);

        return (
            <div className="ws-section" data-role="places-panel">
                {this.fn_slot('place', (<>
                    <ClssToolMenu p_role="map-menu-place" p_icon="bi-geo-alt"
                        p_cls="btn-outline-place"
                        p_label={fn_T('mapMenuPlace', 'Named places')}>
                        {/* MP-0407 — a named place is only a stored shape; say
                            so before the draw items (non-clickable) */}
                        <div className="dropdown-item-text text-muted smaller2"
                            data-role="place-menu-note">
                            {fn_T('placeMenuNote', 'a named place does nothing until a step or fence links to it')}</div>
                        {[...Object.keys(C_DRAW_SHAPE), 'point'].map((c_kind) => (
                            <button key={`pl-draw-${c_kind}`} type="button" className="dropdown-item"
                                data-role={`place-draw-${c_kind}`}
                                title={fn_T(`placeDraw.${c_kind}Tip`, `draw a ${c_kind} place on the map`)}
                                onClick={() => me.fn_draw(c_kind)}>
                                <i className={`bi ${C_DRAW_ICON[c_kind] ?? 'bi-vector-pen'} me-2`}></i>
                                {fn_T(`placeDraw.${c_kind}`, c_kind)}</button>))}
                    </ClssToolMenu>
                    {/* MP-0405 — Home is a staging point per flying role, not a
                        shape; its own toolbar button, out of the draw menu */}
                    <button type="button" className="btn btn-outline-success"
                        data-role="place-add-homes"
                        title={fn_T('placeAddHomesTip', "add a draggable 'home_<role>' hint point for every flying role — the proposed drone staging (seeded at the op area / map centre)")}
                        onClick={() => me.fn_addHomes()}>
                        <i className="bi bi-house-door me-1"></i>{fn_T('placeAddHomes', 'home')}</button>
                </>))}
                {this.fn_slot('more', (<>
                    <button type="button" className="dropdown-item"
                        data-role="places-export"
                        title={fn_T('placesExportTip', 'export bound places to a .desite site file')}
                        onClick={() => me.fn_exportSite(c_places)}>
                        <i className="bi bi-download me-2"></i>{fn_T('placesExport', 'export site')}</button>
                    <button type="button" className="dropdown-item"
                        data-role="places-import"
                        title={fn_T('placesImportTip', 'import a .desite site file')}
                        onClick={() => me.m_siteFileRef.current?.click()}>
                        <i className="bi bi-upload me-2"></i>{fn_T('placesImport', 'import site')}</button>
                    <button type="button" className="dropdown-item"
                        data-role="places-summary"
                        title={fn_T('placesSummaryTip', 'download the coordinate-free LLM summary (types, sizes, distances — no coordinates)')}
                        onClick={() => me.fn_exportSummary(c_places)}>
                        <i className="bi bi-stars me-2"></i>{fn_T('placesSummary', 'LLM summary')}</button>
                </>))}
                <input type="file" accept=".desite,.json" className="hidden"
                    ref={this.m_siteFileRef} data-role="places-import-input"
                    onChange={(e) => me.fn_onSiteFile(e)} />

                {m_armedPick !== null && this.fn_slot('pick', (
                    <div className="ws-draw-strip" data-role="places-pick-armed">
                        <span>
                            {m_armedPick === 'new'
                                ? fn_T('placePickArmedNew', 'click the map to drop the new point')
                                : fn_T('placePickArmed', 'click the map to move @{{name}}', { name: m_armedPick })}
                        </span>
                        <button type="button" className="btn btn-outline-warning btn-sm"
                            data-role="places-pick-cancel"
                            title={fn_T('placePickCancelTip', 'cancel the armed pick (Esc also works)')}
                            onClick={() => me.fn_cancelDraw()}>
                            {fn_T('placePickCancel', 'cancel pick')}</button>
                    </div>))}
                <div className="ws-section-head">
                    <strong className="txt-theme-aware" data-role="places-title">
                        {fn_T('placesSection', 'Places ({{n}})', { n: c_names.length })}</strong>
                </div>
                {m_refusal !== null && (
                    <div className="text-danger smaller2 mt-1" data-role="places-refusal">
                        {fn_T('placesRefusal', 'edit refused')}: {m_refusal}</div>)}

                {c_names.length === 0 && (
                    <div className="text-muted smaller2 mt-1" data-role="places-empty">
                        {fn_T('placesEmpty', 'no places — draw one to reference it by @name')}</div>)}

                <div className="ws-place-grid">
                    {c_names.map((c_name) => {
                        const c_place = c_places[c_name];
                        return (
                            <div key={`pl-${c_name}`}
                                className="ws-place-row"
                                data-role="place-row" data-place={c_name}>
                                <div className="ws-place-cell">
                                    <input type="text" className="form-control form-control-sm"
                                        style={{ width: '110px' }}
                                        data-role="place-name" defaultValue={c_name}
                                        title={fn_T('placeNameTip', 'the @name other fields reference')}
                                        onBlur={(e) => {
                                            me.fn_rename(c_name, e.target.value.trim().toLowerCase());
                                            e.target.value = c_name;
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') e.target.blur();
                                        }} />
                                    <i data-role="place-linked" data-linked={c_usage[c_name] !== undefined}
                                        className={'bi ms-1 ' + (c_usage[c_name] !== undefined
                                            ? 'bi-link-45deg text-success'
                                            : 'bi-link text-muted')}
                                        title={c_usage[c_name] !== undefined
                                            ? fn_T('placeLinkedTip', 'linked — a step or fence references @{{name}}', { name: c_name })
                                            : fn_T('placeUnlinkedTip', 'unused — nothing links to this place yet')}></i>
                                </div>
                                <div className="ws-place-cell">
                                    <span className="badge ws-place-type" style={{ background: C_PLACE_COLOR }}
                                        data-role="place-type">{fn_placeTypeLabel(c_place.type)}</span>
                                </div>
                                <div className="ws-place-cell">
                                    <select className="form-select form-select-sm d-inline-block"
                                        style={{ width: 'auto' }} data-role="place-hint"
                                        title={fn_T('placeHintTip', 'advisory hint (guides the AI summary)')}
                                        value={c_place.hint ?? ''}
                                        onChange={(e) => me.fn_patch(c_name, { hint: e.target.value })}>
                                        <option value="">{fn_T('placeHintNone', '—')}</option>
                                        {/* MP-0405 — 'home' honours only points; a
                                            home value already on another kind keeps
                                            its option so an old file still shows it */}
                                        {C_HINTS.filter((h) => h !== 'home' || c_place.type === 'point'
                                            || c_place.hint === 'home')
                                            .map((h) => <option key={h} value={h}>{h}</option>)}
                                    </select>
                                </div>
                                <div className="ws-place-cell">
                                    <label className="smaller2 margin_zero" data-role="place-locked"
                                        title={fn_T('placeLockTip', 'locked places cannot be moved on the map')}>
                                        <input type="checkbox" className="me-1"
                                            checked={c_place.locked === true}
                                            onChange={(e) => me.fn_patch(c_name, { locked: e.target.checked })} />
                                        {fn_T('placeLock', 'lock')}</label>
                                </div>
                                <div className="ws-place-cell gap-1">
                                    {c_place.type === 'point' && (
                                        <label className="smaller2 margin_zero text-muted"
                                            data-role="place-alt-label"
                                            title={fn_T('placeAltTip', 'altitude in metres — a wp/loiter/guided step linked to this point flies at it')}>
                                            {fn_T('placeAlt', 'alt')}
                                            <input type="number" step="any"
                                                className="form-control form-control-sm d-inline-block ms-1"
                                                style={{ width: '64px' }}
                                                data-role="place-alt"
                                                disabled={!Array.isArray(c_place.pos)}
                                                value={Array.isArray(c_place.pos) ? (c_place.pos[2] ?? 0) : ''}
                                                onChange={(e) => me.fn_setAlt(c_name, e.target.value)} />
                                            {' '}{fn_T('placeAltUnit', 'm')}</label>)}
                                    {c_place.type === 'point' && (
                                        <button type="button"
                                            className="btn btn-outline-info btn-sm"
                                            data-role="place-repick"
                                            title={fn_T('placeRepickTip', 'click the map to move this point')}
                                            onClick={() => me.fn_repick(c_name)}>
                                            <i className="bi bi-pin-map"></i></button>)}
                                    {c_place.type !== 'point' && (
                                        <select className="form-select form-select-sm d-inline-block"
                                            style={{ width: 'auto' }} data-role="place-fence" value=""
                                            title={fn_T('placeMakeFenceTip', 'create a fence linked to this place — select stay in or keep out')}
                                            onChange={(e) => {
                                                if (e.target.value !== '') me.fn_makeFence(c_name, e.target.value, c_places);
                                            }}>
                                            <option value="">{fn_T('placeMakeFence', 'fence')}…</option>
                                            <option value="inside">{fn_T('mapFenceKeepIn', 'stay in')}</option>
                                            <option value="outside">{fn_T('mapFenceKeepOut', 'keep out')}</option>
                                        </select>)}
                                    {c_place.type === 'polygon' && (
                                        <button type="button"
                                            className="btn btn-outline-warning btn-sm"
                                            data-role="place-area"
                                            title={fn_T('placeUseAreaTip', 'use this polygon as the operation area')}
                                            onClick={() => me.fn_useAsArea(c_name, c_places)}>
                                            {fn_T('placeUseArea', 'op area')}</button>)}
                                    {c_place.type === 'point' && (
                                        <select className="form-select form-select-sm d-inline-block"
                                            style={{ width: 'auto' }} data-role="place-search" value=""
                                            title={fn_T('placeSearchTip', 'add a camera search step around this point to the selected mission — the camera trigger is on')}
                                            onChange={(e) => {
                                                if (e.target.value !== '') me.fn_addPlaceStep(c_name, e.target.value);
                                            }}>
                                            <option value="">{fn_T('placeSearch', 'search around…')}</option>
                                            <option value="orbit">{fn_T('patKindOrbit', 'orbit')}</option>
                                            <option value="expanding_square">{fn_T('patKindSq', 'expanding square')}</option>
                                        </select>)}
                                    {(c_place.type === 'polyline' || c_place.type === 'route') && (
                                        <button type="button"
                                            className="btn btn-outline-warning btn-sm"
                                            data-role="place-corridor"
                                            title={fn_T('placeCorridorTip', 'add a corridor step along this line to the selected mission')}
                                            onClick={() => me.fn_addPlaceStep(c_name, 'corridor')}>
                                            {fn_T('patKindCorridor', 'corridor')}</button>)}
                                    {c_place.type === 'polygon' && (
                                        <button type="button"
                                            className="btn btn-outline-warning btn-sm"
                                            data-role="place-survey"
                                            title={fn_T('placeSurveyTip', 'add a survey step over this polygon to the selected mission')}
                                            onClick={() => me.fn_addPlaceStep(c_name, 'survey')}>
                                            {fn_T('patKindSurvey', 'survey')}</button>)}
                                </div>
                                <div className="ws-place-cell">
                                    <button type="button" className="btn btn-outline-danger btn-sm"
                                        data-role="place-delete"
                                        title={fn_T('placeDeleteTip', 'remove this place')}
                                        onClick={() => me.fn_remove(c_name, c_usage)}>
                                        {'×'}</button>
                                </div>
                                {c_usage[c_name] !== undefined && (
                                    <div className="ws-place-uses text-muted" data-role="place-uses">
                                        {fn_T('placeUsedBy', 'used by')}: {fn_placeUsesText(c_usage[c_name])}
                                    </div>)}
                            </div>);
                    })}
                </div>
            </div>
        );
    }
}

export default ClssPlacesPanel;
