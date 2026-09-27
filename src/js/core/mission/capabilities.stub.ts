/**
 * TASK-05 — Phase-1 static capability stub.
 *
 * Names follow the Phase 3 plan (PHASE-3-capability-registry.md) so that the
 * registry swap is a data change, not a rename: namespace = capability, not
 * hardware. `payload.release` is the generic drop capability (gpio/servo or
 * FC DO_GRIPPER behind it); `visual_tracker` matches the module repo name.
 *
 * The shape is deliberately minimal: action name -> param-name hints. The
 * capability namespace is the part before the first dot. Phase 3 replaces
 * this file with the advertised-capability registry. Keep it a pure data
 * export so the swap is mechanical.
 */
export const PHASE1_ACTIONS: Record<string, { params?: string[] }> = {
    'camera.capture':        {},
    'camera.record':         { params: ['on'] },
    'visual_tracker.track':  { params: ['target'] },
    'visual_tracker.start':  { params: ['class'] },   // used by OPERATION_V2.md §9 / golden op_reference_sar
    'visual_tracker.stop':   {},
    'sdr.scan':              { params: ['f_start', 'f_end'] },
    'gpio.write':            { params: ['pin', 'value'] },
    'payload.release':       {},
    'sound.say':             { params: ['text'] },
    // v1 module commands carried by legacy de_plan files (TASK-07 importer)
    'p2p.pause_telemetry':   {},
    'p2p.resume_telemetry':  {},
    'p2p.make_swarm':        { params: ['a', 'b', 'h', 'v'] },
};

/** Capability namespaces derivable from the stub (part before the first dot). */
export const PHASE1_NAMESPACES: ReadonlySet<string> = new Set(
    Object.keys(PHASE1_ACTIONS).map((a) => a.split('.')[0]),
);
