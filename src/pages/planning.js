import 'leaflet.pm/dist/leaflet.pm.css';
import * as js_preferences from '../js/state/preferences.js';
import '../css/bootstrap-icons/font/bootstrap-icons.css'
import '../css/css_styles.css';
import '../css/css_styles2.css';
import '../css/css_header_responsive.css';
import '../css/css_planning.css';
import '../css/css_gamepad.css';

import { fn_ensureVendorCSS, VENDOR_CSS } from '../js/config/js_vendor_css.js';

import 'leaflet';              // side-effect: sets window.L. Must load before
                               // leaflet.pm — the plugin extends leaflet's
                               // global L, and with code splitting leaflet.pm
                               // can otherwise evaluate before L exists
                               // ("L is not defined").
import 'leaflet.pm';
import 'jquery-ui-dist/jquery-ui.min.js';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation, withTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import ClssHeaderControl from '../components/jsc_header'
import ClssFooterControl from '../components/jsc_footer'
import ClssAndruavUnitList from '../components/unit_controls/jsc_unitControlMainList.jsx'
import ClssMain_Control_Buttons from '../components/planning/jsc_ctrl_main_control_buttons.jsx'
import ClssOpWorkspace from '../components/planning/workspace/jsc_op_workspace.jsx'
import { ClssApprovalQueue } from '../components/approvals/jsc_approval_queue.jsx'
import DialogHost from '../components/DialogHost.jsx'
import MapPopupHost from '../components/popups/MapPopupHost.jsx'
import { fn_on_ready } from '../js/app/js_main.js'
import { js_andruavAuth } from '../js/protocol/auth/js_andruav_auth.js'
import { CONST_FEATURE } from '../js/config/js_siteConfig.js'
import * as js_session from '../js/state/session.js'
import * as js_andruavMessages from '../js/protocol/messages/js_andruavMessages'
import { EVENTS as js_event } from '../js/events/js_eventList.js'
import { useEventSubscription } from '../js/hooks/useEventSubscription.js'
import { js_leafletmap } from '../js/maps/js_leafletmap.js'

fn_ensureVendorCSS(VENDOR_CSS.leaflet.id, VENDOR_CSS.leaflet.href);

// TASK-P6-01 (O1) — the planning page offers the operation workspace or
// the classic planner; the choice is remembered per browser. Storage
// may be unavailable (private mode, jsdom) — every access is wrapped.
const C_PLANNER_MODE_KEY = 'de.planning.plannerMode';

function fn_readPlannerMode() {
	try {
		const v = window.localStorage.getItem(C_PLANNER_MODE_KEY);
		return (v === 'classic' || v === 'workspace') ? v : 'workspace';
	} catch (e) {
		return 'workspace';
	}
}

function fn_writePlannerMode(p_mode) {
	try {
		window.localStorage.setItem(C_PLANNER_MODE_KEY, p_mode);
	} catch (e) { /* storage unavailable — the pick simply isn't kept */ }
}

// the map/panel split — dragged by #row_split, remembered per browser.
// Only meaningful at >=992px where css_mainbody is a side-by-side flex
// row; below that the rows stack and the splitter is hidden by CSS.
const C_PANEL_PERCENT_KEY = 'de.planning.panelPercent';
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


