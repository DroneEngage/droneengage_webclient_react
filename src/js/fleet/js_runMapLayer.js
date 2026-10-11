/**
 * TASK-P6-06 — js_runMapLayer: the Run tab's live overlays on the 2D
 * Leaflet map.
 *
 * Active only while the Run tab shows (fn_setActive from the view); it
 * repaints on the run-store flush and EE_allocUpdated. Every group is
 * keyed + diffed — a repaint upserts the changed marks and prunes the
 * gone ones, never rebuilds the layer set:
 *
 *  - unit trails (the run store's 10-minute trail),
 *  - SEP_ALERT highlights (1087 `sep` pairs — dashed line + rings),
 *  - altitude-layer labels at the unit's latest position (roster `al`),
 *  - allocation sectors (js_allocCoord, per-party colour) with lane
 *    coverage (lanes solid once reported done, dashed while open),
 *  - static units (antenna marker) + their SU-04 mast footprints.
 *
 * The world-model target layer stays in js_targetLayer (it is map-wide,
 * not tab-scoped) — this module owns the per-run extras.
 */
import L from 'leaflet';

import { js_leafletmap } from '../maps/js_leafletmap.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_runStore } from './js_runStore.js';
import { js_allocCoord } from './js_allocCoord.js';
import * as js_session from '../state/session.js';
import { js_operation } from '../plan/js_operation.js';
import { fn_mastFootprint } from '../core/mission/workspace/mapProjection';

const CONST_STATIC_ICON = '/images/antenna.png';
const C_SEP_COLOR = '#ff1744';

/** stable per-party colour: hue from the party id's characters (the
 *  same hash js_op_alloc_view uses, so one unit keeps one colour). */
function fn_partyColor(p_party) {
    let h = 0;
    const s = String(p_party ?? '');
    for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 360;
    return `hsl(${h}, 70%, 40%)`;
}

function fn_pos(p_pos) {
    if (Array.isArray(p_pos) && p_pos.length >= 2 &&
        typeof p_pos[0] === 'number' && typeof p_pos[1] === 'number') {
        return [p_pos[0], p_pos[1]];
    }
    // some feeds carry {lat,lng}
    if (p_pos !== null && typeof p_pos === 'object' &&
        typeof p_pos.lat === 'number' && typeof p_pos.lng === 'number') {
        return [p_pos.lat, p_pos.lng];
    }
    return null;
}

/**
 * SU-04 mast footprint params from the unit's capability state — the
 * same contract js_op_map_editor.fn_mastCfg reads:
 *   state.geo_projection {mount_height_m, mount_pitch_deg,
 *                         mount_yaw_deg, hfov_deg, vfov_deg}
 *   state.gimbal {pitch_deg, yaw_deg} overrides the mount attitude.
 */
function fn_mastCfg(p_unit, p_heading, p_pos) {
    const c_state = p_unit?.m_Capabilities?.state;
    const c_geo = c_state?.geo_projection;
    if (c_geo === null || typeof c_geo !== 'object') return null;
    const c_height = (typeof c_geo.mount_height_m === 'number') ? c_geo.mount_height_m : null;
    const c_hfov = (typeof c_geo.hfov_deg === 'number') ? c_geo.hfov_deg : null;
    if (c_height === null || c_hfov === null) return null;
    const c_gimbal = (c_state?.gimbal !== null && typeof c_state?.gimbal === 'object')
        ? c_state.gimbal : null;
    const c_pitchDeg = (typeof c_gimbal?.pitch_deg === 'number')
        ? c_gimbal.pitch_deg
        : (typeof c_geo.mount_pitch_deg === 'number') ? c_geo.mount_pitch_deg : 0;
    let c_yawDeg = (typeof c_gimbal?.yaw_deg === 'number')
        ? c_gimbal.yaw_deg
        : (typeof c_geo.mount_yaw_deg === 'number') ? c_geo.mount_yaw_deg : 0;
    if (typeof p_heading === 'number') c_yawDeg += p_heading;
    return {
        pos: p_pos, heightM: c_height,
        pitchDeg: -c_pitchDeg,
        yawDeg: c_yawDeg, hfovDeg: c_hfov,
        vfovDeg: (typeof c_geo.vfov_deg === 'number') ? c_geo.vfov_deg : undefined,
    };
}

class CRunMapLayer {

