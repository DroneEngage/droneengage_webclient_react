/**
 * DE-0014 — the places panel surfaces refused edits instead of letting
 * buttons look dead, and an armed re-pick shows its strip until the map
 * click lands (or is cancelled).
 *
 *   delete @home_pad (still referenced by a step) — the store refuses
 *       (dangling '@' ref fails validation) and the refusal strip shows
 *       the store's own error text.
 *   delete spare_pt (unreferenced) — commits, and the refusal clears.
 *   re-pick home_pad — the armed strip appears; the captured map pick
 *       callback commits the new pos and the strip clears.
 */

/* eslint-disable testing-library/no-unnecessary-act */
/* global globalThis */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { TextDecoder as NodeTextDecoder } from 'util';
import '../../../../js/i18n.js';
import { ClssPlacesPanel } from '../jsc_places_panel.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.TextDecoder = globalThis.TextDecoder ?? NodeTextDecoder;

jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        m_Map: null,
        fn_showItem: () => {},
        fn_hideItem: () => {},
        // capture the one-shot pick callback so the test can fire the
        // "map click" itself
        fn_pickMapPoint: (cb) => { globalThis.__picked = cb; return () => {}; },
    },
}));

// plain fn (CRA's resetMocks strips jest.fn impls): a delete confirm says yes
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_alert: () => {},
    fn_do_modal_confirmation: (_title, _body, cb) => cb(true),
}));

const C_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'refusal_check',
    places: {
        // MP-0404 — a wp-linked point must sit above 0; the unlinked
        // spare_pt stays a ground point at 0
        home_pad: { type: 'point', hint: 'home', pos: [30.0, 31.2, 30] },
        spare_pt: { type: 'point', pos: [30.001, 31.2, 0] },
        yard: {
            type: 'polygon',
            points: [[30.0, 31.2], [30.01, 31.2], [30.01, 31.21]],
        },
    },
    roles: { drone: { count: 1, vehicle: 'copter' } },
    missions: {
        drone: {
            respond: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: '@home_pad' },
                ],
                end: 'rtl',
            },
        },
    },
};

function fn_mount() {
    const c_el = document.createElement('div');
    document.body.appendChild(c_el);
    const c_root = createRoot(c_el);
    act(() => { c_root.render(<ClssPlacesPanel p_active={false} />); });
    return { el: c_el, root: c_root };
}

function fn_click(p_el) {
    p_el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

// a controlled input reads the DOM value through its tracker — set it
// through the native setter so React's onChange sees the new text
const INPUT_SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
function fn_type(p_el, p_v) {
    INPUT_SETTER.call(p_el, p_v);
    p_el.dispatchEvent(new Event('input', { bubbles: true }));
}

test('deleting a still-referenced place is refused and the refusal is shown', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="home_pad"] [data-role="place-delete"]')); });
    // the row survives and the refusal strip carries the store's message
    expect(h.el.querySelector('[data-place="home_pad"]')).not.toBeNull();
    const c_ref = h.el.querySelector('[data-role="places-refusal"]');
    expect(c_ref).not.toBeNull();
    expect(c_ref.textContent).toContain('home_pad');
    act(() => h.root.unmount());
});

test('deleting an unreferenced place commits and clears a shown refusal', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="home_pad"] [data-role="place-delete"]')); });
    expect(h.el.querySelector('[data-role="places-refusal"]')).not.toBeNull();
    act(() => { fn_click(h.el.querySelector('[data-place="spare_pt"] [data-role="place-delete"]')); });
    expect(h.el.querySelector('[data-place="spare_pt"]')).toBeNull();
    expect(h.el.querySelector('[data-role="places-refusal"]')).toBeNull();
    act(() => h.root.unmount());
});

test('picking a placeholder with no geometry writes a bound point at the cruise alt', () => {
    const c_op = {
        ...C_OP,
        places: { home_pad: { type: 'point', hint: 'pad', placeholder: true } },
    };
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_op, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="home_pad"] [data-role="place-repick"]')); });
    // the AI-declared placeholder had no pos at all — and it is already
    // linked by nav:'wp', so a ground pick at 0 would be refused
    // (MP-0404); the pick seeds the op's cruise alt (takeoff's 30)
    act(() => { globalThis.__picked({ lat: 30.5, lng: 31.6 }); });
    const c_place = js_opStore.fn_getSnapshot().op.places.home_pad;
    expect(c_place.pos).toEqual([30.5, 31.6, 30]);
    expect(c_place.placeholder).toBeUndefined();
    expect(h.el.querySelector('[data-role="places-refusal"]')).toBeNull();
    act(() => h.root.unmount());
});

