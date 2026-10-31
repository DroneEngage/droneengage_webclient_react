/**
 * js_missionPlanLayer.js — "show a mission's plan on the map", shared by
 * the supervisor fleet table, the run cards, and the mission-map gadget.
 *
 * The flow is one supervisor round trip: ask a unit for a mission's FC
 * items (1086 {a:"plan", mission}), convert the 1088 reply with
 * fn_planItemsToWayPoints and dispatch the preview waypoints event the
 * R-WP renderer draws under that unit's own layer; an empty wps payload
 * deletes the drawing again.
 *
 * The drawn marks live in the unit's map layer — there is one shared
 * map — so the drawn set is tracked here once for every control: a
 * mission drawn from a run card shows as drawn in the supervisor fleet
 * table too, and either control can hide it.
 *
 * Outstanding requests are kept per asked unit, in ask order: the 1088
 * reply carries no request id, so the source party plus the reply's
 * plan.mission are the only match.
 */
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { fn_waypointsEvent } from '../events/eventPayloads.js';
import { fn_planItemsToWayPoints } from '../core/mission/planView';
import * as js_session from '../state/session.js';

class CMissionPlanLayer {

    constructor() {
        this.m_pending = new Map();    // srcParty -> [{drawParty, mission, fallbackUnit}] in ask order
        this.m_drawn = new Map();      // drawParty -> {mission, trigger, active, unit}
        this.m_listeners = new Set();  // host components re-render on change
        this.m_pkgHash = new Map();    // party -> last 1087 pkg_hash seen
        this.m_subscribed = false;
    }

    /** one-time wiring; lazy — the first request/subscribe turns it on */
    fn_init() {
        if (this.m_subscribed === true) return;
        this.m_subscribed = true;
        js_eventEmitter.fn_subscribe(js_event.EE_unitSupervisorPlan, this,
            (_me, p_data) => this.fn_onPlanReply(p_data));
        js_eventEmitter.fn_subscribe(js_event.EE_unitSupervisorUpdated, this,
            (_me, p_unit) => this.fn_onSupervisorStatus(p_unit));
    }

    /**
     * A new package's nav load replaced the unit's whole FC store, so a
     * plan drawn from the old package is stale. Seen as a 1087 pkg_hash
     * change: re-ask every plan drawn under that unit (same mission when
     * the new package still has it, else its active one); an unloaded
     * package (hash gone) drops the drawing. The FC read-back broadcast
     * can't cover this - the planner's map editor drops it.
     */
    fn_onSupervisorStatus(p_unit) {
        if (p_unit === null || p_unit === undefined ||
            typeof p_unit.getPartyID !== 'function') return;
        const c_party = p_unit.getPartyID();
        const c_hash = p_unit.m_Supervisor?.pkg_hash ?? null;
        const c_known = this.m_pkgHash.has(c_party);
        const c_prev = this.m_pkgHash.get(c_party);
        this.m_pkgHash.set(c_party, c_hash);
        if (c_known === false || c_prev === c_hash) return;

        const c_redraw = [];
        for (const [c_drawParty, c_drawn] of this.m_drawn) {
            if (c_drawn.unit === p_unit) c_redraw.push(c_drawParty);
        }
        if (c_redraw.length === 0) return;

        if (c_hash === null) {
            this.fn_hideUnitMissions(p_unit);
            return;
        }
        const c_missions = p_unit.m_Supervisor?.missions;
        for (const c_drawParty of c_redraw) {
            const c_mission = this.m_drawn.get(c_drawParty).mission;
            const c_ask = (Array.isArray(c_missions) && c_missions.includes(c_mission))
                ? c_mission : '';
            this.fn_requestPlan(p_unit, c_ask, c_drawParty, p_unit);
        }
    }

