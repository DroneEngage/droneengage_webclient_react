/**
 * TASK-P6-01 — js_opChecks: the workspace's live-checks wiring (U3).
 *
 * Subscribes to the op store and, 300 ms after each document change,
 * runs validate then fn_verifyOperation through js_opVerify (which owns
 * the editor context: bound drones of the role tabs, their capability
 * registries and vehicle classes). The results land in the store's
 * `checks` — views read them, they never recompute.
 *
 * Re-running js_opVerify.fn_verifyNow here is deliberate: it is pure,
 * and it guarantees the stored findings track the op even when a view
 * edited the store without going through js_operation's notify path.
 * The verifier's own debounced run produces the identical findings
 * (same input, same output), so its signature gate stays quiet.
 */
import { js_opStore } from '../core/mission/workspace/opStore';
import { validateOperation } from '../core/mission/validate';
import { js_opVerify } from './js_opVerify.js';

const C_DEBOUNCE_MS = 300;

class ClssOpChecks {
    constructor() {
        /** the op the stored checks belong to (undefined = never run) */
        this.m_lastOp = undefined;
        this.m_timer = null;
        js_opStore.fn_subscribe(() => this.fn_schedule());
    }

    /** re-check after every store change, debounced 300 ms (V5). */
    fn_schedule() {
        if (this.m_timer !== null) clearTimeout(this.m_timer);
        this.m_timer = setTimeout(() => {
            this.m_timer = null;
            this.fn_runNow();
        }, C_DEBOUNCE_MS);
    }

    /**
     * validate + verify the current document into store.checks. Skipped
     * when the op itself did not change (a selection/checks update is
     * not a reason to re-verify — and keeps the setChecks dispatch from
     * re-triggering this run).
     */
    fn_runNow() {
        const c_op = js_opStore.fn_getSnapshot().op;
        if (c_op === this.m_lastOp) return;
        this.m_lastOp = c_op;
        const c_v = (c_op === null)
            ? { errors: [], warnings: [] }
            : validateOperation(c_op);
        const c_findings = (c_op === null) ? [] : js_opVerify.fn_verifyNow();
        js_opStore.fn_dispatch({
            type: 'setChecks',
            checks: {
                errors: c_v.errors ?? [],
                warnings: c_v.warnings ?? [],
                findings: c_findings,
            },
        });
    }
}

export const js_opChecks = new ClssOpChecks();
