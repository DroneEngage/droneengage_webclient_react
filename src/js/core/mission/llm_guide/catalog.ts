/**
 * MP-0240 (AIM-B1) — building-block catalog generator.
 *
 * Renders the LLM-facing catalog markdown: every capability id the stub
 * registry knows (PHASE1_ACTIONS actions + PHASE1_EVENTS module events),
 * the built-in de.template/1 library blocks, the v2 vehicle classes and
 * the operation schema's required fields — each capability entry carries
 * the questions an interviewing LLM must ask (required inputs with
 * defaults) and its safety notes (payload.* defaults to operator
 * approval; hardware specifics like GPIO pins are never invented).
 *
 * Output is deterministic: same source tree -> identical markdown.
 * scripts/llm_guide/catalog.js is the plain-node entry (tsx); the
 * completeness test lives in test/llmCatalog.test.ts.
 *
 * Pure module — no DOM/session imports; safe under plain node and jest.
 */

import { PHASE1_ACTIONS, PHASE1_EVENTS } from '../capabilities.stub';
import { fn_registryFromStub } from '../capRegistry';
import { fn_builtinTemplates } from '../library/builtins';
import type { DeTemplate, TemplateParam } from '../library/templateTypes';
import schema from '../operation.v2.schema.json';

/** One interview question attached to a catalog entry. */
export interface CatalogQuestion {
    /** the question the LLM asks the user (or resolves from context). */
    q: string;
    /** default offered with the question, when one exists. */
    def?: string;
}

/** One capability entry (action or module event) in the catalog. */
export interface CatalogEntry {
    /** dotted id, e.g. 'camera.capture', 'detect.detected'. */
    id: string;
    kind: 'action' | 'event';
    /** what the block does, in one line. */
    what: string;
    /** which module/unit must serve it. */
    needs: string;
    ask: CatalogQuestion[];
    safety: string[];
}

/**
 * Hand-authored guidance per stub capability id — the AIM-B2 interview
 * rules for the ids a mission LLM will actually use. Ids absent here
 * get a generated fallback entry (namespace-derived 'needs' plus a
 * binding question per param hint), so the catalog stays complete when
 * the stub grows.
 */
