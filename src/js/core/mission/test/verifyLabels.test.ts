/**
 * B4-02 + MP-0214 — CAP-008: a detect.* target event errors when no
 * bound unit can perceive the labels that count for it
 * (`target` ∪ `classes`). The 'perceive' advert's classes[] (what
 * de_perceive/de_ir_camera declare per cam_id) is the source of truth;
 * the legacy `visual_tracker.start` class enum still counts while
 * trackers re-advertise. The world-model filter drops every detection
 * whose payload 'class' is not in that set — an op nobody can feed is a
 * plan-time error, not a runtime surprise.
 *
 * Not-an-error cases stay info, never errors:
 *   - no unit bound to any role;
 *   - bound units exist but none has reported a perceive or
 *     visual_tracker.start advert yet;
 *   - a visual_tracker.start advert whose class param is free-form
 *     (no enum), or a perceive advert without a class list.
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
const ERRORS = (f: Finding[]): Finding[] => f.filter((x) => x.sev === 'error');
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

/** a unit whose 'perceive' advert declares the given classes[]
 *  (de_perceive/de_ir_camera, MP-0214); null = no perceive namespace.
 *  'no_classes' = a perceive advert missing the classes state member. */
function fn_perceive_unit(p_classes: string[] | 'no_classes' | null): UnitCapabilities {
    const caps: Record<string, unknown> = {
        camera: { src: 'bridge' },
    };
    if (p_classes !== null) {
        caps.perceive = {
            ch: 'p1', module: 'de_perceive', ver: '1.0.0',
            advert: {
                schema: 'de.cap/1', ns: 'perceive',
                module: 'de_perceive', ver: '1.0.0',
                state: {
                    cam_id:  { type: 'string', default: 'DE-TRK' },
                    backend: { type: 'string', default: 'onnx' },
                    ...(p_classes === 'no_classes' ? {} : {
                        classes: { type: 'array', items: { type: 'string' }, default: p_classes },
                    }),
                    fps:     { type: 'number', default: 15 },
                    hfov:    { type: 'number', default: 62.2 },
                },
            },
        };
    }
    return { caps, state: {}, t: 0 } as unknown as UnitCapabilities;
}

/** a unit carrying several cam-scoped perceive members at once
 *  (MP-0269 — RGB de_perceive + thermal de_ir_camera on one unit):
 *  a map of perceive-family namespace -> declared classes. */
