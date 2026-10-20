/**
 * MP-0215 — perceive steps: validator shape checks + CAP-009.
 *
 * A `perceive` step in a sensor mission scopes the unit's detector
 * configuration ({classes, min_conf, cam?}). The validator checks the
 * shape; CAP-009 checks every requested label against the bound unit's
 * perceive advert — a mission asking for a label the perceiver cannot
 * report is a plan-time error, not a silent no-op. Live classes win over
 * the declared default (MP-0214).
 */

import { validateOperation } from '../validate';
import { fn_verifyOperation } from '../verify/index';
import {
    fn_camScopedNamespace, fn_registryFromUnitCaps, fn_resolveCamNamespace,
    type CapRegistry,
} from '../capRegistry';
import type { UnitCapabilities } from '../capTypes';
import type { Operation } from '../types';
import type { Finding } from '../verify/types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and verifyLabels.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    toBeGreaterThan(expected: number): void;
};
/* eslint-enable no-unused-vars */

const RULE = (f: Finding[], id: string): Finding[] => f.filter((x) => x.rule === id);
const ERRORS = (f: Finding[]): Finding[] => f.filter((x) => x.sev === 'error');
const INFOS = (f: Finding[]): Finding[] => f.filter((x) => x.sev === 'info');

/** a unit whose 'perceive' advert declares the given classes[] and
 *  cam_id, and offers the configure/restore actions. */
function fn_perceive_unit(p_classes: string[], p_cam = 'DE-CAM'): UnitCapabilities {
    return {
        caps: {
            perceive: {
                ch: 'p1', module: 'de_perceive', ver: '1.0.0',
                advert: {
                    schema: 'de.cap/1', ns: 'perceive',
                    module: 'de_perceive', ver: '1.0.0',
                    actions: {
                        configure: {
                            params: {
                                classes: { type: 'array', items: { type: 'string' } },
                                min_conf: { type: 'number' },
                                cam: { type: 'string' },
                            },
                        },
                        restore: {},
                    },
                    state: {
                        cam_id:  { type: 'string', default: p_cam },
                        classes: { type: 'array', items: { type: 'string' }, default: p_classes },
                        min_conf: { type: 'number', default: 0.3 },
                    },
                },
            },
        },
        state: {}, t: 0,
    } as unknown as UnitCapabilities;
}

/** a unit with several perceivers — each cam_id advertises its own
 *  'perceive_<cam>' namespace (MP-0214). `live_cam`/`live_classes`
 *  publish the member's MODULE_STATE record (DE-0004: a live cam_id
 *  outranks the advert-declared one in pin resolution). */
function fn_perceive_ns_unit(
    p_members: Record<string, {
        classes: string[]; cam: string;
        live_cam?: string; live_classes?: string[];
    }>,
): UnitCapabilities {
    const caps: Record<string, unknown> = {};
    const state: Record<string, Record<string, unknown>> = {};
    for (const [ns, m] of Object.entries(p_members)) {
        caps[ns] = {
            ch: 'p1', module: 'de_perceive', ver: '1.0.0',
            advert: {
                schema: 'de.cap/1', ns, module: 'de_perceive', ver: '1.0.0',
                actions: {
                    configure: {
                        params: {
                            classes: { type: 'array', items: { type: 'string' } },
                            min_conf: { type: 'number' },
                            cam: { type: 'string' },
                        },
                    },
                    restore: {},
                },
                state: {
                    cam_id:  { type: 'string', default: m.cam },
                    classes: { type: 'array', items: { type: 'string' }, default: m.classes },
                    min_conf: { type: 'number', default: 0.3 },
                },
            },
        };
        const live: Record<string, unknown> = {};
        if (m.live_cam !== undefined) live.cam_id = m.live_cam;
        if (m.live_classes !== undefined) live.classes = m.live_classes;
        if (Object.keys(live).length > 0) state[ns] = live;
    }
    return { caps, state, t: 0 } as unknown as UnitCapabilities;
}

