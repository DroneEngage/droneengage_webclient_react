/**
 * TASK-P6-03B — usePatternStep: the pattern panel's read model +
 * action helpers. The shared selection names a pattern step by id;
 * the hook resolves it to its steps[] index and projects the live
 * expansion (lanes/summary/findings) through the pure
 * workspace/patternProjection helpers — no op copy is ever held here.
 *
 * Edits go through js_operation.fn_dispatchEdit — one typed store
 * action per control commit (the panel debounces its inputs ~150 ms).
 */
import { useMemo } from 'react';
import { useOpStore } from './useOpStore.js';
import { js_operation } from '../plan/js_operation.js';
import { js_patternLayer, fn_patternCameraDefaults, fn_patternCameraSave }
    from '../plan/js_pattern_layer.js';
import {
    fn_patternSelected, fn_patternDraw, fn_patternSummary, fn_patternGeom,
    fn_patternGate, fn_patternExplodeOp, fn_patternExpandStep,
    fn_patternExplodeSteps,
} from '../core/mission/workspace/patternProjection';
import { fn_opWithDetached, CONST_DETACHED_ROLE } from '../core/mission/workspace/mapProjection';
import { AIRFRAME_DEFAULTS } from '../core/mission/verify/estimate';

export function usePatternStep() {
    const c_state = useOpStore();
    // drafts hold patterns too — they read through the same op view
    const c_op = useMemo(() => fn_opWithDetached(c_state.op, c_state.detached),
        [c_state.op, c_state.detached]);
    const c_sel = c_state.selection;

    const c_selected = useMemo(
        () => fn_patternSelected(c_op, c_sel),
        [c_op, c_sel]);
    const c_draw = useMemo(
        () => (c_selected === null || c_op === null) ? null
            : fn_patternDraw(c_op, c_selected.role, c_selected.mission, c_selected.index),
        [c_op, c_selected]);
    // ETA speed: the authored cruise, else the role's vehicle-class default
    // ('any'/undeclared falls back to the copter profile, like fn_roleVehicle).
    const c_etaSpeed = (c_selected === null || c_op === null) ? undefined
        : (typeof c_selected.step.speed === 'number' && c_selected.step.speed > 0)
            ? c_selected.step.speed
            : (() => {
                const c_cls = c_op.roles?.[c_selected.role]?.vehicle;
                const c_af = (c_cls !== undefined && c_cls !== 'any' && c_cls !== 'static')
                    ? AIRFRAME_DEFAULTS[c_cls] : AIRFRAME_DEFAULTS.copter;
                return (c_af.cruise_mps > 0) ? c_af.cruise_mps : undefined;
            })();
    const c_summary = useMemo(
        () => (c_draw === null) ? null : fn_patternSummary(c_draw, c_etaSpeed),
        [c_draw, c_etaSpeed]);
    const c_geom = useMemo(
        () => (c_selected === null) ? null : fn_patternGeom(c_selected.step),
        [c_selected]);
    const c_gate = useMemo(() => fn_patternGate(c_op, c_sel), [c_op, c_sel]);
    const c_terrain = (c_selected !== null)
        ? js_patternLayer.fn_terrainInfo(c_selected.role) : null;

    /** one updateStep per control commit (group merges slider moves). */
    const fn_patch = (p_patch, p_group) => {
        if (c_selected === null) return null;
        return js_operation.fn_dispatchEdit({
            type: 'updateStep', role: c_selected.role, mission: c_selected.mission,
            index: c_selected.index, patch: p_patch,
            ...(p_group !== undefined ? { group: p_group } : {}),
        });
    };

    /**
     * "Convert to waypoints": expand exactly as the compiler would,
     * then commit the mission with the expanded nav/set steps in the
     * pattern's place — one 'commit' so undo restores the pattern.
     * Returns {ok, droppedTrigg, added} / the refusal.
     */
    const fn_explode = () => {
        if (c_selected === null || c_op === null
            || c_selected.role === CONST_DETACHED_ROLE) return null;
        const c_res = fn_patternExplodeOp(c_op, c_selected.role,
            c_selected.mission, c_selected.index);
        if (c_res === null) return null;
        const c_out = js_operation.fn_dispatchEdit({ type: 'commit', op: c_res.op });
        return {
            ok: c_out?.ok === true,
            errors: c_out?.errors ?? [],
            droppedTrigg: c_res.droppedTrigg, added: c_res.added,
        };
    };

    /**
     * The would-be explode result without committing — the confirm
     * dialog reads droppedTrigg/added from this to word its warning.
     */
    const fn_explodePreview = () => {
        if (c_selected === null || c_op === null) return null;
        const c_res = fn_patternExplodeOp(c_op, c_selected.role,
            c_selected.mission, c_selected.index);
        if (c_res === null) return null;
        return { droppedTrigg: c_res.droppedTrigg, added: c_res.added };
    };

    /**
     * Compile-equivalence probe for the explode round-trip test:
     * the expanded steps after id-rename (parent/tag stripped).
     */
    const fn_explodedSteps = () => {
        if (c_selected === null || c_op === null) return null;
        const { steps } = fn_patternExpandStep(c_op, c_selected.role,
            c_selected.mission, c_selected.index);
        const c_used = new Set();
        for (const s of (c_op.missions?.[c_selected.role]?.[c_selected.mission]?.steps ?? [])) {
            if (s !== null && typeof s === 'object' && typeof s.id === 'string'
                && s.id !== c_selected.step.id) c_used.add(s.id);
        }
        return fn_patternExplodeSteps(steps, c_selected.step.id, c_used);
    };

    return {
        /** {role, mission, index, step} — null when no pattern is selected. */
        selected: c_selected,
        /** the live expansion (lanes/transits/cells/items + notes). */
        draw: c_draw,
        /** lanes/cells/route/ETA/photos/item-budget numbers. */
        summary: c_summary,
        /** authored geometry metrics {vertices, lengthM, areaM2}. */
        geom: c_geom,
        /** where "Add pattern" would insert (or why not). */
        gate: c_gate,
        /** TERRAIN_ENABLE of the role's first bound unit. */
        terrain: c_terrain,
        /** the stored live checks (the panel filters them to the step). */
        checks: c_state.checks,
        patch: fn_patch,
        explode: fn_explode,
        explodePreview: fn_explodePreview,
        explodedSteps: fn_explodedSteps,
        cameraDefaults: fn_patternCameraDefaults,
        saveCamera: fn_patternCameraSave,
        /** the map layer's Edit-on-map toggle (map tab only). */
        handlesOn: () => js_patternLayer.fn_handlesOn(),
        setHandlesOn: (p_on) => js_patternLayer.fn_setHandlesOn(p_on),
        focusPattern: () => {
            if (c_selected !== null) {
                js_patternLayer.fn_focus(c_selected.role, c_selected.mission, c_selected.index);
            }
        },
    };
}

export default usePatternStep;
