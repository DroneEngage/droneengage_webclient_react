import React from 'react';
import * as js_session from '../../js/state/session.js';

import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import { js_eventEmitter } from '../../js/events/js_eventEmitter'
import * as js_siteConfig from '../../js/config/js_siteConfig.js'
import { subscribeUnitField } from '../../js/store/unitStore.js'
import { fn_findCaptureNs, fn_trackerStreamState, fn_captureHumanName } from '../../js/helpers/js_capture_routes.js'


/**
 * Object tracker toggle button + AI driver toggle.
 *
 * Migrated from the class + shouldComponentUpdate(m_update counter) +
 * manual fn_subscribe/fn_unsubscribe pattern to field-granular
 * subscriptions, which re-render only when the specific tracker fields
 * change — not on every coarse EE_onTrackingStatusChanged for unrelated
 * units/fields.
 *
 * Local UI state (m_ai_driver_pending / m_ai_driver_local_state) stays as
 * ordinary component state — it is genuinely local to this component and
 * is not shared unit telemetry.
 */
/** WC-0091: true while the unit has a live AI recognition module
 *  (e.g. de_perceive) - the only source that can drive the tracker. */
export function fn_hasAiSource(p_unit) {
    const modules = p_unit?.m_modules;
    return modules?.has_ai_recognition === true
        && modules?.has_ai_recognition_alive !== false;
}

