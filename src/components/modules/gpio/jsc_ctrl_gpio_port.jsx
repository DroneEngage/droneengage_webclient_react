import React from 'react';
import * as js_session from '../../../js/state/session.js';
import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages';
import { fn_isWellKnownPinName } from './jsc_ctrl_gpio_wellknown.jsx';

const CONST_DUTY_HALF = js_andruavMessages.CONST_GPIO_PWM_FULL_DUTY / 2;

export class ClssCtrlGPIO_Port extends React.Component {
    constructor(props) {
        super(props);

        this.state = {
            gpio_obj: props.gpio_obj,
            m_update: 0,
            pwm_freq_input: props.gpio_obj.pin_value || 5 // Track frequency input value
        };

        this.m_pwm_update = false;
        this.key = Math.random().toString();
        //this.key = `${props.gpio_obj.pin_module_key}-${props.gpio_obj.pin_number}`; // Unique key
        this.m_onoff_checkRef = React.createRef();
        this.m_pwm_duty_cycleRef = React.createRef();
    }

    componentDidMount() {
        this.updateRefs(); // Call the helper function
        this.setState({ m_update: 1 });
    }

    componentDidUpdate(prevProps) {

        if (this.m_pwm_update === true)
        {
            this.updateRefs(); // Update refs after state update is complete
            return ;
        }

        if (prevProps.gpio_obj !== this.props.gpio_obj || prevProps.gpio_obj.pwm_width !== this.props.gpio_obj.pwm_width
            && (this.m_pwm_update === false)
        ) {
            this.setState({
                gpio_obj: this.props.gpio_obj,
            }, () => { this.updateRefs(); }); // Update refs after state update is complete
        }


        
    }

    updateRefs = () => {
        if (this.m_onoff_checkRef.current) {
            this.m_onoff_checkRef.current.checked = this.state.gpio_obj.pin_value;
        }
        if (this.m_pwm_duty_cycleRef.current) {
            this.m_pwm_duty_cycleRef.current.value = (this.state.gpio_obj.pwm_width > 0) ? this.state.gpio_obj.pwm_width : CONST_DUTY_HALF;
        }

        this.m_pwm_update = false;
        
    }

    shouldComponentUpdate(nextProps, nextState) {
        // Only re-render if the gpio_obj has changed or the frequency input value has changed
        const update = (JSON.stringify(nextProps.gpio_obj) !== JSON.stringify(this.props.gpio_obj))
            || (nextState.gpio_obj.pwm_width !== this.state.gpio_obj.pwm_width)
            || (nextState.pwm_freq_input !== this.state.pwm_freq_input);

        return update;
    }

    fn_onPWMWidthChange(e) {
        const newGpioObj = { ...this.state.gpio_obj, pwm_width: parseInt(e.currentTarget.value) }; // Create a copy!
        this.m_pwm_update = true;
        this.setState({ gpio_obj: newGpioObj });
    }

    fn_onPwmWidthMouseUp(e) {
        const newGpioObj = { ...this.state.gpio_obj, pwm_width: parseInt(e.currentTarget.value) }; // Create a copy!
        this.m_pwm_update = true;
        this.setState({ gpio_obj: newGpioObj });

        // Update unit only when mouse is up to avoid multiple updates when scrolling.
        js_session.fn_getAndruavFacade().API_writeGPIO_PWM(this.props.p_unit, newGpioObj.pin_module_key, newGpioObj.pin_number, newGpioObj.pin_value, newGpioObj.pwm_width);
    }

    fn_onPWMFrequencyChange(e) {
        const value = e.target.value;
        this.setState({ pwm_freq_input: value }); // Update the frequency input value in state
    }

