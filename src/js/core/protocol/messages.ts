/**
 * TASK-06 — wire payload types for the migrated inbound messages.
 *
 * One interface per CONST_TYPE_AndruavMessage_* handled by reduce.ts, describing
 * the abbreviated payload keys the units actually send (`la`, `ln`, `a`, `r`,
 * `3D`, `SC`, `c`, `p`, `t`, `s`, `b`, ...). Source of truth: the captured
 * frames in reduce.test.js and the field keys documented in the old
 * js_andruav_parser.js switch.
 *
 * Required fields are present on every frame of that type; optional fields
 * (`?`) genuinely may be absent on the wire and carry a runtime default in
 * reduce.ts (`?? default` / `!= null`). Typing them optional is what lets the
 * reducer drop the hand-written `hasOwnProperty` guards: optionality is now
 * expressed in the type, and the runtime guard is a plain nullish check.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

/** CONST_TYPE_AndruavMessage_GPS — position + GPS fix. */
export interface GpsPayload {
    la: number;                 // latitude
    ln: number;                 // longitude
    a: string;                  // absolute altitude (string on old units → parseFloat)
    r: string;                  // relative altitude
    '3D': number;               // GPS 3D fix
    SC: number;                 // satellite count
    p: string;                  // provider
    c?: number;                 // accuracy (optional)
    t?: number;                 // fix time (optional, defaults to receivedAt)
    s?: string;                 // ground speed (optional)
    b?: string;                 // bearing (optional)
}

/** CONST_TYPE_AndruavMessage_POW — mobile + optional FCB battery. */
export interface PowPayload {
    BL: number;                 // mobile battery level
    V: number;                  // mobile voltage
    BT: number;                 // battery temperature
    H: number;                  // health
    PS: number;                 // plug status
    FV?: number;                // FCB battery voltage (presence triggers the FCB block)
    FI?: number;                // FCB battery current
    FR?: number;                // FCB battery remaining
    T?: number;                 // FCB battery temperature
    C?: number;                 // FCB total current consumed
}

/** CONST_TYPE_AndruavMessage_NAV_INFO — orientation + target nav. */
export interface NavInfoPayload {
    d: string;                  // target bearing
    e: string;                  // wp distance
    a: string;                  // roll
    b: string;                  // pitch
    y: string;                  // yaw
    f: string;                  // alt error
}

/** CONST_TYPE_AndruavMessage_CommSignalsStatus — mobile signal info. */
export interface CommSignalsStatusPayload {
    r: number;                  // signal level
    s: number;                  // network type
    op?: string;                // operator name
    c?: string;                 // country ISO
    ds?: string;                // data state
}

/** CONST_TYPE_AndruavMessage_Communication_Line_Status — ws + p2p line. */
export interface CommLineStatusPayload {
    ws?: number;                // websocket line status
    p2p?: boolean;              // p2p line status
}

/** CONST_TYPE_AndruavMessage_UdpProxy_Info — telemetry proxy. */
export interface UdpProxyInfoPayload {
    a: string;                  // proxy ip
    p: number;                  // proxy port
    o: number;                  // telemetry level (4 = AUTO)
    e?: number;                 // effective level while AUTO (optional)
    en: boolean;                // active
    z?: boolean;                // paused (optional, defaults false)
}

/** CONST_TYPE_AndruavMessage_HomeLocation — home point. */
export interface HomeLocationPayload {
    T: number;                  // lat
    O: number;                  // lng
    A: number;                  // alt
    R?: number;                 // radius accuracy
    H?: number;                 // altitude accuracy
}

/** CONST_TYPE_AndruavMessage_DistinationLocation — destination point. */
export interface DistinationLocationPayload {
    T: number;                  // lat
    O: number;                  // lng
    A: number;                  // alt
    P?: number;                 // destination type (optional, defaults 0)
}

/** CONST_TYPE_AndruavMessage_DroneReport — waypoint mission report. */
export interface DroneReportPayload {
    P: number;                  // mir
    R: number;                  // status
}

