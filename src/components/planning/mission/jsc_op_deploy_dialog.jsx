import React from 'react';
import { withTranslation } from 'react-i18next';

import { fn_closeDialog as fn_closeDialogService } from '../../../js/app/dialogService.js';
import ClssModalDialogBase from '../../dialogs/jsc_modalDialog_base.jsx';
import { js_opDeploy } from '../../../js/plan/js_opDeploy.js';
import { ClssDeployWizard } from '../workspace/jsc_deploy_wizard.jsx';
import i18n from '../../../js/i18n.js';

/**
 * TASK-P4A-09 / TASK-P6-05 — the fleet deploy dialog, now a thin modal
 * shell around the Deploy wizard (jsc_deploy_wizard.jsx). The wizard is
 * the single implementation — this file only keeps the legacy
 * DialogHost entry point and the modal chrome; binding, verification,
 * the 1094 matrix and START all live in the wizard + js_opDeploy.
 */
class ClssOpDeployDialog extends ClssModalDialogBase {
    constructor(props) {
        super(props);
        this.m_flag_mounted = false;
        this.key = Math.random().toString();
    }

    componentDidMount() {
        super.componentDidMount();
        this.m_flag_mounted = true;
        // a GCS reload restores the persisted wizard record once the
        // same operation is loaded (fn_restore is op-hash gated)
        js_opDeploy.fn_restore();
        this.fn_showDialog();
    }

    componentWillUnmount() {
        if (this.modalRef.current) {
            this.modalRef.current.style.display = 'none';
        }
    }

    fn_closeDialog() {
        this.fn_hideDialog();
        fn_closeDialogService();
    }

    render() {
        const { t } = this.props;
        const tFunc = t ? t : (key, defaultValue) => defaultValue || key;

        return this.fn_renderInPortal(
            <>
                {this.state.is_open && <div className="modal-backdrop fade show" style={{ zIndex: 1050 }}></div>}
                <div
                    className={this.state.is_open ? 'modal fade show' : 'modal fade'}
                    style={{ display: this.state.is_open ? 'block' : 'none', zIndex: 1055 }}
                    id="op_deploy_dialog"
                    ref={this.modalRef}
                    role="dialog"
                >
                    <div className="modal-dialog modal-xl">
                        <div className="modal-content">
                            {this.fn_renderDialogHeader(tFunc('opDeploy:title', 'Fleet Deploy'), 'bg-primary', false)}
                            <div className="modal-body text-white" data-role="deploy-dialog-body">
                                <ClssDeployWizard />
                            </div>
                            <div className="modal-footer">
                                <button type="button"
                                    className="btn btn-outline-light btn-sm"
                                    onClick={() => this.fn_closeDialog()}>
                                    {i18n.t('opDeploy:close', 'Close')}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </>);
    }
}

export default withTranslation()(ClssOpDeployDialog);
