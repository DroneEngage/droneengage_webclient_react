/**
 * TASK-P5-06 — dynamic-template property checks (P5-S6).
 *
 * Templates produce geometry at runtime, so the verifier cannot check
 * "the" plan — it SAMPLES instead. For every compiled template the
 * sampler walks a deterministic grid:
 *
 *   anchors  — op.area vertices, edge midpoints, the centroid, one
 *              point 50 m OUTSIDE each edge midpoint (targets outside
 *              the area happen) and N uniform interior points seeded
 *              from ctx.seed / the op hash (N = ctx.dynamic.anchors,
 *              default 20 — the live editor passes 8);
 *   targets  — target-bearing triggers (sys.target_* / declared
 *              detections / payload.tgt) sample the target fields:
 *              cls = the class the `when` pins (else every declared
 *              target class), unc_m in {5, 50, 400}, conf = 0.9, pos =
 *              the anchor; non-target event payloads take their
 *              declared types (number = 0, geo = the anchor, …);
 *   fleet    — allocated templates run n = 1..max_n bidders through the
 *              real fn_allocAssign (P4B-05), then each winning bidder
 *              instantiates its own sector. Homes come from ctx.fleet
 *              (else a deterministic 20 m spread at the centroid).
 *
 * Every sample runs the SAME pure pipeline the runtime runs — the
 * P4B-04 instantiator (expressions P4B-02, generators P4B-03, layers
 * P4B-07) — never a reimplementation. A failing sample is reported as
 * a reproducible counterexample: `data` carries {anchor, n, seed,
 * template, sample_index, cls?, unc_m?} plus `preview` the findings
 * panel turns into a "Preview this case" link (P4B-04 preview).
 *
 *   DYN-001  error    every expression (when, precheck, gen.params,
 *                     allocate.*, each_point/sensor do.with) evaluates
 *                     without error — a `when` that is false is fine
 *   DYN-002  error    the generator/allocator succeeds and yields
 *                     <= 400 items; no lane shorter than 2*accept
 *                     unless listed in `warnings`
 *   DYN-003  error    every generated point inside op.area and the
 *                     applicable fences (P5-04 helpers); the transit
 *                     leg home -> first point crosses no keep-outside
 *   DYN-004  error    split sectors pairwise disjoint (< 1 m^2) and
 *                     covering region ∩ clip (< 0.1 % uncovered)
 *   DYN-005  warning  fewer free layers than n (the allocation shrinks)
 *   DYN-006  warning  a unit's worst instantiated mission exceeds its
 *                     estimated endurance — the worst sample reported
 *   DYN-007  warning  `when`/`precheck` false for EVERY sample — the
 *                     template can never fire
 *   DYN-008  error    two runs of one sample hash differently —
 *                     non-determinism in the TS pipeline
 *
 * These checks are OFF the debounced live-verify path (decision V5):
 * every rule declares needs:['dynamic'] so they only run when the
 * caller opts in — "Check templates" in a Worker and the deploy/CI
 * verify (scripts/verify-op.js always sets it). The sampler runs once
 * per (op, ctx) and all eight rules share the report through a WeakMap
 * keyed on the ctx object a fn_verifyOperation call hands every rule.
 *
 * `ctx.dynamic.mock` is the documented test seam for properties the
 * real pipeline can never produce ('overlap' perturbs a split sector,
 * 'nondet' perturbs a second-run hash) — the rules guard regressions
 * and TS<->C++ drift, so the fixtures exercise the CHECK, not the
 * pipeline.
 *
 * Pure module — no DOM, no network, no clock; the input is never
 * mutated. Same input -> same findings in the same order.
 */

import { fn_allocAssign, type AllocBid } from '../alloc/assign';
import { fn_isExpr, fn_parseExpr, fn_exprRoots, type ExprNode } from '../expr/expr';
import {
    fn_areaM2Xy, fn_centroid, fn_containsXySimple, fn_dist, fn_offset,
    fn_polyToEnu, fn_project, fn_clipXy, type LatLng, type Xy,
} from '../geo/geoCore';
import type { GenItem } from '../geo/generators';
import {
    fn_buildInstCtx, fn_evalTemplateExpr, fn_instantiate,
    type InstCtx,
} from '../instantiate';
import { fn_runOpHash } from '../runOpHash';
import { fn_missionIsSensor } from '../validate';
import {
    fn_airframeFor, fn_homeLeg, fn_rolePackage, fn_roleVehicle,
} from './estimate';
import { fn_fencePointOk, fn_fenceSegOk } from './geometry';
import { fn_registerRule } from './registry';
import {
    SYS_EVENT_PAYLOADS,
    type EventDecl, type OpFence, type Operation, type Package,
    type PackageTemplate, type SensorStep, type Trigger,
} from '../types';
import type { Airframe, FindingSeed, VerifyCtx } from './types';

export const DYN_EXPR_RULE = 'DYN-001';
export const DYN_GEN_RULE = 'DYN-002';
export const DYN_GEO_RULE = 'DYN-003';
export const DYN_SECTORS_RULE = 'DYN-004';
export const DYN_LAYERS_RULE = 'DYN-005';
export const DYN_ENDURANCE_RULE = 'DYN-006';
export const DYN_DEAD_RULE = 'DYN-007';
export const DYN_DET_RULE = 'DYN-008';

/** generated-item cap the generators enforce (GEO_MAX_ITEMS). */
const DYN_MAX_ITEMS = 400;
/** sampled target uncertainties, metres (spec). */
const DYN_UNC_M = [5, 50, 400];
/** sampled target confidence (spec). */
const DYN_CONF = 0.9;
/** sampled self battery percent — a healthy bidder, not a limit case. */
const DYN_BAT = 90;
/** how far outside each edge midpoint the extra anchors sit, metres. */
const DYN_OUTSIDE_M = 50;
/** bidder homes spread this far apart at the centroid (spec), metres. */
const DYN_HOME_SPREAD_M = 20;
/** DYN-004 pairwise-overlap tolerance, m^2. */
const DYN_OVERLAP_M2 = 1;
/** DYN-004 uncovered-share ceiling (spec: 0.1 %). */
const DYN_UNCOVERED_PCT = 0.1;
/** findings cap per rule — the first counterexamples are enough. */
const DYN_MAX_FINDINGS = 10;
/** fleet-size ceiling for allocated sampling (max_n beyond it is silly). */
const DYN_MAX_N = 16;

/* ------------------------------------------------------------------ *
 *  Deterministic anchors + seeds                                       *
 * ------------------------------------------------------------------ */

