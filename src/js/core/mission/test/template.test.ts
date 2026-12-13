/**
 * TASK-P4B-01 — mission templates: schema/validator/compiler tests.
 *
 * One valid template op (BASE_OP) is mutated per case; every failure is
 * asserted on its exact error `path`. The compile cases pin the package
 * shape: templates emit metadata + a position-independent end block, no
 * fc_items, and their presence bumps the package to de.package/2.3.
 */
import { validateOperation, ValidationResult } from '../validate';
import { compileOperation } from '../compile';
import type { Package } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// (see validate.test.ts for why the globals are declared instead).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeDefined(): void;
    toBeUndefined(): void;
    toBeGreaterThan(expected: number): void;
    toContain(expected: unknown): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void };
};
/* eslint-enable no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any -- test fixtures mutate loosely-typed docs */

/* ------------------------------------------------------------------ *
 *  Fixtures                                                            *
 * ------------------------------------------------------------------ */

/** A valid op: one copter role, a phone detection event, one allocated
 *  lawnmower template plus one ordinary mission. */
const BASE_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'sar_tpl',
    params: { inspect_alt: 46 },
    area: [[30.04, 31.04], [30.052, 31.04], [30.052, 31.052], [30.04, 31.052]],
    alt_layers: { base: 40, step: 6, count: 8 },
    events: {
        'detect.phone': {
            target: 'phone',
            payload: { pos: 'geo', unc_m: 'number', conf: 'number' },
        },
    },
    roles: {
        searcher: { count: 3, vehicle: 'copter', requires: ['camera'], layer: 1 },
    },
    missions: {
        searcher: {
            sector_scan: {
                trigger: {
                    event: 'sys.target_new',
                    when: "${target.cls == 'phone'}",
                    once_per: 'target',
                },
                priority: 30,
                precheck: ['${self.bat >= 40}'],
                allocate: {
                    policy: 'partition',
                    split: 'strips',
                    region: '${square_around(target.pos, max(300, 3 * target.unc_m))}',
                    clip: 'op.area',
                    max_n: 6,
                    bid_window_s: 5,
                },
                gen: {
                    type: 'lawnmower',
                    params: {
                        area: '${alloc.sector}',
                        spacing: '${footprint_spacing(alloc.layer_alt, 62.2, 0.3)}',
                        alt: '${alloc.layer_alt}',
                    },
                },
                each_point: { actions: [{ on: 'reached', do: 'camera.capture' }] },
                approval: 'auto',
                end: 'hold',
                end_backstop: { timeout: 120, then: 'rtl' },
            },
            survey: {
                trigger: 'manual',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 40 },
                    { id: 'w', nav: 'wp', pos: [30.045, 31.045, 45] },
                ],
                end: 'hold',
            },
        },
    },
};

/** deep-clone the base op then apply `mut`; returns the doc. */
function fn_op(mut?: (doc: any) => void): any {
    const doc = JSON.parse(JSON.stringify(BASE_OP));
    if (mut !== undefined) mut(doc);
    return doc;
}

function fn_scan(doc: unknown): ValidationResult {
    return validateOperation(doc);
}

function fn_paths(res: ValidationResult): string[] {
    return res.errors.map((e) => e.path);
}

/** true when some error's message contains `frag` (errors are full sentences). */
function fn_hasMsg(res: ValidationResult, frag: string): boolean {
    return res.errors.some((e) => e.message.indexOf(frag) !== -1);
}

const BINDING = { role: 'searcher', vehicle: 'copter' as const };

/* ------------------------------------------------------------------ *
 *  The valid baseline                                                  *
 * ------------------------------------------------------------------ */

