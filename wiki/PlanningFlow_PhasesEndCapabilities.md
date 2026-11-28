# Planning Flow — Phases, End Rule, and Required Capabilities

The Flow tab edits the fleet-level structure of a `de.operation/2` plan.
Three controls are often confused because they all sit near the role lanes:

- **Phases** describe operation progress.
- **End rule** describes how the whole operation terminates.
- **Required capabilities** describe what a bound unit must advertise.

They solve different problems. A phase is not a mission batch. The end rule is not a mission-end action. A required capability is not an action name.

![Annotated Flow tab operation panel](images/planning_flow_operation_annotated.png)

1. **Phases** — operation stages and their optional `enter_on` events.
2. **End rule** — the fleet-wide end event and per-role final action.
3. **Role requirements** — the vehicle class and the required capability namespaces.

![Phases, end rule, and required capabilities concept diagram](images/planning_flow_phase_end.svg)

---

## Phases

A **phase** is a named stage of the operation, for example:

```text
search → localize → deliver → recover
```

A phase has:

| Field | Meaning |
|---|---|
| `id` | phase name |
| `missions` | mission ids shown inside this phase in the Flow rows |
| `enter_on` | optional declared, reserved, or `v1.<int>` event that makes this phase current |

Example:

```jsonc
"phases": [
  { "id": "search", "missions": ["wide_search"] },
  { "id": "localize", "enter_on": "target.vehicle", "missions": ["inspect_target"] },
  { "id": "recover", "enter_on": "payload.dropped", "missions": [] }
]
```

### Runtime behaviour

- At run start, the first phase without `enter_on` becomes current. If no such phase exists, the run starts with no current phase.
- When an `enter_on` event is first seen, its phase becomes current.
- A phase enters only once in a run.
- The supervisor emits `sys.phase_entered` with payload `{id}`.
- Every vehicle tracks the phase from the same event stream.
- The roster carries the current phase id. A long disagreement with the peer majority is a diagnostic, not a flight-control action.
- The GCS can use the phase as a fleet progress indicator.

The phase array is display order, not a strict state machine. An event can enter an earlier phase. The supervisor accepts it and journals a backwards-transition warning.

### Important: a phase does not batch-start missions

The mission list inside a phase is primarily a planner grouping. The compiled fleet package carries only the phase `id` and `enter_on`; it does **not** carry the phase's mission membership list.

Therefore:

```text
phase becomes current ≠ every mission in that phase starts
```

Each mission still needs its own trigger. A mission can trigger on `sys.phase_entered` when the design needs phase-driven activation. Since that event fires for every entered phase, use a `when` filter when the mission belongs to one phase only:

```jsonc
"trigger": {
  "event": "sys.phase_entered",
  "when": "${event.p.id == 'localize'}"
}
```

### Editing phases in the Flow tab

1. Open the **Operation** panel.
2. Use **add phase** to create the phase.
3. Use the phase's `enter_on` selector to choose the entering event.
4. Drag a mission block onto a phase row to set its membership.
5. Drag it to `(unphased)` to remove the membership.

---

## End rule

The **end rule** is the fleet-wide termination condition of the operation.

```jsonc
"end": {
  "on": ["payload.dropped", "operator.abort"],
  "then": {
    "scout": "rtl",
    "strike": "land",
    "spotter_phone": "hold"
  }
}
```

### Meaning of the fields

| Field | Meaning |
|---|---|
| `on` | one declared, reserved, or `v1.<int>` event name, or a list of them |
| `then` | final action for each role |

The first seen event in `on` ends the operation. The supervisor then:

1. emits `sys.op_end`,
2. stops new mission activations,
3. clears preemption state,
4. applies the role's `then` action,
5. completes a static package after sensor cleanup, or a flight/hybrid package on disarm.

The end event does not mean an instant disarm. `rtl`, `land`, and `hold` control what the vehicle does after the operation end.

### Role actions

| Action | Meaning |
|---|---|
| `rtl` | return to launch / home |
| `land` | land at the current position or the active landing logic |
| `hold` | do not command a flight-controller transition |

A static or sensor-only role must use `hold`; it has no flight lane that can execute `rtl` or `land`.

If a role has no explicit entry and no wildcard `"*"` entry, it falls back to `rtl` (`hold` for a sensor-only role). The validator warns because an implicit fallback is easy to miss. The schema supports `"*"`, but the Flow panel currently renders one selector per declared role.

### Editing the end rule in the Flow tab

1. Open the **Operation** panel.
2. Select **+ End rule**.
3. Enter one or more events in `on`.
4. Select `rtl`, `land`, or `hold` for each role.

`end.on` accepts several events. The current editor represents them as one comma-separated text input. A multi-event autocomplete control does not exist yet.

