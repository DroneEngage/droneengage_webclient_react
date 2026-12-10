/**
 * TASK-P4B-04 — template instantiation: context builder + the pure
 * pipeline that turns a compiled PackageTemplate + an evaluation context
 * into a dynamic segment (FC items + manifest rows + hash).
 *
 * This is the SAME logic the de_comm twin
 * (src/de_mission_supervisor/inst/de_inst.*) implements; both are pinned
 * by the shared conformance vectors
 *   src/js/core/mission/test/__fixtures__/inst_vectors.json
 * (synced to de_comm src/test/fixtures/ by sync_fixtures.sh). Everything
 * here is pure and deterministic — no DOM, no session state, no clock —
 * so the GCS preview hash equals the vehicle's journaled hash byte for
 * byte.
 *
 * Pipeline order (spec TASK-P4B-04 §Instantiation, errors journal the
 * named code, never FAULT):
 *   when        -> false => skip 'when'; expr error => skip 'when_error' (EXPR_ERR)
 *   once_per    -> key already used this run => skip 'once' (ONCE_SKIP)
 *   precheck[i] -> not true => skip 'precheck' (SKIP precheck <i>)
 *   approval    -> not 'auto' => skip 'approval' (APPROVAL_REQUIRED)
 *   gen         -> params evaluated (${…} against ctx), then fn_generate;
 *                  any failure => error (GEN_ERR / EXPR_ERR)
 *   transit     -> P4B-07: a transit template prepends wp('here',
 *                  layer_alt) + wp(first point, layer_alt) — climb first,
 *                  then horizontal; alive peers inside min_hsep_m are
 *                  reported in near_at_climb (SEP_NEAR_AT_CLIMB)
 *   map         -> GenItem -> FcItem (Phase-1 encodings, 'here' = the
 *                  vehicle's position at instantiation per the P4B-03
 *                  SITL result, accept default 5 m), then post_items
 *   rows        -> 'gen.*' seq rows, each_point 'action' at_seq rows on
 *                  every generated wp/loiter, post_rows shifted behind
 *   hash        -> 'sha256:' + SHA-256 over the canonical JSON of items
 *
 * 'here' note: GenItem pos 'here' resolves to ctx.self.pos[0..1] — the
 * vehicle's position at instantiation time. When self.pos is unknown the
 * items carry lat/lng 0, the same "current position" encoding the
 * compiled end block (post_items) already relies on (TASK-04 SITL 5b).
 */

import { fn_canonicalJson } from './canonicalJson';
import { fn_sha256Hex } from './sha256';
import { fn_evalExpr, fn_isExpr, fn_parseExpr, type ExprCtx, type ExprEvalResult, type ExprValue } from './expr/expr';
import { fn_dist, fn_roundM } from './geo/geoCore';
import { fn_generate, type GenItem } from './geo/generators';
import { fn_sepNearHorizontal, type SepPeer } from './separation';
import {
    MAV_CMD_NAV_WAYPOINT,
    MAV_CMD_NAV_LOITER_TURNS,
    MAV_CMD_NAV_LOITER_TIME,
    MAV_CMD_NAV_LAND,
    MAV_CMD_NAV_TAKEOFF,
    MAV_FRAME_GLOBAL_RELATIVE_ALT,
} from './mavConst';
import type { FcItem, ManifestRow, PackageTemplate } from './types';

/** default waypoint acceptance radius (Phase-1 DEFAULT_ACCEPT_RADIUS). */
export const INST_DEFAULT_ACCEPT_M = 5;

/* ------------------------------------------------------------------ *
 *  Context (spec §Context)                                            *
 * ------------------------------------------------------------------ */

/** the triggering envelope: {id, n, p, src, t, tgt} — extra keys pass through. */
export type InstEvent = Record<string, unknown> | null;
/** world-model entry for the target (null when none). */
export type InstTarget = Record<string, unknown> | null;
/**
 * this vehicle: {pos:[lat,lng,alt], bat, role, party, alt_layer}.
 * P4B-09 — a ground-standby role also carries {start:'ground',
 * auto_launch:true, layer_alt?}: auto_launch prepends a takeoff GenItem
 * at instantiation; layer_alt is its resolved reserved-layer altitude.
 */
