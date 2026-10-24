#!/usr/bin/env node
/**
 * MP-0243 (AIM-B3) — builds the public LLM guide tree server.js serves.
 *
 * Assembles PROTOCOL_FOR_LLMS.md + the generated building-block catalog
 * + the de.operation/2 schema summary + the verifier rule list +
 * the home_guard worked example into build/how_to_build_a_mission/:
 *
 *   index.md     the guide (served by GET /how_to_build_a_mission)
 *   schema.json  operation.v2.schema.json verbatim
 *   llms.txt     discovery file (served by GET /llms.txt)
 *   examples/    home_guard operation/site/verify_report JSON
 *
 * Output goes to BOTH public/how_to_build_a_mission/ and
 * build/how_to_build_a_mission/: react-scripts build wipes build/ then
 * copies public/ verbatim, so public/ is the prebuild source and build/
 * the directly-served result for a standalone `npm run build:llm-guide`.
 *
 * Stamped with the webclient version (package.json) and the schema $id;
 * deterministic otherwise. Fails (exit 1) if index.md exceeds 60 KB or
 * any registered verifier rule id is missing from the page.
 *
 * Usage: node scripts/llm_guide/build_guide.js   (npm run build:llm-guide)
 */
require('tsx/cjs');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const MISSION = path.join(ROOT, 'src', 'js', 'core', 'mission');
const SCENARIO = path.join(MISSION, 'llm_guide', 'scenarios', 'home_guard');
const OUT_DIRS = [
    path.join(ROOT, 'public', 'how_to_build_a_mission'),
    path.join(ROOT, 'build', 'how_to_build_a_mission'),
];
const INDEX_LIMIT = 60 * 1024;   // ≈15k tokens — one LLM context chunk

const { fn_renderCatalog } = require('../../src/js/core/mission/llm_guide/catalog.ts');
const { fn_registeredRules } = require('../../src/js/core/mission/verify/index.ts');
const { validateOperation } = require('../../src/js/core/mission/validate.ts');

const pkg = require('../../package.json');
const schema = JSON.parse(fs.readFileSync(path.join(MISSION, 'operation.v2.schema.json'), 'utf8'));
const SKELETON_FILE = path.join(MISSION, 'llm_guide', 'skeleton.operation.json');
const skeleton = JSON.parse(fs.readFileSync(SKELETON_FILE, 'utf8'));
const protocol = fs.readFileSync(path.join(MISSION, 'llm_guide', 'PROTOCOL_FOR_LLMS.md'), 'utf8').trim();

const EXAMPLES = [
    ['skeleton.operation.json', 'the smallest valid de.operation/2 — start from this shape'],
    ['home_guard.operation.json', 'the de.operation/2 an LLM produced (named places, no coordinates)'],
    ['home_guard.site.json', 'the de.site/1 an operator drew — binds every @name to real geometry'],
    ['home_guard.verify_report.json', 'the verifier findings the op + site produced after binding'],
];

/* ---------------- verifier rule table ---------------------------------- */

function fn_renderRules() {
    const rules = fn_registeredRules();
    const lines = [
        `The webclient verifies every imported/generated operation before it can deploy.`,
        `Findings are \`{rule, sev, path, where, msg, ack?}\`: **error** findings must be`,
        `fixed in the JSON; **warning** findings are fixed or explicitly acknowledged`,
        `by the operator through the finding's \`ack\` key (AI-assumption findings in`,
        `particular must be acknowledged, never silently dismissed); **info** findings`,
        `are informational — a rule reporting "not checked" means the context column`,
        `below was absent (bind units, provide a site, enable the dynamic template`,
        `check to get full coverage). ${rules.length} rules are registered:`,
        ``,
        `| rule | level | needs context | what it checks |`,
        `| --- | --- | --- | --- |`,
    ];
    for (const r of rules) {
        lines.push(`| \`${r.id}\` | ${r.level} | ${(r.needs ?? []).join(', ') || '—'} | ${r.title} |`);
    }
    return lines.join('\n');
}

/* ---------------- schema summary --------------------------------------- */

