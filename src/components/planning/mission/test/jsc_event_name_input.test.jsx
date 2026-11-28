/**
 * WC-0071 — ClssEventNameInput: the shared event-name dropdown.
 * A pick commits straight; 'new event…' prompts for a dotted name that
 * is case-converted and regex-checked — a bad name alerts and never
 * commits.
 */
/* eslint-disable testing-library/no-unnecessary-act, testing-library/no-render-in-setup */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssEventNameInput, fn_eventNameClean } from '../jsc_event_name_input.jsx';

window.IS_REACT_ACT_ENVIRONMENT = true;

const mockPrompt = { calls: [], answer: null };
const mockAlerts = [];
jest.mock('../../../../js/app/js_main.js', () => ({
    // plain fns — CRA's resetMocks:true strips jest.fn factory impls
    fn_do_modal_prompt: (p_title, p_msg, p_value, p_cb) => {
        mockPrompt.calls.push({ p_title, p_msg, p_value });
        p_cb(mockPrompt.answer);
    },
    fn_do_modal_alert: (p_title, p_text) => { mockAlerts.push({ p_title, p_text }); },
}));

let m_root = null;
let m_view = null;
let m_committed = null;

function fn_render(p_props) {
    if (m_root !== null) act(() => { m_root.unmount(); });
    m_view = document.createElement('div');
    document.body.appendChild(m_view);
    m_root = createRoot(m_view);
    m_committed = [];
    act(() => {
        m_root.render(
            <ClssEventNameInput
                p_value=""
                p_events={['area.scan_done', 'wp2.go']}
                p_onCommit={(n) => m_committed.push(n)}
                {...p_props} />);
    });
}

const fn_change = (p_el, p_v) => act(() => {
    p_el.value = p_v;
    p_el.dispatchEvent(new Event('change', { bubbles: true }));
});
const c_select = () => m_view.querySelector('select[data-role]');

beforeEach(() => {
    mockPrompt.calls.length = 0;
    mockPrompt.answer = null;
    mockAlerts.length = 0;
});

afterEach(() => {
    if (m_root !== null) act(() => { m_root.unmount(); });
    m_root = null;
    document.body.innerHTML = '';
});

describe('fn_eventNameClean', () => {
    test('converts case and strips spaces; refuses bad names', () => {
        expect(fn_eventNameClean('GPIO.Strobe.on')).toBe('gpio.strobe.on');
        expect(fn_eventNameClean(' area.scan_done ')).toBe('area.scan_done');
        expect(fn_eventNameClean('v1.2')).toBe('v1.2');
        expect(fn_eventNameClean('foo!')).toBeNull();
        expect(fn_eventNameClean('notdotted')).toBeNull();
        expect(fn_eventNameClean('')).toBeNull();
        expect(fn_eventNameClean(null)).toBeNull();
    });
});

describe('ClssEventNameInput', () => {
    test('a vocabulary pick commits the name', () => {
        fn_render();
        fn_change(c_select(), 'wp2.go');
        expect(m_committed).toEqual(['wp2.go']);
    });

    test('the vocabulary lists the given names plus a new-event option', () => {
        fn_render();
        const c_values = [...c_select().options].map((o) => o.value);
        expect(c_values).toContain('area.scan_done');
        expect(c_values).toContain('wp2.go');
        expect(c_values).toContain('__new__');
    });

    test("a current value outside the list still renders as its own option", () => {
        fn_render({ p_value: 'phone.sms_go.received' });
        const c_values = [...c_select().options].map((o) => o.value);
        expect(c_values[0]).toBe('phone.sms_go.received');
        expect(c_select().value).toBe('phone.sms_go.received');
    });

    test("'new event…' prompts; a valid answer commits case-converted", () => {
        fn_render();
        mockPrompt.answer = 'Phone.SMS_GO.Received';
        fn_change(c_select(), '__new__');
        expect(mockPrompt.calls).toHaveLength(1);
        expect(m_committed).toEqual(['phone.sms_go.received']);
    });

    test('an invalid prompt answer alerts and commits nothing', () => {
        fn_render();
        mockPrompt.answer = 'foo!';
        fn_change(c_select(), '__new__');
        expect(mockPrompt.calls).toHaveLength(1);
        expect(m_committed).toEqual([]);
        expect(mockAlerts).toHaveLength(1);
    });

    test('an empty or cancelled prompt answer commits nothing and stays quiet', () => {
        fn_render();
        mockPrompt.answer = null;
        fn_change(c_select(), '__new__');
        mockPrompt.answer = '   ';
        fn_change(c_select(), '__new__');
        expect(m_committed).toEqual([]);
        expect(mockAlerts).toEqual([]);
    });

    test('re-picking the stored value commits nothing', () => {
        fn_render({ p_value: 'wp2.go' });
        fn_change(c_select(), 'wp2.go');
        expect(m_committed).toEqual([]);
    });

    test('p_disabled greys the picker out', () => {
        fn_render({ p_disabled: true });
        expect(c_select().disabled).toBe(true);
    });
});