/** mulberry32 — the tiny seeded PRNG the uniform anchors use. */
function fn_mulberry32(p_seed: number): () => number {
    let a = p_seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * The sample seed: ctx.seed when given, else the first 8 hex digits of
 * the op hash (spec). Deterministic either way.
 */
export function fn_dynSeed(p_op: Operation, p_ctx: VerifyCtx): number {
    if (typeof p_ctx.seed === 'number' && isFinite(p_ctx.seed)) {
        return p_ctx.seed >>> 0;
    }
    try {
        // MP-0437/D10 — the run identity is the seed source
        return parseInt(fn_runOpHash(p_op).slice(7, 15), 16) >>> 0;
    } catch (e) {
        return 0;
    }
}

/**
 * The anchor set: the area's vertices, every edge midpoint, the
 * centroid, one point DYN_OUTSIDE_M metres outside each edge midpoint,
 * then p_uniform seeded uniform interior points (rejection sampling in
 * the bbox — the area is convex so it converges fast).
 */
export function fn_dynAnchors(p_area: LatLng[], p_uniform: number,
    p_rand: () => number): LatLng[] {
    const out: LatLng[] = p_area.map((p) => [p[0], p[1]] as LatLng);
    const centroid = fn_centroid(p_area);
    for (let i = 0; i < p_area.length; ++i) {
        const a = p_area[i];
        const b = p_area[(i + 1) % p_area.length];
        const mid: LatLng = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        out.push(mid);
        // outward = the edge normal in local ENU pointing away from the centroid
        const proj = fn_project(mid);
        const ae = proj.toEnu(a);
        const be = proj.toEnu(b);
        const ce = proj.toEnu(centroid);
        let nx = be[1] - ae[1];
        let ny = -(be[0] - ae[0]);
        const len = Math.hypot(nx, ny);
        if (len < 1e-9) continue;
        nx /= len;
        ny /= len;
        if (nx * ce[0] + ny * ce[1] > 0) { nx = -nx; ny = -ny; }
        out.push(proj.toLla([nx * DYN_OUTSIDE_M, ny * DYN_OUTSIDE_M]));
    }
    out.push(centroid);
    if (p_uniform > 0) {
        const { proj, pts } = fn_polyToEnu(p_area);
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const p of pts) {
            if (p[0] < minX) minX = p[0];
            if (p[0] > maxX) maxX = p[0];
            if (p[1] < minY) minY = p[1];
            if (p[1] > maxY) maxY = p[1];
        }
        let placed = 0;
        let tries = 0;
        while (placed < p_uniform && tries < p_uniform * 50 + 50) {
            ++tries;
            const p: Xy = [
                minX + p_rand() * (maxX - minX),
                minY + p_rand() * (maxY - minY),
            ];
            if (fn_containsXySimple(pts, p)) {
                out.push(proj.toLla(p));
                ++placed;
            }
        }
    }
    return out;
}

/* ------------------------------------------------------------------ *
 *  Sample contexts                                                     *
 * ------------------------------------------------------------------ */

/** one sampled activation — the counterexample identity (spec `data`). */
interface DynSample {
    index: number;
    role: string;
    mission: string;
    anchor: LatLng;
    n: number;
    cls?: string;
    unc_m?: number;
}

/** target-bearing trigger event: sys.target_*, a detection or payload.tgt. */
export function fn_eventIsTarget(p_op: Operation, p_name: string): boolean {
    if (p_name.startsWith('sys.target_')) return true;
    const decl = p_op.events?.[p_name];
    return decl !== null && typeof decl === 'object'
        && (decl.target !== undefined
            || (decl.payload !== undefined && decl.payload.tgt !== undefined));
}

/** every declared target class of the operation (sorted, unique). */
export function fn_targetClasses(p_op: Operation): string[] {
    const out = new Set<string>();
    for (const decl of Object.values(p_op.events ?? {})) {
        if (decl !== null && typeof decl === 'object' && typeof decl.target === 'string') {
            out.add(decl.target);
        }
    }
    return [...out].sort();
}

/** the dotted path a member chain reads ('target.cls') or null. */
export function fn_memberPath(p_n: ExprNode): string | null {
    if (p_n.t === 'name') return p_n.n ?? null;
    if (p_n.t === 'member' && Array.isArray(p_n.a) && p_n.a.length === 1) {
        const base = fn_memberPath(p_n.a[0]);
        return (base !== null && p_n.n !== undefined) ? `${base}.${p_n.n}` : null;
    }
    return null;
}

/**
 * The target class a `when` pins: the unique string literal compared to
 * `target.cls` with ==. Returns null when nothing is pinned (or more
 * than one literal shows up — the sampler then walks every class).
 */
export function fn_pinnedCls(p_when: string | undefined): string | null {
    if (typeof p_when !== 'string' || !fn_isExpr(p_when)) return null;
    const parsed = fn_parseExpr(p_when.slice(2, -1));
    if (!parsed.ok) return null;
    const hits = new Set<string>();
    const walk = (n: ExprNode): void => {
        if (n.t === 'bin' && (n.op === '==' || n.op === '===') && Array.isArray(n.a)) {
            const [l, r] = n.a;
            const sides: [ExprNode, ExprNode][] = [[l, r], [r, l]];
            for (const [m, s] of sides) {
                if (fn_memberPath(m) === 'target.cls' && s.t === 'str' && typeof s.v === 'string') {
                    hits.add(s.v);
                }
            }
        }
        if (n.a !== undefined) for (const c of n.a) walk(c);
    };
    walk(parsed.ast);
    return hits.size === 1 ? [...hits][0] : null;
}

/** every expr source a template carries, tagged with its doc path. */
interface DynExprField {
    path: string;
    src: string;
    /** true when the expression may legitimately read the alloc.* root. */
    postAlloc: boolean;
}

function fn_tplExprFields(p_tpl: PackageTemplate): DynExprField[] {
    const out: DynExprField[] = [];
    const allocated = p_tpl.allocate !== undefined;
    if (p_tpl.trigger.type === 'event' && typeof p_tpl.trigger.when === 'string') {
        out.push({ path: 'trigger.when', src: p_tpl.trigger.when, postAlloc: false });
    }
    (p_tpl.precheck ?? []).forEach((src, i) => {
        if (typeof src === 'string') out.push({ path: `precheck[${i}]`, src, postAlloc: false });
    });
    const alloc = p_tpl.allocate;
    if (alloc !== undefined) {
        for (const k of ['region', 'clip', 'split', 'max_n', 'bid_window_s'] as const) {
            const v = alloc[k];
            if (fn_isExpr(v)) out.push({ path: `allocate.${k}`, src: v as string, postAlloc: false });
        }
    }
    for (const [k, v] of Object.entries(p_tpl.gen.params ?? {})) {
        if (fn_isExpr(v)) out.push({ path: `gen.params.${k}`, src: v as string, postAlloc: allocated });
    }
    (p_tpl.each_point?.actions ?? []).forEach((a, i) => {
        for (const [k, v] of Object.entries(a.with ?? {})) {
            if (fn_isExpr(v)) {
                out.push({ path: `each_point.actions[${i}].with.${k}`, src: v as string, postAlloc: allocated });
            }
        }
    });
    return out;
}

/** the roots a template's expressions read — drives the sample axes. */
function fn_tplRoots(p_fields: DynExprField[]): Set<string> {
    const roots = new Set<string>();
    for (const f of p_fields) {
        const inner = fn_isExpr(f.src) ? f.src.slice(2, -1) : f.src;
        const parsed = fn_parseExpr(inner);
        if (parsed.ok) for (const r of fn_exprRoots(parsed.ast)) roots.add(r);
    }
    return roots;
}

/** declared payload defaults: number = 0, geo = the anchor (spec). */
function fn_payloadValue(p_type: string, p_anchor: LatLng): unknown {
    switch (p_type) {
        case 'geo': return [p_anchor[0], p_anchor[1]];
        case 'number': return 0;
        case 'boolean': return false;
        default: return '';
    }
}

