import React    from 'react';

import {EVENTS as js_event} from '../../../js/events/js_eventList.js'
import * as js_common from '../../../js/helpers/js_common.js'
import * as js_session from '../../../js/state/session.js'
import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages'
import {EventBridge} from '../../../js/hooks/EventBridge.jsx'
import { js_andruavAuth } from '../../../js/protocol/auth/js_andruav_auth.js'
import { js_surveyManager } from '../../../js/plan/js_survey_manager.js'
import { js_operation } from '../../../js/plan/js_operation.js'
import { fn_opFenceFromShape, fn_opFencePathStyle } from '../../../js/plan/js_op_fence.js'
import { fn_do_modal_alert } from '../../../js/app/js_main.js'
import { CONST_EXPERIMENTAL_FEATURES_ENABLED } from '../../../js/config/constants.js'
import i18n from '../../../js/i18n.js'


const DEFAULT_DISTANCE = 10;

class ClssShapeControl extends React.Component {
    constructor()
	{
		super ();
		this.state = {

		};

        // Refs to the form fields rendered by the subclasses. They are
        // declared on the parent so the shared fn_displayShapeData /
        // fn_editShape can read/write them. Each subclass attaches the
        // ref for the input it actually renders. ClssPolygonControl
        // renders #name_edit_shape / #chk_restricted_area (unique ids)
        // and attaches nameRef/chkRef so the name and restricted-area
        // checkbox work for polygon fences. distanceRef/radiusRef are
        // only attached by the subclasses that render those fields.
        this.nameRef = React.createRef();
        this.chkRef = React.createRef();
        this.hardRef = React.createRef();
        this.distanceRef = React.createRef();
        this.radiusRef = React.createRef();
    }

    fn_init ()
    {
        if (this.props.shape.m_geofenceInfo==null)
        {
            this.props.shape.m_geofenceInfo = {
                m_geoFenceName : ('fence_' + js_common.fn_generateRandomString(4)),
                m_valid : false,
                m_shouldKeepOutside : false,
                m_deleted: false
            };

        }

        this.fn_updateToolTip();
    }

    fn_updateCheckBox(p_ctrl)
    {
        // p_ctrl is a DOM element (e.target from fn_onCheck, or the chkRef
        // DOM node from fn_displayShapeData). jQuery addClass/removeClass
        // is replaced by classList; a null guard preserves the legacy
        // no-op when the checkbox ref is not attached (ClssPolygonControl).
        if (p_ctrl == null) return;
        if (this.props.shape.m_geofenceInfo.m_shouldKeepOutside === true)
        {
            p_ctrl.classList.add('bg-danger');
        }
        else
        {
            p_ctrl.classList.remove('bg-danger');
        }
    }

    fn_onCheck (e)
    {
        this.props.shape.m_geofenceInfo.m_shouldKeepOutside = e.target.checked;
        this.fn_updateCheckBox (e.target);

        this.fn_editShape();
        this.fn_syncOpFence();
    }

    /**
     * Hard-fence checkbox: a breach reports GEOFenceHit and the
     * operation's geofence handler decides the response (the v1 onboard
     * action codes are gone - v2 `hard` is a bool).
     */
    fn_onHardCheck (e)
    {
        this.props.shape.m_geofenceInfo.isHardFence = e.target.checked ? 1 : 0;

        this.fn_editShape();
        this.fn_syncOpFence();
    }

    /** re-upsert when this shape already backs an operation fence */
    fn_syncOpFence ()
    {
        if (this.props.shape.m_opFenceId === null || this.props.shape.m_opFenceId === undefined) return;
        this.fn_adoptAsOpFence(true);
    }

    /** "Hard fence" checkbox shared by all shape cards */
    fn_renderHardFenceCheck ()
    {
        return (
            <div className="form-check form-switch">
                <input className="form-check-input " type="checkbox" id='chk_hard_fence' ref={this.hardRef} onChange={(e) => this.fn_onHardCheck(e)}/>
                <label className="form-check-label" htmlFor="chk_hard_fence">Hard fence</label>
            </div>
        );
    }

    fn_displayShapeData ()
    {
        if (this.props.shape.m_geofenceInfo != null) {
            if (this.nameRef.current) this.nameRef.current.value = this.props.shape.m_geofenceInfo.m_geoFenceName;
            if (this.chkRef.current) this.chkRef.current.checked = this.props.shape.m_geofenceInfo.m_shouldKeepOutside;
            this.fn_updateCheckBox(this.chkRef.current);
            if (this.hardRef.current) this.hardRef.current.checked = (parseInt(this.props.shape.m_geofenceInfo.isHardFence) || 0) !== 0;
		}

     }

