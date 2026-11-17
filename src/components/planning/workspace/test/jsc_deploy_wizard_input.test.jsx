/**
 * DE-0196 — the wizard's input pick refreshes the run identity: an
 * input change must move deploy.opHash (jsc_deploy_wizard.fn_onInput).
 */

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import { ClssDeployWizard } from '../jsc_deploy_wizard.jsx';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { fn_runOpHash } from '../../../../js/core/mission/runOpHash';

jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: jest.fn(),
}));
jest.mock('../../../../js/plan/js_launchEnvelopeView.js', () => ({}));
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(() => null),
    fn_getAndruavWS: jest.fn(),
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: { API_sendOpControl: jest.fn(), API_saveMission: jest.fn() },
}));

const OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'input_refresh',
    inputs: { strobe: { kind: 'gpio.output', role: 'solo', why: 'strobe pin' } },
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: { solo: { main: { trigger: 'manual', end: 'hold', steps: [
        { id: 'f', do: 'gpio.write', with: { pin: '$input.strobe', value: 1 } },
    ] } } },
};

beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    js_opStore.fn_dispatch({ type: 'reset' });
    js_opStore.fn_dispatch({ type: 'load', op: OP });
    js_opDeploy.fn_setDeploy({ step: 'bind', inputs: {} });
});

test('fn_onInput refreshes deploy.opHash when an input changes', () => {
    const c_wiz = new ClssDeployWizard({});
    c_wiz.fn_onInput('strobe', 'aux_light');
    const c_first = js_opStore.fn_getSnapshot().deploy;
    expect(c_first.opHash).toBe(fn_runOpHash(OP, { strobe: 'aux_light' }));
    c_wiz.fn_onInput('strobe', 'nav_light');
    const c_second = js_opStore.fn_getSnapshot().deploy;
    expect(c_second.opHash).toBe(fn_runOpHash(OP, { strobe: 'nav_light' }));
    expect(c_second.opHash).not.toBe(c_first.opHash);
});