const CAP_GUIDE: Record<string, { what: string; needs: string; ask: CatalogQuestion[]; safety?: string[] }> = {
    'camera.capture': {
        what: 'Take a still photo (or a short burst) with a camera on the unit.',
        needs: "a bound unit advertising the 'camera' namespace (de_camera)",
        ask: [
            { q: 'Which unit (and which camera on it) should take the photo?' },
        ],
    },
    'camera.record': {
        what: 'Start or stop video recording on a camera of the unit.',
        needs: "a bound unit advertising the 'camera' namespace (de_camera)",
        ask: [
            { q: 'Which unit/camera records, and should the step start or stop recording (on)?' },
        ],
    },
    'visual_tracker.track': {
        what: 'Lock the visual tracker onto a target (a confirmed detection).',
        needs: "a bound unit advertising 'visual_tracker' (de_tracker) plus a detection source",
        ask: [
            { q: "Which unit/camera tracks, and what target ('target') does it lock onto?" },
        ],
        safety: ['lock-on only — it is not a flight command; navigation needs a nav step or a follow template'],
    },
    'visual_tracker.start': {
        what: 'Start tracking a detector class (the tracker holds its first confirmed track).',
        needs: "a bound unit advertising 'visual_tracker' (de_tracker) plus a detection source",
        ask: [
            { q: "Which detector class ('class') should the tracker follow?" },
        ],
    },
    'visual_tracker.stop': {
        what: 'Release the tracker lock.',
        needs: "a bound unit advertising 'visual_tracker' (de_tracker)",
        ask: [
            { q: 'Which unit stops tracking (usually the same one that started)?' },
        ],
    },
    'perceive.configure': {
        what: 'Scope the unit perceiver: which detector classes to report and the confidence floor. Sent automatically on a perceive-step activation.',
        needs: "a bound unit advertising 'perceive' (de_perceive or an AI module)",
        ask: [
            { q: "Which detector classes ('classes') should be reported — must come from the unit's advertised class list?" },
            { q: "Minimum confidence ('min_conf', 0..1)?", def: 'the perceiver default' },
            { q: "Pin to a camera ('cam', a cam_id)?", def: 'no pin' },
        ],
        safety: ['never invent a class label — the bound unit advertises its vocabulary'],
    },
    'perceive.restore': {
        what: 'Restore the unit perceiver defaults (sent automatically when the perceive step ends).',
        needs: "a bound unit advertising 'perceive' (de_perceive or an AI module)",
        ask: [
            { q: 'No inputs — the supervisor emits it on pass end/abort.' },
        ],
    },
    'sdr.scan': {
        what: 'Sweep a frequency range on the unit SDR and report signals.',
        needs: "a bound unit advertising 'sdr' (de_sdr)",
        ask: [
            { q: "Start frequency ('f_start')?" },
            { q: "End frequency ('f_end')?" },
        ],
        safety: ['ask for the band — never invent frequencies'],
    },
    'sdr.stop': {
        what: 'Stop the SDR scan (sensor on_exit / scan-off).',
        needs: "a bound unit advertising 'sdr' (de_sdr)",
        ask: [
            { q: 'Which unit stops scanning (usually the scanning unit itself)?' },
        ],
    },
    'gpio.write': {
        what: 'Drive a GPIO output on the unit (light, buzzer, relay). A unit may also advertise one action per named pin (gpio.<pin_name> taking {on, pulse_ms?}); pin events and commands (gpio.<pin>.went_on/on/off/toggle/pulse) are the event surface — an emit step fires them, they are not `do` actions.',
        needs: "a bound unit advertising 'gpio' (de_rpi_gpio) with the pin configured",
        ask: [
            { q: "Which configured pin ('pin' — a pin NAME from the unit's gpio advert/resources, or a raw GPIO number)?" },
            { q: "What level ('value') — and is it momentary or held?" },
        ],
        safety: [
            'never invent a pin name or number — pins are per-unit hardware; ask the user or read the unit config',
            'driving the wrong output can be a hazard — confirm the pin does what the user expects',
        ],
    },
    'payload.release': {
        what: 'Release the payload (drop mechanism, gripper — gpio/servo or FC DO_GRIPPER behind it).',
        needs: "a bound unit advertising 'payload' (de_mavlink payload provider or gpio)",
        ask: [
            { q: 'Which unit carries and releases the payload?' },
            { q: 'What is the release point (a place/step position)?' },
        ],
        safety: [
            "physical action — 'approval' defaults to 'operator'; never set it to 'auto' without an explicit user decision",
            'a gated action must anchor on a hold item (loiter_time) — the validator enforces it',
        ],
    },
    'sound.say': {
        what: 'Speak text aloud on the unit (TTS speaker), e.g. a warning to an intruder.',
        needs: "a bound unit advertising 'sound' (the TTS/sound module)",
        ask: [
            { q: "Exact text to speak ('text') — ask the user, do not paraphrase?" },
            { q: 'Which unit speaks it?' },
        ],
        safety: ['use the user-provided wording verbatim'],
    },
    'telemetry.pause': {
        what: 'Pause the telemetry stream (v1 RemoteExecute PAUSE, via de_mavlink).',
        needs: "a bound unit serving the 'telemetry' bridge namespace (de_mavlink)",
        ask: [
            { q: 'Which unit pauses telemetry?' },
        ],
        safety: ["legacy v1 bridge action — prefer the v2 'do'/perceive surface when possible"],
    },
    'telemetry.resume': {
        what: 'Resume the telemetry stream (v1 RemoteExecute RESUME, via de_mavlink).',
        needs: "a bound unit serving the 'telemetry' bridge namespace (de_mavlink)",
        ask: [
            { q: 'Which unit resumes telemetry?' },
        ],
        safety: ["legacy v1 bridge action — prefer the v2 'do'/perceive surface when possible"],
    },
    'comm.set': {
        what: 'Switch communication lines on the unit (v1 Communication_Line_Set, via de_comm).',
        needs: "a bound unit serving the 'comm' bridge namespace (de_comm)",
        ask: [
            { q: "Which communication lines ('ws'/'wsd'/'w2'/'wd2')?" },
        ],
        safety: ['legacy v1 bridge action — confirm the line ids with the user'],
    },
    'swarm.make': {
        what: 'Form a swarm (v1 MakeSwarm, via de_mavlink swarm manager).',
        needs: "a bound unit serving the 'swarm' bridge namespace (de_mavlink)",
        ask: [
            { q: "Formation geometry ('a'/'b'/'h'/'v')?" },
        ],
        safety: ['legacy v1 bridge action — confirm formation parameters with the user'],
    },
    'swarm.follow': {
        what: 'Order swarm units to follow a leader (v1 FollowHim_Request, via de_mavlink).',
        needs: "a bound unit serving the 'swarm' bridge namespace (de_mavlink)",
        ask: [
            { q: "Which leader and formation ('a'/'b'/'c'/'f')?" },
        ],
        safety: ['legacy v1 bridge action — confirm follow parameters with the user'],
    },
    'p2p.pause_telemetry': {
        what: 'Legacy alias of telemetry.pause carried by old de_plan files.',
        needs: 'any unit — the supervisor bridge maps it to telemetry.pause',
        ask: [
            { q: "No inputs — prefer 'telemetry.pause' in new operations." },
        ],
        safety: ['deprecated name — the importer rewrites it; do not author it'],
    },
    'p2p.resume_telemetry': {
        what: 'Legacy alias of telemetry.resume carried by old de_plan files.',
        needs: 'any unit — the supervisor bridge maps it to telemetry.resume',
        ask: [
            { q: "No inputs — prefer 'telemetry.resume' in new operations." },
        ],
        safety: ['deprecated name — the importer rewrites it; do not author it'],
    },
    'p2p.make_swarm': {
        what: 'Legacy alias of swarm.make carried by old de_plan files.',
        needs: 'any unit — the supervisor bridge maps it to swarm.make',
        ask: [
            { q: "No inputs — prefer 'swarm.make' in new operations." },
        ],
        safety: ['deprecated name — the importer rewrites it; do not author it'],
    },
    'phone.screen': {
        what: "Switch or strobe the phone's screen output — a full-screen flash that works on a locked screen (strobe_hz/color live in the unit config). The same surface is reachable as emit commands phone.<key>.on|off|toggle|pulse and the facts phone.<key>.went_on|went_off.",
        needs: "a bound unit advertising 'phone' (the Andruav app, andruav_phone) with a 'screen' resource",
        ask: [
            { q: 'Which bound phone drives its screen?' },
            { q: "Hold it ('on': true/false) or pulse it ('pulse_ms', 1..4000)?" },
        ],
        safety: ["'phone' is served by the app's own advert only — an old Andruav unit cannot fill it"],
    },
    'phone.torch': {
        what: "Switch the phone torch (camera flash LED) steady on or off. Its only param is 'on' (true or false).",
        needs: "a bound unit advertising 'phone' with a 'torch' resource",
        ask: [
            { q: 'Which bound phone drives its torch?' },
            { q: "Torch on or off ('on': true/false)?" },
        ],
    },
    'phone.strobe': {
        what: "Blink the phone torch (camera flash LED) until a later phone.strobe with duty 0 stops it.",
        needs: "a bound unit advertising 'phone' with a 'strobe' resource",
        ask: [
            { q: 'Which bound phone strobes its torch?' },
            { q: "How long is one full blink ('pulse_ms', 80..4000)?" },
            { q: "What share of the blink is lit ('duty', percent 0..100; 0 stops the strobe)?" },
        ],
    },
    'phone.vibrate': {
        what: 'Buzz the phone vibrator.',
        needs: "a bound unit advertising 'phone' with a 'vibrate' resource",
        ask: [
            { q: 'Which bound phone vibrates?' },
            { q: "Hold it ('on') or pulse it ('pulse_ms', 1..4000)?" },
        ],
    },
    'phone.write': {
        what: "Set a named phone output — the advert's reserved generic write; the configured resource name goes in 'pin'.",
        needs: "a bound unit advertising 'phone'",
        ask: [
            { q: "Which configured output ('pin' — a resource NAME from the phone advert)?" },
            { q: "What level ('value')?" },
        ],
        safety: ['never invent a resource name — outputs are per-unit; read the unit advert'],
    },
    'phone.pulse': {
        what: "Pulse a named phone output for 'length_ms' ms (1..4000) — the advert's reserved generic pulse.",
        needs: "a bound unit advertising 'phone'",
        ask: [
            { q: "Which configured output ('pin'), and for how long ('length_ms')?" },
        ],
        safety: ['never invent a resource name — outputs are per-unit; read the unit advert'],
    },
    'phone.sms_send': {
        what: "Send a text message (SMS) from the bound phone to a contact the operator configured on it. The phone rate-limits sends, so a mission loop cannot text without limit.",
        needs: "a bound unit advertising 'phone' with the sms_send action (the operator configures the contact allow-list on the phone)",
        ask: [
            { q: "Which contact receives the text ('contact' — a NAME from the phone's configured allow-list, never a number)?" },
            { q: "Exact text to send ('text') — ask the user, do not paraphrase?" },
        ],
        safety: [
            'never invent a contact name — contacts are per-unit configured; ask the user or read the unit advert',
            'a number is refused — contact is always the configured name',
        ],
    },
    'detect.detected': {
        what: "Module event: a perceiver reported a detection (geo-projected). Feeds the world model; declared with 'target' it becomes a confirmed target class.",
        needs: "a bound unit whose perceiver publishes detections (de_perceive / geo projector; no FC needed — a static unit may be the source)",
        ask: [
            { q: "Which target class should the event report ('target' — e.g. 'person')? It must come from the perceiver's advertised classes." },
            { q: "Which unit/camera produces the detection (role binding / 'from' on gates)?" },
            { q: "Confirmation policy — how many detections/sources confirm a target (op.confirm)?", def: 'single confirmed detection' },
        ],
        safety: [
            'never invent a class label — it must match the perceive advert of the bound unit',
            'payload fields (pos/conf/unc_m/…) come from the module — the plan declares types only',
        ],
    },
    'sdr.signal': {
        what: 'Module event: the SDR found a signal (position + rssi_dbm).',
        needs: "a bound unit advertising 'sdr' (de_sdr) running a scan",
        ask: [
            { q: 'Which signal/band triggers the plan — tie it to a sdr.scan step on the same unit?' },
        ],
    },
    'camera.captured': {
        what: 'Module event: a photo was captured (payload carries the file).',
        needs: "a bound unit advertising 'camera' (de_camera)",
        ask: [
            { q: 'Is the mission reacting to its own capture step or to an external capture?' },
        ],
    },
    'payload.released': {
        what: 'Module event: the payload was released.',
        needs: "a bound unit advertising 'payload'",
        ask: [
            { q: 'Is the mission reacting to its own release action or to an external release?' },
        ],
        safety: ['physical event — usually follows a payload.release the operator approved'],
    },
    'phone.battery_low': {
        what: 'Module event: the phone battery crossed the configured low threshold (payload v = charge %). Edge-only, with hysteresis.',
        needs: "a bound unit advertising 'phone' (andruav_phone)",
        ask: [
            { q: 'Which bound phone reports the battery edge (role binding / from on gates)?' },
        ],
    },
    'phone.overheat': {
        what: 'Module event: the phone crossed the configured overheat threshold (payload temp_c). Edge-only.',
        needs: "a bound unit advertising 'phone' (andruav_phone)",
        ask: [
            { q: 'Which bound phone reports the overheat edge?' },
        ],
    },
    'phone.net_lost': {
        what: 'Module event: the phone lost network connectivity. Edge-only.',
        needs: "a bound unit advertising 'phone' (andruav_phone)",
        ask: [
            { q: 'Which bound phone reports the net loss?' },
        ],
    },
    'phone.net_back': {
        what: 'Module event: the phone regained network connectivity — the net_lost recovery edge.',
        needs: "a bound unit advertising 'phone' (andruav_phone)",
        ask: [
            { q: 'Which bound phone reports the recovery?' },
        ],
    },
};