/** an op with one sensor mission carrying the given perceive step(s). */
function fn_op(p_steps: Record<string, unknown>[]): Operation {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'mp0215',
        roles: { scout: { count: 1, vehicle: 'copter' } },
        events: { 'detect.detected': { payload: { pos: 'geo' } } },
        missions: {
            scout: {
                watch: {
                    trigger: 'manual', end: 'hold',
                    steps: p_steps,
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
    return { binding: { scout: Object.keys(p_units) }, registries };
}

describe('perceive step validation (MP-0215)', () => {
    test('a well-formed perceive step validates', () => {
        const res = validateOperation(fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6 } },
        ]));
        expect(res.ok).toBe(true);
    });

    test('empty classes is rejected — perceive nothing is not a mission step', () => {
        const res = validateOperation(fn_op([
            { id: 'w', perceive: { classes: [], min_conf: 0.6 } },
        ]));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.scout.watch.steps[0].perceive.classes'))
            .toBe(true);
    });

    test('a non-string class is rejected', () => {
        const res = validateOperation(fn_op([
            { id: 'w', perceive: { classes: ['person', 3], min_conf: 0.6 } },
        ]));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.scout.watch.steps[0].perceive.classes'))
            .toBe(true);
    });

    test('missing classes is rejected', () => {
        const res = validateOperation(fn_op([
            { id: 'w', perceive: { min_conf: 0.6 } },
        ]));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.scout.watch.steps[0].perceive.classes'))
            .toBe(true);
    });

    test('min_conf below 0 is rejected', () => {
        const res = validateOperation(fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: -0.1 } },
        ]));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.scout.watch.steps[0].perceive.min_conf'))
            .toBe(true);
    });

    test('min_conf outside [0,1] is rejected', () => {
        const res = validateOperation(fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 1.5 } },
        ]));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.scout.watch.steps[0].perceive.min_conf'))
            .toBe(true);
    });

    test('a non-string cam is rejected', () => {
        const res = validateOperation(fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: 3 } },
        ]));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.scout.watch.steps[0].perceive.cam'))
            .toBe(true);
    });

    test('a perceive step on a flight mission is rejected', () => {
        const op = fn_op([
            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
            { id: 'p', perceive: { classes: ['person'], min_conf: 0.6 } },
        ]);
        const res = validateOperation(op);
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.scout.watch.steps[1]'
            && (e.message as string).includes('sensor missions only'))).toBe(true);
    });
});

describe('CAP-009 — perceive step labels vs the bound advert', () => {
    test('requested labels the advert serves pass', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6 } },
        ]);
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit(['person', 'car']) })), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('a label the perceiver does not report is an error', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person', 'boat'], min_conf: 0.6 } },
        ]);
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit(['person', 'car']) })), 'CAP-009');
        const e = ERRORS(f);
        expect(e).toHaveLength(1);
        expect(e[0].path).toBe('missions.scout.watch.steps[0].perceive.classes');
        expect(e[0].msg).toContain("'boat'");
    });

    test('a cam pin matching the advertised cam_id passes', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: 'DE-CAM' } },
        ]);
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit(['person'], 'DE-CAM') })), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('a cam pin mismatching the advertised cam_id is an error', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: 'rear' } },
        ]);
        const f = RULE(fn_verifyOperation(op,
            fn_ctx({ u1: fn_perceive_unit(['person'], 'DE-CAM') })), 'CAP-009');
        const e = ERRORS(f);
        expect(e).toHaveLength(1);
        expect(e[0].path).toBe('missions.scout.watch.steps[0].perceive.cam');
        expect(e[0].msg).toContain("'rear'");
    });

    test('live perceive classes win over the declared default', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6 } },
        ]);
        const u = fn_perceive_unit(['car']);
        (u as any).state = { perceive: { classes: ['person'] } };
        const f = RULE(fn_verifyOperation(op, {
            binding: { scout: ['u1'] },
            registries: { u1: u as unknown as CapRegistry },
        }), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('no unit bound -> info, not an error', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6 } },
        ]);
        const f = RULE(fn_verifyOperation(op,
            { binding: { scout: [] }, registries: {} }), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
        expect(INFOS(f)).toHaveLength(1);
    });

    test('a perceive_<cam> advert serves the step — CAP-001/009 clean', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: 'ir' } },
        ]);
        const f = fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({ perceive_ir: { classes: ['person'], cam: 'ir' } }),
        }));
        expect(ERRORS(RULE(f, 'CAP-001'))).toHaveLength(0);
        expect(ERRORS(RULE(f, 'CAP-002'))).toHaveLength(0);
        expect(ERRORS(RULE(f, 'CAP-009'))).toHaveLength(0);
    });

    test('a cam pin checks the matching member only', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['smoke'], min_conf: 0.6, cam: 'ir' } },
        ]);
        const f = RULE(fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({
                perceive_rgb: { classes: ['person', 'car'], cam: 'rgb' },
                perceive_ir:  { classes: ['smoke', 'person'], cam: 'ir' },
            }),
        })), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('a cam pin no member serves is an error naming the served cams', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: 'uv' } },
        ]);
        const f = RULE(fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({
                perceive_rgb: { classes: ['person'], cam: 'rgb' },
                perceive_ir:  { classes: ['person'], cam: 'ir' },
            }),
        })), 'CAP-009');
        const e = ERRORS(f);
        expect(e).toHaveLength(1);
        expect(e[0].msg).toContain("'uv'");
        expect(e[0].msg).toContain("'ir'");
    });

    test('several perceivers and no cam pin is an ambiguity error', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6 } },
        ]);
        const f = RULE(fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({
                perceive_rgb: { classes: ['person'], cam: 'rgb' },
                perceive_ir:  { classes: ['person'], cam: 'ir' },
            }),
        })), 'CAP-009');
        const e = ERRORS(f);
        expect(e).toHaveLength(1);
        expect(e[0].msg).toContain('ambiguous');
    });

    test('a sole perceive_<cam> member is picked without a cam pin', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6 } },
        ]);
        const f = RULE(fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({ perceive_rgb: { classes: ['person'], cam: 'rgb' } }),
        })), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
    });
});

