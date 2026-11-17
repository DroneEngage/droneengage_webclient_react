/**
 * DE-0193 — the PREPARE step must surface the fs blocker.
 *
 * A unit with ready.fs.gcs === 0 keeps START blocked while every unit
 * reports READY (allReady). Before the fix the step hid the blocker
 * list behind !allReady and still showed the green banner, so the
 * screen looked clean while START was refused. Now the blocker line
 * shows whenever blockers exist and the green banner is suppressed
 * while a unit carries an fs flag.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssDeployWizard } from '../jsc_deploy_wizard.jsx';

jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
    },
}));
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: (t, m, cb) => { if (typeof cb === 'function') cb(true); },
}));
jest.mock('../../../../js/plan/js_launchEnvelopeView.js', () => ({}));

const m_roots = [];
afterEach(() => {
    while (m_roots.length > 0) act(() => { m_roots.pop().unmount(); });
    document.body.innerHTML = '';
});

const FS_BLOCKER = 'u1: gcs failsafe disabled (FS_GCS_ENABLE=0)';

/** render fn_renderPrepare's JSX with a stub host and a fake session. */
function fn_renderPrepare(session, gates) {
    const stub = {
        fn_renderPackages: () => null,
        fn_renderMatrix: () => null,
    };
    const jsx = ClssDeployWizard.prototype.fn_renderPrepare.call(stub, session, gates);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    m_roots.push(root);
    act(() => { root.render(jsx); });
    return host;
}

describe('DE-0193 — PREPARE fs blocker display', () => {
    it('fs.gcs=0 under allReady: the blocker line shows and the green banner does not', () => {
        const session = { fn_startBlockers: () => [FS_BLOCKER] };
        const host = fn_renderPrepare(session, { allReady: true, fsFlagged: true });
        const blockers = host.querySelector('[data-role="prepare-blockers"]');
        expect(blockers).not.toBeNull();
        expect(blockers.textContent).toContain('FS_GCS_ENABLE');
        expect(host.querySelector('[data-role="prepare-ready"]')).toBeNull();
    });

    it('a clean allReady run keeps the green banner and shows no blockers', () => {
        const session = { fn_startBlockers: () => [] };
        const host = fn_renderPrepare(session, { allReady: true, fsFlagged: false });
        expect(host.querySelector('[data-role="prepare-ready"]')).not.toBeNull();
        expect(host.querySelector('[data-role="prepare-blockers"]')).toBeNull();
    });

    it('a pending unit keeps showing the blocker list as before', () => {
        const session = { fn_startBlockers: () => ['u1: sent'] };
        const host = fn_renderPrepare(session, { allReady: false, fsFlagged: false });
        expect(host.querySelector('[data-role="prepare-blockers"]')).not.toBeNull();
        expect(host.querySelector('[data-role="prepare-ready"]')).toBeNull();
    });
});
