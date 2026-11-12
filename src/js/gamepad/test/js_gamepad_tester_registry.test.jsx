/* eslint-disable testing-library/no-unnecessary-act */
/*jshint esversion: 6 */
/**
 * WC-0055 / TASK-43 - the tester action list comes from the registry:
 * a newly registered action shows in the tester with no tester change.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ClssGamepadTester from '../../../components/gamepad/jsc_gamepadTester.jsx';
import { js_gamepadActionRegistry } from '../js_gamepad_action_registry.js';

// checked at act() call time - safe to set after the imports
window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../js/app/js_main.js', () => ({
    fn_helpPage: jest.fn(),
    fn_do_modal_alert: jest.fn(),
}));

jest.mock('../../../js/js_speak.js', () => ({
    js_speak: { fn_speak: jest.fn() },
}));

if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    // run the gamepad poll loop once via componentDidMount's direct call;
    // never invoke the rAF callback so the loop does not spin in tests
    window.requestAnimationFrame = () => 1;
    window.cancelAnimationFrame = () => {};
}

const C_BUTTON_COUNT = 12;
const v_pad = {
    index: 0,
    id: 'Test Pad',
    mapping: '',
    timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: C_BUTTON_COUNT }, () => ({ pressed: false, value: 0, touched: false })),
};

describe('ClssGamepadTester action list from registry (WC-0055)', () => {
    let view;
    let root;

    beforeAll(() => {
        Object.defineProperty(navigator, 'getGamepads', {
            configurable: true,
            value: () => [v_pad],
        });
        js_gamepadActionRegistry.fn_registerAction({
            id: 'test_registry_probe',
            label: 'TEST_PROBE',
            category: 'test',
            paramsSchema: {},
            safetyClass: 'normal',
            execute: () => {},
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

    test('a new registry entry shows in the tester with no tester change', () => {
        act(() => { root.render(<ClssGamepadTester />); });

        const v_options = Array.from(view.querySelectorAll('select option'));
        const v_probe = v_options.find((o) => o.value === 'test_registry_probe');
        expect(v_probe).toBeDefined();
        expect(v_probe.textContent).toBe('TEST_PROBE');
        // every registry action is offered
        js_gamepadActionRegistry.fn_getActions().forEach((action) => {
            expect(v_options.some((o) => o.value === action.id)).toBe(true);
        });
    });
});
