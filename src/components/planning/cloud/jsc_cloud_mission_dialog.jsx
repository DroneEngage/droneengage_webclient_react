import React from 'react';
import { withTranslation } from 'react-i18next';

import * as js_session from '../../../js/state/session.js';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { fn_closeDialog as fn_closeDialogService } from '../../../js/app/dialogService.js';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import ClssModalDialogBase from '../../dialogs/jsc_modalDialog_base.jsx';

/**
 * TASK-P1F-02 — shared cloud mission picker for the planning page.
 *
 * One dialog serves both the v1 mission control bar (kind 'de_plan') and the
 * TASK-09 operation panel (kind 'de_operation'). It lists via the P1F-01
 * metadata listing (9010 {list:true}) — names/kinds/sizes only — then fetches
 * the full row with API_loadMission(missionId) when the user picks one.
 *
 * dialogProps:
 *   p_title          — header caption
 *   p_kind           — initial kind filter ('de_plan', 'de_operation', 'all')
 *   p_unitId         — unit scope for the listing (default '_general_')
 *   p_callback       — fn({kind, data, missionId, name}) on successful Load
 *   p_deleteCallback — optional fn(missionId) after a row is deleted
 *
 * Request correlation: every request carries this.m_rq; replies that carry an
 * rq of their own are ignored when it is not ours (two control bars / the op
 * panel can coexist). Replies without rq (old servers) are handled as today.
 *
 * Backward compatibility with pre-P1F-01 servers: a legacy {mission:[rows]}
 * reply is treated as the listing (kind assumed 'de_plan'); those rows carry
 * `data` inline so Load answers them without a second round-trip.
 */

const KIND_BADGE = {
    de_plan: 'bg-secondary',
    de_operation: 'bg-info',
    de_package: 'bg-warning text-dark',
    de_journal: 'bg-dark',
};

const KIND_FILTERS = ['all', 'de_plan', 'de_operation', 'de_package', 'de_journal'];

class ClssCloudMissionDialog extends ClssModalDialogBase {
    constructor(props) {
        super(props);
        this.state = {
            ...this.state,
            missions: [],
            kindFilter: 'all',
            selectedMissionId: null,
            m_loading: false,
            m_error: null,
        };
        this.p_callback = null;
        this.p_deleteCallback = null;
        this.p_unitId = '_general_';
        this.m_rq = null;
        this.m_flag_mounted = false;
        this.key = Math.random().toString();
    }

    componentDidMount() {
        super.componentDidMount();
        this.m_flag_mounted = true;
        if (this.props.dialogProps) this.fn_displayDialog(this, this.props.dialogProps);
    }

    componentWillUnmount() {
        if (this.modalRef.current) {
            this.modalRef.current.style.display = 'none';
        }
    }

    fn_displayDialog(p_me, p_params) {
        if (!p_me.m_flag_mounted || !p_params) return;

        p_me.p_callback = p_params.p_callback || null;
        p_me.p_deleteCallback = p_params.p_deleteCallback || null;
        p_me.p_unitId = p_params.p_unitId || '_general_';
        p_me.p_title = p_params.p_title || null;
        p_me.setState({
            missions: [],
            kindFilter: p_params.p_kind || 'all',
            selectedMissionId: null,
            m_loading: true,
            m_error: null,
            is_open: true,
            m_update: p_me.state.m_update + 1,
        });
        p_me.fn_requestList();
    }

    fn_requestList() {
        this.m_rq = 'rq' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        js_session.fn_getAndruavFacade().API_listMissions({ unitId: this.p_unitId, rq: this.m_rq });
    }

