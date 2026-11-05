/**
 * P4A-08 — world model core: targets from detections (pure, deterministic).
 *
 * Every vehicle (and the GCS) builds the same target table from the same
 * sets: D = detection events (a fleet event whose declaration carries
 * "target": "<class>", payload pos + optional unc_m/radius_m/conf) and
 * O = operator decisions (1093 DE_WORLD ops). A target is a cluster of
 * detections of one class; its id, fused position, uncertainty and
 * confidence are a pure, order-independent function of those sets — so
 * every copy converges without replicating the table itself.
 *
 * C++ twin: droneengage_communication
 *   src/de_mission_supervisor/world/wm_core.{hpp,cpp}
 * Both are pinned by the shared conformance vectors
 *   src/js/core/mission/test/__fixtures__/wm_vectors.json
 * (synced to de_comm src/test/fixtures/ by sync_fixtures.sh).
 *
 * No imports, no DOM, no globals — the callers feed it plain data.
 */

/** Earth radius for the local ENU projection (WGS84 equatorial). */
export const WM_EARTH_R_M = 6378137.0;

/** Default / floor values (config keys wm_merge_min_m / wm_min_unc_m). */
export const WM_MERGE_MIN_M = 25;
export const WM_MIN_UNC_M = 3;
/** Cap on the detection set per run. Clustering runs on a spatial grid
 *  (near linear), so the spec's 2000 is raised; past the cap the OLDEST by
 *  (t, id) go — a total order, so every node keeps the same set whatever
 *  the arrival order ("dismissed first" depends on each node's current
 *  table and would split the fleet — owner decision 2026-10-01). */
export const WM_MAX_DETECTIONS = 20000;
/** Capped-away ids kept as tombstones (resend rejection + decision anchors). */
export const WM_MAX_TOMBSTONES = 50000;
/** Fused confidence cap. */
export const WM_CONF_MAX = 0.999;

/** GL-0102 (DE-0006 twin): a cluster converges with >= this many
 *  members spanning >= this many seconds of fleet time; until then it
 *  is coarse and its reported unc_m is floored at WM_COARSE_UNC_M. */
export const WM_CONVERGE_MIN_MEMBERS = 3;
export const WM_CONVERGE_MIN_SPAN_S = 30;
export const WM_COARSE_UNC_M = 300;
/** A cluster reports target_update when its fused position moved by more
 *  than unc_m/2 (or its membership changed). */
export const WM_UPDATE_FACTOR = 0.5;
/** Detection defaults when the payload omits them (review A12: unc_m,
 *  else radius_m, else 50; conf else 0.5). */
export const WM_DEFAULT_UNC_M = 50;
export const WM_DEFAULT_CONF = 0.5;

/** Output rounding (README G3): positions 1e-7 deg, metres 0.01, conf 1e-6. */
const WM_POS_DIGITS = 7;
const WM_M_DIGITS = 2;
const WM_CONF_DIGITS = 6;

export type WmState = 'candidate' | 'confirmed' | 'dismissed' | 'served';

/** One detection = one accepted target-declared fleet event. */
export interface WmDetection {
    /** envelope id — the dedupe key; the target id is one of these. */
    id: string;
    /** target class from the event declaration ("target": "<cls>"). */
    cls: string;
    /** event fleet ms — data only, never expiry (CLOCK.md T1). 0 (the
     *  sender had no fleet time) orders LAST, so an unsynced unit never
     *  takes over a target id. */
    t: number;
    /** [lat, lng] degrees. */
    pos: [number, number];
    /** metres — unc_m, else radius_m, else WM_DEFAULT_UNC_M. */
    unc_m: number;
    /** 0..1 — payload conf, else WM_DEFAULT_CONF. */
    conf: number;
    /** envelope src (party id of the detecting unit). */
    src: string;
    /** MP-0216 — the detector's own track id (detect.detected payload
     *  "trk"; absent/'' = untracked). Detections sharing (src, trk) are
     *  one track: they cluster together however far the track moved,
     *  and a tracked detection never distance-merges with a different
     *  (src, trk). Untracked detections keep the distance-only
     *  behaviour. Numbers are accepted and keyed by their String() form
     *  (the C++ twin writes to_string). */
    trk?: string | number;
    /** receiver-local origin instant, monotonic ms: the receiving node's
     *  rx_mono minus the envelope's age — "when this detection happened"
     *  on the local clock. Node-local (never shared, never digested);
     *  the auto_with_veto local form measures s from it. 0/absent =
     *  unknown. */
    origin?: number;
}

