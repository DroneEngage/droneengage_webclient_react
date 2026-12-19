/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../js/i18n.js';
import ClssCtrlUnitMainBar from '../jsc_ctrl_unit_main_bar.jsx';
import { fn_perceiveSend } from '../../../js/js_perceive_thermal.js';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

jest.mock('../../../js/app/js_main.js', () => ({
    fn_changeUnitInfo: jest.fn(),
    fn_gotoUnit: jest.fn(),
    toggleVideo: jest.fn(),
    fn_changeUnitPathColor: jest.fn(),
    fn_removeUnit: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
}));

jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => ({
        API_requestCameraList: jest.fn(),
    }),
}));

jest.mock('../../../js/app/dialogService.js', () => ({
    js_dialogs: {
        fn_showCamera: jest.fn(),
    },
}));

jest.mock('../../../js/storage/js_stillImageStore.js', () => ({
    js_stillImageStore: {
        fn_getImageCount: () => Promise.resolve(0),
    },
}));

jest.mock('../../gadgets/jsc_ctrl_unit_icon.jsx', () => ({
    ClssCtrlUnitIcon: () => null,
}));

const fired = [];
jest.mock('../../../js/fleet/js_operatorActions.js', () => ({
    js_operatorActions: {
        fn_fireEvent: (run, event, payload, partyId) => {
            fired.push({ run, event, payload, partyId });
            return true;
        },
    },
}));

function fn_caps(p_state) {
    return {
        caps: {
            perceive_rgb: {
                ch: 'p1', module: 'de_perceive', ver: '1.0.0',
                advert: {
                    schema: 'de.cap/1', ns: 'perceive_rgb', module: 'de_perceive', ver: '1.0.0',
                    state: {
                        cam_id: { type: 'string', default: 'rgb' },
                        classes: { type: 'array', items: { type: 'string' }, default: ['person'] },
                    },
                },
            },
        },
        state: { perceive_rgb: p_state },
    };
}

function fn_unit(p_options = {}) {
    return {
        getPartyID: () => 'unit1',
        m_index: 0,
        m_unitName: 'unit1',
        m_Power: {
            _Mobile: {
                p_Battery: {
                    p_hasPowerInfo: true,
                    BatteryLevel: 90,
                    PlugStatus: 'USB',
                    BatteryTemperature: p_options.temperature,
                },
            },
            _FCB: {
                p_Battery: {
                    p_hasPowerInfo: false,
                    FCB_BatteryVoltage: 0,
                    FCB_BatteryCurrent: 0,
                    FCB_BatteryRemaining: 0,
                    FCB_BatteryTemprature: 0,
                    FCB_TotalCurrentConsumed: 0,
                },
            },
        },
        m_IsDisconnectedFromGCS: false,
        m_IsShutdown: false,
        m_isArmed: false,
        m_SignalStatus: {
            m_mobile: false,
            m_mobileSignalLevel: 0,
            m_mobileNetworkType: 0,
            m_mobileNetworkTypeRank: 0,
        },
        m_FCBParameters: { m_systemID: 0 },
        m_Video: {
            m_videoactiveTracks: {},
            fn_getVideoStreaming: () => 0,
        },
        m_modules: { m_list: [] },
        m_Capabilities: p_options.capabilities ?? null,
        m_Permissions: {},
        m_pathColor: '#ffffff',
        m_cpu: null,
        m_Supervisor: { run: 'run-1' },
        module_version: () => '',
        fn_canCamera: () => false,
        fn_canVideo: () => false,
        fn_getIsDE: () => p_options.isDE === true,
    };
}

