import React from 'react';
import * as js_session from '../../js/state/session.js';

import { js_localStorage } from '../../js/state/js_localStorage.js'
import * as js_siteConfig from '../../js/config/js_siteConfig.js'
import { js_leafletmap } from '../../js/maps/js_leafletmap.js'
import * as js_andruavUnit from '../../js/model/js_andruavUnit.js'
import * as js_preferences from '../../js/state/preferences.js'
import * as js_helpers from '../../js/helpers/js_helpers.js'
import { EventBridge } from '../../js/hooks/EventBridge.jsx'
import { fn_doFlyHere, fn_doSetHome, fn_convertToMeter } from '../../js/app/js_main.js'

const CONST_TARGET_ALT_STEP = 5;

// Registration and Regeneration Control
export class ClssMainContextMenu extends React.Component {
    constructor() {
        super();
        this.state = {

            initialized: false,
            m_isMetric: js_preferences.fn_getUseMetricSystem(),
        };
        this.m_targetAltRef = React.createRef();
    }




    componentWillUnmount() {

    }

    componentDidMount() {

        if (this.state.initialized === true) {
            return;
        }

        this.state.initialized = true;
    }


    /** True when rendered on the mobile page. This component is portaled
     *  into a Leaflet/Mapbox popup via <MapPopupHost/> (see
     *  fn_generateContextMenuHTML), not composed into mobile.js's JSX
     *  tree, so it has no p_compact prop to read - body.mobile-mode is
     *  the same flag mobile.js itself toggles on mount/unmount. */
    fn_isCompact() {
        return document.body.classList.contains('mobile-mode');
    }

    /** Target altitude for "Goto Here": the typed value (shown in the
     *  active unit system, converted back to meters) when set,
     *  otherwise the clicked unit's current relative altitude. */
    fn_getTargetAlt(p_andruavUnit) {
        const v_input = this.m_targetAltRef.current;
        if (v_input !== null && v_input !== undefined) {
            const v_alt = parseFloat(v_input.value);
            if (isNaN(v_alt) === false) {
                return fn_convertToMeter(v_alt);
            }
        }
        return p_andruavUnit.m_Nav_Info.p_Location.alt_relative;
    }

    /** Copies the unit's current relative altitude into the target-alt
     *  input (in the active unit system) so it can be tweaked before
     *  "Goto Here". */
    fn_copyTargetAlt(p_andruavUnit) {
        const v_input = this.m_targetAltRef.current;
        const v_alt = p_andruavUnit.m_Nav_Info.p_Location.alt_relative;
        if ((v_input === null || v_input === undefined) || (v_alt === null || v_alt === undefined)) return;
        v_input.value = parseFloat((this.state.m_isMetric === true ? v_alt : v_alt * js_helpers.CONST_METER_TO_FEET).toFixed(1));
    }

    /** Converts the typed value between m/ft when the unit system
     *  toggles and refreshes the label. */
    fn_onUnitSystemChanged(p_data) {
        const v_isMetric = (p_data !== null && p_data !== undefined && p_data.isMetric !== undefined)
            ? p_data.isMetric : js_preferences.fn_getUseMetricSystem();
        const v_input = this.m_targetAltRef.current;
        if (v_input !== null && v_input !== undefined && v_input.value !== '') {
            const v_alt = parseFloat(v_input.value);
            if (isNaN(v_alt) === false) {
                v_input.value = parseFloat((v_isMetric === true ? v_alt * js_helpers.CONST_FEET_TO_METER : v_alt * js_helpers.CONST_METER_TO_FEET).toFixed(1));
            }
        }
        this.setState({ m_isMetric: v_isMetric });
    }

