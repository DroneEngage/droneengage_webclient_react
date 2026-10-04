/**
 * TASK-P5-06 — the "Check templates" worker handle.
 *
 * Isolated in its own module on purpose: webpack only emits a worker
 * chunk for the literal `new Worker(new URL(…, import.meta.url))` shape,
 * while jest (CJS transform) must never parse `import.meta` — this file
 * is lazy-required inside js_opVerify.fn_checkTemplates, so tests never
 * load it.
 */
module.exports = function fn_dynCheckWorker() {
    return new Worker(new URL(
        '../core/mission/verify/dynamic.worker.ts', import.meta.url));
};
