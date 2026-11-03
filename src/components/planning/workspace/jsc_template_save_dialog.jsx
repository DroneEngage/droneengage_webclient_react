/**
 * TASK-P6-04 — ClssSaveTemplateDialog: "save as template" for a mission
 * (kind 'mission') or the whole loaded operation (kind 'operation').
 *
 * Collects id/title/desc/tags plus the leaf fields the author wants to
 * expose as parameters (fn_leafFields → checkbox + name), builds the
 * de.template/1 document with fn_makeTemplateDoc, then saves it to
 * cloud storage through js_templates (kind 'de_operation',
 * meta.template — the P1F-01 metadata row).
 *
 * Overwrite = versioning: when a cloud row already stores a template
 * with the same template_id the save reuses its missionId (same row,
 * server bumps the version) and meta.ver = old ver + 1; the document's
 * `ver` follows. Inserted copies carry {template_id, ver} in
 * mission.meta for traceability.
 *
 * Request correlation: m_rqList for the row listing (overwrite match),
 * m_rqSave for the save reply — both through EE_Mission_* like the
 * cloud mission dialog.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { EventBridge } from '../../../js/hooks/EventBridge.jsx';
import i18n from '../../../js/i18n.js';
import {
    fn_makeTemplateDoc, fn_leafFields, fn_validateTemplate,
} from '../../../js/core/mission/library/template';
import {
    fn_listTemplates, fn_saveTemplate, fn_templateMeta,
    fn_listPayload, fn_savedPayload,
} from '../../../js/plan/js_templates.js';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...p_opts });
}

const C_RE_ID = /^[a-z][a-z0-9_]*$/;

/**
 * p_body    — mission object (kind 'mission') or operation document.
 * p_kind    — 'mission' | 'operation'
 * p_role    — mission templates: the role this mission came from.
 * p_vehicle — mission templates: the role's vehicle class.
 * p_events  — mission templates: event declarations to carry.
 * p_onClose — fn() closes without saving.
 * p_onSaved — fn({missionId, doc, ver}) after a confirmed save.
 */
