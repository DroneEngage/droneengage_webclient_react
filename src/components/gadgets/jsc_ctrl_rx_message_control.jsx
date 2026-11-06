import React from 'react';

import { subscribeUnitField } from '../../js/store/unitStore.js'
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages'


export class ClssRX_MESSAGE extends React.Component {
    constructor(props) {
        super(props);
        this.state = {
            m_update: 0,
        };
        this.m_flag_mounted = false;
        this.m_unsubs = [];
    }

    componentDidMount() {
        this.m_flag_mounted = true;
        // Field-granular re-render: only re-render when the message counters
        // change, not on every coarse EE_unitUpdated for the whole unit.
        const partyId = this.props.p_unit?.getPartyID();
        if (partyId) {
            const me = this;
            const fn_onField = () => {
                if (me.m_flag_mounted === false) return;
                me.setState(prevState => ({ m_update: prevState.m_update + 1 }));
            };
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Messages.m_messages_in', fn_onField));
            this.m_unsubs.push(subscribeUnitField(partyId, 'm_Messages.m_received_msg', fn_onField));
        }
    }

    componentWillUnmount() {
        this.m_flag_mounted = false;
        for (const fn of this.m_unsubs) fn();
        this.m_unsubs = [];
    }

    render() {
        const { p_unit } = this.props;

        let msg = [];

        const msg_in = p_unit.m_Messages.m_messages_in;
        const msg_in_mavlink = p_unit.m_Messages.m_messages_in_mavlink;

        let i = 0;
        Object.keys(msg_in).forEach(key => {
            i += 1;
            if (js_andruavMessages.message_names[key] == null)
            {
                js_andruavMessages.message_names[key] = key;
            }
            msg.push(
                <tr key={key + i} className='si-09x'>
                    <td>
                        <small>{js_andruavMessages.message_names[key]}</small>
                    </td>
                    <td>
                        <small>{msg_in[key]}</small>
                    </td>
                </tr>);
        });
        Object.keys(msg_in_mavlink).forEach(key => {
            i += 1;
            if (js_andruavMessages.message_names[key] == null)
            {
                js_andruavMessages.message_names[key] = key;
            }

            msg.push(
                <tr key={key + i} className='si-09x'>
                    <td className='text-success'>
                        <small>{"MAV >> " + js_andruavMessages.message_names[key]}</small>
                    </td>
                    <td>
                        <small>{msg_in_mavlink[key]}</small>
                    </td>
                </tr>);
        });

        return (<div key={'ClssRX_MESSAGE' + p_unit.getPartyID()} className=" h-100 overflow-scroll">
            <table className="table table-dark table-striped si-09x">
                <thead>
                    <tr key={'ClssRX_MESSAGE1' + p_unit.getPartyID()}>
                        <th scope="col">MSG&nbsp;ID</th>
                        <th scope="col">Count</th>
                    </tr>
                </thead>
                <tbody>
                    {msg}
                </tbody>
            </table>
       </div>);
    }
}
