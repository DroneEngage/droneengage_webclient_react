# parcel_run — worked interview transcript

The full example: story → interview → generated artifacts → verifier
result. The interview follows `../../PROTOCOL_FOR_LLMS.md` §2 — one
batched round per topic, a default offered for every question, the
legal/safety line always asked.

## Story (user input)

See `story.md`: a courier drone waits at the depot; on a manually
approved run it flies to the customer's drop point, holds for the
recipient's "ready" (returns with the package on timeout), releases the
payload under operator approval, then either picks up the next parcel
or parks on standby; recall/abort are operator-fired.

## Interview

### Round 1 — actors & hardware

**LLM:** I read one actor: the courier drone. Confirm the hardware so
I pick real capability ids:

1. The drone carries a camera (so you can watch the drop) and a
   release mechanism — `requires: ["camera", "payload"]`, the drop
   itself is the `payload.release` action. Correct?
2. One courier — `count: 1`?
3. The recipient's "ready" tap and your "next parcel" queue are
   events **you** fire from the GCS (`deliver.window`, `deliver.next`)
   — no module produces them. Correct?

**User:** 1) yes, camera plus a servo latch on `payload.release`.
2) one drone. 3) yes, both are app/GCS actions.

### Round 2 — places

**LLM:** Draw these on the map — I reference them by name only:

| name | kind | hint | why |
|---|---|---|---|
| `depot` | point | home | launch, reload and recall landing point |
| `drop_zone` | point | pad | the customer's drop point |
| `service_area` | polygon | patrol | the whole delivery boundary — op area + geofence |

**User:** drew all three (see `site.json`).

### Round 3 — numbers (defaults offered)

**LLM:** Proposed defaults — correct any in one pass:

- cruise altitude 40 m; release loiter 6 m for 20 s
- the customer window: wait 300 s at the gate, then `on_timeout: rtl`
  (come home with the package)
- the "next parcel" window: wait 120 s, else park on `standby`
- the world model is left at defaults — no detection targets in this
  operation

**User:** all defaults fine.

### Round 4 — policy

**LLM:**

- `approval` is a template-mission field — a steps mission can't carry
  it, so the run's approval IS the `manual` trigger: you fire
  `deliver` yourself. The drop still gets a per-action
  `approval: "operator"` on `payload.release` (physical actions are
  gated individually — the vehicle holds on its loiter until you
  confirm). ok?
- failsafes: `comm_lost: rtl`, `battery_low: land`, `geofence: rtl`,
  `peer_lost: continue`; a hard keep-inside fence on `@service_area`.
  ok?
- the operation ends on `deliver.abort` — an event you fire from the
  GCS (courier RTLs). ok?

**User:** yes to all.

### Round 5 — legal & safety (always asked)

**LLM:** Confirm the operation complies with local airspace law and
delivery/drop rules, and you accept the risk of autonomous action.

**User:** confirmed.

## Generated artifacts (LLM output)

1. **The operation** — `operation.json` (reproduced below). `places`
   are declarations only (`{type, hint}` — no geometry); every use is
   a whole-value `"@name"`: `op.area`, nav `pos`, `fence.place`.
   `assumptions[]` lists the defaults the user did not re-decide.
2. **Site requirements** — the three rows in Round 2 above; the
   operator's drawing is `site.json` (`de.site/1`).
3. **Plain-language summary** — `summary.md`.
4. **Assumptions list** — `assumptions[]` (a1 cruise/drop altitudes,
   a2 the configured release mechanism, a3 the standby loiter).

### operation.json

