/**
 * TASK-P6-02 — flowLayout.test.ts
 *
 * Pure-model tests for workspace/flowLayout.ts — the projection the Flow
 * (swimlane) tab renders:
 *   - lane order (op.roles order, static-vehicle roles last),
 *   - phase rows in display order + the unphased row,
 *   - mission blocks sorted by priority inside a cell, with the kind /
 *     trigger / approval / end fields the block renders,
 *   - in/out event ports from triggers, gate terms, branches and emits,
 *   - arrows emit-port -> consumer port (trigger/gate/branch docks and
 *     the phase enter_on / op end docks), liveness colours incl. the
 *     dead red-dashed case and the LIV-003 cycle flag,
 *   - collapse/search hiding endpoints (a hidden endpoint yields no
 *     arrow),
 *   - the pure edit helpers (fn_flowRemoveConsumer / fn_flowGateInsert /
 *     fn_flowNewMission),
 *   - determinism (same op -> deep-equal layout).
 *
 * The last suite is the Flow golden-equality check: an operation built
 * ONLY through the Flow tab's store actions compiles to the identical
 * package as the same document loaded from a file.
 */

import { ClssOpStore } from '../workspace/opStore';
import { compileOperation } from '../compile';
import { fn_canonicalJson } from '../canonicalJson';
import { validateOperation } from '../validate';
import { fn_verifyOperation } from '../verify/index';
import {
    fn_flowLayout, fn_flowRemoveConsumer, fn_flowGateInsert, fn_flowNewMission,
    fn_flowPortEnd, fn_flowPortIn, fn_flowPortOut, fn_flowPortPhase,
    type FlowBlock, type FlowLayout,
} from '../workspace/flowLayout';
import type { Operation } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// (see tsconfig "types": [] and liveness.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => any;
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');
const GOLDEN_DIR = PATH.join(__dirname, '__golden__');
const FIXTURE_DIR = PATH.join(__dirname, '__fixtures__', 'verify');

