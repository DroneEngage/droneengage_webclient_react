import React from 'react';
import * as js_session from '../../js/state/session.js';
import { withTranslation } from 'react-i18next';

import * as js_helpers from '../../js/helpers/js_helpers.js'
import * as js_andruavUnit from '../../js/model/js_andruavUnit.js';
import * as js_common from '../../js/helpers/js_common.js'

import { subscribeUnitField } from '../../js/store/unitStore.js';
import { js_dialogs } from '../../js/app/dialogService.js'
import { ClssCtrlUnitIcon } from '../gadgets/jsc_ctrl_unit_icon.jsx'
import { js_stillImageStore } from '../../js/storage/js_stillImageStore.js';
import { EventBridge } from '../../js/hooks/EventBridge.jsx';
import { EVENTS as js_event } from '../../js/events/js_eventList.js';




import {
  fn_changeUnitInfo,
  fn_gotoUnit,
  toggleVideo,
  fn_changeUnitPathColor,
  fn_removeUnit,
  fn_do_modal_confirmation
} from '../../js/app/js_main.js'

import { flightPath_colors } from '../../js/config/assets.js'
import { CONST_CPU_USAGE_WARNING_PCT, CONST_CPU_USAGE_DANGER_PCT } from '../../js/config/constants.js'
import {
  fn_primaryThermalTarget,
  fn_thermalLevelName,
  fn_thermalPauseFrom,
  fn_thermalToggle
} from '../../js/js_perceive_thermal.js'


/**
 * This is the bar control that contains Drone Icon, Camera, Video, Battery and Name 
 */
