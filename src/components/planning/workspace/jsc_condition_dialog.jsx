/**
 * MP-0352 (WHEN-5) — ClssConditionDialog: the trigger `when` editor.
 *
 * Replaces the free-text prompt behind the flow view's `when` button.
 * The Builder tab edits the condition as rows (field · operator ·
 * value) joined by all/any with one level of sub-groups; the fields come
 * from fn_whenFields (what the trigger event exposes). The rows are
 * saved as ordinary DE-EXPR text through fn_rowsToExpr — the language
 * itself never changes. A saved condition the builder can't show
 * (fn_exprToRows → null) opens on the Expression tab.
 *
 * MP-0353 (WHEN-6) — the Expression tab is editable: a monospace input
 * holds the inner text between fixed '${' / '}' labels, checked live
 * (parse → roots → known functions) with friendly hints from
 * fn_exprHint, field/operator chips that insert at the caret, and a
 * Builder switch that only works when the text fits the rows shape.
 *
 * MP-0354 (WHEN-7) — a 'Presets' select next to 'Add group' drops a
 * whole SAR shortcut (WHEN_PRESETS) into the rows, asking first when
 * rows already exist. Only presets whose fields the trigger actually
 * offers are listed.
 *
 * p_event    — trigger event name (header)
 * p_mission  — mission id (header)
 * p_value    — current `when` string or ''
 * p_fields   — ExprField[] from fn_whenFields
 * p_onSave   — fn(valueOrNull): null removes the condition
 * p_onClose  — fn() closes without saving
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import {
    fn_exprToRows, fn_rowsToExpr, fn_rowProblem, fn_groupProblems, fn_numLit,
} from '../../../js/core/mission/expr/exprRows';
import { fn_rowsToSentence } from '../../../js/core/mission/expr/exprSentence';
import {
    EXPR_MAX_SRC_BYTES, fn_isExpr, fn_parseExpr, fn_exprRoots, fn_exprCalls,
    fn_exprBuiltinArity,
} from '../../../js/core/mission/expr/expr';
import { fn_whenRoots } from '../../../js/core/mission/expr/exprCatalog';
import { fn_exprHint } from '../../../js/core/mission/expr/exprHints';
import {
    WHEN_PRESETS, fn_presetFits, fn_presetGroup,
} from '../../../js/core/mission/expr/exprPresets';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...p_opts });
}

const C_ROOTS = ['target', 'event', 'self', 'op'];
const C_OP_CHIPS = ['==', '!=', '<', '<=', '>', '>=', '&&', '||', '!',
    'in(x, [ ])', 'dist(a, b)', 'contains(poly, p)'];
const C_BUILDER_TYPES = new Set(['string', 'number', 'boolean']);
const C_OPS_BY_TYPE = {
    string: ['eq', 'ne', 'in'],
    number: ['eq', 'ne', 'lt', 'le', 'gt', 'ge'],
    boolean: ['eq'],
};

const C_COLORS = {
    card: '#161d2b', line: 'rgba(255,255,255,0.10)', text: '#e9ecef', muted: '#adb5bd',
    accent: '#74c0fc', err: '#ff6b6b', warn: '#ffd43b',
};

function fn_rootLabel(p_root) {
    switch (p_root) {
        case 'target': return fn_T('condRootTarget', 'target');
        case 'event': return fn_T('condRootEvent', 'event');
        case 'self': return fn_T('condRootSelf', 'this drone');
        default: return fn_T('condRootOp', 'operation');
    }
}

function fn_opLabel(p_op) {
    switch (p_op) {
        case 'eq': return fn_T('condOpEq', 'is');
        case 'ne': return fn_T('condOpNe', 'is not');
        case 'in': return fn_T('condOpIn', 'is one of');
        case 'lt': return fn_T('condOpLt', 'below');
        case 'le': return fn_T('condOpLe', 'at most');
        case 'gt': return fn_T('condOpGt', 'above');
        default: return fn_T('condOpGe', 'at least');
    }
}

/** UTF-8 byte length (the unit of the 512-byte limit). */
function fn_bytes(p_s) {
    return encodeURIComponent(p_s).replace(/%[0-9A-F]{2}/g, 'x').length;
}

