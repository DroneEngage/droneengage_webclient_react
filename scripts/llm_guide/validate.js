#!/usr/bin/env node
/**
 * MP-0254 (AIM-F2) — POST /how_to_build_a_mission/validate backend.
 *
 * Runs the same validate + verify pipeline the editor and the deploy
 * gate run, under plain Node (the AIM-F1 spike: the mission core is
 * pure TS with no DOM/network/clock deps — require('tsx/cjs') is
 * enough, no build step, no storage).
 *
 *   fn_validateBody({operation, site?}) -> {status, payload}
 *
 * With a site the binding mirrors the AI-import merge: every declared
 * place gets {...declaration, ...siteEntry, bound_hash} so @name refs
 * and the moved-place check see bound geometry; the bound op is then
 * verified at the deploy grid (dynamic anchors 20, seed 42 — the same
 * ctx the committed scenario reports pin).
 */
'use strict';

require('tsx/cjs');
const path = require('path');

const MISSION = path.join(__dirname, '..', '..', 'src', 'js', 'core', 'mission');
const { validateOperation } = require(path.join(MISSION, 'validate.ts'));
const {
    fn_verifyOperation, fn_ackKey, fn_registeredRules,
} = require(path.join(MISSION, 'verify', 'index.ts'));
const { fn_parseSite } = require(path.join(MISSION, 'places', 'siteFile.ts'));
const { fn_placeBoundHash } = require(path.join(MISSION, 'places', 'places.ts'));

const VERIFY_CTX = { dynamic: { anchors: 20 }, seed: 42 };

/** rule id -> its one-line 'what it checks' — the how-to-fix column. */
const RULE_TITLES = new Map(fn_registeredRules().map((r) => [r.id, r.title]));

function fn_isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** the AI-import merge: declaration + site geometry, restamped. */
function fn_bindSite(p_op, p_site) {
    const bound = JSON.parse(JSON.stringify(p_op));
    for (const name of Object.keys(bound.places ?? {})) {
        const entry = p_site.places[name];
        if (entry !== undefined) {
            bound.places[name] = { ...bound.places[name], ...entry };
        }
        bound.places[name].bound_hash = fn_placeBoundHash(bound.places[name]);
    }
    return bound;
}

function fn_findingJson(f) {
    const out = {
        rule: f.rule,
        sev: f.sev,
        path: f.path,
        msg: f.msg,
        ack: fn_ackKey(f),
        fix: RULE_TITLES.get(f.rule) ?? null,
    };
    if (f.where !== undefined) out.where = f.where;
    if (f.assumptions !== undefined) out.assumptions = f.assumptions;
    return out;
}

function fn_validateBody(p_body) {
    if (!fn_isObj(p_body) || !fn_isObj(p_body.operation)) {
        return {
            status: 400,
            payload: { ok: false, error: 'body must be {operation: {...}, site?: {...}}' },
        };
    }
    const op = p_body.operation;
    const validation = validateOperation(op);

    let doc = op;
    let siteInfo;
    if (p_body.site !== undefined) {
        const parsed = fn_parseSite(p_body.site);
        siteInfo = { errors: parsed.errors, warnings: parsed.warnings };
        if (parsed.ok && parsed.site !== undefined) {
            doc = fn_bindSite(op, parsed.site);
        }
    }

    const findings = fn_verifyOperation(doc, VERIFY_CTX);
    const counts = { error: 0, warning: 0, info: 0 };
    for (const f of findings) counts[f.sev] = (counts[f.sev] ?? 0) + 1;

    const siteErrors = siteInfo?.errors.length ?? 0;
    const siteWarnings = siteInfo?.warnings.length ?? 0;
    const payload = {
        ok: counts.error === 0 && validation.errors.length === 0 && siteErrors === 0,
        errors: counts.error + validation.errors.length + siteErrors,
        warnings: counts.warning + validation.warnings.length + siteWarnings,
        info: counts.info,
        validation,
        findings: findings.map(fn_findingJson),
    };
    if (siteInfo !== undefined) payload.site = siteInfo;
    return { status: 200, payload };
}

module.exports = { fn_validateBody };
