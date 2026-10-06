/**
 * js_opVerify deploy-gate tests: DYN-* worker results survive a re-verify
 * for the same op + binding, a template op without a matching run is
 * blocked (VER-002), and the package-level rules gate the wire package.
 */
import { js_operation } from '../js_operation.js';
import { js_opVerify, VER_DYN_PENDING_RULE } from '../js_opVerify.js';
import { compileOperation } from '../../core/mission/compile';
import { fn_packageWire } from '../../core/mission/packageHash';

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
