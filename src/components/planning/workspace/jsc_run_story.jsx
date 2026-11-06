/**
 * TASK-SG-07 — ClssRunStory: the RunGraph (SG-06) rendered as narrative.
 *
 * One beat per graph node in fleet-time order; edges fold into their
 * endpoints' beats as cause/effect links ('<- drop.ready from s1',
 * '-> s3 gate w2'). Beats for nodes nothing observed (the grey '?' /
 * env placeholders) carry the unobserved style and list their
 * candidates ('<- drop.ready from ? (candidates s1,s2)'). Clicking a
 * beat seeks the replay cursor (p_onSeek, present only where the view
 * has one) and/or flashes the unit's timeline lane (p_onFlashUnit);
 * clicking a cause/effect link jumps to that node's beat. The bar
 * filters the beats by unit, node kind and free text.
 *
 * fn_storyEdges is the geometry half ClssRunTimeline draws as its
 * time-scaled sequence diagram: 'fired' edges are arrows between unit
 * lanes at their fleet times (dashed when inferred — a late any_of
 * arrival or a non-releasing all_of term — and a grey stub when an end
 * is a placeholder), 'switch' edges are diamond markers on the lane,
 * and a unit that acted on another unit's event gets a 'response' link
 * from its lane (at the latch) back to the source lane (at the emit).
 * fn_storyLaneLabels lays the same beats out on the lanes so the
 * narrative is also written on the bars.
 *
 * Pure helpers and a function component — store/DOM access lives in
 * the mounting timeline.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { js_fleetRoster } from '../../../js/fleet/js_fleetRoster.js';
import { fn_runResponses } from '../../../js/core/mission/graph/runGraph';
import '../../../css/planning/jsc_run_story.css';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/* ------------------------------------------------------------------ *
 *  Beats (RunGraph -> narrative rows)                                 *
 * ------------------------------------------------------------------ */

/** 'HH:MM:SS' of a fleet-ms instant — UTC so fleet stamps stay exact. */
export function fn_storyClockText(p_t_ms) {
    if (typeof p_t_ms !== 'number' || !isFinite(p_t_ms)) return '--:--:--';
    try {
        return new Date(p_t_ms).toISOString().slice(11, 19);
    } catch {
        return '--:--:--';
    }
}

/** '19s' / '3:05' — the gate-hold wait style of the spec. */
function fn_storyWaitText(p_ms) {
    const c_s = Math.max(0, Math.round(p_ms / 1000));
    if (c_s < 60) return `${c_s}s`;
    const c_m = Math.floor(c_s / 60);
    const c_h = Math.floor(c_m / 60);
    const c_mm = String(c_m % 60).padStart(2, '0');
    const c_ss = String(c_s % 60).padStart(2, '0');
    return (c_h > 0) ? `${c_h}:${c_mm}:${c_ss}` : `${c_m}:${c_ss}`;
}

/** the node kinds a beat can carry (filter select labels). */
const C_KIND_LABEL = {
    mission: 'mission', step: 'gate', emit: 'emit', cause: 'cause',
    alloc: 'alloc', takeover: 'takeover', wm: 'target',
    operator: 'operator', approval: 'approval', sep: 'separation',
    fault: 'fault', '?': 'unobserved',
};

/** a node's short label inside a link ('gate w2', 'drop.ready'). */
function fn_nodeShort(p_n) {
    switch (p_n.kind) {
        case 'mission':
            return `mission ${p_n.mission ?? p_n.id}`;
        case 'step':
            return `gate ${p_n.step ?? p_n.id}`;
        case 'emit':
            return p_n.event ?? p_n.id;
        case 'cause':
            return `${p_n.cause_kind ?? 'cause'} ${p_n.label ?? ''}`.trim();
        case '?':
            return '?';
        default:
            return p_n.label ?? p_n.id;
    }
}

/** the beat's instant: a gate beat sits at its release, the rest open. */
function fn_beatT(p_n) {
    return (p_n.kind === 'step' && p_n.t_close !== null)
        ? p_n.t_close : p_n.t_open;
}

