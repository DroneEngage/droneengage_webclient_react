/**
 * P4B-02 — DE-EXPR/1: the DE expression language (spec: ../EXPR.md).
 *
 * A tiny, safe, deterministic expression language for `${…}` values:
 * no loops, no user functions, no side effects, bounded size/depth.
 * Hand-written recursive descent — no eval, no regex-engine parsing.
 * Errors never throw: every failure is {ok:false, error, path}.
 *
 * C++ twin: droneengage_communication
 *   src/de_mission_supervisor/expr/de_expr.{hpp,cpp}
 * Both are pinned by the shared conformance vectors
 *   src/js/core/mission/test/__fixtures__/expr_vectors.json
 * (synced to de_comm src/test/fixtures/ by sync_fixtures.sh). The two
 * must agree line-for-line: same error codes, same round-half-even,
 * same -0 normalization, code-point string order.
 *
 * No imports (beyond the geo builtin table), no DOM, no globals.
 */

import { EXPR_GEO_BUILTINS } from './exprGeo';
import { EXPR_WORLD_BUILTINS } from './exprWorld';

/** limits (EXPR.md §4). The source cap is in UTF-8 BYTES so both
 *  languages measure the identical quantity. */
export const EXPR_MAX_SRC_BYTES = 512;
export const EXPR_MAX_DEPTH = 32;
export const EXPR_MAX_NODES = 256;
export const EXPR_MAX_ARGS = 16;
/** deep-equality recursion bound (eval side) */
const EXPR_MAX_EQ_DEPTH = 64;

export type ExprErrorCode =
    'length' | 'syntax' | 'depth' | 'nodes' | 'args' |
    'type' | 'div_zero' | 'overflow' | 'domain' | 'arity' |
    'unknown_function' | 'not_implemented' | 'limit' | 'internal';

export type ExprScalar = number | string | boolean | null;
export type ExprValue = ExprScalar | ExprValue[] | { [key: string]: ExprValue };
export type ExprCtx = Record<string, unknown>;

export type ExprKind =
    'num' | 'str' | 'bool' | 'null' | 'name' |
    'arr' | 'member' | 'index' | 'un' | 'bin' | 'call';

/** one AST node. `p` is the 0-based source offset (error paths).
 *  `d` is the node's depth (1 + deepest child), assigned at parse. */
export interface ExprNode {
    t: ExprKind;
    p: number;
    /** literal value (num/str/bool) or member key / call name (n) */
    v?: number | string | boolean;
    n?: string;
    /** operator ('!', '-', '||', '&&', '==', '!=', '<', '<=', '>', '>=', '+', '*', '/', '%') */
    op?: string;
    /** array index for 'index' nodes */
    i?: number;
    /** children: un [x] · bin [l,r] · arr items · call args · member/index [obj] */
    a?: ExprNode[];
    d?: number;
}

export type ExprAst = ExprNode;

export interface ExprParseOk { ok: true; ast: ExprAst }
export interface ExprParseErr { ok: false; error: ExprErrorCode; path: string }
export type ExprParseResult = ExprParseOk | ExprParseErr;

export interface ExprEvalOk { ok: true; value: ExprValue }
export interface ExprEvalErr { ok: false; error: ExprErrorCode; path: string }
export type ExprEvalResult = ExprEvalOk | ExprEvalErr;

/** the `${…}` surface form (EXPR.md §1) */
export function fn_isExpr(p_value: unknown): boolean {
    return typeof p_value === 'string' && /^\$\{.*\}$/s.test(p_value);
}


/* ------------------------------------------------------------------ *
 *  parser                                                             *
 * ------------------------------------------------------------------ */

interface ExprParser {
    s: string;
    pos: number;
    nodes: number;
    parens: number;      // '(' nesting (parens make no AST node of their own)
    failed: boolean;
    error: ExprErrorCode;
    errPos: number;
}

/** UTF-8 byte length — the §4 length limit is measured the same way in
 *  both languages (a UTF-16 code-unit count would diverge). */
function fn_utf8Bytes(p_s: string): number {
    let n = 0;
    for (const ch of p_s) {
        const c = ch.codePointAt(0) as number;
        n += c < 0x80 ? 1 : (c < 0x800 ? 2 : (c < 0x10000 ? 3 : 4));
    }
    return n;
}

