/**
 * TASK-P6-02 — ClssFlowView: the Flow (swimlane) tab of the operation
 * workspace (README O3 — DOM blocks + ONE SVG overlay, no diagram
 * library).
 *
 * One lane per role (static roles last, mast badge), one row per phase
 * plus the unphased row, mission blocks sorted by priority inside each
 * cell. Arrows come from the P5-02 event graph (flowLayout.ts computes
 * them): emit port -> every consumer port, coloured by liveness (dead =
 * red dashed, LIV-003 cycles = red loop). Hover highlights the whole
 * event path; clicking an arrow removes the wait term after a confirm.
 *
 * Every edit is a store action — the view keeps no op copy (U1):
 * trigger/priority/approval/end through updateMission, phase membership
 * through setMissionPhase (drag a block between rows), mission order
 * through moveMission, the events/phases/end/handlers tables through
 * setEvent/setPhase/setEnd/setHandler, and drag-to-wire through
 * updateMission ('trigger on it') or addStep ('add a gate waiting').
 * Double-click/Enter opens the step list side panel (sensor missions
 * reuse ClssSensorMissionEditor); 'Map' jumps to the Map tab with the
 * shared selection.
 *
 * TASK-SG-03 — the run-bound read-only view: when the run store has an
 * active run whose operation_hash differs from (or replaces) what the
 * workspace holds, the empty state / a warning strip offers "load its
 * plan" — the archived de_operation snapshot fetched straight by hash
 * (fn_opsnapMissionId) opens through the opStore's viewRun action, which
 * parks the previous document and refuses every doc-mutating action
 * while it is up. The banner shows run/op_hash and exits back to the
 * parked document. A missing snapshot reports 'not archived'.
 *
 * TASK-SG-08 — the run overlay: while the shown plan's op_hash matches
 * the live run (SG-03 run-bound view or the workspace document itself)
 * or the loaded replay model, fn_runOverlay folds the RunGraph onto the
 * OpGraph this view renders — mission blocks carry per-state instance
 * counts (current = pulsing, never reached = dim), fired trigger
 * arrows highlight with a firing count, wait ports that never fired on
 * a reached mission darken, runtime nodes with no static match list in
 * the divergence strip on the right, and clicking a block opens the
 * per-unit instance list in the side panel. The replay cursor is the
 * same one the timeline scrubs (js_replayStore.fn_t).
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import * as js_session from '../../../js/state/session.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../js/plan/js_operation.js';
import { js_opVerify } from '../../../js/plan/js_opVerify.js';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { js_runStore } from '../../../js/fleet/js_runStore.js';
import { js_replayStore } from '../../../js/fleet/js_replayStore.js';
import { js_replayCollect } from '../../../js/fleet/js_replayCollect.js';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js';
import { fn_opHash } from '../../../js/core/mission/packageHash';
import { fn_opWithDetached, CONST_DETACHED_ROLE } from '../../../js/core/mission/workspace/mapProjection';
import { fn_opsnapMissionId, fn_shortHash } from '../../../js/core/mission/replay/collect';
import { fn_opGraph } from '../../../js/core/mission/graph/opGraph';
import { CRunGraphBuilder } from '../../../js/core/mission/graph/runGraph';
import { fn_runOverlay, fn_overlayEdgeKey } from '../../../js/core/mission/graph/overlay';
import { fn_do_modal_confirmation, fn_do_modal_prompt } from '../../../js/app/js_main.js';
import {
    fn_flowLayout, fn_flowRemoveConsumer, fn_flowGateInsert, fn_flowNewMission,
    fn_flowPortPhase, fn_flowPortEnd,
} from '../../../js/core/mission/workspace/flowLayout';
import { fn_checkParams, fn_registryFromStub, fn_registryFromUnitCaps } from '../../../js/core/mission/capRegistry';
import { ClssCapParamForm } from '../v2/jsc_cap_param_form.jsx';
import { fn_missionIsSensor } from '../../../js/core/mission/validate';
import { fn_isPlaceRef, fn_placeGeometry } from '../../../js/core/mission/places/places';
import opSchema from '../../../js/core/mission/operation.v2.schema.json';

import { fn_starterPrompt } from './jsc_ai_bundle.js';
import { ClssSensorMissionEditor } from '../mission/jsc_ctrl_sensor_mission_editor.jsx';
import { ClssPatternPanel } from './jsc_pattern_panel.jsx';
import { ClssSaveTemplateDialog } from './jsc_template_save_dialog.jsx';
import { ClssConditionDialog } from './jsc_condition_dialog.jsx';
import { fn_whenFields } from '../../../js/core/mission/expr/exprCatalog';
import { fn_missionEventDecls, fn_rowPayload } from '../../../js/plan/js_templates.js';
import { fn_pinnedCls } from '../../../js/core/mission/verify/dynamic';
import '../../../css/planning/jsc_flow_view.css';

const c_inputCls = 'form-control form-control-sm txt-theme-aware bg-dark';
const c_selectCls = 'form-select form-select-sm w-auto txt-theme-aware bg-dark';
// uniform-width select for the op fields (End rule / Phases / Handlers) —
// width comes from .css_op_field in css_planning.css, not w-auto
const c_selectClsOp = 'form-select form-select-sm txt-theme-aware bg-dark css_op_field';

/** arrow stroke per liveness strength (dead = red dashed). */
const C_ARROW_COLOR = {
    internal: '#66bb6a',
    external: '#42a5f5',
    operator: '#ffa726',
    dead: '#ef5350',
};
const C_CYCLE_COLOR = '#ef5350';
/** SG-08 — a trigger edge the run actually fired. */
const C_FIRED_COLOR = '#ffd54f';

/** SG-08 — run-state -> badge class (blocks, ports, instance rows). */
const C_STATE_BADGE = {
    active: 'badge bg-success',
    done: 'badge bg-secondary',
    faulted: 'badge bg-danger',
    preempted: 'badge bg-warning text-dark',
    timeout: 'badge bg-warning text-dark',
};

/** '2 active · 1 done · 1 faulted' — the per-state counts line. */
function fn_countsText(p_counts) {
    const c_out = ['active', 'done', 'faulted', 'preempted', 'timeout']
        .filter((k) => (p_counts[k] ?? 0) > 0)
        .map((k) => `${p_counts[k]} ${k}`)
        .join(' · ');
    return c_out !== '' ? c_out : fn_T('flowRunNone', 'none');
}

/** dataTransfer mime types for the two drag kinds. */
const C_DRAG_PORT = 'application/x-de-flow-port';
const C_DRAG_MISSION = 'application/x-de-flow-mission';

const C_GATE_TIMEOUT_FLIGHT = ['rtl', 'land', 'continue', 'hold'];
const C_GATE_TIMEOUT_SENSOR = ['continue', 'end'];
const C_END_FLIGHT = ['hold', 'rtl', 'land'];
const C_END_SENSOR = ['hold', 'repeat'];
const C_APPROVALS = ['auto', 'operator'];

const C_LANE_DETACH = '__detach__';
const C_ROLE_CLASSES = ['copter', 'plane', 'rover', 'static'];
const C_RE_ROLE_NAME = /^[a-z][a-z0-9_]*$/;

/* the step side panel's bottom grip — dragged like the run timeline's
 * hsplit (jsc_run_timeline.jsx), the px cap remembered per browser; unset
 * means auto-height, the first drag pins the cap. */
const C_SIDE_H_KEY = 'de.flowView.sideHeight';
const C_SIDE_H_MIN = 160;
const C_SIDE_H_MAX = 900;

function fn_readSideH() {
    try {
        const v = parseFloat(window.localStorage.getItem(C_SIDE_H_KEY));
        if (Number.isFinite(v)) {
            return Math.min(C_SIDE_H_MAX, Math.max(C_SIDE_H_MIN, v));
        }
    } catch (e) { /* storage unavailable — the split simply isn't kept */ }
    return null;
}

function fn_writeSideH(p_v) {
    try {
        window.localStorage.setItem(C_SIDE_H_KEY, String(p_v));
    } catch (e) { /* storage unavailable — the split simply isn't kept */ }
}

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** the plain-language refusal for a role name the schema would reject. */
function fn_roleNameError(p_name) {
    return { path: 'roles', message: fn_T('flowRoleBadName',
        "role name '{{name}}': use letters, digits and _ ; start with a letter", { name: p_name }) };
}

/**
 * The mission card's read view: what starts it, how often, what it does
 * and how it ends, in words. The editing controls sit below it and only
 * show on the selected card.
 */
function fn_blockSummary(p_block, p_mn) {
    let c_start;
    if (p_block.triggerType === 'op.start') {
        c_start = fn_T('flowSumOpStart', 'when the operation starts');
    } else if (p_block.triggerType === 'manual') {
        c_start = fn_T('flowSumManual', 'when the operator starts it');
    } else {
        c_start = fn_T('flowSumOnEvent', 'on {{event}}', { event: p_block.triggerEvent ?? '?' });
    }
    let c_when = null;
    if (p_block.triggerWhen !== undefined) {
        const c_cls = fn_pinnedCls(p_block.triggerWhen);
        c_when = c_cls !== null
            ? fn_T('flowSumClass', 'class is {{cls}}', { cls: c_cls })
            : p_block.triggerWhen.replace(/^\$\{|\}$/g, '');
    }
    const c_repeat = [];
    if (p_block.triggerOncePer !== undefined) {
        c_repeat.push(fn_T('flowSumOncePer', 'once per {{what}}', { what: p_block.triggerOncePer }));
    }
    c_repeat.push(fn_T('flowSumPriority', 'priority {{n}}', { n: p_block.priority }));
    const C_END_WORDS = {
        hold: fn_T('flowSumEndHold', 'hold position'),
        rtl: fn_T('flowSumEndRtl', 'return home'),
        land: fn_T('flowSumEndLand', 'land'),
        repeat: fn_T('flowSumEndRepeat', 'start again'),
        end: fn_T('flowSumEndEnd', 'stop'),
    };
    return {
        start: c_start,
        when: c_when,
        repeat: c_repeat.join(' · '),
        steps: (p_block.steps === 0 && typeof p_mn?.gen?.type === 'string')
            ? fn_T('flowSumGen', 'generates a {{type}} pattern when it starts', { type: p_mn.gen.type })
            : fn_T('flowSumSteps', '{{n}} steps', { n: p_block.steps }),
        end: p_block.end !== undefined ? (C_END_WORDS[p_block.end] ?? p_block.end) : null,
    };
}

const C_EVENT_COLS = '10rem 12rem 4.6rem 5.6rem 5.6rem 3.8rem 1.6rem';

/**
 * Cause -> effect chains for every event-triggered mission: who raises the
 * event (an emit step, a module on a role that requires it, or the
 * operator) and, for sys.target_* triggers, the detection events the world
 * model turns into targets. [{key, role, mission, nodes:[{label, kind}]}]
 */
function fn_causeChains(p_op, p_layout) {
    if (p_op === null || p_layout === null || p_layout === undefined) return [];
    const c_events = p_op.events ?? {};
    const fn_producers = (p_ev) => {
        const c_out = new Set();
        for (const a of p_layout.arrows) {
            if (a.event === p_ev) c_out.add(`${a.fromRole} · ${a.fromMission}`);
        }
        if (c_out.size === 0) {
            for (const l of p_layout.lanes) {
                for (const b of l.allBlocks ?? []) {
                    if ((b.outPorts ?? []).some((p) => p.event === p_ev)) {
                        c_out.add(`${b.role} · ${b.mission}`);
                    }
                }
            }
        }
        if (c_out.size === 0) {
            const c_ns = p_ev.split('.')[0];
            for (const l of p_layout.lanes) {
                if ((l.requires ?? []).includes(c_ns)) c_out.add(`${l.role} · ${c_ns}`);
            }
        }
        if (c_out.size === 0) c_out.add(fn_T('flowChainOperator', 'operator'));
        return [...c_out].join(' / ');
    };
    const c_out = [];
    for (const l of p_layout.lanes) {
        for (const b of l.allBlocks ?? l.cells.flatMap((c) => c.blocks)) {
            if (b.triggerType !== 'event' || typeof b.triggerEvent !== 'string') continue;
            const E = b.triggerEvent;
            const c_nodes = [];
            if (E.startsWith('sys.target_')) {
                const c_dets = Object.entries(c_events).filter(([, d]) => d?.target !== undefined);
                if (c_dets.length > 0) {
                    c_nodes.push({ label: c_dets.map(([n]) => fn_producers(n)).join(' / '), kind: 'src' });
                    c_nodes.push({
                        label: c_dets.map(([n, d]) => `${n} (${d.target})`).join(' / '), kind: 'event',
                    });
                }
                c_nodes.push({ label: fn_T('flowChainWm', 'world model'), kind: 'src' });
            } else {
                c_nodes.push({ label: fn_producers(E), kind: 'src' });
            }
            c_nodes.push({ label: E, kind: 'event' });
            c_nodes.push({ label: `${b.role} · ${b.mission}`, kind: 'mission' });
            c_out.push({ key: b.path, role: b.role, mission: b.mission, nodes: c_nodes });
        }
    }
    return c_out;
}

/** a payload field type in plain words ('geo' -> 'place'). */
function fn_payloadTypeWord(p_t) {
    switch (p_t) {
        case 'geo': return fn_T('flowTypeGeo', 'place');
        case 'number': return fn_T('flowTypeNumber', 'number');
        case 'string': return fn_T('flowTypeString', 'text');
        case 'boolean': return fn_T('flowTypeBool', 'yes/no');
        case 'string[]': return fn_T('flowTypeList', 'list');
        default: return String(p_t);
    }
}

/** short summary of a step for the flight step list. */
function fn_stepSummary(p_step) {
    if (p_step === null || typeof p_step !== 'object') return '?';
    if (p_step.nav !== undefined) {
        const bits = [p_step.nav];
        if (p_step.alt !== undefined) bits.push(`alt ${p_step.alt}`);
        // MP-0250 — a '@name' place ref renders the name, never NaN coords
        if (p_step.pos !== undefined) {
            bits.push(typeof p_step.pos === 'string'
                ? `at ${p_step.pos}`
                : `pos ${Number(p_step.pos[0]).toFixed(4)},${Number(p_step.pos[1]).toFixed(4)}`);
        }
        if (p_step.time !== undefined) bits.push(`${p_step.time}s`);
        if (p_step.unlim === true) bits.push('unlim');
        if (p_step.turns !== undefined) bits.push(`${p_step.turns} turns`);
        return bits.join(' ');
    }
    if (p_step.set !== undefined) return `set ${p_step.set}`;
    if (p_step.gate !== undefined) {
        const g = p_step.gate;
        const c_wait = g.event ?? (g.all_of ? 'all_of' : '') + (g.any_of ? 'any_of' : '');
        return `gate ${c_wait} · ${p_step.timeout}s → ${p_step.on_timeout}`;
    }
    if (p_step.branch !== undefined) {
        return `branch ${p_step.branch?.if_event ?? ''} → ${p_step.branch?.then ?? ''}/${p_step.branch?.else ?? '—'}`;
    }
    if (p_step.emit !== undefined) return `emit ${p_step.emit}`;
    if (p_step.do !== undefined) return `do ${p_step.do}`;
    if (p_step.pattern !== undefined) {
        // MP-0250 — pattern geometry may be a '@name' place ref
        const c_geo = [p_step.area, p_step.path, p_step.center]
            .find((v) => typeof v === 'string');
        return `pattern ${p_step.pattern}` + (c_geo !== undefined ? ` at ${c_geo}` : '');
    }
    return '?';
}

/* ------------------------------------------------------------------ *
 *  MP-0307 — 'use place' picker + linked badge on step rows           *
 * ------------------------------------------------------------------ */

/**
 * The geometry slot a step can fill from a named place: its field key
 * plus the place kinds the slot accepts (the validator/resolve pass's
 * rules). Null for steps with no position/shape field.
 */
function fn_stepPlaceSlot(p_step) {
    if (p_step === null || typeof p_step !== 'object') return null;
    if (p_step.pattern === 'survey') return { key: 'area', kinds: ['polygon'] };
    if (p_step.pattern === 'corridor') return { key: 'path', kinds: ['polyline', 'route'] };
    if (p_step.pattern === 'orbit' || p_step.pattern === 'expanding_square') {
        return { key: 'center', kinds: ['point'] };
    }
    if (p_step.pos !== undefined) return { key: 'pos', kinds: ['point'] };
    return null;
}

/** the place's current geometry as the slot's inline form (for unlink). */
function fn_placeInline(p_geom, p_key) {
    if (p_geom === null || p_geom === undefined) return undefined;
    if (p_key === 'pos' || p_key === 'center') {
        if (p_geom.type !== 'point') return undefined;
        return (p_key === 'pos') ? [...p_geom.pos] : [p_geom.pos[0], p_geom.pos[1]];
    }
    if (!Array.isArray(p_geom.points)) return undefined;
    return p_geom.points.map((p) => [p[0], p[1]]);
}

/**
 * The per-row place control: linked → purple '@name' badge + unlink
 * (writes the place's current geometry back inline — identical
 * coordinates); unlinked → a 'use place…' select of the compatible
 * declared places. Hidden when nothing is declared for the slot.
 */
