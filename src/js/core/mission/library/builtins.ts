/**
 * TASK-P6-04 — the built-in template set. Each *.template.json in this
 * folder is a de.template/1 document shipped with the webclient; they
 * are validated once (fn_builtinTemplates) and the golden test in
 * test/library.test.ts keeps each one insertable, valid, verified and
 * compilable with its default parameters.
 *
 * Pure module — the JSON imports are plain data; no DOM, no session.
 */

import { fn_validateTemplate } from './template';
import type { DeTemplate } from './templateTypes';

// mission built-ins
import tpl_lawnmower_search from './lawnmower_search.template.json';
import tpl_expanding_square from './expanding_square.template.json';
import tpl_orbit_point from './orbit_point.template.json';
import tpl_deliver_point from './deliver_point.template.json';
import tpl_relay_hold from './relay_hold.template.json';
import tpl_sdr_mast_watch from './sdr_mast_watch.template.json';
import tpl_camera_mast_watch from './camera_mast_watch.template.json';
import tpl_wait_for_team from './wait_for_team.template.json';
import tpl_sector_scan from './sector_scan.template.json';
import tpl_orbit_target from './orbit_target.template.json';
// operation built-ins
import tpl_op_sar_forest from './op_sar_forest.template.json';
import tpl_op_perimeter_patrol from './op_perimeter_patrol.template.json';
import tpl_op_rf_hunt from './op_rf_hunt.template.json';
import tpl_op_survey_solo from './op_survey_solo.template.json';

const C_BUILTIN_DOCS: unknown[] = [
    tpl_lawnmower_search,
    tpl_expanding_square,
    tpl_orbit_point,
    tpl_deliver_point,
    tpl_relay_hold,
    tpl_sdr_mast_watch,
    tpl_camera_mast_watch,
    tpl_wait_for_team,
    tpl_sector_scan,
    tpl_orbit_target,
    tpl_op_sar_forest,
    tpl_op_perimeter_patrol,
    tpl_op_rf_hunt,
    tpl_op_survey_solo,
];

export interface BuiltinTemplate {
    tpl: DeTemplate;
    /** validation diagnostics of the shipped document — [] in a good build. */
    errors: { path: string; message: string }[];
    warnings: { path: string; message: string }[];
}

let m_cache: BuiltinTemplate[] | null = null;

/**
 * The shipped templates, validated once and cached. A malformed file is
 * kept in the list with its errors (the test fails on it) instead of
 * throwing at import time — a broken built-in must never break the app.
 */
export function fn_builtinTemplates(): BuiltinTemplate[] {
    if (m_cache === null) {
        m_cache = C_BUILTIN_DOCS.map((doc) => {
            const v = fn_validateTemplate(doc);
            return {
                tpl: (v.template ?? (doc as DeTemplate)),
                errors: v.errors,
                warnings: v.warnings,
            };
        });
    }
    return m_cache;
}
