import React from 'react';
import { js_gamepadFeedback } from '../../js/gamepad/js_gamepad_feedback.js';

const C_KIND_CLASSES = {
    info: 'alert-info',
    ok: 'alert-success',
    error: 'alert-danger',
};

/**
 * WC-0057 - renders the gamepad action feedback toasts. Mounted as a
 * sibling of the hidden gamepad modal root so the toasts stay visible
 * when the widget itself is hidden.
 */
export class ClssGamePadToasts extends React.Component {
    constructor(props) {
        super(props);
        this.state = { toasts: js_gamepadFeedback.fn_getToasts() };
        this.m_unsubscribe = null;
    }

    componentDidMount() {
        this.m_unsubscribe = js_gamepadFeedback.fn_subscribe(() => {
            this.setState({ toasts: js_gamepadFeedback.fn_getToasts() });
        });
    }

    componentWillUnmount() {
        if (this.m_unsubscribe !== null) this.m_unsubscribe();
    }

    render() {
        if (this.state.toasts.length === 0) return null;
        return (
            <div className="gp_toasts" style={{ position: 'fixed', top: '8px', right: '8px', zIndex: 2000, minWidth: '220px' }}>
                {this.state.toasts.map((toast) => (
                    <div key={toast.id}
                        className={`alert ${C_KIND_CLASSES[toast.kind] || 'alert-info'} py-1 px-2 mb-1 small shadow`}
                        role="status">
                        {toast.text}
                        <button type="button" className="btn-close btn-close-white float-end ms-2"
                            style={{ fontSize: '0.6rem' }}
                            aria-label="Dismiss"
                            onClick={() => js_gamepadFeedback.fn_dismissToast(toast.id)} />
                    </div>
                ))}
            </div>
        );
    }
}
