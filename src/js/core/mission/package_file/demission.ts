/**
 * MP-0338 (MR-D1) — the .demission package.
 *
 * The portable "a mission, described for a fleet that is not yours":
 * a store-only zip carrying
 *   operation.json       the de.operation/2 doc verbatim ('@name'
 *                        place refs, '$input' refs — never resolved)
 *   requirements.json    the derived de.requirements/1 sheet (MR-A2)
 *   REQUIREMENTS.md      the readable render of it (MR-A4)
 *   site_template.json   a de.site/1 skeleton — place names/kinds/
 *                        hints ONLY; geometry is the recipient's to
 *                        draw (coordinates never ship)
 *   README.txt           what the package is and how to open it
 *
 * The requirements sheet is MATERIALIZED here — derived, never stored
 * in the op (MP-0329). Reading back returns the parsed op + sheet so
 * the import dialog (MR-D2) can show fit before anything loads.
 *
 * Pure module — no DOM, no network, no clock.
 */

import type { Operation, Place } from '../types';
import { fn_deriveRequirements, type RequirementsSheet } from '../requirements/requirements';
import { fn_renderRequirements } from '../requirements/render';
import { fn_zipStore, fn_zipRead, type ZipEntry } from './zipStore';
import { fn_serializeSite, type Site } from '../places/siteFile';

export const DEMISSION_EXT = '.demission';

export interface DemissionRead {
    ok: boolean;
    operation?: Operation;
    requirements?: RequirementsSheet;
    /** the readable sheet, verbatim from the package. */
    requirementsMd?: string;
    siteTemplate?: Site;
    errors: string[];
}

/**
 * The site skeleton: op.places declarations minus every geometry key —
 * a de.site/1 doc whose places are names/kinds/hints only. It is NOT
 * meant to pass fn_parseSite (geometry is required there on purpose);
 * the import flow draws it.
 */
export function fn_siteTemplate(p_op: Operation): Site {
    const c_places: Site['places'] = {};
    for (const [c_name, c_p] of Object.entries(p_op.places ?? {})) {
        const c_place = c_p as Place;
        c_places[c_name] = {
            type: c_place.type,
            ...(c_place.hint !== undefined ? { hint: c_place.hint } : {}),
        };
    }
    return { site: `${p_op.op}_site`, places: c_places };
}

const fn_readme = (p_op: Operation): string => `DroneEngage mission package (.demission)
=========================================

Operation: ${p_op.op}
${p_op.comment !== undefined ? `\n${p_op.comment}\n` : ''}
This package describes a mission WITHOUT knowing your fleet. Read
REQUIREMENTS.md — it lists the units to field, the places to draw and
the operator duties. requirements.json is the same sheet
machine-readable; site_template.json is the place list with no
coordinates — draw them in the WebClient places panel after import.

Nothing flies until you bind the roles to YOUR units, verify and
approve the deploy.

Files:
- operation.json        the mission (de.operation/2)
- requirements.json     what the mission needs (de.requirements/1)
- REQUIREMENTS.md       the same, readable
- site_template.json    the places to draw (de.site/1, no geometry)
`;

/**
 * The package's entry list (test-visible; fn_writeDemission zips it).
 * `p_ctx` forwards the verifier context into the derive — bound
 * airframe/home data makes the sheet's limits concrete.
 */
export function fn_demissionEntries(
    p_op: Operation,
    p_ctx?: Parameters<typeof fn_deriveRequirements>[1],
): ZipEntry[] {
    const c_sheet = fn_deriveRequirements(p_op, p_ctx);
    return [
        { name: 'README.txt', text: fn_readme(p_op) },
        { name: 'operation.json', text: `${JSON.stringify(p_op, null, 2)}\n` },
        { name: 'requirements.json', text: `${JSON.stringify(c_sheet, null, 2)}\n` },
        { name: 'REQUIREMENTS.md', text: fn_renderRequirements(c_sheet) },
        { name: 'site_template.json', text: fn_serializeSite(fn_siteTemplate(p_op)) },
    ];
}

/** Write a .demission package — a deterministic store-only zip. */
export function fn_writeDemission(
    p_op: Operation,
    p_ctx?: Parameters<typeof fn_deriveRequirements>[1],
): Uint8Array {
    return fn_zipStore(fn_demissionEntries(p_op, p_ctx));
}

/**
 * Read a .demission package. Reports every problem; `ok` means the
 * zip parsed, the operation and the requirements sheet were present
 * and JSON-parseable — operation VALIDATION is the caller's (the
 * normal import flow runs it).
 */
export function fn_readDemission(p_bytes: Uint8Array): DemissionRead {
    const c_errors: string[] = [];
    const c_zip = fn_zipRead(p_bytes);
    c_errors.push(...c_zip.errors);
    if (c_zip.entries.length === 0) {
        return { ok: false, errors: [...c_errors, 'no entries in the package'] };
    }

    const c_dec = new TextDecoder();
    const c_byName = new Map(c_zip.entries.map((e) => [e.name, e]));
    const c_out: DemissionRead = { ok: false, errors: c_errors };

    const c_opEntry = c_byName.get('operation.json');
    if (c_opEntry === undefined) {
        c_errors.push('operation.json missing — not a .demission package');
    } else {
        try {
            c_out.operation = JSON.parse(c_dec.decode(c_opEntry.bytes)) as Operation;
        } catch (e) {
            c_errors.push(`operation.json does not parse: ${String(e)}`);
        }
    }

    const c_reqEntry = c_byName.get('requirements.json');
    if (c_reqEntry !== undefined) {
        try {
            c_out.requirements = JSON.parse(c_dec.decode(c_reqEntry.bytes)) as RequirementsSheet;
        } catch (e) {
            c_errors.push(`requirements.json does not parse: ${String(e)}`);
        }
    }

    const c_mdEntry = c_byName.get('REQUIREMENTS.md');
    if (c_mdEntry !== undefined) {
        c_out.requirementsMd = c_dec.decode(c_mdEntry.bytes);
    }

    const c_siteEntry = c_byName.get('site_template.json');
    if (c_siteEntry !== undefined) {
        try {
            const c_siteDoc = JSON.parse(c_dec.decode(c_siteEntry.bytes)) as {
                site?: string; places?: Site['places'];
            };
            c_out.siteTemplate = {
                ...(c_siteDoc.site !== undefined ? { site: c_siteDoc.site } : {}),
                places: c_siteDoc.places ?? {},
            };
        } catch (e) {
            c_errors.push(`site_template.json does not parse: ${String(e)}`);
        }
    }

    c_out.ok = c_errors.length === 0 && c_out.operation !== undefined;
    return c_out;
}
