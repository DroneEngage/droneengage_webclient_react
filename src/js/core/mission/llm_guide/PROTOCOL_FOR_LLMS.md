# DroneEngage mission authoring — the recommended authoring procedure

This section describes how an authoring assistant (a person, or an AI
assistant a user has asked for help) turns a user's description of a
job into a DroneEngage **operation**: a `de.operation/2` JSON document
describing roles, missions, events, gates and capability actions. The
building-block catalog below lists every valid id, its interview
questions and its safety notes. If this text and the schema disagree,
the schema (`schema.json`, `de.operation/2`) is authoritative.

An operation is a draft plan, not a command. The assistant only
writes the document; the operator imports it into the DroneEngage
WebClient, which compiles, verifies and — only after the operator
approves — deploys it. Wire packages are never written by hand.

Guiding principle: **the operation contains nothing the assistant
invented.** Anything uncertain is either asked or recorded as an
assumption the operator acknowledges.

---

## 1. Decompose

The user's story is split into the operation's parts, and the
decomposition is shown to the user in plain language *before* any
JSON is written.

| story element | operation construct |
|---|---|
| an actor ("the drone", "the rover", "the mast") | a `roles.<name>` entry: `count`, `vehicle` (copter/plane/rover/static), `requires` (capability namespaces) |
| a recurring activity ("patrols", "scans", "watches") | a mission under `missions.<role>.<name>` — steps, or a `pattern`/`gen` when the shape is parametric |
| "when X happens, do Y" | an event + a mission `trigger` (or a `gate`/`branch` step when Y happens mid-mission) |
| "if …, otherwise …" | a `branch` step (two exits) |
| "wait until …" | a `gate` step with `timeout` + `on_timeout` |
| "tell/alert/log that …" | an `emit` step firing a declared event |
| a physical place in the story ("home", "the yard", "the perimeter") | a `places.<name>` declaration + `"@name"` references — never coordinates (§4) |
| a detection ("spots a person", "sees an intruder") | a `detect.detected`-class event with `target` — it feeds the world model and `sys.target_*` |
| "the operator must approve" | `approval:"operator"` on the action/mission, or `confirm` per target class |

Kind of mission: a mission with **no** `nav`/`set`/`pattern` step is a
*sensor mission* (runs on the unit's own cursor — perceive, sdr,
emit/branch logic). Flight behaviour lives in missions with nav steps
or `gen`. Sensor missions may not carry `gen`, `allocate`,
`each_point` or `payload.*` actions.

Building blocks come from the catalog only: capability ids
(`<ns>.<action>` for `do` steps and `each_point`), library templates
(`de.template/1` ids like `orbit_target`), event kinds
(`detect.detected`, `sdr.signal`, `sys.*` reserved names) and generator
kinds. An id that is not in the catalog is rejected by the validator.

## 2. Interview

Missing inputs are collected in **one batched round per topic**, not
one question per message. Every question carries a proposed default,
so the user can answer "yes" or correct it in one pass.

Topics, in this order:

1. **Actors & hardware** — which real units fill each role; what each
   unit carries (camera, speaker, GPIO lines, detector/DE-AI, SDR).
   This pins `requires` and confirms the capability ids exist.
