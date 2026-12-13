/**
 * TASK-P6-04 — ClssLibraryView tests: the Library tab.
 *
 * Covers: the built-in catalog + search/tag/source/fits filters, the
 * mission-template insert (param form -> one store commit -> undo drops
 * the whole mission), the operation-template "new operation" action,
 * and the cloud round-trip — metadata listing renders a user-template
 * stub card, selecting it fetches the full row, and save-as-template
 * posts a meta.template row back.
 */

/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssLibraryView, fn_fitPolyParams } from '../jsc_library_view.jsx';
import { fn_newOperationFromTemplate } from '../../../../js/core/mission/library/library';
import surveySolo from '../../../../js/core/mission/library/op_survey_solo.template.json';
import perimeterPatrol from '../../../../js/core/mission/library/op_perimeter_patrol.template.json';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';
import { js_operation } from '../../../../js/plan/js_operation.js';
import { js_eventEmitter } from '../../../../js/events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../../js/events/js_eventList.js';
import { fn_saveFleet, fn_clearSavedFleet, fn_savedFleet } from '../../../../js/plan/js_templates.js';
import { fn_parseFleet } from '../../../../js/core/mission/fleet/fleet';
import * as js_fit from '../../../../js/core/mission/fleet/fit';

// checked at act() call time — safe to set after the imports
window.IS_REACT_ACT_ENVIRONMENT = true;

let mockFacade = null;
let mockVehicle = null;

jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_alert: jest.fn(),
    fn_do_modal_confirmation: jest.fn(),
    fn_do_modal_cloud_missions: jest.fn(),
    fn_do_modal_apply_all: jest.fn(),
    fn_do_modal_class_pick: jest.fn(),
    fn_on_ready: jest.fn(),
}));
jest.mock('../../../../js/state/session.js', () => ({
    // plain fns — CRA's resetMocks:true strips jest.fn factory impls
    fn_getAndruavUnitList: () => null,
    fn_getAndruavFacade: () => mockFacade,
}));
jest.mock('../../../../js/plan/js_opDeploy.js', () => ({
    js_opDeploy: {
        fn_binding: () => (mockVehicle !== null ? { scout: ['UAV_1'] } : {}),
        fn_vehicleByParty: () => mockVehicle,
    },
}));

const OP_BASE = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'lib_test',
    roles: { scout: { count: 1, vehicle: 'copter', requires: ['camera'] } },
    missions: {
        scout: {
            main: {
                trigger: 'op.start', end: 'hold',
                steps: [{ id: 't', nav: 'takeoff', alt: 30 }],
            },
        },
    },
};

/** a user-saved mission template doc as the cloud row's `data`. */
const USER_TPL_DOC = {
    fileType: 'de_template',
    schema: 'de.template/1',
    kind: 'mission',
    id: 'my_hold',
    title: 'My hold',
    role: 'scout',
    vehicle: 'copter',
    params: { alt_m: { type: 'number', default: 55 } },
    body: {
        trigger: 'manual',
        steps: [
            { id: 't', nav: 'takeoff', alt: '{{alt_m}}' },
            { id: 'h', nav: 'loiter', pos: [30.1, 31.1, 55], unlim: true },
        ],
        end: 'hold',
    },
};

/** MP-0341 — a saved home_guard-style op template (rover ×1, copter ×1;
 *  the copter's warn mission does sound.say). */
const HOME_GUARD_TPL = {
    fileType: 'de_template',
    schema: 'de.template/1',
    kind: 'operation',
    id: 'home_guard',
    title: 'Home guard',
    body: {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'home_guard',
        roles: {
            guard_rover: { count: 1, vehicle: 'rover', requires: ['camera'] },
            drone_guard: { count: 1, vehicle: 'copter', requires: ['camera'] },
        },
        missions: {
            guard_rover: { watch: { trigger: 'op.start', end: 'hold',
                steps: [{ id: 'snap', do: 'camera.capture' }] } },
            drone_guard: {
                patrol: { trigger: 'op.start', end: 'rtl', steps: [
                    { id: 't', nav: 'takeoff', alt: 30 },
                    { id: 'r', nav: 'rtl' }] },
                warn: { trigger: 'manual', end: 'hold',
                    steps: [{ id: 'say', do: 'sound.say' }] },
            },
        },
    },
};

