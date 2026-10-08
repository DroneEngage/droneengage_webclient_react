/**
 * P4A-07 — js_fleetRoster: the GCS-side fleet roster store.
 *
 * Impure singleton over the pure CFleetRoster core. runtime.js feeds it
 * each decoded 1092 (DE_ROSTER) frame; the Supervisor tab's Fleet table
 * reads fn_getPeers() and repaints on EE_fleetRosterUpdated plus its own
 * 1 s tick for the age column.
 */

import { CFleetRoster } from '../core/fleet/fleetRoster';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import * as js_session from '../state/session.js';
import { js_operation } from '../plan/js_operation.js';

class CFleetRosterStore {

    constructor() {
        this.m_roster = new CFleetRoster();
    }

    /** one decoded 1092: {senderID, entry, receivedAt} from reduceDERoster */
    fn_noteRoster(p_data) {
        if (p_data === null || p_data === undefined) return;
        const changed = this.m_roster.fn_note(p_data.entry, p_data.senderID, p_data.receivedAt);
        if (changed === true) {
            js_eventEmitter.fn_dispatch(js_event.EE_fleetRosterUpdated, null);
        }
    }

    /**
     * Peers of one operation for the Fleet table: the unit's run when it
     * has one, else every run of its operation (the READY window). Each
     * row carries age_ms + state (alive/stale/lost) computed now.
     */
    fn_getPeers(p_run, p_op) {
        return this.m_roster.fn_entries({ run_id: p_run, operation_name: p_op }, Date.now());
    }

    /** the unit's newest roster entry across runs, or null — the map
     *  label reads the altitude layer from it (P4B-07). */
    fn_entryForParty(p_party) {
        return this.m_roster.fn_entryForParty(p_party, Date.now());
    }

    /**
     * P4B-07 — roster `al` as display text, shared by the fleet table and
     * the run cards: -2 ground, -1 a non-allocated mission, >=0 the layer
     * index plus its altitude when the loaded op declares alt_layers
     * (layer_alt = base + i*step, rel frame). '' when none is reported.
     */
    fn_layerText(p_layer) {
        if (typeof p_layer !== 'number') return '';
        if (p_layer === -2) return 'gnd';
        if (p_layer < 0) return '—';
        const layers = js_operation.m_operation?.alt_layers;
        if (layers !== null && layers !== undefined &&
            typeof layers.base === 'number' && typeof layers.step === 'number') {
            return `L${p_layer} ${layers.base + p_layer * layers.step}m`;
        }
        return `L${p_layer}`;
    }

    /** party id -> display name via the unit list (falls back to the id) */
    fn_unitName(p_party) {
        const list = js_session.fn_getAndruavUnitList();
        const unit = (list !== null && list !== undefined &&
            typeof list.fn_getUnit === 'function')
            ? list.fn_getUnit(p_party) : null;
        return (unit !== null && unit !== undefined && unit.m_unitName) ? unit.m_unitName : p_party;
    }

    fn_clear() {
        this.m_roster.fn_clear();
    }
}

export const js_fleetRoster = new CFleetRosterStore();