    fn_onApplyFrequency = () => {
        // frequency is never negative - clamp it to 0, and 0 means off
        // on every PWM implementation. A 0-duty pin gets the half-duty
        // default so a nonzero frequency actually lights it.
        const freq = Math.max(0, parseInt(this.state.pwm_freq_input) || 0);
        const duty = (this.state.gpio_obj.pwm_width > 0) ? this.state.gpio_obj.pwm_width : CONST_DUTY_HALF;
        const newGpioObj = { ...this.state.gpio_obj, pin_value: freq }; // Create a copy!
        this.setState({ gpio_obj: newGpioObj, pwm_freq_input: freq }, () => {
            js_session.fn_getAndruavFacade().API_writeGPIO_PWM(this.props.p_unit, newGpioObj.pin_module_key, newGpioObj.pin_number, freq, duty);
        });
    }

    fn_onPortOnOff(e) {
        const checked = e.currentTarget.checked;
        if (this.props.gpio_obj.pin_mode >= 2) return;

        js_session.fn_getAndruavFacade().API_writeGPIO(this.props.p_unit, this.props.gpio_obj.pin_module_key, this.props.gpio_obj.pin_number, checked ? 1 : 0);
    };

    render() {
        const { pin_number, pin_name, pin_mode, gpio_type, pwm_width } = this.state.gpio_obj;
        // a pin with no reported duty shows the half-duty default - a bare
        // 0 would render the range input at an indeterminate midpoint
        const duty_shown = (pwm_width > 0) ? pwm_width : CONST_DUTY_HALF;
    
        return (
            <div key={'gpio_row_' + this.key} className="row mb-3 ps-3 align-items-center">
                {/* Pin Number and Name */}
                <div className="col-4">
                    <span>{pin_number}</span>
                    {pin_name && (
                        <span className={'text-success'}>
                            &nbsp;(&nbsp;{pin_name}
                            {gpio_type === 1 && (<span className="text-danger"> - system</span>)}
                            {pin_mode === 0 && (<span className="text-warning"> - input</span>)} )
                        </span>
                    )}
                </div>
    
                {/* Input/Output Mode Checkbox - well-known named pins are
                    toggled by the icon buttons above, not by this generic
                    checkbox. */}
                {pin_mode < 2 && gpio_type !== 1 && !fn_isWellKnownPinName(pin_name) && (
                    <div className="col-3">
                        <div className="form-check">
                            <input
                                type="checkbox"
                                className="form-check-input"
                                id={"input_output_" + this.key}
                                ref={this.m_onoff_checkRef}
                                onClick={(e) => this.fn_onPortOnOff(e)}
                                disabled={pin_mode === 0}
                            />
                            <label className="form-check-label" htmlFor={"input_output_" + this.key}>
                                Input/Output
                            </label>
                        </div>
                    </div>
                )}
    
                {/* PWM Mode Inputs */}
                {pin_mode === 2 && gpio_type !== 1 && (
                    <div className="col-6">
                        <div className='row align-items-end'>
                            <div className="form-group col-4">
                                <label htmlFor={"frq_" + this.key}>Duty Cycle</label>
                                <input
                                    type="range"
                                    className="form-range"
                                    id={"frq_" + this.key}
                                    name="frq"
                                    ref={this.m_pwm_duty_cycleRef}
                                    value={duty_shown}
                                    min={0}
                                    max={1024}
                                    onChange={(e) => this.fn_onPWMWidthChange(e)}
                                    onMouseUp={(e) => this.fn_onPwmWidthMouseUp(e)}
                                />
                            </div>
                            <div className="form-group col-4">
                                <label htmlFor={"duty_" + this.key}>Frequency</label>
                                <input
                                    type="text"
                                    className="form-control input-xs input-sm"
                                    id={"duty_" + this.key}
                                    name="duty"
                                    value={this.state.pwm_freq_input}
                                    onChange={(e) => this.fn_onPWMFrequencyChange(e)}
                                />
                            </div>
                            <div className="form-group col-4">
                                <button
                                    key={'btn_apply' + this.key}
                                    className='btn btn-primary btn-sm w-100 text-nowrap'
                                    title='apply'
                                    onClick={this.fn_onApplyFrequency}
                                >
                                    apply
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }
}