describe('P4B-01 — the base template op validates and compiles', () => {
    it('validates', () => {
        const res = fn_scan(fn_op());
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('compiles to de.package/2.3 with template metadata and no fc_items for it', () => {
        const res = compileOperation(fn_op(), BINDING);
        expect(res.errors).toEqual([]);
        const pkg = res.package as Package;
        expect(pkg.schema).toBe('de.package/2.3');
        // ordinary mission keeps its FC layout; the template contributes none
        expect(pkg.fc_items.length).toBeGreaterThan(0);
        expect(pkg.missions.survey).toBeDefined();
        expect(pkg.missions.sector_scan).toBeUndefined();
        const tpl = (pkg.templates as Record<string, any>).sector_scan;
        expect(tpl).toBeDefined();
        expect(tpl.trigger).toEqual({
            type: 'event', event: 'sys.target_new',
            when: "${target.cls == 'phone'}", once_per: 'target',
        });
        expect(tpl.gen.type).toBe('lawnmower');
        expect(tpl.approval).toBe('auto');
        expect(tpl.transit).toBe(true);
        // position-independent end block: hold -> contingency -> guard
        expect(tpl.post_items.length).toBe(3);
        expect(tpl.post_rows.length).toBe(3);
        // op metadata rides along for the instantiator
        expect(pkg.area).toBeDefined();
        expect(pkg.alt_layers).toBeDefined();
        expect(pkg.params).toBeDefined();
        expect(pkg.role_start).toBe('air');
        expect(pkg.role_layer).toBe(1);
    });

    it('without templates the package stays pre-2.3 and carries no 4B fields', () => {
        const res = compileOperation(fn_op((d) => { delete d.missions.searcher.sector_scan; }), BINDING);
        expect(res.errors).toEqual([]);
        const pkg = res.package as Package;
        expect(pkg.templates).toBeUndefined();
        expect(pkg.area).toBeUndefined();
        expect(pkg.schema).not.toBe('de.package/2.3');
    });
});

/* ------------------------------------------------------------------ *
 *  Expression whitelist                                                *
 * ------------------------------------------------------------------ */

describe('P4B-01 — expression whitelist', () => {
    it('a ${…} in a non-whitelisted field keeps the Phase-1 error', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.survey.steps[1].pos = ['${target.pos}', 31.0];
        }));
        expect(res.ok).toBe(false);
        expect(fn_paths(res)).toContain('missions.searcher.survey.steps[1].pos[0]');
        expect(fn_hasMsg(res, 'expressions are reserved for Phase 4B')).toBe(true);
    });

    it('a ${…} inside allocate.policy is not whitelisted', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.allocate.policy = "${'partition'}";
        }));
        expect(fn_hasMsg(res, 'expressions are reserved for Phase 4B')).toBe(true);
    });

    it('string interpolation is rejected in a whitelisted field', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.precheck = ['battery ${self.bat} ok'];
        }));
        expect(fn_hasMsg(res, 'whole')).toBe(true);
        // and an interpolation attempt in gen.params says the same thing
        const res2 = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.gen.params.heading = 'x${self.bat}';
        }));
        expect(fn_hasMsg(res2, 'whole value')).toBe(true);
    });

    it('unknown roots are rejected per context', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.gen.params.spacing = '${foo.bar}';
        }));
        expect(fn_hasMsg(res, "expression root 'foo'")).toBe(true);
    });

    it('alloc is only available inside an allocated template', () => {
        const res = fn_scan(fn_op((d) => {
            delete d.missions.searcher.sector_scan.allocate;
            // orbit_track without allocate reads alloc.layer_alt — forbidden
            d.missions.searcher.orbit_track = {
                trigger: { event: 'detect.phone' },
                gen: {
                    type: 'orbit',
                    params: { center: '${target.pos}', r: 150, turns: 8, alt: '${alloc.layer_alt}' },
                },
                end: 'hold',
            };
        }));
        expect(fn_hasMsg(res, "expression root 'alloc'")).toBe(true);
    });

    it('alloc is not available inside allocate itself', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.allocate.region = '${alloc.sector}';
        }));
        expect(fn_hasMsg(res, "expression root 'alloc'")).toBe(true);
    });

    it('unknown/bad-arity functions are rejected', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.gen.params.spacing = '${wiggle(1)}';
        }));
        expect(fn_hasMsg(res, "unknown function 'wiggle'")).toBe(true);
        const res2 = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.gen.params.spacing = '${footprint_spacing(1)}';
        }));
        expect(fn_hasMsg(res2, 'footprint_spacing')).toBe(true);
    });

    it('bad expression syntax reports the parse error', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.trigger.when = '${target.cls ==}';
        }));
        expect(fn_hasMsg(res, 'bad expression')).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  Trigger extensions                                                  *
 * ------------------------------------------------------------------ */

