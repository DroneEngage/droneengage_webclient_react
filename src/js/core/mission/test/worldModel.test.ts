/**
 * P4A-08 world-model conformance + invariance tests.
 *
 * The vectors in __fixtures__/wm_vectors.json are the contract shared
 * with the C++ twin (de_comm src/de_mission_supervisor/world/wm_core):
 * identical detections + decisions must produce the identical table —
 * on any node, in any delivery order.
 */
import vectors from './__fixtures__/wm_vectors.json';
import {
    fn_wmCompute, fn_wmDiff, fn_wmDigestInput, fn_wmCapDropIds,
    fn_wmDetectionFromEvent, fn_wmDistM, fn_wmPolicyFromConfirm,
    WM_MERGE_MIN_M,
    WmDetection, WmTarget, WmState, WmPolicyMap, WmClock, WmServesMark,
} from '../worldModel';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and fleetRoster.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare function require(id: string): { createHash(alg: string): {
    update(data: string, enc: string): { digest(enc: string): string } } };
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeCloseTo(expected: number, digits?: number): void;
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    toHaveLength(expected: number): void;
    toBeNull(): void;
    toMatchObject(expected: unknown): void;
};
/* eslint-enable no-unused-vars */

const { createHash } = require('crypto');

interface VectorCase {
    name: string;
    detections: ({ id: string; cls: string; t: number; src: string;
        origin?: number;
        /** B4-02 — the declaration's accepted-label list, passed as
         *  fn_wmDetectionFromEvent's p_classes (absent = the legacy
         *  equality-to-target test) */
        classes?: string[] } & (
        { pos: [number, number]; unc_m: number; conf: number } |
        /** a raw event payload - routed through fn_wmDetectionFromEvent
         *  (the W5 payload-class filter); a null result means the
         *  detection never entered the model */
        { p: Record<string, unknown> }))[];
    decisions: { tid_ref: string; st: WmState; t: number; by: string; q?: number }[];
    /** optional: capped-away detections (decision anchors) */
    tombstones?: { id: string; cls: string; t: number; pos: [number, number];
        unc_m: number; conf: number; src: string }[];
    /** optional: raw pkg.confirm entries (parsed with
     *  fn_wmPolicyFromConfirm — the C++ twin does the same) */
    policies?: Record<string, unknown>;
    /** optional: the instants time-based policies evaluate against */
    clock?: WmClock;
    /** optional: serves marks (payload tid anchors like tid_ref) */
    serves?: WmServesMark[];
    expect: { targets: { tid: string; cls: string; pos: [number, number];
        unc_m: number; coarse?: boolean; conf: number; st: WmState;
        state_by?: string; veto_clock?: string;
        members: string[];
        srcs: string[] }[]; digest_input: string; digest: string };
}

const VECTORS = (vectors as unknown) as { config: { merge_min_m: number; min_unc_m: number };
    cases: VectorCase[] };
const CASES = VECTORS.cases;

function fn_tombs(c: VectorCase): Map<string, WmDetection> | undefined {
    return c.tombstones === undefined ? undefined : new Map(c.tombstones.map((d) => [d.id, d]));
}

function fn_policies(c: VectorCase): WmPolicyMap | undefined {
    if (c.policies === undefined) return undefined;
    const out: WmPolicyMap = {};
    for (const cls of Object.keys(c.policies)) {
        out[cls] = fn_wmPolicyFromConfirm(c.policies[cls]);
    }
    return out;
}

/** flat entries pass through as-is; entries with a raw payload "p" go
 *  through the event ingest (W5 filter) — a filtered detection is simply
 *  absent from the model. */
function fn_dets(c: VectorCase): WmDetection[] {
    const out: WmDetection[] = [];
    for (const d of c.detections) {
        if ('p' in d) {
            const det = fn_wmDetectionFromEvent(
                { id: d.id, src: d.src, t: d.t, n: 'evt', p: d.p }, d.cls,
                d.classes !== undefined ? d.classes : null);
            if (det !== null) out.push(det);
        } else {
            out.push(d);
        }
    }
    return out;
}

function fn_compute(c: VectorCase): WmTarget[] {
    return fn_wmCompute(fn_dets(c), c.decisions, VECTORS.config,
                        fn_tombs(c), fn_policies(c), c.clock, c.serves);
}