export type InstSelf = Record<string, unknown> | null;
/** operation data: {area, params, alt_layers?}. */
export type InstOp = Record<string, unknown> | null;

/**
 * P4B-05 — the alloc.* root: present only while instantiating an
 * allocated template. {sector:[[lat,lng],...], index, n, layer, layer_alt}.
 */
export type InstAlloc = Record<string, unknown> | null;

/**
 * P4B-07 — the peers.* root: the roster snapshot at instantiation
 * ([{party, pos:[lat,lng,alt], age_ms, is_static?}]). Drives the
 * SEP_NEAR_AT_CLIMB check the climb-first transit runs.
 */
export type InstPeers = SepPeer[] | null;

/** the evaluation context expressions run against (roots: event/target/self/op/alloc/peers). */
export interface InstCtx {
    event: InstEvent;
    target: InstTarget;
    self: InstSelf;
    op: InstOp;
    alloc: InstAlloc;
    peers: InstPeers;
}

/**
 * Build the evaluation context. `p_in.target` wins when given; otherwise
 * the world-model entry is looked up by `event.p.tid` or `event.tgt` in
 * `p_in.targets` (a WmTarget[] table or a tid->entry map) — null when
 * there is no match, per spec ("null if none").
 */
export function fn_buildInstCtx(p_in: {
    event?: InstEvent;
    target?: InstTarget;
    targets?: Record<string, unknown>[] | Record<string, Record<string, unknown>>;
    self?: InstSelf;
    op?: InstOp;
    alloc?: InstAlloc;
    peers?: InstPeers;
}): InstCtx {
    const event = p_in.event ?? null;
    let target = p_in.target ?? null;
    if (target === null && event !== null) {
        const tid = fn_eventTid(event);
        if (tid !== '') {
            const t = p_in.targets;
            if (Array.isArray(t)) {
                target = t.find((x) => x !== null && typeof x === 'object' && x.tid === tid) ?? null;
            } else if (t !== null && typeof t === 'object') {
                const hit = (t as Record<string, Record<string, unknown>>)[tid];
                target = hit ?? null;
            }
        }
    }
    return {
        event,
        target,
        self: p_in.self ?? null,
        op: p_in.op ?? null,
        alloc: p_in.alloc ?? null,
        peers: p_in.peers ?? null,
    };
}

/** the target id an envelope names: payload tid, else the envelope `tgt`. */
function fn_eventTid(p_event: Record<string, unknown>): string {
    const p = p_event.p;
    if (p !== null && typeof p === 'object' && typeof (p as Record<string, unknown>).tid === 'string') {
        return (p as Record<string, unknown>).tid as string;
    }
    if (typeof p_event.tgt === 'string') return p_event.tgt;
    return '';
}

/* ------------------------------------------------------------------ *
 *  Expression evaluation                                              *
 * ------------------------------------------------------------------ */

/**
 * Evaluate one template expression field: "${…}" fields use their inner
 * text; a bare string is evaluated as-is (validator belt). Returns the
 * evaluator result verbatim — callers map failures to their journal code.
 */
export function fn_evalTemplateExpr(p_src: string, p_ctx: InstCtx): ExprEvalResult {
    const inner = fn_isExpr(p_src) ? p_src.slice(2, -1) : p_src;
    const parsed = fn_parseExpr(inner);
    if (!parsed.ok) return parsed;
    return fn_evalExpr(parsed.ast, p_ctx as unknown as ExprCtx);
}

/** 'EXPR_ERR <code> <path>' — the journaled form of an expression failure. */
function fn_exprErr(p_r: { error: string; path: string }): string {
    return `EXPR_ERR ${p_r.error} ${p_r.path}`;
}

