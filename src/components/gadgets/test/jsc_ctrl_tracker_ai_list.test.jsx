/**
 * MP-0269 — ClssCtrlObjectTrackerAIList renders one class list per
 * perceive namespace of the unit (de.cap/1 'perceive' / 'perceive_<cam>'
 * members), each labelled by its cam_id and each sending its selection
 * only to the module that owns the namespace.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../js/i18n.js';
import ClssCtrlObjectTrackerAIList, { fn_perceiveTargets, fn_thermalLevelName } from '../jsc_ctrl_tracker_ai_list.jsx';

// the panel reads unit fields off the unit object and re-renders via
// subscribeUnitField — the store is stubbed, fixtures set the fields on
// the unit directly
jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

// the sends would reach js_andruav_ws — stub the operator action layer
const fired = [];
jest.mock('../../../js/fleet/js_operatorActions.js', () => ({
    js_operatorActions: {
        fn_fireEvent: (run, event, payload, partyId) => {
            fired.push({ run, event, payload, partyId });
        },
    },
}));

function fn_setInputValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

function fn_caps(p_members) {
    const caps = {};
    for (const [ns, m] of Object.entries(p_members)) {
        caps[ns] = {
            ch: 'p1', module: m.module, ver: '1.0.0',
            advert: {
                schema: 'de.cap/1', ns, module: m.module, ver: '1.0.0',
                state: {
                    cam_id:  { type: 'string', default: m.cam_id },
                    classes: { type: 'array', items: { type: 'string' }, default: m.classes },
                },
            },
        };
    }
    return { caps, state: {} };
}

const RGB_IR_CAPS = fn_caps({
    perceive_rgb:     { module: 'de_perceive',  cam_id: 'rgb',     classes: ['person', 'car'] },
    perceive_thermal: { module: 'de_ir_camera', cam_id: 'thermal', classes: ['hotspot'] },
});

const FAKE_UNIT = {
    getPartyID: () => 'unit1',
    m_modules: { has_ai_recognition: true },
    m_tracker_ai: { m_active: false, m_detected: false },
    m_Capabilities: RGB_IR_CAPS,
    m_Supervisor: { run: 'run-1' },
};

const BARE_CAPS = fn_caps({
    perceive: { module: 'de_perceive', cam_id: '', classes: ['person', 'car'] },
});

function fn_unit_with_state(state_by_ns, overrides = {}) {
    return {
        ...FAKE_UNIT,
        ...overrides,
        m_Capabilities: {
            caps: RGB_IR_CAPS.caps,
            state: state_by_ns,
        },
    };
}

function fn_bare_unit(detecting, active_classes, tracker_ai = { m_active: detecting, m_detected: false }) {
    return {
        ...FAKE_UNIT,
        m_tracker_ai: tracker_ai,
        m_Capabilities: {
            caps: BARE_CAPS.caps,
            state: {
                perceive: {
                    detecting,
                    classes: ['person', 'car'],
                    active_classes,
                },
            },
        },
    };
}

describe('MP-0269 fn_perceiveTargets — one entry per perceive namespace', () => {
    test('two cam-scoped members give two targets with cam pins', () => {
        const targets = fn_perceiveTargets(RGB_IR_CAPS);
        expect(targets).toHaveLength(2);
        expect(targets[0].ns).toBe('perceive_rgb');
        expect(targets[0].classes).toEqual(['person', 'car']);
        expect(targets[0].cam).toBe('rgb');
        expect(targets[1].ns).toBe('perceive_thermal');
        expect(targets[1].classes).toEqual(['hotspot']);
        expect(targets[1].cam).toBe('thermal');
    });

    test('the bare perceive member stays unpinned', () => {
        const targets = fn_perceiveTargets(fn_caps({
            perceive: { module: 'de_perceive', cam_id: '', classes: ['person'] },
        }));
        expect(targets).toHaveLength(1);
        expect(targets[0].ns).toBe('perceive');
        expect(targets[0].cam).toBeUndefined();
    });

    test('live classes win over the advert default', () => {
        const caps = fn_caps({
            perceive_rgb: { module: 'de_perceive', cam_id: 'rgb', classes: ['person'] },
        });
        caps.state = { perceive_rgb: { classes: ['dog'] } };
        expect(fn_perceiveTargets(caps)[0].classes).toEqual(['dog']);
    });

    // DE-0278 — the governor state rides the live state of the member
    test('a member reporting thermal_enabled carries the governor state', () => {
        const caps = fn_caps({
            perceive_rgb: { module: 'de_perceive', cam_id: 'rgb', classes: ['person'] },
        });
        caps.state = { perceive_rgb: { thermal_enabled: true, thermal_paused: false, thermal_status: 2 } };
        const targets = fn_perceiveTargets(caps);
        expect(targets[0].thermal).toEqual({ enabled: true, paused: false, level: 2 });
    });

    test('a member without governor state reports thermal null', () => {
        const targets = fn_perceiveTargets(RGB_IR_CAPS);
        expect(targets[0].thermal).toBeNull();
        expect(targets[1].thermal).toBeNull();
    });
});

describe('DE-0278 thermal governor — hold display and toggle', () => {
    let container;
    let root;

    beforeEach(() => {
        fired.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    const fn_thermal_unit = (state) => ({
        ...FAKE_UNIT,
        m_Capabilities: {
            caps: RGB_IR_CAPS.caps,
            state: { perceive_rgb: state },
        },
    });

    test('the governor item renders only when the member reports it', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={fn_thermal_unit(
                { thermal_enabled: true, thermal_paused: false, thermal_status: 1 })} title="ai" className="" />);
        });
        const item = container.querySelector('#thg-perceive_rgb');
        expect(item).not.toBeNull();
        expect(item.textContent).toContain('thermal governor: on');
        // the member without governor state gets no item
        expect(container.querySelector('#thg-perceive_thermal')).toBeNull();
    });

    test('the toggle fires a thermal-only perceive.configure with the cam pin', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={fn_thermal_unit(
                { thermal_enabled: true, thermal_paused: false, thermal_status: 1 })} title="ai" className="" />);
        });
        act(() => {
            container.querySelector('#thg-perceive_rgb').dispatchEvent(
                new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.configure');
        expect(fired[0].payload).toEqual({ thermal_enabled: false, cam: 'rgb' });
    });

    test('a governor hold greys the eye and names the reason', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={fn_thermal_unit(
                { thermal_enabled: true, thermal_paused: true, thermal_status: 4 })} title="ai" className="" />);
        });
        const eye = container.querySelector('button.bi-eye-fill');
        expect(eye.className).toContain('text-muted');
        expect(eye.className).not.toContain('txt-theme-aware');
        expect(eye.getAttribute('title')).toContain('thermal hold (critical)');
        // the dropdown item shows the hold too
        expect(container.querySelector('#thg-perceive_rgb').textContent)
            .toContain('thermal hold (critical)');
    });

    test('fn_thermalLevelName maps the AThermal scale', () => {
        expect(fn_thermalLevelName(0)).toBe('none');
        expect(fn_thermalLevelName(4)).toBe('critical');
        expect(fn_thermalLevelName(-1)).toBe('unknown');
        expect(fn_thermalLevelName(99)).toBe('unknown');
    });
});

describe('MP-0269 panel — one class list per member', () => {
    let container;
    let root;

    beforeEach(() => {
        fired.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    test('two members render two labelled groups of checkboxes', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={FAKE_UNIT} title="ai" className="" />);
        });
        const headers = [...container.querySelectorAll('.dropdown-header')]
            .map((h) => h.textContent);
        expect(headers).toEqual(['rgb', 'thermal']);
        const boxes = [...container.querySelectorAll('input[type=checkbox]')];
        expect(boxes).toHaveLength(3);
        const labels = [...container.querySelectorAll('.form-check-label')]
            .map((l) => l.textContent);
        expect(labels).toEqual(['person', 'car', 'hotspot']);
    });

    test('a checkbox sends the new unit-owned class list to its own member only', () => {
        const active_unit = fn_unit_with_state({
            perceive_rgb: { detecting: true, classes: ['person', 'car'], active_classes: ['person'] },
            perceive_thermal: { detecting: true, classes: ['hotspot'], active_classes: ['hotspot'] },
        }, { m_tracker_ai: { m_active: true, m_detected: false } });
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={active_unit} title="ai" className="" />);
        });
        const car = container.querySelector('#checkbox-perceive_rgb-car');
        expect(car.checked).toBe(false);
        act(() => {
            car.dispatchEvent(
                new MouseEvent('click', { bubbles: true }));
        });
        // exactly one fire, cam-pinned to the RGB perceiver
        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.configure');
        expect(fired[0].payload).toEqual({ classes: ['person', 'car'], cam: 'rgb' });
    });

    test('the default flight-control-bar mode keeps the button group rendering', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={FAKE_UNIT} title="ai" className="" />);
        });
        expect(container.querySelector('.flgtctrlbtn_icon_w')).not.toBeNull();
        expect(container.querySelector('button.bi-eye-fill')).not.toBeNull();
        expect(container.querySelector('.bi-eye-fill.css_large_icon')).toBeNull();
    });

    test('video_bar mode renders compact large icons and keeps the dropdown', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={FAKE_UNIT} title="ai" className="" displayMode="video_bar" />);
        });
        const eye = container.querySelector('i.bi-eye-fill');
        expect(eye).not.toBeNull();
        expect(eye.className).toContain('css_large_icon');
        expect(container.querySelector('button.bi-eye-fill')).toBeNull();
        expect(container.querySelector('.flgtctrlbtn_icon_w')).toBeNull();
        const toggle = container.querySelector('[data-bs-toggle="dropdown"]');
        expect(toggle.tagName).toBe('I');
        expect(toggle.className).toContain('css_large_icon');
        expect(toggle.getAttribute('data-bs-popper-config')).toContain('fixed');
        const labels = [...container.querySelectorAll('.dropdown-menu .form-check-label')]
            .map((l) => l.textContent);
        expect(labels).toEqual(['person', 'car', 'hotspot']);
    });

    test('the search box filters class labels case-insensitively', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={FAKE_UNIT} title="ai" className="" />);
        });
        const search = container.querySelector('input[type=text]');
        expect(search).not.toBeNull();
        expect(search.getAttribute('placeholder')).toBe('search classes');
        act(() => {
            fn_setInputValue(search, 'PER');
        });
        const labels = [...container.querySelectorAll('.dropdown-menu .form-check-label')]
            .map((l) => l.textContent);
        expect(labels).toEqual(['person']);
        const headers = [...container.querySelectorAll('.dropdown-header')]
            .map((h) => h.textContent);
        expect(headers).toEqual(['rgb']);
    });

    test('the search box reports an empty result', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={FAKE_UNIT} title="ai" className="" />);
        });
        const search = container.querySelector('input[type=text]');
        act(() => {
            fn_setInputValue(search, 'zzzz');
        });
        expect(container.querySelectorAll('.dropdown-menu .form-check-label')).toHaveLength(0);
        expect(container.querySelector('.dropdown-item-text').textContent).toBe('no matching classes');
    });

    test('select all keeps its global meaning while the list is filtered', () => {
        const active_unit = {
            ...FAKE_UNIT,
            m_tracker_ai: { m_active: true, m_detected: false },
        };
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={active_unit} title="ai" className="" />);
        });
        act(() => {
            fn_setInputValue(container.querySelector('input[type=text]'), 'person');
        });
        const select_all = [...container.querySelectorAll('a.dropdown-item')]
            .find((item) => item.textContent === 'select all');
        act(() => {
            select_all.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(2);
        expect(fired[0].payload).toEqual({ classes: ['person', 'car'], cam: 'rgb' });
        expect(fired[1].payload).toEqual({ classes: ['hotspot'], cam: 'thermal' });
    });

    test('the search gets focus when the dropdown opens and resets when it closes', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={FAKE_UNIT} title="ai" className="" displayMode="video_bar" />);
        });
        const toggle = container.querySelector('[data-bs-toggle="dropdown"]');
        const search = container.querySelector('input[type=text]');
        act(() => {
            toggle.dispatchEvent(new Event('shown.bs.dropdown', { bubbles: true }));
        });
        expect(document.activeElement).toBe(search);
        act(() => {
            fn_setInputValue(search, 'person');
        });
        expect(search.value).toBe('person');
        act(() => {
            toggle.dispatchEvent(new Event('hidden.bs.dropdown', { bubbles: true }));
        });
        expect(search.value).toBe('');
    });
});

describe('WC-0095 unit-owned EYE state and class list', () => {
    let container;
    let root;

    beforeEach(() => {
        fired.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    function fn_render(unit) {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={unit} title="ai" className="" />);
        });
    }

    function fn_click_eye() {
        act(() => {
            container.querySelector('button.bi-eye-fill').dispatchEvent(
                new MouseEvent('click', { bubbles: true }));
        });
    }

    test('the checkboxes show active_classes from the unit after a reload', () => {
        fn_render(fn_unit_with_state({
            perceive_rgb: { detecting: true, classes: ['person', 'car'], active_classes: ['person'] },
            perceive_thermal: { detecting: true, classes: ['hotspot'], active_classes: ['hotspot'] },
        }, { m_tracker_ai: { m_active: true, m_detected: false } }));

        expect(container.querySelector('#checkbox-perceive_rgb-person').checked).toBe(true);
        expect(container.querySelector('#checkbox-perceive_rgb-car').checked).toBe(false);
        expect(container.querySelector('#checkbox-perceive_thermal-hotspot').checked).toBe(true);
    });

    test('EYE OFF sends detecting false and keeps the class list out of the payload', () => {
        fn_render(fn_bare_unit(true, ['person']));

        fn_click_eye();

        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.configure');
        expect(fired[0].payload).toEqual({ detecting: false });
        expect(fired[0].payload.classes).toBeUndefined();
    });

    test('EYE ON sends detecting true and keeps the class list out of the payload', () => {
        fn_render(fn_bare_unit(false, ['person']));

        fn_click_eye();

        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.configure');
        expect(fired[0].payload).toEqual({ detecting: true });
        expect(fired[0].payload.classes).toBeUndefined();
    });

    function fn_click_menu_item(text) {
        const item = [...container.querySelectorAll('a.dropdown-item')]
            .find((el) => el.textContent === text);
        act(() => {
            item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }

    test('unselect all clears the ticks of a full list, and the first tick sends only that class', () => {
        // the unit detects every class: an empty filter, every box ticked
        fn_render(fn_bare_unit(true, []));
        expect(container.querySelector('#checkbox-perceive-person').checked).toBe(true);
        expect(container.querySelector('#checkbox-perceive-car').checked).toBe(true);

        fn_click_menu_item('unselect all');
        expect(fired).toHaveLength(1);
        expect(fired[0].payload).toEqual({ detecting: false });

        // the unit answers: detecting off, filter still empty
        fn_render(fn_bare_unit(false, []));
        expect(container.querySelector('#checkbox-perceive-person').checked).toBe(false);
        expect(container.querySelector('#checkbox-perceive-car').checked).toBe(false);

        act(() => {
            container.querySelector('#checkbox-perceive-car').dispatchEvent(
                new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(2);
        expect(fired[1].event).toBe('perceive.configure');
        expect(fired[1].payload).toEqual({ classes: ['car'] });
    });

    test('with no unselect all press an empty filter still shows every class ticked', () => {
        fn_render(fn_bare_unit(false, []));
        expect(container.querySelector('#checkbox-perceive-person').checked).toBe(true);
    });

    test('removing the last tick stops detection instead of sending an empty list', () => {
        fn_render(fn_bare_unit(true, ['car']));
        act(() => {
            container.querySelector('#checkbox-perceive-car').dispatchEvent(
                new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(1);
        expect(fired[0].payload).toEqual({ detecting: false });

        fn_render(fn_bare_unit(false, ['car']));
        // the unit keeps its last list; the operator sees it again
        expect(container.querySelector('#checkbox-perceive-car').checked).toBe(true);
    });

    test('reset to default sends perceive.restore', () => {
        fn_render(fn_bare_unit(true, ['person']));
        const reset = [...container.querySelectorAll('a.dropdown-item')]
            .find((item) => item.textContent === 'reset to default');
        expect(reset).not.toBeUndefined();

        act(() => {
            reset.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });

        expect(fired).toHaveLength(1);
        expect(fired[0].event).toBe('perceive.restore');
        expect(fired[0].payload).toEqual({});
    });

    test('the EYE colour table: white off, yellow running, red detected, grey heat pause', () => {
        fn_render(fn_bare_unit(false, ['person'], { m_active: false, m_detected: false }));
        expect(container.querySelector('button.bi-eye-fill').className).toContain('txt-theme-aware');
        act(() => { root.unmount(); });
        container.remove();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        fn_render(fn_bare_unit(true, ['person'], { m_active: true, m_detected: false }));
        expect(container.querySelector('button.bi-eye-fill').className).toContain('text-warning');
        act(() => { root.unmount(); });
        container.remove();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        fn_render(fn_bare_unit(true, ['person'], { m_active: true, m_detected: true }));
        expect(container.querySelector('button.bi-eye-fill').className).toContain('text-danger');
    });
});

describe('WC-0092 AI eye — muted while no AI module runs', () => {
    let container;
    let root;

    beforeEach(() => {
        fired.length = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    const fn_unit = (alive, active, detected) => ({
        ...FAKE_UNIT,
        m_modules: { has_ai_recognition: true, has_ai_recognition_alive: alive },
        m_tracker_ai: { m_active: active, m_detected: detected },
    });

    test('a stopped AI module mutes a stale red eye and ignores a click', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={fn_unit(false, true, true)} title="ai" className="" />);
        });
        const eye = container.querySelector('button.bi-eye-fill');
        expect(eye.className).toContain('text-muted');
        expect(eye.className).not.toContain('text-danger');
        expect(eye.getAttribute('title')).toContain('no AI module runs');
        expect(eye.getAttribute('aria-disabled')).toBe('true');
        act(() => {
            eye.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(fired).toHaveLength(0);
    });

    test('the video bar eye is muted the same way', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={fn_unit(false, true, false)} title="ai" className="" displayMode="video_bar" />);
        });
        const eye = container.querySelector('i.bi-eye-fill');
        expect(eye.className).toContain('text-muted');
        expect(eye.className).not.toContain('text-warning');
        expect(eye.className).not.toContain('cursor_hand');
    });

    test('a live AI module keeps the detected (red) and active (yellow) colors', () => {
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={fn_unit(true, true, true)} title="ai" className="" />);
        });
        expect(container.querySelector('button.bi-eye-fill').className).toContain('text-danger');
        act(() => {
            root.render(<ClssCtrlObjectTrackerAIList p_unit={fn_unit(true, true, false)} title="ai" className="" />);
        });
        const eye = container.querySelector('button.bi-eye-fill');
        expect(eye.className).toContain('text-warning');
        expect(eye.getAttribute('aria-disabled')).toBeNull();
    });
});
