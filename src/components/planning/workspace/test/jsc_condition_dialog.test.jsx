/**
 * MP-0352 (WHEN-5) — ClssConditionDialog: the trigger `when` builder.
 * MP-0353 (WHEN-6) — the editable Expression tab.
 * MP-0354 (WHEN-7) — the SAR presets menu.
 */

/* eslint-disable testing-library/no-unnecessary-act */
/* eslint-disable no-template-curly-in-string -- intentional '${…}' literals */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../js/i18n.js';
import { ClssConditionDialog } from '../jsc_condition_dialog.jsx';
import { fn_whenFields } from '../../../../js/core/mission/expr/exprCatalog';

// checked at act() call time — safe to set after the imports
window.IS_REACT_ACT_ENVIRONMENT = true;

const OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'sar_dialog',
    params: { min_conf: 0.6 },
    roles: { drone: { count: 2 }, mast: { count: 1, vehicle: 'static' } },
    events: { person_seen: { target: 'person', payload: { pos: 'geo' } } },
};
const FIELDS = fn_whenFields(OP, 'sys.target_state');
const GOLDEN = "${target.cls == 'person' && target.st == 'confirmed'}";

const m_roots = [];
const INPUT_SETTER = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;

function renderDialog(p_value, p_fields = FIELDS, p_event = 'sys.target_state') {
    const view = document.createElement('div');
    document.body.appendChild(view);
    const root = createRoot(view);
    m_roots.push(root);
    const onSave = jest.fn();
    const onClose = jest.fn();
    act(() => {
        root.render(<ClssConditionDialog p_event={p_event} p_mission="assist_survivor"
            p_value={p_value} p_fields={p_fields} p_onSave={onSave} p_onClose={onClose} />);
    });
    return { view, onSave, onClose };
}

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
function fn_click(p_el) {
    act(() => { p_el.click(); });
}
const q = (view, role) => view.querySelector(`[data-role="${role}"]`);
const qa = (view, role) => [...view.querySelectorAll(`[data-role="${role}"]`)];

afterEach(() => {
    act(() => { while (m_roots.length > 0) m_roots.pop().unmount(); });
    document.body.innerHTML = '';
});

