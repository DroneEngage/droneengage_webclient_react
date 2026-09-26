/* ********************************************************************************
*   DE plan upload tracker.
*
*   After API_uploadDEMission sends a plan with "plan_hash", each drone-side
*   applier (de_mavlink -> "fcb", de_comm -> "comm") echoes the hash inside a
*   TYPE_AndruavMessage_Error report ("ph"/"pm"), reduced to
*   EE_unitDEPlanApplied.
*
*   This module compares the echoed hash with the hash last uploaded from
*   this GCS session and warns on mismatch or missing confirmation.
*   Capability detection: the 15 s "not confirmed" warning fires only for
*   sources that have reported a hash at least once for that unit this
*   session - old firmware stays silent.
*********************************************************************************** */

import {js_eventEmitter} from '../events/js_eventEmitter.js';
import {EVENTS as js_event} from '../events/js_eventList.js' ;
import {fn_unitError} from '../events/eventPayloads.js';

const CONFIRM_TIMEOUT_MS = 15000;
const PLAN_SOURCES = ['fcb', 'comm'];

// partyID -> {
//   lastUploadHash,                                   // hash of the most recent upload (kept after confirm)
//   expected:   { hash, timer } | null,               // pending expectation
//   confirmed:  { fcb, comm },                        // sources that reported for `expected`
//   seenSources:{ fcb, comm },                        // capability: source ever reported for this unit
// }
const c_planStateByUnit = new Map();

const fn_unitLabel = function (p_unit) {
    return (p_unit && p_unit.m_unitName) ? p_unit.m_unitName : (p_unit ? p_unit.getPartyID() : '?');
};

const fn_getEntry = function (p_partyID) {
    let entry = c_planStateByUnit.get(p_partyID);
    if (entry === undefined) {
        entry = {
            lastUploadHash: null,
            expected: null,
            confirmed: { fcb: false, comm: false },
            seenSources: { fcb: false, comm: false },
        };
        c_planStateByUnit.set(p_partyID, entry);
    }
    return entry;
};

const fn_warn = function (p_unit, p_text) {
    js_eventEmitter.fn_dispatch(js_event.EE_andruavUnitError,
        fn_unitError(p_unit, { notification_Type: 4, Description: p_text }));
};

const fn_onConfirmTimeout = function (p_partyID, p_unit) {
    const entry = c_planStateByUnit.get(p_partyID);
    if (entry === undefined || entry.expected === null) return;

    for (const source of PLAN_SOURCES) {
        if (entry.confirmed[source] === true) continue;
        if (entry.seenSources[source] === true) {
            fn_warn(p_unit, fn_unitLabel(p_unit) + ': plan not confirmed by ' + source);
        } else {
            // source never reported a hash for this unit: old firmware - stay silent
            console.log('plan tracker: ' + p_partyID + ' no hash reports from ' + source + ' (old firmware?)');
        }
    }

    entry.expected = null;
};

/**
 * Called by API_uploadDEMission right before the plan is sent.
 * @param {object} p_unit andruav unit
 * @param {string} p_hash plan_hash stamped on the plan
 */
export function fn_expectPlan(p_unit, p_hash) {
    if (p_unit === null || p_unit === undefined) return;
    const partyID = p_unit.getPartyID();
    const entry = fn_getEntry(partyID);

    entry.lastUploadHash = p_hash;
    if (entry.expected !== null && entry.expected.timer !== null) {
        clearTimeout(entry.expected.timer);
    }
    entry.expected = {
        hash: p_hash,
        timer: setTimeout(() => fn_onConfirmTimeout(partyID, p_unit), CONFIRM_TIMEOUT_MS),
    };
    entry.confirmed = { fcb: false, comm: false };
}

const fn_onPlanApplied = function (_me, p_data) {
    if (p_data === null || p_data === undefined) return;
    const unit = p_data.unit;
    const hash = p_data.hash;
    const source = p_data.source;
    if (unit === null || unit === undefined || typeof hash !== 'string') return;

    const partyID = unit.getPartyID();
    const entry = fn_getEntry(partyID);

    if (PLAN_SOURCES.includes(source)) {
        entry.seenSources[source] = true;
    }

    if (entry.expected !== null) {
        // a report while an upload confirmation is pending
        if (PLAN_SOURCES.includes(source)) {
            entry.confirmed[source] = true;
        }

        if (hash !== entry.expected.hash) {
            fn_warn(unit, fn_unitLabel(unit) + ': ' + source + ' applied a different plan (' + hash + ' \u2260 ' + entry.expected.hash + ')');
        } else if (entry.confirmed.fcb === true && entry.confirmed.comm === true) {
            console.info('plan ' + hash + ' confirmed by fcb, comm (' + fn_unitLabel(unit) + ')');
            clearTimeout(entry.expected.timer);
            entry.expected = null;
        }
        return;
    }

    // unsolicited report (e.g. de_comm boot report on reconnect): compare with
    // the last hash this session uploaded to that unit
    if (entry.lastUploadHash !== null) {
        if (hash !== entry.lastUploadHash) {
            fn_warn(unit, fn_unitLabel(unit) + ': ' + source + ' is running a different plan than last uploaded');
        }
    } else {
        console.log('plan tracker: ' + fn_unitLabel(unit) + ' ' + source + ' applied plan ' + hash + ' (no upload this session)');
    }
};

let c_initialized = false;
export function fn_initPlanUploadTracker() {
    if (c_initialized === true) return;
    c_initialized = true;

    js_eventEmitter.fn_subscribe(js_event.EE_unitDEPlanApplied, {}, fn_onPlanApplied);
}
