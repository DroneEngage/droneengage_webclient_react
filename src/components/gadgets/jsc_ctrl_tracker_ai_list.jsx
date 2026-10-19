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
        targets.push({
            ns,
            classes,
            ...(cam_scoped && typeof cam_id === 'string' && cam_id !== '' ? { cam: cam_id } : {}),
        });
    }
    return targets;
}

function ClssCtrlObjectTrackerAIList({ p_unit, title, className, t }) {
    const partyId = p_unit && p_unit.getPartyID ? p_unit.getPartyID() : undefined;
    const trackerAiActive = useUnitField(partyId, 'm_tracker_ai.m_active');
    const trackerAiDetected = useUnitField(partyId, 'm_tracker_ai.m_detected');
    const capabilities = useUnitField(partyId, 'm_Capabilities');

    // Local UI state: which class labels are selected, per perceive
    // member namespace (each perceiver owns its own selection).
    const [selectedByNs, setSelectedByNs] = useState({});

    const key = useState(() => Math.random().toString())[0];

    const perceiveTargets = fn_perceiveTargets(capabilities);

    /** the perceive-config send: 1086 'fire' -> Sync_EventFire to the
     *  perceive namespace owner; journals on the unit's active run. A
     *  cam-scoped perceiver is pinned through the payload's cam so
     *  de_comm resolves perceive_<cam>. */
    const fnl_perceiveSend = useCallback((target, event, payload) => {
        if (typeof partyId !== 'string' || partyId === '') return;
        const run = (typeof p_unit?.m_Supervisor?.run === 'string')
            ? p_unit.m_Supervisor.run : '';
        const full = (target.cam !== undefined)
            ? { ...payload, cam: target.cam } : payload;
        js_operatorActions.fn_fireEvent(run, event, full, partyId);
        js_eventEmitter.fn_dispatch(js_event.EE_onTrackingAIStatusChanged, p_unit);
    }, [partyId, p_unit]);

    const fnl_trackerAIOff = useCallback(() => {
        // perceive nothing — the override explicitly selects no classes
        // on every perceiver of the unit
        for (const target of perceiveTargets)
        {
            fnl_perceiveSend(target, 'perceive.configure', { classes: [] });
        }
    }, [perceiveTargets, fnl_perceiveSend]);

    const fnl_trackerAIOnOff = useCallback((e) => {
        if (p_unit.m_tracker_ai.m_active === true)
        {
            fnl_trackerAIOff();
        }
        else
        {
            for (const target of perceiveTargets)
            {
                const staged = selectedByNs[target.ns] ?? [];
                if (staged.length > 0)
                {
                    fnl_perceiveSend(target, 'perceive.configure', { classes: staged });
                }
                else
                {
                    // no staged selection — the unit default (all classes)
                    fnl_perceiveSend(target, 'perceive.restore', {});
                }
            }
        }
    }, [p_unit, perceiveTargets, selectedByNs, fnl_trackerAIOff, fnl_perceiveSend]);

    const fnl_unSelectAll = useCallback((e) => {
        setSelectedByNs({});
        fnl_trackerAIOff();
    }, [fnl_trackerAIOff]);

    const fnl_selectAll = useCallback((e) => {
        const next = {};
        for (const target of perceiveTargets)
        {
            if (target.classes.length === 0) continue;
            next[target.ns] = target.classes;
            if (trackerAiActive === true)
            {
                fnl_perceiveSend(target, 'perceive.configure', { classes: target.classes });
            }
        }
        setSelectedByNs(next);
    }, [perceiveTargets, trackerAiActive, fnl_perceiveSend]);

    const fnl_handleCheckboxChange = useCallback((target, event, classLabel) => {
        const current = selectedByNs[target.ns] ?? [];
        let newSelectedClasses;

        if (event.target.checked) {
            newSelectedClasses = [...current, classLabel];
        } else {
            newSelectedClasses = current.filter(label => label !== classLabel);
        }

        // Update the selection and then immediately re-configure a live
        // perceiver. An inactive one keeps the staged selection for the
        // next enable.
        setSelectedByNs({ ...selectedByNs, [target.ns]: newSelectedClasses });
        if (p_unit.m_tracker_ai.m_active === true)
        {
            fnl_perceiveSend(target, 'perceive.configure', { classes: newSelectedClasses });
        }
        js_eventEmitter.fn_dispatch(js_event.EE_onTrackingAIStatusChanged, p_unit);
    }, [p_unit, selectedByNs, fnl_perceiveSend]);


    if ((js_siteConfig.CONST_FEATURE.DISABLE_TRACKING_AI === false)
           && (!p_unit.m_modules.has_ai_recognition))
    {
        return (
                    <div className="disabled hidden"/>
                );
    }
    if (p_unit === null || p_unit === undefined) return;

    //CODEBLOCK_START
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


    // one class list per perceive member of the unit (MP-0269): a group
    // header names the perceiver (its cam_id, else the namespace) and a
    // checkbox change configures that member only
    for (const target of perceiveTargets) {
        const selectedClasses = selectedByNs[target.ns] ?? [];
        const v_label = target.cam ?? target.ns;
        if (perceiveTargets.length > 1)
        {
            c_items.push(
                        <h6 key={'hdr-' + target.ns + key} className="dropdown-header">{v_label}</h6>
                    );
        }
        for (const v_unit of target.classes) {
            c_items.push(
                        <div key={target.ns + '-' + v_unit + key} className="dropdown-item">
                            <div className="form-check">
                                <input
                                    className="form-check-input"
                                    type="checkbox"
                                    value={v_unit}
                                    id={`checkbox-${target.ns}-${v_unit}`}
                                    checked={selectedClasses.includes(v_unit)}
                                    onChange={(e) => fnl_handleCheckboxChange(target, e, v_unit)}
                                />
                                <label className="form-check-label" htmlFor={`checkbox-${target.ns}-${v_unit}`}>
                                    {v_unit}
                                </label>
                            </div>
                        </div>
                    );
            }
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
