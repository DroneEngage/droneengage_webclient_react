import React from 'react';
import * as js_session from '../../js/state/session.js';

import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import { js_eventEmitter } from '../../js/events/js_eventEmitter'
import { subscribeUnitField } from '../../js/store/unitStore.js'
import { fn_findCaptureNs, fn_trackerStreamState, fn_captureHumanName } from '../../js/helpers/js_capture_routes.js'
import {
    fn_perceiveDetectionState,
    fn_perceiveSendDetecting,
    fn_primaryVisualTrackerState,
} from '../../js/js_perceive_thermal.js'


/**
 * Object tracker toggle button + AI driver toggle.
 *
 * Migrated from the class + shouldComponentUpdate(m_update counter) +
 * manual fn_subscribe/fn_unsubscribe pattern to field-granular
 * subscriptions, which re-render only when the specific tracker fields
 * change — not on every coarse EE_onTrackingStatusChanged for unrelated
 * units/fields.
 *
 * The CHIP colour comes from the unit-owned visual_tracker capability
 * state. The legacy m_ai_driven field remains the fallback for an older
 * tracker that does not publish that state.
 */
/** WC-0091: true while the unit has a live AI recognition module
 *  (e.g. de_perceive) - the only source that can drive the tracker. */
export function fn_hasAiSource(p_unit) {
    const modules = p_unit?.m_modules;
    return modules?.has_ai_recognition === true
        && modules?.has_ai_recognition_alive !== false;
}

export function fn_readAiPriority(p_unit) {
    const tracker_state = fn_primaryVisualTrackerState(p_unit?.m_Capabilities);
    if (typeof tracker_state?.ai_priority === 'boolean') {
        return tracker_state.ai_priority;
    }
    return p_unit?.m_tracker?.m_ai_driven === true;
}

export function fn_readEyeState(p_unit) {
    const legacy_active = p_unit?.m_tracker_ai?.m_active;
    const has_legacy = typeof legacy_active === 'boolean';
    const state = fn_perceiveDetectionState(
        p_unit?.m_Capabilities,
        has_legacy ? legacy_active === true : false);
    return {
        ...state,
        known: state.reported === true || has_legacy,
    };
}

