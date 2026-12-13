/**
 * js_opVerify deploy-gate tests: DYN-* worker results survive a re-verify
 * for the same op + binding, a template op without a matching run is
 * blocked (VER-002), and the package-level rules gate the wire package.
 */
import { js_operation } from '../js_operation.js';
import { js_opVerify, VER_DYN_PENDING_RULE } from '../js_opVerify.js';
import { compileOperation } from '../../core/mission/compile';
import { fn_packageWire } from '../../core/mission/packageHash';
import { fn_saveFleet, fn_clearSavedFleet } from '../js_templates.js';
import * as js_session from '../../state/session.js';

// hoisted above the imports by babel-jest
jest.mock('../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(() => null),
}));

const OP_TEMPLATE = require('../../core/mission/test/__fixtures__/verify/DYN-005.good.op.json');

const OP_PLAIN = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'gate_plain',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            main: {
                trigger: 'op.start', end: 'rtl',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    { id: 'r', nav: 'rtl' },
                ],
            },
        },
    },
};

const DYN_ERROR = {
    rule: 'DYN-003', sev: 'error', path: 'missions.scout.scan',
    msg: 'generated point outside op.area',
};

const rules = (p_findings) => p_findings.map((f) => f.rule);

afterEach(() => {
    js_operation.m_operation = null;
    js_opVerify.m_findings = [];
    js_opVerify.m_deployFindings = [];
    js_opVerify.m_ack = new Set();
    js_opVerify.m_dyn = null;
    js_opVerify.m_dynRunning = false;
    window.localStorage.clear();
});

describe('js_opVerify dynamic results at the deploy gate', () => {
    test('a template op with no template run is blocked by VER-002', () => {
        js_operation.m_operation = OP_TEMPLATE;
        const f = js_opVerify.fn_verifyNow();
        expect(rules(f)).toContain(VER_DYN_PENDING_RULE);
        expect(js_opVerify.fn_gate().ok).toBe(false);
    });

    test('a finished run survives the pre-deploy re-verify and its errors block', () => {
        js_operation.m_operation = OP_TEMPLATE;
        const sig = js_opVerify.fn_dynSig(OP_TEMPLATE, js_opVerify.fn_buildCtx());
        js_opVerify.fn_storeDynamic(sig, 20, [DYN_ERROR]);
        const f = js_opVerify.fn_verifyNow();
        expect(rules(f)).toContain('DYN-003');
        expect(rules(f)).not.toContain(VER_DYN_PENDING_RULE);
        expect(js_opVerify.fn_gate().errors).toBeGreaterThan(0);
        // the live "not checked" infos never shadow the worker rows
        expect(f.some((x) => x.rule === 'DYN-003' && x.data?.skipped === true)).toBe(false);
    });

    test('an edit after the run makes it stale — VER-002 again', () => {
        js_operation.m_operation = OP_TEMPLATE;
        const sig = js_opVerify.fn_dynSig(OP_TEMPLATE, js_opVerify.fn_buildCtx());
        js_opVerify.fn_storeDynamic(sig, 20, [DYN_ERROR]);
        js_operation.m_operation = { ...OP_TEMPLATE, op: 'dyn_good_edited' };
        const f = js_opVerify.fn_verifyNow();
        expect(rules(f)).toContain(VER_DYN_PENDING_RULE);
        expect(rules(f)).not.toContain('DYN-003');
    });

    test('a binding change makes the run stale; party order does not', () => {
        js_operation.m_operation = OP_TEMPLATE;
        const sig = js_opVerify.fn_dynSig(OP_TEMPLATE,
            js_opVerify.fn_buildCtx({ scout: ['u1', 'u2'] }));
        js_opVerify.fn_storeDynamic(sig, 8, []);
        expect(rules(js_opVerify.fn_verifyNow({ scout: ['u2', 'u1'] })))
            .not.toContain(VER_DYN_PENDING_RULE);
        expect(rules(js_opVerify.fn_verifyNow({ scout: ['u1', 'u3'] })))
            .toContain(VER_DYN_PENDING_RULE);
    });

    test('an op with nothing to sample needs no template run', () => {
        js_operation.m_operation = OP_PLAIN;
        expect(rules(js_opVerify.fn_verifyNow())).not.toContain(VER_DYN_PENDING_RULE);
    });
});

