/**
 * MP-0497 — ClssRunCards "Replace unit": the actions-strip picker lists
 * only free same-class supervised units, the go button runs the
 * PREPARE -> rebind -> late-join START flow through js_opDeploy, and the
 * card badges surface the in-flight / done / part-applied rebind state.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssRunCards } from '../jsc_run_cards.jsx';
import { js_runStore } from '../../../../js/fleet/js_runStore.js';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { CDeploySession } from '../../../../js/core/mission/deploy/deploySession';
import * as js_session from '../../../../js/state/session.js';
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';

jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null },
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_supervisorAction: () => {},
        API_sendOpControl: jest.fn(),
        API_sendEvent: () => {},
        API_sendWorldDecision: () => {},
        API_saveMission: () => {},
    },
}));
jest.mock('../../../../js/app/js_main.js', () => ({
    // the confirmation auto-approves so the send path runs
    fn_do_modal_confirmation: (p_t, p_m, p_cb) => { if (p_cb) p_cb(true); },
    getVehicleIcon: () => 'icon.png',
}));
jest.mock('../../../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: { fn_do_canControl: () => true, m_username: 'tester' },
}));
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
    fn_getAndruavFacade: jest.fn(),
}));
jest.mock('../../../../js/fleet/js_gcsJournal.js', () => ({
    js_gcsJournal: { fn_noteOperator: jest.fn() },
}));

const UNITS = {};
const SENT = [];
const RUN = 'run-repl';

const OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'replace_op',
    roles: { scout: { count: 1, vehicle: 'copter' } },
    missions: {
        scout: {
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

/** a fake AndruavUnit: copter by default, supervisor up. */
function fn_unit(p_party, p_over) {
    return {
        getPartyID: () => p_party,
        m_unitName: `unit-${p_party}`,
        m_IsGCS: false,
        m_IsShutdown: false,
        m_VehicleType: 2,
        m_isArmed: true,
        m_Supervisor: { st: 'RUNNING', op: 'replace_op', run: RUN },
        m_Capabilities: null,
        m_Geo_Tags: {},
        m_Power: {},
        ...(p_over ?? {}),
    };
}

/** the live deploy session: scout bound to uav_1+uav_2, all started. */
function fn_session() {
    return new CDeploySession({
        op: 'replace_op', opHash: 'oh1', run: RUN,
        binding: { scout: ['uav_1', 'uav_2'] },
        packages: {
            scout: {
                role: 'scout', vehicleClass: 'copter',
                pkg: 'PKG', hash: 'sha256:pkg',
                missions: [{ id: 'main', isSensor: false, isStart: true }],
                startMission: 'main', errors: [], warnings: [], ok: true,
            },
        },
        units: [
            { party: 'uav_1', role: 'scout', phase: 'started', armed: true, needsArm: false },
            { party: 'uav_2', role: 'scout', phase: 'started', armed: true, needsArm: false },
        ],
    });
}

const m_roots = [];

function renderCards() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    const c_run = js_runStore.fn_run(RUN);
    act(() => { root.render(<ClssRunCards p_run={c_run} />); });
    return { view, root };
}

function fn_feed() {
    const s = js_runStore.fn_store();
    const t0 = 5_000_000;
    for (const p of ['uav_1', 'uav_2', 'uav_3']) {
        s.fn_noteStatus(p, {
            eng: 'v2', st: 'RUNNING', op: 'replace_op', role: 'scout', run: RUN,
            mis: 'main', mst: 'ACTIVE', step: 'w1', seq: 1,
        }, 1000, t0);
        s.fn_noteRoster({
            senderID: p, receivedAt: 1500,
            entry: {
                v: 1, op: 'replace_op', oh: '0123456789abcdef', run: RUN, src: p,
                role: 'scout', st: 'RUNNING', bat: 80,
                pos: [30.0, 31.0, 50], tq: 2, t: t0 + 500,
            },
        }, t0 + 500);
    }
}

function fn_click(p_el) {
    act(() => { p_el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    SENT.length = 0;
    for (const k of Object.keys(UNITS)) delete UNITS[k];
    // uav_1/uav_2 bound + running; uav_3 free copter; uav_4 a plane
    Object.assign(UNITS, {
        uav_1: fn_unit('uav_1'),
        uav_2: fn_unit('uav_2'),
        uav_3: fn_unit('uav_3', { m_Supervisor: { st: 'IDLE' } }),
        uav_4: fn_unit('uav_4', { m_VehicleType: 3 }),
    });
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_session.fn_getAndruavFacade.mockReturnValue({});
    AndruavClientFacade.API_sendOpControl.mockImplementation((p_party, p_msg) => {
        SENT.push({ to: p_party, a: p_msg?.a, msg: p_msg });
    });
    js_operation.m_operation = OP;
    js_opStore.fn_dispatch({ type: 'load', op: OP });
    js_opDeploy.m_session = fn_session();
    js_opDeploy.m_replace = null;
    js_opDeploy.m_fleetStart = null;
    fn_feed();
});

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
    });
    document.body.innerHTML = '';
    js_opDeploy.m_session = null;
    js_opDeploy.m_replace = null;
    js_opDeploy.m_fleetStart = null;
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
    jest.restoreAllMocks();
});