function fn_loadGolden(p_name: string): Operation {
    return JSON.parse(FS.readFileSync(PATH.join(GOLDEN_DIR, p_name), 'utf8')) as Operation;
}
function fn_loadFixture(p_name: string): Operation {
    return JSON.parse(FS.readFileSync(PATH.join(FIXTURE_DIR, p_name), 'utf8')) as Operation;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fn_op = (o: Record<string, unknown>): Operation => ({
    fileType: 'de_operation', schema: 'de.operation/2', ...o,
} as any);

/** the block of <mission> on <role>'s lane (or undefined). */
function fn_block(p_lay: FlowLayout, p_role: string, p_mission: string): FlowBlock | undefined {
    const lane = p_lay.lanes.find((l) => l.role === p_role);
    for (const cell of lane?.cells ?? []) {
        const b = cell.blocks.find((x) => x.mission === p_mission);
        if (b !== undefined) return b;
    }
    return undefined;
}

const SAR = (): Operation => fn_loadGolden('op_sar_forest.op.json');

/* ------------------------------------------------------------------ */

describe('flowLayout — lanes and rows', () => {
    it('SAR: one lane per role in op.roles order, phases in display order + unphased', () => {
        const lay = fn_flowLayout(SAR());
        expect(lay.lanes.map((l) => l.role)).toEqual(
            ['cam_scout', 'sdr_scout', 'searcher', 'ambulance']);
        expect(lay.rows.map((r) => r.phase)).toEqual(
            [null, 'search', 'localize', 'deliver', 'recover']);
        // phase enter_on docks are carried on the rows
        expect(lay.rows.find((r) => r.phase === 'localize')?.enter_on).toBe('sys.target_new');
        expect(lay.rows.find((r) => r.phase === 'recover')?.enter_on).toBe('payload.dropped');
        // every lane has one cell per row
        for (const lane of lay.lanes) expect(lane.cells.length).toBe(lay.rows.length);
    });

    it('keeps header data (count/vehicle/requires/start/layer/binding)', () => {
        const lay = fn_flowLayout(SAR(), { binding: { searcher: ['UAV_1'] } });
        const cam = lay.lanes.find((l) => l.role === 'cam_scout');
        expect(cam?.vehicle).toBe('copter');
        expect(cam?.requires).toEqual(['camera', 'visual_tracker']);
        expect(cam?.layer).toBe(7);
        const amb = lay.lanes.find((l) => l.role === 'ambulance');
        expect(amb?.start).toBe('ground');
        const sea = lay.lanes.find((l) => l.role === 'searcher');
        expect(sea?.count).toBe(3);
        expect(sea?.bound).toEqual(['UAV_1']);
    });

    it('moves static-vehicle roles last and flags them', () => {
        const op = fn_op({
            roles: {
                mast: { count: 1, vehicle: 'static', requires: ['sdr'] },
                alpha: { count: 1, vehicle: 'copter' },
                beta: { count: 1, vehicle: 'plane' },
            },
            missions: {},
        });
        const lay = fn_flowLayout(op);
        expect(lay.lanes.map((l) => l.role)).toEqual(['alpha', 'beta', 'mast']);
        expect(lay.lanes[2].isStatic).toBe(true);
        expect(lay.lanes[0].isStatic).toBe(false);
    });

    it('sensor golden: the static mast lane carries a sensor block', () => {
        const lay = fn_flowLayout(fn_loadGolden('sensor_sdr_mast.op.json'));
        expect(lay.lanes.length).toBe(1);
        expect(lay.lanes[0].isStatic).toBe(true);
        const b = fn_block(lay, 'sdr_mast', 'watch_rf');
        expect(b !== undefined).toBe(true);
        expect(b?.kind).toBe('sensor');
        expect(b?.end).toBe('repeat');
        expect(b?.inPorts.map((p) => p.event)).toEqual(['sdr.signal']);
        expect(b?.outPorts.map((p) => p.event)).toEqual(['phone.signal']);
    });
});

describe('flowLayout — blocks', () => {
    it('lands missions in their phase row and keeps per-cell priority order', () => {
        const lay = fn_flowLayout(SAR());
        const c_search = lay.rows.findIndex((r) => r.phase === 'search');
        const cam = lay.lanes.find((l) => l.role === 'cam_scout');
        expect(cam?.cells[c_search].blocks.map((b) => b.mission)).toEqual(['wide_search']);
        const c_deliver = lay.rows.findIndex((r) => r.phase === 'deliver');
        const amb = lay.lanes.find((l) => l.role === 'ambulance');
        // report_drop (no priority) sorts after deliver (priority 10)
        expect(amb?.cells[c_deliver].blocks.map((b) => b.mission)).toEqual(
            ['deliver', 'report_drop']);
        // 'recover' claims no mission -> empty cells
        const c_rec = lay.rows.findIndex((r) => r.phase === 'recover');
        expect(cam?.cells[c_rec].blocks.length).toBe(0);
    });

    it('unphased missions land in the unphased row', () => {
        const op = fn_op({
            roles: { r: { count: 1 } },
            missions: {
                r: {
                    a: { trigger: 'op.start', end: 'hold', steps: [{ id: 't', nav: 'takeoff', alt: 30 }] },
                    b: { trigger: 'manual', end: 'hold', steps: [{ id: 't', nav: 'takeoff', alt: 30 }] },
                },
            },
            phases: [{ id: 'p1', missions: ['a'] }],
        });
        const lay = fn_flowLayout(op);
        const lane = lay.lanes[0];
        expect(lane.cells[0].blocks.map((b) => b.mission)).toEqual(['b']);
        expect(lane.cells[1].blocks.map((b) => b.mission)).toEqual(['a']);
    });

    it('exposes trigger type/event/when/once_per and the flight/sensor kind', () => {
        const lay = fn_flowLayout(SAR());
        const orbit = fn_block(lay, 'cam_scout', 'orbit_track');
        expect(orbit?.triggerType).toBe('event');
        expect(orbit?.triggerEvent).toBe('sys.target_new');
        // eslint-disable-next-line no-template-curly-in-string -- literal op syntax
        expect(orbit?.triggerWhen).toBe("${target.cls == 'person'}");
        expect(orbit?.triggerOncePer).toBe('target');
        expect(orbit?.priority).toBe(20);
        const wide = fn_block(lay, 'cam_scout', 'wide_search');
        expect(wide?.triggerType).toBe('op.start');
        expect(wide?.kind).toBe('flight');
        const rf = fn_block(lay, 'sdr_scout', 'rf_watch');
        expect(rf?.kind).toBe('sensor');
        expect(rf?.triggerEvent).toBe('sys.phase_entered');
    });

    it('collects waited events as in ports (trigger + gate + branch terms)', () => {
        const op = fn_op({
            roles: { r: { count: 1 } },
            missions: {
                r: {
                    m: {
                        trigger: { event: 'a.start' }, end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            {
                                id: 'g', timeout: 60, on_timeout: 'rtl',
                                gate: { all_of: ['x.one', { event: 'x.two', min: 1 }], any_of: ['x.three'] },
                            },
                            { id: 'b', branch: { if_event: 'y.fork', then: 'm', else: 'standby' } },
                            { id: 'e', emit: 'z.done' },
                        ],
                    },
                },
            },
        });
        const lay = fn_flowLayout(op);
        const b = fn_block(lay, 'r', 'm');
        expect(b?.inPorts.map((p) => p.event)).toEqual(
            ['a.start', 'x.one', 'x.two', 'x.three', 'y.fork']);
        expect(b?.outPorts.map((p) => p.event)).toEqual(['z.done']);
        const g = b?.inPorts.find((p) => p.event === 'x.two');
        expect(g?.consumers[0].gateKey).toBe('all_of');
        expect(g?.consumers[0].termIndex).toBe(1);
        expect(g?.consumers[0].stepId).toBe('g');
        const trig = b?.inPorts.find((p) => p.event === 'a.start');
        expect(trig?.consumers[0].kind).toBe('trigger');
    });
});

