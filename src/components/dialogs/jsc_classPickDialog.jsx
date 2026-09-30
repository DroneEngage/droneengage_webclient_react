import React from 'react';
import { withTranslation } from 'react-i18next';

import { fn_closeDialog as fn_closeDialogService } from '../../js/app/dialogService.js';
import ClssModalDialogBase from './jsc_modalDialog_base.jsx';

/**
 * SU-05 — the vehicle-class pick: opened when the tab's unit reports a
 * type with no v2 class (a de_comm-only static unit reports UNKNOWN(0)),
 * or when the operator re-picks the binding. The list always offers
 * "Static (no FC)" so a mast/fixed camera can be planned without an FC.
 *
 * dialogProps:
 *   p_title     — modal title
 *   p_message   — reason line (e.g. the unmapped-type warn)
 *   p_options   — [{id, label, desc}]
 *   p_selected  — currently effective class id (highlighted)
 *   p_callback  — fn(classId) on pick (null on cancel)
 */
class ClssClassPickDialog extends ClssModalDialogBase {
    constructor(props) {
        super(props);
        this.state = {
            ...this.state,
            m_update: 0,
            m_options: [],
            m_selected: null,
            m_title: '',
            m_message: '',
        };
        this.p_callback = null;
        this.m_flag_mounted = false;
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
        p_me.p_callback = p_params.p_callback ?? null;
        p_me.setState({
            m_options: p_params.p_options ?? [],
            m_selected: p_params.p_selected ?? null,
            m_title: p_params.p_title ?? 'Vehicle class',
            m_message: p_params.p_message ?? '',
            is_open: true,
            m_update: p_me.state.m_update + 1,
        });
    }

    fn_closeDialog() {
        fn_closeDialogService();
    }

    fn_onPick(p_id) {
        if (this.p_callback !== null) this.p_callback(p_id);
        this.fn_closeDialog();
    }

    fn_onCancel() {
        if (this.p_callback !== null) this.p_callback(null);
        this.fn_closeDialog();
    }

    render() {
        return this.fn_renderInPortal(
            <React.Fragment>
                {this.state.is_open && <div className="modal-backdrop fade show" style={{ zIndex: 1050 }}></div>}
                <div
                    className={this.state.is_open ? "modal fade show" : "modal fade"}
                    style={{ display: this.state.is_open ? 'block' : 'none', zIndex: 1055 }}
                    id="class_pick_dialog"
                    ref={this.modalRef}
                    role="dialog"
                >
                    <div className="modal-dialog">
                        <div className="modal-content">
                            {this.fn_renderDialogHeader(this.state.m_title, 'bg-info')}
                            <div className="modal-body text-white">
                                {this.state.m_message !== '' && (
                                    <p className="text-warning mb-2">{this.state.m_message}</p>
                                )}
                                <div className="list-group">
                                    {this.state.m_options.map((o) => (
                                        <div
                                            key={'cls' + o.id}
                                            data-role={'class-' + o.id}
                                            className={`list-group-item list-group-item-action ${this.state.m_selected === o.id ? 'active' : ''}`}
                                            onClick={() => this.fn_onPick(o.id)}
                                            style={{ cursor: 'pointer' }}
                                        >
                                            <strong>{o.label}</strong>
                                            {o.desc !== undefined && o.desc !== '' && (
                                                <small className="d-block text-muted">{o.desc}</small>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                            {this.fn_renderDialogFooter(
                                <button
                                    id="btnClassPickCancel"
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => this.fn_onCancel()}
                                >
                                    Cancel
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </React.Fragment>
        );
    }
}

export default withTranslation('home')(ClssClassPickDialog);
