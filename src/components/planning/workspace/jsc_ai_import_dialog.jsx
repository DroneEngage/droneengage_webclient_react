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
 * supplies the geometry — place BINDING into steps is D2b, not here).
 */
import React, { useRef, useState } from 'react';

import { js_opStore } from '../../../js/core/mission/workspace/opStore';
import { validateOperation } from '../../../js/core/mission/validate';
import { fn_parseSite } from '../../../js/core/mission/places/siteFile';
import i18n from '../../../js/i18n.js';

function fn_T(p_key, p_default) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key });
}

/** Read a picked file into a state setter (same FileReader idiom). */
function fn_readInto(e, p_set) {
    const files = e.target.files;
    e.target.value = '';   // the same file must re-fire onChange
    if (files === null || files === undefined || files.length === 0) return;
    const reader = new FileReader();
    reader.onloadend = function (evt) {
        if (evt.target.readyState !== FileReader.DONE) return;
        p_set(new TextDecoder('utf-8').decode(evt.target.result));
    };
    reader.readAsArrayBuffer(files[0]);
}

export function ClssAiImportDialog({ p_onClose }) {
    const [m_text, setText] = useState('');
    const [m_siteText, setSiteText] = useState(null);
    const [m_diags, setDiags] = useState([]);
    const m_opFileRef = useRef(null);
    const m_siteFileRef = useRef(null);

    const fn_load = () => {
        const c_diags = [];
        let c_doc = null;
        try {
            c_doc = JSON.parse(m_text);
        } catch (e) {
            c_diags.push({ path: '', message: `operation is not valid JSON — ${e.message}` });
        }
        if (c_doc !== null) {
            const c_v = validateOperation(c_doc);
            for (const d of c_v.errors) c_diags.push({ ...d, level: 'error' });
            for (const d of c_v.warnings) c_diags.push({ ...d, level: 'warning' });
            if (c_v.ok === true && m_siteText !== null && m_siteText !== '') {
                const c_site = fn_parseSite(m_siteText);
                for (const d of c_site.errors) c_diags.push({ ...d, level: 'error' });
                for (const d of c_site.warnings) c_diags.push({ ...d, level: 'warning' });
                if (c_site.ok === true) {
                    // the site supplies geometry: merge each site place
                    // over the same-name declaration (or add it)
                    const c_places = { ...(c_doc.places ?? {}) };
                    for (const c_name of Object.keys(c_site.site.places)) {
                        c_places[c_name] = {
                            ...(c_places[c_name] ?? {}),
                            ...c_site.site.places[c_name],
                        };
                    }
                    c_doc = { ...c_doc, places: c_places };
                }
            }
        }
        if (c_diags.some((d) => d.level !== 'warning')) {
            setDiags(c_diags);
            return;   // invalid — nothing loads
        }
        // validated — 'load' replaces the current op (an import is not
        // a merge into whatever happens to be open)
        js_opStore.fn_dispatch({
            type: 'load',
            op: c_doc,
            file: { name: 'ai import' },
            dirty: true,
        });
        p_onClose?.();
    };

    return (
        <div className="border border-info rounded p-2 mt-1" data-role="ai-import-dialog"
            style={{ background: 'rgba(0,0,0,0.35)', fontSize: '12px' }}>
            <strong className="txt-theme-aware" data-role="ai-import-title">
                {fn_T('aiImportTitle', 'Import AI mission')}</strong>
            <div className="mt-1" data-role="ai-import-op">
                <textarea className="form-control form-control-sm" rows={8}
                    data-role="ai-import-text"
                    placeholder={fn_T('aiImportTextTip', 'paste the de.operation/2 JSON here')}
                    value={m_text} onChange={(e) => setText(e.target.value)} />
            </div>
            <div className="d-flex flex-wrap align-items-center gap-1 mt-1">
                <button type="button" className="btn btn-outline-info btn-sm py-0"
                    data-role="ai-import-op-file"
                    title={fn_T('aiImportOpFileTip', 'load a .deop/.json operation file')}
                    onClick={() => m_opFileRef.current?.click()}>
                    {fn_T('aiImportOpFile', 'op file…')}</button>
                <button type="button" className="btn btn-outline-info btn-sm py-0"
                    data-role="ai-import-site-file"
                    title={fn_T('aiImportSiteFileTip', 'optional .desite site file — supplies place geometry')}
                    onClick={() => m_siteFileRef.current?.click()}>
                    {fn_T('aiImportSiteFile', 'site file…')}</button>
                {m_siteText !== null && m_siteText !== '' && (
                    <span className="badge bg-secondary" data-role="ai-import-site-loaded">
                        {fn_T('aiImportSiteLoaded', 'site file attached')}</span>)}
                <span className="flex-grow-1" />
                <button type="button" className="btn btn-primary btn-sm py-0"
                    data-role="ai-import-load"
                    title={fn_T('aiImportLoadTip', 'validate and load into the workspace')}
                    onClick={fn_load}>
                    {fn_T('aiImportLoad', 'validate + load')}</button>
                <button type="button" className="btn btn-outline-secondary btn-sm py-0"
                    data-role="ai-import-cancel"
                    onClick={p_onClose}>
                    {fn_T('aiImportCancel', 'cancel')}</button>
                <input type="file" accept=".deop,.json" className="hidden"
                    ref={m_opFileRef} data-role="ai-import-op-input"
                    onChange={(e) => fn_readInto(e, setText)} />
                <input type="file" accept=".desite,.json" className="hidden"
                    ref={m_siteFileRef} data-role="ai-import-site-input"
                    onChange={(e) => fn_readInto(e, setSiteText)} />
            </div>
            {m_diags.length > 0 && (
                <div className="mt-1" data-role="ai-import-diags"
                    style={{ maxHeight: '160px', overflowY: 'auto' }}>
                    {m_diags.map((d, i) => (
                        <div key={`aid${i}`}
                            className={d.level === 'warning' ? 'text-warning' : 'text-danger'}
                            data-role="ai-import-diag">
                            {(d.path !== '' ? `${d.path} — ` : '') + d.message}</div>))}
                </div>)}
        </div>
    );
}

export default ClssAiImportDialog;
