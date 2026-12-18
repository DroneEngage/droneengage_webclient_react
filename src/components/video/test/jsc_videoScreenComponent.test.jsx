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
import ClssCVideoScreen, { fn_calculateVideoLayout } from '../jsc_videoScreenComponent.jsx';
import ClssCtrlOpacityControl from '../../gadgets/jsc_ctrl_opacity_control.jsx';
import ClssCaptureQualityDialog from '../jsc_capture_quality_dialog.jsx';
import ClssIrFusionDialog from '../jsc_ir_fusion_dialog.jsx';
import ClssDialogBase from '../../dialogs/jsc_dialog_base.jsx';

// the unit under test — set per test before render
let mockUnit = null;
let mock_video_bar_can_tracking = true;

const mockFacade = {};

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => mockFacade,
    fn_getAndruavUnitList: () => ({
        fn_getUnit: () => mockUnit,
        fn_hasSameTypeUnits: () => false,
    }),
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
    fn_do_modal_confirmation: jest.fn(),
}));

jest.mock('../../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: { fn_do_canTracking: () => mock_video_bar_can_tracking },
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
        m_Capabilities: JSON.parse(JSON.stringify(PERCEIVE_CAPS)),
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
        mock_video_bar_can_tracking = true;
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
        const toggle = panel.querySelector('.bi-caret-down-fill[data-bs-toggle="dropdown"]');
        expect(toggle.getAttribute('data-bs-popper-config')).toContain('fixed');
    });

    test('the tracking aim control mounts beside the tracker controls when tracking is active', () => {
        mockUnit = fn_makeUnit(true);
        mockUnit.m_tracker.m_active = true;
        act(() => {
            root.render(<ClssCVideoScreen obj={OBJ} first='' />);
        });
        const panel = container.querySelector('#css_video_ctrl_panel');
        const items = [...panel.children];
        const aimIdx = items.findIndex((el) => el.querySelector('[id^="btn_tracking_aim_"]'));
        const trackerIdx = items.findIndex((el) => el.querySelector('.bi-chevron-bar-contract'));

        expect(aimIdx).toBeGreaterThanOrEqual(0);
        expect(trackerIdx).toBeGreaterThanOrEqual(0);
        expect(aimIdx).toBe(trackerIdx - 1);
        expect(items[aimIdx].querySelector('[id^="btn_tracking_aim_"]').textContent).toBe('KEEP');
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
        act(() => {
            panel.querySelector('#btn_video_view_menu').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(container.querySelector('#btn_mirrorX')).not.toBeNull();
        expect(container.querySelector('#btn_rotate')).not.toBeNull();
        expect(panel.querySelector('.bi-chevron-bar-contract')).toBeNull();
    });
});

