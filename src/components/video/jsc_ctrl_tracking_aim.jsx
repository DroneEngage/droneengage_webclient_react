import React from 'react';
import * as js_session from '../../js/state/session.js';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages.js';
import { js_andruavAuth } from '../../js/protocol/auth/js_andruav_auth.js';
import { fn_do_modal_confirmation } from '../../js/app/js_main.js';

const TRACKING_AIM_ITEMS = [
    {
        aim: js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_KEEP,
        active_label: 'KEEP',
        menu_label: 'Keep distance',
        control_id: 'tracking_aim_keep'
    },
    {
        aim: js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_FLY_TO,
        active_label: 'FLY TO',
        menu_label: 'Fly to target',
        control_id: 'tracking_aim_fly_to'
    },
    {
        aim: js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_FLY_AWAY,
        active_label: 'FLY AWAY',
        menu_label: 'Fly away',
        control_id: 'tracking_aim_fly_away'
    }
];

function fn_trackingAimItem(p_aim) {
    return TRACKING_AIM_ITEMS.find((item) => item.aim === p_aim) || TRACKING_AIM_ITEMS[0];
}

class ClssCtrlTrackingAim extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_active_aim: js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_KEEP
        };
        this.key = Math.random().toString();
        this.m_flag_mounted = false;
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const p_unit = this.props.p_unit;
        const party_id = p_unit && p_unit.getPartyID ? p_unit.getPartyID() : undefined;
        if (party_id) {
            const me = this;
            this.m_unsubs.push(subscribeUnitField(party_id, 'm_tracker.m_active', () => {
                me.fn_onTrackingActiveChanged();
            }));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn_unsubscribe of this.m_unsubs) fn_unsubscribe();
        this.m_unsubs = [];
    }

    fn_canControl() {
        const p_unit = this.props.p_unit;
        return (p_unit !== null) && (p_unit !== undefined)
            && (p_unit.m_tracker?.m_active === true)
            && (js_andruavAuth.fn_do_canTracking() === true);
    }

    fn_onTrackingActiveChanged() {
        if (this.m_flag_mounted === false) return;
        const tracking_active = this.props.p_unit?.m_tracker?.m_active === true;
        this.setState((prev_state) => {
            const next_state = { m_update: prev_state.m_update + 1 };
            if ((tracking_active !== true)
                && (prev_state.m_active_aim !== js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_KEEP)) {
                next_state.m_active_aim = js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_KEEP;
            }
            return next_state;
        });
    }

    fn_sendAim(p_aim) {
        if (!this.fn_canControl()) return;
        js_session.fn_getAndruavFacade().API_sendTrackingAim(this.props.p_unit, p_aim, null);
        this.setState({ m_active_aim: p_aim });
    }

    fn_selectAim(p_event, p_aim) {
        p_event.preventDefault();
        if (!this.fn_canControl()) return;

        if (p_aim === js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_FLY_TO) {
            fn_do_modal_confirmation(
                'Fly to target',
                'The drone continues until it reaches the target. Confirm only when contact is safe.',
                (p_approved) => {
                    if (p_approved === true) this.fn_sendAim(p_aim);
                },
                'Fly to target',
                'bg-danger'
            );
            return;
        }

        this.fn_sendAim(p_aim);
    }

    fn_sendSetpointStep(p_event, p_steps) {
        p_event.preventDefault();
        if (!this.fn_canControl()) return;
        js_session.fn_getAndruavFacade().API_sendTrackingAim(this.props.p_unit, null, p_steps);
    }

    render() {
        if (!this.fn_canControl()) {
            return (<div className="disabled hidden" />);
        }

        const key = this.key;
        const control_suffix = this.props.id ? this.props.id : key;
        const active_item = fn_trackingAimItem(this.state.m_active_aim);
        const aim_buttons = TRACKING_AIM_ITEMS.map((item) => (
            <button key={item.control_id + key} id={item.control_id} type="button"
                className={'dropdown-item' + (item.aim === this.state.m_active_aim ? ' active' : '')}
                title={item.aim === js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_FLY_TO ? 'Continue until contact' : item.menu_label}
                onClick={(e) => this.fn_selectAim(e, item.aim)}>
                {item.menu_label}
            </button>
        ));

        return (
            <span id={'trackingAim_' + control_suffix} key={key} className='dropdown d-inline-flex align-items-center'>
                <button type="button" id={'btn_tracking_aim_' + control_suffix}
                    className='btn btn-sm btn-outline-theme-aware dropdown-toggle'
                    title='Tracking aim'
                    data-bs-toggle='dropdown' data-bs-popper-config='{"strategy":"fixed"}'
                    aria-haspopup='true' aria-expanded='false'>
                    <span className='small fw-bold'>{active_item.active_label}</span>
                </button>
                <div className='dropdown-menu' aria-labelledby={'btn_tracking_aim_' + control_suffix}>
                    {aim_buttons[0]}
                    <button key={'tracking_aim_nearer' + key} id='tracking_aim_nearer' type="button"
                        className='dropdown-item' title='Decrease the held distance'
                        onClick={(e) => this.fn_sendSetpointStep(e, -1)}>
                        Nearer
                    </button>
                    <button key={'tracking_aim_farther' + key} id='tracking_aim_farther' type="button"
                        className='dropdown-item' title='Increase the held distance'
                        onClick={(e) => this.fn_sendSetpointStep(e, 1)}>
                        Farther
                    </button>
                    {aim_buttons[1]}
                    {aim_buttons[2]}
                </div>
            </span>
        );
    }
}

export default ClssCtrlTrackingAim;
