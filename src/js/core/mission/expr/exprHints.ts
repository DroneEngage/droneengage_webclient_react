/**
 * MP-0353 (WHEN-6) — friendly hints for a failed expression parse.
 *
 * When fn_parseExpr rejects the text typed into the condition dialog's
 * Expression tab, fn_exprHint looks at the raw inner text for the usual
 * slips (a JavaScript '=', double quotes, ' and ', '.6', '1e3', a
 * payload field written as 'event.<f>' instead of 'event.p.<f>') and
 * returns a short plain-English correction. When nothing matches it
 * falls back to pointing at the parser's error offset.
 *
 * Pure — no imports beyond the error type, no DOM, no globals. The
 * language itself is frozen (../EXPR.md): these strings are only
 * editor help, never parser rules.
 */

import type { ExprParseErr } from './expr';

/** the reserved event envelope members — anything else under 'event.'
 *  is a payload field and belongs under 'event.p.'. */
const C_EVENT_MEMBERS: ReadonlySet<string> = new Set(['src', 'n', 't', 'tgt', 'p']);

/** the 0-based offset out of an error path 'src:N'. */
function fn_errPos(p_err: Pick<ExprParseErr, 'path'>): number {
    const n = Number(p_err.path.slice(4));
    return Number.isFinite(n) ? n : 0;
}

/** a '=' standing alone — not the second half of ==/!=/<=/>=. */
function fn_hasLoneEq(p_s: string): boolean {
    for (let i = 0; i < p_s.length; ++i) {
        if (p_s[i] !== '=') continue;
        const prev = p_s[i - 1] ?? '';
        if (prev === '=' || prev === '!' || prev === '<' || prev === '>') continue;
        if (p_s[i + 1] === '=') continue;
        return true;
    }
    return false;
}

/**
 * The most likely correction for a rejected expression, in the order the
 * slips usually happen. `p_err` is the {error, path} fn_parseExpr
 * returned for `p_inner`; its 'src:N' offset feeds the fallback text.
 */
export function fn_exprHint(
    p_inner: string,
    p_err: Pick<ExprParseErr, 'error' | 'path'>,
): string {
    if (fn_hasLoneEq(p_inner)) return 'use == to compare, not =';
    if (p_inner.includes('"')) return "use single quotes 'like this'";
    if (/\band\b/.test(p_inner) || /\bor\b/.test(p_inner)) return 'use && / ||';
    if (/(^|[^0-9A-Za-z_])\.[0-9]/.test(p_inner)) return 'write 0.6, not .6';
    if (/[0-9][eE][+-]?[0-9]/.test(p_inner)) return 'write the number in full';
    const c_event = /\bevent\.([a-z_][a-z0-9_]*)/.exec(p_inner);
    if (c_event !== null && !C_EVENT_MEMBERS.has(c_event[1])) {
        return 'payload fields are event.p.' + c_event[1];
    }
    return 'check the syntax near position ' + fn_errPos(p_err);
}
