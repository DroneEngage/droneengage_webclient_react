/**
 * TASK-P6-03B — ClssPatternPanel: the pattern tools' edit surface.
 * Selecting a pattern step (flow/list row, map outline, or a finished
 * draw) opens this same panel in every host — it edits the authored
 * parametric step, never the generated lanes (those live on the map
 * via js_patternLayer).
 *
 * Every commit is one typed store action through usePatternStep.patch —
 * number fields debounce ~150 ms so the map regenerates live without
 * flooding the undo trail. Camera values persist per browser under
 * 'de.pattern.camera' and become the next pattern's defaults.
 *
 * Groups: geometry (+ the map-edit toggle), altitude/frame (+ the
 * terrain warning), spacing/camera, heading/start/overshoot, nav
 * extras, camera trigger, lane actions (capability forms), findings,
 * the summary line, "Convert to waypoints" (one commit — undo restores
 * the authored pattern), and the step's own delete and move to another
 * mission (a draft too). A survey shows as the yellow labelled form,
 * the toolbar 'survey' button opens the same step.
 */
import React, { useEffect, useRef, useState } from 'react';
import i18n from '../../../js/i18n.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import { fn_capActionHidden } from '../../../js/config/js_siteConfig.js';
import { usePatternStep } from '../../../js/hooks/usePatternStep.js';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import * as js_session from '../../../js/state/session.js';
import {
    fn_registryFromStub, fn_registryFromUnitCaps,
} from '../../../js/core/mission/capRegistry';
import { ClssStepEventsDialog } from './jsc_step_events_dialog.jsx';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import {
    fn_patternGeom, fn_patternHeading, fn_patternGate, fn_patternDraw, fn_compassName, fn_patternOverlap,
    fn_patternAnchor, fn_patternMoveCenterPatch,
} from '../../../js/core/mission/workspace/patternProjection';
import {
    fn_placeGeoms, fn_stepPlaceResolved, fn_opWithDetached, CONST_DETACHED_ROLE,
} from '../../../js/core/mission/workspace/mapProjection';
import { fn_isPlaceRef, fn_placeGeometry } from '../../../js/core/mission/places/places';
import { js_operation } from '../../../js/plan/js_operation.js';
import { ClssMicroNudge } from '../../micro_gadgets/jsc_mctrl_nudge.jsx';

/** field/patch debounce — spec: regenerate ~150 ms after the last input. */
const CONST_PATCH_DEBOUNCE_MS = 150;
/** metres per degree of latitude (longitude divides by cos(lat)). */
const CONST_M_PER_DEG = 111320;

const c_inputCls = 'form-control form-control-sm';
const c_selectCls = 'form-select form-select-sm';

function fn_T(p_key, p_default, p_params) {
    return i18n.t(p_key, {
        ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_params ?? {}),
    });
}

/**
 * A number input whose store write debounces ~150 ms. External commits
 * (map drags, undo) re-sync the draft; the field keeps the user's own
 * keystrokes while a typed-but-unflushed value is in flight.
 */
function FnNumField(p_props) {
    const [m_draft, setDraft] = useState(
        (p_props.value === undefined || p_props.value === null) ? '' : String(p_props.value));
    const m_committedRef = useRef(p_props.value);
    const m_sentRef = useRef(undefined);
    const m_timerRef = useRef(null);
    useEffect(() => {
        if (m_committedRef.current !== p_props.value) {
            m_committedRef.current = p_props.value;
            if (p_props.value !== m_sentRef.current) {
                setDraft((p_props.value === undefined || p_props.value === null)
                    ? '' : String(p_props.value));
            }
        }
    }, [p_props.value]);
    useEffect(() => () => {
        if (m_timerRef.current !== null) clearTimeout(m_timerRef.current);
    }, []);
    const fn_onChange = (e) => {
        const c_raw = e.target.value;
        setDraft(c_raw);
        if (m_timerRef.current !== null) clearTimeout(m_timerRef.current);
        m_timerRef.current = setTimeout(() => {
            m_timerRef.current = null;
            const c_v = c_raw.trim() === '' ? undefined : Number(c_raw);
            if (c_v !== undefined && Number.isNaN(c_v)) return;
            m_sentRef.current = c_v;
            p_props.onCommit(c_v);
        }, CONST_PATCH_DEBOUNCE_MS);
    };
    return (
        <input type="number" className={c_inputCls + (p_props.noSpin === true ? ' css_num_nospin' : '')}
            style={{ width: p_props.width ?? '80px' }}
            data-role={p_props.role} title={p_props.title}
            min={p_props.min} max={p_props.max} step={p_props.step ?? 1}
            value={m_draft} onChange={fn_onChange} />
    );
}

/** one labelled control row. */
function FnRow(p_props) {
    return (
        <div className="d-flex align-items-center gap-1 mb-1" data-role={p_props.role}>
            <span className="text-muted" style={{ minWidth: '86px' }}>{p_props.label}</span>
            {p_props.children}
        </div>
    );
}

/** one labelled field of the survey form: the label sits above it. */
function FnCell(p_props) {
    return (
        <div className={`col-${p_props.col ?? 6}`} data-role={p_props.role}>
            <label className="form-label smaller2 mb-0">{p_props.label}</label>
            {p_props.children}
        </div>
    );
}

function fn_formatDistance(p_m) {
    return p_m >= 1000 ? `${(p_m / 1000).toFixed(2)} km` : `${Math.round(p_m)} m`;
}

function fn_formatArea(p_m2) {
    return p_m2 >= 10000 ? `${(p_m2 / 10000).toFixed(2)} ha` : `${Math.round(p_m2)} m²`;
}

function fn_formatDuration(p_s) {
    const c_m = Math.floor(p_s / 60);
    const c_s = Math.round(p_s % 60);
    return c_m > 0 ? `${c_m} min ${c_s} s` : `${c_s} s`;
}

