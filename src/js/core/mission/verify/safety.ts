/**
 * TASK-P5-03 — safety rules (P5-S3): the invariants the vehicle relies
 * on, re-checked twice.
 *
 * Package level (defence in depth — the validator/compiler owns the
 * same rules at authoring time; here the COMPILED package is re-checked
 * so a compiler bug or a hand-edited package can never slip through):
 *
 *   SAF-001  error   every gate.hold/branch.hold row carries timeout>0
 *                    and an on_timeout; every sensor do/gate/branch step
 *                    carries timeout>0.
 *   SAF-002  error   every flight segment ends with the three end rows
 *                    (end.hold -> end.contingency -> end.guard) in order.
 *   SAF-003  error   no resume/activation target is a *.hold row
 *                    (Phase-2 D6) — targets are NAV-ish rows or the
 *                    end.hold park (standby / sensor-lane exits).
 *   SAF-004  error   pkg.hash matches the canonical bytes; pkg.schema
 *                    matches the package's features (2 / 2.1 / 2.2 / 2.3).
 *   SAF-005  error   a 'static' package has fc_items: [] and no
 *                    manifest rows.
 *   SAF-021  error   payload.* in a compiled sensor mission (4B rule B1
 *                    re-checked — the op-level validator gate means the
 *                    check can only ever fire on the package).
 *
 * Operation level:
 *
 *   SAF-020  error   a physical action (payload.*, or the activation of
 *                    a 'start: ground' role's template = a launch) with
 *                    approval 'auto' — downgraded to warning when
 *                    op.params.allow_auto_physical is true (the flag
 *                    itself warns).
 *   SAF-022  warning a flying role without a battery_low / comm_lost /
 *                    geofence handler (one finding per missing key;
 *                    geofence is info when the op has no fences).
 *   SAF-023  warning a fleet operation with peer barriers (cond terms
 *                    with `from`) and no peer_lost handler.
 *   SAF-024  warning a plane role's end_backstop.then 'land' (land
 *                    anywhere) or an end-hold longer than 600 s.
 *   SAF-025  warning a 'guided' step without guided limits (P1F-04
 *                    follow-up — no DO_GUIDED_LIMITS backstop).
 *
 * Pure module — no DOM, no network, no clock, no mutation of the input.
 */

import { fn_packageHash } from '../packageHash';
import { fn_registerRule } from './registry';
import type {
    Mission, Operation, Package, StepAction, Step,
} from '../types';
import type { Severity } from './types';

/* ------------------------------------------------------------------ *
 *  Rule ids                                                           *
 * ------------------------------------------------------------------ */

export const SAF_TIMEOUT_RULE = 'SAF-001';
export const SAF_END_ROWS_RULE = 'SAF-002';
export const SAF_HOLD_TARGET_RULE = 'SAF-003';
export const SAF_HASH_SCHEMA_RULE = 'SAF-004';
export const SAF_STATIC_PKG_RULE = 'SAF-005';
export const SAF_PHYSICAL_RULE = 'SAF-020';
export const SAF_SENSOR_PAYLOAD_RULE = 'SAF-021';
export const SAF_HANDLERS_RULE = 'SAF-022';
export const SAF_PEER_LOST_RULE = 'SAF-023';
export const SAF_PLANE_BACKSTOP_RULE = 'SAF-024';
export const SAF_GUIDED_RULE = 'SAF-025';

/** SAF-024 — a plane's hold before the FC backstop, seconds. */
const PLANE_HOLD_MAX_S = 600;

/** manifest-row kinds a resume/activation target may legitimately be. */
const RE_TARGET_KIND = /^(nav\.|set\.|gate\.approach|branch\.approach|end\.hold)/;

/* ------------------------------------------------------------------ *
 *  Package level — defence-in-depth re-checks                          *
 * ------------------------------------------------------------------ */

