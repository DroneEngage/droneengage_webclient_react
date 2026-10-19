/**
 * TASK-P6-06 — static exports of the run timeline.
 *
 * Two pure builders over the RunTimelineRow model (the same rows
 * ClssRunTimeline renders):
 *
 *   fn_runTimelineSvg(rows, opts)      — a standalone light-theme <svg>
 *      string mirroring the on-screen lane layout: label column, axis
 *      ticks + dotted gridlines, mission bars, sensor sub-row, marks,
 *      story labels and causal edges (all optional via opts).
 *
 *   fn_runTimelineMermaid(rows, opts)  — a Mermaid 'gantt' source:
 *      one section per unit lane, bars as tasks (open = 'active',
 *      gate/pause = 'crit'), salient marks as milestones. Epoch ms via
 *      `dateFormat x`, so times land exactly where the run stamped them.
 *
 * Both live here (not in the component) so they stay testable without
 * the DOM — same pattern as graph/mermaid.ts for the collab diagram.
 */

import { RunTimelineRow } from './runView';

/* the lane geometry ClssRunTimeline uses — kept in sync on purpose so
 * the export reads like the screen */
export const TL_LABEL_W = 140;
export const TL_ROW_H = 30;
export const TL_SUBROW_H = 14;
export const TL_AXIS_H = 18;
export const TL_ROW_GAP = 4;

/** one lane's height (nav lane + sensor sub-row + inter-lane gap). */
export function fn_tlRowH(p_row: RunTimelineRow): number {
    return TL_ROW_H + (p_row.sensor_bars.length > 0 ? TL_SUBROW_H : 0) + TL_ROW_GAP;
}

/* mark palette — mirrors MARK_STYLE in jsc_run_timeline.jsx */
const MARK_STYLE: { [kind: string]: { fill: string; r: number } } = {
    event:    { fill: '#4dabf7', r: 3 },
    fault:    { fill: '#ff5252', r: 4 },
    approval: { fill: '#ffa94d', r: 4 },
    sep:      { fill: '#ff1744', r: 4 },
    step:     { fill: '#868e96', r: 2.5 },
    state:    { fill: '#adb5bd', r: 3 },
    pause:    { fill: '#8a6dbb', r: 3 },
    sensor:   { fill: '#63e6be', r: 2.5 },
    gate:     { fill: '#f0ad4e', r: 3 },
    mission:  { fill: '#74c0fc', r: 3 },
};

/** marks worth a Mermaid milestone — point events, not state noise. */
const MMD_MILESTONE_KINDS = new Set(['event', 'fault', 'approval', 'sep']);

