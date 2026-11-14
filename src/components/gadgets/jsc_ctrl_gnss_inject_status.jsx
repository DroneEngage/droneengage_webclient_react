import React from 'react';
import { withTranslation } from 'react-i18next';
import { subscribeUnitField } from '../../js/store/unitStore.js'

/**
 * WC-0048: GNSS injection status (message 6549). Small read-only panel for
 * the IMU row: GPS_INPUT state and rate, the RTCM correction rate to the
 * FC, and the NTRIP caster link state. Renders nothing until the unit
 * sends its first 6549, so non-GNSS units show no gadget at all.
 * Stale detection mirrors m_last_update (~1 s status cadence).
 */
class ClssCtrlGnssInjectStatus extends React.Component {
  constructor(props) {
    super(props);
    this.state = { m_update: 0 };
    this.m_flag_mounted = false;
    this.m_unsubs = [];
    this.m_staleTimer = null;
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
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_valid_unit_feedback', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_last_update', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_src', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_fix_type', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_sats', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_inject_state', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_gps_input_rate_hz', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_fix_age_ms', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_err', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_rtcm_state', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_rtcm_bps', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_rtcm_err', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_ntrip_state', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_ntrip_bps', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_gnss_inject.m_ntrip_err', fn_onField));
    }

    // the stale check must re-render even when no new status arrives
    const me = this;
    this.m_staleTimer = setInterval(() => {
      if (me.m_flag_mounted === false) return;
      me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
    }, 2000);
  }

  componentWillUnmount() {
    this.m_flag_mounted = false;
    for (const fn of this.m_unsubs) fn();
    this.m_unsubs = [];
    if (this.m_staleTimer !== null) {
      clearInterval(this.m_staleTimer);
      this.m_staleTimer = null;
    }
  }

  render() {
    const { p_unit, t } = this.props;
    const v_gnss = p_unit && p_unit.m_gnss_inject;
    if (!v_gnss || v_gnss.m_valid_unit_feedback !== true) return null;

    // the status runs at ~1 Hz: older than 4 s is stale
    const v_stale =
      v_gnss.m_last_update === 0 || Date.now() - v_gnss.m_last_update > 4000;
    const v_fade = v_stale ? ' opacity-50' : '';

    // GPS_INPUT line: state + rate; title carries the fix details
    const v_gps_state = v_gnss.m_inject_state || 'idle';
    const v_gps_rate =
      v_gnss.m_gps_input_rate_hz != null
        ? ' ' + v_gnss.m_gps_input_rate_hz.toFixed(1) + 'Hz'
        : '';
    const v_gps_class =
      v_gps_state === 'active' ? 'text-success'
      : v_gps_state === 'error' || v_gps_state === 'timeout' ? 'text-danger'
      : 'txt-theme-aware';
    let v_gps_title = t('gpsInputTitle');
    if (v_gnss.m_src != null) v_gps_title += ' | ' + v_gnss.m_src;
    if (v_gnss.m_fix_type != null) v_gps_title += ' | fix ' + v_gnss.m_fix_type;
    if (v_gnss.m_sats != null) v_gps_title += ' | ' + v_gnss.m_sats + ' sats';
    if (v_gnss.m_fix_age_ms != null)
      v_gps_title += ' | ' + (v_gnss.m_fix_age_ms / 1000).toFixed(1) + 's ago';
    if (v_gnss.m_err != null) v_gps_title += ' | ' + v_gnss.m_err;

    // RTCM line: bytes/sec to the FC + its state
    const v_rtcm_state = v_gnss.m_rtcm_state;
    let v_rtcm_text = null;
    if (v_rtcm_state != null) {
      const v_rtcm_class =
        v_rtcm_state === 'active' ? 'text-success'
        : v_rtcm_state === 'error' || v_rtcm_state === 'timeout' ? 'text-danger'
        : 'txt-theme-aware';
      v_rtcm_text = (
        <p className={'si-07x css_margin_zero css_user_select_text ' + v_rtcm_class + v_fade}
           title={t('rtcmTitle') +
             (v_gnss.m_rtcm_err != null ? ' | ' + v_gnss.m_rtcm_err : '')}>
          {t('rtcm') + ' ' + (v_gnss.m_rtcm_bps != null ? v_gnss.m_rtcm_bps : 0) + 'B/s ' + v_rtcm_state}
        </p>
      );
    }

    // NTRIP line: only when the client is not off
    const v_ntrip_state = v_gnss.m_ntrip_state;
    let v_ntrip_text = null;
    if (v_ntrip_state != null && v_ntrip_state !== 'off') {
      const v_ntrip_class =
        v_ntrip_state === 'connected' ? 'text-success'
        : v_ntrip_state === 'auth_error' || v_ntrip_state === 'error' ? 'text-danger'
        : 'text-warning';
      v_ntrip_text = (
        <p className={'si-07x css_margin_zero css_user_select_text ' + v_ntrip_class + v_fade}
           title={t('ntripTitle') +
             (v_gnss.m_ntrip_err != null ? ' | ' + v_gnss.m_ntrip_err : '')}>
          {t('ntrip') + ' ' + v_ntrip_state +
             (v_gnss.m_ntrip_bps != null ? ' ' + v_gnss.m_ntrip_bps + 'B/s' : '')}
        </p>
      );
    }

    return (
      <div className="row al_l css_margin_zero css_user_select_text">
        <div className="col-12 padding_zero">
          <p className={'si-07x css_margin_zero user-select-none txt-theme-aware' + v_fade}>
            {t('title')}
          </p>
          <p className={'si-07x css_margin_zero css_user_select_text ' + v_gps_class + v_fade}
             title={v_gps_title}>
            {t('gpsInput') + ' ' + v_gps_state + v_gps_rate}
          </p>
          {v_rtcm_text}
          {v_ntrip_text}
        </div>
      </div>
    );
  }
}

export default withTranslation('gnssInjectStatus')(ClssCtrlGnssInjectStatus);
