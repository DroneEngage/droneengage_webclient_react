/**
 * WC-0071 — ClssEventNameInput: the one event-name control.
 *
 * Every place that takes an event name (gate wait, branch if_event,
 * emit, trigger) uses this control — it is the same thing, so it is the
 * same control. The shape follows the At-this-waypoint signal picker:
 * a dropdown of the known events plus a text field for any new dotted
 * name.
 *
 * The dropdown lists p_suggestions — [{value, label, desc}] as
 * js_operation.fn_eventNameSuggestions() returns them: the operation's
 * declared events first, then the reserved op and sys names. Picking
 * one commits at once. The text field takes any dotted name for events
 * the list cannot know (capability facts such as phone.sms_go.received):
 * upper case is converted to lower case (the workspace case rule), a
 * name that is still invalid after conversion is refused — the field
 * reverts and the stored value stays untouched.
 *
 * Valid names: dotted lowercase segments (operation.v2.schema.json
 * eventName) or a v1.<n> legacy version event.
 *
 * props:
 *   p_value       — the stored event name
 *   p_suggestions — [{value, label, desc}] offered in the dropdown
 *   p_onCommit    — fn(name): one commit per pick or valid blur
 *   p_dataRole    — data-role prefix for tests
 *   p_title       — tooltip
 *   p_inputWidth  — text field width (default 130px)
 */
import React from 'react';

const c_inputCls = 'form-control form-control-sm txt-theme-aware bg-dark';
const c_selectCls = 'form-select form-select-sm w-auto txt-theme-aware bg-dark';

const C_EVENT_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const C_VERSION_RE = /^v1\.\d+$/;

/** convert + validate: the cleaned name, or null when unusable */
export function fn_eventNameClean(p_raw) {
    // the case rule: convert, never refuse on case alone
    const v = (p_raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
    if (v === '') return null;
    if (C_EVENT_RE.test(v) || C_VERSION_RE.test(v)) return v;
    return null;
}

export class ClssEventNameInput extends React.Component {
    render() {
        const c_value = this.props.p_value ?? '';
        const c_suggestions = this.props.p_suggestions ?? [];
        const c_known = c_suggestions.some((s) => s.value === c_value);
        const c_role = this.props.p_dataRole ?? 'event-name';
        return (
            <span className="d-inline-flex align-items-center gap-1" data-role={c_role + '-wrap'}>
                <select className={c_selectCls} data-role={c_role + '-pick'}
                    style={{ maxWidth: '150px' }}
                    title={this.props.p_title ?? 'pick a known event'}
                    value=""
                    onChange={(e) => {
                        if (e.target.value !== '') this.props.p_onCommit(e.target.value);
                    }}>
                    <option value="">events…</option>
                    {c_suggestions.map((s) => (
                        <option key={c_role + 'o' + s.value} value={s.value} title={s.desc ?? ''}>
                            {s.value}{s.label !== undefined ? ' — ' + s.label : ''}
                        </option>))}
                </select>
                <input type="text" className={c_inputCls}
                    style={{ width: this.props.p_inputWidth ?? '130px' }}
                    key={c_role + 'txt' + c_value}
                    data-role={c_role}
                    title={(this.props.p_title ?? 'event name') + ' — pick from the list or type any dotted name'}
                    defaultValue={c_value}
                    onBlur={(e) => {
                        const v = fn_eventNameClean(e.target.value);
                        if (v === null) { e.target.value = c_value; return; }
                        if (v !== c_value) this.props.p_onCommit(v);
                    }} />
                {!c_known && c_value !== '' && C_EVENT_RE.test(c_value) && (
                    <span className="text-muted" style={{ fontSize: '11px' }}
                        data-role={c_role + '-custom'} title="a capability fact or a name declared nowhere yet">◇</span>)}
            </span>
        );
    }
}
