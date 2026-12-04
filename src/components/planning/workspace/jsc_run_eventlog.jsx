/**
 * TASK-P6-07 — ClssRunEventLog: the Run tab's event log panel.
 *
 * Every 1090 event the GCS saw for the run (run.events — including the
 * sys.* bus traffic) plus the operator-action marks js_gcsJournal feeds
 * through the run store ('operator' rows, src 'gcs'). Columns: fleet
 * time, source unit/role, event, payload summary, target. Filters:
 * unit, role, kind (all / events / sys / operator), event name, and a
 * free-text search. Auto-scrolls to the newest row unless paused;
 * the CSV export writes the currently filtered rows.
 */
import React from 'react';
import Draggable from 'react-draggable';

import ClssDialogBase from '../../dialogs/jsc_dialog_base.jsx';

import i18n from '../../../js/i18n.js';
import { js_fleetRoster } from '../../../js/fleet/js_fleetRoster.js';

const C_MAX_ROWS = 500;    // rendered rows cap (older stay in the store)

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** HH:MM:SS.mmm of the mark's stamp (fleet or local epoch ms). */
function fn_markTime(p_mark) {
    const d = new Date(p_mark.t_ms);
    if (isNaN(d.getTime())) return '—';
    return d.toISOString().slice(11, 23);
}

function fn_markKind(p_mark) {
    if (p_mark.name === 'operator') return 'operator';
    return (p_mark.name.indexOf('sys.') === 0) ? 'sys' : 'event';
}