/** One operator decision (1093 op "state"; st 'candidate' un-confirms).
 *  Order: latest t wins; equal t (incl. 0 = the GCS had no fleet time)
 *  falls back to the author's own sequence q. */
export interface WmDecision {
    /** the target id OR a member detection id (survives merges). */
    tid_ref: string;
    st: WmState;
    /** decision fleet ms (0 = none); the latest t wins. */
    t: number;
    /** the authoring GCS party (kept when another GCS resends it — the
     *  permission gate is the trust boundary, owner decision 2026-10-01). */
    by: string;
    /** per-author sequence (tie-break); absent = 0. */
    q?: number;
}

/** One serves mark = a delivered event whose declaration carries
 *  "serves": "<cls>"; its payload tid names the target it served. The
 *  mark anchors like a decision (target id or member/tombstone id) and
 *  pins the cluster to 'served' — the drop already happened, so it
 *  overrides 'confirmed' at any t; only a LATER 'dismissed' decision
 *  (by t) can set the state afterwards. */
export interface WmServesMark {
    /** envelope id — the dedupe key. */
    id: string;
    /** payload tid — anchors like a decision's tid_ref. */
    tid_ref: string;
    /** event fleet ms. */
    t: number;
    /** envelope src (the serving unit's party id). */
    src: string;
    /** bus fact sequence — deterministic tie-break within one src. */
    seq: number;
}

/** Confirmation policy kinds (pkg.confirm per class). */
export type WmPolicyKind =
    'operator_confirm' | 'auto' | 'k_sources_within' | 'auto_with_veto';

export interface WmPolicy {
    kind: WmPolicyKind;
    /** k_sources_within: distinct src parties needed. */
    k: number;
    /** k_sources_within: a member counts when it sits within d_m of the
     *  fused position (static units count too — every member's src is a
     *  party id). */
    d_m: number;
    /** auto: fused-confidence threshold (default 0 = always confirms). */
    min_conf: number;
    /** auto_with_veto: veto window, seconds. */
    s: number;
}

/** The class -> policy map read off pkg.confirm. */
export type WmPolicyMap = Record<string, WmPolicy>;

/** The instants the time-based rules evaluate against. */
export interface WmClock {
    /** fleet ms "now" (0 = the node has no fleet time). */
    now_fleet: number;
    /** fleet-clock quality: 2 synced, 1 holdover, 0 never synced. */
    tq: number;
    /** receiver monotonic ms "now" — the local veto form's clock. */
    now_mono: number;
}

/** Which clock the auto_with_veto rule ran on ('' = not applicable). */
export type WmVetoClock = 'fleet' | 'local' | '';

/** Parse one pkg.confirm entry into a policy. Anything unreadable falls
 *  back to operator_confirm (the declaration gate is the validator; a
 *  hand-edited package must fail safe). */
export function fn_wmPolicyFromConfirm(p_entry: unknown): WmPolicy {
    const pol: WmPolicy = { kind: 'operator_confirm', k: 1, d_m: 0, min_conf: 0, s: 0 };
    if (p_entry === null || typeof p_entry !== 'object') return pol;
    const e = p_entry as Record<string, unknown>;
    if (typeof e.auto_with_veto === 'number' &&
        isFinite(e.auto_with_veto) && e.auto_with_veto > 0) {
        pol.kind = 'auto_with_veto';
        pol.s = e.auto_with_veto;
        return pol;
    }
    if (e.policy === 'auto') {
        pol.kind = 'auto';
        if (typeof e.min_conf === 'number' && isFinite(e.min_conf)) {
            pol.min_conf = Math.min(1, Math.max(0, e.min_conf));
        }
        return pol;
    }
    if (e.policy === 'k_sources_within') {
        pol.kind = 'k_sources_within';
        if (typeof e.k === 'number' && isFinite(e.k) && e.k > 0) {
            pol.k = Math.floor(e.k);
        }
        if (typeof e.d_m === 'number' && isFinite(e.d_m) && e.d_m > 0) {
            pol.d_m = e.d_m;
        }
        return pol;
    }
    return pol;
}

