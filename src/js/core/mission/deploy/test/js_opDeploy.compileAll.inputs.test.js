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
import { fn_inputBindState } from '../inputBindings';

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

// ---------------------------------------------------------------
// MP-0419 (D-0031) — output roles: do: '$input.<name>' binds a
// '*.<class>' resource as a concrete '<ns>.<key>' action at deploy.


/** an op whose flash output role is a '*.<class>' do-ref. */
function fn_outRoleOp(p_with) {
    return {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'flash_guard',
        roles: { drone_guard: { count: 1, vehicle: 'copter' } },
        inputs: {
            flash: {
                kind: '*.out', role: 'drone_guard',
                why: 'D-0031 — the flash output on the bound unit',
            },
        },
        missions: { drone_guard: { warn: { trigger: 'manual', end: 'hold',
            steps: [
                { id: 'warn', do: '$input.flash', ...(p_with ? { with: p_with } : {}) },
            ] } } },
    };
}

/** a deploy unit whose caps map is supplied per case. */
const fn_capsUnit = (p_party, p_caps) => ({
    getPartyID: () => p_party,
    m_unitName: p_party,
    m_IsGCS: false, m_IsShutdown: false,
    m_VehicleType: 2,
    m_isArmed: true,
    m_Supervisor: {},
    m_Geo_Tags: {}, m_Power: {},
    m_Capabilities: { caps: p_caps },
});

const PI_CAPS = {
    gpio: {
        ch: 'h', module: 'de_rpi_gpio', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'gpio', module: 'de_rpi_gpio', ver: '1.0',
            actions: { camera_flash: { params: { strobe_hz: { optional: true } } }, write: {} },
            resources: { camera_flash: 'out', aux_light: 'output', btn: 'input' },
        },
    },
    led: {
        ch: 'h', module: 'de_led', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'led', module: 'de_led', ver: '1.0',
            actions: { blink: {} },
            resources: { blink: 'out' },
        },
    },
};
const PHONE_CAPS = {
    phone: {
        ch: 'h', module: 'de_phone', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'phone', module: 'de_phone', ver: '1.0',
            actions: { torch: { params: {} } },
            resources: { torch: 'out' },
        },
    },
};
const PI1 = fn_capsUnit('pi1', PI_CAPS);
const PHONE1 = fn_capsUnit('phone1', PHONE_CAPS);

/** the DeployVehicle shape fn_inputBindState consumes ({party, caps}). */
const PI1_DEPLOY = { party: 'pi1', name: 'pi1', online: true, isStatic: false, caps: PI_CAPS };

function fn_mockUnits(p_units) {
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => p_units[p] ?? null,
        fn_getUnitsSorted: () => Object.values(p_units),
    });
}

describe('MP-0419 — output roles bind do: "$input.<name>" to <ns>.<key>', () => {
    test('golden: a Pi-bound unit compiles the role to gpio.camera_flash', () => {
        fn_mockUnits({ pi1: PI1 });
        const op = fn_outRoleOp();
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({
            binding: { drone_guard: ['pi1'] },
            inputs: { flash: 'gpio.camera_flash' },
        });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeTruthy();
        expect(res.packages.drone_guard.pkg).not.toContain('$input.');
        const pkg = JSON.parse(res.packages.drone_guard.pkg);
        expect(pkg.missions.warn.steps[0].do).toBe('gpio.camera_flash');
    });

    test('golden: the same op on a phone-bound unit compiles to phone.torch', () => {
        fn_mockUnits({ phone1: PHONE1 });
        const op = fn_outRoleOp();
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({
            binding: { drone_guard: ['phone1'] },
            inputs: { flash: 'phone.torch' },
        });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeTruthy();
        const pkg = JSON.parse(res.packages.drone_guard.pkg);
        expect(pkg.missions.warn.steps[0].do).toBe('phone.torch');
    });

    test('the picker lists <class> resources across every advertised namespace', () => {
        const op = fn_outRoleOp();
        const states = fn_inputBindState(
            op, { drone_guard: ['pi1'] }, { flash: undefined }, [PI1_DEPLOY]);
        expect(states).toHaveLength(1);
        expect(states[0].candidates).toEqual(['gpio.camera_flash', 'led.blink']);
    });

    test('an unbound output role blocks deploy', () => {
        fn_mockUnits({ pi1: PI1 });
        const op = fn_outRoleOp();
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({ binding: { drone_guard: ['pi1'] }, inputs: {} });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeFalsy();
        expect(JSON.stringify(res.errors)).toContain('unbound');
        expect(res.packages.drone_guard).toBeUndefined();
    });

    test('a pick outside the candidates blocks deploy', () => {
        fn_mockUnits({ pi1: PI1 });
        const op = fn_outRoleOp();
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({
            binding: { drone_guard: ['pi1'] },
            inputs: { flash: 'gpio.nosuch' },
        });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeFalsy();
        expect(res.packages.drone_guard).toBeUndefined();
    });

    test('a with param the bound action does not advertise fails deploy', () => {
        fn_mockUnits({ pi1: PI1 });
        const op = fn_outRoleOp({ strobe_hz: 8, bogus: 1 });
        js_operation.m_operation = op;
        js_opStore.fn_dispatch({ type: 'load', op });
        js_opDeploy.fn_setDeploy({
            binding: { drone_guard: ['pi1'] },
            inputs: { flash: 'gpio.camera_flash' },
        });

        const res = js_opDeploy.fn_compileAll();
        expect(res.ok).toBeFalsy();
        expect(JSON.stringify(res.errors)).toContain("bogus");
        expect(JSON.stringify(res.errors)).toContain('E_INPUT_PARAM');
    });
});
