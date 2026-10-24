/**
 * MP-0306 (AIM-D2b) — ClssAiImportDialog binding report + placeholders.
 *
 *   site attached — every declaration binds (merged geometry), the op
 *       loads and the dialog closes like a clean import.
 *   no site — every declaration stays unbound but becomes a
 *       placeholder:true with provisional geometry near the anchor, the
 *       op still loads (D-0016: unbound refs warn, not error) and the
 *       binding report stays up listing each place 'missing'.
 *   type mismatch — a site entry whose kind differs from the declared
 *       kind is NOT merged (the refs were authored against the declared
 *       kind) and reports 'mismatch'.
 */

/* eslint-disable testing-library/no-unnecessary-act */
/* global globalThis */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { TextDecoder as NodeTextDecoder } from 'util';
import '../../../../js/i18n.js';
import { ClssAiImportDialog, fn_fixupPrompt } from '../jsc_ai_import_dialog.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { fn_placeGeometry } from '../../../../js/core/mission/places/places';
import { fn_writeDemission } from '../../../../js/core/mission/package_file/demission';
import { fn_saveFleet } from '../../../../js/plan/js_templates.js';
import C_HG_OP from '../../../../js/core/mission/llm_guide/scenarios/home_guard/operation.json';
import C_HG_SITE from '../../../../js/core/mission/llm_guide/scenarios/home_guard/site.json';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jest-jsdom lacks TextDecoder/TextEncoder — the FileReader decode and
// zip-store paths need them
globalThis.TextDecoder = globalThis.TextDecoder ?? NodeTextDecoder;
const { TextEncoder: NodeTextEncoder } = jest.requireActual('util');
globalThis.TextEncoder = globalThis.TextEncoder ?? NodeTextEncoder;

jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        // the map sits on the user's site — the placeholder anchor
        m_Map: { getCenter: () => ({ lat: 30.0, lng: 31.2 }) },
    },
}));

const C_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'home_guard',
    places: {
        home_pad: { type: 'point', hint: 'home' },
        yard: { type: 'polygon', hint: 'patrol' },
    },
    roles: {
        drone: { count: 1, vehicle: 'copter', requires: ['camera'] },
    },
    missions: {
        drone: {
            respond: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: '@home_pad' },
                    { id: 's1', pattern: 'survey', area: '@yard', spacing: 20, alt: 30 },
                ],
                end: 'rtl',
            },
        },
    },
};

const C_SITE = {
    fileType: 'de_site',
    schema: 'de.site/1',
    places: {
        home_pad: { type: 'point', hint: 'home', pos: [30.0444, 31.2357, 30] },
        yard: {
            type: 'polygon', hint: 'patrol',
            points: [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]],
        },
    },
};

function fn_mount() {
    const c_el = document.createElement('div');
    document.body.appendChild(c_el);
    const c_root = createRoot(c_el);
    const c_closed = { value: false };
    act(() => {
        c_root.render(<ClssAiImportDialog p_onClose={() => { c_closed.value = true; }} />);
    });
    return { el: c_el, root: c_root, closed: c_closed };
}

function fn_load(h, p_op) {
    const c_ta = h.el.querySelector('[data-role="ai-import-text"]');
    act(() => {
        const c_setter = Object.getOwnPropertyDescriptor(
            window.HTMLTextAreaElement.prototype, 'value').set;
        c_setter.call(c_ta, JSON.stringify(p_op));
        c_ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
        h.el.querySelector('[data-role="ai-import-load"]').dispatchEvent(
            new MouseEvent('click', { bubbles: true }));
    });
}

beforeEach(() => {
    js_opStore.fn_dispatch({ type: 'load', op: null });
});

