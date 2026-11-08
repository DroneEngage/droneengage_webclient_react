/**
 * MP-0332 (MR-A4) — fn_renderRequirements: the readable sheet.
 *
 * The home_guard render is snapshotted; every scenario must render
 * without throwing and — the whole point of the fleet-agnostic sheet —
 * the output must never carry coordinates, only named places to draw.
 */

import { fn_deriveRequirements } from '../requirements/requirements';
import { fn_renderRequirements } from '../requirements/render';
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
    toContain(needle: unknown): void;
    toMatchSnapshot(): void;
    not: { toContain(needle: unknown): void; toMatch(expected: unknown): void };
    toMatch(expected: unknown): void;
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function fn_loadOp(p_name: string): any {
    return JSON.parse(FS.readFileSync(PATH.join(
        __dirname, '..', 'llm_guide', 'scenarios', p_name, 'operation.json'), 'utf8'));
}

const SCENARIOS = ['home_guard', 'search_rescue', 'parcel_run', 'site_patrol'];

/** coordinate-leak shapes: lat/lng keys, [x,y] pairs, decimal degrees. */
const RE_COORD = /"(lat|lng|lon)"|\[\s*-?\d+\.\d+\s*,\s*-?\d+\.\d+\s*\]|\b-?\d{2,3}\.\d{4,}\b/i;

describe('fn_renderRequirements — home_guard', () => {
    const sheet = fn_deriveRequirements(fn_loadOp('home_guard') as Operation);
    // eslint-disable-next-line testing-library/render-result-naming-convention -- not a testing-library render
    const md = fn_renderRequirements(sheet);

    it('renders the worked example (snapshot)', () => {
        expect(md).toMatchSnapshot();
    });

    it('carries the per-role capability/because detail', () => {
        expect(md).toContain('### rover_scout');
        expect(md).toContain('### drone_guard');
        expect(md).toContain('**perceive**');
        expect(md).toContain('classes: person');
        expect(md).toContain("'watch' step 'det'");
        expect(md).toContain('actions: gpio.write');
        expect(md).toContain('resources: strobe_light');
    });

    it('marks declared-unused and used-undeclared capabilities', () => {
        // 'camera' is declared-but-unused on both roles (REQ-002 feed)
        expect(md).toContain('*(declared in requires — no step uses it)*');
    });

    it('lists the places to draw and the operator duties', () => {
        expect(md).toContain('## Places to draw');
        expect(md).toContain('**yard** — polygon');
        expect(md).toContain('## Operator duties');
        expect(md).toContain("fire an event manually — 'alert.all_clear'");
        expect(md).toContain('approve unattended launch');
    });

    it('carries no coordinates — places are named shapes only', () => {
        expect(md).not.toMatch(RE_COORD);
    });
});

describe('fn_renderRequirements — every scenario renders', () => {
    for (const name of SCENARIOS) {
        it(`${name} renders without throwing, no coordinates`, () => {
            const sheet = fn_deriveRequirements(fn_loadOp(name) as Operation);
            // eslint-disable-next-line testing-library/render-result-naming-convention -- not a testing-library render
            const md = fn_renderRequirements(sheet);
            expect(md).toContain(`# Mission requirements — ${name}`);
            expect(md).toContain('## Units needed');
            expect(md).not.toMatch(RE_COORD);
        });
    }
});

describe('fn_renderRequirements — bind-time inputs (MP-0335/DE-0015)', () => {
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    const OP: any = fn_loadOp('home_guard');
    OP.missions.drone_guard.warn.steps[0].with.pin = '$input.strobe';
    OP.inputs = {
        strobe: {
            kind: 'gpio.output', role: 'drone_guard',
            why: 'warn.flash — strobe pin on the bound unit',
            default: 'strobe_light',
        },
    };
    const c_sheet = fn_deriveRequirements(OP as Operation);

    it('renders the declared inputs under Bind-time inputs', () => {
        // render inline — a 'md' variable trips render-result-naming-convention
        expect(fn_renderRequirements(c_sheet)).toContain('## Bind-time inputs');
        expect(fn_renderRequirements(c_sheet)).toContain(
            "**strobe** — gpio.output — role 'drone_guard'");
        expect(fn_renderRequirements(c_sheet)).toContain(
            'warn.flash — strobe pin on the bound unit');
    });

    it('an inputs-less op renders no section', () => {
        const sheet = fn_deriveRequirements(fn_loadOp('home_guard') as Operation);
        expect(fn_renderRequirements(sheet)).not.toContain('Bind-time inputs');
    });
});
