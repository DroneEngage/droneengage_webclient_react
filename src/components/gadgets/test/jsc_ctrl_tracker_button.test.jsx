/* eslint-disable testing-library/no-unnecessary-act */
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

const fired = [];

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

jest.mock('../../../js/fleet/js_operatorActions.js', () => ({
    js_operatorActions: {
        fn_fireEvent: (run, event, payload, partyId) => {
            fired.push({ run, event, payload, partyId });
        },
    },
}));

function fn_makeUnit(p_routes, p_has_capture = true) {
    const caps = p_has_capture
        ? { capture: { module: 'de_capture', advert: { module: 'de_capture' } }
    }
        : {};
    return {
        getPartyID: () => 'unit1',
        m_unitName: 'quad1',
        m_modules: { has_tracking: true },
        m_tracker: {
            m_enable_gui_tracker: false,
            m_active: false,
            m_detected: false,
            m_ai_driven: false,
        },
        m_Capabilities: {
            caps,
            state: { capture: { routes: p_routes } },
        },
        m_Supervisor: { run: 'run-1' },
    };
}

function fn_liveAiModules() {
    return { has_tracking: true, has_ai_recognition: true, has_ai_recognition_alive: true };
}

describe('ClssCtrlObjectTracker tracker source rules', () => {
    let container;
    let root;

    beforeEach(() => {
        for (const fn of Object.values(mockFacade)) fn.mockClear();
        fired.length = 0;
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

describe('ClssCtrlObjectTracker TRACK colour table (WC-0095)', () => {
    let container;
    let root;

    beforeEach(() => {
        for (const fn of Object.values(mockFacade)) fn.mockClear();
        fired.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    function fn_trackIcon(tracker, modules = { has_tracking: true }) {
        const unit = fn_makeUnit({});
        unit.m_tracker = { ...unit.m_tracker, ...tracker };
        unit.m_modules = modules;
        act(() => {
            root.render(<ClssCtrlObjectTracker p_unit={unit} title="object tracker" />);
        });
        return container.querySelector('.bi-chevron-bar-contract');
    }

    test('no tracker module is grey and disabled', () => {
        const icon = fn_trackIcon({}, { has_tracking: false });
        expect(icon.className).toContain('text-muted');
        expect(icon.className).toContain('disabled');
        expect(icon.getAttribute('aria-disabled')).toBe('true');
        act(() => { icon.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(mockFacade.API_EnableTracking).not.toHaveBeenCalled();
    });

    test('tracker off is the neutral white state', () => {
        const icon = fn_trackIcon({ m_enable_gui_tracker: false, m_active: false, m_detected: false });
        expect(icon.className).toContain('txt-theme-aware');
        expect(icon.className).not.toContain('text-warning');
        expect(icon.className).not.toContain('text-danger');
        expect(icon.className).not.toContain('text-muted');
    });

    test('tracker armed without a target is yellow', () => {
        const icon = fn_trackIcon({ m_enable_gui_tracker: true, m_active: true, m_detected: false });
        expect(icon.className).toContain('text-warning');
        expect(icon.className).not.toContain('text-danger');
    });

    test('tracker with a target is red', () => {
        const icon = fn_trackIcon({ m_enable_gui_tracker: true, m_active: true, m_detected: true });
        expect(icon.className).toContain('text-danger');
    });
});

describe('ClssCtrlObjectTracker AI Driver chip (WC-0091/WC-0095)', () => {
    let container;
    let root;

    beforeEach(() => {
        for (const fn of Object.values(mockFacade)) fn.mockClear();
        fired.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    function fn_chip(p_modules, p_ai_driven, fn_configure) {
        const unit = fn_makeUnit({});
        unit.m_modules = p_modules;
        unit.m_tracker.m_ai_driven = p_ai_driven;
        if (fn_configure) fn_configure(unit);
        act(() => {
            root.render(<ClssCtrlObjectTracker p_unit={unit} title="object tracker" />);
        });
        return container.querySelector('.bi-cpu');
    }

    function fn_click(chip) {
        act(() => { chip.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    }

    test('no AI module: the chip is muted, says why and ignores clicks, even with ai_priority on', () => {
        const chip = fn_chip({ has_tracking: true }, true);
        expect(chip.className).toContain('text-muted');
        expect(chip.className).not.toContain('text-success');
        expect(chip.getAttribute('title')).toContain('no AI module runs');
        expect(chip.getAttribute('aria-disabled')).toBe('true');
        fn_click(chip);
        expect(mockFacade.API_EnableTracking_AIDriver).not.toHaveBeenCalled();
    });

    test('a stopped AI module also mutes the chip', () => {
        const chip = fn_chip({ has_tracking: true, has_ai_recognition: true, has_ai_recognition_alive: false }, true);
        expect(chip.className).toContain('text-muted');
    });

    test('a live AI module keeps the legacy fallback green when AI-driven, clickable', () => {
        const chip = fn_chip(fn_liveAiModules(), true);
        expect(chip.className).toContain('text-success');
        expect(chip.getAttribute('aria-disabled')).toBeNull();
        fn_click(chip);
        expect(mockFacade.API_EnableTracking_AIDriver).toHaveBeenCalledTimes(1);
    });

    test('the reported ai_priority wins over the legacy field: true is green', () => {
        const chip = fn_chip(fn_liveAiModules(), false, (unit) => {
            unit.m_Capabilities.state.visual_tracker = { ai_priority: true };
        });
        expect(chip.className).toContain('text-success');
    });

    test('the reported ai_priority wins over the legacy field: false is neutral', () => {
        const chip = fn_chip(fn_liveAiModules(), true, (unit) => {
            unit.m_Capabilities.state.visual_tracker = { ai_priority: false };
        });
        expect(chip.className).not.toContain('text-success');
        expect(chip.className).toContain('txt-theme-aware');
    });

    test('a chip press while the EYE runs sends the toggle and shows pending yellow', () => {
        const chip = fn_chip(fn_liveAiModules(), false, (unit) => {
            unit.m_tracker_ai = { m_active: true, m_detected: false };
            unit.m_Capabilities.state.visual_tracker = { ai_priority: false };
            unit.m_Capabilities.state.perceive = {
                detecting: true,
                classes: ['person'],
                active_classes: ['person'],
            };
        });

        fn_click(chip);

        expect(mockFacade.API_EnableTracking_AIDriver).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_EnableTracking_AIDriver).toHaveBeenCalledWith(expect.anything(), true);
        expect(container.querySelector('.bi-cpu').className).toContain('text-warning');
    });

    test('the chip is grey while the EYE is off; a press sends EYE ON first and no chip toggle', () => {
        const chip = fn_chip(fn_liveAiModules(), false, (unit) => {
            unit.m_tracker_ai = { m_active: false, m_detected: false };
            unit.m_Capabilities.state.visual_tracker = { ai_priority: false };
            unit.m_Capabilities.state.perceive = {
                detecting: false,
                classes: ['person'],
                active_classes: ['person'],
            };
        });

        expect(chip.className).toContain('text-muted');
        expect(chip.getAttribute('aria-disabled')).toBe('true');

        fn_click(chip);

        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.configure');
        expect(fired[0].payload).toEqual({ detecting: true });
        expect(fired[0].partyId).toBe('unit1');
        expect(mockFacade.API_EnableTracking_AIDriver).not.toHaveBeenCalled();
    });

    test('pending yellow clears on the short timeout when the unit does not answer', () => {
        jest.useFakeTimers();
        try {
            const chip = fn_chip(fn_liveAiModules(), false, (unit) => {
                unit.m_tracker_ai = { m_active: true, m_detected: false };
                unit.m_Capabilities.state.visual_tracker = { ai_priority: false };
                unit.m_Capabilities.state.perceive = {
                    detecting: true,
                    classes: ['person'],
                    active_classes: ['person'],
                };
            });

            fn_click(chip);
            expect(container.querySelector('.bi-cpu').className).toContain('text-warning');

            act(() => { jest.advanceTimersByTime(3100); });

            const after = container.querySelector('.bi-cpu');
            expect(after.className).not.toContain('text-warning');
            expect(after.className).toContain('txt-theme-aware');
        } finally {
            jest.useRealTimers();
        }
    });

    test('the chip is grey while the EYE is off even without a capability detecting report', () => {
        const chip = fn_chip(fn_liveAiModules(), false, (unit) => {
            unit.m_tracker_ai = { m_active: false, m_detected: false };
            unit.m_Capabilities.state.visual_tracker = { ai_priority: true };
        });
        expect(chip.className).toContain('text-muted');
        expect(chip.className).not.toContain('text-success');
    });
});
