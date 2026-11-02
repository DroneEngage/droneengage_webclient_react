/**
 * TASK-P6-03 — ClssOpMapPanel: the Map tab's editor control surface.
 * The Leaflet drawing itself lives in js_opMapEditor (the impure layer
 * manager); this panel owns its lifecycle (active while the Map tab is
 * shown) and renders the non-map controls: draw tools, the altitude
 * legend, the last refused edit verbatim, and the template anchor
 * preview surface (fleet n + uncertainty sliders, result metrics).
 *
 * Every edit goes through js_opMapEditor -> one typed store action — the
 * panel never holds an op copy (useOpStore supplies read-only state).
 */
import React, { useEffect, useState } from 'react';

import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { useOpStore } from '../../../js/hooks/useOpStore.js';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { js_patternLayer } from '../../../js/plan/js_pattern_layer.js';
import { fn_mapLayerLegend } from '../../../js/core/mission/workspace/mapProjection';
import { fn_patternGate } from '../../../js/core/mission/workspace/patternProjection';
import { ClssPatternPanel } from './jsc_pattern_panel.jsx';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { ClssAiImportDialog } from './jsc_ai_import_dialog.jsx';
import { fn_downloadAiBundle } from './jsc_ai_bundle.js';
import { fn_do_modal_alert } from '../../../js/app/js_main.js';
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

