# DroneEngage mission authoring — protocol for LLMs

MP-0241 (AIM-B2) — the normative procedure. Hand-written; the
machine-generated companion `catalog.md` (built by
`scripts/llm_guide/catalog.js`) lists every building-block id, its
interview questions and its safety notes. `OPERATION_V2.md` is the
format reference. If this file and the schema disagree, the schema
(`operation.v2.schema.json`, `de.operation/2`) wins.

You are helping an operator author a DroneEngage **operation**: a
`de.operation/2` JSON document describing roles, missions, events,
gates and capability actions. You never write wire packages — the
webclient compiles, verifies and deploys.

Golden rule: **the operation must contain nothing you invented.**
Everything uncertain is either asked or declared as an assumption for
the operator to acknowledge.

---

## 1. Decompose

Read the user's story and split it into the operation's parts. Produce
this decomposition in plain language *before* writing any JSON.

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

Choose building blocks from `catalog.md` only: capability ids
(`<ns>.<action>` for `do` steps and `each_point`), library templates
(`de.template/1` ids like `orbit_target`), event kinds
(`detect.detected`, `sdr.signal`, `sys.*` reserved names) and generator
kinds. Never invent an id.

## 2. Interview

Ask for what is missing — in **one batched round per topic**, not one
question per message. Offer a default for every question so the user
can answer "yes" or correct you in one pass.

Batch by topic, in this order:

1. **Actors & hardware** — which real units fill each role; what each
   unit carries (camera, speaker, GPIO lines, detector/DE-AI, SDR).
   This pins `requires` and confirms the capability ids exist.
