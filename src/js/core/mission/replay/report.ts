/**
 * TASK-P6-08 — report.ts: the post-operation debrief report generator.
 *
 * Pure and self-contained: fn_buildReport(model, opts) returns one
 * standalone HTML document (inline styles, no external assets) that the
 * operator saves and prints to PDF. The report carries the run header
 * (operation, run id, fleet-time window, generation stamp), the
 * per-unit summary (role, clock quality, last state, faults), the
 * merged anomaly/event stream, the photo/detection pin table, the
 * world-model target outcomes and the operator actions the GCS journal
 * recorded — every item stamped in elapsed-from-start and absolute
 * time.
 */

import type { ReplayModel, ReplayUnitFold } from './merge';
import {
    fn_runGraphReplay,
    type RunGraph, type RunGraphEdge, type RunGraphNode,
} from '../graph/runGraph';
import { fn_runGraphMermaid } from '../graph/mermaid';
import {
    fn_runGraphCompleteness, type RunGraphCompleteness,
} from '../graph/completeness';
import type { OpGraph } from '../graph/opGraph';
import type { CollabGraph } from '../graph/collab';

export interface ReportOptions {
    /** wall clock the report was generated at (defaults to now). */
    generated_ms?: number;
    /** optional note injected under the header. */
    note?: string;
    /** the static op graph — the Story section's run graph resolves
     *  tmpl links and grey candidates against it when supplied. */
    op_graph?: OpGraph | null;
    /** SG-11 — the preferred run graph (a 'merged'/'live' de_rungraph
     *  snapshot); the journals are rebuilt when absent. */
    run_graph?: RunGraph | null;
    /** SG-11 — the 'live' snapshot the shown graph is diffed against
     *  for the Story completeness count. */
    live_graph?: RunGraph | null;
    /** SG-11 — the unit -> role roster for grey-node attribution. */
    roster?: { unit: string; role: string }[];
    /** SG-11 — units whose journals never arrived. */
    missing?: string[];
    /** CS-06 — the de.collab/1 graph the Collaboration section
     *  tabulates (plan or observed-only); the section is skipped
     *  when absent. */
    collab?: CollabGraph | null;
    /** CS-06 — message id -> observed fleet ms (fn_collabTimes). */
    collab_times?: Record<string, number | null> | null;
    /** CS-06 — message id -> predicted op-relative ms (fn_planTimes). */
    collab_plan?: Record<string, number | null> | null;
    /** CS-06 — the fleet stamp the run opened on; plan deltas shift
     *  predicted times onto it (defaults to the extent start). */
    collab_t0_ms?: number | null;
    /** CS-06 — a pre-rendered static <svg> fragment of the fully
     *  formed diagram (ClssCollabDiagram.fn_staticSvg). */
    collab_svg?: string | null;
}