/** SAF-001 — every hold row and sensor step carries a positive timeout. */
fn_registerRule({
    id: SAF_TIMEOUT_RULE,
    title: 'every hold has a bounded timeout',
    level: 'package',
    run(input, ctx, emit) {
        const pkg = input as Package;
        (pkg.manifest ?? []).forEach((row, i) => {
            if (row.kind !== 'gate.hold' && row.kind !== 'branch.hold') return;
            const path = `manifest[${i}]`;
            if (typeof row.timeout !== 'number' || !(row.timeout > 0)) {
                emit({
                    sev: 'error', path: `${path}.timeout`,
                    msg: `${row.kind} row (mission '${row.mission}', step '${row.step}') has ` +
                         `timeout ${JSON.stringify(row.timeout)} — the FC hold is unbounded`,
                });
            }
            if (typeof row.on_timeout !== 'string' || row.on_timeout === '') {
                emit({
                    sev: 'error', path: `${path}.on_timeout`,
                    msg: `${row.kind} row (mission '${row.mission}', step '${row.step}') has ` +
                         'no on_timeout policy',
                });
            }
        });
        for (const [mid, m] of Object.entries(pkg.missions ?? {})) {
            if (!('sensor' in m)) continue;
            m.steps.forEach((s, i) => {
                if (s.k !== 'do' && s.k !== 'gate' && s.k !== 'branch') return;
                if (typeof s.timeout === 'number' && s.timeout > 0) return;
                emit({
                    sev: 'error', path: `missions.${mid}.steps[${i}].timeout`,
                    where: { mission: mid, step: s.id },
                    msg: `sensor ${s.k} step '${s.id}' of mission '${mid}' has ` +
                         `timeout ${JSON.stringify(s.timeout)} — it must be > 0`,
                });
            });
        }
    },
});

/** SAF-002 — every flight segment ends hold -> contingency -> guard. */
fn_registerRule({
    id: SAF_END_ROWS_RULE,
    title: 'mission ends with the three end rows in order',
    level: 'package',
    run(input, ctx, emit) {
        const pkg = input as Package;
        const bySeq = new Map<number, string>();
        for (const row of pkg.manifest ?? []) {
            if (row.seq !== undefined) bySeq.set(row.seq, row.kind);
        }
        const END_KINDS = ['end.hold', 'end.contingency', 'end.guard'];
        for (const [mid, m] of Object.entries(pkg.missions ?? {})) {
            if (!('segment' in m)) continue;
            const end = m.segment.end;
            for (let k = 0; k < END_KINDS.length; ++k) {
                const seq = end - (END_KINDS.length - 1) + k;
                const kind = bySeq.get(seq);
                if (kind === undefined) {
                    emit({
                        sev: 'error', path: `missions.${mid}`,
                        where: { mission: mid },
                        msg: `mission '${mid}' is missing its ${END_KINDS[k]} row — ` +
                             `no manifest row at seq ${seq}`,
                    });
                } else if (kind !== END_KINDS[k]) {
                    emit({
                        sev: 'error', path: `missions.${mid}`,
                        where: { mission: mid },
                        msg: `mission '${mid}' end row at seq ${seq} is '${kind}', ` +
                             `expected '${END_KINDS[k]}' — the end block is out of order`,
                    });
                }
            }
        }
    },
});

/** SAF-003 — no resume/activation target lands on a *.hold row (D6). */
fn_registerRule({
    id: SAF_HOLD_TARGET_RULE,
    title: 'resume/activation targets never land on a hold row',
    level: 'package',
    run(input, ctx, emit) {
        const pkg = input as Package;
        const bySeq = new Map<number, string>();
        const rowBySeq = new Map<number, { mission: string; kind: string }>();
        for (const row of pkg.manifest ?? []) {
            if (row.seq !== undefined) {
                bySeq.set(row.seq, row.kind);
                rowBySeq.set(row.seq, { mission: row.mission, kind: row.kind });
            }
        }
        // a gate release is the forward step, not a resume/activation (D6):
        // back-to-back gates release straight onto the next step's hold —
        // legal only for the next hold of the same mission with nothing but
        // the releasing gate's own contingency row in between
        const nextHold = (from: number, seq: number, mission: string): boolean => {
            const tgt = rowBySeq.get(seq);
            if (tgt === undefined || tgt.mission !== mission
                || (tgt.kind !== 'gate.hold' && tgt.kind !== 'branch.hold')) return false;
            if (seq <= from) return false;
            for (let s = from + 1; s < seq; ++s) {
                const mid = rowBySeq.get(s);
                if (mid === undefined || mid.mission !== mission || mid.kind !== 'gate.contingency') return false;
            }
            return true;
        };
        const checkTarget = (seq: unknown, owner: string, path: string, releaseFrom?: { seq: number; mission: string }): void => {
            if (typeof seq !== 'number') return;
            const kind = bySeq.get(seq);
            if (kind === undefined) {
                emit({
                    sev: 'error', path,
                    msg: `${owner} points at seq ${seq} — no manifest row exists there`,
                });
            } else if (releaseFrom !== undefined && nextHold(releaseFrom.seq, seq, releaseFrom.mission)) {
                return;
            } else if (!RE_TARGET_KIND.test(kind)) {
                emit({
                    sev: 'error', path,
                    msg: `${owner} points at seq ${seq}, a '${kind}' row — a resume/` +
                         'activation target is never a *.hold (Phase-2 D6)',
                });
            }
        };
        (pkg.manifest ?? []).forEach((row, i) => {
            checkTarget(row.release, `gate.hold release (mission '${row.mission}')`,
                `manifest[${i}].release`,
                row.kind === 'gate.hold' && row.seq !== undefined
                    ? { seq: row.seq, mission: row.mission } : undefined);
            checkTarget(row.then_seq, `branch.hold then_seq (mission '${row.mission}')`,
                `manifest[${i}].then_seq`);
            checkTarget(row.else_seq, `branch.hold else_seq (mission '${row.mission}')`,
                `manifest[${i}].else_seq`);
        });
        for (const [mid, m] of Object.entries(pkg.missions ?? {})) {
            if (!('segment' in m)) continue;
            checkTarget(m.segment.start, `mission '${mid}' activation target`,
                `missions.${mid}.segment.start`);
        }
    },
});

