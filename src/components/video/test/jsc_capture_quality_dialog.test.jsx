/**
 * WC-0080 — the de_capture quality dialog: stream presets send
 * CAPTURE_ACTION profiles on the 'stream' channel, the served mark moves
 * only when published state arrives, the trk rate select never offers a
 * value below lim.min_r, the native-mode control sits behind Advanced
 * options with a reconnect warning, and the toolbar control hides when
 * the unit has no de_capture advert.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../js/i18n.js';
import ClssCaptureQualityDialog from '../jsc_capture_quality_dialog.jsx';
import ClssCtrlCaptureQuality from '../jsc_ctrl_capture_quality.jsx';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';

const mockFacade = {
    API_CAPTURE_setChannelProfile: jest.fn(),
    API_CAPTURE_setCameraMode: jest.fn(),
};

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => mockFacade,
}));

jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

jest.mock('../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: jest.fn(),
}));

let mock_advanced = true;
jest.mock('../../../js/state/js_localStorage.js', () => ({
    js_localStorage: { fn_getAdvancedOptionsEnabled: () => mock_advanced },
}));

function fn_makeUnit(p_routes, p_result) {
    return {
        getPartyID: () => 'unit1',
        m_unitName: 'quad1',
        m_Capabilities: {
            caps: { capture: { module: 'de_capture', advert: { module: 'de_capture' } } },
            state: { capture: { routes: p_routes } },
        },
        m_Capture: { m_last_result: p_result ?? null },
    };
}

function fn_makeUnitNoCapture() {
    return {
        getPartyID: () => 'unit1',
        m_unitName: 'quad1',
        m_Capabilities: { caps: {}, state: {} },
        m_Capture: { m_last_result: null },
    };
}

describe('ClssCaptureQualityDialog', () => {
    let container;
    let root;

    beforeEach(() => {
        jest.clearAllMocks();
        mock_advanced = true;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    function fn_render(unit) {
        act(() => {
            root.render(<ClssCaptureQualityDialog p_unit={unit} p_anchor={{ x: 10, y: 10 }} fn_onClose={() => {}} />);
        });
        return container;
    }

    function fn_button(text) {
        return [...container.querySelectorAll('button')].find((b) => b.textContent === text);
    }

    function fn_click(node) {
        act(() => {
            node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }

    function fn_servedText() {
        const node = [...container.querySelectorAll('.text-muted')]
            .find((d) => d.textContent.startsWith('served:'));
        return node ? node.textContent : null;
    }

    test('the Low preset sends a stream profile and the served mark waits for state', () => {
        const routes = {
            stream: { cam: 'capture.cam0', pol: 0, req: { w: 0, h: 0, r: 0 }, srv: { w: 1280, h: 720, r: 30 }, lim: { min_r: 0 } },
            trk: { cam: 'capture.cam0', pol: 1, req: { w: 0, h: 0, r: 15 }, srv: { w: 0, h: 0, r: 15 }, lim: { min_r: 0 } },
        };
        const unit = fn_makeUnit(routes);
        fn_render(unit);

        expect(fn_servedText()).toBe('served: 1280x720 @ 30');

        fn_click(fn_button('Low'));
        expect(mockFacade.API_CAPTURE_setChannelProfile).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_setChannelProfile).toHaveBeenCalledWith(unit, 'stream', 320, 240, 10, 0);

        // the mark must not move on send — only the published state moves it
        expect(fn_servedText()).toBe('served: 1280x720 @ 30');

        unit.m_Capabilities.state.capture.routes.stream.srv = { w: 320, h: 240, r: 10 };
        fn_render(unit);
        expect(fn_servedText()).toBe('served: 320x240 @ 10');
    });

    test('Medium and High send their stream presets', () => {
        const unit = fn_makeUnit({ stream: { cam: 'capture.cam0', pol: 0 }, trk: { cam: '', pol: 1 } });
        fn_render(unit);

        fn_click(fn_button('Medium'));
        expect(mockFacade.API_CAPTURE_setChannelProfile).toHaveBeenCalledWith(unit, 'stream', 640, 480, 15, 0);

        fn_click(fn_button('High / Native'));
        expect(mockFacade.API_CAPTURE_setChannelProfile).toHaveBeenCalledWith(unit, 'stream', 0, 0, 0, 0);
    });

    test('the trk rate select offers no value below lim.min_r', () => {
        const routes = {
            stream: { cam: 'capture.cam0', pol: 0 },
            trk: { cam: 'capture.cam0', pol: 1, req: { w: 0, h: 0, r: 15 }, srv: { w: 0, h: 0, r: 15 }, lim: { min_r: 15 } },
        };
        const unit = fn_makeUnit(routes);
        fn_render(unit);

        const values = [...container.querySelectorAll('select option')].map((o) => Number(o.value));
        expect(values.length).toBeGreaterThan(0);
        for (const v of values) expect(v).toBeGreaterThanOrEqual(15);
        expect(values).not.toContain(5);
        expect(values).not.toContain(10);

        // a stale pick below the limit still sends a legal value
        const instance_unit = unit;
        fn_click(fn_button('Set'));
        const call = mockFacade.API_CAPTURE_setChannelProfile.mock.calls[0];
        expect(call[0]).toBe(instance_unit);
        expect(call[1]).toBe('trk');
        expect(call[4]).toBeGreaterThanOrEqual(15);
    });

    test('the native mode control is hidden until Advanced options are on', () => {
        const routes = { stream: { cam: 'capture.cam0', pol: 0 }, trk: { cam: '', pol: 1 } };
        const unit = fn_makeUnit(routes);

        mock_advanced = false;
        fn_render(unit);
        expect(fn_button('Restart camera')).toBeUndefined();

        mock_advanced = true;
        fn_render(unit);
        expect(fn_button('Restart camera')).toBeDefined();
    });

    test('the native mode control asks before the camera restart', () => {
        const routes = { stream: { cam: 'capture.cam0', pol: 0 }, trk: { cam: '', pol: 1 } };
        const unit = fn_makeUnit(routes);
        fn_render(unit);

        fn_click(fn_button('Restart camera'));
        expect(fn_do_modal_confirmation).toHaveBeenCalledTimes(1);
        expect(fn_do_modal_confirmation.mock.calls[0][1]).toMatch(/reconnect/i);
        expect(mockFacade.API_CAPTURE_setCameraMode).not.toHaveBeenCalled();

        fn_do_modal_confirmation.mock.calls[0][2](true);
        expect(mockFacade.API_CAPTURE_setCameraMode).toHaveBeenCalledWith(unit, 'capture.cam0', 640, 480, 15);
    });

    test('a RESULT with ok=false shows an error in the dialog', () => {
        const routes = { stream: { cam: 'capture.cam0', pol: 0 }, trk: { cam: '', pol: 1 } };
        const unit = fn_makeUnit(routes, { ok: false, err: 'device busy' });
        fn_render(unit);
        expect(container.textContent).toContain('device busy');
    });
});

describe('ClssCtrlCaptureQuality', () => {
    let container;
    let root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    test('the control is hidden for a unit with no de_capture advert', () => {
        act(() => {
            root.render(<ClssCtrlCaptureQuality p_unit={fn_makeUnitNoCapture()} fn_toggle_dialog={() => {}} />);
        });
        expect(container.querySelector('i.bi-sliders')).toBeNull();
    });

    test('the control shows for a unit that advertises de_capture', () => {
        act(() => {
            root.render(<ClssCtrlCaptureQuality p_unit={fn_makeUnit({})} fn_toggle_dialog={() => {}} />);
        });
        expect(container.querySelector('i.bi-sliders')).not.toBeNull();
    });
});
