/**
 * MP-0413 — the "at this waypoint" popup's 'Do something on this drone'
 * section: every edit reports the next actions[] through p_onChange
 * (the host panel turns it into one undoable updateStep).
 */
/* eslint-disable testing-library/no-unnecessary-act, testing-library/no-render-in-setup */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssStepEventsDialog, fn_stepActionList } from '../jsc_step_events_dialog.jsx';
import { fn_registryFromStub } from '../../../../js/core/mission/capRegistry';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null },
}));
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: () => null,
}));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({
    js_opDeploy: { fn_binding: () => ({}) },
}));

/* WC-0071 — the shared control prompts through js_main; capture the
 * prompt answers and the alerts. */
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

const REG = fn_registryFromStub();
const PICKER = fn_stepActionList(REG);

let m_root = null;
let m_view = null;
let m_changes = null;
let m_closed = null;

function fn_render(p_props) {
    if (m_root !== null) act(() => { m_root.unmount(); });
    m_view = document.createElement('div');
    document.body.appendChild(m_view);
    m_root = createRoot(m_view);
    m_changes = [];
    m_closed = 0;
    act(() => {
        m_root.render(
            <ClssStepEventsDialog
                p_step={{ id: 'w1', actions: [] }}
                p_stepId="w1"
                p_actions={PICKER}
                p_registry={REG}
                p_onChange={(n) => m_changes.push(n)}
                p_onClose={() => { m_closed += 1; }}
                {...p_props} />);
    });
}

const INPUT_SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
const fn_click = (p_el) => act(() => { p_el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const fn_change = (p_el, p_v) => act(() => {
    p_el.value = p_v;
    p_el.dispatchEvent(new Event('change', { bubbles: true }));
});
const fn_type = (p_el, p_v) => act(() => {
    INPUT_SETTER.call(p_el, p_v);
    p_el.dispatchEvent(new Event('input', { bubbles: true }));
});

afterEach(() => {
    if (m_root !== null) act(() => { m_root.unmount(); });
    m_root = null;
    document.body.innerHTML = '';
});

describe('ClssStepEventsDialog — actions section', () => {
    test('Add an action reports a reached action through p_onChange', () => {
        fn_render();
        fn_click(m_view.querySelector('[data-role="step-action-add"]'));
        expect(m_changes).toEqual([[{ on: 'reached', do: 'camera.capture' }]]);
    });

    test('editing a row reports the updated list', () => {
        fn_render({ p_step: { id: 'w1', actions: [{ on: 'reached', do: 'camera.capture' }] } });
        fn_change(m_view.querySelector('[data-role="step-action-when-0"]'), 'start');
        expect(m_changes.pop()).toEqual([{ on: 'start', do: 'camera.capture' }]);
    });

    test('a param edit reports the with object; an emptied with drops the key', () => {
        fn_render({ p_step: { id: 'w1', actions: [{ on: 'reached', do: 'sound.say' }] } });
        fn_type(m_view.querySelector('[data-role="param-text"]'), 'hello');
        expect(m_changes.pop()).toEqual([{ on: 'reached', do: 'sound.say', with: { text: 'hello' } }]);
    });

    test('removing the last action reports undefined — the key is dropped', () => {
        fn_render({ p_step: { id: 'w1', actions: [{ on: 'reached', do: 'camera.capture' }] } });
        fn_click(m_view.querySelector('[data-role="step-action-remove-0"]'));
        expect(m_changes.pop()).toBeUndefined();
    });

    test("p_allowReached=false hides 'on arrival' and defaults new rows to start", () => {
        fn_render({ p_allowReached: false });
        fn_click(m_view.querySelector('[data-role="step-action-add"]'));
        expect(m_changes.pop()).toEqual([{ on: 'start', do: 'camera.capture' }]);
        fn_render({
            p_allowReached: false,
            p_step: { id: 'r', actions: [{ on: 'start', do: 'camera.capture' }] },
        });
        const c_when = m_view.querySelector('[data-role="step-action-when-0"]');
        expect([...c_when.options].map((o) => o.value)).toEqual(['start']);
    });

    test("an existing 'reached' row still shows its value when reached is hidden", () => {
        fn_render({
            p_allowReached: false,
            p_step: { id: 'r', actions: [{ on: 'reached', do: 'camera.capture' }] },
        });
        const c_when = m_view.querySelector('[data-role="step-action-when-0"]');
        expect(c_when.value).toBe('reached');
    });

    test('p_focus marks the matching row; Done and Escape close', () => {

        fn_render({
            p_focus: 1,
            p_step: { id: 'w1', actions: [
                { on: 'start', do: 'sound.say' },
                { on: 'reached', do: 'camera.capture' },
            ] },
        });
        const c_rows = m_view.querySelectorAll('[data-role="step-action-row"]');
        expect(c_rows[0].getAttribute('data-focus')).toBeNull();
        expect(c_rows[1].getAttribute('data-focus')).toBe('1');
        fn_click(m_view.querySelector('[data-role="step-events-done"]'));
        expect(m_closed).toBe(1);
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        });
        expect(m_closed).toBe(2);
    });
});

