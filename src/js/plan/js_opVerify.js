/**
 * TASK-P5-01 — js_opVerify: the impure verifier store.
 *
 * Runs the pure core (core/mission/verify/index) against the loaded
 * operation on every EE_operationUpdated — debounced 300 ms (V5) — and
 * keeps two things the pure core must not own:
 *   - the latest findings (rendered by the workspace findings panel)
 *   - the operator's warning acknowledgements (V3): the ack keys that
 *     ride the 1085 upload as `ack:[...]` and the P4A-09 archive as
 *     meta.ack. An ack survives only while its finding still exists —
 *     an edit that clears the warning clears its ack; an edit that
 *     moves the warning to another path makes the old key stale.
 *
 * Re-broadcasts EE_opVerifyUpdated after each run. The findings panel
 * renders it; the upload gate (Op:Upload) and the P4A-09 deploy dialog
 * read fn_gate().
 */
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_operation } from './js_operation.js';
import * as js_session from '../state/session.js';
import { js_opStore } from '../core/mission/workspace/opStore';
import {
    fn_verifyOperation, fn_ackKey,
    fn_dynSig as fn_dynSigPure, fn_dynRunFromWorker, fn_dynRunFailed,
    fn_mergeDynamic, fn_packageFindings,
    fn_deployVerdict as fn_deployVerdictPure,
    VER_DYN_PENDING_RULE, DEPLOY_ANCHORS,
} from '../core/mission/verify/index';
import { fn_classFromAndruav, fn_isStaticUnit } from '../core/mission/vehicleClass';
import { fn_fleetAirframe } from '../core/mission/fleet/fleet';
import { fn_savedFleet } from './js_templates.js';

// TASK-VG-03 — the pending-template gate rule id moved to verify/gate.ts;
// the re-export keeps the js_opVerify import path working
export { VER_DYN_PENDING_RULE };

const C_DEBOUNCE_MS = 300;

class ClssOpVerify {
    constructor() {
        /** latest findings of fn_verifyOperation ([]) */
        this.m_findings = [];
        /** ack keys (fn_ackKey) of warnings the operator ticked */
        this.m_ack = new Set();
        /** signature of the last broadcast — identical results don't re-dispatch */
        this.m_sig = null;
        this.m_timer = null;
        /**
         * TASK-P5-06 — the "Check templates" worker run state. The DYN
         * rules stay off the debounced path (V5): fn_checkTemplates runs
         * the sample grid in a Web Worker on explicit operator request
         * (live-editor set: 8 uniform anchors) and merges the DYN rows
         * over the current findings. Every re-verify re-applies them
         * while the op + binding are unchanged; an edit makes them
         * stale and the VER-002 gate error asks for a new run.
         */
        this.m_dynRunning = false;
        /**
         * last finished/failed worker run: the verify/gate.ts DynRun
         * ({sig, anchors, findings, failed?}) or null — anchors is the
         * sample count it ran with, so an 8-anchor editor run never
         * counts as deploy grade (VG-03, OD-7)
         */
        this.m_dyn = null;
        /**
         * VG-03 — the deploy merge of the same live findings: m_findings
         * plus the VER-002 row a sub-20-anchor / running / failed /
         * missing run produces. fn_gate() and fn_deployVerdict() read
         * THIS list; the editor renders m_findings.
         */
        this.m_deployFindings = [];
        /**
         * MP-0507 — the deploy-time wind condition (VerifyCtx.wind):
         * { speed_mps, from_deg? } or null = still air. Set by the
         * Deploy wizard's Verify step; fn_buildCtx carries it into
         * every verify (it is JSON-able — safe across the Worker
         * boundary) and it never touches the operation or its hash.
         */
        this.m_wind = null;
        js_eventEmitter.fn_subscribe(js_event.EE_operationUpdated, this,
            () => this.fn_schedule());
    }

    /**
     * V5 — re-verify on every operation change, debounced 300 ms so a
     * burst of edits verifies once.
     */
    fn_schedule() {
        if (this.m_timer !== null) clearTimeout(this.m_timer);
        this.m_timer = setTimeout(() => {
            this.m_timer = null;
            this.fn_verifyNow();
        }, C_DEBOUNCE_MS);
    }

