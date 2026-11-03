/**
 * MP-0415 — who listens to each emitted signal.
 *
 * fn_opListeners walks the op graph's event edges and collects the
 * consumers (mission triggers, gate terms, branch conditions) that wait
 * on each event, deduped per doc path. The step-events popup shows it
 * under each signal so a name like area.ss stops looking fine while
 * doing nothing.
 *
 * fn_listenerSelfTrigger detects the sensor-gate trap: a sensor gate
 * only reacts to events received after it is entered, so a gate waiting
 * on the same event that started its mission never releases.
 *
 * Pure module — no DOM imports.
 */
import { fn_opGraph, fn_opTrigger, type OpConsumerRef } from './opGraph';
import { fn_missionIsSensor } from '../validate';
import type { Mission, Operation } from '../types';

export interface OpListener {
    kind: 'trigger' | 'gate' | 'branch';
    role: string;
    mission: string;
    step?: string;
    /** the cycle-path label ('searcher.stage@g2'). */
    label: string;
}

/**
 * event name -> the consumers waiting on it, in document order,
 * deduped by consumer path.
 */
export function fn_opListeners(p_op: Operation | null | undefined): Record<string, OpListener[]> {
    const out: Record<string, OpListener[]> = {};
    if (p_op === null || p_op === undefined) return out;
    const g = fn_opGraph(p_op);
    const seen = new Set<string>();
    for (const e of g.edges) {
        const c: OpConsumerRef | undefined = e.consumer;
        if (e.event === undefined || c === undefined) continue;
        if (c.kind !== 'trigger' && c.kind !== 'gate' && c.kind !== 'branch') continue;
        if (seen.has(c.path)) continue;
        seen.add(c.path);
        (out[e.event] ??= []).push({
            kind: c.kind, role: c.role ?? '', mission: c.mission ?? '',
            ...(c.step !== undefined ? { step: c.step } : {}),
            label: c.label,
        });
    }
    return out;
}

function fn_opMission(p_op: Operation, p_role: string, p_mid: string): Mission | undefined {
    return p_op.missions?.[p_role]?.[p_mid] as Mission | undefined;
}

/**
 * True when a gate listener sits in a sensor mission whose trigger is
 * the same event p_event — the sensor lane only sees events received
 * after the gate is entered, so that wait never releases.
 */
export function fn_opListenerSelfTrigger(
    p_op: Operation | null | undefined,
    p_l: OpListener,
    p_event: string,
): boolean {
    if (p_op === null || p_op === undefined || p_l.kind !== 'gate') return false;
    const m = fn_opMission(p_op, p_l.role, p_l.mission);
    if (m === undefined || m === null || !fn_missionIsSensor(m)) return false;
    return fn_opTrigger(m.trigger).event === p_event;
}