/** CONST_TYPE_AndruavMessage_Error — unit error / alert. */
export interface ErrorPayload {
    EN: number;                 // error number
    IT: number;                 // info type
    NT: number;                 // notification type
    DS: string;                 // description
    ph?: string;                // plan_hash echo (DE plan applied report)
    pm?: string;                // plan-hash source: "fcb" | "comm"
    MI?: number;                // message_ID: machine-readable id (CPU busy/free/summary); absent on older senders
    CP?: {                      // CPU detail, present only when MI is a CPU id
        u: number;              // unit CPU % (max over boards)
        s: number;              // unit state (CPU_BOARD_STATE_*)
        b?: {                   // per-board entries
            id: string;         // board id
            u: number;          // board CPU %
            s: number;          // board state (CPU_BOARD_STATE_*)
            st?: boolean;       // stale - no fresh report
            m?: [string, number][]; // [module_id, process CPU %] pairs
        }[];
    };
}

/** CONST_TYPE_AndruavMessage_GEOFenceHit — fence breach. */
export interface GeoFenceHitPayload {
    n: string;                  // fence name
    z: boolean;                 // in zone
    o?: number | boolean;       // keep outside (1/0 or bool)
    d?: number;                 // distance (optional, defaults NaN)
}

/** CONST_TYPE_AndruavMessage_MODULE_HEALTH_STATUS — per-module resource usage. */
export interface ModuleHealthStatusPayload {
    k: string;                  // module key
    rs: number;                 // rss
    pk: number;                 // peak RSS over rolling window
    sw: number;                 // vmswap
    th: number;                 // threads
    sl: number;                 // slope
    tr: number;                 // trend
    hs: number;                 // status
    up: number;                 // uptime
}

/** CONST_TYPE_AndruavMessage_PRECLAND_STATUS — precision-landing module status. */
export interface PreclandStatusPayload {
    a: number;                  // state (CONST_PRECLAND_STATUS_*)
    b?: number;                 // processing fps
    c?: number;                 // last reprojection RMSE in px
    d?: number;                 // slant range in m
    e?: number[];               // fused tag ids
    f?: number;                 // gate reason code (CONST_PRECLAND_REASON_*)
    k?: boolean;                // explicit enabled flag (absent on older modules)
    g?: number;                 // calibration status (CONST_PRECLAND_CALIB_STATUS_*)
    h?: number;                 // calibration views captured
    i?: number;                 // calibration views total
    j?: number;                 // calibration RMS px (on completion)
}

/**
 * CONST_TYPE_AndruavMessage_GNSS_INJECT_STATUS (6549) — GNSS injection
 * status. Two de_mavlink senders share the type: the fix path reports
 * src/fix/ns/fc_gps/gid/inj/fin/fout/age/err, the RTCM path reports
 * inj/rtcm_x/err; both may carry ntrip/ntrip_err/ntrip_bps. The model
 * merges both into one C_GnssInject block.
 */
export interface GnssInjectStatusPayload {
    src?: string;               // fix source tag | "bus" | "serial" | "none"
    fix?: number;               // fix type of the injected fix
    ns?: number;                // satellites visible
    fc_gps?: number;            // FC GPS type of the GPS_INPUT slot
    gid?: number;               // GPS_INPUT gps_id
    inj?: string;               // inject state: idle|active|timeout|error
    fin?: number;               // fixes received
    fout?: number;              // GPS_INPUT frames sent
    age?: number;               // last fix age, ms
    err?: string;               // non-secret error text
    rtcm_in?: number;           // RTCM bytes in
    rtcm_frames?: number;       // RTCM3 frames parsed
    rtcm_blocks?: number;       // GPS_RTCM_DATA blocks sent
    rtcm_drops?: number;        // bytes dropped (parse + FC-down)
    rtcm_bps?: number;          // RTCM bytes/sec to the FC
    ntrip?: string;             // off|connecting|connected|auth_error|no_data|error
    ntrip_err?: string;         // last NTRIP error code
    ntrip_bps?: number;         // caster bytes/sec in
}