/** One fused cluster in the world-model table. */
export interface WmTarget {
    /** the earliest member's (t, id) — stable while members join. */
    tid: string;
    cls: string;
    /** fused position [lat, lng] (inverse-variance weighted, ENU). */
    pos: [number, number];
    /** fused uncertainty, metres (>= WM_MIN_UNC_M; floored at
     *  cfg.coarse_unc_m while `coarse`). */
    unc_m: number;
    /** GL-0102 (DE-0006 twin): the cluster has not converged yet —
     *  fewer than cfg.converge_min_members members, or its fleet-time
     *  span is under cfg.converge_min_span_s. While true the reported
     *  unc_m is floored so consumers sizing a region by it do not
     *  trust an early fused centre. */
    coarse: boolean;
    /** fused confidence (<= WM_CONF_MAX). */
    conf: number;
    st: WmState;
    /** which rule produced `st`: 'operator' (a decision), 'serves' (a
     *  serves mark), or the policy kind ('operator_confirm' | 'auto' |
     *  'k_sources_within' | 'auto_with_veto'). Feeds the
     *  "WM_STATE <tid> <st> by <rule>" journal line. */
    state_by: string;
    /** auto_with_veto only: the clock form the rule evaluated with —
     *  'fleet' when the node has usable fleet time, 'local' otherwise.
     *  '' for every other policy/state. */
    veto_clock: WmVetoClock;
    /** member detection ids, sorted by (t, id). */
    members: string[];
    /** distinct member sources (party ids), sorted. */
    srcs: string[];
}

export interface WmConfig {
    merge_min_m: number;
    min_unc_m: number;
    /** GL-0102 (DE-0006 twin): a cluster converges when it has at least
     *  this many members spanning converge_min_span_s of fleet time. */
    converge_min_members: number;
    converge_min_span_s: number;
    /** unc_m floor while coarse (0 disables the floor). */
    coarse_unc_m: number;
}

export const WM_DEFAULT_CONFIG: WmConfig = {
    merge_min_m: WM_MERGE_MIN_M,
    min_unc_m: WM_MIN_UNC_M,
    converge_min_members: WM_CONVERGE_MIN_MEMBERS,
    converge_min_span_s: WM_CONVERGE_MIN_SPAN_S,
    coarse_unc_m: WM_COARSE_UNC_M,
};

/** The diff two consecutive tables produce (P4A-08 outputs). Clusters are
 *  matched old -> new by shared MEMBERS, not by tid: a late detection with
 *  an earlier (t, id) re-keys a target and a merge absorbs one — both are
 *  updates (prev_tids names the old ids), never a second target_new. */
export interface WmDiff {
    /** brand-new clusters -> sys.target_new */
    added: WmTarget[];
    /** moved (> unc_m/2) or membership-changed clusters -> sys.target_update */
    updated: WmTarget[];
    /** state flips -> sys.target_state {from, to} */
    stateChanged: { target: WmTarget; from: WmState; to: WmState }[];
    /** tids gone from the table (merged / re-keyed / capped) -> display cleanup */
    removed: string[];
    /** updated tid -> the previous tids it continues (re-key or merge) */
    prev_tids: Record<string, string[]>;
}


function fn_round(v: number, digits: number): number {
    const f = Math.pow(10, digits);
    return Math.round(v * f) / f;
}

function fn_deg2rad(d: number): number { return d * Math.PI / 180; }

/**
 * Equirectangular distance in metres — symmetric (uses the mean latitude),
 * cheap, and identical in the C++ twin (same operation order).
 */
export function fn_wmDistM(a: [number, number], b: [number, number]): number {
    const mid_lat = fn_deg2rad((a[0] + b[0]) * 0.5);
    const dx = fn_deg2rad(b[1] - a[1]) * Math.cos(mid_lat) * WM_EARTH_R_M;
    const dy = fn_deg2rad(b[0] - a[0]) * WM_EARTH_R_M;
    return Math.sqrt(dx * dx + dy * dy);
}

/** Build a detection from a delivered fleet envelope + its declaration
 *  class. Returns null when the payload is not a usable detection — or
 *  when it names its own string "class" (e.g. detect.detected) that
 *  differs from the declared one: a "person" target never fuses a car
 *  (owner decision 2026-10-01). No "class" (sdr.signal) counts as before.
 *  B4-02 — `p_classes` (non-null) replaces the equality test with a
 *  membership test against the declaration's accepted labels: "person"
 *  no longer auto-qualifies unless listed. */
