import React from 'react';
import * as js_session from '../../js/state/session.js';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import {
    fn_findCaptureNs,
    fn_captureRoutes,
    fn_trackerChannel,
    fn_trackCameraName,
    fn_trackerStreamState,
    fn_captureHumanName
} from '../../js/helpers/js_capture_routes.js';


/**
 * WC-0069 — tracked-camera mark + picker for the video control bar.
 *
 * de_capture keeps a channel route table (channel -> camera). The tracker
 * consumes the follow_stream channel ('trk' in the shipped config). This
 * control marks the stream whose camera feeds that channel and lets the
 * user route the channel to another camera with a click.
 *
 * The mark comes only from the unit's published route state — a click
 * sends CAPTURE_ACTION_ROUTE (6550) and the mark moves when the ROUTES
 * state arrives, never on send.
 *
 * Hidden when the unit has no de_capture capability advert, no usable
 * tracker channel, a track name the manager cannot resolve, or one
 * streamed camera only — a pick needs two streams.
 *
 * Camera display uses the human name DroneName.CameraModuleName.CameraName,
 * never cam_id.
 */
class ClssCtrlTrackedCamera extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
        };
        this.key = Math.random().toString();
        this.m_flag_mounted = false;
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const p_unit = this.props.p_unit;
        const partyId = p_unit && p_unit.getPartyID ? p_unit.getPartyID() : undefined;
        if (partyId) {
            const me = this;
            const fn_onField = () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            };
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Capabilities', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Video.m_videoTracks', fn_onField));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_pickTrackedCamera(e) {
        const p_unit = this.props.p_unit;
        const p_capture_ns = fn_findCaptureNs(p_unit);
        const routes = fn_captureRoutes(p_unit, p_capture_ns);
        const channel = fn_trackerChannel(routes);
        const cam_name = fn_trackCameraName(p_unit, p_capture_ns, this.props.p_track);
        if (channel === null || cam_name === null) return;
        js_session.fn_getAndruavFacade().API_CAPTURE_routeCamera(p_unit, cam_name, channel);
    }

    render() {
        const { p_unit, p_track, id } = this.props;
        const key = this.key;

        const p_capture_ns = fn_findCaptureNs(p_unit);
        const v_tracks = p_unit?.m_Video?.m_videoTracks ?? [];
        if (p_capture_ns === null || v_tracks.length <= 1) {
            return (<div className="disabled hidden" />);
        }

        const routes = fn_captureRoutes(p_unit, p_capture_ns);
        const channel = fn_trackerChannel(routes);
        const cam_name = fn_trackCameraName(p_unit, p_capture_ns, p_track);
        if (channel === null || cam_name === null) {
            return (<div className="disabled hidden" />);
        }

        const stream_state = fn_trackerStreamState(p_unit, p_capture_ns, p_track);
        if (stream_state === null) {
            return (<div className="disabled hidden" />);
        }

        if (stream_state.fixed === true) {
            if (stream_state.is_routed !== true) {
                return (<div className="disabled hidden" />);
            }
            const fixed_human_name = fn_captureHumanName(p_unit, stream_state.tracked_cam);
            return (
                <span id={"trackedCam_" + (id ? id : key)} key={key}
                    title={'Tracked camera: ' + fixed_human_name}>
                    <i className=' bi bi-bullseye css_large_icon text-warning '></i>
                    <span className='small txt-theme-aware ms-1'>{fixed_human_name}</span>
                </span>
            );
        }

        const is_tracked = stream_state.is_routed;
        const human_name = fn_captureHumanName(p_unit, cam_name);

        let css_tracked;
        let css_tracked_title;
        if (is_tracked) {
            css_tracked = ' bi bi-bullseye css_large_icon text-warning ';
            css_tracked_title = 'Tracked camera: ' + human_name;
        }
        else {
            css_tracked = ' bi bi-bullseye css_large_icon cursor_hand txt-theme-aware ';
            css_tracked_title = 'Track camera ' + human_name;
        }

        return (
            <span id={"trackedCam_" + (id ? id : key)} key={key} title={css_tracked_title}
                onClick={is_tracked ? undefined : (e) => this.fn_pickTrackedCamera(e)}>
                <i className={css_tracked}></i>
                <span className='small txt-theme-aware ms-1'>{human_name}</span>
            </span>
        );
    }
}

export default ClssCtrlTrackedCamera;
