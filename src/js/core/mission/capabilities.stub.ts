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
import type { CapParam } from './capTypes';

export const PHASE1_ACTIONS: Record<string, { params?: string[]; typed?: Record<string, CapParam> }> = {
    'camera.capture':        {},
    'camera.record':         { params: ['on'] },
    'visual_tracker.track':  { params: ['target'] },
    'visual_tracker.start':  { params: ['class'] },   // used by OPERATION_V2.md §9 / golden op_reference_sar
    'visual_tracker.stop':   {},
    'sdr.scan':              { params: ['f_start', 'f_end'] },
    // MP-0215 — de_perceive's runtime configuration actions; a 'perceive'
    // step invokes configure on activation and restore on pass end.
    'perceive.configure':    { params: ['classes', 'min_conf', 'cam'] },
    'perceive.restore':      {},
    'sdr.stop':              {},                          // SU-01 — sensor mission on_exit / scan-off
    'gpio.write':            { params: ['pin', 'value'] },
    'payload.release':       {},
    'sound.say':             { params: ['text'] },
    // DE-0313 — de_precland's advert actions; a fleet op where a non-bound
    // role requires/uses the namespace resolves them through this stub.
    'precision_landing.enable':     {},
    'precision_landing.disable':    {},
    'precision_landing.set_target': { params: ['target'] },
    // AN-0122 — the phone namespace (andruav_phone PhoneProvider, AN-0043;
    // PROTOCOL.md "Android unit namespaces"). The three default 'out'-
    // class resources are per-resource actions ({on, pulse_ms?}, exactly
    // like the advert); 'write'/'pulse' are the advert's reserved generic
    // actions. Other per-resource names a unit configures resolve through
    // the bound unit's advert, not this stub. AN-0129 — the AN-0128 sms
    // surface: sms_send takes a contact NAME from the unit's configured
    // allow-list (never a number) and the text; both are required.
    'phone.screen':          { params: ['on', 'pulse_ms'] },
    'phone.torch':           { params: ['on'],
                               typed: { on: { type: 'bool', default: true } } },
    'phone.strobe':          { params: ['pulse_ms', 'duty'],
                               typed: {
                                   pulse_ms: { type: 'int', min: 80, max: 4000, unit: 'ms', default: 250,
                                       desc: 'full period of one blink' },
                                   duty: { type: 'int', min: 0, max: 100, unit: '%', default: 50,
                                       desc: 'lit share of the period; 0 stops the strobe' },
                               } },
    'phone.vibrate':         { params: ['on', 'pulse_ms'] },
    'phone.write':           { params: ['pin', 'value'] },
    'phone.pulse':           { params: ['pin', 'length_ms'] },
    'phone.sms_send':        { params: ['contact', 'text'],
                               typed: {
                                   contact: { type: 'string',
                                       desc: 'configured contact name (never a number)' },
                                   text: { type: 'string' },
                               } },
    // v1 module commands carried by legacy de_plan files (TASK-07 importer).
    // Namespaces follow the module that actually serves the wire message —
    // none of these are served by a p2p module.
    'telemetry.pause':       {},  // RemoteExecute/TELEMETRYCTRL PAUSE — de_mavlink UDP proxy
    'telemetry.resume':      {},  // RemoteExecute/TELEMETRYCTRL RESUME — de_mavlink UDP proxy
    'comm.set':              { params: ['ws', 'wsd', 'w2', 'wd2'] }, // Communication_Line_Set — de_comm itself
    'swarm.make':            { params: ['a', 'b', 'h', 'v'] },       // MakeSwarm — de_mavlink swarm manager
    'swarm.follow':          { params: ['a', 'b', 'c', 'f'] },       // FollowHim_Request — de_mavlink swarm manager
    // legacy names written by pre-P1F planning files — the supervisor bridge
    // still accepts them; the importer rewrites them to the new namespaces.
    'p2p.pause_telemetry':   {},
    'p2p.resume_telemetry':  {},
    'p2p.make_swarm':        { params: ['a', 'b', 'h', 'v'] },
};

/** Capability namespaces derivable from the stub (part before the first dot). */
export const PHASE1_NAMESPACES: ReadonlySet<string> = new Set(
    Object.keys(PHASE1_ACTIONS).map((a) => a.split('.')[0]),
);

/**
 * TASK-P5-02 — the stub's module event adverts. Real adverts arrive per
 * unit over UNIT_CAPABILITIES (1089, capRegistry.ts `event()`); when no
 * unit is bound the verifier falls back to this static list so a module
 * event (e.g. `sdr.signal` on an SDR mast) counts as an external
 * producer rather than a GCS-fire-only one. Event names are the dotted
 * `<ns>.<ev>` ids a module fires as Sync_EventFire.
 */