/** the builder type of a row: its catalog field's type, else guessed from the value. */
function fn_rowType(p_row, p_fields) {
    const c_field = p_fields.find((f) => f.path === p_row.field);
    if (c_field !== undefined && C_BUILDER_TYPES.has(c_field.type)) return c_field.type;
    const c_kind = p_row.value.kind;
    if (c_kind === 'num' || c_kind === 'path') return 'number';
    if (c_kind === 'bool') return 'boolean';
    return 'string';
}

/** the default row for a freshly picked field. */
function fn_freshRow(p_field) {
    if (p_field === undefined) return { field: '', op: 'eq', value: { kind: 'str', v: '' } };
    if (p_field.type === 'number') return { field: p_field.path, op: 'ge', value: { kind: 'num', v: NaN }, txt: '' };
    if (p_field.type === 'boolean') return { field: p_field.path, op: 'eq', value: { kind: 'bool', v: true } };
    return { field: p_field.path, op: 'eq', value: { kind: 'str', v: p_field.values?.[0] ?? '' } };
}

/** switching between 'is one of' and a single-value operator keeps the value. */
function fn_withOp(p_row, p_op) {
    const c_val = p_row.value;
    if (p_op === 'in' && c_val.kind !== 'strs') {
        const c_v = c_val.kind === 'str' && c_val.v !== '' ? [c_val.v] : [];
        return { ...p_row, op: p_op, value: { kind: 'strs', v: c_v } };
    }
    if (p_op !== 'in' && c_val.kind === 'strs') {
        return { ...p_row, op: p_op, value: { kind: 'str', v: c_val.v[0] ?? '' } };
    }
    return { ...p_row, op: p_op };
}

export class ClssConditionDialog extends React.Component {
    constructor(props) {
        super(props);
        const c_value = props.p_value ?? '';
        const c_opened = c_value === '' ? null : fn_exprToRows(c_value);
        const c_complexAtOpen = c_value !== '' && c_opened === null;
        this.state = {
            m_group: c_opened ?? { match: 'all', rows: [], groups: [] },
            m_tab: c_complexAtOpen ? 'expr' : 'builder',
            // the Expression tab's inner text (without the '${…}' wrapper)
            m_exprInner: (fn_isExpr(c_value) ? c_value.slice(2, -1) : ''),
            // a Builder click on a non-builder expression pins this until
            // the text changes
            m_switchErr: false,
            m_problems: [],
            // a preset picked while rows exist waits here for a yes/no
            m_presetAsk: null,
        };
        this.m_inputRef = React.createRef();
        this.m_onKey = null;
    }

