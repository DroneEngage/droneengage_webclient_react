/**
 * Verifier Finding -> one short operator-facing line.
 *
 * The raw `rule + path + msg` string is written for diagnostics; the
 * deploy Verify step wants the meaning in one glance. Heavy rules carry
 * their numbers in the structured `data`/`where` fields — the map below
 * composes clean sentences from them. Anything unmapped falls back to
 * the raw msg with the doc-path prefix dropped.
 */

const C_FMT = {
    'END-001': (f) => {
        const d = f.data ?? {};
        return `${d.unit}: nominal plan needs ~${d.nominal_s} s, only ~${d.available_s} s available`;
    },
    'END-002': (f) => {
        const d = f.data ?? {};
        return `${d.unit}: worst case ~${d.worst_s} s exceeds ~${d.available_s} s available` +
            ` (nominal ~${d.nominal_s} s + RTL ~${d.rtl_home_s} s)`;
    },
    'END-003': (f) => {
        const d = f.data ?? {};
        return `${d.unit}: battery_low at ${d.threshold_pct}% may trip too late` +
            ` — needs ~${Math.round(d.needed_pct ?? 0)}% to get home`;
    },
    'END-004': (f) => {
        const d = f.data ?? {};
        if (d.unit === undefined) return f.msg;   // the 'not estimated' row
        return `${d.unit}: worst ~${d.worst_s} s vs ~${d.available_s} s available` +
            ` — margin ~${d.margin_pct}%`;
    },
    'DYN-006': (f) => {
        const d = f.data ?? {};
        return `${f.where?.mission ?? 'template'}: worst case needs ~${d.cost_s} s` +
            ` > ~${d.available_s} s available (estimated)`;
    },
    'DYN-007': (f) => {
        // msg: "template 'x' can never fire — <why>"
        const why = f.msg?.split('—').pop()?.trim() ?? '';
        return `${f.where?.mission ?? 'template'} can never fire — ${why}`;
    },
    'CAP-003': (f) => (f.data?.unit !== undefined
        ? `${f.where?.role} payload on ${f.data.unit} owned by '${f.data.owner ?? 'unknown'}'`
        : f.msg),
};

/**
 * Short text for a finding. Uses the rule-specific formatter when one is
 * registered; otherwise the raw msg (which is already self-describing).
 */
export const fn_findingText = (f) => {
    const fmt = C_FMT[f?.rule];
    if (fmt !== undefined) {
        try { return fmt(f); } catch (e) { /* fall through to raw msg */ }
    }
    return f?.msg ?? '';
};
