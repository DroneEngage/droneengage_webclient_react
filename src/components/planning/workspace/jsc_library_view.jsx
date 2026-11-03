/**
 * TASK-P6-04 — ClssLibraryView: the workspace Library tab. Mission
 * templates insert into a role of the loaded operation; operation
 * templates expand into a fresh document. Sources: the shipped
 * de.template/1 built-ins (core/mission/library/*.template.json) plus
 * the operator's own cloud rows (meta.template === true — metadata-only
 * listing first, full document fetched on selection).
 *
 * Insert is one store commit: fn_insertMissionTemplate /
 * fn_newOperationFromTemplate substitute + merge + validate + verify
 * the document BEFORE it reaches the store, so undo removes the whole
 * insertion and a rejected template never touches the operation.
 *
 * "Fits selected role" = vehicle class + `needs` capability namespaces
 * against the role's bound unit (deploy draft) — no binding, no check.
 *
 * MP-0341 (MR-E2): operation-template cards also show the derived
 * role/vehicle summary ('rover ×1, copter ×1') and, when the operator
 * has a saved de.fleet/1 doc (js_templates.fn_savedFleet), a
 * fits/missing badge from fn_fitFleet — the same matching rules the
 * deploy wizard runs, answered offline.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import { fn_do_modal_confirmation } from '../../../js/app/js_main.js';
import { useOpStore } from '../../../js/hooks/useOpStore.js';
import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { js_opMapEditor } from '../../../js/plan/js_op_map_editor.js';
import { js_leafletmap } from '../../../js/maps/js_leafletmap.js';
import {
    fn_mapAnchorDefault, fn_mapArea,
} from '../../../js/core/mission/workspace/mapProjection';
import { fn_capPresent } from '../../../js/core/mission/deploy/binding';
import i18n from '../../../js/i18n.js';

import {
    fn_insertMissionTemplate, fn_newOperationFromTemplate,
    fn_templateFits, fn_templateSearch,
} from '../../../js/core/mission/library/library';
import {
    fn_templateDefaults, fn_validateTemplate, fn_placeholderPaths,
} from '../../../js/core/mission/library/template';
import { fn_builtinTemplates } from '../../../js/core/mission/library/builtins';
import {
    fn_listTemplates, fn_loadTemplate,
    fn_listPayload, fn_rowPayload, fn_savedFleet,
} from '../../../js/plan/js_templates.js';
import { fn_deriveRequirements } from '../../../js/core/mission/requirements/requirements';
import { fn_fitFleet } from '../../../js/core/mission/fleet/fit';
import { ClssSaveTemplateDialog } from './jsc_template_save_dialog.jsx';

// the schema's stepId pattern — an operation name must pass validation
const C_RE_OP_NAME = /^[a-z][a-z0-9_]*$/;

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...p_opts });
}

/** one catalog entry — builtin or a cloud user template. */
function fn_entry(p_tpl, p_source, p_row) {
    return {
        tpl: p_tpl,
        source: p_source,                        // 'builtin' | 'user'
        cloudId: p_row?.missionId,
        ver: p_row?.meta?.ver ?? p_row?.version ?? p_tpl.ver ?? 1,
        row: p_row,
    };
}

/** the store selection's target: role vehicle + available capability namespaces. */
function fn_fitTarget(p_op, p_role) {
    if (p_op === null || p_role === undefined || p_role === '') return undefined;
    const c_role = p_op.roles?.[p_role];
    const c_parties = js_opDeploy.fn_binding()?.[p_role] ?? [];
    let c_caps;
    if (c_parties.length > 0) {
        const c_v = js_opDeploy.fn_vehicleByParty(c_parties[0]);
        if (c_v !== null && c_v !== undefined) {
            c_caps = Object.keys(c_v.caps ?? {}).filter((ns) => fn_capPresent(c_v.caps, ns));
        }
    } else {
        c_caps = c_role?.requires;
    }
    return { vehicle: c_role?.vehicle, caps: c_caps };
}

/**
 * MR-E2 — an operation template's body run through the requirements
 * deriver. The body's $param placeholders stay unresolved (params only
 * fill step payloads), so the derived sheet is complete for fit.
 */
function fn_opSheet(p_tpl) {
    const c_body = p_tpl?.body;
    if (c_body === null || typeof c_body !== 'object'
        || c_body.roles === null || typeof c_body.roles !== 'object') return null;
    try {
        return fn_deriveRequirements({
            fileType: 'de_operation', schema: 'de.operation/2', op: p_tpl.id,
            roles: c_body.roles,
            missions: c_body.missions ?? {},
            places: c_body.places ?? {},
        });
    } catch {
        return null;
    }
}

/** MR-E2 — 'rover ×1, copter ×1' from the derived sheet's roles. */
function fn_roleSummary(p_sheet) {
    return Object.values(p_sheet.roles).map((r) =>
        `${r.vehicle} ×${r.count.min === r.count.max ? r.count.min : `${r.count.min}-${r.count.max}`}`)
        .join(', ');
}

/** a compact step summary for the preview — nav/do/gate/emit/pattern/gen. */
function fn_stepLabel(p_step) {
    if (p_step === null || typeof p_step !== 'object') return '?';
    if (typeof p_step.pattern === 'string') return `⟐ ${p_step.pattern}`;
    if (typeof p_step.nav === 'string') return `➤ ${p_step.nav}`;
    if (typeof p_step.set === 'string') return `≈ ${p_step.set}`;
    if (typeof p_step.do === 'string') return `⚙ ${p_step.do}`;
    if (p_step.gate !== undefined) return '⧗ gate';
    if (typeof p_step.emit === 'string') return `↗ ${p_step.emit}`;
    if (p_step.branch !== undefined) return '⑂ branch';
    return '·';
}

