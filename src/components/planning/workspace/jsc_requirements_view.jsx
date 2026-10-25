/**
 * MP-0340 (MR-E1) — ClssRequirementsView: the Requirements tab.
 *
 * The live de.requirements/1 sheet of the open operation — re-derived
 * from the store's op on every render, so mission edits show
 * immediately. The MR-A3 consistency findings (REQ-001 used-but-
 * undeclared, REQ-002 declared-but-unused) render inline on the role
 * they belong to, and 'export .demission' (MR-D1) ships the whole
 * package. Works with zero units online — the sheet never reads the
 * fleet.
 */
import React, { useMemo } from 'react';

import { useOpStore } from '../../../js/hooks/useOpStore.js';
import { fn_deriveRequirements } from '../../../js/core/mission/requirements/requirements';
import { fn_writeDemission } from '../../../js/core/mission/package_file/demission';
import i18n from '../../../js/i18n.js';

function fn_T(p_key, p_default, p_params) {
    return i18n.t(p_key, {
        ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_params ?? {}),
    });
}

const C_DUTY_LABEL = {
    approve_activation: 'reqDutyApprove',
    veto_window: 'reqDutyVeto',
    approve_launch: 'reqDutyLaunch',
    start_mission: 'reqDutyStart',
    hold_gate: 'reqDutyGate',
    fire_event: 'reqDutyFire',
    ack_assumption: 'reqDutyAck',
};

const C_DUTY_DEFAULT = {
    approve_activation: 'approve mission activation',
    veto_window: 'auto-activation veto window',
    approve_launch: 'approve unattended launch',
    start_mission: 'start a mission manually',
    hold_gate: 'release an operator checkpoint',
    fire_event: 'fire an event manually',
    ack_assumption: 'acknowledge an assumption',
};

/** '90' -> '1m 30s' */
function fn_fmtSecs(p_s) {
    const c_m = Math.floor(p_s / 60);
    const c_r = p_s % 60;
    return c_m > 0 ? `${c_m}m ${c_r}s` : `${p_s}s`;
}

function fn_fmtMeters(p_m) {
    return p_m >= 1000 ? `${(p_m / 1000).toFixed(p_m % 1000 === 0 ? 0 : 1)} km` : `${p_m} m`;
}

/** because provenance: "'warn' step 'flash'" */
function fn_becauseTail(p_b) {
    if (p_b.mission !== undefined) {
        return ` — '${p_b.mission}'${p_b.step !== undefined ? ` '${p_b.step}'` : ''}`;
    }
    return p_b.step !== undefined ? ` — '${p_b.step}'` : '';
}

function fn_downloadDemission(p_op) {
    const c_zip = fn_writeDemission(p_op);
    const c_blob = new Blob([c_zip], { type: 'application/zip' });
    const c_url = URL.createObjectURL(c_blob);
    const c_a = document.createElement('a');
    c_a.href = c_url;
    c_a.download = `${p_op.op}.demission`;
    document.body.appendChild(c_a);
    c_a.click();
    c_a.remove();
    URL.revokeObjectURL(c_url);
}

/** one capability row: ns badge, REQ markers, detail, because list. */
function ClssReqCap({ p_cap }) {
    const c_uses = p_cap.because.filter(
        (b) => b.mission !== undefined || b.step !== undefined);
    const c_bits = [];
    const d = p_cap.detail ?? {};
    if (d.actions?.length > 0) c_bits.push(`actions: ${d.actions.join(', ')}`);
    if (d.events?.length > 0) c_bits.push(`events: ${d.events.join(', ')}`);
    if (d.resources?.length > 0) c_bits.push(`resources: ${d.resources.join(', ')}`);
    if (d.classes?.length > 0) c_bits.push(`classes: ${d.classes.join(', ')}`);
    if (d.cam !== undefined) c_bits.push(`cam: ${d.cam}`);
    return (
        <li className="mb-1" data-role="req-cap" data-ns={p_cap.ns}>
            <span className="badge bg-secondary me-1">{p_cap.ns}</span>
            {c_uses.length === 0
                ? <em className="text-warning small me-1">{fn_T('reqDeclaredUnused', 'declared in requires — no step uses it')}</em>
                : (p_cap.declared !== true
                    ? <em className="text-danger small me-1">{fn_T('reqUsedUndeclared', 'used — not declared in requires')}</em>
                    : null)}
            {c_bits.length > 0 ? <span className="text-muted small me-1">{c_bits.join('; ')}</span> : null}
            {c_uses.length > 0
                ? <span className="small" data-role="req-cap-because">
                    {c_uses.map((b, i) => (
                        <span key={i}>{i > 0 ? '; ' : ''}{b.what}{fn_becauseTail(b)}</span>))}
                </span>
                : null}
        </li>
    );
}

