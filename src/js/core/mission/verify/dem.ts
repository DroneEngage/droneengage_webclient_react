/**
 * TASK-P5-04 — terrain elevation (DEM) providers for the verifier.
 *
 * `DemProvider` (types.ts) answers metres AMSL for a lat/lng, or null
 * when the elevation is unknown — a null is data ("no coverage there"),
 * never an exception and never a guess (decision O3: local SRTM tiles
 * only, no network fetch, no tiles -> GEO-000 info).
 *
 * Implementations:
 *   DemNone  — always null; the explicit "no terrain" provider.
 *   DemConst — a flat earth for tests/fixtures.
 *   DemGrid  — a regular ENU grid (tests drive the synthetic-hill cases).
 *   DemHgt   — SRTM .hgt tiles (1"/3") from a local folder the GCS is
 *              configured with. Tiles load ON DEMAND through an injected
 *              loader (the host wires a filesystem reader; the webclient
 *              bundle stays fs-free) and are cached — a missing or
 *              unreadable tile, a wrong byte count or a void post
 *              (-32768) all answer null.
 *
 * `fn_demFromSpec` decodes the JSON-able sidecar form used by the
 * verify fixture harness (`<RULE>.ctx.json` -> VerifyCtx.dem).
 *
 * Pure module — no DOM, no network, no clock. DemHgt does no I/O
 * itself; it calls the injected loader once per tile.
 */

import { fn_project, type LatLng } from '../geo/geoCore';
import type { DemProvider } from './types';

/** the SRTM void post — unknown elevation, never interpolated over. */
const HGT_VOID = -32768;
/** SRTM-3 (3 arc-second) posts per axis. */
const HGT_N3 = 1201;
/** SRTM-1 (1 arc-second) posts per axis. */
const HGT_N1 = 3601;

/** The explicit "no terrain data" provider — every lookup is null. */
export class DemNone implements DemProvider {
    readonly source = 'none';
    // eslint-disable-next-line no-unused-vars -- signature params are documentation
    elevation(_lat: number, _lng: number): number | null {
        return null;
    }
}

/** A flat earth — constant elevation everywhere (tests, flat fixtures). */
export class DemConst implements DemProvider {
    readonly source: string;
    private readonly m_elev: number;
    constructor(p_elev: number, p_source = 'const') {
        this.m_elev = p_elev;
        this.source = p_source;
    }
    // eslint-disable-next-line no-unused-vars -- signature params are documentation
    elevation(_lat: number, _lng: number): number | null {
        return this.m_elev;
    }
}

/**
 * A regular grid in a local ENU frame around `origin`: data[row][col]
 * is the elevation (metres AMSL) at east = col * step_m, north =
 * row * step_m of the origin. Bilinear interpolation inside the grid,
 * null outside it — the grid is coverage, not a guess.
 */
export class DemGrid implements DemProvider {
    readonly source: string;
    private readonly m_proj = fn_project([0, 0]);
    private readonly m_stepM: number;
    private readonly m_data: number[][];
    private readonly m_rows: number;
    private readonly m_cols: number;

    constructor(p_init: { origin: LatLng; step_m: number; data: number[][]; source?: string }) {
        this.m_proj = fn_project(p_init.origin);
        this.m_stepM = p_init.step_m;
        this.m_data = p_init.data;
        this.m_rows = p_init.data.length;
        this.m_cols = this.m_rows === 0 ? 0 : p_init.data[0].length;
        this.source = p_init.source ?? 'DemGrid';
    }

    elevation(p_lat: number, p_lng: number): number | null {
        const [x, y] = this.m_proj.toEnu([p_lat, p_lng]);
        const gx = x / this.m_stepM;
        const gy = y / this.m_stepM;
        if (gx < 0 || gy < 0 || gx > this.m_cols - 1 || gy > this.m_rows - 1) return null;
        const x0 = Math.min(Math.floor(gx), this.m_cols - 2);
        const y0 = Math.min(Math.floor(gy), this.m_rows - 2);
        if (x0 < 0 || y0 < 0) return null; // a 1x1 (or thinner) grid carries no area
        const tx = gx - x0;
        const ty = gy - y0;
        const z00 = this.m_data[y0][x0];
        const z01 = this.m_data[y0][x0 + 1];
        const z10 = this.m_data[y0 + 1][x0];
        const z11 = this.m_data[y0 + 1][x0 + 1];
        return z00 * (1 - tx) * (1 - ty) + z01 * tx * (1 - ty)
             + z10 * (1 - tx) * ty + z11 * tx * ty;
    }
}

/** Decoded .hgt tile: n x n int16 posts, row 0 = the tile's north edge. */
interface HgtTile {
    n: number;
    posts: Int16Array;
}

/**
 * The host-supplied tile reader: given a tile base name ('N30E031')
 * returns the .hgt bytes or null when the file is absent/unreadable.
 * The GCS wires a local-folder reader; the verifier never fetches.
 */
