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
jest.mock('../../../../js/fleet/js_runMapLayer.js', () => ({
    js_runMapLayer: { fn_setActive: jest.fn(), fn_setRun: jest.fn() },
}));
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

const m_roots = [];
afterEach(() => {
    act(() => { while (m_roots.length > 0) m_roots.pop().unmount(); });
    document.body.innerHTML = '';
});

function fn_render() {
    const s = js_runStore.fn_store();
    s.fn_noteStatus('uav_1', {
        eng: 'v2', st: 'RUNNING', op: 'sar', role: 'scout', run: 'r1',
        mis: 'search', mst: 'ACTIVE', step: 'w1', seq: 1,
    }, 1000, 5_000_000);

    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssRunView p_active={true} />); });

    const open = view.querySelector('[data-role="run-log-open"]');
    act(() => { open.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    return view;
}

test('the float mounts inside its fixed container, card carries the drag ref', () => {
    const view = fn_render();
    const c = view.querySelector('.run-eventlog-container');
    const card = view.querySelector('[data-role="run-eventlog-float"]');
    expect(c).not.toBeNull();
    expect(card).not.toBeNull();
    expect(card.parentElement).toBe(c);
    expect(card.classList.contains('react-draggable')).toBe(true);
    // the card header is the drag handle; buttons sit in a flex row
    const header = card.querySelector('.card-header.js-draggable-handle');
    expect(header).not.toBeNull();
    expect(header.classList.contains('d-flex')).toBe(true);
    expect(header.querySelector('[data-role="run-log-close"]')).not.toBeNull();
    expect(header.querySelector('[data-role="run-log-minimize"]')).not.toBeNull();
    expect(header.querySelector('[data-role="run-log-opacity"]')).not.toBeNull();
    expect(header.querySelector('[data-role="run-log-csv"]')).not.toBeNull();
});

test('the dialog-family opacity chrome: fade on open, pin via ○/●', () => {
    const view = fn_render();
    const card = view.querySelector('[data-role="run-eventlog-float"]');
    expect(card.style.opacity).toBe('0.4');
    const opaque = view.querySelector('[data-role="run-log-opacity"]');
    act(() => {
        opaque.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(card.style.opacity).toBe('1');
    // mouseout keeps it pinned opaque
    act(() => {
        card.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(card.style.opacity).toBe('1');
    // unpin → mouseout fades again (separate act so the state lands
    // before the imperative handler reads it)
    act(() => {
        opaque.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    act(() => {
        card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        card.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(card.style.opacity).toBe('0.4');
});

test('header mousedown starts the react-draggable drag', () => {
    const view = fn_render();
    const header = view.querySelector('.js-draggable-handle');
    act(() => {
        header.dispatchEvent(new MouseEvent('mousedown',
            { bubbles: true, clientX: 100, clientY: 100, button: 0 }));
    });
    const card = view.querySelector('[data-role="run-eventlog-float"]');
    expect(card.classList.contains('react-draggable-dragging')).toBe(true);
    act(() => {
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
});

test('mousedown on a header button does NOT drag (cancel)', () => {
    const view = fn_render();
    const close = view.querySelector('[data-role="run-log-close"]');
    act(() => {
        close.dispatchEvent(new MouseEvent('mousedown',
            { bubbles: true, clientX: 100, clientY: 100, button: 0 }));
    });
    const card = view.querySelector('[data-role="run-eventlog-float"]');
    expect(card.classList.contains('react-draggable-dragging')).toBe(false);
});

test('minimize hides the body, close unmounts the float', () => {
    const view = fn_render();
    act(() => {
        view.querySelector('[data-role="run-log-minimize"]')
            .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(view.querySelector('[data-role="run-eventlog-float"]')).not.toBeNull();
    expect(view.querySelector('[data-role="run-eventlog"]')).toBeNull();
    act(() => {
        view.querySelector('[data-role="run-log-minimize"]')
            .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(view.querySelector('[data-role="run-eventlog"]')).not.toBeNull();
    act(() => {
        view.querySelector('[data-role="run-log-close"]')
            .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(view.querySelector('[data-role="run-eventlog-float"]')).toBeNull();
});
