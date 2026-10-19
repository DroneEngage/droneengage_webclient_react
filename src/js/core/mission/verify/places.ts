/**
 * MP-0309 (AIM-D4a) — the authoring/deploy gate rules for named places
 * and AI assumptions.
 *
 *   PLC-001  unbound place (error) — every declaration that has no
 *            confirmed geometry yet, or is an explicit placeholder,
 *            blocks deploy. The validator stays silent about
 *            unreferenced unbound declarations (they are a normal
 *            authoring state right after an AI import); the deploy gate
 *            is where they must surface (D2b: missing places import as
 *            placeholders the user must place before deploy).
 *   PLC-002  place moved (warning + ack) — a declaration whose
 *            bound_hash no longer matches its current geometry moved
 *            since it was bound; the operator confirms (or rebinds)
 *            before deploy. Mirrors the resolve pass's moved-place
 *            warning at authoring time.
 *   ASM-001  AI assumption (warning + ack) — every entry of the
 *            op-level `assumptions` list is one acknowledgement gate:
 *            the operator must ack each assumption an LLM author made
 *            (MP-0297) before the operation may deploy (D4b renders
 *            the acks in the wizard).
 *
 * All three are 'op' rules on the AUTHORED document — the resolve pass
 * strips places/assumptions before compile, so they never reach the
 * wire and no package-level twin exists by design.
 *
 * Pure module — no DOM, no network, no clock.
 */

import { fn_registerRule } from './registry';
import { fn_placeGeometry, fn_placeBoundHash } from '../places/places';
import type { Operation, Place } from '../types';

export const PLC_UNBOUND_RULE = 'PLC-001';
export const PLC_MOVED_RULE = 'PLC-002';
export const ASM_ACK_RULE = 'ASM-001';

fn_registerRule({
    id: PLC_UNBOUND_RULE,
    title: 'unbound place blocks deploy',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [name, decl] of Object.entries(op.places ?? {}) as [string, Place][]) {
            if (decl === null || typeof decl !== 'object') continue;   // validator owns malformed
            const c_isPlaceholder = decl.placeholder === true;
            const c_bound = fn_placeGeometry(decl) !== null;
            if (c_bound && !c_isPlaceholder) continue;
            emit({
                sev: 'error',
                path: `places.${name}`,
                msg: c_isPlaceholder
                    ? `place '@${name}' is an unbound placeholder — draw or bind it before deploy`
                    : `place '@${name}' has no confirmed geometry — draw or bind it before deploy`,
                data: { place: name, placeholder: c_isPlaceholder },
            });
        }
    },
});

fn_registerRule({
    id: PLC_MOVED_RULE,
    title: 'place moved since it was bound',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [name, decl] of Object.entries(op.places ?? {}) as [string, Place][]) {
            if (decl === null || typeof decl !== 'object') continue;
            if (decl.placeholder === true) continue;             // PLC-001 owns it
            if (typeof decl.bound_hash !== 'string') continue;  // never stamped — nothing to compare
            const c_cur = fn_placeBoundHash(decl);
            if (c_cur === null || c_cur === decl.bound_hash) continue;
            emit({
                sev: 'warning',
                path: `places.${name}`,
                msg: `place '@${name}' moved since it was bound — confirm the new geometry before deploy`,
                data: { place: name, bound_hash: decl.bound_hash, current_hash: c_cur },
            });
        }
    },
});

fn_registerRule({
    id: ASM_ACK_RULE,
    title: 'AI assumption needs an acknowledgement',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const c_list = Array.isArray(op.assumptions) ? op.assumptions : [];
        for (let i = 0; i < c_list.length; ++i) {
            const a = c_list[i];
            if (a === null || typeof a !== 'object') continue;   // validator owns malformed
            emit({
                sev: 'warning',
                path: `assumptions[${i}]`,
                msg: `AI assumption '${a.id}': ${a.text} — acknowledge before deploy`,
                data: { id: a.id },
            });
        }
    },
});
