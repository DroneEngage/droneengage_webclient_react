/**
 * TASK-P6-01 — ClssOpWorkspace: the operation workspace shell (decision
 * U1/O1). One typed store (js_opStore) under seven tabs — Flow · Map ·
 * Library · Deploy · Story · Run · Replay; the Map tab hosts the map
 * editor panels (MP-0373: the classic panel is no longer rendered), Deploy the
 * P6-05 wizard (ClssDeployWizard), and the rest hold their
 * "coming with P6-NN" placeholders until P6-06…P6-08 fill them.
 *
 * The header carries the document chrome: operation name + dirty dot,
 * Save (.deop), Save to cloud, Load, Undo/Redo and the live findings
 * counts. The findings drawer (jsc_findings_panel.jsx — a to-do list over the P5-01 store) sits under
 * the tab body so it is visible on every tab; clicking a finding sets
 * the store's shared selection. Keyboard: Ctrl+Z / Ctrl+Shift+Z /
 * Ctrl+S, tab switching with Alt+1…7.
 *
 * Every view reads the store through useOpStore — no view recomputes
 * validation or verification (js_opChecks fills state.checks).
 */
import React from 'react';
import '../../../css/planning/jsc_op_workspace.css';

import * as js_helpers from '../../../js/helpers/js_helpers.js'
import * as js_session from '../../../js/state/session.js'
import { EVENTS as js_event } from '../../../js/events/js_eventList.js'
import { EventBridge } from '../../../js/hooks/EventBridge.jsx'
import { js_opStore } from '../../../js/core/mission/workspace/opStore'
import { js_operation } from '../../../js/plan/js_operation.js'
import { js_allocCoord } from '../../../js/fleet/js_allocCoord.js'
import '../../../js/plan/js_opChecks.js'   // U3 — live checks into state.checks
import '../../../js/plan/js_op_fence_view.js'   // draws op.fences while the Map editor is not active
import '../../../js/plan/js_op_alloc_view.js'   // draws assigned allocation sectors on the map
import { fn_runOpHash } from '../../../js/core/mission/runOpHash'
import {
    fn_do_modal_alert,
    fn_do_modal_cloud_missions,
    fn_do_modal_confirmation,
    fn_do_modal_prompt,
} from '../../../js/app/js_main.js'
import i18n from '../../../js/i18n.js'

import { ClssFindingsPanel } from './jsc_findings_panel.jsx'
import { ClssFlowView } from './jsc_flow_view.jsx'
import { ClssLibraryView } from './jsc_library_view.jsx'
import { ClssOpMapPanel } from './jsc_op_map_panel.jsx'
import { ClssDeployWizard } from './jsc_deploy_wizard.jsx'
import { ClssPlanStoryView } from './jsc_plan_story_view.jsx'
import { ClssRunView } from './jsc_run_view.jsx'
import { ClssReplayView } from './jsc_replay_view.jsx'
import { ClssRequirementsView } from './jsc_requirements_view.jsx'

/** tab id -> the P6 task that fills it ('' = live content now).
 *  Order follows the work: pick, design, place, preview, check, fly, review. */
const C_TABS = [
    { id: 'library', task: '' },
    { id: 'flow', task: '' },
    { id: 'map', task: '' },
    { id: 'story', task: '' },   // TASK-CS-04 — plan storyboard
    { id: 'requirements', task: '' },   // MP-0340 — the de.requirements/1 sheet
    { id: 'deploy', task: '' },
    { id: 'run', task: '' },
    { id: 'replay', task: '' },
];

function fn_T(p_key, p_default, p_params) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_params ?? {}) });
}

/**
 * MP-0395 — the map stays visible on every tab, so the operation stays drawn
 * on it. Run and Replay paint their own layers from the live or recorded run.
 */
export function fn_opLayersShown(p_tab) {
    return p_tab !== 'run' && p_tab !== 'replay';
}

