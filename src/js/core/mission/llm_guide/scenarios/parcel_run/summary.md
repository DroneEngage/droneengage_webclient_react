# parcel_run — plain-language summary (LLM artifact 3 of 4)

Coordinate-free by construction: every place below is a `@name` the
operator draws on the map — this document contains no coordinates.

**courier** — one copter waiting at `@depot` (`start: ground`,
`requires: camera, payload`). A `deliver` run is fired **manually** —
that fire *is* the dispatcher's approval; nothing flies on its own.

**a run** — the drone takes off at `@depot`, transits to `@drop_zone`
at 40 m, then holds at the `window` gate: it waits up to 300 s for the
recipient's `deliver.window` event. If the window never opens, the
gate's `on_timeout: rtl` contingency flies the drone home with the
package still attached. On release it descends to a 20 s loiter at 6 m
where `payload.release` fires — itself gated by an `operator`
approval — then emits `deliver.delivered` and climbs back to 40 m.

**what's next** — the `next` branch waits 120 s for `deliver.next`:
a queued parcel jumps to `pickup` (back to `@depot`, land for reload);
on timeout `else: "standby"` parks the drone on the deliver mission's
own end hold — it loiters over the drop zone until the next
`deliver.next` trigger activates `pickup` on its own. `recall` is a
separate manual mission to `@depot` at any time.

A hard keep-inside geofence on `@service_area` bounds the courier;
firing `deliver.abort` from the GCS ends the operation with an RTL.

**Assumptions the operator must acknowledge before deploy** — see
`assumptions[]` in the operation (cruise/drop altitudes for an
unsurveyed drop zone, the unit-configured release mechanism, the
standby loiter over the customer's position).