/** A single detected P2P node entry. */
export interface P2PNodeEntry {
    m: string;                  // mac
    p: string;                  // partyID
    c: boolean;                 // connected
    t?: number;                 // last time (defaults 0)
}

/** CONST_TYPE_AndruavMessage_P2P_InRange_Node — map of partyID → node. */
export type P2PInRangeNodePayload = Record<string, P2PNodeEntry>;

/** A single detected P2P BSSID entry. */
export interface P2PBssidEntry {
    p: string;                  // partyID
    b: string;                  // bssid
    s: string;                  // ssid
    c: number;                  // channel
    r: number;                  // rssi
    t: number;                  // last time
}

/** CONST_TYPE_AndruavMessage_P2P_InRange_BSSID — map of partyID → bssid. */
export type P2PInRangeBssidPayload = Record<string, P2PBssidEntry>;

/** CONST_TYPE_AndruavMessage_P2P_INFO — p2p link info. */
export interface P2PInfoPayload {
    c: number;                  // connection type
    a1: string;                 // address 1
    a2: string;                 // address 2
    wc: number;                 // wifi channel
    wp: string;                 // wifi password
    pa: string;                 // parent address
    pc: boolean;                // parent connected
    lp: string;                 // logical parent address
    f: string;                  // firmware
    a: boolean;                 // driver connected
    o: boolean;                 // p2p connected
    d?: boolean;                // p2p disabled (optional, defaults false)
}

/** CONST_TYPE_AndruavMessage_SDR_ACTION — sub-switched by `a`. */
export interface SdrActionPayload {
    a: number;                  // action code
    // SDR_INFO fields:
    fc?: number;                // center frequency
    r?: number;                 // display bars / gain / radius (per action)
    g?: number;                 // gain
    s?: number;                 // sample rate
    n?: string;                 // driver name
    c?: number;                 // status
    t?: number;                 // interval
    l?: number;                 // trigger level
    // LIST_SDR_DEVICES fields:
    dr?: string[];              // available drivers
    // TRIGGER fields:
    f?: number;                 // frequency
    v?: number;                 // value
    ln?: number;                // longitude
    la?: number;                // latitude
    A?: number;                 // altitude
    d?: number;                 // distance
}

/** CONST_TYPE_AndruavMessage_RemoteExecute — remote command relay. */
export interface RemoteExecutePayload {
    C: number;                  // inner message type (e.g. CONST_TYPE_AndruavMessage_ID)
}

/** CONST_TYPE_AndruavMessage_RemoteExecute_Result — generic command result/ack. */
export interface RemoteExecuteResultPayload {
    C: number;                  // echoed RemoteCommand id being answered
    er: number;                 // result code (0 = ok/dispatched)
    DS?: string;                // human-readable detail (optional)
    rq?: number;                // echoed request id (optional)
}

/** Gimbal orientation sub-object. */
export interface GimbalOrientation {
    y?: number;                 // yaw
    p?: number;                 // pitch
    r?: number;                 // roll
}

/** CONST_TYPE_AndruavMessage_Viewlink_STATUS — sub-switched by `a`. */
export interface ViewlinkStatusPayload {
    a: number;                  // status code
    y?: number;                 // yaw (GIMBAL_ATTITUDE)
    p?: number;                 // pitch (GIMBAL_ATTITUDE)
    r?: number;                 // roll (GIMBAL_ATTITUDE)
    gm?: GimbalOrientation;     // gimbal (ALL)
    lrf?: { d?: number; a?: number; };  // LRF (ALL)
    tr?: any;                   // tracking (ALL)
    tracking?: any;             // tracking alt key (ALL)
    ai?: any;                   // AI (ALL)
    g?: any;                    // g (ALL)
}

/** A single geofence polygon point. */
export interface GeoFencePoint {
    a: string;                  // lat
    g: string;                  // lng
    l?: string;                 // alt (optional, defaults 0)
}

/** CONST_TYPE_AndruavMessage_GeoFence / ExternalGeoFence — fence definition. */
export interface GeoFencePayload {
    n: string;                  // fence name
    c: number;                  // point count
    r?: number;                 // maximum distance (optional, defaults 0)
    o?: number | boolean;       // keep outside (optional)
    t?: number;                 // fence type (1=linear, 2=polygon, 3=cylinder)
    [index: number]: GeoFencePoint;  // points indexed 0..count-1
}