function fn_pFail(p: ExprParser, code: ExprErrorCode, pos: number): void {
    if (p.failed) return;                    // first error wins
    p.failed = true;
    p.error = code;
    p.errPos = pos;
}

const DUMMY: ExprNode = { t: 'null', p: 0, d: 1 };

function fn_mk(p: ExprParser, node: ExprNode): ExprNode {
    ++p.nodes;
    if (p.nodes > EXPR_MAX_NODES) { fn_pFail(p, 'nodes', node.p); return DUMMY; }
    let d = 1;
    if (node.a !== undefined) {
        for (const c of node.a) d = Math.max(d, (c.d ?? 1) + 1);
    }
    node.d = d;
    if (d > EXPR_MAX_DEPTH) { fn_pFail(p, 'depth', node.p); return DUMMY; }
    return node;
}

function fn_isDigit(c: string): boolean { return c >= '0' && c <= '9'; }
function fn_isIdentStart(c: string): boolean { return (c >= 'a' && c <= 'z') || c === '_'; }
function fn_isIdentChar(c: string): boolean { return fn_isIdentStart(c) || fn_isDigit(c); }

function fn_skipWs(p: ExprParser): void {
    while (p.pos < p.s.length) {
        const c = p.s[p.pos];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') ++p.pos;
        else break;
    }
}

/** match a literal token at the cursor (after whitespace); consumes it. */
function fn_match(p: ExprParser, tok: string): boolean {
    fn_skipWs(p);
    if (p.s.startsWith(tok, p.pos)) { p.pos += tok.length; return true; }
    return false;
}

function fn_parseOr(p: ExprParser): ExprNode {
    let l = fn_parseAnd(p);
    while (!p.failed && fn_match(p, '||')) {
        const at = p.pos - 2;
        const r = fn_parseAnd(p);
        l = fn_mk(p, { t: 'bin', op: '||', a: [l, r], p: at });
    }
    return l;
}

function fn_parseAnd(p: ExprParser): ExprNode {
    let l = fn_parseCmp(p);
    while (!p.failed && fn_match(p, '&&')) {
        const at = p.pos - 2;
        const r = fn_parseCmp(p);
        l = fn_mk(p, { t: 'bin', op: '&&', a: [l, r], p: at });
    }
    return l;
}

function fn_parseCmp(p: ExprParser): ExprNode {
    const l = fn_parseAdd(p);
    if (p.failed) return l;
    // two-character operators first (longest match)
    const ops = ['==', '!=', '<=', '>=', '<', '>'];
    fn_skipWs(p);
    for (const op of ops) {
        if (p.s.startsWith(op, p.pos)) {
            const at = p.pos;
            p.pos += op.length;
            const r = fn_parseAdd(p);
            if (p.failed) return DUMMY;
            return fn_mk(p, { t: 'bin', op: op, a: [l, r], p: at });
        }
    }
    return l;
}

function fn_parseAdd(p: ExprParser): ExprNode {
    let l = fn_parseMul(p);
    for (;;) {
        fn_skipWs(p);
        const c = p.s[p.pos];
        if (c !== '+' && c !== '-') return l;
        const at = p.pos;
        ++p.pos;
        const r = fn_parseMul(p);
        if (p.failed) return DUMMY;
        l = fn_mk(p, { t: 'bin', op: c, a: [l, r], p: at });
    }
}

function fn_parseMul(p: ExprParser): ExprNode {
    let l = fn_parseUnary(p);
    for (;;) {
        fn_skipWs(p);
        const c = p.s[p.pos];
        if (c !== '*' && c !== '/' && c !== '%') return l;
        const at = p.pos;
        ++p.pos;
        const r = fn_parseUnary(p);
        if (p.failed) return DUMMY;
        l = fn_mk(p, { t: 'bin', op: c, a: [l, r], p: at });
    }
}

function fn_parseUnary(p: ExprParser): ExprNode {
    fn_skipWs(p);
    const c = p.s[p.pos];
    if (c === '!' || c === '-') {
        const at = p.pos;
        ++p.pos;
        const x = fn_parseUnary(p);
        if (p.failed) return DUMMY;
        return fn_mk(p, { t: 'un', op: c, a: [x], p: at });
    }
    return fn_parsePostfix(p);
}

