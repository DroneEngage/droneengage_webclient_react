import * as js_session from '../../js/state/session.js';
import { CONST_EXPERIMENTAL_FEATURES_ENABLED } from '../../js/config/constants.js';

import React from 'react';

import FileSaver from 'file-saver';

import { js_eventEmitter } from '../../js/events/js_eventEmitter.js'
import { js_dialogs } from '../../js/app/dialogService.js'
import * as js_common from '../../js/helpers/js_common.js'
import {EVENTS as js_event} from '../../js/events/js_eventList.js'
import * as js_andruavUnit from '../../js/model/js_andruavUnit.js'
import * as js_andruavMessages from '../../js/protocol/messages/js_andruavMessages.js'

import { fn_showMap, fn_gotoUnit, fn_takeLocalImage, fn_startrecord } from '../../js/app/js_main.js'
import ClssCtrlGpioFlash from '../gadgets/jsc_ctrl_gpio_flash.jsx'
import ClssCtrlObjectTracker from '../gadgets/jsc_ctrl_tracker_button.jsx'
import ClssCtrlObjectTrackerAIList from '../gadgets/jsc_ctrl_tracker_ai_list.jsx'
import ClssCtrlVideoFPS from '../gadgets/jsc_ctrl_video_fps_control.jsx'
import { ClssCtrlDrone_Altitude_Ctrl as ClssCtrlDroneAltitudeCtrl } from '../gadgets/jsc_ctrl_altitude_control.jsx'
import { ClssCtrlDrone_Speed_Ctrl as ClssCtrlDroneSpeedCtrl } from '../gadgets/jsc_ctrl_speed_control.jsx'
import ClssCtrlDroneFlightModeCtrl from '../gadgets/jsc_ctrl_flight_mode_control.jsx'
import { ClssCtrlDEPilot } from '../de_pilot/jsc_ctrl_depilot.jsx'
import ClssCtrlDistanceToMeControl from '../gadgets/jsc_ctrl_distance_to_me_control.jsx'
import ClssCtrlOpacityControl from '../gadgets/jsc_ctrl_opacity_control.jsx'
import ClssCtrlViewlinkControl from '../gadgets/jsc_ctrl_viewlink_control.jsx'
import ClssCtrlTrackedCamera from './jsc_ctrl_tracked_camera.jsx'
import ClssCtrlCaptureQuality from './jsc_ctrl_capture_quality.jsx'
import ClssCtrlIrFusion from './jsc_ctrl_ir_fusion.jsx'
import ClssCVideoHUDOverlay from './jsc_videoHUDOverlayComponent.jsx'

import ClssCVideoTrackerLayer from './jsc_videoTrackerLayer.jsx'
import {EventBridge} from '../../js/hooks/EventBridge.jsx'

export default class ClssCVideoScreen extends React.Component {

    constructor() {
        super();
        this.state = {
            m_flash: js_andruavMessages.CONST_FLASH_DISABLED,
            m_flash_enabled: false,
            m_zoom: 0.0,
            intervalId: null,
            // isDrawing, startX, startY, currentRect are now instance variables
            drawnRectangles: [], // Still in state if you want to render persistent rectangles
            m_update: 0, // Keep a dummy state update for force-re-renders if needed elsewhere.
            m_gimbal_enabled: true,
            m_open_video_dialog: null,
            m_dialog_anchor: null
        };

        
        this.m_flag_mounted = false;

        
        // --- Mouse Drawing Instance Variables ---
        this.isDrawing = false;
        this.startX = 0;
        this.startY = 0;
        this.startClientX = 0;
        this.startClientY = 0;
        // Use an object to hold current drawing rectangle's visual properties
        this.currentDrawingRect = {
            left: 0,
            top: 0,
            width: 0,
            height: 0
        };
        // --- End Mouse Drawing Instance Variables ---


        

        this.key = Math.random().toString();
        this.drawingContainerRef = React.createRef(); // Ref to your main div
        this.selectionBoxRef = React.createRef(); // Ref for selection visual feedback

        this.m_mirrored = false;
        this.m_transform_rotated = "";
        this.m_transform_mirrored = "";
        this.videoRef = React.createRef();
        this.m_rotation = 0;

        this.m_rotations = [0, 90, 180, 270];
        this.m_local_rotations = ["rotate(0deg)", "rotate(90deg)", "rotate(180deg)", "rotate(270deg)"];

        // Video fit modes: contain, width, height, stretch
        this.m_videoFitModes = ["video_fit_contain", "video_fit_width", "video_fit_height", "video_fit_stretch"];
        this.m_videoFitModeLabels = ["Fit (Contain)", "Fit Width (100%)", "Fit Height (100%)", "Stretch (Fill)"];
        this.m_videoFitModeIcons = ["bi bi-arrows-expand css_large_icon text-primary", "bi bi-arrow-left-right css_large_icon text-success", "bi bi-arrow-down-up css_large_icon text-primary", "bi bi-arrows-fullscreen css_large_icon text-success"];
        this.m_videoFitModeIndex = 0;

        // Gimbal control modes: disabled, enabled
        this.m_gimbalModeLabels = ["Gimbal Control Disabled", "Gimbal Control Enabled"];
        this.m_gimbalModeIcons = ["bi bi-arrows-expand txt-theme-aware cursor_hand css_large_icon text-muted", "bi bi-crosshair txt-theme-aware cursor_hand css_large_icon text-warning"];
        this.m_gimbalModeIndex = 0;

        // Event subscriptions are owned by EventBridge siblings rendered
        // below (see render()), which auto-unsubscribe on unmount via
        // useEventSubscription.

    }
    