describe('js_opVerify package re-check on the wire', () => {
    test('a clean compiled package passes; a tampered wire hash fails SAF-004', () => {
        const res = compileOperation(OP_PLAIN, { role: 'solo', vehicle: 'copter' }, { fleet: true });
        expect(res.ok).toBe(true);
        const wire = fn_packageWire(res.package);
        expect(js_opVerify.fn_packageErrors(wire)).toEqual([]);
        const bad = js_opVerify.fn_packageErrors({ ...wire, hash: 'sha256:' + '0'.repeat(64) });
        expect(rules(bad)).toContain('SAF-004');
    });
});

/**
 * MP-0506 — fn_buildCtx fills ctx.airframes from the saved de.fleet/1
 * doc: a bound party matches by party id, then by unit name, and the
 * endurance rules verify against the unit's own numbers.
 */
describe('js_opVerify fleet-file airframes', () => {
    // nominal ~687 s at copter defaults: > 600*0.75, < 1200*0.75
    const OP_AIRFRAME = {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'af_chain',
        roles: { solo: { count: 1, vehicle: 'copter' } },
        missions: {
            solo: {
                main: {
                    trigger: 'op.start', end: 'hold',
                    steps: [
                        { id: 't', nav: 'takeoff', alt: 30 },
                        { id: 'w', nav: 'wp', pos: [30.03, 31.0, 50] },
                    ],
                },
            },
        },
    };
    const BINDING = { solo: ['UAV_1'] };
    const UNIT_COPTER = {
        m_unitName: 'sky_one',
        m_VehicleType: 2,                    // Andruav QUAD -> copter
        m_IsGCS: false,
        m_Geo_Tags: {
            p_HomePoint: { m_isValid: true, lat: 30.0, lng: 31.0, alt: 0 },
        },
        m_Power: { _FCB: { p_Battery: { p_hasPowerInfo: true, FCB_BatteryRemaining: 100 } } },
    };
    const AF_600 = {
        cls: 'copter', cruise_mps: 5, climb_mps: 2.5, sink_mps: 1.5,
        max_mps: 12, endurance_s: 600, reserve_pct: 0.25, hover_factor: 1.1,
    };
    const fn_mockUnit = () => {
        js_session.fn_getAndruavUnitList.mockReturnValue({
            fn_getUnit: (p) => (p === 'UAV_1' ? UNIT_COPTER : undefined),
        });
    };

    test('a bound unit with a fleet-file airframe verifies against it', () => {
        fn_mockUnit();
        fn_saveFleet({
            fileType: 'de_fleet', schema: 'de.fleet/1',
            units: {
                sky_one: { vehicle: 'copter', caps: {}, party: 'UAV_1', airframe: AF_600 },
            },
        });
        js_operation.m_operation = OP_AIRFRAME;
        const ctx = js_opVerify.fn_buildCtx(BINDING);
        expect(ctx.airframes?.UAV_1?.endurance_s).toBe(600);
        expect(rules(js_opVerify.fn_verifyNow(BINDING))).toContain('END-001');
        // the same op with no fleet file verifies on the class default
        fn_clearSavedFleet();
        expect(rules(js_opVerify.fn_verifyNow(BINDING))).not.toContain('END-001');
    });

    test('a fleet entry matches by unit name when the party id differs', () => {
        fn_mockUnit();
        fn_saveFleet({
            fileType: 'de_fleet', schema: 'de.fleet/1',
            units: { sky_one: { vehicle: 'copter', caps: {}, airframe: AF_600 } },
        });
        js_operation.m_operation = OP_AIRFRAME;
        const ctx = js_opVerify.fn_buildCtx(BINDING);
        expect(ctx.airframes?.UAV_1?.endurance_s).toBe(600);
    });

    test('a non-number endurance_s counts as no profile — class default, not NaN', () => {
        fn_mockUnit();
        fn_saveFleet({
            fileType: 'de_fleet', schema: 'de.fleet/1',
            units: {
                sky_one: {
                    vehicle: 'copter', caps: {}, party: 'UAV_1',
                    airframe: { ...AF_600, endurance_s: 'lots' },
                },
            },
        });
        js_operation.m_operation = OP_AIRFRAME;
        const ctx = js_opVerify.fn_buildCtx(BINDING);
        expect(ctx.airframes?.UAV_1).toBeUndefined();
        const f = js_opVerify.fn_verifyNow(BINDING);
        expect(rules(f)).not.toContain('END-001');
        const end4 = f.find((x) => x.rule === 'END-004');
        expect(end4?.data?.available_s).toBe(900);
        expect(end4?.data?.airframe_source).toBe('class default');
    });
});
