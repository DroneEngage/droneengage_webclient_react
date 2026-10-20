# search_rescue — plain-language summary (LLM artifact 3 of 4)

Coordinate-free by construction: every place below is a `@name` the
operator draws on the map — this document contains no coordinates.

**plane_search** — one fixed-wing plane carrying a camera and a DE-AI
perceiver (`requires: camera, perceive`), already airborne at op start.
It transits to `@search_entry` at 90 m, emits `sar.searching`, then
flies a survey lane pattern over `@search_area` at 90 m / 18 m/s with
80 m lane spacing. From the moment the sweep starts, its `watch` pass
keeps the perceiver armed for `person` detections (min_conf 0.65).

**detection → alert** — a `person` detection fires the module's
`detect.detected` fact. `watch` snaps a `camera.capture` photo and
forwards the sighting as `sar.sighting` to the GCS event log; the world
model tracks it — `sys.target_new` is what both responders react to.

**the mark-and-hold response** — on each new `person` target, and only
after `approval: "operator"`:

- `mark` (plane) — a wide orbit over the reported position
  (radius 200 m, 4 turns, still at survey altitude 90 m) keeping the
  sensor trained on the spot; 120 s end backstop to RTL.
- `hold_over` (copter) — `copter_mark` launches from `@relay_pad`
  (ground start, launch envelope: inside `op.area`, ≤ 60 m alt,
  ≤ 2.5 km from home, ≤ 25 min, ≥ 50 % battery, up to 2 launches per
  grant) and orbits the marker low (radius 40 m, 50 m) so the ground
  crew can home in on it; 90 s backstop to RTL.

A hard keep-inside geofence on `@ops_area` bounds both aircraft;
breaching it triggers the `geofence` handler (RTL). `recover` is a
manual mission that brings the plane back to `@strip` at 90 m where it
loiters awaiting landing; `return_pad` lands the quad at `@relay_pad`.
Firing `sar.stand_down` from the GCS ends the operation: both RTL.

**Assumptions the operator must acknowledge before deploy** — see
`assumptions[]` in the operation (the 80 m/90 m camera footprint, the
plane's 200 m orbit inside its turn envelope, marker drift while the
quad transits).