const Planning = () => {
	const { t } = useTranslation(['home', 'opWorkspace']);
	const navigate = useNavigate();
	const [plannerMode, setPlannerMode] = useState(fn_readPlannerMode);
	const [panelPercent, setPanelPercent] = useState(fn_readPanelPercent);
	const mainBodyRef = useRef(null);

	const fn_setPlannerMode = (p_mode) => {
		setPlannerMode(p_mode);
		fn_writePlannerMode(p_mode);
	};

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

	/**
	 * Drag #row_split: the panel (row_2) takes the space from the pointer
	 * to the right edge of mainBody, clamped to a sane range. Persisted
	 * on release; the Leaflet map is told to relayout during the drag.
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
		};
		const fn_up = () => {
			try { c_grip.releasePointerCapture?.(e.pointerId); }
			catch (e2) { /* capture already gone (pointercancel) */ }
			c_grip.removeEventListener('pointermove', fn_move);
			c_grip.removeEventListener('pointerup', fn_up);
			c_grip.removeEventListener('pointercancel', fn_up);
			fn_writePanelPercent(v_last);
			js_leafletmap.m_Map?.invalidateSize?.();
		};
		c_grip.addEventListener('pointermove', fn_move);
		c_grip.addEventListener('pointerup', fn_up);
		c_grip.addEventListener('pointercancel', fn_up);
	};

	// Defense-in-depth: the route guard in index.js already redirects
	// view-mode accounts and DISABLE_MISSION_PLANNING deployments away
	// from the planning routes. This in-page guard covers any future
	// alias or direct mount that bypasses the router.
	useEffect(() => {
		if (CONST_FEATURE.DISABLE_MISSION_PLANNING === true
			|| js_andruavAuth.fn_do_isViewMode()) {
			navigate('/home', { replace: true });
		}
	}, [navigate]);

	// EE_onSocketStatus only fires on a status CHANGE, so seed from the
	// socket's live status — same check the classic planner's inner
	// controls (jsc_fence_shape_control, jsc_ctrl_mission_items_control)
	// use. The workspace's buttons send unit commands and error out when
	// pressed before login, so the workspace is gated on it below.
	const [isSocketRegistered, setIsSocketRegistered] = useState(
		() => js_session.fn_getAndruavWS()?.getSocketStatus() === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED);
	useEventSubscription(js_event.EE_onSocketStatus, (p_params) => {
		setIsSocketRegistered(p_params.status === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED);
	});


	js_preferences.fn_setMapEditor(true);

	useEffect(() => {
		fn_on_ready();
	}, []);

	return (
		<div>
			<div id="rowheader" className="row mt-0 me-0 mw-0 mb-5">
				<ClssHeaderControl no_3dmap is_planner/>
			</div>

			<div id='mainBody' className='css_mainbody' ref={mainBodyRef}>
				<div id="row_1" className="col-8"
					style={isWide ? { flex: '1 1 0', minWidth: 0, maxWidth: 'none' } : undefined}>
					<div id="row_1_1" className="row margin_zero">
						<div id="displays" className="container-fluid localcontainer">
							<div className="monitorview " id="div_map_view">
								<div id='mapid' className="org_border fullscreen">
								</div>
							</div>
						</div>
					</div>

				</div>
				<div id="row_split" className="css_row_splitter" role="separator"
					aria-orientation="vertical" data-role="planner-splitter"
					title="drag to resize the panel"
					onPointerDown={fn_onSplitterDown} />
				<div id="row_2" className="col-lg-4 col-xl-4 col-xxl-4 col-12"
					style={isWide ? { flex: `0 0 ${panelPercent}%`, maxWidth: `${panelPercent}%` } : undefined}>
					<div id='andruavUnitList' className='col-12 padding_zero'>
						<ClssAndruavUnitList show_card={false} tab_planning={true} tab_main={false} tab_log={false} tab_details={false} tab_module={false} />
					</div>
					<div className="col-12 padding_zero">
						<div className="btn-group btn-group-sm css_margin_top_small" role="group"
							data-role="planner-mode-switch">
							<button type="button"
								className={'btn ' + (plannerMode === 'workspace' ? 'btn-primary' : 'btn-outline-secondary')}
								data-role="mode-workspace"
								onClick={() => fn_setPlannerMode('workspace')}>
								{t('switchWorkspace', { ns: 'opWorkspace', defaultValue: 'Operation workspace' })}
							</button>
							<button type="button"
								className={'btn ' + (plannerMode === 'classic' ? 'btn-primary' : 'btn-outline-secondary')}
								data-role="mode-classic"
								onClick={() => fn_setPlannerMode('classic')}>
								{t('switchClassic', { ns: 'opWorkspace', defaultValue: 'Classic planner' })}
							</button>
						</div>
						{plannerMode === 'workspace'
							? (isSocketRegistered
								? <ClssOpWorkspace />
								: <h4 className='css_margin_top_small'>{t('loginFirst', { ns: 'opWorkspace', defaultValue: 'Please login first.' })}</h4>)
							: <ClssMain_Control_Buttons />}
					</div>
					<ClssApprovalQueue />

					<DialogHost />
				<MapPopupHost />
				</div>
			</div>

			<div id="footer_div" className="row mt-0 me-0 mw-0 mb-0">
				<ClssFooterControl />
			</div>
		</div>
	);
};


export default withTranslation('home')(Planning);