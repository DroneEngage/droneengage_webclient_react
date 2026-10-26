/**
 * MP-0349 (WHEN-2) — the condition builder's rows model and the
 * rows → '${…}' serializer.
 *
 * A condition is a group of rows (field · operator · value) joined by
 * all (&&) or any (||), plus at most ONE level of sub-groups. The
 * serializer only PRODUCES ordinary DE-EXPR text (../EXPR.md, frozen):
 * numbers in plain decimal, strings single-quoted with no escapes.
 * A one-item 'is one of' row is written as == because the verifier's
 * fn_pinnedCls only recognises `target.cls == '…'`.
 *
 * MP-0350 (WHEN-3) — fn_exprToRows reads a saved '${…}' back into rows,
 * or returns null when it does not fit the builder's shape (the dialog
 * then opens the Expression tab).
 */

import { EXPR_MAX_SRC_BYTES, fn_isExpr, fn_parseExpr, type ExprNode } from './expr';
import { fn_memberPath } from '../verify/dynamic';

export type RowOp = 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge' | 'in';

/** 'path' = another field, e.g. op.params.min_conf. */
export type RowValue =
    | { kind: 'str'; v: string }
    | { kind: 'num'; v: number }
    | { kind: 'bool'; v: boolean }
    | { kind: 'strs'; v: string[] }
    | { kind: 'path'; v: string };

export interface CondRow { field: string; op: RowOp; value: RowValue; }

/** `groups` only on the top group (one level): a sub-group's own groups must be []. */
export interface CondGroup { match: 'all' | 'any'; rows: CondRow[]; groups: CondGroup[]; }

export const ROW_OP_TEXT: Record<Exclude<RowOp, 'in'>, string> = {
    eq: '==', ne: '!=', lt: '<', le: '<=', gt: '>', ge: '>=',
};

const C_FIELD_RE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)+$/;
const C_QUOTE_MSG = "text can't contain '";

/** a number as DE-EXPR decimal text: no exponent, no leading '.', -0 → '0'. */
export function fn_numLit(n: number): string {
    if (n === 0) return '0';
    let s = String(n);
    if (s.includes('e')) {
        s = n.toFixed(12);
        if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
        if (s === '-0') s = '0';
    }
    return s;
}

/** a short English problem with one row, or null when it serializes cleanly. */
export function fn_rowProblem(row: CondRow): string | null {
    const c_val = row.value;
    if (c_val.kind === 'str' && c_val.v.includes("'")) return C_QUOTE_MSG;
    if (c_val.kind === 'strs') {
        if (c_val.v.length === 0) return 'pick at least one value';
        if (c_val.v.some((s) => s.includes("'"))) return C_QUOTE_MSG;
    }
    if (c_val.kind === 'num' && !Number.isFinite(c_val.v)) return 'enter a number, like 40';
    if ((row.op === 'in') !== (c_val.kind === 'strs')) return 'internal: op/value mismatch';
    if (!C_FIELD_RE.test(row.field)) return 'pick a field';
    return null;
}

/** one row as inner expression text (no '${…}' wrapper). */
export function fn_rowToText(row: CondRow): string {
    const c_val = row.value;
    if (c_val.kind === 'strs') {
        if (c_val.v.length === 1) return `${row.field} == '${c_val.v[0]}'`;
        return `in(${row.field}, [${c_val.v.map((s) => `'${s}'`).join(', ')}])`;
    }
    const c_op = ROW_OP_TEXT[row.op as Exclude<RowOp, 'in'>];
    switch (c_val.kind) {
        case 'str': return `${row.field} ${c_op} '${c_val.v}'`;
        case 'num': return `${row.field} ${c_op} ${fn_numLit(c_val.v)}`;
        case 'bool': return `${row.field} ${c_op} ${c_val.v ? 'true' : 'false'}`;
        default: return `${row.field} ${c_op} ${c_val.v}`;
    }
}

const fn_join = (g: CondGroup): string => (g.match === 'any' ? ' || ' : ' && ');

/** the parts of a group: row texts, then sub-groups ((…) when 2+ parts, inlined when 1). */
function fn_groupParts(g: CondGroup): string[] {
    const out = g.rows.map(fn_rowToText);
    for (const sub of g.groups) {
        const c_sub = fn_groupParts(sub);
        if (c_sub.length === 0) continue;
        out.push(c_sub.length === 1 ? c_sub[0] : '(' + c_sub.join(fn_join(sub)) + ')');
    }
    return out;
}

/** the inner text of a group ('' when it has no parts). */
function fn_groupInner(g: CondGroup): string {
    return fn_groupParts(g).join(fn_join(g));
}

/** the whole condition as '${…}', or '' for "no condition". */
export function fn_rowsToExpr(g: CondGroup): string {
    const c_inner = fn_groupInner(g);
    return c_inner === '' ? '' : '${' + c_inner + '}';
}

export interface GroupProblem {
    /** '0' = top row 0, 'g1.2' = row 2 of sub-group 1, '' = the whole condition. */
    path: string;
    message: string;
}

/** UTF-8 length of a string — the unit of EXPR_MAX_SRC_BYTES (no TextEncoder under jest). */
function fn_utf8Bytes(p_s: string): number {
    let n = 0;
    for (const ch of p_s) {
        const c = ch.codePointAt(0) ?? 0;
        n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    }
    return n;
}