export class ClssRunEventLog extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_unit: '',
            m_role: '',
            m_kind: '',
            m_name: '',
            m_search: '',
            m_pause: false,
        };
        this.m_bodyRef = React.createRef();
        this.fn_csv = this.fn_csv.bind(this);
    }

    /** auto-scroll to the newest row unless paused */
    componentDidUpdate() {
        if (this.state.m_pause === true) return;
        const el = this.m_bodyRef.current;
        if (el !== null) el.scrollTop = el.scrollHeight;
    }

    fn_roleOf(p_src) {
        const c_run = this.props.p_run;
        const u = (c_run !== null && c_run !== undefined)
            ? c_run.units.get(p_src) : undefined;
        return u !== undefined
            ? (u.status.role ?? u.roster?.role ?? '') : '';
    }

    /** the filtered rows (newest last), capped at C_MAX_ROWS. */
    fn_rows(c_events) {
        const { m_unit, m_role, m_kind, m_name, m_search } = this.state;
        const search = m_search.trim().toLowerCase();
        const name = m_name.trim().toLowerCase();
        const out = [];
        for (const e of c_events) {
            const kind = fn_markKind(e);
            if (m_kind !== '' && kind !== m_kind) continue;
            if (m_unit !== '' && e.src !== m_unit) continue;
            const role = this.fn_roleOf(e.src);
            if (m_role !== '' && role !== m_role) continue;
            if (name !== '' && e.name.toLowerCase().indexOf(name) < 0) continue;
            if (search !== '' &&
                (e.src + ' ' + e.name + ' ' + e.summary + ' ' + e.tgt)
                    .toLowerCase().indexOf(search) < 0) continue;
            out.push({ e, kind, role });
        }
        return out.length > C_MAX_ROWS ? out.slice(out.length - C_MAX_ROWS) : out;
    }

    /** the CSV export writes the currently filtered rows. */
    fn_csv() {
        const c_run = this.props.p_run;
        const c_events = (c_run !== null && c_run !== undefined) ? c_run.events : [];
        const rows = this.fn_rows(c_events);
        const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = ['time,clock,unit,role,kind,event,target,summary'];
        for (const r of rows) {
            lines.push([
                fn_markTime(r.e), r.e.clock,
                js_fleetRoster.fn_unitName(r.e.src), r.role, r.kind,
                r.e.name, r.e.tgt, r.e.summary,
            ].map(esc).join(','));
        }
        const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `run-${(c_run !== null ? c_run.run_id : '').slice(0, 8)}-events.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }

    render() {
        const c_run = this.props.p_run;
        const c_events = (c_run !== null && c_run !== undefined) ? c_run.events : [];
        const c_rows = this.fn_rows(c_events);

        // the filter choices come from the unfiltered stream
        const c_units = new Set();
        const c_roles = new Set();
        for (const e of c_events) {
            c_units.add(e.src);
            const r = this.fn_roleOf(e.src);
            if (r !== '') c_roles.add(r);
        }

        const c_selStyle = { fontSize: '11px', width: 'auto' };
        const { m_unit, m_role, m_kind, m_name, m_search, m_pause } = this.state;
        return (
            // no own frame/title — the float's card+header carry them
            <div data-role="run-eventlog">
                <div className="d-flex flex-wrap align-items-center gap-1"
                    data-role="run-eventlog-filters">
                    <select className="form-select form-select-sm py-0" style={c_selStyle}
                        aria-label={fn_T('runLogUnit', 'unit')}
                        data-role="run-log-unit"
                        value={m_unit} onChange={(e) => this.setState({ m_unit: e.target.value })}>
                        <option value="">{fn_T('runLogUnitAll', 'all units')}</option>
                        {[...c_units].sort().map((u) => (
                            <option key={u} value={u}>{js_fleetRoster.fn_unitName(u)}</option>))}
                    </select>
                    <select className="form-select form-select-sm py-0" style={c_selStyle}
                        aria-label={fn_T('runLogRole', 'role')}
                        data-role="run-log-role"
                        value={m_role} onChange={(e) => this.setState({ m_role: e.target.value })}>
                        <option value="">{fn_T('runLogRoleAll', 'all roles')}</option>
                        {[...c_roles].sort().map((r) => (<option key={r} value={r}>{r}</option>))}
                    </select>
                    <select className="form-select form-select-sm py-0" style={c_selStyle}
                        aria-label={fn_T('runLogKind', 'kind')}
                        data-role="run-log-kind"
                        value={m_kind} onChange={(e) => this.setState({ m_kind: e.target.value })}>
                        <option value="">{fn_T('runLogKindAll', 'all kinds')}</option>
                        <option value="event">{fn_T('runLogKindEvent', 'events')}</option>
                        <option value="sys">sys.*</option>
                        <option value="operator">{fn_T('runLogKindOp', 'operator')}</option>
                    </select>
                    <input type="text" className="form-control form-control-sm py-0"
                        style={{ fontSize: '11px', width: '110px' }}
                        placeholder={fn_T('runLogEvent', 'event name')}
                        aria-label={fn_T('runLogEvent', 'event name')}
                        data-role="run-log-name"
                        value={m_name} onChange={(e) => this.setState({ m_name: e.target.value })} />
                    <input type="text" className="form-control form-control-sm py-0"
                        style={{ fontSize: '11px', width: '130px' }}
                        placeholder={fn_T('runLogSearch', 'search')}
                        aria-label={fn_T('runLogSearch', 'search')}
                        data-role="run-log-search"
                        value={m_search} onChange={(e) => this.setState({ m_search: e.target.value })} />
                    <label className="text-muted d-inline-flex align-items-center gap-1"
                        style={{ fontSize: '11px' }}>
                        <input type="checkbox" data-role="run-log-pause"
                            checked={m_pause}
                            onChange={(e) => this.setState({ m_pause: e.target.checked })} />
                        {fn_T('runLogPause', 'pause scroll')}
                    </label>
                    <span className="text-muted" style={{ fontSize: '11px' }}
                        data-role="run-log-count">
                        {c_rows.length}/{c_events.length}
                    </span>
                </div>
                <div ref={this.m_bodyRef} data-role="run-eventlog-body"
                    style={{ maxHeight: '220px', overflowY: 'auto', fontSize: '11px' }}>
                    <table className="table table-sm table-dark mb-0">
                        <thead className="sticky-top">
                            <tr>
                                <th>{fn_T('runLogColT', 'time')}</th>
                                <th>{fn_T('runLogColUnit', 'unit')}</th>
                                <th>{fn_T('runLogColRole', 'role')}</th>
                                <th>{fn_T('runLogColEvent', 'event')}</th>
                                <th>{fn_T('runLogColSummary', 'payload')}</th>
                                <th>{fn_T('runLogColTgt', 'target')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {c_rows.map((r, i) => (
                                <tr key={i} data-role="run-log-row" data-kind={r.kind}>
                                    <td className="text-muted text-nowrap">
                                        {fn_markTime(r.e)}{r.e.clock === 'local' ? ' ≈' : ''}</td>
                                    <td>{r.e.src === 'gcs' ? 'gcs' : js_fleetRoster.fn_unitName(r.e.src)}</td>
                                    <td className="text-muted">{r.role || '—'}</td>
                                    <td className={r.kind === 'sys' ? 'text-muted'
                                        : (r.kind === 'operator' ? 'text-warning' : 'txt-theme-aware')}>
                                        {r.e.name}{r.e.relayed === true ? ' ↩' : ''}</td>
                                    <td className="text-muted text-truncate"
                                        style={{ maxWidth: '360px' }}>{r.e.summary}</td>
                                    <td className="text-muted">{r.e.tgt || ''}</td>
                                </tr>))}
                            {c_rows.length === 0 && (
                                <tr data-role="run-log-empty">
                                    <td colSpan="6" className="text-muted">
                                        {fn_T('runLogEmpty', 'no events yet')}</td>
                                </tr>)}
                        </tbody>
                    </table>
                </div>
            </div>
        );
    }
}

/** Non-modal draggable container for the run event log. */
export class ClssRunEventLogDialog extends ClssDialogBase {
    constructor(props) {
        super(props);
        this.m_logRef = React.createRef();
        this.m_eventlogRef = React.createRef();
    }

    componentDidMount() {
        this.modalRef = this.m_logRef;
        super.componentDidMount();
    }

    fn_getCurrentPartyID() {
        return null;
    }

    fn_closeDialog() {
        if (this.m_logRef.current !== null) {
            this.m_logRef.current.style.opacity = '';
        }
        if (this.props.p_onClose) this.props.p_onClose();
    }

    fn_logCsv() {
        if (this.m_eventlogRef.current !== null) this.m_eventlogRef.current.fn_csv();
    }

    render() {
        const csvButton = (
            <button type="button"
                className="btn btn-sm btn-link text-dark float-end p-0 ms-2"
                data-role="run-log-csv"
                title={fn_T('runLogCsvTip', 'export the filtered rows as csv')}
                aria-label={fn_T('runLogCsvTip', 'export the filtered rows as csv')}
                onClick={() => this.fn_logCsv()}>
                {fn_T('runLogCsv', 'csv')}
            </button>);

        return (
            <Draggable nodeRef={this.m_logRef}
                handle=".js-draggable-handle"
                cancel="button, input, textarea, select, option, a">
                <div ref={this.m_logRef} className="card run-eventlog-float txt-theme-aware shadow"
                    data-role="run-eventlog-float">
                    {this.fn_renderDialogHeader(fn_T('runLogTitle', 'event log'), false, csvButton)}
                    {this.state.isMinimized !== true && (
                        <div className="card-body p-1">
                            <ClssRunEventLog ref={this.m_eventlogRef} p_run={this.props.p_run} />
                        </div>)}
                </div>
            </Draggable>
        );
    }
}


export default ClssRunEventLog;