```json
{
  "fileType": "de_operation",
  "schema": "de.operation/2",
  "op": "parcel_run",
  "comment": "a courier drone flies a package to the customer's drop point, holds at a gate until the recipient's 'ready' event arrives — on timeout it returns with the package — then descends, releases the payload, climbs and either picks up the next parcel or parks on standby; deliver.abort ends the run",
  "params": {
    "window_s": 300,
    "next_window_s": 120,
    "cruise_alt": 40
  },
  "area": "@service_area",
  "events": {
    "deliver.window": {},
    "deliver.next": {},
    "deliver.delivered": {
      "payload": {
        "seq": "number"
      }
    },
    "deliver.abort": {}
  },
  "roles": {
    "courier": {
      "count": 1,
      "vehicle": "copter",
      "requires": ["camera", "payload"],
      "start": "ground"
    }
  },
  "missions": {
    "courier": {
      "deliver": {
        "trigger": "manual",
        "steps": [
          {
            "id": "lift",
            "nav": "takeoff",
            "pos": "@depot",
            "alt": 40
          },
          {
            "id": "transit",
            "nav": "wp",
            "pos": "@drop_zone",
            "alt": 40
          },
          {
            "id": "window",
            "gate": {
              "event": "deliver.window"
            },
            "timeout": 300,
            "on_timeout": "rtl"
          },
          {
            "id": "drop",
            "nav": "loiter",
            "pos": "@drop_zone",
            "alt": 6,
            "time": 20,
            "actions": [
              {
                "on": "reached",
                "do": "payload.release",
                "approval": "operator"
              }
            ]
          },
          {
            "id": "tell",
            "emit": "deliver.delivered"
          },
          {
            "id": "climb",
            "nav": "wp",
            "pos": "@drop_zone",
            "alt": 40
          },
          {
            "id": "next",
            "branch": {
              "if_event": "deliver.next",
              "then": "pickup",
              "else": "standby"
            },
            "timeout": 120,
            "on_timeout": "else"
          }
        ],
        "end": "hold"
      },
      "pickup": {
        "trigger": {
          "event": "deliver.next"
        },
        "priority": 10,
        "steps": [
          {
            "id": "back",
            "nav": "wp",
            "pos": "@depot",
            "alt": 40
          },
          {
            "id": "down",
            "nav": "land",
            "pos": "@depot"
          }
        ],
        "end": "hold"
      },
      "recall": {
        "trigger": "manual",
        "steps": [
          {
            "id": "back",
            "nav": "wp",
            "pos": "@depot",
            "alt": 40
          },
          {
            "id": "down",
            "nav": "land",
            "pos": "@depot"
          }
        ],
        "end": "hold"
      }
    }
  },
  "end": {
    "on": "deliver.abort",
    "then": {
      "courier": "rtl"
    }
  },
  "fences": [
    {
      "id": "service_bounds",
      "place": "@service_area",
      "keep": "inside",
      "hard": true,
      "roles": ["courier"]
    }
  ],
  "places": {
    "depot": {
      "type": "point",
      "hint": "home"
    },
    "drop_zone": {
      "type": "point",
      "hint": "pad"
    },
    "service_area": {
      "type": "polygon",
      "hint": "patrol"
    }
  },
  "assumptions": [
    {
      "id": "a1",
      "text": "a 40 m cruise and 6 m release altitude are safe for this drop zone — obstacles and approach were not surveyed"
    },
    {
      "id": "a2",
      "text": "payload.release fires the unit's configured release mechanism — the servo/latch binding is unit configuration, not authored here"
    },
    {
      "id": "a3",
      "text": "loitering over the drop zone on standby is acceptable to the customer while the next parcel is queued"
    }
  ],
  "handlers": {
    "comm_lost": "rtl",
    "battery_low": "land",
    "geofence": "rtl",
    "peer_lost": "continue"
  }
}
```


## What the operator does next

Import `operation.json` (+ `site.json`) in the planning page → the
site binds every `@name` → Verify → SITL → approve and deploy.

## Verifier result (on the bound operation — `verify_report.json`)

- **0 errors**, 7 warnings, 18 info
- warnings: `ASM-001` ×3 — the AI assumptions, ack-gated for the
  operator in the deploy wizard; `LIV-002` ×3 — `deliver.window`,
  `deliver.next` (branch + `pickup` trigger) are produced only by a
  manual GCS fire, which is exactly the design (the customer's tap and
  the dispatcher's queue are human actions — acknowledge);
  `LIV-006` on `end.on` — `deliver.abort` is manual-only, intended.
- info highlights: `CAP-001` capability check ran against the stub
  (no unit bound); `LIV-004` `deliver`/`recall` are manual-only;
  `LIV-007` `deliver.delivered` fills the GCS event log;
  `VER-010` census: 1 role, 3 missions.

Validated, resolved, compiled (`courier` → `de.package/2.2`, 20
fc_items — the gate compiles to a 300 s LOITER_TIME hold with an RTL
contingency and a `release` anchor on the drop loiter; the branch's
`else: "standby"` resolves to the deliver mission's own `end.hold`)
and verified by `../../test/scenario.test.ts` — the test is the
contract for this fixture, so the example cannot silently drift from
the code it teaches.