/* ------------------------------------------------------------------ *
 *  once_per (spec §Trigger evaluation 2)                              *
 * ------------------------------------------------------------------ */

/**
 * The dedup key a template firing consumes:
 *   'target' -> '<mission>|target|<tid>'   (ctx.target.tid, else event.p.tid, else event.tgt, else '')
 *   'event'  -> '<mission>|event|<eid>'    (the envelope id)
 *   'run'    -> '<mission>|run'
 * null when the trigger is not an event trigger or carries no once_per.
 */
export function fn_onceKey(p_mission: string, p_template: PackageTemplate, p_ctx: InstCtx): string | null {
    const t = p_template.trigger;
    if (t.type !== 'event' || t.once_per === undefined) return null;
    switch (t.once_per) {
        case 'target': {
            const tid = (p_ctx.target !== null && typeof p_ctx.target.tid === 'string')
                ? p_ctx.target.tid
                : (p_ctx.event !== null ? fn_eventTid(p_ctx.event) : '');
            return `${p_mission}|target|${tid}`;
        }
        case 'event': {
            const eid = (p_ctx.event !== null && typeof p_ctx.event.id === 'string')
                ? p_ctx.event.id : '';
            return `${p_mission}|event|${eid}`;
        }
        default:
            return `${p_mission}|run`;
    }
}

/* ------------------------------------------------------------------ *
 *  GenItem -> FcItem (Phase-1 encodings)                              *
 * ------------------------------------------------------------------ */

/** the FC position of a GenItem: 'here' -> the instantiation position
 *  (ctx.self.pos lat/lng; lat/lng 0 = "current position" when unknown). */
function fn_itemPos(p_item: GenItem, p_ctx: InstCtx): [number, number] {
    if (p_item.pos !== 'here') return [p_item.pos[0], p_item.pos[1]];
    const pos = p_ctx.self !== null ? p_ctx.self.pos : undefined;
    if (Array.isArray(pos) && pos.length >= 2
        && typeof pos[0] === 'number' && isFinite(pos[0])
        && typeof pos[1] === 'number' && isFinite(pos[1])) {
        return [pos[0], pos[1]];
    }
    return [0, 0];
}

/**
 * One generated item -> its FC mission item. Altitudes are relative
 * (MAV_FRAME_GLOBAL_RELATIVE_ALT); WAYPOINT carries the accept radius
 * (default 5 m); LAND altitude is 0 — the Phase-1 encodings verbatim.
 */
export function fn_genToFc(p_item: GenItem, p_ctx: InstCtx): FcItem {
    const [lat, lng] = fn_itemPos(p_item, p_ctx);
    const alt = p_item.alt;
    const p = p_item.p ?? {};
    switch (p_item.k) {
        case 'takeoff':
            return { c: MAV_CMD_NAV_TAKEOFF, ft: MAV_FRAME_GLOBAL_RELATIVE_ALT,
                mv: [0, 0, 0, 0, lat, lng, alt] };
        case 'wp':
            return { c: MAV_CMD_NAV_WAYPOINT, ft: MAV_FRAME_GLOBAL_RELATIVE_ALT,
                mv: [0, p.accept ?? INST_DEFAULT_ACCEPT_M, 0, 0, lat, lng, alt] };
        case 'loiter_turns':
            return { c: MAV_CMD_NAV_LOITER_TURNS, ft: MAV_FRAME_GLOBAL_RELATIVE_ALT,
                mv: [p.turns ?? 0, 0, p.radius ?? 0, 0, lat, lng, alt] };
        case 'loiter_time':
            return { c: MAV_CMD_NAV_LOITER_TIME, ft: MAV_FRAME_GLOBAL_RELATIVE_ALT,
                mv: [p.time ?? 0, 0, p.radius ?? 0, 0, lat, lng, alt] };
        default: // 'land'
            return { c: MAV_CMD_NAV_LAND, ft: MAV_FRAME_GLOBAL_RELATIVE_ALT,
                mv: [0, 0, 0, 0, lat, lng, 0] };
    }
}

