#!/usr/bin/env node
/**
 * verify-all.js - pure verifier gate over the fixture library, runnable
 * without jest (TASK-P5-09, VG-05). It mirrors verify.fixtures.test.ts
 * and then exercises the SAME verdict code a real deploy runs:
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
 * §3 — any extra *.op.json / *.deop under the scanned roots runs the
 * full deploy pipeline (fn_deployPipeline below: op verify -> DYN run at
 * the deploy anchor count -> mergeDynamic -> compile per role ->
 * package re-check -> fn_deployVerdict with every warning acked) and
 * must come out ok; *.pkg.json extras are checked at PACKAGE level
 * through fn_verifyPackage. An absent root prints "skip <dir> (absent)".
 *
 * §4 — every builtin library/*.template.json with kind:"operation" is
 * instantiated with its default params and must pass the pipeline.
 *
 * §5 — gate negatives: the error-severity DYN-*.bad fixtures, the
 * SAF-020 fixtures, a tampered wire hash, an under-anchored run and a
 * simulated DYN crash must EACH make the verdict fail — a pass here
 * means the deploy gate let a known defect through.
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

const {
    fn_verifyOperation, fn_verifyPackage, fn_registeredRules,
    fn_opNeedsDynamic, fn_ackKey,
    fn_dynSig, fn_dynRunFromWorker, fn_mergeDynamic, fn_deployVerdict,
    DEPLOY_ANCHORS,
} = require(path.join(ROOT, 'src', 'js', 'core', 'mission', 'verify',
    'index.ts'));
const { fn_demFromSpec } = require(
    path.join(ROOT, 'src', 'js', 'core', 'mission', 'verify', 'dem.ts'));
const { compileOperation } = require(
    path.join(ROOT, 'src', 'js', 'core', 'mission', 'compile.ts'));
const { fn_packageWire } = require(
    path.join(ROOT, 'src', 'js', 'core', 'mission', 'packageHash.ts'));
const { fn_newOperationFromTemplate } = require(
    path.join(ROOT, 'src', 'js', 'core', 'mission', 'library', 'library.ts'));
const { fn_templateDefaults } = require(
    path.join(ROOT, 'src', 'js', 'core', 'mission', 'library', 'template.ts'));

const FIXTURE_DIR = path.join(ROOT, 'src', 'js', 'core', 'mission',
    'test', '__fixtures__', 'verify');
const GATE_FIXTURE_DIR = path.join(ROOT, 'src', 'js', 'core', 'mission',
    'test', '__fixtures__', 'gate');
const LIB_DIR = path.join(ROOT, 'src', 'js', 'core', 'mission', 'library');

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

/**
 * VG-05 — the deploy pipeline CI runs: the same steps (and the same
 * gate.ts code) the wizard's PREPARE takes. ctx is a fixture-style
 * VerifyCtx; its `dynamic` key is honoured for the mock seams but the
 * anchor count is forced to DEPLOY_ANCHORS — this is the deploy grade.
 * p_opts.anchors    — run the DYN sampler at this count instead
 *                     (gate negative: an under-sampled run must fail);
 * p_opts.runFindings — feed these through fn_dynRunFromWorker as the
 *                     worker output (gate negative: a crashed rule);
 * p_opts.tamperHash — replace every compiled wire hash with a dead one
 *                     (gate negative: SAF-004).
 * Returns the fn_deployVerdict shape {ok, errors:[{path,message}]}.
 */