    /**
     * The VerifyCtx the workspace can offer (P6-05): the role->unit
     * binding from the op store's `deploy` slice — the ONE binding the
     * Flow chips and the Deploy wizard share — each bound unit's
     * capability registry and vehicle class, its reported home and
     * battery level, its saved-fleet airframe profile (MP-0506), and
     * the op's own fences. Empty maps are left
     * undefined so a rule that needs them reports "not checked" instead
     * of guessing. p_binding (optional) overrides the store binding.
     */
    fn_buildCtx(p_binding) {
        const ctx = {};
        const binding = (p_binding !== null && p_binding !== undefined)
            ? p_binding
            : this.fn_tabBinding();
        if (Object.keys(binding).length > 0) ctx.binding = binding;
        if (ctx.binding !== undefined) {
            const registries = {};
            const fleet = {};
            const airframes = {};
            const list = js_session.fn_getAndruavUnitList();
            // MP-0506 — the saved de.fleet/1 doc carries each unit's own
            // endurance profile; a bound party matches by party id, then
            // by unit name (fn_fleetAirframe). An unusable profile
            // (non-finite endurance_s/reserve_pct) counts as absent.
            const c_fleetDoc = fn_savedFleet();
            for (const parties of Object.values(ctx.binding)) {
                for (const party of parties) {
                    const unit = list?.fn_getUnit(party);
                    const c_af = fn_fleetAirframe(c_fleetDoc, party,
                        (typeof unit?.m_unitName === 'string' && unit.m_unitName !== '')
                            ? unit.m_unitName : undefined);
                    if (c_af !== undefined) airframes[party] = c_af;
                    if (unit === null || unit === undefined) continue;
                    if (unit.m_Capabilities !== null && unit.m_Capabilities !== undefined) {
                        // the serialized 1089 view, NOT a live registry:
                        // ctx crosses the Worker boundary (structured
                        // clone — functions do not survive) and the
                        // verifier rebuilds it via fn_asRegistry
                        registries[party] = unit.m_Capabilities;
                    }
                    const cls = fn_isStaticUnit(unit) ? 'static'
                        : fn_classFromAndruav(unit.m_VehicleType).vehicle;
                    if (cls !== undefined && cls !== null) {
                        // P6-05 — homes + battery: the geometry/endurance
                        // rules (P5-04/P5-05) read them from fleet facts;
                        // cls is the required key — no class, no entry
                        const facts = { cls };
                        const c_home = unit.m_Geo_Tags?.p_HomePoint;
                        if (c_home !== null && c_home !== undefined && c_home.m_isValid === true
                            && typeof c_home.lat === 'number' && typeof c_home.lng === 'number') {
                            facts.home = (typeof c_home.alt === 'number')
                                ? [c_home.lat, c_home.lng, c_home.alt]
                                : [c_home.lat, c_home.lng];
                        }
                        const c_bat = unit.m_Power?._FCB?.p_Battery;
                        if (c_bat?.p_hasPowerInfo === true
                            && typeof c_bat.FCB_BatteryRemaining === 'number') {
                            facts.battery_pct = c_bat.FCB_BatteryRemaining;
                        }
                        fleet[party] = facts;
                    }
                }
            }
            if (Object.keys(registries).length > 0) ctx.registries = registries;
            if (Object.keys(fleet).length > 0) ctx.fleet = fleet;
            if (Object.keys(airframes).length > 0) ctx.airframes = airframes;
        }
        const op = js_operation.m_operation;
        if (op !== null && Array.isArray(op.fences) && op.fences.length > 0) {
            ctx.fences = op.fences;
        }
        if (this.m_wind !== null) ctx.wind = this.m_wind;
        return ctx;
    }

    /**
     * MP-0507 — set (or clear, p_wind null) the wind condition the
     * endurance estimates fly in. Sanitize here so ctx stays
     * JSON-able: speed_mps must be a positive finite number, from_deg
     * a finite number wrapped to [0,360) — anything else drops out.
     */
    fn_setWind(p_wind) {
        if (p_wind === null || p_wind === undefined) {
            this.m_wind = null;
            return;
        }
        const c_speed = Number(p_wind.speed_mps);
        if (!Number.isFinite(c_speed) || c_speed <= 0) {
            this.m_wind = null;
            return;
        }
        const c_wind = { speed_mps: c_speed };
        const c_dir = Number(p_wind.from_deg);
        if (Number.isFinite(c_dir)) c_wind.from_deg = ((c_dir % 360) + 360) % 360;
        this.m_wind = c_wind;
    }

    /** role -> [party] — the opStore deploy binding (P6-05 single source). */
    fn_tabBinding() {
        const c_binding = js_opStore.fn_getSnapshot().deploy.binding;
        return (c_binding !== null && typeof c_binding === 'object') ? c_binding : {};
    }