/** SAF-004 — the package hash and schema tag match the content. */
fn_registerRule({
    id: SAF_HASH_SCHEMA_RULE,
    title: 'hash matches the canonical bytes; schema matches the features',
    level: 'package',
    run(input, ctx, emit) {
        const pkg = input as Package;
        let computed: string | undefined;
        try {
            computed = fn_packageHash(pkg);
        } catch (e) {
            emit({
                sev: 'error', path: '',
                msg: `package is not hashable: ${(e as Error)?.message ?? String(e)}`,
            });
        }
        if (computed !== undefined && pkg.hash !== computed) {
            emit({
                sev: 'error', path: 'hash',
                msg: `package hash '${JSON.stringify(pkg.hash)}' does not match the ` +
                     `canonical bytes (${computed}) — the package was edited or ` +
                     're-serialized after compilation',
            });
        }
        const hasTemplates = Object.keys(pkg.templates ?? {}).length > 0;
        const hasFleet = pkg.fleet !== undefined;
        const hasSensor = Object.values(pkg.missions ?? {}).some((m) => 'sensor' in m);
        const expected = hasTemplates ? 'de.package/2.3'
            : hasFleet ? 'de.package/2.2'
            : hasSensor ? 'de.package/2.1'
            : 'de.package/2';
        if (pkg.schema !== expected) {
            emit({
                sev: 'error', path: 'schema',
                msg: `schema '${JSON.stringify(pkg.schema)}' does not match the package ` +
                     `features — expected '${expected}'` +
                     ` (templates:${hasTemplates} fleet:${hasFleet} sensor:${hasSensor})`,
            });
        }
    },
});

/** SAF-005 — a static package carries no FC content. */
fn_registerRule({
    id: SAF_STATIC_PKG_RULE,
    title: 'a static package has no fc_items or manifest rows',
    level: 'package',
    run(input, ctx, emit) {
        const pkg = input as Package;
        if (pkg.vehicle?.type !== 'static') return;
        if ((pkg.fc_items ?? []).length > 0) {
            emit({
                sev: 'error', path: 'fc_items',
                msg: `static package carries ${(pkg.fc_items ?? []).length} fc_items — ` +
                     'a static unit has no FC to run them',
            });
        }
        if ((pkg.manifest ?? []).length > 0) {
            emit({
                sev: 'error', path: 'manifest',
                msg: `static package carries ${(pkg.manifest ?? []).length} manifest rows — ` +
                     'a static unit has no FC mission to annotate',
            });
        }
    },
});

/** SAF-021 — payload.* in a compiled sensor mission (4B B1 re-check). */
fn_registerRule({
    id: SAF_SENSOR_PAYLOAD_RULE,
    title: 'no payload.* actions in a sensor mission',
    level: 'package',
    run(input, ctx, emit) {
        const pkg = input as Package;
        for (const [mid, m] of Object.entries(pkg.missions ?? {})) {
            if (!('sensor' in m)) continue;
            m.steps.forEach((s, i) => {
                if (s.k !== 'do' || s.do.split('.')[0] !== 'payload') return;
                emit({
                    sev: 'error', path: `missions.${mid}.steps[${i}].do`,
                    where: { mission: mid, step: s.id },
                    msg: `'${s.do}' is a payload action in sensor mission '${mid}' — ` +
                         'a sensor step has no hold anchor for the approval gate (4B B1)',
                });
            });
            (m.on_exit ?? []).forEach((x, i) => {
                if (x.do.split('.')[0] !== 'payload') return;
                emit({
                    sev: 'error', path: `missions.${mid}.on_exit[${i}].do`,
                    where: { mission: mid },
                    msg: `'${x.do}' is a payload action in sensor mission '${mid}' ` +
                         'on_exit — a sensor step has no hold anchor (4B B1)',
                });
            });
        }
    },
});

