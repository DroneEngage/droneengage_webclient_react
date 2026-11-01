/**
 * TASK-09 — js_operation load/import/compile round trip.
 * A golden op loads, compiles against a role/vehicle binding, and exports
 * back to identical text; broken input surfaces path-addressed errors.
 */

import { js_operation } from '../js_operation.js';
import minimalOp from '../../core/mission/test/__golden__/minimal.op.json';
import opReference from '../../core/mission/test/__golden__/op_reference.op.json';
import opReferencePkg from '../../core/mission/test/__golden__/op_reference.pkg.json';
import fixtureA from './__fixtures__/de_v1_A_legacy.json';
import stickyFactOp from '../../core/mission/test/__golden__/sticky_fact.op.json';

beforeEach(() => js_operation.fn_clear());

describe('js_operation — load', () => {
    it('loads a golden op and exports identical JSON', () => {
        const res = js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        // _test is a fixture key — validate warns, does not fail
        expect(res.ok).toBe(true);
        expect(js_operation.m_operation).not.toBeNull();
        expect(JSON.parse(js_operation.fn_exportText())).toEqual(minimalOp);
    });

    it('rejects non-JSON with a message', () => {
        const res = js_operation.fn_loadFromText('{not json');
        expect(res.ok).toBe(false);
        expect(res.errors[0].message).toContain('not valid JSON');
        expect(js_operation.m_operation).toBeNull();
    });

    it('imports a v1 de_plan file as an op mission (MP-0363)', () => {
        const res = js_operation.fn_loadFromText(JSON.stringify(fixtureA), 'legacy_a.de');
        expect(res.ok).toBe(true);
        const c_op = js_operation.m_operation;
        expect(c_op).not.toBeNull();
        expect(c_op.op).toBe('legacy_a');
        // the importer lands the plan as missions.solo.main (TASK-07)
        expect(c_op.missions.solo.main).not.toBeUndefined();
        expect(c_op.missions.solo.main.steps.length).toBeGreaterThan(0);
    });

    it('still rejects docs that are neither de_operation nor de_plan', () => {
        const res = js_operation.fn_loadFromText(JSON.stringify({ fileType: 'de_journal' }));
        expect(res.ok).toBe(false);
        expect(res.errors[0].path).toBe('fileType');
    });

    it('reports path-addressed errors for a broken op', () => {
        const broken = JSON.parse(JSON.stringify(minimalOp));
        delete broken._test;
        broken.missions.solo.main.steps[2] = { id: 'e', emit: 'not.declared' };
        const res = js_operation.fn_loadFromText(JSON.stringify(broken));
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.path === 'missions.solo.main.steps[2].emit')).toBe(true);
    });
});

describe('js_operation — compile', () => {
    it('compiles op_reference to the golden package', () => {
        // the golden pkg's op_hash covers the doc minus the fixture-only
        // _test/_note keys (golden.test.ts fn_opDoc) — strip them the same way
        const c_doc = Object.assign({}, opReference);
        delete c_doc._test;
        delete c_doc._note;
        const res = js_operation.fn_loadFromText(JSON.stringify(c_doc));
        expect(res.ok).toBe(true);
        const c = js_operation.fn_compile('cam_scout', 'copter');
        expect(c.ok).toBe(true);
        expect(c.package.hash).toBe(opReferencePkg.hash);
        expect(c.package.fc_items.length).toBe(15);
        expect(Object.keys(c.package.missions)).toEqual(['wide_search', 'orbit_track']);
    });

    it('fails politely when nothing is loaded', () => {
        const c = js_operation.fn_compile('solo', 'copter');
        expect(c.ok).toBe(false);
        expect(c.errors[0].message).toBe('no operation loaded');
    });
});

