/**
 * TASK-P4B-09 — js_approvalQueue tests: aggregation across units,
 * decide+resend-until-gone, speak-once and oldest-first ordering.
 *
 * Mocks cut the session unit list, the wire sender (js_factLog), the
 * speech engine and the event bus.
 */
import { js_approvalQueue } from '../js_approvalQueue.js';

const c_sent = [];
const c_spoken = [];
const c_dispatched = [];
const c_units = [];

function fn_unit(p_party, p_sv) {
    return {
        getPartyID: () => p_party,
        m_unitName: 'name-' + p_party,
        m_Supervisor: p_sv,
    };
}

jest.mock('../../state/session.js', () => ({
    fn_getAndruavWS: () => ({ partyID: 'GCS1' }),
    fn_getAndruavUnitList: () => ({
        fn_getUnitValues: () => c_units,
    }),
}));
jest.mock('../js_factLog.js', () => ({
    js_factLog: {
        fn_sendSys: (target, run, name, p) => c_sent.push({ target, run, name, p }),
    },
}));
jest.mock('../../js_speak.js', () => ({
    js_speak: { fn_speak: (t) => c_spoken.push(t) },
}));
jest.mock('../../events/js_eventEmitter.js', () => ({
    js_eventEmitter: {
        fn_subscribe: () => {},
        fn_dispatch: (n, p) => c_dispatched.push({ n, p }),
    },
}));
jest.mock('../../events/js_eventList.js', () => ({
    EVENTS: { EE_approvalQueueUpdated: 'EE_approvalQueueUpdated' },
}));

function fn_req(p_req, p_over) {
    return {
        req: p_req, kind: 'activate', mission: 'deliver',
        summary: 'activate deliver', t_req: 1000, left_s: 60,
        timeout_s: 120, policy: 'operator',
        ...p_over,
    };
}

beforeEach(() => {
    c_sent.length = 0;
    c_spoken.length = 0;
    c_dispatched.length = 0;
    c_units.length = 0;
    js_approvalQueue.fn_clear();
    jest.restoreAllMocks();
});

test('pending() aggregates requests across units, oldest t_req first', () => {
    c_units.push(
        fn_unit('u1', { run: 'r1', approvals: [fn_req('b', { t_req: 2000 }), fn_req('a', { t_req: 1000 })] }),
        fn_unit('u2', { run: 'r1', approvals: [fn_req('c', { t_req: 1500 })] }),
        fn_unit('u3', { st: 'READY' }));                       // no approvals
    const rows = js_approvalQueue.fn_pending();
    expect(rows.length).toBe(3);
    expect(rows.map((r) => r.req)).toEqual(['a', 'c', 'b']);
    expect(rows[0].party).toBe('u1');
    expect(rows[0].run).toBe('r1');
    expect(rows[0].left_s).toBe(60);
    expect(rows[0].decision).toBe(null);
});

test('a unit without supervisor or with no approvals contributes nothing', () => {
    c_units.push(fn_unit('u1', null), fn_unit('u2', { run: 'r1', approvals: 'nope' }));
    expect(js_approvalQueue.fn_pending().length).toBe(0);
});

test('fn_decide sends an addressed sys.approval to the vehicle', () => {
    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a')] }));
    const row = js_approvalQueue.fn_pending()[0];
    js_approvalQueue.fn_decide(row, 'approve');

    expect(c_sent.length).toBe(1);
    expect(c_sent[0].target).toBe('u1');            // addressed, not a broadcast
    expect(c_sent[0].run).toBe('r1');
    expect(c_sent[0].name).toBe('sys.approval');
    expect(c_sent[0].p).toEqual({ req: 'a', decision: 'approve', by: 'GCS1' });
});

test('the decision is resent while the request stays pending, then forgotten', () => {
    const nowSpy = jest.spyOn(Date, 'now');
    let t = 1e6;
    nowSpy.mockImplementation(() => t);
    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a')] }));
    const row = js_approvalQueue.fn_pending()[0];
    js_approvalQueue.fn_decide(row, 'deny');
    expect(c_sent.length).toBe(1);

    t += 4000;                                       // past the resend cadence
    js_approvalQueue.fn_tick();
    expect(c_sent.length).toBe(2);
    expect(c_sent[1].p.decision).toBe('deny');

    t += 4000;
    js_approvalQueue.fn_tick();
    expect(c_sent.length).toBe(3);

    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [] }));   // consumed
    js_approvalQueue.fn_tick();
    t += 4000;
    js_approvalQueue.fn_tick();
    expect(c_sent.length).toBe(3);                   // no more resends
    expect(js_approvalQueue.m_decided['u1|a']).toBeUndefined();
});