describe('flowLayout — arrows and liveness', () => {
    it('emit port -> every consumer dock (gate, trigger, enter_on, end)', () => {
        const lay = fn_flowLayout(SAR());
        const c_drop = lay.arrows.filter((a) => a.event === 'payload.dropped');
        // report_drop's 'report' emit feeds the 'recover' enter_on and
        // the op end rule
        expect(c_drop.map((a) => a.toKind).sort()).toEqual(['end', 'enter_on']);
        expect(c_drop.find((a) => a.toKind === 'end')?.toPort).toBe(
            fn_flowPortEnd('payload.dropped'));
        expect(c_drop.find((a) => a.toKind === 'enter_on')?.toPort).toBe(
            fn_flowPortPhase('recover', 'payload.dropped'));
        expect(c_drop[0].fromPort).toBe(fn_flowPortOut('ambulance', 'report_drop', 'payload.dropped'));
    });

    it('emit -> mission trigger and gate consumers get in-port arrows with consumer refs', () => {
        const op = fn_op({
            roles: { a: { count: 1 }, b: { count: 1 } },
            events: { 'go.sig': {} },
            missions: {
                a: {
                    src: {
                        trigger: 'op.start', end: 'hold',
                        steps: [{ id: 't', nav: 'takeoff', alt: 30 }, { id: 'e', emit: 'go.sig' }],
                    },
                },
                b: {
                    dst: {
                        trigger: { event: 'go.sig' }, end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'g', gate: { event: 'go.sig' }, timeout: 60, on_timeout: 'rtl' },
                        ],
                    },
                },
            },
        });
        const lay = fn_flowLayout(op);
        const c_arr = lay.arrows.filter((a) => a.event === 'go.sig');
        // one arrow per consumer term: the mission trigger + the gate
        expect(c_arr.length).toBe(2);
        expect(c_arr.map((a) => a.toKind).sort()).toEqual(['gate', 'trigger']);
        expect(c_arr.every((a) => a.toPort === fn_flowPortIn('b', 'dst', 'go.sig'))).toBe(true);
        expect(c_arr.every((a) => a.liveness === 'internal')).toBe(true);
        const c_gate = c_arr.find((a) => a.toKind === 'gate');
        expect(c_gate?.consumer?.stepId).toBe('g');
        expect(c_gate?.consumer?.path).toBe('missions.b.dst.steps[1].gate.event');
    });

    it('marks never-producible events dead (the view draws them red dashed)', () => {
        const op = fn_op({
            roles: { r: { count: 1 } },
            missions: {
                r: {
                    src: {
                        // never activated: its trigger event has no producer
                        trigger: { event: 'nope.nothing' }, end: 'hold',
                        steps: [{ id: 't', nav: 'takeoff', alt: 30 }, { id: 'e', emit: 'x.dead' }],
                    },
                    dst: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'g', gate: { event: 'x.dead' }, timeout: 60, on_timeout: 'rtl' },
                        ],
                    },
                },
            },
        });
        const lay = fn_flowLayout(op);
        const a = lay.arrows.find((x) => x.event === 'x.dead');
        expect(a !== undefined).toBe(true);
        expect(a?.liveness).toBe('dead');
        const b = fn_block(lay, 'r', 'src');
        expect(b?.activation).toBeUndefined();
    });

    it('flags LIV-003 deadlock arrows as cycle members with the finding path', () => {
        const op = fn_loadFixture('LIV-003.bad.op.json');
        const findings = fn_verifyOperation(op).filter((f) => f.rule === 'LIV-003');
        expect(findings.length > 0).toBe(true);
        const lay = fn_flowLayout(op, { findings });
        expect(lay.cycles.length).toBe(1);
        expect(lay.cycles[0].events).toEqual(['staging.go', 'staging.ready']);
        const c_cyc = lay.arrows.filter((a) => a.inCycle === true);
        expect(c_cyc.length > 0).toBe(true);
        expect(c_cyc.map((a) => a.event).sort()).toEqual(['staging.go', 'staging.ready']);
        expect(c_cyc[0].cycleMsg).toBe(findings[0].msg);
        // neither event can fire internally (declared => operator-only)
        expect(c_cyc.every((a) => a.liveness !== 'internal')).toBe(true);
    });

    it('a collapsed lane/phase or a search miss hides the endpoint and its arrows', () => {
        const op = fn_loadFixture('LIV-003.bad.op.json');
        const lay = fn_flowLayout(op, { collapsedRoles: new Set(['scout']) });
        const scout = lay.lanes.find((l) => l.role === 'scout');
        expect(scout?.collapsed).toBe(true);
        // the emit lives on the hidden lane -> no arrow out of it
        expect(lay.arrows.some((a) => a.fromRole === 'scout')).toBe(false);

        const lay2 = fn_flowLayout(op, { search: 'stage' });
        const sc2 = lay2.lanes.find((l) => l.role === 'scout');
        expect(sc2?.hiddenBySearch).toBe(1);
        expect(lay2.arrows.some((a) => a.fromRole === 'scout')).toBe(false);

        const lay3 = fn_flowLayout(op);
        expect(lay3.arrows.length > 0).toBe(true);
        // searching an event name keeps missions whose ports match
        const lay4 = fn_flowLayout(op, { search: 'staging.go' });
        expect(lay4.arrows.length).toBe(lay3.arrows.length);
    });

    it('is deterministic and does not mutate the input', () => {
        const op = SAR();
        const c_before = JSON.stringify(op);
        const a = fn_flowLayout(op);
        const b = fn_flowLayout(op);
        expect(JSON.stringify(op)).toBe(c_before);
        expect(a).toEqual(b);
    });
});