/** the event envelope a sample activates the trigger with. */
function fn_sampleEvent(p_op: Operation, p_sample: DynSample,
    p_name: string, p_tid: string): Record<string, unknown> {
    const decl: EventDecl | undefined = p_op.events?.[p_name];
    const types = decl?.payload ?? SYS_EVENT_PAYLOADS[p_name] ?? {};
    const p: Record<string, unknown> = {};
    for (const [f, t] of Object.entries(types)) {
        p[f] = fn_payloadValue(t, p_sample.anchor);
    }
    if (fn_eventIsTarget(p_op, p_name)) {
        p.tid = p_tid;
        if (p_sample.cls !== undefined) p.cls = p_sample.cls;
        p.pos = [p_sample.anchor[0], p_sample.anchor[1]];
        if (p_sample.unc_m !== undefined) p.unc_m = p_sample.unc_m;
        p.conf = DYN_CONF;
    }
    return {
        id: `dyn-${p_sample.index}`, n: p_name, src: 'dyn', t: 0,
        ...(p.tid !== undefined ? { tgt: p.tid } : {}), p,
    };
}

/** the world-model target a sample activation resolves. */
function fn_sampleTarget(p_sample: DynSample, p_tid: string): Record<string, unknown> {
    return {
        tid: p_tid,
        cls: p_sample.cls ?? 'target',
        pos: [p_sample.anchor[0], p_sample.anchor[1]],
        unc_m: p_sample.unc_m ?? 0,
        conf: DYN_CONF,
        st: 'candidate',
        members: [p_tid],
        srcs: ['dyn'],
    };
}

/** n bidder homes: ctx.fleet first, then the 20 m centroid spread. */
function fn_sampleHomes(p_op: Operation, p_ctx: VerifyCtx, p_role: string,
    p_n: number, p_centroid: LatLng): LatLng[] {
    const homes: LatLng[] = [];
    for (const unit of p_ctx.binding?.[p_role] ?? []) {
        const h = p_ctx.fleet?.[unit]?.home;
        if (Array.isArray(h) && h.length >= 2
            && typeof h[0] === 'number' && typeof h[1] === 'number') {
            homes.push([h[0], h[1]]);
        }
    }
    const proj = fn_project(p_centroid);
    while (homes.length < p_n) {
        const i = homes.length;
        homes.push(proj.toLla([((i % 5) - 2) * DYN_HOME_SPREAD_M, Math.floor(i / 5) * DYN_HOME_SPREAD_M]));
    }
    return homes.slice(0, p_n);
}

/** every role's reserved layer index — the coordinator's `reserved` input. */
function fn_reservedLayers(p_op: Operation): number[] {
    const out: number[] = [];
    for (const role of Object.values(p_op.roles ?? {})) {
        if (role !== null && typeof role === 'object' && typeof role.layer === 'number') {
            out.push(role.layer);
        }
    }
    return out;
}

/* ------------------------------------------------------------------ *
 *  The report                                                          *
 * ------------------------------------------------------------------ */

export interface DynReport {
    /** rule id -> the finding seeds that rule emits. */
    seeds: Record<string, FindingSeed[]>;
    /** (anchor x cls x unc x n) samples evaluated. */
    samples: number;
    /** fn_instantiate calls made (x2 per sample for DYN-008). */
    instantiations: number;
    /** the seed the grid ran under. */
    seed: number;
    /** true when the op carries no templates and no sensor expressions. */
    empty: boolean;
}

/* eslint-disable no-unused-vars -- declaration signatures only */
interface DynEmitter {
    add(p_rule: string, p_seed: FindingSeed): void;
    data(p_sample: DynSample, p_extra?: Record<string, unknown>): Record<string, unknown>;
}
/** the finding-data builder helpers share — a sample + extra fields. */
type DynDataFn = (p_x?: Record<string, unknown>) => Record<string, unknown>;
/* eslint-enable no-unused-vars */

/** one emitter per report — dedups seeds and stamps the counterexample data. */
function fn_emitter(p_seeds: Record<string, FindingSeed[]>): DynEmitter {
    const seen = new Set<string>();
    return {
        add(rule, seed) {
            // one finding per distinct DEFECT — the same failure at 30
            // samples is still one defect; the data keeps the first
            // counterexample (reproducible) and the cap note says how
            // many more the grid saw
            const key = rule + '|' + JSON.stringify([seed.sev, seed.path, seed.msg]);
            if (seen.has(key)) return;
            seen.add(key);
            (p_seeds[rule] = p_seeds[rule] ?? []).push(seed);
        },
        data(sample, extra) {
            return {
                anchor: sample.anchor, n: sample.n,
                template: `${sample.role}.${sample.mission}`,
                sample_index: sample.index,
                ...(sample.cls !== undefined ? { cls: sample.cls } : {}),
                ...(sample.unc_m !== undefined ? { unc_m: sample.unc_m } : {}),
                preview: {
                    role: sample.role, template: sample.mission,
                    anchor: sample.anchor, n: sample.n,
                    ...(sample.cls !== undefined ? { cls: sample.cls } : {}),
                    ...(extra?.unit !== undefined ? { unit: extra.unit } : {}),
                    ...(extra?.sector !== undefined ? { sector: extra.sector } : {}),
                },
            };
        },
    };
}

/** one expression's doc path -> the eval error (undefined = clean). */
type DynExprErrors = { field: string; error: string }[];

/** evaluate one "${…}" source; returns the journaled error or null. */
function fn_evalErr(p_src: string, p_ctx: InstCtx): string | null {
    const r = fn_evalTemplateExpr(p_src, p_ctx);
    return r.ok ? null : `EXPR_ERR ${r.error} ${r.path}`;
}

/**
 * DE-0005 — the polygon a '@name' ref points at on a bound op: the
 * resolve pass substitutes these before compile (resolve.ts), but the
 * verifier sees the bound document — so read the bound geometry out of
 * `op.places[name].points`. Null when the ref is not a bound polygon
 * (unbound declaration, wrong kind, missing place).
 */
function fn_placePoly(p_op: Operation, p_ref: unknown): LatLng[] | null {
    if (typeof p_ref !== 'string' || !p_ref.startsWith('@')) return null;
    const place = p_op.places?.[p_ref.slice(1)];
    if (place?.type === 'polygon' && Array.isArray(place.points) && place.points.length >= 3) {
        return place.points as LatLng[];
    }
    return null;
}

/** evaluate an allocate.* poly field: 'op.area', '@name' (DE-0005), an
 *  inline polygon, "${…}" or absent. */
function fn_evalPoly(p_src: unknown, p_ctx: InstCtx, p_area: LatLng[] | null, p_op: Operation): {
    ok: boolean; poly?: LatLng[]; error?: string;
} {
    if (p_src === undefined || p_src === null || p_src === '') return { ok: true };
    if (p_src === 'op.area') {
        return (p_area !== null) ? { ok: true, poly: p_area }
            : { ok: false, error: "alloc: 'op.area' needs a declared op area" };
    }
    const placed = fn_placePoly(p_op, p_src);
    if (placed !== null) return { ok: true, poly: placed };
    if (typeof p_src === 'string' && p_src.startsWith('@')) {
        return { ok: false, error: `alloc: place '${p_src}' has no bound polygon` };
    }
    if (Array.isArray(p_src) && p_src.length >= 3 && p_src.every((p) =>
        Array.isArray(p) && p.length === 2
        && typeof (p as unknown[])[0] === 'number' && typeof (p as unknown[])[1] === 'number')) {
        return { ok: true, poly: (p_src as unknown[][]).map((p) => [p[0] as number, p[1] as number] as LatLng) };
    }
    if (fn_isExpr(p_src)) {
        const r = fn_evalTemplateExpr(p_src as string, p_ctx);
        if (!r.ok) return { ok: false, error: `EXPR_ERR ${r.error} ${r.path}` };
        const v = r.value;
        if (Array.isArray(v) && v.length >= 3 && v.every((p) =>
            Array.isArray(p) && p.length === 2
            && typeof (p as unknown[])[0] === 'number' && typeof (p as unknown[])[1] === 'number')) {
            return { ok: true, poly: (v as unknown[][]).map((p) => [p[0] as number, p[1] as number] as LatLng) };
        }
        return { ok: false, error: 'alloc: region/clip expression did not produce a polygon' };
    }
    return { ok: false, error: 'alloc: region/clip must be an expression, op.area, a @name place or an inline polygon' };
}