    constructor() {
        this.m_active = false;
        this.m_run = null;                  // run id being drawn
        this.m_trails = new Map();          // party -> {line, sig}
        this.m_sep = new Map();             // 'a|b' -> {line, ringA, ringB}
        this.m_labels = new Map();          // party -> {mark, sig}
        this.m_sectors = new Map();         // `${aid}:${i}` -> {poly, lanes: Map, sig}
        this.m_statics = new Map();         // party -> marker
        this.m_footprints = new Map();      // party -> polygon
        this.m_frozen = new Map();          // party -> {ring, sig} — stale-position head
        this.m_unsub = null;
        this.m_init = false;
    }

    /** one-time event wiring (module init); repaint handles map rebirth. */
    fn_init() {
        if (this.m_init === true) return;
        this.m_init = true;
        js_eventEmitter.fn_subscribe(js_event.EE_allocUpdated, this, () => this.fn_repaint());
        js_eventEmitter.fn_subscribe(js_event.EE_mapViewChanged, this, () => this.fn_repaint(true));
    }

    /** the run the tab is showing; '' / null clears the layers. */
    fn_setRun(p_run) {
        if (p_run === this.m_run) return;
        this.m_run = (typeof p_run === 'string' && p_run !== '') ? p_run : null;
        this.fn_clearMarks();
        this.fn_repaint();
    }

    fn_setActive(p_on) {
        const on = p_on === true;
        if (on === this.m_active) return;
        this.m_active = on;
        this.fn_init();
        if (on === true) {
            this.m_unsub = js_runStore.fn_subscribe(() => this.fn_repaint());
            this.fn_repaint(true);
        } else {
            if (this.m_unsub !== null) { this.m_unsub(); this.m_unsub = null; }
            this.fn_clearMarks();
        }
    }

