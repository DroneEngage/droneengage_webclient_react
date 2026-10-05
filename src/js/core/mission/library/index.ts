/**
 * TASK-P6-04 — the template library's public surface.
 *
 *   templateTypes.ts — de.template/1 document types + constants
 *   template.ts      — validation, param defaults, whole-value
 *                      substitution, save-as-template helpers
 *   library.ts       — insert/merge: fn_insertMissionTemplate,
 *                      fn_newOperationFromTemplate, fn_templateFits,
 *                      fn_templateSearch
 *   builtins.ts      — the shipped *.template.json set
 *
 * Pure module — everything here is safe for Jest and Web Workers.
 */

export {
    TEMPLATE_SCHEMA_ID, TEMPLATE_FILE_TYPE, OP_SCHEMA_ID, TEMPLATE_IMPLICIT_PARAMS,
    type DeTemplate, type TemplateKind, type TemplateParam, type TemplateParamType,
    type TemplateTrace,
} from './templateTypes';

export {
    fn_validateTemplate, fn_templateDefaults, fn_substituteTemplate,
    fn_scanPlaceholders, fn_leafFields, fn_getPath, fn_makeTemplateDoc,
    fn_templateNeeds, fn_checkParamValue,
    type TemplateValidation, type SubstituteResult, type TemplateScan,
    type LeafField, type MakeTemplateOpts,
} from './template';

export {
    fn_insertMissionTemplate, fn_newOperationFromTemplate,
    fn_templateFits, fn_templateSearch, fn_freeId,
    type InsertOpts, type MissionInsertResult, type OperationInsertResult,
    type TemplateFit, type TemplateFitReason, type TemplateFitTarget,
} from './library';

export { fn_builtinTemplates, type BuiltinTemplate } from './builtins';
