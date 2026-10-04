/**
 * TASK-P4B-05 — pure allocation assignment conformance suite.
 *
 * `__fixtures__/alloc_vectors.json` is the contract shared with the C++
 * twin (de_comm src/de_mission_supervisor/alloc/): identical bid sets and
 * allocate inputs must produce the identical sys.alloc.assign body —
 * bidset, bidset_hash, region and the sector/party/layer rows.
 *
 * Regenerate the expected values deliberately — never automatically:
 *
 *     UPDATE_ALLOC=1 CI=true npm test -- --watchAll=false alloc
 */

import vectors from './__fixtures__/alloc_vectors.json';
import { fn_allocAssign, AllocBid, AllocInput, AllocResult } from '../alloc/assign';
import { LatLng } from '../geo/geoCore';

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
    toBeUndefined(): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

const UPDATE_ALLOC = process.env.UPDATE_ALLOC === '1';

interface AllocCase {
    name: string;
    bids: AllocBid[];
    region: LatLng[];
    clip?: LatLng[];
    split: string;
    max_n: number;
    alt_layers?: { base: number; step: number; count?: number };
    /** P4B-07 — role-reserved layer indexes (op roles' `layer` fields). */
    reserved?: number[];
}

/* ------------------------------------------------------------------ *
 *  Shared inputs                                                      *
 * ------------------------------------------------------------------ */

// ~445 x 386 m rectangle — strips split it along the long (E-W) axis.
const RECT: LatLng[] = [[30, 31], [30.004, 31], [30.004, 31.002], [30, 31.002]];
// a clip that keeps only the eastern half of RECT.
const CLIP_EAST: LatLng[] = [[30.002, 30.999], [30.005, 30.999], [30.005, 31.003], [30.002, 31.003]];

const LAYERS = { base: 40, step: 6 };
/** P4B-07 — the layered form: 4 layers at 40/46/52/58 m. */
const LAYERS4 = { base: 40, step: 6, count: 4 };

function fn_bid(party: string, pos: LatLng, extra?: Partial<AllocBid>): AllocBid {
    return { party, pos, bat: 80, cur_prio: 0, idle: true, ...(extra ?? {}) };
}

/* ------------------------------------------------------------------ *
 *  Vector cases                                                       *
 * ------------------------------------------------------------------ */