function fn_renderSchemaSummary() {
    const props = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    const lines = [
        `Full schema: \`GET /how_to_build_a_mission/schema.json\` (draft 2020-12,`,
        `\`$id\` "${schema.$id}"). Top-level members:`,
        ``,
        `| member | required | kind |`,
        `| --- | --- | --- |`,
    ];
    for (const [name, def] of Object.entries(props)) {
        let kind = def.type ?? (def.$ref ? def.$ref.replace('#/$defs/', '') :
            (def.anyOf ? 'one of several shapes' : 'object'));
        if (def.const) kind = `const "${def.const}"`;
        lines.push(`| \`${name}\` | ${required.has(name) ? '**yes**' : 'no'} | ${kind} |`);
    }
    lines.push(
        ``,
        `\`additionalProperties\` is true everywhere — unknown keys are warnings,`,
        `not rejections. Definitions: ${Object.keys(schema.$defs ?? {}).map((d) => `\`${d}\``).join(', ')}.`,
    );
    return lines.join('\n');
}

/* ---------------- page -------------------------------------------------- */

const index = [
    `# How to build a DroneEngage mission`,
    ``,
    `> Generated by \`npm run build:llm-guide\` — do not edit.`,
    `> WebClient v${pkg.version} · operation schema \`${schema.$id}\` · ${fn_registeredRules().length} verifier rules.`,
    ``,
    `## About this page`,
    ``,
    `This is reference documentation for the DroneEngage / Andruav ground`,
    `control station (open source, https://github.com/DroneEngage). It`,
    `describes the \`${schema.$id}\` operation format — a JSON document that`,
    `plans what a fleet of drones, rovers and fixed sensors does — and the`,
    `recommended way to gather a user's requirements before writing one.`,
    ``,
    `- It is meant to be read as documentation, by people or by an AI`,
    `  assistant a user has asked for help. It asks the reader to do`,
    `  nothing beyond what the user requested.`,
    `- An operation written from it is a **draft**. Nothing flies from this`,
    `  page: the operator imports the draft into the DroneEngage WebClient,`,
    `  which validates and verifies it and keeps deployment blocked until`,
    `  the operator approves every launch and physical action.`,
    `- Locations are named places (\`@home_pad\`) that the operator draws on`,
    `  the map; the document never needs real coordinates.`,
    ``,
    `## Minimal skeleton — the exact document shape`,
    ``,
    `Every operation is ONE top-level JSON object with these three required`,
    `members first — not wrapped in another key. Roles, missions and places`,
    `are maps keyed by name; each mission's \`steps\` use only the step kinds`,
    `and capability ids documented below. This skeleton passes validation:`,
    ``,
    '```json',
    JSON.stringify(skeleton, null, 2),
    '```',
    ``,
    `Common mistakes the validator rejects:`,
    ``,
    `- wrapping the document: \`{"de.operation/2": {...}}\` — the schema id is the`,
    `  value of \`"schema"\`, not a key; \`"fileType": "de_operation"\` and \`"op"\``,
    `  are required too`,
    `- inventing top-level sections (\`info\`, \`parties\`, a flat global \`steps\``,
    `  list with \`step: 1, 2, …\` and \`next\`) — behaviour lives in`,
    `  \`missions.<role>.<mission>.steps\`, sequencing comes from \`trigger\`, events,`,
    `  \`gate\` and \`branch\``,
    `- inventing action names (\`follow_target\`, \`gpio_flash\`, \`speak\`) — only`,
    `  the capability ids in the building-block catalog exist (\`sound.say\`,`,
    `  \`gpio.write\`, …); "follow" is the \`orbit_target\` template or the`,
    `  \`visual_tracker.*\` capability`,
    `- writing coordinates or sizes for places — declare \`{type, hint}\` and`,
    `  reference \`"@name"\`; the operator draws the geometry`,
    ``,
    `If this page or \`schema.json\` could not be fetched, the format cannot be`,
    `reconstructed from the name alone — ask the user to paste the page instead.`,
    ``,
    `## Endpoints`,
    ``,
    `| GET | returns |`,
    `| --- | --- |`,
    `| \`/how_to_build_a_mission\` | this page (text/markdown) |`,
    `| \`/how_to_build_a_mission/schema.json\` | the \`${schema.$id}\` JSON schema |`,
    ...EXAMPLES.map(([f, d]) => `| \`/how_to_build_a_mission/examples/${f}\` | ${d} |`),
    `| \`/llms.txt\` | the discovery file |`,
    ``,
    `## 1 · The authoring procedure`,
    ``,
    protocol,
    ``,
    `## 2 · The building blocks`,
    ``,
    fn_renderCatalog(),
    ``,
    `## 3 · The verifier`,
    ``,
    fn_renderRules(),
    ``,
    `## 4 · The schema in brief`,
    ``,
    fn_renderSchemaSummary(),
    ``,
    `## 5 · The worked example — home_guard`,
    ``,
    `A rover patrols a home yard; when its camera/AI reports an intruder, an`,
    `operator-approved drone launches, orbits the reported spot, flashes a`,
    `strobe light and calls "GET OUT OF AREA". The \`examples/\` files show the`,
    `operation exactly as the LLM wrote it, the site file the operator drew,`,
    `and the verifier report after binding — the transcript of the interview`,
    `that produced them ships with the source tree under`,
    `\`src/js/core/mission/llm_guide/scenarios/home_guard/\`.`,
    ``,
].join('\n');

