# home_guard — worked interview transcript

The full example: story → interview → generated artifacts → verifier
result. The interview follows the authoring procedure §2 (`../../PROTOCOL_FOR_LLMS.md`) — one
batched round per topic, a default offered for every question, the
legal/safety line always asked.

## Story (user input)

See `story.md`: on the user's own property a rover (camera + DE-AI)
patrols the yard; on a person detection it alerts the GCS and asks to
launch a drone (camera + speaker + GPIO light) that watches the person
from above while they are inside the yard, flashes and announces
"GET OUT OF AREA"; the operator approves every launch.

## Interview

### Round 1 — actors & hardware

**LLM:** I read two actors: a patrol rover and a deterrent drone.
Confirm the hardware so I pick real capability ids:

1. The rover carries a camera + the DE-AI perceiver — `requires:
   ["camera", "perceive"]` and detections arrive as the advertised
   `detect.detected` event. Correct?
2. The drone carries a camera, a speaker (`sound.say`) and a GPIO
   flash — what is the **configured pin name** in the unit's
   de_rpi_gpio setup? I never invent pin numbers; I need the name as
   configured (e.g. "strobe_light").
3. Both units exist once each — `count: 1` for both roles?

**User:** 1) yes, DE-AI on the rover. 2) the pin is configured as
`strobe_light`. 3) yes, one of each.

### Round 2 — places

**LLM:** Draw these on the map — I reference them by name only:

| name | kind | hint | why |
|---|---|---|---|
| `home_pad` | point | pad | the drone's launch/landing pad |
| `yard_gate` | point | staging | where the rover enters the patrol |
| `patrol_route` | route | patrol | the lap the rover drives |
| `yard` | polygon | patrol | the whole guarded area — op boundary, drone fence and launch envelope |

**User:** drew all four (see `site.json`).

### Round 3 — numbers (defaults offered)

**LLM:** Proposed defaults — correct any in one pass:

- person detection: `min_conf 0.6`, classes `["person"]`
- orbit over the intruder: radius 60 m, 6 turns, altitude 40 m
- warning cadence: flash + "GET OUT OF AREA" every ~20 s while the
  target is tracked
- rover patrol speed 2 m/s
- launch envelope: inside the yard, ≤ 60 m altitude, ≤ 500 m from
  home, ≤ 15 min flight, ≥ 60 % battery, 1 launch per grant
- world model: two detections within 15 m count as the same intruder

**User:** all defaults fine.

### Round 4 — policy

**LLM:**

- every drone activation AND the ground launch need your explicit
  approval — `approval: "operator"` on `follow_intruder`, envelope via
  `launch.missions`; never `auto`. ok?
- failsafes: `comm_lost: rtl`, `battery_low: land`, `geofence: rtl`,
  `peer_lost: continue`; a hard keep-inside fence on `@yard` bounds
  the drone. ok?
- the operation ends on `alert.all_clear` — an event you fire from
  the GCS (drone RTLs, rover holds). ok?

**User:** yes to all.

### Round 5 — legal & safety (always asked)

**LLM:** Confirm the operation complies with local airspace law and
you accept the risk of autonomous action on detection.

**User:** confirmed.

## Generated artifacts (LLM output)

1. **The operation** — `operation.json` (reproduced below). `places`
   are declarations only (`{type, hint}` — no geometry); every use is
   a whole-value `"@name"`: `op.area`, nav `pos`, pattern `path`,
   `fence.place`. `assumptions[]` lists the defaults the user did not
   re-decide.
2. **Site requirements** — the four rows in Round 2 above; the
   operator's drawing is `site.json` (`de.site/1`).
3. **Plain-language summary** — `summary.md`.
4. **Assumptions list** — `assumptions[]` (a1 orbit size/altitude,
   a2 yard-bounds follow limit, a3 configured strobe pin).

### operation.json

