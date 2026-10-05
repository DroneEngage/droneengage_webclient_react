/**
 * TASK-P6-04 — template library tests.
 *
 *   de.template/1 validation — header, params, body placeholders,
 *   the implicit 'role' binding.
 *   substitution — defaults, typed values, min/max/enum, missing
 *   required params, unbound placeholders.
 *   insertion — fresh op, existing role, id clashes, event merge,
 *   op.start demotion, template meta traceability, verifier gating,
 *   one commit = one undo step.
 *   built-ins — every shipped *.template.json inserts with defaults,
 *   validates clean, produces zero verify errors and compiles.
 *   round-trip — a saved template doc (JSON serialize → parse) inserts
 *   identically.
 */

import {
    fn_validateTemplate, fn_substituteTemplate,
    fn_leafFields, fn_getPath, fn_makeTemplateDoc,
} from '../library/template';
import type { DeTemplate } from '../library/templateTypes';
import {
    fn_insertMissionTemplate, fn_newOperationFromTemplate,
    fn_templateFits, fn_freeId,
} from '../library/library';
import { fn_builtinTemplates } from '../library/builtins';
import { validateOperation } from '../validate';
import { fn_verifyOperation } from '../verify/index';
import { compileOperation } from '../compile';
import { ClssOpStore } from '../workspace/opStore';
import type { Mission, Operation } from '../types';

// jest injects describe/test/expect at runtime; no @types/jest (tsconfig
// "types": [] — see opStore.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    toHaveLength(expected: number): void;
    toContain(expected: unknown): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toBeNull(): void;
    not: {
        toBe(expected: unknown): void;
        toBeNull(): void;
        toBeUndefined(): void;
        toBeDefined(): void;
        toEqual(expected: unknown): void;
        toContain(expected: unknown): void;
    };
};
/* eslint-enable no-unused-vars */

const SIMPLE_MISSION_TEMPLATE: DeTemplate = {
    fileType: 'de_template',
    schema: 'de.template/1',
    kind: 'mission',
    id: 'survey_mission',
    title: 'Survey mission',
    role: 'scout',
    vehicle: 'copter',
    needs: ['camera'],
    params: {
        alt_m: { type: 'number', default: 50, min: 10, max: 300 },
        note: { type: 'string', label: 'Free note' },
        grid: { type: 'poly', default: [[30.1, 31.1], [30.1, 31.2], [30.2, 31.2]] },
    },
    events: {
        'target.found': { target: 'car', payload: { pos: 'geo' } },
        'already.here': {},
    },
    body: {
        trigger: 'manual',
        steps: [
            { id: 'takeoff', nav: 'takeoff', alt: '{{alt_m}}' },
            {
                id: 'sweep', pattern: 'survey',
                area: '{{grid}}', alt: '{{alt_m}}',
                footprint: { hfov_deg: 62.2, side_overlap: 0.3 },
            },
            { id: 'tag', nav: 'wp', pos: [30.15, 31.15, 50], note: '{{note}}' },
        ],
        end: 'rtl',
        end_backstop: { timeout: 120, then: 'rtl' },
    },
};

const OP_BASE: Operation = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'base_op',
    roles: { scout: { count: 1, vehicle: 'copter', requires: ['camera'] } },
    events: { 'already.here': {} },
    missions: {
        scout: {
            survey_mission: {
                trigger: 'op.start',
                steps: [{ id: 't', nav: 'takeoff', alt: 30 }],
                end: 'hold',
            },
        },
    },
} as unknown as Operation;

