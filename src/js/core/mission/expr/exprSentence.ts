/**
 * MP-0351 (WHEN-4) — a condition as one plain-English sentence, shown
 * under the condition builder: "Starts when the find's state is
 * confirmed, and (this drone's battery is at least 40%, or …)."
 *
 * English only for now: the words here are not routed through i18n.
 */

import type { ExprField } from './exprCatalog';
import { fn_numLit, type CondGroup, type CondRow, type RowOp } from './exprRows';

const C_ROOT_WORD: Record<string, string> = {
    target: "the find's",
    self: "this drone's",
    event: "the event's",
    op: "the operation's",
};

const C_OP_WORD: Record<RowOp, string> = {
    eq: 'is', ne: 'is not', lt: 'is below', le: 'is at most', gt: 'is above', ge: 'is at least', in: 'is',
};

/** "the find's class", or the path itself for a field the catalog does not know. */
function fn_label(p_path: string, p_fields: ExprField[]): string {
    const c_field = p_fields.find((f) => f.path === p_path);
    if (c_field === undefined) return p_path;
    return `${C_ROOT_WORD[c_field.root]} ${c_field.label}`;
}

/** 'a', 'a or b', 'a, b or c'. */
function fn_orList(p_items: string[]): string {
    if (p_items.length <= 1) return p_items.join('');
    return p_items.slice(0, -1).join(', ') + ' or ' + p_items[p_items.length - 1];
}

function fn_value(p_row: CondRow, p_fields: ExprField[]): string {
    const c_val = p_row.value;
    switch (c_val.kind) {
        case 'str': return c_val.v;
        case 'strs': return fn_orList(c_val.v);
        case 'bool': return c_val.v ? 'yes' : 'no';
        case 'path': return fn_label(c_val.v, p_fields);
        default: {
            const c_unit = p_fields.find((f) => f.path === p_row.field)?.unit;
            if (c_unit === '%') return fn_numLit(c_val.v) + '%';
            if (c_unit === 'm') return fn_numLit(c_val.v) + ' m';
            return fn_numLit(c_val.v);
        }
    }
}

function fn_rowWords(p_row: CondRow, p_fields: ExprField[]): string {
    return `${fn_label(p_row.field, p_fields)} ${C_OP_WORD[p_row.op]} ${fn_value(p_row, p_fields)}`;
}

/** the parts of a group, sub-groups of 2+ parts in parentheses. */
function fn_parts(p_g: CondGroup, p_fields: ExprField[]): string[] {
    const out = p_g.rows.map((r) => fn_rowWords(r, p_fields));
    for (const sub of p_g.groups) {
        const c_sub = fn_parts(sub, p_fields);
        if (c_sub.length === 0) continue;
        out.push(c_sub.length === 1 ? c_sub[0] : '(' + c_sub.join(fn_joinWord(sub)) + ')');
    }
    return out;
}

const fn_joinWord = (p_g: CondGroup): string => (p_g.match === 'any' ? ', or ' : ', and ');

/** the whole condition as one English sentence. */
export function fn_rowsToSentence(g: CondGroup, fields: ExprField[]): string {
    const c_parts = fn_parts(g, fields);
    if (c_parts.length === 0) return 'Always starts (no condition).';
    return 'Starts when ' + c_parts.join(fn_joinWord(g)) + '.';
}
