#!/usr/bin/env node
/**
 * TASK-P5-06 — standalone operation verifier for the deploy gate / CI.
 *
 *   node scripts/verify-op.js <op.json> [--ctx ctx.json] [--seed n] [--json]
 *
 * Runs the WHOLE registered rule set (validate + every static rule +
 * the P5-06 dynamic template checks) under plain Node — the verifier
 * core is pure TypeScript with no DOM/network/clock dependencies, so a
 * tiny ts.transpileModule require hook is enough; no ts-node, no build.
 *
 *   --ctx ctx.json   VerifyCtx sidecar (JSON-able keys: binding, fleet,
 *                    fences, airframes, now, seed, dynamic). `dynamic`
 *                    defaults to the deploy grid ({anchors:20}) unless
 *                    the sidecar sets it — pass `{"dynamic": null}`-free
 *                    ctx to override with {"dynamic":{"anchors":N}}.
 *   --seed n         shorthand for ctx.seed
 *   --json           print the findings array instead of the summary
 *
 * Exit code: 0 when no error-severity finding exists, 1 otherwise
 * (warnings print but do not fail the gate — they are acknowledged in
 * the editor; the scenario runner reads the JSON for the full verdict).
 */
'use strict';

const fs = require('fs');
const path = require('path');

/* ---- the .ts require hook: transpile-only, Node module resolution ---- */
const ts = require('typescript');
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

function usage(exitCode) {
    console.error('usage: node scripts/verify-op.js <op.json> [--ctx ctx.json] [--seed n] [--json]');
    process.exit(exitCode);
}

/* ---- args ---- */
const argv = process.argv.slice(2);
if (argv.length === 0) usage(2);
let opFile = null;
let ctxFile = null;
let seed = null;
let asJson = false;
for (let i = 0; i < argv.length; ++i) {
    const a = argv[i];
    if (a === '--ctx') { ctxFile = argv[++i]; }
    else if (a === '--seed') { seed = Number(argv[++i]); }
    else if (a === '--json') { asJson = true; }
    else if (a === '--help' || a === '-h') { usage(0); }
    else if (a.startsWith('--')) { console.error(`unknown flag ${a}`); usage(2); }
    else if (opFile === null) { opFile = a; }
    else { console.error(`unexpected argument ${a}`); usage(2); }
}
if (opFile === null) usage(2);

function readJson(file, what) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        console.error(`${what}: ${e.message}`);
        process.exit(2);
    }
}

const op = readJson(opFile, `cannot read operation ${opFile}`);
const ctx = (ctxFile !== null) ? readJson(ctxFile, `cannot read ctx ${ctxFile}`) : {};
// the deploy/CI pass always opts the dynamic rules in at the full grid
if (ctx.dynamic === undefined) ctx.dynamic = { anchors: 20 };
if (seed !== null && Number.isFinite(seed)) ctx.seed = seed >>> 0;

/* ---- run ---- */
const { fn_verifyOperation } = require(
    path.join(__dirname, '..', 'src', 'js', 'core', 'mission', 'verify', 'index.ts'));

const findings = fn_verifyOperation(op, ctx);

if (asJson === true) {
    console.log(JSON.stringify(findings, null, 1));
} else {
    const counts = { error: 0, warning: 0, info: 0 };
    for (const f of findings) counts[f.sev] = (counts[f.sev] ?? 0) + 1;
    console.log(`${opFile}: ${counts.error} error(s), ${counts.warning} warning(s), ${counts.info} info`);
    for (const f of findings.filter((x) => x.sev !== 'info')) {
        const where = f.where?.role !== undefined
            ? ` [${f.where.role}${f.where.mission !== undefined ? ' › ' + f.where.mission : ''}]` : '';
        console.log(`  ${f.sev} ${f.rule}${where} ${f.path} — ${f.msg}`);
    }
}

process.exit(counts0(findings));

function counts0(findings) {
    return findings.some((f) => f.sev === 'error') ? 1 : 0;
}