export function fn_wmDetectionFromEvent(p_fields: {
        id: string; src: string; t: number; n: string; p: unknown;
        origin?: number;
    }, p_cls: string, p_classes?: readonly string[] | null): WmDetection | null {
    const p = p_fields.p;
    if (p === null || typeof p !== 'object') return null;
    const po: Record<string, unknown> = p as Record<string, unknown>;
    if (typeof po.class === 'string') {
        if (p_classes !== undefined && p_classes !== null) {
            if (p_classes.indexOf(po.class) === -1) return null;
        } else if (po.class !== p_cls) return null;
    }
    const pos = po.pos;
    if (!Array.isArray(pos) || pos.length < 2 ||
        typeof pos[0] !== 'number' || typeof pos[1] !== 'number' ||
        !isFinite(pos[0]) || !isFinite(pos[1])) return null;
    let unc = WM_DEFAULT_UNC_M;
    if (typeof po.unc_m === 'number' && isFinite(po.unc_m) && po.unc_m > 0) unc = po.unc_m;
    else if (typeof po.radius_m === 'number' && isFinite(po.radius_m) && po.radius_m > 0) unc = po.radius_m;
    let conf = WM_DEFAULT_CONF;
    if (typeof po.conf === 'number' && isFinite(po.conf)) {
        conf = Math.min(1, Math.max(0, po.conf));
    }
    return {
        id: p_fields.id,
        cls: p_cls,
        t: (typeof p_fields.t === 'number' && isFinite(p_fields.t)) ? p_fields.t : 0,
        pos: [pos[0], pos[1]],
        unc_m: unc,
        conf: conf,
        src: typeof p_fields.src === 'string' ? p_fields.src : '',
        // MP-0216 — detect.detected carries the detector's track id; a
        // string or an integer, keyed by its String() form (the C++ twin
        // writes to_string, so both agree on the key)
        trk: typeof po.trk === 'string' ? po.trk :
             (typeof po.trk === 'number' && Number.isInteger(po.trk) ? String(po.trk) : undefined),
        origin: (typeof p_fields.origin === 'number' && isFinite(p_fields.origin)) ?
            p_fields.origin : 0,
    };
}

/** (t, id) ordering — the "earliest" member is a cluster's identity. A t
 *  of 0 (no fleet time) sorts after every real time. */
function fn_detT(d: WmDetection): number { return d.t > 0 ? d.t : Infinity; }

export function fn_wmDetLess(a: WmDetection, b: WmDetection): number {
    const ta = fn_detT(a), tb = fn_detT(b);
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
}
const fn_detLess = fn_wmDetLess;

/** Union-find over one class's detections. */
class WmUnion {
    private m_parent: number[];
    constructor(n: number) {
        this.m_parent = [];
        for (let i = 0; i < n; ++i) this.m_parent.push(i);
    }
    find(i: number): number {
        let r = i;
        while (this.m_parent[r] !== r) r = this.m_parent[r];
        while (this.m_parent[i] !== r) { const n = this.m_parent[i]; this.m_parent[i] = r; i = n; }
        return r;
    }
    union(a: number, b: number): void {
        const ra = this.find(a), rb = this.find(b);
        if (ra !== rb) this.m_parent[ra] = rb;
    }
}

function fn_reach(a: WmDetection, b: WmDetection, cfg: WmConfig): number {
    return Math.max(cfg.merge_min_m, a.unc_m + b.unc_m);
}

/**
 * Link every pair of one class within reach — the same edge set as the
 * all-pairs loop, found through a spatial grid (twin of de_comm
 * linkClass). Pruning is conservative so the table is identical:
 *  - a pair is searched from its larger-unc member, whose radius
 *    max(m, 2·unc) covers the pair's reach;
 *  - the grid projects with cos(lat_ref), lat_ref = the class's largest
 *    |lat|, so projected east-west spans never exceed the fn_wmDistM ones;
 *  - the final test is the exact fn_wmDistM <= reach.
 */