function fn_stepPlaceControl(p_op, p_step, p_onPatch, p_ro) {
    const c_slot = fn_stepPlaceSlot(p_step);
    if (c_slot === null) return null;
    const c_v = p_step[c_slot.key];
    if (fn_isPlaceRef(c_v)) {
        const c_decl = p_op?.places?.[c_v.slice(1)];
        const c_inline = (c_decl !== null && typeof c_decl === 'object')
            ? fn_placeInline(fn_placeGeometry(c_decl), c_slot.key) : undefined;
        return (
            <span className="d-inline-flex align-items-center gap-1" data-role="step-place">
                <span className="badge" style={{ background: '#9c27b0' }}
                    data-role="step-place-badge"
                    title={fn_T('stepPlaceTip', 'geometry follows place {{name}} — edit the place, not the step', { name: c_v })}>
                    {c_v}</span>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="step-place-unlink"
                    disabled={p_ro === true || c_inline === undefined}
                    title={c_inline === undefined
                        ? fn_T('stepPlaceUnlinkNoGeom', 'the place has no geometry to inline — bind it first')
                        : fn_T('stepPlaceUnlinkTip', 'unlink — write the place\'s current geometry inline')}
                    onClick={() => p_onPatch({ [c_slot.key]: c_inline })}>⇱</button>
            </span>);
    }
    const c_names = Object.keys(p_op?.places ?? {})
        .filter((n) => c_slot.kinds.includes(p_op.places[n]?.type));
    if (c_names.length === 0) return null;
    return (
        <select className={c_selectCls} data-role="step-place-pick" value=""
            disabled={p_ro === true}
            title={fn_T('stepPlacePickTip', 'link this geometry to a named place')}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
                if (e.target.value !== '') p_onPatch({ [c_slot.key]: e.target.value });
            }}>
            <option value="">{fn_T('stepPlacePick', 'use place…')}</option>
            {c_names.map((n) => (
                <option key={n} value={`@${n}`}>{`@${n}`}</option>))}
        </select>);
}

/* MP-0250 — the 'Build with AI' starter prompt, copied to clipboard.
 *  The text generator lives in jsc_ai_bundle.js (the 'AI instructions'
 *  zip packs the same prompt as prompt.txt). */

/** Copy the starter prompt; show 'copied' briefly. */
function fn_copyStarterPrompt(p_setCopied) {
    p_setCopied(true);
    setTimeout(() => p_setCopied(false), 1500);
    if (navigator.clipboard !== undefined && navigator.clipboard !== null) {
        navigator.clipboard.writeText(fn_starterPrompt()).catch(() => {});
    }
}

/** '@name' badges for the op's declared places (purple, matching the
 *  places panel's map color). Shared look for flow + story views. */
function fn_placeBadges(p_op, p_role) {
    const c_names = Object.keys(p_op?.places ?? {}).sort();
    if (c_names.length === 0) return null;
    return (
        <span className="d-inline-flex align-items-center gap-1" data-role={`${p_role}-places`}>
            {c_names.map((n) => {
                const c_p = p_op.places[n];
                return (
                    <span key={`${p_role}-pl-${n}`} className="badge"
                        style={{ background: '#9c27b0' }}
                        title={`${c_p.type}${c_p.hint !== undefined ? ` · ${c_p.hint}` : ''}`}>
                        {`@${n}`}</span>);
            })}
        </span>);
}

/** The 'Build with AI' link + copy-starter-prompt button pair. */
function fn_aiHelp(p_role, p_copied, p_setCopied) {
    return (
        <span className="d-inline-flex align-items-center gap-1" data-role={`${p_role}-ai-help`}>
            <a href="/how_to_build_a_mission" target="_blank" rel="noreferrer"
                className="small" data-role={`${p_role}-ai-link`}
                title={fn_T('aiHelpTip', 'how to have an LLM author an operation for you')}>
                {fn_T('aiHelp', 'build with AI')}</a>
            <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                data-role={`${p_role}-ai-copy`}
                title={fn_T('aiCopyTip', 'copy a starter prompt for your LLM')}
                onClick={() => fn_copyStarterPrompt(p_setCopied)}>
                {p_copied === true ? fn_T('aiCopied', 'copied') : fn_T('aiCopy', 'copy prompt')}</button>
        </span>);
}

