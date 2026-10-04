/**
 * TASK-P4B-04 — template preview: instantiate a compiled template
 * (package.templates) against a map point or a world-model target and
 * draw the generated dynamic segment on the map.
 *
 * The evaluation runs the SAME pure pipeline the vehicles run
 * (core/mission/instantiate.ts — twin of de_comm's inst/de_inst.*): when
 * -> once_per -> precheck -> approval -> gen, the Phase-1 FC encodings,
 * 'here' = self.pos at instantiation, and the canonical-JSON SHA-256 the
 * vehicle journals. What the map shows is therefore what the vehicle
 * would fly — the displayed hash is directly comparable with the
 * journaled segment hash.
 *
 * props:
 *   p_package        — the compiled de.package (needs .templates; area /
 *                      params / role / role_layer fill the ctx.op/self roots)
 *   p_selected_unit  — partyID of this tab's drone (self.pos/bat defaults)
 */

import React from 'react';
import L from 'leaflet';
import i18n from '../../../js/i18n.js';
import * as js_session from '../../../js/state/session.js';
import { js_leafletmap } from '../../../js/maps/js_leafletmap.js';
import { js_worldModel } from '../../../js/fleet/js_worldModel.js';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import {
    fn_buildInstCtx, fn_evalTemplateExpr, fn_instantiate, fn_instRouteM,
} from '../../../js/core/mission/instantiate';
import { fn_allocAssign } from '../../../js/core/mission/alloc/assign';
import { fn_centroid, fn_project } from '../../../js/core/mission/geo/geoCore';

/** preview styling (same palette family as geo/geoPreview.ts). */
const C_COLOR_TRACK = '#ffc107';
const C_COLOR_FIRST = '#00e676';
const C_COLOR_HERE = '#e040fb';
const C_DEFAULT_SPEED_MS = 5;     // op.params.speed fallback for the ETA