function fn_linkClass(dets: WmDetection[], cfg: WmConfig, u: WmUnion): void {
    const n = dets.length;
    if (n < 2) return;

    // MP-0216 — one (src, trk) is one track: its detections fuse however
    // far it moved between frames. '\x1f' can never appear in a party id
    // or a track id.
    const trackOf = new Map<string, number>();
    for (let i = 0; i < n; ++i) {
        const trk = dets[i].trk;
        if (trk === undefined || trk === null || trk === '') continue;
        const key = dets[i].src + '\x1f' + String(trk);
        const first = trackOf.get(key);
        if (first === undefined) trackOf.set(key, i);
        else u.union(first, i);
    }

    let latRef = 0;
    for (const d of dets) latRef = Math.max(latRef, Math.abs(d.pos[0]));
    const cosRef = Math.cos(fn_deg2rad(Math.min(latRef, 89.9)));
    const cell = Math.max(cfg.merge_min_m, 50);
    const cx: number[] = [], cy: number[] = [];
    const grid = new Map<string, number[]>();
    for (let i = 0; i < n; ++i) {
        const x = fn_deg2rad(dets[i].pos[1]) * cosRef * WM_EARTH_R_M;
        const y = fn_deg2rad(dets[i].pos[0]) * WM_EARTH_R_M;
        cx.push(Math.floor(x / cell));
        cy.push(Math.floor(y / cell));
        const k = cx[i] + ',' + cy[i];
        let l = grid.get(k);
        if (l === undefined) { l = []; grid.set(k, l); }
        l.push(i);
    }
    const test = (i: number, j: number): void => {
        if (dets[j].unc_m > dets[i].unc_m) return;     // the larger side looks
        if (u.find(i) === u.find(j)) return;
        // MP-0216 — two different tracks stay apart however close: once
        // (src, trk) keys a detection, distance alone no longer merges it
        // with another key (an untracked member still joins by reach)
        const ti = dets[i].trk, tj = dets[j].trk;
        if (ti !== undefined && ti !== null && ti !== '' &&
            tj !== undefined && tj !== null && tj !== '' &&
            (String(ti) !== String(tj) || dets[i].src !== dets[j].src)) return;
        if (fn_wmDistM(dets[i].pos, dets[j].pos) <= fn_reach(dets[i], dets[j], cfg)) u.union(i, j);
    };
    for (let i = 0; i < n; ++i) {
        const r = Math.max(cfg.merge_min_m, 2 * dets[i].unc_m);
        // floor + 1: a span of exactly r can straddle one extra boundary
        const span = Math.floor(r / cell) + 1;
        if ((2 * span + 1) * (2 * span + 1) > grid.size) {
            for (const l of grid.values()) for (const j of l) if (j !== i) test(i, j);
            continue;
        }
        for (let gx = cx[i] - span; gx <= cx[i] + span; ++gx) {
            for (let gy = cy[i] - span; gy <= cy[i] + span; ++gy) {
                const l = grid.get(gx + ',' + gy);
                if (l === undefined) continue;
                for (const j of l) if (j !== i) test(i, j);
            }
        }
    }
}

interface WmCluster {
    cls: string;
    members: WmDetection[];   // sorted by (t, id)
    idDet: WmDetection;       // the earliest member
    pos: [number, number];
    unc_m: number;
    conf: number;
    /** GL-0102 (DE-0006 twin): not converged yet - see WmTarget.coarse. */
    coarse: boolean;
}

