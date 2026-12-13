# Operation v2 — `de.operation/2`

Reference for the operation file format introduced in TASK-01. The normative
machine-readable contract is `operation.v2.schema.json`; `validate.ts`
(`validateOperation`) is the normative gate — it produces `errors` (blocking)
and `warnings` (non-blocking, forward-compat).

An operation describes a whole multi-role mission: named vehicle **roles**,
a declared **event** vocabulary, a per-role **mission library** of typed
steps, contingency **handlers**, and optional **phases**. The GCS compiles an
operation into a per-vehicle package (TASK-03+); vehicles never reinterpret
the file.

---

## 1. Document envelope

| field | type | req | meaning |
|---|---|---|---|
| `fileType` | `"de_operation"` | yes | literal file-type marker |
| `schema` | `"de.operation/2"` | yes | literal schema id |
| `op` | id | yes | operation id, `^[a-z][a-z0-9_]*$` |
| `comment` | string | — | free text |
| `params` | object | — | operation constants (literals only) |
| `roles` | object | * | named vehicle slots — required iff `missions` is present |
| `events` | object | — | declared event vocabulary |
| `missions` | object | * | per-role mission library |
| `phases` | array | — | grouping, carried to the package; no execution semantics in P1 |
| `handlers` | object | — | contingency actions |
| `fences` | array | — | operation geofences (P4A-12, Appendix I) — compiled into every package |
| `places` | object | — | **MP-0297** — named place declarations (`name → place`); geometry bound from a `de.site/1` site file or the places panel; stripped at resolve, never on the wire |
| `assumptions` | array | — | **MP-0297** — AI-authored assumptions (`{id, text}`) the operator acknowledges before deploy; stripped at resolve |
| `inputs` | object | — | **MP-0333** — bind-time input declarations (`name → {kind, role, why?, default?}`); `kind` is `<ns>.<resource-class>` on the PF-02 advert surface, `role` names the role whose bound unit supplies the value. Action `with` resource params reference one as the whole-string value `'$input.<name>'`; the resolve pass substitutes the bound value before compile and strips this member — the op stays fleet-agnostic |

`*` `roles` may be omitted only when `missions` is omitted too (an empty op
is legal). If `missions.<role>` exists, `roles.<role>` must be declared.

Unknown keys at every level produce a **warning**, not an error — except a
missing/wrong `fileType`/`schema` at the root, which is an error.

### Reserved `${…}` syntax

A string value that is **exactly** `"${…}"` is a Phase 4B *expression*
(P4B-02): it is parsed at validation and evaluated at template
instantiation. There is **no string interpolation** — `${` must span the
whole value. Expressions are allowed **only** in this whitelist
(P4B-01); anywhere else — including object keys — the Phase 1 error stays
("expressions are reserved for Phase 4B"):

| field | notes |
|---|---|
| `gen.params.*` | template generator params |
| `allocate.*` (except `policy`) | sector partition fields |
| `precheck[]` | boolean gate expressions |
| `trigger.when` | template/sensor trigger predicate |
| `each_point.actions[].with.*` | template point action arguments |
| `each_point.actions[].precheck[]` | dispatch-time action guards (MP-0519) |
| nav-step `pos` / `alt` inside a template | (templates take no `steps` in 4B) |
| sensor `do.with.*` | only when the sensor mission's trigger is an event |

Roots available per context (validator-checked): `event` (trigger event:
`n`, `p`, `src`, `t`, `tgt` — `src` is the **source unit's** party id;
a payload field such as a gpio notification's `src` cause is
`event.p.src`), `target` (on `sys.target_*`/target-bearing
events: `tid`, `cls`, `pos`, `unc_m`, `conf`, `st`), `self` (`pos`,
`bat`, `role`, `party`, `alt_layer`), `op` (`area`, `params`), and
`alloc` — **only inside a template that declares `allocate`**
(`sector`, `index`, `n`, `layer`, `layer_alt`). Sensor expressions never
see `alloc`.

### Reserved `@name` syntax (MP-0297)

A string value that is **exactly** `"@name"` (`^@[a-z][a-z0-9_]*$`) is a
**place reference**: it names a declaration in `op.places`. Like `${…}`
there is no interpolation — the ref must span the whole value. The
operation declares only `type` (+ optional `hint`); geometry is bound
from a `de.site/1` site file or the places panel, and a pure resolve
pass substitutes it **before compile** — a `@name` never reaches the
wire, so a named-place op compiles identically to its inline-coordinate
equivalent.

MVP acceptance points: nav/gate/branch step `pos`, pattern `area` /
`path` / `center`, `fences[].place`, and `gen.params` geometry fields.
DE-0001 adds `op.area` and `allocate.region`/`clip`: a bound `polygon`
place may serve them, and the resolve pass substitutes its plain points
— a named-place op compiles byte-identical to the inline-polygon one
(an inline polygon array is accepted on `region`/`clip` too).
`role.launch.area` is still deferred. Place kinds: `point` (`pos`),
`polygon` / `polyline` (`points`;
`route` is a legacy alias of polyline — old files read the same), `circle` (`center` + `radius_m`); hints are
advisory only (`home`, `pad`, `patrol`, `search`, `staging`). A place
has no behaviour of its own: what links to it decides. A keep-out area
is a fence with `keep: "outside"`; the old `keep_out` hint still
validates and load drops it. A declaration marked `"placeholder": true` carries
provisional geometry for editing — resolve refuses until it is bound.

### Reserved namespaces

| namespace | meaning |
|---|---|
| `op.*` | operation lifecycle events emitted by the supervisor, e.g. `op.start`, `op.complete` |
| `sys.*` | system events emitted by the fleet/supervisor (P4A-02, table below) |
| `v1.<int>` | legacy integer channel events imported from `de_plan` v1, e.g. `v1.42` |
| `manual` | reserved trigger keyword — operator activation |
| `standby` | reserved branch target — "park at this mission's end hold"; **cannot be used as a mission id** |
| `end` | reserved step id — the compiler names the mission end-block manifest rows `end` |

Only `v1.<int>` may be declared under `events` (the v1 importer does this).
Declaring any other `op.*`, `sys.*` or `v1.*` name is an **error**. The
reason is safety: a plan that declares and emits `op.start` would
re-activate every `op.start` mission.

The known `sys.*` events (P4A-02 — usable in gate conditions, triggers,
phase `enter_on` and `end.on`; **never** in `emit`):

| event | payload | emitted when |
|---|---|---|
| `sys.peer_lost` | `{party, role}` | a bound peer stops reporting |
| `sys.peer_back` | `{party, role}` | a lost peer reports again |
| `sys.phase_entered` | `{id}` | a phase's `enter_on` event makes it current |
| `sys.op_end` | `{}` | an `end.on` event ends the operation |
| `sys.target_new` | `{tid, cls, pos, unc_m, conf}` | the world model adds a detection |
| `sys.target_update` | `{tid, cls, pos, unc_m, conf}` | the world model tracks a detection |
| `sys.target_state` | `{tid, cls, st}` | a tracked target changes state |
| `sys.alloc.bid` | `{aid, party, pos, bat, cur_prio, idle, t}` | **P4B-05** — an eligible vehicle bids for an allocated template firing |
| `sys.alloc.assign` | `{aid, prec, coord, bidset, bidset_hash, region, sectors}` | **P4B-05** — the coordinator (GCS `prec:2`, lowest bidder `prec:1`) publishes the sector split |
| `sys.alloc.claim` | `{aid, index, party, bidset_hash}` | **P4B-05** — an assigned vehicle claims its sector |
| `sys.alloc.release` | `{aid, index, party}` | **P4B-05** — a claimant withdraws its sector (lost claim conflict) |
| `sys.alloc.progress` | `{aid, index, party, done}` | **P4B-05** — reserved (P4B-06 reassignment) |

The `sys.alloc.*` events are never facts and never latch — they are
allocation state-machine traffic between the vehicles and the GCS
coordinator; the aid is `sha256("<mid>|<mid>|<eid|0>")` first 16 hex.

A `sys.*` (or `op.*`) name not in this list may still be *referenced*
(forward compatibility — a newer system may emit it) but the validator
**warns**: on this system version it will never fire.

---

## 2. Roles

```jsonc
"roles": {
  "cam_scout": { "count": 1, "vehicle": "copter", "requires": ["camera"] }
}
```

| field | type | req | meaning |
|---|---|---|---|
| `count` | int ≥ 1, or `{"min": int≥1, "max": int≥1}` | yes | vehicles bound at deploy time; object form needs `min ≤ max` |
| `vehicle` | `copter` \| `plane` \| `rover` \| `any` \| `static` | — | default `"any"`; `static` = no flight lane (sensor missions only) |
| `requires` | string[] | — | capability namespace ids (bind-time check, TASK-05 / Phase 3) |
| `start` | `air` \| `ground` | — | **P4B-09** — default `air`; `ground` roles sit until a template activation launches them |
| `auto_launch` | bool | — | **P4B-09** — `start:"ground"` only; the supervisor may launch after a launch approval |
| `launch` | object | — | **P4F-04** — the unattended-launch envelope (Appendix J); needs `start:"ground"` + `auto_launch:true` |
| `layer` | int ≥ 0 | — | **P4B-07** — reserved altitude-layer index (`< alt_layers.count`, unique per role) |

A `static` role may not set `start`, `auto_launch`, `launch` or `layer`.

Role names match `^[a-z][a-z0-9_]*$`.

---

## 3. Events

Declared event names match `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$` (dotted,
at least one dot — `person.candidate`), or are legacy `v1.<int>` names.
Declaring any other name in a reserved namespace (`op.*`, `sys.*`, `v1.*`)
is an **error** (see Reserved namespaces).

```jsonc
"events": {
  "person.candidate": { "payload": { "pos": "geo", "conf": "number" } },
  "target.vehicle":   { "payload": { "pos": "geo", "unc_m": "number", "conf": "number" },
                        "target": "vehicle", "ttl_s": 120 }
}
```

`payload` maps field names to types: `geo` \| `number` \| `string` \| `boolean`.

Two optional declaration fields were added in Phase 4A:

| field | type | meaning |
|---|---|---|
| `ttl_s` | int 1..86400, default **300** | event time-to-live: receivers ignore the event after `t + ttl_s` (P4A-04) |
| `target` | class name `^[a-z][a-z0-9_]*$` | the event is a **detection** of that class and feeds the world model (P4A-08). Its payload **must** declare `pos:"geo"`; `unc_m`/`conf` (`number`) are conventional |
| `persist` | `"run"` \| `"ttl"`, default `"ttl"` | **P4F-01** — `"run"` declares the event a **fact** (below). An event with `target` is implicitly a fact. |
| `serves` | class name `^[a-z][a-z0-9_]*$` | **P4B-08** — emitting this event marks the named target class **served** (e.g. `payload.dropped` serves `"person"`). The payload **must** declare `tid:"string"`. |
| `classes` | non-empty array of distinct strings, 1–64 chars | **B4-02** — the detector labels that count for this `target` (valid only together with `target`). Labels need not match the class-id pattern (`"cell phone"`, `"human"` are fine). When present, a payload `class` string counts only if listed — the equality-against-`target` rule is *replaced*, not extended. A missing/null payload `class` still counts. The world-model target class is always `target`. |