    /**
     * EE_Mission_Loaded handler — accepts replies carrying our rq, or no rq
     * at all (pre-P1F-01 servers do not echo it).
     */
    fn_onMissionLoaded(p_payload) {
        if (p_payload == null) return;
        if (p_payload.rq != null && p_payload.rq !== this.m_rq) return;

        const c_s = p_payload.s;
        if (typeof c_s === 'string' && c_s.startsWith('ERROR')) {
            this.setState({ m_loading: false, m_error: c_s.slice(5).replace(/^:/, ''), m_update: this.state.m_update + 1 });
            return;
        }

        if (p_payload.list === true) {
            // P1F-01 metadata rows — no inline data
            this.setState({
                missions: (p_payload.missions || []).map((m) => ({
                    missionId: m.missionId,
                    name: m.name,
                    kind: m.kind || 'de_plan',
                    unitId: m.unitId,
                    version: m.version,
                    size: m.size,
                    meta: m.meta,
                    updated_at: m.updated_at,
                })),
                m_loading: false,
                m_error: null,
                m_update: this.state.m_update + 1,
            });
            return;
        }

        if (Array.isArray(p_payload.mission)) {
            // Legacy all-rows reply (old server): rows carry data inline.
            this.setState({
                missions: p_payload.mission.map((m) => ({
                    missionId: m.id,
                    name: m.name,
                    kind: m.kind || 'de_plan',
                    unitId: m.unit_id,
                    version: m.version,
                    updated_at: m.updated_at,
                    data: m.data,
                })),
                m_loading: false,
                m_error: null,
                m_update: this.state.m_update + 1,
            });
            return;
        }

        if (p_payload.mission != null && typeof p_payload.mission === 'object') {
            // Single-row reply to a Load request — hand it to the caller.
            const m = p_payload.mission;
            this.fn_deliver({
                kind: m.kind || 'de_plan',
                data: m.data,
                missionId: m.missionId || m.id,
                name: m.name,
            });
            return;
        }

        if (p_payload.mission === null) {
            this.setState({ m_loading: false, m_error: 'mission not found', m_update: this.state.m_update + 1 });
        }
    }

    fn_deliver(p_result) {
        const cb = this.p_callback;
        this.fn_closeDialog();
        if (cb) cb(p_result);
    }

    fn_selectedMission() {
        return this.state.missions.find((m) => m.missionId === this.state.selectedMissionId) || null;
    }

    fn_onLoad() {
        const mission = this.fn_selectedMission();
        if (mission == null) return;

        if (mission.data !== undefined) {
            // Legacy listing carried the data inline — no second round-trip.
            this.fn_deliver({ kind: mission.kind, data: mission.data, missionId: mission.missionId, name: mission.name });
            return;
        }

        this.m_rq = 'rq' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        this.setState({ m_loading: true, m_error: null });
        js_session.fn_getAndruavFacade().API_loadMission(mission.unitId || this.p_unitId, mission.missionId, { rq: this.m_rq });
    }

    fn_onDelete(missionId) {
        const mission = this.state.missions.find((m) => m.missionId === missionId);
        if (mission == null) return;

        const missionName = mission.name || mission.missionId;

        // the dialog stack keeps this modal under the confirmation and
        // restores it when the confirmation closes
        fn_do_modal_confirmation('Delete Cloud Mission',
            `Are you sure you want to delete "${missionName}" from cloud storage?`,
            (p_ok) => {
                if (p_ok !== true) return;
                js_session.fn_getAndruavFacade().API_deleteMission(missionId);

                const remaining = this.state.missions.filter((m) => m.missionId !== missionId);
                this.setState({
                    missions: remaining,
                    selectedMissionId: this.state.selectedMissionId === missionId ? null : this.state.selectedMissionId,
                });

                if (this.p_deleteCallback) this.p_deleteCallback(missionId);
            }, 'YES', 'bg-danger txt-theme-aware');
    }

    fn_closeDialog() {
        fn_closeDialogService();
    }

    fn_formatDate(timestamp) {
        if (!timestamp) return '';
        try {
            const d = new Date(timestamp * 1000);
            return d.toLocaleDateString() + ' ' + d.toLocaleTimeString();
        } catch {
            return '';
        }
    }

    fn_formatSize(size) {
        if (size == null) return '';
        if (size < 1024) return size + ' B';
        return (size / 1024).toFixed(1) + ' KB';
    }

