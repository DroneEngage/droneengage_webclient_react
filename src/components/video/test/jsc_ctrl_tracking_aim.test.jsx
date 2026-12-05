globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ClssCtrlTrackingAim from '../jsc_ctrl_tracking_aim.jsx';
import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages.js';

let mock_can_tracking = true;
const mockFacade = { API_sendTrackingAim: jest.fn() };
const mockConfirm = jest.fn();

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => mockFacade,
}));

jest.mock('../../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: { fn_do_canTracking: () => mock_can_tracking },
}));

jest.mock('../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: (...args) => mockConfirm(...args),
}));

jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

function fn_makeUnit(p_tracking_active) {
    return {
        getPartyID: () => 'unit1',
        m_tracker: { m_active: p_tracking_active },
    };
}

describe('ClssCtrlTrackingAim (WC-0074)', () => {
    let container;
    let root;
    let unit;

    beforeEach(() => {
        mock_can_tracking = true;
        mockFacade.API_sendTrackingAim.mockClear();
        mockConfirm.mockClear();
        unit = fn_makeUnit(true);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    function fn_render(p_unit = unit) {
        act(() => {
            root.render(<ClssCtrlTrackingAim p_unit={p_unit} />);
        });
    }

    function fn_click(selector) {
        act(() => {
            container.querySelector(selector).dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }

    test('the five controls call the facade with the correct aim or distance step', () => {
        fn_render();

        fn_click('#tracking_aim_keep');
        expect(mockFacade.API_sendTrackingAim).toHaveBeenLastCalledWith(
            unit, js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_KEEP, null);

        fn_click('#tracking_aim_nearer');
        expect(mockFacade.API_sendTrackingAim).toHaveBeenLastCalledWith(unit, null, -1);

        fn_click('#tracking_aim_farther');
        expect(mockFacade.API_sendTrackingAim).toHaveBeenLastCalledWith(unit, null, 1);

        fn_click('#tracking_aim_fly_away');
        expect(mockFacade.API_sendTrackingAim).toHaveBeenLastCalledWith(
            unit, js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_FLY_AWAY, null);

        expect(mockFacade.API_sendTrackingAim).toHaveBeenCalledTimes(4);
        expect(container.querySelector('[id^="btn_tracking_aim_"]').textContent).toBe('FLY AWAY');
    });

    test('FLY_TO sends nothing until the user confirms', () => {
        fn_render();

        fn_click('#tracking_aim_fly_to');
        expect(mockConfirm).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_sendTrackingAim).not.toHaveBeenCalled();

        act(() => {
            mockConfirm.mock.calls[0][2](false);
        });
        expect(mockFacade.API_sendTrackingAim).not.toHaveBeenCalled();

        fn_click('#tracking_aim_fly_to');
        expect(mockConfirm).toHaveBeenCalledTimes(2);
        act(() => {
            mockConfirm.mock.calls[1][2](true);
        });

        expect(mockFacade.API_sendTrackingAim).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_sendTrackingAim).toHaveBeenCalledWith(
            unit, js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_FLY_TO, null);
        expect(container.querySelector('[id^="btn_tracking_aim_"]').textContent).toBe('FLY TO');
    });

    test('the control hides when tracking is not active', () => {
        fn_render(fn_makeUnit(false));

        expect(container.querySelector('[id^="btn_tracking_aim_"]')).toBeNull();
    });

    test('the control hides without the tracking permission', () => {
        mock_can_tracking = false;
        fn_render();

        expect(container.querySelector('[id^="btn_tracking_aim_"]')).toBeNull();
    });
});