describe('flowLayout — edit helpers', () => {
    it('fn_flowRemoveConsumer: a trigger wait goes back to manual', () => {
        const op = SAR();
        const c = {
            kind: 'trigger' as const, path: 'missions.cam_scout.orbit_track.trigger',
            label: 'x',
        };
        const edits = fn_flowRemoveConsumer(op, c, 'cam_scout', 'orbit_track');
        expect(edits).toEqual([{
            kind: 'updateMission', role: 'cam_scout', mission: 'orbit_track',
            changes: { trigger: 'manual' },
        }]);
    });

    it('fn_flowRemoveConsumer: the only gate term deletes the step, a list term is spliced', () => {
        const op = SAR();
        // wait_release = the only term of report_drop's gate -> deleteStep
        const edits = fn_flowRemoveConsumer(op, {
            kind: 'gate', path: 'missions.ambulance.report_drop.steps[0].gate.event',
            label: 'x', stepIndex: 0, stepId: 'wait_release', gateKey: 'event',
        }, 'ambulance', 'report_drop');
        expect(edits).toEqual([{
            kind: 'deleteStep', role: 'ambulance', mission: 'report_drop', stepIndex: 0,
        }]);

        const op2 = fn_op({
            roles: { r: { count: 1 } },
            missions: {
                r: {
                    m: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            {
                                id: 'g', timeout: 60, on_timeout: 'rtl',
                                gate: { all_of: ['x.one', 'x.two'] },
                            },
                        ],
                    },
                },
            },
        });
        const edits2 = fn_flowRemoveConsumer(op2, {
            kind: 'gate', path: 'missions.r.m.steps[1].gate.all_of[0]',
            label: 'x', stepIndex: 1, stepId: 'g', gateKey: 'all_of', termIndex: 0,
        }, 'r', 'm');
        expect(edits2).toEqual([{
            kind: 'patchStep', role: 'r', mission: 'm', stepIndex: 1,
            patch: { gate: { all_of: ['x.two'] } },
        }]);
    });

    it('fn_flowGateInsert: flight inserts after the first positioned step; sensor appends before a trailing branch', () => {
        const op = fn_op({
            roles: { r: { count: 1 }, s: { count: 1, vehicle: 'static' } },
            missions: {
                r: {
                    f: {
                        trigger: 'op.start', end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
                s: {
                    m: {
                        trigger: 'op.start', end: 'repeat',
                        steps: [
                            { id: 'd', do: 'sdr.scan' },
                            { id: 'b', branch: { if_event: 'x.y', then: 'm' } },
                        ],
                    },
                },
            },
        });
        const f = fn_flowGateInsert(op, 'r', 'f', 'go.sig', 90, 'rtl');
        // right after the takeoff (first positioned step)
        expect(f).toMatchObject([{
            kind: 'addStep', index: 1,
            step: { gate: { event: 'go.sig' }, timeout: 90, on_timeout: 'rtl' },
        }]);
        const s = fn_flowGateInsert(op, 's', 'm', 'go.sig', 90, 'continue');
        expect(s).toMatchObject([{ kind: 'addStep', index: 1 }]);
    });

    it('fn_flowNewMission: first mission is op.start, sensor/first flag respected', () => {
        const f = fn_flowNewMission('flight', true);
        expect(f.trigger).toBe('op.start');
        expect((f.steps as { nav?: string }[])[0].nav).toBe('takeoff');
        const s = fn_flowNewMission('sensor', false);
        expect(s.trigger).toBe('manual');
        expect(Array.isArray(s.steps)).toBe(true);
        const t = fn_flowNewMission('template', false);
        expect(t.gen !== undefined).toBe(true);
    });
});