```json
{
  "fileType": "de_operation",
  "schema": "de.operation/2",
  "op": "home_guard",
  "comment": "a rover patrols the yard and detects intruders; on a person detection the guard drone launches, orbits the intruder, flashes a strobe and warns 'GET OUT OF AREA' — the launch and every activation need operator approval",
  "params": {
    "launch_min_bat": 60,
    "approval_timeout_s": 90,
    "speed": 6
  },
  "area": "@yard",
  "world_model": {
    "merge_min_m": 15
  },
  "events": {
    "detect.detected": {
      "target": "person",
      "payload": {
        "tid": "string",
        "pos": "geo",
        "unc_m": "number",
        "conf": "number"
      }
    },
    "alert.intruder": {
      "payload": {
        "tid": "string",
        "pos": "geo",
        "conf": "number"
      }
    },
    "alert.all_clear": {},
    "guard.on_patrol": {}
  },
  "roles": {
    "rover_scout": {
      "count": 1,
      "vehicle": "rover",
      "requires": ["camera", "perceive"]
    },
    "drone_guard": {
      "count": 1,
      "vehicle": "copter",
      "requires": ["camera", "gpio", "sound"],
      "start": "ground",
      "auto_launch": true,
      "launch": {
        "sources": ["gcs"],
        "missions": ["follow_intruder"],
        "area": "op.area",
        "max_alt_m": 60,
        "max_range_m": 500,
        "max_flight_s": 900,
        "min_bat": 60,
        "max_launches": 1
      }
    }
  },
  "missions": {
    "rover_scout": {
      "patrol": {
        "trigger": "op.start",
        "steps": [
          {
            "id": "enter",
            "nav": "wp",
            "pos": "@yard_gate"
          },
          {
            "id": "go",
            "emit": "guard.on_patrol"
          },
          {
            "id": "lap",
            "pattern": "corridor",
            "path": "@patrol_route",
            "width": 6,
            "spacing": 8,
            "alt": 2,
            "speed": 2
          }
        ],
        "end": "hold"
      },
      "watch": {
        "trigger": "guard.on_patrol",
        "steps": [
          {
            "id": "det",
            "perceive": {
              "classes": ["person"],
              "min_conf": 0.6
            }
          },
          {
            "id": "spot",
            "gate": {
              "event": "detect.detected"
            },
            "timeout": 3600,
            "on_timeout": "end"
          },
          {
            "id": "tell",
            "emit": "alert.intruder",
            "payload_from": "spot"
          }
        ],
        "end": "repeat",
        "repeat_min_s": 5
      }
    },
    "drone_guard": {
      "follow_intruder": {
        "trigger": {
          "event": "sys.target_new",
          "when": "${target.cls == 'person'}",
          "once_per": "target"
        },
        "priority": 20,
        "precheck": ["${self.bat >= op.params.launch_min_bat}"],
        "gen": {
          "type": "orbit",
          "params": {
            "center": "${target.pos}",
            "r": 60,
            "turns": 6,
            "alt": 40
          }
        },
        "approval": "operator",
        "end": "hold",
        "end_backstop": {
          "timeout": 90,
          "then": "rtl"
        }
      },
      "warn": {
        "trigger": {
          "event": "sys.target_new",
          "when": "${target.cls == 'person'}",
          "once_per": "target"
        },
        "priority": 10,
        "steps": [
          {
            "id": "flash",
            "do": "gpio.write",
            "with": {
              "pin": "strobe_light",
              "value": 1
            }
          },
          {
            "id": "say",
            "do": "sound.say",
            "with": {
              "text": "GET OUT OF AREA"
            }
          },
          {
            "id": "dwell",
            "gate": {
              "event": "sys.target_update"
            },
            "timeout": 20,
            "on_timeout": "continue"
          }
        ],
        "on_exit": [
          {
            "do": "gpio.write",
            "with": {
              "pin": "strobe_light",
              "value": 0
            }
          }
        ],
        "end": "repeat",
        "repeat_min_s": 20
      },
      "return_home": {
        "trigger": "manual",
        "steps": [
          {
            "id": "land_pad",
            "nav": "land",
            "pos": "@home_pad"
          }
        ],
        "end": "hold"
      }
    }
  },
  "end": {
    "on": "alert.all_clear",
    "then": {
      "drone_guard": "rtl",
      "rover_scout": "hold"
    }
  },
  "fences": [
    {
      "id": "yard_bounds",
      "place": "@yard",
      "keep": "inside",
      "hard": true,
      "roles": ["drone_guard"]
    }
  ],
  "places": {
    "home_pad": {
      "type": "point",
      "hint": "pad"
    },
    "yard_gate": {
      "type": "point",
      "hint": "staging"
    },
    "yard": {
      "type": "polygon",
      "hint": "patrol"
    },
    "patrol_route": {
      "type": "route",
      "hint": "patrol"
    }
  },
  "assumptions": [
    {
      "id": "a1",
      "text": "orbit radius 60 m and altitude 40 m are workable defaults for a home yard"
    },
    {
      "id": "a2",
      "text": "an intruder stays inside the yard boundary while being followed — the keep-inside fence ends the follow at the edge"
    },
    {
      "id": "a3",
      "text": "'strobe_light' is the configured de_rpi_gpio pin name for the warning flash"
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

- **0 errors**, 4 warnings, 18 info
- warnings: `ASM-001` ×3 — the three AI assumptions, each an
  ack-gated warning the operator acknowledges in the deploy wizard;
  `LIV-006` on `end.on` — `alert.all_clear` is produced only by a
  manual GCS fire, which is exactly the intent (acknowledge).
- info highlights: `CAP-001` capability check ran against the stub
  (no unit bound); `LIV-004` `return_home` is manual-only;
  `LIV-007` `alert.intruder` fills the GCS event log (it *is* the
  alert); `VER-010` census: 2 roles, 5 missions — 2 sensor, 1
  template.

Validated, resolved, compiled (`rover_scout` → `de.package/2.5`,
`drone_guard` → `de.package/2.3`) and verified by
`../../test/scenario.test.ts` — the test is the contract for this
fixture, so the example cannot silently drift from the code it
teaches.