/** the detail pane's preview: mission = step chips; operation = role lanes. */
function ClssTemplatePreview(p_props) {
    const c_tpl = p_props.p_tpl;
    if (c_tpl.kind === 'mission') {
        const c_body = (c_tpl.body !== null && typeof c_tpl.body === 'object') ? c_tpl.body : {};
        const c_steps = Array.isArray(c_body.steps) ? c_body.steps : [];
        return (
            <div data-role="tpl-preview" className="mt-1">
                <div className="text-muted" style={{ fontSize: '11px' }}>
                    {typeof c_body.trigger === 'string' ? c_body.trigger
                        : (c_body.trigger?.event !== undefined ? `on ${c_body.trigger.event}` : '?')}
                    {' → '}{c_body.end !== undefined ? `⏹ ${c_body.end}` : ''}
                    {c_body.gen !== undefined ? ` · gen ${c_body.gen.type}` : ''}
                    {c_body.allocate !== undefined ? ` · ${fn_T('tplTagAlloc', 'alloc')}` : ''}
                    {c_body.approval !== undefined ? ` · ${fn_T('tplTagApproval', 'approval')}` : ''}
                </div>
                <div className="d-flex flex-wrap gap-1 mt-1">
                    {c_steps.map((s, i) => (
                        <span key={'ps' + i} className="badge bg-dark border border-secondary txt-theme-aware"
                            data-role="tpl-step" title={s.id}>
                            {s.id !== undefined ? `${s.id}: ` : ''}{fn_stepLabel(s)}
                        </span>))}
                    {c_steps.length === 0 && c_body.gen === undefined && (
                        <span className="text-muted">{fn_T('tplNoSteps', '(no steps)')}</span>)}
                </div>
            </div>
        );
    }
    // operation template — a mini lane per role
    const c_body = (c_tpl.body !== null && typeof c_tpl.body === 'object') ? c_tpl.body : {};
    const c_roles = c_body.roles ?? {};
    const c_missions = c_body.missions ?? {};
    return (
        <div data-role="tpl-preview" className="mt-1">
            {Object.keys(c_roles).map((r) => {
                const c_lib = c_missions[r] ?? {};
                const c_count = c_roles[r].count;
                const c_countTxt = typeof c_count === 'number' ? String(c_count)
                    : (c_count !== null && typeof c_count === 'object'
                        ? `${c_count.min}–${c_count.max}` : '');
                return (
                    <div key={'lr' + r} className="border border-secondary rounded p-1 mb-1"
                        data-role="tpl-lane" style={{ fontSize: '11px' }}>
                        <strong className="txt-theme-aware">{r}</strong>
                        <span className="text-muted">
                            {' · '}{c_roles[r].vehicle ?? ''}
                            {c_countTxt !== '' ? ` ×${c_countTxt}` : ''}
                        </span>
                        <div className="d-flex flex-wrap gap-1 mt-1">
                            {Object.keys(c_lib).map((m) => (
                                <span key={'lm' + m} className="badge bg-dark border border-secondary txt-theme-aware">
                                    {m}</span>))}
                        </div>
                    </div>
                );
            })}
            {Object.keys(c_roles).length === 0 && (
                <span className="text-muted">{fn_T('tplNoRoles', '(no roles)')}</span>)}
        </div>
    );
}

