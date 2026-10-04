# What each folder in `core/` is for

Everything under `core/` is the "brain" of the web client: pure logic that
does not touch the screen, the network, or the DOM. It can run in the
browser and in tests, and it mirrors matching code on the vehicle side.

## `fleet/`

Keeps track of the fleet — the group of drones taking part in an operation.

- `fleetClock.ts` — the shared clock. The drones and this GCS need to agree
  on the time, so this file learns the comm server's clock and keeps it
  fresh from ping/pong replies.
- `fleetRoster.ts` — the "who is here" table. Each drone says hello every
  few seconds; this file marks each one alive, stale, or lost based on how
  long it has been silent.
- `fleetOpStatus.ts` — a vote counter. It looks at what every drone reports
  and works out the majority phase of the operation and whether the
  operation has ended.
- `fleet/test/` — tests for the three files above.

## `mission/`

The mission planner (version 2). An "operation" file describes a whole
mission for several drones; the code here checks it, compiles it into a
per-drone package, and sends it out. See `mission/OPERATION_V2.md` for the
file format.

- `mission/alloc/` — work sharing. When several drones bid for a job, this
  picks the winners and splits the area into a sector per drone
  (`assign.ts`).
- `mission/deploy/` — sending the mission out. `binding.ts` decides which
  real drone is allowed to play which role in the operation.
  `deploySession.ts` runs the prepare → ready → start conversation with
  the drones and tracks who answered what.
- `mission/expr/` — the `${…}` mini-language. Operation files can contain
  small formulas like `${self.bat > 30}`; this folder parses and evaluates
  them safely (spec in `mission/EXPR.md`).
- `mission/geo/` — map maths. Latitude/longitude conversion helpers and the
  shape generators that produce waypoint lists: lawnmower surveys, orbits,
  expanding squares, sector splits, etc. `geoPreview.ts` draws them on the
  map for quick visual checks.
- `mission/patterns/` — turns a high-level `pattern` step ("fly a survey
  over this polygon") into plain waypoint and camera-trigger steps before
  compiling.
- `mission/verify/` — the safety checker. It reads an operation or a
  compiled package like a program and reports errors, warnings, and info
  before anything is sent to a drone (e.g. timing conflicts, geometry
  problems, missing capabilities). Each rule is one small file; see
  `mission/verify/README.md`.
- `mission/test/` — all the Jest tests for the mission code, plus the
  shared fixture and "golden" JSON files that pin the exact expected
  output (also used to check the C++ twin agrees).

## `model/`

Type definitions that describe a unit (one drone/vehicle) as seen by the
core layer. It is a trimmed-down contract of the real unit class so the
pure code knows which fields and methods it is allowed to use.

## `protocol/`

Handles messages coming in from drones, split into small pure steps:

- `decode.ts` — normalises the raw websocket frame into a clean message.
- `reduce.ts` — works out which fields on the unit should change (e.g. new
  GPS position) and returns them as a list of patches — it does not change
  anything itself.
- `effects.ts` — works out which commands should be sent back out (e.g.
  "send my ID"), again as a list, not by sending them.
- `runtime.js` — the only "real world" part: it applies the patches to the
  unit, fires the events, and sends the commands.
- `path.js` — small helper to read/write nested fields by a dotted name.
- `protocol/test/` — tests for the reducer.
