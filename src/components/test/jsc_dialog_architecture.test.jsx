globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ClssDialogBase from '../dialogs/jsc_dialog_base.jsx';
import { ClssRunEventLogDialog } from '../planning/workspace/jsc_run_eventlog.jsx';
import { ClssConfigGeneratorDialog } from '../jsc_config_generator.jsx';
import ClssGamePadControl from '../gamepad/jsc_gamepadControl.jsx';
import ClssServoDialog from '../dialogs/jsc_servoDialogControl.jsx';
import { ClssViewLinkGimbalDialog } from '../dialogs/jsc_viewLinkGimbalControl.jsx';
import ClssUnitParametersDialog from '../dialogs/jsc_unitParametersList.jsx';

jest.mock('jquery-ui-dist/jquery-ui.min.js', () => ({}));
jest.mock('../../js/app/js_main.js', () => ({
    fn_gotoUnit_byPartyID: jest.fn(),
    fn_do_modal_alert: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
    fn_helpPage: jest.fn(),
}));
jest.mock('../../js/hooks/EventBridge.jsx', () => ({
    __esModule: true,
    default: () => null,
    EventBridge: () => null,
}));

describe('floating dialog architecture', () => {
    test('floating dialog classes inherit ClssDialogBase directly', () => {
        expect(Object.getPrototypeOf(ClssRunEventLogDialog)).toBe(ClssDialogBase);
        expect(Object.getPrototypeOf(ClssConfigGeneratorDialog)).toBe(ClssDialogBase);
        expect(Object.getPrototypeOf(ClssGamePadControl)).toBe(ClssDialogBase);
        expect(Object.getPrototypeOf(ClssServoDialog)).toBe(ClssDialogBase);
        expect(Object.getPrototypeOf(ClssViewLinkGimbalDialog)).toBe(ClssDialogBase);
        expect(Object.getPrototypeOf(ClssUnitParametersDialog)).toBe(ClssDialogBase);
    });

    test('dialog class names end in Dialog', () => {
        expect(ClssServoDialog.name.endsWith('Dialog')).toBe(true);
        expect(ClssViewLinkGimbalDialog.name.endsWith('Dialog')).toBe(true);
        expect(ClssUnitParametersDialog.name.endsWith('Dialog')).toBe(true);
    });

    test('ViewLink gimbal preserves the base dialog state', () => {
        const dialog = new ClssViewLinkGimbalDialog({});
        expect(dialog.state.isMinimized).toBe(false);
        expect(dialog.state.opaque_clicked).toBe(false);
        expect(dialog.state.m_update).toBe(0);
    });


    test('config generator renders the standard dialog chrome', () => {
        const view = document.createElement('div');
        document.body.appendChild(view);
        const root = createRoot(view);
        act(() => {
            root.render(<ClssConfigGeneratorDialog t={(key, fallback) => fallback || key} />);
        });
        const panel = view.querySelector('.card.css_ontop');
        expect(panel).not.toBeNull();
        expect(panel.style.opacity).toBe('0.4');
        const header = panel.querySelector('.card-header.js-draggable-handle');
        expect(header).not.toBeNull();
        expect(header.querySelectorAll('button').length).toBeGreaterThanOrEqual(3);
        act(() => { root.unmount(); });
        view.remove();
    });

    test('unit parameters positioning does not use a centering transform', () => {
        const dialog = new ClssUnitParametersDialog({});
        dialog.modalRef.current = document.createElement('div');
        dialog.fn_initDialog();
        expect(dialog.modalRef.current.style.transform).toBe('');
        expect(dialog.modalRef.current.style.position).toBe('absolute');
        expect(dialog.modalRef.current.style.top).toBe('15%');
        expect(dialog.modalRef.current.style.left).toBe('20%');
    });
});
