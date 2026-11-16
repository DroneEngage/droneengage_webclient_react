/**
 * MP-0441 (D14) — fn_compileAll checks EVERY bound unit's registry.
 *
 * The fleet package is compiled once, but a mixed fleet can still carry
 * an action a later unit cannot run: compile used to check only the
 * first bound unit's capability registry (js_opDeploy.js ~450), so a
 * role of two units reported READY while the second lacked the action.
 * This pins that each bound unit compiles against its own registry and
 * that the error names the unit that cannot run the action.
 *
 * Lives under core/mission/deploy/test with the sibling compileAll
 * tests; it exercises js/plan/js_opDeploy.js through the same
 * session/facade mocks.
 */

import { js_opDeploy } from '../../../../plan/js_opDeploy.js';
import { js_opStore } from '../../workspace/opStore';
import { js_operation } from '../../../../plan/js_operation.js';
import * as js_session from '../../../../state/session.js';

jest.mock('../../../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
}));
jest.mock('../../../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
    },
}));

/** a role of two copters whose mission uses gpio.write (used, not declared). */
function fn_op() {
    return {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'guard_pair',
        roles: { drone_guard: { count: 2, vehicle: 'copter' } },
        missions: { drone_guard: { warn: { trigger: 'manual', end: 'hold',
            steps: [
                { id: 'flash', do: 'gpio.write', with: { pin: 'strobe_light', value: 1 } },
            ] } } },
    };
}

const fn_gpioCaps = () => ({ caps: {
    gpio: {
        ch: 'h', module: 'de_rpi_gpio', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'gpio', module: 'de_rpi_gpio', ver: '1.0',
            actions: { write: {} },
            resources: { strobe_light: 'output' },
        },
    },
} });

const fn_unit = (p_party, p_caps) => ({
    getPartyID: () => p_party,
    m_unitName: p_party,
    m_IsGCS: false, m_IsShutdown: false,
    m_VehicleType: 2,
    m_isArmed: true,
    m_Supervisor: {},
    m_Geo_Tags: {}, m_Power: {},
    m_Capabilities: p_caps,
});

// guard1 advertises gpio.write; guard2 advertises no namespace at all —
// m_Capabilities present, so its own registry applies (never the stub)
let UNITS;

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    UNITS = {
        guard1: fn_unit('guard1', fn_gpioCaps()),
        guard2: fn_unit('guard2', { caps: {} }),
    };
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_opDeploy.m_session = null;
});

afterEach(() => {
    js_opDeploy.m_session = null;
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
});

describe('MP-0441 D14 — compile checks every bound unit, not only the first', () => {

    test('the second bound unit lacks the action: compile reports it for that unit', () => {
        const op = fn_op();
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({ binding: { drone_guard: ['guard1', 'guard2'] } });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeFalsy();
        expect(res.errors.some((e) => e.message.includes('guard2')
            && e.message.includes('gpio.write'))).toBeTruthy();
        // the shared package is not emitted for the role
        expect(res.packages.drone_guard).toBeUndefined();
    });

    test('the missing unit is the FIRST bound: still reported for that unit', () => {
        const op = fn_op();
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({ binding: { drone_guard: ['guard2', 'guard1'] } });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeFalsy();
        expect(res.errors.some((e) => e.message.includes('guard2'))).toBeTruthy();
    });

    test('every bound unit has the action: compile stays READY', () => {
        const op = fn_op();
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        // rebind guard2's slot to a second capable unit
        UNITS.guard2 = fn_unit('guard2', fn_gpioCaps());
        js_opDeploy.fn_setDeploy({ binding: { drone_guard: ['guard1', 'guard2'] } });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeTruthy();
        expect(res.packages.drone_guard).toBeDefined();
    });
});