export function ClssOpMapPanel({ p_active }) {
    const c_state = useOpStore();
    const [, setTick] = useState(0);
    const [m_aiImport, setAiImport] = useState(false);

    // the editor lives exactly while the Map tab is shown
    useEffect(() => {
        js_opMapEditor.fn_setActive(p_active === true);
    }, [p_active]);
    useEffect(() => () => js_opMapEditor.fn_setActive(false), []);

    const c_pv = js_opMapEditor.fn_previewState();
    const c_diag = js_opMapEditor.fn_diag();
    const c_legend = fn_mapLayerLegend(c_state.op);
    // the operation's fences (op.fences): both draw paths land here.
    // raw doc entries (not fn_mapFences) so a patch never bakes a
    // place-linked fence's resolved geometry into the document
    const c_fences = (c_state.op?.fences ?? [])
        .filter((f) => f !== null && typeof f === 'object');
    /** one setFence store action per toggle — refusals land in m_diag. */
    const fn_fencePatch = (p_f, p_changes) => {
        const c_fence = { ...p_f, ...p_changes };
        if (c_fence.max_dist_m === undefined) delete c_fence.max_dist_m;
        js_opMapEditor.fn_dispatchOp({ type: 'setFence', fence: c_fence, previousId: p_f.id });
    };
    // the pattern select still needs an existing document (a pattern is
    // a mission step); the draw tools auto-create a bare op on the
    // finished shape (js_opMapEditor.fn_onShapeCreated)
    const c_canEdit = c_state.op !== null;
    // P6-03B — the Add-pattern gate (the tooltip names the refusal).
    const c_patGate = fn_patternGate(c_state.op, c_state.selection);
    // the missions a pattern can go into (same gate, asked per mission) —
    // the picker below makes the selection reachable from the Map tab
    const c_patMissions = [];
    for (const [c_role, c_ms] of Object.entries(c_state.op?.missions ?? {})) {
        for (const c_mid of Object.keys(c_ms ?? {})) {
            if (fn_patternGate(c_state.op, { role: c_role, mission: c_mid }).ok === true) {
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
                onEvent={() => setTick((v) => v + 1)} />

            {/* draw tools — one store action per finished shape. Grouped:
             *  operation area · fences · patterns, then AI on the right. */}
            <div className="ws-toolbar" data-role="map-tools">
                <div className="ws-tgroup">
                    <span className="ws-tlabel">{fn_T('mapGrpOperation', 'Operation')}</span>
                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                        data-role="map-draw-area"
                        title={fn_T('mapDrawAreaTip', 'draw the operation area polygon on the map')}
                        onClick={() => js_opMapEditor.fn_drawArea()}>
                        <i className="bi bi-bounding-box me-1"></i>{fn_T('mapAreaShort', 'area')}</button>
                </div>
                <div className="ws-tgroup">
                    <span className="ws-tlabel">{fn_T('mapGrpFence', 'Fence')}</span>
                    <div className="btn-group btn-group-sm">
                        <button type="button" className="btn btn-outline-info py-0"
                            data-role="map-draw-fence-poly"
                            title={fn_T('mapDrawFencePolyTip', 'draw a polygon fence')}
                            onClick={() => js_opMapEditor.fn_drawFence('Polygon')}>
                            <i className="bi bi-pentagon me-1"></i>{fn_T('mapShapePolygon', 'polygon')}</button>
                        <button type="button" className="btn btn-outline-info py-0"
                            data-role="map-draw-fence-circle"
                            title={fn_T('mapDrawFenceCircleTip', 'draw a circle fence')}
                            onClick={() => js_opMapEditor.fn_drawFence('Circle')}>
                            <i className="bi bi-circle me-1"></i>{fn_T('mapShapeCircle', 'circle')}</button>
                        <button type="button" className="btn btn-outline-info py-0"
                            data-role="map-draw-fence-line"
                            title={fn_T('mapDrawFenceLineTip', 'draw a line fence')}
                            onClick={() => js_opMapEditor.fn_drawFence('Line')}>
                            <i className="bi bi-bezier2 me-1"></i>{fn_T('mapShapeLine', 'line')}</button>
                    </div>
                </div>
                <div className="ws-tgroup">
                    <span className="ws-tlabel">{fn_T('mapGrpPattern', 'Pattern')}</span>
                    {c_patMissions.length > 0 && (
                        <select className="form-select form-select-sm d-inline-block"
                            style={{ width: 'auto' }} data-role="map-pattern-mission"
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
                                    {`${m.role} · ${m.mission}`}</option>))}
                        </select>)}
                    {/* P6-03B — Add pattern: pick a kind, then draw its shape.
                     *  Disabled (with the reason as the tooltip) on static
                     *  roles / sensor / template missions / no selection. */}
                    <select className="form-select form-select-sm d-inline-block"
                        style={{ width: 'auto' }} data-role="map-add-pattern"
                        disabled={!c_canEdit || c_patGate.ok !== true}
                        title={c_patGateTip} value=""
                        onChange={(e) => {
                            if (e.target.value !== '') js_patternLayer.fn_startDraw(e.target.value);
                        }}>
                        <option value="">{fn_T('mapAddPattern', 'add pattern…')}</option>
                        <option value="survey">{fn_T('patKindSurvey', 'survey')}</option>
                        <option value="corridor">{fn_T('patKindCorridor', 'corridor')}</option>
                        <option value="orbit">{fn_T('patKindOrbit', 'orbit')}</option>
                        <option value="expanding_square">{fn_T('patKindSq', 'expanding square')}</option>
                    </select>
                    {c_patGate.ok !== true && (
                        <span className="text-muted" data-role="map-pattern-why" style={{ fontSize: '12px' }}>
                            {c_patMissions.length === 0
                                ? fn_T('mapPatternNone', 'no flight mission can take a pattern yet — add one in Flow')
                                : c_patGateTip}</span>)}
                </div>
                <button type="button" className="btn btn-link btn-sm py-0 text-muted"
                    data-role="map-draw-cancel"
                    title={fn_T('mapDrawCancelTip', 'cancel the current draw')}
                    onClick={() => { js_opMapEditor.fn_cancelDraw(); js_patternLayer.fn_cancelDraw(); }}>
                    <i className="bi bi-x-lg me-1"></i>{fn_T('mapDrawCancel', 'cancel draw')}</button>
                <div className="ws-tgroup ms-auto">
                    <span className="ws-tlabel">{fn_T('mapGrpAi', 'AI')}</span>
                    {/* same two actions as the classic panel's AI row (hidden in the workspace) */}
                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                        data-role="map-ai-import"
                        title={fn_T('mapAiImportTip', 'import an AI-authored operation or a .demission package')}
                        onClick={() => setAiImport(m_aiImport !== true)}>
                        {fn_T('mapAiImport', 'AI mission…')}</button>
                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                        data-role="map-ai-instructions"
                        title={fn_T('mapAiInstructionsTip', 'download the AI instructions zip (guide + schema + example + prompt)')}
                        onClick={() => {
                            fn_downloadAiBundle().catch((err) => {
                                fn_do_modal_alert(fn_T('mapAiInstructions', 'AI instructions'), err.message);
                            });
                        }}>
                        {fn_T('mapAiInstructions', 'AI instructions')}</button>
                </div>
            </div>
            {m_aiImport === true && (
                <ClssAiImportDialog p_onClose={() => setAiImport(false)} />)}

            {/* the op's fences — keep/hard are direct toggles; the id
             *  button opens the same actions menu the map contextmenu
             *  offers (rename, role scope, delete) anchored at the fence */}
            {c_fences.length > 0 && (
                <div className="d-flex flex-wrap align-items-center gap-1 mt-1" data-role="map-fence-list">
                    <span className="ws-tlabel"
                        title={fn_T('mapFenceListTip', 'operation fences — saved in the operation, compiled into the roles they apply to')}>
                        {fn_T('mapFenceList', 'fences')}</span>
                    {c_fences.map((f) => (
                        <span key={'fl' + f.id} data-role="map-fence" data-fence={f.id}
                            className="d-inline-flex align-items-center gap-1 border border-secondary rounded px-1">
                            <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware text-decoration-none"
                                data-role="fence-menu"
                                title={fn_T('mapFenceMenuTip', 'fence menu — rename, role scope, delete')}
                                onClick={() => js_opMapEditor.fn_openFenceMenu(f.id)}>
                                {f.id}
                                <span className="badge bg-secondary ms-1">{f.shape ?? fn_T('mapFencePlace', 'place')}</span>
                            </button>
                            <button type="button" data-role="fence-keep-toggle"
                                className={'btn btn-sm py-0 '
                                    + (f.keep === 'outside' ? 'btn-outline-danger'
                                        : (f.keep === 'inside' ? 'btn-outline-success' : 'btn-outline-warning'))}
                                title={fn_T('mapFenceKeepTip',
                                    'stay in = units stay inside · keep out = units keep out — click to switch')}
                                onClick={() => fn_fencePatch(f,
                                    { keep: f.keep === 'inside' ? 'outside' : 'inside' })}>
                                {f.keep === 'outside'
                                    ? fn_T('mapFenceKeepOut', 'keep out')
                                    : (f.keep === 'inside'
                                        ? fn_T('mapFenceKeepIn', 'stay in')
                                        : fn_T('mapFenceKeepUnset', 'keep unset'))}
                            </button>
                            <button type="button" data-role="fence-hard-toggle"
                                className={'btn btn-sm py-0 '
                                    + (f.hard === true ? 'btn-warning text-dark' : 'btn-outline-secondary')}
                                title={fn_T('mapFenceHardTip',
                                    'hard = a breach triggers the geofence handler — click to switch')}
                                onClick={() => fn_fencePatch(f, { hard: !(f.hard === true) })}>
                                {fn_T('mapFenceHard', 'hard')}
                            </button>
                            {f.shape !== 'circle' && f.shape !== undefined && (
                                <input type="number" min="0" step="1"
                                    key={'fd' + f.id + ':' + (f.max_dist_m ?? 0)}
                                    className="form-control form-control-sm py-0" style={{ width: '64px' }}
                                    data-role="fence-max-dist"
                                    title={fn_T('mapFenceDistTip', 'allowed distance from the fence, in metres (0 = none)')}
                                    defaultValue={f.max_dist_m ?? 0}
                                    onBlur={(e) => {
                                        const c_dist = parseFloat(e.target.value);
                                        const c_next = (Number.isFinite(c_dist) && c_dist > 0) ? c_dist : undefined;
                                        if (c_next !== f.max_dist_m) fn_fencePatch(f, { max_dist_m: c_next });
                                    }} />)}
                            {Array.isArray(f.roles) && f.roles.length > 0 && (
                                <span className="text-muted" data-role="fence-roles"
                                    title={fn_T('mapFenceRolesTip2', 'applies to these roles only')}>
                                    {f.roles.join(',')}</span>)}
                        </span>))}
                </div>)}

            {/* P6-03B — the selected pattern step's edit surface (the same
             *  panel the flow side panel opens). */}
            <ClssPatternPanel />

            {/* the last refused edit, verbatim (validation bounces back here) */}
            {c_diag !== null && Array.isArray(c_diag.errors) && c_diag.errors.length > 0 && (
                <div className="alert alert-warning py-1 px-2 mt-1 mb-0" data-role="map-edit-refused">
                    {c_diag.errors.map((msg, i) => (
                        <div key={`diag${i}`} className="smaller2">{msg}</div>))}
                </div>)}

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

export default ClssOpMapPanel;