describe('DE-0004 — cam-pin resolution mirrors de_comm camScopedNamespace', () => {
    test('fn_camScopedNamespace matches perceiveNamespace() output', () => {
        expect(fn_camScopedNamespace('perceive', '')).toBe('perceive');
        expect(fn_camScopedNamespace('perceive', '/dev/video1')).toBe('perceive__dev_video1');
        expect(fn_camScopedNamespace('perceive', 'DE-TRK')).toBe('perceive_de_trk');
        expect(fn_camScopedNamespace('perceive', 'cam.a:b-c')).toBe('perceive_cam_a_b_c');
        expect(fn_camScopedNamespace('perceive', 'Front CAM 2')).toBe('perceive_front_cam_2');
        // CAP_NAME_MAX_LEN counts the whole ns incl. the 'perceive_' prefix
        const long = 'abcdefghijklmnopqrstuvwxyz0123456789';
        expect(fn_camScopedNamespace('perceive', long)).toBe('perceive_abcdefghijklmnopqrstuvw');
        expect(fn_camScopedNamespace('perceive', long)).toHaveLength(32);
    });

    test('suffix-form and raw cam_id pins resolve to the member', () => {
        const reg = fn_registryFromUnitCaps(fn_perceive_ns_unit({
            perceive__dev_video1: { classes: ['person'], cam: '/dev/video1' },
        }));
        expect(fn_resolveCamNamespace(reg, 'perceive', '_dev_video1'))
            .toBe('perceive__dev_video1');
        expect(fn_resolveCamNamespace(reg, 'perceive', '/dev/video1'))
            .toBe('perceive__dev_video1');
    });

    test('case- and separator-variant pins resolve to the member', () => {
        const reg = fn_registryFromUnitCaps(fn_perceive_ns_unit({
            perceive_de_trk: { classes: ['person'], cam: 'DE-TRK' },
        }));
        expect(fn_resolveCamNamespace(reg, 'perceive', 'de.trk')).toBe('perceive_de_trk');
        expect(fn_resolveCamNamespace(reg, 'perceive', 'DE-TRK')).toBe('perceive_de_trk');
        expect(fn_resolveCamNamespace(reg, 'perceive', 'de_trk')).toBe('perceive_de_trk');
    });

    test('a live cam_id wins over the advert cam_id', () => {
        const reg = fn_registryFromUnitCaps(fn_perceive_ns_unit({
            perceive_front: { classes: ['person'], cam: 'old.cam', live_cam: 'new.cam' },
        }));
        expect(fn_resolveCamNamespace(reg, 'perceive', 'new.cam')).toBe('perceive_front');
        // the member serves its live camera only — the stale advert
        // cam_id no longer resolves
        expect(fn_resolveCamNamespace(reg, 'perceive', 'old.cam')).toBe(undefined);
    });

    test('an overlong cam_id resolves through the capped namespace', () => {
        const long = 'abcdefghijklmnopqrstuvwxyz0123456789';
        const reg = fn_registryFromUnitCaps(fn_perceive_ns_unit({
            perceive_abcdefghijklmnopqrstuvw: { classes: ['person'], cam: long },
        }));
        expect(fn_resolveCamNamespace(reg, 'perceive', long))
            .toBe('perceive_abcdefghijklmnopqrstuvw');
        expect(fn_resolveCamNamespace(reg, 'perceive',
            'ABCDEFGHIJKLMNOPQRSTUVW-different-tail'))
            .toBe('perceive_abcdefghijklmnopqrstuvw');
    });

    test('a suffix-form cam pin passes CAP-009', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: '_dev_video1' } },
        ]);
        const f = RULE(fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({
                perceive__dev_video1: { classes: ['person'], cam: '/dev/video1' },
            }),
        })), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('a case/separator-variant cam pin passes CAP-009', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: 'de.trk' } },
        ]);
        const f = RULE(fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({
                perceive_de_trk: { classes: ['person'], cam: 'DE-TRK' },
            }),
        })), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('a cam pin matching the live cam_id passes CAP-009', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: 'new.cam' } },
        ]);
        const f = RULE(fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({
                perceive_front: { classes: ['person'], cam: 'old.cam', live_cam: 'new.cam' },
            }),
        })), 'CAP-009');
        expect(ERRORS(f)).toHaveLength(0);
    });

    test('a cam pin matching only a stale advert cam_id is a CAP-009 error', () => {
        const op = fn_op([
            { id: 'w', perceive: { classes: ['person'], min_conf: 0.6, cam: 'old.cam' } },
        ]);
        const f = RULE(fn_verifyOperation(op, fn_ctx({
            u1: fn_perceive_ns_unit({
                perceive_front: { classes: ['person'], cam: 'old.cam', live_cam: 'new.cam' },
            }),
        })), 'CAP-009');
        const e = ERRORS(f);
        expect(e).toHaveLength(1);
        expect(e[0].path).toBe('missions.scout.watch.steps[0].perceive.cam');
        expect(e[0].msg).toContain("'new.cam'");
    });
});