    componentDidMount() {
        const me = this;
        this.m_onKey = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                me.props.p_onClose?.();
            }
        };
        window.addEventListener('keydown', this.m_onKey);
    }

    componentWillUnmount() {
        if (this.m_onKey !== null) {
            window.removeEventListener('keydown', this.m_onKey);
            this.m_onKey = null;
        }
    }

    fn_edit(p_next) {
        this.setState({ m_group: p_next, m_problems: [], m_presetAsk: null });
    }

    /** a preset replaces the rows — outright when empty, after a yes/no when not. */
    fn_pickPreset(p_id) {
        const c_fields = this.props.p_fields ?? [];
        const c_presets = WHEN_PRESETS.filter((p) => fn_presetFits(p, c_fields));
        const c_preset = c_presets.find((p) => p.id === p_id);
        if (c_preset === undefined) return;
        const m_group = this.state.m_group;
        if (m_group.rows.length === 0 && m_group.groups.length === 0) {
            this.fn_edit(fn_presetGroup(c_preset));
            return;
        }
        this.setState({ m_presetAsk: c_preset.id });
    }

    fn_applyPreset() {
        const c_fields = this.props.p_fields ?? [];
        const c_presets = WHEN_PRESETS.filter((p) => fn_presetFits(p, c_fields));
        const c_presetAsked = c_presets.find((p) => p.id === this.state.m_presetAsk);
        if (c_presetAsked !== undefined) this.fn_edit(fn_presetGroup(c_presetAsked));
    }

    /** Builder → Expression: the input takes the rows' inner text. */
    fn_showExpr() {
        const c_src = fn_rowsToExpr(this.state.m_group);
        this.setState({
            m_exprInner: c_src === '' ? '' : c_src.slice(2, -1),
            m_switchErr: false,
            m_tab: 'expr',
        });
    }

    /** Expression → Builder: only when the text fits the builder's shape. */
    fn_showBuilder() {
        const c_exprTrim = this.state.m_exprInner.trim();
        const c_rows = c_exprTrim === '' ? { match: 'all', rows: [], groups: [] }
            : fn_exprToRows('${' + c_exprTrim + '}');
        if (c_rows === null) { this.setState({ m_switchErr: true }); return; }
        this.setState({ m_group: c_rows, m_problems: [], m_switchErr: false, m_tab: 'builder' });
    }

    /** the first problem with the typed expression — parse, then roots,
     *  then unknown calls — or null when it checks out. */
    fn_exprProblem(p_inner) {
        const c_fields = this.props.p_fields ?? [];
        if (p_inner.trim() === '') return null;
        const c_parsed = fn_parseExpr(p_inner);
        if (!c_parsed.ok) {
            const c_n = Number(c_parsed.path.slice(4));
            return {
                msg: `${fn_exprHint(p_inner, c_parsed)} — ${c_parsed.error} · ${c_parsed.path}`,
                pos: Number.isFinite(c_n) ? c_n : 0,
            };
        }
        const c_allowed = fn_whenRoots(c_fields);
        const c_bad = fn_exprRoots(c_parsed.ast).find((r) => !c_allowed.includes(r));
        if (c_bad !== undefined) {
            return { msg: fn_T('condExprRootErr',
                "'{{root}}' isn't available for this trigger — use {{list}}",
                { root: c_bad, list: c_allowed.join(', ') }) };
        }
        const c_badFn = fn_exprCalls(c_parsed.ast).find((n) => fn_exprBuiltinArity(n) === undefined);
        if (c_badFn !== undefined) {
            return { msg: fn_T('condExprFnErr', 'unknown function {{name}}', { name: c_badFn }) };
        }
        return null;
    }

    /** insert chip text at the input caret, padded with spaces. */
    fn_insertChip(p_text) {
        const m_exprInner = this.state.m_exprInner;
        const c_el = this.m_inputRef.current;
        const c_start = c_el?.selectionStart ?? m_exprInner.length;
        const c_end = c_el?.selectionEnd ?? c_start;
        const c_pre = m_exprInner.slice(0, c_start);
        const c_post = m_exprInner.slice(c_end);
        const c_left = (c_pre === '' || c_pre.endsWith(' ')) ? c_pre : c_pre + ' ';
        const c_right = (c_post === '' || c_post.startsWith(' ')) ? c_post : ' ' + c_post;
        this.setState({ m_exprInner: c_left + p_text + c_right, m_switchErr: false });
        const c_caret = (c_left + p_text).length;
        setTimeout(() => {
            if (c_el === null || c_el === undefined) return;
            c_el.focus();
            c_el.setSelectionRange(c_caret, c_caret);
        }, 0);
    }

    /** p_gi = -1 for the top group, else the sub-group index. */
    fn_setRow(p_gi, p_ri, p_row) {
        const m_group = this.state.m_group;
        if (p_gi < 0) {
            this.fn_edit({ ...m_group, rows: m_group.rows.map((r, i) => (i === p_ri ? p_row : r)) });
        } else {
            this.fn_edit({ ...m_group, groups: m_group.groups.map((g, gi) => (gi !== p_gi ? g
                : { ...g, rows: g.rows.map((r, i) => (i === p_ri ? p_row : r)) })) });
        }
    }

    fn_removeRow(p_gi, p_ri) {
        const m_group = this.state.m_group;
        if (p_gi < 0) {
            this.fn_edit({ ...m_group, rows: m_group.rows.filter((_r, i) => i !== p_ri) });
        } else {
            this.fn_edit({ ...m_group, groups: m_group.groups.map((g, gi) => (gi !== p_gi ? g
                : { ...g, rows: g.rows.filter((_r, i) => i !== p_ri) })) });
        }
    }

    fn_addRow(p_gi) {
        const c_fields = this.props.p_fields ?? [];
        const c_builderFields = c_fields.filter((f) => C_BUILDER_TYPES.has(f.type));
        const m_group = this.state.m_group;
        const c_row = fn_freshRow(c_builderFields[0]);
        if (p_gi < 0) this.fn_edit({ ...m_group, rows: [...m_group.rows, c_row] });
        else this.fn_edit({ ...m_group, groups: m_group.groups.map((g, gi) => (gi !== p_gi ? g : { ...g, rows: [...g.rows, c_row] })) });
    }

    fn_addGroup() {
        const c_fields = this.props.p_fields ?? [];
        const c_builderFields = c_fields.filter((f) => C_BUILDER_TYPES.has(f.type));
        const m_group = this.state.m_group;
        const fn_subMatch = (p_top) => (p_top === 'all' ? 'any' : 'all');
        this.fn_edit({ ...m_group, groups: [...m_group.groups,
            { match: fn_subMatch(m_group.match), rows: [fn_freshRow(c_builderFields[0])], groups: [] }] });
    }

    fn_setMatch(p_match) {
        const m_group = this.state.m_group;
        const fn_subMatch = (p_top) => (p_top === 'all' ? 'any' : 'all');
        this.fn_edit({ ...m_group, match: p_match,
            groups: m_group.groups.map((g) => ({ ...g, match: fn_subMatch(p_match) })) });
    }

    fn_save() {
        const { m_tab, m_exprInner, m_group } = this.state;
        const c_exprTrim = m_exprInner.trim();
        if (m_tab === 'expr') {
            this.props.p_onSave?.(c_exprTrim === '' ? null : '${' + c_exprTrim + '}');
            return;
        }
        const c_problems = fn_groupProblems(m_group);
        if (c_problems.length > 0) { this.setState({ m_problems: c_problems }); return; }
        const c_expr = fn_rowsToExpr(m_group);
        this.props.p_onSave?.(c_expr === '' ? null : c_expr);
    }

    fn_renderValue(p_row, p_type, p_onRow) {
        const c_fields = this.props.p_fields ?? [];
        const c_paramNums = c_fields.filter((f) => f.root === 'op' && f.type === 'number');
        const c_field = c_fields.find((f) => f.path === p_row.field);
        const c_val = p_row.value;
        if (p_type === 'boolean') {
            return (
                <select className="form-select form-select-sm" style={{ width: '90px' }} data-role="cond-value"
                    value={c_val.v === false ? 'no' : 'yes'}
                    onChange={(e) => p_onRow({ ...p_row, value: { kind: 'bool', v: e.target.value === 'yes' } })}>
                    <option value="yes">{fn_T('condYes', 'yes')}</option>
                    <option value="no">{fn_T('condNo', 'no')}</option>
                </select>);
        }
        if (p_type === 'number') {
            const c_usePath = c_val.kind === 'path';
            return (
                <React.Fragment>
                    {c_usePath ? (
                        <select className="form-select form-select-sm" style={{ width: '170px' }} data-role="cond-value"
                            value={c_val.v}
                            onChange={(e) => p_onRow({ ...p_row, value: { kind: 'path', v: e.target.value } })}>
                            {c_paramNums.every((f) => f.path !== c_val.v) && <option value={c_val.v}>{c_val.v}</option>}
                            {c_paramNums.map((f) => <option key={'pn' + f.path} value={f.path}>{f.label}</option>)}
                        </select>
                    ) : (
                        <input type="text" inputMode="decimal" className="form-control form-control-sm"
                            style={{ width: '90px' }} data-role="cond-value"
                            placeholder={fn_T('condNumberPh', 'number')}
                            value={p_row.txt ?? (Number.isFinite(c_val.v) ? fn_numLit(c_val.v) : '')}
                            onChange={(e) => {
                                const c_txt = e.target.value;
                                const c_num = c_txt.trim() === '' ? NaN : Number(c_txt);
                                p_onRow({ ...p_row, txt: c_txt, value: { kind: 'num', v: c_num } });
                            }} />)}
                    {c_field?.unit !== undefined && !c_usePath && (
                        <span style={{ color: C_COLORS.muted }}>{c_field.unit}</span>)}
                    {(c_paramNums.length > 0 && p_row.field.startsWith('op.') !== true) && (
                        <label className="d-flex align-items-center gap-1 mb-0" style={{ color: C_COLORS.muted }}
                            title={fn_T('condUseFieldTip', 'compare with an operation parameter instead of a number')}>
                            <input type="checkbox" className="form-check-input mt-0" data-role="cond-use-field"
                                checked={c_usePath}
                                onChange={(e) => p_onRow(e.target.checked
                                    ? { ...p_row, txt: undefined, value: { kind: 'path', v: c_paramNums[0].path } }
                                    : { ...p_row, txt: '', value: { kind: 'num', v: NaN } })} />
                            {fn_T('condUseField', 'use field')}
                        </label>)}
                </React.Fragment>);
        }
        const c_known = c_field?.values ?? [];
        if (p_row.op === 'in') {
            const c_sel = c_val.kind === 'strs' ? c_val.v : [];
            const c_chips = [...c_known, ...c_sel.filter((s) => !c_known.includes(s))];
            const fn_toggle = (p_v) => p_onRow({ ...p_row, value: { kind: 'strs',
                v: c_sel.includes(p_v) ? c_sel.filter((s) => s !== p_v) : [...c_sel, p_v] } });
            return (
                <span className="d-flex flex-wrap align-items-center gap-1" data-role="cond-value-chips">
                    {c_chips.map((v) => (
                        <button key={'ch' + v} type="button" aria-pressed={c_sel.includes(v)}
                            className={'btn btn-sm py-0 ' + (c_sel.includes(v) ? 'btn-info' : 'btn-outline-light')}
                            data-role="cond-chip" data-value={v} onClick={() => fn_toggle(v)}>{v}</button>))}
                    <input type="text" className="form-control form-control-sm" style={{ width: '110px' }}
                        data-role="cond-chip-add" placeholder={fn_T('condAddValue', 'add value…')}
                        onKeyDown={(e) => {
                            const c_v = e.currentTarget.value.trim();
                            if (e.key !== 'Enter' || c_v === '') return;
                            e.preventDefault();
                            if (!c_sel.includes(c_v)) fn_toggle(c_v);
                            e.currentTarget.value = '';
                        }} />
                </span>);
        }
        const c_listId = 'cond-values-' + p_row.field.replace(/\./g, '-');
        return (
            <React.Fragment>
                <input type="text" className="form-control form-control-sm" style={{ width: '150px' }}
                    data-role="cond-value" list={c_known.length > 0 ? c_listId : undefined}
                    placeholder={fn_T('condValuePh', 'value')}
                    value={c_val.kind === 'str' ? c_val.v : ''}
                    onChange={(e) => p_onRow({ ...p_row, value: { kind: 'str', v: e.target.value } })} />
                {c_known.length > 0 && (
                    <datalist id={c_listId}>
                        {c_known.map((v) => <option key={'dl' + v} value={v} />)}
                    </datalist>)}
            </React.Fragment>);
    }

    fn_renderRow(p_gi, p_row, p_ri) {
        const c_fields = this.props.p_fields ?? [];
        const c_builderFields = c_fields.filter((f) => C_BUILDER_TYPES.has(f.type));
        const c_type = fn_rowType(p_row, c_fields);
        const c_inCatalog = c_builderFields.some((f) => f.path === p_row.field);
        const c_problem = fn_rowProblem(p_row);
        const fn_onRow = (p_next) => this.fn_setRow(p_gi, p_ri, p_next);
        return (
            <div key={'r' + p_gi + '.' + p_ri} data-role="cond-row" className="mb-1">
                <div className="d-flex flex-wrap align-items-center gap-1">
                    <select className="form-select form-select-sm" style={{ width: '200px' }} data-role="cond-field"
                        value={p_row.field}
                        onChange={(e) => fn_onRow(fn_freshRow(c_builderFields.find((f) => f.path === e.target.value)))}>
                        {p_row.field === '' && <option value="">{fn_T('condPickField', 'pick a field…')}</option>}
                        {(p_row.field !== '' && !c_inCatalog) && <option value={p_row.field}>{p_row.field}</option>}
                        {C_ROOTS.map((root) => {
                            const c_list = c_builderFields.filter((f) => f.root === root);
                            if (c_list.length === 0) return null;
                            return (
                                <optgroup key={'og' + root} label={fn_rootLabel(root)}>
                                    {c_list.map((f) => (
                                        <option key={'f' + f.path} value={f.path} title={f.desc}>
                                            {f.unit !== undefined ? `${f.label} (${f.unit})` : f.label}
                                        </option>))}
                                </optgroup>);
                        })}
                    </select>
                    <select className="form-select form-select-sm" style={{ width: '110px' }} data-role="cond-op"
                        value={p_row.op}
                        onChange={(e) => fn_onRow(fn_withOp(p_row, e.target.value))}>
                        {C_OPS_BY_TYPE[c_type].map((op) => <option key={'op' + op} value={op}>{fn_opLabel(op)}</option>)}
                    </select>
                    {this.fn_renderValue(p_row, c_type, fn_onRow)}
                    <button type="button" className="btn btn-sm btn-outline-danger py-0 ms-auto"
                        data-role="cond-row-remove" title={fn_T('condRemoveRow', 'remove this condition')}
                        aria-label={fn_T('condRemoveRow', 'remove this condition')}
                        onClick={() => this.fn_removeRow(p_gi, p_ri)}>✕</button>
                </div>
                {c_problem !== null && (
                    <div style={{ color: C_COLORS.err, fontSize: '12px' }} data-role="cond-row-problem">{c_problem}</div>)}
            </div>);
    }

    render() {
        const p_props = this.props;
        const { m_group, m_tab, m_exprInner, m_switchErr, m_problems, m_presetAsk } = this.state;
        const c_fields = p_props.p_fields ?? [];
        const c_exprTrim = m_exprInner.trim();
        const c_expr = m_tab === 'expr'
            ? (c_exprTrim === '' ? '' : '${' + c_exprTrim + '}')
            : fn_rowsToExpr(m_group);
        const c_inner = c_expr === '' ? '' : c_expr.slice(2, -1);
        const c_usesBat = m_group.rows.concat(...m_group.groups.map((g) => g.rows))
            .some((r) => r.field === 'self.bat');
        const c_exprErr = m_tab === 'expr' ? this.fn_exprProblem(m_exprInner) : null;
        const c_tooComplex = c_exprTrim !== '' && c_exprErr === null
            && fn_exprToRows('${' + c_exprTrim + '}') === null;
        // a preset is offered only when the trigger offers every field it reads
        const c_presets = WHEN_PRESETS.filter((p) => fn_presetFits(p, c_fields));
        const c_presetAsked = c_presets.find((p) => p.id === m_presetAsk);

        return (
            <div data-role="cond-dialog" role="dialog" aria-modal="true"
                style={{ position: 'fixed', inset: 0, zIndex: 1060, background: 'rgba(0,0,0,0.5)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div className="card" style={{ width: '100%', maxWidth: '640px', maxHeight: '90vh', overflowY: 'auto',
                    background: C_COLORS.card, color: C_COLORS.text, border: '1px solid ' + C_COLORS.line, fontSize: '13px' }}>
                    <div className="card-header d-flex align-items-start gap-2" style={{ borderColor: C_COLORS.line }}
                        data-role="cond-header">
                        <div>
                            <strong>{fn_T('flowWhenTitle', 'Trigger condition')}</strong>
                            <div style={{ color: C_COLORS.muted }}>
                                {fn_T('condSubtitle', 'Start {{mission}} on {{event}} only when…',
                                    { mission: p_props.p_mission ?? '', event: p_props.p_event ?? '' })}
                            </div>
                        </div>
                        <div className="btn-group btn-group-sm ms-auto" role="tablist">
                            <button type="button" role="tab" aria-selected={m_tab === 'builder'}
                                className={'btn py-0 ' + (m_tab === 'builder' ? 'btn-info' : 'btn-outline-info')}
                                data-role="cond-tab-builder" onClick={() => this.fn_showBuilder()}>
                                {fn_T('condTabBuilder', 'Builder')}</button>
                            <button type="button" role="tab" aria-selected={m_tab === 'expr'}
                                className={'btn py-0 ' + (m_tab === 'expr' ? 'btn-info' : 'btn-outline-info')}
                                data-role="cond-tab-expr" onClick={() => this.fn_showExpr()}>
                                {fn_T('condTabExpr', 'Expression')}</button>
                        </div>
                    </div>

                    <div className="card-body">
                        {m_tab === 'expr' && c_tooComplex && (
                            <div className="mb-2" style={{ color: C_COLORS.warn }} data-role="cond-too-complex">
                                {fn_T('condTooComplex', 'This condition is too complex for the builder.')}</div>)}

                        {m_tab === 'builder' && (
                            <React.Fragment>
                                <div className="d-flex align-items-center gap-1 mb-2">
                                    <span>{fn_T('condMatchPre', 'Match')}</span>
                                    <select className="form-select form-select-sm" style={{ width: '80px' }} data-role="cond-match"
                                        value={m_group.match} onChange={(e) => this.fn_setMatch(e.target.value)}>
                                        <option value="all">{fn_T('condMatchAll', 'all')}</option>
                                        <option value="any">{fn_T('condMatchAny', 'any')}</option>
                                    </select>
                                    <span>{fn_T('condMatchPost', 'of these')}</span>
                                </div>

                                {m_group.rows.length === 0 && m_group.groups.length === 0 && (
                                    <div className="mb-2" style={{ color: C_COLORS.muted }} data-role="cond-empty">
                                        {fn_T('condEmpty', 'No conditions yet: the mission starts on every {{event}}.',
                                            { event: p_props.p_event ?? '' })}</div>)}

                                {m_group.rows.map((r, i) => this.fn_renderRow(-1, r, i))}

                                {m_group.groups.map((g, gi) => (
                                    <div key={'g' + gi} data-role="cond-group" className="ps-2 my-2"
                                        style={{ borderLeft: '3px solid ' + C_COLORS.accent }}>
                                        <div className="d-flex align-items-center mb-1" style={{ color: C_COLORS.accent }}>
                                            <span>{g.match === 'any'
                                                ? fn_T('condGroupAny', 'and any of')
                                                : fn_T('condGroupAll', 'or all of')}</span>
                                            <button type="button" className="btn btn-link btn-sm py-0 ms-auto"
                                                data-role="cond-group-remove"
                                                onClick={() => this.fn_edit({ ...m_group, groups: m_group.groups.filter((_g, i) => i !== gi) })}>
                                                {fn_T('condRemoveGroup', 'remove group')}</button>
                                        </div>
                                        {g.rows.map((r, i) => this.fn_renderRow(gi, r, i))}
                                        <button type="button" className="btn btn-outline-info btn-sm py-0"
                                            data-role="cond-add-row" onClick={() => this.fn_addRow(gi)}>
                                            {fn_T('condAddRow', 'Add condition')}</button>
                                    </div>))}

                                <div className="d-flex gap-1 mt-1">
                                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                                        data-role="cond-add-row" onClick={() => this.fn_addRow(-1)}>
                                        {fn_T('condAddRow', 'Add condition')}</button>
                                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                                        data-role="cond-add-group" onClick={() => this.fn_addGroup()}>
                                        {fn_T('condAddGroup', 'Add group')}</button>
                                    {c_presets.length > 0 && (
                                        <select className="form-select form-select-sm ms-auto"
                                            style={{ width: '170px' }} data-role="cond-presets" value=""
                                            onChange={(e) => this.fn_pickPreset(e.target.value)}>
                                            <option value="">{fn_T('condPresets', 'Presets…')}</option>
                                            {c_presets.map((p) => (
                                                <option key={'ps' + p.id} value={p.id}>{p.label}</option>))}
                                        </select>)}
                                </div>
                                {c_presetAsked !== undefined && (
                                    <div className="d-flex align-items-center gap-2 mt-1"
                                        style={{ color: C_COLORS.warn }} data-role="cond-preset-confirm">
                                        <span>{fn_T('condPresetReplace', 'Replace current rows?')}</span>
                                        <button type="button" className="btn btn-outline-warning btn-sm py-0"
                                            data-role="cond-preset-yes" onClick={() => this.fn_applyPreset()}>
                                            {fn_T('condYes', 'yes')}</button>
                                        <button type="button" className="btn btn-outline-light btn-sm py-0"
                                            data-role="cond-preset-no" onClick={() => this.setState({ m_presetAsk: null })}>
                                            {fn_T('condNo', 'no')}</button>
                                    </div>)}

                                <div className="mt-2" style={{ color: C_COLORS.text }} data-role="cond-sentence">
                                    {fn_rowsToSentence(m_group, c_fields)}</div>
                                {c_usesBat && (
                                    <div className="mt-1" style={{ color: C_COLORS.warn, fontSize: '12px' }} data-role="cond-bat-warn">
                                        {fn_T('condBatWarn', 'On a static sensor battery reads −1, so this row is never true there.')}
                                    </div>)}
                            </React.Fragment>)}

                        {m_tab === 'expr' && (
                            <div data-role="cond-expr">
                                <div className="d-flex align-items-center gap-1">
                                    <span style={{ color: C_COLORS.muted, fontFamily: 'monospace' }}>{'${'}</span>
                                    <input ref={this.m_inputRef} type="text" className="form-control form-control-sm"
                                        data-role="cond-expr-input" style={{ fontFamily: 'monospace' }}
                                        aria-label={fn_T('condExprInput', 'condition expression')}
                                        value={m_exprInner}
                                        onChange={(e) => { this.setState({ m_exprInner: e.target.value, m_switchErr: false }); }} />
                                    <span style={{ color: C_COLORS.muted, fontFamily: 'monospace' }}>{'}'}</span>
                                </div>
                                {c_exprErr !== null && (
                                    <div className="mt-1" style={{ color: C_COLORS.err, fontSize: '12px' }}
                                        data-role="cond-expr-error">{c_exprErr.msg}</div>)}
                                {c_exprErr?.pos !== undefined && (
                                    <div style={{ color: C_COLORS.err, fontFamily: 'monospace', fontSize: '12px',
                                        whiteSpace: 'pre', paddingLeft: '9px' }}
                                        data-role="cond-expr-caret" aria-hidden="true">
                                        {' '.repeat(c_exprErr.pos) + '^'}</div>)}
                                {m_switchErr && (
                                    <div className="mt-1" style={{ color: C_COLORS.warn, fontSize: '12px' }}
                                        data-role="cond-expr-complex">
                                        {fn_T('condExprComplex',
                                            'This condition is too complex for the builder — keep editing here.')}</div>)}
                                <div className="d-flex flex-wrap align-items-center gap-1 mt-2">
                                    {c_fields.map((f) => (
                                        <button key={'ef' + f.path} type="button"
                                            className="btn btn-outline-info btn-sm py-0"
                                            style={{ fontFamily: 'monospace' }}
                                            data-role="cond-chip-field" data-value={f.path} title={f.desc}
                                            onClick={() => this.fn_insertChip(f.path)}>{f.path}</button>))}
                                </div>
                                <div className="d-flex flex-wrap align-items-center gap-1 mt-1">
                                    {C_OP_CHIPS.map((t) => (
                                        <button key={'eo' + t} type="button"
                                            className="btn btn-outline-light btn-sm py-0"
                                            style={{ fontFamily: 'monospace' }}
                                            data-role="cond-chip-op" data-value={t}
                                            onClick={() => this.fn_insertChip(t)}>{t}</button>))}
                                </div>
                            </div>)}

                        <div className="mt-2 p-2 rounded" style={{ background: 'rgba(0,0,0,0.3)' }} data-role="cond-preview">
                            <div className="d-flex" style={{ color: C_COLORS.muted, fontSize: '12px' }}>
                                <span>{fn_T('condSavedAs', 'Saved as')}</span>
                                <span className="ms-auto" data-role="cond-bytes"
                                    style={{ color: fn_bytes(c_inner) > EXPR_MAX_SRC_BYTES ? C_COLORS.err : C_COLORS.muted }}>
                                    {fn_T('condBytes', '{{n}} / {{max}} bytes', { n: fn_bytes(c_inner), max: EXPR_MAX_SRC_BYTES })}
                                </span>
                            </div>
                            <code data-role="cond-preview-text" style={{ color: C_COLORS.accent, wordBreak: 'break-all' }}>
                                {c_expr === '' ? fn_T('condNone', '(no condition: always starts)') : c_expr}</code>
                        </div>

                        {m_problems.length > 0 && (
                            <div className="mt-2" style={{ color: C_COLORS.err }} data-role="cond-problems">
                                {fn_T('condProblems', 'Fix these before saving:')}
                                <ul className="mb-0">
                                    {m_problems.map((p, i) => <li key={'pb' + i}>{p.message}</li>)}
                                </ul>
                            </div>)}
                    </div>

                    <div className="card-footer d-flex gap-1" style={{ borderColor: C_COLORS.line }}>
                        <button type="button" className="btn btn-outline-danger btn-sm" data-role="cond-remove"
                            onClick={() => p_props.p_onSave?.(null)}>
                            {fn_T('condRemove', 'Remove condition')}</button>
                        <button type="button" className="btn btn-outline-light btn-sm ms-auto" data-role="cond-cancel"
                            onClick={() => p_props.p_onClose?.()}>
                            {fn_T('condCancel', 'Cancel')}</button>
                        <button type="button" className="btn btn-info btn-sm" data-role="cond-save" onClick={() => this.fn_save()}>
                            {fn_T('condSave', 'Save')}</button>
                    </div>
                </div>
            </div>
        );
    }
}

export default ClssConditionDialog;
