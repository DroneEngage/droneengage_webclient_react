/**
 * TASK-P6-03 — ClssOpMapPanel: the Map tab's editor control surface.
 * The Leaflet drawing itself lives in js_opMapEditor (the impure layer
 * manager); this panel owns its lifecycle (active while the Map tab is
 * shown) and renders the non-map controls: draw tools, the altitude
 * legend, the last refused edit verbatim, and the template anchor
 * preview surface (fleet n + uncertainty sliders, result metrics).
 *
 * Every edit goes through js_opMapEditor -> one typed store action — the
 * panel never holds an op copy (the opStore subscription supplies
 * read-only state).
 */
import React from 'react';
import { createPortal } from 'react-dom';

import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { js_patternLayer } from '../../../js/plan/js_pattern_layer.js';
import { fn_mapArea, fn_mapLayerLegend, fn_opWithDetached, CONST_DETACHED_ROLE } from '../../../js/core/mission/workspace/mapProjection';
import { fn_patternGate } from '../../../js/core/mission/workspace/patternProjection';
import { ClssPatternPanel } from './jsc_pattern_panel.jsx';
import { ClssMapMissionsPanel } from './jsc_map_missions_panel.jsx';
import { ClssPlacesPanel, ClssToolMenu } from './jsc_places_panel.jsx';
import { ClssAndruavUnitDropDownList } from '../../gadgets/jsc_ctrl_unit_drop_down_list.jsx';
import { ClssAiImportDialog } from './jsc_ai_import_dialog.jsx';
import { fn_downloadAiBundle } from './jsc_ai_bundle.js';
import { fn_do_modal_alert, fn_do_modal_prompt } from '../../../js/app/js_main.js';
import * as js_session from '../../../js/state/session.js';
import { AndruavClientFacade } from '../../../js/protocol/server_comm/js_andruav_facade.js';
import { fn_wpReadButtonView } from '../../../js/services/waypoint/waypointReadStatus.js';
import { fn_fcWayPointsToPlanItems, fn_fcItemsToMission } from '../../../js/plan/js_plan_fc_import.js';
import { fn_isStaticUnit } from '../../../js/core/mission/vehicleClass';
import i18n from '../../../js/i18n.js';

function fn_T(p_key, p_default, p_params) {
    return i18n.t(p_key, {
        ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_params ?? {}),
    });
}

/** Add-pattern gate refusal -> its tooltip key. */
const CONST_GATE_KEY = {
    noop: 'patGateNoop', nomission: 'patGateNoMission', static: 'patGateStatic',
    template: 'patGateTemplate', sensor: 'patGateSensor',
};

/** MP-0537 — schema event-name shape for the Hover-at gate. */
const CONST_EVENT_NAME_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/** show a message in the Map panel's diag line (js_opMapEditor.fn_diag). */
function fn_mapDiagLine(p_messages) {
    js_opMapEditor.m_diag = { errors: p_messages, warnings: [] };
    js_eventEmitter.fn_dispatch(js_event.EE_opMapEditorChanged, { diag: js_opMapEditor.m_diag });
}

/** the role a Read FC mission lands in: the selected role, else the first. */
function fn_readFcRole(p_state) {
    const c_roles = Object.keys(p_state.op?.roles ?? {});
    const c_sel = p_state.selection?.role;
    return (typeof c_sel === 'string' && c_roles.includes(c_sel)) ? c_sel : (c_roles[0] ?? null);
}

/** Read FC reads a flight controller: drones only, no ground stations or static units. */
export function fn_isReadFcDrone(p_unit) {
    return p_unit?.m_defined === true && p_unit.m_IsGCS !== true && fn_isStaticUnit(p_unit) !== true;
}

/** a free mission id for the role, from the operator's name. */
function fn_readFcMissionFree(p_op, p_role, p_name) {
    return p_op?.missions?.[p_role]?.[p_name] === undefined;
}

/**
 * MP-0370 — Read FC: read a unit's flight-controller mission and commit it
 * as one addMission into the selected role. A late reply is still accepted
 * while the read stays armed, like the classic panel.
 */
