/**
 * TASK-P5-04 — verify/dem.ts unit tests.
 *
 * DemNone/DemConst/DemGrid basics, the DemHgt SRTM decoder against a
 * synthetic (real 1201x1201 int16-BE) .hgt file written to a temp dir —
 * the host-side "local folder" path, never a network fetch — and the
 * fn_demFromSpec sidecar decoder used by the fixture harness.
 */

import {
    DemNone, DemConst, DemGrid, DemHgt, fn_demFromSpec,
} from '../verify/dem';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts). fs/path/os come
// in through require for the same reason.
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeCloseTo(expected: number, precision?: number): void;
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeUndefined(): void;
    not: { toBe(expected: unknown): void; toBeNull(): void; toBeUndefined(): void };
};
declare function require(id: string): any;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const OS = require('os');
const PATH = require('path');

/* ------------------------------------------------------------------ *
 *  Synthetic SRTM tile (1201x1201 int16 BE — N30E031)                 *
 * ------------------------------------------------------------------ */

const HGT_N = 1201;

/** a synthetic N30E031.hgt: elevation = row index (a north-south ramp),
 *  with a void cell punched at (700, 700). */
function fn_makeHgt(): Uint8Array {
    const bytes = new Uint8Array(HGT_N * HGT_N * 2);
    const view = new DataView(bytes.buffer);
    for (let r = 0; r < HGT_N; ++r) {
        for (let c = 0; c < HGT_N; ++c) {
            const v = (r === 700 && c === 700) ? -32768 : r;
            view.setInt16((r * HGT_N + c) * 2, v, false);
        }
    }
    return bytes;
}

describe('TASK-P5-04 DemProvider implementations', () => {

    test('DemNone answers null everywhere', () => {
        const dem = new DemNone();
        expect(dem.elevation(30, 31)).toBe(null);
        expect(dem.source).toBe('none');
    });

    test('DemConst answers its elevation everywhere', () => {
        const dem = new DemConst(42);
        expect(dem.elevation(30, 31)).toBe(42);
        expect(dem.elevation(-80, 170)).toBe(42);
    });

    test('DemGrid bilinear-interpolates inside and answers null outside', () => {
        const dem = new DemGrid({
            origin: [30, 31], step_m: 100,
            data: [[0, 0, 0], [0, 60, 0], [0, 0, 0]],
        });
        // the hill post at 100 m north / 100 m east of origin
        const atPost = dem.elevation(30 + 100 / 111194.9,
            31 + 100 / (111194.9 * Math.cos(Math.PI / 6)));
        expect(atPost).not.toBeNull();
        expect(atPost).toBeCloseTo(60, 0);
        // half-way between the hill post and a flat post -> ~30
        const mid = dem.elevation(30 + 100 / 111194.9,
            31 + 50 / (111194.9 * Math.cos(Math.PI / 6)));
        expect(mid).toBeCloseTo(30, 0);
        // flat corner + outside the grid
        expect(dem.elevation(30, 31)).toBeCloseTo(0, 6);
        expect(dem.elevation(30.01, 31)).toBe(null);
        expect(dem.elevation(29.99, 31)).toBe(null);
    });

    test('DemHgt decodes a synthetic .hgt through a local-folder loader', () => {
        const dir = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'demhgt-'));
        FS.writeFileSync(PATH.join(dir, 'N30E031.hgt'), fn_makeHgt());
        const dem = new DemHgt((name) => {
            const f = PATH.join(dir, `${name}.hgt`);
            return FS.existsSync(f) ? new Uint8Array(FS.readFileSync(f)) : null;
        }, 'SRTM 3" test');
        // elevation = row index: at lat 30.5, gy = (31 - 30.5) * 1200 = 600
        expect(dem.elevation(30.5, 31.5)).toBeCloseTo(600, 6);
        // at the north edge (lat ~31): gy ~ 0
        expect(dem.elevation(30.999, 31.5)).toBeCloseTo(1, 0);
        // the void cell at (700, 700) -> null, never a guess
        const voidLat = 31 - 700 / 1200;
        const voidLng = 31 + 700 / 1200;
        expect(dem.elevation(voidLat, voidLng)).toBe(null);
        // a missing tile -> null (no fetch, no guess)
        expect(dem.elevation(40, 41)).toBe(null);
    });

    test('DemHgt rejects a bad byte count and caches misses', () => {
        let loads = 0;
        const dem = new DemHgt(() => { ++loads; return null; });
        expect(dem.elevation(40, 41)).toBe(null);
        expect(dem.elevation(40.5, 41.5)).toBe(null);   // same tile -> cached
        expect(loads).toBe(1);
        const bad = new DemHgt(() => new Uint8Array(10));
        expect(bad.elevation(30, 31)).toBe(null);
    });

    test('fn_demFromSpec decodes the fixture sidecar shapes', () => {
        expect(fn_demFromSpec({ type: 'none' })).not.toBeUndefined();
        expect(fn_demFromSpec({ type: 'none' })).not.toBeUndefined();
        const c = fn_demFromSpec({ type: 'const', elevation: 12 });
        expect(c !== undefined ? c.elevation(0, 0) : undefined).toBe(12);
        const g = fn_demFromSpec({
            type: 'grid', origin: [30, 31], step_m: 100, data: [[0, 60], [0, 0]],
        });
        expect(g !== undefined && g !== null ? g.elevation(30.0005, 31.0005) : undefined)
            .not.toBeNull();
        expect(fn_demFromSpec({ type: 'grid' })).toBe(undefined);
        expect(fn_demFromSpec({ type: 'hgt', dir: '/x' })).toBe(undefined);
        expect(fn_demFromSpec('nope')).toBe(undefined);
    });
});