describe('fn_validateTemplate', () => {
    test('accepts a good mission template', () => {
        const v = fn_validateTemplate(SIMPLE_MISSION_TEMPLATE);
        expect(v.ok).toBe(true);
        expect(v.errors).toHaveLength(0);
        expect(v.template).toBeDefined();
    });

    test('rejects missing header fields', () => {
        const v = fn_validateTemplate({ fileType: 'de_template' });
        expect(v.ok).toBe(false);
        expect(v.errors.length).toBeGreaterThan(3);
    });

    test('rejects embedded (non-whole-value) placeholders', () => {
        const bad = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        const steps = bad.body as { steps: { id: string }[] };
        steps.steps[0].id = 'step_{{alt_m}}';
        const v = fn_validateTemplate(bad);
        expect(v.ok).toBe(false);
        expect(v.errors.some((e) => e.message.indexOf('whole-value') >= 0)).toBe(true);
    });

    test('rejects undeclared placeholders', () => {
        const bad = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        delete (bad.params as Record<string, unknown>).note;
        const v = fn_validateTemplate(bad);
        expect(v.ok).toBe(false);
        expect(v.errors.some((e) => e.message.indexOf("'{{note}}'") >= 0)).toBe(true);
    });

    test('implicit role param cannot be declared on a mission template', () => {
        const bad = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        bad.params = { ...(bad.params as object), role: { type: 'string' } };
        const v = fn_validateTemplate(bad);
        expect(v.ok).toBe(false);
        expect(v.errors.some((e) => e.path === 'params.role')).toBe(true);
    });

    test('warns on unused declared params', () => {
        const doc = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        doc.params = { ...(doc.params as object), unused: { type: 'number', default: 1 } };
        const v = fn_validateTemplate(doc);
        expect(v.ok).toBe(true);
        expect(v.warnings.some((w) => w.path === 'params.unused')).toBe(true);
    });
});

describe('fn_substituteTemplate', () => {
    test('defaults fill every param; types preserved', () => {
        const r = fn_substituteTemplate(SIMPLE_MISSION_TEMPLATE, { note: 'x' });
        expect(r.errors).toHaveLength(0);
        const steps = (r.body as { steps: Record<string, unknown>[] }).steps;
        expect(steps[0].alt).toBe(50);                    // number, not '50'
        expect(steps[1].area).toEqual([[30.1, 31.1], [30.1, 31.2], [30.2, 31.2]]);
    });

    test('min/max enforced', () => {
        const r = fn_substituteTemplate(SIMPLE_MISSION_TEMPLATE, { alt_m: 9999, note: 'x' });
        expect(r.errors.length).toBe(1);
        expect(r.errors[0].path).toBe('params.alt_m');
    });

    test('missing required param is an error', () => {
        const r = fn_substituteTemplate(SIMPLE_MISSION_TEMPLATE, { alt_m: 60 });
        expect(r.errors.some((e) => e.path === 'params.note')).toBe(true);
    });

    // eslint-disable-next-line no-template-curly-in-string -- title describes the literal under test
    test('whole-value only: runtime ${...} untouched', () => {
        const tpl = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        (tpl.body as { steps: Record<string, unknown>[] }).steps.push({
            // eslint-disable-next-line no-template-curly-in-string -- intentional literal
            id: 'n', nav: 'wp', pos: '${target.pos}',
        });
        const r = fn_substituteTemplate(tpl, { note: 'ok' });
        const steps = (r.body as { steps: Record<string, unknown>[] }).steps;
        // eslint-disable-next-line no-template-curly-in-string -- intentional literal
        expect(steps[steps.length - 1].pos).toBe('${target.pos}');
    });

    test('implicit bindings fill {{role}}', () => {
        const tpl = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        (tpl.body as { steps: Record<string, unknown>[] }).steps.push({
            id: 'm', do: 'mission.set', with: { m: '{{role}}' },
        });
        const r = fn_substituteTemplate(tpl, { note: 'ok' }, { role: 'pilot' });
        expect(r.errors).toHaveLength(0);
        const steps = (r.body as { steps: { with?: { m: string } }[] }).steps;
        expect(steps[steps.length - 1].with!.m).toBe('pilot');
    });
});

