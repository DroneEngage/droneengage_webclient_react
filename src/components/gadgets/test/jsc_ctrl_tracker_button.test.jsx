globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ClssCtrlObjectTracker from '../jsc_ctrl_tracker_button.jsx';

const mockFacade = {
    API_CAPTURE_routeCamera: jest.fn(),
    API_EnableTracking: jest.fn(),
    API_PauseTracking: jest.fn(),
    API_EnableTracking_AIDriver: jest.fn(),
};

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => mockFacade,
}));

jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

jest.mock('../../../js/config/js_siteConfig.js', () => ({
    CONST_FEATURE: { DISABLE_TRACKING: true },
}));

jest.mock('../../../js/events/js_eventEmitter', () => ({
    js_eventEmitter: { fn_dispatch: jest.fn() },
}));

function fn_makeUnit(p_routes, p_has_capture = true) {
    const caps = p_has_capture
        ? { capture: { module: 'de_capture', advert: { module: 'de_capture' } } }
        : {};
    return {
        getPartyID: () => 'unit1',
        m_unitName: 'quad1',
        m_modules: { has_tracking: true },
        m_tracker: { m_enable_gui_tracker: false, m_active: false, m_ai_driven: false },
        m_Capabilities: {
            caps,
            state: { capture: { routes: p_routes } },
        },
    };
}

describe('ClssCtrlObjectTracker tracker source rules', () => {
    let container;
    let root;

    beforeEach(() => {
        for (const fn of Object.values(mockFacade)) fn.mockClear();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    function fn_render(unit, track) {
        act(() => {
            root.render(<ClssCtrlObjectTracker p_unit={unit} p_track={track} title="object tracker" />);
        });
        return container.querySelector('.bi-chevron-bar-contract');
    }

    function fn_click(icon) {
        act(() => {
            icon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }

    test('follow_stream routes once to this stream camera before enabling tracking', () => {
        const unit = fn_makeUnit({ trk: { cam: 'capture.cam0', pol: 1 } });
        const icon = fn_render(unit, { ln: 'cam1' });

        fn_click(icon);

        expect(mockFacade.API_CAPTURE_routeCamera).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_routeCamera).toHaveBeenCalledWith(unit, 'capture.cam1', 'trk');
        expect(mockFacade.API_EnableTracking).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_routeCamera.mock.invocationCallOrder[0])
            .toBeLessThan(mockFacade.API_EnableTracking.mock.invocationCallOrder[0]);
    });

    test('follow_stream on the routed camera enables without another route', () => {
        const unit = fn_makeUnit({ trk: { cam: 'capture.cam0', pol: 1 } });
        const icon = fn_render(unit, { ln: 'cam0' });

        fn_click(icon);

        expect(mockFacade.API_CAPTURE_routeCamera).not.toHaveBeenCalled();
        expect(mockFacade.API_EnableTracking).toHaveBeenCalledTimes(1);
    });

    test('fixed trk disables the button on another stream and names the fixed camera', () => {
        const unit = fn_makeUnit({ trk: { cam: 'capture.cam1', pol: 0 } });
        const icon = fn_render(unit, { ln: 'cam0' });

        expect(icon.className).toContain('disabled');
        expect(icon.className).toContain('text-muted');
        expect(icon.className).not.toContain('cursor_hand');
        expect(icon.getAttribute('title')).toBe('Tracker fixed to quad1.capture.cam1');

        fn_click(icon);

        expect(mockFacade.API_CAPTURE_routeCamera).not.toHaveBeenCalled();
        expect(mockFacade.API_EnableTracking).not.toHaveBeenCalled();
        expect(mockFacade.API_PauseTracking).not.toHaveBeenCalled();
    });

    test('fixed trk keeps the button working on the routed stream', () => {
        const unit = fn_makeUnit({ trk: { cam: 'capture.cam1', pol: 0 } });
        const icon = fn_render(unit, { ln: 'cam1' });

        expect(icon.className).toContain('cursor_hand');
        fn_click(icon);

        expect(mockFacade.API_CAPTURE_routeCamera).not.toHaveBeenCalled();
        expect(mockFacade.API_EnableTracking).toHaveBeenCalledTimes(1);
    });

    test('a unit without de_capture keeps the old enable behavior', () => {
        const unit = fn_makeUnit({}, false);
        const icon = fn_render(unit, { ln: 'cam0' });

        fn_click(icon);

        expect(mockFacade.API_CAPTURE_routeCamera).not.toHaveBeenCalled();
        expect(mockFacade.API_EnableTracking).toHaveBeenCalledTimes(1);
    });
});
