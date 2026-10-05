/**
 * TASK-P6-08 — js_replayMapLayer: the Replay tab's overlays on the 2D
 * Leaflet map.
 *
 * Active only while the Replay tab shows; it repaints on every
 * js_replayStore tick and draws the model at the cursor:
 *  - per-unit trails (POS samples up to t) + a name label at the head,
 *  - world-model targets alive at t (dashed circles),
 *  - pins (photo / detection) placed at or before t.
 *
 * Same keyed-diff discipline as js_runMapLayer — a repaint upserts the
 * changed marks and prunes the gone ones.
 */
import L from 'leaflet';

import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_replayStore } from './js_replayStore.js';
import { fn_replayRun } from '../core/mission/replay/merge';

const C_TARGET_COLOR = '#ffd43b';
const C_PIN_COLOR = {
    photo: '#4dabf7',
    detection: '#ff8787',
    event: '#9775fa',
};

/** stable per-party colour — the same hash js_runMapLayer uses. */
function fn_partyColor(p_party) {
    let h = 0;
    const s = String(p_party ?? '');
    for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 360;
    return `hsl(${h}, 70%, 40%)`;
}

class CReplayMapLayer {

    constructor() {
        this.m_active = false;
        this.m_trails = new Map();          // party -> {line, sig}
        this.m_labels = new Map();          // party -> {mark, sig}
        this.m_targets = new Map();         // tid -> {mark, sig}
        this.m_pins = new Map();            // idx -> {mark, sig}
        this.m_unsub = null;
    }

    fn_setActive(p_on) {
        const on = p_on === true;
        if (on === this.m_active) return;
        this.m_active = on;
        if (on === true) {
            this.m_unsub = js_replayStore.fn_subscribe(() => this.fn_repaint());
            this.fn_repaint();
        } else {
            if (this.m_unsub !== null) { this.m_unsub(); this.m_unsub = null; }
            this.fn_clear();
        }
    }

