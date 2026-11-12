/* eslint-disable testing-library/no-unnecessary-act */
/**
 * WC-0053 / TASK-41 - the gamepad tester must not permit a function on
 * the Home/Guide button (index 16).
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ClssGamepadTester from '../jsc_gamepadTester.jsx';
import { GAMEPAD_HOME_GUIDE_BUTTON_INDEX } from '../../../js/config/gamepadMap.js';

// checked at act() call time - safe to set after the imports
window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../js/app/js_main.js', () => ({
    fn_helpPage: jest.fn(),
    fn_do_modal_alert: jest.fn(),
}));

jest.mock('../../../js/js_speak.js', () => ({
    js_speak: { fn_speak: jest.fn() },
}));

// the tester page normally loads jquery-ui; the component itself does
// not need it, but keep the environment consistent with other pages.
if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    // run the gamepad poll loop once via componentDidMount's direct call;
    // never invoke the rAF callback so the loop does not spin in tests
    window.requestAnimationFrame = () => 1;
    window.cancelAnimationFrame = () => {};
}

const C_BUTTON_COUNT = 17;
const v_pad = {
    index: 0,
    id: 'Test Pad',
    mapping: '',
    timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: C_BUTTON_COUNT }, () => ({ pressed: false, value: 0, touched: false })),
};

function fn_buttonRow(container, index) {
    const span = Array.from(container.querySelectorAll('span'))
        .find((el) => el.textContent.startsWith(`Button ${index}:`));
    return span ? span.closest('div') : null;
}

describe('ClssGamepadTester Home/Guide button (WC-0053)', () => {
    let view;
    let root;

    beforeAll(() => {
        Object.defineProperty(navigator, 'getGamepads', {
            configurable: true,
            value: () => [v_pad],
        });
    });

    afterAll(() => {
        delete navigator.getGamepads;
    });

    beforeEach(() => {
        view = document.createElement('div');
        document.body.appendChild(view);
        root = createRoot(view);
    });

    afterEach(() => {
        act(() => root.unmount());
        document.body.innerHTML = '';
    });

    test('button 16 selects are disabled, other buttons are not', () => {
        act(() => { root.render(<ClssGamepadTester />); });

        const homeRow = fn_buttonRow(view, GAMEPAD_HOME_GUIDE_BUTTON_INDEX);
        expect(homeRow).not.toBeNull();
        const homeSelects = homeRow.querySelectorAll('select');
        expect(homeSelects.length).toBe(2);
        homeSelects.forEach((sel) => expect(sel.disabled).toBe(true));

        const normalRow = fn_buttonRow(view, 12);
        expect(normalRow).not.toBeNull();
        normalRow.querySelectorAll('select').forEach((sel) => expect(sel.disabled).toBe(false));
    });
});
