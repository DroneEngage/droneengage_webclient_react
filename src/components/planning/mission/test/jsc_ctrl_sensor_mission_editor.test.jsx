/**
 * Sensor-mission editor: the add-step buttons write through the store,
 * and a refused edit tells the user why instead of looking like a dead
 * button.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { fn_registryFromUnitCaps } from '../../../../js/core/mission/capRegistry';
import { ClssSensorMissionEditor } from '../jsc_ctrl_sensor_mission_editor.jsx';

const mockAlerts = [];
jest.mock('../../../../js/app/js_main.js', () => ({
    // plain fns — CRA's resetMocks:true strips jest.fn factory impls
    fn_do_modal_alert: (p_title, p_text) => { mockAlerts.push({ p_title, p_text }); },
    fn_do_modal_confirmation: () => {},
}));

const OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'sensor_add',
    roles: { mobile: { count: 1, vehicle: 'copter' } },
    missions: {
        mobile: {
            light: {
                trigger: 'manual',
                end: 'hold',
                steps: [{ id: 'wait', gate: { event: 'v1.0' }, timeout: 60, on_timeout: 'end' }],
            },
        },
    },
};

describe('ClssSensorMissionEditor add step', () => {
    let m_host;
    let m_root;

    beforeEach(() => {
        mockAlerts.length = 0;
        expect(js_operation.fn_loadFromText(JSON.stringify(OP), 'a.deop').ok).toBe(true);
        m_host = document.createElement('div');
        document.body.appendChild(m_host);
        m_root = createRoot(m_host);
        act(() => {
            m_root.render(<ClssSensorMissionEditor p_role="mobile" p_missionId="light" p_targets={['light']} />);
        });
    });

    afterEach(() => {
        act(() => m_root.unmount());
        m_host.remove();
        jest.restoreAllMocks();
        js_operation.fn_clear();
    });

    const fn_addDo = () => act(() => m_host.querySelector('[data-role="add-do"]').click());

    test('+ do appends a do step to a mission that starts with a gate', () => {
        fn_addDo();
        const c_steps = js_operation.m_operation.missions.mobile.light.steps;
        expect(c_steps).toHaveLength(2);
        expect(c_steps[1].do).toBeDefined();
        expect(mockAlerts).toHaveLength(0);
    });

    test('with a bound phone + do picks a catalog action and a channel action saves', () => {
        const c_registry = fn_registryFromUnitCaps({ caps: { camera: { module: 'c', advert: {
            schema: 'de.cap/1', ns: 'camera', module: 'c', ver: '1',
            actions: { back: { params: { record: { type: 'bool' } } }, capture: {} },
        } } } }, 'phone1');
        act(() => {
            m_root.render(<ClssSensorMissionEditor p_role="mobile" p_missionId="light"
                p_registry={c_registry} p_targets={['light']} />);
        });
        fn_addDo();
        expect(mockAlerts).toHaveLength(0);
        expect(js_operation.m_operation.missions.mobile.light.steps[1].do).toBe('camera.capture');

        const c_res = js_operation.fn_updateStep('mobile', 'light', 1, { do: 'camera.back' });
        expect(c_res.ok).toBe(true);
        expect(js_operation.m_operation.missions.mobile.light.steps[1].do).toBe('camera.back');
    });

    test('a refused + do shows the reason', () => {
        jest.spyOn(js_operation, 'fn_addStep').mockReturnValue({
            ok: false, errors: [{ path: 'missions.mobile.light', message: 'refused for a test' }],
        });
        fn_addDo();
        expect(mockAlerts).toHaveLength(1);
        expect(mockAlerts[0].p_text).toContain('refused for a test');
    });
});