describe('js_operation — import current mission', () => {
    it('converts a v1 de_plan export into a compilable op', () => {
        const fakeMission = { fn_exportToDE_V1: () => JSON.stringify(fixtureA) };
        const res = js_operation.fn_importCurrentMission(fakeMission, null);
        expect(res.ok).toBe(true);
        expect(js_operation.m_source).toBe('editor mission');
        const c = js_operation.fn_compile('solo', 'copter');
        expect(c.ok).toBe(true);
        expect(js_operation.fn_roles()).toEqual(['solo']);
    });

    it('fails politely with no mission', () => {
        const res = js_operation.fn_importCurrentMission(null, null);
        expect(res.ok).toBe(false);
        expect(res.errors[0].message).toContain('no mission');
    });
});

describe('js_operation — add mission to op', () => {
    const fakeMission = { fn_exportToDE_V1: () => JSON.stringify(fixtureA) };

    it('adopts the imported mission under the given name when no op is loaded', () => {
        const res = js_operation.fn_importMissionIntoOperation(fakeMission, null, '', 'survey_a');
        expect(res.ok).toBe(true);
        const m = js_operation.m_operation.missions.solo;
        expect(Object.keys(m)).toEqual(['survey_a']);
        expect(m.survey_a.trigger).toBe('op.start');
        expect(js_operation.m_operation.op).toBe('survey_a');
    });

    it('merges into the loaded op with a manual trigger and still compiles', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        const res = js_operation.fn_importMissionIntoOperation(fakeMission, null, 'solo', 'survey_b');
        expect(res.ok).toBe(true);
        const m = js_operation.m_operation.missions.solo;
        expect(Object.keys(m)).toEqual(['main', 'survey_b']);
        expect(m.main.trigger).toBe('op.start');
        expect(m.survey_b.trigger).toBe('manual');
        const c = js_operation.fn_compile('solo', 'copter');
        expect(c.ok).toBe(true);
        expect(Object.keys(c.package.missions)).toEqual(['main', 'survey_b']);
    });

    it('rejects a duplicate mission name without touching the op', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        const res = js_operation.fn_importMissionIntoOperation(fakeMission, null, 'solo', 'main');
        expect(res.ok).toBe(false);
        expect(res.errors[0].message).toContain('already exists');
        expect(Object.keys(js_operation.m_operation.missions.solo)).toEqual(['main']);
    });

    it('overwrites an existing mission when p_overwrite is set, keeping its trigger', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        const res = js_operation.fn_importMissionIntoOperation(fakeMission, null, 'solo', 'main', true);
        expect(res.ok).toBe(true);
        const m = js_operation.m_operation.missions.solo;
        expect(Object.keys(m)).toEqual(['main']);
        expect(m.main.trigger).toBe('op.start');   // slot's trigger kept
        const c = js_operation.fn_compile('solo', 'copter');
        expect(c.ok).toBe(true);
        expect(Object.keys(c.package.missions)).toEqual(['main']);
    });

    it('rejects bad and reserved names before importing', () => {
        expect(js_operation.fn_importMissionIntoOperation(fakeMission, null, 'solo', 'Bad-Name').ok).toBe(false);
        expect(js_operation.fn_importMissionIntoOperation(fakeMission, null, 'solo', 'standby').ok).toBe(false);
        expect(js_operation.m_operation).toBeNull();
    });

    it('fails politely with no mission', () => {
        const res = js_operation.fn_importMissionIntoOperation(null, null, 'solo', 'survey_a');
        expect(res.ok).toBe(false);
        expect(res.errors[0].message).toContain('no mission');
    });
});

