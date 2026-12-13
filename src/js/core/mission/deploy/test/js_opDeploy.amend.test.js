/**
 * MP-0494 — js_opDeploy live amend: a hash-moving edit during a live
 * session classifies through fn_liveAmend (MP-0493). A safe change
 * offers APPLY LIVE — {a:"amend"} goes to EVERY bound unit (D-0226),
 * the commit round carries each unit's own staged merge hash, and the
 * session opHash moves to fn_runOpHash of the edited op with no ABORT.
 * One refusal or one silent unit expires the amend without effect; an
 * unsafe edit keeps the MP-0429 ABORT/UNDO dialog with the reasons.
 *
 * The fake facade records every 1094 send; js_runStore is seeded with
 * the decoded 1087 state fn_amendUnits reads. No browser APIs beyond
 * jsdom storage.
 */
import { js_operation } from '../../../../plan/js_operation.js';
import { js_opDeploy } from '../../../../plan/js_opDeploy.js';
import { js_opStore } from '../../workspace/opStore';
import { js_runStore } from '../../../../fleet/js_runStore.js';
import * as js_session from '../../../../state/session.js';
import { AndruavClientFacade } from '../../../../protocol/server_comm/js_andruav_facade.js';
import { CDeploySession } from '../deploySession';
import { fn_runOpHash } from '../../runOpHash';
import { js_dialogs } from '../../../../app/dialogService.js';

jest.mock('../../../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
    fn_getAndruavFacade: jest.fn(),
}));
jest.mock('../../../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
    },
}));
jest.mock('../../../../protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: {
        fn_do_canControl: jest.fn(),
        m_username: 'tester',
    },
}));
jest.mock('../../../../fleet/js_gcsJournal.js', () => ({
    js_gcsJournal: { fn_noteOperator: jest.fn() },
}));

const T = { id: 't', nav: 'takeoff', alt: 30 };
const W = { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] };
const R = { id: 'r', nav: 'rtl' };

/** 'main' flies (op.start); 'survey' stays pending — a body edit on it
 *  is the live-safe change the classifier accepts. */
const OP_AMEND = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'amend_plain',
    roles: { solo: { count: 2, vehicle: 'copter' } },
    missions: {
        solo: {
            main: { trigger: 'op.start', end: 'rtl', steps: [T, W, R] },
            survey: {
                trigger: 'manual', end: 'hold',
                steps: [T, { id: 's', nav: 'wp', pos: [30.2, 31.2, 60] }, R],
            },
        },
    },
};

const RUN = 'run-amend';

/** every 1094 send, in order: {to, a, msg} */
const SENT = [];
/** the dialog queue: each entry is the props of one ask; the test
 *  answers through fn_answerDialog */
const DIALOGS = [];
let UNITS = {};

const fn_unit = (p_party) => ({
    getPartyID: () => p_party,
    m_unitName: `unit-${p_party}`,
    m_IsGCS: false,
    m_IsShutdown: false,
    m_VehicleType: 2,               // Andruav QUAD -> 'copter'
    m_isArmed: true,
    m_Supervisor: {
        st: 'RUNNING', op: 'amend_plain', run: RUN, role: 'solo',
        pkg_hash: `sha256:base-${p_party}`, mis: 'main', mst: 'RUNNING',
        stack: [], sensors: [],
    },
    m_Capabilities: null,
    m_Geo_Tags: {},
    m_Power: {},
});

/** a live, fully-started deploy session over binding {solo:[u1,u2]}. */
function fn_session() {
    return new CDeploySession({
        op: 'amend_plain', opHash: fn_runOpHash(OP_AMEND), run: RUN,
        binding: { solo: ['u1', 'u2'] },
        packages: {
            solo: {
                role: 'solo', vehicleClass: 'copter',
                pkg: 'PKG', hash: 'sha256:pkg',
                missions: [{ id: 'main', isSensor: false, isStart: true }],
                startMission: 'main',
                errors: [], warnings: [], ok: true,
            },
        },
        units: ['u1', 'u2'].map((p) => ({
            party: p, role: 'solo', phase: 'started', armed: true, needsArm: false,
        })),
    });
}

function fn_reply(p_party, p_entry) {
    js_opDeploy.fn_noteReply({ unit: UNITS[p_party], senderID: p_party, entry: p_entry });
}

const fn_sends = (p_a) => SENT.filter((s) => s.a === p_a);

