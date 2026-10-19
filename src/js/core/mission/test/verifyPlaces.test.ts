/**
 * MP-0309 (AIM-D4a) — the places + AI-assumptions verifier rules.
 *
 *   PLC-001 — an unbound place (placeholder set or no confirmed
 *       geometry) is an ERROR even when nothing references it: the
 *       validator stays silent about unreferenced unbound declarations
 *       (they are a normal authoring state right after an AI import),
 *       so the deploy gate is the surface that must block.
 *   PLC-002 — a bound place whose geometry no longer matches its
 *       bound_hash moved since import: one WARNING per moved place,
 *       ack-gated (fn_ackKey), silent on a matching hash, a missing
 *       hash, and on placeholders (PLC-001 owns those).
 *   ASM-001 — every op-level AI assumption is one ack-gated WARNING
 *       on its own path; distinct entries get distinct ack keys.
 *
 * The fixture pairs live in __fixtures__/verify/ (the auto-discovery
 * harness runs them); this suite pins severities, paths and ack keys.
 */

import { fn_verifyOperation, fn_ackKey } from '../verify/index';
import { fn_placeBoundHash } from '../places/places';
import type { Finding } from '../verify/types';
import type { Operation } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toContain(needle: unknown): void;
    not: { toBe(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function clone(v: any): any {
    return JSON.parse(JSON.stringify(v));
}

function fn_hits(p_op: unknown, p_rule: string): Finding[] {
    return fn_verifyOperation(clone(p_op) as Operation)
        .filter((f) => f.rule === p_rule);
}

/** a minimal valid op carrying a bound point place (hash-matching). */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose test fixture the cases mutate freely */
function fn_baseOp(): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'places_gate',
        places: {
            pad: { type: 'point', hint: 'pad', pos: [30.1, 31.1, 30] },
        },
        roles: { scout: { count: 1, vehicle: 'copter' } },
        missions: {
            scout: {
                main: {
                    trigger: 'op.start',
                    end: 'hold',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                        { id: 'r', nav: 'rtl' },
                    ],
                },
            },
        },
    };
}

describe('MP-0309 (D4a) — PLC-001 unbound place blocks', () => {

    it('an explicit placeholder is an error at its declaration path', () => {
        const op = fn_baseOp();
        op.places.spare_pad = { type: 'point', hint: 'pad', placeholder: true, pos: [30.2, 31.2] };
        const hits = fn_hits(op, 'PLC-001');
        expect(hits.length).toBe(1);
        expect(hits[0].sev).toBe('error');
        expect(hits[0].path).toBe('places.spare_pad');
        expect(hits[0].msg).toContain('placeholder');
    });

    it('a declaration with no geometry at all is an error', () => {
        const op = fn_baseOp();
        op.places.landing_zone = { type: 'polygon', hint: 'search' };
        const hits = fn_hits(op, 'PLC-001');
        expect(hits.length).toBe(1);
        expect(hits[0].path).toBe('places.landing_zone');
        expect(hits[0].msg).toContain('no confirmed geometry');
    });

    it('unreferenced unbound places still surface (validation stays green)', () => {
        const op = fn_baseOp();
        op.places.spare_pad = { type: 'point', placeholder: true };
        // the whole verify run must NOT be the VER-000 validation gate
        const all = fn_verifyOperation(clone(op) as Operation);
        expect(all.some((f) => f.rule === 'VER-000')).toBe(false);
        expect(all.some((f) => f.rule === 'PLC-001' && f.sev === 'error')).toBe(true);
    });

    it('a bound place (geometry present, placeholder unset) is silent', () => {
        expect(fn_hits(fn_baseOp(), 'PLC-001')).toEqual([]);
    });
});

describe('MP-0309 (D4a) — PLC-002 place moved warns', () => {

    it('a stale bound_hash is one ack-gated warning', () => {
        const op = fn_baseOp();
        op.places.pad.bound_hash = 'sha256:stale';
        const hits = fn_hits(op, 'PLC-002');
        expect(hits.length).toBe(1);
        expect(hits[0].sev).toBe('warning');
        expect(hits[0].path).toBe('places.pad');
        expect(hits[0].msg).toContain('moved');
        expect(typeof fn_ackKey(hits[0])).toBe('string');
    });

    it('a matching bound_hash is silent', () => {
        const op = fn_baseOp();
        op.places.pad.bound_hash = fn_placeBoundHash({ type: 'point', pos: [30.1, 31.1, 30] });
        expect(fn_hits(op, 'PLC-002')).toEqual([]);
    });

    it('no bound_hash (never stamped) and placeholders are silent', () => {
        const op = fn_baseOp();
        expect(fn_hits(op, 'PLC-002')).toEqual([]);      // never stamped
        op.places.pad.placeholder = true;
        op.places.pad.bound_hash = 'sha256:stale';
        // a placeholder is PLC-001's error — the moved-check stays off it
        expect(fn_hits(op, 'PLC-002')).toEqual([]);
        expect(fn_hits(op, 'PLC-001').length).toBe(1);
    });
});

describe('MP-0309 (D4a) — ASM-001 assumptions need acks', () => {

    it('one warning per assumption, at its own path, with distinct ack keys', () => {
        const op = fn_baseOp();
        op.assumptions = [
            { id: 'a1', text: 'the drone patrols at 40 m' },
            { id: 'a2', text: 'one scout is available' },
        ];
        const hits = fn_hits(op, 'ASM-001');
        expect(hits.length).toBe(2);
        expect(hits.every((f) => f.sev === 'warning')).toBe(true);
        expect(hits[0].path).toBe('assumptions[0]');
        expect(hits[1].path).toBe('assumptions[1]');
        expect(hits[0].msg).toContain('a1');
        expect(hits[1].msg).toContain('one scout is available');
        const keys = hits.map(fn_ackKey);
        expect(keys[0]).not.toBe(keys[1]);
    });

    it('an op without assumptions is silent', () => {
        expect(fn_hits(fn_baseOp(), 'ASM-001')).toEqual([]);
    });
});
