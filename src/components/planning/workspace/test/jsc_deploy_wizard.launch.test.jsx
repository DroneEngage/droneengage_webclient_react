/**
 * TASK-P4F-06 — the deploy wizard's launch-authorization cards.
 *
 * Renders the real ClssDeployWizard on a prepared deploy session and
 * pins the spec's card rules: typed-name confirmation, the unit's own
 * auto-launch site switch, the envelope-hash gate, the resend/no-answer
 * text and no launch UI for a role without an envelope.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssDeployWizard } from '../jsc_deploy_wizard.jsx';
import { js_opDeploy } from '../../../../js/plan/js_opDeploy.js';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { CDeploySession } from '../../../../js/core/mission/deploy/deploySession';
import * as js_session from '../../../../js/state/session.js';
import { AndruavClientFacade } from '../../../../js/protocol/server_comm/js_andruav_facade.js';

jest.mock('../../../../js/state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavWS: jest.fn(),
}));
jest.mock('../../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
        API_supervisorAction: jest.fn(),   // AN-0229 supervisor probe
    },
}));
// js_main drags in the ws singleton; confirmations are not under test
jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: (t, m, cb) => { if (typeof cb === 'function') cb(true); },
}));
// the leaflet envelope overlay needs no map in jsdom
jest.mock('../../../../js/plan/js_launchEnvelopeView.js', () => ({}));

const RUN = 'run-wiz-launch';
const ENVELOPE_HASH = 'sha256:env_wiz';
const PKG = JSON.stringify({
    schema: 'de.package/2.3',
    launch: {
        envelope: {
            sources: ['gcs'], missions: ['scan'],
            area: [[30.0, 31.0], [30.01, 31.0], [30.01, 31.01]],
            max_alt_m: 120, max_range_m: 500, max_flight_s: 600,
            min_bat: 60, valid_for_s: 7200, max_launches: 1, speed_mps: 5,
        },
        envelope_hash: ENVELOPE_HASH,
    },
});

const OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 'wiz_launch',
    roles: { scout: { count: 1, vehicle: 'copter', start: 'ground', auto_launch: true } },
    missions: { scout: { scan: { trigger: 'op.start', end: 'rtl', steps: [
        { id: 't', nav: 'takeoff', alt: 30 }, { id: 'r', nav: 'rtl' }] } } },
};

const fn_unit = (p_party) => ({
    getPartyID: () => p_party,
    m_unitName: p_party,
    m_IsGCS: false, m_IsShutdown: false,
    m_VehicleType: 2,
    m_isArmed: true,
    m_Supervisor: null, m_Capabilities: null,
    m_Geo_Tags: {}, m_Power: {},
});
const UNITS = { u1: fn_unit('u1') };

function fn_session(p_unitExtra) {
    return new CDeploySession({
        op: 'wiz_launch', opHash: 'oh_wiz', run: RUN,
        binding: { scout: ['u1'] },
        packages: {
            scout: { pkg: PKG, hash: 'sha256:pkg_wiz', vehicleClass: 'copter', missions: [] },
        },
        units: [{
            party: 'u1', role: 'scout', phase: 'ready',
            armed: true, needsArm: false,
            siteAutoLaunch: true, launchEnvelopeHash: ENVELOPE_HASH,
            ...(p_unitExtra ?? {}),
        }],
    });
}

const m_roots = [];
function fn_render() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssDeployWizard />); });
    return view;
}

/** React-controlled input: set through the prototype setter + input event. */
function fn_type(p_input, p_text) {
    const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value').set;
    act(() => {
        setter.call(p_input, p_text);
        p_input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p] ?? null,
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_session.fn_getAndruavWS.mockReturnValue({ partyID: 'gcs_test' });
    js_operation.m_operation = OP;
    js_opStore.fn_dispatch({ type: 'load', op: OP });
    js_opDeploy.m_session = fn_session();
    js_opDeploy.fn_setDeploy({ step: 'start', binding: { scout: ['u1'] },
        run: RUN, opHash: 'oh_wiz', tStart: 0 });
});

afterEach(() => {
    act(() => { while (m_roots.length > 0) m_roots.pop().unmount(); });
    document.body.innerHTML = '';
    js_opDeploy.fn_grantClearAll();
    js_opDeploy.m_session = null;
    js_operation.m_operation = null;
    js_opStore.fn_dispatch({ type: 'load', op: null });
    AndruavClientFacade.API_sendOpControl.mockClear();
});

