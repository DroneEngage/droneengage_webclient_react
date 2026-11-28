/**
 * MP-0348 (WHEN-1) — the field catalog of a `when` condition.
 *
 * Answers "for a mission triggered by event X in operation OP, which
 * fields may the condition read, with what type and label?". The
 * condition builder dialog and the plain-English summary build on it.
 *
 * Read-only view over the frozen DE-EXPR roots (../EXPR.md): it never
 * changes the language, only lists what the evaluator already exposes.
 * The trigger payload lives under `event.p.<field>`, never `event.<field>`.
 *
 * Order: target fields (target-bearing triggers only), event fields
 * (any trigger), self fields, then scalar op params.
 */

import { SYS_EVENT_PAYLOADS, type Operation } from '../types';
import { fn_eventIsTarget, fn_targetClasses } from '../verify/dynamic';
import { fn_registryFromStub } from '../capRegistry';

export type ExprFieldType = 'string' | 'number' | 'boolean' | 'geo' | 'string[]' | 'unknown';

export interface ExprField {
    /** the dotted path written inside '${…}' ('target.cls', 'event.p.pos'). */
    path: string;
    root: 'target' | 'event' | 'self' | 'op';
    /** plain-English name shown to the operator. */
    label: string;
    type: ExprFieldType;
    unit?: string;
    /** the known values of a string field (pick list), when there are any. */
    values?: string[];
    desc: string;
}

const C_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'boolean', 'geo', 'string[]']);

/** a declared payload type as an ExprFieldType ('unknown' for anything else). */
function fn_fieldType(p_type: unknown): ExprFieldType {
    return (typeof p_type === 'string' && C_TYPES.has(p_type)) ? p_type as ExprFieldType : 'unknown';
}

/** the target fields of a target-bearing trigger. */
function fn_targetFields(p_op: Operation): ExprField[] {
    return [
        { path: 'target.cls', root: 'target', label: 'class', type: 'string',
            values: fn_targetClasses(p_op), desc: 'the detection class of the target (person, phone, …)' },
        { path: 'target.st', root: 'target', label: 'state', type: 'string',
            values: ['candidate', 'confirmed', 'dismissed', 'served'],
            desc: 'where the target is in its confirmation life cycle' },
        { path: 'target.conf', root: 'target', label: 'confidence', type: 'number', unit: '0–1',
            desc: 'detector confidence, 0 = unsure, 1 = certain' },
        { path: 'target.unc_m', root: 'target', label: 'position uncertainty', type: 'number', unit: 'm',
            desc: 'how far the real position may be from the reported one' },
        { path: 'target.pos', root: 'target', label: 'position', type: 'geo',
            desc: 'the target position [lat, lng]' },
        { path: 'target.tid', root: 'target', label: 'target id', type: 'string',
            desc: 'the fleet-wide id of the target' },
    ];
}

/** plain labels (and units) for the payload names the reserved events use. */
const C_PAYLOAD_LABELS: Record<string, { label: string; unit?: string }> = {
    tid: { label: 'target id' },
    cls: { label: 'class' },
    st: { label: 'state' },
    pos: { label: 'position' },
    unc_m: { label: 'position uncertainty', unit: 'm' },
    conf: { label: 'confidence', unit: '0–1' },
    party: { label: 'unit id' },
    role: { label: 'role' },
    id: { label: 'id' },
};

/* WC-0070 — a capability advert payload type ('int', 'bool', …) as an
 * ExprFieldType: the stub's pattern events carry cap-typed payloads, not
 * declared payloadType words. */
function fn_capFieldType(p_type: unknown): ExprFieldType {
    switch (p_type) {
        case 'int':
        case 'number':
            return 'number';
        case 'bool':
            return 'boolean';
        case 'string':
            return 'string';
        case 'geo':
            return 'geo';
        default:
            return 'unknown';
    }
}