export function ClssSaveTemplateDialog(p_props) {
    const [m_id, setId] = useState('');
    const [m_title, setTitle] = useState('');
    const [m_desc, setDesc] = useState('');
    const [m_tags, setTags] = useState('');
    const [m_picks, setPicks] = useState({});   // leaf path -> param name ('' = not a param)
    const [m_rows, setRows] = useState([]);     // cloud rows for the overwrite match
    const [m_error, setError] = useState(null);
    const [m_saving, setSaving] = useState(false);
    const m_rqList = useRef(null);
    const m_rqSave = useRef(null);

    const c_leaves = fn_leafFields(p_props.p_body);
    const c_usedNames = new Set(Object.values(m_picks).filter((n) => n !== ''));
    const fn_suggestName = (p_path) => {
        const c_last = p_path.split(/[.[\]]/).filter(Boolean).pop() ?? 'p';
        const c_base = C_RE_ID.test(c_last) ? c_last : `p_${c_last.replace(/[^a-z0-9_]/gi, '') || '1'}`;
        let c_name = c_base;
        for (let i = 2; c_usedNames.has(c_name); ++i) c_name = `${c_base}_${i}`;
        return c_name;
    };

    useEffect(() => {
        // the overwrite match needs the template rows — metadata only
        m_rqList.current = fn_listTemplates();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Esc closes — keyboard operators expect it from a dialog-shaped panel
    useEffect(() => {
        const fn_onKey = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                p_props.p_onClose?.();
            }
        };
        window.addEventListener('keydown', fn_onKey);
        return () => window.removeEventListener('keydown', fn_onKey);
    }, [p_props]);

    const fn_onList = useCallback((p_payload) => {
        const c_r = fn_listPayload(p_payload, m_rqList.current);
        if (c_r === null) return;
        m_rqList.current = null;
        if (c_r.error !== undefined) return;   // the list is a convenience — save still works
        setRows(c_r.rows);
    }, []);

    const fn_onSaved = useCallback((p_payload) => {
        const c_r = fn_savedPayload(p_payload, m_rqSave.current);
        if (c_r === null) return;
        m_rqSave.current = null;
        setSaving(false);
        if (c_r.error !== undefined) { setError(c_r.error); return; }
        if (p_props.p_onSaved !== undefined) {
            p_props.p_onSaved({ missionId: c_r.missionId, version: c_r.version });
        } else if (p_props.p_onClose !== undefined) {
            p_props.p_onClose();
        }
    }, [p_props]);

    const fn_doSave = () => {
        const c_id = m_id.trim().toLowerCase();
        if (!C_RE_ID.test(c_id)) {
            setError(fn_T('tplIdBad', 'id must match [a-z][a-z0-9_]*'));
            return;
        }
        if (m_title.trim() === '') {
            setError(fn_T('tplTitleBad', 'a template needs a title'));
            return;
        }
        const c_params = {};
        for (const [path, name] of Object.entries(m_picks)) {
            const c_name = name.trim();
            if (c_name === '') continue;
            c_params[path] = c_name;
        }
        const c_made = fn_makeTemplateDoc(p_props.p_body, {
            kind: p_props.p_kind,
            id: c_id,
            title: m_title.trim(),
            desc: m_desc.trim() !== '' ? m_desc.trim() : undefined,
            tags: m_tags.split(',').map((t) => t.trim()).filter((t) => t !== ''),
            params: c_params,
            role: p_props.p_role,
            vehicle: p_props.p_vehicle,
            events: p_props.p_events,
        });
        if (c_made.ok !== true || c_made.doc === undefined) {
            setError(c_made.errors.map((e) => e.path + ' — ' + e.message).join('\n'));
            return;
        }
        const c_doc = c_made.doc;

        // overwrite match: a cloud row already storing this template id
        const c_row = m_rows.find((r) => r.meta?.template_id === c_id);
        const c_ver = ((c_row?.meta?.ver ?? 0) + 1);
        c_doc.ver = c_ver;
        const c_v = fn_validateTemplate(c_doc);
        if (c_v.ok !== true) {
            setError(c_v.errors.map((e) => e.path + ' — ' + e.message).join('\n'));
            return;
        }

        const c_rq = fn_saveTemplate(
            c_row?.missionId ?? null, m_title.trim(), c_doc, fn_templateMeta(c_doc, c_ver));
        if (c_rq === null) { setError(fn_T('tplOffline', 'offline — cloud save unavailable')); return; }
        m_rqSave.current = c_rq;
        setSaving(true);
        setError(null);
    };

    return (
        <div className="border border-info rounded p-2 mt-2" data-role="tpl-save-dialog"
            style={{ background: 'rgba(0,0,0,0.35)', fontSize: '12px' }}>
            <EventBridge eventName={js_event.EE_Mission_Loaded} onEvent={fn_onList} />
            <EventBridge eventName={js_event.EE_Mission_Saved} onEvent={fn_onSaved} />
            <strong className="txt-theme-aware" data-role="tpl-save-title">
                {fn_T('tplSaveTitle', p_props.p_kind === 'mission'
                    ? 'Save mission as template' : 'Save operation as template')}
            </strong>
            <div className="d-flex flex-wrap gap-1 mt-1">
                <input className="form-control form-control-sm" style={{ width: '180px' }}
                    data-role="tpl-id" placeholder={fn_T('tplId', 'template id')}
                    value={m_id} onChange={(e) => setId(e.target.value)} />
                <input className="form-control form-control-sm flex-grow-1" style={{ minWidth: '200px' }}
                    data-role="tpl-title" placeholder={fn_T('tplTitle', 'title')}
                    value={m_title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="d-flex flex-wrap gap-1 mt-1">
                <input className="form-control form-control-sm flex-grow-1" style={{ minWidth: '200px' }}
                    data-role="tpl-desc" placeholder={fn_T('tplDesc', 'description')}
                    value={m_desc} onChange={(e) => setDesc(e.target.value)} />
                <input className="form-control form-control-sm" style={{ width: '200px' }}
                    data-role="tpl-tags" placeholder={fn_T('tplTags', 'tags, comma separated')}
                    value={m_tags} onChange={(e) => setTags(e.target.value)} />
            </div>
            {c_leaves.length > 0 && (
                <div className="mt-1" data-role="tpl-params">
                    <div className="text-muted" style={{ fontSize: '11px' }}>
                        {fn_T('tplParamsTip', 'check fields to expose as {{params}} — the current value becomes the default')}
                    </div>
                    <div style={{ maxHeight: '180px', overflowY: 'auto' }}>
                        {c_leaves.map((l) => {
                            const c_checked = (m_picks[l.path] ?? '') !== '';
                            return (
                                <div key={'lf' + l.path} className="d-flex align-items-center gap-1">
                                    <input type="checkbox" data-role="tpl-leaf" data-path={l.path}
                                        checked={c_checked}
                                        onChange={(e) => setPicks({
                                            ...m_picks,
                                            [l.path]: e.target.checked ? fn_suggestName(l.path) : '',
                                        })} />
                                    <span className="text-muted" style={{ fontFamily: 'monospace' }}
                                        title={JSON.stringify(l.value)}>{l.path}</span>
                                    <span className="badge bg-secondary">{l.type}</span>
                                    {c_checked === true && (
                                        <input className="form-control form-control-sm" style={{ width: '140px' }}
                                            data-role="tpl-leaf-name" data-path={l.path}
                                            value={m_picks[l.path]}
                                            onChange={(e) => setPicks({ ...m_picks, [l.path]: e.target.value })} />)}
                                </div>
                            );
                        })}
                    </div>
                </div>)}
            {m_error !== null && (
                <pre className="text-danger mt-1 mb-0" data-role="tpl-save-error"
                    style={{ whiteSpace: 'pre-wrap', fontSize: '11px' }}>{m_error}</pre>)}
            <div className="d-flex gap-1 mt-1">
                <button type="button" className="btn btn-outline-info btn-sm"
                    data-role="tpl-save-go" disabled={m_saving}
                    onClick={fn_doSave}>
                    {m_saving ? fn_T('tplSaving', 'saving…') : fn_T('tplSaveGo', 'Save to cloud')}
                </button>
                <button type="button" className="btn btn-outline-secondary btn-sm"
                    data-role="tpl-save-cancel" onClick={p_props.p_onClose}>
                    {fn_T('tplCancel', 'Cancel')}
                </button>
            </div>
        </div>
    );
}

export default ClssSaveTemplateDialog;