describe('WC-0082 video top menu grouping and floating dialogs', () => {
    let container;
    let root;

    beforeEach(() => {
        fired.length = 0;
        for (const key of Object.keys(mockFacade)) delete mockFacade[key];
        mockUnit = fn_makeUnit(true);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
        jest.restoreAllMocks();
    });

    function renderScreen(compact = false) {
        act(() => {
            root.render(<ClssCVideoScreen obj={OBJ} first='' p_compact={compact} />);
        });
        return container.querySelector('#css_video_ctrl_panel');
    }

    function positionOf(panel, node) {
        return [...panel.querySelectorAll('*')].indexOf(node);
    }

    test('the menu has two separators and the three groups in the planned order', () => {
        const panel = renderScreen();
        const separators = [...panel.querySelectorAll('.video_menu_separator')];
        expect(separators).toHaveLength(2);
        const beforeFirst = [
            panel.querySelector('#btnclose'), panel.querySelector('#btnGoto'), separators[0]
        ];
        const browserGroup = [
            panel.querySelector('#btnPIP'), panel.querySelector('#btn_video_fullscreen'),
            panel.querySelector('#btn_videorecord'), panel.querySelector('#btn_takeimage'),
            panel.querySelector('#btn_video_view_menu'), separators[1]
        ];
        const unitGroup = [
            panel.querySelector('#btnSwitchCam'), panel.querySelector('#btn_zoom_in'),
            panel.querySelector('#btn_zoom_out'), panel.querySelector('#btn_flash')
        ];
        const ordered = [...beforeFirst, ...browserGroup, ...unitGroup];
        expect(ordered.every((node) => node !== null)).toBe(true);
        for (let i = 1; i < ordered.length; i += 1) {
            expect(positionOf(panel, ordered[i])).toBeGreaterThan(positionOf(panel, ordered[i - 1]));
        }
    });

    test('mirror, rotate, fit mode and opacity keep their handlers in the View menu', () => {
        const mirrorSpy = jest.spyOn(ClssCVideoScreen.prototype, 'fnl_mirror_local').mockImplementation(() => {});
        const rotateSpy = jest.spyOn(ClssCVideoScreen.prototype, 'fnl_rotate_local').mockImplementation(() => {});
        const fitSpy = jest.spyOn(ClssCVideoScreen.prototype, 'fnl_toggleVideoFitMode').mockImplementation(() => {});
        const opacitySpy = jest.spyOn(ClssCtrlOpacityControl.prototype, 'fn_handleClick').mockImplementation(() => {});
        const panel = renderScreen();
        act(() => {
            panel.querySelector('#btn_video_view_menu').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(container.querySelector('.video_view_actions')).not.toBeNull();
        for (const [id, spy] of [
            ['btn_mirrorX', mirrorSpy], ['btn_rotate', rotateSpy], ['btn_video_fit_mode', fitSpy]
        ]) {
            act(() => {
                container.querySelector('#' + id).dispatchEvent(new MouseEvent('click', { bubbles: true }));
            });
            expect(spy).toHaveBeenCalledTimes(1);
            expect(container.querySelector('.video_view_actions')).not.toBeNull();
        }
        const opacityIcon = container.querySelector('#btn_opacity_ctrl .bi');
        expect(opacityIcon).not.toBeNull();
        act(() => {
            opacityIcon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(opacitySpy).toHaveBeenCalledTimes(1);
    });


    test('the View eye opens and closes the second action row', () => {
        const panel = renderScreen();
        const eye = panel.querySelector('#btn_video_view_menu');
        expect(container.querySelector('.video_view_actions')).toBeNull();
        act(() => { eye.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(container.querySelector('.video_view_actions')).not.toBeNull();
        act(() => { container.querySelector('#btn_rotate').dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(container.querySelector('.video_view_actions')).not.toBeNull();
        act(() => { eye.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(container.querySelector('.video_view_actions')).toBeNull();
    });

    test('quality and fusion buttons share one floating dialog and close it correctly', () => {
        mockUnit.m_Capabilities.caps.capture = { module: 'de_capture', advert: { module: 'de_capture' } };
        mockUnit.m_Capabilities.state.capture = { routes: {} };
        mockUnit.m_Capabilities.state.ir = { fusion: { enabled: true, stream: 'ir fused', sx: 1, sy: 1, ox: 0, oy: 0, rot: 0, al: 0.5, mode: 3 } };
        mockUnit.m_Video.m_videoTracks[0].ln = 'ir fused';
        const panel = renderScreen();
        const qualityButton = panel.querySelector('.bi-sliders');
        const fusionButton = panel.querySelector('.bi-intersect');
        expect(qualityButton).not.toBeNull();
        expect(fusionButton).not.toBeNull();
        expect(container.querySelectorAll('.video-floating-dialog')).toHaveLength(0);

        act(() => { qualityButton.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(container.querySelectorAll('.video-floating-dialog')).toHaveLength(1);
        expect(container.querySelector('.video-floating-dialog strong').textContent).toBe('Video quality');
        const dialog = container.querySelector('.video-floating-dialog');
        expect(dialog.style.position).toBe('fixed');
        expect(dialog.className).toContain('p-2');
        expect(dialog.style.opacity).toBe('0.4');
        const titleBar = dialog.querySelector('.js-draggable-handle');
        expect(titleBar).not.toBeNull();
        const headerButtons = Array.from(titleBar.querySelectorAll('button')).map((button) => button.textContent);
        expect(headerButtons).toEqual(['×', '▼', '○']);
        const opacityButton = titleBar.querySelectorAll('button')[2];
        act(() => {
            opacityButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(dialog.style.opacity).toBe('1');
        act(() => {
            dialog.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
        });
        expect(dialog.style.opacity).toBe('1');
        act(() => {
            opacityButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        act(() => {
            dialog.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
        });
        expect(dialog.style.opacity).toBe('0.4');

        act(() => { qualityButton.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(container.querySelectorAll('.video-floating-dialog')).toHaveLength(0);

        act(() => { qualityButton.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        act(() => { fusionButton.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(container.querySelectorAll('.video-floating-dialog')).toHaveLength(1);
        expect(container.querySelector('.video-floating-dialog strong').textContent).toBe('IR fusion');

        mockFacade.API_IR_fusionAction = jest.fn();
        const dialogBody = container.querySelector('.video-floating-dialog .card-body');
        act(() => {
            dialogBody.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
        });
        expect(mockFacade.API_IR_fusionAction).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_IR_fusionAction.mock.calls[0][2].sx).toBeCloseTo(1.01);
        act(() => {
            panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
        });
        expect(mockFacade.API_IR_fusionAction).toHaveBeenCalledTimes(1);

        act(() => {
            container.querySelector('.video-floating-dialog .js-draggable-handle button').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(container.querySelectorAll('.video-floating-dialog')).toHaveLength(0);
    });




    test('the Fusion mode select offers only IR and only Video and sends the selected mode', () => {
        mockUnit.m_Capabilities.state.ir = { fusion: { enabled: true, stream: 'ir fused', sx: 1, sy: 1, ox: 0, oy: 0, rot: 0, al: 0.5, mode: 3 } };
        mockUnit.m_Video.m_videoTracks[0].ln = 'ir fused';
        mockFacade.API_IR_fusionAction = jest.fn();
        const panel = renderScreen();
        act(() => { panel.querySelector('.bi-intersect').dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        const modeSelect = container.querySelector('.video-floating-dialog select');
        expect([...modeSelect.options].map((option) => option.textContent)).toEqual([
            'only IR', 'only Video', 'overlay', 'picture in picture'
        ]);
        act(() => {
            modeSelect.value = '2';
            modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const setCalls = mockFacade.API_IR_fusionAction.mock.calls.filter((call) => call[1] === 10);
        expect(setCalls).toHaveLength(1);
        expect(setCalls[0][2].mode).toBe(2);
    });

    test('the Fusion button uses the capability default and queries live state', () => {
        mockUnit.m_Capabilities.caps.perceive_de_thermal = {
            module: 'de_ir_camera',
            advert: {
                state: {
                    fusion: {
                        default: { enabled: true, stream: 'cam0', sx: 1, sy: 1, ox: 0, oy: 0, rot: 0, al: 0.5, mode: 3 }
                    }
                }
            }
        };
        mockFacade.API_IR_fusionAction = jest.fn();
        const panel = renderScreen();
        expect(panel.querySelector('.bi-intersect')).not.toBeNull();
        expect(mockFacade.API_IR_fusionAction).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_IR_fusionAction.mock.calls[0][1]).toBe(14);
    });

    test('the Fusion button hides when the capability stream does not name this track', () => {
        mockUnit.m_Capabilities.state.ir = { fusion: { enabled: true, stream: 'fused', sx: 1, sy: 1, ox: 0, oy: 0, rot: 0, al: 0.5, mode: 3 } };
        mockUnit.m_Video.m_videoTracks[0].ln = 'rgb';
        const panel = renderScreen();
        expect(panel.querySelector('.bi-intersect')).toBeNull();
    });

    test('compact mode keeps the essential controls and hides the nonessential controls', () => {
        const panel = renderScreen(true);
        for (const id of ['btnclose', 'btn_takeimage', 'btn_video_view_menu', 'btnSwitchCam', 'btn_zoom_in', 'btn_zoom_out', 'btn_flash']) {
            expect(panel.querySelector('#' + id)).not.toBeNull();
        }
        for (const id of ['btnGoto', 'btnPIP', 'btn_video_fullscreen', 'btn_videorecord']) {
            expect(panel.querySelector('#' + id)).toBeNull();
        }
        expect(panel.querySelector('.bi-chevron-bar-contract')).toBeNull();
    });
});


describe('WC-0083 video control dialog architecture', () => {
    test('the capture quality and fusion dialogs inherit ClssDialogBase directly', () => {
        expect(Object.getPrototypeOf(ClssCaptureQualityDialog)).toBe(ClssDialogBase);
        expect(Object.getPrototypeOf(ClssIrFusionDialog)).toBe(ClssDialogBase);
        expect(ClssCaptureQualityDialog.prototype instanceof ClssDialogBase).toBe(true);
        expect(ClssIrFusionDialog.prototype instanceof ClssDialogBase).toBe(true);
    });

    test('the toolbar controls render only their toolbar icons', () => {
        mockUnit = fn_makeUnit(true);
        mockUnit.m_Capabilities.caps.capture = { module: 'de_capture', advert: { module: 'de_capture' } };
        mockUnit.m_Capabilities.state.capture = { routes: {} };
        mockUnit.m_Capabilities.state.ir = { fusion: { enabled: true, stream: 'ir fused', sx: 1, sy: 1, ox: 0, oy: 0, rot: 0, al: 0.5, mode: 3 } };
        mockUnit.m_Video.m_videoTracks[0].ln = 'ir fused';
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        act(() => {
            root.render(<ClssCVideoScreen obj={OBJ} first='' />);
        });
        for (const selector of ['.bi-sliders', '.bi-intersect']) {
            const icon = container.querySelector(selector);
            expect(icon).not.toBeNull();
            const item = icon.parentElement;
            expect([...item.children]).toEqual([icon]);
            expect(item.querySelector('input, select, .card')).toBeNull();
        }
        act(() => { root.unmount(); });
        container.remove();
    });
});

describe('WC-0087 tracker source rules on the video stream', () => {
    let container;
    let root;

    beforeEach(() => {
        for (const key of Object.keys(mockFacade)) delete mockFacade[key];
        mockFacade.API_CAPTURE_routeCamera = jest.fn();
        mockFacade.API_EnableTracking = jest.fn();
        mockFacade.API_PauseTracking = jest.fn();
        mockFacade.API_SendTrackCRegion = jest.fn();
        mockUnit = fn_makeUnit(true);
        mockUnit.m_Capabilities.caps.capture = { module: 'de_capture', advert: { module: 'de_capture' } };
        mockUnit.m_Capabilities.state.capture = {
            routes: { trk: { cam: 'capture.cam0', pol: 1 } },
        };
        mockUnit.m_Video.m_videoTracks = [{ ln: 'cam1' }, { ln: 'cam0' }];
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    function renderScreen() {
        act(() => {
            root.render(<ClssCVideoScreen obj={OBJ} first='' />);
        });
        return container.querySelector('#css_video_ctrl_panel');
    }

    function mockVideoRects() {
        const drawing = container.querySelector('#css_tvideo-div0');
        const video = container.querySelector('#videoObject0');
        const rect = {
            left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100,
            x: 0, y: 0, toJSON: () => ({}),
        };
        drawing.getBoundingClientRect = () => rect;
        video.getBoundingClientRect = () => rect;
        return drawing;
    }

    function dragSelection(drawing) {
        act(() => {
            drawing.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10, button: 0 }));
        });
        act(() => {
            drawing.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 40, clientY: 50, button: 0 }));
        });
    }

    test('follow_stream click-to-track on the second stream routes once before the track region', () => {
        renderScreen();
        const drawing = mockVideoRects();

        dragSelection(drawing);

        expect(mockFacade.API_CAPTURE_routeCamera).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_routeCamera).toHaveBeenCalledWith(mockUnit, 'capture.cam1', 'trk');
        expect(mockFacade.API_SendTrackCRegion).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_routeCamera.mock.invocationCallOrder[0])
            .toBeLessThan(mockFacade.API_SendTrackCRegion.mock.invocationCallOrder[0]);
    });

    test('follow_stream tracker button on the second stream routes once before enabling', () => {
        mockUnit.m_tracker.m_enable_gui_tracker = false;
        const panel = renderScreen();
        const icon = panel.querySelector('.bi-chevron-bar-contract');

        act(() => {
            icon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });

        expect(mockFacade.API_CAPTURE_routeCamera).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_routeCamera).toHaveBeenCalledWith(mockUnit, 'capture.cam1', 'trk');
        expect(mockFacade.API_EnableTracking).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_routeCamera.mock.invocationCallOrder[0])
            .toBeLessThan(mockFacade.API_EnableTracking.mock.invocationCallOrder[0]);
    });

    test('fixed trk disables the tracker button and click-to-track on the other stream', () => {
        mockUnit.m_Capabilities.state.capture.routes.trk = { cam: 'capture.cam0', pol: 0 };
        const panel = renderScreen();
        const icon = panel.querySelector('.bi-chevron-bar-contract');
        const drawing = mockVideoRects();

        expect(icon.className).toContain('disabled');
        expect(icon.getAttribute('title')).toBe('Tracker fixed to quad1.capture.cam0');

        act(() => {
            icon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        dragSelection(drawing);

        expect(mockFacade.API_CAPTURE_routeCamera).not.toHaveBeenCalled();
        expect(mockFacade.API_EnableTracking).not.toHaveBeenCalled();
        expect(mockFacade.API_PauseTracking).not.toHaveBeenCalled();
        expect(mockFacade.API_SendTrackCRegion).not.toHaveBeenCalled();
    });

    test('fixed trk keeps the tracker button and click-to-track working on the routed stream', () => {
        mockUnit.m_Capabilities.state.capture.routes.trk = { cam: 'capture.cam1', pol: 0 };
        mockUnit.m_tracker.m_enable_gui_tracker = false;
        const panel = renderScreen();
        const icon = panel.querySelector('.bi-chevron-bar-contract');
        const drawing = mockVideoRects();

        act(() => {
            icon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        mockUnit.m_tracker.m_enable_gui_tracker = true;
        dragSelection(drawing);

        expect(icon.className).toContain('cursor_hand');
        expect(mockFacade.API_EnableTracking).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_SendTrackCRegion).toHaveBeenCalledTimes(1);
        expect(mockFacade.API_CAPTURE_routeCamera).not.toHaveBeenCalled();
    });
});


describe('video geometry', () => {
    test('fit height swaps the layout axes for a quarter-turn rotation', () => {
        const layout = fn_calculateVideoLayout(640, 480, 1024, 412, 'video_fit_height', true);

        expect(layout.width).toBeCloseTo(412);
        expect(layout.height).toBeCloseTo(309);
    });

    test('fit contain keeps the whole rotated video inside a wide container', () => {
        const layout = fn_calculateVideoLayout(640, 480, 1024, 412, 'video_fit_contain', true);

        expect(layout.width).toBeCloseTo(412);
        expect(layout.height).toBeCloseTo(309);
    });

    test('fit width never crops the rotated frame', () => {
        const layout = fn_calculateVideoLayout(640, 480, 1024, 412, 'video_fit_width', true);

        expect(layout.width).toBeCloseTo(412);
        expect(layout.height).toBeCloseTo(309);
    });

    test('fit height never crops the rotated frame in a tall container', () => {
        const layout = fn_calculateVideoLayout(640, 480, 412, 1024, 'video_fit_height', true);

        expect(layout.width).toBeCloseTo(549.333, 3);
        expect(layout.height).toBeCloseTo(412);
    });

    test('stretch swaps both container axes', () => {
        const layout = fn_calculateVideoLayout(640, 480, 1024, 412, 'video_fit_stretch', true);

        expect(layout.width).toBeCloseTo(412);
        expect(layout.height).toBeCloseTo(1024);
    });

    // jsdom has no layout engine. This fake container takes its height from
    // the video unless the video is out of the flow, as the browser does.
    function fn_makeScreen(own_height) {
        const video = document.createElement('video');
        Object.defineProperty(video, 'videoWidth', { value: 320, writable: true });
        Object.defineProperty(video, 'videoHeight', { value: 240, writable: true });
        const px = (name) => parseFloat(video.style.getPropertyValue(name)) || 0;
        const container = {
            clientWidth: 300,
            get clientHeight() {
                if (own_height > 0) return own_height;
                if (video.style.position === 'absolute') return 0;
                return Math.round((px('height') || 240) + 2 * px('margin-top'));
            }
        };
        const screen = new ClssCVideoScreen();
        screen.videoRef = { current: video };
        screen.drawingContainerRef = { current: container };
        return { screen, video, container };
    }

    test('repeated updates do not shrink the video when it defines the container height', () => {
        const { screen, video, container } = fn_makeScreen(0);
        screen.m_rotation = 1;
        for (let i = 0; i < 20; ++i) screen.fn_updateVideoGeometry();

        expect(parseFloat(video.style.width)).toBeCloseTo(400);
        expect(parseFloat(video.style.height)).toBeCloseTo(300);
        expect(container.clientHeight).toBe(400);
        expect(video.style.position).toBe('');
    });

    test('the rotated video fills a container that has its own height', () => {
        const { screen, video } = fn_makeScreen(200);
        screen.m_rotation = 3;
        screen.fn_updateVideoGeometry();

        expect(parseFloat(video.style.width)).toBeCloseTo(200);
        expect(parseFloat(video.style.height)).toBeCloseTo(150);
    });

    test.each([[0, 0], [0, 200], [1, 0], [1, 200]])(
        'a resolution change keeps the contain size (rotation %i, own height %i)', (rotation, own_height) => {
            const { screen, video } = fn_makeScreen(own_height);
            screen.m_rotation = rotation;
            screen.fn_updateVideoGeometry();
            const { width, height } = video.style;
            video.videoWidth = 1280;
            video.videoHeight = 960;
            screen.fn_updateVideoGeometry();

            expect(parseFloat(width)).toBeGreaterThan(0);
            expect(parseFloat(video.style.width)).toBeCloseTo(parseFloat(width));
            expect(parseFloat(video.style.height)).toBeCloseTo(parseFloat(height));
        });

    test('a CSS fit mode without a quarter turn removes the pixel layout', () => {
        const { screen, video } = fn_makeScreen(0);
        screen.fn_updateVideoGeometry();
        expect(video.style.width).not.toBe('');
        screen.m_videoFitModeIndex = 1;
        screen.fn_updateVideoGeometry();

        expect(video.style.length).toBe(0);
    });
});