function fn_parsePostfix(p: ExprParser): ExprNode {
    let o = fn_parsePrimary(p);
    for (;;) {
        if (p.failed) return DUMMY;
        fn_skipWs(p);
        const c = p.s[p.pos];
        if (c === '.') {
            const at = p.pos;
            ++p.pos;
            fn_skipWs(p);
            const start = p.pos;
            while (p.pos < p.s.length && fn_isIdentChar(p.s[p.pos])) ++p.pos;
            if (p.pos === start || !fn_isIdentStart(p.s[start])) {
                fn_pFail(p, 'syntax', at);
                return DUMMY;
            }
            o = fn_mk(p, { t: 'member', n: p.s.slice(start, p.pos), a: [o], p: at });
        } else if (c === '[') {
            const at = p.pos;
            ++p.pos;
            fn_skipWs(p);
            const start = p.pos;
            while (p.pos < p.s.length && fn_isDigit(p.s[p.pos])) ++p.pos;
            if (p.pos === start) { fn_pFail(p, 'syntax', at); return DUMMY; }
            const idx = parseInt(p.s.slice(start, p.pos), 10);
            fn_skipWs(p);
            if (p.s[p.pos] !== ']') { fn_pFail(p, 'syntax', p.pos); return DUMMY; }
            ++p.pos;
            o = fn_mk(p, { t: 'index', i: idx, a: [o], p: at });
        } else {
            return o;
        }
    }
}

function fn_parsePrimary(p: ExprParser): ExprNode {
    fn_skipWs(p);
    if (p.pos >= p.s.length) { fn_pFail(p, 'syntax', p.pos); return DUMMY; }
    const at = p.pos;
    const c = p.s[p.pos];

    if (fn_isDigit(c)) {
        const start = p.pos;
        while (p.pos < p.s.length && fn_isDigit(p.s[p.pos])) ++p.pos;
        if (p.s[p.pos] === '.' && fn_isDigit(p.s[p.pos + 1] ?? '')) {
            ++p.pos;
            while (p.pos < p.s.length && fn_isDigit(p.s[p.pos])) ++p.pos;
        }
        const v = parseFloat(p.s.slice(start, p.pos));
        if (!isFinite(v)) { fn_pFail(p, 'syntax', start); return DUMMY; }
        return fn_mk(p, { t: 'num', v: v, p: start });
    }

    if (c === '\'') {
        ++p.pos;
        const start = p.pos;
        while (p.pos < p.s.length && p.s[p.pos] !== '\'') ++p.pos;
        if (p.pos >= p.s.length) { fn_pFail(p, 'syntax', at); return DUMMY; }
        const v = p.s.slice(start, p.pos);
        ++p.pos;                                     // closing quote
        return fn_mk(p, { t: 'str', v: v, p: at });
    }

    if (c === '(') {
        ++p.pos;
        ++p.parens;
        if (p.parens > EXPR_MAX_DEPTH) { fn_pFail(p, 'depth', at); return DUMMY; }
        const x = fn_parseOr(p);
        --p.parens;
        if (p.failed) return DUMMY;
        fn_skipWs(p);
        if (p.s[p.pos] !== ')') { fn_pFail(p, 'syntax', p.pos); return DUMMY; }
        ++p.pos;
        return x;
    }

    if (c === '[') {
        ++p.pos;
        const items: ExprNode[] = [];
        fn_skipWs(p);
        if (p.s[p.pos] !== ']') {
            for (;;) {
                items.push(fn_parseOr(p));
                if (p.failed) return DUMMY;
                fn_skipWs(p);
                if (p.s[p.pos] === ',') { ++p.pos; continue; }
                break;
            }
        }
        if (p.s[p.pos] !== ']') { fn_pFail(p, 'syntax', p.pos); return DUMMY; }
        ++p.pos;
        return fn_mk(p, { t: 'arr', a: items, p: at });
    }

    if (fn_isIdentStart(c)) {
        const start = p.pos;
        while (p.pos < p.s.length && fn_isIdentChar(p.s[p.pos])) ++p.pos;
        const word = p.s.slice(start, p.pos);
        if (word === 'true') return fn_mk(p, { t: 'bool', v: true, p: start });
        if (word === 'false') return fn_mk(p, { t: 'bool', v: false, p: start });
        if (word === 'null') return fn_mk(p, { t: 'null', p: start });
        // call?
        fn_skipWs(p);
        if (p.s[p.pos] === '(') {
            ++p.pos;
            const args: ExprNode[] = [];
            fn_skipWs(p);
            if (p.s[p.pos] !== ')') {
                for (;;) {
                    args.push(fn_parseOr(p));
                    if (p.failed) return DUMMY;
                    if (args.length > EXPR_MAX_ARGS) {
                        fn_pFail(p, 'args', start);
                        return DUMMY;
                    }
                    fn_skipWs(p);
                    if (p.s[p.pos] === ',') { ++p.pos; continue; }
                    break;
                }
            }
            if (p.s[p.pos] !== ')') { fn_pFail(p, 'syntax', p.pos); return DUMMY; }
            ++p.pos;
            return fn_mk(p, { t: 'call', n: word, a: args, p: start });
        }
        return fn_mk(p, { t: 'name', n: word, p: start });
    }

    fn_pFail(p, 'syntax', at);
    return DUMMY;
}

