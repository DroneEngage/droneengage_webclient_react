/**
 * TASK-P6-07 — ClssRunSectors: the Run tab's allocation sectors strip.
 *
 * One row per allocated sector (js_allocCoord's mirror of the sys.alloc.*
 * bus): aid, sector index, owner, lane coverage, and the takeover state.
 * An incomplete sector gets a Reassign button — confirmed, it sends the
 * P4B-06 operator release (1094 {a:"release", run, aid, index}) to the
 * sector's owner, whose de_comm emits the real sys.alloc.release and
 * withdraws the sector mission so the fleet's takeover machinery can
 * reassign the remaining lanes.
 *
 * Hidden while a replay cursor is set (p_now) — actions are live-only.
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { js_allocCoord } from '../../../js/fleet/js_allocCoord.js';
import { js_fleetRoster } from '../../../js/fleet/js_fleetRoster.js';
import { js_operatorActions } from '../../../js/fleet/js_operatorActions.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

export class ClssRunSectors extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_update: 0 };
        this.fn_update = this.fn_update.bind(this);
    }

    /** EE_allocUpdated — the alloc mirror updates off the 1090 bus,
     *  not the run store, so the strip repaints on every envelope. */
    fn_update() {
        this.setState((s) => ({ m_update: s.m_update + 1 }));
    }

    render() {
        const c_run = this.props.p_run;
        return (
            <React.Fragment>
                <EventBridge eventName={js_event.EE_allocUpdated} onEvent={this.fn_update} />
                {this.fn_render(c_run)}
            </React.Fragment>
        );
    }

    fn_render(c_run) {
        if (c_run === null || c_run === undefined) return null;
        const c_allocs = js_allocCoord.fn_allocations()
            .filter((a) => a.run === c_run.run_id);
        if (c_allocs.length === 0) return null;
        const c_replay = (typeof this.props.p_now === 'number');

        const c_rows = [];
        for (const a of c_allocs) {
            for (const sec of a.sectors) {
                c_rows.push({ aid: a.aid, sec });
            }
        }
        if (c_rows.length === 0) return null;

        return (
            <div className="mb-2 p-1 border rounded" data-role="run-sectors">
                <div className="text-muted" style={{ fontSize: '11px' }}
                    data-role="run-sectors-title">
                    {fn_T('runSectors', 'sectors')}
                </div>
                {c_rows.map((r) => {
                    const sec = r.sec;
                    const c_state = sec.complete === true
                        ? { cls: 'badge bg-success', text: fn_T('runSectorDone', 'done') }
                        : sec.orphan === true
                            ? { cls: 'badge bg-danger',
                                text: fn_T('runSectorOrphan', 'orphan ({{why}})', { why: sec.orphan_reason ?? '?' }) }
                            : { cls: 'badge bg-info text-dark', text: fn_T('runSectorLive', 'live') };
                    const c_owner = (sec.claimed_by ?? sec.owner) ?? '';
                    return (
                        <div key={`${r.aid}:${sec.index}`}
                            className="d-flex align-items-center gap-1 flex-wrap"
                            data-role="run-sector" data-aid={r.aid}
                            data-index={sec.index}>
                            <span className="txt-theme-aware" style={{ fontSize: '11px' }}>
                                {r.aid.slice(0, 8)}:{sec.index}
                            </span>
                            <span className={c_state.cls} data-role="run-sector-state">
                                {c_state.text}</span>
                            <span className="text-muted" style={{ fontSize: '11px' }}>
                                {c_owner !== ''
                                    ? js_fleetRoster.fn_unitName(c_owner)
                                    : '—'}
                                {sec.takeover !== null && sec.takeover !== undefined &&
                                    ` (tko ${sec.takeover.by ?? ''})`}
                            </span>
                            <span className="text-muted" style={{ fontSize: '11px' }}
                                data-role="run-sector-progress">
                                {sec.done_n}{sec.total !== null && sec.total !== undefined
                                    ? `/${sec.total}` : ''}
                                {sec.pct !== null && ` ${sec.pct}%`}
                            </span>
                            {c_replay !== true && sec.complete !== true && c_owner !== '' && (
                                <button type="button"
                                    className="btn btn-sm btn-outline-warning py-0 px-1"
                                    style={{ fontSize: '11px' }}
                                    data-role="run-sector-reassign"
                                    title={fn_T('runSectorReassignTip', 'release the sector — the remaining lanes are taken over')}
                                    onClick={() => fn_do_modal_confirmation(
                                        fn_T('runSectorReassign', 'reassign sector') +
                                            ` ${r.aid.slice(0, 8)}:${sec.index}?`,
                                        fn_T('runSectorReassignMsg',
                                            'the owner releases it; another unit takes over the remaining lanes'),
                                        (p_ok) => {
                                            if (p_ok !== true) return;
                                            js_operatorActions.fn_releaseSector(
                                                c_run.run_id, r.aid, sec.index, c_owner);
                                        })}>
                                    {fn_T('runSectorReassign', 'reassign')}
                                </button>)}
                        </div>);
                })}
            </div>
        );
    }
}

export default ClssRunSectors;
