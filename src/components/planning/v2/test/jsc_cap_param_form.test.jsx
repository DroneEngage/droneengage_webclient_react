/**
 * TASK-P3-04 — ClssCapParamForm: one render per param type, onChange
 * round-trips, required markers, and inline fn_checkParams errors.
 */
jest.mock('../../../../js/maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: null, fn_pickMapPoint: jest.fn() },
}));

/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssCapParamForm } from '../jsc_cap_param_form.jsx';

function renderForm(action, value, onChange) {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    act(() => {
        root.render(<ClssCapParamForm p_action={action} p_value={value} p_onChange={onChange} />);
    });
    return view;
}

afterEach(() => { document.body.innerHTML = ''; });

describe('ClssCapParamForm — param types', () => {
    test('bool renders a checkbox', () => {
        const view = renderForm({ params: { on: { type: 'bool' } } }, { on: true }, jest.fn());
        const input = view.querySelector('[data-role="param-on"]');
        expect(input.type).toBe('checkbox');
        expect(input.checked).toBe(true);
    });

    test('int renders a number input with min/max/step', () => {
        const view = renderForm({ params: { count: { type: 'int', min: 1, max: 100 } } }, { count: 3 }, jest.fn());
        const input = view.querySelector('[data-role="param-count"]');
        expect(input.type).toBe('number');
        expect(input.min).toBe('1');
        expect(input.max).toBe('100');
        expect(input.step).toBe('1');
        expect(input.value).toBe('3');
    });

    test('number renders a number input with unit suffix', () => {
        const view = renderForm({ params: { speed: { type: 'number', unit: 'm/s' } } }, { speed: 4.5 }, jest.fn());
        const input = view.querySelector('[data-role="param-speed"]');
        expect(input.type).toBe('number');
        expect(input.step).toBe('any');
        expect(view.textContent).toContain('m/s');
    });

    test('string renders a text input', () => {
        const view = renderForm({ params: { text: { type: 'string' } } }, { text: 'hi' }, jest.fn());
        const input = view.querySelector('[data-role="param-text"]');
        expect(input.type).toBe('text');
        expect(input.value).toBe('hi');
    });

    test('enum renders a select of values', () => {
        const view = renderForm({ params: { mode: { type: 'enum', values: ['jpg', 'raw'] } } }, { mode: 'raw' }, jest.fn());
        const sel = view.querySelector('[data-role="param-mode"]');
        expect(sel.tagName).toBe('SELECT');
        expect(sel.value).toBe('raw');
        expect(sel.options.length).toBe(3);   // '' + jpg + raw
    });

    test('geo renders three number fields and a pick-on-map button', () => {
        const view = renderForm({ params: { pos: { type: 'geo' } } }, { pos: [30.1, 31.2, 50] }, jest.fn());
        expect(view.querySelector('[data-role="param-pos-lat"]').value).toBe('30.1');
        expect(view.querySelector('[data-role="param-pos-lng"]').value).toBe('31.2');
        expect(view.querySelector('[data-role="param-pos-alt"]').value).toBe('50');
        const pick = view.querySelector('[data-role="param-pos-pick"]');
        expect(pick).not.toBeNull();
        expect(pick.disabled).toBe(true);   // no map in jsdom
    });

    test('array/object render a JSON textarea', () => {
        const view = renderForm({ params: { list: { type: 'array' } } }, { list: [1, 2] }, jest.fn());
        const ta = view.querySelector('[data-role="param-list"]');
        expect(ta.tagName).toBe('TEXTAREA');
        expect(ta.value).toBe('[1,2]'.replace('[', '[\n 1,\n 2\n]') === '' ? '' : JSON.stringify([1, 2], null, 1));
    });

    test('untyped stub hint renders a text field', () => {
        const view = renderForm({ params: { f_start: { optional: true } } }, { f_start: 800 }, jest.fn());
        const input = view.querySelector('[data-role="param-f_start"]');
        expect(input.type).toBe('text');
    });
});

describe('ClssCapParamForm — behaviour', () => {
    test('editing a param calls p_onChange with the new `with`', () => {
        const onChange = jest.fn();
        const view = renderForm({ params: { count: { type: 'int' } } }, { count: 3 }, onChange);
        const input = view.querySelector('[data-role="param-count"]');
        act(() => {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(input, '7');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(onChange).toHaveBeenCalledWith({ count: 7 });
    });

    test('a cleared number input removes the param', () => {
        const onChange = jest.fn();
        const view = renderForm({ params: { count: { type: 'int' } } }, { count: 3 }, onChange);
        const input = view.querySelector('[data-role="param-count"]');
        act(() => {
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(input, '');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(onChange).toHaveBeenCalledWith({});
    });

    test('required params are marked; violations show inline', () => {
        const view = renderForm(
            { params: { count: { type: 'int', min: 1, max: 100 } } },
            { count: 500 }, jest.fn());
        expect(view.querySelector('[data-role="row-count"]').textContent).toContain('*');
        expect(view.querySelector('[data-role="param-error"]').textContent).toContain('must be ≤ 100');
    });

    test('no params -> empty note', () => {
        const view = renderForm({ params: {} }, {}, jest.fn());
        expect(view.querySelector('[data-role="capform-empty"]')).not.toBeNull();
    });
});