/** the beat's main text — the node half before any <- / -> links. */
function fn_beatMain(p_n) {
    switch (p_n.kind) {
        case 'mission': {
            let c_t = `mission ${p_n.mission ?? p_n.id}` +
                ((p_n.act !== undefined && p_n.act > 1) ? ` #${p_n.act}` : '') +
                ' activated';
            if (p_n.t_close !== null && p_n.t_close > p_n.t_open) {
                c_t += ` — ${p_n.state} after ${fn_storyWaitText(p_n.t_close - p_n.t_open)}`;
            }
            return [{ text: c_t }];
        }
        case 'step': {
            const c_verb = {
                active: 'waiting', done: 'released', timeout: 'timed out',
                faulted: 'faulted', preempted: 'preempted',
            }[p_n.state] ?? p_n.state;
            let c_t = `gate ${p_n.step ?? p_n.id} ${c_verb}`;
            if (p_n.t_close !== null) {
                c_t += ` (waited ${fn_storyWaitText(p_n.t_close - p_n.t_open)})`;
            }
            return [{ text: c_t }];
        }
        case 'emit':
            return [{
                text: `emit ${p_n.event ?? '?'}` +
                    ((p_n.relayed ?? 0) > 0 ? ` (relayed x${p_n.relayed})` : ''),
            }];
        case 'cause':
            return [{ text: `${p_n.cause_kind ?? 'cause'} ${p_n.label ?? ''}`.trim() }];
        case 'alloc':
            return [{ text: `alloc ${p_n.label ?? p_n.id}` }];
        case 'takeover':
            return [{ text: `takeover ${p_n.label ?? p_n.id}` }];
        case 'wm':
            return [{
                text: `target ${p_n.label ?? p_n.id}` +
                    (p_n.outcome !== undefined ? ` ${p_n.outcome}` : ''),
            }];
        case 'operator':
            return [{ text: `operator ${p_n.label ?? ''}`.trim() }];
        case 'approval':
            return [{
                text: `approval ${(p_n.label ?? '')
                    .replace(/^(?:approval|APPROVAL_\w+)\s+/i, '')}`.trim() +
                    (p_n.outcome !== undefined ? ` -> ${p_n.outcome}` : ''),
            }];
        case 'sep':
            return [{
                text: `separation ${p_n.label ?? ''}`.trim() +
                    (p_n.t_close !== null ? ' cleared' : ''),
            }];
        case 'fault':
            return [{ text: `fault ${p_n.label ?? p_n.id}` }];
        case '?':
        default: {
            const c_c = (p_n.candidates ?? []).join(',');
            return [{
                text: `${p_n.event ?? p_n.label ?? '?'} (unobserved)` +
                    (c_c !== '' ? ` (candidates ${c_c})` : ''),
            }];
        }
    }
}

/** a link-or-plain part for a node reference. */
function fn_nodePart(p_graph, p_id, p_text) {
    const c_n = p_graph.nodes[p_id];
    if (c_n === undefined) return { text: p_text ?? p_id };
    return {
        link: c_n.id,
        text: p_text ?? fn_nodeShort(c_n),
        grey: c_n.observed === false,
    };
}

/**
 * Incoming-edge parts appended to a beat: ' <- event from <link>' for
 * fired edges (grey '?' + candidates for unobserved producers),
 * ' <- switched from <link>' for mission switches.
 */
