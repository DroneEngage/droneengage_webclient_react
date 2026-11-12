/**
 * AN-0118 — the GPIO tab shows fixed operator buttons for the
 * well-known pin names camera_flash, flash_strobe, screen_flash and
 * vibrate. A button shows only while the unit reports a writable pin of
 * that name, takes its state from m_GPIOs (it changes only when the
 * 6520 GPIO status arrives - simulated here by addGPIO +
 * notifyUnitFieldChanged), writes every pin that shares the name, and a
 * PWM pin gets a write with "d" (gpio_parser.cpp drops one without).
 * SYSTEM pins never get a button.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ClssCtrlGPIO } from '../jsc_ctrl_gpio.jsx';
import { ClssCtrlGPIO_WellKnown } from '../jsc_ctrl_gpio_wellknown.jsx';
import ClssCtrlGPIO_Flash from '../../../gadgets/jsc_ctrl_gpio_flash.jsx';
import { CAndruavUnitObject } from '../../../../js/model/js_andruavUnit.js';
import { notifyUnitFieldChanged } from '../../../../js/store/unitStore.js';

// the writes and the status request go through the facade - capture them
const mock_writes = [];
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavClient: () => null,
    fn_getAndruavUnitList: () => undefined,
    fn_getAndruavFacade: () => ({
        API_requestGPIOStatus: () => {},
        API_writeGPIO: (unit, module_key, pin_number, value) => mock_writes.push({ kind: 'digital', module_key, pin_number, value }),
        API_writeGPIO_PWM: (unit, module_key, pin_number, freq, duty) => mock_writes.push({ kind: 'pwm', module_key, pin_number, freq, duty }),
    }),
}));

// the tab hides its controls when logged out (0e54fa95) - the tests run
// as a logged-in client
jest.mock('../../../../js/protocol/auth/js_andruav_auth.js', () => {
    const actual = jest.requireActual('../../../../js/protocol/auth/js_andruav_auth.js');
    actual.js_andruavAuth.fn_logined = () => true;
    return actual;
});

function fn_makeUnit() {
    const unit = new CAndruavUnitObject();
    unit.init();
    unit.setPartyID('party-gpio-ctrl-test');
    return unit;
}

/** Simulate a 6520 GPIO_STATUS arrival + the store notify it raises. */
function fn_gpioStatusArrives(unit, gpio_array) {
    act(() => {
        unit.m_GPIOs.addGPIO(gpio_array);
        notifyUnitFieldChanged(unit.getPartyID(), 'm_GPIOs.m_gpios');
    });
}

function fn_render(p_unit, p_component) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
        root.render(p_component);
    });
    return { container, root };
}

function fn_click(p_el) {
    act(() => {
        p_el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

beforeEach(() => {
    mock_writes.length = 0;
    document.body.innerHTML = '';
});

describe('ClssCtrlGPIO_WellKnown', () => {
    test('shows one button for each reported well-known name', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([
            { i: 0, b: 3, m: 1, t: 0, v: 0, n: 'camera_flash' },
            { i: 0, b: 4, m: 1, t: 0, v: 0, n: 'flash_strobe' },
            { i: 0, b: 5, m: 1, t: 0, v: 0, n: 'screen_flash' },
            { i: 0, b: 6, m: 1, t: 0, v: 0, n: 'vibrate' },
        ]);
        const { container } = fn_render(unit, <ClssCtrlGPIO_WellKnown p_unit={unit} />);

        for (const name of ['camera_flash', 'flash_strobe', 'screen_flash', 'vibrate']) {
            expect(container.querySelector('i[title="' + name + '"]')).not.toBeNull();
        }
    });

    test('shows no button for a name the unit does not report', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 3, m: 1, t: 0, v: 0, n: 'camera_flash' }]);
        const { container } = fn_render(unit, <ClssCtrlGPIO_WellKnown p_unit={unit} />);

        expect(container.querySelector('i[title="camera_flash"]')).not.toBeNull();
        expect(container.querySelector('i[title="flash_strobe"]')).toBeNull();
        expect(container.querySelector('i[title="screen_flash"]')).toBeNull();
        expect(container.querySelector('i[title="vibrate"]')).toBeNull();
    });

    test('shows nothing when the unit reports no pin at all', () => {
        const unit = fn_makeUnit();
        const { container } = fn_render(unit, <ClssCtrlGPIO_WellKnown p_unit={unit} />);

        expect(container.innerHTML).toBe('');
    });

    test('a SYSTEM pin gets no button', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([
            { i: 0, b: 2, m: 1, t: 1, v: 1, n: 'power_led' },
            { i: 0, b: 6, m: 1, t: 1, v: 0, n: 'vibrate' },
        ]);
        const { container } = fn_render(unit, <ClssCtrlGPIO_WellKnown p_unit={unit} />);

        expect(container.innerHTML).toBe('');
    });

    test('an input pin of a well-known name gets no button either', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 3, m: 0, t: 0, v: 0, n: 'camera_flash' }]);
        const { container } = fn_render(unit, <ClssCtrlGPIO_WellKnown p_unit={unit} />);

        expect(container.querySelector('i[title="camera_flash"]')).toBeNull();
    });

    test('a click writes every pin that shares the name', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([
            { i: 0, b: 3, m: 1, t: 0, v: 0, n: 'camera_flash' },
            { i: 1, b: 4, m: 1, t: 0, v: 0, n: 'camera_flash' },
        ]);
        const { container } = fn_render(unit, <ClssCtrlGPIO_WellKnown p_unit={unit} />);

        fn_click(container.querySelector('i[title="camera_flash"]'));
        expect(mock_writes).toEqual([
            { kind: 'digital', module_key: 0, pin_number: 3, value: 1 },
            { kind: 'digital', module_key: 1, pin_number: 4, value: 1 },
        ]);
    });

    test('a PWM-mode pin gets a write with "d"', () => {
        // v:0 is the "off" every module reads; the phone keeps its last
        // duty in 'd', and a turn-on reuses it (with the default 100 Hz)
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 18, m: 2, t: 0, v: 0, d: 512, n: 'camera_flash' }]);
        const { container } = fn_render(unit, <ClssCtrlGPIO_WellKnown p_unit={unit} />);

        fn_click(container.querySelector('i[title="camera_flash"]'));
        expect(mock_writes).toEqual([{ kind: 'pwm', module_key: 0, pin_number: 18, freq: 100, duty: 512 }]);
    });
});