const CASES: AllocCase[] = [
    // ---- ordinary bid sets ------------------------------------------
    { name: 'three strips: nearest corner wins', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0020, 31.0005]),
        fn_bid('u_c', [30.0035, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS },

    // bids arrive out of order — the bidset is still party-sorted
    { name: 'unsorted bids sort by party', bids: [
        fn_bid('u_c', [30.0035, 31.0005]),
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0020, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS },

    { name: 'grid 2x2 assigns four corners', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0005, 31.0008]),
        fn_bid('u_c', [30.0035, 30.9995]),
        fn_bid('u_d', [30.0035, 31.0008]),
    ], region: RECT, split: 'grid', max_n: 4, alt_layers: LAYERS },

    // ---- selection ranking ------------------------------------------
    // four bidders, only two slots: the two idle vehicles win
    { name: 'idle bidders win over busy ones', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0035, 31.0005], { idle: false, cur_prio: 1 }),
        fn_bid('u_c', [30.0005, 31.0005]),
        fn_bid('u_d', [30.0035, 30.9995], { idle: false, cur_prio: 2 }),
    ], region: RECT, split: 'strips', max_n: 2, alt_layers: LAYERS },

    // nobody idle: lower current priority first, then higher battery
    { name: 'busy bidders rank by prio then battery', bids: [
        fn_bid('u_a', [30.0005, 30.9995], { idle: false, cur_prio: 5, bat: 90 }),
        fn_bid('u_b', [30.0035, 31.0005], { idle: false, cur_prio: 1, bat: 40 }),
        fn_bid('u_c', [30.0020, 31.0005], { idle: false, cur_prio: 1, bat: 70 }),
    ], region: RECT, split: 'strips', max_n: 2, alt_layers: LAYERS },

    // equal rank fields -> party id decides the seat
    { name: 'equal rank falls back to party id', bids: [
        fn_bid('u_b', [30.0005, 30.9995]),
        fn_bid('u_a', [30.0035, 31.0005]),
        fn_bid('u_c', [30.0020, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 2, alt_layers: LAYERS },

    // ---- n vs bids ---------------------------------------------------
    { name: 'max_n larger than the bid count', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_c', [30.0035, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 5, alt_layers: LAYERS },

    { name: 'k = 1 hands the whole region to one bidder', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0035, 31.0005]),
        fn_bid('u_c', [30.0020, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 1, alt_layers: LAYERS },

    // ---- ties ---------------------------------------------------------
    // every bidder is equally far from every sector corner (all on the
    // region centre): the deterministic -i*j perturbation pairs the
    // party-sorted rows with the ascending sector order.
    { name: 'identical costs pick the identity pairing', bids: [
        fn_bid('u_a', [30.002, 31.001]),
        fn_bid('u_b', [30.002, 31.001]),
        fn_bid('u_c', [30.002, 31.001]),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS },

    { name: 'bidders without a position take the leftover sector', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        { party: 'u_b', pos: null, bat: 80, cur_prio: 0, idle: true },
        fn_bid('u_c', [30.0035, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS },

    // ---- clip ---------------------------------------------------------
    { name: 'clip narrows the split region', bids: [
        fn_bid('u_a', [30.0025, 30.9998]),
        fn_bid('u_b', [30.0035, 31.0008]),
    ], region: RECT, clip: CLIP_EAST, split: 'strips', max_n: 2, alt_layers: LAYERS },

    // ---- layers -------------------------------------------------------
    { name: 'no alt_layers -> layer_alt 0', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0035, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 2 },

    // P4B-07: declared count without reservations -> sectors still get
    // layers 0..n-1 (the free list is the identity)
    { name: 'count alone keeps identity layers', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0035, 31.0005]),
        fn_bid('u_c', [30.0020, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS4 },

    // a role-reserved layer is skipped: sectors get free[0..2] = 0,1,3
    { name: 'reserved layer is skipped', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0035, 31.0005]),
        fn_bid('u_c', [30.0020, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS4, reserved: [2] },

    // a bidder's al_used narrows the free set (the ambulance holds 0)
    { name: 'al_used layers are skipped', bids: [
        fn_bid('u_a', [30.0005, 30.9995], { al_used: [0] }),
        fn_bid('u_b', [30.0035, 31.0005]),
        fn_bid('u_c', [30.0020, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS4 },

    // any bidder's snapshot counts — even one that lost the selection
    { name: 'al_used from a non-selected bid still counts', bids: [
        fn_bid('u_a', [30.0005, 30.9995]),
        fn_bid('u_b', [30.0035, 31.0005]),
        fn_bid('u_c', [30.0020, 31.0005]),
        fn_bid('u_d', [30.0020, 31.0010], { idle: false, cur_prio: 9, al_used: [1] }),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS4 },

    // 3 wanted, only 2 free -> n = 2 and layer_limit is emitted
    { name: 'fewer free layers shrink n', bids: [
        fn_bid('u_a', [30.0005, 30.9995], { al_used: [1] }),
        fn_bid('u_b', [30.0035, 31.0005]),
        fn_bid('u_c', [30.0020, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS4, reserved: [2] },

    // out-of-range and non-integer entries are ignored, not fatal
    { name: 'out-of-range layer entries are ignored', bids: [
        fn_bid('u_a', [30.0005, 30.9995], { al_used: [7, -1, 1.5, 'x' as unknown as number] }),
        fn_bid('u_b', [30.0035, 31.0005]),
    ], region: RECT, split: 'strips', max_n: 2, alt_layers: LAYERS4, reserved: [9] },

    // ---- errors -------------------------------------------------------
    { name: 'no bids is an error', bids: [],
        region: RECT, split: 'strips', max_n: 3, alt_layers: LAYERS },
    { name: 'bad split is an error', bids: [fn_bid('u_a', [30.002, 31.001])],
        region: RECT, split: 'spiral', max_n: 1, alt_layers: LAYERS },
    { name: 'max_n 0 is an error', bids: [fn_bid('u_a', [30.002, 31.001])],
        region: RECT, split: 'strips', max_n: 0, alt_layers: LAYERS },
    { name: 'disjoint clip is an error', bids: [fn_bid('u_a', [30.002, 31.001])],
        region: RECT, clip: [[31, 32], [31.001, 32], [31.001, 32.001], [31, 32.001]],
        split: 'strips', max_n: 1, alt_layers: LAYERS },
    // every layer taken (2 reserved + 2 in use) -> no sector can be made
    { name: 'no free altitude layers is an error', bids: [
        fn_bid('u_a', [30.002, 31.001], { al_used: [2, 3] }),
        fn_bid('u_b', [30.0005, 30.9995]),
    ], region: RECT, split: 'strips', max_n: 2, alt_layers: LAYERS4, reserved: [0, 1] },
];

/* ------------------------------------------------------------------ *
 *  The suite                                                          *
 * ------------------------------------------------------------------ */

interface FixtureCase extends AllocCase {
    expect?: unknown;
    error?: string;
}

const FIXTURE = (vectors as unknown) as { v: number; cases: FixtureCase[] };

function fn_run(p_case: AllocCase): { result?: unknown; error?: string } {
    const input: AllocInput = {
        bids: p_case.bids,
        region: p_case.region,
        clip: p_case.clip,
        split: p_case.split,
        max_n: p_case.max_n,
        alt_layers: p_case.alt_layers,
        reserved: p_case.reserved,
    };
    const r: AllocResult = fn_allocAssign(input);
    if (!r.ok) return { error: r.error };
    return { result: r.assign };
}

// computed once so UPDATE runs compare against the fresh output, not the
// stale import (same UPDATE pattern as geo.test.ts)
const GENERATED: FixtureCase[] = CASES.map((c) => {
    const r = fn_run(c);
    const entry: FixtureCase = {
        name: c.name,
        bids: c.bids,
        region: c.region,
        split: c.split,
        max_n: c.max_n,
    };
    if (c.clip !== undefined) entry.clip = c.clip;
    if (c.alt_layers !== undefined) entry.alt_layers = c.alt_layers;
    if (c.reserved !== undefined) entry.reserved = c.reserved;
    if (r.error !== undefined) entry.error = r.error;
    else entry.expect = r.result;
    return entry;
});

if (UPDATE_ALLOC) {
    require('fs').writeFileSync(
        `${__dirname}/__fixtures__/alloc_vectors.json`,
        `${JSON.stringify({
            v: 1,
            comment: 'TASK-P4B-05 allocation assignment conformance vectors. Expected values are produced by the TS reference (alloc/assign.ts); the C++ twin in de_comm must agree exactly — identical bidset, bidset_hash, region and sector/party/layer rows.',
            cases: GENERATED,
        }, null, 2)}\n`,
    );
}

const EFFECTIVE = UPDATE_ALLOC ? GENERATED : FIXTURE.cases;

describe('TASK-P4B-05 alloc — conformance vectors', () => {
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
            const r = fn_run(c);
            const actual = r.error !== undefined ? { error: r.error } : { expect: r.result };
            const wanted = fc.error !== undefined ? { error: fc.error } : { expect: fc.expect };
            expect(actual).toEqual(wanted);
        });
    }

    // same input, different bid order -> byte-identical assignment
    test('the assignment is bid-order independent', () => {
        const input: AllocInput = {
            bids: CASES[2].bids.slice().reverse(),
            region: CASES[2].region,
            split: CASES[2].split,
            max_n: CASES[2].max_n,
            alt_layers: CASES[2].alt_layers,
        };
        const r = fn_allocAssign(input);
        expect(r.ok).toBe(true);
        const base = fn_allocAssign({
            bids: CASES[2].bids,
            region: CASES[2].region,
            split: CASES[2].split,
            max_n: CASES[2].max_n,
            alt_layers: CASES[2].alt_layers,
        });
        expect(r.assign).toEqual(base.assign);
    });
});
