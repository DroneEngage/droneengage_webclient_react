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
import React from 'react';

import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { fn_deriveRequirements } from '../../../js/core/mission/requirements/requirements';
import { fn_writeDemission } from '../../../js/core/mission/package_file/demission';
import i18n from '../../../js/i18n.js';
import '../../../css/planning/jsc_requirements_view.css';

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

/** one capability row: ns chip + what it needs, REQ markers, then who uses it. */
class ClssReqCap extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_refused: null };
    }

    /** REQ-001's fix: the author declares the used capability on the role. */
    fn_declare() {
        const { p_roleName, p_cap } = this.props;
        const c_requires = js_opStore.fn_getSnapshot().op?.roles?.[p_roleName]?.requires ?? [];
        const c_res = js_opStore.fn_dispatch({
            type: 'setRoleField', role: p_roleName, field: 'requires',
            value: [...c_requires, p_cap.ns],
        });
        this.setState({ m_refused: c_res.ok === true ? null : (c_res.errors?.[0]?.message ?? '') });
    }

    render() {
        const { p_cap } = this.props;
        const c_uses = p_cap.because.filter(
            (b) => b.mission !== undefined || b.step !== undefined);
        const c_bits = [];
        const d = p_cap.detail ?? {};
        if (d.actions?.length > 0) c_bits.push(d.actions.join(', '));
        if (d.events?.length > 0) c_bits.push(`${fn_T('reqCapEvents', 'events')} ${d.events.join(', ')}`);
        if (d.resources?.length > 0) c_bits.push(`${fn_T('reqCapResources', 'resources')} ${d.resources.join(', ')}`);
        if (d.classes?.length > 0) c_bits.push(`${fn_T('reqCapClasses', 'classes')} ${d.classes.join(', ')}`);
        if (d.cam !== undefined) c_bits.push(`cam ${d.cam}`);
        return (
            <li className="req-cap" data-role="req-cap" data-ns={p_cap.ns}>
                <div>
                    <span className="req-chip req-chip-ns">{p_cap.ns}</span>
                    {c_bits.length > 0 ? <span className="req-cap-what">{c_bits.join(' · ')}</span> : null}
                </div>
                {c_uses.length === 0
                    ? <div className="req-warn">{fn_T('reqDeclaredUnused', 'declared in requires — no step uses it')}</div>
                    : (p_cap.declared !== true
                        ? <div className="req-err">
                            {fn_T('reqUsedUndeclared', 'used — not declared in requires')}
                            <button type="button" className="btn btn-sm btn-outline-info py-0 ms-2"
                                data-role="req-declare" data-ns={p_cap.ns}
                                onClick={() => this.fn_declare()}>
                                {fn_T('reqDeclareCap', 'add to requires')}</button>
                            {this.state.m_refused !== null
                                ? <div data-role="req-declare-refused">{this.state.m_refused}</div> : null}
                        </div>
                        : null)}
                {c_uses.length > 0
                    ? <div className="req-cap-because" data-role="req-cap-because">
                        <span className="req-k">{fn_T('reqUsedBy', 'used by')}</span>
                        {c_uses.map((b, i) => (
                            <span key={i}>{i > 0 ? '; ' : ''}{b.what}{fn_becauseTail(b)}</span>))}
                    </div>
                    : null}
            </li>
        );
    }
}

class ClssReqRole extends React.Component {
    render() {
        const { p_name, p_role, p_findings } = this.props;
        const c_static = p_role.vehicle === 'static';
        const c_count = p_role.count.min === p_role.count.max
            ? p_role.count.min : `${p_role.count.min}-${p_role.count.max}`;
        const c_tags = [];
        // a static unit never flies: its start state is meaningless
        if (!c_static) {
            c_tags.push(p_role.start === 'ground'
                ? fn_T('reqStartGround', 'starts on the ground')
                : fn_T('reqStartAir', 'starts airborne'));
        }
        if (p_role.auto_launch === true) c_tags.push(fn_T('reqAutoLaunch', 'may launch unattended'));
        if (p_role.sensor_only === true) {
            c_tags.push(c_static
                ? fn_T('reqSensorOnlyShort', 'sensor only')
                : fn_T('reqSensorOnly', 'sensor missions only — a static unit may serve it'));
        }

        // label/value facts — unknown (n/a) limits are left out, not printed
        const c_lim = p_role.limits ?? {};
        const c_facts = [];
        if (c_lim.endurance_s !== null && c_lim.endurance_s !== undefined) {
            c_facts.push([fn_T('reqLimEndurance', 'endurance'), `≥ ~${fn_fmtSecs(c_lim.endurance_s)}`]);
        }
        if (c_lim.range_m !== null && c_lim.range_m !== undefined) {
            c_facts.push([fn_T('reqLimRange', 'range'), `≥ ~${fn_fmtMeters(c_lim.range_m)}`]);
        }
        if (c_lim.min_bat !== null && c_lim.min_bat !== undefined) {
            c_facts.push([fn_T('reqLimBattery', 'battery'), `≥ ${c_lim.min_bat}%`]);
        }
        if (c_lim.max_alt_m !== null && c_lim.max_alt_m !== undefined) {
            c_facts.push([fn_T('reqLimCeiling', 'ceiling'), fn_fmtMeters(c_lim.max_alt_m)]);
        }
        if (c_static) {
            c_facts.push([fn_T('reqPosition', 'position'), fn_T('reqPositionAtDeploy', 'checked at deploy')]);
        }

        return (
            <div className="req-card" data-role="req-role" data-role-name={p_name}>
                <div className="req-card-head">
                    <strong>{p_name}</strong>
                    <span className={'req-chip' + (c_static ? ' req-chip-static' : ' req-chip-vehicle')}>
                        {`${c_count} ${p_role.vehicle}`}</span>
                    {c_tags.map((t) => <span key={t} className="req-chip req-chip-tag">{t}</span>)}
                </div>
                {p_role.launch !== undefined && (
                    <div className="req-line" data-role="req-launch">
                        <span className="req-k">{fn_T('reqLaunchEnv', 'unattended launch envelope')}</span>
                        {[
                            `≤ ${fn_fmtMeters(p_role.launch.max_alt_m)}`,
                            `≤ ${fn_fmtMeters(p_role.launch.max_range_m)}`,
                            `≤ ${fn_fmtSecs(p_role.launch.max_flight_s)}`,
                        ].join(' · ')}
                    </div>)}
                {c_facts.length > 0 && (
                    <div className="req-facts" data-role="req-limits">
                        {c_facts.map(([k, v]) => (
                            <React.Fragment key={k}>
                                <span className="req-k">{k}</span><span>{v}</span>
                            </React.Fragment>))}
                    </div>)}
                {p_findings.map((f, i) => (
                    <div key={i} className={f.sev === 'error' ? 'req-err' : 'req-warn'}
                        data-role="req-finding" data-rule={f.rule}>
                        {f.msg}
                    </div>))}
                <ul className="list-unstyled mb-0" data-role="req-caps">
                    {(p_role.capabilities ?? []).length === 0
                        ? <li className="req-muted">{fn_T('reqNoCaps', 'no module capabilities required')}</li>
                        : p_role.capabilities.map((c) => <ClssReqCap key={c.ns} p_cap={c} p_roleName={p_name} />)}
                </ul>
            </div>
        );
    }
}