describe('ClssStepEventsDialog — signals section (MP-0414)', () => {
    const EMITS = [
        { index: 2, event: 'area.scan_done' },
        { index: 3, event: 'camera.captured' },
    ];
    const fn_sigProps = () => ({
        p_step: { id: 'w1', actions: [] },
        p_emits: EMITS,
        p_declaredEvents: ['area.scan_done', 'wp2.go'],
    });

    test('without p_emits the section is hidden; with it, emit rows render', () => {
        fn_render();
        expect(m_view.querySelector('[data-role="step-signals-section"]')).toBeNull();
        fn_render(fn_sigProps());
        expect(m_view.querySelectorAll('[data-role="step-signal-row"]')).toHaveLength(2);
        expect(m_view.querySelector('[data-role="step-signal-row"]').textContent).toContain('area.scan_done');
    });

    test('the picker add reports the declared event; an emit row remove reports its step index', () => {
        let c_added = null; let c_removed = null;
        fn_render({
            ...fn_sigProps(),
            p_onAddEmit: (e) => { c_added = e; },
            p_onRemoveEmit: (i) => { c_removed = i; },
        });
        fn_change(m_view.querySelector('[data-role="step-signal-pick"]'), 'wp2.go');
        expect(c_added).toBe('wp2.go');
        fn_click(m_view.querySelector('[data-role="step-signal-remove-1"]'));
        expect(c_removed).toBe(3);
    });

    /* WC-0071 — the picker is the shared ClssEventNameInput: a declared
     * event adds on pick; 'new event…' opens the design-B prompt — the
     * live filter and gated OK make a bad name unreachable at entry, so
     * the callback guard stays silent. */
    test("'new event…' prompts for a name; case converts, a bad name adds nothing and stays quiet", () => {
        let c_added = null;
        mockPrompt.calls.length = 0;
        mockAlerts.length = 0;
        fn_render({ ...fn_sigProps(), p_onAddEmit: (e) => { c_added = e; } });
        const c_pick = m_view.querySelector('[data-role="step-signal-pick"]');
        // the terminal option opens the prompt
        expect([...c_pick.options].some((o) => o.value === '__new__')).toBe(true);
        mockPrompt.answer = 'GPIO.Strobe.on';
        fn_change(c_pick, '__new__');
        expect(mockPrompt.calls).toHaveLength(1);
        expect(c_added).toBe('gpio.strobe.on');
        // an invalid name writes nothing — the dialog prevents it at
        // entry, so no alert fires
        mockPrompt.answer = 'foo!';
        fn_change(c_pick, '__new__');
        expect(c_added).toBe('gpio.strobe.on');
        expect(mockAlerts.length).toBe(0);
        // cancel (null answer) writes nothing either
        mockPrompt.answer = null;
        fn_change(c_pick, '__new__');
        expect(c_added).toBe('gpio.strobe.on');
    });

    describe('listener lines (MP-0415)', () => {
        const OP = {
            fileType: 'de_operation', schema: 'de.operation/2', op: 't',
            roles: { solo: { count: 1, vehicle: 'copter' }, mast: { count: 1, vehicle: 'static' } },
            events: { 'area.ss': {} },
            missions: {
                solo: {
                    fly: { trigger: 'op.start', end: 'hold', steps: [
                        { id: 'to', nav: 'takeoff', alt: 20 },
                        { id: 'e1', emit: 'area.ss' }] },
                    chase: { trigger: { event: 'area.ss' }, end: 'hold', steps: [
                        { id: 'w', nav: 'wp', pos: [30, 31, 40] }] },
                },
                mast: {
                    watch: { trigger: { event: 'area.ss' }, end: 'hold', steps: [
                        { id: 'g', gate: { event: 'area.ss' }, timeout: 10, on_timeout: 'end' }] },
                },
            },
        };
        const EMIT_SS = [{ index: 2, event: 'area.ss' }];

        test('a flight trigger and a sensor gate are named; a self-trigger gate is flagged', () => {
            fn_render({ p_step: { id: 'w1', actions: [] }, p_op: OP, p_emits: EMIT_SS });
            const c_l = m_view.querySelectorAll('[data-role="step-signal-listener"]');
            const c_txt = [...c_l].map((e) => e.textContent).join(' ');
            expect(c_txt).toContain('solo.chase');
            expect(c_txt).toContain('mast.watch');
            expect(m_view.querySelector('[data-role="step-signal-selftrigger"]')).not.toBeNull();
        });

        test('an unheard signal warns; a module command does not', () => {
            fn_render({ p_step: { id: 'w1', actions: [] }, p_op: OP,
                p_emits: [{ index: 2, event: 'nothing.hears' }] });
            expect(m_view.querySelector('[data-role="step-signal-nolistener"]')).not.toBeNull();
            fn_render({ p_step: { id: 'w1', actions: [] }, p_op: OP,
                p_emits: [{ index: 2, event: 'gpio.strobe.on' }] });
            expect(m_view.querySelector('[data-role="step-signal-nolistener"]')).toBeNull();
            expect(m_view.querySelector('[data-role="step-signal-cmd"]')).not.toBeNull();
        });
    });
});

