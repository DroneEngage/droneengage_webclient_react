import React from 'react';
import { withTranslation } from 'react-i18next';

import * as js_siteConfig from '../../js/config/js_siteConfig.js'
import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import { js_eventEmitter } from '../../js/events/js_eventEmitter'
import { js_operatorActions } from '../../js/fleet/js_operatorActions.js'
import { subscribeUnitField } from '../../js/store/unitStore.js'
import { fn_hasAiSource } from './jsc_ctrl_tracker_button.jsx'


/**
 * props:
 * p_unit
 *
 * events:
 * onMakeSwarm
 * onRequestToFollow
 *
 * Migrated from the class + shouldComponentUpdate(m_update counter) +
 * manual fn_subscribe/fn_unsubscribe pattern to field-granular
 * subscriptions, which re-render only when the specific tracker-AI fields
 * change — not on every coarse EE_onTrackingAIStatusChanged for unrelated
 * units/fields.
 *
 * The selectable class list is read from the unit's 'perceive' capability
 * advert (m_Capabilities, de.cap/1) — the MP-0214 replacement for the
 * dropped 1077 class-list round-trip.
 *
 * MP-0215 — selection now travels as LABELS in a 'perceive.configure'
 * command (1086 fire -> Sync_EventFire to the perceiver), the same
 * perceive-config command a mission's `perceive` step issues; the
 * index-based 1076 enable/select path is gone. An empty selection pauses
 * reporting (classes:[]); the restore command returns the unit default.
 *
 * Local UI state (m_selected_by_ns) stays as ordinary component state — it
 * is genuinely local to this component and is not shared unit telemetry.
 */

/** the perceive members this panel lists — one entry per cam-scoped
 *  namespace (MP-0269): an RGB de_perceive and a thermal de_ir_camera
 *  on one unit each get their own class list and their own selection,
 *  sent to the module that owns the namespace. Sorted with the bare
 *  'perceive' member first. For a 'perceive_<cam>' member the namespace
 *  suffix goes into the fire payload's cam pin so de_comm routes to the
 *  right perceiver; a bare 'perceive' stays unpinned so it can never
 *  misroute to another module's 'perceive_<cam>'.
 *  Labels are sent to the module as names, but the list still follows
 *  the module's class_names order so what the operator sees matches
 *  what the backend can run: the member's live state classes win when
 *  present; its advert's declared classes[] is the fallback before live
 *  state arrives. Never union the two — if they ever diverge (e.g.
 *  backend hot-swap) a union shows labels the module no longer serves. */
export function fn_perceiveTargets(caps) {
    const pick = (list) =>
        Array.isArray(list) ? list.filter((c) => typeof c === 'string') : undefined;
    if (caps === null || caps === undefined) return [];
    const isMember = (n) => n === 'perceive' || n.startsWith('perceive_');
    const members = new Set(
        Object.keys(caps.caps ?? {}).filter(isMember)
            .concat(Object.keys(caps.state ?? {}).filter(isMember)));
    const targets = [];
    for (const ns of [...members].sort()) {
        const live = pick(caps.state?.[ns]?.classes);
        const classes = live
            ?? pick(caps.caps?.[ns]?.advert?.state?.classes?.default) ?? [];
        // the cam pin applies only to cam-scoped members: the namespace
        // suffix is the routing key de_comm resolves (camScopedNamespace
        // normalizes the pin the same way), with the reported cam_id as
        // fallback when the suffix is empty
        const cam_scoped = ns !== 'perceive';
        const suffix_cam = cam_scoped ? ns.slice('perceive_'.length) : '';
        const live_cam = caps.state?.[ns]?.cam_id;
        const cam_id = (suffix_cam !== '')
            ? suffix_cam
            : (typeof live_cam === 'string' && live_cam !== '')
                ? live_cam
                : caps.caps?.[ns]?.advert?.state?.cam_id?.default;
        // DE-0278 — the thermal governor's live state (published by
        // de_perceive AN-0202). Present only when the module reports
        // thermal_enabled: an older module shows no governor control.
        // enabled/paused drive the hold tooltip and the toggle; level is
        // the device thermal status on the AThermal 0-6 scale.
        const live_state = caps.state?.[ns];
        const thermal = (live_state !== null && live_state !== undefined
                && live_state.thermal_enabled !== undefined)
            ? {
                enabled: live_state.thermal_enabled === true,
                paused: live_state.thermal_paused === true,
                level: (typeof live_state.thermal_status === 'number')
                    ? live_state.thermal_status : -1,
            }
            : null;
        targets.push({
            ns,
            classes,
            ...(cam_scoped && typeof cam_id === 'string' && cam_id !== '' ? { cam: cam_id } : {}),
            thermal,
        });
    }
    return targets;
}