describe('WC-0094 unit main bar thermal control', () => {
    let container;
    let root;

    beforeEach(() => {
        fired.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    function fn_render(p_unit) {
        act(() => {
            root.render(<ClssCtrlUnitMainBar p_unit={p_unit} />);
        });
    }

    function fn_click(p_selector) {
        act(() => {
            container.querySelector(p_selector).dispatchEvent(
                new MouseEvent('click', { bubbles: true }));
        });
    }

    test('a temperature without perceive state shows grey text, and no data hides the icon', () => {
        fn_render(fn_unit({ temperature: 40.0 }));
        const control = container.querySelector('#unit1_thermal_menu');
        expect(control).not.toBeNull();
        expect(control.textContent).toContain('40.0');
        expect(control.className).toContain('text-muted');
        expect(container.querySelector('.css_unitbar_thermal_menu').textContent)
            .toContain('no heat control reported');
    });

    test('a unit with no temperature and no perceive thermal state shows no icon', () => {
        fn_render(fn_unit());
        expect(container.querySelector('#unit1_thermal_menu')).toBeNull();
    });

    test('a DE unit with a real heat level (Andruav phone build) shows the icon', () => {
        fn_render(fn_unit({
            isDE: true,
            capabilities: fn_caps({ thermal_enabled: true, thermal_paused: false, thermal_status: 1 }),
        }));
        expect(container.querySelector('#unit1_thermal_menu')).not.toBeNull();
    });

    test('a DE unit with no temperature and heat level -1 (Linux, no heat source) shows no icon', () => {
        fn_render(fn_unit({
            isDE: true,
            capabilities: fn_caps({ thermal_enabled: false, thermal_paused: false, thermal_status: -1 }),
        }));
        expect(container.querySelector('#unit1_thermal_menu')).toBeNull();
    });

    test('thermal status 1 is green, 2 is yellow and 4 is red', () => {
        fn_render(fn_unit({
            temperature: 40.0,
            capabilities: fn_caps({ thermal_enabled: true, thermal_paused: false, thermal_status: 1 }),
        }));
        expect(container.querySelector('#unit1_thermal_menu').className).toContain('text-success');

        fn_render(fn_unit({
            temperature: 40.0,
            capabilities: fn_caps({ thermal_enabled: true, thermal_paused: false, thermal_status: 2 }),
        }));
        expect(container.querySelector('#unit1_thermal_menu').className).toContain('text-warning');

        fn_render(fn_unit({
            temperature: 40.0,
            capabilities: fn_caps({ thermal_enabled: true, thermal_paused: false, thermal_status: 4 }),
        }));
        expect(container.querySelector('#unit1_thermal_menu').className).toContain('text-danger');
    });

    test('a paused thermal state is red and the tooltip names the heat pause', () => {
        fn_render(fn_unit({
            temperature: 40.0,
            capabilities: fn_caps({ thermal_enabled: true, thermal_paused: true, thermal_status: 4 }),
        }));
        const control = container.querySelector('#unit1_thermal_menu');
        expect(control.className).toContain('text-danger');
        expect(control.getAttribute('title')).toContain('thermal level: critical');
        expect(control.getAttribute('title')).toContain('AI paused for heat');
    });

    test('the send helper sends perceive.configure to the namespace owner with the cam pin', () => {
        const unit = fn_unit();
        const target = { ns: 'perceive_rgb', cam: 'rgb', thermal: { enabled: true, paused: false, level: 1 } };
        expect(fn_perceiveSend(unit, target, 'perceive.configure', { thermal_enabled: false })).toBe(true);
        expect(fired).toHaveLength(1);
        expect(fired[0]).toEqual({
            run: 'run-1',
            event: 'perceive.configure',
            payload: { thermal_enabled: false, cam: 'rgb' },
            partyId: 'unit1',
        });
    });

    test('the governor toggle sends thermal_enabled from the dropdown', () => {
        fn_render(fn_unit({
            capabilities: fn_caps({
                thermal_enabled: true,
                thermal_paused: false,
                thermal_status: 1,
                thermal_pause_from: 4,
            }),
        }));
        act(() => {
            container.querySelector('#unitbar-thg-perceive_rgb').dispatchEvent(
                new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.configure');
        expect(fired[0].payload).toEqual({ thermal_enabled: false, cam: 'rgb' });
    });

    test('the pause choices send thermal_pause_from 4, 5 and 7', () => {
        fn_render(fn_unit({
            capabilities: fn_caps({
                thermal_enabled: true,
                thermal_paused: false,
                thermal_status: 1,
                thermal_pause_from: 4,
            }),
        }));
        for (const value of [4, 5, 7]) {
            fn_click(`#unitbar-thp-perceive_rgb-${value}`);
        }
        expect(fired).toHaveLength(3);
        expect(fired.map((call) => call.payload)).toEqual([
            { thermal_pause_from: 4, cam: 'rgb' },
            { thermal_pause_from: 5, cam: 'rgb' },
            { thermal_pause_from: 7, cam: 'rgb' },
        ]);
    });

    test('the pause choices are hidden when the module does not report thermal_pause_from', () => {
        fn_render(fn_unit({
            capabilities: fn_caps({ thermal_enabled: true, thermal_paused: false, thermal_status: 1 }),
        }));
        expect(container.querySelector('#unitbar-thg-perceive_rgb')).not.toBeNull();
        expect(container.querySelector('#unitbar-thp-perceive_rgb-4')).toBeNull();
        expect(container.querySelector('#unitbar-thp-perceive_rgb-5')).toBeNull();
        expect(container.querySelector('#unitbar-thp-perceive_rgb-7')).toBeNull();
    });
});
