/**
 * MP-0354 (WHEN-7) — SAR shortcut presets for the condition dialog.
 *
 * Each preset is plain data: a CondGroup the dialog can drop into the
 * builder in one click. Serialisation is the ordinary fn_rowsToExpr
 * path, so presets only ever PRODUCE frozen DE-EXPR text (../EXPR.md).
 * A preset is offered only when every field it reads exists in the
 * trigger's p_fields — target presets hide on non-target triggers.
 */

import type { CondGroup, CondRow } from './exprRows';
import type { ExprField } from './exprCatalog';

export interface WhenPreset {
    id: string;
    label: string;
    group: CondGroup;
}

const fn_all = (...p_rows: CondRow[]): CondGroup => ({ match: 'all', rows: p_rows, groups: [] });

export const WHEN_PRESETS: WhenPreset[] = [
    { id: 'person_found', label: 'A person is found',
        group: fn_all({ field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['person'] } }) },
    { id: 'confirmed_person', label: 'A confirmed person',
        group: fn_all(
            { field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['person'] } },
            { field: 'target.st', op: 'eq', value: { kind: 'str', v: 'confirmed' } }) },
    { id: 'phone_found', label: 'A phone signal is found',
        group: fn_all({ field: 'target.cls', op: 'in', value: { kind: 'strs', v: ['phone'] } }) },
    { id: 'min_conf', label: 'Confidence at least…',
        group: fn_all({ field: 'target.conf', op: 'ge', value: { kind: 'num', v: 0.6 } }) },
    { id: 'min_bat', label: 'Battery at least…',
        group: fn_all({ field: 'self.bat', op: 'ge', value: { kind: 'num', v: 40 } }) },
];

/** the field paths a preset reads (top rows and sub-group rows). */
export function fn_presetFields(p_preset: WhenPreset): string[] {
    const out = new Set<string>();
    for (const r of p_preset.group.rows) out.add(r.field);
    for (const g of p_preset.group.groups) for (const r of g.rows) out.add(r.field);
    return [...out].sort();
}

/** a preset is offered only when every field it reads exists in p_fields. */
export function fn_presetFits(p_preset: WhenPreset, p_fields: ExprField[]): boolean {
    const c_have = new Set(p_fields.map((f) => f.path));
    return fn_presetFields(p_preset).every((f) => c_have.has(f));
}

/** a fresh copy of a preset's group — the dialog edits rows in place. */
export function fn_presetGroup(p_preset: WhenPreset): CondGroup {
    const fn_clone = (g: CondGroup): CondGroup => ({
        match: g.match,
        rows: g.rows.map((r) => ({ ...r, value: { ...r.value } })),
        groups: g.groups.map(fn_clone),
    });
    return fn_clone(p_preset.group);
}
