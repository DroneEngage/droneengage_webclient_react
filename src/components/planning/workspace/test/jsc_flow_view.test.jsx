/**
 * TASK-P6-02 — ClssFlowView render test: the swimlane editor.
 *
 * Covers: the empty state, lanes/rows/blocks from a loaded op (incl. the
 * static lane's sensor-only palette), the single SVG overlay with event
 * arrows, the op panel tables, search filtering, lane/phase collapse,
 * in-place edits through store actions (trigger, priority, phase drop),
 * the findings badge -> selection, the side panel + jump-to-map and the
 * drag-to-wire popup.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssFlowView } from '../jsc_flow_view.jsx';
import { fn_mapMissionColor, fn_mapMissions } from '../../../../js/core/mission/workspace/mapProjection';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { js_runStore } from '../../../../js/fleet/js_runStore.js';
import { js_eventEmitter } from '../../../../js/events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../../js/events/js_eventList.js';
import { fn_opHash } from '../../../../js/core/mission/packageHash';
import { fn_do_modal_confirmation, fn_do_modal_prompt } from '../../../../js/app/js_main.js';
import { CONST_DETACHED_ROLE } from '../../../../js/core/mission/workspace/mapProjection';
import sensor_sdr_mast from '../../../../js/core/mission/test/__golden__/sensor_sdr_mast.op.json';

// the run-load test drives a facade through this mutable — the mock
// factory references it lazily (jest hoists the mock above `let`)
let mockFacade = null;

jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_alert: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
    fn_do_modal_cloud_missions: jest.fn(),
    fn_do_modal_apply_all: jest.fn(),
    fn_do_modal_class_pick: jest.fn(),
    fn_do_modal_prompt: jest.fn(),
    fn_on_ready: jest.fn(),
}));
jest.mock('../../../../js/state/session.js', () => ({
    // plain fns — CRA's resetMocks:true strips jest.fn factory impls
    fn_getAndruavUnitList: () => null,
    fn_getAndruavFacade: () => mockFacade,
}));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({
    js_opDeploy: {
        fn_binding: () => ({ searcher: ['UAV_7'] }),
    },
}));

const OP_FLOW = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'flow_test',
    roles: {
        scout: { count: 1, vehicle: 'copter', requires: ['camera'] },
        mast: { count: 1, vehicle: 'static', requires: ['sdr'] },
    },
    events: { 'mark.hit': {}, 'relay.done': {} },
    phases: [
        { id: 'p1', missions: ['scan'] },
        { id: 'p2', missions: ['report'], enter_on: 'mark.hit' },
    ],
    missions: {
        scout: {
            scan: {
                trigger: 'op.start', priority: 10, end: 'hold',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'e', emit: 'mark.hit' },
                    { id: 'r', nav: 'rtl' },
                ],
            },
            report: {
                trigger: { event: 'relay.done' }, end: 'land',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'g', gate: { event: 'relay.done' }, timeout: 60, on_timeout: 'rtl' },
                    { id: 'r', nav: 'rtl' },
                ],
            },
        },
        mast: {
            listen: {
                trigger: { event: 'mark.hit' }, end: 'hold',
                steps: [
                    { id: 'g', gate: { event: 'mark.hit' }, timeout: 120, on_timeout: 'continue' },
                    { id: 'e', emit: 'relay.done' },
                ],
            },
        },
    },
    end: { on: 'relay.done', then: { scout: 'rtl', mast: 'hold' } },
};

const m_roots = [];

function renderFlow(p_props) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => {
        root.render(<ClssFlowView {...(p_props ?? {})} />);
    });
    return { view, root };
}

/* event helpers — no testing-library in this repo (the panel tests use
   the same native-setter + bubbling-event pattern) */
const INPUT_SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;