    /**
     * Re-run the verifier now (the debounce calls this; the deploy gate
     * calls it before a PREPARE/upload so the gate verdict is current).
     * p_binding overrides the tab binding (deploy dialog's draft).
     * Returns the findings.
     */
    fn_verifyNow(p_binding) {
        const op = js_operation.m_operation;
        if (op === null) {
            this.m_findings = [];
            this.m_deployFindings = [];
        } else {
            const ctx = this.fn_buildCtx(p_binding);
            const live = fn_verifyOperation(op, ctx);
            const sig = this.fn_dynSig(op, ctx);
            // VG-03 — one op pass, two merges: the editor sees any
            // completed run's rows (minAnchors 1); the deploy gate
            // demands the full DEPLOY_ANCHORS run and adds the VER-002
            // anchor error when a lighter run is all that exists
            this.m_findings = fn_mergeDynamic(live, op, sig, this.m_dyn,
                { running: this.m_dynRunning, minAnchors: 1 });
            this.m_deployFindings = fn_mergeDynamic(live, op, sig, this.m_dyn,
                { running: this.m_dynRunning, minAnchors: DEPLOY_ANCHORS });
        }
        // acks live only while their finding does — but a running
        // template pass hides the DYN rows without disproving them
        // (fn_mergeDynamic shows only VER-002 then), so pruning waits
        // for the completed run: finish() re-verifies and prunes with
        // the real finding set
        if (this.m_dynRunning !== true) {
            const live = new Set(this.m_findings
                .filter((f) => f.sev === 'warning')
                .map((f) => fn_ackKey(f)));
            this.m_ack = new Set([...this.m_ack].filter((k) => live.has(k)));
        }
        // only broadcast a real change — render paths may call
        // fn_verifyNow (deploy dialog re-verifies per binding refresh)
        const c_sig = JSON.stringify(this.m_findings) + '|' + [...this.m_ack].sort().join(',');
        if (c_sig !== this.m_sig) {
            this.m_sig = c_sig;
            js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
        }
        return this.m_findings;
    }

    /**
     * TASK-P5-06 / P6-05 — run the dynamic template checks in a Web
     * Worker. ctx.dynamic is what turns the DYN rules on
     * (needs:['dynamic']); the live editor uses the small sample set
     * (8 uniform anchors), the deploy wizard's verify step runs the
     * full set (20 — the same count scripts/verify-op.js uses at CI).
     * p_opts.binding makes the worker see the wizard's binding;
     * p_opts.anchors overrides the sample count.
     * Returns false when a run is in flight, there is no op, or the
     * platform has no Worker.
     */
    fn_checkTemplates(p_opts) {
        const op = js_operation.m_operation;
        if (op === null || this.m_dynRunning === true) return false;
        if (typeof Worker !== 'function') return false;
        let worker = null;
        try {
            // lazy require: webpack needs the literal
            // `new Worker(new URL(…, import.meta.url))` shape to emit
            // the chunk; jest (CJS) must never parse `import.meta`, so
            // the constructor lives in its own module
            worker = require('./js_dynCheckWorker.js')();
        } catch (e) {
            return false;
        }
        const ctx = this.fn_buildCtx(p_opts?.binding);
        const c_anchors = (Number.isInteger(p_opts?.anchors) && p_opts.anchors > 0)
            ? p_opts.anchors : 8;
        ctx.dynamic = { anchors: c_anchors };
        const sig = this.fn_dynSig(op, ctx);
        const binding = p_opts?.binding;
        this.m_dynRunning = true;
        this.fn_verifyNow(binding);
        js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
        const finish = () => {
            this.m_dynRunning = false;
            try { worker.terminate(); } catch (e) { /* gone */ }
            this.fn_verifyNow(binding);
            js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
        };
        worker.onmessage = (e) => {
            const msg = e.data;
            if (msg === null || typeof msg !== 'object') return;
            if (msg.type === 'done') {
                this.fn_storeDynamic(sig, c_anchors, msg.findings ?? []);
                finish();
            } else if (msg.type === 'error') {
                // VG-03 R3 — a failed run is stored as failed: the gate
                // says "template checks failed", not "have not run"
                this.m_dyn = fn_dynRunFailed(sig, c_anchors,
                    (typeof msg.error === 'string' && msg.error !== '')
                        ? msg.error : 'worker error');
                finish();
            }
        };
        worker.onerror = (e) => {
            this.m_dyn = fn_dynRunFailed(sig, c_anchors, e?.message ?? 'worker error');
            finish();
        };
        try {
            worker.postMessage({ op, ctx });
        } catch (err) {
            // a structured-clone failure (non-serializable ctx member)
            // must not leave m_dynRunning stuck — record the failed run
            // and release the flag like a worker error would
            this.m_dyn = fn_dynRunFailed(sig, c_anchors,
                err instanceof Error ? err.message : String(err));
            finish();
        }
        return true;
    }

