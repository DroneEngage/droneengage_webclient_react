# ESTIMATES.md — the endurance/timing model (TASK-P5-05, decision V6)

Every END-*/TIM-* finding is an **estimate** and prints its
`assumptions`. This file is the normative description of the model in
`verify/estimate.ts` — when they disagree, the code is wrong.

## Airframe profile

```ts
interface Airframe {
    cls: VehicleClass;
    cruise_mps: number;   // legs fly at the in-force set speed, else this
    climb_mps: number;    // vertical gain rate
    sink_mps: number;     // vertical loss rate
    max_mps: number;      // earliest-arrival and arrive_at ceiling
    endurance_s: number;  // at 100 % battery, cruise, no payload
    reserve_pct: number;  // [0,1) battery fraction held back
    hover_factor: number; // hold/dwell time costs x this vs cruise
}
```

### Class defaults (`AIRFRAME_DEFAULTS`)

| class  | cruise | climb | sink | max | endurance | reserve | hover_factor |
|--------|--------|-------|------|-----|-----------|---------|--------------|
| copter | 5 m/s  | 2.5   | 1.5  | 12  | 1200 s    | 0.25    | 1.1          |
| plane  | 16 m/s | 3     | 2    | 25  | 3600 s    | 0.25    | 1.0          |
| rover  | 2 m/s  | 0     | 0    | 4   | 7200 s    | 0.25    | 1.0          |

Static units have no airframe; a `static` role is never estimated.

Override precedence (highest last): **class default →
`op.params.airframe.<role>` → `ctx.airframes[unit]`** (the bound unit's
own profile — the GCS may fill `max_mps` from the unit's reported `spd`,
P4A-10). `params.airframe` is op-level only and is validator-checked
(unknown fields are errors — a typo would silently drop a model
assumption).

## Mission estimate — `fn_estimateMission(pkg, mission, af, opts)`

Walks the segment's compiled FC items (manifest kinds, not just MAV_CMDs,
so a `nav.loiter` LOITER_TIME is told apart from a `gate.hold` one). Three
clocks run in parallel; two energy totals ride along:

- `dist_m` — horizontal metres (haversine) + loiter-circle metres.
- `t_nom_s` — wall clock, nominal: gate/branch/end holds release at
  once (0 s), the end contingency is *not* flown (the supervisor handles
  the mission end per `end_state`).
- `t_worst_s` — wall clock, worst: every hold burns its full timeout,
  then the end contingency fires (the way home).
- `t_min` (per leg/step, in `steps`) — earliest possible arrival: legs
  at `max_mps`, dwells skipped.
- `cost_nom_s`/`cost_worst_s` — endurance-seconds spent: flight time
  counts 1:1; **hold/dwell time counts `hover_factor` ×** (a copter
  hovering ~1.1× its cruise burn).

Per item:

| item / kind                | nominal | worst | notes |
|----------------------------|---------|-------|-------|
| takeoff / wp / guided / approach | leg + vertical | same | leg at in-force speed |
| `set.speed`                | sets leg speed | — | applies to later legs |
| `loiter_time`              | `time` s dwell | same | cost × hover_factor |
| `loiter_turns`             | `2πr·turns / speed` | same | r=0 → `LOITER_DEFAULT_RADIUS_M` (60 m); cost × hover_factor |
| `loiter unlim`             | 0 | 0 | unknown dwell — assumption noted |
| `gate.hold` / `branch.hold`| 0 | `timeout` | cost × hover_factor |
| `gate/branch.contingency`  | 0 | 0 | mid-plan timeout abandons the segment; the role-level farthest-point RTL bounds the way home |
| `end.hold`                 | 0 | its timeout | cost × hover_factor |
| `end.contingency` rtl      | 0 | home leg at cruise + sink descent | reported as `ret_*` |
| `end.contingency` land     | 0 | descent at sink | |
| `end.guard`, yaw, cam_trigg, guided flag | 0 | 0 | markers |
| `land`                     | leg + descent to 0 at sink | same | |
| `nav.rtl` (authored step)  | home leg at cruise + descent | same | flies in every scenario |

Vertical: `|Δalt| / climb_mps` (up) or `/ sink_mps` (down), **added** to
the horizontal time (conservative — real vehicles climb in transit).
Altitude frames are compared as bare numbers — no home elevation / DEM
datum; an `abs`/`terrain` item emits an assumption.

The result also carries `steps` (step id → arrival on all clocks),
`entry` (first positioned item — the transfer-leg anchor) and `farthest`
(the visited point farthest from home — where the worst-case way home
starts). No `home` in `opts` → rtl/farthest legs count 0 plus an
assumption.

## Wind — `ctx.wind` / `opts.wind` (MP-0507)

Wind is a **deploy-time condition**, not part of the operation — it
rides `VerifyCtx.wind` (`{ speed_mps, from_deg? }`, JSON-able across
the Worker boundary) and never touches the op or its hash. Absent or
`speed_mps <= 0` = still air: every figure is identical to before.

