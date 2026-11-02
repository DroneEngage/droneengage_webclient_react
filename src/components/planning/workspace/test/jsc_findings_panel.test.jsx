/**
 * MP-0372 — a finding click reaches the workspace, which selects it in the
 * store; the panel no longer touches the classic plan manager.
 */
/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssFindingsPanel } from '../jsc_findings_panel.jsx';

window.IS_REACT_ACT_ENVIRONMENT = true;

const mockFinding = {
    id: 'X-1', sev: 'error', msg: 'bad step', where: { role: 'solo', mission: 'm1', step: 's1' },
};
jest.mock('../../../../js/plan/js_operation.js', () => ({ js_operation: { m_operation: {} } }));
jest.mock('../../../../js/plan/js_opVerify.js', () => ({
    js_opVerify: {
        fn_verifyNow: () => {}, fn_findings: () => [mockFinding], fn_countBy: () => 1,
        fn_pendingWarnings: () => [], fn_dynRunning: () => false, fn_isAcked: () => false,
    },
}));

test('clicking a finding hands it to the workspace', () => {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const c_onFinding = jest.fn();
    const root = createRoot(view);
    act(() => { root.render(<ClssFindingsPanel p_onFinding={c_onFinding} />); });
    const c_el = view.querySelector('[data-role="finding-link"]');
    act(() => { c_el.click(); });
    expect(c_onFinding).toHaveBeenCalledWith(mockFinding);
    act(() => root.unmount());
});

test('the panel no longer uses the plan manager or EE_onPlanToggle', () => {
    const fs = require('fs');
    const c_src = fs.readFileSync(require.resolve('../jsc_findings_panel.jsx'), 'utf8');
    expect(c_src).not.toMatch(/js_mapmission_planmanager/);
    expect(c_src).not.toMatch(/EE_onPlanToggle/);
});
