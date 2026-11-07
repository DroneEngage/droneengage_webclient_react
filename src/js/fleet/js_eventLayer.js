/**
 * js_eventLayer: unit event chips on the 2D map.
 *
 * Every 1090 envelope a unit fires (the runtime's __fleetEvent payload:
 * {entry: ms, senderID, receivedAt}) drops a chip at the position the
 * event fired at — the payload's own geo (p.pos / p.lat+p.lng, the
 * detection form) when it carries one, else the firing unit's position
 * at that moment. sys.* bus chatter and resends (same envelope id/seq)
 * never get a chip. Each source keeps only its newest
 * CONST_MAX_CHIPS_PER_UNIT chips — the oldest drops off as new ones
 * arrive.
 *
 * Hover a chip: after CONST_POPUP_DELAY_MS a compact mapPopupService
 * popup (kind 'fleet-event') shows the name, sender and time — the same
 * non-pinned, close-on-mouseout behaviour the unit markers use.
 *
 * Leaflet is only up in the 2D map mode; like the target layer the
 * records survive a 3D switch and the chips redraw on
 * EE_mapViewChanged.
 */

import L from 'leaflet';

import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { mapPopupService } from '../services/map/mapPopupService.js';
import * as js_session from '../state/session.js';

const CONST_MAX_CHIPS_PER_UNIT = 5;    // newest chips kept per source
const CONST_MAX_SEEN_IDS = 512;        // dedupe window (resends reuse id/seq)
const CONST_POPUP_DELAY_MS = 200;      // hover delay, same as the unit popup


class CEventChipLayer {

    constructor() {
        this.m_chips = new Map();      // chip key -> {rec, marker}
        this.m_by_src = new Map();     // env.src -> [chip keys], oldest first
        this.m_seen = new Set();       // envelope keys already chipped
        this.m_seen_fifo = [];         // m_seen eviction order
        this.m_subscribed = false;
    }

    /** one-time wiring (call from app init; safe to call again) */
    fn_init() {
        if (this.m_subscribed === true) return;
        this.m_subscribed = true;
        // the map re-inits on a 2D/3D switch - rebuild the chips
        js_eventEmitter.fn_subscribe(js_event.EE_mapViewChanged, this,
            () => this.fn_redraw());
    }

    /**
     * One decoded 1090 envelope (the runtime's __fleetEvent payload):
     * {entry: ms, senderID, receivedAt}. Anything a unit fired gets a
     * chip, except sys.* traffic and envelopes seen before.
     */
    fn_noteEvent(p_data) {
        const env = (p_data !== null && p_data !== undefined) ? p_data.entry : null;
        if (env === null || typeof env !== 'object' || env.v !== 1) return;
        if (typeof env.n !== 'string' || env.n === '' || env.n.indexOf('sys.') === 0) return;
        if (typeof env.src !== 'string' || env.src === '') return;

        const key = this.fn_envKey(env);
        if (this.m_seen.has(key)) return;               // a resend is a dup
        this.fn_markSeen(key);

        const pos = this.fn_eventPos(env, p_data);
        if (pos === null) return;                       // nowhere to put it
        this.fn_addChip({
            key: key,
            name: env.n,
            src: env.src,
            pos: pos,
            t: (typeof env.t === 'number' && isFinite(env.t)) ? env.t : 0,
            at: (typeof p_data.receivedAt === 'number') ? p_data.receivedAt : Date.now(),
            tgt: (typeof env.tgt === 'string') ? env.tgt : '',
        });
    }

    /** stable per-source dedupe key: envelope uuid, else its seq. */
    fn_envKey(p_env) {
        if (typeof p_env.id === 'string' && p_env.id !== '') return p_env.id;
        if (typeof p_env.seq === 'number') return p_env.src + '|seq|' + p_env.seq;
        return p_env.src + '|' + p_env.n + '|' + (p_env.t ?? 0);
    }

    fn_markSeen(p_key) {
        this.m_seen.add(p_key);
        this.m_seen_fifo.push(p_key);
        while (this.m_seen_fifo.length > CONST_MAX_SEEN_IDS) {
            this.m_seen.delete(this.m_seen_fifo.shift());
        }
    }

    /**
     * Where the event fired: the payload's geo (the detection form
     * p.pos = [lat,lng] or p.lat/p.lng) when it carries one, else the
     * firing unit's own position. null = no chip.
     */
    fn_eventPos(p_env, p_data) {
        const p = p_env.p;
        if (p !== null && typeof p === 'object') {
            const pos = p.pos;
            if (Array.isArray(pos) && pos.length >= 2 &&
                typeof pos[0] === 'number' && typeof pos[1] === 'number' &&
                isFinite(pos[0]) && isFinite(pos[1])) {
                return [pos[0], pos[1]];
            }
            if (typeof p.lat === 'number' && typeof p.lng === 'number' &&
                isFinite(p.lat) && isFinite(p.lng)) {
                return [p.lat, p.lng];
            }
        }
        const unit = this.fn_unitFor(p_env.src, p_data.unit);
        const loc = unit?.m_Nav_Info?.p_Location;
        if (loc !== null && loc !== undefined &&
            typeof loc.lat === 'number' && typeof loc.lng === 'number' &&
            isFinite(loc.lat) && isFinite(loc.lng)) {
            return [loc.lat, loc.lng];
        }
        return null;
    }

