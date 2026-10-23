# home_guard — SITL demo runbook (MP-0312, prepared 2026-10-23 — NOT yet executed)

End-to-end rehearsal of this scenario in DroneEngageStudio sim
(`droneengage_simulation_land`): an injected `detect.detected` leads to the
drone's approval request, then the follow (`orbit_target`) plus the
`gpio`/`sound` actions — all recorded in the run journal.

**Status: scaffold only.** The scenario + world YAMLs below are drafted and
ready to copy into `droneengage_simulation_land`; the live run is deferred
(owner decision 2026-10-23 — prep only, no SITL run). The executing session
should tighten the journal regexes against real journal output — the
patterns below follow the p6 acceptance-test conventions
(`tests/acceptance/p6_accept_sar_manual.yaml`).

## Architecture

- **rover1** — `cls: rover`, module `stub_ai_box` (world-driven detections,
  fires `detect.detected` when a `person` entity is inside its box range,
  ~50 m). Role: `rover_scout`.
- **drone1** — `cls: copter`, modules `de_gpio` (sim template — `gpio.<pin>`
  surface; the op drives `pin: strobe_light`) + `de_sound` (null backend).
  Role: `drone_guard`, `start:"ground"` + `auto_launch` — needs
  `config.de_comm.sv_allow_auto_launch: true` so the op's launch approval
  arms it (p6 pattern).
- **world** — one `person` entity parked inside the `@yard` polygon near the
  patrol route (SITL home -35.363262, 149.165237). `cls: person` is what the
  stub reports as `detect.detected` with `target: person`.
- **operation** — this fixture's `operation.json` bound to `site.json`,
  compiled into the scenario's `operation:` slot (`.deop` source or a
  `packages/*.json` spec — `tools/compile_op.js` / `verify_wrap.js` are the
  sim-side helpers; the scenario `verify:` gate runs the same verifier as
  the webclient).
- **operator** — standing policy auto-approves launch + action after a
  delay. The approval REQUEST is the evidence — it and the decision both
  land in the journal (`APPROVAL_REQ` / `APPROVAL_OK`).

## Files to create in droneengage_simulation_land (outside this task's Touches)

`worlds/home_guard.yaml`:

```yaml
# home_guard demo world — one intruder standing in the yard near the
# rover's patrol route (SITL home area).
version: 1
origin: [-35.363262, 149.165237]
entities:
  - {id: person_1, cls: person, pos: [-35.3630, 149.1658]}
```

`scenarios/demos/home_guard.yaml`:

```yaml
# home_guard SITL demo (MP-0312): injected detect.detected -> approval
# request -> follow (orbit_target) -> gpio.flash + sound.say journaled.
version: 1
name: home_guard
realtime: true
seed: 7
transport: fake
world: ../../worlds/home_guard.yaml
operation: ops/home_guard.deop          # compiled from this fixture's op+site
verify: {cli: ../../tools/verify_wrap.js}
settle_s: 30
fleet:
  - {id: rover1, cls: rover, role: rover_scout, modules: [stub_ai_box],
     at: {north_m: 0, east_m: 0}}
  - {id: drone1, cls: copter, role: drone_guard,
     modules: [de_gpio, de_sound],
     config: {de_comm: {sv_allow_auto_launch: true}}}
operator:
  approve: {launch: {after_s: 3}, action: {after_s: 2}}
  confirm: {person: {after_s: 5}}
timeline:
  - {t: 0,  do: wait_online, timeout: 180}
  - {t: 5,  do: mode, unit: "all", mode: GUIDED}
  - {t: 10, do: deploy}
  - {t: 15, do: arm, unit: rover1}       # drone1 arms via launch approval
  - {t: 20, do: start}
  # the stub fires detect.detected itself when person_1 is inside the
  # rover's box range; the belt-and-braces injector if it does not:
  # - {t: 30, do: fire, unit: rover1, event: detect.detected,
  #    payload: {tid: "person_1", pos: [-35.3630, 149.1658, 0], conf: 0.9}}
  - {t: 30, do: wait_journal, unit: rover1, re: "detect.detected|alert.intruder",
     timeout: 120}
  - {t: 35, do: wait_journal, unit: drone1, re: "APPROVAL_REQ|launch", timeout: 120}
  - {t: 40, do: wait_journal, unit: drone1, re: "APPROVAL_OK", timeout: 120}
  # orbit_target follow + warn actions on the drone
  - {t: 45, do: wait_journal, unit: drone1, re: "orbit|follow", timeout: 180}
  - {t: 50, do: wait_journal, unit: drone1, re: "gpio|strobe_light", timeout: 120}
  - {t: 55, do: wait_journal, unit: drone1, re: "sound|GET OUT OF AREA", timeout: 120}
  # end the op like the operator would — all_clear fires the end path
  - {t: 60, do: event, event: alert.all_clear}
  - {t: 65, do: wait_journal, unit: "all", re: "OP_END", timeout: 180}
assert:
  - journal_count: {unit: rover1, re: "detect.detected|alert.intruder", at_least: 1}
  - journal_count: {unit: drone1, re: "APPROVAL_OK", at_least: 1}
  - journal_count: {unit: drone1, re: "strobe_light|gpio", at_least: 1}
  - journal_count: {unit: drone1, re: "GET OUT OF AREA|sound", at_least: 1}
  - journal_order: {unit: drone1, first: "APPROVAL_REQ", then: "orbit|follow"}
teardown: land
```

## Run

```bash
cd droneengage_simulation_land
# compile this fixture's operation.json + site.json into the scenario's
# operation: slot (tools/compile_op.js), drop it at scenarios/demos/ops/
./sim run scenarios/demos/home_guard.yaml --keep
# or interactive: ./sim view ... (render: {mode: viewer} variant)
```

The run's last line is `RESULT <dir>/summary.json`; the merged per-unit
journals in the run dir are the MP-0312 evidence — paste the detect →
approval → follow → gpio/sound lines into the task's `## Notes` together
with the exact commands used.

## Notes for the executor

- `de_gpio` needs a `strobe_light` pin in its sim template/config — GE-07:
  `de_gpio` reads `run/<unit>/de_gpio/gpio_inputs.json` for inputs; the op's
  `gpio.write {pin: strobe_light}` must name a pin the unit advertises.
  Check `modules/templates/de_rpi_gpio.sim.json` and add the pin if absent.
- If `verify:` blocks the deploy, check whether it is a real finding or a
  fixture gap — do not `proceed_rules` past a real error.
- SL-0075 (port allocation) was in flight when this was prepared — if the
  sim engine changed since, re-run `./sim validate` on the file first.