describe('fn_insertMissionTemplate', () => {
    test('inserts into a fresh op (null → template role created)', () => {
        const r = fn_insertMissionTemplate(null, SIMPLE_MISSION_TEMPLATE, { note: 'x' });
        expect(r.errors).toEqual([]);
        expect(r.ok).toBe(true);
        const op = r.op!;
        expect(op.roles!.scout).toBeDefined();
        expect(op.roles!.scout.requires).toEqual(['camera']);
        expect(op.missions!.scout.survey_mission).toBeDefined();
        expect((op.missions!.scout.survey_mission.meta as { template_id: string }).template_id)
            .toBe('survey_mission');
        expect(op.events!['target.found']).toBeDefined();
        expect(op.events!['already.here']).toEqual({});
        expect(validateOperation(op).ok).toBe(true);
    });

    test('id clash gets _2 suffix; source op untouched', () => {
        const r = fn_insertMissionTemplate(OP_BASE, SIMPLE_MISSION_TEMPLATE, { note: 'x' });
        expect(r.ok).toBe(true);
        expect(r.mission).toBe('survey_mission_2');
        expect(r.op!.missions!.scout.survey_mission_2).toBeDefined();
        // original untouched (the insert clones, never mutates)
        expect(OP_BASE.missions!.scout.survey_mission.end).toBe('hold');
        expect((OP_BASE.missions!.scout as Record<string, unknown>).survey_mission_2).toBeUndefined();
    });

    test('existing event declarations win over the template\'s', () => {
        const op = JSON.parse(JSON.stringify(OP_BASE)) as Operation;
        op.events!['target.found'] = { payload: { conf: 'number' } };
        const r = fn_insertMissionTemplate(op, SIMPLE_MISSION_TEMPLATE, { note: 'x' });
        expect(r.ok).toBe(true);
        expect(r.op!.events!['target.found']).toEqual({ payload: { conf: 'number' } });
    });

    test('op.start insert demotes the role\'s other op.start missions', () => {
        const tpl = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        (tpl.body as { trigger: string }).trigger = 'op.start';
        const r = fn_insertMissionTemplate(OP_BASE, tpl, { note: 'x' });
        expect(r.ok).toBe(true);
        expect(r.op!.missions!.scout.survey_mission_2.trigger).toBe('op.start');
        expect(r.op!.missions!.scout.survey_mission.trigger).toBe('manual');
    });

    test('{{role}} resolves to the target role', () => {
        const tpl = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        tpl.events = { ...(tpl.events as object), 'peer.ready': { persist: 'run', payload: {} } };
        (tpl.body as { steps: Record<string, unknown>[] }).steps.push({
            id: 'wait_peer',
            gate: { all_of: [{ event: 'peer.ready', from: '{{role}}', n: 'all' }] },
            timeout: 60, on_timeout: 'continue',
        });
        const r = fn_insertMissionTemplate(OP_BASE, tpl, { note: 'x' });
        expect(r.errors).toEqual([]);
        expect(r.ok).toBe(true);
        const steps = r.op!.missions!.scout.survey_mission_2.steps as {
            gate?: { all_of?: { from?: string }[] };
        }[];
        expect(steps[steps.length - 1].gate!.all_of![0].from).toBe('scout');
    });

    test('a validator error blocks the insert (bad field)', () => {
        const tpl = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        (tpl.body as Record<string, unknown>).end = 'bogus_end';
        const r = fn_insertMissionTemplate(null, tpl, { note: 'x' });
        expect(r.ok).toBe(false);
        expect(r.errors.length).toBeGreaterThan(0);
    });

    test('a verifier error blocks the insert', () => {
        // a mission emitting an event the op never declares trips the
        // verifier's undeclared-event rule — the template's own `events`
        // declaration is what normally keeps this legal.
        const tpl = JSON.parse(JSON.stringify(SIMPLE_MISSION_TEMPLATE)) as DeTemplate;
        tpl.events = {};
        (tpl.body as { steps: Record<string, unknown>[] }).steps.push(
            { id: 'e', emit: 'ghost.event' });
        const r = fn_insertMissionTemplate(null, tpl, { note: 'x' });
        expect(r.ok).toBe(false);
        expect(r.errors.length).toBeGreaterThan(0);
    });

    test('one commit is one undo step', () => {
        const store = new ClssOpStore();
        store.fn_dispatch({ type: 'newFromTemplate', name: 'x' });
        const r = fn_insertMissionTemplate(
            store.fn_getSnapshot().op, SIMPLE_MISSION_TEMPLATE, { note: 'x' });
        expect(r.ok).toBe(true);
        store.fn_dispatch({ type: 'commit', op: r.op! });
        expect(store.fn_getSnapshot().op!.missions!.scout.survey_mission).toBeDefined();
        store.fn_dispatch({ type: 'undo' });
        const op = store.fn_getSnapshot().op!;
        expect(op.missions === undefined
            || (op.missions as Record<string, unknown>).scout === undefined).toBe(true);
    });
});

