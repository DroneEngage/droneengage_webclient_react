/**
 * MP-0305 (AIM-D2a) — ClssAiImportDialog: paste/load an AI-authored
 * operation, optionally with a de.site/1 site file, then validate and
 * load into the workspace.
 *
 * Inline workspace dialog (the ClssSaveTemplateDialog pattern — not a
 * DialogHost registration). The gate is the standard pipeline: the op
 * text is parsed, run through validateOperation, and errors are shown
 * verbatim with their paths; NOTHING loads while invalid. When a site
 * file is supplied its places merge onto the op's declarations (site
 * supplies the geometry).
 *
 * MP-0306 (AIM-D2b) — the binding report: after the merge, every place
 * declaration is classified bound / missing / type-mismatch (site kind
 * ≠ declared kind, or the A2c resolve pass's E_PLACE_TYPE — the kind
 * does not fit a slot referencing it). A still-unbound declaration
 * becomes a placeholder: provisional geometry near the op anchor so it
 * paints on the map and the user drags it into place; D-0016 keeps the
 * load legal (unbound refs warn at validation) while PLC-001 keeps
 * deploy blocked until every placeholder is truly bound.
 *
 * MP-0339 (MR-D2) — the op file input also accepts .demission
 * packages: the requirements sheet (with a fit verdict against the
 * saved de.fleet/1 doc when one exists) renders BEFORE anything
 * loads; validate+load then runs the same pipeline on the package's
 * operation.json, so unbound places become placeholders exactly like
 * an AI import.
 */
import React from 'react';

import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { validateOperation } from '../../../js/core/mission/validate';
import { fn_parseSite } from '../../../js/core/mission/places/siteFile';
import { fn_resolvePlaces } from '../../../js/core/mission/places/resolve';
import { fn_placeGeometry } from '../../../js/core/mission/places/places';
import { fn_mapAnchorDefault } from '../../../js/core/mission/workspace/mapProjection';
import { fn_offset, fn_centroid } from '../../../js/core/mission/geo/geoCore';
import { js_leafletmap } from '../../../js/maps/js_leafletmap.js';
import i18n from '../../../js/i18n.js';
import { fn_do_modal_alert } from '../../../js/app/js_main.js';
import { js_aiBundleState, fn_fixupPrompt } from './jsc_ai_bundle.js';
import { fn_readDemission } from '../../../js/core/mission/package_file/demission';
import { fn_fitFleet } from '../../../js/core/mission/fleet/fit';
import { fn_savedFleet } from '../../../js/plan/js_templates.js';
import { fn_capNsIcon } from '../../../js/shared/js_cap_icons.js';

/* DE-0013 — the fix-up prompt text generator lives in jsc_ai_bundle.js
 * (the 'AI instructions' zip also packs it); re-exported for callers. */
export { fn_fixupPrompt } from './jsc_ai_bundle.js';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

/** Read a picked file into a state setter (same FileReader idiom). */
function fn_readInto(e, p_set) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';   // the same file must re-fire onChange — target.files is a live FileList, so grab the File first
    if (file === null || file === undefined) return;
    const reader = new FileReader();
    reader.onloadend = function (evt) {
        if (evt.target.readyState !== FileReader.DONE) return;
        p_set(new TextDecoder('utf-8').decode(evt.target.result));
    };
    reader.readAsArrayBuffer(file);
}

/**
 * MR-D2 — read the picked op file; a .demission package unpacks first
 * (fn_readDemission) so its requirements sheet can show before load —
 * the operation text fills the textarea, and the standard
 * validate+load pipeline applies unchanged.
 */
function fn_readOpFile(e, p_setText, p_setDemission) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file === null || file === undefined) return;
    const reader = new FileReader();
    reader.onloadend = function (evt) {
        if (evt.target.readyState !== FileReader.DONE) return;
        const c_bytes = new Uint8Array(evt.target.result);
        if (file.name.toLowerCase().endsWith('.demission')) {
            const c_read = fn_readDemission(c_bytes);
            p_setDemission({ name: file.name, read: c_read });
            p_setText(c_read.operation !== undefined
                ? JSON.stringify(c_read.operation, null, 2) : '');
            return;
        }
        p_setDemission(null);
        p_setText(new TextDecoder('utf-8').decode(c_bytes));
    };
    reader.readAsArrayBuffer(file);
}