function fn_expectTargetsEqual(actual: WmTarget[], expected: VectorCase['expect']['targets']) {
    expect(actual.length).toBe(expected.length);
    for (let i = 0; i < expected.length; ++i) {
        const a = actual[i], e = expected[i];
        expect(a.tid).toBe(e.tid);
        expect(a.cls).toBe(e.cls);
        expect(a.st).toBe(e.st);
        expect(a.pos[0]).toBeCloseTo(e.pos[0], 6);
        expect(a.pos[1]).toBeCloseTo(e.pos[1], 6);
        expect(a.unc_m).toBeCloseTo(e.unc_m, 4);
        expect(a.conf).toBeCloseTo(e.conf, 4);
        expect([...a.members].sort()).toEqual([...e.members].sort());
        expect([...a.srcs].sort()).toEqual([...e.srcs].sort());
        if (e.coarse !== undefined) expect(a.coarse).toBe(e.coarse);
        if (e.state_by !== undefined) expect(a.state_by).toBe(e.state_by);
        if (e.veto_clock !== undefined) expect(a.veto_clock).toBe(e.veto_clock);
    }
}

function fn_shuffle<T>(arr: T[], seed: number): T[] {
    const out = [...arr];
    let s = seed >>> 0;
    for (let i = out.length - 1; i > 0; --i) {
        s = (s * 1103515245 + 12345) >>> 0;
        const j = s % (i + 1);
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

describe('P4A-08 world model — conformance vectors', () => {
    for (const c of CASES) {
        // eslint-disable-next-line jest/valid-title -- dynamic vector names
        test(c.name, () => {
            const targets = fn_compute(c);
            fn_expectTargetsEqual(targets, c.expect.targets);
            const digestInput = fn_wmDigestInput(targets);
            expect(digestInput).toBe(c.expect.digest_input);
            expect(createHash('sha256').update(digestInput, 'utf8').digest('hex').slice(0, 16))
                .toBe(c.expect.digest);
        });
    }
});

describe('P4A-08 world model — order independence', () => {
    for (const c of CASES) {
        test(`permutations agree: ${c.name}`, () => {
            const ref = fn_compute(c);
            const dets = fn_dets(c);
            for (let seed = 1; seed <= 8; ++seed) {
                const t2 = fn_wmCompute(
                    fn_shuffle(dets, seed * 31 + 7),
                    fn_shuffle(c.decisions, seed * 17 + 3),
                    VECTORS.config, fn_tombs(c), fn_policies(c), c.clock,
                    c.serves !== undefined ? fn_shuffle(c.serves, seed * 13 + 5) : undefined);
                fn_expectTargetsEqual(t2, ref);
            }
        });
    }
});

describe('P4A-08 world model — hand-checked maths', () => {
    test('equal-uncertainty pair fuses to the midpoint, unc/√2', () => {
        const dets: WmDetection[] = [
            { id: 'a', cls: 'fire', t: 1, pos: [31, 35], unc_m: 10, conf: 0.5, src: 'u1' },
            { id: 'b', cls: 'fire', t: 2, pos: [31, 35.0001], unc_m: 10, conf: 0.5, src: 'u2' },
        ];
        // hand-checked fusion maths wants the raw fused unc - the
        // default config floors coarse clusters at 300 (GL-0102)
        const [t] = fn_wmCompute(dets, [], { coarse_unc_m: 0 });
        expect(t.pos[1]).toBeCloseTo(35.00005, 6);
        expect(t.unc_m).toBeCloseTo(10 / Math.SQRT2, 2);
        expect(t.conf).toBeCloseTo(0.75, 6);
        expect(t.srcs).toEqual(['u1', 'u2']);
    });

    test('a precise member pulls the fused position', () => {
        const dets: WmDetection[] = [
            { id: 'a', cls: 'fire', t: 1, pos: [31, 35], unc_m: 10, conf: 0.5, src: 'u1' },
            { id: 'b', cls: 'fire', t: 2, pos: [31, 35.0001], unc_m: 1, conf: 0.5, src: 'u2' },
        ];
        const [t] = fn_wmCompute(dets, []);
        // weight ratio 100:1 -> lng ≈ 35 + 0.0001 * 100/101
        expect(t.pos[1]).toBeGreaterThan(35.00009);
    });

    test('distance helper is symmetric and sensible', () => {
        const d = fn_wmDistM([31, 35], [31, 35.0001]);
        expect(d).toBeGreaterThan(9);     // ~9.6m at lat 31
        expect(d).toBeLessThan(12);
        expect(fn_wmDistM([31, 35], [31, 35.0001]))
            .toBeCloseTo(fn_wmDistM([31, 35.0001], [31, 35]), 12);
    });
});

describe('P4A-08 world model — diff + cap', () => {
    const d1: WmDetection = { id: 'd1', cls: 'fire', t: 1, pos: [31, 35], unc_m: 10, conf: 0.5, src: 'u1' };
    const d2: WmDetection = { id: 'd2', cls: 'fire', t: 2, pos: [31, 35.0001], unc_m: 10, conf: 0.5, src: 'u2' };

    test('new cluster -> added; membership change -> updated', () => {
        const t0 = fn_wmCompute([d1], []);
        const t1 = fn_wmCompute([d1, d2], []);
        // same tid (d1 stays the id member) but membership changed -> updated
        let diff = fn_wmDiff(t0, t1);
        expect(diff.added).toHaveLength(0);
        expect(diff.updated.map((t) => t.tid)).toEqual(['d1']);

        const t2 = fn_wmCompute([d1, d2], [{ tid_ref: 'd1', st: 'confirmed', t: 5, by: 'g' }]);
        diff = fn_wmDiff(t1, t2);
        expect(diff.stateChanged).toHaveLength(1);
        expect(diff.stateChanged[0].from).toBe('candidate');
        expect(diff.stateChanged[0].to).toBe('confirmed');
        expect(diff.stateChanged[0].target.tid).toBe('d1');
    });

    test('a late earlier detection re-keys: an update with prev, never target_new', () => {
        // d2 alone is a target; then d1 (earlier t) arrives close by: d1
        // becomes the id, the old row goes, and the diff says so
        const t0 = fn_wmCompute([d2], []);
        const t1 = fn_wmCompute([d1, d2], []);
        const diff = fn_wmDiff(t0, t1);
        expect(diff.added).toHaveLength(0);
        expect(diff.updated.map((t) => t.tid)).toEqual(['d1']);
        expect(diff.prev_tids).toEqual({ d1: ['d2'] });
        expect(diff.removed).toEqual(['d2']);
    });

    test('a bridge merges two targets: one update naming the absorbed tid', () => {
        const a: WmDetection = { id: 'a', cls: 'fire', t: 1000, pos: [31, 35], unc_m: 10, conf: 0.5, src: 'u1' };
        const c: WmDetection = { id: 'c', cls: 'fire', t: 3000, pos: [31, 35.0004], unc_m: 10, conf: 0.5, src: 'u1' };
        const b: WmDetection = { id: 'b', cls: 'fire', t: 2000, pos: [31, 35.0002], unc_m: 10, conf: 0.5, src: 'u1' };
        const decs = [{ tid_ref: 'c', st: 'confirmed' as const, t: 5, by: 'g' }];
        const t0 = fn_wmCompute([a, c], decs);
        expect(t0).toHaveLength(2);
        const t1 = fn_wmCompute([a, b, c], decs);
        expect(t1).toHaveLength(1);
        const diff = fn_wmDiff(t0, t1);
        expect(diff.added).toHaveLength(0);
        expect(diff.prev_tids).toEqual({ a: ['c'] });
        expect(diff.stateChanged).toHaveLength(1);
        expect(t1[0].st).toBe('confirmed');
    });

    test('t = 0 (no fleet time) never takes the tid', () => {
        const b: WmDetection = { id: 'b', cls: 'fire', t: 2000, pos: [31, 35], unc_m: 10, conf: 0.5, src: 'u1' };
        const a: WmDetection = { id: 'a', cls: 'fire', t: 0, pos: [31, 35.00005], unc_m: 10, conf: 0.5, src: 'u2' };
        expect(fn_wmCompute([a, b], [])[0].tid).toBe('b');
    });

    test('cap drops the oldest (t, id) — a function of the set alone', () => {
        const dets: WmDetection[] = [
            { id: 'x3', cls: 'fire', t: 3, pos: [31, 35.002], unc_m: 10, conf: 0.5, src: 'u' },
            { id: 'x0', cls: 'fire', t: 0, pos: [31, 35.003], unc_m: 10, conf: 0.5, src: 'u' },
            { id: 'x1', cls: 'fire', t: 1, pos: [31, 35], unc_m: 10, conf: 0.5, src: 'u' },
            { id: 'x2', cls: 'fire', t: 2, pos: [31, 35.001], unc_m: 10, conf: 0.5, src: 'u' },
        ];
        expect(fn_wmCapDropIds(dets, dets.length - 1)).toEqual(['x1']);
        expect(fn_wmCapDropIds(dets, dets.length - 3)).toEqual(['x1', 'x2', 'x3']);   // t 0 last
    });

    test('a decision on a capped-away tid anchors through its tombstone', () => {
        const old: WmDetection = { id: 'old', cls: 'fire', t: 1000, pos: [31, 35], unc_m: 10, conf: 0.5, src: 'u' };
        const n0: WmDetection = { id: 'n0', cls: 'fire', t: 2000, pos: [31, 35.00002], unc_m: 10, conf: 0.5, src: 'u' };
        const dec = [{ tid_ref: 'old', st: 'dismissed' as const, t: 9, by: 'g' }];
        expect(fn_wmCompute([n0], dec)[0].st).toBe('candidate');            // no anchor
        const t = fn_wmCompute([n0], dec, undefined, new Map([['old', old]]));
        expect(t[0].st).toBe('dismissed');
        expect(t[0].tid).toBe('n0');
    });

    test('the grid finds exactly the all-pairs components', () => {
        let seed = 12345;
        const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) / 16777216; };
        for (let round = 0; round < 4; ++round) {
            const lat0 = round < 2 ? 31 : 64;
            const dets: WmDetection[] = [];
            for (let i = 0; i < 300; ++i) {
                const r = rnd();
                const unc = r < 0.05 ? 400 : (r < 0.3 ? 50 : 3 + rnd() * 20);
                dets.push({ id: 'd' + i, cls: rnd() < 0.5 ? 'fire' : 'person', t: 1 + i,
                            pos: [lat0 + rnd() * 0.02, 35 + rnd() * 0.02], unc_m: unc, conf: 0.5, src: 'u' });
            }
            // all-pairs reference
            const par = dets.map((_, i) => i);
            const find = (i: number): number => (par[i] === i ? i : (par[i] = find(par[i])));
            for (let i = 0; i < dets.length; ++i) {
                for (let j = i + 1; j < dets.length; ++j) {
                    if (dets[i].cls !== dets[j].cls) continue;
                    const reach = Math.max(WM_MERGE_MIN_M, dets[i].unc_m + dets[j].unc_m);
                    if (fn_wmDistM(dets[i].pos, dets[j].pos) <= reach) par[find(i)] = find(j);
                }
            }
            const comp = new Map<number, string[]>();
            dets.forEach((d, i) => { const r = find(i); comp.set(r, [...(comp.get(r) ?? []), d.id]); });
            const want = [...comp.values()].map((l) => [...l].sort().join(',')).sort();
            const got = fn_wmCompute(dets, []).map((t) => [...t.members].sort().join(',')).sort();
            expect(got).toEqual(want);
        }
    });
});

