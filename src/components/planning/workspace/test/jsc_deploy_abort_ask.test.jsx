/**
 * MP-0429 (D2) — a save during a live session must not abort the run.
 *
 * pinMissionColors changes the document (the colour is stamped into the
 * doc before save); the deploy watcher used to see the hash move and
 * send ABORT 'operation changed' with no confirmation. Now mission
 * `color` stays out of fn_opHash, and a hash-moving edit during a live
 * session asks the operator first: ABORT retires the run, UNDO drops
 * the edit.
 */


globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { fn_opHash } from '../../../../js/core/mission/packageHash';
import { CDeploySession } from '../../../../js/core/mission/deploy/deploySession';
import * as js_session from '../../../../js/state/session.js';
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';

const MINIMAL_OP = require('../../../../js/core/mission/test/__golden__/minimal.op.json');

let mockApprove = true;
const mockAskCalls = [];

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
jest.mock('../../../../js/app/dialogService.js', () => ({
    js_dialogs: {
        fn_showConfirmationDialog: (p) => {
            mockAskCalls.push({ title: p.p_title, message: p.p_message });
            if (typeof p.p_callback === 'function') p.p_callback(mockApprove);
        },
    },
}));
jest.mock('../../../../js/plan/js_launchEnvelopeView.js', () => ({}));

const fn_liveSession = (p_op) => new CDeploySession({
    op: p_op.op,
    opHash: fn_opHash(p_op),
    run: 'run-d2',
    binding: { solo: ['u1'] },
    packages: {},
    units: [{ party: 'u1', role: 'solo' }],
});

function fn_reset() {
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockApprove = true;
    mockAskCalls.length = 0;
    AndruavClientFacade.API_sendOpControl.mockClear();
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: () => null,
        fn_getUnits: () => [],
    });
    js_opDeploy.m_session = null;
    js_opDeploy.m_abortAskPending = false;
    js_opStore.fn_dispatch({ type: 'load', op: MINIMAL_OP });
}

beforeEach(fn_reset);

const fn_aborts = () =>
    AndruavClientFacade.API_sendOpControl.mock.calls
        .filter(([, ms]) => ms && ms.a === 'abort');

test('D2: save during a live session on an op with a colour-less mission sends no ABORT', () => {
    js_opDeploy.m_session = fn_liveSession(js_opStore.fn_getSnapshot().op);

    // fn_onSave's colour pin — the doc gains a display-only field
    const c_res = js_opStore.fn_dispatch({ type: 'pinMissionColors' });
    expect(c_res.changed).toBe(true);
    expect(js_opStore.fn_getSnapshot().op.missions.solo.main.color)
        .toMatch(/^#[0-9a-f]{6}$/i);

    // the hash did not move: no ask, no abort, the session survives
    expect(mockAskCalls.length).toBe(0);
    expect(fn_aborts().length).toBe(0);
    expect(js_opDeploy.m_session).not.toBeNull();
});

test('D2: a hash-moving edit during a live session asks first - ABORT retires the run', () => {
    js_opDeploy.m_session = fn_liveSession(js_opStore.fn_getSnapshot().op);
    mockApprove = true;

    js_opStore.fn_dispatch({ type: 'updateStep',
        role: 'solo', mission: 'main', index: 0, patch: { alt: 35 } });

    expect(mockAskCalls.length).toBe(1);
    expect(fn_aborts().length).toBe(1);
    expect(fn_aborts()[0][0]).toBe('u1');
    expect(js_opDeploy.m_session).toBeNull();
});

test('D2: declining undoes the edit - no abort, the bound doc comes back', () => {
    js_opDeploy.m_session = fn_liveSession(js_opStore.fn_getSnapshot().op);
    mockApprove = false;

    js_opStore.fn_dispatch({ type: 'updateStep',
        role: 'solo', mission: 'main', index: 0, patch: { alt: 35 } });

    expect(mockAskCalls.length).toBe(1);
    expect(fn_aborts().length).toBe(0);
    expect(js_opDeploy.m_session).not.toBeNull();
    // undo restored the step the run is bound to
    expect(js_opStore.fn_getSnapshot().op.missions.solo.main.steps[0].alt).toBe(30);
});
