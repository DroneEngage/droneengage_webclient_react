import React from 'react';
import { withTranslation } from 'react-i18next';

/**
 * TASK-P6-03 — the workspace map's action popup: a plain list of
 * {label, hint, onClick} actions the op-map editor opens on a map or
 * step contextmenu (add waypoint, insert, delete, draw area/fence).
 * Rendered through MapPopupHost's portal so i18n + click handlers work.
 */
class ClssOpMapMenu extends React.Component {
    constructor() {
        super();
        this.state = {};
        this.key = Math.random().toString();
    }

    render() {
        const p_actions = this.props.p_actions ?? [];
        const v_lat = this.props.p_lat;
        const v_lng = this.props.p_lng;
        const isCompact = document.body.classList.contains('mobile-mode');
        const actionClass = 'cursor_hand margin_zero text-primary ' + (isCompact ? 'mobile-context-menu-action' : 'si-07x');
        const coordClass = 'text-success margin_zero text-white ' + (isCompact ? 'mobile-context-menu-coord' : 'smaller2');
        const hintClass = 'margin_zero text-muted ' + (isCompact ? 'mobile-context-menu-action' : 'smaller3');
        return (
            <div className={'text-justified one_line col-12' + (isCompact ? ' mobile-context-menu' : '')}>
                {(v_lat !== null && v_lat !== undefined) && (
                    <div className="row">
                        <p className="bg-success text-white mb-1 padding_zero">
                            <span className={coordClass}>
                                lat:<span className={isCompact ? 'mobile-context-menu-coord' : 'smaller2'}>{Number(v_lat).toFixed(6)}</span>
                                {' '}lng:<span className={isCompact ? 'mobile-context-menu-coord' : 'smaller2'}>{Number(v_lng).toFixed(6)}</span>
                            </span>
                        </p>
                    </div>
                )}
                {p_actions.map((p_action, p_index) => (
                    <div key={`opm${this.key}${p_index}`} className='row css_txt_center'>
                        <div className='col-12 mt-1 padding_zero'>
                            <p className={actionClass} onClick={() => p_action.onClick()}>
                                {p_action.label}
                            </p>
                            {p_action.hint !== '' && p_action.hint !== undefined && (
                                <p className={hintClass}>{p_action.hint}</p>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        );
    }
}

export default withTranslation()(ClssOpMapMenu);