/** the point a place's provisional geometry hangs off (hint home > op area centroid > map centre). */
function fn_homeAnchor(p_places, p_doc) {
    for (const c_name of Object.keys(p_places).sort()) {
        const c_place = p_places[c_name];
        if (c_place?.hint !== 'home' || c_place?.placeholder === true) continue;
        const c_g = fn_placeGeometry(c_place);
        if (c_g === null) continue;
        if (c_g.type === 'point') return [c_g.pos[0], c_g.pos[1]];
        if (c_g.type === 'circle') return [c_g.center[0], c_g.center[1]];
        return [c_g.points[0][0], c_g.points[0][1]];
    }
    const c_area = fn_mapAnchorDefault(p_doc);
    if (c_area !== null) return c_area;
    // op.area as a bound '@name' ref resolves to its place's centroid
    if (typeof p_doc?.area === 'string' && p_doc.area.startsWith('@')) {
        const c_p = p_places[p_doc.area.slice(1)];
        const c_g = (c_p !== null && typeof c_p === 'object'
            && c_p.placeholder !== true) ? fn_placeGeometry(c_p) : null;
        if (c_g !== null && Array.isArray(c_g.points)) return fn_centroid(c_g.points);
    }
    const c_c = js_leafletmap.m_Map?.getCenter();
    return (c_c !== null && c_c !== undefined) ? [c_c.lat, c_c.lng] : null;
}

/**
 * Provisional geometry for an unbound place: a small same-kind shape
 * near the anchor (index-spaced so placeholders do not stack), flagged
 * placeholder:true so validation/resolve/deploy all still treat it as
 * unbound — the operator drags it into position and drops the flag.
 */
function fn_placeholderGeom(p_kind, p_anchor, p_index) {
    const c_pt = fn_offset(p_anchor, (p_index * 72) % 360, 40 + p_index * 40);
    switch (p_kind) {
        case 'point':
            return { pos: c_pt };
        case 'circle':
            return { center: c_pt, radius_m: 40 };
        case 'polygon':
            return {
                points: [fn_offset(c_pt, 315, 30), fn_offset(c_pt, 45, 30),
                    fn_offset(c_pt, 135, 30), fn_offset(c_pt, 225, 30)],
            };
        default:
            return { points: [fn_offset(c_pt, 270, 25), fn_offset(c_pt, 90, 25)] };
    }
}

/** true when the parsed text is JSON but not a de.operation/2 document at all (an LLM that guessed the format). */
function fn_isForeignDoc(p_doc) {
    return p_doc !== null && typeof p_doc === 'object'
        && (p_doc.fileType !== 'de_operation' || p_doc.schema !== 'de.operation/2');
}

