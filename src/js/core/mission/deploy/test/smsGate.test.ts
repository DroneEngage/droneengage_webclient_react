/**
 * AN-0129 — binding a mission that waits on `phone.sms_<kw>.received`
 * to a unit whose phone advert has no matching `sms_<kw>` resource
 * fails.
 *
 * The phone stub (capabilities.stub.ts) resolves every `phone.*`
 * event name — it has no `resources` map — so the strict resource
 * check can only run against a bound unit's advert. verify CAP-001
 * is that check: the `*.received` pattern gates the key on class
 * 'sms', and a phone advert listing only 'out' outputs leaves the
 * event unresolved.
 */

import { fn_verifyOperation } from '../../verify/index';
import type { Finding } from '../../verify/types';
import type { UnitCapabilities } from '../../capTypes';

/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare function expect(actual: unknown): any;
/* eslint-enable no-unused-vars */

/**
 * The andruav_phone advert shape (AN-0128): keyword resources
 * `sms_<kw>` of class 'sms', the `*.received` fact pattern and the
 * sms_send action. p_no_sms builds the variant whose operator
 * configured no sms keyword — only 'out' outputs.
 */
function fn_phoneCaps(p_no_sms: boolean): UnitCapabilities {
    return {
        caps: {
            phone: {
                ch: 'p1', module: 'andruav_phone', ver: '1.0.0',
                advert: {
                    schema: 'de.cap/1', ns: 'phone', module: 'andruav_phone', ver: '1.0.0',
                    actions: {
                        sms_send: {
                            params: {
                                contact: { type: 'string' },
                                text: { type: 'string' },
                            },
                        },
                    },
                    resources: p_no_sms ? { screen: 'out' } : { screen: 'out', sms_go: 'sms' },
                    event_patterns: {
                        '*.received': {
                            kind: 'fact', res: ['sms'],
                            payload: {
                                contact: { type: 'string' },
                                age_s: { type: 'int' },
                            },
                        },
                    },
                },
            },
        },
        state: {}, t: 1,
    } as UnitCapabilities;
}

/** A static sensor op: the gate waits on the sms_go fact, then emits. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const OP_SMS_GATE: any = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 'sms_gate',
    roles: { handset: { count: 1, vehicle: 'static', requires: ['phone'] } },
    events: {
        'phone.sms_go.received': {
            persist: 'run',
            payload: { contact: 'string', age_s: 'number' },
        },
        'phone.probe_done': {},
    },
    missions: {
        handset: {
            wait_go: {
                trigger: 'op.start',
                steps: [
                    { id: 'g', gate: { event: 'phone.sms_go.received', max_age_s: 60 },
                      timeout: 300, on_timeout: 'end' },
                    { id: 'e', emit: 'phone.probe_done' },
                ],
                end: 'hold',
            },
        },
    },
};

/** CAP-001 findings for the gate event path. */
function fn_gateErrors(p_findings: Finding[]): Finding[] {
    return p_findings.filter((f) => f.rule === 'CAP-001' && f.sev === 'error'
        && f.path === 'missions.handset.wait_go.steps[0].gate.event');
}

describe('binding — the sms gate needs an advertised sms_<kw> resource (AN-0129)', () => {
    it('a phone advert with no sms_go resource fails the bound mission', () => {
        const noKeyword = fn_verifyOperation(OP_SMS_GATE, {
            binding: { handset: ['ph1'] },
            registries: { ph1: fn_phoneCaps(true) },
        });
        const errs = fn_gateErrors(noKeyword);
        expect(errs).toHaveLength(1);
        expect(errs[0].msg).toContain("'phone.sms_go.received'");
    });

    it('a phone advert with the sms_go resource binds cleanly', () => {
        const bound = fn_verifyOperation(OP_SMS_GATE, {
            binding: { handset: ['ph1'] },
            registries: { ph1: fn_phoneCaps(false) },
        });
        expect(fn_gateErrors(bound)).toEqual([]);
        expect(bound.some((f: Finding) => f.sev === 'error')).toBe(false);
    });
});
