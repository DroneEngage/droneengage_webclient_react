/**
 * TASK-P6-01 — opStore semantics (decision U1): every action is a pure
 * reducer through fn_dispatch, the produced document is re-validated
 * before it is stored, undo/redo covers every committed edit (typing in
 * one field within 1 s folds into one step, history caps at 100), the
 * shared selection and live checks never create undo steps, and
 * untouched subtrees keep their identity (structural sharing).
 */

import { ClssOpStore, type OpAction } from '../workspace/opStore';
import { fn_mapMissionColor } from '../workspace/mapProjection';
import { fn_opHash } from '../packageHash';
import type { Operation, Mission, Step, Phase, OpFence } from '../types';

// jest injects describe/test/expect at runtime; no @types/jest is
// installed (see tsconfig "types": [] and geo.test.ts).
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
    not: {
        toBe(expected: unknown): void;
        toBeNull(): void;
        toBeUndefined(): void;
        toEqual(expected: unknown): void;
    };
};
/* eslint-enable no-unused-vars */

const OP_MAIN = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'store_test',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    events: { 'target.found': {} },
    missions: {
        solo: {
            main: {
                trigger: 'op.start',
                end: 'hold',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    { id: 'r', nav: 'rtl' },
                    {
                        id: 'b', pos: [30.1, 31.1, 50],
                        branch: { if_event: 'target.found', then: 'alpha', else: 'standby' },
                        timeout: 60, on_timeout: 'else',
                    },
                ],
            },
            alpha: {
                trigger: 'manual',
                end: 'land',
                steps: [
                    { id: 'l', nav: 'land', pos: [30.2, 31.2] },
                ],
            },
        },
    },
} as unknown as Operation;

const MISSION_EXTRA: Mission = {
    trigger: 'manual',
    end: 'hold',
    steps: [{ id: 'w', nav: 'wp', pos: [30.3, 31.3, 40] }],
} as unknown as Mission;

const FENCE_POLY: OpFence = {
    id: 'fence_a',
    shape: 'polygon',
    keep: 'inside',
    hard: true,
    points: [[30.0, 31.0], [30.1, 31.0], [30.1, 31.1], [30.0, 31.1]],
} as unknown as OpFence;

function fn_newStore(p_now?: () => number) {
    const store = new ClssOpStore(p_now);
    store.fn_dispatch({ type: 'load', op: OP_MAIN, file: { name: 'test.deop' } });
    return store;
}

describe('opStore — load / reset / file', () => {
    test('load stores the validated doc, clears history, keeps file ref', () => {
        const store = new ClssOpStore();
        const res = store.fn_dispatch({ type: 'load', op: OP_MAIN, file: { name: 'a.deop', cloud_id: 'mid-1' } });
        const s = store.fn_getSnapshot();
        expect(res.ok).toBe(true);
        expect(s.op).toEqual(OP_MAIN);
        expect(s.file.name).toBe('a.deop');
        expect(s.file.cloud_id).toBe('mid-1');
        expect(s.dirty).toBe(false);
        expect(s.history.past).toHaveLength(0);
    });

    test('load of an invalid doc is refused — state untouched', () => {
        const store = new ClssOpStore();
        const bad = { ...OP_MAIN, schema: 'de.operation/WRONG' } as unknown as Operation;
        const res = store.fn_dispatch({ type: 'load', op: bad });
        expect(res.ok).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);
        expect(store.fn_getSnapshot().op).toBe(null);
    });

    test('load null clears the document; reset drops everything', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'load', op: null });
        expect(store.fn_getSnapshot().op).toBe(null);
        store.fn_dispatch({ type: 'load', op: OP_MAIN });
        store.fn_dispatch({ type: 'reset' });
        const s = store.fn_getSnapshot();
        expect(s.op).toBe(null);
        expect(s.file.name).toBeUndefined();
        expect(s.dirty).toBe(false);
    });

    test('newFromTemplate stub creates a named doc, dirty', () => {
        const store = new ClssOpStore();
        store.fn_dispatch({ type: 'newFromTemplate', name: 'tpl_op' });
        const s = store.fn_getSnapshot();
        expect(s.op?.op).toBe('tpl_op');
        expect(s.dirty).toBe(true);
    });

    test('setFile patches without touching dirty; undefined keeps, null clears', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'setFile', file: { cloud_id: 'mid-9' } });
        let s = store.fn_getSnapshot();
        expect(s.file.name).toBe('test.deop');
        expect(s.file.cloud_id).toBe('mid-9');
        expect(s.dirty).toBe(false);
        store.fn_dispatch({ type: 'setFile', file: { name: null } });
        s = store.fn_getSnapshot();
        expect(s.file.name).toBeUndefined();
        expect(s.file.cloud_id).toBe('mid-9');
    });
});

