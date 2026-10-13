/**
 * TASK-CS-04 — ClssPlanStoryView render test.
 *
 * The Story tab mounts with only the loaded op — no vehicles: the
 * predicted Gantt and the CS-03 diagram share one cursor; Step jumps
 * one message group, a message-row click seeks + selects, the ghost
 * checkbox hides/shows future arrows and marks, and the assumptions
 * strip lists the events nobody in the plan produces (read-only —
 * editing lives in CS-04b). A consumed event nobody produces gets the
 * dead finding badge on its arrow and row.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssPlanStoryView, fn_storyModel } from '../jsc_plan_story_view.jsx';
import { js_opStore } from '../../../../js/core/mission/workspace/opStore';

const FS = require('fs');
const PATH = require('path');

const SAR = JSON.parse(FS.readFileSync(PATH.join(__dirname,
    '..', '..', '..', '..', 'js', 'core', 'mission', 'test',
    '__golden__', 'op_sar_forest.op.json'), 'utf8'));

/** a two-role gate: b gates on 'go.now' which a emits — the TIM-001
 *  finding the test injects lands on the a->b release message. */
const OP_GATE = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'gate_pair',
    events: { 'go.now': {} },
    roles: { a: { count: 1, vehicle: 'copter' }, b: { count: 1, vehicle: 'copter' } },
    missions: {
        a: {
            m: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] },
                    { id: 'e', emit: 'go.now' },
                ],
            },
        },
        b: {
            m: {
                trigger: 'op.start', end: 'hold',
                steps: [
                    { id: 'w', nav: 'wp', pos: [30.2, 31.2, 50] },
                    { id: 'g', gate: { event: 'go.now' }, timeout: 60, on_timeout: 'continue' },
                    { id: 'h', nav: 'rtl' },
                ],
            },
        },
    },
};

/** a TIM-001-style verifier finding pointing at b/m/g's go.now wait. */
const TIM_FINDING = {
    rule: 'TIM-001', sev: 'warning',
    path: 'missions.b.m.steps[0].timeout',
    where: { role: 'b', mission: 'm', step: 'g' },
    data: { event: 'go.now', from: 'a', late_s: 12 },
    msg: "barrier may release after its own timeout",
};

const m_roots = [];

function render(p_op) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    act(() => { root.render(<ClssPlanStoryView />); });
    if (p_op !== null && p_op !== undefined) {
        act(() => {
            js_opStore.fn_dispatch({ type: 'load', op: p_op });
        });
    }
    return { view, root };
}

afterEach(() => {
    act(() => {
        while (m_roots.length > 0) m_roots.pop().unmount();
        js_opStore.fn_dispatch({ type: 'reset' });
    });
    document.body.innerHTML = '';
});

const clockText = (view) => view.querySelector('[data-role="psv-clock"]').textContent;
const formedCount = (view) =>
    view.querySelectorAll('.cb-msg[data-state="formed"],.cb-msg[data-state="forming"]').length;

