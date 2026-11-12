/* eslint-disable testing-library/no-unnecessary-act */
/**
 * WC-0053 / TASK-41 - gamepad widget fixes.
 *
 *  - ClssGamePadButtonControl read p_button_routing before the null
 *    check, so a missing pad at the active index threw on render.
 *  - ClssGamePadButton.shouldComponentUpdate watched only p_pressed,
 *    so a changed function label never re-rendered.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import $ from 'jquery';
import ClssGamePadControl from '../jsc_gamepadControl.jsx';
import { ClssGamePadButton } from '../jsc_gamepad_button.jsx';
import { js_andruav_gamepad } from '../../../js/gamepad/js_andruav_gamepad.js';

// checked at act() call time - safe to set after the imports
window.IS_REACT_ACT_ENVIRONMENT = true;

// jsc_gamepadControl pulls fn_gotoUnit_byPartyID from the app entry -
// that module has heavy side effects, mock it.
jest.mock('../../../js/app/js_main.js', () => ({
    fn_gotoUnit_byPartyID: jest.fn(),
}));

// js_andruav_ws.js spins up its singleton at module load.
jest.mock('../../../js/protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

// jsdom has no rAF and pages normally load jquery-ui - provide both.
if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
}
if ($.fn && !$.fn.draggable) {
    $.fn.draggable = function () { return this; };
}

const m_roots = [];
function fn_render(element) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(element); });
    return view;
}

beforeEach(() => {
    js_andruav_gamepad.v_controllers = {};
    js_andruav_gamepad.v_animationFrameId = null;
});

afterEach(() => {
    m_roots.splice(0).forEach((root) => act(() => root.unmount()));
    document.body.innerHTML = '';
});

describe('ClssGamePadControl with no pad at its index (WC-0053)', () => {
    test('renders without throwing when the active index has no pad', () => {
        // a pad exists (so the widget shows its controls) but not at
        // index 0 - the active gamepad index
        js_andruav_gamepad.fn_addGamePad(js_andruav_gamepad, {
            index: 1, id: 'pad-one', buttons: [], axes: [], vibrationActuator: null,
        });

        const view = fn_render(<ClssGamePadControl p_index={0} />);
        expect(view.querySelector('.gp_buttons')).not.toBeNull();
    });
});

describe('ClssGamePadButton re-render (WC-0053)', () => {
    test('re-renders when its function label changes', () => {
        const view = document.createElement('div');
        document.body.appendChild(view);
        const root = createRoot(view);
        m_roots.push(root);

        const props = {
            t: 0,
            function: 'ARM',
            color_active: '#FF4444',
            color_inactive: 'none',
            p_pressed: false,
        };
        act(() => { root.render(<ClssGamePadButton {...props} />); });
        expect(view.querySelector('div[title="ARM"]')).not.toBeNull();

        act(() => { root.render(<ClssGamePadButton {...props} function="RTL" />); });
        expect(view.querySelector('div[title="RTL"]')).not.toBeNull();
        expect(view.querySelector('div[title="ARM"]')).toBeNull();
    });
});
