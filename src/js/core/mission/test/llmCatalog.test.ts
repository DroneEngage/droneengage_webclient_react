/**
 * MP-0240 (AIM-B1) — building-block catalog tests.
 *
 *   completeness — every capability id the stub registry resolves
 *       (PHASE1_ACTIONS) and every stub module event (PHASE1_EVENTS)
 *       has a catalog entry; no id may go missing when the stub grows.
 *   questions — every entry asks at least one interview question.
 *   AIM-B2 rules — gpio.* / sound.say / detect.detected carry the
 *       never-assume safety notes (pins never invented, say-text
 *       verbatim, detector classes only from the advert).
 *   determinism — the committed scripts/llm_guide/catalog.md is
 *       byte-identical to a fresh render (regenerate it with
 *       `node scripts/llm_guide/catalog.js` after touching sources).
 */

import { PHASE1_EVENTS } from '../capabilities.stub';
import { fn_registryFromStub } from '../capRegistry';
import { fn_catalogEntries, fn_renderCatalog } from '../llm_guide/catalog';

// jest injects describe/test/expect at runtime; no @types/jest (tsconfig
// "types": [] — see opStore.test.ts). `require` is declared for the same
// reason: reading the committed catalog needs node fs, and CRA jest runs
// tests in a node environment where require('fs') resolves.
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const require: (name: string) => any;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeGreaterThan(n: number): void;
    toBeGreaterThanOrEqual(n: number): void;
    toContain(needle: unknown): void;
};
/* eslint-enable no-unused-vars */

const CATALOG_PATH = 'scripts/llm_guide/catalog.md';

describe('llm_guide catalog', () => {

    test('covers every capability id in the stub registry', () => {
        // eslint-disable-next-line testing-library/render-result-naming-convention -- not a testing-library render
        const catalogMd = fn_renderCatalog();
        const headings = new Set(
            catalogMd.split('\n')
                .filter((l) => l.startsWith('### '))
                .map((l) => l.slice(4).split(' ')[0]),
        );
        for (const id of fn_registryFromStub().actions()) {
            expect(headings.has(id)).toBeTruthy();
        }
        for (const id of Object.keys(PHASE1_EVENTS)) {
            expect(headings.has(id)).toBeTruthy();
        }
    });

    test('every entry asks at least one interview question', () => {
        for (const e of fn_catalogEntries()) {
            expect(e.ask.length).toBeGreaterThanOrEqual(1);
        }
    });

    test('gpio/sound/detect entries carry the AIM-B2 never-assume rules', () => {
        const byId = new Map(fn_catalogEntries().map((e) => [e.id, e]));
        const gpio = byId.get('gpio.write');
        expect(gpio !== undefined
            && gpio.safety.some((s) => s.includes('never invent a pin'))).toBeTruthy();
        const say = byId.get('sound.say');
        expect(say !== undefined
            && say.ask.some((a) => a.q.includes("'text'"))
            && say.safety.some((s) => s.includes('verbatim'))).toBeTruthy();
        const det = byId.get('detect.detected');
        expect(det !== undefined
            && det.safety.some((s) => s.includes('never invent a class'))).toBeTruthy();
        const payload = byId.get('payload.release');
        expect(payload !== undefined
            && payload.safety.some((s) => s.includes("'operator'"))).toBeTruthy();
    });

    test('committed catalog.md is byte-identical to a fresh render', () => {
        const committed = require('fs').readFileSync(CATALOG_PATH, 'utf8');
        expect(committed).toBe(fn_renderCatalog());
    });
});