/** CONST_TYPE_AndruavMessage_GeoFenceAttachStatus — attach/detach intent. */
export interface GeoFenceAttachStatusPayload {
    n: string;                  // fence name
    a: boolean;                 // is attached
}

/** A single waypoint step on the wire. */
export interface WayPointWireStep {
    t: number;                  // waypointType
    s?: number;                 // sequence
    g?: number;                 // longitude
    a?: number;                 // latitude
    l?: number;                 // altitude
    h?: number;                 // heading
    y?: number;                 // time to stay
    p?: number;                 // pitch
    e?: boolean;                // enable (guided)
    r?: number;                 // ascent/descent rate OR radius (circle)
    c?: number;                 // ascent/descent (continue+changealt)
    q?: boolean;                // header required (circle)
    x?: number;                 // xtrack location (circle)
    n?: number;                 // turns (circle)
    ft?: number;                // altitude frame type (MAV_FRAME_*)
}

/** CONST_TYPE_AndruavMessage_WayPoints — chunked waypoint download. */
export interface WayPointsPayload {
    n: number;                  // waypoint count
    i?: number;                 // chunk index (optional, defaults NO_CHUNK)
    ph?: string;                // progress phase 'read'|'abort'|'busy' (i=WAYPOINT_PROGRESS)
    c?: number;                 // progress: items read so far
    t?: number;                 // progress: total items
    [index: number]: WayPointWireStep;  // waypoints indexed 0..n-1
}

/** A single search target entry. */
export interface SearchTargetEntry {
    n: string;                  // name
    t?: string;                 // type (optional, defaults 'na')
}

/** CONST_TYPE_AndruavMessage_SearchTargetList — searchable targets. */
export interface SearchTargetListPayload {
    t: SearchTargetEntry[];     // targets list
}

/** A single detected tracking target. */
export interface TrackingTargetEntry {
    a: number;                  // x1
    b: number;                  // y1
    r?: number;                 // radius (if present, x2/y2 omitted)
    c?: number;                 // x2 (when no radius)
    d?: number;                 // y2 (when no radius)
    p?: number;                 // probability
    n?: string;                 // name (optional, defaults 'default')
}

/** CONST_TYPE_AndruavMessage_TargetTrackingtLocation — detected targets. */
export interface TargetTrackingLocationPayload {
    t: TrackingTargetEntry[];   // targets list
}

/** CONST_TYPE_AndruavMessage_CameraList — available cameras. */
export interface CameraListPayload {
    T: any[];                   // video tracks
    R?: boolean;                // reply flag (optional)
}

/** CONST_TYPE_AndruavMessage_SOUND_LIST — available sound files. */
export interface SoundListPayload {
    T: any[];                   // sound files
    R?: boolean;                // reply flag (optional)
}

/** CONST_TYPE_AndruavMessage_CONFIG_STATUS — module config template reply. */
export interface ConfigStatusPayload {
    R: boolean;                 // reply flag
    k: string;                  // module key
    b: any;                     // template body
}

/** CONST_TYPE_AndruavMessage_Signaling — WebRTC SDP/ICE/hangup. */
export interface SignalingPayload {
    w?: any;                    // wrapped signal (when present, unwrap; else bare payload)
    [key: string]: any;
}

/** Home-location sub-message embedded in the ID payload. */
export interface IDHomeLocationSub extends HomeLocationPayload {}

/** One frame on the supervisor's mission-preemption stack. */
export interface SupervisorStackFrame {
    mis: string;                // suspended mission id
    seq: number;                // resume sequence
}

/** What the supervisor is holding for (gate/branch wait). */
export interface SupervisorWait {
    step: string;               // step id holding
    event: string;              // awaited event name
    since: number;              // seconds elapsed
}

