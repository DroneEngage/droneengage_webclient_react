/**
 * TASK-CS-03 — ClssCollabDiagram: the animated collaboration diagram.
 *
 * Draws a CS-01 CollabGraph as a UML-style communication diagram —
 * actors on a fixed ring (role actors on the inner circle in order of
 * first appearance, synthetic externals on the rim) and numbered curved
 * arrows forming in time order as p_cursor advances:
 *
 *   props
 *     p_graph        CollabGraph (de.collab/1)
 *     p_times        { message id -> t_ms | null } — predicted times in
 *                    plan mode (fn_predictTimeline marks keyed on the
 *                    message's opgraph refs), observed times in live
 *     p_cursor       ms — arrows with t <= cursor are 'formed'
 *     p_showFuture   plan: ghost the not-yet-formed arrows; live: hide
 *                    them entirely (no arrow/badge/comet after cursor)
 *     p_selected     selected message id (glow)
 *     fn_onSelect    (id | null) on arrow click
 *     p_actorSel     focused actor id — its incident arrows stay lit,
 *                    every other arrow fades; click again clears
 *     fn_onActorSelect (id | null) on actor click
 *     p_flags        optional Map<id -> 'warn'|'dead'> — a finding badge
 *                    ('!') drawn on the arrow's number badge (CS-04)
 *     p_unitsByRole  optional {role -> [unitId]} — run mode chips
 *     p_firedBy      optional Map<id -> unitId> — the unit a formed
 *                    arrow fired from; its chip stays lit
 *     p_deltas       optional Map<id -> ms> — run-vs-plan offset badge
 *                    ('+19s' late / '-5s' early; >60 s late warns)
 *     p_static       CS-06 — embed a light-theme <style> inside the
 *                    <svg> so a serialized snapshot/export stands
 *                    alone; suppresses the export chip and the comet
 *     p_export       CS-06 — download basename ('collab' default);
 *                    false hides the svg/mermaid export chip
 *     p_t0           fleet ms (optional): the run origin — the .mmd
 *                    export's '+Ns' labels are measured from it
 *
 *   message data-state
 *     formed   t <= cursor — solid arrow
 *     forming  the freshest formed message — comet + receiver pulse
 *     future   t > cursor — ghosted (plan) or absent (live)
 *     unknown  null time / unreported sender — grey dashed, no comet
 *     dead     the event never fires — red dashed
 *
 * Pure render from props — no stores; requestAnimationFrame only drives
 * the comet while a forming message exists. prefers-reduced-motion: no
 * comet, no pulse, arrows appear instantly.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import i18n from '../../../js/i18n.js';
import * as js_helpers from '../../../js/helpers/js_helpers.js';
import { fn_mapMissionColor } from '../../../js/core/mission/workspace/mapProjection';
import {
    COLLAB_ACTOR_OP, COLLAB_ACTOR_OPERATOR, COLLAB_ACTOR_WM,
    COLLAB_ACTOR_UNKNOWN,
} from '../../../js/core/mission/graph/collab';
import { fn_collabMermaid } from '../../../js/core/mission/graph/mermaid';
import '../../../css/planning/jsc_collab_diagram.css';

const C_W = 760;
const C_H = 470;
const C_CX = 380;
const C_CY = 225;
const C_R_IN = 150;        // role actor circle
const C_R_OUT = 185;       // external actor rim
const C_ACTOR_R = 15;      // 30 px circle
const C_COMET_MS = 900;    // the comet's travel span (real time)

/** CS-06 — the light-theme rules embedded in a serialized <svg> (the
 *  static export / report snapshot), so the file reads standalone on
 *  a white page. Kept minimal: geometry + inline colours come from
 *  the same render — only the class-based paint is restated here. */
