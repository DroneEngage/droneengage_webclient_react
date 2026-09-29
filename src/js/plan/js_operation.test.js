/**
 * TASK-09 — js_operation load/import/compile round trip.
 * A golden op loads, compiles against a role/vehicle binding, and exports
 * back to identical text; broken input surfaces path-addressed errors.
 */

import { js_operation } from './js_operation.js';
import minimalOp from '../core/mission/__golden__/minimal.op.json';
import opReference from '../core/mission/__golden__/op_reference.op.json';
import opReferencePkg from '../core/mission/__golden__/op_reference.pkg.json';
import fixtureA from './__fixtures__/de_v1_A_legacy.json';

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

    it('rejects a v1 de_plan file (wrong fileType)', () => {
        const res = js_operation.fn_loadFromText(JSON.stringify(fixtureA));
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
        const res = js_operation.fn_loadFromText(JSON.stringify(opReference));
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