/**
 * Parse the inner text of a `${…}` field into an AST. Never throws.
 */
export function fn_parseExpr(p_src: string): ExprParseResult {
    if (typeof p_src !== 'string') {
        return { ok: false, error: 'syntax', path: 'src:0' };
    }
    if (fn_utf8Bytes(p_src) > EXPR_MAX_SRC_BYTES) {
        return { ok: false, error: 'length', path: 'src:' + EXPR_MAX_SRC_BYTES };
    }
    const p: ExprParser = {
        s: p_src, pos: 0, nodes: 0, parens: 0,
        failed: false, error: 'syntax', errPos: 0,
    };
    const ast = fn_parseOr(p);
    if (!p.failed) {
        fn_skipWs(p);
        if (p.pos < p.s.length) fn_pFail(p, 'syntax', p.pos);   // trailing text
    }
    if (p.failed) return { ok: false, error: p.error, path: 'src:' + p.errPos };
    return { ok: true, ast: ast };
}

/** the sorted unique set of context roots an expression reads
 *  (bare identifiers — the validator checks them against the
 *  declared roots). */
export function fn_exprRoots(p_ast: ExprAst): string[] {
    const roots = new Set<string>();
    const walk = (n: ExprNode): void => {
        if (n.t === 'name' && n.n !== undefined) roots.add(n.n);
        if (n.a !== undefined) for (const c of n.a) walk(c);
    };
    walk(p_ast);
    return [...roots].sort();
}


/* ------------------------------------------------------------------ *
 *  evaluator                                                          *
 * ------------------------------------------------------------------ */

type ExprType = 'null' | 'bool' | 'number' | 'string' | 'array' | 'object';

function fn_typeOf(v: ExprValue): ExprType {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    switch (typeof v) {
        case 'boolean': return 'bool';
        case 'number': return 'number';
        case 'string': return 'string';
        default: return 'object';
    }
}

/** -0 normalizes to +0 (determinism: JS -0 !== 0 under Object.is while
 *  C++ -0.0 == 0.0; canonical JSON already emits "0"). Applied to every
 *  number the evaluator produces or reads from ctx. */
function fn_num(v: number): number { return v === 0 ? 0 : v; }

/** normalize a value read out of ctx (numbers only; deep walks are not
 *  needed — objects from ctx are used read-only and vector ctxs never
 *  carry -0). */
function fn_ctxValue(v: unknown): ExprValue {
    if (v === undefined) return null;
    if (typeof v === 'number') return fn_num(v);
    return v as ExprValue;
}

