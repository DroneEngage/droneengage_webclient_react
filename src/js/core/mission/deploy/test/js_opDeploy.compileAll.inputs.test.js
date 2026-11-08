/**
 * MP-0346 (MR-B4a) — the fn_compileAll resolve seam (DE-0015).
 *
 * The impure deploy layer must call fn_deployResolveInputs before
 * compileOperation so PREPARE packages carry literal resource keys —
 * never '$input.' literals — and the fn_checkInputBindings gate folded
 * into fn_validate must fail compileAll when an input is unbound.
 * The pure halves are covered by inputs.test.ts / inputBindings.test.ts;
 * this file pins the glue itself: that fn_compileAll actually resolves
 * and compiles the RESOLVED op (not the authored one).
 *
 * Lives under core/mission/deploy/test because the task's Touches stay
 * inside core/mission — it exercises js/plan/js_opDeploy.js through the
 * same session/facade mocks the deploy-wizard UI test uses.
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

/** the input-version home_guard — '$input.strobe' where the pin sat. */
function fn_op(p_withDefault) {
    const inputs = {
        strobe: {
            kind: 'gpio.output', role: 'drone_guard',
            why: 'warn.flash — strobe pin on the bound unit',
            ...(p_withDefault ? { default: 'strobe_light' } : {}),
        },
    };
    return {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'home_guard',
        roles: { drone_guard: { count: 1, vehicle: 'copter', requires: ['gpio'] } },
        inputs,
        missions: { drone_guard: { warn: { trigger: 'manual', end: 'hold',
            steps: [
                { id: 'flash', do: 'gpio.write', with: { pin: '$input.strobe', value: 1 } },
            ],
            on_exit: [{ do: 'gpio.write', with: { pin: '$input.strobe', value: 0 } }] } } },
    };
}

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

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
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

describe('MP-0346 — fn_compileAll resolves bind-time inputs', () => {
    test('the compiled package carries the bound resource key, never $input.', () => {
        const op = fn_op(true);
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({
            binding: { drone_guard: ['guard1'] },
            inputs: { strobe: 'aux_light' },
        });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeTruthy();
        // pkg is the canonical wire string — exactly what leaves the GCS
        expect(res.packages.drone_guard.pkg).not.toContain('$input.');
        const pkg = JSON.parse(res.packages.drone_guard.pkg);
        expect(pkg.missions.warn.steps[0].with.pin).toBe('aux_light');
        expect(pkg.missions.warn.on_exit[0].with.pin).toBe('aux_light');
    });

    test('an authored default resolves when nothing is picked', () => {
        const op = fn_op(true);
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({ binding: { drone_guard: ['guard1'] }, inputs: {} });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeTruthy();
        const pkg = JSON.parse(res.packages.drone_guard.pkg);
        expect(pkg.missions.warn.steps[0].with.pin).toBe('strobe_light');
    });

    test('an unbound input fails compileAll at the validate gate', () => {
        const op = fn_op(false);
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({ binding: { drone_guard: ['guard1'] }, inputs: {} });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeFalsy();
        expect(JSON.stringify(res.errors)).toContain('unbound');
        expect(res.packages.drone_guard).toBeUndefined();
    });

    test('a pick outside the unit candidates fails compileAll', () => {
        const op = fn_op(true);
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({
            binding: { drone_guard: ['guard1'] },
            inputs: { strobe: 'nosuch_pin' },
        });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeFalsy();
        expect(res.packages.drone_guard).toBeUndefined();
    });
});
