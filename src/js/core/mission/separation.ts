/**
 * TASK-P4B-07 — the separation monitor decision (pure).
 *
 * Layers keep vehicles apart by construction; this module is the monitor
 * that catches what construction missed. The supervisor's 1 Hz tick feeds
 * it the roster snapshot; it answers two questions deterministically:
 *
 *   1. which peers violate separation right now — `sep` (status 1087)
 *   2. which of those earn a journal line — `notify` (SEP_ALERT
 *      <party> h=… v=…, at most one line per peer per 10 s)
 *
 * A peer counts only when its roster entry is fresh (age <
 * SEP_PEER_MAX_AGE_MS), it is not a static unit (static units never fly,
 * SU amendment) and it carries a usable [lat, lng, alt_rel_m] position.
 * A violation is h < min_hsep_m AND v < min_vsep_m — strict, like the
 * spec. With sep_policy 'block_new' a journaled alert also sets
 * block_until_ms = now + 30 s (the caller gates new activations on it
 * and journals SEP_BLOCK when one is refused). No FC command comes out
 * of this — ever.
 *
 * The C++ twin (de_comm src/de_mission_supervisor/sv_sep.cpp) implements
 * the identical decision; sep_vectors.json pins both.
 *
 * Pure: no DOM, no globals, no clock — `now_ms` and the caller's per-peer
 * last-alert stamps come in, and metre output is rounded to 0.01.
 */

import { fn_dist, fn_roundM, type LatLng } from './geo/geoCore';

/* ------------------------------------------------------------------ *
 *  Constants (spec §Parameters)                                       *
 * ------------------------------------------------------------------ */

/** op params min_hsep_m default (metres). */
export const SEP_HSEP_M_DEFAULT = 20;
/** op params min_vsep_m default (metres). */
export const SEP_VSEP_M_DEFAULT = 5;
/** only a roster entry younger than this counts as "alive" here. */
export const SEP_PEER_MAX_AGE_MS = 3000;
/** one SEP_ALERT journal line per peer per this window. */
export const SEP_ALERT_GAP_MS = 10000;
/** sep_policy 'block_new': new activations blocked this long after an alert. */
export const SEP_BLOCK_MS = 30000;

/* ------------------------------------------------------------------ *
 *  Input / output                                                     *
 * ------------------------------------------------------------------ */

/** one roster peer: wire ms fields already decoded by the caller. */
export interface SepPeer {
    /** peer party id (ms.src). */
    party: string;
    /** [lat, lng, alt_rel_m] (ms.pos); absent/invalid peers are skipped. */
    pos?: unknown;
    /** roster age in ms at `now_ms`; only < SEP_PEER_MAX_AGE_MS counts. */
    age_ms?: unknown;
    /** static unit — excluded from separation checks (SU amendment). */
    is_static?: unknown;
}

/** this vehicle: `pos` [lat,lng,alt_rel_m]; no fix => no check runs. */
export interface SepSelf {
    party?: unknown;
    pos?: unknown;
}

export interface SepInput {
    /** the caller's monotonic ms stamp (drives the 10 s throttle + block). */
    now_ms: number;
    self?: SepSelf | null;
    /** roster peers (self excluded upstream is fine; we guard anyway). */
    peers?: SepPeer[] | null;
    /** op params; invalid/absent falls back to the spec defaults. */
    min_hsep_m?: unknown;
    min_vsep_m?: unknown;
    /** 'alert' (default) | 'block_new'. */
    sep_policy?: unknown;
    /** {party: monotonic ms of its last SEP_ALERT} — caller-owned state. */
    last_ms?: Record<string, unknown> | null;
}

/** one violating peer: h/v rounded to 0.01 m (the journal's numbers). */
export interface SepHit {
    party: string;
    h: number;
    v: number;
}

export interface SepResult {
    ok: true;
    /** every violating peer, party-sorted — status 1087 `sep`. */
    sep: SepHit[];
    /** the subset whose 10 s window expired — journal SEP_ALERT for each. */
    notify: SepHit[];
    /** 'block_new' + a fresh alert => activations blocked until this stamp. */
    block_until_ms?: number;
}

/* ------------------------------------------------------------------ *
 *  The decision                                                       *
 * ------------------------------------------------------------------ */

/** [lat, lng] when pos is a usable fix, else null. */
function fn_peerPos2(p_pos: unknown): LatLng | null {
    if (!Array.isArray(p_pos) || p_pos.length < 2) return null;
    const [lat, lng] = p_pos;
    if (typeof lat !== 'number' || !isFinite(lat)) return null;
    if (typeof lng !== 'number' || !isFinite(lng)) return null;
    return [lat, lng];
}

