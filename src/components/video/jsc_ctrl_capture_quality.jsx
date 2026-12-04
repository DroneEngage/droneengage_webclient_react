import React from 'react';
import { subscribeUnitField } from '../../js/store/unitStore.js';
import { fn_findCaptureNs } from '../../js/helpers/js_capture_routes.js';

/** Toolbar button for the de_capture quality dialog. */
class ClssCtrlCaptureQuality extends React.Component {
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
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    render() {
        const unit = this.props.p_unit;
        const ns = fn_findCaptureNs(unit);
        if (ns === null) return <span className="hidden" />;
        return (
            <i className="bi bi-sliders cursor_hand css_large_icon txt-theme-aware" title="Video quality"
                onClick={(e) => this.props.fn_toggle_dialog('capture', e)} />
        );
    }
}

export default ClssCtrlCaptureQuality;
