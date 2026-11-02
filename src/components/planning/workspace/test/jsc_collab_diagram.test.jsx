/**
 * TASK-CS-03 — ClssCollabDiagram render test.
 *
 * The component is a pure render of (CollabGraph, times, cursor):
 *   - a cursor before the first time leaves every arrow unformed;
 *     stepping past message n forms exactly the messages at t <= cursor
 *     (asserted through data-state),
 *   - actor positions never depend on the cursor,
 *   - null-time messages render 'unknown' (grey dashed, no comet),
 *     dead messages 'dead', a click calls fn_onSelect with the id,
 *   - live mode renders nothing past the cursor,
 *   - prefers-reduced-motion renders no comet,
 *   - A->B and B->A arrows between a pair bend to opposite sides.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssCollabDiagram } from '../jsc_collab_diagram.jsx';
import { compileOperation } from '../../../../js/core/mission/compile';
import { fn_opGraph } from '../../../../js/core/mission/graph/opGraph';
import { fn_collabGraph, COLLAB_ACTOR_UNKNOWN } from '../../../../js/core/mission/graph/collab';

const FS = require('fs');
const PATH = require('path');

const SAR = JSON.parse(FS.readFileSync(PATH.join(__dirname,
    '..', '..', '..', '..', 'js', 'core', 'mission', 'test',
    '__golden__', 'op_sar_forest.op.json'), 'utf8'));

function fn_graph() {
    const pkgs = {};
    for (const role of Object.keys(SAR.roles ?? {})) {
        const c = compileOperation(SAR, { role, vehicle: 'copter' });
        expect(c.ok).toBe(true);
        if (c.package !== undefined) pkgs[role] = c.package;
    }
    return fn_collabGraph(fn_opGraph(SAR, pkgs));
}

const m_roots = [];

function render(p_props) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssCollabDiagram {...p_props} />); });
    return { view, root };
}

/** message id -> index*1000 ms — formed in message order. */
function fn_times(g, extra = {}) {
    const t = {};
    g.messages.forEach((m, i) => { t[m.id] = (i + 1) * 1000; });
    return { ...t, ...extra };
}

const formed = (view) =>
    view.querySelectorAll('.cb-msg[data-state="formed"],.cb-msg[data-state="forming"]').length;