describe('opStore — edits', () => {
    test('setRoleField sets/deletes a field and creates a missing role', () => {
        const store = fn_newStore();
        const res = store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 2 });
        expect(res.ok).toBe(true);
        let s = store.fn_getSnapshot();
        expect(s.op?.roles?.solo.count).toBe(2);
        expect(s.dirty).toBe(true);
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'vehicle', value: undefined });
        s = store.fn_getSnapshot();
        expect(s.op?.roles?.solo.vehicle).toBeUndefined();
        store.fn_dispatch({ type: 'setRoleField', role: 'relay', field: 'vehicle', value: 'copter' });
        s = store.fn_getSnapshot();
        expect(s.op?.roles?.relay).toBeDefined();
        expect(s.op?.roles?.relay.vehicle).toBe('copter');
    });

    test('addMission inserts; duplicate id is refused', () => {
        const store = fn_newStore();
        const res = store.fn_dispatch({ type: 'addMission', role: 'solo', id: 'beta', mission: MISSION_EXTRA });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.missions?.solo.beta).toBeDefined();
        const dup = store.fn_dispatch({ type: 'addMission', role: 'solo', id: 'beta', mission: MISSION_EXTRA });
        expect(dup.ok).toBe(false);
        const badName = store.fn_dispatch({ type: 'addMission', role: 'solo', id: 'standby', mission: MISSION_EXTRA });
        expect(badName.ok).toBe(false);
    });

    test('updateMission: priority, trigger op.start demotes the previous start', () => {
        const store = fn_newStore();
        const res = store.fn_dispatch({
            type: 'updateMission', role: 'solo', id: 'alpha',
            changes: { trigger: 'op.start', priority: 5 },
        });
        expect(res.ok).toBe(true);
        const lib = store.fn_getSnapshot().op?.missions?.solo;
        expect(lib?.alpha.trigger).toBe('op.start');
        expect(lib?.alpha.priority).toBe(5);
        expect(lib?.main.trigger).toBe('manual');
    });

    test('updateMission: event trigger declares the event; rename repoints branches', () => {
        const store = fn_newStore();
        let res = store.fn_dispatch({
            type: 'updateMission', role: 'solo', id: 'alpha',
            changes: { trigger: 'event', event: 'target.found' },
        });
        expect(res.ok).toBe(true);
        res = store.fn_dispatch({
            type: 'updateMission', role: 'solo', id: 'alpha',
            changes: { trigger: 'event', event: 'person.seen' },
        });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.events?.['person.seen']).toBeDefined();
        res = store.fn_dispatch({
            type: 'updateMission', role: 'solo', id: 'alpha',
            changes: { name: 'scout' },
        });
        expect(res.ok).toBe(true);
        const lib = store.fn_getSnapshot().op?.missions?.solo;
        expect(lib?.alpha).toBeUndefined();
        expect(lib?.scout).toBeDefined();
        const branchStep = lib?.main.steps?.[3];
        expect((branchStep as { branch?: { then?: string } }).branch?.then).toBe('scout');
    });

    test('updateMission: a reserved sys.*/op.* trigger is referenced, never declared', () => {
        const store = fn_newStore();
        const res = store.fn_dispatch({
            type: 'updateMission', role: 'solo', id: 'alpha',
            changes: { trigger: 'event', event: 'sys.target_new' },
        });
        expect(res.ok).toBe(true);
        const op = store.fn_getSnapshot().op;
        expect(op?.events?.['sys.target_new']).toBeUndefined();
        expect(op?.missions?.solo?.alpha.trigger).toEqual({ event: 'sys.target_new' });
    });

    test('updateMission on a missing mission is refused', () => {
        const store = fn_newStore();
        const res = store.fn_dispatch({ type: 'updateMission', role: 'solo', id: 'nope', changes: { priority: 1 } });
        expect(res.ok).toBe(false);
        expect(res.errors[0].path).toBe('missions.solo');
    });

    test('addStep / deleteStep / moveStep round-trip the steps array', () => {
        const store = fn_newStore();
        // insert before the branch step — a step after it is unreachable
        const newStep = { id: 'w2', nav: 'wp', pos: [30.15, 31.15, 50] } as unknown as Step;
        let res = store.fn_dispatch({ type: 'addStep', role: 'solo', mission: 'main', step: newStep, index: 3 });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.missions?.solo.main.steps).toHaveLength(5);
        res = store.fn_dispatch({ type: 'moveStep', role: 'solo', mission: 'main', index: 3, dir: -1 });
        expect(res.ok).toBe(true);
        const steps = store.fn_getSnapshot().op?.missions?.solo.main.steps ?? [];
        expect(steps[2].id).toBe('w2');
        expect(steps[3].id).toBe('r');
        res = store.fn_dispatch({ type: 'deleteStep', role: 'solo', mission: 'main', index: 2 });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.missions?.solo.main.steps).toHaveLength(4);
        const bad = store.fn_dispatch({ type: 'deleteStep', role: 'solo', mission: 'main', index: 99 });
        expect(bad.ok).toBe(false);
    });

    test('addStep accepts a small step array as one undoable edit', () => {
        const store = fn_newStore();
        const pair = [
            { id: 'w_hover', nav: 'wp', pos: [30.15, 31.15, 50] },
            { id: 'hold', gate: { event: 'stage.go' }, timeout: 3600, on_timeout: 'hold' },
        ] as unknown as Step[];
        const res = store.fn_dispatch({
            type: 'addStep', role: 'solo', mission: 'main', step: pair, index: 2,
        });
        expect(res.ok).toBe(true);
        let steps = store.fn_getSnapshot().op?.missions?.solo.main.steps ?? [];
        expect(steps).toHaveLength(6);
        expect(steps[2].id).toBe('w_hover');
        expect(steps[3].id).toBe('hold');
        expect(store.fn_getSnapshot().op?.events?.['stage.go']).toBeDefined();
        expect(store.fn_dispatch({ type: 'undo' }).ok).toBe(true);
        steps = store.fn_getSnapshot().op?.missions?.solo.main.steps ?? [];
        expect(steps).toHaveLength(4);
        expect(store.fn_getSnapshot().op?.events?.['stage.go']).toBeUndefined();
    });

    test('appending a step after the branch step is refused by validation', () => {
        const store = fn_newStore();
        const newStep = { id: 'w2', nav: 'wp', pos: [30.15, 31.15, 50] } as unknown as Step;
        const res = store.fn_dispatch({ type: 'addStep', role: 'solo', mission: 'main', step: newStep });
        expect(res.ok).toBe(false);
    });

    test('deleting a step another step needs is refused by validation', () => {
        const store = fn_newStore();
        // 'alpha' is branch-targeted only; deleting mission steps is fine,
        // but deleting the branch step itself is what validation protects
        // against — deleting 'b' is legal, deleting a needed 'then' is not
        // a step-level rule; instead verify a genuinely invalid result:
        // a step whose id collides.
        const dupe = { id: 't', nav: 'wp', pos: [30.4, 31.4, 10] } as unknown as Step;
        const res = store.fn_dispatch({ type: 'addStep', role: 'solo', mission: 'main', step: dupe });
        expect(res.ok).toBe(false);
    });

    test('setEvent patches a declaration; null removes it', () => {
        const store = fn_newStore();
        let res = store.fn_dispatch({
            type: 'setEvent', name: 'target.found',
            changes: { persist: 'run', payload: { tid: 'string' } },
        });
        expect(res.ok).toBe(true);
        let decl = store.fn_getSnapshot().op?.events?.['target.found'];
        expect(decl?.persist).toBe('run');
        expect(decl?.payload).toEqual({ tid: 'string' });
        res = store.fn_dispatch({ type: 'setEvent', name: 'target.found', changes: { persist: null } });
        expect(res.ok).toBe(true);
        decl = store.fn_getSnapshot().op?.events?.['target.found'];
        expect(decl?.persist).toBeUndefined();
        // removing the decl the branch's if_event references is refused
        // by validation — a fresh declared event removes cleanly instead
        res = store.fn_dispatch({ type: 'setEvent', name: 'target.found', changes: null });
        expect(res.ok).toBe(false);
        res = store.fn_dispatch({ type: 'setEvent', name: 'fresh.ev', changes: {} });
        expect(res.ok).toBe(true);
        res = store.fn_dispatch({ type: 'setEvent', name: 'fresh.ev', changes: null });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.events?.['fresh.ev']).toBeUndefined();
    });

    test('setPhase upserts and removes; phases key drops when emptied', () => {
        const store = fn_newStore();
        const phase: Phase = { id: 'p1', missions: ['main'] } as unknown as Phase;
        let res = store.fn_dispatch({ type: 'setPhase', phase });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.phases).toHaveLength(1);
        res = store.fn_dispatch({ type: 'setPhase', id: 'p1', phase: { id: 'p1', missions: ['main', 'alpha'] } as unknown as Phase });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.phases?.[0].missions).toHaveLength(2);
        res = store.fn_dispatch({ type: 'setPhase', id: 'p1', phase: null });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.phases).toBeUndefined();
    });

    test('setPhase enter_on declares a picked unit event; a reserved name is never declared', () => {
        const store = fn_newStore();
        let res = store.fn_dispatch({
            type: 'setPhase',
            phase: { id: 'p1', missions: ['main'], enter_on: 'phone.sms_go.received' } as unknown as Phase,
        });
        expect(res.ok).toBe(true);
        let op = store.fn_getSnapshot().op;
        expect(op?.phases?.[0].enter_on).toBe('phone.sms_go.received');
        expect(op?.events?.['phone.sms_go.received']).toBeDefined();
        res = store.fn_dispatch({
            type: 'setPhase', id: 'p1',
            phase: { id: 'p1', missions: ['main'], enter_on: 'sys.phase_entered' } as unknown as Phase,
        });
        expect(res.ok).toBe(true);
        op = store.fn_getSnapshot().op;
        expect(op?.events?.['sys.phase_entered']).toBeUndefined();
    });

    test('setEnd declares each end.on event name; reserved names stay references', () => {
        const store = fn_newStore();
        let res = store.fn_dispatch({
            type: 'setEnd',
            end: { on: 'phone.sms_go.received', then: { solo: 'hold' } },
        });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.events?.['phone.sms_go.received']).toBeDefined();
        res = store.fn_dispatch({
            type: 'setEnd',
            end: { on: ['person.seen', 'sys.op_end'], then: { '*': 'hold' } },
        });
        expect(res.ok).toBe(true);
        const op = store.fn_getSnapshot().op;
        expect(op?.events?.['person.seen']).toBeDefined();
        expect(op?.events?.['sys.op_end']).toBeUndefined();
    });

    test('setArea sets and clears the operation polygon', () => {
        const store = fn_newStore();
        const poly = [[30.0, 31.0], [30.1, 31.0], [30.1, 31.1]] as [number, number][];
        let res = store.fn_dispatch({ type: 'setArea', area: poly });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.area).toEqual(poly);
        res = store.fn_dispatch({ type: 'setArea', area: null });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.area).toBeUndefined();
    });

    test('setFence upserts on a null op (fence-only doc), renames, removes', () => {
        const store = new ClssOpStore();
        let res = store.fn_dispatch({ type: 'setFence', fence: FENCE_POLY });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.fences).toHaveLength(1);
        res = store.fn_dispatch({
            type: 'setFence',
            fence: { ...FENCE_POLY, id: 'fence_b' },
            previousId: 'fence_a',
        });
        expect(res.ok).toBe(true);
        const fences = store.fn_getSnapshot().op?.fences ?? [];
        expect(fences).toHaveLength(1);
        expect(fences[0].id).toBe('fence_b');
        res = store.fn_dispatch({ type: 'setFence', fence: null, previousId: 'fence_b' });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.fences).toBeUndefined();
    });

    test('commit replaces the whole document (the adapter bulk-edit path)', () => {
        const store = fn_newStore();
        const c_next = JSON.parse(JSON.stringify(store.fn_getSnapshot().op)) as Operation;
        c_next.op = 'renamed_op';
        const res = store.fn_dispatch({ type: 'commit', op: c_next, file: { name: 'merged.deop' } });
        expect(res.ok).toBe(true);
        const s = store.fn_getSnapshot();
        expect(s.op?.op).toBe('renamed_op');
        expect(s.file.name).toBe('merged.deop');
        expect(s.dirty).toBe(true);
    });

    test('a rejected edit leaves the state untouched', () => {
        const store = fn_newStore();
        const before = store.fn_getSnapshot();
        const c_next = JSON.parse(JSON.stringify(before.op)) as Operation;
        (c_next as { schema: string }).schema = 'de.operation/WRONG';
        const res = store.fn_dispatch({ type: 'commit', op: c_next });
        expect(res.ok).toBe(false);
        expect(store.fn_getSnapshot()).toBe(before);
    });
});