export class ClssMapReadFc extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_party: '',
            m_note: null,
            /** MP-0504 — the unit+mission a successful Read FC can quick-fly. */
            m_fly: null,
        };
        this.m_flag_mounted = false;
        this.m_armed = null;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
    }

    fn_repaint() {
        if (this.m_flag_mounted === false) return;
        this.setState(prevState => ({ m_update: prevState.m_update + 1 }));
    }

    fn_onWpReadStatus(p_data) {
        if (this.m_armed === null || p_data?.partyID !== this.m_armed) return;
        const c_st = p_data.state;
        if (c_st === null || c_st === undefined) return;   // completed — the reply owns the result
        const c_list = js_session.fn_getAndruavUnitList();
        const c_name = c_list?.fn_getUnit?.(p_data.partyID)?.m_unitName ?? p_data.partyID;
        if (c_st.phase === 'timeout') {
            this.setState({ m_note: { cls: 'text-danger', text: fn_T('mapReadFcTimeout',
                'Read FC: no reply from {{name}} — the FC mission may be empty or the unit runs an older de_mavlink.',
                { name: c_name }) } });
        } else if (c_st.phase === 'failed') {
            this.setState({ m_note: { cls: 'text-danger', text: fn_T('mapReadFcFailed',
                'Read FC: the mission read from {{name}} failed.', { name: c_name }) } });
        } else {
            const c_line = fn_wpReadButtonView(c_list?.fn_getUnit?.(p_data.partyID)).line;
            if (c_line !== '') this.setState({ m_note: { cls: 'text-info', text: `Read FC: ${c_line}` } });
        }
    }

    fn_onWayPoints(p_event) {
        const me = this;
        if (me.m_armed === null || p_event === null || p_event === undefined) return;
        if (p_event.preview === true || p_event.partyID !== me.m_armed) return;
        me.m_armed = null;
        const { items, skipped } = fn_fcWayPointsToPlanItems(p_event.wps);
        if (items.length === 0) {
            me.setState({ m_note: { cls: 'text-warning', text: fn_T('mapReadFcEmpty',
                'Read FC: the FC mission has no waypoints that can be imported.') }, m_fly: null });
            return;
        }
        me.setState({ m_note: null, m_fly: null });
        fn_do_modal_prompt(
            fn_T('mapReadFc', 'Read FC'),
            fn_T('mapReadFcName', 'mission name ({{n}} items):', { n: items.length }), 'fc_mission',
            (p_in) => {
                const c_name = (p_in ?? '').trim().toLowerCase();
                if (c_name === '') return;
                const c_snap = js_opStore.fn_getSnapshot();
                const c_target = fn_readFcRole(c_snap);
                if (c_target === null) return;
                if (!fn_readFcMissionFree(c_snap.op, c_target, c_name)) {
                    fn_mapDiagLine([fn_T('mapReadFcTaken',
                        "Read FC: role '{{role}}' already has a mission '{{name}}'",
                        { role: c_target, name: c_name })]);
                    return;
                }
                const c_first = Object.keys(c_snap.op?.missions?.[c_target] ?? {}).length === 0;
                const c_res = js_opMapEditor.fn_dispatchOp({
                    type: 'addMission', role: c_target, id: c_name,
                    mission: fn_fcItemsToMission(items, c_first),
                });
                if (c_res?.ok === true) {
                    const c_unit = js_session.fn_getAndruavUnitList()?.fn_getUnit?.(p_event.partyID);
                    me.setState({ m_fly: {
                        party: p_event.partyID,
                        name: c_unit?.m_unitName ?? p_event.partyID,
                        role: c_target,
                        mission: c_name,
                    } });
                }
                if (c_res?.ok === true && skipped.length > 0) {
                    fn_mapDiagLine([fn_T('mapReadFcSkipped',
                        'Read FC: skipped {{n}} item(s): {{list}}', {
                            n: skipped.length,
                            list: skipped.map((k) => `#${k.seq} ${k.reason}`).join('; '),
                        })]);
                }
            });
    }

    fn_read(c_unit) {
        if (c_unit === undefined) return;
        this.m_armed = c_unit.getPartyID();
        this.setState({ m_note: { cls: 'text-info', text: fn_T('mapReadFcReading',
            'Read FC: reading the mission from {{name}} ...', { name: c_unit.m_unitName }) }, m_fly: null });
        AndruavClientFacade.API_requestWayPoints(c_unit, true);
    }

    render() {
        const me = this;
        const { p_state, p_noteSlot } = this.props;
        const { m_party, m_note, m_fly } = this.state;
        const c_list = js_session.fn_getAndruavUnitList();
        const c_units = (c_list?.fn_getUnitsSorted?.() ?? []).filter(fn_isReadFcDrone);
        const c_party = (m_party !== '' && c_units.some((u) => u.getPartyID() === m_party))
            ? m_party : (c_units[0]?.getPartyID() ?? '');
        const c_unit = c_units.find((u) => u.getPartyID() === c_party);
        const c_view = fn_wpReadButtonView(c_unit);
        const c_role = fn_readFcRole(p_state);

        // the menu closes after Read, so in the toolbar the outcome shows below it
        const c_fly = (m_fly === null || m_fly === undefined) ? null : (
            <button type="button" className="btn btn-outline-danger btn-sm py-0 ms-2"
                data-role="map-fly-this"
                title={fn_T('mapFlyThisTip', 'open Deploy with this unit picked for Quick fly')}
                onClick={() => {
                    if (typeof js_opDeploy.fn_requestQuickFly === 'function') {
                        js_opDeploy.fn_requestQuickFly(m_fly.party);
                    }
                }}>
                {fn_T('mapFlyThis', 'Fly this on {{name}}', { name: m_fly.name })}
            </button>);
        const c_note = (m_note === null && c_fly === null) ? null : (
            <span className="d-inline-flex align-items-center gap-1">
                {m_note !== null && (
                    <small className={m_note.cls} data-role="map-read-fc-note">{m_note.text}</small>)}
                {c_fly}
            </span>);

        return (
            <div className="ws-menu-form" data-role="map-read-fc">
                {/* the default pick follows the list as drones appear and go offline */}
                <EventBridge eventName={js_event.EE_unitAdded} onEvent={() => me.fn_repaint()} />
                <EventBridge eventName={js_event.EE_unitRemoved} onEvent={() => me.fn_repaint()} />
                <EventBridge eventName={js_event.EE_unitOnlineChanged} onEvent={() => me.fn_repaint()} />
                <EventBridge eventName={js_event.EE_wpReadStatus} onEvent={(p) => me.fn_onWpReadStatus(p)} />
                <EventBridge eventName={js_event.EE_msgFromUnit_WayPoints} onEvent={(p) => me.fn_onWayPoints(p)} />
                <span className="ws-flabel">{fn_T('mapReadFc', 'Read FC')}</span>
                <div data-role="map-read-fc-unit"
                    title={fn_T('mapReadFcUnitTip', 'the unit whose flight-controller mission to read')}>
                    <ClssAndruavUnitDropDownList p_partyID={c_party} p_filter={fn_isReadFcDrone}
                        p_showMissionMap={false}
                        p_fixed_list={c_units.length === 0
                            ? [['', fn_T('mapReadFcNoUnit', '(no unit)'), 'txt-theme-aware']] : []}
                        onSelectUnit={(v) => me.setState({ m_party: v })} />
                </div>
                <button type="button" className={'btn btn-outline-info btn-sm' + c_view.cls}
                    data-role="map-read-fc-btn"
                    disabled={c_unit === undefined || c_role === null || c_view.busy === true}
                    title={c_role === null
                        ? fn_T('mapReadFcNoRoleTip', 'add a role first — the mission lands in the selected role')
                        : fn_T('mapReadFcTip', "import the unit's FC mission as a new mission of role '{{role}}'", { role: c_role })}
                    onClick={() => me.fn_read(c_unit)}>
                    {c_view.busy === true && <span className="spinner-border spinner-border-sm me-1" />}
                    {fn_T('mapReadFcBtn', 'Read')}{c_view.label}
                </button>
                {c_note !== null && (p_noteSlot === undefined
                    ? c_note : (p_noteSlot === null ? null : createPortal(c_note, p_noteSlot)))}
            </div>
        );
    }
}

