/**
 * MP-0311 (AIM-E1a) — the home_guard scenario fixture: the worked
 * example the LLM guide publishes, held honest by this test.
 * MP-0313 (AIM-E2a) — the search_rescue fixture: same structure, a
 * fixed-wing plane sweep + quad marker handover that exercises the
 * plane compile paths (survey expansion, LOITER_UNLIM end-hold).
 * MP-0314 (AIM-E2b) — the parcel_run fixture: a courier drone held at
 * a 'ready' gate — the compiled gate/branch rows pin timeout and
 * on_timeout semantics plus the reserved 'standby' target.
 *
 *   llm_guide/scenarios/home_guard/
 *     story.md        — the user's words
 *     transcript.md   — story → interview → artifacts → verify result
 *     operation.json  — the LLM-written de.operation/2 ('@name' refs,
 *                       declarations only — no coordinates)
 *     site.json       — the operator-drawn de.site/1 geometry
 *     summary.md      — the LLM's coordinate-free summary
 *     site_summary.json — fn_siteSummary output (what an LLM sees
 *                       instead of coordinates)
 *     verify_report.json — the verifier findings on the bound op
 *
 *   the site parses; every declared place binds with a matching kind;
 *   the bound op validates / resolves / compiles (both roles) /
 *   verifies with NO errors;
 *   every capability/event id used exists in capRegistry;
 *   the LLM-facing artifacts carry no coordinates.
 */

import { fn_parseSite, type Site } from '../places/siteFile';
import { fn_resolvePlaces } from '../places/resolve';
import { fn_placeBoundHash } from '../places/places';
import { fn_siteSummary } from '../places/siteSummary';
import { validateOperation } from '../validate';
import { compileOperation, type RoleBinding } from '../compile';
import { fn_registryFromStub } from '../capRegistry';
import {
    fn_verifyOperation, fn_ackKey,
    type Finding, type VerifyCtx,
} from '../verify/index';
import {
    SYS_EVENT_PAYLOADS, OP_EVENT_NAMES, MANUAL_TRIGGER,
    type Operation, type Place,
} from '../types';
import { PHASE1_EVENT_NAMES } from '../capabilities.stub';
import { GEN_PARAMS, GEN_NO_ROUTE } from '../geo/generators';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeUndefined(): void;
    toContain(needle: unknown): void;
    toBeGreaterThan(n: number): void;
    not: { toBe(expected: unknown): void; toBeNull(): void };
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');

function fn_scenarioDir(p_name: string): string {
    return PATH.join(__dirname, '..', 'llm_guide', 'scenarios', p_name);
}

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function fn_loadJson(p_dir: string, p_name: string): any {
    return JSON.parse(FS.readFileSync(PATH.join(p_dir, p_name), 'utf8'));
}

function fn_loadText(p_dir: string, p_name: string): string {
    return FS.readFileSync(PATH.join(p_dir, p_name), 'utf8');
}

const HG_DIR = fn_scenarioDir('home_guard');
const SAR_DIR = fn_scenarioDir('search_rescue');

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const OP: any = fn_loadJson(HG_DIR, 'operation.json');
const SITE_TEXT: string = fn_loadText(HG_DIR, 'site.json');
const REPORT = fn_loadJson(HG_DIR, 'verify_report.json');

const BINDINGS: RoleBinding[] = [
    { role: 'rover_scout', vehicle: 'rover' },
    { role: 'drone_guard', vehicle: 'copter' },
];

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const SAR_OP: any = fn_loadJson(SAR_DIR, 'operation.json');
const SAR_SITE_TEXT: string = fn_loadText(SAR_DIR, 'site.json');
const SAR_REPORT = fn_loadJson(SAR_DIR, 'verify_report.json');

const SAR_BINDINGS: RoleBinding[] = [
    { role: 'plane_search', vehicle: 'plane' },
    { role: 'copter_mark', vehicle: 'copter' },
];

const PR_DIR = fn_scenarioDir('parcel_run');
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const PR_OP: any = fn_loadJson(PR_DIR, 'operation.json');
const PR_SITE_TEXT: string = fn_loadText(PR_DIR, 'site.json');
const PR_REPORT = fn_loadJson(PR_DIR, 'verify_report.json');

const PR_BINDINGS: RoleBinding[] = [
    { role: 'courier', vehicle: 'copter' },
];

const SP_DIR = fn_scenarioDir('site_patrol');
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const SP_OP: any = fn_loadJson(SP_DIR, 'operation.json');
const SP_SITE_TEXT: string = fn_loadText(SP_DIR, 'site.json');
const SP_REPORT = fn_loadJson(SP_DIR, 'verify_report.json');
const SP_BOUND_REPORT = fn_loadJson(SP_DIR, 'verify_report_bound.json');

