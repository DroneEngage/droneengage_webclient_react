# site_patrol — plain-language summary (LLM artifact 3 of 4)

Coordinate-free by construction: every place below is a `@name` the
operator draws on the map — this document contains no coordinates.

**patrol_unit** — a *variable* fleet: `count: {min: 2, max: 4}`
identical copters (`requires: camera`), bound at deploy time. They wait
on the ground (`start: ground`, `auto_launch`, launch envelope: inside
`op.area`, ≤ 90 m alt, ≤ 800 m from home, ≤ 20 min, ≥ 50 % battery,
3 launches per grant).

**an inspection** — firing `patrol.inspect` from the GCS activates the
`sector_sweep` template behind `approval: "operator"`. The allocator
partitions `@patrol_area` into strips (`policy: "partition"`,
`split: "strips"`, `region: "op.area"`, `max_n: 4`), the bound units
bid, and each flies a lawnmower over its own `alloc.sector` at its own
`alloc.layer_alt` — layers base 40 m / step 10 m keep up to four units
deconflicted — snapping `camera.capture` at every generated point.
120 s end backstop to RTL.

**done** — firing `patrol.stand_down` ends the operation: everyone
RTLs. A hard keep-inside geofence on `@patrol_area` bounds the fleet.

**Assumptions the operator must acknowledge before deploy** — see
`assumptions[]` in the operation (the 2–4 unit sweep cadence, the layer
deconfliction, the camera footprint estimate).

**Note for reviewers** — this fixture ships two verify reports:
`verify_report.json` is the *resolved* operation (the deploy artifact —
all geometry substituted; the dynamic check instantiates the real
sweep and flags a `DYN-006` endurance warning to acknowledge), while
`verify_report_bound.json` is the *bound* document the live editor
verifies — it additionally shows the `ASM-001` assumption
acknowledgements and a known verifier gap: the dynamic sampler does not
yet resolve `@name` references inside `allocate`, so it reports
`DYN-001`/`DYN-002` errors on the bound doc (the resolved doc verifies
clean). Tracked under MP-0315's task notes.
