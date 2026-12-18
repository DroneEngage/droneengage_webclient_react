import React from 'react';
import { withTranslation } from 'react-i18next';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import { js_webrtcstream } from '../../js/js_webrtcthin2.js';

/**
 * GL-0253 (VC-6): voice chat gadget - half-duplex push-to-listen and
 * push-to-talk over the existing WebRTC signalling. Buttons appear only
 * when the unit advertises the matching de.cap namespace in its
 * capability registry (m_Capabilities.caps): 'microphone' shows Listen
 * (channel=mic, GL-0251), 'speaker' shows Talk (channel=spk, GL-0252).
 * This is separate from the SAY (text-to-speech) Audio tab.
 */
export class ClssCtrlVOICE extends React.Component {

    constructor() {
        super();
        this.state = {
            m_update: 0,
            m_listening: false,
            m_talking: false
        };

        this.m_flag_mounted = false;
        this.m_unsubs = [];
    }


    componentDidMount() {
        this.m_flag_mounted = true;
        const v_andruavUnit = this.props.p_unit;
        if (v_andruavUnit && v_andruavUnit.getPartyID && v_andruavUnit.getPartyID()) {
            // Re-render when the unit's capability registry (1089) lands or
            // changes - the voice buttons key off caps.microphone/speaker.
            const me = this;
            this.m_unsubs.push(subscribeUnitField(v_andruavUnit.getPartyID(), 'm_Capabilities', () => {
                if (me.m_flag_mounted) {
                    me.setState((prevState) => ({ m_update: prevState.m_update + 1 }));
                }
            }));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        // Never leave a held channel open behind a destroyed tab.
        this.fn_listenRelease();
        this.fn_talkRelease();
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }


    fn_listenPress() {
        const v_andruavUnit = this.props.p_unit;
        if (!v_andruavUnit?.getPartyID?.()) return;
        // Half-duplex: listening releases a held talk first.
        this.fn_talkRelease();
        this.setState({ m_listening: true });
        js_webrtcstream.startListening(v_andruavUnit.getPartyID());
    }

    fn_listenRelease() {
        if (!this.state.m_listening) return;
        this.setState({ m_listening: false });
        js_webrtcstream.stopListening(this.props.p_unit?.getPartyID?.());
    }

    fn_talkPress() {
        const v_andruavUnit = this.props.p_unit;
        if (!v_andruavUnit?.getPartyID?.()) return;
        // Half-duplex: talking releases a held listen first.
        this.fn_listenRelease();
        this.setState({ m_talking: true });
        js_webrtcstream.startTalking(v_andruavUnit.getPartyID());
    }

    fn_talkRelease() {
        if (!this.state.m_talking) return;
        this.setState({ m_talking: false });
        js_webrtcstream.stopTalking(this.props.p_unit?.getPartyID?.());
    }


    render() {
        const { t } = this.props;
        const v_andruavUnit = this.props.p_unit;
        const caps = v_andruavUnit?.m_Capabilities?.caps ?? {};
        const has_microphone = caps['microphone'] !== null && caps['microphone'] !== undefined;
        const has_speaker = caps['speaker'] !== null && caps['speaker'] !== undefined;

        if (!has_microphone && !has_speaker) {
            return (
                <div className="pt-2 txt-theme-faint">
                    {t('voice.none', 'This unit does not advertise voice capabilities.')}
                </div>
            );
        }

        const listen_css = 'btn me-2 user-select-none ' + (this.state.m_listening ? 'btn-danger' : 'btn-outline-warning');
        const talk_css = 'btn user-select-none ' + (this.state.m_talking ? 'btn-danger' : 'btn-outline-warning');

        return (
            <div className="pt-2">
                <div className="d-flex align-items-center ms-3">
                    {has_microphone === true && (
                        <button
                            type="button"
                            className={listen_css}
                            onPointerDown={() => this.fn_listenPress()}
                            onPointerUp={() => this.fn_listenRelease()}
                            onPointerLeave={() => this.fn_listenRelease()}
                            onPointerCancel={() => this.fn_listenRelease()}
                            title={t('voice.listen_hint', 'Hold to hear the unit microphone')}
                        >
                            <i className="bi bi-headphones me-1"></i>
                            {t('voice.listen', 'Listen')}
                        </button>
                    )}
                    {has_speaker === true && (
                        <button
                            type="button"
                            className={talk_css}
                            onPointerDown={() => this.fn_talkPress()}
                            onPointerUp={() => this.fn_talkRelease()}
                            onPointerLeave={() => this.fn_talkRelease()}
                            onPointerCancel={() => this.fn_talkRelease()}
                            title={t('voice.talk_hint', 'Hold to talk to the unit speaker')}
                        >
                            <i className="bi bi-mic-fill me-1"></i>
                            {t('voice.talk', 'Talk')}
                        </button>
                    )}
                </div>
                <div className="form-text txt-theme-faint mt-2">
                    {t('voice.hold_hint', 'Press and hold - release to hang up.')}
                </div>
            </div>
        );
    }
}

export default withTranslation()(ClssCtrlVOICE);
