/**
 * MP-0335 (MR-B3) — the deploy wizard's bind-time input picker.
 *
 * Binding home_guard (the '$input.strobe' version) shows a strobe
 * picker under the bind step, filled from the bound unit's advertised
 * gpio output resources; the chosen pin lands on the deploy record
 * and, through fn_deployResolveInputs, reaches the compiled package.
 * An unbound input gates the bind step's Next.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssDeployWizard } from '../jsc_deploy_wizard.jsx';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { fn_deployResolveInputs } from '../../../../js/core/mission/deploy/inputBindings';
import { compileOperation } from '../../../../js/core/mission/compile';
import * as js_session from '../../../../js/state/session.js';
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';

jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
    },
}));
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: (t, m, cb) => { if (typeof cb === 'function') cb(true); },
}));
jest.mock('../../../../js/plan/js_launchEnvelopeView.js', () => ({}));

const OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 'home_guard',
    roles: { drone_guard: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
    inputs: {
        strobe: {
            kind: 'gpio.output', role: 'drone_guard',
            why: 'warn.flash — strobe pin on the bound unit',
        },
    },
    missions: { drone_guard: { warn: { trigger: 'manual', end: 'hold',
        steps: [
            { id: 'flash', do: 'gpio.write', with: { pin: '$input.strobe', value: 1 } },
        ],
        on_exit: [{ do: 'gpio.write', with: { pin: '$input.strobe', value: 0 } }] } } },
};

const fn_unit = (p_party) => ({
    getPartyID: () => p_party,
    m_unitName: p_party,
    m_IsGCS: false, m_IsShutdown: false,
    m_VehicleType: 2,
    m_isArmed: true,
    m_Supervisor: {},
    m_Geo_Tags: {}, m_Power: {},
    m_Capabilities: {
        caps: {
            gpio: {
                ch: 'h', module: 'de_rpi_gpio', ver: '1.0',
                advert: {
                    schema: 'de.cap/1', ns: 'gpio', module: 'de_rpi_gpio', ver: '1.0',
                    actions: { write: {} },
                    resources: { strobe_light: 'output', aux_light: 'output', btn: 'input' },
                },
            },
        },
    },
});
const UNITS = { guard1: fn_unit('guard1') };

const m_roots = [];
function fn_render() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssDeployWizard />); });
    return view;
}

function fn_click(p_el) {
    act(() => { p_el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

function fn_change(p_el, p_value) {
    act(() => {
        p_el.value = p_value;
        p_el.dispatchEvent(new Event('change', { bubbles: true }));
    });
}

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_operation.m_operation = OP;
    js_opStore.fn_dispatch({ type: 'load', op: OP });
    js_opDeploy.m_session = null;
    js_opDeploy.fn_setDeploy({ step: 'bind', binding: {}, inputs: {} });
});

afterEach(() => {
    act(() => { while (m_roots.length > 0) m_roots.pop().unmount(); });
    document.body.innerHTML = '';
    js_opDeploy.m_session = null;
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
});

describe('MP-0335 deploy wizard — bind-time inputs', () => {
    test('a strobe picker appears for drone_guard, filled from the bound unit', () => {
        const view = fn_render();
        // past the requirements page to the bind matrix
        fn_click(view.querySelector('[data-role="deploy-next"]'));
        expect(view.querySelector('[data-role="step-bind"]')).not.toBeNull();

        // the input row exists but no candidates until a unit binds
        const row = view.querySelector('[data-role="bind-input"][data-input="strobe"]');
        expect(row).not.toBeNull();
        const select = row.querySelector('[data-role="bind-input-select"]');
        expect(select.querySelectorAll('option')).toHaveLength(1);   // placeholder only

        // bind guard1 to drone_guard
        fn_click(view.querySelector(
            '[data-role="bind-cell"][data-party="guard1"][data-role-name="drone_guard"]'));
        const sel2 = view.querySelector(
            '[data-role="bind-input"][data-input="strobe"] [data-role="bind-input-select"]');
        const opts = [...sel2.querySelectorAll('option')].map((o) => o.value);
        expect(opts).toEqual(['', 'aux_light', 'strobe_light']);

        // pick aux_light — it lands on the deploy record
        fn_change(sel2, 'aux_light');
        const deploy = js_opStore.fn_getSnapshot().deploy;
        expect(deploy.inputs.strobe).toBe('aux_light');

        // …and the chosen pin reaches the compiled package
        const r = fn_deployResolveInputs(OP, deploy.binding, deploy.inputs,
            js_opDeploy.fn_vehicles());
        expect(r.ok).toBeTruthy();
        const c = compileOperation(r.op, { role: 'drone_guard', vehicle: 'copter' });
        expect(c.ok).toBeTruthy();
        expect(c.package.missions.warn.steps[0].with.pin).toBe('aux_light');
    });

    test('an unbound input blocks the bind step Next', () => {
        const view = fn_render();
        fn_click(view.querySelector('[data-role="deploy-next"]'));
        fn_click(view.querySelector(
            '[data-role="bind-cell"][data-party="guard1"][data-role-name="drone_guard"]'));
        // strobe has no default and nothing picked — Next stays on bind
        expect(view.querySelector('[data-role="bind-input-errors"]')).not.toBeNull();
        fn_click(view.querySelector('[data-role="deploy-next"]'));
        expect(view.querySelector('[data-role="step-bind"]')).not.toBeNull();
        expect(view.querySelector('[data-role="step-verify"]')).toBeNull();

        // pick a pin — the gate clears and Next advances to verify
        fn_change(view.querySelector(
            '[data-role="bind-input"][data-input="strobe"] [data-role="bind-input-select"]'),
            'strobe_light');
        expect(view.querySelector('[data-role="bind-input-errors"]')).toBeNull();
        fn_click(view.querySelector('[data-role="deploy-next"]'));
        expect(view.querySelector('[data-role="step-verify"]')).not.toBeNull();
    });
});
