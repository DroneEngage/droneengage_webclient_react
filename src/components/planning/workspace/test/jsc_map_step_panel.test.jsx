/**
 * MP-0380 — the selected-waypoint editor on the Map tab.
 */
/* eslint-disable testing-library/no-unnecessary-act, testing-library/no-render-in-setup */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssMapStepPanel } from '../jsc_map_step_panel.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { useOpStore } from '../../../../js/hooks/useOpStore.js';
import { compileOperation } from '../../../../js/core/mission/compile';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../../js/plan/js_op_map_editor.js', () => {
    const { js_opStore: mockStore } = require('../../../../js/core/mission/workspace/opStore');
    return { js_opMapEditor: { fn_dispatchOp: (a) => mockStore.fn_dispatch(a) } };
});
jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null },
}));
jest.mock('../../../../js/state/session.js', () => ({
    // plain fns, not jest.fn(() => v) — resetMocks strips implementations
    fn_getAndruavUnitList: () => null,
    fn_getAndruavFacade: () => null,
    fn_setAndruavUnitList: () => undefined,
}));
const mockPrompt = { calls: [], answer: null };
const mockAlerts = [];
jest.mock('../../../../js/app/js_main.js', () => ({
    // plain fns — CRA's resetMocks:true strips jest.fn factory impls
    fn_do_modal_prompt: (p_title, p_msg, p_value, p_cb) => {
        mockPrompt.calls.push({ p_title, p_msg, p_value });
        p_cb(mockPrompt.answer);
    },
    fn_do_modal_alert: (p_title, p_text) => { mockAlerts.push({ p_title, p_text }); },
}));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({
    js_opDeploy: { fn_binding: () => ({}) },
}));

const OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 't',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: { solo: { m1: {
        trigger: 'op.start', end: 'hold',
        steps: [
            { id: 'to', nav: 'takeoff', alt: 20 },
            { id: 'w1', nav: 'wp', pos: [30, 31, 40] },
            { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 40] },
        ],
    } } },
};

function Host() {
    const c_state = useOpStore();
    return <ClssMapStepPanel p_state={c_state} />;
}

const INPUT_SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
let m_root = null;
let m_view = null;
const fn_steps = () => js_opStore.fn_getSnapshot().op.missions.solo.m1.steps;
const fn_select = (p_step) => act(() => {
    js_opStore.fn_dispatch({ type: 'select', selection: { role: 'solo', mission: 'm1', step: p_step } });
});
const fn_edit = (p_role, p_v) => act(() => {
    const c_el = m_view.querySelector(`[data-role="${p_role}"]`);
    INPUT_SETTER.call(c_el, p_v);
    c_el.focus();
    c_el.blur();
});

beforeEach(() => {
    mockPrompt.calls.length = 0;
    mockPrompt.answer = null;
    mockAlerts.length = 0;
    act(() => { js_opStore.fn_dispatch({ type: 'load', op: OP }); });
    m_view = document.createElement('div');
    document.body.appendChild(m_view);
    m_root = createRoot(m_view);
    act(() => { m_root.render(<Host />); });
});
afterEach(() => {
    act(() => { m_root.unmount(); js_opStore.fn_dispatch({ type: 'reset' }); });
    document.body.innerHTML = '';
});