describe('js_operation — merge (load another plan)', () => {
    it("merges a second op's missions under their role; each role keeps its own op.start", () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        const res = js_operation.fn_mergeFromText(JSON.stringify(opReference), 'cloud:B');
        expect(res.ok).toBe(true);
        // the returned incoming doc is untouched — it is what the map shows
        expect(res.op.missions.cam_scout.wide_search.trigger).toBe('op.start');
        const m = js_operation.m_operation.missions;
        expect(Object.keys(m.solo)).toEqual(['main']);
        expect(Object.keys(m.cam_scout)).toEqual(['wide_search', 'orbit_track']);
        expect(m.solo.main.trigger).toBe('op.start');
        // another role = another drone: it starts with the run too
        expect(m.cam_scout.wide_search.trigger).toBe('op.start');
        expect(m.cam_scout.orbit_track.trigger).toEqual({ event: 'person.candidate' });
        expect(js_operation.fn_roles()).toEqual(['solo', 'cam_scout']);
    });

    it('merging missions into the SAME role demotes the incoming op.start', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        const c_other = JSON.parse(JSON.stringify(minimalOp));
        c_other.missions.solo = { second_pass: c_other.missions.solo.main };
        const res = js_operation.fn_mergeFromText(JSON.stringify(c_other), 'cloud:C');
        expect(res.ok).toBe(true);
        const m = js_operation.m_operation.missions.solo;
        expect(m.main.trigger).toBe('op.start');
        expect(m.second_pass.trigger).toBe('manual');
    });

    it('falls back to a plain load when no op is stored', () => {
        const res = js_operation.fn_mergeFromText(JSON.stringify(minimalOp), 'file');
        expect(res.ok).toBe(true);
        expect(js_operation.m_operation).not.toBeNull();
        expect(res.op.missions.solo.main.trigger).toBe('op.start');
    });

    it('skips missions whose id already exists and warns', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        const res = js_operation.fn_mergeFromText(JSON.stringify(minimalOp));
        expect(res.ok).toBe(true);
        expect(res.warnings.some((w) => w.message.includes('already exists'))).toBe(true);
        expect(Object.keys(js_operation.m_operation.missions.solo)).toEqual(['main']);
    });

    it('merges a v1 de_plan doc as missions.solo.main (MP-0363)', () => {
        js_operation.fn_loadFromText(JSON.stringify(opReference));
        const res = js_operation.fn_mergeFromText(JSON.stringify(fixtureA), 'legacy_a.de');
        expect(res.ok).toBe(true);
        const m = js_operation.m_operation.missions;
        expect(m.solo).not.toBeUndefined();
        expect(m.solo.main).not.toBeUndefined();
        expect(m.solo.main.steps.length).toBeGreaterThan(0);
        // the original role's missions are untouched
        expect(Object.keys(m.cam_scout)).toEqual(['wide_search', 'orbit_track']);
    });

    it('surfaces import warnings when a de_plan doc cannot be imported', () => {
        const res = js_operation.fn_mergeFromText(JSON.stringify({ fileType: 'de_plan' }), 'empty.de');
        expect(res.ok).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);
    });
});

describe('js_operation — cloud id (P1F-02)', () => {
    it('a cloud load keeps the row id so a later save updates it', () => {
        const res = js_operation.fn_loadFromText(JSON.stringify(minimalOp), 'cloud:Plan One', 'mid-42');
        expect(res.ok).toBe(true);
        expect(js_operation.m_cloudId).toBe('mid-42');
        expect(js_operation.m_source).toBe('cloud:Plan One');
    });

    it('a file/editor load clears any previously kept cloud id', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp), 'cloud:X', 'mid-42');
        js_operation.fn_loadFromText(JSON.stringify(minimalOp), 'file');
        expect(js_operation.m_cloudId).toBeNull();

        js_operation.fn_loadFromText(JSON.stringify(minimalOp), 'cloud:X', 'mid-42');
        const fakeMission = { fn_exportToDE_V1: () => JSON.stringify(fixtureA) };
        js_operation.fn_importCurrentMission(fakeMission, null);
        expect(js_operation.m_cloudId).toBeNull();
    });

    it('fn_clear drops the cloud id', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp), 'cloud:X', 'mid-42');
        js_operation.fn_clear();
        expect(js_operation.m_cloudId).toBeNull();
    });
});