function fn_type(p_el, p_v) {
    act(() => {
        INPUT_SETTER.call(p_el, p_v);
        p_el.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
function fn_select(p_el, p_v) {
    act(() => {
        p_el.value = p_v;
        p_el.dispatchEvent(new Event('change', { bubbles: true }));
    });
}
function fn_blur(p_el, p_v) {
    act(() => {
        if (p_v !== undefined) INPUT_SETTER.call(p_el, p_v);
        p_el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
}
function fn_dblclick(p_el) {
    act(() => { p_el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
}
function fn_key(p_el, p_key) {
    act(() => { p_el.dispatchEvent(new KeyboardEvent('keydown', { key: p_key, bubbles: true })); });
}
function fn_drop(p_el, p_dt) {
    const evt = new Event('drop', { bubbles: true });
    Object.defineProperty(evt, 'dataTransfer', { value: p_dt });
    act(() => { p_el.dispatchEvent(evt); });
}

/** a fresh document lands folded (MP-0139) — expand before block queries. */
function fn_loadExpanded(view, p_doc) {
    act(() => { js_operation.fn_loadFromText(JSON.stringify(p_doc), 't.deop'); });
    act(() => { view.querySelector('[data-role="flow-expand-all"]').click(); });
}

function fn_blocks(view) {
    return [...view.querySelectorAll('[data-role="flow-block"]')];
}
function fn_block(view, p_mission) {
    return fn_blocks(view).find((b) => b.getAttribute('data-mission') === p_mission);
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
    fn_do_modal_confirmation.mockClear();
    mockFacade = null;
});

/** seed a live run so fn_activeRun() returns it — SG-03 test feed. */
function fn_seedRun(p_hash, p_op) {
    act(() => {
        js_runStore.fn_clear();
        js_runStore.fn_noteRoster({
            senderID: 'UAV_1',
            entry: { v: 1, src: 'UAV_1', run: 'run-42', op: p_op, oh: p_hash },
            receivedAt: Date.now(),
        });
        js_runStore.fn_flush();
    });
}

describe('ClssFlowView', () => {
    describe('move to role (MP-0392)', () => {
        const fn_move = (p_view, p_mission, p_to) => fn_select(
            fn_block(p_view, p_mission).querySelector('[data-role="block-move-role"]'), p_to);

        test('the list offers the other roles, and a move follows the mission', () => {
            const { view } = renderFlow();
            fn_loadExpanded(view, OP_FLOW);
            const c_options = [...fn_block(view, 'listen')
                .querySelectorAll('[data-role="block-move-role"] option')].map((o) => o.value);
            expect(c_options).toEqual(['', 'scout']);

            fn_move(view, 'listen', 'scout');

            const c_state = js_opStore.fn_getSnapshot();
            expect(c_state.op.missions.scout.listen.trigger).toEqual({ event: 'mark.hit' });
            expect(c_state.op.missions.mast).toBeUndefined();
            expect(c_state.op.roles.mast).toBeDefined();
            expect(c_state.selection).toMatchObject({ role: 'scout', mission: 'listen' });
            const c_group = fn_mapMissions(c_state.op).find((g) => g.mission === 'listen');
            expect(c_group.role).toBe('scout');
            expect(c_group.color).toBe(fn_mapMissionColor('scout', 'listen'));
        });

        test('an open step list follows the moved mission', () => {
            const { view } = renderFlow();
            fn_loadExpanded(view, OP_FLOW);
            fn_dblclick(fn_block(view, 'listen'));
            expect(view.textContent).toContain('mast.listen');
            fn_move(view, 'listen', 'scout');
            expect(view.textContent).toContain('scout.listen');
            expect(view.textContent).not.toContain('mast.listen');
        });

        test('a refused move shows the reason and changes nothing', () => {
            const { view } = renderFlow();
            fn_loadExpanded(view, OP_FLOW);
            const c_before = js_opStore.fn_getSnapshot().op;
            fn_move(view, 'scan', 'mast');
            expect(js_opStore.fn_getSnapshot().op).toBe(c_before);
            expect(view.textContent).toContain("role 'mast' is static");
        });

        test('one role offers no list', () => {
            const { view } = renderFlow();
            fn_loadExpanded(view, {
                fileType: 'de_operation', schema: 'de.operation/2', op: 'solo',
                roles: { scout: { count: 1, vehicle: 'copter' } },
                events: OP_FLOW.events,
                missions: { scout: OP_FLOW.missions.scout },
            });
            expect(fn_block(view, 'scan').querySelector('[data-role="block-move-role"]')).toBeNull();
        });

        test('one role still offers the list on an unattached draft', () => {
            const { view } = renderFlow();
            fn_loadExpanded(view, {
                fileType: 'de_operation', schema: 'de.operation/2', op: 'solo',
                roles: { scout: { count: 1, vehicle: 'copter' } },
                events: OP_FLOW.events,
                missions: { scout: OP_FLOW.missions.scout },
            });
            act(() => {
                js_opStore.fn_dispatch({
                    type: 'addMission', role: CONST_DETACHED_ROLE, id: 'draft',
                    mission: { trigger: 'manual', end: 'rtl', steps: [{ id: 'w', nav: 'wp', pos: [30.3, 31.3, 40] }] },
                });
            });
            expect([...fn_block(view, 'draft')
                .querySelectorAll('[data-role="block-move-role"] option')].map((o) => o.value)).toEqual(['', 'scout']);

            fn_move(view, 'draft', 'scout');
            expect(js_opStore.fn_getSnapshot().op.missions.scout.draft).toBeDefined();
            expect(js_opStore.fn_getSnapshot().detached.draft).toBeUndefined();
        });
    });

    test('no op -> the empty-state hint', () => {
        const { view } = renderFlow();
        expect(view.querySelector('[data-role="flow-view"]').textContent)
            .toContain('no operation loaded');
    });

    test('renders lanes, phase rows, mission blocks and one SVG overlay', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);

        // lane headers in order; the static lane last with its badge
        const heads = [...view.querySelectorAll('[data-role="lane-header"]')];
        expect(heads.map((h) => h.getAttribute('data-lane-role'))).toEqual(['scout', 'mast']);
        expect(heads[1].querySelector('[data-role="lane-static"]')).not.toBeNull();
        // deploy binding chip
        expect(view.querySelector('[data-role="lane-binding"]')).toBeNull(); // bound role isn't in this op
        // phase row headers: unphased + p1 + p2
        const rows = [...view.querySelectorAll('[data-role="phase-row-head"]')];
        expect(rows.map((r) => r.getAttribute('data-phase'))).toEqual(['', 'p1', 'p2']);
        // blocks: scan + report on scout, listen on mast
        expect(fn_blocks(view).map((b) => b.getAttribute('data-mission')).sort())
            .toEqual(['listen', 'report', 'scan']);
        // kind badges
        expect(fn_block(view, 'scan').querySelector('[data-role="block-kind"]').textContent)
            .toBe('flight');
        expect(fn_block(view, 'listen').querySelector('[data-role="block-kind"]').textContent)
            .toBe('sensor');
        // ONE svg overlay; arrows for mark.hit and relay.done
        expect(view.querySelectorAll('svg[data-role="flow-arrows"]')).toHaveLength(1);
        const arrows = [...view.querySelectorAll('g[data-role="flow-arrow"]')];
        // mark.hit: enter_on p2 + listen's trigger + listen's gate;
        // relay.done: report's trigger + report's gate + the op end dock
        expect(arrows.map((a) => a.getAttribute('data-event')).sort())
            .toEqual(['mark.hit', 'mark.hit', 'mark.hit', 'relay.done', 'relay.done', 'relay.done']);
        expect(arrows.map((a) => a.getAttribute('data-kind')).sort())
            .toEqual(['end', 'enter_on', 'gate', 'gate', 'trigger', 'trigger']);
        // op panel tables
        expect(view.querySelectorAll('[data-role="op-event-row"]')).toHaveLength(2);
        expect(view.querySelectorAll('[data-role="op-phase-row"]')).toHaveLength(2);
        expect(view.querySelector('[data-role="op-handler-comm_lost"]')).not.toBeNull();
    });

    test('the event trigger select edits the mission through the store', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        const sel = fn_block(view, 'report').querySelector('[data-role="trigger"]');
        fn_select(sel, 'manual');
        expect(js_opStore.fn_getSnapshot().op.missions.scout.report.trigger).toBe('manual');
    });

    test('the when button opens the condition dialog; Save writes the mission (MP-0352)', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        act(() => { fn_block(view, 'report').querySelector('[data-role="trigger-when"]').click(); });
        expect(document.querySelector('[data-role="cond-header"]').textContent).toContain('relay.done');
        act(() => { document.querySelector('[data-role="cond-add-row"]').click(); });
        fn_select(document.querySelector('[data-role="cond-row"] [data-role="cond-field"]'), 'self.bat');
        fn_type(document.querySelector('[data-role="cond-row"] [data-role="cond-value"]'), '30');
        act(() => { document.querySelector('[data-role="cond-save"]').click(); });
        expect(document.querySelector('[data-role="cond-header"]')).toBeNull();
        // eslint-disable-next-line no-template-curly-in-string -- the saved DE-EXPR text
        expect(js_opStore.fn_getSnapshot().op.missions.scout.report.trigger.when).toBe('${self.bat >= 30}');
    });

    test('priority input updates the store on blur', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        const inp = fn_block(view, 'report').querySelector('[data-role="block-priority"]');
        fn_blur(inp, '7');
        expect(js_opStore.fn_getSnapshot().op.missions.scout.report.priority).toBe(7);
    });

    test('search hides non-matching blocks', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        fn_type(view.querySelector('[data-role="flow-search"]'), 'listen');
        expect(fn_blocks(view).map((b) => b.getAttribute('data-mission'))).toEqual(['listen']);
        expect(view.querySelector('[data-role="lane-hidden"]')).not.toBeNull();
    });

    test('a fresh document lands folded; expand-all opens every lane', () => {
        const { view } = renderFlow();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_FLOW), 't.deop'); });
        // MP-0139 — lanes start folded: blocks hidden, lane headers stay
        expect(fn_block(view, 'scan')).toBeUndefined();
        expect(view.querySelectorAll('[data-role="lane-header"]').length).toBe(2);
        act(() => { view.querySelector('[data-role="flow-expand-all"]').click(); });
        expect(fn_block(view, 'scan')).not.toBeUndefined();
        expect(fn_block(view, 'listen')).not.toBeUndefined();
        // collapse-all re-folds; an edit keeps the operator's folds
        act(() => { view.querySelector('[data-role="flow-collapse-all"]').click(); });
        expect(fn_block(view, 'scan')).toBeUndefined();
        act(() => { view.querySelector('[data-role="flow-expand-all"]').click(); });
        act(() => {
            js_opStore.fn_dispatch({
                type: 'updateMission', role: 'scout', id: 'report',
                changes: { priority: 3 },
            });
        });
        expect(fn_block(view, 'scan')).not.toBeUndefined();
    });

    test('lane collapse empties the lane; the badge count stays', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        const head = [...view.querySelectorAll('[data-role="lane-header"]')]
            .find((h) => h.getAttribute('data-lane-role') === 'scout');
        act(() => { head.querySelector('[data-role="lane-collapse"]').click(); });
        expect(fn_block(view, 'scan')).toBeUndefined();
        expect(fn_block(view, 'listen')).not.toBeUndefined();
    });

    test('a finding on a mission becomes a badge; clicking it lands the selection', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        act(() => {
            js_opStore.fn_dispatch({
                type: 'setChecks',
                checks: {
                    errors: [], warnings: [],
                    findings: [{
                        sev: 'error', rule: 'X-001', msg: 'broken',
                        where: { role: 'scout', mission: 'report' },
                    }],
                },
            });
        });
        const badge = fn_block(view, 'report').querySelector('[data-role="block-err"]');
        expect(badge).not.toBeNull();
        act(() => { badge.click(); });
        const s = js_opStore.fn_getSnapshot().selection;
        expect(s.role).toBe('scout');
        expect(s.mission).toBe('report');
    });

    test('double-click opens the side panel; the Map jump switches tabs', () => {
        const fn_switch = jest.fn();
        const { view } = renderFlow({ p_onSwitchTab: fn_switch });
        fn_loadExpanded(view, OP_FLOW);
        const b = fn_block(view, 'scan');
        fn_dblclick(b);
        const side = view.querySelector('[data-role="flow-side"]');
        expect(side).not.toBeNull();
        expect(side.textContent).toContain('scout.scan');
        expect(side.querySelectorAll('[data-role="flow-step"]')).toHaveLength(3);
        act(() => { side.querySelector('[data-role="side-map"]').click(); });
        expect(fn_switch).toHaveBeenCalledWith('map');
        const s = js_opStore.fn_getSnapshot().selection;
        expect(s.mission).toBe('scan');
    });

    test('Enter on a focused block opens the side panel', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        fn_key(fn_block(view, 'scan'), 'Enter');
        expect(view.querySelector('[data-role="flow-side"]')).not.toBeNull();
    });

    test('the static lane palette offers sensor only', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        // scout (copter): sensor + flight + template
        const scoutAdd = view.querySelector('[data-role="flow-cell"][data-lane="scout"] [data-role="add-mission"]');
        act(() => { scoutAdd.click(); });
        let palette = view.querySelector('[data-role="mission-palette"]');
        expect(palette.querySelector('[data-role="palette-sensor"]')).not.toBeNull();
        expect(palette.querySelector('[data-role="palette-flight"]')).not.toBeNull();
        expect(palette.querySelector('[data-role="palette-template"]')).not.toBeNull();
        act(() => { palette.querySelector('[data-role="palette-sensor"]').click(); });
        // mast (static): sensor only
        const mastAdd = view.querySelector('[data-role="flow-cell"][data-lane="mast"] [data-role="add-mission"]');
        act(() => { mastAdd.click(); });
        palette = view.querySelector('[data-role="mission-palette"]');
        expect(palette.querySelector('[data-role="palette-sensor"]')).not.toBeNull();
        expect(palette.querySelector('[data-role="palette-flight"]')).toBeNull();
    });

    test('adding a sensor mission through the palette lands in the store', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        const mastAdd = view.querySelector('[data-role="flow-cell"][data-lane="mast"] [data-role="add-mission"]');
        act(() => { mastAdd.click(); });
        fn_type(view.querySelector('[data-role="palette-name"]'), 'sniff2');
        act(() => { view.querySelector('[data-role="palette-sensor"]').click(); });
        const m = js_opStore.fn_getSnapshot().op.missions.mast.sniff2;
        expect(m).not.toBeUndefined();
        expect(m.steps.length > 0).toBe(true);
        expect(fn_block(view, 'sniff2')).not.toBeUndefined();
    });

    test('drag an emit port onto a block -> the wire popup -> trigger on it', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        const outPort = view.querySelector('[data-port-id="out:scout.scan:mark.hit"]');
        expect(outPort).not.toBeNull();
        const target = fn_block(view, 'scan');
        // drop scan's own emit on scan (a same-mission wire still writes a trigger)
        const dt = {
            types: ['application/x-de-flow-port'],
            getData: () => JSON.stringify({ event: 'mark.hit', role: 'scout', mission: 'scan' }),
        };
        fn_drop(target, dt);
        const popup = view.querySelector('[data-role="wire-popup"]');
        expect(popup).not.toBeNull();
        act(() => { popup.querySelector('[data-role="wire-trigger"]').click(); });
        expect(js_opStore.fn_getSnapshot().op.missions.scout.scan.trigger)
            .toEqual({ event: 'mark.hit' });
        expect(view.querySelector('[data-role="wire-popup"]')).toBeNull();
    });

    test('wire popup -> + gate inserts a gated step with the timeout', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        const target = fn_block(view, 'scan');
        const dt = {
            types: ['application/x-de-flow-port'],
            getData: () => JSON.stringify({ event: 'mark.hit', role: 'mast', mission: 'listen' }),
        };
        fn_drop(target, dt);
        const popup = view.querySelector('[data-role="wire-popup"]');
        fn_type(popup.querySelector('[data-role="wire-timeout"]'), '45');
        act(() => { popup.querySelector('[data-role="wire-gate"]').click(); });
        const steps = js_opStore.fn_getSnapshot().op.missions.scout.scan.steps;
        const gate = steps.find((s) => s.gate !== undefined && s.gate.event === 'mark.hit');
        expect(gate).not.toBeUndefined();
        expect(gate.timeout).toBe(45);
        expect(gate.on_timeout).toBe('continue');
    });

    test('the sdr_mast golden renders a static lane with a sensor block', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, sensor_sdr_mast);
        const head = view.querySelector('[data-role="lane-header"]');
        expect(head.getAttribute('data-lane-role')).toBe('sdr_mast');
        expect(head.querySelector('[data-role="lane-static"]')).not.toBeNull();
        const b = fn_block(view, 'watch_rf');
        expect(b.querySelector('[data-role="block-kind"]').textContent).toBe('sensor');
        // in port (sdr.signal gate) + out port (phone.signal emit)
        expect(b.querySelector('[data-port-id="in:sdr_mast.watch_rf:sdr.signal"]')).not.toBeNull();
        expect(b.querySelector('[data-port-id="out:sdr_mast.watch_rf:phone.signal"]')).not.toBeNull();
    });

    test('clicking an arrow confirms then removes the wait term', () => {
        fn_do_modal_confirmation.mockImplementation((t, m, cb) => cb(true));
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        // relay.done -> report trigger arrow: confirm deletes it back to manual
        const arrow = [...view.querySelectorAll('g[data-role="flow-arrow"]')]
            .find((a) => a.getAttribute('data-event') === 'relay.done'
                && a.getAttribute('data-kind') === 'trigger');
        expect(arrow).not.toBeUndefined();
        act(() => { arrow.querySelector('path:last-child').dispatchEvent(
            new MouseEvent('click', { bubbles: true })); });
        expect(fn_do_modal_confirmation).toHaveBeenCalled();
        const m = js_opStore.fn_getSnapshot().op.missions.scout.report;
        expect(m.trigger).toBe('manual');
    });
});

