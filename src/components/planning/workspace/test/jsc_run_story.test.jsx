/**
 * TASK-SG-07 — the RunGraph narrative (fn_storyBeats: beats in time
 * order, 'waited Ns', grey placeholder causes with candidates), the
 * timeline's sequence-diagram geometry (fn_storyEdges: lane-to-lane
 * arrows, dashed inferred, grey stubs, switch markers) and
 * ClssRunStory's render: filters, beat-click seek + lane flash, and
 * cause-link jump.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import {
    ClssRunStory, fn_storyBarInk, fn_storyBeats, fn_storyBeatText,
    fn_storyEdges, fn_storyLaneLabels,
} from '../jsc_run_story.jsx';

const T0 = 1_700_000_000_000;

function fn_node(p_id, p_kind, p_unit, p_t, p_extra) {
    return {
        id: p_id, kind: p_kind, unit: p_unit, role: '', tmpl: null,
        // point nodes close on their instant like the builder emits
        // them; open spans pass t_close: null in p_extra
        t_open: p_t, t_close: p_t, state: 'done', observed: true,
        seen_by: [p_unit].filter((u) => u !== '' && u !== '?'),
        ...(p_extra ?? {}),
    };
}

/* the SAR-shaped fixture: s1 emits drop.ready; s3's gate w2 waits 19 s
 * then releases on it; w4 releases on an unobserved producer; s1
 * switches search -> return on the same envelope; an undelivered copy
 * leaves a grey consumer stub. */
const GRAPH = {
    schema: 'de.rungraph/1', gen: 1, run: 'r-story',
    t0: T0, t1: T0 + 80_000,
    divergence: [],
    nodes: {
        's1/search#1': fn_node('s1/search#1', 'mission', 's1', T0, {
            state: 'done', t_close: T0 + 70_000, act: 1, mission: 'search',
            label: 'search',
        }),
        'env/e7': fn_node('env/e7', 'emit', 's1', T0 + 22_000, {
            event: 'drop.ready', env: 'e7', seen_by: ['s1', 's3'],
        }),
        'env/e8': fn_node('env/e8', 'emit', 's1', T0 + 40_000, {
            event: 'task.done', env: 'e8', seen_by: ['s1', 's3'],
        }),
        's3/sweep#1': fn_node('s3/sweep#1', 'mission', 's3', T0, {
            act: 1, mission: 'sweep', label: 'sweep', state: 'active',
            t_close: null,
        }),
        's3/sweep#1/w2': fn_node('s3/sweep#1/w2', 'step', 's3', T0 + 41_000, {
            t_close: T0 + 60_000, act: 1, mission: 'sweep', step: 'w2',
            label: 'w2',
        }),
        's3/sweep#1/w4': fn_node('s3/sweep#1/w4', 'step', 's3', T0 + 50_000, {
            t_close: T0 + 55_000, act: 1, mission: 'sweep', step: 'w4',
            label: 'w4',
        }),
        '?emit/spot.done/x': fn_node('?emit/spot.done/x', '?', '?', T0 + 55_000, {
            observed: false, event: 'spot.done', candidates: ['s1', 's2'],
            seen_by: ['s3'],
        }),
        's1/return#1': fn_node('s1/return#1', 'mission', 's1', T0 + 70_000, {
            state: 'active', act: 1, mission: 'return', label: 'return',
            t_close: null,
        }),
        '?consume/s9/x': fn_node('?consume/s9/x', '?', '?', T0 + 62_000, {
            observed: false, candidates: ['s9'], seen_by: ['s1'],
        }),
    },
    edges: [
        { kind: 'fired', from: 'env/e7', to: 's3/sweep#1/w2', t_ms: T0 + 60_000,
            seen_by: ['s3'], event: 'drop.ready', env: 'e7', released: true },
        { kind: 'fired', from: 'env/e7', to: 's3/sweep#1/w2', t_ms: T0 + 58_000,
            seen_by: ['s3'], event: 'drop.ready', env: 'e7', late: true },
        { kind: 'fired', from: '?emit/spot.done/x', to: 's3/sweep#1/w4',
            t_ms: T0 + 55_000, seen_by: ['s3'], event: 'spot.done',
            released: true },
        { kind: 'fired', from: 'env/e7', to: '?consume/s9/x',
            t_ms: T0 + 62_000, seen_by: ['s1'], event: 'drop.ready',
            env: 'e7' },
        { kind: 'switch', from: 's1/search#1', to: 's1/return#1',
            t_ms: T0 + 70_000, seen_by: ['s1'], cause: 'env/e7',
            event: 'drop.ready' },
    ],
    deliveries: [
        // e7's latch on s3 — where the response link starts
        { t_ms: T0 + 22_050, src: 's1', dst: 's3', event: 'drop.ready',
            env: 'e7', via: 'received' },
        // task.done reached s3 but released nothing — no link
        { t_ms: T0 + 45_000, src: 's1', dst: 's3', event: 'task.done',
            env: 'e8', via: 'received' },
        // addressed but never latched — no action, no arrow
        { t_ms: T0 + 46_000, src: 's1', dst: 's9', event: 'task.done',
            env: 'e9', via: 'addressed' },
        // a 'self'-sourced latch — no lane on the source end
        { t_ms: T0 + 47_000, src: 'self', dst: 's3', event: 'sys.target_new',
            via: 'received' },
    ],
};

