/* eslint-disable testing-library/no-unnecessary-act */
/**
 * WC-0058 / TASK-46 - configurator UI.
 *
 *  - bind-by-press: with an action armed, a physical button press
 *    assigns it on the current page.
 *  - the parameter form for fire_event shows an event-name field.
 *  - the floating widget menu lists all 5 config slots with names.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import $ from 'jquery';
import ClssGamepadTester from '../jsc_gamepadTester.jsx';
import ClssGamePadControl from '../jsc_gamepadControl.jsx';
import { js_localStorage } from '../../../js/state/js_localStorage.js';

// checked at act() call time - safe to set after the imports
window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../js/app/js_main.js', () => ({
    fn_helpPage: jest.fn(),
    fn_do_modal_alert: jest.fn(),
    fn_gotoUnit_byPartyID: jest.fn(),
}));

jest.mock('../../../js/js_speak.js', () => ({
    js_speak: { fn_speak: jest.fn() },
}));

jest.mock('../../../js/protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

const C_PAD = {
    index: 0,
    id: 'Test Pad',
    mapping: '',
    timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false })),
    vibrationActuator: null,
};

let v_rafCb = null;
if (typeof window !== 'undefined') {
    window.requestAnimationFrame = (cb) => { v_rafCb = cb; return 1; };
    window.cancelAnimationFrame = () => {};
}
// pages normally load jquery-ui; the widget calls .draggable() on mount
if ($.fn && !$.fn.draggable) {
    $.fn.draggable = function () { return this; };
}

function fn_setNativeValue(el, value) {
    const setter = Object.getOwnPropertyDescriptor(
        el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype,
        'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
}

function fn_buttonRow(container, index) {
    const span = Array.from(container.querySelectorAll('span'))
        .find((el) => el.textContent.startsWith(`Button ${index}:`));
    return span ? span.closest('div') : null;
}

describe('gamepad configurator UI (WC-0058)', () => {
    let view;
    let root;

    beforeAll(() => {
        Object.defineProperty(navigator, 'getGamepads', {
            configurable: true,
            value: () => [C_PAD],
        });
    });

    afterAll(() => {
        delete navigator.getGamepads;
    });

    beforeEach(() => {
        C_PAD.buttons.forEach((b) => { b.pressed = false; b.value = 0; });
        v_rafCb = null;
        view = document.createElement('div');
        document.body.appendChild(view);
        root = createRoot(view);
    });

    afterEach(() => {
        act(() => root.unmount());
        document.body.innerHTML = '';
    });

    test('bind-by-press assigns the armed action to the pressed button', () => {
        act(() => { root.render(<ClssGamepadTester />); });

        // pick 'arm' in the bind-action select, then arm Bind
        const bindSelect = view.querySelector('select[title="Action to bind"]');
        expect(bindSelect).not.toBeNull();
        act(() => { fn_setNativeValue(bindSelect, 'arm'); });
        const bindButton = Array.from(view.querySelectorAll('button'))
            .find((b) => b.title && b.title.indexOf('bind-by-press') !== -1);
        expect(bindButton).not.toBeNull();
        act(() => { bindButton.click(); });
        expect(bindButton.textContent).toContain('Press a button');

        // physical press on button 4 -> one poll assigns 'arm' to it
        C_PAD.buttons[4].pressed = true;
        C_PAD.buttons[4].value = 1;
        act(() => { v_rafCb(); });

        const row = fn_buttonRow(view, 4);
        expect(row).not.toBeNull();
        const actionSelect = row.querySelectorAll('select')[0];
        expect(actionSelect.value).toBe('arm');
        // and the bind disarmed itself
        expect(bindButton.textContent).toContain('Bind');
    });

    test('the parameter form for fire_event has an event-name field', () => {
        js_localStorage.fn_setGamePadConfig('1', JSON.stringify({
            functionMappings: {},
            axisReversed: [],
            buttonsFunction: [{ actionId: 'fire_event', params: { event: 'gp.test', payload: { n: 1 } } }],
            buttonsFunctionAlt: [],
            buttonTypes: ['on/off'],
            mode: 1,
        }));

        act(() => { root.render(<ClssGamepadTester />); });

        expect(view.textContent).toContain('Event name');
        const inputs = Array.from(view.querySelectorAll('input[type="text"]'));
        const eventInput = inputs.find((i) => i.value === 'gp.test');
        expect(eventInput).toBeDefined();
    });

    test('the widget menu lists all 5 slots and shows slot names', () => {
        js_localStorage.fn_setGamePadConfig('3', JSON.stringify({
            functionMappings: {}, axisReversed: [], buttonsFunction: [], mode: 1,
            slotName: 'Racing',
        }));

        act(() => { root.render(<ClssGamePadControl p_index={0} />); });

        const texts = Array.from(view.querySelectorAll('#btnRXIndexDrop + .dropdown-menu .dropdown-item, .dropdown-menu .dropdown-item'))
            .map((a) => a.textContent);
        const settings = texts.filter((t) => t.indexOf('Settings') === 0);
        expect(settings.length).toBe(5);
        expect(settings.join('|')).toContain('Settings 3 — Racing');
        expect(settings.join('|')).toContain('Settings 5');
    });
});
