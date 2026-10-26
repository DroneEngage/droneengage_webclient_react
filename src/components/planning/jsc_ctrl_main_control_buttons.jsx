import React from 'react';

import ClssMission_Container from './mission/jsc_ctrl_mission_items_control.jsx'
import { ClssAiImportDialog } from './workspace/jsc_ai_import_dialog.jsx'
import { fn_downloadAiBundle } from './workspace/jsc_ai_bundle.js'
import { fn_do_modal_alert } from '../../js/app/js_main.js'


/**
 * Combined Mission Plans & Geo Fences panel.
 * Both live in a single list (see ClssMission_Container), so no tab
 * switching or duplicate mounting is needed here anymore.
 */
export default class ClssMain_Control_Buttons extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
            m_aiImport: false,
        };

        this.m_flag_mounted = false;

        this.key = Math.random().toString();
    }

    componentDidMount() {
        this.m_flag_mounted = true;
    }

    render() {

        return (
            <div className="col-12 padding_zero">
                <div id="c_missioncontrol_section" className="col-12">
                    {/* MP-0305 — Import AI mission: paste/load an
                     *  AI-authored operation (+optional site file),
                     *  validate, then load into the workspace.
                     *  MP-0339 — the file input also opens .demission
                     *  packages (requirements sheet first). */}
                    <div className="col col-sm-12 margin_zero" data-role="ai-row">
                        <button type="button" className="btn btn-outline-info btn-sm py-0"
                            data-role="ai-import-open"
                            title="import an AI-authored operation or a .demission package (paste or file, + optional site file)"
                            onClick={() => this.setState({ m_aiImport: this.state.m_aiImport !== true })}>
                            {'AI mission…'}</button>
                        {/* DE-0013 — download the zip an offline AI needs:
                          * guide + schema + example + starter prompt (+ last
                          * import's errors when they exist). */}
                        <button type="button" className="btn btn-outline-info btn-sm py-0 ms-1"
                            data-role="ai-instructions-dl"
                            title="download the AI instructions zip (guide + schema + example + prompt — attach it to your AI)"
                            onClick={() => {
                                fn_downloadAiBundle().catch((err) => {
                                    fn_do_modal_alert('AI instructions', `Could not build the bundle: ${err.message}`);
                                });
                            }}>
                            {'AI instructions'}</button>
                        {this.state.m_aiImport === true && (
                            <ClssAiImportDialog
                                p_onClose={() => this.setState({ m_aiImport: false })} />)}
                    </div>
                    <div id="c_missioncontrol" className="col col-sm-12 container-fluid localcontainer margin_zero css_margin_top_small">
                        <div className="row margin_zero">
                            <div className="col col-sm-12">
                                <ClssMission_Container p_hideVerify={this.props.p_hideVerify} p_workspace={this.props.p_workspace} />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

}