const m_roots = [];
const INPUT_SETTER = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype, 'value').set;

function renderStory(p_props) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssRunStory {...p_props} />); });
    return { view, root };
}

function fn_beat(p_view, p_node) {
    return p_view.querySelector(`[data-node="${p_node}"]`);
}

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
    });
    document.body.innerHTML = '';
});

describe('fn_storyBeats — the narrative', () => {
    const c_beats = fn_storyBeats(GRAPH);
    const c_text = (p_key) => fn_storyBeatText(
        c_beats.find((b) => b.key === p_key));

    test('one beat per node, in fleet-time order', () => {
        expect(c_beats.length).toBe(Object.keys(GRAPH.nodes).length);
        for (let i = 1; i < c_beats.length; ++i) {
            expect(c_beats[i].t_ms).toBeGreaterThanOrEqual(c_beats[i - 1].t_ms);
        }
    });

    test("a released gate reads '<- event from unit' with the wait", () => {
        const c_t = c_text('s3/sweep#1/w2');
        expect(c_t).toContain('gate w2 released (waited 19s)');
        expect(c_t).toContain('<- drop.ready from s1');
        // the cause link jumps to the emit's beat
        const c_b = c_beats.find((b) => b.key === 's3/sweep#1/w2');
        const c_link = c_b.parts.find((p) => p.link === 'env/e7');
        expect(c_link).not.toBeUndefined();
        expect(c_link.text).toBe('s1');
    });

    test("a grey placeholder cause reads 'from ? (candidates s1,s2)'", () => {
        const c_b = c_beats.find((b) => b.key === 's3/sweep#1/w4');
        expect(fn_storyBeatText(c_b)).toContain(
            '<- spot.done from ? (candidates s1,s2)');
        // the placeholder is itself a grey beat
        const c_grey = c_beats.find((b) => b.key === '?emit/spot.done/x');
        expect(c_grey.grey).toBe(true);
        expect(fn_storyBeatText(c_grey)).toContain('(candidates s1,s2)');
    });

    test('a mission switch links cause and predecessor', () => {
        const c_b = c_beats.find((b) => b.key === 's1/return#1');
        expect(fn_storyBeatText(c_b)).toContain('switched from mission search');
        expect(fn_storyBeatText(c_b)).toContain('(cause drop.ready)');
        expect(c_b.parts.some((p) => p.link === 's1/search#1')).toBe(true);
        expect(c_b.parts.some((p) => p.link === 'env/e7')).toBe(true);
    });

    test('the emit beat links its consumers', () => {
        const c_b = c_beats.find((b) => b.key === 'env/e7');
        expect(fn_storyBeatText(c_b)).toContain('emit drop.ready');
        expect(c_b.parts.some((p) => p.link === 's3/sweep#1/w2')).toBe(true);
        // the undelivered consumer reads '-> ? (candidates s9)'
        expect(fn_storyBeatText(c_b)).toContain('-> ? (candidates s9)');
    });

    test('null graph -> no beats', () => {
        expect(fn_storyBeats(null)).toEqual([]);
    });
});

