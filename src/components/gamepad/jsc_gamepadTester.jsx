import React from 'react';
import { v_gamepad_function_array, v_gamepad_configuration, v_gamepad_button_types, GAMEPAD_HOME_GUIDE_BUTTON_INDEX, STICK_MODE_RUD, STICK_MODE_ELE, STICK_MODE_ALE, STICK_MODE_THR } from '../../js/config/gamepadMap.js';
import { js_gamepadActionRegistry } from '../../js/gamepad/js_gamepad_action_registry.js';
import { fn_buttonName } from '../../js/gamepad/js_gamepad_presets.js';
import { js_gamepadButtonFunctions } from '../../js/gamepad/js_gamepad_button_functions.js';
import { fn_risingEdges, fn_computeConflicts } from '../../js/gamepad/js_gamepad_tester.js';
import * as js_siteConfig from '../../js/config/js_siteConfig.js';
import { js_localStorage } from '../../js/state/js_localStorage.js';
import { js_speak } from '../../js/js_speak.js';
import { fn_helpPage, fn_do_modal_alert } from '../../js/app/js_main.js';
import { LS_GAME_PAD_CONFIG_PREFIX } from '../../js/storage/localstorage_keys.js';

const css_to_save = 'ms-3 p-1 px-2 btn btn-sm btn-danger ctrlbtn';
const css_normal = 'ms-3 p-1 px-2 btn btn-sm border-danger ctrlbtn';

