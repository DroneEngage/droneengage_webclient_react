/**
 * WC-0071 — ClssEventNameInput: the one event-name dropdown.
 *
 * Every place that picks an event name uses this control — the mission
 * trigger in the flow view, the gate wait step, the branch if_event,
 * the emit step, the at-this-waypoint dialog's signal picker and the
 * operation panel's declare-event field. It is the same thing, so it
 * is the same control: one change here reaches every UI that picks an
 * event.
 *
 * The shape is the flow view's trigger-event select: one dropdown with
 * every known event name as a plain option (the vocabulary comes from
 * fn_opEventNames — declared + system + op + module catalog + names
 * already referenced), the current value as an extra option when the
 * list does not know it, and a terminal 'new event…' option that opens
 * a modal prompt for any dotted name (capability facts such as
 * phone.sms_go.received). Upper case is converted to lower case (the
 * workspace case rule); a name that stays invalid after conversion is
 * refused with an alert — never silently stored.
 *
 * props:
 *   p_value       — the stored event name
 *   p_events      — string[] vocabulary for the options
 *   p_onCommit    — fn(name): one commit per pick or valid new name
 *   p_placeholder — the label of the empty option when p_value is ''
 *                   (default '…'; pick-to-add rows pass a real label)
 *   p_dataRole    — data-role for tests (default 'event-name')
 *   p_title       — tooltip
 *   p_disabled    — read-only mode
 *   p_fontSize    — trigger rows use 14px, step rows stay small
 */
import React from 'react';

import i18n from '../../../js/i18n.js';
import { fn_do_modal_prompt, fn_do_modal_alert } from '../../../js/app/js_main.js';

const c_selectCls = 'form-select form-select-sm w-auto txt-theme-aware bg-dark';

const C_EVENT_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const C_VERSION_RE = /^v1\.\d+$/;
const C_EVENT_NEW = '__new__';

/** convert + validate: the cleaned name, or null when unusable */
export function fn_eventNameClean(p_raw) {
    // the case rule: convert, never refuse on case alone
    const v = (p_raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
    if (v === '') return null;
    if (C_EVENT_RE.test(v) || C_VERSION_RE.test(v)) return v;
    return null;
}

/**
 * WC-0071 design B — the keystroke filter for the new-event dialog.
 * Upper case converts at once (the workspace case rule), spaces and bad
 * characters never appear, double dots collapse, a leading non-letter
 * is dropped — the naming rule enforced while typing, not after.
 */
export function fn_eventNameFilter(p_raw) {
    return (p_raw ?? '').toLowerCase()
        .replace(/[^a-z0-9_.]/g, '')
        .replace(/\.{2,}/g, '.')
        .replace(/^[^a-z]+/, '');
}

/**
 * The live validity problem for the feedback line: null when the name
 * is valid (or empty — the dialog does not nag an empty box), else a
 * short reason the user can act on.
 */
export function fn_eventNameProblem(p_value) {
    const v = (p_value ?? '').trim();
    if (v === '') return null;
    if (C_VERSION_RE.test(v)) return null;
    if (C_EVENT_RE.test(v)) return null;
    if (v.includes('.') !== true) return 'needs a dot — e.g. phone.sms_go.received';
    if (/(^|\.)[^a-z]/.test(v) || v.endsWith('.')) return 'each segment must start with a letter';
    return 'only letters, digits and _ in each segment';
}

function fn_T(p_key, p_default) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key });
}

export class ClssEventNameInput extends React.Component {
    render() {
        const c_value = this.props.p_value ?? '';
        const c_events = this.props.p_events ?? [];
        const c_role = this.props.p_dataRole ?? 'event-name';
        return (
            <select className={c_selectCls} data-role={c_role}
                style={{ fontSize: this.props.p_fontSize }}
                title={this.props.p_title ?? fn_T('flowEventPickTip', 'event: declared, module, sys.* or op.* — or type a new one (e.g. phone.sms_go.received)')}
                disabled={this.props.p_disabled === true}
                value={c_value}
                onChange={(e) => {
                    const v = e.target.value;
                    if (v === C_EVENT_NEW) {
                        // design B: one live-filtered box — the filter acts on each
                        // keystroke, the validity line names the problem while typing,
                        // OK cannot commit an invalid name. The vocabulary rides as
                        // suggestions so a known event is picked, not retyped.
                        fn_do_modal_prompt(
                            fn_T('flowEventNewTitle', 'Event'),
                            fn_T('flowEventNewPrompt', 'event name (dotted, e.g. phone.sms_go.received):'), '',
                            (p_in) => {
                                const c_ev = fn_eventNameClean(p_in);
                                if (c_ev === null) return;
                                this.props.p_onCommit(c_ev);
                            },
                            undefined, undefined,
                            c_events,
                            { p_filter: fn_eventNameFilter, p_validate: fn_eventNameProblem });
                        return;
                    }
                    if (v !== c_value) this.props.p_onCommit(v);
                }}>
                {(c_value !== '' && c_events.includes(c_value) !== true) && (
                    <option value={c_value}>{c_value}</option>)}
                {c_value === '' && <option value="">{this.props.p_placeholder ?? '…'}</option>}
                {c_events.map((n) => <option key={c_role + 'ev' + n} value={n}>{n}</option>)}
                <option value={C_EVENT_NEW}>{fn_T('flowEventNew', 'new event…')}</option>
            </select>
        );
    }
}
