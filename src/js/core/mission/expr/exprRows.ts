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
 */

import { EXPR_MAX_SRC_BYTES } from './expr';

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