function fn_perceive_family_unit(
    p_members: Record<string, { classes: string[]; module: string; cam_id: string }>,
): UnitCapabilities {
    const caps: Record<string, unknown> = {
        camera: { src: 'bridge' },
    };
    for (const [ns, m] of Object.entries(p_members)) {
        caps[ns] = {
            ch: 'p1', module: m.module, ver: '1.0.0',
            advert: {
                schema: 'de.cap/1', ns,
                module: m.module, ver: '1.0.0',
                state: {
                    cam_id:  { type: 'string', default: m.cam_id },
                    backend: { type: 'string', default: 'onnx' },
                    classes: { type: 'array', items: { type: 'string' }, default: m.classes },
                    fps:     { type: 'number', default: 15 },
                    hfov:    { type: 'number', default: 62.2 },
                },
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

    test('a bound AI advert listing the class label emits no error', () => {
        const op = fn_op({ target: 'person', classes: ['human', 'pedestrian'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit(['car', 'human']) })), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('a bound AI advert missing every accepted label errors', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit(['car', 'tree']) })), 'CAP-008');
        const e = ERRORS(f);
        expect(e).toHaveLength(1);
        expect(e[0].path).toBe('events.detect.detected');
        expect(e[0].msg).toContain("detections of 'person' will be dropped");
        expect(e[0].msg).toContain('no bound perceiver reports the label');
    });

    test("target 'person' on a unit whose perceive advert lacks 'person' errors", () => {
        const op = fn_op({ target: 'person' });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit(['car']) })), 'CAP-008');
        const e = ERRORS(f);
        expect(e).toHaveLength(1);
        expect(e[0].path).toBe('events.detect.detected');
        expect(e[0].msg).toContain("detections of 'person' will be dropped");
    });

    test('a perceive advert covering the target emits no error', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit(['car', 'human']) })), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('live perceive classes also satisfy the label', () => {
        const op = fn_op({ target: 'person' });
        const u = fn_perceive_unit(['car']);
        (u as any).state = { perceive: { classes: ['person'] } };
        const f = RULE(fn_verifyOperation(op,
            {
                binding: { watcher: ['u1'] },
                // a serialized 1089 entry is the only ctx form carrying live
                // state — same normalization path as the .ctx.json fixtures
                registries: { u1: u as unknown as CapRegistry },
            }), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('a perceive advert without a class list cannot disprove -> no error', () => {
        const op = fn_op({ target: 'person' });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit('no_classes') })), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
        expect(WARNS(f)).toHaveLength(0);
    });

    test('a class-less perceiver downgrades an uncovered label to a warning', () => {
        // u1's perceive advert carries no classes[] so it cannot disprove
        // 'person'; u2's list lacks the target — uncovered-but-unproven is
        // a warning, not a hard error (MP-0214 review finding 2)
        const op = fn_op({ target: 'person' });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit('no_classes'),
                     u2: fn_perceive_unit(['car']) })), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
        const w = WARNS(f);
        expect(w).toHaveLength(1);
        expect(w[0].msg).toContain("detections of 'person' may be dropped");
        expect(w[0].msg).toContain('no class list');
    });

    test('RGB + IR perceivers on one unit each serve their vocabulary', () => {
        // MP-0269: perceive_<cam_id> namespaces — a COCO de_perceive and a
        // thermal de_ir_camera coexist; 'person' is served by the RGB
        // member, 'hotspot' by the IR one, neither raises CAP-008
        const u = fn_perceive_family_unit({
            perceive_rgb:     { module: 'de_perceive',  cam_id: 'rgb',     classes: ['person', 'car'] },
            perceive_thermal: { module: 'de_ir_camera', cam_id: 'thermal', classes: ['hotspot'] },
        });
        const hotspot_op = fn_op({ target: 'hotspot' });
        expect(ERRORS(RULE(fn_verifyOperation(hotspot_op,
            fn_ctx({ u1: u })), 'CAP-008'))).toHaveLength(0);
        const person_op = fn_op({ target: 'person' });
        expect(ERRORS(RULE(fn_verifyOperation(person_op,
            fn_ctx({ u1: u })), 'CAP-008'))).toHaveLength(0);
    });

    test('a label none of the cam-scoped members serve still errors', () => {
        const u = fn_perceive_family_unit({
            perceive_rgb:     { module: 'de_perceive',  cam_id: 'rgb',     classes: ['person', 'car'] },
            perceive_thermal: { module: 'de_ir_camera', cam_id: 'thermal', classes: ['hotspot'] },
        });
        const op = fn_op({ target: 'bicycle' });
        const e = ERRORS(RULE(fn_verifyOperation(op,
            fn_ctx({ u1: u })), 'CAP-008'));
        expect(e).toHaveLength(1);
        expect(e[0].msg).toContain("detections of 'bicycle' will be dropped");
    });

    test('a class-less advert still answers when its label is offered elsewhere', () => {
        const op = fn_op({ target: 'person' });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit('no_classes'),
                     u2: fn_perceive_unit(['person', 'car']) })), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('class-less adverts on every bound unit -> info, no error', () => {
        const op = fn_op({ target: 'person' });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit('no_classes'),
                     u2: fn_unit('free') })), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
        expect(INFOS(f).some((x) => x.msg.includes('did not run'))).toBe(true);
    });

    test('target alone counts when no classes are declared', () => {
        const covered = fn_op({ target: 'person' });
        expect(ERRORS(RULE(fn_verifyOperation(covered,
            fn_ctx({ u1: fn_unit(['person']) })), 'CAP-008'))).toHaveLength(0);
        const bare = fn_op({ target: 'person' });
        expect(ERRORS(RULE(fn_verifyOperation(bare,
            fn_ctx({ u1: fn_unit(['car']) })), 'CAP-008'))).toHaveLength(1);
    });

    test('no bound unit -> info, not an error', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            { binding: { watcher: [] }, registries: {} }), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
        expect(INFOS(f)).toHaveLength(1);
        expect(INFOS(f)[0].msg).toContain('no unit is bound');
    });

    test('bound units without a perceive/visual_tracker advert -> info', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit(null) })), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
        expect(INFOS(f)).toHaveLength(1);
        expect(INFOS(f)[0].msg).toContain('did not run');
    });

    test('a free-form class param cannot disprove a label -> no error', () => {
        const op = fn_op({ target: 'person', classes: ['human'] });
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_unit('free') })), 'CAP-008');
        expect(ERRORS(f)).toHaveLength(0);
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
