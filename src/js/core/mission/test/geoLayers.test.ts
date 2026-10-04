/**
 * TASK-P4B-07 — GEO-LAYERS (verify/geoLayers.ts) unit tests.
 *
 * The rule warns when `alt_layers.count` is below the worst-case need:
 * reserved role layers + the largest allocate.max_n + flying roles with
 * authored missions inside the layer band (within min_vsep_m of a layer
 * altitude). Static vehicles and malformed input never warn — the
 * validator owns those errors.
 */

import { fn_verifyGeoLayers, GEO_LAYERS_RULE_ID } from '../verify/geoLayers';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toHaveLength(expected: number): void;
    toContain(expected: unknown): void;
    not: { toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */

/* ------------------------------------------------------------------ *
 *  Builders                                                           *
 * ------------------------------------------------------------------ */

const LAYERS = { base: 50, step: 10, count: 4 };

interface MissionSpec {
    steps?: unknown[];
    gen?: unknown;
    allocate?: unknown;
}

function fn_mission(p: MissionSpec): Record<string, unknown> {
    const m: Record<string, unknown> = { trigger: 'manual', end: 'land' };
    if (p.steps !== undefined) m.steps = p.steps;
    if (p.gen !== undefined) m.gen = p.gen;
    if (p.allocate !== undefined) m.allocate = p.allocate;
    return m;
}

function fn_wp(alt: number, frame?: string): Record<string, unknown> {
    const s: Record<string, unknown> = { id: 'w1', nav: 'wp', pos: [30, 31, alt] };
    if (frame !== undefined) s.frame = frame;
    return s;
}

function fn_op(over: {
    alt_layers?: unknown;
    params?: unknown;
    roles?: Record<string, unknown>;
    missions?: Record<string, Record<string, unknown>>;
}): Record<string, unknown> {
    const op: Record<string, unknown> = {};
    if (over.alt_layers !== undefined) op.alt_layers = over.alt_layers;
    if (over.params !== undefined) op.params = over.params;
    op.roles = over.roles ?? {};
    op.missions = over.missions ?? {};
    return op;
}

/* ------------------------------------------------------------------ *
 *  The suite                                                          *
 * ------------------------------------------------------------------ */

describe('TASK-P4B-07 GEO-LAYERS', () => {

    test('no alt_layers -> nothing to bound against', () => {
        expect(fn_verifyGeoLayers(fn_op({
            roles: { search: { count: 2, layer: 0 } },
        }))).toEqual([]);
    });

    test('malformed alt_layers -> the validator owns it', () => {
        expect(fn_verifyGeoLayers(fn_op({ alt_layers: { count: 'x' } }))).toEqual([]);
        expect(fn_verifyGeoLayers(fn_op({ alt_layers: 7 }))).toEqual([]);
        expect(fn_verifyGeoLayers(null)).toEqual([]);
    });

    test('plenty of layers -> no warning', () => {
        expect(fn_verifyGeoLayers(fn_op({
            alt_layers: LAYERS,
            roles: {
                search: { count: 3 },
                ambulance: { count: 1, layer: 0 },
            },
            missions: {
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }))).toEqual([]);
    });

    test('reserved layer + max_n saturates exactly -> no warning', () => {
        // 1 reserved + 3 sectors = 4 == count
        expect(fn_verifyGeoLayers(fn_op({
            alt_layers: LAYERS,
            roles: {
                ambulance: { count: 1, layer: 0 },
                search: { count: 3 },
            },
            missions: {
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'grid', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }))).toEqual([]);
    });

    test('count < reserved + max_n -> warning', () => {
        const r = fn_verifyGeoLayers(fn_op({
            alt_layers: { base: 50, step: 10, count: 3 },
            roles: {
                ambulance: { count: 1, layer: 0 },
                search: { count: 3 },
            },
            missions: {
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }));
        expect(r).toHaveLength(1);
        expect(r[0].rule).toBe(GEO_LAYERS_RULE_ID);
        expect(r[0].severity).toBe('warning');
        expect(r[0].path).toBe('alt_layers');
        expect(r[0].message).toContain('3 < 4');
    });

    test('the largest max_n wins, not the sum', () => {
        // two templates of max_n 2 and 3 -> need 3, not 5
        expect(fn_verifyGeoLayers(fn_op({
            alt_layers: { base: 50, step: 10, count: 3 },
            roles: { a: { count: 2 }, b: { count: 2 } },
            missions: {
                a: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 2, bid_window_s: 5 },
                    }),
                },
                b: {
                    scan: fn_mission({
                        gen: { type: 'orbit' },
                        allocate: { policy: 'partition', split: 'grid', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }))).toEqual([]);
    });

    test('a flying role with a static mission in the band counts', () => {
        // layer band 50..80, a wp at 62 is within vsep 5 of layer 1 (60)
        const r = fn_verifyGeoLayers(fn_op({
            alt_layers: LAYERS,
            roles: {
                watcher: { count: 1 },
                search: { count: 3 },
            },
            missions: {
                watcher: {
                    observe: fn_mission({ steps: [fn_wp(62)] }),
                },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }));
        // 1 (static in band) + 3 (max_n) = 4 needed, 4 declared -> clear
        expect(r).toEqual([]);

        const r2 = fn_verifyGeoLayers(fn_op({
            alt_layers: { base: 50, step: 10, count: 3 },
            roles: {
                watcher: { count: 1 },
                search: { count: 3 },
            },
            missions: {
                watcher: {
                    observe: fn_mission({ steps: [fn_wp(62)] }),
                },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }));
        expect(r2).toHaveLength(1);
        expect(r2[0].message).toContain('3 < 4');
    });

    test('a static mission outside the band does not count', () => {
        // 30 is >5 m from every layer altitude (50/60/70/80)
        expect(fn_verifyGeoLayers(fn_op({
            alt_layers: LAYERS,
            roles: {
                watcher: { count: 1 },
                search: { count: 3 },
            },
            missions: {
                watcher: { observe: fn_mission({ steps: [fn_wp(30)] }) },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 4, bid_window_s: 5 },
                    }),
                },
            },
        }))).toEqual([]);
    });

    test('abs/terrain-framed positions are not compared to rel layers', () => {
        expect(fn_verifyGeoLayers(fn_op({
            alt_layers: LAYERS,
            roles: { watcher: { count: 1 }, search: { count: 4 } },
            missions: {
                watcher: { observe: fn_mission({ steps: [fn_wp(60, 'abs')] }) },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 4, bid_window_s: 5 },
                    }),
                },
            },
        }))).toEqual([]);
    });

    test('a reserved-layer role is not double-counted', () => {
        // ambulance reserves layer 0 AND flies a static mission in the
        // band — it still occupies exactly one slot
        expect(fn_verifyGeoLayers(fn_op({
            alt_layers: LAYERS,
            roles: {
                ambulance: { count: 1, layer: 0 },
                search: { count: 3 },
            },
            missions: {
                ambulance: { observe: fn_mission({ steps: [fn_wp(60)] }) },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }))).toEqual([]);
    });

    test('a static-vehicle role never counts', () => {
        expect(fn_verifyGeoLayers(fn_op({
            alt_layers: LAYERS,
            roles: {
                tower: { count: 1, vehicle: 'static' },
                search: { count: 4 },
            },
            missions: {
                tower: { observe: fn_mission({ steps: [fn_wp(60)] }) },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 4, bid_window_s: 5 },
                    }),
                },
            },
        }))).toEqual([]);
    });

    test('gate hold positions count toward the band too', () => {
        const r = fn_verifyGeoLayers(fn_op({
            alt_layers: { base: 50, step: 10, count: 3 },
            roles: { watcher: { count: 1 }, search: { count: 3 } },
            missions: {
                watcher: {
                    wait: fn_mission({
                        steps: [{ id: 'g', gate: { event: 'go' }, timeout: 60, on_timeout: 'release', pos: [30, 31, 70] }],
                    }),
                },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }));
        expect(r).toHaveLength(1);
        expect(r[0].message).toContain('3 < 4');
    });

    test('min_vsep_m widens the band edge', () => {
        // 44 is >5 from layer 0 (50) but inside vsep 8
        const inside = fn_verifyGeoLayers(fn_op({
            alt_layers: { base: 50, step: 10, count: 3 },
            params: { min_vsep_m: 8 },
            roles: { watcher: { count: 1 }, search: { count: 3 } },
            missions: {
                watcher: { observe: fn_mission({ steps: [fn_wp(44)] }) },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }));
        expect(inside).toHaveLength(1);
        const outside = fn_verifyGeoLayers(fn_op({
            alt_layers: { base: 50, step: 10, count: 3 },
            roles: { watcher: { count: 1 }, search: { count: 3 } },
            missions: {
                watcher: { observe: fn_mission({ steps: [fn_wp(44)] }) },
                search: {
                    scan: fn_mission({
                        gen: { type: 'lawnmower' },
                        allocate: { policy: 'partition', split: 'strips', region: 'op.area', max_n: 3, bid_window_s: 5 },
                    }),
                },
            },
        }));
        expect(outside).toEqual([]);
    });
});
