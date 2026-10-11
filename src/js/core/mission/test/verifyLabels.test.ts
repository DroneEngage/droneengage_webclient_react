/**
 * B4-02 — CAP-008: a detect.* target event warns when no bound unit's
 * `visual_tracker.start` advert reports the labels that count for it
 * (`target` ∪ `classes`). The world-model filter drops every detection
 * whose payload 'class' is not in that set — an op nobody can feed is a
 * plan-time problem, not a runtime surprise.
 *
 * Not-an-error cases stay info, never warnings:
 *   - no unit bound to any role;
 *   - bound units exist but none has reported a visual_tracker.start
 *     advert yet;
 *   - an advert whose class param is free-form (no enum).
 */

import { fn_verifyOperation } from '../verify/index';
import { fn_registryFromUnitCaps, type CapRegistry } from '../capRegistry';
import type { UnitCapabilities } from '../capTypes';
import type { Operation } from '../types';
import type { Finding } from '../verify/types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and verifySafety.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
};
/* eslint-enable no-unused-vars */

const RULE = (f: Finding[], id: string): Finding[] => f.filter((x) => x.rule === id);
const WARNS = (f: Finding[]): Finding[] => f.filter((x) => x.sev === 'warning');
const INFOS = (f: Finding[]): Finding[] => f.filter((x) => x.sev === 'info');

/** a unit whose AI tracker reports the given class enum ([] = a
 *  visual_tracker advert with no start action; null = no visual_tracker
 *  namespace at all). 'free' = a class param without an enum. */
function fn_unit(p_classes: string[] | 'free' | null): UnitCapabilities {
    const caps: Record<string, unknown> = {
        camera: { src: 'bridge' },
    };
    if (p_classes !== null) {
        caps.visual_tracker = {
            ch: 'c1', module: 'stub_tracker', ver: '0.1.0',
            advert: {
                schema: 'de.cap/1', ns: 'visual_tracker',
                module: 'stub_tracker', ver: '0.1.0',
                actions: p_classes.length > 0 || p_classes === 'free' ? {
                    start: {
                        params: {
                            class: p_classes === 'free'
                                ? { type: 'string' }
                                : { type: 'enum', values: p_classes },
                        },
                    },
                } : {},
            },
        };
    }
    return { caps, state: {}, t: 0 } as unknown as UnitCapabilities;
}

/** a minimal op with one detect.* target declaration. */
function fn_op(p_decl: Record<string, unknown>): Operation {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'b402_labels',
        roles: { watcher: { count: 1, vehicle: 'copter' } },
        events: {
            'detect.detected': {
                payload: { pos: 'geo', conf: 'number' },
                ...p_decl,
            },
        },
        missions: {
            watcher: {
                main: {
                    trigger: 'op.start', end: 'rtl',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    ],
                },
            },
        },
    } as unknown as Operation;
}

function fn_ctx(p_units: Record<string, UnitCapabilities>) {
    const registries: Record<string, CapRegistry> = {};
    for (const [u, caps] of Object.entries(p_units)) {
        registries[u] = fn_registryFromUnitCaps(caps, u);
    }
    return {
        binding: { watcher: Object.keys(p_units) },
        registries,
    };
}

describe('B4-02 CAP-008 detection label coverage', () => {

    test('a bound AI advert listing the class label emits no warning', () => {
        const op = fn_op({ target: 'person', classes: ['human', 'pedestrian'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit(['car', 'human']) })), 'CAP-008');
        expect(WARNS(f)).toHaveLength(0);
    });

    test('a bound AI advert missing every accepted label warns', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit(['car', 'tree']) })), 'CAP-008');
        const w = WARNS(f);
        expect(w).toHaveLength(1);
        expect(w[0].path).toBe('events.detect.detected');
        expect(w[0].msg).toContain("detections of 'person' will be dropped");
        expect(w[0].msg).toContain('no bound AI module reports the label');
    });

    test('target alone counts when no classes are declared', () => {
        const covered = fn_op({ target: 'person' });
        expect(WARNS(RULE(fn_verifyOperation(covered,
            fn_ctx({ u1: fn_unit(['person']) })), 'CAP-008'))).toHaveLength(0);
        const bare = fn_op({ target: 'person' });
        expect(WARNS(RULE(fn_verifyOperation(bare,
            fn_ctx({ u1: fn_unit(['car']) })), 'CAP-008'))).toHaveLength(1);
    });

    test('no bound unit -> info, not a warning', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            { binding: { watcher: [] }, registries: {} }), 'CAP-008');
        expect(WARNS(f)).toHaveLength(0);
        expect(INFOS(f)).toHaveLength(1);
        expect(INFOS(f)[0].msg).toContain('no unit is bound');
    });

    test('bound units without a visual_tracker.start advert -> info', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit(null) })), 'CAP-008');
        expect(WARNS(f)).toHaveLength(0);
        expect(INFOS(f)).toHaveLength(1);
        expect(INFOS(f)[0].msg).toContain('did not run');
    });

    test('a free-form class param cannot disprove a label -> no warning', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit('free') })), 'CAP-008');
        expect(WARNS(f)).toHaveLength(0);
    });

    test('a non-detect target event is outside CAP-008 scope', () => {
        const op = fn_op({});
        (op as any).events['see.person'] = {
            payload: { pos: 'geo' }, target: 'person',
        };
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit(['car']) })), 'CAP-008');
        expect(f).toHaveLength(0);
    });

    test('missing ctx keys -> the needs mechanism reports not checked', () => {
        const op = fn_op({ target: 'person' });
        const f = RULE(fn_verifyOperation(op), 'CAP-008');
        expect(f).toHaveLength(1);
        expect(f[0].sev).toBe('info');
        expect(f[0].msg).toContain('not checked');
    });
});