describe('ClssConditionDialog', () => {
    test('(a) a saved condition opens as two rows on the Builder tab', () => {
        const { view } = renderDialog(GOLDEN);
        expect(qa(view, 'cond-row')).toHaveLength(2);
        expect(q(view, 'cond-header').textContent).toContain('assist_survivor');
        expect(q(view, 'cond-sentence').textContent)
            .toBe("Starts when the find's class is person, and the find's state is confirmed.");
    });

    test('(b) changing a value updates the preview', () => {
        const { view } = renderDialog(GOLDEN);
        fn_type(qa(view, 'cond-value')[0], 'phone');
        expect(q(view, 'cond-preview-text').textContent)
            .toBe("${target.cls == 'phone' && target.st == 'confirmed'}");
    });

    test('(c) Save hands back the expression; unchanged text stays byte-identical', () => {
        const { view, onSave } = renderDialog(GOLDEN);
        fn_click(q(view, 'cond-save'));
        expect(onSave).toHaveBeenCalledWith(GOLDEN);

        const { view: view2, onSave: onSave2 } = renderDialog('');
        fn_click(q(view2, 'cond-add-row'));
        const row = qa(view2, 'cond-row')[0];
        fn_select(row.querySelector('[data-role="cond-field"]'), 'target.conf');
        fn_type(row.querySelector('[data-role="cond-value"]'), '0.7');
        fn_click(q(view2, 'cond-save'));
        expect(onSave2).toHaveBeenCalledWith('${target.conf >= 0.7}');
    });

    test('(d) Remove condition saves null', () => {
        const { view, onSave } = renderDialog(GOLDEN);
        fn_click(q(view, 'cond-remove'));
        expect(onSave).toHaveBeenCalledWith(null);
    });

    test('(e) a quote in a value blocks Save', () => {
        const { view, onSave } = renderDialog(GOLDEN);
        fn_type(qa(view, 'cond-value')[0], "survivor's phone");
        expect(q(view, 'cond-row-problem').textContent).toBe("text can't contain '");
        fn_click(q(view, 'cond-save'));
        expect(onSave).not.toHaveBeenCalled();
        expect(q(view, 'cond-problems')).not.toBeNull();
    });

    test('(f) a condition the builder cannot show opens on the Expression tab', () => {
        const c_src = '${dist(target.pos, self.pos) < 50}';
        const { view, onSave } = renderDialog(c_src);
        expect(q(view, 'cond-expr-input').value).toBe('dist(target.pos, self.pos) < 50');
        expect(q(view, 'cond-too-complex')).not.toBeNull();
        expect(q(view, 'cond-row')).toBeNull();
        fn_click(q(view, 'cond-save'));
        expect(onSave).toHaveBeenCalledWith(c_src);
    });

    test("(g) a lone '=' in the expression shows the == hint and a caret", () => {
        const { view } = renderDialog('${dist(target.pos, self.pos) < 50}');
        fn_type(q(view, 'cond-expr-input'), "target.cls = 'person'");
        expect(q(view, 'cond-expr-error').textContent)
            .toContain('use == to compare, not =');
        expect(q(view, 'cond-expr-caret').textContent).toBe('           ^');
    });

    test("(h) a root the trigger doesn't offer shows the root error", () => {
        const { view } = renderDialog('${dist(target.pos, self.pos) < 50}');
        fn_type(q(view, 'cond-expr-input'), 'alloc.sector == 1');
        expect(q(view, 'cond-expr-error').textContent).toContain("'alloc' isn't available");
    });

    test('(i) a chip click inserts its text at the caret with spaces', () => {
        const { view } = renderDialog('${dist(target.pos, self.pos) < 50}');
        const input = q(view, 'cond-expr-input');
        fn_type(input, 'self.bat');
        input.selectionStart = input.selectionEnd = 0;
        fn_click(qa(view, 'cond-chip-op').find((c) => c.getAttribute('data-value') === '=='));
        expect(input.value).toBe('== self.bat');
        input.selectionStart = input.selectionEnd = input.value.length;
        fn_click(qa(view, 'cond-chip-field').find((c) => c.getAttribute('data-value') === 'target.cls'));
        expect(input.value).toBe('== self.bat target.cls');
    });

    test('(j) Builder ↔ Expression keeps the text', () => {
        const { view, onSave } = renderDialog(GOLDEN);
        fn_click(q(view, 'cond-tab-expr'));
        expect(q(view, 'cond-expr-input').value)
            .toBe("target.cls == 'person' && target.st == 'confirmed'");
        fn_click(q(view, 'cond-tab-builder'));
        expect(qa(view, 'cond-row')).toHaveLength(2);
        fn_click(q(view, 'cond-tab-expr'));
        expect(q(view, 'cond-expr-input').value)
            .toBe("target.cls == 'person' && target.st == 'confirmed'");
        fn_click(q(view, 'cond-save'));
        expect(onSave).toHaveBeenCalledWith(GOLDEN);
    });

    test('(k) a non-builder expression refuses the Builder tab', () => {
        const { view } = renderDialog('${dist(target.pos, self.pos) < 50}');
        fn_click(q(view, 'cond-tab-builder'));
        expect(q(view, 'cond-expr-complex')).not.toBeNull();
        expect(q(view, 'cond-expr-input')).not.toBeNull();
        expect(q(view, 'cond-row')).toBeNull();
    });

    test("(l) the 'A confirmed person' preset fills two rows and previews the exact text", () => {
        const { view } = renderDialog('', fn_whenFields(OP, 'sys.target_new'), 'sys.target_new');
        expect(q(view, 'cond-row')).toBeNull();
        fn_select(q(view, 'cond-presets'), 'confirmed_person');
        expect(qa(view, 'cond-row')).toHaveLength(2);
        expect(q(view, 'cond-preview-text').textContent)
            .toBe("${target.cls == 'person' && target.st == 'confirmed'}");
    });

    test('(m) a preset on existing rows asks to replace first', () => {
        const { view } = renderDialog(GOLDEN);
        expect(qa(view, 'cond-row')).toHaveLength(2);
        fn_select(q(view, 'cond-presets'), 'min_bat');
        expect(q(view, 'cond-preset-confirm')).not.toBeNull();
        expect(qa(view, 'cond-row')).toHaveLength(2);
        fn_click(q(view, 'cond-preset-no'));
        expect(q(view, 'cond-preset-confirm')).toBeNull();
        expect(qa(view, 'cond-row')).toHaveLength(2);
        fn_select(q(view, 'cond-presets'), 'min_bat');
        fn_click(q(view, 'cond-preset-yes'));
        expect(qa(view, 'cond-row')).toHaveLength(1);
        expect(q(view, 'cond-preview-text').textContent).toBe('${self.bat >= 40}');
    });

    test('(n) presets that need target fields hide on a non-target trigger', () => {
        const { view } = renderDialog('', fn_whenFields(OP, 'doorbell'), 'doorbell');
        const c_opts = [...q(view, 'cond-presets').querySelectorAll('option')]
            .map((o) => o.getAttribute('value'));
        expect(c_opts).toEqual(['', 'min_bat']);
    });

    test('a sub-group, the battery warning and is-one-of chips', () => {
        const { view, onSave } = renderDialog("${target.st == 'confirmed' && (self.bat >= 40 || self.role == 'mast')}");
        expect(qa(view, 'cond-group')).toHaveLength(1);
        expect(q(view, 'cond-bat-warn')).not.toBeNull();
        const row = qa(view, 'cond-row')[0];
        fn_select(row.querySelector('[data-role="cond-op"]'), 'in');
        const chips = qa(view, 'cond-chip').filter((c) => c.getAttribute('aria-pressed') === 'true');
        expect(chips.map((c) => c.getAttribute('data-value'))).toEqual(['confirmed']);
        fn_click(qa(view, 'cond-chip').find((c) => c.getAttribute('data-value') === 'served'));
        fn_click(qa(view, 'cond-group-remove')[0]);
        expect(q(view, 'cond-bat-warn')).toBeNull();
        fn_click(q(view, 'cond-save'));
        expect(onSave).toHaveBeenCalledWith("${in(target.st, ['confirmed', 'served'])}");
    });

    test('Cancel and Escape close without saving', () => {
        const { view, onSave, onClose } = renderDialog(GOLDEN);
        fn_click(q(view, 'cond-cancel'));
        act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
        expect(onClose).toHaveBeenCalledTimes(2);
        expect(onSave).not.toHaveBeenCalled();
    });
});
