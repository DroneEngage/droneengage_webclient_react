import React from 'react';
import * as js_session from '../../js/state/session.js';
import { withTranslation } from 'react-i18next';
import { EVENTS as js_event } from '../../js/events/js_eventList.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import { hlp_getFlightMode } from '../../js/app/js_main.js';
import * as js_helpers from '../../js/helpers/js_helpers.js';
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages';
import ClssCVideoCanvasLabel from '../video/jsc_videoCanvasLabel.jsx';

class ClssCtrlDrone_FlightMode_Ctrl extends React.Component {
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
        // Field-granular re-render: only re-render when the displayed flight-mode
        // fields change, not on every coarse EE_unitNavUpdated for the whole unit.
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            const me = this;
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_flightMode', () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            }));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_telemetry_protocol', () => {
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

    fn_connectToFCB(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;
        js_session.fn_getAndruavFacade().API_connectToFCB(p_andruavUnit);
    }

    render() {
        const { t, p_unit, isHUD, p_tile, id, className, x, y, originX, originY, width, height, style, css_class, backgroundColor, borderRadius, padding, pointerEvents } = this.props;
        const opacity = this.state.m_opacity;

        if (!p_unit) return null;

        let v_flight_mode_text;
        let v_flight_mode_class = " ";
        let v_fcb_mode_title;
        let v_flight_mode_val = ""; // For HUD

        switch (p_unit.m_telemetry_protocol) {
            case js_andruavMessages.CONST_TelemetryProtocol_CONST_No_Telemetry:
                v_flight_mode_text = t('unit_control_imu:telemetry.noFCB');
                v_flight_mode_class = "bg-warning";
                v_fcb_mode_title = t('unit_control_imu:telemetry.connectTitle');
                v_flight_mode_val = "No FCB";
                break;
            case js_andruavMessages.CONST_TelemetryProtocol_CONST_Andruav_Telemetry:
            case js_andruavMessages.CONST_TelemetryProtocol_CONST_Mavlink_Telemetry:
            case js_andruavMessages.CONST_TelemetryProtocol_CONST_MW_Telemetry:
            case js_andruavMessages.CONST_TelemetryProtocol_DroneKit_Telemetry:
            case js_andruavMessages.CONST_TelemetryProtocol_DJI_Telemetry:
            case js_andruavMessages.CONST_TelemetryProtocol_CONST_Unknown_Telemetry: {
                const mode = hlp_getFlightMode(p_unit);
                v_flight_mode_text = t('unit_control_imu:telemetry.mode', { mode: mode });
                v_flight_mode_class = "bg-info text-white";
                v_fcb_mode_title = t('unit_control_imu:telemetry.flightModeTitle');
                v_flight_mode_val = mode;
                break;
            }
            default:
                 // Fallback
                v_flight_mode_text = "Unknown";
                v_flight_mode_class = "bg-secondary text-white";
                v_fcb_mode_title = "";
                v_flight_mode_val = "UNK";
                break;
        }

        v_flight_mode_class += " cursor_hand";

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

                        p_title={{ text: 'mode -', color: ClssCVideoCanvasLabel.defaultProps.title_color }}
                        p_value={{ text: v_flight_mode_val, color: ClssCVideoCanvasLabel.defaultProps.value_color }}
                        p_unit={{ text: '', color: ClssCVideoCanvasLabel.defaultProps.unit_color }}
                    />
                </React.Fragment>
             );
        }

        // TILE MODE: renders as a css_imu_railseg inside an IMU rail strip.
        if (p_tile === true) {
            return (
                <div
                    id={id || "fcb_mode"}
                    className={'css_imu_railseg cursor_hand' + js_helpers.fn_tileAccent(v_flight_mode_class)}
                    title={v_fcb_mode_title}
                    onClick={() => this.fn_connectToFCB(p_unit)}
                >
                    <EventBridge eventName={js_event.EE_Opacity_Control} onEvent={(params) => this.fn_EE_changeOpacity(params)} />
                    <span className="t_label">{t('unit_control_imu:telemetry.flightModeTitle')}</span>
                    <span className="t_value">{v_flight_mode_val !== '' ? v_flight_mode_val : v_flight_mode_text}</span>
                </div>
            );
        }

        return (
            <p
                id={id || "fcb_mode"}
                className={className || ('rounded-3 textunit_att_btn text-center p-1 ' + v_flight_mode_class)}
                title={v_fcb_mode_title}
                onClick={() => this.fn_connectToFCB(p_unit)}
            >
                <EventBridge eventName={js_event.EE_Opacity_Control} onEvent={(params) => this.fn_EE_changeOpacity(params)} />
                {v_flight_mode_text}
            </p>
        );
    }
}

export default withTranslation('unit_control_imu')(ClssCtrlDrone_FlightMode_Ctrl);