describe('fn_newOperationFromTemplate', () => {
    const OP_TEMPLATE: DeTemplate = {
        fileType: 'de_template',
        schema: 'de.template/1',
        kind: 'operation',
        id: 'mini_op',
        title: 'Mini op',
        params: { launch_bat: { type: 'number', default: 50, min: 1, max: 100 } },
        body: {
            op: 'mini_op',
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: {
                solo: {
                    main: {
                        trigger: 'op.start',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                            { id: 'r', nav: 'rtl' },
                        ],
                        end: 'rtl',
                    },
                },
            },
            params: { launch_min_bat: '{{launch_bat}}' },
        },
    };

    test('produces a ready op with defaults', () => {
        const r = fn_newOperationFromTemplate(OP_TEMPLATE);
        expect(r.errors).toEqual([]);
        expect(r.ok).toBe(true);
        expect(r.op!.op).toBe('mini_op');
        expect(r.op!.params!.launch_min_bat).toBe(50);
        expect(validateOperation(r.op!).ok).toBe(true);
    });

    test('param overrides flow through', () => {
        const r = fn_newOperationFromTemplate(OP_TEMPLATE, { launch_bat: 90 });
        expect(r.op!.params!.launch_min_bat).toBe(90);
    });
});

describe('fn_templateFits', () => {
    test('existing role with capabilities passes', () => {
        const fit = fn_templateFits(SIMPLE_MISSION_TEMPLATE, {
            vehicle: 'copter', caps: ['camera', 'sdr'],
        });
        expect(fit.fit).toBe(true);
    });

    test('missing need reports missing_caps', () => {
        const fit = fn_templateFits(SIMPLE_MISSION_TEMPLATE, {
            vehicle: 'copter', caps: [],
        });
        expect(fit.fit).toBe(false);
        expect(fit.reasons[0].code).toBe('missing_caps');
    });

    test('vehicle mismatch reports vehicle_mismatch', () => {
        const fit = fn_templateFits(SIMPLE_MISSION_TEMPLATE, {
            vehicle: 'plane', caps: ['camera'],
        });
        expect(fit.fit).toBe(false);
        expect(fit.reasons.some((r) => r.code === 'vehicle_mismatch')).toBe(true);
    });

    test('operation templates always fit', () => {
        const op_tpl = { ...SIMPLE_MISSION_TEMPLATE, kind: 'operation' as const };
        expect(fn_templateFits(op_tpl).fit).toBe(true);
    });
});

describe('fn_freeId', () => {
    test('first free name wins, then _2, _3', () => {
        expect(fn_freeId(new Set(), 'a')).toBe('a');
        expect(fn_freeId(new Set(['a']), 'a')).toBe('a_2');
        expect(fn_freeId(new Set(['a', 'a_2']), 'a')).toBe('a_3');
    });
});