/* ------------------------------------------------------------------ *
 *  Operation level                                                     *
 * ------------------------------------------------------------------ */

/** every authored {on, do, with?, approval?} action of one mission, with its doc path. */
function* fn_missionActions(m: Mission, mpath: string): Generator<{ a: StepAction; path: string }> {
    for (let i = 0; i < (m.steps ?? []).length; ++i) {
        const s = (m.steps as Step[])[i];
        const spath = `${mpath}.steps[${i}]`;
        if ('nav' in s) {
            for (let j = 0; j < (s.actions ?? []).length; ++j) {
                yield { a: (s.actions as StepAction[])[j], path: `${spath}.actions[${j}]` };
            }
        } else if ('pattern' in s) {
            for (const which of ['start', 'end'] as const) {
                const list = s.lane_actions?.[which] ?? [];
                for (let j = 0; j < list.length; ++j) {
                    yield { a: list[j], path: `${spath}.lane_actions.${which}[${j}]` };
                }
            }
            for (let j = 0; j < (s.actions ?? []).length; ++j) {
                yield { a: (s.actions as StepAction[])[j], path: `${spath}.actions[${j}]` };
            }
        }
    }
    for (let j = 0; j < (m.each_point?.actions ?? []).length; ++j) {
        yield {
            a: (m.each_point as NonNullable<Mission['each_point']>).actions[j],
            path: `${mpath}.each_point.actions[${j}]`,
        };
    }
}

/** SAF-020 — physical actions need a real approval policy. */
fn_registerRule({
    id: SAF_PHYSICAL_RULE,
    title: 'physical action (payload.*, ground launch) is auto-approved',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const allowAuto = op.params?.allow_auto_physical === true;
        if (allowAuto) {
            emit({
                sev: 'warning', path: 'params.allow_auto_physical',
                msg: 'params.allow_auto_physical is set — automatic approval of ' +
                     'physical actions is opted in; every SAF-020 error below ' +
                     'is downgraded to a warning',
            });
        }
        const sev: Severity = allowAuto ? 'warning' : 'error';
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            for (const [mid, m] of Object.entries(lib ?? {})) {
                const mpath = `missions.${role}.${mid}`;
                for (const { a, path } of fn_missionActions(m, mpath)) {
                    if (typeof a.do !== 'string' || a.do.split('.')[0] !== 'payload') continue;
                    // the compiler passes an omitted approval through; the
                    // vehicle then applies the schema default 'operator'
                    // (VG-04) — the GCS-side error stays so authors write
                    // their intent explicitly
                    if (a.approval !== 'auto' && a.approval !== undefined) continue;
                    emit({
                        sev, path: a.approval === undefined ? path : `${path}.approval`,
                        where: { role, mission: mid },
                        msg: `physical action '${a.do}' is ` +
                             (a.approval === undefined
                                ? "missing an approval — the vehicle gates it as 'operator' " +
                                  "(anchor it on a hold) or write approval:'auto' with " +
                                  'params.allow_auto_physical'
                                : 'auto-approved — a payload release needs a real approval ' +
                                  "policy (operator or {auto_with_veto: s})"),
                    });
                }
                // a template activation on a ground-start role IS a launch —
                // its approval may never be 'auto' (the compiler defaults it
                // to 'operator'; only an authored 'auto' can reach here).
                if (m.gen !== undefined
                    && op.roles?.[role]?.start === 'ground'
                    && m.approval === 'auto') {
                    emit({
                        sev, path: `${mpath}.approval`,
                        where: { role, mission: mid },
                        msg: `template '${mid}' activates a 'start: ground' role — ` +
                             "a launch approval can never be 'auto'",
                    });
                }
            }
        }
    },
});