export class ClssAiImportDialog extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_text: '',
            m_siteText: null,
            /** MR-D2 — the picked .demission package {name, read:DemissionRead}. */
            m_demission: null,
            m_diags: [],
            m_report: null,
            m_foreign: false,
            m_copied: false,
        };
        this.m_opFileRef = React.createRef();
        this.m_siteFileRef = React.createRef();
        this.m_onKey = null;
        this.m_copyTimer = null;
    }

    componentDidMount() {
        // Esc closes — keyboard operators expect it from a dialog-shaped panel
        const me = this;
        this.m_onKey = (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); me.props.p_onClose?.(); }
        };
        window.addEventListener('keydown', this.m_onKey);
    }

    componentWillUnmount() {
        if (this.m_onKey !== null) {
            window.removeEventListener('keydown', this.m_onKey);
            this.m_onKey = null;
        }
        if (this.m_copyTimer !== null) {
            clearTimeout(this.m_copyTimer);
            this.m_copyTimer = null;
        }
    }

    fn_load() {
        const me = this;
        const m_text = this.state.m_text;
        const m_siteText = this.state.m_siteText;
        const c_diags = [];
        let c_doc = null;
        try {
            c_doc = JSON.parse(m_text);
        } catch (e) {
            c_diags.push({ path: '', message: `operation is not valid JSON — ${e.message}` });
        }
        const c_report = [];
        const c_foreign = fn_isForeignDoc(c_doc);
        this.setState({ m_foreign: c_foreign });
        js_aiBundleState.foreign = c_foreign;   // DE-0013 — for the AI-instructions zip
        if (c_doc !== null) {
            // the site is merged BEFORE validation: a bound place can fix
            // errors the authored doc alone raises (launch.area 'op.area'
            // needs a declared area — an unbound '@yard' fails it before
            // the site ever gets to bind)
            let c_site = null;
            if (m_siteText !== null && m_siteText !== '') {
                const c_res = fn_parseSite(m_siteText);
                for (const d of c_res.errors) c_diags.push({ ...d, level: 'error' });
                for (const d of c_res.warnings) c_diags.push({ ...d, level: 'warning' });
                if (c_res.ok === true) c_site = c_res.site;
            }
            if (c_diags.some((d) => d.level !== 'warning')) {
                this.setState({ m_diags: c_diags, m_report: null });
                js_aiBundleState.diags = c_diags;
                return;   // unparsable site — nothing loads
            }
            // the site supplies geometry: merge each site place over
            // the same-name declaration (or add it) — UNLESS the site
            // kind differs from the declared kind the refs were
            // authored against; that is a type mismatch, not a bind
            const c_places = { ...(c_doc.places ?? {}) };
            const c_status = {};
            for (const c_name of Object.keys(c_site?.places ?? {})) {
                const c_decl = c_places[c_name];
                const c_entry = c_site.places[c_name];
                if (c_decl !== undefined && c_decl.type !== c_entry.type) {
                    c_status[c_name] = {
                        status: 'mismatch',
                        detail: `site supplies a ${c_entry.type} but the op declares a ${c_decl.type}`,
                    };
                    continue;
                }
                const c_merged = { ...(c_decl ?? {}), ...c_entry };
                // a site bind is a real bind — a placeholder flag on the
                // declaration (re-import of an unbound import) must not
                // survive it, or resolve/deploy still treat it unbound
                delete c_merged.placeholder;
                c_places[c_name] = c_merged;
                c_status[c_name] = { status: 'bound', detail: 'bound from the site file' };
            }
            for (const c_name of Object.keys(c_places)) {
                if (c_status[c_name] !== undefined) continue;
                const c_decl = c_places[c_name];
                const c_bound = c_decl?.placeholder !== true
                    && c_decl !== null && typeof c_decl === 'object'
                    && fn_placeGeometry(c_decl) !== null;
                c_status[c_name] = c_bound
                    ? { status: 'bound', detail: 'geometry in the operation' }
                    : { status: 'missing', detail: 'no geometry — a placeholder was dropped near the anchor; move it into position' };
            }
            if (Object.keys(c_places).length > 0) {
                c_doc = { ...c_doc, places: c_places };
            }
            const c_v = validateOperation(c_doc);
            for (const d of c_v.errors) c_diags.push({ ...d, level: 'error' });
            for (const d of c_v.warnings) c_diags.push({ ...d, level: 'warning' });
            if (c_v.ok === true && Object.keys(c_places).length > 0) {
                // the A2c resolve pass is the ref-level cross-check:
                // E_PLACE_TYPE means a declared kind does not fit a
                // slot referencing it (unfixable by binding — the
                // declaration kind is wrong); E_PLACE_UNBOUND agrees
                // with 'missing'
                const c_res2 = fn_resolvePlaces(c_doc);
                for (const d of c_res2.warnings) {
                    c_diags.push({ ...d, level: 'warning' });
                }
                for (const d of c_res2.errors) {
                    const c_m = /place '(@[a-z][a-z0-9_]*)'/.exec(d.message);
                    const c_name = (c_m !== null) ? c_m[1].slice(1) : null;
                    if (c_name === null || c_status[c_name] === undefined) continue;
                    if (d.message.includes('E_PLACE_TYPE')) {
                        c_status[c_name] = { status: 'mismatch', detail: d.message };
                    }
                }
                // missing/mismatched declarations become map-visible
                // placeholders near the op anchor — a self-bound
                // declaration keeps its own geometry (a mismatch row
                // only flags that the site disagreed)
                const c_anchor = fn_homeAnchor(c_places, c_doc);
                let c_i = 0;
                for (const c_name of Object.keys(c_status)) {
                    if (c_status[c_name].status === 'bound') continue;
                    const c_decl = c_places[c_name];
                    const c_hasGeom = (c_decl !== null && typeof c_decl === 'object')
                        && fn_placeGeometry(c_decl) !== null;
                    if (c_decl?.placeholder !== true && c_hasGeom) continue;
                    const c_geom = (c_anchor !== null && !c_hasGeom)
                        ? fn_placeholderGeom(c_decl.type, c_anchor, c_i)
                        : {};
                    c_places[c_name] = { ...c_decl, ...c_geom, placeholder: true };
                    c_i += 1;
                }
                c_doc = { ...c_doc, places: c_places };
                for (const c_name of Object.keys(c_status).sort()) {
                    c_report.push({
                        name: c_name,
                        type: c_places[c_name]?.type ?? '?',
                        ...c_status[c_name],
                    });
                }
            }
        }
        if (c_diags.some((d) => d.level !== 'warning')) {
            this.setState({ m_diags: c_diags, m_report: null });
            js_aiBundleState.diags = c_diags;
            return;   // invalid — nothing loads
        }
        this.setState({ m_diags: c_diags });
        js_aiBundleState.diags = c_diags;   // DE-0013 — last result for the AI-instructions zip
        // validated — 'load' replaces the current op (an import is not
        // a merge into whatever happens to be open)
        js_opStore.fn_dispatch({
            type: 'load',
            op: c_doc,
            file: { name: 'ai import' },
            dirty: true,
        });
        // fully bound closes the dialog like before; anything else stays
        // open so the binding report is read against the map behind it
        if (c_report.length === 0 || c_report.every((r) => r.status === 'bound')) {
            me.props.p_onClose?.();
            return;
        }
        this.setState({ m_report: c_report });
    }

    fn_copyFixup() {
        const me = this;
        const fn_do = async () => {
            if (navigator.clipboard == null) {
                fn_do_modal_alert('Copy fix-up prompt', 'Clipboard is not available in this context (insecure origin or unsupported browser).');
                return;
            }
            try {
                await navigator.clipboard.writeText(fn_fixupPrompt(me.state.m_diags, me.state.m_foreign));
                me.setState({ m_copied: true });
                me.m_copyTimer = setTimeout(() => me.setState({ m_copied: false }), 1500);
            } catch {
                fn_do_modal_alert('Copy fix-up prompt', 'Could not copy the fix-up prompt to the clipboard.');
            }
        };
        fn_do();
    }

    /** MR-D2 — the picked package's sheet + fit vs the saved fleet. */
    fn_renderDemission() {
        const m_demission = this.state.m_demission;
        const c_read = m_demission.read;
        const c_sheet = c_read.requirements;
        const c_fleet = fn_savedFleet();
        const c_fit = (c_sheet !== undefined && c_fleet !== null)
            ? fn_fitFleet(c_sheet, c_fleet) : null;
        return (
            <div className="mt-1 border border-secondary rounded p-1"
                data-role="ai-import-req">
                <strong className="txt-theme-aware smaller2" data-role="ai-import-req-title">
                    {fn_T('aiImportReqTitle', "mission package '{{name}}' — requirements before import",
                        { name: m_demission.name })}</strong>
                {c_read.errors.map((err, i) => (
                    <div key={`dem-err${i}`} className="text-danger"
                        data-role="ai-import-req-err">{err}</div>))}
                {c_sheet !== undefined && Object.keys(c_sheet.roles).map((c_roleName) => {
                    const c_role = c_sheet.roles[c_roleName];
                    const c_roleFit = c_fit?.roles?.[c_roleName];
                    const c_caps = (c_role.capabilities ?? [])
                        .filter((cap) => cap.because.some((b) => b.what !== 'declared in role.requires'));
                    return (
                        <div key={`demr-${c_roleName}`} className="d-flex flex-wrap align-items-center gap-1 mt-1"
                            data-role="ai-import-req-role" data-role-name={c_roleName}>
                            <code className="txt-theme-aware">{c_roleName}</code>
                            <span className="text-muted smaller2">
                                {c_role.vehicle}{' ×'}{c_role.count.min === c_role.count.max
                                    ? c_role.count.min : `${c_role.count.min}-${c_role.count.max}`}
                            </span>
                            {c_caps.map((cap) => {
                                const c_icon = fn_capNsIcon(cap.ns);
                                return c_icon !== undefined
                                    ? <i key={cap.ns} className={`bi ${c_icon}`} title={cap.ns} />
                                    : <span key={cap.ns} className="badge bg-secondary">{cap.ns}</span>;
                            })}
                            {c_roleFit !== null && c_roleFit !== undefined && (
                                <span className={`badge ${c_roleFit.fit === true ? 'bg-success' : 'bg-warning text-dark'}`}
                                    data-role="ai-import-req-fit"
                                    title={(c_roleFit.reasons ?? []).filter((r) => !r.ok).map((r) => r.text).join('\n')}>
                                    {c_roleFit.fit === true
                                        ? fn_T('aiImportReqFit', 'fits your fleet')
                                        : fn_T('aiImportReqMiss', 'missing: {{what}}', {
                                            what: (c_roleFit.reasons.find((r) => !r.ok)?.text ?? ''),
                                        })}
                                </span>)}
                        </div>);
                })}
                {c_sheet !== undefined && Object.keys(c_sheet.places ?? {}).length > 0 && (
                    <div className="mt-1 text-muted smaller2" data-role="ai-import-req-places">
                        {fn_T('aiImportReqPlaces', 'places to draw')}: {Object.keys(c_sheet.places).join(', ')}
                    </div>)}
                {c_sheet !== undefined && (c_sheet.operator_duties ?? []).length > 0 && (
                    <div className="mt-1 text-muted smaller2" data-role="ai-import-req-duties">
                        {fn_T('aiImportReqDuties', 'operator duties')}: {c_sheet.operator_duties.map((d) => d.why).join(' · ')}
                    </div>)}
                {c_read.ok === true && (
                    <div className="mt-1 text-muted smaller2">
                        {fn_T('aiImportReqGo', 'read the sheet — validate + load continues with the normal import flow')}
                    </div>)}
            </div>
        );
    }

    render() {
        const { p_onClose } = this.props;
        const { m_text, m_siteText, m_demission, m_diags, m_report, m_foreign, m_copied } = this.state;

        return (
            <div className="border border-info rounded p-2 mt-1" data-role="ai-import-dialog"
                style={{ background: 'rgba(0,0,0,0.35)', fontSize: '12px' }}>
                <strong className="txt-theme-aware" data-role="ai-import-title">
                    {fn_T('aiImportTitle', 'Import AI mission')}</strong>
                {m_demission !== null && this.fn_renderDemission()}
                <div className="mt-1" data-role="ai-import-op">
                    <textarea className="form-control form-control-sm" rows={8}
                        data-role="ai-import-text"
                        placeholder={fn_T('aiImportTextTip', 'paste the de.operation/2 JSON here')}
                        value={m_text} onChange={(e) => { this.setState({ m_demission: null, m_text: e.target.value }); }} />
                </div>
                <div className="d-flex flex-wrap align-items-center gap-1 mt-1">
                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                        data-role="ai-import-op-file"
                        title={fn_T('aiImportOpFileTip', 'load a .deop/.json operation file or a .demission package')}
                        onClick={() => this.m_opFileRef.current?.click()}>
                        {fn_T('aiImportOpFile', 'op file…')}</button>
                    <button type="button" className="btn btn-outline-info btn-sm py-0"
                        data-role="ai-import-site-file"
                        title={fn_T('aiImportSiteFileTip', 'optional .desite site file — supplies place geometry')}
                        onClick={() => this.m_siteFileRef.current?.click()}>
                        {fn_T('aiImportSiteFile', 'site file…')}</button>
                    {m_siteText !== null && m_siteText !== '' && (
                        <span className="badge bg-secondary" data-role="ai-import-site-loaded">
                            {fn_T('aiImportSiteLoaded', 'site file attached')}</span>)}
                    <span className="flex-grow-1" />
                    <button type="button" className="btn btn-primary btn-sm py-0"
                        data-role="ai-import-load"
                        title={fn_T('aiImportLoadTip', 'validate and load into the workspace')}
                        onClick={() => this.fn_load()}>
                        {fn_T('aiImportLoad', 'validate + load')}</button>
                    <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                        data-role="ai-import-cancel"
                        onClick={p_onClose}>
                        {m_report !== null
                            ? fn_T('aiImportClose', 'close')
                            : fn_T('aiImportCancel', 'cancel')}</button>
                    <input type="file" accept=".deop,.demission,.json" className="hidden"
                        ref={this.m_opFileRef} data-role="ai-import-op-input"
                        onChange={(e) => fn_readOpFile(e,
                            (v) => this.setState({ m_text: v }),
                            (v) => this.setState({ m_demission: v }))} />
                    <input type="file" accept=".desite,.json" className="hidden"
                        ref={this.m_siteFileRef} data-role="ai-import-site-input"
                        onChange={(e) => fn_readInto(e, (v) => this.setState({ m_siteText: v }))} />
                </div>
                {m_foreign === true && m_diags.some((d) => d.level !== 'warning') && (
                    <div className="mt-1 text-danger fw-bold smaller2" data-role="ai-import-foreign">
                        {fn_T('aiImportForeign', 'This is not a de.operation/2 document — the AI most likely could not open the guide and guessed the format. Copy the fix-up prompt below and give it back to the AI.')}</div>)}
                {m_diags.some((d) => d.level !== 'warning') && (
                    <div className="mt-1" data-role="ai-import-fixup-row">
                        <button type="button" className="btn btn-sm btn-outline-info py-0"
                            data-role="ai-import-fixup"
                            title={fn_T('aiImportFixupTip', 'copy a prompt with these errors for the AI that wrote the operation')}
                            onClick={() => this.fn_copyFixup()}>
                            {m_copied === true ? fn_T('aiCopied', 'copied') : fn_T('aiImportFixup', 'copy fix-up prompt')}</button>
                    </div>)}
                {m_diags.length > 0 && (
                    <div className="mt-1" data-role="ai-import-diags"
                        style={{ maxHeight: '160px', overflowY: 'auto' }}>
                        {m_diags.map((d, i) => (
                            <div key={`aid${i}`}
                                className={d.level === 'warning' ? 'text-warning' : 'text-danger'}
                                data-role="ai-import-diag">
                                {(d.path !== '' ? `${d.path} — ` : '') + d.message}</div>))}
                    </div>)}
                {m_report !== null && (
                    <div className="mt-1" data-role="ai-import-bind-report">
                        <strong className="txt-theme-aware smaller2" data-role="ai-import-bind-title">
                            {fn_T('aiImportBindTitle', 'place binding — move each placeholder into position on the map')}</strong>
                        {m_report.map((r) => (
                            <div key={`aib-${r.name}`}
                                className="d-flex align-items-center gap-1 mt-1"
                                data-role="ai-import-bind-row" data-place={r.name}
                                data-status={r.status}>
                                <span className={`badge ${
                                    r.status === 'bound' ? 'bg-success'
                                        : r.status === 'missing' ? 'bg-warning text-dark'
                                            : 'bg-danger'}`}
                                    data-role="ai-import-bind-status">
                                    {fn_T(`aiImportBind.${r.status}`, r.status)}</span>
                                <code className="txt-theme-aware">@{r.name}</code>
                                <span className="badge bg-secondary" data-role="ai-import-bind-type">
                                    {r.type}</span>
                                <span className="text-muted smaller2 flex-grow-1"
                                    data-role="ai-import-bind-detail">
                                    {r.detail}</span>
                            </div>))}
                    </div>)}
            </div>
        );
    }
}

export default ClssAiImportDialog;
