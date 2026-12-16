import '../css/bootstrap-icons/font/bootstrap-icons.css';
import * as js_preferences from '../js/state/preferences.js';
import '../css/css_styles.css';
import '../css/css_styles2.css';
import '../css/css_header_responsive.css';
import '../css/css_gamepad.css';

import 'jquery-ui-dist/jquery-ui.min.js';
import 'jquery-knob/dist/jquery.knob.min.js';

import { fn_ensureVendorCSS, VENDOR_CSS } from '../js/config/js_vendor_css.js';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation, withTranslation } from 'react-i18next';


import { js_localStorage } from '../js/state/js_localStorage.js';
import { CONST_FEATURE } from '../js/config/js_siteConfig.js';
import { CONST_METER_TO_FEET } from '../js/helpers/js_helpers.js';
import { useEventSubscription } from '../js/hooks/useEventSubscription.js';
import ClssHeaderControl from '../components/jsc_header';
import ClssFooterControl from '../components/jsc_footer';
import ClssGlobalSettings from '../components/Settings';
import ClssAndruavUnitList from '../components/unit_controls/jsc_unitControlMainList.jsx';
import ClssMeshTreeView from '../components/unit_controls/jsc_mesh_tree_view.jsx';
import ClssAndruavUnitGCSList from '../components/unit_controls/jsc_unitControlGCSList.jsx';
import ClssModuleDetails from '../components/gadgets/jsc_ctrl_unit_module_details.jsx';
import ClssGamePadControl from '../components/gamepad/jsc_gamepadControl.jsx';
import ClssAndruavUnitListArray from '../components/unit_controls/jsc_unitControlArrayView.jsx';
import { ClssCVideoControl } from '../components/video/jsc_videoDisplayComponent.jsx';
import ClssGCSChat from '../components/jsc_gcs_chat.jsx';
import ClssNewsDisplay from '../components/jsc_news_display.jsx';
import ClssNewsWrite from '../components/jsc_news_write.jsx';
import { ClssApprovalQueue } from '../components/approvals/jsc_approval_queue.jsx';
import { ClssRunView } from '../components/planning/workspace/jsc_run_view.jsx';
import DialogHost from '../components/DialogHost.jsx';
import MapPopupHost from '../components/popups/MapPopupHost.jsx';
import { fn_on_ready } from '../js/app/js_main.js';
import { js_layout } from '../js/state/layoutStore.js';
import { useLayout } from '../js/hooks/useLayout.js';
import { js_leafletmap } from '../js/maps/js_leafletmap.js';
import { js_map3d } from '../js/maps/js_map3d.js';

fn_ensureVendorCSS(VENDOR_CSS.leaflet.id, VENDOR_CSS.leaflet.href);

/** Copies every notification line of #message_notification to the
 *  clipboard - the bar's text is not selectable. */
function fn_copyNotifications() {
  const el = document.getElementById('message_notification');
  if (!el) return;
  const text = Array.from(el.querySelectorAll('div'))
      .map(d => d.textContent).join('\n');
  navigator.clipboard.writeText(text);
}

// the map/panel split — dragged by #row_split, remembered per browser.
// Only meaningful at >=992px where css_mainbody is a side-by-side flex
// row; below that the rows stack and the splitter is hidden by CSS.
const C_PANEL_PERCENT_KEY = 'de.home.panelPercent';
const C_PANEL_MIN_PERCENT = 15;
const C_PANEL_MAX_PERCENT = 70;
const C_PANEL_DEFAULT_PERCENT = 33.3333;

function fn_readPanelPercent() {
  try {
    const v = parseFloat(window.localStorage.getItem(C_PANEL_PERCENT_KEY));
    if (Number.isFinite(v)) {
      return Math.min(C_PANEL_MAX_PERCENT, Math.max(C_PANEL_MIN_PERCENT, v));
    }
  } catch (e) { /* storage unavailable */ }
  return C_PANEL_DEFAULT_PERCENT;
}

function fn_writePanelPercent(p_percent) {
  try {
    window.localStorage.setItem(C_PANEL_PERCENT_KEY, String(p_percent));
  } catch (e) { /* storage unavailable — the split simply isn't kept */ }
}