describe('P4B-01 — trigger when/once_per', () => {
    it("once_per 'target' needs a target-bearing event", () => {
        const res = fn_scan(fn_op((d) => {
            d.events['x.ready'] = {};
            d.missions.searcher.sector_scan.trigger = { event: 'x.ready', once_per: 'target' };
        }));
        expect(fn_paths(res)).toContain('missions.searcher.sector_scan.trigger.once_per');
    });

    it('when/once_per need an event trigger', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.trigger = { event: 'manual', when: '${self.bat > 10}' };
        }));
        expect(fn_paths(res)).toContain('missions.searcher.sector_scan.trigger.when');
    });
});

/* ------------------------------------------------------------------ *
 *  Template shape                                                      *
 * ------------------------------------------------------------------ */

describe('P4B-01 — template shape rules', () => {
    it('gen and steps are mutually exclusive', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.steps = [{ id: 'w', nav: 'wp', pos: [30.04, 31.04, 40] }];
        }));
        expect(fn_paths(res)).toContain('missions.searcher.sector_scan.steps');
    });

    it('a mission with neither steps nor gen fails', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.empty = { trigger: 'manual', end: 'hold' };
        }));
        expect(fn_paths(res)).toContain('missions.searcher.empty.steps');
    });

    it('an unknown generator name is rejected', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.gen.type = 'spiral';
        }));
        expect(fn_paths(res)).toContain('missions.searcher.sector_scan.gen.type');
        expect(fn_hasMsg(res, "unknown generator 'spiral'")).toBe(true);
    });

    it('sector_split/footprint_spacing cannot be a mission body', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.gen = { type: 'sector_split', params: { region: '${op.area}', k: 3, method: 'strips' } };
        }));
        expect(fn_hasMsg(res, 'produces no route')).toBe(true);
    });

    it('missing required gen params are reported', () => {
        const res = fn_scan(fn_op((d) => {
            delete d.missions.searcher.sector_scan.gen.params.area;
        }));
        expect(fn_paths(res)).toContain('missions.searcher.sector_scan.gen.params.area');
    });

    it('literal gen params are shape-checked', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.gen.params.spacing = 'wide';
        }));
        expect(fn_paths(res)).toContain('missions.searcher.sector_scan.gen.params.spacing');
    });

    it('template-only fields on a non-template mission error', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.survey.precheck = ['${self.bat > 10}'];
        }));
        expect(fn_paths(res)).toContain('missions.searcher.survey.precheck');
    });

    it('sensor missions carry no geometry fields', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.watch = {
                trigger: { event: 'detect.phone' },
                gen: { type: 'orbit', params: { center: '${target.pos}', r: 100, turns: 4, alt: 40 } },
                steps: [{ id: 's', do: 'camera.capture' }],
                end: 'hold',
            };
        }));
        expect(fn_hasMsg(res, 'generate no geometry')).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  Approvals (P4B-09)                                                  *
 * ------------------------------------------------------------------ */

