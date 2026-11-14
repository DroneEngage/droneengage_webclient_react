import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

// Import your translation files (create these based on your HTML example)

import enTranslation from '../locales/en/translation.json';
import esTranslation from '../locales/es/translation.json';
import ruTranslation from '../locales/ru/translation.json';
import arTranslation from '../locales/ar/translation.json';
import frTranslation from '../locales/fr/translation.json';

import enUnitBar from '../locales/en/unitBar.json';
import esUnitBar from '../locales/es/unitBar.json';
import ruUnitBar from '../locales/ru/unitBar.json';
import arUnitBar from '../locales/ar/unitBar.json';
import frUnitBar from '../locales/fr/unitBar.json';

import enHome from '../locales/en/home_js.json';
import esHome from '../locales/es/home_js.json';
import ruHome from '../locales/ru/home_js.json';
import arHome from '../locales/ar/home_js.json';
import frHome from '../locales/fr/home_js.json';

import en_jsc_unit_control_imu from '../locales/en/jsc_unit_control_imu.json';
import es_jsc_unit_control_imu from '../locales/es/jsc_unit_control_imu.json';
import ru_jsc_unit_control_imu from '../locales/ru/jsc_unit_control_imu.json';
import ar_jsc_unit_control_imu from '../locales/ar/jsc_unit_control_imu.json';
import fr_jsc_unit_control_imu from '../locales/fr/jsc_unit_control_imu.json';

import en_jsc_ctrlLayoutControl from '../locales/en/jsc_ctrlLayoutControl.json';
import es_jsc_ctrlLayoutControl from '../locales/es/jsc_ctrlLayoutControl.json';
import ru_jsc_ctrlLayoutControl from '../locales/ru/jsc_ctrlLayoutControl.json';
import ar_jsc_ctrlLayoutControl from '../locales/ar/jsc_ctrlLayoutControl.json';
import fr_jsc_ctrlLayoutControl from '../locales/fr/jsc_ctrlLayoutControl.json';


import en_jsc_ctrl_udp_proxy_telemetry from '../locales/en/jsc_ctrl_udp_proxy_telemetry.json';
import es_jsc_ctrl_udp_proxy_telemetry from '../locales/es/jsc_ctrl_udp_proxy_telemetry.json';
import ru_jsc_ctrl_udp_proxy_telemetry from '../locales/ru/jsc_ctrl_udp_proxy_telemetry.json';
import ar_jsc_ctrl_udp_proxy_telemetry from '../locales/ar/jsc_ctrl_udp_proxy_telemetry.json';
import fr_jsc_ctrl_udp_proxy_telemetry from '../locales/fr/jsc_ctrl_udp_proxy_telemetry.json';

import en_jsc_ctrl_gnss_inject_status from '../locales/en/jsc_ctrl_gnss_inject_status.json';
import es_jsc_ctrl_gnss_inject_status from '../locales/es/jsc_ctrl_gnss_inject_status.json';
import ru_jsc_ctrl_gnss_inject_status from '../locales/ru/jsc_ctrl_gnss_inject_status.json';
import ar_jsc_ctrl_gnss_inject_status from '../locales/ar/jsc_ctrl_gnss_inject_status.json';
import fr_jsc_ctrl_gnss_inject_status from '../locales/fr/jsc_ctrl_gnss_inject_status.json';

import en_jsc_ctrl_swarm from '../locales/en/jsc_ctrl_swarm.json';
import es_jsc_ctrl_swarm from '../locales/es/jsc_ctrl_swarm.json';
import ru_jsc_ctrl_swarm from '../locales/ru/jsc_ctrl_swarm.json';
import ar_jsc_ctrl_swarm from '../locales/ar/jsc_ctrl_swarm.json';
import fr_jsc_ctrl_swarm from '../locales/fr/jsc_ctrl_swarm.json';

import en_jsc_ctrl_depilot from '../locales/en/jsc_ctrl_depilot.json';
import es_jsc_ctrl_depilot from '../locales/es/jsc_ctrl_depilot.json';
import ru_jsc_ctrl_depilot from '../locales/ru/jsc_ctrl_depilot.json';
import ar_jsc_ctrl_depilot from '../locales/ar/jsc_ctrl_depilot.json';
import fr_jsc_ctrl_depilot from '../locales/fr/jsc_ctrl_depilot.json';

import en_jsc_global_settings from '../locales/en/jsc_global_settings.json';
import es_jsc_global_settings from '../locales/es/jsc_global_settings.json';
import ru_jsc_global_settings from '../locales/ru/jsc_global_settings.json';
import ar_jsc_global_settings from '../locales/ar/jsc_global_settings.json';
import fr_jsc_global_settings from '../locales/fr/jsc_global_settings.json';