describe('P4A-08 world model — detection ingest', () => {
    test('payload parsing: unc_m > radius_m > default; conf clamps', () => {
        const env = { id: 'e1', src: 'u1', t: 5, n: 'see_fire' };
        expect(fn_wmDetectionFromEvent({ ...env, p: { pos: [31, 35] } }, 'fire'))
            .toMatchObject({ unc_m: 50, conf: 0.5 });
        expect(fn_wmDetectionFromEvent({ ...env, p: { pos: [31, 35], radius_m: 12 } }, 'fire'))
            .toMatchObject({ unc_m: 12 });
        expect(fn_wmDetectionFromEvent({ ...env, p: { pos: [31, 35], unc_m: 8, radius_m: 12, conf: 1.4 } }, 'fire'))
            .toMatchObject({ unc_m: 8, conf: 1 });
        expect(fn_wmDetectionFromEvent({ ...env, p: { pos: 'bad' } }, 'fire')).toBeNull();
        expect(fn_wmDetectionFromEvent({ ...env, p: null }, 'fire')).toBeNull();
    });

    test('empty inputs produce an empty table and digest', () => {
        const targets = fn_wmCompute([], []);
        expect(targets).toEqual([]);
        expect(fn_wmDigestInput(targets)).toBe('');
    });
});