function ClssReqRole({ p_name, p_role, p_findings }) {
    const c_bits = [`${p_role.count.min === p_role.count.max
        ? p_role.count.min : `${p_role.count.min}-${p_role.count.max}`} ${p_role.vehicle}`];
    c_bits.push(p_role.start === 'ground'
        ? fn_T('reqStartGround', 'starts on the ground')
        : fn_T('reqStartAir', 'starts airborne'));
    if (p_role.auto_launch === true) c_bits.push(fn_T('reqAutoLaunch', 'may launch unattended'));
    if (p_role.sensor_only === true) {
        c_bits.push(fn_T('reqSensorOnly', 'sensor missions only — a static unit may serve it'));
    }

    const c_lim = p_role.limits ?? {};
    const c_limParts = [
        c_lim.endurance_s !== null && c_lim.endurance_s !== undefined
            ? `${fn_T('reqLimEndurance', 'endurance')} ≥ ~${fn_fmtSecs(c_lim.endurance_s)}`
            : `${fn_T('reqLimEndurance', 'endurance')} ${fn_T('reqNA', 'n/a')}`,
        c_lim.range_m !== null && c_lim.range_m !== undefined
            ? `${fn_T('reqLimRange', 'range')} ≥ ~${fn_fmtMeters(c_lim.range_m)}`
            : `${fn_T('reqLimRange', 'range')} ${fn_T('reqNA', 'n/a')}`,
    ];
    if (c_lim.min_bat !== null && c_lim.min_bat !== undefined) {
        c_limParts.push(`${fn_T('reqLimBattery', 'battery')} ≥ ${c_lim.min_bat}%`);
    }
    if (c_lim.max_alt_m !== null && c_lim.max_alt_m !== undefined) {
        c_limParts.push(`${fn_T('reqLimCeiling', 'ceiling')} ${fn_fmtMeters(c_lim.max_alt_m)}`);
    }

    return (
        <div className="border rounded p-2 mb-2" data-role="req-role" data-role-name={p_name}>
            <div className="d-flex align-items-baseline flex-wrap">
                <strong className="me-2">{p_name}</strong>
                <span className="text-muted small">{c_bits.join(' · ')}</span>
            </div>
            {p_role.launch !== undefined && (
                <div className="small text-muted mt-1" data-role="req-launch">
                    {fn_T('reqLaunchEnv', 'unattended launch envelope')}: {[
                        `≤ ${fn_fmtMeters(p_role.launch.max_alt_m)}`,
                        `≤ ${fn_fmtMeters(p_role.launch.max_range_m)}`,
                        `≤ ${fn_fmtSecs(p_role.launch.max_flight_s)}`,
                    ].join(' · ')}
                </div>)}
            <div className="small text-muted mt-1" data-role="req-limits">
                {c_limParts.join(' · ')}
            </div>
            {p_findings.map((f, i) => (
                <div key={i}
                    className={`small mt-1 ${f.sev === 'error' ? 'text-danger' : 'text-warning'}`}
                    data-role="req-finding" data-rule={f.rule}>
                    {f.msg}
                </div>))}
            <ul className="list-unstyled mb-0 mt-1" data-role="req-caps">
                {(p_role.capabilities ?? []).length === 0
                    ? <li className="text-muted small">{fn_T('reqNoCaps', 'no module capabilities required')}</li>
                    : p_role.capabilities.map((c) => <ClssReqCap key={c.ns} p_cap={c} />)}
            </ul>
        </div>
    );
}

