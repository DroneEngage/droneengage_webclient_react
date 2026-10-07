/**
 * TASK-P4F-06 — the launch-authorization card model (pure).
 *
 * What the deploy wizard's start step and the run view's grant badge
 * both need, with no sockets/DOM/storage: merging the two grant sources
 * (the 1087 `sv.launch` block and the deploy session's 1094 grant fold)
 * into one view, the authorize-card enable/state rules, the typed
 * confirmation check, the validity-select options and the badge look.
 *
 * Wire field names decode at the boundary (sv.launch.left_s ->
 * view.leftS). `st` follows the frozen wire vocabulary: 'none' exists
 * only on the 1087 fold, 'rejected' only on a {a:"grant"} reply.
 */

import type { LaunchGrantState } from './deploySession';

/** the decoded view of one unit's launch-grant state. */
export interface LaunchStatusView {
    st: 'none' | 'valid' | 'void' | 'used' | 'rejected';
    id?: string;                    // grant id or its id8 prefix
    why?: string;                   // void / rejected reason
    leftS?: number;                 // seconds left on a valid grant
    usesLeft?: number;
    ready?: boolean;                // standby preflight result
    reasons?: string[];             // standby preflight blockers
    ageS?: number;                  // age of the preflight report
    lastRefusal?: string;           // last LAUNCH_REFUSED summary
}

const C_GRANT_ST = new Set(['none', 'valid', 'void', 'used', 'rejected']);

function fn_num(v: unknown): number | undefined {
    return (typeof v === 'number' && isFinite(v)) ? v : undefined;
}

/**
 * Merge the unit's 1087 `sv.launch` block (authoritative — `p_launch`
 * carries wire keys) with the deploy session's grant fold (`p_grant`,
 * the 1094 reply / status-reply fold). Returns null when neither source
 * ever reported launch state — the UI then shows no badge at all.
 */
export function fn_launchView(p_launch: unknown,
    p_grant?: LaunchGrantState | null): LaunchStatusView | null {
    const l = (p_launch !== null && typeof p_launch === 'object')
        ? p_launch as Record<string, unknown> : undefined;
    if (l === undefined && (p_grant === undefined || p_grant === null)) return null;
    const c_stWire = (l !== undefined && typeof l.grant === 'string'
        && C_GRANT_ST.has(l.grant)) ? l.grant as LaunchStatusView['st'] : undefined;
    const c_st: LaunchStatusView['st'] = c_stWire ?? p_grant?.st ?? 'none';
    const c_reasons = (l !== undefined && Array.isArray(l.reasons))
        ? l.reasons.filter((r): r is string => typeof r === 'string')
        : undefined;
    return {
        st: c_st,
        id: (typeof l?.id === 'string' && l.id !== '') ? l.id : p_grant?.id,
        why: (typeof l?.why === 'string' && l.why !== '') ? l.why : p_grant?.why,
        leftS: fn_num(l?.left_s) ?? p_grant?.leftS,
        usesLeft: fn_num(l?.uses_left) ?? p_grant?.usesLeft,
        ready: (typeof l?.ready === 'boolean') ? l.ready : undefined,
        reasons: c_reasons,
        ageS: fn_num(l?.age_s),
        lastRefusal: (typeof l?.last_refusal === 'string' && l.last_refusal !== '')
            ? l.last_refusal : undefined,
    };
}

/** the Authorize button's typed confirmation — trimmed, case-insensitive. */
export function fn_typedConfirmOk(p_expected: string, p_typed: string): boolean {
    return typeof p_expected === 'string' && p_expected !== ''
        && typeof p_typed === 'string'
        && p_typed.trim().toLowerCase() === p_expected.trim().toLowerCase();
}

/** "3 h 12 m" / "12 m 05 s" — the left_s rendering the badge and the
 *  START confirmation share. */
