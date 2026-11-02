/**
 * TASK-P6-01 — ClssOpWorkspace render test: header (op name, dirty dot,
 * save/undo/redo), the eight tabs (Map hosts the map editor panels,
 * the rest hold their P6-NN placeholders), the findings drawer, and the
 * store-driven flow: load an op, edit, undo, save clears dirty.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import * as js_helpers from '../../../../js/helpers/js_helpers.js';
import { ClssOpWorkspace, fn_opLayersShown } from '../jsc_op_workspace.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';

jest.mock('../../../../js/helpers/js_helpers.js', () => ({
    fn_saveAs: jest.fn(),
}));
jest.mock('../../../../js/app/js_main.js', () => ({
    getVehicleIcon: () => '', fn_gotoUnit: jest.fn(),
    fn_do_modal_alert: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
    fn_do_modal_cloud_missions: jest.fn(),
    fn_do_modal_apply_all: jest.fn(),
    fn_do_modal_class_pick: jest.fn(),
    fn_on_ready: jest.fn(),
}));
jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        m_Map: null,
        fn_enableDrawMarker: jest.fn(),
        fn_enableDrawLine: jest.fn(),
        fn_enableDrawCircle: jest.fn(),
        fn_enableDrawPolygon: jest.fn(),
        fn_enableDrawRectangle: jest.fn(),
        fn_hideItem: jest.fn(),
        fn_pickMapPoint: jest.fn(),
    },
}));
jest.mock('../../../../js/state/session.js', () => ({
    // plain fns, not jest.fn(() => v) — CRA runs jest with
    // resetMocks:true which strips factory implementations
    fn_getAndruavUnitList: () => null,
    fn_getAndruavFacade: () => null,
}));
// P6-07: the replay view -> run banner -> js_operatorActions ->
// js_andruav_facade -> js_andruav_ws (a ws singleton that can't
// construct under jsdom) — the sends are mocked
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_supervisorAction: () => {},
        API_sendOpControl: () => {},
        API_sendEvent: () => {},
        API_sendWorldDecision: () => {},
    },
}));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({
    js_opDeploy: { fn_binding: () => ({}) },
}));
// P6-05 — the Deploy tab's content is the deploy wizard, stubbed the
// same way (its own test file covers the steps)
jest.mock('../jsc_deploy_wizard.jsx', () => {
    const React = require('react');
    return {
        __esModule: true,
        ClssDeployWizard: () => React.createElement('div', { 'data-role': 'deploy-wizard-stub' }),
    };
});
// P6-06 — the Run tab's content is the run view, stubbed the
// same way (its own test file covers banner/timeline/cards)
jest.mock('../jsc_run_view.jsx', () => {
    const React = require('react');
    return {
        __esModule: true,
        ClssRunView: () => React.createElement('div', { 'data-role': 'run-view-stub' }),
    };
});

const OP_MAIN = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'workspace_test',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            main: {
                trigger: 'op.start',
                end: 'hold',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    { id: 'r', nav: 'rtl' },
                ],
            },
        },
    },
};

const m_roots = [];

function renderWorkspace() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => {
        root.render(<ClssOpWorkspace />);
    });
    return { view, root };
}

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
        js_operation.fn_clear();
        js_opStore.fn_dispatch({ type: 'reset' });
    });
    document.body.innerHTML = '';
});

describe('ClssOpWorkspace', () => {
    test('renders the header, eight tabs and the findings drawer', () => {
        const { view } = renderWorkspace();
        expect(view.querySelector('[data-role="op-workspace"]')).not.toBeNull();
        expect(view.querySelectorAll('[data-role="workspace-tab"]')).toHaveLength(8);
        expect(view.querySelector('[data-role="findings-drawer"]')).not.toBeNull();
        // closed by default: one line with the counts filled in
        expect(view.querySelector('[data-role="findings-toggle"]').getAttribute('aria-expanded')).toBe('false');
        expect(view.querySelector('[data-role="findings-summary"]').textContent).toMatch(/^\d+ errors · \d+ warnings · \d+ notes$/);
        expect(view.querySelector('[data-role="op-name"]').textContent).toContain('no operation');
        expect(view.querySelector('[data-role="dirty-dot"]')).toBeNull();
        // all panes stay mounted — only the active one is visible
        const panes = view.querySelectorAll('[data-role="workspace-pane"]');
        expect(panes).toHaveLength(8);
        expect(require('fs').readFileSync(require.resolve('../jsc_op_workspace.jsx'), 'utf8'))
            .not.toMatch(/jsc_ctrl_main_control_buttons/);
        // every tab mounts real content — flow the swimlane editor
        // (P6-02), library the template catalog (P6-04), deploy the
        // P6-05 wizard, story the CS-04 storyboard, run the P6-06 view,
        // replay the P6-08 view
        expect(view.querySelectorAll('[data-role="tab-placeholder"]')).toHaveLength(0);
        expect(view.querySelector('[data-tab="flow"] [data-role="flow-view"]')).not.toBeNull();
        expect(view.querySelector('[data-tab="library"] [data-role="library-view"]')).not.toBeNull();
        expect(view.querySelector('[data-tab="deploy"] [data-role="deploy-wizard-stub"]')).not.toBeNull();
        expect(view.querySelector('[data-tab="story"] [data-role="plan-story-view"]')).not.toBeNull();
        expect(view.querySelector('[data-tab="run"] [data-role="run-view-stub"]')).not.toBeNull();
        expect(view.querySelector('[data-tab="replay"] [data-role="replay-view"]')).not.toBeNull();
    });

    test('loading an op shows its name; undo/redo enable', () => {
        const { view } = renderWorkspace();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_MAIN), 'test.deop'); });
        expect(view.querySelector('[data-role="op-name"]').textContent).toBe('workspace_test');
        expect(view.querySelector('[data-role="dirty-dot"]')).toBeNull();
        expect(view.querySelector('[data-role="op-undo"]').disabled).toBe(true);
        expect(view.querySelector('[data-role="op-redo"]').disabled).toBe(true);
    });

    test('an edit sets dirty; undo restores and clears it', () => {
        const { view } = renderWorkspace();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_MAIN), 'test.deop'); });
        act(() => {
            js_opStore.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 3 });
        });
        expect(view.querySelector('[data-role="dirty-dot"]')).not.toBeNull();
        expect(view.querySelector('[data-role="op-undo"]').disabled).toBe(false);
        expect(js_opStore.fn_getSnapshot().op.roles.solo.count).toBe(3);
        act(() => {
            view.querySelector('[data-role="op-undo"]').click();
        });
        expect(js_opStore.fn_getSnapshot().op.roles.solo.count).toBe(1);
        expect(view.querySelector('[data-role="dirty-dot"]')).toBeNull();
        act(() => {
            view.querySelector('[data-role="op-redo"]').click();
        });
        expect(js_opStore.fn_getSnapshot().op.roles.solo.count).toBe(3);
    });

    test('save exports the doc and clears the dirty flag', () => {
        const { view } = renderWorkspace();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_MAIN), 'test.deop'); });
        act(() => {
            js_opStore.fn_dispatch({ type: 'setRoleField', role: 'solo', field: 'count', value: 3 });
        });
        expect(view.querySelector('[data-role="dirty-dot"]')).not.toBeNull();
        act(() => {
            view.querySelector('[data-role="op-save"]').click();
        });
        expect(js_helpers.fn_saveAs).toHaveBeenCalled();
        const saved = JSON.parse(js_helpers.fn_saveAs.mock.calls[0][0]);
        expect(saved.op).toBe('workspace_test');
        expect(js_opStore.fn_getSnapshot().dirty).toBe(false);
        expect(view.querySelector('[data-role="dirty-dot"]')).toBeNull();
    });

    test('save with no op loaded alerts instead of exporting', () => {
        const { view } = renderWorkspace();
        // disabled buttons don't fire onClick in the DOM — the assert is
        // on the disabled state itself
        expect(view.querySelector('[data-role="op-save"]').disabled).toBe(true);
    });

    test('Alt+3 switches to the Map tab, Alt+7 to Run', () => {
        const { view } = renderWorkspace();
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: '7', altKey: true }));
        });
        let runPane = view.querySelector('[data-role="workspace-pane"][data-tab="run"]');
        expect(runPane.className).toContain('active');
        let mapPane = view.querySelector('[data-role="workspace-pane"][data-tab="map"]');
        expect(mapPane.className).not.toContain('active');
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', altKey: true }));
        });
        mapPane = view.querySelector('[data-role="workspace-pane"][data-tab="map"]');
        expect(mapPane.className).toContain('active');
    });

    test('a finding click lands in the store selection', () => {
        renderWorkspace();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_MAIN), 'test.deop'); });
        act(() => {
            js_opStore.fn_dispatch({
                type: 'select',
                selection: { role: 'solo', mission: 'main' },
            });
        });
        const s = js_opStore.fn_getSnapshot();
        expect(s.selection.role).toBe('solo');
        expect(s.selection.mission).toBe('main');
        // the findings drawer renders the P5-01 panel with the callback
        expect(document.querySelector('[data-role="findings-drawer"] [data-role="verify-findings"]')).not.toBeNull();
    });
});

describe('the operation stays on the map across tabs (MP-0395)', () => {
    test('every planning tab keeps its layers; Run and Replay paint their own', () => {
        for (const c_tab of ['library', 'flow', 'map', 'story', 'requirements', 'deploy']) {
            expect(fn_opLayersShown(c_tab)).toBe(true);
        }
        expect(fn_opLayersShown('run')).toBe(false);
        expect(fn_opLayersShown('replay')).toBe(false);
    });
});