    listUnits() {
        let v_contextMenu = [];
        let sortedPartyIDs;
        if (js_localStorage.fn_getUnitSortEnabled() === true) {
            // Sort the array alphabetically
            sortedPartyIDs = js_session.fn_getAndruavUnitList().fn_getUnitsSortedBy_APID();
        }
        else {
            sortedPartyIDs = js_session.fn_getAndruavUnitList().fn_getUnitsSorted();
        }

        const p_lat = this.props.p_lat;
        const p_lng = this.props.p_lng;
        const isCompact = this.fn_isCompact();
        const unitLabelClass = 'text-bg-primary margin_zero padding_zero ' + (isCompact ? 'mobile-context-menu-label' : 'si-07x');
        const actionClass = 'cursor_hand margin_zero text-primary ' + (isCompact ? 'mobile-context-menu-action' : 'si-07x');
        const rowColClass = isCompact ? 'col-4 p-1' : 'col-4 p-0';

        sortedPartyIDs.map((p_andruavUnit) => {

            //let p_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(object);
            if ((p_andruavUnit !== null && p_andruavUnit !== undefined) && (p_andruavUnit.m_IsGCS !== true)) {
                if ((p_andruavUnit.m_VehicleType === js_andruavUnit.VEHICLE_ROVER)
                    || (p_andruavUnit.m_VehicleType === js_andruavUnit.VEHICLE_BOAT)) {
                    if ((p_andruavUnit.m_flightMode === js_andruavUnit.CONST_FLIGHT_CONTROL_GUIDED)
                        || (p_andruavUnit.m_flightMode === js_andruavUnit.CONST_FLIGHT_CONTROL_AUTO)
                        || (p_andruavUnit.m_flightMode === js_andruavUnit.CONST_FLIGHT_PX4_AUTO_HOLD)) {
                        v_contextMenu.push(
                            <div key={'cmc1' + p_andruavUnit.getPartyID()}  className='row css_txt_center'>
                                <div className='col-12 mt-1 padding_zero'>
                                    <p className={unitLabelClass}> {p_andruavUnit.m_unitName + "   " + p_andruavUnit.m_VehicleType_TXT }</p></div>
                                <div className={rowColClass}><p className={actionClass} onClick={() =>fn_doFlyHere(p_andruavUnit.getPartyID(), p_lat, p_lng, this.fn_getTargetAlt(p_andruavUnit))}>Goto Here</p></div>
                                <div className={rowColClass}><p className={actionClass} onClick={() =>fn_doSetHome(p_andruavUnit.getPartyID(), p_lat, p_lng, p_andruavUnit.m_Nav_Info.p_Location.alt_abs - p_andruavUnit.m_Nav_Info.p_Location.alt_relative)}>Set Home</p></div>
                            </div>);
                    }
                }
                else {
                    if ((p_andruavUnit.m_flightMode === js_andruavUnit.CONST_FLIGHT_CONTROL_GUIDED)
                        || (p_andruavUnit.m_flightMode === js_andruavUnit.CONST_FLIGHT_CONTROL_AUTO)
                        || (p_andruavUnit.m_flightMode === js_andruavUnit.CONST_FLIGHT_PX4_AUTO_HOLD)) {
                        v_contextMenu.push(
                            <div key={'cmc1' + p_andruavUnit.getPartyID()} className='row css_txt_center'>
                                <div className='col-12 mt-1 padding_zero'>
                                    <p className={unitLabelClass}> {p_andruavUnit.m_unitName + "   " + p_andruavUnit.m_VehicleType_TXT}</p>
                                </div>
                            </div>
                            );

                            v_contextMenu.push(
                                <div key={'cmc2' + p_andruavUnit.getPartyID()} className='row '>
                                <div className={rowColClass}><p className={actionClass} onClick={() =>fn_doFlyHere(p_andruavUnit.getPartyID(), p_lat, p_lng, this.fn_getTargetAlt(p_andruavUnit))}>Goto Here</p></div>
                                <div className={rowColClass}><p className={actionClass} onClick={() =>fn_doSetHome(p_andruavUnit.getPartyID(), p_lat, p_lng, p_andruavUnit.m_Nav_Info.p_Location.alt_abs - p_andruavUnit.m_Nav_Info.p_Location.alt_relative)}>Set Home</p></div>
                                <div className={rowColClass}><p className={actionClass} title="Copy current altitude into the input" onClick={() =>this.fn_copyTargetAlt(p_andruavUnit)}>Set Alt</p></div>
                            </div>);

                    }
                }
            }
        });

        return v_contextMenu;
    }


    render() {
        const listUnitsElement = this.listUnits();
        let v_lat = this.props.p_lat;
        let v_lng = this.props.p_lng;
        if (v_lat === null || v_lat === undefined)
        {
            v_lat = 0.0;
            v_lng = 0.0;
        }

        const isCompact = this.fn_isCompact();
        const rootClass = 'text-justified one_line col-12' + (isCompact ? ' mobile-context-menu' : '');
        const coordClass = 'text-success margin_zero text-white ' + (isCompact ? 'mobile-context-menu-coord' : 'smaller2');
        const geoFenceClass = 'cursor_hand text-primary margin_zero al_c' + (isCompact ? ' mobile-context-menu-action' : ' smaller3');
        const altLabelClass = 'margin_zero ' + (isCompact ? 'mobile-context-menu-label' : 'smaller3');
        const altInputClass = 'form-control text-center margin_zero ' + (isCompact ? '' : 'form-control-sm smaller3');
        const altUnitTXT = this.state.m_isMetric === true ? 'm' : 'ft';

        return (
            <div className={rootClass}>
                <EventBridge eventName={'EE_UnitSystemChanged'} onEvent={(p_data) => this.fn_onUnitSystemChanged(p_data)} />
                <div className="row">
                <p className="bg-success text-white mb-1 padding_zero">
                    <span className={coordClass} >
                        lat:<span className={isCompact ? 'mobile-context-menu-coord' : 'smaller2'}>{v_lat.toFixed(6)}</span> lng:<span className={isCompact ? 'mobile-context-menu-coord' : 'smaller2'}>{v_lng.toFixed(6)}</span>
                    </span>
                </p>
                </div>
                {js_siteConfig.CONST_FEATURE.DISABLE_MISSION_PLANNING !== true && (
                <div className="row">
                    <div className="col-sm-12">
                        <p
                            className={geoFenceClass}
                            onClick={() =>
                                window.open(
                                    `./mapeditor?zoom=${js_leafletmap.fn_getZoom()}&lat=${v_lat}&lng=${v_lng}`,
                                    '_blank'
                                )
                            }
                        >
                            Open Geo Fence Here
                        </p>
                    </div>
                </div>
                )}
                <div className="row">
                    <div className="col-12 d-flex align-items-center justify-content-center mb-1">
                        <span className={altLabelClass}>{'Alt (' + altUnitTXT + ')'}&nbsp;</span>
                         <input
                            ref={this.m_targetAltRef}
                            type="number"
                            min={0}
                            step={CONST_TARGET_ALT_STEP}
                            className={altInputClass}
                            style={{ width: isCompact ? '70px' : '55px' }}
                            placeholder="drone"
                            title={'Target altitude in ' + (this.state.m_isMetric === true ? 'meters' : 'feet') + ' - empty uses the drone\'s current altitude'}
                        />
                    </div>
                </div>
                {listUnitsElement}
            </div>

        );
    }

}


