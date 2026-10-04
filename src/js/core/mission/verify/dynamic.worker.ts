/**
 * TASK-P5-06 — the "Check templates" Web Worker entry.
 *
 * The DYN rules are intentionally OFF the debounced live-verify path
 * (decision V5): the sample grid is seconds-scale, so it runs here, off
 * the UI thread. js_opVerify.fn_checkTemplates posts `{op, ctx}` (the
 * editor ctx plus `dynamic: {anchors: 8}` — the live-editor sample set)
 * and gets the full finding list back.
 *
 * Protocol (postMessage):
 *   in : { op: Operation, ctx: VerifyCtx }
 *   out: { type:'start' }                          — grid accepted
 *        { type:'samples', samples, instantiations, seed } — grid done,
 *          rule evaluation still running (cheap; the report is cached
 *          on the ctx object so fn_verifyOperation does not resample)
 *        { type:'done', findings, seed }            — final verdict
 *        { type:'error', error }                    — threw (bug, not a finding)
 *
 * This file is the worker's webpack entry — it imports './index' for the
 * registration side effect (every rule module, dynamic included). It is
 * a thin shell: all semantics live in the pure core.
 */

import { fn_verifyOperation } from './index';
import { fn_dynReport } from './dynamic';
import type { Operation } from '../types';
import type { VerifyCtx } from './types';

interface DynWorkerIn {
    op: Operation;
    ctx: VerifyCtx;
}

/* eslint-disable no-unused-vars -- declaration signature only */
const g: {
    onmessage: ((e: { data: DynWorkerIn }) => void) | null;
    postMessage: (msg: unknown) => void;
// eslint-disable-next-line no-restricted-globals -- worker scope: `self` IS the global
} = self as never;
/* eslint-enable no-unused-vars */

g.onmessage = (e) => {
    const { op, ctx } = e.data;
    try {
        g.postMessage({ type: 'start' });
        // the heavy pass first so a 'samples' heartbeat can report the
        // grid size — fn_verifyOperation then reuses the cached report
        const report = fn_dynReport(op, ctx);
        g.postMessage({
            type: 'samples',
            samples: report.samples,
            instantiations: report.instantiations,
            seed: report.seed,
        });
        const findings = fn_verifyOperation(op, ctx);
        g.postMessage({ type: 'done', findings, seed: report.seed });
    } catch (err) {
        g.postMessage({
            type: 'error',
            error: err instanceof Error ? err.message : String(err),
        });
    }
};