export function ClssRequirementsView() {
    const c_state = useOpStore();
    const c_op = c_state.op;
    const c_findings = c_state.checks?.findings ?? [];

    const c_sheet = useMemo(() => {
        if (c_op === null || c_op === undefined) return null;
        try { return fn_deriveRequirements(c_op); } catch { return null; }
    }, [c_op]);

    if (c_sheet === null) {
        return <p className="text-muted css_margin_top_small" data-role="req-empty">
            {fn_T('reqNoOp', 'no operation loaded')}</p>;
    }

    const c_reqFindings = c_findings.filter(
        (f) => typeof f.rule === 'string' && f.rule.startsWith('REQ-'));
    const c_findingsByRole = {};
    for (const f of c_reqFindings) {
        const c_r = f.where?.role ?? '';
        (c_findingsByRole[c_r] ??= []).push(f);
    }

    return (
        <div className="css_margin_top_small pe-2" data-role="requirements-view">
            <div className="d-flex align-items-center mb-2">
                <h6 className="mb-0 me-2">{fn_T('reqTitle', 'Mission requirements')}</h6>
                <button type="button" className="btn btn-sm btn-outline-info py-0"
                    data-role="req-export"
                    title={fn_T('reqExportTip', 'download a .demission package — the operation plus this sheet')}
                    onClick={() => fn_downloadDemission(c_op)}>
                    {fn_T('reqExport', 'export .demission')}</button>
            </div>
            {c_op.comment !== undefined
                ? <p className="text-muted small">{c_op.comment}</p> : null}

            <h6 className="mt-2">{fn_T('reqUnits', 'Units needed')}</h6>
            {Object.entries(c_sheet.roles).map(([c_name, c_role]) => (
                <ClssReqRole key={c_name} p_name={c_name} p_role={c_role}
                    p_findings={c_findingsByRole[c_name] ?? []} />))}
            {Object.keys(c_findingsByRole).filter((r) => c_sheet.roles[r] === undefined)
                .length > 0 && (
                <div data-role="req-findings-global">
                    {c_reqFindings.filter((f) => f.where?.role === undefined
                        || c_sheet.roles[f.where.role] === undefined)
                        .map((f, i) => (
                            <div key={i} className="small text-warning" data-role="req-finding">
                                {f.msg}
                            </div>))}
                </div>)}

            <h6 className="mt-3">{fn_T('reqPlaces', 'Places to draw')}</h6>
            {Object.keys(c_sheet.places).length === 0
                ? <p className="text-muted small">{fn_T('reqNoPlaces', 'none — the operation carries its own geometry')}</p>
                : (
                    <ul className="list-unstyled small" data-role="req-places">
                        {Object.entries(c_sheet.places).map(([c_name, c_p]) => (
                            <li key={c_name} data-role="req-place" data-place={c_name}>
                                <strong>{c_name}</strong>{' — '}
                                {c_p.type ?? ''}{c_p.hint !== undefined ? ` (${c_p.hint})` : ''}
                                {c_p.because.length > 0 && (
                                    <span className="text-muted">
                                        {' — '}{c_p.because.map((b) => `${b.what}${fn_becauseTail(b)}`).join('; ')}
                                    </span>)}
                            </li>))}
                    </ul>)}

            <h6 className="mt-3">{fn_T('reqDuties', 'Operator duties')}</h6>
            {c_sheet.operator_duties.length === 0
                ? <p className="text-muted small">{fn_T('reqNoDuties', 'none — the operation runs unattended')}</p>
                : (
                    <ul className="list-unstyled small" data-role="req-duties">
                        {c_sheet.operator_duties.map((d, i) => {
                            const c_scope = d.kind === 'fire_event'
                                ? `'${d.event}'`
                                : d.kind === 'ack_assumption'
                                    ? `'${d.id}'`
                                    : [d.role !== undefined ? `'${d.role}'` : '',
                                        d.mission !== undefined ? `'${d.mission}'` : '',
                                        d.step !== undefined ? `'${d.step}'` : '',
                                    ].filter((s) => s !== '').join(' ');
                            return (
                                <li key={i} data-role="req-duty" data-kind={d.kind}>
                                    <span className="badge bg-warning text-dark me-1">
                                        {fn_T(C_DUTY_LABEL[d.kind] ?? 'reqDuty', C_DUTY_DEFAULT[d.kind] ?? d.kind)}
                                    </span>
                                    {c_scope !== '' ? `${c_scope} — ` : ''}{d.why}
                                </li>);
                        })}
                    </ul>)}

            {c_sheet.inputs.length > 0 && (
                <>
                    <h6 className="mt-3">{fn_T('reqInputs', 'Bind-time inputs')}</h6>
                    <ul className="list-unstyled small" data-role="req-inputs">
                        {c_sheet.inputs.map((c_i) => (
                            <li key={c_i.name} data-role="req-input">
                                <strong>{c_i.name}</strong>
                                {[c_i.kind,
                                    c_i.role !== undefined ? `'${c_i.role}'` : '',
                                    c_i.why ?? '',
                                ].filter((s) => s !== '' && s !== undefined).join(' — ')}
                            </li>))}
                    </ul>
                </>)}
        </div>
    );
}
