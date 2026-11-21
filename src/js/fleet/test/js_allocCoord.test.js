/**
 * TASK-P4B-05 — js_allocCoord tests: the GCS allocation coordinator.
 *
 * Mocks cut every socket/session import: fn_sendSys captures the wire
 * copies, the op doc supplies one allocated template, the world model is
 * empty, the fleet clock is unsynced.
 */
import { js_allocCoord } from '../js_allocCoord.js';
import { fn_opHash } from '../../core/mission/packageHash';

const c_sent = [];
const c_dispatched = [];
const c_roster = {};   // party -> {state} fake roster entries (P4B-06 orphans)

jest.mock('../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: { API_sendEvent: () => {} },
}));
jest.mock('../../state/session.js', () => ({
    fn_getAndruavWS: () => ({ partyID: 'GCS1' }),
}));
jest.mock('../js_fleetClock.js', () => ({
    js_fleetClock: { fn_nowFleet: () => ({ ms: 0, tq: 0, err_ms: 0 }) },
}));
jest.mock('../js_factLog.js', () => ({
    js_factLog: {
        fn_sendSys: (target, run, name, p) => c_sent.push({ target, run, name, p }),
    },
}));
jest.mock('../js_worldModel.js', () => ({
    js_worldModel: { fn_targets: () => [] },
}));
jest.mock('../js_fleetRoster.js', () => ({
    js_fleetRoster: {
        fn_entryForParty: (p) => c_roster[p] ?? null,
        fn_unitName: (p) => p,
    },
}));
jest.mock('../../events/js_eventEmitter.js', () => ({
    js_eventEmitter: {
        fn_subscribe: () => {},
        fn_dispatch: (n, p) => c_dispatched.push({ n, p }),
    },
}));
jest.mock('../../events/js_eventList.js', () => ({
    EVENTS: {
        EE_operationUpdated: 'EE_operationUpdated',
        EE_allocUpdated: 'EE_allocUpdated',
        EE_fleetRosterUpdated: 'EE_fleetRosterUpdated',
    },
}));

const C_OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 'test_op',
    events: { 'found': {} },
    area: [[30, 31], [30, 31.02], [30.02, 31.02], [30.02, 31]],
    alt_layers: { base: 100, step: 20 },
    missions: {
        scout: {
            sweep: {
                trigger: { event: 'found' },
                gen: { type: 'survey', params: {} },
                allocate: {
                    policy: 'partition', split: 'strips',
                    region: 'op.area', max_n: 3, bid_window_s: 0.05,
                },
                end: { type: 'land' },
            },
        },
    },
};

jest.mock('../../plan/js_operation.js', () => ({
    js_operation: { m_operation: C_OP },
}));

const OH = fn_opHash(C_OP);

function fn_env(p_n, p_p, p_over) {
    return {
        v: 1, op: 'test_op', oh: OH, run: 'run-1',
        id: 'e-' + Math.floor(Math.random() * 1e9),
        src: 'u1', seq: 1, t: 1000, age: 0, ttl: 60,
        n: p_n, p: p_p,
        ...p_over,
    };
}

function fn_note(env) {
    js_allocCoord.fn_noteEvent({ entry: env, senderID: env.src, receivedAt: Date.now() });
}

function fn_bid(p_aid, p_party, p_pos, p_over) {
    return fn_env('sys.alloc.bid',
        { aid: p_aid, party: p_party, pos: p_pos, bat: 80, cur_prio: 0, idle: true, t: 1000 },
        { src: p_party, ...p_over });
}

function fn_sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

beforeEach(() => {
    c_sent.length = 0;
    c_dispatched.length = 0;
    for (const k of Object.keys(c_roster)) delete c_roster[k];
    js_allocCoord.m_coordinate = true;
    js_allocCoord.fn_reset();               // drop states between cases
    js_allocCoord.fn_syncOperation(true);   // rebuild the template tables
});

