/**
 * TASK-P6-03 — anchorPreview: the template anchor preview the Map tab
 * draws for a selected template mission.
 *
 * "A signal here, n searchers" — the operator drags the anchor and the
 * preview runs the SAME pure pipeline the vehicles and the P5-06 checks
 * run: the compiled package template (compile.ts), fn_allocAssign for the
 * sector partition (alloc/assign.ts — alloc_vectors.json conformant),
 * then fn_instantiate per sector (instantiate.ts — inst_vectors.json
 * conformant, the same items/hash the vehicle would journal).
 *
 * Deterministic: no clock, no DOM, no session. Simulated bidder homes
 * default to the 20 m centroid grid the verifier samples use
 * (P5-06 / jsc_ctrl_template_preview), overridden by bound unit homes
 * when the caller has them. The output carries a drawn-geometry hash —
 * the preview hash equals what the same inputs produce anywhere else.
 *
 * The anchor is the trigger target's position: a synthetic detection
 * event ({id:'preview', src:'gcs'}) fires the template's trigger; `n`
 * is the fleet size (1..allocate.max_n), `unc_m` the target uncertainty.
 */
import { fn_centroid, fn_project, type LatLng } from '../geo/geoCore';
import { fn_canonicalJson } from '../canonicalJson';
import { fn_sha256Hex } from '../sha256';
import {
    fn_allocAssign, type AllocBid,
} from '../alloc/assign';
import {
    fn_buildInstCtx, fn_evalTemplateExpr, fn_instantiate, fn_instRouteM,
    type InstCtx,
} from '../instantiate';
import type { Package, PackageTemplate } from '../types';
import type { SepPeer } from '../separation';

/** preview ETA speed fallback when the package carries no params.speed. */
export const ANCHOR_PREVIEW_DEFAULT_SPEED_MPS = 5;

/** a simulated or bound bidder the preview allocates across. */
export interface PreviewBidder {
    /** bidder party id (real bound party or 'prev-N'). */
    party: string;
    /** [lat, lng, alt_rel_m] — the home the preview's transit legs start at. */
    pos: [number, number, number];
    /** battery % (0..100). */
    bat: number;
    /** precheck-relevant flags (idle/priority like an AllocBid). */
    cur_prio?: number;
    idle?: boolean;
}

export interface AnchorPreviewIn {
    /** the role's compiled package (fn_rolePackage / compileOperation). */
    pkg: Package;
    /** template mission id inside pkg.templates. */
    mission: string;
    /** the trigger target position the operator dropped. */
    anchor: LatLng;
    /** detection class (default 'person'). */
    cls?: string;
    /** target uncertainty radius, metres (default 0). */
    unc_m?: number;
    /** fleet size to split across (default allocate.max_n; no-allocate = 1). */
    n?: number;
    /** explicit bidders (bound units' homes); absent → the 20 m grid. */
    bidders?: PreviewBidder[];
    /** ETA speed, m/s (default ANCHOR_PREVIEW_DEFAULT_SPEED_MPS). */
    speed_mps?: number;
}

/** one generated item as drawn (its tag marks lane/transit legs). */
export interface AnchorDrawItem {
    k: string;
    pos: LatLng | 'here';
    /** resolved draw position ('here' → the bidder's pos). */
    at: LatLng;
    alt: number;
    tag: string;
    /** 'climb_first'/'dest' — drawn as a transit leg. */
    transit: boolean;
}

export interface AnchorSectorDraw {
    index: number;
    party: string;
    layer: number;
    layer_alt: number;
    /** the sector polygon (empty for an unallocated preview). */
    poly: LatLng[];
    items: AnchorDrawItem[];
    route_m: number;
    eta_s: number;
    /** 'sha256:'+… the instantiated FC items hash — the vehicle's journal hash. */
    hash?: string;
    error?: string;
    /** peers within the climb's horizontal bubble (SEP_NEAR_AT_CLIMB space). */
    near_at_climb: string[];
    once_key?: string | null;
}

