/**
 * DE-0013 — 'AI instructions' bundle.
 *
 * External LLMs cannot or will not fetch URLs, so the guide/schema links
 * in the starter prompt and fix-up prompt are dead ends for them. This
 * module packs everything an AI needs into one downloadable zip the
 * operator attaches to the AI session: the guide page, the JSON schema,
 * the home_guard worked example, the starter prompt, a README, and —
 * when the last import validation produced errors — the error list plus
 * the fix-up prompt text.
 *
 * The zip is assembled client-side with a store-only writer (no
 * compression — the files are a few hundred KB of text), so no npm
 * dependency is added.
 */

/* ----------------------------------------------------------
 * last import result — jsc_ai_import_dialog writes here on every
 * 'validate + load' so the bundle can ship the error lines.
 * ---------------------------------------------------------- */
export const js_aiBundleState = {
    diags: [],      // last validation diags ({path, message, level})
    foreign: false, // last doc was not de.operation/2 at all
};

const C_FIXUP_MAX_ERRORS = 30;

/** The text the operator pastes back to the LLM: what failed, and where the format is documented.
 *  Lives here (with the bundle) — jsc_ai_import_dialog re-exports it. */
export function fn_fixupPrompt(p_diags, p_foreign) {
    const c_base = `${window.location.origin}/how_to_build_a_mission`;
    const c_errs = p_diags.filter((d) => d.level !== 'warning');
    const c_lines = [
        'My DroneEngage WebClient could not load the operation you wrote.',
    ];
    if (p_foreign === true) {
        c_lines.push('It is not a de.operation/2 document: the top level must be ONE JSON object whose first members are '
            + '"fileType": "de_operation", "schema": "de.operation/2" and "op": "<name>" — not wrapped in another key, '
            + `and with no invented sections or action names. The minimal skeleton at the top of ${c_base} shows the exact shape.`);
    }
    c_lines.push('', 'Validator errors:');
    for (const d of c_errs.slice(0, C_FIXUP_MAX_ERRORS)) {
        c_lines.push(`- ${d.path !== '' ? `${d.path} — ` : ''}${d.message}`);
    }
    if (c_errs.length > C_FIXUP_MAX_ERRORS) c_lines.push(`- … and ${c_errs.length - C_FIXUP_MAX_ERRORS} more`);
    c_lines.push('',
        `Please correct it using ${c_base} and ${c_base}/schema.json as reference and send the complete corrected JSON. `
        + 'If you cannot open those links, tell me and I will paste them here — please do not guess the format.');
    return c_lines.join('\n');
}

/* ----------------------------------------------------------
 * starter prompt — used by the bundle AND by flow_view's
 * 'copy prompt' button (single definition lives here).
 * ---------------------------------------------------------- */
export function fn_starterPrompt() {
    const c_base = `${window.location.origin}/how_to_build_a_mission`;
    return 'I want to plan a mission for my own DroneEngage fleet and would like your help writing it. '
        + `The mission format (de.operation/2) is documented at ${c_base} and its JSON schema is at ${c_base}/schema.json — please use them as reference. `
        + 'If you cannot open those links, tell me and I will paste them here — please do not guess the format from its name. '
        + 'Before writing anything, ask me what you need to know: my vehicles and what they carry, what each should do, and where — I will draw the places on the map myself, so use place names like patrol_area or drone_pad, never coordinates. '
        + 'Then write the operation as JSON with "@name" place references and list anything you had to assume. '
        + 'I will import it into my DroneEngage WebClient, verify it there and approve it before anything flies.';
}

/* ----------------------------------------------------------
 * store-only zip writer
 * ---------------------------------------------------------- */

const C_CRC_TABLE = (() => {
    const c_table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        c_table[n] = c >>> 0;
    }
    return c_table;
})();

export function fn_crc32(p_bytes) {
    let c_crc = 0xFFFFFFFF;
    for (let i = 0; i < p_bytes.length; i++) {
        c_crc = C_CRC_TABLE[(c_crc ^ p_bytes[i]) & 0xFF] ^ (c_crc >>> 8);
    }
    return (c_crc ^ 0xFFFFFFFF) >>> 0;
}

function fn_u16(p_v) { return [p_v & 0xFF, (p_v >>> 8) & 0xFF]; }
function fn_u32(p_v) { return [p_v & 0xFF, (p_v >>> 8) & 0xFF, (p_v >>> 16) & 0xFF, (p_v >>> 24) & 0xFF]; }

/**
 * Build an uncompressed zip from [{name, text}] entries.
 * ASCII/UTF-8 names only (the flag bit marks UTF-8).
 */