/** event.src plus one entry per payload field of the trigger event. */
function fn_eventFields(p_op: Operation, p_event: string): ExprField[] {
    const out: ExprField[] = [
        { path: 'event.src', root: 'event', label: 'source unit', type: 'string',
            desc: 'the unit that sent the event' },
    ];
    const c_payload: Record<string, unknown> =
        p_op.events?.[p_event]?.payload ?? SYS_EVENT_PAYLOADS[p_event] ?? {};
    for (const [f, t] of Object.entries(c_payload)) {
        const c_named = C_PAYLOAD_LABELS[f];
        out.push({ path: 'event.p.' + f, root: 'event', label: c_named?.label ?? f, type: fn_fieldType(t),
            ...(c_named?.unit !== undefined ? { unit: c_named.unit } : {}),
            desc: `the '${f}' field the ${p_event} event carries` });
    }
    /* WC-0070 — an event declared without a payload keeps the advertised
     * payload the stub resolves (a `phone.sms_go.received` fact carries
     * {contact, age_s}): the builder offers those fields so a filter on
     * the sender name does not have to be typed blind. */
    if (out.length === 1 && p_event !== '') {
        const c_cap = fn_registryFromStub().event(p_event)?.payload;
        if (c_cap !== undefined && c_cap !== null) {
            for (const [f, spec] of Object.entries(c_cap)) {
                const c_named = C_PAYLOAD_LABELS[f];
                const c_type = (spec !== null && typeof spec === 'object')
                    ? (spec as { type?: unknown }).type : undefined;
                out.push({ path: 'event.p.' + f, root: 'event',
                    label: c_named?.label ?? f, type: fn_capFieldType(c_type),
                    ...(c_named?.unit !== undefined ? { unit: c_named.unit } : {}),
                    desc: `the '${f}' field the ${p_event} event carries` });
            }
        }
    }
    return out;
}

/** the fields of the unit running the condition. */
function fn_selfFields(p_op: Operation): ExprField[] {
    return [
        { path: 'self.bat', root: 'self', label: 'battery', type: 'number', unit: '%',
            desc: 'battery charge of this unit; -1 on a static unit (no battery telemetry)' },
        { path: 'self.role', root: 'self', label: 'role', type: 'string',
            values: Object.keys(p_op.roles ?? {}), desc: 'the role this unit plays in the operation' },
        { path: 'self.party', root: 'self', label: 'unit id', type: 'string',
            desc: 'the id of this unit' },
        { path: 'self.pos', root: 'self', label: 'position', type: 'geo',
            desc: 'the current position of this unit [lat, lng]' },
        { path: 'self.alt_layer', root: 'self', label: 'altitude layer', type: 'number',
            desc: 'the altitude layer index reserved for this unit' },
    ];
}

/** the scalar (number/string/boolean) op params — objects and arrays are skipped. */
function fn_paramFields(p_op: Operation): ExprField[] {
    const out: ExprField[] = [];
    for (const [k, v] of Object.entries(p_op.params ?? {})) {
        const c_t = typeof v;
        if (c_t !== 'number' && c_t !== 'string' && c_t !== 'boolean') continue;
        out.push({ path: 'op.params.' + k, root: 'op', label: k, type: c_t as ExprFieldType,
            desc: `operation parameter '${k}' (now ${String(v)})` });
    }
    return out;
}

/** every field a `when` of a mission triggered by p_event may read, in display order. */
export function fn_whenFields(p_op: Operation, p_event: string): ExprField[] {
    const out: ExprField[] = [];
    const c_event = typeof p_event === 'string' ? p_event : '';
    if (c_event !== '' && fn_eventIsTarget(p_op, c_event)) out.push(...fn_targetFields(p_op));
    if (c_event !== '') out.push(...fn_eventFields(p_op, c_event));
    out.push(...fn_selfFields(p_op));
    out.push(...fn_paramFields(p_op));
    return out;
}

/** the sorted unique roots of a field list — 'self' and 'op' are always in scope. */
export function fn_whenRoots(p_fields: ExprField[]): string[] {
    const out = new Set<string>(['self', 'op']);
    for (const f of p_fields) out.add(f.root);
    return [...out].sort();
}