export interface AnchorPreviewOut {
    ok: boolean;
    /** pipeline failure, verbatim (the vehicle-journal text). */
    error?: string;
    trigger: string;
    anchor: LatLng;
    cls: string;
    unc_m: number;
    n: number;
    bidders: PreviewBidder[];
    /** the effective split region (region ∩ clip) when allocated. */
    region?: LatLng[];
    sectors: AnchorSectorDraw[];
    items_total: number;
    route_m: number;
    eta_s: number;
    /** 'sha256:' + canonical JSON of the drawn geometry — determinism check. */
    hash: string;
    warnings: string[];
    /** P4B-07 — the alloc layer-limit note when free layers shrank n. */
    layer_limit?: { wanted: number; free: number };
}

/** bidders at 20 m spacing around p_ref — the sampled-fleet default. */
export function fn_defaultBidders(p_n: number, p_ref: LatLng): PreviewBidder[] {
    const proj = fn_project(p_ref);
    const out: PreviewBidder[] = [];
    for (let i = 0; i < p_n; ++i) {
        const h = proj.toLla([((i % 5) - 2) * 20, Math.floor(i / 5) * 20]);
        out.push({ party: `prev-${i}`, pos: [h[0], h[1], 0], bat: 90, cur_prio: 0, idle: true });
    }
    return out;
}

/** allocate.region/clip evaluation: 'op.area', an inline polygon or a
 *  "${…}" expression. */
function fn_allocPoly(p_src: string | LatLng[] | undefined, p_ctx: InstCtx, p_area: LatLng[] | null)
    : LatLng[] | null {
    if (p_src === undefined || p_src === '') return null;
    if (p_src === 'op.area') return p_area;
    if (Array.isArray(p_src)) return p_src;
    const r = fn_evalTemplateExpr(p_src, p_ctx);
    return (r.ok === true && Array.isArray(r.value)) ? (r.value as LatLng[]) : null;
}

/** the drawn position of one generated item ('here' → the bidder pos). */
function fn_drawItem(p_item: { k: string; pos: LatLng | 'here'; alt: number; tag: string },
    p_self: LatLng): AnchorDrawItem {
    const at: LatLng = (p_item.pos === 'here')
        ? [p_self[0], p_self[1]] : [p_item.pos[0], p_item.pos[1]];
    return {
        k: p_item.k, pos: p_item.pos, at, alt: p_item.alt, tag: p_item.tag,
        transit: p_item.tag === 'climb_first' || p_item.tag === 'dest',
    };
}

/** the drawn-geometry hash — canonical over everything the map paints. */
export function fn_anchorDrawHash(p_out: {
    region?: LatLng[];
    sectors: { index: number; party: string; layer: number; layer_alt: number;
        poly: LatLng[]; items: AnchorDrawItem[] }[];
}): string {
    return 'sha256:' + fn_sha256Hex(fn_canonicalJson({
        region: p_out.region ?? null,
        sectors: p_out.sectors.map((s) => ({
            index: s.index, party: s.party, layer: s.layer, layer_alt: s.layer_alt,
            poly: s.poly, items: s.items,
        })),
    }));
}

/**
 * Run the preview. `p_in.pkg` is the role's compiled package (the caller
 * compiles once per op/role — the same compileOperation output deploy
 * produces). Every failure arrives verbatim: template alloc errors,
 * expression failures (EXPR_ERR) and generator failures (GEN_ERR) are the
 * texts the vehicle journal would show.
 */