    fn_repaint(p_force) {
        if (this.m_active !== true) return;
        const c_map = js_leafletmap.m_Map;
        if (c_map === null || c_map === undefined) {
            this.fn_clearMarks();   // a map rebirth takes the layers with it
            return;
        }
        if (p_force === true) this.fn_clearMarks();
        const c_run = (this.m_run !== null) ? js_runStore.fn_run(this.m_run) : null;
        this.fn_syncUnits(c_map, c_run);
        this.fn_syncSectors(c_map);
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

    fn_clearMarks() {
        this.fn_pruneGroup(this.m_trails, new Set(), (t) => this.fn_removeLeaflet(t.line));
        this.fn_pruneGroup(this.m_sep, new Set(), (s) => {
            this.fn_removeLeaflet(s.line); this.fn_removeLeaflet(s.ringA); this.fn_removeLeaflet(s.ringB);
        });
        this.fn_pruneGroup(this.m_labels, new Set(), (l) => this.fn_removeLeaflet(l.mark));
        this.fn_pruneGroup(this.m_sectors, new Set(), (s) => {
            this.fn_removeLeaflet(s.poly);
            for (const lane of s.lanes.values()) this.fn_removeLeaflet(lane);
        });
        this.fn_pruneGroup(this.m_statics, new Set(), (m) => this.fn_removeLeaflet(m));
        this.fn_pruneGroup(this.m_footprints, new Set(), (p) => this.fn_removeLeaflet(p));
        this.fn_pruneGroup(this.m_frozen, new Set(), (f) => this.fn_removeLeaflet(f.ring));
    }

    /* --------------------------------------------------- unit layers */

    fn_syncUnits(p_map, p_run) {
        const c_seenTrail = new Set();
        const c_seenSep = new Set();
        const c_seenLabel = new Set();
        const c_seenStatic = new Set();
        const c_seenFtp = new Set();
        const c_seenFroz = new Set();
        if (p_run !== null) {
            for (const c_unit of p_run.units.values()) {
                const c_party = c_unit.party_id;
                const c_head = (c_unit.trail.length > 0)
                    ? c_unit.trail[c_unit.trail.length - 1]
                    : null;
                const c_pos = (c_head !== null) ? c_head.pos
                    : fn_pos(c_unit.roster?.position);

                // ---- trail (10 min window) ----
                if (c_unit.trail.length >= 2) {
                    c_seenTrail.add(c_party);
                    const c_last = c_unit.trail[c_unit.trail.length - 1];
                    const c_sig = `${c_unit.trail.length}|${c_last.t_ms}`;
                    let c_trail = this.m_trails.get(c_party);
                    if (c_trail === undefined) {
                        const line = L.polyline([], {
                            color: fn_partyColor(c_party), weight: 2,
                            opacity: 0.7, pmIgnore: true, interactive: false,
                        }).addTo(p_map);
                        c_trail = { line, sig: '' };
                        this.m_trails.set(c_party, c_trail);
                    }
                    if (c_trail.sig !== c_sig) {
                        c_trail.sig = c_sig;
                        c_trail.line.setLatLngs(c_unit.trail.map((pt) => pt.pos));
                    }
                }

                // ---- altitude-layer label at the head position ----
                const c_layer = c_unit.roster?.altitude_layer;
                if (c_pos !== null && typeof c_layer === 'number' && c_layer >= 0) {
                    const c_layers = js_operation.m_operation?.alt_layers;
                    const c_alt = (c_layers !== null && c_layers !== undefined &&
                        typeof c_layers.base === 'number' && typeof c_layers.step === 'number')
                        ? c_layers.base + c_layer * c_layers.step : null;
                    const c_text = `L${c_layer}` + (c_alt !== null ? ` ${c_alt}m` : '');
                    const c_sig = `${c_text}|${c_pos[0]}|${c_pos[1]}`;
                    c_seenLabel.add(c_party);
                    let c_label = this.m_labels.get(c_party);
                    if (c_label === undefined) {
                        const mark = L.marker(c_pos, {
                            icon: L.divIcon({
                                className: 'run-layer-label',
                                html: `<span class="badge bg-dark border border-info text-info" style="font-size:10px;opacity:.85">${c_text}</span>`,
                                iconSize: [60, 14], iconAnchor: [-18, 6],
                            }),
                            interactive: false, pmIgnore: true, keyboard: false,
                        }).addTo(p_map);
                        c_label = { mark, sig: '' };
                        this.m_labels.set(c_party, c_label);
                    }
                    if (c_label.sig !== c_sig) {
                        c_label.sig = c_sig;
                        c_label.mark.setLatLng(c_pos);
                        c_label.mark.setIcon(L.divIcon({
                            className: 'run-layer-label',
                            html: `<span class="badge bg-dark border border-info text-info" style="font-size:10px;opacity:.85">${c_text}</span>`,
                            iconSize: [60, 14], iconAnchor: [-18, 6],
                        }));
                    }
                }

                // ---- stale position: dashed ring at the last known head
                //      (roster `pa` present = the fix is frozen; a `pa`
                //      without `stc` is a flyable unit, never static) ----
                const c_posAge = c_unit.roster?.pos_age_s;
                if (typeof c_posAge === 'number' && c_pos !== null) {
                    c_seenFroz.add(c_party);
                    const c_sig = `${Math.round(c_posAge)}|${c_pos[0]}|${c_pos[1]}`;
                    let c_froz = this.m_frozen.get(c_party);
                    if (c_froz === undefined) {
                        const ring = L.circleMarker(c_pos, {
                            radius: 10, color: '#ff9800', weight: 2,
                            dashArray: '2 4', fill: false,
                            pmIgnore: true, interactive: false,
                        }).addTo(p_map);
                        c_froz = { ring, sig: '' };
                        this.m_frozen.set(c_party, c_froz);
                    }
                    if (c_froz.sig !== c_sig) {
                        c_froz.sig = c_sig;
                        c_froz.ring.setLatLng(c_pos);
                        c_froz.ring.bindTooltip(
                            `${c_unit.name || c_party}: position frozen ${Math.round(c_posAge)}s`,
                            { sticky: true });
                    }
                }

                // ---- static units + SU-04 mast footprints ----
                if (c_unit.roster?.is_static === true && c_pos !== null) {
                    c_seenStatic.add(c_party);
                    let c_mark = this.m_statics.get(c_party);
                    if (c_mark === undefined) {
                        c_mark = js_leafletmap.fn_CreateMarker(
                            CONST_STATIC_ICON,
                            `${c_unit.name || c_party} [static]`,
                            [16, 32], false, false, null, [32, 32]);
                        this.m_statics.set(c_party, c_mark);
                    }
                    c_mark.setLatLng(c_pos);

                    const c_unitObj = js_session.fn_getAndruavUnitList()?.fn_getUnit(c_party);
                    const c_cfg = fn_mastCfg(c_unitObj, c_unit.roster?.heading, c_pos);
                    const c_poly = (c_cfg !== null) ? fn_mastFootprint(c_cfg) : null;
                    if (c_poly !== null) {
                        c_seenFtp.add(c_party);
                        let c_ftp = this.m_footprints.get(c_party);
                        if (c_ftp === undefined) {
                            c_ftp = L.polygon([], {
                                pmIgnore: true, color: '#8e24aa', weight: 1,
                                dashArray: '3 3', fillColor: '#8e24aa', fillOpacity: 0.12,
                            }).addTo(p_map);
                            this.m_footprints.set(c_party, c_ftp);
                        }
                        c_ftp.setLatLngs(c_poly);
                    }
                }

                // ---- SEP_ALERT pairs ----
                for (const c_hit of (c_unit.status.sep ?? [])) {
                    const c_peer = c_hit?.party;
                    if (typeof c_peer !== 'string' || c_peer === '') continue;
                    const c_key = [c_party, c_peer].sort().join('|');
                    if (c_seenSep.has(c_key) === true) continue;
                    const c_peerUnit = p_run.units.get(c_peer);
                    const c_peerPos = fn_pos(c_peerUnit?.roster?.position) ??
                        ((c_peerUnit !== undefined && c_peerUnit.trail.length > 0)
                            ? c_peerUnit.trail[c_peerUnit.trail.length - 1].pos : null);
                    const c_selfPos = c_pos !== null ? [c_pos[0], c_pos[1]] : null;
                    if (c_selfPos === null || c_peerPos === null) continue;
                    c_seenSep.add(c_key);
                    let c_sep = this.m_sep.get(c_key);
                    if (c_sep === undefined) {
                        const line = L.polyline([c_selfPos, c_peerPos], {
                            color: C_SEP_COLOR, weight: 3, dashArray: '4 4',
                            opacity: 0.95, pmIgnore: true, interactive: false,
                        }).addTo(p_map);
                        const mk = () => L.circleMarker([0, 0], {
                            radius: 14, color: C_SEP_COLOR, weight: 2,
                            fill: false, pmIgnore: true, interactive: false,
                        }).addTo(p_map);
                        c_sep = { line, ringA: mk(), ringB: mk() };
                        this.m_sep.set(c_key, c_sep);
                    }
                    c_sep.line.setLatLngs([c_selfPos, c_peerPos]);
                    c_sep.ringA.setLatLng(c_selfPos);
                    c_sep.ringB.setLatLng(c_peerPos);
                    c_sep.line.bindTooltip(
                        `SEP_ALERT ${c_party} ↔ ${c_peer} h=${c_hit.h} v=${c_hit.v}`,
                        { sticky: true });
                }
            }
        }
        this.fn_pruneGroup(this.m_trails, c_seenTrail, (t) => this.fn_removeLeaflet(t.line));
        this.fn_pruneGroup(this.m_sep, c_seenSep, (s) => {
            this.fn_removeLeaflet(s.line); this.fn_removeLeaflet(s.ringA); this.fn_removeLeaflet(s.ringB);
        });
        this.fn_pruneGroup(this.m_labels, c_seenLabel, (l) => this.fn_removeLeaflet(l.mark));
        this.fn_pruneGroup(this.m_statics, c_seenStatic, (m) => this.fn_removeLeaflet(m));
        this.fn_pruneGroup(this.m_footprints, c_seenFtp, (p) => this.fn_removeLeaflet(p));
        this.fn_pruneGroup(this.m_frozen, c_seenFroz, (f) => this.fn_removeLeaflet(f.ring));
    }

    /* ------------------------------------------------- sector layers */

    /** lane signature — redraw a sector's lanes only when coverage or
     *  ownership changed (the geometry regen is not free). */
    fn_sectorSig(p_cov) {
        return `${p_cov?.claimed_by ?? p_cov?.owner ?? ''}|` +
            `${p_cov?.pct ?? ''}|${(p_cov?.done ?? []).join(',')}|` +
            `${p_cov?.complete === true ? 1 : 0}`;
    }

    fn_syncSectors(p_map) {
        const c_seen = new Set();
        for (const c_alloc of js_allocCoord.fn_allocations()) {
            if (this.m_run !== null && c_alloc.run !== this.m_run) continue;
            const c_sectors = (c_alloc.assign !== null && Array.isArray(c_alloc.assign.sectors))
                ? c_alloc.assign.sectors : [];
            for (const c_sector of c_sectors) {
                const c_pts = (Array.isArray(c_sector.poly) ? c_sector.poly : [])
                    .map((p) => fn_pos(p)).filter((p) => p !== null);
                if (c_pts.length < 3) continue;
                const c_key = `${c_alloc.aid}:${c_sector.index}`;
                c_seen.add(c_key);
                const c_cov = (Array.isArray(c_alloc.sectors))
                    ? c_alloc.sectors.find((s) => s.index === c_sector.index) : undefined;
                const c_party = c_cov?.claimed_by ?? c_cov?.owner ?? c_sector.party;
                const c_color = fn_partyColor(c_party);
                const c_sig = this.fn_sectorSig(c_cov);

                let c_sec = this.m_sectors.get(c_key);
                if (c_sec === undefined) {
                    c_sec = {
                        poly: L.polygon(c_pts, {
                            color: c_color, fillColor: c_color,
                            opacity: 0.9, weight: 2, dashArray: '4 4',
                            fillOpacity: 0.10, pmIgnore: true, interactive: false,
                        }).addTo(p_map),
                        lanes: new Map(),
                        lane_sig: '',
                        poly_sig: '',
                    };
                    this.m_sectors.set(c_key, c_sec);
                }
                const c_polySig = `${c_color}|${c_pts.flat().join(',')}`;
                if (c_sec.poly_sig !== c_polySig) {
                    c_sec.poly_sig = c_polySig;
                    c_sec.poly.setLatLngs(c_pts);
                    c_sec.poly.setStyle({ color: c_color, fillColor: c_color });
                }
                const alt = (typeof c_sector.layer_alt === 'number') ? ` · ${c_sector.layer_alt}m` : '';
                const pct = (typeof c_cov?.pct === 'number') ? ` · ${c_cov.pct}%` : '';
                const orphan = (c_cov?.orphan === true) ? ' · orphan' : '';
                const takeover = (c_cov?.takeover !== null && c_cov?.takeover !== undefined)
                    ? ` → ${c_cov.takeover.by}` : '';
                c_sec.poly.bindTooltip(`#${c_sector.index} ${c_party ?? ''}${alt}${pct}${orphan}${takeover}`,
                    { sticky: true, permanent: true, opacity: 0.6 });

                if (c_sec.lane_sig !== c_sig) {
                    c_sec.lane_sig = c_sig;
                    this.fn_syncSectorLanes(p_map, c_sec, c_alloc.aid, c_sector, c_cov, c_color);
                }
            }
        }
        this.fn_pruneGroup(this.m_sectors, c_seen, (s) => {
            this.fn_removeLeaflet(s.poly);
            for (const lane of s.lanes.values()) this.fn_removeLeaflet(lane);
        });
    }

    /** the sector's regenerated lanes; solid once the lane id is in the
     *  coverage's done set, dashed while open. */
    fn_syncSectorLanes(p_map, p_sec, p_aid, p_sector, p_cov, p_color) {
        const c_seen = new Set();
        const c_done = new Set(Array.isArray(p_cov?.done) ? p_cov.done : []);
        const r = js_allocCoord.fn_sectorLanes(p_aid, p_sector.index);
        if (r.ok === true && Array.isArray(r.items)) {
            const c_ends = {};
            for (const it of r.items) {
                const m = /^(lane\d+)_([ab])$/.exec(typeof it?.tag === 'string' ? it.tag : '');
                if (m === null || !Array.isArray(it.pos)) continue;
                (c_ends[m[1]] ??= {})[m[2]] = it.pos;
            }
            for (const [lane, ends] of Object.entries(c_ends)) {
                if (ends.a === undefined || ends.b === undefined) continue;
                const c_a = fn_pos(ends.a);
                const c_b = fn_pos(ends.b);
                if (c_a === null || c_b === null) continue;
                c_seen.add(lane);
                const c_isDone = c_done.has(lane);
                let c_line = p_sec.lanes.get(lane);
                if (c_line === undefined) {
                    c_line = L.polyline([c_a, c_b], {
                        color: p_color, pmIgnore: true, interactive: false,
                    }).addTo(p_map);
                    p_sec.lanes.set(lane, c_line);
                }
                c_line.setLatLngs([c_a, c_b]);
                c_line.setStyle({
                    color: p_color,
                    opacity: c_isDone === true ? 0.85 : 0.55,
                    weight: c_isDone === true ? 3 : 2,
                    dashArray: c_isDone === true ? null : '6 6',
                });
            }
        }
        for (const [lane, line] of p_sec.lanes) {
            if (c_seen.has(lane) === true) continue;
            this.fn_removeLeaflet(line);
            p_sec.lanes.delete(lane);
        }
    }
}

export const js_runMapLayer = new CRunMapLayer();
