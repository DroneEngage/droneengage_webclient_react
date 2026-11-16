/**
 * MP-0437 (D10) review fix — js_opDeploy.fn_restore hashes the loaded
 * op with the INPUTS OF THE SAVED WIZARD RECORD, not the empty store
 * inputs a GCS reload leaves behind. A run with a picked (non-default,
 * or no-default) input value must come back.
 */
import { js_opDeploy } from '../js_opDeploy.js';
import { js_opStore } from '../../core/mission/workspace/opStore';
import { fn_runOpHash } from '../../core/mission/runOpHash';

jest.mock('../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(() => null),
    fn_getAndruavWS: jest.fn(),
}));
jest.mock('../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: { API_sendOpControl: jest.fn(), API_saveMission: jest.fn() },
}));

const OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'restore_inputs',
    inputs: { strobe: { kind: 'gpio.output', role: 'solo', why: 'strobe pin' } },
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: { solo: { main: { trigger: 'manual', end: 'hold', steps: [
        { id: 'f', do: 'gpio.write', with: { pin: '$input.strobe', value: 1 } },
    ] } } },
};
const KEY = 'de_op_deploy_wizard_v1';

beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    js_opStore.fn_dispatch({ type: 'reset' });
});

test('a record with a picked input restores after a reload (empty store inputs)', () => {
    const c_inputs = { strobe: 'aux_light' };
    const c_hash = fn_runOpHash(OP, c_inputs);
    // the store inputs are empty and the input has no default: the old code threw -> false
    expect(() => fn_runOpHash(OP, {})).toThrow();
    window.sessionStorage.setItem(KEY, JSON.stringify({
        step: 'bind', opHash: c_hash, run: '', tStart: 0,
        binding: { solo: ['u1'] }, inputs: c_inputs, archived: false,
    }));
    js_opStore.fn_dispatch({ type: 'load', op: OP });
    expect(js_opStore.fn_getSnapshot().op).not.toBeNull();
    expect(js_opDeploy.fn_restore()).toBe(true);
    const c_d = js_opStore.fn_getSnapshot().deploy;
    expect(c_d.opHash).toBe(c_hash);
    expect(c_d.binding).toEqual({ solo: ['u1'] });
    expect(c_d.inputs).toEqual(c_inputs);
});
