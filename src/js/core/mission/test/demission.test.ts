/**
 * MP-0338 (MR-D1) — the .demission package.
 *
 * Write home_guard, read it back: operation and requirements must come
 * out equal, the site template must carry names/kinds/hints and no
 * coordinates, and every listed file must be present.
 */

/* global globalThis */
import { fn_deriveRequirements } from '../requirements/requirements';
import { fn_writeDemission, fn_readDemission, fn_siteTemplate } from '../package_file/demission';
import { fn_zipRead } from '../package_file/zipStore';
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
    toBeUndefined(): void;
    toContain(needle: unknown): void;
    toHaveLength(n: number): void;
    not: { toContain(needle: unknown): void; toMatch(expected: unknown): void };
    toMatch(expected: unknown): void;
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

// jsdom lacks TextEncoder/TextDecoder — the Node ones fill in (the
// ai-bundle test does the same).
/* eslint-disable-next-line @typescript-eslint/no-var-requires */
const { TextEncoder: NodeTextEncoder, TextDecoder: NodeTextDecoder } = require('util');
(globalThis as { TextEncoder?: unknown }).TextEncoder ??= NodeTextEncoder;
(globalThis as { TextDecoder?: unknown }).TextDecoder ??= NodeTextDecoder;

const FS = require('fs');
const PATH = require('path');

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const HOME_GUARD: any = JSON.parse(FS.readFileSync(PATH.join(
    __dirname, '..', 'llm_guide', 'scenarios', 'home_guard', 'operation.json'), 'utf8'));

/** coordinate-leak shapes (same discipline as requirementsRender.test.ts). */
const RE_COORD = /"(lat|lng|lon)"|\[\s*-?\d+\.\d+\s*,\s*-?\d+\.\d+\s*\]|\b-?\d{2,3}\.\d{4,}\b/i;

describe('.demission — write then read home_guard', () => {
    const zip = fn_writeDemission(HOME_GUARD as Operation);
    const back = fn_readDemission(zip);

    it('round-trips the operation and the requirements sheet', () => {
        expect(back.ok).toBe(true);
        expect(back.errors).toEqual([]);
        expect(back.operation).toEqual(HOME_GUARD);
        expect(back.requirements).toEqual(
            fn_deriveRequirements(HOME_GUARD as Operation));
    });

    it('carries the five package files', () => {
        const names = fn_zipRead(zip).entries.map((e) => e.name).sort();
        expect(names).toEqual([
            'README.txt', 'REQUIREMENTS.md', 'operation.json',
            'requirements.json', 'site_template.json',
        ]);
    });

    it('the site template has names/kinds/hints and no coordinates', () => {
        const tmpl = fn_siteTemplate(HOME_GUARD as Operation);
        expect(Object.keys(tmpl.places).sort()).toEqual(
            ['home_pad', 'patrol_route', 'yard', 'yard_gate']);
        expect(tmpl.places['yard'].type).toBe('polygon');
        expect(tmpl.places['home_pad'].hint).toBe('pad');
        const c_text = JSON.stringify(tmpl);
        expect(c_text).not.toMatch(RE_COORD);
        expect(back.siteTemplate).toEqual(tmpl);
    });

    it('the readable sheet and readme ship in the package', () => {
        expect(back.requirementsMd).toContain('# Mission requirements — home_guard');
        expect(back.requirementsMd).toContain('## Units needed');
    });

    it('operation.json stays unresolved — @place refs intact', () => {
        const c_op = back.operation as Operation;
        expect(JSON.stringify(c_op)).toContain('"@yard"');
    });
});

describe('.demission — read errors', () => {
    it('a non-zip fails honestly', () => {
        const r = fn_readDemission(new TextEncoder().encode('not a zip'));
        expect(r.ok).toBe(false);
        expect(r.errors.length > 0).toBe(true);
    });

    it('a zip without operation.json is not a demission', () => {
        const { fn_zipStore } = require('../package_file/zipStore');
        const r = fn_readDemission(fn_zipStore([{ name: 'a.txt', text: 'hi' }]));
        expect(r.ok).toBe(false);
        expect(r.errors.some((e: string) => e.includes('operation.json'))).toBe(true);
    });
});
