import React from 'react';
import * as js_session from '../../js/state/session.js';
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages.js';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import { fn_findFusion, fn_fusionMatchesTrack } from '../../js/helpers/js_ir_fusion.js';

/** Toolbar button for the IR/RGB fusion calibration dialog. */
class ClssCtrlIrFusion extends React.Component {
    constructor(props) {
        super(props);
        this.state = { m_update: 0 };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        const unit = this.props.p_unit;
        const partyId = unit && unit.getPartyID ? unit.getPartyID() : undefined;
        if (!partyId) return;
        const update = () => {
            if (this.m_flag_mounted) this.setState((prev) => ({ m_update: prev.m_update + 1 }));
        };
        this.m_unsubs.push(subscribeUnitField(partyId, 'm_Capabilities', update));
        this.m_unsubs.push(subscribeUnitField(partyId, 'm_IRCamera.m_fusion', update));

        if (!unit.m_IRCamera?.m_fusion && fn_findFusion(unit)) {
            const facade = js_session.fn_getAndruavFacade();
            if (facade?.API_IR_fusionAction) {
                facade.API_IR_fusionAction(unit, js_andruavMessages.CONST_IR_ACTION_FUSION_QUERY, {});
            }
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    render() {
        const fusion = fn_findFusion(this.props.p_unit);
        if (!fn_fusionMatchesTrack(fusion, this.props.p_track)) return <span className="hidden" />;
        return (
            <i className="bi bi-intersect cursor_hand css_large_icon txt-theme-aware" title="IR fusion calibration"
                onClick={(e) => this.props.fn_toggle_dialog('fusion', e)} />
        );
    }
}

export default ClssCtrlIrFusion;
