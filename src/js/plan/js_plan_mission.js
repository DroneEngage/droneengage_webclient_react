/***************************************************
    30 Jul 2016
    30 Aug 2024
*****************************************************/
import * as js_helpers from "../helpers/js_helpers.js";
import * as js_session from '../state/session.js';
import { EVENTS as js_event } from '../events/js_eventList.js'
import { js_eventEmitter } from "../events/js_eventEmitter.js";
import { js_leafletmap } from "../maps/js_leafletmap.js";

import * as js_andruavMessages from "../protocol/messages/js_andruavMessages.js";
import { js_andruavAuth } from "../protocol/auth/js_andruav_auth.js";
import { ClssAndruavFencePlan } from "./js_plan_fence.js";
import { fn_encodeDEMissionV1, fn_decodeDEMissionV1 } from "./js_plan_de_v1_codec.js";
import { fn_planHash } from "./js_plan_hash.js";
import { mavlink20 } from "../js_mavlink_v2.js";

/**
 * Represents a single unit plan.
 * This plan does not include fence plan.
 */
export class ClssAndruavMissionPlan {
  constructor(p_id, p_initColor) {
    if (p_id === null || p_id === undefined) throw new Error("Error Bad ID");
    this.m_id = p_id;

    // MAIN list to all markers and attached mission items.
    this.m_all_mission_items_shaps = [];

    this.m_pathColor = p_initColor;

    this.v_highLight = false;
    this.m_hidden = false;

    this.m_missionCounter = 1;
    this.m_active_mission_item_id = 0; // this is mission index

    // optional operator-chosen event scope exported as de_mission.event_scope
    this.m_eventScope = undefined;

    // de.operation/2: every plan (tab) is one role of the operation - the
    // missions one drone flies, in parallel with the other roles' drones
    this.m_role = 'solo';
    // mission of that role the map was last synced with ('' = none) and the
    // map export at that time (a different export = edited since)
    this.m_opMission = '';
    this.m_opMissionSig = null;

    // SU-05 — the unit this tab is bound to (its header's Drone dropdown;
    // null/0 = none) and the operator's vehicle-class pick from the class
    // modal (undefined = auto from the unit's reported type). The map nav
    // tools and the operation panel's binding read these.
    this.m_selectedUnit = null;
    this.m_vehicleClass = undefined;
  }

  fn_highlight(v_high) {
    this.v_highLight = v_high;
    this.fn_updatePath(true);
  }

  fn_togglePath() {
    this.m_hidden ? this.fn_showMarkers() : this.fn_hideMarkers();
  }

  fn_showMarkers() {
    if (this.m_all_mission_items_shaps.length === 0) return;

    this.m_all_mission_items_shaps.forEach(p_m => {
      js_leafletmap.fn_showItem(p_m);
      if (p_m.m_next !== null && p_m.m_next !== undefined) {
        js_leafletmap.fn_showItem(p_m.m_next);
      }
    });

    this.m_hidden = false;
  }

  fn_hideMarkers() {
    if (this.m_all_mission_items_shaps.length === 0) return;

    this.m_all_mission_items_shaps.forEach(p_m => {
      js_leafletmap.fn_hideItem(p_m);
      if (p_m.m_next !== null && p_m.m_next !== undefined) {
        js_leafletmap.fn_hideItem(p_m.m_next);
      }
    });

    this.m_hidden = true;
  }

  fn_disconnectMissionItem(marker) {
    if (marker.m_next !== null && marker.m_next !== undefined) {
      js_leafletmap.fn_hideItem(marker.m_next);
    }
    marker.m_next = undefined;
    marker.distance = undefined;
  }

  fn_drawStyle(v_color) {
    if (v_color == null) return;
    this.m_pathColor = v_color;
  }