     /**
      * Update tooltip location and contents.
      */
     fn_updateToolTip()
     {
        this.props.shape.unbindTooltip();
        this.props.shape.bindTooltip(this.props.shape.m_geofenceInfo.m_geoFenceName, {sticky: true, permanent: true, className: "bg-transparent fence_tooltip border-0 fs-6 txt-theme-aware", opacity: 0.5, ffset: [0, 0] });
     }

     /**
      * Use this fence as a survey border: opens the zigzag-waypoints dialog.
      * The fence itself is left unchanged.
      */
     fn_renderSurveyButton ()
     {
        return (
            <button className="button btn-success ms-2" id='btn_fence_survey'
                title="Fill this area with zigzag (survey) waypoints"
                onClick={ () => js_surveyManager.fn_openDialog(this.props.shape)}>
                <i className="bi bi-grid-3x3-gap me-1"></i>Zigzag Waypoints
            </button>
        );
     }

     /**
      * TASK-P4A-12 — the fence card's commit: the drawn shape IS the
      * operation fence's editable geometry. Commits the edited fields
      * (name / restricted / hard / distance), converts the shape and
      * upserts it into op.fences — a shape that was already applied
      * updates its existing fence (tracked by shape.m_opFenceId) instead
      * of duplicating it; a rename moves the fence to the new id.
      * p_silent suppresses the result dialog for the auto-sync calls
      * (restricted/hard toggles and map geometry edits).
      */
     fn_adoptAsOpFence (p_silent)
     {
        this.fn_editShape();
        const c_fence = fn_opFenceFromShape(this.props.shape);
        if (c_fence === null)
        {
            if (p_silent !== true)
            {
                fn_do_modal_alert(i18n.t('opPanel:adoptFenceTitle'), i18n.t('opPanel:adoptFenceBadShape'));
            }
            return;
        }
        const c_res = js_operation.fn_upsertFence(c_fence, this.props.shape.m_opFenceId);
        if (c_res.ok === true)
        {
            this.props.shape.m_opFenceId = c_res.fence.id;
            // the stored fence at this sync — the op map editor skips
            // projecting the fence while this still holds (the shape
            // IS the fence's editable geometry)
            this.props.shape.m_opFenceDocSig = JSON.stringify(c_res.fence);
            this.props.shape.setStyle(fn_opFencePathStyle(c_res.fence));
            if (p_silent !== true)
            {
                fn_do_modal_alert(i18n.t('opPanel:adoptFenceTitle'),
                    i18n.t(c_res.updated === true ? 'opPanel:adoptFenceDoneUpd' : 'opPanel:adoptFenceDone', { id: c_res.fence.id }));
            }
            // flip the commit button to "Update operation fence"
            this.setState({'m_update': (this.state.m_update ?? 0) + 1});
        }
        else if (p_silent !== true)
        {
            fn_do_modal_alert(i18n.t('opPanel:adoptFenceTitle'),
                (c_res.errors ?? []).map((d) => ((d.path ?? '') !== '' ? d.path + ' — ' : '') + d.message).join('\n'));
        }
     }

     /**
      * The card's single commit button (TASK-P4A-12): "Use as operation
      * fence" first, then "Update operation fence" once the shape is
      * linked. Only with the v2 operation feature on.
      */
     fn_renderOpFenceButton ()
     {
        if (CONST_EXPERIMENTAL_FEATURES_ENABLED !== true) return null;
        const c_linked = this.props.shape.m_opFenceId !== null && this.props.shape.m_opFenceId !== undefined;
        return (
            <button className="button btn-info ms-2" id='btn_fence_op'
                title={i18n.t(c_linked ? 'opPanel:adoptFenceTipUpd' : 'opPanel:adoptFenceTip')}
                onClick={ () => this.fn_adoptAsOpFence()}>
                <i className="bi bi-diagram-3 me-1"></i>{i18n.t(c_linked ? 'opPanel:adoptFenceUpdate' : 'opPanel:adoptFence')}
            </button>
        );
     }