test('a new request is spoken once; a re-raised request speaks again', () => {
    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a')] }));
    js_approvalQueue.fn_tick();
    js_approvalQueue.fn_tick();
    expect(c_spoken.length).toBe(1);
    expect(c_spoken[0]).toContain('activate');

    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [] }));
    js_approvalQueue.fn_tick();
    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a')] }));
    js_approvalQueue.fn_tick();
    expect(c_spoken.length).toBe(2);
});

test('a decided row is marked in-flight while the request stays pending', () => {
    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a')] }));
    const row = js_approvalQueue.fn_pending()[0];
    js_approvalQueue.fn_decide(row, 'approve');
    expect(js_approvalQueue.fn_pending()[0].decision).toBe('approve');
});

// ---------------------------------------------------------------------
// P6-07 — decision states, resolved list, near-timeout re-alert, title
// ---------------------------------------------------------------------

test('sent -> retrying: a resend flips the row state', () => {
    const nowSpy = jest.spyOn(Date, 'now');
    let t = 1e6;
    nowSpy.mockImplementation(() => t);
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a')] }));
    js_approvalQueue.fn_tick();
    const row = js_approvalQueue.fn_pending()[0];
    js_approvalQueue.fn_decide(row, 'approve');
    expect(c_sent.length).toBe(1);
    expect(js_approvalQueue.fn_pending()[0].decision_state).toBe('sent');

    t += 4000;                                       // past the resend cadence
    js_approvalQueue.fn_tick();
    expect(c_sent.length).toBe(2);
    expect(js_approvalQueue.fn_pending()[0].decision_state).toBe('retrying');
});

test('a consumed decision resolves as ack, then fades after ~10 s', () => {
    const nowSpy = jest.spyOn(Date, 'now');
    let t = 1e6;
    nowSpy.mockImplementation(() => t);
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a')] }));
    js_approvalQueue.fn_tick();
    const row = js_approvalQueue.fn_pending()[0];
    js_approvalQueue.fn_decide(row, 'approve');

    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [] }));   // consumed
    js_approvalQueue.fn_tick();
    const res = js_approvalQueue.fn_resolved();
    expect(res.length).toBe(1);
    expect(res[0].req).toBe('a');
    expect(res[0].decision).toBe('approve');
    expect(res[0].outcome).toBe('ack');
    expect(res[0].unit_name).toBe('name-u1');

    t += 11000;                                      // past C_RESOLVED_MS
    js_approvalQueue.fn_tick();
    expect(js_approvalQueue.fn_resolved().length).toBe(0);
});

test('a decision in flight when left_s hit 0 resolves as too_late', () => {
    const nowSpy = jest.spyOn(Date, 'now');
    let t = 1e6;
    nowSpy.mockImplementation(() => t);
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a', { left_s: 0 })] }));
    js_approvalQueue.fn_tick();
    const row = js_approvalQueue.fn_pending()[0];
    js_approvalQueue.fn_decide(row, 'approve');

    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [] }));   // consumed
    js_approvalQueue.fn_tick();
    const res = js_approvalQueue.fn_resolved();
    expect(res.length).toBe(1);
    expect(res[0].outcome).toBe('too_late');
});

test('a request under 30 s re-speaks at most every 20 s', () => {
    const nowSpy = jest.spyOn(Date, 'now');
    let t = 1e6;
    nowSpy.mockImplementation(() => t);
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a', { left_s: 25 })] }));
    js_approvalQueue.fn_tick();
    expect(c_spoken.length).toBe(1);                   // the new-request voice
                                                       // (doubles as alert #1)

    t += 10000;
    js_approvalQueue.fn_tick();
    expect(c_spoken.length).toBe(1);                   // inside the 20 s gate

    t += 11000;                                        // 21 s since the alert
    js_approvalQueue.fn_tick();
    expect(c_spoken.length).toBe(2);
    expect(c_spoken[1]).toContain('expires');

    t += 10000;
    js_approvalQueue.fn_tick();
    expect(c_spoken.length).toBe(2);                   // gated again

    t += 10000;                                        // 20 s since alert #2
    js_approvalQueue.fn_tick();
    expect(c_spoken.length).toBe(3);
});

test('the tab title flashes while requests pend and restores when empty', () => {
    const base = document.title;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [fn_req('a')] }));
    js_approvalQueue.fn_tick();                        // flash on
    expect(document.title).toContain('⚠');
    expect(document.title).toContain('1');
    js_approvalQueue.fn_tick();                        // flash off (alternates)
    expect(document.title).toBe(base);
    c_units.length = 0;
    c_units.push(fn_unit('u1', { run: 'r1', approvals: [] }));
    js_approvalQueue.fn_tick();
    expect(document.title).toBe(base);                 // restored for good
});