/** fleets for the fits-my-fleet badge — the second drops 'sound'. */
const FLEET_OK = {
    fileType: 'de_fleet', schema: 'de.fleet/1',
    units: {
        yard_bot: { vehicle: 'rover', caps: { camera: { actions: ['capture'] } } },
        sky_one: { vehicle: 'copter', caps: {
            camera: { actions: ['capture'] },
            sound: { actions: ['say'] },
        } },
    },
};
const FLEET_NO_SOUND = {
    fileType: 'de_fleet', schema: 'de.fleet/1',
    units: {
        yard_bot: { vehicle: 'rover', caps: { camera: { actions: ['capture'] } } },
        sky_one: { vehicle: 'copter', caps: { camera: { actions: ['capture'] } } },
    },
};

const m_roots = [];

function renderLib() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssLibraryView />); });
    return { view, root };
}

const INPUT_SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;

function fn_type(p_el, p_v) {
    act(() => {
        INPUT_SETTER.call(p_el, p_v);
        p_el.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
function fn_click(p_el) {
    act(() => { p_el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}
function fn_cards(view) {
    return [...view.querySelectorAll('[data-role="lib-card"]')];
}
function fn_card(view, p_id) {
    return fn_cards(view).find((c) => c.getAttribute('data-tpl') === p_id);
}

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
        js_operation.fn_clear();
        js_opStore.fn_dispatch({ type: 'reset' });
    });
    document.body.innerHTML = '';
    window.localStorage.clear();
    mockFacade = null;
    mockVehicle = null;
});

describe('ClssLibraryView', () => {
    test('renders the toolbar and all 14 built-ins', () => {
        const { view } = renderLib();
        expect(view.querySelector('[data-role="lib-search"]')).not.toBeNull();
        expect(view.querySelector('[data-role="lib-tag"]')).not.toBeNull();
        expect(view.querySelector('[data-role="lib-src"]')).not.toBeNull();
        expect(fn_cards(view)).toHaveLength(14);
        // mission + operation kind badges both present
        const kinds = fn_cards(view).map((c) => c.querySelector('[data-role="lib-kind"]').textContent);
        expect(kinds.filter((k) => k === 'mission').length).toBe(10);
        expect(kinds.filter((k) => k === 'operation').length).toBe(4);
    });

    test('Custom operation creates a blank named operation', () => {
        const { view } = renderLib();
        fn_type(view.querySelector('[data-role="lib-search"]'), 'no_such_template');
        fn_click(view.querySelector('[data-role="lib-custom"]'));
        fn_type(view.querySelector('[data-role="lib-custom-name"]'), 'Bad Name');
        fn_click(view.querySelector('[data-role="lib-custom-create"]'));
        expect(view.querySelector('[data-role="lib-error"]')).not.toBeNull();
        expect(js_opStore.fn_getSnapshot().op).toBeNull();

        fn_type(view.querySelector('[data-role="lib-custom-name"]'), 'night_watch');
        fn_click(view.querySelector('[data-role="lib-custom-create"]'));
        const c_snap = js_opStore.fn_getSnapshot();
        expect(c_snap.op.op).toBe('night_watch');
        expect(c_snap.op.roles).toBeUndefined();
        expect(c_snap.file.name).toBe('night_watch');
    });

    test('search narrows the list', () => {
        const { view } = renderLib();
        fn_type(view.querySelector('[data-role="lib-search"]'), 'sdr');
        const ids = fn_cards(view).map((c) => c.getAttribute('data-tpl'));
        expect(ids).toContain('sdr_mast_watch');
        expect(ids).not.toContain('lawnmower_search');
    });

    test('selecting a mission template shows params; insert lands in the store, undo removes', () => {
        const { view } = renderLib();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BASE), 't.deop'); });
        fn_click(fn_card(view, 'relay_hold'));
        const detail = view.querySelector('[data-role="lib-detail"]');
        expect(detail.textContent).toContain('Relay hold');
        // the param form: alt_m/r_m number inputs + the geo triple
        const params = [...detail.querySelectorAll('[data-role="tpl-param"]')];
        expect(params.map((p) => p.getAttribute('data-param')).sort())
            .toEqual(['alt_m', 'pos', 'r_m']);
        // the role picker defaults to the template's suggested role
        const roleSel = detail.querySelector('[data-role="lib-role"]');
        expect(roleSel.value).toBe('relay');
        fn_click(detail.querySelector('[data-role="lib-insert"]'));
        const op = js_opStore.fn_getSnapshot().op;
        expect(op.roles.relay).toBeDefined();
        const m = op.missions.relay.relay_hold;
        expect(m).toBeDefined();
        expect(m.meta.template_id).toBe('relay_hold');
        expect(m.steps[0].alt).toBe(80);
        expect(m.steps[1].pos).toEqual([-35.363, 149.165, 80]);
        // one commit = one undo step
        act(() => { js_opStore.fn_dispatch({ type: 'undo' }); });
        expect(js_opStore.fn_getSnapshot().op.missions.relay).toBeUndefined();
        expect(js_opStore.fn_getSnapshot().op.roles.relay).toBeUndefined();
    });

    test('param override flows into the inserted mission', () => {
        const { view } = renderLib();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BASE), 't.deop'); });
        fn_click(fn_card(view, 'relay_hold'));
        const detail = view.querySelector('[data-role="lib-detail"]');
        const altInput = [...detail.querySelectorAll('[data-role="tpl-param"]')]
            .find((p) => p.getAttribute('data-param') === 'alt_m');
        fn_type(altInput, '120');
        fn_click(detail.querySelector('[data-role="lib-insert"]'));
        const m = js_opStore.fn_getSnapshot().op.missions.relay.relay_hold;
        expect(m.steps[0].alt).toBe(120);
    });

    test('a missing geo axis flags the field on the failed insert', () => {
        const { view } = renderLib();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BASE), 't.deop'); });
        fn_click(fn_card(view, 'relay_hold'));
        const detail = view.querySelector('[data-role="lib-detail"]');
        // clear the alt axis — the 'wp'/'loiter' steps require [lat,lng,alt]
        const altAxis = detail.querySelector('[data-param="pos"] [data-axis="2"]');
        fn_type(altAxis, '');
        fn_click(detail.querySelector('[data-role="lib-insert"]'));
        expect(detail.querySelector('[data-role="lib-error"]')).not.toBeNull();
        expect(js_opStore.fn_getSnapshot().op.missions.relay).toBeUndefined();
        // only the empty axis is flagged, not the whole triple
        expect(altAxis.classList.contains('is-invalid')).toBe(true);
        expect(detail.querySelector('[data-param="pos"] [data-axis="0"]')
            .classList.contains('is-invalid')).toBe(false);
        // an edit clears the flag; the retry then lands
        fn_type(altAxis, '80');
        expect(altAxis.classList.contains('is-invalid')).toBe(false);
        fn_click(detail.querySelector('[data-role="lib-insert"]'));
        expect(js_opStore.fn_getSnapshot().op.missions.relay.relay_hold).toBeDefined();
        expect(detail.querySelector('[data-role="lib-error"]')).toBeNull();
    });

    test('an operation template replaces the document through newFromTemplate', () => {
        const { view } = renderLib();
        fn_click(fn_card(view, 'survey_solo'));
        const detail = view.querySelector('[data-role="lib-detail"]');
        expect(detail.querySelector('[data-role="lib-insert"]').textContent).toContain('New operation');
        fn_click(detail.querySelector('[data-role="lib-insert"]'));
        const op = js_opStore.fn_getSnapshot().op;
        expect(op.op).toBe('survey_solo');
        expect(op.roles.survey).toBeDefined();
        expect(op.missions.survey.grid.pattern).toBeUndefined();
        expect(op.missions.survey.grid.steps[1].pattern).toBe('survey');
    });

    test('fits-role filter hides templates the bound role cannot run', () => {
        mockVehicle = {
            vehicleClass: 'copter',
            caps: { sdr: { owner: 'm1' } },   // no camera
        };
        const { view } = renderLib();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BASE), 't.deop'); });
        // pick the scout role so the fit target is bound
        act(() => { js_opStore.fn_dispatch({ type: 'select', selection: { role: 'scout' } }); });
        const box = view.querySelector('[data-role="lib-fits"]');
        act(() => { box.click(); });
        const ids = fn_cards(view).map((c) => c.getAttribute('data-tpl'));
        // sdr_mast_watch needs sdr (present) + static vehicle — the role is
        // copter so it fails vehicle_mismatch; wait_for_team needs nothing
        expect(ids).toContain('wait_for_team');
        expect(ids).not.toContain('lawnmower_search');   // needs camera
    });

    test('fit badges stay pinned to the real selected role across template clicks', () => {
        mockVehicle = {
            vehicleClass: 'copter',
            caps: { sdr: { owner: 'm1' } },   // scout's unit has sdr, no camera
        };
        const { view } = renderLib();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BASE), 't.deop'); });
        act(() => { js_opStore.fn_dispatch({ type: 'select', selection: { role: 'scout' } }); });
        // lawnmower_search needs 'camera' — the bound scout unit lacks it
        expect(fn_card(view, 'lawnmower_search')
            .querySelector('[data-role="lib-unfit"]')).not.toBeNull();
        // clicking a template whose suggested role ('sdr_mast') is not an op
        // role must not clear/recompute verdicts a click late
        fn_click(fn_card(view, 'sdr_mast_watch'));
        expect(fn_card(view, 'lawnmower_search')
            .querySelector('[data-role="lib-unfit"]')).not.toBeNull();
        // sdr_mast_watch itself: sdr cap is present but vehicle 'static' != 'copter'
        expect(fn_card(view, 'sdr_mast_watch')
            .querySelector('[data-role="lib-unfit"]')).not.toBeNull();
    });

    test('unbound role evaluates needs against role.requires', () => {
        // no binding — mockVehicle stays null so fn_binding returns {}
        const { view } = renderLib();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BASE), 't.deop'); });
        act(() => { js_opStore.fn_dispatch({ type: 'select', selection: { role: 'scout' } }); });
        // scout requires ['camera']: lawnmower (needs camera) fits; sdr_mast_watch doesn't
        expect(fn_card(view, 'lawnmower_search')
            .querySelector('[data-role="lib-unfit"]')).toBeNull();
        expect(fn_card(view, 'sdr_mast_watch')
            .querySelector('[data-role="lib-unfit"]')).not.toBeNull();
    });

    test('cloud listing -> stub card -> load -> insert', () => {
        const c_calls = { listRq: null, loadRq: null };
        mockFacade = {
            API_listMissions: (o) => { c_calls.listRq = o.rq; },
            API_loadMission: (u, id, o) => { c_calls.loadRq = o.rq; c_calls.loadId = id; },
        };
        const { view } = renderLib();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BASE), 't.deop'); });
        // the list reply: one template row + one plain op row (filtered out)
        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_Mission_Loaded, {
                list: true, rq: c_calls.listRq,
                missions: [
                    { missionId: 'row1', name: 'My hold', kind: 'de_operation', version: 3,
                        meta: { template: true, tkind: 'mission', template_id: 'my_hold', title: 'My hold', tags: ['mine'], needs: [] } },
                    { missionId: 'row2', name: 'Plain op', kind: 'de_operation', version: 1, meta: {} },
                ],
            });
        });
        const card = fn_card(view, 'my_hold');
        expect(card).not.toBeUndefined();
        expect(card.textContent).toContain('v3');
        // select the stub -> the component fetches the full row
        fn_click(card);
        expect(c_calls.loadId).toBe('row1');
        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_Mission_Loaded, {
                rq: c_calls.loadRq,
                mission: { missionId: 'row1', name: 'My hold', kind: 'de_operation', data: USER_TPL_DOC },
            });
        });
        const detail = view.querySelector('[data-role="lib-detail"]');
        expect(detail.textContent).toContain('My hold');
        fn_click(detail.querySelector('[data-role="lib-insert"]'));
        const m = js_opStore.fn_getSnapshot().op.missions.scout.my_hold;
        expect(m).toBeDefined();
        expect(m.meta.template_id).toBe('my_hold');
        expect(m.steps[0].alt).toBe(55);
    });

    test('save op as template posts a meta.template row', () => {
        const c_saved = {};
        mockFacade = {
            API_listMissions: (o) => { c_saved.listRq = o.rq; },
            API_saveMission: (u, id, name, data, o) => { c_saved.args = { id, name, data, o }; },
        };
        const { view } = renderLib();
        act(() => { js_operation.fn_loadFromText(JSON.stringify(OP_BASE), 't.deop'); });
        fn_click(view.querySelector('[data-role="lib-save-op"]'));
        const dlg = view.querySelector('[data-role="tpl-save-dialog"]');
        expect(dlg).not.toBeNull();
        fn_type(dlg.querySelector('[data-role="tpl-id"]'), 'my_op_tpl');
        fn_type(dlg.querySelector('[data-role="tpl-title"]'), 'My op template');
        fn_click(dlg.querySelector('[data-role="tpl-save-go"]'));
        expect(c_saved.args).toBeDefined();
        expect(c_saved.args.id).toBeNull();            // new row
        expect(c_saved.args.name).toBe('My op template');
        expect(c_saved.args.o.kind).toBe('de_operation');
        expect(c_saved.args.o.meta.template).toBe(true);
        expect(c_saved.args.o.meta.tkind).toBe('operation');
        expect(c_saved.args.o.meta.template_id).toBe('my_op_tpl');
        expect(c_saved.args.o.meta.ver).toBe(1);
        expect(c_saved.args.data.id).toBe('my_op_tpl');
        expect(c_saved.args.data.body.op).toBe('lib_test');
    });

    /**
     * MP-0341 (MR-E2) — the operation-template card shows the derived
     * role summary and, with a saved fleet, the fits/missing badge.
     * Helper: list a stub row, select it, deliver the full doc.
     */
    function fn_loadHomeGuard(p_view, p_calls) {
        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_Mission_Loaded, {
                list: true, rq: p_calls.listRq,
                missions: [{ missionId: 'rowhg', name: 'Home guard',
                    kind: 'de_operation', version: 1,
                    meta: { template: true, tkind: 'operation',
                        template_id: 'home_guard', title: 'Home guard',
                        tags: [], needs: [] } }],
            });
        });
        fn_click(fn_card(p_view, 'home_guard'));
        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_Mission_Loaded, {
                rq: p_calls.loadRq,
                mission: { missionId: 'rowhg', name: 'Home guard',
                    kind: 'de_operation', data: HOME_GUARD_TPL },
            });
        });
    }

    test("operation template card shows 'rover ×1, copter ×1' + the fleet badge", () => {
        const c_calls = { listRq: null, loadRq: null };
        mockFacade = {
            API_listMissions: (o) => { c_calls.listRq = o.rq; },
            API_loadMission: (u, id, o) => { c_calls.loadRq = o.rq; },
        };
        fn_saveFleet(FLEET_OK);
        const { view } = renderLib();
        fn_loadHomeGuard(view, c_calls);
        const card = fn_card(view, 'home_guard');
        expect(card.querySelector('[data-role="lib-roles"]').textContent)
            .toContain('rover ×1, copter ×1');
        const badge = card.querySelector('[data-role="lib-fleet-fit"]');
        expect(badge).not.toBeNull();
        expect(badge.textContent).toContain('fits your fleet');
    });

    test('the badge flips to missing when the saved fleet lacks a used capability', () => {
        const c_calls = { listRq: null, loadRq: null };
        mockFacade = {
            API_listMissions: (o) => { c_calls.listRq = o.rq; },
            API_loadMission: (u, id, o) => { c_calls.loadRq = o.rq; },
        };
        fn_saveFleet(FLEET_NO_SOUND);
        const { view } = renderLib();
        fn_loadHomeGuard(view, c_calls);
        const badge = fn_card(view, 'home_guard')
            .querySelector('[data-role="lib-fleet-fit"]');
        expect(badge).not.toBeNull();
        // fn_fitFleet names the missing ns + the step that needs it
        expect(badge.textContent).toContain('sound');
        expect(badge.textContent).toContain('warn.say');
    });

    test('re-rendering without a catalog or fleet change does not re-run fn_fitFleet', () => {
        const c_calls = { listRq: null, loadRq: null };
        mockFacade = {
            API_listMissions: (o) => { c_calls.listRq = o.rq; },
            API_loadMission: (u, id, o) => { c_calls.loadRq = o.rq; },
        };
        fn_saveFleet(FLEET_OK);
        const { view, root } = renderLib();
        fn_loadHomeGuard(view, c_calls);
        // MP-0345 — the saved-fleet read caches on the stored text, so
        // the badge memo holds across renders that change nothing
        const fitSpy = jest.spyOn(js_fit, 'fn_fitFleet');
        try {
            act(() => { root.render(<ClssLibraryView />); });
            act(() => { root.render(<ClssLibraryView />); });
            expect(fitSpy).not.toHaveBeenCalled();
        } finally {
            fitSpy.mockRestore();
        }
    });

    test('saving or clearing the fleet updates the badges on the next render', () => {
        const c_calls = { listRq: null, loadRq: null };
        mockFacade = {
            API_listMissions: (o) => { c_calls.listRq = o.rq; },
            API_loadMission: (u, id, o) => { c_calls.loadRq = o.rq; },
        };
        fn_saveFleet(FLEET_OK);
        const { view, root } = renderLib();
        fn_loadHomeGuard(view, c_calls);
        expect(fn_card(view, 'home_guard')
            .querySelector('[data-role="lib-fleet-fit"]').textContent)
            .toContain('fits your fleet');
        // a different fleet re-parses and the badge flips
        act(() => { fn_saveFleet(FLEET_NO_SOUND); });
        act(() => { root.render(<ClssLibraryView />); });
        expect(fn_card(view, 'home_guard')
            .querySelector('[data-role="lib-fleet-fit"]').textContent)
            .toContain('sound');
        // clearing drops the badge entirely
        act(() => { fn_clearSavedFleet(); });
        act(() => { root.render(<ClssLibraryView />); });
        expect(fn_card(view, 'home_guard')
            .querySelector('[data-role="lib-fleet-fit"]')).toBeNull();
    });

    /**
     * MP-0506 — the fleet section's airframe editor: one row per saved
     * unit; an edit writes the numbers into the de.fleet/1 doc and
     * fn_parseFleet reads them back.
     */
    test('the fleet editor writes airframe numbers into the saved de.fleet/1', () => {
        fn_saveFleet({
            fileType: 'de_fleet', schema: 'de.fleet/1',
            units: {
                sky_one: { vehicle: 'copter', caps: {}, party: 'UAV_1' },
                yard_bot: { vehicle: 'rover', caps: {} },
            },
        });
        const { view } = renderLib();
        const c_section = view.querySelector('[data-role="lib-fleet"]');
        expect(c_section).not.toBeNull();
        const c_row = c_section.querySelector('[data-role="lib-fleet-unit"][data-unit="sky_one"]');
        expect(c_row).not.toBeNull();
        // no profile yet — the inputs start empty
        expect(c_row.querySelector('[data-field="endurance_s"]').value).toBe('');
        fn_type(c_row.querySelector('[data-field="endurance_s"]'), '600');
        fn_type(c_row.querySelector('[data-field="reserve_pct"]'), '30');
        fn_type(c_row.querySelector('[data-field="cruise_mps"]'), '7');
        // the stored doc carries the numbers; untouched fields kept the
        // class defaults the editor seeded
        const c_saved = fn_savedFleet();
        const c_af = c_saved.units.sky_one.airframe;
        expect(c_af.endurance_s).toBe(600);
        expect(c_af.reserve_pct).toBe(0.3);
        expect(c_af.cruise_mps).toBe(7);
        expect(c_af.climb_mps).toBe(2.5);
        expect(c_af.cls).toBe('copter');
        // fn_parseFleet reads the written doc back verbatim
        const c_parsed = fn_parseFleet(JSON.parse(window.localStorage.getItem('de_fleet_v1')));
        expect(c_parsed.ok).toBe(true);
        expect(c_parsed.fleet.units.sky_one.airframe.endurance_s).toBe(600);
        expect(c_parsed.fleet.units.sky_one.airframe.reserve_pct).toBe(0.3);
        // the other unit is untouched
        expect(c_parsed.fleet.units.yard_bot.airframe).toBeUndefined();
    });
});

