/**
 * P4F-03 — js_factLog tests: the GCS sticky-fact log + responder.
 *
 * Mocks cut every socket/session import: API_sendEvent captures the wire
 * copies, the op doc supplies the sticky declaration, the fleet clock is
 * unsynced (t = 0).
 */
// jest.mock calls are hoisted above these imports by babel-jest.
import { js_factLog } from '../js_factLog.js';
import { fn_opHash } from '../../core/mission/packageHash';

const c_sent = [];

jest.mock('../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendEvent: (target, ms) => c_sent.push({ target, ms }),
        API_sendWorldDecision: () => {},
    },
}));
jest.mock('../../state/session.js', () => ({
    fn_getAndruavWS: () => ({ partyID: 'GCS1' }),
}));
jest.mock('../js_fleetClock.js', () => ({
    js_fleetClock: { fn_nowFleet: () => ({ ms: 0, tq: 0, err_ms: 0 }) },
}));
jest.mock('../../events/js_eventEmitter.js', () => ({
    js_eventEmitter: { fn_subscribe: () => {}, fn_dispatch: () => {} },
}));
jest.mock('../../events/js_eventList.js', () => ({
    EVENTS: { EE_operationUpdated: 'EE_operationUpdated' },
}));
jest.mock('../../plan/js_operation.js', () => ({
    js_operation: { m_operation: {
        op: 'test_op',
        events: {
            'target.found': { target: 'car' },      // a detection: implicit fact
            'beacon.ok':    { persist: 'run' },      // declared sticky
            'beep':         {},                      // a signal
        },
    } },
}));

// fn_opHash on a small op doc - whatever the impl produces, the log keys
// by it consistently; the envelopes below reuse the same hash
const OH = fn_opHash({ op: 'test_op', events: {
    'target.found': { target: 'car' },
    'beacon.ok':    { persist: 'run' },
    'beep':         {},
} });

function fn_env(p_over) {
    return {
        v: 1, op: 'test_op', oh: OH, run: 'run-1',
        id: 'e-' + Math.floor(Math.random() * 1e9),
        src: 'u1', seq: 1, t: 1000, age: 0, ttl: 86400,
        n: 'target.found', p: { pos: [31, 35] },
        st: 1, fq: 1, ack: true,
        ...p_over,
    };
}

function fn_rx(p_env) {
    return { entry: p_env, senderID: p_env.src, receivedAt: 1000 };
}

beforeEach(() => {
    c_sent.length = 0;
    js_factLog.fn_clear();
    js_factLog.fn_syncOperation();
    jest.useRealTimers();
});

describe('js_factLog: the log', () => {
    test('sticky + detection envelopes are kept; signals are not', () => {
        js_factLog.fn_noteEvent(fn_rx(fn_env({ fq: 1 })));
        js_factLog.fn_noteEvent(fn_rx(fn_env({ n: 'beacon.ok', st: 1, fq: 2, p: {} })));
        js_factLog.fn_noteEvent(fn_rx(fn_env({ n: 'beep', st: 0, fq: 0, ttl: 60 })));
        expect(js_factLog.fn_count(OH, 'run-1')).toBe(2);
        expect(js_factLog.fn_encode(OH, 'run-1')).toBe('u1:1-2');
    });

    test('a declared-sticky name without st:1 is still a fact', () => {
        const env = fn_env({ n: 'beacon.ok' });
        delete env.st; delete env.fq;                        // pre-P4F sender
        js_factLog.fn_noteEvent(fn_rx(env));
        // fq-less facts dedupe by id but cannot join coverage
        expect(js_factLog.fn_count(OH, 'run-1')).toBe(0);
        js_factLog.fn_noteEvent(fn_rx(env));                 // a resend: dup
        expect(js_factLog.fn_count(OH, 'run-1')).toBe(0);
    });

    test('resends dedupe by envelope id', () => {
        const env = fn_env({ fq: 1 });
        js_factLog.fn_noteEvent(fn_rx(env));
        js_factLog.fn_noteEvent(fn_rx(env));
        js_factLog.fn_noteEvent(fn_rx({ ...env, rl: 'u2' })); // a replay: dup
        expect(js_factLog.fn_count(OH, 'run-1')).toBe(1);
    });

    test('another op hash is ignored', () => {
        js_factLog.fn_noteEvent(fn_rx(fn_env({ oh: 'sha256:other', fq: 1 })));
        expect(js_factLog.fn_count(OH, 'run-1')).toBe(0);
    });

    test('sys.* envelopes are never stored', () => {
        js_factLog.fn_noteEvent(fn_rx(fn_env({ n: 'sys.facts.done', st: 1, fq: 9 })));
        expect(js_factLog.fn_count(OH, 'run-1')).toBe(0);
    });
});

