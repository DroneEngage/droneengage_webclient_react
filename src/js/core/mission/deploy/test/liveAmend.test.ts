/**
 * MP-0493 — liveAmend.test.ts
 *
 * fn_liveAmend: the LIVE-OPERATIONS.md safe-subset classifier plus the
 * amended role-package builder. Covers the task acceptance: a pending
 * survey-polygon change is safe and yields one package per bound unit
 * with the held package hash as base; every refused class of the
 * safe-subset table gives safe=false with path + rule; a change to the
 * mission a unit flies now is refused for that unit; an edit with no
 * hash change gives no amend packages.
 */
import { fn_liveAmend } from '../liveAmend';
import type { LiveAmendUnitState } from '../deployTypes';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    toBeGreaterThan(expected: number): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void; toContain(e: unknown): void };
};
/* eslint-enable no-unused-vars */

/* eslint-disable @typescript-eslint/no-explicit-any */

const T = { id: 't', nav: 'takeoff', alt: 30 };
const W = { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] };
const R = { id: 'r', nav: 'rtl' };
const SURVEY_AREA = [[30, 31], [30.002, 31], [30.002, 31.002], [30, 31.002]];

function mkSurveyMission(area: number[][] = SURVEY_AREA): any {
    return {
        trigger: 'manual', end: 'hold',
        steps: [
            T,
            { id: 'sv', pattern: 'survey', area, spacing: 40, alt: 50, overshoot: 10 },
            R,
        ],
    };
}

function mkNavMission(): any {
    return { trigger: 'manual', end: 'hold', steps: [T, W, R] };
}

/** two copter roles; scout flies 'main' now and holds 'survey' pending. */
function mkOp(): any {
    return {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'live_test',
        roles: {
            lead: { count: 1, vehicle: 'copter' },
            scout: { count: 2, vehicle: 'copter' },
        },
        events: {},
        missions: {
            lead: { main: { trigger: 'op.start', end: 'hold', steps: [T, W, R] } },
            scout: {
                main: mkNavMission(),
                survey: mkSurveyMission(),
            },
        },
    };
}

function mkUnit(party: string, role: string, over: Partial<LiveAmendUnitState> = {}): LiveAmendUnitState {
    return {
        party, role, vehicle_class: 'copter',
        active_mission: 'main', pause_stack: [],
        pkg_hash: `sha256:base-${party}`,
        ...over,
    };
}

const UNITS: LiveAmendUnitState[] = [
    mkUnit('L1', 'lead'),
    mkUnit('U1', 'scout'),
    mkUnit('U2', 'scout'),
];

function run(bound: any, edited: any, units: LiveAmendUnitState[] = UNITS) {
    return fn_liveAmend({ bound_op: bound, edited_op: edited, units });
}

describe('fn_liveAmend - safe change', () => {
    it('a survey polygon change on a pending mission is safe and packages every bound unit', () => {
        const bound = mkOp();
        const edited = mkOp();
        edited.missions.scout.survey = mkSurveyMission(
            [[30, 31], [30.004, 31], [30.004, 31.004], [30, 31.004]]);

        const r = run(bound, edited);
        expect(r.safe).toBe(true);
        expect(r.reasons).toEqual([]);
        expect(r.op_hash).not.toBe('');
        // one amended package per bound unit — U1 and U2 share the role package
        expect(r.packages).toHaveLength(3);
        const u1 = r.packages.find((p) => p.party === 'U1');
        const u2 = r.packages.find((p) => p.party === 'U2');
        const l1 = r.packages.find((p) => p.party === 'L1');
        expect(u1).toBeDefined();
        expect(u2).toBeDefined();
        expect(l1).toBeDefined();
        if (u1 === undefined || u2 === undefined) return;
        expect(u1.pkg).toBe(u2.pkg);
        expect(u1.hash).toBe(u2.hash);
        expect(u1.hash.indexOf('sha256:')).toBe(0);
        // base hash = the package hash the unit holds
        expect(u1.base_hash).toBe('sha256:base-U1');
        expect(u2.base_hash).toBe('sha256:base-U2');
        // the amended package carries the NEW run hash
        const pkg = JSON.parse(u1.pkg);
        expect(pkg.op_hash).toBe(r.op_hash);
        expect(pkg.role).toBe('scout');
    });

    it('a pending mission end-state change is safe', () => {
        const bound = mkOp();
        const edited = mkOp();
        edited.missions.scout.survey.end = 'rtl';
        edited.missions.scout.survey.end_backstop = { timeout: 60, then: 'land' };
        const r = run(bound, edited);
        expect(r.safe).toBe(true);
        expect(r.packages.length).toBeGreaterThan(0);
    });

    it('the display name change is safe', () => {
        const bound = mkOp();
        const edited = mkOp();
        edited.op = 'live_test_renamed';
        const r = run(bound, edited);
        expect(r.safe).toBe(true);
        expect(r.packages.length).toBeGreaterThan(0);
    });
});