/* ------------------------------------------------------------------ *
 *  Golden equality — an op built through Flow store actions compiles   *
 *  to the same package as the equivalent loaded document.              *
 * ------------------------------------------------------------------ */

describe('flow golden — Flow-built == file-loaded', () => {
    it('compiles the action-built op to the loaded doc\'s package', () => {
        // the "file-loaded" equivalent: a small op exercising the flow
        // surface (phases, event trigger, gate, emit, static lane, end).
        const c_loaded = fn_op({
            op: 'flow_built',
            roles: {
                alpha: { count: 1, vehicle: 'copter', requires: ['camera'] },
                relay: { count: 1, vehicle: 'static', requires: ['sdr'] },
            },
            events: {
                'mark.hit': { payload: { pos: 'geo' } },
                'relay.done': { ttl_s: 30 },
            },
            phases: [
                { id: 'p1', missions: ['scan', 'listen'] },
                { id: 'p2', missions: ['report'], enter_on: 'mark.hit' },
            ],
            missions: {
                alpha: {
                    scan: {
                        trigger: 'op.start', priority: 10, end: 'hold',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'e', emit: 'mark.hit' },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                    report: {
                        trigger: { event: 'relay.done', once_per: 'run' }, end: 'land',
                        steps: [
                            { id: 't', nav: 'takeoff', alt: 30 },
                            { id: 'g', gate: { event: 'relay.done' }, timeout: 60, on_timeout: 'rtl' },
                            { id: 'r', nav: 'rtl' },
                        ],
                    },
                },
                relay: {
                    listen: {
                        trigger: { event: 'mark.hit' }, end: 'hold',
                        steps: [
                            { id: 'g', gate: { event: 'mark.hit' }, timeout: 120, on_timeout: 'continue' },
                            { id: 'e', emit: 'relay.done' },
                        ],
                    },
                },
            },
            end: { on: 'relay.done', then: { alpha: 'rtl', relay: 'hold' } },
            handlers: { comm_lost: 'rtl', peer_lost: 'hold_gates' },
        });
        const v = validateOperation(c_loaded);
        expect(v.errors).toEqual([]);
        expect(v.ok).toBe(true);

        // rebuild it exclusively through Flow-tab actions
        const st = new ClssOpStore();
        const D = (a: Parameters<ClssOpStore['fn_dispatch']>[0]): void => {
            const r = st.fn_dispatch(a);
            expect(r.errors).toEqual([]);
            expect(r.ok).toBe(true);
        };
        D({ type: 'newFromTemplate', name: 'flow_built' });
        // roles
        D({ type: 'setRoleField', role: 'alpha', field: 'vehicle', value: 'copter' });
        D({ type: 'setRoleField', role: 'alpha', field: 'requires', value: ['camera'] });
        D({ type: 'setRoleField', role: 'relay', field: 'vehicle', value: 'static' });
        D({ type: 'setRoleField', role: 'relay', field: 'requires', value: ['sdr'] });
        // events
        D({ type: 'setEvent', name: 'mark.hit', changes: { payload: { pos: 'geo' } } });
        D({ type: 'setEvent', name: 'relay.done', changes: { ttl_s: 30 } });
        // phases
        D({ type: 'setPhase', phase: { id: 'p1', missions: [] } });
        D({ type: 'setPhase', phase: { id: 'p2', missions: [], enter_on: 'mark.hit' } });
        // missions via the palette bodies + step adds (a mission needs
        // at least one step at addMission time)
        D({
            type: 'addMission', role: 'alpha', id: 'scan',
            mission: { trigger: 'op.start', end: 'hold', steps: [{ id: 't', nav: 'takeoff', alt: 30 }] },
        });
        D({ type: 'updateMission', role: 'alpha', id: 'scan', changes: { priority: 10 } });
        D({ type: 'addStep', role: 'alpha', mission: 'scan', step: { id: 'e', emit: 'mark.hit' } });
        D({ type: 'addStep', role: 'alpha', mission: 'scan', step: { id: 'r', nav: 'rtl' } });
        D({
            type: 'addMission', role: 'alpha', id: 'report',
            mission: {
                trigger: 'manual', end: 'land',
                steps: [{ id: 't', nav: 'takeoff', alt: 30 }],
            },
        });
        D({ type: 'updateMission', role: 'alpha', id: 'report', changes: { trigger: 'event', event: 'relay.done' } });
        D({ type: 'updateMission', role: 'alpha', id: 'report', changes: { once_per: 'run' } });
        // drag-to-wire: a gate with a required timeout
        D({
            type: 'addStep', role: 'alpha', mission: 'report',
            step: { id: 'g', gate: { event: 'relay.done' }, timeout: 60, on_timeout: 'rtl' },
        });
        D({ type: 'addStep', role: 'alpha', mission: 'report', step: { id: 'r', nav: 'rtl' } });
        D({
            type: 'addMission', role: 'relay', id: 'listen',
            mission: {
                trigger: 'manual', end: 'hold',
                steps: [{ id: 'g', gate: { event: 'mark.hit' }, timeout: 120, on_timeout: 'continue' }],
            },
        });
        D({ type: 'updateMission', role: 'relay', id: 'listen', changes: { trigger: 'event', event: 'mark.hit' } });
        D({ type: 'addStep', role: 'relay', mission: 'listen', step: { id: 'e', emit: 'relay.done' } });
        // phases claim their missions (row drops)
        D({ type: 'setMissionPhase', mission: 'scan', phase: 'p1' });
        D({ type: 'setMissionPhase', mission: 'listen', phase: 'p1' });
        D({ type: 'setMissionPhase', mission: 'report', phase: 'p2' });
        // op-level rows
        D({ type: 'setEnd', end: { on: 'relay.done', then: { alpha: 'rtl', relay: 'hold' } } });
        D({ type: 'setHandler', key: 'comm_lost', action: 'rtl' });
        D({ type: 'setHandler', key: 'peer_lost', action: 'hold_gates' });

        const c_built = st.fn_getSnapshot().op;
        expect(c_built !== null).toBe(true);
        // the built document is the loaded one modulo nothing
        expect(c_built).toEqual(v.operation);

        const c_bindA = { role: 'alpha', vehicle: 'copter' as const };
        const c_bindR = { role: 'relay', vehicle: 'static' as const };
        const c_pkgA = compileOperation(v.operation, c_bindA);
        const c_pkgB = compileOperation(c_built as Operation, c_bindA);
        expect(c_pkgA.ok).toBe(true);
        expect(c_pkgB.ok).toBe(true);
        expect(fn_canonicalJson(c_pkgB.package)).toBe(fn_canonicalJson(c_pkgA.package));
        const c_pkgR1 = compileOperation(v.operation, c_bindR);
        const c_pkgR2 = compileOperation(c_built as Operation, c_bindR);
        expect(fn_canonicalJson(c_pkgR2.package)).toBe(fn_canonicalJson(c_pkgR1.package));
    });
});