/** Fuse one cluster: ENU around the id member, weights 1/unc^2. */
function fn_fuseCluster(cls: string, members: WmDetection[], cfg: WmConfig): WmCluster {
    members.sort(fn_detLess);
    const idDet = members[0];
    const lat0 = idDet.pos[0];
    const lng0 = idDet.pos[1];
    const cos0 = Math.cos(fn_deg2rad(lat0));
    let sw = 0, sx = 0, sy = 0, prod = 1;
    for (const d of members) {
        const w = 1 / (d.unc_m * d.unc_m);
        const dx = fn_deg2rad(d.pos[1] - lng0) * cos0 * WM_EARTH_R_M;
        const dy = fn_deg2rad(d.pos[0] - lat0) * WM_EARTH_R_M;
        sw += w; sx += w * dx; sy += w * dy;
        prod *= (1 - d.conf);
    }
    const fx = sx / sw, fy = sy / sw;
    const lat = lat0 + (fy / WM_EARTH_R_M) * 180 / Math.PI;
    const lng = lng0 + (fx / (WM_EARTH_R_M * cos0)) * 180 / Math.PI;
    let unc = Math.max(cfg.min_unc_m, Math.sqrt(1 / sw));
    /* GL-0102 (DE-0006 twin): converged = enough members over enough
     *  fleet time. Until then the fused centre can sit far off truth
     *  while the inverse-variance unc already looks small, so the
     *  cluster is coarse and its reported unc floored (0 disables).
     *  Members without fleet time (t 0) give a 0 span - they can never
     *  prove convergence on their own. */
    let coarse = members.length < cfg.converge_min_members;
    if (!coarse) {
        let tLo = Infinity, tHi = 0;
        for (const m of members) {
            if (m.t > 0) { tLo = Math.min(tLo, m.t); tHi = Math.max(tHi, m.t); }
        }
        coarse = (tHi - tLo) < cfg.converge_min_span_s * 1000;
    }
    if (coarse && cfg.coarse_unc_m > 0) unc = Math.max(unc, cfg.coarse_unc_m);
    return {
        cls: cls,
        members: members,
        idDet: idDet,
        pos: [fn_round(lat, WM_POS_DIGITS), fn_round(lng, WM_POS_DIGITS)],
        unc_m: fn_round(unc, WM_M_DIGITS),
        conf: fn_round(Math.min(WM_CONF_MAX, 1 - prod), WM_CONF_DIGITS),
        coarse: coarse,
    };
}

/**
 * Cluster `detections` (pure — the input arrays are not mutated) and
 * apply `decisions`. Order-independent by construction: clusters are
 * connected components, the id is the earliest (t, id) member, and the
 * winning decision is the latest (t, tid_ref, by).
 */