/**
 * AN-0129 — dynamic event surfaces no concrete stub id can name. A
 * `*.<verb>` fact pattern (PHASE1_EVENT_PATTERNS) resolves
 * `<ns>.<key>.<verb>` names whose key the unit configures — the sms
 * keyword lives in the phone's settings, not in the plan — so the
 * catalog documents the name SHAPE the author writes instead of a
 * fixed id. These entries render after the stub module events.
 */
const PATTERN_EVENT_ENTRIES: CatalogEntry[] = [
    {
        id: 'phone.sms_<kw>.received',
        kind: 'event',
        what: "Module event: an allow-listed contact texted 'ATT:<KW>:<pin>' to the bound phone and the configured keyword <kw> matched — e.g. keyword 'go' fires 'phone.sms_go.received' (payload contact, age_s). Declared sticky it stays latched, so a gate on it should carry max_age_s.",
        needs: "a bound unit advertising 'phone' with a 'sms_<kw>' resource — the keyword list is configured on the phone",
        ask: [
            { q: "Which sms keyword does the wait use ('sms_<kw>' — the keyword must be configured on the bound phone)?" },
            { q: "How old may the matching text be ('max_age_s' on the gate, seconds)?", def: '60' },
            { q: "What happens when no text arrives in time ('timeout' + 'on_timeout' on the gate step)?" },
        ],
        safety: [
            'never invent a keyword — sms_<kw> resources are per-unit configured; ask the user or read the unit advert',
            'a gate that waits on a text needs max_age_s (the fact latches) and a timeout',
        ],
    },
];