/** manifest kind of a generated item ('gen.*' — the dynamic-segment kinds). */
function fn_genKind(p_item: GenItem): string {
    switch (p_item.k) {
        case 'takeoff': return 'gen.takeoff';
        case 'wp': return 'gen.wp';
        case 'loiter_turns':
        case 'loiter_time': return 'gen.loiter';
        default: return 'gen.land';
    }
}

/** each_point actions anchor on the items MISSION_ITEM_REACHED reports. */
function fn_isActionAnchor(p_item: GenItem): boolean {
    return p_item.k === 'wp' || p_item.k === 'loiter_turns' || p_item.k === 'loiter_time';
}

/* ------------------------------------------------------------------ *
 *  Result                                                             *
 * ------------------------------------------------------------------ */

export interface InstOk {
    ok: true;
    mission: string;
    /** '<mission>|<envelope id>' — the dynamic segment's identity. */
    instance_key: string;
    /** generated items + post_items — what the FC is sent and hashed. */
    items: FcItem[];
    /** the generated items the items came from (preview drawing). */
    gen_items: GenItem[];
    /** gen.* seq rows + each_point action rows + shifted post_rows. */
    rows: ManifestRow[];
    /** 'sha256:' + canonical-JSON hash of items. */
    hash: string;
    /** once_per key this activation consumes (null when none). */
    once_key: string | null;
    /** generator warnings (dropped lanes, …) — informational. */
    warnings: string[];
    /** P4B-07 — peers horizontally near the climb-first transit; the
     *  caller journals 'SEP_NEAR_AT_CLIMB <party>' per entry. */
    near_at_climb: string[];
}

export interface InstSkip {
    ok: false;
    /** 'when' | 'when_error' | 'once' | 'precheck' | 'approval'. */
    skip: 'when' | 'when_error' | 'once' | 'precheck' | 'approval';
    /** precheck index that failed. */
    index?: number;
    /** once_per key (present on 'once' and on ok). */
    once_key?: string;
    /** 'EXPR_ERR <code> <path>' on when_error / precheck expr failures. */
    error?: string;
}

export interface InstError {
    ok: false;
    /** 'EXPR_ERR <code> <path>' | 'GEN_ERR <generator message>'. */
    error: string;
}

export type InstResult = InstOk | InstSkip | InstError;

/* ------------------------------------------------------------------ *
 *  The pipeline                                                       *
 * ------------------------------------------------------------------ */

/**
 * Instantiate one template against ctx — the pure core the supervisor's
 * executor wraps (used_once keys are the caller's run state). Never
 * throws: every failure path returns a skip or an error result, matching
 * the journal outcomes of the spec.
 */