describe('ClssFlowView — the running plan (SG-03)', () => {
    const c_runHash = fn_opHash(OP_FLOW);

    test('a live run with an empty workspace offers "load its plan"', () => {
        fn_seedRun(c_runHash, 'flow_test');
        const { view } = renderFlow();
        const offer = view.querySelector('[data-role="flow-run-offer"]');
        expect(offer).not.toBeNull();
        expect(offer.textContent).toContain('flow_test');
        expect(offer.querySelector('[data-role="flow-load-run"]')).not.toBeNull();
        // no run -> the original Map-tab hint stays (covered above)
    });

    test('the offer fetches the snapshot by hash and opens it read-only', () => {
        mockFacade = { API_loadMission: jest.fn() };
        fn_seedRun(c_runHash, 'flow_test');
        const { view } = renderFlow();
        act(() => { view.querySelector('[data-role="flow-load-run"]').click(); });
        expect(mockFacade.API_loadMission).toHaveBeenCalledWith(
            '_general_', 'sg-op-' + c_runHash.slice(7), { rq: expect.any(String) });
        const c_rq = mockFacade.API_loadMission.mock.calls[0][2].rq;
        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_Mission_Loaded, {
                rq: c_rq,
                mission: { missionId: 'sg-op-' + c_runHash.slice(7), name: 'x', data: OP_FLOW },
            });
        });
        // lanes render folded — expand before block queries
        act(() => { view.querySelector('[data-role="flow-expand-all"]').click(); });
        expect(fn_blocks(view).length).toBeGreaterThan(0);
        const banner = view.querySelector('[data-role="flow-runview"]');
        expect(banner).not.toBeNull();
        expect(banner.textContent).toContain('read-only');
        expect(banner.textContent).toContain(c_runHash.slice(7, 15));
        // the store is clean and gestures are refused
        expect(js_opStore.fn_getSnapshot().dirty).toBe(false);
        expect(js_opStore.fn_getSnapshot().view).not.toBeNull();
        const sel = fn_block(view, 'report').querySelector('[data-role="trigger"]');
        expect(sel.disabled).toBe(true);
        const res = js_opStore.fn_dispatch({
            type: 'updateMission', role: 'scout', id: 'report',
            changes: { trigger: 'manual' },
        });
        expect(res.ok).toBe(false);
        expect(js_opStore.fn_getSnapshot().op.missions.scout.report.trigger)
            .not.toBe('manual');
        // exit restores the (empty) workspace
        act(() => { view.querySelector('[data-role="flow-runview-exit"]').click(); });
        expect(js_opStore.fn_getSnapshot().view).toBeNull();
    });

    test('no archived snapshot -> "not archived", not the Map-tab hint', () => {
        mockFacade = { API_loadMission: jest.fn() };
        fn_seedRun(c_runHash, 'flow_test');
        const { view } = renderFlow();
        act(() => { view.querySelector('[data-role="flow-load-run"]').click(); });
        const c_rq = mockFacade.API_loadMission.mock.calls[0][2].rq;
        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_Mission_Loaded, {
                rq: c_rq, s: 'ERROR:no such mission',
            });
        });
        const missing = view.querySelector('[data-role="flow-run-missing"]');
        expect(missing).not.toBeNull();
        expect(missing.textContent).toContain('not archived');
        expect(missing.textContent).toContain(c_runHash.slice(7, 15));
        expect(view.querySelector('[data-role="flow-view"]').textContent)
            .not.toContain('load or import one on the Map tab');
    });

    test('a row-absent reply (mission: null) settles as "not archived"', () => {
        mockFacade = { API_loadMission: jest.fn() };
        fn_seedRun(c_runHash, 'flow_test');
        const { view } = renderFlow();
        act(() => { view.querySelector('[data-role="flow-load-run"]').click(); });
        const c_rq = mockFacade.API_loadMission.mock.calls[0][2].rq;
        act(() => {
            // the storage server's miss reply — {s:'OK', mission:null, rq}
            js_eventEmitter.fn_dispatch(js_event.EE_Mission_Loaded, {
                rq: c_rq, s: 'OK', mission: null,
            });
        });
        expect(view.querySelector('[data-role="flow-run-missing"]')).not.toBeNull();
        // the button re-arms — nothing stays stuck on 'loading…'
        expect(view.querySelector('[data-role="flow-load-run"]')
            .textContent).toContain('load its plan');
    });

    test('a different op loaded -> the mismatch strip; offline -> the offline note', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        // a run whose hash differs from the loaded doc
        fn_seedRun('sha256:0000ffff0000ffff', 'other_op');
        const strip = view.querySelector('[data-role="flow-run-mismatch"]');
        expect(strip).not.toBeNull();
        expect(strip.textContent).toContain('0000ffff');
        // no facade -> the click reports offline rather than hanging
        act(() => { strip.querySelector('[data-role="flow-load-run"]').click(); });
        expect(view.querySelector('[data-role="flow-run-offline"]')).not.toBeNull();
    });

    test('workspace already showing the running op -> no offer, no strip', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_FLOW);
        fn_seedRun(c_runHash, 'flow_test');
        // the run flush re-renders: hashes match — nothing extra shows
        expect(view.querySelector('[data-role="flow-run-offer"]')).toBeNull();
        expect(view.querySelector('[data-role="flow-run-mismatch"]')).toBeNull();
        expect(view.querySelector('[data-role="flow-runview"]')).toBeNull();
    });
});