/** evaluate an allocate.* scalar (split / max_n) — a literal or expr. */
function fn_evalScalar(p_src: unknown, p_ctx: InstCtx): { ok: boolean; value?: unknown; error?: string } {
    if (fn_isExpr(p_src)) {
        const r = fn_evalTemplateExpr(p_src as string, p_ctx);
        if (!r.ok) return { ok: false, error: `EXPR_ERR ${r.error} ${r.path}` };
        return { ok: true, value: r.value };
    }
    return { ok: true, value: p_src };
}

/** the resolved position of a GenItem ('here' -> self.pos, else 0,0). */
function fn_itemLla(p_item: GenItem, p_ctx: InstCtx): LatLng {
    if (p_item.pos !== 'here') return [p_item.pos[0], p_item.pos[1]];
    const pos = p_ctx.self !== null ? p_ctx.self.pos : undefined;
    return (Array.isArray(pos) && pos.length >= 2
        && typeof pos[0] === 'number' && typeof pos[1] === 'number')
        ? [pos[0], pos[1]] : [0, 0];
}

/** the fences applying to one role (ctx overrides op.fences). */
function fn_dynRoleFences(p_op: Operation, p_ctx: VerifyCtx, p_role: string): OpFence[] {
    return (p_ctx.fences ?? p_op.fences ?? []).filter((f) => f !== null
        && typeof f === 'object' && (f.roles === undefined || f.roles.includes(p_role)));
}

/* ------------------------------------------------------------------ *
 *  DYN-006 — the generated-mission endurance estimate                  *
 * ------------------------------------------------------------------ */

/**
 * Estimated endurance-seconds of one instantiated body: legs at cruise,
 * verticals at climb/sink, loiters at their dwell (x hover_factor),
 * then the worst-case RTL home from the last position — the same model
 * and defaults as P5-05 (ESTIMATES.md).
 */
function fn_genCostS(p_items: GenItem[], p_ctx: InstCtx, p_home: LatLng,
    p_af: Airframe): number {
    const cruise = p_af.cruise_mps > 0 ? p_af.cruise_mps : 1;
    let t = 0;
    let pos: LatLng = [p_home[0], p_home[1]];
    let alt = 0;
    for (const it of p_items) {
        const to = fn_itemLla(it, p_ctx);
        if (it.k === 'loiter_turns') {
            const r = it.p?.radius ?? 0;
            t += (2 * Math.PI * r * (it.p?.turns ?? 0)) / cruise * p_af.hover_factor;
            continue;
        }
        t += fn_dist(pos, to) / cruise;
        pos = to;
        const dAlt = it.alt - alt;
        if (dAlt !== 0) {
            const rate = dAlt > 0 ? p_af.climb_mps : p_af.sink_mps;
            t += rate > 0 ? Math.abs(dAlt) / rate : 0;
            alt = it.alt;
        }
        if (it.k === 'loiter_time') {
            t += (it.p?.time ?? 0) * p_af.hover_factor;
        }
    }
    t += fn_homeLeg(p_af, pos, alt, p_home).t_s;
    return t;
}

/* ------------------------------------------------------------------ *
 *  The sampler                                                         *
 * ------------------------------------------------------------------ */

/** compile one role's package for sampling (null = could not compile). */
function fn_dynPkg(p_op: Operation, p_role: string, p_ctx: VerifyCtx): { pkg: Package | null; cls: ReturnType<typeof fn_roleVehicle> } {
    const cls = fn_roleVehicle(p_op, p_role, p_ctx);
    return { pkg: cls === 'static' ? null : fn_rolePackage(p_op, p_role, cls), cls };
}

/**
 * Run the whole sample grid over the operation's templates (and sensor
 * `do.with` expressions) and bucket the findings per rule id. Called
 * once per (op, ctx) — the eight DYN rules share it.
 */