describe('fn_fitPolyParams — a map-closed ring fits its use', () => {
    // the map's polygon capture repeats the first point (bug report: a
    // survey area drawn and closed on the map failed "SIMPLE polygon")
    const C_RING = [
        [22.170317206007137, 40.16907888152317],
        [22.117541735898875, 40.178699162820266],
        [22.095281093122725, 40.09555244589536],
        [22.15887360353369, 40.09967542359412],
    ];
    const C_CLOSED = [...C_RING, [...C_RING[0]]];

    test('a survey area drops the repeated closing point and the op builds', () => {
        const c_fit = fn_fitPolyParams(surveySolo, { area: C_CLOSED });
        expect(c_fit.area).toEqual(C_RING);
        const c_r = fn_newOperationFromTemplate(surveySolo, c_fit, { skipVerify: true });
        expect((c_r.errors ?? []).map((e) => e.message ?? e)).not.toContainEqual(
            expect.stringContaining('SIMPLE polygon'));
    });

    test('a perimeter path keeps (or gets) its return-to-start point', () => {
        expect(fn_fitPolyParams(perimeterPatrol, { perimeter: C_CLOSED }).perimeter).toEqual(C_CLOSED);
        expect(fn_fitPolyParams(perimeterPatrol, { perimeter: C_RING }).perimeter).toEqual(C_CLOSED);
    });
});
