/**
 * TASK-P2-12 — Supervisor tab render test.
 *
 * Renders <ClssCtrlSupervisor> for a unit in each engine state and asserts
 * the panel's visibility/badge/button gating. A v1 unit (no 1087, or
 * eng!=='v2') renders nothing — the acceptance criterion.
 */
/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import '../../js/i18n.js';
import { CAndruavUnitObject } from '../../js/model/js_andruavUnit.js';
import { ClssCtrlSupervisor } from './jsc_ctrl_supervisor_tab.jsx';
import * as js_session from '../../js/state/session.js';

function makeUnit(sv) {
    const u = new CAndruavUnitObject();
    u.init();
    u.setPartyID('party-sv-test');
    u.m_unitName = 'sv-test';
    u.m_Supervisor = sv;
    return u;
}

const V2 = {
    eng: 'v2', pkg_hash: 'sha256:abc', op: 'survey', role: 'r',
    run: 'run-1234567890', mis: 'wide_search', mst: 'ACTIVE',
    step: 's2', seq: 6, stack: [], wait: null, paged: true,
    reason: null, err: null, t: 1727431200,
};

describe('TASK-P2-12 ClssCtrlSupervisor', () => {
    let container;
    let root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        document.body.removeChild(container);
    });

    function renderWith(sv) {
        const unit = makeUnit(sv);
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
        return container;
    }

    test('v1 unit (no m_Supervisor) renders nothing', () => {
        renderWith(null);
        expect(container.innerHTML).toBe('');
    });

    test('v1 unit (eng="v1") renders nothing', () => {
        renderWith({ eng: 'v1', st: 'RUNNING' });
        expect(container.innerHTML).toBe('');
    });

    test('READY: badge shown, Start enabled, Pause/Resume/Stop disabled', () => {
        renderWith({ ...V2, st: 'READY', mst: 'NONE', mis: null, seq: null, step: null });
        const badge = container.querySelector('.badge');
        expect(badge.textContent).toBe('READY');
        const buttons = [...container.querySelectorAll('button')];
        const byText = (txt) => buttons.find((b) => b.textContent === txt);
        expect(byText('Start').disabled).toBe(false);
        expect(byText('Pause').disabled).toBe(true);
        expect(byText('Resume').disabled).toBe(true);
        expect(byText('Stop').disabled).toBe(true);
    });

    test('RUNNING: Pause enabled, Start/Resume disabled; wait line shown', () => {
        renderWith({ ...V2, st: 'RUNNING',
            wait: { step: 's2', event: 'clear.zone', since: 12 } });
        const buttons = [...container.querySelectorAll('button')];
        const byText = (txt) => buttons.find((b) => b.textContent === txt);
        expect(byText('Pause').disabled).toBe(false);
        expect(byText('Resume').disabled).toBe(true);
        expect(byText('Stop').disabled).toBe(false);
        expect(byText('Start').disabled).toBe(true);
        expect(container.textContent).toContain("waiting for 'clear.zone' since 12s");
        // mission + seq line
        expect(container.textContent).toContain('wide_search');
        expect(container.textContent).toContain('seq 6');
    });

    test('PAUSED: Resume enabled, reason shown', () => {
        renderWith({ ...V2, st: 'PAUSED', reason: 'pilot:loiter' });
        const buttons = [...container.querySelectorAll('button')];
        const byText = (txt) => buttons.find((b) => b.textContent === txt);
        expect(byText('Resume').disabled).toBe(false);
        expect(byText('Stop').disabled).toBe(false);
        expect(byText('Pause').disabled).toBe(true);
        expect(container.textContent).toContain('pilot:loiter');
    });

    test('COMPLETED: Start re-enabled, badge shown', () => {
        renderWith({ ...V2, st: 'COMPLETED' });
        const buttons = [...container.querySelectorAll('button')];
        const byText = (txt) => buttons.find((b) => b.textContent === txt);
        expect(byText('Start').disabled).toBe(false);
        expect(byText('Pause').disabled).toBe(true);
    });

    test('FAULT: badge + error text shown', () => {
        renderWith({ ...V2, st: 'FAULT', err: 'upload timeout' });
        expect(container.querySelector('.badge').textContent).toBe('FAULT');
        expect(container.textContent).toContain('upload timeout');
    });

    test('stack renders suspended missions', () => {
        renderWith({ ...V2, st: 'RUNNING',
            stack: [{ mis: 'outer', seq: 3 }, { mis: 'mid', seq: 9 }] });
        expect(container.textContent).toContain('outer');
        expect(container.textContent).toContain('mid');
        expect(container.textContent).toContain('stack');
    });

    test('Fire button disabled until an event name is typed', () => {
        renderWith({ ...V2, st: 'RUNNING' });
        const buttons = [...container.querySelectorAll('button')];
        const fire = buttons.find((b) => b.textContent === 'Fire');
        expect(fire.disabled).toBe(true);
    });

    test('Clear enabled when idle, disabled during a run', () => {
        renderWith({ ...V2, st: 'READY' });
        let clear = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Clear');
        expect(clear.disabled).toBe(false);
        renderWith({ ...V2, st: 'RUNNING' });
        clear = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Clear');
        expect(clear.disabled).toBe(true);
        renderWith({ ...V2, st: 'PAUSED' });
        clear = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Clear');
        expect(clear.disabled).toBe(true);
    });

    test('missions list on 1087: Activate field is a dropdown; absent -> text input', () => {
        renderWith({ ...V2, st: 'READY', missions: ['wide_search', 'orbit_here'] });
        const select = container.querySelector('select[data-role="activate"]');
        expect(select).not.toBeNull();
        expect([...select.querySelectorAll('option')].map((o) => o.value))
            .toEqual(['', 'wide_search', 'orbit_here']);

        renderWith({ ...V2, st: 'READY', missions: [] });
        expect(container.querySelector('select[data-role="activate"]')).toBeNull();
        expect(container.querySelector('input[type="text"]')).not.toBeNull();
    });

    test('PAUSED with DE-Pilot active: Resume disabled', () => {
        const unit = makeUnit({ ...V2, st: 'PAUSED', reason: 'pilot:depilot' });
        unit.m_de_pilot_enabled = true;
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
        const resume = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Resume');
        expect(resume.disabled).toBe(true);
    });

    test('no run: the mission button is "Start with" and sends start{mission}', () => {
        const unit = makeUnit({ ...V2, st: 'STOPPED', missions: ['main', 'plan_two'] });
        const sent = [];
        const spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade')
            .mockReturnValue({ API_supervisorAction: (u, a, x) => sent.push({ a, x }) });
        const spyConfirm = jest.spyOn(require('../../js/app/js_main.js'), 'fn_do_modal_confirmation')
            .mockImplementation((title, msg, cb) => cb(true));
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
        const sel = container.querySelector('select[data-role="activate"]');
        act(() => { sel.value = 'plan_two'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
        const btn = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Start with');
        expect(btn).toBeDefined();
        act(() => { btn.click(); });
        expect(sent).toContainEqual({ a: 'start', x: { mission: 'plan_two' } });
        spyConfirm.mockRestore();
        spyFacade.mockRestore();
    });
});