function fn_dynCompute(p_op: Operation, p_ctx: VerifyCtx): DynReport {
    const seeds: Record<string, FindingSeed[]> = {};
    const emit = fn_emitter(seeds);
    const dyn = p_ctx.dynamic ?? {};
    const seed = fn_dynSeed(p_op, p_ctx);
    const rand = fn_mulberry32(seed);
    /* DE-0005 — op.area may be an inline polygon (resolved op) or a
     * '@name' ref to a bound op.places polygon (editor-time doc). */
    const area = (Array.isArray(p_op.area) && p_op.area.length >= 3)
        ? (p_op.area as LatLng[])
        : fn_placePoly(p_op, p_op.area);
    const anchors = area !== null
        ? fn_dynAnchors(area, dyn.anchors ?? 20, rand)
        : [];
    const centroid = area !== null ? fn_centroid(area)
        : [0, 0] as LatLng;
    const areaEnu = area !== null ? fn_polyToEnu(area) : null;
    const reserved = fn_reservedLayers(p_op);
    const classes = fn_targetClasses(p_op);
    let samples = 0;
    let instantiations = 0;
    let sawWork = false;

    const sampleData = (s: DynSample, extra?: Record<string, unknown>): Record<string, unknown> =>
        ({ ...emit.data(s, extra), seed, ...(extra ?? {}) });

    const exprErrors = (s: DynSample, errs: DynExprErrors, path: string, role: string, mid: string,
        data?: DynDataFn): void => {
        const d = data ?? ((x?: Record<string, unknown>) => sampleData(s, x));
        for (const e of errs) {
            emit.add(DYN_EXPR_RULE, {
                sev: 'error', path: `${path}.${e.field}`,
                where: { role, mission: mid },
                msg: `expression '${e.field}' fails: ${e.error}`,
                data: d(),
            });
        }
    };

    for (const [role, lib] of Object.entries(p_op.missions ?? {})) {
        const missions = lib ?? {};
        const tids = Object.keys(missions).filter((mid) => missions[mid]?.gen !== undefined);
        const sensorExprMids = Object.keys(missions).filter((mid) => {
            const m = missions[mid];
            return m !== null && typeof m === 'object' && m.gen === undefined
                && fn_missionIsSensor(m);
        });
        if (tids.length === 0 && sensorExprMids.length === 0) continue;
        sawWork = sawWork || tids.length > 0;
        const { pkg, cls } = fn_dynPkg(p_op, role, p_ctx);
        const { af } = fn_airframeFor(p_op, role, p_ctx.binding?.[role]?.[0], cls, p_ctx);
        const available_s = af.endurance_s * (1 - af.reserve_pct);

        /* ---- templates: the full sample grid ---- */
        for (const mid of tids.sort()) {
            const mpath = `missions.${role}.${mid}`;
            const tpl: PackageTemplate | undefined = pkg?.templates?.[mid];
            if (tpl === undefined) {
                emit.add(DYN_GEN_RULE, {
                    sev: 'error', path: mpath, where: { role, mission: mid },
                    msg: `role '${role}' could not be compiled for sampling`,
                    data: { template: `${role}.${mid}`, seed },
                });
                continue;
            }
            const fields = fn_tplExprFields(tpl);
            const roots = fn_tplRoots(fields);
            const anchored = roots.has('event') || roots.has('target');
            const tplAnchors = anchored
                ? (anchors.length > 0 ? anchors : [centroid])
                : [centroid];
            if (anchored && area === null) {
                emit.add(DYN_EXPR_RULE, {
                    sev: 'info', path: mpath, where: { role, mission: mid },
                    msg: `template '${mid}' sampled at the origin only — no op.area to anchor over`,
                    data: { template: `${role}.${mid}`, seed },
                });
            }
            const trig: Trigger = tpl.trigger;
            const isEvent = trig.type === 'event';
            const eventName = trig.type === 'event' ? trig.event : '';
            const targetBearing = isEvent && fn_eventIsTarget(p_op, eventName);
            const pinned = targetBearing
                ? fn_pinnedCls(trig.type === 'event' ? trig.when : undefined) : null;
            const declCls = targetBearing ? p_op.events?.[eventName]?.target : undefined;
            const clsList: (string | undefined)[] = targetBearing
                ? (pinned !== null ? [pinned]
                    : declCls !== undefined ? [declCls]
                        : (classes.length > 0 ? classes : ['target']))
                : [undefined];
            const uncList: (number | undefined)[] = targetBearing ? [...DYN_UNC_M] : [undefined];
            const allocated = tpl.allocate !== undefined;

            // DYN-007 accumulators — a template that can never fire
            let runnable = 0;
            let sawWhenFalse = false;
            let lastSample: DynSample | null = null;
            const precheckFalse = new Set<number>();
            // DYN-006 — the worst sample seen so far
            let worst: { cost: number; s: DynSample } | null = null;

            const maxNList = (s: DynSample, preCtx: InstCtx): number[] => {
                if (!allocated) return [1];
                const r = fn_evalScalar(tpl.allocate?.max_n, preCtx);
                if (r.ok !== true) return [1];
                const v = r.value;
                const n = (typeof v === 'number' && Number.isInteger(v) && v >= 1)
                    ? Math.min(v, DYN_MAX_N) : 1;
                const out: number[] = [];
                for (let i = 1; i <= n; ++i) out.push(i);
                return out;
            };

            for (const anchor of tplAnchors) {
                for (const clsS of clsList) {
                    for (const unc of uncList) {
                        /* ---- evaluate the n range once per (anchor,cls,unc) ---- */
                        const s0: DynSample = {
                            index: samples, role, mission: mid,
                            anchor, n: 1,
                            ...(clsS !== undefined ? { cls: clsS } : {}),
                            ...(unc !== undefined ? { unc_m: unc } : {}),
                        };
                        const tid = `dyn-t${s0.index}`;
                        const event = isEvent
                            ? fn_sampleEvent(p_op, s0, eventName, tid) : null;
                        const target = targetBearing ? fn_sampleTarget(s0, tid) : null;
                        const homes0 = fn_sampleHomes(p_op, p_ctx, role, 1, centroid);
                        const self0 = {
                            pos: [homes0[0][0], homes0[0][1], 0],
                            bat: DYN_BAT, role, party: 'dyn-0',
                            alt_layer: pkg?.role_layer ?? 0,
                            start: pkg?.role_start ?? 'air',
                            auto_launch: pkg?.auto_launch === true,
                        };
                        const opCtx = {
                            area: p_op.area ?? null,
                            params: p_op.params ?? null,
                            alt_layers: p_op.alt_layers ?? null,
                        };
                        const preCtx = fn_buildInstCtx({
                            event, target, self: self0, op: opCtx,
                        });

                        /* ---- DYN-001 pre-alloc expressions ---- */
                        const errs: DynExprErrors = [];
                        let gateErr = false;
                        let whenValue: boolean | null = null;
                        const precheckValues: boolean[] = [];
                        for (const f of fields) {
                            if (f.postAlloc) continue;
                            const e = fn_evalErr(f.src, preCtx);
                            if (e !== null) {
                                errs.push({ field: f.path, error: e });
                                if (f.path === 'trigger.when' || f.path.startsWith('precheck[')) {
                                    gateErr = true;
                                }
                                continue;
                            }
                            const r = fn_evalTemplateExpr(f.src, preCtx);
                            if (f.path === 'trigger.when' && r.ok) {
                                whenValue = r.value === true;
                            } else if (f.path.startsWith('precheck[') && r.ok) {
                                precheckValues[parseInt(f.path.slice(9, -1), 10)] = r.value === true;
                            }
                        }
                        exprErrors(s0, errs, mpath, role, mid);
                        if (whenValue === false) sawWhenFalse = true;
                        precheckValues.forEach((v, i) => {
                            if (v === false) precheckFalse.add(i);
                        });
                        if (!gateErr
                            && whenValue !== false
                            && precheckValues.every((v) => v !== false)) {
                            ++runnable;
                        }
                        const nList = maxNList(s0, preCtx);

                        for (const n of nList) {
                            const s: DynSample = { ...s0, n, index: samples++ };
                            lastSample = s;
                            const homes = fn_sampleHomes(p_op, p_ctx, role, n, centroid);
                            const mkSelf = (i: number, layer?: number, layerAlt?: number) => ({
                                pos: [homes[i][0], homes[i][1], 0] as [number, number, number],
                                bat: DYN_BAT, role, party: `dyn-${i}`,
                                alt_layer: layer ?? pkg?.role_layer ?? 0,
                                layer_alt: layerAlt,
                                start: pkg?.role_start ?? 'air',
                                auto_launch: pkg?.auto_launch === true,
                            });
                            const peers = homes.slice(1).map((h, i) => ({
                                party: `dyn-${i + 1}`, pos: [h[0], h[1], 0], age_ms: 0,
                            }));

                            /* ---- allocated: the real assign + sectors ---- */
                            let allocs: { sector: LatLng[]; index: number; layer: number; layer_alt: number }[] | null = null;
                            let clipPoly: LatLng[] | null = null;
                            if (allocated) {
                                const rgn = fn_evalPoly(tpl.allocate?.region, preCtx, area, p_op);
                                const clp = fn_evalPoly(tpl.allocate?.clip, preCtx, area, p_op);
                                if (rgn.ok !== true || clp.ok !== true) {
                                    emit.add(DYN_GEN_RULE, {
                                        sev: 'error', path: `${mpath}.allocate`,
                                        where: { role, mission: mid },
                                        msg: `allocate failed: ${rgn.error ?? clp.error}`,
                                        data: sampleData(s),
                                    });
                                } else {
                                    clipPoly = clp.poly ?? null;
                                    const split = fn_evalScalar(tpl.allocate?.split, preCtx);
                                    const maxN = fn_evalScalar(tpl.allocate?.max_n, preCtx);
                                    // 'reserved' carries every role's layer
                                    // claim — the coordinator's wire input;
                                    // the bidders themselves report none
                                    const bids: AllocBid[] = homes.map((h, i) => ({
                                        party: `dyn-${i}`, pos: [h[0], h[1], 0],
                                        bat: DYN_BAT, cur_prio: 0, idle: true,
                                    }));
                                    const r = fn_allocAssign({
                                        bids,
                                        region: (rgn.poly ?? []) as LatLng[],
                                        clip: clp.poly ?? null,
                                        split: (split.value ?? tpl.allocate?.split) as string,
                                        max_n: (maxN.value ?? n) as number,
                                        alt_layers: p_op.alt_layers ?? null,
                                        reserved,
                                    });
                                    if (r.ok !== true || r.assign === undefined) {
                                        emit.add(DYN_GEN_RULE, {
                                            sev: 'error', path: `${mpath}.allocate`,
                                            where: { role, mission: mid },
                                            msg: `allocation failed: ${r.error ?? 'no assignment'}`,
                                            data: sampleData(s),
                                        });
                                    } else {
                                        let secs = r.assign.sectors;
                                        if (dyn.mock === 'overlap' && secs.length >= 2) {
                                            // TEST SEAM (ctx.dynamic.mock): tilt sector 1 a
                                            // couple of metres towards sector 0 — the real
                                            // split can never produce this; the rule guards
                                            // regressions / TS<->C++ drift.
                                            secs = secs.map((sc, i) => {
                                                if (i !== 1) return sc;
                                                const c0 = secs[0].poly[0];
                                                const moved = sc.poly.map((p) =>
                                                    fn_offset(p, Math.atan2(
                                                        (c0[1] - p[1]) * Math.cos(p[0] * Math.PI / 180),
                                                        c0[0] - p[0]) * 180 / Math.PI, 2));
                                                return { ...sc, poly: moved };
                                            });
                                        }
                                        if (r.assign.layer_limit !== undefined) {
                                            emit.add(DYN_LAYERS_RULE, {
                                                sev: 'warning', path: `${mpath}.allocate`,
                                                where: { role, mission: mid },
                                                msg: `only ${r.assign.layer_limit.free} free altitude ` +
                                                     `layers for ${r.assign.layer_limit.wanted} bidders — ` +
                                                     'the assignment shrinks',
                                                data: sampleData(s, r.assign.layer_limit),
                                            });
                                        }
                                        // DYN-004 — disjoint + covering
                                        fn_checkSectors(emit, r.assign.region, secs,
                                            s, mpath, role, mid,
                                            (x) => sampleData(s, x));
                                        allocs = secs.map((sc) => ({
                                            sector: sc.poly, index: sc.index,
                                            layer: sc.layer, layer_alt: sc.layer_alt,
                                        }));
                                    }
                                }
                            }

                            /* ---- instantiate ---- */
                            const units: { self: ReturnType<typeof mkSelf>; alloc: InstCtx['alloc']; home: LatLng }[] =
                                allocs !== null
                                    ? allocs.map((a, i) => ({
                                        self: mkSelf(i, a.layer, a.layer_alt),
                                        home: homes[i],
                                        alloc: {
                                            sector: a.sector, index: a.index, n,
                                            layer: a.layer, layer_alt: a.layer_alt,
                                        },
                                    }))
                                    : [{ self: mkSelf(0), alloc: null, home: homes[0] }];
                            for (const u of units) {
                                const iCtx = fn_buildInstCtx({
                                    event, target, self: u.self, op: opCtx,
                                    alloc: u.alloc, peers,
                                });
                                // the unit identity in every finding's
                                // counterexample data ('Preview this case')
                                const sData: DynDataFn = (x?: Record<string, unknown>) =>
                                    sampleData(s, {
                                        unit: u.self.party,
                                        ...(u.alloc !== null && u.alloc !== undefined
                                            && typeof u.alloc.index === 'number'
                                            ? { sector: u.alloc.index } : {}),
                                        ...(x ?? {}),
                                    });
                                // DYN-001 post-alloc expressions
                                const postErrs: DynExprErrors = [];
                                for (const f of fields) {
                                    if (!f.postAlloc) continue;
                                    const e = fn_evalErr(f.src, iCtx);
                                    if (e !== null) postErrs.push({ field: f.path, error: e });
                                }
                                exprErrors(s, postErrs, mpath, role, mid, sData);

                                // approval gates are an operator concern,
                                // not a template defect — the check flies
                                // the generated body anyway.
                                const flyTpl = tpl.approval === 'auto'
                                    ? tpl : { ...tpl, approval: 'auto' as const };
                                const r1 = fn_instantiate(mid, flyTpl, iCtx, []);
                                const r2 = fn_instantiate(mid, flyTpl, iCtx, []);
                                instantiations += 2;

                                if (r1.ok === true && r2.ok === true) {
                                    const h2 = dyn.mock === 'nondet' ? `${r2.hash}x` : r2.hash;
                                    if (r1.hash !== h2) {
                                        emit.add(DYN_DET_RULE, {
                                            sev: 'error', path: mpath,
                                            where: { role, mission: mid },
                                            msg: `two runs of the same sample hash differently ` +
                                                 `(${r1.hash.slice(0, 20)}… vs ${h2.slice(0, 20)}…) — ` +
                                                 'non-determinism in the pipeline',
                                            data: sData({ hash1: r1.hash, hash2: h2 }),
                                        });
                                    }
                                }
                                if (r1.ok === false) {
                                    if ('error' in r1 && r1.error !== undefined) {
                                        const isExpr = r1.error.startsWith('EXPR_ERR');
                                        emit.add(isExpr ? DYN_EXPR_RULE : DYN_GEN_RULE, {
                                            sev: 'error', path: mpath,
                                            where: { role, mission: mid },
                                            msg: `instantiation failed: ${r1.error}`,
                                            data: sData(),
                                        });
                                    } else if ('skip' in r1) {
                                        if (r1.skip === 'when') sawWhenFalse = true;
                                        if (r1.skip === 'precheck' && r1.index !== undefined) {
                                            precheckFalse.add(r1.index);
                                        }
                                    }
                                    continue;
                                }

                                /* ---- DYN-002: item cap + lane length ---- */
                                if (r1.items.length > DYN_MAX_ITEMS) {
                                    emit.add(DYN_GEN_RULE, {
                                        sev: 'error', path: mpath,
                                        where: { role, mission: mid },
                                        msg: `generator yields ${r1.items.length} items (> ${DYN_MAX_ITEMS})`,
                                        data: sData({ items: r1.items.length }),
                                    });
                                }
                                const accept = fn_genAccept(tpl);
                                fn_checkLanes(emit, r1.gen_items, r1.warnings, accept,
                                    s, mpath, role, mid, sData);

                                /* ---- DYN-003: area + fences + transit ----
                                 * 'inside area (after clip)' is the allocate
                                 * contract: for allocated templates a point
                                 * outside op.area (or outside the declared
                                 * clip) is a defect — clip is what keeps a
                                 * target-chasing sector inside the boundary.
                                 * Non-allocated templates legitimately chase
                                 * a target outside the search area (that is
                                 * why the grid samples outside anchors), so
                                 * they answer to the fences only. */
                                // clip 'op.area' resolves to the same ring — check once
                                const clipEnu = (clipPoly !== null && clipPoly !== area)
                                    ? fn_polyToEnu(clipPoly) : null;
                                fn_checkPoints(emit, r1.gen_items, iCtx,
                                    [u.home[0], u.home[1]],
                                    allocated ? areaEnu : null, clipEnu,
                                    fn_dynRoleFences(p_op, p_ctx, role),
                                    s, mpath, role, mid, sData);

                                /* ---- DYN-006: endurance ---- */
                                const cost = fn_genCostS(r1.gen_items, iCtx, u.home, af);
                                if (cost > available_s &&
                                    (worst === null || cost > worst.cost)) {
                                    worst = { cost, s };
                                }
                            }
                        }
                    }
                }
            }

            /* ---- DYN-007: never runnable ---- */
            if (runnable === 0 &&
                (fields.some((f) => f.path === 'trigger.when') || (tpl.precheck ?? []).length > 0)) {
                const why = sawWhenFalse ? 'trigger.when is false for every sample'
                    : precheckFalse.size > 0
                        ? `precheck ${[...precheckFalse].sort().map((i) => `[${i}]`).join(', ')} fails for every sample`
                        : 'no sample could activate it';
                emit.add(DYN_DEAD_RULE, {
                    sev: 'warning', path: mpath, where: { role, mission: mid },
                    msg: `template '${mid}' can never fire — ${why}`,
                    data: lastSample !== null
                        ? sampleData(lastSample)
                        : { template: `${role}.${mid}`, seed },
                });
            }

            /* ---- DYN-006: the worst sample ---- */
            if (worst !== null) {
                emit.add(DYN_ENDURANCE_RULE, {
                    sev: 'warning', path: mpath, where: { role, mission: mid },
                    msg: `worst instantiated mission needs ~${Math.round(worst.cost)} s ` +
                         `> available ~${Math.round(available_s)} s (estimated)`,
                    data: sampleData(worst.s, { cost_s: Math.round(worst.cost), available_s: Math.round(available_s) }),
                    assumptions: [
                        `airframe: ${af.cls} defaults/overrides (ESTIMATES.md)`,
                        'cruise legs at cruise, loiters x hover_factor, + RTL home',
                    ],
                });
            }
        }

        /* ---- sensor missions: do.with / on_exit expressions (DYN-001) ---- */
        for (const mid of sensorExprMids.sort()) {
            const mpath = `missions.${role}.${mid}`;
            const seg = pkg?.missions?.[mid];
            if (seg === undefined || !('sensor' in seg)) continue;
            const trig = seg.trigger;
            const isEvent = trig.type === 'event';
            const eventName = isEvent ? (trig as { event: string }).event : '';
            const targetBearing = isEvent && fn_eventIsTarget(p_op, eventName);
            const clsList: (string | undefined)[] = targetBearing
                ? (classes.length > 0 ? classes : ['target']) : [undefined];
            const uncList: (number | undefined)[] = targetBearing ? [...DYN_UNC_M] : [undefined];
            const exprs: { path: string; src: string }[] = [];
            (seg.steps as SensorStep[]).forEach((st, i) => {
                if (st.k === 'do') {
                    for (const [k, v] of Object.entries(st.with ?? {})) {
                        if (fn_isExpr(v)) exprs.push({ path: `steps[${i}].with.${k}`, src: v as string });
                    }
                }
            });
            (seg.on_exit ?? []).forEach((a, i) => {
                for (const [k, v] of Object.entries(a.with ?? {})) {
                    if (fn_isExpr(v)) exprs.push({ path: `on_exit[${i}].with.${k}`, src: v as string });
                }
            });
            if (exprs.length === 0) continue;
            sawWork = true;
            for (const anchor of anchors.length > 0 ? anchors : [centroid]) {
                for (const clsS of clsList) {
                    for (const unc of uncList) {
                        const s: DynSample = {
                            index: samples++, role, mission: mid, anchor, n: 1,
                            ...(clsS !== undefined ? { cls: clsS } : {}),
                            ...(unc !== undefined ? { unc_m: unc } : {}),
                        };
                        const tid = `dyn-t${s.index}`;
                        const iCtx = fn_buildInstCtx({
                            event: isEvent ? fn_sampleEvent(p_op, s, eventName, tid) : null,
                            target: targetBearing ? fn_sampleTarget(s, tid) : null,
                            self: { pos: [anchor[0], anchor[1], 0], bat: DYN_BAT, role, party: 'dyn-0' },
                            op: { area: p_op.area ?? null, params: p_op.params ?? null },
                        });
                        const errs: DynExprErrors = [];
                        for (const f of exprs) {
                            const e = fn_evalErr(f.src, iCtx);
                            if (e !== null) errs.push({ field: f.path, error: e });
                        }
                        exprErrors(s, errs, mpath, role, mid);
                    }
                }
            }
        }
    }

    // cap the findings per rule — the first counterexamples are enough
    for (const [rule, list] of Object.entries(seeds)) {
        if (list.length > DYN_MAX_FINDINGS) {
            const rest = list.length - DYN_MAX_FINDINGS;
            list.length = DYN_MAX_FINDINGS;
            list.push({
                sev: 'info', path: '',
                msg: `${rule}: ${rest} more failing sample(s) — fix and re-run`,
                data: { truncated: rest, seed },
            });
        }
    }
    return { seeds, samples, instantiations, seed, empty: !sawWork };
}