function esc(p_s: string): string {
    return String(p_s ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** '+m:ss' — the axis's relative readout (like fn_runElapsedText). */
function fn_elapsed(p_ms: number): string {
    const s = Math.round(p_ms / 1000);
    const sign = s < 0 ? '-' : '+';
    const a = Math.abs(s);
    return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */

export interface TlExportLabel {
    x0: number; x1: number; text: string; grey?: boolean; title?: string;
}

export interface TlExportEdge {
    /** 'marker' (a lane diamond) uses x1/y1 only — x2/y2 are the
     *  arrowhead end and stay optional. */
    x1: number; y1: number; x2?: number; y2?: number;
    kind?: string; grey?: boolean; dashed?: boolean; title?: string;
}

export interface TlSvgOpts {
    /** window shown (the export is what the screen shows). */
    t0: number;
    t1: number;
    /** closes still-open bars ('now' / the replay cursor). */
    t_end: number;
    /** elapsed axis labels are relative to this (the run's extent t0). */
    axis_t0?: number;
    /** svg pixel width — default 1200. */
    width?: number;
    title?: string;
    /** story labels per lane — geometry already in export pixels
     *  (build with fn_storyLaneLabels using an export-width xf). */
    labels?: ReadonlyMap<string, readonly TlExportLabel[]>;
    /** causal edges — absolute export-pixel coords (fn_storyEdges with
     *  the same xf and per-lane y offsets + TL_AXIS_H). */
    edges?: readonly TlExportEdge[];
}

/**
 * The timeline as a standalone <svg> string — light theme, sized
 * width x (axis + lanes). Caller supplies label/edge geometry already
 * translated to the export pixel space.
 */
export function fn_runTimelineSvg(
    p_rows: readonly RunTimelineRow[], p_o: TlSvgOpts): string {
    const span = Math.max(1, p_o.t1 - p_o.t0);
    const W = p_o.width ?? 1200;
    const plotW = Math.max(1, W - TL_LABEL_W);
    const xf = (t: number) => TL_LABEL_W + ((t - p_o.t0) / span) * plotW;
    const axisT0 = p_o.axis_t0 ?? p_o.t0;

    let rowsH = 0;
    for (const r of p_rows) rowsH += fn_tlRowH(r);
    const H = TL_AXIS_H + Math.max(rowsH, TL_ROW_H);
    const parts: string[] = [];
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" ` +
        `viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" ` +
        `font-family="system-ui,sans-serif">`);
    parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);
    if (p_o.title !== undefined && p_o.title !== '') {
        parts.push(`<text x="${TL_LABEL_W - 8}" y="12" text-anchor="end" ` +
            `font-size="11" fill="#868e96">${esc(p_o.title)}</text>`);
    }

    /* axis ticks + dotted gridlines through the lanes */
    const N = 6;
    for (let i = 0; i <= N; ++i) {
        const t = p_o.t0 + (span * i) / N;
        const x = xf(t);
        parts.push(`<line x1="${x}" y1="${TL_AXIS_H}" x2="${x}" y2="${H}" ` +
            `stroke="#dee2e6" stroke-width="1" stroke-dasharray="2 3"/>`);
        parts.push(`<text x="${x}" y="12" text-anchor="middle" font-size="10" ` +
            `fill="#868e96">${fn_elapsed(t - axisT0)}</text>`);
    }
    parts.push(`<line x1="0" y1="${TL_AXIS_H}" x2="${W}" y2="${TL_AXIS_H}" ` +
        `stroke="#adb5bd" stroke-width="1"/>`);

    /* one lane per unit */
    let y = TL_AXIS_H;
    p_rows.forEach((r) => {
        const h = fn_tlRowH(r) - TL_ROW_GAP;
        const y0 = y + TL_ROW_GAP / 2;
        const laneTop = y0;
        const lost = r.peer_state === 'lost';
        const stale = r.peer_state === 'stale';
        parts.push(`<g>`);
        parts.push(`<rect x="0" y="${laneTop}" width="${W}" height="${h}" ` +
            `fill="#f8f9fa" stroke="${lost ? '#e03131' : (stale ? '#f08c00' : 'none')}" ` +
            `stroke-width="${lost || stale ? 1 : 0}"/>`);
        parts.push(`<text x="6" y="${laneTop + 13}" font-size="12" fill="#212529">` +
            `${esc(r.name)}</text>`);
        if (r.role !== '') {
            parts.push(`<text x="6" y="${laneTop + 25}" font-size="10" fill="#868e96">` +
                `${esc(r.role)}</text>`);
        }
        /* nav bars */
        for (const b of r.bars) {
            const x0 = xf(b.t0);
            const x1 = Math.max(x0 + 2, xf(b.t1 ?? p_o.t_end));
            const faint = b.kind !== 'mission';
            parts.push(`<rect x="${x0}" y="${laneTop + 4}" width="${x1 - x0}" ` +
                `height="${TL_ROW_H - 8}" rx="3" fill="${esc(b.color)}" ` +
                `fill-opacity="${faint ? 0.65 : (b.open === true ? 0.95 : 0.8)}" ` +
                `stroke="${faint ? '#868e96' : 'none'}" ` +
                `stroke-dasharray="${faint ? '3 2' : 'none'}">` +
                `<title>${esc(b.label)}${b.open === true ? ' (open)' : ''}</title></rect>`);
            if (b.open === true) {
                /* running span: a '>' cap at the right edge */
                parts.push(`<path d="M ${x1 - 4} ${laneTop + 6} L ${x1} ` +
                    `${laneTop + TL_ROW_H / 2} L ${x1 - 4} ${laneTop + TL_ROW_H - 6}" ` +
                    `fill="#212529" fill-opacity="0.5"/>`);
            }
        }
        /* sensor sub-row */
        for (const b of r.sensor_bars) {
            const x0 = xf(b.t0);
            const x1 = Math.max(x0 + 2, xf(b.t1 ?? p_o.t_end));
            parts.push(`<rect x="${x0}" y="${laneTop + TL_ROW_H + 2}" ` +
                `width="${x1 - x0}" height="${TL_SUBROW_H - 6}" rx="3" ` +
                `fill="${esc(b.color)}" fill-opacity="0.7" ` +
                `stroke="#6c757d" stroke-dasharray="2 2">` +
                `<title>sensor ${esc(b.label)}</title></rect>`);
        }
        /* point marks */
        for (const m of r.marks) {
            const st = MARK_STYLE[m.kind] ?? MARK_STYLE.state;
            parts.push(`<circle cx="${xf(m.t)}" cy="${laneTop + TL_ROW_H / 2}" ` +
                `r="${st.r}" fill="${st.fill}"><title>${esc(m.text)}</title></circle>`);
        }
        /* story labels on the bars */
        const labels = p_o.labels?.get(r.party_id);
        if (labels !== undefined) {
            for (const l of labels) {
                const w = Math.max(0, l.x1 - l.x0 - 4);
                if (w < 12) continue;
                parts.push(`<text x="${l.x0 + 2}" y="${laneTop + TL_ROW_H / 2 + 4}" ` +
                    `font-size="9" fill="${l.grey === true ? '#868e96' : '#212529'}" ` +
                    `textLength="${w}" lengthAdjust="spacingAndGlyphs">` +
                    `${esc(l.text)}</text>`);
            }
        }
        parts.push(`</g>`);
        y += h + TL_ROW_GAP;
    });

    /* causal edges — absolute coords supplied by the caller */
    for (const a of p_o.edges ?? []) {
        if (a.kind === 'marker') {
            parts.push(`<path d="M ${a.x1 - 4} ${a.y1} L ${a.x1} ${a.y1 - 4} ` +
                `L ${a.x1 + 4} ${a.y1} L ${a.x1} ${a.y1 + 4} z" ` +
                `fill="#d6336c" stroke="rgba(0,0,0,.3)" stroke-width="0.5">` +
                `<title>${esc(a.title ?? '')}</title></path>`);
        } else if (a.kind === 'response') {
            // receiver dot -> sender lane: dotted, closed by a T bar
            const x2 = a.x2 ?? a.x1;
            const y2 = a.y2 ?? a.y1;
            parts.push(`<g><title>${esc(a.title ?? '')}</title>` +
                `<line x1="${a.x1}" y1="${a.y1}" x2="${x2}" y2="${y2}" ` +
                `stroke="#2f9e44" stroke-width="1.2" stroke-dasharray="2 3"/>` +
                `<line x1="${x2 - 6}" y1="${y2}" x2="${x2 + 6}" y2="${y2}" ` +
                `stroke="#2f9e44" stroke-width="1.6"/></g>`);
        } else {
            const c_stroke = a.grey === true ? '#868e96'
                : '#e8590c';
            parts.push(`<line x1="${a.x1}" y1="${a.y1}" ` +
                `x2="${a.x2 ?? a.x1}" y2="${a.y2 ?? a.y1}" ` +
                `stroke="${c_stroke}" ` +
                `stroke-width="1.4" stroke-dasharray="${a.dashed === true ? '5 3' : 'none'}">` +
                `<title>${esc(a.title ?? '')}</title></line>`);
        }
    }
    parts.push(`</svg>`);
    return parts.join('\n');
}

/* ------------------------------------------------------------------ */

/** a Mermaid-safe task/section name (':' and ',' end the token). */
function fn_mmdName(p_s: string): string {
    const s = String(p_s ?? '').replace(/[:,;]/g, ' ').trim();
    return s === '' ? 'step' : s;
}

/**
 * The timeline as Mermaid 'gantt' source: one section per lane, bars
 * as tasks (open -> 'active', gate/pause -> 'crit'), salient marks as
 * milestones. `dateFormat x` = epoch ms — the stamps land verbatim.
 */
export function fn_runTimelineMermaid(
    p_rows: readonly RunTimelineRow[],
    p_o: { t_end: number; title?: string }): string {
    const lines: string[] = ['gantt'];
    if (p_o.title !== undefined && p_o.title !== '') {
        lines.push(`    title ${fn_mmdName(p_o.title)}`);
    }
    lines.push('    dateFormat x', '    axisFormat %H:%M:%S');
    let idSeq = 0;
    for (const r of p_rows) {
        const head = r.role !== '' ? `${r.name} (${r.role})` : r.name;
        lines.push(`    section ${fn_mmdName(head)}`);
        const bars = [...r.bars, ...r.sensor_bars];
        for (const b of bars) {
            const status = b.kind === 'sensor' ? '' :
                (b.kind === 'gate' || b.kind === 'pause') ? 'crit' :
                (b.open === true ? 'active' : 'done');
            const name = b.kind === 'sensor' ? `[sensor] ${b.label}` : b.label;
            const t1 = b.t1 ?? p_o.t_end;
            const meta = (status !== '' ? `${status}, ` : '') +
                `t${++idSeq}, ${Math.round(b.t0)}, ${Math.round(t1)}`;
            lines.push(`    ${fn_mmdName(name)} :${meta}`);
        }
        for (const m of r.marks) {
            if (!MMD_MILESTONE_KINDS.has(m.kind)) continue;
            lines.push(`    ${fn_mmdName(`${m.kind} ${m.text}`)} ` +
                `:milestone, m${++idSeq}, ${Math.round(m.t)}, 0`);
        }
    }
    return lines.join('\n') + '\n';
}