export function fn_instantiate(p_mission: string, p_template: PackageTemplate,
    p_ctx: InstCtx, p_usedOnce?: readonly string[]): InstResult {

    // 1. when — false or an expression error drops the candidate
    const trig = p_template.trigger;
    if (trig.type === 'event' && trig.when !== undefined) {
        const w = fn_evalTemplateExpr(trig.when, p_ctx);
        if (!w.ok) return { ok: false, skip: 'when_error', error: fn_exprErr(w) };
        if (w.value !== true) return { ok: false, skip: 'when' };
    }

    // 2. once_per — the key is consumed by a successful instantiation
    const onceKey = fn_onceKey(p_mission, p_template, p_ctx);
    if (onceKey !== null && (p_usedOnce ?? []).includes(onceKey)) {
        return { ok: false, skip: 'once', once_key: onceKey };
    }

    // 3. precheck — every expression must evaluate to true
    for (let i = 0; i < (p_template.precheck ?? []).length; ++i) {
        const r = fn_evalTemplateExpr(p_template.precheck[i], p_ctx);
        if (!r.ok) {
            return { ok: false, skip: 'precheck', index: i, error: fn_exprErr(r) };
        }
        if (r.value !== true) {
            return { ok: false, skip: 'precheck', index: i };
        }
    }

    // 4. approval — anything but 'auto' hands over to P4B-09 (skip here)
    if (p_template.approval !== 'auto') {
        return { ok: false, skip: 'approval', ...(onceKey !== null ? { once_key: onceKey } : {}) };
    }

    // 5. gen — evaluate ${…} params, then run the generator
    const params: Record<string, unknown> = {};
    const rawParams = p_template.gen.params ?? {};
    for (const key of Object.keys(rawParams)) {
        const v = rawParams[key];
        if (fn_isExpr(v)) {
            const r = fn_evalTemplateExpr(v as string, p_ctx);
            if (!r.ok) return { ok: false, error: fn_exprErr(r) };
            params[key] = r.value as ExprValue;
        } else {
            params[key] = v;
        }
    }
    let genItems: GenItem[];
    let warnings: string[] = [];
    try {
        const res = fn_generate(p_template.gen.type, params);
        genItems = res.items;
        warnings = res.warnings;
    } catch (e) {
        return { ok: false, error: `GEN_ERR ${e instanceof Error ? e.message : String(e)}` };
    }

    // 5b. P4B-07 — climb-first transit: an allocated template (or any
    //     carrying "transit": true) climbs in place to its layer before
    //     flying out. The prepended pair is the 'transit' generator's
    //     output verbatim: wp('here', alt) then wp(first point, alt).
    //     alt = the allocation's layer_alt, else the first item's own alt.
    const nearAtClimb: string[] = [];
    if (p_template.transit === true && genItems.length > 0) {
        const allocAlt = (p_ctx.alloc !== null && typeof p_ctx.alloc === 'object'
            && typeof p_ctx.alloc.layer_alt === 'number'
            && isFinite(p_ctx.alloc.layer_alt as number))
            ? p_ctx.alloc.layer_alt as number : genItems[0].alt;
        const transitAlt = fn_roundM(allocAlt);
        genItems = [
            { k: 'wp', pos: 'here', alt: transitAlt, tag: 'climb_first' },
            { k: 'wp', pos: genItems[0].pos, alt: transitAlt, tag: 'dest' },
            ...genItems,
        ];
        // an alive peer inside min_hsep horizontally at climb time is
        // journaled SEP_NEAR_AT_CLIMB by the caller — the climb still
        // runs, the layers differ
        const opParams = (p_ctx.op !== null && typeof p_ctx.op === 'object'
            && typeof p_ctx.op.params === 'object' && p_ctx.op.params !== null)
            ? p_ctx.op.params as Record<string, unknown> : {};
        const selfPos = (p_ctx.self !== null && typeof p_ctx.self === 'object')
            ? p_ctx.self.pos : undefined;
        const selfParty = (p_ctx.self !== null && typeof p_ctx.self === 'object')
            ? p_ctx.self.party : undefined;
        for (const near of fn_sepNearHorizontal(selfPos, selfParty,
            p_ctx.peers, opParams.min_hsep_m)) {
            nearAtClimb.push(near.party);
        }
    }

    // 5c. P4B-09 — controlled launch: a role with start:'ground' and
    //     auto_launch gets a takeoff item at the front of the segment
    //     (before the climb-first transit pair). Its altitude is the
    //     allocation's layer_alt, else the role's resolved reserved-layer
    //     altitude (self.layer_alt, or self.alt_layer indexed through
    //     op.alt_layers), else the first item's own alt.
    if (genItems.length > 0 && p_ctx.self !== null && typeof p_ctx.self === 'object') {
        const self = p_ctx.self;
        if (self.start === 'ground' && self.auto_launch === true) {
            let tkAlt: number | null = null;
            if (p_ctx.alloc !== null && typeof p_ctx.alloc === 'object' &&
                typeof p_ctx.alloc.layer_alt === 'number' &&
                isFinite(p_ctx.alloc.layer_alt as number)) {
                tkAlt = p_ctx.alloc.layer_alt as number;
            } else if (typeof self.layer_alt === 'number' && isFinite(self.layer_alt as number)) {
                tkAlt = self.layer_alt as number;
            } else {
                const layers = (p_ctx.op !== null && typeof p_ctx.op === 'object'
                    && typeof p_ctx.op.alt_layers === 'object' && p_ctx.op.alt_layers !== null)
                    ? p_ctx.op.alt_layers as Record<string, unknown> : null;
                if (layers !== null && typeof layers.base === 'number' &&
                    typeof layers.step === 'number' &&
                    typeof self.alt_layer === 'number' && self.alt_layer >= 0) {
                    tkAlt = (layers.base as number) + (self.alt_layer as number) * (layers.step as number);
                }
            }
            genItems = [{
                k: 'takeoff', pos: 'here',
                alt: fn_roundM(tkAlt ?? genItems[0].alt),
                tag: 'takeoff',
            }, ...genItems];
        }
    }

    // 6. map to FC items + the compiled end block
    const items: FcItem[] = genItems.map((it) => fn_genToFc(it, p_ctx));
    for (const post of p_template.post_items ?? []) items.push(post);

    // 7. manifest rows: 'gen:<tag>' seq rows, each_point actions on every
    //    wp/loiter, then post_rows shifted behind the generated items
    const rows: ManifestRow[] = [];
    for (let i = 0; i < genItems.length; ++i) {
        const it = genItems[i];
        const seq = i + 1;
        const step = 'gen:' + it.tag;
        rows.push({ seq, mission: p_mission, step, kind: fn_genKind(it) });
        if (!fn_isActionAnchor(it)) continue;
        for (const a of p_template.each_point?.actions ?? []) {
            const row: ManifestRow = {
                at_seq: seq, on: a.on, mission: p_mission, step, kind: 'action', do: a.do,
            };
            if (a.with !== undefined) {
                const w: Record<string, unknown> = {};
                for (const wkey of Object.keys(a.with)) {
                    const wv = a.with[wkey];
                    if (fn_isExpr(wv)) {
                        const r = fn_evalTemplateExpr(wv as string, p_ctx);
                        if (!r.ok) return { ok: false, error: fn_exprErr(r) };
                        w[wkey] = r.value as ExprValue;
                    } else {
                        w[wkey] = wv;
                    }
                }
                row.with = w;
            }
            if (a.approval !== undefined) row.approval = a.approval;
            // MP-0519 — dispatch-time guards ride the row verbatim; the
            // vehicle supervisor evaluates them when the anchor fires.
            if (a.precheck !== undefined) row.precheck = [...a.precheck];
            rows.push(row);
        }
    }
    for (const post of p_template.post_rows ?? []) {
        rows.push({ ...post, seq: genItems.length + (post.seq ?? 0) });
    }

    // 8. the dynamic segment
    const eid = (p_ctx.event !== null && typeof p_ctx.event.id === 'string') ? p_ctx.event.id : '0';
    return {
        ok: true,
        mission: p_mission,
        instance_key: `${p_mission}|${eid}`,
        items,
        gen_items: genItems,
        rows,
        hash: 'sha256:' + fn_sha256Hex(fn_canonicalJson(items)),
        once_key: onceKey,
        warnings,
        near_at_climb: nearAtClimb,
    };
}

/**
 * Route length of the generated items in metres — for the preview's
 * flight-time estimate ('here' items resolve through ctx like the FC
 * mapping; land/loiter points count once each).
 */
export function fn_instRouteM(p_items: GenItem[], p_ctx: InstCtx): number {
    let total = 0;
    let prev: [number, number] | null = null;
    for (const it of p_items) {
        if (it.k === 'loiter_turns' || it.k === 'loiter_time') continue;
        const pos = fn_itemPos(it, p_ctx);
        if (prev !== null) total += fn_dist(prev, pos);
        prev = pos;
    }
    return total;
}
