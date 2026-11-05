import React, { useState } from 'react';

import { useUnitField } from '../../js/hooks/useUnitField.js'
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages'
import { fn_isWritablePin } from '../modules/gpio/jsc_ctrl_gpio_wellknown.jsx'


/**
 * Writable pins of one name: digital and PWM outputs, never SYSTEM pins
 * (module-owned, no operator write surface).
 */
function fn_writablePins(p_unit, p_pin_name) {
    return p_unit.m_GPIOs.getGPIOByName(p_pin_name).filter(element => fn_isWritablePin(element));
}

function fn_isGPIOFlashAllON(p_unit, gpio_flash) {
    let count = 0;

    gpio_flash.forEach(element => {
        if (p_unit.m_GPIOs.isGPIOOn(element) === true) {
            count++;
        }
    });
    return (count === gpio_flash.length);
}

/**
 * GPIO-flash state (on/off/enabled) is derived via a method call
 * (m_GPIOs.getGPIOByName(...)) rather than a plain dot-path field, so it
 * is read fresh at render time (same as the original) rather than routed
 * through useUnitField's return value. Field-granular: re-render only when
 * this unit's m_GPIOs.m_gpios changes, replacing the coarse
 * EE_unitGPIOUpdated event (matches jsc_ctrl_gpio.jsx).
 */
export default function ClssCtrlGPIO_Flash({ id, className, title, p_unit }) {
    const key = useState(() => Math.random().toString())[0];

    useUnitField(p_unit?.getPartyID(), 'm_GPIOs.m_gpios');

    const fnl_gpioFlashOnOff = (e) => {
        const gpio_flash = fn_writablePins(p_unit, js_andruavMessages.GPIO_CAMERA_FLASH_NAME);
        if (gpio_flash.length === 0) return; // matches original: only enabled once at least one GPIO exists

        const target_on = !fn_isGPIOFlashAllON(p_unit, gpio_flash);
        gpio_flash.forEach(element => {
            // PWM-mode pins need "d" in the wire message - the parser
            // drops a PWM write with no "d" (gpio_parser.cpp).
            p_unit.m_GPIOs.writeGPIOOnOff(element, target_on);
        });
    };

    if (p_unit.fn_getIsDE() === false) {
        return ("");
    }

    let css_flashGPIO = ' bi bi-sun ';

    const gpio_flash = fn_writablePins(p_unit, js_andruavMessages.GPIO_CAMERA_FLASH_NAME);

    if (gpio_flash.length > 0) {
        if (fn_isGPIOFlashAllON(p_unit, gpio_flash) === true) {
            css_flashGPIO = " bi bi-sun-fill text-danger cursor_hand ";
        }
        else {
            css_flashGPIO = " bi bi-sun text-success cursor_hand ";
        }
    }
    else {
        css_flashGPIO = " bi bi-sun txt-theme-aware ";
    }

    return (
        <i id={id ? id : key} key={key} className={css_flashGPIO + " css_large_icon"} title={title ? title : 'flash light'} onClick={fnl_gpioFlashOnOff}></i>
    );
}
