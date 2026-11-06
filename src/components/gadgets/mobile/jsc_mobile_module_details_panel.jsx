import React, { useRef, useState, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { useEventSubscription } from '../../../js/hooks/useEventSubscription.js';
import { useUnitField } from '../../../js/hooks/useUnitField.js';
import { subscribeUnitField } from '../../../js/store/unitStore.js';

/**
 * Compact mobile bottom-sheet that displays module version information for a
 * selected unit. Mirrors the logic of ClssCtrlUnitDetails (desktop details tab)
 * and ClssModuleDetails but rendered in the mobile-sheet pattern used by
 * ClssMobileTelemetryPanel.
 *
 * Each module row is collapsible: tapping a row expands it to reveal version,
 * status, latest-version and help-link details - the same fields shown by
 * ClssModuleDetails in the desktop details tab.
 */
const ClssMobileModuleDetailsPanel = ({ p_unit, p_isOpen, p_onClose }) => {
  const { t } = useTranslation();
  const [, forceUpdate] = useState(0);
  const [expandedModule, setExpandedModule] = useState(null);
  const tickRef = useRef(0);

  const refresh = useCallback(() => {
    tickRef.current++;
    forceUpdate(tickRef.current);
  }, []);

  // Field-granular re-render: subscribe to the module list (add/remove +
  // version changes) and each module's health key. Replaces the coarse
  // EE_unitUpdated subscription. EE_OldModule is a global module-list
  // change event and stays unfiltered.
  const _partyId = p_unit?.getPartyID();
  useUnitField(_partyId, 'm_modules.m_list');
  // CPU summary (1008 MI=3 / CP): highlights the busy module per board.
  useUnitField(_partyId, 'm_cpu');

  // Build the set of module health keys to watch from the current module
  // list, then imperatively subscribe to each (dynamic keys can't use
  // useUnitField in a loop — rules of hooks).
  const moduleList = p_unit?.m_modules?.m_list;
  const healthKeys = React.useMemo(() => {
    if (!moduleList) return ['comm'];
    const keys = new Set(['comm']);
    for (const m of moduleList) {
      if (m && m.k) keys.add(m.k);
    }
    return Array.from(keys);
  }, [moduleList]);
  useEffect(() => {
    if (!_partyId) return;
    const unsubs = healthKeys.map((k) =>
      subscribeUnitField(_partyId, `m_moduleHealth.${k}`, refresh)
    );
    return () => { for (const fn of unsubs) fn(); };
  }, [_partyId, healthKeys, refresh]);

  useEventSubscription(js_event.EE_OldModule, refresh);

  if (!p_isOpen) return null;

  const fn_stop = (e) => e.stopPropagation();

  if (!p_unit) {
    return (
      <div className="mobile-sheet-backdrop" onClick={p_onClose}>
        <div className="mobile-sheet" onClick={fn_stop}>
          <div className="mobile-sheet-handle" />
          <div className="mobile-sheet-header">
            <span className="mobile-sheet-title"><i className="bi bi-pci-card" /> Details</span>
            <button className="mobile-sheet-close" onClick={p_onClose}><i className="bi bi-x-lg" /></button>
          </div>
          <div className="mobile-sheet-empty">No unit selected</div>
        </div>
      </div>
    );
  }

  const v_andruavUnit = p_unit;

  // Build the main module entry (Andruav / DroneEngage core) - same logic as
  // jsc_ctrl_details_tab.jsx so the mobile sheet matches the desktop tab.
  // AN-0124: the label follows the andruav_phone module in the 1004 m1 list.
  const phoneModule = v_andruavUnit.m_modules.getModuleByKey('andruav_phone');
  const mainModule = {
    i: (phoneModule !== null) ? 'Andruav' : 'Drone Engage',
    v: v_andruavUnit.fn_getVersion(),
    d: false,
    z: 0,
    k: null,
    c: null,
    // "DE - " marks the comm-core (de_comm dv) version; a classic Andruav
    // unit (av only) shows the plain version.
    version_prefix: (phoneModule !== null && v_andruavUnit.fn_getIsDE() === true) ? 'DE - ' : '',
    version_info: v_andruavUnit.m_module_version_info
  };
  // The APK row: the andruav_phone entry re-labeled - first row, expands to
  // the Andruav card (CONST_MODULE_VERSIONS.andruav).
  const apkModule = (phoneModule !== null)
    ? { ...phoneModule, i: 'Andruav-APK', is_apk_row: true }
    : null;
  const expected_main_version = mainModule.version_info?.version;
  if (expected_main_version && mainModule.v != null && mainModule.v !== 'unknown') {
    mainModule.z = v_andruavUnit.m_modules.compareVersions(mainModule.v, expected_main_version);
  }

  const subModules = Array.isArray(v_andruavUnit.m_modules.m_list) ? v_andruavUnit.m_modules.m_list : [];
  const modules = [...(apkModule !== null ? [apkModule] : []), mainModule, ...subModules];

  // Busy modules = the highest-pu module on each board the CPU summary
  // reports as busy. Keys are module keys ('comm' for the de_comm core).
  const busyModuleKeys = new Set();
  const v_cpu = v_andruavUnit.m_cpu;
  if (v_cpu && Array.isArray(v_cpu.boards)) {
    for (const board of v_cpu.boards) {
      if (board.busy !== true || !Array.isArray(board.modules) || board.modules.length === 0) continue;
      let top = null;
      for (const m of board.modules) {
        if (top === null || m[1] > top[1]) top = m;
      }
      if (top !== null) busyModuleKeys.add(top[0]);
    }
  }

  const fn_toggleExpand = (id) => {
    setExpandedModule(prev => prev === id ? null : id);
  };

  return (
    <div className="mobile-sheet-backdrop" onClick={p_onClose}>
      <div className="mobile-sheet" onClick={fn_stop}>
        <div className="mobile-sheet-handle" />
        <div className="mobile-sheet-header">
          <span className="mobile-sheet-title"><i className="bi bi-pci-card" /> Details</span>
          <button className="mobile-sheet-close" onClick={p_onClose}><i className="bi bi-x-lg" /></button>
        </div>
        <div className="mobile-sheet-body">
          {modules.length === 0 ? (
            <div className="mobile-sheet-empty">{t('no_modules_connected')}</div>
          ) : (
            modules.map((module, index) => {
              const rowId = `${module.i}_${index}`;
              const isExpanded = expandedModule === rowId;
              const isOffline = module.d === true;
              const needsUpgrade = module.z === -1;
              const statusColor = isOffline ? 'text-danger' : (needsUpgrade ? 'text-warning' : 'text-success');

              // Health data for this module
              // The main module (de_comm core) has no k, so use "comm".
              const healthKey = module.k ? module.k : 'comm';
              const health = v_andruavUnit.m_moduleHealth ? v_andruavUnit.m_moduleHealth[healthKey] : null;
              const healthTrendIcon = health ? (health.trend === 1 ? 'bi-arrow-up text-warning' : health.trend === 2 ? 'bi-arrow-down text-success' : 'bi-arrow-left-right text-muted') : null;
              const healthStatusColor = health ? (health.status === 2 ? 'text-danger' : health.status === 1 ? 'text-warning' : 'text-success') : null;
              const healthStatusText = health ? (health.status === 2 ? t('critical') : health.status === 1 ? t('warning') : t('ok')) : null;
              const isBusyModule = busyModuleKeys.has(healthKey);
              // Built-in andruav_* modules share the APK version - flat
              // label, no expand. The Andruav-APK row (is_apk_row) still
              // expands to the Andruav card.
              const moduleKey = module.k ?? module.i ?? '';
              const isBuiltin = module.is_apk_row !== true && moduleKey.startsWith('andruav_');
              const isApkRow = module.is_apk_row === true;
              const versionColor = (isApkRow === true && needsUpgrade !== true) ? 'text-white' : statusColor;

              return (
                <div key={rowId} className={`mobile-module-row${isBusyModule ? ' bg-warning bg-opacity-25' : ''}`}>
                  <div className="mobile-module-row-header" onClick={isBuiltin ? undefined : () => fn_toggleExpand(rowId)}>
                    <span className={`mobile-module-status-dot ${isOffline ? 'offline' : 'online'}`} />
                    <span className="mobile-module-name">{module.i}</span>
                    <span className={`mobile-module-version ${versionColor}`}>{isApkRow ? `(${module.v})` : `${module.version_prefix ?? ''}${module.v}`}</span>
                    {health && health.rss != null && (
                      <span className="mobile-module-memory text-muted small ms-1">{`${health.rss.toFixed(1)} MB`}</span>
                    )}
                    {isBusyModule && <span className="badge bg-warning text-dark ms-1">{t('busy', { defaultValue: 'busy' })}</span>}
                    {isOffline && <span className="mobile-module-offline-badge">{t('offline')}</span>}
                    {needsUpgrade && !isOffline && <i className="bi bi-exclamation-circle-fill text-warning" title={t('module_needs_upgrade')} />}
                    {isBuiltin !== true && <i className={`bi ${isExpanded ? 'bi-chevron-up' : 'bi-chevron-down'} mobile-module-chevron`} />}
                  </div>
                  {isExpanded && isBuiltin !== true && (
                    <div className="mobile-module-details">
                      <div className="mobile-module-detail-row">
                        <span className="mobile-sheet-label">{t('version_colon')}</span>
                        <span className={`mobile-sheet-value ${statusColor}`}>{module.v}</span>
                      </div>
                      <div className="mobile-module-detail-row">
                        <span className="mobile-sheet-label">{t('status_colon')}</span>
                        <span className={`mobile-sheet-value ${isOffline ? 'text-danger' : 'text-success'}`}>
                          {isOffline ? t('offline') : t('connected')}
                        </span>
                      </div>
                      <div className="mobile-module-detail-row">
                        <span className="mobile-sheet-label">{t('latest_version_colon')}</span>
                        <span className={`mobile-sheet-value ${needsUpgrade ? 'text-danger bold' : 'text-success'}`}>
                          {module.version_info ? module.version_info.version : 'unknown-version'}
                        </span>
                      </div>
                      {module.version_info && module.version_info.url && (
                        <div className="mobile-module-detail-row">
                          <span className="mobile-sheet-label">URL</span>
                          <a href={module.version_info.url} target="_blank" rel="noopener noreferrer" className="mobile-sheet-value text-primary">
                            {module.version_info.url}
                          </a>
                        </div>
                      )}
                      {module.version_info && module.version_info.help && (
                        <div className="mobile-module-detail-row">
                          <span className="mobile-sheet-label">{t('help_colon')}</span>
                          <a href={module.version_info.help} target="_blank" rel="noopener noreferrer" className="mobile-sheet-value text-success">
                            {module.version_info.help}
                          </a>
                        </div>
                      )}
                      {health && (
                        <>
                          <div className="mobile-module-detail-row">
                            <span className="mobile-sheet-label">{t('memory_colon')}</span>
                            <span className={`mobile-sheet-value ${healthStatusColor}`}>
                              {health.rss != null ? `${health.rss.toFixed(1)} MB` : '-'}
                              {healthTrendIcon && <i className={`bi ${healthTrendIcon} ms-1`} />}
                            </span>
                          </div>
                          <div className="mobile-module-detail-row">
                            <span className="mobile-sheet-label">{t('health_colon')}</span>
                            <span className={`mobile-sheet-value ${healthStatusColor}`}>{healthStatusText}</span>
                          </div>
                          <div className="mobile-module-detail-row">
                            <span className="mobile-sheet-label">{t('peak_colon')}</span>
                            <span className="mobile-sheet-value text-muted">{health.peak != null ? `${health.peak.toFixed(1)} MB` : '-'}</span>
                          </div>
                          <div className="mobile-module-detail-row">
                            <span className="mobile-sheet-label">{t('swap_colon')}</span>
                            <span className={`mobile-sheet-value ${health.vmswap > 0 ? 'text-warning' : 'text-muted'}`}>
                              {health.vmswap != null ? `${health.vmswap.toFixed(1)} MB` : '-'}
                            </span>
                          </div>
                          <div className="mobile-module-detail-row">
                            <span className="mobile-sheet-label">{t('threads_colon')}</span>
                            <span className="mobile-sheet-value text-muted">{health.threads ?? '-'}</span>
                          </div>
                          <div className="mobile-module-detail-row">
                            <span className="mobile-sheet-label">{t('uptime_colon')}</span>
                            <span className="mobile-sheet-value text-muted">
                              {health.uptime != null ? `${Math.floor(health.uptime / 60)}m ${health.uptime % 60}s` : '-'}
                            </span>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

export default ClssMobileModuleDetailsPanel;