/** the alt_rel of a usable fix (0 when the wire entry lacks it). */
function fn_peerAlt(p_pos: unknown): number {
    if (!Array.isArray(p_pos) || p_pos.length < 3) return 0;
    const alt = p_pos[2];
    return (typeof alt === 'number' && isFinite(alt)) ? alt : 0;
}

/** a positive-number param with a spec default when absent/invalid. */
function fn_param(p_v: unknown, p_dflt: number): number {
    return (typeof p_v === 'number' && isFinite(p_v) && p_v > 0) ? p_v : p_dflt;
}

/**
 * The alive-and-relevant peers of a roster snapshot: fresh (< 3 s),
 * positioned, non-static, not us. Returned party-sorted so every caller
 * (monitor tick, climb-check, GCS) walks the identical order.
 */
export function fn_sepPeers(p_peers: SepPeer[] | null | undefined,
    p_self_party: unknown): SepPeer[] {
    const out: SepPeer[] = [];
    for (const peer of p_peers ?? []) {
        if (peer === null || typeof peer !== 'object') continue;
        if (typeof peer.party !== 'string' || peer.party === '') continue;
        if (typeof p_self_party === 'string' && peer.party === p_self_party) continue;
        if (peer.is_static === true) continue;
        if (typeof peer.age_ms !== 'number' || !isFinite(peer.age_ms)) continue;
        if (peer.age_ms < 0 || peer.age_ms >= SEP_PEER_MAX_AGE_MS) continue;
        if (fn_peerPos2(peer.pos) === null) continue;
        out.push(peer);
    }
    out.sort((a, b) => (a.party < b.party) ? -1 : (a.party > b.party ? 1 : 0));
    return out;
}

/**
 * The 1 Hz decision. Never throws — a malformed input checks nothing
 * (a vehicle without a position fix cannot judge separation).
 */
export function fn_sepCheck(p_in: SepInput): SepResult {
    const selfPos = (p_in.self !== null && p_in.self !== undefined)
        ? fn_peerPos2(p_in.self.pos) : null;
    const empty: SepResult = { ok: true, sep: [], notify: [] };
    if (selfPos === null) return empty;

    const selfAlt = fn_peerAlt(p_in.self !== null && p_in.self !== undefined
        ? p_in.self.pos : undefined);
    const selfParty = p_in.self !== null && p_in.self !== undefined
        ? p_in.self.party : undefined;
    const hsep = fn_param(p_in.min_hsep_m, SEP_HSEP_M_DEFAULT);
    const vsep = fn_param(p_in.min_vsep_m, SEP_VSEP_M_DEFAULT);
    const last = (p_in.last_ms !== null && typeof p_in.last_ms === 'object')
        ? p_in.last_ms as Record<string, unknown> : {};

    const sep: SepHit[] = [];
    const notify: SepHit[] = [];
    for (const peer of fn_sepPeers(p_in.peers, selfParty)) {
        const h = fn_dist(selfPos, fn_peerPos2(peer.pos) as LatLng);
        const v = fn_roundM(Math.abs(selfAlt - fn_peerAlt(peer.pos)));
        if (!(h < hsep && v < vsep)) continue;
        const hit: SepHit = { party: peer.party, h, v };
        sep.push(hit);
        const prev = last[peer.party];
        if (typeof prev !== 'number' || !isFinite(prev)
            || p_in.now_ms - prev >= SEP_ALERT_GAP_MS) {
            notify.push(hit);
        }
    }

    const r: SepResult = { ok: true, sep, notify };
    if (p_in.sep_policy === 'block_new' && notify.length > 0) {
        r.block_until_ms = p_in.now_ms + SEP_BLOCK_MS;
    }
    return r;
}

/**
 * The instantiation-time proximity half of P4B-07: which fresh peers are
 * horizontally within `p_hsep_m` of `p_self_pos` right now (the vertical
 * change still runs — the layers differ). Caller journals
 * `SEP_NEAR_AT_CLIMB <party>` per entry; returns party-sorted hits.
 */
export function fn_sepNearHorizontal(p_self_pos: unknown, p_self_party: unknown,
    p_peers: SepPeer[] | null | undefined, p_hsep_m: unknown): SepHit[] {
    const selfPos = fn_peerPos2(p_self_pos);
    if (selfPos === null) return [];
    const hsep = fn_param(p_hsep_m, SEP_HSEP_M_DEFAULT);
    const out: SepHit[] = [];
    for (const peer of fn_sepPeers(p_peers, p_self_party)) {
        const h = fn_dist(selfPos, fn_peerPos2(peer.pos) as LatLng);
        if (h < hsep) out.push({ party: peer.party, h, v: 0 });
    }
    return out;
}