describe('save-as-template helpers', () => {
    test('fn_leafFields finds scalar leaves', () => {
        const mission = {
            trigger: 'manual',
            steps: [{ id: 't', nav: 'takeoff', alt: 50 }],
            end: 'rtl',
        };
        const leaves = fn_leafFields(mission);
        const altLeaf = leaves.find((l) => l.path === 'steps[0].alt');
        expect(altLeaf).toBeDefined();
        expect(altLeaf!.value).toBe(50);
        expect(altLeaf!.type).toBe('number');
        // ids/trigger are never offered as params
        expect(leaves.some((l) => l.path === 'steps[0].id')).toBe(false);
        expect(leaves.some((l) => l.path === 'trigger')).toBe(false);
    });

    test('fn_getPath walks dot+index paths', () => {
        const m = { steps: [{ alt: 50 }] };
        expect(fn_getPath(m, 'steps[0].alt')).toBe(50);
        expect(fn_getPath(m, 'steps[9].alt')).toBeUndefined();
    });

    test('fn_makeTemplateDoc builds a re-insertable doc (JSON round-trip)', () => {
        const mission: Mission = {
            trigger: 'manual',
            steps: [{ id: 't', nav: 'takeoff', alt: 50 }],
            end: 'rtl',
        } as unknown as Mission;
        const made = fn_makeTemplateDoc(mission, {
            kind: 'mission', id: 'my_takeoff', title: 'Take off', role: 'scout',
            params: { 'steps[0].alt': 'alt_m' },
        });
        expect(made.errors).toEqual([]);
        expect(made.doc).toBeDefined();
        expect(made.doc!.params!.alt_m.type).toBe('number');
        expect(made.doc!.params!.alt_m.default).toBe(50);
        // the doc round-trips through JSON like a stored user template
        const reloaded = fn_validateTemplate(
            JSON.parse(JSON.stringify(made.doc))).template!;
        const r = fn_insertMissionTemplate(null, reloaded);
        expect(r.errors).toEqual([]);
        expect(r.ok).toBe(true);
        expect((r.op!.missions!.scout.my_takeoff.steps![0] as { alt?: number }).alt).toBe(50);
    });
});

describe('built-in templates — golden', () => {
    const builtins = fn_builtinTemplates();
    test('all 14 shipped docs validate clean', () => {
        expect(builtins.length).toBe(14);
        for (const b of builtins) {
            expect(b.errors).toEqual([]);
        }
    });

    // one test per built-in — split by kind so no expect sits under a
    // conditional (jest/no-conditional-expect)
    for (const b of builtins.filter((e) => e.tpl.kind === 'mission')) {
        test(`${b.tpl.id} inserts with defaults, validates, verifies, compiles`, () => {
            const r = fn_insertMissionTemplate(null, b.tpl);
            expect(r.errors).toEqual([]);
            expect(r.ok).toBe(true);
            expect(validateOperation(r.op!).ok).toBe(true);
            const findings = fn_verifyOperation(r.op!);
            expect(findings.filter((f) => f.sev === 'error')).toEqual([]);
            const c_vehicle = (b.tpl.vehicle === undefined || b.tpl.vehicle === 'any')
                ? 'copter' : b.tpl.vehicle;
            const c = compileOperation(r.op!, { role: r.role!, vehicle: c_vehicle });
            expect(c.errors).toEqual([]);
            expect(c.ok).toBe(true);
        });
    }
    for (const b of builtins.filter((e) => e.tpl.kind === 'operation')) {
        test(`${b.tpl.id} expands with defaults, validates, verifies, compiles`, () => {
            const r = fn_newOperationFromTemplate(b.tpl);
            expect(r.errors).toEqual([]);
            expect(r.ok).toBe(true);
            expect(validateOperation(r.op!).ok).toBe(true);
            const findings = fn_verifyOperation(r.op!);
            expect(findings.filter((f) => f.sev === 'error')).toEqual([]);
            for (const roleId of Object.keys(r.op!.roles ?? {})) {
                const c_vehicle = r.op!.roles![roleId].vehicle ?? 'copter';
                const c = compileOperation(r.op!, {
                    role: roleId,
                    vehicle: c_vehicle === 'any' ? 'copter' : c_vehicle,
                });
                expect(c.errors).toEqual([]);
                expect(c.ok).toBe(true);
            }
        });
    }
});
