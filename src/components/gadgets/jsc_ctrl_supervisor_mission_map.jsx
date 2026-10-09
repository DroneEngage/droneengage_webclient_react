/**
 * Mission-list + Map button for a unit's v2 supervisor package.
 *
 * Extracted from jsc_ctrl_supervisor_tab.jsx so the same "draw a package
 * mission on the map" control can be hosted anywhere a unit is picked
 * (e.g. ClssAndruavUnitDropDownList). Sends {a:"plan", mission} via
 * API_supervisorAction; the 1088 reply is converted by
 * fn_planItemsToWayPoints and drawn through the same R-WP renderer.
 *
 * Buttons: a single bi-map toggle (draw the picked mission on the map;
 * press again to remove the drawing when it is the mission shown) and
 * Unload (remove the WHOLE operation package - every mission - from the
 * drone: supervisor action 'clear').
 *
 * Renders nothing when the unit has no v2 supervisor loaded.
 *
 * props:
 *   p_unit        - the Andruav unit object
 *   p_showUnload  - false hides Unload (the supervisor tab has its own)
 */
import React from 'react';
import { withTranslation } from 'react-i18next';

import * as js_session from '../../js/state/session.js';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import { js_operation } from '../../js/plan/js_operation.js';
import { js_missionPlanLayer } from '../../js/fleet/js_missionPlanLayer.js';
import { fn_do_modal_confirmation } from '../../js/app/js_main.js';

/**
 * Mission ids the unit's loaded package reports on 1087 (works on any
 * page/tab). Fall back to the locally compiled op for an older de_comm.
 */
export function fn_supervisorMissionNames(p_unit) {
    const sv = p_unit?.m_Supervisor;
    if (Array.isArray(sv?.missions) && sv.missions.length > 0) return sv.missions;
    const op = js_operation.m_operation;
    if (op === null || op === undefined) return [];
    const roles = (sv !== null && sv !== undefined && typeof sv.role === 'string' && (op.missions?.[sv.role] !== undefined))
        ? [sv.role] : Object.keys(op.missions ?? {});
    const names = [];
    for (const r of roles) {
        for (const m of Object.keys(op.missions?.[r] ?? {})) {
            if (!names.includes(m)) names.push(m);
        }
    }
    return names;
}

class ClssCtrlSupervisorMissionMap extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_mapMission: '',       // '' = the active mission (or op.start)
        };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.key = Math.random().toString();
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Supervisor', () => this.fn_update()));
        }
        // the drawn-mission caption follows the shared layer
        this.m_unsubs.push(js_missionPlanLayer.fn_subscribeChanges(() => this.fn_update()));
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_update() {
        if (this.m_flag_mounted === false) return;
        this.setState({ m_update: this.state.m_update + 1 });
    }

    // ------------------------------------------------------------------
    // plan on the map — {a:"plan", mission} returns one mission's FC items;
    // js_missionPlanLayer converts the reply and draws it by the same
    // renderer R-WP uses (2D + 3D), shared with the fleet table and the
    // run cards
    // ------------------------------------------------------------------

    fn_showPlanOnMap() {
        js_missionPlanLayer.fn_showUnitMission(this.props.p_unit, this.state.m_mapMission);
    }

    /**
     * The map button is a toggle: it hides when the picker's target is
     * what is drawn ('' on the picker = the active mission), otherwise
     * it draws the picked mission - replacing whatever the map holds.
     */
    fn_mapToggleHides() {
        const shown = js_missionPlanLayer.fn_shownInfo(this.props.p_unit.getPartyID());
        if (shown === null || shown === undefined) return false;
        const picked = this.state.m_mapMission;
        return picked === '' ? shown.active === true : shown.mission === picked;
    }

    /** Empty wps makes EVT_msgFromUnit_WayPoints delete the unit's drawn
     *  mission markers/polygons/polylines on the 2D and 3D maps. */
    fn_clearPlanFromMap() {
        js_missionPlanLayer.fn_hideMission(this.props.p_unit.getPartyID());
    }

    /**
     * Unload - remove the whole operation package (all its missions) from
     * the drone. de_comm refuses it while a run is RUNNING/PAUSED; the FC
     * mission itself stays as it is.
     */
    fn_unloadPackage() {
        const { t } = this.props;
        const Me = this;
        fn_do_modal_confirmation(t('confirmUnloadTitle'), t('confirmUnloadMsg'), function (p_approved) {
            if (p_approved !== true) return;
            const facade = js_session.fn_getAndruavFacade();
            if (facade === null || facade === undefined) return;
            facade.API_supervisorAction(Me.props.p_unit, 'clear');
            // the drawn mission no longer exists on the unit
            js_missionPlanLayer.fn_hideUnitMissions(Me.props.p_unit);
        }, undefined, 'bg-danger txt-theme-aware');
    }

    render() {
        const { t } = this.props;
        const unit = this.props.p_unit;
        const sv = unit?.m_Supervisor;
        if (sv === null || sv === undefined || sv.eng !== 'v2') return null;

        const missions = fn_supervisorMissionNames(unit);
        const shown = js_missionPlanLayer.fn_shownInfo(unit.getPartyID());

        return (
            <div className="d-flex flex-wrap align-items-center mb-1">
                <select data-role="map" className="form-select form-select-sm me-1 mb-1 w-auto txt-theme-aware bg-dark"
                    value={this.state.m_mapMission}
                    title={t('mapPickTitle')}
                    onChange={(e) => this.setState({ m_mapMission: e.target.value })}>
                    <option value="">{t('mapActive')}</option>
                    {missions.map((m) => <option key={'map_' + m} value={m}>{m}</option>)}
                </select>
                <button type="button" data-role="map-toggle"
                    className={'btn btn-outline-info btn-sm me-1 mb-1' + (shown !== null ? ' active' : '')}
                    aria-pressed={shown !== null}
                    title={this.fn_mapToggleHides() ? t('mapClearTitle') : t('mapTitle')}
                    onClick={() => (this.fn_mapToggleHides() ? this.fn_clearPlanFromMap() : this.fn_showPlanOnMap())}>
                    <i className="bi bi-map"></i>
                </button>
                {this.props.p_showUnload !== false &&
                    <button type="button" data-role="map-unload" className="btn btn-outline-danger btn-sm me-1 mb-1"
                        title={t('mapUnloadTitle')}
                        disabled={sv.st === 'RUNNING' || sv.st === 'PAUSED'}
                        onClick={() => this.fn_unloadPackage()}>
                        {t('mapUnload')}
                    </button>}
                {shown !== null &&
                    <span className="text-muted mb-1">
                        {t('mapShown', { mission: shown.mission, trigger: shown.trigger })}
                        {shown.active ? ' · ' + t('mapIsActive') : ''}
                    </span>}
            </div>
        );
    }
}

const ClssCtrlSupervisorMissionMapTranslated = withTranslation('supervisorCtrl')(ClssCtrlSupervisorMissionMap);
export { ClssCtrlSupervisorMissionMapTranslated as ClssCtrlSupervisorMissionMap };