const SP_BINDINGS: RoleBinding[] = [
    { role: 'patrol_unit', vehicle: 'copter' },
];

const VERIFY_CTX: VerifyCtx = { dynamic: { anchors: 8 }, seed: 42 };

/**
 * Bind the site's geometry into the op's place declarations — the
 * same merge the AI-import dialog performs ({...decl, ...siteEntry}
 * plus the bound_hash stamp the moved-place check verifies).
 */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function fn_bindSite(p_op: any, p_site: Site): Operation {
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    const bound: any = JSON.parse(JSON.stringify(p_op));
    for (const name of Object.keys(bound.places ?? {})) {
        const entry = p_site.places[name] as Place | undefined;
        if (entry !== undefined) {
            bound.places[name] = { ...bound.places[name], ...entry };
        }
        bound.places[name].bound_hash = fn_placeBoundHash(bound.places[name]);
    }
    return bound as Operation;
}

/** Every event name referenced by the operation (triggers, gates,
 *  branches, emits, end.on) and every capability id it invokes. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function fn_collectIds(p_op: any): { events: Set<string>; actions: Set<string>; gens: Set<string> } {
    const events = new Set<string>();
    const actions = new Set<string>();
    const gens = new Set<string>();
    const trigName = (t: unknown): string | undefined =>
        typeof t === 'string' ? t
            : (t !== null && typeof t === 'object' && typeof (t as { event?: unknown }).event === 'string'
                ? (t as { event: string }).event : undefined);
    const termName = (t: unknown): string | undefined =>
        typeof t === 'string' ? t
            : (t !== null && typeof t === 'object' && typeof (t as { event?: unknown }).event === 'string'
                ? (t as { event: string }).event : undefined);
    const visitCond = (cond: unknown): void => {
        if (cond === null || typeof cond !== 'object') return;
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const c = cond as any;
        for (const list of [c.all_of, c.any_of]) {
            if (Array.isArray(list)) {
                for (const t of list) {
                    const n = termName(t);
                    if (n !== undefined) events.add(n);
                }
            }
        }
    };
    for (const missions of Object.values(p_op.missions ?? {})) {
        for (const m of Object.values(missions as Record<string, unknown>)) {
            /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
            const mission = m as any;
            const tn = trigName(mission.trigger);
            if (tn !== undefined && tn !== MANUAL_TRIGGER && tn !== 'op.start') events.add(tn);
            if (typeof mission.gen?.type === 'string') gens.add(mission.gen.type);
            for (const a of mission.each_point?.actions ?? []) {
                if (typeof a.do === 'string') actions.add(a.do);
            }
            for (const a of mission.on_exit ?? []) {
                if (typeof a.do === 'string') actions.add(a.do);
            }
            for (const s of mission.steps ?? []) {
                if (typeof s.do === 'string') actions.add(s.do);
                // nav/gate/branch step actions (on start|reached)
                for (const a of s.actions ?? []) {
                    if (typeof a.do === 'string') actions.add(a.do);
                }
                // a perceive step compiles to configure + restore
                if (s.perceive !== undefined) {
                    actions.add('perceive.configure');
                    actions.add('perceive.restore');
                }
                if (typeof s.emit === 'string') events.add(s.emit);
                if (s.gate !== undefined) {
                    if (typeof s.gate.event === 'string') events.add(s.gate.event);
                    visitCond(s.gate);
                }
                if (s.branch !== undefined && typeof s.branch.if_event === 'string') {
                    events.add(s.branch.if_event);
                }
            }
        }
    }
    const endOn = p_op.end?.on;
    for (const n of Array.isArray(endOn) ? endOn : endOn !== undefined ? [endOn] : []) {
        events.add(n);
    }
    for (const ph of p_op.phases ?? []) {
        if (typeof ph.enter_on === 'string') events.add(ph.enter_on);
    }
    return { events, actions, gens };
}

/** True when v looks like inline geometry ([lat,lng] points). */
function fn_isCoordArray(v: unknown): boolean {
    return Array.isArray(v) && v.length > 0 && v.every((p) =>
        Array.isArray(p) && p.length >= 2 && p.length <= 3
        && typeof p[0] === 'number' && p[0] >= -90 && p[0] <= 90
        && typeof p[1] === 'number' && p[1] >= -180 && p[1] <= 180);
}