/**
 * TASK-SG-05 — the exact cause of the last gate/branch release (1087
 * `rel`). `id`/`src` are the firing envelope's 1090 uuid + source party;
 * '' on legacy/local paths and for cond/time_at/arrive_at causes. The
 * field is absent until the first release of the run.
 */
export interface SupervisorRelease {
    st: string;                 // released step id
    by: string;                 // cause token (event/fact name, 'cond', …)
    id: string;                 // cause envelope uuid
    src: string;                // cause source party
    t: number;                  // fleet ms of the release
}

/**
 * One active sensor-mission slot on the sensor lane (SU-02). No FC items —
 * the supervisor walks the mission's own step cursor.
 */
export interface SupervisorSensorStatus {
    m: string;                  // mission id
    step?: string;              // current step id
    st: string;                 // RUNNING | SUSPENDED | WAIT_REPEAT
    left_s?: number;            // seconds left in WAIT_REPEAT
    act?: number;               // activation number
}

/**
 * P4B-09 — one pending approval request inside the 1087 `approvals` list.
 * `left_s` is the vehicle's own countdown (its monotonic clock owns the
 * request) — the GCS displays it verbatim, never recomputes it.
 */
export interface SupervisorApproval {
    req: string;                // request uuid — the sys.approval key
    kind: 'activate' | 'launch' | 'action';
    mission: string;            // mission the request belongs to
    tid?: string;               // target id when the request names one
    action?: string;            // action id for kind 'action'
    summary: string;            // human text for the queue row
    t_req: number;              // fleet ms the request was raised (display only)
    left_s: number;             // seconds left until timeout (vehicle clock)
    timeout_s: number;          // total request timeout
    policy: string;             // 'operator' | auto_with_veto policy text
}

/**
 * P4A-04 — one event-bus sighting inside the 1087 `seen` list: an
 * envelope the unit's world model latched (reception proof; `eid`
 * names the 1090 envelope the emit mark carries).
 */
export interface SupervisorEventSeen {
    n: string;                  // event name
    src: string;                // emitter party id
    role?: string;              // emitter role
    at?: number;                // unit-local ms the envelope latched
    t?: number;                 // fleet ms the envelope latched
    tgt?: string;               // addressed target ('' = fleet)
    p?: any;                    // payload
    eid?: string;               // 1090 envelope uuid
    rl?: string;                // relayed-copy marker
    via?: string;               // transport ('srv' | 'p2p' | …)
}

/**
 * CONST_TYPE_AndruavMessage_DE_Supervisor_Status (1087) — TASK-P2-12.
 * Field names follow PROTOCOL.md exactly; all optional (the wire omits
 * absent values).
 */