describe('fn_storyEdges — the sequence-diagram geometry', () => {
    const c_laneY = new Map([['s1', 15], ['s3', 49]]);
    const c_x = (t) => (t - T0) / 100;     // 1 s -> 10 px
    const c_edges = fn_storyEdges(GRAPH, c_laneY, c_x, T0, T0 + 90_000);

    test('a cross-unit reaction is a response link from the receiver ' +
        'back to the source', () => {
        // s3 latched s1's drop.ready (22.05 s) and acted on it: the link
        // runs from s3's lane at the latch up to s1's lane at the emit
        const c_r = c_edges.filter((e) => e.kind === 'response');
        expect(c_r.length).toBe(1);
        expect(Math.abs(c_r[0].x1 - 220.5)).toBeLessThan(0.01);
        expect(c_r[0].y1).toBe(49);
        expect(Math.abs(c_r[0].x2 - 220)).toBeLessThan(0.01);
        expect(c_r[0].y2).toBe(15);
        expect(c_r[0].grey).toBe(false);
        expect(c_r[0].title).toBe('s3 acted on drop.ready from s1');
        // the releasing fired edge is not drawn a second time
        expect(c_edges.some((e) => e.kind === 'arrow' &&
            Math.abs(e.x2 - 600) < 0.01)).toBe(false);
    });

    test('a late arrival draws dashed', () => {
        const c_late = c_edges.find((e) => e.kind === 'arrow' &&
            e.dashed === true);
        expect(c_late).not.toBeUndefined();
        expect(Math.abs(c_late.x2 - 580)).toBeLessThan(0.01);
    });

    test('a placeholder end draws a grey stub', () => {
        const c_stubs = c_edges.filter((e) => e.kind === 'stub');
        // the unobserved producer -> s3 lane; the undelivered consumer
        // -> off the s1 lane
        expect(c_stubs.length).toBe(2);
        for (const s of c_stubs) {
            expect(s.grey).toBe(true);
            expect(s.dashed).toBe(true);
        }
        expect(c_stubs.some((s) => s.y2 === 49)).toBe(true);
        expect(c_stubs.some((s) => s.y1 === 15)).toBe(true);
    });

    test("a switch edge is a marker on the switching unit's lane", () => {
        const c_m = c_edges.find((e) => e.kind === 'marker');
        expect(c_m).not.toBeUndefined();
        expect(c_m.y).toBe(15);
        expect(Math.abs(c_m.x - 700)).toBeLessThan(0.01);
    });

    test('a reception nobody acted on draws nothing', () => {
        // task.done reached s3 but released nothing; addressed / 'self'
        // deliveries never draw either
        expect(c_edges.some((e) => e.kind === 'deliver')).toBe(false);
        expect(c_edges.some((e) => (e.title ?? '').includes('task.done')))
            .toBe(false);
    });

    test('without a recorded latch the link sits at the emit', () => {
        const c_g = { ...GRAPH, deliveries: [] };
        const c_r = fn_storyEdges(c_g, c_laneY, c_x, T0, T0 + 90_000)
            .find((e) => e.kind === 'response');
        expect(Math.abs(c_r.x1 - 220)).toBeLessThan(0.01);
        expect(Math.abs(c_r.x2 - 220)).toBeLessThan(0.01);
    });

    test('edges outside the window are skipped', () => {
        // only the response link (emit + latch at ~22 s) is in view
        const c_cut = fn_storyEdges(GRAPH, c_laneY, c_x, T0, T0 + 30_000);
        expect(c_cut.map((e) => e.kind)).toEqual(['response']);
        expect(fn_storyEdges(GRAPH, c_laneY, c_x, T0 + 75_000, T0 + 90_000)
            .length).toBe(0);
    });
});

describe('fn_storyLaneLabels — the beats written on the lanes', () => {
    const c_x = (t) => (t - T0) / 100;     // 1 s -> 10 px
    const c_labels = fn_storyLaneLabels(GRAPH, c_x, T0, T0 + 90_000);

    test('a span beat fills its bar: t_open -> t_close', () => {
        const c_w2 = c_labels.find((l) => l.key === 's3/sweep#1/w2');
        expect(c_w2).not.toBeUndefined();
        expect(Math.abs(c_w2.x0 - 410)).toBeLessThan(0.01);
        expect(Math.abs(c_w2.x1 - 600)).toBeLessThan(0.01);
        // an open span runs to the window edge
        const c_ret = c_labels.find((l) => l.key === 's1/return#1');
        expect(Math.abs(c_ret.x0 - 700)).toBeLessThan(0.01);
        expect(Math.abs(c_ret.x1 - 900)).toBeLessThan(0.01);
    });

    test('a point beat anchors at its instant', () => {
        const c_emit = c_labels.find((l) => l.key === 'env/e7');
        expect(c_emit).not.toBeUndefined();
        expect(Math.abs(c_emit.x0 - 220)).toBeLessThan(0.01);
        expect(c_emit.unit).toBe('s1');
        expect(c_emit.text).toContain('emit drop.ready');
    });

    test("grey '?' beats get no lane label; labels sort by x0", () => {
        expect(c_labels.some((l) => l.key === '?emit/spot.done/x'))
            .toBe(false);
        expect(c_labels.some((l) => l.key === '?consume/s9/x'))
            .toBe(false);
        for (let i = 1; i < c_labels.length; ++i) {
            expect(c_labels[i].x0).toBeGreaterThanOrEqual(
                c_labels[i - 1].x0);
        }
    });

    test('a cut window drops point beats and clips the spans', () => {
        const c_cut = fn_storyLaneLabels(GRAPH, c_x,
            T0 + 30_000, T0 + 90_000);
        expect(c_cut.some((l) => l.key === 'env/e7')).toBe(false);
        const c_w2 = c_cut.find((l) => l.key === 's3/sweep#1/w2');
        expect(c_w2).not.toBeUndefined();
        const c_search = c_cut.find((l) => l.key === 's1/search#1');
        // the bar opened before the window — clipped to the left edge
        expect(Math.abs(c_search.x0 - 300)).toBeLessThan(0.01);
        expect(Math.abs(c_search.x1 - 700)).toBeLessThan(0.01);
    });

    test('null graph -> no labels', () => {
        expect(fn_storyLaneLabels(null, c_x, T0, T0 + 90_000))
            .toEqual([]);
    });
});

