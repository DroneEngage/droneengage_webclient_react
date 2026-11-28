import React from 'react';
import { withTranslation } from 'react-i18next';

import { fn_closeDialog as fn_closeDialogService } from '../../js/app/dialogService.js';
import ClssModalDialogBase from './jsc_modalDialog_base.jsx';

class ClssInputDialog extends ClssModalDialogBase {
    constructor(props) {
        super(props);
        this.state = {
            ...this.state,
            m_update: 0,
            title: '',
            message: '',
            value: '',
            ok_caption: 'OK',
            no_caption: 'Cancel',
            style: 'bg-success',
            suggestions: [],
            suggOpen: false,
            suggIdx: -1,
        };
        this.p_callback = null;
        this.m_flag_mounted = false;
        this.inputRef = React.createRef();
        this.key = Math.random().toString();
    }

    componentDidMount() {
        super.componentDidMount();
        this.m_flag_mounted = true;
        if (this.props.dialogProps) this.fn_displayDialog(this, this.props.dialogProps);
    }

    componentWillUnmount() {
        if (this.modalRef.current) {
            this.modalRef.current.style.display = 'none';
        }
    }

    fn_displayDialog(p_me, p_params) {
        if (!p_me.m_flag_mounted || !p_params) return;

        const { p_title, p_message, p_value, p_callback, p_okCaption, p_noCaption, p_style, p_suggestions, p_filter, p_validate } = p_params;
        p_me.p_callback = p_callback || null;
        // WC-0071 design B: optional live keystroke filter (fn value->value)
        // and validator (fn value->null valid, or the problem string)
        p_me.p_filter = typeof p_filter === 'function' ? p_filter : null;
        p_me.p_validate = typeof p_validate === 'function' ? p_validate : null;
        p_me.setState({
            title: p_title || '',
            message: p_message || '',
            value: p_value ?? '',
            ok_caption: p_okCaption || 'OK',
            no_caption: p_noCaption || 'Cancel',
            style: p_style || 'bg-success',
            suggestions: Array.isArray(p_suggestions) ? p_suggestions : [],
            suggOpen: false,
            suggIdx: -1,
            is_open: true,
            m_update: p_me.state.m_update + 1,
        }, () => {
            if (p_me.inputRef.current) {
                p_me.inputRef.current.focus();
                p_me.inputRef.current.select();
            }
        });
    }

    /** one suggestion entry normalized: {v, l, d} — strings or {value, label?, desc?} */
    fn_suggParts(p_s) {
        if (typeof p_s === 'string') return { v: p_s, l: undefined, d: undefined };
        return { v: p_s.value, l: p_s.label, d: p_s.desc };
    }

    /**
     * The suggestions matching the typed text — substring either way:
     * 'sys.tar' finds 'sys.target_new', and a picked suggestion edited
     * into a longer expression ('${event.cls == "x"}') still finds its
     * source ('${event.cls}').
     */
    fn_filteredSugg() {
        const c_q = (this.state.value ?? '').toLowerCase();
        return (this.state.suggestions ?? []).filter((s) => {
            const c_v = this.fn_suggParts(s).v.toLowerCase();
            return c_v !== '' && (c_q === '' || c_v.includes(c_q) || c_q.includes(c_v));
        });
    }

    /** the exact-match suggestion's description — shown under the input */
    fn_currentDesc() {
        const c_v = this.state.value;
        if (c_v === '') return null;
        const c_hit = (this.state.suggestions ?? []).find((s) => this.fn_suggParts(s).v === c_v);
        if (c_hit === undefined) return null;
        const { l, d } = this.fn_suggParts(c_hit);
        return d ?? l ?? null;
    }

    fn_pickSuggestion(p_v) {
        this.setState({ value: p_v, suggOpen: false, suggIdx: -1 });
        if (this.inputRef.current) this.inputRef.current.focus();
    }

    fn_closeDialog() {
        fn_closeDialogService();
    }

    fn_onConfirm() {
        const c_value = this.state.value;
        // with a validator an invalid value cannot commit — the red line
        // already names the problem; empty stays a plain cancel-ish confirm
        if (this.p_validate !== null && c_value !== '' && this.p_validate(c_value) !== null) return;
        // close first: the callback may open another modal (e.g. a
        // validation alert) and closing afterwards would restore this
        // dialog over it via the dialog stack
        this.fn_closeDialog();
        if (this.p_callback) {
            this.p_callback(c_value);
        }
    }

    fn_onCancel() {
        this.fn_closeDialog();
    }