    fnl_toggleVideoDialog(p_name, e) {
        if (p_name === null || this.state.m_open_video_dialog === p_name) {
            this.setState({ m_open_video_dialog: null, m_dialog_anchor: null });
            return;
        }
        let anchor = { x: 80, y: 90 };
        if (e && e.currentTarget && e.currentTarget.getBoundingClientRect) {
            const rect = e.currentTarget.getBoundingClientRect();
            anchor = {
                x: Math.max(8, Math.min(rect.left, window.innerWidth - 370)),
                y: rect.bottom + 8
            };
        }
        this.setState({ m_open_video_dialog: p_name, m_dialog_anchor: anchor });
    }

    fn_videoStreamChanged(p_obj) {
        // Re-render when video stream starts or stops for this track
        if (this.props.obj.v_unit === p_obj.andruavUnit.getPartyID() &&
            this.props.obj.v_track === p_obj.talk.targetVideoTrack) {
            if (this.m_flag_mounted) {
                this.setState({ 'm_update': this.state.m_update + 1 });
            }
        }
    }


    componentDidMount() {
        this.fn_lnkVideo();
        const me = this;

        this.m_flag_mounted = true;

        // Listen for fullscreen changes to update toolbar visibility
        this.fnl_handleFullscreenChange = () => {
            if (me.m_flag_mounted) {
                me.setState({ 'm_update': me.state.m_update + 1 });
            }
        };
        document.addEventListener('fullscreenchange', this.fnl_handleFullscreenChange);
        document.addEventListener('webkitfullscreenchange', this.fnl_handleFullscreenChange);
        document.addEventListener('mozfullscreenchange', this.fnl_handleFullscreenChange);
        document.addEventListener('MSFullscreenChange', this.fnl_handleFullscreenChange);
    }


    componentDidUpdate() {
        this.fn_lnkVideo();
    }


    componentWillUnmount() {
        // Unsubscription is handled automatically by the EventBridge
        // siblings (useEventSubscription) on unmount.

        // Remove fullscreen event listeners
        document.removeEventListener('fullscreenchange', this.fnl_handleFullscreenChange);
        document.removeEventListener('webkitfullscreenchange', this.fnl_handleFullscreenChange);
        document.removeEventListener('mozfullscreenchange', this.fnl_handleFullscreenChange);
        document.removeEventListener('MSFullscreenChange', this.fnl_handleFullscreenChange);
    }

    
    fn_gotoUnit_byPartyID() {
        fn_showMap();
        fn_gotoUnit(this.props.obj.v_unit);
    }


    fnl_switchcam(e, p_obj) {
        js_session.fn_getAndruavFacade().API_SwitchCamera(this.props.obj.v_unit, p_obj.v_track);
    }


    fnl_takeLocalImage() {
        const c_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (!c_andruavUnit) return;
        fn_takeLocalImage(c_andruavUnit, this.props.obj.v_track);
    }


    fnl_stoprecord(p_andruavUnit, p_activeTrack, p_blob) {

        let filename = 'video_';
        if (p_andruavUnit !== null && p_andruavUnit !== undefined) {
            filename = filename + p_andruavUnit.m_unitName;
        }

        // TODO implement
        FileSaver.saveAs(p_blob, filename);
        let talk = p_andruavUnit.m_Video.m_videoactiveTracks[p_activeTrack];
        talk.videoRecording = false;
        js_eventEmitter.fn_dispatch(js_event.EE_videoStreamRedraw, { 'andruavUnit': p_andruavUnit, 'v_track': p_activeTrack });
    }


    fnl_recordVideo() {
        let v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (v_andruavUnit === null || v_andruavUnit === undefined) {
            return;
        }

        let v_me = this;
        let v_activeTrack = v_andruavUnit.m_Video.m_videoactiveTracks[this.props.obj.v_track];
        if (v_activeTrack === null || v_activeTrack === undefined) {
            return;
        }
        //if ((v_activeTrack.mmRTC !== null && v_activeTrack.mmRTC !== undefined) && (v_activeTrack.mmRTC.isStoppedRecording === false))
        if ((v_activeTrack.videoRecording === true) && (v_activeTrack.recorderObject !== null && v_activeTrack.recorderObject !== undefined)) {
            const recorder = v_activeTrack.recorderObject;
            recorder.stopRecording(() => {
                const videoBlob = recorder.getBlob();
                v_me.fnl_stoprecord(v_andruavUnit, v_me.props.obj.v_track, videoBlob);
                v_activeTrack.recorderObject = null;
            });
        }
        else {
            js_common.fn_console_log("start recording");
            fn_startrecord(v_andruavUnit, this.props.obj.v_track);

        }
    }