/** AThermal 0-6 level -> short label for the hold tooltip (DE-0278). */
export function fn_thermalLevelName(level) {
    switch (level) {
        case 0: return 'none';
        case 1: return 'light';
        case 2: return 'moderate';
        case 3: return 'severe';
        case 4: return 'critical';
        case 5: return 'emergency';
        case 6: return 'shutdown';
        default: return 'unknown';
    }
}

class ClssCtrlObjectTrackerAIList extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            // Local UI state: which class labels are selected, per perceive
            // member namespace (each perceiver owns its own selection).
            m_selected_by_ns: {},
            m_search: '',
        };
        this.key = Math.random().toString();
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.m_dropdown_root_node = null;
        this.m_search_input_node = null;
        this.fn_bindDropdownRoot = this.fn_bindDropdownRoot.bind(this);
        this.fn_bindSearchInput = this.fn_bindSearchInput.bind(this);
        this.fn_dropdownShown = this.fn_dropdownShown.bind(this);
        this.fn_dropdownHidden = this.fn_dropdownHidden.bind(this);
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
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker_ai.m_active', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_tracker_ai.m_detected', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Capabilities', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_modules', fn_onField));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        this.fn_unbindDropdownRoot();
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_bindDropdownRoot(node) {
        if (this.m_dropdown_root_node === node) return;
        this.fn_unbindDropdownRoot();
        this.m_dropdown_root_node = node;
        if (node === null || node === undefined) return;
        node.addEventListener('shown.bs.dropdown', this.fn_dropdownShown);
        node.addEventListener('hidden.bs.dropdown', this.fn_dropdownHidden);
    }

    fn_unbindDropdownRoot() {
        if (this.m_dropdown_root_node === null || this.m_dropdown_root_node === undefined) return;
        this.m_dropdown_root_node.removeEventListener('shown.bs.dropdown', this.fn_dropdownShown);
        this.m_dropdown_root_node.removeEventListener('hidden.bs.dropdown', this.fn_dropdownHidden);
        this.m_dropdown_root_node = null;
    }

    fn_bindSearchInput(node) {
        this.m_search_input_node = node;
    }

    fn_dropdownShown() {
        if (this.m_search_input_node !== null && this.m_search_input_node !== undefined)
        {
            this.m_search_input_node.focus();
        }
    }

    fn_dropdownHidden() {
        if (this.state.m_search !== '')
        {
            this.setState({ m_search: '' });
        }
    }

    /** the perceive-config send: 1086 'fire' -> Sync_EventFire to the
     *  perceive namespace owner; journals on the unit's active run. A
     *  cam-scoped perceiver is pinned through the payload's cam so
     *  de_comm resolves perceive_<cam>. */
    fn_perceiveSend(target, event, payload) {
        const p_unit = this.props.p_unit;
        const partyId = p_unit && p_unit.getPartyID ? p_unit.getPartyID() : undefined;
        if (typeof partyId !== 'string' || partyId === '') return;
        const run = (typeof p_unit?.m_Supervisor?.run === 'string')
            ? p_unit.m_Supervisor.run : '';
        const full = (target.cam !== undefined)
            ? { ...payload, cam: target.cam } : payload;
        js_operatorActions.fn_fireEvent(run, event, full, partyId);
        js_eventEmitter.fn_dispatch(js_event.EE_onTrackingAIStatusChanged, p_unit);
    }

    /** DE-0278 — the governor toggle: a thermal-only perceive.configure
     *  (no classes), so the class/stride record is untouched. The state
     *  the toggle shows comes from the unit's live state, so it survives
     *  a page reload. */
    fn_thermalToggle(target, e) {
        if (e && e.preventDefault) e.preventDefault();
        if (target === null || target === undefined || !target.thermal) return;
        this.fn_perceiveSend(target, 'perceive.configure',
            { thermal_enabled: !target.thermal.enabled });
    }

    fn_trackerAIOff() {
        // perceive nothing — the override explicitly selects no classes
        // on every perceiver of the unit
        for (const target of fn_perceiveTargets(this.props.p_unit?.m_Capabilities))
        {
            this.fn_perceiveSend(target, 'perceive.configure', { classes: [] });
        }
    }

    fn_trackerAIOnOff(e) {
        const p_unit = this.props.p_unit;
        // WC-0092: with no live AI module the last status is stale
        if (!fn_hasAiSource(p_unit)) return;
        if (p_unit.m_tracker_ai.m_active === true)
        {
            this.fn_trackerAIOff();
        }
        else
        {
            for (const target of fn_perceiveTargets(p_unit.m_Capabilities))
            {
                const staged = this.state.m_selected_by_ns[target.ns] ?? [];
                if (staged.length > 0)
                {
                    this.fn_perceiveSend(target, 'perceive.configure', { classes: staged });
                }
                else
                {
                    // no staged selection — the unit default (all classes)
                    this.fn_perceiveSend(target, 'perceive.restore', {});
                }
            }
        }
    }

    fn_unSelectAll(e) {
        this.setState({ m_selected_by_ns: {} });
        this.fn_trackerAIOff();
    }

    fn_selectAll(e) {
        const p_unit = this.props.p_unit;
        const next = {};
        for (const target of fn_perceiveTargets(p_unit.m_Capabilities))
        {
            if (target.classes.length === 0) continue;
            next[target.ns] = target.classes;
            if (p_unit.m_tracker_ai.m_active === true)
            {
                this.fn_perceiveSend(target, 'perceive.configure', { classes: target.classes });
            }
        }
        this.setState({ m_selected_by_ns: next });
    }

    fn_handleCheckboxChange(target, event, classLabel) {
        const p_unit = this.props.p_unit;
        const current = this.state.m_selected_by_ns[target.ns] ?? [];
        let newSelectedClasses;

        if (event.target.checked) {
            newSelectedClasses = [...current, classLabel];
        } else {
            newSelectedClasses = current.filter(label => label !== classLabel);
        }

        // Update the selection and then immediately re-configure a live
        // perceiver. An inactive one keeps the staged selection for the
        // next enable.
        this.setState({ m_selected_by_ns: { ...this.state.m_selected_by_ns, [target.ns]: newSelectedClasses } });
        if (p_unit.m_tracker_ai.m_active === true)
        {
            this.fn_perceiveSend(target, 'perceive.configure', { classes: newSelectedClasses });
        }
        js_eventEmitter.fn_dispatch(js_event.EE_onTrackingAIStatusChanged, p_unit);
    }

    render() {
        const { p_unit, title, className, displayMode, t } = this.props;
        const key = this.key;
        const selectedByNs = this.state.m_selected_by_ns;
        const v_search_text = this.state.m_search.trim().toLowerCase();

        if ((js_siteConfig.CONST_FEATURE.DISABLE_TRACKING_AI === false)
               && (!p_unit.m_modules.has_ai_recognition))
        {
            return (
                        <div className="disabled hidden"/>
                    );
        }
        if (p_unit === null || p_unit === undefined) return null;

        // WC-0092: a stopped AI module leaves its last status behind, so the
        // eye is muted while no AI module runs (as the AI Driver chip)
        const aiSource = fn_hasAiSource(p_unit);
        const trackerAiActive = p_unit.m_tracker_ai.m_active;
        const trackerAiDetected = p_unit.m_tracker_ai.m_detected;
        const perceiveTargets = fn_perceiveTargets(p_unit.m_Capabilities);
        // DE-0278 — a governor hold greys the eye and names the reason in
        // the tooltip instead of showing a silent 'enable tracking'
        const thermalHold = perceiveTargets.find(
            (target) => target.thermal !== null && target.thermal.paused === true);

        //CODEBLOCK_START
        const c_items = [];

        let v_follower_class = "bg-secondry";

        let css_Track = '';
        let css_Track_title = title ? title : 'object tracker';
        if (!aiSource)
        {
            css_Track = ' text-muted disabled ';
            css_Track_title += ' unavailable - no AI module runs ';
        }
        else if (thermalHold !== undefined)
        {
            css_Track = ' txt-theme-aware ';
            css_Track_title += ' ' + t('thermalHold') + ' ('
                + fn_thermalLevelName(thermalHold.thermal.level) + ')';
        }
        else if (trackerAiActive === true)
        {
            if (trackerAiDetected)
            {
                css_Track = ' text-danger ';
                css_Track_title += ' disable tracking ';
            }
            else
            {
                css_Track = ' text-warning ';
                css_Track_title += ' disable tracking ';
            }

        }
        else
        {
            css_Track = ' txt-theme-aware ';
            css_Track_title += ' enable tracking ';
        }


        // one class list per perceive member of the unit (MP-0269): a group
        // header names the perceiver (its cam_id, else the namespace) and a
        // checkbox change configures that member only
        let v_visible_class_count = 0;
        let v_total_class_count = 0;
        for (const target of perceiveTargets) {
            const selectedClasses = selectedByNs[target.ns] ?? [];
            const v_label = target.cam ?? target.ns;
            const visibleClasses = v_search_text === ''
                ? target.classes
                : target.classes.filter((classLabel) => classLabel.toLowerCase().includes(v_search_text));
            v_total_class_count += target.classes.length;
            v_visible_class_count += visibleClasses.length;
            if (visibleClasses.length === 0 && target.thermal === null) continue;
            if (perceiveTargets.length > 1)
            {
                c_items.push(
                            <h6 key={'hdr-' + target.ns + key} className="dropdown-header">{v_label}</h6>
                        );
            }
            for (const v_unit of visibleClasses) {
                c_items.push(
                            <div key={target.ns + '-' + v_unit + key} className="dropdown-item">
                                <div className="form-check">
                                    <input
                                        className="form-check-input"
                                        type="checkbox"
                                        value={v_unit}
                                        id={`checkbox-${target.ns}-${v_unit}`}
                                        checked={selectedClasses.includes(v_unit)}
                                        onChange={(e) => this.fn_handleCheckboxChange(target, e, v_unit)}
                                    />
                                    <label className="form-check-label" htmlFor={`checkbox-${target.ns}-${v_unit}`}>
                                        {v_unit}
                                    </label>
                                </div>
                            </div>
                        );
                }
            // DE-0278 — the governor toggle rides the same 1061 fire as a
            // class change; a thermal-only configure touches no classes
            if (target.thermal !== null)
            {
                c_items.push(
                            <a key={'thg-' + target.ns + key}
                                id={`thg-${target.ns}`}
                                className="dropdown-item"
                                href="#"
                                onClick={(e) => this.fn_thermalToggle(target, e)}>
                                {t('thermalGovernor')}: {target.thermal.enabled ? 'on' : 'off'}
                                {target.thermal.paused
                                    ? ' — ' + t('thermalHold')
                                        + ' (' + fn_thermalLevelName(target.thermal.level) + ')'
                                    : ''}
                            </a>
                        );
            }
            }

        const c_dropdown_menu = (
            <div
                key={'aiq_121' + key}
                className="dropdown-menu"
                aria-labelledby={"btnGroupDrop2"+ key}
                style={{ maxHeight: '200px', overflowY: 'auto' }}
            >
                <div className="px-2 py-1" onClick={(e) => e.stopPropagation()}>
                    <input
                        id={'ai-class-search' + key}
                        type="text"
                        className="form-control form-control-sm"
                        style={{ minWidth: '180px' }}
                        placeholder={t('searchClasses')}
                        aria-label={t('searchClasses')}
                        autoComplete="off"
                        value={this.state.m_search}
                        onChange={(e) => this.setState({ m_search: e.target.value })}
                        ref={this.fn_bindSearchInput}
                    />
                </div>
                <div className="dropdown-divider"></div>
                <a className="dropdown-item " href="#" onClick={(e) => this.fn_unSelectAll(e)}>{t('unselectAll')}</a>
                <a className="dropdown-item " href="#" onClick={(e) => this.fn_selectAll(e)}>{t('selectAll')}</a>
                {(v_search_text !== '' && v_total_class_count > 0 && v_visible_class_count === 0)
                    ? <div className="dropdown-item-text text-muted small">{t('noMatchingClasses')}</div>
                    : null}
                {c_items}
            </div>
        );

        if (displayMode === 'video_bar') {
            return (
                <span id={'aiq_1' + key} key={'aiq_1' + key} className={"dropdown d-inline-flex align-items-center " + className} ref={this.fn_bindDropdownRoot}>
                    <i
                        className={"bi bi-eye-fill css_large_icon " + (aiSource ? "cursor_hand " : "") + css_Track}
                        title={css_Track_title}
                        aria-disabled={aiSource ? undefined : 'true'}
                        onClick={aiSource ? (e) => this.fn_trackerAIOnOff(e) : undefined}></i>
                    <i
                        id={"btnGroupDrop2"+ key}
                        className="bi bi-caret-down-fill css_large_icon cursor_hand txt-theme-aware ms-1"
                        title="select AI classes"
                        data-bs-toggle="dropdown" data-bs-popper-config='{"strategy":"fixed"}' aria-haspopup="true" aria-expanded="false"></i>
                    {c_dropdown_menu}
                </span>
            );
        }

        return (
                <div id={'aiq_1' + key} key={'aiq_1' + key} className={"btn-group flgtctrlbtn_icon_w " + className} role="group" aria-label="Button group with nested dropdown" ref={this.fn_bindDropdownRoot}>
                    <button
                        type="button"
                        className={"btn btn-sm  bi bi-eye-fill " + css_Track}
                        title={css_Track_title}
                        aria-disabled={aiSource ? undefined : 'true'}
                        onClick={aiSource ? (e) => this.fn_trackerAIOnOff(e) : undefined}></button>
                    <div key={'aiq_12' + key} className="btn-group" role="group">
                        <button
                            id={"btnGroupDrop2"+ key}
                            type="button"
                            className={"btn  btn-sm dropdown-toggle " + v_follower_class}
                            data-bs-toggle="dropdown" data-bs-popper-config='{"strategy":"fixed"}' aria-haspopup="true" aria-expanded="false"></button>
                        {c_dropdown_menu}
                    </div>
                </div>
        );


    }
}

export default withTranslation('trackerAIList')(ClssCtrlObjectTrackerAIList);
