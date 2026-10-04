/**
 * TASK-P5-01 — ClssVerifyFindings render test: severity counts, grouped
 * rows, warning acknowledgement checkboxes driving the deploy gate, and
 * re-render on EE_opVerifyUpdated.
 */
jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null, fn_pickMapPoint: jest.fn() },
}));
jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(() => null),
}));

/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssVerifyFindings } from '../jsc_ctrl_verify_findings.jsx';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { js_opVerify } from '../../../../js/plan/js_opVerify.js';

const OP_AMBIGUOUS = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'findings_test',
    roles: { scout: { count: 1, vehicle: 'copter' } },
    events: { 'target.found': {} },
    missions: {
        scout: {
            main: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    { id: 'r', nav: 'rtl' },
                ],
            },
            alpha: {
                trigger: 'target.found', priority: 5, end: 'land',
                steps: [
                    { id: 'w', nav: 'wp', pos: [30.2, 31.2, 50] },
                    { id: 'l', nav: 'land', pos: [30.2, 31.2] },
                ],
            },
            beta: {
                trigger: 'target.found', priority: 5, end: 'land',
                steps: [
                    { id: 'w', nav: 'wp', pos: [30.3, 31.3, 50] },
                    { id: 'l', nav: 'land', pos: [30.3, 31.3] },
                ],
            },
        },
    },
};

function renderPanel() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    act(() => {
        root.render(<ClssVerifyFindings />);
    });
    return { view, root };
}

afterEach(() => {
    document.body.innerHTML = '';
    js_operation.m_operation = null;
    js_opVerify.m_findings = [];
    js_opVerify.m_ack = new Set();
});

describe('ClssVerifyFindings', () => {
    test('renders severity counts and grouped rows', () => {
        js_operation.m_operation = OP_AMBIGUOUS;
        act(() => { js_opVerify.fn_verifyNow(); });
        const { view } = renderPanel();
        // SAF-010 fires once on 'beta'; VER-010 adds the summary info;
        // GEO-000 (P5-04) reports the missing DEM on a flying op
        expect(view.querySelector('[data-role="count-warning"]').textContent).toContain('1');
        expect(view.querySelector('[data-role="count-info"]').textContent).toContain('2');
        const rows = view.querySelectorAll('[data-role="finding-row"]');
        expect(rows.length).toBe(3);
        expect(view.querySelector('[data-rule="SAF-010"]')).not.toBeNull();
        expect(view.querySelector('[data-rule="GEO-000"]')).not.toBeNull();
        expect(view.textContent).toContain('scout › beta');
    });

    test('warning ack checkbox toggles the deploy gate', () => {
        js_operation.m_operation = OP_AMBIGUOUS;
        act(() => { js_opVerify.fn_verifyNow(); });
        expect(js_opVerify.fn_gate().ok).toBe(false);
        const { view } = renderPanel();
        const box = view.querySelector('[data-role="finding-ack"]');
        expect(box).not.toBeNull();
        act(() => {
            box.click();
        });
        expect(js_opVerify.fn_gate().ok).toBe(true);
        expect(js_opVerify.fn_ackKeys()).toEqual(['SAF-010@missions.scout.beta.priority']);
    });

    test('renders nothing without an operation', () => {
        js_operation.m_operation = null;
        const { view } = renderPanel();
        expect(view.querySelector('[data-role="verify-findings"]')).toBeNull();
    });
});