describe('js_operation — mission library editing', () => {
    const fakeMission = { fn_exportToDE_V1: () => JSON.stringify(fixtureA) };
    function twoMissions() {
        js_operation.fn_importMissionIntoOperation(fakeMission, null, 'solo', 'search');
        js_operation.fn_importMissionIntoOperation(fakeMission, null, 'solo', 'orbit');
    }

    it('lists missions with trigger and priority', () => {
        twoMissions();
        const l = js_operation.fn_missionList('solo');
        expect(l.map((m) => m.id)).toEqual(['search', 'orbit']);
        expect(l[0].trigger).toBe('op.start');
        expect(l[1].trigger).toBe('manual');
        expect(l[0].steps).toBeGreaterThan(0);
    });

    it('only one mission starts with the run: op.start moves, the old one turns manual', () => {
        twoMissions();
        expect(js_operation.fn_updateMission('solo', 'orbit', { trigger: 'op.start' }).ok).toBe(true);
        const l = js_operation.fn_missionList('solo');
        expect(l.find((m) => m.id === 'orbit').trigger).toBe('op.start');
        expect(l.find((m) => m.id === 'search').trigger).toBe('manual');
    });

    it('event trigger declares the event; a bad name is refused and nothing changes', () => {
        twoMissions();
        expect(js_operation.fn_updateMission('solo', 'orbit', { trigger: 'event', event: 'person.found' }).ok).toBe(true);
        expect(js_operation.m_operation.events['person.found']).toEqual({});
        expect(js_operation.fn_missionList('solo')[1]).toMatchObject({ trigger: 'event', event: 'person.found' });
        const before = js_operation.fn_exportText();
        expect(js_operation.fn_updateMission('solo', 'orbit', { trigger: 'event', event: 'nodot' }).ok).toBe(false);
        expect(js_operation.fn_exportText()).toBe(before);
    });

    it('priority must be a whole number', () => {
        twoMissions();
        expect(js_operation.fn_updateMission('solo', 'orbit', { priority: 20 }).ok).toBe(true);
        expect(js_operation.fn_missionList('solo')[1].priority).toBe(20);
        expect(js_operation.fn_updateMission('solo', 'orbit', { priority: 'x' }).ok).toBe(false);
    });

    it('rename keeps the order, refuses clashes/bad names, still compiles', () => {
        twoMissions();
        expect(js_operation.fn_updateMission('solo', 'orbit', { name: 'search' }).ok).toBe(false);
        expect(js_operation.fn_updateMission('solo', 'orbit', { name: 'Bad Name' }).ok).toBe(false);
        expect(js_operation.fn_updateMission('solo', 'orbit', { name: 'orbit_here' }).ok).toBe(true);
        expect(js_operation.fn_missionList('solo').map((m) => m.id)).toEqual(['search', 'orbit_here']);
        expect(js_operation.fn_compile('solo', 'copter').ok).toBe(true);
    });

    it('delete removes a mission but never the last one', () => {
        twoMissions();
        expect(js_operation.fn_deleteMission('solo', 'orbit').ok).toBe(true);
        expect(js_operation.fn_missionList('solo').map((m) => m.id)).toEqual(['search']);
        expect(js_operation.fn_deleteMission('solo', 'search').ok).toBe(false);
    });

    it('renames the operation', () => {
        twoMissions();
        expect(js_operation.fn_renameOperation('forest_sar').ok).toBe(true);
        expect(js_operation.m_operation.op).toBe('forest_sar');
        expect(js_operation.fn_renameOperation('Forest SAR').ok).toBe(false);
    });

    it('exports one mission as a v1 plan for the map editor', () => {
        twoMissions();
        const r = js_operation.fn_missionAsV1Plan('solo', 'orbit', 'copter');
        expect(r.errors).toEqual([]);
        expect(r.plan.fileType).toBe('de_plan');
        expect(js_operation.fn_missionAsV1Plan('solo', 'nope').errors.length).toBe(1);
    });
});