export class ClssFlowView extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_search: '',
            m_collRoles: new Set(),
            // MP-0369 — lanes are view instances bound to a role. Roles hidden
            // here stay in the document and still compile and deploy; scratch
            // lanes are unbound columns. Both are view-only, reset on remount.
            m_hiddenRoles: new Set(),
            m_scratchLanes: [],
            m_collPhases: new Set(),
            m_opOpen: true,
            m_open: null,           // {role, mission} — step side panel
            m_sideH: fn_readSideH(),   // px cap, null = auto-height
            m_palette: null,        // role name with the "+ mission" palette open
            m_paletteName: '',
            m_wire: null,           // {event, fromRole, fromMission, toRole, toMission, x, y}
            m_gateTimeout: '60',
            m_gateOnTimeout: 'continue',
            m_hover: null,          // event name — path highlight
            m_saveTpl: null,        // {role, mission} — P6-04 save-as-template
            m_whenEdit: null,       // {role, mission, event, value} — MP-0352 condition dialog
            m_promptCopied: false,
            m_payloadEdit: null,    // event name whose payload JSON is open
            m_diag: [],
            m_geom: {},
            m_runLoadMsg: null,     // 'loading' | 'missing' | 'offline' | 'noreply'
        };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.m_runV = 0;
        this.m_collectV = 0;
        this.m_scratchSeq = { current: 0 };
        this.m_sideRef = React.createRef();
        this.m_gridRef = React.createRef();
        this.m_foldOpRef = { current: null };
        this.m_roleNamesRef = { current: new Set() };
        this.m_runLoadRef = { current: null };   // {rq, run, op_hash, timer} | null
        this.m_measureRef = { current: null };
        this.m_liveGraphRef = { current: { run: '', hash: '', builder: null } };
        this.m_runLoadedSelf = {};
        this.m_measureKey = {};
        this.m_prevRunHash = undefined;
        this.m_onResize = null;
        this.m_memos = {};
        const me = this;
        this.fn_set = (p_field, p_v) => me.setState(
            (prev) => ({ [p_field]: (typeof p_v === 'function') ? p_v(prev[p_field]) : p_v }));
    }

    /** useMemo-equivalent: recompute only when deps change identity. */
    fn_memo(p_key, p_deps, p_fn) {
        const c_m = this.m_memos[p_key];
        if (c_m !== undefined && c_m.deps.length === p_deps.length
            && c_m.deps.every((d, i) => d === p_deps[i])) {
            return c_m.v;
        }
        const c_v = p_fn();
        this.m_memos[p_key] = { deps: p_deps, v: c_v };
        return c_v;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const me = this;
        this.m_unsubs.push(js_opStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
        }));
        // SG-08 — each flush re-folds the overlay
        this.m_unsubs.push(js_runStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.m_runV += 1;
            me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
        }));
        // SG-08 — repaint on replay cursor/collect changes (SG-11: a landed
        // snapshot re-runs the graph pick)
        this.m_unsubs.push(js_replayStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
        }));
        this.m_unsubs.push(js_replayCollect.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.m_collectV += 1;
            me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
        }));
        // the snapshot row reply — rq-correlated (fn_rowPayload, same as templates)
        js_eventEmitter.fn_subscribe(js_event.EE_Mission_Loaded, this.m_runLoadedSelf,
            (_me, p_payload) => me.fn_onRunLoaded(p_payload));
        // port geometry measure — runs on mount, on layout-affecting updates,
        // and on window resize
        this.m_onResize = () => me.fn_measure();
        window.addEventListener('resize', this.m_onResize);
        this.fn_syncOnMountUpdate();
    }

    componentDidUpdate() {
        this.fn_syncOnMountUpdate();
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
        js_eventEmitter.fn_unsubscribe(js_event.EE_Mission_Loaded, this.m_runLoadedSelf);
        if (this.m_onResize !== null) {
            window.removeEventListener('resize', this.m_onResize);
            this.m_onResize = null;
        }
        // a pending timer must not fire setState on a dead view
        if (this.m_runLoadRef.current !== null) {
            clearTimeout(this.m_runLoadRef.current.timer);
            this.m_runLoadRef.current = null;
        }
        this.m_measureRef.current = null;
    }

    /** the former layout-effect block: fresh-op fold, role-rename prune,
     *  run-hash reset, and the port measure (on layout/open/opOpen change). */
    fn_syncOnMountUpdate() {
        const c_state = js_opStore.fn_getSnapshot();
        const c_op = c_state.op;
        const { m_open, m_opOpen } = this.state;

        // MP-0139 session feedback — a freshly opened document starts with
        // every role lane folded. A load/newFromTemplate/viewRun resets the
        // undo history; an ordinary edit never does, so the operator's folds
        // survive editing the same document.
        const c_fresh = c_op !== null && c_op !== this.m_foldOpRef.current
            && c_state.history.past.length === 0
            && c_state.history.future.length === 0;
        this.m_foldOpRef.current = c_op;
        if (c_fresh === true) {
            this.setState({ m_collRoles: new Set(Object.keys(c_op.roles ?? {})) });
        }

        /* MP-0402 — the hidden set is keyed by role name; a role deleted or
         * renamed off the lane header would leave a stale name that hides a
         * later same-named role. Prune names that are no longer roles, and
         * carry a one-for-one rename to the new name. */
        const c_now = new Set(Object.keys(c_op?.roles ?? {}));
        const c_prev = this.m_roleNamesRef.current;
        this.m_roleNamesRef.current = c_now;
        const c_dropped = [...c_prev].filter((r) => !c_now.has(r));
        const c_added = [...c_now].filter((r) => !c_prev.has(r));
        if (c_dropped.length !== 0 || c_added.length !== 0) {
            this.setState((prev) => {
                let c_next = null;
                const fn_mut = () => (c_next = c_next ?? new Set(prev.m_hiddenRoles));
                for (const r of c_dropped) {
                    if (prev.m_hiddenRoles.has(r)) {
                        fn_mut().delete(r);
                        if (c_dropped.length === 1 && c_added.length === 1) {
                            // rename through any route — keep it hidden
                            c_next.add(c_added[0]);
                        }
                    }
                }
                return c_next === null ? {} : { m_hiddenRoles: c_next };
            });
        }

        // a different run clears a stale load status + pending correlation
        const c_runId = js_runStore.fn_activeRun();
        const c_runHash = (c_runId !== null)
            ? (js_runStore.fn_run(c_runId)?.operation_hash ?? '') : '';
        if (c_runHash !== this.m_prevRunHash) {
            this.m_prevRunHash = c_runHash;
            this.setState({ m_runLoadMsg: null });
            if (this.m_runLoadRef.current !== null) {
                clearTimeout(this.m_runLoadRef.current.timer);
                this.m_runLoadRef.current = null;
            }
        }

        // measure every rendered port into overlay coordinates — only when
        // the layout / side panel / op fold changed (same deps as before;
        // mm2 is the c_layout memo slot)
        const c_layout = this.m_memos.mm2?.v ?? null;
        const c_prevKey = this.m_measureKey;
        if (c_prevKey.layout !== c_layout || c_prevKey.open !== m_open || c_prevKey.opOpen !== m_opOpen) {
            this.m_measureKey = { layout: c_layout, open: m_open, opOpen: m_opOpen };
            this.m_measureRef.current = () => this.fn_measure();
            this.fn_measure();
        }
    }

    /** measure every rendered port into overlay coordinates (jsdom: all 0). */
    fn_measure() {
        const c_el = this.m_gridRef.current;
        if (c_el === null || c_el === undefined) return;
        const c_box = c_el.getBoundingClientRect();
        const c_geom = {};
        c_el.querySelectorAll('[data-port-id]').forEach((pp) => {
            const r = pp.getBoundingClientRect();
            c_geom[pp.getAttribute('data-port-id')] = {
                x: r.left - c_box.left + r.width / 2,
                y: r.top - c_box.top + r.height / 2,
            };
        });
        this.setState({ m_geom: c_geom });
    }

    /** the snapshot row reply — rq-correlated (fn_rowPayload, same as templates). */
    fn_onRunLoaded(p_payload) {
        const c_pend = this.m_runLoadRef.current;
        if (c_pend === null) return;
        const c_row = fn_rowPayload(p_payload, c_pend.rq);
        if (c_row === null) return;                         // not our request
        clearTimeout(c_pend.timer);
        this.m_runLoadRef.current = null;
        if (c_row.error !== undefined || c_row.doc === null || c_row.doc === undefined) {
            this.setState({ m_runLoadMsg: 'missing' });
            return;
        }
        const c_res = js_opStore.fn_dispatch({
            type: 'viewRun', op: c_row.doc,
            run: c_pend.run, op_hash: c_pend.op_hash,
            missionId: c_row.missionId,
        });
        this.setState({ m_runLoadMsg: c_res.ok === true ? null : 'missing' });
    }

    render() {
        const me = this;
        const p_props = this.props;
        const {
            m_search, m_collRoles, m_hiddenRoles, m_scratchLanes, m_collPhases,
            m_opOpen, m_open, m_sideH, m_palette, m_paletteName, m_wire,
            m_gateTimeout, m_gateOnTimeout, m_hover, m_saveTpl, m_whenEdit,
            m_promptCopied, m_payloadEdit, m_diag, m_geom, m_runLoadMsg,
        } = this.state;
        // setter + ref aliases — the body below keeps its original names
        const setSearch = (v) => me.fn_set('m_search', v);
        const setCollRoles = (v) => me.fn_set('m_collRoles', v);
        const setHiddenRoles = (v) => me.fn_set('m_hiddenRoles', v);
        const setScratchLanes = (v) => me.fn_set('m_scratchLanes', v);
        const setCollPhases = (v) => me.fn_set('m_collPhases', v);
        const setOpOpen = (v) => me.fn_set('m_opOpen', v);
        const setOpen = (v) => me.fn_set('m_open', v);
        const setSideH = (v) => me.fn_set('m_sideH', v);
        const setPalette = (v) => me.fn_set('m_palette', v);
        const setPaletteName = (v) => me.fn_set('m_paletteName', v);
        const setWire = (v) => me.fn_set('m_wire', v);
        const setGateTimeout = (v) => me.fn_set('m_gateTimeout', v);
        const setGateOnTimeout = (v) => me.fn_set('m_gateOnTimeout', v);
        const setHover = (v) => me.fn_set('m_hover', v);
        const setSaveTpl = (v) => me.fn_set('m_saveTpl', v);
        const setWhenEdit = (v) => me.fn_set('m_whenEdit', v);
        const setPromptCopied = (v) => me.fn_set('m_promptCopied', v);
        const setPayloadEdit = (v) => me.fn_set('m_payloadEdit', v);
        const setDiag = (v) => me.fn_set('m_diag', v);
        const setRunLoadMsg = (v) => me.fn_set('m_runLoadMsg', v);
        const m_scratchSeq = this.m_scratchSeq;
        const m_sideRef = this.m_sideRef;
        const m_gridRef = this.m_gridRef;
        const m_runLoadRef = this.m_runLoadRef;
        const m_measureRef = this.m_measureRef;
        const m_liveGraphRef = this.m_liveGraphRef;

    const c_state = js_opStore.fn_getSnapshot();
    const c_op = c_state.op;
    // stay in the document and still compile and deploy; scratch lanes are
    // unbound columns. Both are view-only and reset on remount.
    // every role lane folded (a fleet op renders a wall of blocks
    // otherwise). A load/newFromTemplate/viewRun resets the undo
    // history; an ordinary edit never does, so the operator's folds
    // survive editing the same document.

    /* MP-0402 — the hidden set is keyed by role name; a role deleted or
     * renamed off the lane header (undo/redo, another editor) would leave
     * a stale name that hides a later same-named role. Prune names that
     * are no longer roles, and carry a one-for-one rename to the new
     * name. */
    

    /* ---------------- TASK-SG-03 — the running-plan offer ---------------- */
    const c_activeRun = (() => {
        const c_runId = js_runStore.fn_activeRun();
        return (c_runId !== null) ? js_runStore.fn_run(c_runId) : null;
    })();
    const c_runHash = (typeof c_activeRun?.operation_hash === 'string') ? c_activeRun.operation_hash : '';
    const c_view = c_state.view;                  // OpRunView | null — run-bound read-only mode
    const c_wsHash = this.fn_memo('mm1', [c_op], () => {
        try { return (c_op !== null) ? fn_opHash(c_op) : ''; } catch (e) { return ''; }
    });
    // the live run's plan is not what the workspace shows — offer the load
    const c_runOffer = c_runHash !== '' && c_view === null
        && (c_op === null || c_wsHash !== c_runHash);
    const c_readOnly = c_view !== null;

    // a different run clears a stale load status + pending correlation
    

    // unmount — a pending timer must not fire setState on a dead view
    

    // the snapshot row reply — rq-correlated (fn_rowPayload, same as templates)
    

    /** fetch the archived de_operation snapshot of the active run by hash. */
    const fn_loadRunPlan = () => {
        if (c_activeRun === null || c_runHash === '') return;
        const c_facade = js_session.fn_getAndruavFacade?.();
        if (c_facade === null || c_facade === undefined
            || typeof c_facade.API_loadMission !== 'function') {
            setRunLoadMsg('offline');
            return;
        }
        const c_rq = 'sgv-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
        // the archive may silently drop the request — settle on timeout
        const c_timer = setTimeout(() => {
            if (m_runLoadRef.current === null || m_runLoadRef.current.rq !== c_rq) return;
            m_runLoadRef.current = null;
            setRunLoadMsg('noreply');
        }, 8000);
        m_runLoadRef.current = { rq: c_rq, run: c_activeRun.run_id, op_hash: c_runHash, timer: c_timer };
        setRunLoadMsg('loading');
        c_facade.API_loadMission('_general_', fn_opsnapMissionId(c_runHash), { rq: c_rq });
    };

    const c_hasTemplates = opSchema?.$defs?.genSpec !== undefined;

    /* ---------------- layout + arrow geometry ---------------- */

    const c_layout = this.fn_memo('mm2', [c_op, c_state.detached, c_state.deploy.binding, c_state.checks.findings, m_collRoles, m_collPhases, m_search], () => {
        if (c_op === null) return null;
        // the '_detached' lane is display-only — the store's draft
        // bucket rides the layout, the document is never touched
        return fn_flowLayout(fn_opWithDetached(c_op, c_state.detached), {
            ctx: js_opVerify.fn_buildCtx(),
            // P6-05 — the lane chips read the store's deploy binding
            // directly, the same source the Deploy wizard edits
            binding: c_state.deploy.binding,
            findings: c_state.checks.findings,
            collapsedRoles: m_collRoles,
            collapsedPhases: m_collPhases,
            search: m_search,
        });
    });

    // measure every rendered port into overlay coordinates (jsdom: all 0)
    

    /* ---------------- TASK-SG-08 — the run overlay ---------------- */

    // the overlay paints only the plan actually shown (op_hash match):
    // the live run-bound view, the workspace document the live run is
    // flying, or the loaded replay model — replay wins so its cursor
    // drives the paint
    const c_replayModel = js_replayStore.fn_model();
    const c_replayT = js_replayStore.fn_t();
    const c_replayBound = c_replayModel !== null
        && c_replayModel.operation_hash !== ''
        && c_replayModel.operation_hash === c_wsHash;
    const c_liveBound = c_replayBound !== true
        && c_activeRun !== null && c_runHash !== ''
        && c_runHash === c_wsHash;

    const c_opGraph = this.fn_memo('mm3', [c_op, c_replayBound, c_liveBound], () => {
        if (c_op === null || (c_replayBound !== true && c_liveBound !== true)) {
            return null;
        }
        try { return fn_opGraph(c_op); } catch (e) { return null; }
    });

    /** live builds stay incremental — the builder appends per flush. */
    const c_runGraph = this.fn_memo('mm4', [c_opGraph, c_replayBound, c_replayModel, c_liveBound, c_activeRun,
        c_wsHash, this.m_runV, this.m_collectV], () => {
        if (c_opGraph === null) return null;
        if (c_replayBound === true && c_replayModel !== null) {
            // SG-11 — a stored de_rungraph snapshot beats the rebuild,
            // but only the 'merged' variant (journal fidelity): the
            // 'live' row lacks sensor-lane causes and trigger binds
            // the model in hand rebuilds
            const c_snap = js_replayCollect.fn_runGraph(c_replayModel.run);
            if (c_snap !== null) return c_snap.graph;
            const c_b = new CRunGraphBuilder(c_opGraph);
            c_b.fn_noteModel(c_replayModel);
            return c_b.fn_graph();
        }
        if (c_liveBound === true && c_activeRun !== null) {
            const c_runState = js_runStore.fn_run(c_activeRun.run_id);
            if (c_runState === null || c_runState === undefined) return null;
            let c_slot = m_liveGraphRef.current;
            if (c_slot.run !== c_activeRun.run_id || c_slot.hash !== c_wsHash
                || c_slot.builder === null) {
                c_slot = {
                    run: c_activeRun.run_id, hash: c_wsHash,
                    builder: new CRunGraphBuilder(c_opGraph),
                };
                m_liveGraphRef.current = c_slot;
            }
            // append-only: re-noting the same RunState is a no-op
            c_slot.builder.fn_noteRun(c_runState);
            return c_slot.builder.fn_graph();
        }
        return null;
        // this.m_runV intentionally re-runs the fold on each flush;
        // this.m_collectV re-picks the snapshot when a row lands
        // eslint-disable-next-line react-hooks/exhaustive-deps
    });

    const c_overlay = this.fn_memo('mm5',
        [c_opGraph, c_runGraph, c_replayBound, c_replayT], () => (c_opGraph !== null && c_runGraph !== null)
            ? fn_runOverlay(c_opGraph, c_runGraph,
                c_replayBound === true ? c_replayT : undefined)
            : null);

    /** overlay node of one block's static mission node (null-safe). */
    const fn_blockOverlay = (p_block) => (c_overlay !== null
        ? (c_overlay.nodes[`${p_block.role}/${p_block.mission}`] ?? null)
        : null);

    /** static edge key of a rendered arrow (null when not a wait edge). */
    const fn_arrowEdgeKey = (p_arrow) => {
        if (p_arrow.toKind === 'trigger') {
            return fn_overlayEdgeKey(
                `${p_arrow.fromRole}/${p_arrow.fromMission}/${p_arrow.fromStep}`,
                `${p_arrow.toRole}/${p_arrow.toMission}`, p_arrow.event);
        }
        if (p_arrow.toKind === 'gate' || p_arrow.toKind === 'branch') {
            return fn_overlayEdgeKey(
                `${p_arrow.fromRole}/${p_arrow.fromMission}/${p_arrow.fromStep}`,
                `${p_arrow.toRole}/${p_arrow.toMission}/${p_arrow.consumer?.stepId ?? ''}`,
                p_arrow.event);
        }
        return null;   // enter_on / end docks have no runtime counterpart
    };

    /** port paint: {reached, fired} from the overlay (null when off). */
    const fn_portOverlay = (p_port, p_block) => {
        if (c_overlay === null) return null;
        const c_mid = `${p_block.role}/${p_block.mission}`;
        if (p_port.dir === 'out') {
            return {
                reached: p_port.steps.some((s) =>
                    c_overlay.nodes[`${c_mid}/${s}`]?.reached === true),
                fired: 0,
            };
        }
        let c_fired = 0;
        let c_reached = false;
        for (const c of (p_port.consumers ?? [])) {
            const c_nid = (c.kind === 'trigger' || c.stepId === undefined)
                ? c_mid : `${c_mid}/${c.stepId}`;
            const c_n = c_overlay.nodes[c_nid];
            if (c_n === undefined || c_n === null) continue;
            if (c_n.reached === true) c_reached = true;
            c_fired += c_n.fired_in[p_port.event] ?? 0;
        }
        return { reached: c_reached, fired: c_fired };
    };

    /* ---------------- shared edit plumbing ---------------- */

    const fn_dispatch = (p_action) => {
        const c_res = js_opStore.fn_dispatch(p_action);
        setDiag(c_res.ok === true ? [] : (c_res.errors ?? []));
        return c_res;
    };

    /** run the pure FlowEdit list (fn_flowRemoveConsumer / fn_flowGateInsert). */
    const fn_applyEdits = (p_edits) => {
        const c_errs = [];
        for (const e of p_edits) {
            let c_res = { ok: true, errors: [] };
            if (e.kind === 'updateMission') {
                c_res = js_opStore.fn_dispatch({
                    type: 'updateMission', role: e.role, id: e.mission, changes: e.changes,
                });
            } else if (e.kind === 'addStep') {
                c_res = js_opStore.fn_dispatch({
                    type: 'addStep', role: e.role, mission: e.mission, step: e.step, index: e.index,
                });
            } else if (e.kind === 'deleteStep') {
                c_res = js_opStore.fn_dispatch({
                    type: 'deleteStep', role: e.role, mission: e.mission, index: e.stepIndex,
                });
            } else if (e.kind === 'patchStep') {
                c_res = js_operation.fn_updateStep(e.role, e.mission, e.stepIndex, e.patch);
            }
            if (c_res.ok !== true) c_errs.push(...(c_res.errors ?? []));
        }
        setDiag(c_errs);
        return c_errs.length === 0;
    };

    const fn_select = (p_sel) => {
        js_opStore.fn_dispatch({ type: 'select', selection: p_sel });
    };

    /* ---------------- gestures ---------------- */

    const fn_toggleSet = (p_set, p_key, p_setter) => {
        const c_next = new Set(p_set);
        if (c_next.has(p_key)) c_next.delete(p_key);
        else c_next.add(p_key);
        p_setter(c_next);
    };

    /** delete an arrow: confirm, then remove the consumer's wait term. */
    const fn_onArrowClick = (p_arrow) => {
        // SG-03 — read the live snapshot: the run view refuses edits
        if (js_opStore.fn_getSnapshot().view !== null) return;
        if (c_op === null || p_arrow.consumer === undefined) return;
        const c_arrow = p_arrow;
        fn_do_modal_confirmation(
            fn_T('flowDeleteArrowTitle', 'Remove wiring'),
            fn_T('flowDeleteArrowMsg', 'Remove the wait on "{{event}}" ({{what}})?', {
                event: c_arrow.event, what: c_arrow.toLabel,
            }),
            (p_ok) => {
                if (p_ok !== true) return;
                fn_applyEdits(fn_flowRemoveConsumer(c_op, c_arrow.consumer,
                    c_arrow.toRole ?? '', c_arrow.toMission ?? ''));
            }, 'YES', 'bg-warning txt-theme-aware');
    };

    /** drop a port on a block -> the wiring popup (trigger or gate). */
    const fn_onBlockDrop = (p_e, p_block) => {
        if (js_opStore.fn_getSnapshot().view !== null) return;   // SG-03 read-only
        if (p_e.dataTransfer.types.includes(C_DRAG_PORT) !== true) return;
        p_e.preventDefault();
        p_e.stopPropagation();
        let c_data = null;
        try { c_data = JSON.parse(p_e.dataTransfer.getData(C_DRAG_PORT) || 'null'); } catch (ex) { c_data = null; }
        if (c_data === null || c_data === undefined) return;
        const c_box = m_gridRef.current?.getBoundingClientRect();
        setWire({
            event: c_data.event,
            fromRole: c_data.role, fromMission: c_data.mission, fromStep: c_data.step,
            toRole: p_block.role, toMission: p_block.mission,
            x: (p_e.clientX ?? 0) - (c_box?.left ?? 0), y: (p_e.clientY ?? 0) - (c_box?.top ?? 0),
        });
        setGateTimeout('60');
        setGateOnTimeout(p_block.kind === 'sensor' ? 'end' : 'continue');
    };

    const fn_wireTrigger = () => {
        if (m_wire === null) return;
        const c_res = fn_dispatch({
            type: 'updateMission', role: m_wire.toRole, id: m_wire.toMission,
            changes: { trigger: 'event', event: m_wire.event },
        });
        if (c_res.ok === true) setWire(null);
    };

    const fn_wireGate = () => {
        if (m_wire === null || c_op === null) return;
        const c_timeout = Number(m_gateTimeout);
        const c_edits = fn_flowGateInsert(c_op, m_wire.toRole, m_wire.toMission,
            m_wire.event, c_timeout, m_gateOnTimeout);
        if (fn_applyEdits(c_edits)) setWire(null);
    };

    /** drag a block onto a phase row -> membership follows (phases hold mission ids). */
    const fn_onRowDrop = (p_e, p_phase) => {
        if (js_opStore.fn_getSnapshot().view !== null) return;   // SG-03 read-only
        if (p_e.dataTransfer.types.includes(C_DRAG_MISSION) !== true) return;
        p_e.preventDefault();
        let c_data = null;
        try { c_data = JSON.parse(p_e.dataTransfer.getData(C_DRAG_MISSION) || 'null'); } catch (ex) { c_data = null; }
        if (c_data === null || c_data === undefined) return;
        fn_dispatch({ type: 'setMissionPhase', mission: c_data.mission, phase: p_phase });
    };

    const fn_addMission = (p_role, p_kind, p_first) => {
        let c_name = m_paletteName.trim().toLowerCase();
        if (c_name === '') {
            const c_lib = c_op?.missions?.[p_role] ?? {};
            let c_n = 1;
            while (c_lib[`m${c_n}`] !== undefined) c_n += 1;
            c_name = `m${c_n}`;
        }
        const c_res = fn_dispatch({
            type: 'addMission', role: p_role, id: c_name,
            mission: fn_flowNewMission(p_kind, p_first),
        });
        if (c_res.ok === true) {
            setPalette(null);
            setPaletteName('');
        }
    };

    /* ---------------- MP-0369 — lanes and role actions ---------------- */

    /** bound lane -> scratch lane; the released role folds into a chip. */
    const fn_detachLane = (p_role) => {
        setHiddenRoles((p) => new Set(p).add(p_role));
        m_scratchSeq.current += 1;
        setScratchLanes((p) => [...p, m_scratchSeq.current]);
    };

    /** rebind a lane to a role no other lane owns (view-only). */
    const fn_attachLane = (p_lane, p_role) => {
        setHiddenRoles((p) => {
            const c_next = new Set(p);
            c_next.delete(p_role);
            if (p_lane.scratchId === undefined) c_next.add(p_lane.role);
            return c_next;
        });
        if (p_lane.scratchId !== undefined) {
            setScratchLanes((p) => p.filter((id) => id !== p_lane.scratchId));
        }
    };

    const fn_setRoleHidden = (p_role, p_hidden) => {
        setHiddenRoles((p) => {
            const c_next = new Set(p);
            if (p_hidden === true) c_next.add(p_role); else c_next.delete(p_role);
            return c_next;
        });
    };

    const fn_addRole = () => {
        fn_do_modal_prompt(
            fn_T('flowAddRoleTitle', 'Add role'),
            fn_T('flowRoleNamePrompt', 'role name (use letters, digits and _ ; start with a letter):'), '',
            (p_in) => {
                const c_name = (p_in ?? '').trim().toLowerCase();
                if (c_name === '') return;
                if (!C_RE_ROLE_NAME.test(c_name)) {
                    setDiag([fn_roleNameError(c_name)]);
                    return;
                }
                if (js_opStore.fn_getSnapshot().op?.roles?.[c_name] !== undefined) {
                    setDiag([{ path: 'roles', message: `role '${c_name}' already exists` }]);
                    return;
                }
                fn_dispatch({ type: 'setRoleField', role: c_name, field: 'count', value: 1 });
            });
    };

    const fn_renameRole = (p_role) => {
        fn_do_modal_prompt(
            fn_T('flowRenameRoleTitle', 'Rename role'),
            fn_T('flowRoleNamePrompt', 'role name (use letters, digits and _ ; start with a letter):'), p_role,
            (p_in) => {
                const c_name = (p_in ?? '').trim().toLowerCase();
                if (c_name === '' || c_name === p_role) return;
                if (!C_RE_ROLE_NAME.test(c_name)) {
                    setDiag([fn_roleNameError(c_name)]);
                    return;
                }
                const c_res = js_operation.fn_renameRole(p_role, c_name);
                setDiag(c_res.ok === true ? [] : (c_res.errors ?? []));
            });
    };

    const fn_deleteRole = (p_role) => {
        const c_snap = js_opStore.fn_getSnapshot();
        const c_missions = Object.keys(c_snap.op?.missions?.[p_role] ?? {});
        const c_fences = (c_snap.op?.fences ?? [])
            .filter((f) => Array.isArray(f?.roles) && f.roles.includes(p_role)).map((f) => f.id);
        const c_units = c_snap.deploy.binding?.[p_role] ?? [];
        const fn_list = (p_items) => (p_items.length > 0 ? p_items.join(', ') : fn_T('flowNone', 'none'));
        fn_do_modal_confirmation(
            fn_T('flowDeleteRoleTitle', 'Delete role'),
            fn_T('flowDeleteRoleConfirm',
                "Delete role '{{role}}'? Missions dropped: {{missions}}. Fence scopes dropped: {{fences}}. Bound units released: {{units}}.",
                {
                    role: p_role, missions: fn_list(c_missions),
                    fences: fn_list(c_fences), units: fn_list(c_units),
                }),
            (p_ok) => {
                if (p_ok === true) fn_dispatch({ type: 'deleteRole', role: p_role });
            },
            'YES', 'bg-danger txt-theme-aware');
    };

    const fn_deleteMission = (p_role, p_mission) => {
        if (p_role === CONST_DETACHED_ROLE) {
            // a draft delete touches only the bucket — no role goes with it
            fn_do_modal_confirmation(
                fn_T('flowDeleteArrowTitle', 'Remove wiring'),
                fn_T('flowDeleteDetachedConfirm', "Remove draft mission '{{mission}}'?",
                    { mission: p_mission }),
                (p_ok) => {
                    if (p_ok !== true) return;
                    const c_res = fn_dispatch({ type: 'deleteMission', role: p_role, id: p_mission });
                    if (c_res.ok !== true) setDiag(c_res.errors ?? []);
                },
                'YES', 'bg-warning txt-theme-aware');
            return;
        }
        // the role's last mission takes the role (its drone slot) with it —
        // same warning the classic panel's delete gives
        const c_dropsRole = js_operation.fn_missionList(p_role).length === 1
            && js_operation.fn_roles().length > 1;
        fn_do_modal_confirmation(
            fn_T('flowDeleteArrowTitle', 'Remove wiring'),
            fn_T('flowDeleteMissionConfirm', "Remove mission '{{mission}}' from role '{{role}}'?",
                { mission: p_mission, role: p_role })
                + (c_dropsRole
                    ? fn_T('flowDeleteMissionRole', " It is role '{{role}}'s only mission — the role is removed with it.",
                        { role: p_role })
                    : ''),
            (p_ok) => {
                if (p_ok !== true) return;
                // fn_deleteMission lands refusals in m_loadResult, not this
                // view's diag — surface them here too
                const c_res = js_operation.fn_deleteMission(p_role, p_mission);
                if (c_res.ok !== true) setDiag(c_res.errors ?? []);
            },
            'YES', 'bg-warning txt-theme-aware');
    };

    /** MP-0392 — the selection and an open step list follow the moved mission. */
    const fn_moveMissionToRole = (p_block, p_to) => {
        const c_res = fn_dispatch({
            type: 'moveMissionToRole', role: p_block.role, id: p_block.mission, to: p_to,
        });
        if (c_res.ok !== true) return;
        fn_select({ role: p_to, mission: p_block.mission });
        setOpen((p) => ((p?.role === p_block.role && p?.mission === p_block.mission)
            ? { role: p_to, mission: p_block.mission } : p));
    };

    /** side panel: double-click / Enter opens the step list. */
    const fn_openBlock = (p_block) => {
        setOpen({ role: p_block.role, mission: p_block.mission });
        fn_select({ role: p_block.role, mission: p_block.mission });
    };

    const fn_jumpMap = () => {
        if (m_open !== null) fn_select({ role: m_open.role, mission: m_open.mission });
        if (typeof p_props.p_onSwitchTab === 'function') p_props.p_onSwitchTab('map');
    };

    /** side panel's bottom grip — drags its height cap like the run
     *  timeline's hsplit; the settled px persists per browser. */
    const fn_onSideSplitDown = (e) => {
        e.preventDefault();
        const c_el = m_sideRef.current;
        if (c_el === null || c_el === undefined) return;
        const c_y0 = e.clientY;
        const c_h0 = c_el.getBoundingClientRect().height;
        let c_h = c_h0;
        const fn_move = (ev) => {
            c_h = Math.min(C_SIDE_H_MAX,
                Math.max(C_SIDE_H_MIN, c_h0 + (ev.clientY - c_y0)));
            setSideH(c_h);
        };
        const fn_up = () => {
            window.removeEventListener('pointermove', fn_move);
            fn_writeSideH(c_h);
        };
        window.addEventListener('pointermove', fn_move);
        window.addEventListener('pointerup', fn_up, { once: true });
    };

    /** keyboard: arrows walk the grid, Enter opens the block. */
    const fn_onBlockKey = (p_e, p_block, p_laneIdx, p_rowIdx) => {
        if (p_e.key === 'Enter') {
            p_e.preventDefault();
            fn_openBlock(p_block);
            return;
        }
        const c_root = m_gridRef.current;
        if (c_root === null || c_root === undefined) return;
        const c_all = [...c_root.querySelectorAll('[data-role="flow-block"]')];
        const fn_focus = (p_el) => { if (p_el !== null && p_el !== undefined) p_el.focus(); };
        if (p_e.key === 'ArrowDown' || p_e.key === 'ArrowUp') {
            const c_same = c_all.filter((b) => Number(b.getAttribute('data-lane')) === p_laneIdx);
            const c_i = c_same.indexOf(p_e.currentTarget);
            const c_next = c_same[c_i + (p_e.key === 'ArrowDown' ? 1 : -1)];
            if (c_next !== undefined) { p_e.preventDefault(); fn_focus(c_next); }
        } else if (p_e.key === 'ArrowRight' || p_e.key === 'ArrowLeft') {
            const c_dir = p_e.key === 'ArrowRight' ? 1 : -1;
            for (let l = p_laneIdx + c_dir; l >= 0; l += c_dir) {
                const c_sameRow = c_all.filter((b) => Number(b.getAttribute('data-lane')) === l
                    && Number(b.getAttribute('data-row')) === p_rowIdx);
                const c_any = c_all.filter((b) => Number(b.getAttribute('data-lane')) === l);
                const c_pick = c_sameRow[0] ?? c_any[0];
                if (c_pick !== undefined) { p_e.preventDefault(); fn_focus(c_pick); return; }
            }
        }
    };

    /* ---------------- findings badges ---------------- */

    const fn_blockFindings = (p_role, p_mission) => {
        const c_out = { error: [], warning: [], info: [] };
        for (const f of c_state.checks.findings ?? []) {
            if (f.where?.role !== p_role || f.where?.mission !== p_mission) continue;
            (c_out[f.sev] ?? c_out.info).push(f);
        }
        const c_path = `missions.${p_role}.${p_mission}`;
        for (const d of [...(c_state.checks.errors ?? []), ...(c_state.checks.warnings ?? [])]) {
            if (typeof d.path === 'string' && d.path.startsWith(c_path)) c_out.error.push(d);
        }
        return c_out;
    };

    /* ---------------- renderers ---------------- */

    /** one event port chip — the element the SVG overlay measures. */
    const fn_renderPort = (p_port, p_block) => {
        const c_dead = p_port.liveness === 'dead';
        const c_cycle = c_layout?.arrows.some((a) => a.event === p_port.event && a.inCycle === true);
        const c_ovPort = fn_portOverlay(p_port, p_block);
        const c_ovMission = fn_blockOverlay(p_block);
        // SG-08: a wait that never fired on a reached mission — the
        // "branch not taken" paint — darkens; fired waits light up
        const c_darkened = c_ovPort !== null && c_ovPort.fired === 0
            && c_ovPort.reached !== true && c_ovMission?.reached === true;
        const c_lit = c_ovPort !== null
            && (c_ovPort.fired > 0 || (p_port.dir === 'out' && c_ovPort.reached === true));
        return (
            <span key={p_port.id} data-port-id={p_port.id} data-event={p_port.event}
                data-dir={p_port.dir} draggable={p_port.dir === 'out' && c_readOnly !== true}
                data-fired={c_ovPort !== null ? c_ovPort.fired : undefined}
                className={'badge me-1 mb-1 ' + (p_port.dir === 'out' ? 'bg-secondary' : 'bg-dark border border-secondary')
                    + (c_dead ? ' text-danger' : ' txt-theme-aware')
                    + (c_lit === true ? ' border border-info' : '')
                    + (c_darkened === true ? ' opacity-50' : '')}
                title={(p_port.dir === 'out'
                    ? `${fn_T('flowEmitTip', 'emits')} ${p_port.event} (${p_port.steps.join(', ')})`
                    : `${p_port.event}${p_port.sources.length > 0 ? ' ← ' + p_port.sources.join(', ') : ''}`)
                    + (c_dead ? ' — ' + fn_T('flowDeadTip', 'dead — no producer can ever fire this event') : '')
                    + (c_cycle === true ? ' — ' + fn_T('flowCycleTip', 'deadlock cycle') : '')
                    + (c_ovPort !== null && c_ovPort.fired > 0
                        ? ` — ${fn_T('flowFiredTip', 'fired')} ×${c_ovPort.fired}` : '')
                    + (c_darkened === true ? ' — ' + fn_T('flowNotTakenTip', 'not taken') : '')}
                onMouseEnter={() => setHover(p_port.event)}
                onMouseLeave={() => setHover(null)}
                onDragStart={(e) => {
                    e.dataTransfer.setData(C_DRAG_PORT, JSON.stringify({
                        event: p_port.event, role: p_block.role,
                        mission: p_block.mission, step: p_port.steps[0] ?? '',
                    }));
                    e.stopPropagation();
                }}>
                {p_port.dir === 'in' ? '◂ ' : ''}{p_port.event}{p_port.dir === 'out' ? ' ▸' : ''}
                {c_cycle === true && ' ⟳'}
            </span>
        );
    };

    const fn_renderTrigger = (p_block) => {
        const c_evNames = c_layout?.eventNames ?? [];
        return (
            <React.Fragment>
                <select className={c_selectCls} data-role="trigger" style={{ fontSize: '11px' }}
                    title={fn_T('flowTrigger', 'trigger')}
                    disabled={c_readOnly}
                    value={p_block.triggerType}
                    onChange={(e) => {
                        const t = e.target.value;
                        if (t === 'event') {
                            fn_dispatch({
                                type: 'updateMission', role: p_block.role, id: p_block.mission,
                                changes: {
                                    trigger: 'event',
                                    event: p_block.triggerEvent ?? c_evNames[0] ?? '',
                                },
                            });
                        } else {
                            fn_dispatch({
                                type: 'updateMission', role: p_block.role, id: p_block.mission,
                                changes: { trigger: t },
                            });
                        }
                    }}>
                    <option value="op.start">{fn_T('flowTrigOpStart', 'op.start')}</option>
                    <option value="manual">{fn_T('flowTrigManual', 'manual')}</option>
                    <option value="event">{fn_T('flowTrigEvent', 'on event')}</option>
                </select>
                {p_block.triggerType === 'event' && (
                    <select className={c_selectCls} data-role="trigger-event" style={{ fontSize: '11px' }}
                        title={fn_T('flowEventPickTip', 'event: declared, module, sys.* or op.*')}
                        disabled={c_readOnly}
                        value={p_block.triggerEvent ?? ''}
                        onChange={(e) => fn_dispatch({
                            type: 'updateMission', role: p_block.role, id: p_block.mission,
                            changes: { trigger: 'event', event: e.target.value },
                        })}>
                        {(p_block.triggerEvent !== undefined && c_evNames.includes(p_block.triggerEvent) !== true) && (
                            <option value={p_block.triggerEvent}>{p_block.triggerEvent}</option>)}
                        {c_evNames.map((n) => <option key={'tev' + n} value={n}>{n}</option>)}
                    </select>)}
                {p_block.triggerType === 'event' && (
                    <React.Fragment>
                        <button type="button"
                            className={'btn btn-sm py-0 ' + (p_block.triggerWhen !== undefined ? 'btn-info' : 'btn-outline-secondary')}
                            data-role="trigger-when"
                            disabled={c_readOnly}
                            // eslint-disable-next-line no-template-curly-in-string -- literal op syntax
                            title={fn_T('flowWhenTip', 'when — a ${…} condition on the trigger event; empty clears')}
                            onClick={() => setWhenEdit({
                                role: p_block.role, mission: p_block.mission,
                                event: p_block.triggerEvent ?? '', value: p_block.triggerWhen ?? '',
                            })}>when{p_block.triggerWhen !== undefined ? ' ✓' : ''}</button>
                        <select className={c_selectCls} data-role="trigger-once-per" style={{ fontSize: '11px' }}
                            title={fn_T('flowOncePerTip', 'once per target | event | run; empty clears')}
                            disabled={c_readOnly}
                            value={p_block.triggerOncePer ?? ''}
                            onChange={(e) => fn_dispatch({
                                type: 'updateMission', role: p_block.role, id: p_block.mission,
                                changes: { once_per: e.target.value === '' ? null : e.target.value },
                            })}>
                            <option value="">{fn_T('flowOncePh', 'once…')}</option>
                            <option value="target">{fn_T('flowOnceTarget', 'per target')}</option>
                            <option value="event">{fn_T('flowOnceEvent', 'per event')}</option>
                            <option value="run">{fn_T('flowOnceRun', 'per run')}</option>
                        </select>
                    </React.Fragment>)}
            </React.Fragment>
        );
    };

    const fn_renderBlock = (p_block, p_laneIdx, p_rowIdx, p_cellIdx) => {
        const c_sel = c_state.selection;
        const c_selected = c_sel.role === p_block.role && c_sel.mission === p_block.mission;
        const c_find = fn_blockFindings(p_block.role, p_block.mission);
        const c_ends = p_block.kind === 'sensor' ? C_END_SENSOR : C_END_FLIGHT;
        const c_ovNode = fn_blockOverlay(p_block);
        const c_sum = fn_blockSummary(p_block, c_op?.missions?.[p_block.role]?.[p_block.mission]);
        // SG-08: overlay on + never reached -> dim; still running -> pulse
        const c_dim = c_overlay !== null && c_ovNode !== null
            && c_ovNode.reached !== true;
        return (
            <div key={p_block.path} data-role="flow-block"
                data-lane={p_laneIdx} data-row={p_rowIdx} data-idx={p_cellIdx}
                data-mission={p_block.mission}
                data-run={c_ovNode !== null
                    ? (c_ovNode.current === true ? 'current'
                        : c_ovNode.reached === true ? 'reached' : 'dim')
                    : undefined}
                className={'border rounded p-1 mb-1 ' + (c_selected ? 'border-info' : 'border-secondary')
                    + (p_block.activation === undefined ? ' opacity-75' : '')
                    + (c_dim === true ? ' opacity-50' : '')}
                style={{
                    fontSize: '13px', background: 'rgba(0,0,0,0.15)',
                    ...(c_ovNode !== null && c_ovNode.current === true
                        ? { animation: 'deFlowPulse 1.2s ease-in-out infinite' } : {}),
                }}
                tabIndex={0} role="button"
                draggable={c_readOnly !== true}
                onClick={() => {
                    fn_select({ role: p_block.role, mission: p_block.mission });
                    // SG-08 — click a static node = its per-unit instance list
                    if (c_ovNode !== null && c_ovNode.reached === true) {
                        setOpen({ role: p_block.role, mission: p_block.mission });
                    }
                }}
                onDoubleClick={() => fn_openBlock(p_block)}
                onKeyDown={(e) => fn_onBlockKey(e, p_block, p_laneIdx, p_rowIdx)}
                onDragStart={(e) => {
                    e.dataTransfer.setData(C_DRAG_MISSION, JSON.stringify({
                        role: p_block.role, mission: p_block.mission,
                    }));
                }}
                onDragOver={(e) => { if (e.dataTransfer.types.includes(C_DRAG_PORT)) e.preventDefault(); }}
                onDrop={(e) => fn_onBlockDrop(e, p_block)}>
                <div className="d-flex flex-wrap align-items-center gap-1">
                    <strong className="txt-theme-aware" data-role="block-name">{p_block.mission}</strong>
                    <span className={'badge ' + (p_block.kind === 'flight' ? 'bg-primary'
                        : p_block.kind === 'sensor' ? 'bg-info text-dark' : 'bg-purple text-light')}
                        style={p_block.kind === 'template' ? { background: '#6f42c1' } : undefined}
                        data-role="block-kind">{p_block.kind}</span>
                    {c_ovNode !== null && c_ovNode.reached === true && (
                        <span className={'badge ' + (c_ovNode.current === true
                                ? 'bg-success' : 'bg-secondary')}
                            data-role="block-run"
                            title={fn_countsText(c_ovNode.counts)}>
                            {fn_countsText(c_ovNode.counts)}</span>)}
                    {p_block.hasAllocate === true && (
                        <span className="badge bg-warning text-dark" data-role="block-alloc"
                            title={fn_T('flowAllocTip', 'partitioned allocation (P4B)')}>
                            {fn_T('flowAlloc', 'alloc')}</span>)}
                    {c_find.error.length > 0 && (
                        <button type="button" className="badge bg-danger border-0" data-role="block-err"
                            title={c_find.error.map((f) => f.msg ?? f.message).join('\n')}
                            onClick={(e) => {
                                e.stopPropagation();
                                const f = c_find.error[0];
                                fn_select({
                                    role: f.where?.role ?? p_block.role,
                                    mission: f.where?.mission ?? p_block.mission,
                                    step: f.where?.step,
                                });
                            }}>✕ {c_find.error.length}</button>)}
                    {c_find.warning.length > 0 && (
                        <button type="button" className="badge bg-warning text-dark border-0" data-role="block-warn"
                            title={c_find.warning.map((f) => f.msg ?? f.message).join('\n')}
                            onClick={(e) => {
                                e.stopPropagation();
                                const f = c_find.warning[0];
                                fn_select({
                                    role: f.where?.role ?? p_block.role,
                                    mission: f.where?.mission ?? p_block.mission,
                                    step: f.where?.step,
                                });
                            }}>⚠ {c_find.warning.length}</button>)}
                </div>
                {/* read view: the mission in words */}
                <div className="mt-1" data-role="block-summary" style={{ lineHeight: 1.55 }}>
                    <div><span className="text-muted me-1" style={{ display: 'inline-block', width: '4.4rem' }}>
                        {fn_T('flowSumStarts', 'Starts')}</span>
                        <span data-role="block-sum-start">{c_sum.start}</span>
                        {c_sum.when !== null && (
                            <span className="text-info" data-role="block-sum-when">{' · '}{c_sum.when}</span>)}</div>
                    <div><span className="text-muted me-1" style={{ display: 'inline-block', width: '4.4rem' }}>
                        {fn_T('flowSumRepeats', 'Repeats')}</span>{c_sum.repeat}</div>
                    <div><span className="text-muted me-1" style={{ display: 'inline-block', width: '4.4rem' }}>
                        {fn_T('flowSumDoes', 'Does')}</span>{c_sum.steps}</div>
                    {c_sum.end !== null && (
                        <div><span className="text-muted me-1" style={{ display: 'inline-block', width: '4.4rem' }}>
                            {fn_T('flowSumEnds', 'Ends')}</span>{c_sum.end}</div>)}
                </div>
                {/* edit view: the same controls as before, only on the selected
                 *  card (kept mounted so keyboard/tests keep reaching them) */}
                <div data-role="block-edit" className="mt-1 pt-1 border-top border-secondary"
                    style={c_selected ? undefined : { display: 'none' }}>
                    <div className="d-flex flex-wrap align-items-center gap-1">
                        {p_block.approval !== undefined && (
                            <select className={c_selectCls} data-role="block-approval" style={{ fontSize: '11px' }}
                                title={fn_T('flowApprovalTip', 'activation approval')}
                                disabled={c_readOnly}
                                value={typeof p_block.approval === 'string' ? p_block.approval : 'veto'}
                                onChange={(e) => {
                                    const v = e.target.value;
                                    if (v === 'veto') {
                                        fn_do_modal_prompt(
                                            fn_T('flowVetoTitle', 'Auto-approve'),
                                            fn_T('flowVetoPrompt', 'auto_with_veto seconds:'), '60',
                                            (p_in) => {
                                                const s = Number((p_in ?? '').trim());
                                                if (!Number.isFinite(s) || s <= 0) return;
                                                fn_dispatch({
                                                    type: 'updateMission', role: p_block.role, id: p_block.mission,
                                                    changes: { approval: { auto_with_veto: s } },
                                                });
                                            });
                                        return;
                                    }
                                    fn_dispatch({
                                        type: 'updateMission', role: p_block.role, id: p_block.mission,
                                        changes: { approval: v },
                                    });
                                }}>
                                {C_APPROVALS.map((a) => <option key={'ap' + a} value={a}>{a}</option>)}
                                <option value="veto">
                                    {typeof p_block.approval === 'object'
                                        ? `veto ${p_block.approval.auto_with_veto}s` : 'auto_with_veto…'}
                                </option>
                            </select>)}
                        {p_block.end !== undefined && (
                            <select className={c_selectCls} data-role="block-end" style={{ fontSize: '11px' }}
                                title={fn_T('flowEndTip', 'what the supervisor does when the mission completes')}
                                disabled={c_readOnly}
                                value={p_block.end}
                                onChange={(e) => fn_dispatch({
                                    type: 'updateMission', role: p_block.role, id: p_block.mission,
                                    changes: { end: e.target.value },
                                })}>
                                {c_ends.includes(p_block.end) !== true && (
                                    <option value={p_block.end}>{p_block.end}</option>)}
                                {c_ends.map((v) => <option key={'en' + v} value={v}>⏹ {v}</option>)}
                            </select>)}
                    </div>
                    <div className="d-flex flex-wrap align-items-center gap-1 mt-1">
                        {fn_renderTrigger(p_block)}
                        <input type="number" step="1" className={c_inputCls} style={{ width: '56px' }}
                            key={'bp' + p_block.path + p_block.priority}
                            data-role="block-priority" defaultValue={p_block.priority}
                            disabled={c_readOnly}
                            title={fn_T('flowPriorityTip', 'priority — a higher-priority mission can interrupt a lower one')}
                            onBlur={(e) => {
                                const v = e.target.value;
                                if (Number(v) !== p_block.priority) {
                                    fn_dispatch({
                                        type: 'updateMission', role: p_block.role, id: p_block.mission,
                                        changes: { priority: v },
                                    });
                                }
                            }} />
                    </div>
                    <div className="d-flex flex-wrap align-items-center gap-1 mt-1">
                        <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                            data-role="block-up" title={fn_T('flowMoveTip', 'move in document order')}
                            disabled={c_readOnly}
                            onClick={(e) => {
                                e.stopPropagation();
                                fn_dispatch({ type: 'moveMission', role: p_block.role, id: p_block.mission, dir: -1 });
                            }}>↑ {fn_T('flowBtnUp', 'Up')}</button>
                        <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                            data-role="block-down" title={fn_T('flowMoveTip', 'move in document order')}
                            disabled={c_readOnly}
                            onClick={(e) => {
                                e.stopPropagation();
                                fn_dispatch({ type: 'moveMission', role: p_block.role, id: p_block.mission, dir: 1 });
                            }}>↓ {fn_T('flowBtnDown', 'Down')}</button>
                        {Object.keys(c_op?.roles ?? {}).some((r) => r !== p_block.role) && (
                            <select className={c_selectCls} data-role="block-move-role"
                                style={{ fontSize: '11px' }} disabled={c_readOnly} value=""
                                title={fn_T('flowMoveToRoleTip', 'move this mission to another role')}
                                onClick={(e) => e.stopPropagation()}
                                onKeyDown={(e) => e.stopPropagation()}
                                onChange={(e) => fn_moveMissionToRole(p_block, e.target.value)}>
                                <option value="">{fn_T('flowMoveToRole', 'move to role…')}</option>
                                {Object.keys(c_op.roles).filter((r) => r !== p_block.role).map((r) => (
                                    <option key={'mvr' + r} value={r}>{r}</option>))}
                            </select>)}
                        <button type="button" className="btn btn-outline-info btn-sm py-0"
                            data-role="block-steps" title={fn_T('flowOpenStepsTip', 'open the step list (Enter)')}
                            onClick={(e) => { e.stopPropagation(); fn_openBlock(p_block); }}>☰ {fn_T('flowBtnSteps', 'Steps')}</button>
                        <button type="button" className="btn btn-outline-info btn-sm py-0"
                            data-role="block-save-tpl" title={fn_T('flowSaveTplTip', 'save this mission as a library template')}
                            onClick={(e) => {
                                e.stopPropagation();
                                setSaveTpl({ role: p_block.role, mission: p_block.mission });
                            }}>⤴ {fn_T('flowBtnSaveTpl', 'Save as template')}</button>
                        <button type="button" className="btn btn-outline-danger btn-sm py-0"
                            data-role="block-del" title={fn_T('flowDeleteMissionTip', 'remove this mission')}
                            disabled={c_readOnly}
                            onClick={(e) => { e.stopPropagation(); fn_deleteMission(p_block.role, p_block.mission); }}>✕ {fn_T('flowBtnDelete', 'Delete')}</button>
                
                    </div>
                </div>
                {(p_block.inPorts.length > 0 || p_block.outPorts.length > 0) && (
                    <div className="d-flex justify-content-between mt-1" data-role="block-ports">
                        <div data-role="in-ports">
                            {p_block.inPorts.map((p) => fn_renderPort(p, p_block))}
                        </div>
                        <div data-role="out-ports" className="text-end">
                            {p_block.outPorts.map((p) => fn_renderPort(p, p_block))}
                        </div>
                    </div>)}
            </div>
        );
    };

    /** the lane's role picker: free roles + detach; shown when it can do anything. */
    const fn_renderLanePicker = (p_lane, p_freeRoles) => {
        const c_bound = p_lane.scratchId === undefined;
        if (c_bound !== true && p_freeRoles.length === 0) {
            return <span className="text-muted" data-role="lane-scratch">{fn_T('flowNoRole', '(no role)')}</span>;
        }
        return (
            <select className="form-select form-select-sm py-0" style={{ width: 'auto', minWidth: 0 }}
                data-role="lane-role-picker"
                title={fn_T('flowLanePickerTip', 'which role this lane shows — the operation is not changed')}
                value={c_bound ? p_lane.role : ''}
                onChange={(e) => {
                    const v = e.target.value;
                    if (v === C_LANE_DETACH) fn_detachLane(p_lane.role);
                    else if (v !== '') fn_attachLane(p_lane, v);
                }}>
                {c_bound
                    ? <option value={p_lane.role}>{p_lane.role}</option>
                    : <option value="">{fn_T('flowAttachRole', '(attach to role…)')}</option>}
                {p_freeRoles.map((r) => <option key={'lp' + r} value={r}>{r}</option>)}
                {c_bound && <option value={C_LANE_DETACH}>{fn_T('flowDetachRole', '(no role - detach)')}</option>}
            </select>
        );
    };

    const fn_renderScratchHeader = (p_lane, p_freeRoles) => (
        <div data-role="lane-header" data-lane-scratch={p_lane.scratchId}
            className="border-bottom border-secondary pb-1 mb-1">
            <div className="d-flex align-items-center gap-1">
                {fn_renderLanePicker(p_lane, p_freeRoles)}
                <button type="button" className="btn btn-link btn-sm p-0 text-muted ms-auto"
                    data-role="lane-scratch-close"
                    title={fn_T('flowLaneCloseTip', 'remove this empty lane')}
                    onClick={() => setScratchLanes((p) => p.filter((id) => id !== p_lane.scratchId))}>
                    <i className="bi bi-x-lg" /></button>
            </div>
        </div>
    );

    const fn_renderLaneHeader = (p_lane, p_freeRoles) => {
        // the '_detached' lane shows draft paths, not a document role —
        // collapse/hide still apply; role tools (pick/rename/delete/
        // class/binding) would act on a role that does not exist
        if (p_lane.role === CONST_DETACHED_ROLE) {
            return (
                <div key={'lh' + p_lane.role} data-role="lane-header" data-lane-role={p_lane.role}
                    className="border-bottom border-secondary pb-1 mb-1">
                    <div className="d-flex align-items-center gap-1">
                        <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware"
                            data-role="lane-collapse" title={fn_T('flowLaneCollapseTip', 'collapse lane')}
                            onClick={() => fn_toggleSet(m_collRoles, p_lane.role, setCollRoles)}>
                            {p_lane.collapsed ? '▸' : '▾'}
                        </button>
                        <span className="txt-theme-aware" data-role="lane-detached"
                            title={fn_T('flowDetachedLaneTip', 'draft mission paths — not part of the operation')}>
                            {fn_T('flowDetachedLane', '(unattached)')}</span>
                        <button type="button" className="btn btn-link btn-sm p-0 text-muted"
                            data-role="lane-hide"
                            title={fn_T('flowLaneHideTip', 'hide this lane — the role stays in the operation and still deploys')}
                            onClick={() => fn_setRoleHidden(p_lane.role, true)}>
                            <i className="bi bi-eye-slash" /></button>
                    </div>
                </div>
            );
        }
        return (
        <div key={'lh' + p_lane.role} data-role="lane-header" data-lane-role={p_lane.role}
            className="border-bottom border-secondary pb-1 mb-1"
            style={p_lane.collapsed === true ? { overflow: 'hidden' } : undefined}>
            <div className="d-flex align-items-center gap-1" style={{ overflow: 'hidden' }}>
                <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware"
                    data-role="lane-collapse" title={fn_T('flowLaneCollapseTip', 'collapse lane')}
                    onClick={() => fn_toggleSet(m_collRoles, p_lane.role, setCollRoles)}>
                    {p_lane.collapsed ? '▸' : '▾'}
                </button>
                {fn_renderLanePicker(p_lane, p_freeRoles)}
                <button type="button" className="btn btn-link btn-sm p-0 text-muted"
                    data-role="lane-hide"
                    title={fn_T('flowLaneHideTip', 'hide this lane — the role stays in the operation and still deploys')}
                    onClick={() => fn_setRoleHidden(p_lane.role, true)}>
                    <i className="bi bi-eye-slash" /></button>
                <button type="button" className="btn btn-link btn-sm p-0 text-muted"
                    data-role="lane-rename" disabled={c_readOnly}
                    title={fn_T('flowLaneRenameTip', 'rename this role')}
                    onClick={() => fn_renameRole(p_lane.role)}>
                    <i className="bi bi-pencil" /></button>
                <button type="button" className="btn btn-link btn-sm p-0 text-danger"
                    data-role="lane-delete" disabled={c_readOnly}
                    title={fn_T('flowLaneDeleteTip', 'delete this role from the operation')}
                    onClick={() => fn_deleteRole(p_lane.role)}>
                    <i className="bi bi-trash" /></button>
                {p_lane.isStatic === true && (
                    <span className="badge bg-secondary" data-role="lane-static"
                        title={fn_T('flowStaticTip', 'static role — no flight controller; sensor missions only')}>
                        <i className="bi bi-broadcast" />{p_lane.collapsed !== true && ` ${fn_T('flowStatic', 'static')}`}</span>)}
            </div>
            {p_lane.collapsed !== true && (
                <select className="form-select form-select-sm py-0 mt-1" style={{ width: 'auto' }}
                    data-role="lane-class" disabled={c_readOnly}
                    title={fn_T('flowLaneClassTip', 'vehicle class of this role')}
                    value={c_op?.roles?.[p_lane.role]?.vehicle ?? ''}
                    onChange={(e) => fn_dispatch({
                        type: 'setRoleField', role: p_lane.role, field: 'vehicle',
                        value: e.target.value === '' ? undefined : e.target.value,
                    })}>
                    <option value="">{fn_T('flowClassAny', '(any class)')}</option>
                    {C_ROLE_CLASSES.map((c) => <option key={'rc' + c} value={c}>{c}</option>)}
                </select>)}
            {p_lane.collapsed === true && (
                <div className="text-muted" data-role="lane-collapsed-count" style={{ fontSize: '12px' }}>
                    {fn_T('flowLaneMissions', '{{n}} missions', {
                        n: p_lane.cells.reduce((a, c) => a + c.blocks.length, 0),
                    })}</div>)}
            {p_lane.collapsed !== true && (
                <div className="text-muted" style={{ fontSize: '12px' }}>
                    {[
                        p_lane.count !== undefined
                            ? `× ${typeof p_lane.count === 'number' ? p_lane.count : `${p_lane.count.min}–${p_lane.count.max}`}`
                            : null,
                        p_lane.vehicle ?? null,
                        (p_lane.requires ?? []).length > 0 ? `req ${p_lane.requires.join(',')}` : null,
                        p_lane.start !== undefined ? `start ${p_lane.start}` : null,
                        p_lane.layer !== undefined ? `layer ${p_lane.layer}` : null,
                    ].filter((x) => x !== null).join(' · ')}
                    {p_lane.bound.length > 0 && (
                        <span data-role="lane-binding" title={fn_T('flowBoundTip', 'bound units (deploy draft)')}>
                            {' · '}{p_lane.bound.map((u) => (
                                <span key={'bd' + u} className="badge bg-success me-1">{u}</span>))}
                        </span>)}
                    {p_lane.hiddenBySearch > 0 && (
                        <span className="badge bg-dark text-muted" data-role="lane-hidden">
                            {fn_T('flowHiddenTip', '{{count}} hidden', { count: p_lane.hiddenBySearch })}</span>)}
                </div>)}
        </div>
        );
    };

    /** the collapsible Operation panel: events, phases, end, handlers. */
    const fn_renderOpPanel = () => {
        if (c_op === null) return null;
        const c_events = c_op.events ?? {};
        const c_phases = c_op.phases ?? [];
        const c_end = c_op.end;
        const c_handlers = c_op.handlers ?? {};
        const c_evNames = c_layout?.eventNames ?? [];
        const c_roleNames = Object.keys(c_op.roles ?? {});
        return (
            <div className="border border-secondary rounded p-1 mb-1" data-role="flow-op-panel">
                <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware"
                    data-role="op-panel-toggle"
                    onClick={() => setOpOpen(m_opOpen !== true)}>
                    {(m_opOpen ? '▾ ' : '▸ ') + fn_T('flowOpPanel', 'Operation')}
                </button>
                {m_opOpen === true && (
                    <fieldset className="d-flex flex-wrap gap-3" disabled={c_readOnly}
                        style={{ fontSize: '13px', border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                        <div data-role="op-events">
                            <strong className="txt-theme-aware">{fn_T('flowEvents', 'Events')}</strong>
                            {Object.keys(c_events).length > 0 && (
                                <div className="text-muted" data-role="op-event-head"
                                    style={{
                                        display: 'grid', columnGap: '4px', fontSize: '11px',
                                        gridTemplateColumns: C_EVENT_COLS,
                                    }}>
                                    <span />
                                    <span>{fn_T('flowEvColPayload', 'carries')}</span>
                                    <span>{fn_T('flowEvColTtl', 'expires (s)')}</span>
                                    <span>{fn_T('flowEvColTarget', 'detects')}</span>
                                    <span>{fn_T('flowEvColServes', 'serves')}</span>
                                    <span />
                                    <span />
                                </div>)}
                            {Object.entries(c_events).map(([name, d]) => (
                                <div key={'oe' + name} data-role="op-event-row"
                                    className="align-items-center mb-1"
                                    style={{
                                        display: 'grid', columnGap: '4px',
                                        gridTemplateColumns: C_EVENT_COLS,
                                    }}>
                                    <span className="txt-theme-aware" title={name}
                                        style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {name}</span>
                                    <div style={{ minWidth: 0 }}>
                                        {/* payload as readable chips; click to edit the field types */}
                                        {(m_payloadEdit === name || d.payload === undefined) !== true && (
                                            <div className="d-flex flex-wrap gap-1" data-role="op-event-payload-chips"
                                                role="button" tabIndex={0} style={{ cursor: 'text' }}
                                                title={fn_T('flowPayloadTip', 'payload field types as JSON {"pos":"geo"}')}
                                                onClick={() => setPayloadEdit(name)}
                                                onKeyDown={(e) => { if (e.key === 'Enter') setPayloadEdit(name); }}>
                                                {Object.entries(d.payload ?? {}).map(([f, t]) => (
                                                    <span key={'pc' + f} className="badge border border-secondary text-muted fw-normal">
                                                        {f} · {fn_payloadTypeWord(t)}</span>))}
                                            </div>)}
                                        <div style={(m_payloadEdit === name || d.payload === undefined) ? undefined : { display: 'none' }}>
                                            <input type="text" className={c_inputCls} style={{ width: '100%' }}
                                                key={'oep' + name + JSON.stringify(d.payload ?? '')}
                                                data-role="op-event-payload"
                                                title={fn_T('flowPayloadTip', 'payload field types as JSON {"pos":"geo"}')}
                                                placeholder='payload {"pos":"geo"}'
                                                defaultValue={d.payload === undefined ? '' : JSON.stringify(d.payload)}
                                                autoFocus={m_payloadEdit === name}
                                                onBlur={(e) => {
                                                    setPayloadEdit(null);
                                                    const v = e.target.value.trim();
                                                    if (v === '') {
                                                        if (d.payload !== undefined) {
                                                            fn_dispatch({ type: 'setEvent', name, changes: { payload: null } });
                                                        }
                                                        return;
                                                    }
                                                    try {
                                                        fn_dispatch({
                                                            type: 'setEvent', name,
                                                            changes: { payload: JSON.parse(v) },
                                                        });
                                                    } catch (ex) {
                                                        setDiag([{ path: `events.${name}.payload`, message: 'not JSON' }]);
                                                    }
                                                }} />
                                        </div>
                                    </div>
                                    <input type="number" className={c_inputCls} style={{ width: '100%' }}
                                        key={'oet' + name + (d.ttl_s ?? '')}
                                        data-role="op-event-ttl"
                                        title={fn_T('flowTtlTip', 'seconds until receivers ignore the event')}
                                        placeholder="ttl_s"
                                        defaultValue={d.ttl_s ?? ''}
                                        onBlur={(e) => {
                                            const v = e.target.value === '' ? null : Number(e.target.value);
                                            if (v !== (d.ttl_s ?? null)) {
                                                fn_dispatch({ type: 'setEvent', name, changes: { ttl_s: v } });
                                            }
                                        }} />
                                    <input type="text" className={c_inputCls} style={{ width: '100%' }}
                                        key={'oeg' + name + (d.target ?? '')}
                                        data-role="op-event-target"
                                        title={fn_T('flowTargetTip', 'target class this detection event feeds')}
                                        placeholder="target"
                                        defaultValue={d.target ?? ''}
                                        onBlur={(e) => {
                                            const v = e.target.value.trim();
                                            if ((v === '' ? null : v) !== (d.target ?? null)) {
                                                fn_dispatch({ type: 'setEvent', name, changes: { target: v === '' ? null : v } });
                                            }
                                        }} />
                                    <input type="text" className={c_inputCls} style={{ width: '100%' }}
                                        key={'oes' + name + (d.serves ?? '')}
                                        data-role="op-event-serves"
                                        title={fn_T('flowServesTip', 'target class this event marks served')}
                                        placeholder="serves"
                                        defaultValue={d.serves ?? ''}
                                        onBlur={(e) => {
                                            const v = e.target.value.trim();
                                            if ((v === '' ? null : v) !== (d.serves ?? null)) {
                                                fn_dispatch({ type: 'setEvent', name, changes: { serves: v === '' ? null : v } });
                                            }
                                        }} />
                                    <label className="form-check-label text-muted d-flex align-items-center gap-1"
                                        title={fn_T('flowFactTip', "persist 'run' — a fact that never expires")}>
                                        <input type="checkbox" className="form-check-input mt-0"
                                            style={{ width: '1.05em', height: '1.05em' }}
                                            data-role="op-event-fact"
                                            checked={d.persist === 'run' || d.target !== undefined}
                                            disabled={d.target !== undefined}
                                            onChange={(e) => fn_dispatch({
                                                type: 'setEvent', name,
                                                changes: { persist: e.target.checked ? 'run' : null },
                                            })} />
                                        {fn_T('flowFact', 'fact')}
                                    </label>
                                    <button type="button" className="btn btn-outline-danger py-0 px-1"
                                        style={{ fontSize: '11px', lineHeight: 1.4 }}
                                        data-role="op-event-del" title={fn_T('flowDeleteTip', 'delete')}
                                        onClick={() => fn_do_modal_confirmation(
                                            fn_T('flowDeleteEventTitle', 'Delete Event'),
                                            fn_T('flowDeleteEventBody', "Delete event '{{name}}'?", { name }),
                                            (p_ok) => { if (p_ok === true) fn_dispatch({ type: 'setEvent', name, changes: null }); },
                                            'YES', 'bg-danger txt-theme-aware')}>✕</button>
                                </div>))}
                            <OpEventAdder onAdd={(n) => fn_dispatch({ type: 'setEvent', name: n, changes: {} })} />
                        </div>
                        <div data-role="op-phases">
                            <strong className="txt-theme-aware">{fn_T('flowPhases', 'Phases')}</strong>
                            {c_phases.map((ph, i) => (
                                <div key={'oph' + i} data-role="op-phase-row"
                                    className="d-flex align-items-center gap-1 mb-1">
                                    <span className="txt-theme-aware css_op_label" title={ph.id}>
                                        {ph.id}</span>
                                    <select className={c_selectClsOp} data-role="op-phase-enter"
                                        title={fn_T('flowPhaseEnterOnTip', 'first sighting of this event makes the phase current')}
                                        value={ph.enter_on ?? ''}
                                        onChange={(e) => fn_dispatch({
                                            type: 'setPhase', id: ph.id,
                                            phase: { ...ph, enter_on: e.target.value === '' ? undefined : e.target.value },
                                        })}>
                                        <option value="">enter_on…</option>
                                        {c_evNames.map((n) => <option key={'phe' + n} value={n}>{n}</option>)}
                                    </select>
                                    <span className="text-muted">{(ph.missions ?? []).join(', ')}</span>
                                    <button type="button" className="btn btn-outline-danger py-0 px-1"
                                        style={{ fontSize: '11px', lineHeight: 1.4 }}
                                        data-role="op-phase-del" title={fn_T('flowDeleteTip', 'delete')}
                                        onClick={() => fn_do_modal_confirmation(
                                            fn_T('flowDeletePhaseTitle', 'Delete Phase'),
                                            fn_T('flowDeletePhaseBody', "Delete phase '{{name}}'?", { name: ph.id }),
                                            (p_ok) => { if (p_ok === true) fn_dispatch({ type: 'setPhase', id: ph.id, phase: null }); },
                                            'YES', 'bg-danger txt-theme-aware')}>✕</button>
                                </div>))}
                            <OpPhaseAdder onAdd={(n) => fn_dispatch({
                                type: 'setPhase', phase: { id: n, missions: [] },
                            })} />
                        </div>
                        <div data-role="op-end">
                            <strong className="txt-theme-aware">{fn_T('flowEndRule', 'End rule')}</strong>
                            {c_end === undefined || c_end === null ? (
                                <div>
                                    <button type="button" className="btn btn-outline-primary btn-sm"
                                        data-role="op-end-add"
                                        onClick={() => fn_dispatch({
                                            type: 'setEnd',
                                            end: { on: c_evNames[0] ?? 'op.complete', then: {} },
                                        })}>+ {fn_T('flowEndRule', 'End rule')}</button>
                                </div>
                            ) : (
                                <React.Fragment>
                                    <div className="d-flex align-items-center gap-1 mb-1">
                                        <span className="text-muted">on:</span>
                                        <input type="text" className={c_inputCls + ' css_op_field_wide'}
                                            key={'oeo' + JSON.stringify(c_end.on)}
                                            data-role="op-end-on"
                                            title={fn_T('flowEndOnTip', 'the operation ends when one of these events is first seen (comma-separated)')}
                                            defaultValue={Array.isArray(c_end.on) ? c_end.on.join(', ') : c_end.on}
                                            onBlur={(e) => {
                                                const v = e.target.value.split(',').map((s) => s.trim()).filter((s) => s !== '');
                                                if (v.length === 0) return;
                                                fn_dispatch({
                                                    type: 'setEnd',
                                                    end: { ...c_end, on: v.length === 1 ? v[0] : v },
                                                });
                                            }} />
                                        {(Array.isArray(c_end.on) ? c_end.on : [c_end.on]).map((ev) => (
                                            <span key={'oed' + ev} data-port-id={fn_flowPortEnd(ev)}
                                                className="badge bg-dark border border-secondary"
                                                title={`end.on ← ${ev}`}>◂ {ev}</span>))}
                                        <button type="button" className="btn btn-outline-danger py-0 px-1"
                                            style={{ fontSize: '11px', lineHeight: 1.4 }}
                                            data-role="op-end-del" title={fn_T('flowDeleteTip', 'delete')}
                                            onClick={() => fn_do_modal_confirmation(
                                                fn_T('flowDeleteEndTitle', 'Delete End Rule'),
                                                fn_T('flowDeleteEndBody', 'Delete the operation end rule?'),
                                                (p_ok) => { if (p_ok === true) fn_dispatch({ type: 'setEnd', end: null }); },
                                                'YES', 'bg-danger txt-theme-aware')}>✕</button>
                                    </div>
                                    <div className="d-flex flex-wrap align-items-center gap-1">
                                        <span className="text-muted">then:</span>
                                        {c_roleNames.map((r) => (
                                            <span key={'oer' + r} className="d-inline-flex align-items-center gap-1">
                                                <span className="text-muted css_op_label"
                                                    title={r}>{r}:</span>
                                                <select className={c_selectClsOp} data-role={'op-end-then-' + r}
                                                    value={c_end.then?.[r] ?? ''}
                                                    onChange={(e) => {
                                                        const c_then = { ...(c_end.then ?? {}) };
                                                        if (e.target.value === '') delete c_then[r];
                                                        else c_then[r] = e.target.value;
                                                        fn_dispatch({ type: 'setEnd', end: { ...c_end, then: c_then } });
                                                    }}>
                                                    <option value="">—</option>
                                                    <option value="rtl">rtl</option>
                                                    <option value="land">land</option>
                                                    <option value="hold">hold</option>
                                                </select>
                                            </span>))}
                                    </div>
                                </React.Fragment>)}
                        </div>
                        <div data-role="op-handlers">
                            <strong className="txt-theme-aware">{fn_T('flowHandlers', 'Handlers')}</strong>
                            {['comm_lost', 'battery_low', 'geofence', 'peer_lost'].map((k) => {
                                const c_opts = k === 'peer_lost'
                                    ? ['continue', 'hold_gates', 'rtl', 'land']
                                    : ['continue', 'rtl', 'land'];
                                return (
                                    <div key={'oh' + k} className="d-flex align-items-center gap-1 mb-1">
                                        <span className="text-muted css_op_label">
                                            {fn_T('flowHandler_' + k, k)}:</span>
                                        <select className={c_selectClsOp} data-role={'op-handler-' + k}
                                            value={c_handlers[k] ?? ''}
                                            onChange={(e) => fn_dispatch({
                                                type: 'setHandler', key: k,
                                                action: e.target.value === '' ? null : e.target.value,
                                            })}>
                                            <option value="">—</option>
                                            {c_opts.map((v) => <option key={'oho' + v} value={v}>{v}</option>)}
                                        </select>
                                    </div>);
                            })}
                        </div>
                    </fieldset>)}
            </div>
        );
    };

    /* ---------------- main render ---------------- */

    const c_runLabel = (c_activeRun !== null && typeof c_activeRun.operation_name === 'string'
        && c_activeRun.operation_name !== '')
        ? c_activeRun.operation_name : (c_activeRun?.run_id ?? '').slice(0, 8);

    // shared bits of the run offer: the fetch button + the status line
    const c_loadBtn = (
        <button type="button" className="btn btn-sm btn-outline-info py-0 px-1"
            data-role="flow-load-run"
            disabled={m_runLoadMsg === 'loading'}
            onClick={fn_loadRunPlan}>
            {m_runLoadMsg === 'loading'
                ? fn_T('flowRunLoading', 'loading…')
                : fn_T('flowLoadRunPlan', 'load its plan')}</button>
    );
    const c_loadMsg = (m_runLoadMsg === 'missing')
        ? <span className="text-warning" data-role="flow-run-missing">
            {fn_T('flowRunMissing', 'plan for op_hash {{hash}} not archived',
                { hash: fn_shortHash(c_runHash) })}</span>
        : (m_runLoadMsg === 'offline')
            ? <span className="text-warning" data-role="flow-run-offline">
                {fn_T('flowRunOffline', 'offline — cannot reach the archive')}</span>
            : (m_runLoadMsg === 'noreply')
                ? <span className="text-warning" data-role="flow-run-noreply">
                    {fn_T('flowRunNoReply', 'no reply from the archive — try again')}</span>
                : null;

    if (c_op === null || c_layout === null) {
        return (
            <div className="text-muted css_margin_top_small" data-role="flow-view">
                {c_runOffer === true ? (
                    <span data-role="flow-run-offer">
                        {fn_T('flowRunActive', 'Run {{op}} is active', { op: c_runLabel })}{' — '}
                        {c_loadBtn}{' '}{c_loadMsg}
                    </span>
                ) : (
                    fn_T('flowNoOp', 'no operation loaded — load or import one on the Map tab')
                )}
            </div>
        );
    }

    // li stays the layout's own lane index — fn_renderBlock keys ports by it
    const c_lanes = c_layout.lanes
        .map((lane, li) => ({ lane, li }))
        .filter((e) => m_hiddenRoles.has(e.lane.role) !== true);
    const c_hiddenRoles = c_layout.lanes.map((l) => l.role).filter((r) => m_hiddenRoles.has(r));
    const c_colCount = c_lanes.length + m_scratchLanes.length;
    const c_chains = fn_causeChains(c_op, c_layout);
    const c_gridCols = Array(c_colCount).fill('minmax(17rem, 1fr)').join(' ');
    const c_lanesMinW = `calc(${c_colCount} * 17rem + ${Math.max(0, c_colCount - 1)} * 8px)`;

    return (
        <div className="css_margin_top_small" data-role="flow-view">
            <div className="d-flex align-items-center gap-1 mb-1" data-role="flow-toolbar">
                <input type="text" className={c_inputCls} style={{ width: '220px' }}
                    data-role="flow-search"
                    placeholder={fn_T('flowSearch', 'search missions / events')}
                    title={fn_T('flowSearchTip', 'filter missions and events')}
                    value={m_search}
                    onChange={(e) => setSearch(e.target.value)} />
                {/* MP-0139 — all-lane fold toggles for a crowded op */}
                <button type="button" className="btn btn-outline-secondary btn-sm py-0 px-1"
                    data-role="flow-collapse-all"
                    title={fn_T('flowCollapseAllTip', 'fold every lane and phase row')}
                    onClick={() => {
                        setCollRoles(new Set(c_layout.lanes.map((l) => l.role)));
                        setCollPhases(new Set(c_layout.rows.map((r) => r.phase ?? '')));
                    }}>
                    {fn_T('flowCollapseAll', 'collapse all')}</button>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0 px-1"
                    data-role="flow-expand-all"
                    title={fn_T('flowExpandAllTip', 'open every lane and phase row')}
                    onClick={() => { setCollRoles(new Set()); setCollPhases(new Set()); }}>
                    {fn_T('flowExpandAll', 'expand all')}</button>
                <button type="button" className="btn btn-outline-warning btn-sm py-0 px-1"
                    data-role="flow-add-role" disabled={c_readOnly}
                    title={fn_T('flowAddRoleTip', 'declare a new role in the operation')}
                    onClick={fn_addRole}>
                    {fn_T('flowAddRole', '+ role')}</button>
                {c_hiddenRoles.map((r) => (
                    <button key={'hr' + r} type="button" className="btn btn-outline-info btn-sm py-0 px-1"
                        data-role="lane-restore" data-lane-role={r}
                        title={fn_T('flowLaneRestoreTip', 'show this role\'s lane again — it stayed in the operation')}
                        onClick={() => fn_setRoleHidden(r, false)}>
                        + {r}</button>))}
                {/* MP-0250 — declared places as '@name' badges + the
                 *  'build with AI' link / copyable starter prompt */}
                {fn_placeBadges(c_op, 'flow')}
                {fn_aiHelp('flow', m_promptCopied, setPromptCopied)}
                {c_overlay !== null && (
                    <span className="text-muted" data-role="flow-run-overlay"
                        title={fn_T('flowOverlayTip', 'painted with the observed run')}>
                        {c_replayBound === true
                            ? fn_T('flowOverlayReplay', 'replay @ cursor')
                            : fn_T('flowOverlayLive', 'live run')}</span>)}
            </div>
            {c_overlay !== null && (
                <style>{'@keyframes deFlowPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.45; } }'}</style>)}

            {/* SG-03 — the read-only running-plan banner */}
            {c_view !== null && (
                <div className="alert alert-secondary d-flex align-items-center gap-2 py-1 px-2 mb-1"
                    data-role="flow-runview">
                    <span className="badge bg-info text-dark">{fn_T('flowRunViewBadge', 'read-only')}</span>
                    <span className="txt-theme-aware">
                        {fn_T('flowRunView', 'running plan · op_hash {{hash}} · run {{run}}',
                            { hash: fn_shortHash(c_view.op_hash), run: c_view.run.slice(0, 8) })}
                    </span>
                    <button type="button" className="btn btn-sm btn-outline-secondary py-0 px-1 ms-auto"
                        data-role="flow-runview-exit"
                        title={fn_T('flowRunViewExitTip', 'restore the previous workspace document')}
                        onClick={() => js_opStore.fn_dispatch({ type: 'exitRunView' })}>
                        {fn_T('flowRunViewExit', 'exit')}</button>
                </div>)}
            {/* a live run whose plan differs from what the workspace shows */}
            {c_runOffer === true && c_op !== null && (
                <div className="alert alert-warning d-flex align-items-center gap-2 py-1 px-2 mb-1"
                    data-role="flow-run-mismatch">
                    <span className="txt-theme-aware">
                        {fn_T('flowRunMismatch', 'Run {{op}} is active (op_hash {{hash}}) — the workspace holds a different plan',
                            { op: c_runLabel, hash: fn_shortHash(c_runHash) })}
                    </span>
                    {c_loadBtn}{' '}{c_loadMsg}
                </div>)}

            {m_diag.length > 0 && (
                <div className="text-danger mb-1" style={{ fontSize: '12px' }} data-role="flow-diag">
                    {fn_T('flowEditFailed', 'edit refused')}: {m_diag.map((d) => (d.path !== '' ? d.path + ' — ' : '') + d.message).join('; ')}
                </div>)}

            <div className="d-flex" data-role="flow-body">
                <div className="flex-grow-1 css_flow_main" data-role="flow-main">
                {/* op panel + lanes share the overlay's coordinate space so
                    arrows can dock on the end rule's ports */}
                <div ref={m_gridRef} className="position-relative" data-role="flow-lanes">
                    {fn_renderOpPanel()}
                    {c_chains.length > 0 && (
                        <div className="mb-2" data-role="flow-chains" style={{ fontSize: '13px' }}>
                            <div className="text-muted" style={{ fontSize: '12px' }}>
                                {fn_T('flowChainsTitle', 'How this operation reacts')}</div>
                            {c_chains.map((ch) => (
                                <div key={'ch' + ch.key} data-role="flow-chain" data-mission={ch.mission}
                                    className="d-flex flex-wrap align-items-center gap-1 mt-1">
                                    {ch.nodes.map((n, i) => (
                                        <React.Fragment key={'chn' + i}>
                                            {i > 0 && <span className="text-muted">→</span>}
                                            {n.kind === 'mission'
                                                ? (<button type="button" className="btn btn-outline-info btn-sm py-0"
                                                    style={{ fontSize: '13px' }}
                                                    onClick={() => fn_select({ role: ch.role, mission: ch.mission })}>
                                                    {n.label}</button>)
                                                : (<span className={'border rounded px-2 '
                                                    + (n.kind === 'event' ? 'border-success text-success' : 'border-secondary txt-theme-aware')}>
                                                    {n.label}</span>)}
                                        </React.Fragment>))}
                                </div>))}
                        </div>)}
                    <div className="css_flow_xscroll" data-role="flow-xscroll"
                        onScroll={() => m_measureRef.current?.()}>
                    <div className="css_flow_grid" data-role="flow-grid"
                        style={{ gridTemplateColumns: c_gridCols, minWidth: c_lanesMinW }}>
                        {c_lanes.map(({ lane }) => (
                            <div key={'lc' + lane.role} data-role="lane-col">{fn_renderLaneHeader(lane, c_hiddenRoles)}</div>))}
                        {m_scratchLanes.map((id) => (
                            <div key={'ls' + id} data-role="lane-col">
                                {fn_renderScratchHeader({ scratchId: id }, c_hiddenRoles)}</div>))}
                        {c_layout.rows.map((row, ri) => (
                            <React.Fragment key={'row' + (row.phase ?? 'unphased')}>
                                <div style={{ gridColumn: '1 / -1' }} data-role="phase-row-head"
                                    data-phase={row.phase ?? ''}
                                    className="border-top border-secondary pt-1 d-flex align-items-center gap-1"
                                    onDragOver={(e) => {
                                        if (e.dataTransfer.types.includes(C_DRAG_MISSION)) e.preventDefault();
                                    }}
                                    onDrop={(e) => fn_onRowDrop(e, row.phase)}>
                                    <button type="button" className="btn btn-link btn-sm p-0 txt-theme-aware"
                                        data-role="phase-collapse"
                                        onClick={() => fn_toggleSet(m_collPhases, row.phase ?? '', setCollPhases)}>
                                        {row.collapsed ? '▸' : '▾'}
                                    </button>
                                    <span className="badge bg-dark border border-secondary">
                                        {row.phase ?? fn_T('flowUnphased', '(unphased)')}</span>
                                    {row.enter_on !== undefined && (
                                        <span data-port-id={fn_flowPortPhase(row.phase ?? '', row.enter_on)}
                                            className="badge bg-dark border border-secondary text-muted"
                                            title={`enter_on ← ${row.enter_on}`}>◂ {row.enter_on}</span>)}
                                </div>
                                {row.collapsed !== true && c_lanes.map(({ lane, li }) => (
                                    <div key={'cell' + row.phase + lane.role}
                                        data-role="flow-cell" data-phase={row.phase ?? ''} data-lane={lane.role}
                                        style={{ minHeight: '1.5rem' }}
                                        onDragOver={(e) => {
                                            if (e.dataTransfer.types.includes(C_DRAG_MISSION)) e.preventDefault();
                                        }}
                                        onDrop={(e) => fn_onRowDrop(e, row.phase)}>
                                        {lane.collapsed !== true && lane.cells[ri].blocks.map(
                                            (b, bi) => fn_renderBlock(b, li, ri, bi))}
                                        {lane.collapsed !== true && ri === 0 && (
                                            <div data-role="lane-add">
                                                <button type="button" className="btn btn-outline-primary btn-sm"
                                                    data-role="add-mission"
                                                    disabled={c_readOnly}
                                                    title={fn_T('flowAddMission', '+ mission')}
                                                    onClick={() => {
                                                        setPalette(m_palette === lane.role ? null : lane.role);
                                                        setPaletteName('');
                                                    }}>+ {fn_T('flowAddMission', '+ mission')}</button>
                                                {m_palette === lane.role && (
                                                    <div className="border border-secondary rounded p-1 mt-1"
                                                        data-role="mission-palette">
                                                        <input type="text" className={c_inputCls} style={{ width: '110px' }}
                                                            data-role="palette-name"
                                                            placeholder={fn_T('flowMissionNameTip', 'mission name')}
                                                            title={fn_T('flowMissionNameTip', 'mission name')}
                                                            value={m_paletteName}
                                                            onChange={(e) => setPaletteName(e.target.value)} />
                                                        <button type="button" className="btn btn-outline-primary btn-sm ms-1"
                                                            data-role="palette-sensor"
                                                            title={fn_T('flowPaletteSensor', 'sensor mission (do/gate/emit)')}
                                                            onClick={() => fn_addMission(lane.role, 'sensor',
                                                                Object.keys(c_op.missions?.[lane.role] ?? {}).length === 0)}>
                                                            {fn_T('flowPaletteSensor', 'sensor')}</button>
                                                        {lane.isStatic !== true && (
                                                            <React.Fragment>
                                                                <button type="button" className="btn btn-outline-primary btn-sm ms-1"
                                                                    data-role="palette-flight"
                                                                    title={fn_T('flowPaletteFlight', 'flight mission (nav steps)')}
                                                                    onClick={() => fn_addMission(lane.role, 'flight',
                                                                        Object.keys(c_op.missions?.[lane.role] ?? {}).length === 0)}>
                                                                    {fn_T('flowPaletteFlight', 'flight')}</button>
                                                                {c_hasTemplates === true && (
                                                                    <button type="button" className="btn btn-outline-primary btn-sm ms-1"
                                                                        data-role="palette-template"
                                                                        title={fn_T('flowPaletteTemplate', 'template (generated body)')}
                                                                        onClick={() => fn_addMission(lane.role, 'template',
                                                                            Object.keys(c_op.missions?.[lane.role] ?? {}).length === 0)}>
                                                                        {fn_T('flowPaletteTemplate', 'template')}</button>)}
                                                            </React.Fragment>)}
                                                    </div>)}
                                            </div>)}
                                    </div>))}
                                {row.collapsed !== true && m_scratchLanes.map((id) => (
                                    <div key={'cs' + row.phase + id} data-role="flow-cell-scratch" />))}
                            </React.Fragment>))}
                    </div>
                    </div>

                    {/* one SVG overlay for every arrow (README O3) */}
                    <svg className="position-absolute top-0 start-0 w-100 h-100"
                        style={{ pointerEvents: 'none', overflow: 'visible' }}
                        data-role="flow-arrows">
                        <defs>
                            {Object.entries(C_ARROW_COLOR).map(([k, col]) => (
                                <marker key={'mk' + k} id={'flow-head-' + k}
                                    markerWidth="8" markerHeight="8" refX="7" refY="4"
                                    orient="auto" markerUnits="strokeWidth">
                                    <path d="M0,0 L8,4 L0,8 z" fill={col} />
                                </marker>))}
                            <marker id="flow-head-cycle"
                                markerWidth="8" markerHeight="8" refX="7" refY="4"
                                orient="auto" markerUnits="strokeWidth">
                                <path d="M0,0 L8,4 L0,8 z" fill={C_CYCLE_COLOR} />
                            </marker>
                            <marker id="flow-head-fired"
                                markerWidth="8" markerHeight="8" refX="7" refY="4"
                                orient="auto" markerUnits="strokeWidth">
                                <path d="M0,0 L8,4 L0,8 z" fill={C_FIRED_COLOR} />
                            </marker>
                        </defs>
                        {c_layout.arrows.map((a) => {
                            const p1 = m_geom[a.fromPort];
                            const p2 = m_geom[a.toPort];
                            if (p1 === undefined || p2 === undefined) return null;
                            const c_dx = Math.max(40, Math.abs(p2.x - p1.x) / 2);
                            const c_d = `M ${p1.x} ${p1.y} C ${p1.x + c_dx} ${p1.y}, ${p2.x - c_dx} ${p2.y}, ${p2.x} ${p2.y}`;
                            const c_col = a.inCycle ? C_CYCLE_COLOR : C_ARROW_COLOR[a.liveness];
                            // SG-08 — the static trigger edge's firing count
                            const c_firedKey = (c_overlay !== null) ? fn_arrowEdgeKey(a) : null;
                            const c_fired = (c_firedKey !== null)
                                ? (c_overlay.fired[c_firedKey] ?? 0) : 0;
                            const c_hover = m_hover === null || m_hover === a.event;
                            return (
                                <g key={a.id} data-role="flow-arrow" data-event={a.event}
                                    data-kind={a.toKind}
                                    data-cycle={a.inCycle === true ? 'true' : undefined}
                                    data-fired={c_fired > 0 ? c_fired : undefined}
                                    opacity={c_hover ? 1 : 0.2}>
                                    <path d={c_d} fill="none"
                                        stroke={c_fired > 0 ? C_FIRED_COLOR : c_col}
                                        strokeWidth={a.inCycle ? 2.2
                                            : (c_fired > 0 ? 2.5 : (m_hover === a.event ? 2.5 : 1.4))}
                                        strokeDasharray={a.liveness === 'dead' ? '5 4' : (a.inCycle ? '7 3' : undefined)}
                                        markerEnd={`url(#flow-head-${a.inCycle ? 'cycle' : (c_fired > 0 ? 'fired' : a.liveness)})`} />
                                    {c_fired > 0 && (
                                        <text x={(p1.x + p2.x) / 2} y={(p1.y + p2.y) / 2 - 4}
                                            data-role="flow-arrow-count"
                                            textAnchor="middle" fontSize="10" fill={C_FIRED_COLOR}
                                            style={{ paintOrder: 'stroke', stroke: '#000', strokeWidth: 3 }}>
                                            {`×${c_fired}`}
                                        </text>)}
                                    <path d={c_d} fill="none" stroke="transparent" strokeWidth="10"
                                        style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                                        role="button" tabIndex={0}
                                        onMouseEnter={() => setHover(a.event)}
                                        onMouseLeave={() => setHover(null)}
                                        onClick={() => fn_onArrowClick(a)}
                                        onKeyDown={(e) => { if (e.key === 'Enter') fn_onArrowClick(a); }}>
                                        <title>{`${a.event} → ${a.toLabel}`
                                            + (a.liveness === 'dead' ? ` — ${fn_T('flowDeadTip', 'dead')}` : ` (${a.liveness})`)
                                            + (c_fired > 0 ? ` — ${fn_T('flowFiredTip', 'fired')} ×${c_fired}` : '')
                                            + (a.cycleMsg !== undefined ? ` — ${a.cycleMsg}` : '')}</title>
                                    </path>
                                </g>
                            );
                        })}
                    </svg>

                    {/* the drag-to-wire popup */}
                    {m_wire !== null && (
                        <div className="position-absolute border border-info rounded p-2 bg-dark"
                            data-role="wire-popup"
                            style={{ left: m_wire.x, top: m_wire.y, zIndex: 20, fontSize: '12px', minWidth: '220px' }}>
                            <div className="mb-1 txt-theme-aware">
                                {fn_T('flowWireTitle', "wire '{{event}}' → {{role}}.{{mission}}", {
                                    event: m_wire.event, role: m_wire.toRole, mission: m_wire.toMission,
                                })}
                            </div>
                            <button type="button" className="btn btn-outline-info btn-sm me-1"
                                data-role="wire-trigger"
                                title={fn_T('flowWireTrigger', 'trigger on it')}
                                onClick={fn_wireTrigger}>{fn_T('flowWireTrigger', 'trigger on it')}</button>
                            <div className="d-flex align-items-center gap-1 mt-1">
                                <input type="number" className={c_inputCls} style={{ width: '64px' }}
                                    data-role="wire-timeout"
                                    title={fn_T('flowWireTimeoutTip', 'gate timeout, seconds (required)')}
                                    value={m_gateTimeout}
                                    onChange={(e) => setGateTimeout(e.target.value)} />
                                <select className={c_selectCls} data-role="wire-on-timeout"
                                    title={fn_T('flowWireOnTimeoutTip', 'what the vehicle does when the gate times out')}
                                    value={m_gateOnTimeout}
                                    onChange={(e) => setGateOnTimeout(e.target.value)}>
                                    {(fn_missionIsSensor(c_op?.missions?.[m_wire.toRole]?.[m_wire.toMission] ?? {})
                                        ? C_GATE_TIMEOUT_SENSOR : C_GATE_TIMEOUT_FLIGHT)
                                        .map((v) => <option key={'wto' + v} value={v}>{v}</option>)}
                                </select>
                                <button type="button" className="btn btn-outline-info btn-sm"
                                    data-role="wire-gate"
                                    title={fn_T('flowWireGate', 'add a gate waiting for it')}
                                    onClick={fn_wireGate}>{fn_T('flowWireGate', '+ gate')}</button>
                            </div>
                            <button type="button" className="btn btn-link btn-sm p-0 mt-1 text-muted"
                                data-role="wire-cancel"
                                onClick={() => setWire(null)}>{fn_T('flowCancel', 'cancel')}</button>
                        </div>)}
                </div>
                </div>

                {/* step-list side panel — a dragged height caps the
                    scrollable body; unset it hugs its content */}
                {m_open !== null && (
                    <div ref={m_sideRef}
                        className="border border-secondary rounded p-1 ms-2 d-flex flex-column"
                        data-role="flow-side" style={{
                            minWidth: '260px', maxWidth: '420px', fontSize: '12px',
                            alignSelf: 'flex-start',
                            ...(m_sideH !== null ? { maxHeight: m_sideH } : {}),
                        }}>
                        <div className="d-flex align-items-center gap-1 mb-1">
                            <strong className="txt-theme-aware">{m_open.role}.{m_open.mission}</strong>
                            <button type="button" className="btn btn-outline-info btn-sm py-0"
                                data-role="side-map"
                                title={fn_T('flowJumpMapTip', 'edit nav positions on the Map tab')}
                                onClick={fn_jumpMap}><i className="bi bi-map" /> {fn_T('tab_map', 'Map')}</button>
                            <button type="button" className="btn btn-outline-secondary btn-sm py-0 ms-auto"
                                data-role="side-close"
                                onClick={() => setOpen(null)}>✕</button>
                        </div>
                        <div data-role="flow-side-body"
                            style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
                        {/* P6-03B — the pattern panel mounts only when the
                         *  shared selection names a step of THIS mission. */}
                        {c_overlay !== null && (
                            <ClssFlowInstances
                                p_node={c_overlay.nodes[`${m_open.role}/${m_open.mission}`] ?? null}
                                p_run={c_runGraph} />)}
                        {(c_state.selection?.role === m_open.role
                            && c_state.selection?.mission === m_open.mission) && (
                            <ClssPatternPanel />)}
                        <ClssFlowSteps role={m_open.role} mission={m_open.mission} op={c_op}
                            p_ro={c_readOnly} />
                        </div>
                        <div className="flow-side-hsplit" data-role="flow-side-hsplit"
                            role="separator" aria-orientation="horizontal"
                            title={fn_T('flowSideHsplitTip', 'drag to resize the steps panel')}
                            onPointerDown={fn_onSideSplitDown} />
                    </div>)}

                {/* SG-08 — runtime nodes with no static match */}
                {c_overlay !== null && c_overlay.divergence.length > 0 && (
                    <div className="border border-warning rounded p-1 ms-2"
                        data-role="flow-divergence"
                        style={{
                            minWidth: '180px', maxWidth: '280px',
                            fontSize: '11px', alignSelf: 'flex-start',
                        }}>
                        <div className="text-warning mb-1" data-role="flow-divergence-head">
                            {fn_T('flowDivergence', 'off-plan · {{count}}',
                                { count: c_overlay.divergence.length })}
                        </div>
                        {c_overlay.divergence.map((d) => (
                            <div key={d.id} data-role="flow-divergence-item"
                                className="d-flex align-items-center gap-1 mb-1"
                                title={d.id}>
                                <span className={C_STATE_BADGE[d.state] ?? 'badge bg-secondary'}
                                    data-role="flow-divergence-state">{d.state}</span>
                                <span className="txt-theme-aware text-truncate">
                                    {d.unit !== '' ? `${d.unit} ` : ''}
                                    {d.label !== '' ? d.label : d.id}
                                </span>
                                <span className="badge bg-dark border border-secondary ms-auto">
                                    {d.kind}</span>
                            </div>))}
                    </div>)}
            </div>

            {/* P6-04 — save the clicked mission as a library template */}
            {m_saveTpl !== null && c_op !== null
                && c_op.missions?.[m_saveTpl.role]?.[m_saveTpl.mission] !== undefined && (
                <ClssSaveTemplateDialog
                    p_kind="mission"
                    p_body={c_op.missions[m_saveTpl.role][m_saveTpl.mission]}
                    p_role={m_saveTpl.role}
                    p_vehicle={c_op.roles?.[m_saveTpl.role]?.vehicle}
                    p_events={fn_missionEventDecls(
                        c_op.missions[m_saveTpl.role][m_saveTpl.mission], c_op.events)}
                    p_onClose={() => setSaveTpl(null)}
                    p_onSaved={() => setSaveTpl(null)} />)}

            {/* MP-0352 — the trigger `when` builder */}
            {m_whenEdit !== null && c_op !== null && (
                <ClssConditionDialog
                    p_event={m_whenEdit.event}
                    p_mission={m_whenEdit.mission}
                    p_value={m_whenEdit.value}
                    p_fields={fn_whenFields(c_op, m_whenEdit.event)}
                    p_onSave={(p_value) => {
                        fn_dispatch({
                            type: 'updateMission', role: m_whenEdit.role, id: m_whenEdit.mission,
                            changes: { when: p_value ?? null },
                        });
                        setWhenEdit(null);
                    }}
                    p_onClose={() => setWhenEdit(null)} />)}
        </div>
    );
    }
}

/** small named-input + button pair (declare event / add phase). */
class OpEventAdder extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_name: '' };
    }

    render() {
        const { m_name } = this.state;
        return (
            <div className="d-flex align-items-center gap-1">
                <input type="text" className={c_inputCls} style={{ width: '130px' }}
                    data-role="op-event-new-name"
                    placeholder="new.event"
                    title={fn_T('flowEventDeclareTip', 'declare an event (dotted name)')}
                    value={m_name}
                    onChange={(e) => this.setState({ m_name: e.target.value })} />
                <button type="button" className="btn btn-outline-primary btn-sm"
                    data-role="op-event-add" disabled={m_name.trim() === ''}
                    onClick={() => { this.props.onAdd(m_name.trim().toLowerCase()); this.setState({ m_name: '' }); }}>
                    {fn_T('flowAdd', 'add')}</button>
            </div>
        );
    }
}