function esc(p_s: string): string {
    return p_s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** h:mm:ss.sss elapsed text relative to the extent start. */
function fn_elapsed(p_t: number, p_t0: number): string {
    const ms = Math.max(0, Math.round(p_t - p_t0));
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(sec).padStart(2, '0');
    return `${h > 0 ? h + ':' : ''}${mm}:${ss}.${String(ms % 1000).padStart(3, '0')}`;
}

function fn_iso(p_t: number): string {
    try { return new Date(p_t).toISOString(); }
    catch (e) { return String(p_t); }
}

function fn_stamp(p_t: number, p_t0: number): string {
    return `${fn_elapsed(p_t, p_t0)} · ${fn_iso(p_t)}`;
}

function fn_unitSummary(u: ReplayUnitFold, p_t0: number): string {
    const last = u.frames.length > 0 ? u.frames[u.frames.length - 1].s : null;
    const nFault = u.history.filter((h) => h.kind === 'fault').length;
    const clock = u.clock.synced === true
        ? `tq ${u.clock.tq_max}${u.clock.err_ms_max > 0 ? ` ±${u.clock.err_ms_max}ms` : ''}`
        : 'UNSYNCED';
    return `<tr>
<td>${esc(u.name || u.unit)}</td><td>${esc(u.role || '—')}</td>
<td>${esc(clock)}</td><td>${esc(last?.state ?? '—')}</td>
<td>${esc(last?.mission_id ?? '—')}</td>
<td>${last?.operation_ended === true ? 'yes' : 'no'}</td>
<td>${nFault}</td>
<td>${fn_elapsed(u.first_t, p_t0)} … ${fn_elapsed(u.last_t, p_t0)}</td>
</tr>`;
}

function fn_unitHistory(u: ReplayUnitFold, p_t0: number): string {
    const rows = u.history.map((h) =>
        `<tr><td>${fn_stamp(h.t_ms, p_t0)}</td><td>${esc(h.kind)}</td>` +
        `<td>${esc(h.mission ?? '')}</td><td>${esc(h.text)}</td></tr>`);
    return `<h3>${esc(u.name || u.unit)} <small>(${esc(u.unit)})</small></h3>
<table><thead><tr><th>t</th><th>kind</th><th>mission</th><th>detail</th></tr></thead>
<tbody>${rows.join('\n')}</tbody></table>`;
}

/* ------------------------------------------------------------------ *
 *  Story — narrative beats + the Mermaid diagram (markdown inside a   *
 *  <pre>, so the block copy-pastes straight onto GitHub/wiki).        *
 * ------------------------------------------------------------------ */

/** how one node reads at an edge endpoint ('s1', '?', 'cond(bat>20)'). */
function fn_beatSrc(p_nodes: Record<string, RunGraphNode>,
    p_id: string): string {
    const n = p_nodes[p_id];
    if (n === undefined) return p_id;      // 'seq'/'?' cause tokens
    if (n.observed === false) {
        const cands = (n.candidates ?? []).join(',');
        return `?${cands !== '' ? ` (candidates ${cands})` : ''}`;
    }
    if (n.kind === 'cause') return n.label ?? p_id;
    return n.unit !== '' ? n.unit : p_id;
}

/** the fired edge's target as a verb phrase ('s3 gate w2 released'). */
function fn_beatDst(p_nodes: Record<string, RunGraphNode>,
    p_id: string): string {
    const n = p_nodes[p_id];
    if (n === undefined) return `${p_id} fired`;
    if (n.observed === false) return '? fired';
    if (n.kind === 'step') return `${n.unit} gate ${n.step ?? p_id} released`;
    if (n.kind === 'mission') return `${n.unit} ${n.mission ?? p_id} triggered`;
    if (n.kind === 'emit') return `${n.unit} emit ${n.event ?? p_id} relayed`;
    if (n.unit !== '') return `${n.unit} ${n.label ?? p_id}`;
    return n.label ?? p_id;
}

/** one beat for a node ('s3 mission serve#1 done'). */
function fn_nodeBeat(p_n: RunGraphNode): string {
    if (p_n.observed === false) {
        const cands = (p_n.candidates ?? []).join(',');
        return `? ${p_n.event ?? p_n.id}` +
            `${cands !== '' ? ` (candidates ${cands})` : ''}`;
    }
    switch (p_n.kind) {
        case 'mission':
            return `${p_n.unit} mission ${p_n.mission ?? p_n.id}` +
                `${p_n.act !== undefined ? `#${p_n.act}` : ''} ${p_n.state}`;
        case 'step':
            return `${p_n.unit} ${p_n.mission ?? ''} step ${p_n.step ?? ''} ${p_n.state}`
                .replace(/\s+/g, ' ').trim();
        case 'emit':
            return `${p_n.unit} emit ${p_n.event ?? p_n.id}` +
                `${p_n.env !== undefined ? ` ${p_n.env}` : ''}`;
        case 'cause':
            return `${p_n.unit} cause ${p_n.label ?? p_n.id}`;
        case 'fault':
            return `${p_n.unit} fault ${p_n.label ?? p_n.id}`;
        case 'operator':
            return `${p_n.unit} operator ${p_n.label ?? p_n.id}`;
        case 'approval':
            return `${p_n.unit} approval ${p_n.label ?? p_n.id}` +
                `${p_n.outcome !== undefined ? ` -> ${p_n.outcome}` : ''}`;
        case 'sep':
            return `${p_n.unit} sep ${p_n.label ?? p_n.id} ${p_n.state}`;
        case 'alloc':
        case 'takeover':
            return `${p_n.kind} ${p_n.label ?? p_n.id} ${p_n.state}`;
        case 'wm':
            return `wm ${p_n.label ?? p_n.id} ${p_n.outcome ?? p_n.state}`;
        default:
            return `${p_n.id} ${p_n.state}`;
    }
}

/** one beat for an edge ('s3 gate w2 released <- drop.ready from s1'). */
function fn_edgeBeat(p_nodes: Record<string, RunGraphNode>,
    p_e: RunGraphEdge): string {
    if (p_e.kind === 'switch') {
        const from = p_nodes[p_e.from];
        const to = p_nodes[p_e.to];
        const unit = to?.unit ?? from?.unit ?? '';
        const cause = p_e.event !== undefined
            ? `${p_e.event} from ${fn_beatSrc(p_nodes, p_e.cause ?? '')}`
            : (p_e.cause ?? 'seq');
        return `${unit} ${from?.mission ?? p_e.from} -> ` +
            `${to?.mission ?? p_e.to} (${cause})`;
    }
    return `${fn_beatDst(p_nodes, p_e.to)} <- ${p_e.event ?? 'fired'} ` +
        `from ${fn_beatSrc(p_nodes, p_e.from)}` +
        `${p_e.late === true ? ' (late)' : ''}`;
}

/**
 * The run graph folded into one line per node/edge in time order —
 * nodes at t_open, edges at t_ms; at equal t emits sort first, other
 * nodes next, edges last (emit-before-release).
 */
function fn_storyBeats(p_graph: RunGraph): string[] {
    const items: { t: number; rank: number; text: string }[] = [];
    for (const n of Object.values(p_graph.nodes)) {
        items.push({
            t: n.t_open, rank: n.kind === 'emit' ? 0 : 1,
            text: fn_nodeBeat(n),
        });
    }
    for (const e of p_graph.edges) {
        items.push({ t: e.t_ms, rank: 2, text: fn_edgeBeat(p_graph.nodes, e) });
    }
    items.sort((a, b) =>
        (a.t - b.t) || (a.rank - b.rank) ||
        (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
    return items.map((i) => i.text);
}

/** the '## Story' markdown block — beats list + the SG-11 completeness
 *  count + fenced mermaid. */
function fn_storyMarkdown(p_graph: RunGraph,
    p_op: OpGraph | null | undefined,
    p_comp?: RunGraphCompleteness | null): string {
    const beats = fn_storyBeats(p_graph);
    const lines = ['## Story', ''];
    if (beats.length === 0) {
        lines.push('- (empty run graph)');
    } else {
        for (const b of beats) lines.push(`- ${b}`);
    }
    if (p_comp !== undefined && p_comp !== null) {
        lines.push('');
        if (p_comp.total > 0) {
            lines.push(`Completeness: ${p_comp.resolved} of ` +
                `${p_comp.total} placeholders resolved`);
        } else {
            lines.push('Completeness: fully observed — no placeholders');
        }
        for (const g of p_comp.gaps) {
            const cands = g.candidates.filter((c) => c !== '?').join(',');
            const who = g.missing.length > 0
                ? `awaiting journal of ${g.missing.join(', ')}`
                : (g.units.length > 0
                    ? `expected from ${g.units.join(', ')}`
                    : 'unattributable');
            lines.push(`- ${g.node}${g.event !== '' ? ` ${g.event}` : ''}` +
                `${cands !== '' ? ` (candidates ${cands})` : ''} — ${who}`);
        }
    }
    lines.push('', '```mermaid', fn_runGraphMermaid(p_op, p_graph).trimEnd(),
        '```');
    return lines.join('\n');
}

/* ------------------------------------------------------------------ *
 *  Collaboration — TASK-CS-06: the fully-formed diagram snapshot plus *
 *  the numbered message table (planned vs actual vs delta).           *
 * ------------------------------------------------------------------ */

/** '+19 s' / '-5 s'. */
function fn_deltaText(p_ms: number): string {
    const s = Math.round(p_ms / 1000);
    return `${s >= 0 ? '+' : '-'}${Math.abs(s)} s`;
}

/** the '## Collaboration' section — '' when no collab graph rides the
 *  options (plan-less reports just skip it). */
function fn_collabSection(p_opts: ReportOptions | undefined,
    p_t0: number): string {
    const c = p_opts?.collab;
    if (c === undefined || c === null) return '';
    const name = new Map(c.actors.map((a) => [a.id, a.name]));
    const t0 = p_opts?.collab_t0_ms ?? p_t0;
    const rows = c.messages.map((m) => {
        const plan = p_opts?.collab_plan?.[m.id];
        const act = p_opts?.collab_times?.[m.id];
        const delta = (typeof plan === 'number' && typeof act === 'number')
            ? act - (t0 + plan) : null;
        return `<tr><td>${esc(m.num)}</td>` +
            `<td>${esc(m.label)}</td>` +
            `<td>${esc(m.event ?? '—')}</td>` +
            `<td>${esc(name.get(m.from) ?? m.from)} &rarr; ` +
            `${esc(name.get(m.to) ?? m.to)}</td>` +
            `<td>${typeof plan === 'number' ? fn_elapsed(plan, 0) : '—'}</td>` +
            `<td>${typeof act === 'number' ? fn_elapsed(act, t0) : '—'}</td>` +
            `<td>${delta !== null ? esc(fn_deltaText(delta)) : '—'}</td></tr>`;
    }).join('\n');
    const svg = (typeof p_opts?.collab_svg === 'string' &&
        p_opts.collab_svg !== '')
        ? `<div class="cb-snap">${p_opts.collab_svg}</div>` : '';
    return `<h2>Collaboration</h2>
${svg}
<table><thead><tr><th>#</th><th>message</th><th>event</th><th>route</th>
<th>planned</th><th>actual</th><th>Δ</th></tr></thead>
<tbody>${rows}</tbody></table>`;
}

/**
 * The self-contained debrief report. `p_model` is the merged replay
 * model; missing pieces render as explicit "—" so a partial collection
 * still produces a readable document.
 */
export function fn_buildReport(p_model: ReplayModel, p_opts?: ReportOptions): string {
    const t0 = p_model.extent !== null ? p_model.extent.t0 : 0;
    const gen = p_opts?.generated_ms ?? Date.now();

    const unitRows = p_model.units.map((u) => fn_unitSummary(u, t0)).join('\n');

    const anomalyRows = p_model.anomalies.map((a) =>
        `<tr><td>${fn_stamp(a.t_ms, t0)}</td><td>${esc(a.unit)}</td>` +
        `<td>${esc(a.kind)}</td><td>${esc(a.text)}</td></tr>`).join('\n');

    const pinRows = p_model.pins.map((p) =>
        `<tr><td>${fn_stamp(p.t_ms, t0)}</td><td>${esc(p.unit)}</td>` +
        `<td>${esc(p.kind)}</td><td>${esc(p.event || '—')}</td>` +
        `<td>${esc(p.file ?? '—')}</td>` +
        `<td>${p.pos !== null ? `${p.pos[0].toFixed(6)}, ${p.pos[1].toFixed(6)}` : '—'}</td>` +
        `<td>${esc(p.tid ?? '—')}</td></tr>`).join('\n');

    const targetRows = [...p_model.targets.values()].map((t) => {
        const last = t.states.length > 0 ? t.states[t.states.length - 1] : null;
        const pos = t.positions.length > 0 ? t.positions[t.positions.length - 1].pos : null;
        return `<tr><td>${esc(t.tid)}</td><td>${esc(t.cls || '—')}</td>` +
            `<td>${esc(last?.st ?? 'candidate')}</td><td>${esc(last?.by ?? '—')}</td>` +
            `<td>${pos !== null ? `${pos[0].toFixed(6)}, ${pos[1].toFixed(6)}` : '—'}</td>` +
            `<td>${t.members}</td><td>${t.states.length}</td></tr>`;
    }).join('\n');

    const opRows = p_model.operator_actions.map((a) =>
        `<tr><td>${fn_stamp(a.t_ms, t0)}</td><td>${esc(a.unit)}</td>` +
        `<td>${esc(a.text)}</td></tr>`).join('\n');

    const phaseRows = p_model.phases.map((p) =>
        `<tr><td>${fn_stamp(p.t_ms, t0)}</td><td>${esc(p.unit)}</td>` +
        `<td>${esc(p.phase)}</td></tr>`).join('\n');

    const warnRows = p_model.warnings.map((w) => `<li>${esc(w)}</li>`).join('\n');

    const unitHistories = p_model.units.map((u) => fn_unitHistory(u, t0)).join('\n');

    // SG-11 — a stored snapshot (merged > live) beats the journal
    // rebuild; completeness diffs it against the 'live' snapshot when
    // one is supplied, else counts the greys still open
    const c_runGraph = (p_opts?.run_graph !== undefined &&
        p_opts?.run_graph !== null)
        ? p_opts.run_graph
        : fn_runGraphReplay(p_model, p_opts?.op_graph ?? null);
    const c_comp = fn_runGraphCompleteness(c_runGraph, {
        live: p_opts?.live_graph ?? null,
        roster: p_opts?.roster ??
            p_model.units.map((u) => ({ unit: u.unit, role: u.role })),
        missing: p_opts?.missing ?? [],
    });
    const c_story = fn_storyMarkdown(c_runGraph,
        p_opts?.op_graph ?? null, c_comp);
    const c_collab = fn_collabSection(p_opts, t0);

    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>Debrief — ${esc(p_model.operation_name || p_model.run)}</title>
<style>
body{font-family:system-ui,sans-serif;margin:24px;color:#222;font-size:13px}
h1{font-size:20px} h2{font-size:15px;border-bottom:1px solid #ccc;margin-top:24px}
h3{font-size:13px;margin:12px 0 4px}
table{border-collapse:collapse;width:100%;margin:6px 0 12px;font-size:12px}
th,td{border:1px solid #ccc;padding:2px 6px;text-align:left;vertical-align:top}
th{background:#eee}
.meta td{border:none;padding:1px 8px 1px 0}
.warn{color:#a60}
.cb-snap svg{max-width:100%;height:auto;border:1px solid #ccc;border-radius:6px;background:#fff}
@media print{body{margin:8mm}}
</style></head><body>
<h1>Operation debrief — ${esc(p_model.operation_name || '(unnamed)')}</h1>
<table class="meta">
<tr><td><b>run</b></td><td>${esc(p_model.run)}</td></tr>
<tr><td><b>operation hash</b></td><td>${esc(p_model.operation_hash || '—')}</td></tr>
<tr><td><b>window</b></td><td>${p_model.extent !== null
        ? `${fn_iso(p_model.extent.t0)} → ${fn_iso(p_model.extent.t1)}` +
          ` (${fn_elapsed(p_model.extent.t1, t0)})`
        : '—'}</td></tr>
<tr><td><b>generated</b></td><td>${fn_iso(gen)}</td></tr>
</table>
${p_opts?.note !== undefined && p_opts.note !== ''
        ? `<p>${esc(p_opts.note)}</p>` : ''}
${warnRows !== '' ? `<h2 class="warn">Collection warnings</h2><ul>${warnRows}</ul>` : ''}

<h2>Story</h2>
<pre>${esc(c_story)}</pre>

${c_collab}

<h2>Units</h2>
<table><thead><tr><th>unit</th><th>role</th><th>clock</th><th>final state</th>
<th>final mission</th><th>op ended</th><th>faults</th><th>journal span</th></tr></thead>
<tbody>${unitRows}</tbody></table>

${phaseRows !== '' ? `<h2>Phases</h2>
<table><thead><tr><th>t</th><th>unit</th><th>phase</th></tr></thead>
<tbody>${phaseRows}</tbody></table>` : ''}

<h2>Anomalies (${p_model.anomalies.length})</h2>
${anomalyRows !== '' ? `<table><thead><tr><th>t</th><th>unit</th><th>kind</th><th>detail</th></tr></thead>
<tbody>${anomalyRows}</tbody></table>` : '<p>none</p>'}

<h2>Pins — photos &amp; detections (${p_model.pins.length})</h2>
${pinRows !== '' ? `<table><thead><tr><th>t</th><th>unit</th><th>kind</th><th>event</th>
<th>file</th><th>position</th><th>target</th></tr></thead>
<tbody>${pinRows}</tbody></table>` : '<p>none</p>'}

<h2>Targets (${p_model.targets.size})</h2>
${targetRows !== '' ? `<table><thead><tr><th>tid</th><th>class</th><th>final state</th>
<th>by</th><th>last position</th><th>members</th><th>updates</th></tr></thead>
<tbody>${targetRows}</tbody></table>` : '<p>none</p>'}

${opRows !== '' ? `<h2>Operator actions</h2>
<table><thead><tr><th>t</th><th>unit</th><th>action</th></tr></thead>
<tbody>${opRows}</tbody></table>` : ''}

<h2>Per-unit history</h2>
${unitHistories}
</body></html>`;
}
