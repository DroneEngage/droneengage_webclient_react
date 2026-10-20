# home_guard — plain-language summary (LLM artifact 3 of 4)

Coordinate-free by construction: every place below is a `@name` the
operator draws on the map — this document contains no coordinates.

**rover_scout** — one rover carrying a camera and a DE-AI perceiver
(`requires: camera, perceive`). When the operation starts it drives to
`@yard_gate`, emits `guard.on_patrol`, then patrols `@patrol_route`
inside `@yard` at 2 m/s. From the moment it starts patrolling its
`watch` pass keeps the perceiver armed for `person` detections
(min_conf 0.6).

**detection → alert** — a `person` detection on the rover fires the
module's `detect.detected` fact. `watch` forwards it as
`alert.intruder` to the GCS event log, and the world model tracks it —
`sys.target_new` is what the drone responds to.

**drone_guard** — one copter waiting on the ground
(`start: ground`, `auto_launch`, launch envelope: inside `op.area`,
≤ 60 m alt, ≤ 500 m from home, ≤ 15 min, ≥ 60 % battery, one launch
per grant). On each new `person` target two passes activate — always
behind `approval: "operator"`:

- `follow_intruder` — generated orbit over the target position
  (radius 60 m, 6 turns, 40 m), then holds; 90 s end backstop to RTL.
- `warn` — strobes the `strobe_light` GPIO pin and says
  "GET OUT OF AREA" roughly every 20 s while target updates keep
  arriving.

A hard keep-inside geofence on `@yard` bounds `drone_guard`; breaching
it triggers the `geofence` handler (RTL). `return_home` is a manual
mission landing at `@home_pad`. Firing `alert.all_clear` from the GCS
ends the operation: the drone RTLs, the rover holds.

**Assumptions the operator must acknowledge before deploy** — see
`assumptions[]` in the operation (orbit size/altitude defaults, the
yard-bounds follow limit, the configured strobe pin name).
