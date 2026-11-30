/**
 * TASK-61 — the video window control bar mounts the shared AI eye control
 * (ClssCtrlObjectTrackerAIList) next to the object tracker control, in the
 * non-compact bar only. The control keeps its own visibility rules: hidden
 * when the unit has no AI-recognition module.
 *
 * The bar-level controls unrelated to this task are stubbed; the tracker
 * button and the AI eye control stay real so the sends are exercised.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../js/i18n.js';
import ClssCVideoScreen from '../jsc_videoScreenComponent.jsx';

// the unit under test — set per test before render
let mockUnit = null;

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: () => ({
        fn_getUnit: () => mockUnit,
        fn_hasSameTypeUnits: () => false,
    }),
    fn_getAndruavFacade: () => ({}),
}));

// the component needs only the streaming constants off the unit model
jest.mock('../../../js/model/js_andruavUnit.js', () => ({
    CONST_VIDEOSTREAMING_OFF: 0,
    CONST_VIDEOSTREAMING_ON: 1,
}));

jest.mock('../../../js/app/js_main.js', () => ({
    fn_showMap: jest.fn(),
    fn_gotoUnit: jest.fn(),
    fn_takeLocalImage: jest.fn(),
    fn_startrecord: jest.fn(),
}));

jest.mock('../../../js/app/dialogService.js', () => ({
    js_dialogs: { fn_showViewLinkGimbal: jest.fn() },
}));

jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

// the sends would reach js_andruav_ws — stub the operator action layer
const fired = [];
jest.mock('../../../js/fleet/js_operatorActions.js', () => ({
    js_operatorActions: {
        fn_fireEvent: (run, event, payload, partyId) => {
            fired.push({ run, event, payload, partyId });
        },
    },
}));

// bar/overlay controls outside this task render as null stubs
jest.mock('../../gadgets/jsc_ctrl_gpio_flash.jsx', () => ({ __esModule: true, default: () => null }));
jest.mock('../../gadgets/jsc_ctrl_video_fps_control.jsx', () => ({ __esModule: true, default: () => null }));
jest.mock('../../gadgets/jsc_ctrl_altitude_control.jsx', () => ({ __esModule: true, ClssCtrlDrone_Altitude_Ctrl: () => null }));
jest.mock('../../gadgets/jsc_ctrl_speed_control.jsx', () => ({ __esModule: true, ClssCtrlDrone_Speed_Ctrl: () => null }));
jest.mock('../../gadgets/jsc_ctrl_flight_mode_control.jsx', () => ({ __esModule: true, default: () => null }));
jest.mock('../../de_pilot/jsc_ctrl_depilot.jsx', () => ({ __esModule: true, ClssCtrlDEPilot: () => null }));
jest.mock('../../gadgets/jsc_ctrl_distance_to_me_control.jsx', () => ({ __esModule: true, default: () => null }));
jest.mock('../../gadgets/jsc_ctrl_opacity_control.jsx', () => ({ __esModule: true, default: () => null }));
jest.mock('../../gadgets/jsc_ctrl_viewlink_control.jsx', () => ({ __esModule: true, default: () => null }));
jest.mock('../jsc_ctrl_tracked_camera.jsx', () => ({ __esModule: true, default: () => null }));
jest.mock('../jsc_videoHUDOverlayComponent.jsx', () => ({ __esModule: true, default: () => null }));
jest.mock('../jsc_videoTrackerLayer.jsx', () => ({ __esModule: true, default: () => null }));

const PERCEIVE_CAPS = {
    caps: {
        perceive: {
            ch: 'p1', module: 'de_perceive', ver: '1.0.0',
            advert: {
                schema: 'de.cap/1', ns: 'perceive', module: 'de_perceive', ver: '1.0.0',
                state: {
                    classes: { type: 'array', items: { type: 'string' }, default: ['person', 'car'] },
                },
            },
        },
    },
    state: {},
};

const TALK = {
    targetVideoTrack: 0,
    number: 0,
    VideoStreaming: 1,
    videoRecording: false,
    stream: null,
    mmRTC: null,
    hangup: () => {},
};

function fn_makeUnit(p_has_ai_recognition) {
    return {
        getPartyID: () => 'unit1',
        m_unitName: 'quad1',
        m_modules: { has_ai_recognition: p_has_ai_recognition, has_tracking: true },
        m_tracker: { m_enable_gui_tracker: true, m_active: false, m_ai_driven: false },
        m_tracker_ai: { m_active: false, m_detected: false },
        m_Capabilities: PERCEIVE_CAPS,
        m_Supervisor: { run: 'run-1' },
        m_Video: {
            VideoStreaming: 1,
            m_videoactiveTracks: { 0: TALK },
            m_videoTracks: [{ ln: 'cam0' }],
            supportCameraSwitch: () => false,
            supportZoom: () => false,
            supportFlashing: () => false,
        },
    };
}

const OBJ = { v_unit: 'unit1', v_track: 0, v_index: 0 };

// jsdom has no media playback — compact mode calls play() after srcObject
window.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };

describe('TASK-61 video control bar — AI eye control', () => {
    let container;
    let root;

    beforeEach(() => {
        fired.length = 0;
        mockUnit = null;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    test('the non-compact bar shows the eye button and its class dropdown next to the tracker', () => {
        mockUnit = fn_makeUnit(true);
        act(() => {
            root.render(<ClssCVideoScreen obj={OBJ} first='' />);
        });
        const panel = container.querySelector('#css_video_ctrl_panel');
        expect(panel).not.toBeNull();

        // the eye control is the bar item right after the tracker control
        const items = [...panel.children];
        const trackerIdx = items.findIndex((el) => el.querySelector('.bi-chevron-bar-contract'));
        const eyeIdx = items.findIndex((el) => el.querySelector('.bi-eye-fill'));
        expect(trackerIdx).toBeGreaterThanOrEqual(0);
        expect(eyeIdx).toBe(trackerIdx + 1);

        // video-bar mode is icon-only and uses the same large-icon class as
        // the neighboring bar controls; the flight-control button group is absent
        const eye = items[eyeIdx].querySelector('.bi-eye-fill');
        expect(eye.tagName).toBe('I');
        expect(eye.className).toContain('css_large_icon');
        expect(items[eyeIdx].querySelector('.flgtctrlbtn_icon_w')).toBeNull();
        const menuToggle = items[eyeIdx].querySelector('[data-bs-toggle="dropdown"]');
        expect(menuToggle.tagName).toBe('I');
        expect(menuToggle.className).toContain('css_large_icon');

        // the dropdown lists the perceive capability classes
        const labels = [...panel.querySelectorAll('.dropdown-menu .form-check-label')]
            .map((l) => l.textContent);
        expect(labels).toEqual(['person', 'car']);

        // the dropdown stays above the bar — fixed popper strategy
        const toggle = panel.querySelector('[data-bs-toggle="dropdown"]');
        expect(toggle.getAttribute('data-bs-popper-config')).toContain('fixed');
    });

    test('the bar control sends the same perceive events as the flight-control control', () => {
        mockUnit = fn_makeUnit(true);
        act(() => {
            root.render(<ClssCVideoScreen obj={OBJ} first='' />);
        });
        const panel = container.querySelector('#css_video_ctrl_panel');

        // eye click on an inactive perceiver restores the unit default
        act(() => {
            panel.querySelector('.bi-eye-fill')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.restore');
        expect(fired[0].payload).toEqual({});
        expect(fired[0].partyId).toBe('unit1');

        // select all on an active perceiver configures every advertised class
        mockUnit.m_tracker_ai.m_active = true;
        fired.length = 0;
        const links = [...panel.querySelectorAll('.dropdown-menu a.dropdown-item')];
        act(() => {
            links[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.configure');
        expect(fired[0].payload).toEqual({ classes: ['person', 'car'] });

        // a class checkbox re-configures that member's selection — 'car'
        // was staged by select all, so the click drops it from the set
        fired.length = 0;
        act(() => {
            panel.querySelector('#checkbox-perceive-car')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.configure');
        expect(fired[0].payload).toEqual({ classes: ['person'] });
    });

    test('the eye control stays hidden for a unit without an AI-recognition module', () => {
        mockUnit = fn_makeUnit(false);
        act(() => {
            root.render(<ClssCVideoScreen obj={OBJ} first='' />);
        });
        const panel = container.querySelector('#css_video_ctrl_panel');
        expect(panel).not.toBeNull();
        expect(panel.querySelector('.bi-eye-fill')).toBeNull();
        // the tracker control itself is still there
        expect(panel.querySelector('.bi-chevron-bar-contract')).not.toBeNull();
    });

    test('the compact bar does not mount the eye control', () => {
        mockUnit = fn_makeUnit(true);
        act(() => {
            root.render(<ClssCVideoScreen obj={OBJ} first='' p_compact={true} />);
        });
        const panel = container.querySelector('#css_video_ctrl_panel');
        expect(panel).not.toBeNull();
        expect(panel.querySelector('.bi-eye-fill')).toBeNull();
        expect(panel.querySelector('.bi-chevron-bar-contract')).toBeNull();
    });
});