/* ------------------------------------------------------------------ *
 *  MP-0307 — 'use place' picker + linked badge on step rows           *
 * ------------------------------------------------------------------ */

const OP_PLACE_LINK = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'flow_place_test',
    roles: { scout: { count: 1, vehicle: 'copter' } },
    places: {
        pad: { type: 'point', hint: 'home', pos: [30.001, 31.0005, 40] },
        yard: {
            type: 'polygon',
            points: [[30.001, 31.001], [30.002, 31.001], [30.002, 31.002], [30.001, 31.002]],
        },
    },
    missions: {
        scout: {
            scan: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'w1', nav: 'wp', pos: [30.002, 31.0008, 40] },
                    { id: 'w2', nav: 'wp', pos: [30.003, 31.0009, 40] },
                    { id: 'r', nav: 'rtl' },
                ],
            },
        },
    },
};

describe("MP-0307 — 'use place' picker on step rows", () => {
    test('link two steps to one place, move the place, unlink restores identical coords', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, OP_PLACE_LINK);
        fn_dblclick(fn_block(view, 'scan'));
        const rows = () => [...view.querySelectorAll('[data-role="flow-side"] [data-role="flow-step"]')];
        expect(rows()).toHaveLength(4);
        // takeoff/rtl carry no geometry slot — no control at all
        expect(rows()[0].querySelector('[data-role="step-place-pick"]')).toBeNull();
        expect(rows()[3].querySelector('[data-role="step-place-pick"]')).toBeNull();
        // the w1 picker lists only kind-compatible places ('@pad', not the polygon '@yard')
        const c_pick1 = rows()[1].querySelector('[data-role="step-place-pick"]');
        expect([...c_pick1.options].map((o) => o.value)).toEqual(['', '@pad']);
        // link both wp steps to @pad — two badges, refs on the doc
        fn_select(c_pick1, '@pad');
        fn_select(rows()[2].querySelector('[data-role="step-place-pick"]'), '@pad');
        const fn_steps = () => js_opStore.fn_getSnapshot().op.missions.scout.scan.steps;
        expect(fn_steps()[1].pos).toBe('@pad');
        expect(fn_steps()[2].pos).toBe('@pad');
        expect(view.querySelectorAll('[data-role="step-place-badge"]')).toHaveLength(2);
        // move the place — every linked step draws at the new position
        const c_op = js_opStore.fn_getSnapshot().op;
        act(() => {
            js_operation.fn_commitEdit({
                ...c_op,
                places: { ...c_op.places, pad: { ...c_op.places.pad, pos: [30.009, 31.009, 40] } },
            });
        });
        const c_marks = fn_mapMissions(js_opStore.fn_getSnapshot().op,
            { role: 'scout', mission: 'scan' })
            .find((g) => g.mission === 'scan').marks
            .filter((m) => m.place === '@pad');
        expect(c_marks).toHaveLength(2);
        for (const m of c_marks) {
            expect(m.pos[0]).toBeCloseTo(30.009, 6);
            expect(m.pos[1]).toBeCloseTo(31.009, 6);
        }
        // the authored refs survive the move — only the draw moved
        expect(fn_steps()[1].pos).toBe('@pad');
        expect(fn_steps()[2].pos).toBe('@pad');
        // unlink w1 → inline geometry identical to the place's current pos
        act(() => { rows()[1].querySelector('[data-role="step-place-unlink"]').click(); });
        expect(fn_steps()[1].pos).toEqual([30.009, 31.009, 40]);
        expect(fn_steps()[2].pos).toBe('@pad');
        expect(view.querySelectorAll('[data-role="step-place-badge"]')).toHaveLength(1);
    });
});


