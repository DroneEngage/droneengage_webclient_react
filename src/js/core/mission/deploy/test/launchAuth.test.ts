/**
 * TASK-P4F-06 — the launch-authorization card model (pure tests).
 *
 * Pins the deploy card's enable rules (site switch, envelope hash,
 * typed confirmation, send-in-flight), the badge classes, the validity
 * select options and the run-view alert diff (launched / refused).
 */
import {
    fn_launchView, fn_typedConfirmOk, fn_fmtGrantLeft,
    fn_launchValidityOptions, fn_launchDefaultValidity,
    fn_launchCard, fn_launchBadge, fn_launchReauthOffered,
    type LaunchStatusView,
} from '../launchAuth';
import { fn_launchAlerts } from '../../run/launchAlerts';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    not: {
        toBe(expected: unknown): void;
        toBeNull(): void;
        toEqual(expected: unknown): void;
    };
};
/* eslint-enable no-unused-vars */

describe('P4F-06 launchAuth — fn_launchView', () => {
    it('is null while neither source ever reported launch state', () => {
        expect(fn_launchView(undefined, null)).toBeNull();
        expect(fn_launchView(null, undefined)).toBeNull();
        expect(fn_launchView('garbage', null)).toBeNull();
    });

    it('decodes the 1087 wire keys into the normalized view', () => {
        const v = fn_launchView({
            grant: 'valid', id: 'abcd1234', left_s: 3600, uses_left: 2,
            ready: true, reasons: [], age_s: 4,
        }, null);
        expect(v).toEqual({
            st: 'valid', id: 'abcd1234', why: undefined,
            leftS: 3600, usesLeft: 2, ready: true,
            reasons: [], ageS: 4, lastRefusal: undefined,
        });
    });

    it('falls back to the session grant fold for fields 1087 omits', () => {
        const v = fn_launchView(
            { grant: 'none' },
            { id: 'gid-9', st: 'valid', leftS: 100 });
        // the 1087 fold is authoritative — 'none' beats the fold's 'valid'
        expect(v?.st).toBe('none');
        expect(v?.id).toBe('gid-9');
    });

    it('rejects wire states outside the frozen vocabulary', () => {
        const v = fn_launchView({ grant: 'weird', id: 'x' }, null);
        expect(v?.st).toBe('none');
        expect(v?.id).toBe('x');
    });

    it('carries the last_refusal summary for the refused alert', () => {
        const v = fn_launchView({ grant: 'valid', last_refusal: 'outside envelope' }, null);
        expect(v?.lastRefusal).toBe('outside envelope');
    });
});

describe('P4F-06 launchAuth — typed confirmation + formatting', () => {
    it('typed match is trimmed and case-insensitive', () => {
        expect(fn_typedConfirmOk('Recon-1', '  recon-1 ')).toBe(true);
        expect(fn_typedConfirmOk('Recon-1', 'recon-2')).toBe(false);
        expect(fn_typedConfirmOk('Recon-1', '')).toBe(false);
        expect(fn_typedConfirmOk('', 'x')).toBe(false);
    });

    it('formats left_s as h/m/s', () => {
        expect(fn_fmtGrantLeft(11400)).toBe('3 h 10 m');
        expect(fn_fmtGrantLeft(720)).toBe('12 m 00 s');
        expect(fn_fmtGrantLeft(45)).toBe('45 s');
        expect(fn_fmtGrantLeft(undefined)).toBe('—');
        expect(fn_fmtGrantLeft(-5)).toBe('—');
    });
});

describe('P4F-06 launchAuth — validity options', () => {
    it('offers 1 h / 4 h capped at the envelope maximum', () => {
        expect(fn_launchValidityOptions(86400)).toEqual([
            { s: 3600, max: false }, { s: 14400, max: false }, { s: 86400, max: true }]);
        expect(fn_launchValidityOptions(14400)).toEqual([
            { s: 3600, max: false }, { s: 14400, max: true }]);
        expect(fn_launchValidityOptions(3600)).toEqual([{ s: 3600, max: true }]);
        expect(fn_launchValidityOptions(7200)).toEqual([
            { s: 3600, max: false }, { s: 7200, max: true }]);
        expect(fn_launchValidityOptions(0)).toEqual([]);
    });

    it('defaults to 4 h capped at the envelope maximum', () => {
        expect(fn_launchDefaultValidity(86400)).toBe(14400);
        expect(fn_launchDefaultValidity(3600)).toBe(3600);
    });
});