/** Fallback questions for a stub id without a curated entry. */
function fn_fallbackAsk(p_id: string): CatalogQuestion[] {
    const out: CatalogQuestion[] = [
        { q: `Which bound unit performs '${p_id}'?` },
    ];
    for (const p of PHASE1_ACTIONS[p_id]?.params ?? []) {
        out.push({ q: `Value for '${p}'?` });
    }
    return out;
}

/**
 * The capability entries: every action id the stub registry resolves
 * plus every stub module event — that is the completeness contract the
 * llmCatalog test asserts (no id missing).
 */
export function fn_catalogEntries(): CatalogEntry[] {
    const registry = fn_registryFromStub();
    const entries: CatalogEntry[] = [];
    for (const id of registry.actions()) {
        const guide = CAP_GUIDE[id];
        entries.push({
            id,
            kind: 'action',
            what: guide?.what ?? `Capability action '${id}' (undocumented — add a CAP_GUIDE entry).`,
            needs: guide?.needs ?? `a bound unit advertising the '${id.split('.')[0]}' namespace`,
            ask: guide?.ask ?? fn_fallbackAsk(id),
            safety: guide?.safety ?? [],
        });
    }
    for (const id of Object.keys(PHASE1_EVENTS).sort()) {
        const guide = CAP_GUIDE[id];
        entries.push({
            id,
            kind: 'event',
            what: guide?.what ?? `Module event '${id}' (undocumented — add a CAP_GUIDE entry).`,
            needs: guide?.needs ?? `a bound unit advertising the '${id.split('.')[0]}' namespace`,
            ask: guide?.ask ?? [{ q: `Which bound unit produces '${id}'?` }],
            safety: guide?.safety ?? [],
        });
    }
    entries.push(...PATTERN_EVENT_ENTRIES);
    return entries;
}

