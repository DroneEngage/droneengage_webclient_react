/**
 * TASK-P5-01 — js_opVerify: the impure verifier store.
 *
 * Runs the pure core (core/mission/verify/index) against the loaded
 * operation on every EE_operationUpdated — debounced 300 ms (V5) — and
 * keeps two things the pure core must not own:
 *   - the latest findings (rendered by jsc_ctrl_verify_findings)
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
import { fn_verifyOperation, fn_ackKey } from '../core/mission/verify/index';
import { fn_registryFromUnitCaps } from '../core/mission/capRegistry';
import { fn_classFromAndruav, fn_isStaticUnit } from '../core/mission/vehicleClass';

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
         * over the current findings. Re-verifying after an op edit
         * drops them (stale counterexamples mislead).
         */
        this.m_dynRunning = false;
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
     * battery level, and the op's own fences. Empty maps are left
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
            const list = js_session.fn_getAndruavUnitList();
            for (const parties of Object.values(ctx.binding)) {
                for (const party of parties) {
                    const unit = list?.fn_getUnit(party);
                    if (unit === null || unit === undefined) continue;
                    if (unit.m_Capabilities !== null && unit.m_Capabilities !== undefined) {
                        registries[party] = fn_registryFromUnitCaps(unit.m_Capabilities, party);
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
        }
        const op = js_operation.m_operation;
        if (op !== null && Array.isArray(op.fences) && op.fences.length > 0) {
            ctx.fences = op.fences;
        }
        return ctx;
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
        this.m_findings = (op === null)
            ? []
            : fn_verifyOperation(op, this.fn_buildCtx(p_binding));
        // acks live only while their finding does
        const live = new Set(this.m_findings
            .filter((f) => f.sev === 'warning')
            .map((f) => fn_ackKey(f)));
        this.m_ack = new Set([...this.m_ack].filter((k) => live.has(k)));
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
        ctx.dynamic = {
            anchors: (Number.isInteger(p_opts?.anchors) && p_opts.anchors > 0)
                ? p_opts.anchors : 8,
        };
        this.m_dynRunning = true;
        js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
        const finish = () => {
            this.m_dynRunning = false;
            try { worker.terminate(); } catch (e) { /* gone */ }
        };
        worker.onmessage = (e) => {
            const msg = e.data;
            if (msg === null || typeof msg !== 'object') return;
            if (msg.type === 'done') {
                this.fn_mergeDynamic(msg.findings ?? []);
                finish();
                js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
            } else if (msg.type === 'error') {
                finish();
                js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
            }
        };
        worker.onerror = () => {
            finish();
            js_eventEmitter.fn_dispatch(js_event.EE_opVerifyUpdated, null);
        };
        worker.postMessage({ op, ctx });
        return true;
    }

    /**
     * Merge a worker run's DYN-* findings over the current list: the
     * 'not checked: no dynamic' infos and any previous run's rows are
     * replaced. Non-DYN findings are kept as the live verify left them.
     */
    fn_mergeDynamic(p_dynFindings) {
        const dyn = (Array.isArray(p_dynFindings) ? p_dynFindings : [])
            .filter((f) => typeof f?.rule === 'string' && f.rule.startsWith('DYN-'));
        this.m_findings = [
            ...this.m_findings.filter((f) => !(typeof f.rule === 'string' && f.rule.startsWith('DYN-'))),
            ...dyn,
        ];
        // acks live only while their warning does
        const live = new Set(this.m_findings
            .filter((f) => f.sev === 'warning')
            .map((f) => fn_ackKey(f)));
        this.m_ack = new Set([...this.m_ack].filter((k) => live.has(k)));
        this.m_sig = JSON.stringify(this.m_findings) + '|' + [...this.m_ack].sort().join(',');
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
     * Always on — there is no bypass flag.
     */
    fn_gate() {
        const errors = this.fn_errorCount();
        const pending = this.fn_pendingWarnings().length;
        return { errors, pendingWarnings: pending, ok: errors === 0 && pending === 0 };
    }
}

export const js_opVerify = new ClssOpVerify();