class ClssCtrlUnitMainBar extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      m_update: 0,
      m_storedImageCount: 0,
    };
    this.m_flag_mounted = false;
    this.m_unsubs = [];
  }

  componentDidMount() {
    this.m_flag_mounted = true;
    // Field-granular: re-render only when a field this row actually reads
    // changes, replacing the coarse EE_unitUpdated/EE_unitPowUpdated
    // triggers entirely (see TASK-16).
    const partyId = this.props.p_unit?.getPartyID();
    if (partyId) {
      const fields = [
        'm_Power._Mobile.p_Battery.BatteryLevel',
        'm_Power._Mobile.p_Battery.PlugStatus',
        'm_Power._Mobile.p_Battery.p_hasPowerInfo',
        'm_Power._Mobile.p_Battery.BatteryTemperature',
        'm_Power._Mobile.p_Battery.Voltage',
        'm_Power._Mobile.p_Battery.Health',
        'm_isArmed',
        'm_IsDisconnectedFromGCS',
        'm_IsShutdown',
        'm_SignalStatus.m_mobile',
        'm_SignalStatus.m_mobileSignalLevel',
        'm_SignalStatus.m_mobileNetworkType',
        'm_SignalStatus.m_mobileNetworkTypeRank',
        'm_unitName',
        'm_FCBParameters.m_systemID',
        'm_Video.m_videoactiveTracks',
        'm_modules.m_list',
        'm_Capabilities',
        'm_Permissions',
        'm_pathColor',
        'm_cpu',
      ];
      for (const fp of fields) {
        this.m_unsubs.push(subscribeUnitField(partyId, fp, () => this.fn_onUpdate(this.props.p_unit)));
      }
    }

    // Stored still images live in IndexedDB, outside the unit store, so the
    // badge has its own EE_stillImagesChanged subscription via the
    // EventBridge sibling in render().
    this.fn_refreshStoredImageCount();
  }

  fn_onStillImagesChanged(p_data) {
    const partyId = this.props.p_unit?.getPartyID();
    if (p_data != null && p_data.partyId && partyId && p_data.partyId !== partyId) return; // not me
    this.fn_refreshStoredImageCount();
  }

  /**
   * Read the number of still images stored for this unit and refresh the
   * badge shown next to the camera icon.
   */
  fn_refreshStoredImageCount() {
    const partyId = this.props.p_unit?.getPartyID();
    if (!partyId) return;

    js_stillImageStore.fn_getImageCount(partyId).then((p_count) => {
      if (this.m_flag_mounted === false) return;
      if (p_count === this.state.m_storedImageCount) return;
      this.setState({ m_storedImageCount: p_count });
    }).catch((e) => {
      js_common.fn_console_log('Stored image count error: ' + e);
    });
  }

  fn_getPathColor() {
    const v_andruavUnit = this.props.p_unit;
    if (!v_andruavUnit) return flightPath_colors[0];
    return v_andruavUnit.m_pathColor || flightPath_colors[v_andruavUnit.m_index % 4];
  }

  fn_changePathColor(p_andruavUnit, p_color) {
    fn_changeUnitPathColor(p_andruavUnit, p_color);
  }

  componentWillUnmount() {
    this.m_flag_mounted = false;
    for (const fn of this.m_unsubs) fn();
    this.m_unsubs = [];
  }

  /**
   * Ask before deleting an offline unit and all of its local data; on YES
   * the unit is dropped from the webclient (js_main.fn_removeUnit).
   */
  fn_onRemoveUnit(p_andruavUnit) {
    const { t } = this.props;
    fn_do_modal_confirmation(
      t('unitBar:removeUnitTitle'),
      t('unitBar:removeUnitBody', { name: p_andruavUnit.m_unitName }),
      (p_ok) => {
        if (p_ok === true) fn_removeUnit(p_andruavUnit);
      },
      'YES',
      'bg-danger txt-theme-aware'
    );
  }

  fn_toggleCamera(p_andruavUnit) {
    // Gallery-only (no camera list, shot buttons disabled) is for a unit
    // that cannot shoot; one that can gets the full dialog, which shows the
    // stored-image gallery too.
    if ((this.state.m_storedImageCount > 0) && (p_andruavUnit.fn_canCamera() !== true)) {
      js_dialogs.fn_showCamera({ status: 'connected', m_unit: p_andruavUnit }, true);
      return;
    }
    function fn_callback(p_session) {
      if (p_session?.status === 'connected') {
        js_dialogs.fn_showCamera(p_session);
      }
    }
    js_session.fn_getAndruavFacade().API_requestCameraList(p_andruavUnit, fn_callback);
  }

  /**
   * CPU badge visibility: shown while the unit reports busy, or whenever the
   * last reported unit usage crossed the warning band.
   */
  fn_cpuBadgeVisible(p_andruavUnit) {
    const cpu = p_andruavUnit.m_cpu;
    if (!cpu) return false;
    if (cpu.busy === true) return true;
    return typeof cpu.usage === 'number' && cpu.usage > CONST_CPU_USAGE_WARNING_PCT;
  }

  fn_cpuBadgeClass(p_andruavUnit) {
    const usage = p_andruavUnit.m_cpu?.usage;
    return typeof usage === 'number' && usage >= CONST_CPU_USAGE_DANGER_PCT
      ? 'badge bg-danger ms-1'
      : 'badge bg-warning text-dark ms-1';
  }

  /**
   * Tooltip for the CPU badge: unit % on the first line, then one line per
   * board from the MI=3 summary (id, %, busy and stale flags).
   */
  fn_cpuTooltip(p_andruavUnit) {
    const { t } = this.props;
    const cpu = p_andruavUnit.m_cpu;
    if (!cpu) return '';
    const super_busy = cpu.busy === true
      || (typeof cpu.usage === 'number' && cpu.usage >= CONST_CPU_USAGE_DANGER_PCT);
    const lines = [
      (super_busy
        ? t('unitBar:cpuBusyTooltip', { defaultValue: 'Unit CPU is super busy' })
        : t('unitBar:cpuLoadTooltip', { defaultValue: 'Unit CPU load' }))
        + (typeof cpu.usage === 'number' ? ` - ${cpu.usage}%` : ''),
    ];
    for (const b of cpu.boards || []) {
      let line = `${b.id}: ${b.usage}%`;
      if (b.busy === true) line += ` ${t('unitBar:cpuBoardBusy', { defaultValue: 'busy' })}`;
      if (b.stale === true) line += ` ${t('unitBar:cpuBoardStale', { defaultValue: '(stale)' })}`;
      lines.push(line);
    }
    return lines.join('\n');
  }

  fn_onUpdate(p_andruavUnit) {
    if (p_andruavUnit === null || p_andruavUnit === undefined) return;
    if (p_andruavUnit.getPartyID() !== this.props.p_unit.getPartyID()) return; // not me
    if (this.m_flag_mounted === false) return;
    this.setState({ m_update: this.state.m_update + 1 });
  }

  hlp_getBatteryCSSClass(p_andruavUnit) {
    const { t } = this.props; // Access t function
    const p_Power = p_andruavUnit.m_Power;

    if (
      p_andruavUnit.m_IsDisconnectedFromGCS === true ||
      p_andruavUnit.m_IsShutdown === true ||
      p_Power._Mobile.p_Battery.p_hasPowerInfo === false
    ) {
      return {
        v_battery_src: '/public/images/battery_gy_32x32.png',
        css: 'battery_inactive',
        level: 0,
        charging: ' ',
        temp: ' ',
      };
    }

    let v_bat = p_Power._Mobile.p_Battery.PlugStatus + ' ';
    const batteryLevel = p_Power._Mobile.p_Battery.BatteryLevel;
    let v_battery_src = '/public/images/battery_gy_32x32.png';

    if (parseInt(batteryLevel, 0) > 80) {
      v_bat += ' battery_4 ';
      v_battery_src = '/public/images/battery_g_32x32.png';
    } else if (parseInt(batteryLevel, 0) > 50) {
      v_bat += ' battery_3 ';
      v_battery_src = '/public/images/battery_rg_32x32.png';
    } else if (parseInt(batteryLevel, 0) > 25) {
      v_bat += ' battery_2 ';
      v_battery_src = '/public/images/battery_rg_3_32x32.png';
    } else {
      v_bat += ' battery_1 ';
      v_battery_src = '/public/images/battery_r_32x32.png';
    }

    let temp_res = t('unitBar:noTemperature', { defaultValue: ' ? °C' });
    if (p_Power._Mobile.p_Battery.BatteryTemperature != null) {
      temp_res = ` ${p_Power._Mobile.p_Battery.BatteryTemperature}°C`;
    }

    let charging_res = ' ';
    if (p_Power._Mobile.p_Battery.PlugStatus != null) {
      charging_res = p_Power._Mobile.p_Battery.PlugStatus;
    }

    return {
      m_battery_src: v_battery_src,
      css: v_bat,
      level: batteryLevel,
      charging: charging_res,
      temp: temp_res,
    };
  }

  hlp_getFCBBatteryCSSClass(p_andruavUnit) {
    let v_battery_display_fcb_div = '';
    let v_battery_src = '/public/images/battery_gy_32x32.png';
    const p_Power = p_andruavUnit.m_Power;
    let v_remainingBat = p_Power._FCB.p_Battery.FCB_BatteryRemaining;
    let v_bat = ' ';

    if (
      p_andruavUnit.m_IsDisconnectedFromGCS === true ||
      p_andruavUnit.m_IsShutdown === true ||
      p_andruavUnit.m_Power._FCB.p_Battery.p_hasPowerInfo === false
    ) {
      v_battery_display_fcb_div = ' hidden ';
      return {
        v_battery_src: '/public/images/battery_gy_32x32.png',
        css: v_bat,
        level: v_remainingBat,
        charging: 'unknown',
        v_battery_display_fcb_div: v_battery_display_fcb_div,
      };
    }

    if (p_Power._FCB.p_Battery.p_hasPowerInfo === false) return null;

    if (parseInt(v_remainingBat, 0) > 80) {
      v_bat += ' battery_4 ';
      v_battery_src = '/public/images/battery_g_32x32.png';
    } else if (parseInt(v_remainingBat, 0) > 50) {
      v_bat += ' battery_3 ';
      v_battery_src = '/public/images/battery_rg_32x32.png';
    } else if (parseInt(v_remainingBat, 0) > 25) {
      v_bat += ' battery_2 ';
      v_battery_src = '/public/images/battery_rg_3_32x32.png';
    } else {
      v_bat += ' battery_1 ';
      v_battery_src = '/public/images/battery_r_32x32.png';
    }

    return {
      m_battery_src: v_battery_src,
      css: v_bat,
      level: v_remainingBat,
      charging: 'unknown',
      v_battery_display_fcb_div: v_battery_display_fcb_div,
    };
  }

  fn_thermalInfo(p_andruavUnit) {
    const temperature = p_andruavUnit?.m_Power?._Mobile?.p_Battery?.BatteryTemperature;
    const temperature_number = typeof temperature === 'number' ? temperature : parseFloat(temperature);
    const has_temperature = Number.isFinite(temperature_number);
    const target = fn_primaryThermalTarget(p_andruavUnit?.m_Capabilities);
    const thermal = target?.thermal ?? null;

    // show the icon only with a real heat reading: a POW temperature or a
    // de_perceive heat level 0..6. Today only an Andruav phone has one; a
    // Linux unit reports level -1 (no heat source) and gets no icon.
    const has_heat_level = thermal !== null && thermal.level >= 0;
    if (has_temperature !== true && has_heat_level !== true) return null;

    let color_class = 'text-muted';
    if (thermal !== null) {
      if (thermal.paused === true || thermal.level >= 4) {
        color_class = 'text-danger';
      } else if (thermal.level >= 2) {
        color_class = 'text-warning';
      } else if (thermal.level >= 0) {
        color_class = 'text-success';
      }
    }

    return {
      has_temperature,
      temperature_text: has_temperature === true ? `${temperature_number.toFixed(1)} C` : '',
      target,
      thermal,
      color_class,
    };
  }

  fn_thermalTooltip(p_info) {
    const { t } = this.props;
    const lines = [];
    if (p_info.has_temperature === true) {
      lines.push(t('unitBar:thermalTemperature', { temp: p_info.temperature_text }));
    } else {
      lines.push(t('unitBar:noTemperatureData'));
    }
    if (p_info.thermal !== null) {
      lines.push(t('unitBar:thermalLevel', { level: fn_thermalLevelName(p_info.thermal.level) }));
      lines.push(t('unitBar:thermalColorFromLevel'));
      if (p_info.thermal.paused === true) {
        lines.push(t('unitBar:aiPausedForHeat'));
      }
    } else {
      lines.push(t('unitBar:thermalStateUnknown'));
    }
    return lines.join('\n');
  }

  fn_thermalMenu(p_andruavUnit, p_info) {
    const { t } = this.props;
    if (p_info.target === null || p_info.thermal === null) {
      return (
        <div className="dropdown-menu dropdown-menu-end css_unitbar_thermal_menu">
          <span className="dropdown-item-text">{t('unitBar:noThermalControl')}</span>
        </div>
      );
    }

    const target = p_info.target;
    const thermal = p_info.thermal;
    const pause_choices = [
      { label: t('unitBar:thermalCritical'), value: 4 },
      { label: t('unitBar:thermalEmergency'), value: 5 },
      { label: t('unitBar:thermalNever'), value: 7 },
    ];

    return (
      <div className="dropdown-menu dropdown-menu-end css_unitbar_thermal_menu">
        <button
          id={`unitbar-thg-${target.ns}`}
          type="button"
          className="dropdown-item"
          onClick={(e) => fn_thermalToggle(p_andruavUnit, target, e)}
        >
          {t('unitBar:thermalGovernor')}: {thermal.enabled === true ? t('unitBar:thermalOn') : t('unitBar:thermalOff')}
        </button>
        {thermal.pause_from !== undefined && (
          <React.Fragment>
            <div className="dropdown-divider"></div>
            <h6 className="dropdown-header">{t('unitBar:pauseAiAt')}</h6>
            {pause_choices.map((choice) => (
              <button
                key={`unitbar-thp-${target.ns}-${choice.value}`}
                id={`unitbar-thp-${target.ns}-${choice.value}`}
                type="button"
                className={'dropdown-item' + (thermal.pause_from === choice.value ? ' active' : '')}
                onClick={(e) => fn_thermalPauseFrom(p_andruavUnit, target, choice.value, e)}
              >
                {choice.label}
              </button>
            ))}
          </React.Fragment>
        )}
      </div>
    );
  }

  fn_renderThermalControl(p_andruavUnit) {
    const info = this.fn_thermalInfo(p_andruavUnit);
    if (info === null) return null;

    return (
      <span className="dropdown d-inline-flex align-items-center css_unitbar_thermal ms-1">
        <span
          id={p_andruavUnit.getPartyID() + '_thermal_menu'}
          className={'cursor_hand d-inline-flex align-items-center ' + info.color_class}
          title={this.fn_thermalTooltip(info)}
          data-bs-toggle="dropdown"
          data-bs-popper-config='{"strategy":"fixed"}'
          aria-haspopup="true"
          aria-expanded="false"
        >
          <i className="bi bi-thermometer-half css_large_icon"></i>
          {info.has_temperature === true && <span className="ms-1 small">{info.temperature_text}</span>}
        </span>
        {this.fn_thermalMenu(p_andruavUnit, info)}
      </span>
    );
  }

  fn_renderMobileBatteryColumns(p_andruavUnit, p_battery_display, p_id) {
    const { t } = this.props;
    const columns = [];

    if (p_andruavUnit.fn_getIsDE() !== true) {
      columns.push(
        <div key={p_id + '__5'} className="col-1 padding_zero d-flex justify-content-center align-items-center">
          <img
            className={p_battery_display.css}
            src={p_battery_display.m_battery_src}
            title={t('unitBar:andruavBatteryTooltip', {
              level: p_battery_display.level,
              charging: p_battery_display.charging,
              temp: p_battery_display.temp,
            })}
          />
        </div>
      );
    }

    const thermal_control = this.fn_renderThermalControl(p_andruavUnit);
    if (thermal_control !== null) {
      columns.push(
        <div key={p_id + '__thermal'} className="col-auto padding_zero d-flex justify-content-center align-items-center">
          {thermal_control}
        </div>
      );
    }

    return columns;
  }

  render() {
    const { t } = this.props; // Access t function
    let v_andruavUnit = this.props.p_unit;

    if (!v_andruavUnit) return null;

    let online_comment = t('unitBar:noSignalInfo'); // "no signal info"
    let online_class;
    let online_class2;
    let online_text;
    let camera_class = ' bi bi-camera css_large_icon txt-theme-aware ';
    let video_class = ' bi bi-camera-video css_large_icon txt-theme-aware ';
    let v_battery_display_fcb = this.hlp_getFCBBatteryCSSClass(v_andruavUnit);
    let v_battery_display = this.hlp_getBatteryCSSClass(v_andruavUnit);
    const id = v_andruavUnit.getPartyID() + '_c_u_m_b';
    const module_version = v_andruavUnit.module_version();

    if (v_andruavUnit.m_IsDisconnectedFromGCS === true || v_andruavUnit.m_IsShutdown === true) {
      online_class2 = ' blink_offline ';
      online_class = ' blink_offline ';
      online_text = t('unitBar:offline'); // "offline"
    } else {
      if (v_andruavUnit.m_isArmed === true) {
        online_class2 = ' text-info ';
        online_class = ' bg-none blink_alert';
        online_text = t('armed'); // "Armed"
      } else {
        online_class2 = ' text-info ';
        online_class = ' blink_success ';
        online_text = t('unitBar:online'); // "online"
      }
      if (v_andruavUnit.fn_canCamera() === true) {
        camera_class = 'bi bi-camera-fill css_large_icon cursor_hand text-success';
      } else {
        camera_class = 'bi bi-camera css_large_icon txt-theme-aware';
      }
      if (v_andruavUnit.m_Video.fn_getVideoStreaming() === js_andruavUnit.CONST_VIDEOSTREAMING_ON) {
        if (v_andruavUnit.fn_canVideo() === true) {
          video_class = 'bi bi-camera-video-fill css_large_icon cursor_hand text-danger';
        } else {
          video_class = 'bi bi-camera-video-fill css_large_icon cursor_hand text-white';
        }
      } else {
        if (v_andruavUnit.fn_canVideo() === true) {
          video_class = 'bi bi-camera-video-fill css_large_icon cursor_hand text-primary';
        } else {
          video_class = 'bi bi-camera-video css_large_icon txt-theme-aware';
        }
      }
      if (!v_andruavUnit.m_IsDisconnectedFromGCS && !v_andruavUnit.m_IsShutdown) {
        if (v_andruavUnit.m_SignalStatus.m_mobile === true) {
          let level = v_andruavUnit.m_SignalStatus.m_mobileSignalLevel;
          if (v_andruavUnit.m_SignalStatus.m_mobileNetworkTypeRank < js_helpers.CONST_TELEPHONE_400G) {
            if (level < -100) {
              online_class = ' badge badge-default ';
            } else if (level < -95 || v_andruavUnit.m_SignalStatus.m_mobileNetworkTypeRank <= js_helpers.CONST_TELEPHONE_200G) {
              online_class = ' badge badge-danger ';
            } else if (level < -80 || v_andruavUnit.m_SignalStatus.m_mobileNetworkTypeRank <= js_helpers.CONST_TELEPHONE_250G) {
              online_class = ' badge badge-warning ';
            } else if (level < -70 || v_andruavUnit.m_SignalStatus.m_mobileNetworkTypeRank <= js_helpers.CONST_TELEPHONE_300G) {
              online_class = ' badge badge-info ';
            } else if (level < -60) {
              online_class = ' badge badge-primary ';
            } else {
              online_class = ' badge badge-success ';
            }
          } else {
            if (level < -140) {
              online_class = ' badge badge-default ';
            } else if (level < -124) {
              online_class = ' badge badge-danger ';
            } else if (level < -108) {
              online_class = ' badge badge-warning ';
            } else if (level < -92) {
              online_class = ' badge badge-info ';
            } else if (level < -80) {
              online_class = ' badge badge-primary ';
            } else {
              online_class = ' badge badge-success ';
            }
          }
          online_comment = t('unitBar:networkSignal', {
            networkType: js_helpers.v_NETWORK_G_TYPE[v_andruavUnit.m_SignalStatus.m_mobileNetworkTypeRank],
            networkName: js_helpers.v_NETWORK_G_TYPE[v_andruavUnit.m_SignalStatus.m_mobileNetworkType],
            level: level,
          }); // e.g., "4G [LTE] -90 dBm"
        }
      }
    }
    js_common.fn_console_log('online_comment:' + online_comment);

    let rows = [];
    let sys_id = '';

    // Red "x" left of the unit name — only while the unit is offline. It
    // lives in the main bar so it is reachable in both list and tabbed
    // display modes of the unit card.
    const v_offline = v_andruavUnit.m_IsDisconnectedFromGCS === true || v_andruavUnit.m_IsShutdown === true;
    const v_removeIcon = v_offline === true ? (
      <i
        className="bi bi-x-circle-fill text-danger cursor_hand me-1"
        title={t('unitBar:removeUnit')}
        onClick={(e) => {
          e.stopPropagation();
          this.fn_onRemoveUnit(v_andruavUnit);
        }}
      ></i>
    ) : null;

    if (v_andruavUnit.m_FCBParameters.m_systemID !== 0) {
      sys_id = ':' + v_andruavUnit.m_FCBParameters.m_systemID + ' ';
    }
    if (
      v_andruavUnit.m_IsDisconnectedFromGCS === false &&
      v_andruavUnit.m_IsShutdown === false &&
      v_andruavUnit.m_Power._FCB.p_Battery.p_hasPowerInfo === true
    ) {
      rows.push(...this.fn_renderMobileBatteryColumns(v_andruavUnit, v_battery_display, id));
      rows.push(
        <div key={id + 'fc1'} className="col-1 padding_zero d-flex justify-content-center align-items-center">
          <img
            className={v_battery_display_fcb.css}
            src={v_battery_display_fcb.m_battery_src}
            title={t('unitBar:fcbBatteryTooltip', {
              remaining: parseFloat(v_andruavUnit.m_Power._FCB.p_Battery.FCB_BatteryRemaining).toFixed(1),
              voltage: (v_andruavUnit.m_Power._FCB.p_Battery.FCB_BatteryVoltage / 1000).toFixed(2),
              current: (v_andruavUnit.m_Power._FCB.p_Battery.FCB_BatteryCurrent / 1000).toFixed(1),
              consumed: (v_andruavUnit.m_Power._FCB.p_Battery.FCB_TotalCurrentConsumed).toFixed(1),
              temp: (v_andruavUnit.m_Power._FCB.p_Battery.FCB_BatteryTemprature / 1000).toFixed(1),
            })}
          />
        </div>
      );
      rows.push(
        <div key={id + 'fc2'} className="col-1 padding_zero d-flex align-items-center" onClick={() => fn_gotoUnit(v_andruavUnit)}></div>
      );
      rows.push(
        <div
          key={id + 'fc3'}
          className="col padding_zero d-flex align-items-center justify-content-end text-end"
          style={{ minWidth: 0 }}
          onClick={() => fn_gotoUnit(v_andruavUnit)}
        >
          <p
            id="id"
            className={'cursor_hand text-end text-truncate w-100 mb-0 ' + online_class2}
            title={module_version}
            onClick={() => fn_changeUnitInfo(v_andruavUnit)}
          >
            {v_removeIcon}
            <strong>{v_andruavUnit.m_unitName} </strong>
            {sys_id}
            <span className={' ' + online_class}>{online_text}</span>
            {this.fn_cpuBadgeVisible(v_andruavUnit) && (
              <span
                className={this.fn_cpuBadgeClass(v_andruavUnit)}
                style={{ padding: '0.1em 0.4em' }}
                title={this.fn_cpuTooltip(v_andruavUnit)}
              >
                {t('unitBar:cpuBusy', { defaultValue: 'CPU busy' })}
              </span>
            )}
          </p>
        </div>
      );
    } else {
      rows.push(...this.fn_renderMobileBatteryColumns(v_andruavUnit, v_battery_display, id));
      rows.push(
        <div key={id + 'fc4'} className="col-2 padding_zero d-flex align-items-center" onClick={() => fn_gotoUnit(v_andruavUnit)}></div>
      );
      rows.push(
        <div
          key={id + 'fc5'}
          className="col padding_zero d-flex align-items-center justify-content-end text-end"
          style={{ minWidth: 0 }}
          onClick={() => fn_gotoUnit(v_andruavUnit)}
        >
          <p
            id="id"
            className={'cursor_hand text-end text-truncate w-100 mb-0 ' + online_class2}
            title={module_version}
            onClick={() => fn_changeUnitInfo(v_andruavUnit)}
          >
            {v_removeIcon}
            <strong>{v_andruavUnit.m_unitName + ' '}</strong>
            <span className={' ' + online_class}>{online_text}</span>
            {this.fn_cpuBadgeVisible(v_andruavUnit) && (
              <span
                className={this.fn_cpuBadgeClass(v_andruavUnit)}
                style={{ padding: '0.1em 0.4em' }}
                title={this.fn_cpuTooltip(v_andruavUnit)}
              >
                {t('unitBar:cpuBusy', { defaultValue: 'CPU busy' })}
              </span>
            )}
          </p>
        </div>
      );
    }

    return (
      <div key={id} className="row ms-1 padding_zero user-select-none">
        <EventBridge eventName={js_event.EE_stillImagesChanged} onEvent={(p_data) => this.fn_onStillImagesChanged(p_data)} />
        <div key={id + '__1'} className="col-1 padding_zero d-flex justify-content-center align-items-center">
          <ClssCtrlUnitIcon p_unit={v_andruavUnit} />
        </div>
        <div key={id + '__2'} className="col-1 padding_zero d-none d-sm-flex justify-content-center align-items-center">
          <span className="position-relative d-inline-flex">
            <i className={camera_class} title={t('unitBar:takePhoto')} onClick={() => this.fn_toggleCamera(v_andruavUnit)}></i>
            {this.state.m_storedImageCount > 0 && (
              <span
                className="badge rounded-pill bg-info position-absolute top-50 translate-middle"
                style={{ fontSize: '0.55rem', padding: '0.15em 0.35em' }}
                title={t('unitBar:storedImages', { count: this.state.m_storedImageCount })}
              >
                {this.state.m_storedImageCount}
              </span>
            )}
          </span>
        </div>
        <div key={id + '__3'} className="col-1 padding_zero d-none d-sm-flex justify-content-center align-items-center">
          <i className={video_class} title={t('unitBar:startLiveStream')} onClick={() => toggleVideo(v_andruavUnit)}></i>
        </div>
        {rows}
        <div key={id + '__6'} className="col-auto  d-none d-sm-flex justify-content-end align-items-center me-2">
          <label
            className="px-1 py-0 txt-theme-aware border border-primary rounded text-center cursor_hand css_unitbar_pathcolor"
            title={t('unitBar:changePathColor')}
            style={{ backgroundColor: this.fn_getPathColor() }}
          >
            <i className="bi bi-palette-fill"></i>
            <input
              type='color'
              className="d-none"
              value={this.fn_getPathColor()}
              onChange={(e) => this.fn_changePathColor(v_andruavUnit, e.currentTarget.value)}
            />
          </label>
        </div>
      </div>
    );
  }
}


export default withTranslation('unitBar')(ClssCtrlUnitMainBar);