test('site attached: every place binds, the op loads, the dialog closes', async () => {
    const h = fn_mount();
    const c_ta = h.el.querySelector('[data-role="ai-import-text"]');
    act(() => {
        const c_setter = Object.getOwnPropertyDescriptor(
            window.HTMLTextAreaElement.prototype, 'value').set;
        c_setter.call(c_ta, JSON.stringify(C_OP));
        c_ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // feed the site text through the same FileReader-driven state
    const c_file = new File([JSON.stringify(C_SITE)], 'home.desite',
        { type: 'application/json' });
    const c_input = h.el.querySelector('[data-role="ai-import-site-input"]');
    await act(async () => {
        Object.defineProperty(c_input, 'files', { value: [c_file], configurable: true });
        c_input.dispatchEvent(new Event('change', { bubbles: true }));
        // FileReader settles asynchronously — let it land inside act
        await new Promise((r) => setTimeout(r, 30));
    });
    // the badge proves the site text landed
    expect(h.el.querySelector('[data-role="ai-import-site-loaded"]'))
        .not.toBeNull();
    act(() => {
        h.el.querySelector('[data-role="ai-import-load"]').dispatchEvent(
            new MouseEvent('click', { bubbles: true }));
    });
    const c_op = js_opStore.fn_getSnapshot().op;
    expect(c_op).not.toBeNull();
    // merged site geometry — both places bound
    expect(fn_placeGeometry(c_op.places.home_pad)).not.toBeNull();
    expect(fn_placeGeometry(c_op.places.yard)).not.toBeNull();
    expect(c_op.places.home_pad.placeholder).toBeUndefined();
    // all bound -> the dialog closed like a clean import
    expect(h.closed.value).toBe(true);
    act(() => h.root.unmount());
});

test('a placeholder declaration bound by the site drops the flag and reports bound', async () => {
    // re-import of an earlier no-site import: the declarations already
    // carry placeholder:true + provisional geometry — the site merge
    // must drop the flag or resolve/deploy still treat them unbound
    const c_op = {
        ...C_OP,
        places: {
            home_pad: { type: 'point', hint: 'home',
                pos: [30.0, 31.2, 0], placeholder: true },
            yard: { type: 'polygon', hint: 'patrol',
                points: [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]],
                placeholder: true },
        },
    };
    const h = fn_mount();
    const c_ta = h.el.querySelector('[data-role="ai-import-text"]');
    act(() => {
        const c_setter = Object.getOwnPropertyDescriptor(
            window.HTMLTextAreaElement.prototype, 'value').set;
        c_setter.call(c_ta, JSON.stringify(c_op));
        c_ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const c_file = new File([JSON.stringify(C_SITE)], 'home.desite',
        { type: 'application/json' });
    const c_input = h.el.querySelector('[data-role="ai-import-site-input"]');
    await act(async () => {
        Object.defineProperty(c_input, 'files', { value: [c_file], configurable: true });
        c_input.dispatchEvent(new Event('change', { bubbles: true }));
        // FileReader settles asynchronously — let it land inside act
        await new Promise((r) => setTimeout(r, 30));
    });
    act(() => {
        h.el.querySelector('[data-role="ai-import-load"]').dispatchEvent(
            new MouseEvent('click', { bubbles: true }));
    });
    const c_loaded = js_opStore.fn_getSnapshot().op;
    expect(c_loaded).not.toBeNull();
    for (const c_name of ['home_pad', 'yard']) {
        expect(c_loaded.places[c_name].placeholder).toBeUndefined();
        // the site geometry won over the provisional one
        expect(c_loaded.places[c_name]).toEqual(C_SITE.places[c_name]);
    }
    // every place bound -> the dialog closed like a clean import
    expect(h.closed.value).toBe(true);
    act(() => h.root.unmount());
});

test('no site: every place loads as a map-visible placeholder and the report stays up', () => {
    const h = fn_mount();
    fn_load(h, C_OP);
    const c_op = js_opStore.fn_getSnapshot().op;
    expect(c_op).not.toBeNull();
    for (const c_name of ['home_pad', 'yard']) {
        const c_place = c_op.places[c_name];
        expect(c_place.placeholder).toBe(true);
        // provisional geometry near the anchor — paints on the map
        expect(fn_placeGeometry(c_place)).not.toBeNull();
    }
    expect(h.closed.value).toBe(false);
    const c_rows = [...h.el.querySelectorAll('[data-role="ai-import-bind-row"]')];
    expect(c_rows.length).toBe(2);
    for (const c_row of c_rows) {
        expect(c_row.getAttribute('data-status')).toBe('missing');
    }
    act(() => h.root.unmount());
});

test('a site entry whose kind differs from the declaration reports mismatch and is not merged', async () => {
    const c_site = {
        ...C_SITE,
        places: {
            home_pad: { type: 'point', pos: [30.0444, 31.2357, 30] },
            yard: { type: 'circle', center: [30.0, 31.2], radius_m: 80 },
        },
    };
    const h = fn_mount();
    const c_ta = h.el.querySelector('[data-role="ai-import-text"]');
    act(() => {
        const c_setter = Object.getOwnPropertyDescriptor(
            window.HTMLTextAreaElement.prototype, 'value').set;
        c_setter.call(c_ta, JSON.stringify(C_OP));
        c_ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const c_file = new File([JSON.stringify(c_site)], 'bad.desite',
        { type: 'application/json' });
    const c_input = h.el.querySelector('[data-role="ai-import-site-input"]');
    await act(async () => {
        Object.defineProperty(c_input, 'files', { value: [c_file], configurable: true });
        c_input.dispatchEvent(new Event('change', { bubbles: true }));
        // FileReader settles asynchronously — let it land inside act
        await new Promise((r) => setTimeout(r, 30));
    });
    act(() => {
        h.el.querySelector('[data-role="ai-import-load"]').dispatchEvent(
            new MouseEvent('click', { bubbles: true }));
    });
    const c_op = js_opStore.fn_getSnapshot().op;
    expect(c_op).not.toBeNull();
    // the declared kind survived — the circle was not merged
    expect(c_op.places.yard.type).toBe('polygon');
    expect(c_op.places.yard.placeholder).toBe(true);
    const c_row = h.el.querySelector('[data-role="ai-import-bind-row"][data-place="yard"]');
    expect(c_row.getAttribute('data-status')).toBe('mismatch');
    expect(h.closed.value).toBe(false);
    act(() => h.root.unmount());
});

// the MP-0311 fixture is the manual-check scenario — home_guard puts a
// '@yard' ref on op.area and 'op.area' on roles.drone_guard.launch.area,
// so an unbound import exercises the D-0016 warn-not-error path (a hard
// error here would block the load before placeholders could be made)
test('home_guard with its site: every place binds and the op opens', async () => {
    const h = fn_mount();
    const c_ta = h.el.querySelector('[data-role="ai-import-text"]');
    act(() => {
        const c_setter = Object.getOwnPropertyDescriptor(
            window.HTMLTextAreaElement.prototype, 'value').set;
        c_setter.call(c_ta, JSON.stringify(C_HG_OP));
        c_ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const c_file = new File([JSON.stringify(C_HG_SITE)], 'home.desite',
        { type: 'application/json' });
    const c_input = h.el.querySelector('[data-role="ai-import-site-input"]');
    await act(async () => {
        Object.defineProperty(c_input, 'files', { value: [c_file], configurable: true });
        c_input.dispatchEvent(new Event('change', { bubbles: true }));
        // FileReader settles asynchronously — let it land inside act
        await new Promise((r) => setTimeout(r, 30));
    });
    act(() => {
        h.el.querySelector('[data-role="ai-import-load"]').dispatchEvent(
            new MouseEvent('click', { bubbles: true }));
    });
    const c_op = js_opStore.fn_getSnapshot().op;
    expect(c_op?.op).toBe('home_guard');
    for (const c_name of ['home_pad', 'yard_gate', 'yard', 'patrol_route']) {
        expect(c_op.places[c_name].placeholder).toBeUndefined();
        expect(fn_placeGeometry(c_op.places[c_name])).not.toBeNull();
    }
    // all bound -> the dialog closed like a clean import
    expect(h.closed.value).toBe(true);
    act(() => h.root.unmount());
});

test('home_guard without a site: every place becomes a map-visible placeholder and the report stays up', () => {
    const h = fn_mount();
    fn_load(h, C_HG_OP);
    const c_op = js_opStore.fn_getSnapshot().op;
    expect(c_op?.op).toBe('home_guard');
    for (const c_name of ['home_pad', 'yard_gate', 'yard', 'patrol_route']) {
        const c_place = c_op.places[c_name];
        expect(c_place.placeholder).toBe(true);
        // provisional geometry near the anchor — paints on the map
        expect(fn_placeGeometry(c_place)).not.toBeNull();
    }
    expect(h.closed.value).toBe(false);
    const c_rows = [...h.el.querySelectorAll('[data-role="ai-import-bind-row"]')];
    expect(c_rows.length).toBe(4);
    for (const c_row of c_rows) {
        expect(c_row.getAttribute('data-status')).toBe('missing');
    }
    act(() => h.root.unmount());
});

// MP-0322: the shape Gemini produced in the MP-0252 run - a guessed format,
// wrapped in a "de.operation/2" key with invented sections and actions
const C_GUESSED = {
    'de.operation/2': {
        info: { name: 'Perimeter Security & Intruder Response' },
        places: { drone_pad: { description: 'Home pad' } },
        parties: { rover: 'RoadRunner', drone: 'SkyGuardian' },
        steps: [{ step: 1, party: 'drone', action: 'follow_target', target: 'rover' }],
    },
};

test('a guessed (non de.operation/2) document is explained and offers a fix-up prompt', () => {
    js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 'before' }, dirty: false });
    const h = fn_mount();
    fn_load(h, C_GUESSED);
    // nothing loads
    expect(js_opStore.fn_getSnapshot().op?.op).toBe('home_guard');
    expect(h.el.querySelector('[data-role="ai-import-foreign"]')).not.toBeNull();
    const c_writes = [];
    Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: (t) => { c_writes.push(t); return Promise.resolve(); } },
        configurable: true,
    });
    act(() => {
        h.el.querySelector('[data-role="ai-import-fixup"]').dispatchEvent(
            new MouseEvent('click', { bubbles: true }));
    });
    expect(c_writes.length).toBe(1);
    const c_text = c_writes[0];
    expect(c_text.includes('"fileType": "de_operation"')).toBeTruthy();
    expect(c_text.includes('/how_to_build_a_mission/schema.json')).toBeTruthy();
    expect(c_text.includes('fileType must be "de_operation"')).toBeTruthy();
    expect(c_text.includes('do not guess the format')).toBeTruthy();
    act(() => h.root.unmount());
});

/**
 * MP-0339 (MR-D2) — a picked .demission unpacks first: the
 * requirements sheet shows (with the saved-fleet fit when one is
 * saved) BEFORE anything loads, and validate+load then runs the same
 * pipeline — unbound places become placeholders like an AI import.
 */
test('a .demission shows the requirements sheet first; confirm loads with placeholders', async () => {
    // the operator's saved fleet fits home_guard -> 'fits your fleet'
    fn_saveFleet({
        fileType: 'de_fleet', schema: 'de.fleet/1',
        units: {
            yard_bot: { vehicle: 'rover', caps: {
                camera: { actions: ['capture'] }, perceive: { actions: ['configure'] } } },
            sky_one: { vehicle: 'copter', caps: {
                camera: { actions: ['capture'] }, gpio: {}, sound: { actions: ['say'] } } },
        },
    });
    const h = fn_mount();
    const c_pkg = fn_writeDemission(C_HG_OP);
    const c_file = new File([c_pkg], 'home_guard.demission',
        { type: 'application/octet-stream' });
    const c_input = h.el.querySelector('[data-role="ai-import-op-input"]');
    await act(async () => {
        Object.defineProperty(c_input, 'files', { value: [c_file], configurable: true });
        c_input.dispatchEvent(new Event('change', { bubbles: true }));
        // FileReader settles asynchronously — let it land inside act
        await new Promise((r) => setTimeout(r, 30));
    });
    // the sheet is up BEFORE anything loads — nothing in the store yet
    const c_req = h.el.querySelector('[data-role="ai-import-req"]');
    expect(c_req).not.toBeNull();
    expect(js_opStore.fn_getSnapshot().op).toBeNull();
    const c_roles = [...h.el.querySelectorAll('[data-role="ai-import-req-role"]')];
    expect(c_roles.map((r) => r.getAttribute('data-role-name')).sort())
        .toEqual(['drone_guard', 'rover_scout']);
    for (const c_badge of h.el.querySelectorAll('[data-role="ai-import-req-fit"]')) {
        expect(c_badge.textContent).toContain('fits your fleet');
    }
    expect(h.el.querySelector('[data-role="ai-import-req-places"]').textContent)
        .toContain('home_pad');

    // confirm — the normal import pipeline: the op loads, unbound
    // places become placeholders, the binding report stays up
    act(() => {
        h.el.querySelector('[data-role="ai-import-load"]').dispatchEvent(
            new MouseEvent('click', { bubbles: true }));
    });
    const c_op = js_opStore.fn_getSnapshot().op;
    expect(c_op?.op).toBe('home_guard');
    for (const c_name of ['home_pad', 'yard_gate', 'yard', 'patrol_route']) {
        expect(c_op.places[c_name].placeholder).toBe(true);
        expect(fn_placeGeometry(c_op.places[c_name])).not.toBeNull();
    }
    expect(h.closed.value).toBe(false);
    act(() => h.root.unmount());
    window.localStorage.clear();
});

test('a valid-format document with errors gets the fix-up prompt but not the foreign hint', () => {
    const h = fn_mount();
    fn_load(h, { ...C_OP, missions: { drone: { respond: { trigger: 'op.start', steps: [{ id: 'x', do: 'follow_target' }] } } } });
    expect(h.el.querySelector('[data-role="ai-import-foreign"]')).toBeNull();
    expect(h.el.querySelector('[data-role="ai-import-fixup"]')).not.toBeNull();
    const c_text = fn_fixupPrompt([{ path: 'a', message: 'b', level: 'error' }, { path: 'c', message: 'w', level: 'warning' }], false);
    expect(c_text.includes('- a — b')).toBeTruthy();
    expect(c_text.includes('- c — w')).toBeFalsy();
    act(() => h.root.unmount());
});