  getRelatedColor(rgbColor, permutation) {
    if (!rgbColor || rgbColor.length !== 7 || rgbColor[0] !== '#' || !permutation || permutation.length !== 3) return null;

    const [r, g, b] = [rgbColor.slice(1, 3), rgbColor.slice(3, 5), rgbColor.slice(5, 7)].map(hex => parseInt(hex, 16));
    const order = { R: r, G: g, B: b };
    const newColor = `#${permutation.toUpperCase().split('').map(p => order[p].toString(16).padStart(2, '0')).join('')}`;
    return newColor;
  }

  /**
   * Draws path between markers
   * @param {*} v_enforceRedraw
   * @returns
   */
  fn_updatePath(v_enforceRedraw) {
    if (this.m_hidden) return;

    const len = this.m_all_mission_items_shaps.length;
    if (len === 0) return;

    for (let i = 0; i < len; ++i) {
      const marker = this.m_all_mission_items_shaps[i];
      if (v_enforceRedraw === true) {
        this.fn_disconnectMissionItem(marker);
      }
      js_leafletmap.fn_changeBootStrapIconColor(marker, this.getRelatedColor(this.m_pathColor, 'bgr'));
      if (i < len - 1 && marker.m_next == null) {
        const arrowCoordinates = {
          from_pos: marker.getLatLng(),
          to_pos: this.m_all_mission_items_shaps[i + 1].getLatLng(),
        };

        const distance = js_helpers.fn_calcDistance(
          arrowCoordinates.from_pos.lat,
          arrowCoordinates.from_pos.lng,
          arrowCoordinates.to_pos.lat,
          arrowCoordinates.to_pos.lng
        );

        marker.distance = distance;
        marker.m_next = js_leafletmap.fn_DrawPath(
          arrowCoordinates.from_pos.lat,
          arrowCoordinates.from_pos.lng,
          arrowCoordinates.to_pos.lat,
          arrowCoordinates.to_pos.lng,
          {
            color: this.m_pathColor,
            opacity: 0.8,
            weight: 4,
          }
        );
      }
    }

    if (this.m_active_mission_item_id >= 0 && this.m_active_mission_item_id < len) {
      js_leafletmap.fn_changeBootStrapIconColor(this.m_all_mission_items_shaps[this.m_active_mission_item_id], '#ffffff');
    }


  }

  fn_activateMissionItem(active_mission_item_id, direction) {
    if (!this.m_all_mission_items_shaps || this.m_all_mission_items_shaps.length === 0) {
      return null;
    }

    const missionCount = this.m_all_mission_items_shaps.length;
    const currentIndex = this.m_all_mission_items_shaps.findIndex(marker => marker.id === active_mission_item_id);
    if (currentIndex === -1) {
      return null;
    }

    let nextMissionOrder;

    if (direction === 'next') {
      nextMissionOrder = (currentIndex + 1) % missionCount;
    } else if (direction === 'prev') {
      nextMissionOrder = (currentIndex - 1 + missionCount) % missionCount;
    } else {
      nextMissionOrder = currentIndex; // same object ... make if active
    }

    // activate item
    this.m_active_mission_item_id = nextMissionOrder;

    return this.m_all_mission_items_shaps[nextMissionOrder];
  }

  /*
    measure distance between all markers.
  */
  fn_getMissionDistance() {
    if (!this.m_all_mission_items_shaps || this.m_all_mission_items_shaps.length === 0) {
      return 0;
    }

    return this.m_all_mission_items_shaps.reduce((totalDistance, marker) => {
      return totalDistance + (typeof marker.distance === 'number' ? marker.distance : 0);
    }, 0);
  }

