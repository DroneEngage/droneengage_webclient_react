/**
 * TASK-P6-04 — cloud persistence for user-saved de.template/1
 * documents. Templates live in the same account-scoped mission store as
 * operations (kind 'de_operation', unitId '_general_'); they are
 * distinguished by `meta.template === true` and carry
 * {tkind, title, tags, needs, ver} in meta so the metadata-only listing
 * ({list:true}, capped at 200 rows) can filter client-side without a
 * server change.
 *
 * Requests correlate by rq exactly like the cloud mission dialog: every
 * call generates a token, the matching EE_Mission_Loaded /
 * EE_Mission_Saved reply carries it back.
 *
 * This module only talks to the facade — callers own the event wiring.
 */

import * as js_session from '../state/session.js';
import { fn_parseFleet } from '../core/mission/fleet/fleet';

const C_UNIT = '_general_';
const C_KIND = 'de_operation';

function fn_rq() {
    return 'rq' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * Metadata-only listing of every de_operation row for the account —
 * callers keep the rows with meta.template === true. Returns the rq,
 * or null when the session has no facade (offline/test).
 */
export function fn_listTemplates() {
    const c_facade = js_session.fn_getAndruavFacade?.();
    if (c_facade === null || c_facade === undefined
        || typeof c_facade.API_listMissions !== 'function') return null;
    const c_rq = fn_rq();
    c_facade.API_listMissions({ unitId: C_UNIT, kind: C_KIND, rq: c_rq });
    return c_rq;
}

/** load one template row's full document. Returns the rq (null offline). */
export function fn_loadTemplate(p_missionId) {
    const c_facade = js_session.fn_getAndruavFacade?.();
    if (c_facade === null || c_facade === undefined
        || typeof c_facade.API_loadMission !== 'function') return null;
    const c_rq = fn_rq();
    c_facade.API_loadMission(C_UNIT, p_missionId, { rq: c_rq });
    return c_rq;
}

/**
 * Save a template document. `p_missionId` of an existing row keeps the
 * id and bumps the server version (update semantics); null creates a
 * new row. `p_meta` carries the template fields — see fn_templateMeta.
 * Returns the rq (null offline).
 */
export function fn_saveTemplate(p_missionId, p_name, p_doc, p_meta) {
    const c_facade = js_session.fn_getAndruavFacade?.();
    if (c_facade === null || c_facade === undefined
        || typeof c_facade.API_saveMission !== 'function') return null;
    const c_rq = fn_rq();
    c_facade.API_saveMission(
        C_UNIT, p_missionId, p_name, p_doc,
        { kind: C_KIND, meta: p_meta, rq: c_rq });
    return c_rq;
}

/**
 * The meta block stored beside a template row — the listing filter key
 * (template:true), the card fields (title/tags/needs) and the document
 * version (ver, bumped on overwrite).
 */
export function fn_templateMeta(p_tpl, p_ver) {
    const c_meta = {
        template: true,
        tkind: p_tpl.kind,
        template_id: p_tpl.id,
        title: p_tpl.title,
        tags: [...(p_tpl.tags ?? [])],
        needs: [...(p_tpl.needs ?? [])],
        ver: p_ver,
    };
    if (p_tpl.vehicle !== undefined) c_meta.vehicle = p_tpl.vehicle;
    if (p_tpl.role !== undefined) c_meta.role = p_tpl.role;
    return c_meta;
}

/** a listing row that stores a user template. */
export function fn_isTemplateRow(p_row) {
    return p_row !== null && p_row !== undefined
        && p_row.meta !== null && p_row.meta !== undefined
        && p_row.meta.template === true;
}

/** extract a {rq}-matched single-row payload into {missionId, doc}. */
export function fn_rowPayload(p_payload, p_rq) {
    if (p_payload === null || p_payload === undefined) return null;
    if (typeof p_payload === 'string') {
        // the comm server's bare-text failures carry no rq to match
        return p_payload.startsWith('Error') ? { error: p_payload } : null;
    }
    if (p_payload.rq !== p_rq) return null;
    if (p_payload.list === true) return null;
    const c_s = p_payload.s;
    if (typeof c_s === 'string' && c_s.startsWith('ERROR')) {
        return { error: c_s.slice(5).replace(/^:/, '') };
    }
    const m = p_payload.mission;
    if (m === null || m === undefined || typeof m !== 'object') {
        // a matched reply carrying no row — 'not archived', not noise
        return { missionId: p_payload.missionId ?? null, doc: null };
    }
    return {
        missionId: m.missionId || m.id,
        name: m.name,
        doc: m.data,
        meta: m.meta,
    };
}

/** extract a {rq}-matched listing payload into row[]. */
export function fn_listPayload(p_payload, p_rq) {
    if (p_payload === null || p_payload === undefined) return null;
    if (p_payload.rq != null && p_payload.rq !== p_rq) return null;
    const c_s = p_payload.s;
    if (typeof c_s === 'string' && c_s.startsWith('ERROR')) {
        return { error: c_s.slice(5).replace(/^:/, '') };
    }
    if (p_payload.list === true) {
        return { rows: (p_payload.missions || []).filter(fn_isTemplateRow) };
    }
    return null;
}

/**
 * The event declarations a mission references — trigger.event,
 * gate.event / all_of[].event / any_of[].event, emit steps,
 * branch.if_event, step action `on:` events — filtered against the
 * operation's `events` map so a saved template carries only the
 * declarations it needs (existing op declarations win on insert).
 */
export function fn_missionEventDecls(p_mission, p_events) {
    const c_out = {};
    if (p_mission === null || typeof p_mission !== 'object') return c_out;
    const c_decl = (p_events !== null && typeof p_events === 'object') ? p_events : {};
    const c_names = new Set();
    const c_take = (n) => {
        if (typeof n === 'string' && n !== '' && n.indexOf('.') > 0
            && !n.startsWith('sys.') && !n.startsWith('op.')) c_names.add(n);
    };
    const c_trig = p_mission.trigger;
    if (typeof c_trig === 'string') c_take(c_trig);
    else if (c_trig !== null && typeof c_trig === 'object') c_take(c_trig.event);
    const walk = (v) => {
        if (Array.isArray(v)) { for (const x of v) walk(x); return; }
        if (v === null || typeof v !== 'object') return;
        if (typeof v.emit === 'string') c_take(v.emit);
        if (v.gate !== null && typeof v.gate === 'object') {
            c_take(v.gate.event);
            for (const k of ['all_of', 'any_of']) {
                if (Array.isArray(v.gate[k])) {
                    for (const c of v.gate[k]) {
                        if (c !== null && typeof c === 'object') c_take(c.event);
                    }
                }
            }
        }
        if (v.branch !== null && typeof v.branch === 'object') c_take(v.branch.if_event);
        if (typeof v.on === 'string') c_take(v.on);
        for (const k of Object.keys(v)) walk(v[k]);
    };
    walk(p_mission.steps);
    walk(p_mission.on_exit);
    for (const n of c_names) {
        if (c_decl[n] !== undefined) c_out[n] = c_decl[n];
    }
    return c_out;
}

/** extract a {rq}-matched EE_Mission_Saved reply into {missionId, version}. */
export function fn_savedPayload(p_payload, p_rq) {
    if (p_payload === null || p_payload === undefined) return null;
    if (typeof p_payload === 'string') {
        return p_payload.indexOf('Error') === 0 ? { error: p_payload } : null;
    }
    if (p_payload.rq != null && p_payload.rq !== p_rq) return null;
    const c_s = p_payload.s;
    if (typeof c_s === 'string' && c_s.startsWith('ERROR')) {
        return { error: c_s.slice(5).replace(/^:/, '') };
    }
    return { missionId: p_payload.missionId, version: p_payload.version };
}

/* ------------------------------------------------------------------ *
 *  MP-0341 (MR-E2) — the operator's saved de.fleet/1 doc               *
 *                                                                    *
 *  'Save my fleet' snapshots the live unit list (fn_fleetFromVehicles) *
 *  and a .demission carrying fleet.json lands here on import — so the *
 *  library can badge operation templates 'fits your fleet' with no    *
 *  units online. Persisted in localStorage like the deploy session    *
 *  blob (js_opDeploy C_PERSIST_KEY); a malformed/absent blob reads     *
 *  as null, never throws.                                             *
 * ------------------------------------------------------------------ */

const C_FLEET_KEY = 'de_fleet_v1';

/** persist a parsed de.fleet/1 doc (a FleetFile object or its JSON text). */
export function fn_saveFleet(p_fleet) {
    try {
        const c_txt = typeof p_fleet === 'string' ? p_fleet : JSON.stringify(p_fleet);
        window.localStorage.setItem(C_FLEET_KEY, c_txt);
        return true;
    } catch {
        return false;
    }
}

/**
 * MP-0345 — the parsed fleet is cached on the stored text: repeated
 * reads while the blob is unchanged return the SAME object, so a
 * render-time caller can key useMemo on the result instead of paying
 * getItem+parse+fit every render. Writes go through localStorage
 * (fn_saveFleet / fn_clearSavedFleet / an import), so the cache
 * invalidates itself on the next read — no version counter needed.
 */
let m_fleetCache = { raw: null, fleet: null };

/** the saved fleet as a parsed FleetFile, or null when absent/invalid. */
export function fn_savedFleet() {
    try {
        const c_raw = window.localStorage.getItem(C_FLEET_KEY);
        if (c_raw === null || c_raw === '') {
            m_fleetCache = { raw: null, fleet: null };
            return null;
        }
        if (c_raw === m_fleetCache.raw) return m_fleetCache.fleet;
        const c_parsed = fn_parseFleet(JSON.parse(c_raw));
        m_fleetCache = {
            raw: c_raw,
            fleet: c_parsed.ok === true ? c_parsed.fleet : null,
        };
        return m_fleetCache.fleet;
    } catch {
        return null;
    }
}

/** drop the saved fleet — the operator's 'forget my fleet' path. */
export function fn_clearSavedFleet() {
    try {
        window.localStorage.removeItem(C_FLEET_KEY);
        return true;
    } catch {
        return false;
    }
}
