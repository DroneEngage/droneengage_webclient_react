import React from 'react';
import { withTranslation } from 'react-i18next';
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

const c_inputCls = 'form-control form-control-sm txt-theme-aware bg-dark';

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
class ClssCapParamControl extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_jsonDraft: null, m_jsonBad: false, m_picking: false };
        this.m_cancelPick = null;
    }

    componentWillUnmount() {
        if (this.m_cancelPick != null) this.m_cancelPick();
    }

    fn_emit(p_v) {
        this.props.p_onValue(this.props.p_name, p_v);
    }

    fn_types() {
        const c_type = this.props.p_param?.type;
        if (c_type === undefined) return [];
        return Array.isArray(c_type) ? c_type : [c_type];
    }

    fn_pick(p_geo) {
        if (js_leafletmap.m_Map == null) return;
        this.setState({ m_picking: true });
        this.m_cancelPick = js_leafletmap.fn_pickMapPoint((pt) => {
            this.fn_emit([pt.lat, pt.lng, p_geo[2] ?? 0]);
            this.m_cancelPick = null;
            this.setState({ m_picking: false });
        });
        if (this.m_cancelPick == null) this.setState({ m_picking: false });
    }

    fn_onJsonChange(p_text) {
        this.setState({ m_jsonDraft: p_text });
        try {
            const c_parsed = JSON.parse(p_text);
            this.setState({ m_jsonBad: false });
            this.fn_emit(c_parsed);
        } catch (ex) {
            this.setState({ m_jsonBad: true });
        }
    }

    fn_renderBool(p_title) {
        return (
            <input type="checkbox" className="form-check-input" data-role={`param-${this.props.p_name}`}
                title={p_title} checked={this.props.p_value === true}
                onChange={(e) => this.fn_emit(e.target.checked)} />
        );
    }

    fn_renderNumber(p_title, p_single) {
        const p_name = this.props.p_name;
        const p_param = this.props.p_param;
        const p_value = this.props.p_value;
        return (
            <React.Fragment>
                <input type="number" className={c_inputCls} style={{ width: '110px' }}
                    data-role={`param-${p_name}`} title={p_title}
                    step={p_single === 'int' ? 1 : 'any'}
                    min={p_param?.min} max={p_param?.max}
                    value={p_value === undefined || p_value === null ? '' : p_value}
                    onChange={(e) => this.fn_emit(e.target.value === '' ? undefined : Number(e.target.value))} />
                {p_param?.unit != null && <span className="text-muted">{p_param.unit}</span>}
            </React.Fragment>
        );
    }

    fn_renderString(p_title) {
        const p_value = this.props.p_value;
        return (
            <input type="text" className={c_inputCls} data-role={`param-${this.props.p_name}`} title={p_title}
                value={p_value === undefined || p_value === null ? '' : String(p_value)}
                onChange={(e) => this.fn_emit(e.target.value)} />
        );
    }

    fn_renderEnum(p_title) {
        const p_name = this.props.p_name;
        const p_value = this.props.p_value;
        const c_values = this.props.p_param?.values ?? [];
        return (
            <select className="form-select form-select-sm w-auto txt-theme-aware bg-dark"
                data-role={`param-${p_name}`} title={p_title}
                value={p_value === undefined ? '' : String(p_value)}
                onChange={(e) => {
                    const c_raw = c_values.find((v) => String(v) === e.target.value);
                    this.fn_emit(e.target.value === '' ? undefined : c_raw);
                }}>
                <option value=""></option>
                {c_values.map((v, i) => <option key={i} value={String(v)}>{String(v)}</option>)}
            </select>
        );
    }

    fn_renderGeo(p_title) {
        const { p_name, p_value, p_t } = this.props;
        const c_geo = Array.isArray(p_value) ? p_value : [];
        const fn_setPart = (p_i, p_raw) => {
            const c_next = [c_geo[0], c_geo[1], c_geo[2]];
            c_next[p_i] = p_raw === '' ? undefined : Number(p_raw);
            this.fn_emit(c_next);
        };
        return (
            <React.Fragment>
                <input type="number" className={c_inputCls} style={{ width: '90px' }} step="any"
                    data-role={`param-${p_name}-lat`} placeholder={p_t('lat')} title={p_title}
                    value={c_geo[0] === undefined ? '' : c_geo[0]} onChange={(e) => fn_setPart(0, e.target.value)} />
                <input type="number" className={c_inputCls} style={{ width: '90px' }} step="any"
                    data-role={`param-${p_name}-lng`} placeholder={p_t('lng')} title={p_title}
                    value={c_geo[1] === undefined ? '' : c_geo[1]} onChange={(e) => fn_setPart(1, e.target.value)} />
                <input type="number" className={c_inputCls} style={{ width: '70px' }} step="any"
                    data-role={`param-${p_name}-alt`} placeholder={p_t('alt')} title={p_title}
                    value={c_geo[2] === undefined ? '' : c_geo[2]} onChange={(e) => fn_setPart(2, e.target.value)} />
                <button type="button" className="btn btn-outline-info btn-sm"
                    data-role={`param-${p_name}-pick`} title={p_t('pickHint')}
                    disabled={js_leafletmap.m_Map == null || this.state.m_picking}
                    onClick={() => this.fn_pick(c_geo)}>{this.state.m_picking ? '…' : p_t('pickOnMap')}</button>
            </React.Fragment>
        );
    }

    fn_renderJson(p_title) {
        const p_name = this.props.p_name;
        const p_value = this.props.p_value;
        const c_draft = this.state.m_jsonDraft !== null ? this.state.m_jsonDraft
            : (p_value === undefined ? '' : JSON.stringify(p_value, null, 1));
        return (
            <div className="flex-grow-1">
                <textarea className={c_inputCls} rows={2} data-role={`param-${p_name}`} title={p_title}
                    value={c_draft}
                    onChange={(e) => this.fn_onJsonChange(e.target.value)} />
                {this.state.m_jsonBad && <div className="text-danger" data-role={`param-${p_name}-jsonerr`}>{this.props.p_t('invalidJson')}</div>}
            </div>
        );
    }

    render() {
        const c_types = this.fn_types();
        const c_single = c_types.length === 1 ? c_types[0] : null;
        const c_title = this.props.p_param?.desc;

        if (c_single === 'bool') return this.fn_renderBool(c_title);
        if (c_single === 'int' || c_single === 'number') return this.fn_renderNumber(c_title, c_single);
        if (c_single === 'string') return this.fn_renderString(c_title);
        if (c_single === 'enum') return this.fn_renderEnum(c_title);
        if (c_single === 'geo') return this.fn_renderGeo(c_title);
        if (c_single === 'array' || c_single === 'object') return this.fn_renderJson(c_title);

        // union or untyped — free text with scalar coercion
        const p_value = this.props.p_value;
        return (
            <input type="text" className={c_inputCls} data-role={`param-${this.props.p_name}`} title={c_title}
                value={p_value === undefined || p_value === null ? '' : String(p_value)}
                onChange={(e) => this.fn_emit(fn_coerce(e.target.value, c_types))} />
        );
    }
}