function fn_deployPipeline(p_op, p_ctx, p_opts) {
    const opts = p_opts ?? {};
    const ctx = { ...(p_ctx ?? {}) };
    const liveCtx = { ...ctx };
    delete liveCtx.dynamic;
    const anchors = (Number.isInteger(opts.anchors) && opts.anchors > 0)
        ? opts.anchors : DEPLOY_ANCHORS;
    const live = fn_verifyOperation(p_op, liveCtx);
    const sig = fn_dynSig(p_op, ctx.binding);
    let run = null;
    if (fn_opNeedsDynamic(p_op)) {
        const dynCtx = { ...ctx, dynamic: { ...(ctx.dynamic ?? {}), anchors } };
        const workerOut = (opts.runFindings !== undefined)
            ? opts.runFindings
            : fn_verifyOperation(p_op, dynCtx);
        run = fn_dynRunFromWorker(sig, anchors, workerOut);
    }
    const findings = fn_mergeDynamic(live, p_op, sig, run,
        { running: false, minAnchors: DEPLOY_ANCHORS });
    const wires = {};
    const compileErrors = [];
    for (const roleName of Object.keys(p_op.roles ?? {})) {
        const role = p_op.roles[roleName];
        const res = compileOperation(p_op,
            { role: roleName, vehicle: role?.vehicle ?? 'copter' },
            { fleet: true });
        if (res.ok !== true || res.package === undefined) {
            // a compile failure is a violation — reported alongside the
            // verifier errors, not instead of them
            compileErrors.push({
                path: `roles.${roleName}`,
                message: 'compile failed: ' + (res.errors ?? [])
                    .map((e) => `${e.path} ${e.message}`).join('; '),
            });
            continue;
        }
        const wire = fn_packageWire(res.package);
        wires[roleName] = (opts.tamperHash === true)
            ? { pkg: wire.pkg, hash: `sha256:${'0'.repeat(64)}` }
            : wire;
    }
    // CI acknowledges every warning — only errors block (today's policy)
    const ackAll = new Set(findings
        .filter((f) => f.sev === 'warning')
        .map((f) => fn_ackKey(f)));
    const verdict = fn_deployVerdict(findings, ackAll, wires);
    if (compileErrors.length > 0) {
        verdict.ok = false;
        verdict.errors.push(...compileErrors);
    }
    return verdict;
}

let violations = 0;
let checked = 0;