export function fn_fmtGrantLeft(p_s: number | undefined): string {
    if (typeof p_s !== 'number' || !isFinite(p_s) || p_s < 0) return '—';
    const s = Math.round(p_s);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h} h ${String(m).padStart(2, '0')} m`;
    if (m > 0) return `${m} m ${String(sec).padStart(2, '0')} s`;
    return `${sec} s`;
}

/**
 * The validity select's options: '1 h' and '4 h' when the envelope cap
 * allows them, plus the envelope maximum itself (flagged). The result is
 * sorted and deduped; a cap under 1 h collapses to just the cap.
 */
export function fn_launchValidityOptions(p_capS: number): { s: number; max: boolean }[] {
    const cap = (typeof p_capS === 'number' && isFinite(p_capS) && p_capS > 0)
        ? Math.floor(p_capS) : 0;
    const out: { s: number; max: boolean }[] = [];
    if (cap >= 3600) out.push({ s: 3600, max: cap === 3600 });
    if (cap >= 14400) out.push({ s: 14400, max: cap === 14400 });
    if (cap > 0 && (out.length === 0 || out[out.length - 1].s !== cap)) {
        out.push({ s: cap, max: true });
    }
    return out;
}

/** the select's default: 4 h, capped at the envelope maximum. */
export function fn_launchDefaultValidity(p_capS: number): number {
    const cap = (typeof p_capS === 'number' && isFinite(p_capS) && p_capS > 0)
        ? Math.floor(p_capS) : 14400;
    return Math.min(14400, cap);
}

/** the authorize card's inputs — every field resolved by the caller. */
export interface LaunchCardInput {
    /** unit display name — the typed confirmation target */
    name: string;
    /** the role's compiled package carries a launch envelope */
    hasEnvelope: boolean;
    /** pkg.launch.envelope_hash of the compiled package */
    pkgEnvelopeHash?: string;
    /** ready.site_auto_launch — the unit's own config gate */
    siteAutoLaunch?: boolean;
    /** ready.launch.envelope_hash the unit reported */
    unitEnvelopeHash?: string;
    /** typed confirmation text (card-local input) */
    typed?: string;
    /** authorize sends in flight inside the resend budget */
    pendingSends?: number;
    /** the resend budget ran out without a grant reply */
    noAnswer?: boolean;
    /** the normalized grant view (fn_launchView) */
    view?: LaunchStatusView | null;
}

export type LaunchCardBlock = 'site_off' | 'hash_mismatch' | null;
export type LaunchCardState =
    'idle' | 'sending' | 'no_answer' | 'valid' | 'rejected' | 'void' | 'used';

export interface LaunchCardView {
    /** false = render nothing (the role's package has no launch block) */
    show: boolean;
    block: LaunchCardBlock;
    state: LaunchCardState;
    /** Authorize enabled: no block, typed confirmation matches, nothing
     *  in flight, and the unit is not already holding a live grant. */
    canAuthorize: boolean;
    ready?: boolean;
    reasons?: string[];
}

/**
 * The authorize card's rendered state. Enable rules (spec §1.6):
 * the unit's site switch must be on, the unit's reported envelope hash
 * must equal the compiled package's, the typed name must match, and no
 * send may be in flight. A grant already 'valid' or 'used' also keeps
 * the button off — re-authorize is offered on void/none instead.
 */
export function fn_launchCard(p_in: LaunchCardInput): LaunchCardView {
    const c_view = p_in.view ?? null;
    let block: LaunchCardBlock = null;
    if (p_in.siteAutoLaunch === false) {
        block = 'site_off';
    } else if (p_in.unitEnvelopeHash !== undefined && p_in.pkgEnvelopeHash !== undefined
        && p_in.unitEnvelopeHash !== p_in.pkgEnvelopeHash) {
        block = 'hash_mismatch';
    }
    let state: LaunchCardState = 'idle';
    if (c_view !== null && (c_view.st === 'valid' || c_view.st === 'rejected'
        || c_view.st === 'void' || c_view.st === 'used')) {
        state = c_view.st;
    } else if (p_in.noAnswer === true) {
        // the send budget ran out — no_answer wins over the spent
        // pendingSends count (the loop is no longer in flight)
        state = 'no_answer';
    } else if ((p_in.pendingSends ?? 0) > 0) {
        state = 'sending';
    }
    const c_inFlight = (p_in.pendingSends ?? 0) > 0 && p_in.noAnswer !== true;
    const canAuthorize = block === null
        && fn_typedConfirmOk(p_in.name, p_in.typed ?? '')
        && c_inFlight === false
        && state !== 'valid' && state !== 'used' && state !== 'sending';
    return {
        show: p_in.hasEnvelope === true,
        block,
        state,
        canAuthorize,
        ready: c_view?.ready,
        reasons: c_view?.reasons,
    };
}

export interface LaunchBadge {
    st: LaunchStatusView['st'];
    /** bootstrap badge class ('bg-success' etc.) */
    cls: string;
}

/**
 * The run-card badge look per grant state (spec §2 table): 'valid' is
 * green, 'void'/'rejected' red, 'none'/'used' grey. Returns null when
 * the unit never reported launch state — the badge stays off the card.
 */
export function fn_launchBadge(p_v: LaunchStatusView | null | undefined): LaunchBadge | null {
    if (p_v === null || p_v === undefined) return null;
    switch (p_v.st) {
        case 'valid': return { st: 'valid', cls: 'bg-success' };
        case 'void': return { st: 'void', cls: 'bg-danger' };
        case 'rejected': return { st: 'rejected', cls: 'bg-danger' };
        case 'used': return { st: 'used', cls: 'bg-secondary' };
        default: return { st: 'none', cls: 'bg-secondary' };
    }
}

/**
 * Is a re-authorize offered on this unit? Spec §2: when the grant state
 * is 'void' (new_boot | expired | revoked | replaced) or 'none' on a
 * launch-capable unit. `p_hasEnvelope` is the caller's knowledge that the
 * unit's loaded role declares a launch envelope.
 */
export function fn_launchReauthOffered(p_v: LaunchStatusView | null | undefined,
    p_hasEnvelope: boolean): boolean {
    if (p_hasEnvelope !== true) return false;
    if (p_v === null || p_v === undefined) return true;
    return p_v.st === 'none' || p_v.st === 'void' || p_v.st === 'rejected';
}