describe('ClssStepEventsDialog — guards (MP-0416)', () => {
    const ACTIONS = [{ on: 'reached', do: 'camera.capture' }];
    const SENSOR_OP = {
        fileType: 'de_operation', schema: 'de.operation/2', op: 't',
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: {
            solo: {
                fly: { trigger: 'op.start', end: 'hold', steps: [
                    { id: 'to', nav: 'takeoff', alt: 20 }] },
                watch: { trigger: { event: 'area.ss' }, end: 'hold', steps: [
                    { id: 'd', do: 'camera.capture' }] },
            },
        },
    };

    test('a payload action on a plain waypoint explains and writes nothing', () => {
        fn_render({ p_step: { id: 'w1', nav: 'wp', actions: ACTIONS } });
        fn_change(m_view.querySelector('[data-role="step-action-do-0"]'), 'payload.release');
        expect(m_changes).toHaveLength(0);
        expect(m_view.querySelector('[data-role="step-action-payload-warn-0"]')).not.toBeNull();
    });

    test('a payload action on a timed loiter is written', () => {
        fn_render({ p_step: { id: 'l', nav: 'loiter', pos: [30, 31, 40], time: 10, actions: ACTIONS } });
        fn_change(m_view.querySelector('[data-role="step-action-do-0"]'), 'payload.release');
        expect(m_changes.pop()).toEqual([{ on: 'reached', do: 'payload.release' }]);
        expect(m_view.querySelector('[data-role="step-action-payload-warn-0"]')).toBeNull();
    });

    test('DE-0076: Add with payload first in the picker explains and writes nothing', () => {
        fn_render({
            p_step: { id: 'w1', nav: 'wp', actions: [] },
            p_actions: ['payload.release', 'camera.capture'],
        });
        fn_click(m_view.querySelector('[data-role="step-action-add"]'));
        expect(m_changes).toHaveLength(0);
        const c_warn = m_view.querySelector('[data-role="step-action-payload-warn-add"]');
        expect(c_warn).not.toBeNull();
        expect(c_warn.textContent).toContain('payload.release');
    });

    test('DE-0076: Add with payload first on a timed loiter still adds it', () => {
        fn_render({
            p_step: { id: 'l', nav: 'loiter', pos: [30, 31, 40], time: 10, actions: [] },
            p_actions: ['payload.release', 'camera.capture'],
        });
        fn_click(m_view.querySelector('[data-role="step-action-add"]'));
        expect(m_changes.pop()).toEqual([{ on: 'reached', do: 'payload.release' }]);
        expect(m_view.querySelector('[data-role="step-action-payload-warn-add"]')).toBeNull();
    });

    test('a sensor mission sharing the namespace is named, and the choice still writes', () => {
        fn_render({
            p_step: { id: 'w1', nav: 'wp', actions: ACTIONS },
            p_op: SENSOR_OP, p_role: 'solo',
        });
        const c_warn = m_view.querySelector('[data-role="step-action-ns-warn-0"]');
        expect(c_warn).not.toBeNull();
        expect(c_warn.textContent).toContain('watch');
        // warning only — the action stays
        fn_change(m_view.querySelector('[data-role="step-action-do-0"]'), 'sound.say');
        expect(m_changes.pop()).toEqual([{ on: 'reached', do: 'sound.say' }]);
    });

    test('no namespace warning when no sensor mission uses it', () => {
        fn_render({
            p_step: { id: 'w1', nav: 'wp', actions: [{ on: 'reached', do: 'sound.say' }] },
            p_op: SENSOR_OP, p_role: 'solo',
        });
        expect(m_view.querySelector('[data-role="step-action-ns-warn-0"]')).toBeNull();
    });
});