/* ------------------------------------------------------------------ *
 *  TASK-SG-01 — graph-backed semantics                                  *
 *  fn_flowLayout now projects fn_opGraph's topology: every arrow must   *
 *  resolve to a real port on a visible block (or a phase/end dock),     *
 *  and the layout stays deterministic over every built-in template.     *
 * ------------------------------------------------------------------ */

describe('flowLayout — graph-backed semantics over built-ins', () => {
    const { fn_builtinTemplates } = require('../library/builtins') as typeof import('../library/builtins');
    const { fn_insertMissionTemplate, fn_newOperationFromTemplate } =
        require('../library/library') as typeof import('../library/library');
    const { fn_verifyOperation } = require('../verify/index') as typeof import('../verify/index');

    for (const b of fn_builtinTemplates()) {
        it(`${b.tpl.id}: every arrow endpoint resolves`, () => {
            const r = b.tpl.kind === 'operation'
                ? fn_newOperationFromTemplate(b.tpl)
                : fn_insertMissionTemplate(null, b.tpl);
            expect(r.ok).toBe(true);
            const op = r.op as Operation;
            const lay = fn_flowLayout(op, { findings: fn_verifyOperation(op) });
            const c_in = new Set<string>();
            const c_out = new Set<string>();
            for (const lane of lay.lanes) {
                for (const cell of lane.cells) {
                    for (const blk of cell.blocks) {
                        for (const p of blk.inPorts) c_in.add(p.id);
                        for (const p of blk.outPorts) c_out.add(p.id);
                    }
                }
            }
            const c_docks = new Set<string>();
            for (const row of lay.rows) {
                if (row.phase !== null && row.enter_on !== undefined) {
                    c_docks.add(fn_flowPortPhase(row.phase, row.enter_on));
                }
            }
            for (const a of lay.arrows) {
                expect(c_out.has(a.fromPort)).toBe(true);
                const c_toOk = a.toKind === 'end' ? a.toPort === fn_flowPortEnd(a.event)
                    : a.toKind === 'enter_on' ? c_docks.has(a.toPort)
                    : c_in.has(a.toPort);
                expect(c_toOk).toBe(true);
            }
            // determinism: a second build is deep-equal
            expect(fn_flowLayout(op, { findings: fn_verifyOperation(op) })).toEqual(lay);
        });
    }
});
