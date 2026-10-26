/**
 * MP-0320 — the LLM-guide field-shape checklist.
 *
 * The cross-LLM eval (MP-0252) failed validation on shapes the guide
 * never stated; §4a of PROTOCOL_FOR_LLMS.md now pins each one. This
 * test greps the doc for every shape so a regression in the guide is a
 * red test, and pins the gpio.<pin>.<verb> resolution the stub gained
 * (event surface — facts resolve through event(), commands through
 * command(), unknown verbs resolve nothing).
 */
import { fn_registryFromStub } from '../capRegistry';

// jest + node globals are declared, not imported — @jest/globals and
// @types/node are excluded (see tsconfig "types": []).
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
declare function expect(actual: unknown): any;
declare const test: {
    (name: string, fn: () => void): void;
    each(cases: [string, string[]][]): (name: string, fn: (name: string, needles: string[]) => void) => void;
};
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
declare function require(id: string): any;
declare const __dirname: string;

const fs = require('fs');
const path = require('path');

const DOC: string = fs.readFileSync(
    path.join(__dirname, '..', 'llm_guide', 'PROTOCOL_FOR_LLMS.md'), 'utf8');

/** every field shape the doc must state, as a substring it must contain. */
const SHAPES: [string, string[]][] = [
    ['event-name dotted regex', ['\\.[a-z][a-z0-9_]', 'person.candidate']],
    ['mission end enum', ['hold|rtl|land|repeat', 'sensor-mission-only']],
    ['operation end {on, then}', ['{on, then}', 'for every unlisted role', 'rtl|land|hold']],
    ['handlers keyed by contingency', ['comm_lost|battery_low|geofence', 'peer_lost', 'hold_gates']],
    ['roleLaunch fields', ['`sources`', '`missions`', 'op.area', 'auto_launch']],
    ['pattern kinds', ['survey|corridor|orbit|', 'expanding_square']],
    ['corridor @route path slot', ['`path` (corridor', '@route']],
    ['confirmPolicy shapes', ['operator_confirm|auto|k_sources_within', 'auto_with_veto', 'd_m']],
    ['detect target payload', ['pos:"geo"', 'unc_m']],
    ['gen orbit wire params', ['`center` + `r` + `turns` + `alt`', 'sector_split']],
    ['approval scope', ['{auto_with_veto: <seconds>}', 'activation']],
    ['gate timeout is step-level', ['`timeout`/\n  `on_timeout` sit beside `gate`', 'on_timeout']],
    ['fences keep', ['keep: "inside"|"outside"']],
];

describe('MP-0320 LLM-guide field shapes', () => {
    test.each(SHAPES)('%s is documented in PROTOCOL_FOR_LLMS.md', (_name, needles) => {
        for (const needle of needles) {
            expect(DOC).toContain(needle);
        }
    });
});

describe('MP-0320 gpio.<pin>.<verb> on the Phase-1 stub', () => {
    const stub = fn_registryFromStub();

    it('resolves the documented pin fact + command surface', () => {
        expect(stub.event('gpio.strobe.went_on')).not.toBeUndefined();
        expect(stub.event('gpio.strobe.went_off')).not.toBeUndefined();
        expect(stub.command?.('gpio.strobe.pulse')?.kind).toBe('command');
        expect(stub.command?.('gpio.strobe.on')).not.toBeUndefined();
        // a command name does not resolve as a fact and vice versa
        expect(stub.event('gpio.strobe.pulse')).toBeUndefined();
        expect(stub.command?.('gpio.strobe.went_on')).toBeUndefined();
        // unknown verbs resolve nothing
        expect(stub.event('gpio.strobe.bogus')).toBeUndefined();
        expect(stub.command?.('gpio.strobe.bogus')).toBeUndefined();
        // the stub still does not invent resource names — every key passes
        expect(stub.event('gpio.any_pin_name.went_on')).not.toBeUndefined();
    });

    it('does not invent do actions — gpio.write stays the action surface', () => {
        expect(stub.action('gpio.write')).not.toBeUndefined();
        expect(stub.action('gpio.strobe.pulse')).toBeUndefined();
        expect(stub.action('gpio.strobe')).toBeUndefined();
    });
});