describe('ClssFlowView — role management on lane headers (MP-0369)', () => {
    const c_doc = {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'roles_test',
        roles: {
            alpha: { count: 1, vehicle: 'copter' },
            beta: { count: 1, vehicle: 'rover' },
        },
        missions: {
            alpha: { m1: { trigger: 'op.start', end: 'hold', steps: [{ id: 't', nav: 'takeoff', alt: 30 }] } },
            beta: { m2: { trigger: 'op.start', end: 'hold', steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 0] }] } },
        },
        fences: [{
            id: 'f1', shape: 'polygon', keep: 'inside', hard: false, roles: ['alpha'],
            points: [[30, 31], [30.01, 31], [30.01, 31.01]],
        }],
    };
    const fn_view = () => {
        act(() => { js_opStore.fn_dispatch({ type: 'load', op: c_doc }); });
        return renderFlow().view;
    };
    const fn_head = (view, r) => view.querySelector(`[data-role="lane-header"][data-lane-role="${r}"]`);
    const fn_op = () => js_opStore.fn_getSnapshot().op;
    const fn_pick = (view, r, v) => fn_select(fn_head(view, r).querySelector('[data-role="lane-role-picker"]'), v);

    test('detach is available with every role taken; it leaves a scratch lane and a chip', () => {
        const view = fn_view();
        fn_pick(view, 'alpha', '__detach__');
        expect(fn_head(view, 'alpha')).toBeNull();
        expect(view.querySelector('[data-lane-scratch]')).not.toBeNull();
        expect(view.querySelector('[data-role="lane-restore"]').textContent).toContain('alpha');
        expect(fn_op().roles.alpha).toBeDefined();
        expect(fn_op().missions.alpha.m1).toBeDefined();
    });

    test('a scratch lane attaches to a free role; a bound lane swaps to one', () => {
        const view = fn_view();
        fn_pick(view, 'alpha', '__detach__');
        fn_select(view.querySelector('[data-lane-scratch] [data-role="lane-role-picker"]'), 'alpha');
        expect(fn_head(view, 'alpha')).not.toBeNull();
        expect(view.querySelector('[data-lane-scratch]')).toBeNull();

        act(() => { fn_head(view, 'beta').querySelector('[data-role="lane-hide"]').click(); });
        fn_pick(view, 'alpha', 'beta');
        expect(fn_head(view, 'beta')).not.toBeNull();
        expect(fn_head(view, 'alpha')).toBeNull();
    });

    test('hide keeps the role in the document; the chip restores it', () => {
        const view = fn_view();
        const c_before = fn_op();
        act(() => { fn_head(view, 'beta').querySelector('[data-role="lane-hide"]').click(); });
        expect(fn_head(view, 'beta')).toBeNull();
        expect(fn_op()).toBe(c_before);
        act(() => { view.querySelector('[data-role="lane-restore"]').click(); });
        expect(fn_head(view, 'beta')).not.toBeNull();
    });

    test('add role and vehicle class are undoable actions', () => {
        const view = fn_view();
        fn_do_modal_prompt.mockImplementation((t, m, v, cb) => cb('gamma'));
        act(() => { view.querySelector('[data-role="flow-add-role"]').click(); });
        expect(fn_op().roles.gamma).toEqual({ count: 1 });
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_op().roles.gamma).toBeUndefined();

        act(() => { fn_head(view, 'alpha').querySelector('[data-role="lane-collapse"]').click(); });
        fn_select(fn_head(view, 'alpha').querySelector('[data-role="lane-class"]'), 'plane');
        expect(fn_op().roles.alpha.vehicle).toBe('plane');
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_op().roles.alpha.vehicle).toBe('copter');
    });

    test('a role name converts to lowercase; only a fault case cannot fix is refused', () => {
        const view = fn_view();
        fn_do_modal_prompt.mockImplementation((t, m, v, cb) => cb('R1'));
        act(() => { view.querySelector('[data-role="flow-add-role"]').click(); });
        expect(fn_op().roles.r1).toEqual({ count: 1 });
        expect(fn_op().roles.R1).toBeUndefined();
        expect(view.textContent).not.toContain('edit refused');

        fn_do_modal_prompt.mockImplementation((t, m, v, cb) => cb('Leader'));
        act(() => { fn_head(view, 'alpha').querySelector('[data-role="lane-rename"]').click(); });
        expect(fn_op().roles.leader).toBeDefined();

        const c_before = fn_op().roles;
        fn_do_modal_prompt.mockImplementation((t, m, v, cb) => cb('R 2'));
        act(() => { view.querySelector('[data-role="flow-add-role"]').click(); });
        expect(fn_op().roles).toEqual(c_before);
        expect(view.textContent).toContain("role name 'r 2': use letters");
        expect(view.textContent).not.toContain('^[a-z]');
    });

    test('rename carries missions and fence scopes; undo restores', () => {
        const view = fn_view();
        fn_do_modal_prompt.mockImplementation((t, m, v, cb) => cb('leader'));
        act(() => { fn_head(view, 'alpha').querySelector('[data-role="lane-rename"]').click(); });
        expect(fn_op().roles.leader).toBeDefined();
        expect(fn_op().missions.leader.m1).toBeDefined();
        expect(fn_op().fences[0].roles).toEqual(['leader']);
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_op().roles.alpha).toBeDefined();
    });

    test('delete lists what it drops and is one undoable action', () => {
        const view = fn_view();
        act(() => { js_opStore.fn_dispatch({ type: 'setDeploy', deploy: { binding: { alpha: ['UAV_1'] } } }); });
        let c_msg = '';
        fn_do_modal_confirmation.mockImplementation((t, m, cb) => { c_msg = m; cb(true); });
        act(() => { fn_head(view, 'alpha').querySelector('[data-role="lane-delete"]').click(); });
        expect(c_msg).toContain('m1');
        expect(c_msg).toContain('f1');
        expect(c_msg).toContain('UAV_1');
        expect(fn_op().roles.alpha).toBeUndefined();
        expect(fn_op().fences[0].roles).toBeUndefined();
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_op().roles.alpha).toBeDefined();
    });

    test('the flow view does not import the plan manager', () => {
        const fs = require('fs');
        const c_src = fs.readFileSync(require.resolve('../jsc_flow_view.jsx'), 'utf8');
        expect(c_src).not.toMatch(/js_mapmission_planmanager/);
    });
});