export function fn_anchorPreview(p_in: AnchorPreviewIn): AnchorPreviewOut {
    const c_pkg = p_in.pkg;
    const c_mission = p_in.mission;
    const c_anchor: LatLng = [p_in.anchor[0], p_in.anchor[1]];
    const c_cls = p_in.cls ?? 'person';
    const c_unc = (typeof p_in.unc_m === 'number' && p_in.unc_m >= 0) ? p_in.unc_m : 0;
    const c_speed = (typeof p_in.speed_mps === 'number' && p_in.speed_mps > 0)
        ? p_in.speed_mps : ANCHOR_PREVIEW_DEFAULT_SPEED_MPS;
    const c_fail = (p_error: string, p_extra?: Partial<AnchorPreviewOut>): AnchorPreviewOut => ({
        ok: false, error: p_error, trigger: '', anchor: c_anchor, cls: c_cls, unc_m: c_unc,
        n: 0, bidders: [], sectors: [], items_total: 0, route_m: 0, eta_s: 0,
        hash: '', warnings: [], ...p_extra,
    });
    if (c_pkg === null || c_pkg === undefined) {
        return c_fail('no package — the role did not compile');
    }
    const c_template: PackageTemplate | undefined = c_pkg.templates?.[c_mission];
    if (c_template === undefined) {
        return c_fail(`no template '${c_mission}' in role '${c_pkg.role}'`);
    }
    const c_trigger = (c_template.trigger.type === 'event')
        ? c_template.trigger.event : 'manual';

    // the synthetic detection the template fires on (P4B-04's preview form)
    const c_tid = 'preview';
    const c_event = {
        id: 'preview', n: c_trigger, src: 'gcs', t: 0, tgt: c_tid,
        p: { tid: c_tid, cls: c_cls, pos: c_anchor, unc_m: c_unc, conf: 1 },
    };
    const c_target = {
        tid: c_tid, cls: c_cls, pos: c_anchor, unc_m: c_unc,
        conf: 1, st: 'candidate', members: [c_tid], srcs: ['gcs'],
    };
    const c_opCtx = {
        area: c_pkg.area ?? null, params: c_pkg.params ?? null,
        alt_layers: c_pkg.alt_layers ?? null,
    };

    /* ---- bidders ---------------------------------------------------- */

    const c_alloc = c_template.allocate;
    const c_nWanted = (c_alloc !== undefined)
        ? Math.max(1, Math.min(p_in.n ?? c_alloc.max_n, c_alloc.max_n))
        : 1;
    const c_bidders = (Array.isArray(p_in.bidders) && p_in.bidders.length > 0)
        ? p_in.bidders
        : fn_defaultBidders(Math.max(c_nWanted, 1),
            fn_centroid(c_pkg.area ?? [c_anchor]));
    const c_warnings: string[] = [];

    /* ---- allocation ------------------------------------------------- */

    let c_sectorSpecs: { index: number; poly: LatLng[]; party: string; layer: number; layer_alt: number }[] = [];
    let c_region: LatLng[] | undefined;
    let c_layerLimit: { wanted: number; free: number } | undefined;

    if (c_alloc !== undefined) {
        // the alloc ctx has no alloc.* root — region/clip never see it
        const c_preCtx = fn_buildInstCtx({
            event: c_event, target: c_target,
            self: {
                pos: c_bidders[0].pos, bat: c_bidders[0].bat, role: c_pkg.role,
                party: c_bidders[0].party, alt_layer: c_pkg.role_layer ?? 0,
                start: c_pkg.role_start ?? null, auto_launch: c_pkg.auto_launch === true,
            },
            op: c_opCtx,
        });
        const c_evalRegion = fn_allocPoly(c_alloc.region, c_preCtx, c_pkg.area ?? null);
        if (c_evalRegion === null || c_evalRegion.length < 3) {
            return c_fail(`alloc: region did not evaluate to a polygon`,
                { trigger: c_trigger, bidders: c_bidders, n: c_nWanted });
        }
        const c_clip = fn_allocPoly(c_alloc.clip, c_preCtx, c_pkg.area ?? null);
        const c_bids: AllocBid[] = c_bidders.map((b) => ({
            party: b.party, pos: b.pos, bat: b.bat,
            cur_prio: b.cur_prio ?? 0, idle: b.idle ?? true,
        }));
        const c_assign = fn_allocAssign({
            bids: c_bids, region: c_evalRegion, clip: c_clip,
            split: c_alloc.split, max_n: c_nWanted,
            alt_layers: c_pkg.alt_layers ?? null,
            reserved: c_pkg.reserved_layers ?? [],
        });
        if (c_assign.ok !== true || c_assign.assign === undefined) {
            return c_fail(`alloc: ${c_assign.error ?? 'allocation failed'}`,
                { trigger: c_trigger, bidders: c_bidders, n: c_nWanted });
        }
        c_sectorSpecs = c_assign.assign.sectors;
        c_region = c_assign.assign.region;
        c_layerLimit = c_assign.assign.layer_limit;
    } else {
        c_sectorSpecs = [{
            index: 0, poly: [], party: c_bidders[0].party,
            layer: c_pkg.role_layer ?? 0,
            layer_alt: (c_pkg.alt_layers !== null && c_pkg.alt_layers !== undefined
                && typeof c_pkg.alt_layers.base === 'number'
                && typeof c_pkg.alt_layers.step === 'number'
                && typeof c_pkg.role_layer === 'number')
                ? c_pkg.alt_layers.base + c_pkg.role_layer * c_pkg.alt_layers.step
                : 0,
        }];
    }

    /* ---- per-sector instantiation ------------------------------------ */

    const c_peers: SepPeer[] = c_bidders.map((b) => ({
        party: b.party, pos: b.pos, age_ms: 0,
    }));
    const c_sectors: AnchorSectorDraw[] = [];
    let c_itemsTotal = 0;
    let c_routeM = 0;
    for (const sc of c_sectorSpecs) {
        const c_bidder = c_bidders.find((b) => b.party === sc.party) ?? c_bidders[0];
        const c_self = {
            pos: c_bidder.pos, bat: c_bidder.bat, role: c_pkg.role,
            party: sc.party, alt_layer: sc.layer,
            start: c_pkg.role_start ?? null,
            auto_launch: c_pkg.auto_launch === true,
            layer_alt: sc.layer_alt,
        };
        const c_ctx = fn_buildInstCtx({
            event: c_event, target: c_target, self: c_self, op: c_opCtx,
            alloc: (c_alloc !== undefined)
                ? { sector: sc.poly, index: sc.index, n: c_sectorSpecs.length, layer: sc.layer, layer_alt: sc.layer_alt }
                : null,
            peers: c_peers.filter((p) => p.party !== sc.party),
        });
        const c_res = fn_instantiate(c_mission, c_template, c_ctx, []);
        if (c_res.ok !== true) {
            c_sectors.push({
                index: sc.index, party: sc.party, layer: sc.layer,
                layer_alt: sc.layer_alt, poly: sc.poly, items: [],
                route_m: 0, eta_s: 0, near_at_climb: [],
                error: ('skip' in c_res)
                    ? `skipped: ${c_res.skip}${c_res.error !== undefined ? ` ${c_res.error}` : ''}`
                    : c_res.error,
            });
            continue;
        }
        const c_items = c_res.gen_items.map((it) => fn_drawItem(it, [c_bidder.pos[0], c_bidder.pos[1]]));
        const c_route = fn_instRouteM(c_res.gen_items, c_ctx);
        c_itemsTotal += c_res.gen_items.length;
        c_routeM += c_route;
        c_warnings.push(...c_res.warnings);
        c_sectors.push({
            index: sc.index, party: sc.party, layer: sc.layer,
            layer_alt: sc.layer_alt, poly: sc.poly, items: c_items,
            route_m: c_route, eta_s: c_route / c_speed, hash: c_res.hash,
            near_at_climb: c_res.near_at_climb, once_key: c_res.once_key,
        });
    }

    const c_out: AnchorPreviewOut = {
        ok: true, trigger: c_trigger, anchor: c_anchor, cls: c_cls, unc_m: c_unc,
        n: c_sectorSpecs.length, bidders: c_bidders, region: c_region,
        sectors: c_sectors, items_total: c_itemsTotal, route_m: c_routeM,
        eta_s: c_routeM / c_speed, hash: '', warnings: c_warnings,
        layer_limit: c_layerLimit,
    };
    c_out.hash = fn_anchorDrawHash(c_out);
    return c_out;
}