export interface SupervisorStatusPayload {
    eng?: string;               // engine generation: 'v2' = Phase-2 supervisor
    st?: string;                // engine state: NO_PACKAGE/READY/RUNNING/PAUSED/COMPLETED/STOPPED/FAULT
    pkg_hash?: string;          // loaded package hash
    op?: string;                // package operation name
    role?: string;              // package vehicle role
    missions?: string[];        // activate-able mission ids in the loaded package
    run?: string;               // current run id
    mis?: string;               // active mission id
    mst?: string;               // mission state: NONE/ACTIVATING/ACTIVE/ENDING/CONTINGENCY
    step?: string;              // current step id
    seq?: number;               // current FC seq
    /** MP-0266 — mission-relative nav progress [current,count] over the
     *  active mission's nav rows; absent without a package / active
     *  mission / while a guided behaviour owns the FC. */
    mwp?: [number, number];
    stack?: SupervisorStackFrame[]; // preemption stack (innermost last)
    wait?: SupervisorWait;      // set while holding at a gate/branch
    rel?: SupervisorRelease;    // SG-05: the last release's exact cause
    paged?: boolean;            // paged mode (per-segment FC uploads)
    pause?: string;             // pause reason (e.g. 'pilot:loiter')
    reason?: string;            // generic reason text (mirrors pause)
    /** MP-0265: the pause's vehicle hold (NavMode loiter) is believed in
     *  force - cleared when a mode report leaves the hold class. */
    hold?: boolean;
    /** MP-0268: the last refused supervisor action - present only while
     *  one is pending (cleared on the next accepted action and on any
     *  engine transition); `by` is the requesting station. */
    aerr?: { a: string; text: string; by: string; t: number };
    fcmode?: string;            // last reported FC mode
    err?: string;               // last error
    t?: number;                 // supervisor unix time (s)
    ph?: string;                // P4A-11: current operation phase id
    oend?: boolean;             // P4A-11: the operation end condition fired
    /** SU-02 — active sensor-lane slots (only present when the package has
     *  sensor missions); absent on older de_comm */
    sensors?: SupervisorSensorStatus[];
    /** P4B-07 — the separation monitor's live hits: peers violating
     *  min_hsep_m/min_vsep_m right now; absent while clear */
    sep?: { party: string; h: number; v: number }[];
    /** P4B-09 — pending approval requests (oldest first); absent while
     *  none. The GCS answers each with an addressed 1090 sys.approval. */
    approvals?: SupervisorApproval[];
    /** P3-03 — every "requires" namespace satisfied while a package loads. */
    caps_ok?: boolean;
    /** P4A-12 — last fence-install count (-1 = none yet → field absent). */
    fences?: number;
    /** P4A-04/4A-06 — the 1090 event-bus counters (fleet packages only):
     *  {out, in, dup, drop, gap, via:{srv|p2p|…}, pending, undelivered,
     *   undel, avg_delivery_ms, sq, sq_len, sq_drop} */
    bus?: {
        out?: number; in?: number; dup?: number; drop?: number; gap?: number;
        via?: { [path: string]: number };
        pending?: number; undelivered?: number; undel?: any;
        avg_delivery_ms?: number;
        sq?: string; sq_len?: number; sq_drop?: number;
    };
    /** P4A-08 W9 — the unit's world model: {n, det, dg, div:[party…]}. */
    wm?: { n?: number; det?: number; dg?: string; div?: string[] };
    /** P4A-04 — the unit's event log: envelopes its world model has
     *  latched so far (the live feed's reception proof). */
    seen?: SupervisorEventSeen[];
    /** P4F-05 — the launch-grant block (grant state + standby preflight);
     *  absent while the loaded role has no launch envelope */
    launch?: {
        grant?: string;             // 'none' | 'valid' | 'void' | 'used'
        id?: string;                // grant id8 prefix (wire broadcasts the prefix only)
        left_s?: number;            // grant seconds left (unit's clock)
        uses_left?: number;
        why?: string;               // void reason
        ready?: boolean;            // standby preflight result
        reasons?: string[];         // standby preflight blockers
        age_s?: number;             // age of the standby preflight report
        last_refusal?: string;      // last LAUNCH_REFUSED summary
    };
    /** P4F-02 — sticky evidence counters {n, bytes}. */
    facts?: { n?: number; bytes?: number };
    /** P4A-11 — phase-majority disagreement detail {maj}. */
    ph_div?: { maj?: string };
    /** reply to {a:"plan"} ONLY (then no other field is set): one mission's
     *  FC items for the map */
    plan?: SupervisorPlan;
}

/** 1087 "plan" reply — one mission of the loaded package */
export interface SupervisorPlan {
    pkg_hash: string;
    mission: string;
    trigger: string;            // "op.start" | "manual" | "event:<name>"
    priority: number;
    active: boolean;
    items: { s: number; c: number; ft?: number; mv: number[]; k?: string; st?: string }[];
}

/** CONST_TYPE_AndruavMessage_DE_Supervisor_Journal (1088) — one paged reply. */
export interface SupervisorJournalPayload {
    run?: string;               // run id these lines belong to
    from?: number;              // index of the first line in this page
    lines?: string[];           // formatted journal lines
    more?: boolean;             // true while more pages remain
    /** TASK-SG-10 — an {a:"journal", run} for a pruned/unknown run
     *  answers {run, err:"not_retained"} instead of a page. */
    err?: string;
    /** TASK-SG-10 — an {a:"journals"} reply is the unit's retained-run
     *  listing (run id, byte size, first/last line unix_ms), newest
     *  first; no page fields are set then. */
    journals?: SupervisorJournalEntry[];
}