describe('MP-0311 home_guard scenario', () => {

    it('the site file parses with no errors or warnings', () => {
        const res = fn_parseSite(SITE_TEXT);
        expect(res.errors).toEqual([]);
        expect(res.warnings).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('every declared place binds from the site with a matching kind', () => {
        const site = fn_parseSite(SITE_TEXT).site as Site;
        for (const [name, decl] of Object.entries(OP.places as Record<string, Place>)) {
            const entry = site.places[name];
            expect(entry !== undefined).toBeTruthy();
            expect(entry.type).toBe(decl.type);
        }
    });

    it('the LLM-written operation carries no coordinates', () => {
        // declarations are {type, hint?} only — geometry is the site's job
        for (const [name, decl] of Object.entries(OP.places as Record<string, Place>)) {
            const rec = decl as unknown as Record<string, unknown>;
            for (const k of ['pos', 'center', 'radius_m', 'points']) {
                expect({ name, key: k, value: rec[k] })
                    .toEqual({ name, key: k, value: undefined });
            }
        }
        // and nothing inline anywhere else in the doc
        const walk = (v: unknown, path: string): void => {
            if (Array.isArray(v)) {
                if (fn_isCoordArray(v)) {
                    throw new Error(`inline coordinates at ${path}`);
                }
                v.forEach((x, i) => walk(x, `${path}[${i}]`));
            } else if (v !== null && typeof v === 'object') {
                for (const [k, x] of Object.entries(v)) walk(x, path === '' ? k : `${path}.${k}`);
            }
        };
        walk(OP, '');
    });

    it('the bound operation validates with no errors', () => {
        const site = fn_parseSite(SITE_TEXT).site as Site;
        const v = validateOperation(fn_bindSite(OP, site));
        expect(v.errors).toEqual([]);
        expect(v.ok).toBe(true);
    });

    it('resolves every @name and strips the authoring machinery', () => {
        const site = fn_parseSite(SITE_TEXT).site as Site;
        const res = fn_resolvePlaces(fn_bindSite(OP, site));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
        const op = res.op as unknown as Record<string, unknown>;
        expect(op.places).toBeUndefined();
        expect(op.assumptions).toBeUndefined();
        expect(op.area).toEqual(site.places.yard.points);
    });

    it('compiles for both roles with no errors', () => {
        const site = fn_parseSite(SITE_TEXT).site as Site;
        const bound = fn_bindSite(OP, site);
        for (const b of BINDINGS) {
            const c = compileOperation(bound, b);
            expect(c.errors).toEqual([]);
            expect(c.ok).toBe(true);
            expect(c.package !== undefined).toBeTruthy();
        }
    });

    it('verifies with no errors — and the committed report is current', () => {
        const site = fn_parseSite(SITE_TEXT).site as Site;
        const findings = fn_verifyOperation(fn_bindSite(OP, site), VERIFY_CTX);
        expect(findings.filter((f: Finding) => f.sev === 'error')).toEqual([]);
        // the report the guide/transcript quotes — regenerate it when a
        // rule legitimately changes (see scripts in this test's header)
        const got = findings.map((f: Finding) => ({
            sev: f.sev, rule: f.rule, path: f.path, msg: f.msg, ack: fn_ackKey(f),
        }));
        expect(got).toEqual(REPORT.findings);
    });

    it('every capability/event id used exists in capRegistry', () => {
        const registry = fn_registryFromStub();
        const { events, actions, gens } = fn_collectIds(OP);
        const declared = new Set<string>(Object.keys(OP.events ?? {}));
        const knownEvents = new Set<string>([
            ...declared,
            ...Object.keys(SYS_EVENT_PAYLOADS),
            ...OP_EVENT_NAMES,
            ...PHASE1_EVENT_NAMES,
        ]);
        for (const a of actions) {
            expect(registry.action(a)).not.toBe(undefined);
        }
        for (const e of events) {
            expect({ event: e, known: knownEvents.has(e) }).toEqual({ event: e, known: true });
        }
        for (const g of gens) {
            expect(GEN_PARAMS[g] !== undefined && !GEN_NO_ROUTE.has(g)).toBeTruthy();
        }
        // role requires are real namespaces
        for (const [role, r] of Object.entries(OP.roles as Record<string, { requires?: string[] }>)) {
            for (const ns of r.requires ?? []) {
                expect({ role, ns, known: registry.namespaces().has(ns) })
                    .toEqual({ role, ns, known: true });
            }
        }
    });

    it('the LLM-facing summary files carry no coordinates', () => {
        const site = fn_parseSite(SITE_TEXT).site as Site;
        const summary = fn_siteSummary(site);
        // the committed site_summary.json is the real function output
        expect(fn_loadJson(HG_DIR, 'site_summary.json')).toEqual(summary);
        // no coordinate-bearing key or value anywhere in it ('points'
        // is a vertex COUNT in this format, not a coordinate list)
        const text = JSON.stringify(summary);
        for (const k of ['"pos"', '"center"', '"lat"', '"lng"', '149.16', '-35.36']) {
            expect(text.includes(k)).toBeFalsy();
        }
    });

    it('transcript.md records story, questions, answers and the verifier result', () => {
        const t: string = fn_loadText(HG_DIR, 'transcript.md');
        for (const needle of ['Story', 'Round 1', 'Round 5', 'operation.json',
            'site.json', '"de.operation/2"', 'Verifier result', 'alert.all_clear']) {
            expect(t.includes(needle)).toBeTruthy();
        }
    });
});

describe('MP-0313 search_rescue scenario', () => {

    it('the site file parses with no errors or warnings', () => {
        const res = fn_parseSite(SAR_SITE_TEXT);
        expect(res.errors).toEqual([]);
        expect(res.warnings).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('every declared place binds from the site with a matching kind', () => {
        const site = fn_parseSite(SAR_SITE_TEXT).site as Site;
        for (const [name, decl] of Object.entries(SAR_OP.places as Record<string, Place>)) {
            const entry = site.places[name];
            expect(entry !== undefined).toBeTruthy();
            expect(entry.type).toBe(decl.type);
        }
    });

    it('the LLM-written operation carries no coordinates', () => {
        for (const [name, decl] of Object.entries(SAR_OP.places as Record<string, Place>)) {
            const rec = decl as unknown as Record<string, unknown>;
            for (const k of ['pos', 'center', 'radius_m', 'points']) {
                expect({ name, key: k, value: rec[k] })
                    .toEqual({ name, key: k, value: undefined });
            }
        }
        const walk = (v: unknown, path: string): void => {
            if (Array.isArray(v)) {
                if (fn_isCoordArray(v)) {
                    throw new Error(`inline coordinates at ${path}`);
                }
                v.forEach((x, i) => walk(x, `${path}[${i}]`));
            } else if (v !== null && typeof v === 'object') {
                for (const [k, x] of Object.entries(v)) walk(x, path === '' ? k : `${path}.${k}`);
            }
        };
        walk(SAR_OP, '');
    });

    it('the bound operation validates with no errors', () => {
        const site = fn_parseSite(SAR_SITE_TEXT).site as Site;
        const v = validateOperation(fn_bindSite(SAR_OP, site));
        expect(v.errors).toEqual([]);
        expect(v.ok).toBe(true);
    });

    it('resolves every @name and strips the authoring machinery', () => {
        const site = fn_parseSite(SAR_SITE_TEXT).site as Site;
        const res = fn_resolvePlaces(fn_bindSite(SAR_OP, site));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
        const op = res.op as unknown as Record<string, unknown>;
        expect(op.places).toBeUndefined();
        expect(op.assumptions).toBeUndefined();
        expect(op.area).toEqual(site.places.ops_area.points);
    });

    it('compiles for both roles — the plane path expands the survey and loiter-holds', () => {
        const site = fn_parseSite(SAR_SITE_TEXT).site as Site;
        const bound = fn_bindSite(SAR_OP, site);
        for (const b of SAR_BINDINGS) {
            const c = compileOperation(bound, b);
            expect(c.errors).toEqual([]);
            expect(c.ok).toBe(true);
            expect(c.package !== undefined).toBeTruthy();
        }
        // the plane binding exercises the P4B-03 survey expansion plus
        // the plane end-hold (compile.ts: a hold needs a known position —
        // a plane with none is an error, not a warning)
        const plane = compileOperation(bound, SAR_BINDINGS[0]).package as {
            schema: string;
            fc_items: { c: number; mv: number[] }[];
        };
        expect(plane.fc_items.length).toBeGreaterThan(40);
        // MAV_CMD_NAV_LOITER_UNLIM (17) — the end-hold parked on the
        // last survey lane position (a plane cannot hover at a point)
        const loiter = plane.fc_items.filter((i) => i.c === 17);
        expect(loiter.length).toBeGreaterThan(0);
        expect(loiter[0].mv[5] !== 0 || loiter[0].mv[4] !== 0).toBeTruthy();
    });

    it('verifies with no errors — and the committed report is current', () => {
        const site = fn_parseSite(SAR_SITE_TEXT).site as Site;
        const findings = fn_verifyOperation(fn_bindSite(SAR_OP, site), VERIFY_CTX);
        expect(findings.filter((f: Finding) => f.sev === 'error')).toEqual([]);
        const got = findings.map((f: Finding) => ({
            sev: f.sev, rule: f.rule, path: f.path, msg: f.msg, ack: fn_ackKey(f),
        }));
        expect(got).toEqual(SAR_REPORT.findings);
    });

    it('every capability/event id used exists in capRegistry', () => {
        const registry = fn_registryFromStub();
        const { events, actions, gens } = fn_collectIds(SAR_OP);
        const declared = new Set<string>(Object.keys(SAR_OP.events ?? {}));
        const knownEvents = new Set<string>([
            ...declared,
            ...Object.keys(SYS_EVENT_PAYLOADS),
            ...OP_EVENT_NAMES,
            ...PHASE1_EVENT_NAMES,
        ]);
        for (const a of actions) {
            expect(registry.action(a)).not.toBe(undefined);
        }
        for (const e of events) {
            expect({ event: e, known: knownEvents.has(e) }).toEqual({ event: e, known: true });
        }
        for (const g of gens) {
            expect(GEN_PARAMS[g] !== undefined && !GEN_NO_ROUTE.has(g)).toBeTruthy();
        }
        for (const [role, r] of Object.entries(SAR_OP.roles as Record<string, { requires?: string[] }>)) {
            for (const ns of r.requires ?? []) {
                expect({ role, ns, known: registry.namespaces().has(ns) })
                    .toEqual({ role, ns, known: true });
            }
        }
    });

    it('the LLM-facing summary files carry no coordinates', () => {
        const site = fn_parseSite(SAR_SITE_TEXT).site as Site;
        const summary = fn_siteSummary(site);
        expect(fn_loadJson(SAR_DIR, 'site_summary.json')).toEqual(summary);
        const text = JSON.stringify(summary);
        for (const k of ['"pos"', '"center"', '"lat"', '"lng"', '148.89', '-35.44']) {
            expect(text.includes(k)).toBeFalsy();
        }
    });

    it('transcript.md records story, questions, answers and the verifier result', () => {
        const t: string = fn_loadText(SAR_DIR, 'transcript.md');
        for (const needle of ['Story', 'Round 1', 'Round 5', 'operation.json',
            'site.json', '"de.operation/2"', 'Verifier result', 'sar.stand_down']) {
            expect(t.includes(needle)).toBeTruthy();
        }
    });
});

describe('MP-0314 parcel_run scenario', () => {

    it('the site file parses with no errors or warnings', () => {
        const res = fn_parseSite(PR_SITE_TEXT);
        expect(res.errors).toEqual([]);
        expect(res.warnings).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('every declared place binds from the site with a matching kind', () => {
        const site = fn_parseSite(PR_SITE_TEXT).site as Site;
        for (const [name, decl] of Object.entries(PR_OP.places as Record<string, Place>)) {
            const entry = site.places[name];
            expect(entry !== undefined).toBeTruthy();
            expect(entry.type).toBe(decl.type);
        }
    });

    it('the LLM-written operation carries no coordinates', () => {
        for (const [name, decl] of Object.entries(PR_OP.places as Record<string, Place>)) {
            const rec = decl as unknown as Record<string, unknown>;
            for (const k of ['pos', 'center', 'radius_m', 'points']) {
                expect({ name, key: k, value: rec[k] })
                    .toEqual({ name, key: k, value: undefined });
            }
        }
        const walk = (v: unknown, path: string): void => {
            if (Array.isArray(v)) {
                if (fn_isCoordArray(v)) {
                    throw new Error(`inline coordinates at ${path}`);
                }
                v.forEach((x, i) => walk(x, `${path}[${i}]`));
            } else if (v !== null && typeof v === 'object') {
                for (const [k, x] of Object.entries(v)) walk(x, path === '' ? k : `${path}.${k}`);
            }
        };
        walk(PR_OP, '');
    });

    it('the bound operation validates with no errors', () => {
        const site = fn_parseSite(PR_SITE_TEXT).site as Site;
        const v = validateOperation(fn_bindSite(PR_OP, site));
        expect(v.errors).toEqual([]);
        expect(v.ok).toBe(true);
    });

    it('resolves every @name and strips the authoring machinery', () => {
        const site = fn_parseSite(PR_SITE_TEXT).site as Site;
        const res = fn_resolvePlaces(fn_bindSite(PR_OP, site));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
        const op = res.op as unknown as Record<string, unknown>;
        expect(op.places).toBeUndefined();
        expect(op.assumptions).toBeUndefined();
        expect(op.area).toEqual(site.places.service_area.points);
    });

    it('compiles clean — the hold gate is a timed hold + contingency, standby parks at end.hold', () => {
        const site = fn_parseSite(PR_SITE_TEXT).site as Site;
        const c = compileOperation(fn_bindSite(PR_OP, site), PR_BINDINGS[0]);
        expect(c.errors).toEqual([]);
        expect(c.ok).toBe(true);
        const pkg = c.package as unknown as {
            fc_items: { c: number; mv: number[] }[];
            manifest: Record<string, unknown>[];
        };
        // the 'window' gate: a gate.hold row carrying the authored
        // timeout policy, an LOITER_TIME (19) item holding it, and an
        // RTL (20) contingency — the on_timeout wire contract
        const hold = pkg.manifest.find((r) => r.kind === 'gate.hold' && r.step === 'window') as Record<string, unknown>;
        expect(hold.event).toBe('deliver.window');
        expect(hold.timeout).toBe(300);
        expect(hold.on_timeout).toBe('rtl');
        expect(pkg.fc_items[(hold.seq as number) - 1].c).toBe(19);
        expect(pkg.fc_items[(hold.seq as number) - 1].mv[0]).toBe(300);
        const cont = pkg.manifest.find((r) => r.kind === 'gate.contingency' && r.step === 'window') as Record<string, unknown>;
        expect(pkg.fc_items[(cont.seq as number) - 1].c).toBe(20);
        // 'release' anchors the gate exit at the next NAV item — the
        // approval-gated drop loiter
        expect(hold.release).toBe((cont.seq as number) + 1);
        // the 'next' branch: then_seq jumps into pickup; the reserved
        // 'standby' target resolves to the deliver mission's end.hold
        const br = pkg.manifest.find((r) => r.kind === 'branch.hold' && r.step === 'next') as Record<string, unknown>;
        expect(br.else).toBe('standby');
        expect(br.then).toBe('pickup');
        const endHold = pkg.manifest.find((r) => r.kind === 'end.hold' && r.mission === 'deliver') as Record<string, unknown>;
        expect(br.else_seq).toBe(endHold.seq);
        const pickupFirst = pkg.manifest.find((r) => r.mission === 'pickup' && r.seq !== undefined) as Record<string, unknown>;
        expect(br.then_seq).toBe(pickupFirst.seq);
    });

    it('verifies with no errors — and the committed report is current', () => {
        const site = fn_parseSite(PR_SITE_TEXT).site as Site;
        const findings = fn_verifyOperation(fn_bindSite(PR_OP, site), VERIFY_CTX);
        expect(findings.filter((f: Finding) => f.sev === 'error')).toEqual([]);
        const got = findings.map((f: Finding) => ({
            sev: f.sev, rule: f.rule, path: f.path, msg: f.msg, ack: fn_ackKey(f),
        }));
        expect(got).toEqual(PR_REPORT.findings);
    });

    it('every capability/event id used exists in capRegistry', () => {
        const registry = fn_registryFromStub();
        const { events, actions, gens } = fn_collectIds(PR_OP);
        const declared = new Set<string>(Object.keys(PR_OP.events ?? {}));
        const knownEvents = new Set<string>([
            ...declared,
            ...Object.keys(SYS_EVENT_PAYLOADS),
            ...OP_EVENT_NAMES,
            ...PHASE1_EVENT_NAMES,
        ]);
        for (const a of actions) {
            expect(registry.action(a)).not.toBe(undefined);
        }
        for (const e of events) {
            expect({ event: e, known: knownEvents.has(e) }).toEqual({ event: e, known: true });
        }
        for (const g of gens) {
            expect(GEN_PARAMS[g] !== undefined && !GEN_NO_ROUTE.has(g)).toBeTruthy();
        }
        for (const [role, r] of Object.entries(PR_OP.roles as Record<string, { requires?: string[] }>)) {
            for (const ns of r.requires ?? []) {
                expect({ role, ns, known: registry.namespaces().has(ns) })
                    .toEqual({ role, ns, known: true });
            }
        }
    });

    it('the LLM-facing summary files carry no coordinates', () => {
        const site = fn_parseSite(PR_SITE_TEXT).site as Site;
        const summary = fn_siteSummary(site);
        expect(fn_loadJson(PR_DIR, 'site_summary.json')).toEqual(summary);
        const text = JSON.stringify(summary);
        for (const k of ['"pos"', '"center"', '"lat"', '"lng"', '149.12', '-35.28']) {
            expect(text.includes(k)).toBeFalsy();
        }
    });

    it('transcript.md records story, questions, answers and the verifier result', () => {
        const t: string = fn_loadText(PR_DIR, 'transcript.md');
        for (const needle of ['Story', 'Round 1', 'Round 5', 'operation.json',
            'site.json', '"de.operation/2"', 'Verifier result', 'deliver.abort']) {
            expect(t.includes(needle)).toBeTruthy();
        }
    });
});

describe('MP-0315 site_patrol scenario', () => {

    it('the site file parses with no errors or warnings', () => {
        const res = fn_parseSite(SP_SITE_TEXT);
        expect(res.errors).toEqual([]);
        expect(res.warnings).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it('every declared place binds from the site with a matching kind', () => {
        const site = fn_parseSite(SP_SITE_TEXT).site as Site;
        for (const [name, decl] of Object.entries(SP_OP.places as Record<string, Place>)) {
            const entry = site.places[name];
            expect(entry !== undefined).toBeTruthy();
            expect(entry.type).toBe(decl.type);
        }
    });

    it('the LLM-written operation carries no coordinates', () => {
        for (const [name, decl] of Object.entries(SP_OP.places as Record<string, Place>)) {
            const rec = decl as unknown as Record<string, unknown>;
            for (const k of ['pos', 'center', 'radius_m', 'points']) {
                expect({ name, key: k, value: rec[k] })
                    .toEqual({ name, key: k, value: undefined });
            }
        }
        const walk = (v: unknown, path: string): void => {
            if (Array.isArray(v)) {
                if (fn_isCoordArray(v)) {
                    throw new Error(`inline coordinates at ${path}`);
                }
                v.forEach((x, i) => walk(x, `${path}[${i}]`));
            } else if (v !== null && typeof v === 'object') {
                for (const [k, x] of Object.entries(v)) walk(x, path === '' ? k : `${path}.${k}`);
            }
        };
        walk(SP_OP, '');
    });

    it('the bound operation validates with no errors', () => {
        const site = fn_parseSite(SP_SITE_TEXT).site as Site;
        const v = validateOperation(fn_bindSite(SP_OP, site));
        expect(v.errors).toEqual([]);
        expect(v.ok).toBe(true);
    });

    it('resolves every @name and strips the authoring machinery', () => {
        const site = fn_parseSite(SP_SITE_TEXT).site as Site;
        const res = fn_resolvePlaces(fn_bindSite(SP_OP, site));
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
        const op = res.op as unknown as Record<string, unknown>;
        expect(op.places).toBeUndefined();
        expect(op.assumptions).toBeUndefined();
        expect(op.area).toEqual(site.places.patrol_area.points);
    });

    it('compiles clean — the template ships in the package and fleet.roles keeps the count range', () => {
        const site = fn_parseSite(SP_SITE_TEXT).site as Site;
        const c = compileOperation(fn_bindSite(SP_OP, site), SP_BINDINGS[0]);
        expect(c.errors).toEqual([]);
        expect(c.warnings).toEqual([]);
        expect(c.ok).toBe(true);
        const pkg = c.package as unknown as {
            schema: string;
            templates: Record<string, unknown>;
            launch?: Record<string, unknown>;
            fleet?: { roles: Record<string, { count: unknown }>; alt_layers?: unknown };
        };
        expect(pkg.schema).toBe('de.package/2.3');
        // role count {min, max} — the deploy binding accepts 2..4 units
        // of patrol_unit and the package carries the range verbatim
        expect(SP_OP.roles.patrol_unit.count).toEqual({ min: 2, max: 4 });
        expect(pkg.fleet !== undefined).toBeTruthy();
        expect(pkg.fleet?.roles.patrol_unit.count).toEqual({ min: 2, max: 4 });
        // the allocated template ships as a recipe, not fc_items
        expect(pkg.templates.sector_sweep !== undefined).toBeTruthy();
        // the launch envelope compiled with the resolved op.area
        expect(pkg.launch !== undefined).toBeTruthy();
    });

    it('verifies clean on the resolved op — the committed report is current', () => {
        const site = fn_parseSite(SP_SITE_TEXT).site as Site;
        const resolved = fn_resolvePlaces(fn_bindSite(SP_OP, site)).op as Operation;
        const findings = fn_verifyOperation(resolved, VERIFY_CTX);
        expect(findings.filter((f: Finding) => f.sev === 'error')).toEqual([]);
        const got = findings.map((f: Finding) => ({
            sev: f.sev, rule: f.rule, path: f.path, msg: f.msg, ack: fn_ackKey(f),
        }));
        expect(got).toEqual(SP_REPORT.findings);
    });

    it('the bound-doc report is pinned — 0 errors, dynamic checks run on bound geometry', () => {
        // DE-0005 — the live editor verifies the bound document, so the
        // dynamic sampler resolves '@name' op.area/allocate geometry
        // out of op.places. The pinned report proves sampling ran over
        // the real polygon: the DYN-006 endurance warning only fires
        // once anchors and regions resolve.
        const site = fn_parseSite(SP_SITE_TEXT).site as Site;
        const findings = fn_verifyOperation(fn_bindSite(SP_OP, site), VERIFY_CTX);
        expect(findings.filter((f: Finding) => f.sev === 'error')).toEqual([]);
        const got = findings.map((f: Finding) => ({
            sev: f.sev, rule: f.rule, path: f.path, msg: f.msg, ack: fn_ackKey(f),
        }));
        expect(got).toEqual(SP_BOUND_REPORT.findings);
        const warnRules = findings.filter((f: Finding) => f.sev === 'warning').map((f: Finding) => f.rule);
        expect(warnRules).toContain('DYN-006');
    });

    it("'@name' allocate region/clip resolve against bound place geometry", () => {
        // DE-0005 — allocate fields may name a bound polygon directly;
        // unbound or unknown refs still error clearly instead of
        // silently sampling at the origin.
        const site = fn_parseSite(SP_SITE_TEXT).site as Site;
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const bound: any = JSON.parse(JSON.stringify(fn_bindSite(SP_OP, site)));
        const alloc = bound.missions.patrol_unit.sector_sweep.allocate;
        alloc.region = '@patrol_area';
        alloc.clip = '@patrol_area';
        const errs = fn_verifyOperation(bound, VERIFY_CTX)
            .filter((f: Finding) => f.sev === 'error' && f.rule.startsWith('DYN-'));
        expect(errs).toEqual([]);

        // an undeclared name is a validation error upstream
        alloc.region = '@nowhere';
        expect(validateOperation(bound).errors.length).toBeGreaterThan(0);

        // a declared-but-unbound place reaches the sampler (op.area is
        // inline here so validation stays green) and errors clearly
        // instead of silently anchoring at the origin
        bound.area = site.places.patrol_area.points;
        bound.places.patrol_area = { type: 'polygon' };
        alloc.region = '@patrol_area';
        alloc.clip = '@patrol_area';
        const unbound = fn_verifyOperation(bound, VERIFY_CTX)
            .filter((f: Finding) => f.sev === 'error');
        expect(unbound.length).toBeGreaterThan(0);
        expect(unbound.some((f: Finding) => f.msg.includes('patrol_area'))).toBeTruthy();
    });

    it('every capability/event id used exists in capRegistry', () => {
        const registry = fn_registryFromStub();
        const { events, actions, gens } = fn_collectIds(SP_OP);
        const declared = new Set<string>(Object.keys(SP_OP.events ?? {}));
        const knownEvents = new Set<string>([
            ...declared,
            ...Object.keys(SYS_EVENT_PAYLOADS),
            ...OP_EVENT_NAMES,
            ...PHASE1_EVENT_NAMES,
        ]);
        for (const a of actions) {
            expect(registry.action(a)).not.toBe(undefined);
        }
        for (const e of events) {
            expect({ event: e, known: knownEvents.has(e) }).toEqual({ event: e, known: true });
        }
        for (const g of gens) {
            expect(GEN_PARAMS[g] !== undefined && !GEN_NO_ROUTE.has(g)).toBeTruthy();
        }
        for (const [role, r] of Object.entries(SP_OP.roles as Record<string, { requires?: string[] }>)) {
            for (const ns of r.requires ?? []) {
                expect({ role, ns, known: registry.namespaces().has(ns) })
                    .toEqual({ role, ns, known: true });
            }
        }
    });

    it('the LLM-facing summary files carry no coordinates', () => {
        const site = fn_parseSite(SP_SITE_TEXT).site as Site;
        const summary = fn_siteSummary(site);
        expect(fn_loadJson(SP_DIR, 'site_summary.json')).toEqual(summary);
        const text = JSON.stringify(summary);
        for (const k of ['"pos"', '"center"', '"lat"', '"lng"', '149.08', '-35.39']) {
            expect(text.includes(k)).toBeFalsy();
        }
    });

    it('transcript.md records story, questions, answers and the verifier result', () => {
        const t: string = fn_loadText(SP_DIR, 'transcript.md');
        for (const needle of ['Story', 'Round 1', 'Round 5', 'operation.json',
            'site.json', '"de.operation/2"', 'Verifier result', 'patrol.stand_down']) {
            expect(t.includes(needle)).toBeTruthy();
        }
    });
});