describe('fn_liveAmend - refused classes', () => {
    const cases: { name: string; mutate: (op: any) => void; path: string; rule: string }[] = [
        {
            name: 'role fields (count)', mutate: (op) => { op.roles.scout.count = 3; },
            path: 'roles', rule: 'role-fields',
        },
        {
            name: 'role requires', mutate: (op) => { op.roles.scout.requires = ['camera']; },
            path: 'roles', rule: 'role-fields',
        },
        {
            name: 'role vehicle type', mutate: (op) => { op.roles.scout.vehicle = 'plane'; },
            path: 'roles', rule: 'role-fields',
        },
        {
            name: 'role start/launch fields', mutate: (op) => { op.roles.scout.start = 'ground'; op.roles.scout.auto_launch = true; },
            path: 'roles', rule: 'role-fields',
        },
        {
            name: 'mission added', mutate: (op) => { op.missions.scout.extra = mkNavMission(); },
            path: 'missions.scout.extra', rule: 'mission-set-change',
        },
        {
            name: 'mission removed', mutate: (op) => { delete op.missions.scout.survey; },
            path: 'missions.scout.survey', rule: 'mission-set-change',
        },
        {
            name: 'mission renamed', mutate: (op) => {
                op.missions.scout.renamed = op.missions.scout.survey;
                delete op.missions.scout.survey;
            },
            path: 'missions.scout', rule: 'mission-set-change',
        },
        {
            name: 'mission trigger', mutate: (op) => { op.missions.scout.survey.trigger = 'op.complete'; },
            path: 'missions.scout.survey.trigger', rule: 'mission-trigger',
        },
        {
            name: 'mission once_per', mutate: (op) => {
                op.missions.scout.survey.trigger = { event: 'drop.ready', once_per: 'target' };
            },
            path: 'missions.scout.survey.trigger', rule: 'mission-trigger',
        },
        {
            name: 'mission priority', mutate: (op) => { op.missions.scout.survey.priority = 5; },
            path: 'missions.scout.survey.priority', rule: 'mission-priority',
        },
        {
            name: 'mission allocate (template machinery)', mutate: (op) => {
                op.missions.scout.survey.allocate = { policy: 'partition', split: 'strips', region: 'op.area', max_n: 2, bid_window_s: 30 };
            },
            path: 'missions.scout.survey.allocate', rule: 'template-fields',
        },
        {
            name: 'op area', mutate: (op) => { op.area = [[30, 31], [30.01, 31], [30.01, 31.01]]; },
            path: 'area', rule: 'runtime-metadata',
        },
        {
            name: 'op params', mutate: (op) => { op.params = { speed: 5 }; },
            path: 'params', rule: 'runtime-metadata',
        },
        {
            name: 'op alt_layers', mutate: (op) => { op.alt_layers = { base: 50, step: 10, count: 3 }; },
            path: 'alt_layers', rule: 'runtime-metadata',
        },
        {
            name: 'op confirm', mutate: (op) => { op.confirm = { person: { min_conf: 0.6 } }; },
            path: 'confirm', rule: 'confirm-policies',
        },
        {
            name: 'events map', mutate: (op) => { op.events['drop.ready'] = { ttl_s: 60 }; },
            path: 'events', rule: 'event-defs',
        },
        {
            name: 'event ttl change', mutate: (op) => {
                op.events['drop.ready'] = { ttl_s: 60 };
                const bound = mkOp(); bound.events['drop.ready'] = { ttl_s: 30 };
                // mutate both sides below via closure trick — see runner
            },
            path: 'events', rule: 'event-defs',
        },
        {
            name: 'handlers', mutate: (op) => { op.handlers = { comm_lost: 'rtl' }; },
            path: 'handlers', rule: 'handlers',
        },
        {
            name: 'fences', mutate: (op) => {
                op.fences = [{ id: 'f1', shape: 'polygon', points: [[30, 31], [30.01, 31], [30.01, 31.01]], keep: 'inside', hard: true }];
            },
            path: 'fences', rule: 'fences',
        },
        {
            name: 'fleet phases', mutate: (op) => { op.phases = [{ id: 'p1', missions: ['main'] }]; },
            path: 'phases', rule: 'fleet-phases',
        },
        {
            name: 'fleet end', mutate: (op) => { op.end = { on: 'op.complete', then: { '*': 'rtl' } }; },
            path: 'end', rule: 'fleet-end',
        },
        {
            name: 'schema version', mutate: (op) => { op.schema = 'de.operation/3'; },
            path: 'schema', rule: 'schema-version',
        },
    ];

    for (const c of cases) {
        it(`${c.name} -> safe=false with path '${c.path}' and rule '${c.rule}'`, () => {
            const bound = mkOp();
            const edited = mkOp();
            // 'event ttl change' needs the field present on BOTH sides
            if (c.name === 'event ttl change') {
                bound.events['drop.ready'] = { ttl_s: 30 };
                edited.events['drop.ready'] = { ttl_s: 60 };
            } else {
                c.mutate(edited);
            }
            const r = run(bound, edited);
            expect(r.safe).toBe(false);
            const hit = r.reasons.some((x) => x.path.indexOf(c.path) === 0 && x.rule === c.rule);
            expect(hit).toBe(true);
        });
    }
});

