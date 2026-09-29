import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fn_checkParams } from '../../../js/core/mission/capRegistry';
import { js_leafletmap } from '../../../js/maps/js_leafletmap.js';

/**
 * TASK-P3-04 — generic capability action parameter form.
 *
 * Renders one row per param of a CapAction advert (or an untyped stub
 * hint, which shows a free text field):
 *   bool          → checkbox
 *   int / number  → number input with min/max/step and a unit suffix
 *   string        → text input
 *   enum          → select over `values`
 *   geo           → lat / lng / alt number fields + "pick on map"
 *   array/object  → JSON textarea (committed only when it parses)
 *   type list     → text input with scalar coercion
 * `desc` shows as a tooltip; required params are marked with '*'.
 * Inline errors come from fn_checkParams against the live `with`.
 *
 * props:
 *   p_action   — CapAction ({params?, desc?}) resolved via the registry
 *   p_value    — the action's `with` object (or undefined)
 *   p_onChange — called with the new `with` object on each edit
 *
 * No jQuery.
 */

/** coerce a free-text field to a scalar the type list accepts */
function fn_coerce(p_text, p_types) {
    if (p_text === '') return undefined;
    const t = p_types[0];
    if (t === 'int' || t === 'number') {
        const n = Number(p_text);
        return isFinite(n) ? n : p_text;
    }
    if (t === 'bool') return p_text === 'true' ? true : (p_text === 'false' ? false : p_text);
    // union/untyped: try JSON so "17" becomes a number, '"x"' a string
    if (t === undefined || p_types.length > 1 || t === 'string') {
        try { return JSON.parse(p_text); } catch (e) { /* not JSON — plain string */ }
        return p_text;
    }
    return p_text;
}

/** one param row's control, by type */
function ParamControl({ p_name, p_param, p_value, p_onValue, p_t }) {
    const types = p_param?.type === undefined ? []
        : (Array.isArray(p_param.type) ? p_param.type : [p_param.type]);
    const single = types.length === 1 ? types[0] : null;
    const [m_jsonDraft, setJsonDraft] = useState(null);
    const [m_jsonBad, setJsonBad] = useState(false);
    const [m_picking, setPicking] = useState(false);
    const cancelRef = useRef(null);
    useEffect(() => () => { if (cancelRef.current != null) cancelRef.current(); }, []);

    const emit = (v) => p_onValue(p_name, v);
    const inputCls = 'form-control form-control-sm txt-theme-aware bg-dark';
    const title = p_param?.desc;

    if (single === 'bool') {
        return (
            <input type="checkbox" className="form-check-input" data-role={`param-${p_name}`}
                title={title} checked={p_value === true}
                onChange={(e) => emit(e.target.checked)} />
        );
    }

    if (single === 'int' || single === 'number') {
        return (
            <React.Fragment>
                <input type="number" className={inputCls} style={{ width: '110px' }}
                    data-role={`param-${p_name}`} title={title}
                    step={single === 'int' ? 1 : 'any'}
                    min={p_param?.min} max={p_param?.max}
                    value={p_value === undefined || p_value === null ? '' : p_value}
                    onChange={(e) => emit(e.target.value === '' ? undefined : Number(e.target.value))} />
                {p_param?.unit != null && <span className="text-muted">{p_param.unit}</span>}
            </React.Fragment>
        );
    }

    if (single === 'string') {
        return (
            <input type="text" className={inputCls} data-role={`param-${p_name}`} title={title}
                value={p_value === undefined || p_value === null ? '' : String(p_value)}
                onChange={(e) => emit(e.target.value)} />
        );
    }

    if (single === 'enum') {
        const values = p_param?.values ?? [];
        return (
            <select className="form-select form-select-sm w-auto txt-theme-aware bg-dark"
                data-role={`param-${p_name}`} title={title}
                value={p_value === undefined ? '' : String(p_value)}
                onChange={(e) => {
                    const raw = values.find((v) => String(v) === e.target.value);
                    emit(e.target.value === '' ? undefined : raw);
                }}>
                <option value=""></option>
                {values.map((v, i) => <option key={i} value={String(v)}>{String(v)}</option>)}
            </select>
        );
    }

    if (single === 'geo') {
        const geo = Array.isArray(p_value) ? p_value : [];
        const setPart = (i, raw) => {
            const next = [geo[0], geo[1], geo[2]];
            next[i] = raw === '' ? undefined : Number(raw);
            emit(next);
        };
        const pick = () => {
            if (js_leafletmap.m_Map == null) return;
            setPicking(true);
            cancelRef.current = js_leafletmap.fn_pickMapPoint((pt) => {
                emit([pt.lat, pt.lng, geo[2] ?? 0]);
                setPicking(false);
                cancelRef.current = null;
            });
            if (cancelRef.current == null) setPicking(false);
        };
        return (
            <React.Fragment>
                <input type="number" className={inputCls} style={{ width: '90px' }} step="any"
                    data-role={`param-${p_name}-lat`} placeholder={p_t('lat')} title={title}
                    value={geo[0] === undefined ? '' : geo[0]} onChange={(e) => setPart(0, e.target.value)} />
                <input type="number" className={inputCls} style={{ width: '90px' }} step="any"
                    data-role={`param-${p_name}-lng`} placeholder={p_t('lng')} title={title}
                    value={geo[1] === undefined ? '' : geo[1]} onChange={(e) => setPart(1, e.target.value)} />
                <input type="number" className={inputCls} style={{ width: '70px' }} step="any"
                    data-role={`param-${p_name}-alt`} placeholder={p_t('alt')} title={title}
                    value={geo[2] === undefined ? '' : geo[2]} onChange={(e) => setPart(2, e.target.value)} />
                <button type="button" className="btn btn-outline-info btn-sm"
                    data-role={`param-${p_name}-pick`} title={p_t('pickHint')}
                    disabled={js_leafletmap.m_Map == null || m_picking}
                    onClick={pick}>{m_picking ? '…' : p_t('pickOnMap')}</button>
            </React.Fragment>
        );
    }

    if (single === 'array' || single === 'object') {
        const draft = m_jsonDraft !== null ? m_jsonDraft
            : (p_value === undefined ? '' : JSON.stringify(p_value, null, 1));
        return (
            <div className="flex-grow-1">
                <textarea className={inputCls} rows={2} data-role={`param-${p_name}`} title={title}
                    value={draft}
                    onChange={(e) => {
                        const text = e.target.value;
                        setJsonDraft(text);
                        try {
                            const parsed = JSON.parse(text);
                            setJsonBad(false);
                            emit(parsed);
                        } catch (ex) {
                            setJsonBad(true);
                        }
                    }} />
                {m_jsonBad && <div className="text-danger" data-role={`param-${p_name}-jsonerr`}>{p_t('invalidJson')}</div>}
            </div>
        );
    }

    // union or untyped — free text with scalar coercion
    return (
        <input type="text" className={inputCls} data-role={`param-${p_name}`} title={title}
            value={p_value === undefined || p_value === null ? '' : String(p_value)}
            onChange={(e) => emit(fn_coerce(e.target.value, types))} />
    );
}

