import React from 'react';

import { subscribeUnitField } from '../../js/store/unitStore.js'

import * as js_helpers from '../../js/helpers/js_helpers.js'

/**
 * Canvas-drawn bearing indicator. target_bearing/nav_bearing only drive an
 * imperative canvas draw (they are never rendered as JSX text), so a field
 * subscription redraws the canvas directly when either changes.
 */
function draw(c_ctx, dims, target_deg, bearing_deg) {
    if (!c_ctx) return; // Ensure context is available

    const { centerX, centerY, radius, width, height } = dims;

    c_ctx.clearRect(0, 0, width, height); // Clear the entire canvas

    c_ctx.beginPath();
    c_ctx.arc(centerX, centerY, radius, 0, js_helpers.CONST_PTx2); // Draw full circle
    c_ctx.lineWidth = 3;
    c_ctx.strokeStyle = '#2cb1e1';
    c_ctx.stroke();

    // Convert degrees to radians for drawing, applying the -90 degree offset
    // This offset aligns 0 degrees (North) with the top of the circle.
    let v_target_start = (target_deg - 4 - 90) * js_helpers.CONST_DEGREE_TO_RADIUS;
    let v_target_end = (target_deg + 4 - 90) * js_helpers.CONST_DEGREE_TO_RADIUS;

    let v_bearing_start = (bearing_deg - 3 - 90) * js_helpers.CONST_DEGREE_TO_RADIUS;
    let v_bearing_end = (bearing_deg + 3 - 90) * js_helpers.CONST_DEGREE_TO_RADIUS;

    // 1- Bearing (Green Arc)
    c_ctx.beginPath();
    c_ctx.moveTo(centerX, centerY);
    c_ctx.arc(centerX, centerY, radius, v_bearing_start, v_bearing_end, false);
    c_ctx.fillStyle = '#36AB36';
    c_ctx.fill();
    c_ctx.lineWidth = 1;
    c_ctx.strokeStyle = '#36AB36';
    c_ctx.closePath();
    c_ctx.stroke();

    // 2- Target (White Arc - to override tip of bearing)
    c_ctx.beginPath();
    c_ctx.arc(centerX, centerY, radius, v_target_start, v_target_end, false);
    c_ctx.lineWidth = 3;
    c_ctx.fillStyle = '#FFFFFF'; // Fill for a solid white segment
    c_ctx.strokeStyle = '#FFFFFF'; // Stroke for the outline
    c_ctx.closePath(); // Close path to fill the segment
    c_ctx.fill(); // Fill the segment
    c_ctx.stroke(); // Stroke the outline
}

export class ClssCtrlDirections extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
        };
        this.key = Math.random().toString();
        this.m_flag_mounted = false;
        this.m_unsubs = [];
        this.m_canvasCtx = null;
        this.m_canvasDims = { width: 0, height: 0, centerX: 0, centerY: 0, radius: 0 };
        this.dirRef = React.createRef();
    }

    componentDidMount() {
        this.m_flag_mounted = true;

        const c_canvas = this.dirRef.current;
        if (c_canvas) {
            c_canvas.width = 50;
            c_canvas.height = 50;
            c_canvas.style.width = '50px';
            c_canvas.style.height = '50px';

            this.m_canvasCtx = c_canvas.getContext('2d');
            this.m_canvasDims = {
                width: c_canvas.width,
                height: c_canvas.height,
                centerX: c_canvas.width / 2,
                centerY: c_canvas.height / 2,
                radius: 22,
            };

            this.fn_redraw();
        }

        // Field-granular: redraw only when one of the two bearings changes
        // (not on every coarse nav update for the whole unit).
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            const me = this;
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Nav_Info._Target.target_bearing', () => {
                if (me.m_flag_mounted === false) return;
                me.fn_redraw();
            }));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Nav_Info.p_Desired.nav_bearing', () => {
                if (me.m_flag_mounted === false) return;
                me.fn_redraw();
            }));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    fn_redraw() {
        const v_andruavUnit = this.props.p_unit;
        const target_deg = v_andruavUnit?.m_Nav_Info?._Target?.target_bearing || 0;
        const bearing_deg = v_andruavUnit?.m_Nav_Info?.p_Desired?.nav_bearing || 0;

        draw(this.m_canvasCtx, this.m_canvasDims, target_deg, bearing_deg);
    }

    render() {
        const key = this.key;

        return (
            <div key={key + 'dir'} className='css_hud_div'>
                <div className='row al_l css_margin_zero'>
                    <canvas
                        key={key + 'cdir'}
                        id='ctrl_target_bearing'
                        ref={this.dirRef}
                        className='css_target_bearing'
                    ></canvas>
                </div>
            </div>
        );
    }
}