test('re-pick arms the strip; the map pick commits the new pos and clears it', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="home_pad"] [data-role="place-repick"]')); });
    const c_armed = h.el.querySelector('[data-role="places-pick-armed"]');
    expect(c_armed).not.toBeNull();
    expect(c_armed.textContent).toContain('home_pad');
    // the "map click" the mock captured — pos moves, the old alt is
    // preserved (nav:'wp' needs [lat,lng,alt] — stripping pos[2] would
    // be refused), and the armed strip clears
    act(() => { globalThis.__picked({ lat: 30.5, lng: 31.6 }); });
    expect(h.el.querySelector('[data-role="places-pick-armed"]')).toBeNull();
    expect(js_opStore.fn_getSnapshot().op.places.home_pad.pos).toEqual([30.5, 31.6, 30]);
    act(() => h.root.unmount());
});

test('the altitude box on a point row writes pos[2] through the commit path', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    // MP-0404 — a labelled metres input on every point row
    const c_alt = h.el.querySelector('[data-place="home_pad"] [data-role="place-alt"]');
    expect(c_alt).not.toBeNull();
    expect(c_alt.value).toBe('30');
    const c_label = h.el.querySelector('[data-place="home_pad"] [data-role="place-alt-label"]');
    expect(c_label.textContent).toContain('m');
    act(() => { fn_type(c_alt, '45'); });
    expect(js_opStore.fn_getSnapshot().op.places.home_pad.pos).toEqual([30.0, 31.2, 45]);
    expect(h.el.querySelector('[data-role="places-refusal"]')).toBeNull();
    act(() => h.root.unmount());
});

test('lowering a linked point to altitude 0 is refused and shown', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    const c_alt = h.el.querySelector('[data-place="home_pad"] [data-role="place-alt"]');
    act(() => { fn_type(c_alt, '0'); });
    // nav:'wp' @home_pad still links — the commit is refused, the pos
    // keeps the old alt and the refusal names the place
    expect(js_opStore.fn_getSnapshot().op.places.home_pad.pos).toEqual([30.0, 31.2, 30]);
    const c_ref = h.el.querySelector('[data-role="places-refusal"]');
    expect(c_ref).not.toBeNull();
    expect(c_ref.textContent).toContain('home_pad');
    act(() => h.root.unmount());
});

test('home is its own toolbar button outside the Place menu (MP-0405)', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    const c_btn = h.el.querySelector('[data-role="place-add-homes"]');
    expect(c_btn).not.toBeNull();
    // not a dropdown item inside the Place menu list
    expect(c_btn.closest('[data-role="map-menu-place-list"]')).toBeNull();
    expect(h.el.querySelector('[data-role="map-menu-place-list"] [data-role="place-add-homes"]')).toBeNull();
    act(() => h.root.unmount());
});

test("the hint dropdown offers 'home' on point rows only (MP-0405)", () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    const fn_hints = (p_name) => [...h.el.querySelectorAll(
        `[data-place="${p_name}"] [data-role="place-hint"] option`)].map((o) => o.value);
    expect(fn_hints('home_pad')).toContain('home');
    expect(fn_hints('spare_pt')).toContain('home');
    expect(fn_hints('yard')).not.toContain('home');
    act(() => h.root.unmount());
});

test("the menu reads 'Named places' and opens with the link note (MP-0407)", () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    const c_menu = h.el.querySelector('[data-role="map-menu-place"]');
    expect(c_menu.textContent).toContain('Named places');
    const c_note = h.el.querySelector('[data-role="map-menu-place-list"] [data-role="place-menu-note"]');
    expect(c_note).not.toBeNull();
    // a non-clickable line, not a button
    expect(c_note.tagName).not.toBe('BUTTON');
    expect(c_note.textContent).toContain('nothing until');
    act(() => h.root.unmount());
});