describe('ClssCtrlGPIO tab', () => {
    test('the well-known buttons sit above the generic pin list', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([
            { i: 0, b: 3, m: 1, t: 0, v: 0, n: 'camera_flash' },
            { i: 0, b: 6, m: 1, t: 0, v: 0, n: 'vibrate' },
        ]);
        const { container } = fn_render(unit, <ClssCtrlGPIO p_unit={unit} className="ctl_gpio_root" />);

        const tab = container.querySelector('.ctl_gpio_root');
        const first_row = tab.firstElementChild;
        // the first row is the well-known buttons row
        expect(first_row.querySelector('i[title="camera_flash"]')).not.toBeNull();
        expect(first_row.querySelector('i[title="vibrate"]')).not.toBeNull();
        // the generic pin list stays: pin number 3 is still rendered below
        expect(tab.textContent).toContain('3');
        expect(tab.textContent).toContain('camera_flash');
    });

    test('the button changes state only after a 6520 status arrives', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 3, m: 1, t: 0, v: 0, n: 'camera_flash' }]);
        const { container } = fn_render(unit, <ClssCtrlGPIO p_unit={unit} className="ctl_gpio_root" />);
        const button = container.querySelector('i[title="camera_flash"]');
        expect(button.className).toContain('bi-sun ');
        expect(button.className).toContain('text-success');

        fn_click(button);
        // the write went out but the icon is still "off" - no local state
        expect(mock_writes).toEqual([{ kind: 'digital', module_key: 0, pin_number: 3, value: 1 }]);
        expect(button.className).not.toContain('bi-sun-fill');

        // the 6520 status arrives: now the icon flips to "on"
        fn_gpioStatusArrives(unit, [{ i: 0, b: 3, m: 1, t: 0, v: 1, n: 'camera_flash' }]);
        expect(button.className).toContain('bi-sun-fill');
        expect(button.className).toContain('text-danger');
    });
});

describe('ClssCtrlGPIO_Flash sun button', () => {
    test('it turns on a PWM-mode pin named camera_flash - the write carries "d"', () => {
        const unit = fn_makeUnit();
        unit.fn_setIsDE(true); // the sun gadget shows only on a DroneEngage unit
        unit.m_GPIOs.addGPIO([{ i: 0, b: 18, m: 2, t: 0, v: 0, d: 0, n: 'camera_flash' }]);
        const { container } = fn_render(unit, <ClssCtrlGPIO_Flash p_unit={unit} />);

        fn_click(container.querySelector('i'));
        // a plain write has no "d" and the parser drops it - the PWM
        // command is used instead
        expect(mock_writes).toEqual([{ kind: 'pwm', module_key: 0, pin_number: 18, freq: 100, duty: 1024 }]);
    });

    test('a digital camera_flash pin still gets a plain on/off write', () => {
        const unit = fn_makeUnit();
        unit.fn_setIsDE(true);
        unit.m_GPIOs.addGPIO([{ i: 0, b: 3, m: 1, t: 0, v: 0, n: 'camera_flash' }]);
        const { container } = fn_render(unit, <ClssCtrlGPIO_Flash p_unit={unit} />);

        fn_click(container.querySelector('i'));
        expect(mock_writes).toEqual([{ kind: 'digital', module_key: 0, pin_number: 3, value: 1 }]);
    });
});