describe('ClssPlanStoryView', () => {
    test('no op renders a hint; the SAR op renders both panels', () => {
        const { view } = render(null);
        expect(view.querySelector('[data-role="plan-story-view"]')).not.toBeNull();
        expect(view.querySelector('[data-role="psv-timeline"]')).toBeNull();

        const { view: v2 } = render(SAR);
        expect(v2.querySelector('[data-role="psv-design-badge"]')).not.toBeNull();
        // the timeline lanes = Operator + one per role
        const lanes = v2.querySelectorAll('[data-role="psv-lane"]');
        expect(lanes.length).toBe(Object.keys(SAR.roles).length + 1);
        // the CS-03 diagram and the causal message list mounted
        expect(v2.querySelector('.cb-svg')).not.toBeNull();
        expect(v2.querySelectorAll('[data-role="psv-msg"]').length).toBeGreaterThan(0);
        // cursor at 0 — nothing formed yet except t=0 messages
        expect(clockText(v2)).toContain('T+00:00');
    });

    test('Step advances exactly one message group; a row click seeks + selects', () => {
        const { view } = render(SAR);
        const step = view.querySelector('[data-role="psv-step"]');
        const pastTimes0 = new Set([...view.querySelectorAll('[data-role="psv-msg"]')]
            .filter((r) => r.getAttribute('data-state') === 'past')
            .map((r) => r.querySelector('.psv-t').textContent));
        const t0 = clockText(view);
        act(() => { step.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        const t1 = clockText(view);
        expect(t1).not.toBe(t0);
        // the past set grew by exactly one message group (one new time)
        const rows = [...view.querySelectorAll('[data-role="psv-msg"]')];
        const pastTimes = new Set(rows
            .filter((r) => r.getAttribute('data-state') === 'past')
            .map((r) => r.querySelector('.psv-t').textContent));
        const futureTimes = new Set(rows
            .filter((r) => r.getAttribute('data-state') === 'future')
            .map((r) => r.querySelector('.psv-t').textContent));
        // one step moved one distinct timestamp from future to past
        const moved = [...pastTimes].filter((t) => !pastTimes0.has(t));
        expect(moved.length).toBe(1);
        for (const t of moved) expect(futureTimes.has(t)).toBe(false);

        // click a message row — cursor seeks to its time, row selected
        const target = rows.find((r) => r.getAttribute('data-state') !== 'unknown'
            && r.querySelector('.psv-t').textContent !== 'T+--:--');
        const tText = target.querySelector('.psv-t').textContent;
        act(() => {
            target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(clockText(view)).toContain(tText);
        expect(view.querySelector('.psv-msg.sel')).toBe(target);
        expect(view.querySelector('[data-role="psv-detail"]').textContent)
            .toContain(target.querySelector('.psv-num').textContent);
    });

    test('the ghost checkbox hides future arrows and marks', () => {
        const { view } = render(SAR);
        act(() => {
            view.querySelector('[data-role="psv-ghost"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        // no future arrows in the diagram, no future marks in the gantt
        expect(view.querySelectorAll('.cb-msg[data-state="future"]').length).toBe(0);
        expect(view.querySelectorAll('[data-role="psv-mark"][data-state="future"]').length).toBe(0);
        act(() => {
            view.querySelector('[data-role="psv-ghost"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(view.querySelectorAll('.cb-msg[data-state="future"]').length).toBeGreaterThan(0);
    });

    test('the assumptions strip lists the events the plan cannot produce', () => {
        const { view } = render(SAR);
        const chips = view.querySelectorAll('.psv-assump-chip');
        expect(chips.length).toBeGreaterThan(0);
    });

    test('CS-04b: +1m on an assumption shifts the downstream plan 60 s, keeps the op clean', () => {
        const { view } = render(SAR);
        // pick an event assumption on the critical path — 'sys.target_state'
        // (person detected) gates the deliver/drop chain feeding the end
        // rule, so +60 s on it moves the predicted end by 60 s
        const chip = [...view.querySelectorAll('.psv-assump-chip')]
            .find((c) => c.getAttribute('data-key') === 'sys.target_state')
            ?? [...view.querySelectorAll('.psv-assump-chip')]
                .find((c) => !(c.getAttribute('data-key') ?? '').startsWith('manual:'))
            ?? view.querySelector('.psv-assump-chip');
        const chipKey = chip.getAttribute('data-key');
        const chipT = chip.querySelector('.psv-assump-tv').textContent;
        // every message row's displayed T+ before the override
        const before = new Map();
        for (const r of view.querySelectorAll('[data-role="psv-msg"]')) {
            before.set(r.getAttribute('data-mid'),
                r.querySelector('.psv-t').textContent);
        }
        const endBefore = fn_storyModel(SAR, [], {}).pred.t_end_nom_s;
        const dirtyBefore = js_opStore.fn_getSnapshot().dirty;
        act(() => {
            chip.querySelector('[data-role="psv-assump-plus"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        // the chip now shows the later time and the override style
        const after = view.querySelector(`.psv-assump-chip[data-key="${chipKey}"]`);
        expect(after.querySelector('.psv-assump-tv').textContent).not.toBe(chipT);
        expect(after.className).toContain('over');
        // every timed row whose event was at/after the assumption moved 60 s
        const parse = (s) => {
            const m = s.match(/T\+(\d+):(\d+)/);
            return m === null ? null : Number(m[1]) * 60 + Number(m[2]);
        };
        const bad = [];
        let moved = 0;
        let assumedMoved = false;
        const chipEv = chip.getAttribute('data-key');
        for (const r of view.querySelectorAll('[data-role="psv-msg"]')) {
            const id = r.getAttribute('data-mid');
            const b4 = parse(before.get(id));
            const now = parse(r.querySelector('.psv-t').textContent);
            if (b4 === null || now === null) continue;
            // a row either stays put (causally upstream / independent)
            // or moves exactly +60 s — never anything else
            if (now !== b4 && now !== b4 + 60) bad.push(`${id}:${b4}->${now}`);
            if (b4 < parse(chipT) && now !== b4) bad.push(`early ${id}:${b4}->${now}`);
            if (now === b4 + 60) {
                moved++;
                // the assumed delivery of THIS event carries the tag
                if (r.querySelector('.psv-assumed') !== null
                    && r.querySelector('.psv-ev')?.textContent === chipEv)
                    assumedMoved = true;
            }
        }
        expect(bad).toEqual([]);
        expect(moved).toBeGreaterThan(0);
        // the assumed event's own external delivery moved with it
        expect(assumedMoved).toBe(true);
        // the predicted end moved by a minute too — on the model, the
        // same override re-runs fn_predictTimeline with {key -> t_s+60}
        const base = fn_storyModel(SAR, [], {});
        const a0 = base.pred.assumed.find((a) => a.key === chipKey);
        const shifted = fn_storyModel(SAR, [], { [chipKey]: a0.t_s + 60 });
        expect(shifted.pred.t_end_nom_s).toBe(endBefore + 60);
        // overrides live in component state — the op stays clean
        expect(js_opStore.fn_getSnapshot().dirty).toBe(dirtyBefore);
    });

    test('a TIM-001 finding lands the badge on the affected arrow and row', () => {
        const { view } = render(OP_GATE);
        // no badge before the finding lands
        expect(view.querySelectorAll('[data-role="cb-flag"]').length).toBe(0);
        act(() => {
            js_opStore.fn_dispatch({
                type: 'setChecks',
                checks: { errors: [], warnings: [], findings: [TIM_FINDING] },
            });
        });
        // the a->b 'go.now' release arrow + row carry the warn badge
        expect(view.querySelectorAll('[data-role="cb-flag"]').length).toBeGreaterThan(0);
        const flagged = [...view.querySelectorAll('.psv-flag')]
            .map((el) => el.closest('[data-role="psv-msg"]'));
        expect(flagged.length).toBeGreaterThan(0);
        const evs = flagged.map((r) => r.querySelector('.psv-ev')?.textContent);
        expect(evs).toContain('go.now');
    });
});