export class ClssOpWorkspace extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_tab: 'map',
            m_drawer: false,
            m_fileMenu: false,
            m_allocTick: 0,
            m_cloudNote: null,
        };
        this.m_flag_mounted = false;
        this.m_opUnsub = null;
        this.m_drawerRef = React.createRef();
        this.m_loadFileRef = React.createRef();
        this.m_cloudSaveRq = null;
        this.m_onKey = null;
        const me = this;
        this.fn_openMapTab = () => me.setState({ m_tab: 'map' });
        this.fn_setTab = (p_tab) => me.setState({ m_tab: p_tab });
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const me = this;
        // one subscription for the whole shell — the store's snapshot is a
        // stable reference between dispatches
        this.m_opUnsub = js_opStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
        });
        // keyboard: Ctrl+Z / Ctrl+Shift+Z (undo/redo), Ctrl+S (save),
        // Alt+1…8 (tabs). Editable controls keep their own keys.
        this.m_onKey = (e) => {
            const t = e.target;
            if (t !== null && t !== undefined
                && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
                    || t.tagName === 'SELECT' || t.isContentEditable === true)) return;
            if (e.altKey === true && e.ctrlKey !== true && e.metaKey !== true
                && e.key >= '1' && e.key <= String(C_TABS.length)) {
                e.preventDefault();
                me.fn_setTab(C_TABS[Number(e.key) - 1].id);
                return;
            }
            if ((e.ctrlKey === true || e.metaKey === true) && e.altKey !== true) {
                const c_k = (e.key ?? '').toLowerCase();
                if (c_k === 'z') {
                    e.preventDefault();
                    if (e.shiftKey === true) me.fn_redo();
                    else me.fn_undo();
                } else if (c_k === 's') {
                    e.preventDefault();
                    me.fn_onSave();
                }
            }
        };
        window.addEventListener('keydown', this.m_onKey);
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_opUnsub !== null) {
            this.m_opUnsub();
            this.m_opUnsub = null;
        }
        if (this.m_onKey !== null) {
            window.removeEventListener('keydown', this.m_onKey);
            this.m_onKey = null;
        }
    }

    /**
     * Save the current op as a .deop file (pretty-printed JSON) — same
     * as the panel's Op:Save; a confirmed save clears the dirty flag.
     */
    fn_onSave() {
        const c_op = js_opStore.fn_getSnapshot().op;
        // pin each mission's displayed colour into the doc first so the
        // saved file carries the colours the plan showed
        js_opStore.fn_dispatch({ type: 'pinMissionColors' });
        const c_text = js_operation.fn_exportText();
        if (c_text === null) {
            fn_do_modal_alert('Save Operation', 'No operation loaded — import the mission or load a .deop file first.');
            return;
        }
        const c_name = c_op?.op ?? 'Operation';
        js_helpers.fn_saveAs(c_text, `${c_name}_${Date.now()}.deop`, 'application/json;charset=utf-8');
        js_opStore.fn_dispatch({ type: 'markSaved' });
    }

    /**
     * P1F-02 — save the loaded operation to cloud storage as kind
     * 'de_operation' under '_general_'; when the op was loaded from the
     * cloud the same row is updated (version bumps). Mirrors the
     * panel's cloud save; the reply is matched by rq in fn_onMissionSaved.
     */
    fn_onCloudSave() {
        const me = this;
        if (js_operation.m_operation === null) {
            fn_do_modal_alert('Cloud Save', 'No operation loaded — import the mission or load a .deop file first.');
            return;
        }
        // same colour pinning as fn_onSave — the cloud row stores the
        // colours the plan showed
        js_opStore.fn_dispatch({ type: 'pinMissionColors' });
        const c_op2 = js_operation.m_operation;
        fn_do_modal_prompt('Cloud Save', 'Enter cloud name:', c_op2.op,
            (p_in) => {
                const missionName = (p_in ?? '').trim();
                if (missionName === '') return;

                let c_opHash = null;
                // MP-0437/D10 — archive the run identity so a run-view
                // hash match finds this snapshot
                try { c_opHash = fn_runOpHash(c_op2, js_opStore.fn_getSnapshot().deploy?.inputs); }
                catch (e) { c_opHash = null; }

                me.m_cloudSaveRq = 'rq' + Math.random().toString(36).slice(2) + Date.now().toString(36);
                js_session.fn_getAndruavFacade().API_saveMission('_general_', js_operation.m_cloudId, missionName, c_op2, {
                    kind: 'de_operation',
                    meta: { op: c_op2.op, roles: js_operation.fn_roles(), op_hash: c_opHash },
                    rq: me.m_cloudSaveRq,
                });
                // TASK-SG-02 — the story graph persists beside the save
                // (topology-only form; dedup by op_hash inside)
                js_operation.fn_archiveOpArtifacts({ op: c_op2 });
            });
    }

    /**
     * EE_Mission_Saved reply for our pending Cloud Save — same contract
     * as the panel: strict rq match, kind must echo 'de_operation',
     * the returned row id becomes the op's cloud id and clears dirty.
     */
    fn_onMissionSaved(p_payload) {
        if (this.m_cloudSaveRq === null || p_payload == null) return;

        if (typeof p_payload === 'string') {
            this.m_cloudSaveRq = null;
            if (p_payload.indexOf('Error') === 0) fn_do_modal_alert('Cloud Save', p_payload);
            else this.setState({ m_cloudNote: 'saved - kind NOT confirmed (outdated server)' });
            return;
        }
        if (p_payload.rq != null && p_payload.rq !== this.m_cloudSaveRq) return;
        this.m_cloudSaveRq = null;

        const c_s = p_payload.s;
        if (typeof c_s === 'string' && c_s.startsWith('ERROR')) {
            fn_do_modal_alert('Cloud Save', c_s.slice(5).replace(/^:/, ''));
            return;
        }
        if (p_payload.kind != null && p_payload.kind !== 'de_operation') {
            fn_do_modal_alert('Cloud Save', `The server stored this as kind '${p_payload.kind}', not as an operation.`);
            return;
        }
        js_opStore.fn_dispatch({
            type: 'markSaved',
            file: (p_payload.missionId != null) ? { cloud_id: p_payload.missionId } : undefined,
        });
        this.setState({ m_cloudNote: `saved '${p_payload.missionId || ''}'` +
            (p_payload.version != null ? ` v${p_payload.version}` : '') });
    }

    /**
     * Load a .deop file: merged into the loaded op (RESET starts fresh),
     * the file name becomes the source. MP-0363: .de files import as ops
     * through the same fn_mergeFromText (fn_importPlanV1 inside).
     */
    fn_onLoadFile(e) {
        const file = e.target.files && e.target.files[0];
        e.target.value = ''; // the same file must re-fire onChange — target.files is a live FileList, so grab the File first
        if (file === null || file === undefined) return;
        const reader = new FileReader();
        reader.onloadend = function (evt) {
            if (evt.target.readyState !== FileReader.DONE) return; // DONE == 2
            let text;
            try {
                text = new TextDecoder('utf-8').decode(evt.target.result);
            } catch (ex) {
                fn_do_modal_alert('Load Operation', 'Please select a valid file!');
                return;
            }
            const c_res = js_operation.fn_mergeFromText(text, file.name);
            if (c_res.ok !== true) {
                fn_do_modal_alert('Load Operation',
                    c_res.errors.map((d) => (d.path !== '' ? d.path + ' — ' : '') + d.message).join('\n'));
            }
        };
        reader.readAsArrayBuffer(file);
    }

    /** P1F-02 — the shared cloud picker. MP-0363: 'all' so v1 de_plan rows
     *  show too — fn_mergeFromText imports them through fn_importPlanV1. */
    fn_onCloudLoad() {
        fn_do_modal_cloud_missions('all', 'Load Operation from Cloud', function (p_result) {
            if (p_result == null || p_result.data == null) return;
            const c_kind = p_result.data.fileType ?? p_result.kind;
            if (c_kind !== 'de_operation' && c_kind !== 'de_plan') {
                fn_do_modal_alert('Load Operation',
                    `This cloud entry is not a mission or operation (kind '${c_kind ?? 'unknown'}').`);
                return;
            }
            const c_res = js_operation.fn_mergeFromText(
                JSON.stringify(p_result.data), 'cloud:' + (p_result.name || ''), p_result.missionId);
            if (c_res.ok !== true) {
                fn_do_modal_alert('Load Operation',
                    c_res.errors.map((d) => (d.path !== '' ? d.path + ' — ' : '') + d.message).join('\n'));
            }
        });
    }

    fn_undo() {
        js_opStore.fn_dispatch({ type: 'undo' });
    }

    fn_redo() {
        js_opStore.fn_dispatch({ type: 'redo' });
    }

    /**
     * RESET — drop the loaded operation, so the next draw/load starts a
     * fresh one.
     */
    fn_onReset() {
        fn_do_modal_confirmation('Reset Plans',
            'Clear the loaded operation? Nothing is sent to or removed from the unit.',
            function (p_approved) {
                if (p_approved !== true) return;
                js_operation.fn_clear();
            }, 'YES', 'bg-danger txt-theme-aware');
    }

    /** a finding click lands in the shared selection every view reads. */
    fn_onFinding(p_finding) {
        js_opStore.fn_dispatch({
            type: 'select',
            selection: {
                role: p_finding.where?.role,
                mission: p_finding.where?.mission,
                step: p_finding.where?.step,
            },
        });
    }

    fn_showFindings() {
        this.setState({ m_drawer: true });
        this.m_drawerRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }

    render() {
        const me = this;
        const { m_tab, m_drawer, m_fileMenu, m_cloudNote } = this.state;
        const c_state = js_opStore.fn_getSnapshot();
        const c_op = c_state.op;
        const c_canEdit = c_op !== null;
        const c_canUndo = c_state.history.past.length > 0;
        const c_canRedo = c_state.history.future.length > 0;

        // the stored live checks — js_opChecks filled them; never recompute
        const c_checks = c_state.checks;
        const c_findings = c_checks.findings ?? [];
        const c_nErr = c_checks.errors.length + c_findings.filter((f) => f.sev === 'error').length;
        const c_nWarn = c_checks.warnings.length + c_findings.filter((f) => f.sev === 'warning').length;
        const c_nInfo = c_findings.filter((f) => f.sev === 'info').length;

        const c_tabs = C_TABS.map((c_t, c_i) => (
            <li key={'opwt' + c_t.id} className="nav-item">
                <button type="button"
                    className={'nav-link' + (m_tab === c_t.id ? ' active' : '')}
                    data-role="workspace-tab" data-tab={c_t.id}
                    title={`Alt+${c_i + 1}`}
                    onClick={() => me.fn_setTab(c_t.id)}>
                    {fn_T(`tab_${c_t.id}`, c_t.id)}
                </button>
            </li>
        ));

        return (
        <div className="col-12 padding_zero" data-role="op-workspace">
            <EventBridge eventName={js_event.EE_Mission_Saved} onEvent={(p) => me.fn_onMissionSaved(p)} />
            {/* js_allocCoord is not store state — repaint its checkbox */}
            <EventBridge eventName={js_event.EE_allocUpdated} onEvent={() => me.setState(prevState => ({ m_allocTick: prevState.m_allocTick + 1 }))} />

            {/* header: document chrome + findings counts */}
            <div className="d-flex flex-wrap align-items-center gap-1 css_margin_top_small"
                data-role="workspace-header">
                <strong className="txt-theme-aware" data-role="op-name"
                    title={c_state.file.name ?? ''}>
                    {c_op !== null ? c_op.op : fn_T('noOperation', '(no operation)')}
                </strong>
                {c_state.dirty === true && (
                    <span className="text-warning" data-role="dirty-dot"
                        title={fn_T('dirtyTip', 'unsaved changes')}>●</span>)}
                <button type="button" className="btn btn-outline-info btn-sm py-0"
                    data-role="op-save" disabled={!c_canEdit}
                    title={fn_T('saveTip', 'save as a .deop file (Ctrl+S)')}
                    onClick={() => me.fn_onSave()}>{fn_T('save', 'Save')}</button>
                {/* the rest of the file actions live in one menu; they stay
                 *  mounted (hidden) so shortcuts and tests reach them */}
                <span className="position-relative">
                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                        data-role="op-file-menu" aria-expanded={m_fileMenu}
                        title={fn_T('fileMenuTip', 'more file actions: cloud save, load')}
                        onClick={() => me.setState({ m_fileMenu: m_fileMenu !== true })}>▾</button>
                    <div className="dropdown-menu" data-role="op-file-menu-list"
                        style={{ display: m_fileMenu ? 'block' : 'none' }}
                        onClick={() => me.setState({ m_fileMenu: false })}
                        onKeyDown={(e) => { if (e.key === 'Escape') me.setState({ m_fileMenu: false }); }}
                        role="menu" tabIndex={-1}>
                        <button type="button" className="dropdown-item small"
                            data-role="op-cloud-save" disabled={!c_canEdit}
                            title={fn_T('cloudSaveTip', 'save the operation to cloud storage')}
                            onClick={() => me.fn_onCloudSave()}>{fn_T('cloudSave', 'Save to cloud')}</button>
                        {/* a label activates the input natively — no
                         *  script .click() to lose in Chrome's gesture path */}
                        <label className="dropdown-item small mb-0"
                            data-role="op-load-file" role="menuitem"
                            title={fn_T('loadTip', 'load a .deop file')}
                            htmlFor="de-op-load-input">{fn_T('load', 'Load')}</label>
                        <button type="button" className="dropdown-item small"
                            data-role="op-load-cloud"
                            title={fn_T('loadCloudTip', 'load an operation from cloud storage')}
                            onClick={() => me.fn_onCloudLoad()}>{fn_T('cloudLoad', 'Cloud')}</button>
                    </div>
                </span>
                <input type="file" id="de-op-load-input" accept=".deop,.json,.de" className="hidden" ref={me.m_loadFileRef}
                    data-role="op-load-input" onChange={(e) => me.fn_onLoadFile(e)} />
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="op-undo" disabled={!c_canUndo}
                    title={fn_T('undoTip', 'undo (Ctrl+Z)')}
                    onClick={() => me.fn_undo()}>{fn_T('undo', 'Undo')}</button>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="op-redo" disabled={!c_canRedo}
                    title={fn_T('redoTip', 'redo (Ctrl+Shift+Z)')}
                    onClick={() => me.fn_redo()}>{fn_T('redo', 'Redo')}</button>
                <button type="button" className="btn btn-outline-danger btn-sm py-0"
                    data-role="op-reset"
                    title={fn_T('resetTip', 'remove all plans from the map and clear the loaded operation')}
                    onClick={() => me.fn_onReset()}>{fn_T('reset', 'Reset')}</button>
                <label className="form-check-label d-flex align-items-center gap-1 text-muted ms-1"
                    title={fn_T('allocCoordTip', 'this GCS collects sys.alloc.bid traffic and publishes the sector assignment (prec 2); off = vehicles coordinate among themselves (prec 1)')}>
                    <input type="checkbox" className="form-check-input mt-0" data-role="alloc-coordinate"
                        checked={js_allocCoord.m_coordinate}
                        onChange={(e) => js_allocCoord.fn_setCoordinate(e.target.checked)} />
                    <small>{fn_T('allocCoord', 'Coordinate allocations')}</small>
                </label>
                <span className="ms-auto" />
                <button type="button" className="btn btn-info btn-sm py-0"
                    data-role="op-check-deploy" disabled={c_op === null}
                    title={fn_T('checkDeployTip', 'open the Deploy tab: bind units, run the checks, deploy')}
                    onClick={() => me.fn_setTab('deploy')}>{fn_T('checkDeploy', 'Check and deploy')}</button>
                <span className="d-flex gap-1" data-role="check-counts"
                    role="button" tabIndex={0} style={{ cursor: 'pointer' }}
                    title={fn_T('countsTip', 'show the findings')}
                    onClick={() => me.fn_showFindings()}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') me.fn_showFindings(); }}>
                    <span className="badge bg-danger" data-role="count-error"
                        title={fn_T('errorsTip', 'validation + verifier errors')}>{c_nErr}</span>
                    <span className="badge bg-warning text-dark" data-role="count-warning"
                        title={fn_T('warningsTip', 'validation + verifier warnings')}>{c_nWarn}</span>
                    <span className="badge bg-info text-dark" data-role="count-info"
                        title={fn_T('infosTip', 'verifier info findings')}>{c_nInfo}</span>
                </span>
            </div>
            {m_cloudNote !== null && (
                <div className="text-muted" data-role="cloud-note" style={{ fontSize: '12px' }}>{m_cloudNote}</div>)}

            {/* tabs — every pane stays mounted, hidden panes keep state */}
            <ul className="nav nav-tabs css_margin_top_small" data-role="workspace-tabs">
                {c_tabs}
            </ul>
            <div className="tab-content" data-role="workspace-body">
                {C_TABS.map((c_t) => (
                    <div key={'opwp' + c_t.id}
                        className={'tab-pane' + (m_tab === c_t.id ? ' show active' : '')}
                        data-role="workspace-pane" data-tab={c_t.id}
                        style={m_tab === c_t.id ? undefined : { display: 'none' }}>
                        {c_t.id === 'map' && (<div className={'ws-map'}>
                            {/* TASK-P6-03 — the interactive Leaflet editor beside
                             *  the role/editors panel (kept 1:1). The panel's
                             *  own Verify list is suppressed here: the
                             *  workspace's findings drawer shows it on every tab. */}
                            <ClssOpMapPanel p_active={fn_opLayersShown(m_tab)}
                                p_onMapTouch={me.fn_openMapTab} />
                        </div>)}
                        {c_t.id === 'flow' && (
                            <ClssFlowView p_onSwitchTab={me.fn_setTab} />)}
                        {c_t.id === 'library' && (
                            <ClssLibraryView p_onSwitchTab={me.fn_setTab} />)}
                        {c_t.id === 'deploy' && (
                            <ClssDeployWizard p_onSwitchTab={me.fn_setTab} />)}
                        {c_t.id === 'requirements' && (
                            <ClssRequirementsView />)}
                        {c_t.id === 'story' && (
                            <ClssPlanStoryView />)}
                        {c_t.id === 'run' && (
                            <ClssRunView p_active={m_tab === 'run'} />)}
                        {c_t.id === 'replay' && (
                            <ClssReplayView p_active={m_tab === 'replay'} />)}
                        {c_t.task !== '' && (
                            <p className="text-muted css_margin_top_small" data-role="tab-placeholder">
                                {i18n.t('comingSoon', { ns: 'opWorkspace', task: c_t.task, defaultValue: 'coming with {{task}}' })}
                            </p>)}
                    </div>
                ))}
            </div>

            {/* findings drawer — visible on every tab */}
            <div className="css_margin_top_small" data-role="findings-drawer" ref={me.m_drawerRef}>
                {/* one line until opened; the panel stays mounted so acks and
                 *  template checks keep their state */}
                <button type="button" className="btn ws-findings-line" data-role="findings-toggle"
                    aria-expanded={m_drawer}
                    onClick={() => me.setState({ m_drawer: m_drawer !== true })}>
                    <i className={`bi ${m_drawer === true ? 'bi-chevron-down' : 'bi-chevron-right'} me-2`}></i>
                    <span className="me-2">{fn_T('findings', 'Findings')}</span>
                    <span data-role="findings-summary"
                        className={c_nErr > 0 ? 'text-danger' : (c_nWarn > 0 ? 'text-warning' : 'text-muted')}>
                        {fn_T('findingsSummary', '{{err}} errors · {{warn}} warnings · {{info}} notes',
                            { err: c_nErr, warn: c_nWarn, info: c_nInfo })}</span>
                </button>
                <div style={m_drawer === true ? undefined : { display: 'none' }}>
                    <ClssFindingsPanel p_onFinding={(f) => me.fn_onFinding(f)} />
                </div>
            </div>
        </div>
        );
    }
}

export default ClssOpWorkspace;