// eslint-disable-next-line no-unused-vars -- type signature params are documentation
export type DemHgtLoader = (name: string) => ArrayBuffer | Uint8Array | null;

/**
 * SRTM .hgt tiles on demand: the tile name of (lat,lng) is
 * N/S<floor|lat|>E/W<floor|lng|>; the byte count picks the posting
 * (1201x1201 or 3601x3601 int16 big-endian, rows north->south). A void
 * post inside the bilinear cell answers null — never a guess.
 */
export class DemHgt implements DemProvider {
    readonly source: string;
    private readonly m_load: DemHgtLoader;
    private readonly m_cache = new Map<string, HgtTile | null>();

    constructor(p_load: DemHgtLoader, p_source = 'SRTM .hgt') {
        this.m_load = p_load;
        this.source = p_source;
    }

    /** tile base name, e.g. 'N30E031', 'S01W002'. */
    static fn_tileName(p_lat: number, p_lng: number): string {
        const la = Math.floor(p_lat);
        const lo = Math.floor(p_lng);
        const ns = la >= 0 ? 'N' : 'S';
        const ew = lo >= 0 ? 'E' : 'W';
        const pad = (v: number, w: number): string => String(Math.abs(v)).padStart(w, '0');
        return `${ns}${pad(la, 2)}${ew}${pad(lo, 3)}`;
    }

    /** decode + cache one tile; null is cached too (a miss stays a miss). */
    private fn_tile(p_lat: number, p_lng: number): HgtTile | null {
        const name = DemHgt.fn_tileName(p_lat, p_lng);
        const hit = this.m_cache.get(name);
        if (hit !== undefined) return hit;
        const raw = this.m_load(name);
        let tile: HgtTile | null = null;
        if (raw !== null) {
            const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
            const n = bytes.length === HGT_N3 * HGT_N3 * 2 ? HGT_N3
                : bytes.length === HGT_N1 * HGT_N1 * 2 ? HGT_N1 : 0;
            if (n > 0) {
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
                const posts = new Int16Array(n * n);
                for (let i = 0; i < posts.length; ++i) posts[i] = view.getInt16(i * 2, false);
                tile = { n, posts };
            }
        }
        this.m_cache.set(name, tile);
        return tile;
    }

    elevation(p_lat: number, p_lng: number): number | null {
        const tile = this.fn_tile(p_lat, p_lng);
        if (tile === null) return null;
        const n = tile.n;
        const gx = (p_lng - Math.floor(p_lng)) * (n - 1);
        const gy = (Math.floor(p_lat) + 1 - p_lat) * (n - 1); // row 0 = north edge
        if (gx < 0 || gy < 0 || gx > n - 1 || gy > n - 1) return null;
        const x0 = Math.min(Math.floor(gx), n - 2);
        const y0 = Math.min(Math.floor(gy), n - 2);
        const tx = gx - x0;
        const ty = gy - y0;
        const z00 = tile.posts[y0 * n + x0];
        const z01 = tile.posts[y0 * n + x0 + 1];
        const z10 = tile.posts[(y0 + 1) * n + x0];
        const z11 = tile.posts[(y0 + 1) * n + x0 + 1];
        if (z00 === HGT_VOID || z01 === HGT_VOID || z10 === HGT_VOID || z11 === HGT_VOID) {
            return null;
        }
        return z00 * (1 - tx) * (1 - ty) + z01 * tx * (1 - ty)
             + z10 * (1 - tx) * ty + z11 * tx * ty;
    }
}

/**
 * The JSON-able sidecar form of VerifyCtx.dem (fixture harness):
 *   {"type": "none"}
 *   {"type": "const", "elevation": 0}
 *   {"type": "grid", "origin": [lat, lng], "step_m": 50, "data": [[...], ...]}
 * 'hgt' is deliberately absent — a tile loader is not JSON-able.
 */
export function fn_demFromSpec(p_v: unknown): DemProvider | undefined {
    if (typeof p_v !== 'object' || p_v === null) return undefined;
    const spec = p_v as Record<string, unknown>;
    if (spec.type === 'none') return new DemNone();
    if (spec.type === 'const' && typeof spec.elevation === 'number' && isFinite(spec.elevation)) {
        return new DemConst(spec.elevation, 'const fixture');
    }
    if (spec.type === 'grid' &&
        Array.isArray(spec.origin) && spec.origin.length === 2 &&
        typeof spec.origin[0] === 'number' && typeof spec.origin[1] === 'number' &&
        typeof spec.step_m === 'number' && spec.step_m > 0 &&
        Array.isArray(spec.data)) {
        return new DemGrid({
            origin: spec.origin as LatLng,
            step_m: spec.step_m,
            data: spec.data as number[][],
            source: 'DemGrid fixture',
        });
    }
    return undefined;
}