describe('P4F-06 deploy wizard — launch cards', () => {
    test('a launch-capable unit gets a card; authorize is typed-gated', () => {
        const view = fn_render();
        const card = view.querySelector('[data-role="launch-card"][data-party="u1"]');
        expect(card).not.toBeNull();
        // the plain-language envelope summary rendered
        expect(card.querySelector('[data-role="launch-summary"]').textContent)
            .toContain('max altitude 120 m');
        const auth = card.querySelector('[data-role="launch-authorize"]');
        expect(auth.disabled).toBe(true);
        fn_type(card.querySelector('[data-role="launch-confirm"]'), 'u1');
        expect(auth.disabled).toBe(false);
        act(() => { auth.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(AndruavClientFacade.API_sendOpControl).toHaveBeenCalled();
        expect(AndruavClientFacade.API_sendOpControl.mock.calls[0][1].a).toBe('authorize');
    });

    test('the site switch off blocks authorize even when typed', () => {
        js_opDeploy.m_session.fn_unit('u1').siteAutoLaunch = false;
        const view = fn_render();
        const card = view.querySelector('[data-role="launch-card"]');
        expect(card.querySelector('[data-role="launch-site-off"]')).not.toBeNull();
        fn_type(card.querySelector('[data-role="launch-confirm"]'), 'u1');
        expect(card.querySelector('[data-role="launch-authorize"]').disabled).toBe(true);
    });

    test('an envelope-hash mismatch blocks authorize and says re-PREPARE', () => {
        js_opDeploy.m_session.fn_unit('u1').launchEnvelopeHash = 'sha256:other';
        const view = fn_render();
        const card = view.querySelector('[data-role="launch-card"]');
        expect(card.querySelector('[data-role="launch-hash-mismatch"]')).not.toBeNull();
        fn_type(card.querySelector('[data-role="launch-confirm"]'), 'u1');
        expect(card.querySelector('[data-role="launch-authorize"]').disabled).toBe(true);
    });

    test('a role without a launch envelope renders no card at all', () => {
        js_opDeploy.m_session = new CDeploySession({
            op: 'wiz_launch', opHash: 'oh_wiz', run: RUN,
            binding: { scout: ['u1'] },
            packages: { scout: { pkg: JSON.stringify({ schema: 'de.package/2.3' }),
                hash: 'sha256:plain', vehicleClass: 'copter', missions: [] } },
            units: [{ party: 'u1', role: 'scout', phase: 'ready', armed: true, needsArm: false }],
        });
        const view = fn_render();
        expect(view.querySelector('[data-role="launch-cards"]')).toBeNull();
        // and nothing launch-shaped goes on the wire for it
        expect(js_opDeploy.fn_launchUnits()).toEqual([]);
    });

    test('a grant reply lands the valid badge on the card', () => {
        const view = fn_render();
        act(() => {
            js_opDeploy.fn_noteReply({ senderID: 'u1',
                entry: { a: 'grant', run: RUN, grant: 'g1', st: 'valid',
                         left_s: 7000, uses_left: 1 } });
        });
        const badge = view.querySelector('[data-role="launch-state"]');
        expect(badge).not.toBeNull();
        expect(badge.textContent).toContain('valid');
        // a live grant keeps Authorize off regardless of typing
        const card = view.querySelector('[data-role="launch-card"]');
        fn_type(card.querySelector('[data-role="launch-confirm"]'), 'u1');
        expect(card.querySelector('[data-role="launch-authorize"]').disabled).toBe(true);
        // revoke is offered while the grant is valid
        expect(card.querySelector('[data-role="launch-revoke"]')).not.toBeNull();
    });

    test('no-answer text appears after the third resend', () => {
        jest.useFakeTimers();
        try {
            const view = fn_render();
            const card = view.querySelector('[data-role="launch-card"]');
            fn_type(card.querySelector('[data-role="launch-confirm"]'), 'u1');
            act(() => {
                card.querySelector('[data-role="launch-authorize"]')
                    .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            });
            expect(view.querySelector('[data-role="launch-sending"]')).not.toBeNull();
            act(() => { jest.advanceTimersByTime(9000); });
            expect(view.querySelector('[data-role="launch-no-answer"]')).not.toBeNull();
        } finally {
            jest.useRealTimers();
        }
    });
});