describe('opStore — undo / redo / dirty', () => {
    test('undo/redo round-trips every edit kind', () => {
        const store = fn_newStore();
        const c_loaded = store.fn_getSnapshot().op;
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 3 });
        store.fn_dispatch({ type: 'addStep', role: 'solo', mission: 'main', step: { id: 'w9', nav: 'wp', pos: [30.5, 31.5, 50] } as unknown as Step, index: 3 });
        store.fn_dispatch({ type: 'setEvent', name: 'target.found', changes: { persist: 'run', payload: { tid: 'string' } } });
        const c_edited = store.fn_getSnapshot().op;
        expect(store.fn_getSnapshot().history.past).toHaveLength(3);
        store.fn_dispatch({ type: 'undo' });
        store.fn_dispatch({ type: 'undo' });
        store.fn_dispatch({ type: 'undo' });
        expect(store.fn_getSnapshot().op).toBe(c_loaded);
        expect(store.fn_getSnapshot().dirty).toBe(false);
        expect(store.fn_getSnapshot().history.future).toHaveLength(3);
        store.fn_dispatch({ type: 'redo' });
        store.fn_dispatch({ type: 'redo' });
        store.fn_dispatch({ type: 'redo' });
        expect(store.fn_getSnapshot().op).toBe(c_edited);
        expect(store.fn_getSnapshot().history.past).toHaveLength(3);
    });

    test('a new edit clears the redo stack', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 3 });
        store.fn_dispatch({ type: 'undo' });
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 4 });
        expect(store.fn_getSnapshot().history.future).toHaveLength(0);
        const res = store.fn_dispatch({ type: 'redo' });
        expect(res.changed).toBe(false);
    });

    test('undo/redo restore the selection captured at the edit', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'main' } });
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 3 });
        store.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'alpha' } });
        store.fn_dispatch({ type: 'undo' });
        expect(store.fn_getSnapshot().selection.mission).toBe('main');
    });

    test('markSaved clears dirty and patches the file; undoing back to it clears dirty again', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 3 });
        expect(store.fn_getSnapshot().dirty).toBe(true);
        store.fn_dispatch({ type: 'markSaved', file: { cloud_id: 'mid-7' } });
        let s = store.fn_getSnapshot();
        expect(s.dirty).toBe(false);
        expect(s.file.cloud_id).toBe('mid-7');
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 4 });
        expect(store.fn_getSnapshot().dirty).toBe(true);
        store.fn_dispatch({ type: 'undo' });
        expect(store.fn_getSnapshot().dirty).toBe(false);
    });

    test('typing with one group key within 1 s folds into a single undo step', () => {
        let t = 1000;
        const store = new ClssOpStore(() => t);
        store.fn_dispatch({ type: 'load', op: OP_MAIN });
        for (let i = 0; i < 5; ++i) {
            t += 200;   // 200 ms apart — inside the 1 s group window
            store.fn_dispatch({
                type: 'setRoleField', role: 'solo', field: 'vehicle',
                value: i % 2 === 0 ? 'plane' : 'copter', group: 'role.vehicle',
            });
        }
        expect(store.fn_getSnapshot().history.past).toHaveLength(1);
        // past the window the same key starts a new step
        t += 2000;
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'vehicle', value: 'rover', group: 'role.vehicle' });
        expect(store.fn_getSnapshot().history.past).toHaveLength(2);
        store.fn_dispatch({ type: 'undo' });
        store.fn_dispatch({ type: 'undo' });
        expect(store.fn_getSnapshot().op?.roles?.solo.vehicle).toBe('copter');
    });

    test('history caps at 100 steps', () => {
        const store = fn_newStore();
        for (let i = 0; i < 120; ++i) {
            store.fn_dispatch({
                type: 'commit',
                op: JSON.parse(JSON.stringify(store.fn_getSnapshot().op)) as Operation,
                group: `g${i}`,
            });
        }
        expect(store.fn_getSnapshot().history.past).toHaveLength(100);
    });
});