/** SAF-022 — a flying role needs the three contingency handlers. */
fn_registerRule({
    id: SAF_HANDLERS_RULE,
    title: 'flying role without a contingency handler',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        const flying = Object.entries(op.roles ?? {})
            .filter(([, r]) => r.vehicle !== 'static')
            .map(([name]) => name);
        if (flying.length === 0) return;
        const handlers = op.handlers ?? {};
        const hasFences = (ctx.fences ?? op.fences ?? []).length > 0;
        for (const key of ['battery_low', 'comm_lost', 'geofence'] as const) {
            if (handlers[key] !== undefined) continue;
            const info = key === 'geofence' && !hasFences;
            emit({
                sev: info ? 'info' : 'warning',
                path: `handlers.${key}`,
                data: { roles: flying },
                msg: `no '${key}' handler — flying role(s) ${flying.join(', ')} ` +
                     (key === 'battery_low'
                         ? 'have no low-battery policy'
                         : key === 'comm_lost'
                             ? 'keep flying blind on a lost link'
                             : info
                                 ? 'have no fence-breach policy (the op declares no fences)'
                                 : 'have no fence-breach policy'),
            });
        }
    },
});

/** SAF-023 — barriers on peer events with no peer_lost handler. */
fn_registerRule({
    id: SAF_PEER_LOST_RULE,
    title: 'peer barrier without a peer_lost handler',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        if (op.handlers?.peer_lost !== undefined) return;
        const barriers: string[] = [];
        const peers = new Set<string>();
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            for (const [mid, m] of Object.entries(lib ?? {})) {
                (m.steps ?? []).forEach((s, i) => {
                    if (!('gate' in s)) return;
                    const spath = `missions.${role}.${mid}.steps[${i}]`;
                    for (const which of ['all_of', 'any_of'] as const) {
                        (s.gate[which] ?? []).forEach((t, j) => {
                            if (typeof t === 'string' || t.from === undefined) return;
                            barriers.push(`${spath}.gate.${which}[${j}]`);
                            peers.add(t.from);
                        });
                    }
                });
            }
        }
        if (barriers.length === 0) return;
        emit({
            sev: 'warning', path: 'handlers.peer_lost',
            related: barriers,
            data: { peers: [...peers].sort() },
            msg: `fleet barrier(s) wait on peer role(s) ${[...peers].sort().join(', ')} ` +
                 'but the op has no peer_lost handler — a dead peer holds the gate ' +
                 'until its timeout',
        });
    },
});

/** SAF-024 — a plane's end backstop never lands anywhere or holds long. */
fn_registerRule({
    id: SAF_PLANE_BACKSTOP_RULE,
    title: 'plane end_backstop is unsafe',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            if (op.roles?.[role]?.vehicle !== 'plane') continue;
            for (const [mid, m] of Object.entries(lib ?? {})) {
                if (m.end_backstop === undefined) continue;
                const mpath = `missions.${role}.${mid}`;
                const bs = m.end_backstop;
                if (bs.then === 'land') {
                    emit({
                        sev: 'warning', path: `${mpath}.end_backstop.then`,
                        where: { role, mission: mid },
                        msg: `plane mission '${mid}' end_backstop is 'land' — ` +
                             'a plane lands wherever it happens to be; use rtl',
                    });
                }
                if (typeof bs.timeout === 'number' && bs.timeout > PLANE_HOLD_MAX_S) {
                    emit({
                        sev: 'warning', path: `${mpath}.end_backstop.timeout`,
                        where: { role, mission: mid },
                        data: { timeout_s: bs.timeout, max_s: PLANE_HOLD_MAX_S },
                        msg: `plane mission '${mid}' holds ${bs.timeout} s before the ` +
                             `backstop — over ${PLANE_HOLD_MAX_S} s of dead time ` +
                             'burns endurance',
                    });
                }
            }
        }
    },
});

/** SAF-025 — a guided step with no FC guided limits (P1F-04 follow-up). */
fn_registerRule({
    id: SAF_GUIDED_RULE,
    title: 'guided step without guided limits',
    level: 'op',
    run(input, ctx, emit) {
        const op = input as Operation;
        for (const [role, lib] of Object.entries(op.missions ?? {})) {
            for (const [mid, m] of Object.entries(lib ?? {})) {
                (m.steps ?? []).forEach((s, i) => {
                    if (!('nav' in s) || s.nav !== 'guided') return;
                    // P1F-04's `limits`/`timeout` fields do not exist yet —
                    // honour them when they land.
                    const anyStep = s as { limits?: unknown; timeout?: unknown };
                    if (anyStep.limits !== undefined || anyStep.timeout !== undefined) return;
                    emit({
                        sev: 'warning', path: `missions.${role}.${mid}.steps[${i}]`,
                        where: { role, mission: mid, step: s.id },
                        msg: `guided step '${s.id}' has no guided limits ` +
                             '(DO_GUIDED_LIMITS) — a dead companion leaves the ' +
                             'vehicle waiting forever (P1F-04 follow-up)',
                    });
                });
            }
        }
    },
});