/* ------------------------------------------------------------------ *
 *  DYN-002 / DYN-003 / DYN-004 helpers                                 *
 * ------------------------------------------------------------------ */

/** the accept radius a template asks for (params.accept, default 5). */
function fn_genAccept(p_tpl: PackageTemplate): number {
    const v = p_tpl.gen.params?.accept;
    return (typeof v === 'number' && isFinite(v) && v > 0) ? v : 5;
}

/** lawnmower lane a/b pairs shorter than 2*accept that warnings did not drop. */
function fn_checkLanes(p_emit: DynEmitter, p_items: GenItem[], p_warnings: string[],
    p_accept: number, p_s: DynSample, p_path: string, p_role: string, p_mid: string,
    p_data: DynDataFn): void {
    const ends = new Map<string, { a?: LatLng; b?: LatLng }>();
    for (const it of p_items) {
        const m = /lane(\d+)_(a|b)$/.exec(it.tag);
        if (m === null || it.pos === 'here') continue;
        const row = ends.get(m[1]) ?? {};
        row[m[2] as 'a' | 'b'] = [it.pos[0], it.pos[1]];
        ends.set(m[1], row);
    }
    for (const [lane, e] of ends) {
        if (e.a === undefined || e.b === undefined) continue;
        const d = fn_dist(e.a, e.b);
        if (d >= 2 * p_accept) continue;
        if (p_warnings.some((w) => w.indexOf(`lane${lane} dropped`) !== -1)) continue;
        p_emit.add(DYN_GEN_RULE, {
            sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
            msg: `lane${lane} is ${Math.round(d)} m — shorter than 2*accept ` +
                 `(${Math.round(2 * p_accept)} m) and not reported in warnings`,
            data: p_data({ item: `lane${lane}`, dist_m: Math.round(d) }),
        });
    }
}

