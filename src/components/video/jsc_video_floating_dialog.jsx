import React from 'react';

/**
 * Shared floating dialog for video controls.
 * The parent owns visibility. This component owns drag position only.
 */
class ClssVideoFloatingDialog extends React.Component {
    constructor(props) {
        super(props);
        const anchor = props.p_anchor || { x: 80, y: 90 };
        this.state = {
            x: Math.max(8, anchor.x),
            y: Math.max(8, anchor.y)
        };
        this.m_dragging = false;
        this.m_drag_start = null;
        this.fn_onMouseMove = this.fn_onMouseMove.bind(this);
        this.fn_onMouseUp = this.fn_onMouseUp.bind(this);
    }

    componentDidMount() {
        document.addEventListener('mousemove', this.fn_onMouseMove);
        document.addEventListener('mouseup', this.fn_onMouseUp);
    }

    componentWillUnmount() {
        document.removeEventListener('mousemove', this.fn_onMouseMove);
        document.removeEventListener('mouseup', this.fn_onMouseUp);
    }

    fn_startDrag(e) {
        if (e.button !== 0) return;
        this.m_dragging = true;
        this.m_drag_start = {
            x: e.clientX,
            y: e.clientY,
            left: this.state.x,
            top: this.state.y
        };
        e.preventDefault();
    }

    fn_onMouseMove(e) {
        if (!this.m_dragging || this.m_drag_start === null) return;
        const dx = e.clientX - this.m_drag_start.x;
        const dy = e.clientY - this.m_drag_start.y;
        this.setState({
            x: Math.max(0, this.m_drag_start.left + dx),
            y: Math.max(0, this.m_drag_start.top + dy)
        });
    }

    fn_onMouseUp() {
        this.m_dragging = false;
        this.m_drag_start = null;
    }

    render() {
        const style = {
            position: 'fixed',
            left: this.state.x + 'px',
            top: this.state.y + 'px',
            width: this.props.p_width || '320px',
            zIndex: 3000,
            background: 'rgba(20, 24, 31, 0.96)',
            color: '#f8f9fa',
            border: '1px solid rgba(255,255,255,0.25)',
            borderRadius: '6px',
            boxShadow: '0 8px 24px rgba(0,0,0,0.45)'
        };
        return (
            <div className="video-floating-dialog" style={style} onClick={(e) => e.stopPropagation()}>
                <div className="d-flex align-items-center justify-content-between px-2 py-1 border-bottom border-secondary"
                    style={{ cursor: 'move', userSelect: 'none' }}
                    onMouseDown={(e) => this.fn_startDrag(e)}>
                    <strong className="small">{this.props.p_title}</strong>
                    <button type="button" className="btn-close btn-close-white btn-sm" aria-label="Close"
                        onClick={(e) => { e.stopPropagation(); this.props.fn_onClose(); }} />
                </div>
                <div className="p-2 small" tabIndex={0} onKeyDown={this.props.fn_onKeyDown}>
                    {this.props.children}
                </div>
            </div>
        );
    }
}

export default ClssVideoFloatingDialog;
