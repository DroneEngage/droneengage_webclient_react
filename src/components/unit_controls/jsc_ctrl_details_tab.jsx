import React from 'react';
import { withTranslation } from 'react-i18next';

import * as js_siteConfig from '../../js/config/js_siteConfig.js';
import { AndruavClientFacade as js_andruav_facade } from '../../js/protocol/server_comm/js_andruav_facade.js';
import { EVENTS as js_event } from '../../js/events/js_eventList.js';
import {EventBridge} from '../../js/hooks/EventBridge.jsx'
import { subscribeUnitField } from '../../js/store/unitStore.js';
import { js_andruavAuth } from '../../js/protocol/auth/js_andruav_auth.js';
import { fn_changeUDPPort } from '../../js/app/js_main.js';
import { ClssRX_MESSAGE } from '../gadgets/jsc_ctrl_rx_message_control.jsx';
import { ClssModuleDetails } from '../gadgets/jsc_ctrl_unit_module_details.jsx';
import { ClssAndruavExtraData } from '../gadgets/mobile/jsc_ctrl_andruav_extra_data.jsx';

class ClssCtrlUnitDetails extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_traffic_monitor: false,
            m_message: [],
            m_update: 0,
            expandedModule: null, // State to track which module is expanded
            expandedCaps: null    // TASK-P3-02: expanded capability namespace
        };

        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.key = Math.random().toString();

        // EE_OldModule (global main-module version signal) is still owned
        // by the EventBridge sibling rendered below (see render()), which
        // auto-unsubscribes on unmount via useEventSubscription. Per-unit
        // telemetry fields are subscribed via subscribeUnitField below.
    }

    componentWillUnmount() {
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // Field-granular re-render: replaces the coarse EE_unitUpdated
        // trigger. m_received_msg co-updates with m_received_bytes /
        // m_lastActiveTime in the same write (see runtime.js), so one
        // subscription covers all three displayed message-accounting fields.
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            const fields = ['m_Messages.m_received_msg', 'm_modules.m_list', 'm_Video.m_total_transfer_bytes', 'm_Capabilities'];
            for (const fp of fields) {
                this.m_unsubs.push(subscribeUnitField(partyId, fp, () => this.fn_refresh()));
            }
            // TASK-P3-02: pull the registry snapshot; units without 1089
            // support ignore the request.
            js_andruav_facade.API_requestCapabilities(this.props.p_unit);
        }
    }

    fn_refresh() {
        if (this.m_flag_mounted === false) return;
        this.setState((prevState) => ({ 'm_update': prevState.m_update + 1 }));
    }

    fn_changeTelemetryPort(p_andruavUnit) {
        if (p_andruavUnit == null) return;
        fn_changeUDPPort(p_andruavUnit);
    }

    fn_resetMsgCounter(p_andruavUnit) {
        if (p_andruavUnit === null || p_andruavUnit === undefined) return;
        p_andruavUnit.m_Messages.fn_reset();
    }

    fn_toggleTrafficMonitor() {
        this.setState({ 'm_traffic_monitor': !this.state.m_traffic_monitor });
    }

    // Toggle module expansion
    fn_toggleModuleExpansion(i) {
        this.setState(prevState => ({
            expandedModule: prevState.expandedModule === i ? null : i
        }));
    }

    // Toggle capability namespace expansion
    fn_toggleCapExpansion(ns) {
        this.setState(prevState => ({
            expandedCaps: prevState.expandedCaps === ns ? null : ns
        }));
    }

    /**
     * TASK-P3-02: one-line param summary for an action, e.g.
     * "count:int(1..100)=1, mode:enum(a|b)". Returns "" when no params.
     */
    fn_capActionParams(action) {
        const params = action?.params;
        if (params == null || typeof params !== 'object') return '';
        const parts = [];
        for (const name of Object.keys(params)) {
            const prm = params[name];
            if (prm == null || typeof prm !== 'object') continue;
            let s = name + ':' + (Array.isArray(prm.type) ? prm.type.join('|') : (prm.type ?? '?'));
            if (prm.type === 'enum' && Array.isArray(prm.values)) {
                s += '(' + prm.values.join('|') + ')';
            } else if (prm.min !== undefined || prm.max !== undefined) {
                s += '(' + (prm.min ?? '') + '..' + (prm.max ?? '') + ')';
            }
            if (prm.default !== undefined) s += '=' + String(prm.default);
            parts.push(s);
        }
        return parts.join(', ');
    }

    /**
     * TASK-P3-02: the "Capabilities" section — one row per namespace from
     * the unit's merged UNIT_CAPABILITIES (1089) view. Rows are collapsed
     * by default; expanding shows actions (with param summaries), events
     * and the current MODULE_STATE values.
     */
    fn_renderCapabilities(v_andruavUnit, t) {
        const capsView = v_andruavUnit.m_Capabilities;
        if (capsView == null || capsView.caps == null) return null;
        const entries = Object.entries(capsView.caps);
        if (entries.length === 0) return null;

        return (
            <div key={this.key + 'caps'} className='row css_margin_zero padding_zero border-top border-secondary'>
                <div key={this.key + 'caps_1'} className="col-12 mt-1">
                    <div key={this.key + 'caps_t'} className="textunit user-select-none m-0">
                        <span><small><b>{t('capabilities')}</b></small></span>
                    </div>
                    {entries.map(([ns, entry]) => {
                        const isExpanded = this.state.expandedCaps === ns;
                        const isBridge = entry?.src === 'bridge';
                        const advert = entry?.advert;
                        const actions = isBridge ? (entry?.actions ?? [])
                            : Object.keys(advert?.actions ?? {});
                        const events = isBridge ? [] : Object.keys(advert?.events ?? {});
                        const stateObj = capsView.state?.[ns];
                        const stateKeys = (stateObj != null && typeof stateObj === 'object') ? Object.keys(stateObj) : [];
                        return (
                            <div key={this.key + 'cap_' + ns} className='row css_margin_zero padding_zero'>
                                <div key={this.key + 'caph_' + ns} onClick={() => this.fn_toggleCapExpansion(ns)} style={{ width: '100%' }} className='cursor_hand'>
                                    <span>
                                        <small>
                                            {isExpanded ? '\u00a0-\u00a0' : '\u00a0+\u00a0'}
                                            <b className='text-success'>{ns}</b>
                                            &nbsp;<span className='text-warning'>{isBridge ? 'bridge' : (entry?.module ?? '')}&nbsp;{entry?.ver ?? ''}</span>
                                        </small>
                                    </span>
                                </div>
                                {isExpanded && (
                                    <div key={this.key + 'capd_' + ns} className='col-12'>
                                        <small>
                                            {actions.length > 0 && (
                                                <div key={this.key + 'capa_' + ns}>
                                                    <b>{t('actions_colon')}</b>&nbsp;
                                                    {isBridge
                                                        ? actions.join(', ')
                                                        : Object.entries(advert.actions).map(([act, def]) => {
                                                            const params = this.fn_capActionParams(def);
                                                            return (
                                                                <div key={this.key + 'capa_' + ns + act} className='ms-2'>
                                                                    <span className='text-info'>{act}</span>
                                                                    {params !== '' && <span className='text-muted'>&nbsp;({params})</span>}
                                                                    {def?.desc && <span className='text-muted'>&nbsp;— {def.desc}</span>}
                                                                </div>
                                                            );
                                                        })}
                                                </div>
                                            )}
                                            {events.length > 0 && (
                                                <div key={this.key + 'cape_' + ns}>
                                                    <b>{t('events_colon')}</b>&nbsp;{events.join(', ')}
                                                </div>
                                            )}
                                            {stateKeys.length > 0 && (
                                                <div key={this.key + 'caps_' + ns}>
                                                    <b>{t('state_colon')}</b>&nbsp;
                                                    {stateKeys.map(k => <span key={this.key + 'capst_' + ns + k} className='text-muted ms-1'>{k}={String(stateObj[k])}</span>)}
                                                </div>
                                            )}
                                        </small>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    }

    render() {
        const { t } = this.props;
        const v_andruavUnit = this.props.p_unit;
        let module_version = [];

        //module_version.push(<span key={this.key + 'set_andruav'}>Andruav</span>);
        const mainModule = {
            i: (v_andruavUnit.fn_getIsDE() === false) ? 'Andruav' : 'Drone Engage',  // e.g., "Andruav Core" – add 'main_module' to your i18n keys
            v: v_andruavUnit.fn_getVersion(),
            d: false,  // Assume m_isConnected exists; fallback: Date.now() - new Date(v_andruavUnit.m_Messages.m_lastActiveTime) > 30000
            z: 0,
            version_info: v_andruavUnit.m_module_version_info
        };
        const expected_main_version = mainModule.version_info?.version;
        if (expected_main_version && mainModule.v != null && mainModule.v !== 'unknown') {
            mainModule.z = v_andruavUnit.m_modules.compareVersions(mainModule.v, expected_main_version);
        }
        const main_module_needs_upgrade = (mainModule.v != null) && (mainModule.v !== 'unknown') && (mainModule.z === -1);
        const isExpanded = this.state.expandedModule === mainModule.i;
        
        if (js_siteConfig.CONST_FEATURE.DISABLE_VERSION_NOTIFICATION !== true) {
            const main_module = (<div key={this.key + 'main_module'} className='row'>
                <div id={this.key + mainModule.i} key={this.key + mainModule.i} onClick={() => this.fn_toggleModuleExpansion(mainModule.i)} style={{ width: '100%' }}>
                    <span>
                        {isExpanded ? '\u00a0-\u00a0' : '\u00a0+\u00a0'}
                        {mainModule.d === true ? (
                            <span className='text-danger'>{mainModule.i}&nbsp;{mainModule.v}</span>
                        ) : (
                            <span
                                className={main_module_needs_upgrade ? 'text-warning' : 'text-success'}
                                title={main_module_needs_upgrade ? t('module_needs_upgrade') : t('version_ok')}
                            >
                                {mainModule.i}&nbsp;{mainModule.v}
                                {main_module_needs_upgrade && <>&nbsp;<i className="bi-exclamation-circle-fill"></i></>}
                            </span>
                        )}
                        {mainModule.d === true && <span className='blink_alert animate_iteration_5s'>&nbsp;{t('offline')}</span>}
                    </span>

                </div>
                <ClssModuleDetails key={this.key + 'mod_' + mainModule.i} module={mainModule} p_unit={this.props.p_unit} isExpanded={isExpanded} t={t} s />
            </div>);
            module_version.push(main_module);
        }

        if (v_andruavUnit.m_modules.m_list.length === 0) {
            module_version.push(<span key={this.key + 'set_nm'} className='text-warning'>&nbsp;{t('no_modules_connected')} </span>);
        } else {
            if (js_siteConfig.CONST_FEATURE.DISABLE_VERSION_NOTIFICATION !== true) {
                const modules = v_andruavUnit.m_modules.m_list.map((module, index) => {
                    const isExpanded = this.state.expandedModule === module.i;
                    return (
                        <div key={this.key + 'module_' + index} className='row'>
                            <div id={this.key + module.i} key={this.key + module.i} onClick={() => this.fn_toggleModuleExpansion(module.i)} style={{ width: '100%' }}>
                                <span>
                                    {isExpanded ? '\u00a0-\u00a0' : '\u00a0+\u00a0'}
                                    {module.d === true ? (
                                        <span className='text-danger'>{module.i}&nbsp;{module.v}</span>
                                    ) : (
                                        <span
                                            className={module.z === -1 ? 'text-warning' : 'text-success'}
                                            title={module.z === -1 ? t('module_needs_upgrade') : t('version_ok')}
                                        >
                                            {module.i}&nbsp;{module.v}
                                            {module.z === -1 && <>&nbsp;<i className="bi-exclamation-circle-fill"></i></>}
                                        </span>
                                    )}
                                    {module.d === true && <span className='blink_alert animate_iteration_5s'>&nbsp;{t('offline')}</span>}
                                </span>

                            </div>
                            <ClssModuleDetails key={this.key + 'mod_' + module.i} module={module} p_unit={this.props.p_unit} isExpanded={isExpanded} t={t} />
                        </div>
                    );
                });
                module_version.push(...modules);
            }
        }


        let cmd_btns = [];
        if (js_siteConfig.CONST_FEATURE.DISABLE_UDPPROXY_UPDATE !== true) {
            if (js_andruavAuth.fn_do_canControl()) {
                cmd_btns.push(
                    <div key={this.key + 'settings_cb1'} className='row css_margin_zero padding_zero border-top border-secondary'>
                        <div key={this.key + 'settings_cb11'} className="col-12 mt-1">
                            <div key={this.key + 'settings_cb12'} className='row al_l css_margin_zero d-flex '>
                                <div key={this.key + 'settings_cb121'} className='col-6 col-sm-3 user-select-none '>
                                    <p key={this.key + 'settings_cb1211'} className=' rounded-3 text-white bg-danger cursor_hand textunit_nowidth al_c' title={t('change_udp_proxy_port')} onClick={() => this.fn_changeTelemetryPort(v_andruavUnit)}>{t('proxy_port')}</p>
                                </div>
                                <div key={this.key + 'settings_cb122'} className='col-6 col-sm-3 user-select-none '>
                                    <p key={this.key + 'settings_cb1221'} className=' rounded-3 text-white bg-primary cursor_hand textunit_nowidth al_c' title={t('reset_counters')} onClick={() => this.fn_resetMsgCounter(v_andruavUnit)}>{t('reset')}</p>
                                </div>
                            </div>
                        </div>
                    </div>
                );
            }
        }

        let cmd_data = [];
        if (this.state.m_traffic_monitor === true) {
            cmd_data.push(
                <div key={this.key + 'settings_cd1'} className='row css_margin_zero padding_zero border-top border-secondary'>
                    <div key={this.key + 'settings_cd11'} className="col-12 mt-1">
                        <ClssRX_MESSAGE key={this.key + 'settings_cd111'} p_unit={v_andruavUnit} />
                    </div>
                </div>
            );
        }

        const v_date = (new Date(v_andruavUnit.m_Messages.m_lastActiveTime));

        return (
            <div key={v_andruavUnit.getPartyID() + 'settings'} style={{ position: 'relative' }}>
                <EventBridge eventName={js_event.EE_OldModule} onEvent={() => this.fn_refresh()} />
                <div key={v_andruavUnit.getPartyID() + 'settings_1'} className='row css_margin_zero padding_zero '>
                    <div key={v_andruavUnit.getPartyID() + 'settings_01'} className="col-4 cursor_hand">
                        <p key={v_andruavUnit.getPartyID() + 'settings_011'} className="textunit_w135 user-select-all m-0 no-wrap" onClick={(e) => this.fn_toggleTrafficMonitor(e)}>
                            <span>
                                <small>
                                    <b>{t('received_colon')}&nbsp;
                                        <span className='text-warning'>
                                            {v_andruavUnit.m_Messages.m_received_bytes > 1024 * 1024
                                                ? (v_andruavUnit.m_Messages.m_received_bytes / (1024 * 1024)).toFixed(2) + ' MB'
                                                : (v_andruavUnit.m_Messages.m_received_bytes / 1024).toFixed(2) + ' KB'}
                                        </span>
                                    </b>
                                </small>
                            </span>
                        </p>
                    </div>

                    <div key={v_andruavUnit.getPartyID() + 'settings_11'} className="col-4 cursor_hand">
                        <p key={v_andruavUnit.getPartyID() + 'settings_111'} className="textunit_w135 user-select-all m-0 no-wrap" onClick={(e) => this.fn_toggleTrafficMonitor(e)}>
                            <span>
                                <small>
                                    <b>{t('video_data_colon')}&nbsp;
                                        <span className='text-warning'>
                                            {v_andruavUnit.m_Video.m_total_transfer_bytes > 1024 * 1024
                                                ? (v_andruavUnit.m_Video.m_total_transfer_bytes / (1024 * 1024)).toFixed(2) + ' MB'
                                                : (v_andruavUnit.m_Video.m_total_transfer_bytes / 1024).toFixed(2) + ' KB'}
                                        </span>
                                    </b>
                                </small>
                            </span>
                        </p>
                    </div>

                    <div key={v_andruavUnit.getPartyID() + 'settings_12'} className="col-4 cursor_hand">
                        <p className="textunit_w135 user-select-all m-0 no-wrap" key={v_andruavUnit.getPartyID() + 'SC_51'} onClick={(e) => this.fn_toggleTrafficMonitor(e)}>
                            <span>
                                <small>
                                    <b>{t('received_msgs_colon')} <span className='text-warning'>{v_andruavUnit.m_Messages.m_received_msg} </span></b>
                                </small>
                            </span>
                        </p>
                    </div>
                </div>
                {v_andruavUnit.fn_isAndruav() && (
                    <ClssAndruavExtraData key={this.key + 'extra_data'} p_unit={v_andruavUnit} t={t} />
                )}
                <div key={v_andruavUnit.getPartyID() + 'settings_2'} className='row css_margin_zero padding_zero '>
                    <div key={v_andruavUnit.getPartyID() + 'settings_21'} className="col-12 ">
                        <div key={v_andruavUnit.getPartyID() + 'settings_211'} className="textunit user-select-none cursor_hand m-0">
                            <span><small><b>{module_version}</b></small></span>
                        </div>
                    </div>
                </div>
                {this.fn_renderCapabilities(v_andruavUnit, t)}
                <div key={v_andruavUnit.getPartyID() + 'settings_3'} className='row css_margin_zero padding_zero '>
                    <div key={v_andruavUnit.getPartyID() + 'settings_31'} className="col-12">
                        <p key={v_andruavUnit.getPartyID() + 'settings_311'} className="textunit user-select-all m-0">
                            <span>
                                <small>
                                    <b>{t('last_active_colon')} <span className='text-warning'><small><b>{v_date.toUTCString()}</b></small></span></b>
                                </small>
                            </span>
                        </p>
                    </div>
                </div>
                {cmd_btns}
                {cmd_data}
            </div>
        );
    }
}

const ClssCtrlUnitDetailsTranslated = withTranslation()(ClssCtrlUnitDetails);
export { ClssCtrlUnitDetailsTranslated as ClssCtrlUnitDetails};