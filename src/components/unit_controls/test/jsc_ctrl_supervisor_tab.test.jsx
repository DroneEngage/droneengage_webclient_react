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

import '../../../js/i18n.js';
import { CAndruavUnitObject } from '../../../js/model/js_andruavUnit.js';
import { ClssCtrlSupervisor, SV_JOURNAL_PAGE_GAP_MS } from '../jsc_ctrl_supervisor_tab.jsx';
import * as js_session from '../../../js/state/session.js';
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { js_fleetRoster } from '../../../js/fleet/js_fleetRoster.js';
import { js_worldModel } from '../../../js/fleet/js_worldModel.js';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { js_operation } from '../../../js/plan/js_operation.js';
import { js_missionPlanLayer } from '../../../js/fleet/js_missionPlanLayer.js';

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
        js_missionPlanLayer.fn_reset();   // the drawn-mission set is a shared singleton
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
        // MP-0265: Pause stays pressable while PAUSED so its pushed look
        // is not dimmed; a re-press is refused by de_comm
        expect(byText('Pause').disabled).toBe(false);
        expect(container.textContent).toContain('pilot:loiter');
    });

    // MP-0265: the engaged control shows pushed; Resume releases it
    test('PAUSED (bare pause): Pause pushed, Hold not', () => {
        renderWith({ ...V2, st: 'PAUSED', pause: 'operator', reason: 'operator' });
        const byText = (txt) => [...container.querySelectorAll('button')].find((b) => b.textContent === txt);
        expect(byText('Pause').classList.contains('active')).toBe(true);
        expect(byText('Hold').classList.contains('active')).toBe(false);
        expect(byText('Resume').disabled).toBe(false);
    });

    test('PAUSED + hold:true: Hold pushed, Pause not', () => {
        renderWith({ ...V2, st: 'PAUSED', pause: 'operator', reason: 'operator', hold: true });
        const byText = (txt) => [...container.querySelectorAll('button')].find((b) => b.textContent === txt);
        expect(byText('Hold').classList.contains('active')).toBe(true);
        expect(byText('Pause').classList.contains('active')).toBe(false);
        expect(byText('Resume').disabled).toBe(false);
    });

    // MP-0268: a refused action (1087 aerr) renders in-panel
    test('sv.aerr renders the refusal line', () => {
        renderWith({ ...V2, st: 'RUNNING',
            aerr: { a: 'resume', text: 'resume refused: DE-Pilot is active', by: 'gcs-1', t: 1 } });
        const line = container.querySelector('[data-role="sv-aerr"]');
        expect(line).not.toBeNull();
        expect(line.textContent).toContain('resume');
        expect(line.textContent).toContain('resume refused: DE-Pilot is active');
        renderWith({ ...V2, st: 'RUNNING' });   // cleared -> absent
        expect(container.querySelector('[data-role="sv-aerr"]')).toBeNull();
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

    test('Unload enabled when idle, disabled during a run', () => {
        renderWith({ ...V2, st: 'READY' });
        let clear = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Unload');
        expect(clear.disabled).toBe(false);
        renderWith({ ...V2, st: 'RUNNING' });
        clear = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Unload');
        expect(clear.disabled).toBe(true);
        renderWith({ ...V2, st: 'PAUSED' });
        clear = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Unload');
        expect(clear.disabled).toBe(true);
    });

    // MP-0358 — abort stops the engine only; with no run to stop the FC
    // keeps flying its mission, so the button says so instead of no-op'ing
    test('Abort enabled only while RUNNING/PAUSED; otherwise it explains the FC keeps its mission', () => {
        const byAbort = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Abort');
        for (const st of ['RUNNING', 'PAUSED']) {
            renderWith({ ...V2, st });
            expect(byAbort().disabled).toBe(false);
        }
        for (const st of ['READY', 'COMPLETED', 'FAULT']) {
            renderWith({ ...V2, st });
            expect(byAbort().disabled).toBe(true);
            expect(byAbort().title).toMatch(/FC keeps its mission/);
        }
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

    test('SU-05: a sensor-only run shows the sensor lane and nav lane idle', () => {
        renderWith({ ...V2, st: 'RUNNING', mis: null, mst: null, step: null, seq: null,
            sensors: [
                { m: 'watch', step: 's2', st: 'RUNNING', act: 1 },
                { m: 'watch', step: 's1', st: 'WAIT_REPEAT', left_s: 12 },
            ] });
        // the nav lane reports idle instead of a mission row
        expect(container.querySelector('[data-role="nav-idle"]').textContent).toBe('nav lane idle');
        const lane = container.querySelector('[data-role="sensor-lane"]');
        expect(lane).not.toBeNull();
        expect(lane.textContent).toContain('sensor lane');
        const slots = [...lane.querySelectorAll('[data-role="sensor-slot"]')];
        expect(slots).toHaveLength(2);
        expect(slots[0].querySelector('.badge').textContent).toBe('RUNNING');
        expect(slots[0].textContent).toContain('watch');
        expect(slots[0].textContent).toContain('step s2');
        expect(slots[1].querySelector('.badge').textContent).toBe('WAIT_REPEAT');
        expect(slots[1].textContent).toContain('again in 12s');
    });

    test('SU-05: a nav mission shows its row and no idle line; no sensors -> no lane', () => {
        renderWith({ ...V2, st: 'RUNNING' });
        expect(container.querySelector('[data-role="nav-idle"]')).toBeNull();
        expect(container.querySelector('[data-role="sensor-lane"]')).toBeNull();
        expect(container.textContent).toContain('wide_search');
    });

    test('PAUSED with DE-Pilot active: Resume disabled', () => {
        const unit = makeUnit({ ...V2, st: 'PAUSED', reason: 'pilot:depilot' });
        unit.m_de_pilot_enabled = true;
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
        const resume = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Resume');
        expect(resume.disabled).toBe(true);
    });

    // P4B-11: DE:true + DO:5 is the plan's own mission hold - the paused
    // run still offers Resume (an operator op would disable it)
    test('PAUSED with DE-Pilot mission hold (DO 5): Resume enabled', () => {
        const unit = makeUnit({ ...V2, st: 'PAUSED', reason: 'pause' });
        unit.m_de_pilot_enabled = true;
        unit.m_de_pilot_operation = 5;   // CONST_DEPILOT_OP_MISSION_HOLD
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
        const resume = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Resume');
        expect(resume.disabled).toBe(false);
    });

    test('Map: asks for the plan and draws the reply through the R-WP renderer', () => {
        const unit = makeUnit({ ...V2, st: 'RUNNING', missions: ['wide_search', 'orbit_here'] });
        const sent = [];
        const facade = { API_supervisorAction: (u, a, x) => sent.push({ a, x }) };
        const spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade').mockReturnValue(facade);
        const drawn = [];
        const sub = { __test: true };
        js_eventEmitter.fn_subscribe(js_event.EE_msgFromUnit_WayPoints, sub, (_me, d) => drawn.push(d));
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });

        // pick a mission and press the map toggle
        const mapSel = container.querySelector('select[data-role="map"]');
        act(() => { mapSel.value = 'orbit_here'; mapSel.dispatchEvent(new Event('change', { bubbles: true })); });
        const mapBtn = container.querySelector('button[data-role="map-toggle"]');
        act(() => { mapBtn.click(); });
        expect(sent.find((c) => c.a === 'plan')).toEqual({ a: 'plan', x: { mission: 'orbit_here' } });

        // the 1087 plan reply is converted and drawn
        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_unitSupervisorPlan, { unit, plan: {
                pkg_hash: 'sha256:abc', mission: 'orbit_here', trigger: 'event:person.candidate',
                priority: 20, active: false,
                items: [{ s: 11, c: 18, ft: 3, mv: [2, 0, 30, 0, -35.36, 149.16, 30], k: 'nav.loiter', st: 'orb' },
                        { s: 12, c: 19, ft: 3, mv: [300, 0, 0, 0, -35.36, 149.16, 30], k: 'end.hold', st: 'end' }],
            } });
        });
        expect(drawn).toHaveLength(1);
        expect(drawn[0].unit).toBe(unit);
        expect(drawn[0].wps.map((w) => w.m_Sequence)).toEqual([11]);
        expect(container.textContent).toContain('on map: orbit_here (event:person.candidate)');

        // pressing the toggle again on the shown mission dispatches an
        // empty wps payload (the R-WP renderer deletes the unit's drawn
        // mission) and drops the status line.
        act(() => { mapBtn.click(); });
        expect(drawn).toHaveLength(2);
        expect(drawn[1].unit).toBe(unit);
        expect(drawn[1].wps).toEqual([]);
        expect(container.textContent).not.toContain('on map:');

        js_eventEmitter.fn_unsubscribe(js_event.EE_msgFromUnit_WayPoints, sub);
        spyFacade.mockRestore();
    });

    test('no run: the mission button is "Start with" and sends start{mission}', () => {
        const { fn_do_modal_confirmation } = require('../../../js/app/js_main.js');
        const unit = makeUnit({ ...V2, st: 'STOPPED', missions: ['main', 'plan_two'] });
        const sent = [];
        const spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade')
            .mockReturnValue({ API_supervisorAction: (u, a, x) => sent.push({ a, x }) });
        const spyConfirm = jest.spyOn(require('../../../js/app/js_main.js'), 'fn_do_modal_confirmation')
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
        expect(typeof fn_do_modal_confirmation).toBe('function');
    });

    // P4A-09 — a fleet (2.2) package refuses the plain 1086 start; the
    // tab must route Start/Start-with through js_opDeploy's 1094 cycle
    test('fleet package (sv.bus present): Start-with goes through the 1094 deploy', () => {
        const unit = makeUnit({ ...V2, st: 'STOPPED', role: 'sdr_scout',
            missions: ['sweep', 'listen'], bus: { out: 3, in: 7 } });
        const sent = [];
        const fleetCalls = [];
        const spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade')
            .mockReturnValue({ API_supervisorAction: (u, a, x) => sent.push({ a, x }) });
        const spyConfirm = jest.spyOn(require('../../../js/app/js_main.js'), 'fn_do_modal_confirmation')
            .mockImplementation((title, msg, cb) => cb(true));
        // the planning page: the operation is loaded (MP-0538)
        const spyHasOp = jest.spyOn(js_operation, 'fn_hasOperation').mockReturnValue(true);
        const spyFleet = jest.spyOn(js_opDeploy, 'fn_startFleet')
            .mockImplementation((m) => { fleetCalls.push(m); return { ok: true }; });
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
        const sel = container.querySelector('select[data-role="activate"]');
        act(() => { sel.value = 'sweep'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
        act(() => {
            [...container.querySelectorAll('button')].find((b) => b.textContent === 'Start with').click();
        });
        expect(sent.find((c) => c.a === 'start')).toBeUndefined();
        expect(fleetCalls).toEqual([{ sdr_scout: 'sweep' }]);
        expect(container.querySelector('[data-role="sv-start-err"]')).toBeNull();
        expect(container.querySelector('[data-role="sv-start-home"]')).toBeNull();
        spyHasOp.mockRestore();
        spyFleet.mockRestore();
        spyConfirm.mockRestore();
        spyFacade.mockRestore();
    });

    test('fleet start failure surfaces the deploy errors in the panel', () => {
        const unit = makeUnit({ ...V2, st: 'STOPPED', role: 'r',
            bus: { out: 0, in: 0 } });
        const spyConfirm = jest.spyOn(require('../../../js/app/js_main.js'), 'fn_do_modal_confirmation')
            .mockImplementation((title, msg, cb) => cb(true));
        // the planning page: the operation is loaded (MP-0538)
        const spyHasOp = jest.spyOn(js_operation, 'fn_hasOperation').mockReturnValue(true);
        const spyFleet = jest.spyOn(js_opDeploy, 'fn_startFleet')
            .mockReturnValue({ ok: false, errors: [{ path: 'operation', message: 'no operation loaded' }] });
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
        act(() => {
            [...container.querySelectorAll('button')].find((b) => b.textContent === 'Start').click();
        });
        expect(container.querySelector('[data-role="sv-start-err"]').textContent)
            .toContain('no operation loaded');
        spyHasOp.mockRestore();
        spyFleet.mockRestore();
        spyConfirm.mockRestore();
    });

    describe('MP-0538 home-page view mode', () => {
        const byRole = (r) => container.querySelector(`[data-role="${r}"]`);
        const byText = (txt) => [...container.querySelectorAll('button')].find((b) => b.textContent === txt);
        let spyHasOp;
        afterEach(() => { spyHasOp?.mockRestore(); spyHasOp = undefined; });

        test('fleet package, no operation in the page: Start and Start with are disabled, with a Planning link', () => {
            spyHasOp = jest.spyOn(js_operation, 'fn_hasOperation').mockReturnValue(false);
            const spyFleet = jest.spyOn(js_opDeploy, 'fn_startFleet');
            renderWith({ ...V2, st: 'READY', mst: 'NONE', mis: null, seq: null, step: null,
                missions: ['m1'], bus: { out: 0, in: 0 } });
            expect(byRole('sv-start').disabled).toBe(true);
            const sel = container.querySelector('select[data-role="activate"]');
            act(() => { sel.value = 'm1'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
            expect(byRole('sv-start-with').disabled).toBe(true);
            expect(byRole('sv-start-home').textContent).toContain('Planning page');
            expect(byRole('sv-start-home-link').getAttribute('href')).toBe('/planning');
            act(() => { byRole('sv-start').click(); });
            expect(spyFleet).not.toHaveBeenCalled();
            spyFleet.mockRestore();
        });

        test('fleet package, operation loaded: Start is enabled and no Planning line shows', () => {
            spyHasOp = jest.spyOn(js_operation, 'fn_hasOperation').mockReturnValue(true);
            renderWith({ ...V2, st: 'READY', mst: 'NONE', mis: null, seq: null, step: null,
                bus: { out: 0, in: 0 } });
            expect(byRole('sv-start').disabled).toBe(false);
            expect(byRole('sv-start-home')).toBeNull();
        });

        test('single-unit package keeps its Start on the home page', () => {
            spyHasOp = jest.spyOn(js_operation, 'fn_hasOperation').mockReturnValue(false);
            renderWith({ ...V2, st: 'READY', mst: 'NONE', mis: null, seq: null, step: null });
            expect(byRole('sv-start').disabled).toBe(false);
            expect(byRole('sv-start-home')).toBeNull();
        });

        test('a running fleet run on the home page keeps Pause, Hold, Stop, Abort, Activate and Fire', () => {
            spyHasOp = jest.spyOn(js_operation, 'fn_hasOperation').mockReturnValue(false);
            renderWith({ ...V2, st: 'RUNNING', missions: ['m1', 'm2'], bus: { out: 0, in: 0 } });
            expect(byText('Pause').disabled).toBe(false);
            expect(byText('Hold').disabled).toBe(false);
            expect(byText('Stop').disabled).toBe(false);
            expect(byText('Abort').disabled).toBe(false);
            const sel = container.querySelector('select[data-role="activate"]');
            act(() => { sel.value = 'm2'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
            expect(byRole('sv-start-with').disabled).toBe(false);   // Activate inside the run
            const fire = container.querySelector('input[placeholder="event name"]');
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            act(() => { setter.call(fire, 'go'); fire.dispatchEvent(new Event('input', { bubbles: true })); });
            expect(byText('Fire').disabled).toBe(false);
            expect(byRole('sv-start-home')).toBeNull();
        });
    });

    test('mission map gadget: map toggle / Unload - Unload removes the whole package', () => {
        const { ClssCtrlSupervisorMissionMap } = require('../../gadgets/jsc_ctrl_supervisor_mission_map.jsx');
        const sent = [];
        const spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade')
            .mockReturnValue({ API_supervisorAction: (u, a, x) => sent.push({ a, x }) });
        const spyConfirm = jest.spyOn(require('../../../js/app/js_main.js'), 'fn_do_modal_confirmation')
            .mockImplementation((title, msg, cb) => cb(true));
        const byText = (txt) => [...container.querySelectorAll('button')].find((b) => b.textContent === txt);

        let unit = makeUnit({ ...V2, st: 'READY', missions: ['main'] });
        act(() => { root.render(<ClssCtrlSupervisorMissionMap p_unit={unit} />); });
        expect(container.querySelector('button[data-role="map-toggle"]')).not.toBeNull();
        act(() => { byText('Unload').click(); });
        expect(sent).toContainEqual({ a: 'clear', x: undefined });

        // refused mid-run by de_comm, so disabled while RUNNING
        unit = makeUnit({ ...V2, st: 'RUNNING', missions: ['main'] });
        act(() => { root.render(<ClssCtrlSupervisorMissionMap key="run" p_unit={unit} />); });
        expect(byText('Unload').disabled).toBe(true);

        // the supervisor tab has its own Unload, so the gadget hides its copy there
        act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
        expect([...container.querySelectorAll('button')].filter((b) => b.textContent === 'Unload').length).toBe(1);

        spyConfirm.mockRestore();
        spyFacade.mockRestore();
    });

    describe('P4A-11 phase banner + operation ended', () => {
        let spyPeers;
        let spyNames;
        let spyWmDiv;

        const PEER = (party_id, extra) => ({
            party_id, operation_name: 'survey', operation_hash: 'oh-1',
            run_id: 'run-1234567890', role: 'r',
            supervisor_state: 'RUNNING', mission_id: 'wide_search',
            mission_state: 'ACTIVE', battery_pct: 80,
            fleet_time_ms: 0, clock_quality: 2, clock_error_ms: 0,
            received_at_ms: 0, age_ms: 200, state: 'alive',
            ...extra,
        });

        beforeEach(() => {
            spyNames = jest.spyOn(js_fleetRoster, 'fn_unitName').mockImplementation((p) => p);
            spyWmDiv = jest.spyOn(js_worldModel, 'fn_divergedPeers').mockReturnValue([]);
        });

        afterEach(() => {
            if (spyPeers) spyPeers.mockRestore();
            spyPeers = null;
            spyNames.mockRestore();
            spyWmDiv.mockRestore();
        });

        function renderFleet(sv, peers) {
            spyPeers = jest.spyOn(js_fleetRoster, 'fn_getPeers').mockReturnValue(peers);
            const unit = makeUnit(sv);
            act(() => { root.render(<ClssCtrlSupervisor p_unit={unit} />); });
            return container;
        }

        test('majority phase is shown; all agreeing -> no warning', () => {
            renderFleet({ ...V2, st: 'RUNNING', ph: 'localize' },
                [PEER('u1', { phase_id: 'localize' }), PEER('u2', { phase_id: 'localize' }), PEER('u3', { phase_id: 'localize' })]);
            const banner = container.querySelector('[data-role="op-phase"]');
            expect(banner).not.toBeNull();
            expect(banner.textContent).toContain('localize');
            expect(banner.querySelector('.text-warning')).toBeNull();
            expect(container.querySelector('[data-role="op-ended"]')).toBeNull();
        });

        test('a peer off the majority warns even when the viewed unit agrees', () => {
            renderFleet({ ...V2, st: 'RUNNING', ph: 'localize' },
                [PEER('u1', { phase_id: 'localize' }), PEER('u2', { phase_id: 'localize' }), PEER('u3', { phase_id: 'search' })]);
            const banner = container.querySelector('[data-role="op-phase"]');
            expect(banner).not.toBeNull();
            expect(banner.textContent).toContain('localize');
            expect(banner.querySelector('.text-warning')).not.toBeNull();
        });

        test('viewed unit differing from the majority shows the warning', () => {
            renderFleet({ ...V2, st: 'RUNNING', ph: 'search' },
                [PEER('u1', { phase_id: 'localize' }), PEER('u2', { phase_id: 'localize' }), PEER('u3', { phase_id: 'localize' })]);
            const banner = container.querySelector('[data-role="op-phase"]');
            expect(banner.textContent).toContain('localize');
            expect(banner.querySelector('.text-warning')).not.toBeNull();
        });

        test('no majority (three-way split) warns and shows no phase id', () => {
            renderFleet({ ...V2, st: 'RUNNING', ph: 'search' },
                [PEER('u1', { phase_id: 'localize' }), PEER('u2', { phase_id: 'deliver' })]);
            const banner = container.querySelector('[data-role="op-phase"]');
            expect(banner).not.toBeNull();
            expect(banner.querySelector('.text-warning')).not.toBeNull();
            expect(banner.textContent).not.toContain('localize');
            expect(banner.textContent).not.toContain('deliver');
            expect(banner.textContent).not.toContain('search');
        });

        test('"operation ended" from sv.oend; fleet table stays visible', () => {
            renderFleet({ ...V2, st: 'COMPLETED', oend: true, ph: 'search' },
                [PEER('u1', { phase_id: 'search' }), PEER('u2', { phase_id: 'search' })]);
            const ended = container.querySelector('[data-role="op-ended"]');
            expect(ended).not.toBeNull();
            expect(ended.textContent).toContain('operation ended');
            // the table is not hidden by the end of the operation
            expect(container.querySelector('[data-role="fleet"]')).not.toBeNull();
            expect(container.querySelectorAll('[data-role="fleet-row"]')).toHaveLength(2);
            expect(container.querySelector('[data-role="op-phase"]').textContent).toContain('search');
        });

        test('"operation ended" from the roster majority', () => {
            renderFleet({ ...V2, st: 'RUNNING' },
                [PEER('u1', { operation_ended: true }), PEER('u2', { operation_ended: true }), PEER('u3')]);
            expect(container.querySelector('[data-role="op-ended"]')).not.toBeNull();
            expect(container.querySelectorAll('[data-role="fleet-row"]')).toHaveLength(3);
        });

        test('a minority of ended peers does not end the operation', () => {
            renderFleet({ ...V2, st: 'RUNNING' },
                [PEER('u1', { operation_ended: true }), PEER('u2'), PEER('u3')]);
            expect(container.querySelector('[data-role="op-ended"]')).toBeNull();
            expect(container.querySelectorAll('[data-role="fleet-row"]')).toHaveLength(3);
        });

        test('no peers and nothing to report -> the fleet section stays hidden', () => {
            renderFleet({ ...V2, st: 'RUNNING' }, []);
            expect(container.querySelector('[data-role="fleet"]')).toBeNull();
        });
    });

    describe('fleet-row mission map', () => {
        let spyPeers;
        let spyNames;
        let spyWmDiv;
        let spyFacade;
        let spyUnits;
        let sent;
        let drawn;
        let sub;

        const PEER = (party_id, extra) => ({
            party_id, operation_name: 'survey', operation_hash: 'oh-1',
            run_id: 'run-1234567890', role: 'r2',
            supervisor_state: 'RUNNING', mission_id: 'peer_search',
            mission_state: 'ACTIVE', battery_pct: 80,
            fleet_time_ms: 0, clock_quality: 2, clock_error_ms: 0,
            received_at_ms: 0, age_ms: 200, state: 'alive',
            ...extra,
        });

        beforeEach(() => {
            sent = [];
            drawn = [];
            sub = { __test: true };
            js_eventEmitter.fn_subscribe(js_event.EE_msgFromUnit_WayPoints, sub, (_me, d) => drawn.push(d));
            spyNames = jest.spyOn(js_fleetRoster, 'fn_unitName').mockImplementation((p) => p);
            spyWmDiv = jest.spyOn(js_worldModel, 'fn_divergedPeers').mockReturnValue([]);
            spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade')
                .mockReturnValue({ API_supervisorAction: (u, a, x) => sent.push({ u, a, x }) });
        });

        afterEach(() => {
            js_eventEmitter.fn_unsubscribe(js_event.EE_msgFromUnit_WayPoints, sub);
            if (spyPeers) spyPeers.mockRestore();
            spyPeers = null;
            if (spyUnits) spyUnits.mockRestore();
            spyUnits = null;
            spyNames.mockRestore();
            spyWmDiv.mockRestore();
            spyFacade.mockRestore();
        });

        // a package holds only its own role's missions - a peer's mission
        // must be fetched from the peer itself, not the viewed unit
        test("a peer row's mission asks THAT peer for the plan and draws under it", () => {
            const peerUnit = makeUnit({ ...V2, st: 'RUNNING' });
            peerUnit.setPartyID('party-peer');
            const viewed = makeUnit({ ...V2, st: 'RUNNING' });
            spyUnits = jest.spyOn(js_session, 'fn_getAndruavUnitList')
                .mockReturnValue({ fn_getUnit: (p) => (p === 'party-peer' ? peerUnit : null) });
            spyPeers = jest.spyOn(js_fleetRoster, 'fn_getPeers')
                .mockReturnValue([PEER('party-peer')]);
            act(() => { root.render(<ClssCtrlSupervisor p_unit={viewed} />); });

            const cell = container.querySelector('[data-role="fleet-mission"]');
            expect(cell).not.toBeNull();
            act(() => { cell.click(); });
            expect(sent.filter((c) => c.a === 'plan'))
                .toEqual([{ u: peerUnit, a: 'plan', x: { mission: 'peer_search' } }]);

            // the peer's reply draws under the peer's own layer
            act(() => {
                js_eventEmitter.fn_dispatch(js_event.EE_unitSupervisorPlan, { unit: peerUnit, plan: {
                    pkg_hash: 'sha256:abc', mission: 'peer_search', trigger: 'op.start',
                    priority: 0, active: true,
                    items: [{ s: 1, c: 16, ft: 3, mv: [0, 0, 30, 0, -35.36, 149.16, 30], k: 'nav.waypoint', st: 's1' }],
                } });
            });
            expect(drawn).toHaveLength(1);
            expect(drawn[0].unit).toBe(peerUnit);
        });

        test('a plan reply from another unit does not resolve the pending fleet click', () => {
            const peerUnit = makeUnit({ ...V2, st: 'RUNNING' });
            peerUnit.setPartyID('party-peer');
            const viewed = makeUnit({ ...V2, st: 'RUNNING' });
            spyUnits = jest.spyOn(js_session, 'fn_getAndruavUnitList')
                .mockReturnValue({ fn_getUnit: (p) => (p === 'party-peer' ? peerUnit : null) });
            spyPeers = jest.spyOn(js_fleetRoster, 'fn_getPeers')
                .mockReturnValue([PEER('party-peer')]);
            act(() => { root.render(<ClssCtrlSupervisor p_unit={viewed} />); });

            act(() => { container.querySelector('[data-role="fleet-mission"]').click(); });
            // a reply from the VIEWED unit (e.g. its own map gadget) is not
            // the fleet click's answer
            act(() => {
                js_eventEmitter.fn_dispatch(js_event.EE_unitSupervisorPlan, { unit: viewed, plan: {
                    pkg_hash: 'sha256:abc', mission: 'wide_search', trigger: 'op.start',
                    priority: 0, active: true, items: [],
                } });
            });
            expect(drawn).toHaveLength(0);
        });
    });

    describe('P2-12 journal download pacing', () => {
        let sent;
        let spyFacade;
        const origCreate = URL.createObjectURL;
        const origRevoke = URL.revokeObjectURL;

        beforeEach(() => {
            jest.useFakeTimers();
            sent = [];
            spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade')
                .mockReturnValue({ API_supervisorAction: (u, a, x) => sent.push({ a, x }) });
            URL.createObjectURL = jest.fn(() => 'blob:sv');
            URL.revokeObjectURL = jest.fn();
        });

        afterEach(() => {
            spyFacade.mockRestore();
            URL.createObjectURL = origCreate;
            URL.revokeObjectURL = origRevoke;
            jest.useRealTimers();
        });

        function startDownload() {
            const unit = makeUnit({ ...V2, st: 'READY' });
            let ref = null;
            act(() => { root.render(<ClssCtrlSupervisor ref={(r) => { ref = r; }} p_unit={unit} />); });
            act(() => { ref.fn_downloadJournal(); });
            return { unit, ref };
        }

        function page(unit, from, lines, more) {
            act(() => {
                js_eventEmitter.fn_dispatch(js_event.EE_unitSupervisorJournal,
                    { unit, page: { from, lines, more, run: 'run-1' } });
            });
        }

        const journalReqs = () => sent.filter((m) => m.a === 'journal').map((m) => m.x.from);

        test('next page is requested only after the 200 ms gap', () => {
            const { unit } = startDownload();
            expect(journalReqs()).toEqual([0]);

            page(unit, 0, ['a', 'b', 'c'], true);
            expect(journalReqs()).toEqual([0]);          // not immediately
            act(() => { jest.advanceTimersByTime(SV_JOURNAL_PAGE_GAP_MS - 1); });
            expect(journalReqs()).toEqual([0]);
            act(() => { jest.advanceTimersByTime(1); });
            expect(journalReqs()).toEqual([0, 3]);

            page(unit, 3, ['d'], true);
            act(() => { jest.advanceTimersByTime(SV_JOURNAL_PAGE_GAP_MS); });
            expect(journalReqs()).toEqual([0, 3, 4]);

            page(unit, 4, ['e'], false);                  // final page saves, no request
            act(() => { jest.advanceTimersByTime(SV_JOURNAL_PAGE_GAP_MS * 5); });
            expect(journalReqs()).toEqual([0, 3, 4]);
            expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
        });

        test('unmount during the gap sends no further request', () => {
            const { unit } = startDownload();
            page(unit, 0, ['a'], true);
            act(() => { root.unmount(); });
            act(() => { jest.advanceTimersByTime(SV_JOURNAL_PAGE_GAP_MS * 2); });
            expect(journalReqs()).toEqual([0]);
            root = createRoot(container);                  // afterEach unmounts again
        });

        test('page timeout starts when the paced request is sent', () => {
            const { unit, ref } = startDownload();
            page(unit, 0, ['a'], true);
            // 15 s after the page but before the paced request is 15 s old
            act(() => { jest.advanceTimersByTime(15000); });
            expect(ref.m_dl).not.toBeNull();
            act(() => { jest.advanceTimersByTime(SV_JOURNAL_PAGE_GAP_MS); });
            expect(ref.m_dl).toBeNull();                   // timed out 15 s after the request
        });
    });
});