class ClssCtrlObjectTracker extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_ai_driver_pending: false,
            m_ai_driver_expected_state: false,
        };
        this.key = Math.random().toString();
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.m_ai_driver_timeout = null;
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
            const fn_onAiDriven = () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({
                    m_update: prevState.m_update + 1,
                    m_ai_driver_pending: false,
                }));
            };
            const fn_onCapabilities = () => {
                if (me.m_flag_mounted === false) return;
                const tracker_state = fn_primaryVisualTrackerState(me.props.p_unit?.m_Capabilities);
                me.setState(prevState => ({
                    m_update: prevState.m_update + 1,
                    m_ai_driver_pending: prevState.m_ai_driver_pending === true
                        && tracker_state?.ai_priority === prevState.m_ai_driver_expected_state
                        ? false
                        : prevState.m_ai_driver_pending,
                }));
            };
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker.m_enable_gui_tracker', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker.m_active', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker.m_detected', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker.m_ai_driven', fn_onAiDriven));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker_ai.m_active', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Capabilities', fn_onCapabilities));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_modules', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Video.m_videoTracks', fn_onField));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        this.fn_clearAiDriverTimeout();
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_clearAiDriverTimeout() {
        if (this.m_ai_driver_timeout === null) return;
        clearTimeout(this.m_ai_driver_timeout);
        this.m_ai_driver_timeout = null;
    }

    fn_startAiDriverTimeout() {
        this.fn_clearAiDriverTimeout();
        this.m_ai_driver_timeout = setTimeout(() => {
            this.m_ai_driver_timeout = null;
            if (this.m_flag_mounted === false) return;
            this.setState({ m_ai_driver_pending: false });
        }, 3000);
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
        if (p_unit?.m_modules?.has_tracking !== true) return;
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
        if (p_unit?.m_modules?.has_tracking !== true) return;

        const eye_state = fn_readEyeState(p_unit);
        if (eye_state.known === true && eye_state.active !== true) {
            // The CHIP cannot use AI while detection is off. The press is the
            // wake-up path: start the EYE first, then let the unit report the
            // new state before the operator uses the CHIP itself.
            fn_perceiveSendDetecting(p_unit, eye_state.targets, true);
            return;
        }

        const new_state = fn_readAiPriority(p_unit) !== true;
        this.setState({
            m_ai_driver_pending: true,
            m_ai_driver_expected_state: new_state,
        });
        this.fn_startAiDriverTimeout();
        js_session.fn_getAndruavFacade().API_EnableTracking_AIDriver(p_unit, new_state);
    }

    render() {
        const { p_unit, title, displayText, className, id } = this.props;
        const key = this.key;
        const aiDriverPending = this.state.m_ai_driver_pending;
        const aiDriven = fn_readAiPriority(p_unit);
        const trackerGuiEnabled = p_unit && p_unit.m_tracker ? p_unit.m_tracker.m_enable_gui_tracker : undefined;
        const trackerActive = p_unit && p_unit.m_tracker ? p_unit.m_tracker.m_active : undefined;
        const trackerDetected = p_unit && p_unit.m_tracker ? p_unit.m_tracker.m_detected === true : false;
        const hasTracker = p_unit?.m_modules?.has_tracking === true;
        const tracker_stream_state = this.fn_trackerStreamState();
        const tracker_fixed_disabled = this.fn_trackerFixedDisabled(tracker_stream_state);

        // Determine tracker button styling
        let css_Track = '';
        let css_Track_title = title ? title : 'object tracker';
        if (!hasTracker)
        {
            css_Track = ' bi bi-chevron-bar-contract css_large_icon text-muted disabled ';
            css_Track_title += ' unavailable - no tracker module ';
        }
        else if (trackerDetected)
        {
            css_Track = ' bi bi-chevron-bar-contract css_large_icon cursor_hand text-danger ';
            css_Track_title += ' disable tracking ';
        }
        else if (trackerActive === true || trackerGuiEnabled === true)
        {
            css_Track = ' bi bi-chevron-bar-contract css_large_icon cursor_hand text-warning ';
            css_Track_title += ' disable tracking ';
        }
        else
        {
            css_Track = ' bi bi-chevron-bar-contract css_large_icon cursor_hand txt-theme-aware ';
            css_Track_title += ' enable tracking ';
        }

        if (hasTracker && tracker_fixed_disabled) {
            css_Track = ' bi bi-chevron-bar-contract css_large_icon text-muted disabled ';
            css_Track_title = tracker_stream_state.tracked_cam !== ''
                ? 'Tracker fixed to ' + fn_captureHumanName(p_unit, tracker_stream_state.tracked_cam)
                : 'Tracker fixed';
        }

        const tracker_disabled = !hasTracker || tracker_fixed_disabled;

        // Determine AI driver button styling
        let css_ai_driver = '';
        let css_ai_driver_title = 'AI Driver';

        const aiSource = fn_hasAiSource(p_unit);
        const eye_state = fn_readEyeState(p_unit);
        const eyeOff = eye_state.known === true && eye_state.active !== true;
        const chipUnavailable = !aiSource || !hasTracker;
        if (!aiSource) {
            css_ai_driver = ' bi bi-cpu css_large_icon text-muted disabled ';
            css_ai_driver_title += ' unavailable - no AI module runs ';
        } else if (!hasTracker) {
            css_ai_driver = ' bi bi-cpu css_large_icon text-muted disabled ';
            css_ai_driver_title += ' unavailable - no tracker module ';
        } else if (eyeOff) {
            css_ai_driver = ' bi bi-cpu css_large_icon text-muted disabled ';
            css_ai_driver_title += ' unavailable - EYE is off; press to start detection ';
        } else if (aiDriverPending) {
            css_ai_driver = ' bi bi-cpu css_large_icon cursor_hand text-warning ';
            css_ai_driver_title += ' processing... ';
        } else if (aiDriven) {
            css_ai_driver = ' bi bi-cpu css_large_icon cursor_hand text-success ';
            css_ai_driver_title += ' disable AI driver ';
        } else {
            css_ai_driver = ' bi bi-cpu css_large_icon cursor_hand txt-theme-aware ';
            css_ai_driver_title += ' enable AI driver ';
        }

        const chipClick = chipUnavailable ? undefined : (e) => this.fn_tracking_ai_driverOnOff(e);
        const chipAriaDisabled = chipUnavailable || eyeOff ? 'true' : undefined;

        // Check if text display is requested
        if (displayText) {
            // Remove css_large_icon for smaller icons when text is displayed
            const css_Track_small = css_Track.replace('css_large_icon', '').trim();
            const css_ai_driver_small = css_ai_driver.replace('css_large_icon', '').trim();
            return (
                <span id={"trackerOnOff_" + id?id:key} key={key} className={`${className} gap-5 `}>
                    <span title={css_Track_title} onClick={tracker_disabled ? undefined : (e) => this.fn_trackerOnOff(e)} className='pe-1 ' aria-disabled={tracker_disabled ? 'true' : undefined}>
                        <i className={`${css_Track_small} btn_bi_fixer`}></i>
                        {displayText}
                    </span>

                    <span id={"ai_" + id?id:key} title={css_ai_driver_title}  className='ps-2' onClick={chipClick} aria-disabled={chipAriaDisabled}>
                        <i className={`${css_ai_driver_small} btn_bi_fixer`}></i>
                        AI Driver
                    </span>
                </span>
            );
        }
        else {
            return (
                <span id={"trackerOnOff_" + id?id:key} key={key} className={className}>
                    <i className={css_Track} title={css_Track_title} onClick={tracker_disabled ? undefined : (e) => this.fn_trackerOnOff(e)} aria-disabled={tracker_disabled ? 'true' : undefined}></i>
                    &nbsp;
                    <i className={css_ai_driver} title={css_ai_driver_title} onClick={chipClick} aria-disabled={chipAriaDisabled}></i>
                </span>
            );
        }
    }
}

export default ClssCtrlObjectTracker;
