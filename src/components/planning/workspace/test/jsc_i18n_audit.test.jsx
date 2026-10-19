/**
 * TASK-P6-09 — the Phase-6 i18n + keyboard audit gate.
 *
 * The acceptance checklist requires (a) no hard-coded user-facing
 * strings in the new components and (b) every interactive element
 * reachable without a mouse. This test enforces both mechanically:
 *
 *  1. JSX scan of `src/components/planning/workspace/ *.jsx` plus the
 *     approval queue: every letter-bearing JSXText node, every literal
 *     title/placeholder/aria-label/alt/label attribute, and every string
 *     literal rendered inside a JSX expression container must either go
 *     through fn_T()/t() (so it is not literal here) or appear in the
 *     documented allowlist — wire/schema field names, enum values, file
 *     format ids and CSS are data, not prose.
 *  2. The same scan checks a11y reachability: a non-native element with
 *     onClick must also carry a key handler AND (tabIndex or a role).
 *  3. Locale parity: every JSON under src/locales/<lang>/ has the same
 *     flattened key set as en's (missing keys break i18n; extra keys
 *     are stale).
 *  4. Key existence: every static fn_T('key')/t('key') resolves against
 *     its namespace's en file — a missing key silently shows the
 *     defaultValue forever and can never be translated.
 */

import fs from 'fs';
import path from 'path';
import * as parser from '@babel/parser';
import _traverse from '@babel/traverse';

const traverse = _traverse.default ?? _traverse;

const SRC = path.resolve(__dirname, '../../../..');
const WORKSPACE_DIR = path.join(SRC, 'components/planning/workspace');
const EXTRA_FILES = [path.join(SRC, 'components/approvals/jsc_approval_queue.jsx')];
const LOCALES_DIR = path.join(SRC, 'locales');
const LOCALE_LANGS = ['en', 'ar', 'es', 'fr', 'ru'];

/** namespace -> locale file name */
const NS_FILE = {
    opWorkspace: 'jsc_op_workspace.json',
    opDeploy: 'jsc_op_deploy.json',
    opVerify: 'jsc_op_verify.json',
    approvalQueue: 'jsc_approval_queue.json',
    opPanel: 'jsc_operation_panel.json',
    capForm: 'jsc_cap_param_form.json',
    translation: 'translation.json',
};

const TEXT_ATTRS = new Set(['title', 'placeholder', 'aria-label', 'alt', 'label']);
const NATIVE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary', 'details']);

/**
 * Literals allowed to stay raw, per file — each is a wire/schema token
 * or a format name the JSON doc itself spells the same way; translating
 * them would mislead the operator.
 */
const C_ALLOWED = {
    'jsc_flow_view.jsx': new Set([
        'when',            // the `when` field name on the trigger button
        'ttl_s', 'target', 'serves', 'enter_on…', // event/phase field names
        'on:', 'then:',    // the `end` rule's field names
        'rtl', 'land', 'hold',           // handler action enum values
        'veto', 'auto_with_veto…',       // approval policy values
        'payload {"pos":"geo"}',         // JSON example, not prose
        'new.event',                     // event-name pattern
        '@keyframes deFlowPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.45; } }', // CSS
    ]),
    'jsc_collab_diagram.jsx': new Set([
        'svg', 'mmd',                    // export format ids
    ]),
    'jsc_library_view.jsx': new Set([
        '☁ v',                           // cloud-version glyph
    ]),
    'jsc_plan_story_view.jsx': new Set([
        'T+', '−1m', '+1m', 'T+--:--',   // fleet-time notation
    ]),
    'jsc_run_banner.jsx': new Set([
        'tq 0',                          // clock-quality wire badge
    ]),
    'jsc_run_cards.jsx': new Set([
        '· seq', 'srv', 'tq', '⚠ SEP_ALERT', // wire fields + event name
    ]),
    'jsc_run_collab.jsx': new Set(['T+']),
    'jsc_run_eventlog.jsx': new Set([
        'sys.*',                         // event-namespace filter
        'gcs',                           // source name
    ]),
    'jsc_run_timeline.jsx': new Set(['svg', 'mmd']),
    'jsc_approval_queue.jsx': new Set([
        ' [a]', ' [d]',                  // the queue's own key hints
    ]),
};

/* ------------------------------------------------------------------ */

