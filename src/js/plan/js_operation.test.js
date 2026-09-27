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
