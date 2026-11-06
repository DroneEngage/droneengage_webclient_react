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
import { CONST_CPU_USAGE_WARNING_PCT, CONST_CPU_USAGE_DANGER_PCT } from '../../js/config/constants.js';

class ClssCtrlUnitDetails extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_traffic_monitor: false,
            m_message: [],
            m_update: 0,
            expandedModule: null, // State to track which module is expanded
            expandedCaps: null,   // TASK-P3-02: expanded capability namespace
            activeBoard: null     // WC-0032: active per-board tab in module list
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
            // 'm_SignalStatus.m_mobile' mounts the phone-signal block
            // (ClssAndruavExtraData) the first time a CommSignalsStatus
            // message arrives; the block itself subscribes to the level/
            // type/operator fields it renders.
            const fields = ['m_Messages.m_received_msg', 'm_modules.m_list', 'm_Video.m_total_transfer_bytes', 'm_Capabilities', 'm_cpu', 'm_SignalStatus.m_mobile'];
            for (const fp of fields) {
                this.m_unsubs.push(subscribeUnitField(partyId, fp, () => this.fn_refresh()));
            }
            // TASK-P3-02: pull the registry snapshot; units without 1089
            // support ignore the request. Skipped when the Capabilities
            // section is disabled with mission planning.
            if (js_siteConfig.CONST_FEATURE.DISABLE_MISSION_PLANNING !== true) {
                js_andruav_facade.API_requestCapabilities(this.props.p_unit);
            }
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

    // WC-0032: switch the active per-board tab in the module list
    fn_setActiveBoard(p_key) {
        this.setState({ activeBoard: p_key });
    }

    /**
     * WC-0032: one module row (expandable header + ClssModuleDetails card).
     * p_pu is the module's process CPU % from the CPU summary (null when the
     * unit reports none); p_isBusy marks the highest-pu module of a busy board.
     */
    fn_renderModuleRow(t, module, index, p_pu, p_isBusy) {
        const isExpanded = this.state.expandedModule === module.i;
        const needsUpgrade = module.z === -1;
        // Built-in andruav_* modules share the APK version - no standalone
        // version, so a flat label with no card and no expand. The
        // Andruav-APK row (is_apk_row) is the exception: it expands to the
        // Andruav card (CONST_MODULE_VERSIONS.andruav).
        const moduleKey = module.k ?? module.i ?? '';
        const isBuiltin = module.is_apk_row !== true && moduleKey.startsWith('andruav_');
        if (isBuiltin === true) {
            return (
                <div key={this.key + 'module_' + index} className='row'>
                    <div style={{ width: '100%' }}>
                        <span>
                            &nbsp;&nbsp;
                            <span className={module.d === true ? 'text-danger' : (needsUpgrade ? 'text-warning' : 'text-success')}>
                                {module.i}&nbsp;{module.v}
                            </span>
                            {module.d === true && <span className='blink_alert animate_iteration_5s'>&nbsp;{t('offline')}</span>}
                            {p_isBusy === true && <span className='badge bg-warning text-dark ms-1'>{t('busy')}</span>}
                        </span>
                    </div>
                </div>
            );
        }
        return (
            <div key={this.key + 'module_' + index} className='row'>
                <div id={this.key + module.i} key={this.key + module.i} onClick={() => this.fn_toggleModuleExpansion(module.i)} style={{ width: '100%' }}>
                    <span>
                        {isExpanded ? '\u00a0-\u00a0' : '\u00a0+\u00a0'}
                        {module.d === true ? (
                            <span className='text-danger'>{module.i}&nbsp;{module.v}</span>
                        ) : module.is_apk_row === true ? (
                            <span
                                className={needsUpgrade ? 'text-warning' : 'text-white'}
                                title={needsUpgrade ? t('module_needs_upgrade') : t('version_ok')}
                            >
                                {module.i}({module.v})
                                {needsUpgrade && <>&nbsp;<i className="bi-exclamation-circle-fill"></i></>}
                            </span>
                        ) : (
                            <span
                                className={needsUpgrade ? 'text-warning' : 'text-success'}
                                title={needsUpgrade ? t('module_needs_upgrade') : t('version_ok')}
                            >
                                {module.i}&nbsp;{module.version_prefix}{module.v}
                                {needsUpgrade && <>&nbsp;<i className="bi-exclamation-circle-fill"></i></>}
                            </span>
                        )}
                        {module.d === true && <span className='blink_alert animate_iteration_5s'>&nbsp;{t('offline')}</span>}
                        {p_isBusy === true && <span className='badge bg-warning text-dark ms-1'>{t('busy')}</span>}
                    </span>

                </div>
                <ClssModuleDetails key={this.key + 'mod_' + index} module={module} p_unit={this.props.p_unit} isExpanded={isExpanded} t={t} p_pu={p_pu} p_busy={p_isBusy} />
            </div>
        );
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
        // AN-0124: the label follows the andruav_phone module in the 1004
        // m1 list — a native phone registers it, a Pi/other DE unit does not.
        const phoneModule = v_andruavUnit.m_modules.getModuleByKey('andruav_phone');
        const mainModule = {
            i: (phoneModule !== null) ? 'Andruav' : 'Drone Engage',  // e.g., "Andruav Core" – add 'main_module' to your i18n keys
            v: v_andruavUnit.fn_getVersion(),
            d: false,  // Assume m_isConnected exists; fallback: Date.now() - new Date(v_andruavUnit.m_Messages.m_lastActiveTime) > 30000
            z: 0,
            // "DE - " marks the comm-core (de_comm dv) version; a classic
            // Andruav unit (av only) shows the plain version.
            version_prefix: (phoneModule !== null && v_andruavUnit.fn_getIsDE() === true) ? 'DE - ' : '',
            version_info: v_andruavUnit.m_module_version_info
        };
        // The APK row: the andruav_phone entry re-labeled. Its v is the APK
        // BuildConfig.VERSION_NAME and z/version_info already compare
        // against CONST_MODULE_VERSIONS.andruav (AN-0124). First row.
        const apkModule = (phoneModule !== null)
            ? { ...phoneModule, i: 'Andruav-APK', is_apk_row: true }
            : null;
        const expected_main_version = mainModule.version_info?.version;
        if (expected_main_version && mainModule.v != null && mainModule.v !== 'unknown') {
            mainModule.z = v_andruavUnit.m_modules.compareVersions(mainModule.v, expected_main_version);
        }

        if (js_siteConfig.CONST_FEATURE.DISABLE_VERSION_NOTIFICATION !== true) {
            // WC-0032: a multi-board unit (m_cpu.boards) groups its modules
            // into one nav-tab per board; modules not listed under any board
            // go into a single 'Unmapped' tab. A single-board unit falls
            // back to the flat list - one board tab adds nothing and the
            // default board id is a raw machine-id hash. Matching key is the
            // module key k ('comm' for the de_comm core).
            const v_cpu = v_andruavUnit.m_cpu;
            const boards = (v_cpu && Array.isArray(v_cpu.boards)) ? v_cpu.boards : [];
            const fn_keyOf = (m) => (m && m.k) ? m.k : 'comm';
            // Board ids default to /etc/machine-id (32-char hash) when
            // DE_BOARD_ID is unset - shorten those for the tab label; the
            // full id stays in the button tooltip.
            const fn_boardLabel = (id) => (typeof id === 'string' && id.length > 12) ? id.slice(0, 8) + '…' : id;
            if (boards.length > 1) {
                const groups = boards.map((b) => ({ board: b, modules: [] }));
                const boardByModuleKey = new Map();
                const busyModuleKeys = new Set();
                boards.forEach((b, bi) => {
                    if (!Array.isArray(b.modules)) return;
                    let top = null;
                    for (const e of b.modules) {
                        if (!Array.isArray(e)) continue;
                        if (!boardByModuleKey.has(e[0])) boardByModuleKey.set(e[0], { group: groups[bi], pu: e[1] });
                        if (top === null || e[1] > top[1]) top = e;
                    }
                    if (b.busy === true && top !== null) busyModuleKeys.add(top[0]);
                });
                const unmapped = [];
                for (const m of [...(apkModule !== null ? [apkModule] : []), mainModule, ...v_andruavUnit.m_modules.m_list]) {
                    const mem = boardByModuleKey.get(fn_keyOf(m));
                    if (mem) mem.group.modules.push({ module: m, pu: mem.pu });
                    else unmapped.push({ module: m, pu: null });
                }
                const tabDefs = groups.map((g, i) => ({
                    key: `b${i}`,
                    title: `${fn_boardLabel(g.board.id)}${typeof g.board.usage === 'number' ? ` ${g.board.usage}%` : ''}`,
                    board: g.board,
                    modules: g.modules,
                }));
                if (unmapped.length > 0) {
                    tabDefs.push({ key: 'unmapped', title: t('unmapped'), board: null, modules: unmapped });
                }
                const activeKey = tabDefs.some((td) => td.key === this.state.activeBoard) ? this.state.activeBoard : (tabDefs.length > 0 ? tabDefs[0].key : null);
                module_version.push(
                    <ul key={this.key + 'cpu_board_tabs'} className="nav nav-tabs">
                        {tabDefs.map((td) => (
                            <li key={this.key + 'tab_' + td.key} className="nav-item">
                                <button
                                    type="button"
                                    title={td.board ? td.board.id : ''}
                                    className={`nav-link user-select-none small py-1 px-2 ${td.key === activeKey ? 'active' : ''} ${td.board && td.board.busy === true ? 'text-warning' : ''} ${td.board && td.board.stale === true ? 'text-muted' : ''}`}
                                    onClick={() => this.fn_setActiveBoard(td.key)}
                                >
                                    {td.title}{td.board && td.board.stale === true ? ` (${t('stale')})` : ''}
                                </button>
                            </li>
                        ))}
                    </ul>
                );
                const activeTab = tabDefs.find((td) => td.key === activeKey);
                if (activeTab) {
                    activeTab.modules.forEach((entry, index) => {
                        module_version.push(this.fn_renderModuleRow(t, entry.module, entry.module.i + '_' + index, entry.pu, busyModuleKeys.has(fn_keyOf(entry.module))));
                    });
                }
            } else {
                // flat list: no m_cpu, or a single board (nothing to group).
                // Per-module pu / busy badge still apply when the one board
                // listed the module.
                const puByModuleKey = new Map();
                const busyModuleKeys = new Set();
                if (boards.length === 1 && Array.isArray(boards[0].modules)) {
                    let top = null;
                    for (const e of boards[0].modules) {
                        if (!Array.isArray(e)) continue;
                        if (!puByModuleKey.has(e[0])) puByModuleKey.set(e[0], e[1]);
                        if (top === null || e[1] > top[1]) top = e;
                    }
                    if (boards[0].busy === true && top !== null) busyModuleKeys.add(top[0]);
                }
                if (apkModule !== null) {
                    module_version.push(this.fn_renderModuleRow(t, apkModule, 'apk', puByModuleKey.get('andruav_phone') ?? null, busyModuleKeys.has('andruav_phone')));
                }
                module_version.push(this.fn_renderModuleRow(t, mainModule, 'main', puByModuleKey.get('comm') ?? null, busyModuleKeys.has('comm')));
                if (v_andruavUnit.m_modules.m_list.length === 0) {
                    module_version.push(<span key={this.key + 'set_nm'} className='text-warning'>&nbsp;{t('no_modules_connected')} </span>);
                } else {
                    v_andruavUnit.m_modules.m_list.forEach((module, index) => {
                        const k = fn_keyOf(module);
                        module_version.push(this.fn_renderModuleRow(t, module, index, puByModuleKey.get(k) ?? null, busyModuleKeys.has(k)));
                    });
                }
            }
        } else {
            if (v_andruavUnit.m_modules.m_list.length === 0) {
                module_version.push(<span key={this.key + 'set_nm'} className='text-warning'>&nbsp;{t('no_modules_connected')} </span>);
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
                {/* AN-0124: gate on the signal data itself — reduce.ts sets
                    m_SignalStatus.m_mobile when a CommSignalsStatus message
                    arrives, so a phone shows the block and other units do not. */}
                {v_andruavUnit.m_SignalStatus.m_mobile === true && (
                    <ClssAndruavExtraData key={this.key + 'extra_data'} p_unit={v_andruavUnit} t={t} />
                )}
                {typeof v_andruavUnit.m_cpu?.usage === 'number' && (
                    <div key={v_andruavUnit.getPartyID() + 'settings_cpu'} className='row css_margin_zero padding_zero '>
                        <div key={v_andruavUnit.getPartyID() + 'settings_cpu1'} className="col-12">
                            <p className="textunit_w135 user-select-all m-0 no-wrap">
                                <span>
                                    <small>
                                        <b>{t('cpu_colon')}&nbsp;
                                            <span className={
                                                v_andruavUnit.m_cpu.usage >= CONST_CPU_USAGE_DANGER_PCT ? 'text-danger'
                                                    : v_andruavUnit.m_cpu.usage > CONST_CPU_USAGE_WARNING_PCT ? 'text-warning' : ''
                                            }>
                                                {v_andruavUnit.m_cpu.usage}%
                                            </span>
                                        </b>
                                    </small>
                                </span>
                            </p>
                        </div>
                    </div>
                )}
                <div key={v_andruavUnit.getPartyID() + 'settings_2'} className='row css_margin_zero padding_zero '>
                    <div key={v_andruavUnit.getPartyID() + 'settings_21'} className="col-12 ">
                        <div key={v_andruavUnit.getPartyID() + 'settings_211'} className="textunit user-select-none cursor_hand m-0">
                            <span><small><b>{module_version}</b></small></span>
                        </div>
                    </div>
                </div>
                {js_siteConfig.CONST_FEATURE.DISABLE_MISSION_PLANNING !== true && this.fn_renderCapabilities(v_andruavUnit, t)}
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