/** generated points vs the area/clip bound + fences; home->first-point vs keep-outside. */
function fn_checkPoints(p_emit: DynEmitter, p_items: GenItem[], p_ctx: InstCtx,
    p_home: LatLng,
    p_area: { proj: ReturnType<typeof fn_project>; pts: Xy[] } | null,
    p_clip: { proj: ReturnType<typeof fn_project>; pts: Xy[] } | null,
    p_fences: OpFence[], p_s: DynSample, p_path: string, p_role: string, p_mid: string,
    p_data: DynDataFn): void {
    let first: LatLng | null = null;
    for (const it of p_items) {
        const p = fn_itemLla(it, p_ctx);
        if (first === null) first = p;
        if (p_area !== null && !fn_containsXySimple(p_area.pts, p_area.proj.toEnu(p))) {
            p_emit.add(DYN_GEO_RULE, {
                sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
                msg: `generated point ${it.tag} (${p[0].toFixed(5)}, ${p[1].toFixed(5)}) ` +
                     'outside op.area',
                data: p_data({ item: it.tag, point: p }),
            });
        }
        if (p_clip !== null && !fn_containsXySimple(p_clip.pts, p_clip.proj.toEnu(p))) {
            p_emit.add(DYN_GEO_RULE, {
                sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
                msg: `generated point ${it.tag} (${p[0].toFixed(5)}, ${p[1].toFixed(5)}) ` +
                     'outside the declared clip',
                data: p_data({ item: it.tag, point: p }),
            });
        }
        for (const f of p_fences) {
            const ok = fn_fencePointOk(f, p);
            if (ok === false) {
                p_emit.add(DYN_GEO_RULE, {
                    sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
                    msg: `generated point ${it.tag} violates fence '${f.id}'`,
                    data: p_data({ item: it.tag, point: p, fence: f.id }),
                });
            }
        }
    }
    // the generated legs: a lane between two allowed points can still cut
    // through a keep-outside fence (or out of a keep-inside one)
    for (let i = 0; i + 1 < p_items.length; ++i) {
        const a = fn_itemLla(p_items[i], p_ctx);
        const b = fn_itemLla(p_items[i + 1], p_ctx);
        for (const f of p_fences) {
            if (fn_fenceSegOk(f, a, b) !== false) continue;
            p_emit.add(DYN_GEO_RULE, {
                sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
                msg: `generated leg ${p_items[i].tag} -> ${p_items[i + 1].tag} ` +
                     `crosses ${f.keep === 'inside' ? 'keep-inside' : 'keep-outside'} fence '${f.id}'`,
                data: p_data({ fence: f.id, from: a, to: b }),
            });
        }
    }
    // the transit leg: unit home -> first generated point, keep-outside only
    if (first !== null) {
        for (const f of p_fences) {
            if (f.keep !== 'outside') continue;
            if (fn_fenceSegOk(f, p_home, first) === false) {
                p_emit.add(DYN_GEO_RULE, {
                    sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
                    msg: `the transit leg home -> ${p_items[0]?.tag ?? 'first point'} ` +
                         `crosses keep-outside fence '${f.id}'`,
                    data: p_data({ fence: f.id, from: p_home, to: first }),
                });
            }
        }
    }
}

