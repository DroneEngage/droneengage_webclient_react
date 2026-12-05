/**
 * WC-0078 — the replay target strip + map target marker consume the
 * merged journal model. The fixture uses the supervisor's real journal
 * shape: WM_NEW/WM_STATE are NOTE lines whose text starts with WM_*.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import L from 'leaflet';
import { ClssReplayView } from '../jsc_replay_view.jsx';
import { ClssRunTargets } from '../jsc_run_targets.jsx';
import { js_replayStore } from '../../../../js/fleet/js_replayStore.js';
import { js_replayCollect } from '../../../../js/fleet/js_replayCollect.js';
import { js_leafletmap } from '../../../../js/maps/js_leafletmap.js';
import { fn_mergeReplay } from '../../../../js/core/mission/replay/merge';
import FIXTURE from '../../../../js/core/mission/replay/test/__fixtures__/confirmed_target.journal.json';

jest.mock('leaflet', () => {
    const fn_layer = (p_kind, p_latlng, p_options) => ({
        kind: p_kind,
        latlng: p_latlng,
        options: p_options,
        tooltip: '',
        addTo(p_map) {
            this.map = p_map;
            if (Array.isArray(p_map.layers) !== true) p_map.layers = [];
            p_map.layers.push(this);
            return this;
        },
        remove() {
            if (this.map !== null && this.map !== undefined &&
                Array.isArray(this.map.layers) === true) {
                const i = this.map.layers.indexOf(this);
                if (i >= 0) this.map.layers.splice(i, 1);
            }
        },
        bindTooltip(p_text) { this.tooltip = p_text; return this; },
        setTooltipContent(p_text) { this.tooltip = p_text; },
        setLatLng(p_latlng) { this.latlng = p_latlng; },
        setLatLngs(p_latlngs) { this.latlngs = p_latlngs; },
        setIcon(p_icon) { this.icon = p_icon; },
    });
    // CRA resets jest mock implementations before each test; these plain
    // recorders keep their behaviour and still expose the calls.
    const fn_spy = (p_impl) => {
        const fn = (...args) => {
            fn.calls.push(args);
            return p_impl(...args);
        };
        fn.calls = [];
        return fn;
    };
    return {
        polyline: fn_spy((latlng, options) => fn_layer('polyline', latlng, options)),
        marker: fn_spy((latlng, options) => fn_layer('marker', latlng, options)),
        circleMarker: fn_spy((latlng, options) => fn_layer('circleMarker', latlng, options)),
        divIcon: fn_spy((options) => options),
    };
});

jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: {
        m_Map: { layers: [] },
        fn_PanTo_latlng: jest.fn(),
    },
}));

jest.mock('../../../../js/fleet/js_replayCollect.js', () => {
    const listeners = new Set();
    const collect = {
        m_model: null,
        m_units: [],
        m_v: 0,
        fn_seed(p_model, p_units) {
            this.m_model = p_model;
            this.m_units = p_units;
            this.m_v += 1;
            for (const fn of listeners) fn();
        },
        fn_subscribe(p_listener) {
            listeners.add(p_listener);
            return () => listeners.delete(p_listener);
        },
        fn_getSnapshot() { return { v: this.m_v }; },
        fn_model() { return this.m_model; },
        fn_units() { return this.m_units; },
        fn_jobRuns() { return []; },
        fn_cloudRuns() { return []; },
        fn_runGraph() { return null; },
        fn_runGraphRow() { return null; },
        fn_opGraphFor() { return null; },
        fn_collect() {},
        fn_listCloud() {},
        fn_loadCloud() {},
        fn_retry() {},
    };
    return { js_replayCollect: collect };
});

jest.mock('../../../../js/fleet/js_runStore.js', () => ({
    js_runStore: {
        fn_subscribe: () => () => {},
        fn_runs: () => [],
    },
}));

jest.mock('../../../../js/fleet/js_gcsJournal.js', () => ({
    js_gcsJournal: { fn_runs: () => [] },
}));

jest.mock('../../../../js/fleet/js_operatorActions.js', () => ({
    js_operatorActions: { fn_decideTarget: jest.fn() },
}));

jest.mock('../../../../js/app/js_main.js', () => ({
    fn_do_modal_confirmation: jest.fn(),
}));

jest.mock('../jsc_run_banner.jsx', () => ({
    ClssRunBanner: () => null,
    fn_runElapsedText: () => '00:00',
}));
jest.mock('../jsc_run_timeline.jsx', () => ({
    ClssRunTimeline: () => null,
}));
jest.mock('../jsc_run_cards.jsx', () => ({
    ClssRunCards: () => null,
}));
jest.mock('../jsc_collab_diagram.jsx', () => ({
    ClssCollabDiagram: { fn_staticSvg: () => '' },
}));

const m_roots = [];

function fn_fixtureModel() {
    return fn_mergeReplay([{
        unit: FIXTURE.unit,
        name: FIXTURE.unit,
        role: FIXTURE.role,
        lines: FIXTURE.lines,
    }], FIXTURE.run, FIXTURE.op);
}

function fn_seed() {
    const model = fn_fixtureModel();
    js_replayCollect.fn_seed(model, [{
        party: FIXTURE.unit,
        role: FIXTURE.role,
        name: FIXTURE.unit,
        state: 'ready',
        source: 'test',
        lines: FIXTURE.lines,
    }]);
    js_replayStore.fn_setRun(FIXTURE.run);
    return model;
}

function renderView() {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssReplayView p_active={true} />); });
    return { view, root };
}

beforeEach(() => {
    js_leafletmap.m_Map.layers = [];
    L.circleMarker.calls.length = 0;
    act(() => {
        js_replayStore.fn_setRun('');
        js_replayCollect.fn_seed(null, []);
    });
});

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
        js_replayStore.fn_setRun('');
        js_replayCollect.fn_seed(null, []);
    });
    document.body.innerHTML = '';
});

describe('WC-0078 replay targets', () => {
    test('a journal fixture with a confirmed target lists it in the replay target strip', () => {
        const model = fn_fixtureModel();
        expect(model.targets.get('person_1')).toBeDefined();
        act(() => { fn_seed(); });
        const { view } = renderView();
        const row = view.querySelector('[data-role="run-target"][data-tid="person_1"]');
        expect(row).not.toBeNull();
        expect(row.textContent).toContain('person');
        expect(row.textContent).toContain('confirmed');
        expect(row.textContent).toContain('30.12346,31.76543');
        // replay never offers live target decisions
        expect(row.querySelector('[data-role="run-target-confirm"]')).toBeNull();
        expect(row.querySelector('[data-role="run-target-dismiss"]')).toBeNull();
    });

    test('the live target strip keeps its candidate decisions', () => {
        const view = document.createElement('div');
        document.body.appendChild(view);
        const root = createRoot(view);
        m_roots.push(root);
        act(() => {
            root.render(<ClssRunTargets p_run={{
                run_id: 'run-live',
                targets: [{
                    tid: 'live_1', cls: 'person', st: 'candidate',
                    conf: 0.7, pos: [30.1, 31.1],
                }],
            }} />);
        });
        const row = view.querySelector('[data-role="run-target"][data-tid="live_1"]');
        expect(row).not.toBeNull();
        expect(row.querySelector('[data-role="run-target-confirm"]')).not.toBeNull();
        expect(row.querySelector('[data-role="run-target-dismiss"]')).not.toBeNull();
    });

    test('the replay map draws the target marker at the journal position', () => {
        act(() => { fn_seed(); });
        renderView();
        const call = L.circleMarker.calls.find((c) =>
            Array.isArray(c[0]) &&
            Math.abs(c[0][0] - 30.1234567) < 0.0000001 &&
            Math.abs(c[0][1] - 31.7654321) < 0.0000001);
        expect(call).toBeDefined();
    });
});