function fn_isObj(v: ExprValue): v is { [key: string]: ExprValue } {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fn_eErr(code: ExprErrorCode, n: ExprNode): ExprEvalErr {
    return { ok: false, error: code, path: 'src:' + n.p };
}

const EVAL_OK = (v: ExprValue): ExprEvalOk => ({ ok: true, value: v });

/** deep equality under the §5 rules — callers guarantee the same type
 *  at the top; recursion is bounded (EXPR_MAX_EQ_DEPTH -> 'limit'). */
function fn_deepEq(a: ExprValue, b: ExprValue, depth: number): ExprEvalResult {
    if (depth > EXPR_MAX_EQ_DEPTH) {
        return { ok: false, error: 'limit', path: '' };
    }
    const ta = fn_typeOf(a);
    if (ta !== fn_typeOf(b)) return EVAL_OK(false);
    if (ta === 'array') {
        const aa = a as ExprValue[], bb = b as ExprValue[];
        if (aa.length !== bb.length) return EVAL_OK(false);
        for (let i = 0; i < aa.length; ++i) {
            const r = fn_deepEq(aa[i], bb[i], depth + 1);
            if (!r.ok) return r;
            if (r.value !== true) return EVAL_OK(false);
        }
        return EVAL_OK(true);
    }
    if (ta === 'object') {
        const ao = a as { [key: string]: ExprValue };
        const bo = b as { [key: string]: ExprValue };
        const ka = Object.keys(ao), kb = Object.keys(bo);
        if (ka.length !== kb.length) return EVAL_OK(false);
        for (const k of ka) {
            if (!(k in bo)) return EVAL_OK(false);
            const r = fn_deepEq(ao[k], bo[k], depth + 1);
            if (!r.ok) return r;
            if (r.value !== true) return EVAL_OK(false);
        }
        return EVAL_OK(true);
    }
    return EVAL_OK(a === b);
}

/** code-point order — matches C++ UTF-8 byte order exactly (EXPR.md §8). */
function fn_strCmp(a: string, b: string): number {
    const ca = Array.from(a, (ch) => ch.codePointAt(0) as number);
    const cb = Array.from(b, (ch) => ch.codePointAt(0) as number);
    const n = Math.min(ca.length, cb.length);
    for (let i = 0; i < n; ++i) {
        if (ca[i] !== cb[i]) return ca[i] < cb[i] ? -1 : 1;
    }
    if (ca.length === cb.length) return 0;
    return ca.length < cb.length ? -1 : 1;
}

/** code-point count (len('…') — C++ counts UTF-8 lead bytes;
 *  Array.from iterates code points). */
function fn_strLen(a: string): number {
    return Array.from(a).length;
}

/** round-half-even on a double (EXPR.md §8) — hand-written, NOT
 *  Math.round (which is half-up). */
function fn_roundHalfEven(t: number): number {
    const fl = Math.floor(t);
    const frac = t - fl;
    if (frac > 0.5) return fl + 1;
    if (frac < 0.5) return fl;
    return fl % 2 === 0 ? fl : fl + 1;      // exact tie -> even
}

function fn_exprRound(v: number, digits: number): number {
    const f = Math.pow(10, digits);
    const r = fn_roundHalfEven(v * f) / f;
    return fn_num(r);
}


/* ------------------------- built-in functions --------------------- */

// eslint-disable-next-line no-unused-vars -- type signature params are documentation
export type ExprBuiltin = (args: ExprValue[], pos: number, ctx: ExprCtx) => ExprEvalResult;

export interface ExprBuiltinDef {
    min: number;
    max: number;
    fn: ExprBuiltin;
}

const B_ERR = (code: ExprErrorCode, pos: number): ExprEvalErr =>
    ({ ok: false, error: code, path: 'src:' + pos });

function fn_allNumbers(args: ExprValue[]): args is number[] {
    return args.every((a) => typeof a === 'number');
}

const EXPR_BUILTINS: Record<string, ExprBuiltinDef> = {
    min: { min: 1, max: EXPR_MAX_ARGS, fn: (a, p) =>
        !fn_allNumbers(a) ? B_ERR('type', p) : EVAL_OK(fn_num(Math.min(...(a as number[])))) },
    max: { min: 1, max: EXPR_MAX_ARGS, fn: (a, p) =>
        !fn_allNumbers(a) ? B_ERR('type', p) : EVAL_OK(fn_num(Math.max(...(a as number[])))) },
    abs: { min: 1, max: 1, fn: (a, p) =>
        !fn_allNumbers(a) ? B_ERR('type', p) : EVAL_OK(fn_num(Math.abs(a[0] as number))) },
    clamp: { min: 3, max: 3, fn: (a, p) => {
        if (!fn_allNumbers(a)) return B_ERR('type', p);
        const [x, lo, hi] = a as number[];
        if (lo > hi) return B_ERR('domain', p);
        return EVAL_OK(fn_num(Math.min(Math.max(x, lo), hi)));
    } },
    round: { min: 1, max: 2, fn: (a, p) => {
        if (!fn_allNumbers(a)) return B_ERR('type', p);
        const [x, d0] = a as number[];
        const d = a.length === 2 ? d0 : 0;
        if (!isFinite(d) || Math.floor(d) !== d || Math.abs(d) > 15) return B_ERR('domain', p);
        const r = fn_exprRound(x, d);
        if (!isFinite(r)) return B_ERR('overflow', p);
        return EVAL_OK(r);
    } },
    floor: { min: 1, max: 1, fn: (a, p) =>
        !fn_allNumbers(a) ? B_ERR('type', p) : EVAL_OK(fn_num(Math.floor(a[0] as number))) },
    ceil: { min: 1, max: 1, fn: (a, p) =>
        !fn_allNumbers(a) ? B_ERR('type', p) : EVAL_OK(fn_num(Math.ceil(a[0] as number))) },
    sqrt: { min: 1, max: 1, fn: (a, p) => {
        if (!fn_allNumbers(a)) return B_ERR('type', p);
        const x = a[0] as number;
        if (x < 0) return B_ERR('domain', p);
        return EVAL_OK(fn_num(Math.sqrt(x)));
    } },
    len: { min: 1, max: 1, fn: (a, p) => {
        const v = a[0];
        if (Array.isArray(v)) return EVAL_OK(v.length);
        if (typeof v === 'string') return EVAL_OK(fn_strLen(v));
        return B_ERR('type', p);
    } },
    in: { min: 2, max: 2, fn: (a, p) => {
        const [x, arr] = a;
        if (!Array.isArray(arr)) return B_ERR('type', p);
        for (const el of arr) {
            const tx = fn_typeOf(x), te = fn_typeOf(el);
            // mixed types are simply unequal here (EXPR.md §7)
            if (tx !== te) continue;
            const r = fn_deepEq(x, el, 0);
            if (!r.ok) return { ok: false, error: r.error, path: 'src:' + p };
            if (r.value === true) return EVAL_OK(true);
        }
        return EVAL_OK(false);
    } },
};

/** the closed builtin table = core math/collections + the geo builtins
 *  (exprGeo.ts — the P4B-03 geo core lives there) + the MP-0520
 *  world-model builtins (exprWorld.ts). */
const EXPR_ALL_BUILTINS: Record<string, ExprBuiltinDef> = {
    ...EXPR_BUILTINS,
    ...EXPR_GEO_BUILTINS,
    ...EXPR_WORLD_BUILTINS,
};

/**
 * P4B-01 — the callable signature table for the validator: `undefined`
 * when `p_name` is not a known builtin, else its arg-count bounds. Lets
 * the schema gate report `unknown function` / bad arity statically,
 * without evaluating.
 */
export function fn_exprBuiltinArity(
    p_name: string,
): { min: number; max: number } | undefined {
    const def = EXPR_ALL_BUILTINS[p_name];
    return def === undefined ? undefined : { min: def.min, max: def.max };
}

/** the sorted unique set of function names an expression calls
 *  (call nodes — the validator checks them against the builtin table). */
export function fn_exprCalls(p_ast: ExprAst): string[] {
    const names = new Set<string>();
    const walk = (n: ExprNode): void => {
        if (n.t === 'call' && n.n !== undefined) names.add(n.n);
        if (n.a !== undefined) for (const c of n.a) walk(c);
    };
    walk(p_ast);
    return [...names].sort();
}


/* ------------------------- evaluation ------------------------------ */

function fn_evalNode(n: ExprNode, ctx: ExprCtx): ExprEvalResult {
    switch (n.t) {
        case 'num': return EVAL_OK(fn_num(n.v as number));
        case 'str': return EVAL_OK(n.v as string);
        case 'bool': return EVAL_OK(n.v as boolean);
        case 'null': return EVAL_OK(null);
        case 'name': {
            const root = fn_isObj(ctx as ExprValue) ? ctx[n.n as string] : undefined;
            return EVAL_OK(fn_ctxValue(root));
        }
        case 'arr': {
            const out: ExprValue[] = [];
            for (const c of n.a as ExprNode[]) {
                const r = fn_evalNode(c, ctx);
                if (!r.ok) return r;
                out.push(r.value);
            }
            return EVAL_OK(out);
        }
        case 'member': {
            const r = fn_evalNode((n.a as ExprNode[])[0], ctx);
            if (!r.ok) return r;
            if (r.value === null) return EVAL_OK(null);      // missing path
            if (!fn_isObj(r.value)) return fn_eErr('type', n);
            return EVAL_OK(fn_ctxValue(r.value[n.n as string]));
        }
        case 'index': {
            const r = fn_evalNode((n.a as ExprNode[])[0], ctx);
            if (!r.ok) return r;
            if (r.value === null) return EVAL_OK(null);
            if (!Array.isArray(r.value)) return fn_eErr('type', n);
            const i = n.i as number;
            return EVAL_OK(i < r.value.length ? fn_ctxValue(r.value[i]) : null);
        }
        case 'un': {
            const r = fn_evalNode((n.a as ExprNode[])[0], ctx);
            if (!r.ok) return r;
            if (n.op === '!') {
                if (typeof r.value !== 'boolean') return fn_eErr('type', n);
                return EVAL_OK(!r.value);
            }
            // '-'
            if (typeof r.value !== 'number') return fn_eErr('type', n);
            return EVAL_OK(fn_num(-r.value));
        }
        case 'bin': {
            const op = n.op as string;
            const lr = fn_evalNode((n.a as ExprNode[])[0], ctx);
            if (!lr.ok) return lr;
            const l = lr.value;

            if (op === '&&' || op === '||') {
                if (typeof l !== 'boolean') return fn_eErr('type', n);
                if (op === '&&' && l === false) return EVAL_OK(false);  // short-circuit
                if (op === '||' && l === true) return EVAL_OK(true);
                const rr = fn_evalNode((n.a as ExprNode[])[1], ctx);
                if (!rr.ok) return rr;
                if (typeof rr.value !== 'boolean') return fn_eErr('type', n);
                return EVAL_OK(rr.value);
            }

            const rr = fn_evalNode((n.a as ExprNode[])[1], ctx);
            if (!rr.ok) return rr;
            const r = rr.value;

            if (op === '==' || op === '!=') {
                let eq: boolean;
                if (l === null || r === null) {
                    eq = l === null && r === null;           // x == null is always legal
                } else {
                    if (fn_typeOf(l) !== fn_typeOf(r)) return fn_eErr('type', n);
                    const dr = fn_deepEq(l, r, 0);
                    if (!dr.ok) return { ok: false, error: dr.error, path: 'src:' + n.p };
                    eq = dr.value === true;
                }
                return EVAL_OK(op === '==' ? eq : !eq);
            }

            const tl = fn_typeOf(l), tr = fn_typeOf(r);
            if (op === '<' || op === '<=' || op === '>' || op === '>=') {
                if (tl !== tr) return fn_eErr('type', n);
                let c: number;
                if (tl === 'number') c = (l as number) < (r as number) ? -1 : ((l as number) > (r as number) ? 1 : 0);
                else if (tl === 'string') c = fn_strCmp(l as string, r as string);
                else return fn_eErr('type', n);
                switch (op) {
                    case '<': return EVAL_OK(c < 0);
                    case '<=': return EVAL_OK(c <= 0);
                    case '>': return EVAL_OK(c > 0);
                    default: return EVAL_OK(c >= 0);
                }
            }

            // + - * / % : numbers only
            if (tl !== 'number' || tr !== 'number') return fn_eErr('type', n);
            const ln = l as number, rn = r as number;
            let v: number;
            switch (op) {
                case '+': v = ln + rn; break;
                case '-': v = ln - rn; break;
                case '*': v = ln * rn; break;
                case '/':
                    if (rn === 0) return fn_eErr('div_zero', n);
                    v = ln / rn; break;
                default: /* '%' */
                    if (rn === 0) return fn_eErr('div_zero', n);
                    v = ln % rn; break;
            }
            if (!isFinite(v)) return fn_eErr('overflow', n);
            return EVAL_OK(fn_num(v));
        }
        case 'call': {
            const name = n.n as string;
            const def = EXPR_ALL_BUILTINS[name];
            if (def === undefined) return fn_eErr('unknown_function', n);
            const args: ExprValue[] = [];
            for (const c of n.a as ExprNode[]) {
                const r = fn_evalNode(c, ctx);
                if (!r.ok) return r;
                args.push(r.value);
            }
            if (args.length < def.min || args.length > def.max) return fn_eErr('arity', n);
            return def.fn(args, n.p, ctx);
        }
        default:
            return fn_eErr('internal', n);
    }
}

/**
 * Evaluate a parsed expression against a context object. Never throws.
 */
export function fn_evalExpr(p_ast: ExprAst, p_ctx: ExprCtx): ExprEvalResult {
    try {
        return fn_evalNode(p_ast, p_ctx);
    } catch (_e) {
        return { ok: false, error: 'internal', path: 'src:0' };
    }
}