    render() {
        const { t } = this.props;
        const tFunc = t ? t : (key, defaultValue) => defaultValue || key;

        const c_visible = this.state.missions.filter(
            (m) => this.state.kindFilter === 'all' || m.kind === this.state.kindFilter
        );

        return this.fn_renderInPortal(
            <>
                {this.state.is_open && <div className="modal-backdrop fade show" style={{ zIndex: 1050 }}></div>}
                <EventBridge eventName={js_event.EE_Mission_Loaded} onEvent={(p) => this.fn_onMissionLoaded(p)} />
                <div
                    className={this.state.is_open ? 'modal fade show' : 'modal fade'}
                    style={{ display: this.state.is_open ? 'block' : 'none', zIndex: 1055 }}
                    id="cloud_mission_dialog"
                    ref={this.modalRef}
                    role="dialog"
                >
                    <div className="modal-dialog modal-lg">
                        <div className="modal-content">
                            {this.fn_renderDialogHeader(this.p_title || tFunc('home:modal.cloudMissions.title', 'Cloud Missions'), 'bg-info')}
                            <div className="modal-body text-white">
                                <div className="d-flex align-items-center mb-2">
                                    <label className="form-label small text-muted me-2 mb-0" htmlFor="cloudKindFilter">
                                        {tFunc('home:modal.cloudMissions.kind', 'Kind')}
                                    </label>
                                    <select
                                        id="cloudKindFilter"
                                        className="form-select form-select-sm w-auto"
                                        value={this.state.kindFilter}
                                        onChange={(e) => this.setState({ kindFilter: e.target.value })}
                                    >
                                        {KIND_FILTERS.map((k) => (
                                            <option key={k} value={k}>
                                                {k === 'all' ? tFunc('home:modal.cloudMissions.allKinds', 'All kinds') : k}
                                            </option>
                                        ))}
                                    </select>
                                    <button
                                        type="button"
                                        className="btn btn-outline-light btn-sm ms-auto"
                                        onClick={() => { this.setState({ m_loading: true }); this.fn_requestList(); }}
                                    >
                                        {tFunc('home:modal.cloudMissions.refresh', 'Refresh')}
                                    </button>
                                </div>
                                {this.state.m_error != null && (
                                    <p className="text-danger">{this.state.m_error}</p>
                                )}
                                {this.state.m_loading ? (
                                    <p className="text-muted">{tFunc('home:modal.cloudMissions.loading', 'Loading…')}</p>
                                ) : c_visible.length === 0 ? (
                                    <p className="text-warning">{tFunc('home:modal.cloudMissions.noMissions', 'No saved missions found.')}</p>
                                ) : (
                                    <div className="list-group" style={{ maxHeight: '320px', overflowY: 'auto' }}>
                                        {c_visible.map((mission) => (
                                            <div
                                                key={mission.missionId}
                                                className={`list-group-item list-group-item-action d-flex justify-content-between align-items-center ${this.state.selectedMissionId === mission.missionId ? 'active' : ''}`}
                                                onClick={() => this.setState({ selectedMissionId: mission.missionId })}
                                                style={{ cursor: 'pointer' }}
                                            >
                                                <div className="flex-grow-1">
                                                    <div className="d-flex w-100 justify-content-between align-items-center">
                                                        <strong>{mission.name || mission.missionId}</strong>
                                                        <span className={'badge ms-2 ' + (KIND_BADGE[mission.kind] || 'bg-secondary')}>{mission.kind}</span>
                                                    </div>
                                                    <small className="text-muted d-block">
                                                        {mission.unitId && mission.unitId !== '_general_' ? mission.unitId + ' · ' : ''}
                                                        <span title={tFunc('home:modal.cloudMissions.revisionTitle', 'Saved revision of this cloud entry - it counts re-saves, it is not the plan format version')}>
                                                            {tFunc('home:modal.cloudMissions.revision', 'rev')} {mission.version ?? 1}
                                                        </span>
                                                        {mission.size != null ? ' · ' + this.fn_formatSize(mission.size) : ''}
                                                        {mission.updated_at ? ' · ' + this.fn_formatDate(mission.updated_at) : ''}
                                                    </small>
                                                </div>
                                                <button
                                                    type="button"
                                                    className="btn btn-danger btn-sm ms-2"
                                                    onClick={(e) => { e.stopPropagation(); this.fn_onDelete(mission.missionId); }}
                                                    title={tFunc('home:modal.cloudMissions.delete', 'Delete this mission')}
                                                >
                                                    ✕
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                            <div className="modal-footer">
                                <div className="btn-group w-100 d-flex flex-wrap">
                                    <button
                                        id="btnCloudMissionCancel"
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        onClick={() => this.fn_closeDialog()}
                                    >
                                        {tFunc('home:modal.cloudMissions.cancel', 'Cancel')}
                                    </button>
                                    <button
                                        id="btnCloudMissionLoad"
                                        type="button"
                                        className="btn btn-info btn-sm"
                                        onClick={() => this.fn_onLoad()}
                                        disabled={this.state.selectedMissionId == null}
                                    >
                                        {tFunc('home:modal.cloudMissions.load', 'Load')}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </>
        );
    }
}

export default withTranslation('home')(ClssCloudMissionDialog);