function fn_workspaceFiles() {
    return fs.readdirSync(WORKSPACE_DIR)
        .filter((f) => f.endsWith('.jsx'))
        .map((f) => path.join(WORKSPACE_DIR, f));
}

function fn_flatten(p_obj, p_prefix = '') {
    const out = {};
    for (const [k, v] of Object.entries(p_obj)) {
        const key = p_prefix === '' ? k : `${p_prefix}.${k}`;
        if (v !== null && typeof v === 'object') Object.assign(out, fn_flatten(v, key));
        else out[key] = v;
    }
    return out;
}

/** collect StringLiteral leaves of a child-container expression. */
function fn_literalLeaves(p_node, p_out) {
    if (p_node === null || p_node === undefined) return;
    switch (p_node.type) {
        case 'StringLiteral':
            p_out.push(p_node);
            return;
        case 'ConditionalExpression':
            fn_literalLeaves(p_node.consequent, p_out);
            fn_literalLeaves(p_node.alternate, p_out);
            return;
        case 'LogicalExpression':
            fn_literalLeaves(p_node.right, p_out);
            return;
        case 'BinaryExpression':
            fn_literalLeaves(p_node.left, p_out);
            fn_literalLeaves(p_node.right, p_out);
            return;
        default:
            return;
    }
}

function fn_scanFile(p_file) {
    const src = fs.readFileSync(p_file, 'utf8');
    const ast = parser.parse(src, {
        sourceType: 'module',
        plugins: ['jsx'],
        errorRecovery: true,
    });
    const out = { texts: [], attrs: [], literals: [], unkeyed: [], keys: [] };
    traverse(ast, {
        JSXText(p) {
            const t = p.node.value.replace(/\s+/g, ' ').trim();
            if (t.length >= 2 && /[A-Za-z]/.test(t)) {
                out.texts.push({ line: p.node.loc.start.line, value: t });
            }
        },
        JSXOpeningElement(p) {
            const nm = p.node.name;
            if (nm.type !== 'JSXIdentifier') return;
            const tag = nm.name;
            if (!NATIVE_TAGS.has(tag)) {
                const attrs = {};
                for (const a of p.node.attributes) {
                    if (a.type === 'JSXAttribute') attrs[a.name.name] = a;
                }
                const clickable = attrs.onClick !== undefined;
                const keyable = attrs.onKeyDown !== undefined
                    || attrs.onKeyPress !== undefined || attrs.onKeyUp !== undefined;
                const identifiable = attrs.tabIndex !== undefined
                    || attrs.tabindex !== undefined || attrs.role !== undefined;
                if (clickable === true && !(keyable === true && identifiable === true)) {
                    out.unkeyed.push({ line: p.node.loc.start.line, tag });
                }
            }
            for (const a of p.node.attributes) {
                if (a.type !== 'JSXAttribute') continue;
                const name = a.name.name;
                if (TEXT_ATTRS.has(name) === true && a.value !== null
                    && a.value !== undefined && a.value.type === 'StringLiteral'
                    && /[A-Za-z]/.test(a.value.value)) {
                    out.attrs.push({ line: a.loc.start.line, attr: name, value: a.value.value });
                }
            }
        },
        JSXExpressionContainer(p) {
            // only element children render text; attribute values do not
            if (p.parent === null || p.parent === undefined
                || (p.parent.type !== 'JSXElement'
                    && p.parent.type !== 'JSXFragment')) return;
            const leaves = [];
            fn_literalLeaves(p.node.expression, leaves);
            for (const l of leaves) {
                if (l.value.length >= 2 && /[A-Za-z]/.test(l.value)) {
                    out.literals.push({ line: l.loc.start.line, value: l.value });
                }
            }
        },
        CallExpression(p) {
            // fn_T('key' …) / t('key' …) — record static keys + the call's ns
            const callee = p.node.callee;
            const name = callee.type === 'Identifier' ? callee.name : null;
            if (name !== 'fn_T' && name !== 'fn_t' && name !== 't') return;
            const arg0 = p.node.arguments[0];
            if (arg0 === undefined || arg0.type !== 'StringLiteral') return;
            const ns = { v: null };
            for (const a of p.node.arguments.slice(1)) {
                if (a.type !== 'ObjectExpression') continue;
                for (const prop of a.properties) {
                    if (prop.type === 'ObjectProperty' && prop.key.name === 'ns'
                        && prop.value.type === 'StringLiteral') ns.v = prop.value.value;
                }
            }
            // dynamic prefix key: 'prefix' + expr — the literal is a fragment
            const siblings = p.parent;
            const dynamic = siblings !== null && siblings !== undefined
                && siblings.type === 'BinaryExpression' && siblings.operator === '+';
            out.keys.push({ line: p.node.loc.start.line, key: arg0.value, ns: ns.v, dynamic });
        },
    });
    return out;
}

