import React from 'react';

import { js_fleetRoster } from '../../js/fleet/js_fleetRoster.js';

/**
 * Fleet-event chip popup (MapPopupHost kind 'fleet-event') — the compact
 * card a 1090 event chip opens on hover: the event name, the firing
 * unit and the time it fired (fleet ms when the envelope carried one,
 * else the GCS receive time). An addressed event also names its target.
 */
export class ClssEventPopup extends React.Component {
    render() {
        const c_name = this.props.p_name ?? '';
        const c_src = this.props.p_src ?? '';
        const c_fleet_t = (typeof this.props.p_t === 'number' && this.props.p_t > 0)
            ? this.props.p_t : null;
        const c_at = (typeof this.props.p_at === 'number') ? this.props.p_at : null;
        const c_time = c_fleet_t !== null
            ? 't=' + c_fleet_t + 'ms'
            : (c_at !== null ? new Date(c_at).toISOString().slice(11, 19) + 'Z' : '—');
        return (
            <div className="col-12 text-justified">
                <div className="row">
                    <p className="bg-success text-white mb-1 padding_zero">
                        <span className="smaller2">⚡ {c_name}</span>
                    </p>
                </div>
                <div className="row">
                    <div className="col-12 padding_zero">
                        <p className="text-white margin_zero smaller3">
                            {js_fleetRoster.fn_unitName(c_src)}
                            <span className="text-muted"> — {c_src}</span>
                        </p>
                        <p className="text-muted margin_zero smaller3">
                            {c_time}
                            {this.props.p_tgt ? ' · to ' + this.props.p_tgt : ''}
                        </p>
                    </div>
                </div>
            </div>
        );
    }
}

export default ClssEventPopup;
