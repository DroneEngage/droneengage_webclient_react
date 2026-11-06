import React from 'react';
import * as js_session from '../../../js/state/session.js';
import { withTranslation } from 'react-i18next';

import { subscribeUnitField } from '../../../js/store/unitStore.js';
import { js_andruavAuth } from '../../../js/protocol/auth/js_andruav_auth.js';

const TELEMETRY_LEVEL_LABEL = ['OFF', '1', '2', '3', 'AUTO'];

class ClssMobileTelemetryPanel extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      m_update: 0,
      m_copied_field: null,
    };
    this.m_flag_mounted = false;
    this.m_unsubs = [];
    this.m_copyTimer = null;
    this.m_partyId = undefined;
  }

  componentDidMount() {
    this.m_flag_mounted = true;
    this.fn_subscribeUnit();
    this.fn_requestStatusOnOpen();
  }

  // Field-granular re-render: only re-render when the displayed telemetry
  // proxy fields change, not on every coarse EE_onProxyInfoUpdated.
  fn_subscribeUnit() {
    const partyId = this.props.p_unit?.getPartyID();
    this.m_partyId = partyId;
    if (!partyId) return;
    const me = this;
    const fn_onField = () => {
      if (me.m_flag_mounted === false) return;
      me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
    };
    for (const f of ['m_udpProxy_active', 'm_udpProxy_ip', 'm_udpProxy_port', 'm_udpProxy_paused', 'm_telemetry_level', 'm_telemetry_auto_level']) {
      this.m_unsubs.push(subscribeUnitField(partyId, `m_Telemetry.${f}`, fn_onField));
    }
  }

  componentDidUpdate(prevProps) {
    // the selected unit can change while the panel stays mounted
    const partyId = this.props.p_unit?.getPartyID();
    if (partyId !== this.m_partyId) {
      for (const fn of this.m_unsubs) fn();
      this.m_unsubs = [];
      this.fn_subscribeUnit();
    }
    if (prevProps.p_isOpen !== this.props.p_isOpen || prevProps.p_unit !== this.props.p_unit) {
      this.fn_requestStatusOnOpen();
    }
  }

  componentWillUnmount() {
    this.m_flag_mounted = false;
    for (const fn of this.m_unsubs) fn();
    this.m_unsubs = [];
    if (this.m_copyTimer !== null) {
      clearTimeout(this.m_copyTimer);
      this.m_copyTimer = null;
    }
  }

  fn_requestStatusOnOpen() {
    const { p_isOpen, p_unit } = this.props;
    if (p_isOpen && p_unit && js_session.fn_getAndruavFacade()) {
      js_session.fn_getAndruavFacade().API_requestUdpProxyStatus(p_unit);
    }
  }

  fn_stop(e) {
    e.stopPropagation();
  }

  fn_requestStatus() {
    js_session.fn_getAndruavFacade().API_requestUdpProxyStatus(this.props.p_unit);
  }

  fn_toggleOnOff() {
    const { p_unit } = this.props;
    const isPaused = p_unit.m_Telemetry.m_udpProxy_paused === true;
    if (isPaused) {
      js_session.fn_getAndruavFacade().API_resumeTelemetry(p_unit);
    } else {
      js_session.fn_getAndruavFacade().API_pauseTelemetry(p_unit);
    }
    this.fn_requestStatus();
  }

  fn_changeLevel(step) {
    const { p_unit } = this.props;
    const telemetry = p_unit.m_Telemetry;
    let next = telemetry.m_telemetry_level + step;
    if (next < 0) next = 0;
    if (next > 4) next = 4;
    js_session.fn_getAndruavFacade().API_adjustTelemetryDataRate(p_unit, next);
    telemetry.m_telemetry_level = next;
    this.fn_requestStatus();
  }

  fn_copy(text, field) {
    if (text === null || text === undefined || text === '') return;
    const me = this;
    navigator.clipboard.writeText(String(text)).then(() => {
      if (me.m_flag_mounted === false) return;
      me.setState({ m_copied_field: field });
      me.m_copyTimer = setTimeout(() => {
        if (me.m_flag_mounted === false) return;
        me.setState(prevState => ({ m_copied_field: prevState.m_copied_field === field ? null : prevState.m_copied_field }));
      }, 1500);
    }, () => {});
  }

  render() {
    const { p_unit, p_isOpen, p_onClose, t } = this.props;
    const copiedField = this.state.m_copied_field;

    if (!p_isOpen) return null;

    if (!p_unit || !js_andruavAuth.fn_do_canControl()) {
      return (
        <div className="mobile-sheet-backdrop" onClick={p_onClose}>
          <div className="mobile-sheet" onClick={(e) => this.fn_stop(e)}>
            <div className="mobile-sheet-handle" />
            <div className="mobile-sheet-header">
              <span className="mobile-sheet-title"><i className="bi bi-broadcast" /> {t('smartTelemetry')}</span>
              <button className="mobile-sheet-close" onClick={p_onClose}><i className="bi bi-x-lg" /></button>
            </div>
            <div className="mobile-sheet-empty">No unit selected or no permission</div>
          </div>
        </div>
      );
    }

    const telemetry = p_unit.m_Telemetry;
    const isActive = telemetry.m_udpProxy_active === true;
    const isPaused = telemetry.m_udpProxy_paused === true;

    return (
      <div className="mobile-sheet-backdrop" onClick={p_onClose}>
        <div className="mobile-sheet" onClick={(e) => this.fn_stop(e)}>
          <div className="mobile-sheet-handle" />
          <div className="mobile-sheet-header">
            <span className="mobile-sheet-title"><i className="bi bi-broadcast" /> {t('smartTelemetry')}</span>
            <button className="mobile-sheet-close" onClick={p_onClose}><i className="bi bi-x-lg" /></button>
          </div>

          {!isActive ? (
            <button className="mobile-sheet-btn primary full" onClick={() => this.fn_requestStatus()}>
              {t('udpRefresh')}
            </button>
          ) : (
            <>
              <button
                id='mobile-sheet-toggle-btn'
                className={`mobile-sheet-btn full ${isPaused ? 'secondary' : 'warning'}`}
                onClick={() => this.fn_toggleOnOff()}
                title={isPaused ? t('activateTitle') : t('pauseTitle')}
              >
                <i className="bi bi-power" /> {isPaused ? 'OFF — Tap to Enable' : 'ON — Tap to Disable'}
              </button>

              <div className="mobile-sheet-row">
                <span className="mobile-sheet-label">{t('ip')}</span>
                <span className="mobile-sheet-value">{telemetry.m_udpProxy_ip}</span>
                <button className="mobile-sheet-copy" onClick={() => this.fn_copy(telemetry.m_udpProxy_ip, 'ip')}>
                  <i className={`bi ${copiedField === 'ip' ? 'bi-check-lg' : 'bi-clipboard'}`} />
                </button>
              </div>
              <div className="mobile-sheet-row">
                <span className="mobile-sheet-label">{t('port')}</span>
                <span className="mobile-sheet-value">{telemetry.m_udpProxy_port}</span>
                <button className="mobile-sheet-copy" onClick={() => this.fn_copy(telemetry.m_udpProxy_port, 'port')}>
                  <i className={`bi ${copiedField === 'port' ? 'bi-check-lg' : 'bi-clipboard'}`} />
                </button>
              </div>

              <div className="mobile-sheet-row">
                <span className="mobile-sheet-label">Rate</span>
                <div className="mobile-sheet-stepper">
                  <button onClick={() => this.fn_changeLevel(-1)} title={t('decreaseTitle')}>
                    <i className="bi bi-dash-lg" />
                  </button>
                  <span>{t('levelLabel', { level: telemetry.m_telemetry_level === 4 && telemetry.m_telemetry_auto_level !== null && telemetry.m_telemetry_auto_level !== undefined ? 'AUTO·' + telemetry.m_telemetry_auto_level : TELEMETRY_LEVEL_LABEL[telemetry.m_telemetry_level] || TELEMETRY_LEVEL_LABEL[0] })}</span>
                  <button onClick={() => this.fn_changeLevel(1)} title={t('increaseTitle')}>
                    <i className="bi bi-plus-lg" />
                  </button>
                </div>
              </div>

              <button className="mobile-sheet-btn secondary full" onClick={() => this.fn_requestStatus()} title={t('refreshTitle')}>
                <i className="bi bi-arrow-clockwise" /> Refresh
              </button>
            </>
          )}
        </div>
      </div>
    );
  }
}

export default withTranslation('udpProxyTelemetry')(ClssMobileTelemetryPanel);