/** answer the oldest open dialog with p_approved (true = yes caption). */
function fn_answerDialog(p_approved) {
    const c_d = DIALOGS.shift();
    expect(c_d).toBeDefined();
    c_d.p_callback(p_approved);
}

/** the safe edit: the pending survey waypoint's altitude moves. */
function fn_editSurvey(p_alt) {
    js_opStore.fn_dispatch({ type: 'updateStep',
        role: 'solo', mission: 'survey', index: 1,
        patch: { pos: [30.2, 31.2, p_alt] } });
}

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    SENT.length = 0;
    DIALOGS.length = 0;
    UNITS = { u1: fn_unit('u1'), u2: fn_unit('u2') };
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_session.fn_getAndruavFacade.mockReturnValue({});
    AndruavClientFacade.API_sendOpControl.mockImplementation((p_party, p_msg) => {
        SENT.push({ to: p_party, a: p_msg?.a, msg: p_msg });
    });
    AndruavClientFacade.API_saveMission.mockImplementation(() => {});
    js_dialogsReset();
    js_runStore.fn_clear();
    js_opDeploy.m_session = null;
    js_opDeploy.m_fleetStart = null;
    js_opDeploy.m_replace = null;
    js_opDeploy.m_amend = null;
    js_opDeploy.m_boundOp = null;
    js_opDeploy.m_compile = null;
    js_opDeploy.m_startAborted = true;
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: OP_AMEND });
    // the run the session is bound to, with each unit's decoded 1087
    for (const p of ['u1', 'u2']) {
        js_runStore.fn_noteRoster({
            unit: UNITS[p], senderID: p,
            entry: { v: 1, src: p, run: RUN, op: 'amend_plain', oh: 'oh1',
                      role: 'solo', st: 'RUNNING', mis: 'main' },
            receivedAt: Date.now(),
        });
        js_runStore.fn_noteStatus(UNITS[p]);
    }
    // the doc PREPARE bound the run to — the classifier's 'bound' side
    js_opDeploy.m_boundOp = JSON.parse(JSON.stringify(OP_AMEND));
    js_opDeploy.m_session = fn_session();
});

// the dialog service is a module singleton — capture its props here
let c_realShow = null;
function js_dialogsReset() {
    if (c_realShow === null) {
        c_realShow = js_dialogs.fn_showConfirmationDialog;
        js_dialogs.fn_showConfirmationDialog = function (p) {
            DIALOGS.push(p);
        };
        js_dialogs.fn_showAlertDialog = function (p) { DIALOGS.push(p); };
    }
    DIALOGS.length = 0;
}

afterEach(() => {
    js_opDeploy.m_session = null;
    js_opDeploy.m_fleetStart = null;
    js_opDeploy.m_replace = null;
    js_opDeploy.m_amend = null;
    js_opDeploy.m_boundOp = null;
    js_runStore.fn_clear();
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
    jest.restoreAllMocks();
});