describe('js_operation — roles as parallel drones', () => {
    const fakeMission = { fn_exportToDE_V1: () => JSON.stringify(fixtureA) };
    beforeEach(() => js_operation.fn_clear());

    it('the first mission creates the op under the given role', () => {
        const res = js_operation.fn_importMissionIntoOperation(fakeMission, null, 'scout', 'search');
        expect(res.ok).toBe(true);
        expect(js_operation.fn_roles()).toEqual(['scout']);
        expect(js_operation.m_operation.missions.scout.search.trigger).toBe('op.start');
    });

    it("a second role's first mission starts with the run; its next one is manual", () => {
        js_operation.fn_importMissionIntoOperation(fakeMission, null, 'scout', 'search');
        js_operation.fn_importMissionIntoOperation(fakeMission, null, 'striker', 'attack');
        js_operation.fn_importMissionIntoOperation(fakeMission, null, 'striker', 'orbit');
        const m = js_operation.m_operation.missions;
        expect(m.scout.search.trigger).toBe('op.start');
        expect(m.striker.attack.trigger).toBe('op.start');
        expect(m.striker.orbit.trigger).toBe('manual');
        expect(js_operation.fn_compile('striker', 'copter').ok).toBe(true);
        expect(Object.keys(js_operation.m_compileResult.package.missions)).toEqual(['attack', 'orbit']);
    });

    it("deleting a role's last mission drops the role, but never the op's last mission", () => {
        js_operation.fn_importMissionIntoOperation(fakeMission, null, 'scout', 'search');
        js_operation.fn_importMissionIntoOperation(fakeMission, null, 'striker', 'attack');
        expect(js_operation.fn_deleteMission('striker', 'attack').ok).toBe(true);
        expect(js_operation.fn_roles()).toEqual(['scout']);
        expect(js_operation.fn_deleteMission('scout', 'search').ok).toBe(false);
    });

    it('renames a role together with its mission library', () => {
        js_operation.fn_importMissionIntoOperation(fakeMission, null, 'solo', 'search');
        expect(js_operation.fn_renameRole('solo', 'scout').ok).toBe(true);
        expect(js_operation.fn_roles()).toEqual(['scout']);
        expect(Object.keys(js_operation.m_operation.missions.scout)).toEqual(['search']);
        expect(js_operation.fn_renameRole('scout', 'Bad-Name').ok).toBe(false);
    });
});