/** DYN-004: pairwise overlap < 1 m^2, union covers region ∩ clip (< 0.1 %). */
function fn_checkSectors(p_emit: DynEmitter, p_region: LatLng[], p_secs: { index: number; poly: LatLng[] }[],
    p_s: DynSample, p_path: string, p_role: string, p_mid: string,
    p_data: DynDataFn): void {
    if (p_secs.length === 0 || !Array.isArray(p_region) || p_region.length < 3) return;
    const ref = fn_centroid(p_region);
    const proj = fn_project(ref);
    const regionXy = p_region.map(proj.toEnu);
    const regionM2 = fn_areaM2Xy(regionXy);
    const secsXy = p_secs.map((sc) => ({
        index: sc.index,
        xy: sc.poly.map(proj.toEnu),
        m2: fn_areaM2Xy(sc.poly.map(proj.toEnu)),
    }));
    // pairwise overlap
    for (let i = 0; i < secsXy.length; ++i) {
        for (let j = i + 1; j < secsXy.length; ++j) {
            const inter = fn_clipXy(secsXy[i].xy, secsXy[j].xy);
            const m2 = fn_areaM2Xy(inter);
            if (m2 > DYN_OVERLAP_M2) {
                p_emit.add(DYN_SECTORS_RULE, {
                    sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
                    msg: `sectors ${i} and ${j} overlap by ~${Math.round(m2)} m^2`,
                    data: p_data({ sector: j, overlap_m2: Math.round(m2 * 100) / 100 }),
                });
            }
        }
    }
    // coverage: disjoint sectors inside the region -> uncovered = region - sum
    let covered = 0;
    let outside = 0;
    for (const sc of secsXy) {
        covered += sc.m2;
        for (const v of sc.xy) {
            if (!fn_containsXySimple(regionXy, v)) ++outside;
        }
    }
    if (outside > 0) {
        p_emit.add(DYN_SECTORS_RULE, {
            sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
            msg: `${outside} sector vert${outside === 1 ? 'ex' : 'ices'} outside ` +
                 'the split region — the region/clip contract is broken',
            data: p_data({ outside_vertices: outside }),
        });
    }
    const uncovered = Math.max(0, regionM2 - covered);
    const pct = regionM2 > 0 ? (uncovered / regionM2) * 100 : 0;
    if (pct > DYN_UNCOVERED_PCT) {
        p_emit.add(DYN_SECTORS_RULE, {
            sev: 'error', path: p_path, where: { role: p_role, mission: p_mid },
            msg: `sectors leave ~${pct.toFixed(2)}% of the split region uncovered ` +
                 `(${Math.round(uncovered)} m^2 of ${Math.round(regionM2)} m^2)`,
            data: p_data({ uncovered_m2: Math.round(uncovered), uncovered_pct: pct }),
        });
    }
}

/* ------------------------------------------------------------------ *
 *  The shared report — computed once per (op, ctx)                     *
 * ------------------------------------------------------------------ */

/**
 * True when the DYN rules have something to sample — a template, or a
 * sensor mission whose do/on_exit `with` carries a "${…}" expression.
 * The deploy gate requires a dynamic run for exactly these ops.
 */
export function fn_opNeedsDynamic(p_op: Operation): boolean {
    const hasExpr = (w: Record<string, unknown> | undefined): boolean =>
        Object.values(w ?? {}).some((v) => fn_isExpr(v));
    for (const lib of Object.values(p_op.missions ?? {})) {
        for (const m of Object.values(lib ?? {})) {
            if (m === null || typeof m !== 'object') continue;
            if (m.gen !== undefined) return true;
            if (!fn_missionIsSensor(m)) continue;
            if ((m.steps ?? []).some((s) => 'do' in s && hasExpr(s.with))) return true;
            if ((m.on_exit ?? []).some((x) => hasExpr(x.with))) return true;
        }
    }
    return false;
}

const G_REPORTS = new WeakMap<VerifyCtx, { op: Operation; report: DynReport }>();

/**
 * The (op, ctx) sample report. Cached on the ctx object identity — one
 * fn_verifyOperation call hands the SAME ctx to every rule, so the
 * ~seconds-long grid runs once for all eight DYN rules.
 */
export function fn_dynReport(p_op: Operation, p_ctx: VerifyCtx): DynReport {
    const hit = G_REPORTS.get(p_ctx);
    if (hit !== undefined && hit.op === p_op) return hit.report;
    const report = fn_dynCompute(p_op, p_ctx);
    G_REPORTS.set(p_ctx, { op: p_op, report });
    return report;
}

function fn_rule(p_id: string, p_title: string): void {
    fn_registerRule({
        id: p_id,
        title: p_title,
        level: 'op',
        needs: ['dynamic'],
        run(input, ctx, emit) {
            const report = fn_dynReport(input as Operation, ctx);
            for (const seed of report.seeds[p_id] ?? []) emit(seed);
        },
    });
}

fn_rule(DYN_EXPR_RULE, 'template expressions evaluate on every sample');
fn_rule(DYN_GEN_RULE, 'generator/allocator succeeds and yields <= 400 items per sample');
fn_rule(DYN_GEO_RULE, 'generated points inside area and fences on every sample');
fn_rule(DYN_SECTORS_RULE, 'split sectors disjoint and covering on every sample');
fn_rule(DYN_LAYERS_RULE, 'enough free altitude layers for the sampled fleet');
fn_rule(DYN_ENDURANCE_RULE, 'worst instantiated mission within endurance (estimated)');
fn_rule(DYN_DEAD_RULE, 'template can fire on at least one sample');
fn_rule(DYN_DET_RULE, 'instantiation deterministic across two runs of a sample');