---

## Required capabilities

`requires` is a deploy-time binding constraint. It lists the minimum capability namespaces that the selected unit must advertise. The unit may advertise more.

![Role class and required capabilities](images/planning_flow_role_requires.png)

The capture shows the control shape. It is not a complete phone-role configuration: for a phone role, change `(any class)` to `static` and keep `req phone`.

Example:

```jsonc
"roles": {
  "spotter_phone": {
    "count": 1,
    "vehicle": "static",
    "requires": ["phone"]
  }
}
```

This means:

- `vehicle: "static"` — the unit has no flight lane.
- `requires: ["phone"]` — the bound unit must advertise the `phone` namespace.
- `count: 1` — one unit must bind to this role.

### Vehicle class and capability are separate

`vehicle` describes the motion model.

`requires` describes services the unit provides.

Examples:

| Role shape | Meaning |
|---|---|
| `vehicle: "copter", requires: ["camera"]` | a flying copter with a camera capability |
| `vehicle: "static", requires: ["phone"]` | a non-flying phone/mobile unit |
| `vehicle: "static", requires: ["sdr"]` | a fixed SDR sensor unit |
| `vehicle: "rover"` with no `requires` | a rover with no extra capability constraint |

A `static` class does not imply `phone`. The `requires` entry is what makes the phone contract explicit.

### Namespaces, not actions or events

`requires` contains **capability namespaces**, not action names and not event names.

Correct:

```jsonc
"requires": ["phone", "camera"]
```

Incorrect:

```jsonc
"requires": ["phone.torch"]
```

Incorrect:

```jsonc
"requires": ["phone.sms_go.received"]
```

Use the namespace only. Actions such as `phone.torch` and events such as `phone.sms_go.received` live inside that namespace.

Common static-catalog namespaces include `camera`, `visual_tracker`, `sdr`, `perceive`, `gpio`, `payload`, `sound`, `precision_landing`, and `phone`. The legacy bridge also exposes `telemetry`, `comm`, `swarm`, and `p2p`. This list is a fallback catalog, not a protocol-wide closed enum.

The validator checks each entry against the active capability registry. When a unit registry is available, the check uses the unit's real advertised namespaces. Otherwise it uses the planner's static capability stub.

### Sensor missions can add requirements

The compiler can add capability namespaces claimed by sensor missions to the package requirements. This keeps the binding contract complete even when the namespace came from mission use rather than a manually written role entry.

---

## Why Required capabilities is not a dropdown

The current control is a comma-separated text prompt. This is a UI implementation limitation, not a protocol requirement.

A simple dropdown is the wrong shape for two reasons:

1. `requires` is a list. A normal dropdown selects one value.
2. Capability namespaces come from module adverts. New modules can add namespaces, and the exact set depends on the deployment.

A better editor shape is a **multi-select autocomplete** control. It can merge:

- namespaces from the static capability catalog,
- namespaces advertised by connected units,
- already used namespaces in the operation.

Free text can still exist as an advanced path, but validation must reject an unknown namespace before deploy.

### Current control shapes

| Field | Data shape | Current editor control | Better control |
|---|---|---|---|
| phase `enter_on` | one event | single-value selector | autocomplete selector |
| `end.on` | one or more events | comma-separated text input | multi-select autocomplete |
| role `requires` | list of namespaces | comma-separated prompt | multi-select autocomplete |

---

## Common mistakes

### 1. Expecting a phase to start its missions

A phase does not batch-start its listed missions. It marks progress and emits `sys.phase_entered`. Each mission still needs its own trigger.

### 2. Putting an action in `requires`

Use `phone`, not `phone.torch`. The action belongs inside the namespace.

### 3. Putting an event in `requires`

Use `phone`, not `phone.sms_go.received`. The event belongs inside the namespace.

### 4. Using `rtl` or `land` for a static role

A static role has no flight controller lane. Use `hold`.

### 5. Leaving roles out of `end.then`

The fallback is implicit: `rtl`, or `hold` for a sensor-only role. Add every role explicitly when the fallback is not intended.

---

## See also

- [`src/js/core/mission/OPERATION_V2.md`](../src/js/core/mission/OPERATION_V2.md) — operation schema reference
- [`src/js/core/mission/validate.ts`](../src/js/core/mission/validate.ts) — validation rules for phases, end rules, and `requires`
- [`src/js/core/mission/compile.ts`](../src/js/core/mission/compile.ts) — package generation and fleet metadata
- [`src/js/core/mission/capRegistry.ts`](../src/js/core/mission/capRegistry.ts) — static and unit-advertised capability registries
- [`src/components/planning/workspace/jsc_flow_view.jsx`](../src/components/planning/workspace/jsc_flow_view.jsx) — Flow tab implementation
