/* eslint-disable testing-library/no-unnecessary-act */
/**
 * WC-0057 / TASK-45 - toggle buttons show vehicle state.
 *
 * An ARM-bound button lights when the unit's AR telemetry field changes
 * to armed - with no button press - through subscribeUnitField.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ClssGamePadButtonControl } from '../jsc_gamepadControl.jsx';
import { js_andruav_gamepad } from '../../../js/gamepad/js_andruav_gamepad.js';
import * as js_session from '../../../js/state/session.js';
import { notifyUnitFieldChanged } from '../../../js/store/unitStore.js';

// checked at act() call time - safe to set after the imports
window.IS_REACT_ACT_ENVIRONMENT = true;

// jsc_gamepadControl pulls fn_gotoUnit_byPartyID from the app entry.
jest.mock('../../../js/app/js_main.js', () => ({
    fn_gotoUnit_byPartyID: jest.fn(),
}));

// js_andruav_ws.js spins up its singleton at module load.
jest.mock('../../../js/protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

const C_PARTY = 'party-widget-arm';
const c_unit = {
    getPartyID: () => C_PARTY,
    m_unitName: 'Widget Unit',
    m_isArmed: false,
    m_flightMode: 0,
    m_Telemetry: { m_rxEngaged: true },
};

function fn_padStatus() {
    return {
        p_buttons: [{ m_pressed: false, m_timestamp: 0, m_longPress: false, m_lastRepeatAt: 0 }],
        p_button_routing: [{ actionId: 'arm', params: {} }],
        p_button_routing_alt: [],
        p_shift_button: -1,
        p_button_type: ['on/off'],
    };
}

describe('gamepad widget button vehicle state (WC-0057)', () => {
    let container;
    let root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        c_unit.m_isArmed = false;
        js_session.fn_setAndruavUnitList({
            getEngagedUnitRX: () => c_unit,
            fn_getUnit: (party) => (party === C_PARTY ? c_unit : undefined),
        });
        jest.spyOn(js_andruav_gamepad, 'fn_getGamePad').mockReturnValue(fn_padStatus());
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
        jest.restoreAllMocks();
    });

    function fn_buttonCircle() {
        return container.querySelector('svg circle[fill]');
    }

    test('an ARM toggle button shows on when the AR field changes, with no press', () => {
        act(() => {
            root.render(<ClssGamePadButtonControl p_index={0} />);
        });

        // disarmed: the lit fill is 'none'
        expect(fn_buttonCircle().getAttribute('fill')).toBe('none');

        // vehicle reports armed - no button press involved
        c_unit.m_isArmed = true;
        act(() => {
            notifyUnitFieldChanged(C_PARTY, 'm_isArmed');
        });

        expect(fn_buttonCircle().getAttribute('fill')).not.toBe('none');
    });
});