interface SchemaDef {
    [key: string]: unknown;
    required?: string[];
    description?: string;
}

/** "$defs" names carrying a `required` list, sorted — drift-proof. */
function fn_schemaRequired(): { name: string; required: string[] }[] {
    const root = (schema as SchemaDef).required;
    const out: { name: string; required: string[] }[] = root !== undefined
        ? [{ name: '(operation root)', required: [...root] }]
        : [];
    const defs = (schema as unknown as { $defs?: Record<string, SchemaDef> }).$defs ?? {};
    for (const name of Object.keys(defs).sort()) {
        const req = defs[name]?.required;
        if (req !== undefined && req.length > 0) {
            out.push({ name, required: req });
        }
    }
    return out;
}

/** The vehicleType enum plus a one-line authoring note per class. */
const VEHICLE_NOTES: Record<string, string> = {
    copter: 'multirotor/VTOL — takeoff, wp, loiter, land, rtl all valid; can hover at gates.',
    plane: 'fixed-wing — cannot hover: holds fly an orbit (radius), takeoff/land need runway planning.',
    rover: 'ground vehicle — no altitude; nav is wp/land-class only.',
    any: 'wildcard binding class — resolves to the bound unit at deploy.',
    static: 'no flight controller (mast, fixed camera, de_comm-only unit) — sensor missions only (do/gate/emit/branch/perceive/track; no nav/set).',
};

function fn_vehicleClasses(): { name: string; note: string }[] {
    const defs = (schema as unknown as { $defs?: Record<string, SchemaDef> }).$defs ?? {};
    const vt = defs['vehicleType'];
    const names = Array.isArray(vt?.enum) ? vt.enum as string[] : Object.keys(VEHICLE_NOTES);
    return names.map((n) => ({ name: n, note: VEHICLE_NOTES[n] ?? '' }));
}

/** One library-template row for the catalog. */
function fn_templateRows(): { t: DeTemplate; params: { name: string; p: TemplateParam }[] }[] {
    return fn_builtinTemplates().map(({ tpl }) => ({
        t: tpl,
        params: Object.keys(tpl.params ?? {}).sort()
            .map((name) => ({ name, p: (tpl.params as Record<string, TemplateParam>)[name] })),
    }));
}

