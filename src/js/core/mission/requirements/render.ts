/**
 * MP-0332 (MR-A4) — the readable requirements sheet.
 *
 * fn_renderRequirements renders a de.requirements/1 sheet (MR-A2) to
 * Markdown — the text a fleet operator reads before saying "my units
 * can fly this", the REQUIREMENTS.md inside a .demission package
 * (MR-D1) and the shape the LLM guide documents.
 *
 * The sheet is fleet-agnostic by construction: places are named shapes
 * to draw, never coordinates; capabilities are namespaces with the
 * steps that need them; limits are bounds a candidate unit must
 * satisfy, null rendered as 'n/a' rather than guessed.
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import type {
    ReqBecause, ReqCapability, ReqDuty, RequirementsSheet,
} from './requirements';

/* ------------------------------------------------------------------ *
 *  small formatters                                                   *
 * ------------------------------------------------------------------ */

/** 'watch/det' provenance tail for a because entry. */
function fn_becauseWhere(p_b: ReqBecause): string {
    let c_out = p_b.what;
    if (p_b.mission !== undefined) {
        c_out += ` — '${p_b.mission}'`;
        if (p_b.step !== undefined) c_out += ` step '${p_b.step}'`;
    } else if (p_b.step !== undefined) {
        c_out += ` — step '${p_b.step}'`;
    }
    return c_out;
}

/** 90 -> '1m 30s'; 45 -> '45s'. */
function fn_fmtSecs(p_s: number): string {
    const c_m = Math.floor(p_s / 60);
    const c_r = p_s % 60;
    return c_m > 0 ? `${c_m}m ${c_r}s` : `${p_s}s`;
}

function fn_fmtMeters(p_m: number): string {
    return p_m >= 1000 ? `${(p_m / 1000).toFixed(p_m % 1000 === 0 ? 0 : 1)} km` : `${p_m} m`;
}

/** '1 rover' | '2-3 copter' — count range + vehicle class. */
function fn_fmtCount(min: number, max: number, vehicle: string): string {
    const c_n = min === max ? `${min}` : `${min}-${max}`;
    return `${c_n} ${vehicle}`;
}

/* ------------------------------------------------------------------ *
 *  capability line                                                    *
 * ------------------------------------------------------------------ */

/**
 * '- **gpio** — uses: gpio.write on strobe_light — warn/flash;
 * warn (on_exit)' with the declared/used honesty marker.
 */
function fn_renderCap(p_cap: ReqCapability): string {
    const c_bits: string[] = [];
    const c_d = p_cap.detail;
    if (c_d.actions !== undefined && c_d.actions.length > 0) {
        c_bits.push(`actions: ${c_d.actions.join(', ')}`);
    }
    if (c_d.events !== undefined && c_d.events.length > 0) {
        c_bits.push(`events: ${c_d.events.join(', ')}`);
    }
    if (c_d.resources !== undefined && c_d.resources.length > 0) {
        c_bits.push(`resources: ${c_d.resources.join(', ')}`);
    }
    if (c_d.classes !== undefined && c_d.classes.length > 0) {
        c_bits.push(`classes: ${c_d.classes.join(', ')}`);
    }
    if (c_d.cam !== undefined) c_bits.push(`cam: ${c_d.cam}`);

    // uses carry provenance; 'declared in role.requires' is not a use
    const c_uses = p_cap.because.filter(
        (b) => b.mission !== undefined || b.step !== undefined);

    // REQ-001/REQ-002 markers: used-but-undeclared, declared-but-unused
    let c_marker = '';
    if (c_uses.length === 0) {
        c_marker = ' *(declared in requires — no step uses it)*';
    } else if (!p_cap.declared) {
        c_marker = ' *(used — not declared in requires)*';
    }

    const c_detail = c_bits.length > 0 ? ` — ${c_bits.join('; ')}` : '';
    const c_why = c_uses.length > 0
        ? ` — ${c_uses.map(fn_becauseWhere).join('; ')}`
        : '';
    return `- **${p_cap.ns}**${c_marker}${c_detail}${c_why}`;
}

/* ------------------------------------------------------------------ *
 *  limits / launch                                                    *
 * ------------------------------------------------------------------ */

function fn_renderLimits(p_sheet: RequirementsSheet, p_role: string): string | undefined {
    const c_l = p_sheet.roles[p_role]?.limits;
    if (c_l === undefined) return undefined;
    const c_parts: string[] = [];
    c_parts.push(c_l.endurance_s !== null
        ? `endurance ≥ ~${fn_fmtSecs(c_l.endurance_s)}` : 'endurance n/a');
    c_parts.push(c_l.range_m !== null
        ? `range ≥ ~${fn_fmtMeters(c_l.range_m)}` : 'range n/a');
    if (c_l.min_bat !== null) c_parts.push(`battery ≥ ${c_l.min_bat}% at launch`);
    if (c_l.max_alt_m !== null) c_parts.push(`ceiling ${fn_fmtMeters(c_l.max_alt_m)}`);
    return `limits: ${c_parts.join(' · ')}`;
}

