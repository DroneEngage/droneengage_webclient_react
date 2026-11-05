/**
 * @auth: Mohammad S. Hefny
 *
 * Fixed operator buttons for the GPIO well-known names
 * (mission_planner/PROTOCOL.md registry): camera_flash, flash_strobe,
 * screen_flash, vibrate. A button shows only while the unit reports at
 * least one writable pin of that name; a SYSTEM pin never gets a button.
 * The button state comes from m_GPIOs - it changes only when the 6520
 * GPIO status arrives, never from local state. Several pins may share
 * one name: all of them are written, as ClssCtrlGPIO_Flash does.
 */

import React from 'react';

import { useUnitField } from '../../../js/hooks/useUnitField.js'
import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages'


// well-known pin name -> icon pair, in button order
const C_WELL_KNOWN_BUTTONS = [
    { pin_name: js_andruavMessages.GPIO_CAMERA_FLASH_NAME, icon_off: 'bi-sun',           icon_on: 'bi-sun-fill' },
    { pin_name: js_andruavMessages.GPIO_FLASH_STROBE_NAME, icon_off: 'bi-lightning',     icon_on: 'bi-lightning-fill' },
    { pin_name: js_andruavMessages.GPIO_SCREEN_FLASH_NAME, icon_off: 'bi-display',       icon_on: 'bi-display-fill' },
    { pin_name: js_andruavMessages.GPIO_VIBRATE_NAME,      icon_off: 'bi-phone-vibrate', icon_on: 'bi-phone-vibrate-fill' },
];

/**
 * A button can write only digital outputs and PWM outputs - the module
 * parser ignores writes to every other mode, and SYSTEM pins are
 * module-owned with no operator write surface. Shared with
 * ClssCtrlGPIO_Flash so both write surfaces filter the same way.
 */
export function fn_isWritablePin(gpio) {
    return (gpio.gpio_type !== js_andruavMessages.CONST_GPIO_TYPE_SYSTEM)
        && ((gpio.pin_mode === js_andruavMessages.CONST_GPIO_PIN_MODE_OUTPUT)
            || (gpio.pin_mode === js_andruavMessages.CONST_GPIO_PIN_MODE_PWM_OUTPUT));
}

export function ClssCtrlGPIO_WellKnown({ p_unit }) {
    // re-render only when this unit's m_GPIOs.m_gpios changes - the pin
    // objects themselves are read fresh from the unit at render time
    // (same pattern as ClssCtrlGPIO_Flash).
    useUnitField(p_unit?.getPartyID(), 'm_GPIOs.m_gpios');

    const buttons = [];
    for (const button_def of C_WELL_KNOWN_BUTTONS) {
        const named_pins = p_unit.m_GPIOs.getGPIOByName(button_def.pin_name).filter(gpio => fn_isWritablePin(gpio));
        if (named_pins.length === 0) continue;

        const all_on = named_pins.every(gpio => p_unit.m_GPIOs.isGPIOOn(gpio));
        const css_icon = (all_on === true)
            ? 'bi ' + button_def.icon_on + ' text-danger'
            : 'bi ' + button_def.icon_off + ' text-success';

        buttons.push(
            <i key={button_def.pin_name}
                className={css_icon + ' cursor_hand css_large_icon'}
                title={button_def.pin_name}
                onClick={() => {
                    const target_on = !all_on;
                    named_pins.forEach(gpio => p_unit.m_GPIOs.writeGPIOOnOff(gpio, target_on));
                }} />
        );
    }

    if (buttons.length === 0) {
        return null;
    }

    return (
        <div className='row css_margin_zero padding_zero mb-1 al_c d-flex'>
            {buttons}
        </div>
    );
}