describe('ClssCollabDiagram', () => {
    test('cursor before the first time forms nothing; stepping past n forms 1..n', () => {
        const g = fn_graph();
        const times = fn_times(g);
        const n = 5;
        const { view } = render({
            p_graph: g, p_times: times, p_cursor: 0, p_showFuture: true,
        });
        expect(formed(view)).toBe(0);
        const { view: v2 } = render({
            p_graph: g, p_times: times, p_cursor: (n + 1) * 1000 - 500,
            p_showFuture: true,
        });
        const expected = g.messages.filter((m, i) => i < n && m.dead !== true).length;
        expect(formed(v2)).toBe(expected);
    });

    test('actor positions are identical for every cursor value', () => {
        const g = fn_graph();
        const times = fn_times(g);
        const posOf = (view) => [...view.querySelectorAll('.cb-actor')]
            .map((a) => `${a.getAttribute('data-actor')}=${a.getAttribute('transform')}`)
            .sort().join(';');
        const { view: v0 } = render({ p_graph: g, p_times: times, p_cursor: 0 });
        const { view: v9 } = render({ p_graph: g, p_times: times, p_cursor: 999999 });
        expect(posOf(v0)).toBe(posOf(v9));
    });

    test('null-time renders unknown, dead renders dead, click selects', () => {
        const g = fn_graph();
        const picked = g.messages.find((m) => m.dead !== true);
        const dead = g.messages.find((m) => m.dead === true);
        const times = fn_times(g, { [picked.id]: null });
        let sel = null;
        const { view } = render({
            p_graph: g, p_times: times, p_cursor: 999999, p_showFuture: true,
            fn_onSelect: (id) => { sel = id; },
        });
        const unk = view.querySelector(`.cb-msg[data-mid="${picked.id}"]`);
        expect(unk.getAttribute('data-state')).toBe('unknown');
        expect(unk.querySelector('.cb-comet')).toBeNull();
        const deadState = dead === undefined ? null
            : view.querySelector(`.cb-msg[data-mid="${dead.id}"]`)
                .getAttribute('data-state');
        expect(deadState === null || deadState === 'dead').toBe(true);
        act(() => {
            unk.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(sel).toBe(picked.id);
    });

    test('selection focuses one arrow: it paints last, others dim; click-away resets', () => {
        const g = fn_graph();
        const times = fn_times(g);
        const sel = g.messages[0].id;
        let got = 'unset';
        const { view } = render({
            p_graph: g, p_times: times, p_cursor: 999999,
            p_showFuture: true, p_selected: sel,
            fn_onSelect: (id) => { got = id; },
        });
        const dimmed = [...view.querySelectorAll('.cb-msg[data-dim="1"]')];
        const lit = [...view.querySelectorAll('.cb-msg[data-dim="0"]')];
        expect(dimmed.length).toBe(g.messages.length - 1);
        expect(lit.length).toBe(1);
        expect(lit[0].getAttribute('data-mid')).toBe(sel);
        // the focused arrow paints last inside .cb-arrows (on top)
        const last = view.querySelector('.cb-arrows').lastElementChild;
        expect(last.getAttribute('data-mid')).toBe(sel);
        // clicking the selected arrow releases the focus (null)
        act(() => {
            lit[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(got).toBeNull();
        // and so does a bare click on the canvas / an actor
        got = 'unset';
        act(() => {
            view.querySelector('.cb-svg')
                .dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
        });
        expect(got).toBeNull();
    });

    test('actor focus: its incident arrows stay lit on top, the rest fade', () => {
        const g = fn_graph();
        const times = fn_times(g);
        const counts = new Map();
        for (const m of g.messages) {
            counts.set(m.from, (counts.get(m.from) ?? 0) + 1);
            counts.set(m.to, (counts.get(m.to) ?? 0) + 1);
        }
        const actor = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        const incident = new Set(g.messages
            .filter((m) => m.from === actor || m.to === actor)
            .map((m) => m.id));
        let got = 'unset';
        const { view } = render({
            p_graph: g, p_times: times, p_cursor: 999999,
            p_showFuture: true, p_actorSel: actor,
            fn_onActorSelect: (id) => { got = id; },
        });
        const lit = [...view.querySelectorAll('.cb-msg[data-dim="0"]')]
            .map((el) => el.getAttribute('data-mid'));
        expect(new Set(lit)).toEqual(incident);
        expect(view.querySelector(`.cb-actor[data-actor="${actor}"]`)
            .getAttribute('data-focus')).toBe('1');
        // lit arrows paint after the dimmed ones (on top)
        const kids = [...view.querySelector('.cb-arrows').children];
        const dimTail = kids.findIndex(
            (el) => el.getAttribute('data-dim') === '0');
        expect(kids.slice(0, dimTail).every(
            (el) => el.getAttribute('data-dim') === '1')).toBe(true);
        // clicking the focused actor again releases the focus
        act(() => {
            view.querySelector(`.cb-actor[data-actor="${actor}"]`)
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(got).toBeNull();
        // clicking another actor switches the focus
        const other = g.actors.find((a) => a.id !== actor);
        act(() => {
            view.querySelector(`.cb-actor[data-actor="${other.id}"]`)
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(got).toBe(other.id);
    });

    test('live mode renders nothing past the cursor', () => {
        const g = fn_graph();
        const times = fn_times(g);
        const cut = 3000;
        const { view } = render({
            p_graph: g, p_times: times, p_cursor: cut, p_showFuture: false,
        });
        const seen = new Set();
        for (const el of view.querySelectorAll('.cb-msg')) {
            seen.add(el.getAttribute('data-mid'));
        }
        const bad = [];
        for (const m of g.messages) {
            const t = times[m.id];
            if (t !== null && t !== undefined && t > cut && seen.has(m.id)) bad.push(m.id);
        }
        expect(bad).toEqual([]);
    });

    test('an unreported sender draws grey dashed with no comet and lights nobody', () => {
        const g = fn_graph();
        // graft an unknown-sender message onto the graph
        const gm = {
            ...g,
            actors: [...g.actors, {
                id: COLLAB_ACTOR_UNKNOWN, kind: 'external', name: '?', icon: 'unknown',
            }],
            messages: [...g.messages, {
                id: 'ghost1', num: '—', from: COLLAB_ACTOR_UNKNOWN,
                to: 'ambulance', kind: 'release', event: 'payload.released',
                label: 'payload.released', op_from: null,
                op_to: 'ambulance/report_drop/wait_release',
                edge: null, liveness: 'external', depth: null, dead: false,
            }],
        };
        const times = fn_times(gm, { ghost1: 500 });
        const { view } = render({
            p_graph: gm, p_times: times, p_cursor: 1000, p_showFuture: true,
        });
        const el = view.querySelector('.cb-msg[data-mid="ghost1"]');
        expect(el.getAttribute('data-state')).toBe('unknown');
        expect(el.querySelector('.cb-comet')).toBeNull();
        const actor = view.querySelector(`.cb-actor[data-actor="${COLLAB_ACTOR_UNKNOWN}"]`);
        expect(actor.getAttribute('data-dim')).toBe('1');
    });

    test('live mode keeps an unsent actor lit; plan mode fades it', () => {
        const g = fn_graph();
        // a participant with no arrows at all — e.g. a unit flying a
        // mission that emits nothing (orbit_found on a live run)
        const gm = {
            ...g,
            actors: [...g.actors, {
                id: 'idle_scout', kind: 'role', name: 'idle_scout',
                icon: 'unit',
            }],
        };
        const times = fn_times(gm);
        const { view: live } = render({
            p_graph: gm, p_times: times, p_cursor: 999999,
            p_showFuture: false,
        });
        expect(live.querySelector('.cb-actor[data-actor="idle_scout"]')
            .getAttribute('data-dim')).toBe('0');
        const { view: plan } = render({
            p_graph: gm, p_times: times, p_cursor: 999999,
            p_showFuture: true,
        });
        expect(plan.querySelector('.cb-actor[data-actor="idle_scout"]')
            .getAttribute('data-dim')).toBe('1');
    });

    test('prefers-reduced-motion renders no comet', () => {
        const prev = window.matchMedia;
        window.matchMedia = (q) => ({
            matches: q.includes('prefers-reduced-motion'),
            media: q, addListener: () => {}, removeListener: () => {},
            addEventListener: () => {}, removeEventListener: () => {},
        });
        try {
            const g = fn_graph();
            const { view } = render({
                p_graph: g, p_times: fn_times(g), p_cursor: 999999,
                p_showFuture: true,
            });
            expect(view.querySelectorAll('.cb-comet').length).toBe(0);
        } finally {
            window.matchMedia = prev;
        }
    });

    test('A->B and B->A arrows bend to opposite sides', () => {
        const g = fn_graph();
        // find a bidirectional pair among deliveries
        const pairs = new Map();
        for (const m of g.messages) {
            if (m.from === m.to) continue;
            const k = m.from < m.to ? `${m.from}|${m.to}` : `${m.to}|${m.from}`;
            if (!pairs.has(k)) pairs.set(k, []);
            pairs.get(k).push(m);
        }
        let mAB = null;
        let mBA = null;
        for (const [, list] of pairs) {
            for (const a of list) {
                const back = list.find((b) => b.from === a.to && b.to === a.from);
                if (back !== undefined) { mAB = a; mBA = back; break; }
            }
            if (mAB !== null) break;
        }
        // if the SAR graph has no bidirectional pair, synthesize one
        if (mAB === null) {
            const base = g.messages[0];
            mAB = { ...base, id: 'ab', from: 'searcher', to: 'ambulance', dead: false };
            mBA = { ...base, id: 'ba', from: 'ambulance', to: 'searcher', dead: false };
            g.messages = [...g.messages, mAB, mBA];
        }
        const times = fn_times(g, { ab: 1, ba: 1 });
        const { view } = render({ p_graph: g, p_times: times, p_cursor: 999999 });
        const dAB = view.querySelector(`.cb-msg[data-mid="${mAB.id}"] .cb-arrow`)
            .getAttribute('d');
        const dBA = view.querySelector(`.cb-msg[data-mid="${mBA.id}"] .cb-arrow`)
            .getAttribute('d');
        expect(dAB).not.toBe(dBA);
        // the two control points sit on opposite sides of the shared
        // (unordered) chord: sign of the cross product differs
        const q = (d) => {
            const pts = d.match(/-?[\d.]+/g).map(Number);
            return { a: { x: pts[0], y: pts[1] }, c: { x: pts[2], y: pts[3] },
                b: { x: pts[4], y: pts[5] } };
        };
        const A = q(dAB);   // a -> b
        const B = q(dBA);   // b -> a (its own chord runs the other way)
        // compare each control point against the a->b straight line:
        // opposite bends put them on opposite sides
        const sideOnAB = (p) => Math.sign(
            (A.b.x - A.a.x) * (p.y - A.a.y) - (A.b.y - A.a.y) * (p.x - A.a.x));
        expect(sideOnAB(A.c)).not.toBe(0);
        expect(sideOnAB(B.c)).not.toBe(0);
        expect(sideOnAB(A.c) * sideOnAB(B.c)).toBeLessThan(0);
    });

    test('CS-06: fn_staticSvg renders a standalone <svg> — style inside, no export chip, fully formed', () => {
        const g = fn_graph();
        const times = fn_times(g);
        const s = ClssCollabDiagram.fn_staticSvg({
            p_graph: g, p_times: times, p_cursor: 999999,
            p_showFuture: true,
        });
        expect(s.startsWith('<svg')).toBe(true);
        expect(s.endsWith('</svg>')).toBe(true);
        // xmlns for standalone + the embedded light-theme style
        expect(s).toContain('xmlns="http://www.w3.org/2000/svg"');
        expect(s).toContain('<style>');
        expect(s).toContain('.cb-msg[data-state="dead"]');
        // the export chip and the comet stay out of the snapshot
        expect(s).not.toContain('cb-export');
        expect(s).not.toContain('cb-comet-dot');
        // every numbered message formed — count the badges
        const badges = (s.match(/cb-badge/g) ?? []).length;
        expect(badges).toBeGreaterThanOrEqual(g.messages.length);
    });

    test('CS-06: the live mount carries the svg/mermaid export chip', () => {
        const g = fn_graph();
        const { view } = render({
            p_graph: g, p_times: fn_times(g), p_cursor: 999999,
            p_export: 'test-collab',
        });
        expect(view.querySelector('[data-role="cb-exp-svg"]')).not.toBeNull();
        expect(view.querySelector('[data-role="cb-exp-mmd"]')).not.toBeNull();
    });

    test('a role carried by several units draws stack rings + chips; no echo strokes', () => {
        const g = fn_graph();
        const times = fn_times(g);
        const role = g.actors.find((a) => a.kind === 'role');
        const { view } = render({
            p_graph: g, p_times: times, p_cursor: 999999, p_showFuture: true,
            p_unitsByRole: { [role.id]: ['s1', 's2', 's3'] },
        });
        // the 'many' stack rings behind the dot + the unit chips kept
        const actor = view.querySelector(`.cb-actor[data-actor="${role.id}"]`);
        expect(actor.querySelectorAll('.cb-stack').length).toBe(2);
        const chips = [...actor.querySelectorAll('.cb-units [data-unit]')]
            .map((el) => el.getAttribute('data-unit')).sort();
        expect(chips).toEqual(['s1', 's2', 's3']);
        // no faint echo strokes on the arrows — the stack rings and the
        // unit chips already carry the 'many' cue
        expect(view.querySelectorAll('.cb-echo').length).toBe(0);
    });
});