/** the file's default ns: the fn_T helper's `ns: '…'`, or withTranslation('…'). */
function fn_defaultNs(p_src) {
    const m = p_src.match(/withTranslation\('(\w+)'\)/);
    if (m !== null) return m[1];
    const m2 = p_src.match(/ns: '(\w+)'/);
    return m2 !== null ? m2[1] : 'translation';
}

/* ------------------------------------------------------------------ */

describe('P6-09 i18n audit', () => {
    const c_files = [...fn_workspaceFiles(), ...EXTRA_FILES];

    test('no hard-coded user-facing strings outside the documented allowlist', () => {
        const problems = [];
        for (const f of c_files) {
            const base = path.basename(f);
            const allow = C_ALLOWED[base] ?? new Set();
            const scan = fn_scanFile(f);
            for (const h of scan.texts) {
                if (allow.has(h.value) !== true) {
                    problems.push(`${base}:${h.line} text "${h.value}"`);
                }
            }
            for (const h of scan.attrs) {
                if (allow.has(h.value) !== true) {
                    problems.push(`${base}:${h.line} ${h.attr}="${h.value}"`);
                }
            }
            for (const h of scan.literals) {
                if (allow.has(h.value) !== true) {
                    problems.push(`${base}:${h.line} literal "${h.value}"`);
                }
            }
        }
        expect(problems).toEqual([]);
    });

    test('every clickable non-native element is keyboard reachable', () => {
        const problems = [];
        for (const f of c_files) {
            const base = path.basename(f);
            const scan = fn_scanFile(f);
            for (const h of scan.unkeyed) {
                problems.push(`${base}:${h.line} <${h.tag} onClick> lacks key handler + tabIndex/role`);
            }
        }
        expect(problems).toEqual([]);
    });

    test('every locale file has the same flattened key set as en', () => {
        const enFiles = fs.readdirSync(path.join(LOCALES_DIR, 'en'))
            .filter((f) => f.endsWith('.json'));
        const problems = [];
        for (const f of enFiles) {
            const enKeys = new Set(Object.keys(fn_flatten(
                JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'en', f), 'utf8')))));
            for (const lang of LOCALE_LANGS) {
                if (lang === 'en') continue;
                const p = path.join(LOCALES_DIR, lang, f);
                if (fs.existsSync(p) !== true) {
                    problems.push(`${f}: missing file for ${lang}`);
                    continue;
                }
                const keys = new Set(Object.keys(fn_flatten(
                    JSON.parse(fs.readFileSync(p, 'utf8')))));
                for (const k of enKeys) {
                    if (keys.has(k) !== true) problems.push(`${f} [${lang}]: missing "${k}"`);
                }
                for (const k of keys) {
                    if (enKeys.has(k) !== true) problems.push(`${f} [${lang}]: stale extra "${k}"`);
                }
            }
        }
        expect(problems).toEqual([]);
    });

    test('every static translation key exists in its en namespace', () => {
        const problems = [];
        for (const f of c_files) {
            const base = path.basename(f);
            const src = fs.readFileSync(f, 'utf8');
            const defNs = fn_defaultNs(src);
            const scan = fn_scanFile(f);
            const cache = {};
            const fn_keys = (p_ns) => {
                if (cache[p_ns] === undefined) {
                    const file = NS_FILE[p_ns] ?? 'translation.json';
                    cache[p_ns] = new Set(Object.keys(fn_flatten(
                        JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'en', file), 'utf8')))));
                }
                return cache[p_ns];
            };
            for (const k of scan.keys) {
                if (k.dynamic === true) continue;
                const ns = k.ns ?? defNs;
                if (fn_keys(ns).has(k.key) !== true) {
                    problems.push(`${base}:${k.line} key "${k.key}" missing in en ${ns}`);
                }
            }
        }
        expect(problems).toEqual([]);
    });
});
