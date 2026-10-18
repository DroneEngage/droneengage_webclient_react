/**
 * MP-0300 (AIM-A3a) — de.site/1 site-file codec tests.
 *
 *   round-trip — site → serialize → parse is deep-equal.
 *   malformed — bad JSON, wrong envelope, missing/bad geometry fail
 *       with clear errors on the expected path.
 *   determinism — same site serializes to identical bytes.
 */

import {
    SITE_FILE_TYPE, SITE_SCHEMA_ID,
    fn_parseSite, fn_serializeSite,
    type Site,
} from '../places/siteFile';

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
    toBeGreaterThan(n: number): void;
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

describe('de.site/1 codec', () => {

    it('round-trips site → text → site deep-equal', () => {
        const res = fn_parseSite(fn_serializeSite(SITE));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
        expect(res.site).toEqual(SITE);
    });

    it('serializes deterministically (same bytes twice)', () => {
        expect(fn_serializeSite(SITE)).toBe(fn_serializeSite(SITE));
    });

    it('emits the de.site/1 envelope and sorted place names', () => {
        const doc = JSON.parse(fn_serializeSite(SITE));
        expect(doc.fileType).toBe(SITE_FILE_TYPE);
        expect(doc.schema).toBe(SITE_SCHEMA_ID);
        expect(doc.site).toBe('farm_01');
        expect(Object.keys(doc.places)).toEqual(
            ['fence_line', 'home_pad', 'perimeter_rd', 'site_edge', 'yard']);
    });

    it('a site with no id round-trips without the site key', () => {
        const bare: Site = { places: { p: { type: 'point', pos: [30.0, 31.2] } } };
        const res = fn_parseSite(fn_serializeSite(bare));
        expect(res.ok).toBe(true);
        expect(res.site).toEqual(bare);
        expect(JSON.stringify(res.site).includes('"site"')).toBeFalsy();
    });

    it('rejects non-JSON text with a clear error', () => {
        const res = fn_parseSite('not json {');
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.message.includes('not valid JSON'))).toBeTruthy();
    });

    it('rejects a wrong envelope', () => {
        const res = fn_parseSite({ fileType: 'de_operation', schema: 'de.operation/2', places: {} });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'fileType')).toBeTruthy();
        expect(res.errors.some((e) => e.path === 'schema')).toBeTruthy();
    });

    it('rejects a place with missing geometry', () => {
        const res = fn_parseSite({
            fileType: SITE_FILE_TYPE, schema: SITE_SCHEMA_ID,
            places: { home: { type: 'point' } },
        });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'places.home.pos')).toBeTruthy();
    });

    it('rejects a bad type and a bad hint', () => {
        const res = fn_parseSite({
            fileType: SITE_FILE_TYPE, schema: SITE_SCHEMA_ID,
            places: {
                a: { type: 'blob', pos: [30.0, 31.2] },
                b: { type: 'point', hint: 'anywhere', pos: [30.0, 31.2] },
            },
        });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'places.a.type')).toBeTruthy();
        expect(res.errors.some((e) => e.path === 'places.b.hint')).toBeTruthy();
    });

    it('rejects out-of-range coordinates', () => {
        const res = fn_parseSite({
            fileType: SITE_FILE_TYPE, schema: SITE_SCHEMA_ID,
            places: { bad: { type: 'point', pos: [95.0, 31.2] } },
        });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'places.bad.pos')).toBeTruthy();
    });

    it('rejects a polygon with too few points', () => {
        const res = fn_parseSite({
            fileType: SITE_FILE_TYPE, schema: SITE_SCHEMA_ID,
            places: { tiny: { type: 'polygon', points: [[30.0, 31.2], [30.01, 31.2]] } },
        });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'places.tiny.points')).toBeTruthy();
    });

    it('warns (not errors) on unknown keys — forward compat', () => {
        const res = fn_parseSite({
            fileType: SITE_FILE_TYPE, schema: SITE_SCHEMA_ID,
            future_field: 1,
            places: { p: { type: 'point', pos: [30.0, 31.2], future: 2 } },
        });
        expect(res.ok).toBe(true);
        expect(res.warnings.length).toBeGreaterThan(0);
    });

    it('a bound op.places declaration serializes (op-only keys dropped)', () => {
        // a Place carrying placeholder/bound_hash feeds in unchanged —
        // the codec emits only the site-side keys.
        const opDecl = {
            type: 'point' as const, hint: 'pad' as const,
            pos: [30.0, 31.2] as [number, number],
            placeholder: true, bound_hash: 'abc',
        };
        const out = fn_parseSite(fn_serializeSite({ places: { pad: opDecl } }));
        expect(out.site?.places.pad).toEqual(
            { type: 'point', hint: 'pad', pos: [30.0, 31.2] });
    });
});