describe('fn_storyBarInk — ink contrast over the bar beneath', () => {
    test('a light bar takes dark ink', () => {
        const c_ink = fn_storyBarInk('#ffee58', 0.85);
        expect(c_ink.color).toBe('#212529');
        expect(c_ink.grey).toBe('#495057');
        expect(c_ink.shadow).toContain('255,255,255');
    });

    test('a dark bar takes light ink', () => {
        const c_ink = fn_storyBarInk('#9c27b0', 0.85);
        expect(c_ink.color).toBe('#f8f9fa');
        expect(c_ink.grey).toBe('#adb5bd');
        expect(c_ink.shadow).toContain('0,0,0');
    });

    test('a faint bar blends toward the dark lane', () => {
        // the gate-hold orange at its 0.45 fill is dark enough for
        // light text even though solid #f0ad4e takes dark ink
        expect(fn_storyBarInk('#f0ad4e', 0.45).color).toBe('#f8f9fa');
        expect(fn_storyBarInk('#f0ad4e', 1).color).toBe('#212529');
    });

    test('no bar or a bad colour -> the dark-lane defaults', () => {
        expect(fn_storyBarInk(undefined, undefined).color).toBe('#f8f9fa');
        expect(fn_storyBarInk('not-a-colour', 1).color).toBe('#f8f9fa');
        expect(fn_storyBarInk('#b0bec5', undefined).color).toBe('#212529');
    });
});

describe('ClssRunStory — render + interaction', () => {
    test('renders the beats; grey beats carry the unobserved style', () => {
        const { view } = renderStory({ p_graph: GRAPH });
        const c_beats = view.querySelectorAll('[data-role="run-beat"]');
        expect(c_beats.length).toBe(Object.keys(GRAPH.nodes).length);
        const c_w2 = fn_beat(view, 's3/sweep#1/w2');
        expect(c_w2.textContent).toContain('released (waited 19s)');
        expect(c_w2.textContent).toContain('<- drop.ready from s1');
        const c_grey = fn_beat(view, '?emit/spot.done/x');
        expect(c_grey.className).toContain('de-run-story-beat-grey');
    });

    test('a beat click seeks the cursor and flashes the unit lane', () => {
        const c_seeks = [];
        const c_flashes = [];
        const { view } = renderStory({
            p_graph: GRAPH,
            p_onSeek: (t) => c_seeks.push(t),
            p_onFlashUnit: (u) => c_flashes.push(u),
        });
        act(() => {
            fn_beat(view, 's3/sweep#1/w2').dispatchEvent(
                new MouseEvent('click', { bubbles: true }));
        });
        expect(c_seeks).toEqual([T0 + 60_000]);
        expect(c_flashes).toEqual(['s3']);
    });

    test('a cause-link click jumps to that beat without seeking', () => {
        const c_seeks = [];
        const { view } = renderStory({
            p_graph: GRAPH, p_onSeek: (t) => c_seeks.push(t),
        });
        const c_link = fn_beat(view, 's3/sweep#1/w2')
            .querySelector('[data-role="run-beat-link"][data-target="env/e7"]');
        expect(c_link).not.toBeNull();
        act(() => {
            c_link.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(c_seeks).toEqual([]);
        expect(fn_beat(view, 'env/e7').className).toContain('de-run-story-jump');
    });

    test('the unit and text filters narrow the beats', () => {
        const { view } = renderStory({ p_graph: GRAPH });
        const c_sel = view.querySelector('[data-role="run-story-unit"]');
        act(() => {
            c_sel.value = 's3';
            c_sel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(view.querySelectorAll('[data-role="run-beat"]').length).toBe(3);
        const c_input = view.querySelector('[data-role="run-story-text"]');
        act(() => {
            // the native setter — React's value tracker ignores a plain
            // .value write and the 'input' event would read a no-change
            INPUT_SETTER.call(c_input, 'spot.done');
            c_input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(view.querySelectorAll('[data-role="run-beat"]').length).toBe(1);
    });

    test('empty graph renders the empty state', () => {
        const { view } = renderStory({ p_graph: null });
        expect(view.querySelector('[data-role="run-story-empty"]')).not.toBeNull();
    });
});