class ClssCtrlObjectTracker extends React.Component {
    constructor(props) {
        super(props);
        const p_unit = props.p_unit;
        this.state = {
            m_update: 0,
            // Local UI state: optimistic toggle + pending flag while waiting
            // for the unit to confirm the AI-driver toggle.
            m_ai_driver_pending: false,
            m_ai_driver_local_state: (p_unit && p_unit.m_tracker && p_unit.m_tracker.m_ai_driven) === true,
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
            // When the real m_ai_driven value arrives, clear the pending flag
            // and sync the local optimistic state to the actual status.
            // Replaces the old fn_onTrackStatusUpdated handler's
            // pending/local_state sync.
            const fn_onAiDriven = () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({
                    m_update: prevState.m_update + 1,
                    m_ai_driver_pending: false,
                    m_ai_driver_local_state: me.props.p_unit.m_tracker.m_ai_driven === true,
                }));
            };
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker.m_enable_gui_tracker', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker.m_active', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker.m_ai_driven', fn_onAiDriven));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Capabilities', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_modules', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Video.m_videoTracks', fn_onField));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_trackerStreamState() {
        const p_unit = this.props.p_unit;
        const p_track = this.props.p_track;
        if (p_track === null || p_track === undefined) return null;
        const capture_ns = fn_findCaptureNs(p_unit);
        if (capture_ns === null) return null;
        return fn_trackerStreamState(p_unit, capture_ns, p_track);
    }

    fn_trackerFixedDisabled(p_stream_state) {
        return p_stream_state !== null
            && p_stream_state.fixed === true
            && p_stream_state.is_routed !== true;
    }

    fn_routeTrackerToStream(p_stream_state) {
        if (p_stream_state === null || p_stream_state.needs_route !== true) return;
        js_session.fn_getAndruavFacade().API_CAPTURE_routeCamera(
            this.props.p_unit, p_stream_state.cam_name, p_stream_state.channel);
    }

    fn_trackerOnOff(e) {
        const p_unit = this.props.p_unit;
        const stream_state = this.fn_trackerStreamState();
        if (this.fn_trackerFixedDisabled(stream_state)) return;
        if (p_unit.m_tracker.m_enable_gui_tracker === true) {
            js_session.fn_getAndruavFacade().API_PauseTracking(p_unit);
        } else {
            this.fn_routeTrackerToStream(stream_state);
            js_session.fn_getAndruavFacade().API_EnableTracking(p_unit);
        }
        js_eventEmitter.fn_dispatch(js_event.EE_onTrackingStatusChanged, p_unit);
    }

    fn_tracking_ai_driverOnOff(e) {
        const p_unit = this.props.p_unit;
        if (!fn_hasAiSource(p_unit)) return;
        // Toggle local state and set pending to show yellow
        const new_local_state = !this.state.m_ai_driver_local_state;
        this.setState({
            m_ai_driver_pending: true,
            m_ai_driver_local_state: new_local_state,
        });
        // Send the toggled command
        js_session.fn_getAndruavFacade().API_EnableTracking_AIDriver(p_unit, new_local_state);
    }

    render() {
        const { p_unit, title, displayText, className, id } = this.props;
        const key = this.key;
        const aiDriverPending = this.state.m_ai_driver_pending;
        const aiDriven = p_unit && p_unit.m_tracker ? p_unit.m_tracker.m_ai_driven : undefined;
        const trackerGuiEnabled = p_unit && p_unit.m_tracker ? p_unit.m_tracker.m_enable_gui_tracker : undefined;
        const trackerActive = p_unit && p_unit.m_tracker ? p_unit.m_tracker.m_active : undefined;
        const tracker_stream_state = this.fn_trackerStreamState();
        const tracker_fixed_disabled = this.fn_trackerFixedDisabled(tracker_stream_state);

        if ((js_siteConfig.CONST_FEATURE.DISABLE_TRACKING != null)
                    && (js_siteConfig.CONST_FEATURE.DISABLE_TRACKING === false)
                    && (!p_unit.m_modules.has_tracking))
                    {
                        return (
                            <div className="disabled hidden"/>
                        );
                    }

        // Determine tracker button styling
        let css_Track = '';
        let css_Track_title = title ? title : 'object tracker';
        if (trackerGuiEnabled)
        {
            css_Track = ' bi bi-chevron-bar-contract css_large_icon cursor_hand text-danger ';
            css_Track_title += ' disable tracking ';
        }
        else
        {
            if (trackerActive)
            {
                css_Track = ' bi bi-chevron-bar-contract css_large_icon cursor_hand text-warning txt-theme-aware';
                css_Track_title += ' enable tracking ';
            }
            else
            {
                css_Track = ' bi bi-chevron-bar-contract css_large_icon cursor_hand ';
                css_Track_title += ' enable tracking ';
            }

        }

        if (tracker_fixed_disabled) {
            css_Track = ' bi bi-chevron-bar-contract css_large_icon text-muted disabled ';
            css_Track_title = tracker_stream_state.tracked_cam !== ''
                ? 'Tracker fixed to ' + fn_captureHumanName(p_unit, tracker_stream_state.tracked_cam)
                : 'Tracker fixed';
        }

        // Determine AI driver button styling
        let css_ai_driver = '';
        let css_ai_driver_title = 'AI Driver';

        const aiSource = fn_hasAiSource(p_unit);
        if (!aiSource) {
            // WC-0091: no AI recognition module runs, so nothing can drive
            // the tracker - de_tracker still reports its ai_priority setting
            css_ai_driver = ' bi bi-cpu css_large_icon text-muted disabled ';
            css_ai_driver_title += ' unavailable - no AI module runs ';
        } else if (aiDriverPending) {
            // Always show yellow while waiting for feedback
            css_ai_driver = ' bi bi-cpu css_large_icon cursor_hand text-warning ';
            css_ai_driver_title += ' processing... ';
        } else {
            // Use actual status from unit when not pending
            if (aiDriven) {
                css_ai_driver = ' bi bi-cpu css_large_icon cursor_hand text-success ';
                css_ai_driver_title += ' disable AI driver ';
            } else {
                css_ai_driver = ' bi bi-cpu css_large_icon cursor_hand ';
                css_ai_driver_title += ' enable AI driver ';
            }
        }

        // Check if text display is requested
        if (displayText) {
            // Remove css_large_icon for smaller icons when text is displayed
            const css_Track_small = css_Track.replace('css_large_icon', '').trim();
            const css_ai_driver_small = css_ai_driver.replace('css_large_icon', '').trim();
            return (
                <span id={"trackerOnOff_" + id?id:key} key={key} className={`${className} gap-5 `}>
                    <span title={css_Track_title} onClick={tracker_fixed_disabled ? undefined : (e) => this.fn_trackerOnOff(e)} className='pe-1 ' aria-disabled={tracker_fixed_disabled ? 'true' : undefined}>
                        <i className={`${css_Track_small} btn_bi_fixer`}></i>
                        {displayText}
                    </span>

                    <span id={"ai_" + id?id:key} title={css_ai_driver_title}  className='ps-2' onClick={aiSource ? (e) => this.fn_tracking_ai_driverOnOff(e) : undefined} aria-disabled={aiSource ? undefined : 'true'}>
                        <i className={`${css_ai_driver_small} btn_bi_fixer`}></i>
                        AI Driver
                    </span>
                </span>
            );
        }
        else {
            return (
                <span id={"trackerOnOff_" + id?id:key} key={key} className={className}>
                    <i className={css_Track} title={css_Track_title} onClick={tracker_fixed_disabled ? undefined : (e) => this.fn_trackerOnOff(e)} aria-disabled={tracker_fixed_disabled ? 'true' : undefined}></i>
                    &nbsp;
                    <i className={css_ai_driver} title={css_ai_driver_title} onClick={aiSource ? (e) => this.fn_tracking_ai_driverOnOff(e) : undefined} aria-disabled={aiSource ? undefined : 'true'}></i>
                </span>
            );
        }
    }
}

export default ClssCtrlObjectTracker;