class ClssCapParamForm extends React.Component {
    fn_value() {
        const p_value = this.props.p_value;
        return (p_value !== null && typeof p_value === 'object') ? p_value : {};
    }

    fn_onValue(p_name, p_v) {
        const c_next = { ...this.fn_value() };
        if (p_v === undefined) delete c_next[p_name];
        else c_next[p_name] = p_v;
        this.props.p_onChange(c_next);
    }

    render() {
        const t = this.props.t;
        const c_params = this.props.p_action?.params ?? {};
        const c_names = Object.keys(c_params);
        const c_errors = fn_checkParams(this.props.p_action ?? {}, this.props.p_value).errors;
        const c_value = this.fn_value();

        if (c_names.length === 0) {
            return <div className="text-muted" data-role="capform-empty">{t('noParams')}</div>;
        }

        const fn_errOf = (p_name) => c_errors.filter((e) => e.path === p_name || e.path.startsWith(p_name + '.') || e.path.startsWith(p_name + '['));

        return (
            <div data-role="cap-param-form" style={{ fontSize: '12px' }}>
                {c_names.map((name) => {
                    const c_param = c_params[name];
                    const c_required = c_param?.optional !== true && c_param?.default === undefined;
                    const c_fieldErrors = fn_errOf(name);
                    return (
                        <div key={name} className="mb-1" data-role={`row-${name}`}>
                            <div className="d-flex flex-wrap align-items-center gap-1">
                                <span className={'txt-theme-aware' + (c_fieldErrors.length > 0 ? ' text-danger' : '')}
                                    style={{ minWidth: '90px' }} title={c_param?.desc}>
                                    {name}{c_required && <span className="text-danger" title={t('required')}> *</span>}
                                </span>
                                <ClssCapParamControl p_name={name} p_param={c_param}
                                    p_value={c_value[name] ?? c_param?.default} p_onValue={(n, v) => this.fn_onValue(n, v)} p_t={t} />
                            </div>
                            {c_fieldErrors.map((e, i) => (
                                <div key={i} className="text-danger" data-role="param-error"
                                    style={{ marginLeft: '92px' }}>{`${e.path}: ${e.message}`}</div>
                            ))}
                        </div>
                    );
                })}
                {c_errors.filter((e) => !c_names.some((n) => e.path === n || e.path.startsWith(n + '.') || e.path.startsWith(n + '[')))
                    .map((e, i) => (
                        <div key={'extra' + i} className="text-danger" data-role="param-error">{`${e.path}: ${e.message}`}</div>
                    ))}
            </div>
        );
    }
}

const ClssCapParamFormTranslated = withTranslation('capForm')(ClssCapParamForm);
export { ClssCapParamFormTranslated as ClssCapParamForm };
export default ClssCapParamFormTranslated;