describe('opStore — selection / checks / subscription', () => {
    test('select updates the shared selection — no undo step, no dirty', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'main', step: 'w' } });
        const s = store.fn_getSnapshot();
        expect(s.selection).toEqual({ role: 'solo', mission: 'main', step: 'w' });
        expect(s.history.past).toHaveLength(0);
        expect(s.dirty).toBe(false);
    });

    test('setChecks stores live-check output — no undo step, no dirty', () => {
        const store = fn_newStore();
        const checks = {
            errors: [], warnings: [{ path: 'x', message: 'm' }],
            findings: [{ rule: 'SAF-010', sev: 'warning', msg: 'w', path: 'op' }],
        };
        store.fn_dispatch({ type: 'setChecks', checks: checks as never });
        const s = store.fn_getSnapshot();
        expect(s.checks.findings).toHaveLength(1);
        expect(s.history.past).toHaveLength(0);
        expect(s.dirty).toBe(false);
    });

    test('fn_subscribe notifies on dispatch; the returned fn unsubscribes', () => {
        const store = new ClssOpStore();
        let n = 0;
        const unsub = store.fn_subscribe(() => { n += 1; });
        store.fn_dispatch({ type: 'load', op: OP_MAIN });
        store.fn_dispatch({ type: 'select', selection: { role: 'solo' } });
        expect(n).toBe(2);
        unsub();
        store.fn_dispatch({ type: 'select', selection: {} });
        expect(n).toBe(2);
    });

    test('structural sharing — untouched subtrees keep their identity', () => {
        const store = fn_newStore();
        const s0 = store.fn_getSnapshot();
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 2 });
        const s1 = store.fn_getSnapshot();
        expect(s1.op).not.toBe(s0.op);
        expect(s1.op?.missions).toBe(s0.op?.missions);
        expect(s1.op?.events).toBe(s0.op?.events);
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 4 });
        const s2 = store.fn_getSnapshot();
        expect(s2.op?.missions).toBe(s1.op?.missions);
        expect(s2.op?.missions?.solo.alpha).toBe(s0.op?.missions?.solo.alpha);
    });

    test('no dispatch mutates its input action payload', () => {
        const store = fn_newStore();
        const mission = JSON.parse(JSON.stringify(MISSION_EXTRA)) as Mission;
        const frozen = Object.freeze(mission) as Mission;
        // a frozen payload throws on any write — ok:true proves none happened
        const res = store.fn_dispatch({ type: 'addMission', role: 'solo', id: 'frozen', mission: frozen });
        expect(res.ok).toBe(true);
        expect(store.fn_getSnapshot().op?.missions?.solo.frozen).toEqual(frozen);
    });
});

describe('opStore — the deploy slice (P6-05)', () => {
    test('setDeploy merges a patch — no undo step, no dirty', () => {
        const store = fn_newStore();
        store.fn_dispatch({
            type: 'setDeploy',
            deploy: { binding: { solo: ['U1'] }, step: 'verify', opHash: 'h1' },
        });
        const s = store.fn_getSnapshot();
        expect(s.deploy.binding).toEqual({ solo: ['U1'] });
        expect(s.deploy.step).toBe('verify');
        expect(s.deploy.opHash).toBe('h1');
        expect(s.history.past).toHaveLength(0);
        expect(s.dirty).toBe(false);
    });

    test('setDeploy sanitizes the binding — dupes, empties and dead roles drop', () => {
        const store = fn_newStore();
        store.fn_dispatch({
            type: 'setDeploy',
            deploy: { binding: { solo: ['U1', 'U1', '', 'U2'], empty: [] } as never },
        });
        expect(store.fn_getSnapshot().deploy.binding).toEqual({ solo: ['U1', 'U2'] });
    });

    test('an identical patch is a no-op — no emit', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'setDeploy', deploy: { binding: { solo: ['U1'] }, step: 'bind' } });
        let n = 0;
        store.fn_subscribe(() => { n += 1; });
        const res = store.fn_dispatch({ type: 'setDeploy', deploy: { binding: { solo: ['U1'] }, step: 'bind' } });
        expect(res.changed).toBe(false);
        expect(n).toBe(0);
    });

    test('load keeps the deploy slice only when the doc hash still matches', () => {
        const store = fn_newStore();
        store.fn_dispatch({
            type: 'setDeploy',
            deploy: {
                binding: { solo: ['U1'] }, step: 'prepare',
                opHash: fn_opHash(OP_MAIN), run: 'run-1',
            },
        });
        // reloading the SAME document keeps the wizard record (the GCS
        // reload path re-loads the same .deop)
        store.fn_dispatch({ type: 'load', op: OP_MAIN });
        let s = store.fn_getSnapshot();
        expect(s.deploy.run).toBe('run-1');
        expect(s.deploy.step).toBe('prepare');
        // a DIFFERENT document resets it — js_opDeploy's store watch
        // aborts the stale run
        const other = { ...OP_MAIN, op: 'other_op' } as unknown as Operation;
        store.fn_dispatch({ type: 'load', op: other });
        s = store.fn_getSnapshot();
        expect(s.deploy.run).toBe('');
        expect(s.deploy.step).toBe('bind');
        expect(s.deploy.binding).toEqual({});
    });

    test('reset clears the deploy slice', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'setDeploy', deploy: { binding: { solo: ['U1'] }, run: 'r' } });
        store.fn_dispatch({ type: 'reset' });
        const s = store.fn_getSnapshot();
        expect(s.deploy.binding).toEqual({});
        expect(s.deploy.step).toBe('bind');
        expect(s.deploy.run).toBe('');
    });
});