import en_jsc_viewLinkGimbalControl from '../locales/en/jsc_viewLinkGimbalControl.json';
import es_jsc_viewLinkGimbalControl from '../locales/es/jsc_viewLinkGimbalControl.json';
import ru_jsc_viewLinkGimbalControl from '../locales/ru/jsc_viewLinkGimbalControl.json';
import ar_jsc_viewLinkGimbalControl from '../locales/ar/jsc_viewLinkGimbalControl.json';
import fr_jsc_viewLinkGimbalControl from '../locales/fr/jsc_viewLinkGimbalControl.json';

import en_jsc_ctrl_tracker_ai_list from '../locales/en/jsc_ctrl_tracker_ai_list.json';
import es_jsc_ctrl_tracker_ai_list from '../locales/es/jsc_ctrl_tracker_ai_list.json';
import ru_jsc_ctrl_tracker_ai_list from '../locales/ru/jsc_ctrl_tracker_ai_list.json';
import ar_jsc_ctrl_tracker_ai_list from '../locales/ar/jsc_ctrl_tracker_ai_list.json';
import fr_jsc_ctrl_tracker_ai_list from '../locales/fr/jsc_ctrl_tracker_ai_list.json';

import en_jsc_ctrl_supervisor from '../locales/en/jsc_ctrl_supervisor.json';
import es_jsc_ctrl_supervisor from '../locales/es/jsc_ctrl_supervisor.json';
import ru_jsc_ctrl_supervisor from '../locales/ru/jsc_ctrl_supervisor.json';
import ar_jsc_ctrl_supervisor from '../locales/ar/jsc_ctrl_supervisor.json';
import fr_jsc_ctrl_supervisor from '../locales/fr/jsc_ctrl_supervisor.json';

import en_jsc_cap_param_form from '../locales/en/jsc_cap_param_form.json';
import es_jsc_cap_param_form from '../locales/es/jsc_cap_param_form.json';
import ru_jsc_cap_param_form from '../locales/ru/jsc_cap_param_form.json';
import ar_jsc_cap_param_form from '../locales/ar/jsc_cap_param_form.json';
import fr_jsc_cap_param_form from '../locales/fr/jsc_cap_param_form.json';

import en_jsc_op_deploy from '../locales/en/jsc_op_deploy.json';
import es_jsc_op_deploy from '../locales/es/jsc_op_deploy.json';
import ru_jsc_op_deploy from '../locales/ru/jsc_op_deploy.json';
import ar_jsc_op_deploy from '../locales/ar/jsc_op_deploy.json';
import fr_jsc_op_deploy from '../locales/fr/jsc_op_deploy.json';

import en_jsc_operation_panel from '../locales/en/jsc_operation_panel.json';
import es_jsc_operation_panel from '../locales/es/jsc_operation_panel.json';
import ru_jsc_operation_panel from '../locales/ru/jsc_operation_panel.json';
import ar_jsc_operation_panel from '../locales/ar/jsc_operation_panel.json';
import fr_jsc_operation_panel from '../locales/fr/jsc_operation_panel.json';

import en_jsc_approval_queue from '../locales/en/jsc_approval_queue.json';
import es_jsc_approval_queue from '../locales/es/jsc_approval_queue.json';
import ru_jsc_approval_queue from '../locales/ru/jsc_approval_queue.json';
import ar_jsc_approval_queue from '../locales/ar/jsc_approval_queue.json';
import fr_jsc_approval_queue from '../locales/fr/jsc_approval_queue.json';

import en_jsc_op_verify from '../locales/en/jsc_op_verify.json';
import es_jsc_op_verify from '../locales/es/jsc_op_verify.json';
import ru_jsc_op_verify from '../locales/ru/jsc_op_verify.json';
import ar_jsc_op_verify from '../locales/ar/jsc_op_verify.json';
import fr_jsc_op_verify from '../locales/fr/jsc_op_verify.json';

import en_jsc_op_workspace from '../locales/en/jsc_op_workspace.json';
import es_jsc_op_workspace from '../locales/es/jsc_op_workspace.json';
import ru_jsc_op_workspace from '../locales/ru/jsc_op_workspace.json';
import ar_jsc_op_workspace from '../locales/ar/jsc_op_workspace.json';
import fr_jsc_op_workspace from '../locales/fr/jsc_op_workspace.json';


