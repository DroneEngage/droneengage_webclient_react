import React from 'react';
import * as js_common from '../../js/helpers/js_common.js';

export class ClssGamePadButton extends React.Component {

    constructor ()
    {
        super();

        this.key = Math.random().toString();
    };

    shouldComponentUpdate(nextProps, nextState) {
        return (this.props.p_pressed !== nextProps.p_pressed)
            || (this.props.p_lit !== nextProps.p_lit)
            || (this.props.function !== nextProps.function);
    }

    render() {
        if ((this.props.function == 'undefined') || (this.props.function == 0))
        {
            return (
                <div className='hidden'></div>
            )
        }
        // WC-0057: p_lit is the vehicle-state lit flag for toggle
        // buttons; it falls back to the physical pressed state.
        const c_lit = (this.props.p_lit !== undefined && this.props.p_lit !== null)
            ? this.props.p_lit : this.props.p_pressed === true;
        const c_color = c_lit === true ? this.props.color_active : this.props.color_inactive;
        js_common.fn_console_log("button " + this.props.color_active);
        return (
            <div key={this.key } title={this.props.function}>
                <svg viewBox="-2.2 -2.2 4.4 5.0" width="48" height="48">
                    <circle cx="0" cy="0" r="1.5" fill={c_color} stroke={this.props.color_active} strokeWidth="0.2"></circle>
                    <circle cx="0" cy="0" r="1.0" fill="none" className="button"></circle>
                    <text  dominantBaseline="central" textAnchor="middle" fill={this.props.color_active} x="0" y="0">{this.props.t}</text>
                    <text textAnchor="middle" fill="#CCC" x="0" y="2.5" fontSize="0.04em" fontFamily="monospace">{this.props.title}</text>
                </svg>
            </div>
        );
    }
}