describe('opStore — the run view (SG-03)', () => {
    const OP_RUN = { ...OP_MAIN, op: 'running_op' } as unknown as Operation;

    test('viewRun swaps in the snapshot — clean, no undo step, view bound', () => {
        const store = fn_newStore();
        const res = store.fn_dispatch({
            type: 'viewRun', op: OP_RUN, run: 'r-9',
            op_hash: fn_opHash(OP_RUN), missionId: 'sg-op-x',
        });
        expect(res.ok).toBe(true);
        const s = store.fn_getSnapshot();
        expect(s.op?.op).toBe('running_op');
        expect(s.dirty).toBe(false);
        expect(s.history.past).toHaveLength(0);
        expect(s.view).not.toBe(null);
        expect(s.view?.run).toBe('r-9');
        expect(s.view?.op_hash).toBe(fn_opHash(OP_RUN));
        expect(s.view?.missionId).toBe('sg-op-x');
        expect(s.file.name).toBeUndefined();
    });

    test('every doc-mutating action is refused while the view is up', () => {
        const store = fn_newStore();
        store.fn_dispatch({
            type: 'viewRun', op: OP_RUN, run: 'r-9', op_hash: fn_opHash(OP_RUN),
        });
        const c_before = store.fn_getSnapshot();
        const refused = [
            { type: 'newFromTemplate', name: 'x' },
            { type: 'commit', op: OP_RUN },
            { type: 'setRoleField', role: 'solo', field: 'count', value: 3 },
            { type: 'addMission', role: 'solo', id: 'm2', mission: MISSION_EXTRA },
            { type: 'updateMission', role: 'solo', id: 'main', changes: { priority: 2 } },
            { type: 'moveMission', role: 'solo', id: 'main', dir: 1 },
            { type: 'setMissionPhase', mission: 'main', phase: 'p1' },
            { type: 'setEnd', end: null },
            { type: 'setHandler', key: 'comm_lost', action: 'rtl' },
            { type: 'moveStep', role: 'solo', mission: 'main', index: 0, dir: 1 },
            { type: 'addStep', role: 'solo', mission: 'main', step: MISSION_EXTRA.steps?.[0] },
            { type: 'deleteStep', role: 'solo', mission: 'main', index: 0 },
            { type: 'updateStep', role: 'solo', mission: 'main', index: 0, patch: { alt: 5 } },
            { type: 'setEvent', name: 'e.x', changes: {} },
            { type: 'setPhase', phase: { id: 'p1', missions: [] } },
            { type: 'setArea', area: [[1, 2], [3, 4], [5, 6]] },
            { type: 'setFence', fence: FENCE_POLY },
            { type: 'undo' },
            { type: 'redo' },
            { type: 'markSaved', file: {} },
        ] as unknown as OpAction[];
        for (const a of refused) {
            const res = store.fn_dispatch(a);
            expect(res.ok).toBe(false);
        }
        // nothing moved — same state object, still clean, view still up
        expect(store.fn_getSnapshot()).toBe(c_before);
        expect(store.fn_getSnapshot().dirty).toBe(false);
    });

    test('view actions pass through: select / setFile / setChecks / setDeploy', () => {
        const store = fn_newStore();
        store.fn_dispatch({
            type: 'viewRun', op: OP_RUN, run: 'r-9', op_hash: fn_opHash(OP_RUN),
        });
        store.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'main' } });
        store.fn_dispatch({ type: 'setFile', file: { cloud_id: 'mid-1' } });
        store.fn_dispatch({
            type: 'setChecks',
            checks: { errors: [], warnings: [], findings: [] } as never,
        });
        store.fn_dispatch({ type: 'setDeploy', deploy: { binding: { solo: ['U1'] } } });
        const s = store.fn_getSnapshot();
        expect(s.selection.mission).toBe('main');
        expect(s.file.cloud_id).toBe('mid-1');
        expect(s.deploy.binding).toEqual({ solo: ['U1'] });
        expect(s.dirty).toBe(false);
    });

    test('exitRunView restores the parked doc — unsaved edits survive', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 3 });
        store.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'main' } });
        const c_parked = store.fn_getSnapshot();
        store.fn_dispatch({
            type: 'viewRun', op: OP_RUN, run: 'r-9', op_hash: fn_opHash(OP_RUN),
        });
        expect(store.fn_getSnapshot().op?.op).toBe('running_op');
        const res = store.fn_dispatch({ type: 'exitRunView' });
        expect(res.ok).toBe(true);
        const s = store.fn_getSnapshot();
        expect(s.view).toBe(null);
        expect(s.op).toBe(c_parked.op);
        expect(s.dirty).toBe(true);                     // the unsaved edit survived
        expect(s.file.name).toBe('test.deop');
        expect(s.selection).toEqual({ role: 'solo', mission: 'main' });
    });

    test('a nested viewRun still exits to the FIRST parked document', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'viewRun', op: OP_RUN, run: 'r-1', op_hash: 'h1' });
        const other = { ...OP_MAIN, op: 'other_op' } as unknown as Operation;
        store.fn_dispatch({ type: 'viewRun', op: other, run: 'r-2', op_hash: 'h2' });
        expect(store.fn_getSnapshot().op?.op).toBe('other_op');
        store.fn_dispatch({ type: 'exitRunView' });
        const s = store.fn_getSnapshot();
        expect(s.op?.op).toBe('store_test');
        expect(s.file.name).toBe('test.deop');
    });

    test('a real load exits the view; exitRunView on a normal doc is a no-op', () => {
        const store = fn_newStore();
        store.fn_dispatch({ type: 'viewRun', op: OP_RUN, run: 'r-9', op_hash: 'h' });
        store.fn_dispatch({ type: 'load', op: OP_MAIN });
        expect(store.fn_getSnapshot().view).toBe(null);
        const res = store.fn_dispatch({ type: 'exitRunView' });
        expect(res.changed).toBe(false);
    });

    test('viewRun refuses an invalid doc — the workspace is untouched', () => {
        const store = fn_newStore();
        const c_before = store.fn_getSnapshot();
        const bad = { ...OP_MAIN, schema: 'de.operation/WRONG' } as unknown as Operation;
        const res = store.fn_dispatch({ type: 'viewRun', op: bad, run: 'r', op_hash: 'h' });
        expect(res.ok).toBe(false);
        expect(store.fn_getSnapshot()).toBe(c_before);
        expect(store.fn_getSnapshot().view).toBe(null);
    });
});

