import React from 'react';
import * as js_session from '../../js/state/session.js';
import * as js_preferences from '../../js/state/preferences.js';
import { CONST_DFM_FAR, CONST_DFM_SAFE } from '../../js/config/constants.js';
import { withTranslation } from 'react-i18next';
import { EVENTS as js_event } from '../../js/events/js_eventList.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import * as js_helpers from '../../js/helpers/js_helpers.js';
import { fn_do_modal_alert } from '../../js/app/js_main.js';
import ClssCVideoCanvasLabel from '../video/jsc_videoCanvasLabel.jsx';

class ClssCtrlDistanceToMeControl extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_opacity: ClssCVideoCanvasLabel.defaultProps.opacity,
        };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // Field-granular re-render: only re-render when the displayed location
        // fields change, not on every coarse EE_unitNavUpdated for the whole unit.
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            const me = this;
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Nav_Info.p_Location.lat', () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            }));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Nav_Info.p_Location.lng', () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            }));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_EE_changeOpacity(params) {
        if (params && params.opacity !== undefined) {
            this.setState({ m_opacity: params.opacity });
        }
    }

    // Compact (mobile): tap to request browser location if not known.
    // Uses the standard navigator.geolocation API which triggers the
    // browser's native "allow location access" permission prompt.
    // When permission is denied (or previously refused) the browser will
    // not show the prompt again, so we inform the user via the standard
    // webclient alert dialog instead of failing silently.
    fn_requestMyLocation() {
        const { t } = this.props;
        const me = this;

        if (js_session.fn_getMyposition() != null) return;
        if (!navigator.geolocation) {
            fn_do_modal_alert(
                t('unit_control_imu:distance.locationDeniedTitle'),
                t('unit_control_imu:distance.locationUnsupported')
            );
            return;
        }
        navigator.geolocation.getCurrentPosition(
            (position) => {
                js_session.fn_setMyposition(position);
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            },
            () => {
                js_session.fn_setMyposition(null);
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
                // PERMISSION_DENIED (also returned when the user previously
                // selected "Block", in which case the browser no longer
                // prompts). Inform the user how to re-enable it.
                fn_do_modal_alert(
                    t('unit_control_imu:distance.locationDeniedTitle'),
                    t('unit_control_imu:distance.locationDeniedMessage'),
                    null,
                    t('unit_control_imu:distance.locationDeniedOk'),
                    'bg-warning'
                );
            }
        );
    }

    render() {
        const { t, p_unit, isHUD, p_compact, p_tile, id, className, x, y, originX, originY, width, height, style, css_class, backgroundColor, borderRadius, padding, pointerEvents } = this.props;
        const opacity = this.state.m_opacity;

        // Compact (mobile) mode: always render a grid cell, even with no unit,
        // so the mobile telemetry grid layout stays consistent.
        if (p_compact === true && !p_unit) {
            return (
                <div className="mobile-telemetry-item">
                    <EventBridge eventName={js_event.EE_Opacity_Control} onEvent={(params) => this.fn_EE_changeOpacity(params)} />
                    <span className="mobile-tel-label">{t('unit_control_imu:distance.label')}</span>
                    <span className="mobile-tel-value">N/A</span>
                </div>
            );
        }

        if (!p_unit) return null;

        let v_distanceToMe_text;
        let v_distanceToMe_class;
        let v_distance_val = "NA"; // For HUD
        let v_distance_unit = ""; // For HUD

        if (p_unit.m_Nav_Info.p_Location.lat === null || p_unit.m_Nav_Info.p_Location.lat === undefined) {
            v_distanceToMe_class = "bg-danger text-white cursor_hand";
            v_distanceToMe_text = t('unit_control_imu:distance.noUnitGPS');
            v_distance_val = "No GPS";
        } else if (js_session.fn_getMyposition() === null || js_session.fn_getMyposition() === undefined) {
            v_distanceToMe_text = t('unit_control_imu:distance.noGCSGPS');
            v_distanceToMe_class = "bg-danger text-white cursor_hand";
            v_distance_val = "No GCS";
        } else {
            const v_lat2 = p_unit.m_Nav_Info.p_Location.lat;
            const v_lng2 = p_unit.m_Nav_Info.p_Location.lng;
            const distance = js_helpers.fn_calcDistance(js_session.fn_getMyposition().coords.latitude, js_session.fn_getMyposition().coords.longitude, v_lat2, v_lng2);

            if (js_preferences.fn_getUseMetricSystem() === true) {
                const KM_1 = 1000;
                if (distance >= KM_1) {
                    const val = (distance / 1000).toFixed(1);
                    v_distanceToMe_text = Number(val).toLocaleString() + t('unit_control_imu:distance.km');
                    v_distance_val = val;
                    v_distance_unit = "km";
                } else {
                    const val = distance.toFixed(0);
                    v_distanceToMe_text = Number(val).toLocaleString() + t('unit_control_imu:distance.m');
                    v_distance_val = val;
                    v_distance_unit = "m";
                }
            } else {
                const MILE_1 = 5280;
                if (distance * js_helpers.CONST_METER_TO_FEET >= MILE_1) {
                    const val = (distance * js_helpers.CONST_METER_TO_FEET / MILE_1).toFixed(1);
                    v_distanceToMe_text = Number(val).toLocaleString() + t('unit_control_imu:distance.mi');
                    v_distance_val = val;
                    v_distance_unit = "mi";
                } else {
                    const val = (distance * js_helpers.CONST_METER_TO_FEET).toFixed(0);
                    v_distanceToMe_text = Number(val).toLocaleString() + t('unit_control_imu:distance.ft');
                    v_distance_val = val;
                    v_distance_unit = "ft";
                }
            }

            if (distance > CONST_DFM_FAR) {
                v_distanceToMe_class = "bg-danger text-white cursor_hand";
            } else if (distance > CONST_DFM_SAFE) {
                v_distanceToMe_class = "bg-info text-white";
            } else {
                v_distanceToMe_class = "bg-success text-white";
            }
        }

        // HUD MODE
        if (isHUD === true) {
             return (
                <React.Fragment>
                    <EventBridge eventName={js_event.EE_Opacity_Control} onEvent={(params) => this.fn_EE_changeOpacity(params)} />
                    <ClssCVideoCanvasLabel
                        x={x}
                        y={y}
                        originX={originX}
                        originY={originY}
                        width={width}
                        height={height}
                        style={style}
                        css_class={css_class}

                        backgroundColor={backgroundColor || ClssCVideoCanvasLabel.defaultProps.background_color}
                        opacity={opacity}
                        borderRadius={borderRadius || '6px'}
                        padding={padding}
                        pointerEvents={pointerEvents || 'none'}

                        p_title={{ text: 'Dist:', color: ClssCVideoCanvasLabel.defaultProps.title_color }}
                        p_value={{ text: v_distance_val, color: ClssCVideoCanvasLabel.defaultProps.value_color }}
                        p_unit={{ text: v_distance_unit, color: ClssCVideoCanvasLabel.defaultProps.unit_color }}
                    />
                </React.Fragment>
             );
        }

        // COMPACT (mobile) MODE: renders as a mobile-telemetry-item cell.
        // Tapping it requests browser location if not known (standard
        // navigator.geolocation API -> native permission prompt).
        if (p_compact === true) {
            let v_mobile_cls = 'success';
            if (v_distanceToMe_class.indexOf('bg-danger') >= 0) v_mobile_cls = 'danger';
            else if (v_distanceToMe_class.indexOf('bg-info') >= 0) v_mobile_cls = 'warn';

            return (
                <div
                    className={`mobile-telemetry-item mobile-tel-clickable ${v_mobile_cls}`}
                    onClick={() => this.fn_requestMyLocation()}
                    title={t('unit_control_imu:distance.title')}
                >
                    <EventBridge eventName={js_event.EE_Opacity_Control} onEvent={(params) => this.fn_EE_changeOpacity(params)} />
                    <span className="mobile-tel-label">{t('unit_control_imu:distance.label')}</span>
                    <span className="mobile-tel-value">{v_distanceToMe_text}</span>
                </div>
            );
        }

        // TILE MODE: renders as a css_imu_railseg inside an IMU rail strip.
        if (p_tile === true) {
            return (
                <div
                    id={id || "DFM"}
                    className={'css_imu_railseg' + js_helpers.fn_tileAccent(v_distanceToMe_class)}
                    title={t('unit_control_imu:distance.title')}
                >
                    <EventBridge eventName={js_event.EE_Opacity_Control} onEvent={(params) => this.fn_EE_changeOpacity(params)} />
                    <span className="t_label">{t('unit_control_imu:distance.label')}</span>
                    <span className="t_value">{v_distanceToMe_text}</span>
                </div>
            );
        }

        return (
            <p
                id={id || "DFM"}
                className={className || ('rounded-3 text-center textunit_att_btn p-1 ' + v_distanceToMe_class)}
                title={t('unit_control_imu:distance.title')}
            >
                <EventBridge eventName={js_event.EE_Opacity_Control} onEvent={(params) => this.fn_EE_changeOpacity(params)} />
                {t('unit_control_imu:distance.label') + ': ' + v_distanceToMe_text}
            </p>
        );
    }
}

export default withTranslation('unit_control_imu')(ClssCtrlDistanceToMeControl);