export class ClssTemplatePreview extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_templateId: '',
            m_targetSource: 'point',   // 'point' | 'wm'
            m_targetTid: '',
            m_targetCls: 'person',
            m_point: null,             // [lat,lng] picked on the map
            m_picking: false,
            m_selfLat: '',
            m_selfLng: '',
            m_selfAlt: '',
            m_selfBat: '',
            m_fleetN: '',              // allocated previews: bidders to split across ('' = max_n)
            m_caseSector: null,        // a finding's sector index, when the case names one
            m_result: null,            // last InstResult
            m_routeM: null,
        };
        this.key = Math.random().toString();
        this.m_layers = [];            // Leaflet layers the preview drew
        this.m_pickHandler = null;     // armed map click -> point
    }

    componentWillUnmount() {
        this.fn_disarmPick();
        this.fn_clearLayers();
    }

    fn_map() {
        return js_leafletmap.m_Map ?? null;
    }

    /** the compiled templates the select offers (mission id -> template). */
    fn_templates() {
        const c_templates = this.props.p_package?.templates;
        if (c_templates === null || c_templates === undefined) return {};
        return c_templates;
    }

    /** world-model targets of the active run (the 'wm' source options). */
    fn_wmTargets() {
        return js_worldModel.fn_targets();
    }

    /** remove every layer the last preview drew. */
    fn_clearLayers() {
        for (const layer of this.m_layers) layer.remove();
        this.m_layers = [];
    }

    fn_addLayer(p_map, p_layer) {
        p_layer.addTo(p_map);
        this.m_layers.push(p_layer);
    }

    /**
     * 'here' positions for DRAWING: self.pos when the operator gave it
     * (the same value the FC items encode), else the map centre as the
     * visual placeholder geoPreview uses.
     */
    fn_drawPos(p_item, p_selfPos) {
        if (p_item.pos !== 'here') return { pos: p_item.pos, here: false };
        if (p_selfPos !== null) return { pos: [p_selfPos[0], p_selfPos[1]], here: false };
        const c_map = this.fn_map();
        const c = c_map !== null ? c_map.getCenter() : { lat: 0, lng: 0 };
        return { pos: [c.lat, c.lng], here: true };
    }

    /**
     * Draw the generated items: numbered markers (index 1..n, matching
     * their FC seq) and the track polyline through the moving points —
     * the Leaflet approach of geo/geoPreview.ts, resolved through the
     * preview's own context instead of the console helper's map centre.
     */
    fn_draw(p_result, p_selfPos) {
        const c_map = this.fn_map();
        this.fn_clearLayers();
        if (c_map === null || p_result === null) return;

        const c_track = [];
        p_result.gen_items.forEach((item, i) => {
            const { pos, here } = this.fn_drawPos(item, p_selfPos);
            const c_moving = item.k !== 'loiter_turns' && item.k !== 'loiter_time';
            if (c_moving === true || here === false) c_track.push(pos);
            const c_color = here === true ? C_COLOR_HERE : (i === 0 ? C_COLOR_FIRST : C_COLOR_TRACK);
            const c_icon = L.divIcon({
                className: '',
                html: `<div style="background:${c_color};color:#111;border-radius:50%;` +
                    `width:18px;height:18px;line-height:18px;text-align:center;` +
                    `font-size:11px;font-weight:bold;border:1px solid #222">${i + 1}</div>`,
                iconSize: [18, 18],
                iconAnchor: [9, 9],
            });
            this.fn_addLayer(c_map, L.marker(pos, {
                icon: c_icon, pmIgnore: true, interactive: false,
            }).bindTooltip(`${i + 1}: ${item.k} ${item.tag} @${item.alt}m${here ? ' (here)' : ''}`));
        });
        if (c_track.length > 1) {
            this.fn_addLayer(c_map, L.polyline(c_track, {
                color: C_COLOR_TRACK, weight: 3, opacity: 0.9, dashArray: '4 6',
                pmIgnore: true, interactive: false,
            }));
        }
    }

    /**
     * Arm a one-shot map click as the target point ("pick a point on the
     * map"); pressing the button again disarms it.
     */
    fn_togglePick() {
        if (this.state.m_picking === true) {
            this.fn_disarmPick();
            this.setState({ m_picking: false });
            return;
        }
        const c_map = this.fn_map();
        if (c_map === null) return;
        this.m_pickHandler = (e) => {
            this.m_pickHandler = null;
            this.setState({
                m_picking: false,
                m_point: [e.latlng.lat, e.latlng.lng],
                m_targetSource: 'point',
            });
        };
        c_map.once('click', this.m_pickHandler);
        this.setState({ m_picking: true, m_targetSource: 'point' });
    }

    fn_disarmPick() {
        const c_map = this.fn_map();
        if (c_map !== null && this.m_pickHandler !== null) {
            c_map.off('click', this.m_pickHandler);
        }
        this.m_pickHandler = null;
    }

    /**
     * Fill the self.* inputs from the selected unit's live telemetry —
     * its reported position (relative alt) and remaining battery. Blank
     * inputs stay blank ('here' then encodes "current position" as 0,0).
     */
    fn_fillSelfFromUnit() {
        const c_unit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.p_selected_unit);
        if (c_unit === null || c_unit === undefined) return;
        const c_loc = c_unit.m_Nav_Info?.p_Location ?? {};
        const c_bat = c_unit.m_Power?._FCB?.p_Battery?.FCB_BatteryRemaining;
        this.setState({
            m_selfLat: (typeof c_loc.lat === 'number') ? String(c_loc.lat) : '',
            m_selfLng: (typeof c_loc.lng === 'number') ? String(c_loc.lng) : '',
            m_selfAlt: (typeof c_loc.alt_relative === 'number') ? String(c_loc.alt_relative) : '',
            m_selfBat: (typeof c_bat === 'number') ? String(c_bat) : '',
        });
    }

    /** the self.pos the inputs describe ([lat,lng,alt]) or null. */
    fn_selfPos() {
        const c_lat = parseFloat(this.state.m_selfLat);
        const c_lng = parseFloat(this.state.m_selfLng);
        if (!isFinite(c_lat) || !isFinite(c_lng)) return null;
        const c_alt = parseFloat(this.state.m_selfAlt);
        return [c_lat, c_lng, isFinite(c_alt) ? c_alt : 0];
    }

    /**
     * The event envelope + target the preview instantiates against:
     * a world-model target verbatim, or the picked/typed map point as a
     * synthetic detection of the chosen class.
     */
    fn_eventTarget() {
        const c_tid = 'preview';
        if (this.state.m_targetSource === 'wm') {
            const c_t = this.fn_wmTargets().find((t) => t.tid === this.state.m_targetTid);
            if (c_t === undefined) return null;
            return {
                target: c_t,
                event: {
                    id: 'preview', n: '', src: 'gcs', t: 0, tgt: c_t.tid,
                    p: { tid: c_t.tid, cls: c_t.cls, pos: c_t.pos, unc_m: c_t.unc_m, conf: c_t.conf },
                },
            };
        }
        if (this.state.m_point === null) return null;
        return {
            target: {
                tid: c_tid, cls: this.state.m_targetCls,
                pos: [this.state.m_point[0], this.state.m_point[1]],
                unc_m: 0, conf: 1, st: 'candidate', members: [c_tid], srcs: ['gcs'],
            },
            event: {
                id: 'preview', n: '', src: 'gcs', t: 0, tgt: c_tid,
                p: { tid: c_tid, cls: this.state.m_targetCls, pos: this.state.m_point },
            },
        };
    }

    /**
     * TASK-P5-06 — a verifier finding's "Preview this case" link lands
     * here (EE_templatePreviewCase): load the template, pin the target
     * to the counterexample anchor, set the fleet size (and the sector
     * when the finding names one) and run the preview.
     */
    fn_applyCase(p_case) {
        if (p_case === null || typeof p_case !== 'object') return;
        if (typeof p_case.template !== 'string') return;
        if (!Array.isArray(p_case.anchor) || p_case.anchor.length < 2) return;
        this.setState({
            m_templateId: p_case.template,
            m_targetSource: 'point',
            m_point: [p_case.anchor[0], p_case.anchor[1]],
            m_targetCls: (typeof p_case.cls === 'string') ? p_case.cls : this.state.m_targetCls,
            m_fleetN: (Number.isInteger(p_case.n) && p_case.n >= 1) ? String(p_case.n) : '',
            m_caseSector: (Number.isInteger(p_case.sector)) ? p_case.sector : null,
        }, () => this.fn_onRun());
    }

    /**
     * Evaluate an allocate polygon field ('op.area' | "${…}") — the same
     * fn_evalTemplateExpr path the runtime takes.
     */
    fn_allocPoly(p_src, p_ctx, p_area) {
        if (p_src === undefined || p_src === null || p_src === '') return null;
        if (p_src === 'op.area') return Array.isArray(p_area) ? p_area : null;
        const r = fn_evalTemplateExpr(p_src, p_ctx);
        return (r.ok === true && Array.isArray(r.value)) ? r.value : null;
    }

    /**
     * The alloc ctx for a split preview: run the REAL fn_allocAssign
     * (P4B-05) over p_n synthetic bidders — homes on the same 20 m
     * centroid spread the verifier samples — and take the sector the
     * case names (else the first bidder's).
     */
    fn_allocFor(p_template, p_preCtx, p_pkg) {
        const spec = p_template.allocate;
        if (spec === undefined || spec === null) return null;
        const n = (Number.isInteger(parseInt(this.state.m_fleetN, 10)) && parseInt(this.state.m_fleetN, 10) >= 1)
            ? parseInt(this.state.m_fleetN, 10) : spec.max_n;
        const c_area = Array.isArray(p_pkg.area) ? p_pkg.area : null;
        const c_ref = c_area !== null ? fn_centroid(c_area)
            : (this.state.m_point ?? [0, 0]);
        const proj = fn_project(c_ref);
        const bids = [];
        for (let i = 0; i < n; ++i) {
            const h = proj.toLla([((i % 5) - 2) * 20, Math.floor(i / 5) * 20]);
            bids.push({ party: `dyn-${i}`, pos: [h[0], h[1], 0], bat: 90, cur_prio: 0, idle: true });
        }
        const r = fn_allocAssign({
            bids,
            region: this.fn_allocPoly(spec.region, p_preCtx, c_area) ?? [],
            clip: this.fn_allocPoly(spec.clip, p_preCtx, c_area),
            split: spec.split,
            max_n: spec.max_n,
            alt_layers: p_pkg.alt_layers ?? null,
            reserved: p_pkg.reserved_layers ?? [],
        });
        if (r.ok !== true || r.assign === undefined) return { error: r.error ?? 'alloc failed' };
        const secs = r.assign.sectors;
        const wanted = this.state.m_caseSector;
        const sc = (wanted !== null ? secs.find((s) => s.index === wanted) : undefined)
            ?? secs.find((s) => s.party === 'dyn-0')
            ?? secs[0];
        if (sc === undefined) return { error: 'alloc produced no sector' };
        return {
            sector: sc.poly, index: sc.index, n: secs.length,
            layer: sc.layer, layer_alt: sc.layer_alt,
        };
    }

    /**
     * Run the shared pipeline: build the ctx (event envelope n = the
     * template's trigger event), instantiate, draw, and keep the result
     * for the metrics line. once_per starts fresh every run.
     */
    fn_onRun() {
        const c_pkg = this.props.p_package;
        const c_template = this.fn_templates()[this.state.m_templateId];
        if (c_template === undefined || c_pkg === null || c_pkg === undefined) return;
        const c_et = this.fn_eventTarget();
        if (c_et === null) return;
        c_et.event.n = (c_template.trigger.type === 'event') ? c_template.trigger.event : 'manual';

        const c_selfPos = this.fn_selfPos();
        const c_bat = parseFloat(this.state.m_selfBat);
        // P4B-09 — the ground-start context: the takeoff prepend resolves
        // its altitude from the role's reserved layer (base + idx*step)
        const c_layers = c_pkg.alt_layers;
        const c_layerAlt = (c_layers !== null && c_layers !== undefined &&
            typeof c_layers.base === 'number' && typeof c_layers.step === 'number' &&
            typeof c_pkg.role_layer === 'number')
            ? c_layers.base + c_pkg.role_layer * c_layers.step : null;
        const c_opCtx = {
            area: c_pkg.area ?? null, params: c_pkg.params ?? null,
            alt_layers: c_pkg.alt_layers ?? null,
        };
        const c_self = {
            ...(c_selfPos !== null ? { pos: c_selfPos } : {}),
            bat: isFinite(c_bat) ? c_bat : 0,
            role: c_pkg.role,
            party: this.props.p_selected_unit,
            alt_layer: c_pkg.role_layer ?? 0,
            start: c_pkg.role_start ?? null,
            auto_launch: c_pkg.auto_launch === true,
            layer_alt: c_layerAlt,
        };
        // P4B-05 — allocated templates need their sector: run the real
        // fn_allocAssign over the sampled fleet size (m_fleetN / max_n)
        // and instantiate the sector the case named
        let c_alloc = null;
        let c_allocError = null;
        if (c_template.allocate !== undefined && c_template.allocate !== null) {
            const c_preCtx = fn_buildInstCtx({
                event: c_et.event, target: c_et.target, self: c_self, op: c_opCtx,
            });
            const a = this.fn_allocFor(c_template, c_preCtx, c_pkg);
            if (a !== null && a.sector !== undefined) {
                c_alloc = a;
                c_self.alt_layer = a.layer;
                c_self.layer_alt = a.layer_alt;
            } else {
                c_allocError = a?.error ?? 'allocation failed';
            }
        }
        const c_ctx = fn_buildInstCtx({
            event: c_et.event,
            target: c_et.target,
            self: c_self,
            op: c_opCtx,
            alloc: c_alloc,
        });
        const c_result = (c_allocError !== null)
            ? { ok: false, error: `alloc: ${c_allocError}` }
            : fn_instantiate(this.state.m_templateId, c_template, c_ctx, []);

        // route/ETA over the drawn positions: 'here' resolves like the
        // FC items (self.pos), falling back to the map centre placeholder
        let c_route = null;
        if (c_result.ok === true) {
            this.fn_draw(c_result, c_selfPos);
            const c_drawCtx = (c_selfPos !== null) ? c_ctx
                : { ...c_ctx, self: { ...c_ctx.self, pos: this.fn_drawPos({ pos: 'here' }, null).pos } };
            c_route = fn_instRouteM(c_result.gen_items, c_drawCtx);
        } else {
            this.fn_clearLayers();
        }
        this.setState({ m_result: c_result, m_routeM: c_route });
    }

    render() {
        const t = (k, o) => i18n.t(k, { ns: 'opPanel', ...o });
        const c_templates = this.fn_templates();
        const c_ids = Object.keys(c_templates);
        const c_wmTargets = this.fn_wmTargets();
        const c_result = this.state.m_result;

        let v_result = null;
        if (c_result !== null) {
            if (c_result.ok === true) {
                const c_speed = Number(this.props.p_package?.params?.speed) > 0
                    ? Number(this.props.p_package.params.speed) : C_DEFAULT_SPEED_MS;
                const c_eta = (this.state.m_routeM !== null) ? this.state.m_routeM / c_speed : null;
                v_result = (
                    <div className="mt-1" data-role="tpl-preview-result">
                        <span className="text-success" data-role="tpl-preview-items">
                            {`${c_result.items.length} ${t('tplItems')}`}
                        </span>
                        {this.state.m_routeM !== null && (
                            <span className="text-muted ms-2">
                                {`${t('tplPathM')} ${Math.round(this.state.m_routeM)} m · ${t('tplEta')} ${Math.round(c_eta)} s @${c_speed} m/s`}
                            </span>
                        )}
                        <div className="text-muted" data-role="tpl-preview-hash">{c_result.hash}</div>
                        {c_result.once_key !== null && (
                            <div className="text-muted">{`once_key ${c_result.once_key}`}</div>
                        )}
                        {c_result.warnings.map((w, i) => (
                            <div key={'tplw' + i} className="text-warning">{w}</div>
                        ))}
                    </div>
                );
            } else if ('skip' in c_result) {
                v_result = (
                    <div className="mt-1 text-warning" data-role="tpl-preview-skip">
                        {`${t('tplSkipped')}: ${c_result.skip}` +
                            (c_result.index !== undefined ? ` [${c_result.index}]` : '') +
                            (c_result.once_key !== undefined ? ` ${c_result.once_key}` : '')}
                        {c_result.error !== undefined && (
                            <div className="text-danger" data-role="tpl-preview-error">{c_result.error}</div>
                        )}
                    </div>
                );
            } else {
                v_result = (
                    <div className="mt-1 text-danger" data-role="tpl-preview-error">{c_result.error}</div>
                );
            }
        }

        return (
            <div key={'optpl' + this.key} className="css_margin_top_small" style={{ fontSize: '12px' }}
                data-role="template-preview">
                <EventBridge eventName={js_event.EE_worldModelChanged} onEvent={() => this.forceUpdate()} />
                <EventBridge eventName={js_event.EE_templatePreviewCase} onEvent={(c) => this.fn_applyCase(c)} />
                <div className="d-flex flex-wrap align-items-center gap-1 mb-1">
                    <strong className="txt-theme-aware">{t('tplPreview')}</strong>
                    <span className="text-muted">{t('tplPreviewTip')}</span>
                </div>
                {c_ids.length === 0 && (
                    <div className="text-muted" data-role="tpl-no-templates">{t('tplNoTemplates')}</div>
                )}
                {c_ids.length > 0 && (
                    <React.Fragment>
                        <div className="d-flex flex-wrap align-items-center gap-1 mb-1">
                            <select className="form-select form-select-sm w-auto txt-theme-aware bg-dark"
                                data-role="tpl-select" value={this.state.m_templateId}
                                title={t('tplTemplateTip')}
                                onChange={(e) => this.setState({ m_templateId: e.target.value, m_result: null })}>
                                <option value="">{t('tplTemplate')}</option>
                                {c_ids.map((id) => (
                                    <option key={id} value={id}>{id}</option>
                                ))}
                            </select>
                            <select className="form-select form-select-sm w-auto txt-theme-aware bg-dark"
                                data-role="tpl-target-source" value={this.state.m_targetSource}
                                title={t('tplTargetTip')}
                                onChange={(e) => this.setState({ m_targetSource: e.target.value, m_result: null })}>
                                <option value="point">{t('tplTargetPoint')}</option>
                                <option value="wm">{t('tplTargetWm')}</option>
                            </select>
                            {this.state.m_targetSource === 'wm' && (
                                <select className="form-select form-select-sm w-auto txt-theme-aware bg-dark"
                                    data-role="tpl-wm-target" value={this.state.m_targetTid}
                                    title={t('tplTargetWmTip')}
                                    onChange={(e) => this.setState({ m_targetTid: e.target.value, m_result: null })}>
                                    <option value="">{t('tplTarget')}</option>
                                    {c_wmTargets.map((tg) => (
                                        <option key={tg.tid} value={tg.tid}>{`${tg.tid} (${tg.cls})`}</option>
                                    ))}
                                </select>
                            )}
                            {this.state.m_targetSource === 'wm' && c_wmTargets.length === 0 && (
                                <span className="text-muted" data-role="tpl-no-wm">{t('tplNoWmTargets')}</span>
                            )}
                            {this.state.m_targetSource === 'point' && (
                                <React.Fragment>
                                    <button type="button"
                                        className={'btn btn-sm ' + (this.state.m_picking === true ? 'btn-warning' : 'btn-outline-info')}
                                        data-role="tpl-pick" title={t('tplPickPointTip')}
                                        onClick={() => this.fn_togglePick()}>
                                        {this.state.m_picking === true ? t('tplPicking') : t('tplPickPoint')}
                                    </button>
                                    {this.state.m_point !== null && (
                                        <span className="text-muted" data-role="tpl-point">
                                            {`${this.state.m_point[0].toFixed(6)}, ${this.state.m_point[1].toFixed(6)}`}
                                        </span>
                                    )}
                                    <input className="form-control form-control-sm txt-theme-aware bg-dark"
                                        style={{ width: '72px' }} type="text" data-role="tpl-cls"
                                        value={this.state.m_targetCls} title={t('tplClsTip')}
                                        onChange={(e) => this.setState({ m_targetCls: e.target.value, m_result: null })} />
                                </React.Fragment>
                            )}
                        </div>
                        <div className="d-flex flex-wrap align-items-center gap-1 mb-1" title={t('tplSelfTip')}>
                            <span className="text-muted">self.pos</span>
                            <input className="form-control form-control-sm txt-theme-aware bg-dark"
                                style={{ width: '88px' }} type="number" step="any" placeholder="lat"
                                data-role="tpl-self-lat" value={this.state.m_selfLat}
                                onChange={(e) => this.setState({ m_selfLat: e.target.value })} />
                            <input className="form-control form-control-sm txt-theme-aware bg-dark"
                                style={{ width: '88px' }} type="number" step="any" placeholder="lng"
                                data-role="tpl-self-lng" value={this.state.m_selfLng}
                                onChange={(e) => this.setState({ m_selfLng: e.target.value })} />
                            <input className="form-control form-control-sm txt-theme-aware bg-dark"
                                style={{ width: '64px' }} type="number" step="any" placeholder="alt m"
                                data-role="tpl-self-alt" value={this.state.m_selfAlt}
                                onChange={(e) => this.setState({ m_selfAlt: e.target.value })} />
                            <span className="text-muted">bat %</span>
                            <input className="form-control form-control-sm txt-theme-aware bg-dark"
                                style={{ width: '64px' }} type="number" step="1" min="0" max="100"
                                data-role="tpl-self-bat" value={this.state.m_selfBat}
                                onChange={(e) => this.setState({ m_selfBat: e.target.value })} />
                            <button type="button" className="btn btn-outline-secondary btn-sm"
                                data-role="tpl-from-unit" title={t('tplFromUnitTip')}
                                disabled={this.props.p_selected_unit === null || this.props.p_selected_unit === undefined
                                    || this.props.p_selected_unit === ''}
                                onClick={() => this.fn_fillSelfFromUnit()}>{t('tplFromUnit')}</button>
                            {(c_templates[this.state.m_templateId]?.allocate !== undefined) && (
                                <React.Fragment>
                                    <span className="text-muted">n</span>
                                    <input className="form-control form-control-sm txt-theme-aware bg-dark"
                                        style={{ width: '56px' }} type="number" step="1" min="1"
                                        data-role="tpl-fleet-n" value={this.state.m_fleetN}
                                        placeholder={String(c_templates[this.state.m_templateId].allocate.max_n)}
                                        title={t('tplFleetN')}
                                        onChange={(e) => this.setState({ m_fleetN: e.target.value, m_result: null })} />
                                </React.Fragment>
                            )}
                            <button type="button" className="btn btn-success btn-sm"
                                data-role="tpl-run" title={t('tplRunTip')}
                                disabled={this.state.m_templateId === '' || this.fn_eventTarget() === null}
                                onClick={() => this.fn_onRun()}>{t('tplRun')}</button>
                            <button type="button" className="btn btn-outline-secondary btn-sm"
                                data-role="tpl-clear" title={t('tplClearTip')}
                                disabled={this.m_layers.length === 0 && c_result === null}
                                onClick={() => { this.fn_clearLayers(); this.setState({ m_result: null, m_routeM: null }); }}>
                                {t('tplClear')}</button>
                        </div>
                        {v_result}
                    </React.Fragment>
                )}
            </div>
        );
    }
}