describe('P4B-01 — approval rules', () => {
    it("an approval-gated action must anchor on a hold item", () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.survey.steps[1].actions = [
                { on: 'reached', do: 'camera.capture', approval: 'operator' },
            ];
        }));
        expect(fn_hasMsg(res, 'hold item')).toBe(true);
    });

    it('a gated action on a timed loiter is fine', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.survey.steps[1] = {
                id: 'w', nav: 'loiter', pos: [30.045, 31.045, 45], time: 30,
                actions: [{ on: 'reached', do: 'camera.capture', approval: 'operator' }],
            };
        }));
        expect(res.errors).toEqual([]);
    });

    it('a gated template action needs a generator that emits a hold', () => {
        const res = fn_scan(fn_op((d) => {
            d.missions.searcher.sector_scan.each_point.actions[0].approval = 'operator';
        }));
        expect(fn_hasMsg(res, 'anchored on a hold item')).toBe(true);
    });

    it("deliver's hover_s must cover approval_timeout_s", () => {
        const res = fn_scan(fn_op((d) => {
            d.params.approval_timeout_s = 120;
            d.roles.amb = { count: 1, vehicle: 'copter', requires: ['payload'] };
            d.missions.amb = {
                drop: {
                    trigger: { event: 'detect.phone', once_per: 'target' },
                    gen: {
                        type: 'deliver',
                        params: { to: '${target.pos}', transit_alt: 60, drop_alt: 8, hover_s: 30 },
                    },
                    each_point: { actions: [{ on: 'reached', do: 'payload.release', approval: 'operator' }] },
                    approval: 'operator',
                    end: 'hold',
                },
            };
        }));
        expect(fn_paths(res)).toContain('missions.amb.drop.gen.params.hover_s');
    });

    it('a ground-start auto_launch role cannot auto-approve its templates', () => {
        const res = fn_scan(fn_op((d) => {
            d.roles.amb = { count: 1, vehicle: 'copter', requires: ['payload'], start: 'ground', auto_launch: true };
            d.missions.amb = {
                drop: {
                    trigger: { event: 'detect.phone' },
                    gen: { type: 'deliver', params: { to: '${target.pos}', transit_alt: 60, drop_alt: 8, hover_s: 150 } },
                    approval: 'auto',
                    end: 'hold',
                },
            };
        }));
        expect(fn_paths(res)).toContain('missions.amb.drop.approval');
        expect(fn_hasMsg(res, 'launch approval')).toBe(true);
    });

    it('a ground-start auto_launch role cannot use auto_with_veto for its launch', () => {
        const res = fn_scan(fn_op((d) => {
            d.roles.amb = { count: 1, vehicle: 'copter', requires: ['payload'], start: 'ground', auto_launch: true };
            d.missions.amb = {
                drop: {
                    trigger: { event: 'detect.phone' },
                    gen: { type: 'deliver', params: { to: '${target.pos}', transit_alt: 60, drop_alt: 8, hover_s: 150 } },
                    approval: { auto_with_veto: 20 },
                    end: 'hold',
                },
            };
        }));
        expect(fn_paths(res)).toContain('missions.amb.drop.approval');
        expect(fn_hasMsg(res, 'launch approval')).toBe(true);
    });

    it('auto_launch without a ground start is an error', () => {
        const res = fn_scan(fn_op((d) => {
            d.roles.searcher.auto_launch = true;
        }));
        expect(fn_paths(res)).toContain('roles.searcher.auto_launch');
    });
});

/* ------------------------------------------------------------------ *
 *  Roles / layers / area / confirm / events                            *
 * ------------------------------------------------------------------ */

describe('P4B-01 — roles, layers, area, confirm, serves', () => {
    it('a static role cannot carry flight fields', () => {
        const res = fn_scan(fn_op((d) => {
            d.roles.mast = { count: 1, vehicle: 'static', layer: 2 };
        }));
        expect(fn_paths(res)).toContain('roles.mast.layer');
    });

    it('a template on a static role errors', () => {
        const res = fn_scan(fn_op((d) => {
            d.roles.searcher.vehicle = 'static';
            delete d.roles.searcher.layer;
            delete d.roles.searcher.requires;
        }));
        expect(fn_hasMsg(res, 'static')).toBe(true);
    });

    it('role layer must be inside alt_layers and unique', () => {
        const res = fn_scan(fn_op((d) => {
            d.roles.searcher.layer = 9;   // count is 8
        }));
        expect(fn_paths(res)).toContain('roles.searcher.layer');
        const res2 = fn_scan(fn_op((d) => {
            d.roles.spot = { count: 1, vehicle: 'copter', layer: 1 };   // searcher has 1
        }));
        expect(fn_hasMsg(res2, 'already claimed')).toBe(true);
    });

    it('alt_layers.step must clear min_vsep_m', () => {
        const res = fn_scan(fn_op((d) => {
            d.params.min_vsep_m = 10;
        }));
        expect(fn_paths(res)).toContain('alt_layers.step');
    });

    it('area must be a convex polygon', () => {
        // bow-tie: non-convex self-intersecting quad
        const res = fn_scan(fn_op((d) => {
            d.area = [[30.04, 31.04], [30.052, 31.052], [30.04, 31.052], [30.052, 31.04]];
        }));
        expect(fn_hasMsg(res, 'convex')).toBe(true);
    });

    it('confirm classes must be declared target classes', () => {
        const res = fn_scan(fn_op((d) => {
            d.confirm = { person: { policy: 'auto' } };   // only 'phone' is a target
        }));
        expect(fn_paths(res)).toContain('confirm.person');
    });

    it('k_sources_within needs k and d_m', () => {
        const res = fn_scan(fn_op((d) => {
            d.confirm = { phone: { policy: 'k_sources_within', k: 2 } };
        }));
        expect(fn_paths(res)).toContain('confirm.phone.d_m');
    });

    it("serves needs tid:'string' in the payload and a declared class", () => {
        const res = fn_scan(fn_op((d) => {
            d.events['payload.dropped'] = { serves: 'phone', payload: { x: 'number' } };
        }));
        expect(fn_paths(res)).toContain('events.payload.dropped.payload.tid');
        const res2 = fn_scan(fn_op((d) => {
            d.events['payload.dropped'] = { serves: 'person', payload: { tid: 'string' } };
        }));
        expect(fn_paths(res2)).toContain('events.payload.dropped.serves');
    });
});