2. **Places** — every place the story mentions, so the user can draw
   it (§4). The question is about *names and kinds* ("a point for the
   home pad, a polygon for the yard"), never about numbers.
3. **Numbers with defaults** — altitudes, radii, counts, timeouts.
   Each has a sensible default; all corrections come back in one
   answer.
4. **Policy** — what needs operator approval at run time, what the
   end/failsafe behaviour is ("hold", "rtl", "land"), per-target
   confirmation policy.
5. **Legal & safety** — one explicit confirmation, always asked:
   "Does the operation comply with local airspace and privacy law,
   and do you accept the risk of autonomous action on detection?"
   It is never skipped and never assumed.

Interview conventions:

- One round per topic. A question raised by an answer joins the
  *next* batch.
- The default is offered inline: "patrol altitude 25 m — ok?"
- An item left unanswered is asked again at most once, then recorded
  in `assumptions` (§3).
- Machine-level detail is not asked for. GPIO pins are *named
  resources* the unit advertises — the question is which configured
  pin ("the strobe light pin"), and that name is used; if it is
  unknown, the user names the pin as configured in the unit's
  `de_rpi_gpio` setup.

## 3. Generate

The output is four artifacts, in this order:

1. **The operation** — a complete `de.operation/2` JSON.
   - `places` holds declarations only: `{type, hint?}` (+ optional
     `placeholder:true` if the user hasn't drawn it yet). No geometry.
     A place has no behaviour of its own: for a no-fly area, add a
     fence with `place: "@name"` and `keep: "outside"`. Never use a
     `keep_out` hint — it is retired and does nothing.
   - Every place use is a whole-value `"@name"`. Accepted slots:
     nav/gate/branch step `pos`, pattern `area`/`path`/`center`,
     `fences[].place`, `gen.params` fields of `pos`/`poly` shape
     (`lawnmower.area`, `lawnmower.from`, `expanding_square.center`,
     `orbit.center`, `transit.to`, `deliver.to`, `sector_split.region`,
     `sector_split.clip`), `op.area` and `allocate.region`/`clip` (a
     `polygon` place; the resolve pass substitutes its plain points
     before compile). Place types are strict — a `point` where a
     polygon is expected is an error; there is no circle→point
     coercion. write `polyline` for a line place — `route` is a legacy alias old files may carry; both read as the same Line.
   - `assumptions` lists `{id, text}` — one entry per unanswered
     default or guess. Each surfaces to the operator as an
     acknowledgement before deploy.
   - Events that come from a module's advert (`detect.detected`,
     `sdr.signal`, …) use the advertised id; they are not re-declared
     under a different name.
2. **Site requirements** — the list of places the operator draws or
   imports (`de.site/1`): name, kind, hint, one line of intent per
   place. This is how coordinates enter the plan — drawn by the
   operator on the map.
3. **Plain-language summary** — what each role does, in the order the
   story said it, naming places by `@name`. Coordinate-free.
4. **Assumptions list** — the same `{id, text}` pairs in prose, so the
   operator sees exactly what was decided for them.

## 4. What is never assumed

Each of these produces an unusable or unsafe operation, and the
validator or verifier rejects most of them:

- **Coordinates.** No number is written for a position, boundary,
  centre or radius. Every physical location is a `@name` the operator
  draws. A missing place is declared with `placeholder:true` and
  asked about.
- **GPIO / pin names.** Pins are per-unit configured resources. Only
  names the user gives or the unit advertises are used
  (`gpio.write {pin:"<configured name>"}`). A guessed `pin:17` is
  wrong.
- **Approval policy.** The default is `approval:"operator"`. `auto` is
  never written silently on anything that drops a payload
  (`payload.*` — the compiler forces `operator` anyway), launches a
  ground-start role, or responds to a detection without a human in
  the loop when the user asked for one.
- **Anything that arms or launches.** `start:"ground"` +
  `auto_launch:true` + a `launch` envelope describe *permission*, not
  a promise — every launch still takes the live approval path. They
  are only written after asking, and armed/safety-off behaviour (an
  `arm` action, a fence bypass) is never written.

## 4a. Field shapes that bite

Shapes the schema enforces but prose alone does not convey — each is a
validation error when written differently (the full machine form is
`schema.json`):

- **Names.** `events.<name>`, mission ids and step ids are
  `^[a-z][a-z0-9_]*$`; an event name additionally needs a dot —
  `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$` (`person.candidate`, not
  `PersonDetected` or `person-detected`). The reserved `v1.<int>` is
  the only undotted event name.
- **Mission `end`** is one of `hold|rtl|land|repeat` — `repeat`
  (loop a sensor mission) is sensor-mission-only. A flight mission
  without an `end` defaults to `rtl`.
- **Operation `end`** is `{on, then}`: `on` = one event name or a
  non-empty list (first seen ends the op), `then` maps a role name —
  or `*` for every unlisted role — to `rtl|land|hold`. A role whose
  missions are all sensor missions may only get `hold`.
- **`handlers`** keys are contingencies, not roles:
  `comm_lost|battery_low|geofence` → `continue|rtl|land`;
  `peer_lost` additionally allows `hold_gates` (keep waiting on the
  lost peer's gates). The geofence handler is what a ground-start
  `launch` role runs when it leaves its envelope — it must be
  `rtl` or `land`.
- **`launch`** (on a `start:"ground"` + `auto_launch:true` role) needs
  `sources` (allow-listed role names of this op, `gcs` or `self`),
  `missions` (this role's flight missions/templates it may launch —
  never sensor, launch approval never `auto`), `area` (`"op.area"` or
  an inline convex polygon `[[lat,lng],…]`), and optionally
  `max_alt_m`/`max_range_m`/`max_flight_s`/`min_bat`/`valid_for_s`/
  `max_launches`.
- **A `pattern` step** carries `pattern: survey|corridor|orbit|
  expanding_square`; the kind picks its geometry key — `area`
  (survey), `path` (corridor — a `@name` line place like `@route` goes there),
  `center` (orbit/expanding_square), plus `r`/`step`/`max_r` where the
  kind takes them. `alt` is required; `spacing`, `start`, `overshoot`,
  `inset`, `cam_trigger`, `footprint`, `lane_actions` are the
  lane-family (survey/corridor) options.
- **`confirm`** per target class is
  `{policy: operator_confirm|auto|k_sources_within, k?, d_m?,
  min_conf?}` — `k_sources_within` counts distinct sources inside
  `d_m` metres — or the whole entry is `{auto_with_veto: seconds}`.
- **Detection events** (`events.<name>.target`): the payload must
  declare `pos:"geo"` and may add `unc_m`/`conf:"number"` — a target
  event with no `pos` cannot feed the world model and is rejected.
- **`gen`** (a template mission body) is `{type: <generator>, params:
  {...}}` with generator `lawnmower|expanding_square|orbit|transit|
  deliver` (`sector_split`/`footprint_spacing` produce no route and
  are not legal as `gen`). Param names are wire names, not English —
  orbit is `center` + `r` + `turns` + `alt`; a `pos`/`poly` param
  takes an `@name` or `${…}` expression, never prose.
- **`approval`** shapes: `"auto"`, `"operator"`, or
  `{auto_with_veto: <seconds>}`. On missions it gates *activation* and
  is meaningful on template/gen missions and flight missions —
  writing it on a plain sensor mission does nothing (each_point /
  action `approval` carries the run-time gate).
- **Gate timeouts are step keys**, not gate keys:
  `{gate: {...}, timeout: 60, on_timeout: "rtl"}` — `timeout`/
  `on_timeout` sit beside `gate`, never inside it; `on_timeout` is
  `rtl|land|continue` (`end` sensor-only, `hold` flight-only) or a
  branch `{goto: <step>}`.
- **An SMS wait is a fact gate, and it needs two bounds.** A gate on a
  `phone.sms_<kw>.received` fact waits for a text that may arrive
  early or never. Declare the event `persist:"run"` and give the gate
  `max_age_s` (a text received longer ago does not release the wait)
  plus a step-level `timeout` + `on_timeout` (a text that never
  arrives must not hold the mission forever):
  `{gate: {event: "phone.sms_go.received", max_age_s: 60},
  timeout: 300, on_timeout: "continue"}`. The keyword is configured on
  the phone — never invent one; the interview asks which configured
  keyword the wait uses.
- **`fences`** entries are `{keep: "inside"|"outside", place: "@name"}`
  — `inside` confines the role to the polygon, `outside` keeps it out.
- **Capability ids, templates, event names.** Only what the catalog,
  the template library and the `sys.*` table list. "The drone watches
  the person" maps to the `orbit_target` **template** — not to a
  made-up `follow_the_target` action.

## 5. Vehicle classes

`role.vehicle` is `copter | plane | rover | static` (or `any`).
Consequences the interview respects:

| class | what changes |
|---|---|
| `copter` | hovers and orbits — `orbit`/`orbit_target` work; `pos` nav points need altitude (`pos` = `[lat,lng,alt]`). |
| `plane` | cannot hover — no orbit-as-follow, no `hold` end over a point; patterns need room (radius/turn radius questions belong in the interview). |
| `rover` | ground unit — nav has no altitude component; can `patrol`/`perceive` but not `orbit_target` follow. |
| `static` | no flight lane — sensor missions only (`perceive`, `sdr`, `emit`), never `nav`/`gen`/`launch`. |

## 6. Observe/follow semantics — pick one, they conflict

"Keep watching the detected person" has three mechanisms:

- **`orbit_target` template (in-plan)** — the operation itself
  generates an orbit around each new `sys.target_new` (filtered by
  `when`, deduped by `once_per:"target"`). Used when the operation
  owns the behaviour end-to-end; a keep-inside fence on the patrol
  area ends it at the boundary. This is the home_guard choice.
- **`visual_tracker.*` capability** — an onboard tracker module
  (`visual_tracker.start/track/stop`) follows what the *camera*
  sees. Used when a tracking module is fitted and the behaviour
  should survive without a fresh detection stream.
- **DE-Pilot** — a unit may already be under DE-Pilot control
  (reported in unit status). A plan never depends on DE-Pilot
  state: it *blocks* plan resume/upload while it owns the vehicle.
  If the story implies "the pilot is already following", that is
  raised with the user — the plan can't co-drive that unit.

## 7. After generation — what the operator does next

These steps happen in the WebClient, by the operator, and are worth
stating to the user with the output:

1. **Import** — planning page → AI import dialog: paste the operation
   JSON (+ optional site file). Validator errors are listed with
   paths; fix and regenerate if any.
2. **Bind places** — the places panel / site import supplies geometry
   for every `@name` (or draws each placeholder on the map).
   `placeholder:true` declarations block deploy until bound.
3. **Verify** — the plan runs the verifier (static + dynamic checks,
   capability binding, safety rules). Errors block; warnings need
   acknowledgement.
4. **SITL** — run the operation against a simulated fleet first when
   one is available.
5. **Operator approval & deploy** — deploy stays blocked until every
   placeholder is bound, every `assumptions[]` entry is acknowledged,
   and run-time approvals (`approval:"operator"`, launch approvals)
   are understood. Deploy is the operator's decision.

---

## Appendix — home_guard worked mapping

The reference story — *"on my own property, a rover (camera + DE-AI)
patrols the yard; when it detects a person it alerts the GCS and asks
to launch a drone (camera + speaker + GPIO light) that watches the
person from above while they are inside the yard, flashes its light
and announces 'GET OUT OF AREA'; every launch needs my approval"* —
decomposed. Three sources of truth, never conflated: **capability
ids** (the catalog / unit adverts — the `do` surface), **library
templates** (parametric missions), **events** (declared/module/sys
names — the trigger surface).

| story phrase | construct | name | source |
|---|---|---|---|
| rover patrols the yard | role + patrol mission | `vehicle:"rover"`, `requires:["camera","perceive"]` | schema + namespace |
| rover's DE-AI detects | sensor mission `do` config | `perceive.configure` / `perceive.restore` | capability ids |
| "detects a person" | detection fact → world model | `detect.detected` (`target:"person"`) | capability event id; feeds `sys.target_new` |
| alerts the GCS | `emit` step | declared event e.g. `alert.intruder` | declared event name (op's `events`) |
| drone waits on ground | role | `vehicle:"copter"`, `start:"ground"`, `auto_launch:true` + `launch` envelope | schema (interview: approval) |
| drone watches the person inside the yard | triggered template mission + keep-inside fence | `orbit_target` (trigger `sys.target_new`, `once_per:"target"`), fence on `@yard` | library template id |
| flashes a light | `do` step | `gpio.write {pin:"<configured pin name>"}` | capability id — pin name from interview |
| announces "GET OUT OF AREA" | `do` step | `sound.say {text:"GET OUT OF AREA"}` | capability id |
| operator approves the launch | template/launch approval | `approval:"operator"` + launch approval path | schema policy field |
| named places | `places` + `"@name"` | e.g. `home_pad` (point), `yard` (polygon), `yard_gate` (point) | schema (geometry bound from `de.site/1`) |

Every id above exists in the capability registry, in the template
library, or is a reserved/declared event name per the schema.