const C_STATIC_CSS = `
.cb-svg{background:#fff}
.cb-actor .cb-dot{fill:#f8f9fa;stroke-width:2}
.cb-actor .cb-stack{fill:#e9ecef;stroke:#adb5bd;stroke-width:1}
.cb-actor[data-dim="1"]{opacity:.4}
.cb-actor[data-focus="1"] .cb-dot{stroke-width:4}
.cb-actor .cb-name{fill:#212529;font-size:11px;font-weight:600}
.cb-actor .cb-sub{fill:#868e96;font-size:9px}
.cb-actor .cb-units rect{fill:#e9ecef;stroke:#adb5bd}
.cb-actor .cb-units text{fill:#495057;font-size:8px}
.cb-actor .cb-units [data-lit="1"] rect{fill:#fff3bf;stroke:#f08c00}
.cb-actor .cb-units [data-lit="1"] text{fill:#e8590c}
.cb-msg .cb-arrow{fill:none;stroke:#495057;stroke-width:1.6}
.cb-msg .cb-glow{stroke:rgba(34,139,230,.35);stroke-width:7}
.cb-msg .cb-badge rect{fill:#fff;stroke:#868e96}
.cb-msg .cb-badge text{fill:#212529;font-size:9px;font-family:monospace}
.cb-flag{fill:#f08c00;font-size:11px;font-weight:700;stroke:none}
.cb-flag-dead{fill:#e03131}
.cb-msg .cb-event{fill:#495057;font-size:9px}
.cb-msg[data-state="future"]{opacity:.3}
.cb-msg[data-state="future"] .cb-arrow{stroke-dasharray:5 4}
.cb-msg[data-state="unknown"] .cb-arrow{stroke:#868e96;stroke-dasharray:4 4}
.cb-msg[data-state="unknown"] .cb-badge rect{stroke:#868e96;stroke-dasharray:3 3}
.cb-msg[data-state="dead"] .cb-arrow{stroke:#e03131;stroke-dasharray:4 4}
.cb-msg[data-state="dead"] .cb-badge rect{stroke:#e03131}
.cb-msg[data-state="forming"] .cb-arrow{stroke-width:2.4}
.cb-msg[data-dim="1"]{opacity:.14}
.cb-msg[data-focus="1"] .cb-event{fill:#212529;font-weight:600}
.cb-msg .cb-hit{display:none}
.cb-delta{fill:#0ca678;font-size:8.5px;stroke:none}
.cb-delta-warn{fill:#e8590c}
.cb-comet,.cb-pulse{display:none}
`;

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** prefers-reduced-motion (jsdom has no matchMedia — default false). */
function fn_reducedMotion() {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** role colour — the mission palette keyed on the role name. */
function fn_actorColor(p_actor) {
    if (p_actor.kind === 'role') return fn_mapMissionColor(p_actor.id, p_actor.id);
    const EXT = {
        [COLLAB_ACTOR_OP]: '#ffd43b', [COLLAB_ACTOR_OPERATOR]: '#ffa94d',
        [COLLAB_ACTOR_WM]: '#63e6be', [COLLAB_ACTOR_UNKNOWN]: '#868e96',
    };
    return EXT[p_actor.id] ?? '#adb5bd';
}

/** the run views' receiver -> source 'response' arrow colour. */
const C_RESPONSE_COLOR = '#40c057';

/** brighten a '#rrggbb' toward white by f in [0,1] — the send-count
 *  heat on repeated arrows. */
function fn_heatColor(p_color, p_f) {
    const m = /^#([0-9a-f]{6})$/i.exec(p_color ?? '');
    if (m === null) return p_color;
    const v = parseInt(m[1], 16);
    const f = Math.max(0, Math.min(1, p_f));
    const ch = (s) => Math.round(s + (255 - s) * f);
    return `rgb(${ch((v >> 16) & 255)},${ch((v >> 8) & 255)},${ch(v & 255)})`;
}

/** '+19s' / '-5s' (m when >= 90 s). */
function fn_deltaText(p_ms) {
    const s = Math.round(p_ms / 1000);
    const sign = s >= 0 ? '+' : '-';
    const a = Math.abs(s);
    return a < 90 ? `${sign}${a}s` : `${sign}${(a / 60).toFixed(1)}m`;
}

function fn_countOf(p_count) {
    if (typeof p_count === 'number') return p_count;
    if (p_count !== null && typeof p_count === 'object') return p_count.max;
    return 1;
}

/* ------------------------------------------------------------------ *
 *  Stroke icons — one <g> per icon hint (30 px actor circle scale)     *
 * ------------------------------------------------------------------ */

function fn_icon(p_icon) {
    const s = { fill: 'none', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' };
    switch (p_icon) {
        case 'camera':
            return (<g {...s}>
                <rect x="-8" y="-5.5" width="16" height="11" rx="2" />
                <circle cx="0" cy="0" r="3" />
                <path d="M-4,-5.5 L-2.5,-8 L2.5,-8 L4,-5.5" />
            </g>);
        case 'sdr':
            return (<g {...s}>
                <circle cx="0" cy="4" r="2" />
                <path d="M0,4 L0,-8" />
                <path d="M-5,-2 A6,6 0 0 1 5,-2" />
                <path d="M-8,-5 A10,10 0 0 1 8,-5" />
            </g>);
        case 'payload':
            return (<g {...s}>
                <rect x="-7" y="-7" width="14" height="14" rx="1.5" />
                <path d="M-7,-1 L7,-1 M0,-7 L0,-1" />
            </g>);
        case 'relay':
            return (<g {...s}>
                <path d="M-8,3 L8,3 M8,3 L4,-1 M8,3 L4,7" />
                <path d="M8,-5 L-8,-5 M-8,-5 L-4,-9 M-8,-5 L-4,-1" />
            </g>);
        case 'operator':
            return (<g {...s}>
                <circle cx="0" cy="-4" r="3.2" />
                <path d="M-7,8 C-7,2 -3,1 0,1 C3,1 7,2 7,8" />
            </g>);
        case 'op':
            return (<g {...s}>
                <path d="M-6,8 L-6,-8" />
                <path d="M-6,-8 L7,-8 L4,-4.5 L7,-1 L-6,-1" />
            </g>);
        case 'world':
            return (<g {...s}>
                <circle cx="0" cy="0" r="8" />
                <path d="M-8,0 L8,0 M0,-8 C-4,-4 -4,4 0,8 C4,4 4,-4 0,-8" />
            </g>);
        case 'module':
            return (<g {...s}>
                <rect x="-6" y="-6" width="12" height="12" rx="1.5" />
                <rect x="-2.5" y="-2.5" width="5" height="5" />
                <path d="M-6,-3 L-9,-3 M-6,3 L-9,3 M6,-3 L9,-3 M6,3 L9,3" />
            </g>);
        case 'unit':
            return (<g {...s}>
                <circle cx="-5" cy="-5" r="2.5" /><circle cx="5" cy="-5" r="2.5" />
                <circle cx="-5" cy="5" r="2.5" /><circle cx="5" cy="5" r="2.5" />
                <path d="M-5,-5 L5,5 M5,-5 L-5,5" />
            </g>);
        case 'unknown':
        default:
            return (<g {...s}>
                <circle cx="0" cy="0" r="8" strokeDasharray="2.5 2.5" />
                <text x="0" y="4" textAnchor="middle" fontSize="10" stroke="none"
                    fill="currentColor">?</text>
            </g>);
    }
}

/* ------------------------------------------------------------------ */

export class ClssCollabDiagram extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_now: 0, m_zoom: 1, m_vcx: null, m_vcy: null };
        this.m_flag_mounted = false;
        this.m_raf = 0;
        this.m_svg = null;
        this.m_appear = new Map();   // message id -> ms it first formed
        this.m_drag = null;          // {x,y,cx,cy,moved} while panning
        this.fn_tick = this.fn_tick.bind(this);
        this.fn_exportSvg = this.fn_exportSvg.bind(this);
        this.fn_exportMmd = this.fn_exportMmd.bind(this);
        this.fn_zoomBy = this.fn_zoomBy.bind(this);
        this.m_onWheel = (e) => {
            e.preventDefault();
            this.fn_zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, e);
        };
    }

    /**
     * CS-06 — a standalone <svg> string of the diagram, rendered by the
     * same component (no animation, the light-theme <style> embedded).
     * Pass the fully-formed view: p_cursor past every message time.
     * Returns '' when the props carry no graph.
     */
    static fn_staticSvg(p_props) {
        const s = renderToStaticMarkup(
            <ClssCollabDiagram {...p_props} p_static={true} />);
        const i = s.indexOf('<svg');
        const j = s.lastIndexOf('</svg>');
        return (i >= 0 && j > i) ? s.slice(i, j + '</svg>'.length) : '';
    }

    componentDidMount() {
        this.m_flag_mounted = true;
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_raf !== 0) {
            cancelAnimationFrame(this.m_raf);
            this.m_raf = 0;
        }
    }

    fn_tick() {
        this.m_raf = 0;
        if (this.m_flag_mounted !== true) return;
        this.setState({ m_now: performance.now() });
        this.fn_arm();
    }

    fn_arm() {
        if (this.m_raf === 0 && typeof requestAnimationFrame === 'function'
            && !fn_reducedMotion()) {
            this.m_raf = requestAnimationFrame(this.fn_tick);
        }
    }

    /**
     * Actor layout — fixed for the graph: role actors on the inner
     * circle ordered by first message appearance (a stable picture that
     * never jumps while it forms), externals on the rim the same way.
     */
    fn_layout() {
        const g = this.props.p_graph;
        const order = new Map();   // actor id -> first message index
        g.messages.forEach((m, i) => {
            for (const id of [m.from, m.to]) {
                const o = order.get(id);
                if (o === undefined || i < o) order.set(id, i);
            }
        });
        const byOrder = (a, b) =>
            (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)
            || (a.id < b.id ? -1 : 1);
        const roles = g.actors.filter((a) => a.kind === 'role').sort(byOrder);
        const ext = g.actors.filter((a) => a.kind !== 'role').sort(byOrder);
        const pos = new Map();
        // roles spread around the inner circle starting at the top
        roles.forEach((a, i) => {
            const ang = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, roles.length);
            pos.set(a.id, {
                x: C_CX + C_R_IN * Math.cos(ang),
                y: C_CY + C_R_IN * Math.sin(ang),
            });
        });
        // externals on the rim, tucked into the gaps
        ext.forEach((a, i) => {
            const ang = -Math.PI / 2 + Math.PI / Math.max(1, roles.length + 1)
                + (2 * Math.PI * i) / Math.max(1, ext.length);
            pos.set(a.id, {
                x: C_CX + C_R_OUT * Math.cos(ang),
                y: C_CY + C_R_OUT * Math.sin(ang),
            });
        });
        return pos;
    }

    /** message id -> its predicted/observed time (null = not reported). */
    fn_timeOf(p_id) {
        const t = this.props.p_times ?? {};
        return Object.prototype.hasOwnProperty.call(t, p_id) ? t[p_id] : null;
    }

    /** formed | forming | future | unknown | dead — the data-state. */
    fn_stateOf(p_m, p_cursor) {
        if (p_m.dead === true || p_m.liveness === 'dead') return 'dead';
        // sender never reported — grey dashed from '?', no comet
        if (p_m.from === COLLAB_ACTOR_UNKNOWN) return 'unknown';
        const t = this.fn_timeOf(p_m.id);
        if (t === null || t === undefined) return 'unknown';
        if (t > p_cursor) return 'future';
        return 'formed';
    }

    /** the freshest formed message — the one the comet rides. */
    fn_current(p_msgs, p_cursor) {
        let best = null;
        let bt = -1;
        for (const m of p_msgs) {
            const t = this.fn_timeOf(m.id);
            if (t === null || t === undefined || t > p_cursor || m.dead === true) continue;
            if (t > bt) { bt = t; best = m; }
        }
        return best;
    }

    /**
     * A quadratic curve between two actors. `slot` counts the arrows on
     * the DIRECTED pair and every arrow bends to the same relative side
     * of its own chord — the normal reverses with direction, so A->B
     * and B->A land on opposite sides automatically and same-direction
     * arrows fan out.
     */
    fn_curve(p_from, p_to, p_slot, p_endGap = C_ACTOR_R + 3) {
        const mx = (p_from.x + p_to.x) / 2;
        const my = (p_from.y + p_to.y) / 2;
        const dx = p_to.x - p_from.x;
        const dy = p_to.y - p_from.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const bend = -(0.16 + p_slot * 0.10) * Math.min(len, 260);
        const c = { x: mx + nx * bend, y: my + ny * bend };
        // trim the ends to the actor rims
        const trim = (p, q) => {
            const d = Math.hypot(q.x - p.x, q.y - p.y) || 1;
            return { x: p.x + ((q.x - p.x) / d) * (C_ACTOR_R + 3),
                y: p.y + ((q.y - p.y) / d) * (C_ACTOR_R + 3) };
        };
        const a = trim(p_from, c);
        const b = (() => {
            const d = Math.hypot(c.x - p_to.x, c.y - p_to.y) || 1;
            return { x: p_to.x + ((c.x - p_to.x) / d) * p_endGap,
                y: p_to.y + ((c.y - p_to.y) / d) * p_endGap };
        })();
        return { a, b, c };
    }

    /** a self-message loop anchored at a per-message angle. */
    fn_loop(p_at, p_i) {
        const ang = -Math.PI / 4 + p_i * 0.9;
        const x = p_at.x + Math.cos(ang) * (C_ACTOR_R + 2);
        const y = p_at.y + Math.sin(ang) * (C_ACTOR_R + 2);
        const r = 14 + p_i * 3;
        const ex = p_at.x + Math.cos(ang + 0.55) * (C_ACTOR_R + 2);
        const ey = p_at.y + Math.sin(ang + 0.55) * (C_ACTOR_R + 2);
        return `M ${x} ${y} A ${r} ${r} 0 1 1 ${ex} ${ey}`;
    }

    /** quadratic Bézier point at u in [0,1] — the comet's path. */
    fn_bezier(p_c, p_u) {
        const u = Math.max(0, Math.min(1, p_u));
        const a = 1 - u;
        return {
            x: a * a * p_c.a.x + 2 * a * u * p_c.c.x + u * u * p_c.b.x,
            y: a * a * p_c.a.y + 2 * a * u * p_c.c.y + u * u * p_c.b.y,
        };
    }

    fn_tooltip(p_m) {
        const parts = [
            p_m.event !== undefined ? p_m.event : p_m.label,
            (p_m.count ?? 1) > 1 ? `x${p_m.count} sends` : '',
            p_m.timeout !== undefined
                ? `gate ${p_m.timeout}s -> ${p_m.on_timeout ?? '?'}` : '',
            p_m.approval !== undefined ? `approval ${p_m.approval}` : '',
            `liveness ${p_m.liveness}`,
        ];
        const t = this.fn_timeOf(p_m.id);
        parts.push(t === null || t === undefined ? 'time unknown' : `t ${Math.round(t / 1000)}s`);
        return parts.filter((s) => s !== '').join(' · ');
    }

    /* ----------------------- CS-06 export --------------------------- */

    fn_exportName() {
        const e = this.props.p_export;
        return (typeof e === 'string' && e !== '') ? e : 'collab';
    }

    /** the live <svg> cloned + light-theme <style> + white ground ->
     *  a browser-openable .svg download. */
    fn_exportSvg() {
        const el = this.m_svg;
        if (el === null || el === undefined) return;
        const clone = el.cloneNode(true);
        const doc = clone.ownerDocument;
        const style = doc.createElement('style');
        style.textContent = C_STATIC_CSS;
        clone.insertBefore(style, clone.firstChild);
        const ground = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
        ground.setAttribute('x', '0'); ground.setAttribute('y', '0');
        ground.setAttribute('width', String(C_W));
        ground.setAttribute('height', String(C_H));
        ground.setAttribute('fill', '#ffffff');
        clone.insertBefore(ground, style.nextSibling);
        const s = new XMLSerializer().serializeToString(clone);
        js_helpers.fn_saveAs(
            `<?xml version="1.0" encoding="UTF-8"?>\n${s}`,
            `${this.fn_exportName()}.svg`, 'image/svg+xml;charset=utf-8');
    }

    /** the graph as a Mermaid 'flowchart LR' (.mmd download). */
    fn_exportMmd() {
        js_helpers.fn_saveAs(
            fn_collabMermaid(this.props.p_graph,
                this.props.p_times ?? null, this.props.p_t0 ?? null),
            `${this.fn_exportName()}.mmd`, 'text/plain;charset=utf-8');
    }

    /** viewBox zoom: ×factor clamped 0.5..4; a wheel event anchors on the cursor */
    fn_zoomBy(p_f, p_e) {
        this.setState((s) => {
            const c_z2 = Math.min(4, Math.max(0.5, s.m_zoom * p_f));
            if (c_z2 === s.m_zoom) return null;
            let c_vx = s.m_vcx ?? C_W / 2, c_vy = s.m_vcy ?? C_H / 2;
            if (p_e !== undefined && p_e.clientX !== undefined && this.m_svg !== null) {
                const r = this.m_svg.getBoundingClientRect();
                const fx = (p_e.clientX - r.left) / r.width - 0.5;
                const fy = (p_e.clientY - r.top) / r.height - 0.5;
                c_vx += fx * (C_W / s.m_zoom - C_W / c_z2);
                c_vy += fy * (C_H / s.m_zoom - C_H / c_z2);
            }
            c_vx = Math.min(C_W - C_W / (2 * c_z2), Math.max(C_W / (2 * c_z2), c_vx));
            c_vy = Math.min(C_H - C_H / (2 * c_z2), Math.max(C_H / (2 * c_z2), c_vy));
            return { m_zoom: c_z2, m_vcx: c_vx, m_vcy: c_vy };
        });
    }

    render() {
        const g = this.props.p_graph;
        if (g === null || g === undefined || !Array.isArray(g.actors)) return null;
        const cursor = this.props.p_cursor ?? 0;
        const showFuture = this.props.p_showFuture !== false;
        const c_static = this.props.p_static === true;
        const reduced = fn_reducedMotion() || c_static;
        const pos = this.fn_layout();
        const actors = new Map(g.actors.map((a) => [a.id, a]));
        const cur = this.fn_current(g.messages, cursor);
        const reducedNow = reduced ? 0 : (this.state.m_now || performance.now());

        /* focus: the selected message, plus every arrow touching the
         * focused actor — those stay lit on top, the rest fade */
        const selId = this.props.p_selected ?? null;
        const actorSel = this.props.p_actorSel ?? null;
        const focusIds = (selId === null && actorSel === null) ? null
            : new Set(g.messages
                .filter((m) => m.id === selId ||
                    (actorSel !== null && (m.from === actorSel || m.to === actorSel)))
                .map((m) => m.id));
        /* actors an incident arrow still leads to — kept lit too */
        const focusActors = actorSel === null ? null
            : new Set([actorSel, ...g.messages
                .filter((m) => m.from === actorSel || m.to === actorSel)
                .flatMap((m) => [m.from, m.to])]);

        /* per directed actor pair: a deterministic slot so paired
         * arrows bend to opposite sides and same-direction arrows fan */
        const dirCount = new Map();
        const selfCount = new Map();

        /* lit actors: anyone a formed/forming message touches; lit
         * units: the sender chips of formed arrows (CS-05 run mode) */
        const lit = new Set();
        const litUnits = new Set();
        const msgs = g.messages.map((m) => ({ m, state: this.fn_stateOf(m, cursor) }));
        let formingId = null;
        if (cur !== null && !reduced) {
            // remember when it first formed — the comet rides once
            if (!this.m_appear.has(cur.id)) this.m_appear.set(cur.id, reducedNow);
            formingId = cur.id;
        }
        for (const { m, state } of msgs) {
            if (state !== 'formed' && m.id !== formingId) continue;
            lit.add(m.from);
            lit.add(m.to);
            const u = this.props.p_firedBy?.get?.(m.id);
            if (u !== undefined) litUnits.add(u);
        }

        const arrows = [];
        for (const { m } of msgs) {
            let state = this.fn_stateOf(m, cursor);
            if (m.id === formingId) state = 'forming';
            if (state === 'future' && !showFuture) continue;   // live: nothing past the cursor
            const from = pos.get(m.from);
            const to = pos.get(m.to);
            if (from === undefined || to === undefined) continue;
            const key = `${m.from}>${m.to}`;
            const slot = dirCount.get(key) ?? 0;
            dirCount.set(key, slot + 1);
            const self = m.from === m.to;
            let d;
            let labelAt;
            let cometCurve = null;
            if (self) {
                const i = selfCount.get(m.from) ?? 0;
                selfCount.set(m.from, i + 1);
                d = this.fn_loop(from, i);
                labelAt = {
                    x: from.x + Math.cos(-Math.PI / 4 + i * 0.9) * (C_ACTOR_R + 26),
                    y: from.y + Math.sin(-Math.PI / 4 + i * 0.9) * (C_ACTOR_R + 26),
                };
            } else {
                // a response arrow's head lands on the sender's rim
                const cv = m.kind === 'response'
                    ? this.fn_curve(from, to, slot, C_ACTOR_R + 1)
                    : this.fn_curve(from, to, slot);
                d = `M ${cv.a.x} ${cv.a.y} Q ${cv.c.x} ${cv.c.y} ${cv.b.x} ${cv.b.y}`;
                const u = 0.5;
                labelAt = this.fn_bezier(cv, u);
                cometCurve = cv;
            }
            const sel = this.props.p_selected === m.id;
            const dimmed = focusIds !== null && !focusIds.has(m.id);
            const comet = state === 'forming' && cometCurve !== null;
            const cometAt = comet
                ? this.fn_bezier(cometCurve,
                    Math.max(0, Math.min(1,
                        (reducedNow - (this.m_appear.get(m.id) ?? reducedNow)) / C_COMET_MS)))
                : null;
            /* send-count heat: repeated sends ride one arrow, drawn
             * brighter + thicker as the count climbs (cap ~x13). */
            const sends = m.count ?? 1;
            const baseStroke = m.from === m.to || state === 'unknown'
                ? undefined : fn_actorColor(actors.get(m.from) ?? {});
            const arrowStyle = {
                stroke: sends > 1 && baseStroke !== undefined
                    ? fn_heatColor(baseStroke, Math.min(sends, 13) * 0.07)
                    : baseStroke,
            };
            if (sends > 1) {
                arrowStyle.strokeWidth = 1.6 + Math.min(sends - 1, 8) * 0.4;
            }
            // receiver -> source: the unit acted on that event
            const response = m.kind === 'response';
            if (response) {
                arrowStyle.stroke = C_RESPONSE_COLOR;
                arrowStyle.markerEnd = 'url(#cb-resp-head)';
                arrowStyle.strokeDasharray = '2 4';
                arrowStyle.strokeLinecap = 'round';
                arrowStyle.strokeWidth = 1.8;
            }
            arrows.push(
                <g key={m.id} className="cb-msg" data-mid={m.id}
                    data-state={state} data-num={m.num}
                    data-kind={m.kind}
                    data-count={sends > 1 ? sends : undefined}
                    data-dim={dimmed ? '1' : '0'}
                    data-focus={sel ? '1' : undefined}
                    role="button" tabIndex={0}
                    onClick={(e) => {
                        e.stopPropagation();
                        this.props.fn_onSelect?.(sel ? null : m.id);
                    }}
                    onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        e.stopPropagation();
                        this.props.fn_onSelect?.(sel ? null : m.id);
                    }}>
                    <title>{this.fn_tooltip(m)}</title>
                    {sel && <path className="cb-arrow cb-glow" d={d} />}
                    <path className="cb-arrow" d={d} style={arrowStyle} />
                    <path className="cb-hit" d={d} />
                    <g className="cb-badge" transform={`translate(${labelAt.x},${labelAt.y})`}>
                        {response ? (() => {
                            /* the reacting unit's name in a green pill —
                             * the event chips stay yellow */
                            const name = this.props.p_firedBy?.get?.(m.id) ?? m.from;
                            const w = Math.max(26, name.length * 6.6 + 12);
                            return (<g data-role="cb-resp-badge">
                                <rect x={-w / 2} y="-8" width={w} height="16" rx="8"
                                    style={{ fill: 'rgba(64,192,87,0.18)',
                                        stroke: C_RESPONSE_COLOR }} />
                                <text x="0" y="4" textAnchor="middle"
                                    style={{ fill: C_RESPONSE_COLOR }}>{name}</text>
                            </g>);
                        })() : (<>
                            <rect x="-13" y="-8" width="26" height="16" rx="8" />
                            <text x="0" y="4" textAnchor="middle">{m.num}</text>
                        </>)}
                        {this.props.p_deltas?.has?.(m.id) && (
                            <text className={'cb-delta' +
                                    (this.props.p_deltas.get(m.id) > 60000
                                        ? ' cb-delta-warn' : '')}
                                data-role="cb-delta"
                                x="17" y="4" textAnchor="start">
                                {fn_deltaText(this.props.p_deltas.get(m.id))}
                            </text>)}
                        {(m.cycle === true || this.props.p_flags?.has?.(m.id)) && (
                            <text className={'cb-flag cb-flag-'
                                    + (this.props.p_flags?.get?.(m.id) ?? 'warn')}
                                data-role="cb-flag" x="10" y="-6">!</text>)}
                    </g>
                    {(m.event !== undefined || self) && (
                        <text className="cb-event" x={labelAt.x}
                            y={labelAt.y + 24} textAnchor="middle">
                            {state === 'unknown' && m.from === COLLAB_ACTOR_UNKNOWN
                                ? `? -> ${m.event ?? m.label}`
                                : `${m.event ?? m.label}${sends > 1 ? ` x${sends}` : ''}`}
                        </text>
                    )}
                    {comet && cometAt !== null && (
                        <g className="cb-comet">
                            <circle className="cb-comet-halo" cx={cometAt.x} cy={cometAt.y} r="7" />
                            <circle className="cb-comet-dot" cx={cometAt.x} cy={cometAt.y} r="2.5" />
                        </g>
                    )}
                    {state === 'forming' && (
                        <circle className="cb-pulse" cx={to.x} cy={to.y} r={C_ACTOR_R} />
                    )}
                </g>);
        }

        /* focused arrows repaint last — on top of the faded fan */
        if (focusIds !== null) {
            const litArr = [];
            const dimArr = [];
            for (const el of arrows) {
                (focusIds.has(el.props['data-mid']) ? litArr : dimArr).push(el);
            }
            arrows.length = 0;
            arrows.push(...dimArr, ...litArr);
        }

        const body = [];
        for (const a of g.actors) {
            const p = pos.get(a.id);
            if (p === undefined) continue;
            const n = fn_countOf(a.count);
            const color = fn_actorColor(a);
            /* unlit-actor fade belongs to the plan view ('not reached
             * yet' reads beside ghosted future arrows); in run/live
             * mode (no future arrows) an unlit actor is a real
             * participant that simply hasn't sent - keep it fully
             * drawn or an orbiting drone vanishes from its own
             * collaboration picture */
            const dim = (showFuture === true && lit.size > 0 &&
                !lit.has(a.id)) ||
                (focusActors !== null && !focusActors.has(a.id));
            const units = this.props.p_unitsByRole?.[a.id] ?? null;
            /* the 'many' stack shows for a declared count (plan) AND for
             * several live units sharing the role (run chips s1/s2/s3) */
            const multi = Math.max(n, units !== null ? units.length : 0);
            body.push(
                <g key={a.id} className="cb-actor" data-actor={a.id}
                    data-dim={dim ? '1' : '0'}
                    data-focus={a.id === actorSel ? '1' : undefined}
                    transform={`translate(${p.x},${p.y})`}
                    role="button" tabIndex={0}
                    onClick={(e) => {
                        e.stopPropagation();
                        this.props.fn_onActorSelect?.(
                            a.id === actorSel ? null : a.id);
                    }}
                    onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        e.stopPropagation();
                        this.props.fn_onActorSelect?.(
                            a.id === actorSel ? null : a.id);
                    }}>
                    {multi > 1 && <circle className="cb-stack" cx="-3.5" cy="-3.5" r={C_ACTOR_R} />}
                    {multi > 1 && <circle className="cb-stack" cx="3.5" cy="3.5" r={C_ACTOR_R} />}
                    <circle className="cb-dot" r={C_ACTOR_R}
                        style={{ stroke: color, color }} />
                    <g style={{ color }}>{fn_icon(a.icon)}</g>
                    <text className="cb-name" y={C_ACTOR_R + 14} textAnchor="middle">
                        {a.name}{n > 1 ? ` x${n}` : ''}
                    </text>
                    <text className="cb-sub" y={C_ACTOR_R + 26} textAnchor="middle">
                        {[a.vehicle, ...(a.requires ?? [])].filter(Boolean).join(' · ')}
                    </text>
                    {units !== null && units.length > 0 && (
                        <g className="cb-units" transform={`translate(0,${C_ACTOR_R + 34})`}>
                            {units.map((u, i) => (
                                <g key={u} data-unit={u}
                                    data-lit={litUnits.has(u) ? '1' : '0'}
                                    transform={`translate(${(i - (units.length - 1) / 2) * 30},0)`}>
                                    <rect x="-13" y="-8" width="26" height="14" rx="7" />
                                    <text y="3" textAnchor="middle">{u}</text>
                                </g>
                            ))}
                        </g>
                    )}
                </g>);
        }

        // keep the comet ticking while something is forming
        if (formingId !== null) this.fn_arm();

        const c_export = !c_static && this.props.p_export !== false;

        return (
            <div className="cb-card">
                <div className="cb-export" data-role="cb-export">
                    <button type="button" data-role="cb-zoom-out"
                        title={fn_T('collab.zoomOut', 'zoom out')}
                        onClick={() => this.fn_zoomBy(1 / 1.25)}>−</button>
                    <button type="button" data-role="cb-zoom-reset"
                        title={fn_T('collab.zoomReset', 'reset zoom (scroll inside the diagram zooms too)')}
                        onClick={() => this.setState({ m_zoom: 1, m_vcx: null, m_vcy: null })}>
                        {`${Math.round(this.state.m_zoom * 100)}%`}</button>
                    <button type="button" data-role="cb-zoom-in"
                        title={fn_T('collab.zoomIn', 'zoom in')}
                        onClick={() => this.fn_zoomBy(1.25)}>+</button>
                    {c_export && (<>
                        <button type="button" data-role="cb-exp-svg"
                            title={fn_T('collab.exp.svg', 'download the diagram as .svg')}
                            onClick={this.fn_exportSvg}>svg</button>
                        <button type="button" data-role="cb-exp-mmd"
                            title={fn_T('collab.exp.mmd', 'download a Mermaid flowchart (.mmd)')}
                            onClick={this.fn_exportMmd}>mmd</button>
                    </>)}
                </div>
                <svg className="cb-svg"
                    viewBox={`${(this.state.m_vcx ?? C_W / 2) - C_W / (2 * this.state.m_zoom)} ${(this.state.m_vcy ?? C_H / 2) - C_H / (2 * this.state.m_zoom)} ${C_W / this.state.m_zoom} ${C_H / this.state.m_zoom}`}
                    xmlns="http://www.w3.org/2000/svg"
                    ref={(e) => {
                        if (e !== null && this.m_svg !== e) {
                            e.addEventListener('wheel', this.m_onWheel, { passive: false });
                        }
                        this.m_svg = e;
                    }}
                    onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        this.m_drag = { x: e.clientX, y: e.clientY,
                            cx: this.state.m_vcx ?? C_W / 2, cy: this.state.m_vcy ?? C_H / 2,
                            moved: false };
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                    }}
                    onPointerMove={(e) => {
                        const d = this.m_drag;
                        if (d === null || this.m_svg === null) return;
                        const r = this.m_svg.getBoundingClientRect();
                        const z = this.state.m_zoom;
                        if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true;
                        if (d.moved === false) return;
                        this.setState({
                            m_vcx: Math.min(C_W - C_W / (2 * z), Math.max(C_W / (2 * z),
                                d.cx - (e.clientX - d.x) * (C_W / z) / r.width)),
                            m_vcy: Math.min(C_H - C_H / (2 * z), Math.max(C_H / (2 * z),
                                d.cy - (e.clientY - d.y) * (C_H / z) / r.height)),
                        });
                    }}
                    onPointerUp={() => {
                        const d = this.m_drag;
                        this.m_drag = null;
                        if (d !== null && d.moved === true) return;
                        this.props.fn_onSelect?.(null);
                        this.props.fn_onActorSelect?.(null);
                    }}
                    onKeyDown={(e) => {
                        if (e.key !== 'Escape') return;
                        this.props.fn_onSelect?.(null);
                        this.props.fn_onActorSelect?.(null);
                    }}
                    role="img" tabIndex={0} aria-label={fn_T('collab.diagram.aria', 'collaboration diagram')}>
                    {c_static && <style>{C_STATIC_CSS}</style>}
                    <defs>
                        <radialGradient id="cb-glow-grad">
                            <stop offset="0%" stopColor="rgba(80,140,255,0.16)" />
                            <stop offset="100%" stopColor="rgba(80,140,255,0)" />
                        </radialGradient>
                        {/* run views: the receiver -> source 'response' head */}
                        <marker id="cb-resp-head" markerWidth="8" markerHeight="8"
                            refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse">
                            <path d="M0,0 L8,4 L0,8 z" fill={C_RESPONSE_COLOR} />
                        </marker>
                    </defs>
                    <circle cx={C_CX} cy={C_CY} r={C_R_OUT + 40}
                        fill="url(#cb-glow-grad)" />
                    <g className="cb-arrows">{arrows}</g>
                    <g className="cb-actors">{body}</g>
                </svg>
                <div className="cb-legend">
                    <span><i className="cb-lg solid" />{fn_T('collab.lg.formed', 'formed/received')}</span>
                    <span><i className="cb-lg comet" />{fn_T('collab.lg.arriving', 'arriving now')}</span>
                    <span><i className="cb-lg dashed" />{fn_T('collab.lg.future', 'later in the plan')}</span>
                    <span><i className="cb-lg grey" />{fn_T('collab.lg.unknown', 'sender not reported')}</span>
                    <span><i className="cb-lg dead" />{fn_T('collab.lg.dead', 'never fires')}</span>
                    <span><i className="cb-lg ring" />{fn_T('collab.lg.count', 'role x count')}</span>
                </div>
            </div>);
    }
}

export default ClssCollabDiagram;