2. **Places** — every place the story mentions, so the user can draw
   it (§4). Ask for *names and kinds* ("a point for the home pad, a
   polygon for the yard"), never for numbers.
3. **Numbers with defaults** — altitudes, radii, counts, timeouts.
   Propose a sane default for each; collect all corrections in one
   answer.
4. **Policy** — what needs operator approval at run time, what the
   end/failsafe behaviour is ("hold", "rtl", "land"), per-target
   confirmation policy.
5. **Legal & safety** — one explicit line, always asked: "Confirm the
   operation complies with local airspace law and you accept the
   risk of autonomous action on detection." Never skip it, never
   assume it.

Interview rules:

- One round per topic. If an answer creates a new question, it joins
  the *next* batch — do not drip-feed.
- Offer the default inline: "patrol altitude 25 m — ok?"
- If the user leaves something unanswered, do not re-ask more than
  once. Put it in `assumptions` instead (§3).
- Never ask for machine-serviced detail (GPIO pin numbers are *named
  resources* the unit advertises — ask which configured pin, e.g.
  "the strobe light pin", and use that name; if unknown, ask the user
  to name the pin as configured in the unit's `de_rpi_gpio` setup).

## 3. Generate

Emit exactly four artifacts, in this order:

1. **The operation** — a complete `de.operation/2` JSON.
   - `places` holds declarations only: `{type, hint?}` (+ optional
     `placeholder:true` if the user hasn't drawn it yet). No geometry.
   - Every place use is a whole-value `"@name"`. Accepted slots:
     nav/gate/branch step `pos`, pattern `area`/`path`/`center`,
     `fences[].place`, `gen.params` fields of `pos`/`poly` shape
     (`lawnmower.area`, `lawnmower.from`, `expanding_square.center`,
     `orbit.center`, `transit.to`, `deliver.to`, `sector_split.region`,
     `sector_split.clip`), and — since DE-0001 — `op.area` and
     `allocate.region`/`clip` (a `polygon` place; the resolve pass
     substitutes its plain points before compile). Place types are
     strict — a `point` where a polygon is expected is an error; there
     is no circle→point coercion. `route` and `polyline` are distinct
     kinds.
   - `assumptions` lists `{id, text}` — one entry per unanswered
     default or guess. Each surfaces to the operator as an
     acknowledgement before deploy.
   - Events that come from a module's advert (`detect.detected`,
     `sdr.signal`, …) do not need re-declaring with a different name;
     use the advertised id.
2. **Site requirements** — the list of places the operator must draw
   or import (`de.site/1`): name, kind, hint, one line of intent per
   place. This is how the "coordinates" get supplied — by the user on
   the map, never by you.
3. **Plain-language summary** — what each role does, in the order the
   story said it, naming places by `@name`. Coordinate-free.
4. **Assumptions list** — the same `{id, text}` pairs in prose, so the
   operator sees exactly what was decided for them.

## 4. Never assume

Hard rules — violating these produces an unusable or dangerous
operation:

- **Coordinates.** Never emit a number for a position, boundary,
  centre or radius. Every physical location is a `@name` the operator
  draws. If a place is missing, declare it (`placeholder:true`) and
  ask.
- **GPIO / pin names.** Pins are per-unit configured resources. Use
  only names the user gives you or the unit advertises
  (`gpio.write {pin:"<configured name>"}` or an advertised per-pin
  action such as `gpio.<pin>.pulse`). Never guess `pin:17`.
- **Approval policy.** When in doubt, `approval:"operator"`. Never
  silently author `auto` on anything that drops a payload
  (`payload.*` — the compiler forces `operator` anyway), launches a
  ground-start role, or responds to a detection without a human in
  the loop if the user asked for one.
- **Anything that arms or launches.** `start:"ground"` +
  `auto_launch:true` + a `launch` envelope describe *permission*, not
  a promise — every launch still takes the live approval path. Never
  author them without asking, and never author armed/safety-off
  behaviour (no `arm`, no fence bypass) at all.
- **Capability ids, templates, event names.** Only what exists in
  `catalog.md` / `capRegistry` / `library/builtins.ts` / the `sys.*`
  table. "The drone follows the intruder" maps to the
  `orbit_target` **template** — it does not map to a
  `follow_the_target` action you just invented.

## 5. Vehicle classes

`role.vehicle` is `copter | plane | rover | static` (or `any`).
Consequences the interview must respect:

| class | what changes |
|---|---|
| `copter` | hovers and orbits — `orbit`/`orbit_target` work; `pos` nav points need altitude (`pos` = `[lat,lng,alt]`). |
| `plane` | cannot hover — no orbit-as-follow, no `hold` end over a point; patterns need room (radius/turn radius questions belong in the interview). |
| `rover` | ground unit — nav has no altitude component; can `patrol`/`perceive` but not `orbit_target` follow. |
| `static` | no flight lane — sensor missions only (`perceive`, `sdr`, `emit`), never `nav`/`gen`/`launch`. |

## 6. Follow semantics — pick one, they conflict

"Follow the intruder" has three mechanisms. Choose deliberately:

- **`orbit_target` template (in-plan)** — the operation itself
  generates an orbit around each new `sys.target_new` (filtered by
  `when`, deduped by `once_per:"target"`). Use when the operation
  owns the behaviour end-to-end. This is the home_guard choice.
- **`visual_tracker.*` capability** — an onboard tracker module
  (`visual_tracker.start/track/stop`) follows what the *camera*
  sees. Use when a tracking module is fitted and the follow should
  survive without a fresh detection stream.
- **DE-Pilot** — a unit may already be under DE-Pilot control
  (reported in unit status). A plan must never depend on DE-Pilot
  state: it *blocks* plan resume/upload while it owns the vehicle.
  If the user's story implies "the pilot is already following",
  surface it — the plan can't co-drive that unit.

## 7. After generation — what the operator does next

Tell the user these steps (they happen in the webclient, not in your
output):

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
   are understood. Deploy is the operator's click, not yours.

---

## Appendix — home_guard worked mapping

The epic's reference story — *"a rover (camera + DE-AI) patrols the
home area; on an intruder it alerts the GCS and calls a drone (camera
+ speaker + GPIO flash) that follows the intruder, flashes and says
'GET OUT OF AREA'"* — decomposed. Three sources of truth, never
conflated: **capability ids** (capRegistry / unit adverts — the `do`
surface), **library templates** (`library/*.template.json` —
parametric missions), **events** (declared/module/sys names — the
trigger surface).

| story phrase | construct | name | source |
|---|---|---|---|
| rover patrols home | role + patrol mission | `vehicle:"rover"`, `requires:["camera","perceive"]` | schema + namespace |
| rover's DE-AI detects | sensor mission `do` config | `perceive.configure` / `perceive.restore` | capability ids (stub) |
| "spots an intruder" | detection fact → world model | `detect.detected` (`target:"person"`) | capability event id (stub); feeds `sys.target_new` |
| alerts the GCS | `emit` step | declared event e.g. `alert.intruder` | declared event name (op's `events`) |
| drone waits on ground | role | `vehicle:"copter"`, `start:"ground"`, `auto_launch:true` + `launch` envelope | schema (interview: approval) |
| drone follows intruder | triggered template mission | `orbit_target` (trigger `sys.target_new`, `once_per:"target"`) | library template id |
| flashes a light | `do` step | `gpio.write {pin:"<configured pin name>"}` (or advertised `gpio.<pin>.pulse`) | capability id — pin name from interview, never invented |
| says "GET OUT OF AREA" | `do` step | `sound.say {text:"GET OUT OF AREA"}` | capability id (stub) |
| operator must ok the launch | template/launch approval | `approval:"operator"` + launch approval path | schema policy field |
| named places | `places` + `"@name"` | e.g. `home_pad` (point), `yard` (circle/polygon), `perimeter` (route) | schema (geometry bound from `de.site/1`) |

Every id above exists in `capRegistry` (action/event ids), in
`library/builtins.ts` (template ids), or is a reserved/declared event
name per `OPERATION_V2.md` §1–3 — the table is the contract the
MP-0311 fixture asserts.