  fn_addMarker(p_marker) {
    p_marker.m_main_de_mission = this;
    p_marker.id = this.m_missionCounter;
    p_marker.order = 99;
    p_marker.m_missionItem = {
      alt: 30,
      m_missionType: js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP,
      m_frameType: mavlink20.MAV_FRAME_GLOBAL_RELATIVE_ALT,
      m_speedRequired: false,
      speed: 5, // m/s
      m_yawRequired: false,
      yaw: 0,
      modules: {},
    };

    this.m_missionCounter += 1;
    this.m_all_mission_items_shaps.push(p_marker);
    // activate item (0-based index of the marker just added)
    this.m_active_mission_item_id = this.m_all_mission_items_shaps.length - 1;
    this.fn_orderItems();
    this.fn_updatePath();

    js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, {
      mission: this,
    });
  }

  fn_loadMarker(p_marker, p_mission_item) {
    p_marker.m_main_de_mission = this;
    p_marker.id = this.m_missionCounter;
    p_marker.order = 99;
    p_marker.m_missionItem = p_mission_item;

    this.m_missionCounter += 1;
    this.m_all_mission_items_shaps.push(p_marker);
    this.fn_orderItems();
    this.fn_updatePath();

    js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, {
      mission: this,
    });
  }

  /**
   * Insert many markers in one go (e.g. a generated survey pattern) so the
   * path is redrawn and listeners are notified once, not per marker.
   * @param {number} p_index position in the mission; out of range = append
   * @param {Array<{marker, item}>} p_entries leaflet marker + its m_missionItem
   */
  fn_insertMarkers(p_index, p_entries) {
    if (!p_entries || p_entries.length === 0) return;
    const c_len = this.m_all_mission_items_shaps.length;
    const c_index = (p_index >= 0 && p_index <= c_len) ? p_index : c_len;

    const c_markers = p_entries.map(({ marker, item }) => {
      marker.m_main_de_mission = this;
      marker.id = this.m_missionCounter;
      marker.m_missionItem = item;
      this.m_missionCounter += 1;
      return marker;
    });

    this.m_all_mission_items_shaps.splice(c_index, 0, ...c_markers);
    this.fn_renumberItems();
    this.m_active_mission_item_id = c_index + c_markers.length - 1;
    this.fn_updatePath(true);

    js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, {
      mission: this,
    });
  }

  /**
   * Append items read back from the FC (js_plan_fc_import) as editable markers.
   * @param {Array<{lat, lng, alt, missionType, frameType}>} p_items
   */
  fn_loadFCItems(p_items) {
    const c_entries = (p_items || []).map((item) => ({
      marker: js_leafletmap.fn_addMarkerManually([item.lat, item.lng], js_leafletmap),
      item: {
        alt: item.alt,
        m_missionType: item.missionType,
        m_frameType: item.frameType,
        m_speedRequired: false,
        speed: 5,
        m_yawRequired: false,
        yaw: 0,
        modules: {},
      },
    }));
    this.fn_insertMarkers(-1, c_entries);
    c_entries.forEach(({ marker, item }) => {
      const icon_img = js_andruavMessages.fn_getWaypointIconClass(item.m_missionType);
      marker.m_shape_icon = icon_img;
      js_leafletmap.fn_createBootStrapIcon(marker, icon_img, this.m_pathColor, [32, 32]);
    });
    // icons were replaced after the path coloured them
    this.fn_updatePath(true);
  }

  /**
   * Remove many markers in one go. Markers not in this mission are ignored.
   * @returns {number} index of the first removed marker, -1 if none removed
   */
  fn_deleteMarkers(p_markers) {
    const c_remove = new Set(p_markers || []);
    let v_first = -1;
    const v_keep = [];
    this.m_all_mission_items_shaps.forEach((marker, i) => {
      if (!c_remove.has(marker)) {
        v_keep.push(marker);
        return;
      }
      if (v_first === -1) v_first = i;
      this.fn_disconnectMissionItem(marker);
      marker.m_main_de_mission = null;
      js_leafletmap.fn_hideItem(marker);
    });
    if (v_first === -1) return -1;

    this.m_all_mission_items_shaps = v_keep;
    this.fn_renumberItems();
    this.m_active_mission_item_id = Math.min(v_first, v_keep.length - 1);
    this.fn_updatePath(true);

    js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, {
      mission: this,
    });
    return v_first;
  }

  /**
   * Set order = array position (1-based) for every item. Cheaper than
   * fn_orderItems when the array itself is already in mission order.
   */
  fn_renumberItems() {
    this.m_all_mission_items_shaps.forEach((marker, i) => {
      marker.order = i + 1;
      if (marker.EVT_onShapeUpdated !== null && marker.EVT_onShapeUpdated !== undefined) {
        marker.EVT_onShapeUpdated(marker);
      }
    });
  }

  /**
   *	removes a single marker.
   */
  fn_deleteMe(marker_id) {
    const indexToDelete = this.m_all_mission_items_shaps.findIndex(marker => marker.id === marker_id);
    if (indexToDelete === -1) return; // Marker not found

    // Delete the marker
    const markerToDelete = this.m_all_mission_items_shaps.splice(indexToDelete, 1)[0];
    js_leafletmap.fn_hideItem(markerToDelete);

    // Handle next marker
    if (markerToDelete.m_next !== null && markerToDelete.m_next !== undefined) {
      js_leafletmap.fn_hideItem(markerToDelete.m_next);
      markerToDelete.m_next = undefined;
      markerToDelete.distance = undefined;
    }

    // Update mission — the item that took the deleted one's place becomes
    // active, so the item card can move on to it instead of going stale.
    markerToDelete.m_main_de_mission = null;
    this.m_active_mission_item_id = Math.min(indexToDelete, this.m_all_mission_items_shaps.length - 1);
    this.fn_orderItems();
    this.fn_updatePath(true);

    js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, {
      mission: this,
    });
  }

  /**
   *	removes all markers of a single mission.
   **/
  fn_deleteAll() {
    this.m_all_mission_items_shaps.forEach(marker => {
      marker.m_main_de_mission = null;
      if (marker.m_next !== null && marker.m_next !== undefined) {
        js_leafletmap.fn_hideItem(marker.m_next);
      }
      js_leafletmap.fn_hideItem(marker);
    });

    this.m_all_mission_items_shaps = [];
    this.m_active_mission_item_id = 0;
    // the next plan drawn or loaded here must not inherit the old scope
    this.m_eventScope = undefined;

    js_eventEmitter.fn_dispatch(js_event.EE_mapMissionUpdate, {
      mission: this,
    });
  }

  /**
   * Order items from 1 to mission items length
   *	Order attributes holds the real order ofmarker in the array and we need to keep them sync after any
   *	updates to mission.
   **/
  fn_orderItems() {
    const len = this.m_all_mission_items_shaps.length;
    for (let i = 1; i <= len; ++i) {
      let smallest_item = this.m_all_mission_items_shaps[0];
      for (let j = 0; j < len; ++j) {
        if (
          (this.m_all_mission_items_shaps[j].order < smallest_item.order &&
            this.m_all_mission_items_shaps[j].order >= i) ||
          smallest_item.order < i
        ) {
          smallest_item = this.m_all_mission_items_shaps[j];
        }
      }

      smallest_item.order = i;
      if (
        smallest_item.EVT_onShapeUpdated !== null &&
        smallest_item.EVT_onShapeUpdated !== undefined
      ) {
        smallest_item.EVT_onShapeUpdated(smallest_item);
      }
    }
  }

  fn_exportToJSONAndruav(p_missionV110, p_andruavUnit) {
    const c_party = p_andruavUnit != null ? p_andruavUnit.getPartyID() : null;

    if (this.m_all_mission_items_shaps.length === 0) return;

    // Delete Old Shapes
    if (p_missionV110 !== null && p_missionV110 !== undefined) {
      if (
        js_session.fn_getAndruavWS() !== null &&
        js_session.fn_getAndruavWS() !== undefined &&
        js_session.fn_getAndruavWS().fn_isRegistered() === true
      ) {
        js_session.fn_getAndruavFacade().API_requestDeleteFenceByName(c_party, null); // deattach drones from all fences in the group
        js_session.fn_getAndruavFacade().API_disableWayPointTasks(
          js_andruavAuth.m_username,
          js_session.fn_getAndruavWS().m_groupName,
          c_party,
          "_drone_",
          1
        );
        js_session.fn_getAndruavFacade().API_saveWayPointTasks(
          js_andruavAuth.m_username,
          js_session.fn_getAndruavWS().m_groupName,
          c_party,
          "_drone_",
          1,
          p_missionV110
        );
      }
    }
  }

  fn_importAsDE_V1(p_andruavUnit, p_plan_text) {
    if (p_plan_text['fileType'] !== 'de_plan') return;

    const { items, warnings, eventScope } = fn_decodeDEMissionV1(p_plan_text['de_mission']);
    warnings.forEach(warning => console.warn('de_plan import: ' + warning));
    if (eventScope !== undefined) this.m_eventScope = eventScope;

    const len = items.length;
    for (let i = 0; i < len; ++i) {
      const item = items[i];

      const new_marker = js_leafletmap.fn_addMarkerManually([item.lat, item.lng], js_leafletmap);
      const p_mission_item = {
        alt: item.alt,
        m_missionType: item.missionType,
        m_frameType: item.frameType,
        m_speedRequired: item.speedRequired === true,
        speed: item.speed,
        m_yawRequired: item.yawRequired === true,
        yaw: item.yaw,
        eventWaitRequired: item.eventWaitRequired === true,
        eventWait: item.eventWait,
        eventFireRequired: item.eventFireRequired === true,
        eventFire: item.eventFire,
        modules: item.moduleCmds ? { imported: { cmd_msgs: item.moduleCmds } } : {},
      };
      if (item.moduleTrigger !== undefined) p_mission_item.moduleTrigger = item.moduleTrigger;

      this.fn_loadMarker(new_marker, p_mission_item);

      const icon_img = js_andruavMessages.fn_getWaypointIconClass(item.missionType);
      new_marker.m_shape_icon = icon_img;
      js_leafletmap.fn_createBootStrapIcon(new_marker, icon_img, this.m_pathColor, [32, 32]);
    }
  }

  /**
   * Export fences as json text in DE-format - similar to QGC
   * Note: fences are handles out of Ardupilot.
   */
  fn_exportFencesToDE_V1() {
    const v = new ClssAndruavFencePlan(1);
    return v.fn_generateAndruavFenceData(js_session.fn_getMapShapes());
  }

  /**
   * Exports mission as json text in DE-format - similar to QGC.
   * @param {*} andruavUnit : can be null
   * @returns
   */
  fn_exportToDE_V1(andruavUnit) {
    let output_plan = {
      fileType: "de_plan",
      unit: {
        partyID: 0,
        unitName: "General",
        vehichleType: "NA",
      },
      version: 1,

      de_geoFence: {},

      de_mission: {
        "mav_waypoints": [],
        "modules": [],
      },
    };

    if (andruavUnit != null) {
      output_plan["unit"]["partyID"] = andruavUnit.getPartyID();
      output_plan["unit"]["unitName"] = andruavUnit.m_unitName;
      output_plan["unit"]["vehichleType"] = andruavUnit.m_VehicleType;
      const home_point = andruavUnit.m_Geo_Tags.p_HomePoint;
      if (home_point.m_isValid === true) {
        output_plan["unit"]["home"] = {
          'lat': home_point.lat,
          'lng': home_point.lng,
          'alt': 0, //home_point.alt,
          'ft': mavlink20.MAV_FRAME_GLOBAL_RELATIVE_ALT,
        };
      }
    }

    output_plan["de_geoFence"] = this.fn_exportFencesToDE_V1();

    const len = this.m_all_mission_items_shaps.length;
    const items = [];
    for (let i = 0; i < len; ++i) {
      const marker = this.m_all_mission_items_shaps[i];
      const missionItem = marker.m_missionItem;

      let moduleCmds = null;
      if (missionItem.modules !== null && missionItem.modules !== undefined) {
        moduleCmds = [];
        for (let key in missionItem.modules) {
          const m = missionItem.modules[key];
          if (m == null) continue;
          if (m.cmd_msgs !== null && m.cmd_msgs !== undefined) {
            const cmd_msg = m.cmd_msgs;
            for (let key2 in cmd_msg) {
              const single_cmd = cmd_msg[key2];
              if (single_cmd === null || single_cmd === undefined) continue;
              moduleCmds.push(single_cmd);
            }
          }
        }
      }

      items.push({
        missionType: missionItem.m_missionType,
        lat: marker.getLatLng().lat,
        lng: marker.getLatLng().lng,
        alt: missionItem.alt,
        frameType: missionItem.m_frameType,
        speedRequired: missionItem.m_speedRequired,
        speed: missionItem.speed,
        yawRequired: missionItem.m_yawRequired,
        yaw: missionItem.yaw,
        eventWaitRequired: missionItem.eventWaitRequired,
        eventWait: missionItem.eventWait,
        eventFireRequired: missionItem.eventFireRequired,
        eventFire: missionItem.eventFire,
        moduleCmds: moduleCmds,
        moduleTrigger: missionItem.moduleTrigger,
      });
    }

    const de_mission = fn_encodeDEMissionV1(items, this.m_eventScope);
    output_plan.de_mission['mav_waypoints'] = de_mission.mav_waypoints;
    output_plan.de_mission.modules = de_mission.modules;
    if (de_mission.event_scope !== undefined) output_plan.de_mission['event_scope'] = de_mission.event_scope;

    // consistency stamp: drone modules echo it back after applying the plan
    output_plan.plan_hash = fn_planHash(output_plan);

    return JSON.stringify(output_plan);
  }

  /**
   * Exports Mission as text file in V110 format understood by Mission Planner & DroneAPI
   */
  fn_exportToV110() {
    let len = this.m_all_mission_items_shaps.length;
    let mission_steps = [];

    const fn_addMissionItem = function (marker, cmd, m_paramsArray) {
      let step = {};
      step.cmd = cmd;
      step.m_frameType = marker.m_missionItem.m_frameType;
      step.m_paramsArray = m_paramsArray;
      mission_steps.push(step);
    };

    let skip = false;
    for (let i = 0; i < len; ++i) {
      skip = false;
      let marker = this.m_all_mission_items_shaps[i];
      let step = {};

      if (marker.m_missionItem.eventWaitRequired === true) {
        // WAITING EVENT SHOULD BE THE FIRST THING

        // wait event will use servo (15) as default or other suitable servo channel.
        /*
          MAV_CMD_DO_SET_SERVO	mavlink20.MAV_CMD_DO_SET_SERVO Set a servo to a desired PWM value.
          Mission Param #1	Servo instance number.
          Mission Param #2	Pulse Width Modulation.
          Mission Param #3	Empty
          Mission Param #4	Empty
          Mission Param #5	Empty
          Mission Param #6	Empty
          Mission Param #7	Empty
        */

        fn_addMissionItem(marker, mavlink20.MAV_CMD_DO_SET_SERVO, [
          15,
          marker.m_missionItem.eventWait, // param1
          0, // param2
          0,
          0,
          0,
          0,
        ]);

        // then insert MAV_CMD_NAV_DELAY
        /*
          MAV_CMD_NAV_DELAY	mavlink20.MAV_CMD_NAV_DELAY Delay the next navigation command a number of seconds or until a specified time
          1: Delay	Delay (-1 to enable time-of-day fields)	min: -1 increment:1	s
          2: Hour	hour (24h format, UTC, -1 to ignore)	min: -1 max:23 increment:1	
          3: Minute	minute (24h format, UTC, -1 to ignore)	min: -1 max:59 increment:1	
          4: Second	second (24h format, UTC, -1 to ignore)	min: -1 max:59 increment:1	
          5	Empty		
          6	Empty		
          7	Empty
        */

        fn_addMissionItem(marker, mavlink20.MAV_CMD_NAV_DELAY, [
          0,
          1, // param1
          0, // param2
          0,
          0,
          0,
          0,
        ]);
      }

      switch (marker.m_missionItem.m_missionType) {
        case js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP:
          fn_addMissionItem(marker, js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP, [
            0,
            5,
            0,
            0.0,
            marker.getLatLng().lat,
            marker.getLatLng().lng,
            marker.m_missionItem.alt,
          ]);
          /*step.id = missionCounter;
            step.cmd = 16;
            step.frameType =e.g. mavlink20.MAV_FRAME_GLOBAL_RELATIVE_ALT;
            step.param1 = 0; // Hold time in decimal seconds. (ignored by fixed wing, time to stay at waypoint for rotary wing)
            step.param2 = 5; // Acceptance radius in meters (if the sphere with this radius is hit, the waypoint counts as reached)
            step.param3 = 0; // 0 to pass through the WP, if > 0 radius in meters to pass by WP. Positive value for clockwise orbit, negative value for counter-clockwise orbit. Allows trajectory control.
            step.param4 = 0.0; 
            step.param5 = marker.getLatLng().lat;
            step.param6 = marker.getLatLng().lng;
            step.param7 = marker.m_missionItem.alt;
          */
          break;
        case js_andruavMessages.CONST_WayPoint_TYPE_TAKEOFF:
          fn_addMissionItem(marker, mavlink20.MAV_CMD_NAV_TAKEOFF, [
            0.0,
            0.0,
            0.0,
            0.0,
            marker.getLatLng().lat,
            marker.getLatLng().lng,
            marker.m_missionItem.alt,
          ]);
          fn_addMissionItem(marker, js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP, [
            0,
            5,
            0,
            0.0,
            marker.getLatLng().lat,
            marker.getLatLng().lng,
            marker.m_missionItem.alt,
          ]);

          /*step.id = missionCounter;
            step.cmd = 22;
            step.frameType =e.g. mavlink20.MAV_FRAME_GLOBAL_RELATIVE_ALT;
            step.param1 = 0.0;
            step.param2 = 0.0;
            step.param3 = 0.0;
            step.param4 = 0.0;
            step.param5 = marker.getLatLng().lat;
            step.param6 = marker.getLatLng().lng;
            step.param7 = marker.m_missionItem.alt;
          */
          break;
        case js_andruavMessages.CONST_WayPoint_TYPE_LANDING:
          fn_addMissionItem(marker, mavlink20.MAV_CMD_NAV_LAND, [
            0.0,
            0.0,
            0.0,
            0.0,
            marker.getLatLng().lat,
            marker.getLatLng().lng,
            marker.m_missionItem.alt,
          ]);

          /*step.id = missionCounter;
            step.cmd = 21;
            step.frameType =e.g. mavlink20.MAV_FRAME_GLOBAL_RELATIVE_ALT;
            step.param1 = 0.0;
            step.param2 = 0.0;
            step.param3 = 0.0;
            step.param4 = 0.0;
            step.param5 = marker.getLatLng().lat;
            step.param6 = marker.getLatLng().lng;
            step.param7 = marker.m_missionItem.alt;
          */
          break;
        case js_andruavMessages.CONST_WayPoint_TYPE_RTL:
          fn_addMissionItem(marker, js_andruavMessages.CONST_WayPoint_TYPE_WAYPOINTSTEP, [
            0,
            5,
            0,
            0.0,
            marker.getLatLng().lat,
            marker.getLatLng().lng,
            marker.m_missionItem.alt,
          ]);
          fn_addMissionItem(marker, mavlink20.MAV_CMD_NAV_RETURN_TO_LAUNCH, [0, 0, 0.0, 0.0, 0.0, 0.0, 0.0]);

          /*step.id = missionCounter;
            step.cmd = 16;
            step.frameType =e.g. mavlink20.MAV_FRAME_GLOBAL_RELATIVE_ALT;
            step.param1 = 0; // Hold time in decimal seconds. (ignored by fixed wing, time to stay at waypoint for rotary wing)
            step.param2 = 5; // Acceptance radius in meters (if the sphere with this radius is hit, the waypoint counts as reached)
            step.param3 = 0; // 0 to pass through the WP, if > 0 radius in meters to pass by WP. Positive value for clockwise orbit, negative value for counter-clockwise orbit. Allows trajectory control.
            step.param4 = 0.0; 
            step.param5 = marker.getLatLng().lat;
            step.param6 = marker.getLatLng().lng;
            step.param7 = marker.m_missionItem.alt;

            nextstep.id = missionCounter;
            nextstep.cmd = 20;
            nextstep.param1 = 0.0;
            nextstep.param2 = 0.0;
            nextstep.param3 = 0.0;
            nextstep.param4 = 0.0;
            nextstep.param5 = 0.0;
            nextstep.param6 = 0.0;
            nextstep.param7 = 0.0; 							
          */
          break;
        case js_andruavMessages.CONST_WayPoint_TYPE_CIRCLE:
          break;

        default:
          skip = true;
          break;
      }

      if (skip === true) continue;

      if (marker.m_missionItem.m_speedRequired === true) {
        // add speed command
        /*
          MAV_CMD_DO_CHANGE_SPEED	Change speed and/or throttle set points.
          Mission Param #1	Speed type (0=Airspeed, 1=Ground Speed)
          Mission Param #2	Speed (m/s, -1 indicates no change)
          Mission Param #3	Throttle ( Percent, -1 indicates no change)
          Mission Param #4	absolute or relative [0,1]
          Mission Param #5	Empty
          Mission Param #6	Empty
          Mission Param #7	Empty
        */

        fn_addMissionItem(marker, mavlink20.MAV_CMD_DO_CHANGE_SPEED, [
          1,
          marker.m_missionItem.speed,
          1,
          0.0,
          0,
          0,
          0,
          0,
        ]);
      }

      if (marker.m_missionItem.m_yawRequired === true) {
        // add speed command
        /*
          MAV_CMD_CONDITION_YAW	Reach a certain target angle.
          Mission Param #1	target angle: [0-360], 0 is north
          Mission Param #2	speed during yaw change:[deg per second]
          Mission Param #3	direction: negative: counter clockwise, positive: clockwise [-1,1]
          Mission Param #4	relative offset or absolute angle: [ 1,0]
          Mission Param #5	Empty
          Mission Param #6	Empty
          Mission Param #7	Empty
        */

        fn_addMissionItem(marker, mavlink20.MAV_CMD_CONDITION_YAW, [
          marker.m_missionItem.yaw, // param1
          0, // defalt speed [AUTO_YAW_SLEW_RATE]
          0, // direction is not effectve in absolute degree
          0, // absolute heading
          0,
          0,
          0,
        ]);
      }

      if (marker.m_missionItem.eventFireRequired === true) {
        // fire event will use servo (16) as default or other suitable servo channel.
        /*
          MAV_CMD_DO_SET_SERVO	Set a servo to a desired PWM value.
          Mission Param #1	Servo instance number.
          Mission Param #2	Pulse Width Modulation.
          Mission Param #3	Empty
          Mission Param #4	Empty
          Mission Param #5	Empty
          Mission Param #6	Empty
          Mission Param #7	Empty
        */

        fn_addMissionItem(marker, mavlink20.MAV_CMD_DO_SET_SERVO, [
          16,
          marker.m_missionItem.eventFire, // param1
          0, // param2
          0,
          0,
          0,
          0,
        ]);
      }

    }

    len = mission_steps.length;
    let MissionText = "QGC WPL 110\r\n";
    mission_steps.forEach((step, j) => {
      let startWith = j > 0 ? 0 : 1;
      let line =
        j + "\t" + startWith + "\t" + step.m_frameType + "\t" + step.cmd + "\t";

      for (let k = 0; k < 7; ++k) {
        line += step.m_paramsArray[k] + "\t";
      }

      line += "1\r\n";

      MissionText += line;
    });

    return MissionText;
  }
}