describe('js_operation — sensor mission editing (SU-05)', () => {
    it('fn_addSensorMission creates a valid op + a static-bound role when none is loaded', () => {
        const res = js_operation.fn_addSensorMission('sdr_mast', 'watch', 'static');
        expect(res.ok).toBe(true);
        expect(js_operation.m_operation.roles.sdr_mast.vehicle).toBe('static');
        expect(js_operation.m_operation.missions.sdr_mast.watch.trigger).toBe('op.start');
        const l = js_operation.fn_missionList('sdr_mast');
        expect(l[0].sensor).toBe(true);
        // the seeded gate step compiles to de.package/2.1 for a static binding
        const c = js_operation.fn_compile('sdr_mast', 'static');
        expect(c.ok).toBe(true);
        expect(c.package.schema).toBe('de.package/2.1');
        expect(c.package.fc_items).toEqual([]);
    });

    it('a second sensor mission gets a manual trigger; bad/reserved names refused', () => {
        js_operation.fn_addSensorMission('solo', 'watch', 'static');
        expect(js_operation.fn_addSensorMission('solo', 'report', 'static').ok).toBe(true);
        expect(js_operation.m_operation.missions.solo.report.trigger).toBe('manual');
        expect(js_operation.fn_addSensorMission('solo', 'Bad Name', 'static').ok).toBe(false);
        expect(js_operation.fn_addSensorMission('solo', 'standby', 'static').ok).toBe(false);
        expect(Object.keys(js_operation.m_operation.missions.solo)).toEqual(['watch', 'report']);
    });

    it('fn_addStep/fn_updateStep append and patch steps; a bad patch is refused without touching the op', () => {
        js_operation.fn_addSensorMission('solo', 'watch', 'static');
        expect(js_operation.fn_addStep('solo', 'watch', { id: 'shot', do: 'camera.capture', timeout: 10, on_error: 'continue' }).ok).toBe(true);
        expect(js_operation.fn_addStep('solo', 'watch', { id: 'tell', emit: 'v1.7' }).ok).toBe(true);
        let steps = js_operation.m_operation.missions.solo.watch.steps;
        expect(steps.map((s) => s.id)).toEqual(['wait', 'shot', 'tell']);

        expect(js_operation.fn_updateStep('solo', 'watch', 0, { gate: { event: 'v1.3' }, timeout: 30 }).ok).toBe(true);
        steps = js_operation.m_operation.missions.solo.watch.steps;
        expect(steps[0].gate.event).toBe('v1.3');
        expect(steps[0].timeout).toBe(30);

        // an id pattern violation refuses the patch and keeps the stored doc
        const before = js_operation.fn_exportText();
        expect(js_operation.fn_updateStep('solo', 'watch', 1, { id: 'Bad Id' }).ok).toBe(false);
        expect(js_operation.fn_exportText()).toBe(before);
    });

    it('renaming a step repoints payload_from of later steps', () => {
        js_operation.fn_addSensorMission('solo', 'watch', 'static');
        js_operation.fn_addStep('solo', 'watch', { id: 'tell', emit: 'v1.7', payload_from: 'wait' });
        expect(js_operation.fn_updateStep('solo', 'watch', 0, { id: 'listen' }).ok).toBe(true);
        const steps = js_operation.m_operation.missions.solo.watch.steps;
        expect(steps[0].id).toBe('listen');
        expect(steps[1].payload_from).toBe('listen');
    });

    it('removing a gate step an emit still references is refused', () => {
        js_operation.fn_addSensorMission('solo', 'watch', 'static');
        js_operation.fn_addStep('solo', 'watch', { id: 'tell', emit: 'v1.7', payload_from: 'wait' });
        expect(js_operation.fn_removeStep('solo', 'watch', 0).ok).toBe(false);
        // after the emit drops its reference, the gate can go
        js_operation.fn_updateStep('solo', 'watch', 1, { payload_from: undefined });
        expect(js_operation.fn_removeStep('solo', 'watch', 0).ok).toBe(true);
        expect(js_operation.m_operation.missions.solo.watch.steps.map((s) => s.id)).toEqual(['tell']);
    });

    it('fn_moveStep reorders; a branch must stay the last step', () => {
        js_operation.fn_addSensorMission('solo', 'watch', 'static');
        js_operation.fn_addStep('solo', 'watch', { id: 'tell', emit: 'v1.7' });
        expect(js_operation.fn_moveStep('solo', 'watch', 1, -1).ok).toBe(true);
        expect(js_operation.m_operation.missions.solo.watch.steps.map((s) => s.id)).toEqual(['tell', 'wait']);
        // a valid sensor branch (on_timeout 'else'; else defaults to standby)
        expect(js_operation.fn_addStep('solo', 'watch',
            { id: 'pick', branch: { if_event: 'v1.2', then: 'standby' }, timeout: 5, on_timeout: 'else' }).ok).toBe(true);
        // moving it up leaves a step after it — unreachable — refused
        expect(js_operation.fn_moveStep('solo', 'watch', 2, -1).ok).toBe(false);
        expect(js_operation.m_operation.missions.solo.watch.steps.map((s) => s.id)).toEqual(['tell', 'wait', 'pick']);
    });

    it('fn_updateMission edits end / repeat_min_s / on_exit', () => {
        js_operation.fn_addSensorMission('solo', 'watch', 'static');
        expect(js_operation.fn_updateMission('solo', 'watch', { end: 'repeat', repeat_min_s: 10 }).ok).toBe(true);
        const m = js_operation.m_operation.missions.solo.watch;
        expect(m.end).toBe('repeat');
        expect(m.repeat_min_s).toBe(10);
        expect(js_operation.fn_updateMission('solo', 'watch', { on_exit: [{ do: 'camera.capture' }] }).ok).toBe(true);
        expect(js_operation.m_operation.missions.solo.watch.on_exit).toEqual([{ do: 'camera.capture' }]);
        // end is required — null is refused
        expect(js_operation.fn_updateMission('solo', 'watch', { end: null }).ok).toBe(false);
    });

    it("end 'repeat' needs a gate/branch step; removing the last step is refused", () => {
        js_operation.fn_addSensorMission('solo', 'watch', 'static');
        js_operation.fn_addStep('solo', 'watch', { id: 'shot', do: 'camera.capture' });
        js_operation.fn_removeStep('solo', 'watch', 0);
        expect(js_operation.m_operation.missions.solo.watch.steps.map((s) => s.id)).toEqual(['shot']);
        // a do-only mission cannot loop
        expect(js_operation.fn_updateMission('solo', 'watch', { end: 'repeat' }).ok).toBe(false);
        // removing the only step would empty the mission — refused
        expect(js_operation.fn_removeStep('solo', 'watch', 0).ok).toBe(false);
        expect(js_operation.m_operation.missions.solo.watch.steps).toHaveLength(1);
    });
});