function fn_causeParts(p_e, p_graph) {
    const c_from = p_graph.nodes[p_e.from];
    if (p_e.kind === 'switch') {
        const c_parts = [{ text: ' <- switched from ' }];
        c_parts.push(fn_nodePart(p_graph, p_e.from,
            (c_from !== undefined) ? fn_nodeShort(c_from) : p_e.from));
        const c_cause = p_e.cause ?? '';
        if (c_cause !== '' && c_cause !== 'seq' && c_cause !== '?') {
            c_parts.push({ text: ' (cause ' });
            c_parts.push(fn_nodePart(p_graph, c_cause, undefined));
            c_parts.push({ text: ')' });
        } else if (c_cause === '?') {
            c_parts.push({ text: ' (cause ?)', grey: true });
        }
        return c_parts;
    }
    const c_parts = [{ text: ` <- ${p_e.event ?? ''} from ` }];
    if (c_from !== undefined && c_from.observed !== false) {
        c_parts.push({
            link: c_from.id,
            text: (c_from.unit !== '') ? c_from.unit : fn_nodeShort(c_from),
        });
    } else if (c_from !== undefined) {
        const c_c = (c_from.candidates ?? []).join(',');
        c_parts.push({ link: c_from.id, text: '?', grey: true });
        if (c_c !== '') c_parts.push({ text: ` (candidates ${c_c})`, grey: true });
    } else {
        c_parts.push({ text: '?', grey: true });
    }
    if (p_e.term !== undefined && p_e.released !== true) {
        c_parts.push({ text: ` (term ${p_e.term})` });
    }
    if (p_e.late === true) c_parts.push({ text: ' (late)' });
    return c_parts;
}

/**
 * Outgoing-edge parts appended to a beat: ' -> <link>' for fired
 * edges (grey '?' + candidates for unobserved consumers), ' ->
 * switched to <link>' for the mission a switch left.
 */
function fn_effectParts(p_e, p_graph) {
    const c_to = p_graph.nodes[p_e.to];
    if (p_e.kind === 'switch') {
        return [{ text: ' -> switched to ' },
            fn_nodePart(p_graph, p_e.to,
                (c_to !== undefined) ? fn_nodeShort(c_to) : p_e.to)];
    }
    if (c_to !== undefined && c_to.observed !== false) {
        return [{ text: ' -> ' }, {
            link: c_to.id,
            text: `${c_to.unit !== '' ? `${c_to.unit} ` : ''}${fn_nodeShort(c_to)}`,
        }];
    }
    const c_c = (c_to?.candidates ?? []).join(',');
    const c_parts = [{ text: ' -> ' }];
    if (c_to !== undefined) {
        c_parts.push({ link: c_to.id, text: '?', grey: true });
    } else {
        c_parts.push({ text: '?', grey: true });
    }
    if (c_c !== '') c_parts.push({ text: ` (candidates ${c_c})`, grey: true });
    return c_parts;
}

/** cause links first: the releasing firing, then term order, then t. */
function fn_causeOrder(p_a, p_b) {
    const c_ra = (p_a.released === true) ? 0 : 1;
    const c_rb = (p_b.released === true) ? 0 : 1;
    return (c_ra - c_rb) ||
        ((p_a.term ?? -1) - (p_b.term ?? -1)) ||
        (p_a.t_ms - p_b.t_ms);
}

/**
 * The narrative: one beat per node in fleet-time order, edges folded
 * into their endpoints' beats as cause/effect links. Beat:
 * {key, t_ms, unit, kind, grey, parts[], title} — a part is {text}
 * or {link: nodeId, text, grey?}.
 */