/** one parameter's form control by declared type. */
function ClssParamField(p_props) {
    const c_p = p_props.p_param;
    const c_v = p_props.p_value;
    const c_bad = p_props.p_invalid === true;
    const c_set = (v) => p_props.p_onChange(p_props.p_name, v);
    switch (c_p.type) {
        case 'number':
            return (
                <input type="number" className={'form-control form-control-sm' + (c_bad ? ' is-invalid' : '')}
                    data-role="tpl-param"
                    data-param={p_props.p_name}
                    value={c_v ?? ''} min={c_p.min} max={c_p.max}
                    title={c_p.hint}
                    onChange={(e) => c_set(e.target.value === '' ? undefined : Number(e.target.value))} />);
        case 'boolean':
            return (
                <input type="checkbox" className={'form-check-input' + (c_bad ? ' is-invalid' : '')}
                    data-role="tpl-param"
                    data-param={p_props.p_name} checked={c_v === true}
                    title={c_p.hint}
                    onChange={(e) => c_set(e.target.checked)} />);
        case 'enum':
            return (
                <select className={'form-select form-select-sm' + (c_bad ? ' is-invalid' : '')}
                    data-role="tpl-param"
                    data-param={p_props.p_name} value={c_v ?? ''} title={c_p.hint}
                    onChange={(e) => c_set(e.target.value)}>
                    <option value="">{fn_T('tplParamPick', '(pick)')}</option>
                    {(c_p.values ?? []).map((v) => (
                        <option key={'pv' + String(v)} value={String(v)}>{String(v)}</option>))}
                </select>);
        case 'geo': {
            const c_arr = Array.isArray(c_v) ? c_v : [undefined, undefined, undefined];
            const c_full = c_arr.every((n) => n !== undefined);
            const c_setIdx = (i, raw) => {
                const c_out = [...c_arr];
                c_out[i] = raw === '' ? undefined : Number(raw);
                c_set(c_out);
            };
            return (
                <span className="d-inline-flex gap-1 align-items-start" data-role="tpl-param" data-param={p_props.p_name}>
                    {[0, 1, 2].map((i) => (
                        <input key={'g' + i} type="number" step="any"
                            className={'form-control form-control-sm'
                                + (c_bad && (c_full === true || c_arr[i] === undefined) ? ' is-invalid' : '')}
                            style={{ width: '90px' }}
                            data-axis={i} placeholder={['lat', 'lng', 'alt'][i]}
                            value={c_arr[i] ?? ''} title={c_p.hint}
                            onChange={(e) => c_setIdx(i, e.target.value)} />))}
                    {p_props.p_onMapAction !== undefined && (<>
                        <button type="button" className="btn btn-outline-success btn-sm py-0"
                            data-role="tpl-geo-pick" data-param={p_props.p_name}
                            title={fn_T('tplGeoPickTip', 'set the point by clicking on the map')}
                            onClick={() => p_props.p_onMapAction('geo-pick', p_props.p_name)}>⌖</button>
                        <button type="button" className="btn btn-outline-success btn-sm py-0"
                            data-role="tpl-geo-area" data-param={p_props.p_name}
                            title={fn_T('tplGeoAreaTip', 'use the operation area centre (or the map centre)')}
                            onClick={() => p_props.p_onMapAction('geo-area', p_props.p_name)}>⌂</button>
                    </>)}
                </span>);
        }
        case 'poly':
            return (
                <span className="d-inline-flex gap-1 flex-grow-1 align-items-start"
                    data-role="tpl-param" data-param={p_props.p_name}>
                    <textarea className={'form-control form-control-sm flex-grow-1' + (c_bad ? ' is-invalid' : '')}
                        rows={2} style={{ fontFamily: 'monospace' }}
                        value={typeof c_v === 'string' ? c_v : JSON.stringify(c_v ?? '')}
                        title={c_p.hint ?? '[[lat,lng],…]'}
                        onChange={(e) => {
                            const raw = e.target.value;
                            try { c_set(JSON.parse(raw)); } catch { c_set(raw); }
                        }} />
                    {p_props.p_onMapAction !== undefined && (
                        <span className="d-inline-flex flex-column gap-1">
                            <button type="button" className="btn btn-outline-success btn-sm py-0"
                                data-role="tpl-poly-draw" data-param={p_props.p_name}
                                title={fn_T('tplPolyDrawTip', 'draw the polygon on the map')}
                                onClick={() => p_props.p_onMapAction('poly-draw', p_props.p_name)}>✎</button>
                            <button type="button" className="btn btn-outline-success btn-sm py-0"
                                data-role="tpl-poly-area" data-param={p_props.p_name}
                                title={fn_T('tplPolyAreaTip', 'use the operation area polygon')}
                                onClick={() => p_props.p_onMapAction('poly-area', p_props.p_name)}>▣</button>
                        </span>)}
                </span>);
        default:
            return (
                <input type="text" className={'form-control form-control-sm' + (c_bad ? ' is-invalid' : '')}
                    data-role="tpl-param"
                    data-param={p_props.p_name} value={c_v ?? ''} title={c_p.hint}
                    onChange={(e) => c_set(e.target.value)} />);
    }
}

/**
 * A 'poly' param arrives as a ring (map draw, op area or typed text).
 * DE polygons close themselves, so a repeated first point at the end
 * breaks the SIMPLE-polygon check of a survey `area`; a param the template
 * uses as a `path` (perimeter patrol) needs that return-to-start point.
 * The map's param capture always closes the ring — fit it to its use.
 */
export function fn_fitPolyParams(p_tpl, p_params) {
    const c_body = JSON.stringify(p_tpl?.body ?? {});
    const c_out = { ...p_params };
    for (const [name, decl] of Object.entries(p_tpl?.params ?? {})) {
        if (decl?.type !== 'poly') continue;
        const c_v = c_out[name];
        if (!Array.isArray(c_v) || c_v.length < 3) continue;
        const c_first = c_v[0];
        const c_last = c_v[c_v.length - 1];
        const c_closed = Array.isArray(c_first) && Array.isArray(c_last)
            && c_first[0] === c_last[0] && c_first[1] === c_last[1];
        const c_asPath = c_body.includes(`"path":"{{${name}}}"`);
        if (c_asPath && !c_closed) c_out[name] = [...c_v, [...c_first]];
        else if (!c_asPath && c_closed && c_v.length >= 4) c_out[name] = c_v.slice(0, -1);
    }
    return c_out;
}

/** the map centre — the last-resort anchor when no op area exists. */
function fn_mapCenter() {
    const c_c = js_leafletmap.m_Map?.getCenter?.();
    return (c_c !== null && c_c !== undefined) ? [c_c.lat, c_c.lng] : null;
}

/**
 * Context seeding: a geo/poly param's working default is the
 * operation's own geometry (area centroid / area polygon), then the
 * map centre — the coordinates baked into the document are template
 * placeholders, not the user's site. The op is read from the store so
 * memoized callbacks never seed from a stale render.
 */
function fn_seedParams(p_tpl) {
    const c_op = js_opStore.fn_getSnapshot()?.op ?? null;
    const c_defs = fn_templateDefaults(p_tpl);
    for (const [name, decl] of Object.entries(p_tpl.params ?? {})) {
        if (decl.type === 'geo') {
            const c_pt = fn_mapAnchorDefault(c_op) ?? fn_mapCenter();
            if (c_pt !== null) c_defs[name] = [...c_pt];
        } else if (decl.type === 'poly') {
            const c_area = fn_mapArea(c_op);
            if (c_area !== null) c_defs[name] = c_area.map((p) => [...p]);
        }
    }
    return c_defs;
}