export class ClssRequirementsView extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_update: 0 };
        this.m_flag_mounted = false;
        this.m_opUnsub = null;
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const me = this;
        this.m_opUnsub = js_opStore.fn_subscribe(() => {
            if (me.m_flag_mounted === false) return;
            me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
        });
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        if (this.m_opUnsub !== null) {
            this.m_opUnsub();
            this.m_opUnsub = null;
        }
    }

    render() {
        const c_state = js_opStore.fn_getSnapshot();
        const c_op = c_state.op;
        const c_findings = c_state.checks?.findings ?? [];

        let c_sheet = null;
        if (c_op !== null && c_op !== undefined) {
            try { c_sheet = fn_deriveRequirements(c_op); } catch { c_sheet = null; }
        }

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

        const c_roleList = Object.values(c_sheet.roles);
        const c_byVehicle = {};
        for (const r of c_roleList) c_byVehicle[r.vehicle] = (c_byVehicle[r.vehicle] ?? 0) + r.count.max;
        const c_unitSummary = c_roleList.length === 0 ? fn_T('reqNone', 'none')
            : Object.entries(c_byVehicle).map(([v, n]) => `${n} ${v}`).join(', ');
        const c_modules = [...new Set(c_roleList.flatMap(
            (r) => (r.capabilities ?? []).map((c) => c.ns)))].sort();
        const c_placeCount = Object.keys(c_sheet.places).length;

        return (
            <div className="req-view css_margin_top_small pe-2" data-role="requirements-view">
                <div className="d-flex align-items-center mb-1">
                    <h6 className="mb-0 me-2">{fn_T('reqTitle', 'Mission requirements')}</h6>
                    <button type="button" className="btn btn-sm btn-outline-info py-0"
                        data-role="req-export"
                        title={fn_T('reqExportTip', 'download a .demission package — the operation plus this sheet')}
                        onClick={() => fn_downloadDemission(c_op)}>
                        {fn_T('reqExport', 'export .demission')}</button>
                </div>
                {c_op.comment !== undefined
                    ? <p className="req-muted mb-2">{c_op.comment}</p> : null}

                {/* one-line summary; empty sections live here instead of as headings */}
                <div className="req-summary" data-role="req-summary">
                    <div><span className="req-k">{fn_T('reqUnits', 'Units needed')}</span>
                        <span>{c_unitSummary}</span></div>
                    <div><span className="req-k">{fn_T('reqModules', 'Modules')}</span>
                        <span>{c_modules.length > 0 ? c_modules.join(', ') : fn_T('reqNone', 'none')}</span></div>
                    <div><span className="req-k">{fn_T('reqPlaces', 'Places to draw')}</span>
                        <span>{c_placeCount > 0 ? c_placeCount : fn_T('reqNone', 'none')}</span></div>
                    <div><span className="req-k">{fn_T('reqDuties', 'Operator duties')}</span>
                        <span>{c_sheet.operator_duties.length > 0
                            ? c_sheet.operator_duties.length
                            : fn_T('reqNoDutiesShort', 'none · runs unattended')}</span></div>
                    <div><span className="req-k">{fn_T('reqInputs', 'Bind-time inputs')}</span>
                        <span>{c_sheet.inputs.length > 0 ? c_sheet.inputs.length : fn_T('reqNone', 'none')}</span></div>
                </div>

                <div className="req-roles">
                    {Object.entries(c_sheet.roles).map(([c_name, c_role]) => (
                        <ClssReqRole key={c_name} p_name={c_name} p_role={c_role}
                            p_findings={c_findingsByRole[c_name] ?? []} />))}
                </div>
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

                {c_placeCount > 0 && (<>
                    <h6 className="mt-3">{fn_T('reqPlaces', 'Places to draw')}</h6>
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
                        </ul>
                </>)}

                {c_sheet.operator_duties.length > 0 && (<>
                    <h6 className="mt-3">{fn_T('reqDuties', 'Operator duties')}</h6>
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
                        </ul>
                </>)}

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
}
