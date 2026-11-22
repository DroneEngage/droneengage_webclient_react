import React from 'react';
import { withTranslation } from 'react-i18next';

import { subscribeUnitField } from '../../../js/store/unitStore.js';
import * as js_helpers from '../../../js/helpers/js_helpers.js';


class ClssAndruavExtraData extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0
        };

        this.m_flag_mounted = false;
        this.key = Math.random().toString();
        this.m_unsubs = [];
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // Field-granular: re-render only when a displayed SignalStatus field
        // changes, replacing the coarse EE_unitUpdated trigger.
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            const fields = [
                'm_SignalStatus.m_mobile',
                'm_SignalStatus.m_mobileSignalLevel',
                'm_SignalStatus.m_mobileNetworkType',
                'm_SignalStatus.m_mobileNetworkTypeRank',
                'm_SignalStatus.m_operatorName',
                'm_SignalStatus.m_countryIso',
                'm_SignalStatus.m_dataState',
            ];
            const me = this;
            for (const fp of fields) {
                this.m_unsubs.push(subscribeUnitField(partyId, fp, () => {
                    if (me.m_flag_mounted === false) return;
                    me.setState({ 'm_update': me.state.m_update + 1 });
                }));
            }
        }
    }

    /***
     * Returns a bootstrap text-color class based on dBm and network generation.
     * Uses the same thresholds as jsc_ctrl_unit_main_bar.jsx.
     */
    fn_getSignalClass(level, networkTypeRank) {
        if (networkTypeRank < js_helpers.CONST_TELEPHONE_400G) {
            if (level < -100) return 'text-secondary';
            if (level < -95 || networkTypeRank <= js_helpers.CONST_TELEPHONE_200G) return 'text-danger';
            if (level < -80 || networkTypeRank <= js_helpers.CONST_TELEPHONE_250G) return 'text-warning';
            if (level < -70 || networkTypeRank <= js_helpers.CONST_TELEPHONE_300G) return 'text-info';
            if (level < -60) return 'text-primary';
            return 'text-success';
        } else {
            if (level < -140) return 'text-secondary';
            if (level < -124) return 'text-danger';
            if (level < -108) return 'text-warning';
            if (level < -92) return 'text-info';
            if (level < -80) return 'text-primary';
            return 'text-success';
        }
    }

    fn_getDataStateText(dataState) {
        switch (dataState) {
            case 1: return 'Connected';
            case 2: return 'Roaming';
            default: return 'Disconnected';
        }
    }

    fn_getDataStateClass(dataState) {
        switch (dataState) {
            case 1: return 'text-success';
            case 2: return 'text-warning';
            default: return 'text-danger';
        }
    }

    render() {
        const { t } = this.props;
        const v_andruavUnit = this.props.p_unit;
        const sig = v_andruavUnit.m_SignalStatus;

        // Only render if there is mobile signal data
        if (sig.m_mobile !== true) return null;

        const level = sig.m_mobileSignalLevel;
        const networkType = sig.m_mobileNetworkType;
        const networkTypeRank = sig.m_mobileNetworkTypeRank;
        // 0 is the no-data sentinel (reduce clamps invalid dBm to it) - show
        // an em-dash instead of a raw number that can overflow the cell.
        const levelValid = (typeof level === 'number') && (level < 0);
        const signalClass = levelValid ? this.fn_getSignalClass(level, networkTypeRank) : 'text-secondary';

        const networkName = js_helpers.v_NETWORK_TYPE[networkType] || 'Unknown';
        const networkGen = js_helpers.v_NETWORK_G_TYPE[networkTypeRank] || 'NA';

        const dataStateText = this.fn_getDataStateText(sig.m_dataState);
        const dataStateClass = this.fn_getDataStateClass(sig.m_dataState);

        return (
            <div key={this.key + 'extra_data'} className='row css_margin_zero padding_zero border-top border-secondary'>
                <div key={this.key + 'extra_data_1'} className="col-4">
                    <p key={this.key + 'extra_data_1p'} className="textunit_w135 user-select-all m-0 no-wrap overflow-hidden">
                        <span>
                            <small>
                                <b>{t('signal_colon')}&nbsp;</b>
                                <span className={signalClass}><b>{levelValid ? `${level} dBm` : '—'}</b></span>
                                &nbsp;<span className='text-warning'>{networkGen}</span>
                                &nbsp;<span className='text-info'>[{networkName}]</span>
                            </small>
                        </span>
                    </p>
                </div>

                <div key={this.key + 'extra_data_2'} className="col-4">
                    <p key={this.key + 'extra_data_2p'} className="textunit_w135 user-select-all m-0 no-wrap overflow-hidden">
                        <span>
                            <small>
                                <b>{t('operator_colon')}&nbsp;</b>
                                <span className='text-warning'>{sig.m_operatorName || '—'}</span>
                                {sig.m_countryIso && (
                                    <>&nbsp;<span className='text-info'>({sig.m_countryIso.toUpperCase()})</span></>
                                )}
                            </small>
                        </span>
                    </p>
                </div>

                <div key={this.key + 'extra_data_3'} className="col-4">
                    <p key={this.key + 'extra_data_3p'} className="textunit_w135 user-select-all m-0 no-wrap overflow-hidden">
                        <span>
                            <small>
                                <b>{t('data_state_colon')}&nbsp;</b>
                                <span className={dataStateClass}><b>{dataStateText}</b></span>
                            </small>
                        </span>
                    </p>
                </div>
            </div>
        );
    }
}

const ClssAndruavExtraDataTranslated = withTranslation()(ClssAndruavExtraData);
export { ClssAndruavExtraDataTranslated as ClssAndruavExtraData };