export function fn_wmCompute(p_detections: WmDetection[],
                             p_decisions: WmDecision[],
                             p_cfg?: Partial<WmConfig>,
                             p_tombstones?: Map<string, WmDetection>,
                             p_policies?: WmPolicyMap,
                             p_clock?: WmClock,
                             p_serves?: WmServesMark[]): WmTarget[] {
    const cfg: WmConfig = { ...WM_DEFAULT_CONFIG, ...(p_cfg ?? {}) };

    // 1. per-class connected components of the merge graph
    const byClass = new Map<string, WmDetection[]>();
    for (const d of p_detections) {
        let l = byClass.get(d.cls);
        if (l === undefined) { l = []; byClass.set(d.cls, l); }
        l.push(d);
    }
    const clusters: WmCluster[] = [];
    for (const [cls, dets] of byClass) {
        const u = new WmUnion(dets.length);
        fn_linkClass(dets, cfg, u);
        const comp = new Map<number, WmDetection[]>();
        for (let i = 0; i < dets.length; ++i) {
            const r = u.find(i);
            let l = comp.get(r);
            if (l === undefined) { l = []; comp.set(r, l); }
            l.push(dets[i]);
        }
        for (const members of comp.values()) clusters.push(fn_fuseCluster(cls, members, cfg));
    }

    // 2. decisions attach to the cluster holding tid_ref as a member;
    //    the latest (t, tid_ref, by) wins
    // the latest (t, by, q, tid_ref) wins — q orders one author's
    // decisions when t ties (e.g. t 0: that GCS had no fleet time)
    const sortedDec = [...p_decisions].sort((a, b) => {
        if (a.t !== b.t) return a.t - b.t;
        if (a.by !== b.by) return a.by < b.by ? -1 : 1;
        const qa = a.q ?? 0, qb = b.q ?? 0;
        if (qa !== qb) return qa - qb;
        if (a.tid_ref !== b.tid_ref) return a.tid_ref < b.tid_ref ? -1 : 1;
        // st in the key: two same-(t,ref,by) decisions resolve the same
        // way on every node regardless of their arrival order
        return a.st < b.st ? -1 : (a.st > b.st ? 1 : 0);
    });
    const clusterOf = new Map<string, WmCluster>();
    for (const c of clusters) for (const m of c.members) clusterOf.set(m.id, c);
    // a capped-away tid_ref: the cluster its tombstone would join — the
    // nearest member of its class in reach, ties by the cluster's tid
    const anchorTombstone = (tomb: WmDetection): WmCluster | undefined => {
        let best: WmCluster | undefined;
        let bestD = 0;
        for (const c of clusters) {
            if (c.cls !== tomb.cls) continue;
            for (const m of c.members) {
                const dist = fn_wmDistM(tomb.pos, m.pos);
                if (dist > fn_reach(tomb, m, cfg)) continue;
                if (best === undefined || dist < bestD ||
                    (dist === bestD && c.idDet.id < best.idDet.id)) {
                    best = c;
                    bestD = dist;
                }
            }
        }
        return best;
    };
    const decisionOf = new Map<WmCluster, WmDecision>();
    for (const dec of sortedDec) {
        let c = clusterOf.get(dec.tid_ref);
        if (c === undefined && p_tombstones !== undefined) {
            const tomb = p_tombstones.get(dec.tid_ref);
            if (tomb !== undefined) c = anchorTombstone(tomb);
        }
        if (c !== undefined) decisionOf.set(c, dec);   // sorted -> last write is latest
    }

    // serves marks anchor exactly like decisions (member id first, then
    // the tombstone's nearest reachable cluster); the latest by
    // (t, src, seq, id) is the cluster's serves stamp
    const sortedServes = [...(p_serves ?? [])].sort((a, b) => {
        if (a.t !== b.t) return a.t - b.t;
        if (a.src !== b.src) return a.src < b.src ? -1 : 1;
        if (a.seq !== b.seq) return a.seq - b.seq;
        return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });
    const servesOf = new Map<WmCluster, WmServesMark>();
    for (const mark of sortedServes) {
        let c = clusterOf.get(mark.tid_ref);
        if (c === undefined && p_tombstones !== undefined) {
            const tomb = p_tombstones.get(mark.tid_ref);
            if (tomb !== undefined) c = anchorTombstone(tomb);
        }
        if (c !== undefined) servesOf.set(c, mark);    // sorted -> last write is latest
    }

    // the class policy's automatic verdict — only consulted when no
    // decision and no serves mark touched the cluster
    const fn_policyState = (c: WmCluster): { st: WmState; veto_clock: WmVetoClock } => {
        const pol = p_policies !== undefined ? p_policies[c.cls] : undefined;
        if (pol === undefined || pol.kind === 'operator_confirm') {
            return { st: 'candidate', veto_clock: '' };
        }
        if (pol.kind === 'auto') {
            return { st: c.conf >= pol.min_conf ? 'confirmed' : 'candidate',
                     veto_clock: '' };
        }
        if (pol.kind === 'k_sources_within') {
            // >=k distinct src parties each with a member within d_m of
            // the FUSED position — statics count, their src is a party id
            const seen = new Set<string>();
            for (const m of c.members) {
                if (seen.has(m.src)) continue;
                if (fn_wmDistM(m.pos, c.pos) <= pol.d_m) seen.add(m.src);
            }
            return { st: seen.size >= pol.k ? 'confirmed' : 'candidate',
                     veto_clock: '' };
        }
        // auto_with_veto: confirm once the veto window has passed since
        // the first detection. The FLEET form needs tq>=1 AND a real
        // fleet stamp on the id detection; anything else falls back to
        // the receiver-local origin instant (CLOCK.md).
        const window_ms = pol.s * 1000;
        if (p_clock !== undefined && p_clock.tq >= 1 && c.idDet.t > 0) {
            return { st: p_clock.now_fleet >= c.idDet.t + window_ms ?
                         'confirmed' : 'candidate',
                     veto_clock: 'fleet' };
        }
        if (p_clock !== undefined && (c.idDet.origin ?? 0) > 0) {
            return { st: p_clock.now_mono >= (c.idDet.origin ?? 0) + window_ms ?
                         'confirmed' : 'candidate',
                     veto_clock: 'local' };
        }
        return { st: 'candidate', veto_clock: '' };
    };

    // 3. the table, sorted by tid
    const out: WmTarget[] = clusters.map((c) => {
        const dec = decisionOf.get(c);
        const serve = servesOf.get(c);
        let st: WmState;
        let state_by: string;
        let veto_clock: WmVetoClock = '';
        if (serve !== undefined &&
            !(dec !== undefined && dec.st === 'dismissed' && dec.t > serve.t)) {
            // the payload already left the rail — 'served' overrides
            // 'confirmed'/'candidate' at any t; only a LATER dismiss wins
            st = 'served';
            state_by = 'serves';
        } else if (dec !== undefined) {
            st = dec.st;
            state_by = 'operator';
        } else {
            const pol = p_policies !== undefined ? p_policies[c.cls] : undefined;
            const verdict = fn_policyState(c);
            st = verdict.st;
            state_by = pol !== undefined ? pol.kind : 'operator_confirm';
            veto_clock = verdict.veto_clock;
        }
        return {
            tid: c.idDet.id,
            cls: c.cls,
            pos: c.pos,
            unc_m: c.unc_m,
            coarse: c.coarse,
            conf: c.conf,
            st: st,
            state_by: state_by,
            veto_clock: veto_clock,
            members: c.members.map((m) => m.id),
            srcs: [...new Set(c.members.map((m) => m.src))].sort(),
        };
    });
    out.sort((a, b) => (a.tid < b.tid ? -1 : (a.tid > b.tid ? 1 : 0)));
    return out;
}

