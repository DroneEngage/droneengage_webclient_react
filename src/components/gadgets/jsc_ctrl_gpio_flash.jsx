import React from 'react';

import { subscribeUnitField } from '../../js/store/unitStore.js';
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
 * is read fresh at render time rather than routed through the
 * subscription's snapshot value. Field-granular: re-render only when
 * this unit's m_GPIOs.m_gpios changes, replacing the coarse
 * EE_unitGPIOUpdated event (matches jsc_ctrl_gpio.jsx).
 */
export default class ClssCtrlGPIO_Flash extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
        };
        this.key = Math.random().toString();
        this.m_flag_mounted = false;
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            const me = this;
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_GPIOs.m_gpios', () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            }));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_gpioFlashOnOff() {
        const p_unit = this.props.p_unit;
        const gpio_flash = fn_writablePins(p_unit, js_andruavMessages.GPIO_CAMERA_FLASH_NAME);
        if (gpio_flash.length === 0) return; // only enabled once at least one GPIO exists

        const target_on = !fn_isGPIOFlashAllON(p_unit, gpio_flash);
        gpio_flash.forEach(element => {
            // PWM-mode pins need "d" in the wire message - the parser
            // drops a PWM write with no "d" (gpio_parser.cpp).
            p_unit.m_GPIOs.writeGPIOOnOff(element, target_on);
        });
    }

    render() {
        const { id, title, p_unit } = this.props;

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
            <i id={id ? id : this.key} key={this.key} className={css_flashGPIO + " css_large_icon"} title={title ? title : 'flash light'} onClick={() => this.fn_gpioFlashOnOff()}></i>
        );
    }
}
