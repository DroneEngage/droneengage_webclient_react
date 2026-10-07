/**
 * TASK-P4B-11 — DE-Pilot plan-blocking test (pure).
 *
 * DE-Pilot reports DE (engaged) + DO (operation) in the unit status. Ops
 * 1-3 and the mission-guided op 4 fly the drone on behalf of something
 * other than the parked plan, so a plan Resume / package upload is
 * blocked while they are active. Op 5 (DEPILOT_OP_MISSION_HOLD) is the
 * mission's own pinned hold — the plan owns it, so it must NOT block the
 * same gates; resuming a paused run while it holds is the normal
 * recovery path.
 *
 * Mirrors de_mavlink's navDpFlag() (the `dp` wire flag excludes op 5
 * for the same reason).
 */

import type { CAndruavUnit } from '../model/unit';

export const DEPILOT_OP_MISSION_HOLD = 5;   // wire: DO field value

type DePilotSlice = Pick<CAndruavUnit,
    'm_de_pilot_enabled' | 'm_de_pilot_operation'>;

export function fn_dePilotBlocksPlan(
    p_unit: DePilotSlice | null | undefined): boolean {
    return p_unit !== null && p_unit !== undefined &&
        p_unit.m_de_pilot_enabled === true &&
        p_unit.m_de_pilot_operation !== DEPILOT_OP_MISSION_HOLD;
}