export class ClssOpMapPanel extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_aiImport: false,
            // the toolbar spots the Places panel and the Read FC note render into
            m_placeSlot: null,
            m_moreSlot: null,
            m_pickSlot: null,
            m_noteSlot: null,
            // MP-0537 — the event a Hover-at gate waits for
            m_stepEvent: 'stage.go',
        };
        this.m_flag_mounted = false;
        this.m_opUnsub = null;
        // stable toolbar slot refs (a new function each render would
        // detach/attach every pass — setState must fire once, on attach)
        const me = this;
        this.m_refPlaceSlot = (el) => { if (me.state.m_placeSlot !== el) me.setState({ m_placeSlot: el }); };
        this.m_refMoreSlot = (el) => { if (me.state.m_moreSlot !== el) me.setState({ m_moreSlot: el }); };
        this.m_refPickSlot = (el) => { if (me.state.m_pickSlot !== el) me.setState({ m_pickSlot: el }); };
        this.m_refNoteSlot = (el) => { if (me.state.m_noteSlot !== el) me.setState({ m_noteSlot: el }); };
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const me = this;
        this.m_opUnsub = js_opStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.fn_repaint();
        });
        // the workspace decides on which tabs the editor's layers stay on the map
        js_opMapEditor.fn_setActive(this.props.p_active === true);
        js_opMapEditor.fn_setOnMapTouch(this.props.p_onMapTouch ?? null);
    }

    componentDidUpdate(prevProps) {
        if (prevProps.p_active !== this.props.p_active) {
            js_opMapEditor.fn_setActive(this.props.p_active === true);
        }
        if (prevProps.p_onMapTouch !== this.props.p_onMapTouch) {
            js_opMapEditor.fn_setOnMapTouch(this.props.p_onMapTouch ?? null);
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_opUnsub !== null) {
            this.m_opUnsub();
            this.m_opUnsub = null;
        }
        js_opMapEditor.fn_setActive(false);
        js_opMapEditor.fn_setOnMapTouch(null);
    }

    fn_repaint() {
        if (this.m_flag_mounted === false) return;
        this.setState(prevState => ({ m_update: prevState.m_update + 1 }));
    }

    /** arm a draw under the name the strip shows while it runs. */
    fn_arm(p_group, p_what, p_start) {
        js_opMapEditor.fn_nameNextDraw(`${p_group} · ${p_what}`);
        p_start();
    }

    /** MP-0537 — arm one positioned step tool; RTL lands immediately. */
    fn_armStepTool(p_kind) {
        const c_event = (this.state.m_stepEvent ?? '').trim().toLowerCase();
        if (p_kind === 'hover' && !CONST_EVENT_NAME_RE.test(c_event)) {
            fn_mapDiagLine([fn_T('mapStepEventBad',
                "use a dotted event name such as stage.go for 'Hover at'")]);
            return;
        }
        const c_labels = {
            takeoff: fn_T('mapStepTakeoff', 'Takeoff'),
            hover: fn_T('mapStepHover', 'Hover at'),
            land: fn_T('mapStepLand', 'Land'),
            loiter: fn_T('mapStepLoiter', 'Loiter'),
        };
        if (p_kind === 'rtl') {
            js_opMapEditor.fn_armStepTool('rtl');
            return;
        }
        this.fn_arm(fn_T('mapGrpSteps', 'Step'), c_labels[p_kind] ?? p_kind,
            () => js_opMapEditor.fn_armStepTool(p_kind,
                p_kind === 'hover' ? { event: c_event } : {}));
    }

    /** one setFence store action per toggle — refusals land in m_diag. */
    fn_fencePatch(p_f, p_changes) {
        const c_fence = { ...p_f, ...p_changes };
        if (c_fence.max_dist_m === undefined) delete c_fence.max_dist_m;
        js_opMapEditor.fn_dispatchOp({ type: 'setFence', fence: c_fence, previousId: p_f.id });
    }

    render() {
        const me = this;
        const { m_aiImport, m_placeSlot, m_moreSlot, m_pickSlot, m_noteSlot, m_stepEvent } = this.state;
        const c_state = js_opStore.fn_getSnapshot();
        const c_pv = js_opMapEditor.fn_previewState();
        const c_diag = js_opMapEditor.fn_diag();
        const c_drawLabel = js_opMapEditor.fn_drawLabel();
        const c_grpFence = fn_T('mapGrpFence', 'Fence');
        const c_grpPattern = fn_T('mapGrpPattern', 'Pattern');
        const c_eventNames = Object.keys(c_state.op?.events ?? {}).sort();
        const c_legend = fn_mapLayerLegend(c_state.op);
        // the operation's fences (op.fences): both draw paths land here.
        // raw doc entries (not fn_mapFences) so a patch never bakes a
        // place-linked fence's resolved geometry into the document
        const c_fences = (c_state.op?.fences ?? [])
            .filter((f) => f !== null && typeof f === 'object');
        // the pattern select still needs an existing document (a pattern is
        // a mission step); the draw tools auto-create a bare op on the
        // finished shape (js_opMapEditor.fn_onShapeCreated)
        const c_canEdit = c_state.op !== null;
        const c_hasArea = fn_mapArea(c_state.op) !== null;
        // P6-03B — the Add-pattern gate (the tooltip names the refusal).
        const c_patOp = fn_opWithDetached(c_state.op, c_state.detached);
        const c_patGate = fn_patternGate(c_patOp, c_state.selection);
        // the missions a pattern can go into (same gate, asked per mission) —
        // the picker below makes the selection reachable from the Map tab
        const c_patMissions = [];
        for (const [c_role, c_ms] of Object.entries(c_patOp?.missions ?? {})) {
            for (const c_mid of Object.keys(c_ms ?? {})) {
                if (fn_patternGate(c_patOp, { role: c_role, mission: c_mid }).ok === true) {
                    c_patMissions.push({ role: c_role, mission: c_mid });
                }
            }
        }
        const c_patGateTip = (c_patGate.ok === true)
            ? fn_T('mapAddPatternTip', 'draw a mission pattern on the map')
            : fn_T(CONST_GATE_KEY[c_patGate.reason] ?? 'patGateNoMission',
                'pattern tools unavailable here');

        return (
            <div className="col-12 padding_zero css_margin_top_small" data-role="op-map-panel">
                <EventBridge eventName={js_event.EE_opMapEditorChanged}
                    onEvent={() => me.fn_repaint()} />

                {/* one toolbar: everything that adds to the map on the left, in
                 *  menus; view and less frequent actions on the right. */}
                <div className="ws-toolbar" data-role="map-tools">
                    <button type="button" className="btn btn-outline-info"
                        data-role="map-draw-area"
                        title={fn_T('mapDrawAreaTip', 'draw the operation area polygon on the map')}
                        onClick={() => me.fn_arm(fn_T('mapGrpOperation', 'Operation'), fn_T('mapAreaShort', 'area'),
                            () => js_opMapEditor.fn_drawArea())}>
                        <i className="bi bi-bounding-box me-1"></i>{fn_T('mapAreaShort', 'area')}</button>
                    <button type="button" className="btn btn-outline-warning"
                        data-role="map-draw-survey"
                        title={fn_T('mapDrawSurveyTip', 'draw a border and fill it with zigzag waypoints')}
                        onClick={() => {
                            if (c_patGate.ok === true) {
                                me.fn_arm(c_grpPattern, fn_T('mapSurveyShort', 'survey'),
                                    () => js_patternLayer.fn_startDraw('survey'));
                            } else {
                                fn_mapDiagLine([c_patGateTip]);
                            }
                        }}>
                        <i className="bi bi-grid-3x3-gap me-1"></i>{fn_T('mapSurveyShort', 'survey')}</button>
                    <ClssToolMenu p_role="map-menu-step" p_cls="btn-outline-info" p_icon="bi-signpost-2"
                        p_label={fn_T('mapGrpSteps', 'Step')}
                        p_title={fn_T('mapGrpStepsTip', 'add a flight step to the selected mission')}>
                        <button type="button" className="dropdown-item"
                            data-role="map-step-takeoff"
                            title={fn_T('mapStepTakeoffTip', 'click the launch point — inserts an explicit takeoff first')}
                            onClick={() => me.fn_armStepTool('takeoff')}>
                            <i className="bi bi-arrow-up-circle me-2"></i>{fn_T('mapStepTakeoff', 'Takeoff')}</button>
                        <div className="ws-menu-form" data-role="map-step-hover-form">
                            <span className="ws-flabel">{fn_T('mapStepEventLabel', 'hover event')}</span>
                            <input type="text" className="form-control form-control-sm"
                                data-role="map-step-event" value={m_stepEvent}
                                title={fn_T('mapStepEventTip', 'the event that releases the hover — use a dotted name such as stage.go')}
                                onChange={(e) => me.setState({ m_stepEvent: e.target.value.trim().toLowerCase() })} />
                            {c_eventNames.length > 0 && (
                                <select className="form-select form-select-sm" data-role="map-step-event-pick"
                                    value="" title={fn_T('mapStepEventPickTip', 'pick an event this operation already declares')}
                                    onChange={(e) => {
                                        if (e.target.value !== '') me.setState({ m_stepEvent: e.target.value });
                                    }}>
                                    <option value="">{fn_T('mapStepEventPick', 'declared event…')}</option>
                                    {c_eventNames.map((name) => (
                                        <option key={`sev-${name}`} value={name}>{name}</option>))}
                                </select>)}
                        </div>
                        <button type="button" className="dropdown-item"
                            data-role="map-step-hover"
                            disabled={!CONST_EVENT_NAME_RE.test((m_stepEvent ?? '').trim().toLowerCase())}
                            title={fn_T('mapStepHoverTip', 'click the hold point — adds a waypoint and an event gate')}
                            onClick={() => me.fn_armStepTool('hover')}>
                            <i className="bi bi-pause-circle me-2"></i>{fn_T('mapStepHover', 'Hover at')}</button>
                        <button type="button" className="dropdown-item"
                            data-role="map-step-land"
                            title={fn_T('mapStepLandTip', 'click the landing point')}
                            onClick={() => me.fn_armStepTool('land')}>
                            <i className="bi bi-arrow-down-circle me-2"></i>{fn_T('mapStepLand', 'Land')}</button>
                        <button type="button" className="dropdown-item"
                            data-role="map-step-loiter"
                            title={fn_T('mapStepLoiterTip', 'click the loiter point — 60 s by default')}
                            onClick={() => me.fn_armStepTool('loiter')}>
                            <i className="bi bi-arrow-repeat me-2"></i>{fn_T('mapStepLoiter', 'Loiter')}</button>
                        <button type="button" className="dropdown-item"
                            data-role="map-step-rtl"
                            title={fn_T('mapStepRtlTip', 'append return to launch — it needs no map click')}
                            onClick={() => me.fn_armStepTool('rtl')}>
                            <i className="bi bi-house me-2"></i>{fn_T('mapStepRtl', 'RTL')}</button>
                    </ClssToolMenu>
                    <ClssToolMenu p_role="map-menu-fence" p_cls="btn-outline-danger" p_icon="bi-pentagon" p_label={c_grpFence}>
                        <button type="button" className="dropdown-item"
                            data-role="map-draw-fence-poly"
                            title={fn_T('mapDrawFencePolyTip', 'draw a polygon fence')}
                            onClick={() => me.fn_arm(c_grpFence, fn_T('mapShapePolygon', 'polygon'),
                                () => js_opMapEditor.fn_drawFence('Polygon'))}>
                            <i className="bi bi-pentagon me-2"></i>{fn_T('mapShapePolygon', 'polygon')}</button>
                        <button type="button" className="dropdown-item"
                            data-role="map-draw-fence-circle"
                            title={fn_T('mapDrawFenceCircleTip', 'draw a circle fence')}
                            onClick={() => me.fn_arm(c_grpFence, fn_T('mapShapeCircle', 'circle'),
                                () => js_opMapEditor.fn_drawFence('Circle'))}>
                            <i className="bi bi-circle me-2"></i>{fn_T('mapShapeCircle', 'circle')}</button>
                        <button type="button" className="dropdown-item"
                            data-role="map-draw-fence-line"
                            title={fn_T('mapDrawFenceLineTip', 'draw a line fence')}
                            onClick={() => me.fn_arm(c_grpFence, fn_T('mapShapeLine', 'line'),
                                () => js_opMapEditor.fn_drawFence('Line'))}>
                            <i className="bi bi-bezier2 me-2"></i>{fn_T('mapShapeLine', 'line')}</button>
                    </ClssToolMenu>
                    <ClssToolMenu p_role="map-menu-pattern" p_cls="btn-outline-warning" p_icon="bi-signpost-split" p_label={c_grpPattern}
                        p_title={c_patGateTip}>
                        {c_patMissions.length > 0 && (
                            <div className="ws-menu-form">
                                <select className="form-select form-select-sm" data-role="map-pattern-mission"
                                    title={fn_T('mapPatternMissionTip', 'the flight mission the pattern is added to')}
                                    value={c_patGate.ok === true ? `${c_patGate.role}|${c_patGate.mission}` : ''}
                                    onChange={(e) => {
                                        const [c_role, c_mid] = e.target.value.split('|');
                                        if (c_mid === undefined) return;
                                        js_opStore.fn_dispatch({ type: 'select', selection: { role: c_role, mission: c_mid } });
                                    }}>
                                    <option value="">{fn_T('mapPatternPickMission', 'into mission…')}</option>
                                    {c_patMissions.map((m) => (
                                        <option key={`pm-${m.role}-${m.mission}`} value={`${m.role}|${m.mission}`}>
                                            {`${m.role === CONST_DETACHED_ROLE ? fn_T('mapMissionUnassigned', '(unattached)') : m.role} · ${m.mission}`}</option>))}
                                </select>
                            </div>)}
                        {/* P6-03B — Add pattern: pick a kind, then draw its shape.
                         *  Disabled on static roles / sensor / template missions /
                         *  no selection; the line below names the reason. */}
                        {[['survey', fn_T('patKindSurvey', 'survey')],
                            ['corridor', fn_T('patKindCorridor', 'corridor')],
                            ['orbit', fn_T('patKindOrbit', 'orbit')],
                            ['expanding_square', fn_T('patKindSq', 'expanding square')]].map(([c_kind, c_name]) => (
                            <button key={'pk' + c_kind} type="button" className="dropdown-item"
                                data-role={`map-add-pattern-${c_kind}`}
                                disabled={!c_canEdit || c_patGate.ok !== true}
                                onClick={() => me.fn_arm(c_grpPattern, c_name, () => js_patternLayer.fn_startDraw(c_kind))}>
                                {c_name}</button>))}
                        {c_patGate.ok !== true && (
                            <div className="ws-menu-note" data-role="map-pattern-why">
                                {c_patMissions.length === 0
                                    ? fn_T('mapPatternNone', 'no flight mission can take a pattern yet — add one in Flow')
                                    : c_patGateTip}</div>)}
                    </ClssToolMenu>
                    <span className="ws-menu-slot" ref={me.m_refPlaceSlot} data-role="map-place-slot" />
                    {/* the title sits on a wrapper: a disabled button shows no tooltip */}
                    <span className="d-inline-block ms-auto" data-role="map-goto-area-wrap"
                        title={c_hasArea
                            ? fn_T('mapGotoAreaTip', 'move the map to the operation area')
                            : fn_T('mapGotoAreaNone', 'draw an operation area first')}>
                        <button type="button" className="btn btn-outline-success"
                            data-role="map-goto-area" disabled={!c_hasArea}
                            onClick={() => js_opMapEditor.fn_fitArea()}>
                            <i className="bi bi-crosshair me-1"></i>{fn_T('mapGotoArea', 'go to area')}</button>
                    </span>
                    <ClssToolMenu p_role="map-menu-more" p_cls="btn-outline-success" p_icon="bi-three-dots" p_end={true}
                        p_label={fn_T('mapMenuMore', 'More')}>
                        <ClssMapReadFc p_state={c_state} p_noteSlot={m_noteSlot} />
                        <div className="dropdown-divider" />
                        {/* same two actions as the classic panel's AI row (hidden in the workspace) */}
                        <button type="button" className="dropdown-item"
                            data-role="map-ai-import"
                            title={fn_T('mapAiImportTip', 'import an AI-authored operation or a .demission package')}
                            onClick={() => me.setState({ m_aiImport: m_aiImport !== true })}>
                            <i className="bi bi-stars me-2"></i>{fn_T('mapAiImport', 'AI mission…')}</button>
                        <button type="button" className="dropdown-item"
                            data-role="map-ai-instructions"
                            title={fn_T('mapAiInstructionsTip', 'download the AI instructions zip (guide + schema + example + prompt)')}
                            onClick={() => {
                                fn_downloadAiBundle().catch((err) => {
                                    fn_do_modal_alert(fn_T('mapAiInstructions', 'AI instructions'), err.message);
                                });
                            }}>
                            <i className="bi bi-file-earmark-zip me-2"></i>{fn_T('mapAiInstructions', 'AI instructions')}</button>
                        <div className="dropdown-divider" />
                        <div ref={me.m_refMoreSlot} data-role="map-more-slot" />
                    </ClssToolMenu>
                </div>
                {c_drawLabel !== null && (
                    <div className="ws-draw-strip" data-role="map-draw-strip">
                        <span data-role="map-draw-what">{fn_T('mapDrawing', 'Drawing {{what}}', { what: c_drawLabel })}</span>
                        <button type="button" className="btn btn-outline-warning btn-sm"
                            data-role="map-draw-cancel"
                            title={fn_T('mapDrawCancelTip', 'cancel the current draw')}
                            onClick={() => { js_opMapEditor.fn_cancelDraw(); js_patternLayer.fn_cancelDraw(); }}>
                            {fn_T('mapDrawCancelBtn', 'Cancel (Esc)')}</button>
                    </div>)}
                <div ref={me.m_refPickSlot} data-role="map-pick-slot" />
                <div ref={me.m_refNoteSlot} data-role="map-note-slot" />
                {m_aiImport === true && (
                    <ClssAiImportDialog p_onClose={() => me.setState({ m_aiImport: false })} />)}

                <ClssMapMissionsPanel p_state={c_state} />

                {/* P6-03B — the selected pattern step's edit surface (the same
                 *  panel the flow side panel opens). */}
                <ClssPatternPanel />

                {/* the last refused edit, verbatim (validation bounces back here) */}
                {c_diag !== null && Array.isArray(c_diag.errors) && c_diag.errors.length > 0 && (
                    <div className="alert alert-warning py-1 px-2 mt-1 mb-0" data-role="map-edit-refused">
                        {c_diag.errors.map((msg, i) => (
                            <div key={`diag${i}`} className="smaller2">{msg}</div>))}
                    </div>)}

                {/* the op's fences — keep/hard are direct toggles; the id
                 *  button opens the same actions menu the map contextmenu
                 *  offers (rename, role scope, delete) anchored at the fence */}
                {c_fences.length > 0 && (
                    <div className="ws-section" data-role="map-fence-list">
                        <div className="ws-section-head">
                            <strong className="txt-theme-aware"
                                title={fn_T('mapFenceListTip', 'operation fences — saved in the operation, compiled into the roles they apply to')}>
                                {fn_T('mapFenceSection', 'Fences ({{n}})', { n: c_fences.length })}</strong>
                        </div>
                        <div className="ws-fence-grid">
                        {c_fences.map((f) => (
                            <div key={'fl' + f.id} data-role="map-fence" data-fence={f.id}
                                className="ws-fence-row">
                                <div className="ws-fence-cell">
                                <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware text-decoration-none"
                                    data-role="fence-menu"
                                    title={fn_T('mapFenceMenuTip', 'fence menu — rename, role scope, delete')}
                                    onClick={() => js_opMapEditor.fn_openFenceMenu(f.id)}>
                                    {f.id}
                                    <span className="badge bg-secondary ms-1">{f.shape ?? fn_T('mapFencePlace', 'place')}</span>
                                </button>
                                </div>
                                <div className="ws-fence-cell">
                                {Array.isArray(f.roles) && f.roles.length > 0 && (
                                    <span className="text-muted" data-role="fence-roles"
                                        title={fn_T('mapFenceRolesTip2', 'applies to these roles only')}>
                                        {f.roles.join(',')}</span>)}
                                </div>
                                <div className="ws-fence-cell">
                                {f.shape !== 'circle' && f.shape !== undefined && (
                                    <label className="ws-row-field">{fn_T('mapFenceDistLabel', 'max m')}
                                    <input type="number" min="0" step="1"
                                        key={'fd' + f.id + ':' + (f.max_dist_m ?? 0)}
                                        className="form-control form-control-sm" style={{ width: '72px' }}
                                        data-role="fence-max-dist"
                                        title={fn_T('mapFenceDistTip', 'allowed distance from the fence, in metres (0 = none)')}
                                        defaultValue={f.max_dist_m ?? 0}
                                        onBlur={(e) => {
                                            const c_dist = parseFloat(e.target.value);
                                            const c_next = (Number.isFinite(c_dist) && c_dist > 0) ? c_dist : undefined;
                                            if (c_next !== f.max_dist_m) me.fn_fencePatch(f, { max_dist_m: c_next });
                                        }} /></label>)}
                                </div>
                                <div className="ws-fence-cell">
                                <button type="button" data-role="fence-keep-toggle"
                                    className={'btn btn-sm w-100 '
                                        + (f.keep === 'outside' ? 'btn-outline-danger'
                                            : (f.keep === 'inside' ? 'btn-outline-success' : 'btn-outline-warning'))}
                                    title={fn_T('mapFenceKeepTip',
                                        'stay in = units stay inside · keep out = units keep out — click to switch')}
                                    onClick={() => me.fn_fencePatch(f,
                                        { keep: f.keep === 'inside' ? 'outside' : 'inside' })}>
                                    {f.keep === 'outside'
                                        ? fn_T('mapFenceKeepOut', 'keep out')
                                        : (f.keep === 'inside'
                                            ? fn_T('mapFenceKeepIn', 'stay in')
                                            : fn_T('mapFenceKeepUnset', 'keep unset'))}
                                </button>
                                </div>
                                <div className="ws-fence-cell">
                                <button type="button" data-role="fence-hard-toggle"
                                    className={'btn btn-sm '
                                        + (f.hard === true ? 'btn-warning text-dark' : 'btn-outline-secondary')}
                                    title={fn_T('mapFenceHardTip',
                                        'hard = a breach triggers the geofence handler — click to switch')}
                                    onClick={() => me.fn_fencePatch(f, { hard: !(f.hard === true) })}>
                                    {fn_T('mapFenceHard', 'hard')}
                                </button>
                                </div>
                            </div>))}
                        </div>
                    </div>)}

                <ClssPlacesPanel p_active={this.props.p_active === true}
                    p_slots={{ place: m_placeSlot, more: m_moreSlot, pick: m_pickSlot }}
                    p_onNameDraw={(p_label) => js_opMapEditor.fn_nameNextDraw(p_label)} />

                {/* the altitude-layer legend (P4B-07): base/step/count + roles */}
                {c_legend !== null && (
                    <div className="d-flex flex-wrap gap-1 mt-1" data-role="map-alt-legend"
                        title={fn_T('mapLayersTip', 'altitude layers (relative frame)')}>
                        <span className="badge bg-secondary">
                            {fn_T('mapLayers', 'alt layers {{base}}+n·{{step}}m ×{{count}}',
                                { base: c_legend.base, step: c_legend.step, count: c_legend.count })}</span>
                        {c_legend.rows.filter((r) => r.role !== undefined).map((r) => (
                            <span key={`l${r.index}`} className="badge bg-dark">
                                {`L${r.index} @${r.alt}m — ${r.role}`}</span>))}
                    </div>)}

                {/* template anchor preview controls + metrics */}
                {c_pv !== null && (
                    <div className="border rounded p-1 mt-1" data-role="map-preview">
                        <div className="d-flex flex-wrap align-items-center gap-2">
                            <strong className="smaller2" data-role="map-preview-title">
                                {fn_T('mapPreviewTitle', 'preview {{role}}.{{mission}}',
                                    { role: c_pv.role, mission: c_pv.mission })}</strong>
                            <label className="smaller2 margin_zero">
                                {fn_T('mapPreviewN', 'fleet n')}
                                <input type="range" className="form-range d-inline-block align-middle ms-1"
                                    style={{ width: '80px' }} min={1} max={c_pv.max_n} step={1}
                                    value={c_pv.n ?? 1} data-role="map-preview-n"
                                    onChange={(e) => js_opMapEditor.fn_setPreviewN(e.target.value)} />
                                <span className="ms-1">{c_pv.n ?? 1}/{c_pv.max_n}</span>
                            </label>
                            <label className="smaller2 margin_zero">
                                {fn_T('mapPreviewUnc', 'unc ±m')}
                                <input type="range" className="form-range d-inline-block align-middle ms-1"
                                    style={{ width: '80px' }} min={0} max={200} step={5}
                                    value={c_pv.unc_m} data-role="map-preview-unc"
                                    onChange={(e) => js_opMapEditor.fn_setPreviewUnc(e.target.value)} />
                                <span className="ms-1">{c_pv.unc_m}m</span>
                            </label>
                        </div>
                        {c_pv.result !== null && c_pv.result !== undefined && (
                            <div className="smaller2 mt-1" data-role="map-preview-metrics">
                                {c_pv.result.ok === true ? (
                                    <span>
                                        {fn_T('mapPreviewStats',
                                            '{{items}} items · {{route}} m · ~{{eta}} s · {{sectors}} sectors · {{ms}} ms',
                                            {
                                                items: c_pv.result.items_total,
                                                route: Math.round(c_pv.result.route_m),
                                                eta: Math.round(c_pv.result.eta_s),
                                                sectors: c_pv.result.sectors.length,
                                                ms: Math.round(c_pv.elapsed_ms ?? 0),
                                            })}
                                        <span className="text-muted ms-1" title={c_pv.result.hash}>
                                            {`#${(c_pv.result.hash ?? '').slice(7, 19)}`}</span>
                                        {c_pv.result.layer_limit !== undefined && (
                                            <span className="text-warning ms-1">
                                                {fn_T('mapPreviewLayerLimit',
                                                    'layers: wanted {{wanted}}, {{free}} free',
                                                    { wanted: c_pv.result.layer_limit.wanted, free: c_pv.result.layer_limit.free })}</span>)}
                                        {c_pv.result.warnings.map((w, i) => (
                                            <div key={`pvw${i}`} className="text-warning">{w}</div>))}
                                    </span>
                                ) : (
                                    <span className="text-danger" data-role="map-preview-error">
                                        {c_pv.result.error}</span>)}
                                {c_pv.result.sectors?.filter((s) => s.error !== undefined).map((s) => (
                                    <div key={`pve${s.index}`} className="text-danger">
                                        {`#${s.index} ${s.error}`}</div>))}
                            </div>)}
                    </div>)}
            </div>
        );
    }
}

export default ClssOpMapPanel;
