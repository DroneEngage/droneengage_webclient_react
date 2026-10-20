/**
 * TASK-CS-05 — ClssRunCollab mount test.
 *
 * The timeline's 'Diagram' toggle mounts the collaboration panel
 * beside the Gantt; with no plan loaded it renders the observed-only
 * view (the notice, '?'-proven deliveries, the received list), an
 * arrow/row click flashes the firing unit's lane, and the replay
 * cursor (p_now + p_onSeek) drives seeks.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssRunTimeline } from '../jsc_run_timeline.jsx';
import { CRunStore } from '../../../../js/core/mission/run/runStore';

// the banner's operator actions reach js_andruav_ws (a singleton that
// can't construct under jsdom) — the sends are mocked
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_supervisorAction: () => {},
        API_sendOpControl: () => {},
        API_sendEvent: () => {},
        API_sendWorldDecision: () => {},
    },
}));
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: () => {},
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
jest.mock('../../../../js/fleet/js_replayCollect.js', () => ({
    js_replayCollect: {
        fn_runGraph: () => null,
        fn_opGraphFor: () => null,
    },
}));
jest.mock('../../../../js/fleet/js_fleetRoster.js', () => ({
    js_fleetRoster: { fn_unitName: (p) => p },
}));

const FS = require('fs');
const PATH = require('path');
const SAR = () => JSON.parse(FS.readFileSync(PATH.join(__dirname,
    '../../../../js/core/mission/test/__golden__',
    'op_sar_forest.op.json'), 'utf8'));

const T0 = 5_000_000;
const RUN = 'run-cs05ui';

const m_roots = [];

function render(p_props) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssRunTimeline {...p_props} />); });
    return { view, root };
}

/** a run: s1 emits drop.ready; s3's gate releases on it. */
function fn_run() {
    const s = new CRunStore();
    s.fn_noteStatus('s1', {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: 'scout', run: RUN,
        mis: 'drop', mst: 'ACTIVE', step: 'w1', seq: 1,
    }, T0, T0);
    s.fn_noteStatus('s3', {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: 'searcher', run: RUN,
        mis: 'serve', mst: 'ACTIVE', step: 'g1', seq: 1,
        wait: { step: 'g1', event: 'drop.ready', since: 0 },
    }, T0 + 100, T0 + 100);
    s.fn_noteEvent({
        senderID: 's1', receivedAt: T0 + 200,
        entry: { v: 1, src: 's1', run: RUN, n: 'drop.ready', id: 'e9', t: T0 + 200 },
    });
    s.fn_noteStatus('s3', {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: 'searcher', run: RUN,
        mis: 'serve', mst: 'ACTIVE', step: 'w', seq: 2,
        rel: { st: 'g1', by: 'drop.ready', id: 'e9', src: 's1', t: T0 + 300 },
    }, T0 + 300, T0 + 300);
    return s.fn_run(RUN);
}

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
    });
    document.body.innerHTML = '';
});