**Position stamping (MP-0521).** When a declared event's payload schema
carries `pos:"geo"` and the producer omits `pos` (or sends `null`), the
supervisor stamps the emitting unit's own position before the event
latches or rides the fleet bus — a module like `de_precland` knows the
failure happened but has no fix of its own. A `target` detection is
never stamped: its `pos` is the target's, not the unit's. A producer
that knows a better position (the detection point, not the vehicle)
should send `pos` itself and the stamp is skipped.

### Facts and signals (P4F-01)

Most events are **signals** — "go now" matters for a few minutes, then is
stale. Some events are **facts** — "the person was found here" stays true
for the whole run. An operation says which is which:

```jsonc
"events": {
  "target.found":    { "persist": "run", "payload": { "pos": "geo", "conf": "number" } },
  "go.now":          { "ttl_s": 60 },                          // a signal, as before
  "detect.detected": { "target": "person", "payload": { "pos": "geo" } }  // implicitly a fact
}
```

| | signal (`persist:"ttl"`, default) | fact (`persist:"run"`, or any `target` event) |
|---|---|---|
| expiry | `t + ttl_s` (default 300 s) | never — until the run ends |
| payload kept by receivers | no (the latch keeps the name) | **yes** — `fact(name)` / `facts(name)` read it |
| late/offline/rebooted peer | misses it after the TTL | served by **any** holder — a peer or the GCS (P4F-03) |
| survives a companion reboot | no — pending signals are dropped | yes — restored from the run state (P4F-02) |

Rules (validator-enforced):

- `persist:"run"` and `ttl_s` together are an **error** — one meaning only.
  `persist:"ttl"` on a `target` event is an **error** (detections are
  facts); `ttl_s` on a `target` event is a **warning** and is ignored.
- A fact **must declare its payload**, and the declared payload estimate
  must stay ≤ **2 KB**; at most **64** sticky names per operation.
- A fact emitted inside a mission that can repeat (`end:"repeat"` or a
  branch cycle) is a **warning** — every emit is a new fact and the store
  is bounded.
- A `gate`, `branch` or condition term may carry `max_age_s` (int
  1..86400) to ignore a fact received more than that many seconds ago on
  the waiting unit — sticky events only. On `gate` it applies to the
  `{event}` form; for `all_of`/`any_of` put `max_age_s` on each term. It
  never replaces `timeout`/`on_timeout`.

```jsonc
{"id":"g1", "gate":{"event":"target.found", "max_age_s":600},
 "timeout":300, "on_timeout":"rtl"}
{"id":"g2", "gate":{"all_of":[{"event":"detect.detected","from":"scout","n":1,"max_age_s":900}]},
 "timeout":300, "on_timeout":"rtl"}
```

The compiler lists the facts in `fleet.event_sticky` (sorted) so every
vehicle knows them without reading the operation; `fleet.event_ttl` keeps
the TTL events only — the two lists are disjoint. A pre-P4F de_comm
ignores `event_sticky` and treats every event as a TTL event (degraded:
the fact then expires by the `event_ttl` default).

Where an event name is expected, the accepted sets differ:

| context | accepts |
|---|---|
| `gate` conditions, `branch.if_event`, phase `enter_on`, `end.on` | declared event, reserved name (`op.*`, `sys.*`), or `v1.<int>` |
| `emit` | declared event or `v1.<int>` (op/sys events are emitted by the system) |
| `trigger` | `manual`, declared event, reserved name, or `v1.<int>` |

---

## 4. Mission library

```jsonc
"missions": {
  "cam_scout": {
    "wide_search": {
      "trigger": "op.start",
      "priority": 10,
      "params": {},
      "steps": [ ... ],
      "end": "hold",
      "end_backstop": { "timeout": 300, "then": "rtl" }
    }
  }
}
```

| field | type | req | meaning |
|---|---|---|---|
| `trigger` | string \| `{"event": name, "when"?, "once_per"?}` | yes | activation: `manual`, `op.start`, declared/reserved/v1 event. **P4B-01** adds `when` (a `"${…}"` boolean predicate over the event) and `once_per` (`target` \| `event` \| `run` dedup; `target` needs a `sys.target_*`/target-bearing event) — event triggers only |
| `priority` | int | — | default 0; used by the supervisor for preemption |
| `on_busy` | `queue` \| `drop` \| `replace` | — | **MP-0499** — what a trigger for this mission does while the lane is busy: `queue` (default) keeps it in the supervisor's FIFO queue, `drop` discards it, `replace` lets a newer trigger for this mission replace the kept one. The compiler writes the field into the package mission only when it is not `queue`; an older unit ignores it and queues |
| `color` | `#rrggbb` (lowercase) | — | map line colour, display only; waypoint icons take its RGB complement |
| `params` | object | — | per-mission literal constants |
| `steps` | array | yes\* | ≥ 1 step; \*forbidden together with `gen` (P4B-01) |
| `gen` | `{type, params?}` | templates | **P4B-01** — a P4B-03 generator (`lawnmower`, `expanding_square`, `orbit`, `transit`, `deliver`); makes this mission a **template** (below) |
| `allocate` | `{policy, split, region, clip?, max_n, bid_window_s}` | — | **P4B-01** — partition the trigger region among bidders; absent = the triggered vehicle flies the whole body |
| `precheck` | `"${…}"`[] | — | **P4B-01** — boolean expressions; all must be true to bid/activate |
| `each_point` | `{actions: [{on, do, with?, approval?, precheck?}]}` | — | **P4B-01** — actions anchored to every generated point (`on: reached\|start`); **MP-0519** — `precheck` guards dispatch |
| `approval` | `auto` \| `operator` \| `{auto_with_veto: s}` | — | **P4B-09** — template activation approval; default `auto`, resolved to `operator` when the template carries `payload.*` actions or the role starts on the ground. On a `start:"ground"` + `auto_launch:true` role, `auto` is accepted only when `params.allow_auto_physical` opts the operation in — the launch is then gated by the template's `precheck` list (MP-0518) |
| `transit` | bool | — | **P4B-07** — prepend a climb-first transit to the generated body (default `true` when `allocate` is present) |
| `end` | `hold` \| `rtl` \| `land` \| `repeat` | yes | what the **supervisor** does on completion; `repeat` is sensor missions only (Appendix G) |
| `end_backstop` | `{timeout: s>0, then: rtl\|land}` | — | what the **FC** does if the companion never acts; default `{timeout:300, then:"rtl"}`; illegal in sensor missions |
| `on_exit` | `[{do, with?}]` | — | **sensor missions only**: capability actions run best-effort when the pass exits (before repeat/end) |
| `repeat_min_s` | number ≥ 1 | — | **sensor missions only**: minimum seconds between repeat starts when `end:"repeat"`; default 5 |

### Mission templates (P4B-01)

A mission with `gen` is a **template**: it has no static `steps` — the
route is generated at activation from the trigger event, the allocation
result and the operation context. The compiler emits **no `fc_items`**
for it; the recipe ships in the package's `templates` map
(`de.package/2.3`) plus a position-independent end block
(`post_items`/`post_rows`: timed hold → contingency → unbounded guard at
lat/lng 0 = "current position").

```jsonc
"sector_scan": {
  "trigger": { "event": "sys.target_new", "when": "${target.cls == 'phone'}", "once_per": "target" },
  "priority": 30,
  "precheck": ["${self.bat >= 40}"],
  "allocate": { "policy": "partition", "split": "strips",
                "region": "${square_around(target.pos, max(300, 3 * target.unc_m))}",
                "clip": "op.area", "max_n": 6, "bid_window_s": 5 },
  "gen": { "type": "lawnmower",
           "params": { "area": "${alloc.sector}",
                       "spacing": "${footprint_spacing(alloc.layer_alt, 62.2, 0.3)}",
                       "alt": "${alloc.layer_alt}" } },
  "each_point": { "actions": [ { "on": "reached", "do": "camera.capture" } ] },
  "approval": "auto",
  "end": "hold", "end_backstop": { "timeout": 120, "then": "rtl" }
}
```

Template rules: `gen` xor `steps`; `allocate.policy` is `partition`;
`split` is `strips`|`grid`; `region`/`clip` are `"${…}"` polygon
expressions, the literal `op.area`, a `"@name"` `polygon` place or an
inline polygon array (DE-0001 — a place ref resolves to its plain points
before compile); `precheck`/`gen.params`/
`each_point.actions[].with`/`each_point.actions[].precheck`/`allocate.*`
are the whitelisted expression fields (§1). An action whose `approval` ≠
`auto` must anchor on a hold item — for templates only `deliver`'s
generated `drop_hold` qualifies, and `hover_s ≥
params.approval_timeout_s`. Sensor missions never carry
`gen`/`allocate`/`each_point` ("sensor missions generate no geometry")
and may not run `payload.*` actions (B1 — no hold anchor).

**Action prechecks (MP-0519).** An `each_point` action may carry
`precheck: ["${…}", …]`; static step actions may not. Unlike mission
`precheck`, these expressions are **not** evaluated at template
activation. The compiler copies them verbatim onto each generated action
row (`de.package/2.7`), and the vehicle supervisor evaluates them in
order when the anchor fires against the live dispatch context — the
activation's `event`, its current `target`, the live `self` snapshot and
`op` (`alloc` is instantiation-only and is rejected here). Every entry
must be boolean `true`; `false`, a non-boolean value, an expression
error or malformed row data refuses **only that action** and never
dispatches it. An approval-gated action is checked once at the anchor
before its approval request and again immediately before dispatch after
the grant — operator approval is permission, not a frozen fact snapshot.
Each decision journals `ACTION_ALLOW` or `ACTION_REFUSED` with the action,
row, activation cause event id/source, stage (`anchor`/`grant`) and the
evaluated evidence values.

**Automatic ground launch (MP-0518).** A `start:"ground"` +
`auto_launch:true` role normally launches only after an operator
approves. When the operation sets `params.allow_auto_physical: true`, a
template whose own `approval` is `auto` may launch the vehicle by itself:
the supervisor evaluates every `precheck` expression when the trigger
fires and activates only when all of them are boolean `true` — a `false`
value or an expression error leaves the vehicle disarmed. The launch
still rides the normal controlled-launch sequence (load-only upload →
preflight → non-forced arm → goto), and a declared `launch` envelope
still route-checks the generated segment; a route refusal falls back to
the live operator approval. The decision journals `LAUNCH_AUTO` (or
`LAUNCH_AUTO_REFUSED` with the failed index, result and the evaluated
precheck evidence). The site switch `sv_allow_auto_launch` must still be
on — the opt-in never overrides it. An `auto`-approved template with an
empty `precheck` list compiles but draws a validator warning: the launch
then has no operation-level gate.

### Operation-level additions (P4B-01/07/08/09)