class OpPhaseAdder extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_name: '' };
    }

    render() {
        const { m_name } = this.state;
        return (
            <div className="d-flex align-items-center gap-1">
                <input type="text" className={c_inputCls} style={{ width: '110px' }}
                    data-role="op-phase-new-name"
                    placeholder={fn_T('flowAddPhase', 'add phase')}
                    value={m_name}
                    onChange={(e) => this.setState({ m_name: e.target.value })} />
                <button type="button" className="btn btn-outline-primary btn-sm"
                    data-role="op-phase-add" disabled={m_name.trim() === ''}
                    onClick={() => { this.props.onAdd(m_name.trim().toLowerCase()); this.setState({ m_name: '' }); }}>
                    {fn_T('flowAdd', 'add')}</button>
            </div>
        );
    }
}

/**
 * TASK-SG-08 — the per-unit instance list of a static mission node
 * (overlay): one row per runtime activation (unit · #act · state ·
 * span), expanding to the dynamic nodes it opened — step children are
 * the run nodes id'd '<instance>/<step>'.
 */
class ClssFlowInstances extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_exp: new Set() };
    }

    fn_toggle(p_id) {
        this.setState((prev) => {
            const c_next = new Set(prev.m_exp);
            if (c_next.has(p_id)) c_next.delete(p_id);
            else c_next.add(p_id);
            return { m_exp: c_next };
        });
    }

    render() {
        const me = this;
        const p_props = this.props;
        const { m_exp } = this.state;
        const c_node = p_props.p_node;
        const c_run = p_props.p_run;
        if (c_node === null || c_node === undefined || c_node.reached !== true
            || c_run === null || c_run === undefined) return null;

    const fn_span = (p_n) => {
        if (p_n.t_close === null || p_n.t_close === undefined) return '…';
        const c_ms = p_n.t_close - p_n.t_open;
        return `${Math.round(c_ms / 100) / 10}s`;
    };

    return (
        <div className="border border-secondary rounded p-1 mb-1"
            data-role="flow-instances" style={{ fontSize: '11px' }}>
            <div className="text-muted mb-1" data-role="flow-instances-head">
                {fn_T('flowInstances', 'instances ({{count}})',
                    { count: c_node.instances.length })}
                {' — '}{fn_countsText(c_node.counts)}
            </div>
            {c_node.instances.map((id) => {
                const n = c_run.nodes[id];
                if (n === undefined || n === null) return null;
                const c_kids = Object.keys(c_run.nodes)
                    .filter((k) => k.startsWith(`${id}/`)).sort();
                const c_open = m_exp.has(id);
                return (
                    <div key={id} data-role="flow-inst" data-inst={id} className="mb-1">
                        <div className="d-flex align-items-center gap-1"
                            data-role="flow-inst-row" role="button" tabIndex={0}
                            title={id}
                            onClick={() => me.fn_toggle(id)}
                            onKeyDown={(e) => { if (e.key === 'Enter') me.fn_toggle(id); }}>
                            <span className="text-muted">
                                {c_kids.length > 0 ? (c_open ? '▾' : '▸') : '·'}</span>
                            <span className="txt-theme-aware">
                                {n.unit}{n.act !== undefined ? `#${n.act}` : ''}</span>
                            <span className={C_STATE_BADGE[n.state] ?? 'badge bg-secondary'}
                                data-role="flow-inst-state">{n.state}</span>
                            <span className="text-muted">{fn_span(n)}</span>
                        </div>
                        {c_open === true && (
                            <div className="ms-3 border-start border-secondary ps-1"
                                data-role="flow-inst-kids">
                                {c_kids.map((k) => {
                                    const kn = c_run.nodes[k];
                                    if (kn === undefined || kn === null) return null;
                                    return (
                                        <div key={k} data-role="flow-inst-kid"
                                            className="d-flex align-items-center gap-1"
                                            title={k}>
                                            <span className={C_STATE_BADGE[kn.state] ?? 'badge bg-secondary'}
                                                data-role="flow-inst-kid-state">{kn.state}</span>
                                            <span className="txt-theme-aware text-truncate">
                                                {kn.step ?? kn.event ?? kn.label ?? k}</span>
                                        </div>);
                                })}
                                {c_kids.length === 0 && (
                                    <span className="text-muted">—</span>)}
                            </div>)}
                    </div>);
            })}
        </div>
        );
    }
}