describe('js_operation — P4F-01 event facts', () => {
    it('fn_eventList reports persist/fact/target per declared event', () => {
        const res = js_operation.fn_loadFromText(JSON.stringify(stickyFactOp));
        expect(res.ok).toBe(true);
        const list = js_operation.fn_eventList();
        expect(list.map((e) => e.name)).toEqual(['target.found', 'see.person', 'go.now']);
        expect(list.find((e) => e.name === 'target.found')).toMatchObject(
            { persist: 'run', fact: true, payload: { pos: 'geo', conf: 'number' } });
        expect(list.find((e) => e.name === 'see.person')).toMatchObject({ fact: true, target: 'person' });
        expect(list.find((e) => e.name === 'go.now')).toMatchObject({ persist: 'ttl', fact: false, ttl_s: 60 });
    });

    it('fn_updateEvent toggles persist and refuses an invalid fact', () => {
        js_operation.fn_loadFromText(JSON.stringify(stickyFactOp));
        // a signal becomes a fact — but must declare a payload first
        expect(js_operation.fn_updateEvent('go.now', { persist: 'run' }).ok).toBe(false);
        // declare the payload through the same edit path the panel uses
        expect(js_operation.fn_updateEvent('go.now', { payload: { conf: 'number' } }).ok).toBe(true);
        expect(js_operation.m_operation.events['go.now'].payload).toEqual({ conf: 'number' });
        expect(js_operation.fn_updateEvent('go.now', { persist: 'run' }).ok).toBe(true);
        expect(js_operation.m_operation.events['go.now'].persist).toBe('run');
        // null drops the key — back to the 'ttl' signal
        expect(js_operation.fn_updateEvent('go.now', { persist: null }).ok).toBe(true);
        expect(js_operation.m_operation.events['go.now'].persist).toBeUndefined();
        // payload:null undeclares it — the event is a signal again, no payload needed
        expect(js_operation.fn_updateEvent('go.now', { payload: null }).ok).toBe(true);
        expect(js_operation.m_operation.events['go.now'].payload).toBeUndefined();
        // a non-object payload and an unknown payload type are both refused
        expect(js_operation.fn_updateEvent('go.now', { payload: 'conf' }).ok).toBe(false);
        expect(js_operation.fn_updateEvent('go.now', { payload: { conf: 'float' } }).ok).toBe(false);
        // persist:'ttl' on a detection is refused — detections are facts
        expect(js_operation.fn_updateEvent('see.person', { persist: 'ttl' }).ok).toBe(false);
        // undeclared name
        expect(js_operation.fn_updateEvent('ghost.event', { persist: 'run' }).ok).toBe(false);
    });
});

describe('js_operation — when payload suggestions', () => {
    it('reads payload fields from event.p, not the envelope', () => {
        const vals = js_operation.fn_eventPayloadSuggestions('sys.target_new').map((x) => x.value);
        // eslint-disable-next-line no-template-curly-in-string -- literal op syntax
        expect(vals).toContain('${event.p.cls}');
        // eslint-disable-next-line no-template-curly-in-string -- literal op syntax
        expect(vals).not.toContain('${event.cls}');
    });

    it('is empty for an event without a payload', () => {
        expect(js_operation.fn_eventPayloadSuggestions('sys.op_end')).toEqual([]);
    });
});