describe('P4F-06 launchAuth — the authorize card', () => {
    const BASE = {
        name: 'u1', hasEnvelope: true,
        pkgEnvelopeHash: 'sha256:abc', unitEnvelopeHash: 'sha256:abc',
        siteAutoLaunch: true, typed: 'u1',
    };

    it('hides entirely when the role package has no launch block', () => {
        const c = fn_launchCard({ ...BASE, hasEnvelope: false });
        expect(c.show).toBe(false);
    });

    it('authorizes only on a typed-name match', () => {
        expect(fn_launchCard({ ...BASE, typed: 'u1' }).canAuthorize).toBe(true);
        expect(fn_launchCard({ ...BASE, typed: 'other' }).canAuthorize).toBe(false);
        expect(fn_launchCard({ ...BASE, typed: '' }).canAuthorize).toBe(false);
    });

    it('blocks when the unit site switch is off', () => {
        const c = fn_launchCard({ ...BASE, siteAutoLaunch: false });
        expect(c.block).toBe('site_off');
        expect(c.canAuthorize).toBe(false);
    });

    it('blocks when the reported envelope hash differs', () => {
        const c = fn_launchCard({ ...BASE, unitEnvelopeHash: 'sha256:other' });
        expect(c.block).toBe('hash_mismatch');
        expect(c.canAuthorize).toBe(false);
    });

    it('a missing reported hash does not block (older unit)', () => {
        const c = fn_launchCard({ ...BASE, unitEnvelopeHash: undefined });
        expect(c.block).toBeNull();
        expect(c.canAuthorize).toBe(true);
    });

    it('a send in flight shows sending and disables', () => {
        const c = fn_launchCard({ ...BASE, pendingSends: 2 });
        expect(c.state).toBe('sending');
        expect(c.canAuthorize).toBe(false);
    });

    it('an exhausted budget shows no_answer and allows retry', () => {
        const c = fn_launchCard({ ...BASE, noAnswer: true });
        expect(c.state).toBe('no_answer');
        expect(c.canAuthorize).toBe(true);
        // a spent budget still carrying its send count is also no_answer
        const spent = fn_launchCard({ ...BASE, pendingSends: 3, noAnswer: true });
        expect(spent.state).toBe('no_answer');
        expect(spent.canAuthorize).toBe(true);
    });

    it('a live grant keeps the button off; void re-opens it', () => {
        const c_valid = fn_launchCard({ ...BASE, view: { st: 'valid' } });
        expect(c_valid.state).toBe('valid');
        expect(c_valid.canAuthorize).toBe(false);
        const c_void = fn_launchCard({ ...BASE, view: { st: 'void', why: 'expired' } });
        expect(c_void.state).toBe('void');
        expect(c_void.canAuthorize).toBe(true);
        const c_rej = fn_launchCard({ ...BASE, view: { st: 'rejected', why: 'denied' } });
        expect(c_rej.state).toBe('rejected');
        expect(c_rej.canAuthorize).toBe(true);
    });
});

describe('P4F-06 launchAuth — badge + re-authorize', () => {
    it('maps each grant state to its badge class', () => {
        expect(fn_launchBadge(null)).toBeNull();
        expect(fn_launchBadge(undefined)).toBeNull();
        expect(fn_launchBadge({ st: 'valid' })?.cls).toBe('bg-success');
        expect(fn_launchBadge({ st: 'void' })?.cls).toBe('bg-danger');
        expect(fn_launchBadge({ st: 'rejected' })?.cls).toBe('bg-danger');
        expect(fn_launchBadge({ st: 'used' })?.cls).toBe('bg-secondary');
        expect(fn_launchBadge({ st: 'none' })?.cls).toBe('bg-secondary');
    });

    it('offers re-authorize on void/none/rejected launch-capable units', () => {
        expect(fn_launchReauthOffered({ st: 'void' }, true)).toBe(true);
        expect(fn_launchReauthOffered({ st: 'none' }, true)).toBe(true);
        expect(fn_launchReauthOffered({ st: 'rejected' }, true)).toBe(true);
        expect(fn_launchReauthOffered({ st: 'valid' }, true)).toBe(false);
        expect(fn_launchReauthOffered(null, true)).toBe(true);
        expect(fn_launchReauthOffered({ st: 'void' }, false)).toBe(false);
    });
});

describe('P4F-06 launchAlerts — the run-view alert diff', () => {
    it('never alerts on a unit’s first sighting', () => {
        const next: Map<string, LaunchStatusView | null> = new Map(
            [['u1', { st: 'used', usesLeft: 0, lastRefusal: 'x' }]]);
        expect(fn_launchAlerts(new Map(), next)).toEqual([]);
    });

    it('alerts when a counted use went down (unattended launch)', () => {
        const prev: Map<string, LaunchStatusView | null> = new Map(
            [['u1', { st: 'valid', usesLeft: 2 }]]);
        const next: Map<string, LaunchStatusView | null> = new Map(
            [['u1', { st: 'valid', usesLeft: 1, id: 'g1' }]]);
        expect(fn_launchAlerts(prev, next)).toEqual([
            { party: 'u1', kind: 'launched', detail: 'g1' }]);
    });

    it('alerts when the grant folded valid -> used', () => {
        const prev: Map<string, LaunchStatusView | null> = new Map(
            [['u1', { st: 'valid' }]]);
        const next: Map<string, LaunchStatusView | null> = new Map(
            [['u1', { st: 'used', id: 'g1' }]]);
        expect(fn_launchAlerts(prev, next)).toEqual([
            { party: 'u1', kind: 'launched', detail: 'g1' }]);
    });

    it('alerts on a new last_refusal summary', () => {
        const prev: Map<string, LaunchStatusView | null> = new Map(
            [['u1', { st: 'valid', lastRefusal: 'old' }]]);
        const next: Map<string, LaunchStatusView | null> = new Map(
            [['u1', { st: 'valid', lastRefusal: 'outside envelope' }]]);
        expect(fn_launchAlerts(prev, next)).toEqual([
            { party: 'u1', kind: 'refused', detail: 'outside envelope' }]);
    });

    it('stays quiet on identical or empty snapshots', () => {
        const same = { st: 'valid' as const, usesLeft: 1 };
        expect(fn_launchAlerts(new Map([['u1', same]]), new Map([['u1', same]]))).toEqual([]);
        // a unit that left the run is not a launch alert
        expect(fn_launchAlerts(new Map([['u1', same]]), new Map())).toEqual([]);
    });
});