/** TASK-SG-10 — one entry of the 1088 {a:"journals"} reply. */
export interface SupervisorJournalEntry {
    run: string;                // retained run id
    size: number;               // journal file size in bytes
    t0: number;                 // first line's unix_ms (-1 unreadable)
    t1: number;                 // last line's unix_ms
}

/**
 * CONST_TYPE_AndruavMessage_DE_Roster (1092) — P4A-07. One roster heartbeat
 * from a unit in an operation run (PROTOCOL.md roster wire format v1).
 */
export interface RosterPayload {
    v: number;                  // wire version (1)
    op?: string;                // operation name
    oh?: string;                // operation hash
    run?: string;               // run id
    src?: string;               // sender party id
    role?: string;              // package vehicle role
    st?: string;                // supervisor state: READY/RUNNING/PAUSED/...
    mis?: string;               // active mission id
    mst?: string;               // mission state
    bat?: number;               // battery % (-1 = unknown, e.g. static units)
    pos?: number[];             // [lat, lng, alt_rel_m] (baselocation on statics)
    hdg?: number;               // heading deg
    fly?: boolean;
    arm?: boolean;
    cap?: string;               // 16-hex capability hash
    wm?: string;                // 16-hex world-model digest
    ph?: string;                // current phase id
    oend?: boolean;             // P4A-11: the operation end condition fired
    t?: number;                 // fleet-ms stamp (0 when tq 0)
    tq?: number;                // clock quality 0/1/2 (CLOCK.md T3)
    terr?: number;              // clock error estimate ms
    hz?: number;                // the sender's roster rate (stale/lost thresholds)
    al?: number;                // P4B-07: current altitude layer (-1 static mission, -2 ground)
    stc?: boolean;              // a static unit (no FC); never flies / never layers
    pa?: number;                // SU-06: position fix age s (stale while present); absent = fresh
    sensors?: string[];         // static units: active sensor-lane missions
}

/**
 * CONST_TYPE_AndruavMessage_Unit_Capabilities (1089) — TASK-P3-02.
 * Full snapshot: {full:true, caps:{ns:{ch,module,ver,advert}|{src:"bridge"}},
 * state:{ns:{key:value}}}. Delta: {caps:{ns:entry|null}} and/or
 * {state:{ns:{changed keys}|null}} — null marks a removed namespace.
 */
export interface UnitCapabilitiesPayload {
    full?: boolean;
    caps?: { [ns: string]: any };
    state?: { [ns: string]: { [key: string]: any } | null };
}

/**
 * CONST_TYPE_AndruavMessage_ID — the unit identity message. Most fields are
 * optional because units send incremental ID updates; only the always-present
 * core identity fields are required.
 */
export interface IDPayload {
    GS: boolean;                // is GCS
    UD: string;                 // unit name
    DS: string;                 // description
    VT: number;                 // vehicle type
    VR: boolean;                // video recording
    GM: number;                 // gps mode
    p: string;                  // permissions
    FI?: boolean;               // use FCB IMU (optional, defaults false)
    TP?: number;                // telemetry protocol (optional, defaults Unknown)
    T?: number;                 // time sync
    AP?: number;                // autopilot
    m1?: any[];                 // module list
    dv?: string;                // DroneEngage version
    av?: string;                // Andruav version
    B?: boolean;                // GCS blocked
    C?: number;                 // telemetry level
    SD?: boolean;               // is shutdown
    FM?: number;                // flight mode
    AR?: boolean | number;      // arming (bool or bitmask)
    FL?: boolean;               // is flying
    z?: number;                 // flying last start time (ms)
    a?: number;                 // flying total duration (ms)
    DE?: boolean;               // DE pilot enabled
    DO?: number;                // DE pilot operation
    n?: number;                 // swarm formation as follower
    o?: number;                 // swarm formation as leader
    q?: string;                 // swarm following
    senderName?: string;        // envelope sender (fallback for setPartyID)
    [key: string]: any;         // home-location sub-message keyed by HomeLocation type, etc.
}