export function fn_storyBeats(p_graph) {
    if (p_graph === null || p_graph === undefined) return [];
    const c_in = new Map();
    const c_out = new Map();
    for (const e of p_graph.edges) {
        let a = c_in.get(e.to);
        if (a === undefined) { a = []; c_in.set(e.to, a); }
        a.push(e);
        a = c_out.get(e.from);
        if (a === undefined) { a = []; c_out.set(e.from, a); }
        a.push(e);
    }
    const c_beats = [];
    for (const n of Object.values(p_graph.nodes)) {
        const c_parts = fn_beatMain(n);
        const c_causes = (c_in.get(n.id) ?? []).slice().sort(fn_causeOrder);
        for (const e of c_causes) c_parts.push(...fn_causeParts(e, p_graph));
        for (const e of c_out.get(n.id) ?? []) {
            c_parts.push(...fn_effectParts(e, p_graph));
        }
        c_beats.push({
            key: n.id,
            t_ms: fn_beatT(n),
            unit: n.unit,
            kind: n.kind,
            grey: n.observed === false,
            parts: c_parts,
            title: `${n.id} · seen by ${n.seen_by.join(', ') || '—'}`,
        });
    }
    c_beats.sort((a, b) =>
        (a.t_ms - b.t_ms) ||
        (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0) ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return c_beats;
}

/** the beat's plain text (the text filter + title compare on this). */
export function fn_storyBeatText(p_beat) {
    return p_beat.parts.map((p) => p.text).join('');
}

/* ------------------------------------------------------------------ *
 *  Sequence-diagram edges (RunGraph -> timeline geometry)             *
 * ------------------------------------------------------------------ */

function fn_edgeTitle(p_e, p_from, p_to) {
    const c_ev = (p_e.kind === 'switch') ? `cause ${p_e.cause ?? '?'}`
        : (p_e.event ?? '');
    return `${p_e.kind} ${c_ev} ${p_from.unit || '?'} -> ${p_to.unit || '?'}`
        .replace(/\s+/g, ' ').trim();
}

/**
 * The timeline's causal overlay: 'fired' edges become arrows from the
 * emit's lane (at its fleet time) to the released lane (at the edge's
 * fleet time), 'switch' edges become lane markers. Dashed = inferred
 * (late any_of arrival / non-releasing all_of term); a grey stub when
 * an end is a placeholder or has no lane. A 'fired' edge that crosses
 * units (fn_runResponses — the receiver acted on the source's event)
 * draws instead as a 'response' link from the receiver's lane at its
 * latch back to the source's lane at the emit; receptions nobody acted
 * on draw nothing. Returns descriptors:
 * {kind:'arrow'|'stub'|'marker'|'response', x1,y1,x2,y2|x,y, dashed,
 * grey, title}.
 */
export function fn_storyEdges(p_graph, p_laneY, p_x, p_t0, p_t1) {
    const c_out = [];
    if (p_graph === null || p_graph === undefined) return c_out;
    const c_lo = p_x(p_t0);
    const c_hi = p_x(p_t1);
    const clamp = (p_v) => Math.min(c_hi, Math.max(c_lo, p_v));

    /* cross-unit reactions: a link from the receiver (at its latch
     * of the envelope) back to the event's source (at the emit) — the
     * unit listened to that event and acted on it. Receptions nobody
     * acted on draw nothing. */
    const c_resp = new Set();
    for (const r of fn_runResponses(p_graph)) {
        c_resp.add(`${r.from}|${r.to}|${r.t_act}`);
        if (Math.max(r.t_rx, r.t_emit) < p_t0 ||
            Math.min(r.t_rx, r.t_emit) > p_t1) continue;
        const c_y1 = p_laneY.get(r.dst);
        const c_y2 = p_laneY.get(r.src);
        if (c_y1 === undefined || c_y2 === undefined) continue;
        c_out.push({
            kind: 'response', x1: clamp(p_x(r.t_rx)), y1: c_y1,
            x2: clamp(p_x(r.t_emit)), y2: c_y2, grey: false, dashed: true,
            // the timeline snaps x1 onto the receiver's own lane dot
            dst: r.dst, t_rx: r.t_rx, t_act: r.t_act,
            title: `${r.dst} acted on ${r.event} from ${r.src}` +
                (r.trigger !== r.event ? ` (${r.trigger})` : ''),
        });
    }

    for (const e of p_graph.edges) {
        if (e.t_ms < p_t0 || e.t_ms > p_t1) continue;
        const c_from = p_graph.nodes[e.from];
        const c_to = p_graph.nodes[e.to];
        if (c_from === undefined || c_to === undefined) continue;
        if (c_resp.has(`${e.from}|${e.to}|${e.t_ms}`)) continue;  // drawn above
        const c_title = fn_edgeTitle(e, c_from, c_to);
        const c_x2 = clamp(p_x(e.t_ms));
        if (e.kind === 'switch') {
            const c_y = p_laneY.get(c_to.unit);
            if (c_y === undefined) continue;
            c_out.push({ kind: 'marker', x: c_x2, y: c_y, title: c_title });
            continue;
        }
        const c_y1 = p_laneY.get(c_from.unit);
        const c_y2 = p_laneY.get(c_to.unit);
        const c_inferred = e.late === true ||
            (e.term !== undefined && e.released !== true);
        if (c_from.observed === false || c_y1 === undefined) {
            // unobserved producer — a grey stub into the released lane
            if (c_y2 === undefined) continue;
            c_out.push({
                kind: 'stub', x1: Math.max(c_lo, c_x2 - 18), y1: c_y2,
                x2: c_x2, y2: c_y2, grey: true, dashed: true,
                title: c_title,
            });
            continue;
        }
        if (c_to.observed === false || c_y2 === undefined) {
            // unobserved consumer (undelivered) — a grey stub off the
            // producer lane
            const c_x1 = clamp(p_x(c_from.t_open));
            c_out.push({
                kind: 'stub', x1: c_x1, y1: c_y1,
                x2: Math.min(c_hi, c_x1 + 22), y2: c_y1,
                grey: true, dashed: true, title: c_title,
            });
            continue;
        }
        c_out.push({
            kind: 'arrow', x1: clamp(p_x(c_from.t_open)), y1: c_y1,
            x2: c_x2, y2: c_y2, grey: false, dashed: c_inferred,
            title: c_title,
        });
    }
    return c_out;
}

/**
 * The timeline's beat labels — the same beats the panel lists, laid
 * out on the unit lanes so the story is written on the bars too. A
 * span node (mission, gate) anchors its label at t_open so the text
 * sits inside its bar; a point beat anchors at its instant and only
 * shows while that instant is in the window. Returns descriptors
 * {key, unit, t_ms, x0, x1, text, grey, title} sorted by x0 — the
 * caller clips each x1 to the next label's x0 so texts never overlap.
 */
export function fn_storyLaneLabels(p_graph, p_x, p_t0, p_t1) {
    const c_out = [];
    if (p_graph === null || p_graph === undefined) return c_out;
    const c_lo = p_x(p_t0);
    const c_hi = p_x(p_t1);
    for (const b of fn_storyBeats(p_graph)) {
        if (b.unit === '' || b.unit === '?') continue;
        const c_n = p_graph.nodes[b.key];
        const c_open = c_n?.t_open ?? b.t_ms;
        const c_close = c_n?.t_close ?? null;
        const c_span = c_close === null || c_close > c_open;
        if (c_span !== true && (b.t_ms < p_t0 || b.t_ms > p_t1)) continue;
        const c_x0 = (c_span === true) ? Math.max(c_lo, p_x(c_open))
            : p_x(b.t_ms);
        const c_x1 = Math.min(
            (c_span === true && c_close !== null) ? p_x(c_close) : c_hi,
            c_hi);
        if (c_x1 <= c_lo || c_x0 >= c_hi) continue;
        c_out.push({
            key: b.key, unit: b.unit, t_ms: b.t_ms, grey: b.grey,
            x0: c_x0, x1: c_x1,
            text: fn_storyBeatText(b), title: b.title,
        });
    }
    c_out.sort((a, b) =>
        (a.x0 - b.x0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return c_out;
}

/* ------------------------------------------------------------------ *
 *  Lane-label ink (contrast over the bar beneath)                     *
 * ------------------------------------------------------------------ */

const C_LANE_BASE = { r: 33, g: 37, b: 41 };   // the lanes' --bs-body-bg

/** '#rgb' | '#rrggbb' -> {r,g,b} | null. */
function fn_hexRgb(p_color) {
    if (typeof p_color !== 'string') return null;
    const c_m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(p_color.trim());
    if (c_m === null) return null;
    const c_h = (c_m[1].length === 3)
        ? c_m[1].split('').map((c) => c + c).join('') : c_m[1];
    return {
        r: parseInt(c_h.slice(0, 2), 16),
        g: parseInt(c_h.slice(2, 4), 16),
        b: parseInt(c_h.slice(4, 6), 16),
    };
}

/**
 * The ink a lane label takes: the bar's colour blended at the bar's
 * render opacity over the lanes' dark base, then dark text when the
 * result is light enough, light text otherwise — a bright bar at the
 * 0.45 gate/pause fill still reads dark. `grey` is the unobserved-
 * beat tone that stays muted but visible on the same background;
 * p_color null/unparseable -> the dark-lane defaults.
 */
export function fn_storyBarInk(p_color, p_opacity) {
    const c_rgb = fn_hexRgb(p_color);
    const c_dark = {
        color: '#f8f9fa', grey: '#adb5bd',
        shadow: '0 1px 2px rgba(0,0,0,.9)',
    };
    if (c_rgb === null) return c_dark;
    const c_a = Math.min(1, Math.max(0, p_opacity ?? 1));
    const c_mix = (c, b) => c * c_a + b * (1 - c_a);
    const c_lum = (0.2126 * c_mix(c_rgb.r, C_LANE_BASE.r) +
        0.7152 * c_mix(c_rgb.g, C_LANE_BASE.g) +
        0.0722 * c_mix(c_rgb.b, C_LANE_BASE.b)) / 255;
    return (c_lum > 0.55)
        ? {
            color: '#212529', grey: '#495057',
            shadow: '0 1px 2px rgba(255,255,255,.45)',
        }
        : c_dark;
}

/* ------------------------------------------------------------------ *
 *  The story panel                                                    *
 * ------------------------------------------------------------------ */

function fn_unitLabel(p_unit) {
    if (p_unit === '?') return '?';
    if (p_unit === '') return 'fleet';
    return js_fleetRoster.fn_unitName(p_unit);
}

export class ClssRunStory extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_unit: '',
            m_kind: '',
            m_text: '',
            m_jump: null,   // node id flash-jumped
        };
        this.m_listRef = React.createRef();
        this.m_jumpTimer = null;
        this.m_atBottom = true;
        this.m_prevGraph = undefined;
    }

    componentDidUpdate() {
        // live mode follows the tail of the story while the operator has
        // not scrolled up (equivalent to the old effect on c_beats)
        const c_el = this.m_listRef.current;
        if (c_el !== null && this.m_atBottom === true) {
            c_el.scrollTop = c_el.scrollHeight;
        }
    }

    componentWillUnmount() {
        if (this.m_jumpTimer !== null) {
            clearTimeout(this.m_jumpTimer);
            this.m_jumpTimer = null;
        }
    }

    fn_jump(p_id) {
        const c_el = this.m_listRef.current;
        if (c_el === null) return;
        const c_t = c_el.querySelector(`[data-node="${p_id}"]`);
        if (c_t === null) return;
        this.m_atBottom = false;
        if (typeof c_t.scrollIntoView === 'function') {
            c_t.scrollIntoView({ block: 'nearest' });
        }
        this.setState({ m_jump: p_id });
        if (this.m_jumpTimer !== null) clearTimeout(this.m_jumpTimer);
        const me = this;
        this.m_jumpTimer = setTimeout(() => {
            me.m_jumpTimer = null;
            me.setState({ m_jump: null });
        }, 1400);
    }

    fn_onBeat(p_b) {
        if (typeof this.props.p_onSeek === 'function') this.props.p_onSeek(p_b.t_ms);
        if (typeof this.props.p_onFlashUnit === 'function' &&
            p_b.unit !== '' && p_b.unit !== '?') {
            this.props.p_onFlashUnit(p_b.unit);
        }
    }

    render() {
        const me = this;
        const p_props = this.props;
        const { m_unit, m_kind, m_text, m_jump } = this.state;

        const c_graph = p_props.p_graph ?? null;
        const c_beats = fn_storyBeats(c_graph);
        const c_units = (() => {
            const c_s = new Set();
            for (const b of c_beats) if (b.unit !== '' && b.unit !== '?') c_s.add(b.unit);
            return [...c_s].sort();
        })();
        const c_kinds = (() => {
            const c_s = new Set();
            for (const b of c_beats) c_s.add(b.kind);
            return [...c_s].sort();
        })();

        const c_needle = m_text.trim().toLowerCase();
        const c_filtered = c_beats.filter((b) =>
            (m_unit === '' || b.unit === m_unit) &&
            (m_kind === '' || b.kind === m_kind) &&
            (c_needle === '' ||
                fn_storyBeatText(b).toLowerCase().indexOf(c_needle) >= 0));

        return (
        <div className="border rounded mb-2" data-role="run-story">
            <div className="d-flex align-items-center gap-1 p-1 border-bottom"
                data-role="run-story-bar" role="toolbar"
                aria-label={fn_T('runStoryAria', 'run story filters')}>
                <span className="text-muted me-1">{fn_T('runStory', 'Story')}</span>
                <select className="form-select form-select-sm w-auto py-0"
                    data-role="run-story-unit" value={m_unit}
                    aria-label={fn_T('runStoryUnit', 'unit')}
                    onChange={(e) => me.setState({ m_unit: e.target.value })}>
                    <option value="">{fn_T('runStoryUnitAll', '(all units)')}</option>
                    {c_units.map((u) => (
                        <option key={u} value={u}>{fn_unitLabel(u)}</option>))}
                </select>
                <select className="form-select form-select-sm w-auto py-0"
                    data-role="run-story-kind" value={m_kind}
                    aria-label={fn_T('runStoryKind', 'kind')}
                    onChange={(e) => me.setState({ m_kind: e.target.value })}>
                    <option value="">{fn_T('runStoryKindAll', '(all kinds)')}</option>
                    {c_kinds.map((k) => (
                        <option key={k} value={k}>{C_KIND_LABEL[k] ?? k}</option>))}
                </select>
                <input type="text" className="form-control form-control-sm py-0"
                    data-role="run-story-text" value={m_text}
                    placeholder={fn_T('runStoryFilter', 'filter…')}
                    aria-label={fn_T('runStoryFilter', 'filter…')}
                    style={{ maxWidth: 160 }}
                    onChange={(e) => me.setState({ m_text: e.target.value })} />
                <span className="text-muted ms-auto" data-role="run-story-count"
                    style={{ fontSize: '11px' }}>
                    {c_filtered.length}/{c_beats.length}
                </span>
            </div>
            <div ref={this.m_listRef} className="de-run-story-beats"
                data-role="run-story-beats"
                onScroll={(e) => {
                    const c_el = e.currentTarget;
                    me.m_atBottom =
                        c_el.scrollTop + c_el.clientHeight >= c_el.scrollHeight - 24;
                }}>
                {c_filtered.length === 0 && (
                    <div className="text-muted p-1" data-role="run-story-empty"
                        style={{ fontSize: '12px' }}>
                        {fn_T('runStoryEmpty', 'no beats yet')}
                    </div>)}
                {c_filtered.map((b) => (
                    <div key={b.key} data-role="run-beat" data-node={b.key}
                        data-unit={b.unit}
                        className={'de-run-story-beat' +
                            (b.grey === true ? ' de-run-story-beat-grey' : '') +
                            (m_jump === b.key ? ' de-run-story-jump' : '')}
                        title={b.title}
                        role="button" tabIndex={0}
                        onClick={() => me.fn_onBeat(b)}
                        onKeyDown={(e) => { if (e.key === 'Enter') me.fn_onBeat(b); }}>
                        <span className="text-muted me-1">{fn_storyClockText(b.t_ms)}</span>
                        <span className="me-1">{fn_unitLabel(b.unit)}</span>
                        {b.parts.map((p, i) => (p.link !== undefined) ? (
                            <button key={i} type="button"
                                className={'btn btn-link btn-sm p-0 de-run-story-link' +
                                    (p.grey === true ? ' de-run-story-link-grey' : '')}
                                data-role="run-beat-link" data-target={p.link}
                                title={`${fn_T('runStoryJump', 'jump to')}: ${p.link}`}
                                onClick={(e) => { e.stopPropagation(); me.fn_jump(p.link); }}>
                                {p.text}
                            </button>
                        ) : (
                            <span key={i}
                                className={p.grey === true ? 'de-run-story-link-grey' : undefined}>
                                {p.text}
                            </span>))}
                    </div>))}
            </div>
        </div>
        );
    }
}

export default ClssRunStory;
