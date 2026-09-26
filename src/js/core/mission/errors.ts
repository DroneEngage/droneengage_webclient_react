/**
 * TASK-03 — shared error/warning sink helpers for the compiler.
 *
 * Same shape as the validator's accumulators: a sink appends
 * {path, message} to its list so every producer (nav, gates, segments)
 * emits identically-addressed diagnostics.
 */

import type { ValidationError } from './validate';

// eslint-disable-next-line no-unused-vars -- type signature params are documentation
export type Diag = (path: string, message: string) => void;

export function fn_makeDiag(list: ValidationError[]): Diag {
    return (path, message) => { list.push({ path, message }); };
}
