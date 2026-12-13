/**
 * TASK-SG-03 — ClssRunBanner op_hash chip: the running op's hash shows
 * in short form; the 'plan mismatch' chip appears while the workspace
 * holds a different (or no) plan and clears when the loaded op hashes
 * to the running op_hash.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssRunBanner } from '../jsc_run_banner.jsx';
import { js_runStore } from '../../../../js/fleet/js_runStore.js';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { fn_opHash } from '../../../../js/core/mission/packageHash';
import { fn_runOpHash } from '../../../../js/core/mission/runOpHash';

jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_alert: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
}));
// the banner's operator-actions import drags in the WS stack — unused here
jest.mock('../../../../js/fleet/js_operatorActions.js', () => ({
    js_operatorActions: {
        fn_fireEvent: jest.fn(),
        fn_abortRun: jest.fn(),
    },
}));

const OP_BANNER = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'banner_test',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            main: {
                trigger: 'manual', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] }],
            },
        },
    },
};

const m_roots = [];

function fn_seedRun(p_hash, p_op) {
    act(() => {
        js_runStore.fn_clear();
        js_runStore.fn_noteRoster({
            senderID: 'UAV_1',
            entry: { v: 1, src: 'UAV_1', run: 'run-7', op: p_op, oh: p_hash },
            receivedAt: Date.now(),
        });
        js_runStore.fn_flush();
    });
    return js_runStore.fn_run('run-7');
}

function renderBanner(p_run) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssRunBanner p_run={p_run} />); });
    return { view, root };
}

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
        js_operation.fn_clear();
        js_opStore.fn_dispatch({ type: 'reset' });
        js_runStore.fn_clear();
        js_runStore.fn_flush();
    });
    document.body.innerHTML = '';
});

describe('ClssRunBanner — the op_hash chip (SG-03)', () => {
    test('the running hash shows in short form; empty workspace -> mismatch', () => {
        const c_hash = fn_opHash(OP_BANNER);
        const c_run = fn_seedRun(c_hash, 'banner_test');
        const { view } = renderBanner(c_run);
        const chip = view.querySelector('[data-role="run-ophash-short"]');
        expect(chip).not.toBeNull();
        expect(chip.textContent).toBe(c_hash.slice(7, 15));
        expect(chip.getAttribute('title')).toBe(c_hash);
        // nothing loaded -> the plan differs
        expect(view.querySelector('[data-role="run-ophash-mismatch"]')).not.toBeNull();
    });

    test('the loaded op matching the run hash clears the mismatch chip', () => {
        const c_hash = fn_opHash(OP_BANNER);
        const c_run = fn_seedRun(c_hash, 'banner_test');
        const { view, root } = renderBanner(c_run);
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BANNER), 't.deop'); });
        act(() => { root.render(<ClssRunBanner p_run={c_run} />); });
        expect(view.querySelector('[data-role="run-ophash-mismatch"]')).toBeNull();
    });

    test('a different op loaded keeps the mismatch chip', () => {
        const c_hash = fn_opHash(OP_BANNER);
        const c_run = fn_seedRun(c_hash, 'banner_test');
        const { view, root } = renderBanner(c_run);
        const c_other = { ...OP_BANNER, op: 'other_op' };
        act(() => { js_operation.fn_loadFromText(JSON.stringify(c_other), 't.deop'); });
        act(() => { root.render(<ClssRunBanner p_run={c_run} />); });
        expect(view.querySelector('[data-role="run-ophash-mismatch"]')).not.toBeNull();
    });
});

const OP_PLACES = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'banner_places',
    places: { pad: { type: 'point', hint: 'home', pos: [30.0444, 31.2357, 30] } },
    inputs: { strobe: { kind: 'gpio.output', role: 'solo', why: 'strobe pin', default: 'strobe_light' } },
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            main: {
                trigger: 'manual', end: 'hold',
                steps: [{ id: 'w', nav: 'wp', pos: '@pad' }],
            },
            warn: {
                trigger: 'manual', end: 'hold',
                steps: [{ id: 'f', do: 'gpio.write', with: { pin: '$input.strobe', value: 1 } }],
            },
        },
    },
};

describe('ClssRunBanner — an op with places and inputs (MP-0437 D10)', () => {
    test('the run hash equals the package op_hash -> no false mismatch chip', () => {
        const c_hash = fn_runOpHash(OP_PLACES);
        // the authored-doc hash is a different identity for this op
        expect(fn_opHash(OP_PLACES)).not.toBe(c_hash);
        const c_run = fn_seedRun(c_hash, 'banner_places');
        const { view, root } = renderBanner(c_run);
        let c_lr = null; act(() => { c_lr = js_operation.fn_loadFromText(JSON.stringify(OP_PLACES), 't.deop'); });
        expect(c_lr.ok).toBe(true);
        act(() => { root.render(<ClssRunBanner p_run={c_run} />); });
        expect(view.querySelector('[data-role="run-ophash-short"]')).not.toBeNull();
        expect(view.querySelector('[data-role="run-ophash-mismatch"]')).toBeNull();
    });
});

describe('ClssRunBanner — the live-amend badge (MP-0494)', () => {
    test('no amend record -> no badge; a record -> phase + reason surface', () => {
        const c_run = fn_seedRun('sha256:run', 'banner_test');
        const { view, root } = renderBanner(c_run);
        expect(view.querySelector('[data-role="run-amend"]')).toBeNull();

        const c_spy = jest.spyOn(js_opDeploy, 'fn_amendState');
        try {
            act(() => {
                c_spy.mockReturnValue({ phase: 'amend', reason: null });
                root.render(<ClssRunBanner p_run={c_run} />);
            });
            let c_badge = view.querySelector('[data-role="run-amend"]');
            expect(c_badge).not.toBeNull();
            expect(c_badge.getAttribute('data-phase')).toBe('amend');

            act(() => {
                c_spy.mockReturnValue({ phase: 'failed', reason: 'u2: mission active' });
                root.render(<ClssRunBanner p_run={c_run} />);
            });
            c_badge = view.querySelector('[data-role="run-amend"]');
            expect(c_badge.getAttribute('data-phase')).toBe('failed');
            expect(c_badge.getAttribute('title')).toContain('u2');

            act(() => {
                c_spy.mockReturnValue({ phase: 'done', reason: null });
                root.render(<ClssRunBanner p_run={c_run} />);
            });
            c_badge = view.querySelector('[data-role="run-amend"]');
            expect(c_badge.getAttribute('data-phase')).toBe('done');
        } finally {
            c_spy.mockRestore();
        }
    });
});
