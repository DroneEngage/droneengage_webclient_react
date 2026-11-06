import React from 'react';

import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import { EventBridge } from '../../js/hooks/EventBridge.jsx'
import { subscribeUnitField } from '../../js/store/unitStore.js'


function hlp_getFCBBatteryCSSClass(v_battery)
{
    let v_battery_display_fcb_div = "";
    let v_battery_src = "/public/images/battery_gy_32x32.png";

    let v_remainingBat = v_battery.FCB_BatteryRemaining;
    let v_bat1 = " ";

    if (v_battery.p_hasPowerInfo === false)
    {
        v_battery_display_fcb_div = " hidden ";
        v_battery_src = "/public/images/battery_gy_32x32.png";
    }

    if (parseInt(v_remainingBat,0) > 80)
    {
        v_bat1 += ' battery_4 ';
        v_battery_src = "/public/images/battery_g_32x32.png";
    }
    else if (parseInt(v_remainingBat,0) > 50)
    {
        v_bat1 += ' battery_3 ';
        v_battery_src = "/public/images/battery_rg_32x32.png";
    }
    else if (parseInt(v_remainingBat,0) > 25)
    {
        v_bat1 += ' battery_2 ';
        v_battery_src = "/public/images/battery_rg_3_32x32.png";
    }
    else
    {
        v_bat1 += ' battery_1 ';
        v_battery_src = "/public/images/battery_r_32x32.png";
    }

    return { m_battery_src: v_battery_src, css: v_bat1, level: v_remainingBat, charging: 'unknown', v_battery_display_fcb_div: v_battery_display_fcb_div };
}

/**
 * Note: this component reads m_battery/m_title for rendering, and p_unit
 * (optional) to scope the field subscriptions by party ID. Without p_unit,
 * no field subscription is made (same as the original's unfiltered
 * fallback) for backward compatibility.
 *
 * m_batteryFieldPath is the dot-path to the battery object (e.g.
 * 'm_Power._FCB.p_Battery'). When provided, the gadget subscribes to the
 * individual battery sub-fields via subscribeUnitField and re-renders only
 * when one of them changes — replacing the coarse EE_unitPowUpdated
 * trigger.
 */
export class ClssCtrlBattery extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_is_compact: true,
        };
        this.key = Math.random().toString();
        this.m_flag_mounted = false;
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // Field-granular re-render: subscribe to the displayed battery
        // sub-fields. All are patched together in one power update, so any
        // one firing is enough, but subscribing to all displayed fields
        // keeps the contract explicit.
        const partyId = this.props.p_unit?.getPartyID();
        const fp = this.props.m_batteryFieldPath;
        if (partyId && fp) {
            const me = this;
            const fn_onField = () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            };
            this.m_unsubs.push(subscribeUnitField(partyId, `${fp}.p_hasPowerInfo`, fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, `${fp}.FCB_BatteryRemaining`, fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, `${fp}.FCB_BatteryVoltage`, fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, `${fp}.FCB_BatteryCurrent`, fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, `${fp}.FCB_TotalCurrentConsumed`, fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, `${fp}.FCB_BatteryTemprature`, fn_onField));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_toggle_global(p_compact) {
        this.setState({ m_is_compact: p_compact });
    }

    fn_toggle() {
        this.setState(prevState => ({ m_is_compact: !prevState.m_is_compact }));
    }

    render() {
        const { className, m_title, m_battery } = this.props;
        const key = this.key;

        const v_battery_display_fcb = hlp_getFCBBatteryCSSClass(m_battery);

        if (this.state.m_is_compact === true)
        {
            return (
                <div key={'bat_com_m' + key} className={className + ' row  css_margin_zero fss-4 txt-theme-aware cursor_hand'} onClick={() => this.fn_toggle()}>
                    <EventBridge eventName={js_event.EE_BattViewToggle} onEvent={(p_compact) => this.fn_toggle_global(p_compact)} />
                    <div key={'bat_com_m1' + key} className={'col-3  css_margin_zero ' + v_battery_display_fcb.css}><span className="text-warning">{m_title}</span></div>
                    <div key={'bat_com_m2' + key} className={'col-3  css_margin_zero txt-theme-aware' + v_battery_display_fcb.css}>{(m_battery.FCB_BatteryVoltage/1000).toFixed(1).toString()} <span className="text-warning">v</span></div>
                    <div key={'bat_com_m3' + key} className={'col-3  css_margin_zero txt-theme-aware' + v_battery_display_fcb.css}>{(m_battery.FCB_BatteryCurrent/1000).toFixed(0).toString()} <span className="text-warning">A</span></div>
                    <div key={'bat_com_m4' + key} className={'col-3  css_margin_zero txt-theme-aware' + v_battery_display_fcb.css}>{parseFloat(m_battery.FCB_BatteryRemaining).toFixed(0)} <span className="text-warning">%</span></div>
                </div>
            );
        }
        else
        {
            return (
            <div key={'bat_ncom_m' + key} className={className + ' row  css_margin_zero fss-4 '} onClick={() => this.fn_toggle()}>
                    <EventBridge eventName={js_event.EE_BattViewToggle} onEvent={(p_compact) => this.fn_toggle_global(p_compact)} />
                    <div key={'bat_ncom_m5' + key} className={'col-2  css_margin_zero ' + v_battery_display_fcb.css}><span className="text-warning">{m_title}</span></div>
                    <div key={'bat_ncom_m6' + key} className={'col-2  css_margin_zero txt-theme-aware' + v_battery_display_fcb.css}>{(m_battery.FCB_BatteryVoltage/1000).toFixed(1).toString()} <span className="text-warning">v</span></div>
                    <div key={'bat_ncom_m7' + key} className={'col-2  css_margin_zero txt-theme-aware' + v_battery_display_fcb.css}>{(m_battery.FCB_BatteryCurrent/1000).toFixed(0).toString()} <span className="text-warning">A</span></div>
                    <div key={'bat_ncom_m8' + key} className={'col-2  css_margin_zero txt-theme-aware' + v_battery_display_fcb.css}>{parseFloat(m_battery.FCB_BatteryRemaining).toFixed(0)} <span className="text-warning">%</span></div>
                    <div key={'bat_ncom_m9' + key} className={'col-2  css_margin_zero txt-theme-aware' + v_battery_display_fcb.css}>{(m_battery.FCB_TotalCurrentConsumed/1000).toFixed(0).toString()} <span className="text-warning">AH</span></div>
                    <div key={'bat_ncom_m10' + key} className={'col-2  css_margin_zero txt-theme-aware' + v_battery_display_fcb.css}>{(m_battery.FCB_BatteryTemprature/1000).toFixed(1).toString()} <span className="text-warning">C</span></div>
            </div>
            );
        }
    }
}