/**
 * The step-list editor of the side panel: sensor missions reuse the
 * SU-05 editor 1:1; flight missions get a compact list (nav positions
 * live on the Map tab) with reorder/delete through store actions;
 * templates show their gen/allocate summary.
 */
class ClssFlowSteps extends React.Component {
    render() {
        const p_props = this.props;
        const c_mis = p_props.op?.missions?.[p_props.role]?.[p_props.mission];
        if (c_mis === null || c_mis === undefined) return null;

        if (c_mis.gen !== undefined) {
            return (
                <div data-role="flow-steps-template">
                    <div className="text-muted">{fn_T('flowTplGen', 'template — gen')} <span className="txt-theme-aware">{c_mis.gen.type}</span></div>
                    <pre className="text-muted mb-1" style={{ fontSize: '11px' }}>{JSON.stringify(c_mis.gen.params ?? {}, null, 1)}</pre>
                    {c_mis.allocate !== undefined && (
                        <div className="text-muted">{fn_T('flowTplAlloc', 'allocate:')} {c_mis.allocate.split} ×{c_mis.allocate.max_n}</div>)}
                </div>
            );
        }

        const c_sensor = fn_missionIsSensor(c_mis);
        if (c_sensor === true) {
            const c_targets = Object.keys(p_props.op.missions?.[p_props.role] ?? {});
            const c_registry = fn_roleRegistry(p_props.role);
            return (
                <ClssSensorMissionEditor
                    p_role={p_props.role}
                    p_missionId={p_props.mission}
                    p_registry={c_registry}
                    p_targets={c_targets} />
            );
        }

        const c_steps = Array.isArray(c_mis.steps) ? c_mis.steps : [];
        return (
            <div data-role="flow-steps">
                {c_steps.map((s, i) => (
                    <div key={'fs' + i + (s?.id ?? '')} data-role="flow-step"
                        className="d-flex flex-wrap align-items-center gap-1 mb-1 border-start border-secondary ps-1"
                        role="button" tabIndex={0}
                        onClick={(e) => {
                            // P6-03B — a row click shares the step selection
                            // (pattern steps open their panel); buttons excluded.
                            if (e.target.closest('button') !== null || s?.id === undefined) return;
                            js_opStore.fn_dispatch({
                                type: 'select',
                                selection: { role: p_props.role, mission: p_props.mission, step: s.id },
                            });
                        }}
                        onKeyDown={(e) => {
                            if (e.key !== 'Enter' || s?.id === undefined) return;
                            js_opStore.fn_dispatch({
                                type: 'select',
                                selection: { role: p_props.role, mission: p_props.mission, step: s.id },
                            });
                        }}>
                    <span className="text-muted">{i + 1}.</span>
                    <span className="txt-theme-aware">{s?.id ?? '?'}</span>
                    <span className="text-muted" title={JSON.stringify(s)}>{fn_stepSummary(s)}</span>
                    {fn_stepPlaceControl(p_props.op, s, (p_patch) => js_operation.fn_dispatchEdit({
                        type: 'updateStep', role: p_props.role, mission: p_props.mission,
                        index: i, patch: p_patch,
                    }), p_props.p_ro)}
                    <span className="ms-auto" />
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="step-up" disabled={i === 0 || p_props.p_ro === true}
                        onClick={() => js_operation.fn_moveStep(p_props.role, p_props.mission, i, -1)}>↑</button>
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="step-down" disabled={i === c_steps.length - 1 || p_props.p_ro === true}
                        onClick={() => js_operation.fn_moveStep(p_props.role, p_props.mission, i, 1)}>↓</button>
                    <button type="button" className="btn btn-outline-danger btn-sm py-0"
                        data-role="step-del" disabled={p_props.p_ro === true}
                        onClick={() => fn_do_modal_confirmation(
                            fn_T('flowDeleteStepTitle', 'Delete Step'),
                            fn_T('flowDeleteStepBody', "Delete step '{{id}}' from mission '{{mission}}'?",
                                { id: s?.id ?? String(i + 1), mission: p_props.mission }),
                            (p_ok) => { if (p_ok === true) js_operation.fn_removeStep(p_props.role, p_props.mission, i); },
                            'YES', 'bg-danger txt-theme-aware')}>✕</button>
                </div>))}
            <div className="text-muted" data-role="flow-steps-note">
                {fn_T('flowJumpMapTip', 'edit nav positions on the Map tab')}
            </div>
            <ClssFlowActions role={p_props.role} mission={p_props.mission} p_ro={p_props.p_ro} />
            </div>
        );
    }
}