/** Render one capability entry's markdown block. */
function fn_renderEntry(e: CatalogEntry): string {
    const lines: string[] = [`### ${e.id}`, ''];
    lines.push(`- **what:** ${e.what}`);
    lines.push(`- **needs:** ${e.needs}`);
    lines.push('- **ask:**');
    for (const a of e.ask) {
        lines.push(`  - ${a.q}${a.def !== undefined ? ` _(default: ${a.def})_` : ''}`);
    }
    if (e.safety.length > 0) {
        lines.push('- **safety:**');
        for (const s of e.safety) lines.push(`  - ${s}`);
    }
    lines.push('');
    return lines.join('\n');
}

/**
 * The full catalog markdown — deterministic for a fixed source tree.
 */
export function fn_renderCatalog(): string {
    const entries = fn_catalogEntries();
    const out: string[] = [
        '# DroneEngage mission building blocks — generated catalog',
        '',
        'Generated by `node scripts/llm_guide/catalog.js` from',
        '`src/js/core/mission/capabilities.stub.ts` (stub capability ids),',
        '`capRegistry.ts`, `operation.v2.schema.json` (de.operation/2),',
        '`library/*.template.json` (de.template/1 built-ins) and',
        '`vehicleClass.ts`. Do not edit by hand — regenerate.',
        '',
        'Each entry lists the questions an interviewing LLM must resolve',
        '(defaults in _italic_ are offered), which module/unit serves it,',
        'and its safety notes. Names use the exact ids the validator and',
        'compiler accept.',
        '',
        '## Capability actions (step `do` / `actions[].do` ids)',
        '',
    ];
    for (const e of entries.filter((x) => x.kind === 'action')) {
        out.push(fn_renderEntry(e));
    }
    out.push('## Capability events (module facts for `trigger`, gates and branches)', '');
    for (const e of entries.filter((x) => x.kind === 'event')) {
        out.push(fn_renderEntry(e));
    }
    out.push('## Library templates (de.template/1 built-ins)', '');
    for (const { t, params } of fn_templateRows()) {
        out.push(`### ${t.id} (${t.kind})`, '');
        out.push(`- **what:** ${t.title}${t.desc !== undefined ? ` — ${t.desc}` : ''}`);
        const needs: string[] = [];
        if (t.needs !== undefined && t.needs.length > 0) {
            needs.push(`capability namespaces: ${t.needs.join(', ')}`);
        }
        if (t.vehicle !== undefined) needs.push(`vehicle class: ${t.vehicle}`);
        if (t.role !== undefined) needs.push(`suggested role: '${t.role}'`);
        if (needs.length > 0) out.push(`- **needs:** ${needs.join('; ')}`);
        if (t.events !== undefined && Object.keys(t.events).length > 0) {
            out.push(`- **declares events:** ${Object.keys(t.events).sort().join(', ')}`);
        }
        if (params.length > 0) {
            out.push('- **ask:**');
            for (const { name, p } of params) {
                const label = p.label ?? `'${name}'`;
                const req = p.default === undefined ? ' (required)' : '';
                const def = p.default !== undefined ? ` _(default: ${JSON.stringify(p.default)})_` : '';
                const extra = [p.min !== undefined ? `min ${p.min}` : undefined,
                    p.max !== undefined ? `max ${p.max}` : undefined,
                    p.values !== undefined ? `one of ${JSON.stringify(p.values)}` : undefined]
                    .filter((x) => x !== undefined).join(', ');
                out.push(`  - ${label}${req}${def}${extra !== '' ? ` _(${extra})_` : ''}`);
            }
        } else {
            out.push('- **ask:** no parameters — insert as-is.');
        }
        out.push('');
    }
    out.push('## Vehicle classes (role.vehicle)', '');
    for (const v of fn_vehicleClasses()) {
        out.push(`- **${v.name}** — ${v.note}`);
    }
    out.push('');
    out.push('## Operation v2 required fields (de.operation/2)', '');
    out.push('| object | required keys |');
    out.push('|---|---|');
    for (const r of fn_schemaRequired()) {
        out.push(`| ${r.name} | ${r.required.map((x) => `\`${x}\``).join(', ')} |`);
    }
    out.push('');
    out.push('A step also needs exactly one kind key (`nav`, `set`, `gate`,',
        '`emit`, `branch`, `do`, `perceive` or `track`); a gate needs exactly',
        'one of `event`, `all_of`, `any_of`, `time_at`, `arrive_at`; a mission',
        'needs `steps` or `gen`. The validator enforces these one-of rules.',
        '');
    return out.join('\n');
}