     fn_editShape ()
     {
            if (this.props.shape.m_geofenceInfo == null) {this.props.shape.m_geofenceInfo= {};}

			//this.props.shape.m_geofenceInfo.m_shouldKeepOutside = this.state.restricted!=null?this.state.restricted:false;
        	let v_name = this.nameRef.current ? this.nameRef.current.value : undefined;
            if (v_name === "" || v_name === null || v_name === undefined) v_name = ('fence_' + js_common.fn_generateRandomString(4));
			this.props.shape.m_geofenceInfo.m_geoFenceName      = v_name;
			this.props.shape.m_geofenceInfo.m_maximumDistance   = 0;

            if (this.props.shape.m_opFenceId !== null && this.props.shape.m_opFenceId !== undefined)
            {
                // a shape linked to an operation fence IS its rendering
                // (the op projection is suppressed for it) — wear the op
                // fence style so it matches workspace-drawn fences
                this.props.shape.setStyle(fn_opFencePathStyle({
                    keep: this.props.shape.m_geofenceInfo.m_shouldKeepOutside === true ? 'outside' : 'inside',
                    hard: (parseInt(this.props.shape.m_geofenceInfo.isHardFence) || 0) !== 0,
                }));
            }
            else
            {
                let color;
                if(this.props.shape.m_geofenceInfo.m_shouldKeepOutside) {color='#FF1493';} else {color='#32CD32';}
                this.props.shape.setStyle({
                    color: color
                });
            }
			this.props.shape.m_geofenceInfo.m_valid = true;
            this.fn_updateToolTip();
     }
}


class ClssPolygonControl extends ClssShapeControl {
    constructor()
	{
		super ();
	}

    fn_displayShapeData ()
    {
        super.fn_displayShapeData()

        if (this.props.shape.m_geofenceInfo != null) {
            // Polygon has no #distance input, so distanceRef is never
            // attached here — the guard preserves the legacy no-op where
            // the #geo #distance selector matched nothing.
            if (this.distanceRef.current) this.distanceRef.current.value = this.props.shape.m_geofenceInfo.m_maximumDistance;
        }

    }

    fn_editShape ()
	{
		super.fn_editShape ();
	}


    componentDidUpdate () {
        js_common.fn_console_log ("componentWillUpdate");
		this.fn_displayShapeData();
    }
    
    componentDidMount ()
    {
         js_common.fn_console_log ("componentDidMount");
		this.fn_displayShapeData();
    }
    
   
    render() {

        
        this.fn_init ();
        
        return (

            <div key={this.props.shape.id} id="geo" className="card txt-theme-aware bg-primary mb-3">
                <h4 className="card-header text-center">Polygon Fence</h4>
                <div className="card-body">
                <div className="form-group">
                    <label>Name</label>
                    <input type='text' id='name_edit_shape' ref={this.nameRef} className="form-control input-sm"  onChange={(e) => this.fn_editShape()}/>
                </div>
                <div className="form-check form-switch">
                <input className="form-check-input " type="checkbox" id='chk_restricted_area' ref={this.chkRef} onChange={(e) => this.fn_onCheck(e)}/>
                <label className="form-check-label" htmlFor="chk_restricted_area">Restricted Area</label>
                </div>
                {this.fn_renderHardFenceCheck()}
                {this.fn_renderSurveyButton()}
                {this.fn_renderOpFenceButton()}
                </div> 
            </div> 
            );
           
     }
}



class ClssPolylineControl extends ClssShapeControl {
    
    
    constructor()
	{
		super ();
	}

    fn_displayShapeData ()
    {
        super.fn_displayShapeData()
        if (this.props.shape.m_geofenceInfo.m_maximumDistance ==null)
        {
            this.props.shape.m_geofenceInfo.m_maximumDistance = DEFAULT_DISTANCE
        }
       if (this.distanceRef.current) this.distanceRef.current.value = Math.round(this.props.shape.m_geofenceInfo.m_maximumDistance);
     }

    fn_editShape ()
	{
		super.fn_editShape ();

        this.props.shape.m_geofenceInfo.m_maximumDistance = parseInt(this.distanceRef.current ? this.distanceRef.current.value : undefined);
	}


    componentDidUpdate () {
        js_common.fn_console_log ("componentWillUpdate");
		this.fn_displayShapeData();
    }
    
    componentDidMount ()
    {
         js_common.fn_console_log ("componentDidMount");
		this.fn_displayShapeData();
    }
    
   
    render() {

        this.fn_init ();

        return (

            <div key={this.props.shape.id} id="geo" className="card txt-theme-aware bg-primary mb-3">
                <h4 className="card-header  text-center">Polyline Fence</h4>
                <div className="card-body">
                <div className="form-group">
                    <label>Name</label>
                    <input type='text' id='name' ref={this.nameRef} className="form-control input-sm"  onChange={(e) => this.fn_editShape()}/>
                </div>
                <div className="form-check form-switch">
                    <input className="form-check-input " type="checkbox" id='chk' ref={this.chkRef} onChange={(e) => this.fn_onCheck(e)}/>
                    <label className="form-check-label" htmlFor="chk">Restricted Area</label>
                </div>
                {this.fn_renderHardFenceCheck()}
                <div className="form-group text-left"><label className="control-label">Minimum Distance</label> <div className="form-inline text-left"><input type='number' 		id='distance' ref={this.distanceRef} className="form-control" /> &nbsp; meters</div></div>
                {this.fn_renderOpFenceButton()}
                </div> 
            </div> 
                    );
           
     }
}


