import React, { useState, useCallback } from 'react';
import { withTranslation } from 'react-i18next';

import * as js_siteConfig from '../../js/config/js_siteConfig.js'
import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import { js_eventEmitter } from '../../js/events/js_eventEmitter'
import { js_operatorActions } from '../../js/fleet/js_operatorActions.js'
import { useUnitField } from '../../js/hooks/useUnitField.js'


/**
 * props:
 * p_unit
 *
 * events:
 * onMakeSwarm
 * onRequestToFollow
 *
 * Migrated from the class + shouldComponentUpdate(m_update counter) +
 * manual fn_subscribe/fn_unsubscribe pattern to useUnitField, which
 * re-renders only when the specific tracker-AI fields change — not on
 * every coarse EE_onTrackingAIStatusChanged for unrelated units/fields.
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
 * Local UI state (m_selectedUnits) stays as ordinary useState — it is
 * genuinely local to this component and is not shared unit telemetry.
 */

/** which perceive member this panel addresses and the class list it can
 *  track. The namespace is cam-scoped (MP-0214): 'perceive' or
 *  'perceive_<cam>'. Bare 'perceive' wins; otherwise the sole member;
 *  several members without a pin keep the first (sorted). For a
 *  'perceive_<cam>' member the namespace suffix goes into the fire
 *  payload's cam pin so de_comm routes to the right perceiver; a bare
 *  'perceive' stays unpinned so it can never misroute to another
 *  module's 'perceive_<cam>'.
 *  Labels are sent to the module as names, but the list still follows
 *  the module's class_names order so what the operator sees matches
 *  what the backend can run: the member's live state classes win when
 *  present; its advert's declared classes[] is the fallback before live
 *  state arrives. Never union the two — if they ever diverge (e.g.
 *  backend hot-swap) a union shows labels the module no longer serves. */
function fn_perceiveTarget(caps) {
    const pick = (list) =>
        Array.isArray(list) ? list.filter((c) => typeof c === 'string') : undefined;
    if (caps === null || caps === undefined) return { classes: [] };
    const isMember = (n) => n === 'perceive' || n.startsWith('perceive_');
    const members = new Set(
        Object.keys(caps.caps ?? {}).filter(isMember)
            .concat(Object.keys(caps.state ?? {}).filter(isMember)));
    const sorted = [...members].sort();
    const ns = sorted.includes('perceive') ? 'perceive' : sorted[0];
    if (ns === undefined) return { classes: [] };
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
    return {
        ns,
        classes,
        ...(cam_scoped && typeof cam_id === 'string' && cam_id !== '' ? { cam: cam_id } : {}),
    };
}

