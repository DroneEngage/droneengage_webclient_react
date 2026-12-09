globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ClssCtrlTrackedCamera from '../jsc_ctrl_tracked_camera.jsx';

const mockFacade = {
    API_CAPTURE_routeCamera: jest.fn(),
};

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => mockFacade,
}));

jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

function fn_makeUnit(p_routes) {
    return {
        getPartyID: () => 'unit1',
        m_unitName: 'quad1',
        m_Capabilities: {
            caps: { capture: { module: 'de_capture', advert: { module: 'de_capture' } } },
            state: { capture: { routes: p_routes } },
        },
        m_Video: {
            m_videoTracks: [{ ln: 'cam0' }, { ln: 'cam1' }],
        },
    };
}

describe('ClssCtrlTrackedCamera tracker source rules', () => {
    let container;
    let root;

    beforeEach(() => {
        mockFacade.API_CAPTURE_routeCamera.mockClear();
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
            root.render(<ClssCtrlTrackedCamera p_unit={unit} p_track={track} id="test" />);
        });
        return container.querySelector('#trackedCam_test');
    }

    function fn_click(node) {
        act(() => {
            node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }

    test('follow_stream click sends one route and the mark waits for published state', () => {
        const routes = { trk: { cam: 'capture.cam0', pol: 1 } };
        const unit = fn_makeUnit(routes);
        let control = fn_render(unit, { ln: 'cam1' });

        expect(control.getAttribute('title')).toBe('Track camera quad1.capture.cam1');
        fn_click(control);

        expect(mockFacade.API_CAPTURE_routeCamera).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_routeCamera).toHaveBeenCalledWith(unit, 'capture.cam1', 'trk');
        expect(unit.m_Capabilities.state.capture.routes.trk.cam).toBe('capture.cam0');
        expect(container.querySelector('#trackedCam_test').getAttribute('title')).toBe('Track camera quad1.capture.cam1');

        unit.m_Capabilities.state.capture.routes.trk.cam = 'capture.cam1';
        control = fn_render(unit, { ln: 'cam1' });
        expect(control.getAttribute('title')).toBe('Tracked camera: quad1.capture.cam1');
    });

    test('fixed trk hides the pick control on another stream', () => {
        const unit = fn_makeUnit({ trk: { cam: 'capture.cam1', pol: 0 } });
        const control = fn_render(unit, { ln: 'cam0' });

        expect(control).toBeNull();
    });

    test('fixed trk keeps only a passive mark on the routed stream', () => {
        const unit = fn_makeUnit({ trk: { cam: 'capture.cam1', pol: 0 } });
        const control = fn_render(unit, { ln: 'cam1' });

        expect(control).not.toBeNull();
        expect(control.getAttribute('title')).toBe('Tracked camera: quad1.capture.cam1');
        fn_click(control);
        expect(mockFacade.API_CAPTURE_routeCamera).not.toHaveBeenCalled();
    });
});
