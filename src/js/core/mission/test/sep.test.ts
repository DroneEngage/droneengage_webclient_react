/**
 * TASK-P4B-07 — separation-monitor conformance suite.
 *
 * `__fixtures__/sep_vectors.json` is the contract shared with the C++
 * twin (de_comm src/de_mission_supervisor/sv_sep.cpp): the same input
 * must produce the same violation set (`sep`), journal set (`notify`)
 * and `block_until_ms`. Each case is `call: 'check'|'near'` with an
 * `input` object; `expect` holds the exact result.
 *
 * Regenerate the expected values deliberately — never automatically:
 *
 *     UPDATE_SEP=1 CI=true npm test -- --watchAll=false sep
 */

import vectors from './__fixtures__/sep_vectors.json';
import {
    fn_sepCheck,
    fn_sepNearHorizontal,
    SEP_PEER_MAX_AGE_MS,
    SEP_ALERT_GAP_MS,
    SEP_BLOCK_MS,
} from '../separation';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare function require(id: string): { writeFileSync(path: string, data: string): void };
declare const process: { env: Record<string, string | undefined> };
declare const __dirname: string;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    not: { toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

const UPDATE_SEP = process.env.UPDATE_SEP === '1';

interface SepCase {
    name: string;
    call: 'check' | 'near';
    input: Record<string, unknown>;
    expect?: unknown;
}

/* ------------------------------------------------------------------ *
 *  Shared inputs                                                      *
 * ------------------------------------------------------------------ */

const NOW = 100000;
// self hovers at [30, 31] / 50 m rel
const SELF = { party: 'u_self', pos: [30, 31, 50] };
// ~10 m north of self (0.0000899 deg lat at R = 6371008.8), 3 m above
// (v = 3 clears the default vsep 5 gate)
const NEAR10 = [30.0000899, 31, 53];
// ~25 m north — beyond the default 20 m horizontal gate
const FAR25 = [30.0002249, 31, 53];

function fn_peer(party: string, pos: unknown, extra?: Record<string, unknown>) {
    return { party, pos, age_ms: 500, ...extra };
}

/* ------------------------------------------------------------------ *
 *  Vector cases                                                       *
 * ------------------------------------------------------------------ */

const CASES: SepCase[] = [
    // ---- check: eligibility -----------------------------------------
    { name: 'check: no peers -> empty', call: 'check',
        input: { now_ms: NOW, self: SELF, peers: [] } },
    { name: 'check: no self position -> empty', call: 'check',
        input: { now_ms: NOW, self: null,
            peers: [fn_peer('u_a', NEAR10)] } },
    { name: 'check: distant peer -> empty', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', [30.01, 31, 50])] } },
    { name: 'check: stale peer is skipped', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', NEAR10, { age_ms: SEP_PEER_MAX_AGE_MS })] } },
    { name: 'check: missing age is skipped', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [{ party: 'u_a', pos: NEAR10 }] } },
    { name: 'check: static unit is skipped', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', NEAR10, { is_static: true })] } },
    { name: 'check: self in peers is skipped', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_self', NEAR10), fn_peer('u_b', FAR25)] } },
    { name: 'check: peer without a fix is skipped', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', null), fn_peer('u_b', [30, 31])] } },

    // ---- check: the violation gate ----------------------------------
    { name: 'check: inside h and v -> violation + notify', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', NEAR10)] } },
    { name: 'check: inside h, outside v -> no violation', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', [30.0000899, 31, 56])] } },
    { name: 'check: outside h, inside v -> no violation', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', [30.0002249, 31, 50])] } },
    { name: 'check: h exactly on the gate is not a violation', call: 'check',
        input: { now_ms: NOW, self: SELF, min_hsep_m: 20,
            peers: [fn_peer('u_a', [30.0001799, 31, 50])] } },
    { name: 'check: custom thresholds', call: 'check',
        input: { now_ms: NOW, self: SELF, min_hsep_m: 30, min_vsep_m: 10,
            peers: [fn_peer('u_a', [30.0002249, 31, 58])] } },
    { name: 'check: two violators sort by party', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_z', NEAR10), fn_peer('u_a', [30.0000899, 31, 51])] } },

    // ---- check: the 10 s throttle ------------------------------------
    { name: 'check: recent last_ms throttles the journal line', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', NEAR10)],
            last_ms: { u_a: NOW - SEP_ALERT_GAP_MS + 1 } } },
    { name: 'check: a 10 s old alert re-notifies', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', NEAR10)],
            last_ms: { u_a: NOW - SEP_ALERT_GAP_MS } } },
    { name: 'check: throttle is per peer', call: 'check',
        input: { now_ms: NOW, self: SELF,
            peers: [fn_peer('u_a', NEAR10), fn_peer('u_b', [30.0000899, 31.0001, 51])],
            last_ms: { u_a: NOW - 1000 } } },

    // ---- check: sep_policy block_new ---------------------------------
    { name: 'check: block_new sets block_until_ms on a fresh alert', call: 'check',
        input: { now_ms: NOW, self: SELF, sep_policy: 'block_new',
            peers: [fn_peer('u_a', NEAR10)] } },
    { name: 'check: block_new without a notify sets no block', call: 'check',
        input: { now_ms: NOW, self: SELF, sep_policy: 'block_new',
            peers: [fn_peer('u_a', NEAR10)],
            last_ms: { u_a: NOW - 5000 } } },
    { name: 'check: alert policy never blocks', call: 'check',
        input: { now_ms: NOW, self: SELF, sep_policy: 'alert',
            peers: [fn_peer('u_a', NEAR10)] } },

    // ---- near: the instantiation climb check --------------------------
    { name: 'near: a fresh peer inside hsep is listed', call: 'near',
        input: { self_pos: SELF.pos, self_party: 'u_self',
            peers: [fn_peer('u_a', NEAR10)], hsep_m: 20 } },
    { name: 'near: beyond hsep -> empty', call: 'near',
        input: { self_pos: SELF.pos, self_party: 'u_self',
            peers: [fn_peer('u_a', FAR25)], hsep_m: 20 } },
    { name: 'near: vertical distance is ignored', call: 'near',
        input: { self_pos: SELF.pos, self_party: 'u_self',
            peers: [fn_peer('u_a', [30.0000899, 31, 120])], hsep_m: 20 } },
    { name: 'near: stale and static peers are skipped', call: 'near',
        input: { self_pos: SELF.pos, self_party: 'u_self',
            peers: [fn_peer('u_a', NEAR10, { age_ms: 9999 }),
                    fn_peer('u_b', NEAR10, { is_static: true })],
            hsep_m: 20 } },
    { name: 'near: no self fix -> empty', call: 'near',
        input: { self_pos: null, self_party: 'u_self',
            peers: [fn_peer('u_a', NEAR10)], hsep_m: 20 } },
];

/* ------------------------------------------------------------------ *
 *  Dispatch                                                           *
 * ------------------------------------------------------------------ */

function fn_run(c: SepCase): unknown {
    if (c.call === 'near') {
        const a = c.input;
        return fn_sepNearHorizontal(a.self_pos, a.self_party,
            a.peers as never, a.hsep_m);
    }
    return fn_sepCheck(c.input as never);
}

/* ------------------------------------------------------------------ *
 *  The suite                                                          *
 * ------------------------------------------------------------------ */

interface FixtureCase extends SepCase {
    expect?: unknown;
}

const FIXTURE = (vectors as unknown) as { v: number; cases: FixtureCase[] };

const GENERATED: FixtureCase[] = CASES.map((c) => ({
    name: c.name, call: c.call, input: c.input, expect: fn_run(c),
}));

if (UPDATE_SEP) {
    require('fs').writeFileSync(
        `${__dirname}/__fixtures__/sep_vectors.json`,
        `${JSON.stringify({
            v: 1,
            comment: 'TASK-P4B-07 separation-monitor conformance vectors. Expected values are produced by the TS reference (separation.ts); the C++ twin in de_comm must agree exactly — metres rounded to 0.01.',
            cases: GENERATED,
        }, null, 2)}\n`,
    );
}

const EFFECTIVE = UPDATE_SEP ? GENERATED : FIXTURE.cases;

describe('TASK-P4B-07 separation — conformance vectors', () => {
    test('the fixture covers every authored case', () => {
        expect(EFFECTIVE.length).toBe(CASES.length);
    });
    for (let i = 0; i < CASES.length; ++i) {
        const c = CASES[i];
        // eslint-disable-next-line jest/valid-title -- dynamic vector names
        test(c.name, () => {
            const fc = EFFECTIVE[i];
            expect(fc).not.toBeUndefined();
            expect(fc.name).toBe(c.name);
            expect(fn_run(c)).toEqual(fc.expect);
        });
    }

    test('block_until is now + 30 s under block_new', () => {
        const r = fn_sepCheck({
            now_ms: NOW, self: SELF, sep_policy: 'block_new',
            peers: [fn_peer('u_a', NEAR10)],
        });
        expect(r.block_until_ms).toBe(NOW + SEP_BLOCK_MS);
    });
});