    render() {
        const c_filtered = this.state.suggestions?.length > 0 ? this.fn_filteredSugg() : [];
        const c_desc = this.fn_currentDesc();
        // live validity: null = no validator, true = valid, string = the problem
        const c_problem = this.p_validate !== null && this.state.value !== ''
            ? this.p_validate(this.state.value) : null;
        const c_valid = this.p_validate !== null && this.state.value !== '' && c_problem === null;
        return this.fn_renderInPortal(
            <>
                {this.state.is_open && <div className="modal-backdrop fade show" style={{ zIndex: 1060 }}></div>}
                <div
                    className={this.state.is_open ? "modal fade show" : "modal fade"}
                    style={{ display: this.state.is_open ? 'block' : 'none', zIndex: 1065 }}
                    id="input_dialog"
                    ref={this.modalRef}
                    role="dialog"
                >
                    <div className="modal-dialog">
                        <div className="modal-content">
                            {this.fn_renderDialogHeader(this.state.title, this.state.style)}
                            <div className="modal-body text-white">
                                {this.state.message !== '' && (
                                    <p dangerouslySetInnerHTML={{ __html: this.state.message }} />)}
                                <div style={{ position: 'relative' }}>
                                    <input
                                        id="inputDialogText"
                                        type="text"
                                        className="form-control form-control-sm"
                                        ref={this.inputRef}
                                        autoComplete="off"
                                        value={this.state.value}
                                        onFocus={() => this.setState({ suggOpen: true })}
                                        onBlur={() => this.setState({ suggOpen: false })}
                                        onChange={(e) => {
                                            const c_raw = e.target.value;
                                            const c_v = this.p_filter !== null ? this.p_filter(c_raw) : c_raw;
                                            this.setState({ value: c_v, suggOpen: true, suggIdx: -1 });
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                                if (c_filtered.length === 0) return;
                                                e.preventDefault();
                                                const c_dir = e.key === 'ArrowDown' ? 1 : -1;
                                                const c_next = this.state.suggIdx < 0
                                                    ? (c_dir === 1 ? 0 : c_filtered.length - 1)
                                                    : (this.state.suggIdx + c_dir + c_filtered.length) % c_filtered.length;
                                                this.setState({ suggOpen: true, suggIdx: c_next });
                                            } else if (e.key === 'Enter') {
                                                e.preventDefault();
                                                if (this.state.suggOpen && this.state.suggIdx >= 0 && c_filtered[this.state.suggIdx] !== undefined) {
                                                    this.fn_pickSuggestion(this.fn_suggParts(c_filtered[this.state.suggIdx]).v);
                                                } else {
                                                    this.fn_onConfirm();
                                                }
                                            } else if (e.key === 'Escape') {
                                                e.stopPropagation();
                                                // first Escape closes a visible list; with nothing
                                                // shown (plain prompts) it cancels as before
                                                if (this.state.suggOpen && c_filtered.length > 0) this.setState({ suggOpen: false });
                                                else this.fn_onCancel();
                                            }
                                        }}
                                    />
                                    {this.state.suggOpen && c_filtered.length > 0 && (
                                        <div className="border border-secondary rounded bg-dark"
                                            data-role="sugg-list"
                                            style={{
                                                position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 5,
                                                maxHeight: '220px', overflowY: 'auto',
                                            }}>
                                            {c_filtered.map((s, i) => {
                                                const { v, l, d } = this.fn_suggParts(s);
                                                return (
                                                    <div key={v} data-role="sugg-option" data-value={v}
                                                        className={'px-2 py-1' + (i === this.state.suggIdx ? ' bg-secondary' : '')}
                                                        style={{ cursor: 'pointer' }}
                                                        onMouseEnter={() => this.setState({ suggIdx: i })}
                                                        onMouseDown={(e) => { e.preventDefault(); this.fn_pickSuggestion(v); }}>
                                                        <div className="text-white">{v}</div>
                                                        {l !== undefined && (
                                                            <div className="text-muted" style={{ fontSize: '11px' }}>{l}</div>)}
                                                        {d !== undefined && (
                                                            <div className="text-muted" style={{ fontSize: '11px' }}>{d}</div>)}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                                {c_desc !== null && (
                                    <div className="text-muted mt-1" data-role="sugg-desc" style={{ fontSize: '12px' }}>{c_desc}</div>
                                )}
                                {this.p_validate !== null && this.state.value !== '' && (
                                    <div className={'mt-1 ' + (c_valid ? 'text-success' : 'text-danger')}
                                        data-role="input-validity" style={{ fontSize: '13px' }}>
                                        {c_valid ? '\u2713 valid' : '\u2717 ' + c_problem}
                                    </div>
                                )}
                            </div>
                            <div className="modal-footer">
                                <div className="btn-group w-100 d-flex flex-wrap">
                                    <button
                                        id="btnInputCancel"
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        onClick={() => this.fn_onCancel()}
                                    >
                                        {this.state.no_caption}
                                    </button>
                                    <button
                                        id="btnInputOk"
                                        type="button"
                                        className="btn btn-success btn-sm"
                                        onClick={() => this.fn_onConfirm()}
                                    >
                                        {this.state.ok_caption}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </>
        );
    }
}

export default withTranslation('home')(ClssInputDialog);