export function ClssLibraryView(p_props) {
    const c_state = useOpStore();
    const c_op = c_state.op;

    const [m_search, setSearch] = useState('');
    const [m_tag, setTag] = useState('');
    const [m_fitsOnly, setFitsOnly] = useState(false);
    const [m_src, setSrc] = useState('all');
    const [m_sel, setSel] = useState(null);          // fn_entry() result
    const [m_params, setParams] = useState({});
    const [m_badParams, setBadParams] = useState(new Set()); // params flagged by the last attempt
    const [m_role, setRole] = useState('');
    const [m_rows, setRows] = useState([]);          // cloud metadata rows
    const [m_userDocs, setUserDocs] = useState({});  // missionId -> DeTemplate
    const [m_error, setError] = useState(null);
    const [m_notice, setNotice] = useState(null);
    const [m_cloudLoading, setCloudLoading] = useState(false);
    const [m_saveOp, setSaveOp] = useState(false);
    const [m_custom, setCustom] = useState(false);   // the Custom operation card is selected
    const [m_customName, setCustomName] = useState('custom_operation');
    const m_rqList = useRef(null);
    const m_rqLoad = useRef(null);

    const c_builtins = useMemo(() => fn_builtinTemplates()
        .filter((b) => b.errors.length === 0)
        .map((b) => fn_entry(b.tpl, 'builtin')), []);

    /** catalog = builtins + fetched user docs (rows without a doc yet show as stubs). */
    const c_entries = useMemo(() => {
        const c_out = [...c_builtins];
        for (const row of m_rows) {
            const c_doc = m_userDocs[row.missionId];
            if (c_doc !== undefined) c_out.push(fn_entry(c_doc, 'user', row));
            else c_out.push({
                tpl: {
                    id: row.meta?.template_id ?? row.missionId,
                    title: row.name ?? row.meta?.title ?? row.missionId,
                    kind: row.meta?.tkind ?? 'mission',
                    tags: row.meta?.tags ?? [],
                    needs: row.meta?.needs ?? [],
                    desc: '',
                    fileType: 'de_template', schema: 'de.template/1', body: {},
                },
                source: 'user', cloudId: row.missionId,
                ver: row.meta?.ver ?? row.version ?? 1, row, stub: true,
            });
        }
        return c_out;
    }, [c_builtins, m_rows, m_userDocs]);

    const c_tags = useMemo(() => {
        const s = new Set();
        for (const e of c_entries) for (const t of e.tpl.tags ?? []) s.add(t);
        return [...s].sort();
    }, [c_entries]);

    const c_roles = Object.keys(c_op?.roles ?? {});
    const c_selRole = m_role !== '' ? m_role
        : (c_state.selection.role ?? m_sel?.tpl.role ?? c_roles[0] ?? '');
    // MP-0139 — the fit badge evaluates against a REAL op role only: a
    // template's suggested role may not exist yet ('patrol (new)') and
    // letting it drive the verdict made cards flip fit/unfit a click late
    const c_fitRole = c_roles.includes(c_selRole) ? c_selRole
        : (c_roles.includes(c_state.selection.role ?? '') ? c_state.selection.role : c_roles[0] ?? '');
    const c_fitTarget = fn_fitTarget(c_op, c_fitRole);

    // MR-E2 — the saved fleet (null when none) and per-operation-template
    // sheet + fit verdict, derived once per catalog/fleet change
    const c_fleet = fn_savedFleet();
    const c_opInfo = useMemo(() => {
        const c_map = new Map();
        for (const e of c_entries) {
            if (e.tpl.kind !== 'operation') continue;
            const c_sheet = fn_opSheet(e.tpl);
            c_map.set(e.tpl.id, {
                sheet: c_sheet,
                summary: c_sheet !== null ? fn_roleSummary(c_sheet) : null,
                fit: (c_sheet !== null && c_fleet !== null)
                    ? fn_fitFleet(c_sheet, c_fleet) : null,
            });
        }
        return c_map;
    }, [c_entries, c_fleet]);

    const c_visible = c_entries.filter((e) => {
        if (m_src === 'builtin' && e.source !== 'builtin') return false;
        if (m_src === 'user' && e.source !== 'user') return false;
        if (m_tag !== '' && !(e.tpl.tags ?? []).includes(m_tag)) return false;
        if (fn_templateSearch(e.tpl, m_search) !== true) return false;
        if (m_fitsOnly === true && e.tpl.kind === 'mission' && c_op !== null) {
            const c_fit = fn_templateFits(e.tpl, c_fitTarget);
            if (c_fit.fit !== true) return false;
        }
        return true;
    });

    /** param name → body paths where its '{{name}}' sits (for error→field mapping). */
    const c_paramPaths = useMemo(
        () => (m_sel !== null ? fn_placeholderPaths(m_sel.tpl.body) : new Map()),
        [m_sel]);

    /**
     * Map a failed insert/preview's errors back to the params that fed
     * them: 'params.<name>…' is direct, a substituted document path
     * matches by suffix (a mission body lands under missions.<role>.<id>).
     */
    const fn_flagParams = useCallback((p_errors) => {
        const c_bad = new Set();
        for (const e of p_errors) {
            if (e.path.startsWith('params.')) {
                c_bad.add(e.path.slice(7).split('.')[0].replace(/\[\d+\]$/, ''));
                continue;
            }
            for (const [name, paths] of c_paramPaths) {
                if (paths.some((p) => e.path === p || e.path.endsWith(`.${p}`))) c_bad.add(name);
            }
        }
        return c_bad;
    }, [c_paramPaths]);

    /** an edit clears the flag — the next attempt re-validates anyway. */
    const fn_setParam = useCallback((p_name, p_v) => {
        setParams((prev) => ({
            ...prev,
            [p_name]: (typeof p_v === 'function') ? p_v(prev) : p_v,
        }));
        setBadParams((prev) => {
            if (prev.has(p_name) !== true) return prev;
            const c_next = new Set(prev);
            c_next.delete(p_name);
            return c_next;
        });
    }, []);

    /* ------------------------- cloud round-trip ------------------------- */

    /** geo/poly param buttons: pick/draw on the map or seed from the op. */
    const fn_mapAction = (p_action, p_name) => {
        const c_keepAlt = (p_prev, p_pt) => {
            const c_old = p_prev?.[p_name];
            return [
                ...p_pt,
                ...(Array.isArray(c_old) && typeof c_old[2] === 'number' ? [c_old[2]] : []),
            ];
        };
        if (p_action === 'geo-pick') {
            // the workspace map stays visible beside the Library — no tab
            // switch; the armed pick turns the cursor crosshair
            js_opMapEditor.fn_armParamPick('geo',
                (p_pt) => fn_setParam(p_name, (prev) => c_keepAlt(prev, p_pt)));
            return;
        }
        if (p_action === 'poly-draw') {
            js_opMapEditor.fn_armParamPick('poly',
                (p_pts) => fn_setParam(p_name, p_pts));
            return;
        }
        if (p_action === 'geo-area') {
            const c_pt = fn_mapAnchorDefault(c_op) ?? fn_mapCenter();
            if (c_pt === null) return;
            fn_setParam(p_name, (prev) => c_keepAlt(prev, c_pt));
            return;
        }
        if (p_action === 'poly-area') {
            const c_area = fn_mapArea(c_op);
            if (c_area === null) return;
            fn_setParam(p_name, c_area);
        }
    };

    /**
     * "Preview on map": instantiate the template against the current op
     * (verifier skipped — the real insert re-runs it) and ghost the
     * result on the map — the map sits beside the workspace on every
     * tab, so the Library stays put. Nothing is committed; inserting
     * clears it.
     */
    const fn_preview = () => {
        if (m_sel === null) return;
        const c_tpl = m_sel.tpl;
        if (c_tpl.kind === 'mission') {
            const c_r = fn_insertMissionTemplate(c_op, c_tpl, fn_fitPolyParams(c_tpl, m_params),
                { role: c_selRole !== '' ? c_selRole : undefined, skipVerify: true });
            if (c_r.ok !== true || c_r.op === undefined) {
                setError(c_r.errors.map((e) => (e.path !== '' ? e.path + ' — ' : '') + e.message).join('\n'));
                setBadParams(fn_flagParams(c_r.errors));
                return;
            }
            js_opMapEditor.fn_previewTemplateDoc(c_r.op, c_r.role, c_r.mission);
        } else {
            const c_r = fn_newOperationFromTemplate(c_tpl, fn_fitPolyParams(c_tpl, m_params), { skipVerify: true });
            if (c_r.ok !== true || c_r.op === undefined) {
                setError(c_r.errors.map((e) => (e.path !== '' ? e.path + ' — ' : '') + e.message).join('\n'));
                setBadParams(fn_flagParams(c_r.errors));
                return;
            }
            js_opMapEditor.fn_previewTemplateDoc(c_r.op);
        }
        setError(null);
        setBadParams(new Set());
    };

    const fn_refresh = useCallback(() => {
        setUserDocs({});
        const c_rq = fn_listTemplates();
        m_rqList.current = c_rq;
        setCloudLoading(c_rq !== null);
    }, []);

    useEffect(() => { fn_refresh(); }, [fn_refresh]);

    /**
     * A geo/poly param's working value is ghosted on the map — the map
     * sits beside the workspace on every tab, so a drawn or seeded
     * polygon stays visible without leaving the Library. The editor
     * drops the ghosts on select/preview/insert (fn_clearTemplatePreview).
     */
    useEffect(() => {
        for (const [c_name, c_decl] of Object.entries(m_sel?.tpl?.params ?? {})) {
            if (c_decl.type !== 'geo' && c_decl.type !== 'poly') continue;
            js_opMapEditor.fn_syncParamGhost(c_name, m_params[c_name], c_decl.type);
        }
    }, [m_params, m_sel]);

    // leaving the planning page unmounts this view — its ghosts have no
    // other owner (they deliberately survive the editor's fn_clearAll)
    useEffect(() => () => js_opMapEditor.fn_clearTemplatePreview(), []);

    const fn_onLoaded = useCallback((p_payload) => {
        const c_list = fn_listPayload(p_payload, m_rqList.current);
        if (c_list !== null) {
            m_rqList.current = null;
            setCloudLoading(false);
            if (c_list.error !== undefined) setError(c_list.error);
            else setRows(c_list.rows);
            return;
        }
        const c_row = fn_rowPayload(p_payload, m_rqLoad.current);
        if (c_row === null) return;
        m_rqLoad.current = null;
        if (c_row.error !== undefined) { setError(c_row.error); return; }
        // the loaded document must be a valid de.template/1
        const c_chk = fn_validateTemplate(c_row.doc);
        if (c_chk.ok !== true || c_chk.template === undefined) {
            setError(`template '${c_row.name ?? c_row.missionId}': `
                + c_chk.errors.map((e) => e.path + ' — ' + e.message).join('; '));
            return;
        }
        setUserDocs((prev) => ({ ...prev, [c_row.missionId]: c_chk.template }));
        const c_entry = fn_entry(c_chk.template, 'user',
            m_rows.find((r) => r.missionId === c_row.missionId));
        setSel(c_entry);
        setParams(fn_seedParams(c_chk.template));
    }, [m_rows]);

    const fn_selectEntry = useCallback((p_e) => {
        setError(null);
        setNotice(null);
        setBadParams(new Set());
        setCustom(false);
        js_opMapEditor.fn_clearTemplatePreview();   // a previous ghost is stale
        if (p_e.stub === true) {
            // fetch the full document before preview/insert
            const c_rq = fn_loadTemplate(p_e.cloudId);
            if (c_rq === null) { setError(fn_T('tplOffline', 'offline — cloud templates unavailable')); return; }
            m_rqLoad.current = c_rq;
            return;
        }
        setSel(p_e);
        setParams(fn_seedParams(p_e.tpl));
        setRole(p_e.tpl.kind === 'mission' ? (p_e.tpl.role ?? '') : '');
    }, []);

    /* ------------------------- insert / create -------------------------- */

    const fn_insert = () => {
        if (m_sel === null) return;
        const c_tpl = m_sel.tpl;
        if (c_tpl.kind === 'mission') {
            if (c_op === null) {
                setError(fn_T('tplNoOp', 'no operation loaded — create or load one first'));
                return;
            }
            const c_r = fn_insertMissionTemplate(c_op, c_tpl, fn_fitPolyParams(c_tpl, m_params),
                { role: c_selRole !== '' ? c_selRole : undefined });
            if (c_r.ok !== true) {
                setError(c_r.errors.map((e) => (e.path !== '' ? e.path + ' — ' : '') + e.message).join('\n'));
                setNotice(null);
                setBadParams(fn_flagParams(c_r.errors));
                return;
            }
            js_opStore.fn_dispatch({ type: 'commit', op: c_r.op });
            js_opStore.fn_dispatch({
                type: 'select', selection: { role: c_r.role, mission: c_r.mission },
            });
            js_opMapEditor.fn_clearTemplatePreview();
            setError(null);
            setBadParams(new Set());
            setNotice(fn_T('tplInserted', "inserted '{{id}}' as {{mission}} into {{role}}",
                { id: c_tpl.id, mission: c_r.mission, role: c_r.role }));
        } else {
            const fn_create = () => {
                const c_r = fn_newOperationFromTemplate(c_tpl, fn_fitPolyParams(c_tpl, m_params));
                if (c_r.ok !== true) {
                    setError(c_r.errors.map((e) => (e.path !== '' ? e.path + ' — ' : '') + e.message).join('\n'));
                    setNotice(null);
                    setBadParams(fn_flagParams(c_r.errors));
                    return;
                }
                js_opStore.fn_dispatch({ type: 'newFromTemplate', op: c_r.op, name: c_tpl.id });
                js_opMapEditor.fn_clearTemplatePreview();
                setError(null);
                setBadParams(new Set());
                setNotice(fn_T('tplCreated', "new operation '{{id}}' created", { id: c_tpl.id }));
            };
            if (c_op !== null && c_state.dirty === true) {
                fn_do_modal_confirmation(
                    fn_T('tplNewTitle', 'Replace operation'),
                    fn_T('tplNewConfirm',
                        'Replace the current operation? Unsaved changes are lost.'),
                    (p_ok) => { if (p_ok === true) fn_create(); },
                    'YES', 'bg-warning txt-theme-aware');
                return;
            }
            fn_create();
        }
    };

    /** the pinned Custom operation card: select it, nothing created yet. */
    const fn_selectCustom = () => {
        setError(null);
        setNotice(null);
        setBadParams(new Set());
        setSel(null);
        setCustom(true);
        js_opMapEditor.fn_clearTemplatePreview();
    };

    /** start a blank operation — roles and missions are added on the Map tab. */
    const fn_createCustom = () => {
        const c_name = m_customName.trim().toLowerCase();
        if (!C_RE_OP_NAME.test(c_name)) {
            setError(fn_T('libCustomBadName',
                'use letters, digits and _ ; start with a letter'));
            setNotice(null);
            return;
        }
        const fn_create = () => {
            const c_r = js_opStore.fn_dispatch({ type: 'newFromTemplate', name: c_name });
            if (c_r.ok !== true) {
                setError(c_r.errors.map((e) => e.message).join('\n'));
                setNotice(null);
                return;
            }
            setError(null);
            setNotice(fn_T('tplCreated', "new operation '{{id}}' created", { id: c_name }));
            p_props.p_onSwitchTab?.('map');
        };
        if (c_op !== null && c_state.dirty === true) {
            fn_do_modal_confirmation(
                fn_T('tplNewTitle', 'Replace operation'),
                fn_T('tplNewConfirm',
                    'Replace the current operation? Unsaved changes are lost.'),
                (p_ok) => { if (p_ok === true) fn_create(); },
                'YES', 'bg-warning txt-theme-aware');
            return;
        }
        fn_create();
    };

    /* ----------------------------- render ------------------------------- */

    return (
        <div data-role="library-view" className="mt-1" style={{ fontSize: '13px' }}>
            <EventBridge eventName={js_event.EE_Mission_Loaded} onEvent={fn_onLoaded} />

            {/* toolbar: search / tags / fit / source */}
            <div className="d-flex flex-wrap align-items-center gap-1 px-2" data-role="lib-toolbar">
                <input type="text" className="form-control form-control-sm" style={{ width: '200px' }}
                    data-role="lib-search" placeholder={fn_T('libSearch', 'search templates…')}
                    title={fn_T('libSearchTip', 'id, title, description, tags')}
                    value={m_search} onChange={(e) => setSearch(e.target.value)} />
                <select className="form-select form-select-sm" style={{ width: 'auto' }}
                    data-role="lib-tag" value={m_tag} title={fn_T('libTagTip', 'filter by tag')}
                    onChange={(e) => setTag(e.target.value)}>
                    <option value="">{fn_T('libAllTags', 'all tags')}</option>
                    {c_tags.map((t) => <option key={'t' + t} value={t}>{t}</option>)}
                </select>
                <select className="form-select form-select-sm" style={{ width: 'auto' }}
                    data-role="lib-src" value={m_src} title={fn_T('libSrcTip', 'template source')}
                    onChange={(e) => setSrc(e.target.value)}>
                    <option value="all">{fn_T('libSrcAll', 'all sources')}</option>
                    <option value="builtin">{fn_T('libSrcBuiltin', 'built-in')}</option>
                    <option value="user">{fn_T('libSrcUser', 'my templates')}</option>
                </select>
                <label className="form-check-label ms-1 txt-theme-aware" style={{ fontSize: '12px' }}
                    title={fn_T('libFitTip', 'vehicle class + needs vs the selected role')}>
                    <input type="checkbox" className="form-check-input me-1" data-role="lib-fits"
                        checked={m_fitsOnly} onChange={(e) => setFitsOnly(e.target.checked)} />
                    {fn_T('libFits', 'fits selected role')}
                </label>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0 ms-auto"
                    data-role="lib-refresh" title={fn_T('libRefreshTip', 'reload my cloud templates')}
                    onClick={fn_refresh}
                    disabled={m_cloudLoading}>
                    {m_cloudLoading ? '…' : fn_T('libRefresh', 'Refresh')}
                </button>
                <button type="button" className="btn btn-outline-info btn-sm py-0"
                    data-role="lib-save-op" disabled={c_op === null}
                    title={fn_T('libSaveOpTip', 'save the current operation as a template')}
                    onClick={() => setSaveOp(true)}>
                    {fn_T('libSaveOp', 'Save op as template')}
                </button>
            </div>

            {m_saveOp === true && c_op !== null && (
                <ClssSaveTemplateDialog
                    p_kind="operation" p_body={c_op}
                    p_onClose={() => setSaveOp(false)}
                    p_onSaved={() => { setSaveOp(false); fn_refresh(); }} />)}

            <div className="d-flex gap-2 mt-1" data-role="lib-body">
                {/* catalog list */}
                <div className="flex-grow-0" style={{ width: '300px', maxHeight: '60vh', overflowY: 'auto' }}
                    data-role="lib-list">
                    <div className={'border rounded p-1 mb-1 ' + (m_custom ? 'border-info' : 'border-secondary')}
                        data-role="lib-custom" role="button" tabIndex={0}
                        style={{ cursor: 'pointer', fontSize: '12px' }}
                        onClick={fn_selectCustom}
                        onKeyDown={(ev) => { if (ev.key === 'Enter') fn_selectCustom(); }}>
                        <strong className="txt-theme-aware">{fn_T('libCustomTitle', 'Custom operation')}</strong>
                        <div className="text-muted" style={{ fontSize: '11px' }}>
                            {fn_T('libCustomDesc', 'start blank and build your own')}</div>
                    </div>
                    {c_visible.length === 0 && (
                        <p className="text-muted" data-role="lib-empty">
                            {fn_T('libEmpty', 'no templates match')}</p>)}
                    {c_visible.map((e) => {
                        const c_sel = m_sel !== null && m_sel.tpl.id === e.tpl.id && m_sel.source === e.source;
                        const c_fit = e.tpl.kind === 'mission'
                            ? fn_templateFits(e.tpl, c_fitTarget) : { fit: true, reasons: [] };
                        const c_op = c_opInfo.get(e.tpl.id);
                        const c_fleetBad = (c_op?.fit !== null && c_op?.fit !== undefined)
                            ? Object.values(c_op.fit.roles)
                                .flatMap((r) => r.reasons).filter((r) => !r.ok)
                            : [];
                        return (
                            <div key={e.source + ':' + (e.cloudId ?? e.tpl.id)}
                                className={'border rounded p-1 mb-1 '
                                    + (c_sel ? 'border-info' : 'border-secondary')}
                                data-role="lib-card" data-tpl={e.tpl.id} data-source={e.source}
                                role="button" tabIndex={0}
                                style={{ cursor: 'pointer', fontSize: '12px' }}
                                onClick={() => fn_selectEntry(e)}
                                onKeyDown={(ev) => { if (ev.key === 'Enter') fn_selectEntry(e); }}>
                                <div className="d-flex align-items-center gap-1">
                                    <strong className="txt-theme-aware">{e.tpl.title}</strong>
                                    <span className={'badge ' + (e.tpl.kind === 'mission' ? 'bg-primary' : 'bg-purple text-light')}
                                        style={e.tpl.kind === 'operation' ? { background: '#6f42c1' } : undefined}
                                        data-role="lib-kind">{e.tpl.kind}</span>
                                    {e.source === 'user' && (
                                        <span className="badge bg-success" data-role="lib-user"
                                            title={fn_T('libUserTip', 'my cloud template')}>☁ v{e.ver}</span>)}
                                </div>
                                <div className="text-muted" style={{ fontSize: '11px' }}>{e.tpl.id}</div>
                                {(e.tpl.tags ?? []).length > 0 && (
                                    <div className="d-flex flex-wrap gap-1 mt-1">
                                        {e.tpl.tags.map((t) => (
                                            <span key={'tg' + t} className="badge bg-dark border border-secondary text-muted">{t}</span>))}
                                    </div>)}
                                {(e.tpl.needs ?? []).length > 0 && (
                                    <div className="text-muted" style={{ fontSize: '11px' }}>
                                        {fn_T('libNeeds', 'needs')} {e.tpl.needs.join(', ')}</div>)}
                                {e.tpl.kind === 'mission' && c_fit.fit !== true && (
                                    <div className="text-warning" style={{ fontSize: '11px' }}
                                        data-role="lib-unfit"
                                        title={c_fit.reasons.map((r) => r.code + (r.detail !== undefined ? `: ${r.detail}` : '')).join('; ')}>
                                        {fn_T('libNoFit', "doesn't fit the selected role")}</div>)}
                                {e.tpl.kind === 'operation' && c_op?.summary !== null
                                    && c_op?.summary !== undefined && c_op.summary !== '' && (
                                    <div className="text-muted" style={{ fontSize: '11px' }}
                                        data-role="lib-roles">{c_op.summary}</div>)}
                                {e.tpl.kind === 'operation' && c_op?.fit !== null
                                    && c_op?.fit !== undefined && (
                                    <div style={{ fontSize: '11px' }} data-role="lib-fleet-fit"
                                        title={c_fleetBad.map((r) => r.text).join('\n')}>
                                        {c_op.fit.fits === true
                                            ? <span className="badge bg-success">
                                                {fn_T('libFleetFit', 'fits your fleet')}</span>
                                            : <span className="badge bg-warning text-dark">
                                                {c_fleetBad.length > 0
                                                    ? c_fleetBad[0].text
                                                    : fn_T('libFleetMiss', "doesn't fit your fleet")}</span>}
                                    </div>)}
                            </div>
                        );
                    })}
                </div>

                {/* detail: preview + params + insert */}
                <div className="flex-grow-1 border border-secondary rounded p-2" data-role="lib-detail">
                    {m_custom === true ? (<>
                        <strong className="txt-theme-aware">{fn_T('libCustomTitle', 'Custom operation')}</strong>
                        <div className="text-muted" style={{ fontSize: '12px' }}>
                            {fn_T('libCustomHelp', 'creates an empty operation — then add roles and draw missions on the Map tab')}</div>
                        <div className="d-flex align-items-center gap-1 mt-2">
                            <span className="text-muted" style={{ width: '140px', fontSize: '11px' }}>
                                {fn_T('libCustomName', 'Operation name')}</span>
                            <input type="text" className="form-control form-control-sm" data-role="lib-custom-name"
                                value={m_customName} onChange={(e) => setCustomName(e.target.value)} />
                        </div>
                        {m_error !== null && (
                            <pre className="text-danger mt-1 mb-0" data-role="lib-error"
                                style={{ whiteSpace: 'pre-wrap', fontSize: '11px' }}>{m_error}</pre>)}
                        {m_notice !== null && (
                            <div className="text-success mt-1" data-role="lib-notice"
                                style={{ fontSize: '12px' }}>{m_notice}</div>)}
                        <button type="button" className="btn btn-info btn-sm mt-2"
                            data-role="lib-custom-create" onClick={fn_createCustom}>
                            {fn_T('libNewOp', 'New operation')}
                        </button>
                    </>) : m_sel === null ? (
                        <p className="text-muted" data-role="lib-hint">
                            {fn_T('libHint', 'pick a template — mission templates insert into a role, operation templates start a new operation')}</p>
                    ) : (<>
                        <strong className="txt-theme-aware" data-role="lib-detail-title">{m_sel.tpl.title}</strong>
                        {m_sel.tpl.desc !== undefined && m_sel.tpl.desc !== '' && (
                            <div className="text-muted" style={{ fontSize: '12px' }}>{m_sel.tpl.desc}</div>)}
                        <ClssTemplatePreview p_tpl={m_sel.tpl} />

                        {/* parameter form */}
                        {Object.keys(m_sel.tpl.params ?? {}).length > 0 && (
                            <div className="mt-1" data-role="lib-params">
                                {Object.entries(m_sel.tpl.params).map(([name, p]) => (
                                    <div key={'pf' + name} className="d-flex align-items-center gap-1 mt-1">
                                        <span className="text-muted" style={{ width: '140px', fontSize: '11px' }}
                                            title={name}>{p.label ?? name}</span>
                                        <ClssParamField p_name={name} p_param={p}
                                            p_value={m_params[name]}
                                            p_invalid={m_badParams.has(name)}
                                            p_onChange={fn_setParam}
                                            p_onMapAction={fn_mapAction} />
                                    </div>))}
                            </div>)}

                        {/* role picker for mission inserts */}
                        {m_sel.tpl.kind === 'mission' && (
                            <div className="d-flex align-items-center gap-1 mt-2" data-role="lib-role-row">
                                <span className="text-muted" style={{ fontSize: '11px' }}>
                                    {fn_T('libIntoRole', 'into role')}</span>
                                <select className="form-select form-select-sm" style={{ width: 'auto' }}
                                    data-role="lib-role" value={c_selRole}
                                    onChange={(e) => setRole(e.target.value)}>
                                    {c_roles.map((r) => <option key={'lr' + r} value={r}>{r}</option>)}
                                    {c_selRole !== '' && !c_roles.includes(c_selRole) && (
                                        <option value={c_selRole}>{c_selRole} ({fn_T('libNewRole', 'new')})</option>)}
                                </select>
                            </div>)}

                        {m_error !== null && (
                            <pre className="text-danger mt-1 mb-0" data-role="lib-error"
                                style={{ whiteSpace: 'pre-wrap', fontSize: '11px' }}>{m_error}</pre>)}
                        {m_notice !== null && (
                            <div className="text-success mt-1" data-role="lib-notice"
                                style={{ fontSize: '12px' }}>{m_notice}</div>)}

                        <div className="mt-2 d-flex gap-1">
                            <button type="button" className="btn btn-info btn-sm"
                                data-role="lib-insert"
                                onClick={fn_insert}>
                                {m_sel.tpl.kind === 'mission'
                                    ? fn_T('libInsert', 'Insert into role')
                                    : fn_T('libNewOp', 'New operation')}
                            </button>
                            <button type="button" className="btn btn-outline-info btn-sm"
                                data-role="lib-preview"
                                title={fn_T('tplPreviewMapTip',
                                    'ghost the instantiated template on the map — nothing is committed yet')}
                                onClick={fn_preview}>
                                {fn_T('tplPreviewMap', 'Preview on map')}
                            </button>
                        </div>
                    </>)}
                </div>
            </div>
        </div>
    );
}

export default ClssLibraryView;