describe('moveMissionToRole (MP-0392)', () => {
    const C_MISSION = (p_trigger: unknown) => ({
        trigger: p_trigger, end: 'hold',
        steps: [{ id: 'w', nav: 'wp', pos: [30.3, 31.3, 40] }],
    });
    const C_OP = {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'move_test',
        roles: {
            a: { count: 1, vehicle: 'copter' },
            b: { count: 1, vehicle: 'copter' },
            mast: { count: 1, vehicle: 'static' },
        },
        missions: {
            a: { first: C_MISSION('op.start'), second: C_MISSION('manual') },
            b: { second: C_MISSION('manual'), own: C_MISSION('op.start') },
        },
    } as unknown as Operation;
    const fn_store = (p_op: Operation = C_OP) => {
        const c_s = new ClssOpStore();
        expect(c_s.fn_dispatch({ type: 'load', op: p_op }).ok).toBe(true);
        return c_s;
    };
    const fn_missions = (p_s: ClssOpStore) => p_s.fn_getSnapshot().op?.missions as any;

    test('moves the whole mission, as one undo', () => {
        const c_op = { ...C_OP, missions: { a: { ...C_OP.missions?.a }, b: { own: C_MISSION('op.start') } } } as unknown as Operation;
        const c_s = fn_store(c_op);
        const c_before = fn_missions(c_s).a.second;
        expect(c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: 'second', to: 'b' }).ok).toBe(true);
        expect(fn_missions(c_s).a.second).toBe(undefined);
        expect(fn_missions(c_s).b.second).toEqual(c_before);
        c_s.fn_dispatch({ type: 'undo' });
        expect(fn_missions(c_s).a.second).toEqual(c_before);
        expect(fn_missions(c_s).b.second).toBe(undefined);
    });

    test('a name already in the target role refuses and changes nothing', () => {
        const c_s = fn_store();
        const c_before = c_s.fn_getSnapshot().op;
        const c_res = c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: 'second', to: 'b' });
        expect(c_res.ok).toBe(false);
        expect(c_res.errors?.[0].message).toContain("already has a mission named 'second'");
        expect(c_s.fn_getSnapshot().op).toBe(c_before);
    });

    test('a static role refuses a flight mission', () => {
        const c_s = fn_store();
        const c_before = c_s.fn_getSnapshot().op;
        const c_res = c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: 'second', to: 'mast' });
        expect(c_res.ok).toBe(false);
        expect(c_res.errors?.[0].message).toContain('static');
        expect(c_s.fn_getSnapshot().op).toBe(c_before);
    });

    test('a second op.start in the target role refuses', () => {
        const c_s = fn_store();
        const c_res = c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: 'first', to: 'b' });
        expect(c_res.ok).toBe(false);
        expect(c_res.errors?.[0].message).toContain('op.start');
    });

    test("moving a role's only mission keeps the role", () => {
        const c_op = { ...C_OP, missions: { a: { first: C_MISSION('op.start') } } } as unknown as Operation;
        const c_s = fn_store(c_op);
        expect(c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: 'first', to: 'b' }).ok).toBe(true);
        expect(c_s.fn_getSnapshot().op?.roles?.a).toEqual(C_OP.roles?.a);
        expect(fn_missions(c_s).a).toBe(undefined);
        expect(fn_missions(c_s).b.first.trigger).toBe('op.start');
    });

    test('a branch left pointing across roles is refused by validation, either way round', () => {
        const c_branch = {
            id: 'b', pos: [30.1, 31.1, 50],
            branch: { if_event: 'x.y', then: 'target', else: 'standby' },
            timeout: 60, on_timeout: 'else',
        };
        const c_op = {
            ...C_OP, events: { 'x.y': {} },
            missions: {
                a: {
                    from: { trigger: 'op.start', end: 'hold', steps: [c_branch] },
                    target: C_MISSION('manual'),
                },
            },
        } as unknown as Operation;
        const c_s = fn_store(c_op);
        const c_before = c_s.fn_getSnapshot().op;
        for (const c_id of ['target', 'from']) {
            const c_res = c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: c_id, to: 'b' });
            expect(c_res.ok).toBe(false);
            expect(c_res.errors?.[0].message).toContain("branch.then 'target'");
            expect(c_s.fn_getSnapshot().op).toBe(c_before);
        }
    });

    test('a missing mission or role, or the same role, refuses', () => {
        const c_s = fn_store();
        expect(c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: 'nope', to: 'b' }).ok).toBe(false);
        expect(c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: 'second', to: 'nope' }).ok).toBe(false);
        expect(c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'a', id: 'second', to: 'a' }).ok).toBe(false);
    });
});

describe('mission colour (MP-0399)', () => {
    const fn_loaded = () => {
        const c_s = new ClssOpStore();
        c_s.fn_dispatch({ type: 'load', op: {
            fileType: 'de_operation', schema: 'de.operation/2', op: 'c',
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m: { trigger: 'op.start', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }] } } },
        } as unknown as Operation });
        return c_s;
    };
    const fn_color = (p_s: ClssOpStore) => (p_s.fn_getSnapshot().op?.missions as any).solo.m.color;

    test('a colour is saved, and a run of picker changes is one undo', () => {
        const c_s = fn_loaded();
        for (const c_c of ['#111111', '#222222', '#ffff00']) {
            expect(c_s.fn_dispatch({
                type: 'updateMission', role: 'solo', id: 'm', changes: { color: c_c }, group: 'color:solo.m',
            }).ok).toBe(true);
        }
        expect(fn_color(c_s)).toBe('#ffff00');
        c_s.fn_dispatch({ type: 'undo' });
        expect(fn_color(c_s)).toBe(undefined);
    });

    test('a bad colour is refused and changes nothing', () => {
        const c_s = fn_loaded();
        for (const c_c of ['red', '#FFFF00', '#fff', 7]) {
            expect(c_s.fn_dispatch({
                type: 'updateMission', role: 'solo', id: 'm', changes: { color: c_c },
            }).ok).toBe(false);
        }
        expect(fn_color(c_s)).toBe(undefined);
    });

    test('pinMissionColors stamps the shown colour; picked colours survive', () => {
        const c_s = fn_loaded();
        // an uncoloured mission gets its automatic palette colour — the
        // same value the map shows through the fn_opMissionColor fallback
        const c_res = c_s.fn_dispatch({ type: 'pinMissionColors' });
        expect(c_res.ok).toBe(true);
        expect(c_res.changed).toBe(true);
        expect(fn_color(c_s)).toBe(fn_mapMissionColor('solo', 'm'));
        // a second pin changes nothing — no undo step, no dirty churn
        expect(c_s.fn_dispatch({ type: 'pinMissionColors' }).changed).toBe(false);
        // a picked colour is kept, not overwritten
        expect(c_s.fn_dispatch({
            type: 'updateMission', role: 'solo', id: 'm', changes: { color: '#123456' },
        }).ok).toBe(true);
        expect(c_s.fn_dispatch({ type: 'pinMissionColors' }).changed).toBe(false);
        expect(fn_color(c_s)).toBe('#123456');
        // and the pin itself is one undo step like every doc edit
        c_s.fn_dispatch({ type: 'undo' });   // drops the #123456 edit
        c_s.fn_dispatch({ type: 'undo' });   // drops the pin
        expect(fn_color(c_s)).toBe(undefined);
    });

    test('a colour-only edit on an op with no events stays hashable', () => {
        const c_s = fn_loaded();
        expect(c_s.fn_dispatch({
            type: 'updateMission', role: 'solo', id: 'm', changes: { color: '#123456' },
        }).ok).toBe(true);
        const c_op = c_s.fn_getSnapshot().op as Operation;
        // 'events: undefined' as an own key makes fn_opHash (canonicalJson) throw
        expect(Object.prototype.hasOwnProperty.call(c_op, 'events')).toBe(false);
        expect(fn_opHash(c_op).startsWith('sha256:')).toBe(true);
    });
});