describe('ClssRunCollab mount', () => {
    test('the Diagram toggle mounts the observed-only panel beside the ' +
        'timeline; a delivery row renders newest first', () => {
        const run = fn_run();
        const { view } = render({ p_run: run });
        const toggle = view.querySelector('[data-role="run-tl-diagram"]');
        expect(toggle).not.toBeNull();
        expect(view.querySelector('[data-role="run-collab"]')).toBeNull();
        act(() => { toggle.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        const panel = view.querySelector('[data-role="run-collab"]');
        expect(panel).not.toBeNull();
        // no plan loaded — the observed-only notice shows
        expect(view.querySelector('[data-role="rcb-noplan"]')).not.toBeNull();
        // the delivery row: '?'-free route scout -> searcher
        const row = view.querySelector('[data-role="rcb-row"]');
        expect(row).not.toBeNull();
        expect(row.textContent).toContain('drop.ready');
        // the svg diagram mounted with the message arrow formed
        const arrow = view.querySelector('[data-role="run-collab"] .cb-msg');
        expect(arrow).not.toBeNull();
        expect(['formed', 'forming'])
            .toContain(arrow.getAttribute('data-state'));
        // units-now chips from the 1087 statuses
        expect(view.querySelector('[data-role="rcb-units"]')).not.toBeNull();
        const chips = view.querySelectorAll('[data-role="rcb-unit"]');
        expect(chips.length).toBe(2);
    });

    test('a row click flashes the firing unit\'s lane in live mode', () => {
        const run = fn_run();
        const { view } = render({ p_run: run });
        act(() => {
            view.querySelector('[data-role="run-tl-diagram"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        const row = view.querySelector('[data-role="rcb-row"]');
        act(() => { row.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        // the fired row's unit is s1 — its lane gets the flash class
        const lane = view.querySelector('[data-role="run-tl-row"][data-party="s1"]');
        expect(lane.className).toContain('run-tl-flash');
    });

    test('clicking the selected row again releases the arrow focus', () => {
        const run = fn_run();
        const { view } = render({ p_run: run });
        act(() => {
            view.querySelector('[data-role="run-tl-diagram"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        const row = view.querySelector('[data-role="rcb-row"]');
        act(() => { row.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(row.className).toContain('sel');
        expect(view.querySelector('.cb-msg[data-focus="1"]')).not.toBeNull();
        act(() => { row.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(row.className).not.toContain('sel');
        expect(view.querySelector('.cb-msg[data-focus="1"]')).toBeNull();
        expect(view.querySelector('.cb-msg[data-dim="1"]')).toBeNull();
    });

    test('in replay a row click seeks the cursor (p_onSeek)', () => {
        const run = fn_run();
        const seeks = [];
        const { view } = render({
            p_run: run, p_now: T0 + 400,
            p_onSeek: (t) => seeks.push(t),
        });
        act(() => {
            view.querySelector('[data-role="run-tl-diagram"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        act(() => {
            view.querySelector('[data-role="rcb-row"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(seeks.length).toBe(1);
        // the @fleet send and the response (no recorded latch: the
        // emit instant) both sit at the emit
        expect(seeks[0]).toBe(T0 + 200);
    });

    test('scrubbing the replay cursor backwards removes the arrow', () => {
        const run = fn_run();
        const seeks = [];
        const view = document.createElement('div');
        document.body.appendChild(view);
        const root = createRoot(view);
        m_roots.push(root);
        act(() => {
            root.render(<ClssRunTimeline p_run={run} p_now={T0 + 400}
                p_onSeek={(t) => seeks.push(t)} />);
        });
        act(() => {
            view.querySelector('[data-role="run-tl-diagram"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(view.querySelector('[data-role="run-collab"] .cb-msg'))
            .not.toBeNull();
        // scrub before the delivery — the arrow and row are gone
        act(() => {
            root.render(<ClssRunTimeline p_run={run} p_now={T0 + 100}
                p_onSeek={(t) => seeks.push(t)} />);
        });
        const arrow = view.querySelector('[data-role="run-collab"] .cb-msg');
        expect(arrow === null ||
            arrow.getAttribute('data-state') === 'future').toBe(true);
        expect(view.querySelector('[data-role="rcb-row"]')).toBeNull();
    });

    test('a truncated wire op_hash (16 hex) still binds the workspace ' +
        'plan — the SITL path', () => {
        const { js_opStore } = jest.requireActual(
            '../../../../js/core/mission/workspace/opStore');
        const { fn_opHash } = jest.requireActual(
            '../../../../js/core/mission/packageHash');
        const spy = jest.spyOn(js_opStore, 'fn_getSnapshot')
            .mockReturnValue({ op: SAR() });
        try {
            const hex = fn_opHash(SAR()).slice('sha256:'.length);
            const run = { ...fn_run(), operation_hash: hex.slice(0, 16) };
            const { view } = render({ p_run: run });
            act(() => {
                view.querySelector('[data-role="run-tl-diagram"]')
                    .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            });
            // plan joined — no observed-only notice, plan arrows drawn
            expect(view.querySelector('[data-role="rcb-noplan"]'))
                .toBeNull();
            expect(view.querySelectorAll(
                '[data-role="run-collab"] .cb-msg').length)
                .toBeGreaterThan(10);
        } finally {
            spy.mockRestore();
        }
    });
});