const Home = () => {
  useTranslation('home'); // Use home namespace
  const layout = useLayout();
  const [isRow2Collapsed, setIsRow2Collapsed] = useState(false);
  const [isMetricSystem, setIsMetricSystem] = useState(js_preferences.fn_getUseMetricSystem());
  const [panelPercent, setPanelPercent] = useState(fn_readPanelPercent);
  const mainBodyRef = useRef(null);

  // Layout profile derived from the store's displayMode + smallMode.
  // This replaces the seven fn_activate* jQuery functions: the same
  // row visibility, column classes, and list visibility they imposed
  // are now expressed as React-driven CSS.
  const profile = js_layout.fn_getProfile();

  // inline widths only while the rows sit side-by-side (>=992px);
  // the stacked layout keeps its media-query sizing
  const [isWide, setIsWide] = useState(
    () => window.matchMedia('(min-width: 992px)').matches);
  useEffect(() => {
    const c_mq = window.matchMedia('(min-width: 992px)');
    const fn_onChange = (e) => setIsWide(e.matches === true);
    if (c_mq.addEventListener !== undefined) c_mq.addEventListener('change', fn_onChange);
    else c_mq.addListener(fn_onChange);
    return () => {
      if (c_mq.removeEventListener !== undefined) c_mq.removeEventListener('change', fn_onChange);
      else c_mq.removeListener(fn_onChange);
    };
  }, []);

  // the splitter only exists in layouts that show both rows side-by-side
  // (classical / allViews); single-row modes keep their column classes
  const c_split = isWide === true && profile.row1.visible === true && profile.row2.visible === true;

  /**
   * Drag #row_split: the panel (row_2) takes the space from the pointer
   * to the right edge of mainBody, clamped to a sane range. Persisted
   * on release; the maps are told to relayout during the drag.
   */
  const fn_onSplitterDown = (e) => {
    e.preventDefault();
    const c_body = mainBodyRef.current;
    if (c_body === null || c_body === undefined) return;
    const c_rect = c_body.getBoundingClientRect();
    let v_last = panelPercent;
    const c_grip = e.currentTarget;
    c_grip.setPointerCapture?.(e.pointerId);
    const fn_move = (ev) => {
      v_last = Math.min(C_PANEL_MAX_PERCENT,
        Math.max(C_PANEL_MIN_PERCENT, ((c_rect.right - ev.clientX) / c_rect.width) * 100));
      setPanelPercent(v_last);
      js_leafletmap.m_Map?.invalidateSize?.();
      js_map3d.fn_resize();
    };
    const fn_up = () => {
      try { c_grip.releasePointerCapture?.(e.pointerId); }
      catch (e2) { /* capture already gone (pointercancel) */ }
      c_grip.removeEventListener('pointermove', fn_move);
      c_grip.removeEventListener('pointerup', fn_up);
      c_grip.removeEventListener('pointercancel', fn_up);
      fn_writePanelPercent(v_last);
      js_leafletmap.m_Map?.invalidateSize?.();
      js_map3d.fn_resize();
    };
    c_grip.addEventListener('pointermove', fn_move);
    c_grip.addEventListener('pointerup', fn_up);
    c_grip.addEventListener('pointercancel', fn_up);
  };

  // Scroll to row_2 for display modes that had scroll behaviour
  // (classical and allViews in the old fn_activate* functions).
  useEffect(() => {
    if (profile.scroll === true) {
      const row2 = document.getElementById('row_2');
      if (row2) {
        window.scrollTo({ top: row2.offsetTop, behavior: 'smooth' });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.displayMode]);

  useEffect(() => {
    js_preferences.fn_setMapEditor(false);
    fn_on_ready();
  }, []);

  useEventSubscription('EE_UnitSystemChanged', (data) => setIsMetricSystem(data.isMetric));

  useEffect(() => {
    setIsMetricSystem(js_preferences.fn_getUseMetricSystem());
  }, []);

  const toggleRow2 = () => {
    setIsRow2Collapsed(!isRow2Collapsed);
  };

  const handleSpeedPresetClick = (value) => {
    const speedInput = document.getElementById('txtSpeed');
    if (speedInput) {
      speedInput.value = value;
    }
  };

  const getSpeedPresets = () => {
    if (isMetricSystem === true) {
      return [
        { value: '5', label: '5m' },
        { value: '10', label: '10m' },
        { value: '20', label: '20m' },
        { value: '50', label: '50m' }
      ];
    } else {
      return [
        { value: '16', label: '16ft' },
        { value: '50', label: '50ft' },
        { value: '90', label: '90ft' },
        { value: '160', label: '160ft' }
      ];
    }
  };

  return (
    <div>
      <ClssHeaderControl />

      <div id="mainBody" className="row css_mainbody" ref={mainBodyRef}>
        <div id="row_1" className={profile.row1.visible ? profile.row1.col : 'd-none'}
          style={c_split ? { flex: '1 1 0', minWidth: 0, maxWidth: 'none' } : undefined}>
          <div id="row_1_1" className="row margin_zero">
            <div id="displays" className="container-fluid text-center">
              <div className="monitorview" id="message_notification" style={{ display: 'none' }}>
                <button type="button" title="Copy all notifications" className="btn btn-secondary btn-sm css_float_right m-1" onClick={fn_copyNotifications}>Copy</button>
                &nbsp;
              </div>
              <div id="div_cmp_hud"></div>
              <div className="monitorview" id="div_map_view" style={{ display: layout.showMap2d ? 'block' : 'none' }}>
                <div id="mapid" className="org_border fullscreen"></div>
              </div>
              <div className="monitorview" id="div_map3d_view" style={{ display: layout.showMap3d ? 'block' : 'none' }}>
                <div id="mapid3d" className="org_border fullscreen"></div>
              </div>
              {/* No inline display when visible: css_styles2.css makes this a flex column that gives the video its height. */}
              <div className="cameraview" id="div_video_control" style={{ display: layout.showVideo ? undefined : 'none' }}>
                <ClssCVideoControl />
              </div>
              <div id="andruav_unit_list_array_fixed" className="css_ontop andruav_unit_list_array" style={{ display: profile.fixed ? 'block' : 'none' }}>
                <ClssAndruavUnitListArray
                  prop_speed={true}
                  prop_battery={true}
                  prob_ekf={true}
                  prob_alt={true}
                  prob_ws={false}
                  prob_wp={false}
                />
              </div>
            </div>

            <div id="andruav_unit_list_array_float" className="css_ontop andruav_unit_list_array_float" style={{ display: profile.float ? 'block' : 'none', ...(profile.float ? { top: 400, left: 10, position: 'absolute' } : {}) }}>
              <ClssAndruavUnitListArray
                prop_speed={true}
                prop_battery={true}
                prob_ekf={true}
                prob_alt={true}
                prob_ws={true}
                prob_wp={true}
              />
            </div>

            <div id="gcs_chat_container" className="gcs-chat-container">
              <ClssGCSChat />
            </div>

            <div id="news_display_container" className="news-display-container">
              <ClssNewsDisplay />
            </div>

            <div id="run_view_float" className="css_ontop run-view-float bg-body border rounded"
              style={{ display: (CONST_FEATURE.DISABLE_MISSION_PLANNING !== true && layout.showRun) ? 'block' : 'none' }}>
              <button type="button" className="btn btn-sm btn-outline-secondary run-view-close"
                title="close" onClick={() => js_layout.fn_showRun()}>
                ✕
              </button>
              <ClssRunView p_active={layout.showRun === true} />
            </div>
            <ClssNewsWrite />
            <ClssApprovalQueue />
          </div>

          <ClssModuleDetails />
          <ClssGamePadControl p_index={js_preferences.fn_getActiveGamepadIndex()} />
          <DialogHost />
          <MapPopupHost />
        </div>

        {profile.row1.visible === true && profile.row2.visible === true &&
          <div id="row_split" className="css_row_splitter" role="separator"
            aria-orientation="vertical" data-role="home-splitter"
            title="drag to resize the panel"
            onPointerDown={fn_onSplitterDown} />}
        <div id="row_2" className={profile.row2.visible ? `${profile.row2.col} ${isRow2Collapsed ? 'collapsed-right' : ''}` : 'd-none'}
          style={c_split ? { flex: `0 0 ${panelPercent}%`, maxWidth: `${panelPercent}%` } : undefined}>
          <div id="andruavUnits" className="col-sm-12 padding_zero" style={{ display: isRow2Collapsed ? 'none' : 'block' }}>
            <div id="andruavUnits_in" className="">
              <div id="div_global_settings" style={{ display: layout.showSettings ? 'block' : 'none' }}>
                <ClssGlobalSettings />
              </div>
              <div id="andruavUnitGlobals"></div>
              <ClssAndruavUnitGCSList />
              {CONST_FEATURE.DISABLE_SERVER_COMM_MESH_UI !== true && <ClssMeshTreeView />}
              <ClssAndruavUnitList
                tab_planning={false}
                tab_main={true}
                tab_log={true}
                tab_details={true}
                tab_module={true}
              />
            </div>
          </div>
        </div>
      </div>

      <div id="footer_div" className="row mt-0 me-0 mw-0  mb-0">
        <ClssFooterControl />
      </div>
    </div>
  );
};

export default withTranslation('home')(Home);