    /** the unit a party's mission is drawn under — p_fallbackUnit when
     *  the party is not in the unit list (the fleet table falls back to
     *  the viewed unit). */
    fn_peerUnit(p_party, p_fallbackUnit) {
        const c_list = js_session.fn_getAndruavUnitList();
        const c_unit = (c_list !== null && c_list !== undefined &&
            typeof c_list.fn_getUnit === 'function') ? c_list.fn_getUnit(p_party) : null;
        return (c_unit !== null && c_unit !== undefined) ? c_unit
            : (p_fallbackUnit !== undefined ? p_fallbackUnit : null);
    }

    /** the mission drawn under a party's layer (undefined = none). */
    fn_shownMission(p_party) {
        return this.m_drawn.get(p_party)?.mission;
    }

    /** {mission, trigger, active} of the drawn mission (null = none) —
     *  the mission-map gadget's caption. */
    fn_shownInfo(p_party) {
        const c_drawn = this.m_drawn.get(p_party);
        if (c_drawn === undefined) return null;
        return { mission: c_drawn.mission, trigger: c_drawn.trigger, active: c_drawn.active };
    }

    /** {partyId: mission} snapshot for hosts that mirror it into state. */
    fn_shownMap() {
        const c_map = {};
        for (const [c_party, c_drawn] of this.m_drawn) c_map[c_party] = c_drawn.mission;
        return c_map;
    }

    /** subscribe to drawn-set changes; returns the unsubscribe fn. */
    fn_subscribeChanges(p_cb) {
        this.fn_init();
        this.m_listeners.add(p_cb);
        return () => this.m_listeners.delete(p_cb);
    }

    fn_notify() {
        const c_map = this.fn_shownMap();
        for (const c_cb of this.m_listeners) {
            try { c_cb(c_map); } catch (e) { console.error('missionPlanLayer listener:', e); }
        }
    }

    /**
     * Ask a unit for one mission's plan; the reply draws it under the
     * draw party's layer. p_mission ''/undefined asks for the unit's
     * ACTIVE mission (the gadget's default pick).
     */
    fn_requestPlan(p_unit, p_mission, p_drawParty, p_fallbackUnit) {
        const c_facade = js_session.fn_getAndruavFacade();
        if (c_facade === null || c_facade === undefined) return false;
        this.fn_init();
        const c_src = p_unit.getPartyID();
        const c_drawParty = p_drawParty ?? c_src;
        const c_mission = (typeof p_mission === 'string') ? p_mission : '';
        let c_list = this.m_pending.get(c_src);
        if (c_list === undefined) {
            c_list = [];
            this.m_pending.set(c_src, c_list);
        }
        // a re-ask for the same mission refreshes the entry so the
        // duplicate reply is ignored instead of consuming an
        // unrelated request
        for (let i = c_list.length - 1; i >= 0; --i) {
            if (c_list[i].drawParty === c_drawParty && c_list[i].mission === c_mission) {
                c_list.splice(i, 1);
            }
        }
        c_list.push({ drawParty: c_drawParty, mission: c_mission,
            fallbackUnit: p_fallbackUnit ?? null });
        c_facade.API_supervisorAction(p_unit, 'plan',
            (c_mission !== '') ? { mission: c_mission } : undefined);
        return true;
    }

    /** the gadget's map button on a unit — draw the picked (or active)
     *  mission under that unit's own layer. */
    fn_showUnitMission(p_unit, p_mission) {
        this.fn_requestPlan(p_unit, p_mission, p_unit.getPartyID(), p_unit);
    }

    /**
     * Fleet-row / run-card toggle: draw the peer's mission under the
     * peer's layer; clicking the drawn mission hides it again.
     */
    fn_toggleMission(p_party, p_mission, p_fallbackUnit) {
        if (typeof p_mission !== 'string' || p_mission === '') return;
        const c_drawn = this.m_drawn.get(p_party);
        if (c_drawn !== undefined && c_drawn.mission === p_mission) {
            this.fn_hideMission(p_party);
            return;
        }
        const c_peer = this.fn_peerUnit(p_party, p_fallbackUnit);
        if (c_peer === null || c_peer === undefined) return;
        this.fn_requestPlan(c_peer, p_mission, p_party, p_fallbackUnit);
    }