    /**
     * The identity a dynamic run is valid for: the op content plus the
     * binding it sampled with (homes/battery are deliberately left out —
     * they move live and would invalidate every run). Thin wrapper over
     * verify/gate.ts fn_dynSig — kept for the existing call/test shape.
     */
    fn_dynSig(p_op, p_ctx) {
        return fn_dynSigPure(p_op, p_ctx?.binding);
    }

    /**
     * Keep a finished worker run (VG-03): the DYN-* rows AND the VER-001
     * crashes attributed to a DYN rule, with the anchor count it sampled
     * under — only when the op and the binding are still the ones it
     * sampled; an edit made while it ran leaves the gate pending
     * (VER-002) instead of trusting stale rows.
     */
    fn_storeDynamic(p_sig, p_anchors, p_dynFindings) {
        const op = js_operation.m_operation;
        if (op === null) return;
        this.m_dyn = fn_dynRunFromWorker(p_sig, p_anchors, p_dynFindings);
    }

    /**
     * TASK-P5-03 defence in depth — the package-level rules over the
     * exact bytes that leave the GCS: the canonical wire string parsed
     * back, with its wire hash. Returns the error findings ([] = clean).
     * Thin wrapper over verify/gate.ts fn_packageFindings.
     */
    fn_packageErrors(p_wire) {
        return fn_packageFindings(p_wire);
    }

    /**
     * TASK-VG-03 — the ONE deploy verdict both send paths share:
     * re-verifies against p_binding (the store binding when undefined),
     * then runs the pure verdict over m_deployFindings + m_ack +
     * p_wires (per-role {pkg, hash} for the package re-check).
     * Returns {ok, errors:[{path, message}]} for verbatim display.
     */
    fn_deployVerdict(p_binding, p_wires) {
        this.fn_verifyNow(p_binding);
        return fn_deployVerdictPure(this.m_deployFindings, this.m_ack, p_wires);
    }

    fn_dynRunning() {
        return this.m_dynRunning;
    }

    fn_findings() {
        return this.m_findings;
    }

    fn_countBy(p_sev) {
        return this.m_findings.reduce((n, f) => n + (f.sev === p_sev ? 1 : 0), 0);
    }

    fn_errorCount() {
        return this.fn_countBy('error');
    }

    /** warning findings the operator has NOT ticked yet. */
    fn_pendingWarnings() {
        return this.m_findings.filter((f) =>
            f.sev === 'warning' && !this.m_ack.has(fn_ackKey(f)));
    }

    fn_isAcked(p_finding) {
        return this.m_ack.has(fn_ackKey(p_finding));
    }

    fn_setAck(p_finding, p_on) {
        const key = fn_ackKey(p_finding);
        if (p_on === true) this.m_ack.add(key);
        else this.m_ack.delete(key);
        js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
    }

    /**
     * Tick/untick a list of warnings in one shot — the deploy wizard's
     * select-all over the shown warnings; a single dispatch.
     */
    fn_setAckAll(p_findings, p_on) {
        for (const f of p_findings) {
            const key = fn_ackKey(f);
            if (p_on === true) this.m_ack.add(key);
            else this.m_ack.delete(key);
        }
        js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
    }

    /**
     * P6-05 — drop every acknowledgement: a changed operation or a
     * changed deploy binding clears acks outright (strictly — not just
     * the stale-key pruning fn_verifyNow does), so the wizard's Verify
     * step always asks for fresh ticks after an edit.
     */
    fn_clearAcks() {
        if (this.m_ack.size === 0) return;
        this.m_ack = new Set();
        this.m_sig = null;   // the next verify broadcast is not suppressed
        js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
    }

    /** ack keys of the current warnings — the 1085 `ack` / archive meta.ack payload. */
    fn_ackKeys() {
        return this.m_findings
            .filter((f) => f.sev === 'warning' && this.m_ack.has(fn_ackKey(f)))
            .map((f) => fn_ackKey(f));
    }

    /**
     * The deploy gate (V3): errors block, un-acked warnings block.
     * Always on — there is no bypass flag. VG-03: reads the DEPLOY
     * findings (m_deployFindings) so the 20-anchor / running / failed
     * VER-002 rows gate too.
     */
    fn_gate() {
        const errors = this.m_deployFindings.filter((f) => f.sev === 'error').length;
        const pending = this.m_deployFindings.filter((f) =>
            f.sev === 'warning' && !this.m_ack.has(fn_ackKey(f))).length;
        return { errors, pendingWarnings: pending, ok: errors === 0 && pending === 0 };
    }
}

export const js_opVerify = new ClssOpVerify();
