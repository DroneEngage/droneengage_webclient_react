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

        const { p_title, p_message, p_value, p_callback, p_okCaption, p_noCaption, p_style } = p_params;
        p_me.p_callback = p_callback || null;
        p_me.setState({
            title: p_title || '',
            message: p_message || '',
            value: p_value ?? '',
            ok_caption: p_okCaption || 'OK',
            no_caption: p_noCaption || 'Cancel',
            style: p_style || 'bg-success',
            is_open: true,
            m_update: p_me.state.m_update + 1,
        }, () => {
            if (p_me.inputRef.current) {
                p_me.inputRef.current.focus();
                p_me.inputRef.current.select();
            }
        });
    }

    fn_closeDialog() {
        fn_closeDialogService();
    }

    fn_onConfirm() {
        const c_value = this.state.value;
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
                                <input
                                    id="inputDialogText"
                                    type="text"
                                    className="form-control form-control-sm"
                                    ref={this.inputRef}
                                    value={this.state.value}
                                    onChange={(e) => this.setState({ value: e.target.value })}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            this.fn_onConfirm();
                                        } else if (e.key === 'Escape') {
                                            e.stopPropagation();
                                            this.fn_onCancel();
                                        }
                                    }}
                                />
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