function fn_renderLaunch(p_sheet: RequirementsSheet, p_role: string): string | undefined {
    const c_launch = p_sheet.roles[p_role]?.launch;
    if (c_launch === undefined) return undefined;
    const c_parts = [
        `≤ ${fn_fmtMeters(c_launch.max_alt_m)} alt`,
        `≤ ${fn_fmtMeters(c_launch.max_range_m)} from home`,
        `≤ ${fn_fmtSecs(c_launch.max_flight_s)} airborne`,
        `battery ≥ ${c_launch.min_bat ?? 'default'}%`,
        `area ${c_launch.area === 'op.area' ? 'op.area' : 'given polygon'}`,
        `missions: ${c_launch.missions.join(', ')}`,
        `sources: ${c_launch.sources.join(', ')}`,
    ];
    if (c_launch.max_launches !== undefined) {
        c_parts.push(`≤ ${c_launch.max_launches} launches per grant`);
    }
    if (c_launch.valid_for_s !== undefined) {
        c_parts.push(`grant ≤ ${fn_fmtSecs(c_launch.valid_for_s)}`);
    }
    return `unattended launch envelope: ${c_parts.join(' · ')}`;
}

/* ------------------------------------------------------------------ *
 *  operator duties                                                    *
 * ------------------------------------------------------------------ */

const DUTY_LABEL: Record<ReqDuty['kind'], string> = {
    approve_activation: 'approve mission activation',
    veto_window: 'auto-activation veto window',
    approve_launch: 'approve unattended launch',
    start_mission: 'start a mission manually',
    hold_gate: 'release an operator checkpoint',
    fire_event: 'fire an event manually',
    ack_assumption: 'acknowledge an assumption',
};

function fn_renderDuty(p_d: ReqDuty): string {
    const c_scope = p_d.kind === 'fire_event'
        ? `'${p_d.event}'`
        : p_d.kind === 'ack_assumption'
            ? `'${p_d.id}'`
            : [p_d.role !== undefined ? `role '${p_d.role}'` : '',
                p_d.mission !== undefined ? `'${p_d.mission}'` : '',
                p_d.step !== undefined ? `step '${p_d.step}'` : '',
            ].filter((s) => s !== '').join(' ');
    return `- ${DUTY_LABEL[p_d.kind]}${c_scope !== '' ? ` — ${c_scope}` : ''} — ${p_d.why}`;
}

/* ------------------------------------------------------------------ *
 *  the sheet                                                          *
 * ------------------------------------------------------------------ */

/**
 * Render the sheet as Markdown. Section order: roles (the units to
 * field), places to draw, operator duties, inputs (MR-B). Stable —
 * role/place order follows the sheet's first-seen order.
 */
export function fn_renderRequirements(p_sheet: RequirementsSheet): string {
    const c_lines: string[] = [
        `# Mission requirements — ${p_sheet.op}`,
        '',
    ];
    if (p_sheet.comment !== undefined) {
        c_lines.push(`> ${p_sheet.comment}`, '');
    }
    c_lines.push(
        'Any fleet that can field the units below can fly this operation —',
        'capability namespaces are what each unit must advertise; the',
        'places are shapes the site still has to draw.',
        '',
    );

    c_lines.push('## Units needed', '');
    for (const [c_name, c_role] of Object.entries(p_sheet.roles)) {
        const c_bits = [
            `**${fn_fmtCount(c_role.count.min, c_role.count.max, c_role.vehicle)}**`,
            c_role.start === 'ground' ? 'starts on the ground' : 'starts airborne',
        ];
        if (c_role.auto_launch === true) c_bits.push('may launch unattended');
        if (c_role.sensor_only) c_bits.push('sensor missions only — a static unit may serve it');
        c_lines.push(`### ${c_name} — ${c_bits.join(', ')}`, '');

        const c_launch = fn_renderLaunch(p_sheet, c_name);
        if (c_launch !== undefined) c_lines.push(`- ${c_launch}`);
        const c_limits = fn_renderLimits(p_sheet, c_name);
        if (c_limits !== undefined) c_lines.push(`- ${c_limits}`);
        if (c_role.capabilities.length === 0) {
            c_lines.push('- no module capabilities required');
        } else {
            for (const c_cap of c_role.capabilities) {
                c_lines.push(fn_renderCap(c_cap));
            }
        }
        c_lines.push('');
    }

    const c_places = Object.entries(p_sheet.places);
    c_lines.push('## Places to draw', '');
    if (c_places.length === 0) {
        c_lines.push('- none — the operation carries its own geometry', '');
    } else {
        for (const [c_name, c_p] of c_places) {
            const c_kind = [c_p.type, c_p.hint !== undefined ? `(${c_p.hint})` : '']
                .filter((s) => s !== '' && s !== undefined).join(' ');
            const c_why = c_p.because.length > 0
                ? ` — ${c_p.because.map(fn_becauseWhere).join('; ')}`
                : '';
            c_lines.push(`- **${c_name}** — ${c_kind}${c_why}`);
        }
        c_lines.push('');
    }

    c_lines.push('## Operator duties', '');
    if (p_sheet.operator_duties.length === 0) {
        c_lines.push('- none — the operation runs unattended', '');
    } else {
        for (const c_d of p_sheet.operator_duties) {
            c_lines.push(fn_renderDuty(c_d));
        }
        c_lines.push('');
    }

    if (p_sheet.inputs.length > 0) {
        c_lines.push('## Bind-time inputs', '');
        for (const c_i of p_sheet.inputs) {
            const c_bits = [c_i.kind, c_i.role !== undefined ? `role '${c_i.role}'` : '',
                c_i.why ?? ''].filter((s) => s !== '' && s !== undefined).join(' — ');
            c_lines.push(`- **${c_i.name}**${c_bits !== '' ? ` — ${c_bits}` : ''}`);
        }
        c_lines.push('');
    }

    return c_lines.join('\n');
}