| field | type | meaning |
|---|---|---|
| `area` | `[[lat,lng],…]` \| `"@name"` | the convex search boundary (3..200 points, ≤ 20 km across); `allocate` clips to it as `op.area`; DE-0001 — or a `"@name"` `polygon` place (resolves to the plain polygon before compile) |
| `alt_layers` | `{base, step, count}` | shared altitude layers (relative frame): layer i flies at `base + i·step`; `step ≥ params.min_vsep_m` |
| `confirm` | `{<class>: policy}` | **P4B-08** — per-target-class confirmation: `operator_confirm` \| `k_sources_within` (`k`, `d_m` req) \| `auto` (`min_conf`?) \| `{auto_with_veto: s}`; keys must be declared `target` classes |
| `params` | `{name: literal}` | op-level constants readable as `op.params.x` — also the typed defaults: `min_hsep_m` (20), `min_vsep_m` (5), `sep_policy` (`alert`\|`block_new`), `approval_timeout_s` (120), `launch_min_bat` (60), `allow_auto_physical` (false — MP-0518 signed-plan opt-in for automatic physical approval, incl. ground launches) |

## 5. Steps

Every step has an `id` unique within its mission (`^[a-z][a-z0-9_]*$`) and
**exactly one** discriminator key: `nav` \| `set` \| `gate` \| `emit` \| `branch` \| `do` \| `pattern`.
A mission with **no `nav`, no `set` and no `pattern`** step is a **sensor mission** —
its steps are executed on the unit's own cursor, never on the FC
(Appendix G). `do` steps, `on_exit`, `repeat_min_s`, `end:"repeat"`,
`on_timeout:"end"` and `emit.payload_from` are valid in sensor missions
only.

### `nav` — navigation item (closed enum)

`pos` is `[lat,lng]` or `[lat,lng,alt]`; lat ∈ [-90,90], lng ∈ [-180,180],
alt in metres.

| `nav` | required | optional | notes |
|---|---|---|---|
| `takeoff` | `alt` (m > 0) | — | |
| `wp` | `pos` **with alt** | `frame`, `accept_radius`, `actions` | `frame`: `rel`(default)\|`abs`\|`terrain` |
| `loiter` | `pos` **with alt** + exactly one of `time`(s>0) \| `turns`(int≥1) \| `unlim:true` | `frame`, `accept_radius`, `radius` (m>0), `actions` | `radius` omitted = vehicle default |
| `land` | — | `pos` | lands at pos, or current position |
| `rtl` | — | — | never reliably "reached" |
| `guided` | `pos` **with alt** | `frame`, `accept_radius`, `actions` | goto (GUIDED_ENABLE marker) |

`takeoff` and `land` accept a 2-element `pos`. `wp`, `loiter` and `guided`
need the altitude, so a 2-element `pos` is an error there.

`actions` (nav steps only): `[{ "on": "start"|"reached", "do": "<action id>", "with": {} }]`.
`do` is a capability action id in dotted form (e.g. `camera.capture`) —
checked against the capability stub list in TASK-05; in Phase 1 any
well-formed name passes. `on:"reached"` is **illegal** on `rtl` and on
`loiter` with `unlim:true` (never reliably reached).

### `set` — DO items, not navigation

`set` steps compile to MAVLink DO/CONDITION items, which run while the
*next* nav item is active and which `MISSION_CURRENT` never reports.
Semantics: **"applies from the next nav leg."** A `set` step must therefore
be followed (later in the same mission) by at least one positioned `nav`
step — any nav kind except `rtl` counts.

| `set` | required | optional |
|---|---|---|
| `speed` | `speed` (m/s > 0) | — |
| `yaw` | `deg` | `rate` (deg/s; 0 = firmware default) |

(P4B-03A adds a third internal kind, `cam_trigg`, produced only by
`pattern` expansion — authoring it directly is an error. See Appendix B.)

### `gate` — hold until a condition

```jsonc
{"id":"g1", "gate":{"event":"x.ready"}, "timeout":120, "on_timeout":"rtl",
 "pos":[30.1,31.2,60]}
```

| field | req | meaning |
|---|---|---|
| `gate` | yes | a **condition** — exactly one of the forms below; may carry `max_age_s` (P4F-01, `{event}` form only) |
| `timeout` | yes | seconds > 0 |
| `on_timeout` | yes | `rtl` \| `land` \| `continue` \| `hold`; sensor missions: `continue` \| `end` |
| `pos` | — | hold position; default = previous positioned nav pos (flight lane only — sensor gates hold nothing) |
| `radius` | — | hold loiter radius, m > 0 (plane); omitted = vehicle default |

Condition forms (exactly one key; added in Phase 4A except `{event}`):

| `gate` value | releases when |
|---|---|
| `{"event": "x.ready"}` | the event fires — the Phase 1 form |
| `{"all_of": [term, …]}` | every term is satisfied |
| `{"any_of": [term, …]}` | at least one term is satisfied |
| `{"time_at": {"after_start_s": 300}}` \| `{"time_at": {"at_ms": <unix ms>}}` | operation-relative / wall-clock time is reached |
| `{"arrive_at": {"after_start_s": 600}}` \| `{"arrive_at": {"at_ms": <unix ms>}}` | like `time_at`, but tied to a *nav arrival* — flight missions only (see below) |

A condition **term** is an event name, or `{"event": name, "from": role, "n": N}`
where `n` is `1..roles[from].count` or `"all"`: *"n distinct vehicles of
role `from` have fired `event`"* (`"all"` = every vehicle bound to the role
at deploy). `from` and `n` are required together. A term may also carry
`max_age_s` (P4F-01 — sticky events only). Nested
`all_of`/`any_of`/`time_at`/`arrive_at` are an error. `gate.timeout`
shorter than a `time_at`/`arrive_at` `after_start_s` is a **warning**
(the backstop would fire first — its timer starts at arrival at the
gate, not at run start).

`arrive_at` additionally records on the manifest row (Appendix H):

- `leg_m` — distance from the hold position to the **next positioned nav
  item**, so the vehicle can plan the arrival; an error if no such item
  follows, or if a `gate`/`branch` comes before it (the leg would not be
  flown straight from this gate),
- `leg_speed` — the speed in force on that leg: the last `set.speed`
  between the gate and the target nav item, else the last one earlier in
  the mission, else `null` (the vehicle's current speed).

**Sensor missions** accept every condition form **except** `arrive_at` —
there is no positioned next nav item. The normalized `cond` is copied onto
the sensor `gate.hold` step.

**Position rule (gate and branch).** Without its own `pos`, a gate or
branch holds where the previous positioned nav step ended (`takeoff`
counts). It is an **error** when there is no such position: the step is
the first in its mission, or the preceding nav step is `rtl`. A gate that
has its own `pos` also provides the position for a following positionless
gate or branch.

### `emit` — fire an event

```jsonc
{"id":"e1", "emit":"search.done", "payload":{"conf":0.9}}
```

`emit` names a declared event (or `v1.<int>`); `payload` is a free-form
object. **Sensor missions only**: `payload_from:"<step id>"` copies the
payload of an **earlier** `gate`/`branch` step's event; `payload_from:"trigger"`
copies the activation event's payload (an event trigger, or a branch that
jumped here — `manual`/`op.start` activations carry `{}`, which the
validator warns about when only some activations carry a payload).
Literal `payload` keys override the copied ones.

Scope: an `emit` always reaches this unit's modules and supervisor. It
reaches **other units** only on the 1090 fleet bus — a fleet package, a
started run, a declared name — so a `trigger`, `gate` or `branch` that
expects another unit's event only works inside a fleet package; on a
non-fleet package every event stays local to its unit.

### `branch` — a gate with two exits

```jsonc
{"id":"b1", "branch":{"if_event":"person.candidate",
                     "then":"orbit_track",
                     "else":"standby"},
 "timeout":60, "on_timeout":"else"}
```