    fnl_stopVideo() {
        let v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (v_andruavUnit === null || v_andruavUnit === undefined) return;
        const v_talk = v_andruavUnit.m_Video.m_videoactiveTracks[this.props.obj.v_track];
        if (v_talk === null || v_talk === undefined) return;
        v_talk.hangup(true);
        js_session.fn_getAndruavFacade().API_CONST_RemoteCommand_streamVideo(v_andruavUnit, false, v_talk.number, this.props.obj.v_track);
        v_andruavUnit.m_Video.VideoStreaming = js_andruavUnit.CONST_VIDEOSTREAMING_OFF;
        
        // Dispatch event to close the whole tab
        js_eventEmitter.fn_dispatch(js_event.EE_videoTabClose, {
            unitPartyID: this.props.obj.v_unit,
            trackID: this.props.obj.v_track
        });
        
        if (this.m_flag_mounted === false)return ;
        this.setState({'m_update': this.state.m_update +1});
    }



    fn_videoRedraw(p_obj) {
        if (this.props.obj.v_unit !== p_obj.andruavUnit.getPartyID()) {
            return;
        }
        if (this.props.obj.v_track !== p_obj.v_track) {
            return;
        }
        if (this.m_flag_mounted === false)return ;
        this.setState({'m_update': this.state.m_update +1});
    }



    fn_flashChanged(p_obj) {
        if (this.props.obj.v_unit !== p_obj.p_unit.getPartyID()) {
            return;
        }

        // flash value: f
        if ((!p_obj.p_jmsg.hasOwnProperty('f'))
            || (typeof p_obj.p_jmsg['f'] !== 'number')) return;

        const flashValue = p_obj.p_jmsg['f'];
        js_common.fn_console_log("Flash Updated", flashValue);
        if (this.m_flag_mounted === false)return ;
        this.setState({ m_flash: flashValue, 'm_update': this.state.m_update +1});
    }

    fn_zoomChanged(p_obj) {
        if (this.props.obj.v_unit !== p_obj.p_unit.getPartyID()) {
            return;
        }

        // zoom value: b
        if ((!p_obj.p_jmsg.hasOwnProperty('b'))
            || (typeof p_obj.p_jmsg['b'] !== 'number')) return;

        const zoomValue = (p_obj.p_jmsg['b'] !== 0.0);
        js_common.fn_console_log("Zoom Updated", zoomValue);
        if (this.m_flag_mounted === false)return ;
        this.setState({ m_zoom: zoomValue, 'm_update': this.state.m_update +1});
    }

    // Convert a client (screen) coordinate to normalized coordinates within the rendered video area (0..1)
    // Returns null if the client point is outside the video content rect.
    // Applies inverse of local display transforms (rotation, mirroring) to map back to source video coordinates.
    fn_normalizeClientPointToVideo(clientX, clientY) {
        const videoEl = this.videoRef && this.videoRef.current;
        if (!videoEl) return null;
        const vr = videoEl.getBoundingClientRect();
        if (vr.width <= 0 || vr.height <= 0) return null;
        // Coordinates relative to rendered video box (display space)
        const xd = (clientX - vr.left) / vr.width;
        const yd = (clientY - vr.top) / vr.height;
        if (xd < 0 || xd > 1 || yd < 0 || yd > 1) return null;

        // Inverse rotation: map displayed (xd, yd) back to source (xr, yr)
        let xr = xd;
        let yr = yd;
        const rotIdx = this.m_rotation % 4;
        if (rotIdx === 1) {           // 90deg
            xr = yd;
            yr = 1 - xd;
        } else if (rotIdx === 2) {    // 180deg
            xr = 1 - xd;
            yr = 1 - yd;
        } else if (rotIdx === 3) {    // 270deg
            xr = 1 - yd;
            yr = xd;
        }

        // Inverse mirror (scaleX)
        if (this.m_mirrored === true) {
            xr = 1 - xr;
        }

        // Clamp
        xr = Math.max(0, Math.min(1, xr));
        yr = Math.max(0, Math.min(1, yr));
        return { x: xr, y: yr };
    }

    fn_lnkVideo() {
        const c_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (c_andruavUnit === null || c_andruavUnit === undefined) return;
        const c_talk = c_andruavUnit.m_Video.m_videoactiveTracks[this.props.obj.v_track];
        if (c_talk === null || c_talk === undefined) return;
        const v_video = window.document.getElementById("videoObject" + c_talk.targetVideoTrack);
        if (v_video === null || v_video === undefined) return;

        // componentDidUpdate runs on every re-render of this component, including ones
        // unrelated to this video (e.g. mobile telemetry ticks re-rendering the whole page
        // tree). Reassigning srcObject / calling play() unconditionally on each of those
        // resets the live WebRTC frame and is what was causing the compact-mode flicker.
        // Only touch the element when the stream actually changed.
        if (v_video.srcObject === c_talk.stream) return;
        v_video.srcObject = c_talk.stream;

        // Compact mode (mobile): ensure autoplay works outside a user gesture by
        // forcing muted + playsInline and kicking play() after srcObject is assigned.
        if (this.props.p_compact === true) {
            v_video.muted = true;
            v_video.playsInline = true;
            const p = v_video.play();
            if (p && typeof p.catch === 'function') {
                p.catch(() => {});
            }
        }
    }

