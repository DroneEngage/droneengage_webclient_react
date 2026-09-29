import React from 'react';
import * as js_preferences from '../../../js/state/preferences.js';
import ClssModulePlanningBase from './jsc_ctrl_dynamic_base.jsx';

import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages';
import { CCommandAPI } from '../../../js/protocol/messages/js_commands_api.js'

export class ClssP2P_Planning extends ClssModulePlanningBase {
  constructor(props) {
    super(props);
    this.moduleName = 'p2p';
  }

  fn_editShape() {
    // Call parent fn_editShape if needed
    super.fn_editShape();
    const req_cmd = this.m_output.fieldNameOutput;
    let cmd_msgs = [];
    if (req_cmd.swr_leader === true) {
      console.log('want to be a leader');
    }

    if (req_cmd.hasOwnProperty('swr_leader')) {

      let cmd;
      const is_leader = req_cmd.swr_leader;
      if (is_leader) {
        const formation = req_cmd.hasOwnProperty('swr_leader_formation') ? req_cmd.swr_leader_formation : js_andruavMessages.CONST_TASHKEEL_SERB_THREAD;

        cmd = CCommandAPI.API_makeSwarm(
          this.props.p_unit,
          formation,
          js_preferences.fn_getDefaultSwarmHorizontalDistance(),
          js_preferences.fn_getDefaultSwarmVerticalDistance()
        );
      }
      else {
        // un-leader
        cmd = CCommandAPI.API_makeSwarm(
          this.props.p_unit,
          js_andruavMessages.CONST_TASHKEEL_SERB_NO_SWARM,
          js_preferences.fn_getDefaultSwarmHorizontalDistance(),
          js_preferences.fn_getDefaultSwarmVerticalDistance()
        );
      }
      cmd_msgs.push(cmd);
    }

    if (req_cmd.hasOwnProperty('tel_cmd')) {
      let cmd;
      const telemetry_cmd = req_cmd.tel_cmd;
      if (telemetry_cmd) {
        cmd = CCommandAPI.API_resumeTelemetry(this.props.p_unit);
      }
      else {
        cmd = CCommandAPI.API_pauseTelemetry(this.props.p_unit);
      }

      cmd_msgs.push(cmd);
    }


    if (req_cmd.hasOwnProperty('srv_cmd')) {
      let cmd;
      const comm_server_cmd = req_cmd.srv_cmd;
      cmd = CCommandAPI.API_SetCommunicationChannel(this.props.p_unit, comm_server_cmd);
      cmd_msgs.push(cmd);
    }

    if (req_cmd.hasOwnProperty('swr_cmd')) {
      // Follow: -1 = no action, 0 = un-follow, otherwise the leader's party id
      const swr_cmd = parseInt(req_cmd.swr_cmd);
      let cmd;
      if (swr_cmd === 0) {
        cmd = CCommandAPI.API_requestFromDroneToFollowAnother(this.props.p_unit, -1, null, js_andruavMessages.CONST_TYPE_SWARM_UNFOLLOW);
        cmd_msgs.push(cmd);
      }
      else if (swr_cmd !== -1) {
        // NaN lands here too: a non-numeric party id is a leader to follow
        cmd = CCommandAPI.API_requestFromDroneToFollowAnother(this.props.p_unit, -1, req_cmd.swr_cmd, js_andruavMessages.CONST_TYPE_SWARM_FOLLOW);
        cmd_msgs.push(cmd);
      }
    }

    this.props.p_shape.m_missionItem.modules[this.moduleName] =
    {
      'cmds': this.m_output,
      'cmd_msgs': cmd_msgs
    };
      
    // this.props.p_shape.m_missionItem.modules[this.moduleName] =
    // {
    //   'cmds': cmd_msgs, 
    //   'current_values': this.m_output.fieldNameOutput,
    // };
  }
}