Holds until `if_event` fires (→ `then`) or `timeout` expires (→
`on_timeout`). `branch` may carry `max_age_s` (P4F-01): a fact latched
longer ago than that does not take the `then` exit — sticky events only.
`then`/`else` are mission ids in the **same role library**,
or the reserved target `standby` (park at this mission's end hold).
Branching to the mission itself is allowed (a loop) and produces a
**warning**. `on_timeout` ∈ `else` \| `rtl` \| `land`; `"else"` requires
`else` to be present. A `branch` must be the **last step** of its mission —
anything after it is unreachable. `pos` and `radius` work as for `gate`,
including the position rule. **Sensor missions**: `on_timeout` is `else`
only; `else` itself may be omitted and defaults to `standby` (end this
pass).

### `do` — run a capability action (sensor missions only)

```jsonc
{"id":"scan", "do":"sdr.scan", "with":{"f_start":868000000,"f_end":870000000},
 "timeout":10, "on_error":"end"}
```

The supervisor invokes the capability on its own step cursor and **waits
for the result** — there is no FC item. `timeout` (s > 0) defaults to 10;
`on_error` is `continue` \| `end` (default `end`: a failed action ends
this pass). `do`/`with` are checked against the capability registry
exactly like `actions[].do` on nav steps. A `do` step in a mission that
has `nav`/`set` steps is an **error** — use `actions` there.

### `pattern` — parametric survey / corridor / orbit (P4B-03A)

```jsonc
{"id":"survey_a", "pattern":"survey",
 "area":[[30,31],[30.002,31],[30.002,31.002],[30,31.002]],
 "spacing":40, "alt":60, "frame":"terrain",
 "cam_trigger":"auto",
 "footprint":{"hfov_deg":73,"vfov_deg":53,"side_overlap":0.7,"front_overlap":0.8}}
```

A `pattern` step describes a parametric flight pattern; the compiler
expands it into ordinary `nav`/`set` steps through the P4B-03 geo core —
the same engine the planner and the runtime generators use, so the
authored intent, the preview and the FC items can never diverge. The
authored operation keeps the `pattern` step (it is what is saved, shown in
the editor and hashed into `op_hash`); expansion is compile-time only.
Flight missions of non-static roles only — a `pattern` step makes its
mission a flight mission exactly like `nav`.

| field | patterns | required | meaning |
|---|---|---|---|
| `pattern` | all | yes | `survey` \| `corridor` \| `orbit` \| `expanding_square` |
| `area` | survey | yes | simple polygon `[[lat,lng],…]` ≥ 3 points, **concave OK** (authoring only — the runtime generators stay convex) |
| `path` | corridor | yes | polyline `[[lat,lng],…]` ≥ 2 points |
| `width` | corridor | yes | corridor width, m > 0 |
| `center` | orbit, expanding_square | yes | `[lat,lng]` |
| `r` / `turns` | orbit | yes | radius m > 0 / integer turns 1..20 |
| `step` / `max_r` | expanding_square | yes | leg step m > 0 / stop radius m ≥ 0 |
| `alt` | all | yes | altitude of every generated item, m > 0 |
| `frame` | all | — | `rel`(default) \| `abs` \| `terrain`, passed through to every item (`terrain` = ArduPilot's own terrain database — no compiler DEM) |
| `spacing` | survey, corridor | exactly one of `spacing` \| `footprint` | lane spacing, m ≥ 2 |
| `footprint` | survey, corridor | ⤴ | `{hfov_deg, vfov_deg?, side_overlap, front_overlap?}` — derives spacing `2·alt·tan(hfov/2)·(1−side_overlap)`; `vfov_deg` + `front_overlap` are needed only for `cam_trigger:"auto"` |
| `heading` | survey, expanding_square | — | lane/leg heading, degrees (default = longest edge, the P4B-03 rule) |
| `start` | survey, corridor | — | `nearest` (default) \| corner option index 0..3 — the 4 P4B-03 start corners; `nearest` uses the last positioned `nav` step before the pattern, else corner 0 with the info note `PAT-START-DEFAULT` |
| `overshoot` / `inset` | survey, corridor | — | metres to extend past / pull in at each lane end (turn room), default 0 |
| `accept_radius` | all | — | waypoint acceptance, default 5; also the lane-drop floor |
| `speed` | all | — | m/s; emits one `set.speed` before the first lane |
| `cam_trigger` | all | — | `off` (default) \| `auto` \| `{"dist_m": m}` — **per-lane** distance camera triggering; `auto` derives `2·alt·tan(vfov/2)·(1−front_overlap)` (≥ 1 m) |
| `lane_actions` | all | — | `{start:[StepAction], end:[StepAction]}` — ≤ 4 actions per list, `on:"reached"` only; `start` anchors to each lane's geometric `_a` item, `end` to `_b`, regardless of the direction the lane is flown |
| `actions` | all | — | as `nav` actions: `on:"start"` anchors to the pattern's first expanded item, `on:"reached"` to its last |

Expansion semantics (see Appendix B):

- A survey lane compiles to `wp <first>` + `cam_trigg <dist>` +
  `wp <last>` + `cam_trigg 0` on the FC stream — the trigger is **off
  during turns and transits**, and a mid-survey resume re-arms it at the
  next lane start. `cam_trigger` produces `set.cam_trigg` manifest rows;
  it is an internal `set` kind that cannot be authored directly.
- Manifest rows of expanded items carry `step:` the pattern's `id` plus
  `sub:` the geometric tag (`lane<k>_a`/`_b`, `c<c>_lane<k>_a`/`_b` for
  concave cells, `entry`/`orbit`, `leg<n>`).
- Corridor: `floor(width/spacing)+1` offset lanes centred on the path
  (miter joins), flown alternately forward/back starting at the lane
  nearest the start. A turn so sharp that the inside offset lane folds
  is the validator error `PAT-CORRIDOR-TURN`.
- Concave survey: the polygon is split into lane-monotone cells flown in
  greedy nearest-entry order; a cell-to-cell transit leaving the area
  warns `PAT-TRANSIT-OUTSIDE`.
- A footprint with `frame ≠ terrain` warns `PAT-FOOTPRINT-REL` (the
  altitude is not above ground, so image overlap varies with terrain).
- Expansion is capped at 400 items per pattern.

**Worked example** — a photogrammetry survey over an L-shaped field,
terrain-following, camera triggered by distance:

```jsonc
{"id":"survey_l", "pattern":"survey",
 "area":[[30,31],[30.002,31],[30.002,31.001],
         [30.001,31.001],[30.001,31.002],[30,31.002]],
 "alt":60, "frame":"terrain",
 "footprint":{"hfov_deg":73,"vfov_deg":53,"side_overlap":0.7,"front_overlap":0.8},
 "cam_trigger":"auto",
 "lane_actions":{"start":[{"on":"reached","do":"camera.record","with":{"on":1}}],
                 "end":[{"on":"reached","do":"camera.record","with":{"on":0}}]}}
```

The footprint gives ~26.6 m lanes; every lane emits `wp` + `DO_SET_CAM_TRIGG_DIST
11.97` + `wp` + `DO_SET_CAM_TRIGG_DIST 0`, and a `camera.record` action row
at each geometric lane end — the golden `pattern_survey_concave_terrain`
pins the whole package.

---

## 6. Handlers

```jsonc
"handlers": { "comm_lost": "continue", "battery_low": "rtl",
              "peer_lost": "hold_gates" }
```

Keys: `comm_lost` \| `battery_low` \| `geofence` \| `peer_lost`.
Actions: `continue` \| `rtl` \| `land`; `peer_lost` additionally accepts
`hold_gates` — when a bound peer stops reporting, hold this vehicle at its
current gate (do not release, do not fire its `on_timeout`). Unknown
handler keys are **errors** — a typo would silently drop a safety rule.

## 7. Phases

```jsonc
"phases": [ {"id": "search", "missions": ["wide_search"]},
            {"id": "strike", "enter_on": "target.vehicle",
             "missions": ["strike_mission"]} ]
```

Grouping carried to the package. Referencing an unknown mission id is a
warning. Phase 4A adds **`enter_on`**: a declared/reserved event that
activates the phase (the supervisor then emits `sys.phase_entered`); a
phase without it enters in declaration order as before.

### Operation `end`

```jsonc
"end": { "on": ["strike.done", "timeout"],
         "then": { "scout_a": "rtl", "strike": "land" } }
```

`on` is one event name or a list (declared/reserved/`v1.<int>`) — the first
firing ends the operation. `then` maps roles to `rtl` \| `land` \|
`hold`; `"*"` covers every role not listed. A role neither listed nor
covered by `"*"` falls back to `rtl` (`hold` for a sensor-only role) and
the validator warns. A sensor-only role (static, or no flight mission) may
only use `hold` — it cannot fly home or land — and that includes a `"*"`
that would reach it: list it with `hold` or make `"*"` `hold`. The supervisor emits `sys.op_end` and tells
each vehicle to run its role's action or its mission `end` state, whichever
applies first.

**Post-end recovery lane (MP-0521).** The operation end does not freeze
the vehicle: while it is still airborne on the return leg, a declared
event may still activate a **static** mission — the island-rescue
`deck.landing_failed` → `safe_land_fallback` path is the reference case.
Templates stay suppressed (their approval/allocation machinery is wound
down at end), a manual `activate` is refused as before, and a mission
still active at end is *abandoned*, not parked — it cannot resume
mid-landing. The activation and the event's `reason` are journaled, and
the run still completes on disarm. Author recovery missions as ordinary
event-triggered static missions; there is no separate "recovery" flag.

---

## 8. Worked example — schema sketch

```jsonc
{
  "fileType": "de_operation",
  "schema": "de.operation/2",
  "op": "sar_forest",
  "roles":   { "cam_scout": {"count": 1, "requires": ["camera"]} },
  "events":  { "person.candidate": {"payload": {"pos": "geo", "conf": "number"}},
               "x.ready": {}, "search.done": {} },
  "missions": {
    "cam_scout": {
      "wide_search": {
        "trigger": "op.start", "priority": 10,
        "steps": [
          {"id":"t","nav":"takeoff","alt":40},
          {"id":"w1","nav":"wp","pos":[30.1,31.2,60],
           "actions":[{"on":"reached","do":"camera.capture"}]},
          {"id":"g1","gate":{"event":"x.ready"},"timeout":120,"on_timeout":"rtl"},
          {"id":"e1","emit":"search.done"}
        ],
        "end": "hold"
      }
    }
  },
  "handlers": { "comm_lost": "continue", "battery_low": "rtl" }
}
```

## 9. Worked example — Phase-0 reference scenario (`op_reference_sar`)

The cam_scout slice of the README SAR scenario: `wide_search` sweeps a
lawnmower pattern; on `person.candidate` it branches to `orbit_track`;
otherwise it stands by. Becomes golden fixture `op_reference_sar` in
TASK-08.

```jsonc
{
  "fileType": "de_operation",
  "schema": "de.operation/2",
  "op": "op_reference_sar",
  "roles": {
    "cam_scout": { "count": 1, "vehicle": "copter",
                   "requires": ["camera", "visual_tracker"] }
  },
  "events": {
    "person.candidate": { "payload": { "pos": "geo", "conf": "number" } },
    "search.done": {}
  },
  "missions": {
    "cam_scout": {
      "wide_search": {
        "trigger": "op.start", "priority": 10,
        "steps": [
          { "id": "t",  "nav": "takeoff", "alt": 40 },
          { "id": "s",  "set": "speed", "speed": 8 },
          { "id": "w1", "nav": "wp", "pos": [30.016, 31.216, 60],
            "actions": [ { "on": "reached", "do": "visual_tracker.start" } ] },
          { "id": "w2", "nav": "wp", "pos": [30.020, 31.216, 60] },
          { "id": "w3", "nav": "wp", "pos": [30.020, 31.224, 60],
            "actions": [ { "on": "reached", "do": "visual_tracker.stop" } ] },
          { "id": "e",  "emit": "search.done" },
          { "id": "b",  "branch": { "if_event": "person.candidate",
                                    "then": "orbit_track",
                                    "else": "standby" },
            "timeout": 120, "on_timeout": "else" }
        ],
        "end": "hold",
        "end_backstop": { "timeout": 300, "then": "rtl" }
      },
      "orbit_track": {
        "trigger": { "event": "person.candidate" },
        "steps": [
          { "id": "g", "nav": "guided", "pos": [30.018, 31.220, 50] },
          { "id": "l", "nav": "loiter", "pos": [30.018, 31.220, 50], "unlim": true }
        ],
        "end": "hold",
        "end_backstop": { "timeout": 300, "then": "rtl" }
      }
    }
  },
  "handlers": { "comm_lost": "continue", "battery_low": "rtl" }
}
```

## 10. Validator API

```ts
import { validateOperation } from './validate';

const res = validateOperation(doc);
// res.ok        — no blocking errors
// res.errors[]  — { path, message }, e.g. missions.cam_scout.wide_search.steps[2]
// res.warnings[]— unknown keys, self-branch loops, …
// res.operation — the document, typed, when ok
```

## 11. Live amend of a running operation

An edit to a running operation does not have to abort it. When the
operator changes the document mid-run, the deploy store classifies the
diff against the live-safe subset (`deploy/liveAmend.ts`,
LIVE-OPERATIONS.md §3): display fields and the body of missions no
bound unit flies or pauses on may change; triggers, mission
add/remove, fleet/phase/handler/fence fields and every in-flight
mission refuse. A safe change offers APPLY LIVE — the two-phase
`{a:"amend"}`/`{a:"commit"}` of de_comm 1094 goes to EVERY bound unit
(`op_hash` is shared fleet state), and the run continues under the new
hash. Anything else keeps the ABORT/UNDO ask. The full wire contract,
the unit-side merge rules and the fleet-atomicity decisions live in
`LIVE-OPERATIONS.md` (Tasks/mission_planner).

---

## Appendix A — Canonical JSON and hashing (TASK-02)

The compiled per-vehicle `Package` is hashed so the vehicle can prove it
received exactly what the GCS intended. Two pieces make that possible
across languages: a canonical JSON (one byte-exact serialization per
value) and SHA-256 over its UTF-8 bytes.

### Transport rule (normative)

The package travels as its **canonical string**, not as a nested JSON
object. The upload message carries:

```jsonc
{ "pkg": "<fn_canonicalJson(pkg without hash)>", "hash": "sha256:<64hex>" }
```

The vehicle computes `EVP_sha256` over the **exact bytes of the received
`pkg` string**, compares with `hash`, and only then parses it. It **never
re-serializes** the package — so C++ never has to reproduce JavaScript
number formatting (nlohmann `dump()` differs, e.g. `1e-7` vs `1e-07`, and
its default object type re-orders keys). A relay may re-encode the outer
message freely; `pkg` is an opaque string to it.

### Canonical form

`fn_canonicalJson(v)` (`canonicalJson.ts`) emits:

1. **Objects** — keys sorted by UTF-16 code unit order (JS default
   `sort()`), as `"key":value` joined by `,` inside `{…}`.
2. **Arrays** — elements joined by `,` inside `[…]`.
3. **Strings** — `JSON.stringify` escaping exactly (`"`, `\`, and control
   chars < 0x20 via `\b \f \n \r \t` or `\u00xx`); non-ASCII stays raw.
4. **Numbers** — `Number.prototype.toString()` (shortest round-trip).
   `-0` emits `0`. `NaN`/`±Infinity` are illegal — the serializer throws.
5. **Literals** — `null` / `true` / `false`. No whitespace anywhere.
6. **Encoding** — UTF-8 for hashing (`fn_utf8Bytes`, hand-written; a lone
   surrogate encodes as U+FFFD like `TextEncoder`).

### Worked example

Canonical string of the golden package (`packageHash.test.ts`):

```
{"events":{"search.done":{}},"fc_items":[{"c":22,"ft":3,"mv":[0,0,0,0,30.1,31.2,40]},{"c":16,"ft":3,"mv":[0,0,0,0,30.11,31.21,60]},{"c":20,"ft":3,"mv":[0,0,0,0,30.12,31.22,0]}],"handlers":{"comm_lost":"continue"},"manifest":[{"kind":"nav.takeoff","mission":"wide_search","seq":1,"step":"t"},{"kind":"nav.wp","mission":"wide_search","seq":2,"step":"w1"},{"at_seq":2,"event":"search.done","kind":"emit","mission":"wide_search","on":"reached","step":"e1"},{"kind":"nav.rtl","mission":"wide_search","seq":3,"step":"r"}],"missions":{"wide_search":{"end_backstop":{"then":"rtl","timeout":300},"end_state":"hold","priority":10,"segment":{"end":3,"start":1},"trigger":{"type":"op.start"}}},"op":"sar_forest","op_hash":"sha256:cb1c7b97cef02ee14ad76f3418b64ac191685fa126b2d825eac03e24f9302a27","requires":["camera"],"role":"cam_scout","schema":"de.package/2","vehicle":{"type":"copter"}}
```

(`op_hash` — the operation's own hash, added in Phase 4A — is part of the
package; see Appendix H.)

Hash, reproducible on any machine:

```sh
printf '%s' '<pkg string above>' | openssl dgst -sha256
# 34133fa0c6ebd54e19863b8dc4ab2da2e5b494f5b27b05b415eef6c31febc0a8
```

so `fn_packageHash(pkg)` → `sha256:34133fa0…c0a8`.

### Number golden vectors

Golden strings both sides must emit (JS `String(n)` on the left):

| input | canonical |
|---|---|
| `30.1` | `30.1` |
| `40` | `40` |
| `0`, `-0` | `0` |
| `0.000001` | `0.000001` |
| `1e-7` | `1e-7` |
| `-4.5e-7` | `-4.5e-7` |
| `1e21` | `1e+21` |
| `5e-324` | `5e-324` |
| `1.7976931348623157e308` | `1.7976931348623157e+308` |

### Optional C++ recipe (Phase 2 does NOT depend on this)

Only needed by a future component that must build a canonical form
itself. Under the transport rule the vehicle hashes received bytes, so
Phase 2 does not need it.

- **Keys:** sort by byte order after UTF-8 encoding — equivalent to
  UTF-16 code-unit order for our key alphabet `[a-z0-9_.]`; restrict keys
  to that alphabet (package keys are compiler-owned, always ASCII).
- **Numbers:** `std::to_chars` with `chars_format::general` (shortest
  round-trip), then normalize to JS rules — JS uses fixed notation when
  `-6 <= exp10 < 21` and `e`-notation with a signed exponent
  (`e+21`/`e-7`, no leading zeros) otherwise; `to_chars` picks the
  shorter form and can emit `-0`, which normalizes to `0`.
- **Strings:** same escape set; non-ASCII emitted as raw UTF-8.
- **Hash:** `EVP_sha256` over the UTF-8 bytes → lowercase hex,
  prefixed `sha256:`.

## Appendix B — Nav compiler and manifest (TASK-03)

`compileOperation(op, binding)` (`compile.ts`) compiles one operation for
one role binding into a `Package` skeleton: the shared `fc_items` array,
one manifest row per item, anchored rows for `emit` steps, the per-mission
`MissionSegment` table, pass-through `requires`/`events`/`handlers`, and
the `sha256:` hash.

### Differences from the v1 encoder (`fn_encodeDEMissionV1`)

- **`takeoff`** — v1 emitted `TAKEOFF` **plus a duplicate `WAYPOINT`** at
  the same position (the FC needed it to know where to climb). v2 emits
  `TAKEOFF` alone; the end block's timed hold provides the loiter point.
- **`rtl` / `guided`** — v1 wrapped the command in a `WAYPOINT` + command
  pair because it had no other place to carry a position. v2 keeps the
  `guided` pair (`WAYPOINT` + `GUIDED_ENABLE`) but emits `RTL` alone — it
  carries no position anyway.
- **Servo event hacks** — v1 encoded event wait/fire as `DO_SET_SERVO`
  channel 15/16 items mixed into `fc_items`. v2 puts events in the
  manifest (`emit` rows) and gates will use explicit hold items
  (TASK-04); the FC never sees a servo command that means "wait".

### Nav encoding

| step | FC items (in order) | manifest `kind` |
|---|---|---|
| `takeoff` | `TAKEOFF [0,0,0,0, lat,lng,alt]` | `nav.takeoff` |
| `wp` | `WAYPOINT [0, accept_radius‖5, 0,0, lat,lng,alt]` | `nav.wp` |
| `loiter` `time` | `LOITER_TIME [time,0,0,0, lat,lng,alt]` | `nav.loiter` |
| `loiter` `turns` | `LOITER_TURNS [turns,0,radius‖0,0, lat,lng,alt]` | `nav.loiter` |
| `loiter` `unlim` | `LOITER_UNLIM [0,0,0,0, lat,lng,alt]` | `nav.loiter` |
| `land` | `LAND [0,0,0,0, lat,lng,0]` | `nav.land` |
| `rtl` | `RETURN_TO_LAUNCH [0,0,0,0, 0,0,0]` | `nav.rtl` |
| `guided` | `WAYPOINT [0,5,0,0,lat,lng,alt]` then `GUIDED_ENABLE [1,0,0,0,0,0,0]` | `nav.guided` + `nav.guided_flag` |

`frame` maps `rel`→`MAV_FRAME_GLOBAL_RELATIVE_ALT` (3, default),
`abs`→`MAV_FRAME_GLOBAL` (0), `terrain`→`MAV_FRAME_GLOBAL_TERRAIN_ALT`
(10 in the bundled ardupilotmega dialect — position-only items like
`RTL`/`GUIDED_ENABLE` use `MAV_FRAME_MISSION` (2)). `pos` is required on
all positioned navs except `takeoff` (lat/lng `0` + warning = take off at
FC home). `takeoff` on `rover` is a compile error.

### `set` placement

`set speed` → `DO_CHANGE_SPEED [1,speed,-1,0, 0,0,0]`; `set yaw` →
`CONDITION_YAW [deg, rate‖0, 0,0, 0,0,0]`. ArduPilot runs DO items while
the **preceding** NAV item is active, so a `set` written before step N is
buffered and emitted immediately **after** the next nav item — it applies
from that leg on, exactly as authored. Consequences:

- a mission can never *start* with a DO item (the validator requires a
  later nav step), so `segment.start` is always NAV;
- a DO item's seq can never be an anchor, a gate `release`, a branch
  target, or a `segment.start` — `MISSION_ITEM_REACHED` fires only for
  NAV items (commands < `MAV_CMD_NAV_LAST` = 95).

P4B-03A adds one internal `set` kind: `cam_trigg` (authored only through
`pattern.cam_trigger`, never directly) → `DO_SET_CAM_TRIGG_DIST` (206)
`[dist,0,1,0, 0,0,0]` to arm, `[0,0,0,0, 0,0,0]` to disarm. Expansion
writes each lane as `wp <first>` / `cam_trigg D` / … / `cam_trigg 0` /
`wp <last>` so the FC stream buffers the arm right after the lane's
first waypoint and disarms right after its last — the trigger is off
during every turn and transit, and a mid-lane resume re-arms it at the
next lane start. `cam_trigg` rows are cursor-invisible DO rows like
`set.speed`: the supervisor skips them for targeting exactly as it skips
speed sets.

### Pattern expansion and `sub` (P4B-03A)

`pattern` steps never reach `fc_items`. `compileOperation` first
validates the authored operation, hashes it into `op_hash`, then calls
`fn_expandPatterns` (`patterns/expandPatterns.ts`) which replaces every
`pattern` step with the `nav`/`set` steps the P4B-03 geo core produces —
planning preview and compilation share one engine. Everything downstream
(manifest, segments, v1 export, the supervisor) sees only the ordinary
rows it already understands. v1 export emits the expanded waypoints and
warns that the parametric intent was flattened.

Every expanded manifest row carries `step:` the **pattern's own `id`**
(not a generated step id) plus a new optional `sub:` field holding the
geometric tag the geo core assigned:

| `sub` | produced by |
|---|---|
| `lane<k>_a` / `lane<k>_b` | survey/corridor lane ends (`_a` = geometric start, `_b` = geometric end — flight order may reverse them) |
| `c<c>_lane<k>_a` / `_b` | cell `c` of a concave survey decomposition |
| `entry`, `orbit` | orbit pattern (entry waypoint, loiter-turns) |
| `leg<n>` | expanding-square legs |
| `speed` | a `set.speed` emitted from `pattern.speed` |

`sub` is metadata: the supervisor keys rows by `seq`/`at_seq` and never
parses it — consumers that render or diff paths may group by it.

### `emit` anchoring

An `emit` emits no `fc_item`; it becomes a manifest row
`{at_seq, on, kind:"emit", event, payload}` whose anchor is always a NAV
item — never "the most recently emitted FC item" (after a gate that item
is the contingency `RTL`, so the emit would fire only on timeout). The
full rule (TASK-05, `compileActions.ts`):

| preceding step | `at_seq` | `on` | fires when |
|---|---|---|---|
| positioned nav (`wp`, `takeoff`, `loiter` time/turns, `land`, `guided`) | that nav item's primary seq | `reached` | on arrival / completion |
| `loiter unlim`, `rtl` | that nav item's seq | `start` | when it begins (never reliably reached) |
| `gate` | the gate's `release` seq | `start` | on gate release or `continue` timeout — **never** on `rtl`/`land` timeout |
| `branch` | — | — | compile error: emit after branch is unreachable |
| `set` | the nav step before the `set` | as above | — |
| none (emit is first step) | the mission's first NAV item | `start` | on mission activation |

Forward anchors (post-gate release, mission start) resolve to the same
thing — the next NAV item emitted after the emit step — and are backfilled
wherever gate `release` resolves. A mission with no NAV step at all is a
compile error (`mission '<id>' has no navigable steps`) in Phase 1.

### End block

After each mission's last step the compiler appends — in `fc_items`,
visible to the FC:

| seq | item | kind |
|---|---|---|
| E | `fn_holdItem(vehicle, end_backstop.timeout, last_pos)` | `end.hold` |
| E+1 | `fn_contingencyItem(end_backstop.then, last_pos)` | `end.contingency` |
| E+2 | `fn_holdItem(vehicle, null, last_pos)` (unbounded) | `end.guard` |

- **`end.hold`** gives the supervisor `timeout` seconds to act — activate
  the next mission or apply the mission's `end` policy.
- **`end.contingency`** (`RTL`/`LAND`) is the FC's own backstop if the
  companion is dead when the hold expires.
- **`end.guard`** (unbounded hold) stops the FC falling through into the
  next segment — e.g. Plane completes an `RTL` item on arrival and would
  otherwise continue.

**Where `last_pos` is, and in which frame.** The hold keeps the altitude
frame of the step it came from: an `abs` (MSL) waypoint gives an `abs`
hold, never a relative one. lat/lng `0` means "current position" on the FC
(TASK-04 SITL check 5b):

| last nav step | `last_pos` |
|---|---|
| `takeoff` / `wp` / `loiter` / `guided` | its own pos + frame (takeoff without pos → `0,0` at `alt`) |
| `land` | its pos (or `0,0`) at alt 0, relative (on the ground) |
| `rtl` | `0,0` (home, where RTL ended) at the **previous known altitude and frame** — never the last waypoint (a plane would fly back out) |
| `rtl` with no altitude known yet | plane → **compile error** (it would loiter at 0 m); copter/rover → `0,0,0` + warning |

Loiter `radius` goes to p3 of `LOITER_TIME` / `LOITER_TURNS` /
`LOITER_UNLIM` (plane uses it; copter ignores it). An `emit` after `rtl` or
an unlimited loiter anchors with `on:"start"`, because those items are never
reliably reached.

The mission's declared `end` (`hold|rtl|land`) is **supervisor metadata
only** — it lands in `MissionSegment.end_state` and is never a literal
FC item. Hold encodings live in `fcHolds.ts` (copter/plane =
`LOITER_TIME`/`LOITER_UNLIM`, rover = `NAV_DELAY` / `NAV_DELAY 86400`);
TASK-04 verifies the per-vehicle table in SITL.

### Segments and invariants

- All of `missions[role]` compiles into one `fc_items`, missions laid out
  in object order. Each mission gets `segment:{start,end}` where `end` is
  the `end.guard` seq. **Consumers must use segment ranges, not object
  key order** — canonical JSON sorts keys.
- `manifest` has exactly one `seq` row per `fc_items` entry, plus `at_seq`
  rows; the compiler asserts both invariants before hashing.
- `binding.role` absent from `op.roles`, a declared role `vehicle` that
  disagrees with `binding.vehicle`, or an out-of-vocabulary
  `binding.vehicle` → `ok:false` with path-addressed errors. A role's
  `vehicle:"any"` accepts any concrete binding.
- `gate`, `branch`, and step `actions` fail loudly
  (`"requires TASK-04/06/05"`) — a half-compiled plan never flies.
- `package.events` carries only the declared events the role's missions
  actually reference; `requires`/`handlers` pass through verbatim.
- **Uploading:** always send `fn_packageWire(pkg)` → `{pkg, hash}`, where
  `pkg` is the canonical string. Never `JSON.stringify` the package
  yourself, or the vehicle's byte hash will not match (transport rule).

## Appendix C — Gate compilation (TASK-04)

A `gate` compiles to an FC-side timed hold plus a compiled-in contingency —
unlike v1 (`DO_SET_SERVO` + `NAV_DELAY 3600`), the FC flies the timeout
outcome by itself; the companion only accelerates the happy path:

```
seq A:   WAYPOINT(pos)                       gate.approach     (only when needed)
seq S:   hold item (fn_holdItem, timeout)    gate.hold
seq S+…: contingency item                    gate.contingency  (absent: "continue")
seq R:   first NAV item of the next step     release
```

### Corner-cut rule

`MISSION_CURRENT == S` is true as soon as the FC *starts flying towards*
item S, not on arrival. So "holding" ⇔ `MISSION_CURRENT == S` is only
safe if S starts *at* the gate position — hence the approach rule:

- `pos` omitted → the previous positioned nav item *is* the approach (it
  completes only on arrival); no item emitted. Gate without any
  preceding positioned nav → compile error.
- `pos` given and different → a `gate.approach` WAYPOINT at `pos`
  (accept 5 m) is emitted before the hold. A `[lat,lng]` pos inherits
  the previous altitude.

SITL-verified (ArduPilot SITL, copter + plane): `MISSION_CURRENT` became
the hold seq only when the vehicle was at the gate position; a
`MISSION_SET_CURRENT(release)` sent mid-hold resumed the next leg.

### Hold timer

The LOITER/NAV_DELAY timer starts when S becomes current — with the
approach rule that is on arrival, so `timeout` means "seconds of waiting
at the gate" (SITL: LOITER_TIME 25 → `MISSION_ITEM_REACHED` exactly 25 s
after CURRENT transition; NAV_DELAY 20 on rover paused ~20 s then
proceeded).

### `on_timeout` encodings (the item after the hold)

| on_timeout | FC item | Notes |
|---|---|---|
| `rtl` | `RETURN_TO_LAUNCH` | not terminal — after RTL completes the mission continues to the next item (observed on rover: RTL → reached → resumed next wp) |
| `land` | `LAND` at gate pos | |
| `continue` | *(none)* | hold expiry just proceeds |
| `hold` | unbounded hold at gate pos (copter/plane `LOITER_UNLIM`) | **compile error on rover** — SITL: ArduRover accepts `LOITER_UNLIM` but reports it reached instantly; it does not hold |

### `release`

The `gate.hold` manifest row carries `{event, timeout, on_timeout,
release}` where `release` is the seq of the first NAV item of the next
step — or the mission's `end.hold` when the gate is last. The companion
releases only while `MISSION_CURRENT == S`, via `MISSION_SET_CURRENT(R)`.
An already-latched event releases immediately — safe because the vehicle
is already on position.

SITL-verified: `MISSION_SET_CURRENT` to a seq preceded by DO items skips
the DOs (jumped to seq 8 past DO seq 7 — no re-execution), which is why
release targets must be NAV items.

## Appendix D — Actions, emits and triggers (TASK-05)

### `actions` on nav steps

A nav step's `actions[]` become `at_seq` manifest rows — module commands
the supervisor dispatches, not FC items:

```jsonc
{"at_seq": 3, "mission":"wide_search", "step":"w1", "kind":"action",
 "on":"reached", "do":"camera.capture", "with":{…}}
```

`on:"start"` fires when `at_seq` becomes `MISSION_CURRENT` (v1 leg-start
semantics); `on:"reached"` on `MISSION_ITEM_REACHED at_seq`. The anchor is
the step's own primary seq — for multi-item nav steps (`guided` =
WAYPOINT + GUIDED_ENABLE) it is the **first** item, matching the v1 `ls`
rule. `actions` are allowed on nav steps only, and `on:"reached"` on a
`loiter unlim` or `rtl` is an error (never reliably reached).

### Capability stub

Phase 1 validates `actions[].do` and `role.requires` against the static
stub `capabilities.stub.ts` (`PHASE1_ACTIONS`): unknown action → error
`"unknown action '<do>' (Phase 1 stub)"`; a `requires` entry outside the
stub namespaces (`camera`, `visual_tracker`, `sdr`, `gpio`, `payload`,
`sound`) → error; an action whose namespace the role does not `require` →
warning. Phase 3 swaps the stub for the advertised-capability registry —
names follow that plan so the swap is a data change.

### Mission triggers

`package.missions.<id>` carries the normalized `Trigger`:

```jsonc
"op.start"            → {"type":"op.start"}
"manual"              → {"type":"manual"}
"person.candidate"    → {"type":"event","event":"person.candidate"}
{"event":"v1.5"}      → {"type":"event","event":"v1.5"}
```

Exactly one mission per role may use `trigger:"op.start"` → compile error
otherwise (`only one op.start mission per role`); `manual`-only libraries
are legal. Event-name triggers must be declared in `op.events` or match
`v1.<int>` (validator); the compiler copies the normalized object into the
package verbatim.

### Gate release triggers

Not new syntax — restated: a gate's release is the `event` it waits on;
the companion needs no manifest row beyond `kind:"gate.hold"` +
`release`.

## Appendix E — Segmented layout and branches (TASK-06)

### Segments

All missions of the bound role share one `fc_items` upload, concatenated
in declaration order; each mission is terminated by its TASK-03 end block
(`end.hold` → `end.contingency` → `end.guard`), so the FC can never run
off one segment into the next. `MissionSegment.segment = {start, end}`
records the inclusive seq range; the supervisor switches missions
instantly with `MISSION_SET_CURRENT(segment.start)` — no re-upload.

- The terminator is a **timed hold + backstop + guard**, not a bare
  `LOITER_UNLIM`: an unbounded terminator would leave a vehicle whose
  companion died circling until the battery failsafe — violating "every
  wait has an FC-side backstop". The timed hold gives the supervisor
  `end_backstop.timeout` seconds to activate the next mission or apply
  `end_state`; after that the FC flies `end_backstop.then` on its own.
- `end` (`hold|rtl|land`) is **supervisor metadata, not a literal item** —
  encoding `end:"rtl"` as an RTL item would send the vehicle home on mere
  completion, even when the supervisor wants to activate another mission.
- Package size: `fc_items.length > 600` compiles with a warning
  (`package approaches FC mission storage limits (N items)`); the
  upload-on-activate fallback is Phase 2 design space.

### `branch` — a gate with two exits

```jsonc
{"id":"b1","branch":{"if_event":"person.candidate","then":"orbit_track","else":"standby"},
 "timeout":60,"on_timeout":"else"}
```

compiles like a gate (same approach rule, `fn_holdItem` timed hold):

```
seq A:   WAYPOINT(pos)                     branch.approach   (same rule as gate.approach)
seq S:   fn_holdItem(vehicle, timeout)     branch.hold
seq S+1: fn_contingencyItem(on_timeout)    branch.contingency (rtl|land only)
```

The hold row carries the exits — resolved in a second pass, since targets
may be missions compiled later:

```jsonc
{seq:S, kind:"branch.hold", if_event, timeout, on_timeout,
 then:"orbit_track", then_seq:<segment.start of orbit_track>,
 else:"standby",     else_seq:<this mission's end.hold>}
```

- `then`/`else` = mission id → that mission's `segment.start`;
  `'standby'` → the owning mission's `end.hold` (park with the normal end
  backstop). Both are always NAV items.
- Supervisor semantics: jump to `then_seq` when `if_event` is latched
  while `MISSION_CURRENT == S`; on timeout with `on_timeout:"else"`, jump
  to `else_seq`. With a dead companion the FC falls through S+1 — for
  `rtl|land` the contingency item; for `else` the end.hold block (the
  branch is always the last step), ending in the end backstop.
- A gate's `release` never leaves its segment; jumping into another
  segment is always a `branch`.

## Appendix F — v1 import/export bridge (TASK-07)

`importV1.ts` / `exportV1.ts` bridge `de_plan` v1 files and
`de.operation/2` through the existing pure codec — the importer consumes
`fn_decodeDEMissionV1` output, the exporter feeds `fn_encodeDEMissionV1`.
Neither walks `mav_waypoints` by hand.

### Import (`fn_importPlanV1` → `{operation, warnings}`)

Every decoded marker becomes one nav step, preceded by its directives in
the order `gate → emit → set speed → set yaw → nav`:

- `eventWaitRequired` → `{gate:{event:"v1.<n>"}, timeout:3600,
  on_timeout:"continue"}` — the exact servo-15 + NAV_DELAY semantics. A
  wait with no preceding positioned nav step (first marker, or after rtl)
  is dropped with a warning; there is no safe hold position to invent.
- `eventFireRequired` → `{emit:"v1.<n>"}` before the nav step. A v1 fire
  triggers at the *start* of the leg towards marker N — which is the same
  instant the emit anchors to (reached N-1, or the gate's release). The
  imported op's `comment` records this.
- `speedRequired`/`yawRequired` → `set:"speed"`/`set:"yaw"` before the nav
  step (the DO items trail the marker and apply to the leg towards it).
- `moduleCmds` → `actions:[{on:moduleTrigger||'start', do:"<ac>.<a>",
  with:<rest>}]` on the nav step. Cmds whose `do` is not a Phase-1
  capability action (or lack `ac`/`a`) are dropped with a warning — the
  importer never emits an operation that fails validation.
- Marker map: WP→`wp`, TAKEOFF→`takeoff`, LAND→`land`, RTL→`rtl`,
  GUIDED→`guided`, CIRCLE→`loiter{turns:1}`, SPLINE→`wp` + warning.
  Frames `3|6→rel`, `0|5→abs`, `10|11→terrain`, else `rel` + warning.
- `unit.vehichleType` (MAV_TYPE int or name) → `roles.solo.vehicle`;
  unknown/missing → `copter` + warning. `unit.home` flattens into
  `params.home_lat/home_lng/home_alt` (params are scalar-only).
  `de_mission.event_scope` → `params.event_scope`. `de_geoFence` is not
  imported (warning when non-empty).
- Every `v1.<n>` used is auto-declared under `events` — legal per the
  TASK-01 rule. `end` = `rtl`/`land` from the final marker else `hold`.

### Export (`fn_exportPlanV1(operation, binding)` → `{plan, warnings, errors}`)

- Mission selection: the bound role's `trigger:"op.start"` mission, else
  the single mission; every other mission warns `mission '<id>' dropped`.
- `set`/`gate`/`emit` steps buffer onto the **next** nav item (sets skip
  `rtl` — they apply to the next positioned leg). Adjacent duplicates are
  first-wins + warning; trailing ones with no following nav drop + warn.
- Only `v1.<int>` gates/emits are expressible — anything else warns and
  drops; `v1.<int>` outside the servo range 0..255 is an export **error**
  (no plan returned). Gate `timeout != 3600`, `on_timeout != "continue"`,
  `pos`/`radius`, emit payloads, loiter `time`/`unlim`/`turns>1`,
  `accept_radius`, `end_backstop`, `phases`, `handlers`, extra roles and
  mixed `start|reached` actions on one marker all warn.
- `actions` → `moduleCmds` (`ac` = part before the first dot, `a` = the
  rest, `with` merged in); `on:'reached'` → `moduleTrigger:'reached'`.
  `actions:[]` survives as an empty `{c:[], ls}` row, which is how the
  wire bytes round-trip a legacy plan's empty module rows.
- Output: `{fileType:'de_plan', version:1, unit, de_geoFence,
  de_mission, plan_hash}` with `plan_hash` from `fn_planHash`.
  `de_geoFence` carries **all** `op.fences` in the v1 wire form (P4A-12) —
  a v1 plan has no roles, so the `roles` filter does not apply here and
  every fence is emitted.

## Appendix G — Sensor missions and static units (SU-01)

Static units — an SDR mast, a fixed camera — have **no flight controller**.
They still participate in an operation: they scan, listen, detect and
report. SU-01 teaches the schema, validator and compiler about them;
executing the sensor lane is SU-02 (de_comm supervisor).

### Definitions

- **Sensor mission** — a mission with **no `nav` and no `set` step**
  (derived, never a flag). It compiles to a supervisor step list, never
  to FC items.
- **Flight mission** — every other mission; compiles exactly as before.
- **`static` vehicle class** — `roles.<r>.vehicle: "static"` and the
  `VehicleClass` used in the package `vehicle.type`. A role bound to a
  static unit may hold **only** sensor missions; any flight mission is
  the compile error `static unit cannot fly: mission '<id>' has
  nav/set steps`. `fn_classFromAndruav` maps Andruav `GIMBAL(15)` to
  `static`; `UNKNOWN(0)` and other non-flyable values map to `undefined`
  and surface as a binding error — never a silent `copter`.

### The two lanes

The **nav lane** is unchanged: at most one active flight mission per
vehicle, preemption, FC ownership, all Phase 2 rules. The **sensor lane**
(SU-02) runs sensor missions concurrently on their own step cursors and
never sends an FC command. A copter can therefore fly a sector *and*
listen on the same operation; a static unit simply has an empty nav lane.

### Sensor-mission vocabulary

| construct | rule |
|---|---|
| `do` step | `{do:"<ns.action>", with?, timeout? (s>0, default 10), on_error?: continue\|end (default end)}`; waits for the capability result |
| `gate` | `on_timeout` ∈ `continue` \| `end` (`end` = end this pass; the mission's `end` then applies); no `pos` hold is needed |
| `branch` | `on_timeout` is `else`; `else` defaults to `standby`; targets may be flight **or** sensor missions |
| `emit` | gains `payload_from:"<earlier gate/branch step id>" \| "trigger"` |
| `end` | ∈ `hold` \| `repeat`; `repeat` needs ≥ 1 `gate`/`branch` step |
| `repeat_min_s` | ≥ 1 s, default 5 — minimum time between two repeat loop starts (bursty detectors must not storm) |
| `on_exit` | `[{do, with?}]` run best-effort when the pass exits — ends, suspends, stops or faults |
| `end_backstop`, `end: rtl\|land` | **illegal** — there is no FC to police a contingency |

Sensor `gate`/`branch` releases are **edge-triggered**: only an event
received *after* the step was entered releases them (the Phase 2 D5 run
latch stays for the nav lane). Without this, `end:"repeat"` would release
every loop instantly after the first event — an endless report storm.

### Claims

An active sensor mission **claims** the capability namespaces of its `do`
steps and `on_exit` (computed by the compiler into `claims`). At runtime
(SU-02) a higher-priority sensor mission suspends a claim holder to take
its namespace; flight-mission `actions` are never blocked by claims
(journal `claim_overridden`). The validator **warns** when one role uses
the same namespace in a flight action and a sensor mission:
`namespace '<ns>' used by flight and sensor missions; flight actions
override claims`.

### The package

A sensor mission's `missions.<id>` entry:

```ts
{ trigger, priority, sensor: true,
  end_state: 'hold' | 'repeat', repeat_min_s?,
  claims: string[],            // sorted unique namespaces
  on_exit: { do, with? }[],
  steps: SensorStep[] }        // {k:'do'|'gate'|'branch'|'emit', ...}
```

No `segment`, no `end_backstop`, no `fc_items`/`manifest` rows — sensor
missions are **skipped by the FC layout walk**, so flight seqs do not
change. Branch `then`/`else` in sensor steps keep **mission names** (the
supervisor activates the target in whichever lane it lives). A flight
`branch.hold` row into a sensor mission keeps the name in `then`/`else`
while `then_seq`/`else_seq` park the FC at the owning mission's
`end.hold`.

- `schema` = `de.package/2.1` **iff** ≥ 1 sensor mission is present —
  flight-only packages stay `de.package/2` byte-identically (all Phase 1
  goldens unchanged). An old de_comm's exact-match check rejects `2.1`
  rather than half-running it.
- `requires` gains the sensor missions' claimed namespaces.
- A `static` package has `fc_items: []` and `manifest: []`.
- `handlers` are unaffected — they apply to the nav lane only.

### The v1 exporter

`fn_exportPlanV1` errors `sensor missions have no v1 form` for a static
binding or a sensor-only library, and warns `mission '<id>' dropped —
sensor missions have no v1 form` when exporting a hybrid role's flight
mission.

### Worked example — the SDR mast

```jsonc
"roles":   { "sdr_mast": { "count": 1, "vehicle": "static", "requires": ["sdr"] } },
"events":  { "phone.signal": { "payload": { "pos": "geo", "rssi_dbm": "number" } } },
"missions": { "sdr_mast": { "watch_rf": {
    "trigger": "op.start",
    "steps": [
      { "id": "scan",   "do": "sdr.scan", "with": { "f_start": 868000000, "f_end": 870000000 }, "on_error": "end" },
      { "id": "listen", "gate": { "event": "sdr.signal" }, "timeout": 600, "on_timeout": "end" },
      { "id": "report", "emit": "phone.signal", "payload_from": "listen" }
    ],
    "on_exit": [ { "do": "sdr.stop" } ],
    "end": "repeat", "repeat_min_s": 30
} } }
```

It scans (ending the pass if the SDR refuses), waits up to 600 s for a
signal that arrives *after* it started waiting, reports with the gate
event's payload, and loops — at most once per 30 s. `sdr.stop` runs
whenever the mission exits. Golden: `__golden__/sensor_sdr_mast.*`;
also `sensor_camera_watch.*` (edge gate + branch to a report mission +
`payload_from:"trigger"`) and `hybrid_sector_with_rf.*` (both lanes, one
copter, claims-overlap warning).

**Note (SU-02 input):** a de_comm-only unit currently reports
`m_VehicleType = VEHICLE_UNKNOWN(0)` — the Andruav type is only known
once de_mavlink reports it. SU-02 decides what vehicle side a static
unit reports; GIMBAL(15) already maps to `static` on the GCS side.

---

## Appendix H — Fleet operations (P4A-02)

Phase 4A turns the operation into a multi-role fleet plan: gate
conditions, event TTLs, phase entry events, an operation-end rule and a
peer-loss handler. All additions are additive — a Phase 1 op compiles to
the same package it did before, plus `op_hash` below.

### `op_hash` — the operation's own hash

Every package carries

```jsonc
"op_hash": "sha256:<64hex>"
```

`fn_opHash(op)` = `"sha256:" + fn_sha256Hex(fn_canonicalJson(op minus any
hash field))` — the canonical operation document, so every bound vehicle
proves it flies the same op version (packages differ per role; `op_hash`
is what they share).
`op_hash` **is** part of the package hash input (it sorts after `op`).
Cloud Save stores it in the operation record as `meta.op_hash`.

### `fleet` — the fleet block

Emitted **iff** the op has more than one role, uses a Phase 4A feature
(gate conditions, `ttl_s`/`target` event declarations, phase `enter_on`,
the `end` rule, the `peer_lost` handler, or a reference to a fleet-produced
`sys.*` event in a trigger, gate or branch), or the caller passes
`opts.fleet` (P4A-09 forces it). Shape:

```jsonc
"fleet": {
  "roles":     { "scout_a": { "count": 2 }, "strike": { "count": 1 } },
  "phases":    [ { "id": "search" }, { "id": "strike", "enter_on": "target.vehicle" } ],
  "end":       { "on": ["strike.done"], "then": { "scout_a": "rtl", "strike": "land" } },
  "event_ttl": { "target.vehicle": 120, "strike.done": 300 }
}
```

- `roles` — every op role with its `count` (object form carried as-is).
- `phases` — phase ids (and `enter_on` when declared), in order.
- `end` — only when the op declares one; `on` is always a **list** here.
- `event_ttl` — every declared event's `ttl_s`, default filled to 300.
- `event_targets` — `{<event>: <target class>}` for every `target`
  declaration (P4A-08 world-model routing).
- `event_target_classes` — `{<event>: [<label>, …]}` for every
  declaration that carries `classes` (B4-02): the accepted detector
  labels for that target. Absent when no declaration uses `classes`.

### Package schema version

| contents | `schema` |
|---|---|
| flight-only, no fleet | `de.package/2` |
| ≥ 1 sensor mission, no fleet | `de.package/2.1` |
| has `fleet` | `de.package/2.2` |
| has `templates` | `de.package/2.3` |
| has `fleet.event_target_classes` | `de.package/2.4` |
| a sensor mission has a `perceive` step | `de.package/2.5` |
| a sensor mission has a `track` step | `de.package/2.6` |
| a generated action has `precheck` | `de.package/2.7` |

`2.2` **iff** `fleet` exists — sensor + fleet is still `2.2`, never a new
version. `2.3` adds generated-mission templates, `2.4` adds the B4-02
accepted-label map, `2.5` adds the sensor `perceive` step (MP-0215) and
`2.6` adds the sensor `track` step (MP-0217) and `2.7` adds
dispatch-time prechecks on generated actions (MP-0519) — each bumps only
when the feature is present, and an old de_comm's exact-match check
rejects a newer schema rather than half-running an op it cannot read.

### Manifest rows for conditions

A `gate.hold` row keeps `event:"<name>"` for the simple form. The other
condition forms carry the normalized condition as `cond`:

```jsonc
{"kind":"gate.hold","mission":"wide_search","seq":4,"step":"g2","release":7,
 "timeout":900,"on_timeout":"continue",
 "cond":{"all_of":[{"event":"x.ready","from":"scout_a","n":"all"},
                   {"event":"strike.done"}]}}
```

`cond` is schema-shaped: `all_of`/`any_of` terms keep `event`/`from`/`n`;
`time_at`/`arrive_at` keep `after_start_s`/`at_ms`. `arrive_at` rows
additionally carry `leg_m` (hold position → next positioned nav item) and
`leg_speed` (the speed in force on the leg, or `null` = current speed). Release-seq
backfilling and emit anchors work exactly as for `{event}` gates — they
index rows by seq, not by event name.

Sensor-mission `gate.hold` steps carry the same `cond` (see Appendix G);
`arrive_at` is rejected there.

## Appendix I — Operation fences (P4A-12)

An operation may declare **geofences** — the same DE fences a v1 plan
carries, authored under readable field names. The compiler emits them
into every bound package in the **v1 wire form** so de_comm needs no
conversion: it installs them through the existing DE fence path at
load/PREPARE, and the Phase 5 verifier checks geometry against them.

```jsonc
"fences": [
  {"id": "home_zone", "shape": "polygon", "keep": "inside",  "hard": true,
   "points": [[30.0, 31.0], [30.0, 31.5], [30.5, 31.5], [30.5, 31.0]],
   "max_dist_m": 250},
  {"id": "no_fly",   "shape": "circle",  "keep": "outside", "hard": false,
   "center": [30.25, 31.25], "radius_m": 150},
  {"id": "lane",     "shape": "line",    "keep": "inside",  "hard": false,
   "points": [[29.9, 31.0], [30.55, 31.6]], "roles": ["strike"]}
]
```

| field | type | req | meaning |
|---|---|---|---|
| `id` | id | yes | unique across fences (`^[a-z][a-z0-9_]*$`); the wire `n` name |
| `shape` | `polygon` \| `circle` \| `line` | one-of | geometry kind — exactly one of `shape` \| `place` |
| `place` | `@name` | one-of | **MP-0297** — a named place supplies the geometry: `polygon`→polygon, `circle`→circle + `radius_m`, `polyline`/`route`→line |
| `points` | `[lat,lng][]` | shape | polygon ≥ 3, line ≥ 2 vertices |
| `center` | `[lat,lng]` | circle | circle centre |
| `radius_m` | number > 0 | circle | circle radius, metres |
| `keep` | `inside` \| `outside` | yes | `inside` = stay inside (inclusion); `outside` = keep out (exclusion) |
| `hard` | bool | yes | `true` = a breach triggers the `geofence` handler; `false` = report only |
| `max_dist_m` | number ≥ 0 | — | polygon/line only: metres past the fence (wire `r`, default 0) |
| `roles` | role names | — | the fence applies to these roles only; **absent = all flying roles** |

Validator: ids unique; `points` count per shape; `radius_m > 0`; every
`roles` entry a declared role. (`shape` | `place` exactly-one-of is
enforced by the schema itself — a `oneOf` on `$defs.fence` — not just
the validator.) A fence whose `roles` covers **static
roles only** is a *warning* — a static unit has no fence manager and the
fence would be ignored. Geometry keys that do not match the shape
(`points` on a circle, `center`/`radius_m` on a polygon/line,
`max_dist_m` on a circle) are ignored with a warning.

### The package `fences`

Each package carries only the fences applying to its role (`roles`
absent or containing the package's role); a **static binding gets none**.
The compiled form is the v1 fence object verbatim (the same shape
`fn_fenceWire` emits for the package and `exportV1`'s `de_geoFence`):

```jsonc
{"n": "home_zone", "a": 1, "o": 0, "r": 250, "t": 2, "c": 4,
 "0": {"a": 30.0, "g": 31.0}, "1": {"a": 30.0, "g": 31.5},
 "2": {"a": 30.5, "g": 31.5}, "3": {"a": 30.5, "g": 31.0}}
```

`n` id · `a` hard (1\|0) · `o` keep-outside (1\|0) · `r` int metres
(circle `radius_m`; polygon/line `max_dist_m` or 0) · `t` `FENCETYPE_*`
(**1** LinearFence, **2** PolygonFence, **3** CylindersFence) · `c` vertex
count · `"0".."c-1"` `{a: lat, g: lng}`. `l` (alt) is never emitted — v2
fences carry no altitude.

`fences` is **part of the hashed package content** (it lands in the
package before `fn_packageHash` runs). Its presence does **not** bump any
schema version: the operation stays `de.operation/2` and the package adds
no new `de.package/` rev — an older loader ignores the field and simply
installs no fences (safe: today's behaviour is already "whatever fences
an operator or a v1 plan put on the unit"). Unload/ABORT leaves
installed fences in place (a flying vehicle must not lose them).

### GCS authoring (the fence editor)

The WebClient's fence tab is the authoring surface: a drawn shape is the
operation fence's editable geometry, and the card's commit upserts it
into `op.fences` (linked via `shape.m_opFenceId`; a re-commit updates,
never duplicates). Restricted/Hard toggles and vertex edits re-sync the
linked fence automatically; deleting the shape removes its fence.

Fences apply to **every flying role** — the editor never sets `roles`,
so a drawn fence goes into every bound package, stays installed on each
unit's fence manager for the whole operation run, and is **not** tied to
any particular mission of that role.

Per-role fences are a feasible follow-up — `roles` is already honoured
end-to-end (schema, validator, compiler, deploy-matrix count and the
op-panel roles badge). The missing piece is only a role checklist on the
fence card fed from `js_operation.fn_roles()`.

## Appendix J — Unattended launch (P4F-04)

A `start:"ground"` + `auto_launch:true` role may declare a **`launch`
envelope**: the bounds inside which a bound unit may take off and fly
without a live operator in the loop. The compiler resolves the envelope
into that role's package and hashes it (`launch.envelope_hash`); the
operator then grants the unit permission for exactly that envelope with
a 1094 `authorize`, and may withdraw it with `revoke_launch`. Without a
grant, every launch still takes the normal live-approval path (P4B-09,
unchanged).

```jsonc
"roles": { "ambulance": {
  "vehicle": "copter", "start": "ground", "auto_launch": true,
  "launch": {
    "sources":      ["gcs", "searcher", "cam_scout", "sdr_scout"],
                     // allow-listed provenance: role names of this op,
                     // "gcs" (operator), "self" (this unit's own modules)
    "missions":     ["deliver"],      // missions/templates it may launch into
    "area":         "op.area",        // "op.area" | convex polygon [[lat,lng],…] (3..200 pts)
    "max_alt_m":    80,               // 10..500, relative to home
    "max_range_m":  3000,             // 50..20000, horizontal from home
    "max_flight_s": 900,              // 60..7200, arm -> landing/RTL complete
    "min_bat":      70,               // 20..100; default params.launch_min_bat, else 60
    "valid_for_s":  14400,            // one grant's max validity, 60..86400 (default 14400)
    "max_launches": 1                 // 1..3, default 1
  } } }
```

| field | rule |
|---|---|
| `sources` | non-empty; each entry a role of this op, `gcs` or `self` (a self-listing warns — self-trigger by a sibling of the same role) |
| `missions` | non-empty; each names a flight mission/template of this role (never `sensor`); a template's approval must not be `auto` unless `params.allow_auto_physical` opts the operation into automatic physical approval (MP-0518) |
| `area` | must resolve; polygon convex, 3..200 pts, ≤ 20 km across; warns when not inside `op.area`; error when the role's layer altitude exceeds `max_alt_m` |
| `min_bat` | warns below `params.launch_min_bat` (the vehicle uses the max of both) |
| geofence | a `launch` role requires `handlers.geofence` of `rtl` or `land` (D6) |

### The package

`pkg.launch = {envelope, envelope_hash}` — `envelope` is the resolved
block (area as an explicit polygon, defaults filled, plus `speed_mps` =
`params.speed` else 5); `envelope_hash` =
`"sha256:" + hex(SHA-256(canonicalJson(envelope)))`. The package `hash`
covers the block, and the compiler adds a hard keep-inside polygon
fence `launch.<role>` over the envelope area to the role's `fences`.
Operations without `launch` compile byte-identically.

### The grant (1094)

```jsonc
// GCS -> one unit, after it answered READY for this run (a re-authorize mints a fresh id)
{a:"authorize", run, grant:{ id:"<uuid v4>", role, party:"<this unit>",
                             envelope_hash:"sha256:…", valid_for_s:14400,
                             max_launches:1, by:"<operator>", gcs:"<gcs party>" }}
{a:"revoke_launch", run, grant:"<id>"}

// unit -> GCS
{a:"ready", run, hash, site_auto_launch:true|false,
           launch:{has_envelope:true, envelope_hash:"sha256:…"}}
{a:"grant", run, grant:"<id>", st:"valid"|"void"|"used"|"rejected",
           why?, left_s?, uses_left?}
```

A grant is bound to one unit, one run and one envelope hash;
`valid_for_s`/`max_launches` never exceed the envelope's. It is never
stored by the GCS (no localStorage, package store or deploy restore) and
never queued offline — the unit's replies rebuild the GCS view. `by` is
display only; the unit records the authenticated 1094 sender as decider
of record.
