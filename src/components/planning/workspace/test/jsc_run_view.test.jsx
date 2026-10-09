/**
 * TASK-P6-06 — ClssRunView render test: the Run tab's banner, timeline
 * rows and vehicle cards driven by a fed js_runStore. The store is the
 * pure state-to-view boundary, so the test feeds it directly — the same
 * boundary the P6-08 replay path will drive.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssRunView } from '../jsc_run_view.jsx';
import { js_runStore } from '../../../../js/fleet/js_runStore.js';

jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null },
}));
// the map layer drags in js_allocCoord -> js_andruav_ws (a ws singleton
// that can't construct under jsdom); it is exercised separately
jest.mock('../../../../js/fleet/js_runMapLayer.js', () => ({
    js_runMapLayer: { fn_setActive: jest.fn(), fn_setRun: jest.fn() },
}));
// P6-07: js_operatorActions -> js_andruav_facade -> js_andruav_ws (a ws
// singleton that can't construct under jsdom) — the sends are mocked
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_supervisorAction: () => {},
        API_sendOpControl: () => {},
        API_sendEvent: () => {},
        API_sendWorldDecision: () => {},
    },
}));
// P6-07: the cards/banner's confirmations + the approval queue all
// reach js_main -> js_andruav_ws; the queue itself is stubbed (the
// approval-panel tests live beside the component)
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: () => {},
}));
jest.mock('../../../approvals/jsc_approval_queue.jsx', () => ({
    ClssApprovalQueue: () => null,
}));
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: () => null,
    fn_getAndruavFacade: () => null,
}));
jest.mock('../../../../js/fleet/js_runJournal.js', () => ({
    js_runJournal: {
        fn_request: jest.fn(),
        fn_near: () => [],
        fn_state: () => 'idle',
        fn_marks: () => null,
        fn_subscribe: () => () => {},
        fn_getSnapshot: () => 0,
    },
}));
jest.mock('../../../../js/fleet/js_fleetClock.js', () => ({
    js_fleetClock: {
        fn_nowFleet: () => ({ ms: 5_000_000, tq: 0, err_ms: 0 }),
    },
}));

const RUN = 'run-render';

const m_roots = [];

function renderView() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssRunView p_active={true} />); });
    return { view, root };
}

function fn_feed() {
    const s = js_runStore.fn_store();
    const t0 = 5_000_000;
    s.fn_noteStatus('uav_1', {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: 'scout', run: RUN,
        mis: 'search', mst: 'ACTIVE', step: 'w1', seq: 1,
    }, 1000, t0);
    s.fn_noteStatus('uav_1', {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: 'scout', run: RUN,
        mis: 'search', mst: 'ACTIVE', step: 'w2', seq: 2,
        wait: { step: 'g', event: 'sweep.done', since: 2 },
        sensors: [{ m: 'sweep', step: 'leg 1', st: 'RUNNING', left_s: 90 }],
    }, 1200, t0 + 200);
    s.fn_noteRoster({
        senderID: 'uav_1', receivedAt: 1500,
        entry: {
            v: 1, op: 'sar', oh: '0123456789abcdef', run: RUN, src: 'uav_1',
            role: 'scout', st: 'RUNNING', bat: 72,
            pos: [30.0, 31.0, 50], tq: 2, t: t0 + 500,
        },
    }, t0 + 500);
    s.fn_noteTargets(RUN, [{ tid: 't1', cls: 'fire', st: 'confirmed', pos: [30, 31], unc_m: 10, conf: 0.8 }], 1);
}

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
    });
    document.body.innerHTML = '';
});

describe('ClssRunView', () => {
    test('renders the empty state with no live run', () => {
        const { view } = renderView();
        expect(view.querySelector('[data-role="run-empty"]')).not.toBeNull();
    });

    test('banner, timeline rows and vehicle cards render a fed run', () => {
        fn_feed();
        const { view } = renderView();
        expect(view.querySelector('[data-role="run-banner"]')).not.toBeNull();
        expect(view.querySelector('[data-role="run-alive"]')).not.toBeNull();
        expect(view.querySelector('[data-role="run-targets"]').textContent).toContain('confirmed');
        expect(view.querySelector('[data-role="run-timeline"]')).not.toBeNull();
        expect(view.querySelector('[data-role="run-tl-row"]')).not.toBeNull();
        const card = view.querySelector('[data-role="run-card"]');
        expect(card).not.toBeNull();
        expect(view.querySelector('[data-role="run-card-name"]').textContent).toBe('uav_1');
        // the mission name renders as the show/hide-on-map toggle
        expect(view.querySelector('[data-role="run-card-mission-id"]')).not.toBeNull();
        expect(view.querySelector('[data-role="run-card-wait"]')).not.toBeNull();
        expect(view.querySelector('[data-role="run-card-sensor"]')).not.toBeNull();
        expect(view.querySelector('[data-role="run-card-tq"]').textContent).toContain('2');
    });
});
