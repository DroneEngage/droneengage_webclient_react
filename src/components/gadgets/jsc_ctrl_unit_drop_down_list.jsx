import React    from 'react';
import * as js_session from '../../js/state/session.js';


import * as js_common from '../../js/helpers/js_common.js'

import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import {js_localStorage} from '../../js/state/js_localStorage.js'
import {ClssCtrlUnitIcon} from './jsc_ctrl_unit_icon.jsx'
import {ClssCtrlSupervisorMissionMap} from './jsc_ctrl_supervisor_mission_map.jsx'
import {EventBridge} from '../../js/hooks/EventBridge.jsx'

/**
 * List all units in combobox with icon next to it.
 * 
 * properties:
 * p_partyID
 * p_fixed_list = [ [value,text, text-color], [value,text, text-color],...]
 * p_filter(unit) = false leaves the unit out of the list (optional)
 * p_showMissionMap = false hides the supervisor mission buttons next to the list
 * 
 * event:
 * onSelectUnit(partyID)
 * 
 */
export class ClssAndruavUnitDropDownList extends React.Component {


    constructor(props)
	{
		super(props);
        this.state = {
            m_update: 0,
            m_selected_party_id: "0"
        };

        this.m_flag_mounted = false;
        
        this.key = Math.random().toString();

        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription. This replaces the manual constructor
        // fn_subscribe / componentWillUnmount fn_unsubscribe pairing.

    }

       

    componentDidMount() {
        this.m_flag_mounted = true;
        this.state.m_selected_party_id = this.props.p_partyID;
        if (this.state.m_selected_party_id === null || this.state.m_selected_party_id === undefined)
        {
            this.state.m_selected_party_id = "0";
        }
        this.setState({'m_update': this.state.m_update +1});
    }

    componentDidUpdate(prevProps) {
        // Check if the prop has changed
        if (prevProps.p_partyID !== this.props.p_partyID) {
            this.state.m_selected_party_id = this.props.p_partyID;
            if (this.state.m_selected_party_id === null || this.state.m_selected_party_id === undefined)
            {
                this.state.m_selected_party_id = "0";
            }
            this.setState({'m_update': this.state.m_update +1});
        }
        
    }

    fn_onPreferenceChanged(me)
    {
        if (me.m_flag_mounted === false)return ;
        me.setState({'m_update': me.state.m_update +1});
    }

    componentWillUnmount () {
        this.m_flag_mounted = false;
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.
    }

    
    fn_unitOnlineChanged (me,p_andruavUnit)
    {
        if (me.m_flag_mounted === false)return ;
        
        // render is initiated via updating state
        me.setState({ 'm_update': me.state.m_update+1});
    }

    /**
     * A unit was deleted from the webclient (EE_unitRemoved): repaint the
     * options list and reset the selection if the removed unit was chosen.
     */
    fn_unitRemoved (me,p_andruavUnit)
    {
        if (me.m_flag_mounted === false)return ;

        const c_partyID = p_andruavUnit?.getPartyID?.();
        if ((c_partyID) && (me.state.m_selected_party_id === c_partyID))
        {
            me.state.m_selected_party_id = "0";
        }

        me.fn_unitOnlineChanged (me,p_andruavUnit);
    }

    fn_unitAdded (me,p_andruavUnit)
    {
        if (me.m_flag_mounted === false)return ;

        js_common.fn_console_log ("REACT:fn_unitAdded" );

        me.fn_unitOnlineChanged (me,p_andruavUnit);
    }

    fn_onSelectUnit(e)
    {
        this.state.m_selected_party_id = e.target.value;

        if (this.props.onSelectUnit !== null && this.props.onSelectUnit !== undefined)
        {
            // partyid = e.target.value;
            this.props.onSelectUnit(e.target.value);
        }

        this.setState({ 'm_update': this.state.m_update+1});
    }

    render() 
    {
        const me = this;
            
        const v_unitList = js_session.fn_getAndruavUnitList();
        let sortedPartyIDs;
        if (v_unitList === null || v_unitList === undefined)
        {
            sortedPartyIDs = [];
        }
        else if (js_localStorage.fn_getUnitSortEnabled() === true)
        {
            // Sort the array alphabetically
            // returns array
            sortedPartyIDs = v_unitList.fn_getUnitsSortedBy_APID();
        }
        else
        {
            // returns list
            sortedPartyIDs = v_unitList.fn_getUnitsSorted();
        }
        
        const v_prop = this.props;
        let units_details = [];
        let v_css_select = ' txt-theme-aware ';

        if (this.props.p_fixed_list !== undefined)
        {
            this.props.p_fixed_list.forEach((value, index, array)=> {
                units_details.push(<option key={value[0] + this.key} className={"col-6 " + value[2]} value={value[0]}>{value[1]}</option>);
            });

        }
        else
        {
            units_details.push(<option key={this.key + "00"} className="col-6 txt-theme-aware" value="0">n/a</option>);
        }

        sortedPartyIDs.map(function (object)
        {
            
            const partyID = object.getPartyID();
            const v_andruavUnit = object;
            
            // dont display if unit is not defined yet.
            if ((v_andruavUnit === null || v_andruavUnit === undefined) || (v_andruavUnit.m_defined !== true))return ;
            if (v_prop.p_filter !== undefined && v_prop.p_filter(v_andruavUnit) !== true) return ;
            
            if (v_andruavUnit.m_IsGCS === false)
            {
                let css_unit = 'text-success fw-bold';
                let txt_unit = v_andruavUnit.m_unitName;
                if ((v_andruavUnit.m_IsDisconnectedFromGCS === true) || (v_andruavUnit.m_IsShutdown === true))
                {
                    css_unit = 'txt-theme-aware';
                    txt_unit += ' --- offline';
                } 
                
                const v_selected = (partyID === me.props.p_partyID);
                units_details.push(<option key={me.key + partyID} 
                    className={css_unit} 
                    value={partyID}
                    >{txt_unit}</option>);

                    
                    if (v_selected === true)
                    {
                        v_css_select = css_unit;
                    }
            }
        });

        const v_andruavUnit = v_unitList?.fn_getUnit(this.state.m_selected_party_id);


        return (
                <div className={`form-group${this.props.className ? " " + this.props.className : ""}`}>
                    <EventBridge eventName={js_event.EE_unitAdded} onEvent={(p_andruavUnit) => this.fn_unitAdded(this, p_andruavUnit)} />
                    <EventBridge eventName={js_event.EE_unitRemoved} onEvent={(p_andruavUnit) => this.fn_unitRemoved(this, p_andruavUnit)} />
                    <EventBridge eventName={js_event.EE_unitOnlineChanged} onEvent={(p_andruavUnit) => this.fn_unitOnlineChanged(this, p_andruavUnit)} />
                    <label htmlFor={this.key + 'combo_list'} className="col-3 txt-theme-aware al_r pe-2 "><small><b>{this.props.p_label}</b></small></label>
                    <select multiple="" className={'col-7 bg-dark ' + v_css_select} id={this.key + 'combo_list'} value={this.state.m_selected_party_id } onChange={(e) => this.fn_onSelectUnit(e)}>
                        {units_details}
                    </select>
                    <ClssCtrlUnitIcon className="ms-2 p-1" p_unit={v_andruavUnit}/>
                    {this.props.p_showMissionMap !== false && (
                        <ClssCtrlSupervisorMissionMap key={this.state.m_selected_party_id} p_unit={v_andruavUnit}/>)}
                </div>

        );
    }
}