export function ClssPatternPanel() {
    const c_pat = usePatternStep();
    const [, setTick] = useState(0);
    /* MP-0417 — lane start/end actions edit in the shared step-events
     * popup (lane mode: reached-only, max four, no signals section).
     * Hooks must stay above the early return below. */
    const [m_laneDialog, setLaneDialog] = useState(null);   // {end, focus}
    const [m_refusal, setRefusal] = useState(null);         // a refused delete or move
    /* a draft skips validation, so an old step can hold an overlap the
     * expansion refuses: convert it, the lanes then draw again */
    const c_fpNow = c_pat.selected?.step?.footprint;
    useEffect(() => {
        if (c_fpNow === undefined) return;
        const c_fixed = { ...c_fpNow };
        for (const c_key of ['side_overlap', 'front_overlap']) {
            if (typeof c_fpNow[c_key] === 'number') c_fixed[c_key] = fn_patternOverlap(c_fpNow[c_key]);
        }
        if (c_fixed.side_overlap !== c_fpNow.side_overlap
            || c_fixed.front_overlap !== c_fpNow.front_overlap) {
            c_pat.patch({ footprint: c_fixed });
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [c_fpNow]);
    if (c_pat.selected === null || c_pat.draw === null) return null;

    const c_sel = c_pat.selected;
    const c_step = c_sel.step;
    const c_kind = c_step.pattern;
    const c_draw = c_pat.draw;
    const c_summary = c_pat.summary;
    /* MP-0307 — the geometry field ('area'|'path'|'center') may be a
     * '@name' ref; metrics below read the place-resolved step so a
     * linked pattern still shows its real numbers. */
    const c_places = fn_placeGeoms(js_operation.m_operation);
    const c_stepResolved = fn_stepPlaceResolved(c_step, c_places);
    const c_geom = c_stepResolved === c_step ? c_pat.geom : fn_patternGeom(c_stepResolved);
    const c_geoKey = (c_kind === 'survey') ? 'area'
        : (c_kind === 'corridor') ? 'path' : 'center';
    const c_geoKinds = (c_geoKey === 'area') ? ['polygon']
        : (c_geoKey === 'path') ? ['polyline', 'route'] : ['point'];
    const c_geoVal = c_step[c_geoKey];
    const c_geoLinked = fn_isPlaceRef(c_geoVal);
    const c_isLane = (c_kind === 'survey' || c_kind === 'corridor');
    const c_isSurvey = (c_kind === 'survey');
    const c_usesCamera = c_step.footprint !== undefined;

    /* the role's capability registry for the lane-action pickers */
    const c_bound = (js_opDeploy.fn_binding() ?? {})[c_sel.role] ?? [];
    const c_unit = c_bound.length > 0
        ? js_session.fn_getAndruavUnitList()?.fn_getUnit?.(c_bound[0]) : null;
    const c_caps = c_unit?.m_Capabilities;
    const c_registry = (c_caps === null || c_caps === undefined)
        ? fn_registryFromStub() : fn_registryFromUnitCaps(c_caps, c_unit.m_unitName);
    const c_actions = (c_registry.actions?.() ?? []).filter((a) => !fn_capActionHidden(a));

    const c_stepPath = `missions.${c_sel.role}.${c_sel.mission}.steps[${c_sel.index}]`;
    const c_findings = [];
    for (const c_f of (c_pat.checks?.errors ?? [])) {
        if (typeof c_f?.path === 'string' && c_f.path.startsWith(c_stepPath)) {
            c_findings.push({ sev: 'error', message: c_f.message });
        }
    }
    for (const c_f of (c_pat.checks?.warnings ?? [])) {
        if (typeof c_f?.path === 'string' && c_f.path.startsWith(c_stepPath)) {
            c_findings.push({ sev: 'warning', message: c_f.message });
        }
    }
    for (const c_f of (c_pat.checks?.findings ?? [])) {
        if (typeof c_f?.path === 'string' && c_f.path.startsWith(c_stepPath)) {
            c_findings.push({ sev: c_f.sev ?? 'info', message: c_f.message });
        }
    }
    for (const c_n of c_draw.notes) {
        c_findings.push({ sev: (c_n.level === 'warn') ? 'warning' : (c_n.level ?? 'info'), message: c_n.message });
    }

    const fn_patch = (p_patch, p_group) => c_pat.patch(p_patch, p_group);

    /** persist the camera row as the next pattern's defaults. */
    const fn_saveCamera = (p_step) => {
        const c_fp = p_step.footprint ?? {};
        const c_ct = p_step.cam_trigger;
        c_pat.saveCamera({
            hfov_deg: c_fp.hfov_deg, vfov_deg: c_fp.vfov_deg,
            side_overlap: c_fp.side_overlap, front_overlap: c_fp.front_overlap,
            trigg: (typeof c_ct === 'string') ? c_ct
                : (c_ct !== null && typeof c_ct === 'object') ? 'dist' : 'off',
            trigg_dist: (c_ct !== null && typeof c_ct === 'object') ? c_ct.dist_m : undefined,
        });
    };

    const fn_footprintPatch = (p_key, p_v) => {
        const c_fp = { ...(c_step.footprint ?? {}) };
        if (p_v === undefined) delete c_fp[p_key];
        else c_fp[p_key] = p_key.endsWith('_overlap') ? fn_patternOverlap(p_v) : p_v;
        const c_next = { ...c_step, footprint: c_fp };
        fn_patch({ footprint: c_fp });
        fn_saveCamera(c_next);
    };

    /** spacing mode toggle: exactly one of spacing | footprint. */
    const fn_spacingMode = (p_mode) => {
        if (p_mode === 'camera') {
            const c_saved = c_pat.cameraDefaults() ?? {};
            const c_fp = {
                hfov_deg: (typeof c_saved.hfov_deg === 'number') ? c_saved.hfov_deg : 60,
                vfov_deg: (typeof c_saved.vfov_deg === 'number') ? c_saved.vfov_deg : 45,
                side_overlap: (typeof c_saved.side_overlap === 'number') ? c_saved.side_overlap : 0.3,
                front_overlap: (typeof c_saved.front_overlap === 'number') ? c_saved.front_overlap : 0.6,
            };
            fn_patch({ spacing: undefined, footprint: c_fp });
        } else {
            fn_patch({ footprint: undefined, spacing: 40 });
        }
    };

    const fn_triggMode = (p_mode) => {
        const c_patch = {};
        if (p_mode === 'auto') {
            c_patch.cam_trigger = 'auto';
            /* MP-0409 — 'auto' derives from the footprint; orbit/
             * expanding_square carry one only to feed the trigger, so
             * seed it from the saved camera values (the footprint rows
             * then edit it). Lane kinds keep theirs — it sets spacing. */
            if (c_isLane !== true && c_step.footprint === undefined) {
                const c_saved = c_pat.cameraDefaults() ?? {};
                c_patch.footprint = {
                    hfov_deg: (typeof c_saved.hfov_deg === 'number') ? c_saved.hfov_deg : 60,
                    vfov_deg: (typeof c_saved.vfov_deg === 'number') ? c_saved.vfov_deg : 45,
                    side_overlap: (typeof c_saved.side_overlap === 'number') ? c_saved.side_overlap : 0.3,
                    front_overlap: (typeof c_saved.front_overlap === 'number') ? c_saved.front_overlap : 0.6,
                };
            }
        } else {
            c_patch.cam_trigger = (p_mode === 'dist') ? { dist_m: 20 } : undefined;
            /* MP-0409 — off a lane kind the footprint only fed 'auto'. */
            if (c_isLane !== true) c_patch.footprint = undefined;
        }
        fn_patch(c_patch);
    };

    /** lane_actions.start|end[i] = {on:'reached', do, with?}. */
    const fn_laneActionPatch = (p_end, p_list) => {
        const c_start = p_end === 'start' ? p_list : (c_step.lane_actions?.start ?? []);
        const c_end = p_end === 'end' ? p_list : (c_step.lane_actions?.end ?? []);
        // the validator refuses an empty list — drop emptied ends entirely
        const c_next = {};
        if (c_start.length > 0) c_next.start = c_start;
        if (c_end.length > 0) c_next.end = c_end;
        fn_patch({ lane_actions: Object.keys(c_next).length > 0 ? c_next : undefined });
    };

    const fn_laneEndName = (p_end) => fn_T(
        `patLane${p_end === 'start' ? 'Start' : 'End'}`,
        p_end === 'start' ? 'lane start' : 'lane end');

    const fn_renderLaneActions = (p_end) => {
        const c_list = c_step.lane_actions?.[p_end] ?? [];
        return (
            <div data-role={`pat-lane-${p_end}`} className="mb-1">
                <div className="d-flex flex-wrap align-items-center gap-1">
                    <span className="text-muted" style={{ minWidth: '86px' }}>
                        {fn_laneEndName(p_end)}</span>
                    {c_list.map((p_a, p_i) => (
                        <button key={`la${p_end}${p_i}`} type="button"
                            className="badge bg-dark border border-secondary"
                            data-role={`pat-lane-${p_end}-chip-${p_i}`}
                            title={fn_T('patLaneActionTip', 'fire a capability action on every lane')}
                            onClick={() => setLaneDialog({ end: p_end, focus: p_i })}>
                            {p_a.do}
                        </button>))}
                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                        data-role={`pat-lane-${p_end}-edit`}
                        disabled={c_actions.length === 0}
                        title={fn_T('patLaneActionTip', 'fire a capability action on every lane')}
                        onClick={() => setLaneDialog({ end: p_end, focus: null })}>
                        {fn_T('patLaneActionEdit', 'actions…')}</button>
                </div>
            </div>
        );
    };

    /** "Convert to waypoints" — confirm, then one commit. */
    const fn_explode = () => {
        const c_prev = c_pat.explodePreview();
        if (c_prev === null) return;
        const c_warn = (c_prev.droppedTrigg > 0)
            ? ` ${fn_T('patExplodeTriggWarn',
                '{{count}} camera-trigger segment(s) cannot be authored and will be dropped.',
                { count: c_prev.droppedTrigg })}`
            : '';
        fn_do_modal_confirmation(
            fn_T('patExplodeTitle', 'Convert to waypoints'),
            fn_T('patExplodeMsg',
                'Replace "{{id}}" with its {{count}} generated waypoints? The pattern settings are lost (undo restores them).',
                { id: c_step.id, count: c_prev.added }) + c_warn,
            (p_ok) => {
                if (p_ok !== true) return;
                c_pat.explode();
            }, 'YES', 'bg-warning txt-theme-aware');
    };

    const fn_showResult = (p_res) => setRefusal(p_res?.ok === true ? null
        : (p_res?.errors ?? []).map((d) => d.message).join('; '));
    const fn_delete = () => {
        const c_res = js_opStore.fn_dispatch({
            type: 'deleteStep', role: c_sel.role, mission: c_sel.mission, index: c_sel.index,
        });
        fn_showResult(c_res);
        if (c_res?.ok === true) {
            js_opStore.fn_dispatch({
                type: 'select', selection: { role: c_sel.role, mission: c_sel.mission },
            });
        }
    };
    const fn_moveTo = (p_key) => {
        const [c_role, c_mission] = p_key.split('/');
        fn_showResult(js_opStore.fn_dispatch({
            type: 'moveStepToMission', role: c_sel.role, mission: c_sel.mission,
            index: c_sel.index, toRole: c_role, toMission: c_mission,
        }));
    };
    // the missions a pattern can go into, drafts too
    const c_snap = js_opStore.fn_getSnapshot();
    const c_view = fn_opWithDetached(c_snap.op, c_snap.detached);
    const c_targets = [];
    for (const [c_role, c_lib] of Object.entries(c_view?.missions ?? {})) {
        for (const c_mid of Object.keys(c_lib ?? {})) {
            if ((c_role !== c_sel.role || c_mid !== c_sel.mission)
                && fn_patternGate(c_view, { role: c_role, mission: c_mid }).ok === true) {
                c_targets.push({ role: c_role, mission: c_mid });
            }
        }
    }

    const c_ct = c_step.cam_trigger;
    const c_triggMode = (c_ct === undefined || c_ct === 'off') ? 'off'
        : (c_ct === 'auto') ? 'auto' : 'dist';
    const c_heading = fn_patternHeading(c_step);
    /* the geometry anchor as [lat,lng] — orbit/expanding_square store
     * `center`, vertex kinds get the centroid; drives the center row */
    const c_anchor = (c_geoLinked !== true) ? fn_patternAnchor(c_stepResolved) : null;
    const fn_centerCommit = (p_idx, p_v) => {
        if (p_v === undefined || c_anchor === null) return;
        const c_ll = [c_anchor[0], c_anchor[1]];
        c_ll[p_idx] = p_v;
        const c_patch = fn_patternMoveCenterPatch(c_step, c_ll);
        if (c_patch !== null) fn_patch(c_patch);
    };
    const c_terrWarn = (c_step.frame === 'terrain' && c_pat.terrain !== null
        && c_pat.terrain.known === true && c_pat.terrain.enabled !== true);

    /* the survey form: named start corners, by where the first waypoint lies */
    const fn_cornerName = (p_n) => {
        const c_mission = c_view?.missions?.[c_sel.role]?.[c_sel.mission];
        const c_center = fn_patternAnchor(c_stepResolved);
        if (c_mission === undefined || c_center === null) return null;
        const c_steps = [...c_mission.steps];
        c_steps[c_sel.index] = { ...c_step, start: p_n };
        const c_first = fn_patternDraw({
            ...c_view,
            missions: { ...c_view.missions, [c_sel.role]: {
                ...c_view.missions[c_sel.role], [c_sel.mission]: { ...c_mission, steps: c_steps },
            } },
        }, c_sel.role, c_sel.mission, c_sel.index)?.items?.[0]?.pos;
        return c_first === undefined ? null : fn_compassName(c_center, c_first);
    };
    const c_missionSteps = c_view?.missions?.[c_sel.role]?.[c_sel.mission]?.steps ?? [];
    const c_canReplace = c_missionSteps.some((s, i) => i !== c_sel.index
        && s?.nav !== 'takeoff' && !(s?.nav === 'rtl' && i === c_missionSteps.length - 1));
    const fn_replaceAll = () => {
        fn_do_modal_confirmation(
            fn_T('surveyGoesTo', 'Waypoints go to'),
            fn_T('surveyReplaceAll', 'Replace ALL steps of the mission except takeoff and a final return'),
            (p_ok) => {
                if (p_ok !== true) return;
                fn_showResult(js_opStore.fn_dispatch({
                    type: 'replaceMissionSteps', role: c_sel.role, mission: c_sel.mission, index: c_sel.index,
                }));
            }, 'YES', 'bg-warning txt-theme-aware');
    };
    const c_fullW = '100%';
    const fn_renderSurveyForm = () => (
        <div className="row g-2">
            <FnCell role="pat-alt-row" label={fn_T('surveyAltitude', 'Altitude (m)')}>
                <FnNumField role="pat-alt" min={1} width={c_fullW} value={c_step.alt}
                    onCommit={(v) => v !== undefined && fn_patch({ alt: v })} />
            </FnCell>
            <FnCell label={fn_T('surveyFrame', 'Altitude frame')}>
                <select className={c_selectCls} data-role="pat-frame" value={c_step.frame ?? 'rel'}
                    onChange={(e) => fn_patch({ frame: e.target.value })}>
                    <option value="rel">{fn_T('surveyFrameRel', 'Relative to Home')}</option>
                    <option value="abs">{fn_T('surveyFrameAbs', 'Absolute (MSL)')}</option>
                    <option value="terrain">{fn_T('surveyFrameTerrain', 'Terrain')}</option>
                </select>
            </FnCell>
            {c_terrWarn === true && (
                <div className="col-12">
                    <div className="alert alert-warning py-1 px-2 mb-0 smaller2" data-role="pat-terrain-warn">
                        {fn_T('patTerrainWarn',
                            'terrain frame but TERRAIN_ENABLE is off on {{unit}} — the firmware will fly this as relative',
                            { unit: c_pat.terrain?.unit ?? '?' })}
                    </div>
                </div>)}
            <FnCell role="pat-spacing-mode-row" label={fn_T('patSpacingMode', 'spacing by')}>
                <select className={c_selectCls} data-role="pat-spacing-mode"
                    value={c_usesCamera ? 'camera' : 'dist'}
                    onChange={(e) => fn_spacingMode(e.target.value)}>
                    <option value="dist">{fn_T('patSpacingDist', 'distance')}</option>
                    <option value="camera">{fn_T('patSpacingCam', 'camera footprint')}</option>
                </select>
            </FnCell>
            <FnCell label={fn_T('surveySpacing', 'Line spacing (m)')}>
                {c_usesCamera
                    ? (<input type="text" className={c_inputCls} readOnly disabled
                        data-role="pat-spacing-resolved"
                        title={fn_T('surveySpacingCamTip', 'calculated from the camera: select distance in spacing by to type a value')}
                        value={c_draw.spacingM !== undefined ? c_draw.spacingM.toFixed(1) : ''} />)
                    : (<FnNumField role="pat-spacing" min={2} width={c_fullW}
                        title={fn_T('patSpacingTip', 'lane spacing, metres (>= 2)')}
                        value={c_step.spacing}
                        onCommit={(v) => v !== undefined && fn_patch({ spacing: v })} />)}
            </FnCell>
            {c_usesCamera === true && (<>
                <FnCell role="pat-hfov-row" label={fn_T('patHfov', 'hfov deg')}>
                    <FnNumField role="pat-hfov" min={1} max={179} width={c_fullW}
                        value={c_step.footprint?.hfov_deg}
                        onCommit={(v) => fn_footprintPatch('hfov_deg', v)} />
                </FnCell>
                <FnCell label={fn_T('patVfov', 'vfov deg (optional)')}>
                    <FnNumField role="pat-vfov" min={1} max={179} width={c_fullW}
                        value={c_step.footprint?.vfov_deg}
                        onCommit={(v) => fn_footprintPatch('vfov_deg', v)} />
                </FnCell>
                <FnCell role="pat-ovl-row" label={fn_T('patSideOverlap', 'side overlap')}>
                    <FnNumField role="pat-side-ov" min={0} max={0.9} step={0.05} width={c_fullW}
                        value={c_step.footprint?.side_overlap}
                        onCommit={(v) => fn_footprintPatch('side_overlap', v)} />
                </FnCell>
                <FnCell label={fn_T('patFrontOverlap', 'front overlap')}>
                    <FnNumField role="pat-front-ov" min={0} max={0.9} step={0.05} width={c_fullW}
                        value={c_step.footprint?.front_overlap}
                        onCommit={(v) => fn_footprintPatch('front_overlap', v)} />
                </FnCell></>)}
            <FnCell col={12} role="pat-heading-row" label={fn_T('surveyAngle', 'Line direction (°)')}>
                <div className="d-flex align-items-center gap-1">
                    <FnNumField role="pat-heading" min={0} max={360} step={5} width="110px"
                        value={c_step.heading}
                        onCommit={(v) => fn_patch({ heading: v })} />
                    <button type="button" className="btn btn-outline-light btn-sm"
                        data-role="pat-heading-edge"
                        title={fn_T('surveyAlignTip', 'Align lines with the longest border edge (fewest turns)')}
                        disabled={c_step.heading === undefined}
                        onClick={() => fn_patch({ heading: undefined })}>
                        <i className="bi bi-magic"></i></button>
                    {c_heading !== undefined && (
                        <span className="text-muted smaller2" data-role="pat-heading-resolved">
                            {`→ ${Math.round(c_heading)}°`}</span>)}
                </div>
                <input type="range" className="form-range" min={0} max={179} step={1}
                    data-role="pat-heading-slider"
                    aria-label={fn_T('surveyAngle', 'Line direction (°)')}
                    value={Math.round(c_step.heading ?? c_heading ?? 0) % 180}
                    onChange={(e) => fn_patch({ heading: Number(e.target.value) }, 'pat-heading')} />
            </FnCell>
            <FnCell role="pat-start-row" label={fn_T('surveyStart', 'Start corner')}>
                <select className={c_selectCls} data-role="pat-start"
                    value={c_step.start === undefined ? 'nearest' : String(c_step.start)}
                    onChange={(e) => fn_patch({
                        start: e.target.value === 'nearest' ? undefined : Number(e.target.value),
                    })}>
                    <option value="nearest">{fn_T('patStartNearest', 'nearest')}</option>
                    {[0, 1, 2, 3].map((n) => (
                        <option key={'st' + n} value={String(n)}>
                            {`${fn_cornerName(n) ?? fn_T('patStartCorner', 'corner {{n}}', { n })} (${n % 2 === 0 ? '→' : '←'})`}
                        </option>))}
                </select>
            </FnCell>
            <FnCell role="pat-accept-row" label={(
                <>
                    <input type="checkbox" className="form-check-input me-1" data-role="pat-speed-on"
                        checked={c_step.speed !== undefined}
                        onChange={(e) => fn_patch({ speed: e.target.checked ? 5 : undefined })} />
                    {fn_T('surveySpeed', 'Speed (m/s)')}
                </>)}>
                <FnNumField role="pat-speed" min={1} width={c_fullW} step={0.5}
                    title={fn_T('patSpeedTip', 'cruise speed, m/s')}
                    value={c_step.speed}
                    onCommit={(v) => fn_patch({ speed: v })} />
            </FnCell>
            <FnCell role="pat-overshoot-row" label={fn_T('surveyInset', 'Inset from border (m)')}>
                <FnNumField role="pat-inset" min={0} width={c_fullW}
                    title={fn_T('patInsetTip', 'metres to stay inside the border at lane ends')}
                    value={c_step.inset}
                    onCommit={(v) => fn_patch({ inset: v })} />
            </FnCell>
            <FnCell label={fn_T('surveyOvershoot', 'Overshoot / turn (m)')}>
                <FnNumField role="pat-overshoot" min={0} width={c_fullW}
                    title={fn_T('patOvershootTip', 'metres to fly past the lane ends')}
                    value={c_step.overshoot}
                    onCommit={(v) => fn_patch({ overshoot: v })} />
            </FnCell>
            <FnCell label={fn_T('surveyAccept', 'Accept radius (m)')}>
                <FnNumField role="pat-accept" min={1} width={c_fullW}
                    title={fn_T('patAcceptTip', 'waypoint accept radius, metres')}
                    value={c_step.accept_radius}
                    onCommit={(v) => fn_patch({ accept_radius: v })} />
            </FnCell>
            <FnCell role="pat-trigg-row" label={fn_T('surveyTrigger', 'Camera trigger')}>
                <div className="d-flex align-items-center gap-1">
                    <select className={c_selectCls} data-role="pat-cam-trigg" value={c_triggMode}
                        onChange={(e) => fn_triggMode(e.target.value)}>
                        <option value="off">{fn_T('patTriggOff', 'off')}</option>
                        <option value="auto">{fn_T('patTriggAuto', 'auto')}</option>
                        <option value="dist">{fn_T('patTriggDist', 'distance')}</option>
                    </select>
                    {c_triggMode === 'dist' && (
                        <FnNumField role="pat-trigg-dist" min={1} width="70px"
                            value={typeof c_ct === 'object' ? c_ct?.dist_m : undefined}
                            onCommit={(v) => v !== undefined && fn_patch({ cam_trigger: { dist_m: v } })} />)}
                    {c_draw.triggDistM !== null && (
                        <span className="text-muted smaller2 text-nowrap" data-role="pat-trigg-resolved">
                            {`→ ${c_draw.triggDistM} m`}</span>)}
                </div>
            </FnCell>
            <div className="col-12">
                {fn_renderLaneActions('start')}
                {fn_renderLaneActions('end')}
            </div>
            <FnCell col={12} label={fn_T('surveyGoesTo', 'Waypoints go to')}>
                <div className="d-flex align-items-center gap-1">
                    <select className={c_selectCls} data-role="pat-move" value=""
                        title={fn_T('patMoveTip', 'move this pattern to another mission')}
                        onChange={(e) => { if (e.target.value !== '') fn_moveTo(e.target.value); }}>
                        <option value="">
                            {`${c_sel.role === CONST_DETACHED_ROLE ? fn_T('mapMissionUnassigned', '(unattached)') : c_sel.role} › ${c_sel.mission} (${c_missionSteps.length})`}
                        </option>
                        {c_targets.map((t) => (
                            <option key={`${t.role}/${t.mission}`} value={`${t.role}/${t.mission}`}>
                                {`${t.role === CONST_DETACHED_ROLE ? fn_T('mapMissionUnassigned', '(unattached)') : t.role} › ${t.mission}`}
                            </option>))}
                    </select>
                    {c_canReplace && (
                        <button type="button" className="btn btn-outline-warning btn-sm text-nowrap"
                            data-role="pat-replace-all"
                            title={fn_T('surveyReplaceAll', 'Replace ALL steps of the mission except takeoff and a final return')}
                            onClick={fn_replaceAll}>
                            {fn_T('surveyReplaceShort', 'replace all')}</button>)}
                </div>
            </FnCell>
        </div>
    );

    return (
        <div className={`border ${c_isSurvey ? 'border-warning' : 'border-info'} rounded p-1 mt-1`} data-role="pattern-panel">
            <EventBridge eventName={js_event.EE_opMapEditorChanged}
                onEvent={() => setTick((v) => v + 1)} />

            {/* header: kind + id + map handles + focus */}
            <div className={`d-flex flex-wrap align-items-center gap-1 mb-1${c_isSurvey ? ' bg-warning text-dark rounded p-1' : ''}`}
                data-role="pat-header">
                {c_isSurvey && <strong data-role="pat-survey-title">{fn_T('surveyTitle', 'Survey: Zigzag Waypoints')}</strong>}
                <span className={`badge ${c_isSurvey ? 'bg-dark text-warning' : 'bg-info text-dark'}`} data-role="pat-kind">{c_kind}</span>
                <strong className={c_isSurvey ? '' : 'txt-theme-aware'} data-role="pat-id">{c_step.id}</strong>
                <span className="ms-auto d-flex align-items-center gap-1">
                    <label className="smaller2 margin_zero" data-role="pat-edit-map-wrap">
                        <input type="checkbox" className="form-check-input me-1"
                            data-role="pat-edit-map"
                            checked={c_pat.handlesOn()}
                            onChange={(e) => c_pat.setHandlesOn(e.target.checked === true)} />
                        {fn_T('patEditMap', 'edit on map')}
                    </label>
                    <button type="button" className={`btn ${c_isSurvey ? 'btn-outline-dark' : 'btn-outline-info'} btn-sm py-0`}
                        data-role="pat-focus" title={fn_T('patFocusTip', 'centre the map on this pattern')}
                        onClick={() => c_pat.focusPattern()}>⌖</button>
                </span>
            </div>

            {c_isSurvey && c_geoLinked !== true && (
                <p className="smaller2 text-warning mb-1" data-role="pat-survey-hint">
                    {fn_T('surveyHint', 'Preview is drawn on the map. Drag the border corners to reshape it.')}</p>)}

            {/* authored geometry metrics */}
            {c_geom !== null && (
                <div className="smaller2 text-muted mb-1" data-role="pat-geom">
                    {c_geom.vertices > 0 && `${fn_T('patGeomVerts', '{{count}} vertices', { count: c_geom.vertices })} · `}
                    {c_geom.lengthM > 0 && `${Math.round(c_geom.lengthM)} m`}
                    {c_geom.areaM2 > 0 && ` · ${(c_geom.areaM2 / 10000).toFixed(2)} ha`}
                </div>)}

            {/* MP-0307 — 'use place' link: a badge + unlink when bound,
                else a picker of the kind-compatible declared places */}
            <FnRow role="pat-place-row" label={fn_T('patPlace', 'place')}>
                {c_geoLinked === true ? (
                    <span className="d-inline-flex align-items-center gap-1" data-role="pat-place">
                        <span className="badge" style={{ background: '#9c27b0' }}
                            data-role="pat-place-badge"
                            title={fn_T('patPlaceTip', 'geometry follows place {{name}} — move the place, not the vertices', { name: c_geoVal })}>
                            {c_geoVal}</span>
                        <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                            data-role="pat-place-unlink"
                            title={fn_T('patPlaceUnlinkTip', 'unlink — write the place\'s current geometry inline')}
                            onClick={() => {
                                const c_decl = js_operation.m_operation?.places?.[c_geoVal.slice(1)];
                                const c_g = (c_decl !== null && typeof c_decl === 'object')
                                    ? fn_placeGeometry(c_decl) : null;
                                if (c_g === null) return;
                                // kind guard: a mismatched link (validator
                                // E_PLACE_TYPE) has no inline twin to write
                                if (c_geoKey === 'center' && c_g.type !== 'point') return;
                                if (c_geoKey !== 'center' && !Array.isArray(c_g.points)) return;
                                const c_inline = (c_geoKey === 'center')
                                    ? [c_g.pos[0], c_g.pos[1]]
                                    : c_g.points.map((p) => [p[0], p[1]]);
                                fn_patch({ [c_geoKey]: c_inline });
                            }}>⇱</button>
                    </span>
                ) : (
                    <select className={c_selectCls} style={{ width: '140px' }}
                        data-role="pat-place-pick" value=""
                        title={fn_T('patPlacePickTip', 'link the geometry to a named place')}
                        onChange={(e) => {
                            if (e.target.value !== '') fn_patch({ [c_geoKey]: e.target.value });
                        }}>
                        <option value="">{fn_T('patPlacePick', 'use place…')}</option>
                        {Object.keys(js_operation.m_operation?.places ?? {})
                            .filter((n) => c_geoKinds.includes(js_operation.m_operation.places[n]?.type))
                            .map((n) => (
                                <option key={n} value={`@${n}`}>{`@${n}`}</option>))}
                    </select>
                )}
            </FnRow>

            {/* pattern position: lat/lng — patches orbit/expanding_square
                center, translates every vertex for survey/corridor (hidden
                while the geometry rides a @place link) */}
            {c_anchor !== null && (
                <FnRow role="pat-center-row" label={fn_T('patCenter', 'center')}>
                    <FnNumField role="pat-center-lat" step="any" width="110px" noSpin
                        title={fn_T('patCenterLatTip', 'latitude (deg) — moves the whole pattern')}
                        value={c_anchor[0]}
                        onCommit={(v) => fn_centerCommit(0, v)} />
                    <ClssMicroNudge vertical
                        title={fn_T('patNudgeTip', 'nudge 1 m')}
                        onNudge={(d) => fn_centerCommit(0, c_anchor[0] + d / CONST_M_PER_DEG)} />
                    <FnNumField role="pat-center-lng" step="any" width="110px" noSpin
                        title={fn_T('patCenterLngTip', 'longitude (deg) — moves the whole pattern')}
                        value={c_anchor[1]}
                        onCommit={(v) => fn_centerCommit(1, v)} />
                    <ClssMicroNudge
                        title={fn_T('patNudgeTip', 'nudge 1 m')}
                        onNudge={(d) => fn_centerCommit(1, c_anchor[1]
                            + d / (CONST_M_PER_DEG * Math.cos(c_anchor[0] * Math.PI / 180)))} />
                </FnRow>)}

            {c_isSurvey ? fn_renderSurveyForm() : (
            <div className="row g-1">
                <div className="col-xl-6">

            {/* kind-specific geometry numbers */}
            {c_kind === 'corridor' && (
                <FnRow role="pat-width-row" label={fn_T('patWidth', 'width m')}>
                    <FnNumField role="pat-width" min={1} value={c_step.width}
                        onCommit={(v) => v !== undefined && fn_patch({ width: v })} />
                </FnRow>)}
            {c_kind === 'orbit' && (<>
                <FnRow role="pat-radius-row" label={fn_T('patRadius', 'radius m')}>
                    <FnNumField role="pat-radius" min={5} value={c_step.r}
                        onCommit={(v) => v !== undefined && fn_patch({ r: v })} />
                </FnRow>
                <FnRow role="pat-turns-row" label={fn_T('patTurns', 'turns')}>
                    <FnNumField role="pat-turns" min={1} step={0.5} value={c_step.turns}
                        onCommit={(v) => v !== undefined && fn_patch({ turns: v })} />
                </FnRow></>)}
            {c_kind === 'expanding_square' && (<>
                <FnRow role="pat-legstep-row" label={fn_T('patLegStep', 'leg step m')}>
                    <FnNumField role="pat-legstep" min={1} value={c_step.step}
                        onCommit={(v) => v !== undefined && fn_patch({ step: v })} />
                </FnRow>
                <FnRow role="pat-maxr-row" label={fn_T('patMaxR', 'stop radius m')}>
                    <FnNumField role="pat-maxr" min={0} value={c_step.max_r}
                        onCommit={(v) => v !== undefined && fn_patch({ max_r: v })} />
                </FnRow></>)}

            {/* altitude + frame (+ the terrain warning) */}
            <FnRow role="pat-alt-row" label={fn_T('patAlt', 'altitude m')}>
                <FnNumField role="pat-alt" min={1} value={c_step.alt}
                    onCommit={(v) => v !== undefined && fn_patch({ alt: v })} />
                <select className={c_selectCls} style={{ width: '110px' }}
                    data-role="pat-frame" value={c_step.frame ?? 'rel'}
                    onChange={(e) => fn_patch({ frame: e.target.value })}>
                    <option value="rel">{fn_T('patFrameRel', 'relative')}</option>
                    <option value="abs">{fn_T('patFrameAbs', 'absolute')}</option>
                    <option value="terrain">{fn_T('patFrameTerr', 'terrain')}</option>
                </select>
            </FnRow>
            {c_terrWarn === true && (
                <div className="alert alert-warning py-1 px-2 mb-1 smaller2" data-role="pat-terrain-warn">
                    {fn_T('patTerrainWarn',
                        'terrain frame but TERRAIN_ENABLE is off on {{unit}} — the firmware will fly this as relative',
                        { unit: c_pat.terrain?.unit ?? '?' })}
                </div>)}

            {/* spacing | camera footprint — the 'spacing by' picker is
                lane-only; the footprint rows show on every kind that
                carries one (MP-0409: on orbit/expanding_square the
                footprint feeds cam_trigger 'auto', not spacing) */}
            {c_isLane === true && (
                <FnRow role="pat-spacing-mode-row" label={fn_T('patSpacingMode', 'spacing by')}>
                    <select className={c_selectCls} style={{ width: '120px' }}
                        data-role="pat-spacing-mode"
                        value={c_usesCamera ? 'camera' : 'dist'}
                        onChange={(e) => fn_spacingMode(e.target.value)}>
                        <option value="dist">{fn_T('patSpacingDist', 'distance')}</option>
                        <option value="camera">{fn_T('patSpacingCam', 'camera footprint')}</option>
                    </select>
                    {!c_usesCamera && (<>
                        <FnNumField role="pat-spacing" min={2} width="70px"
                            title={fn_T('patSpacingTip', 'lane spacing, metres (>= 2)')}
                            value={c_step.spacing}
                            onCommit={(v) => v !== undefined && fn_patch({ spacing: v })} />
                        <span className="text-muted smaller2">m</span></>)}
                </FnRow>)}
            {c_usesCamera === true && (<>
                <FnRow role="pat-hfov-row" label={fn_T('patHfov', 'hfov deg')}>
                    <FnNumField role="pat-hfov" min={1} max={179}
                        value={c_step.footprint?.hfov_deg}
                        onCommit={(v) => fn_footprintPatch('hfov_deg', v)} />
                    <FnNumField role="pat-vfov" min={1} max={179} width="64px"
                        title={fn_T('patVfov', 'vfov deg (optional)')}
                        value={c_step.footprint?.vfov_deg}
                        onCommit={(v) => fn_footprintPatch('vfov_deg', v)} />
                </FnRow>
                <FnRow role="pat-ovl-row" label={fn_T('patOverlaps', 'side/front ov')}>
                    <FnNumField role="pat-side-ov" min={0} max={0.9} step={0.05} width="64px"
                        value={c_step.footprint?.side_overlap}
                        onCommit={(v) => fn_footprintPatch('side_overlap', v)} />
                    <FnNumField role="pat-front-ov" min={0} max={0.9} step={0.05} width="64px"
                        value={c_step.footprint?.front_overlap}
                        onCommit={(v) => fn_footprintPatch('front_overlap', v)} />
                    {c_draw.spacingM !== undefined && (
                        <span className="text-muted smaller2" data-role="pat-spacing-resolved"
                            title={fn_T('patSpacingResTip', 'resolved lane spacing')}>
                            {`→ ${c_draw.spacingM.toFixed(1)} m`}</span>)}
                </FnRow></>)}
                </div>
                <div className="col-xl-6">

            {/* heading / start / overshoot / inset */}
            {c_isLane === true && (<>
                <FnRow role="pat-heading-row" label={fn_T('patHeading', 'heading deg')}>
                    <FnNumField role="pat-heading" min={0} max={360} width="70px"
                        value={c_step.heading}
                        onCommit={(v) => fn_patch({ heading: v })} />
                    {c_heading !== undefined && (
                        <span className="text-muted smaller2" data-role="pat-heading-resolved">
                            {`→ ${Math.round(c_heading)}°`}</span>)}
                </FnRow>
                <FnRow role="pat-start-row" label={fn_T('patStart', 'start')}>
                    <select className={c_selectCls} style={{ width: '120px' }}
                        data-role="pat-start"
                        value={c_step.start === undefined ? 'nearest' : String(c_step.start)}
                        onChange={(e) => fn_patch({
                            start: e.target.value === 'nearest' ? undefined : Number(e.target.value),
                        })}>
                        <option value="nearest">{fn_T('patStartNearest', 'nearest')}</option>
                    </select>
                </FnRow>
                <FnRow role="pat-overshoot-row" label={fn_T('patOvershoot', 'over/inset m')}>
                    <FnNumField role="pat-overshoot" min={0} width="64px"
                        title={fn_T('patOvershootTip', 'metres to fly past the lane ends')}
                        value={c_step.overshoot}
                        onCommit={(v) => fn_patch({ overshoot: v })} />
                    <FnNumField role="pat-inset" min={0} width="64px"
                        title={fn_T('patInsetTip', 'metres to stay inside the border at lane ends')}
                        value={c_step.inset}
                        onCommit={(v) => fn_patch({ inset: v })} />
                </FnRow>
            </>)}

            {/* nav extras */}
            <FnRow role="pat-accept-row" label={fn_T('patNavOpts', 'accept/speed')}>
                <FnNumField role="pat-accept" min={1} width="64px"
                    title={fn_T('patAcceptTip', 'waypoint accept radius, metres')}
                    value={c_step.accept_radius}
                    onCommit={(v) => fn_patch({ accept_radius: v })} />
                <FnNumField role="pat-speed" min={1} width="64px"
                    title={fn_T('patSpeedTip', 'cruise speed, m/s')}
                    value={c_step.speed}
                    onCommit={(v) => fn_patch({ speed: v })} />
            </FnRow>

            {/* camera trigger */}
            <FnRow role="pat-trigg-row" label={fn_T('patTrigg', 'cam trigger')}>
                <select className={c_selectCls} style={{ width: '110px' }}
                    data-role="pat-cam-trigg" value={c_triggMode}
                    onChange={(e) => fn_triggMode(e.target.value)}>
                    <option value="off">{fn_T('patTriggOff', 'off')}</option>
                    <option value="auto">{fn_T('patTriggAuto', 'auto')}</option>
                    <option value="dist">{fn_T('patTriggDist', 'distance')}</option>
                </select>
                {c_triggMode === 'dist' && (
                    <FnNumField role="pat-trigg-dist" min={1} width="70px"
                        value={typeof c_ct === 'object' ? c_ct?.dist_m : undefined}
                        onCommit={(v) => v !== undefined && fn_patch({ cam_trigger: { dist_m: v } })} />)}
                {c_draw.triggDistM !== null && (
                    <span className="text-muted smaller2" data-role="pat-trigg-resolved">
                        {`→ ${c_draw.triggDistM} m`}</span>)}
            </FnRow>

            {/* lane actions (capability forms) */}
            {c_isLane === true && (<>
                {fn_renderLaneActions('start')}
                {fn_renderLaneActions('end')}
            </>)}
                </div>
            </div>)}

            {/* summary */}
            {c_summary !== null && c_isSurvey && (
                <div className="smaller2 border-top border-secondary pt-1 mt-2" data-role="pat-summary">
                    <div className="d-flex flex-wrap justify-content-between">
                        <span><strong>{c_draw.lanes.reduce((n, l) => n + l.pts.length, 0)}</strong> {fn_T('surveyWaypoints', 'waypoints')}</span>
                        <span><strong>{c_summary.lanes}</strong> {fn_T('surveyLines', 'lines')}</span>
                        <span>{fn_formatDistance(c_summary.totalM)}</span>
                        {c_geom !== null && <span>{fn_formatArea(c_geom.areaM2)}</span>}
                    </div>
                    <div className="text-muted">
                        {c_summary.etaS !== null && c_summary.etaS > 0 && `≈ ${fn_formatDuration(c_summary.etaS)} @ ${Math.round(c_summary.totalM / c_summary.etaS)} m/s · `}
                        {fn_T('surveyItems', '{{photos}} photos · {{items}}/{{limit}} items', {
                            photos: c_summary.photos === null ? '—' : c_summary.photos,
                            items: c_summary.items, limit: c_summary.limit,
                        })}
                    </div>
                    {c_summary.items > c_summary.limit && (
                        <div className="text-danger" data-role="pat-summary-over">
                            {fn_T('patSummaryOver', 'over the item limit!')}</div>)}
                </div>)}
            {c_summary !== null && !c_isSurvey && (
                <div className="smaller2 border-top border-secondary pt-1 mt-1" data-role="pat-summary">
                    {fn_T('patSummary',
                        '{{lanes}} lanes · {{cells}} cells · {{route}} m · ~{{eta}} · {{photos}} photos · {{items}}/{{limit}} items',
                        {
                            lanes: c_summary.lanes, cells: c_summary.cells,
                            route: Math.round(c_summary.totalM),
                            eta: c_summary.etaS === null ? '—'
                                : `${Math.round(c_summary.etaS)}s`,
                            photos: c_summary.photos === null ? '—' : c_summary.photos,
                            items: c_summary.items, limit: c_summary.limit,
                        })}
                    {c_summary.items > c_summary.limit && (
                        <span className="text-danger ms-1" data-role="pat-summary-over">
                            {fn_T('patSummaryOver', 'over the item limit!')}</span>)}
                </div>)}

            {/* findings: validator + PAT-* expansion notes (click centres the map) */}
            {c_findings.length > 0 && (
                <div className="mt-1" data-role="pat-findings">
                    {c_findings.map((c_f, c_i) => (
                        <div key={'pf' + c_i} role="button" tabIndex={0}
                            style={{ cursor: 'pointer' }}
                            title={fn_T('patFindingTip', 'show on the map')}
                            onClick={() => c_pat.focusPattern()}
                            onKeyDown={(e) => { if (e.key === 'Enter') c_pat.focusPattern(); }}
                            className={`smaller2 ${c_f.sev === 'error' ? 'text-danger' : (c_f.sev === 'warning' ? 'text-warning' : 'text-muted')}`}>
                            {c_f.message}</div>))}
                </div>)}

            {/* convert to waypoints (a document mission only), move, delete */}
            <div className="d-flex align-items-center gap-1 mt-1 border-top border-secondary pt-1">
                {c_sel.role !== CONST_DETACHED_ROLE && (
                    <button type="button" className={`btn ${c_isSurvey ? 'btn-success' : 'btn-outline-warning py-0'} btn-sm`}
                        data-role="pat-explode"
                        title={fn_T('patExplodeTip', 'replace this pattern with its generated waypoints')}
                        onClick={fn_explode}>
                        {c_isSurvey && <i className="bi bi-grid-3x3-gap me-1"></i>}
                        {c_isSurvey ? fn_T('surveyGenerate', 'Generate Waypoints') : fn_T('patExplode', 'convert to waypoints')}</button>)}
                {!c_isSurvey && c_targets.length > 0 && (
                    <select className="form-select form-select-sm py-0" style={{ width: 'auto' }}
                        data-role="pat-move" value=""
                        title={fn_T('patMoveTip', 'move this pattern to another mission')}
                        onChange={(e) => { if (e.target.value !== '') fn_moveTo(e.target.value); }}>
                        <option value="">{fn_T('patMove', 'move to mission…')}</option>
                        {c_targets.map((t) => (
                            <option key={`${t.role}/${t.mission}`} value={`${t.role}/${t.mission}`}>
                                {t.role === CONST_DETACHED_ROLE
                                    ? fn_T('mapMissionUnassigned', '(unattached)') : t.role} · {t.mission}
                            </option>))}
                    </select>)}
                <button type="button" className="btn btn-outline-danger btn-sm py-0 ms-auto"
                    data-role="pat-delete"
                    title={fn_T('patDeleteTip', 'remove this pattern from its mission')}
                    onClick={fn_delete}>
                    {fn_T('flowBtnDelete', 'Delete')}</button>
            </div>
            {m_refusal !== null && (
                <div className="text-danger smaller2 mt-1" data-role="pat-refusal">{m_refusal}</div>)}

            {/* lane start/end actions — the shared popup in lane mode */}
            {m_laneDialog !== null && (
                <ClssStepEventsDialog
                    p_step={{
                        id: `lane_${m_laneDialog.end}`,
                        actions: c_step.lane_actions?.[m_laneDialog.end] ?? [],
                    }}
                    p_stepId={`lane_${m_laneDialog.end}`}
                    p_role={c_sel.role}
                    p_op={js_opStore.fn_getSnapshot().op}
                    p_actions={c_actions}
                    p_registry={c_registry}
                    p_laneMode={true}
                    p_maxActions={4}
                    p_focus={m_laneDialog.focus}
                    p_title={fn_T('patLaneDialogTitle', 'Lane {{end}} actions',
                        { end: fn_laneEndName(m_laneDialog.end) })}
                    p_onChange={(p_next) => fn_laneActionPatch(m_laneDialog.end, p_next ?? [])}
                    p_onClose={() => setLaneDialog(null)} />)}
        </div>
    );
}

export default ClssPatternPanel;