    /** empty wps under the drawn unit deletes its mission drawing. */
    fn_hideMission(p_party) {
        const c_drawn = this.m_drawn.get(p_party);
        if (c_drawn === undefined) return;
        js_eventEmitter.fn_dispatch(js_event.EE_msgFromUnit_WayPoints,
            fn_waypointsEvent(c_drawn.unit, [], true));
        this.m_drawn.delete(p_party);
        this.fn_dropPendingForDraw(p_party);
        this.fn_notify();
    }

    /**
     * Drop whatever is drawn under this unit's layer (e.g. the package
     * was unloaded — the drawn mission no longer exists on the unit).
     * Always sends the empty payload: the layer may hold marks the drawn
     * set does not know.
     */
    fn_hideUnitMissions(p_unit) {
        for (const [c_party, c_drawn] of this.m_drawn) {
            if (c_drawn.unit === p_unit) this.m_drawn.delete(c_party);
        }
        this.m_pending.delete(p_unit.getPartyID());
        js_eventEmitter.fn_dispatch(js_event.EE_msgFromUnit_WayPoints,
            fn_waypointsEvent(p_unit, [], true));
        this.fn_notify();
    }

    fn_dropPendingForDraw(p_drawParty) {
        for (const [c_src, c_list] of this.m_pending) {
            for (let i = c_list.length - 1; i >= 0; --i) {
                if (c_list[i].drawParty === p_drawParty) c_list.splice(i, 1);
            }
            if (c_list.length === 0) this.m_pending.delete(c_src);
        }
    }

    /** a 1088 plan reply draws under the asking party's layer. */
    fn_onPlanReply(p_data) {
        if (p_data === null || p_data === undefined ||
            p_data.unit === null || p_data.unit === undefined) return;
        const c_src = p_data.unit.getPartyID();
        const c_list = this.m_pending.get(c_src);
        if (c_list === undefined || c_list.length === 0) return;
        const c_plan = p_data.plan ?? {};
        // the reply names the mission it answers — match the oldest ask
        // with that name (replies come back in ask order); an
        // unattributable reply only resolves an active-mission ('') ask,
        // and a malformed one just kills the oldest request
        let c_idx = -1;
        if (typeof c_plan.mission === 'string' && c_plan.mission !== '') {
            c_idx = c_list.findIndex((e) => e.mission === c_plan.mission);
        }
        if (c_idx === -1) c_idx = c_list.findIndex((e) => e.mission === '');
        if (c_idx === -1) {
            if (typeof c_plan.mission === 'string' && c_plan.mission !== '') return;
            c_idx = 0;
        }
        const c_pending = c_list.splice(c_idx, 1)[0];
        if (c_list.length === 0) this.m_pending.delete(c_src);
        if (p_data.plan === null || p_data.plan === undefined) return;
        const c_peer = this.fn_peerUnit(c_pending.drawParty, c_pending.fallbackUnit);
        if (c_peer === null || c_peer === undefined) return;
        const c_wps = fn_planItemsToWayPoints(c_plan.items);
        js_eventEmitter.fn_dispatch(js_event.EE_msgFromUnit_WayPoints,
            fn_waypointsEvent(c_peer, c_wps, true));
        this.m_drawn.set(c_pending.drawParty, {
            mission: c_plan.mission || c_pending.mission,
            trigger: c_plan.trigger,
            active: c_plan.active === true,
            unit: c_peer,
        });
        this.fn_notify();
    }

    /** test hook — clear the drawn set, the requests and the listeners. */
    fn_reset() {
        this.m_pending.clear();
        this.m_drawn.clear();
        this.m_listeners.clear();
        this.m_pkgHash.clear();
    }
}

export const js_missionPlanLayer = new CMissionPlanLayer();