describe('fn_liveAmend - mission in flight', () => {
    it('a change to the mission a unit flies now is refused for that unit', () => {
        const bound = mkOp();
        const edited = mkOp();
        // U1 flies 'survey' now; U2 has it pending
        edited.missions.scout.survey = mkSurveyMission(
            [[30, 31], [30.004, 31], [30.004, 31.004], [30, 31.004]]);
        const units = [
            mkUnit('L1', 'lead'),
            mkUnit('U1', 'scout', { active_mission: 'survey' }),
            mkUnit('U2', 'scout', { active_mission: 'main' }),
        ];
        const r = run(bound, edited, units);
        expect(r.safe).toBe(false);
        const hit = r.reasons.some((x) =>
            x.rule === 'mission-in-flight' && x.unit === 'U1'
            && x.path === 'missions.scout.survey');
        expect(hit).toBe(true);
        // the other units are not blamed
        expect(r.reasons.some((x) => x.unit === 'U2' && x.rule === 'mission-in-flight')).toBe(false);
    });

    it('a mission on the pause stack is refused for that unit', () => {
        const bound = mkOp();
        const edited = mkOp();
        edited.missions.scout.main = mkNavMission();
        edited.missions.scout.main.steps[1] = { id: 'w', nav: 'wp', pos: [30.2, 31.2, 60] };
        const units = [
            mkUnit('L1', 'lead'),
            mkUnit('U1', 'scout', { active_mission: 'survey', pause_stack: ['main'] }),
            mkUnit('U2', 'scout', { active_mission: 'main' }),
        ];
        const r = run(bound, edited, units);
        expect(r.safe).toBe(false);
        expect(r.reasons.some((x) => x.rule === 'mission-in-flight' && x.unit === 'U1'
            && x.path === 'missions.scout.main')).toBe(true);
        // U2 flies 'main' — refused for U2 as well
        expect(r.reasons.some((x) => x.rule === 'mission-in-flight' && x.unit === 'U2')).toBe(true);
    });
});

describe('fn_liveAmend - no hash change', () => {
    it('an edit with no hash change gives no amend packages', () => {
        const bound = mkOp();
        const edited = mkOp();
        // display-only mission color is stripped from the run hash (D2)
        edited.missions.scout.survey.color = '#ff0000';
        const r = run(bound, edited);
        expect(r.safe).toBe(true);
        expect(r.packages).toEqual([]);
    });

    it('an identical operation gives no amend packages', () => {
        const r = run(mkOp(), mkOp());
        expect(r.safe).toBe(true);
        expect(r.packages).toEqual([]);
        expect(r.reasons).toEqual([]);
    });
});

describe('fn_liveAmend - package contents', () => {
    it('the amended package is the compileOperation output for the edited op', () => {
        const bound = mkOp();
        const edited = mkOp();
        edited.missions.scout.survey = mkSurveyMission(
            [[30, 31], [30.004, 31], [30.004, 31.004], [30, 31.004]]);
        const r = run(bound, edited);
        expect(r.safe).toBe(true);
        const u1 = r.packages.find((p) => p.party === 'U1');
        expect(u1).toBeDefined();
        if (u1 === undefined) return;
        // the wire pair is self-consistent: pkg parses, hash covers it
        const pkg = JSON.parse(u1.pkg);
        expect(pkg.schema.indexOf('de.package/')).toBe(0);
        expect(pkg.fc_items.length).toBeGreaterThan(0);
        expect(u1.hash.indexOf('sha256:')).toBe(0);
    });

    it('a unit with no reported package hash is refused', () => {
        const bound = mkOp();
        const edited = mkOp();
        edited.missions.scout.survey = mkSurveyMission(
            [[30, 31], [30.004, 31], [30.004, 31.004], [30, 31.004]]);
        const units = [mkUnit('L1', 'lead'), mkUnit('U1', 'scout', { pkg_hash: '' }), mkUnit('U2', 'scout')];
        const r = run(bound, edited, units);
        expect(r.safe).toBe(false);
        expect(r.reasons.some((x) => x.rule === 'missing-base-hash' && x.unit === 'U1')).toBe(true);
        expect(r.packages.some((p) => p.party === 'U1')).toBe(false);
        expect(r.packages.some((p) => p.party === 'U2')).toBe(true);
    });
});