/** bad fixtures whose own-rule finding is error severity (§5 filter). */
const badErrorRules = new Set();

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
        const mine = findings.filter((x) => x.rule === rule);
        if (kind === 'bad' && level === 'op'
            && mine.some((x) => x.sev === 'error')) {
            badErrorRules.add(rule);
        }
        if (kind === 'bad' && mine.length === 0) {
            violations++;
            console.log(`FAIL ${rule}.${kind}.${level}: no ${rule} ` +
                `finding`);
        } else if (kind === 'good' && mine.length !== 0) {
            violations++;
            console.log(`FAIL ${rule}.${kind}.${level}: ${mine.length} ${rule}` +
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

/* ---- 3. extra roots: pkg at package level, ops through the pipeline */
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
    if (!fs.existsSync(dir)) {
        console.log(`skip ${dir} (absent)`);
        continue;
    }
    for (const f of walk(dir)) {
        if (f.startsWith(FIXTURE_DIR)) continue;
        checked++;
        if (f.endsWith('.pkg.json')) {
            // VG-05 — a package is re-checked at PACKAGE level, never
            // through fn_verifyOperation (which only VER-000s it)
            const errs = fn_verifyPackage(readJson(f))
                .filter((x) => x.sev === 'error');
            if (errs.length !== 0) {
                violations++;
                console.log(`FAIL ${f}: ${errs.length} package error(s) ` +
                    errs.map((x) => x.rule).join(','));
            } else {
                console.log(`ok   ${path.relative(ROOT, f)}: package clean`);
            }
            continue;
        }
        const verdict = fn_deployPipeline(readJson(f), {});
        if (verdict.ok !== true) {
            violations++;
            console.log(`FAIL ${f}: deploy verdict blocked ` +
                verdict.errors.map((e) =>
                    `${e.path !== '' ? e.path + ' ' : ''}${e.message}`)
                    .join(' | '));
        } else {
            console.log(`ok   ${path.relative(ROOT, f)}: deploy-clean`);
        }
    }
}

/* ---- 4. builtin operation templates must be deploy-clean ----------- */
for (const n of fs.readdirSync(LIB_DIR)
    .filter((x) => x.endsWith('.template.json')).sort()) {
    const tpl = readJson(path.join(LIB_DIR, n));
    if (tpl.kind !== 'operation') continue;
    checked++;
    const inst = fn_newOperationFromTemplate(tpl, fn_templateDefaults(tpl));
    if (inst.ok !== true || inst.op === undefined) {
        violations++;
        console.log(`FAIL ${n}: template does not instantiate with ` +
            `defaults: ${inst.errors.map((e) => e.message).join('; ')}`);
        continue;
    }
    const verdict = fn_deployPipeline(inst.op, {});
    if (verdict.ok !== true) {
        violations++;
        console.log(`FAIL ${n}: deploy verdict blocked ` +
            verdict.errors.map((e) =>
                `${e.path !== '' ? e.path + ' ' : ''}${e.message}`)
                .join(' | '));
    } else {
        console.log(`ok   library ${tpl.id}: deploy-clean`);
    }
}

/* ---- 5. gate negatives: each known defect MUST block the deploy ---- *
 * A verdict.ok === true here means the gate let a defect through —
 * reported as a violation. Each case also names the rule the verdict
 * must blame.
 */
function gateNegative(label, verdict, rule) {
    checked++;
    const blamed = verdict.errors.some((e) =>
        e.message.startsWith(`${rule}:`)
        || e.message.startsWith(`${rule} needs acknowledgement`));
    if (verdict.ok === true || !blamed) {
        violations++;
        console.log(`FAIL ${label}: gate let a known defect through ` +
            `(expected ${rule}${verdict.ok === true ? ', verdict was ok' : ''})`);
    } else {
        console.log(`ok   gate-blocks ${label}`);
    }
}

// every DYN-*.bad fixture whose bad finding is error severity (warning-
// only rules stay in §1 — a deploy CI acks warnings like a human would)
const dynBad = names
    .map((n) => /^(DYN-\d+)\.bad\.op\.json$/.exec(n))
    .filter((m) => m !== null)
    .map((m) => m[1])
    .sort();
for (const rule of dynBad) {
    if (!badErrorRules.has(rule)) {
        console.log(`info ${rule}.bad: warning-only — not a deploy ` +
            `negative (CI acks warnings)`);
        continue;
    }
    const f = path.join(FIXTURE_DIR, `${rule}.bad.op.json`);
    const verdict = fn_deployPipeline(readJson(f),
        loadCtx(FIXTURE_DIR, rule, 'bad'));
    gateNegative(`${rule}.bad.op.json`, verdict, rule);
}

// the physical-approval fixtures: explicit auto and missing entirely
gateNegative('SAF-020.bad.op.json',
    fn_deployPipeline(readJson(path.join(FIXTURE_DIR, 'SAF-020.bad.op.json')),
        loadCtx(FIXTURE_DIR, 'SAF-020', 'bad')),
    'SAF-020');
gateNegative('gate/missing_approval.op.json (bare payload.release)',
    fn_deployPipeline(
        readJson(path.join(GATE_FIXTURE_DIR, 'missing_approval.op.json')), {}),
    'SAF-020');

// a tampered wire hash on a builtin op must fail the package re-check
{
    const tpl = readJson(path.join(LIB_DIR, 'op_sar_forest.template.json'));
    const inst = fn_newOperationFromTemplate(tpl, fn_templateDefaults(tpl));
    if (inst.ok !== true || inst.op === undefined) {
        violations++;
        checked++;
        console.log('FAIL op_sar_forest does not instantiate for the ' +
            'tamper negative');
    } else {
        gateNegative('op_sar_forest + tampered wire hash',
            fn_deployPipeline(inst.op, {}, { tamperHash: true }), 'SAF-004');
    }
}

// an under-sampled run is not deploy grade (OD-7: 20 anchors at deploy)
{
    const tpl = readJson(path.join(LIB_DIR, 'op_sar_forest.template.json'));
    const inst = fn_newOperationFromTemplate(tpl, fn_templateDefaults(tpl));
    if (inst.ok !== true || inst.op === undefined) {
        violations++;
        checked++;
        console.log('FAIL op_sar_forest does not instantiate for the ' +
            'anchors negative');
    } else {
        gateNegative('op_sar_forest @ 8 anchors',
            fn_deployPipeline(inst.op, {}, { anchors: 8 }), 'VER-002');
    }
}

// a crashed DYN rule must surface as an error — the run filter keeps
// VER-001 rows attributed to a DYN rule (R1)
{
    const tpl = readJson(path.join(LIB_DIR, 'op_sar_forest.template.json'));
    const inst = fn_newOperationFromTemplate(tpl, fn_templateDefaults(tpl));
    if (inst.ok !== true || inst.op === undefined) {
        violations++;
        checked++;
        console.log('FAIL op_sar_forest does not instantiate for the ' +
            'crash negative');
    } else {
        gateNegative('DYN crash (VER-001 on DYN-003)',
            fn_deployPipeline(inst.op, {}, {
                runFindings: [{
                    rule: 'VER-001', sev: 'error', path: '',
                    msg: 'rule DYN-003 crashed: simulated worker crash',
                    data: { rule: 'DYN-003' },
                }],
            }),
            'VER-001');
    }
}

console.log(`\n${checked} file(s) checked, ${violations} violation(s)`);
process.exit(violations === 0 && checked > 0 ? 0 : 1);