i18n
  .use(initReactI18next)
  .use(LanguageDetector)
  .init({
    resources: {
      en: {
        translation: enTranslation,
        unitBar: enUnitBar,
        home: enHome,
        ctrlLayout: en_jsc_ctrlLayoutControl,
        unit_control_imu: en_jsc_unit_control_imu,
        udpProxyTelemetry: en_jsc_ctrl_udp_proxy_telemetry,
        gnssInjectStatus: en_jsc_ctrl_gnss_inject_status,
        swarmCtrl: en_jsc_ctrl_swarm,
        depilotCtrl: en_jsc_ctrl_depilot,
        globalSettings: en_jsc_global_settings,
        viewLinkGimbalControl: en_jsc_viewLinkGimbalControl,
        trackerAIList: en_jsc_ctrl_tracker_ai_list,
        supervisorCtrl: en_jsc_ctrl_supervisor,
        capForm: en_jsc_cap_param_form,
        opDeploy: en_jsc_op_deploy,
        opPanel: en_jsc_operation_panel,
        approvalQueue: en_jsc_approval_queue,
        opVerify: en_jsc_op_verify,
        opWorkspace: en_jsc_op_workspace
      },
      es: {
        translation: esTranslation,
        unitBar: esUnitBar,
        home: esHome,
        ctrlLayout: es_jsc_ctrlLayoutControl,
        unit_control_imu: es_jsc_unit_control_imu,
        udpProxyTelemetry: es_jsc_ctrl_udp_proxy_telemetry,
        gnssInjectStatus: es_jsc_ctrl_gnss_inject_status,
        swarmCtrl: es_jsc_ctrl_swarm,
        depilotCtrl: es_jsc_ctrl_depilot,
        globalSettings: es_jsc_global_settings,
        viewLinkGimbalControl: es_jsc_viewLinkGimbalControl,
        trackerAIList: es_jsc_ctrl_tracker_ai_list,
        supervisorCtrl: es_jsc_ctrl_supervisor,
        capForm: es_jsc_cap_param_form,
        opDeploy: es_jsc_op_deploy,
        opPanel: es_jsc_operation_panel,
        approvalQueue: es_jsc_approval_queue,
        opVerify: es_jsc_op_verify,
        opWorkspace: es_jsc_op_workspace
      },
      ar: {
        translation: arTranslation,
        unitBar: arUnitBar,
        home: arHome,
        ctrlLayout: ar_jsc_ctrlLayoutControl,
        unit_control_imu: ar_jsc_unit_control_imu,
        udpProxyTelemetry: ar_jsc_ctrl_udp_proxy_telemetry,
        gnssInjectStatus: ar_jsc_ctrl_gnss_inject_status,
        swarmCtrl: ar_jsc_ctrl_swarm,
        depilotCtrl: ar_jsc_ctrl_depilot,
        globalSettings: ar_jsc_global_settings,
        viewLinkGimbalControl: ar_jsc_viewLinkGimbalControl,
        trackerAIList: ar_jsc_ctrl_tracker_ai_list,
        supervisorCtrl: ar_jsc_ctrl_supervisor,
        capForm: ar_jsc_cap_param_form,
        opDeploy: ar_jsc_op_deploy,
        opPanel: ar_jsc_operation_panel,
        approvalQueue: ar_jsc_approval_queue,
        opVerify: ar_jsc_op_verify,
        opWorkspace: ar_jsc_op_workspace
      },
      fr: {
        translation: frTranslation,
        unitBar: frUnitBar,
        home: frHome,
        ctrlLayout: fr_jsc_ctrlLayoutControl,
        unit_control_imu: fr_jsc_unit_control_imu,
        udpProxyTelemetry: fr_jsc_ctrl_udp_proxy_telemetry,
        gnssInjectStatus: fr_jsc_ctrl_gnss_inject_status,
        swarmCtrl: fr_jsc_ctrl_swarm,
        depilotCtrl: fr_jsc_ctrl_depilot,
        globalSettings: fr_jsc_global_settings,
        viewLinkGimbalControl: fr_jsc_viewLinkGimbalControl,
        trackerAIList: fr_jsc_ctrl_tracker_ai_list,
        supervisorCtrl: fr_jsc_ctrl_supervisor,
        capForm: fr_jsc_cap_param_form,
        opDeploy: fr_jsc_op_deploy,
        opPanel: fr_jsc_operation_panel,
        approvalQueue: fr_jsc_approval_queue,
        opVerify: fr_jsc_op_verify,
        opWorkspace: fr_jsc_op_workspace
      },
      ru: {
        translation: ruTranslation,
        unitBar: ruUnitBar,
        home: ruHome,
        ctrlLayout: ru_jsc_ctrlLayoutControl,
        unit_control_imu: ru_jsc_unit_control_imu,
        udpProxyTelemetry: ru_jsc_ctrl_udp_proxy_telemetry,
        gnssInjectStatus: ru_jsc_ctrl_gnss_inject_status,
        swarmCtrl: ru_jsc_ctrl_swarm,
        depilotCtrl: ru_jsc_ctrl_depilot,
        globalSettings: ru_jsc_global_settings,
        viewLinkGimbalControl: ru_jsc_viewLinkGimbalControl,
        trackerAIList: ru_jsc_ctrl_tracker_ai_list,
        supervisorCtrl: ru_jsc_ctrl_supervisor,
        capForm: ru_jsc_cap_param_form,
        opDeploy: ru_jsc_op_deploy,
        opPanel: ru_jsc_operation_panel,
        approvalQueue: ru_jsc_approval_queue,
        opVerify: ru_jsc_op_verify,
        opWorkspace: ru_jsc_op_workspace
      },
    },
    fallbackLng: 'en', // Default to English
    interpolation: { escapeValue: false }, // React handles escaping
    detection: {
      order: ['localStorage', 'navigator'], // Persist in localStorage, detect from browser
      caches: ['localStorage'],
    },
  });

export default i18n;