function ClssCtrlObjectTrackerAIList({ p_unit, title, className, t }) {
    const partyId = p_unit && p_unit.getPartyID ? p_unit.getPartyID() : undefined;
    const trackerAiActive = useUnitField(partyId, 'm_tracker_ai.m_active');
    const trackerAiDetected = useUnitField(partyId, 'm_tracker_ai.m_detected');
    const capabilities = useUnitField(partyId, 'm_Capabilities');

    // Local UI state: which class labels are selected.
    const [selectedClasses, setSelectedClasses] = useState([]);

    const key = useState(() => Math.random().toString())[0];

    const perceiveTarget = fn_perceiveTarget(capabilities);
    const classList = perceiveTarget.classes;
    const perceiveCam = perceiveTarget.cam;
    const perceiveNs = perceiveTarget.ns;   // undefined: no perceive member to address

    /** the perceive-config send: 1086 'fire' -> Sync_EventFire to the
     *  perceive namespace owner; journals on the unit's active run. A
     *  cam-scoped perceiver is pinned through the payload's cam so
     *  de_comm resolves perceive_<cam>. */
    const fnl_perceiveSend = useCallback((event, payload) => {
        if (typeof partyId !== 'string' || partyId === '') return;
        if (perceiveNs === undefined) return;
        const run = (typeof p_unit?.m_Supervisor?.run === 'string')
            ? p_unit.m_Supervisor.run : '';
        const full = (perceiveCam !== undefined)
            ? { ...payload, cam: perceiveCam } : payload;
        js_operatorActions.fn_fireEvent(run, event, full, partyId);
        js_eventEmitter.fn_dispatch(js_event.EE_onTrackingAIStatusChanged, p_unit);
    }, [partyId, p_unit, perceiveCam, perceiveNs]);

    const fnl_trackerAIOff = useCallback(() => {
        // perceive nothing — the override explicitly selects no classes
        fnl_perceiveSend('perceive.configure', { classes: [] });
    }, [fnl_perceiveSend]);

    const fnl_trackerAIOnOff = useCallback((e) => {
        if (p_unit.m_tracker_ai.m_active === true)
        {
            fnl_trackerAIOff();
        }
        else if (selectedClasses.length > 0)
        {
            fnl_perceiveSend('perceive.configure', { classes: selectedClasses });
        }
        else
        {
            // no staged selection — the unit default (all classes)
            fnl_perceiveSend('perceive.restore', {});
        }
    }, [p_unit, selectedClasses, fnl_trackerAIOff, fnl_perceiveSend]);

    const fnl_unSelectAll = useCallback((e) => {
        setSelectedClasses([]);
        fnl_trackerAIOff();
    }, [fnl_trackerAIOff]);

    const fnl_selectAll = useCallback((e) => {
        if (classList.length === 0) return; // nothing to select
        setSelectedClasses(classList);
        if (trackerAiActive === true)
        {
            fnl_perceiveSend('perceive.configure', { classes: classList });
        }
    }, [classList, trackerAiActive, fnl_perceiveSend]);

    const fnl_handleCheckboxChange = useCallback((event, classLabel) => {
        let newSelectedClasses;

        if (event.target.checked) {
            newSelectedClasses = [...selectedClasses, classLabel];
        } else {
            newSelectedClasses = selectedClasses.filter(label => label !== classLabel);
        }

        // Update the selection and then immediately re-configure a live
        // perceiver. An inactive one keeps the staged selection for the
        // next enable.
        setSelectedClasses(newSelectedClasses);
        if (p_unit.m_tracker_ai.m_active === true)
        {
            fnl_perceiveSend('perceive.configure', { classes: newSelectedClasses });
        }
        js_eventEmitter.fn_dispatch(js_event.EE_onTrackingAIStatusChanged, p_unit);
    }, [p_unit, selectedClasses, fnl_perceiveSend]);


    if ((js_siteConfig.CONST_FEATURE.DISABLE_TRACKING_AI === false)
           && (!p_unit.m_modules.has_ai_recognition))
    {
        return (
                    <div className="disabled hidden"/>
                );
    }
    if (p_unit === null || p_unit === undefined) return;

    //CODEBLOCK_START
    const v_units = classList;
    const len = v_units.length;
    const c_items = [];

    let v_follower_class = "bg-secondry";

    let css_Track = '';
    let css_Track_title = title ? title : 'object tracker';
    if (trackerAiActive === true)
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


    for (let i = 0; i < len; ++i) {
        const v_unit = v_units[i];
        c_items.push(
                    <div key={v_unit + key} className="dropdown-item">
                        <div className="form-check">
                            <input
                                className="form-check-input"
                                type="checkbox"
                                value={v_unit}
                                id={`checkbox-${v_unit}`}
                                checked={selectedClasses.includes(v_unit)}
                                onChange={(e) => fnl_handleCheckboxChange(e, v_unit)}
                            />
                            <label className="form-check-label" htmlFor={`checkbox-${v_unit}`}>
                                {v_unit}
                            </label>
                        </div>
                    </div>
                );
        }

        return (
                <div id={'aiq_1' + key} key={'aiq_1' + key} className={"btn-group flgtctrlbtn_icon_w " + className} role="group" aria-label="Button group with nested dropdown">
                    <button
                        type="button"
                        className={"btn btn-sm  bi bi-eye-fill " + css_Track}
                        title={css_Track_title}
                        onClick={(e) => fnl_trackerAIOnOff(e)}></button>
                    <div key={'aiq_12' + key} className="btn-group" role="group">
                        <button
                            id={"btnGroupDrop2"+ key}
                            type="button"
                            className={"btn  btn-sm dropdown-toggle " + v_follower_class}
                            data-bs-toggle="dropdown" aria-haspopup="true" aria-expanded="false"></button>
                        <div
                            key={'aiq_121' + key}
                            className="dropdown-menu"
                            aria-labelledby={"btnGroupDrop2"+ key}
                            style={{ maxHeight: '200px', overflowY: 'auto' }}
                        >
                            <a className="dropdown-item " href="#" onClick={(e) => fnl_unSelectAll(e)}>{t('unselectAll')}</a>
                            <a className="dropdown-item " href="#" onClick={(e) => fnl_selectAll(e)}>{t('selectAll')}</a>
                            {c_items}

                        </div>
                    </div>
                </div>
        );


}

export default withTranslation('trackerAIList')(ClssCtrlObjectTrackerAIList);