/** the capability registry of the role's first bound unit, else the stub. */
function fn_roleRegistry(p_role) {
    const c_bound = (js_opDeploy.fn_binding() ?? {})[p_role] ?? [];
    const c_unit = c_bound.length > 0
        ? js_session.fn_getAndruavUnitList()?.fn_getUnit?.(c_bound[0]) : null;
    const c_caps = c_unit?.m_Capabilities;
    return (c_caps === null || c_caps === undefined)
        ? fn_registryFromStub() : fn_registryFromUnitCaps(c_caps, c_unit.m_unitName);
}

/**
 * MP-0375 — the mission's actions[] rows on nav steps: a status against the
 * role's registry, and the selected row's parameters. Moved from the classic
 * panel's action inspector.
 */
class ClssFlowActions extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_sel: null };   // 'stepIdx/actionIdx'
    }

    render() {
        const me = this;
        const p_props = this.props;
        const { m_sel } = this.state;
        const c_t = (k, o) => i18n.t(k, { ns: 'capForm', ...o });
        const c_rows = js_operation.fn_actionList(p_props.role)
            .filter((r) => r.mission === p_props.mission);
        if (c_rows.length === 0) return null;
        const c_reg = fn_roleRegistry(p_props.role);
        const c_selRow = c_rows.find((r) => `${r.stepIdx}/${r.actionIdx}` === m_sel) ?? null;
        return (
        <div className="mt-1" data-role="action-inspector">
            <strong className="txt-theme-aware">{c_t('actions')}</strong>
            <span className="text-muted ms-1" data-role="registry-source">
                {c_t('validatedAgainst', {
                    what: c_reg.source === 'unit' ? (c_reg.unit ?? 'unit') : c_t('stubLabel'),
                })}</span>
            {c_rows.map((row) => {
                const c_key = `${row.stepIdx}/${row.actionIdx}`;
                const c_act = c_reg.action(row.do);
                let v_status = <span className="badge bg-success" data-role="status" title={c_t('actionOk')}>✓</span>;
                if (c_act === undefined) {
                    v_status = <span className="badge bg-secondary" data-role="status" title={c_t('notOnUnit')}>⊘</span>;
                } else if (c_reg.source === 'unit' && c_act.src !== 'bridge'
                    && fn_checkParams(c_act, row.with).errors.length > 0) {
                    v_status = <span className="badge bg-danger" data-role="status" title={c_t('actionError')}>✕</span>;
                }
                return (
                    <div key={'fa' + c_key} data-role="action-row" data-action={row.do}
                        className="d-flex flex-wrap align-items-center gap-1 mt-1">
                        {v_status}
                        <button type="button" className="btn btn-link btn-sm p-0 align-baseline txt-theme-aware"
                            data-role="action-select" title={c_t('selectToEdit')}
                            onClick={() => me.setState({ m_sel: m_sel === c_key ? null : c_key })}>
                            {`${row.step} › ${row.do}`}</button>
                        <span className="text-muted">{`on:${row.on}`}</span>
                    </div>
                );
            })}
            {c_selRow !== null && p_props.p_ro !== true && (
                <div className="border-start border-info ps-2 mt-1" data-role="action-form">
                    <ClssCapParamForm
                        p_action={c_reg.action(c_selRow.do) ?? {}}
                        p_value={c_selRow.with}
                        p_onChange={(w) => js_operation.fn_updateActionWith(p_props.role,
                            c_selRow.mission, c_selRow.stepIdx, c_selRow.actionIdx, w)} />
                </div>)}
        </div>
        );
    }
}

export default ClssFlowView;