describe('ClssMapStepPanel', () => {
    describe('1 m nudge (MP-0387)', () => {
        const fn_nudge = (p_title) => act(() => {
            [...m_view.querySelectorAll('[data-role="mctrl-nudge"] button')]
                .find((b) => b.title.startsWith(p_title)).click();
        });
        const fn_pos = (p_id) => fn_steps().find((s) => s.id === p_id).pos;

        test('north and south move latitude 1 m and keep longitude and altitude', () => {
            fn_select('w1');
            const c_start = fn_pos('w1');
            fn_nudge('north');
            expect(fn_pos('w1')[0]).toBeCloseTo(c_start[0] + 1 / 111320, 7);
            expect(fn_pos('w1')[1]).toBe(c_start[1]);
            expect(fn_pos('w1')[2]).toBe(c_start[2]);
            fn_nudge('south');
            expect(fn_pos('w1')[0]).toBeCloseTo(c_start[0], 7);
        });

        test('east and west scale longitude by the cosine of latitude', () => {
            fn_select('w1');
            const c_start = fn_pos('w1');
            const c_step = 1 / (111320 * Math.cos(c_start[0] * Math.PI / 180));
            fn_nudge('east');
            expect(fn_pos('w1')[1]).toBeCloseTo(c_start[1] + c_step, 7);
            expect(fn_pos('w1')[0]).toBe(c_start[0]);
            fn_nudge('west');
            expect(fn_pos('w1')[1]).toBeCloseTo(c_start[1], 7);
        });

        test('each click is one undo', () => {
            fn_select('w1');
            const c_start = fn_pos('w1');
            fn_nudge('north');
            fn_nudge('north');
            act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
            expect(fn_pos('w1')[0]).toBeCloseTo(c_start[0] + 1 / 111320, 7);
            act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
            expect(fn_pos('w1')).toEqual(c_start);
        });

        test('a step with no position of its own shows no nudge', () => {
            fn_select('to');
            expect(m_view.querySelector('[data-role="map-step-panel"]')).not.toBeNull();
            expect(m_view.querySelector('[data-role="mctrl-nudge"]')).toBeNull();
        });
    });

    test('shows nothing without a selected nav step', () => {
        expect(m_view.querySelector('[data-role="map-step-panel"]')).toBeNull();
    });

    test('altitude and position edits are one undoable update each', () => {
        fn_select('w1');
        fn_edit('map-step-alt', '55');
        expect(fn_steps()[1].pos).toEqual([30, 31, 55]);
        fn_edit('map-step-lat', '30.5');
        expect(fn_steps()[1].pos).toEqual([30.5, 31, 55]);
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_steps()[1].pos).toEqual([30, 31, 55]);
    });

    test('takeoff edits its alt field and has no position fields', () => {
        fn_select('to');
        expect(m_view.querySelector('[data-role="map-step-lat"]')).toBeNull();
        fn_edit('map-step-alt', '35');
        expect(fn_steps()[0].alt).toBe(35);
    });

    test('a blank value changes nothing', () => {
        fn_select('w1');
        fn_edit('map-step-alt', '');
        expect(fn_steps()[1].pos).toEqual([30, 31, 40]);
    });

    test('delete removes the step and clears it from the selection; undo restores it', () => {
        fn_select('w2');
        act(() => { m_view.querySelector('[data-role="map-step-delete"]').click(); });
        expect(fn_steps().map((s) => s.id)).toEqual(['to', 'w1']);
        expect(m_view.querySelector('[data-role="map-step-panel"]')).toBeNull();
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_steps().map((s) => s.id)).toEqual(['to', 'w1', 'w2']);
    });

    describe('signals in the popup (MP-0414)', () => {
        const fn_open = () => act(() => {
            m_view.querySelector('[data-role="map-step-events-btn"]').click();
        });
        /* WC-0071 — the signal field is the shared event control now:
         * 'new event…' opens the prompt the js_main mock answers; a
         * declared name stays a plain pick on the same select. */
        const fn_typeSignal = (p_name) => { mockPrompt.answer = p_name; };
        const fn_addSignal = () => act(() => {
            const c_el = m_view.querySelector('[data-role="step-signal-pick"]');
            c_el.value = '__new__';
            c_el.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const fn_pickSignal = (p_name) => act(() => {
            const c_el = m_view.querySelector('[data-role="step-signal-pick"]');
            c_el.value = p_name;
            c_el.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const fn_op = () => js_opStore.fn_getSnapshot().op;

        test('declares the event and inserts the step after the waypoint in one undo', () => {
            fn_select('w1');
            fn_open();
            fn_typeSignal('wp1.reached');
            fn_addSignal();
            expect(fn_steps().map((s) => s.emit ?? s.id)).toEqual(['to', 'w1', 'wp1.reached', 'w2']);
            expect(fn_op().events['wp1.reached']).toBeDefined();
            act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
            expect(fn_steps()).toHaveLength(3);
            expect(fn_op().events?.['wp1.reached']).toBeUndefined();
        });

        test('a declared event is added through the picker without redeclaring', () => {
            const c_op = { ...OP, events: { 'area.scan_done': {} } };
            act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_op }); });
            fn_select('w1');
            fn_open();
            fn_pickSignal('area.scan_done');
            expect(fn_steps().map((s) => s.emit ?? s.id)).toEqual(['to', 'w1', 'area.scan_done', 'w2']);
            expect(Object.keys(fn_op().events)).toEqual(['area.scan_done']);
        });

        test('compiles with the emit anchored to that waypoint, reached', () => {
            fn_select('w1');
            fn_open();
            fn_typeSignal('wp1.reached');
            fn_addSignal();
            const c_res = compileOperation(fn_op(), { role: 'solo', vehicle: 'copter' });
            expect(c_res.ok).toBe(true);
            const c_manifest = c_res.package.manifest;
            const c_row = c_manifest.find((r) => r.event === 'wp1.reached');
            const c_wp = c_manifest.find((r) => r.step === 'w1');
            expect(c_row.at_seq).toBe(c_wp.seq);
            expect(c_row.on).toBe('reached');
        });

        test('remove deletes only the emit step', () => {
            fn_select('w1');
            fn_open();
            fn_typeSignal('wp1.reached');
            fn_addSignal();
            act(() => { m_view.querySelector('[data-role="step-signal-remove-0"]').click(); });
            expect(fn_steps().map((s) => s.id)).toEqual(['to', 'w1', 'w2']);
        });

        test('the old emit box is gone and signals show as chips that reopen the popup', () => {
            fn_select('w1');
            expect(m_view.querySelector('[data-role="map-step-emits"]')).toBeNull();
            fn_open();
            fn_typeSignal('wp1.reached');
            fn_addSignal();
            act(() => { m_view.querySelector('[data-role="step-events-done"]').click(); });
            const c_chip = m_view.querySelector('[data-role="map-step-signal-chip"]');
            expect(c_chip).not.toBeNull();
            expect(c_chip.textContent).toContain('wp1.reached');
            act(() => { c_chip.click(); });
            expect(m_view.querySelector('[data-role="step-events-dialog"]')).not.toBeNull();
            expect(m_view.querySelector('[data-role="step-signal-row"]').getAttribute('data-focus')).toBe('1');
        });

        test('module report names are not offered, but an existing one shows and is removable', () => {
            const c_op = {
                ...OP,
                events: { 'camera.captured': {}, 'area.scan_done': {} },
                missions: { solo: { m1: { ...OP.missions.solo.m1, steps: [
                    { id: 'to', nav: 'takeoff', alt: 20 },
                    { id: 'w1', nav: 'wp', pos: [30, 31, 40] },
                    { id: 'e1', emit: 'camera.captured' },
                    { id: 'w2', nav: 'wp', pos: [30.1, 31.1, 40] },
                ] } } },
            };
            act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_op }); });
            fn_select('w1');
            // the chip is on the panel before the popup opens
            const c_chip = m_view.querySelector('[data-role="map-step-signal-chip"]');
            expect(c_chip).not.toBeNull();
            expect(c_chip.textContent).toContain('camera.captured');
            fn_open();
            const c_options = [...m_view.querySelectorAll('[data-role="step-signal-pick"] option')]
                .map((o) => o.value);
            expect(c_options).toContain('area.scan_done');
            expect(c_options).not.toContain('camera.captured');
            // and the existing emit still removes
            act(() => { m_view.querySelector('[data-role="step-signal-remove-0"]').click(); });
            expect(fn_steps().map((s) => s.id)).toEqual(['to', 'w1', 'w2']);
        });

        test('the new-event prompt commits a command name; a bad name commits nothing and stays quiet', () => {
            fn_select('w1');
            fn_open();
            fn_typeSignal('gpio.strobe.on');
            fn_addSignal();
            expect(fn_steps().map((s) => s.emit ?? s.id)).toEqual(['to', 'w1', 'gpio.strobe.on', 'w2']);
            // design B: the live filter + gated OK make an invalid name
            // unreachable at entry — the callback guard stays silent,
            // no alert, no step
            fn_typeSignal('Not A Name');
            fn_addSignal();
            expect(mockAlerts).toHaveLength(0);
            expect(fn_steps()).toHaveLength(4);
        });

        test('a draft mission declares the new event, so the picker offers it', () => {
            act(() => {
                js_opStore.fn_dispatch({
                    type: 'addMission', role: '_detached', id: 'draft',
                    mission: { trigger: 'manual', end: 'rtl', steps: [{ id: 'wp1', nav: 'wp', pos: [30.3, 31.3, 40] }] },
                });
                js_opStore.fn_dispatch({ type: 'select', selection: { role: '_detached', mission: 'draft', step: 'wp1' } });
            });
            fn_open();
            fn_typeSignal('event.wp1');
            fn_addSignal();
            const c_snap = js_opStore.fn_getSnapshot();
            expect(c_snap.op.events['event.wp1']).toEqual({});
            expect(c_snap.detached.draft.steps.map((s) => s.emit ?? s.id)).toEqual(['wp1', 'event.wp1']);
            expect([...m_view.querySelectorAll('[data-role="step-signal-pick"] option')].map((o) => o.value))
                .toContain('event.wp1');
        });

        test('opening and closing the popup unchanged keeps the package hash', () => {
            fn_select('w1');
            fn_open();
            fn_typeSignal('wp1.reached');
            fn_addSignal();
            m_view.querySelector('[data-role="step-action-add"]').click();
            const c_h1 = compileOperation(fn_op(), { role: 'solo', vehicle: 'copter' }).package.hash;
            act(() => { m_view.querySelector('[data-role="step-events-done"]').click(); });
            fn_open();
            act(() => { m_view.querySelector('[data-role="step-events-done"]').click(); });
            const c_h2 = compileOperation(fn_op(), { role: 'solo', vehicle: 'copter' }).package.hash;
            expect(c_h2).toBe(c_h1);
        });

        test('the listener line updates when a listener is added or removed (MP-0415)', () => {
            fn_select('w1');
            fn_open();
            fn_typeSignal('wp1.reached');
            fn_addSignal();
            expect(m_view.querySelector('[data-role="step-signal-nolistener"]')).not.toBeNull();
            // a mission triggered by the signal appears as a listener
            const c_op = fn_op();
            act(() => {
                js_opStore.fn_dispatch({ type: 'commit', op: {
                    ...c_op,
                    missions: {
                        ...c_op.missions,
                        solo: {
                            ...c_op.missions.solo,
                            watch: { trigger: { event: 'wp1.reached' }, end: 'hold', steps: [
                                { id: 'w', nav: 'wp', pos: [30, 31, 40] }] },
                        },
                    },
                } });
            });
            expect(m_view.querySelector('[data-role="step-signal-listener"]')).not.toBeNull();
            expect(m_view.querySelector('[data-role="step-signal-nolistener"]')).toBeNull();
            act(() => {
                js_opStore.fn_dispatch({ type: 'commit', op: c_op });
            });
            expect(m_view.querySelector('[data-role="step-signal-nolistener"]')).not.toBeNull();
        });

        test('a reserved name is refused and changes nothing', () => {
            fn_select('w1');
            const c_before = fn_op();
            fn_open();
            fn_typeSignal('op.start');
            fn_addSignal();
            expect(fn_op()).toBe(c_before);
        });
    });

    describe('at this step popup (MP-0413)', () => {
        const fn_open = () => act(() => {
            m_view.querySelector('[data-role="map-step-events-btn"]').click();
        });
        const fn_dialog = () => m_view.querySelector('[data-role="step-events-dialog"]');
        const fn_addAction = () => act(() => {
            m_view.querySelector('[data-role="step-action-add"]').click();
        });
        const fn_close = () => act(() => {
            m_view.querySelector('[data-role="step-events-done"]').click();
        });
        const fn_actions = (p_id) => fn_steps().find((s) => s.id === p_id).actions;
        const fn_op2 = () => js_opStore.fn_getSnapshot().op;
        const fn_change = (p_el, p_v) => act(() => {
            p_el.value = p_v;
            p_el.dispatchEvent(new Event('change', { bubbles: true }));
        });

        test('the At this waypoint button opens the popup', () => {
            fn_select('w1');
            expect(m_view.querySelector('[data-role="map-step-events-btn"]')).not.toBeNull();
            expect(fn_dialog()).toBeNull();
            fn_open();
            expect(fn_dialog()).not.toBeNull();
        });

        test('adding an action writes step.actions and the op still compiles', () => {
            fn_select('w1');
            fn_open();
            fn_addAction();
            expect(fn_actions('w1')).toEqual([{ on: 'reached', do: 'camera.capture' }]);
            const c_res = compileOperation(fn_op2(), { role: 'solo', vehicle: 'copter' });
            expect(c_res.ok).toBe(true);
            const c_row = c_res.package.manifest.find((r) => r.kind === 'action');
            const c_wp = c_res.package.manifest.find((r) => r.step === 'w1');
            expect(c_row).toMatchObject({ at_seq: c_wp.seq, on: 'reached', do: 'camera.capture' });
        });

        test('picking a param writes it into with', () => {
            fn_select('w1');
            fn_open();
            fn_addAction();
            fn_change(m_view.querySelector('[data-role="step-action-do-0"]'), 'sound.say');
            const c_el = m_view.querySelector('[data-role="param-text"]');
            act(() => {
                INPUT_SETTER.call(c_el, 'hello');
                c_el.dispatchEvent(new Event('input', { bubbles: true }));
            });
            expect(fn_actions('w1')).toEqual([{ on: 'reached', do: 'sound.say', with: { text: 'hello' } }]);
        });

        test('after closing, a chip shows and reopens the popup on that action', () => {
            fn_select('w1');
            fn_open();
            fn_addAction();
            fn_close();
            expect(fn_dialog()).toBeNull();
            const c_chip = m_view.querySelector('[data-role="map-step-action-chip"]');
            expect(c_chip).not.toBeNull();
            expect(c_chip.textContent).toContain('camera.capture');
            expect(c_chip.textContent).toContain('On arrival');
            act(() => { c_chip.click(); });
            expect(fn_dialog()).not.toBeNull();
            expect(m_view.querySelector('[data-role="step-action-row"]').getAttribute('data-focus')).toBe('1');
        });

        test('removing the last action leaves no actions key on the step', () => {
            fn_select('w1');
            fn_open();
            fn_addAction();
            act(() => { m_view.querySelector('[data-role="step-action-remove-0"]').click(); });
            expect(fn_actions('w1')).toBeUndefined();
        });

        test("'on arrival' is not offered on rtl or an unlimited loiter", () => {
            const c_op = {
                ...OP,
                missions: { solo: { m1: { ...OP.missions.solo.m1, steps: [
                    { id: 'to', nav: 'takeoff', alt: 20 },
                    { id: 'r', nav: 'rtl' },
                    { id: 'l', nav: 'loiter', pos: [30, 31, 40], unlim: true },
                ] } } },
            };
            act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_op }); });
            for (const c_id of ['r', 'l']) {
                fn_select(c_id);
                fn_open();
                fn_addAction();
                const c_when = m_view.querySelector('[data-role="step-action-when-0"]');
                expect([...c_when.options].map((o) => o.value)).toEqual(['start']);
                expect(fn_actions(c_id)).toEqual([{ on: 'start', do: 'camera.capture' }]);
                fn_close();
            }
        });

        test('a payload action on a timed loiter writes and validates (MP-0416)', () => {
            const c_op = {
                ...OP,
                missions: { solo: { m1: { ...OP.missions.solo.m1, steps: [
                    { id: 'to', nav: 'takeoff', alt: 20 },
                    { id: 'l', nav: 'loiter', pos: [30, 31, 40], time: 10 },
                ] } } },
            };
            act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_op }); });
            fn_select('l');
            fn_open();
            fn_addAction();
            fn_change(m_view.querySelector('[data-role="step-action-do-0"]'), 'payload.release');
            expect(fn_actions('l')).toEqual([{ on: 'reached', do: 'payload.release' }]);
            const c_res = compileOperation(fn_op2(), { role: 'solo', vehicle: 'copter' });
            expect(c_res.ok).toBe(true);
        });
    });
});