test('three bidders -> one prec:2 assign with three sectors after the window', async () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_bid(aid, 'u3', [30.0, 31.0]));
    fn_note(fn_bid(aid, 'u1', [30.0, 31.02]));
    fn_note(fn_bid(aid, 'u2', [30.02, 31.0]));

    await fn_sleep(120);

    expect(c_sent.length).toBe(1);
    expect(c_sent[0].name).toBe('sys.alloc.assign');
    expect(c_sent[0].target).toBe('_GD_');
    expect(c_sent[0].p.aid).toBe(aid);
    expect(c_sent[0].p.prec).toBe(2);
    expect(c_sent[0].p.coord).toBe('GCS1');
    expect(c_sent[0].p.sectors.length).toBe(3);
    const parties = c_sent[0].p.sectors.map((s) => s.party).sort();
    expect(parties).toEqual(['u1', 'u2', 'u3']);
    expect(typeof c_sent[0].p.bidset_hash).toBe('string');

    const rows = js_allocCoord.fn_allocations();
    expect(rows.length).toBe(1);
    expect(rows[0].outcome).toBe('assigned');
    expect(rows[0].bidders).toEqual(['u1', 'u2', 'u3']);
});

test('a bid before its trigger is buffered and joined when the trigger arrives', async () => {
    // compute the aid the trigger will produce, bid "early"
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_bid(aid, 'u1', [30.0, 31.0]));
    expect(js_allocCoord.fn_allocations().length).toBe(0);   // orphan

    fn_note(trigger);                                        // the trigger arrives
    await fn_sleep(120);

    expect(c_sent.length).toBe(1);
    expect(c_sent[0].p.sectors.length).toBe(1);
    expect(c_sent[0].p.sectors[0].party).toBe('u1');
});

test('a vehicle-coordinator assign suppresses the GCS publish', async () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_bid(aid, 'u1', [30.0, 31.0]));
    fn_note(fn_env('sys.alloc.assign',
        { aid, prec: 1, coord: 'u1', bidset: ['u1'], bidset_hash: 'x',
          region: C_OP.area, sectors: [{ index: 0, poly: C_OP.area, party: 'u1', layer: 0, layer_alt: 100 }] },
        { src: 'u1' }));

    await fn_sleep(120);
    expect(c_sent.length).toBe(0);
    const rows = js_allocCoord.fn_allocations();
    expect(rows[0].assign.coord).toBe('u1');
    expect(rows[0].assign.prec).toBe(1);
});

test('coordination off: bids are still tracked but nothing is published', async () => {
    js_allocCoord.fn_setCoordinate(false);
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_bid(aid, 'u1', [30.0, 31.0]));
    fn_note(fn_bid(aid, 'u2', [30.02, 31.0]));

    await fn_sleep(120);
    expect(c_sent.length).toBe(0);
    const rows = js_allocCoord.fn_allocations();
    expect(rows[0].outcome).toBe('bidding');
    expect(rows[0].bidders).toEqual(['u1', 'u2']);
});

test('two claims on one index surface as a conflict', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_env('sys.alloc.claim', { aid, index: 0, party: 'u1', bidset_hash: 'h' }, { src: 'u1' }));
    fn_note(fn_env('sys.alloc.claim', { aid, index: 0, party: 'u2', bidset_hash: 'h' }, { src: 'u2' }));

    const rows = js_allocCoord.fn_allocations();
    expect(rows[0].outcome).toBe('conflict');
    expect(rows[0].conflicts.length).toBe(1);
    expect(rows[0].conflicts[0].parties).toEqual(['u1', 'u2']);
    expect(rows[0].claims[0].party).toBe('u2');   // latest claim stands
});

test('a release clears the claim for that index', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_env('sys.alloc.claim', { aid, index: 0, party: 'u1', bidset_hash: 'h' }, { src: 'u1' }));
    fn_note(fn_env('sys.alloc.release', { aid, index: 0, party: 'u1' }, { src: 'u1' }));

    const rows = js_allocCoord.fn_allocations();
    expect(Object.keys(rows[0].claims).length).toBe(0);
});

