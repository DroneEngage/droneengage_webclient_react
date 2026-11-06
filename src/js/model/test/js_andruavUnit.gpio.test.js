/*jshint esversion: 6 */
/**
 * GPIO model tests for AN-0118: getGPIOByName compares pin names in
 * lowercase (well-known names registry, mission_planner/PROTOCOL.md),
 * isGPIOOn reads a digital pin at pin_value 1 and a PWM pin at a nonzero
 * pwm_width, and writeGPIOOnOff sends a PWM write with "d" - the module
 * parser drops a PWM write that has no "d" (gpio_parser.cpp).
 */
import { CAndruavUnitObject } from '../js_andruavUnit.js';
import { GPIO_CAMERA_FLASH_NAME } from '../../protocol/messages/js_andruavMessages.js';

// writeGPIOOnOff sends through the facade - capture the calls
const mock_writes = [];
jest.mock('../../state/session.js', () => ({
    fn_getAndruavClient: () => null,
    fn_getAndruavFacade: () => ({
        API_writeGPIO: (unit, module_key, pin_number, value) => mock_writes.push({ kind: 'digital', module_key, pin_number, value }),
        API_writeGPIO_PWM: (unit, module_key, pin_number, freq, duty) => mock_writes.push({ kind: 'pwm', module_key, pin_number, freq, duty }),
    }),
}));

function fn_makeUnit() {
    const unit = new CAndruavUnitObject();
    unit.init();
    unit.setPartyID('party-gpio-test');
    return unit;
}

beforeEach(() => {
    mock_writes.length = 0;
});

describe('C_GPIO.getGPIOByName', () => {
    test('compares pin names in lowercase on both sides', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([
            { i: 0, b: 3, m: 1, t: 0, v: 0, n: 'Camera_Flash' },
            { i: 0, b: 5, m: 1, t: 0, v: 0, n: 'VIBRATE' },
        ]);

        expect(unit.m_GPIOs.getGPIOByName(GPIO_CAMERA_FLASH_NAME).length).toBe(1);
        expect(unit.m_GPIOs.getGPIOByName('vibrate').length).toBe(1);
        expect(unit.m_GPIOs.getGPIOByName('CAMERA_FLASH').length).toBe(1);
    });

    test('returns every pin that shares the name', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([
            { i: 0, b: 3, m: 1, t: 0, v: 0, n: 'camera_flash' },
            { i: 1, b: 4, m: 1, t: 0, v: 1, n: 'camera_flash' },
            { i: 0, b: 6, m: 1, t: 0, v: 0, n: 'screen_flash' },
        ]);

        const pins = unit.m_GPIOs.getGPIOByName('camera_flash');
        expect(pins.length).toBe(2);
        expect(unit.m_GPIOs.getGPIOByName('buzzer').length).toBe(0);
    });
});

describe('C_GPIO.isGPIOOn', () => {
    test('a digital pin is on at pin_value 1', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 3, m: 1, t: 0, v: 1, n: 'vibrate' }]);
        const pin = unit.m_GPIOs.getGPIOByName('vibrate')[0];

        expect(unit.m_GPIOs.isGPIOOn(pin)).toBe(true);
        pin.pin_value = 0;
        expect(unit.m_GPIOs.isGPIOOn(pin)).toBe(false);
    });

    test('a PWM pin is on while its frequency is nonzero - v:0 is off', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 18, m: 2, t: 0, v: 100, d: 1024, n: 'camera_flash' }]);
        const pin = unit.m_GPIOs.getGPIOByName('camera_flash')[0];

        expect(unit.m_GPIOs.isGPIOOn(pin)).toBe(true);
        pin.pin_value = 0;
        expect(unit.m_GPIOs.isGPIOOn(pin)).toBe(false);
    });

    test('a PWM pin reporting v:0 is off even with a stale duty width', () => {
        // the phone keeps its last duty in 'd' after an off write
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 4, m: 2, t: 0, v: 0, d: 512, n: 'flash_strobe' }]);
        const pin = unit.m_GPIOs.getGPIOByName('flash_strobe')[0];

        expect(unit.m_GPIOs.isGPIOOn(pin)).toBe(false);
    });
});

describe('C_GPIO.writeGPIOOnOff', () => {
    test('a digital pin gets a plain on/off write', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 3, m: 1, t: 0, v: 0, n: 'vibrate' }]);
        const pin = unit.m_GPIOs.getGPIOByName('vibrate')[0];

        unit.m_GPIOs.writeGPIOOnOff(pin, true);
        expect(mock_writes).toEqual([{ kind: 'digital', module_key: 0, pin_number: 3, value: 1 }]);
    });

    test('a PWM pin gets a write with "d" - never a plain write', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 18, m: 2, t: 0, v: 100, d: 0, n: 'camera_flash' }]);
        const pin = unit.m_GPIOs.getGPIOByName('camera_flash')[0];

        unit.m_GPIOs.writeGPIOOnOff(pin, true);
        // the parser drops a PWM write with no "d" - it must be there
        expect(mock_writes).toEqual([{ kind: 'pwm', module_key: 0, pin_number: 18, freq: 100, duty: 1024 }]);
    });

    test('a PWM pin with no reported frequency uses the default 100 Hz', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 18, m: 2, t: 0, v: 0, d: 0, n: 'camera_flash' }]);
        const pin = unit.m_GPIOs.getGPIOByName('camera_flash')[0];

        unit.m_GPIOs.writeGPIOOnOff(pin, true);
        expect(mock_writes[0]).toEqual({ kind: 'pwm', module_key: 0, pin_number: 18, freq: 100, duty: 1024 });
    });

    test('a PWM off sends v:0 - the "off" every implementation reads', () => {
        const unit = fn_makeUnit();
        unit.m_GPIOs.addGPIO([{ i: 0, b: 18, m: 2, t: 0, v: 100, d: 1024, n: 'camera_flash' }]);
        const pin = unit.m_GPIOs.getGPIOByName('camera_flash')[0];

        unit.m_GPIOs.writeGPIOOnOff(pin, false);
        expect(mock_writes[0]).toEqual({ kind: 'pwm', module_key: 0, pin_number: 18, freq: 0, duty: 0 });
    });
});