describe('ClssFlowActions — action inspector on flight missions (MP-0375)', () => {
    test('lists a nav step action; selecting it opens the form; an edit is one undo', () => {
        const c_doc = {
            fileType: 'de_operation', schema: 'de.operation/2', op: 'acts',
            roles: { solo: { count: 1, vehicle: 'copter' } },
            missions: { solo: { m1: {
                trigger: 'op.start', end: 'hold',
                steps: [{
                    id: 'w', nav: 'wp', pos: [30, 31, 40],
                    actions: [{ on: 'reached', do: 'camera.capture', with: { count: 1 } }],
                }],
            } } },
        };
        const { view } = renderFlow();
        fn_loadExpanded(view, c_doc);
        fn_dblclick(fn_block(view, 'm1'));
        const c_row = view.querySelector('[data-role="action-row"]');
        expect(c_row).not.toBeNull();
        expect(c_row.getAttribute('data-action')).toBe('camera.capture');
        act(() => { c_row.querySelector('[data-role="action-select"]').click(); });
        expect(view.querySelector('[data-role="action-form"]')).not.toBeNull();

        act(() => { js_operation.fn_updateActionWith('solo', 'm1', 0, 0, { count: 2 }); });
        const fn_with = () => js_opStore.fn_getSnapshot().op.missions.solo.m1.steps[0].actions[0].with;
        expect(fn_with()).toEqual({ count: 2 });
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(fn_with()).toEqual({ count: 1 });
    });
});

