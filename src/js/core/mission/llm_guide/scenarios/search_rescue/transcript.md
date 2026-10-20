# search_rescue — worked interview transcript

The full example: story → interview → generated artifacts → verifier
result. The interview follows `../../PROTOCOL_FOR_LLMS.md` §2 — one
batched round per topic, a default offered for every question, the
legal/safety line always asked.

## Story (user input)

See `story.md`: a fixed-wing plane (camera + DE-AI), already airborne,
sweeps a bushland search area on a lane pattern; on a `person` sighting
it alerts the GCS and snaps a photo; on operator approval the plane
marks the spot from altitude while a quad holds low over the marker for
the ground crew; the operator recalls and stands down manually.

## Interview

### Round 1 — actors & hardware

**LLM:** I read two actors: a search plane and a marker quad. Confirm
the hardware so I pick real capability ids:

1. The plane carries a camera + the DE-AI perceiver — `requires:
   ["camera", "perceive"]`, detections arrive as the advertised
   `detect.detected` event, and `camera.capture` takes the sighting
   photo. Correct?
2. The quad only needs its camera for the visual marker —
   `requires: ["camera"]`. Correct?
3. One of each — `count: 1` for both roles?

**User:** 1) yes, DE-AI on the plane. 2) yes, camera only. 3) one of
each.

### Round 2 — places

**LLM:** Draw these on the map — I reference them by name only:

| name | kind | hint | why |
|---|---|---|---|
| `strip` | point | home | the field the plane launches from and returns to |
| `relay_pad` | point | pad | the quad's launch/landing pad |
| `search_entry` | point | staging | where the plane joins the sweep |
| `search_area` | polygon | search | the area the lane pattern covers |
| `ops_area` | polygon | search | the outer boundary both aircraft must stay inside |

**User:** drew all five (see `site.json`).

### Round 3 — numbers (defaults offered)

**LLM:** Proposed defaults — correct any in one pass:

- person detection: `min_conf 0.65`, classes `["person"]`
- survey: altitude 90 m, speed 18 m/s, lane spacing 80 m
- plane mark orbit: radius 200 m (a plane can't turn tighter), 4 turns,
  still at 90 m
- quad hold-over: radius 40 m, 8 turns, 50 m
- launch envelope: inside `op.area`, ≤ 60 m altitude, ≤ 2.5 km from
  home, ≤ 25 min flight, ≥ 50 % battery, 2 launches per grant
- world model: two detections within 30 m count as the same person
- watch timeout: stand down the perceiver pass after 3600 s without a
  detection

**User:** 18 m/s is right for this airframe; all defaults fine.

### Round 4 — policy

**LLM:**

- every response activation AND the quad launch need your explicit
  approval — `approval: "operator"` on `mark` and `hold_over`, the
  launch envelope via `launch.missions`; never `auto`. ok?
- failsafes: `comm_lost: rtl`, `battery_low: rtl`, `geofence: rtl`,
  `peer_lost: continue`; a hard keep-inside fence on `@ops_area`
  bounds both aircraft. ok?
- the operation ends on `sar.stand_down` — an event you fire from the
  GCS (both RTL). ok?
- recovery is manual: `recover` sends the plane to `@strip` where it
  loiters awaiting your landing call — a fixed-wing has no "land here"
  step; the approach is airframe-configured, never assumed. ok?

**User:** yes to all.

### Round 5 — legal & safety (always asked)

**LLM:** Confirm the operation complies with local airspace law
(including beyond-visual-line-of-sight rules for the sweep) and you
accept the risk of autonomous action on detection.

**User:** confirmed.

## Generated artifacts (LLM output)

1. **The operation** — `operation.json` (reproduced below). `places`
   are declarations only (`{type, hint}` — no geometry); every use is
   a whole-value `"@name"`: `op.area`, nav `pos`, pattern `area`,
   `fence.place`. `assumptions[]` lists the defaults the user did not
   re-decide.
2. **Site requirements** — the five rows in Round 2 above; the
   operator's drawing is `site.json` (`de.site/1`).
3. **Plain-language summary** — `summary.md`.
4. **Assumptions list** — `assumptions[]` (a1 camera footprint,
   a2 plane turn envelope, a3 marker drift during transit).

### operation.json

```json
{
  "fileType": "de_operation",
  "schema": "de.operation/2",
  "op": "search_rescue",
  "comment": "a fixed-wing plane sweeps a bushland search area on a survey lane pattern while its camera AI watches for the missing person; a sighting fires a GCS alert plus a photo, then — with operator approval — the plane marks the spot from altitude while a quad holds over the marker for the ground crew; sar.stand_down ends the operation",
  "params": {
    "launch_min_bat": 50,
    "plane_alt": 90,
    "plane_orbit_r": 200
  },
  "area": "@ops_area",
  "world_model": {
    "merge_min_m": 30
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
    "sar.sighting": {
      "payload": {
        "tid": "string",
        "pos": "geo",
        "conf": "number"
      }
    },
    "sar.searching": {},
    "sar.stand_down": {}
  },
  "roles": {
    "plane_search": {
      "count": 1,
      "vehicle": "plane",
      "requires": ["camera", "perceive"]
    },
    "copter_mark": {
      "count": 1,
      "vehicle": "copter",
      "requires": ["camera"],
      "start": "ground",
      "auto_launch": true,
      "launch": {
        "sources": ["gcs"],
        "missions": ["hold_over"],
        "area": "op.area",
        "max_alt_m": 60,
        "max_range_m": 2500,
        "max_flight_s": 1500,
        "min_bat": 50,
        "max_launches": 2
      }
    }
  },
  "missions": {
    "plane_search": {
      "search": {
        "trigger": "op.start",
        "steps": [
          {
            "id": "enter",
            "nav": "wp",
            "pos": "@search_entry",
            "alt": 90
          },
          {
            "id": "on",
            "emit": "sar.searching"
          },
          {
            "id": "sweep",
            "pattern": "survey",
            "area": "@search_area",
            "spacing": 80,
            "alt": 90,
            "speed": 18
          }
        ],
        "end": "hold"
      },
      "watch": {
        "trigger": "sar.searching",
        "steps": [
          {
            "id": "det",
            "perceive": {
              "classes": ["person"],
              "min_conf": 0.65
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
            "id": "shot",
            "do": "camera.capture"
          },
          {
            "id": "tell",
            "emit": "sar.sighting",
            "payload_from": "spot"
          }
        ],
        "end": "repeat",
        "repeat_min_s": 5
      },
      "mark": {
        "trigger": {
          "event": "sys.target_new",
          "when": "${target.cls == 'person'}",
          "once_per": "target"
        },
        "priority": 20,
        "gen": {
          "type": "orbit",
          "params": {
            "center": "${target.pos}",
            "r": 200,
            "turns": 4,
            "alt": 90
          }
        },
        "approval": "operator",
        "end": "hold",
        "end_backstop": {
          "timeout": 120,
          "then": "rtl"
        }
      },
      "recover": {
        "trigger": "manual",
        "steps": [
          {
            "id": "home_leg",
            "nav": "wp",
            "pos": "@strip",
            "alt": 90
          }
        ],
        "end": "hold"
      }
    },
    "copter_mark": {
      "hold_over": {
        "trigger": {
          "event": "sys.target_new",
          "when": "${target.cls == 'person'}",
          "once_per": "target"
        },
        "priority": 10,
        "gen": {
          "type": "orbit",
          "params": {
            "center": "${target.pos}",
            "r": 40,
            "turns": 8,
            "alt": 50
          }
        },
        "approval": "operator",
        "end": "hold",
        "end_backstop": {
          "timeout": 90,
          "then": "rtl"
        }
      },
      "return_pad": {
        "trigger": "manual",
        "steps": [
          {
            "id": "land_pad",
            "nav": "land",
            "pos": "@relay_pad"
          }
        ],
        "end": "hold"
      }
    }
  },
  "end": {
    "on": "sar.stand_down",
    "then": {
      "plane_search": "rtl",
      "copter_mark": "rtl"
    }
  },
  "fences": [
    {
      "id": "ops_bounds",
      "place": "@ops_area",
      "keep": "inside",
      "hard": true,
      "roles": ["plane_search", "copter_mark"]
    }
  ],
  "places": {
    "strip": {
      "type": "point",
      "hint": "home"
    },
    "relay_pad": {
      "type": "point",
      "hint": "pad"
    },
    "search_entry": {
      "type": "point",
      "hint": "staging"
    },
    "search_area": {
      "type": "polygon",
      "hint": "search"
    },
    "ops_area": {
      "type": "polygon",
      "hint": "search"
    }
  },
  "assumptions": [
    {
      "id": "a1",
      "text": "80 m lane spacing at 90 m gives an adequate camera footprint — the detector's field of view was not specified"
    },
    {
      "id": "a2",
      "text": "a 200 m orbit at 90 m is inside the airframe's turn envelope at 18 m/s survey speed"
    },
    {
      "id": "a3",
      "text": "the sighting marker does not drift while the quad transits — world-model target updates keep both orbits centred"
    }
  ],
  "handlers": {
    "comm_lost": "rtl",
    "battery_low": "rtl",
    "geofence": "rtl",
    "peer_lost": "continue"
  }
}
```


## What the operator does next

Import `operation.json` (+ `site.json`) in the planning page → the
site binds every `@name` → Verify → SITL → approve and deploy.

## Verifier result (on the bound operation — `verify_report.json`)

- **0 errors**, 5 warnings, 19 info
- warnings: `ASM-001` ×3 — the three AI assumptions, each an
  ack-gated warning the operator acknowledges in the deploy wizard;
  `DYN-006` on `hold_over` — the worst instantiated mark-and-hold
  needs ~1666 s against a ~900 s endurance estimate (the dynamic
  check now samples over the bound search-area geometry — the
  operator tightens the hold or acknowledges); `LIV-006` on `end.on`
  — `sar.stand_down` is produced only by a manual GCS fire, which is
  exactly the intent (acknowledge).
- info highlights: `CAP-001` capability check ran against the stub
  (no unit bound); `LIV-004` `recover`/`return_pad` are
  manual-only; `LIV-007` `sar.sighting` fills the GCS event log (it
  *is* the alert).

Validated, resolved, compiled (`plane_search` → `de.package/2.5`,
65 fc_items — the survey expands to the full lane set plus a plane
LOITER_UNLIM end-hold; `copter_mark` → `de.package/2.3`) and verified
by `../../test/scenario.test.ts` — the test is the contract for this
fixture, so the example cannot silently drift from the code it
teaches.
