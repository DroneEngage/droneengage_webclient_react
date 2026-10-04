#!/usr/bin/env node
/**
 * verify-all.js - pure verifier gate over the fixture library, runnable
 * without jest (TASK-P5-09). It mirrors verify.fixtures.test.ts exactly:
 *
 *   src/js/core/mission/test/__fixtures__/verify/<RULE>.{bad,good}.{op,pkg}.json
 *
 *   <RULE>.bad.*   -> >= 1 finding whose rule is <RULE>   (any severity)
 *   <RULE>.good.*  -> 0 findings of <RULE>
 *   .pkg level goes through fn_verifyPackage, .op through
 *   fn_verifyOperation. Every registered rule must own a pair matching
 *   its level.
 *
 * ctx sidecars: <RULE>.<kind>.ctx.json wins over shared <RULE>.ctx.json;
 * a JSON-able ctx.dem spec is hydrated via fn_demFromSpec.
 *
 * Any other *.op.json / *.pkg.json / *.deop under the scanned roots
 * (e.g. scenarios/verify/) must produce zero error-severity findings.
 *
 *   node scripts/verify-all.js [dir ...]
 * Exit 1 on any violation; prints one line per file.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/* ---- same .ts require hook verify-op.js installs ---- */
const ts = require(path.join(ROOT, 'node_modules', 'typescript'));
const TS_OPTS = {
    compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2019,
        esModuleInterop: true,
        resolveJsonModule: true,
    },
};
require.extensions['.ts'] = function (module, filename) {
    const src = fs.readFileSync(filename, 'utf8');
    const out = ts.transpileModule(src, { ...TS_OPTS, fileName: filename });
    module._compile(out.outputText, filename);
};

const { fn_verifyOperation, fn_verifyPackage, fn_registeredRules } =
    require(path.join(ROOT, 'src', 'js', 'core', 'mission', 'verify',
        'index.ts'));
const { fn_demFromSpec } = require(
    path.join(ROOT, 'src', 'js', 'core', 'mission', 'verify', 'dem.ts'));

const FIXTURE_DIR = path.join(ROOT, 'src', 'js', 'core', 'mission',
    'test', '__fixtures__', 'verify');

function readJson(f) { return JSON.parse(fs.readFileSync(f, 'utf8')); }

function loadCtx(dir, rule, kind) {
    const kindFile = path.join(dir, `${rule}.${kind}.ctx.json`);
    const shared = path.join(dir, `${rule}.ctx.json`);
    const f = fs.existsSync(kindFile) ? kindFile : shared;
    if (!fs.existsSync(f)) return {};
    const ctx = readJson(f);
    if (ctx.dem !== undefined && typeof ctx.dem === 'object') {
        const dem = fn_demFromSpec(ctx.dem);
        if (dem !== undefined) ctx.dem = dem;
    }
    return ctx;
}

function verify(level, doc, ctx) {
    return (level === 'pkg') ? fn_verifyPackage(doc, ctx)
        : fn_verifyOperation(doc, ctx);
}

let violations = 0;
let checked = 0;

/* ---- 1. fixture pairs in FIXTURE_DIR (authoritative policy) -------- */
const names = fs.readdirSync(FIXTURE_DIR);
const pairs = new Map();
for (const n of names) {
    const m = /^(.*)\.(bad|good)\.(op|pkg)\.json$/.exec(n);
    if (m === null) continue;
    const key = `${m[1]}:${m[3]}`;
    if (!pairs.has(key)) pairs.set(key, { rule: m[1], level: m[3],
        kinds: new Set() });
    pairs.get(key).kinds.add(m[2]);
}

for (const { rule, level, kinds } of pairs.values()) {
    for (const kind of ['bad', 'good']) {
        const f = path.join(FIXTURE_DIR, `${rule}.${kind}.${level}.json`);
        if (!kinds.has(kind)) {
            violations++;
            console.log(`FAIL ${rule}.${kind}.${level}.json: missing ` +
                `beside its pair`);
            continue;
        }
        checked++;
        let findings;
        try {
            findings = verify(level, readJson(f),
                loadCtx(FIXTURE_DIR, rule, kind));
        } catch (e) {
            violations++;
            console.log(`FAIL ${rule}.${kind}.${level}: verifier threw ` +
                e.message);
            continue;
        }
        const mine = findings.filter((x) => x.rule === rule).length;
        if (kind === 'bad' && mine === 0) {
            violations++;
            console.log(`FAIL ${rule}.${kind}.${level}: no ${rule} ` +
                `finding`);
        } else if (kind === 'good' && mine !== 0) {
            violations++;
            console.log(`FAIL ${rule}.${kind}.${level}: ${mine} ${rule}` +
                ` finding(s)`);
        } else {
            console.log(`ok   ${rule}.${kind}.${level}`);
        }
    }
}

/* ---- 2. every registered rule owns a pair -------------------------- */
for (const r of fn_registeredRules()) {
    const level = (r.level === 'package') ? 'pkg' : 'op';
    const key = `${r.id}:${level}`;
    const p = pairs.get(key);
    if (p === undefined || !p.kinds.has('bad') || !p.kinds.has('good')) {
        violations++;
        console.log(`FAIL ${r.id}: registered ${r.level} rule has no ` +
            `complete ${level} fixture pair`);
    }
}

/* ---- 3. any extra op/pkg/deop under the scanned roots must be clean */
const extra = process.argv.slice(2)
    .concat([path.join(ROOT, 'scenarios')]);
function* walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) yield* walk(p);
        else if (/\.(op|pkg)\.json$|\.deop$/.test(e.name)) yield p;
    }
}
for (const dir of extra) {
    for (const f of walk(dir)) {
        if (f.startsWith(FIXTURE_DIR)) continue;
        checked++;
        const doc = f.endsWith('.deop') ? readJson(f) : readJson(f);
        const findings = fn_verifyOperation(doc, {
            dynamic: { anchors: 20 } });
        const errs = findings.filter((x) => x.sev === 'error');
        if (errs.length !== 0) {
            violations++;
            console.log(`FAIL ${f}: ${errs.length} error(s) ` +
                errs.map((x) => x.rule).join(','));
        } else {
            console.log(`ok   ${path.relative(ROOT, f)}: clean`);
        }
    }
}

console.log(`\n${checked} file(s) checked, ${violations} violation(s)`);
process.exit(violations === 0 && checked > 0 ? 0 : 1);
