/**
 * TASK-VG-03 — js_opDeploy.fn_prepare through the ONE deploy verdict.
 *
 * Drives the real store + verifier with the unit list and the 1094
 * facade mocked. The cases pin the four residuals the verdict fixes:
 *   (1) no template run            -> blocked (VER-002), no PREPARE sent
 *   (2) stored 20-anchor run with a DYN error -> blocked
 *   (3) stored 8-anchor clean run  -> blocked (VER-002 anchors; R2)
 *   (4) a run still in progress    -> blocked (VER-002 running; R2)
 *   (5) a crashed DYN rule         -> blocked (VER-001 kept; R1)
 *   (6) a 20-anchor clean run      -> the verifier stage passes
 *   (7) a tampered wire hash       -> blocked (SAF-004; package re-check)
 *   (8) a bare payload.release     -> blocked (SAF-020 regression guard)
 */
import { js_operation } from '../js_operation.js';
import { js_opVerify } from '../js_opVerify.js';
import { js_opDeploy } from '../js_opDeploy.js';
import * as js_session from '../../state/session.js';
import { AndruavClientFacade } from '../../protocol/server_comm/js_andruav_facade.js';
import * as packageHash from '../../core/mission/packageHash';

// hoisted above the imports by babel-jest
jest.mock('../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(() => null),
}));
jest.mock('../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
    },
}));

const OP_TEMPLATE = require('../../core/mission/test/__fixtures__/verify/DYN-005.good.op.json');
const BINDING = { scout: ['u1', 'u2', 'u3'] };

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

/** SAF-020 regression op: a physical action with NO approval field. */
const OP_BARE_PAYLOAD = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'gate_bare_payload',
    roles: { drop: { count: 1, vehicle: 'copter' } },
    missions: {
        drop: {
            main: {
                trigger: 'op.start', end: 'rtl',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'loiter', pos: [30.1, 31.1, 50], time: 60,
                      actions: [{ on: 'reached', do: 'payload.release' }] },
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

/** a minimal online copter unit for the binding/fit checks. */
const fn_unit = (p_party) => ({
    getPartyID: () => p_party,
    m_unitName: p_party,
    m_IsGCS: false,
    m_IsShutdown: false,
    m_VehicleType: 2,               // ANDRUAV_VEHICLE_QUAD -> 'copter'
    m_isArmed: false,
    m_Supervisor: null,
    m_Capabilities: null,
    m_Geo_Tags: {},
    m_Power: {},
});

const UNITS = { u1: fn_unit('u1'), u2: fn_unit('u2'), u3: fn_unit('u3') };

/** every verifier-rule error line the verdict produces starts RULE-NNN. */
const GATE_RULE = /^(VER|DYN|SAF|GEO|LIV|CAP|END|TIM|SEN)-\d+/;

/**
 * Arm the deploy path: load the op, write the binding into the store and
 * tick every current warning so the verdict rests on the gate state the
 * test sets up, not on un-acked warnings.
 */
function fn_arm(p_op, p_binding) {
    js_operation.m_operation = p_op;
    js_opDeploy.fn_setBinding(p_binding);
    js_opVerify.fn_verifyNow(p_binding);
    for (const f of js_opVerify.fn_findings()) {
        if (f.sev === 'warning') js_opVerify.fn_setAck(f, true);
    }
    AndruavClientFacade.API_sendOpControl.mockClear();
}

/** the signature a stored run needs for THIS op + binding. */
function fn_currentSig() {
    return js_opVerify.fn_dynSig(js_operation.m_operation,
        js_opVerify.fn_buildCtx());
}

beforeEach(() => {
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p],
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
});

afterEach(() => {
    js_operation.m_operation = null;
    js_opVerify.m_findings = [];
    js_opVerify.m_deployFindings = [];
    js_opVerify.m_ack = new Set();
    js_opVerify.m_dyn = null;
    js_opVerify.m_dynRunning = false;
    js_opDeploy.m_session = null;
    js_opDeploy.m_fleetStart = null;
    js_opDeploy.m_compile = null;
    UNITS.u1.m_isArmed = false;
    if (js_opDeploy.m_timer !== null) {
        clearInterval(js_opDeploy.m_timer);
        js_opDeploy.m_timer = null;
    }
    js_opDeploy.fn_setBinding({});
    jest.restoreAllMocks();
    AndruavClientFacade.API_sendOpControl.mockClear();
});

describe('fn_prepare — the deploy verdict gates PREPARE', () => {
    test('(1) no template run: blocked by VER-002, nothing sent', () => {
        fn_arm(OP_TEMPLATE, BINDING);
        const res = js_opDeploy.fn_prepare();
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.message.startsWith('VER-002'))).toBe(true);
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });

    test('(2) a 20-anchor run with a DYN error is blocked', () => {
        fn_arm(OP_TEMPLATE, BINDING);
        js_opVerify.m_dyn = { sig: fn_currentSig(), anchors: 20, findings: [DYN_ERROR] };
        const res = js_opDeploy.fn_prepare();
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.message.startsWith('DYN-003'))).toBe(true);
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });

    test('(3) an 8-anchor clean run is NOT deploy grade', () => {
        fn_arm(OP_TEMPLATE, BINDING);
        js_opVerify.m_dyn = { sig: fn_currentSig(), anchors: 8, findings: [] };
        const res = js_opDeploy.fn_prepare();
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /VER-002.*anchors/.test(e.message))).toBe(true);
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });

    test('(4) a run still in progress blocks, even over a matching run', () => {
        fn_arm(OP_TEMPLATE, BINDING);
        js_opVerify.m_dyn = { sig: fn_currentSig(), anchors: 20, findings: [] };
        js_opVerify.m_dynRunning = true;
        const res = js_opDeploy.fn_prepare();
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /VER-002.*running/.test(e.message))).toBe(true);
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });

    test('(5) a crashed DYN rule (VER-001) survives the run filter and blocks', () => {
        fn_arm(OP_TEMPLATE, BINDING);
        // what the worker posts on a rule crash — the old fn_isDyn filter
        // dropped it, the gate saw a clean run and let PREPARE through
        js_opVerify.fn_storeDynamic(fn_currentSig(), 20, [
            { rule: 'VER-001', sev: 'error', path: '',
              msg: 'rule DYN-003 crashed: boom', data: { rule: 'DYN-003' } },
        ]);
        const res = js_opDeploy.fn_prepare();
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.message.startsWith('VER-001'))).toBe(true);
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });

    test('(6) a clean 20-anchor run passes the verifier stage', () => {
        fn_arm(OP_TEMPLATE, BINDING);
        js_opVerify.m_dyn = { sig: fn_currentSig(), anchors: 20, findings: [] };
        const res = js_opDeploy.fn_prepare();
        // the verifier stage passed: no gate-rule error, and PREPARE
        // went out to every bound party
        expect(res.errors.every((e) => !GATE_RULE.test(e.message))).toBe(true);
        expect(res.ok).toBe(true);
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalledTimes(3);
    });

    test('(7) a tampered wire hash fails the package re-check (SAF-004)', () => {
        fn_arm(OP_PLAIN, { solo: ['u1'] });
        const c_wire = packageHash.fn_packageWire;
        jest.spyOn(packageHash, 'fn_packageWire').mockImplementation((p) => {
            const w = c_wire(p);
            return { pkg: w.pkg, hash: `sha256:${'0'.repeat(64)}` };
        });
        const res = js_opDeploy.fn_prepare();
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /SAF-004/.test(e.message))).toBe(true);
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });

    test('(8) a bare payload.release (no approval) is blocked by SAF-020', () => {
        fn_arm(OP_BARE_PAYLOAD, { drop: ['u1'] });
        const res = js_opDeploy.fn_prepare();
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => /SAF-020/.test(e.message))).toBe(true);
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });
});