describe('ClssFlowView — hidden roles stay in sync with the document (MP-0402)', () => {
    /* a role with no phase/fence references so deleteRole validates */
    const DOC_PRUNE = {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'prune',
        roles: { solo: { count: 1, vehicle: 'copter' }, spare: { count: 1, vehicle: 'copter' } },
        events: { 'mark.hit': {} },
        missions: {
            solo: { m1: { trigger: 'op.start', end: 'hold',
                    steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }] } },
            spare: { m2: { trigger: { event: 'mark.hit' }, end: 'hold',
                    steps: [{ id: 'w', nav: 'wp', pos: [30, 31, 40] }] } },
        },
    };
    const fn_hide = (view, role) => act(() => {
        view.querySelector(`[data-role="lane-header"][data-lane-role="${role}"] [data-role="lane-hide"]`)
            .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const fn_restored = (view, role) =>
        view.querySelector(`[data-role="lane-restore"][data-lane-role="${role}"]`);

    test('a deleted-then-recreated role does not start hidden', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, DOC_PRUNE);
        fn_hide(view, 'spare');
        expect(fn_restored(view, 'spare')).not.toBeNull();
        act(() => { js_opStore.fn_dispatch({ type: 'deleteRole', role: 'spare' }); });
        expect(js_opStore.fn_getSnapshot().op.roles.spare).toBeUndefined();
        expect(fn_restored(view, 'spare')).toBeNull();
        act(() => {
            js_opStore.fn_dispatch({ type: 'setRoleField', role: 'spare', field: 'count', value: 1 });
        });
        expect(fn_restored(view, 'spare')).toBeNull();
    });

    test('a renamed hidden role stays hidden under the new name', () => {
        const { view } = renderFlow();
        fn_loadExpanded(view, DOC_PRUNE);
        fn_hide(view, 'spare');
        expect(fn_restored(view, 'spare')).not.toBeNull();
        act(() => { js_operation.fn_renameRole('spare', 'recon'); });
        expect(fn_restored(view, 'spare')).toBeNull();
        expect(fn_restored(view, 'recon')).not.toBeNull();
    });
});
