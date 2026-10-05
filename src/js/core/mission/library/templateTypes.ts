/**
 * TASK-P6-04 — de.template/1 types: the library's template document.
 *
 * A template is either a mission body (inserted into a role of the
 * loaded operation) or a whole operation body (the "new operation from
 * template" action). `{{name}}` placeholders inside `body` are
 * template-time substitutions done by the GCS on insert — only a whole
 * string value equal to "{{name}}" is replaced, so the substituted type
 * is the parameter's declared type (the 4B "no interpolation" rule
 * carried to authoring time).
 *
 * Pure types + constants only — no DOM, no runtime dependencies.
 */

import type { EventDecl, RoleCount, VehicleType } from '../types';

export const TEMPLATE_SCHEMA_ID = 'de.template/1';
export const TEMPLATE_FILE_TYPE = 'de_template';
export const OP_SCHEMA_ID = 'de.operation/2';

export type TemplateKind = 'mission' | 'operation';

export type TemplateParamType = 'number' | 'string' | 'boolean' | 'enum' | 'geo' | 'poly';

/**
 * One declared template parameter. `default` fills the insert form; a
 * parameter without a default is required at insert time. `min`/`max`
 * bound numbers; `values` holds the enum options ('enum' type); `label`
 * is the form caption.
 */
export interface TemplateParam {
    type: TemplateParamType;
    /** typed default — also the golden-test value. */
    default?: unknown;
    min?: number;
    max?: number;
    /** 'enum' only — the allowed values. */
    values?: (string | number | boolean)[];
    label?: string;
    /** form placeholder / helper text. */
    hint?: string;
}

/**
 * The implicit bindings a mission template may reference with
 * `{{name}}` without declaring it under `params`: `role` resolves to
 * the insertion role's name (barrier terms wait `from` a role that must
 * exist — the target role always does). Declaring `role` under `params`
 * on a mission template is an error — it would shadow the implicit one.
 */
export const TEMPLATE_IMPLICIT_PARAMS: ReadonlySet<string> = new Set(['role']);

/**
 * The traceability stamp written onto an inserted mission's `meta`
 * (template_id + the template's version at insert time).
 */
export interface TemplateTrace {
    template_id: string;
    ver: number;
}

export interface DeTemplate {
    fileType: 'de_template';
    schema: 'de.template/1';
    kind: TemplateKind;
    /** template id — also the default mission/op name on insert. */
    id: string;
    title: string;
    desc?: string;
    tags?: string[];
    /** minimum operation schema the body needs ('de.operation/2'). */
    min_schema?: string;
    /** capability namespaces the body uses ('sdr', 'camera', …). */
    needs?: string[];
    /** kind 'mission': suggested target role vehicle class. */
    vehicle?: VehicleType;
    /** kind 'mission': suggested target role name (created if absent). */
    role?: string;
    /** kind 'mission': the created role's count (default 1). */
    count?: RoleCount;
    /** user-template version (meta.ver on the cloud row); 1 when absent. */
    ver?: number;
    /** kind 'mission': events the insert merges into op.events. */
    events?: Record<string, EventDecl>;
    params?: Record<string, TemplateParam>;
    /** mission object (kind 'mission') or a whole operation document. */
    body: unknown;
}
