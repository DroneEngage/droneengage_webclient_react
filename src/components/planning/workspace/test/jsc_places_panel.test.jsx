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
        home_pad: { type: 'point', hint: 'home', pos: [30.0, 31.2, 0] },
        spare_pt: { type: 'point', pos: [30.001, 31.2, 0] },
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

test('picking a placeholder with no geometry writes a bound [lat,lng,0] point', () => {
    const c_op = {
        ...C_OP,
        places: { home_pad: { type: 'point', hint: 'pad', placeholder: true } },
    };
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_op, file: { name: 't' }, dirty: false }); });
    const h = fn_mount();
    act(() => { fn_click(h.el.querySelector('[data-place="home_pad"] [data-role="place-repick"]')); });
    // the AI-declared placeholder had no pos at all — the pick must still
    // produce [lat,lng,alt] so nav:'wp' refs stay valid (alt defaults 0)
    act(() => { globalThis.__picked({ lat: 30.5, lng: 31.6 }); });
    const c_place = js_opStore.fn_getSnapshot().op.places.home_pad;
    expect(c_place.pos).toEqual([30.5, 31.6, 0]);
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
    expect(js_opStore.fn_getSnapshot().op.places.home_pad.pos).toEqual([30.5, 31.6, 0]);
    act(() => h.root.unmount());
});
