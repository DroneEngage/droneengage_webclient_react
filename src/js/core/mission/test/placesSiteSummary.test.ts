/**
 * MP-0301 (AIM-A3b) — coordinate-free LLM site summary tests.
 *
 *   the summary never contains a number matching an input coordinate
 *   to 4 decimals;
 *   areas/lengths/distances/span match geoCore computations within 1%;
 *   deterministic across calls; unbound places degrade gracefully.
 */

import { fn_siteSummary } from '../places/siteSummary';
import type { Site } from '../places/siteFile';
import {
    fn_areaM2, fn_centroid, fn_dist, fn_project, fn_spanM,
    type LatLng,
} from '../geo/geoCore';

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
    toBeCloseTo(expected: number, digits?: number): void;
    toContain(needle: unknown): void;
};
/* eslint-enable no-unused-vars */

const SITE: Site = {
    site: 'farm_01',
    places: {
        home_pad:     { type: 'point',    hint: 'home',     pos: [-35.363, 149.165, 0] },
        yard:         { type: 'circle',   hint: 'patrol',
                        center: [-35.3625, 149.166], radius_m: 80 },
        fence_line:   { type: 'polyline', hint: 'keep_out',
                        points: [[-35.364, 149.164], [-35.361, 149.167]] },
        perimeter_rd: { type: 'route',    hint: 'patrol',
                        points: [[-35.363, 149.165], [-35.361, 149.166], [-35.362, 149.168]] },
        site_edge:    { type: 'polygon',  hint: 'search',
                        points: [[-35.364, 149.164], [-35.36, 149.164], [-35.36, 149.168], [-35.364, 149.168]] },
    },
};

/** Every input coordinate value, to 4 decimals (leak detector). */
function fn_coordStrings(): string[] {
    const out: string[] = [];
    for (const p of Object.values(SITE.places)) {
        const lls: number[][] = [];
        if (p.pos) lls.push(p.pos);
        if (p.center) lls.push(p.center);
        for (const pt of p.points ?? []) lls.push(pt);
        for (const ll of lls) for (const v of ll) out.push(v.toFixed(4));
    }
    return out;
}

/** Assert |actual - expected| <= 1% of expected. */
function fn_within1pct(actual: number, expected: number): void {
    expect(Math.abs(actual - expected) <= Math.abs(expected) * 0.01).toBeTruthy();
}

describe('coordinate-free site summary', () => {

    it('contains no input coordinate to 4 decimals', () => {
        const text = JSON.stringify(fn_siteSummary(SITE));
        for (const s of fn_coordStrings()) {
            expect(text.includes(s)).toBeFalsy();
        }
    });

    it('lists every place with name/type/hint, sorted by name', () => {
        const s = fn_siteSummary(SITE);
        expect(s.site).toBe('farm_01');
        expect(s.places.map((p) => p.name)).toEqual(
            ['fence_line', 'home_pad', 'perimeter_rd', 'site_edge', 'yard']);
        expect(s.places.find((p) => p.name === 'yard')?.hint).toBe('patrol');
    });

    it('reports polygon area and perimeter within 1% of geoCore', () => {
        const s = fn_siteSummary(SITE);
        const edge = s.places.find((p) => p.name === 'site_edge');
        const poly = SITE.places.site_edge.points as LatLng[];
        fn_within1pct(edge?.area_m2 ?? 0, fn_areaM2(poly));
        let per = 0;
        for (let i = 0; i < poly.length; ++i) {
            per += fn_dist(poly[i], poly[(i + 1) % poly.length]);
        }
        fn_within1pct(edge?.perimeter_m ?? 0, per);
        expect(edge?.points).toBe(4);
    });

    it('reports polyline/route length within 1% of geoCore', () => {
        const s = fn_siteSummary(SITE);
        for (const name of ['fence_line', 'perimeter_rd']) {
            const out = s.places.find((p) => p.name === name);
            const pts = SITE.places[name].points as LatLng[];
            let len = 0;
            for (let i = 1; i < pts.length; ++i) len += fn_dist(pts[i - 1], pts[i]);
            fn_within1pct(out?.length_m ?? 0, len);
            expect(out?.points).toBe(pts.length);
        }
    });

    it('reports circle radius and area within 1%', () => {
        const s = fn_siteSummary(SITE);
        const yard = s.places.find((p) => p.name === 'yard');
        expect(yard?.radius_m).toBe(80);
        fn_within1pct(yard?.area_m2 ?? 0, Math.PI * 80 * 80);
    });

    it('reports pairwise centroid distances within 1% of geoCore', () => {
        const s = fn_siteSummary(SITE);
        const pad = SITE.places.home_pad;
        const edge = SITE.places.site_edge;
        const padLl: LatLng = [pad.pos?.[0] ?? 0, pad.pos?.[1] ?? 0];
        const edgeC = fn_centroid(edge.points as LatLng[]);
        const expected = fn_dist(padLl, edgeC);
        const got = s.distances_m['home_pad->site_edge'];
        expect(got !== undefined).toBeTruthy();
        fn_within1pct(got as number, expected);
        // sorted-name pair keys; circle centroid is its centre.
        const yardC = SITE.places.yard.center as LatLng;
        fn_within1pct(s.distances_m['home_pad->yard'], fn_dist(padLl, yardC));
    });

    it('span_m matches an ENU max-vertex-distance within 1%', () => {
        const s = fn_siteSummary(SITE);
        const all: LatLng[] = [];
        for (const p of Object.values(SITE.places)) {
            if (p.pos) all.push([p.pos[0], p.pos[1]]);
            if (p.center) all.push(p.center);
            for (const pt of p.points ?? []) all.push(pt);
        }
        const proj = fn_project(all[0]);
        // span is ref-independent; project around any vertex.
        fn_within1pct(s.span_m, fn_spanM(all.map((ll) => proj.toEnu(ll))));
        expect(s.span_m > 0).toBeTruthy();
    });

    it('is deterministic (deep-equal across calls)', () => {
        expect(fn_siteSummary(SITE)).toEqual(fn_siteSummary(SITE));
    });

    it('an unbound place is listed but excluded from distances/span', () => {
        const site: Site = {
            places: {
                unbound: { type: 'point' },
                here:    { type: 'point', pos: [-35.363, 149.165] },
            },
        };
        const s = fn_siteSummary(site);
        expect(s.places.map((p) => p.name)).toEqual(['here', 'unbound']);
        expect(Object.keys(s.distances_m)).toEqual([]);
        expect(s.places.find((p) => p.name === 'unbound')?.points).toBe(undefined);
    });
});
