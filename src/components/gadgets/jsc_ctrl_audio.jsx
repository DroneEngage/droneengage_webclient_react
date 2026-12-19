import React from 'react';
import * as js_session from '../../js/state/session.js';

import { EVENTS as js_event } from '../../js/events/js_eventList.js'
import {EventBridge} from '../../js/hooks/EventBridge.jsx'
import { subscribeUnitField } from '../../js/store/unitStore.js';

export class ClssCtrlAUDIO extends React.Component {

    constructor() {
        super();
        this.state = {
            m_update: 0,
            m_currentLanguage: 'en',
            m_pitch: 50,
            m_volume: 50
        };

        this.m_flag_mounted = false;

        this.m_langs = ['en', 'ar', 'es', 'ru', 'ja']
        this.m_languageNames = { 'en': 'english', 'ar': 'عربي', 'es': 'español', 'ru': 'Русский', 'ja': '日本語' };

        this.m_textRef = React.createRef();
        this.m_pitchRef = React.createRef();
        this.m_volumeRef = React.createRef();
        this.m_languageRef = React.createRef();
        this.m_soundSelectRef = React.createRef();
        this.m_unsubs = [];
    }


    componentDidMount() {
        this.m_flag_mounted = true;
        // Request the sound file library from the unit's sound module so the
        // dropdown can be populated. The request is a RemoteExecute that is
        // forwarded to subscribed modules; non-DE units simply have no module
        // to handle it, so sending unconditionally is safe.
        const v_andruavUnit = this.props.p_unit;
        if (v_andruavUnit && v_andruavUnit.getPartyID && v_andruavUnit.getPartyID()) {
            js_session.fn_getAndruavFacade().API_requestSoundList(v_andruavUnit, null);
            // Field-granular: re-render only when m_Sound.m_files changes,
            // replacing the coarse EE_onSoundListUpdated trigger.
            const me = this;
            this.m_unsubs.push(subscribeUnitField(v_andruavUnit.getPartyID(), 'm_Sound.m_files', () => {
                if (me.m_flag_mounted) {
                    me.setState((prevState) => ({ m_update: prevState.m_update + 1 }));
                }
            }));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_setLanguage(en) {
        this.setState({ m_currentLanguage: en });
    }

    fn_textToSpeech(p_andruavUnit) {
        const p_text = this.m_textRef.current.value;
        const p_language = this.state.m_currentLanguage;
        const p_pitch = parseInt(this.m_pitchRef.current.value);
        const p_volume = parseInt(this.m_volumeRef.current.value);
        js_session.fn_getAndruavFacade().API_soundTextToSpeech(p_andruavUnit, p_text, p_language, p_pitch, p_volume);
    }

    fn_playFile(p_andruavUnit) {
        const p_file = this.m_soundSelectRef.current ? this.m_soundSelectRef.current.value : '';
        if (p_file === '' || p_file === null || p_file === undefined) return;
        js_session.fn_getAndruavFacade().API_soundPlayFile(p_andruavUnit, p_file);
    }

    fn_stopFile(p_andruavUnit) {
        js_session.fn_getAndruavFacade().API_soundStopFile(p_andruavUnit);
    }

    render() {
        const v_andruavUnit = this.props.p_unit;
        let v_vol_disabled = false;
        let v_pitch_disabled = false;
        let v_language_disabled = false;
        let v_file_disabled = false;

        if (v_andruavUnit.fn_getIsDE() === false)
        {
            v_vol_disabled = true;
            v_pitch_disabled = true;
            v_language_disabled = true;
            // Play-file is only supported by the DroneEngage sound module, not
            // native Andruav firmware, which only implements text-to-speech.
            v_file_disabled = true;
        }
        const id = v_andruavUnit.getPartyID() + "_ctl_audio";
        // Sound file library received from the unit's sound module via
        // CONST_TYPE_AndruavMessage_SOUND_LIST. Each entry: { n: name, f: file_path }.
        const v_soundFiles = (v_andruavUnit.m_Sound && Array.isArray(v_andruavUnit.m_Sound.m_files))
            ? v_andruavUnit.m_Sound.m_files
            : [];
        return (
            <div id={id} key={id} className="px-2 py-1">
                <EventBridge eventName={js_event.EE_BattViewToggle} onEvent={(data) => this.fn_toggle_global(data)} />

                <div className="border border-secondary rounded-3 p-3 mb-3 bg-4">
                    <div className="d-flex align-items-start justify-content-between gap-2 mb-2">
                        <div>
                            <div className="small text-uppercase fw-semibold text-body-secondary">Text to speech</div>
                            <label className="form-label mb-0" htmlFor={v_andruavUnit.getPartyID() + 'atxt'}>Message</label>
                        </div>
                        <select id={v_andruavUnit.getPartyID() + "_aln"} ref={this.m_languageRef}
                            className="form-select form-select-sm w-auto bg-dark text-light"
                            aria-label="Speech language"
                            value={this.state.m_currentLanguage}
                            disabled={v_language_disabled}
                            onChange={(e) => this.fn_setLanguage(e.target.value)}>
                            {this.m_langs.map((language) => (
                                <option key={v_andruavUnit.getPartyID() + '_aln_' + language} value={language}>
                                    {this.m_languageNames[language] || language}
                                </option>
                            ))}
                        </select>
                    </div>

                    <textarea id={v_andruavUnit.getPartyID() + 'atxt'} ref={this.m_textRef} className="form-control mb-3 bg-dark txt-theme-aware" rows="3" placeholder="What's up?" required
                        onKeyDown={(e) => e.stopPropagation()}
                        onKeyUp={(e) => e.stopPropagation()}></textarea>

                    <div className="row g-3 mb-3">
                        <div className="col-6">
                            <div className="d-flex justify-content-between small text-body-secondary">
                                <label htmlFor={v_andruavUnit.getPartyID() + 'prng'}>Pitch</label>
                                <span>{this.state.m_pitch}</span>
                            </div>
                            <input type="range" min="0" max="100" className="form-range w-100" id={v_andruavUnit.getPartyID() + 'prng'} ref={this.m_pitchRef} disabled={v_pitch_disabled} defaultValue="50"
                                onChange={(e) => this.setState({ m_pitch: parseInt(e.target.value) })} />
                        </div>
                        <div className="col-6">
                            <div className="d-flex justify-content-between small text-body-secondary">
                                <label htmlFor={v_andruavUnit.getPartyID() + 'vrng'}>Volume</label>
                                <span>{this.state.m_volume}</span>
                            </div>
                            <input type="range" min="0" max="100" className="form-range w-100" id={v_andruavUnit.getPartyID() + 'vrng'} ref={this.m_volumeRef} disabled={v_vol_disabled} defaultValue="50"
                                onChange={(e) => this.setState({ m_volume: parseInt(e.target.value) })} />
                        </div>
                    </div>

                    <div className="d-grid">
                        <button key={v_andruavUnit.getPartyID() + 'audio_2214'} type="button" className="btn btn-danger" title="Speak the text on the unit" onClick={() => this.fn_textToSpeech(v_andruavUnit)}>
                            <i className="bi bi-megaphone-fill me-1" aria-hidden="true"></i>
                            Speak on unit
                        </button>
                    </div>
                </div>

                <div className="border border-secondary rounded-3 p-3 bg-4">
                    <div className="small text-uppercase fw-semibold text-body-secondary mb-2">Sound file</div>
                    <label className="form-label" htmlFor={v_andruavUnit.getPartyID() + 'asnd'}>Sample</label>
                    <div className="d-flex gap-2">
                        <select className="form-select bg-dark text-light flex-grow-1" style={{ minWidth: 0 }} id={v_andruavUnit.getPartyID() + 'asnd'} ref={this.m_soundSelectRef} disabled={v_file_disabled} defaultValue="" aria-label="Sound file">
                            <option value="" disabled>Select sound...</option>
                            {v_soundFiles.map((entry, index) => (
                                <option key={v_andruavUnit.getPartyID() + 'asnd_' + index} value={entry.f}>{entry.n}</option>
                            ))}
                        </select>
                        <button key={v_andruavUnit.getPartyID() + 'audio_2215'} type="button" className="btn btn-outline-danger" title="Play selected sound on the unit" aria-label="Play selected sound on the unit" onClick={() => this.fn_playFile(v_andruavUnit)}>
                            <i className="bi bi-play-fill" aria-hidden="true"></i>
                        </button>
                        <button key={v_andruavUnit.getPartyID() + 'audio_2216'} type="button" className="btn btn-outline-light" title="Stop sound playback on the unit" aria-label="Stop sound playback on the unit" onClick={() => this.fn_stopFile(v_andruavUnit)}>
                            <i className="bi bi-stop-fill" aria-hidden="true"></i>
                        </button>
                    </div>
                    <div className="form-text small mt-2">The list comes from the sound module on the unit.</div>
                </div>
            </div>
        );
    }
}