class ClssCircleControl extends ClssShapeControl {
    constructor()
	{
		super ();
	}

   

    fn_displayShapeData ()
    {
        super.fn_displayShapeData()

        if (this.radiusRef.current) this.radiusRef.current.value = Math.round(this.props.shape.getRadius());
    }

    fn_editShape ()
    {
        super.fn_editShape()

        this.props.shape.m_geofenceInfo.m_maximumDistance = parseInt(this.radiusRef.current ? this.radiusRef.current.value : undefined);
	}

   

    componentDidUpdate () {
        js_common.fn_console_log ("componentWillUpdate");
		this.fn_displayShapeData();
    }
    
    componentDidMount ()
    {
         js_common.fn_console_log ("componentDidMount");
		 this.fn_displayShapeData();
    }
    
   
    render() {

        this.fn_init ();
        
        return (

            <div key={this.props.shape.id} id="geo" className="card txt-theme-aware bg-primary mb-3">
		        <h4 className="card-header  text-center">Circle Fence</h4>
                <div className="card-body">
                <div className="form-group">
                    <label>Name</label>
                    <input type='text' id='name' ref={this.nameRef} className="form-control input-sm"  onChange={(e) => this.fn_editShape()}/>
                </div>
                <div className="form-check form-switch">
                <input className="form-check-input " type="checkbox" id='chk' ref={this.chkRef} onChange={(e) => this.fn_onCheck(e)}/>
                <label className="form-check-label" htmlFor="chk">Restricted Area</label>
                </div>
		        {this.fn_renderHardFenceCheck()}
                <div className="form-group text-left">
                        <label className="control-label">Radius</label> 
                        <div className="form-inline text-left">
                        <input type='number' id='radius' ref={this.radiusRef} className="form-control" readOnly/> &nbsp; meters
                        </div>
                </div>
                {this.fn_renderSurveyButton()}
                {this.fn_renderOpFenceButton()}
                </div> 
            </div> 
                    );
           
     }
}

class ClssRectangleControl extends ClssShapeControl {

    constructor()
	{
		super ();
		
    }

   
    componentDidUpdate () {
        js_common.fn_console_log ("componentWillUpdate");
		this.fn_displayShapeData();
    }
    
    componentDidMount ()
    {
         js_common.fn_console_log ("componentDidMount");
		this.fn_displayShapeData();
    }
    
   
    render() {

        this.fn_init ();

        return (
            <div key={this.props.shape.id} id="geo" className="card txt-theme-aware bg-primary mb-3">
                <h4 className="card-header  text-center">Rectangle Fence</h4>
                <div className="card-body">
                <div className="form-group">
                    <label>Name</label>
                    <input type='text' id='name' ref={this.nameRef} className="form-control input-sm" onChange={(e) => this.fn_editShape()}/>
                </div>
                <div className="form-check form-switch">
                <input className="form-check-input " type="checkbox" id='chk' ref={this.chkRef} onChange={(e) => this.fn_onCheck(e)}/>
                <label className="form-check-label" htmlFor="chk">Restricted Area</label>
                </div>
		        {this.fn_renderHardFenceCheck()}
                {this.fn_renderSurveyButton()}
                {this.fn_renderOpFenceButton()}
                </div>
            </div>
 		
		            );
     }
}




export default class ClssFence_Shape_Control extends React.Component {
  
    constructor()
	{
		super ();
		this.state = {
			// EE_onSocketStatus only fires on a status CHANGE: the
            // workspace/classic switch remounts this control, so seed
            // from the socket's live status instead of waiting.
            is_connected: js_session.fn_getAndruavWS()?.getSocketStatus() === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED
		};


        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription.
    }



    fn_onSocketStatus (p_params) {

        if (p_params.status === js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED)
        {
            this.setState({is_connected:true});
        }
        else
        {
            this.setState({is_connected:false});
        }
    }


    fn_onShapeCreated (p_shape)
    {
        // Mission waypoint markers are not fences; ignore them here.
        if (p_shape.pm.m_shape_type === 'Marker') return;

        js_common.fn_console_log ("fn_onShapeCreated: " + p_shape);
        this.setState({m_shape: p_shape});
    }