test('envelopes of another operation are ignored', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] }, { oh: 'other' });
    fn_note(trigger);
    fn_note(fn_bid('x'.repeat(16), 'u1', [30, 31], { oh: 'other' }));
    expect(js_allocCoord.fn_allocations().length).toBe(0);
});

/* ------------------------------------------------------------- P4B-06 */

function fn_claim(p_aid, p_party, p_index, p_over) {
    return fn_env('sys.alloc.claim',
        { aid: p_aid, index: p_index, party: p_party, bidset_hash: 'h', ...p_over },
        { src: p_party });
}

function fn_progress(p_aid, p_party, p_index, p_done, p_total, p_over) {
    return fn_env('sys.alloc.progress',
        { aid: p_aid, index: p_index, party: p_party, done: p_done, total: p_total, t: 1000, ...p_over },
        { src: p_party });
}

test('P4B-06 progress merges done lanes and reports the % complete', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_claim(aid, 'u1', 0));
    fn_note(fn_progress(aid, 'u1', 0, ['lane0', 'lane1_a'], 4));
    fn_note(fn_progress(aid, 'u1', 0, ['lane2'], 4));

    const sec = js_allocCoord.fn_allocations()[0].sectors[0];
    expect(sec.owner).toBe('u1');
    expect(sec.claimed_by).toBe('u1');
    expect(sec.done_n).toBe(3);            // lane0, lane1 (a-end id), lane2
    expect(sec.total).toBe(4);
    expect(sec.pct).toBe(75);
    expect(sec.complete).toBe(false);
    expect(sec.orphan).toBe(false);
});

test('P4B-06 the final progress message marks the sector complete', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_claim(aid, 'u1', 0));
    fn_note(fn_progress(aid, 'u1', 0, ['lane0', 'lane1'], 2, { complete: true }));

    const sec = js_allocCoord.fn_allocations()[0].sectors[0];
    expect(sec.complete).toBe(true);
    expect(sec.pct).toBe(100);
    expect(sec.orphan).toBe(false);
});

test('P4B-06 a voluntary release keeps done lanes and orphans the sector', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_claim(aid, 'u1', 0));
    fn_note(fn_progress(aid, 'u1', 0, ['lane0'], 4));
    fn_note(fn_env('sys.alloc.release',
        { aid, index: 0, party: 'u1', done: ['lane0', 'lane1'], reason: 'mission_end' },
        { src: 'u1' }));

    const sec = js_allocCoord.fn_allocations()[0].sectors[0];
    expect(sec.released.party).toBe('u1');
    expect(sec.done_n).toBe(2);
    expect(sec.claimed_by).toBe(null);
    expect(sec.orphan).toBe(true);
    expect(sec.orphan_reason).toBe('released');
});

test('P4B-06 a takeover claim after release is not a conflict and merges skip lanes', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_claim(aid, 'u1', 0));
    fn_note(fn_env('sys.alloc.release',
        { aid, index: 0, party: 'u1', done: ['lane0'], reason: 'mission_end' },
        { src: 'u1' }));
    fn_note(fn_claim(aid, 'u2', 0, { part: 'remaining', skip: ['lane0', 'lane1'] }));

    const row = js_allocCoord.fn_allocations()[0];
    expect(row.conflicts.length).toBe(0);               // takeover, not a conflict
    const sec = row.sectors[0];
    expect(sec.takeover).toEqual({ from: 'u1', by: 'u2' });
    expect(sec.claimed_by).toBe('u2');
    expect(sec.done_n).toBe(2);                          // skip lanes merged
    expect(sec.orphan).toBe(false);
});