/* ------------------------------------------------------------------ *
 *  Compile details                                                     *
 * ------------------------------------------------------------------ */

describe('P4B-01 — compile details', () => {
    it('approval defaults to operator for payload.* actions', () => {
        const res = compileOperation(fn_op((d) => {
            delete d.roles.searcher.layer;
            d.roles.searcher.requires = ['camera', 'payload'];
            d.missions.searcher.sector_scan.each_point.actions = [
                { on: 'reached', do: 'payload.release' },
            ];
            delete d.missions.searcher.sector_scan.approval;
            delete d.missions.searcher.sector_scan.allocate;
            d.missions.searcher.sector_scan.gen = {
                type: 'deliver',
                params: { to: '${target.pos}', transit_alt: 60, drop_alt: 8, hover_s: 150 },
            };
        }), BINDING);
        expect(res.errors).toEqual([]);
        const tpl = ((res.package as Package).templates as Record<string, any>).sector_scan;
        expect(tpl.approval).toBe('operator');
    });

    it('a template on a static binding is a compile error', () => {
        const res = compileOperation(fn_op((d) => {
            d.roles.searcher.vehicle = 'any';
        }), { role: 'searcher', vehicle: 'static' });
        expect(res.ok).toBe(false);
        expect(fn_hasMsg({ ok: false, errors: res.errors, warnings: [] }, 'static unit cannot fly')).toBe(true);
    });

    it('the package hash covers template metadata', () => {
        const a = compileOperation(fn_op(), BINDING).package as Package;
        const b = compileOperation(fn_op((d) => {
            d.missions.searcher.sector_scan.gen.params.spacing = 5;
        }), BINDING).package as Package;
        expect(a.hash).not.toBe(b.hash);
    });
});

describe('MP-0499 — on_busy on a template mission', () => {
    it('drop/replace ship into the package template; queue and absent do not', () => {
        for (const v of ['drop', 'replace']) {
            const res = compileOperation(fn_op((d) => {
                d.missions.searcher.sector_scan.on_busy = v;
            }), BINDING);
            expect(res.errors).toEqual([]);
            const tpl = ((res.package as Package).templates as Record<string, any>).sector_scan;
            expect(tpl.on_busy).toBe(v);
        }
        for (const extra of [{}, { on_busy: 'queue' }]) {
            const res = compileOperation(fn_op((d) => {
                for (const [k, val] of Object.entries(extra)) {
                    d.missions.searcher.sector_scan[k] = val;
                }
            }), BINDING);
            expect(res.errors).toEqual([]);
            const tpl = ((res.package as Package).templates as Record<string, any>).sector_scan;
            expect(tpl.on_busy).toBeUndefined();
        }
    });
});

describe('MP-0522 — op.params.surfaces transport', () => {
    const LAND = [[30.04, 31.04], [30.04, 31.041], [30.041, 31.041], [30.041, 31.04]];

    it('validates a named polygon surface on a template op without the no-template warning', () => {
        const res = fn_scan(fn_op((d) => {
            d.params.surfaces = { island_land: LAND };
        }));
        expect(res.errors).toEqual([]);
        expect(res.warnings.filter((w) => w.path === 'params.surfaces')).toEqual([]);
    });

    it('carries the named polygon surface unchanged into the package params', () => {
        const res = compileOperation(fn_op((d) => {
            d.params.surfaces = { island_land: LAND };
        }), BINDING);
        expect(res.errors).toEqual([]);
        const pkg = res.package as Package;
        expect(pkg.schema).toBe('de.package/2.3');
        expect(pkg.params?.surfaces).toEqual({ island_land: LAND });
    });
});