export default class ClssGamepadTester extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      gamepads: [],
      axes: [],
      buttons: [],
      axisFunctions: [],
      selectedConfig: '1',
      buttonPage: 1,
      // WC-0058: bind-by-press, action search, dry-run and slot names
      bindAction: null,
      bindArmed: false,
      actionSearch: '',
      dryRun: false,
      dryRunLogs: [],
      m_update: 1,
      configPreferences: {
        "1": { functionMappings: {}, axisReversed: [1,1,1,1,1,1,1,1], buttonsFunction: [], buttonsFunctionAlt: [], buttonTypes: [], shiftButton: null, mode: 1 },
        "2": { functionMappings: {}, axisReversed: [1,1,1,1,1,1,1,1], buttonsFunction: [], buttonsFunctionAlt: [], buttonTypes: [], shiftButton: null, mode: 1 },
        "3": { functionMappings: {}, axisReversed: [1,1,1,1,1,1,1,1], buttonsFunction: [], buttonsFunctionAlt: [], buttonTypes: [], shiftButton: null, mode: 1 },
        "4": { functionMappings: {}, axisReversed: [1,1,1,1,1,1,1,1], buttonsFunction: [], buttonsFunctionAlt: [], buttonTypes: [], shiftButton: null, mode: 1 },
        "5": { functionMappings: {}, axisReversed: [1,1,1,1,1,1,1,1], buttonsFunction: [], buttonsFunctionAlt: [], buttonTypes: [], shiftButton: null, mode: 1 },
      },
    };

    this.txtSaveRef = React.createRef();
    // WC-0058: previous raw pressed states for bind-by-press edges.
    this.m_prevButtons = null;
  }

  componentDidMount() {
    this.loadSavedConfigurations();
    this.checkGamepads();
    this.gameLoop = requestAnimationFrame(this.updateGamepadState);
  }

  componentWillUnmount() {
    if (this.gameLoop) {
      cancelAnimationFrame(this.gameLoop);
    }
  }

  loadSavedConfigurations = () => {
    const updatedConfigs = { ...this.state.configPreferences };

    v_gamepad_configuration.forEach(config => {
      const savedConfig = js_localStorage.fn_getGamePadConfig(config);
      if (savedConfig) {
        updatedConfigs[config] = JSON.parse(savedConfig);
        if (!updatedConfigs[config].buttonsFunction) {
          updatedConfigs[config].buttonsFunction = [];
        }
        if (!updatedConfigs[config].buttonTypes) {
          updatedConfigs[config].buttonTypes = [];
        }
        if (!Array.isArray(updatedConfigs[config].buttonsFunctionAlt)) {
          updatedConfigs[config].buttonsFunctionAlt = [];
        }
        if (updatedConfigs[config].shiftButton === undefined) {
          updatedConfigs[config].shiftButton = null;
        }
      }
    });

    this.setState({ configPreferences: updatedConfigs }, () => {
      this.checkGamepads();
    });
  };

  isItemExist = (array, required = [STICK_MODE_RUD, STICK_MODE_ELE, STICK_MODE_ALE, STICK_MODE_THR]) => {
    return required.every(val => array.includes(val));
  };

  onDataChanged = () => {
    const valid_axis = this.isItemExist(this.state.axisFunctions, [STICK_MODE_RUD, STICK_MODE_ELE, STICK_MODE_ALE, STICK_MODE_THR]);
    if (valid_axis) {
      this.txtSaveRef.current.className = css_to_save;
      this.m_invalid_settings = false;
    } else {
      this.txtSaveRef.current.className = css_normal;
      this.m_invalid_settings = true;
    }
  };

  saveConfiguration2 = () => {
    const { selectedConfig, configPreferences } = this.state;
    js_localStorage.fn_setGamePadConfig(selectedConfig, JSON.stringify(configPreferences[selectedConfig]));

    const currentClass = this.txtSaveRef.current.className;
    if (currentClass.includes('btn-danger')) {
      this.txtSaveRef.current.className = css_normal;
    } else {
      this.txtSaveRef.current.className = css_to_save;
    }
  };

  fn_importData = (event) => {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
      try {
        const configs = JSON.parse(e.target.result);
        const configPrefix = LS_GAME_PAD_CONFIG_PREFIX;

        for (let i = js_localStorage.length - 1; i >= 0; i--) {
          const key = js_localStorage.key(i);
          if (key.startsWith(configPrefix)) {
            js_localStorage.removeItem(key);
          }
        }

        Object.entries(configs).forEach(([index, value]) => {
          js_localStorage.fn_setGamePadConfig(index, value);
        });

        this.loadSavedConfigurations();
        this.checkGamepads();

        console.log('Game pad configurations imported successfully');
      } catch (error) {
        console.error('Error importing configurations:', error);
        fn_do_modal_alert(null, 'Failed to import configurations. Invalid JSON file.');
      }
    }.bind(this);

    reader.readAsText(file);
  };

  fn_triggerGamePadConfigImport() {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json';
    fileInput.className = 'd-none';

    fileInput.addEventListener('change', this.fn_importData);
    document.body.appendChild(fileInput);
    fileInput.click();

    fileInput.addEventListener('change', () => {
      document.body.removeChild(fileInput);
    });
  }

  fn_exportData = () => {
    js_localStorage.fn_exportGamePadConfigs();
  };

  checkGamepads = () => {
    const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
    const connectedGamepads = Array.from(gamepads).filter(gamepad => gamepad);
    if (connectedGamepads.length > 0) {
      const firstGamepad = connectedGamepads[0];
      const newAxisFunctions = new Array(firstGamepad.axes.length).fill('undefined');
      const newButtonTypes = new Array(firstGamepad.buttons.length).fill(v_gamepad_button_types[0]);
      const { selectedConfig, configPreferences } = this.state;
      const currentConfig = configPreferences[selectedConfig].functionMappings;
      const axisReversed = configPreferences[selectedConfig].axisReversed || [];
      const buttonTypes = configPreferences[selectedConfig].buttonTypes || [];

      Object.entries(currentConfig).forEach(([functionName, mapping]) => {
        const isAxisFunction = v_gamepad_function_array.includes(functionName);
        if (isAxisFunction && mapping.type === 'axis') {
          newAxisFunctions[mapping.index] = functionName;
        }
      });

      // WC-0055: buttonsFunction stores {actionId, params} bindings (or
      // null). Pad the saved array to the physical pad - it is never
      // rebuilt from functionMappings so per-button params survive.
      const savedBindings = configPreferences[selectedConfig].buttonsFunction || [];
      const newButtonBindings = new Array(firstGamepad.buttons.length).fill(null);
      savedBindings.forEach((binding, i) => {
        if (i < newButtonBindings.length) {
          newButtonBindings[i] = js_gamepadActionRegistry.fn_normalizeButtonBinding(binding);
        }
      });

      configPreferences[selectedConfig].buttonsFunction = newButtonBindings;
      // WC-0059: pad the second binding page the same way - entries are
      // {actionId, params} bindings or null.
      const savedAltBindings = configPreferences[selectedConfig].buttonsFunctionAlt || [];
      const newAltBindings = new Array(firstGamepad.buttons.length).fill(null);
      savedAltBindings.forEach((binding, i) => {
        if (i < newAltBindings.length) {
          newAltBindings[i] = js_gamepadActionRegistry.fn_normalizeButtonBinding(binding);
        }
      });
      configPreferences[selectedConfig].buttonsFunctionAlt = newAltBindings;
      configPreferences[selectedConfig].buttonTypes = buttonTypes.length ? buttonTypes : newButtonTypes;

      const transformedAxes = firstGamepad.axes.map((value, i) => 
        (value * (axisReversed[i] !== undefined ? axisReversed[i] : 1)).toFixed(4)
      );

      const newState = {
        gamepads: connectedGamepads,
        axes: transformedAxes,
        buttons: firstGamepad.buttons.map(button => button.value.toFixed(2)),
        axisFunctions: newAxisFunctions,
      };

      firstGamepad.axes.forEach((value, i) => {
        const prevValue = this.state.axes[i];
        const transformedValue = (value * (axisReversed[i] !== undefined ? axisReversed[i] : 1)).toFixed(4);
        if (prevValue !== transformedValue) {
          this.setState({ [`axisLastUpdate_${i}`]: new Date().getTime() });
        }
      });
      firstGamepad.buttons.forEach((button, i) => {
        const prevValue = this.state.buttons[i];
        if (prevValue !== button.value.toFixed(2)) {
          this.setState({ [`buttonLastUpdate_${i}`]: new Date().getTime() });
        }
      });

      // WC-0058: bind-by-press - while an action is armed, the next
      // physical button press binds it on the current page.
      const rising = fn_risingEdges(this.m_prevButtons, firstGamepad.buttons);
      this.m_prevButtons = firstGamepad.buttons.map((b) => ({ pressed: b.pressed === true }));
      if (this.state.bindArmed === true && this.state.bindAction !== null && rising.length > 0) {
        this.setState({ bindArmed: false });
        this.fn_assignFunctionToButton(rising[0], this.state.bindAction, this.state.buttonPage);
      }

      this.setState({ ...newState, dryRunLogs: js_gamepadButtonFunctions.fn_getDryRunLogs() });
    } else {
      this.setState({ gamepads: [], axes: [], buttons: [], axisFunctions: [] });
    }
  };

  updateGamepadState = () => {
    this.checkGamepads();
    this.gameLoop = requestAnimationFrame(this.updateGamepadState);
  };

  handleConfigChange = (event) => {
    const newConfig = event.target.value;
    this.setState({ selectedConfig: newConfig }, () => {
      this.checkGamepads();
    });
  };

  handleReset = () => {
    const { selectedConfig } = this.state;
    this.setState(prevState => ({
      configPreferences: {
        ...prevState.configPreferences,
        [selectedConfig]: { functionMappings: {}, axisReversed: [], buttonsFunction: [], buttonsFunctionAlt: [], buttonTypes: [], shiftButton: null, mode: 1 },
      },
      axisFunctions: prevState.axisFunctions.map(() => 'undefined'),
    }), () => {
      js_localStorage._removeValue(`${LS_GAME_PAD_CONFIG_PREFIX}${selectedConfig}`);
      this.checkGamepads();
    });
  };

  toggleAxisReverse = (axisIndex) => {
    this.setState(prevState => {
      const newConfigPreferences = { ...prevState.configPreferences };
      const currentConfig = { ...newConfigPreferences[prevState.selectedConfig] };
      const axisReversed = [...(currentConfig.axisReversed || [])];
      
      axisReversed[axisIndex] = axisReversed[axisIndex] === -1 ? 1 : -1;
      const maxAxisIndex = prevState.gamepads[0]?.axes.length || axisReversed.length;
      for (let i = 0; i < maxAxisIndex; i++) {
        if (axisReversed[i] === null || axisReversed[i] === undefined) {
          axisReversed[i] = 1;
        }
      }
      currentConfig.axisReversed = axisReversed;
      newConfigPreferences[prevState.selectedConfig] = currentConfig;

      return { configPreferences: newConfigPreferences };
    }, () => {
      this.onDataChanged();
      this.checkGamepads();
      console.log(`Toggled reverse for axis ${axisIndex} to ${this.state.configPreferences[this.state.selectedConfig].axisReversed[axisIndex]} in ${this.state.selectedConfig}`);
    });
  };

  fn_assignFunctionToAxis = (axisIndex, functionName) => {
    const functionIndex = v_gamepad_function_array.indexOf(functionName);
    if (functionIndex === -1 && functionName !== 'undefined') return;

    this.setState(prevState => {
      const newAxisFunctions = [...prevState.axisFunctions];
      newAxisFunctions[axisIndex] = functionName;
      const newConfigPreferences = { ...prevState.configPreferences };
      const currentMappings = { ...newConfigPreferences[prevState.selectedConfig].functionMappings };

      Object.keys(currentMappings).forEach(key => {
        if (key === functionName) {
          delete currentMappings[key];
        }
      });

      Object.keys(currentMappings).forEach(key => {
        if (currentMappings[key].type === 'axis' && currentMappings[key].index === axisIndex) {
          delete currentMappings[key];
        }
      });

      if (functionName !== 'undefined') {
        currentMappings[functionName] = { type: 'axis', index: axisIndex };
      }

      newConfigPreferences[prevState.selectedConfig].functionMappings = currentMappings;

      return { axisFunctions: newAxisFunctions, configPreferences: newConfigPreferences };
    }, () => {
      this.onDataChanged();
      console.log(`Assigning function ${functionName} to axis ${axisIndex} in ${this.state.selectedConfig}`);
    });
  };

  fn_assignFunctionToButton = (buttonIndex, actionId, page) => {
    const isBound = actionId !== 'undefined';
    if (isBound && js_gamepadActionRegistry.fn_getAction(actionId) === undefined) return;
    // the Home/Guide button must stay unbound
    if (buttonIndex === GAMEPAD_HOME_GUIDE_BUTTON_INDEX) return;
    const isAltPage = (page === 2);

    this.setState(prevState => {
      const newConfigPreferences = { ...prevState.configPreferences };
      const currentConfig = { ...newConfigPreferences[prevState.selectedConfig] };
      const bindingsKey = isAltPage ? 'buttonsFunctionAlt' : 'buttonsFunction';
      const newButtonBindings = [...(currentConfig[bindingsKey] || [])];
      newButtonBindings[buttonIndex] = isBound
        ? js_gamepadActionRegistry.fn_makeButtonBinding(actionId, {})
        : null;
      currentConfig[bindingsKey] = newButtonBindings;

      // the functionMappings mirror tracks page 1 only - the second
      // page lives in buttonsFunctionAlt.
      if (!isAltPage) {
        const currentMappings = { ...currentConfig.functionMappings };

        Object.keys(currentMappings).forEach(key => {
          const mapping = currentMappings[key];
          if (mapping && mapping.type === 'button' &&
              (key === actionId || mapping.index === buttonIndex)) {
            delete currentMappings[key];
          }
        });

        if (isBound) {
          currentMappings[actionId] = { type: 'button', index: buttonIndex };
        }

        currentConfig.functionMappings = currentMappings;
      }

      newConfigPreferences[prevState.selectedConfig] = currentConfig;

      return { configPreferences: newConfigPreferences };
    }, () => {
      this.onDataChanged();
      console.log(`Assigning action ${actionId} to ${isAltPage ? 'page-2' : 'page-1'} button ${buttonIndex} in ${this.state.selectedConfig}`);
    });
  };

  fn_setButtonPage = (page) => {
    this.setState({ buttonPage: page });
  };

  fn_setShiftButton = (buttonIndex) => {
    const shiftButton = (buttonIndex === '' || buttonIndex === null || buttonIndex === undefined)
      ? null : parseInt(buttonIndex, 10);

    this.setState(prevState => {
      const newConfigPreferences = { ...prevState.configPreferences };
      const currentConfig = { ...newConfigPreferences[prevState.selectedConfig] };
      currentConfig.shiftButton = (isNaN(shiftButton)) ? null : shiftButton;
      newConfigPreferences[prevState.selectedConfig] = currentConfig;
      return { configPreferences: newConfigPreferences };
    }, () => {
      this.onDataChanged();
      const savedConfig = this.state.configPreferences[this.state.selectedConfig];
      console.log(`Shift button set to ${savedConfig !== undefined ? savedConfig.shiftButton : 'none'} in ${this.state.selectedConfig}`);
    });
  };

  // WC-0058: pick the action to bind, then arm bind-by-press - the
  // next physical button press assigns it on the current page.
  fn_setBindAction = (actionId) => {
    this.setState({
      bindAction: (actionId === 'undefined' || actionId === null) ? null : actionId,
      bindArmed: false,
    });
  };

  fn_toggleBindArmed = () => {
    if (this.state.bindAction === null) return;
    this.setState({ bindArmed: !this.state.bindArmed });
  };

  fn_toggleDryRun = () => {
    const c_next = !this.state.dryRun;
    js_gamepadButtonFunctions.fn_setDryRun(c_next);
    this.setState({ dryRun: c_next, dryRunLogs: js_gamepadButtonFunctions.fn_getDryRunLogs() });
  };

  fn_setActionSearch = (text) => {
    this.setState({ actionSearch: text });
  };

  fn_setSlotName = (name) => {
    this.setState(prevState => {
      const newConfigPreferences = { ...prevState.configPreferences };
      const currentConfig = { ...newConfigPreferences[prevState.selectedConfig] };
      currentConfig.slotName = name;
      newConfigPreferences[prevState.selectedConfig] = currentConfig;
      return { configPreferences: newConfigPreferences };
    }, () => {
      this.onDataChanged();
    });
  };

  // WC-0058: edit one paramsSchema field of a binding.
  fn_updateButtonParam = (buttonIndex, paramKey, rawValue, page) => {
    const isAltPage = (page === 2);
    this.setState(prevState => {
      const newConfigPreferences = { ...prevState.configPreferences };
      const currentConfig = { ...newConfigPreferences[prevState.selectedConfig] };
      const bindingsKey = isAltPage ? 'buttonsFunctionAlt' : 'buttonsFunction';
      const newBindings = [...(currentConfig[bindingsKey] || [])];
      const binding = js_gamepadActionRegistry.fn_normalizeButtonBinding(newBindings[buttonIndex]);
      if (binding === null) return null;
      const params = { ...(binding.params || {}) };
      const schema = (js_gamepadActionRegistry.fn_getAction(binding.actionId) || {}).paramsSchema || {};
      const field = schema[paramKey] || {};
      if (field.type === 'number') {
        const c_num = parseFloat(rawValue);
        if (!isNaN(c_num)) params[paramKey] = c_num;
      } else if (field.type === 'object') {
        try { params[paramKey] = JSON.parse(rawValue); } catch (e) { params[paramKey] = rawValue; }
      } else {
        params[paramKey] = rawValue;
      }
      newBindings[buttonIndex] = js_gamepadActionRegistry.fn_makeButtonBinding(binding.actionId, params);
      currentConfig[bindingsKey] = newBindings;
      newConfigPreferences[prevState.selectedConfig] = currentConfig;
      return { configPreferences: newConfigPreferences };
    }, () => {
      this.onDataChanged();
    });
  };

  fn_assignButtonType = (buttonIndex, buttonType) => {
    if (!v_gamepad_button_types.includes(buttonType)) return;
    if (buttonIndex === GAMEPAD_HOME_GUIDE_BUTTON_INDEX) return;

    this.setState(prevState => {
      const newConfigPreferences = { ...prevState.configPreferences };
      const currentConfig = { ...newConfigPreferences[prevState.selectedConfig] };
      const newButtonTypes = [...(currentConfig.buttonTypes || [])];
      newButtonTypes[buttonIndex] = buttonType;
      currentConfig.buttonTypes = newButtonTypes;
      newConfigPreferences[prevState.selectedConfig] = currentConfig;

      return { configPreferences: newConfigPreferences };
    }, () => {
      this.onDataChanged();
      console.log(`Assigning button type ${buttonType} to button ${buttonIndex} in ${this.state.selectedConfig}`);
    });
  };

  handleModeChange = (p_mode) => {
    if (this.m_flag_mounted === false) return;
    if (isNaN(p_mode)) return;

    this.setState(prevState => {
      const newConfigPreferences = { ...prevState.configPreferences };
      newConfigPreferences[prevState.selectedConfig] = {
        ...newConfigPreferences[prevState.selectedConfig],
        mode: p_mode
      };
      return {
        configPreferences: newConfigPreferences,
        m_update: prevState.m_update + 1
      };
    }, () => {
      this.onDataChanged();
      js_speak.fn_speak('Game pad mode is set to ' + p_mode.toString());
      console.log(`Game pad mode set to ${p_mode} for config ${this.state.selectedConfig}`);
    });
  };

  formatNumberWithSign = (number, totalWidth, decimalPlaces) => {
    const formattedNumber = Math.abs(number).toFixed(decimalPlaces);
    const sign = number >= 0 ? '+' : '-';
    return (sign + formattedNumber).padStart(totalWidth, ' ');
  };

  render() {
    const { gamepads, axes, buttons, axisFunctions, selectedConfig, configPreferences, buttonPage } = this.state;
    const fadeDuration = 1000;
    const currentTime = new Date().getTime();
    const currentMode = configPreferences[selectedConfig].mode || 1;
    const currentConfig = configPreferences[selectedConfig];
    const buttonFunctions = currentConfig.buttonsFunction || [];
    // WC-0059: page 2 is the shift-layer binding page.
    const buttonBindings = (buttonPage === 2)
      ? (currentConfig.buttonsFunctionAlt || [])
      : buttonFunctions;
    const shiftButton = currentConfig.shiftButton;
    const buttonTypes = currentConfig.buttonTypes || [];
    const slotName = currentConfig.slotName || '';
    const buttonActions = js_gamepadActionRegistry.fn_getActions();
    // WC-0058: search filter + category grouping for the action picker
    const actionSearch = (this.state.actionSearch || '').toLowerCase();
    const visibleActions = buttonActions.filter((a) =>
      actionSearch === '' || a.id.indexOf(actionSearch) !== -1 ||
      a.label.toLowerCase().indexOf(actionSearch) !== -1);
    const actionGroups = [];
    visibleActions.forEach((a) => {
      let g = actionGroups.find((x) => x.category === a.category);
      if (g === undefined) { g = { category: a.category, actions: [] }; actionGroups.push(g); }
      g.actions.push(a);
    });
    const conflicts = fn_computeConflicts(currentConfig);
    // WC-0058: parameter form rows for bindings whose action has a schema
    const paramRows = [];
    [ ['buttonsFunction', 1], ['buttonsFunctionAlt', 2] ].forEach(([key, page]) => {
      (currentConfig[key] || []).forEach((raw, i) => {
        const binding = js_gamepadActionRegistry.fn_normalizeButtonBinding(raw);
        if (binding === null) return;
        const action = js_gamepadActionRegistry.fn_getAction(binding.actionId);
        if (action === undefined || action.paramsSchema === undefined) return;
        Object.keys(action.paramsSchema).forEach((paramKey) => {
          paramRows.push({ index: i, page: page, action: action, paramKey: paramKey, binding: binding });
        });
      });
    });

    return (
      <div className="container">
        <h2 className="pt-5">Gamepad Configurator</h2>
        <div className="row mb-3">
          <div className="col-3" role="group" aria-label="Button group with nested dropdown">
            <label>Settings Template: </label>
            <select
              value={selectedConfig}
              onChange={this.handleConfigChange}
              className="ms-3 form-control-sm "
            >
              {v_gamepad_configuration.map((config, idx) => {
                const c_cfg = configPreferences[config] || {};
                const c_name = c_cfg.slotName ? ` — ${c_cfg.slotName}` : '';
                return (
                <option key={idx} value={config}>
                  {config}{c_name}
                </option>
                );
              })}
            </select>
            <input
              type="text"
              className="form-control-sm ms-2"
              style={{ width: '10em' }}
              placeholder="Slot name"
              value={slotName}
              onChange={(e) => this.fn_setSlotName(e.target.value)}
            />
          </div>
          <div className="col-6">
            <div className="btn-group" role="group">
              <button
                id="btnRXModeDrop"
                type="button"
                className="btn btn-sm btn-warning dropdown-toggle font-monospace"
                data-bs-toggle="dropdown"
                aria-haspopup="true"
                aria-expanded="false"
              >
                Mode {currentMode}
              </button>
              <div className="dropdown-menu" aria-labelledby="btnRXModeDrop">
                <a className="dropdown-item" href="#" onClick={(e) => this.handleModeChange(1)}>Mode 1</a>
                <a className="dropdown-item" href="#" onClick={(e) => this.handleModeChange(2)}>Mode 2</a>
                <a className="dropdown-item" href="#" onClick={(e) => this.handleModeChange(3)}>Mode 3</a>
                <a className="dropdown-item" href="#" onClick={(e) => this.handleModeChange(4)}>Mode 4</a>
              </div>
            </div>
            <select
              value={shiftButton === null || shiftButton === undefined ? '' : shiftButton}
              onChange={(e) => this.fn_setShiftButton(e.target.value)}
              className="ms-3 form-control-sm w-auto d-inline-block"
              title="Shift button - while held, buttons use the page-2 bindings"
            >
              <option value="">Shift: none</option>
              {buttons.map((value, i) => (
                <option key={i} value={i}>Shift: Button {i}</option>
              ))}
            </select>
            <div className="btn-group ms-3" role="group" aria-label="Button binding page">
              <button
                type="button"
                className={`btn btn-sm ${buttonPage === 1 ? 'btn-primary' : 'btn-outline-primary'}`}
                onClick={() => this.fn_setButtonPage(1)}
              >
                Page 1
              </button>
              <button
                type="button"
                className={`btn btn-sm ${buttonPage === 2 ? 'btn-primary' : 'btn-outline-primary'}`}
                onClick={() => this.fn_setButtonPage(2)}
              >
                Page 2 (shift)
              </button>
            </div>
            <div className="ms-3 d-inline-block">
              <select
                className="form-control-sm d-inline-block"
                style={{ width: '9em' }}
                value={this.state.bindAction || 'undefined'}
                onChange={(e) => this.fn_setBindAction(e.target.value)}
                title="Action to bind"
              >
                <option value="undefined">Bind: none</option>
                {buttonActions.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </select>
              <button
                type="button"
                className={`btn btn-sm ms-1 ${this.state.bindArmed ? 'btn-warning' : 'btn-outline-warning'}`}
                disabled={this.state.bindAction === null}
                onClick={this.fn_toggleBindArmed}
                title="Arm bind-by-press: the next physical button press assigns the chosen action"
              >
                {this.state.bindArmed ? 'Press a button…' : 'Bind'}
              </button>
            </div>
            <div className="ms-3 d-inline-block">
              <input
                type="text"
                className="form-control-sm d-inline-block"
                style={{ width: '10em' }}
                placeholder="Search actions"
                value={this.state.actionSearch}
                onChange={(e) => this.fn_setActionSearch(e.target.value)}
              />
              <div className="form-check form-check-inline ms-2">
                <input
                  type="checkbox"
                  className="form-check-input"
                  id="dryRunToggle"
                  checked={this.state.dryRun}
                  onChange={this.fn_toggleDryRun}
                />
                <label className="form-check-label small" htmlFor="dryRunToggle">Dry run</label>
              </div>
            </div>
            <button
              onClick={this.handleReset}
              className="ms-3 p-1 px-2 btn btn-sm btn-danger ctrlbtn font-monospace"
            >
              Reset
            </button>
            <button
              onClick={this.saveConfiguration2}
              className="ms-3 p-1 px-2 btn btn-sm border-danger ctrlbtn font-monospace"
              ref={this.txtSaveRef}
            >
              Save
            </button>
            <button
              onClick={(e) => this.fn_triggerGamePadConfigImport(e)}
              className="ms-3 p-1 px-2 btn btn-sm btn-danger ctrlbtn font-monospace"
            >
              Import
            </button>
            <button
              onClick={(e) => this.fn_exportData()}
              className="ms-3 p-1 px-2 btn btn-sm btn-success ctrlbtn font-monospace"
            >
              Export
            </button>
            <button
              onClick={(e) => fn_helpPage(js_siteConfig.CONST_MANUAL_URL)}
              className="ms-3 p-1 px-2 btn btn-sm btn-primary ctrlbtn font-monospace"
            >
              Help
            </button>
          </div>
        </div>
        {gamepads.length > 0 ? (
          gamepads.map((gamepad, index) => (
            <div key={index} className="gamepad-section">
              <h3>{index + 1}: {gamepad.id} (Vendor: {gamepad.id.split(' ').pop().split(':')[0]} Product: {gamepad.id.split(' ').pop().split(':')[1]})</h3>
              <p>Connected: Yes | Mapping: {gamepad.mapping} | Timestamp: {gamepad.timestamp.toFixed(0)}</p>
              <div className="d-flex flex-wrap gap-2">
                {axes.map((value, i) => {
                  const lastUpdate = this.state[`axisLastUpdate_${i}`] || 0;
                  const opacity = lastUpdate ? Math.max(0, 1 - (currentTime - lastUpdate) / fadeDuration) : 0;
                  const isReversed = (configPreferences[selectedConfig].axisReversed?.[i] || 1) === -1;

                  return (
                    <div key={i} className="d-flex align-items-center mb-3">
                      <span 
                        className={`me-2 font-monospace ${opacity > 0 ? 'text-danger' : ''}`} 
                        style={{ transition: 'color 0.5s ease-out', opacity: opacity > 0 ? opacity : 1 }}
                      >
                        Axis {i}: {this.formatNumberWithSign(value, 8, 3)}
                      </span>
                      <select
                        value={axisFunctions[i] || 'undefined'}
                        onChange={(e) => this.fn_assignFunctionToAxis(i, e.target.value)}
                        className={`form-control h-75 ${axisFunctions[i] === 'undefined' ? '' : !this.m_invalid_settings ? 'bg-success txt-theme-aware' : 'bg-warning text-dark'} w-75`}
                      >
                        {v_gamepad_function_array.map((func, idx) => (
                          <option key={idx} value={func}>
                            {func}
                          </option>
                        ))}
                      </select>
                      <div className="form-check ms-2 small">
                        <input
                          type="checkbox"
                          className="form-check-input"
                          checked={isReversed}
                          onChange={() => this.toggleAxisReverse(i)}
                          id={`reverseAxis${i}`}
                        />
                        <label className="form-check-label font-monospace" htmlFor={`reverseAxis${i}`}>
                          Reverse
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
              <hr />
              <div className="d-flex flex-wrap gap-3">
                {buttons.map((value, i) => {
                  const lastUpdate = this.state[`buttonLastUpdate_${i}`] || 0;
                  const opacity = lastUpdate ? Math.max(0, 1 - (currentTime - lastUpdate) / fadeDuration) : 0;
                  const binding = buttonBindings[i];
                  const actionId = (binding !== null && typeof binding === 'object' && binding.actionId)
                    ? binding.actionId
                    : 'undefined';

                  return (
                    <div key={i} className="d-flex align-items-center mb-3">
                      <span 
                        className={`me-2 font-monospace ${opacity > 0 ? 'text-success' : ''}`} 
                        style={{ transition: 'color 0.5s ease-out', opacity: opacity > 0 ? opacity : 1 }}
                      >
                        {fn_buttonName(gamepad.id, i)}: {value}
                      </span>
                      <select
                        id={`1value`}
                        value={actionId}
                        onChange={(e) => this.fn_assignFunctionToButton(i, e.target.value, buttonPage)}
                        disabled={i === GAMEPAD_HOME_GUIDE_BUTTON_INDEX}
                        title={i === GAMEPAD_HOME_GUIDE_BUTTON_INDEX ? 'Home/Guide button - cannot be assigned' : undefined}
                        className={`form-control h-75 ${actionId === 'undefined' ? '' : 'bg-success txt-theme-aware'} w-50`}
                      >
                        <option value="undefined">undefined</option>
                        {actionGroups.map((g) => (
                          <optgroup key={g.category} label={g.category}>
                            {g.actions.map((action) => (
                              <option key={action.id} value={action.id}>
                                {action.label}{action.safetyClass === 'dangerous' ? ' (dangerous)' : ''}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                      <select
                        id={`2value`}
                        value={buttonTypes[i] || v_gamepad_button_types[0]}
                        onChange={(e) => this.fn_assignButtonType(i, e.target.value)}
                        disabled={i === GAMEPAD_HOME_GUIDE_BUTTON_INDEX}
                        className="form-control h-75 ms-2 bg-primary txt-theme-aware w-25"
                      >
                        {v_gamepad_button_types.map((type, idx) => (
                          <option key={idx} value={type}>
                            {type}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        ) : (
          <p>No gamepads detected</p>
        )}
        {conflicts.length > 0 && (
          <div className="alert alert-warning py-1 px-2 mt-2" role="alert">
            <strong>Conflicts:</strong>
            <ul className="mb-0 ps-3">
              {conflicts.map((c, idx) => <li key={idx}>{c}</li>)}
            </ul>
          </div>
        )}
        {paramRows.length > 0 && (
          <div className="mt-2">
            <h5>Action parameters</h5>
            <div className="d-flex flex-wrap gap-3">
              {paramRows.map((row) => {
                const schema = row.action.paramsSchema[row.paramKey] || {};
                const current = row.binding.params !== null && typeof row.binding.params === 'object'
                  ? row.binding.params[row.paramKey] : undefined;
                const display = (schema.type === 'object') ? JSON.stringify(current) : (current === undefined ? '' : current);
                return (
                  <div key={`${row.page}-${row.index}-${row.paramKey}`} className="d-flex align-items-center">
                    <label className="me-1 small font-monospace">
                      {row.action.label} p{row.page} b{row.index} {schema.label || row.paramKey}{schema.required ? ' *' : ''}:
                    </label>
                    <input
                      type="text"
                      className="form-control form-control-sm"
                      style={{ width: '12em' }}
                      value={display}
                      onChange={(e) => this.fn_updateButtonParam(row.index, row.paramKey, e.target.value, row.page)}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {this.state.dryRun && (
          <div className="mt-2">
            <h5>Dry-run log</h5>
            <div className="border rounded p-2 font-monospace small" style={{ maxHeight: '10em', overflowY: 'auto' }}>
              {this.state.dryRunLogs.length === 0 && <div className="text-muted">No actions yet - press a bound button.</div>}
              {this.state.dryRunLogs.map((line, idx) => <div key={idx}>{line}</div>)}
            </div>
          </div>
        )}
        <div className="d-flex justify-content-center mt-3">
          <img
            src={`/images/mode${currentMode}.png`}
            alt={`Mode ${currentMode}`}
            className="rounded-3 img-fluid"
            style={{ maxHeight: '300px' }}
          />
        </div>
      </div>
    );
  }
}