test('P4B-06 a roster-lost owner orphans the sector; the next claim takes over', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_claim(aid, 'u1', 0));
    fn_note(fn_progress(aid, 'u1', 0, ['lane0'], 3));
    c_roster['u1'] = { state: 'lost' };

    let sec = js_allocCoord.fn_allocations()[0].sectors[0];
    expect(sec.orphan).toBe(true);
    expect(sec.orphan_reason).toBe('lost');

    // the takeover claim over the lost owner is no conflict
    fn_note(fn_claim(aid, 'u2', 0, { part: 'remaining', skip: ['lane0'] }));
    const row = js_allocCoord.fn_allocations()[0];
    sec = row.sectors[0];
    expect(row.conflicts.length).toBe(0);
    expect(sec.takeover).toEqual({ from: 'u1', by: 'u2' });
    expect(sec.orphan).toBe(false);
});

test('P4B-06 an alive owner again clears the orphan flag', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_claim(aid, 'u1', 0));
    c_roster['u1'] = { state: 'lost' };
    expect(js_allocCoord.fn_allocations()[0].sectors[0].orphan).toBe(true);

    c_roster['u1'] = { state: 'alive' };
    expect(js_allocCoord.fn_allocations()[0].sectors[0].orphan).toBe(false);
});

test('P4B-06 a completed sector is never orphan even when the owner is lost', () => {
    const trigger = fn_env('found', { pos: [30.01, 31.01] });
    fn_note(trigger);
    const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
    fn_note(fn_claim(aid, 'u1', 0));
    fn_note(fn_progress(aid, 'u1', 0, ['lane0'], 1, { complete: true }));
    c_roster['u1'] = { state: 'lost' };

    expect(js_allocCoord.fn_allocations()[0].sectors[0].orphan).toBe(false);
});

/**
 * DE-0183 — a runless envelope must derive the same aid the C++ twin
 * derives for an empty run (sha256("|mid|mid|eid")[:16]), not hash the
 * text "undefined".
 */
test('a runless envelope derives the C++ empty-run aid', () => {
    const c_expected = require('../../core/mission/sha256').fn_sha256Hex('|m1|m1|0').slice(0, 16);
    js_allocCoord.m_allocs = {};   // earlier suites fill the states map to the cap
    js_allocCoord.fn_begin({ mid: 'm1', spec: {}, gen: null }, { run: undefined });
    expect(js_allocCoord.m_allocs[c_expected]).toBeDefined();
    expect(js_allocCoord.m_allocs[c_expected].aid).toBe(c_expected);
    delete js_allocCoord.m_allocs[c_expected];
});

/**
 * DE-0003 — allocate.region/clip accept an inline [[lat,lng],...]
 * polygon: constant geometry evaluated once, the same result the
 * 'op.area' literal resolves to.
 */
test('an inline polygon region produces the same assign as op.area', async () => {
    const alloc = C_OP.missions.scout.sweep.allocate;
    const keep = alloc.region;
    alloc.region = [[30, 31], [30, 31.02], [30.02, 31.02], [30.02, 31]];
    alloc.clip = [[30, 31], [30, 31.05], [30.05, 31.05], [30.05, 31]];
    js_allocCoord.fn_syncOperation(true);
    const oh = { oh: fn_opHash(C_OP) };
    try {
        const trigger = fn_env('found', { pos: [30.01, 31.01] }, oh);
        fn_note(trigger);
        const aid = js_allocCoord.fn_aid(trigger.run, 'sweep', trigger.id);
        fn_note(fn_bid(aid, 'u1', [30.0, 31.0], oh));
        fn_note(fn_bid(aid, 'u2', [30.02, 31.0], oh));

        await fn_sleep(120);

        expect(c_sent.length).toBe(1);
        expect(c_sent[0].name).toBe('sys.alloc.assign');
        expect(c_sent[0].p.sectors.length).toBe(2);
    } finally {
        alloc.region = keep;
        delete alloc.clip;
        js_allocCoord.fn_syncOperation(true);
    }
});

test('a non-polygon inline region reports the same region error as a bad expression', () => {
    const r = js_allocCoord.fn_evalPoly([[1], [2], [3]], {});
    expect(r.ok).toBe(false);
    expect(r.error).toBe('alloc: region is not a polygon');
});