    /** the unit that fired — env.src is its party id, not necessarily
     *  the party the frame arrived from (relays). */
    fn_unitFor(p_src, p_received_unit) {
        const list = js_session.fn_getAndruavUnitList();
        const unit = (list !== null && list !== undefined &&
            typeof list.fn_getUnit === 'function') ? list.fn_getUnit(p_src) : null;
        return (unit !== null && unit !== undefined) ? unit : p_received_unit;
    }

    /** register the chip; the per-source FIFO drops the oldest past the cap. */
    fn_addChip(p_rec) {
        this.m_chips.set(p_rec.key, { rec: p_rec, marker: null });
        let fifo = this.m_by_src.get(p_rec.src);
        if (fifo === undefined) {
            fifo = [];
            this.m_by_src.set(p_rec.src, fifo);
        }
        fifo.push(p_rec.key);
        while (fifo.length > CONST_MAX_CHIPS_PER_UNIT) {
            this.fn_dropChip(fifo.shift());
        }
        this.fn_drawChip(p_rec);
    }

    /**
     * The chip: ⚡ + the event name — the same orange as the planner's
     * emit badge (map-step-emit-badge in js_op_map_editor). Its left
     * edge sits right of the fire point like a flag, so a chip dropped
     * at the unit's own position reads as a bubble on the unit marker.
     */
    fn_drawChip(p_rec) {
        const map = js_leafletmap.m_Map;
        if (map === null || map === undefined) return;
        const chip = this.m_chips.get(p_rec.key);
        if (chip === undefined || chip.marker !== null) return;

        const el = document.createElement('span');
        el.className = 'de-event-chip';
        el.dataset.role = 'map-event-chip';
        el.style.cssText = 'display:inline-block;max-width:140px;padding:0 5px;'
            + 'line-height:14px;font-size:10px;font-weight:bold;white-space:nowrap;'
            + 'overflow:hidden;text-overflow:ellipsis;border-radius:7px;'
            + 'border:1px solid #b36b00;background:#ff9800;color:#000;';
        el.textContent = '⚡ ' + p_rec.name;

        const marker = L.marker(p_rec.pos, {
            icon: L.divIcon({
                className: 'de-event-chip-marker',
                html: el.outerHTML,
                iconSize: null,            // size to the chip, not 12x12
                iconAnchor: [-10, 7],      // flag to the right of the point
            }),
            zIndexOffset: 1100,            // above unit markers (1000)
        }).addTo(map);

        let hover_timer = null;
        marker.on('mouseover', () => {
            if (mapPopupService.fn_isOpen() === true) return;
            hover_timer = setTimeout(() => {
                mapPopupService.fn_openPopup('fleet-event', {
                    p_name: p_rec.name,
                    p_src: p_rec.src,
                    p_t: p_rec.t,
                    p_at: p_rec.at,
                    p_tgt: p_rec.tgt,
                }, p_rec.pos[0], p_rec.pos[1]);
            }, CONST_POPUP_DELAY_MS);
        });
        marker.on('mouseout', () => {
            if (hover_timer !== null) {
                clearTimeout(hover_timer);
                hover_timer = null;
            }
            mapPopupService.fn_closeIfNotPinned();
        });
        chip.marker = marker;
    }

    fn_dropChip(p_key) {
        const chip = this.m_chips.get(p_key);
        if (chip === undefined) return;
        if (chip.marker !== null) {
            try { chip.marker.remove(); } catch (e) { /* map may be gone */ }
            chip.marker = null;
        }
        this.m_chips.delete(p_key);
    }

    /** drop every marker and redraw the kept chips (2D/3D switch). */
    fn_redraw() {
        for (const chip of this.m_chips.values()) {
            if (chip.marker !== null) {
                try { chip.marker.remove(); } catch (e) { /* map may be gone */ }
                chip.marker = null;
            }
        }
        if (js_leafletmap.m_Map === null || js_leafletmap.m_Map === undefined) return;
        for (const chip of this.m_chips.values()) {
            this.fn_drawChip(chip.rec);
        }
    }

    fn_clear() {
        for (const key of [...this.m_chips.keys()]) {
            this.fn_dropChip(key);
        }
        this.m_by_src.clear();
        this.m_seen.clear();
        this.m_seen_fifo = [];
    }
}

export const js_eventLayer = new CEventChipLayer();
