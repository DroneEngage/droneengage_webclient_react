import React from 'react';
import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import { EventBridge } from '../../js/hooks/EventBridge.jsx'

/**
 * fps is ephemeral event-payload data (EE_onWebRTC_Video_Statistics carries
 * {unit, fps, track_id}), not a field stored on the unit object, so it is
 * not a field-subscription candidate - it stays as local state fed
 * directly by the (leak-proof) EventBridge subscription.
 */
class ClssCtrlVideoFPS extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_actual_fps: 0,
            m_tick: 0,
        };
        this.key = Math.random().toString();
    }

    fn_onVideoStatistics(p_obj) {
        // {'unit':,'fps':, 'rx':bytesReceived}
        if ((this.props.p_unit.getPartyID() !== p_obj.unit.getPartyID()) || (this.props.track_id !== p_obj.track_id)) return;
        this.setState(prevState => ({
            m_actual_fps: p_obj.fps,
            m_tick: prevState.m_tick + 1,
        }));
    }

    render() {
        const { id, className, title } = this.props;
        const key = this.key;
        const actualFps = this.state.m_actual_fps;
        const tick = this.state.m_tick;

        let css_Track = ' txt-theme-aware ';
        let css_Track_title = title ? title : 'video fps';

        if (isNaN(actualFps))
        {
            css_Track = ' d-none ';
        }

        return (
                <i
                id={id ? id : key}
                key={key}
                className={css_Track + " css_large_icon " + className}
                title={css_Track_title}
                    >
                    <EventBridge eventName={js_event.EE_onWebRTC_Video_Statistics} onEvent={(p_obj) => this.fn_onVideoStatistics(p_obj)} />
                    <span style={{ fontFamily: 'monospace', display: 'inline-block', width: '3ch', textAlign: 'right' }}>{Math.max(0, parseInt(actualFps) || 0)}</span>
                    {tick % 2 === 0 ? (
                        <span className="text-success">.</span>
                    ) : (
                        <span className="text-secondary">.</span>
                    )}
                    {` fps`}
                    </i>
            );
    }
}

export default ClssCtrlVideoFPS;