describe('MP-0494 — a safe edit offers APPLY LIVE', () => {
    test('amend goes to every bound unit; no ABORT; commit moves the opHash', () => {
        fn_editSurvey(120);

        // the APPLY LIVE ask opened — decline-path dialogs stay queued
        expect(DIALOGS.length).toBe(1);
        expect(DIALOGS[0].p_yesCaption).toBe('APPLY LIVE');
        fn_answerDialog(true);

        // {a:"amend"} to EVERY bound unit — own base hash, shared new oh
        const c_amends = fn_sends('amend');
        expect(c_amends.length).toBe(2);
        expect(c_amends.map((s) => s.to).sort()).toEqual(['u1', 'u2']);
        const c_edited = js_opStore.fn_getSnapshot().op;
        const c_newHash = fn_runOpHash(c_edited);
        for (const s of c_amends) {
            expect(s.msg.run).toBe(RUN);
            expect(s.msg.oh).toBe(c_newHash);
            expect(s.msg.base).toBe(`sha256:base-${s.to}`);
            expect(typeof s.msg.pkg).toBe('string');
            expect(s.msg.hash.indexOf('sha256:')).toBe(0);
        }
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
        expect(js_opDeploy.fn_amendState().phase).toBe('amend');

        // every unit answers 'amended' with its own staged merge hash —
        // the commit round carries THAT hash per unit
        fn_reply('u1', { a: 'amended', run: RUN, hash: 'sha256:merged-u1' });
        expect(fn_sends('commit').length).toBe(0);           // u2 pending
        fn_reply('u2', { a: 'amended', run: RUN, hash: 'sha256:merged-u2' });
        const c_commits = fn_sends('commit');
        expect(c_commits.length).toBe(2);
        expect(c_commits.find((s) => s.to === 'u1').msg.hash).toBe('sha256:merged-u1');
        expect(c_commits.find((s) => s.to === 'u2').msg.hash).toBe('sha256:merged-u2');

        // 'committed' from both — the run stays live, opHash moves
        fn_reply('u1', { a: 'committed', run: RUN, hash: 'sha256:merged-u1' });
        fn_reply('u2', { a: 'committed', run: RUN, hash: 'sha256:merged-u2' });
        expect(js_opDeploy.fn_session().fn_data().opHash).toBe(c_newHash);
        expect(js_opDeploy.fn_amendState().phase).toBe('done');
        expect(js_opDeploy.fn_session()).not.toBeNull();
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
    });

    test('declining APPLY LIVE falls to the ABORT/UNDO ask; UNDO keeps the run', () => {
        fn_editSurvey(140);
        expect(DIALOGS.length).toBe(1);
        fn_answerDialog(false);                 // OTHER…
        expect(DIALOGS.length).toBe(1);
        expect(DIALOGS[0].p_yesCaption).toBe('ABORT');
        fn_answerDialog(false);                 // UNDO
        expect(fn_sends('amend').length).toBe(0);
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
        expect(js_opDeploy.m_session).not.toBeNull();
        // the undo restored the doc the run is bound to
        expect(js_opStore.fn_getSnapshot().op.missions.solo.survey.steps[1].pos[2]).toBe(60);
    });
});

describe('MP-0494 — refusal and timeout expire the amend', () => {
    test('one unit refuses: no commit goes out, the reason lands, the run continues', () => {
        fn_editSurvey(160);
        fn_answerDialog(true);
        expect(fn_sends('amend').length).toBe(2);

        fn_reply('u1', { a: 'fail', run: RUN, why: "mission 'main' is active" });
        expect(js_opDeploy.fn_amendState().phase).toBe('failed');
        expect(js_opDeploy.fn_amendState().reason).toContain('is active');
        expect(fn_sends('commit').length).toBe(0);
        // the session fold never saw the fail — u1 is not 'fail'
        expect(js_opDeploy.fn_session().fn_unit('u1')?.phase).toBe('started');
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
        // the operator sees the reason — the alert dialog carried it
        const c_alert = DIALOGS.find((d) => d.p_title === 'Live amend refused');
        expect(c_alert).toBeDefined();
        expect(c_alert.p_message).toContain('is active');
    });

    test('a silent unit expires the amend at the bound: no commit, reason kept', () => {
        fn_editSurvey(180);
        fn_answerDialog(true);
        fn_reply('u1', { a: 'amended', run: RUN, hash: 'sha256:merged-u1' });

        // age past the resend point, then past the ack bound
        js_opDeploy.m_amend.resent = true;
        js_opDeploy.m_amend.sentAt = Date.now() - 11000;
        js_opDeploy.fn_tick();

        expect(js_opDeploy.fn_amendState().phase).toBe('failed');
        expect(js_opDeploy.fn_amendState().reason).toContain('u2');
        expect(fn_sends('commit').length).toBe(0);
        expect(SENT.some((s) => s.a === 'abort')).toBe(false);
    });
});

describe('MP-0494 — an unsafe edit keeps the MP-0429 dialog', () => {
    test('a trigger change refuses: ABORT/UNDO ask carries the reasons', () => {
        js_opStore.fn_dispatch({ type: 'updateMission',
            role: 'solo', id: 'survey',
            changes: { trigger: 'event', event: 'drop.ready' } });

        expect(DIALOGS.length).toBe(1);
        expect(DIALOGS[0].p_yesCaption).toBe('ABORT');
        expect(DIALOGS[0].p_message).toContain('Live amend refused');
        expect(DIALOGS[0].p_message).toContain('mission-trigger');
        expect(fn_sends('amend').length).toBe(0);

        fn_answerDialog(true);
        expect(fn_sends('abort').length).toBe(2);
        expect(js_opDeploy.m_session).toBeNull();
    });
});