/** every row problem plus the 512-byte source limit. */
export function fn_groupProblems(g: CondGroup): GroupProblem[] {
    const out: GroupProblem[] = [];
    g.rows.forEach((r, i) => {
        const c_msg = fn_rowProblem(r);
        if (c_msg !== null) out.push({ path: String(i), message: c_msg });
    });
    g.groups.forEach((sub, gi) => sub.rows.forEach((r, i) => {
        const c_msg = fn_rowProblem(r);
        if (c_msg !== null) out.push({ path: `g${gi}.${i}`, message: c_msg });
    }));
    const c_bytes = fn_utf8Bytes(fn_groupInner(g));
    if (c_bytes > EXPR_MAX_SRC_BYTES) {
        out.push({ path: '', message: `condition is too long (${c_bytes}/${EXPR_MAX_SRC_BYTES} bytes)` });
    }
    return out;
}

const C_CMP: Record<string, Exclude<RowOp, 'in'>> = {
    '==': 'eq', '!=': 'ne', '<': 'lt', '<=': 'le', '>': 'gt', '>=': 'ge',
};
/** the operator seen from the other side: 0.6 <= x is x >= 0.6. */
const C_MIRROR: Record<Exclude<RowOp, 'in'>, Exclude<RowOp, 'in'>> = {
    eq: 'eq', ne: 'ne', lt: 'gt', le: 'ge', gt: 'lt', ge: 'le',
};
const C_ROOTS: ReadonlySet<string> = new Set(['target', 'event', 'self', 'op']);

/** a builder field path ('target.cls', 'op.params.min_conf') or null. */
function fn_fieldOf(p_n: ExprNode | undefined): string | null {
    if (p_n === undefined) return null;
    const c_path = fn_memberPath(p_n);
    if (c_path === null || !C_FIELD_RE.test(c_path)) return null;
    return C_ROOTS.has(c_path.split('.')[0]) ? c_path : null;
}

/** a literal (or a field, kind 'path') as a row value, or null. */
function fn_valueOf(p_n: ExprNode | undefined): RowValue | null {
    if (p_n === undefined) return null;
    if (p_n.t === 'str' && typeof p_n.v === 'string') return { kind: 'str', v: p_n.v };
    if (p_n.t === 'num' && typeof p_n.v === 'number') return { kind: 'num', v: p_n.v };
    if (p_n.t === 'bool' && typeof p_n.v === 'boolean') return { kind: 'bool', v: p_n.v };
    if (p_n.t === 'un' && p_n.op === '-' && p_n.a?.[0]?.t === 'num' && typeof p_n.a[0].v === 'number') {
        return { kind: 'num', v: -p_n.a[0].v };
    }
    const c_path = fn_fieldOf(p_n);
    return c_path === null ? null : { kind: 'path', v: c_path };
}

/** one comparison or in(field, ['a', …]) as a row, or null. */
function fn_leaf(p_n: ExprNode): CondRow | null {
    if (p_n.t === 'bin' && p_n.op !== undefined && C_CMP[p_n.op] !== undefined && p_n.a?.length === 2) {
        const [l, r] = p_n.a;
        const c_op = C_CMP[p_n.op];
        const c_left = fn_fieldOf(l);
        if (c_left !== null) {
            const c_val = fn_valueOf(r);
            return c_val === null ? null : { field: c_left, op: c_op, value: c_val };
        }
        const c_right = fn_fieldOf(r);
        const c_val = fn_valueOf(l);
        if (c_right === null || c_val === null) return null;
        return { field: c_right, op: C_MIRROR[c_op], value: c_val };
    }
    if (p_n.t === 'call' && p_n.n === 'in' && p_n.a?.length === 2) {
        const c_field = fn_fieldOf(p_n.a[0]);
        const c_arr = p_n.a[1];
        if (c_field === null || c_arr.t !== 'arr') return null;
        const c_items = c_arr.a ?? [];
        if (!c_items.every((it) => it.t === 'str' && typeof it.v === 'string')) return null;
        return { field: c_field, op: 'in', value: { kind: 'strs', v: c_items.map((it) => it.v as string) } };
    }
    return null;
}

/** the operands of a left-associative && / || chain. */
function fn_flatten(p_n: ExprNode, p_op: string): ExprNode[] {
    if (p_n.t === 'bin' && p_n.op === p_op && p_n.a?.length === 2) {
        return [...fn_flatten(p_n.a[0], p_op), ...fn_flatten(p_n.a[1], p_op)];
    }
    return [p_n];
}

function fn_toRows(p_root: ExprNode): CondGroup | null {
    const c_match: 'all' | 'any' = (p_root.t === 'bin' && p_root.op === '||') ? 'any' : 'all';
    const c_op = c_match === 'any' ? '||' : '&&';
    const c_other = c_match === 'any' ? '&&' : '||';
    const out: CondGroup = { match: c_match, rows: [], groups: [] };
    for (const part of fn_flatten(p_root, c_op)) {
        const c_row = fn_leaf(part);
        if (c_row !== null) { out.rows.push(c_row); continue; }
        if (part.t !== 'bin' || part.op !== c_other) return null;
        const c_sub: CondGroup = { match: c_match === 'any' ? 'all' : 'any', rows: [], groups: [] };
        for (const sp of fn_flatten(part, c_other)) {
            const c_srow = fn_leaf(sp);
            if (c_srow === null) return null;
            c_sub.rows.push(c_srow);
        }
        out.groups.push(c_sub);
    }
    return out;
}

/** a saved '${…}' condition as builder rows, or null when it does not fit. Never throws. */
export function fn_exprToRows(src: string): CondGroup | null {
    try {
        if (!fn_isExpr(src)) return null;
        const c_parsed = fn_parseExpr(src.slice(2, -1));
        if (!c_parsed.ok) return null;
        return fn_toRows(c_parsed.ast);
    } catch {
        return null;
    }
}