/* ---------------------------------------------------- fn_startFleet - */

describe('fn_startFleet — the unit-tab fleet start (P4A-09)', () => {
    test('prepares a fresh run, then STARTs once the unit reports ready', () => {
        UNITS.u1.m_isArmed = true;   // 'main' is a flight mission (needsArm)
        fn_arm(OP_PLAIN, { solo: ['u1'] });
        const res = js_opDeploy.fn_startFleet({ solo: 'main' });
        expect(res.ok).toBe(true);
        const run = js_opDeploy.fn_runId();
        expect(typeof run).toBe('string');
        expect(AndruavClientFacade.API_sendOpControl)
            .toHaveBeenCalledWith('u1', expect.objectContaining({ a: 'prepare', run }));
        // nothing fired yet - the START waits for the ready reply
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalledWith(
            'u1', expect.objectContaining({ a: 'start' }));
        js_opDeploy.fn_noteReply({ unit: UNITS.u1, senderID: 'u1',
            entry: { a: 'ready', run } });
        expect(AndruavClientFacade.API_sendOpControl)
            .toHaveBeenCalledWith('u1', expect.objectContaining({
                a: 'start', run, start: { solo: 'main' } }));
        expect(js_opDeploy.m_fleetStart).toBeNull();
    });

    test('a fail reply drops the pending start - no START on the wire', () => {
        UNITS.u1.m_isArmed = true;
        fn_arm(OP_PLAIN, { solo: ['u1'] });
        expect(js_opDeploy.fn_startFleet({}).ok).toBe(true);
        const run = js_opDeploy.fn_runId();
        js_opDeploy.fn_noteReply({ unit: UNITS.u1, senderID: 'u1',
            entry: { a: 'fail', run, why: 'bad package' } });
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalledWith(
            'u1', expect.objectContaining({ a: 'start' }));
        expect(js_opDeploy.m_fleetStart).toBeNull();
    });

    test('a failed prepare reports its verdict errors, nothing pending', () => {
        js_operation.m_operation = null;          // no op -> verdict fails
        const res = js_opDeploy.fn_startFleet({});
        expect(res.ok).toBe(false);
        expect(js_opDeploy.m_fleetStart).toBeNull();
        expect(AndruavClientFacade.API_sendOpControl).not.toHaveBeenCalled();
    });
});