/** Diff two tables (old -> new). See WmDiff for the event mapping. */
export function fn_wmDiff(p_prev: WmTarget[], p_next: WmTarget[]): WmDiff {
    const prevByTid = new Map(p_prev.map((t) => [t.tid, t]));
    const prevOfMember = new Map<string, WmTarget>();
    for (const t of p_prev) for (const m of t.members) prevOfMember.set(m, t);
    const nextTids = new Set(p_next.map((t) => t.tid));
    const diff: WmDiff = { added: [], updated: [], stateChanged: [], removed: [], prev_tids: {} };
    for (const t of p_next) {
        // the previous clusters this one continues = those sharing a member
        const overlap = new Set<string>();
        for (const m of t.members) {
            const p = prevOfMember.get(m);
            if (p !== undefined) overlap.add(p.tid);
        }
        if (overlap.size === 0) {
            diff.added.push(t);
            continue;
        }
        // the reference: the same tid if it survived, else the largest
        // continued cluster (ties: smallest tid)
        const sorted = [...overlap].sort();
        let prev: WmTarget | undefined = overlap.has(t.tid) ? prevByTid.get(t.tid) : undefined;
        if (prev === undefined) {
            for (const tid of sorted) {
                const c = prevByTid.get(tid) as WmTarget;
                if (prev === undefined || c.members.length > prev.members.length) prev = c;
            }
        }
        const p = prev as WmTarget;
        const prevTids = sorted.filter((x) => x !== t.tid);
        const moved = fn_wmDistM(p.pos, t.pos) > t.unc_m * WM_UPDATE_FACTOR;
        const membersChanged = p.members.length !== t.members.length ||
            p.members.some((m, i) => t.members[i] !== m);
        /* GL-0102 (DE-0006 twin): the reported unc moves on its own when
         *  the coarse floor lifts or engages - consumers read a new
         *  region size even if the centre did not move */
        const uncChanged = p.coarse !== t.coarse || p.unc_m !== t.unc_m;
        if (moved || membersChanged || prevTids.length > 0 || uncChanged) diff.updated.push(t);
        if (prevTids.length > 0) diff.prev_tids[t.tid] = prevTids;
        if (p.st !== t.st) diff.stateChanged.push({ target: t, from: p.st, to: t.st });
    }
    for (const t of p_prev) {
        if (!nextTids.has(t.tid)) diff.removed.push(t.tid);
    }
    return diff;
}

/**
 * The roster "wm" digest input: the sorted list of tid:state:member_count
 * lines joined by ';' — both sides hash this exact string (SHA-256,
 * first 16 hex chars).
 */
export function fn_wmDigestInput(p_targets: WmTarget[]): string {
    return p_targets
        .map((t) => `${t.tid}:${t.st}:${t.members.length}`)
        .sort()
        .join(';');
}

/**
 * The detection-cap policy: beyond max, drop the oldest by (t, id) (t 0
 * last). A function of the set alone, so the kept set is the same on
 * every node. Returns the detection ids to remove.
 */
export function fn_wmCapDropIds(p_detections: WmDetection[], p_max: number): string[] {
    const excess = p_detections.length - p_max;
    if (excess <= 0) return [];
    return [...p_detections].sort(fn_detLess).slice(0, excess).map((d) => d.id);
}
