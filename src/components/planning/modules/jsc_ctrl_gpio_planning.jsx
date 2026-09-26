import React from 'react';
import ClssModulePlanningBase from './jsc_ctrl_dynamic_base.jsx';

import { CCommandAPI } from '../../../js/protocol/messages/js_commands_api.js'

export class ClssGPIO_Planning extends ClssModulePlanningBase {
  constructor(props) {
    super(props);
    this.moduleName = 'gpio';
  }

  fn_editShape() {
    // Call parent fn_editShape if needed
    super.fn_editShape();

    const req_cmd = this.m_output.fieldNameOutput;
    let cmd_msgs = [];

    const has_value = req_cmd.hasOwnProperty('gpio_value');
    const has_name = req_cmd.hasOwnProperty('gpio_name') && (req_cmd.gpio_name !== '');
    const has_pin = req_cmd.hasOwnProperty('gpio_pin');

    if (has_value === true && (has_name === true || has_pin === true)) {
      cmd_msgs.push(CCommandAPI.API_writeGPIO_Mission(
        has_name === true ? req_cmd.gpio_name : null,
        has_pin === true ? req_cmd.gpio_pin : null,
        req_cmd.gpio_value,
        req_cmd.hasOwnProperty('gpio_pwm_width') ? req_cmd.gpio_pwm_width : null
      ));
    }
    else if (has_value === true || has_name === true || has_pin === true) {
      console.warn('GPIO planning: a command needs Value plus GPIO Name or GPIO Pin');
    }

    this.props.p_shape.m_missionItem.modules[this.moduleName] =
    {
      'cmds': this.m_output,
      'cmd_msgs': cmd_msgs
    };
  }

}
