import React from 'react';
import * as js_session from '../../js/state/session.js';
import { withTranslation } from 'react-i18next';
import { EVENTS as js_event } from '../../js/events/js_eventList.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import { js_andruavAuth } from '../../js/protocol/auth/js_andruav_auth';
import { CONST_UDP_REJECT_LONGER_S } from '../../js/config/js_siteConfig.js';

const telemetry_level = ["OFF", "1", "2", "3", "AUTO"];
// Speed-line: success = OFF (full rate), info/warning/danger = 1/2/3.
// Dot march duration shrinks as the level gets lower (faster stream).
const telemetry_level_color = ['var(--bs-success)', 'var(--bs-info)', 'var(--bs-warning)', 'var(--bs-danger)'];
const telemetry_level_anim = ['0.4s', '0.9s', '1.8s', '3.5s'];

class ClssCtrlUDPPoxyTelemetry extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      m_update: 0,
      // 'reject longer' sends the configured block instead of the 10s default
      m_reject_longer: false,
      // while a request waits, m_now ticks so its countdown reaches zero even
      // if nothing else re-renders this control
      m_now: Date.now(),
    };
    this.m_flag_mounted = false;
    this.m_unsubs = [];
    this.m_nowTimer = null;
  }

  componentDidMount() {
    this.m_flag_mounted = true;
    // Field-granular re-render: only re-render when the displayed telemetry
    // proxy fields change, not on every coarse EE_onProxyInfoUpdated for the whole unit.
    const p_unit = this.props.p_unit;
    const partyId = p_unit?.getPartyID();
    if (partyId) {
      const me = this;
      const fn_onField = () => {
        if (me.m_flag_mounted === false) return;
        me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
      };
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_active', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_ip', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_port', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_paused', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_telemetry_level', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_telemetry_auto_level', fn_onField));
      // GL-0111: a stranger's waiting request on the pair's GCS lock
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_gcs_attempt', fn_onField));
      // GL-0112: the last peer request's refusal, if any
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_peer_error', fn_onField));
      // GL-0113: the lock's current holder, the last switch, and the pair's
      // live socket2 (for the new port after change_port)
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_pinned', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_gcs_switched', fn_onField));
      this.m_unsubs.push(subscribeUnitField(partyId, 'm_Telemetry.m_udpProxy_socket2', fn_onField));
    }

    // ask once per unit: a webclient opened while a request already waits
    // learns it from the pinned row in the reply
    if (p_unit != null) {
      js_session.fn_getAndruavFacade().API_udpProxyPeerRequest(p_unit, 'query');
    }

    this.fn_syncAttemptTimer();
  }

  componentDidUpdate() {
    this.fn_syncAttemptTimer();
  }

  componentWillUnmount() {
    this.m_flag_mounted = false;
    for (const fn of this.m_unsubs) fn();
    this.m_unsubs = [];
    this.fn_stopAttemptTimer();
  }

  // starts the 500ms countdown tick while a peer request waits; stops it
  // once the attempt clears or expires
  fn_syncAttemptTimer() {
    const p_unit = this.props.p_unit;
    const v_attempt = p_unit?.m_Telemetry?.m_udpProxy_gcs_attempt;
    const v_pending = v_attempt != null && (v_attempt.until_ms > Date.now());
    if (v_pending && this.m_nowTimer === null) {
      const me = this;
      this.m_nowTimer = setInterval(() => {
        if (me.m_flag_mounted === false) return;
        me.setState({ m_now: Date.now() });
      }, 500);
    } else if (!v_pending && this.m_nowTimer !== null) {
      this.fn_stopAttemptTimer();
    }
  }

  fn_stopAttemptTimer() {
    if (this.m_nowTimer !== null) {
      clearInterval(this.m_nowTimer);
      this.m_nowTimer = null;
    }
  }

  fn_updateLanguage() {
    if (this.m_flag_mounted === false) return;
    this.setState(prevState => ({ m_update: prevState.m_update + 1 }));
  }

  fn_requestUdpProxyStatus(p_andruavUnit) {
    js_session.fn_getAndruavFacade().API_requestUdpProxyStatus(p_andruavUnit);
  }

  fn_changeTelemetryOptimizationLevel(p_andruavUnit, step) {
    if (p_andruavUnit == null) return;
    let next_step = p_andruavUnit.m_Telemetry.m_telemetry_level + step;
    if (next_step < 0) next_step = 0;
    if (next_step > 4) next_step = 4;
    js_session.fn_getAndruavFacade().API_adjustTelemetryDataRate(p_andruavUnit, next_step);
    js_session.fn_getAndruavFacade().API_requestUdpProxyStatus(p_andruavUnit);
    p_andruavUnit.m_Telemetry.m_telemetry_level = next_step;
  }

  fn_pauseTelemetry(p_andruavUnit) {
    if (p_andruavUnit == null) return;
    js_session.fn_getAndruavFacade().API_pauseTelemetry(p_andruavUnit);
    js_session.fn_getAndruavFacade().API_requestUdpProxyStatus(p_andruavUnit);
  }

  fn_startTelemetry(p_andruavUnit) {
    if (p_andruavUnit == null) return;
    // Same pair the phone's ENABLE TELEMETRY sends: START opens the UDP
    // proxy pair, RESUME unpauses the stream.
    js_session.fn_getAndruavFacade().API_startTelemetry(p_andruavUnit);
    js_session.fn_getAndruavFacade().API_resumeTelemetry(p_andruavUnit);
    js_session.fn_getAndruavFacade().API_requestUdpProxyStatus(p_andruavUnit);
  }

  // GL-0112: approve the waiting source (moves the lock to it) or reject
  // it for 10s / the configured 'reject longer' duration
  fn_approveAttempt(p_andruavUnit) {
    const v_attempt = p_andruavUnit?.m_Telemetry?.m_udpProxy_gcs_attempt;
    if (p_andruavUnit == null || v_attempt == null) return;
    js_session
      .fn_getAndruavFacade()
      .API_udpProxyPeerRequest(p_andruavUnit, 'switch', { ip: v_attempt.ip, port: v_attempt.port });
  }

  fn_rejectAttempt(p_andruavUnit) {
    const v_attempt = p_andruavUnit?.m_Telemetry?.m_udpProxy_gcs_attempt;
    if (p_andruavUnit == null || v_attempt == null) return;
    js_session.fn_getAndruavFacade().API_udpProxyPeerRequest(p_andruavUnit, 'reject', {
      ip: v_attempt.ip,
      secs: this.state.m_reject_longer ? CONST_UDP_REJECT_LONGER_S : 10,
    });
  }

  // GL-0113: drop the current GCS for 10s / the configured duration and
  // free the lock; move the pair to a fresh port after a confirm
  fn_kickGcs(p_andruavUnit) {
    if (p_andruavUnit == null) return;
    js_session.fn_getAndruavFacade().API_udpProxyPeerRequest(p_andruavUnit, 'kick', {
      secs: this.state.m_reject_longer ? CONST_UDP_REJECT_LONGER_S : 10,
    });
  }

  fn_changePort(p_andruavUnit) {
    if (p_andruavUnit == null) return;
    if (typeof window.confirm === 'function' && !window.confirm(this.props.t('udpProxyTelemetry:gcsChangePortConfirm'))) {
      return;
    }
    js_session.fn_getAndruavFacade().API_udpProxyPeerRequest(p_andruavUnit, 'change_port');
  }

  render() {
    const { p_unit, i18n, t } = this.props;
    const v_reject_longer = this.state.m_reject_longer;
    const v_now = this.state.m_now;

    if (!js_andruavAuth.fn_do_canControl()) {
      return <div></div>;
    }

    let v_udpproxy_text_ip = '';
    let v_udpproxy_text_port = '';
    let v_telemetry_lvl_class = 'text-warning';
    const v_andruavUnit = p_unit;
    const v_telemetry_level = v_andruavUnit.m_Telemetry.m_telemetry_level;
    const v_telemetry_auto_level = v_andruavUnit.m_Telemetry.m_telemetry_auto_level;
    const v_level_text =
      v_telemetry_level === 4 && v_telemetry_auto_level !== null && v_telemetry_auto_level !== undefined
        ? 'AUTO·' + v_telemetry_auto_level
        : telemetry_level[v_telemetry_level] || telemetry_level[0];
    // Effective level drives the speed-line: AUTO resolves to the reported
    // effective level; manual levels use the level itself.
    const v_effective_level = Math.min(
      Math.max(
        v_telemetry_level === 4 && v_telemetry_auto_level !== null && v_telemetry_auto_level !== undefined
          ? v_telemetry_auto_level
          : v_telemetry_level,
        0
      ),
      3
    );
    const v_streaming =
      v_andruavUnit.m_Telemetry.m_udpProxy_active === true &&
      v_andruavUnit.m_Telemetry.m_udpProxy_paused === false;
    const v_speed_line_color = v_streaming ? telemetry_level_color[v_effective_level] : 'var(--bs-secondary)';
    const v_speed_line_dur = telemetry_level_anim[v_effective_level];
    // GL-0111/0112/0113: the lock state read at render time
    const v_attempt = v_andruavUnit.m_Telemetry.m_udpProxy_gcs_attempt;
    const v_peer_error = v_andruavUnit.m_Telemetry.m_udpProxy_peer_error;
    const v_pinned = v_andruavUnit.m_Telemetry.m_udpProxy_pinned;
    const v_switched = v_andruavUnit.m_Telemetry.m_udpProxy_gcs_switched;
    const v_socket2 = v_andruavUnit.m_Telemetry.m_udpProxy_socket2;
    const v_waiting =
      v_attempt != null && (v_attempt.until_ms == null || v_attempt.until_ms === 0 || v_attempt.until_ms > v_now);
    let v_udp_data = [];
    let v_udp_on_off = [];

    if (v_andruavUnit.m_Telemetry.m_udpProxy_active === true) {
      v_udpproxy_text_ip = t('udpProxyTelemetry:ip') + ':' + v_andruavUnit.m_Telemetry.m_udpProxy_ip;
      v_udpproxy_text_port = t('udpProxyTelemetry:port') + ':' + v_andruavUnit.m_Telemetry.m_udpProxy_port;

      if (v_andruavUnit.m_Telemetry.m_udpProxy_paused === false) {
        v_telemetry_lvl_class = 'text-warning';
        v_udp_on_off.push(
          <span
            key={v_andruavUnit.getPartyID() + 'pause'}
            title={t('udpProxyTelemetry:pauseTitle')}
            onClick={() => this.fn_pauseTelemetry(v_andruavUnit)}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              fill="currentColor"
              className="bi bi-power"
              viewBox="0 0 16 16"
            >
              <path d="M7.5 1v7h1V1h-1z" />
              <path d="M3 8.812a4.999 4.999 0 0 1 2.578-4.375l-.485-.874A6 6 0 1 0 11 3.616l-.501.865A5 5 0 1 1 3 8.812z" />
            </svg>
          </span>
        );
      } else {
        v_telemetry_lvl_class = 'txt-theme-aware';
        v_udp_on_off.push(
          <span
            key={v_andruavUnit.getPartyID() + 'active'}
            title={t('udpProxyTelemetry:activateTitle')}
            onClick={() => this.fn_startTelemetry(v_andruavUnit)}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              fill="currentColor"
              className="bi bi-power txt-theme-aware"
              viewBox="0 0 16 16"
            >
              <path d="M7.5 1v7h1V1h-1z" />
              <path d="M3 8.812a4.999 4.999 0 0 1 2.578-4.375l-.485-.874A6 6 0 1 0 11 3.616l-.501.865A5 5 0 1 1 3 8.812z" />
            </svg>
          </span>
        );
      }

      v_udp_data.push(
        <div
          key={v_andruavUnit.getPartyID() + 'txt'}
          className={'col-12 padding_zero css_user_select_text ' + v_telemetry_lvl_class}
        >
          <p id="udpproxy_t" className="si-07x css_margin_zero user-select-none">
            {t('udpProxyTelemetry:smartTelemetry')}
          </p>
          <p id="udpproxy_a" className="si-07x css_margin_zero css_user_select_text">
            {v_udpproxy_text_ip}
          </p>
          <p id="udpproxy_p" className="si-07x css_margin_zero css_user_select_text">
            {v_udpproxy_text_port}
          </p>
        </div>
      );
    } else {
      v_telemetry_lvl_class = 'txt-theme-aware';
      v_udp_data.push(
        <div key={v_andruavUnit.getPartyID() + 'refresh'} className="col-12 padding_zero css_user_select_text">
          <div className="css_margin_zero user-select-none">
            <p
              id="udp_enable"
              className="bg-success cursor_hand rounded-3 textunit_att_btn text-center user-select-none"
              title={t('udpProxyTelemetry:enableTitle')}
              onClick={() => this.fn_startTelemetry(v_andruavUnit)}
            >
              {t('udpProxyTelemetry:udpEnable')}
            </p>
            <p
              id="udp_get"
              className="bg-warning cursor_hand rounded-3 textunit_att_btn text-center user-select-none txt-theme-aware"
              title={t('udpProxyTelemetry:refreshTitle')}
              onClick={() => this.fn_requestUdpProxyStatus(v_andruavUnit)}
            >
              {t('udpProxyTelemetry:udpRefresh')}
            </p>
          </div>
        </div>
      );
    }

    // GL-0111: while a stranger's request waits, the control flickers with
    // the asking source — no popup, just the badge
    if (v_waiting === true) {
      const v_secs_left = v_attempt.until_ms > 0 ? Math.max(0, Math.ceil((v_attempt.until_ms - v_now) / 1000)) : null;
      v_udp_data.push(
        <div
          key={v_andruavUnit.getPartyID() + 'gcs_attempt'}
          className="col-12 margin_2px padding_zero css_user_select_text"
        >
          <p
            id="udpproxy_gcs_attempt"
            className="si-07x css_margin_zero blink_alert animate_iteration_3s user-select-none"
            title={t('udpProxyTelemetry:gcsAttemptTitle')}
          >
            {t('udpProxyTelemetry:gcsAttempt', { ip: v_attempt.ip })}
            {v_attempt.others > 0 && ' ' + t('udpProxyTelemetry:gcsAttemptMore', { count: v_attempt.others })}
          </p>
          {/* GL-0112: Approve moves the lock to the asking source (the
              current GCS is disconnected); Reject blocks it. The reject
              duration itself is never shown. */}
          <p className="si-07x css_margin_zero user-select-none">
            {v_secs_left != null && (
              <span id="udpproxy_gcs_countdown" className="txt-theme-aware">
                {t('udpProxyTelemetry:gcsTimeLeft', { secs: v_secs_left })}
                &nbsp;
              </span>
            )}
            <span
              id="udpproxy_gcs_approve"
              className="bg-success cursor_hand rounded-3 textunit_att_btn user-select-none"
              title={t('udpProxyTelemetry:gcsApproveTitle')}
              onClick={() => this.fn_approveAttempt(v_andruavUnit)}
            >
              {t('udpProxyTelemetry:gcsApprove')}
            </span>
            &nbsp;
            <span
              id="udpproxy_gcs_reject"
              className="bg-danger cursor_hand rounded-3 textunit_att_btn user-select-none"
              title={t('udpProxyTelemetry:gcsRejectTitle')}
              onClick={() => this.fn_rejectAttempt(v_andruavUnit)}
            >
              {t('udpProxyTelemetry:gcsReject')}
            </span>
            &nbsp;
            <label className="txt-theme-aware css_user_select_text">
              <input
                id="udpproxy_gcs_reject_longer"
                type="checkbox"
                checked={v_reject_longer}
                onChange={(e) => this.setState({ m_reject_longer: e.target.checked })}
              />
              {t('udpProxyTelemetry:gcsRejectLonger')}
            </label>
          </p>
        </div>
      );
    }

    // GL-0113: an idle takeover must be loud — the new source names itself
    // and Kick frees the lock again. A same-IP return (usually your own
    // QGC restarting) only shows in the details, without a flicker.
    if (v_switched != null && v_switched.reason === 'idle') {
      v_udp_data.push(
        <div
          key={v_andruavUnit.getPartyID() + 'gcs_idle'}
          className="col-12 margin_2px padding_zero css_user_select_text"
        >
          <p
            id="udpproxy_gcs_idle_badge"
            className="si-07x css_margin_zero bg-warning rounded-3 user-select-none"
            title={t('udpProxyTelemetry:gcsIdleSwitchTitle')}
          >
            {t('udpProxyTelemetry:gcsIdleSwitch', { ip: v_switched.ip, port: v_switched.port })}
            &nbsp;
            <span
              id="udpproxy_gcs_kick"
              className="bg-danger cursor_hand rounded-3 textunit_att_btn user-select-none"
              title={t('udpProxyTelemetry:gcsKickTitle')}
              onClick={() => this.fn_kickGcs(v_andruavUnit)}
            >
              {t('udpProxyTelemetry:gcsKick')}
            </span>
            &nbsp;
            <label className="txt-theme-aware css_user_select_text">
              <input
                id="udpproxy_gcs_kick_longer"
                type="checkbox"
                checked={v_reject_longer}
                onChange={(e) => this.setState({ m_reject_longer: e.target.checked })}
              />
              {t('udpProxyTelemetry:gcsRejectLonger')}
            </label>
          </p>
        </div>
      );
    } else if (v_switched != null && v_switched.reason === 'same_ip') {
      v_udp_data.push(
        <div key={v_andruavUnit.getPartyID() + 'gcs_sameip'} className="col-12 margin_2px padding_zero css_user_select_text">
          <p id="udpproxy_gcs_sameip" className="si-07x css_margin_zero txt-theme-aware user-select-none">
            {t('udpProxyTelemetry:gcsSameIpSwitch', { ip: v_switched.ip, port: v_switched.port })}
          </p>
        </div>
      );
    }

    // GL-0113: the current lock holder, the live socket2 port (updates
    // after change_port) and the Change port action
    if (v_pinned != null || v_socket2 != null) {
      v_udp_data.push(
        <div key={v_andruavUnit.getPartyID() + 'gcs_holder'} className="col-12 margin_2px padding_zero css_user_select_text">
          <p className="si-07x css_margin_zero user-select-none txt-theme-aware">
            {v_pinned != null && (
              <span id="udpproxy_gcs_pinned">{t('udpProxyTelemetry:gcsCurrent', { ip: v_pinned.ip, port: v_pinned.port })}</span>
            )}
            {v_socket2 != null && (
              <span id="udpproxy_socket2_port">&nbsp;{t('udpProxyTelemetry:gcsSocketPort', { port: v_socket2.port })}</span>
            )}
            &nbsp;
            <span
              id="udpproxy_gcs_change_port"
              className="bg-warning cursor_hand rounded-3 textunit_att_btn user-select-none"
              title={t('udpProxyTelemetry:gcsChangePortTitle')}
              onClick={() => this.fn_changePort(v_andruavUnit)}
            >
              {t('udpProxyTelemetry:gcsChangePort')}
            </span>
          </p>
        </div>
      );
    }

    // GL-0112: a refused or unavailable reply stays visible until the next
    // peer message clears it
    if (v_peer_error != null) {
      v_udp_data.push(
        <div key={v_andruavUnit.getPartyID() + 'gcs_err'} className="col-12 margin_2px padding_zero css_user_select_text">
          <p id="udpproxy_gcs_error" className="si-07x css_margin_zero text-danger user-select-none">
            {t('udpProxyTelemetry:gcsPeerError', { error: v_peer_error })}
          </p>
        </div>
      );
    }

    return (
      <div className="row padding_zero css_user_select_text" dir={i18n.language === 'ar' ? 'rtl' : 'ltr'}>
        <EventBridge eventName={js_event.EE_Language_Changed} onEvent={() => this.fn_updateLanguage()} />
        <div className={v_telemetry_lvl_class + ' row al_l css_margin_zero'}>
          <div className="col-12 margin_2px padding_zero css_user_select_text">
            <p className="rounded-3 cursor_hand textunit_w135 mb-0" title={t('udpProxyTelemetry:smartTelemetry')}>
              <span
                title={t('udpProxyTelemetry:decreaseTitle')}
                onClick={() => this.fn_changeTelemetryOptimizationLevel(v_andruavUnit, -1)}
              >
                <svg
                  className="bi bi-caret-down-fill"
                  width="1em"
                  height="1em"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path d="M7.247 11.14L2.451 5.658C1.885 5.013 2.345 4 3.204 4h9.592a1 1 0 0 1 .753 1.659l-4.796 5.48a1 1 0 0 1-1.506 0z" />
                </svg>
              </span>
              <span
                id="telemetry_rate"
                className="user-select-none"
                onClick={() => this.fn_requestUdpProxyStatus(v_andruavUnit)}
              >
                <small>
                  <b>
                    &nbsp;
                    {t('udpProxyTelemetry:levelLabel', { level: v_level_text })}
                    &nbsp;
                  </b>
                </small>
              </span>
              <span
                title={t('udpProxyTelemetry:increaseTitle')}
                onClick={() => this.fn_changeTelemetryOptimizationLevel(v_andruavUnit, +1)}
              >
                <svg
                  className="bi bi-caret-up-fill"
                  width="1em"
                  height="1em"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path d="M3.204 11L8 5.519 12.796 11H3.204zm-.753-.659l4.796-5.48a1 1 0 0 1 1.506 0l4.796 5.48c.566.647.106 1.659-.753 1.659H3.204a1 1 0 0 1-.753-1.659z" />
                </svg>
              </span>
              {v_udp_on_off}
            </p>
          </div>
          <div className="col-12 margin_2px padding_zero" aria-hidden="true">
            <svg width="100%" height="6">
              <line
                key={v_effective_level}
                x1="0"
                y1="2"
                x2="60%"
                y2="2"
                stroke={v_speed_line_color}
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray="14 7"
              >
                {v_streaming === true && (
                  <animate
                    attributeName="stroke-dashoffset"
                    from="0"
                    to="-21" // sum of (strokeDasharray)
                    dur={v_speed_line_dur}
                    repeatCount="indefinite"
                  />
                )}
              </line>
            </svg>
          </div>
        </div>
        <div className="row al_l css_margin_zero css_user_select_text">{v_udp_data}</div>
      </div>
    );
  }
}

export default withTranslation('udpProxyTelemetry')(ClssCtrlUDPPoxyTelemetry);