    fnl_requestPictureInPicture(p_andruavUnit, videoTrackID) {
        const c_talk = p_andruavUnit.m_Video.m_videoactiveTracks[videoTrackID];
        if (c_talk === null || c_talk === undefined) {
            return;
        }
        // The legacy jQuery wrapped an id selector and took [0]; that is
        // equivalent to document.getElementById for an id selector — use the
        // DOM API directly.
        const c_video = document.getElementById('videoObject' + c_talk.targetVideoTrack);
        if (c_video === null || c_video === undefined) {
            return;
        }

        c_video.requestPictureInPicture();

    }

    fnl_requestPIP() {
        const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);

        if (v_andruavUnit === null || v_andruavUnit === undefined) {
            return;
        }


        if (v_andruavUnit.m_Video.m_videoactiveTracks[this.props.obj.v_track] == null) {
            return;
        }

        if ((v_andruavUnit.m_Video.m_videoactiveTracks[this.props.obj.v_track].mmRTC != null)) {
            this.fnl_requestPictureInPicture(v_andruavUnit, this.props.obj.v_track);
        }
        else {
            this.fnl_requestPictureInPicture(v_andruavUnit, this.props.obj.v_track);

        }
    }


    fnl_isVideoFullScreen() {
        const c_ele = this.drawingContainerRef.current;
        if (!c_ele) return false;
        
        return (
            document.fullscreenElement === c_ele ||
            document.webkitFullscreenElement === c_ele ||
            document.mozFullScreenElement === c_ele ||
            document.msFullscreenElement === c_ele
        );
    }

    fnl_requestVideoFullScreen() {
        const c_ele = this.drawingContainerRef.current;
        if (!c_ele) return;
        
        if (this.fnl_isVideoFullScreen()) {
            if (document.exitFullscreen) {
                document.exitFullscreen();
            }
            else if (document.mozCancelFullScreen) {
                document.mozCancelFullScreen();
            }
            else if (document.webkitCancelFullScreen) {
                document.webkitCancelFullScreen();
            }
            else if (document.msExitFullscreen) {
                document.msExitFullscreen();
            }
        }
        else {
            if (c_ele.requestFullscreen) {
                c_ele.requestFullscreen();
            }
            else if (c_ele.mozRequestFullScreen) {
                c_ele.mozRequestFullScreen();
            }
            else if (c_ele.webkitRequestFullScreen) {
                c_ele.webkitRequestFullScreen();
            }
            else if (c_ele.msRequestFullscreen) {
                c_ele.msRequestFullscreen();
            }
        }
    }

    fnl_toggleVideoFitMode() {
        this.m_videoFitModeIndex = (this.m_videoFitModeIndex + 1) % this.m_videoFitModes.length;
        js_common.fn_console_log("Video fit mode: " + this.m_videoFitModeLabels[this.m_videoFitModeIndex]);
        if (this.m_flag_mounted === false) return;
        this.setState({ 'm_update': this.state.m_update + 1 });
    }

    fnl_toggleGimbalControl() {
        this.m_gimbalModeIndex = (this.m_gimbalModeIndex + 1) % this.m_gimbalModeIcons.length;
        this.setState({ m_gimbal_enabled: this.m_gimbalModeIndex === 1 });
        js_common.fn_console_log("Gimbal control: " + this.m_gimbalModeLabels[this.m_gimbalModeIndex]);
        if (this.m_flag_mounted === false) return;
        this.setState({ 'm_update': this.state.m_update + 1 });
    }

    fnl_zoomInOut(e, p_zoomIn, p_obj) {
        js_common.fn_console_log("p_cameraIndex: " + JSON.stringify(p_obj));
        js_session.fn_getAndruavFacade().API_CONST_RemoteCommand_zoomCamera(p_obj.v_unit, p_obj.v_track, p_zoomIn, null, 0.1);
    }

    fnl_flashOnOff (e, p_obj)
    {
        let v_flashValue = js_andruavMessages.CONST_FLASH_ON
        if (this.state.m_flash === js_andruavMessages.CONST_FLASH_ON)
        {
            v_flashValue = js_andruavMessages.CONST_FLASH_OFF;
        }
        js_common.fn_console_log ("fnl_flashOnOff p_cameraIndex: " + JSON.stringify(p_obj) + "  " + v_flashValue);
        js_session.fn_getAndruavFacade().API_TurnMobileFlash (p_obj.v_unit, v_flashValue, p_obj.v_track);

        this.setState({ m_flash: v_flashValue });
    }

    fnl_trackOnOff (e,obj)
    {
        console.log(obj);
    }

    fnl_showLaserControl() {
        const andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (andruavUnit == null) {
            return;
        }
        
        // Dispatch event to show gimbal control dialog
        js_dialogs.fn_showViewLinkGimbal({
            m_unit: andruavUnit
        });
    }

    fnl_rotate() {
        let v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (v_andruavUnit === null || v_andruavUnit === undefined) return;
        this.m_rotation = (this.m_rotation + 1) % 4;
        js_session.fn_getAndruavFacade().API_CONST_RemoteCommand_rotateVideo(v_andruavUnit, this.m_rotations[this.m_rotation], this.props.obj.v_track);
    }

    fnl_mirror_local() {
        if (this.m_mirrored === true) {
            this.m_mirrored = false;
            this.m_transform_mirrored = "scaleX(1)";
        }
        else {
            this.m_mirrored = true;
            this.m_transform_mirrored = "scaleX(-1)";
        }

        if (this.m_flag_mounted === false)return ;
        this.setState({'m_update': this.state.m_update +1});
    }

    fnl_rotate_local() {


        this.m_rotation = (this.m_rotation + 1) % 4;
        if (this.videoRef && this.videoRef.current) {
            this.videoRef.current.style.transform = this.m_local_rotations[this.m_rotation] + " " + this.m_transform_mirrored;
        }

        this.setState({'m_update': this.state.m_update +1});
    }

    fnl_div_mouseDown(e) {
        const c_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (c_andruavUnit == null) {
            return;
        }
        if (!c_andruavUnit.m_tracker.m_enable_gui_tracker) {
            js_common.fn_console_log("GUI Tracker disabled");
            return;
        }
        if (e.button !== 0) return;

        const containerRect = this.drawingContainerRef.current.getBoundingClientRect();
        this.startX = e.clientX - containerRect.left; // Store in instance variable
        this.startY = e.clientY - containerRect.top; // Store in instance variable
        this.startClientX = e.clientX;
        this.startClientY = e.clientY;
        this.isDrawing = true; // Store in instance variable

        // Initialize currentDrawingRect
        this.currentDrawingRect = {
            left: this.startX,
            top: this.startY,
            width: 0,
            height: 0
        };

        // Initialize visual selection box
        if (this.selectionBoxRef && this.selectionBoxRef.current) {
            const s = this.selectionBoxRef.current.style;
            s.left = this.startX + 'px';
            s.top = this.startY + 'px';
            s.width = '0px';
            s.height = '0px';
            s.display = 'block';
        }
    }

    fnl_div_mouseMove(e) {
        if (!this.isDrawing) return;

        const containerRect = this.drawingContainerRef.current.getBoundingClientRect();
        const currentX = e.clientX - containerRect.left;
        const currentY = e.clientY - containerRect.top;

        const width = Math.abs(currentX - this.startX);
        const height = Math.abs(currentY - this.startY);
        const left = Math.min(this.startX, currentX);
        const top = Math.min(this.startY, currentY);

        // Update visual selection box
        if (this.selectionBoxRef && this.selectionBoxRef.current) {
            const s = this.selectionBoxRef.current.style;
            s.left = left + 'px';
            s.top = top + 'px';
            s.width = width + 'px';
            s.height = height + 'px';
        }
    }
    
    fnl_div_mouseUp(e) {
        if (!this.isDrawing) return; // Use instance variable

        this.isDrawing = false; // Reset instance variable
        
        // Hide visual selection box
        if (this.selectionBoxRef && this.selectionBoxRef.current) {
            this.selectionBoxRef.current.style.display = 'none';
        }
        
        const containerRect = this.drawingContainerRef.current.getBoundingClientRect();
        const currentX = e.clientX - containerRect.left;
        const currentY = e.clientY - containerRect.top;

        const newLeft = Math.min(this.startX, currentX);
        const newTop = Math.min(this.startY, currentY);
        const newWidth = Math.abs(currentX - this.startX);
        const newHeight = Math.abs(currentY - this.startY);

        // Update currentDrawingRect for the final position (it's what will be rendered)
        this.currentDrawingRect = {
            left: newLeft,
            top: newTop,
            width: newWidth,
            height: newHeight
        };
        

        // Compute normalized rect within the video content area using client coordinates
        const p1 = this.fn_normalizeClientPointToVideo(this.startClientX, this.startClientY);
        const p2 = this.fn_normalizeClientPointToVideo(e.clientX, e.clientY);

        if (p1 == null || p2 == null) {
            // Drag did not occur fully within video content; ignore
            return;
        }

        const x1 = Math.min(p1.x, p2.x);
        const y1 = Math.min(p1.y, p2.y);
        const w = Math.abs(p2.x - p1.x);
        const h = Math.abs(p2.y - p1.y);

        if ((w < 0.01) || (h < 0.01)) return ;
        
        const c_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (c_andruavUnit == null) {
            return;
        }

        js_session.fn_getAndruavFacade().API_SendTrackCRegion(
            c_andruavUnit,
            parseFloat(x1.toFixed(3)),
            parseFloat(y1.toFixed(3)),
            parseFloat(w.toFixed(3)),
            parseFloat(h.toFixed(3))
        );
        
    }
    
    fnl_div_clicked(e) {
        if (CONST_EXPERIMENTAL_FEATURES_ENABLED === false) {
            // used to test behavior after removing code and as double check
            return;
        }

        js_common.fn_console_log("x:" + e.nativeEvent.offsetX + "y:" + e.nativeEvent.offsetY);
        const c_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);
        if (c_andruavUnit == null) {
            return;
        }

        // send new points
        const p = this.fn_normalizeClientPointToVideo(e.clientX, e.clientY);
        if (p == null) return;
        js_session.fn_getAndruavFacade().API_SendTrackPoint(
            c_andruavUnit,
            parseFloat(p.x.toFixed(3)),
            parseFloat(p.y.toFixed(3)),
            parseFloat("0.05")
        );
    }

    render() {
        const andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.props.obj.v_unit);

        // EventBridge siblings must stay mounted even while the unit is
        // temporarily missing from the unit list: the video/flash/zoom/redraw
        // events are what bring the screen back to life when the unit
        // returns. They render null, so they don't affect layout.
        const eventBridges = (
            <>
                <EventBridge eventName={js_event.EE_videoStreamRedraw} onEvent={(p_obj) => this.fn_videoRedraw(p_obj)} />
                <EventBridge eventName={js_event.EE_cameraFlashChanged} onEvent={(p_obj) => this.fn_flashChanged(p_obj)} />
                <EventBridge eventName={js_event.EE_cameraZoomChanged} onEvent={(p_obj) => this.fn_zoomChanged(p_obj)} />
                <EventBridge eventName={js_event.EE_videoStreamStarted} onEvent={(p_obj) => this.fn_videoStreamChanged(p_obj)} />
                <EventBridge eventName={js_event.EE_videoStreamStopped} onEvent={(p_obj) => this.fn_videoStreamChanged(p_obj)} />
            </>
        );

        if (andruavUnit === null || andruavUnit === undefined) {
            return eventBridges;
        }
        const isCompact = this.props.p_compact === true;
        const talk = andruavUnit.m_Video.m_videoactiveTracks[this.props.obj.v_track];
        const divID = "cam_" + andruavUnit.getPartyID() + this.props.obj.v_track;  //party ids can start with numbers you need to adda prefix
        
        // Check if this tab is currently active by looking at the DOM element
        let activeClass = this.props.first;
        const existingElement = document.getElementById(divID);
        if (existingElement && existingElement.classList.contains('active')) {
            activeClass = "active show";
        }
        
        if (talk === null || talk === undefined || talk.VideoStreaming === js_andruavUnit.CONST_VIDEOSTREAMING_OFF) {
            return (
                <div id={divID} className={"css_videoScreen tab-pane fade in " + activeClass}>
                    {eventBridges}
                    <h4 key="h" className='bg-danger txt-theme-aware rounded_6px'>{andruavUnit.m_unitName}</h4>
                    <div key="d" >NO VIDEO</div>
                </div>
            );
        }

        let css_switchCam;
        let css_switchCam_title;
        if (andruavUnit.m_Video.supportCameraSwitch(this.props.obj.v_index)) {
            css_switchCam = "cursor_hand css_camera_switch";
            css_switchCam_title = "Switch between Front & Back Cameras";
        }
        else {
            css_switchCam = 'hidden';
            css_switchCam_title = '';
        }

        let css_zoomCam = '';
        let css_flashCam = '';
        let css_flashCam_title = '';
        if (andruavUnit.m_Video.supportZoom(this.props.obj.v_index)) {
            css_zoomCam = ' text-success ';
        }
        else {
            css_zoomCam = ' hidden ';
        }


        if (andruavUnit.m_Video.supportFlashing(this.props.obj.v_index)) {
            if (this.state.m_flash === js_andruavMessages.CONST_FLASH_ON) {
                css_flashCam = "cursor_hand css_camera_flash_on";
                css_flashCam_title = "Flash On";
            }
            else if (this.state.m_flash === js_andruavMessages.CONST_FLASH_OFF) {
                css_flashCam = "cursor_hand css_camera_flash_off";
                css_flashCam_title = "Flash Off";
            }
            else {
                // state was initialized disabled and this is the first tie to setup it.
                css_flashCam = "cursor_hand css_camera_flash_off";
                css_flashCam_title = "Flash Off";
            }
            this.m_flash_enabled = true;
        }
        else {
            css_flashCam = " hidden ";
            this.m_flash_enabled = false;
        }




        let btn_videorecordClass;

        if (talk.videoRecording !== true) {
            btn_videorecordClass = "cursor_hand  css_recvideo_ready";
        }
        else {
            btn_videorecordClass = "cursor_hand  css_recvideo_active";
        }

        let btn_video_fullscreen, btn_video_fullscreen_txt;

        if (this.fnl_isVideoFullScreen()) {
            btn_video_fullscreen = "cursor_hand css_video_fullscreen_active";
            btn_video_fullscreen_txt = "Exit Video Full Screen";
        }
        else {
            btn_video_fullscreen = "cursor_hand css_video_fullscreen";
            btn_video_fullscreen_txt = "Video Full Screen";
        }


        const video_style = {
            transform: this.m_local_rotations[this.m_rotation] + " " + this.m_transform_mirrored
        };


        const key = this.key;
        let v_btn_items = [];

        // Compact mode: essential controls (close, switch cam, snapshot, zoom, mirror, rotate, flash).
        // Zoom/flash self-hide per camera via css_zoomCam/css_flashCam when the track doesn't support them.
        // Full mode adds: FPS, goto, PIP, fullscreen, record, tracker, fit mode, opacity, GPIO, viewlink.
        if (!isCompact) {
            v_btn_items.push(
                <div key={key + "fps"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <ClssCtrlVideoFPS p_unit={andruavUnit} track_id={this.props.obj.v_track}/>
                </div>
            );
        }

        v_btn_items.push(
            <div key={key + "1"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <img
                    id="btnclose"
                    className="cursor_hand css_video_close"
                    alt="Close Camera"
                    title="Close Camera"
                    onClick={(e) => this.fnl_stopVideo(e)}
                />
            </div>
        );

        if (!isCompact) {
            v_btn_items.push(
                <div key={key + "2"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <img
                        id="btnGoto"
                        className="cursor_hand css_goto_drone"
                        alt="Goto Agent"
                        title="Goto Agent"
                        onClick={(e) => this.fn_gotoUnit_byPartyID(e)}
                    />
                </div>,
                <div key={key + "4"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <img
                        id="btnPIP"
                        className="cursor_hand css_video_pip"
                        alt="PIP"
                        title="Picture in Picture"
                        onClick={(e) => this.fnl_requestPIP(e)}
                    />
                </div>,
                <div key={key + "5"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <img
                        id="btn_video_fullscreen"
                        className={btn_video_fullscreen}
                        alt={btn_video_fullscreen_txt}
                        title={btn_video_fullscreen_txt}
                        onClick={(e) => this.fnl_requestVideoFullScreen(e)}
                    />
                </div>
            );
        }

        v_btn_items.push(
            <div key={key + "6"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <img
                    id="btnSwitchCam"
                    className={css_switchCam + " cursor_hand"}
                    alt={css_switchCam_title}
                    title={css_switchCam_title}
                    onClick={(e) => this.fnl_switchcam(e, this.props.obj)}
                />
            </div>
        );

        if (!isCompact) {
            v_btn_items.push(
                <div key={key + "7"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <img
                        id="btn_videorecord"
                        className={btn_videorecordClass + " cursor_hand"}
                        alt="Record Web"
                        title="Record Web"
                        onClick={(e) => this.fnl_recordVideo(e)}
                    />
                </div>
            );
        }

        v_btn_items.push(
            <div key={key + "8"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <img
                    id="btn_takeimage"
                    className="cursor_hand css_camera_ready"
                    alt="Take Snapshot"
                    title="Take Snapshot"
                    onClick={(e) => this.fnl_takeLocalImage(e)}
                />
            </div>
        );

        v_btn_items.push(
            <div key={key + "9"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <i id="btn_zoom_in" className={css_zoomCam + " bi-zoom-in cursor_hand css_large_icon "} title="Zoom In" onClick={(e) => this.fnl_zoomInOut(e, true, this.props.obj)}></i>
            </div>,
            <div key={key + "10"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <i id="btn_zoom_out" className={css_zoomCam + " bi-zoom-out cursor_hand css_large_icon "} title="Zoom Out" onClick={(e) => this.fnl_zoomInOut(e, false, this.props.obj)}></i>
            </div>
        );

        v_btn_items.push(
            <div key={key + "11"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <img
                    id="btn_mirrorX"
                    className="css_camera_mirrorX cursor_hand"
                    alt="Mirror"
                    title="Mirror"
                    onClick={(e) => this.fnl_mirror_local(e)}
                />
            </div>,
            <div key={key + "12"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <img
                    id="btn_rotate"
                    className="css_camera_rotate cursor_hand"
                    alt="Rotate"
                    title="Rotate"
                    onClick={(e) => this.fnl_rotate_local(e)}
                />
            </div>,
            <div key={key + "13"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <img
                    id="btn_flash"
                    className={css_flashCam + " cursor_hand"}
                    alt="Flash (Tourch)"
                    title={css_flashCam_title}
                    onClick={(e) => this.fnl_flashOnOff(e, this.props.obj)}
                />
            </div>
        );

        v_btn_items.push(
            <div key={key + "5c"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <i
                    id="btn_video_fit_mode"
                    className={"cursor_hand " + this.m_videoFitModeIcons[this.m_videoFitModeIndex]}
                    alt={this.m_videoFitModeLabels[this.m_videoFitModeIndex]}
                    title={this.m_videoFitModeLabels[this.m_videoFitModeIndex]}
                    onClick={(e) => this.fnl_toggleVideoFitMode(e)}
                ></i>
            </div>
        );

        v_btn_items.push(
            <div key={key + "5d"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                <ClssCtrlOpacityControl id="btn_opacity_ctrl" />
            </div>
        );

        if (!isCompact) {
            v_btn_items.push(
                <div key={key + "trkcam"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <ClssCtrlTrackedCamera p_unit={andruavUnit} p_track={andruavUnit.m_Video.m_videoTracks[this.props.obj.v_index]} />
                </div>,
                <div key={key + "captureq"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <ClssCtrlCaptureQuality p_unit={andruavUnit}
                        p_open={this.state.m_open_video_dialog === 'capture'}
                        p_anchor={this.state.m_dialog_anchor}
                        fn_toggle_dialog={(name, e) => this.fnl_toggleVideoDialog(name, e)} />
                </div>,
                <div key={key + "irfusion"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <ClssCtrlIrFusion p_unit={andruavUnit} p_track={andruavUnit.m_Video.m_videoTracks[this.props.obj.v_index]}
                        p_open={this.state.m_open_video_dialog === 'fusion'}
                        p_anchor={this.state.m_dialog_anchor}
                        fn_toggle_dialog={(name, e) => this.fnl_toggleVideoDialog(name, e)} />
                </div>,
                <div key={key + "14"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <ClssCtrlObjectTracker p_unit={andruavUnit} title='object tracker' />
                </div>,
                <div key={key + "ailist"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <ClssCtrlObjectTrackerAIList className='' p_unit={andruavUnit} title='object AI tracker' displayMode='video_bar' />
                </div>,
                <div key={key + "15"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <ClssCtrlGpioFlash p_unit={andruavUnit} title='flash light' />
                </div>,
                <div key={key + "vl"} className="d-flex justify-content-center align-items-center padding_zero m-0 ms-1">
                    <ClssCtrlViewlinkControl p_unit={andruavUnit} />
                </div>
            );
        }

        let v_btns = [
            <div key={key + "btn"} id="css_video_ctrl_panel" className="d-flex flex-row css_padding_zero">
                {v_btn_items}
            </div>
        ];



        const isVideoFullScreen = this.fnl_isVideoFullScreen();

        return (
            <div id={divID} className={"css_videoScreen tab-pane fade " + activeClass}>
                {eventBridges}
                <h4 key="h" className="bg-primary txt-theme-aware rounded_6px">
                    {andruavUnit.m_unitName + ' track: ' + andruavUnit.m_Video.m_videoTracks[this.props.obj.v_index].ln}
                </h4>
                {!isVideoFullScreen && v_btns}
                {!isCompact && (
                <div key="d2" className="row">
                    <div id="gimbaldiv" className="col-4">
                        <div>
                            <button key="btnpitchp" id="btnpitchp" type="button" className="btn btn-primary btn-sm">
                                P +
                            </button>
                            <button key="btnrollp" id="btnrollp" type="button" className="btn btn-primary btn-sm">
                                R +
                            </button>
                            <button key="btnyawp" id="btnyawp" type="button" className="btn btn-primary btn-sm">
                                Y +
                            </button>
                        </div>
                        <div>
                            <button key="btnpitchm" id="btnpitchm" type="button" className="btn btn-primary btn-sm">
                                P -
                            </button>
                            <button key="btnrollm" id="btnrollm" type="button" className="btn btn-primary btn-sm">
                                R -
                            </button>
                            <button key="btnyawm" id="btnyawm" type="button" className="btn btn-primary btn-sm">
                                Y -
                            </button>
                        </div>
                    </div>
                </div>
                )}
                <div
                    key={"tv" + talk.targetVideoTrack}
            id={'css_tvideo-div' + talk.targetVideoTrack}
            className={"css_videoContainer" + (isVideoFullScreen ? " is_fullscreen" : "")}
            ref={this.drawingContainerRef}
            onMouseDown={(e) => this.fnl_div_mouseDown(e)}
            onMouseUp={(e) => this.fnl_div_mouseUp(e)}
            onMouseMove={(e) => this.fnl_div_mouseMove(e)}
        >
            {isVideoFullScreen && (
                <div className="css_fullscreen_toolbar show_toolbar">
                    {v_btns}
                </div>
            )}
            <video
                autoPlay
                muted={isCompact}
                playsInline={isCompact}
                className={"videoObject " + this.m_videoFitModes[this.m_videoFitModeIndex]}
                id={"videoObject" + talk.targetVideoTrack}
                style={video_style}
                data-number={talk.number}
                ref={this.videoRef}
            ></video>
            <div
                ref={this.selectionBoxRef}
                style={{
                    position: 'absolute',
                    border: '2px dashed #cee40bff',
                    backgroundColor: 'rgba(219, 55, 14, 0.2)',
                    zIndex: 1001,
                    display: 'none',
                    pointerEvents: 'none'
                }}
            />
            {!isCompact && (
            <ClssCVideoTrackerLayer
                id={"canvasoObject" + talk.targetVideoTrack}
                p_videoRef={this.videoRef}
                p_obj={this.props.obj}
                zIndex={210}
                pointerEvents='none'
            />
            )}
            <ClssCVideoHUDOverlay
                p_unit={andruavUnit}
                p_videoRef={this.videoRef}
                p_containerRef={this.drawingContainerRef}
            />
            {!isCompact && (
            <ClssCtrlDroneAltitudeCtrl
                p_unit={andruavUnit}
                isHUD={true}
                x="10px"
                y="420px"
                originX="right"
                originY="bottom"
                width="150px"
                height="30px"
                style={{zIndex: 1000}}
            />
            )}
            {!isCompact && (
            <ClssCtrlDEPilot
                v_andruavUnit={andruavUnit}
                id="video_depilot"
                isHUD={true}
                x="10px"
                y="455px"
                originX="right"
                originY="bottom"
                width="150px"
                height="30px"
                style={{zIndex: 1000}}
            />
            )}
            {!isCompact && (
            <ClssCtrlDroneSpeedCtrl
                p_unit={andruavUnit}
                isHUD={true}
                x="10px"
                y="385px"
                originX="right"
                originY="bottom"
                width="150px"
                height="30px"
                style={{zIndex: 1000}}
            />
            )}
            {!isCompact && (
            <ClssCtrlDroneFlightModeCtrl
                p_unit={andruavUnit}
                isHUD={true}
                x="10px"
                y="350px"
                originX="right"
                originY="bottom"
                width="150px"
                height="30px"
                style={{zIndex: 1000}}
            />
            )}
            {!isCompact && (
            <ClssCtrlDistanceToMeControl
                p_unit={andruavUnit}
                isHUD={true}
                x="10px"
                y="315px"
                originX="right"
                originY="bottom"
                width="150px"
                height="30px"
                style={{zIndex: 1000}}
            />
            )}
        </div>
    </div>
);
    }
}