export const PHASE1_EVENTS: Record<string, { payload?: string[] }> = {
    // obs-derived (6546 -> geo projector): the perceiver's 'perceive'
    // advert classes[] is what may appear in 'class'; trk is optional
    'detect.detected':   { payload: ['pos', 'conf', 'class', 'unc_m', 'range_m', 'src', 'cam_id', 'trk'] },
    'sdr.signal':        { payload: ['pos', 'rssi_dbm'] },
    'camera.captured':   { payload: ['file'] },
    'payload.released':  {},
    // AN-0122 — andruav_phone health facts (edge-only, thresholds live in
    // the phone's config; payload fields mirror the advert).
    'phone.battery_low': { payload: ['v'] },
    'phone.overheat':    { payload: ['temp_c'] },
    'phone.net_lost':    {},
    'phone.net_back':    {},
    // DE-0313 — de_precland detection facts; payload names mirror the
    // module's precision_landing advert.
    'precision_landing.degraded':       { payload: ['reason'] },
    'precision_landing.disabled':       { payload: ['src'] },
    'precision_landing.enabled':        { payload: ['src'] },
    'precision_landing.faulted':        { payload: ['reason'] },
    'precision_landing.locked':         { payload: ['range_m', 'rmse_px', 'tags', 'target'] },
    'precision_landing.lost':           { payload: ['held_s', 'reason'] },
    'precision_landing.stabilized':     { payload: ['held_s', 'range_m', 'rmse_px', 'target'] },
    'precision_landing.target_changed': { payload: ['src', 'target'] },
};

/** Module event names known to the stub. */
export const PHASE1_EVENT_NAMES: ReadonlySet<string> = new Set(Object.keys(PHASE1_EVENTS));

/**
 * MP-0320 — the `<ns>.<key>.<verb>` event surfaces the stub can answer
 * for, mirroring the modules' documented adverts (capRegistry
 * `event_patterns` shape). Pin/resource names are unit-configured, so
 * `resources` stays absent and every key resolves — a bound unit's
 * advert then does the strict class check.
 *
 * `gpio`: de_rpi_gpio's fixed surface (gpio_events.hpp) — edge facts
 * `went_on`/`went_off`/`changed` and pin commands
 * `on`/`off`/`toggle`/`pulse`/`set`. These are event-surface commands
 * fired through `emit` steps, NOT `do` actions — `do` keeps
 * `gpio.write {pin}` (and the per-pin `gpio.<name>` actions a real
 * unit advertises).
 */
/**
 * Namespaces whose action names each unit configures (camera.<channel>,
 * phone.<key>, phone.sms_send). The stub cannot list them, so an unlisted
 * name here passes with a warning, and the bound unit's advert does the
 * strict check at deploy. gpio stays strict: gpio.write is its action
 * surface (MP-0320).
 */
export const PHASE1_UNIT_KEYED_NAMESPACES: ReadonlySet<string> = new Set(['camera', 'phone']);

export const PHASE1_EVENT_PATTERNS: Record<string, Record<string, {
    kind?: 'fact' | 'command';
    res?: string[];
    payload?: Record<string, unknown>;
}>> = {
    gpio: {
        '*.went_on':  { kind: 'fact', payload: { v: { type: 'int' }, src: { type: 'string' } } },
        '*.went_off': { kind: 'fact', payload: { v: { type: 'int' }, src: { type: 'string' } } },
        '*.changed':  { kind: 'fact', res: ['pwm'], payload: { v: { type: 'int' }, src: { type: 'string' } } },
        '*.on':       { kind: 'command', res: ['out', 'pwm'] },
        '*.off':      { kind: 'command', res: ['out', 'pwm'] },
        '*.toggle':   { kind: 'command', res: ['out'] },
        '*.pulse':    { kind: 'command', res: ['out'],
                        payload: { ms: { type: 'int', optional: true, min: 1, max: 4000 } } },
        '*.set':      { kind: 'command', res: ['pwm'],
                        payload: { v: { type: 'int', min: 0, max: 1024 } } },
    },
    // AN-0122 — andruav_phone's output surface (PhoneProvider advert):
    // 'out'-class commands on/off/toggle/pulse {ms? 1..4000} plus the edge
    // facts went_on/went_off {v, src}. Output keys are unit-configured
    // (screen/torch/vibrate by default), so no `resources` map is stubbed
    // — every key resolves here and the bound unit's advert does the
    // strict class check, the same rule as gpio pins. AN-0129 — the
    // AN-0128 sms fact surface: a `sms_<kw>` keyword the operator
    // configured on the phone fires `phone.sms_<kw>.received` when a
    // matching text arrives; the advert gates the verb on class 'sms'
    // and the payload mirrors it.
    phone: {
        '*.on':       { kind: 'command', res: ['out'] },
        '*.off':      { kind: 'command', res: ['out'] },
        '*.toggle':   { kind: 'command', res: ['out'] },
        '*.pulse':    { kind: 'command', res: ['out'],
                        payload: { ms: { type: 'int', optional: true, min: 1, max: 4000 } } },
        '*.went_on':  { kind: 'fact', payload: { v: { type: 'int' }, src: { type: 'string' } } },
        '*.went_off': { kind: 'fact', payload: { v: { type: 'int' }, src: { type: 'string' } } },
        '*.received': { kind: 'fact', res: ['sms'],
                        payload: { contact: { type: 'string' }, age_s: { type: 'int' } } },
    },
};