    fn_repaint() {
        if (this.m_active !== true) return;
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined) {
            this.fn_clear();   // a map rebirth takes the layers with it
            return;
        }
        const c_model = js_replayStore.fn_model();
        const c_t = js_replayStore.fn_t();
        const c_run = (c_model !== null) ? fn_replayRun(c_model, c_t) : null;
        this.fn_syncUnits(c_map, c_run);
        this.fn_syncTargets(c_map, c_run);
        this.fn_syncPins(c_map, c_model, c_t);
    }

    /* ------------------------------------------------------- diff core */

    fn_pruneGroup(p_map_of_layers, p_seen, p_each) {
        for (const [key, item] of p_map_of_layers) {
            if (p_seen.has(key) === true) continue;
            p_each(item);
            p_map_of_layers.delete(key);
        }
    }

    fn_removeLeaflet(p_layer) {
        try { p_layer.remove(); } catch (e) { /* stale map */ }
    }

    fn_clear() {
        this.fn_pruneGroup(this.m_trails, new Set(), (t) => this.fn_removeLeaflet(t.line));
        this.fn_pruneGroup(this.m_labels, new Set(), (l) => this.fn_removeLeaflet(l.mark));
        this.fn_pruneGroup(this.m_targets, new Set(), (t) => this.fn_removeLeaflet(t.mark));
        this.fn_pruneGroup(this.m_pins, new Set(), (p) => this.fn_removeLeaflet(p.mark));
    }

    /* --------------------------------------------------------- layers */

    /** trails to the cursor + a name label at the trail head. */
    fn_syncUnits(p_map, p_run) {
        const c_seenTrail = new Set();
        const c_seenLabel = new Set();
        if (p_run !== null) {
            for (const c_unit of p_run.units.values()) {
                const c_party = c_unit.party_id;
                const c_trail = c_unit.trail;
                if (c_trail.length >= 2) {
                    c_seenTrail.add(c_party);
                    const c_last = c_trail[c_trail.length - 1];
                    const c_sig = `${c_trail.length}|${c_last.t_ms}`;
                    let c_t = this.m_trails.get(c_party);
                    if (c_t === undefined) {
                        const line = L.polyline([], {
                            color: fn_partyColor(c_party), weight: 2,
                            opacity: 0.7, pmIgnore: true, interactive: false,
                        }).addTo(p_map);
                        c_t = { line, sig: '' };
                        this.m_trails.set(c_party, c_t);
                    }
                    if (c_t.sig !== c_sig) {
                        c_t.sig = c_sig;
                        c_t.line.setLatLngs(c_trail.map((pt) => pt.pos));
                    }
                }
                const c_pos = c_unit.roster?.position;
                if (Array.isArray(c_pos) && c_pos.length >= 2) {
                    c_seenLabel.add(c_party);
                    const c_ll = [c_pos[0], c_pos[1]];
                    const c_sig = `${c_ll[0]}|${c_ll[1]}|${c_unit.name}`;
                    let c_l = this.m_labels.get(c_party);
                    if (c_l === undefined) {
                        const mark = L.marker(c_ll, {
                            icon: L.divIcon({
                                className: 'replay-layer-label',
                                html: `<span class="badge bg-dark border border-secondary text-light" style="font-size:10px;opacity:.9"></span>`,
                                iconSize: [70, 14], iconAnchor: [-14, 6],
                            }),
                            interactive: false, pmIgnore: true, keyboard: false,
                        }).addTo(p_map);
                        c_l = { mark, sig: '' };
                        this.m_labels.set(c_party, c_l);
                    }
                    if (c_l.sig !== c_sig) {
                        c_l.sig = c_sig;
                        c_l.mark.setLatLng(c_ll);
                        c_l.mark.setIcon(L.divIcon({
                            className: 'replay-layer-label',
                            html: `<span class="badge bg-dark border text-light" style="font-size:10px;opacity:.9;border-color:${fn_partyColor(c_party)}">${c_unit.name || c_party}</span>`,
                            iconSize: [70, 14], iconAnchor: [-14, 6],
                        }));
                    }
                }
            }
        }
        this.fn_pruneGroup(this.m_trails, c_seenTrail, (t) => this.fn_removeLeaflet(t.line));
        this.fn_pruneGroup(this.m_labels, c_seenLabel, (l) => this.fn_removeLeaflet(l.mark));
    }

    /** world-model targets alive at the cursor. */
    fn_syncTargets(p_map, p_run) {
        const c_seen = new Set();
        if (p_run !== null) {
            for (const c_t of p_run.targets) {
                if (!Array.isArray(c_t.pos) || c_t.pos.length < 2) continue;
                c_seen.add(c_t.tid);
                const c_sig = `${c_t.pos[0]}|${c_t.pos[1]}|${c_t.st}`;
                let c_m = this.m_targets.get(c_t.tid);
                if (c_m === undefined) {
                    const mark = L.circleMarker([c_t.pos[0], c_t.pos[1]], {
                        radius: 10, color: C_TARGET_COLOR, weight: 2,
                        dashArray: '4 4', fill: false,
                        pmIgnore: true, interactive: true,
                    }).addTo(p_map);
                    mark.bindTooltip(`${c_t.tid} ${c_t.cls} (${c_t.st})`, { sticky: true });
                    c_m = { mark, sig: '' };
                    this.m_targets.set(c_t.tid, c_m);
                }
                if (c_m.sig !== c_sig) {
                    c_m.sig = c_sig;
                    c_m.mark.setLatLng([c_t.pos[0], c_t.pos[1]]);
                    c_m.mark.setTooltipContent(`${c_t.tid} ${c_t.cls} (${c_t.st})`);
                }
            }
        }
        this.fn_pruneGroup(this.m_targets, c_seen, (t) => this.fn_removeLeaflet(t.mark));
    }

    /** photo/detection pins placed at-or-before the cursor. */
    fn_syncPins(p_map, p_model, p_t) {
        const c_seen = new Set();
        if (p_model !== null) {
            for (let i = 0; i < p_model.pins.length; ++i) {
                const c_pin = p_model.pins[i];
                if (c_pin.t_ms > p_t || c_pin.pos === null) continue;
                const c_key = String(i);
                c_seen.add(c_key);
                let c_p = this.m_pins.get(c_key);
                if (c_p === undefined) {
                    const mark = L.circleMarker(c_pin.pos, {
                        radius: 5, weight: 2, fillOpacity: 0.8,
                        color: C_PIN_COLOR[c_pin.kind] ?? C_PIN_COLOR.event,
                        fillColor: C_PIN_COLOR[c_pin.kind] ?? C_PIN_COLOR.event,
                        pmIgnore: true, interactive: true,
                    }).addTo(p_map);
                    mark.bindTooltip(
                        `${c_pin.kind} ${c_pin.event}` +
                        (c_pin.file !== undefined ? ` · ${c_pin.file}` : '') +
                        ` · ${c_pin.unit}`,
                        { sticky: true });
                    c_p = { mark };
                    this.m_pins.set(c_key, c_p);
                }
            }
        }
        this.fn_pruneGroup(this.m_pins, c_seen, (p) => this.fn_removeLeaflet(p.mark));
    }
}

export const js_replayMapLayer = new CReplayMapLayer();
