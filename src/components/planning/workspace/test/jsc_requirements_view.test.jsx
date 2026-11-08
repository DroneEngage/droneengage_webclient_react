/**
 * MP-0340 (MR-E1) — the Requirements tab.
 *
 * Loads an op, mounts the view and checks the live sheet: roles with
 * their capability/because rows, the REQ findings inline, places and
 * duties. Then a sound.say step is committed into a role and the sheet
 * must show 'sound' with the new step's provenance — the live-update
 * acceptance.
 */

/* eslint-disable testing-library/no-unnecessary-act */
/* global globalThis */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { TextEncoder as NodeTextEncoder, TextDecoder as NodeTextDecoder } from 'util';
import '../../../../js/i18n.js';
import { ClssRequirementsView } from '../jsc_requirements_view.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.TextEncoder = globalThis.TextEncoder ?? NodeTextEncoder;
globalThis.TextDecoder = globalThis.TextDecoder ?? NodeTextDecoder;

const C_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'req_view_op',
    places: {
        pad: { type: 'point', hint: 'pad' },
    },
    roles: {
        eye: { count: 1, vehicle: 'copter', requires: ['camera'] },
    },
    missions: {
        eye: {
            look: {
                trigger: 'op.start',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'wp', pos: '@pad', alt: 30 },
                    { id: 'l', nav: 'rtl' },
                ],
                end: 'rtl',
            },
            snap: {
                trigger: 'op.start',
                steps: [
                    { id: 's', do: 'camera.capture' },
                ],
                end: 'hold',
            },
        },
    },
};

function fn_mount() {
    const c_el = document.createElement('div');
    document.body.appendChild(c_el);
    const c_root = createRoot(c_el);
    act(() => { c_root.render(<ClssRequirementsView />); });
    return { el: c_el, root: c_root };
}

beforeEach(() => {
    act(() => {
        js_opStore.fn_dispatch({ type: 'load', op: C_OP, file: { name: 't' }, dirty: false });
    });
});

test('the sheet shows the role, its capability because-steps, places and duties', () => {
    const h = fn_mount();
    const c_role = h.el.querySelector('[data-role-name="eye"]');
    expect(c_role).not.toBeNull();
    // 'camera' is declared AND used — the do camera.capture step shows
    const c_cam = c_role.querySelector('[data-role="req-cap"][data-ns="camera"]');
    expect(c_cam).not.toBeNull();
    expect(c_cam.textContent).toContain('camera.capture');
    expect(c_cam.textContent).toContain("'snap'");
    expect(c_cam.textContent).toContain("'s'");
    // the place ref surfaces under Places to draw
    expect(h.el.querySelector('[data-role="req-place"][data-place="pad"]')).not.toBeNull();
    // no duties, no inputs in this op
    expect(h.el.querySelector('[data-role="req-duties"]')).toBeNull();
    // export button is present (MR-D1 exists)
    expect(h.el.querySelector('[data-role="req-export"]')).not.toBeNull();
});

test('adding a sound.say step adds sound with the step provenance', () => {
    const h = fn_mount();
    const c_op2 = JSON.parse(JSON.stringify(C_OP));
    c_op2.missions.eye.warn = {
        trigger: 'manual', end: 'hold',
        steps: [{ id: 'shout', do: 'sound.say', with: { text: 'GET OUT' } }],
    };
    act(() => { js_opStore.fn_dispatch({ type: 'commit', op: c_op2 }); });
    const c_sound = h.el.querySelector('[data-role="req-cap"][data-ns="sound"]');
    expect(c_sound).not.toBeNull();
    expect(c_sound.textContent).toContain('sound.say');
    expect(c_sound.textContent).toContain("'warn'");
    expect(c_sound.textContent).toContain("'shout'");
    // 'sound' is used-but-undeclared -> the REQ-001 marker shows
    expect(c_sound.textContent).toContain('not declared in requires');
    // and the manual trigger became a start_mission duty
    expect(h.el.querySelector('[data-role="req-duty"][data-kind="start_mission"]')).not.toBeNull();
});

test('add to requires declares a used capability and clears the marker', () => {
    const h = fn_mount();
    const c_op2 = JSON.parse(JSON.stringify(C_OP));
    c_op2.missions.eye.warn = {
        trigger: 'manual', end: 'hold',
        steps: [{ id: 'shout', do: 'sound.say', with: { text: 'GET OUT' } }],
    };
    act(() => { js_opStore.fn_dispatch({ type: 'commit', op: c_op2 }); });
    // a declared capability offers no button
    expect(h.el.querySelector('[data-role="req-declare"][data-ns="camera"]')).toBeNull();

    act(() => { h.el.querySelector('[data-role="req-declare"][data-ns="sound"]').click(); });

    expect(js_opStore.fn_getSnapshot().op.roles.eye.requires).toEqual(['camera', 'sound']);
    const c_sound = h.el.querySelector('[data-role="req-cap"][data-ns="sound"]');
    expect(c_sound.textContent).not.toContain('not declared in requires');
    expect(h.el.querySelector('[data-role="req-declare"]')).toBeNull();
});

test('empty op shows the empty state', () => {
    act(() => { js_opStore.fn_dispatch({ type: 'reset' }); });
    const h = fn_mount();
    expect(h.el.querySelector('[data-role="req-empty"]')).not.toBeNull();
});