/* ---------------- checks + write --------------------------------------- */

// the skeleton is shown as "this passes validation" — keep that true
const skelCheck = validateOperation(skeleton);
if (skelCheck.ok !== true) {
    console.error(`skeleton.operation.json fails validation: ${skelCheck.errors.map((e) => `${e.path} ${e.message}`).join('; ')}`);
    process.exit(1);
}
const SKELETON_WINDOW = 6 * 1024;   // fetchers that truncate still see the shape
if (index.indexOf('"fileType": "de_operation"') > SKELETON_WINDOW) {
    console.error(`the skeleton starts after the first ${SKELETON_WINDOW} bytes of index.md`);
    process.exit(1);
}
const missing = fn_registeredRules().filter((r) => !index.includes(r.id));
if (missing.length > 0) {
    console.error(`verifier rule ids missing from index.md: ${missing.map((r) => r.id).join(', ')}`);
    process.exit(1);
}
// public pages read as reference docs: no reader-directed role/obedience
// wording (models flag it as prompt injection) and no internal task ids
const C_FORBIDDEN = [
    [/\byou are\b/i, '"you are"'],
    [/follow[^.\n]{0,40}exactly/i, '"follow … exactly"'],
    [/ignore (all|any|previous)/i, '"ignore …"'],
    [/\b(MP|AIM|DE|GL)-[A-Z]?\d+[a-z]?\b/, 'internal task id'],
];
if (Buffer.byteLength(index) > INDEX_LIMIT) {
    console.error(`index.md is ${Buffer.byteLength(index)} bytes — over the ${INDEX_LIMIT}-byte limit`);
    process.exit(1);
}

const llms = [
    `# DroneEngage — mission authoring`,
    ``,
    `> DroneEngage is an open-source multi-vehicle ground control station.`,
    `> These pages document its de.operation/2 mission format: a JSON plan`,
    `> that uses named places instead of coordinates. A plan written from`,
    `> them is a draft — the WebClient validates and verifies it, and the`,
    `> operator approves before anything deploys.`,
    ``,
    `## Docs`,
    ``,
    `- [How to build a mission](how_to_build_a_mission): format reference, recommended interview, building-block catalog and verifier rules`,
    `- [de.operation/2 schema](how_to_build_a_mission/schema.json): the JSON schema the validator enforces`,
    `- [minimal skeleton](how_to_build_a_mission/examples/skeleton.operation.json): the smallest valid operation — start from this shape`,
    `- [home_guard operation](how_to_build_a_mission/examples/home_guard.operation.json): a worked example`,
    `- [home_guard site](how_to_build_a_mission/examples/home_guard.site.json): the matching site file`,
    `- [home_guard verify report](how_to_build_a_mission/examples/home_guard.verify_report.json): verifier output after binding`,
    ``,
].join('\n');

for (const [name, text] of [['index.md', index], ['llms.txt', llms]]) {
    for (const [re, what] of C_FORBIDDEN) {
        const m = text.match(re);
        if (m) {
            console.error(`${name} contains ${what}: "${m[0]}" — rewrite it as neutral reference text`);
            process.exit(1);
        }
    }
}

for (const dir of OUT_DIRS) {
    const exDir = path.join(dir, 'examples');
    fs.mkdirSync(exDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.md'), index);
    fs.writeFileSync(path.join(dir, 'schema.json'), JSON.stringify(schema, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'llms.txt'), llms);
    const copies = {
        'home_guard.operation.json': 'operation.json',
        'home_guard.site.json': 'site.json',
        'home_guard.verify_report.json': 'verify_report.json',
    };
    for (const [dst, src] of Object.entries(copies)) {
        fs.copyFileSync(path.join(SCENARIO, src), path.join(exDir, dst));
    }
    fs.copyFileSync(SKELETON_FILE, path.join(exDir, 'skeleton.operation.json'));
    console.log(`wrote ${dir} (index.md ${Buffer.byteLength(index)} bytes, ${fn_registeredRules().length} rules)`);
}