export function ClssCapParamForm({ p_action, p_value, p_onChange }) {
    const { t } = useTranslation('capForm');
    const params = p_action?.params ?? {};
    const names = Object.keys(params);
    const errors = fn_checkParams(p_action ?? {}, p_value).errors;
    const value = (p_value !== null && typeof p_value === 'object') ? p_value : {};

    if (names.length === 0) {
        return <div className="text-muted" data-role="capform-empty">{t('noParams')}</div>;
    }

    const onValue = (name, v) => {
        const next = { ...value };
        if (v === undefined) delete next[name];
        else next[name] = v;
        p_onChange(next);
    };

    const errOf = (name) => errors.filter((e) => e.path === name || e.path.startsWith(name + '.') || e.path.startsWith(name + '['));

    return (
        <div data-role="cap-param-form" style={{ fontSize: '12px' }}>
            {names.map((name) => {
                const param = params[name];
                const required = param?.optional !== true && param?.default === undefined;
                const fieldErrors = errOf(name);
                return (
                    <div key={name} className="mb-1" data-role={`row-${name}`}>
                        <div className="d-flex flex-wrap align-items-center gap-1">
                            <span className={'txt-theme-aware' + (fieldErrors.length > 0 ? ' text-danger' : '')}
                                style={{ minWidth: '90px' }} title={param?.desc}>
                                {name}{required && <span className="text-danger" title={t('required')}> *</span>}
                            </span>
                            <ParamControl p_name={name} p_param={param}
                                p_value={value[name]} p_onValue={onValue} p_t={t} />
                        </div>
                        {fieldErrors.map((e, i) => (
                            <div key={i} className="text-danger" data-role="param-error"
                                style={{ marginLeft: '92px' }}>{`${e.path}: ${e.message}`}</div>
                        ))}
                    </div>
                );
            })}
            {errors.filter((e) => !names.some((n) => e.path === n || e.path.startsWith(n + '.') || e.path.startsWith(n + '[')))
                .map((e, i) => (
                    <div key={'extra' + i} className="text-danger" data-role="param-error">{`${e.path}: ${e.message}`}</div>
                ))}
        </div>
    );
}

export default ClssCapParamForm;