    /**
     *
     * @param {*} p_event
     *      p_event
            {
                latlng: { lat, lng}
                target: shape
            }
     */
    fn_onShapeSelected (p_event)
    {
        this.setState({m_shape: p_event});
    }

    fn_onShapeEdited(p_shape)
    {
        if (p_shape.pm.m_shape_type === 'Marker') return;
        // a shape that backs an operation fence stays in sync on the map:
        // vertex edits rebuild the fence's geometry into op.fences
        if (p_shape.m_opFenceId !== null && p_shape.m_opFenceId !== undefined)
        {
            const c_fence = fn_opFenceFromShape(p_shape);
            if (c_fence !== null)
            {
                const c_res = js_operation.fn_upsertFence(c_fence, p_shape.m_opFenceId);
                if (c_res.ok === true)
                {
                    p_shape.m_opFenceId = c_res.fence.id;
                    p_shape.m_opFenceDocSig = JSON.stringify(c_res.fence);
                }
            }
        }
        this.setState({m_shape: p_shape});
    }

    fn_onShapeDeleted (p_shape)
    {
        if (p_shape.pm.m_shape_type === 'Marker') return;

        // the shape was the operation fence's editable geometry — its
        // deletion removes the fence from the operation too
        if (p_shape.m_opFenceId !== null && p_shape.m_opFenceId !== undefined)
        {
            js_operation.fn_removeFence(p_shape.m_opFenceId);
            p_shape.m_opFenceId = null;
            p_shape.m_opFenceDocSig = null;
        }
        if (p_shape.m_geofenceInfo!= null)
        {
            p_shape.m_geofenceInfo.m_deleted = true;
        }
        this.setState({m_shape: null});
    }

    
    componentWillUnmount () {
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.
    }

    _renderswitch (v_unit)
    {
        switch (this.state.m_shape.pm.m_shape_type)
        {
            case 'Marker':
            break;
            
            case 'Rectangle':
                v_unit.push (<ClssRectangleControl key={this.state.m_shape} shape = {this.state.m_shape}></ClssRectangleControl>);
            break;   

            case 'Circle':
                v_unit.push (<ClssCircleControl key={this.state.m_shape} shape = {this.state.m_shape}></ClssCircleControl>);
            break;

            case 'Polygon':
                v_unit.push (<ClssPolygonControl key={this.state.m_shape} shape = {this.state.m_shape}></ClssPolygonControl>);
            break;
        
            case 'Line':
                v_unit.push (<ClssPolylineControl key={this.state.m_shape} shape = {this.state.m_shape}></ClssPolylineControl>);
            break;

            default:
                v_unit.push (<h4 key='FCSCtrld1' >Please Create or Select a Region</h4>);
            break;
        }

    }
    
    render() {
   
        let v_unit = [];
        

        if ((this.state.m_shape === null || this.state.m_shape === undefined) 
        || ((this.state.m_shape.m_geofenceInfo !== null && this.state.m_shape.m_geofenceInfo !== undefined) && (this.state.m_shape.m_geofenceInfo.m_deleted === true))
        )
        {
            v_unit.push (<h6 key='FCSCtrl1' >Please Select A Shape</h6>);
        }
        else
        {
            if (this.state.is_connected === true)
            {
                // Defense-in-depth: view-mode (and other no-geofence-bit)
                // accounts cannot mutate fences. The route guard already
                // keeps them off the planning page, but this component could
                // be mounted elsewhere — gate it here too.
                if (!js_andruavAuth.fn_do_canGeofence())
                {
                    v_unit.push (<h4 key='FCSCtrlRO' className='text-warning'>View only — geofence editing is disabled.</h4>);
                }
                else
                {
                    this._renderswitch(v_unit);
                }
            }
            else
            {
                v_unit.push (<h4 key='FCSCtrl2'>Please login first.</h4>)    ;
            }
        }
        
       
       

    return (

                <div key='ClssFence_Shape_Control'>
                    <EventBridge eventName={js_event.EE_onSocketStatus} onEvent={(p_params) => this.fn_onSocketStatus(p_params)} />
                    <EventBridge eventName={js_event.EE_onShapeCreated} onEvent={(p_shape) => this.fn_onShapeCreated(p_shape)} />
                    <EventBridge eventName={js_event.EE_onShapeSelected} onEvent={(p_event) => this.fn_onShapeSelected(p_event)} />
                    <EventBridge eventName={js_event.EE_onShapeEdited} onEvent={(p_shape) => this.fn_onShapeEdited(p_shape)} />
                    <EventBridge eventName={js_event.EE_onShapeDeleted} onEvent={(p_shape) => this.fn_onShapeDeleted(p_shape)} />
                    {v_unit}
                </div>
            );
    }
};