test('a place row marks whether anything links to it, live (MP-0407)', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    const fn_linked = (p_name) => h.el.querySelector(
        `[data-place="${p_name}"] [data-role="place-linked"]`)?.getAttribute('data-linked');
    // wp pos:'@home_pad' links home_pad; spare_pt and yard are unused
    expect(fn_linked('home_pad')).toBe('true');
    expect(fn_linked('spare_pt')).toBe('false');
    expect(fn_linked('yard')).toBe('false');
    // re-point the wp step at spare_pt — both markers flip (spare_pt
    // needs alt>0 first, else the MP-0404 rule refuses the commit)
    const c_op2 = JSON.parse(JSON.stringify(C_OP));
    c_op2.places.spare_pt.pos = [30.001, 31.2, 30];
    c_op2.missions.drone.respond.steps[1].pos = '@spare_pt';
    act(() => { js_opStore.fn_dispatch({ type: 'commit', op: c_op2 }); });
    expect(fn_linked('home_pad')).toBe('false');
    expect(fn_linked('spare_pt')).toBe('true');
    act(() => h.root.unmount());
});

test("the menu offers one 'line' draw and no route/polyline items (MP-0406)", () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    expect(h.el.querySelector('[data-role="place-draw-line"]')).not.toBeNull();
    expect(h.el.querySelector('[data-role="place-draw-route"]')).toBeNull();
    expect(h.el.querySelector('[data-role="place-draw-polyline"]')).toBeNull();
    expect(h.el.querySelector('[data-role="place-draw-line"]').textContent).toContain('line');
    act(() => h.root.unmount());
});

test("a 'route' place from an older file shows 'Line' on its row (MP-0406)", () => {
    const c_op = JSON.parse(JSON.stringify(C_OP));
    c_op.places.patrol = { type: 'route', hint: 'patrol', points: [[30.0, 31.19], [30.02, 31.19]] };
    c_op.places.track = { type: 'polyline', points: [[30.0, 31.20], [30.02, 31.20]] };
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_op, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    expect(h.el.querySelector('[data-place="patrol"] [data-role="place-type"]').textContent).toBe('Line');
    expect(h.el.querySelector('[data-place="track"] [data-role="place-type"]').textContent).toBe('Line');
    act(() => h.root.unmount());
});

test("'fence' on a polygon/line row links a fence with place only (MP-0408)", () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="yard"] [data-role="place-fence"]')); });
    const c_f = js_opStore.fn_getSnapshot().op.fences;
    expect(c_f).toHaveLength(1);
    expect(c_f[0].place).toBe('@yard');
    expect(c_f[0].keep).toBe('inside');
    expect(c_f[0].shape).toBeUndefined();
    expect(c_f[0].points).toBeUndefined();
    // a point row offers no fence button
    expect(h.el.querySelector('[data-place="spare_pt"] [data-role="place-fence"]')).toBeNull();
    act(() => h.root.unmount());
});

test("a keep_out hint makes the linked fence keep 'outside' (MP-0408)", () => {
    const c_op = JSON.parse(JSON.stringify(C_OP));
    c_op.places.yard.hint = 'keep_out';
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_op, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="yard"] [data-role="place-fence"]')); });
    expect(js_opStore.fn_getSnapshot().op.fences[0].keep).toBe('outside');
    act(() => h.root.unmount());
});

test("'op area' on a polygon row sets op.area to '@name' (MP-0408)", () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="yard"] [data-role="place-area"]')); });
    expect(js_opStore.fn_getSnapshot().op.area).toBe('@yard');
    // non-polygon rows offer no area button
    expect(h.el.querySelector('[data-place="spare_pt"] [data-role="place-area"]')).toBeNull();
    act(() => h.root.unmount());
});

test('a place linked by a fence cannot be deleted — the refusal shows (MP-0408)', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="yard"] [data-role="place-fence"]')); });
    act(() => { fn_click(h.el.querySelector('[data-place="yard"] [data-role="place-delete"]')); });
    expect(h.el.querySelector('[data-place="yard"]')).not.toBeNull();
    const c_ref = h.el.querySelector('[data-role="places-refusal"]');
    expect(c_ref).not.toBeNull();
    expect(c_ref.textContent).toContain('yard');
    act(() => h.root.unmount());
});