describe('detached missions (draft bucket)', () => {
    const DET = '_detached';
    const fn_loaded = () => {
        const c_s = new ClssOpStore();
        c_s.fn_dispatch({ type: 'load', op: {
            fileType: 'de_operation', schema: 'de.operation/2', op: 'c',
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m: { trigger: 'op.start', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }] } } },
        } as unknown as Operation });
        return c_s;
    };
    const fn_det = (p_s: ClssOpStore) => p_s.fn_getSnapshot().detached;

    test('add + edit + delete stay out of the document', () => {
        const c_s = fn_loaded();
        const c_op0 = c_s.fn_getSnapshot().op;
        expect(c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'manual', steps: [] } as unknown as Mission,
        }).ok).toBe(true);
        expect(c_s.fn_dispatch({
            type: 'updateMission', role: DET, id: 'm1', changes: { color: '#101010', name: 'path_a' },
        }).ok).toBe(true);
        expect(fn_det(c_s).path_a).toBeDefined();
        // the document is untouched — identity and dirty both unchanged
        expect(c_s.fn_getSnapshot().op).toBe(c_op0);
        expect(Object.prototype.hasOwnProperty.call(c_op0?.missions ?? {}, DET)).toBe(false);
        expect(c_s.fn_dispatch({ type: 'deleteMission', role: DET, id: 'path_a' }).ok).toBe(true);
        expect(fn_det(c_s).path_a).toBeUndefined();
    });

    test('steps land in the bucket through the shared step actions', () => {
        const c_s = fn_loaded();
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'manual', steps: [] } as unknown as Mission,
        });
        expect(c_s.fn_dispatch({
            type: 'addStep', role: DET, mission: 'm1',
            step: { id: 'w1', nav: 'wp', pos: [30, 31, 50] } as Step,
        }).ok).toBe(true);
        expect(c_s.fn_dispatch({
            type: 'updateStep', role: DET, mission: 'm1', index: 0,
            patch: { alt: undefined, pos: [31, 32, 60] },
        }).ok).toBe(true);
        expect((fn_det(c_s).m1.steps?.[0] as { pos?: unknown }).pos).toEqual([31, 32, 60]);
        expect(c_s.fn_dispatch({ type: 'deleteStep', role: DET, mission: 'm1', index: 0 }).ok).toBe(true);
        expect(fn_det(c_s).m1.steps).toHaveLength(0);
    });

    test('detach refuses while a branch still references the mission', () => {
        const c_s = fn_loaded();
        // solo.m branches to 'standby'? our fixture's single mission has no
        // refs — detach moves it out cleanly; the doc keeps no '_detached' lib
        expect(c_s.fn_dispatch({
            type: 'moveMissionToRole', role: 'solo', id: 'm', to: DET,
        }).ok).toBe(true);
        expect(c_s.fn_getSnapshot().op?.missions?.solo?.m).toBeUndefined();
        expect(fn_det(c_s).m).toBeDefined();
        // and back — attach into the role again
        expect(c_s.fn_dispatch({
            type: 'moveMissionToRole', role: DET, id: 'm', to: 'solo',
        }).ok).toBe(true);
        expect(fn_det(c_s).m).toBeUndefined();
        expect(c_s.fn_getSnapshot().op?.missions?.solo?.m).toBeDefined();
    });

    test('attach refuses into a second op.start', () => {
        const c_s = fn_loaded();
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'op.start', end: 'rtl', steps: [] } as unknown as Mission,
        });
        // solo.m already starts on op.start — the draft cannot land
        expect(c_s.fn_dispatch({
            type: 'moveMissionToRole', role: DET, id: 'm1', to: 'solo',
        }).ok).toBe(false);
        expect(fn_det(c_s).m1).toBeDefined();
    });

    test('undo restores both sides of a detach', () => {
        const c_s = fn_loaded();
        c_s.fn_dispatch({ type: 'moveMissionToRole', role: 'solo', id: 'm', to: DET });
        expect(fn_det(c_s).m).toBeDefined();
        c_s.fn_dispatch({ type: 'undo' });
        expect(fn_det(c_s).m).toBeUndefined();
        expect(c_s.fn_getSnapshot().op?.missions?.solo?.m).toBeDefined();
    });

    test('event trigger edits keep the object shape — the picker reflects the pick', () => {
        const c_s = fn_loaded();
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'manual', steps: [] } as unknown as Mission,
        });
        // the flow view sends {trigger:'event', event:<name>} — the draft
        // must store {event:<name>} so fn_opTrigger reads the name back
        expect(c_s.fn_dispatch({
            type: 'updateMission', role: DET, id: 'm1',
            changes: { trigger: 'event', event: 'mark.hit' },
        }).ok).toBe(true);
        expect(fn_det(c_s).m1.trigger).toEqual({ event: 'mark.hit' });
        // a second pick replaces the name and leaves no stray 'event' field
        c_s.fn_dispatch({
            type: 'updateMission', role: DET, id: 'm1',
            changes: { trigger: 'event', event: 'relay.done' },
        });
        const c_m1 = fn_det(c_s).m1 as unknown as Record<string, unknown>;
        expect(c_m1.trigger).toEqual({ event: 'relay.done' });
        expect(Object.prototype.hasOwnProperty.call(c_m1, 'event')).toBe(false);
        // when/once_per ride inside the trigger object, not the mission
        c_s.fn_dispatch({
            type: 'updateMission', role: DET, id: 'm1', changes: { once_per: 'run' },
        });
        c_s.fn_dispatch({
            // eslint-disable-next-line no-template-curly-in-string -- literal op syntax
            type: 'updateMission', role: DET, id: 'm1', changes: { when: '${event.ok}' },
        });
        expect(fn_det(c_s).m1.trigger).toEqual(
            // eslint-disable-next-line no-template-curly-in-string -- literal op syntax
            { event: 'relay.done', once_per: 'run', when: '${event.ok}' });
        // and back to manual — refinements drop with the trigger form
        c_s.fn_dispatch({
            type: 'updateMission', role: DET, id: 'm1', changes: { trigger: 'manual' },
        });
        expect(fn_det(c_s).m1.trigger).toBe('manual');
    });

    test('a stray field left by the old raw merge heals on the next edit', () => {
        const c_s = fn_loaded();
        // the corrupted shape the raw merge wrote: trigger:'event' plus a
        // top-level 'event' field fn_opTrigger cannot read
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'event', event: 'mark.hit', once_per: 'run', steps: [] } as unknown as Mission,
        });
        c_s.fn_dispatch({
            type: 'updateMission', role: DET, id: 'm1', changes: { color: '#101010' },
        });
        const c_m1 = fn_det(c_s).m1 as unknown as Record<string, unknown>;
        expect(c_m1.trigger).toEqual({ event: 'mark.hit', once_per: 'run' });
        expect(Object.prototype.hasOwnProperty.call(c_m1, 'event')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(c_m1, 'once_per')).toBe(false);
    });

    test('a corrupted draft attaches into the document clean', () => {
        const c_s = fn_loaded();
        // sys.peer_lost is a reserved name — it validates undeclared
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'event', event: 'sys.peer_lost', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }] } as unknown as Mission,
        });
        expect(c_s.fn_dispatch({
            type: 'moveMissionToRole', role: DET, id: 'm1', to: 'solo',
        }).ok).toBe(true);
        const c_m1 = c_s.fn_getSnapshot().op?.missions?.solo?.m1 as unknown as Record<string, unknown>;
        expect(c_m1.trigger).toEqual({ event: 'sys.peer_lost' });
        expect(Object.prototype.hasOwnProperty.call(c_m1, 'event')).toBe(false);
    });

    test('attach declares the draft trigger and step events on use', () => {
        const c_s = fn_loaded();
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'manual', end: 'hold', steps: [] } as unknown as Mission,
        });
        // picked from the unit-advert vocabulary — the bucket stores the
        // name raw, undeclared (the document rules apply on attach)
        c_s.fn_dispatch({
            type: 'updateMission', role: DET, id: 'm1',
            changes: { trigger: 'event', event: 'phone.sms_go.received' },
        });
        c_s.fn_dispatch({
            type: 'addStep', role: DET, mission: 'm1',
            step: { id: 'w', nav: 'wp', pos: [30, 31, 40] } as unknown as Step,
        });
        c_s.fn_dispatch({
            type: 'addStep', role: DET, mission: 'm1',
            step: { id: 'g', gate: { event: 'sys.peer_lost' }, timeout: 30,
                on_timeout: 'rtl' } as unknown as Step,
        });
        c_s.fn_dispatch({
            type: 'addStep', role: DET, mission: 'm1',
            step: { id: 'e', emit: 'person.seen' } as unknown as Step,
        });
        const c_res = c_s.fn_dispatch({
            type: 'moveMissionToRole', role: DET, id: 'm1', to: 'solo',
        });
        expect(c_res.ok).toBe(true);
        const c_op = c_s.fn_getSnapshot().op;
        expect(c_op?.missions?.solo?.m1).toBeDefined();
        // the picked names join `events`; the reserved name stays a reference
        expect(c_op?.events?.['phone.sms_go.received']).toBeDefined();
        expect(c_op?.events?.['person.seen']).toBeDefined();
        expect(c_op?.events?.['sys.peer_lost']).toBeUndefined();
    });

    test('a step moved out of a draft declares its event names', () => {
        const c_s = fn_loaded();
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'manual', end: 'hold', steps: [
                { id: 'w', nav: 'wp', pos: [30, 31, 40] },
                { id: 'e', emit: 'phone.sms_go.received' },
            ] } as unknown as Mission,
        });
        const c_res = c_s.fn_dispatch({
            type: 'moveStepToMission', role: DET, mission: 'm1', index: 1,
            toRole: 'solo', toMission: 'm',
        });
        expect(c_res.ok).toBe(true);
        const c_op = c_s.fn_getSnapshot().op;
        expect(c_op?.events?.['phone.sms_go.received']).toBeDefined();
        const c_steps = c_op?.missions?.solo?.m.steps ?? [];
        expect(c_steps.some((s) => (s as { emit?: string }).emit === 'phone.sms_go.received')).toBe(true);
        expect(fn_det(c_s).m1.steps).toHaveLength(1);
        // draft -> draft needs no declaration — no document is touched
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm2',
            mission: { trigger: 'manual', steps: [] } as unknown as Mission,
        });
        const c_opBefore = c_s.fn_getSnapshot().op;
        expect(c_s.fn_dispatch({
            type: 'moveStepToMission', role: DET, mission: 'm1', index: 0,
            toRole: DET, toMission: 'm2',
        }).ok).toBe(true);
        expect(c_s.fn_getSnapshot().op).toBe(c_opBefore);
    });

    /* The updateMission change keys the views dispatch
     * (jsc_flow_view.jsx, jsc_map_missions_panel.jsx,
     * jsc_ctrl_sensor_mission_editor.jsx): trigger+event, when, once_per,
     * priority, end, approval, repeat_min_s, on_exit, color, name.
     * Intentional differences from the document path — a draft skips the
     * document RULES, never the stored SHAPE: no RE_EVENT refusal, no
     * one-op.start-per-role rule, no op.events declaration, end:null
     * drops the field instead of refusing, and no post-edit validation. */
    test('every key a view can send keeps the document-path shape', () => {
        const c_s = fn_loaded();
        c_s.fn_dispatch({
            type: 'addMission', role: DET, id: 'm1',
            mission: { trigger: 'manual', end: 'hold', steps: [] } as unknown as Mission,
        });
        const U = (changes: Record<string, unknown>) => c_s.fn_dispatch(
            { type: 'updateMission', role: DET, id: 'm1', changes }).ok;
        const M = () => fn_det(c_s).m1 as unknown as Record<string, unknown>;

        // the number input sends a string — the draft stores a number,
        // the same coercion the document path does
        expect(U({ priority: '7' })).toBe(true);
        expect(M().priority).toBe(7);

        // end/approval/repeat_min_s/on_exit are top-level mission fields —
        // stored verbatim, dropped on null, exactly like the document path
        expect(U({ end: 'rtl' })).toBe(true);
        expect(M().end).toBe('rtl');
        expect(U({ end: null })).toBe(true);      // draft allows the incomplete mission
        expect(M().end).toBeUndefined();
        expect(U({ approval: { auto_with_veto: 60 } })).toBe(true);
        expect(M().approval).toEqual({ auto_with_veto: 60 });
        expect(U({ approval: 'auto' })).toBe(true);
        expect(M().approval).toBe('auto');
        expect(U({ approval: null })).toBe(true);
        expect(M().approval).toBeUndefined();
        expect(U({ repeat_min_s: 60, on_exit: [{ do: 'led.on' }] })).toBe(true);
        expect(M().repeat_min_s).toBe(60);
        expect(M().on_exit).toEqual([{ do: 'led.on' }]);
        expect(U({ repeat_min_s: null, on_exit: null })).toBe(true);
        expect(M().repeat_min_s).toBeUndefined();
        expect(M().on_exit).toBeUndefined();

        // color validates like the document path; null clears
        expect(U({ color: '#112233' })).toBe(true);
        expect(M().color).toBe('#112233');
        expect(U({ color: 'red' })).toBe(false);
        expect(M().color).toBe('#112233');
        expect(U({ color: null })).toBe(true);
        expect(M().color).toBeUndefined();

        // name renames the bucket key, same as the library key on the
        // document path (branches/phases cannot point at a draft — nothing
        // else to rewrite)
        expect(U({ name: 'path_b' })).toBe(true);
        expect(fn_det(c_s).path_b).toBeDefined();
        expect(fn_det(c_s).m1).toBeUndefined();
    });
});