describe('MP-0497 — ClssRunCards replace', () => {
    test('the picker lists free same-class units; go runs PREPARE to the pick', () => {
        const { view } = renderCards();
        const c_card = view.querySelector('[data-role="run-card"][data-party="uav_1"]');
        expect(c_card).not.toBeNull();

        fn_click(c_card.querySelector('[data-role="run-card-actions-toggle"]'));
        const c_pick = c_card.querySelector('[data-role="run-card-replace-pick"]');
        expect(c_pick).not.toBeNull();
        const c_values = Array.from(c_pick.querySelectorAll('option')).map((o) => o.value);
        // uav_3 only: uav_1/uav_2 are bound, uav_4 is a plane
        expect(c_values).toContain('uav_3');
        expect(c_values).not.toContain('uav_1');
        expect(c_values).not.toContain('uav_2');
        expect(c_values).not.toContain('uav_4');

        // React tracks the select's value — set it through the native
        // setter, then fire change so onChange sees the new pick
        const c_set = Object.getOwnPropertyDescriptor(
            window.HTMLSelectElement.prototype, 'value').set;
        act(() => {
            c_set.call(c_pick, 'uav_3');
            c_pick.dispatchEvent(new Event('change', { bubbles: true }));
        });
        fn_click(c_card.querySelector('[data-role="run-card-replace"]'));

        const c_prepare = SENT.filter((s) => s.a === 'prepare');
        expect(c_prepare.length).toBe(1);
        expect(c_prepare[0].to).toBe('uav_3');
        expect(c_prepare[0].msg.run).toBe(RUN);
        expect(c_prepare[0].msg.bind).toEqual({ uav_3: 'scout', uav_2: 'scout' });
        expect(js_opDeploy.fn_replaceState().phase).toBe('prepare');
    });

    test('no picker without a live started session', () => {
        js_opDeploy.m_session = null;
        const { view } = renderCards();
        const c_card = view.querySelector('[data-role="run-card"][data-party="uav_1"]');
        fn_click(c_card.querySelector('[data-role="run-card-actions-toggle"]'));
        expect(c_card.querySelector('[data-role="run-card-replace-pick"]')).toBeNull();
    });

    test('badges: in-flight, done, and the part-applied rebind on the refused unit', () => {
        const { view, root } = renderCards();
        const c_card1 = () => view.querySelector('[data-role="run-card"][data-party="uav_1"]');
        const c_card2 = () => view.querySelector('[data-role="run-card"][data-party="uav_2"]');
        const c_card3 = () => view.querySelector('[data-role="run-card"][data-party="uav_3"]');

        // in-flight: the from card shows "replacing"
        js_opDeploy.m_replace = {
            from: 'uav_1', to: 'uav_3', role: 'scout', run: RUN,
            phase: 'rebind', reason: null, ready: null,
            rebound: [], refused: [], pending: ['uav_2'],
            sentAt: 0, rebindSentAt: 0, startSentAt: 0, resent: false,
        };
        act(() => { root.render(<ClssRunCards p_run={js_runStore.fn_run(RUN)} />); });
        expect(c_card1().querySelector('[data-role="run-card-replacing"]')).not.toBeNull();

        // done + one refused: from/to show "replaced", the to card shows
        // the partial badge, the refused unit shows "kept old binding"
        js_opDeploy.m_replace = {
            from: 'uav_1', to: 'uav_3', role: 'scout', run: RUN,
            phase: 'done', reason: null, ready: null,
            rebound: [], refused: ['uav_2'], pending: [],
            sentAt: 0, rebindSentAt: 0, startSentAt: 0, resent: false,
        };
        act(() => { root.render(<ClssRunCards p_run={js_runStore.fn_run(RUN)} />); });
        expect(c_card1().querySelector('[data-role="run-card-replaced"]')).not.toBeNull();
        expect(c_card3().querySelector('[data-role="run-card-replaced"]')).not.toBeNull();
        expect(c_card3().querySelector('[data-role="run-card-rebind-partial"]')).not.toBeNull();
        expect(c_card2().querySelector('[data-role="run-card-rebind-kept"]')).not.toBeNull();

        // failed: the reason surfaces on the from card
        js_opDeploy.m_replace = {
            from: 'uav_1', to: 'uav_3', role: 'scout', run: RUN,
            phase: 'failed', reason: 'PREPARE: BAD_PACKAGE', ready: null,
            rebound: [], refused: [], pending: [],
            sentAt: 0, rebindSentAt: 0, startSentAt: 0, resent: false,
        };
        act(() => { root.render(<ClssRunCards p_run={js_runStore.fn_run(RUN)} />); });
        const c_failed = c_card1().querySelector('[data-role="run-card-replace-failed"]');
        expect(c_failed).not.toBeNull();
        expect(c_failed.textContent).toContain('BAD_PACKAGE');
    });
});