`from_deg` is the meteorological direction the wind blows **FROM**,
degrees clockwise from north. For each horizontal leg the estimator
solves the wind triangle at the leg's airspeed `v` (the in-force
`set.speed`, else `cruise_mps`; `max_mps` on the `t_min` clock;
`cruise_mps` on rtl/transfer/home legs):

- leg bearing `β` = `fn_bearing(from, to)`; the wind blows TOWARD
  `from_deg + 180`;
- along-track wind `w∥ = w·cos(to − β)`, cross-track `w⟂ = w·sin(to − β)`;
- ground speed `g = w∥ + √(v² − w⟂²)` — the vehicle crabs into the
  crosswind and keeps `v` through the air.

**Worst case — no `from_deg`:** every leg takes a full headwind,
`g = v − w`.

**No headway:** `g <= 0` or no real solution (`w⟂ > v`) → the leg is
unflyable. Its time is counted at a token 0.1 m/s (the estimate stays
finite and huge) and `wind_blocked` is set — **END-005** reports one
error per role/unit. In the worst-case rule that is exactly
`wind >= airspeed`; with a direction it is only the legs the triangle
actually leaves standing still (a strong tailwind still flies).

Applied to: `nav`/`gate`/`branch` approach legs, `land` legs, authored
`nav.rtl`, the end contingency's way home, the role-level transfer
legs and the farthest-point RTL (`fn_homeLeg`). NOT applied to
loiter-turn circles (a turn pattern has no single bearing) or to
vertical time. TIM-* rules do not see wind — they read the same
`fn_estimateMission` clocks without `opts.wind`.

END-001..END-004 all compare the wind-adjusted times; every finding's
`assumptions` names the wind (speed + direction, or the worst-case
rule).

## Role endurance — `END-*` (`needs: ['fleet']` for homes)

Per (role, bound unit); unbound roles are estimated role-level with the
class default.

- **nominal plan** = the missions `fn_eventLiveness` marks activated at
  `'internal'` strength (the `op.start` mission plus the main-path event
  chain), each flown once: `cost_nom` summed, no way home (the reserve
  covers it — END-003 checks that).
- **worst case** = nominal + every *other* activatable flight mission of
  the role once (any activation strength — a manual fire counts). Each
  preemption adds that mission's worst cost *without* its own way home
  plus a **transfer leg** from the farthest point visited so far to the
  mission's first positioned item, at cruise. Then **one** RTL home from
  the farthest point of all (cruise + sink descent).
- **available** = `endurance_s × (1 − reserve_pct)`, optionally × the
  unit's current battery (`ctx.fleet[unit].battery_pct` — the Phase-6
  live check).
- Sensor missions never fly (no FC items). Templates carry no compiled
  body — P5-06 estimates the worst generated mission; here they only get
  an assumption note.

Rules: END-001 error `cost_nom > available`; END-002 warning
`cost_worst > available`; END-003 warning `battery_low` threshold
(`op.params.battery_low_pct`, else the de_comm default
`sv_battery_low_pct` = 25) `< ret_farthest_s / endurance_s × 100` —
checked only when `handlers.battery_low` is declared; END-004 info — the
estimates table per role/unit; END-005 error — `ctx.wind` leaves a
planned leg with no headway (see "Wind" above; silent when no wind is
given).

## Timing — `TIM-*`

Absolute times exist only for `op.start` missions (a triggered mission's
activation time is unknown — relative estimates only). `at_ms` gates are
skipped: absolute fleet time needs the run's wall clock.

- TIM-001 warning — barrier term `{event, from: R}` on role Q:
  `latest producer's nominal emit time − Q's nominal gate arrival >
  timeout` → "barrier may time out (≈ X s late)".
- TIM-002 error — `time_at`/`arrive_at` `after_start_s` `<` earliest
  possible gate arrival (legs at `max_mps`, no dwell): can never hold;
  warning when `<` the nominal arrival.
- TIM-003 error — `arrive_at`: `leg_m / (T − nominal gate arrival) >
  max_mps` (`leg_m` from the compiled `gate.hold` row, P4A-02).
- TIM-004 warning — `time_at` gate whose `timeout <
  after_start_s − nominal arrival`: the backstop fires first.

## `fn_estimateRemaining(pkg, state, af, opts)`

Phase 6's live hook (P6-06 "endurance vs remaining work"): the same walk
from `state.seq`/`state.pos`/`state.speed_mps` instead of the segment
start.

## What is ignored

- **Payload mass** — endurance is the no-payload figure; a `payload.*`
  mission is optimistic by its payload's share.
- **Temperature and battery ageing** — `endurance_s` is a nameplate
  figure; the `reserve_pct` is the intended margin.
- **Climb-while-cruising** — vertical time is *added*, not overlapped.
- **Loiter radius 0** — FC default assumed 60 m.
- **Altitude frames** — `rel`/`abs`/`terrain` deltas compared as bare
  metres.
- **Transfer legs inside the nominal plan** — sequential activations are
  summed without the repositioning leg (the vehicle is wherever the
  previous mission ended); only preemption transfers are counted.
- **`at_ms` gates, sensor-mission timing, template bodies** — out of
  scope (P5-06 / later).
