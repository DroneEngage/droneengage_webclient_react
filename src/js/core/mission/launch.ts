/**
 * P4F-04 — the launch-grant envelope compiler: resolves a role's
 * `launch` block into the package `launch` (explicit polygon, defaults
 * filled, sha256 envelope hash) and the hard keep-inside fence it maps
 * to (D6). Pure functions — the vehicle and the GCS dialog both bind to
 * the same hashed bytes.
 */

import { fn_canonicalJson } from './canonicalJson';
import { fn_sha256Hex } from './sha256';
import {
    type OpFence, type Operation, type PkgLaunch, type PkgLaunchEnvelope,
    type RoleLaunch,
} from './types';

/** One structured dialog line — the UI renders it through i18n keys. */
export interface LaunchSummaryLine {
    /** i18n key (P4F-06 owns the wording). */
    key: string;
    /** interpolation params for the key. */
    params: Record<string, string | number>;
}

function fn_numParam(p_op: Operation, p_key: string): number | undefined {
    const v = p_op.params?.[p_key];
    return typeof v === 'number' ? v : undefined;
}

/**
 * Resolve `role.launch` into the package block: `area` as an explicit
 * polygon ('op.area' → the op's declared area, validator-guaranteed),
 * every default filled in, plus `speed_mps` (params.speed, else 5 — the
 * shared ETA rule). `envelope_hash` binds a grant to these exact bytes.
 */
export function fn_compileLaunch(p_launch: RoleLaunch, p_op: Operation): PkgLaunch {
    const area = (p_launch.area === 'op.area' ? p_op.area : p_launch.area) ?? [];
    const envelope: PkgLaunchEnvelope = {
        sources: [...p_launch.sources],
        missions: [...p_launch.missions],
        area: area.map((p) => [p[0], p[1]] as [number, number]),
        max_alt_m: p_launch.max_alt_m,
        max_range_m: p_launch.max_range_m,
        max_flight_s: p_launch.max_flight_s,
        min_bat: p_launch.min_bat ?? fn_numParam(p_op, 'launch_min_bat') ?? 60,
        valid_for_s: p_launch.valid_for_s ?? 14400,
        max_launches: p_launch.max_launches ?? 1,
        speed_mps: fn_numParam(p_op, 'speed') ?? 5,
    };
    return {
        envelope,
        envelope_hash: `sha256:${fn_sha256Hex(fn_canonicalJson(envelope))}`,
    };
}

/**
 * D6 — the envelope is also a hard keep-inside geofence so a breach
 * stops the flight through the normal handler path, not a launch-only
 * code path. Same wire encoding as the P4A-12 op fences.
 */
export function fn_launchFence(p_role: string, p_env: PkgLaunchEnvelope): OpFence {
    return {
        id: `launch.${p_role}`,
        shape: 'polygon',
        keep: 'inside',
        hard: true,
        points: p_env.area.map((p) => [p[0], p[1]] as [number, number]),
        max_dist_m: 0,
        roles: [p_role],
    };
}

/**
 * The lines the authorize dialog (P4F-06) shows: i18n key + params.
 * `p_lang` is accepted for parity with the spec; wording is resolved by
 * the caller's i18n — this function only fixes the line set and values.
 */
export function fn_summarizeEnvelope(p_env: PkgLaunchEnvelope, p_lang?: string): LaunchSummaryLine[] {
    void p_lang;
    return [
        { key: 'launch.sum.missions', params: { list: p_env.missions.join(', ') } },
        { key: 'launch.sum.sources', params: { list: p_env.sources.join(', ') } },
        { key: 'launch.sum.area', params: { n: p_env.area.length } },
        { key: 'launch.sum.max_alt', params: { m: p_env.max_alt_m } },
        { key: 'launch.sum.max_range', params: { m: p_env.max_range_m } },
        { key: 'launch.sum.max_flight', params: { s: p_env.max_flight_s } },
        { key: 'launch.sum.min_bat', params: { pct: p_env.min_bat } },
        { key: 'launch.sum.valid_for', params: { s: p_env.valid_for_s } },
        { key: 'launch.sum.max_launches', params: { n: p_env.max_launches } },
        { key: 'launch.sum.speed', params: { mps: p_env.speed_mps } },
    ];
}