export function fn_zipStore(p_entries) {
    const c_enc = new TextEncoder();
    const c_chunks = [];
    const c_central = [];
    let c_offset = 0;
    // fixed DOS timestamp — 2024-01-01 00:00:00 keeps the bytes deterministic
    const c_dosTime = 0;
    const c_dosDate = ((2024 - 1980) << 9) | (1 << 5) | 1;

    for (const c_e of p_entries) {
        const c_name = c_enc.encode(c_e.name);
        const c_data = c_e.bytes !== undefined ? c_e.bytes : c_enc.encode(c_e.text);
        const c_crc = fn_crc32(c_data);
        const c_head = [
            ...fn_u32(0x04034b50), ...fn_u16(20), ...fn_u16(0x0800), ...fn_u16(0),
            ...fn_u16(c_dosTime), ...fn_u16(c_dosDate),
            ...fn_u32(c_crc), ...fn_u32(c_data.length), ...fn_u32(c_data.length),
            ...fn_u16(c_name.length), ...fn_u16(0),
        ];
        c_chunks.push(new Uint8Array(c_head), c_name, c_data);
        c_central.push([[
            ...fn_u32(0x02014b50), ...fn_u16(20), ...fn_u16(20), ...fn_u16(0x0800), ...fn_u16(0),
            ...fn_u16(c_dosTime), ...fn_u16(c_dosDate),
            ...fn_u32(c_crc), ...fn_u32(c_data.length), ...fn_u32(c_data.length),
            ...fn_u16(c_name.length), ...fn_u16(0), ...fn_u16(0), ...fn_u16(0), ...fn_u16(0),
            ...fn_u32(0), ...fn_u32(c_offset),
        ], c_name]);
        c_offset += c_head.length + c_name.length + c_data.length;
    }

    const c_cdStart = c_offset;
    let c_cdSize = 0;
    for (const [c_head, c_name] of c_central) {
        c_chunks.push(new Uint8Array(c_head), c_name);
        c_cdSize += c_head.length + c_name.length;
    }
    c_chunks.push(new Uint8Array([
        ...fn_u32(0x06054b50), ...fn_u16(0), ...fn_u16(0),
        ...fn_u16(p_entries.length), ...fn_u16(p_entries.length),
        ...fn_u32(c_cdSize), ...fn_u32(c_cdStart), ...fn_u16(0),
    ]));

    let c_total = 0;
    for (const c_c of c_chunks) c_total += c_c.length;
    const c_out = new Uint8Array(c_total);
    let c_pos = 0;
    for (const c_c of c_chunks) { c_out.set(c_c, c_pos); c_pos += c_c.length; }
    return c_out;
}

/* ----------------------------------------------------------
 * bundle contents
 * ---------------------------------------------------------- */

const C_GUIDE_FILES = [
    { url: '/how_to_build_a_mission/index.md', name: 'how_to_build_a_mission.md' },
    { url: '/how_to_build_a_mission/schema.json', name: 'schema.json' },
    { url: '/how_to_build_a_mission/examples/home_guard.operation.json', name: 'examples/home_guard.operation.json' },
    { url: '/how_to_build_a_mission/examples/home_guard.site.json', name: 'examples/home_guard.site.json' },
    { url: '/how_to_build_a_mission/examples/home_guard.verify_report.json', name: 'examples/home_guard.verify_report.json' },
];

const C_README = `DroneEngage AI mission bundle
=============================

How to use:
1. Attach this zip (or paste the files) to your AI assistant — it does
   not need to open any links.
2. Tell it your mission story in your own words. It should interview
   you first (vehicles and what they carry, what each should do, where
   things happen, numbers, who approves launches, legal/safety), then
   write the mission.
3. The mission it gives you must be ONE JSON document matching
   de.operation/2 (see schema.json and the worked example in
   examples/). If it invents a different document shape, it did not
   read the guide — send it fixup_prompt.txt or point it at the guide.
4. Paste the JSON into the WebClient "AI mission…" import box, fix
   whatever the validator reports, bind the places, approve — nothing
   flies until you say so.

Files:
- how_to_build_a_mission.md     the authoring guide (protocol + blocks + rules)
- schema.json                   the de.operation/2 JSON schema
- examples/home_guard.*         a complete worked example (operation, site, verify report)
- prompt.txt                    a ready-made starter prompt you can paste first
- errors.txt / fixup_prompt.txt only present when a previous import failed validation
`;

/** Pure entry list — everything except the fetched guide files. */
export function fn_bundleEntries(p_guideTexts, p_diags, p_foreign) {
    const c_entries = [{ name: 'README.txt', text: C_README }];
    for (let i = 0; i < C_GUIDE_FILES.length; i++) {
        if (p_guideTexts[i] !== null) c_entries.push({ name: C_GUIDE_FILES[i].name, text: p_guideTexts[i] });
    }
    c_entries.push({ name: 'prompt.txt', text: fn_starterPrompt() });
    const c_errs = (p_diags ?? []).filter((d) => d.level !== 'warning');
    if (c_errs.length > 0) {
        c_entries.push({
            name: 'errors.txt',
            text: c_errs.map((d) => `${d.path !== '' ? `${d.path} — ` : ''}${d.message}`).join('\n'),
        });
        c_entries.push({ name: 'fixup_prompt.txt', text: fn_fixupPrompt(p_diags, p_foreign) });
    }
    return c_entries;
}

/** Fetch the guide files, zip everything, download.
 *  Rejects (no download) if any required file cannot be fetched, so the
 *  operator never gets an apparently-successful but incomplete zip. */
export async function fn_downloadAiBundle() {
    const c_texts = await Promise.all(C_GUIDE_FILES.map(async (f) => {
        const c_res = await fetch(f.url);
        if (c_res.ok !== true) {
            throw new Error(`Could not fetch ${f.url}: ${c_res.status} ${c_res.statusText}`);
        }
        return c_res.text();
    }));
    const c_entries = fn_bundleEntries(c_texts, js_aiBundleState.diags, js_aiBundleState.foreign);
    const c_zip = fn_zipStore(c_entries);
    const c_blob = new Blob([c_zip], { type: 'application/zip' });
    const c_url = URL.createObjectURL(c_blob);
    const c_a = document.createElement('a');
    c_a.href = c_url;
    c_a.download = 'droneengage_ai_instructions.zip';
    document.body.appendChild(c_a);
    c_a.click();
    c_a.remove();
    URL.revokeObjectURL(c_url);
}
