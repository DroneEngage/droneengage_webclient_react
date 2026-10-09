# `js/fleet/` — the impure fleet layer

This folder holds the **live** side of the fleet features: singleton
modules (`js_*` naming) that own timers, `performance.now()`, the event
emitter, the websocket facade, and Leaflet drawing.

The split with `src/js/core/` is deliberate:

- **`core/`** — pure TypeScript. No DOM, no sockets, no globals, no
  timers. The same code runs in the browser and in Jest, and several
  files are pinned against C++ twins in `de_comm` by shared JSON test
  vectors — they must stay deterministic.
- **`js/fleet/`** — thin impure wrappers around that pure code. They feed
  real wire messages in, apply real clocks, dispatch UI events, and send
  replies back out. This is the only place side effects live.

So: pure algorithm in `core/`, one impure singleton here per feature.

## Files

### `js_fleetClock.js`

The GCS's fleet clock — the shared time the whole fleet agrees on.

- Wraps `core/fleet/fleetClock.ts` (`CEvFleetClock`).
- `js_andruav_ws.js` feeds it the comm-server connect push (9007) and
  ping/pong replies (9005); `performance.now()` is the local clock.
- `fn_nowFleet()` is the read API everyone uses for t_start alignment
  and countdowns.

### `js_fleetRoster.js`

The "who is here" table — which drones are alive, stale, or lost.

- Wraps `core/fleet/fleetRoster.ts` (`CFleetRoster`).
- `core/protocol/runtime.js` hands it every decoded 1092 (DE_ROSTER)
  frame; it repaints the Supervisor tab's Fleet table via
  `EE_fleetRosterUpdated`.
- Also read by `js_worldModel.js` (peer digests) and the map label
  (altitude layer).

### `js_worldModel.js`

The shared target table — what targets the fleet has found and their
state (candidate / confirmed / dismissed / served).

- Runs the pure algorithm in `core/mission/worldModel.ts` on live
  traffic: detection events (1090 envelopes) and operator decisions
  (1093).
- Because the table is a pure function of those inputs, this copy
  converges with every vehicle's own copy.
- Also owns the resend watch: when a peer's roster digest differs it
  re-broadcasts the run's decisions so a drone that missed them
  (link cut, reboot) catches up.

### `js_targetLayer.js`

Draws the world-model targets on the 2D Leaflet map — one coloured
circle per target (uncertainty radius, state colour) with a clickable
centre dot.

- Reads `js_worldModel.js`, repaints on `EE_worldModelChanged`.
- Pure Leaflet/DOM side effect — there is no `core/` counterpart.

### `js_missionPlanLayer.js`

The shared "show a mission's plan on the map" flow — used by the
supervisor fleet table, the run cards, and the mission-map gadget.

- Sends 1086 `{a:"plan", mission}` via `API_supervisorAction`, consumes
  the 1088 `EE_unitSupervisorPlan` reply (matched by source party plus
  the reply's `plan.mission` — the reply carries no request id), converts
  it with `fn_planItemsToWayPoints`, and dispatches the preview
  `EE_msgFromUnit_WayPoints` the R-WP renderer draws under the unit's
  own layer. An empty wps payload deletes the drawing.
- Owns the drawn set (`drawParty -> {mission, trigger, active, unit}`)
  once for all controls — the map is shared, so a mission drawn from one
  control shows as drawn in the others. Hosts re-render via
  `fn_subscribeChanges`.

### `js_allocCoord.js`

The GCS allocation coordinator — decides which drone gets which sector
when an allocated mission template fires.

- Collects bids (`sys.alloc.bid`), waits `bid_window_s`, then runs the
  **same pure function the vehicles use** —
  `core/mission/alloc/assign.ts` `fn_allocAssign` — and publishes
  `sys.alloc.assign` at a higher precedence than the vehicles' own
  fallback coordinator.
- Also mirrors allocation state (bids, assignment, sector claims and
  conflicts) for the map layer and the op-panel status row.

### `js_approvalQueue.js`

The operator approval queue — "drone X wants permission to
launch/activate, yes or no?"

- Aggregates approval requests from every unit's 1087 status, sends the
  decision back as a 1090 `sys.approval`, and resends it while the
  request stays pending.
- Owns the 1 s scan tick and the speak-once alerts (`js_speak`).

### `js_factLog.js`

The sticky-fact log — the GCS's copy of every important fleet event in
a run.

- Watches the 1090 traffic and keeps the sticky facts per
  (operation, run); replays them to a vehicle that asks
  (`sys.facts.req`) after its coverage digest diverges.
- Also lets the operator fire a sticky fact manually ("target found").

## `test/`

Jest tests for the impure stores (`js_allocCoord`, `js_approvalQueue`,
`js_factLog`). The pure `core/fleet` and `core/mission` code is tested
in its own `core/**/test/` folders with the shared conformance vectors.
