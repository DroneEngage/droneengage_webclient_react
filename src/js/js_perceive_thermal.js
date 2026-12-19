import { js_eventEmitter } from './events/js_eventEmitter';
import { EVENTS as js_event } from './events/js_eventList.js';
import { js_operatorActions } from './fleet/js_operatorActions.js';

// DE-0278 — the thermal governor's live state (published by de_perceive
// AN-0202). Present only when the module reports thermal_enabled: an older
// module shows no governor control. enabled/paused drive the hold tooltip
// and the toggle; level is the device thermal status on the AThermal 0-6
// scale. thermal_pause_from is present only on modules with GL-0495.
export function fn_readPerceiveThermal(live_state) {
    if (live_state === null || live_state === undefined) return null;
    if (live_state.thermal_enabled === undefined) return null;

    const thermal = {
        enabled: live_state.thermal_enabled === true,
        paused: live_state.thermal_paused === true,
        level: (typeof live_state.thermal_status === 'number')
            ? live_state.thermal_status : -1,
    };
    if (typeof live_state.thermal_pause_from === 'number') {
        thermal.pause_from = live_state.thermal_pause_from;
    }
    return thermal;
}

/** the perceive members these controls use — one entry per cam-scoped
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
        const active_classes = pick(caps.state?.[ns]?.active_classes);
        const detecting = (typeof caps.state?.[ns]?.detecting === 'boolean')
            ? caps.state[ns].detecting : undefined;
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
        const thermal = fn_readPerceiveThermal(caps.state?.[ns]);
        targets.push({
            ns,
            classes,
            active_classes,
            detecting,
            ...(cam_scoped && typeof cam_id === 'string' && cam_id !== '' ? { cam: cam_id } : {}),
            thermal,
        });
    }
    return targets;
}

/** The class selection the operator sees. active_classes is the unit's
 *  saved filter; an empty filter means every advertised class on the
 *  perceive wire contract. Older modules that do not publish the filter
 *  yet also show the full class list. */
export function fn_perceiveEffectiveClasses(target) {
    if (target === null || target === undefined) return [];
    const active = Array.isArray(target.active_classes)
        ? target.active_classes.filter((c) => typeof c === 'string')
        : undefined;
    if (active !== undefined && active.length > 0) return active;
    return Array.isArray(target.classes) ? target.classes : [];
}

/** The unit-owned detecting state. Capability state wins because it is the
 *  saved de_perceive state; the legacy AI-recognition status is only the
 *  fallback for a module that does not publish it yet. */
export function fn_perceiveDetectionState(caps, fallback_active = false) {
    const targets = fn_perceiveTargets(caps);
    const reported = targets.filter((target) => typeof target.detecting === 'boolean');
    if (reported.length === 0) {
        return { active: fallback_active === true, reported: false, targets };
    }
    return {
        active: reported.some((target) => target.detecting === true),
        reported: true,
        targets,
    };
}

/** Send one detecting-only configure to every perceive target. The class
 *  list deliberately stays out of the payload so the unit keeps its saved
 *  selection. Returns the number of sends attempted. */
export function fn_perceiveSendDetecting(p_unit, targets, detecting) {
    let count = 0;
    for (const target of targets ?? []) {
        fn_perceiveSend(p_unit, target, 'perceive.configure', { detecting });
        count += 1;
    }
    return count;
}

/** The visual_tracker capability state entries of one unit. The bare
 *  namespace sorts before cam-scoped namespaces; the first entry is the
 *  unit-level tracker on the common one-tracker unit. */
export function fn_visualTrackerStates(caps) {
    if (caps === null || caps === undefined) return [];
    const isMember = (n) => n === 'visual_tracker' || n.startsWith('visual_tracker_');
    const members = new Set(
        Object.keys(caps.caps ?? {}).filter(isMember)
            .concat(Object.keys(caps.state ?? {}).filter(isMember)));
    const states = [];
    for (const ns of [...members].sort()) {
        const live = caps.state?.[ns] ?? {};
        states.push({
            ns,
            cam_id: typeof live.cam_id === 'string' ? live.cam_id : undefined,
            tracking: typeof live.tracking === 'string' ? live.tracking : undefined,
            ai: typeof live.ai === 'string' ? live.ai : undefined,
            ai_priority: typeof live.ai_priority === 'boolean' ? live.ai_priority : undefined,
            lock: typeof live.lock === 'string' ? live.lock : undefined,
        });
    }
    return states;
}

export function fn_primaryVisualTrackerState(caps) {
    const states = fn_visualTrackerStates(caps);
    return states.find((state) => typeof state.ai_priority === 'boolean')
        ?? states[0]
        ?? null;
}
export function fn_primaryThermalTarget(caps) {
    const targets = fn_perceiveTargets(caps)
        .filter((target) => target.thermal !== null && target.thermal !== undefined);
    if (targets.length === 0) return null;
    return targets.reduce((best, target) => {
        if (target.thermal.paused === true && best.thermal.paused !== true) return target;
        if (target.thermal.paused === best.thermal.paused
                && target.thermal.level > best.thermal.level) return target;
        return best;
    }, targets[0]);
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

export function fn_perceiveSend(p_unit, target, event, payload) {
    const party_id = p_unit && p_unit.getPartyID ? p_unit.getPartyID() : undefined;
    if (typeof party_id !== 'string' || party_id === '') return false;
    if (target === null || target === undefined) return false;
    const run = (typeof p_unit?.m_Supervisor?.run === 'string')
        ? p_unit.m_Supervisor.run : '';
    const full = (target.cam !== undefined)
        ? { ...payload, cam: target.cam } : payload;
    const result = js_operatorActions.fn_fireEvent(run, event, full, party_id);
    js_eventEmitter.fn_dispatch(js_event.EE_onTrackingAIStatusChanged, p_unit);
    return result;
}

export function fn_thermalToggle(p_unit, target, e) {
    if (e && e.preventDefault) e.preventDefault();
    if (target === null || target === undefined || !target.thermal) return false;
    return fn_perceiveSend(p_unit, target, 'perceive.configure',
        { thermal_enabled: !target.thermal.enabled });
}

export function fn_thermalPauseFrom(p_unit, target, pause_from, e) {
    if (e && e.preventDefault) e.preventDefault();
    if (target === null || target === undefined || !target.thermal) return false;
    return fn_perceiveSend(p_unit, target, 'perceive.configure',
        { thermal_pause_from: pause_from });
}