describe('js_factLog: the responder', () => {
    test('a request gets the missing facts, rl-stamped, then done{sent}', () => {
        jest.useFakeTimers();
        for (let fq = 1; fq <= 3; ++fq)
            js_factLog.fn_noteEvent(fn_rx(fn_env({ fq, id: `f${fq}` })));

        // requester has fq 1-2: it lacks only fq 3
        js_factLog.fn_noteEvent(fn_rx({
            v: 1, op: 'test_op', oh: OH, run: 'run-1',
            id: 'req1', src: 'u3', seq: 5, t: 0, age: 0, ttl: 30,
            n: 'sys.facts.req', p: { have: { u1: [[1, 2]] } },
        }));

        jest.advanceTimersByTime(200);         // the one replay + the done
        const replays = c_sent.filter((s) => s.target === 'u3' &&
                                           s.ms.n === 'target.found');
        expect(replays).toHaveLength(1);
        expect(replays[0].ms.id).toBe('f3');   // original id verbatim
        expect(replays[0].ms.src).toBe('u1');  // original author
        expect(replays[0].ms.fq).toBe(3);
        expect(replays[0].ms.rl).toBe('GCS1'); // the relay stamp
        const done = c_sent.filter((s) => s.ms.n === 'sys.facts.done');
        expect(done).toHaveLength(1);
        expect(done[0].target).toBe('u3');
        expect(done[0].ms.p.sent).toBe(1);
    });

    test('nothing missing answers done{sent:0} at once', () => {
        js_factLog.fn_noteEvent(fn_rx(fn_env({ fq: 1 })));
        js_factLog.fn_noteEvent(fn_rx({
            v: 1, op: 'test_op', oh: OH, run: 'run-1',
            id: 'req1', src: 'u3', seq: 5, t: 0, age: 0, ttl: 30,
            n: 'sys.facts.req', p: { have: { u1: [[1, 9]] } },
        }));
        js_factLog.fn_serveTick(Date.now());
        const done = c_sent.filter((s) => s.ms.n === 'sys.facts.done');
        expect(done).toHaveLength(1);
        expect(done[0].ms.p.sent).toBe(0);
    });

    test('a second request inside 3 s is dropped', () => {
        js_factLog.fn_noteEvent(fn_rx(fn_env({ fq: 1 })));
        const req = {
            v: 1, op: 'test_op', oh: OH, run: 'run-1',
            id: 'req1', src: 'u3', seq: 5, t: 0, age: 0, ttl: 30,
            n: 'sys.facts.req', p: { have: {} },
        };
        js_factLog.fn_noteEvent(fn_rx(req));
        js_factLog.fn_noteEvent(fn_rx({ ...req, id: 'req2' }));
        js_factLog.fn_serveTick(Date.now());
        js_factLog.fn_serveTick(Date.now());
        // one serve queue only: one replay + one done
        expect(c_sent.filter((s) => s.ms.n === 'target.found')).toHaveLength(1);
        expect(c_sent.filter((s) => s.ms.n === 'sys.facts.done')).toHaveLength(1);
    });

    test('a malformed have answers nothing', () => {
        js_factLog.fn_noteEvent(fn_rx({
            v: 1, op: 'test_op', oh: OH, run: 'run-1',
            id: 'req1', src: 'u3', seq: 5, t: 0, age: 0, ttl: 30,
            n: 'sys.facts.req', p: { have: 'bogus' },
        }));
        js_factLog.fn_serveTick(Date.now());
        expect(c_sent).toHaveLength(0);
    });
});

describe('js_factLog: manual fire', () => {
    test('fn_fire emits a st:1/fq envelope and logs it', () => {
        const env = js_factLog.fn_fire('run-1', 'target.found',
                                       { pos: [30, 34] }, 'car');
        expect(env.st).toBe(1);
        expect(env.fq).toBe(1);
        expect(env.ttl).toBe(86400);
        expect(env.src).toBe('GCS1');
        const cast = c_sent.filter((s) => s.target === '_GD_');
        expect(cast).toHaveLength(1);
        expect(cast[0].ms.n).toBe('target.found');
        // our own fire answers requests too
        expect(js_factLog.fn_count(OH, 'run-1')).toBe(1);
        expect(js_factLog.fn_encode(OH, 'run-1')).toBe('GCS1:1');
        // the next fire takes fq 2
        const env2 = js_factLog.fn_fire('run-1', 'beacon.ok', {});
        expect(env2.fq).toBe(2);
    });

    test('fn_fire refuses sys.* and an empty run', () => {
        expect(js_factLog.fn_fire('run-1', 'sys.x', {})).toBeNull();
        expect(js_factLog.fn_fire('', 'target.found', {})).toBeNull();
        expect(c_sent).toHaveLength(0);
    });
});
